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
import { authSourceAllowsIndexedDB, matchesSystemDomain, type AuthCaptureMethod } from '@pw-auto/contracts';
import { AutomationError, isAutomationError } from '../errors.ts';
import { resolvePlaywrightApi, type PlaywrightApi } from '../playwrightCli.ts';
import {
  buildSessionSeedFromOrigins,
  readSessionSeed,
  writeSessionSeed,
  type SessionSeedOrigin,
} from './sessionSeed.ts';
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
  /** v5：sidecar 输出绝对路径（缺省 = 不采集，行为与今天一致） */
  sessionStoragePath?: string;
  /** v5：采集白名单（= system.domains）；缺省/空 = 不过滤 */
  allowedDomains?: string[];
  /** 测试注入：替换官方 Playwright 运行时（缺省 = resolvePlaywrightApi()） */
  api?: PlaywrightApi;
}

export interface CaptureFromCdpResult {
  outPath: string;
  bytes: number;
  indexedDB: boolean;
  /** v5：未配置 sessionStoragePath 时为 null */
  sessionStorage: { outPath: string; bytes: number; origins: string[] } | null;
}

/** v5：可采集 sessionStorage 的 page 形状（便于单测注入假 page） */
export interface SessionStoragePageLike {
  url(): string;
  isClosed(): boolean;
  sessionStorage: { items(): Promise<{ name: string; value: string }[]> };
}

/**
 * v5：从 BrowserContext 采集 sessionStorage（setup 采集段与 CDP 共用同一规则的自动化侧实现）。
 *
 * 规则（契约 §2.5）：跳过已关闭 / about:blank / 非 http(s) page；allowedDomains 非空时 host 必须命中
 * （复用 contracts 的 matchesSystemDomain）；同一 origin 只取首个 items 非空的 page；读取抛错跳过；
 * 返回按 origin 字典序升序（不写盘、不抛）。
 */
export async function collectSessionStorageFromContext(
  context: { pages(): SessionStoragePageLike[] },
  options: { allowedDomains?: readonly string[] },
): Promise<SessionSeedOrigin[]> {
  const allowedDomains = options.allowedDomains ?? [];
  const collected: SessionSeedOrigin[] = [];
  for (const page of context.pages()) {
    let closed = true;
    try {
      closed = page.isClosed();
    } catch {
      closed = true;
    }
    if (closed) continue;
    let url = '';
    try {
      url = page.url();
    } catch {
      continue;
    }
    if (url === '' || url === 'about:blank') continue;
    let origin = '';
    let host = '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      origin = parsed.origin;
      host = parsed.host.toLowerCase();
    } catch {
      continue;
    }
    if (allowedDomains.length > 0 && !allowedDomains.some((domain) => matchesSystemDomain(domain, host))) continue;
    if (collected.some((entry) => entry.origin === origin)) continue;
    try {
      const items = await page.sessionStorage.items();
      if (!Array.isArray(items) || items.length === 0) continue;
      collected.push({ origin, items: items.map((item) => ({ name: item.name, value: item.value })) });
    } catch {
      continue;
    }
  }
  collected.sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0));
  return collected;
}

/**
 * v5：注册 sidecar 为 context 级 init script（origin 守卫 + try/catch）。
 * 与生成的业务 spec 中的注入脚本同一语义；verify 与 CDP 采集共用。
 */
export interface SessionSeedInitContext {
  addInitScript(
    script: (arg: { target: string; entries: { name: string; value: string }[] }) => void,
    arg: { target: string; entries: { name: string; value: string }[] },
  ): Promise<unknown>;
}

export async function registerSessionSeedInitScripts(
  context: SessionSeedInitContext,
  origins: readonly SessionSeedOrigin[],
): Promise<void> {
  for (const origin of origins) {
    await context.addInitScript(({ target, entries }) => {
      try {
        const loc = (globalThis as { location?: { origin?: string } }).location;
        if (loc === undefined || loc.origin !== target) return;
        const storage = (globalThis as { sessionStorage?: { setItem(name: string, value: string): void } }).sessionStorage;
        if (storage === undefined) return;
        for (const entry of entries) storage.setItem(entry.name, entry.value);
      } catch {
        // 不可访问 sessionStorage 的上下文（沙箱 iframe 等）静默跳过
      }
    }, { target: origin.origin, entries: origin.items });
  }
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
  const sessionStoragePath = options.sessionStoragePath;
  if (sessionStoragePath !== undefined && !path.isAbsolute(sessionStoragePath)) {
    throw new AutomationError('VALIDATION_FAILED', 'sessionStorage 种子输出路径必须是绝对路径：' + sessionStoragePath);
  }
  const indexedDB = clampIndexedDB('cdp', options.indexedDB !== false);
  const api = options.api ?? resolvePlaywrightApi().api;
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
    let sessionStorage: CaptureFromCdpResult['sessionStorage'] = null;
    if (sessionStoragePath !== undefined) {
      // v5：CDP 抓取与 refresh 共用本函数 → refresh 自动带上 sidecar
      const collected = await collectSessionStorageFromContext(
        context as unknown as { pages(): SessionStoragePageLike[] },
        options.allowedDomains === undefined ? {} : { allowedDomains: options.allowedDomains },
      );
      const built = buildSessionSeedFromOrigins({ source: 'cdp', origins: collected });
      const written = await writeSessionSeed({ path: sessionStoragePath, seed: built.seed });
      sessionStorage = { outPath: sessionStoragePath, bytes: written.bytes, origins: written.origins };
    }
    return { outPath: options.outPath, bytes: stat.size, indexedDB, sessionStorage };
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
  /** v5：sidecar 路径（存在则注册 addInitScript；缺省 = 不注册，行为与今天一致） */
  sessionStoragePath?: string;
  /** 测试注入：替换官方 Playwright 运行时（缺省 = resolvePlaywrightApi()） */
  api?: PlaywrightApi;
}

export interface VerifyStorageStateResult {
  /** true = 没有被重定向到登录页 */
  ok: boolean;
  finalUrl: string;
  redirectedToLogin: boolean;
  reason: string | null;
  /** v5：是否成功注册 seed init script */
  sessionSeedApplied: boolean;
  /** v5：seed 不可用时的中文原因（不含 value/绝对路径）；可用或未配置时为 null */
  sessionSeedWarning: string | null;
}

/** 用存档打开目标地址，判定是否被重定向到登录页（校验登录态是否仍然有效） */
export async function verifyStorageState(options: VerifyStorageStateOptions): Promise<VerifyStorageStateResult> {
  await requireStorageStateFile(options.statePath);
  if (options.url.trim() === '') throw new AutomationError('VALIDATION_FAILED', 'verifyUrl 不能为空');
  const api = options.api ?? resolvePlaywrightApi().api;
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
      // v5：对 sessionStorage-only 站点，不注册 seed 就会永远误判「被重定向到登录页」
      let sessionSeedApplied = false;
      let sessionSeedWarning: string | null = null;
      if (options.sessionStoragePath !== undefined && options.sessionStoragePath !== '') {
        const checked = await readSessionSeed(options.sessionStoragePath);
        if (checked.ok) {
          await registerSessionSeedInitScripts(context as unknown as SessionSeedInitContext, checked.seed.origins);
          sessionSeedApplied = true;
        } else {
          sessionSeedWarning = 'AUTH_SESSION_SEED_INVALID：' + checked.message + '；按无种子继续';
        }
      }
      const page = await context.newPage();
      await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: options.timeoutMs ?? 20_000 });
      const finalUrl = page.url();
      const redirectedToLogin = isLoginUrl(finalUrl);
      return {
        ok: !redirectedToLogin,
        finalUrl,
        redirectedToLogin,
        reason: redirectedToLogin ? '被重定向到登录页（登录态已失效）' : null,
        sessionSeedApplied,
        sessionSeedWarning,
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
