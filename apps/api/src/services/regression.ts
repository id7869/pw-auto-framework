/**
 * 回归服务：基线（Baseline）与对比（Comparison）。
 * 契约：docs/api-contract.md §6。归一化规则由 @pw-auto/contracts 的纯函数实现（唯一来源）。
 *
 * 声明纪律：`change`/`verdict` 是胶水层计算，响应必须带 `summary.verdictBasis: "computed"`；
 * `attribution` 只是**确定性规则推导**（基于错误哈希/结果集合），不冒充 AI 归因。
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  CHANNEL_EXHAUSTED_MESSAGE,
  ESCALATION_CHANNELS,
  HEAL_ESCALATION_REQUIRED_MESSAGE,
  computeComparisonChange,
  escalationRoundOf,
  isTerminalRunStatus,
  nextEscalationChannel,
  resolveEscalationOptions,
  summarizeComparison,
  type Baseline,
  type BaselineListQuery,
  type BaselineScope,
  type AttributionConfidence,
  type ComparisonChange,
  type ComparisonDetail,
  type ComparisonItem,
  type ComparisonListQuery,
  type CreateBaselineRequest,
  type CreateComparisonRequest,
  type FailureCategory,
  type ItemOutcome,
  type ErrorDetail,
  type EscalationChannel,
  type EscalationDecision,
  type EscalationOptions,
  type EscalationRequest,
  type Page,
  type Run,
  type RunEscalation,
  type RunItem,
} from '@pw-auto/contracts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { writeAudit } from '../repositories/audit.ts';
import * as baselineRepo from '../repositories/baselines.ts';
import * as comparisonRepo from '../repositories/comparisons.ts';
import * as runRepo from '../repositories/runs.ts';
import { isoNow } from '../utils.ts';

export interface ComparisonItemPage {
  comparison: import('@pw-auto/contracts').Comparison;
  items: ComparisonItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

function scopeOfRun(run: import('@pw-auto/contracts').Run): { scope: BaselineScope; scopeId: string } | null {
  if (run.kind === 'case' && run.caseId) return { scope: 'case', scopeId: run.caseId };
  if (run.kind === 'suite' && run.suiteId) return { scope: 'suite', scopeId: run.suiteId };
  return null;
}

function lastErrorHash(item: RunItem | undefined): string | null {
  if (!item) return null;
  const attempts = item.attempts;
  const last = attempts[attempts.length - 1];
  if (!last) return null;
  return last.errorHash === '' ? null : last.errorHash;
}

 /**
 * 失败原因分类（PRD R3.5）：只使用官方证据链（errorLocation/errors[] → steps[] → attachments[] → stdout/stderr）
 * 做**规则推断**，输出 failureCategory + confidence + evidence[]；不改写官方原文，不做 AI 猜测。
 *
 * 规则优先级：环境/网络/导航（基础设施类） > 定位器 > 断言 > 超时 > 数据 > unknown。
 * 说明：官方 locator 超时错误同时含 "Timeout" 与 "Waiting for locator"，因此 locator 必须先于 timeout 判定。
 */
interface FailureClassification {
  category: FailureCategory;
  confidence: AttributionConfidence;
  evidence: string[];
}

function firstFailingAttempt(item: RunItem | undefined): RunItem['attempts'][number] | undefined {
  if (!item) return undefined;
  const failed = item.attempts.find((attempt) => attempt.error !== null || attempt.status === 'failed' || attempt.status === 'timedOut');
  if (failed) return failed;
  return item.attempts[item.attempts.length - 1];
}

function firstFailedStepTitle(steps: readonly { title: string; error: string | null; steps?: unknown }[]): string | null {
  for (const step of steps) {
    if (step.error !== null && step.error !== '') return step.title;
    const nested = Array.isArray(step.steps) ? (step.steps as { title: string; error: string | null }[]) : [];
    const found = firstFailedStepTitle(nested);
    if (found !== null) return found;
  }
  return null;
}

function clipEvidence(text: string, maxLength = 200): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length <= maxLength ? oneLine : `${oneLine.slice(0, maxLength)}…`;
}

function classifyFailure(item: RunItem | undefined): FailureClassification {
  const attempt = firstFailingAttempt(item);
  if (!attempt) {
    return { category: 'unknown', confidence: 'low', evidence: ['该项无可用 attempt 记录（官方报告缺失失败明细）'] };
  }

  const message = attempt.error?.message ?? '';
  const lower = message.toLowerCase();
  const evidence: string[] = [];
  if (message !== '') evidence.push(`官方 error.message：${clipEvidence(message)}`);
  if (attempt.error?.location) {
    const location = attempt.error.location;
    evidence.push(`官方 errorLocation：${location.file}:${location.line}:${location.column}`);
  }
  if (attempt.errors && attempt.errors.length > 1) {
    evidence.push(`官方 errors[] 共 ${attempt.errors.length} 条（首个失败见 error.message）`);
  }
  const failedStep = firstFailedStepTitle(attempt.steps);
  if (failedStep !== null) evidence.push(`官方 steps[] 首个失败步骤：${failedStep}`);
  if (attempt.attachments.length > 0) {
    evidence.push(
      `官方 attachments：${attempt.attachments.map((attachment) => `${attachment.name} (${attachment.contentType})`).join('、')}`,
    );
  }
  evidence.push(`attempt #${attempt.attempt} 状态=${attempt.status}，outcome=${item?.outcome ?? 'unknown'}`);

  const matched = (label: string, pattern: RegExp): FailureClassification => ({
    category: label as FailureCategory,
    confidence: attempt.error?.location !== undefined || failedStep !== null ? 'high' : 'medium',
    evidence: [`归因依据：官方 error.message 命中 /${pattern.source}/`, ...evidence],
  });

  if (/executable doesn't exist|browserType\.launch|host system is missing dependencies|target (page, context or browser )?closed|browser has been closed|failed to launch|enoent|eacces|spawn /.test(lower)) {
    return matched('environment_error', /executable doesn't exist|browserType\.launch|spawn /);
  }
  if (/net::err_|err_connection|err_name_not_resolved|err_internet_disconnected|socket hang up/.test(lower)) {
    return matched('network_error', /net::err_|err_connection/);
  }
  if (/page\.goto|navigation|navigating to|ns_binding_aborted|frame was detached/.test(lower)) {
    return matched('navigation_error', /page\.goto|navigation/);
  }
  if (/waiting for locator|locator resolved to 0 elements|strict mode violation|element is not (visible|enabled|editable|stable)|no element found|intercepts pointer events/.test(lower)) {
    return matched('locator_not_found', /waiting for locator|locator resolved to 0 elements|strict mode violation/);
  }
  if (/expected:|received:|tohavetext|tobevisible|tohavevalue|tohaveurl|tohavetitle|expect\(/.test(lower)) {
    return matched('assertion_mismatch', /expected:|tohavetext|tobevisible|expect\(/);
  }
  if (/timeout|timed out|exceeded/.test(lower)) {
    return { category: 'timeout', confidence: 'medium', evidence: ['归因依据：官方 error.message 命中 /timeout|timed out|exceeded/', ...evidence] };
  }
  if (/unknown column|invalid_dataset|empty_dataset|数据列|\{\{/.test(lower)) {
    return matched('data_error', /unknown column|invalid_dataset|empty_dataset|数据列/);
  }
  return {
    category: 'unknown',
    confidence: 'low',
    evidence: ['归因依据：官方错误文本未命中任何已文档化失败模式（PRD R3-EX6 无法归因）', ...evidence],
  };
}

function attributionFor(input: {
  change: ComparisonChange;
  baseOutcome: ItemOutcome;
  targetOutcome: ItemOutcome;
  errorChanged: boolean;
  baseErrorHash: string | null;
  targetErrorHash: string | null;
  targetItem: RunItem | undefined;
}): ComparisonItem['attribution'] {
  const hashEvidence: string[] = [];
  if (input.errorChanged) {
    hashEvidence.push(`错误哈希变化：${input.baseErrorHash ?? '无'} → ${input.targetErrorHash ?? '无'}`);
  } else if (input.targetErrorHash !== null) {
    hashEvidence.push(`错误哈希未变：${input.targetErrorHash}`);
  }

  // 失败类变化：附加 PRD R3.5 失败原因分类（官方证据规则推断，非 AI / 非官方结论）
  const failureLike: ComparisonChange[] = ['newly_failed', 'still_failed', 'became_flaky', 'flaky'];
  const classification: FailureClassification | null = failureLike.includes(input.change)
    ? classifyFailure(input.targetItem)
    : null;

  const withFailure = (category: string, confidence: AttributionConfidence, extra: string[]): ComparisonItem['attribution'] => ({
    category,
    failureCategory: classification?.category ?? null,
    confidence: classification?.category === 'unknown' ? 'low' : classification?.confidence ?? confidence,
    evidence: [...extra, ...hashEvidence, ...(classification ? classification.evidence : [])],
  });

  switch (input.change) {
    case 'newly_failed':
      return withFailure('new_failure', 'high', ['基线为通过、本次为失败（回归变化）']);
    case 'still_failed':
      return withFailure(
        input.errorChanged ? 'failure_error_changed' : 'failure_recurred_same_error',
        input.errorChanged ? 'medium' : 'high',
        [input.errorChanged ? '两次运行均失败且错误信息不同（可能为不同缺陷）' : '两次运行均失败且错误信息一致（同一缺陷复发）'],
      );
    case 'became_flaky':
      return withFailure('flaky_introduced', 'medium', ['基线稳定通过、本次出现 flaky（官方 flaky 语义）']);
    case 'flaky':
      return withFailure('flaky', 'medium', ['本次运行内存在重试后通过（官方 flaky 语义）']);
    case 'newly_passed':
      return {
        category: 'fixed',
        failureCategory: null,
        confidence: 'high',
        evidence: ['基线为失败、本次为通过（回归变化）', ...hashEvidence],
      };
    case 'missing_item':
      return {
        category: 'item_missing',
        failureCategory: null,
        confidence: 'high',
        evidence: ['本次运行缺少该 itemKey（用例/数据集行可能被删除或过滤）'],
      };
    case 'new_item':
      return {
        category: 'item_added',
        failureCategory: null,
        confidence: 'high',
        evidence: ['基线中没有该 itemKey（新增用例或新增数据行）'],
      };
    case 'skipped':
      return {
        category: 'skipped',
        failureCategory: null,
        confidence: 'medium',
        evidence: ['本次该项被跳过（官方 skipped 语义）'],
      };
    default:
      return null;
  }
}

export class BaselineService {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  list(query: BaselineListQuery): Page<Baseline> {
    return baselineRepo.listBaselines(this.db, query);
  }

  get(id: string): Baseline {
    const found = baselineRepo.getBaselineById(this.db, id);
    if (!found) throw new AppError('NOT_FOUND', `基线不存在：${id}`);
    return found;
  }

  create(input: CreateBaselineRequest, actor: string): Baseline {
    const run = runRepo.getRunById(this.db, input.runId);
    if (!run) throw new AppError('NOT_FOUND', `运行不存在：${input.runId}`);

    const runScope = scopeOfRun(run);
    if (!runScope || runScope.scope !== input.scope || runScope.scopeId !== input.scopeId) {
      throw new AppError(
        'BASELINE_SCOPE_MISMATCH',
        `运行与被设基线的 scope 不一致：运行是 ${runScope ? `${runScope.scope}:${runScope.scopeId}` : run.kind}，请求是 ${input.scope}:${input.scopeId}`,
      );
    }
    if (run.status !== 'passed') {
      throw new AppError(
        'BASELINE_SCOPE_MISMATCH',
        `只有 passed 的运行可设为基线（当前状态：${run.status}）；请先修复失败项并重新运行`,
      );
    }

    const created = baselineRepo.insertBaseline(this.db, {
      scope: input.scope,
      scopeId: input.scopeId,
      runId: input.runId,
      name: input.name,
      note: input.note ?? null,
      createdBy: input.createdBy,
    });
    writeAudit(this.db, {
      actor,
      action: 'baseline.create',
      target: created.id,
      detail: { scope: created.scope, scopeId: created.scopeId, runId: created.runId },
    });
    return created;
  }

  setDefault(id: string, actor: string): Baseline {
    const current = this.get(id);
    if (current.archivedAt !== null) {
      throw new AppError('VALIDATION_FAILED', '已归档的基线不能再设为默认；请选择未归档的基线', [
        { path: 'baselineId', message: `基线已归档：${id}` },
      ]);
    }
    const updated = baselineRepo.setDefaultBaseline(this.db, id);
    writeAudit(this.db, { actor, action: 'baseline.default', target: id });
    return updated;
  }

  archive(id: string, confirm: boolean | undefined, actor: string): Baseline {
    if (confirm !== true) {
      throw new AppError('CONFIRM_REQUIRED', '归档基线需要显式确认：请在请求体传 {"confirm": true}');
    }
    this.get(id);
    const updated = baselineRepo.archiveBaseline(this.db, id);
    writeAudit(this.db, { actor, action: 'baseline.archive', target: id });
    return updated;
  }
}

export class ComparisonService {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  create(input: CreateComparisonRequest, actor: string): ComparisonDetail {
    const baseline = baselineRepo.getBaselineById(this.db, input.baselineId);
    if (!baseline) throw new AppError('NOT_FOUND', `基线不存在：${input.baselineId}`);
    const baselineRun = runRepo.getRunById(this.db, baseline.runId);
    if (!baselineRun) throw new AppError('NOT_FOUND', `基线引用的运行不存在（可能已被保留策略清理）：${baseline.runId}`);
    const targetRun = runRepo.getRunById(this.db, input.runId);
    if (!targetRun) throw new AppError('NOT_FOUND', `运行不存在：${input.runId}`);

    if (!['passed', 'failed', 'cancelled', 'error'].includes(targetRun.status)) {
      throw new AppError('RUN_NOT_TERMINAL', `运行尚未结束（当前状态：${targetRun.status}），无法对比`);
    }
    const targetScope = scopeOfRun(targetRun);
    if (!targetScope || targetScope.scope !== baseline.scope || targetScope.scopeId !== baseline.scopeId) {
      throw new AppError(
        'COMPARISON_SCOPE_MISMATCH',
        `基线与目标运行 scope 不同：基线 ${baseline.scope}:${baseline.scopeId}，目标 ${targetScope ? `${targetScope.scope}:${targetScope.scopeId}` : targetRun.kind}`,
      );
    }

    const baseItems = new Map(runRepo.listAllRunItems(this.db, baseline.runId).map((item) => [item.itemKey, item]));
    const targetItems = new Map(runRepo.listAllRunItems(this.db, targetRun.id).map((item) => [item.itemKey, item]));
    const baseKinds = runRepo.artifactKindsByItem(this.db, baseline.runId);
    const targetKinds = runRepo.artifactKindsByItem(this.db, targetRun.id);

    const keys = [...new Set([...baseItems.keys(), ...targetItems.keys()])].sort((a, b) => a.localeCompare(b));
    const items: ComparisonItem[] = keys.map((itemKey) => {
      const baseItem = baseItems.get(itemKey);
      const targetItem = targetItems.get(itemKey);
      const baseOutcome: ItemOutcome = baseItem?.outcome ?? 'missing';
      const targetOutcome: ItemOutcome = targetItem?.outcome ?? 'missing';
      const change = computeComparisonChange(baseOutcome, targetOutcome);
      const baseErrorHash = lastErrorHash(baseItem);
      const targetErrorHash = lastErrorHash(targetItem);
      const errorChanged = baseErrorHash !== targetErrorHash;

      const before = baseKinds.get(itemKey) ?? new Set<string>();
      const after = targetKinds.get(itemKey) ?? new Set<string>();
      const addedKinds = [...after].filter((kind) => !before.has(kind)).sort((a, b) => a.localeCompare(b));
      const removedKinds = [...before].filter((kind) => !after.has(kind)).sort((a, b) => a.localeCompare(b));

      const durationDeltaMs =
        baseItem !== undefined && targetItem !== undefined ? targetItem.durationMs - baseItem.durationMs : null;

      return {
        itemKey,
        rowIndex: targetItem?.rowIndex ?? baseItem?.rowIndex ?? null,
        change,
        baseOutcome,
        targetOutcome,
        errorChanged,
        baseErrorHash,
        targetErrorHash,
        durationDeltaMs,
        artifactDelta: { added: addedKinds, removed: removedKinds },
        attribution: attributionFor({
          change,
          baseOutcome,
          targetOutcome,
          errorChanged,
          baseErrorHash,
          targetErrorHash,
          targetItem,
        }),
      };
    });

    const summary = summarizeComparison(items.map((item) => item.change));
    const created = comparisonRepo.insertComparison(this.db, {
      comparison: {
        id: newId('comparison'),
        baselineId: baseline.id,
        baselineRunId: baseline.runId,
        runId: targetRun.id,
        scope: baseline.scope,
        scopeId: baseline.scopeId,
        summary,
        createdAt: isoNow(),
      },
      items,
    });

    writeAudit(this.db, {
      actor,
      action: 'comparison.create',
      target: created.id,
      detail: { verdict: summary.verdict, totals: { total: summary.total, newlyFailed: summary.newly_failed } },
    });

    const page = comparisonRepo.listComparisonItems(this.db, created.id, { limit: 20, order: 'asc' });
    return { comparison: created, items: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore };
  }

  get(id: string, query: { itemsLimit: number; itemsCursor?: string | undefined }): ComparisonDetail {
    const comparison = comparisonRepo.getComparisonById(this.db, id);
    if (!comparison) throw new AppError('NOT_FOUND', `对比不存在：${id}`);
    const page = comparisonRepo.listComparisonItems(this.db, id, {
      limit: query.itemsLimit,
      cursor: query.itemsCursor,
      order: 'asc',
    });
    return { comparison, items: page.items, nextCursor: page.nextCursor, hasMore: page.hasMore };
  }

  list(query: ComparisonListQuery): Page<import('@pw-auto/contracts').Comparison> {
    return comparisonRepo.listComparisons(this.db, query);
  }

  /**
   * 升级门禁的 HTTP 入口（POST /api/v1/runs/{runId}/escalations）。
   *
   * 为什么挂在回归服务上：装配在 services/container.ts，本任务不改容器；
   * 语义上也确实是「失败 → 重跑/修复」闭环的一环（与 baseline/comparison 属同一批回归动作）。
   * 实现是模块级纯函数 requestEscalation(...)，这里只做委托，逻辑不被服务实例绑死。
   */
  requestEscalation(runId: string, input: EscalationRequest, actor: string): EscalationDecision {
    return requestEscalation(this.db, runId, input, actor);
  }
}

// ============================================================================================
// 升级门禁（P0-4 / plan §5 C1「同层连续 2 次失败 → 必须升级通道」、§7 门禁表）
//
// 要挡住的错误做法：同一个断言在同一条通道上无限重试（6 次 run 全 role + 全 TIMEOUT_WAIT）。
// 门禁只有一条规则：同层连续失败到「单轮上限 - 1」次，下一次必须换通道 ——
//   还有更高档 → 409 HEAL_ESCALATION_REQUIRED（details 给 nextChannel）
//   已在阶梯末端 → 409 CHANNEL_EXHAUSTED（预算冻结 + 通道诊断报告）
//
// 计数口径（硬要求）：用**框架自持的 run_item 结果**算连续失败，绝不读官方 last-run 缓存
// （那份缓存以运行目录为键，换机器就失效，拿它做门禁等于放行）。
// ============================================================================================

/** 判定所需的最小事实（纯规则入参，便于单测直接构造） */
export interface EscalationFacts {
  /** 本次失败所在的通道（阶梯中的当前层） */
  channel: EscalationChannel;
  /** 同用例近期终态运行的 (通道, 该用例是否失败)；约定 history[0] 就是本次这次失败 */
  history: readonly { channel: EscalationChannel; failed: boolean }[];
}

export interface EscalationGateResult {
  channel: EscalationChannel;
  round: number;
  nextChannel: EscalationChannel | null;
  attemptsAtChannel: number;
  maxAttemptsPerRound: number;
  remainingAttempts: number;
  /** 是否已经到「必须升级」的阈值（第 maxAttemptsPerRound 次请求会被拒） */
  upgradeRequired: boolean;
  /** 必须升级但阶梯末端已无更高档 → 预算冻结 */
  exhausted: boolean;
}

/**
 * 纯规则：算同层连续失败次数并给出门禁结论。
 * 断链条件（任一条为真即停止累计）：通道不同（不同层不算同层）、中间有一次没失败。
 */
export function evaluateEscalationGate(
  facts: EscalationFacts,
  options?: EscalationOptions | null,
): EscalationGateResult {
  const { maxAttemptsPerRound } = resolveEscalationOptions(options);
  let attemptsAtChannel = 0;
  for (const entry of facts.history) {
    if (entry.channel !== facts.channel) break;
    if (!entry.failed) break;
    attemptsAtChannel += 1;
  }
  const nextChannel = nextEscalationChannel(facts.channel);
  // 阈值 = 单轮上限 - 1：失败 2 次后，第 3 次请求必须升级（plan §5 C1「同层连续 2 次失败」）
  const upgradeRequired = attemptsAtChannel >= Math.max(1, maxAttemptsPerRound - 1);
  return {
    channel: facts.channel,
    round: escalationRoundOf(facts.channel),
    nextChannel,
    attemptsAtChannel,
    maxAttemptsPerRound,
    remainingAttempts: Math.max(0, maxAttemptsPerRound - attemptsAtChannel),
    upgradeRequired,
    exhausted: upgradeRequired && nextChannel === null,
  };
}

/** 某次运行登记的通道：最后一条升级记录的通道，缺省 role（R0 声明式通道） */
function channelOfRun(run: Run): EscalationChannel {
  const list = run.escalations ?? [];
  const last = list[list.length - 1];
  return last === undefined ? 'role' : last.channel;
}

/** 该 run 里这个用例是否失败（框架自持 run_item：unexpected / missing 都算失败） */
function caseFailedAtRun(db: DatabaseSync, runId: string, caseId: string): boolean {
  const items = runRepo.listAllRunItems(db, runId);
  const scoped = items.filter((item) => item.itemKey === caseId || item.itemKey.startsWith(`${caseId}#`));
  if (scoped.length === 0) return false;
  return scoped.some((item) => item.outcome === 'unexpected' || item.outcome === 'missing');
}

/** 通道诊断报告（预算冻结时的 details）：每档试了几次、败了几次，以及下一步该做什么 */
function channelReportDetails(
  facts: EscalationFacts,
  gate: EscalationGateResult,
  caseId: string,
): ErrorDetail[] {
  const counts = new Map<EscalationChannel, { total: number; failed: number }>();
  for (const entry of facts.history) {
    const current = counts.get(entry.channel) ?? { total: 0, failed: 0 };
    current.total += 1;
    if (entry.failed) current.failed += 1;
    counts.set(entry.channel, current);
  }
  const details: ErrorDetail[] = [];
  for (const channel of ESCALATION_CHANNELS) {
    const current = counts.get(channel);
    if (current === undefined) continue;
    details.push({
      path: `channel:${channel}`,
      message: `第 ${escalationRoundOf(channel)} 轮 ${channel}：${current.total} 次尝试 / ${current.failed} 次失败`,
    });
  }
  details.push({
    path: 'budget',
    message: `预算：单轮上限 ${gate.maxAttemptsPerRound} 次；用例 ${caseId} 在阶梯末端 ${gate.channel} 仍连续失败 ${gate.attemptsAtChannel} 次，已冻结本轮重试`,
  });
  details.push({
    path: 'nextAction',
    message: '不要再重跑同层：换输入方式/通道，或按证据门（E1–E4）出结论（automationChannel / environment / productDefect）',
  });
  return details;
}

/**
 * 升级预算的唯一取数口径（评审 R5）。
 *
 * 门禁判定用的预算必须来自**被判定那次失败**：取该用例最近一次失败运行的 options.escalation；
 * 没有历史失败运行（或历史里没配 escalation）→ 返回 null，由 resolveEscalationOptions() 给缺省值。
 *
 * 为什么不能取「本次请求的 options」：被门禁限制的一方只要把 maxAttemptsPerRound 调大，
 * 就能给自己多放几次同层重试 —— 那等于把额度开关交给了他。请求里的 escalation 配置
 * 只影响新 run 自身（比如它自己的 maxRounds），不参与本次拦截判定。
 */
export function escalationBudgetForCase(db: DatabaseSync, caseId: string): EscalationOptions | null {
  const recent = runRepo.listRuns(db, { limit: 20, order: 'desc', caseId }).items;
  for (const run of recent) {
    // 「最近一次失败」按框架自持的 run_item 结果判（unexpected / missing）
    if (!caseFailedAtRun(db, run.id, caseId)) continue;
    return run.options.escalation ?? null;
  }
  return null;
}

/** 创建运行前的升级门禁状态（与 POST /escalations 共用同一套计数与台阶规则） */
export interface CaseEscalationState {
  caseId: string;
  /** 该用例当前所在通道（最近一次运行的登记通道，缺省 role） */
  channel: EscalationChannel;
  attemptsAtChannel: number;
  maxAttemptsPerRound: number;
  nextChannel: EscalationChannel | null;
  upgradeRequired: boolean;
  exhausted: boolean;
  /** 当前通道上的尝试/失败数（CHANNEL_EXHAUSTED 的诊断报告直接用它） */
  report: Array<{ channel: EscalationChannel; total: number; failed: number }>;
  /** 已经走过的通道（按时间顺序；诊断报告里用来说明「阶梯到哪了」） */
  trail: EscalationChannel[];
  /** 该用例是否已有终态运行（没有任何历史时门禁不生效） */
  hasHistory: boolean;
}

/**
 * 从框架自持数据算「该用例当前通道 + 同层连续失败」（供 POST /runs 重跑门禁使用）。
 *
 * 与 requestEscalation 的区别只有一个：这里**没有**「本次失败」可以入账（run 还没建），
 * 所以 history 完全来自历史运行；计数与台阶判定仍走同一个 evaluateEscalationGate()，
 * 绝不复制第二套规则（复制出来的两套迟早对不上）。
 */
export function escalationStateForCase(db: DatabaseSync, caseId: string): CaseEscalationState {
  // 近期终态运行（新→旧）；listRuns 已按 requested_at desc 排序
  const recent = runRepo.listRuns(db, { limit: 20, order: 'desc', caseId }).items;

  // 通道口径（与 POST /escalations 一致）：取该用例**最近一次 escalation 记录**的通道，缺省 role。
  // 同时记下这条记录挂在哪个 run 上：比它更早的运行属于上一档，不能再算进当前通道的连续失败。
  const trail: EscalationChannel[] = [];
  let channel: EscalationChannel = 'role';
  let boundary = -1;
  for (let index = 0; index < recent.length; index += 1) {
    const records = recent[index]?.escalations ?? [];
    if (records.length === 0) continue;
    // 同一 run 上的记录按写入顺序（旧→新），整条链都算「走过的通道」
    for (const record of records) trail.push(record.channel);
    channel = records[records.length - 1]?.channel ?? 'role';
    boundary = index;
    break;
  }

  // 当前通道上的尝试：只数「最近一次登记之后」的运行（更早的是上一档的成绩）
  const scoped = boundary === -1 ? recent : recent.slice(0, boundary);
  const history = scoped.map((run) => ({ channel, failed: caseFailedAtRun(db, run.id, caseId) }));
  // 预算只认历史失败 run 的配置（R5：不接受调用方传入的额度）
  const gate = evaluateEscalationGate({ channel, history }, escalationBudgetForCase(db, caseId));
  const failedAtChannel = history.filter((entry) => entry.failed).length;
  return {
    caseId,
    channel,
    attemptsAtChannel: gate.attemptsAtChannel,
    maxAttemptsPerRound: gate.maxAttemptsPerRound,
    nextChannel: gate.nextChannel,
    upgradeRequired: gate.upgradeRequired,
    exhausted: gate.exhausted,
    report: [{ channel, total: history.length, failed: failedAtChannel }],
    trail,
    hasHistory: recent.length > 0,
  };
}

/** 把升级门禁状态翻成 409 的 details（创建运行与 POST /escalations 同一套文案） */
export function escalationRefusalDetails(state: CaseEscalationState): ErrorDetail[] {
  if (state.exhausted) {
    const details: ErrorDetail[] = [];
    if (state.trail.length > 0) {
      details.push({
        path: 'trail',
        message: `已走过的通道：${state.trail.map((entry) => entry).join(' → ')}（阶梯共 ${ESCALATION_CHANNELS.length} 档）`,
      });
    }
    for (const entry of state.report) {
      details.push({
        path: `channel:${entry.channel}`,
        message: `第 ${escalationRoundOf(entry.channel)} 轮 ${entry.channel}：${entry.total} 次尝试 / ${entry.failed} 次失败`,
      });
    }
    details.push({
      path: 'budget',
      message: `预算：单轮上限 ${state.maxAttemptsPerRound} 次；用例 ${state.caseId} 在阶梯末端 ${state.channel} 仍连续失败 ${state.attemptsAtChannel} 次，已冻结本轮重试`,
    });
    details.push({
      path: 'nextAction',
      message: '不要再重跑同层：换输入方式/通道，或按证据门（E1–E4）出结论（automationChannel / environment / productDefect）',
    });
    return details;
  }
  const next = state.nextChannel as EscalationChannel;
  return [
    { path: 'caseId', message: state.caseId },
    { path: 'nextChannel', message: `下一步通道：${next}（第 ${escalationRoundOf(next)} 轮）` },
    {
      path: 'attemptsAtChannel',
      message: `${state.channel} 已连续失败 ${state.attemptsAtChannel} 次（单轮上限 ${state.maxAttemptsPerRound} 次）`,
    },
    {
      path: 'howToEscalate',
      message: `确需升级时，先 POST /api/v1/runs/{失败运行 id}/escalations（channel=${next}）登记，再重跑该用例`,
    },
  ];
}

/**
 * 升级门禁（HTTP 入口的唯一实现）。
 * 放行 → 在 run.escalations 追加一条「本轮失败已入账」记录并返回 decision（201）；
 * 拒绝 → 409 HEAL_ESCALATION_REQUIRED / CHANNEL_EXHAUSTED（details 里给出下一步）。
 */
export function requestEscalation(
  db: DatabaseSync,
  runId: string,
  input: EscalationRequest,
  _actor: string,
): EscalationDecision {
  const run = runRepo.getRunById(db, runId);
  if (!run) throw new AppError('NOT_FOUND', `运行不存在：${runId}`);
  if (!isTerminalRunStatus(run.status)) {
    throw new AppError('RUN_NOT_TERMINAL', `运行尚未结束（当前状态：${run.status}），无法申请升级`);
  }
  const caseId = input.caseId ?? run.caseId;
  if (caseId === null) {
    throw new AppError('VALIDATION_FAILED', '套件运行需要显式指定 caseId 才能判定升级（该项失败属于哪个用例）');
  }

  const recorded = run.escalations ?? [];
  const currentChannel: EscalationChannel =
    input.channel ?? recorded[recorded.length - 1]?.channel ?? 'role';

  // 同用例近期终态运行（只读框架自己的库；调用方传 caseId 时也按它统计）
  const recent = runRepo.listRuns(db, { limit: 20, order: 'desc', caseId }).items;
  const history: { channel: EscalationChannel; failed: boolean }[] = [
    // 约定 history[0] = 本次失败（通道可能被请求体显式指定，所以不吃 run 自身的记录）
    { channel: currentChannel, failed: true },
  ];
  for (const item of recent) {
    if (item.id === run.id) continue;
    history.push({ channel: channelOfRun(item), failed: caseFailedAtRun(db, item.id, caseId) });
  }

  const facts: EscalationFacts = { channel: currentChannel, history };
  // R5：与重跑门禁同一取数口径 —— 用「该用例最近一次失败 run」的预算，而不是被升级的某个 run 的配置
  const options = resolveEscalationOptions(escalationBudgetForCase(db, caseId));
  const gate = evaluateEscalationGate(facts, options);

  if (gate.exhausted) {
    throw new AppError(
      'CHANNEL_EXHAUSTED',
      `${CHANNEL_EXHAUSTED_MESSAGE}（用例 ${caseId} / 通道 ${gate.channel}）`,
      channelReportDetails(facts, gate, caseId),
    );
  }
  if (gate.upgradeRequired) {
    const nextChannel = gate.nextChannel as EscalationChannel;
    throw new AppError(
      'HEAL_ESCALATION_REQUIRED',
      `${HEAL_ESCALATION_REQUIRED_MESSAGE}（用例 ${caseId} / 通道 ${gate.channel} → ${nextChannel}）`,
      [
        {
          path: 'nextChannel',
          message: `下一步通道：${nextChannel}（第 ${escalationRoundOf(nextChannel)} 轮）`,
        },
        {
          path: 'attemptsAtChannel',
          message: `${gate.channel} 已连续失败 ${gate.attemptsAtChannel} 次（单轮上限 ${gate.maxAttemptsPerRound} 次）`,
        },
      ],
    );
  }

  const escalation: RunEscalation = {
    channel: gate.channel,
    round: gate.round,
    result: 'failed',
    runId: run.id,
    recordedAt: isoNow(),
    note:
      gate.nextChannel === null
        ? '阶梯末端：本次失败已入账，无更高通道可升'
        : `本次失败已入账；下一档通道 ${gate.nextChannel}`,
  };
  runRepo.setRunEscalations(db, run.id, [...recorded, escalation]);

  return {
    runId: run.id,
    caseId,
    channel: gate.channel,
    round: gate.round,
    nextChannel: gate.nextChannel,
    attemptsAtChannel: gate.attemptsAtChannel,
    maxAttemptsPerRound: gate.maxAttemptsPerRound,
    remainingAttempts: gate.remainingAttempts,
    escalation,
    note: `升级门禁放行：${gate.channel} 第 ${gate.attemptsAtChannel} 次失败已入账${gate.nextChannel === null ? '（阶梯末端）' : `；再失败一次就必须升到 ${gate.nextChannel}`}`,
  };
}
