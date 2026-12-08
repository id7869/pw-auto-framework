/**
 * 择跑编排（plan §4.5「择跑：last-failed / grep / only-changed」）。
 *
 * 口径（三条，别改；t27 起全部由 api 自己完成，**不再把择跑透传给官方 CLI**）：
 * 1) lastFailed **框架自持**：读本框架 SQLite 里「同目标最近一次已结束运行」的失败项，
 *    不读官方 last-run 缓存文件（那份缓存跨机器/跨工作区就失效，等于把择跑建在沙子上）；
 * 2) grep **只在 api 侧过滤**（用例名 + tags）：api 是逐用例调引擎的，官方 --grep 只匹配测试标题，
 *    再把 selection 透传给引擎会二次过滤 —— tag-only 命中或带锚点的表达式会在引擎里选 0 项，
 *    直接 ENGINE_ERROR（t10 评审 S2）。所以逐调用不再带 grep，api 筛完即可；
 * 3) changed 是**框架级语义**：用例快照自上次终态运行以来是否变化（快照指纹比较），
 *    **不依赖 git 与官方 --only-changed**。官方那个 flag 按 git 变更文件选测试，而本框架的 spec
 *    是 api 动态生成的（落在 .data/runs，通常被 .gitignore）→ 官方会选 0 个用例，
 *    要么 ENGINE_ERROR、要么「0 用例静默通过」，两种都比明确拒绝更糟（t10 评审 S1）。
 *
 * 纪律：
 * - 默认值只从 contracts 的 resolveSelection 取（本文件不写第二份默认值）；
 * - 子集**必须可解释**：每条择跑都产 notes（进 run.diagnostics.warnings），报告上要能直接看出
 *   「这次只跑了一半」，不允许把子集运行伪装成全量绿；
 * - 空子集不静默降级成全量：宁可 422 说清楚「没得跑」，也不偷偷跑全量（那是最贵的欺骗）。
 */

import type { DatabaseSync } from 'node:sqlite';
import { resolveSelection, type CreateRunRequest, type RunOptions, type SelectionMode } from '@pw-auto/contracts';
import { AppError } from '../errors.ts';
import * as runRepo from '../repositories/runs.ts';
import type { RunCaseSnapshot, RunSnapshot } from '../snapshot.ts';
import { jsonText, sha256Hex } from '../utils.ts';

/** 择跑的规范取值（contracts 的 resolveSelection 原样透出，便于调用方打印/断言） */
export interface ResolvedSelection {
  mode: SelectionMode;
  grep: string | null;
  since: string | null;
}

export interface SelectionPlan extends ResolvedSelection {
  /** 保留的用例 id（null = 不做用例级择跑，全量） */
  keepCaseIds: string[] | null;
  /**
   * 逐用例保留的数据行下标（null = 不做行级择跑）。
   * 键缺失 = 该用例整跑（行级信息只对 lastFailed 且失败项带 rowIndex 时才有意义）。
   */
  keepRows: Map<string, number[]> | null;
  /** 人类可读的择跑说明（进 run.diagnostics.warnings；报告直接能看出「只跑了失败项」） */
  notes: string[];
}

export interface PlanSelectionInput {
  db: DatabaseSync;
  snapshot: RunSnapshot;
  options: RunOptions;
  target: CreateRunRequest['target'];
  /** 本次请求显式绑定的数据集（与上次运行比对：换数据集后行号不再对应，必须提醒） */
  datasetId?: string | null;
}

function casesOf(snapshot: RunSnapshot): RunCaseSnapshot[] {
  if (snapshot.kind === 'case') return snapshot.case === null ? [] : [snapshot.case];
  return snapshot.suite === null ? [] : snapshot.suite.cases;
}

/** 失败项的可读标签（run_item.itemKey 自带 rowIndex 信息，直接用，不二次编码） */
function failedLabelOf(item: { itemKey: string; caseId: string; rowIndex: number | null }): string {
  return item.rowIndex === null ? item.caseId : `${item.caseId}#row:${item.rowIndex}`;
}

/**
 * lastFailed：从「同目标最近一次已结束运行」的失败项生成子集。
 * - 没有任何历史运行 → 422（没得参考，不许假装全量就是 lastFailed）；
 * - 上次全绿（0 个失败项）→ 422（明确「无可执行子集」，而不是偷偷跑全量）。
 */
function planLastFailed(input: PlanSelectionInput): SelectionPlan {
  const previous = runRepo.findLatestTerminalRunForTarget(input.db, input.target);
  if (previous === null) {
    throw new AppError(
      'VALIDATION_FAILED',
      'selection.mode=lastFailed 需要一次历史运行：该目标下还没有已结束（passed/failed/error/cancelled）的运行记录。请先全量跑一次，或改用 selection.mode=all',
      [{ path: 'options.selection.mode', message: '没有可参考的上次运行' }],
    );
  }
  const failed = runRepo
    .listAllRunItems(input.db, previous.id)
    .filter((item) => item.outcome === 'unexpected');
  if (failed.length === 0) {
    throw new AppError(
      'VALIDATION_FAILED',
      `上次运行 ${previous.id} 没有失败项（全绿）：selection.mode=lastFailed 没有可执行子集，请改用 selection.mode=all`,
      [{ path: 'options.selection.mode', message: `${previous.id} 无失败项` }],
    );
  }

  const snapshotCases = casesOf(input.snapshot);
  const known = new Map(snapshotCases.map((item) => [item.caseId, item]));
  const keepCaseIds: string[] = [];
  const keepRows = new Map<string, number[]>();
  /** 失败项没带行号 = 整个用例失败（含 code 模式/无数据集），这种用例所有行都要跑 */
  const wholeCase = new Set<string>();
  const dropped: string[] = [];

  for (const item of failed) {
    if (!known.has(item.caseId)) {
      if (!dropped.includes(item.caseId)) dropped.push(item.caseId);
      continue;
    }
    if (!keepCaseIds.includes(item.caseId)) keepCaseIds.push(item.caseId);
    if (item.rowIndex === null) {
      wholeCase.add(item.caseId);
      continue;
    }
    const rows = keepRows.get(item.caseId) ?? [];
    if (!rows.includes(item.rowIndex)) rows.push(item.rowIndex);
    keepRows.set(item.caseId, rows);
  }
  for (const caseId of wholeCase) keepRows.delete(caseId);

  // 行级子集要按「当前快照里还存在的行」收口：失败行已被停用/删除 → 该用例没得跑
  if (keepRows.size > 0) {
    for (const [caseId, rows] of [...keepRows.entries()]) {
      const caseSnapshot = known.get(caseId);
      const available = caseSnapshot?.dataset?.rows.map((row) => row.rowIndex) ?? [];
      const kept = rows.filter((row) => available.includes(row)).sort((left, right) => left - right);
      if (kept.length === 0) {
        keepRows.delete(caseId);
        const index = keepCaseIds.indexOf(caseId);
        if (index >= 0) keepCaseIds.splice(index, 1);
        dropped.push(caseId);
        continue;
      }
      keepRows.set(caseId, kept);
    }
  }

  if (keepCaseIds.length === 0) {
    throw new AppError(
      'VALIDATION_FAILED',
      `selection.mode=lastFailed 生成的空子集：上次运行 ${previous.id} 的失败用例已被删除，或失败数据行已从数据集移除（${dropped.join('、') || '无'}）。请改用 selection.mode=all`,
      [{ path: 'options.selection.mode', message: '失败用例/数据行已不存在' }],
    );
  }

  // 行号只在同一个数据集里有意义：换了数据集还按旧 rowIndex 选行 = 选了别的数据（静默错跑）
  const datasetChanged =
    previous.datasetId !== null && previous.datasetId !== (input.datasetId ?? null);
  const itemCount = keepRows.size === 0
    ? keepCaseIds.length
    : keepCaseIds.reduce((total, caseId) => total + (keepRows.get(caseId)?.length ?? 1), 0);

  return {
    mode: 'lastFailed',
    grep: null,
    since: null,
    keepCaseIds,
    keepRows: keepRows.size === 0 ? null : keepRows,
    notes: [
      `本次择跑：lastFailed（依据上次运行 ${previous.id} 的 ${failed.length} 个失败项：${failed.slice(0, 10).map(failedLabelOf).join('、')}${failed.length > 10 ? '…' : ''}）`,
      `**只跑了上次失败的子集**：${keepCaseIds.length} 个用例 / ${itemCount} 项 —— 这不是全量回归，未跑到的用例不能当通过`,
      ...(dropped.length === 0 ? [] : [`上次失败但这些用例/行已不存在，本次跳过：${dropped.join('、')}`]),
      ...(datasetChanged
        ? [
            `注意：上次运行用的是数据集 ${previous.datasetId ?? '（无）'}，本次为 ${input.datasetId ?? '（无）'}；行级子集按 rowIndex 对齐，换数据集后请核对是否仍指向同一批数据（不符请改用 mode=all）`,
          ]
        : []),
    ],
  };
}

/**
 * grep：**api 独占**的过滤（用例名 + tags），逐调用不再把 grep 透传给引擎。
 * - 非法正则直接 422（官方 CLI 会以语法错误退出，早拦一次比跑一趟再报错省得多）；
 * - 命中口径 = 用例名 或 任一 tag（官方 --grep 只看标题，tag 命中在官方那边是匹配不上的 —— 这正是 S2 的根因）；
 * - 一个都不匹配 → 422（提示改表达式），不静默跑全量。
 */
function planGrep(input: PlanSelectionInput, grep: string): SelectionPlan {
  let pattern: RegExp;
  try {
    pattern = new RegExp(grep);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new AppError('VALIDATION_FAILED', `selection.grep 不是合法正则：${message}`, [
      { path: 'options.selection.grep', message },
    ]);
  }
  const snapshotCases = casesOf(input.snapshot);
  const matched = snapshotCases.filter(
    (item) => pattern.test(item.name) || item.tags.some((tag) => pattern.test(tag)),
  );
  if (matched.length === 0) {
    throw new AppError(
      'VALIDATION_FAILED',
      `selection.grep=${grep} 没有匹配到任何用例（api 侧按用例名与 tags 预筛）。请检查表达式，或改用 selection.mode=all`,
      [{ path: 'options.selection.grep', message: '未匹配任何用例' }],
    );
  }
  return {
    mode: 'grep',
    grep,
    since: null,
    keepCaseIds: matched.map((item) => item.caseId),
    keepRows: null,
    notes: [
      `本次择跑：grep（api 侧按用例名 + tags 过滤，逐调用不再透传 --grep）：${matched.length}/${snapshotCases.length} 个用例进入执行（${matched
        .slice(0, 10)
        .map((item) => item.name)
        .join('、')}${matched.length > 10 ? '…' : ''}）`,
      '**只跑了 grep 命中的子集** —— 未命中的用例本次没有执行，不能当通过',
    ],
  };
}

/**
 * 用例快照指纹（changed 的判据）：只取**影响执行结果**的字段。
 * 刻意不算 name/description：改名不改变执行行为，算进去只会产生无意义的「变化」子集。
 */
function caseSnapshotHash(caseSnapshot: RunCaseSnapshot): string {
  return sha256Hex(
    jsonText({
      mode: caseSnapshot.mode,
      steps: caseSnapshot.steps,
      code: caseSnapshot.code,
      tags: caseSnapshot.tags,
      config: caseSnapshot.config ?? null,
      dataset:
        caseSnapshot.dataset === null
          ? null
          : { columns: caseSnapshot.dataset.columns, rows: caseSnapshot.dataset.rows },
      // 语义闭包会内联成步骤 → 也算快照的一部分
      semantics: caseSnapshot.semantics ?? [],
      structureBaseline: caseSnapshot.structureBaseline === true,
    }),
  );
}

/**
 * changed：**框架级语义** —— 「用例快照自上次终态运行以来是否变化」。
 *
 * 与官方 --only-changed 的差异（必须写清，勿混）：
 * - 官方按 **git 变更文件** 选测试；本框架的 spec 是 api 动态生成的（<dataDir>/runs，通常被 .gitignore），
 *   官方选择器会选 0 个用例 → 既可能出现 ENGINE_ERROR，也可能「0 用例静默通过」（t10 评审 S1）；
 * - 本实现按 **用例快照指纹**（steps/code/tags/config/dataset/semantics/structureBaseline）比较，
 *   语义粒度是「用例」而不是「文件」，也不关心 git。
 *
 * since：框架级语义下没有 git 基线可依 —— 显式传了就 422 说明，绝不静默忽略（不让「传了不生效」）。
 */
function planChanged(input: PlanSelectionInput, since: string | null): SelectionPlan {
  if (since !== null) {
    throw new AppError(
      'VALIDATION_FAILED',
      'selection.mode=changed 已改为**框架级快照语义**（比较「用例快照自上次终态运行以来是否变化」），不再依赖 git 与官方 --only-changed，因此 selection.since 无从生效。请去掉 since 重试；若要「按 git 变更文件」选测试，请改用 selection.mode=lastFailed 或 all',
      [{ path: 'options.selection.since', message: 'changed 为框架级语义，不支持 since' }],
    );
  }
  const previous = runRepo.findLatestTerminalRunForTarget(input.db, input.target);
  if (previous === null) {
    throw new AppError(
      'VALIDATION_FAILED',
      'selection.mode=changed 需要一个比较基准：该目标下还没有已结束的运行记录。请先用 selection.mode=all 跑一次，或直接改用 selection.mode=all',
      [{ path: 'options.selection.mode', message: '没有可比较的历史运行' }],
    );
  }
  const previousStored = runRepo.getStoredRun(input.db, previous.id);
  const previousHashes = new Map<string, string>();
  for (const caseSnapshot of previousStored === null ? [] : casesOf(previousStored.snapshot)) {
    previousHashes.set(caseSnapshot.caseId, caseSnapshotHash(caseSnapshot));
  }

  const currentCases = casesOf(input.snapshot);
  const changedCases = currentCases.filter((item) => previousHashes.get(item.caseId) !== caseSnapshotHash(item));
  if (changedCases.length === 0) {
    throw new AppError(
      'VALIDATION_FAILED',
      `本次用例快照与基准运行 ${previous.id} 完全一致（${currentCases.length} 个用例都未变化）：selection.mode=changed 没有可执行子集，请改用 selection.mode=all（或先改用例步骤/数据行）`,
      [{ path: 'options.selection.mode', message: '没有快照变化的用例' }],
    );
  }
  const added = changedCases.filter((item) => !previousHashes.has(item.caseId)).map((item) => item.caseId);
  return {
    mode: 'changed',
    grep: null,
    since: null,
    keepCaseIds: changedCases.map((item) => item.caseId),
    keepRows: null,
    notes: [
      `本次择跑：changed（框架级快照比较；基准运行 ${previous.id}）：${changedCases.length}/${currentCases.length} 个用例的快照发生变化（${changedCases
        .slice(0, 10)
        .map((item) => item.name)
        .join('、')}${changedCases.length > 10 ? '…' : ''}）`,
      ...(added.length === 0
        ? []
        : [`其中 ${added.length} 个用例在上次运行里不存在（视为新增变化）：${added.slice(0, 10).join('、')}`]),
      '与官方 --only-changed 的差异：官方按 **git 变更文件** 选测试；本框架 spec 由 api 动态生成（通常在 .gitignore 的 .data 下），官方会选 0 项，故改为按 **用例快照指纹** 判定（粒度是「用例」不是「文件」）',
      '**只跑了快照变化的子集** —— 未变化的用例本次没有执行，不能当通过',
    ],
  };
}

/** 解析择跑并算出可执行子集（lastFailed 会读库；grep/changed 只做前置判定） */
export function planSelection(input: PlanSelectionInput): SelectionPlan {
  const selection = resolveSelection(input.options.selection);
  switch (selection.mode) {
    case 'lastFailed':
      return planLastFailed(input);
    case 'grep':
      // schema 已保证 grep 必填（contracts 的跨字段收紧），这里只做类型收口
      return planGrep(input, selection.grep ?? '');
    case 'changed':
      return planChanged(input, selection.since);
    case 'all':
    default:
      return { mode: 'all', grep: null, since: null, keepCaseIds: null, keepRows: null, notes: [] };
  }
}

/** 把用例裁剪到择跑子集（行级子集同时裁剪 dataset.rows；快照其余字段逐字节保留） */
function selectCase(caseSnapshot: RunCaseSnapshot, plan: SelectionPlan): RunCaseSnapshot {
  if (plan.keepRows === null) return caseSnapshot;
  const rows = plan.keepRows.get(caseSnapshot.caseId);
  if (rows === undefined || caseSnapshot.dataset === null) return caseSnapshot;
  return {
    ...caseSnapshot,
    dataset: {
      ...caseSnapshot.dataset,
      rows: caseSnapshot.dataset.rows.filter((row) => rows.includes(row.rowIndex)),
    },
  };
}

/**
 * 应用择跑子集到运行快照。
 * 纪律：只有 plan 明确要求才裁剪；all/changed 原样返回（对象引用都不换，保证与 P0 行为逐字节一致）。
 */
export function applySelection(snapshot: RunSnapshot, plan: SelectionPlan): RunSnapshot {
  if (plan.keepCaseIds === null && plan.keepRows === null) return snapshot;
  const keep = plan.keepCaseIds === null ? null : new Set(plan.keepCaseIds);
  if (snapshot.kind === 'case') {
    if (snapshot.case === null) return snapshot;
    if (keep !== null && !keep.has(snapshot.case.caseId)) return { ...snapshot, case: null };
    return { ...snapshot, case: selectCase(snapshot.case, plan) };
  }
  if (snapshot.suite === null) return snapshot;
  const cases = snapshot.suite.cases
    .filter((item) => keep === null || keep.has(item.caseId))
    .map((item) => selectCase(item, plan));
  return { ...snapshot, suite: { ...snapshot.suite, cases } };
}
