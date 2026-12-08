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