import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { call, cleanupDir, makeTempDir, startApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';
import { setupLockPath, withSetupLock } from '../services/setup-lock.ts';

const COOKIE = 'sid';

function stateOf(value: string): { cookies: unknown[]; origins: unknown[] } {
  return {
    cookies: [
      { name: COOKIE, value, domain: '127.0.0.1', path: '/', expires: Math.floor((Date.now() + 3600_000) / 1000) },
    ],
    origins: [],
  };
}

async function withApi<T>(
  config: Record<string, unknown>,
  run: (api: Awaited<ReturnType<typeof startApi>>) => Promise<T>,
): Promise<T> {
  const dir = makeTempDir();
  const api = await startApi({ engine: createFakeEngine(), config: { dataDir: dir, ...config } });
  try {
    return await run(api);
  } finally {
    await api.close();
    cleanupDir(dir);
  }
}

describe('v4 复核补齐：M8 / M5 / M6 / M7 / M9 / M10', () => {
  it('M8 setup 锁：串行执行、超时抛 AUTH_SETUP_FAILED、finally 释放锁文件', async () => {
    const dir = makeTempDir();
    const statePath = path.join(dir, 'setup-sys.json');
    let active = 0;
    let maxActive = 0;
    const task = async (): Promise<string> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 30));
      active -= 1;
      return 'ok';
    };
    try {
      const results = await Promise.all([
        withSetupLock(statePath, task),
        withSetupLock(statePath, task),
        withSetupLock(statePath, task),
      ]);
      expect(results).toEqual(['ok', 'ok', 'ok']);
      expect(maxActive).toBe(1);
      expect(existsSync(setupLockPath(statePath))).toBe(false);
    } finally {
      cleanupDir(dir);
    }

    const dir2 = makeTempDir();
    const locked = path.join(dir2, 'setup-sys.json');
    writeFileSync(setupLockPath(locked), 'held-by-test', 'utf8');
    try {
      let code = '';
      try {
        await withSetupLock(locked, async () => 'never', { timeoutMs: 120, intervalMs: 10 });
      } catch (error) {
        code = (error as { code?: string }).code ?? '';
      }
      expect(code).toBe('AUTH_SETUP_FAILED');
    } finally {
      cleanupDir(dir2);
    }
  });

  it('M5 删除档案时清空悬挂的系统设置', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'M5 档案', storageState: stateOf('v') as never }, 'test');
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      services.auth.delete(profile.id, 'test');
      const settings = services.auth.settingsOf(system.id);
      expect(settings.profileId).toBeNull();
      expect(settings.strategy).toBe('none');
    });
  });

  it('M6 refresh 需要该系统 allowLocalBrowser=true', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'M6 档案', storageState: stateOf('v') as never }, 'test');
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      let code = '';
      try {
        await services.auth.refresh(system.id, 'test');
      } catch (error) {
        code = (error as { code?: string }).code ?? '';
      }
      expect(code).toBe('CAPABILITY_DISABLED');
    });
  });

  it('M7 两个运行共享同一档案，结束后占用计数归零可安全删除', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'M7 档案', storageState: stateOf('v') as never }, 'test');
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'M7 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      const runIds: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
          target: { kind: 'case', caseId: created.body.data.id },
          options: { authProfileId: profile.id },
        });
        runIds.push(run.body.data.id);
      }
      for (const id of runIds) {
        for (let i = 0; i < 400; i += 1) {
          const current = services.runs.requireRun(id) as unknown as { status: string };
          if (['passed', 'failed', 'cancelled', 'error'].includes(current.status)) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      const removed = await call(api.baseUrl, 'DELETE', '/api/v1/auth/profiles/' + profile.id);
      expect(removed.status).toBe(204);
    });
  });

  it('M9 域名匹配复用 contracts（带端口 host 命中无端口域名）', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'M9 档案', storageState: stateOf('v') as never }, 'test');
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: false, enabled: true },
        'test',
      );
      const plan = services.auth.planForCase({
        caseId: 'c',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/protected' } as never],
      });
      expect(plan.mode).toBe('state');
      expect(plan.mode === 'state' ? plan.systemId : null).toBe(system.id);
    });
  });

  it('M10 /systems 与 /auth/* 响应递归键名不含敏感字段', async () => {
    const SENSITIVE = /password|passwd|cookie|token|secret|storageState|apiKey/i;
    const collect = (value: unknown, acc: string[] = []): string[] => {
      if (Array.isArray(value)) {
        for (const item of value) collect(item, acc);
        return acc;
      }
      if (value !== null && typeof value === 'object') {
        for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
          acc.push(key);
          collect(child, acc);
        }
      }
      return acc;
    };
    await withApi({}, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'M10 档案', storageState: stateOf('v') as never }, 'test');
      const system = services.systems.create({ name: 'M10 系统', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      const responses = [
        await call(api.baseUrl, 'GET', '/api/v1/systems?limit=10'),
        await call(api.baseUrl, 'GET', '/api/v1/systems/' + system.id),
        await call(api.baseUrl, 'GET', '/api/v1/systems/' + system.id + '/auth'),
        await call(api.baseUrl, 'GET', '/api/v1/auth/profiles?limit=10'),
        await call(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=' + system.id),
      ];
      for (const response of responses) {
        expect(response.status).toBe(200);
        expect(collect(response.body).filter((key) => SENSITIVE.test(key))).toEqual([]);
      }
    });
  });
});
async function withEngine<T>(
  engine: ReturnType<typeof createFakeEngine>,
  run: (api: Awaited<ReturnType<typeof startApi>>) => Promise<T>,
): Promise<T> {
  const dir = makeTempDir();
  const api = await startApi({ engine, config: { dataDir: dir, authAllowLocalBrowser: true } });
  try {
    return await run(api);
  } finally {
    await api.close();
    cleanupDir(dir);
  }
}

async function waitStatus(api: Awaited<ReturnType<typeof startApi>>, runId: string, statuses: string[]) {
  for (let i = 0; i < 400; i += 1) {
    const run = api.app.services.runs.requireRun(runId) as unknown as { status: string };
    if (statuses.includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('run did not reach ' + statuses.join('/'));
}

describe('v4 终修：R6a / R15 / R17 / R14b', () => {
  it('R6a：登录配方绑定 0 行或 2 行数据集 → 建 run 前 422 AUTH_PROFILE_INVALID', async () => {
    await withApi({}, async (api) => {
      const recipe = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '登录配方',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/login' }],
      });
      const protectedCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '受保护页',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/protected-content' }],
      });
      const system = api.app.services.systems.create({
        name: 'S-' + String(Date.now()),
        baseUrl: 'http://127.0.0.1:4174',
        domains: ['127.0.0.1'],
        enabled: true,
      });
      api.app.services.auth.putSettings(
        system.id,
        { strategy: 'setup', loginCaseId: recipe.body.data.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      const dataset = await call<{ data: { id: string } }>(
        api.baseUrl,
        'POST',
        '/api/v1/cases/' + recipe.body.data.id + '/datasets',
        { name: '凭据', source: 'manual', rows: [{ data: { 用户: 'a' } }, { data: { 用户: 'b' } }] },
      );
      expect(dataset.status).toBe(201);
      const twoRows = await call(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: protectedCase.body.data.id },
      });
      expect(twoRows.status).toBe(422);
      expect((twoRows.body as { error?: { code?: string } }).error?.code).toBe('AUTH_PROFILE_INVALID');
    });
  });

  it('R15：引擎级失败时 stats.unexpected 计入 missing（skipped 保持 0）', async () => {
    const fake = createFakeEngine();
    await withEngine(fake, async (api) => {
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'R15 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      fake.engineErrors[created.body.data.id] = { code: 'ENGINE_ERROR', message: '报告缺失' };
      const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
      });
      await waitStatus(api, run.body.data.id, ['passed', 'failed', 'cancelled', 'error']);
      const detail = await call<{ data: { stats: { unexpected: number; skipped: number } } }>(
        api.baseUrl,
        'GET',
        '/api/v1/runs/' + run.body.data.id,
      );
      expect(detail.body.data.stats.skipped).toBe(0);
      expect(detail.body.data.stats.unexpected).toBeGreaterThanOrEqual(1);
    });
  });

  it('R17：运行级 override → resolution=run 且 diagnostics 有说明', async () => {
    await withApi({}, async (api) => {
      const profile = api.app.services.auth.upload({ name: 'R17 档案', storageState: stateOf('v') as never }, 'test');
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'R17 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      const run = await call<{ data: { id: string; diagnostics: { warnings: string[] } } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
        options: { authProfileId: profile.id },
      });
      expect(run.body.data.diagnostics.warnings.join('\n')).toContain('运行级登录态档案');
      const detail = await call<{ data: { auth?: { resolution?: string } | null } }>(
        api.baseUrl,
        'GET',
        '/api/v1/runs/' + run.body.data.id,
      );
      expect(detail.body.data.auth?.resolution).toBe('run');
    });
  });

  it('R14b：档案被运行占用时 refresh → 409 AUTH_PROFILE_IN_USE', async () => {
    const fake = createFakeEngine({ gate: true });
    await withEngine(fake, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'R14b 档案', storageState: stateOf('v') as never }, 'test');
      const system = services.systems.create({ name: 'R14b 系统', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: false, enabled: true },
        'test',
      );
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'R14b 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        systemId: system.id,
      });
      const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
      });
      await waitStatus(api, run.body.data.id, ['running']);
      const refreshed = await call(api.baseUrl, 'POST', '/api/v1/systems/' + system.id + '/auth/refresh');
      expect(refreshed.status).toBe(409);
      expect((refreshed.body as { error?: { code?: string } }).error?.code).toBe('AUTH_PROFILE_IN_USE');
      fake.release();
      await waitStatus(api, run.body.data.id, ['passed', 'failed', 'cancelled', 'error']);
    });
  });
});

describe('v4 复审 L5 缺测：H1 / 过期 override / healable=true / M5 / L7', () => {
  it('H1 PW_AUTH_ENABLED=0 → POST /runs 成功且不注入（行为回到 v3）', async () => {
    await withApi({ authEnabled: false }, async (api) => {
      const profile = await call(api.baseUrl, 'POST', '/api/v1/auth/profiles', {
        name: 'disabled 档案',
        storageState: stateOf('v'),
      });
      // auth 能力仍应 403（写入口被门禁），但建 run 不能 403
      expect(profile.status).toBe(403);
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'H1 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      const run = await call<{ data: { id: string; auth?: unknown } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
      });
      expect(run.status).toBe(202);
      const detail = await call<{ data: { auth?: { strategy?: string } | null } }>(
        api.baseUrl,
        'GET',
        '/api/v1/runs/' + run.body.data.id,
      );
      expect(detail.body.data.auth?.strategy ?? 'none').toBe('none');
    });
  });

  it('过期 override：档案过期时建 run → 422 AUTH_PROFILE_EXPIRED', async () => {
    await withApi({}, async (api) => {
      const profile = api.app.services.auth.upload(
        {
          name: '过期 override',
          storageState: {
            cookies: [{ name: 'sid', value: 'v', domain: '127.0.0.1', path: '/', expires: Math.floor(Date.now() / 1000) - 60 }],
            origins: [],
          },
        },
        'test',
      );
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '过期 override 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      const run = await call(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
        options: { authProfileId: profile.id },
      });
      expect(run.status).toBe(422);
      expect((run.body as { error?: { code?: string } }).error?.code).toBe('AUTH_PROFILE_EXPIRED');
    });
  });

  it('L7 override id 格式非法 → 422 VALIDATION_FAILED（不是 404）', async () => {
    await withApi({}, async (api) => {
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'L7 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      const run = await call(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
        options: { authProfileId: 'not-a-profile-id' },
      });
      expect(run.status).toBe(422);
      expect((run.body as { error?: { code?: string } }).error?.code).toBe('VALIDATION_FAILED');
    });
  });

  it('M5 setup 存档 JSON 非法 → status=unknown（不能只看 mtime 判 ready）', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const recipe = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'M5 配方',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/login' }],
      });
      const system = services.systems.create({ name: 'M5 系统', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'setup', loginCaseId: recipe.body.data.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      const setupDir = path.join(api.app.config.dataDir, 'auth-profiles');
      mkdirSync(setupDir, { recursive: true });
      writeFileSync(path.join(setupDir, 'setup-' + system.id + '.json'), '{not-json', 'utf8');
      const status = await call<{ data: { status: string; healable?: boolean } }>(
        api.baseUrl,
        'GET',
        '/api/v1/auth/status?systemId=' + system.id,
      );
      expect(status.status).toBe(200);
      expect(status.body.data.status).toBe('unknown');
      expect(status.body.data.healable).toBe(false);
    });
  });

  it('R3 补充：业务失败（非 AUTH_*）→ run.healable=true', async () => {
    const fake = createFakeEngine();
    await withEngine(fake, async (api) => {
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '业务失败用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      fake.engineErrors[created.body.data.id] = { code: 'INVALID_STEP', message: '定位器无效' };
      const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
      });
      await waitStatus(api, run.body.data.id, ['passed', 'failed', 'cancelled', 'error']);
      const detail = await call<{ data: { status: string; healable?: boolean } }>(
        api.baseUrl,
        'GET',
        '/api/v1/runs/' + run.body.data.id,
      );
      expect(['failed', 'error']).toContain(detail.body.data.status);
      expect(detail.body.data.healable).toBe(true);
    });
  });
});

describe('v4 收尾：verify gate / H2 去重 / R2 exitCode 聚合', () => {
  it('disabled 下 verify → 403 CAPABILITY_DISABLED 且未执行校验', async () => {
    await withApi({ authEnabled: false }, async (api) => {
      const verifyResponse = await call(api.baseUrl, 'POST', '/api/v1/auth/profiles/authprof_x/verify');
      expect(verifyResponse.status).toBe(403);
      expect((verifyResponse.body as { error?: { code?: string } }).error?.code).toBe('CAPABILITY_DISABLED');
    });
  });

  it('H2 去重：同一 run 同系统 2 个用例只触发 1 次刷新；case override 不触发系统刷新且档案 sha 不变', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const systemProfile = services.auth.upload(
        {
          name: 'H2 系统档',
          storageState: {
            cookies: [
              { name: 'sid', value: 'v1', domain: '127.0.0.1', path: '/', expires: Math.floor((Date.now() + 3600_000) / 1000) },
            ],
            origins: [],
          },
        },
        'test',
      );
      const otherProfile = services.auth.upload({ name: 'H2 用例档', storageState: stateOf('other') as never }, 'test');
      const system = services.systems.create({ name: 'H2 系统', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: systemProfile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: true, enabled: true },
        'test',
      );
      const caseA = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'H2 用例A',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        systemId: system.id,
      });
      const caseB = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'H2 用例B',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        systemId: system.id,
      });
      const suite = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/suites', {
        name: 'H2 套件',
        caseIds: [caseA.body.data.id, caseB.body.data.id],
      });
      const refreshCalls: string[] = [];
      const realAuth = services.auth as unknown as object;
      const wrapped = new Proxy(realAuth, {
        get(target, prop, receiver) {
          if (prop === 'autoRefreshFor') {
            // 只统计**系统设置来源**的刷新请求（case override 会以 fromSystemSettings=false 调用，不应计入）
            return async (systemId: string, options?: { fromSystemSettings?: boolean }) => {
              if (options?.fromSystemSettings === true) refreshCalls.push(systemId);
              return null;
            };
          }
          const value = Reflect.get(target, prop, receiver) as unknown;
          return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
      (services.runs as unknown as { auth: unknown }).auth = wrapped;
      const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'suite', suiteId: suite.body.data.id },
      });
      await waitStatus(api, run.body.data.id, ['passed', 'failed', 'cancelled', 'error']);
      expect(refreshCalls).toEqual([system.id]);
      const before = services.auth.get(systemProfile.id).sha256;
      const overrideCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'H2 override 用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        systemId: system.id,
        authProfileId: otherProfile.id,
      });
      const run2 = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: overrideCase.body.data.id },
      });
      await waitStatus(api, run2.body.data.id, ['passed', 'failed', 'cancelled', 'error']);
      expect(refreshCalls).toEqual([system.id]);
      expect(services.auth.get(systemProfile.id).sha256).toBe(before);
    });
  });

  it('R2 exitCode 聚合：成员1失败 + 成员2重试成功 → 非 0、failed、成员2 expected', async () => {
    const base = createFakeEngine();
    let calls = 0;
    let failCaseId = '';
    const attempts = new Map<string, number>();
    const engine = {
      ...base,
      run: async (request: Parameters<typeof base.run>[0], context: Parameters<typeof base.run>[1]) => {
        calls += 1;
        const caseId = (request.caseSnapshot as { caseId: string }).caseId;
        const attempt = (attempts.get(caseId) ?? 0) + 1;
        attempts.set(caseId, attempt);
        if (caseId === failCaseId) {
          // 成员1：始终业务失败
          Object.assign(base.state, { outcome: 'unexpected', failMessage: '断言失败（成员1）', exitCode: 1 });
        } else if (attempt === 1) {
          // 成员2 首轮：登录跳转（触发 environmentRetry）
          Object.assign(base.state, { outcome: 'unexpected', failMessage: 'redirected to /login?next=/x', exitCode: 1 });
        } else {
          // 成员2 次轮：通过
          Object.assign(base.state, { outcome: 'expected', failMessage: '', exitCode: 0 });
        }
        return base.run(request, context);
      },
    } as typeof base;
    const dir = makeTempDir();
    const api = await startApi({ engine, config: { dataDir: dir, authAllowLocalBrowser: true } });
    try {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'R2 档案', storageState: stateOf('v') as never }, 'test');
      const system = services.systems.create({ name: 'R2 系统', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: false, enabled: true },
        'test',
      );
      const failing = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'R2 成员1',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        systemId: system.id,
      });
      failCaseId = failing.body.data.id;
      const retrying = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'R2 成员2',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        systemId: system.id,
      });
      const suite = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/suites', {
        name: 'R2 套件',
        caseIds: [failing.body.data.id, retrying.body.data.id],
      });
      const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'suite', suiteId: suite.body.data.id },
      });
      const finished = (await waitStatus(api, run.body.data.id, ['passed', 'failed', 'cancelled', 'error'])) as unknown as {
        status: string;
        exitCode: number | null;
      };
      expect(finished.status).toBe('failed');
      expect(finished.exitCode).not.toBe(0);
      const items = await call<{ data: { items: { caseId: string; outcome: string }[] } }>(
        api.baseUrl,
        'GET',
        '/api/v1/runs/' + run.body.data.id + '/items?limit=100',
      );
      const member2 = items.body.data.items.filter((item) => item.caseId === retrying.body.data.id);
      expect(member2.length).toBeGreaterThan(0);
      expect(member2.every((item) => item.outcome === 'expected')).toBe(true);
      // 成员1 必须留下失败项（证明聚合分支真的覆盖了成员级失败）
      const member1 = items.body.data.items.filter((item) => item.caseId === failing.body.data.id);
      expect(member1.length).toBeGreaterThan(0);
      expect(member1.every((item) => item.outcome === 'unexpected')).toBe(true);
    } finally {
      await api.close();
      cleanupDir(dir);
    }
  });
});

describe('v4 R2：单用例首轮登录失败 + 次轮通过 → 终态 passed（不是幽灵失败）', () => {
  it('同一 case 第 1 次返回登录跳转失败、第 2 次通过：passed / exitCode=0 / items expected / healable=false', async () => {
    const base = createFakeEngine();
    const attempts = new Map<string, number>();
    const engine = {
      ...base,
      run: async (request: Parameters<typeof base.run>[0], context: Parameters<typeof base.run>[1]) => {
        const caseId = (request.caseSnapshot as { caseId: string }).caseId;
        const attempt = (attempts.get(caseId) ?? 0) + 1;
        attempts.set(caseId, attempt);
        if (attempt === 1) {
          Object.assign(base.state, { outcome: 'unexpected', failMessage: 'redirected to /login?next=/x', exitCode: 1 });
        } else {
          Object.assign(base.state, { outcome: 'expected', failMessage: '', exitCode: 0 });
        }
        return base.run(request, context);
      },
    } as typeof base;
    const dir = makeTempDir();
    const api = await startApi({ engine, config: { dataDir: dir, authAllowLocalBrowser: true } });
    try {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'R2 单用例档', storageState: stateOf('v') as never }, 'test');
      const system = services.systems.create({ name: 'R2 单用例系统', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: false, enabled: true },
        'test',
      );
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: 'R2 单用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        systemId: system.id,
      });
      const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
      });
      const finished = (await waitStatus(api, run.body.data.id, ['passed', 'failed', 'cancelled', 'error'])) as unknown as {
        status: string;
        exitCode: number | null;
        error: unknown;
        stats: { unexpected: number };
        healable?: boolean;
      };
      expect(attempts.get(created.body.data.id)).toBe(2);
      expect(finished.status).toBe('passed');
      expect(finished.exitCode).toBe(0);
      expect(finished.error).toBeNull();
      expect(finished.stats.unexpected).toBe(0);
      expect(finished.healable).toBe(false);
      const items = await call<{ data: { items: { outcome: string }[] } }>(
        api.baseUrl,
        'GET',
        '/api/v1/runs/' + run.body.data.id + '/items?limit=100',
      );
      expect(items.body.data.items.length).toBeGreaterThan(0);
      expect(items.body.data.items.every((item) => item.outcome === 'expected')).toBe(true);
    } finally {
      await api.close();
      cleanupDir(dir);
    }
  });
});


