/**
 * v5：verifyStorageState 的 sidecar（seed）分支单测（t4-F2）。
 *
 * 契约 §1.1 S3 / 设计 §7：verifyStorageState 必须能把 sidecar 注册为 context 级 init script，
 * 否则对「token 只在 sessionStorage」的站点会永远误判「被重定向到登录页」。
 *
 * 这里用**注入的假 Playwright 运行时**（不启真浏览器）锁定四件事：
 * 1. 合法 sidecar → sessionSeedApplied=true，且 addInitScript 在 newPage() 之前注册（顺序即语义）；
 * 2. 未配置 sidecar → sessionSeedApplied=false、warning=null（行为与 v4 一致）；
 * 3. sidecar 缺失/非法 → false + AUTH_SESSION_SEED_INVALID 前缀 warning，且**不抛**、继续校验；
 * 4. 文案只含文件名（不含绝对路径），且 finalUrl 判定沿用 isLoginUrl。
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { verifyStorageState } from '../index.ts';
import type { PlaywrightApi } from '../playwrightCli.ts';
import { removeDirWithRetry } from './helpers/fs-cleanup.ts';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeDirWithRetry(dir);
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'pw-verify-seed-'));
  dirs.push(dir);
  return dir;
}

function writeState(dir: string): string {
  const file = path.join(dir, 'setup-sys_1.json');
  writeFileSync(file, JSON.stringify({ cookies: [], origins: [] }), 'utf8');
  return file;
}

function writeSeed(dir: string, body: unknown): string {
  const file = path.join(dir, 'setup-sys_1.session.json');
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  return file;
}

function validSeed(origin = 'http://app.example.com'): unknown {
  return {
    format: 'pw-auto-session-storage/1',
    capturedAt: '2026-12-16T04:00:00.000Z',
    source: 'setup',
    origins: [{ origin, items: [{ name: 'token', value: ['SECRET', 'VERIFY', '42'].join('-') }] }],
  };
}

interface FakeTrace {
  /** 调用顺序（'addInitScript' / 'newPage' / 'goto'），用于锁定「先注册后开页」 */
  order: string[];
  initScripts: { target: string; entries: { name: string; value: string }[] }[];
}

/**
 * 假官方运行时：只有 verifyStorageState 用到的四个方法。
 * finalUrlOf 决定「页面最终落在哪」——用来分别模拟「种子生效」与「落回登录页」。
 */
function fakeApi(finalUrlOf: (options: { storageState: unknown }) => string): { api: PlaywrightApi; trace: FakeTrace } {
  const trace: FakeTrace = { order: [], initScripts: [] };
  let contextStorageState: unknown = null;
  const page = {
    goto: async () => {
      trace.order.push('goto');
      return undefined;
    },
    url: () => finalUrlOf({ storageState: contextStorageState }),
    close: async () => undefined,
  };
  const context = {
    addInitScript: async (
      _script: (arg: { target: string; entries: { name: string; value: string }[] }) => void,
      arg: { target: string; entries: { name: string; value: string }[] },
    ) => {
      trace.order.push('addInitScript');
      trace.initScripts.push(arg);
      return undefined;
    },
    storageState: async () => undefined,
    pages: () => [page],
    newPage: async () => {
      trace.order.push('newPage');
      return page;
    },
    close: async () => undefined,
  };
  const browser = {
    contexts: () => [context],
    newContext: async (options?: Record<string, unknown>) => {
      contextStorageState = options?.['storageState'];
      return context;
    },
    close: async () => undefined,
  };
  const api = {
    chromium: {
      connectOverCDP: async () => browser,
      launch: async () => browser,
    },
  } as unknown as PlaywrightApi;
  return { api, trace };
}

describe('verifyStorageState · sidecar（seed）分支（t4-F2）', () => {
  it('合法 sidecar → sessionSeedApplied=true；addInitScript 在 newPage 之前；命中 origin 判 ready', async () => {
    const dir = tempDir();
    const statePath = writeState(dir);
    const seedPath = writeSeed(dir, validSeed());
    const { api, trace } = fakeApi(() => 'http://app.example.com/protected');

    const result = await verifyStorageState({
      statePath,
      url: 'http://app.example.com/protected',
      sessionStoragePath: seedPath,
      api,
    });

    expect(result.ok).toBe(true);
    expect(result.redirectedToLogin).toBe(false);
    expect(result.reason).toBeNull();
    expect(result.sessionSeedApplied).toBe(true);
    expect(result.sessionSeedWarning).toBeNull();
    // 语义锁定：必须先注册 init script 再开页（否则首次导航拿不到 token）
    expect(trace.order).toEqual(['addInitScript', 'newPage', 'goto']);
    expect(trace.initScripts).toHaveLength(1);
    expect(trace.initScripts[0]?.target).toBe('http://app.example.com');
    expect(trace.initScripts[0]?.entries).toEqual([{ name: 'token', value: ['SECRET', 'VERIFY', '42'].join('-') }]);
  });

  it('无 sidecar（未配置）→ sessionSeedApplied=false、warning=null，不注册任何 init script（与 v4 一致）', async () => {
    const dir = tempDir();
    const statePath = writeState(dir);
    const { api, trace } = fakeApi(() => 'http://app.example.com/protected');

    const result = await verifyStorageState({ statePath, url: 'http://app.example.com/protected', api });

    expect(result.ok).toBe(true);
    expect(result.sessionSeedApplied).toBe(false);
    expect(result.sessionSeedWarning).toBeNull();
    expect(trace.initScripts).toEqual([]);
    expect(trace.order).toEqual(['newPage', 'goto']);
  });

  it('sidecar 缺失 → false + AUTH_SESSION_SEED_INVALID 前缀 warning；继续校验（不抛）', async () => {
    const dir = tempDir();
    const statePath = writeState(dir);
    const missing = path.join(dir, 'gone.session.json');
    const { api, trace } = fakeApi(() => 'http://app.example.com/login');

    const result = await verifyStorageState({ statePath, url: 'http://app.example.com/protected', sessionStoragePath: missing, api });

    expect(result.sessionSeedApplied).toBe(false);
    expect(result.sessionSeedWarning ?? '').toMatch(/^AUTH_SESSION_SEED_INVALID：/);
    expect(result.sessionSeedWarning ?? '').toContain('gone.session.json');
    expect(result.sessionSeedWarning ?? '').not.toContain(dir);
    // 按无种子继续判定：这次确实落回登录页
    expect(result.redirectedToLogin).toBe(true);
    expect(result.ok).toBe(false);
    expect(trace.initScripts).toEqual([]);
  });

  it('sidecar 非法（坏 JSON / 超 1 MiB）→ false + warning，且不抛', async () => {
    const dir = tempDir();
    const statePath = writeState(dir);

    const brokenPath = writeSeed(dir, '{not json');
    const broken = await verifyStorageState({
      statePath,
      url: 'http://app.example.com/protected',
      sessionStoragePath: brokenPath,
      api: fakeApi(() => 'http://app.example.com/protected').api,
    });
    expect(broken.sessionSeedApplied).toBe(false);
    expect(broken.sessionSeedWarning ?? '').toMatch(/^AUTH_SESSION_SEED_INVALID：/);
    expect(broken.sessionSeedWarning ?? '').toContain('setup-sys_1.session.json');

    const hugePath = path.join(dir, 'huge.session.json');
    writeFileSync(hugePath, JSON.stringify(validSeed()) + ' '.repeat(1024 * 1024 + 16), 'utf8');
    const huge = await verifyStorageState({
      statePath,
      url: 'http://app.example.com/protected',
      sessionStoragePath: hugePath,
      api: fakeApi(() => 'http://app.example.com/protected').api,
    });
    expect(huge.sessionSeedApplied).toBe(false);
    expect(huge.sessionSeedWarning ?? '').toContain('1 MiB');
    expect(huge.sessionSeedWarning ?? '').not.toContain(dir);
  });

  it('seed 生效 → 最终 URL 在受保护页（ready）；无 seed 同一地址落回登录页（反证 seed 是唯一差别）', async () => {
    const dir = tempDir();
    const statePath = writeState(dir);
    const seedPath = writeSeed(dir, validSeed());
    const finalUrl = 'http://app.example.com/protected';

    const withSeed = await verifyStorageState({
      statePath,
      url: finalUrl,
      sessionStoragePath: seedPath,
      api: fakeApi(() => finalUrl).api,
    });
    expect(withSeed.sessionSeedApplied).toBe(true);
    expect(withSeed.redirectedToLogin).toBe(false);

    // 同一个 URL、同一个假运行时，只是不给 seed → 模拟「被重定向到登录页」的判定路径
    const withoutSeed = await verifyStorageState({
      statePath,
      url: finalUrl,
      api: fakeApi(() => 'http://app.example.com/login?next=%2Fprotected').api,
    });
    expect(withoutSeed.sessionSeedApplied).toBe(false);
    expect(withoutSeed.redirectedToLogin).toBe(true);
    expect(withoutSeed.reason).toContain('登录页');
  });
});
