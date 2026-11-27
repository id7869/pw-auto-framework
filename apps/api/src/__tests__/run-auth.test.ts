import { describe, expect, it } from 'vitest';
import { call, errorCodeOf, makeTempDir, startApi, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

const SECRET_KEY_PATTERN = /password|passwd|cookie|token|secret|storageState|apiKey/i;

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

describe('run 级登录态来源（v4 目标 A）', () => {
  it('Run 响应含 auth/authCases 且只有元数据（无路径/无 cookie 值）', async () => {
    const dir = makeTempDir();
    const api: TestApi = await startApi({ engine: createFakeEngine(), config: { dataDir: dir } });
    try {
      const services = api.app.services;
      const system = services.systems.create({
        name: '订单中心',
        baseUrl: 'http://127.0.0.1:4174',
        domains: ['127.0.0.1'],
        enabled: true,
      });
      const profile = services.auth.upload(
        {
          name: '订单中心-档案',
          storageState: {
            cookies: [
              { name: 'sid', value: 'COOKIE-VALUE-MUST-NOT-LEAK', domain: '127.0.0.1', path: '/', expires: Math.floor((Date.now() + 3600_000) / 1000) },
            ],
            origins: [],
          },
        },
        'test',
      );
      services.auth.putSettings(system.id, {
        strategy: 'local-browser',
        profileId: profile.id,
        localSource: 'cdp',
        autoRefresh: true,
        enabled: true,
      }, 'test');

      const createdCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '受保护页用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/protected-content' }],
        systemId: system.id,
      });
      expect(createdCase.status).toBe(201);

      const run = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: createdCase.body.data.id },
      });
      expect(run.status).toBe(202);
      const runId = (run.body.data as { id: string }).id;

      const detail = await call<{ data: Record<string, unknown> }>(api.baseUrl, 'GET', '/api/v1/runs/' + runId);
      expect(detail.status).toBe(200);
      const auth = detail.body.data['auth'] as {
        strategy: string;
        profileId: string | null;
        profileName: string | null;
        resolution?: string;
      } | null;
      expect(auth).not.toBeNull();
      expect(auth?.strategy).toBe('local-browser');
      expect(auth?.profileId).toBe(profile.id);
      expect(auth?.profileName).toBe('订单中心-档案');
      expect(auth?.resolution).toBe('default');

      const authCases = detail.body.data['authCases'] as { caseId: string; systemId: string | null; plan: { profileId: string | null } }[];
      expect(authCases).toHaveLength(1);
      expect(authCases[0]?.caseId).toBe(createdCase.body.data.id);
      expect(authCases[0]?.systemId).toBe(system.id);
      expect(authCases[0]?.plan.profileId).toBe(profile.id);

      // 列表响应同样带 auth（列表页徽标数据来源）
      const list = await call<{ data: { items: Record<string, unknown>[] } }>(api.baseUrl, 'GET', '/api/v1/runs?limit=5');
      const first = list.body.data.items[0] as { auth?: { profileId?: string | null } };
      expect(first?.auth?.profileId).toBe(profile.id);

      const text = JSON.stringify(detail.body) + JSON.stringify(list.body);
      expect(text).not.toContain('COOKIE-VALUE-MUST-NOT-LEAK');
      expect(text).not.toContain(dir);
      expect(collectKeyViolations(detail.body)).toEqual([]);
      expect(collectKeyViolations(list.body)).toEqual([]);
    } finally {
      await api.close();
    }
  });

  it('用例 authMode=none → resolution=none，不伪造档案', async () => {
    const dir = makeTempDir();
    const api: TestApi = await startApi({ engine: createFakeEngine(), config: { dataDir: dir } });
    try {
      const createdCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
        name: '公开页用例',
        steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
        authMode: 'none',
      });
      const run = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId: createdCase.body.data.id },
      });
      const detail = await call<{ data: { auth: { strategy: string; resolution?: string } | null } }>(
        api.baseUrl,
        'GET',
        '/api/v1/runs/' + run.body.data.id,
      );
      expect(detail.body.data.auth?.strategy).toBe('none');
      expect(detail.body.data.auth?.resolution).toBe('none');
    } finally {
      await api.close();
    }
  });
});
