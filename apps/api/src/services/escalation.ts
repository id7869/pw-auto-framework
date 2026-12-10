/**
 * C1 升级控制器（P1-4 / plan §5 C1；t30）。
 *
 * 目标：失败后由框架自己完成「归因 → 选通道 → 重跑 → 判级」，而不是等人给下一步。
 * 阶梯：R0 role → R1 dispatch → R2 coord → R3 networkWait；≤4 轮、单轮 ≤3 次（预算来自 t5/t22 的同一取数口径）。
 *
 * 三条硬约束（来自评审与 captain 口头契约，写进代码以免被后来的改动忘掉）：
 * 1) **矩阵不可用是一等公民**：t36 起生产缺省接入真实探针（PW_CONTRAST_PROBE=off 才关闭）。
 *    编排侧（runEscalationRound）在「矩阵缺失且执行器可用」时**自己触发一次 probe**（同一 run 幂等）
 *    再判定；只有执行器不可用（501）时矩阵仍缺失 —— 此时 C1 不得据「缺矩阵」推断通道问题，
 *    必须在 decision 里写明「缺 contrastMatrix」及原因，并按 N1 归因给 unknown / 说明还缺什么证据；
 * 2) **预算不可被请求放宽**：阈值只取「该用例最近一次失败 run」的 options.escalation（t22 口径），
 *    本模块不接受调用方传入的 maxAttemptsPerRound；
 * 3) **不得绕过证据门**：productDefect 必须由证据门（t4）判 E1+E2 且可复现 ≥3 次，
 *    C1 自己绝不下产品结论 —— 归因是 product 时只停并说明缺什么。
 *
 * 纯判定（decideEscalationRound）不碰 IO；编排（runEscalationRound）通过注入回调落地，
 * 便于单测替换「登记升级」与「重跑」两个动作。
 */

import type { AttributionDimension, EscalationChannel, RunAttribution } from '@pw-auto/contracts';
import { ESCALATION_CHANNELS, escalationRoundOf, nextEscalationChannel } from '@pw-auto/contracts';

/** 冻结/停止的机器可读原因（route 与报表都按它分支） */
export const ESCALATION_STOP_REASONS = [
  'product_requires_evidence_gate',
  'no_attribution',
  'budget_exhausted',
] as const;
export type EscalationStopReason = (typeof ESCALATION_STOP_REASONS)[number];

export interface EscalationChannelReport {
  channel: EscalationChannel;
  attempts: number;
  failed: number;
}

export interface EscalationRoundDecision {
  /** planned=可以升级并重跑；frozen=预算/阶梯用尽；stopped=按归因不该升级 */
  phase: 'planned' | 'frozen' | 'stopped';
  /** 当前通道（该用例最近一次登记），null = 还没有任何升级记录 */
  fromChannel: EscalationChannel | null;
  /** 本轮要升到的通道（phase=planned 时有值） */
  nextChannel: EscalationChannel | null;
  /** 升到的通道在阶梯中的序号（1 起） */
  round: number | null;
  /** 归因维度（缺省 unknown） */
  dimension: AttributionDimension;
  /** 判定用的信号（原样，不加工） */
  signals: string[];
  /** 为什么这么判（中文，可直接展示） */
  reason: string;
  /** 还缺哪些证据（含 contrastMatrix）；空数组 = 没有缺口 */
  missingEvidence: string[];
  /** 预算（来自历史失败 run 的 options.escalation，不可被请求放宽） */
  budget: { maxRounds: number; maxAttemptsPerRound: number };
  /** 通道诊断报告（phase=frozen 时给逐档 attempts/failed + nextAction） */
  report: EscalationChannelReport[];
  /** 诊断报告里的下一步建议（frozen 时必填） */
  nextAction: string | null;
  /** 停止原因（phase!=planned 时有值） */
  stopReason: EscalationStopReason | null;
}

/** 已走过通道里，从当前档往后第一个没走过的通道（不回头、不重复走同一通道） */
function pickNextChannel(
  current: EscalationChannel | null,
  trail: readonly EscalationChannel[],
): EscalationChannel | null {
  const start = current === null ? null : nextEscalationChannel(current);
  if (start === null) return null; // 当前已是末端 / 没有当前档
  for (let channel: EscalationChannel | null = start; channel !== null; channel = nextEscalationChannel(channel)) {
    if (!trail.includes(channel)) return channel;
  }
  return null;
}

export interface DecideEscalationInput {
  /** 失败项的归因（run.attribution；缺省 = 没采到） */
  attribution?: RunAttribution | null;
  /** 该用例当前通道（最近一次 escalation 记录的 channel；null = 还没有） */
  currentChannel: EscalationChannel | null;
  /** 同层已失败次数（框架自持 run_item 统计） */
  attemptsAtChannel: number;
  /** 已走过的通道（来自 run.escalations 链） */
  trail: readonly EscalationChannel[];
  /** 预算（由调用方按 t22 口径取；本函数不校验来源） */
  budget: { maxRounds: number; maxAttemptsPerRound: number };
  /** 是否已有可用的通道矩阵（false = 探针未接入/未跑） */
  matrixAvailable: boolean;
  /** 通道诊断报告（逐档 attempts/failed，来自调用方的历史统计） */
  report?: readonly EscalationChannelReport[];
}

/**
 * 纯判定：给定归因与通道历史，决定「升级到哪一档 / 冻结 / 停止」。
 * 无 IO、无随机、无时间 —— 同一输入必然同一输出。
 */
export function decideEscalationRound(input: DecideEscalationInput): EscalationRoundDecision {
  const attribution = input.attribution ?? null;
  const dimension: AttributionDimension = attribution?.dimension ?? 'unknown';
  const signals = [...(attribution?.signals ?? [])];
  const report = [...(input.report ?? [])];
  const base = {
    fromChannel: input.currentChannel,
    dimension,
    signals,
    budget: input.budget,
    report,
  };

  // 共同证据缺口：矩阵不可用必须在每次 decision 里点名（t36 之前它必然缺失）
  const missingEvidence: string[] = [];
  if (!input.matrixAvailable) {
    missingEvidence.push(
      'contrastMatrix（通道矩阵未产出：探针执行器不可用（POST /runs/{id}/probe 返回 501）或本 run 尚无矩阵；C1 已在可执行时自动补跑一次）',
    );
  }

  // 1) 产品维度：C1 不下产品结论，交给证据门
  if (dimension === 'product') {
    return {
      ...base,
      phase: 'stopped',
      nextChannel: null,
      round: null,
      reason:
        '归因是产品维度：C1 不下产品结论。请先按证据门（t4）补齐 E1 跨通道对照 + E2 产品侧可观测，且每条证据可复现 ≥3 次',
      missingEvidence: [...missingEvidence, 'E1 crossChannelContrast', 'E2 productSideObservable', 'reproducibleRuns ≥ 3'],
      nextAction: '补齐 E1+E2 证据后由证据门判定 productDefect；在此之前只能按 unstable / unknown 处理',
      stopReason: 'product_requires_evidence_gate',
    };
  }

  // 2) 归因不明（unknown 且无信号）：不猜，说明缺什么
  if (dimension === 'unknown' && signals.length === 0) {
    return {
      ...base,
      phase: 'stopped',
      nextChannel: null,
      round: null,
      reason: `归因未知，C1 不据此升级通道：${attribution?.note ?? '未采到可判归因的证据'}`,
      missingEvidence,
      nextAction: '先补证据（通道矩阵 / 副作用断言 / 直连对照）再升级；缺矩阵时优先跑 POST /runs/{id}/probe',
      stopReason: 'no_attribution',
    };
  }

  // 3) 有可判归因（channel/timing/data/environment 等）：按阶梯往前走一档
  const next = pickNextChannel(input.currentChannel, input.trail);
  const exhaustedReport: EscalationChannelReport[] =
    report.length > 0
      ? report
      : input.currentChannel === null
        ? []
        : [{ channel: input.currentChannel, attempts: input.attemptsAtChannel, failed: input.attemptsAtChannel }];
  if (next === null) {
    return {
      ...base,
      report: exhaustedReport,
      phase: 'frozen',
      nextChannel: null,
      round: input.currentChannel === null ? null : escalationRoundOf(input.currentChannel),
      reason: '阶梯已到末端（networkWait）仍失败：预算冻结，出通道诊断报告，不再重跑同层',
      missingEvidence,
      nextAction: '换输入方式/通道，或按证据门（E1–E4）出结论（automationChannel / environment / unstable）',
      stopReason: 'budget_exhausted',
    };
  }
  const round = escalationRoundOf(next);
  if (round > input.budget.maxRounds) {
    return {
      ...base,
      report: exhaustedReport,
      phase: 'frozen',
      nextChannel: null,
      round,
      reason: `下一档是第 ${round} 轮，超出预算 maxRounds=${input.budget.maxRounds}：冻结`,
      missingEvidence,
      nextAction: '调大 maxRounds 需要改「失败 run」的 options.escalation（请求侧的配置不放宽本次判定）',
      stopReason: 'budget_exhausted',
    };
  }
  return {
    ...base,
    phase: 'planned',
    nextChannel: next,
    round,
    reason: `归因 ${dimension}（${signals.join('、') || '无信号'}）→ 升级到第 ${round} 轮 ${next}`,
    missingEvidence,
    nextAction: null,
    stopReason: null,
  };
}

/** 编排依赖（单测可替换，避免起真 run） */
export interface EscalationRoundDeps {
  /** 在失败 run 上登记一条升级记录（t5 的 POST /escalations 同一实现） */
  recordEscalation: (runId: string, channel: EscalationChannel) => { channel: EscalationChannel; round: number };
  /** 按通道重建一次 run（返回新 runId） */
  rerun: (caseId: string, channel: EscalationChannel) => string;
  /** 该用例的升级状态（t20/t22 的 escalationStateForCase） */
  stateOf: (caseId: string) => {
    channel: EscalationChannel | null;
    attemptsAtChannel: number;
    trail: readonly EscalationChannel[];
    budget: { maxRounds: number; maxAttemptsPerRound: number };
    report: readonly EscalationChannelReport[];
  };
  /** 失败 run 的矩阵是否可用 */
  matrixAvailableOf: (runId: string) => boolean;
  /**
   * t36：矩阵缺失时由 C1 自己取证 —— 触发一次 probe 并返回「触发后矩阵是否可用」。
   * 缺省 undefined = 没有真实执行器（PW_CONTRAST_PROBE=off / 单测未注入）→ 保持 t30 行为：
   * 不跑矩阵，decision 里 missingEvidence 点名 contrastMatrix。
   */
  probeMatrixOf?: (runId: string) => Promise<boolean>;
  /** 失败 run 的归因（run.attribution） */
  attributionOf: (runId: string) => RunAttribution | null;
  /**
   * 等一个新 run 到终态并返回结果（t42 / F2）。
   * 缺省 undefined = 不等待（只做一轮，历史行为）；真装配与编排测试都提供它，
   * C1 才能在**一次调用**里跑完 R0→R3。
   */
  waitForTerminal?: (runId: string) => Promise<'passed' | 'failed' | 'stopped'>;
}

/** 单轮升级记录（按时间顺序，便于报表与调试） */
export interface EscalationRoundRecord {
  channel: EscalationChannel;
  /** 该轮新建的 run */
  runId: string;
  /** 该通道在阶梯中的序号（1 起） */
  round: number | null;
}

export interface EscalationRoundResult {
  /** 本次调用的起点 run */
  runId: string;
  caseId: string;
  /**
   * passed = 循环里某一轮新 run 通过了（自动闭环成功）；
   * escalated = 只跑了一轮（没有 waitForTerminal）；
   * frozen = 阶梯耗尽/超预算；stopped = 按归因不该升级。
   */
  status: 'passed' | 'escalated' | 'frozen' | 'stopped';
  /** 最后一轮判定（freeze/stop 时就是那个终止判定） */
  decision: EscalationRoundDecision;
  /** 最近一次新建的 run（没有重跑则为 null） */
  nextRunId: string | null;
  /** 本次调用实际跑过的升级轮次 */
  rounds: EscalationRoundRecord[];
}

/**
 * 触发一轮自动升级（POST /api/v1/runs/{runId}/escalate 的唯一实现）：
 * 判定 → （planned 时）登记升级记录 + 按新通道重跑 → 返回 decision。
 * frozen 交给 route 转 409 CHANNEL_EXHAUSTED（details 用 decision.report + nextAction）。
 */
export async function runEscalationRound(
  deps: EscalationRoundDeps,
  input: { runId: string; caseId: string },
): Promise<EscalationRoundResult> {
  const rounds: EscalationRoundRecord[] = [];
  let currentRunId = input.runId;
  let lastCreatedRunId: string | null = null;
  let decision: EscalationRoundDecision | null = null;

  // 循环上限 = 阶梯长度 + 1（多出来的那次是「到末端后判定 frozen」）。
  // 硬上限保证：即使依赖实现有 bug 也不会无限重跑（预算由 decide 自己管，这里只是防御）。
  const maxIterations = 1 + ESCALATION_CHANNELS.length;
  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    // ── 第 1 步：取证（矩阵缺失且执行器可用时补跑 probe；probe 内部会重算并落库归因） ──
    let matrixAvailable = deps.matrixAvailableOf(currentRunId);
    if (!matrixAvailable && deps.probeMatrixOf !== undefined) {
      try {
        await deps.probeMatrixOf(currentRunId);
      } catch {
        // 探针不可用/本 run 不适合探测：不吞掉证据缺口，下面按 matrixAvailable 如实判定
      }
      matrixAvailable = deps.matrixAvailableOf(currentRunId);
    }

    // ── 第 2 步：**重新读取**归因与状态（probe 之后归因可能已经从 unknown 变成 channel） ──
    const attribution = deps.attributionOf(currentRunId);
    const state = deps.stateOf(input.caseId);
    decision = decideEscalationRound({
      attribution,
      currentChannel: state.channel,
      attemptsAtChannel: state.attemptsAtChannel,
      trail: state.trail,
      budget: state.budget,
      matrixAvailable,
      report: state.report,
    });

    // ── 第 3 步：不该升级 → 交回调用方（frozen 由 route 转 409） ──
    if (decision.phase !== 'planned' || decision.nextChannel === null) {
      return {
        runId: input.runId,
        caseId: input.caseId,
        status: decision.phase === 'frozen' ? 'frozen' : 'stopped',
        decision,
        nextRunId: lastCreatedRunId,
        rounds,
      };
    }

    // ── 第 4 步：登记升级 + 按新通道重跑 ──
    deps.recordEscalation(currentRunId, decision.nextChannel);
    const createdRunId = deps.rerun(input.caseId, decision.nextChannel);
    rounds.push({ channel: decision.nextChannel, runId: createdRunId, round: decision.round });
    lastCreatedRunId = createdRunId;

    // ── 第 5 步：没有等待器 = 老行为（只跑一轮）；有则等终态再决定是否继续 ──
    if (deps.waitForTerminal === undefined) {
      return { runId: input.runId, caseId: input.caseId, status: 'escalated', decision, nextRunId: createdRunId, rounds };
    }
    const outcome = await deps.waitForTerminal(createdRunId);
    if (outcome === 'passed') {
      // 自动闭环成功：这就是「R0 失败 → R1 通过」的收敛点
      return { runId: input.runId, caseId: input.caseId, status: 'passed', decision, nextRunId: createdRunId, rounds };
    }
    currentRunId = createdRunId;
  }

  // 理论不可达（每轮都 planned 且都失败，超过阶梯长度）：按预算冻结处理，绝不无限重跑
  return {
    runId: input.runId,
    caseId: input.caseId,
    status: 'frozen',
    decision: decision ?? decideEscalationRound({
      attribution: deps.attributionOf(currentRunId),
      currentChannel: null,
      attemptsAtChannel: 0,
      trail: [],
      budget: deps.stateOf(input.caseId).budget,
      matrixAvailable: deps.matrixAvailableOf(currentRunId),
    }),
    nextRunId: lastCreatedRunId,
    rounds,
  };
}

/**
 * 自动闭环率（plan §9 目标 ≥80%；口径 = **按用例链路口径**，不是按 run）。
 *
 * 为什么必须按用例统计（评审 F5：旧口径在生产**结构性恒 0**）：
 * - 升级记录（Run.escalations）只写在**失败的那个 run** 上；C1 重跑会**新建**一个 run，
 *   新 run 不带升级记录（它没失败过，也不该背这段历史）。
 * - 旧口径要求「同一个 run 既 passed 又 escalations 非空」—— 这两件事在数据模型上互斥，
 *   所以分子恒为 0，看板永远是 0%，与真实闭环率无关。
 * - 正确的问题是「这个**用例**坏过之后，有没有被自动救回来」，所以按 case_id 聚合链路。
 *
 * 口径定义（SQL 见下）：
 * - 分母 failedCases = 至少出现过一次 failed run 的**用例数**（kind='case'，case_id 非空）；
 * - 分子 closedCases = 这些用例里，满足下面**全部三条**的用例数：
 *   ① 该用例存在 failed run（在分母里）；② 该用例至少有一个 run 的 escalations 非空（真的升级过）；
 *      ③ 在**最早一次失败之后**（requested_at >= first_failed_at）出现过 passed run（重跑真的通过了）。
 *   三条缺一不可：没升级就重跑通过的不算（那是运气），升级了但没跑通的不算（没闭环）。
 *
 * 返回结构：`{ closedCases, failedCases }`（分子在前、分母在后），autoCloseRate() 只做除法。
 */
export const AUTO_CLOSE_RATE_SQL = `WITH failed_cases AS (
  SELECT case_id, MIN(requested_at) AS first_failed_at
  FROM runs
  WHERE kind = 'case' AND status = 'failed' AND case_id IS NOT NULL
  GROUP BY case_id
),
escalated_cases AS (
  SELECT DISTINCT case_id
  FROM runs
  WHERE kind = 'case' AND case_id IS NOT NULL
    AND escalations_json IS NOT NULL AND escalations_json != '[]'
),
closed_cases AS (
  SELECT DISTINCT r.case_id
  FROM runs r
  JOIN failed_cases f ON f.case_id = r.case_id
  JOIN escalated_cases e ON e.case_id = r.case_id
  WHERE r.kind = 'case' AND r.status = 'passed' AND r.requested_at >= f.first_failed_at
)
SELECT
  (SELECT COUNT(*) FROM closed_cases) AS closedCases,
  (SELECT COUNT(*) FROM failed_cases) AS failedCases`;

/** 分子/分母语义（给报表与文档用，避免又被读成「按 run」） */
export const AUTO_CLOSE_RATE_SEMANTICS = {
  numerator: 'closedCases：坏过、升级过、并且失败之后又跑通过的用例数',
  denominator: 'failedCases：至少失败过一次的用例数',
  unit: 'case' as const,
} as const;

/** 纯计算自动闭环率（0..1）；分母为 0 时返回 null（不编 0%） */
export function autoCloseRate(counts: { closedCases: number; failedCases: number }): number | null {
  if (counts.failedCases <= 0) return null;
  return Math.round((counts.closedCases / counts.failedCases) * 10000) / 10000;
}
