/**
 * A19 登录态复用 / 继承 / 自愈验收（v4）。
 *
 * 覆盖：上传存档注入生效、未绑定时失败、系统隔离、过期预检、setup 失败归因、
 * 存档丢失归因与脱敏、路由级 body 限制、cookie 值不泄漏、零配置回归。
 *
 * 说明（P0 结论 docs/research/auth-spike.md）：真实「本机浏览器 CDP 抓取」在 CI 不可用
 * （需要用户已开 --remote-debugging-port 且 PW_AUTH_ALLOW_LOCAL_BROWSER=1），本 spec 只覆盖
 * 上传 + 失败/自愈路径；CDP 抓取能力由 packages/automation 的单测（auth-config / auth-helpers）
 * 与 P0 §3.4 的实测记录覆盖，不在此伪造。
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  createCase,
  createSystem,
  createRun,
  errorCodeOf,
  getMeta,
  http,
  listRunArtifacts,
  listRunItems,
  setSystemAuth,
  startRunWithAuth,
  uploadAuthProfile,
  waitRun,
} from '../support/api.ts';
import { AUTH_COOKIE_NAME, AUTH_COOKIE_VALUE, DATA_DIR, FIXTURE_BASE } from '../support/env.ts';
import type { Run } from '../support/types.ts';

test.describe.configure({ mode: 'serial' });

// 与 fixture 的 /protected-content 文本完全一致（expectText 走官方 toHaveText，需精确匹配）
const SENTINEL_TEXT = '受保护内容已加载（需要登录态）';

interface Fixtures {
  systemA: string;
  systemB: string;
  systemC: string;
  systemD: string;
  profileGood: string;
  profileBad: string;
  caseProtectedA: string;
  caseProtectedB: string;
  casePublic: string;
  caseSetupC: string;
  caseD: string;
  loginRecipe: string;
}

const ids: Fixtures = {
  systemA: '',
  systemB: '',
  systemC: '',
  systemD: '',
  profileGood: '',
  profileBad: '',
  caseProtectedA: '',
  caseProtectedB: '',
  casePublic: '',
  caseSetupC: '',
  caseD: '',
  loginRecipe: '',
};

const protectedSteps = () => [
  { id: 's1', action: 'goto', url: FIXTURE_BASE + '/protected-content' },
  { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'protected-content' }, value: SENTINEL_TEXT },
];

function storageState(value: string, expiresInMs = 7 * 24 * 3600 * 1000) {
  return {
    cookies: [
      {
        name: AUTH_COOKIE_NAME,
        value,
        domain: '127.0.0.1',
        path: '/',
        expires: Math.floor((Date.now() + expiresInMs) / 1000),
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
      },
    ],
    origins: [],
  };
}

function runErrorCode(run: Run): string | null {
  const record = run as unknown as { error?: { code?: string } | null };
  return record.error?.code ?? null;
}

test.beforeAll(async () => {
  const suffix = String(Date.now()).slice(-6);
  const systemA = await createSystem({ name: 'A19-A-' + suffix, baseUrl: FIXTURE_BASE, domains: ['127.0.0.1'] });
  const systemB = await createSystem({ name: 'A19-B-' + suffix, baseUrl: FIXTURE_BASE, domains: ['127.0.0.20'] });
  const systemC = await createSystem({ name: 'A19-C-' + suffix, baseUrl: FIXTURE_BASE, domains: ['127.0.0.30'] });
  const systemD = await createSystem({ name: 'A19-D-' + suffix, baseUrl: FIXTURE_BASE, domains: ['127.0.0.40'] });
  ids.systemA = systemA.id;
  ids.systemB = systemB.id;
  ids.systemC = systemC.id;
  ids.systemD = systemD.id;

  const good = await uploadAuthProfile({ name: 'A19 有效档案 ' + suffix, storageState: storageState(AUTH_COOKIE_VALUE) });
  const bad = await uploadAuthProfile({ name: 'A19 错误档案 ' + suffix, storageState: storageState('wrong-cookie-value') });
  ids.profileGood = good.id;
  ids.profileBad = bad.id;

  const caseA = await createCase({ name: 'A19 受保护页（系统 A）', steps: protectedSteps(), systemId: systemA.id });
  const caseB = await createCase({ name: 'A19 受保护页（系统 B）', steps: protectedSteps(), systemId: systemB.id });
  const casePublic = await createCase({
    name: 'A19 公开页（零配置）',
    steps: [
      { id: 's1', action: 'goto', url: FIXTURE_BASE + '/' },
      { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
    ],
  });
  const recipe = await createCase({
    name: 'A19 登录配方（故意失败）',
    steps: [
      { id: 's1', action: 'goto', url: FIXTURE_BASE + '/login' },
      { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'login-result' }, value: '这段文案永远不会出现' },
    ],
  });
  const caseSetupC = await createCase({ name: 'A19 setup 用例（系统 C）', steps: protectedSteps(), systemId: systemC.id });
  const caseD = await createCase({ name: 'A19 受保护页（系统 D）', steps: protectedSteps(), systemId: systemD.id });

  ids.caseProtectedA = caseA.id;
  ids.caseProtectedB = caseB.id;
  ids.casePublic = casePublic.id;
  ids.loginRecipe = recipe.id;
  ids.caseSetupC = caseSetupC.id;
  ids.caseD = caseD.id;
});

test('A19-0 零配置回归：系统未配置登录态时按旧行为运行', async () => {
  const run = await createRun({ target: { kind: 'case', caseId: ids.casePublic } });
  const finished = await waitRun(run.id);
  expect(finished.status).toBe('passed');
  const meta = await getMeta();
  const capabilities = meta.capabilities as unknown as { auth?: { enabled: boolean; capture: Record<string, boolean> } };
  expect(capabilities.auth).toBeDefined();
  expect(capabilities.auth?.capture.upload).toBe(true);
});

test('A19-1 上传档案并绑定系统 A → 受保护页用例通过（存档注入真实生效）', async () => {
  const settings = await setSystemAuth(ids.systemA, {
    strategy: 'local-browser',
    profileId: ids.profileGood,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });
  expect(settings['strategy']).toBe('local-browser');

  const run = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedA } });
  const finished = await waitRun(run.id);
  expect(finished.status).toBe('passed');
  const items = await listRunItems(run.id);
  expect(items.items.map((item) => item.outcome)).toEqual(['expected']);
});

test('A19-2 解除绑定 → 同一用例失败（证明没有假通过）', async () => {
  await setSystemAuth(ids.systemA, { strategy: 'none' });
  const run = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedA } });
  const finished = await waitRun(run.id);
  expect(finished.status).toBe('failed');
  const items = await listRunItems(run.id);
  expect(items.items.every((item) => item.outcome !== 'expected')).toBe(true);
});

let runWithAuthId = '';

test('A19-3 系统隔离：A 有档案通过、B 的错误档案不影响 A', async () => {
  await setSystemAuth(ids.systemA, {
    strategy: 'local-browser',
    profileId: ids.profileGood,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });
  await setSystemAuth(ids.systemB, {
    strategy: 'local-browser',
    profileId: ids.profileBad,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });

  const runA = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedA } });
  const finishedA = await waitRun(runA.id);
  expect(finishedA.status).toBe('passed');

  const runB = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedB } });
  const finishedB = await waitRun(runB.id);
  // 严格单值：错误档案的失败必须是 failed（t29 判定：多轮重跑稳定 failed/exitCode=1/error=null，无抖动证据）
  expect(finishedB.status).toBe('failed');

  runWithAuthId = finishedA.id;
});

test('A19-4 过期档案 → 422 AUTH_PROFILE_EXPIRED，且无堆栈/绝对路径', async () => {
  const expired = await uploadAuthProfile({
    name: 'A19 过期档案',
    storageState: storageState(AUTH_COOKIE_VALUE, -3600 * 1000),
  });
  await setSystemAuth(ids.systemB, {
    strategy: 'local-browser',
    profileId: expired.id,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });

  const response = await startRunWithAuth(ids.caseProtectedB, null);
  expect(response.status).toBe(422);
  expect(errorCodeOf(response)).toBe('AUTH_PROFILE_EXPIRED');
  expect(response.text).not.toMatch(/at\s.+\.ts:\d+/);
  expect(response.text).not.toContain(DATA_DIR);
});

test('A19-5 setup 预登录失败 → AUTH_SETUP_FAILED，且不出现 skipped 假通过', async () => {
  await setSystemAuth(ids.systemC, {
    strategy: 'setup',
    loginCaseId: ids.loginRecipe,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });

  const run = await createRun({ target: { kind: 'case', caseId: ids.caseSetupC } });
  const finished = await waitRun(run.id, { timeoutMs: 240_000 });
  expect(['error', 'failed']).toContain(finished.status);
  expect(runErrorCode(finished)).toBe('AUTH_SETUP_FAILED');
  const items = await listRunItems(run.id);
  // 未执行的用例必须以非 expected 结果可见（此处是 missing），绝不允许静默消失
  expect(items.items.length).toBeGreaterThan(0);
  expect(items.items.every((item) => item.outcome !== 'expected')).toBe(true);
  // 报告口径：setup 失败不得被算成 skipped 通过（t4 的 R1 规则）
  expect(finished.stats.skipped).toBe(0);
  // v4 目标 B：被 setup 阻断的用例必须计入 unexpected（不得全 0）
  expect(finished.stats.unexpected).toBeGreaterThanOrEqual(1);
  // v4 目标 A：run 响应带真实解析结果（resolution=setup）
  const detail = await http('GET', '/api/v1/runs/' + run.id);
  const runAuth = (detail.body as { data?: { auth?: { resolution?: string; strategy?: string } | null } }).data?.auth;
  expect(runAuth?.resolution).toBe('setup');
  expect(runAuth?.strategy).toBe('setup');
  // v4 R3：登录态故障的运行必须 healable=false（Healer 门禁）
  const runBody = (detail.body as { data?: { healable?: boolean } }).data;
  expect(runBody?.healable).toBe(false);
  // v4 R7：run.error.message 只留分类文案——不得拼 stderr/stdout，也不得出现路径或凭据哨兵
  const errorMessage = String(((finished as unknown as { error?: { message?: string } }).error?.message) ?? '');
  expect(errorMessage).toContain('登录配方用例未通过');
  expect(errorMessage).not.toMatch(/[A-Za-z]:\\/);
  expect(errorMessage).not.toContain(AUTH_COOKIE_VALUE);
  expect(errorMessage).not.toMatch(/stdout|stderr/);
});

test('A19-6 存档文件丢失 → AUTH_PROFILE_UNAVAILABLE，消息只留文件名（无盘符）', async () => {
  const removable = await uploadAuthProfile({ name: 'A19 将被删除的档案', storageState: storageState(AUTH_COOKIE_VALUE) });
  await setSystemAuth(ids.systemD, {
    strategy: 'local-browser',
    profileId: removable.id,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });

  const stateFile = join(DATA_DIR, 'auth-profiles', removable.id + '.json');
  expect(existsSync(stateFile)).toBe(true);
  rmSync(stateFile, { force: true });

  const response = await startRunWithAuth(ids.caseD, null);
  expect([404, 409, 422]).toContain(response.status);
  expect(errorCodeOf(response)).toBe('AUTH_PROFILE_UNAVAILABLE');
  expect(response.text).toContain(removable.id + '.json');
  expect(response.text).not.toMatch(/[A-Za-z]:\\/);
});

test('A19-7 上传路由 2 MiB 通过 / 6 MiB 413；/api/v1/cases 仍 1 MiB', async () => {
  const makeBody = (bytes: number): string =>
    JSON.stringify({
      name: 'A19 大档案 ' + String(bytes),
      storageState: {
        cookies: [
          {
            name: 'sid',
            value: 'x'.repeat(bytes),
            domain: '127.0.0.1',
            path: '/',
            expires: Math.floor((Date.now() + 3600 * 1000) / 1000),
          },
        ],
        origins: [],
      },
    });

  const twoMiB = await http('POST', '/api/v1/auth/profiles', { rawBody: makeBody(2 * 1024 * 1024) });
  expect(twoMiB.status).toBe(201);

  const sixMiB = await http('POST', '/api/v1/auth/profiles', { rawBody: makeBody(6 * 1024 * 1024) });
  expect(sixMiB.status).toBe(413);
  expect(errorCodeOf(sixMiB)).toBe('PAYLOAD_TOO_LARGE');

  const casesTooLarge = await http('POST', '/api/v1/cases', {
    rawBody: JSON.stringify({ name: 'x'.repeat(2 * 1024 * 1024) }),
  });
  expect(casesTooLarge.status).toBe(413);
  expect(errorCodeOf(casesTooLarge)).toBe('PAYLOAD_TOO_LARGE');
});

test('A19-8 响应与产物中不出现 cookie 值哨兵', async () => {
  expect(runWithAuthId).not.toBe('');
  const targets = [
    await http('GET', '/api/v1/runs/' + encodeURIComponent(runWithAuthId)),
    await http('GET', '/api/v1/runs/' + encodeURIComponent(runWithAuthId) + '/items?limit=100'),
    await http('GET', '/api/v1/runs/' + encodeURIComponent(runWithAuthId) + '/artifacts?limit=100'),
    await http('GET', '/api/v1/auth/profiles?limit=100'),
    await http('GET', '/api/v1/systems?limit=100'),
  ];
  for (const target of targets) {
    expect(target.text).not.toContain(AUTH_COOKIE_VALUE);
  }

  const artifacts = await listRunArtifacts(runWithAuthId, '?limit=50');
  expect(artifacts.items.length).toBeGreaterThan(0);
  for (const artifact of artifacts.items) {
    const content = await http(
      'GET',
      '/api/v1/runs/' + encodeURIComponent(runWithAuthId) + '/artifacts/' + encodeURIComponent(artifact.id) + '/content',
      { timeoutMs: 30_000 },
    );
    expect(content.status, 'artifact content ' + artifact.kind).toBe(200);
    expect(content.text).not.toContain(AUTH_COOKIE_VALUE);
    // v4 L6：**我们自己生成**的产物（spec/stdout/stderr 等）不得出现 dataDir 前缀或盘符；
    // 官方 JSON 报告与 trace 是第三方产物（config.argv/rootDir 天然含绝对路径），不在脱敏范围内。
    const official = artifact.kind === 'json-report' || artifact.kind === 'trace';
    if (!official) {
      expect(content.text, 'artifact 不含 DATA_DIR 前缀 ' + artifact.kind).not.toContain(DATA_DIR);
      expect(content.text, 'artifact 不含盘符 ' + artifact.kind).not.toMatch(/[A-Za-z]:\\/);
    }
  }
});
