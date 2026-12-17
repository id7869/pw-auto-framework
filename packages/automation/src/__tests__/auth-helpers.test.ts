import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AUTH_SETUP_FILE_NAME,
  PlaywrightTestRunner,
  buildAuthSetupSpec,
  captureCapability,
  checkStorageStateFile,
  clampIndexedDB,
  collectSessionStorageFromContext,
  compileCaseSnapshot,
  extractStorageStateFileName,
  isLoginUrl,
  isStorageStateReadError,
  readSessionSeed,
  redactAbsolutePaths,
  sanitizeSetupLog,
  sanitizeStorageStateFailures,
  sessionSeedPathFor,
  storageStateReadErrorMessage,
} from '../index.ts';
import type { CaseSnapshot, EngineRunItem, SessionStoragePageLike } from '../index.ts';
import { removeDirWithRetry } from './helpers/fs-cleanup.ts';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeDirWithRetry(dir);
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'pw-auth-t4-'));
  dirs.push(dir);
  return dir;
}

function writeState(dir: string, name = 'state.json', body = '{"cookies":[],"origins":[]}'): string {
  const file = path.join(dir, name);
  writeFileSync(file, body, 'utf8');
  return file;
}

function snapshot(overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_login',
    name: '登录配方',
    mode: 'steps',
    steps: [
      { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/login' },
      { id: 's2', action: 'fill', target: { by: 'label', text: '用户名' }, value: 'demo' },
      { id: 's3', action: 'click', target: { by: 'role', role: 'button', name: '登录' } },
    ],
    code: null,
    tags: [],
    ...overrides,
  };
}

describe('auth/storageState · 存档校验与脱敏（R4）', () => {
  it('缺失文件 → AUTH_PROFILE_UNAVAILABLE 文案，只留文件名不带目录', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'missing.json');
    const check = await checkStorageStateFile(file);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.message).toContain('missing.json');
    expect(check.message).not.toContain(dir);
  });

  it('非法 JSON / 缺 cookies+origins → 判为不可用', async () => {
    const dir = tempDir();
    const broken = writeState(dir, 'broken.json', '{not json');
    expect((await checkStorageStateFile(broken)).ok).toBe(false);
    const wrongShape = writeState(dir, 'shape.json', JSON.stringify({ cookies: [] }));
    const shapeCheck = await checkStorageStateFile(wrongShape);
    expect(shapeCheck.ok).toBe(false);
    if (!shapeCheck.ok) expect(shapeCheck.message).toContain('shape.json');
  });

  it('合法存档 → 返回 cookies/origins 与字节数', async () => {
    const dir = tempDir();
    const file = writeState(
      dir,
      'ok.json',
      JSON.stringify({ cookies: [{ name: 'sid' }], origins: [{ origin: 'http://x' }] }),
    );
    const check = await checkStorageStateFile(file);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.state.cookies).toHaveLength(1);
    expect(check.state.origins).toHaveLength(1);
    expect(check.sizeBytes).toBeGreaterThan(0);
  });

  it('官方 ENOENT 原文 → 识别、提取文件名、中文脱敏（不含盘符）', () => {
    const official =
      "Error: Error reading storage state from C:\\Users\\x\\AppData\\Local\\Temp\\ws\\auth\\state.json:\n" +
      "ENOENT: no such file or directory, open 'C:\\Users\\x\\AppData\\Local\\Temp\\ws\\auth\\state.json'";
    expect(isStorageStateReadError(official)).toBe(true);
    expect(isStorageStateReadError('Error: expect(locator) timed out')).toBe(false);
    expect(extractStorageStateFileName(official)).toBe('state.json');
    const sanitized = storageStateReadErrorMessage(official);
    expect(sanitized).toContain('state.json');
    expect(sanitized).not.toContain('C:\\');
    expect(sanitized).not.toContain('Users');
  });

  it('redactAbsolutePaths 保留文件名、抹掉目录，URL 主机不受影响', () => {
    const text = 'failed at C:\\ws\\auth\\state.json and /home/u/ws/a/b.json for http://127.0.0.1:4173/login';
    const redacted = redactAbsolutePaths(text);
    expect(redacted).toContain('state.json');
    expect(redacted).toContain('b.json');
    expect(redacted).not.toContain('C:\\ws');
    expect(redacted).not.toContain('/home/u');
    expect(redacted).toContain('http://127.0.0.1:4173/login');
  });

  it('v4 R6a：登录配方恰好一行数据集 → 编译通过（{{列}} 用该行渲染）', async () => {
    const withRow = await buildAuthSetupSpec(
      snapshot({ rows: [{ rowIndex: 0, data: { user: 'alice' } }] }),
      { statePath: path.join('/ws', 'state.json') },
    );
    expect(withRow.ok).toBe(true);
    // 一行数据集：{{列}} 在编译期就用该行渲染（凭据不落字面量，但值来自数据集）
    expect(withRow.source ?? '').toContain('alice');
    expect(withRow.source ?? '').not.toContain('{{');
  });

  it('v4 R6a：多行数据集被拒绝（登录配方需恰好一行凭据）', async () => {
    const twoRows = await buildAuthSetupSpec(
      snapshot({
        rows: [
          { rowIndex: 0, data: { user: 'a' } },
          { rowIndex: 1, data: { user: 'b' } },
        ],
      }),
      { statePath: path.join('/ws', 'state.json') },
    );
    expect(twoRows.ok).toBe(false);
    expect(twoRows.error ?? '').toContain('恰好一行凭据');
  });

  it('v4 M1：URL（含 path/query）不被误判为绝对路径', () => {
    const text = 'GET https://a/b and https://example.com/api/v1/runs/run_1?x=1 failed at C:\\ws\\x.json';
    const redacted = redactAbsolutePaths(text);
    expect(redacted).toContain('https://a/b');
    expect(redacted).toContain('https://example.com/api/v1/runs/run_1?x=1');
    expect(redacted).not.toContain('C:\\ws');
  });

  it('v4 R7：setup 日志脱敏把凭据值替换为 ***', () => {
    const line = sanitizeSetupLog('token=abc123 password: hunter2 cookie=sid%3D1');
    expect(line).toContain('token=***');
    expect(line).toContain('password=***');
    expect(line).not.toContain('hunter2');
    expect(line).not.toContain('abc123');
  });

  it('sanitizeStorageStateFailures 原地改写 attempt 错误', () => {
    const item: EngineRunItem = {
      itemKey: 'case_1',
      caseId: 'case_1',
      rowIndex: null,
      title: '用例',
      projectName: 'pw-auto',
      outcome: 'unexpected',
      durationMs: 1,
      attempts: [
        {
          attempt: 0,
          status: 'failed',
          durationMs: 1,
          startTime: '2026-11-26T04:00:00.000Z',
          error: {
            message:
              "Error: Error reading storage state from D:\\ws\\auth\\state.json:\nENOENT: no such file or directory",
          },
          errorHash: '',
          steps: [],
          attachments: [],
          stdout: '',
          stderr: '',
          truncated: false,
        },
      ],
    };
    const message = sanitizeStorageStateFailures([item]);
    expect(message).toContain('state.json');
    expect(message).not.toContain('D:\\');
    expect(item.attempts[0]?.error?.message).toBe(message);
    expect(sanitizeStorageStateFailures([])).toBeNull();
  });
});

describe('auth/capture · 能力边界（R3）', () => {
  it('只有 cdp 支持 IndexedDB；cli/mcp 恒 false', () => {
    expect(captureCapability('cdp').supportsIndexedDB).toBe(true);
    expect(captureCapability('cli').supportsIndexedDB).toBe(false);
    expect(captureCapability('mcp').supportsIndexedDB).toBe(false);
    expect(clampIndexedDB('cdp', true)).toBe(true);
    expect(clampIndexedDB('cli', true)).toBe(false);
    expect(clampIndexedDB('mcp', true)).toBe(false);
    expect(clampIndexedDB('cdp', false)).toBe(false);
  });

  it('isLoginUrl 只认登录页特征，普通页面不误判', () => {
    expect(isLoginUrl('http://127.0.0.1:4174/login')).toBe(true);
    expect(isLoginUrl('http://127.0.0.1:4174/signin?next=/x')).toBe(true);
    expect(isLoginUrl('http://127.0.0.1:4174/auth/sso')).toBe(true);
    expect(isLoginUrl('http://127.0.0.1:4174/home?redirect=%2Fdash')).toBe(true);
    expect(isLoginUrl('http://127.0.0.1:4174/dashboard')).toBe(false);
    expect(isLoginUrl('not a url')).toBe(false);
  });
});

describe('auth/setupSpec · 登录配方 → auth.setup.ts（R4）', () => {
  it('生成 setup 文件：别名导入、setup( 、context.storageState 写在用例末尾', async () => {
    const statePath = path.join('/ws', 'auth', 'state.json');
    const built = await buildAuthSetupSpec(snapshot(), { statePath, indexedDB: true });
    expect(built.ok).toBe(true);
    expect(built.error).toBeNull();
    const source = built.source ?? '';
    expect(source).toContain("import { test, test as setup, expect } from '@playwright/test';");
    expect(source).toContain('setup.describe(');
    expect(source).toContain('async ({ page, context })');
    expect(source).toContain("await setup.step('保存登录态'");
    expect(source).toContain('await context.storageState({ path: ' + JSON.stringify(statePath) + ', indexedDB: true });');
    // 保存动作必须在最后的用例关闭之前（同一 context 内，换 test 会换 context 导致丢登录态）
    expect(source.indexOf('context.storageState')).toBeGreaterThan(source.indexOf('await test.step('));
    expect(source.trimEnd().endsWith('});')).toBe(true);
    expect(AUTH_SETUP_FILE_NAME).toBe('auth.setup.ts');
  });

  it('indexedDB 缺省不写；一行数据集允许 / 多行拒绝 / code 模式拒绝', async () => {
    const plain = await buildAuthSetupSpec(snapshot(), { statePath: path.join('/ws', 'state.json') });
    expect(plain.source ?? '').not.toContain('indexedDB');

    const withRows = await buildAuthSetupSpec(
      snapshot({ rows: [{ rowIndex: 0, data: { user: 'a' } }] }),
      { statePath: path.join('/ws', 'state.json') },
    );
    expect(withRows.ok).toBe(true);

    const manyRows = await buildAuthSetupSpec(
      snapshot({
        rows: [
          { rowIndex: 0, data: { user: 'a' } },
          { rowIndex: 1, data: { user: 'b' } },
        ],
      }),
      { statePath: path.join('/ws', 'state.json') },
    );
    expect(manyRows.ok).toBe(false);
    expect(manyRows.error).toContain('恰好一行凭据');

    const codeMode = await buildAuthSetupSpec(
      snapshot({ mode: 'code', steps: [], code: 'export default {}' }),
      { statePath: path.join('/ws', 'state.json') },
    );
    expect(codeMode.ok).toBe(false);
    expect(codeMode.error).toContain('steps 模式');
  });

  it('无 authSetup 选项时编译结果与基线一致（不含 setup/context）', async () => {
    const compiled = await compileCaseSnapshot(snapshot());
    expect(compiled.ok).toBe(true);
    const source = compiled.specSource ?? '';
    expect(source).toContain("import { test, expect } from '@playwright/test';");
    expect(source).toContain('test.describe(');
    expect(source).not.toContain('setup');
    expect(source).not.toContain('context.storageState');
  });
});

describe('runner/testRunner · runAuthSetup（R4）', () => {
  it('独立 setup 跑批：--project setup、退出码 0、存档产出 → ok', async () => {
    const dir = tempDir();
    const workspace = path.join(dir, 'ws');
    const setupDir = path.join(workspace, 'auth-setup');
    mkdirSync(path.join(workspace, 'node_modules'), { recursive: true });
    mkdirSync(setupDir, { recursive: true });
    const statePath = path.join(workspace, 'auth', 'state.json');
    const argvFile = path.join(dir, 'argv.json');
    const cliPath = path.join(dir, 'fake-cli.mjs');
    writeFileSync(
      cliPath,
      [
        "import fs from 'node:fs';",
        'const argv = process.argv.slice(2);',
        'fs.writeFileSync(process.env.FAKE_CLI_ARGV_FILE, JSON.stringify(argv));',
        "const mode = process.env.FAKE_CLI_MODE ?? 'ok';",
        "if (mode === 'fail') { console.error('Error: setup login failed'); process.exit(1); }",
        "if (mode === 'ok') {",
        '  const target = process.env.FAKE_CLI_STATE_PATH;',
        '  fs.mkdirSync(target.slice(0, target.lastIndexOf(target.includes(String.fromCharCode(92)) ? String.fromCharCode(92) : "/")), { recursive: true });',
        "  fs.writeFileSync(target, JSON.stringify({ cookies: [], origins: [] }));",
        '}',
        'process.exit(0);',
      ].join('\n'),
      'utf8',
    );

    const runner = new PlaywrightTestRunner({ playwrightCliPath: cliPath });
    const previous = { ...process.env };
    try {
      process.env['FAKE_CLI_ARGV_FILE'] = argvFile;
      process.env['FAKE_CLI_STATE_PATH'] = statePath;
      process.env['FAKE_CLI_MODE'] = 'ok';
      const ok = await runner.runAuthSetup({
        workspaceDir: workspace,
        setupDir,
        setupSource: '// fake setup source',
        statePath,
        timeoutMs: 60_000,
      });
      expect(ok.ok).toBe(true);
      expect(ok.error).toBeUndefined();
      expect(existsSync(statePath)).toBe(true);
      const argv = JSON.parse(existsSync(argvFile) ? String(await import('node:fs').then((m) => m.readFileSync(argvFile, 'utf8'))) : '[]') as string[];
      expect(argv).toContain('--project');
      expect(argv[argv.indexOf('--project') + 1]).toBe('setup');
      expect(argv).toContain('--config');
      expect(existsSync(path.join(setupDir, AUTH_SETUP_FILE_NAME))).toBe(true);

      // setup 失败 → AUTH_SETUP_FAILED，绝不静默成功
      process.env['FAKE_CLI_MODE'] = 'fail';
      const failed = await runner.runAuthSetup({
        workspaceDir: workspace,
        setupDir,
        setupSource: '// fake setup source',
        statePath,
        timeoutMs: 60_000,
      });
      expect(failed.ok).toBe(false);
      expect(failed.error?.code).toBe('AUTH_SETUP_FAILED');
      expect(failed.error?.message).toContain('执行失败');

      // 退出码 0 但没写盘（旧存档必须被清掉，不能假成功）
      writeFileSync(statePath, JSON.stringify({ cookies: [], origins: [] }), 'utf8');
      process.env['FAKE_CLI_MODE'] = 'no-state';
      const noState = await runner.runAuthSetup({
        workspaceDir: workspace,
        setupDir,
        setupSource: '// fake setup source',
        statePath,
        timeoutMs: 60_000,
      });
      expect(noState.ok).toBe(false);
      expect(noState.error?.code).toBe('AUTH_SETUP_FAILED');
      expect(noState.error?.message).toContain('未产出可用存档');
      expect(existsSync(statePath)).toBe(false);
    } finally {
      process.env = previous;
    }
  });
});

describe('v5：sessionStorage 采集与 runAuthSetup sidecar 清理/校验', () => {
  function fakePage(url: string, items: { name: string; value: string }[] | Error, closed = false): SessionStoragePageLike {
    return {
      url: () => url,
      isClosed: () => closed,
      sessionStorage: {
        items: async () => {
          if (items instanceof Error) throw items;
          return items;
        },
      },
    };
  }

  it('collectSessionStorageFromContext：关闭/about:blank/非 http(s)/读取抛错/跨域都跳过；同 origin 取首个非空', async () => {
    const context = {
      pages: () => [
        fakePage('http://a.example.com:8080/one', [{ name: 'token', value: 'v1' }]),
        fakePage('http://a.example.com:8080/empty', []),
        fakePage('http://a.example.com:8080/second', [{ name: 'token', value: 'v2' }]),
        fakePage('http://closed.example.com/', [{ name: 'x', value: 'y' }], true),
        fakePage('about:blank', [{ name: 'x', value: 'y' }]),
        fakePage('', [{ name: 'x', value: 'y' }]),
        fakePage('ftp://a.example.com/', [{ name: 'x', value: 'y' }]),
        fakePage('http://throw.example.com/', new Error('denied')),
        fakePage('http://other.example.com/', [{ name: 'o', value: '1' }]),
        fakePage('http://b.example.com:9090/x', [{ name: 'b', value: 'b1' }]),
      ],
    };
    const all = await collectSessionStorageFromContext(context, {});
    expect(all.map((entry) => entry.origin)).toEqual([
      'http://a.example.com:8080',
      'http://b.example.com:9090',
      'http://other.example.com',
    ]);
    expect(all[0]?.items).toEqual([{ name: 'token', value: 'v1' }]);

    // 白名单（system.domains）：不带端口的条目允许 host 带端口命中
    const filtered = await collectSessionStorageFromContext(context, { allowedDomains: ['a.example.com'] });
    expect(filtered.map((entry) => entry.origin)).toEqual(['http://a.example.com:8080']);
    const portFiltered = await collectSessionStorageFromContext(context, { allowedDomains: ['b.example.com:9090'] });
    expect(portFiltered.map((entry) => entry.origin)).toEqual(['http://b.example.com:9090']);

    // 空 items 的 page 不占位：同 origin 取首个非空
    const pair = await collectSessionStorageFromContext(
      {
        pages: () => [
          fakePage('http://a.example.com:8080/empty', []),
          fakePage('http://a.example.com:8080/full', [{ name: 'token', value: 'v3' }]),
        ],
      },
      {},
    );
    expect(pair).toHaveLength(1);
    expect(pair[0]?.items).toEqual([{ name: 'token', value: 'v3' }]);

    // 全空返回 []
    expect(await collectSessionStorageFromContext({ pages: () => [] }, {})).toEqual([]);
    expect(await collectSessionStorageFromContext({ pages: () => [fakePage('about:blank', [{ name: 'x', value: 'y' }])] }, {})).toEqual([]);
  });

  it('runAuthSetup：先删旧 sidecar 再校验新产出（missing/ok/empty/invalid 四分支）', async () => {
    const dir = tempDir();
    const workspace = path.join(dir, 'ws');
    const setupDir = path.join(workspace, 'auth-setup');
    mkdirSync(path.join(workspace, 'node_modules'), { recursive: true });
    mkdirSync(setupDir, { recursive: true });
    const statePath = path.join(workspace, 'auth', 'state.json');
    const seedPath = sessionSeedPathFor(statePath);
    mkdirSync(path.dirname(statePath), { recursive: true });
    const cliPath = path.join(dir, 'fake-cli-seed.mjs');
    writeFileSync(
      cliPath,
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        'const state = process.env.FAKE_CLI_STATE_PATH;',
        'const seed = process.env.FAKE_CLI_SEED_PATH;',
        "const mode = process.env.FAKE_CLI_MODE ?? 'state-only';",
        'fs.mkdirSync(path.dirname(state), { recursive: true });',
        "fs.writeFileSync(state, JSON.stringify({ cookies: [], origins: [] }));",
        "if (mode === 'ok') {",
        "  fs.writeFileSync(seed, JSON.stringify({ format: 'pw-auto-session-storage/1', capturedAt: '2026-12-16T04:00:00.000Z', source: 'setup', origins: [{ origin: 'http://a.example.com', items: [{ name: 'token', value: 'tok' }] }] }, null, 2) + '\\n');",
        "} else if (mode === 'empty') {",
        "  fs.writeFileSync(seed, JSON.stringify({ format: 'pw-auto-session-storage/1', capturedAt: '2026-12-16T04:00:00.000Z', source: 'setup', origins: [] }, null, 2) + '\\n');",
        "} else if (mode === 'bad') {",
        "  fs.writeFileSync(seed, '{not json');",
        '}',
        'process.exit(0);',
      ].join('\n'),
      'utf8',
    );
    const runner = new PlaywrightTestRunner({ playwrightCliPath: cliPath });
    const previous = { ...process.env };
    try {
      process.env['FAKE_CLI_STATE_PATH'] = statePath;
      process.env['FAKE_CLI_SEED_PATH'] = seedPath;

      // 1) 旧 sidecar 必须先被清掉：CLI 只写了 state，不写 sidecar → 结果无 sessionStorage，旧文件不存在
      writeFileSync(seedPath, JSON.stringify({ stale: true }), 'utf8');
      process.env['FAKE_CLI_MODE'] = 'state-only';
      const noSeed = await runner.runAuthSetup({ workspaceDir: workspace, setupDir, setupSource: '// s', statePath, timeoutMs: 60_000 });
      expect(noSeed.ok).toBe(true);
      expect(noSeed.sessionStorage).toBeNull();
      expect(existsSync(seedPath)).toBe(false);
      expect(noSeed.warnings.filter((line) => line.startsWith('AUTH_SESSION_'))).toEqual([]);

      // 2) 新 sidecar 合法且非空 → sessionStorage 元数据；默认路径 = sessionSeedPathFor(statePath)
      process.env['FAKE_CLI_MODE'] = 'ok';
      const ok = await runner.runAuthSetup({ workspaceDir: workspace, setupDir, setupSource: '// s', statePath, timeoutMs: 60_000 });
      expect(ok.ok).toBe(true);
      expect(ok.sessionStorage).not.toBeNull();
      expect(ok.sessionStorage?.path).toBe(seedPath);
      expect(ok.sessionStorage?.origins).toEqual(['http://a.example.com']);
      expect(ok.sessionStorage?.bytes ?? 0).toBeGreaterThan(0);
      expect(ok.warnings.filter((line) => line.startsWith('AUTH_SESSION_'))).toEqual([]);
      const check = await readSessionSeed(seedPath);
      expect(check.ok).toBe(true);

      // 3) origins: [] → sessionStorage 元数据在 + EMPTY 警告
      process.env['FAKE_CLI_MODE'] = 'empty';
      const empty = await runner.runAuthSetup({ workspaceDir: workspace, setupDir, setupSource: '// s', statePath, timeoutMs: 60_000 });
      expect(empty.ok).toBe(true);
      expect(empty.sessionStorage?.origins).toEqual([]);
      expect(empty.warnings.some((line) => line.startsWith('AUTH_SESSION_STORAGE_EMPTY：'))).toBe(true);

      // 4) 非法 sidecar → sessionStorage null + SEED_INVALID 警告（不失败）
      process.env['FAKE_CLI_MODE'] = 'bad';
      const bad = await runner.runAuthSetup({ workspaceDir: workspace, setupDir, setupSource: '// s', statePath, timeoutMs: 60_000 });
      expect(bad.ok).toBe(true);
      expect(bad.sessionStorage).toBeNull();
      const invalidWarning = bad.warnings.find((line) => line.startsWith('AUTH_SESSION_SEED_INVALID：'));
      expect(invalidWarning).toBeDefined();
      expect(invalidWarning ?? '').toContain('session.json');
      expect(invalidWarning ?? '').not.toContain(dir);
      // 失败路径仍带齐 sessionStorage/warnings 字段形状
      const failed = await runner.runAuthSetup({
        workspaceDir: workspace,
        setupDir,
        setupSource: '// s',
        statePath: 'rel/state.json',
        timeoutMs: 60_000,
      });
      expect(failed.ok).toBe(false);
      expect(failed.sessionStorage).toBeNull();
      expect(Array.isArray(failed.warnings)).toBe(true);
      expect(readFileSync(seedPath, 'utf8')).toBe('{not json');
    } finally {
      process.env = previous;
    }
  });
});
