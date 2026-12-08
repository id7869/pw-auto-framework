/**
 * flaky 台账仓储（plan §4.8）：只读聚合查询。
 *
 * 源口径：run_items.outcome = 'flaky'（官方 JSON 报告里 status=flaky 的测试）——
 * 不自己判「重跑才过」，那是官方 reporter 的结论，api 只做聚合，不二次裁决。
 */

import type { DatabaseSync } from 'node:sqlite';
import { all } from '../db/sql.ts';

export interface RunBriefRow {
  id: string;
  kind: string;
  caseId: string | null;
  suiteId: string | null;
  status: string;
  requestedAt: string;
  finishedAt: string | null;
  statsJson: string;
}

export interface RunFlakyTotals {
  runId: string;
  items: number;
  flakyItems: number;
}

export interface FlakyItemRow {
  runId: string;
  itemKey: string;
  caseId: string;
  rowIndex: number | null;
  title: string;
  attemptsJson: string;
}

const RUN_BRIEF_COLUMNS =
  'id, kind, case_id AS caseId, suite_id AS suiteId, status, requested_at AS requestedAt, finished_at AS finishedAt, stats_json AS statsJson';

const TERMINAL_STATUSES = "('passed', 'failed', 'cancelled', 'error')";

/** 目标的最近 N 次**终态**运行（requested_at 倒序；未结束的 run 不参与台账） */
export function listRecentTerminalRunsForTarget(
  db: DatabaseSync,
  target: { kind: 'case'; caseId: string } | { kind: 'suite'; suiteId: string },
  limit: number,
): RunBriefRow[] {
  const column = target.kind === 'case' ? 'case_id' : 'suite_id';
  const value = target.kind === 'case' ? target.caseId : target.suiteId;
  return all<RunBriefRow>(
    db,
    'SELECT ' +
      RUN_BRIEF_COLUMNS +
      ' FROM runs WHERE kind = ? AND ' +
      column +
      ' = ? AND status IN ' +
      TERMINAL_STATUSES +
      ' ORDER BY requested_at DESC, id DESC LIMIT ?',
    [target.kind, value, limit],
  );
}

/**
 * 某用例的最近 N 次终态运行。
 * 注意：只按 runs.case_id 匹配 —— 用例在套件里跑的那些 run（kind=suite）不会计入，
 * 因为它们没有单用例的稳定身份（同一次 suite run 里其它用例的 flaky 会污染这条曲线）。
 */
export function listRecentTerminalRunsForCase(db: DatabaseSync, caseId: string, limit: number): RunBriefRow[] {
  return all<RunBriefRow>(
    db,
    'SELECT ' +
      RUN_BRIEF_COLUMNS +
      ' FROM runs WHERE case_id = ? AND status IN ' +
      TERMINAL_STATUSES +
      ' ORDER BY requested_at DESC, id DESC LIMIT ?',
    [caseId, limit],
  );
}

export function getRunBrief(db: DatabaseSync, runId: string): RunBriefRow | null {
  const rows = all<RunBriefRow>(db, 'SELECT ' + RUN_BRIEF_COLUMNS + ' FROM runs WHERE id = ?', [runId]);
  return rows[0] ?? null;
}

/** 每个 run 的「总项数 / flaky 项数」（一次 GROUP BY，避免 N 次查询） */
export function totalsForRuns(db: DatabaseSync, runIds: readonly string[]): RunFlakyTotals[] {
  if (runIds.length === 0) return [];
  const placeholders = runIds.map(() => '?').join(', ');
  return all<RunFlakyTotals>(
    db,
    'SELECT run_id AS runId, COUNT(*) AS items, ' +
      "SUM(CASE WHEN outcome = 'flaky' THEN 1 ELSE 0 END) AS flakyItems " +
      'FROM run_items WHERE run_id IN (' +
      placeholders +
      ') GROUP BY run_id',
    [...runIds],
  ).map((row) => ({ runId: row.runId, items: Number(row.items), flakyItems: Number(row.flakyItems) }));
}

/**
 * 每个 run **每个用例**的项数与 flaky 数。
 * 为什么必须按用例切：套件 run 里一次 run 有多个用例，拿 run 总项数当分母会把
 * 「别人的通过项」算进本用例的 flaky 率，率会被稀释成看不出问题。
 */
export function caseTotalsForRuns(
  db: DatabaseSync,
  runIds: readonly string[],
): { runId: string; caseId: string; items: number; flakyItems: number }[] {
  if (runIds.length === 0) return [];
  const placeholders = runIds.map(() => '?').join(', ');
  return all<{ runId: string; caseId: string; items: number; flakyItems: number }>(
    db,
    'SELECT run_id AS runId, case_id AS caseId, COUNT(*) AS items, ' +
      "SUM(CASE WHEN outcome = 'flaky' THEN 1 ELSE 0 END) AS flakyItems " +
      'FROM run_items WHERE run_id IN (' +
      placeholders +
      ') GROUP BY run_id, case_id',
    [...runIds],
  ).map((row) => ({
    runId: row.runId,
    caseId: row.caseId,
    items: Number(row.items),
    flakyItems: Number(row.flakyItems),
  }));
}

/** 指定 runs 里的 flaky 项（含 attempts_json：errorHash 与步骤级聚合都从它读） */
export function listFlakyItemsForRuns(db: DatabaseSync, runIds: readonly string[]): FlakyItemRow[] {
  if (runIds.length === 0) return [];
  const placeholders = runIds.map(() => '?').join(', ');
  return all<FlakyItemRow>(
    db,
    'SELECT run_id AS runId, item_key AS itemKey, case_id AS caseId, row_index AS rowIndex, title, ' +
      "attempts_json AS attemptsJson FROM run_items WHERE outcome = 'flaky' AND run_id IN (" +
      placeholders +
      ') ORDER BY run_id ASC, item_key ASC',
    [...runIds],
  ).map((row) => ({
    runId: row.runId,
    itemKey: row.itemKey,
    caseId: row.caseId,
    rowIndex: row.rowIndex === null ? null : Number(row.rowIndex),
    title: row.title,
    attemptsJson: row.attemptsJson,
  }));
}

/**
 * 某用例「上一次出现在终态运行里」的 flaky 情况（跨 case / suite run 都算）。
 *
 * 为什么需要它：预算的 forbidRepeat 原来看「同目标最近一次终态 run」，而在分片批里那个 run
 * 往往是**兄弟分片**（成员互不相交）→ repeats 恒空、门禁被绕过（t11 F2）。
 * 改成按**用例**回溯：跳过 excludeRunIds（本次 + 同批兄弟分片），取该用例最近一次出现的那次运行。
 */
export function previousAppearanceForCase(
  db: DatabaseSync,
  caseId: string,
  excludeRunIds: readonly string[],
): { runId: string; requestedAt: string; flaky: boolean } | null {
  const placeholders = excludeRunIds.map(() => '?').join(', ');
  const notIn = excludeRunIds.length === 0 ? '' : ' AND runs.id NOT IN (' + placeholders + ')';
  const row = all<{ runId: string; requestedAt: string; flaky: number }>(
    db,
    'SELECT runs.id AS runId, runs.requested_at AS requestedAt, ' +
      "MAX(CASE WHEN run_items.outcome = 'flaky' THEN 1 ELSE 0 END) AS flaky " +
      'FROM run_items JOIN runs ON runs.id = run_items.run_id ' +
      'WHERE run_items.case_id = ? AND runs.status IN ' +
      TERMINAL_STATUSES +
      notIn +
      ' GROUP BY runs.id ORDER BY runs.requested_at DESC, runs.id DESC LIMIT 1',
    [caseId, ...excludeRunIds],
  );
  const first = row[0];
  return first === undefined ? null : { runId: first.runId, requestedAt: first.requestedAt, flaky: Number(first.flaky) === 1 };
}

/** 某次运行的 flaky 用例（预算门禁的「本次」一侧） */
export function listFlakyCaseIdsForRun(db: DatabaseSync, runId: string): string[] {
  return all<{ caseId: string }>(
    db,
    "SELECT DISTINCT case_id AS caseId FROM run_items WHERE run_id = ? AND outcome = 'flaky'",
    [runId],
  ).map((row) => row.caseId);
}
