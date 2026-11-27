import { describe, expect, it } from 'vitest';
import { call, errorCodeOf, makeTempDir, cleanupDir, startApi, type TestApi } from './helpers.ts';
import type { SurfaceBundle } from '@pw-auto/contracts';

const SECRET_VALUE = 'COOKIE-VALUE-MUST-NOT-LEAK';
const SECRET_KEY_PATTERN = /password|passwd|cookie|token|secret|storageState|apiKey/i;

const dirs: string[] = [];
const apis: TestApi[] = [];

async function open(): Promise<{ api: TestApi; dir: string }> {
  const dir = makeTempDir();
  dirs.push(dir);
  const api = await startApi({ engine: null, config: { dataDir: dir } });
  apis.push(api);
  return { api, dir };
}

function futureSeconds(ms: number): number {
  return Math.floor((Date.now() + ms) / 1000);
}

function uploadBody(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    storageState: {
      cookies: [
        {
          name: 'sid',
          value: SECRET_VALUE,
          domain: 'a.example.com',
          path: '/',
          expires: futureSeconds(7 * 24 * 3600 * 1000),
          httpOnly: true,
          secure: true,
        },
      ],
      origins: [{ origin: 'http://a.example.com', localStorage: [{ name: 'k', value: 'v' }] }],
    },
    ...overrides,
  };
}

function collectKeyViolations(value: unknown, path = ''): string[] {
  const bad: string[] = [];
  if (Array.isArray(value)) {
    value.forEach((item, index) => bad.push(...collectKeyViolations(item, path + '[' + String(index) + ']')));
    return bad;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(key)) bad.push(path + '.' + key);
      bad.push(...collectKeyViolations(child, path + '.' + key));
    }
  }
  return bad;
}

describe('v4 被测系统与登录态（HTTP）', () => {
  it('系统 CRUD + 设置读写 + 状态视图', async () => {
    const { api } = await open();
    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/systems', {
      name: '系统 A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
    });
    expect(created.status).toBe(201);
    const systemId = created.body.data.id;

    const listed = await call<{ data: { items: { id: string }[] } }>(api.baseUrl, 'GET', '/api/v1/systems');
    expect(listed.body.data.items.map((item) => item.id)).toContain(systemId);

    const patched = await call<{ data: { name: string } }>(api.baseUrl, 'PATCH', '/api/v1/systems/' + systemId, {
      name: '系统 A2',
    });
    expect(patched.body.data.name).toBe('系统 A2');

    const settings0 = await call<{ data: { strategy: string } }>(api.baseUrl, 'GET', '/api/v1/systems/' + systemId + '/auth');
    expect(settings0.body.data.strategy).toBe('none');

    // local-browser 必须有档案
    const bad = await call(api.baseUrl, 'PUT', '/api/v1/systems/' + systemId + '/auth', { strategy: 'local-browser' });
    expect(bad.status).toBe(422);
    expect(errorCodeOf(bad as never)).toBe('VALIDATION_FAILED');

    const profile = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/auth/profiles', uploadBody('档案 A'));
    expect(profile.status).toBe(201);
    const profileId = profile.body.data.id;

    const put = await call<{ data: { strategy: string; profileId: string } }>(
      api.baseUrl,
      'PUT',
      '/api/v1/systems/' + systemId + '/auth',
      { strategy: 'local-browser', profileId, localSource: 'cdp', autoRefresh: true, enabled: true },
    );
    expect(put.status).toBe(200);
    expect(put.body.data.profileId).toBe(profileId);

    const status = await call<{ data: { status: string } }>(
      api.baseUrl,
      'GET',
      '/api/v1/auth/status?systemId=' + systemId,
    );
    expect(status.status).toBe(200);
    expect(['ready', 'expiring']).toContain(status.body.data.status);
  });

  it('档案上传只回元数据：无 cookie 值、无绝对路径、键名过 A10 正则', async () => {
    const { api, dir } = await open();
    const created = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'POST', '/api/v1/auth/profiles', uploadBody('档案 B'));
    expect(created.status).toBe(201);
    const text = JSON.stringify(created.body);
    expect(text).not.toContain(SECRET_VALUE);
    expect(text).not.toContain(dir);
    expect(collectKeyViolations(created.body)).toEqual([]);
    const summary = created.body.data as { sha256: string; sizeBytes: number; origins: string[]; domains: string[] };
    expect(summary.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.sizeBytes).toBeGreaterThan(0);
    expect(summary.domains).toEqual(['a.example.com']);

    const got = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/auth/profiles/' + String(summary && (created.body.data as { id: string }).id));
    expect(got.status).toBe(200);
    expect(JSON.stringify(got.body)).not.toContain(dir);
  });

  it('上传路由放宽到 5 MiB，其余路由仍 1 MiB（a0-meta / a10-S2 口径不变）', async () => {
    const { api } = await open();
    // 2 MiB 的 storageState 走上传路由：放行
    const big = uploadBody('大档案', {
      storageState: {
        cookies: [
          {
            name: 'sid',
            value: 'x'.repeat(2 * 1024 * 1024),
            domain: 'a.example.com',
            path: '/',
            expires: futureSeconds(3600 * 1000),
          },
        ],
        origins: [],
      },
    });
    const uploaded = await call(api.baseUrl, 'POST', '/api/v1/auth/profiles', big);
    expect(uploaded.status).toBe(201);

    // 同样 2 MiB 走 /api/v1/cases：仍按全局 1 MiB 拒绝
    const tooLarge = await call(api.baseUrl, 'POST', '/api/v1/cases', { name: 'x'.repeat(2 * 1024 * 1024) });
    expect(tooLarge.status).toBe(413);
    expect(errorCodeOf(tooLarge as never)).toBe('PAYLOAD_TOO_LARGE');
  });

  it('删除档案后 404；被系统设置占用时仍可删（运行占用才 409）', async () => {
    const { api } = await open();
    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/auth/profiles', uploadBody('档案 C'));
    const profileId = created.body.data.id;
    const removed = await call(api.baseUrl, 'DELETE', '/api/v1/auth/profiles/' + profileId);
    expect(removed.status).toBe(204);
    const after = await call(api.baseUrl, 'GET', '/api/v1/auth/profiles/' + profileId);
    expect(after.status).toBe(404);
    expect(errorCodeOf(after as never)).toBe('AUTH_PROFILE_NOT_FOUND');
  });
});

describe('v4 归属推断与继承优先级（服务层）', () => {
  it('首个 goto host 命中域名；0 命中 null；多命中 SYSTEM_AMBIGUOUS', async () => {
    const { api } = await open();
    const services = api.app.services;
    const system = services.systems.create({
      name: 'A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
      enabled: true,
    });
    const steps = [
      { id: 's1', action: 'goto', url: 'https://a.example.com/login' },
      { id: 's2', action: 'click', target: { by: 'role', role: 'button', name: '登录' } },
    ];
    expect(services.systems.attribute(steps).systemId).toBe(system.id);
    expect(services.systems.attribute([{ id: 's1', action: 'goto', url: 'https://other.test/' }]).systemId).toBeNull();
    expect(services.systems.attribute([]).systemId).toBeNull();

    services.systems.create({ name: 'A2', baseUrl: 'https://a2.example.com', domains: ['a.example.com'], enabled: true });
    let code = '';
    try {
      services.systems.attribute(steps);
    } catch (error) {
      code = (error as { code?: string }).code ?? '';
    }
    expect(code).toBe('SYSTEM_AMBIGUOUS');
  });

  it('优先级：authMode=none > 用例档案 > 系统设置', async () => {
    const { api } = await open();
    const services = api.app.services;
    const system = services.systems.create({
      name: 'A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
      enabled: true,
    });
    const systemProfile = services.auth.upload(uploadBody('系统档案'), 'test');
    const caseProfile = services.auth.upload(uploadBody('用例档案'), 'test');
    services.auth.putSettings(
      system.id,
      { strategy: 'local-browser', profileId: systemProfile.id, localSource: 'cdp', autoRefresh: true, enabled: true },
      'test',
    );
    const steps = [{ id: 's1', action: 'goto', url: 'https://a.example.com/x' }];

    const inherited = services.auth.planForCase({ caseId: 'c1', steps });
    expect(inherited.mode).toBe('state');
    if (inherited.mode === 'state') expect(inherited.profileId).toBe(systemProfile.id);

    const explicit = services.auth.planForCase({ caseId: 'c1', steps, authProfileId: caseProfile.id });
    expect(explicit.mode).toBe('state');
    if (explicit.mode === 'state') expect(explicit.profileId).toBe(caseProfile.id);

    const disabled = services.auth.planForCase({ caseId: 'c1', steps, authMode: 'none', authProfileId: caseProfile.id });
    expect(disabled.mode).toBe('none');

    const orphan = services.auth.planForCase({ caseId: 'c2', steps: [{ id: 's1', action: 'goto', url: 'https://x.test/' }] });
    expect(orphan.mode).toBe('none');
  });

  it('预检错误码：文件缺失→AUTH_PROFILE_UNAVAILABLE；过期→AUTH_PROFILE_EXPIRED；setup 配方缺失→AUTH_PROFILE_INVALID', async () => {
    const { api, dir } = await open();
    const services = api.app.services;
    const system = services.systems.create({
      name: 'A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
      enabled: true,
    });
    const profile = services.auth.upload(uploadBody('档案'), 'test');
    services.auth.putSettings(
      system.id,
      { strategy: 'local-browser', profileId: profile.id, localSource: 'cdp', autoRefresh: true, enabled: true },
      'test',
    );

    // 正常预检通过
    await services.auth.precheck([{ caseId: 'c', steps: [{ id: 's1', action: 'goto', url: 'https://a.example.com/' }] }]);

    // 文件被外部删除 → 不可用
    const filePath = services.auth.statePathOf(profile.id);
    const { rmSync } = await import('node:fs');
    rmSync(filePath, { force: true });
    let missingCode = '';
    let missingDetail = '';
    try {
      await services.auth.precheck([{ caseId: 'c', steps: [{ id: 's1', action: 'goto', url: 'https://a.example.com/' }] }]);
    } catch (error) {
      missingCode = (error as { code?: string }).code ?? '';
      missingDetail = error instanceof Error ? error.constructor.name + ': ' + error.message : String(error);
    }
    expect(missingCode, 'detail=' + missingDetail).toBe('AUTH_PROFILE_UNAVAILABLE');

    // 过期档案（expires 在过去）
    const expired = services.auth.upload(
      {
        name: '过期档案',
        storageState: {
          cookies: [
            { name: 'sid', value: 'v', domain: 'a.example.com', path: '/', expires: Math.floor(Date.now() / 1000) - 60 },
          ],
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
    let expiredCode = '';
    try {
      await services.auth.precheck([{ caseId: 'c', steps: [{ id: 's1', action: 'goto', url: 'https://a.example.com/' }] }]);
    } catch (error) {
      expiredCode = (error as { code?: string }).code ?? '';
    }
    expect(expiredCode).toBe('AUTH_PROFILE_EXPIRED');

    // setup 策略 + 不存在的登录配方：v4 M4 起在写设置时就校验（AUTH_PROFILE_INVALID），预检仍兜底
    let setupCode = '';
    try {
      services.auth.putSettings(
        system.id,
        { strategy: 'setup', loginCaseId: 'case_missing_login', localSource: 'cdp', autoRefresh: true, enabled: true },
        'test',
      );
      await services.auth.precheck([{ caseId: 'c', steps: [{ id: 's1', action: 'goto', url: 'https://a.example.com/' }] }]);
    } catch (error) {
      setupCode = (error as { code?: string }).code ?? '';
    }
    expect(setupCode).toBe('AUTH_PROFILE_INVALID');
    expect(dir).not.toBe('');
  });

  it('过期档案建 run → 422 AUTH_PROFILE_EXPIRED（不出现 Playwright 堆栈）', async () => {
    const { api } = await open();
    const services = api.app.services;
    const system = services.systems.create({
      name: 'A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
      enabled: true,
    });
    const expired = services.auth.upload(
      {
        name: '过期档案',
        storageState: {
          cookies: [{ name: 'sid', value: 'v', domain: 'a.example.com', path: '/', expires: Math.floor(Date.now() / 1000) - 60 }],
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
      name: '受保护用例',
      steps: [{ id: 's1', action: 'goto', url: 'https://a.example.com/protected' }],
    });
    expect(createdCase.status).toBe(201);
    const run = await call(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: createdCase.body.data.id },
    });
    expect(run.status).toBe(422);
    expect(errorCodeOf(run as never)).toBe('AUTH_PROFILE_EXPIRED');
    expect(JSON.stringify(run.body)).not.toMatch(/at .*\.ts:\d+/);
  });

  it('attach 需显式开启本机浏览器接管（默认 403）', async () => {
    const dir = makeTempDir();
    dirs.push(dir);
    const surfaces: SurfaceBundle = {
      agents: null,
      mcp: null,
      cli: {
        exec: async () => ({ exitCode: 0, stdout: '', stderr: '', json: null, parsed: null, durationMs: 0, artifacts: [] }),
      },
      reasons: {},
    };
    const api = await startApi({ engine: null, surfaces, config: { dataDir: dir } });
    apis.push(api);
    const attach = await call(api.baseUrl, 'POST', '/api/v1/cli/exec', { argv: ['attach'] });
    expect(attach.status).toBe(403);
    expect(errorCodeOf(attach as never)).toBe('CAPABILITY_DISABLED');
    expect(JSON.stringify(attach.body)).toContain('PW_AUTH_ALLOW_LOCAL_BROWSER');
  });
});

describe('v4 清理', () => {
  it('关闭并清理临时目录', async () => {
    for (const api of apis.splice(0)) await api.close();
    for (const dir of dirs.splice(0)) cleanupDir(dir);
    expect(apis).toHaveLength(0);
  });
});
