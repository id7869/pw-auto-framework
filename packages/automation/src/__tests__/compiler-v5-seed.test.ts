/**
 * v5：sessionStorage 种子 fixture 与编译器五期行为单测。
 * 对应 docs/SESSION_STORAGE_AUTH_CONTRACT.md §6.2 `session-seed-fixture.test.ts` + `compiler-v5-seed.test.ts`。
 *
 * 关键锁定：
 * - 无 seed → 业务 spec 逐字节不变（零 diff 纪律）、config 不新增行；
 * - seed + evidence → **只有一次** `pwAutoBaseTest.extend(`，两个 auto fixture 都在；
 * - spec 里只有 sidecar 路径、没有任何 token 值；
 * - `specLineOffset` 与实测行差一致（四种组合）；
 * - setup spec 含采集段、不含 seed fixture；code 模式忽略 seed。
 */

import http from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_SEED_LIMITS } from '@pw-auto/contracts';
import {
  EVIDENCE_FIXTURE_BLOCK_LINES,
  EVIDENCE_FIXTURE_MEMBER_LINES,
  EVIDENCE_FIXTURE_PREAMBLE_LINES,
  EVIDENCE_FIXTURE_PREFIX_LINES,
  SESSION_SEED_FIXTURE_BLOCK_LINES,
  SESSION_SEED_FIXTURE_NAME,
  SETUP_SESSION_COLLECTION_LINES,
  buildAuthSetupSpec,
  buildEvidenceFixtureLines,
  buildEvidenceFixtureMemberLines,
  buildEvidenceFixturePrefixLines,
  buildPlaywrightConfig,
  buildSessionSeedFixtureLines,
  buildSessionSeedFixtureMemberLines,
  buildSessionSeedFixturePreambleLines,
  buildSetupSessionStorageCollectionLines,
  compileCaseSnapshot,
  fixturePreambleLines,
  PlaywrightTestRunner,
  readSessionSeed,
  registerSessionSeedInitScripts,
} from '../index.ts';
import type { CaseSnapshot } from '../index.ts';
import { DEFAULT_ENGINE_RUN_OPTIONS, resolveEngineRunOptions, type ResolvedEngineRunOptions } from '../types.ts';
import { removeDirWithRetry } from './helpers/fs-cleanup.ts';

const STATE = path.resolve('/ws/auth/setup-sys_1.json');
const SEED = path.resolve('/ws/auth/setup-sys_1.session.json');
const TOKEN = ['SECRET', 'TOKEN', '9c31'].join('-');

function snapshot(overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_demo',
    name: '示例用例',
    mode: 'steps',
    steps: [
      { id: 's1', action: 'goto', url: 'http://app.example.com/protected' },
      { id: 's2', action: 'expectVisible', target: { by: 'testId', testId: 'protected-content' } },
    ],
    code: null,
    tags: [],
    ...overrides,
  };
}

function linesOf(source: string): string[] {
  return source.split('\n');
}

function countOccurrences(haystack: string, needle: string): number {
  let total = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    total += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return total;
}

/** 顶层 import 区（跳过文件头注释后的连续 import 行）——「用了 X. 就必须 import X」的绑定校验只看这一区 */
function importHeaderOf(source: string): string {
  const lines = linesOf(source);
  let index = 0;
  while (index < lines.length && (lines[index]?.startsWith('//') === true || lines[index]?.trim() === '')) index += 1;
  const header: string[] = [];
  while (index < lines.length && lines[index]?.startsWith('import ') === true) {
    header.push(lines[index] as string);
    index += 1;
  }
  return header.join('\n');
}

/**
 * F1 回归锁：生成源码里任何 `fs.` / `path.` 用法都必须在顶层有对应默认导入。
 *
 * Node ESM 下未绑定的 `fs` 不是编译期错误而是运行期 `ReferenceError: fs is not defined` ——
 * v5 首版 setup 采集段就因缺 `import fs` 让所有 setup 策略运行 100% 失败，而纯文本包含断言抓不到。
 * 这里做源级绑定校验（只认顶层 import 区），并对重复默认导入（ESM 语法错误）一并锁定。
 */
function expectNodeBuiltinsBound(source: string): void {
  const header = importHeaderOf(source);
  const builtins: readonly (readonly [string, string])[] = [
    ['fs', "import fs from 'node:fs';"],
    ['path', "import path from 'node:path';"],
  ];
  for (const [name, spec] of builtins) {
    if (new RegExp('(^|[^\\w.$])' + name + '\\.', 'm').test(source)) {
      expect(header, `源码使用了 ${name}. 但顶层缺少 ${spec}`).toContain(spec);
    }
    expect(countOccurrences(source, spec), `${spec} 最多出现一次`).toBeLessThanOrEqual(1);
  }
}

describe('evidenceFixture · 拆分后与重构前逐字节一致', () => {
  it('buildEvidenceFixtureLines = 前缀 + extend 开 + 成员 + extend 闭（行数与常量对齐）', () => {
    const lines = buildEvidenceFixtureLines({ caseId: 'case_demo', caseName: '示例用例' });
    const prefix = buildEvidenceFixturePrefixLines({ caseId: 'case_demo', caseName: '示例用例' });
    const member = buildEvidenceFixtureMemberLines({ caseId: 'case_demo', caseName: '示例用例' });
    expect(prefix).toHaveLength(EVIDENCE_FIXTURE_PREFIX_LINES);
    expect(member).toHaveLength(EVIDENCE_FIXTURE_MEMBER_LINES);
    expect(lines).toEqual([...prefix, 'const test = pwAutoBaseTest.extend({', ...member, '});']);
    expect(EVIDENCE_FIXTURE_BLOCK_LINES).toBe(prefix.length + 2 + member.length);
    expect(EVIDENCE_FIXTURE_PREAMBLE_LINES).toBe(EVIDENCE_FIXTURE_BLOCK_LINES + 3);
  });

  it('成员块以 `pwAutoEvidence: [` 开头、以 `],` 结尾，且含 auto: true', () => {
    const member = buildEvidenceFixtureMemberLines({ caseId: 'case_demo', caseName: '示例用例' });
    expect(member[0]).toBe('  pwAutoEvidence: [');
    expect(member[member.length - 1]).toBe('  ],');
    expect(member.join('\n')).toContain('{ auto: true }');
  });
});

describe('sessionSeedFixture · 成员块与 origin 守卫', () => {
  it('成员块含 origin 守卫 + try/catch + auto: true + 运行时读文件', () => {
    const member = buildSessionSeedFixtureMemberLines({ sessionStoragePath: SEED });
    const joined = member.join('\n');
    expect(member[0]?.trim().startsWith(SESSION_SEED_FIXTURE_NAME + ': [')).toBe(true);
    expect(joined).toContain('fs.readFileSync(_pwAutoAuthSeedPath');
    expect(joined).toContain('if (location.origin !== target) return;');
    expect(joined).toContain('sessionStorage.setItem(entry.name, entry.value);');
    expect(joined).toContain('} catch {}');
    expect(joined).toContain('{ auto: true }');
    expect(joined).toContain('AUTH_SESSION_SEED_INVALID');
    // 成员块与路径无关（路径只在前缀常量里出现一次）
    expect(joined).not.toContain(SEED);
  });

  it('t4-F7：console.warn 只出现文件名（编译期 basename），绝不出现绝对路径（C10）', () => {
    const member = buildSessionSeedFixtureMemberLines({ sessionStoragePath: SEED });
    const warnLine = member.find((line) => line.includes('console.warn')) ?? '';
    expect(warnLine).toContain('AUTH_SESSION_SEED_INVALID');
    // 只嵌入 basename 字面量；不含目录、也不含运行时拼接绝对路径的表达式
    expect(warnLine).toContain('setup-sys_1.session.json');
    expect(warnLine).not.toContain(SEED);
    expect(warnLine).not.toContain('_pwAutoAuthSeedPath');
    expect(warnLine).not.toContain("/ws/");
    // 成员块其它行同样不含绝对路径（只有前缀常量持有它，供 fs.readFileSync 使用）
    expect(member.join('\n')).not.toContain(SEED);
  });

  it('前缀块只写 sidecar 绝对路径，不写任何值', () => {
    const preamble = buildSessionSeedFixturePreambleLines({ sessionStoragePath: SEED });
    const joined = preamble.join('\n');
    expect(joined).toContain('const _pwAutoAuthSeedPath = ');
    expect(joined).toContain('session.json');
    expect(joined).not.toContain(TOKEN);
  });

  it('独立整块：const test = pwAutoBaseTest.extend({ ... })', () => {
    const lines = buildSessionSeedFixtureLines({ sessionStoragePath: SEED });
    const joined = lines.join('\n');
    expect(joined).toContain('const test = pwAutoBaseTest.extend({');
    expect(joined).toContain('});');
    expect(lines).toHaveLength(SESSION_SEED_FIXTURE_BLOCK_LINES);
    expect(fixturePreambleLines({ evidence: false, seed: true })).toBe(SESSION_SEED_FIXTURE_BLOCK_LINES + 2);
  });
});

describe('setup 采集段', () => {
  const lines = buildSetupSessionStorageCollectionLines({
    sessionStoragePath: SEED,
    allowedDomains: ['172.31.240.153', 'app.example.com'],
  });
  const joined = lines.join('\n');

  it('含官方 API、origin 过滤、去重、排序、0600 与 source=setup', () => {
    expect(lines).toHaveLength(SETUP_SESSION_COLLECTION_LINES);
    expect(joined).toContain("await setup.step('采集 sessionStorage 侧路种子'");
    expect(joined).toContain('page.sessionStorage.items()');
    expect(joined).toContain('context.pages()');
    expect(joined).toContain('page.isClosed()');
    expect(joined).toContain("url === 'about:blank'");
    expect(joined).toContain("parsed.protocol !== 'http:'");
    expect(joined).toContain('mode: 0o600');
    expect(joined).toContain("source: 'setup'");
    expect(joined).toContain("format: 'pw-auto-session-storage/1'");
    expect(joined).toContain('collected.some((entry) => entry.origin === origin)');
    expect(joined).toContain('collected.sort(');
    // allowedDomains 以 JSON 字面量发射，空数组 = 不过滤
    expect(joined).toContain(JSON.stringify(['172.31.240.153', 'app.example.com']));
    expect(joined).not.toContain(TOKEN);
  });

  it('allowedDomains 缺省 → 空数组（不过滤）', () => {
    const plain = buildSetupSessionStorageCollectionLines({ sessionStoragePath: SEED }).join('\n');
    expect(plain).toContain('const allowedHosts = [];');
  });
});

describe('compiler v5 · seed fixture 发射规则', () => {
  it('①无 seed：与 evidence-only 编译产物逐字节相等（零 diff）', async () => {
    const withoutSeed = await compileCaseSnapshot(snapshot(), { evidence: true });
    expect(withoutSeed.ok).toBe(true);
    // 不传 authSessionSeedPath 时（同一份快照）产物必须与「就只有 evidence」完全一致
    const explicitUndefined = await compileCaseSnapshot(snapshot(), { evidence: true, authSessionSeedPath: undefined });
    expect(explicitUndefined.specSource).toBe(withoutSeed.specSource);
    expect(explicitUndefined.specLineOffset).toBe(EVIDENCE_FIXTURE_PREAMBLE_LINES);
    // 空串同样视为「不发射」
    const emptyString = await compileCaseSnapshot(snapshot(), { evidence: true, authSessionSeedPath: '' });
    expect(emptyString.specSource).toBe(withoutSeed.specSource);
    expect(emptyString.specSource ?? '').not.toContain(SESSION_SEED_FIXTURE_NAME);
    expect(emptyString.specSource ?? '').not.toContain('_pwAutoAuthSeedPath');
  });

  it('②seed + evidence：只有一次 extend，两个成员都在', async () => {
    const compiled = await compileCaseSnapshot(snapshot(), { evidence: true, authSessionSeedPath: SEED });
    expect(compiled.ok).toBe(true);
    const source = compiled.specSource ?? '';
    expect(countOccurrences(source, 'pwAutoBaseTest.extend(')).toBe(1);
    expect(source).toContain('pwAutoEvidence: [');
    expect(source).toContain(SESSION_SEED_FIXTURE_NAME + ': [');
    expect(source).toContain('const _pwAutoAuthSeedPath = ');
    expect(source).toContain("import path from 'node:path';");
    // 只有一次 `const test = `
    expect(countOccurrences(source, 'const test = ')).toBe(1);
    // token 值绝不进 spec（只有路径）
    expect(source).not.toContain(TOKEN);
    expect(countOccurrences(source, JSON.stringify(SEED))).toBe(1);
  });

  it('③仅 seed：import 2 行形态（base + fs），无 path/证据成员', async () => {
    const compiled = await compileCaseSnapshot(snapshot(), { authSessionSeedPath: SEED });
    const source = compiled.specSource ?? '';
    const lines = linesOf(source);
    expect(lines[1]).toBe("import { test as pwAutoBaseTest, expect } from '@playwright/test';");
    expect(lines[2]).toBe("import fs from 'node:fs';");
    expect(lines[3]).toBe(''); // 第 3 行不是 import path，而是 fixture 前的空行
    expect(source).not.toContain("import path from 'node:path';");
    expect(source).not.toContain('pwAutoEvidence: [');
    expect(source).toContain(SESSION_SEED_FIXTURE_NAME + ': [');
  });

  it('④四种组合：specLineOffset === 实测行差', async () => {
    const baseline = await compileCaseSnapshot(snapshot());
    const baselineLines = linesOf(baseline.specSource ?? '').length;
    const combos: { evidence: boolean; seed: string | undefined }[] = [
      { evidence: false, seed: undefined },
      { evidence: true, seed: undefined },
      { evidence: false, seed: SEED },
      { evidence: true, seed: SEED },
    ];
    for (const combo of combos) {
      const compiled = await compileCaseSnapshot(snapshot(), {
        evidence: combo.evidence,
        ...(combo.seed === undefined ? {} : { authSessionSeedPath: combo.seed }),
      });
      const actual = linesOf(compiled.specSource ?? '').length - baselineLines;
      expect(actual, JSON.stringify({ evidence: combo.evidence, seed: combo.seed !== undefined })).toBe(compiled.specLineOffset);
      expect(compiled.specLineOffset).toBe(fixturePreambleLines({ evidence: combo.evidence, seed: combo.seed !== undefined }));
    }
  });

  it('⑤code 模式传 authSessionSeedPath 不发射（静默忽略）', async () => {
    const compiled = await compileCaseSnapshot(
      snapshot({ mode: 'code', steps: [], code: "import { test } from '@playwright/test';\ntest('x', async ({ page }) => { await page.setContent('<h1>x</h1>'); });" }),
      { authSessionSeedPath: SEED },
    );
    expect(compiled.ok).toBe(true);
    expect(compiled.specSource ?? '').not.toContain(SESSION_SEED_FIXTURE_NAME);
    expect(compiled.specLineOffset).toBe(0);
  });

  it('⑥setup spec：含采集段、不含 seed fixture；无 sessionStoragePath 时与今天逐字节一致', async () => {
    const withCollection = await compileCaseSnapshot(snapshot(), {
      authSetup: { statePath: STATE, sessionStoragePath: SEED, allowedDomains: ['app.example.com'] },
    });
    expect(withCollection.ok).toBe(true);
    const source = withCollection.specSource ?? '';
    expect(source).toContain("await setup.step('保存登录态'");
    expect(source).toContain("await setup.step('采集 sessionStorage 侧路种子'");
    expect(source).toContain('mode: 0o600');
    expect(source).toContain("source: 'setup'");
    // 采集段必须在「保存登录态」之后（设计 §4.1 ①②③ 顺序）
    expect(source.indexOf('保存登录态')).toBeLessThan(source.indexOf('采集 sessionStorage 侧路种子'));
    expect(source).not.toContain(SESSION_SEED_FIXTURE_NAME);
    expect(source).not.toContain('pwAutoEvidence');
    // F1 回归锁（t3 发现）：采集段调用 fs.writeFileSync → setup 形态必须导入 fs，否则运行期 ReferenceError
    expect(source).toContain("import fs from 'node:fs';");
    expect(importHeaderOf(source)).toContain("import fs from 'node:fs';");
    expectNodeBuiltinsBound(source);

    const withoutCollection = await compileCaseSnapshot(snapshot(), { authSetup: { statePath: STATE } });
    expect(withoutCollection.specSource ?? '').not.toContain('sessionStorage');
    // 无采集段时零 diff：不发射 import fs（与 v4 产物逐字节一致）
    expect(withoutCollection.specSource ?? '').not.toContain('node:fs');
    expect(importHeaderOf(withoutCollection.specSource ?? '')).toBe(
      "import { test, test as setup, expect } from '@playwright/test';",
    );
    // setup spec 也不注入 seed fixture（即使同时传了 authSessionSeedPath）
    const withSeedOption = await compileCaseSnapshot(snapshot(), {
      authSetup: { statePath: STATE, sessionStoragePath: SEED },
      authSessionSeedPath: SEED,
    });
    expect(withSeedOption.specSource ?? '').not.toContain(SESSION_SEED_FIXTURE_NAME);
    expect(withSeedOption.specSource ?? '').toContain("import fs from 'node:fs';");
    expect(withSeedOption.specLineOffset).toBe(0);
  });

  it('setup 采集段通过 buildAuthSetupSpec 透传（api 的 setup 链路）', async () => {
    const built = await buildAuthSetupSpec(
      snapshot({ steps: [] }),
      { statePath: STATE, sessionStoragePath: SEED, allowedDomains: ['app.example.com'] },
    );
    expect(built.ok).toBe(true);
    const source = built.source ?? '';
    expect(source).toContain('采集 sessionStorage 侧路种子');
    expect(source).toContain(JSON.stringify(SEED));
    // api 链路同样必须带上 fs 绑定（runSetupUnlocked 恒传 sessionStoragePath）
    expect(source).toContain("import fs from 'node:fs';");
    expectNodeBuiltinsBound(source);
  });

  it('F1 可执行性：setup 产物在「无 fs 绑定」的沙箱里会 ReferenceError，修复后能跑到写盘', async () => {
    // 采集段是生成代码，这里对**生成产物本身**做可执行性校验（不跑 Playwright）：
    // 把 import 行改写成从注入的假模块取绑定，然后在一个没有全局 fs 的 vm 沙箱里执行 setup 回调。
    const built = await buildAuthSetupSpec(
      snapshot({ steps: [] }),
      { statePath: STATE, sessionStoragePath: SEED, allowedDomains: ['app.example.com'] },
    );
    expect(built.ok).toBe(true);
    const source = built.source ?? '';

    const runWithBindings = async (stripFsImport: boolean): Promise<{ ok: boolean; error: string | null; written: string[] }> => {
      const written: string[] = [];
      const body = linesOf(source)
        .filter((line) => (stripFsImport ? !line.includes("node:fs") : true))
        .filter((line) => !line.startsWith('// generated by'))
        .join('\n')
        // 把 ESM 语法降级成可在 vm 里执行的脚本：import → 从注入的绑定解构
        .replace(/^import \{([^}]+)\} from '@playwright\/test';$/m, (_m, names: string) => {
          const aliases = names
            .split(',')
            .map((raw) => raw.trim())
            .map((raw) => {
              const match = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(raw);
              return match === null ? '' : `${match[1]}: ${match[2] ?? match[1]}`;
            })
            .filter((entry) => entry !== '')
            .join(', ');
          return `const { ${aliases} } = __pwTest;`;
        })
        .replace(/^import fs from 'node:fs';$/m, 'const fs = __pwFs;');

      const captured: { callback: ((args: Record<string, unknown>) => Promise<void>) | null } = { callback: null };
      const collect = (title: string, callback: (args: Record<string, unknown>) => Promise<void>) => {
        if (title.includes('示例用例')) captured.callback = callback;
      };
      const fakeTest = Object.assign(
        (title: string, callback: (args: Record<string, unknown>) => Promise<void>) => collect(title, callback),
        {
          describe: (_name: string, fn: () => void) => fn(),
          describeConfigure: () => undefined,
          step: async (_title: string, fn: () => Promise<void>) => fn(),
          skip: () => undefined,
        },
      );
      const sandbox = {
        __pwTest: { test: fakeTest, setup: fakeTest, expect: () => undefined, pwAutoBaseTest: fakeTest },
        __pwFs: {
          writeFileSync: (target: string, _content: string) => {
            written.push(target);
          },
        },
        console,
        URL,
        JSON,
        Date,
        String,
        Array,
        Object,
        Buffer,
      };
      vm.runInNewContext(body, sandbox);
      const testCallback = captured.callback;
      if (testCallback === null) return { ok: false, error: '未捕获到 setup 用例回调', written };
      const context = {
        pages: () => [
          {
            isClosed: () => false,
            url: () => 'http://app.example.com/protected',
            sessionStorage: { items: async () => [{ name: 'token', value: 'v' }] },
          },
        ],
        storageState: async () => undefined,
      };
      try {
        await testCallback({ page: {}, context });
        return { ok: true, error: null, written };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error), written };
      }
    };

    // 反证：把 fs import 拿掉 → 采集段 ReferenceError（正是 t3 报的缺陷形态）
    const broken = await runWithBindings(true);
    expect(broken.ok).toBe(false);
    expect(broken.error ?? '').toContain('fs is not defined');
    expect(broken.written).toEqual([]);

    // 修复后：同一份产物（带 import fs）能跑到写盘，且写到 sidecar 路径
    const fixed = await runWithBindings(false);
    expect(fixed.ok).toBe(true);
    expect(fixed.written).toEqual([SEED]);
  });
});

/**
 * F1 集成层回归（真实 setup 策略成功路径，替代 e2e 的最小等价物）：
 * 生成 auth.setup.ts → PlaywrightTestRunner.runAuthSetup → 真实 Chromium 跑登录配方（POST 表单只写 sessionStorage）
 * → 产出 storageState + sidecar。修复前（缺 import fs）该路径 100% 失败，修复后通过。
 */
describe('F1 集成：真实 setup 策略成功路径（真实 Chromium + 仅 sessionStorage 登录）', () => {
  const TOKEN = ['SESSION', 'ONLY', 'TOKEN', '42'].join('-');
  const TOKEN_NAME = 'pw_session_token';
  let server: http.Server;
  let baseUrl = '';
  let origin = '';
  const workspaces: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (url.pathname === '/session-login') {
        res.end(`<!doctype html><html><body>
<form id="f"><button type="submit" data-testid="session-login-submit">登录</button></form>
<script>
document.getElementById('f').addEventListener('submit', function (event) {
  event.preventDefault();
  sessionStorage.setItem(${JSON.stringify(TOKEN_NAME)}, ${JSON.stringify(TOKEN)});
  location.assign('/session-protected');
});
</script></body></html>`);
        return;
      }
      if (url.pathname === '/session-login-etms') {
        // t11：ETMS 真实量级 —— appUserInfo 13322 字符、routers 12925 字符，外加一个超 64 KiB 的项
        res.end(`<!doctype html><html><body>
<form id="f"><button type="submit" data-testid="session-login-submit">登录</button></form>
<script>
document.getElementById('f').addEventListener('submit', function (event) {
  event.preventDefault();
  sessionStorage.setItem(${JSON.stringify(TOKEN_NAME)}, ${JSON.stringify(TOKEN)});
  sessionStorage.setItem('appUserInfo', 'u'.repeat(13322));
  sessionStorage.setItem('routers', 'r'.repeat(12925));
  sessionStorage.setItem('overLimit', 'x'.repeat(70000));
  location.assign('/session-protected');
});
</script></body></html>`);
        return;
      }
      if (url.pathname === '/session-protected') {
        res.end(`<!doctype html><html><body><div id="root"></div><script>
if (sessionStorage.getItem(${JSON.stringify(TOKEN_NAME)})) {
  var p = document.createElement('p');
  p.setAttribute('data-testid', 'session-protected-content');
  p.textContent = 'protected';
  document.getElementById('root').appendChild(p);
} else { location.replace('/session-login'); }
</script></body></html>`);
        return;
      }
      res.end('<!doctype html><html><body>ok</body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    baseUrl = 'http://127.0.0.1:' + String(port);
    origin = baseUrl;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const dir of workspaces.splice(0)) await removeDirWithRetry(dir);
  });

  function loginSnapshot(): CaseSnapshot {
    return {
      caseId: 'case_session_login',
      name: '会话登录配方',
      mode: 'steps',
      steps: [
        { id: 's1', action: 'goto', url: baseUrl + '/session-login' },
        { id: 's2', action: 'click', target: { by: 'testId', testId: 'session-login-submit' } },
        { id: 's3', action: 'expectVisible', target: { by: 'testId', testId: 'session-protected-content' } },
      ],
      code: null,
      tags: [],
    };
  }

  async function runSetupAgain(stripFsImport: boolean): Promise<{
    ok: boolean;
    errorCode: string | undefined;
    stderr: string;
    stdout: string;
    statePath: string;
    sidecarPath: string;
    dir: string;
  }> {
    const dir = mkdtempSync(path.join(tmpdir(), 'pw-v5-setup-'));
    workspaces.push(dir);
    const statePath = path.join(dir, 'auth', 'setup-sys_live.json');
    const sidecarPath = path.join(dir, 'auth', 'setup-sys_live.session.json');
    const built = await buildAuthSetupSpec(loginSnapshot(), {
      statePath,
      sessionStoragePath: sidecarPath,
      allowedDomains: ['127.0.0.1'],
    });
    expect(built.ok).toBe(true);
    let source = built.source ?? '';
    if (stripFsImport) {
      // 对照：模拟修复前产物（仅仅去掉 import fs 这一行，其余逐字节不动）
      source = source
        .split('\n')
        .filter((line) => line !== "import fs from 'node:fs';")
        .join('\n');
    }
    const runner = new PlaywrightTestRunner();
    const result = await runner.runAuthSetup({
      workspaceDir: dir,
      setupDir: path.join(dir, 'auth-setup'),
      setupSource: source,
      statePath,
      sessionStoragePath: sidecarPath,
      timeoutMs: 120_000,
    });
    return {
      ok: result.ok,
      errorCode: result.error?.code,
      stderr: result.stderr,
      stdout: result.stdout,
      statePath,
      sidecarPath,
      dir,
    };
  }

  it('修复后：真实 setup 跑通（1 passed），产出 storageState 与含 sessionStorage token 的 sidecar', async () => {
    const result = await runSetupAgain(false);
    expect(result.errorCode, result.stderr + '\n' + result.stdout).toBeUndefined();
    expect(result.ok).toBe(true);
    // 官方 storageState 只有 cookies+origins，不含 token（证明 sidecar 是唯一载体）
    const state = JSON.parse(readFileSync(result.statePath, 'utf8')) as { cookies: unknown[]; origins: unknown[] };
    expect(Array.isArray(state.cookies)).toBe(true);
    expect(readFileSync(result.statePath, 'utf8')).not.toContain(TOKEN);
    expect(existsSync(result.sidecarPath)).toBe(true);
    const sidecar = JSON.parse(readFileSync(result.sidecarPath, 'utf8')) as {
      format: string;
      source: string;
      origins: { origin: string; items: { name: string; value: string }[] }[];
    };
    expect(sidecar.format).toBe('pw-auto-session-storage/1');
    expect(sidecar.source).toBe('setup');
    const entry = sidecar.origins.find((item) => item.origin === origin);
    expect(entry, JSON.stringify(sidecar.origins)).toBeDefined();
    expect(entry?.items).toContainEqual({ name: TOKEN_NAME, value: TOKEN });
  }, 180_000);

  it('修复前对照：去掉 import fs 同一份产物 → setup 失败（ReferenceError: fs is not defined）', async () => {
    const result = await runSetupAgain(true);
    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('AUTH_SETUP_FAILED');
    const output = result.stderr + '\n' + result.stdout;
    expect(output).toContain('fs is not defined');
    expect(existsSync(result.sidecarPath)).toBe(false);
  }, 180_000);

  it('t11 真实链路：ETMS 量级 sessionStorage（13322/12925 字符 + 超 64KiB 项）→ setup 落盘裁剪后 readSessionSeed 读回 ok', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pw-v5-setup-etms-'));
    workspaces.push(dir);
    const statePath = path.join(dir, 'auth', 'setup-sys_etms.json');
    const sidecarPath = path.join(dir, 'auth', 'setup-sys_etms.session.json');
    const built = await buildAuthSetupSpec(
      {
        caseId: 'case_session_login_etms',
        name: '会话登录配方 ETMS',
        mode: 'steps',
        steps: [
          { id: 's1', action: 'goto', url: baseUrl + '/session-login-etms' },
          { id: 's2', action: 'click', target: { by: 'testId', testId: 'session-login-submit' } },
          { id: 's3', action: 'expectVisible', target: { by: 'testId', testId: 'session-protected-content' } },
        ],
        code: null,
        tags: [],
      },
      { statePath, sessionStoragePath: sidecarPath, allowedDomains: ['127.0.0.1'] },
    );
    expect(built.ok).toBe(true);
    const result = await new PlaywrightTestRunner().runAuthSetup({
      workspaceDir: dir,
      setupDir: path.join(dir, 'auth-setup'),
      setupSource: built.source ?? '',
      statePath,
      sessionStoragePath: sidecarPath,
      timeoutMs: 120_000,
    });
    expect(result.ok, result.stderr + '\n' + result.stdout).toBe(true);
    expect(result.sessionStorage).not.toBeNull();
    expect(result.sessionStorage?.origins).toEqual([origin]);

    // 写出的 sidecar 必须能被 readSessionSeed 读回（旧实现：13KB value 超 8192 → 整份 invalid）
    const check = await readSessionSeed(sidecarPath);
    expect(check.ok, JSON.stringify(check)).toBe(true);
    if (!check.ok) return;
    const items = check.seed.origins.find((entry) => entry.origin === origin)?.items ?? [];
    const names = items.map((item) => item.name);
    expect(names).toContain(TOKEN_NAME);
    expect(names).toContain('appUserInfo');
    expect(names).toContain('routers');
    // 超 64 KiB 的项被整项丢弃（不截断字符串），不落盘
    expect(names).not.toContain('overLimit');
    expect(items.find((item) => item.name === 'appUserInfo')?.value.length).toBe(13322);
    expect(items.find((item) => item.name === 'routers')?.value.length).toBe(12925);
    // 裁剪计数出现在 setup 输出（console.warn），且不含绝对路径
    const output = result.stdout + '\n' + result.stderr;
    expect(output).toContain('已按上限裁剪');
    expect(output).toContain('丢弃超限 items 1 项');
    expect(output).not.toContain(dir);
  }, 180_000);
});

describe('config 零 diff（C2）：auth.sessionStoragePath 不改变 config 文本', () => {
  function options(overrides: Partial<ResolvedEngineRunOptions> = {}): ResolvedEngineRunOptions {
    return { ...DEFAULT_ENGINE_RUN_OPTIONS, ...overrides };
  }
  const BASE_INPUT = {
    workspaceDir: path.resolve('/ws'),
    specsDir: path.resolve('/ws/specs'),
    outputDir: path.resolve('/ws/test-results'),
    reportPath: path.resolve('/ws/report.json'),
  };

  it('带 sessionStoragePath 与不带时 config 文本逐字节相等', () => {
    const without = buildPlaywrightConfig({ ...BASE_INPUT, options: options(), auth: { mode: 'state', statePath: STATE } });
    const withSeed = buildPlaywrightConfig({
      ...BASE_INPUT,
      options: options(),
      auth: { mode: 'state', statePath: STATE, sessionStoragePath: SEED },
    });
    expect(withSeed.content).toBe(without.content);
    expect(withSeed.content).not.toContain('session.json');
    expect(withSeed.content).not.toContain('sessionStorage');
  });

  it('sessionStoragePath 必须是绝对路径（相对路径抛错）', () => {
    expect(() =>
      buildPlaywrightConfig({
        ...BASE_INPUT,
        options: options(),
        auth: { mode: 'state', statePath: STATE, sessionStoragePath: 'rel/seed.session.json' },
      }),
    ).toThrowError(/绝对路径/);
  });

  it('resolveEngineRunOptions：sessionStoragePath 原样透传；缺省不补全；相对路径抛 RangeError', () => {
    const withSeed = resolveEngineRunOptions({ auth: { mode: 'state', statePath: STATE, sessionStoragePath: SEED } });
    expect(withSeed.auth).toEqual({ mode: 'state', statePath: STATE, sessionStoragePath: SEED });
    const withoutSeed = resolveEngineRunOptions({ auth: { mode: 'state', statePath: STATE } });
    expect(withoutSeed.auth).toEqual({ mode: 'state', statePath: STATE });
    expect('sessionStoragePath' in (withoutSeed.auth ?? {})).toBe(false);
    expect(() => resolveEngineRunOptions({ auth: { mode: 'state', statePath: STATE, sessionStoragePath: 'rel.session.json' } })).toThrow(RangeError);
  });
});

describe('seed init script · 运行时 origin 守卫（与生成 fixture 同语义）', () => {
  it('只对匹配 origin 写入；不匹配不写；sessionStorage 抛错时不外抛（try/catch）', async () => {
    const captured: { script: (arg: { target: string; entries: { name: string; value: string }[] }) => void; arg: { target: string; entries: { name: string; value: string }[] } }[] = [];
    const fakeContext = {
      addInitScript: async (script: (arg: { target: string; entries: { name: string; value: string }[] }) => void, arg: { target: string; entries: { name: string; value: string }[] }) => {
        captured.push({ script, arg });
        return undefined;
      },
    };
    await registerSessionSeedInitScripts(fakeContext, [
      { origin: 'http://a.example.com', items: [{ name: 'token', value: 'v1' }] },
      { origin: 'http://b.example.com', items: [{ name: 'other', value: 'v2' }] },
    ]);
    expect(captured).toHaveLength(2);
    expect(captured[0]?.arg).toEqual({ target: 'http://a.example.com', entries: [{ name: 'token', value: 'v1' }] });

    const store = new Map<string, string>();
    const sandbox: {
      location: { origin: string };
      sessionStorage: { setItem(name: string, value: string): void };
    } = {
      location: { origin: 'http://third-party.example.com' },
      sessionStorage: { setItem: (name, value) => void store.set(name, value) },
    };
    const invoke = (index: number): void => {
      const entry = captured[index];
      if (entry === undefined) throw new Error('missing captured script');
      const code = '(' + entry.script.toString() + ')(' + JSON.stringify(entry.arg) + ')';
      vm.runInNewContext(code, sandbox);
    };

    // 不同 origin → 不写（第三方页面 / iframe 拿不到 token）
    invoke(0);
    expect(store.size).toBe(0);
    // 命中 origin → 写入全部条目
    sandbox.location.origin = 'http://a.example.com';
    invoke(0);
    expect(store.get('token')).toBe('v1');
    expect(store.size).toBe(1);
    // 第二个 origin 的脚本在 a 上同样不写
    invoke(1);
    expect(store.size).toBe(1);
    sandbox.location.origin = 'http://b.example.com';
    invoke(1);
    expect(store.get('other')).toBe('v2');
    // sessionStorage 不可访问（抛错）→ 被 try/catch 吞掉，不外抛
    sandbox.sessionStorage.setItem = () => {
      throw new Error('SecurityError');
    };
    sandbox.location.origin = 'http://a.example.com';
    expect(() => invoke(0)).not.toThrow();
  });
});

/**
 * t11（ETMS 真实验收暴露的 blocker）：setup 采集段**落盘前按 SESSION_SEED_LIMITS 裁剪**，保证写读一致。
 *
 * 真实站点 ETMS 的 sessionStorage 里 `appUserInfo` 13322 字符、`routers` 12925 字符，旧实现原样落盘，
 * 读侧按 maxValueLength=8192 逐项校验 → 整份 sidecar 判 AUTH_SESSION_SEED_INVALID、注入被闸门拒绝。
 * 这里把**生成的采集段**放进 vm 沙箱真实执行（fake context.pages() + 捕获 fs.writeFileSync 内容），
 * 再用 readSessionSeed 读回，锁定「写出的文件一定能被读回」。
 */
describe('t11：setup 采集段按 SESSION_SEED_LIMITS 裁剪（写读一致）', () => {
  interface FakePage {
    url: string;
    items: { name: string; value: string }[];
  }

  async function runCollection(pages: FakePage[]): Promise<{ ok: boolean; error: string | null; text: string; warns: string[] }> {
    const built = await buildAuthSetupSpec(snapshot({ steps: [] }), {
      statePath: STATE,
      sessionStoragePath: SEED,
      allowedDomains: ['app.example.com'],
    });
    expect(built.ok).toBe(true);
    const source = built.source ?? '';
    const body = linesOf(source)
      .filter((line) => !line.startsWith('// generated by'))
      .join('\n')
      .replace(/^import \{([^}]+)\} from '@playwright\/test';$/m, (_m, names: string) => {
        const aliases = names
          .split(',')
          .map((raw) => raw.trim())
          .map((raw) => {
            const match = /^(\w+)(?:\s+as\s+(\w+))?$/.exec(raw);
            return match === null ? '' : `${match[1]}: ${match[2] ?? match[1]}`;
          })
          .filter((entry) => entry !== '')
          .join(', ');
        return `const { ${aliases} } = __pwTest;`;
      })
      .replace(/^import fs from 'node:fs';$/m, 'const fs = __pwFs;');

    const warns: string[] = [];
    let writtenText = '';
    const captured: { callback: ((args: Record<string, unknown>) => Promise<void>) | null } = { callback: null };
    const fakeTest = Object.assign(
      (title: string, callback: (args: Record<string, unknown>) => Promise<void>) => {
        if (title.includes('示例用例')) captured.callback = callback;
      },
      {
        describe: (_name: string, fn: () => void) => fn(),
        describeConfigure: () => undefined,
        step: async (_title: string, fn: () => Promise<void>) => fn(),
        skip: () => undefined,
      },
    );
    const sandbox = {
      __pwTest: { test: fakeTest, setup: fakeTest, expect: () => undefined, pwAutoBaseTest: fakeTest },
      __pwFs: {
        writeFileSync: (target: string, content: string) => {
          if (target !== SEED) throw new Error('写到非预期路径：' + target);
          writtenText = content;
        },
      },
      console: { ...console, warn: (...args: unknown[]) => warns.push(args.map(String).join(' ')) },
      URL,
      JSON,
      Date,
      String,
      Array,
      Object,
      Buffer,
    };
    vm.runInNewContext(body, sandbox);
    const testCallback = captured.callback;
    if (testCallback === null) return { ok: false, error: '未捕获到 setup 用例回调', text: writtenText, warns };
    const context = {
      pages: () =>
        pages.map((page) => ({
          isClosed: () => false,
          url: () => page.url,
          sessionStorage: { items: async () => page.items },
        })),
      storageState: async () => undefined,
    };
    try {
      await testCallback({ page: {}, context });
      return { ok: true, error: null, text: writtenText, warns };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), text: writtenText, warns };
    }
  }

  async function readBack(text: string): Promise<{ ok: boolean; reason?: string; message?: string; seed?: unknown }> {
    const dir = mkdtempSync(path.join(tmpdir(), 'pw-v5-trim-'));
    try {
      const file = path.join(dir, 'probe.session.json');
      writeFileSync(file, text, 'utf8');
      return await readSessionSeed(file);
    } finally {
      await removeDirWithRetry(dir);
    }
  }

  it('③采集段生成代码含裁剪逻辑（limits 字面量 / 超限丢弃计数 / 字节回退 / console.warn 计数）', () => {
    const lines = buildSetupSessionStorageCollectionLines({ sessionStoragePath: SEED, allowedDomains: ['app.example.com'] });
    const joined = lines.join('\n');
    expect(joined).toContain('seedLimits');
    expect(joined).toContain('maxValueLength');
    expect(joined).toContain('maxNameLength');
    expect(joined).toContain('maxItemsPerOrigin');
    expect(joined).toContain('maxOrigins');
    expect(joined).toContain('maxBytes');
    expect(joined).toContain('droppedItems');
    expect(joined).toContain('droppedOrigins');
    expect(joined).toContain('console.warn');
    // 计数文案只出现文件名，不含绝对路径
    const warnLine = lines.find((line) => line.includes('console.warn')) ?? '';
    expect(warnLine).toContain('setup-sys_1.session.json');
    expect(warnLine).not.toContain(SEED);
    // limits 数值来自 contracts 的 SESSION_SEED_LIMITS（单一事实来源）
    expect(joined).toContain('"maxValueLength":' + String(SESSION_SEED_LIMITS.maxValueLength));
    expect(joined).toContain('"maxItemsPerOrigin":' + String(SESSION_SEED_LIMITS.maxItemsPerOrigin));
    expect(joined).toContain('"maxOrigins":' + String(SESSION_SEED_LIMITS.maxOrigins));
    expect(joined).toContain('"maxBytes":' + String(SESSION_SEED_LIMITS.maxBytes));
  });

  it('ETMS 真实量级（appUserInfo 13322 / routers 12925 字符）不再被丢：写出文件 readSessionSeed 读回 ok，且无裁剪告警', async () => {
    const items = [
      { name: 'token', value: 't'.repeat(216) },
      { name: 'shipCalWeightRound', value: 'w'.repeat(779) },
      { name: 'appUserInfo', value: 'u'.repeat(13322) },
      { name: 'routers', value: 'r'.repeat(12925) },
      { name: 'shipCalType', value: 'c'.repeat(738) },
    ];
    const run = await runCollection([{ url: 'http://app.example.com/protected', items }]);
    expect(run.ok, run.error ?? '').toBe(true);
    expect(run.warns).toEqual([]);
    const back = await readBack(run.text);
    expect(back.ok, JSON.stringify(back)).toBe(true);
    if (back.ok) {
      const seed = back.seed as { origins: { origin: string; items: { name: string; value: string }[] }[] };
      expect(seed.origins[0]?.origin).toBe('http://app.example.com');
      expect(seed.origins[0]?.items.map((item) => item.name)).toEqual(items.map((item) => item.name));
      expect(seed.origins[0]?.items.find((item) => item.name === 'appUserInfo')?.value.length).toBe(13322);
    }
  });

  it('②超 65536 的 value 被丢弃并计数可见（console.warn 含丢弃数、不含绝对路径），文件仍可读', async () => {
    const run = await runCollection([
      {
        url: 'http://app.example.com/protected',
        items: [
          { name: 'token', value: 'keep-me' },
          { name: 'huge', value: 'x'.repeat(SESSION_SEED_LIMITS.maxValueLength + 1) },
          { name: 'n'.repeat(SESSION_SEED_LIMITS.maxNameLength + 1), value: 'name-too-long' },
          { name: '', value: 'empty-name' },
        ],
      },
    ]);
    expect(run.ok, run.error ?? '').toBe(true);
    expect(run.warns).toHaveLength(1);
    expect(run.warns[0]).toContain('丢弃超限 items 3 项');
    expect(run.warns[0]).toContain('setup-sys_1.session.json');
    expect(run.warns[0]).not.toContain(SEED);
    const back = await readBack(run.text);
    expect(back.ok, JSON.stringify(back)).toBe(true);
    if (back.ok) {
      const seed = back.seed as { origins: { items: { name: string; value: string }[] }[] };
      expect(seed.origins[0]?.items).toEqual([{ name: 'token', value: 'keep-me' }]);
    }
  });

  it('items 超 200 截断到 200、origins 超 50 截断到 50，计数可见且文件可读', async () => {
    const manyItems = Array.from({ length: 205 }, (_, index) => ({ name: 'k' + String(index), value: 'v' + String(index) }));
    const runItems = await runCollection([{ url: 'http://app.example.com/protected', items: manyItems }]);
    expect(runItems.ok, runItems.error ?? '').toBe(true);
    expect(runItems.warns.join('\n')).toContain('丢弃超限 items 5 项');
    const backItems = await readBack(runItems.text);
    expect(backItems.ok, JSON.stringify(backItems)).toBe(true);
    if (backItems.ok) {
      const seed = backItems.seed as { origins: { items: unknown[] }[] };
      expect(seed.origins[0]?.items).toHaveLength(200);
    }

    const manyOrigins = Array.from({ length: 55 }, (_, index) => ({
      url: 'http://app.example.com:' + String(8000 + index) + '/p',
      items: [{ name: 'token', value: 'v' + String(index) }],
    }));
    const runOrigins = await runCollection(manyOrigins);
    expect(runOrigins.ok, runOrigins.error ?? '').toBe(true);
    expect(runOrigins.warns.join('\n')).toContain('origins 5 个');
    const backOrigins = await readBack(runOrigins.text);
    expect(backOrigins.ok, JSON.stringify(backOrigins)).toBe(true);
    if (backOrigins.ok) {
      const seed = backOrigins.seed as { origins: unknown[] };
      expect(seed.origins).toHaveLength(50);
    }
  });

  it('总字节超 1 MiB 时截断（保留靠前 origins/items），写出文件 ≤ 1 MiB 且 readSessionSeed 读回 ok', async () => {
    // 每个 origin 20 项 × 60000 字符 ≈ 1.2 MB → 单 origin 就超 1 MiB，必须在 origin 内按 items 截断
    const big = (tag: string) =>
      Array.from({ length: 20 }, (_, index) => ({ name: 'k' + String(index), value: tag.repeat(60000).slice(0, 60000) }));
    const pages = [
      { url: 'http://app.example.com:8001/a', items: big('a') },
      { url: 'http://app.example.com:8002/b', items: big('b') },
    ];
    const run = await runCollection(pages);
    expect(run.ok, run.error ?? '').toBe(true);
    expect(Buffer.byteLength(run.text, 'utf8')).toBeLessThanOrEqual(SESSION_SEED_LIMITS.maxBytes);
    expect(run.warns.join('\n')).toMatch(/丢弃超限 items \d+ 项/);
    const back = await readBack(run.text);
    expect(back.ok, JSON.stringify(back)).toBe(true);
    if (back.ok) {
      const seed = back.seed as { origins: { origin: string; items: { value: string }[] }[] };
      // 至少保留了第一条 origin 的前若干项（截断而非清空）
      expect(seed.origins.length).toBeGreaterThanOrEqual(1);
      expect(seed.origins[0]?.origin).toBe('http://app.example.com:8001');
      expect(seed.origins[0]?.items.length).toBeGreaterThan(0);
      expect(seed.origins[0]?.items.length).toBeLessThan(20);
    }
  });
});
