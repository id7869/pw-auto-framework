/**
 * 官方 storageState 文件的读取、校验与错误脱敏（P0 实测口径，见 docs/research/auth-spike.md §3.5/§4.4）。
 *
 * 三条硬规则：
 * 1. 存档缺失/不可解析 → AUTH_PROFILE_UNAVAILABLE（不是 ENGINE_ERROR，也不是“全部跳过”）。
 * 2. 官方抛的是英文原始错误且带绝对路径；入库/出 API 前必须脱敏成“文件名 + 中文结论”。
 * 3. 校验口径与官方 storageState 结构一致：顶层 cookies/origins 必须是数组。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { AutomationError } from '../errors.ts';
import type { EngineRunItem } from '../types.ts';

export interface StorageStateShape {
  cookies: unknown[];
  origins: unknown[];
}

export type StorageStateCheck = { ok: true; state: StorageStateShape; sizeBytes: number } | { ok: false; message: string };

/** 仅取文件名（绝不把目录带进对外文案） */
export function baseNameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const last = normalized.slice(normalized.lastIndexOf('/') + 1);
  return last === '' ? filePath : last;
}

/** 中文脱敏文案：只保留文件名与结论 */
export function storageStateUnavailableMessage(filePath: string, reason: 'missing' | 'invalid'): string {
  const name = baseNameOf(filePath);
  return reason === 'missing'
    ? '登录态档案不可用：' + name + '（存档文件不存在或不可读，请重新抓取或上传）'
    : '登录态档案不可用：' + name + '（存档内容不是合法的 storageState：需要 cookies/origins 数组）';
}

/**
 * 读取并校验存档文件。
 * 不抛异常（调用方据 message 直接落 AUTH_PROFILE_UNAVAILABLE），成功时返回解析后的结构。
 */
export async function checkStorageStateFile(filePath: string): Promise<StorageStateCheck> {
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch {
    return { ok: false, message: storageStateUnavailableMessage(filePath, 'missing') };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, message: storageStateUnavailableMessage(filePath, 'invalid') };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, message: storageStateUnavailableMessage(filePath, 'invalid') };
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record['cookies']) || !Array.isArray(record['origins'])) {
    return { ok: false, message: storageStateUnavailableMessage(filePath, 'invalid') };
  }
  return {
    ok: true,
    state: { cookies: record['cookies'] as unknown[], origins: record['origins'] as unknown[] },
    sizeBytes: Buffer.byteLength(text, 'utf8'),
  };
}

/** 断言存档可用，否则抛 AUTH_PROFILE_UNAVAILABLE（含脱敏文案） */
export async function requireStorageStateFile(filePath: string): Promise<StorageStateShape> {
  const check = await checkStorageStateFile(filePath);
  if (!check.ok) throw new AutomationError('AUTH_PROFILE_UNAVAILABLE', check.message);
  return check.state;
}

const WIN_PATH = /[A-Za-z]:\\(?:[^\\\s'"]+\\)*[^\\\s'"]+/g;
// v4 M1：前置字符排除 `/`（否则 https://a/b 的第二个 `/` 会命中，把 URL 改成 https:/…/b）
const POSIX_PATH = /(?<![\w:.\/-])\/(?:[\w.@+-]+\/)+[\w.@+-]+/g;

/**
 * 把任意文本里的绝对路径替换成 …/文件名。
 * v4 M1：只对 Windows 盘符路径与 POSIX 绝对路径脱敏，**URL 一律不动**——规则的前置字符
 * 排除 `:` `.` 与 `/`，所以 `https://a/b`、`http://127.0.0.1:8787/api` 都不会被改写。
 */
export function redactAbsolutePaths(message: string): string {
  return message
    .replace(WIN_PATH, (match) => '…/' + baseNameOf(match))
    .replace(POSIX_PATH, (match) => '…/' + baseNameOf(match));
}

/** 官方在 context 创建阶段读取存档失败时的英文特征（P0 实测原文） */
const STORAGE_STATE_READ_ERROR = /error reading storage state|ENOENT[^\n]*storage[-_]?state|storage[-_]?state[^\n]*ENOENT/i;

export function isStorageStateReadError(message: string | null | undefined): boolean {
  if (typeof message !== 'string' || message === '') return false;
  return STORAGE_STATE_READ_ERROR.test(message);
}

/** 从官方英文错误里提取存档文件名（优先取引号内完整路径，提取失败返回 null） */
export function extractStorageStateFileName(message: string): string | null {
  const quoted =
    /open\s+'([^']+)'/i.exec(message) ??
    /open\s+"([^"]+)"/i.exec(message) ??
    /from\s+'([^']+)'/i.exec(message) ??
    /from\s+"([^"]+)"/i.exec(message);
  if (quoted !== null) return baseNameOf(quoted[1]!.replace(/:$/, ''));
  // 回退：取 from 之后到行尾的整段（Windows 盘符含冒号，不能按冒号截断）
  const loose = /storage state from\s+([^\r\n]+)/i.exec(message)?.[1]?.trim() ?? null;
  if (loose === null) return null;
  return baseNameOf(loose.replace(/[:;,.]$/, ''));
}

/** 官方英文错误 → 中文脱敏文案（保留文件名，丢弃绝对路径） */
export function storageStateReadErrorMessage(message: string): string {
  const name = extractStorageStateFileName(message);
  return name === null
    ? '登录态档案不可用：存档文件缺失或不可读（请重新抓取或上传）'
    : '登录态档案不可用：' + name + '（存档文件缺失或不可读，请重新抓取或上传）';
}

/** 依赖项目因 setup 失败被跳过的统一归因文案（含错误码，便于 UI/Healer 直接判定） */
export const AUTH_SETUP_BLOCKED_MESSAGE =
  'AUTH_SETUP_FAILED：登录态预登录（setup）未通过，用例未执行（不计为通过）';

/**
 * 扫描已解析的 items，判断是否命中“官方读取存档失败”（ENOENT）。
 * 命中时：把所有命中 attempt 的 message 原地替换为脱敏文案，并返回首条脱敏结论。
 */
export function sanitizeStorageStateFailures(items: EngineRunItem[]): string | null {
  let first: string | null = null;
  for (const item of items) {
    for (const attempt of item.attempts) {
      const message = attempt.error?.message;
      if (!isStorageStateReadError(message)) continue;
      const sanitized = storageStateReadErrorMessage(String(message));
      if (attempt.error !== null) attempt.error.message = sanitized;
      first = first ?? sanitized;
    }
  }
  return first;
}
