/**
 * 运行（Run）与逐项结果（RunItem）合同。
 * 权威来源：docs/api-contract.md §5、附录 A.4/A.5。
 *
 * 关键口径（不得改动）：
 * - 6 态状态机（run-status.ts）；
 * - `passed ⇔ stats.unexpected === 0 && (failOnFlaky ? stats.flaky === 0 : true) && exitCode === 0`；
 * - `itemKey` 跨运行稳定：`{caseId}` 或 `{caseId}#row:{rowIndex}`（套件内重复追加 `#idx:{n}`）；
 * - 逐项结果只搬运官方 JSON 报告字段，不加工结论。
 */

import { z } from 'zod';
import { isoDateTimeSchema, looseDateTimeSchema, resourceIdSchema } from './common.ts';
import { runAuthCaseSchema, runAuthSnapshotSchema } from './auth.ts';
import { CASE_CONFIG_USE_KEYS, caseExpectConfigSchema } from './case.ts';
import { itemOutcomeSchema, runStatusSchema } from './run-status.ts';
import { RUN_VALIDATE_DEFAULTS, runValidateOptionsSchema } from './validate.ts';

export const RUN_KINDS = ['case', 'suite'] as const;
export type RunKind = (typeof RUN_KINDS)[number];
export const runKindSchema = z.enum(RUN_KINDS);

export const TRACE_MODES = ['off', 'retain-on-failure', 'on'] as const;
export type TraceMode = (typeof TRACE_MODES)[number];

export const SCREENSHOT_MODES = ['off', 'only-on-failure', 'on'] as const;
export type ScreenshotMode = (typeof SCREENSHOT_MODES)[number];

export const VIDEO_MODES = ['off', 'retain-on-failure', 'on'] as const;
export type VideoMode = (typeof VIDEO_MODES)[number];

export const BROWSERS = ['chromium', 'chrome', 'msedge', 'firefox', 'webkit'] as const;
export type BrowserName = (typeof BROWSERS)[number];
export const browserSchema = z.enum(BROWSERS);

/** 基线更新策略（官方 --update-snapshots；v3 增量；缺省 none = 不更新） */
export const UPDATE_SNAPSHOT_MODES = ['none', 'missing', 'all'] as const;
export type UpdateSnapshotMode = (typeof UPDATE_SNAPSHOT_MODES)[number];

/** 择跑模式（plan §4.5）：all=全量 / lastFailed=上次失败 / grep=按标题标签过滤 / changed=官方 --only-changed */
export const SELECTION_MODES = ['all', 'lastFailed', 'grep', 'changed'] as const;
export type SelectionMode = (typeof SELECTION_MODES)[number];

/**
 * 择跑选项（plan §4.5）。跨字段口径刻意收紧 —— 传了不生效等于骗人，所以直接拒收：
 * - mode='grep' 必须给 grep；其它 mode 不允许带 grep；
 * - since 只属于 mode='changed'（git 基线引用），其它 mode 带了就拒。
 * 语义归属：lastFailed 由框架自持（SQLite 的 run_item 结果），不读官方 last-run 缓存（跨机器易失效）；
 * changed 要求规格目录在 git 仓库内，否则 api 报 422 NOT_A_GIT_WORKTREE 并退回 lastFailed。
 */
export const selectionSchema = z
  .object({
    mode: z.enum(SELECTION_MODES),
    /** 官方 --grep 表达式（标题 / 标签过滤），mode='grep' 时必填 */
    grep: z.string().min(1).max(512).optional(),
    /** git 基线引用（分支 / 提交 / 相对时间），仅 mode='changed' 允许 */
    since: z.string().min(1).max(200).optional(),
  })
  .strict()
  .refine((value) => value.mode !== 'grep' || value.grep !== undefined, {
    message: "selection.mode='grep' 时必须给 grep",
    path: ['grep'],
  })
  .refine((value) => value.mode === 'grep' || value.grep === undefined, {
    message: '只有 selection.mode=grep 允许带 grep（其它模式传了不生效，直接拒收）',
    path: ['grep'],
  })
  .refine((value) => value.mode === 'changed' || value.since === undefined, {
    message: '只有 selection.mode=changed 允许带 since',
    path: ['since'],
  });

export type Selection = z.infer<typeof selectionSchema>;

/** 择跑缺省值：全量执行（与 P0 行为一致） */
export const SELECTION_DEFAULTS = { mode: 'all' } as const;

/**
 * flaky 预算（plan §4.8）：maxRate = 允许的 flaky 率上限（0..1）；forbidRepeat = 同一用例不允许连续两次 flaky。
 * 缺省两项都不设 —— failOnFlaky 的既有语义（默认 false，只看 stats.flaky）一个字都不变。
 */
export const flakyBudgetSchema = z
  .object({
    maxRate: z.number().min(0).max(1).optional(),
    forbidRepeat: z.boolean().optional(),
  })
  .strict();

export type FlakyBudget = z.infer<typeof flakyBudgetSchema>;

/** flaky 预算缺省值：不设率上限、不禁止重复（行为与 P0 一致） */
export const FLAKY_BUDGET_DEFAULTS = { maxRate: null, forbidRepeat: false } as const;

// ============================================================================================
// 证据门（P0-3 / plan §5 N5、§6.1、§6.4、§7）
//
// 要解决的问题：过去「只有一条 MCP 点击无效的证据」就敢定性产品缺陷，把推断写成结论。
// 证据门只做一件事 —— 让「下结论」变成一次可机器校验的申报：
//   结论（CONCLUSION_KINDS）× 证据类（EVIDENCE_KINDS）× 可复现次数（≥3）。
// 三条不可让步的口径：
// 1) 只有 E1–E4 四类**机器**证据作数，人工对照一律不算证据（唯一人介入点是 EXTERNAL_BLOCKED，
//    那是 blocked 状态，不产出结论）；
// 2) productDefect 必须同时有 E1 跨通道对照 + E2 产品侧可观测，缺一条就拒绝；
// 3) 任意结论都要求可复现 ≥3 次（EVIDENCE_ITEM_MIN_RUNS），单次偶发不得定性。
// 判定规则是纯函数，落在 apps/api/src/services/evidence-gate.ts（无 LLM、无网络、无 IO）。
// ============================================================================================

/** 结论词表 6 类（plan §5 N5；顺序即报表顺序） */
export const CONCLUSION_KINDS = [
  'automationChannel', // 自动化通道问题（存在可通过的对照通道）
  'productDefect', // 被测系统缺陷（必须有跨通道对照 + 产品侧可观测）
  'testData', // 测试数据问题（单变量对照：换数据即变）
  'environment', // 环境问题（回归基线对照：基线环境通过、当前环境失败）
  'unstable', // 不稳定（显式 stable=false 或单变量对照）
  'unknown', // 未知（不下结论）
] as const;
export type ConclusionKind = (typeof CONCLUSION_KINDS)[number];
export const conclusionKindSchema = z.enum(CONCLUSION_KINDS);

/** 证据类 4 类（plan §5 N5 的 E1–E4；顺序即报表顺序） */
export const EVIDENCE_KINDS = [
  'crossChannelContrast', // E1 跨通道对照（同一控件换通道后通过/失败）
  'productSideObservable', // E2 产品侧可观测（后端产物/日志/数据变化）
  'singleVariableControl', // E3 单变量对照（只改一个变量：数据/输入方式）
  'baselineDelta', // E4 回归基线对照（基线环境 vs 当前环境）
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export const evidenceKindSchema = z.enum(EVIDENCE_KINDS);

/** 证据类中文标签（进提示与报告；E1–E4 编号沿用 plan 附录 C） */
export const EVIDENCE_KIND_LABELS: Record<EvidenceKind, string> = {
  crossChannelContrast: 'E1 跨通道对照',
  productSideObservable: 'E2 产品侧可观测',
  singleVariableControl: 'E3 单变量对照',
  baselineDelta: 'E4 回归基线对照',
};

/** 证据门档位：enforce（缺省，违规即 422）/ warn（放行但必须留痕，plan §5 风险表） */
export const EVIDENCE_GATE_MODES = ['enforce', 'warn'] as const;
export type EvidenceGateMode = (typeof EVIDENCE_GATE_MODES)[number];
export const evidenceGateModeSchema = z.enum(EVIDENCE_GATE_MODES);
export const EVIDENCE_GATE_DEFAULTS = { mode: 'enforce' } as const;

/** 任意结论的最低可复现次数（plan §5 N5：任意结论 reproducibleRuns ≥ 3） */
export const EVIDENCE_ITEM_MIN_RUNS = 3;

/** 单条证据：类别 + 引用（可追溯的证据坐标）+ 可复现次数 */
export const evidenceItemSchema = z
  .object({
    kind: evidenceKindSchema,
    /** 证据引用（矩阵 id / 产物 id / 请求 id …）；空引用等于空口，一律拒收 */
    refs: z.array(z.string().min(1).max(2000)).min(1).max(20),
    /** 该证据复现成功次数（plan §5 N5：≥3） */
    reproducibleRuns: z.number().int().min(0).max(50),
  })
  .strict();

export type EvidenceItem = z.infer<typeof evidenceItemSchema>;

/**
 * 结论申报（请求侧）：随 run.options 落库（复用既有 options_json，不为申报再加列）。
 * mode 缺省 enforce；warn 是 plan §5 风险表给的降级口子 —— 放行但违规明细必须留痕。
 */
export const evidenceGateClaimSchema = z
  .object({
    conclusion: conclusionKindSchema,
    evidence: z.array(evidenceItemSchema).max(20),
    /** 通道矩阵引用（plan §5 N5：E1/E3 必填） */
    contrastMatrixRef: z.string().min(1).max(500).optional(),
    /** 显式稳定性：false 表示已知偶发（与 productDefect 互斥） */
    stable: z.boolean().optional(),
    mode: evidenceGateModeSchema.optional(),
  })
  .strict();

export type EvidenceGateClaim = z.infer<typeof evidenceGateClaimSchema>;

/** 单条违规（机器码 rule + 中文说明 message；details 直接由它派生） */
export const evidenceGateViolationSchema = z
  .object({
    rule: z.string().min(1).max(64),
    message: z.string().min(1).max(500),
  })
  .strict();

export type EvidenceGateViolation = z.infer<typeof evidenceGateViolationSchema>;

/**
 * 证据门结论（结果侧）：Run.evidenceGate / 落库载体共用同一形状。
 * verdict 与 violations 强绑定：pass 不得带违规，fail 必须有违规明细（否则「拒绝了但说不出为什么」）。
 */
export const evidenceGateSchema = z
  .object({
    conclusion: conclusionKindSchema,
    mode: evidenceGateModeSchema,
    verdict: z.enum(['pass', 'fail']),
    violations: z.array(evidenceGateViolationSchema).max(20),
    /** 判定所用的证据（原样保留，回读时能看出当时申报了什么） */
    evidence: z.array(evidenceItemSchema).max(20),
    contrastMatrixRef: z.string().min(1).max(500).optional(),
    stable: z.boolean().optional(),
  })
  .strict()
  .refine((value) => (value.verdict === 'fail') === (value.violations.length > 0), {
    message: '证据门结论自相矛盾：verdict=fail 必须给出违规明细，verdict=pass 不得带违规',
    path: ['violations'],
  });

export type EvidenceGate = z.infer<typeof evidenceGateSchema>;

/** 申报缺省档位归一（唯一取值点，避免服务层各写一份默认） */
export function resolveEvidenceGateMode(claim?: { mode?: EvidenceGateMode } | null): EvidenceGateMode {
  return claim?.mode ?? EVIDENCE_GATE_DEFAULTS.mode;
}

// ============================================================================================
// P0-4：运行选项增项（plan §6.2）+ 升级门禁（plan §5 C1、§7）
//
// 四个选项组都以 .optional() 挂在 runOptions 上，缺省值集中在本节的 *_DEFAULTS + resolve*() ——
// 不用 .default() 是为了不把 RunOptions 的输出类型收紧成必填（既有按字面量构造 RunOptions 的调用方零回归）。
// ============================================================================================

/** 归因采集（§6.2）：enabled 关时不做重复采集；reproduce 是「同一断言重复几次」（缺省 3） */
export const ATTRIBUTION_REPRODUCE_DEFAULT = 3;
export const attributionOptionsSchema = z
  .object({
    enabled: z.boolean().optional(),
    reproduce: z.number().int().min(1).max(10).optional(),
  })
  .strict();
export type AttributionOptions = z.infer<typeof attributionOptionsSchema>;
export const ATTRIBUTION_OPTIONS_DEFAULTS = { enabled: false, reproduce: ATTRIBUTION_REPRODUCE_DEFAULT } as const;

/** 通道探针（N2）：矩阵常驻用，channels 即要对照的通道集合 */
export const PROBE_CHANNELS = ['role', 'dispatch', 'coord'] as const;
export type ProbeChannel = (typeof PROBE_CHANNELS)[number];
export const probeChannelSchema = z.enum(PROBE_CHANNELS);
export const probeOptionsSchema = z
  .object({
    channels: z.array(probeChannelSchema).max(PROBE_CHANNELS.length).optional(),
    /** 输入方式（如 fill / 逐字输入）：矩阵的一维 */
    inputs: z.array(z.string().min(1).max(64)).max(8).optional(),
    /** 每个单元格重复次数 */
    repeat: z.number().int().min(1).max(10).optional(),
  })
  .strict();
export type ProbeOptions = z.infer<typeof probeOptionsSchema>;
export const PROBE_OPTIONS_DEFAULTS = { channels: [...PROBE_CHANNELS], inputs: [] as string[], repeat: 1 } as const;

/** 预检（N6，§6.2）：缺省 enforce（任一红灯 422 PREFLIGHT_FAILED）；warn 只留痕；off 关闭 */
export const PREFLIGHT_MODES = ['off', 'warn', 'enforce'] as const;
export type PreflightMode = (typeof PREFLIGHT_MODES)[number];
/** 预检的代理口径：system=跟随系统代理；direct=绕过代理（案例 B 的对照开关） */
export const PREFLIGHT_PROXY_MODES = ['system', 'direct'] as const;
export type PreflightProxyMode = (typeof PREFLIGHT_PROXY_MODES)[number];
export const preflightProxyModeSchema = z.enum(PREFLIGHT_PROXY_MODES);

export const preflightOptionsSchema = z
  .object({
    mode: z.enum(PREFLIGHT_MODES).optional(),
    /**
     * P1-3 余项（t29）：browser 腿的探测代理口径。
     * system = 跟随系统代理（默认，与真实运行一致）；direct = 绕过代理再探一次 ——
     * 案例 B 就是「system 连不上、direct 能通」，靠这一档把代理问题在 run 前拦下。
     */
    proxyMode: preflightProxyModeSchema.optional(),
  })
  .strict();
export type PreflightOptions = z.infer<typeof preflightOptionsSchema>;
export const PREFLIGHT_OPTIONS_DEFAULTS = { mode: 'enforce', proxyMode: 'system' } as const;

/**
 * 预检结论（plan §5 N6 的形状）：repo / deps / browser / auth / dataset 五条腿 + verdict + fixHints。
 *
 * 腿级三态比「pass/fail」更诚实：
 * - pass 通过；fail 红灯（enforce 下 422）；warn 有风险但没拦（例如浏览器矩阵未探测）；
 * - skip 本次不适用（没有登录态/没有数据集）。
 * 为什么需要 warn：默认不启动浏览器（无浏览器环境也必须能跑），所以「没探测」不能算红灯，
 * 但也绝不能假装通过 —— 那就成了「预检覆盖 = 0」。
 */
/**
 * 检查根的三档来源（P0-5 补口 / t14）：关闭「静默绕行」——
 * config / env 两档生效时，repo/deps 腿扫的是**另一个目录**，预检仍可能报 pass 而真实仓库是坏的。
 * 所以结果里必须能看出「这次扫的是谁给的目录」，非 auto 一律加 warn + fixHint 并写审计。
 */
export const PREFLIGHT_ROOT_SOURCES = ['config', 'env', 'auto'] as const;
export type PreflightRootSource = (typeof PREFLIGHT_ROOT_SOURCES)[number];
export const preflightRootSourceSchema = z.enum(PREFLIGHT_ROOT_SOURCES);

export const PREFLIGHT_LEG_STATUSES = ['pass', 'fail', 'warn', 'skip'] as const;
export type PreflightLegStatus = (typeof PREFLIGHT_LEG_STATUSES)[number];
export const preflightLegStatusSchema = z.enum(PREFLIGHT_LEG_STATUSES);

export const PREFLIGHT_VERDICTS = ['pass', 'fail'] as const;
export type PreflightVerdict = (typeof PREFLIGHT_VERDICTS)[number];
export const preflightVerdictSchema = z.enum(PREFLIGHT_VERDICTS);

/** 仓库装配检查：必需文件是否齐 + 有没有源码被 .gitignore 吞掉（案例 A） */
export const preflightRepoSchema = z
  .object({
    /** 本次检查的必需文件清单（相对 repoRoot），回读时能看出「按什么标准判的」 */
    requiredFiles: z.array(z.string().max(500)).max(50),
    missingFiles: z.array(z.string().max(500)).max(50),
    /** 被 ignore 的源码文件（相对路径，POSIX）；非空 = 红灯 */
    ignoredSrc: z.array(z.string().max(500)).max(100),
    /**
     * P0-5 补口（可选）：忽略检查是否**真的执行过**。
     * false = git 不可用 / 非工作树 / 超时 —— 这种情况下「没查过」绝不能被当成「查过没问题」，
     * 该腿只能判 warn（不得 pass）。旧数据没有这个字段也能读（缺省视为未声明）。
     */
    ignoredChecked: z.boolean().optional(),
    /** 未执行的原因（中文；同时会出现在 fixHints 里） */
    ignoredSkippedReason: z.string().max(500).optional(),
    status: preflightLegStatusSchema,
  })
  .strict();

/** 依赖检查：node_modules 是否装了、锁文件在不在 */
export const preflightDepsSchema = z
  .object({
    installed: z.boolean(),
    lockfile: z.enum(['frozen', 'missing', 'unknown']),
    status: preflightLegStatusSchema,
  })
  .strict();

export const PREFLIGHT_BROWSER_MODES = ['headless', 'headed'] as const;
export const preflightBrowserCellSchema = z
  .object({
    binary: browserSchema,
    mode: z.enum(PREFLIGHT_BROWSER_MODES),
    proxy: z.enum(PREFLIGHT_PROXY_MODES),
    ok: z.boolean(),
    /** 是否真的探测过：false = 未探测（默认不启动浏览器），只算 warn 不算红灯 */
    probed: z.boolean(),
    detail: z.string().max(500).optional(),
  })
  .strict();

export const preflightBrowserSchema = z
  .object({
    matrix: z.array(preflightBrowserCellSchema).max(8),
    status: preflightLegStatusSchema,
  })
  .strict();

export const PREFLIGHT_AUTH_STATUSES = ['ready', 'expired', 'missing', 'skipped'] as const;
export const preflightAuthSchema = z
  .object({
    systemId: z.string().max(160).nullable(),
    status: z.enum(PREFLIGHT_AUTH_STATUSES),
    leg: preflightLegStatusSchema,
  })
  .strict();

export const preflightDatasetSchema = z
  .object({
    columnsOk: z.boolean(),
    missingColumns: z.array(z.string().max(200)).max(50).optional(),
    status: preflightLegStatusSchema,
  })
  .strict();

/** 修复指引（腿名 + 可直接执行的中文建议；422 的 details 就是它的投影） */
export const preflightFixHintSchema = z
  .object({
    leg: z.enum(['repo', 'deps', 'browser', 'auth', 'dataset']),
    message: z.string().min(1).max(1000),
  })
  .strict();

export type PreflightFixHint = z.infer<typeof preflightFixHintSchema>;

/** 预检结论（Run.preflight / 落库载体共用） */
export const preflightSchema = z
  .object({
    /** 档位（override 留痕：off/warn 能看出「这次是被人降级了」） */
    mode: z.enum(PREFLIGHT_MODES),
    /**
     * P0-5 补口（可选）：检查根来源与路径。
     * rootSource !== 'auto' 时，本次 repo/deps 扫的不是「按仓库自动定位」的那个目录，
     * 必须在结果里显式留痕（并附 fixHint），否则就是一条静默绕行通道。
     */
    rootSource: preflightRootSourceSchema.optional(),
    rootPath: z.string().max(4096).optional(),
    repo: preflightRepoSchema,
    deps: preflightDepsSchema,
    browser: preflightBrowserSchema,
    auth: preflightAuthSchema,
    dataset: preflightDatasetSchema,
    verdict: preflightVerdictSchema,
    fixHints: z.array(preflightFixHintSchema).max(20),
    /** 检查时刻（UTC ISO 毫秒） */
    checkedAt: isoDateTimeSchema.optional(),
  })
  .strict();

export type Preflight = z.infer<typeof preflightSchema>;


/**
 * 升级阶梯（plan §5 C1）：R0 role → R1 dispatch → R2 coord → R3 networkWait。
 * 顺序即优先级，**只允许在末尾追加**（已有 run 的通道记录按序号解读）。
 */
export const ESCALATION_CHANNELS = ['role', 'dispatch', 'coord', 'networkWait'] as const;
export type EscalationChannel = (typeof ESCALATION_CHANNELS)[number];
export const escalationChannelSchema = z.enum(ESCALATION_CHANNELS);

/** 通道在阶梯中的序号（1 起）；未知通道返回 0（调用方据此判非法） */
export function escalationRoundOf(channel: EscalationChannel): number {
  return ESCALATION_CHANNELS.indexOf(channel) + 1;
}

/** 下一档通道（阶梯末端返回 null = 无路可升） */
export function nextEscalationChannel(channel: EscalationChannel): EscalationChannel | null {
  const index = ESCALATION_CHANNELS.indexOf(channel);
  if (index < 0) return null;
  return ESCALATION_CHANNELS[index + 1] ?? null;
}

/** 升级预算（§5 C1：≤4 轮；单轮 ≤3 次） */
export const escalationOptionsSchema = z
  .object({
    /** 最多几轮（缺省 4 = 阶梯四档） */
    maxRounds: z.number().int().min(1).max(ESCALATION_CHANNELS.length).optional(),
    /** 单轮最多几次尝试（缺省 3；到第 3 次必须升级） */
    maxAttemptsPerRound: z.number().int().min(1).max(5).optional(),
  })
  .strict();
export type EscalationOptions = z.infer<typeof escalationOptionsSchema>;
export const ESCALATION_OPTIONS_DEFAULTS = { maxRounds: 4, maxAttemptsPerRound: 3 } as const;

/** 升级预算的规范取值（服务层与测试都走这里，不各写一份默认） */
export function resolveEscalationOptions(
  options?: EscalationOptions | null,
): { maxRounds: number; maxAttemptsPerRound: number } {
  return {
    maxRounds: options?.maxRounds ?? ESCALATION_OPTIONS_DEFAULTS.maxRounds,
    maxAttemptsPerRound: options?.maxAttemptsPerRound ?? ESCALATION_OPTIONS_DEFAULTS.maxAttemptsPerRound,
  };
}

/** 归因采集的规范取值 */
export function resolveAttributionOptions(
  options?: AttributionOptions | null,
): { enabled: boolean; reproduce: number } {
  return {
    enabled: options?.enabled ?? ATTRIBUTION_OPTIONS_DEFAULTS.enabled,
    reproduce: options?.reproduce ?? ATTRIBUTION_OPTIONS_DEFAULTS.reproduce,
  };
}

/** 通道探针的规范取值 */
export function resolveProbeOptions(
  options?: ProbeOptions | null,
): { channels: ProbeChannel[]; inputs: string[]; repeat: number } {
  return {
    channels: options?.channels === undefined ? [...PROBE_OPTIONS_DEFAULTS.channels] : [...options.channels],
    inputs: options?.inputs === undefined ? [...PROBE_OPTIONS_DEFAULTS.inputs] : [...options.inputs],
    repeat: options?.repeat ?? PROBE_OPTIONS_DEFAULTS.repeat,
  };
}

/** 预检模式的规范取值（缺省 enforce） */
export function resolvePreflightMode(options?: PreflightOptions | null): PreflightMode {
  return options?.mode ?? PREFLIGHT_OPTIONS_DEFAULTS.mode;
}

/** 预检代理口径的规范取值（缺省 system = 跟随系统代理） */
export function resolvePreflightProxyMode(options?: PreflightOptions | null): PreflightProxyMode {
  return options?.proxyMode ?? PREFLIGHT_OPTIONS_DEFAULTS.proxyMode;
}

/** 单轮升级记录的结果：pending=已排期未跑；failed=该轮失败；passed=该轮通过；blocked=外部阻塞（不产出结论） */
export const ESCALATION_RESULTS = ['pending', 'failed', 'passed', 'blocked'] as const;
export type EscalationResult = (typeof ESCALATION_RESULTS)[number];
export const escalationResultSchema = z.enum(ESCALATION_RESULTS);

/**
 * Run.escalations[] 的单条记录（plan §6.3）：通道 + 轮次 + 结果 + 关联 run。
 * 计数口径以框架自持的 run_item 结果为准，这张表是**审计轨迹**（谁在什么时候升到哪一档）。
 */
export const runEscalationSchema = z
  .object({
    channel: escalationChannelSchema,
    round: z.number().int().min(1).max(ESCALATION_CHANNELS.length),
    result: escalationResultSchema,
    /** 该轮对应/触发的 run（申请时就是那次失败的 run） */
    runId: z.string().min(1).max(160).optional(),
    /** 记录时刻（UTC ISO 毫秒） */
    recordedAt: isoDateTimeSchema.optional(),
    note: z.string().max(2000).optional(),
  })
  .strict();

export type RunEscalation = z.infer<typeof runEscalationSchema>;

/** 升级门禁请求（POST /api/v1/runs/{runId}/escalations） */
export const escalationRequestSchema = z
  .object({
    /** 本次失败所在的通道；缺省 = 该 run 已登记的通道，再缺省 role（R0） */
    channel: escalationChannelSchema.optional(),
    /** 套件运行必须点名用例；缺省取 run.caseId */
    caseId: z.string().min(1).max(160).optional(),
  })
  .strict();

export type EscalationRequest = z.infer<typeof escalationRequestSchema>;

/** 升级门禁答复（放行时 201 返回；拒绝走 409 + details） */
export const escalationDecisionSchema = z
  .object({
    runId: z.string().min(1).max(160),
    caseId: z.string().min(1).max(160),
    channel: escalationChannelSchema,
    round: z.number().int().min(1).max(ESCALATION_CHANNELS.length),
    nextChannel: escalationChannelSchema.nullable(),
    attemptsAtChannel: z.number().int().nonnegative(),
    maxAttemptsPerRound: z.number().int().min(1).max(5),
    remainingAttempts: z.number().int().nonnegative(),
    /** 本次登记的升级记录（已写入 run.escalations） */
    escalation: runEscalationSchema,
    note: z.string().max(2000),
  })
  .strict();

export type EscalationDecision = z.infer<typeof escalationDecisionSchema>;

// ============================================================================================
// 通道矩阵（P1-2 / plan §5 N2、§6.5）
//
// 矩阵 = 通道 × 输入方式 × repeat(3)：每格记录通过/失败次数与观测到的业务请求数，
// 用它回答「同一控件换通道就好 → 自动化通道问题；全通道都坏 → 才轮到产品/环境」。
// 它同时是 N1 归因 LOCATOR_CHANNEL_MISMATCH 与证据门 E1（crossChannelContrast）的证据源。
// 纪律：矩阵**常驻**（tags 含 probe 的运行不会被保留策略清理），因为它是可回放的对照证据。
// ============================================================================================

/** 输入方式：fill=一次填充，type=逐字输入（plan §5 N2 的 input 维） */
export const CONTRAST_INPUTS = ['fill', 'type'] as const;
export type ContrastInput = (typeof CONTRAST_INPUTS)[number];
export const contrastInputSchema = z.enum(CONTRAST_INPUTS);

/**
 * 矩阵结论：
 * - channel：存在「全通过」通道与「全失败」通道 → 对照成立，问题在通道（不是产品）；
 * - unstable：没有上述对照，但存在同格内时好时坏 → 时序问题；
 * - noContrast：其余（全通过 / 全失败 / 无差异）→ 不下结论。
 */
export const CONTRAST_VERDICTS = ['channel', 'unstable', 'noContrast'] as const;
export type ContrastVerdict = (typeof CONTRAST_VERDICTS)[number];
export const contrastVerdictSchema = z.enum(CONTRAST_VERDICTS);
export const CONTRAST_VERDICT_LABELS: Record<ContrastVerdict, string> = {
  channel: '通道问题（对照成立）',
  unstable: '不稳定（同格结果不一致）',
  noContrast: '无对照结论',
};

/** 每格默认重复次数（plan §5 N2：repeat=3） */
export const CONTRAST_PROBE_REPEAT = 3;

/** 矩阵单元格：一个通道 × 一种输入方式的聚合结果 */
export const contrastCellSchema = z
  .object({
    channel: escalationChannelSchema,
    input: contrastInputSchema,
    /** 通过次数（0..repeat） */
    pass: z.number().int().nonnegative(),
    /** 失败次数 */
    fail: z.number().int().nonnegative(),
    /** 该格观测到的业务检索请求总数（3 次之和）：用来区分「没触发」与「触发了但慢」 */
    netRequests: z.number().int().nonnegative(),
    /** 每轮的错误摘要（可选，最多 20 条） */
    notes: z.array(z.string().max(300)).max(20).optional(),
  })
  .strict();

export type ContrastCell = z.infer<typeof contrastCellSchema>;

/** 通道矩阵（常驻资源：随 run 落库，也可经 GET /runs/{id}/contrast-matrix 读取） */
export const contrastMatrixSchema = z
  .object({
    runId: z.string().min(1).max(160),
    caseId: z.string().min(1).max(160),
    /** 生成时间（UTC ISO 毫秒） */
    generatedAt: isoDateTimeSchema,
    /** 每格重复次数 */
    repeat: z.number().int().min(1).max(10),
    cells: z.array(contrastCellSchema).max(40),
    verdict: contrastVerdictSchema,
    /** 结论依据（中文，可直接展示） */
    reasons: z.array(z.string().max(500)).max(20),
    /** 常驻标记（含 probe 的矩阵不被保留策略清理；见 api listRunIdsForRetention） */
    tags: z.array(z.string().max(40)).max(10).optional(),
  })
  .strict();

export type ContrastMatrix = z.infer<typeof contrastMatrixSchema>;

/** 触发通道矩阵的请求体（POST /api/v1/runs/{runId}/probe） */
export const contrastProbeRequestSchema = z
  .object({
    /** 每格重复次数（缺省 CONTRAST_PROBE_REPEAT=3） */
    repeat: z.number().int().min(1).max(5).optional(),
    /** 自定义矩阵（缺省按 plan 的对照集合：role/fill、dispatch/fill、coord/type、networkWait/fill） */
    cells: z
      .array(z.object({ channel: escalationChannelSchema, input: contrastInputSchema }).strict())
      .max(20)
      .optional(),
  })
  .strict();

export type ContrastProbeRequest = z.infer<typeof contrastProbeRequestSchema>;


/** 运行选项（api-contract 附录 A.4；默认值即契约默认值） */
export const runOptionsSchema = z
  .object({
    retries: z.number().int().min(0).max(5).default(0),
    workers: z.number().int().min(1).max(4).default(1),
    timeoutMs: z.number().int().min(1000).max(3600000).default(60000),
    trace: z.enum(TRACE_MODES).default('retain-on-failure'),
    screenshot: z.enum(SCREENSHOT_MODES).default('only-on-failure'),
    video: z.enum(VIDEO_MODES).default('off'),
    headed: z.boolean().default(false),
    browser: browserSchema.default('chromium'),
    failOnFlaky: z.boolean().default(false),
    /** R6 增量：NL 已改但未重新生成时，是否允许继续运行（默认 false → 409 NL_STALE） */
    allowStaleNl: z.boolean().default(false),
    /**
     * v4 增量：本次运行强制使用的登录态档案（缺省 = 未指定，语义等价 null：按用例/系统继承解析）。
     * 刻意不用 .default(null)：ZodDefault 会把输出类型收紧成必填，连带迫使既有按字面量
     * 构造 RunOptions 的调用方补字段（违反零回归纪律）；规范取值统一用 resolveAuthProfileId()。
     */
    authProfileId: z.string().min(1).max(160).nullable().optional(),
    // ---------------------------------------------------------------- v2 增量
    /** 分片执行（官方 --shard=current/total；缺省 null = 不分片） */
    shard: z.object({ current: z.number().int().min(1).max(64), total: z.number().int().min(1).max(64) }).strict().nullable().optional(),
    /** 每个用例重复执行的次数（官方 repeat-each；缺省 1） */
    repeatEach: z.number().int().min(1).max(20).optional(),
    /** 失败上限（官方 max-failures；0 = 不限制） */
    maxFailures: z.number().int().min(0).max(1000).optional(),
    /** 官方 --forbid-only（CI 纪律；缺省 false） */
    forbidOnly: z.boolean().optional(),
    /** 全局超时毫秒（官方 globalTimeout；0 = 不限制） */
    globalTimeout: z.number().int().min(0).max(86400000).optional(),
    /** 项目级 use 覆盖（键白名单同 case.config.use；缺省 {} 表示不覆盖） */
    use: z.partialRecord(z.enum(CASE_CONFIG_USE_KEYS), z.union([z.string().max(4096), z.number(), z.boolean()])).optional(),
    /** 项目矩阵（缺省 [] = 单项目 pw-auto；每项都带 name） */
    projects: z
      .array(
        z
          .object({
            name: z.string().min(1).max(64),
            use: z.partialRecord(z.enum(CASE_CONFIG_USE_KEYS), z.union([z.string().max(4096), z.number(), z.boolean()])).optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    /** 断言配置（官方 testConfig.expect 子集；v3 扩 toHaveScreenshot / toMatchAriaSnapshot；缺省 {} = 不覆盖） */
    expect: caseExpectConfigSchema.optional(),
    // ---------------------------------------------------------------- v3 增量
    /**
     * 基线更新策略（官方 --update-snapshots=none|missing|all；缺省 none）。
     * 门禁口径（plan §4.4；以实际实现为准，与 api 侧注释同源）：
     * 1) 本框架只校验「显式 confirm」—— apps/api 的 RunService.create 取 body 的 confirm === true，
     *    交给 services/baseline-gate.ts 的 assertSnapshotUpdateConfirmed(mode, confirm)；
     *    非 none 且未确认 → 428 CONFIRM_REQUIRED，且不落库、不建工作区（该校验在 RunService.create 最前面）。
     * 2) plan 原文「只在 accept 之后允许」不是本门禁的独立前置，这里不判：它由既有 NL 门禁承担 ——
     *    RunService.create 调 assertNlGate，后者委派给 services/nl.ts 的 gateNl：
     *    draft/generating/invalid → 422 NL_NOT_GENERATED，stale → 409 NL_STALE（allowStaleNl 可放行），
     *    无 NL 的用例放行。两处各判一次必然漂移，所以这里不重复。
     * 3) 确认后的留痕：run.baseline-update / run.baseline-change 审计 + run_baseline_changes 台账，
     *    目的是禁止「改基线蒙过缺陷」。契约层只负责收口取值，门禁在服务层执行。
     */
    updateSnapshots: z.enum(UPDATE_SNAPSHOT_MODES).optional(),
    /** 快照路径模板（官方 snapshotPathTemplate；缺省 = 不发射该键，用官方默认布局） */
    snapshotPathTemplate: z.string().min(1).max(4096).optional(),
    /** 定位预检开关 + 预检结论回填（plan §4.1；缺省 resolveCheck = true；§4.14 locatorLint 缺省 warn） */
    validate: runValidateOptionsSchema.optional(),
    // -------------------------------------------------- P1 增量（plan §4.5 择跑 / §4.8 flaky 预算）
    /** 择跑（plan §4.5）；缺省 = 不择跑、全量执行（与 P0 一致） */
    selection: selectionSchema.optional(),
    /** flaky 预算（plan §4.8）；缺省 = 不设预算，判定口径仍只看 failOnFlaky */
    flakyBudget: flakyBudgetSchema.optional(),
    /**
     * P0-3 增量（可选，plan §5 N5 / §7 证据门禁）：本次运行要下的结论 + 申报的证据。
     * 放 options 里是刻意的 —— 它随 options_json 落库，不需要为「申报」再加一列；
     * 缺省 = 不下结论（普通运行完全不受影响，不会因为没申报就被拦）。
     */
    evidenceGate: evidenceGateClaimSchema.optional(),
    // -------------------------------------------------- P0-4 增量（plan §6.2 四组）
    /** 归因采集（enabled/reproduce）；缺省 = 不额外重复采集，reproduce=3 */
    attribution: attributionOptionsSchema.optional(),
    /** 通道矩阵探针（N2）：channels/inputs/repeat；缺省 = 不跑矩阵 */
    probe: probeOptionsSchema.optional(),
    /** 预检（N6）：mode 缺省 enforce；off 才完全不预检 */
    preflight: preflightOptionsSchema.optional(),
    /** 升级预算（C1）：maxRounds 缺省 4、maxAttemptsPerRound 缺省 3 */
    escalation: escalationOptionsSchema.optional(),
  })
  .strict();

/**
 * v2 运行选项的缺省值（与 v1 行为一致：分片关闭、不重复、不限制失败数、不禁止 only、
 * 无全局超时、不覆盖 use/projects、不覆盖 expect）。
 * 这些字段刻意用 .optional() 而非 .default()：避免把 RunOptions 输出类型收紧成必填，
 * 从而保证既有按字面量构造 RunOptions 的调用方零回归。
 */
export const RUN_OPTIONS_V2_DEFAULTS = {
  shard: null,
  repeatEach: 1,
  maxFailures: 0,
  forbidOnly: false,
  globalTimeout: 0,
  use: {},
  projects: [],
  expect: {},
} as const;

/**
 * v3 运行选项的缺省值（与 v2 行为一致：不更新基线、不覆盖快照路径、不做定位预检以外的任何新动作）。
 * 与 RUN_OPTIONS_V2_DEFAULTS 同样刻意保持 schema 侧 .optional()：不把 RunOptions 输出类型收紧成必填。
 */
export const RUN_OPTIONS_V3_DEFAULTS = {
  updateSnapshots: 'none',
  snapshotPathTemplate: null,
  // validate 的缺省值只有一处事实来源（RUN_VALIDATE_DEFAULTS）：这里不复制字面量，避免两处漂移
  validate: RUN_VALIDATE_DEFAULTS,
} as const;

export type RunOptions = z.infer<typeof runOptionsSchema>;

/** run 选项里 authProfileId 的规范取值：缺省/undefined → null（表示“按继承解析”） */
export function resolveAuthProfileId(options: Pick<RunOptions, 'authProfileId'>): string | null {
  return options.authProfileId ?? null;
}

/**
 * selection 的规范取值：缺省 / undefined / null → 全量执行（mode='all'，grep/since 均为 null）。
 * 服务层与 automation 一律走这里取值，避免各写一份默认值。
 */
export function resolveSelection(
  selection?: Selection | null,
): { mode: SelectionMode; grep: string | null; since: string | null } {
  return {
    mode: selection?.mode ?? SELECTION_DEFAULTS.mode,
    grep: selection?.grep ?? null,
    since: selection?.since ?? null,
  };
}

/** flakyBudget 的规范取值：缺省 → 不设率上限、不禁止连续 flaky（与 P0 一致） */
export function resolveFlakyBudget(
  budget?: FlakyBudget | null,
): { maxRate: number | null; forbidRepeat: boolean } {
  return {
    maxRate: budget?.maxRate ?? FLAKY_BUDGET_DEFAULTS.maxRate,
    forbidRepeat: budget?.forbidRepeat ?? FLAKY_BUDGET_DEFAULTS.forbidRepeat,
  };
}

export const runStatsSchema = z
  .object({
    expected: z.number().int().nonnegative(),
    unexpected: z.number().int().nonnegative(),
    flaky: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  })
  .strict();

export type RunStats = z.infer<typeof runStatsSchema>;

export const environmentFingerprintSchema = z
  .object({
    node: z.string().min(1),
    playwright: z.string().min(1),
    browser: z.string().min(1),
    os: z.string().min(1),
    timezone: z.string().min(1),
  })
  .strict();

export type EnvironmentFingerprint = z.infer<typeof environmentFingerprintSchema>;

export const runDiagnosticsSchema = z
  .object({
    playwrightCliPath: z.string(),
    command: z.array(z.string()),
    specPath: z.string().nullable(),
    reportPath: z.string().nullable(),
    workspaceDir: z.string(),
    warnings: z.array(z.string()),
    /**
     * P0-3 增量（可选）：证据门结论的**落库载体**（写在既有 runs.diagnostics_json 里，不新增列）。
     * 对外只以 run.evidenceGate 呈现（服务层读的时候从 diagnostics 摘出来），
     * 这样同一事实在响应里只出现一次，落库侧又不必为新结构改表。
     */
    evidenceGate: evidenceGateSchema.optional(),
    /** P1-3 增量（可选）：预检结论的落库载体（同 evidenceGate，对外以 run.preflight 呈现） */
    preflight: preflightSchema.optional(),
  })
  .strict();

export type RunDiagnostics = z.infer<typeof runDiagnosticsSchema>;

export const runErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    detail: z.unknown().optional(),
  })
  .strict();

export type RunError = z.infer<typeof runErrorSchema>;


// ============================================================================================
// 归因两维（P0-2 / plan §5 N1、§6.1、§6.3）
//
// 与失败分类的分工（一句话）：DIAGNOSIS_CATEGORIES 回答「这是哪一类错误」（7 类 + UNKNOWN，**不变**），
// 归因维度回答「该往哪个方向修」。没有第二维时，6 次 run 全判 TIMEOUT_WAIT，没人发现是「事件没触发检索」。
//
// 纪律（契约层只收口词表，判定在 apps/api/src/diagnosis.ts，纯规则、无 LLM、无网络）：
// - 维度与信号**只允许追加**，禁止改名/删除：前端与下游按名字断言；
// - 证据查不到时 dimension 必须是 'unknown'，signals 必须是空数组 —— 契约层不给「猜」留字段；
// - 'data' / 'product' 两个维度在 P0-2 还没有能自证的规则（数据问题要 N5 证据门、产品缺陷要 E1+E2），
//   词表先占位，等证据齐了再由规则产出，绝不先填一个看起来合理的维度。
// ============================================================================================

/** 归因维度 6 类（顺序即报表顺序；plan §5 N1） */
export const ATTRIBUTION_DIMENSIONS = [
  'channel', // 通道：role/dispatch/坐标/网络等待等自动化手段本身的问题
  'timing', // 时序：就绪条件不足，同一断言时好时坏
  'data', // 数据：测试数据本身不满足前提（需 N5 证据）
  'environment', // 环境：代理/浏览器/网络等运行环境差异
  'product', // 产品：被测系统缺陷（需 N5 的 E1 矩阵 + E2 产品侧证据）
  'unknown', // 未知：证据不足，不得臆造
] as const;
export type AttributionDimension = (typeof ATTRIBUTION_DIMENSIONS)[number];
export const attributionDimensionSchema = z.enum(ATTRIBUTION_DIMENSIONS);

/** 归因信号 6 个（plan §5 N1；顺序即报表顺序，也是多信号时的稳定排序口径） */
export const ATTRIBUTION_SIGNALS = [
  'NO_SIDE_EFFECT_INPUT', // 断言/超时失败，且失败前没有相关网络请求（输入没产生副作用）
  'EVENT_NOT_APPLIED', // click/dispatch 返回成功，但目标状态没变（事件没生效）
  'LOCATOR_CHANNEL_MISMATCH', // 通道矩阵里 role 失败而坐标成功
  'TIMING_NOT_READY', // 同一断言多次结果不一致
  'PROXY_INTERCEPTED', // 直连可达、浏览器失败，且经过代理
  'CHANNEL_BINARY_MISMATCH', // 直连可达、浏览器失败，且浏览器二进制/通道与预期不一致
] as const;
export type AttributionSignal = (typeof ATTRIBUTION_SIGNALS)[number];
export const attributionSignalSchema = z.enum(ATTRIBUTION_SIGNALS);

/**
 * 证据不足的固定标注词（铁律：dimension='unknown' 时必须显式写出「证据不足」）。
 * 放进契约而不是散在 api 里：前端、报告、测试三处要对同一个词断言。
 */
export const ATTRIBUTION_INSUFFICIENT_EVIDENCE = '证据不足';

/**
 * 归因结论（Run.attribution / RunItem.attribution 共用同一形状）。
 * - dimension：主维度（一条结论只给一个主维度，避免「既通道又环境」各打五十大板）；
 * - signals：命中的信号（可多个，按 ATTRIBUTION_SIGNALS 顺序稳定排序；证据不足时必须是 []）；
 * - evidenceRefs：判定所依据的已采证据原文（中文短句，可直接展示；不做二次推断）；
 * - note：补充说明；dimension='unknown' 时必填，且以 ATTRIBUTION_INSUFFICIENT_EVIDENCE 开头。
 */
export const attributionSchema = z
  .object({
    dimension: attributionDimensionSchema,
    signals: z.array(attributionSignalSchema).max(ATTRIBUTION_SIGNALS.length),
    evidenceRefs: z.array(z.string().max(2000)).max(50),
    note: z.string().max(2000).optional(),
  })
  .strict()
  .refine((value) => value.dimension !== 'unknown' || value.note !== undefined, {
    message: '归因维度为 unknown 时必须显式标注证据不足的原因（note）',
    path: ['note'],
  })
  .refine((value) => value.dimension !== 'unknown' || value.signals.length === 0, {
    message: '归因维度为 unknown 时不得发射 signals（证据不足时臆造信号等于编结论）',
    path: ['signals'],
  });

export type RunAttribution = z.infer<typeof attributionSchema>;
/** 分片状态（plan §4.6：每个分片各自出一份 blob，合并成功后统一成一条 run） */
export const RUN_SHARD_STATUSES = ['pending', 'running', 'passed', 'failed', 'missing'] as const;
export type RunShardStatus = (typeof RUN_SHARD_STATUSES)[number];

export const runShardSchema = z
  .object({
    /** 分片序号（官方 --shard=current/total，1 起） */
    current: z.number().int().min(1).max(64),
    total: z.number().int().min(1).max(64),
    /** 该分片的 blob 报告路径（未生成时为 null） */
    blobPath: z.string().min(1).max(1024).nullable(),
    status: z.enum(RUN_SHARD_STATUSES),
  })
  .strict();

export type RunShard = z.infer<typeof runShardSchema>;

export const runSchema = z
  .object({
    id: resourceIdSchema,
    kind: runKindSchema,
    caseId: resourceIdSchema.nullable(),
    suiteId: resourceIdSchema.nullable(),
    datasetId: resourceIdSchema.nullable(),
    options: runOptionsSchema,
    status: runStatusSchema,
    queuePosition: z.number().int().min(1).nullable(),
    requestedAt: isoDateTimeSchema,
    startedAt: isoDateTimeSchema.nullable(),
    finishedAt: isoDateTimeSchema.nullable(),
    cancelRequestedAt: isoDateTimeSchema.nullable(),
    exitCode: z.number().int().nullable(),
    stats: runStatsSchema,
    itemsCount: z.number().int().nonnegative(),
    artifactsCount: z.number().int().nonnegative(),
    environment: environmentFingerprintSchema,
    error: runErrorSchema.nullable(),
    diagnostics: runDiagnosticsSchema,
    idempotencyKey: z.string().nullable(),
    /** v4 增量（可选）：本次运行的登录态解析摘要（无登录态/未解析 → null） */
    auth: runAuthSnapshotSchema.nullable().optional(),
    /** v4 增量（可选）：逐用例解析明细（套件运行时多条目） */
    authCases: z.array(runAuthCaseSchema).optional(),
    /** v4 R3 增量（可选）：本次运行是否允许 heal——AUTH_* 归因的失败一律 false（先修登录态再 heal） */
    healable: z.boolean().optional(),
    /** v3 增量（可选）：分片执行明细（缺省 = 未分片；分片运行时逐条登记） */
    shards: z.array(runShardSchema).max(64).optional(),
    /** v3 增量（可选）：分片合并是否不完整（某分片崩 → 只合并成功的 blob，标 true） */
    mergedPartial: z.boolean().optional(),
    /**
     * P0-2 增量（可选，plan §6.3）：运行级归因 —— 对本次失败项的归纳（主维度 + 信号 + 证据）。
     * 缺省 = 没有可归因的失败项（全通过 / 交给引擎前就终态）。有归因时才发射，旧读取方不受影响。
     */
    attribution: attributionSchema.optional(),
    /**
     * P0-3 增量（可选，plan §6.3）：证据门结论（结论 + 违规明细 + 判定依据）。
     * 缺省 = 本次运行没有申报结论，或该结论没走门禁。
     */
    evidenceGate: evidenceGateSchema.optional(),
    /**
     * P0-4 增量（可选，plan §6.3 / §5 C1）：升级轨迹 —— 每一轮「在哪个通道、第几轮、什么结果」。
     * 缺省 = 没有升级过（普通运行照旧）。计数口径以 run_item 结果为准，这里只是审计轨迹。
     */
    escalations: z.array(runEscalationSchema).max(16).optional(),
    /**
     * P1-2 增量（可选，plan §5 N2 / §6.5）：通道矩阵（常驻）. 缺省 = 还没跑过探针。
     * 常驻语义：带 tags 含 probe 的矩阵不会被保留策略清理（对照证据要能回放）。
     */
    contrastMatrix: contrastMatrixSchema.optional(),
    /**
     * P1-3 增量（可选，plan §6.3）：预检结论（五条腿 + verdict + fixHints）。
     * 缺省 = 没做预检（P0 行为）；enforce 红灯时根本不会有 run，所以这里的 fail 只会是
     * 「warn/off 降级下留痕的预检红灯」——正好用来回答「这次为什么带着红灯跑了」。
     */
    preflight: preflightSchema.optional(),
  })
  .strict();

export type Run = z.infer<typeof runSchema>;

export const RUN_ITEM_ATTEMPT_STATUSES = ['passed', 'failed', 'timedOut', 'skipped', 'interrupted'] as const;
export type RunItemAttemptStatus = (typeof RUN_ITEM_ATTEMPT_STATUSES)[number];

/**
 * 失败分类（plan §4.2 失败分类器 v2）。
 * 前 7 类是规则命中的确定类别；UNKNOWN 是「规则都没命中」的兜底 ——
 * 保留它而不是硬塞进某一类，才能让「失败项 100% 有 category」这条指标不靠猜。
 */
export const DIAGNOSIS_CATEGORIES = [
  'STRICT_MODE_VIOLATION',
  'ACTIONABILITY_INTERCEPTED',
  'TIMEOUT_WAIT',
  'NET_ERROR',
  'ASSERTION_MISMATCH',
  'NAVIGATION',
  'AUTH',
  'UNKNOWN',
] as const;
export type DiagnosisCategory = (typeof DIAGNOSIS_CATEGORIES)[number];
export const diagnosisCategorySchema = z.enum(DIAGNOSIS_CATEGORIES);

export const errorLocationSchema = z
  .object({
    file: z.string(),
    line: z.number().int().min(0),
    column: z.number().int().min(0),
  })
  .strict();

export type ErrorLocation = z.infer<typeof errorLocationSchema>;

export const runItemErrorSchema = z
  .object({
    message: z.string(),
    stack: z.string().optional(),
    snippet: z.string().optional(),
    location: errorLocationSchema.optional(),
  })
  .strict();

export type RunItemError = z.infer<typeof runItemErrorSchema>;

/** test.step 轨迹（官方 JSON 报告 steps[] 的递归形状） */
export interface StepTrace {
  title: string;
  durationMs: number;
  error: string | null;
  steps?: StepTrace[];
}

export const stepTraceSchema: z.ZodType<StepTrace> = z.lazy(() =>
  z
    .object({
      title: z.string(),
      durationMs: z.number(),
      error: z.string().nullable(),
      steps: z.array(stepTraceSchema).optional(),
    })
    .strict(),
);

export const attachmentRefSchema = z
  .object({
    name: z.string(),
    contentType: z.string(),
    artifactId: z.string().nullable(),
  })
  .strict();

export type AttachmentRef = z.infer<typeof attachmentRefSchema>;

/**
 * 失败诊断（plan §4.2）：category 由确定性规则分类器给出（verdictBasis 仍为 computed）。
 * evidence 是「为什么这么判」的原文片段（错误串/选择器/状态码），recommendations 是可执行建议。
 * 仅在失败项出现；通过项不落该字段（缺省 = 无诊断，旧读取方不受影响）。
 */
export const runItemDiagnosisSchema = z
  .object({
    category: diagnosisCategorySchema,
    /** 判定依据（原始证据片段，按出现顺序；不做二次加工） */
    evidence: z.array(z.string().max(2000)).max(50),
    /** 可执行建议（中文，可直接展示给用户） */
    recommendations: z.array(z.string().max(2000)).max(20),
  })
  .strict();

export type RunItemDiagnosis = z.infer<typeof runItemDiagnosisSchema>;

export const runItemAttemptSchema = z
  .object({
    attempt: z.number().int().nonnegative(),
    status: z.enum(RUN_ITEM_ATTEMPT_STATUSES),
    durationMs: z.number().nonnegative(),
    startTime: looseDateTimeSchema,
    error: runItemErrorSchema.nullable(),
    /** 官方 results[].errors[] 全量（architecture §9.3：不裁剪） */
    errors: z.array(runItemErrorSchema).optional(),
    errorHash: z.string(),
    steps: z.array(stepTraceSchema),
    attachments: z.array(attachmentRefSchema),
    stdout: z.string(),
    stderr: z.string(),
    truncated: z.boolean(),
  })
  .strict();

export type RunItemAttempt = z.infer<typeof runItemAttemptSchema>;

export const runItemSchema = z
  .object({
    itemKey: z.string().min(1),
    caseId: resourceIdSchema,
    rowIndex: z.number().int().nonnegative().nullable(),
    title: z.string(),
    projectName: z.string().nullable(),
    outcome: itemOutcomeSchema,
    durationMs: z.number().nonnegative(),
    attempts: z.array(runItemAttemptSchema),
    /** v3 增量（可选）：失败诊断（分类 + 证据 + 建议）；通过项不落该字段 */
    diagnosis: runItemDiagnosisSchema.optional(),
    /**
     * P0-2 增量（可选，plan §6.3）：逐项归因（维度 + 信号 + 证据）。
     * 与 diagnosis 同一纪律：只在失败项出现；证据不足时 dimension='unknown' 且 signals=[]。
     */
    attribution: attributionSchema.optional(),
    /**
     * P0-3 增量（可选，plan §6.3）：逐项证据门结论。
     * P0-3 只做运行级（结论是对整次运行的）；逐项结论由 C1 升级控制器（P1-4）产出时再填，
     * 契约先占位 —— 不留「等实现时再改契约」的悬空。
     */
    evidenceGate: evidenceGateSchema.optional(),
  })
  .strict();

export type RunItem = z.infer<typeof runItemSchema>;

/** 创建运行的请求（api-contract §5.3 + 附录 A.4） */
export const runTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('case'), caseId: z.string().min(1).max(160) }).strict(),
  z.object({ kind: z.literal('suite'), suiteId: z.string().min(1).max(160) }).strict(),
]);

export type RunTarget = z.infer<typeof runTargetSchema>;

export const createRunRequestSchema = z
  .object({
    target: runTargetSchema,
    datasetId: z.string().min(1).max(160).optional(),
    options: runOptionsSchema.optional(),
    reason: z.string().max(200).optional(),
    /**
     * 破坏性操作的显式确认（v6 增量）：与既有 CONFIRM_REQUIRED(428) 机制同口径 ——
     * 基线更新（options.updateSnapshots != none）等操作要求 body 里 confirm:true，
     * 缺省 false/省略 = 未确认。不引入 X-Confirm 等新通道（regression 归档 / agents 脚手架都走 body）。
     */
    confirm: z.boolean().optional(),
  })
  .strict();

export type CreateRunRequest = z.infer<typeof createRunRequestSchema>;

export const runListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  status: runStatusSchema.optional(),
  caseId: z.string().min(1).max(160).optional(),
  suiteId: z.string().min(1).max(160).optional(),
});

export type RunListQuery = z.infer<typeof runListQuerySchema>;

export const runItemListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['asc', 'desc']).default('asc'),
  status: itemOutcomeSchema.optional(),
  rowIndex: z.coerce.number().int().min(0).optional(),
});

export type RunItemListQuery = z.infer<typeof runItemListQuerySchema>;

/** 单次执行最大保留 stdout/stderr 字节数（architecture §9.3：>8 KiB 截断并标记） */
export const STREAM_TRUNCATE_BYTES = 8 * 1024;

/** itemKey 生成规则（api-contract §5.2，唯一实现） */
export function buildItemKey(caseId: string, rowIndex: number | null, duplicateIndex?: number): string {
  const base = rowIndex === null ? caseId : `${caseId}#row:${rowIndex}`;
  return duplicateIndex === undefined ? base : `${base}#idx:${duplicateIndex}`;
}

/** 从 itemKey 反解 caseId（itemKey 以 caseId 开头，见 §5.2） */
export function caseIdFromItemKey(itemKey: string): string {
  const hashIndex = itemKey.indexOf('#');
  return hashIndex === -1 ? itemKey : itemKey.slice(0, hashIndex);
}

/** itemKey 中解析行号（无行号返回 null） */
export function rowIndexFromItemKey(itemKey: string): number | null {
  const match = /#row:(\d+)/.exec(itemKey);
  if (!match) return null;
  const value = Number.parseInt(match[1] ?? '', 10);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** 状态判定唯一口径（api-contract §5.1） */
export function deriveRunStatus(input: {
  stats: RunStats;
  exitCode: number | null;
  failOnFlaky: boolean;
}): 'passed' | 'failed' {
  const flakyFails = input.failOnFlaky && input.stats.flaky > 0;
  const ok = input.stats.unexpected === 0 && !flakyFails && input.exitCode === 0;
  return ok ? 'passed' : 'failed';
}

export const EMPTY_RUN_STATS: RunStats = { expected: 0, unexpected: 0, flaky: 0, skipped: 0, durationMs: 0 };