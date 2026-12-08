/**
 * 通用合同：错误码目录、错误信封、分页容器、时间与 ID 约束。
 * 权威来源：docs/api-contract.md §0、§10、附录 A.1/A.2。
 *
 * 约束：本文件是前后端唯一事实来源；apps/api 与 apps/web 不得各自复写错误码。
 */

import { z } from 'zod';

/** 固定错误码枚举（既有 39 项 + v4 增量 11 项 + v5 增量 6 项 + v6 增量 1 项 + P1 增量 1 项 = 58 项；见 api-contract §10，只允许追加，禁止改名） */
export const ERROR_CODES = [
  'INVALID_JSON',
  'INVALID_PATH',
  'PATH_FORBIDDEN',
  'CAPABILITY_DISABLED',
  'NOT_FOUND',
  'METHOD_NOT_ALLOWED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'BASELINE_SCOPE_MISMATCH',
  'COMPARISON_SCOPE_MISMATCH',
  'SESSION_NOT_READY',
  'CONFIRM_REQUIRED',
  'VALIDATION_FAILED',
  'INVALID_STEP',
  'UNKNOWN_COLUMN',
  'INVALID_DATASET',
  'EMPTY_DATASET',
  'ROW_LIMIT_EXCEEDED',
  'ROW_TOO_LARGE',
  'UNKNOWN_CASE',
  'RUN_NOT_TERMINAL',
  'TOO_MANY_RUNS',
  'TOO_MANY_MCP_SESSIONS',
  'NOT_IMPLEMENTED',
  'SUBPROCESS_ERROR',
  'ENGINE_ERROR',
  'TOOL_TIMEOUT',
  'RUN_TIMEOUT',
  'RUN_INTERRUPTED',
  'INTERNAL_ERROR',
  // R6/R7 增量（NL 与 harness 入口）
  'NL_NOT_GENERATED',
  'NL_STALE',
  'NL_GENERATION_CONFLICT',
  'NL_GENERATION_TIMEOUT',
  'NL_SUBMIT_INVALID',
  'NL_RULE_FALLBACK_DISABLED',
  'HARNESS_NOT_SUPPORTED',
  // v4 增量（被测系统与登录态）：下游按名字断言，禁止改名/删除
  'SYSTEM_NOT_FOUND',
  'SYSTEM_AMBIGUOUS',
  'AUTH_PROFILE_NOT_FOUND',
  'AUTH_PROFILE_UNAVAILABLE',
  'AUTH_PROFILE_EXPIRED',
  'AUTH_PROFILE_INVALID',
  'AUTH_PROFILE_IN_USE',
  'AUTH_CAPTURE_FAILED',
  'AUTH_SETUP_FAILED',
  'AUTH_EXPIRED_AT_RUNTIME',
  'AUTH_SELF_HEAL_FAILED',
  // v5 增量（业务语义：多步骤组合复用）；下游按名字断言，禁止改名/删除
  'SEMANTIC_NOT_FOUND',
  'SEMANTIC_CYCLE',
  'SEMANTIC_DEPTH_EXCEEDED',
  'SEMANTIC_PARAM_MISSING',
  'SEMANTIC_EXPANSION_LIMIT',
  'SEMANTIC_IN_USE',
  // v6 增量（P0 治理：serial 用例与重试/并行冲突）；下游按名字断言，禁止改名/删除
  'SERIAL_CONFLICT',
  // P1 增量（plan §4.5 择跑 changed 模式）：规格目录不在 git 工作树内 → 官方 --only-changed 不可用。
  // 语义要求调用方退回 lastFailed（或改为全量执行）；文案见 NOT_A_GIT_WORKTREE_MESSAGE，
  // 且必须把「可退回 lastFailed」写出来，否则用户只看到报错而没有出路。
  'NOT_A_GIT_WORKTREE',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorCodeSchema = z.enum(ERROR_CODES);

/** 错误码 → HTTP 状态（api-contract §10 逐条映射） */
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  INVALID_JSON: 400,
  INVALID_PATH: 400,
  PATH_FORBIDDEN: 403,
  CAPABILITY_DISABLED: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  VERSION_CONFLICT: 409,
  IDEMPOTENCY_CONFLICT: 409,
  BASELINE_SCOPE_MISMATCH: 409,
  COMPARISON_SCOPE_MISMATCH: 409,
  SESSION_NOT_READY: 409,
  CONFIRM_REQUIRED: 428,
  VALIDATION_FAILED: 422,
  INVALID_STEP: 422,
  UNKNOWN_COLUMN: 422,
  INVALID_DATASET: 422,
  EMPTY_DATASET: 422,
  ROW_LIMIT_EXCEEDED: 422,
  ROW_TOO_LARGE: 422,
  UNKNOWN_CASE: 422,
  RUN_NOT_TERMINAL: 422,
  TOO_MANY_RUNS: 429,
  TOO_MANY_MCP_SESSIONS: 429,
  NOT_IMPLEMENTED: 501,
  SUBPROCESS_ERROR: 502,
  ENGINE_ERROR: 502,
  TOOL_TIMEOUT: 504,
  RUN_TIMEOUT: 504,
  RUN_INTERRUPTED: 502,
  INTERNAL_ERROR: 500,
  NL_NOT_GENERATED: 422,
  NL_STALE: 409,
  NL_GENERATION_CONFLICT: 409,
  NL_GENERATION_TIMEOUT: 504,
  NL_SUBMIT_INVALID: 422,
  NL_RULE_FALLBACK_DISABLED: 403,
  HARNESS_NOT_SUPPORTED: 422,
  // v4 增量：资源不存在类 → 404；登录态前置条件不满足/冲突 → 409；请求数据非法 → 422；上游抓取/setup 失败 → 502
  SYSTEM_NOT_FOUND: 404,
  SYSTEM_AMBIGUOUS: 422,
  AUTH_PROFILE_NOT_FOUND: 404,
  AUTH_PROFILE_UNAVAILABLE: 409,
  AUTH_PROFILE_EXPIRED: 422,
  AUTH_PROFILE_INVALID: 422,
  AUTH_PROFILE_IN_USE: 409,
  AUTH_CAPTURE_FAILED: 502,
  AUTH_SETUP_FAILED: 502,
  AUTH_EXPIRED_AT_RUNTIME: 409,
  AUTH_SELF_HEAL_FAILED: 502,
  // v5 增量：不存在 → 404；仍被引用（删除冲突）→ 409；环路/超深/参数缺失/展开超限 → 422
  SEMANTIC_NOT_FOUND: 404,
  SEMANTIC_CYCLE: 422,
  SEMANTIC_DEPTH_EXCEEDED: 422,
  SEMANTIC_PARAM_MISSING: 422,
  SEMANTIC_EXPANSION_LIMIT: 422,
  SEMANTIC_IN_USE: 409,
  // v6 增量：serial 与 retries/workers/repeatEach 冲突属于「请求数据非法」→ 422（计划 §4.7：冲突就报错，不静默降级）
  SERIAL_CONFLICT: 422,
  // P1 增量：changed 择跑要求规格目录在 git 工作树内；环境前提不满足属于「请求条件不可用」→ 422（可退回 lastFailed）
  NOT_A_GIT_WORKTREE: 422,
};

/**
 * NOT_A_GIT_WORKTREE 的固定文案（plan §4.5 changed 模式）。
 * 为什么放进契约：这条错误的唯一可执行出路是「退回 lastFailed」——文案散落在各调用点就会丢掉它；
 * 服务层直接引用本常量，测试也据此断言「必须提示可退回 lastFailed」。
 */
export const NOT_A_GIT_WORKTREE_MESSAGE =
  '规格目录不在 git 工作树内，无法使用 --only-changed 择跑；请退回 lastFailed 择跑，或改为全量执行';

export const errorDetailSchema = z
  .object({
    path: z.string(),
    message: z.string(),
  })
  .strict();

export type ErrorDetail = z.infer<typeof errorDetailSchema>;

/** 统一错误信封（api-contract 附录 A.1） */
export const errorEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: errorCodeSchema,
        message: z.string().min(1),
        details: z.array(errorDetailSchema).optional(),
        requestId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

/** 分页容器（api-contract 附录 A.2） */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export function makePageSchema<T extends z.ZodType>(itemSchema: T): z.ZodType<Page<z.infer<T>>> {
  return z
    .object({
      items: z.array(itemSchema),
      nextCursor: z.string().nullable(),
      hasMore: z.boolean(),
    })
    .strict() as unknown as z.ZodType<Page<z.infer<T>>>;
}

/** 列表通用查询：limit(1..100，默认 20) + cursor + order */
export const paginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
});

export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

/** 时间：UTC ISO-8601 毫秒（api-contract §0） */
export const ISO_UTC_MS_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const isoDateTimeSchema = z
  .string()
  .regex(ISO_UTC_MS_PATTERN, '必须是 UTC ISO-8601 毫秒时间（如 2026-11-11T02:03:04.567Z）');

/** 外部来源（引擎/官方报告）的时间串：只要求非空，不强制格式，避免伪造校验失败 */
export const looseDateTimeSchema = z.string().min(1);

/**
 * 用户填写的 ISO-8601 日期时间（plan §4.10 时钟族参数）：必须显式带时区偏移（Z 或 ±HH:MM）。
 * 与 isoDateTimeSchema 的分工：那一个是**框架自己的** UTC 毫秒口径（写库/接口），
 * 这一个用于**用户填写的时间参数** —— 不带偏移的 `2027-01-01T00:00:00` 语义取决于执行机时区，
 * 跨机器复现会变成另一个瞬间，所以直接拒收。
 */
export const ISO_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;


/**
 * 闰年判定（格里高利历：4 年一闰、百年不闰、400 年再闰）。
 * 年份 0 按同一规则判定（0 % 400 === 0 → 闰年），与 ISO-8601 的 proleptic 口径一致。
 */
function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** 某年某月的天数（调用方已保证 month 在 1..12；2 月按闰年判定） */
function daysInMonthOf(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

/**
 * 严格校验 ISO-8601 日期时间：形状（正则）+ 语义（分量范围、当月天数、Date.parse 可解析）。
 * 只接受字符串（函数 / Date 对象一律 false）—— 时钟参数只收 ISO 时间或毫秒（plan §4.10）。
 *
 * 当月天数**不用 Date.UTC 反推**：Date.UTC 会把 0..99 的 year 映射成 1900+（t8 评审 CF4），
 * 于是 0000-02-29（0000 能被 400 整除，是闰年）会被误判成非法。这里改为纯算术闰年判定，
 * 对任意年份都成立；Date.parse 只用于最终确认偏移与时间串整体可解析。
 */
export function isIsoDateTime(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_TIME_PATTERN.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (day < 1 || day > daysInMonthOf(year, month)) return false;
  return Number.isFinite(Date.parse(value));
}

/** 时钟族的 ISO 时间参数 schema（长度 20..64；最短合法值 2027-01-01T00:00:00Z 恰好 20 字符） */
export const isoDateTimeParamSchema = z
  .string()
  .min(20)
  .max(64)
  .refine(isIsoDateTime, {
    message: '必须是带时区偏移的 ISO-8601 时间（如 2027-01-01T00:00:00Z 或 2027-01-01T08:00:00+08:00）',
  });

/** 不透明资源 id（api-contract §0：≥16 字符、稳定、不可猜测） */
export const resourceIdSchema = z.string().min(1).max(160);

/** http(s) 绝对地址（只校验形状：协议 + 主机，禁止空白字符） */
export const httpUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^https?:\/\/[^\s]+$/i, '必须是 http(s) 绝对地址，例如 https://app.example.com');

export const idempotencyKeySchema = z
  .string()
  .regex(/^[\x21-\x7e]{8,64}$/, 'Idempotency-Key 必须是 8..64 个可见 ASCII 字符');

/** 审计动作名（audit_log.action） */
export const AUDIT_ACTIONS = [
  'case.create',
  'case.update',
  'case.delete',
  'dataset.create',
  'dataset.update',
  'dataset.delete',
  'dataset.rows.replace',
  'suite.create',
  'suite.update',
  'suite.delete',
  'suite.cases.replace',
  'run.create',
  'run.cancel',
  'baseline.create',
  'baseline.default',
  'baseline.archive',
  'comparison.create',
  'scaffold.create',
  'mcp.session.create',
  'mcp.tool.call',
  'mcp.session.close',
  'cli.exec',
  // v4 增量（登录态审计）
  'auth.local.allow',
  'auth.profile.create',
  'auth.profile.capture',
  'auth.profile.delete',
  'auth.profile.verify',
  'auth.setup.run',
  // v5 增量（业务语义审计）
  'semantic.create',
  'semantic.update',
  'semantic.delete',
  'semantic.accept',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];