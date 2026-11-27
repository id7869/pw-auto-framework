import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { call, cleanupDir, errorCodeOf, makeTempDir, startApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';
import { AuthService, type CaptureStateHook } from '../services/auth.ts';
import { SystemService } from '../services/systems.ts';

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

describe('v4 评审修复：预检 / status / autoRefresh / 设置校验 / 总开关', () => {
  it('R1 运行级 override 指向不存在档案 → 建 run 前报 AUTH_PROFILE_NOT_FOUND', async () => {
    await withApi({}, async (api) => {
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '公开页',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      const run = await call(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
        options: { authProfileId: 'authprof_missing' },
      });
      expect(run.status).toBe(404);
      expect(errorCodeOf(run as never)).toBe('AUTH_PROFILE_NOT_FOUND');
    });
  });

  it('R1 override 有效且系统未配置登录态 → 预检放行（说明 override 优先于系统预检）', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'override 档案', storageState: stateOf('v1') as never }, 'test');
      const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '公开页',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      });
      const run = await call<{ data: { auth?: { profileId?: string | null } } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: created.body.data.id },
        options: { authProfileId: profile.id },
      });
      expect(run.status).toBe(202);
      expect(run.body.data.auth?.profileId).toBe(profile.id);
    });
  });

  it('R4 setup 策略 authStatus 跟随 setup 存档（缺失 → missing；有存档 → ready）', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({
        name: 'S',
        baseUrl: 'http://127.0.0.1:4174',
        domains: ['127.0.0.1'],
        enabled: true,
      });
      const recipeResponse = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '登录配方',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/login' }],
      });
      const recipe = recipeResponse.body.data;
      services.auth.putSettings(
        system.id,
        { strategy: 'setup', loginCaseId: recipe.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      const before = await call<{ data: { status: string; healable?: boolean } }>(
        api.baseUrl,
        'GET',
        '/api/v1/auth/status?systemId=' + system.id,
      );
      expect(before.body.data.status).toBe('missing');
      expect(before.body.data.healable).toBe(false);

      // 模拟一次成功的 setup 产物
      const setupDir = path.join(api.app.config.dataDir, 'auth-profiles');
      // v4 M5：status 会按 cookie 过期判定——用远期过期时间保证 ready
      const freshState = {
        cookies: [
          {
            name: 'sid',
            value: 'setup-token',
            domain: '127.0.0.1',
            path: '/',
            expires: Math.floor((Date.now() + 7 * 24 * 3600 * 1000) / 1000),
          },
        ],
        origins: [],
      };
      writeFileSync(path.join(setupDir, 'setup-' + system.id + '.json'), JSON.stringify(freshState), 'utf8');
      const after = await call<{ data: { status: string; healable?: boolean } }>(
        api.baseUrl,
        'GET',
        '/api/v1/auth/status?systemId=' + system.id,
      );
      expect(after.body.data.status).toBe('ready');
      expect(after.body.data.healable).toBe(true);
    });
  });

  it('R5 autoRefresh=false 不抓取；true 且允许接管时刷新一次（钩子计数）', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const systems = new SystemService({ db: services.db });
      let captures = 0;
      const hook: CaptureStateHook = async () => {
        captures += 1;
        return stateOf('refresh-' + String(captures)) as never;
      };
      const auth = new AuthService({
        db: services.db,
        config: api.app.config,
        engine: services.engine,
        cli: services.cli,
        captureState: hook,
        log: () => undefined,
      });
      const profile = auth.upload({ name: 'P', storageState: stateOf('initial') as never }, 'test');
      const system = systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: false, enabled: true },
        'test',
      );
      const expiringAt = new Date(Date.now() + 3600_000).toISOString();
      const skipped = await auth.autoRefreshFor(system.id, { fromSystemSettings: true, expiresAt: expiringAt });
      expect(skipped).toBeNull();
      expect(captures).toBe(0);

      // v4 H2：用例/运行级 override（fromSystemSettings=false）与未临近过期都不刷新
      expect(await auth.autoRefreshFor(system.id, { fromSystemSettings: false, expiresAt: expiringAt })).toBeNull();
      expect(captures).toBe(0);
      expect(
        await auth.autoRefreshFor(system.id, {
          fromSystemSettings: true,
          expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        }),
      ).toBeNull();
      expect(captures).toBe(0);

      auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: true, enabled: true },
        'test',
      );
      const refreshed = await auth.autoRefreshFor(system.id, { fromSystemSettings: true, expiresAt: expiringAt });
      expect(refreshed).toBeNull();
      expect(captures).toBe(1);
      expect(auth.get(profile.id).sha256).not.toBe(profile.sha256);
    });
  });

  it('M4 putSettings 校验 profileId / loginCaseId 存在（422）', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      const badProfile = await call(api.baseUrl, 'PUT', '/api/v1/systems/' + system.id + '/auth', {
        strategy: 'local-browser',
        profileId: 'authprof_nope',
      });
      expect(badProfile.status).toBe(422);
      const badCase = await call(api.baseUrl, 'PUT', '/api/v1/systems/' + system.id + '/auth', {
        strategy: 'setup',
        loginCaseId: 'case_nope',
      });
      expect(badCase.status).toBe(422);
    });
  });

  it('M11 PW_AUTH_ENABLED=0 → auth 能力 403，且 meta.capabilities.auth.enabled=false', async () => {
    await withApi({ authEnabled: false }, async (api) => {
      const status = await call(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=sys_x');
      expect(status.status).toBe(403);
      expect(errorCodeOf(status as never)).toBe('CAPABILITY_DISABLED');
      const profiles = await call(api.baseUrl, 'GET', '/api/v1/auth/profiles');
      expect(profiles.status).toBe(403);
      const meta = await call<{ data: { capabilities: { auth: { enabled: boolean } } } }>(api.baseUrl, 'GET', '/api/v1/meta');
      expect(meta.body.data.capabilities.auth.enabled).toBe(false);
    });
  });
});
