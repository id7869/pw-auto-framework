/**
 * 通道矩阵的真实探针执行器（P1-2 / t36）：用官方 @playwright/test 自带的 chromium，
 * 按「通道 × 输入方式」真实驱动一次目标控件，采集两件可观测事实：
 *
 * - netRequests：动作期间发出的**业务请求**数（xhr/fetch；可被 plan.networkPattern 收窄）；
 * - domChanged：动作前后目标区域（默认 body）ariaSnapshot 是否变化。
 *
 * 单格通过的判定：netRequests > 0 且 domChanged —— 两项都要，缺一即视为「这个通道没驱动成功」。
 * 这个口径与 N2 的用途一致：矩阵要回答的是「换个通道能不能把副作用打出来」，所以只认**可观测副作用**。
 *
 * ## 纪律（评审重点，勿删）
 * 1) **不引入新依赖**：浏览器就是 @playwright/test 自带的 chromium（e2e 已装好），不装 playwright-core 之外的东西；
 * 2) **绝不伪造矩阵**：浏览器起不来 / 页面打不开 / 浏览器中途崩 → 抛 ContrastProbeUnavailableError，
 *    由调用方（RunService.probe）转 501；**单格**动作异常（定位不到、超时）只计该格失败，不中断矩阵；
 * 3) **懒启动**：构造工厂时不启动任何东西 —— container 装配期不碰浏览器，e2e / 无浏览器环境不受影响；
 * 4) **开关**：PW_CONTRAST_PROBE=off（也接受 false / 0）→ createEnvContrastProbe 返回 undefined，
 *    container 不接执行器，POST /probe 仍然 501（原因见 RunService.probe 的文案）。
 */

import type { Browser, Page, Request } from '@playwright/test';
import type { ContrastAttempt, ContrastCellSpec, ContrastProbeExecutor } from '@pw-auto/automation';
import type { Target } from '@pw-auto/contracts';

import { toLocator } from './resolve-probe-playwright.ts';

const NAV_TIMEOUT_MS = 15_000;
const ACTION_TIMEOUT_MS = 5_000;
/** 浏览器空闲多久自动关闭（矩阵跑完就释放，不用调用方记得 close） */
const IDLE_CLOSE_MS = 30_000;

/** 浏览器不可用（起不来 / 中途崩溃）：调用方据此回 501，绝不伪造矩阵 */
export class ContrastProbeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContrastProbeUnavailableError';
  }
}

/** 一次通道矩阵要驱动什么：从用例快照里取出来的最小上下文 */
export interface ContrastProbePlan {
  /** 目标页面绝对 URL（用例首个可静态求值的 goto） */
  url: string;
  /** 要驱动的控件 */
  target: Target;
  /** 输入值（fill / pressSequentially） */
  value: string;
  /** 业务请求的收窄条件（glob）；缺省 = 所有 xhr/fetch 都算 */
  networkPattern?: string;
  navTimeoutMs?: number;
  actionTimeoutMs?: number;
}

export interface ContrastProbeOptions {
  /** 浏览器启动器（测试注入点：注入假 Browser 或让启动失败，验证降级路径） */
  launch?: () => Promise<Browser>;
}

/**
 * 带可用性守卫的执行器（真执行器专用）：runChannelProbe 会把执行器抛出的**任何**异常
 * 计成「该次失败」（packages/automation 的既定语义，本任务不改包），所以不可用信号不能只靠 throw：
 * - ensureAvailable()：矩阵开跑前预热浏览器，起不来 → 抛 ContrastProbeUnavailableError，
 *   调用方转 501（不落半成品矩阵）；
 * - unavailableReason()：运行中浏览器崩了会记录原因，矩阵跑完后调用方据此**丢弃**这张矩阵，
 *   绝不让「浏览器挂了」伪装成「所有通道都失败」的假结论。
 */
export interface GuardedContrastProbeExecutor extends ContrastProbeExecutor {
  ensureAvailable(): Promise<void>;
  unavailableReason(): string | null;
}

export function isGuardedContrastProbe(value: unknown): value is GuardedContrastProbeExecutor {
  return (
    typeof value === 'function' &&
    typeof (value as { ensureAvailable?: unknown }).ensureAvailable === 'function' &&
    typeof (value as { unavailableReason?: unknown }).unavailableReason === 'function'
  );
}

/** 执行器工厂：每次矩阵用 plan 现造一个绑定该 run 的执行器（matrix 接口只收 (spec, attempt)） */
export interface ContrastProbeFactory {
  (plan: ContrastProbePlan): ContrastProbeExecutor;
  /** 标记：服务层据此区分「真执行器工厂」与「测试注入的假执行器」 */
  readonly isContrastProbeFactory: true;
}

export function isContrastProbeFactory(value: unknown): value is ContrastProbeFactory {
  return typeof value === 'function' && (value as { isContrastProbeFactory?: unknown }).isContrastProbeFactory === true;
}

/** 极简 glob（只支持 * 与 **）：把 plan.networkPattern 变成 URL 正则 */
function globToRegExp(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] as string;
    if (char === '*') {
      if (glob[index + 1] === '*') {
        source += '.*';
        index += 1;
      } else {
        source += '[^/]*';
      }
      continue;
    }
    source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + source + '$');
}

function matchesPattern(pattern: string | undefined, url: string): boolean {
  if (pattern === undefined || pattern === '') return true;
  return globToRegExp(pattern).test(url);
}

function isBusinessRequest(request: Request, pattern: string | undefined): boolean {
  const type = request.resourceType();
  if (type !== 'xhr' && type !== 'fetch') return false;
  return matchesPattern(pattern, request.url());
}

/**
 * 从用例快照里取出探针上下文；取不到就返回 null（**不猜**：没有可静态求值的 URL / 没有 target 就不跑矩阵）。
 * 同时会顺带读首个 expectNetworkSideEffect 的 pattern 作为业务请求收窄条件（同一用例里用户已经声明过）。
 */
export function buildContrastProbePlan(snapshot: { steps?: readonly unknown[] } | null): ContrastProbePlan | null {
  const steps = snapshot?.steps ?? [];
  let url: string | null = null;
  let target: Target | null = null;
  let value = '';
  let networkPattern: string | undefined;
  for (const raw of steps) {
    if (typeof raw !== 'object' || raw === null) continue;
    const step = raw as Record<string, unknown>;
    if (url === null && step['action'] === 'goto' && typeof step['url'] === 'string') {
      const candidate = step['url'];
      if (!candidate.includes('{{') && /^https?:\/\//.test(candidate)) url = candidate;
    }
    if (target === null && typeof step['target'] === 'object' && step['target'] !== null) {
      target = step['target'] as Target;
      if (typeof step['value'] === 'string') value = step['value'];
    }
    if (networkPattern === undefined && step['action'] === 'expectNetworkSideEffect' && typeof step['pattern'] === 'string') {
      networkPattern = step['pattern'];
    }
  }
  if (url === null || target === null) return null;
  return { url, target, value, ...(networkPattern === undefined ? {} : { networkPattern }) };
}

type RequestRecorder = { count: () => number; dispose: () => void };

function recordRequests(page: Page, pattern: string | undefined): RequestRecorder {
  let total = 0;
  const listener = (request: Request): void => {
    if (isBusinessRequest(request, pattern)) total += 1;
  };
  page.on('request', listener);
  return { count: () => total, dispose: () => page.off('request', listener) };
}

/**
 * 目标区域的可观测快照：用 body 的可见文本（官方 locator.innerText，不注入任意 JS）。
 *
 * 为什么不用 ariaSnapshot：快照里包含输入框的 **value**，而 fill/pressSequentially 本身就会改 value ——
 * 那会让「只是填了值」被误判成「页面发生了变化」，dispatch/coord 通道会假通过。
 * 矩阵要观测的是**页面内容是否被更新**，所以取可见文本。
 */
async function domSnapshotOf(page: Page): Promise<string> {
  try {
    return await page.locator('body').innerText({ timeout: 2_000 });
  } catch {
    return '';
  }
}

function isBrowserGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /has been closed|Target closed|browser has been closed|Target page, context or browser/i.test(message);
}

/** 四通道的真实动作；任一步抛错都由调用方计该格失败（不中断矩阵） */
async function performChannel(page: Page, spec: ContrastCellSpec, plan: ContrastProbePlan): Promise<void> {
  const timeout = plan.actionTimeoutMs ?? ACTION_TIMEOUT_MS;
  const locator = toLocator(page, plan.target);
  if (locator === null) throw new Error('目标无法静态解析为官方 Locator（pipeline/frame 暂不支持通道探针）');

  switch (spec.channel) {
    case 'role': {
      // R0：声明式定位 + 真实键盘输入
      if (spec.input === 'type') await locator.pressSequentially(plan.value, { timeout });
      else await locator.fill(plan.value, { timeout });
      await locator.press('Enter', { timeout });
      return;
    }
    case 'dispatch': {
      // R1：合成事件（input + keyup-Enter），不派发原生按键 —— 这条通道专门覆盖「原生输入被拦」的页面
      await locator.fill(plan.value, { timeout });
      await locator.dispatchEvent('input');
      await locator.dispatchEvent('keyup', { key: 'Enter', code: 'Enter' });
      return;
    }
    case 'coord': {
      // R2：坐标点击元素中心 + 键盘逐字输入
      const box = await locator.boundingBox({ timeout });
      if (box === null) throw new Error('控件没有可点击区域（boundingBox 为空）');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await locator.pressSequentially(plan.value, { timeout });
      await page.keyboard.press('Enter');
      return;
    }
    case 'networkWait': {
      // R3：先等业务响应就绪，再做声明式动作
      const pending = page
        .waitForResponse((response) => isBusinessRequest(response.request(), plan.networkPattern), { timeout })
        .catch(() => null);
      await locator.fill(plan.value, { timeout });
      await locator.press('Enter', { timeout });
      await pending;
      return;
    }
    default: {
      // 穷尽性兜底：新增通道必须在这里显式实现，不允许悄悄当 role 跑
      throw new Error('未知通道：' + String(spec.channel));
    }
  }
}

/** 造一个绑定 plan 的执行器；浏览器在第一次 execute 时才启动（懒启动） */
function createExecutor(plan: ContrastProbePlan, options: ContrastProbeOptions): ContrastProbeExecutor {
  let browser: Browser | null = null;
  let idleTimer: NodeJS.Timeout | null = null;

  const scheduleIdleClose = (): void => {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      const current = browser;
      browser = null;
      if (current !== null) void current.close().catch(() => undefined);
    }, IDLE_CLOSE_MS);
    // 不阻止进程退出（e2e / 单测跑完就能结束）
    idleTimer.unref?.();
  };

  const ensureBrowser = async (): Promise<Browser> => {
    if (browser !== null) return browser;
    try {
      const launch = options.launch ?? (async (): Promise<Browser> => {
        const { chromium } = await import('@playwright/test');
        return chromium.launch({ headless: true });
      });
      browser = await launch();
      return browser;
    } catch (error) {
      browser = null;
      const reason = error instanceof Error ? error.message : String(error);
      throw new ContrastProbeUnavailableError('浏览器启动失败：' + reason);
    }
  };

  let unavailable: string | null = null;

  const runOnce = async (spec: ContrastCellSpec): Promise<ContrastAttempt> => {
    const started = await ensureBrowser();
    scheduleIdleClose();
    let page: Page | null = null;
    let recorder: RequestRecorder | null = null;
    try {
      page = await started.newPage();
      recorder = recordRequests(page, plan.networkPattern);
      try {
        await page.goto(plan.url, { waitUntil: 'domcontentloaded', timeout: plan.navTimeoutMs ?? NAV_TIMEOUT_MS });
      } catch (error) {
        if (isBrowserGone(error)) throw new ContrastProbeUnavailableError('浏览器在导航时退出：' + (error as Error).message);
        // 页面打不开 = 环境不可用（连不上被测系统），不是「这个通道失败」——不能拿它编矩阵
        throw new ContrastProbeUnavailableError('目标页面打不开：' + (error instanceof Error ? error.message : String(error)));
      }
      const before = await domSnapshotOf(page);
      let attempt: ContrastAttempt;
      try {
        await performChannel(page, spec, plan);
        await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => undefined);
        const after = await domSnapshotOf(page);
        const netRequests = recorder.count();
        const changed = after !== before && after !== '';
        attempt = {
          ok: netRequests > 0 && changed,
          netRequests,
          ...(netRequests > 0 && changed
            ? {}
            : {
                note:
                  '未观察到副作用（netRequests=' +
                  String(netRequests) +
                  '，domChanged=' +
                  String(changed) +
                  '）：通道 ' +
                  spec.channel +
                  '/' +
                  spec.input,
              }),
        };
      } catch (error) {
        if (isBrowserGone(error)) throw new ContrastProbeUnavailableError('浏览器中途退出：' + (error as Error).message);
        // 单格异常：只算这一格失败（矩阵继续跑其余格）
        attempt = {
          ok: false,
          netRequests: recorder.count(),
          note: spec.channel + '/' + spec.input + ' 执行失败：' + (error instanceof Error ? error.message : String(error)).slice(0, 240),
        };
      }
      return attempt;
    } finally {
      recorder?.dispose();
      if (page !== null) await page.close().catch(() => undefined);
    }
  };

  const guarded = (async (_spec: ContrastCellSpec, _attempt: number): Promise<ContrastAttempt> => {
    try {
      return await runOnce(_spec);
    } catch (error) {
      if (error instanceof ContrastProbeUnavailableError) unavailable = error.message;
      // 继续抛：runChannelProbe 会把这一次计为失败，但调用方（RunService.probe）会看
      // unavailableReason() 决定丢弃整张矩阵并回 501 —— 两条语义都不牺牲。
      throw error;
    }
  }) as GuardedContrastProbeExecutor;

  Object.defineProperty(guarded, 'ensureAvailable', {
    enumerable: false,
    value: async (): Promise<void> => {
      await ensureBrowser();
    },
  });
  Object.defineProperty(guarded, 'unavailableReason', {
    enumerable: false,
    value: (): string | null => unavailable,
  });
  return guarded;
}

/** 造执行器工厂（构造期不启动浏览器） */
export function createPlaywrightContrastProbe(options: ContrastProbeOptions = {}): ContrastProbeFactory {
  const factory = ((plan: ContrastProbePlan): ContrastProbeExecutor => createExecutor(plan, options)) as ContrastProbeFactory;
  Object.defineProperty(factory, 'isContrastProbeFactory', { value: true, enumerable: false });
  return factory;
}

/**
 * 按环境装配（container 唯一入口）：
 * - 不设环境变量 → 接真执行器（这是 t36 要消除的「生产恒 501」缺口）；
 * - PW_CONTRAST_PROBE=off / false / 0 → 返回 undefined，POST /probe 仍 501（明确原因，不伪造矩阵）。
 * 注意：这是**装配期**开关，与浏览器是否装好无关；浏览器起不来仍是运行期 501。
 */
export function createEnvContrastProbe(options: ContrastProbeOptions = {}): ContrastProbeFactory | undefined {
  const raw = (process.env.PW_CONTRAST_PROBE ?? '').trim().toLowerCase();
  if (raw === 'off' || raw === 'false' || raw === '0') return undefined;
  return createPlaywrightContrastProbe(options);
}
