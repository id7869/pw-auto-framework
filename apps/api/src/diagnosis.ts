/**
 * 失败分类器 v2 + 建议器（docs/OPTIMIZATION_PLAN.md §4.2「失败分类器 v2」）。
 *
 * 纪律（不可违反，来自红线「不把 LLM 塞进框架」）：
 * - 纯规则、无 LLM、无网络、无 DB：输入官方错误文本，输出 { category, evidence, recommendations }；
 * - 类别词表只在 packages/contracts 的 DIAGNOSIS_CATEGORIES 里定义，本文件不新增枚举；
 * - 规则都没命中 → UNKNOWN（兜底），绝不硬塞进某一类 —— 这样「失败项 100% 有 category」
 *   才是确定性事实，而不是靠猜；
 * - evidence 只放原文片段（错误串/状态码/选择器），不二次加工、不臆造；
 * - 归因口径仍是 verdictBasis=computed（本模块不产出任何「人工判断」语义）。
 *
 * P0-2 增量（plan §5 N1）：同一份纪律下补「归因两维」—— 7 类分类回答「是哪类错误」，
 * 归因维度（channel/timing/data/environment/product/unknown）回答「该往哪修」。
 * 归因同样是纯规则：输入只有既有诊断结论 + 已采证据，证据采不到（null）就判 unknown 并标注「证据不足」，
 * 绝不因为「看起来像」而发射信号（见本文件末尾 attributeFailure / ATTRIBUTION_RULES）。
 */

import {
  ATTRIBUTION_DIMENSIONS,
  ATTRIBUTION_INSUFFICIENT_EVIDENCE,
  ATTRIBUTION_SIGNALS,
  DIAGNOSIS_CATEGORIES,
  type AttributionDimension,
  type AttributionSignal,
  type DiagnosisCategory,
  type RunAttribution,
  type RunItem,
  type RunItemAttempt,
  type RunItemDiagnosis,
} from '@pw-auto/contracts';

interface DiagnosisRule {
  category: DiagnosisCategory;
  /** 命中任一即归入该类（规则顺序即优先级，短路返回） */
  patterns: readonly RegExp[];
  /** 可执行建议（中文，可直接给用户看） */
  recommendations: readonly string[];
}

/**
 * 七类规则（plan §4.2 表格逐条落地）+ 顺序纪律：
 * 越「具体」的特征越靠前，TIMEOUT_WAIT 这类泛化特征放最后，
 * 否则「断言失败顺带一句 Timeout」会被误判成等待问题，把根因藏起来。
 */
export const DIAGNOSIS_RULES: readonly DiagnosisRule[] = [
  {
    category: 'STRICT_MODE_VIOLATION',
    patterns: [/strict mode violation/i, /resolved to \d+ elements/i],
    recommendations: [
      '把定位器收敛到唯一元素：filter({ hasText }) / nth(n) / role+name（exact: true）',
      '先跑 validate 的定位预检（POST /api/v1/cases/{caseId}/validate），按 diagnostics.candidates 选唯一候选',
    ],
  },
  {
    category: 'ACTIONABILITY_INTERCEPTED',
    patterns: [
      /intercepts pointer events/i,
      /element is not (?:visible|stable|enabled|attached|editable)/i,
      /another element (?:would )?receive the click/i,
    ],
    recommendations: [
      '检查是否有遮罩/弹窗拦截（典型：版本更新提示、全局 loading、toast 覆盖），先关闭或等其消失',
      '改成状态等待而不是盲等：expectVisible / expectHidden 后再 click，或补 waitForLoadState',
    ],
  },
  {
    category: 'AUTH',
    patterns: [
      /\b40[13]\b/,
      /AUTH_(?:PROFILE_|EXPIRED_|SELF_HEAL_|SETUP_|CAPTURE_|NOT_)/,
      /Unauthorized/i,
      /登录态(?:已)?(?:失效|过期|不可用)/,
      /redirect(?:ed)? to \/login|跳到登录页/i,
    ],
    recommendations: [
      '先修登录态再重跑：确认系统设置中的档案未过期，必要时重新抓取 storageState',
      '看 run.auth / run.authCases 的解析结果与 expiresAt，确认本次注入的是哪个档案（运行级 override 优先）',
    ],
  },
  {
    category: 'NET_ERROR',
    patterns: [
      /net::ERR_[A-Z_]+/,
      /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EPIPE)\b/,
      /socket hang up/i,
      /\b(?:502|503|504)\b/,
    ],
    recommendations: [
      '查网关/代理与后端健康状态（502/504 多为上游异常），确认被测系统可达',
      '把不稳定依赖用 route 打桩或 HAR 回放固化，避免网络抖动伪装成用例缺陷',
    ],
  },
  {
    category: 'NAVIGATION',
    patterns: [
      /navigation (?:was )?(?:interrupted|aborted)/i,
      /frame was detached/i,
      /Execution context was destroyed/i,
      /Target (?:page, context or browser )?closed/i,
      /page has been closed/i,
    ],
    recommendations: [
      '操作后补等待：waitForURL / waitForLoadState，避免在导航过程中继续点击',
      '若触发全页刷新，改用 expect 自动重试的定位型断言，勿用手工 sleep 兜底',
    ],
  },
  {
    category: 'ASSERTION_MISMATCH',
    patterns: [
      /expect\(received\)/i,
      /toHave(?:Text|Value|Attribute|Class|Title|URL|Count|JSProperty)\b/,
      /toMatchAriaSnapshot/i,
      /Screenshot comparison failed|toHaveScreenshot/i,
    ],
    recommendations: [
      '看 expected/received 差异：文案变了改断言，数据变了查数据源（不要先改基线）',
      '视觉断言先核对容差（options.expect.toHaveScreenshot）与基线是否来自同一浏览器/视口',
      '结构断言（toMatchAriaSnapshot）变更必须先确认是产品结构变更，再走基线更新门禁（updateSnapshots + confirm）',
    ],
  },
  {
    category: 'TIMEOUT_WAIT',
    patterns: [/Timeout \d+ ?ms exceeded/i, /timed out (?:\d+ ?ms|after)/i, /\bwaiting for\b/i],
    recommendations: [
      '把固定等待换成状态等待（expect 自动重试 / waitForURL / waitForLoadState）',
      '确认是「真的慢」还是「永远不出现」：前者调 options.timeoutMs，后者改断言目标',
    ],
  },
];

const UNKNOWN_RECOMMENDATIONS: readonly string[] = [
  '规则未命中：把完整 error / trace 交人工判断（本类不做猜测，避免误导修复方向）',
  '若是新版 Playwright 的新错误文案，请补一条规则与真实样例（apps/api/src/__tests__/diagnosis.test.ts）',
];

const ANSI = /\u001b\[[0-9;]*m/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

function clip(text: string, limit = 2000): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length <= limit ? single : `${single.slice(0, limit - 1)}…`;
}

/** 判定单段错误文本（供单测直接使用；返回命中的类别与命中片段） */
export function classifyFailureText(text: string): { category: DiagnosisCategory; matched: string[] } {
  const normalized = stripAnsi(text);
  for (const rule of DIAGNOSIS_RULES) {
    const matched: string[] = [];
    for (const pattern of rule.patterns) {
      const found = pattern.exec(normalized);
      if (found !== null) matched.push(found[0]);
    }
    if (matched.length > 0) return { category: rule.category, matched };
  }
  return { category: 'UNKNOWN', matched: [] };
}

/** 取错误正文里有信息量的前几行（去掉栈帧与代码框，保留 Message/Expected/Received 等） */
function leadingLines(text: string, limit = 3): string[] {
  const out: string[] = [];
  for (const rawLine of stripAnsi(text).split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    if (/^at\s+\S+:\d+:\d+/.test(line)) continue;
    if (/^\d+\s*\|/.test(line)) continue;
    if (line === 'Call log:' || line === 'Call Log:') continue;
    out.push(line);
    if (out.length >= limit) break;
  }
  return out;
}

/** 单段错误文本 → 结构化诊断（category / evidence / recommendations） */
export function buildDiagnosis(text: string): RunItemDiagnosis {
  const { category, matched } = classifyFailureText(text);
  const evidence: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [...matched, ...leadingLines(text)]) {
    const value = clip(candidate);
    if (value === '' || seen.has(value)) continue;
    seen.add(value);
    evidence.push(value);
    if (evidence.length >= 50) break;
  }
  const recommendations =
    category === 'UNKNOWN'
      ? [...UNKNOWN_RECOMMENDATIONS]
      : (DIAGNOSIS_RULES.find((rule) => rule.category === category)?.recommendations ?? [...UNKNOWN_RECOMMENDATIONS]);
  return {
    category,
    evidence: evidence.length === 0 ? [clip(text) || '（错误正文为空）'] : evidence,
    recommendations: recommendations.slice(0, 20).map((item) => clip(item)),
  };
}

/** 失败尝试的错误正文（error → errors[] → stderr 依次拼接；不含 stdout，避免日志噪音淹没特征） */
export function failureTextOfAttempt(attempt: RunItemAttempt): string {
  const parts: string[] = [];
  if (attempt.error && attempt.error.message) parts.push(attempt.error.message);
  for (const error of attempt.errors ?? []) {
    if (error.message) parts.push(error.message);
  }
  if (attempt.stderr && attempt.stderr.trim() !== '') parts.push(attempt.stderr);
  return parts.join('\n');
}

/**
 * 逐项诊断：只对「真的失败过」的项产出（attempts 里有 failed/timedOut）。
 * 通过项返回 undefined（契约里 diagnosis 是可选项，缺省即无诊断）。
 */
export function diagnoseRunItem(item: RunItem): RunItemDiagnosis | undefined {
  const failed = item.attempts.filter((attempt) => attempt.status === 'failed' || attempt.status === 'timedOut');
  if (failed.length === 0) return undefined;
  const text = failed.map((attempt) => failureTextOfAttempt(attempt)).filter((part) => part.trim() !== '').join('\n');
  return buildDiagnosis(text === '' ? (failed[0]?.error?.message ?? '（未提供错误正文）') : text);
}

/** 诊断类别白名单校验（供服务层/测试断言用，防止本模块之外的字符串漏网） */
export function isDiagnosisCategory(value: string): value is DiagnosisCategory {
  return (DIAGNOSIS_CATEGORIES as readonly string[]).includes(value);
}

// ============================================================================================
// 归因两维（P0-2 / plan §5 N1、§6.1、§6.3）
//
// 输入只有两块：①既有 7 类分类器的结论；②已采证据（网络请求数、交互返回与状态变化、通道矩阵、
// 重复执行结果、直连探测对照）。输出只有一块：RunAttribution（dimension + signals + evidenceRefs）。
//
// 三条不可让步的口径：
// 1) 纯函数：不读文件、不发请求、不碰 DB、不调 LLM —— 同一输入必然同一输出（单测直接断言）；
// 2) null ≠ 0：证据字段为 null 表示「未采集」，只有明确采到 0/true/false 才允许判；
// 3) 证据不足 → dimension='unknown' + signals=[] + note 以「证据不足」开头，绝不补一个像样的信号。
// ============================================================================================

/** 通道矩阵单元格（N2 的 contrastMatrix.cells；本模块只读，采集在通道探针里做） */
export interface AttributionContrastCell {
  /** 通道：role=声明式定位 / dispatch=合成事件 / coord=坐标点选 */
  channel: 'role' | 'dispatch' | 'coord';
  /** 输入方式（如 fill、逐字输入） */
  input: string;
  /** 通过次数 */
  pass: number;
  /** 失败次数 */
  fail: number;
  /** 该单元格观测到的业务检索请求数（用来区分「没触发」与「触发了但慢」） */
  netRequests: number;
}

/** 直连探测（curl 直连）与浏览器同名请求的对照 */
export interface AttributionDirectProbe {
  /** curl 直连的 HTTP 状态码（0 = 连不上） */
  httpStatus: number;
  /** 浏览器里同一请求是否成功 */
  browserOk: boolean;
  /** 运行是否经过代理（null = 未采集，**不得**默认成 false） */
  proxyConfigured: boolean | null;
  /** 浏览器二进制/通道是否与预期不一致（null = 未采集） */
  binaryMismatch: boolean | null;
}

/**
 * 归因输入 = 既有诊断结论 + 已采证据。
 * 每个证据字段都允许 null：null 是「没采」，0/false 是「采到了且为否」——两者结论完全不同。
 */
export interface AttributionEvidence {
  /** 既有 7 类分类器对失败项的结论（可多个） */
  categories: readonly DiagnosisCategory[];
  /** 失败前「相关」网络请求条数；null = 未采集 */
  relatedNetworkRequests: number | null;
  /** 交互动作（click/dispatch/…）是否返回成功；null = 未采集或无交互 */
  interactionDispatched: boolean | null;
  /** 交互返回成功后，目标状态是否发生变化；null = 未采集 */
  targetStateChanged: boolean | null;
  /** N2 通道矩阵单元格；缺省/[] = 没跑矩阵 */
  contrastCells?: readonly AttributionContrastCell[];
  /** 同一断言的重复观测结果（reproduce 缺省 3 次）；缺省/[] = 没做重复 */
  repeatedOutcomes?: readonly ('passed' | 'failed')[];
  /** 直连探测对照；缺省/null = 没探测 */
  directProbe?: AttributionDirectProbe | null;
}

/**
 * 已采证据的**四类来源**（P0-2 补口 / t28）：把 t26（N3 副作用断言）与 t27（N2 通道矩阵）
 * 产出的东西原样喂给归因规则，规则本身不改 —— 缺哪类来源就写 null/[]，绝不臆造。
 *
 * 口径（与规则一一对应）：
 * - network：失败前「相关业务请求」条数（N3 expectNetworkSideEffect 的观测）；
 * - state：交互是否返回成功 + 交互后目标状态是否变化（N3 expectDomMutation 的观测）；
 * - matrix：通道矩阵（N2 contrastMatrix 的 cells；networkWait 不在归因矩阵口径里，会被丢掉）；
 * - directProbe：curl 直连 vs 浏览器对照。
 */
export interface AttributionEvidenceSources {
  /** N3 网络：失败前相关请求条数；null/缺省 = 未采集 */
  network?: { relatedRequests: number } | null;
  /** N3 状态：交互是否成功 + 目标状态是否变化；null/缺省 = 未采集 */
  state?: { dispatched: boolean; changed: boolean } | null;
  /** N2 矩阵：通道矩阵单元格（contract 的 contrastMatrix.cells 形状）；null/缺省 = 没跑矩阵 */
  matrix?: readonly { channel: string; input: string; pass: number; fail: number; netRequests: number }[] | null;
  /** 直连探测对照；null/缺省 = 没探测 */
  directProbe?: AttributionDirectProbe | null;
  /** 同一断言的重复观测；null/缺省 = 用 attempts 序列 */
  repeatedOutcomes?: readonly ('passed' | 'failed')[] | null;
}

/** 归因矩阵口径里的通道（networkWait 属于「等待就绪」，不参与「定位通道」对照） */
const ATTRIBUTION_MATRIX_CHANNELS = ['role', 'dispatch', 'coord'] as const;

/**
 * 四类来源 → AttributionEvidence（纯映射，不做任何推断）。
 * 纪律：来源缺失一律落 null/[]（= 未采集），由规则决定「证据不足」。
 */
export function evidenceFromSources(
  sources: AttributionEvidenceSources,
  categories: readonly DiagnosisCategory[],
): AttributionEvidence {
  const matrixCells: AttributionContrastCell[] = [];
  for (const cell of sources.matrix ?? []) {
    if (!(ATTRIBUTION_MATRIX_CHANNELS as readonly string[]).includes(cell.channel)) continue;
    matrixCells.push({
      channel: cell.channel as AttributionContrastCell['channel'],
      input: cell.input,
      pass: cell.pass,
      fail: cell.fail,
      netRequests: cell.netRequests,
    });
  }
  return {
    categories,
    relatedNetworkRequests: sources.network === undefined || sources.network === null ? null : sources.network.relatedRequests,
    interactionDispatched: sources.state === undefined || sources.state === null ? null : sources.state.dispatched,
    targetStateChanged: sources.state === undefined || sources.state === null ? null : sources.state.changed,
    contrastCells: matrixCells,
    repeatedOutcomes: sources.repeatedOutcomes ?? [],
    directProbe: sources.directProbe ?? null,
  };
}

/** 矩阵单元格上的副作用观测（探针随矩阵落库的东西；只取归因需要的字段） */
export interface ProbeSideEffectCell {
  channel: string;
  input: string;
  /** 通过次数：探针的通过判据是「netRequests>0 **且** 动作后 DOM 变化」 */
  pass: number;
  fail: number;
  /** 该格观测到的业务检索请求总数（repeat 次之和） */
  netRequests: number;
}

/**
 * 矩阵副作用观测 → 归因来源（t48 / 评审 H1：把探针采到的 network / state 回灌）。
 *
 * 探针每格已经采到两件事实并随矩阵落库：业务请求数（netRequests）与「动作后 DOM 是否变化」——
 * 后者不是独立字段，而是编码在该格的通过/失败里：**通过 ⇔ netRequests>0 且 DOM 变了**
 * （判据见 contrast-probe-playwright 的头注释；本函数不改判据，只按它反推）。
 *
 * 口径（只报「确实观测到」的量；反推不出来就整项不给，由规则判「证据不足」）：
 * - 没有任何单元格 → network / state 都不给（= 未采集，绝不填 0/false）；
 * - network：把归因口径内通道格（role/dispatch/coord）的请求数求和，即「失败前的相关请求条数」；
 *   **0 是观测到的 0**（探针确实驱动过且没看到请求），与「没采到」用「有没有 network 字段」区分；
 * - state：
 *   · 任一格 pass>0 → 至少一次「有请求 + DOM 变化」→ dispatched=true, changed=true；
 *   · 全格 pass=0 且请求数>0 → 这些请求没带来一次通过 ⇒ DOM 没变 → dispatched=true, changed=false
 *     （这正是「有网络副作用但事件没生效」= EVENT_NOT_APPLIED 的证据）；
 *   · 全格请求数也是 0 → DOM 到底变没变无从判定 → state 整体不给（不填 false 冒充）。
 */
export function sideEffectSourcesFromMatrix(
  cells: readonly ProbeSideEffectCell[] | null | undefined,
): Pick<AttributionEvidenceSources, 'network' | 'state'> {
  const observed = (cells ?? []).filter(
    (cell) => (ATTRIBUTION_MATRIX_CHANNELS as readonly string[]).includes(cell.channel) && cell.pass + cell.fail > 0,
  );
  if (observed.length === 0) return {};

  const relatedRequests = observed.reduce((sum, cell) => sum + Math.max(0, cell.netRequests), 0);
  const network = { relatedRequests };
  if (observed.some((cell) => cell.pass > 0)) {
    return { network, state: { dispatched: true, changed: true } };
  }
  if (relatedRequests > 0) {
    return { network, state: { dispatched: true, changed: false } };
  }
  // 探针跑过，但既没有一次通过、也没有任何业务请求：DOM 是否变化未知 → 不发射 state
  return { network };
}

/** 单条归因规则：命中即产出「信号 + 一句可展示的证据」 */
export interface AttributionRule {
  /** 规则名（中文，直接进报告/日志与单测断言） */
  name: string;
  /** 该规则命中所属的维度 */
  dimension: AttributionDimension;
  /** 命中返回证据条目；空数组 = 未命中（不允许「差不多命中」） */
  evaluate: (evidence: AttributionEvidence) => { signal: AttributionSignal; evidence: string }[];
}

/** 「3 次结果不一致」的就绪阈值（plan §5 N1；对应 plan §6.2 的 reproduce 缺省 3） */
export const ATTRIBUTION_TIMING_MIN_SAMPLES = 3;

/**
 * 五条归因规则（plan §5 N1 逐条落地）。
 * **顺序即优先级**：先命中的维度作为主维度（通道 > 时序 > 环境 > 数据 > 产品）。
 * 每条规则都只在证据明确时命中 —— 采不到（null）一律不判，这是 unknown 唯一正当来源。
 */
export const ATTRIBUTION_RULES: readonly AttributionRule[] = [
  {
    name: '断言/超时失败且失败前无相关网络请求',
    dimension: 'channel',
    evaluate: (evidence) => {
      const assertionLike =
        evidence.categories.includes('ASSERTION_MISMATCH') || evidence.categories.includes('TIMEOUT_WAIT');
      if (!assertionLike) return [];
      // 只有明确采到「0 条」才算证据；>0 说明副作用已发生（不是本条），null 说明没采（不能判）
      if (evidence.relatedNetworkRequests !== 0) return [];
      return [
        {
          signal: 'NO_SIDE_EFFECT_INPUT',
          evidence: `失败前相关网络请求 0 条（失败分类 ${evidence.categories.join('/')}）：输入没有产生副作用`,
        },
      ];
    },
  },
  {
    name: 'click/dispatch 返回成功但目标状态未变',
    dimension: 'channel',
    evaluate: (evidence) => {
      if (evidence.interactionDispatched !== true) return [];
      if (evidence.targetStateChanged !== false) return [];
      return [
        {
          signal: 'EVENT_NOT_APPLIED',
          evidence: '交互动作返回成功，但目标状态未发生变化：事件没有作用到控件上',
        },
      ];
    },
  },
  {
    name: 'role 失败而坐标成功（通道矩阵）',
    dimension: 'channel',
    evaluate: (evidence) => {
      const cells = evidence.contrastCells ?? [];
      const cellText = (cell: AttributionContrastCell): string =>
        `${cell.channel}+${cell.input} 通过 ${cell.pass} / 失败 ${cell.fail}（检索请求 ${cell.netRequests}）`;
      const roleFailed = cells.filter((cell) => cell.channel === 'role' && cell.fail > 0 && cell.pass === 0);
      const coordPassed = cells.filter((cell) => cell.channel === 'coord' && cell.pass > 0 && cell.fail === 0);
      if (roleFailed.length === 0 || coordPassed.length === 0) return [];
      return [
        {
          signal: 'LOCATOR_CHANNEL_MISMATCH',
          evidence: `通道矩阵对照：${roleFailed.map(cellText).join('、')}；${coordPassed.map(cellText).join('、')}`,
        },
      ];
    },
  },
  {
    name: '同一断言重复执行结果不一致',
    dimension: 'timing',
    evaluate: (evidence) => {
      const samples = evidence.repeatedOutcomes ?? [];
      // plan §5 N1 的阈值是 3 次：少于 3 次不足以判「时好时坏」，留给 unknown
      if (samples.length < ATTRIBUTION_TIMING_MIN_SAMPLES) return [];
      const passed = samples.filter((sample) => sample === 'passed').length;
      const failed = samples.length - passed;
      if (passed === 0 || failed === 0) return [];
      return [
        {
          signal: 'TIMING_NOT_READY',
          evidence: `同一断言重复 ${samples.length} 次结果不一致：通过 ${passed} / 失败 ${failed}`,
        },
      ];
    },
  },
  {
    name: 'curl 直连 200 而浏览器失败',
    dimension: 'environment',
    evaluate: (evidence) => {
      const probe = evidence.directProbe ?? null;
      if (probe === null) return [];
      // 前提：直连成功、浏览器失败。直连本身失败就不属于这条（那是网络/后端问题）
      if (probe.httpStatus !== 200 || probe.browserOk !== false) return [];
      // 代理与二进制必须二选一采到；两个都采不到 → 证据不足，绝不各打五十大板
      if (probe.proxyConfigured === true) {
        return [
          {
            signal: 'PROXY_INTERCEPTED',
            evidence: 'curl 直连返回 200、浏览器同一请求失败，且运行经过代理：请求被代理改写/拦截',
          },
        ];
      }
      if (probe.binaryMismatch === true) {
        return [
          {
            signal: 'CHANNEL_BINARY_MISMATCH',
            evidence: 'curl 直连返回 200、浏览器同一请求失败，且浏览器二进制/通道与预期不一致',
          },
        ];
      }
      return [];
    },
  },
];

/**
 * 把命中结果收敛成契约里的 RunAttribution。
 *
 * - dimension = 优先级最高的命中维度（规则顺序即优先级）；一条结论只给一个主维度；
 * - signals = 本次**全部**命中信号（可能跨维度）去重后按 ATTRIBUTION_SIGNALS 顺序排列：
 *   信号是观测事实，维度是修复方向，两者刻意分开；
 * - 无命中 → unknown + signals=[] + note 以「证据不足」开头（note 里列出缺哪几项证据，便于补采）。
 */
export function attributeFailure(evidence: AttributionEvidence): RunAttribution {
  const hits: { dimension: AttributionDimension; signal: AttributionSignal; evidence: string }[] = [];
  for (const rule of ATTRIBUTION_RULES) {
    for (const hit of rule.evaluate(evidence)) {
      hits.push({ dimension: rule.dimension, signal: hit.signal, evidence: hit.evidence });
    }
  }

  if (hits.length === 0) {
    const missing = missingEvidenceOf(evidence);
    return {
      dimension: 'unknown',
      signals: [],
      evidenceRefs: [],
      note: `${ATTRIBUTION_INSUFFICIENT_EVIDENCE}：当前证据下没有规则能判定（${missing.length === 0 ? '五条规则均不成立' : `缺少${missing.join('、')}`}）`,
    };
  }

  const dimension = hits[0]!.dimension;
  const signals = ATTRIBUTION_SIGNALS.filter((signal) => hits.some((hit) => hit.signal === signal));
  const evidenceRefs: string[] = [];
  for (const hit of hits) {
    const text = clip(hit.evidence);
    if (text === '' || evidenceRefs.includes(text)) continue;
    evidenceRefs.push(text);
    if (evidenceRefs.length >= 50) break;
  }
  return { dimension, signals, evidenceRefs };
}

/** 「缺哪些证据」的稳定清单（只描述缺失，不据此推断任何信号） */
function missingEvidenceOf(evidence: AttributionEvidence): string[] {
  const missing: string[] = [];
  if (evidence.relatedNetworkRequests === null) missing.push('「失败前相关网络请求数」');
  if (evidence.interactionDispatched === null || evidence.targetStateChanged === null) {
    missing.push('「交互返回结果 / 目标状态变化」');
  }
  if ((evidence.contrastCells ?? []).length === 0) missing.push('「通道矩阵」');
  if ((evidence.repeatedOutcomes ?? []).length < ATTRIBUTION_TIMING_MIN_SAMPLES) missing.push('「重复执行结果（≥3 次）」');
  if ((evidence.directProbe ?? null) === null) missing.push('「直连探测对照」');
  return missing;
}

/**
 * 逐项归因：只对**真的失败过**的项产出（与 diagnoseRunItem 同口径），通过项返回 undefined。
 *
 * P0-2 补口（t28）：现在会真正消费 t26/t27 产出的四类证据（network / state / matrix / directProbe），
 * 于是 NO_SIDE_EFFECT_INPUT / EVENT_NOT_APPLIED / LOCATOR_CHANNEL_MISMATCH 不再「永远 unknown」。
 * 证据不传（或传 null/[]）= 未采集 → 仍然是 unknown + 「证据不足」，规则一行没放宽。
 */
export function attributeRunItem(item: RunItem, sources: AttributionEvidenceSources = {}): RunAttribution | undefined {
  const failed = item.attempts.filter((attempt) => attempt.status === 'failed' || attempt.status === 'timedOut');
  if (failed.length === 0) return undefined;

  const diagnosis = diagnoseRunItem(item);
  const repeatedOutcomes = item.attempts
    .filter((attempt) => attempt.status === 'passed' || attempt.status === 'failed' || attempt.status === 'timedOut')
    .map((attempt): 'passed' | 'failed' => (attempt.status === 'passed' ? 'passed' : 'failed'));

  return attributeFailure({
    ...evidenceFromSources(sources, diagnosis === undefined ? [] : [diagnosis.category]),
    // 来源没给重复观测时，退回 attempts 序列（重试场景天然构成 repeat）
    ...(sources.repeatedOutcomes === undefined || sources.repeatedOutcomes === null ? { repeatedOutcomes } : {}),
  });
}

/** 批量补归因（不改动传入数组；无归因的项原样返回，保证「通过项不落字段」） */
export function withRunItemAttribution(
  items: readonly RunItem[],
  sources: AttributionEvidenceSources = {},
): RunItem[] {
  return items.map((item) => {
    const attribution = attributeRunItem(item, sources);
    return attribution === undefined ? item : { ...item, attribution };
  });
}

/**
 * 运行级归因：把失败项的归因归纳成一条（plan §6.3 的 Run.attribution）。
 *
 * 口径（确定性，只做「取多数」这一种归纳，不引入主观排序）：
 * 1) 主维度 = 出现次数最多的维度；并列时按 ATTRIBUTION_DIMENSIONS 顺序取靠前的；
 * 2) signals = **主维度下**各项信号的并集（跨维度信号不并入，避免「主维度说通道、信号说时序」）；
 * 3) evidenceRefs 带 itemKey 前缀，能回到具体是哪一项；
 * 4) 没有任何失败项归因 → undefined（不发射空结论）。
 */
export function aggregateRunAttribution(items: readonly RunItem[]): RunAttribution | undefined {
  const attributed = items.filter(
    (item): item is RunItem & { attribution: RunAttribution } => item.attribution !== undefined,
  );
  if (attributed.length === 0) return undefined;

  const counts = new Map<AttributionDimension, number>();
  for (const item of attributed) {
    counts.set(item.attribution.dimension, (counts.get(item.attribution.dimension) ?? 0) + 1);
  }
  let dimension: AttributionDimension = ATTRIBUTION_DIMENSIONS[0]!;
  let best = -1;
  for (const candidate of ATTRIBUTION_DIMENSIONS) {
    const count = counts.get(candidate) ?? 0;
    if (count > best) {
      best = count;
      dimension = candidate;
    }
  }

  const sameDimension = attributed.filter((item) => item.attribution.dimension === dimension);
  const signals = ATTRIBUTION_SIGNALS.filter((signal) =>
    sameDimension.some((item) => item.attribution.signals.includes(signal)),
  );
  const evidenceRefs: string[] = [];
  for (const item of sameDimension) {
    for (const ref of item.attribution.evidenceRefs) {
      const text = clip(`${item.itemKey}：${ref}`);
      if (text === '' || evidenceRefs.includes(text)) continue;
      evidenceRefs.push(text);
      if (evidenceRefs.length >= 50) break;
    }
    if (evidenceRefs.length >= 50) break;
  }

  if (dimension === 'unknown') {
    return {
      dimension,
      signals,
      evidenceRefs,
      note: `${ATTRIBUTION_INSUFFICIENT_EVIDENCE}：本次运行 ${attributed.length} 个失败项均未采到可判归因的证据`,
    };
  }
  return { dimension, signals, evidenceRefs };
}

