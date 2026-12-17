/**
 * A21 sessionStorage 登录态适配独立验收（v5，P1 + P2）。
 *
 * 目的：不复用实现方单测结论，用**真实 API + 真实 Playwright 引擎 + 真实 Chromium** 独立验证
 * 「token 只写 sessionStorage」的站点能否靠 setup 采集 + steps 注入复用登录态。
 *
 * 覆盖：
 *  - E1 正向（setup 策略）：登录配方只把 token 写 sessionStorage → setup 采集段产出 sidecar →
 *    业务用例（steps 模式）通过；/auth/status 只回元数据；run.auth.sessionStorageInjected=true。
 *  - E2 反向对照（upload + local-browser）：带 sidecar 通过；**删掉 sidecar 后同一用例失败**，
 *    且“落回登录壳页”探针用例通过（证明是种子生效，不是碰巧）。
 *  - E3 运行期 origin 闸门：sidecar origins 与 system.domains 无交集 → 不注入、
 *    告警含 AUTH_SESSION_ORIGIN_MISMATCH、业务用例落回登录页。
 *  - E4 浏览器级 origin 守卫：闸门放行（sidecar 已交给引擎）但 sidecar origin 与页面 origin 不同
 *    （同 host 不同端口）→ init script 不写入 token，业务用例落回登录页。
 *  - E5 安全抽查：seed 值不出现在生成 spec 文本、API 响应与日志中；数据目录内只允许存在于 .session.json。
 *
 * 说明：fixture 站点新增 /session-login（提交时只写 sessionStorage，不写 cookie）与
 * /session-protected（页面脚本只认 sessionStorage，缺失即 location.replace 回登录页）。
 * E2 的反向对照刻意放在 state 模式（upload 档案）而不是 setup 策略：setup 每次 run 都会重跑登录配方
 * 并重新采集 sidecar（docs/AUTH.md §3「setup 由每次运行时自动重跑」），删旧文件无法制造“无种子”对照。
 */

import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  createCase,
  createRun,
  createSystem,
  fetchArtifactContent,
  getAuthStatus,
  http,
  listRunArtifacts,
  listRunItems,
  setSystemAuth,
  uploadAuthProfile,
  waitRun,
} from '../support/api.ts';
import {
  DATA_DIR,
  FIXTURE_BASE,
  SESSION_PROTECTED_SENTINEL,
  SESSION_TOKEN,
  SESSION_TOKEN_NAME,
} from '../support/env.ts';
import type { Artifact, CaseStep, Run } from '../support/types.ts';

const SEED_FORMAT = 'pw-auto-session-storage/1';
const PROFILES_DIR = join(DATA_DIR, 'auth-profiles');

/** statePath → sidecar 路径（契约 §2.1 的纯派生规则；此处只做验收侧复算，不 import 产品包） */
function sidecarPathFor(statePath: string): string {
  return statePath.replace(/\.json$/i, '') + '.session.json';
}

interface SessionSeedFile {
  format: string;
  capturedAt: string;
  source: string;
  origins: { origin: string; items: { name: string; value: string }[] }[];
}

interface RunAuthLite {
  strategy?: string;
  resolution?: string;
  sessionStorageInjected?: boolean;
}

interface RunDetail extends Run {
  auth?: RunAuthLite | null;
  authCases?: { caseId: string; plan: RunAuthLite }[];
}

interface AuthStatusLite {
  status?: string;
  sessionStorage?: { present: boolean; origins: string[]; capturedAt: string | null } | null;
  sessionStorageNotice?: string | null;
}

function readSeed(filePath: string): SessionSeedFile {
  return JSON.parse(readFileSync(filePath, 'utf8')) as SessionSeedFile;
}

async function runDetailOf(runId: string): Promise<RunDetail> {
  const response = await http('GET', '/api/v1/runs/' + encodeURIComponent(runId));
  expect(response.status).toBe(200);
  return (response.body as { data: RunDetail }).data;
}

function walkFiles(root: string, acc: string[] = []): string[] {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const absolute = join(root, entry.name);
    if (entry.isDirectory()) walkFiles(absolute, acc);
    else if (entry.isFile()) acc.push(absolute);
  }
  return acc;
}

/** 目录内「包含给定 UTF-8 文本」的文件（数据库/报告/日志都是未压缩文本，可直接字节比对） */
function filesContaining(root: string, needle: string): string[] {
  const hits: string[] = [];
  const encoded = Buffer.from(needle, 'utf8');
  for (const file of walkFiles(root)) {
    let buffer: Buffer;
    try {
      buffer = readFileSync(file);
    } catch {
      continue;
    }
    if (buffer.includes(encoded)) hits.push(file);
  }
  return hits;
}

/** 运行产物里的文本类内容（spec/stdout/stderr/json-report/console 等），二进制产物按 kind 跳过 */
const TEXT_ARTIFACT_KINDS = new Set(['spec', 'stdout', 'stderr', 'json-report', 'console', 'other', 'snapshot']);

async function textArtifactsOf(runId: string): Promise<{ artifact: Artifact; text: string }[]> {
  const list = await listRunArtifacts(runId, '?limit=100');
  const out: { artifact: Artifact; text: string }[] = [];
  for (const artifact of list.items) {
    if (!TEXT_ARTIFACT_KINDS.has(artifact.kind)) continue;
    const content = await fetchArtifactContent(runId, artifact.id);
    if (content.status !== 200) continue;
    out.push({ artifact, text: content.text });
  }
  return out;
}

/** 登录配方：只写 sessionStorage 的站点（点击提交 → location.assign 到受保护页） */
const recipeSteps = (): CaseStep[] => [
  { id: 'r1', action: 'goto', url: FIXTURE_BASE + '/session-login' },
  { id: 'r2', action: 'fill', target: { by: 'label', text: '用户名' }, value: 'demo-user' },
  { id: 'r3', action: 'fill', target: { by: 'label', text: '密码' }, value: 'demo-pass' },
  { id: 'r4', action: 'click', target: { by: 'testId', testId: 'session-login-submit' } },
  { id: 'r5', action: 'expectVisible', target: { by: 'testId', testId: 'session-protected-content' } },
];

/** 受保护页：只有 sessionStorage 有 token 时才渲染哨兵文本（无种子 → 页面脚本跳回登录壳页） */
const protectedSteps = (): CaseStep[] => [
  { id: 's1', action: 'goto', url: FIXTURE_BASE + '/session-protected' },
  {
    id: 's2',
    action: 'expectText',
    target: { by: 'testId', testId: 'session-protected-content' },
    value: SESSION_PROTECTED_SENTINEL,
  },
];

/** 落回登录壳页探针：无种子时应被 /session-protected 的页面脚本重定向到 /session-login */
const loginShellSteps = (): CaseStep[] => [
  { id: 's1', action: 'goto', url: FIXTURE_BASE + '/session-protected' },
  { id: 's2', action: 'expectVisible', target: { by: 'testId', testId: 'session-login-title' } },
];

function storageStateOf(cookieValue: string): { cookies: unknown[]; origins: unknown[] } {
  return {
    cookies: [
      {
        name: 'pw_a21_dummy',
        value: cookieValue,
        domain: '127.0.0.1',
        path: '/',
        expires: Math.floor((Date.now() + 2 * 3600 * 1000) / 1000),
        httpOnly: false,
        secure: false,
        sameSite: 'Lax',
      },
    ],
    origins: [],
  };
}

function seedBodyOf(origin: string): { origins: { origin: string; items: { name: string; value: string }[] }[] } {
  return { origins: [{ origin, items: [{ name: SESSION_TOKEN_NAME, value: SESSION_TOKEN }] }] };
}

interface Ids {
  systemSetup: string;
  systemUpload: string;
  systemGate: string;
  systemGuard: string;
  systemSetupRegression: string;
  recipe: string;
  recipeWithoutSeed: string;
  caseProtectedSetup: string;
  caseProtectedUpload: string;
  caseLoginUpload: string;
  caseProtectedGate: string;
  caseLoginGate: string;
  caseProtectedGuard: string;
  caseLoginGuard: string;
  casePublicSetupRegression: string;
  profileUpload: string;
  profileGate: string;
  profileGuard: string;
}

const ids: Ids = {
  systemSetup: '',
  systemUpload: '',
  systemGate: '',
  systemGuard: '',
  systemSetupRegression: '',
  recipe: '',
  recipeWithoutSeed: '',
  caseProtectedSetup: '',
  caseProtectedUpload: '',
  caseLoginUpload: '',
  caseProtectedGate: '',
  caseLoginGate: '',
  caseProtectedGuard: '',
  caseLoginGuard: '',
  casePublicSetupRegression: '',
  profileUpload: '',
  profileGate: '',
  profileGuard: '',
};

test.beforeAll(async () => {
  const suffix = String(Date.now()).slice(-6);
  const domains = ['127.0.0.1'];

  const systemSetup = await createSystem({ name: 'A21 setup 系统 ' + suffix, baseUrl: FIXTURE_BASE, domains });
  const systemUpload = await createSystem({ name: 'A21 upload 系统 ' + suffix, baseUrl: FIXTURE_BASE, domains });
  const systemGate = await createSystem({ name: 'A21 origin 闸门系统 ' + suffix, baseUrl: FIXTURE_BASE, domains });
  const systemGuard = await createSystem({ name: 'A21 origin 守卫系统 ' + suffix, baseUrl: FIXTURE_BASE, domains });
  const systemSetupRegression = await createSystem({
    name: 'A21 setup 回归系统 ' + suffix,
    baseUrl: FIXTURE_BASE,
    domains,
  });
  ids.systemSetup = systemSetup.id;
  ids.systemUpload = systemUpload.id;
  ids.systemGate = systemGate.id;
  ids.systemGuard = systemGuard.id;
  ids.systemSetupRegression = systemSetupRegression.id;

  const recipe = await createCase({ name: 'A21 登录配方（sessionStorage-only）', steps: recipeSteps() });
  ids.recipe = recipe.id;
  // 与 sessionStorage 无关的 setup 配方：只打开登录壳页并断言标题，不写任何 storage。
  // 用途：证明「setup 策略本身」是否被 v5 采集段拖坏（P1 回归面）。
  const recipeWithoutSeed = await createCase({
    name: 'A21 登录配方（不写 sessionStorage）',
    steps: [
      { id: 'p1', action: 'goto', url: FIXTURE_BASE + '/session-login' },
      { id: 'p2', action: 'expectVisible', target: { by: 'testId', testId: 'session-login-title' } },
    ],
  });
  ids.recipeWithoutSeed = recipeWithoutSeed.id;
  ids.caseProtectedSetup = (
    await createCase({ name: 'A21 setup 受保护页', steps: protectedSteps(), systemId: systemSetup.id })
  ).id;
  ids.caseProtectedUpload = (
    await createCase({ name: 'A21 upload 受保护页', steps: protectedSteps(), systemId: systemUpload.id })
  ).id;
  ids.caseLoginUpload = (
    await createCase({ name: 'A21 upload 落回登录页', steps: loginShellSteps(), systemId: systemUpload.id })
  ).id;
  ids.caseProtectedGate = (
    await createCase({ name: 'A21 闸门受保护页', steps: protectedSteps(), systemId: systemGate.id })
  ).id;
  ids.caseLoginGate = (
    await createCase({ name: 'A21 闸门落回登录页', steps: loginShellSteps(), systemId: systemGate.id })
  ).id;
  ids.caseProtectedGuard = (
    await createCase({ name: 'A21 守卫受保护页', steps: protectedSteps(), systemId: systemGuard.id })
  ).id;
  ids.caseLoginGuard = (
    await createCase({ name: 'A21 守卫落回登录页', steps: loginShellSteps(), systemId: systemGuard.id })
  ).id;
  ids.casePublicSetupRegression = (
    await createCase({
      name: 'A21 setup 回归公开页',
      steps: [
        { id: 'q1', action: 'goto', url: FIXTURE_BASE + '/' },
        { id: 'q2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
      ],
      systemId: systemSetupRegression.id,
    })
  ).id;

  // E2/E3/E4 用 upload 通道造 sidecar（服务端强制 source='upload'）
  ids.profileUpload = (
    await uploadAuthProfile({
      name: 'A21 upload 档案 ' + suffix,
      storageState: storageStateOf('a21-upload-cookie'),
      sessionStorage: seedBodyOf(FIXTURE_BASE),
    })
  ).id;
  ids.profileGate = (
    await uploadAuthProfile({
      name: 'A21 异源档案 ' + suffix,
      storageState: storageStateOf('a21-gate-cookie'),
      // host 不在 system.domains(['127.0.0.1']) → 运行期闸门判定无交集
      sessionStorage: seedBodyOf('http://127.0.0.9:4174'),
    })
  ).id;
  ids.profileGuard = (
    await uploadAuthProfile({
      name: 'A21 同 host 异端口档案 ' + suffix,
      storageState: storageStateOf('a21-guard-cookie'),
      // 同 host 不同端口：domains 命中（闸门放行）但浏览器 origin 不同（init script 守卫必须拦住）
      sessionStorage: seedBodyOf('http://127.0.0.1:4175'),
    })
  ).id;
});

test('A21-1 setup 策略：只有 sessionStorage 的站点采集出 sidecar，业务 steps 注入后通过', async () => {
  test.setTimeout(300_000);
  await setSystemAuth(ids.systemSetup, {
    strategy: 'setup',
    loginCaseId: ids.recipe,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });

  const created = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedSetup } });
  const finished = await waitRun(created.id, { timeoutMs: 240_000 });
  expect(finished.status).toBe('passed');
  expect(finished.stats.unexpected).toBe(0);
  const items = await listRunItems(created.id);
  expect(items.items.map((item) => item.outcome)).toEqual(['expected']);

  // ① sidecar 由真实 setup 采集段产出（路径 = setup-<systemId>.json 去 .json + .session.json）
  const sidecar = sidecarPathFor(join(PROFILES_DIR, 'setup-' + ids.systemSetup + '.json'));
  expect(existsSync(sidecar), 'setup 采集段必须产出 sidecar：' + sidecar).toBe(true);
  const seed = readSeed(sidecar);
  expect(seed.format).toBe(SEED_FORMAT);
  expect(seed.source).toBe('setup');
  expect(Number.isFinite(Date.parse(seed.capturedAt))).toBe(true);
  const fixtureOrigin = seed.origins.find((entry) => entry.origin === FIXTURE_BASE);
  expect(fixtureOrigin, 'sidecar origins 必须包含 fixture origin').toBeDefined();
  expect(fixtureOrigin?.items).toContainEqual({ name: SESSION_TOKEN_NAME, value: SESSION_TOKEN });

  // ② 状态视图只回元数据；状态机仍按 storageState/setup 存档判定（run 成功 → ready）
  const status = (await getAuthStatus(ids.systemSetup)) as unknown as AuthStatusLite;
  expect(status.status).toBe('ready');
  expect(status.sessionStorage).toEqual({
    present: true,
    origins: [FIXTURE_BASE],
    capturedAt: seed.capturedAt,
  });
  expect(status.sessionStorageNotice).toBeNull();

  // ③ run 快照记录「确实把 sidecar 交给了引擎」
  const detail = await runDetailOf(created.id);
  expect(detail.auth?.strategy).toBe('setup');
  expect(detail.auth?.sessionStorageInjected).toBe(true);
  expect(detail.authCases?.[0]?.plan.sessionStorageInjected).toBe(true);

  // ④ 安全：生成 spec 只写 sidecar 路径，不写值；文本产物/API 响应/setup 日志都不含 seed 值
  const textArtifacts = await textArtifactsOf(created.id);
  const spec = textArtifacts.find((item) => item.artifact.kind === 'spec');
  expect(spec, '本次运行应索引到生成的 spec 产物').toBeDefined();
  expect(spec?.text).toContain('_pwAutoAuthSeedPath');
  expect(spec?.text).toContain('.session.json');
  expect(spec?.text).toContain('location.origin !== target');
  expect(spec?.text, '生成 spec 不得包含 seed 值').not.toContain(SESSION_TOKEN);
  for (const item of textArtifacts) {
    expect(item.text, 'artifact 不应含 seed 值：' + item.artifact.kind).not.toContain(SESSION_TOKEN);
  }
  const apiPaths = [
    '/api/v1/runs/' + encodeURIComponent(created.id),
    '/api/v1/runs/' + encodeURIComponent(created.id) + '/items?limit=100',
    '/api/v1/runs/' + encodeURIComponent(created.id) + '/artifacts?limit=100',
    '/api/v1/auth/status?systemId=' + encodeURIComponent(ids.systemSetup),
    '/api/v1/auth/profiles?limit=100',
    '/api/v1/systems?limit=100',
  ];
  for (const path of apiPaths) {
    const response = await http('GET', path);
    expect(response.status, 'GET ' + path).toBe(200);
    expect(response.text, 'API 响应不应含 seed 值：' + path).not.toContain(SESSION_TOKEN);
  }
  const setupLog = join(DATA_DIR, 'logs', 'auth-setup', ids.systemSetup + '.log');
  if (existsSync(setupLog)) {
    expect(readFileSync(setupLog, 'utf8'), 'setup 日志不应含 seed 值').not.toContain(SESSION_TOKEN);
  }

  // ⑤ 数据目录全量抽查：seed 值只允许存在于 sidecar（.session.json）——value 的唯一载体
  const hits = filesContaining(DATA_DIR, SESSION_TOKEN);
  const unexpectedTextHits = hits.filter(
    (file) => !file.endsWith('.session.json') && !/\.(zip|png|jpe?g|webm|mp4)$/i.test(file),
  );
  expect(
    unexpectedTextHits.map((file) => relative(DATA_DIR, file)),
    'seed 值不得出现在 sidecar 之外的文本类文件（数据库/报告/日志/spec）',
  ).toEqual([]);
  test.info().annotations.push({
    type: 'seed-value-hits',
    description: hits.map((file) => relative(DATA_DIR, file)).join(' | '),
  });
});

test('A21-2 upload 种子 + local-browser：注入后通过；删除 sidecar 后同一用例失败并落回登录页', async () => {
  const profile = await uploadAuthProfile({
    name: 'A21 反向对照档案',
    storageState: storageStateOf('a21-reverse-cookie'),
    sessionStorage: seedBodyOf(FIXTURE_BASE),
  });
  expect(profile.hasSessionStorage).toBe(true);
  expect(profile.sessionStorageOrigins).toEqual([FIXTURE_BASE]);
  ids.profileUpload = profile.id;

  await setSystemAuth(ids.systemUpload, {
    strategy: 'local-browser',
    profileId: profile.id,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: false,
    enabled: true,
  });

  const positive = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedUpload } });
  const positiveRun = await waitRun(positive.id, { timeoutMs: 180_000 });
  expect(positiveRun.status, '带 sidecar 时业务用例应通过').toBe('passed');
  const positiveDetail = await runDetailOf(positive.id);
  expect(positiveDetail.auth?.strategy).toBe('local-browser');
  expect(positiveDetail.auth?.sessionStorageInjected).toBe(true);

  // 安全抽查（在通过的注入路径上）：生成 spec 只写路径不写值；文本产物 / API 响应不含 seed 值
  const positiveArtifacts = await textArtifactsOf(positive.id);
  const positiveSpec = positiveArtifacts.find((item) => item.artifact.kind === 'spec');
  expect(positiveSpec, '通过的注入运行应索引到生成的 spec 产物').toBeDefined();
  expect(positiveSpec?.text).toContain('_pwAutoAuthSeedPath');
  expect(positiveSpec?.text).toContain('location.origin !== target');
  expect(positiveSpec?.text, '生成 spec 不得包含 seed 值').not.toContain(SESSION_TOKEN);
  for (const item of positiveArtifacts) {
    expect(item.text, 'artifact 不应含 seed 值：' + item.artifact.kind).not.toContain(SESSION_TOKEN);
  }
  for (const path of [
    '/api/v1/runs/' + encodeURIComponent(positive.id),
    '/api/v1/runs/' + encodeURIComponent(positive.id) + '/items?limit=100',
    '/api/v1/runs/' + encodeURIComponent(positive.id) + '/artifacts?limit=100',
    '/api/v1/auth/status?systemId=' + encodeURIComponent(ids.systemUpload),
    '/api/v1/auth/profiles?limit=100',
    '/api/v1/systems?limit=100',
  ]) {
    const response = await http('GET', path);
    expect(response.status, 'GET ' + path).toBe(200);
    expect(response.text, 'API 响应不应含 seed 值：' + path).not.toContain(SESSION_TOKEN);
  }
  // 上传响应本身也不得回显 value
  const uploadEcho = await http('POST', '/api/v1/auth/profiles', {
    body: {
      name: 'A21 upload 回显抽查',
      storageState: storageStateOf('a21-echo-cookie'),
      sessionStorage: seedBodyOf(FIXTURE_BASE),
    },
  });
  expect(uploadEcho.status).toBe(201);
  expect(uploadEcho.text, '上传响应不得回显 seed 值').not.toContain(SESSION_TOKEN);

  // 反向对照：删除 sidecar 后同一业务用例必须失败（否则说明“通过”是碰巧）
  const profileSidecar = sidecarPathFor(join(PROFILES_DIR, profile.id + '.json'));
  expect(existsSync(profileSidecar), 'upload 档案必须落 sidecar：' + profileSidecar).toBe(true);
  rmSync(profileSidecar, { force: true });

  const reverse = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedUpload } });
  const reverseRun = await waitRun(reverse.id, { timeoutMs: 180_000 });
  expect(reverseRun.status, '删除 sidecar 后业务用例必须失败（落回登录页）').toBe('failed');
  const reverseDetail = await runDetailOf(reverse.id);
  expect(reverseDetail.auth?.sessionStorageInjected).toBe(false);

  // “落回登录页”探针：无种子时 /session-protected 的页面脚本应重定向到 /session-login
  const loginProbe = await createRun({ target: { kind: 'case', caseId: ids.caseLoginUpload } });
  const loginProbeRun = await waitRun(loginProbe.id, { timeoutMs: 180_000 });
  expect(loginProbeRun.status, '无种子时应落回登录壳页').toBe('passed');
  const loginProbeDetail = await runDetailOf(loginProbe.id);
  expect(loginProbeDetail.auth?.sessionStorageInjected).toBe(false);
});

test('A21-3 运行期 origin 闸门：sidecar origins 与 system.domains 无交集 → 不注入 + 告警', async () => {
  await setSystemAuth(ids.systemGate, {
    strategy: 'local-browser',
    profileId: ids.profileGate,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: false,
    enabled: true,
  });

  const run = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedGate } });
  const finished = await waitRun(run.id, { timeoutMs: 180_000 });
  expect(finished.status, '侧路种子与系统域名无交集时不得注入，业务用例应失败').toBe('failed');
  const detail = await runDetailOf(run.id);
  expect(detail.auth?.sessionStorageInjected).toBe(false);
  expect(
    detail.diagnostics.warnings.some((line) => line.includes('AUTH_SESSION_ORIGIN_MISMATCH')),
    'run.diagnostics.warnings 必须留下 AUTH_SESSION_ORIGIN_MISMATCH 归因：' + detail.diagnostics.warnings.join(' / '),
  ).toBe(true);
  // 告警文本不得出现 token 值
  expect(detail.diagnostics.warnings.join('\n')).not.toContain(SESSION_TOKEN);

  const loginProbe = await createRun({ target: { kind: 'case', caseId: ids.caseLoginGate } });
  const loginProbeRun = await waitRun(loginProbe.id, { timeoutMs: 180_000 });
  expect(loginProbeRun.status, '闸门不注入时应落回登录壳页').toBe('passed');
});

test('A21-4 浏览器级 origin 守卫：闸门放行但 origin 不同（同 host 异端口）→ 不写入 token', async () => {
  await setSystemAuth(ids.systemGuard, {
    strategy: 'local-browser',
    profileId: ids.profileGuard,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: false,
    enabled: true,
  });

  // 先证明“闸门放行”：sidecar 确实交给了引擎（否则本用例只是在重复 A21-3）
  const loginProbe = await createRun({ target: { kind: 'case', caseId: ids.caseLoginGuard } });
  const loginProbeRun = await waitRun(loginProbe.id, { timeoutMs: 180_000 });
  const loginProbeDetail = await runDetailOf(loginProbe.id);
  expect(loginProbeDetail.auth?.sessionStorageInjected).toBe(true);
  expect(
    loginProbeDetail.diagnostics.warnings.some((line) => line.includes('AUTH_SESSION_ORIGIN_MISMATCH')),
    'domains 命中时闸门不应报 ORIGIN_MISMATCH',
  ).toBe(false);
  expect(
    loginProbeRun.status,
    'sidecar origin(http://127.0.0.1:4175) 与页面 origin(' + FIXTURE_BASE + ') 不同，init script 守卫必须阻止写入',
  ).toBe('passed');

  const protectedRun = await createRun({ target: { kind: 'case', caseId: ids.caseProtectedGuard } });
  const protectedFinished = await waitRun(protectedRun.id, { timeoutMs: 180_000 });
  expect(protectedFinished.status, '守卫生效时受保护页拿不到 token，必须失败').toBe('failed');
});

test('A21-5 回归面：与 sessionStorage 无关的 setup 策略也必须照常工作', async () => {
  test.setTimeout(300_000);
  await setSystemAuth(ids.systemSetupRegression, {
    strategy: 'setup',
    loginCaseId: ids.recipeWithoutSeed,
    localSource: 'cdp',
    allowLocalBrowser: false,
    autoRefresh: true,
    enabled: true,
  });
  const created = await createRun({ target: { kind: 'case', caseId: ids.casePublicSetupRegression } });
  const finished = await waitRun(created.id, { timeoutMs: 240_000 });
  const detail = await runDetailOf(created.id);
  expect(
    finished.status,
    'setup 策略（即使登录配方完全不碰 sessionStorage）必须照常通过；' +
      '当前失败会连 v4 既有 setup 用户一起打挂。run.error=' +
      JSON.stringify(detail.error) +
      ' warnings=' +
      detail.diagnostics.warnings.join(' / '),
  ).toBe('passed');
});
