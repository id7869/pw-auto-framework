/**
 * v5：sessionStorage 侧路种子（sidecar）在 api 层的单测
 * 对应 docs/SESSION_STORAGE_AUTH_CONTRACT.md §6.3 `auth-session-storage.test.ts`。
 *
 * 关键断言：
 * - upload 可选接收 sessionStorage → 摘要 4 字段 + 文件落盘；非法 seed → 422 AUTH_SESSION_SEED_INVALID；
 * - 状态/摘要只回元数据，绝不回 value；
 * - status 的 status 字段仍只按 storageState 判定（sidecar 只补 sessionStorage / sessionStorageNotice）；
 * - setup 策略从 setup-<systemId>.session.json 派生；
 * - injectSessionStorage 持久化可读回；delete 连带删 sidecar；refresh 覆盖/清空 sidecar。
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, cleanupDir, makeTempDir, startApi, type TestApi } from './helpers.ts';
import { countAuthProfiles } from '../repositories/auth-profiles.ts';
import { AuthService, type CaptureStateHook } from '../services/auth.ts';
import { SystemService } from '../services/systems.ts';
import { SESSION_SEED_FORMAT } from '@pw-auto/contracts';

const TOKEN_VALUE = ['SECRET', 'SESSION', 'TOKEN', '9c31'].join('-');

function stateOf(value = 'cookie-v'): { cookies: unknown[]; origins: unknown[] } {
  return {
    cookies: [
      {
        name: 'sid',
        value,
        domain: '127.0.0.1',
        path: '/',
        expires: Math.floor((Date.now() + 48 * 3600_000) / 1000),
      },
    ],
    origins: [],
  };
}

function seedBody(origin = 'http://127.0.0.1:4174', value = TOKEN_VALUE): {
  origins: { origin: string; items: { name: string; value: string }[] }[];
} {
  return { origins: [{ origin, items: [{ name: 'token', value }] }] };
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

function errorCode(body: unknown): string | undefined {
  return (body as { error?: { code?: string } }).error?.code;
}

describe('upload 可选接收 sessionStorage（P2）', () => {
  it('上传带 sessionStorage → 201，摘要 4 字段正确，文件落盘；响应不含 value', async () => {
    await withApi({}, async (api) => {
      const res = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'POST', '/api/v1/auth/profiles', {
        name: '带种子的档案',
        storageState: stateOf(),
        sessionStorage: seedBody(),
      });
      expect(res.status).toBe(201);
      const summary = res.body.data;
      expect(summary['hasSessionStorage']).toBe(true);
      expect(summary['sessionStorageOrigins']).toEqual(['http://127.0.0.1:4174']);
      expect(summary['sessionStorageBytes']).toBeGreaterThan(0);
      expect(summary['sessionStorageCapturedAt']).toEqual(expect.any(String));
      expect(JSON.stringify(res.body)).not.toContain(TOKEN_VALUE);
      // sha256 不进退摘要（契约 §9-D6）；token 值不进任何响应
      expect(summary['sessionStorageSha256']).toBeUndefined();

      const id = String(summary['id']);
      const sidecar = path.join(api.app.config.dataDir, 'auth-profiles', id + '.session.json');
      expect(existsSync(sidecar)).toBe(true);
      const parsed = JSON.parse(readFileSync(sidecar, 'utf8')) as { format: string; source: string; origins: { origin: string }[] };
      expect(parsed.format).toBe(SESSION_SEED_FORMAT);
      expect(parsed.source).toBe('upload'); // 服务端强制 upload，客户端不能指定
      expect(parsed.origins[0]?.origin).toBe('http://127.0.0.1:4174');
      if (process.platform !== 'win32') expect(statSync(sidecar).mode & 0o777).toBe(0o600);
    });
  });

  it('不传 sessionStorage 的旧上传仍工作，4 字段为默认值 false/[]/0/null（C4）', async () => {
    await withApi({}, async (api) => {
      const res = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'POST', '/api/v1/auth/profiles', {
        name: '旧档案',
        storageState: stateOf(),
      });
      expect(res.status).toBe(201);
      expect(res.body.data['hasSessionStorage']).toBe(false);
      expect(res.body.data['sessionStorageOrigins']).toEqual([]);
      expect(res.body.data['sessionStorageBytes']).toBe(0);
      expect(res.body.data['sessionStorageCapturedAt']).toBeNull();
    });
  });

  it('坏 format → 422 AUTH_SESSION_SEED_INVALID（不是泛泛的 VALIDATION_FAILED）', async () => {
    await withApi({}, async (api) => {
      const res = await call(api.baseUrl, 'POST', '/api/v1/auth/profiles', {
        name: '坏格式',
        storageState: stateOf(),
        sessionStorage: { format: 'pw-auto-session-storage/2', origins: [] },
      });
      expect(res.status).toBe(422);
      expect(errorCode(res.body)).toBe('AUTH_SESSION_SEED_INVALID');
    });
  });

  it('sessionStorage 里传 source → 422（服务端强制 upload，防伪造来源）', async () => {
    await withApi({}, async (api) => {
      const res = await call(api.baseUrl, 'POST', '/api/v1/auth/profiles', {
        name: '伪造来源',
        storageState: stateOf(),
        sessionStorage: { ...seedBody(), source: 'setup' },
      });
      expect(res.status).toBe(422);
      expect(errorCode(res.body)).toBe('AUTH_SESSION_SEED_INVALID');
    });
  });

  it('非法 origin（ftp://）→ 422 AUTH_SESSION_SEED_INVALID', async () => {
    await withApi({}, async (api) => {
      const res = await call(api.baseUrl, 'POST', '/api/v1/auth/profiles', {
        name: '非法 origin',
        storageState: stateOf(),
        sessionStorage: seedBody('ftp://a.example.com'),
      });
      expect(res.status).toBe(422);
      expect(errorCode(res.body)).toBe('AUTH_SESSION_SEED_INVALID');
    });
  });
});

describe('status / 摘要只回元数据；状态机不变（C6）', () => {
  it('local-browser + sidecar：status.ready 仍按档案判定；sessionStorage 元数据齐备且不回 value', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      const profile = services.auth.upload(
        { name: 'P', storageState: stateOf() as never, sessionStorage: seedBody() },
        'test',
      );
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      const res = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=' + system.id);
      expect(res.status).toBe(200);
      const data = res.body.data;
      expect(data['status']).toBe('ready');
      expect(data['sessionStorage']).toEqual({
        present: true,
        origins: ['http://127.0.0.1:4174'],
        capturedAt: profile.sessionStorageCapturedAt,
      });
      expect(data['sessionStorageNotice']).toBeNull();
      expect(JSON.stringify(res.body)).not.toContain(TOKEN_VALUE);
      // 摘要字段（GET /auth/profiles）同样只回元数据
      const list = await call<{ data: { items: Record<string, unknown>[] } }>(api.baseUrl, 'GET', '/api/v1/auth/profiles?limit=5');
      const text = JSON.stringify(list.body);
      expect(text).not.toContain(TOKEN_VALUE);
      expect(text).toContain('sessionStorageOrigins');
    });
  });

  it('sidecar 存在但损坏 → status 字段不变，present=false + sessionStorageNotice 带 AUTH_SESSION_SEED_INVALID 前缀', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      const profile = services.auth.upload({ name: 'P', storageState: stateOf() as never, sessionStorage: seedBody() }, 'test');
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      const sidecar = path.join(api.app.config.dataDir, 'auth-profiles', profile.id + '.session.json');
      const original = readFileSync(sidecar, 'utf8');
      writeFileSync(sidecar, '{not json ' + TOKEN_VALUE, 'utf8');
      const res = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=' + system.id);
      expect(res.body.data['status']).toBe('ready'); // 状态机只看 storageState
      expect(res.body.data['sessionStorage']).toEqual({ present: false, origins: [], capturedAt: null });
      const notice = String(res.body.data['sessionStorageNotice'] ?? '');
      expect(notice.startsWith('AUTH_SESSION_SEED_INVALID：')).toBe(true);
      expect(notice).toContain('.session.json');
      expect(notice).not.toContain(TOKEN_VALUE);
      expect(JSON.stringify(res.body)).not.toContain(TOKEN_VALUE);
      writeFileSync(sidecar, original, 'utf8');
    });
  });

  it('setup 策略：sessionStorage 从 setup-<systemId>.session.json 派生；缺失 → present:false', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const recipe = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '登录配方',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/login' }],
      });
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      services.auth.putSettings(
        system.id,
        { strategy: 'setup', loginCaseId: recipe.body.data.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true },
        'test',
      );
      const before = await call<{ data: { status: string; sessionStorage: unknown } }>(
        api.baseUrl,
        'GET',
        '/api/v1/auth/status?systemId=' + system.id,
      );
      expect(before.body.data.status).toBe('missing');
      expect(before.body.data.sessionStorage).toEqual({ present: false, origins: [], capturedAt: null });

      const dir = path.join(api.app.config.dataDir, 'auth-profiles');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'setup-' + system.id + '.json'), JSON.stringify({ cookies: [], origins: [] }), 'utf8');
      writeFileSync(
        path.join(dir, 'setup-' + system.id + '.session.json'),
        JSON.stringify({
          format: SESSION_SEED_FORMAT,
          capturedAt: '2026-12-16T04:00:00.000Z',
          source: 'setup',
          origins: [{ origin: 'http://127.0.0.1:4174', items: [{ name: 'token', value: TOKEN_VALUE }] }],
        }),
        'utf8',
      );
      const after = await call<{ data: { status: string; sessionStorage: unknown } }>(
        api.baseUrl,
        'GET',
        '/api/v1/auth/status?systemId=' + system.id,
      );
      expect(after.body.data.status).toBe('ready'); // 仍按 setup storageState 判定
      expect(after.body.data.sessionStorage).toEqual({
        present: true,
        origins: ['http://127.0.0.1:4174'],
        capturedAt: '2026-12-16T04:00:00.000Z',
      });
      expect(JSON.stringify(after.body)).not.toContain(TOKEN_VALUE);

      // 损坏 sidecar 仍不改变 status（C6）
      writeFileSync(path.join(dir, 'setup-' + system.id + '.session.json'), '{bad', 'utf8');
      const broken = await call<{ data: { status: string; sessionStorage: { present: boolean }; sessionStorageNotice: string | null } }>(
        api.baseUrl,
        'GET',
        '/api/v1/auth/status?systemId=' + system.id,
      );
      expect(broken.body.data.status).toBe('ready');
      expect(broken.body.data.sessionStorage.present).toBe(false);
      expect(String(broken.body.data.sessionStorageNotice)).toContain('AUTH_SESSION_SEED_INVALID');
    });
  });
});

describe('设置项 injectSessionStorage（P2）', () => {
  it('PUT 带 off 持久化并可读回；旧客户端不传时缺省 auto', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      const put = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'PUT', '/api/v1/systems/' + system.id + '/auth', {
        strategy: 'none',
        localSource: 'cdp',
        allowLocalBrowser: false,
        autoRefresh: true,
        enabled: true,
        injectSessionStorage: 'off',
      });
      expect(put.status).toBe(200);
      expect(put.body.data['injectSessionStorage']).toBe('off');
      const read = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/systems/' + system.id + '/auth');
      expect(read.body.data['injectSessionStorage']).toBe('off');

      // 旧客户端（不传 injectSessionStorage）→ 契约 default('auto')
      const legacy = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'PUT', '/api/v1/systems/' + system.id + '/auth', {
        strategy: 'none',
        localSource: 'cdp',
        allowLocalBrowser: false,
        autoRefresh: true,
        enabled: true,
      });
      expect(legacy.status).toBe(200);
      expect(legacy.body.data['injectSessionStorage']).toBe('auto');
      const readBack = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/systems/' + system.id + '/auth');
      expect(readBack.body.data['injectSessionStorage']).toBe('auto');
    });
  });
});

describe('delete / refresh 对 sidecar 的清理与覆盖', () => {
  /**
   * t4-F1（隐私）：refresh(systemId) 必须把 system.domains 作为 allowedDomains 传给采集侧，
   * 否则用户浏览器里所有打开页的 sessionStorage 都会被采进 sidecar，并在档案摘要暴露无关 origins。
   */
  it('F1：refresh 透传 system.domains 作为 allowedDomains；无关 origin 不落 sidecar、不进摘要', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const systems = new SystemService({ db: services.db });
      const seen: { allowedDomains?: readonly string[] }[] = [];
      // 模拟真实采集侧行为：按 allowedDomains 过滤（无关页 http://other.example.com 必须被丢掉）
      const hook: CaptureStateHook = async (target) => {
        seen.push({ ...(target.allowedDomains === undefined ? {} : { allowedDomains: target.allowedDomains }) });
        const domains = target.allowedDomains ?? [];
        const keepTarget = domains.length === 0 || domains.includes('127.0.0.1');
        const keepOther = domains.length === 0;
        const origins = [
          ...(keepTarget ? [{ origin: 'http://127.0.0.1:4174', items: [{ name: 'token', value: TOKEN_VALUE }] }] : []),
          ...(keepOther ? [{ origin: 'http://other.example.com', items: [{ name: 'other', value: 'leak' }] }] : []),
        ];
        return {
          state: stateOf('refreshed'),
          seed: {
            format: SESSION_SEED_FORMAT,
            capturedAt: '2026-12-16T04:00:00.000Z',
            source: 'cdp',
            origins,
          },
        } as never;
      };
      const auth = new AuthService({
        db: services.db,
        config: api.app.config,
        engine: services.engine,
        cli: services.cli,
        captureState: hook,
        log: () => undefined,
      });
      const system = systems.create({
        name: 'S',
        baseUrl: 'http://127.0.0.1:4174',
        domains: ['127.0.0.1'],
        enabled: true,
      });
      const profile = auth.upload({ name: 'P', storageState: stateOf('initial') as never }, 'test');
      auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: true, enabled: true },
        'test',
      );

      const refreshed = await auth.refresh(system.id, 'test');
      // ① 采集侧确实收到了 system.domains
      expect(seen).toHaveLength(1);
      expect(seen[0]?.allowedDomains).toEqual(['127.0.0.1']);
      // ② 摘要只含本系统 origin（无关 origin 未落盘、未暴露）
      expect(refreshed.hasSessionStorage).toBe(true);
      expect(refreshed.sessionStorageOrigins).toEqual(['http://127.0.0.1:4174']);
      const sidecar = JSON.parse(
        readFileSync(path.join(api.app.config.dataDir, 'auth-profiles', profile.id + '.session.json'), 'utf8'),
      ) as { origins: { origin: string; items: { value: string }[] }[] };
      expect(sidecar.origins.map((entry) => entry.origin)).toEqual(['http://127.0.0.1:4174']);
      expect(JSON.stringify(sidecar)).not.toContain('leak');
      // ③ 列表响应同样不含无关 origin
      const list = await call<{ data: { items: Record<string, unknown>[] } }>(api.baseUrl, 'GET', '/api/v1/auth/profiles?limit=5');
      expect(JSON.stringify(list.body)).not.toContain('other.example.com');
    });
  });

  it('F1：capture()（档案尚未绑定系统）不传 allowedDomains —— 显式记录该限制', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const seen: { allowedDomains?: readonly string[] }[] = [];
      const hook: CaptureStateHook = async (target) => {
        seen.push({ ...(target.allowedDomains === undefined ? {} : { allowedDomains: target.allowedDomains }) });
        return stateOf('captured') as never;
      };
      const auth = new AuthService({
        db: services.db,
        config: api.app.config,
        engine: services.engine,
        cli: services.cli,
        captureState: hook,
        log: () => undefined,
      });
      await auth.capture({ name: 'C', method: 'cdp', endpoint: 'http://127.0.0.1:9222', indexedDB: false }, 'test');
      expect(seen).toHaveLength(1);
      // 无系统上下文 → 省略（采集侧按「不过滤」处理）；该限制在 docs/AUTH.md §13 已注明
      expect(seen[0]?.allowedDomains).toBeUndefined();
    });
  });

  it('DELETE 档案连带删除 sidecar 文件', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'P', storageState: stateOf() as never, sessionStorage: seedBody() }, 'test');
      const sidecar = path.join(api.app.config.dataDir, 'auth-profiles', profile.id + '.session.json');
      expect(existsSync(sidecar)).toBe(true);
      const del = await call(api.baseUrl, 'DELETE', '/api/v1/auth/profiles/' + profile.id);
      expect(del.status).toBe(204);
      expect(existsSync(sidecar)).toBe(false);
      expect(existsSync(path.join(api.app.config.dataDir, 'auth-profiles', profile.id + '.json'))).toBe(false);
    });
  });

  it('refresh：CDP 带 return 新 seed → 覆盖旧 sidecar；无 seed（空采集）→ 删除旧 sidecar + 4 字段清零', async () => {
    await withApi({ authAllowLocalBrowser: true }, async (api) => {
      const services = api.app.services;
      const systems = new SystemService({ db: services.db });
      let next: { state: ReturnType<typeof stateOf>; seed: Record<string, unknown> | null } = {
        state: stateOf('initial'),
        seed: {
          format: SESSION_SEED_FORMAT,
          capturedAt: '2026-12-16T04:00:00.000Z',
          source: 'cdp',
          origins: [{ origin: 'http://127.0.0.1:4174', items: [{ name: 'token', value: TOKEN_VALUE }] }],
        },
      };
      const hook: CaptureStateHook = async () => next as never;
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
      expect(profile.hasSessionStorage).toBe(false);
      auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: true, autoRefresh: true, enabled: true },
        'test',
      );
      const sidecar = path.join(api.app.config.dataDir, 'auth-profiles', profile.id + '.session.json');

      // 1) 空 → 采集到非空 seed：落盘 + 摘要 4 字段
      const first = await auth.refresh(system.id, 'test');
      expect(first.hasSessionStorage).toBe(true);
      expect(first.sessionStorageOrigins).toEqual(['http://127.0.0.1:4174']);
      expect(first.sessionStorageBytes).toBeGreaterThan(0);
      expect(first.sessionStorageCapturedAt).toBe('2026-12-16T04:00:00.000Z');
      expect(existsSync(sidecar)).toBe(true);
      const stored = JSON.parse(readFileSync(sidecar, 'utf8')) as { source: string; origins: { items: { value: string }[] }[] };
      expect(stored.source).toBe('cdp');
      expect(stored.origins[0]?.items[0]?.value).toBe(TOKEN_VALUE);
      expect(existsSync(sidecar + '.tmp')).toBe(false);

      // 2) 非空 → 新 seed（更短）：覆盖（不是追加）
      next = {
        state: stateOf('second'),
        seed: {
          format: SESSION_SEED_FORMAT,
          capturedAt: '2026-12-16T05:00:00.000Z',
          source: 'cdp',
          origins: [{ origin: 'http://127.0.0.1:4174', items: [{ name: 'k', value: 'v2' }] }],
        },
      };
      const second = await auth.refresh(system.id, 'test');
      expect(second.hasSessionStorage).toBe(true);
      expect(second.sessionStorageCapturedAt).toBe('2026-12-16T05:00:00.000Z');
      expect(readFileSync(sidecar, 'utf8')).not.toContain(TOKEN_VALUE);

      // 3) 空采集：删旧 sidecar + 摘要清零
      next = { state: stateOf('third'), seed: null };
      const third = await auth.refresh(system.id, 'test');
      expect(existsSync(sidecar)).toBe(false);
      expect(third.hasSessionStorage).toBe(false);
      expect(third.sessionStorageOrigins).toEqual([]);
      expect(third.sessionStorageBytes).toBe(0);
      expect(third.sessionStorageCapturedAt).toBeNull();
      expect(countAuthProfiles(services.db)).toBe(1);
    });
  });

});

/**
 * t4-F2（api 侧）：`POST /auth/profiles/:id/verify` 的 sessionSeedApplied 断言。
 *
 * verify() 直接调 automation 的 verifyStorageState（无注入点），因此这里用**真实 Chromium + 本地 HTTP 服务**
 * 做端到端判定：同一份 storageState，有 sidecar 时能停在受保护页（ready + sessionSeedApplied=true），
 * 删掉 sidecar 后落回登录页（expired + sessionSeedApplied=false）。
 */
describe('verify 的 sessionSeedApplied（真实 Chromium + 仅 sessionStorage 的受保护页）', () => {
  const TOKEN_NAME = 'pw_verify_token';
  const TOKEN = ['SECRET', 'VERIFY', 'API', '7'].join('-');
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (url.pathname === '/protected') {
        // 只认 sessionStorage；没有 token 就跳登录页（与服务端无关，纯页面脚本行为）
        res.end(`<!doctype html><html><body><div id="root"></div><script>
if (sessionStorage.getItem(${JSON.stringify(TOKEN_NAME)})) {
  var p = document.createElement('p'); p.id = 'ok'; p.textContent = 'protected';
  document.getElementById('root').appendChild(p);
} else { location.replace('/login?next=%2Fprotected'); }
</script></body></html>`);
        return;
      }
      res.end('<!doctype html><html><body><h1>登录</h1></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    baseUrl = 'http://127.0.0.1:' + String(port);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('有 sidecar → ok/ready + sessionSeedApplied=true；删除 sidecar → expired + sessionSeedApplied=false', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const origin = baseUrl;
      const res = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'POST', '/api/v1/auth/profiles', {
        name: 'verify 档案',
        storageState: stateOf(),
        verifyUrl: origin + '/protected',
        sessionStorage: { origins: [{ origin, items: [{ name: TOKEN_NAME, value: TOKEN }] }] },
      });
      expect(res.status).toBe(201);
      const profileId = String(res.body.data['id']);
      expect(res.body.data['hasSessionStorage']).toBe(true);

      const verified = await call<{ data: Record<string, unknown> }>(
        api.baseUrl,
        'POST',
        '/api/v1/auth/profiles/' + profileId + '/verify',
      );
      expect(verified.status).toBe(200);
      expect(verified.body.data['sessionSeedApplied']).toBe(true);
      expect(verified.body.data['ok']).toBe(true);
      expect(verified.body.data['status']).toBe('ready');
      expect(verified.body.data['redirectedTo']).toBeNull();
      // 值绝不回显
      expect(JSON.stringify(verified.body)).not.toContain(TOKEN);

      // 反证：删掉 sidecar 后同一 verifyUrl → 落回登录页（证明 seed 是唯一差别）
      const sidecar = path.join(api.app.config.dataDir, 'auth-profiles', profileId + '.session.json');
      expect(existsSync(sidecar)).toBe(true);
      writeFileSync(sidecar, '{not-json', 'utf8');
      const broken = await call<{ data: Record<string, unknown> }>(
        api.baseUrl,
        'POST',
        '/api/v1/auth/profiles/' + profileId + '/verify',
      );
      expect(broken.status).toBe(200);
      expect(broken.body.data['sessionSeedApplied']).toBe(false);
      expect(broken.body.data['ok']).toBe(false);
      expect(broken.body.data['status']).toBe('expired');
      expect(String(broken.body.data['redirectedTo'] ?? '')).toContain('/login');
    });
  }, 180_000);
});

/**
 * t4-F6：`system.domains = []` 的三处口径必须一致。
 *
 * 决定（已记入 docs/SESSION_STORAGE_AUTH_CONTRACT.md §9-D15）：空 domains 与「交集为空」同义 ——
 * 采集侧不过滤（能采到），但运行期闸门**不注入**并给出 AUTH_SESSION_ORIGIN_MISMATCH，
 * status 视图同步给出同一条 notice（不再静默跳过，用户能看到原因）。
 */
describe('空 domains 口径统一（gate 不注入 + status 告警）', () => {
  it('domains=[] → gate 不注入并给 MISMATCH；status 给出同码 notice；采集侧不过滤', async () => {
    await withApi({ authAllowLocalBrowser: false }, async (api) => {
      const services = api.app.services;
      const systems = new SystemService({ db: services.db });
      const system = systems.create({ name: '无域名系统', baseUrl: 'http://127.0.0.1:4174', domains: [], enabled: true });
      const profile = services.auth.upload(
        { name: 'P', storageState: stateOf() as never, sessionStorage: seedBody() },
        'test',
      );
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: false, enabled: true },
        'test',
      );
      const seedPath = services.auth.sessionSeedPathOf(profile.id);

      // ① gate：domains=[] → 与「交集为空」同义，不注入 + MISMATCH notice
      const gate = await services.auth.sessionSeedGateOf({ sessionSeedPath: seedPath, domains: [], inject: true });
      expect(gate.path).toBeNull();
      expect(gate.notice ?? '').toMatch(/^AUTH_SESSION_ORIGIN_MISMATCH：/);
      expect(gate.meta.present).toBe(true);
      expect(gate.meta.origins).toEqual(['http://127.0.0.1:4174']);

      // ② gate 与 status 同一结论（此前 status 用 domains.length>0 跳过 → 静默无提示）
      const status = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=' + system.id);
      expect(status.body.data['status']).toBe('ready'); // 状态机不变
      expect(status.body.data['sessionStorage']).toEqual({
        present: true,
        origins: ['http://127.0.0.1:4174'],
        capturedAt: profile.sessionStorageCapturedAt,
      });
      const notice = String(status.body.data['sessionStorageNotice'] ?? '');
      expect(notice).toMatch(/^AUTH_SESSION_ORIGIN_MISMATCH：/);
      expect(notice.length).toBeLessThanOrEqual(500);

      // ③ 有交集时 gate 放行（对照组：证明上面的 null 不是因为永远不注入）
      const ok = await services.auth.sessionSeedGateOf({ sessionSeedPath: seedPath, domains: ['127.0.0.1'], inject: true });
      expect(ok.path).toBe(seedPath);
      expect(ok.notice).toBeNull();
    });
  });

  it('domains=null（未知系统 override）→ 跳过交集判定，照常注入', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const profile = services.auth.upload({ name: 'P2', storageState: stateOf() as never, sessionStorage: seedBody() }, 'test');
      const gate = await services.auth.sessionSeedGateOf({
        sessionSeedPath: services.auth.sessionSeedPathOf(profile.id),
        domains: null,
        inject: true,
      });
      expect(gate.path).toBe(services.auth.sessionSeedPathOf(profile.id));
      expect(gate.notice).toBeNull();
    });
  });
});

/**
 * t4-F5：status 走 automation 的 readSessionSeedSync（与运行期同口径）→ 继承 1 MiB 上限。
 * 此前 api 自己 readFileSync+parse，>1MiB 的「结构合法」sidecar 会在 status 显示 present:true 且无 notice，
 * 而运行闸门却判 invalid 并告警 —— 两处口径不一致。
 */
describe('status 复用 readSessionSeedSync（1 MiB 上限同口径）', () => {
  it('手工放置 >1MiB 的 sidecar → status present=false + AUTH_SESSION_SEED_INVALID notice（含 1 MiB）', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({ name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
      const profile = services.auth.upload({ name: 'P', storageState: stateOf() as never, sessionStorage: seedBody() }, 'test');
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: false, enabled: true },
        'test',
      );
      const sidecar = path.join(api.app.config.dataDir, 'auth-profiles', profile.id + '.session.json');
      // 结构合法（能被 schema 接受）但字节数超 1 MiB
      const legal = {
        format: SESSION_SEED_FORMAT,
        capturedAt: '2026-12-16T04:00:00.000Z',
        source: 'upload',
        origins: [{ origin: 'http://127.0.0.1:4174', items: [{ name: 'token', value: TOKEN_VALUE }] }],
      };
      writeFileSync(sidecar, JSON.stringify(legal) + ' '.repeat(1024 * 1024 + 16), 'utf8');

      const res = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=' + system.id);
      expect(res.status).toBe(200);
      expect(res.body.data['sessionStorage']).toEqual({ present: false, origins: [], capturedAt: null });
      const notice = String(res.body.data['sessionStorageNotice'] ?? '');
      expect(notice).toMatch(/^AUTH_SESSION_SEED_INVALID：/);
      expect(notice).toContain('1 MiB');
      expect(notice).not.toContain(TOKEN_VALUE);
      expect(notice).not.toContain(api.app.config.dataDir);
    });
  });
});

/**
 * t11（ETMS 真实验收暴露的 blocker）：真实站点 sidecar 含 appUserInfo 13322 / routers 12925 字符的 value，
 * 旧上限 8192 使整份 sidecar 判 invalid → status present=false、gate 拒绝注入。
 * 新上限 65536 下：ETMS 量级 sidecar 必须能被 status 判 present 且 gate 放行。
 */
describe('t11：ETMS 量级 sidecar（13KB 单值）→ status present + gate 放行', () => {
  const ETMS_ORIGIN = 'http://172.31.240.153:8012';
  const ETMS_ITEMS = [
    { name: 'token', value: 't'.repeat(216) },
    { name: 'shipCalWeightRound', value: 'w'.repeat(779) },
    { name: 'appUserInfo', value: 'u'.repeat(13322) },
    { name: 'routers', value: 'o'.repeat(12925) },
    { name: 'shipCalType', value: 'y'.repeat(738) },
  ];

  it('upload ETMS 量级 sessionStorage → 摘要 4 字段正确、status.sessionStorage.present=true、gate 放行、无 notice', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({
        name: 'ETMS',
        baseUrl: ETMS_ORIGIN,
        domains: ['172.31.240.153'],
        enabled: true,
      });
      const profile = services.auth.upload(
        { name: 'ETMS 种子', storageState: stateOf() as never, sessionStorage: { origins: [{ origin: ETMS_ORIGIN, items: ETMS_ITEMS }] } },
        'test',
      );
      expect(profile.hasSessionStorage).toBe(true);
      expect(profile.sessionStorageOrigins).toEqual([ETMS_ORIGIN]);
      expect(profile.sessionStorageBytes).toBeGreaterThan(25000);
      expect(profile.sessionStorageBytes).toBeLessThan(1024 * 1024);

      // sidecar 文件里 value 原样保留（未被截断）
      const sidecar = path.join(api.app.config.dataDir, 'auth-profiles', profile.id + '.session.json');
      const stored = JSON.parse(readFileSync(sidecar, 'utf8')) as { origins: { items: { name: string; value: string }[] }[] };
      expect(stored.origins[0]?.items.find((item) => item.name === 'appUserInfo')?.value.length).toBe(13322);
      expect(stored.origins[0]?.items.find((item) => item.name === 'routers')?.value.length).toBe(12925);

      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: false, enabled: true },
        'test',
      );

      // ① status：present=true + 元数据正确 + 无 invalid/notice（状态机仍按 storageState 判 ready）
      const status = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=' + system.id);
      expect(status.status).toBe(200);
      expect(status.body.data['status']).toBe('ready');
      expect(status.body.data['sessionStorage']).toEqual({
        present: true,
        origins: [ETMS_ORIGIN],
        capturedAt: profile.sessionStorageCapturedAt,
      });
      expect(status.body.data['sessionStorageNotice']).toBeNull();

      // ② gate：放行（path=sidecar 路径，notice=null）
      const seedPath = services.auth.sessionSeedPathOf(profile.id);
      const gate = await services.auth.sessionSeedGateOf({ sessionSeedPath: seedPath, domains: ['172.31.240.153'], inject: true });
      expect(gate.path).toBe(seedPath);
      expect(gate.notice).toBeNull();
      expect(gate.meta.present).toBe(true);
      expect(gate.meta.itemCount).toBe(ETMS_ITEMS.length);

      // 响应不回显 value（只回元数据）
      expect(JSON.stringify(status.body)).not.toContain('u'.repeat(64));
      expect(JSON.stringify(status.body)).not.toContain('o'.repeat(64));
    });
  });

  it('手工放置 37KB ETMS 实测形态 sidecar（含格式化 JSON 值）→ status present 且 gate 放行', async () => {
    await withApi({}, async (api) => {
      const services = api.app.services;
      const system = services.systems.create({ name: 'ETMS', baseUrl: ETMS_ORIGIN, domains: ['172.31.240.153'], enabled: true });
      const profile = services.auth.upload({ name: 'ETMS 占位', storageState: stateOf() as never }, 'test');
      services.auth.putSettings(
        system.id,
        { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', allowLocalBrowser: false, autoRefresh: false, enabled: true },
        'test',
      );
      // 复刻真实采集文件：value 为含大量引号的 JSON 字符串，整体约 37KB
      const jsonValue = (size: number, seedChar: string): string => {
        const parts: string[] = [];
        let length = 2;
        let index = 0;
        while (length < size) {
          const chunk = '"' + seedChar + String(index) + '":"' + 'x'.repeat(20) + '",';
          parts.push(chunk);
          length += chunk.length;
          index += 1;
        }
        return ('{' + parts.join('') + '}').slice(0, size);
      };
      const sidecarPath = services.auth.sessionSeedPathOf(profile.id);
      writeFileSync(
        sidecarPath,
        JSON.stringify(
          {
            format: SESSION_SEED_FORMAT,
            capturedAt: '2026-12-17T02:00:00.000Z',
            source: 'setup',
            origins: [
              {
                origin: ETMS_ORIGIN,
                items: [
                  { name: 'token', value: 't'.repeat(216) },
                  { name: 'appUserInfo', value: jsonValue(13322, 'u') },
                  { name: 'routers', value: jsonValue(12925, 'r') },
                ],
              },
            ],
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
      expect(statSync(sidecarPath).size).toBeGreaterThan(25000);

      const status = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/auth/status?systemId=' + system.id);
      expect((status.body.data['sessionStorage'] as { present: boolean }).present).toBe(true);
      expect(status.body.data['sessionStorageNotice']).toBeNull();
      const gate = await services.auth.sessionSeedGateOf({ sessionSeedPath: sidecarPath, domains: ['172.31.240.153'], inject: true });
      expect(gate.path).toBe(sidecarPath);
      expect(gate.notice).toBeNull();
    });
  });
});
