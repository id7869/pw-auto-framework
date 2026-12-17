/**
 * 迁移测试：v4（semantics）、v5（nl_generations 泛化为 case|semantic 双目标）与
 * v6（cases.config_json：v2 用例级原生配置列）。
 *
 * 覆盖三条升级路径：
 * 1) 空库：一次 migrate() 建出全部结构，版本表 1..7；
 * 2) v3 种子库：既有 nl_generations 行回填 target_kind='case' / target_id=case_id，旧 case_id 列消失；
 * 3) v5 种子库：既有 cases 行升级后 config_json='{}' 且 steps/version 原样（v2 配置缺省语义）。
 * 另外验证幂等（重复 migrate 不报错、不重复回填）。
 *
 * 位置约定：apps/api/src/db/migrations.test.ts（vitest include = src/** /*.test.ts）。
 */

import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { migrate } from './database.ts';
import { MIGRATIONS } from './migrations.ts';
import { all, withTransaction } from './sql.ts';

const dbs: DatabaseSync[] = [];

/** 内存库即可覆盖迁移语义（单事务、索引、回填） */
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

/** 只应用到指定版本，用于构造「升级前」的库（如 v3 / v5 种子库） */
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

function tableNames(db: DatabaseSync): string[] {
  return all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC").map(
    (row) => row.name,
  );
}

/** 显式索引名（排除 SQLite 为 PRIMARY KEY 自动创建的 sqlite_autoindex_*） */
function indexNames(db: DatabaseSync, table: string): string[] {
  return all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?", [table])
    .map((row) => row.name)
    .filter((name) => !name.startsWith('sqlite_autoindex_'));
}

function columnNames(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info('${table}')`).all() as unknown as { name: string }[]).map((row) => row.name);
}

function seedNlGeneration(db: DatabaseSync, id: string, caseId: string): void {
  db.prepare(
    `INSERT INTO nl_generations(id, case_id, generator, status, source_hash, case_name, nl_text, created_at, updated_at)
     VALUES (?, ?, 'agent', 'ready', '0123456789abcdef', ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
  ).run(id, caseId, '种子用例', '打开首页');
}

const LEGACY_STEPS = [
  { id: 'st_seed_1', action: 'goto', url: 'https://example.test/' },
  { id: 'st_seed_2', action: 'click', target: { by: 'css', selector: '#submit' } },
];

/** v5 结构下的老用例行（没有 config_json 列，靠 v6 补列 + 默认值） */
function seedLegacyCase(db: DatabaseSync, id: string): void {
  db.prepare(
    `INSERT INTO cases(id, name, description, mode, steps_json, code_text, tags_json, status, version, created_at, updated_at, deleted_at)
     VALUES (?, '升级前的用例', '', 'steps', ?, NULL, '[]', 'active', 7, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL)`,
  ).run(id, JSON.stringify(LEGACY_STEPS));
}

describe('数据库迁移 v4..v10', () => {
  it('空库：migrate() 建出全部结构（含 Fact Base 与 P1 列），版本 1..10 且可重复执行', () => {
    const db = openDb();
    migrate(db);

    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(tableNames(db)).toContain('semantics');

    // v6：用例级原生配置列（老库升级后既有行恒为 '{}'）
    expect(columnNames(db, 'cases')).toContain('config_json');
    // v7：定位预检诊断列 + 快照基线变更台账（冷启动空库一次 migrate 就应建全）
    expect(columnNames(db, 'cases')).toContain('validate_diagnostics_json');
    expect(columnNames(db, 'cases')).toContain('validate_steps_hash');
    expect(columnNames(db, 'cases')).toContain('validated_at');
    expect(tableNames(db)).toContain('run_baseline_changes');
    expect(indexNames(db, 'run_baseline_changes')).toContain('idx_run_baseline_changes_run');

    // v8（P1 §4.9）：事实基线 Fact Base —— 当前事实 + 历史快照两表，索引齐全
    expect(tableNames(db)).toContain('facts');
    expect(tableNames(db)).toContain('fact_history');
    expect(columnNames(db, 'facts').sort()).toEqual([
      'aria_snapshot',
      'captured_at',
      'dom_signature',
      'key_locators_json',
      'revision',
      'system_id',
      'updated_at',
      'url',
    ]);
    expect(indexNames(db, 'facts')).toContain('idx_facts_system');
    expect(indexNames(db, 'fact_history')).toContain('idx_fact_history_lookup');

    // v9（P1 §4.14 / §4.9）：定位策略与结构基线两列（偏差 B1/B2 接线）
    expect(columnNames(db, 'cases')).toContain('locator_policy_json');
    expect(columnNames(db, 'cases')).toContain('structure_baseline');

    // v10（P1 §4.8）：flaky 台账的聚合索引
    expect(indexNames(db, 'run_items')).toContain('idx_run_items_outcome');

    // v11（P1 §4.6）：分片汇总的 run 级列（NULL = 非分片 run，不发射 shards/mergedPartial）
    expect(columnNames(db, 'runs')).toContain('shards_json');
    expect(columnNames(db, 'runs')).toContain('merged_partial');

    // v4：语义表列与索引
    expect(columnNames(db, 'semantics')).toEqual([
      'id',
      'name',
      'description',
      'steps_json',
      'params_json',
      'nl_json',
      'step_origin_json',
      'version',
      'created_at',
      'updated_at',
      'deleted_at',
    ]);
    expect(indexNames(db, 'semantics').sort()).toEqual(['idx_semantics_created', 'idx_semantics_name']);

    // v5：目标双列在、旧 case_id 列已删除
    const nlColumns = columnNames(db, 'nl_generations');
    expect(nlColumns).toContain('target_kind');
    expect(nlColumns).toContain('target_id');
    expect(nlColumns).not.toContain('case_id');
    expect(indexNames(db, 'nl_generations').sort()).toEqual([
      'idx_nl_generations_status',
      'idx_nl_generations_target',
    ]);

    // 幂等：重复启动不报错、版本表不重复
    expect(() => migrate(db)).not.toThrow();
    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('v3 种子库：既有行回填 target_kind=case / target_id=case_id，其余列原样保留', () => {
    const db = openDb();
    applyThrough(db, 3);

    // 升级前：仍是 v2 结构（case_id）
    expect(columnNames(db, 'nl_generations')).toContain('case_id');
    expect(tableNames(db)).not.toContain('semantics');
    seedNlGeneration(db, 'nlg_seed_1', 'case_seed_1');
    seedNlGeneration(db, 'nlg_seed_2', 'case_seed_2');

    migrate(db);

    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const rows = all<Record<string, unknown>>(db, 'SELECT * FROM nl_generations ORDER BY id ASC');
    expect(rows).toHaveLength(2);
    const first = rows[0]!;
    expect(first['target_kind']).toBe('case');
    expect(first['target_id']).toBe('case_seed_1');
    expect('case_id' in first).toBe(false);
    // 其余列不丢：名称/文本/摘要/租约计数/时间
    expect(first['case_name']).toBe('种子用例');
    expect(first['nl_text']).toBe('打开首页');
    expect(first['source_hash']).toBe('0123456789abcdef');
    expect(Number(first['lease_attempts'])).toBe(0);
    expect(Number(first['fallback'])).toBe(0);
    expect(first['created_at']).toBe('2026-01-01T00:00:00.000Z');

    // 索引齐全，旧索引名随旧表消失
    const indexes = indexNames(db, 'nl_generations');
    expect(indexes).toContain('idx_nl_generations_target');
    expect(indexes).toContain('idx_nl_generations_status');
    expect(indexes).not.toContain('idx_nl_generations_case');

    // v4 语义表同样落库
    expect(tableNames(db)).toContain('semantics');
  });

  it('幂等：v3 种子库连续两次 migrate 不重复回填、不报错', () => {
    const db = openDb();
    applyThrough(db, 3);
    seedNlGeneration(db, 'nlg_seed_1', 'case_seed_1');

    migrate(db);
    const afterFirst = all<Record<string, unknown>>(db, 'SELECT * FROM nl_generations');
    expect(afterFirst).toHaveLength(1);

    expect(() => migrate(db)).not.toThrow();
    const afterSecond = all<Record<string, unknown>>(db, 'SELECT * FROM nl_generations');
    expect(afterSecond).toHaveLength(1);
    expect(afterSecond[0]!['target_id']).toBe('case_seed_1');
    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('v5 新结构可直接写入 semantic 目标（target_kind 无 CHECK 约束、target_id NOT NULL）', () => {
    const db = openDb();
    migrate(db);

    db.prepare(
      `INSERT INTO nl_generations(id, target_kind, target_id, generator, status, source_hash, case_name, nl_text, created_at, updated_at)
       VALUES ('nlg_sem_1', 'semantic', 'semantic_1', 'agent', 'queued', '0123456789abcdef', '登录语义', '打开首页', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run();
    const row = db.prepare('SELECT target_kind, target_id FROM nl_generations WHERE id = ?').get('nlg_sem_1') as unknown as {
      target_kind: string;
      target_id: string;
    };
    expect(row.target_kind).toBe('semantic');
    expect(row.target_id).toBe('semantic_1');

    // target_id NOT NULL：缺列写入必须失败（不产生无主任务）
    expect(() =>
      db
        .prepare(
          `INSERT INTO nl_generations(id, target_kind, generator, status, source_hash, case_name, nl_text, created_at, updated_at)
           VALUES ('nlg_bad', 'case', 'agent', 'queued', '0123456789abcdef', 'x', 'y', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        )
        .run(),
    ).toThrow();
  });

  it('v5 种子库：升级到 v6 后既有 cases 行 config_json 缺省 {}，steps/version 原样', () => {
    const db = openDb();
    applyThrough(db, 5);
    expect(columnNames(db, 'cases')).not.toContain('config_json');
    seedLegacyCase(db, 'case_seed_1');

    migrate(db);

    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(columnNames(db, 'cases')).toContain('config_json');
    const row = db.prepare('SELECT config_json, steps_json, version FROM cases WHERE id = ?').get('case_seed_1') as unknown as {
      config_json: string;
      steps_json: string;
      version: number;
    };
    // v6 的核心语义：老行天然是「未配置」，不是 NULL 也不是缺列
    expect(row.config_json).toBe('{}');
    expect(JSON.parse(row.steps_json)).toEqual(LEGACY_STEPS);
    expect(Number(row.version)).toBe(7);

    // 幂等：再次 migrate 不重建列、不改值
    expect(() => migrate(db)).not.toThrow();
    const again = db.prepare('SELECT config_json FROM cases WHERE id = ?').get('case_seed_1') as unknown as {
      config_json: string;
    };
    expect(again.config_json).toBe('{}');
  });

  it('v9 种子库：既有 cases 行升级后 structure_baseline=0 / locator_policy_json=NULL（老用例行为不变）', () => {
    const db = openDb();
    applyThrough(db, 8);
    expect(columnNames(db, 'cases')).not.toContain('structure_baseline');
    seedLegacyCase(db, 'case_seed_p1');

    migrate(db);

    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    const row = db.prepare('SELECT structure_baseline, locator_policy_json FROM cases WHERE id = ?').get('case_seed_p1') as unknown as {
      structure_baseline: number;
      locator_policy_json: string | null;
    };
    // 缺省语义：结构基线关（0）、定位策略未配置（NULL → 回落 contracts 的缺省策略）
    expect(Number(row.structure_baseline)).toBe(0);
    expect(row.locator_policy_json).toBeNull();

    // 幂等：再次 migrate 不重复加列、不改值
    expect(() => migrate(db)).not.toThrow();
    const again = db.prepare('SELECT structure_baseline FROM cases WHERE id = ?').get('case_seed_p1') as unknown as {
      structure_baseline: number;
    };
    expect(Number(again.structure_baseline)).toBe(0);
  });
});
