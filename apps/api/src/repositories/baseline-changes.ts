/**
 * 基线变更台账（plan §4.4）：updateSnapshots 非 none 的运行逐文件记录「新增/变更/删除」，
 * 与 audit_log 一起构成「谁在什么时候改了哪些基线」的可追溯证据。
 *
 * 为什么单独一张表：Run 契约是 .strict() 且没有 baselineChanges 字段，
 * 因此用只读端点 GET /api/v1/runs/{runId}/baseline-changes 暴露，不污染 Run 资源形状。
 *
 * F6（t7 评审）修复 —— 枚举收窄 + 读取守卫：
 * - 契约（packages/contracts/src/baseline-changes.ts）把 mode 收窄成 UPDATE_SNAPSHOT_MODES、
 *   change 收窄成 BASELINE_CHANGE_KINDS；仓储若继续用 string，就是「契约收窄、api 宽着放」，
 *   将来契约再改，测试也发现不了漂移。因此这里两个枚举都直接引用契约类型；
 * - DB 里存的仍是 TEXT（SQLite 无枚举），所以**读取时逐行校验**：非法值一律拒绝透传
 *   （抛 INTERNAL_ERROR 并点名字段），不做静默降级 —— 台账是审计证据，脏值必须显性化。
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  BASELINE_CHANGE_KINDS,
  UPDATE_SNAPSHOT_MODES,
  type BaselineChangeKind,
  type UpdateSnapshotMode,
} from '@pw-auto/contracts';
import { all, run } from '../db/sql.ts';
import { AppError } from '../errors.ts';
import { isoNow } from '../utils.ts';

export interface BaselineChangeInput {
  caseId: string | null;
  path: string;
  change: BaselineChangeKind;
  sha256: string;
  sizeBytes: number;
}

export interface BaselineChangeRecord extends BaselineChangeInput {
  runId: string;
  /** F6：与契约 runBaselineChangeSchema.mode 同源（UPDATE_SNAPSHOT_MODES） */
  mode: UpdateSnapshotMode;
  createdAt: string;
}

interface BaselineChangeRow {
  run_id: string;
  case_id: string | null;
  path: string;
  change: string;
  size_bytes: number;
  sha256: string;
  mode: string;
  created_at: string;
}

/**
 * 读取期枚举守卫：mode 必须落在契约枚举内，否则拒绝透传（暴露契约↔API 漂移）。
 * 导出供单测直接打（不必伪造整行数据）。
 */
export function parseBaselineChangeMode(value: string, runId: string): UpdateSnapshotMode {
  if ((UPDATE_SNAPSHOT_MODES as readonly string[]).includes(value)) return value as UpdateSnapshotMode;
  throw new AppError(
    'INTERNAL_ERROR',
    `基线变更记录含非法 mode「${value}」（run ${runId}）：契约枚举为 [${UPDATE_SNAPSHOT_MODES.join('|')}]，拒绝透传（契约↔API 漂移，请查写入方或迁移）`,
  );
}

/** 同上，守卫 change（added/updated/removed） */
export function parseBaselineChangeKind(value: string, runId: string): BaselineChangeKind {
  if ((BASELINE_CHANGE_KINDS as readonly string[]).includes(value)) return value as BaselineChangeKind;
  throw new AppError(
    'INTERNAL_ERROR',
    `基线变更记录含非法 change「${value}」（run ${runId}）：契约枚举为 [${BASELINE_CHANGE_KINDS.join('|')}]，拒绝透传（契约↔API 漂移）`,
  );
}

/** 台账里存的运行内相对路径（`case-0/...` / `case-1/...`）→ 用例内相对路径 */
export function caseBaselineRelPath(storedPath: string): string {
  return storedPath.replace(/^case-\d+\/(?:retry\/)?/, '');
}

/** 「上一版基线」清单项（与 SnapshotFile 同形，可直接喂给 diffSnapshotFiles） */
export interface BaselineFileRef {
  /** 用例内相对路径（已剥掉 case-N/ 前缀） */
  path: string;
  sha256: string;
  sizeBytes: number;
}

/**
 * 重建「该用例上一次已知的基线清单」（t23）。
 *
 * 为什么拿台账当"上一版"：每次运行都是**全新工作区**，磁盘上没有历史基线文件可比；
 * 台账是框架唯一持久的基线状态来源。按 (case_id, 用例内路径) 取**最新一条非 removed** 记录：
 * - removed 表示"那时已经不存在"，若之后又出现应算 added，不能当成 unchanged；
 * - 内容相同则 sha256 相同 → diff 自然判为"无变化"，不落台账。
 */
export function listLatestBaselineFilesForCase(db: DatabaseSync, caseId: string): BaselineFileRef[] {
  const rows = all<{ path: string; change: string; sha256: string; size_bytes: number }>(
    db,
    'SELECT path, change, sha256, size_bytes FROM run_baseline_changes WHERE case_id = ? ORDER BY id DESC',
    [caseId],
  );
  const latest = new Map<string, BaselineFileRef>();
  const seen = new Set<string>();
  for (const row of rows) {
    const path = caseBaselineRelPath(row.path);
    // 按 id 倒序遍历：**首次出现即该路径的最新状态**。必须先"占用"再判断，不能因为最新是
    // removed 就回退到更早的 added（那会让"删了又加"被判成 unchanged —— 实测踩过这个坑）。
    if (seen.has(path)) continue;
    seen.add(path);
    if (row.change === 'removed') continue; // 最新状态 = 已不存在 → 不进入"上一版"清单
    latest.set(path, { path, sha256: row.sha256, sizeBytes: Number(row.size_bytes) });
  }
  return [...latest.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function insertBaselineChanges(
  db: DatabaseSync,
  runId: string,
  mode: UpdateSnapshotMode,
  items: readonly BaselineChangeInput[],
): void {
  if (items.length === 0) return;
  const now = isoNow();
  for (const item of items) {
    run(
      db,
      `INSERT INTO run_baseline_changes(run_id, case_id, path, change, size_bytes, sha256, mode, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [runId, item.caseId, item.path, item.change, item.sizeBytes, item.sha256, mode, now],
    );
  }
}

export function listBaselineChanges(db: DatabaseSync, runId: string): BaselineChangeRecord[] {
  return all<BaselineChangeRow>(
    db,
    'SELECT run_id, case_id, path, change, size_bytes, sha256, mode, created_at FROM run_baseline_changes WHERE run_id = ? ORDER BY path ASC',
    [runId],
  ).map((row) => ({
    runId: row.run_id,
    caseId: row.case_id,
    path: row.path,
    // F6：读取守卫 —— 非法枚举拒绝透传（不是 as 一下就完事）
    change: parseBaselineChangeKind(row.change, row.run_id),
    sha256: row.sha256,
    sizeBytes: Number(row.size_bytes),
    mode: parseBaselineChangeMode(row.mode, row.run_id),
    createdAt: row.created_at,
  }));
}
