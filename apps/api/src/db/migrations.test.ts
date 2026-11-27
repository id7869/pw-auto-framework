/**
 * 迁移测试：v4（semantics）与 v5（nl_generations 泛化为 case|semantic 双目标）。
 *
 * 覆盖两条升级路径：
 * 1) 空库：一次 migrate() 建出全部结构，版本表 1..5；
 * 2) v3 种子库：既有 nl_generations 行回填 target_kind='case' / target_id=case_id，旧 case_id 列消失；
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

/** 只应用到指定版本，用于构造「升级前」的库（如 v3 种子库） */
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

describe('数据库迁移 v4/v5', () => {
  it('空库：migrate() 建出 semantics 与泛化后的 nl_generations，版本 1..5 且可重复执行', () => {
    const db = openDb();
    migrate(db);

    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5]);
    expect(tableNames(db)).toContain('semantics');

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
    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5]);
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

    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5]);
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
    expect(appliedVersions(db)).toEqual([1, 2, 3, 4, 5]);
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
});
