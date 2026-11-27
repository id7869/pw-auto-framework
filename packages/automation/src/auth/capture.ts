/**
 * 登录态抓取（v4 R3）：官方能力边界在这里集中表达。
 *
 * P0 实测（docs/research/auth-spike.md §3.4/§3.7）：
 * - cdp：connectOverCDP → contexts()[0].storageState({path,indexedDB:true})，可带 IndexedDB；
 * - cli：官方 state-save 只有 cookies + localStorage（无该选项）→ hasIndexedDB 恒 false；
 * - mcp：走扩展/连接模式，不读 IndexedDB → 恒 false。
 * cli/mcp 的进程编排在 apps/api（t5）；本包只提供“能力判定 + CDP 实现 + 纯校验谓词”。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { authSourceAllowsIndexedDB, type AuthCaptureMethod } from '@pw-auto/contracts';
import { AutomationError, isAutomationError } from '../errors.ts';
import { resolvePlaywrightApi } from '../playwrightCli.ts';
import { redactAbsolutePaths, requireStorageStateFile } from './storageState.ts';

export interface CaptureCapability {
  method: AuthCaptureMethod;
  /** 该通道能否抓到 IndexedDB（只有 cdp 可以） */
  supportsIndexedDB: boolean;
}

export function captureCapability(method: AuthCaptureMethod): CaptureCapability {
  return { method, supportsIndexedDB: authSourceAllowsIndexedDB(method) };
}

/** 把调用方请求的 indexedDB 夹紧到通道真实能力（cli/mcp 恒 false） */
export function clampIndexedDB(method: AuthCaptureMethod, requested: boolean): boolean {
  return requested && captureCapability(method).supportsIndexedDB;
}

export interface CaptureFromCdpOptions {
  /** 本机浏览器的 CDP 端点（如 http://127.0.0.1:9222） */
  endpoint: string;
  /** 存档输出绝对路径 */
  outPath: string;
  /** 是否抓 IndexedDB（默认 true；契约值由 clampIndexedDB 夹紧） */
  indexedDB?: boolean;
}

export interface CaptureFromCdpResult {
  outPath: string;
  bytes: number;
  indexedDB: boolean;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * CDP 抓取：连接本机浏览器 → 取默认 context → 写 storageState。
 *
 * 只断开 CDP 连接、**不关闭**用户浏览器（实测：CDP 连接的 browser.close() 仅断开连接）。
 */
export async function captureStorageStateFromCdp(options: CaptureFromCdpOptions): Promise<CaptureFromCdpResult> {
  const endpoint = options.endpoint.trim();
  if (endpoint === '') throw new AutomationError('AUTH_CAPTURE_FAILED', 'CDP 端点不能为空');
  if (!path.isAbsolute(options.outPath)) {
    throw new AutomationError('VALIDATION_FAILED', '存档输出路径必须是绝对路径：' + options.outPath);
  }
  const indexedDB = clampIndexedDB('cdp', options.indexedDB !== false);
  const { api } = resolvePlaywrightApi();
  let browser;
  try {
    browser = await api.chromium.connectOverCDP(endpoint);
  } catch (error) {
    throw new AutomationError(
      'AUTH_CAPTURE_FAILED',
      '连接本机浏览器失败（CDP 端点不可用）：' + redactAbsolutePaths(messageOf(error)),
      { cause: error },
    );
  }
  try {
    const context = browser.contexts()[0];
    if (context === undefined) {
      throw new AutomationError('AUTH_CAPTURE_FAILED', 'CDP 已连接但没有可用的浏览器上下文（请先在浏览器打开任意页面）');
    }
    await fs.mkdir(path.dirname(options.outPath), { recursive: true });
    await context.storageState({ path: options.outPath, indexedDB });
    const stat = await fs.stat(options.outPath);
    return { outPath: options.outPath, bytes: stat.size, indexedDB };
  } catch (error) {
    if (isAutomationError(error)) throw error;
    throw new AutomationError('AUTH_CAPTURE_FAILED', '抓取登录态失败：' + redactAbsolutePaths(messageOf(error)), {
      cause: error,
    });
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** 登录页特征（URL 路径或重定向参数） */
const LOGIN_URL_PATTERN = /(?:^|\/)(?:login|signin|sign-in|sign_in|logon|sso)(?:[/?#]|$)/i;
const LOGIN_QUERY_PATTERN = /(?:^|[?&])(?:redirect|redirect_uri|returnurl|return_url|next|continue)=/i;

/** 纯函数：判定最终 URL 是否落在登录页（P0：/login、/signin 等） */
export function isLoginUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (LOGIN_URL_PATTERN.test(parsed.pathname)) return true;
  return LOGIN_QUERY_PATTERN.test(parsed.search);
}

export interface VerifyStorageStateOptions {
  statePath: string;
  url: string;
  /** 官方 channel（默认使用随包 chromium） */
  channel?: 'chrome' | 'msedge';
  timeoutMs?: number;
}

export interface VerifyStorageStateResult {
  /** true = 没有被重定向到登录页 */
  ok: boolean;
  finalUrl: string;
  redirectedToLogin: boolean;
  reason: string | null;
}

/** 用存档打开目标地址，判定是否被重定向到登录页（校验登录态是否仍然有效） */
export async function verifyStorageState(options: VerifyStorageStateOptions): Promise<VerifyStorageStateResult> {
  await requireStorageStateFile(options.statePath);
  if (options.url.trim() === '') throw new AutomationError('VALIDATION_FAILED', 'verifyUrl 不能为空');
  const { api } = resolvePlaywrightApi();
  let browser;
  try {
    browser = await api.chromium.launch({
      headless: true,
      ...(options.channel === undefined ? {} : { channel: options.channel }),
    });
  } catch (error) {
    throw new AutomationError('AUTH_CAPTURE_FAILED', '启动浏览器失败：' + redactAbsolutePaths(messageOf(error)), {
      cause: error,
    });
  }
  try {
    const context = await browser.newContext({ storageState: options.statePath });
    try {
      const page = await context.newPage();
      await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: options.timeoutMs ?? 20_000 });
      const finalUrl = page.url();
      const redirectedToLogin = isLoginUrl(finalUrl);
      return {
        ok: !redirectedToLogin,
        finalUrl,
        redirectedToLogin,
        reason: redirectedToLogin ? '被重定向到登录页（登录态已失效）' : null,
      };
    } finally {
      await context.close().catch(() => undefined);
    }
  } catch (error) {
    if (isAutomationError(error)) throw error;
    throw new AutomationError('AUTH_CAPTURE_FAILED', '校验登录态失败：' + redactAbsolutePaths(messageOf(error)), {
      cause: error,
    });
  } finally {
    await browser.close().catch(() => undefined);
  }
}
