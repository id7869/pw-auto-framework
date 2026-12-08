/**
 * flaky 台账与预算（plan §4.8）端到端。
 *
 * 源口径：run_items.outcome='flaky'（= 官方 JSON 报告里 status=flaky 的测试）。
 * fake 引擎直接产出该 outcome，因此这里验证的是「聚合口径 / 排序 / 门禁」，
 * 不重复验证官方 reporter 怎么判 flaky。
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

interface RunBody {
  data: Record<string, any>;
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

async function createCase(name: string, rows = 0): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name,
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  const caseId = dataOf(response).id;
  if (rows > 0) {
    const dataset = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', `/api/v1/cases/${caseId}/datasets`, {
      name: '行',
      rows: Array.from({ length: rows }, (_, index) => ({ data: { name: '第' + index + '行' } })),
    });
    expect(dataset.status).toBe(201);
  }
  return caseId;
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

async function runAndWait(body: unknown): Promise<Record<string, any>> {
  const created = await createRun(body);
  expect(created.status).toBe(202);
  return waitTerminal(created.body.data.id as string);
}

describe('flaky 台账（plan §4.8）', () => {
  it('用例榜：按 flaky 率排序（并列时 flaky 项多者在前），分子分母都按该用例自己的项算', async () => {
    const engine = createFakeEngine({
      state: { outcome: 'flaky', failMessage: '偶发 500' },
      failSteps: [{ title: '打开列表' }, { title: '点击保存' }],
    });
    api = await startApi({ engine });

    // 甲：2 行数据集（每 run 2 项）；乙：无数据集（每 run 1 项）→ 同一 run 内两者率都 100%，但 flaky 项数不同
    const caseA = await createCase('甲用例', 2);
    const caseB = await createCase('乙用例');
    const suite = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/suites', {
      name: 'flaky 套件',
      caseIds: [caseA, caseB],
    });
    expect(suite.status).toBe(201);

    // failOnFlaky 缺省 false：flaky 不改判定（P0 语义），台账照样记账
    const run = await runAndWait({ target: { kind: 'suite', suiteId: dataOf(suite).id } });
    expect(run.status).toBe('passed');

    const summary = await call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${run.id}/flaky-summary`);
    expect(summary.status).toBe(200);
    const body = summary.body.data;
    expect(body.window).toBe(10);
    expect(body.runsConsidered).toBe(1);
    expect(body.items).toBe(3); // 2 + 1
    expect(body.flakyItems).toBe(3);
    expect(body.flakyRate).toBe(1);
    expect(body.cases).toHaveLength(2);
    // 排序：率并列（都是 1）→ flaky 项多者在前 → 甲（2 项）
    expect(body.cases[0].caseId).toBe(caseA);
    expect(body.cases[0].flakyItems).toBe(2);
    expect(body.cases[0].items).toBe(2);
    expect(body.cases[1].caseId).toBe(caseB);
    expect(body.cases[1].flakyItems).toBe(1);
    expect(body.cases[1].items).toBe(1);
    // 关联错误指纹（attempts[].errorHash）
    expect(body.cases[0].errorHashes.length).toBeGreaterThan(0);
    // 步骤榜：失败尝试里的 test.step 标题被聚合出来
    expect(body.steps.map((step: any) => step.stepTitle)).toContain('打开列表');
    expect(body.steps.map((step: any) => step.stepTitle)).toContain('点击保存');
    // 本次明细
    expect(body.runFlakyItems).toHaveLength(3);
    expect(body.runFlakyItems[0].stepTitles).toContain('打开列表');
  });

  it('用例 flaky 历史：近 N 次 run 逐条一行 + 汇总率', async () => {
    const engine = createFakeEngine({ state: { outcome: 'expected' } });
    api = await startApi({ engine });
    const caseId = await createCase('历史用例');

    const first = await runAndWait({ target: { kind: 'case', caseId } });
    expect(first.status).toBe('passed');
    engine.state.outcome = 'flaky';
    const second = await runAndWait({ target: { kind: 'case', caseId } });
    expect(second.status).toBe('passed'); // failOnFlaky 缺省 false：flaky 不算失败

    const history = await call<{ data: Record<string, any> }>(
      api.baseUrl,
      'GET',
      `/api/v1/cases/${caseId}/flaky-history?window=10`,
    );
    expect(history.status).toBe(200);
    const body = history.body.data;
    expect(body.totals.runs).toBe(2);
    expect(body.totals.items).toBe(2);
    expect(body.totals.flakyItems).toBe(1);
    expect(body.totals.flakyRate).toBe(0.5);
    expect(body.entries).toHaveLength(2);
    // 倒序：最近一次在前
    expect(body.entries[0].runId).toBe(second.id);
    expect(body.entries[0].flakyItems).toBe(1);
    expect(body.entries[1].runId).toBe(first.id);
    expect(body.entries[1].flakyItems).toBe(0);
    expect(body.totals.firstFlakyAt).toBeTruthy();
    expect(body.totals.lastFlakyAt).toBeTruthy();
  });

  it('未知 run / 未知 case → 404（不返回空台账）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const missingRun = await call<{ error: { code: string } }>(api.baseUrl, 'GET', '/api/v1/runs/run_missing/flaky-summary');
    expect(missingRun.status).toBe(404);
    const missingCase = await call<{ error: { code: string } }>(api.baseUrl, 'GET', '/api/v1/cases/case_missing/flaky-history');
    expect(missingCase.status).toBe(404);
  });
});

describe('flaky 预算门禁（plan §4.8）', () => {
  it('F1：forbidRepeat 判 failed 后，summary 的预算结论与门禁同源（violated=true 且原因一致）', async () => {
    const engine = createFakeEngine({ state: { outcome: 'flaky' } });
    api = await startApi({ engine });
    const caseId = await createCase('台账同源');

    // 第一次 flaky（不设预算）→ passed
    const first = await runAndWait({ target: { kind: 'case', caseId } });
    expect(first.status).toBe('passed');
    // 第二次仍 flaky + forbidRepeat → 门禁判 failed
    const second = await runAndWait({
      target: { kind: 'case', caseId },
      options: { flakyBudget: { forbidRepeat: true } },
    });
    expect(second.status).toBe('failed');
    expect(second.error.code).toBe('FLAKY_BUDGET_EXCEEDED');

    // 详情页读的 summary 必须与门禁同源：violated=true、原因与 run.error 一致
    const summary = await call<{ data: Record<string, any> }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${second.id}/flaky-summary`,
    );
    expect(summary.status).toBe(200);
    const budget = summary.body.data.budget as Record<string, any>;
    expect(budget.violated).toBe(true);
    expect(budget.reasons.join('；')).toBe((second.error.message as string).replace('flaky 预算超限：', ''));
    expect(budget.reasons.join('；')).toContain('连续两次 flaky');
    expect(budget.repeats).toEqual([caseId]);
    expect(budget.forbidRepeat).toBe(true);
  });

  it('F2：分片批里同一用例连续两批 flaky 也能触发 forbidRepeat（不再被兄弟分片稀释）', async () => {
    const engine = createFakeEngine({ state: { outcome: 'flaky' } });
    api = await startApi({ engine });
    const caseA = await createCase('分片连续 flaky A');
    const caseB = await createCase('分片连续 flaky B');
    const suite = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/suites', {
      name: '分片批',
      caseIds: [caseA, caseB],
    });
    const suiteId = (suite.body as { data: { id: string } }).data.id;

    // 第一批：1/2（含 A）与 2/2（含 B）都 flaky，但不设预算 → 都 passed
    const b1s1 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
    const b1s2 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });
    expect(b1s1.status).toBe('passed');
    expect(b1s2.status).toBe('passed');

    // 第二批 1/2：A 再次 flaky + forbidRepeat → 必须判 failed（旧实现会看到兄弟分片 B 而漏判）
    const b2s1 = await runAndWait({
      target: { kind: 'suite', suiteId },
      options: { shard: { current: 1, total: 2 }, flakyBudget: { forbidRepeat: true } },
    });
    expect(b2s1.status).toBe('failed');
    expect(b2s1.error.code).toBe('FLAKY_BUDGET_EXCEEDED');
    expect(b2s1.error.message).toContain('连续两次 flaky');
    expect(b2s1.error.message).toContain(caseA);
    expect((b2s1.error.detail as Record<string, any>).repeats).toEqual([caseA]);
  });

  it('不设 flakyBudget：flaky 只留痕不判失败（与 P0 一致）', async () => {
    const engine = createFakeEngine({ state: { outcome: 'flaky' } });
    api = await startApi({ engine });
    const caseId = await createCase('预算对照');
    const run = await runAndWait({ target: { kind: 'case', caseId } });
    expect(run.status).toBe('passed');
    expect(run.stats.flaky).toBe(1);
    expect(run.error).toBeNull();
  });

  it('maxRate 超限：run 判 failed，错误码与原因都可读', async () => {
    const engine = createFakeEngine({ state: { outcome: 'flaky' } });
    api = await startApi({ engine });
    const caseId = await createCase('预算超限');
    const run = await runAndWait({ target: { kind: 'case', caseId }, options: { flakyBudget: { maxRate: 0.5 } } });

    expect(run.status).toBe('failed');
    expect(run.error.code).toBe('FLAKY_BUDGET_EXCEEDED');
    expect(run.error.message).toContain('flaky 预算超限');
    expect(run.error.message).toContain('100.00%');
    expect(run.error.message).toContain('50.00%');
    expect(run.error.detail).toMatchObject({ maxRate: 0.5, flakyItems: 1, items: 1 });
    expect((run.diagnostics.warnings as string[]).join('\n')).toContain('flaky 预算超限');
  });

  it('maxRate 在预算内：不阻断，但留一条「检查通过」的诊断', async () => {
    const engine = createFakeEngine({ state: { outcome: 'flaky' } });
    api = await startApi({ engine });
    const caseId = await createCase('预算内');
    const run = await runAndWait({ target: { kind: 'case', caseId }, options: { flakyBudget: { maxRate: 1 } } });
    expect(run.status).toBe('passed');
    expect((run.diagnostics.warnings as string[]).join('\n')).toContain('flaky 预算检查通过');
  });

  it('forbidRepeat：同一用例连续两次 flaky → 第二次判 failed 且点名用例', async () => {
    const engine = createFakeEngine({ state: { outcome: 'flaky' } });
    api = await startApi({ engine });
    const caseId = await createCase('连续 flaky');

    const first = await runAndWait({ target: { kind: 'case', caseId } });
    expect(first.status).toBe('passed');
    const second = await runAndWait({
      target: { kind: 'case', caseId },
      options: { flakyBudget: { forbidRepeat: true } },
    });
    expect(second.status).toBe('failed');
    expect(second.error.code).toBe('FLAKY_BUDGET_EXCEEDED');
    expect(second.error.message).toContain('连续两次 flaky');
    expect(second.error.message).toContain(caseId);
    expect(second.error.detail.repeats).toEqual([caseId]);
  });

  it('forbidRepeat：只 flaky 过一次（无上一次可比）→ 不判失败', async () => {
    const engine = createFakeEngine({ state: { outcome: 'flaky' } });
    api = await startApi({ engine });
    const caseId = await createCase('首次 flaky');
    const run = await runAndWait({ target: { kind: 'case', caseId }, options: { flakyBudget: { forbidRepeat: true } } });
    expect(run.status).toBe('passed');
  });
});
