/**
 * 路由公共小工具：幂等键、If-Match、分页查询解析、强类型参数读取。
 */

import { idempotencyKeySchema } from '@pw-auto/contracts';
import { AppError } from '../errors.ts';
import { parseSchema, type RequestContext } from '../http/router.ts';
import { parseIfMatch } from '../services/cases.ts';

/**
 * flaky 台账的窗口参数（plan §4.8）：近 N 次 run。
 * 缺省/非法一律回落缺省窗口（10），并夹到 [1, 50] —— 台账是读接口，不为了一个错误参数 422。
 */
export function flakyWindowOf(raw: string | null, fallback = 10): number {
  if (raw === null || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return fallback;
  return Math.min(50, Math.max(1, value));
}

export function param(ctx: RequestContext, name: string): string {
  const value = ctx.params[name];
  if (value === undefined || value === '') {
    throw new AppError('INVALID_PATH', `路径参数缺失或非法：${name}`);
  }
  return value;
}

/** Idempotency-Key：缺省 null；格式非法 → 422（不静默忽略） */
export function idempotencyKeyOf(ctx: RequestContext): string | null {
  const header = ctx.header('idempotency-key');
  if (header === undefined || header.trim() === '') return null;
  return parseSchema<string>(idempotencyKeySchema, header.trim(), 'Idempotency-Key');
}

export function ifMatchOf(ctx: RequestContext): number {
  return parseIfMatch(ctx.header('if-match'));
}

export function idempotencyHeaders(key: string | null, replayed: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (key !== null) headers['idempotency-key'] = key;
  if (replayed) headers['idempotent-replay'] = 'true';
  return headers;
}