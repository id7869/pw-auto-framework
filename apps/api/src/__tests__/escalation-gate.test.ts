/**
 * P0-4 升级门禁测试（plan §5 C1 / §7）：
 *   同层连续失败 ≤2 次放行；第 3 次 409 HEAL_ESCALATION_REQUIRED（details 给下一档通道）；
 *   阶梯末端仍连续失败 → 409 CHANNEL_EXHAUSTED + 通道诊断报告；放行的升级记录可在 run.escalations 回读。
 *
 * 计数口径的回归证据也在这里：连续失败次数来自框架自持的 run_item 结果（不读官方 last-run 缓存）——
 * 用例里就是「真的跑两次失败」，不是往库里塞一个计数。
 */

import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run, RunEscalation } from '@pw-auto/contracts';
import { migrate } from '../db/database.ts';
import { MIGRATIONS } from '../db/migrations.ts';
import { all, withTransaction } from '../db/sql.ts';
import * as runRepo from '../repositories/runs.ts';
import { evaluateEscalationGate } from '../services/regression.ts';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

const TIMEOUT_MESSAGE = 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

// ── 纯规则 ────────────────────────────────────────────────────────────────

describe('升级门禁纯规则', () => {
  const facts = (history: { channel: 'role' | 'dispatch' | 'coord' | 'networkWait'; failed: boolean }[], channel: any) => ({
    channel,
    history,
  });

  it('同层失败 0/1 次 → 放行（还剩次数）', () => {
    const first = evaluateEscalationGate(facts([{ channel: 'role', failed: true }], 'role'));
    expect(first.upgradeRequired).toBe(false);
    expect(first.exhausted).toBe(false);
    expect(first.attemptsAtChannel).toBe(1);
    expect(first.nextChannel).toBe('dispatch');
    expect(first.remainingAttempts).toBe(2);

    const none = evaluateEscalationGate(facts([{ channel: 'role', failed: false }], 'role'));
    expect(none.attemptsAtChannel).toBe(0);
    expect(none.upgradeRequired).toBe(false);
  });

  it('同层连续失败 2 次 → 必须升级（第 3 次被拒）', () => {
    const gate = evaluateEscalationGate(
      facts(
        [
          { channel: 'role', failed: true },
          { channel: 'role', failed: true },
        ],
        'role',
      ),
    );
    expect(gate.attemptsAtChannel).toBe(2);
    expect(gate.upgradeRequired).toBe(true);
    expect(gate.exhausted).toBe(false);
    expect(gate.nextChannel).toBe('dispatch');
    expect(gate.remainingAttempts).toBe(1);
  });

  it('阶梯末端（networkWait）连续失败 2 次 → 预算冻结（exhausted）', () => {
    const gate = evaluateEscalationGate(
      facts(
        [
          { channel: 'networkWait', failed: true },
          { channel: 'networkWait', failed: true },
        ],
        'networkWait',
      ),
    );
    expect(gate.upgradeRequired).toBe(true);
    expect(gate.exhausted).toBe(true);
    expect(gate.nextChannel).toBeNull();
  });

  it('断链：中间有一次通过、或换过通道，都不算「同层连续失败」', () => {
    const passed = evaluateEscalationGate(
      facts(
        [
          { channel: 'role', failed: true },
          { channel: 'role', failed: false },
          { channel: 'role', failed: true },
        ],
        'role',
      ),
    );
    expect(passed.attemptsAtChannel).toBe(1);

    const switched = evaluateEscalationGate(
      facts(
        [
          { channel: 'role', failed: true },
          { channel: 'dispatch', failed: true },
        ],
        'role',
      ),
    );
    expect(switched.attemptsAtChannel).toBe(1);
  });

  it('预算可配：maxAttemptsPerRound=2 时第一次失败后就要求升级', () => {
    const gate = evaluateEscalationGate(facts([{ channel: 'role', failed: true }], 'role'), {
      maxAttemptsPerRound: 2,
    });
    expect(gate.upgradeRequired).toBe(true);
    expect(gate.maxAttemptsPerRound).toBe(2);
  });
});

// ── 迁移与持久化 ──────────────────────────────────────────────────────────

const dbs: DatabaseSync[] = [];

function openDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  dbs.push(db);
  return db;
}

afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      // 已关闭时忽略
    }
  }
});

function applyThrough(db: DatabaseSync, maxVersion: number): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const migration of MIGRATIONS) {
    if (migration.version > maxVersion) continue;
    withTransaction(db, () => {
      for (const statement of migration.statements) db.exec(statement);
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        migration.version,
        new Date().toISOString(),
      );
    });
  }
}

function columnNames(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info('${table}')`).all() as unknown as { name: string }[]).map((row) => row.name);
}

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run_0000000000000013',
    kind: 'case',
    caseId: 'case_escalation_1',
    suiteId: null,
    datasetId: null,
    options: { retries: 0, workers: 1, timeoutMs: 60000, trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off', headed: false, browser: 'chromium', failOnFlaky: false, allowStaleNl: false },
    status: 'failed',
    queuePosition: null,
    requestedAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    finishedAt: '2026-01-01T00:00:02.000Z',
    cancelRequestedAt: null,
    exitCode: 1,
    stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0, durationMs: 100 },
    itemsCount: 1,
    artifactsCount: 0,
    environment: { node: 'v22.0.0', playwright: '1.65.0', browser: 'chromium', os: 'linux', timezone: 'UTC' },
    error: null,
    diagnostics: { playwrightCliPath: '', command: [], specPath: null, reportPath: null, workspaceDir: '/tmp/ws', warnings: [] },
    idempotencyKey: null,
    ...overrides,
  };
}

describe('迁移 v13：升级轨迹列只追加', () => {
  it('空库迁移后 runs 有 escalations_json；重复迁移幂等', () => {
    const db = openDb();
    migrate(db);
    expect(columnNames(db, 'runs')).toContain('escalations_json');
    migrate(db);
    expect(columnNames(db, 'runs')).toContain('escalations_json');
  });

  it('v12 老库升级：既有行 NULL → 回读没有 escalations 字段，不报错', () => {
    const db = openDb();
    applyThrough(db, 12);
    expect(columnNames(db, 'runs')).not.toContain('escalations_json');
    db.prepare(
      `INSERT INTO runs(id, kind, case_id, suite_id, dataset_id, options_json, case_snapshot_json, status, queue_position,
         requested_at, started_at, finished_at, cancel_requested_at, exit_code, stats_json, environment_json, error_json,
         diagnostics_json, idempotency_key, workspace_dir)
       VALUES ('run_legacy_escalation', 'case', 'case_legacy', NULL, NULL, '{}', '{}', 'failed', NULL,
         '2026-01-01T00:00:00.000Z', NULL, '2026-01-01T00:00:02.000Z', NULL, 1, '{}', '{}', NULL, '{}', NULL, '/tmp/ws')`,
    ).run();

    migrate(db);
    expect(all<{ n: string | null }>(db, "SELECT escalations_json AS n FROM runs WHERE id = 'run_legacy_escalation'")[0]?.n).toBeNull();
    expect(runRepo.getRunById(db, 'run_legacy_escalation')?.escalations).toBeUndefined();
  });

  it('写入升级轨迹后可从回读接口原样取回（channel/round/result）', () => {
    const db = openDb();
    migrate(db);
    const run = makeRun();
    runRepo.insertRun(db, {
      run,
      snapshot: { kind: 'case', case: null, suite: null },
      workspaceDir: '/tmp/ws',
      idempotencyKey: null,
    });
    const escalation: RunEscalation = {
      channel: 'dispatch',
      round: 2,
      result: 'failed',
      runId: run.id,
      recordedAt: '2026-01-01T00:00:03.000Z',
    };
    runRepo.setRunEscalations(db, run.id, [escalation]);
    const read = runRepo.getRunById(db, run.id);
    expect(read?.escalations).toEqual([escalation]);
  });
});

// ── HTTP 门禁 ────────────────────────────────────────────────────────────

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

async function createCase(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: '检索客户',
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function runFailing(client: TestApi, caseId: string): Promise<string> {
  const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId },
  });
  const runId = dataOf(created).id;
  const terminal = await waitFor(
    () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  expect(terminal.body.data.status).toBe('failed');
  return runId;
}

describe('升级门禁（HTTP）', () => {
  it('首次失败 → 放行 201，升级记录可在 run.escalations 回读', async () => {
    api = await startApi({ engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } }) });
    const caseId = await createCase(api);
    const runId = await runFailing(api, caseId);

    const response = await call<{ data: Record<string, any> }>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/escalations`, {});
    expect(response.status).toBe(201);
    const decision = dataOf(response);
    expect(decision.channel).toBe('role');
    expect(decision.round).toBe(1);
    expect(decision.nextChannel).toBe('dispatch');
    expect(decision.attemptsAtChannel).toBe(1);
    expect(decision.maxAttemptsPerRound).toBe(3);
    expect(decision.remainingAttempts).toBe(2);

    const run = await call<{ data: { escalations?: RunEscalation[] } }>(api.baseUrl, 'GET', `/api/v1/runs/${runId}`);
    expect(run.body.data.escalations).toHaveLength(1);
    expect(run.body.data.escalations?.[0]).toMatchObject({ channel: 'role', round: 1, result: 'failed' });
  });

  it('同层连续失败 2 次 → 第 3 次请求 409 HEAL_ESCALATION_REQUIRED，details 给下一档通道', async () => {
    api = await startApi({ engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } }) });
    const caseId = await createCase(api);
    const first = await runFailing(api, caseId);
    expect((await call(api.baseUrl, 'POST', `/api/v1/runs/${first}/escalations`, {})).status).toBe(201);
    const second = await runFailing(api, caseId);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', `/api/v1/runs/${second}/escalations`, {});
    expect(response.status).toBe(409);
    expect(errorCodeOf(response)).toBe('HEAL_ESCALATION_REQUIRED');
    const details = response.body.error.details ?? [];
    expect(details.map((item) => item.path)).toContain('nextChannel');
    expect(details.find((item) => item.path === 'nextChannel')?.message).toContain('dispatch');
    // 被拒的请求不落库：失败项仍是第 2 次
    const run = await call<{ data: { escalations?: RunEscalation[] } }>(api.baseUrl, 'GET', `/api/v1/runs/${second}`);
    expect(run.body.data.escalations).toBeUndefined();
  });

  it('阶梯末端（networkWait）连续失败 → 409 CHANNEL_EXHAUSTED + 通道诊断报告', async () => {
    api = await startApi({ engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } }) });
    const caseId = await createCase(api);
    const first = await runFailing(api, caseId);
    // 主动升到最后一档：第一次请求就是「本轮失败发生在 networkWait」
    const promoted = await call<{ data: Record<string, any> }>(
      api.baseUrl,
      'POST',
      `/api/v1/runs/${first}/escalations`,
      { channel: 'networkWait' },
    );
    expect(promoted.status).toBe(201);
    expect(dataOf(promoted).channel).toBe('networkWait');
    expect(dataOf(promoted).nextChannel).toBeNull();

    const second = await runFailing(api, caseId);
    const response = await call<ErrorBody>(api.baseUrl, 'POST', `/api/v1/runs/${second}/escalations`, {
      channel: 'networkWait',
    });
    expect(response.status).toBe(409);
    expect(errorCodeOf(response)).toBe('CHANNEL_EXHAUSTED');
    const paths = (response.body.error.details ?? []).map((item) => item.path);
    expect(paths).toContain('channel:networkWait');
    expect(paths).toContain('budget');
    expect(paths).toContain('nextAction');
  });

  it('运行不存在 → 404 NOT_FOUND', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const response = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs/run_missing/escalations', {});
    expect(response.status).toBe(404);
    expect(errorCodeOf(response)).toBe('NOT_FOUND');
  });
});
