/**
 * validate 期定位预检（docs/OPTIMIZATION_PLAN.md §4.1「Validate 期定位预检（消歧）」）。
 *
 * 目标（D1）：getByText('保存成功') 命中 5 个 toast 这类「多命中」在 run 之前就暴露，
 * 而不是等一轮运行 + 一轮 healer 才炸成 strict mode violation。
 *
 * 纪律：
 * - 只做 static-ish 探测：打开页面 → 求定位器命中数，不点击、不填表、不执行任意 JS；
 * - 探针默认开启（官方 locator API，见 resolve-probe-playwright.ts）；PW_RESOLVE_CHECK_BROWSER=0 才显式关闭；
 * - 浏览器起不来 → 降级为 UNAVAILABLE + 结构化警告（不产诊断、不阻断），绝不伪造「通过」或「失败」；
 *   注意区分「预检整体做不了」（ProbeUnavailableError → UNAVAILABLE）与「这一页打不开」（→ UNREACHED）；
 * - 结果在服务层按 (systemId + 目标URL + steps 指纹) 缓存（ResolveCheckCache，默认 TTL 10 分钟），
 *   命中缓存时连浏览器都不启；
 * - 不实现 MCP 适配：官方 MCP 的 browser_find 只回人类可读文本、没有结构化命中数，
 *   从文本猜 count 等于伪造判定依据，故不具备「预检数据源」资格；
 * - UNREACHED 只代表「未验证」，不参与阻断（plan §4.1 第 3 点）；
 * - 结论结构严格按 contracts 的 validateDiagnosticSchema 产出（本任务不改诊断契约）。
 */

import { describeTarget, type Step, type StepOrigin, type Target, type ValidateDiagnostic } from '@pw-auto/contracts';

/**
 * 探针环境不可用（浏览器起不来 / 启动器报错 / 浏览器中途崩溃）。
 *
 * 与「这一页打不开」严格区分：
 * - 本错误 = 预检整体做不了 → 降级 UNAVAILABLE + 警告，且**丢弃已产出的诊断**
 *   （半套结果比没有结果更容易误导修复方向）；
 * - open() 返回 false = 单页打不开 → UNREACHED（未验证），同样不阻断。
 */
export class ProbeUnavailableError extends Error {
  readonly code = 'RESOLVE_CHECK_UNAVAILABLE';

  constructor(reason: string) {
    super(reason);
    this.name = 'ProbeUnavailableError';
  }
}

/** 探针单次求解结果（count 为命中数；refs 为 MCP/浏览器句柄，拿不到就省略） */
export interface ResolveProbeResult {
  count: number;
  refs?: string[];
}

/**
 * 定位探针：实现方可以是官方 MCP 会话（browser_navigate/browser_find 白名单）
 * 或本机官方 locator API；单测注入 FakeProbe。
 */
export interface ResolveProbe {
  /** 探针实现名（写进 warning，便于诊断「这次预检是怎么做的」） */
  readonly kind: string;
  /** false = 环境不具备（无浏览器/MCP 会话）→ 跳过预检，不产诊断 */
  isAvailable(): boolean;
  /** 打开页面；false = 打不开（→ 后续步骤 UNREACHED，不算失败） */
  open(url: string): Promise<boolean>;
  /** 求命中数；null = 该定位器无法静态解析（pipeline/iframe 等），跳过该步 */
  count(target: Target): Promise<ResolveProbeResult | null>;
  close(): Promise<void>;
}

/** 环境不具备时的空探针：不做任何探测，也不阻断（保持旧行为） */
export const UNAVAILABLE_PROBE: ResolveProbe = {
  kind: 'unavailable',
  isAvailable: () => false,
  open: async () => false,
  count: async () => null,
  close: async () => {},
};

export interface ResolveCheckOptions {
  /** 用例的 NL 行号映射（stepId → 行号）；没有 NL 来源时为 null */
  stepOrigin?: StepOrigin | null;
  /** 最多探测多少步（限制 validate 时延；缺省 20） */
  maxProbeSteps?: number;
}

export interface ResolveCheckOutcome {
  diagnostics: ValidateDiagnostic[];
  /** 非阻断提示（探针不可用/部分步骤未解析），写入 validate warnings */
  warnings: { code: string; message: string }[];
  /**
   * 真正求解成功（拿到 count）的步数。
   * 服务层据此决定「要不要缓存」：0 = 什么都没测到（浏览器/页面不可用），
   * 把它缓存下来等于把一次环境故障固化成 10 分钟的假结论。
   */
  probed: number;
}

/** 元素级定位器（排除了 by:'page' 与纯 frame 目标） */
export function isElementTarget(target: Target | undefined): target is Target {
  if (target === undefined) return false;
  return target.by !== 'page' && target.by !== 'frame';
}

/**
 * stepOrigin 的读取窄化（plan §4.1：诊断要能回指「来自第几行 NL」）。
 *
 * 契约真相：stepOrigin = { [stepId]: { nlLine: number } }（contracts 的 stepOriginSchema，1 起）。
 * 历史兼容：早期版本只写裸 number，存量数据不回填也必须读得出来 —— 但**两种形状都要做值域校验**，
 * 非法值（非数字 / 0 / 负数 / NaN）一律返回 null：宁可没有行号，也不给一个假行号。
 */
function nlLineOf(origin: StepOrigin | null | undefined, stepId: string): number | null {
  if (origin === null || origin === undefined) return null;
  const value = (origin as Record<string, unknown>)[stepId];
  // ① 契约形状 { nlLine }
  if (value !== null && typeof value === 'object') {
    const line = (value as { nlLine?: unknown }).nlLine;
    return typeof line === 'number' && Number.isFinite(line) && line >= 1 ? line : null;
  }
  // ② 历史形状：裸 number（P0 遗留数据，不回填也能用）
  if (typeof value === 'number' && Number.isFinite(value) && value >= 1) return value;
  return null;
}

function locatorText(target: Target): string {
  try {
    return describeTarget(target);
  } catch {
    return JSON.stringify(target);
  }
}

function ambiguousSuggestion(target: Target, count: number): string {
  return `命中 ${count} 个元素（${locatorText(target)}）：用 filter({ hasText: '…' }) / nth(0) 或 role+name（exact: true）收敛到唯一元素；见 candidates 里的候选。`;
}

function notFoundSuggestion(target: Target): string {
  return `定位器 ${locatorText(target)} 未命中任何元素：角色/文案可能已变化，或元素尚未渲染。先用页面快照核对真实角色与名称；若是渲染时序，改成状态等待（expectVisible / expectText 自带重试）。`;
}

const UNREACHED_SUGGESTION = '未到达目标页面（缺少前置 goto/跳转，或页面打不开）：本次未验证，不计失败。';

/**
 * 逐 step 求 count 并产出诊断（plan §4.1 第 2、3 点）。
 * - count=1 通过（不落诊断）；
 * - count>1 → AMBIGUOUS_TARGET（带候选与消歧建议）；
 * - count=0 → TARGET_NOT_FOUND；
 * - 没有可用的页面上下文（未 goto / 打不开）→ UNREACHED。
 */
export async function runResolveCheck(
  steps: readonly Step[],
  probe: ResolveProbe,
  options: ResolveCheckOptions = {},
): Promise<ResolveCheckOutcome> {
  if (!probe.isAvailable()) {
    return {
      diagnostics: [],
      warnings: [
        {
          code: 'RESOLVE_CHECK_UNAVAILABLE',
          message:
            '定位预检未执行：浏览器不可用（PW_RESOLVE_CHECK_BROWSER=0 显式关闭，或运行环境没有可用的 Chromium）。不阻断运行；可用 validate?resolveCheck=false 显式关闭本开关',
        },
      ],
      probed: 0,
    };
  }

  const maxProbeSteps = options.maxProbeSteps ?? 20;
  const diagnostics: ValidateDiagnostic[] = [];
  const warnings: { code: string; message: string }[] = [];
  let currentUrl: string | null = null;
  let pageUnreachable = false;
  /** 探测尝试次数（用于 maxProbeSteps 上限，防止 200 步用例把 validate 拖成分钟级） */
  let attempts = 0;
  /** 真正拿到 count 的步数（缓存决策依据） */
  let solved = 0;
  let unresolved = 0;

  /** 预检整体不可用：丢弃已产出的诊断，只留一条结构化警告（不伪造结论） */
  const unavailableOutcome = (reason: string): ResolveCheckOutcome => ({
    diagnostics: [],
    warnings: [
      {
        code: 'RESOLVE_CHECK_UNAVAILABLE',
        message: `定位预检降级：浏览器不可用（${reason}）。本次不产诊断、不阻断运行；可稍后重试，或用 validate?resolveCheck=false 关闭`,
      },
    ],
    probed: 0,
  });

  try {
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      if (step === undefined) continue;

      // 记录页面上下文（goto 是唯一可静态确定 URL 的动作）
      if (step.action === 'goto' && typeof step.url === 'string' && step.url !== '') {
        currentUrl = step.url;
        if (attempts < maxProbeSteps) {
          attempts += 1;
          let opened: boolean;
          try {
            opened = await probe.open(currentUrl);
          } catch (error) {
            if (error instanceof ProbeUnavailableError) return unavailableOutcome(error.message);
            throw error;
          }
          if (!opened) {
            pageUnreachable = true;
            warnings.push({
              code: 'RESOLVE_CHECK_PAGE_UNREACHABLE',
              message: `定位预检跳过 ${currentUrl}：页面打不开（${probe.kind}）`,
            });
          } else {
            pageUnreachable = false;
          }
        }
        continue;
      }

      const target = (step as { target?: Target }).target;
      if (!isElementTarget(target)) continue;

      const stepOrigin = nlLineOf(options.stepOrigin, step.id);

      if (currentUrl === null || pageUnreachable) {
        diagnostics.push({
          stepIndex: index,
          stepOrigin,
          kind: 'UNREACHED',
          suggestion: UNREACHED_SUGGESTION,
        });
        continue;
      }
      if (attempts >= maxProbeSteps) continue;

      attempts += 1;
      let result: ResolveProbeResult | null;
      try {
        result = await probe.count(target);
      } catch (error) {
        if (error instanceof ProbeUnavailableError) return unavailableOutcome(error.message);
        unresolved += 1;
        continue;
      }
      // F3（t9 评审）：null = 该定位器无法静态解析（pipeline/iframe 等），**不算测到**。
      // solved 只统计真的拿到 count 的步数 —— 否则「什么都没测到」也会 probed>0，
      // 于是整个 UNREACHED/PARTIAL 结论被当有效结果缓存 10 分钟（拿坏缓存挡真实探测）。
      if (result === null) {
        unresolved += 1;
        continue;
      }
      solved += 1;
      if (result.count === 1) continue;
      if (result.count === 0) {
        diagnostics.push({
          stepIndex: index,
          stepOrigin,
          kind: 'TARGET_NOT_FOUND',
          candidates: [{ locator: locatorText(target), count: 0 }],
          suggestion: notFoundSuggestion(target),
        });
        continue;
      }
      const refs = result.refs ?? [];
      diagnostics.push({
        stepIndex: index,
        stepOrigin,
        kind: 'AMBIGUOUS_TARGET',
        candidates: [
          {
            locator: locatorText(target),
            count: result.count,
            ...(refs.length > 0 ? { ref: refs[0] as string } : {}),
          },
          ...refs.slice(1, 10).map((ref) => ({ locator: locatorText(target), count: 1, ref })),
        ],
        suggestion: ambiguousSuggestion(target, result.count),
      });
    }
  } finally {
    await probe.close().catch(() => undefined);
  }

  if (unresolved > 0) {
    warnings.push({
      code: 'RESOLVE_CHECK_PARTIAL',
      message: `定位预检有 ${unresolved} 步无法静态解析（pipeline/iframe 等），已跳过（不计失败）`,
    });
  }

  return { diagnostics, warnings, probed: solved };
}

/** 目标页面 URL（首个可静态确定的 goto）；没有 goto 时返回 null（= 无页面上下文） */
export function targetUrlOf(steps: readonly Step[]): string | null {
  for (const step of steps) {
    if (step.action === 'goto' && typeof step.url === 'string' && step.url !== '') return step.url;
  }
  return null;
}

/** 阻断性诊断（UNREACHED 不算失败，不阻断 run） */
export function blockingDiagnostics(diagnostics: readonly ValidateDiagnostic[]): ValidateDiagnostic[] {
  return diagnostics.filter((item) => item.kind === 'AMBIGUOUS_TARGET' || item.kind === 'TARGET_NOT_FOUND');
}

/** 预检结论 → 人类可读摘要（run 拒绝时的 message 用） */
export function summarizeDiagnostics(diagnostics: readonly ValidateDiagnostic[]): string {
  const blocking = blockingDiagnostics(diagnostics);
  if (blocking.length === 0) return '定位预检未发现问题';
  const parts = blocking.slice(0, 3).map((item) => `第 ${item.stepIndex + 1} 步 ${item.kind}`);
  const more = blocking.length > 3 ? ` 等 ${blocking.length} 处` : '';
  return `定位预检未通过：${parts.join('、')}${more}`;
}
