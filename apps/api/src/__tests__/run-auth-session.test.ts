/**
 * v5：run 侧的 sessionStorage sidecar 传递与快照字段
 * 对应 docs/SESSION_STORAGE_AUTH_CONTRACT.md §6.3 `run-auth-session.test.ts`。
 *
 * 假引擎记录每次 `engine.run` 收到的 options.auth，断言：
 * - 有 sidecar 且域名命中 → 传 `sessionStoragePath`，run.auth.sessionStorageInjected=true；
 * - sidecar 缺失 → 不传路径、无 AUTH_SESSION_* 告警；
 * - 与 system.domains 无交集 → 不传 + AUTH_SESSION_ORIGIN_MISMATCH；
 * - sidecar 损坏 → 不传 + AUTH_SESSION_SEED_INVALID；
 * - injectSessionStorage=off / PW_AUTH_SESSION_STORAGE=0 → 不传（但仍展示）。
 */

import { existsSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { call, cleanupDir, makeTempDir, startApi, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';
import { SESSION_SEED_FORMAT } from '@pw-auto/contracts';
import { sessionSeedPathFor } from '@pw-auto/automation';

const TOKEN_VALUE = ['SECRET', 'RUN', 'TOKEN', '9c31'].join('-');

interface AuthOption {
  mode?: string;
  statePath?: string;
  sessionStoragePath?: string;
}

function seedOf(origin: string): string {
  return JSON.stringify({
    format: SESSION_SEED_FORMAT,
    capturedAt: '2026-12-16T04:00:00.000Z',
    source: 'upload',
    origins: [{ origin, items: [{ name: 'token', value: TOKEN_VALUE }] }],
  });
}

async function waitStatus(api: TestApi, runId: string, allowed: string[] = ['passed', 'failed', 'error', 'cancelled']): Promise<void> {
  for (let index = 0; index < 200; index += 1) {
    const detail = await call<{ data: { status: string } }>(api.baseUrl, 'GET', '/api/v1/runs/' + runId);
    if (allowed.includes(detail.body.data.status)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('run 未在预期时间内终结');
}

async function setupRunEnvironment(options: {
  config?: Record<string, unknown>;
  withSeed?: 'ok' | 'missing' | 'mismatch-origin' | 'broken';
  origin?: string;
}): Promise<{ api: TestApi; dir: string; fake: ReturnType<typeof createFakeEngine>; runId: string; seedPath: string }> {
  const dir = makeTempDir();
  const fake = createFakeEngine();
  const api = await startApi({ engine: fake, config: { dataDir: dir, ...(options.config ?? {}) } });
  const services = api.app.services;
  const system = services.systems.create({
    name: 'S',
    baseUrl: 'http://127.0.0.1:4174',
    domains: ['127.0.0.1'],
    enabled: true,
  });
  const profile = services.auth.upload(
    {
      name: 'P',
      storageState: {
        cookies: [
          {
            name: 'sid',
            value: 'cookie-value',
            domain: '127.0.0.1',
            path: '/',
            expires: Math.floor((Date.now() + 48 * 3600_000) / 1000),
          },
        ],
        origins: [],
      },
    },
    'test',
  );
  services.auth.putSettings(
    system.id,
    { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: false, enabled: true },
    'test',
  );
  const seedPath = sessionSeedPathFor(services.auth.statePathOf(profile.id));
  if (options.withSeed === 'ok') writeFileSync(seedPath, seedOf(options.origin ?? 'http://127.0.0.1:4174'), 'utf8');
  if (options.withSeed === 'mismatch-origin') writeFileSync(seedPath, seedOf(options.origin ?? 'http://elsewhere.example.com'), 'utf8');
  if (options.withSeed === 'broken') writeFileSync(seedPath, '{not-json ' + TOKEN_VALUE, 'utf8');

  const createdCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
    name: '受保护页用例',
    steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/protected' }],
    systemId: system.id,
  });
  const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId: createdCase.body.data.id },
  });
  const runId = run.body.data.id;
  await waitStatus(api, runId);
  return { api, dir, fake, runId, seedPath };
}

function authOf(fake: ReturnType<typeof createFakeEngine>, index = 0): AuthOption | undefined {
  const request = fake.calls[index];
  return (request?.options as { auth?: AuthOption } | undefined)?.auth;
}

describe('v5：run 引擎 auth 传递（sidecar 闸门）', () => {
  it('sidecar 命中域名 → options.auth.sessionStoragePath = 派生路径；run.auth.sessionStorageInjected=true', async () => {
    const ctx = await setupRunEnvironment({ withSeed: 'ok' });
    try {
      expect(authOf(ctx.fake)?.mode).toBe('state');
      expect(authOf(ctx.fake)?.sessionStoragePath).toBe(ctx.seedPath);
      const detail = await call<{ data: Record<string, unknown> }>(ctx.api.baseUrl, 'GET', '/api/v1/runs/' + ctx.runId);
      const auth = detail.body.data['auth'] as { sessionStorageInjected?: boolean } | null;
      expect(auth?.sessionStorageInjected).toBe(true);
      const authCases = detail.body.data['authCases'] as { plan: { sessionStorageInjected?: boolean } }[];
      expect(authCases[0]?.plan.sessionStorageInjected).toBe(true);
      // token 值绝不进响应（只回路径/元数据，路径仅内部）
      expect(JSON.stringify(detail.body)).not.toContain(TOKEN_VALUE);
      expect(JSON.stringify(detail.body)).not.toContain('session.json');
    } finally {
      await ctx.api.close();
      cleanupDir(ctx.dir);
    }
  });

  it('sidecar 缺失 → 不传 sessionStoragePath；无 AUTH_SESSION_* 告警；sessionStorageInjected=false', async () => {
    const ctx = await setupRunEnvironment({ withSeed: 'missing' });
    try {
      expect(authOf(ctx.fake)?.sessionStoragePath).toBeUndefined();
      const detail = await call<{ data: { auth: { sessionStorageInjected?: boolean } | null; diagnostics: { warnings: string[] } } }>(
        ctx.api.baseUrl,
        'GET',
        '/api/v1/runs/' + ctx.runId,
      );
      expect(detail.body.data.auth?.sessionStorageInjected).toBe(false);
      const warnings = detail.body.data.diagnostics.warnings.filter((line) => line.startsWith('AUTH_SESSION_'));
      expect(warnings).toEqual([]);
    } finally {
      await ctx.api.close();
      cleanupDir(ctx.dir);
    }
  });

  it('sidecar origins 与 system.domains 无交集 → 不传 + warning AUTH_SESSION_ORIGIN_MISMATCH', async () => {
    const ctx = await setupRunEnvironment({ withSeed: 'mismatch-origin' });
    try {
      expect(authOf(ctx.fake)?.sessionStoragePath).toBeUndefined();
      const detail = await call<{ data: { auth: { sessionStorageInjected?: boolean } | null; diagnostics: { warnings: string[] } } }>(
        ctx.api.baseUrl,
        'GET',
        '/api/v1/runs/' + ctx.runId,
      );
      expect(detail.body.data.auth?.sessionStorageInjected).toBe(false);
      const mismatch = detail.body.data.diagnostics.warnings.find((line) => line.startsWith('AUTH_SESSION_ORIGIN_MISMATCH：'));
      expect(mismatch).toBeDefined();
      expect(mismatch ?? '').toContain('elsewhere.example.com');
      expect(mismatch ?? '').not.toContain(TOKEN_VALUE);
    } finally {
      await ctx.api.close();
      cleanupDir(ctx.dir);
    }
  });

  it('sidecar 损坏 → 不传 + warning AUTH_SESSION_SEED_INVALID（不阻断运行）', async () => {
    const ctx = await setupRunEnvironment({ withSeed: 'broken' });
    try {
      expect(authOf(ctx.fake)?.sessionStoragePath).toBeUndefined();
      const detail = await call<{ data: { status: string; diagnostics: { warnings: string[] } } }>(
        ctx.api.baseUrl,
        'GET',
        '/api/v1/runs/' + ctx.runId,
      );
      const invalid = detail.body.data.diagnostics.warnings.find((line) => line.startsWith('AUTH_SESSION_SEED_INVALID：'));
      expect(invalid).toBeDefined();
      expect(invalid ?? '').toContain('.session.json');
      expect(invalid ?? '').not.toContain(TOKEN_VALUE);
      expect(invalid ?? '').not.toContain(ctx.dir);
      expect(detail.body.data.status).toBe('passed');
    } finally {
      await ctx.api.close();
      cleanupDir(ctx.dir);
    }
  });

  it('injectSessionStorage=off → 采集/展示仍在，但不注入（不传路径），sessionStorageInjected=false', async () => {
    const ctx = await setupRunEnvironment({ withSeed: 'ok' });
    try {
      const services = ctx.api.app.services;
      const systems = services.systems.list({ limit: 5, order: 'desc' });
      const systemId = systems.items[0]?.id ?? '';
      services.auth.putSettings(
        systemId,
        {
          strategy: 'local-browser',
          profileId: services.auth.list({ limit: 1, order: 'desc' }).items[0]?.id ?? '',
          localSource: 'cdp',
          allowLocalBrowser: false,
          autoRefresh: false,
          enabled: true,
          injectSessionStorage: 'off',
        },
        'test',
      );
      const createdCase = await call<{ data: { id: string } }>(ctx.api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'off 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/protected' }],
        systemId,
      });
      ctx.fake.calls.length = 0;
      const run = await call<{ data: { id: string } }>(ctx.api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: createdCase.body.data.id },
      });
      await waitStatus(ctx.api, run.body.data.id);
      expect(authOf(ctx.fake)?.sessionStoragePath).toBeUndefined();
      const detail = await call<{ data: Record<string, unknown> }>(ctx.api.baseUrl, 'GET', '/api/v1/runs/' + run.body.data.id);
      const auth = detail.body.data['auth'] as { sessionStorageInjected?: boolean } | null;
      expect(auth?.sessionStorageInjected).toBe(false);
      // 展示仍工作：status 里 sessionStorage.present=true
      const status = await call<{ data: { sessionStorage: { present: boolean } } }>(
        ctx.api.baseUrl,
        'GET',
        '/api/v1/auth/status?systemId=' + systemId,
      );
      expect(status.body.data.sessionStorage.present).toBe(true);
    } finally {
      await ctx.api.close();
      cleanupDir(ctx.dir);
    }
  });

  it('PW_AUTH_SESSION_STORAGE=0（authSessionStorageEnabled=false）→ 注入关闭但采集/展示仍工作', async () => {
    const ctx = await setupRunEnvironment({ withSeed: 'ok', config: { authSessionStorageEnabled: false } });
    try {
      expect(authOf(ctx.fake)?.sessionStoragePath).toBeUndefined();
      const detail = await call<{ data: Record<string, unknown> }>(ctx.api.baseUrl, 'GET', '/api/v1/runs/' + ctx.runId);
      const auth = detail.body.data['auth'] as { sessionStorageInjected?: boolean } | null;
      expect(auth?.sessionStorageInjected).toBe(false);
      // status 仍展示 sidecar（本用例的档案由 upload 建立，其摘要字段照旧）
      const profile = ctx.api.app.services.auth.list({ limit: 1, order: 'desc' }).items[0];
      expect(profile?.id).toBeDefined();
      const meta = await ctx.api.app.services.auth.sessionSeedMetaOf(ctx.api.app.services.auth.statePathOf(profile?.id ?? ''));
      expect(meta.meta.present).toBe(true);
      expect(existsSync(ctx.seedPath)).toBe(true);
    } finally {
      await ctx.api.close();
      cleanupDir(ctx.dir);
    }
  });
});
