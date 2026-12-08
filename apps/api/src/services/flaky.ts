/**
 * flaky 台账与预算（plan §4.8）。
 *
 * 三个口径（别混）：
 * 1) **台账**：以官方 JSON 的 status=flaky 为源（run_items.outcome='flaky'），按用例与按步骤聚合近 N 次 run；
 * 2) **预算**：flakyBudget{maxRate, forbidRepeat} 是显式 opt-in 门禁 —— 不设时不改变任何既有判定；
 * 3) **failOnFlaky**：既有语义一字不改（它看「本次有没有 flaky」），预算看「本次 flaky 率/是否连续 flaky」。
 *
 * 纪律：
 * - 率的分母用「本次 decide 的项数」（expected+unexpected+flaky+skipped），不是只数失败项 ——
 *   否则 1 个 flaky 在 3 个用例里会算成 33%，在 300 个里还是 33%，失去意义；
 * - 排序固定：flakyRate desc → flakyItems desc → caseId asc（榜要可复现，不许依赖 SQL 返回顺序）；
 * - 超预算的结论必须**可读**：原因写进 run.error.message 与 diagnostics.warnings，别只给一个布尔。
 */

import type { DatabaseSync } from 'node:sqlite';
import { resolveFlakyBudget, type FlakyBudget, type Run, type RunItem, type RunOptions } from '@pw-auto/contracts';
import * as flakyRepo from '../repositories/flaky.ts';
import * as runRepo from '../repositories/runs.ts';

/**
 * flaky 预算超限的运行级错误码（plan §4.8）。
 * Run.error.code 在契约里是自由字符串（runErrorSchema = z.string().min(1)），
 * 因此用语义明确的码名；它不进 HTTP 错误码目录（ERROR_CODES 只约束错误信封）。
 * 放在本文件是单点定义：门禁（runs.ts）写它、summary（本文件）读它，两处必须同一个字面量。
 */
export const FLAKY_BUDGET_EXCEEDED_CODE = 'FLAKY_BUDGET_EXCEEDED';

/** 台账默认窗口：近 10 次 run */
export const FLAKY_WINDOW_DEFAULT = 10;
export const FLAKY_WINDOW_MAX = 50;

export interface FlakyCaseStat {
  caseId: string;
  /** 该用例在窗口内出现过的 run 数 */
  runs: number;
  items: number;
  flakyItems: number;
  flakyRate: number;
  firstFlakyAt: string | null;
  lastFlakyAt: string | null;
  /** 关联的错误指纹（attempts[].errorHash，去空去重；便于把同一根因归并） */
  errorHashes: string[];
}

export interface FlakyStepStat {
  caseId: string;
  stepTitle: string;
  flakyItems: number;
  firstFlakyAt: string | null;
  lastFlakyAt: string | null;
}

export interface FlakyBudgetEvaluation {
  maxRate: number | null;
  forbidRepeat: boolean;
  /** 本次 flaky 率（flakyItems / items；items=0 时为 0） */
  rate: number;
  items: number;
  flakyItems: number;
  violateRate: boolean;
  /** 连续两次 flaky 的用例（forbidRepeat 命中项） */
  repeats: string[];
  violated: boolean;
  reasons: string[];
}

export interface FlakySummary {
  runId: string;
  scope: { kind: 'case' | 'suite'; caseId: string | null; suiteId: string | null };
  window: number;
  runsConsidered: number;
  items: number;
  flakyItems: number;
  flakyRate: number;
  /** 本次运行自己的 flaky 项（不受窗口影响） */
  runFlakyItems: { itemKey: string; caseId: string; rowIndex: number | null; title: string; errorHashes: string[]; stepTitles: string[] }[];
  budget: FlakyBudgetEvaluation;
  cases: FlakyCaseStat[];
  steps: FlakyStepStat[];
  generatedAt: string;
}

export interface FlakyHistoryEntry {
  runId: string;
  requestedAt: string;
  finishedAt: string | null;
  status: string;
  items: number;
  flakyItems: number;
  flakyRate: number;
  caseIds: string[];
  errorHashes: string[];
}

export interface FlakyHistory {
  caseId: string;
  window: number;
  totals: { runs: number; items: number; flakyItems: number; flakyRate: number; firstFlakyAt: string | null; lastFlakyAt: string | null };
  entries: FlakyHistoryEntry[];
  generatedAt: string;
}

interface AttemptLike {
  status?: string;
  errorHash?: string;
  error?: { message?: string } | null;
  steps?: StepTraceLike[];
}
interface StepTraceLike {
  title?: string;
  error?: unknown;
  steps?: StepTraceLike[];
}

function parseAttempts(raw: string): AttemptLike[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as AttemptLike[]) : [];
  } catch {
    return [];
  }
}

function errorHashesOf(attempts: readonly AttemptLike[]): string[] {
  const out: string[] = [];
  for (const attempt of attempts) {
    const hash = typeof attempt.errorHash === 'string' ? attempt.errorHash : '';
    if (hash !== '' && !out.includes(hash)) out.push(hash);
  }
  return out;
}

/** 失败尝试里「自身有错」的步骤标题（递归展开；同一次 flaky 里重复的标题只算一次） */
function failedStepTitlesOf(attempts: readonly AttemptLike[]): string[] {
  const out: string[] = [];
  const walk = (steps: readonly StepTraceLike[] | undefined): void => {
    for (const step of steps ?? []) {
      if (typeof step.title === 'string' && step.title !== '' && step.error !== null && step.error !== undefined) {
        if (!out.includes(step.title)) out.push(step.title);
      }
      walk(step.steps);
    }
  };
  for (const attempt of attempts) {
    // 只统计失败的那次尝试：flaky 的定义就是「先失败后通过」，通过那次的步骤不是问题来源
    if (attempt.status === 'failed' || attempt.status === 'timedOut') walk(attempt.steps);
  }
  return out;
}

/** 收窄任意值成对象（读 run.error.detail 时用；非对象一律当没有） */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function rateOf(flakyItems: number, items: number): number {
  if (items <= 0) return 0;
  return Number((flakyItems / items).toFixed(6));
}

function percentText(rate: number): string {
  return (rate * 100).toFixed(2) + '%';
}

/**
 * flaky 预算判定（纯函数，便于单测；run 终态收口时调用）。
 * - maxRate：本次 flaky 率 > maxRate 即超限；
 * - forbidRepeat：本次 flaky 的用例里，有任一在上一次终态运行中也 flaky → 超限。
 */
export function evaluateFlakyBudget(input: {
  budget: FlakyBudget | null | undefined;
  items: number;
  flakyItems: number;
  flakyCaseIds: readonly string[];
  previousFlakyCaseIds: readonly string[];
}): FlakyBudgetEvaluation {
  const resolved = resolveFlakyBudget(input.budget);
  const rate = rateOf(input.flakyItems, input.items);
  const violateRate = resolved.maxRate !== null && input.items > 0 && rate > resolved.maxRate;
  const repeats =
    resolved.forbidRepeat && input.flakyCaseIds.length > 0
      ? input.flakyCaseIds.filter((caseId) => input.previousFlakyCaseIds.includes(caseId))
      : [];
  const reasons: string[] = [];
  if (violateRate) {
    reasons.push(
      '本次 flaky 率 ' +
        percentText(rate) +
        '（' +
        input.flakyItems +
        '/' +
        input.items +
        '）超过预算上限 ' +
        percentText(resolved.maxRate as number),
    );
  }
  if (repeats.length > 0) {
    reasons.push('用例 ' + repeats.join('、') + ' 连续两次 flaky（flakyBudget.forbidRepeat=true）');
  }
  return {
    maxRate: resolved.maxRate,
    forbidRepeat: resolved.forbidRepeat,
    rate,
    items: input.items,
    flakyItems: input.flakyItems,
    violateRate,
    repeats,
    violated: reasons.length > 0,
    reasons,
  };
}

function compareCaseStats(left: FlakyCaseStat, right: FlakyCaseStat): number {
  if (right.flakyRate !== left.flakyRate) return right.flakyRate - left.flakyRate;
  if (right.flakyItems !== left.flakyItems) return right.flakyItems - left.flakyItems;
  return left.caseId < right.caseId ? -1 : left.caseId > right.caseId ? 1 : 0;
}

export class FlakyService {
  private readonly db: DatabaseSync;

  constructor(deps: { db: DatabaseSync }) {
    this.db = deps.db;
  }

  /** 某次运行的 flaky 摘要：本次明细 + 近 N 次 run 的用例榜/步骤榜 + 预算判定 */
  summaryForRun(runId: string, window: number = FLAKY_WINDOW_DEFAULT): FlakySummary {
    const run = runRepo.getRunById(this.db, runId);
    if (run === null) throw new Error('运行不存在：' + runId);
    const target =
      run.kind === 'case' && run.caseId !== null
        ? ({ kind: 'case', caseId: run.caseId } as const)
        : run.suiteId !== null
          ? ({ kind: 'suite', suiteId: run.suiteId } as const)
          : null;
    const runs = target === null ? [] : flakyRepo.listRecentTerminalRunsForTarget(this.db, target, window);
    const runIds = runs.map((item) => item.id);
    const totals = new Map(flakyRepo.totalsForRuns(this.db, runIds).map((row) => [row.runId, row]));
    const caseTotals = flakyRepo.caseTotalsForRuns(this.db, runIds);
    const flakyItems = flakyRepo.listFlakyItemsForRuns(this.db, runIds);
    const finishedAtOf = new Map(runs.map((item) => [item.id, item.finishedAt ?? item.requestedAt]));

    // 用例榜的分子分母都按「该用例在窗口内真正跑过的项」算（逐 run 逐用例），
    // 不用 run 总项数 —— 套件里别人的通过项不该拉低本用例的 flaky 率。
    const caseMap = new Map<string, FlakyCaseStat & { runSet: Set<string> }>();
    const stepMap = new Map<string, FlakyStepStat>();
    for (const row of caseTotals) {
      const existing = caseMap.get(row.caseId);
      const stat: FlakyCaseStat & { runSet: Set<string> } =
        existing ?? {
          caseId: row.caseId,
          runs: 0,
          items: 0,
          flakyItems: 0,
          flakyRate: 0,
          firstFlakyAt: null,
          lastFlakyAt: null,
          errorHashes: [],
          runSet: new Set<string>(),
        };
      stat.runSet.add(row.runId);
      stat.items += row.items;
      caseMap.set(row.caseId, stat);
    }
    for (const item of flakyItems) {
      const stat = caseMap.get(item.caseId);
      if (stat === undefined) continue;
      const at = finishedAtOf.get(item.runId) ?? null;
      stat.flakyItems += 1;
      if (at !== null) {
        if (stat.firstFlakyAt === null || at < stat.firstFlakyAt) stat.firstFlakyAt = at;
        if (stat.lastFlakyAt === null || at > stat.lastFlakyAt) stat.lastFlakyAt = at;
      }
      for (const hash of errorHashesOf(parseAttempts(item.attemptsJson))) {
        if (!stat.errorHashes.includes(hash)) stat.errorHashes.push(hash);
      }
      for (const stepTitle of failedStepTitlesOf(parseAttempts(item.attemptsJson))) {
        const key = item.caseId + '\u0000' + stepTitle;
        const existing = stepMap.get(key);
        if (existing === undefined) {
          stepMap.set(key, { caseId: item.caseId, stepTitle, flakyItems: 1, firstFlakyAt: at, lastFlakyAt: at });
        } else {
          existing.flakyItems += 1;
          if (at !== null) {
            if (existing.firstFlakyAt === null || at < existing.firstFlakyAt) existing.firstFlakyAt = at;
            if (existing.lastFlakyAt === null || at > existing.lastFlakyAt) existing.lastFlakyAt = at;
          }
        }
      }
    }
    // 榜只列「真的 flaky 过」的用例（没 flaky 的用例进榜等于噪音）
    const cases: FlakyCaseStat[] = [...caseMap.values()]
      .filter((stat) => stat.flakyItems > 0)
      .map((stat) => ({
        caseId: stat.caseId,
        runs: stat.runSet.size,
        items: stat.items,
        flakyItems: stat.flakyItems,
        flakyRate: rateOf(stat.flakyItems, stat.items),
        firstFlakyAt: stat.firstFlakyAt,
        lastFlakyAt: stat.lastFlakyAt,
        errorHashes: stat.errorHashes,
      }))
      .sort(compareCaseStats);
    const steps: FlakyStepStat[] = [...stepMap.values()].sort((left, right) => {
      if (right.flakyItems !== left.flakyItems) return right.flakyItems - left.flakyItems;
      if (left.caseId !== right.caseId) return left.caseId < right.caseId ? -1 : 1;
      return left.stepTitle < right.stepTitle ? -1 : left.stepTitle > right.stepTitle ? 1 : 0;
    });

    const windowItems = runIds.reduce((total, id) => total + (totals.get(id)?.items ?? 0), 0);
    const windowFlaky = runIds.reduce((total, id) => total + (totals.get(id)?.flakyItems ?? 0), 0);
    const runItems = runRepo.listAllRunItems(this.db, runId);
    // 与门禁**同源**（t11 F1）：不再写死 previousFlakyCaseIds=[]，否则 forbidRepeat 场景恒 violated=false，
    // 而 run 已被门禁判 failed —— 详情页「未超预算」与 run.status 自相矛盾。
    const budget = this.budgetForRun(run, runItems);

    return {
      runId,
      scope: {
        kind: run.kind === 'case' ? 'case' : 'suite',
        caseId: run.caseId,
        suiteId: run.suiteId,
      },
      window,
      runsConsidered: runIds.length,
      items: windowItems,
      flakyItems: windowFlaky,
      flakyRate: rateOf(windowFlaky, windowItems),
      runFlakyItems: runItems
        .filter((item) => item.outcome === 'flaky')
        .map((item) => ({
          itemKey: item.itemKey,
          caseId: item.caseId,
          rowIndex: item.rowIndex,
          title: item.title,
          errorHashes: errorHashesOf(item.attempts as unknown as AttemptLike[]),
          stepTitles: failedStepTitlesOf(item.attempts as unknown as AttemptLike[]),
        })),
      budget,
      cases,
      steps,
      generatedAt: new Date().toISOString(),
    };
  }

  /** 某用例的 flaky 历史（逐 run 一行 + 汇总） */
  historyForCase(caseId: string, window: number = FLAKY_WINDOW_DEFAULT): FlakyHistory {
    const runs = flakyRepo.listRecentTerminalRunsForCase(this.db, caseId, window);
    const runIds = runs.map((item) => item.id);
    const totals = new Map(flakyRepo.totalsForRuns(this.db, runIds).map((row) => [row.runId, row]));
    const items = flakyRepo.listFlakyItemsForRuns(this.db, runIds).filter((item) => item.caseId === caseId);
    const byRun = new Map<string, { caseIds: string[]; errorHashes: string[] }>();
    for (const item of items) {
      const bucket = byRun.get(item.runId) ?? { caseIds: [], errorHashes: [] };
      if (!bucket.caseIds.includes(item.caseId)) bucket.caseIds.push(item.caseId);
      for (const hash of errorHashesOf(parseAttempts(item.attemptsJson))) {
        if (!bucket.errorHashes.includes(hash)) bucket.errorHashes.push(hash);
      }
      byRun.set(item.runId, bucket);
    }
    const entries: FlakyHistoryEntry[] = runs.map((run) => {
      const total = totals.get(run.id);
      const bucket = byRun.get(run.id);
      const flakyItems = total?.flakyItems ?? 0;
      const itemCount = total?.items ?? 0;
      return {
        runId: run.id,
        requestedAt: run.requestedAt,
        finishedAt: run.finishedAt,
        status: run.status,
        items: itemCount,
        flakyItems,
        flakyRate: rateOf(flakyItems, itemCount),
        caseIds: bucket?.caseIds ?? [],
        errorHashes: bucket?.errorHashes ?? [],
      };
    });
    const totalItems = entries.reduce((sum, entry) => sum + entry.items, 0);
    const totalFlaky = entries.reduce((sum, entry) => sum + entry.flakyItems, 0);
    const flakyEntries = entries.filter((entry) => entry.flakyItems > 0);
    return {
      caseId,
      window,
      totals: {
        runs: entries.length,
        items: totalItems,
        flakyItems: totalFlaky,
        flakyRate: rateOf(totalFlaky, totalItems),
        firstFlakyAt: flakyEntries.length === 0 ? null : flakyEntries[flakyEntries.length - 1]!.finishedAt,
        lastFlakyAt: flakyEntries.length === 0 ? null : flakyEntries[0]!.finishedAt,
      },
      entries,
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * 预算门禁的「上一次」一侧：**逐用例**回溯「该用例最近一次出现的终态运行是否 flaky」。
   *
   * 为什么不能只看「同目标最近一次终态 run」（t11 F2）：分片批里那个 run 通常是**兄弟分片**，
   * 与本次成员互不相交 → repeats 恒空，forbidRepeat 在分片下形同虚设。
   * 因此这里按用例回溯，并排除「本次 + 同批兄弟分片」（同一批不该互相当基准）。
   */
  previousFlakyCaseIdsForRun(runId: string, currentFlakyCaseIds?: readonly string[]): string[] {
    const stored = runRepo.getStoredRun(this.db, runId);
    if (stored === null) return [];
    // 门禁在 finalize **之前**判定，此刻本次的 run_items 还没入库 —— 必须由调用方传「本次 flaky 的用例」；
    // summary 在终态之后调用，读库即可（不传参走 DB）。
    const flakyCaseIds = currentFlakyCaseIds === undefined
      ? flakyRepo.listFlakyCaseIdsForRun(this.db, runId)
      : [...new Set(currentFlakyCaseIds)];
    if (flakyCaseIds.length === 0) return [];
    const excluded = [runId, ...this.batchShardRunIds(stored.run)];
    const repeats: string[] = [];
    for (const caseId of flakyCaseIds) {
      const previous = flakyRepo.previousAppearanceForCase(this.db, caseId, excluded);
      if (previous !== null && previous.flaky) repeats.push(caseId);
    }
    return repeats;
  }

  /** 同批的其它分片 run（同目标 + 同 shard.total，且 current 不同）；非分片 run 返回空 */
  private batchShardRunIds(run: Run): string[] {
    const shard = run.options.shard;
    if (shard === undefined || shard === null || shard.total <= 1) return [];
    const target =
      run.kind === 'case' && run.caseId !== null
        ? ({ kind: 'case', caseId: run.caseId } as const)
        : run.suiteId !== null
          ? ({ kind: 'suite', suiteId: run.suiteId } as const)
          : null;
    if (target === null) return [];
    return runRepo
      .listShardBatchRuns(this.db, target, shard.total, run.id)
      .filter((sibling) => {
        const siblingShard = sibling.options.shard;
        return siblingShard !== undefined && siblingShard !== null && siblingShard.current !== shard.current;
      })
      .map((sibling) => sibling.id);
  }

  /**
   * 某次运行的预算判定（**与门禁同源**，t11 F1）。
   * - run 若已被预算门禁判 failed（error.code=FLAKY_BUDGET_EXCEEDED），直接复述门禁当时的结论
   *   （detail 里带着全部判据）—— 事后重算会因「又跑了几次」而漂移，详情页就会说「没超预算」而 status=failed；
   * - 否则按同一函数、同一口径实时判定（含逐用例的 forbidRepeat 一侧）。
   */
  budgetForRun(run: Run, runItems: readonly RunItem[]): FlakyBudgetEvaluation {
    const flakyItems = runItems.filter((item) => item.outcome === 'flaky');
    const runError = run.error;
    const detail = runError !== null && runError.code === FLAKY_BUDGET_EXCEEDED_CODE ? asRecord(runError.detail) : null;
    if (detail !== null) {
      const reasons = Array.isArray(detail['reasons'])
        ? (detail['reasons'] as unknown[]).filter((item): item is string => typeof item === 'string')
        : [];
      const maxRate = typeof detail['maxRate'] === 'number' ? detail['maxRate'] : null;
      const rate = typeof detail['rate'] === 'number' ? detail['rate'] : rateOf(flakyItems.length, runItems.length);
      return {
        maxRate,
        forbidRepeat: detail['forbidRepeat'] === true,
        rate,
        items: typeof detail['items'] === 'number' ? detail['items'] : runItems.length,
        flakyItems: typeof detail['flakyItems'] === 'number' ? detail['flakyItems'] : flakyItems.length,
        violateRate: maxRate !== null && rate > maxRate,
        repeats: Array.isArray(detail['repeats'])
          ? (detail['repeats'] as unknown[]).filter((item): item is string => typeof item === 'string')
          : [],
        violated: true,
        reasons: reasons.length > 0 ? reasons : [runError?.message ?? 'flaky 预算超限'],
      };
    }
    return evaluateFlakyBudget({
      budget: run.options.flakyBudget,
      items: runItems.length,
      flakyItems: flakyItems.length,
      flakyCaseIds: [...new Set(flakyItems.map((item) => item.caseId))],
      previousFlakyCaseIds: this.previousFlakyCaseIdsForRun(run.id),
    });
  }

  /** 运行选项里的预算（缺省两项都不设：与 P0 行为一致） */
  static budgetOf(options: RunOptions): FlakyBudget | null {
    return options.flakyBudget ?? null;
  }
}

/** 供运行诊断使用：把 flaky 明细压成一行人类可读的句子 */
export function describeFlakyItems(items: readonly RunItem[]): string {
  const flaky = items.filter((item) => item.outcome === 'flaky');
  if (flaky.length === 0) return '';
  const preview = flaky.slice(0, 10).map((item) => item.itemKey).join('、');
  return '本次 flaky ' + flaky.length + ' 项：' + preview + (flaky.length > 10 ? '…' : '');
}
