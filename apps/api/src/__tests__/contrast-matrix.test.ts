/**
 * P1-2 通道矩阵端点与常驻策略（plan §5 N2 / §6.5）。
 *
 * 探针执行器全程注入假实现（不启动浏览器）；矩阵的聚合与判定已在 automation 包里单测过，
 * 这里只验「触发 → 落库 → 回读 → 幂等 → 空态 → 常驻」这条链路。
 */

import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { ContrastProbeExecutor } from '@pw-auto/automation';
import type { Run } from '@pw-auto/contracts';
import { migrate } from '../db/database.ts';
import * as runRepo from '../repositories/runs.ts';
import { createPlaywrightContrastProbe } from '../services/contrast-probe-playwright.ts';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

/** 假探针：role 全失败（0 个请求）、coord 全通过（每次 1 个请求）——案例 C 的对照形态 */
function fakeProbe(): { executor: ContrastProbeExecutor; calls: () => number } {
  let calls = 0;
  const executor: ContrastProbeExecutor = (spec) => {
    calls += 1;
    if (spec.channel === 'role') return { ok: false, netRequests: 0, note: '未触发检索' };
    return { ok: true, netRequests: 1 };
  };
  return { executor, calls: () => calls };
}

/** 带 target 的用例：真实执行器需要「可静态求值的 goto + 带 target 的交互步骤」才能构造探针计划 */
async function createCaseWithTarget(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: '通道矩阵用例（带目标）',
    mode: 'steps',
    steps: [
      { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' },
      { id: 'st_2', action: 'fill', target: { by: 'testId', testId: 'q' }, value: '发票' },
    ],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function createCase(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: '通道矩阵用例',
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function runCase(client: TestApi, caseId: string): Promise<string> {
  const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId },
  });
  const runId = dataOf(created).id;
  await waitFor(
    () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return runId;
}

describe('通道矩阵端点（POST /probe + GET /contrast-matrix）', () => {
  it('触发 → 202 落库 → 回读矩阵（verdict=channel）+ Run 上也能读到', async () => {
    const probe = fakeProbe();
    api = await startApi({ engine: createFakeEngine(), contrastProbe: probe.executor });
    const caseId = await createCase(api);
    const runId = await runCase(api, caseId);

    // t58：探针请求必须覆盖定位通道（role/dispatch/coord）—— 这里直接用缺省四通道
    const probed = await call<{ data: { runId: string; status: string; matrix: Record<string, any> } }>(
      api.baseUrl,
      'POST',
      `/api/v1/runs/${runId}/probe`,
      { repeat: 3 },
    );
    expect(probed.status).toBe(202);
    const matrix = dataOf(probed).matrix;
    expect(matrix.verdict).toBe('channel');
    expect(matrix.repeat).toBe(3);
    expect(matrix.tags).toEqual(['probe', 'contrast-matrix']);
    const cellOf = (channel: string) => matrix.cells.find((cell: { channel: string }) => cell.channel === channel);
    expect(cellOf('role')).toMatchObject({ channel: 'role', pass: 0, fail: 3, netRequests: 0 });
    expect(cellOf('coord')).toMatchObject({ channel: 'coord', pass: 3, fail: 0, netRequests: 3 });

    const read = await call<{ data: { available: boolean; matrix: Record<string, any>; reason: string | null } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/contrast-matrix`,
    );
    expect(read.status).toBe(200);
    expect(read.body.data.available).toBe(true);
    expect(read.body.data.matrix.verdict).toBe('channel');

    // Run 上也能回读（同一份落库数据）
    const run = await call<{ data: Record<string, any> }>(api.baseUrl, 'GET', `/api/v1/runs/${runId}`);
    expect(run.body.data.contrastMatrix.verdict).toBe('channel');
  });

  it('幂等：重复触发不重跑、不改结论', async () => {
    const probe = fakeProbe();
    api = await startApi({ engine: createFakeEngine(), contrastProbe: probe.executor });
    const caseId = await createCase(api);
    const runId = await runCase(api, caseId);

    const first = await call<{ data: { matrix: Record<string, any> } }>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
    const callsAfterFirst = probe.calls();
    const second = await call<{ data: { matrix: Record<string, any> } }>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});

    expect(second.status).toBe(202);
    expect(probe.calls()).toBe(callsAfterFirst); // 没有重新执行
    expect(dataOf(second).matrix.generatedAt).toBe(dataOf(first).matrix.generatedAt);
  });

  it('t58：cells=[] → 422 VALIDATION_FAILED，且不落库（matrix / control_profile 都保持空）', async () => {
    const probe = fakeProbe();
    api = await startApi({ engine: createFakeEngine(), contrastProbe: probe.executor });
    const caseId = await createCase(api);
    const runId = await runCase(api, caseId);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, { cells: [] });
    expect(response.status).toBe(422);
    expect(errorCodeOf(response)).toBe('VALIDATION_FAILED');
    expect((response.body.error.details ?? []).map((item) => item.message).join()).toContain('空数组');

    // 非法请求不落库：矩阵仍空、执行器没被调用
    expect(probe.calls()).toBe(0);
    const matrix = await call<{ data: { available: boolean } }>(api.baseUrl, 'GET', `/api/v1/runs/${runId}/contrast-matrix`);
    expect(dataOf(matrix).available).toBe(false);
    const profile = await call<{ data: { available: boolean } }>(api.baseUrl, 'GET', `/api/v1/runs/${runId}/control-profile`);
    expect(dataOf(profile).available).toBe(false);

    // 失败后仍可用合法请求补跑（说明 422 没有把 run 弄脏）
    const ok = await call<{ data: { matrix: Record<string, any> } }>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
    expect(ok.status).toBe(202);
    expect(dataOf(ok).matrix.cells.length).toBeGreaterThan(0);
  });

  it('t58：缺定位通道（只有 role + networkWait）→ 422，明细点名缺 dispatch/coord', async () => {
    api = await startApi({ engine: createFakeEngine(), contrastProbe: fakeProbe().executor });
    const caseId = await createCase(api);
    const runId = await runCase(api, caseId);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {
      repeat: 3,
      cells: [
        { channel: 'role', input: 'fill' },
        { channel: 'networkWait', input: 'fill' },
      ],
    });
    expect(response.status).toBe(422);
    expect(errorCodeOf(response)).toBe('VALIDATION_FAILED');
    const detail = (response.body.error.details ?? []).map((item) => item.message).join();
    expect(detail).toContain('dispatch');
    expect(detail).toContain('coord');
  });

  it('t58：repeat=1 → 422（每格跑不满 3 次，矩阵不能当 E1）', async () => {
    api = await startApi({ engine: createFakeEngine(), contrastProbe: fakeProbe().executor });
    const caseId = await createCase(api);
    const runId = await runCase(api, caseId);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, { repeat: 1 });
    expect(response.status).toBe(422);
    expect(errorCodeOf(response)).toBe('VALIDATION_FAILED');
    expect((response.body.error.details ?? []).map((item) => item.message).join()).toContain('repeat=1');

    const matrix = await call<{ data: { available: boolean } }>(api.baseUrl, 'GET', `/api/v1/runs/${runId}/contrast-matrix`);
    expect(dataOf(matrix).available).toBe(false);
  });

  it('无矩阵 → 明确空态（200 + available=false + 中文原因）', async () => {
    api = await startApi({ engine: createFakeEngine(), contrastProbe: fakeProbe().executor });
    const caseId = await createCase(api);
    const runId = await runCase(api, caseId);

    const read = await call<{ data: { available: boolean; matrix: unknown; reason: string } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/contrast-matrix`,
    );
    expect(read.status).toBe(200);
    expect(read.body.data.available).toBe(false);
    expect(read.body.data.matrix).toBeNull();
    expect(read.body.data.reason).toContain('还没有通道矩阵');
  });

  it('执行器未接入（PW_CONTRAST_PROBE=off）→ 501 NOT_IMPLEMENTED（不假装跑过，也不落矩阵）', async () => {
    // t36：缺省语义已改为「接入真实 Playwright 执行器」，501 只出现在显式关闭时。
    // 本用例按新语义调整（未删除）：关掉执行器 → 仍必须 501，且绝不能留下半成品矩阵。
    const previous = process.env.PW_CONTRAST_PROBE;
    process.env.PW_CONTRAST_PROBE = 'off';
    try {
      api = await startApi({ engine: createFakeEngine() });
      const caseId = await createCase(api);
      const runId = await runCase(api, caseId);

      const response = await call<ErrorBody>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
      expect(response.status).toBe(501);
      expect(errorCodeOf(response)).toBe('NOT_IMPLEMENTED');
      expect(response.body.error.message).toContain('执行器未接入');

      const matrix = await call<{ data: { available: boolean } }>(
        api.baseUrl,
        'GET',
        `/api/v1/runs/${runId}/contrast-matrix`,
      );
      expect(dataOf(matrix).available).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.PW_CONTRAST_PROBE;
      else process.env.PW_CONTRAST_PROBE = previous;
    }
  });

  it('执行器接入了但浏览器不可用 → 501 且不落半成品矩阵（绝不伪造）', async () => {
    api = await startApi({
      engine: createFakeEngine(),
      contrastProbe: createPlaywrightContrastProbe({
        launch: async () => {
          throw new Error('没有可用的 chromium（测试注入）');
        },
      }),
    });
    const caseId = await createCaseWithTarget(api);
    const runId = await runCase(api, caseId);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
    expect(response.status).toBe(501);
    expect(errorCodeOf(response)).toBe('NOT_IMPLEMENTED');
    expect(response.body.error.message).toContain('通道探针不可用');

    const matrix = await call<{ data: { available: boolean; reason: string } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/contrast-matrix`,
    );
    expect(dataOf(matrix).available).toBe(false);
    expect(String(dataOf(matrix).reason)).toContain('通道矩阵');
  });
});

describe('常驻：带通道矩阵的运行不被保留策略清理', () => {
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

  function makeRun(id: string, requestedAt: string, matrix?: boolean): Run {
    return {
      id,
      kind: 'case',
      caseId: 'case_retention',
      suiteId: null,
      datasetId: null,
      options: { retries: 0, workers: 1, timeoutMs: 60000, trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off', headed: false, browser: 'chromium', failOnFlaky: false, allowStaleNl: false },
      status: 'failed',
      queuePosition: null,
      requestedAt,
      startedAt: requestedAt,
      finishedAt: requestedAt,
      cancelRequestedAt: null,
      exitCode: 1,
      stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0, durationMs: 10 },
      itemsCount: 1,
      artifactsCount: 0,
      environment: { node: 'v22.0.0', playwright: '1.65.0', browser: 'chromium', os: 'linux', timezone: 'UTC' },
      error: null,
      diagnostics: { playwrightCliPath: '', command: [], specPath: null, reportPath: null, workspaceDir: '/tmp/ws', warnings: [] },
      idempotencyKey: null,
      ...(matrix === true
        ? {
            contrastMatrix: {
              runId: id,
              caseId: 'case_retention',
              generatedAt: '2026-01-01T00:00:00.000Z',
              repeat: 3,
              cells: [
                { channel: 'role' as const, input: 'fill' as const, pass: 0, fail: 3, netRequests: 0 },
                { channel: 'coord' as const, input: 'type' as const, pass: 3, fail: 0, netRequests: 3 },
              ],
              verdict: 'channel' as const,
              reasons: ['结论：通道问题（对照成立）'],
              tags: ['probe', 'contrast-matrix'],
            },
          }
        : {}),
    };
  }

  it('listRunIdsForRetention 跳过带矩阵的运行（迁移 v14 只追加列）', () => {
    const db = new DatabaseSync(':memory:');
    dbs.push(db);
    migrate(db);
    const columns = (db.prepare("PRAGMA table_info('runs')").all() as unknown as { name: string }[]).map((row) => row.name);
    expect(columns).toContain('contrast_matrix_json');

    const insert = (run: Run) =>
      runRepo.insertRun(db, { run, snapshot: { kind: 'case', case: null, suite: null }, workspaceDir: '/tmp/ws', idempotencyKey: null });
    insert(makeRun('run_old_matrix', '2026-01-01T00:00:00.000Z', true));
    insert(makeRun('run_old_plain', '2026-01-01T00:01:00.000Z'));
    insert(makeRun('run_new_plain', '2026-01-01T00:02:00.000Z'));

    // keep=1：最新的一条保留，其余进清理候选；带矩阵的虽然最旧，也必须被跳过
    const stale = runRepo.listRunIdsForRetention(db, 1);
    expect(stale).not.toContain('run_old_matrix');
    expect(stale).toContain('run_old_plain');
    // 落库回读：矩阵仍在
    expect(runRepo.getRunById(db, 'run_old_matrix')?.contrastMatrix?.verdict).toBe('channel');
    // 普通运行的字段不被凭空发射
    expect(runRepo.getRunById(db, 'run_old_plain')?.contrastMatrix).toBeUndefined();
  });
});
