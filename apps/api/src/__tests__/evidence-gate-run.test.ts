/**
 * P0-3 证据门端到端（HTTP）：enforce 422 / warn 放行留痕 / 可复现不足 / finalize 与结果矛盾。
 *
 * 为什么必须有 HTTP 层用例：门禁的产物是**响应码**与**可回读的结论**，
 * 只在纯函数层测「算出来有违规」证明不了「请求真的被拒、运行真的没被定性」。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import type { ContrastProbeExecutor } from '@pw-auto/automation';
import { createFakeEngine } from './fake-engine.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

const TIMEOUT_MESSAGE = 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")';

/** 错误信封 body（422 用例断言码名与违规规则名） */
interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const E1 = { kind: 'crossChannelContrast' as const, refs: ['matrix:1'], reproducibleRuns: 3 };
const E2 = { kind: 'productSideObservable' as const, refs: ['artifact:server-log'], reproducibleRuns: 3 };
const E3 = { kind: 'singleVariableControl' as const, refs: ['case:switch-data'], reproducibleRuns: 3 };

/** 产品缺陷申报（E1+E2 齐全，矩阵引用给了）—— 结构规则应判通过 */
const PRODUCT_DEFECT_CLAIM = {
  conclusion: 'productDefect' as const,
  evidence: [E1, E2],
  contrastMatrixRef: 'matrix:1',
};

async function createCase(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: '检索客户',
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function waitTerminal(client: TestApi, runId: string): Promise<Record<string, any>> {
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return response.body.data;
}

/** 先造一份通道矩阵（role 全败 / coord 全过 → verdict=channel），返回产出矩阵的 runId */
async function prepareMatrix(client: TestApi, caseId: string, expectedVerdict = 'channel'): Promise<string> {
  const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId },
  });
  const runId = dataOf(created).id;
  await waitTerminal(client, runId);
  const probed = await call<{ data: Record<string, any> }>(client.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
  expect(probed.status).toBe(202);
  expect(dataOf(probed).matrix.verdict).toBe(expectedVerdict);
  return runId;
}

/** 探针：role 全败 / coord 全过 → 矩阵 verdict=channel（存在可通过通道） */
const channelProbe: ContrastProbeExecutor = (spec) =>
  spec.channel === 'role' ? { ok: false, netRequests: 0 } : { ok: true, netRequests: 1 };

/** 探针：所有通道全败 → 矩阵 verdict=noContrast，且没有任何通道 pass>0（产品缺陷要求的形态） */
const allFailedProbe: ContrastProbeExecutor = () => ({ ok: false, netRequests: 0 });

/** 建立一份「有矩阵」的用例环境：假引擎全失败 + 可注入的假探针 */
async function startApiWithMatrix(
  probe: ContrastProbeExecutor = channelProbe,
): Promise<{ api: TestApi; caseId: string }> {
  api = await startApi({
    engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } }),
    contrastProbe: probe,
  });
  const client = api;
  const caseId = await createCase(client);
  return { api: client, caseId };
}

/** 跑一次失败用例到终态（供 M1 的「之后又跑过新 run」场景用） */
async function runToTerminal(client: TestApi, caseId: string): Promise<string> {
  const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId },
  });
  expect(created.status).toBe(202);
  const runId = dataOf(created).id;
  await waitTerminal(client, runId);
  return runId;
}

describe('证据门（HTTP）', () => {
  it('productDefect 缺 E2 → 422 EVIDENCE_GATE_UNMET，且根本不建 run', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(api);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { evidenceGate: { ...PRODUCT_DEFECT_CLAIM, evidence: [E1], mode: 'enforce' } },
    });
    expect(response.status).toBe(422);
    expect(errorCodeOf(response)).toBe('EVIDENCE_GATE_UNMET');
    expect((response.body.error.details ?? []).map((item) => item.path)).toContain(
      'PRODUCT_DEFECT_REQUIRES_E1_E2',
    );

    // 不消耗排队名额、不留「假运行」
    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toEqual([]);
  });

  it('可复现只有 2 次 → 同样 422（任意结论都要求 ≥3 次）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(api);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: {
        evidenceGate: {
          ...PRODUCT_DEFECT_CLAIM,
          evidence: [{ ...E1, reproducibleRuns: 2 }, E2],
        },
      },
    });
    expect(response.status).toBe(422);
    expect(errorCodeOf(response)).toBe('EVIDENCE_GATE_UNMET');
    expect((response.body.error.details ?? []).map((item) => item.path)).toContain(
      'REPRODUCIBLE_RUNS_BELOW_MIN',
    );
  });

  it("evidenceGate='warn'：请求通过，违规明细可在 run.evidenceGate 回读", async () => {
    api = await startApi({ engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } }) });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: {
        evidenceGate: { ...PRODUCT_DEFECT_CLAIM, evidence: [E1], mode: 'warn' },
      },
    });
    expect(created.status).toBe(202);
    const runId = dataOf(created).id;

    const run = await waitTerminal(api, runId);
    // warn 不改判运行结果：业务失败仍然是 failed
    expect(run.status).toBe('failed');
    expect(run.evidenceGate).toBeDefined();
    expect(run.evidenceGate.mode).toBe('warn');
    expect(run.evidenceGate.conclusion).toBe('productDefect');
    expect(run.evidenceGate.verdict).toBe('fail');
    expect(run.evidenceGate.violations.map((item: { rule: string }) => item.rule)).toContain(
      'PRODUCT_DEFECT_REQUIRES_E1_E2',
    );
    // 落库载体在 diagnostics 里，但对外只以 run.evidenceGate 一处出现
    expect(run.diagnostics.evidenceGate).toBeUndefined();
    expect(run.diagnostics.warnings.join('\n')).toContain('证据门(warn) 未通过');
  });

  it('productDefect + 全通道失败矩阵 + E2 → 门禁通过，运行保持 failed（B1 正确方向）', async () => {
    const env = await startApiWithMatrix(allFailedProbe);
    const client = env.api;
    const matrixRunId = await prepareMatrix(client, env.caseId, 'noContrast');

    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: env.caseId },
      options: { evidenceGate: { ...PRODUCT_DEFECT_CLAIM, contrastMatrixRef: `matrix:${matrixRunId}` } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(client, dataOf(created).id);

    expect(run.status).toBe('failed');
    expect(run.evidenceGate.verdict).toBe('pass');
    expect(run.evidenceGate.violations).toEqual([]);
  });

  it('运行全绿却声明产品缺陷 → finalize 判违规：运行置 error(EVIDENCE_GATE_UNMET)，结论不成立', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { evidenceGate: PRODUCT_DEFECT_CLAIM },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(api, dataOf(created).id);

    expect(run.status).toBe('error');
    expect(run.error.code).toBe('EVIDENCE_GATE_UNMET');
    expect(run.evidenceGate.verdict).toBe('fail');
    expect(run.evidenceGate.violations.map((item: { rule: string }) => item.rule)).toContain(
      'CONCLUSION_CONTRADICTS_RUN_OUTCOME',
    );
    expect(run.diagnostics.warnings.join('\n')).toContain('证据门未通过');
  });

  it('testData(E3) 完全不给通道矩阵也过（B1：E3 不再被强制要求矩阵）', async () => {
    api = await startApi({
      engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } }),
    });
    const client = api;
    const caseId = await createCase(client);

    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { evidenceGate: { conclusion: 'testData', evidence: [E3] } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(client, dataOf(created).id);
    expect(run.status).toBe('failed');
    expect(run.evidenceGate.verdict).toBe('pass');
    expect(run.evidenceGate.violations).toEqual([]);
  });

  it('F3：假 ref（指向不存在的 run）→ EVIDENCE_MATRIX_REF_UNRESOLVED', async () => {
    const env = await startApiWithMatrix();
    const client = env.api;
    await prepareMatrix(client, env.caseId);

    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: env.caseId },
      options: {
        evidenceGate: { ...PRODUCT_DEFECT_CLAIM, contrastMatrixRef: 'matrix:run_does_not_exist', mode: 'warn' },
      },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(client, dataOf(created).id);
    expect(run.evidenceGate.verdict).toBe('fail');
    const rules = (run.evidenceGate.violations as { rule: string }[]).map((item) => item.rule);
    expect(rules).toContain('EVIDENCE_MATRIX_REF_UNRESOLVED');
  });

  it('F3：用例完全没有矩阵却声明 E1 → EVIDENCE_MATRIX_REF_UNRESOLVED，提示先跑 probe', async () => {
    api = await startApi({ engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } }) });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { evidenceGate: { ...PRODUCT_DEFECT_CLAIM, mode: 'warn' } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(api, dataOf(created).id);
    const violation = (run.evidenceGate.violations as { rule: string; message: string }[]).find(
      (item) => item.rule === 'EVIDENCE_MATRIX_REF_UNRESOLVED',
    );
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('probe');
  });

  it('productDefect + 存在可通过通道（verdict=channel）→ EVIDENCE_MATRIX_HAS_PASSING_CHANNEL（B1）', async () => {
    // 假探针：role 全败 / coord 全过 → 问题在通道，不是产品缺陷
    const env = await startApiWithMatrix(channelProbe);
    const client = env.api;
    const matrixRunId = await prepareMatrix(client, env.caseId);
    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: env.caseId },
      options: {
        evidenceGate: { ...PRODUCT_DEFECT_CLAIM, contrastMatrixRef: `matrix:${matrixRunId}`, mode: 'warn' },
      },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(client, dataOf(created).id);
    const rules = (run.evidenceGate.violations as { rule: string }[]).map((item) => item.rule);
    expect(rules).toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
    expect(rules).not.toContain('EVIDENCE_MATRIX_NO_PASSING_CHANNEL');
  });

  it('automationChannel + verdict=channel → 门禁通过（通道问题的正确方向）', async () => {
    const env = await startApiWithMatrix(channelProbe);
    const client = env.api;
    const matrixRunId = await prepareMatrix(client, env.caseId);

    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: env.caseId },
      options: {
        evidenceGate: {
          conclusion: 'automationChannel',
          evidence: [E1],
          contrastMatrixRef: `matrix:${matrixRunId}`,
        },
      },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(client, dataOf(created).id);
    expect(run.status).toBe('failed');
    expect(run.evidenceGate.verdict).toBe('pass');
    expect(run.evidenceGate.violations).toEqual([]);
  });

  it('automationChannel + 全通道失败 → EVIDENCE_MATRIX_NO_PASSING_CHANNEL', async () => {
    const env = await startApiWithMatrix(allFailedProbe);
    const client = env.api;
    const matrixRunId = await prepareMatrix(client, env.caseId, 'noContrast');

    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: env.caseId },
      options: {
        evidenceGate: {
          conclusion: 'automationChannel',
          evidence: [E1],
          contrastMatrixRef: `matrix:${matrixRunId}`,
          mode: 'warn',
        },
      },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(client, dataOf(created).id);
    const rules = (run.evidenceGate.violations as { rule: string }[]).map((item) => item.rule);
    expect(rules).toContain('EVIDENCE_MATRIX_NO_PASSING_CHANNEL');
  });

  it('M1：较早 run 产出的矩阵，ref 仍精确命中（之后又跑过新的 run）', async () => {
    // 引擎状态可变：矩阵 run 失败 → 中间那次让它通过（不算同层连续失败，避开升级门禁）→ 申报 run 再失败
    const engine = createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } });
    api = await startApi({ engine, contrastProbe: channelProbe });
    const client = api;
    const caseId = await createCase(client);
    const matrixRunId = await prepareMatrix(client, caseId);
    // 之后再跑一次（更新、但没有矩阵的 run）：旧实现「最近 N 个 run 里第一份矩阵」口径容易错位
    engine.state.outcome = 'expected';
    await runToTerminal(client, caseId);
    engine.state.outcome = 'unexpected';

    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: {
        evidenceGate: {
          conclusion: 'automationChannel',
          evidence: [E1],
          contrastMatrixRef: `matrix:${matrixRunId}`,
        },
      },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(client, dataOf(created).id);
    expect(run.evidenceGate.verdict).toBe('pass');
    expect(run.evidenceGate.violations).toEqual([]);
  });
});
