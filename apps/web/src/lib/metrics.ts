/**
 * P2 度量看板（plan §9 验收指标）的纯计算层。
 *
 * 两类口径必须分开（B2 之前这里把两者混成一份，导致数字既不是后端口径也不代表全库）：
 * - 自动闭环率：**不做本地聚合**，原样消费后端只读端点 GET /api/v1/metrics 的用例链路口径
 *   （全库、按 case 统计）；前端只把 0..1 的比率换成百分比，分母 0 时保持 null（「未采集」）；
 * - 其余三类（误判率 / 同层循环 / 矩阵复用率）：入参是窗口内的 run 列表，前端按「最近 N 次运行」
 *   聚合 —— 窗口 ≠ 全库，页面必须把窗口一起展示，且不得声称与后端 SQL 同源。
 *
 * 纪律：
 * - 全部纯函数：无 IO、无时钟依赖（端点数据由调用方传入）。
 * - 分母为 0 → rate=null（页面展示「未采集」），绝不编 0% —— 「没有样本」和「样本全是好的」是两件事。
 * - 只做聚合，不做归因推断：判定（通道 / 证据门 / 升级）都在后端，前端不改判。
 */
import { CONTRAST_VERDICTS, ESCALATION_CHANNELS, ESCALATION_OPTIONS_DEFAULTS } from '@pw-auto/contracts';
import type { ApiErrorInfo } from '../api/http.ts';
import type {
  ContrastMatrix,
  ContrastVerdict,
  EscalationChannel,
  MetricsReport,
  Run,
  RunEscalation,
} from '../api/types.ts';

/** 比率三元组：分子 / 分母 / 百分比（0..100，两位小数；分母 ≤0 → null） */
export interface RateMetric {
  numerator: number;
  denominator: number;
  rate: number | null;
}

/** 百分比（0..100，两位小数）；分母 ≤0 → null（未采集，不编 0%） */
export function ratioPercent(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 10000) / 100;
}

export function ratioMetric(numerator: number, denominator: number): RateMetric {
  return { numerator, denominator, rate: ratioPercent(numerator, denominator) };
}

/** 百分比文案（未采集时给统一中文，不显示 0%） */
export function formatPercent(rate: number | null): string {
  return rate === null ? '未采集' : String(rate) + '%';
}

function hasEscalations(run: Run): boolean {
  return (run.escalations?.length ?? 0) > 0;
}

// ── 指标一：自动闭环率（C1 升级后最终通过；数据源是后端只读端点）─────────────
/**
 * 端点口径的自动闭环率（B2）。
 *
 * 分子 / 分母由**后端**算好（AUTO_CLOSE_RATE_SQL：用例链路、全库），前端只做两件事：
 * 1) 把 0..1 的比率换成页面用的百分比（0..100，两位小数）；
 * 2) 分母为 0（rate=null）时保持 null → 页面显示「未采集」，不显示 0%。
 *
 * 纪律：这里**不再**用「窗口内 run 列表」自己算闭环率 —— run 级公式与后端用例链路口径本来就不同
 * （分母是「至少失败过一次的用例」而不是「窗口内的失败 run」），算出来的数字不能冒充后端结论。
 */
export interface AutoCloseRateMetric extends RateMetric {
  /** 分子：坏过、升级过、且失败之后又跑通过的用例数（后端 closedCases） */
  closedCases: number;
  /** 分母：至少失败过一次的用例数（后端 failedCases） */
  failedCases: number;
  /** 可直接展示的读法（后端 note 优先；缺省按 rate 是否为 null 给兜底文案） */
  note: string;
  /** 数据来源（固定：后端只读端点，用例链路 + 全库） */
  source: 'GET /api/v1/metrics';
  /** 分子 / 分母 / 比率定义：原样转发后端 semantics，不在前端另写一份 */
  numeratorDefinition: string;
  denominatorDefinition: string;
  rateDefinition: string;
  /** 端点生成时间（缺省 → ''，页面按占位符展示） */
  generatedAt: string;
}

/** 0..1 的比率 → 页面百分比（0..100，两位小数）；null / 非有限数 → null（未采集） */
export function rateFractionToPercent(rate: number | null): number | null {
  if (rate === null || !Number.isFinite(rate)) return null;
  return Math.round(rate * 10000) / 100;
}

/** 计数兜底：非数字 / 负数 / 小数一律归一成非负整数（旧后端缺字段时页面不崩） */
function safeCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

/** 端点响应 → 看板指标（纯函数；不做任何窗口聚合、不重算比率） */
export function autoCloseRateFromEndpoint(report: MetricsReport): AutoCloseRateMetric {
  const closedCases = safeCount(report.autoCloseRate?.closedCases);
  const failedCases = safeCount(report.autoCloseRate?.failedCases);
  // 分母为 0 时后端给 null；即便后端漏了 null，前端也不拿 0 冒充 0%
  const rate = failedCases > 0 ? rateFractionToPercent(report.autoCloseRate?.rate ?? null) : null;
  const backendNote = report.autoCloseRate?.note;
  const note =
    typeof backendNote === 'string' && backendNote !== ''
      ? backendNote
      : rate === null
        ? '还没有失败用例（failedCases=0）：闭环率不成立，显示「未采集」而不是 0%。'
        : '';
  return {
    numerator: closedCases,
    denominator: failedCases,
    rate,
    closedCases,
    failedCases,
    note,
    source: 'GET /api/v1/metrics',
    numeratorDefinition: report.semantics?.numerator ?? 'closedCases：坏过、升级过、并且失败之后又跑通过的用例数',
    denominatorDefinition: report.semantics?.denominator ?? 'failedCases：至少失败过一次的用例数',
    rateDefinition:
      report.semantics?.rateDefinition ?? 'rate = closedCases / failedCases；failedCases=0 → null（未采集）',
    generatedAt: typeof report.generatedAt === 'string' ? report.generatedAt : '',
  };
}

/** 端点三态：加载中 / 读取失败 / 有数据（失败与无数据都必须显示「未采集」） */
export type AutoCloseRateState =
  | { kind: 'loading' }
  | { kind: 'error'; error: ApiErrorInfo }
  | { kind: 'ready'; metric: AutoCloseRateMetric };

/**
 * 把 useApiResource 的三态收敛成看板要展示的一种状态。
 * 优先级：端点失败（未采集 + 原因） > 有数据 > 加载中；失败时**不回退**本地公式。
 */
export function autoCloseRateStateOf(resource: {
  data: MetricsReport | null;
  error: ApiErrorInfo | null;
  loading: boolean;
}): AutoCloseRateState {
  if (resource.error !== null) return { kind: 'error', error: resource.error };
  if (resource.data !== null) return { kind: 'ready', metric: autoCloseRateFromEndpoint(resource.data) };
  return { kind: 'loading' };
}

// ── 指标二：产品结论误判率（证据门违规）─────────────────────────────────────
export interface EvidenceGateMetric extends RateMetric {
  /** 窗口内申报过证据门的运行数（含非 productDefect 结论） */
  gatedRuns: number;
  /** 申报 productDefect 的运行数（分母的语义化别名） */
  productDefectClaimed: number;
  /** 其中被证据门判为「证据不足」的数量（分子） */
  productDefectRejected: number;
  /** 窗口内证据门违规总条数（所有结论） */
  totalViolations: number;
  /** 违规按规则码分组（降序），用于定位缺口类型 */
  violationsByRule: { rule: string; count: number }[];
}

/**
 * 产品结论误判率 = 被证据门拦下的 productDefect 申报 / 全部 productDefect 申报。
 * 目标 0%：每一次「证据不足却要下产品结论」都应被门禁拒绝。
 */
export function evidenceGateMisjudgeMetric(runs: readonly Run[]): EvidenceGateMetric {
  let gatedRuns = 0;
  let claimed = 0;
  let rejected = 0;
  let totalViolations = 0;
  const byRule = new Map<string, number>();
  for (const run of runs) {
    const gate = run.evidenceGate;
    if (gate === undefined) continue;
    gatedRuns += 1;
    totalViolations += gate.violations.length;
    for (const violation of gate.violations) {
      byRule.set(violation.rule, (byRule.get(violation.rule) ?? 0) + 1);
    }
    if (gate.conclusion !== 'productDefect') continue;
    claimed += 1;
    if (gate.verdict === 'fail') rejected += 1;
  }
  const violationsByRule = [...byRule.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([rule, count]) => ({ rule, count }));
  return {
    numerator: rejected,
    denominator: claimed,
    rate: ratioPercent(rejected, claimed),
    gatedRuns,
    productDefectClaimed: claimed,
    productDefectRejected: rejected,
    totalViolations,
    violationsByRule,
  };
}

// ── 指标三：同层循环次数分布（≤2 次即达标，第 3 次必须升级）──────────────────
export interface LoopBucket {
  key: 'none' | 'one' | 'two' | 'many';
  label: string;
  runs: number;
  /** 该桶是否算违规（只有「≥3 次」桶算） */
  violation: boolean;
}

export interface LoopDistribution {
  buckets: LoopBucket[];
  /** 窗口内带升级轨迹的运行数（0 = 未采集） */
  runsWithEscalations: number;
  /** 违规运行数（同层连续失败 ≥ maxAttemptsPerRound） */
  violationRuns: number;
  violationRunIds: string[];
  /** 窗口内最长的一次同层连续失败次数 */
  longestLoop: number;
  maxAttemptsPerRound: number;
}

/**
 * 单条运行里「同一通道连续失败」的最大次数。
 * 断链条件：换通道，或某一轮结果不是 failed（passed / blocked / pending）。
 */
export function longestSameChannelFailures(escalations: readonly RunEscalation[]): number {
  let longest = 0;
  let current = 0;
  let channel: EscalationChannel | null = null;
  for (const escalation of escalations) {
    if (escalation.result !== 'failed') {
      current = 0;
      channel = null;
      continue;
    }
    if (channel === escalation.channel) {
      current += 1;
    } else {
      channel = escalation.channel;
      current = 1;
    }
    if (current > longest) longest = current;
  }
  return longest;
}

/**
 * 同层循环分布：每条运行取「同通道连续失败」的峰值，落到 0 / 1 / 2 / ≥3 四个桶。
 * 违规判定用契约的 maxAttemptsPerRound（缺省 3）：第 3 次同层失败必须升级，不能继续硬试。
 */
export function sameChannelLoopDistribution(
  runs: readonly Run[],
  maxAttemptsPerRound: number = ESCALATION_OPTIONS_DEFAULTS.maxAttemptsPerRound,
): LoopDistribution {
  const buckets: LoopBucket[] = [
    { key: 'none', label: '0 次（无同层连续失败）', runs: 0, violation: false },
    { key: 'one', label: '1 次', runs: 0, violation: false },
    { key: 'two', label: '2 次', runs: 0, violation: false },
    { key: 'many', label: '≥3 次（应被升级门禁拦住）', runs: 0, violation: true },
  ];
  let runsWithEscalations = 0;
  let violationRuns = 0;
  let longestLoop = 0;
  const violationRunIds: string[] = [];
  for (const run of runs) {
    if (!hasEscalations(run)) continue;
    runsWithEscalations += 1;
    const loop = longestSameChannelFailures(run.escalations ?? []);
    if (loop > longestLoop) longestLoop = loop;
    const key: LoopBucket['key'] = loop >= 3 ? 'many' : loop === 2 ? 'two' : loop === 1 ? 'one' : 'none';
    const bucket = buckets.find((item) => item.key === key);
    if (bucket !== undefined) bucket.runs += 1;
    if (loop >= maxAttemptsPerRound) {
      violationRuns += 1;
      violationRunIds.push(run.id);
    }
  }
  return { buckets, runsWithEscalations, violationRuns, violationRunIds, longestLoop, maxAttemptsPerRound };
}

// ── 指标四：通道矩阵复用率（矩阵常驻 → 可回放，不重跑）──────────────────────
export interface MatrixReuseMetric extends RateMetric {
  /** 窗口内失败用例运行数（分母的语义化别名） */
  failedCaseRuns: number;
  /** 窗口内所有带矩阵的运行数（含通过的运行） */
  matrices: number;
  /** 矩阵结论分布（回放时直接决定归因方向） */
  verdicts: { verdict: ContrastVerdict; count: number }[];
}

/**
 * 通道矩阵复用率 = 失败用例运行中已带 contrastMatrix 的数量 / 失败用例运行数。
 * 「复用」的含义：矩阵随运行落库且不被保留策略清理，归因 / 证据门 / 看板可直接回放，不必重跑探针。
 */
export function matrixReuseMetric(runs: readonly Run[]): MatrixReuseMetric {
  let failedCaseRuns = 0;
  let withMatrix = 0;
  let matrices = 0;
  const verdictCounts = new Map<ContrastVerdict, number>();
  for (const run of runs) {
    if (run.kind === 'case' && run.status === 'failed') {
      failedCaseRuns += 1;
      if (run.contrastMatrix !== undefined) withMatrix += 1;
    }
    const matrix = run.contrastMatrix;
    if (matrix === undefined) continue;
    matrices += 1;
    verdictCounts.set(matrix.verdict, (verdictCounts.get(matrix.verdict) ?? 0) + 1);
  }
  return {
    numerator: withMatrix,
    denominator: failedCaseRuns,
    rate: ratioPercent(withMatrix, failedCaseRuns),
    failedCaseRuns,
    matrices,
    verdicts: CONTRAST_VERDICTS.map((verdict) => ({ verdict, count: verdictCounts.get(verdict) ?? 0 })),
  };
}

// ── 通道诊断报告（升级轨迹 + 矩阵按通道汇总）────────────────────────────────
export interface ChannelDiagnosisRow {
  channel: EscalationChannel;
  /** 窗口内该通道被登记的升级次数 */
  attempts: number;
  failures: number;
  /** 所选矩阵在该通道的通过 / 失败 / 业务请求数（无矩阵时为 0） */
  matrixPass: number;
  matrixFail: number;
  netRequests: number;
}

/** 逐通道诊断：试图次数来自 Run.escalations，矩阵列来自所选 contrastMatrix（可为空） */
export function channelDiagnosis(runs: readonly Run[], matrix?: ContrastMatrix): ChannelDiagnosisRow[] {
  const rows = new Map<EscalationChannel, ChannelDiagnosisRow>();
  for (const channel of ESCALATION_CHANNELS) {
    rows.set(channel, { channel, attempts: 0, failures: 0, matrixPass: 0, matrixFail: 0, netRequests: 0 });
  }
  for (const run of runs) {
    for (const escalation of run.escalations ?? []) {
      const row = rows.get(escalation.channel);
      if (row === undefined) continue;
      row.attempts += 1;
      if (escalation.result === 'failed') row.failures += 1;
    }
  }
  for (const cell of matrix?.cells ?? []) {
    const row = rows.get(cell.channel);
    if (row === undefined) continue;
    row.matrixPass += cell.pass;
    row.matrixFail += cell.fail;
    row.netRequests += cell.netRequests;
  }
  return ESCALATION_CHANNELS.map((channel) => rows.get(channel)).filter(
    (row): row is ChannelDiagnosisRow => row !== undefined,
  );
}

/** 诊断是否有数据（无升级轨迹且无矩阵 → 页面给「未采集」空态） */
export function hasChannelDiagnosis(rows: readonly ChannelDiagnosisRow[]): boolean {
  return rows.some((row) => row.attempts > 0 || row.matrixPass > 0 || row.matrixFail > 0);
}

// ── 窗口与矩阵选择 ─────────────────────────────────────────────────────────
export interface MetricWindow {
  /** 请求的窗口大小（最近 N 次运行） */
  requested: number;
  /** 实际计入的运行数 */
  counted: number;
  /** 窗口内最早 / 最晚的 requestedAt（无数据时为 null） */
  from: string | null;
  to: string | null;
  /** 是否抓满窗口（满窗口 = 数字只代表窗口，不代表全库之外的历史） */
  truncated: boolean;
}

export function summarizeWindow(runs: readonly Run[], requested: number): MetricWindow {
  const times = runs
    .map((run) => run.requestedAt)
    .filter((value) => value !== '')
    .sort();
  const first = times[0];
  const last = times[times.length - 1];
  return {
    requested,
    counted: runs.length,
    from: first ?? null,
    to: last ?? null,
    truncated: runs.length >= requested,
  };
}

/** 窗口内带矩阵的运行（矩阵选择器的数据源） */
export function runsWithMatrix(runs: readonly Run[]): Run[] {
  return runs.filter((run) => run.contrastMatrix !== undefined);
}

/** 选中矩阵的运行：优先按 id，缺省取最新的一个（列表本身是 requestedAt 倒序） */
export function pickMatrixRun(runs: readonly Run[], runId: string): Run | undefined {
  const candidates = runsWithMatrix(runs);
  return candidates.find((run) => run.id === runId) ?? candidates[0];
}
