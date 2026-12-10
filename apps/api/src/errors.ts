/**
 * 统一错误类型：所有业务错误都必须携带**机器可读错误码**（api-contract §10）。
 * HTTP 层只做「AppError → 错误信封」的映射，不再自行拼错误码。
 */

import { ERROR_CODES, ERROR_HTTP_STATUS, type ErrorCode, type ErrorDetail } from '@pw-auto/contracts';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: ErrorDetail[] | undefined;

  constructor(code: ErrorCode, message: string, details?: ErrorDetail[], status?: number) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status ?? ERROR_HTTP_STATUS[code];
    this.details = details;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function notFound(message: string): AppError {
  return new AppError('NOT_FOUND', message);
}

export function validationFailed(message: string, details?: ErrorDetail[]): AppError {
  return new AppError('VALIDATION_FAILED', message, details);
}

/**
 * v3：串行（serial）用例与「重试/并行」配置冲突（plan §4.7「serial 用例与零重试保护」）。
 *
 * 收口点（唯一一处）：contracts 的 ERROR_CODES 追加 SERIAL_CONFLICT(422) 后这里自动生效；
 * 在该码落地之前退回 VALIDATION_FAILED(422) —— HTTP 状态口径不变，码名退化但不阻断。
 * 纪律：不在 apps/api 侧自建第二份错误码枚举（common.ts 明确禁止两处各写一份）。
 */
const SERIAL_CONFLICT_CODE: ErrorCode = (ERROR_CODES as readonly string[]).includes('SERIAL_CONFLICT')
  ? ('SERIAL_CONFLICT' as ErrorCode)
  : 'VALIDATION_FAILED';

/** serial 冲突：单一构造点，避免码名/状态码在多处漂移 */
export function serialConflict(message: string, details: ErrorDetail[]): AppError {
  return new AppError(SERIAL_CONFLICT_CODE, message, details);
}

/**
 * 说明：t27（t10 评审 S1）把择跑 changed 改成框架级快照语义后，api 不再产生 NOT_A_GIT_WORKTREE。
 * 契约里的该码与 NOT_A_GIT_WORKTREE_MESSAGE 仍保留（历史响应/前端映射与将来批模式可能引用），
 * 但 apps/api 不再有构造点 —— 因此这里删掉了原来的 notGitWorktree 辅助函数，避免留下死代码。
 */

/**
 * P0-3（plan §5 N5 / §7 证据门禁）：结论与机器证据不匹配 → 422 EVIDENCE_GATE_UNMET。
 *
 * details 的 path 用**违规规则名**（机器码，如 PRODUCT_DEFECT_REQUIRES_E1_E2），message 用中文说明 ——
 * 调用方据此知道「缺哪一类证据」，而不是只收到一句「证据不足」。
 */
export function evidenceGateUnmet(message: string, details?: ErrorDetail[]): AppError {
  return new AppError('EVIDENCE_GATE_UNMET', message, details);
}

/** 断言辅助：便于在 service 内表达「必须存在」的前置条件 */
export function assertFound<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) throw notFound(message);
  return value;
}

/**
 * 官方适配层（`@pw-auto/automation` 的 AutomationError）→ AppError。
 *
 * 纪律：适配层抛出的错误码与 api-contract §10 同名（INVALID_PATH / PATH_FORBIDDEN /
 * CAPABILITY_DISABLED / NOT_IMPLEMENTED / SUBPROCESS_ERROR / TOOL_TIMEOUT / SESSION_NOT_READY …），
 * 必须**原样保留**，不得一律压成 502。
 */
export function fromAdapterError(error: unknown, context: string, fallbackCode: ErrorCode = 'SUBPROCESS_ERROR'): AppError {
  if (isAppError(error)) return error;
  const record = typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : null;
  const rawCode = record?.['code'];
  const message =
    (typeof record?.['message'] === 'string' && record['message']) ||
    (error instanceof Error ? error.message : String(error));
  const code =
    typeof rawCode === 'string' && (ERROR_CODES as readonly string[]).includes(rawCode)
      ? (rawCode as ErrorCode)
      : fallbackCode;
  return new AppError(code, `${context}：${message || '未知错误'}`);
}