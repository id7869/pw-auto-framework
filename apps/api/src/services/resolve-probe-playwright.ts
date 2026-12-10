/**
 * 定位预检的真实探针：官方 Playwright locator API（只读：navigate + count）。
 *
 * ## 为什么用官方 locator API，而不是官方 MCP 的 browser_find（决策记录，勿再翻案）
 * 预检的判定依据是「count 是 1 / >1 / 0」。官方 MCP 的 browser_find 只返回人类可读文本，
 * 没有结构化命中数；从文本里猜 count 等于伪造证据。因此：
 * - 不实现 MCP 适配（t13 明确不做的部分）；
 * - 预检走进程内官方 locator API：只做两件事（打开页面 / locator.count()），
 *   不点击、不填表、不执行任意 JS —— 能做的事比一个 MCP 会话还少。
 *
 * ## 开关与降级（t13）
 * - 默认开启：不设任何 env 就是真探针（这是 t4 的功能可达性缺口：当时默认 UNAVAILABLE，等于线上预检关闭）；
 * - PW_RESOLVE_CHECK_BROWSER=0（也接受 false/off）→ 显式关闭，回落 UNAVAILABLE_PROBE（不产诊断、不阻断）；
 * - 浏览器起不来（缺二进制 / 启动失败 / 中途崩溃）→ 抛 ProbeUnavailableError，
 *   由 runResolveCheck 降级成 UNAVAILABLE + 结构化警告（绝不伪造 AMBIGUOUS_TARGET / TARGET_NOT_FOUND）；
 * - 缓存不在这里做：命中缓存时连浏览器都不启（见 ResolveCheckCache + CaseService.validate）。
 */

import type { Browser, Locator, Page } from '@playwright/test';
import type { Target } from '@pw-auto/contracts';
import { ProbeUnavailableError, UNAVAILABLE_PROBE, type ResolveProbe, type ResolveProbeResult } from './resolve-check.ts';

const NAV_TIMEOUT_MS = 15000;

/**
 * Target → 官方 Locator；无法静态解析（pipeline/iframe）返回 null（跳过该步，不猜）。
 * t36：对外导出，供通道矩阵探针（contrast-probe-playwright.ts）复用同一套定位映射，
 * 避免两处各写一份导致「预检能定位、探针定位不到」的口径漂移。
 */
export function toLocator(page: Page, target: Target): Locator | null {
  switch (target.by) {
    case 'role':
      return page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
        ...(target.name === undefined ? {} : { name: target.name }),
        ...(target.exact === undefined ? {} : { exact: target.exact }),
        ...(target.checked === undefined ? {} : { checked: target.checked }),
        ...(target.disabled === undefined ? {} : { disabled: target.disabled }),
        ...(target.expanded === undefined ? {} : { expanded: target.expanded }),
        ...(target.includeHidden === undefined ? {} : { includeHidden: target.includeHidden }),
        ...(target.pressed === undefined ? {} : { pressed: target.pressed }),
        ...(target.selected === undefined ? {} : { selected: target.selected }),
        ...(target.level === undefined ? {} : { level: target.level }),
      });
    case 'testId':
      return page.getByTestId(target.testId);
    case 'label':
      return page.getByLabel(target.text, target.exact === undefined ? {} : { exact: target.exact });
    case 'placeholder':
      return page.getByPlaceholder(target.text, target.exact === undefined ? {} : { exact: target.exact });
    case 'text':
      return page.getByText(target.text, target.exact === undefined ? {} : { exact: target.exact });
    case 'alt':
      return page.getByAltText(target.text, target.exact === undefined ? {} : { exact: target.exact });
    case 'title':
      return page.getByTitle(target.text, target.exact === undefined ? {} : { exact: target.exact });
    case 'css':
      return page.locator(target.selector);
    case 'xpath':
      return page.locator(`xpath=${target.selector}`);
    // pipeline / frame / page：链式与跨 frame 语义无法用单次 count 确定，返回 null（跳过，不伪造）
    default:
      return null;
  }
}

/** 缺省启动器：进程内官方 chromium（headless）。导入/启动失败由 ensurePage 统一转 ProbeUnavailableError */
async function defaultLaunch(): Promise<Browser> {
  const { chromium } = await import('@playwright/test');
  return chromium.launch({ headless: true });
}

export interface PlaywrightProbeOptions {
  /**
   * 浏览器启动器（测试注入点）：单测用它注入假 Browser 并统计启动次数，
   * 从而在不真起浏览器的前提下验证「默认路径 / 缓存命中 / 降级」三条语义。
   */
  launch?: () => Promise<Browser>;
}

function createLazyBrowserProbe(launch: () => Promise<Browser>): ResolveProbe {
  let browser: Browser | null = null;
  let page: Page | null = null;

  const ensurePage = async (): Promise<Page> => {
    if (page !== null) return page;
    try {
      const started = await launch();
      browser = started;
      const context = await started.newContext();
      page = await context.newPage();
      return page;
    } catch (error) {
      // 关键：浏览器起不来 ≠ 用例失败 → 统一降级信号，由上层转 UNAVAILABLE 警告
      browser = null;
      page = null;
      const reason = error instanceof Error ? error.message : String(error);
      throw new ProbeUnavailableError(reason);
    }
  };

  return {
    kind: 'playwright-locator',
    // 懒启动：进程里"能不能起浏览器"只有真起一次才知道；不可用时由 open/count 抛错降级
    isAvailable: () => true,
    async open(url: string): Promise<boolean> {
      const current = await ensurePage();
      try {
        await current.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
        return true;
      } catch {
        // 单页打不开（被测系统没起/超时）→ UNREACHED（未验证），不是环境不可用
        return false;
      }
    },
    async count(target: Target): Promise<ResolveProbeResult | null> {
      const current = await ensurePage();
      const locator = toLocator(current, target);
      if (locator === null) return null;
      try {
        return { count: await locator.count() };
      } catch (error) {
        // 浏览器中途崩溃/页面已关闭：同样按环境不可用降级，不编造命中数
        throw new ProbeUnavailableError(error instanceof Error ? error.message : String(error));
      }
    },
    async close(): Promise<void> {
      const target = browser;
      browser = null;
      page = null;
      if (target !== null) await target.close().catch(() => undefined);
    },
  };
}

/** 环境开关：默认开；只有显式 0/false/off 才关闭（拼错的值不会静默关掉预检） */
export function resolveProbeEnvEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env.PW_RESOLVE_CHECK_BROWSER ?? '').trim().toLowerCase();
  return value !== '0' && value !== 'false' && value !== 'off';
}

/** 按环境装配探针（容器唯一入口）：默认 = 真实探针；PW_RESOLVE_CHECK_BROWSER=0 = 显式关闭 */
export function createEnvResolveProbe(options: PlaywrightProbeOptions = {}): ResolveProbe {
  if (!resolveProbeEnvEnabled()) return UNAVAILABLE_PROBE;
  return createLazyBrowserProbe(options.launch ?? defaultLaunch);
}
