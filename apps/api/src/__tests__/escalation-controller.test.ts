/**
 * C1 升级控制器（t30 / plan §5 C1）。
 *
 * 三条硬约束都写成断言：
 * 1) 矩阵不可用是一等公民：decision 必须点名 contrastMatrix，且不得据缺矩阵推断通道问题；
 * 2) 预算不可被请求放宽（本模块的预算只来自调用方按 t22 口径取的历史值，这里验它是入参而非请求）；
 * 3) 不得绕过证据门：product 维度只停并说明缺 E1/E2，不产出 productDefect。
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  AUTO_CLOSE_RATE_SEMANTICS,
  AUTO_CLOSE_RATE_SQL,
  autoCloseRate,
  decideEscalationRound,
  runEscalationRound,
  type DecideEscalationInput,
  type EscalationRoundDeps,
} from '../services/escalation.ts';
import { ESCALATION_CHANNELS } from '@pw-auto/contracts';
import { DatabaseSync } from 'node:sqlite';
import type { Run } from '@pw-auto/contracts';
import { migrate } from '../db/database.ts';
import * as runRepo from '../repositories/runs.ts';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const BUDGET = { maxRounds: 4, maxAttemptsPerRound: 3 };

function decideInput(overrides: Partial<DecideEscalationInput> = {}): DecideEscalationInput {
  return {
    attribution: { dimension: 'channel', signals: ['NO_SIDE_EFFECT_INPUT'], evidenceRefs: ['失败前相关网络请求 0 条'] },
    currentChannel: 'role',
    attemptsAtChannel: 2,
    trail: ['role'],
    budget: BUDGET,
    matrixAvailable: false,
    report: [{ channel: 'role', attempts: 3, failed: 2 }],
    ...overrides,
  };
}

describe('纯判定：选下一通道 / 冻结 / 停止', () => {
  it('归因=channel → 升级到下一档 dispatch；缺矩阵被点名但不影响判定', () => {
    const decision = decideEscalationRound(decideInput());
    expect(decision.phase).toBe('planned');
    expect(decision.nextChannel).toBe('dispatch');
    expect(decision.round).toBe(2);
    expect(decision.signals).toEqual(['NO_SIDE_EFFECT_INPUT']);
    // 矩阵不可用必须是一等公民：每次 decision 都要点名
    expect(decision.missingEvidence.join()).toContain('contrastMatrix');
  });

  it('同一断言不重复走同一通道：走过的档会被跳过', () => {
    const decision = decideEscalationRound(decideInput({ currentChannel: 'dispatch', trail: ['role', 'dispatch'] }));
    expect(decision.nextChannel).toBe('coord');
    expect(decision.round).toBe(3);
  });

  it('阶梯末端（networkWait）→ 冻结，出通道诊断报告 + nextAction', () => {
    const decision = decideEscalationRound(
      decideInput({
        currentChannel: 'networkWait',
        trail: ['role', 'dispatch', 'coord', 'networkWait'],
        report: [
          { channel: 'role', attempts: 3, failed: 2 },
          { channel: 'networkWait', attempts: 2, failed: 2 },
        ],
      }),
    );
    expect(decision.phase).toBe('frozen');
    expect(decision.stopReason).toBe('budget_exhausted');
    expect(decision.nextChannel).toBeNull();
    expect(decision.report.map((entry) => entry.channel)).toEqual(['role', 'networkWait']);
    expect(decision.nextAction).toContain('证据门');
  });

  it('归因=product → 停止（不产出 productDefect），并说明缺 E1+E2 与可复现 ≥3', () => {
    const decision = decideEscalationRound(
      decideInput({ attribution: { dimension: 'product', signals: [], evidenceRefs: [], note: '证据不足：缺 E2' } }),
    );
    expect(decision.phase).toBe('stopped');
    expect(decision.stopReason).toBe('product_requires_evidence_gate');
    expect(decision.reason).toContain('不下产品结论');
    expect(decision.missingEvidence).toEqual(
      expect.arrayContaining(['E1 crossChannelContrast', 'E2 productSideObservable', 'reproducibleRuns ≥ 3']),
    );
    expect(decision.nextChannel).toBeNull();
  });

  it('归因未知（无信号）+ 矩阵不可用 → 停止并说明缺什么（不得据以升级）', () => {
    const decision = decideEscalationRound(
      decideInput({ attribution: { dimension: 'unknown', signals: [], evidenceRefs: [], note: '证据不足：缺通道矩阵' } }),
    );
    expect(decision.phase).toBe('stopped');
    expect(decision.stopReason).toBe('no_attribution');
    expect(decision.nextChannel).toBeNull();
    expect(decision.missingEvidence.join()).toContain('contrastMatrix');
    expect(decision.reason).toContain('C1 不据此升级通道');
  });

  it('超预算：下一档轮次 > maxRounds → 冻结', () => {
    const decision = decideEscalationRound(
      decideInput({ currentChannel: 'coord', trail: ['role', 'dispatch', 'coord'], budget: { maxRounds: 3, maxAttemptsPerRound: 3 } }),
    );
    expect(decision.phase).toBe('frozen');
    expect(decision.reason).toContain('超出预算');
  });
});

describe('编排：runEscalationRound（注入 deps，不跑真 run）', () => {
  function deps(overrides: Partial<EscalationRoundDeps> = {}): { deps: EscalationRoundDeps; calls: string[] } {
    const calls: string[] = [];
    const base: EscalationRoundDeps = {
      recordEscalation: (runId, channel) => {
        calls.push(`record:${runId}:${channel}`);
        return { channel, round: 2 };
      },
      rerun: (caseId, channel) => {
        calls.push(`rerun:${caseId}:${channel}`);
        return 'run_next';
      },
      stateOf: () => ({ channel: 'role', attemptsAtChannel: 2, trail: ['role'], budget: BUDGET, report: [{ channel: 'role', attempts: 3, failed: 2 }] }),
      matrixAvailableOf: () => false,
      attributionOf: () => ({ dimension: 'channel', signals: ['NO_SIDE_EFFECT_INPUT'], evidenceRefs: ['x'] }),
      ...overrides,
    };
    return { deps: base, calls };
  }

  it('planned → 先登记升级、再按新通道重跑，返回 nextRunId', async () => {
    const { deps: fake, calls } = deps();
    // t36：编排入口改为 async（矩阵缺失时要先自己触发 probe 取证）
    const result = await runEscalationRound(fake, { runId: 'run_1', caseId: 'case_1' });
    expect(result.status).toBe('escalated');
    expect(result.nextRunId).toBe('run_next');
    expect(calls).toEqual(['record:run_1:dispatch', 'rerun:case_1:dispatch']);
  });

  it('frozen → 不登记、不重跑，返回 status=frozen（route 转 409）', async () => {
    const { deps: fake, calls } = deps({
      stateOf: () => ({
        channel: 'networkWait',
        attemptsAtChannel: 2,
        trail: ['role', 'dispatch', 'coord', 'networkWait'],
        budget: BUDGET,
        report: [{ channel: 'networkWait', attempts: 2, failed: 2 }],
      }),
    });
    const result = await runEscalationRound(fake, { runId: 'run_1', caseId: 'case_1' });
    expect(result.status).toBe('frozen');
    expect(result.nextRunId).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe('F2：一次调用自动跑完多轮（R0→R3）', () => {
  /** 会随 record 逐步推进 trail 的假状态；outcomes 控制每轮新 run 的结果 */
  function loopDeps(outcomes: Array<'passed' | 'failed'>): {
    deps: EscalationRoundDeps;
    calls: string[];
    rounds: { recorded: string[]; created: string[] };
  } {
    const calls: string[] = [];
    const recordedChannels: string[] = [];
    let trail: string[] = ['role'];
    let current = 'role';
    let index = 0;
    const deps: EscalationRoundDeps = {
      recordEscalation: (runId, channel) => {
        calls.push(`record:${runId}:${channel}`);
        recordedChannels.push(channel);
        trail = [...trail, channel];
        current = channel;
        return { channel, round: recordedChannels.length };
      },
      rerun: (caseId, channel) => {
        calls.push(`rerun:${caseId}:${channel}`);
        return `run_${recordedChannels.length}`;
      },
      stateOf: () => ({
        channel: current as never,
        attemptsAtChannel: 1,
        trail: trail as never,
        budget: BUDGET,
        report: [],
      }),
      matrixAvailableOf: () => true,
      attributionOf: () => ({ dimension: 'channel', signals: ['NO_SIDE_EFFECT_INPUT'], evidenceRefs: ['x'] }),
      waitForTerminal: async () => outcomes[Math.min(index++, outcomes.length - 1)] ?? 'failed',
    };
    return { deps, calls, rounds: { recorded: recordedChannels, created: [] } };
  }

  it('R0 失败 → 自动升 R1 后通过：status=passed，只跑 1 轮', async () => {
    const { deps: fake, calls } = loopDeps(['passed']);
    const result = await runEscalationRound(fake, { runId: 'run_0', caseId: 'case_1' });
    expect(result.status).toBe('passed');
    expect(result.rounds).toHaveLength(1);
    expect(result.rounds[0]?.channel).toBe('dispatch');
    expect(result.nextRunId).toBe('run_1');
    expect(calls).toEqual(['record:run_0:dispatch', 'rerun:case_1:dispatch']);
  });

  it('每轮都失败 → 自动跑满阶梯后冻结（R0→R1→R2→R3），不无限重跑', async () => {
    const { deps: fake, calls } = loopDeps(['failed']);
    const result = await runEscalationRound(fake, { runId: 'run_0', caseId: 'case_1' });
    expect(result.status).toBe('frozen');
    expect(result.rounds.map((entry) => entry.channel)).toEqual(['dispatch', 'coord', 'networkWait']);
    expect(result.decision.stopReason).toBe('budget_exhausted');
    // 3 轮登记 + 3 次重跑，一次调用内完成
    expect(calls.filter((call) => call.startsWith('record:'))).toHaveLength(3);
    expect(calls.filter((call) => call.startsWith('rerun:'))).toHaveLength(3);
  });

  it('probe 触发后重算归因再判定：probe 前 unknown → probe 后 channel 并升级', async () => {
    let probed = false;
    let attribution: import('@pw-auto/contracts').RunAttribution | null = null;
    const records: string[] = [];
    const deps: EscalationRoundDeps = {
      recordEscalation: (_runId, channel) => {
        records.push(channel);
        return { channel, round: 1 };
      },
      rerun: () => 'run_next',
      stateOf: () => ({ channel: 'role', attemptsAtChannel: 2, trail: ['role'], budget: BUDGET, report: [] }),
      matrixAvailableOf: () => probed,
      attributionOf: () => attribution,
      // 模拟真 probe：跑完后矩阵可用、归因被重算成 channel
      probeMatrixOf: async () => {
        probed = true;
        attribution = { dimension: 'channel', signals: ['LOCATOR_CHANNEL_MISMATCH'], evidenceRefs: ['矩阵 role 0/3 vs coord 3/3'] } as import('@pw-auto/contracts').RunAttribution;
        return true;
      },
      waitForTerminal: async () => 'passed',
    };
    const result = await runEscalationRound(deps, { runId: 'run_0', caseId: 'case_1' });
    expect(probed).toBe(true);
    expect(result.status).toBe('passed');
    expect(result.decision.dimension).toBe('channel');
    expect(result.decision.signals).toContain('LOCATOR_CHANNEL_MISMATCH');
    expect(records).toEqual(['dispatch']);
  });

  it('product 维度在循环里仍 stopped（不产出产品结论）', async () => {
    const deps: EscalationRoundDeps = {
      recordEscalation: () => {
        throw new Error('不该登记升级');
      },
      rerun: () => {
        throw new Error('不该重跑');
      },
      stateOf: () => ({ channel: 'role', attemptsAtChannel: 2, trail: ['role'], budget: BUDGET, report: [] }),
      matrixAvailableOf: () => true,
      attributionOf: () => ({ dimension: 'product', signals: [], evidenceRefs: [], note: '证据不足' }),
      waitForTerminal: async () => 'failed',
    };
    const result = await runEscalationRound(deps, { runId: 'run_0', caseId: 'case_1' });
    expect(result.status).toBe('stopped');
    expect(result.decision.stopReason).toBe('product_requires_evidence_gate');
    expect(result.rounds).toEqual([]);
  });
});

describe('自动闭环率（count 口径）', () => {
  it('closedCases/failedCases → 0..1；分母为 0 返回 null（不编 0%）', () => {
    expect(autoCloseRate({ closedCases: 3, failedCases: 4 })).toBe(0.75);
    expect(autoCloseRate({ closedCases: 0, failedCases: 0 })).toBeNull();
    // 口径是「按用例链路」，不再是「按 run」：SQL 里必须按 case_id 聚合
    expect(AUTO_CLOSE_RATE_SQL).toContain('failed_cases');
    expect(AUTO_CLOSE_RATE_SQL).toContain('closed_cases');
    expect(AUTO_CLOSE_RATE_SQL).toContain('case_id');
    expect(AUTO_CLOSE_RATE_SEMANTICS.unit).toBe('case');
  });
});

describe('F5：自动闭环率按用例链路统计（旧口径结构性恒 0）', () => {
  const dbs: DatabaseSync[] = [];
  afterEach(() => {
    for (const db of dbs.splice(0)) {
      try {
        db.close();
      } catch {
        // 已关闭时忽略
      }
    }
  });

  function openDb(): DatabaseSync {
    const db = new DatabaseSync(':memory:');
    dbs.push(db);
    migrate(db);
    return db;
  }

  /** 造一条最小可用的 run 记录（只填统计相关字段；矩阵/预检等都不涉及） */
  function makeRun(id: string, caseId: string, status: 'passed' | 'failed', requestedAt: string): Run {
    return {
      id,
      kind: 'case',
      caseId,
      suiteId: null,
      datasetId: null,
      options: { retries: 0, workers: 1, timeoutMs: 60000, trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off', headed: false, browser: 'chromium', failOnFlaky: false, allowStaleNl: false },
      status,
      queuePosition: null,
      requestedAt,
      startedAt: requestedAt,
      finishedAt: requestedAt,
      cancelRequestedAt: null,
      exitCode: status === 'passed' ? 0 : 1,
      stats: { expected: status === 'passed' ? 1 : 0, unexpected: status === 'passed' ? 0 : 1, flaky: 0, skipped: 0, durationMs: 10 },
      itemsCount: 1,
      artifactsCount: 0,
      environment: { node: 'v22.0.0', playwright: '1.65.0', browser: 'chromium', os: 'linux', timezone: 'UTC' },
      error: null,
      diagnostics: { playwrightCliPath: '', command: [], specPath: null, reportPath: null, workspaceDir: '/tmp/ws', warnings: [] },
      idempotencyKey: null,
    };
  }

  function insertRunRow(db: DatabaseSync, run: Run, withEscalation = false): void {
    runRepo.insertRun(db, {
      run,
      snapshot: { kind: 'case', case: null, suite: null },
      workspaceDir: '/tmp/ws',
      idempotencyKey: null,
    });
    if (withEscalation) {
      runRepo.setRunEscalations(db, run.id, [
        { channel: 'dispatch', round: 2, result: 'failed', runId: run.id, recordedAt: run.requestedAt },
      ]);
    }
  }

  function countsOf(db: DatabaseSync): { closedCases: number; failedCases: number } {
    const row = db.prepare(AUTO_CLOSE_RATE_SQL).get() as { closedCases: number; failedCases: number };
    return { closedCases: Number(row.closedCases), failedCases: Number(row.failedCases) };
  }

  it('失败 → 升级 → 重跑通过：闭环率 > 0（旧口径在同一份数据上是 0）', () => {
    const db = openDb();
    insertRunRow(db, makeRun('run_fail', 'case_closed', 'failed', '2026-01-01T00:00:00.000Z'), true);
    insertRunRow(db, makeRun('run_pass', 'case_closed', 'passed', '2026-01-01T00:05:00.000Z'));

    const counts = countsOf(db);
    expect(counts).toEqual({ closedCases: 1, failedCases: 1 });
    expect(autoCloseRate(counts)).toBe(1);

    // 旧口径（同一个 run 既 passed 又 escalations 非空）在这份数据上必然 0 行 —— 这就是它恒 0 的原因
    const legacy = db
      .prepare(
        "SELECT COUNT(*) AS n FROM runs WHERE kind = 'case' AND status = 'passed' AND escalations_json IS NOT NULL AND escalations_json != '[]'",
      )
      .get() as { n: number };
    expect(Number(legacy.n)).toBe(0);
  });

  it('未升级直接重跑通过 → 只进分母，不计入分子（口径不虚高）', () => {
    const db = openDb();
    insertRunRow(db, makeRun('lucky_fail', 'case_lucky', 'failed', '2026-01-01T00:00:00.000Z'));
    insertRunRow(db, makeRun('lucky_pass', 'case_lucky', 'passed', '2026-01-01T00:05:00.000Z'));
    insertRunRow(db, makeRun('closed_fail', 'case_closed', 'failed', '2026-01-01T00:00:00.000Z'), true);
    insertRunRow(db, makeRun('closed_pass', 'case_closed', 'passed', '2026-01-01T00:05:00.000Z'));

    const counts = countsOf(db);
    expect(counts.failedCases).toBe(2);
    expect(counts.closedCases).toBe(1); // 只有真的升级过的那条链路算闭环
    expect(autoCloseRate(counts)).toBe(0.5);
  });

  it('升级了但一直没跑通 → 进分母不进分子（不美化）', () => {
    const db = openDb();
    insertRunRow(db, makeRun('fail_a', 'case_dead', 'failed', '2026-01-01T00:00:00.000Z'), true);
    insertRunRow(db, makeRun('fail_b', 'case_dead', 'failed', '2026-01-01T00:05:00.000Z'), true);

    const counts = countsOf(db);
    expect(counts).toEqual({ closedCases: 0, failedCases: 1 });
    expect(autoCloseRate(counts)).toBe(0);
  });
});

describe('HTTP：POST /api/v1/runs/{runId}/escalate', () => {
  let api: TestApi | null = null;
  afterEach(async () => {
    if (api) {
      await api.close();
      cleanupDir(api.dataDir);
      api = null;
    }
  });

  it('真实失败 run（无矩阵、归因 unknown）→ 202 stopped，缺 evidence 里点名 contrastMatrix，且不建新 run', async () => {
    api = await startApi({ engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")' } }) });
    const caseResponse = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: 'C1 用例',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
    });
    const caseId = dataOf(caseResponse).id;
    const client = api;
    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    const runId = dataOf(created).id;
    await waitFor(
      () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
      (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
      8000,
    );

    const before = await call<{ data: { items: unknown[] } }>(client.baseUrl, 'GET', '/api/v1/runs');
    const response = await call<{ data: { status: string; decision: Record<string, any> } }>(
      client.baseUrl,
      'POST',
      `/api/v1/runs/${runId}/escalate`,
    );
    expect(response.status).toBe(202);
    expect(dataOf(response).status).toBe('stopped');
    const decision = dataOf(response).decision;
    expect(decision.dimension).toBe('unknown');
    expect(decision.stopReason).toBe('no_attribution');
    expect(decision.missingEvidence.join()).toContain('contrastMatrix');
    // 停止分支不重跑：runs 条数不变
    const after = await call<{ data: { items: unknown[] } }>(client.baseUrl, 'GET', '/api/v1/runs');
    expect(after.body.data.items.length).toBe(before.body.data.items.length);
  });

  it('一次 POST escalate 自动跑完阶梯：矩阵取证 → 每轮重跑 → 阶梯耗尽 409 CHANNEL_EXHAUSTED', async () => {
    // 假执行器：role 全败、coord 全通 → probe 后归因是 channel，C1 才愿意升级
    const probe = (spec: { channel: string }) =>
      spec.channel === 'role' ? { ok: false, netRequests: 0 } : { ok: true, netRequests: 1 };
    api = await startApi({
      engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")' } }),
      contrastProbe: probe,
    });
    const client = api;
    const caseResponse = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
      name: 'C1 多轮',
      mode: 'steps',
      steps: [
        { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' },
        { id: 'st_2', action: 'click', target: { by: 'role', role: 'button', name: '检索' } },
      ],
    });
    const caseId = dataOf(caseResponse).id;
    const first = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    const runId = dataOf(first).id;
    await waitFor(
      () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
      (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
      8000,
    );

    // 一次调用：probe 取证 → dispatch → coord → networkWait → 阶梯耗尽
    const response = await call<ErrorBody>(client.baseUrl, 'POST', `/api/v1/runs/${runId}/escalate`, {});
    expect(response.status).toBe(409);
    expect(errorCodeOf(response)).toBe('CHANNEL_EXHAUSTED');
    const paths = (response.body.error.details ?? []).map((item: { path: string }) => item.path);
    expect(paths).toContain('budget');
    expect(paths.some((item: string) => item.startsWith('channel:'))).toBe(true);

    // 4 个 run：原始 + 3 轮重跑（R1 dispatch / R2 coord / R3 networkWait）
    const runs = await call<{ data: { items: unknown[] } }>(client.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items.length).toBe(4);
  }, 60_000);
});
