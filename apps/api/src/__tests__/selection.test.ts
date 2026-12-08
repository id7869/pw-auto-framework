/**
 * 择跑编排（plan §4.5）端到端：lastFailed 子集 / grep（api 独占过滤）/ changed（框架级快照比较）。
 *
 * t27（t10 评审 S1+S2）后的口径：
 * - grep **只在 api 侧**过滤（用例名 + tags），逐调用不再把 grep 透传给引擎 —— 否则 tag-only 命中或
 *   带锚点的表达式会在官方 --grep（只匹配标题）下二次过滤成 0 项 ENGINE_ERROR；
 * - changed 改为**框架级快照语义**（用例快照指纹 vs 最近一次终态运行），不依赖 git / 官方 --only-changed
 *   （生成 spec 在 .gitignore 的 .data 下，官方会选 0 项）。
 *
 * 全程 fake 引擎 + 临时 dataDir：只验证「api 算了什么子集、给了什么、拦了什么」，不碰真浏览器/外网。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createFakeEngine } from './fake-engine.ts';
import { call, cleanupDir, dataOf, startApi, waitFor, type ApiResponse, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

type ErrorBody = { error: { code: string; message: string; details?: { path: string; message: string }[] } };
/** 建 run 的响应：成功有 data、失败有 error（测试里按场景取用，不做联合类型收窄） */
type RunBody = { data: Record<string, any>; error: ErrorBody['error'] };

async function seedRowsCase(name = '择跑用例', rows = 3): Promise<{ caseId: string; datasetId: string }> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name,
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  const caseId = dataOf(response).id;
  const dataset = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', `/api/v1/cases/${caseId}/datasets`, {
    name: '数据行',
    rows: Array.from({ length: rows }, (_, index) => ({ data: { name: `第${index}行` } })),
  });
  expect(dataset.status).toBe(201);
  // 数据集必须随 run 显式指定（api-contract：case 目标的数据集由 datasetId 绑定），
  // 否则快照里 rows 为空、lastFailed 的行级子集无从体现
  return { caseId, datasetId: dataOf(dataset).id };
}

async function createRun(body: unknown): Promise<ApiResponse<RunBody>> {
  return call<RunBody>(api!.baseUrl, 'POST', '/api/v1/runs', body);
}

async function waitTerminal(runId: string): Promise<Record<string, any>> {
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return response.body.data;
}

describe('择跑 lastFailed（plan §4.5：框架自持，不读官方 last-run 缓存）', () => {
  it('用「上次失败的用例/行」跑出子集，并在运行记录里标注 selection', async () => {
    const engine = createFakeEngine({ state: { outcome: 'unexpected' } });
    api = await startApi({ engine });
    const { caseId, datasetId } = await seedRowsCase();

    // 第一次：3 行里只有 row:0 失败（itemKeys 直接指定该次产出哪些项）
    engine.state.itemKeys = [`${caseId}#row:0`];
    const first = await createRun({ target: { kind: 'case', caseId }, datasetId });
    expect(first.status).toBe(202);
    const firstRun = await waitTerminal(first.body.data!.id as string);
    expect(firstRun.status).toBe('failed');
    expect(firstRun.stats.unexpected).toBe(1);

    // 第二次：lastFailed（引擎恢复正常，产出交由子集决定）
    engine.state.itemKeys = null;
    engine.state.outcome = 'expected';
    const second = await createRun({
      target: { kind: 'case', caseId },
      datasetId,
      options: { selection: { mode: 'lastFailed' } },
    });
    expect(second.status).toBe(202);
    const secondRun = await waitTerminal(second.body.data!.id as string);

    // 子集口径：只有 row:0 进入执行（row:1 / row:2 没跑）
    expect(engine.calls).toHaveLength(2);
    const rows = (engine.calls[1]!.caseSnapshot as unknown as { rows: { rowIndex: number }[] }).rows;
    expect(rows.map((row) => row.rowIndex)).toEqual([0]);
    expect(secondRun.status).toBe('passed');
    expect(secondRun.itemsCount).toBe(1);
    // 运行记录标注 selection —— 报告上能直接看出「这次只跑了失败项」
    expect(secondRun.options.selection).toEqual({ mode: 'lastFailed' });
    const warnings = (secondRun.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('本次择跑：lastFailed');
    expect(warnings).toContain(firstRun.id);
    expect(warnings).toContain('只跑了上次失败的子集');
  });

  it('没有任何历史运行 → 422（不许假装全量就是 lastFailed）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const { caseId, datasetId } = await seedRowsCase();

    const rejected = await createRun({ target: { kind: 'case', caseId }, datasetId, options: { selection: { mode: 'lastFailed' } } });
    expect(rejected.status).toBe(422);
    const body = rejected.body as ErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.message).toContain('还没有已结束');
    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toHaveLength(0);
  });

  it('上次全绿 → 422 明确「无可执行子集」，不偷偷跑全量', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const { caseId, datasetId } = await seedRowsCase();

    const first = await createRun({ target: { kind: 'case', caseId }, datasetId });
    const firstRun = await waitTerminal(first.body.data!.id as string);
    expect(firstRun.status).toBe('passed');

    const rejected = await createRun({
      target: { kind: 'case', caseId },
      datasetId,
      options: { selection: { mode: 'lastFailed' } },
    });
    expect(rejected.status).toBe(422);
    expect((rejected.body as ErrorBody).error.message).toContain('没有失败项');
    // 只有第一次真的跑了引擎
    expect(engine.calls).toHaveLength(1);
  });
});

describe('择跑 grep（api 独占过滤；逐调用不再透传）', () => {
  it('suite 只把命中的用例交给引擎，且引擎 options 里没有 selection/grep 键', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });

    const loginCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '登录流程',
      mode: 'steps',
      tags: ['@smoke'],
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' }],
    });
    const orderCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '下单流程',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/order' }],
    });
    const suite = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/suites', {
      name: '回归集',
      caseIds: [dataOf(loginCase).id, dataOf(orderCase).id],
    });
    expect(suite.status).toBe(201);

    const created = await createRun({
      target: { kind: 'suite', suiteId: dataOf(suite).id },
      options: { selection: { mode: 'grep', grep: '登录' } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);

    expect(run.status).toBe('passed');
    // 只有命中用例进了引擎（不匹配的用例不会各吃一次 no tests found）
    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]!.caseSnapshot.caseId).toBe(dataOf(loginCase).id);
    // S2：逐调用不再透传择跑参数（api 已经筛完，引擎再筛一次会二次过滤）
    const engineOptions = engine.calls[0]!.options as Record<string, unknown>;
    expect('selection' in engineOptions).toBe(false);
    expect('grep' in engineOptions).toBe(false);
    const warnings = (run.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('本次择跑：grep');
    expect(warnings).toContain('只跑了 grep 命中的子集');
    // 运行记录仍留档 selection（可追溯「这次是按什么筛的」）
    expect(run.options.selection).toEqual({ mode: 'grep', grep: '登录' });
  });

  it('tag-only 命中：表达式只匹配 tag、不匹配任何用例名，仍然正常执行（不再 0 项）', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const smokeCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '结算流程',
      mode: 'steps',
      tags: ['@smoke'],
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/settle' }],
    });
    const otherCase = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '对账流程',
      mode: 'steps',
      tags: ['@nightly'],
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/report' }],
    });
    const suite = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/suites', {
      name: 'tag 套件',
      caseIds: [dataOf(smokeCase).id, dataOf(otherCase).id],
    });

    const created = await createRun({
      target: { kind: 'suite', suiteId: dataOf(suite).id },
      options: { selection: { mode: 'grep', grep: '@smoke' } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);
    // 旧实现把 grep 也透传给官方 --grep（只匹配标题，标题里没有 @smoke）→ 0 项 ENGINE_ERROR
    expect(run.status).toBe('passed');
    expect(run.error).toBeNull();
    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]!.caseSnapshot.caseId).toBe(dataOf(smokeCase).id);
    expect((run.diagnostics.warnings as string[]).join('\n')).toContain('本次择跑：grep');
  });

  it('带锚点的表达式（^…$）：按用例名精确命中，不再 0 项', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const target = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '登录流程',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' }],
    });
    const other = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '下单流程',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/order' }],
    });
    const suite = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/suites', {
      name: '锚点套件',
      caseIds: [dataOf(target).id, dataOf(other).id],
    });

    const created = await createRun({
      target: { kind: 'suite', suiteId: dataOf(suite).id },
      options: { selection: { mode: 'grep', grep: '^登录流程$' } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);
    expect(run.status).toBe('passed');
    expect(engine.calls).toHaveLength(1);
    expect(engine.calls[0]!.caseSnapshot.caseId).toBe(dataOf(target).id);
  });

  it('一个都不匹配 → 422（不静默跑全量）', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const { caseId } = await seedRowsCase('登录流程');

    const rejected = await createRun({
      target: { kind: 'case', caseId },
      options: { selection: { mode: 'grep', grep: '压根不存在的标题' } },
    });
    expect(rejected.status).toBe(422);
    expect((rejected.body as ErrorBody).error.message).toContain('没有匹配到任何用例');
    expect(engine.calls).toHaveLength(0);
  });

  it('非法正则 → 422（早拦一次，不跑一趟再报错）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const { caseId } = await seedRowsCase('登录流程');
    const rejected = await createRun({
      target: { kind: 'case', caseId },
      options: { selection: { mode: 'grep', grep: '[' } },
    });
    expect(rejected.status).toBe(422);
    expect((rejected.body as ErrorBody).error.message).toContain('不是合法正则');
  });
});

describe('择跑 changed（框架级快照比较；不依赖 git / --only-changed）', () => {
  it('没有基准运行 → 422（说明需要一个比较基准）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const { caseId } = await seedRowsCase('从未跑过');
    const rejected = await createRun({ target: { kind: 'case', caseId }, options: { selection: { mode: 'changed' } } });
    expect(rejected.status).toBe(422);
    const body = rejected.body as ErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.message).toContain('比较基准');
    expect((await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs')).body.data.items).toHaveLength(0);
  });

  it('快照未变 → 422「没有可执行子集」（绝不 0 用例静默通过）', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const { caseId } = await seedRowsCase('未变用例');

    const first = await createRun({ target: { kind: 'case', caseId } });
    expect(first.status).toBe(202);
    const firstRun = await waitTerminal(first.body.data!.id as string);
    expect(firstRun.status).toBe('passed');
    const callsAfterBaseline = engine.calls.length;

    const rejected = await createRun({ target: { kind: 'case', caseId }, options: { selection: { mode: 'changed' } } });
    expect(rejected.status).toBe(422);
    const body = rejected.body as ErrorBody;
    expect(body.error.message).toContain('完全一致');
    expect(body.error.message).toContain('没有可执行子集');
    // 被拒 → 没有新 run、也没有再调引擎（不存在「0 用例静默通过」）
    expect(engine.calls.length).toBe(callsAfterBaseline);
    expect((await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs')).body.data.items).toHaveLength(1);
  });

  it('快照变化 → 只跑变化的那个用例，并在诊断里写明差异与基准', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const changed = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '会变的用例',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
    });
    const stable = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '不变的用例',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/other' }],
    });
    const suite = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/suites', {
      name: '快照套件',
      caseIds: [dataOf(changed).id, dataOf(stable).id],
    });

    const baseline = await createRun({ target: { kind: 'suite', suiteId: dataOf(suite).id } });
    const baselineRun = await waitTerminal(baseline.body.data!.id as string);
    expect(baselineRun.status).toBe('passed');
    const callsAfterBaseline = engine.calls.length;

    // 只改一个用例的步骤（If-Match 乐观锁），另一个不动
    const current = await call<{ data: { version: number } }>(api.baseUrl, 'GET', `/api/v1/cases/${dataOf(changed).id}`);
    const patched = await call(api.baseUrl, 'PATCH', `/api/v1/cases/${dataOf(changed).id}`, {
      steps: [
        { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' },
        { id: 'st_2', action: 'expectVisible', target: { by: 'text', text: '列表' } },
      ],
    }, { headers: { 'if-match': String(current.body.data.version) } });
    expect(patched.status).toBe(200);

    const created = await createRun({
      target: { kind: 'suite', suiteId: dataOf(suite).id },
      options: { selection: { mode: 'changed' } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);
    expect(run.status).toBe('passed');
    // 只有变化的用例进了引擎
    const calledCaseIds = engine.calls.slice(callsAfterBaseline).map((item) => (item.caseSnapshot as unknown as { caseId: string }).caseId);
    expect(calledCaseIds).toEqual([dataOf(changed).id]);
    const warnings = (run.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('本次择跑：changed');
    expect(warnings).toContain('基准运行');
    expect(warnings).toContain('与官方 --only-changed 的差异');
    expect(warnings).toContain('只跑了快照变化的子集');
    // 逐调用不传择跑参数
    expect('selection' in (engine.calls[engine.calls.length - 1]!.options as Record<string, unknown>)).toBe(false);
  });

  it('显式传 since → 422 说明框架级语义不使用 since（不静默忽略）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const { caseId } = await seedRowsCase('since 用例');
    const rejected = await createRun({
      target: { kind: 'case', caseId },
      options: { selection: { mode: 'changed', since: 'origin/main' } },
    });
    expect(rejected.status).toBe(422);
    const body = rejected.body as ErrorBody;
    expect(body.error.message).toContain('框架级快照语义');
    expect(body.error.message).toContain('since');
  });
});

describe('择跑缺省（mode=all）与 P0 行为逐字节一致', () => {
  it('不传 selection：不裁剪、不产择跑说明、不透传 selection 键', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const { caseId, datasetId } = await seedRowsCase();

    const created = await createRun({ target: { kind: 'case', caseId }, datasetId });
    const run = await waitTerminal(created.body.data!.id as string);

    expect(run.status).toBe('passed');
    expect(run.options.selection).toBeUndefined();
    const rows = (engine.calls[0]!.caseSnapshot as unknown as { rows: { rowIndex: number }[] }).rows;
    expect(rows.map((row) => row.rowIndex)).toEqual([0, 1, 2]);
    expect('selection' in (engine.calls[0]!.options as unknown as Record<string, unknown>)).toBe(false);
    expect((run.diagnostics.warnings as string[]).join('\n')).not.toContain('本次择跑');
  });
});
