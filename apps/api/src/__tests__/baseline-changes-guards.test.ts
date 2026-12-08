/**
 * F6（t7 评审）守卫单测：基线变更台账的枚举收窄 + 读取拒绝。
 *
 * 背景：契约把 mode 收窄成 UPDATE_SNAPSHOT_MODES、change 收窄成 BASELINE_CHANGE_KINDS，
 * 而仓储曾经用 string 直接 as —— 「契约收窄、api 宽着放」，契约将来再改测试也发现不了。
 * 这里锁三件事：
 * 1) 仓储类型引用契约枚举（编译期）：insert 的 mode 参数就是 UpdateSnapshotMode；
 * 2) 读取守卫：DB 脏值一律拒绝透传（INTERNAL_ERROR 且点名字段），不静默降级；
 * 3) 正常输出能被契约 runBaselineChangeListSchema 接受（仓储输出 ↔ 契约同源）。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { BASELINE_CHANGE_KINDS, UPDATE_SNAPSHOT_MODES, runBaselineChangeListSchema } from '@pw-auto/contracts';
import type { DatabaseSync } from 'node:sqlite';
import { closeDatabase, openDatabase } from '../db/database.ts';
import { run } from '../db/sql.ts';
import { AppError } from '../errors.ts';
import {
  insertBaselineChanges,
  listBaselineChanges,
  parseBaselineChangeKind,
  parseBaselineChangeMode,
} from '../repositories/baseline-changes.ts';
import { cleanupDir, makeTempDir } from './helpers.ts';

const RUN_ID = 'run_0123456789abcdef';
const dirs: string[] = [];
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      closeDatabase(db);
    } catch {
      // 已关闭则忽略
    }
  }
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

/** 打开带迁移的空库（仓库层单测不关心 FK 级联，这里关掉以省掉造 run 行） */
function openTemp(): DatabaseSync {
  const dir = makeTempDir();
  dirs.push(dir);
  const db = openDatabase(dir);
  db.exec('PRAGMA foreign_keys = OFF');
  dbs.push(db);
  return db;
}

function item(path = '__screenshots__/login.png') {
  return { caseId: 'case_0123456789abcdef', path, change: 'added' as const, sha256: 'a'.repeat(64), sizeBytes: 12 };
}

describe('F6：基线变更枚举守卫', () => {
  it('parseBaselineChangeMode：契约枚举全通过，契约外值拒绝（点名字段与非法值）', () => {
    for (const mode of UPDATE_SNAPSHOT_MODES) expect(parseBaselineChangeMode(mode, RUN_ID)).toBe(mode);
    let error: unknown = null;
    try {
      parseBaselineChangeMode('always', RUN_ID);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('INTERNAL_ERROR');
    expect((error as AppError).message).toContain('mode');
    expect((error as AppError).message).toContain('always');
  });

  it('parseBaselineChangeKind：契约枚举全通过，"deleted" 这类旧词被拒', () => {
    for (const kind of BASELINE_CHANGE_KINDS) expect(parseBaselineChangeKind(kind, RUN_ID)).toBe(kind);
    expect(() => parseBaselineChangeKind('deleted', RUN_ID)).toThrow(/change/);
  });

  it('写入 → 读取往返：mode 保持契约值，且输出能被契约 list schema 接受', () => {
    const db = openTemp();
    insertBaselineChanges(db, RUN_ID, 'missing', [item(), item('__aria_snapshots__/list.yml')]);
    const records = listBaselineChanges(db, RUN_ID);
    expect(records).toHaveLength(2);
    expect(records.every((record) => record.mode === 'missing')).toBe(true);

    const parsed = runBaselineChangeListSchema.parse({ runId: RUN_ID, items: records });
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]!.change).toBe('added');
  });

  it('读取守卫：DB 里被塞进契约外 mode → 抛 INTERNAL_ERROR（不静默透传）', () => {
    const db = openTemp();
    insertBaselineChanges(db, RUN_ID, 'all', [item()]);
    run(db, "UPDATE run_baseline_changes SET mode = 'always' WHERE run_id = ?", [RUN_ID]);
    expect(() => listBaselineChanges(db, RUN_ID)).toThrow(/mode/);
  });

  it('读取守卫：DB 里被塞进契约外 change → 同样拒绝', () => {
    const db = openTemp();
    insertBaselineChanges(db, RUN_ID, 'all', [item()]);
    run(db, "UPDATE run_baseline_changes SET change = 'deleted' WHERE run_id = ?", [RUN_ID]);
    expect(() => listBaselineChanges(db, RUN_ID)).toThrow(/change/);
  });
});
