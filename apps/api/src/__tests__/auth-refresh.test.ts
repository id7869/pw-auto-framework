import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { call, cleanupDir, makeTempDir, startApi, type TestApi } from './helpers.ts';
import { countAuthProfiles } from '../repositories/auth-profiles.ts';
import { AuthService, type CaptureStateHook } from '../services/auth.ts';
import { SystemService } from '../services/systems.ts';
import { sha256Hex } from '../utils.ts';

const COOKIE = 'sid';

function stateOf(value: string): { cookies: unknown[]; origins: unknown[] } {
  return {
    cookies: [
      {
        name: COOKIE,
        value,
        domain: '127.0.0.1',
        path: '/',
        expires: Math.floor((Date.now() + 3600_000) / 1000),
      },
    ],
    origins: [],
  };
}

async function withApi<T>(config: Record<string, unknown>, run: (api: TestApi) => Promise<T>): Promise<T> {
  const dir = makeTempDir();
  const api = await startApi({ engine: null, config: { dataDir: dir, ...config } });
  try {
    return await run(api);
  } finally {
    await api.close();
    cleanupDir(dir);
  }
}

describe('v4 refresh：原地更新（档案不增长）', () => {
  it('连续刷新 3 次：id/relPath 不变、档案数不变、sha256 变化、savedAt 前移、文件可解析', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const systems = new SystemService({ db: services.db });
      let counter = 0;
      const hook: CaptureStateHook = async () => stateOf('token-' + String(++counter)) as never;
      const auth = new AuthService({
        db: services.db,
        config: api.app.config,
        engine: services.engine,
        cli: services.cli,
        captureState: hook,
        log: () => undefined,
      });

      const system = systems.create({
        name: '订单中心',
        baseUrl: 'http://127.0.0.1:4174',
        domains: ['127.0.0.1'],
        enabled: true,
      });
      const profile = auth.upload({ name: '订单中心-档案', storageState: stateOf('initial') as never }, 'test');
      auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: true, enabled: true },
        'test',
      );

      const statePath = auth.statePathOf(profile.id);
      const countBefore = countAuthProfiles(services.db);
      expect(countBefore).toBe(1);

      const hashes: string[] = [profile.sha256];
      let previousSavedAt = profile.savedAt;
      for (let round = 1; round <= 3; round += 1) {
        const refreshed = await auth.refresh(system.id, 'test');
        expect(refreshed.id).toBe(profile.id);
        expect(refreshed.name).toBe(profile.name);
        expect(countAuthProfiles(services.db)).toBe(countBefore);
        expect(refreshed.sha256).not.toBe(hashes[hashes.length - 1]);
        expect(Date.parse(refreshed.savedAt)).toBeGreaterThanOrEqual(Date.parse(previousSavedAt));
        hashes.push(refreshed.sha256);
        previousSavedAt = refreshed.savedAt;

        const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as { cookies: { value: string }[] };
        expect(parsed.cookies[0]?.value).toBe('token-' + String(round));
      }

      // relPath 不变（同一文件被原地覆盖）
      expect(auth.statePathOf(profile.id)).toBe(statePath);
      expect(readdirSync(join0(statePath)).filter((name) => name.includes('.tmp-'))).toEqual([]);
    });
  });

  it('并发刷新同一档案：不产生写坏文件，DB sha256 与文件内容一致', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const systems = new SystemService({ db: services.db });
      let counter = 0;
      const hook: CaptureStateHook = async () => {
        counter += 1;
        const value = 'concurrent-' + String(counter) + '-' + String(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 5));
        return stateOf(value) as never;
      };
      const auth = new AuthService({
        db: services.db,
        config: api.app.config,
        engine: services.engine,
        cli: services.cli,
        captureState: hook,
        log: () => undefined,
      });
      const system = systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      const profile = auth.upload({ name: 'P', storageState: stateOf('initial') as never }, 'test');
      auth.putSettings(system.id, { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: true, enabled: true }, 'test');

      const statePath = auth.statePathOf(profile.id);
      await Promise.all([auth.refresh(system.id, 'test'), auth.refresh(system.id, 'test'), auth.refresh(system.id, 'test')]);

      const text = readFileSync(statePath, 'utf8');
      const parsed = JSON.parse(text) as { cookies: { value: string }[]; origins: unknown[] };
      expect(Array.isArray(parsed.cookies)).toBe(true);
      expect(Array.isArray(parsed.origins)).toBe(true);
      expect(parsed.cookies[0]?.value.startsWith('concurrent-')).toBe(true);
      expect(auth.get(profile.id).sha256).toBe(sha256Hex(text));
      expect(readdirSync(join0(statePath)).filter((name) => name.includes('.tmp-'))).toEqual([]);
      expect(countAuthProfiles(services.db)).toBe(1);
    });
  });
});

function join0(file: string): string {
  const index = file.lastIndexOf('/') >= 0 ? file.lastIndexOf('/') : file.lastIndexOf('\\');
  return file.slice(0, index);
}

describe('v4 PW_AUTH_EXPIRY_POLICY', () => {
  it('warn：过期档案放行并在 run diagnostics.warnings 留中文警告', async () => {
    await withApi({ authExpiryPolicy: 'warn' }, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({
        name: '订单中心',
        baseUrl: 'http://127.0.0.1:4174',
        domains: ['127.0.0.1'],
        enabled: true,
      });
      const expired = services.auth.upload(
        {
          name: '过期档案',
          storageState: {
            cookies: [{ name: COOKIE, value: 'v', domain: '127.0.0.1', path: '/', expires: Math.floor(Date.now() / 1000) - 60 }],
            origins: [],
          },
        },
        'test',
      );
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: expired.id, localSource: 'cdp', autoRefresh: true, enabled: true },
        'test',
      );
      const createdCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '受保护页',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/protected-content' }],
        systemId: system.id,
      });
      const run = await call<{ data: { id: string; diagnostics: { warnings: string[] } } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: createdCase.body.data.id },
      });
      expect(run.status).toBe(202);
      const warnings = run.body.data.diagnostics.warnings.join('\n');
      expect(warnings).toContain('PW_AUTH_EXPIRY_POLICY=warn');
      expect(warnings).toContain('已过期');
    });
  });

  it('block（默认）：过期档案仍然 422 AUTH_PROFILE_EXPIRED', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({
        name: '订单中心',
        baseUrl: 'http://127.0.0.1:4174',
        domains: ['127.0.0.1'],
        enabled: true,
      });
      const expired = services.auth.upload(
        {
          name: '过期档案',
          storageState: {
            cookies: [{ name: COOKIE, value: 'v', domain: '127.0.0.1', path: '/', expires: Math.floor(Date.now() / 1000) - 60 }],
            origins: [],
          },
        },
        'test',
      );
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: expired.id, localSource: 'cdp', autoRefresh: true, enabled: true },
        'test',
      );
      const createdCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '受保护页',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/protected-content' }],
        systemId: system.id,
      });
      const run = await call(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: createdCase.body.data.id },
      });
      expect(run.status).toBe(422);
    });
  });
});
