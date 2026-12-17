/**
 * P0-2 归因持久化与迁移测试（plan §5 N1 / §6.3）。
 *
 * 覆盖三件事：
 * 1) 迁移只追加：v12 给 runs / run_items 各加一列 attribution_json，老库升级后既有行 = NULL；
 * 2) 老数据不报错：v11 种子库（没有该列）升级后，回读接口照常返回记录，只是没有 attribution 字段；
 * 3) 新数据能回读：写入的逐项/运行级归因原样读回；脏 JSON 也不会让读接口 500。
 *
 * 位置约定：apps/api/src/__tests__/（vitest include = src/**\/*.test.ts）。
 */

import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { Run, RunAttribution, RunItem } from '@pw-auto/contracts';
import { migrate } from '../db/database.ts';
import { MIGRATIONS } from '../db/migrations.ts';
import { all, withTransaction } from '../db/sql.ts';
import * as runRepo from '../repositories/runs.ts';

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

/** 只应用到指定版本，用来构造「升级前」的库 */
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

function appliedVersions(db: DatabaseSync): number[] {
  return all<{ version: number }>(db, 'SELECT version FROM schema_migrations ORDER BY version ASC').map((row) =>
    Number(row.version),
  );
}

function columnNames(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info('${table}')`).all() as unknown as { name: string }[]).map((row) => row.name);
}

const CHANNEL: RunAttribution = {
  dimension: 'channel',
  signals: ['NO_SIDE_EFFECT_INPUT'],
  evidenceRefs: ['失败前相关网络请求 0 条'],
};

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run_0000000000000012',
    kind: 'case',
    caseId: 'case_attr_0001',
    suiteId: null,
    datasetId: null,
    options: {
      retries: 0,
      workers: 1,
      timeoutMs: 60000,
      trace: 'retain-on-failure',
      screenshot: 'only-on-failure',
      video: 'off',
      headed: false,
      browser: 'chromium',
      failOnFlaky: false,
      allowStaleNl: false,
    },
    status: 'failed',
    queuePosition: null,
    requestedAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    finishedAt: '2026-01-01T00:00:02.000Z',
    cancelRequestedAt: null,
    exitCode: 1,
    stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0, durationMs: 2000 },
    itemsCount: 1,
    artifactsCount: 0,
    environment: { node: 'v22.0.0', playwright: '1.65.0', browser: 'chromium', os: 'linux', timezone: 'UTC' },
    error: null,
    diagnostics: { playwrightCliPath: '', command: [], specPath: null, reportPath: null, workspaceDir: '/tmp/ws', warnings: [] },
    idempotencyKey: null,
    ...overrides,
  };
}

function makeItem(overrides: Partial<RunItem> = {}): RunItem {
  return {
    itemKey: 'case_attr_0001',
    caseId: 'case_attr_0001',
    rowIndex: null,
    title: '检索客户',
    projectName: null,
    outcome: 'unexpected',
    durationMs: 120,
    attempts: [],
    ...overrides,
  };
}

describe('迁移 v12：归因列只追加', () => {
  it('空库 migrate() 后版本到 12，且两张表都有 attribution_json', () => {
    const db = openDb();
    migrate(db);
    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(columnNames(db, 'runs')).toContain('attribution_json');
    expect(columnNames(db, 'run_items')).toContain('attribution_json');
    // 幂等：再跑一遍不报错、版本不变
    migrate(db);
    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('v11 老库升级：既有行（没有该列）保持 NULL，回读不报错且不发射 attribution', () => {
    const db = openDb();
    applyThrough(db, 11);
    expect(columnNames(db, 'run_items')).not.toContain('attribution_json');

    // 老数据：v11 结构里根本没有 attribution_json 列
    db.prepare(
      `INSERT INTO runs(id, kind, case_id, suite_id, dataset_id, options_json, case_snapshot_json, status, queue_position,
         requested_at, started_at, finished_at, cancel_requested_at, exit_code, stats_json, environment_json, error_json,
         diagnostics_json, idempotency_key, workspace_dir)
       VALUES ('run_legacy_000001', 'case', 'case_legacy_01', NULL, NULL, '{}', '{}', 'failed', NULL,
         '2026-01-01T00:00:00.000Z', NULL, '2026-01-01T00:00:02.000Z', NULL, 1, '{}', '{}', NULL, '{}', NULL, '/tmp/ws')`,
    ).run();
    db.prepare(
      `INSERT INTO run_items(run_id, item_key, case_id, row_index, title, project_name, outcome, duration_ms, attempts_json)
       VALUES ('run_legacy_000001', 'case_legacy_01', 'case_legacy_01', NULL, '老用例', NULL, 'unexpected', 5, '[]')`,
    ).run();

    migrate(db);

    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(columnNames(db, 'run_items')).toContain('attribution_json');
    expect(
      all<{ n: number | null }>(db, "SELECT attribution_json AS n FROM run_items WHERE run_id = 'run_legacy_000001'")[0]?.n,
    ).toBeNull();

    // 回读接口（GET run / GET run items 走的就是这两个函数）
    const run = runRepo.getRunById(db, 'run_legacy_000001');
    expect(run).not.toBeNull();
    expect(run?.attribution).toBeUndefined();
    const item = runRepo.getRunItemByKey(db, 'run_legacy_000001', 'case_legacy_01');
    expect(item).not.toBeNull();
    expect(item?.attribution).toBeUndefined();
  });
});

describe('归因写读往返', () => {
  it('逐项归因写入后能从回读接口原样取回（含运行级）', () => {
    const db = openDb();
    migrate(db);
    const run = makeRun();
    runRepo.insertRun(db, {
      run,
      snapshot: { kind: 'case', case: null, suite: null },
      workspaceDir: '/tmp/ws',
      idempotencyKey: null,
    });
    runRepo.insertRunItems(db, run.id, [
      makeItem({ attribution: CHANNEL }),
      makeItem({ itemKey: 'case_attr_0001#row:0', rowIndex: 0, outcome: 'expected' }),
    ]);
    runRepo.finishRun(db, run.id, {
      status: 'failed',
      finishedAt: '2026-01-01T00:00:03.000Z',
      exitCode: 1,
      stats: run.stats,
      error: null,
      diagnostics: run.diagnostics,
      attribution: CHANNEL,
    });

    const readItem = runRepo.getRunItemByKey(db, run.id, 'case_attr_0001');
    expect(readItem?.attribution).toEqual(CHANNEL);
    // 通过项没有归因字段（与 diagnosis 同规矩）
    expect(runRepo.getRunItemByKey(db, run.id, 'case_attr_0001#row:0')?.attribution).toBeUndefined();

    const page = runRepo.listRunItems(db, run.id, { limit: 20, order: 'asc' });
    expect(page.items).toHaveLength(2);
    expect(page.items[0]?.attribution?.signals).toEqual(['NO_SIDE_EFFECT_INPUT']);

    expect(runRepo.getRunById(db, run.id)?.attribution).toEqual(CHANNEL);
  });

  it('再次 finishRun 不带归因时不覆盖已有值（COALESCE 语义）', () => {
    const db = openDb();
    migrate(db);
    const run = makeRun();
    runRepo.insertRun(db, {
      run,
      snapshot: { kind: 'case', case: null, suite: null },
      workspaceDir: '/tmp/ws',
      idempotencyKey: null,
    });
    runRepo.finishRun(db, run.id, {
      status: 'failed',
      finishedAt: '2026-01-01T00:00:03.000Z',
      exitCode: 1,
      stats: run.stats,
      error: null,
      diagnostics: run.diagnostics,
      attribution: CHANNEL,
    });
    runRepo.finishRun(db, run.id, {
      status: 'failed',
      finishedAt: '2026-01-01T00:00:04.000Z',
      exitCode: 1,
      stats: run.stats,
      error: null,
      diagnostics: run.diagnostics,
    });
    expect(runRepo.getRunById(db, run.id)?.attribution?.dimension).toBe('channel');
  });

  it('脏 JSON（形状不合契约）按「无归因」处理，读接口不抛错', () => {
    const db = openDb();
    migrate(db);
    const run = makeRun();
    runRepo.insertRun(db, {
      run,
      snapshot: { kind: 'case', case: null, suite: null },
      workspaceDir: '/tmp/ws',
      idempotencyKey: null,
    });
    runRepo.insertRunItems(db, run.id, [makeItem()]);
    db.prepare("UPDATE run_items SET attribution_json = '{\"dimension\":\"network\"}' WHERE run_id = ?").run(run.id);
    db.prepare('UPDATE runs SET attribution_json = ? WHERE id = ?').run('not-json', run.id);

    expect(runRepo.getRunItemByKey(db, run.id, 'case_attr_0001')?.attribution).toBeUndefined();
    expect(runRepo.getRunById(db, run.id)?.attribution).toBeUndefined();
  });
});
