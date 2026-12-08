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
 */

import {
  DIAGNOSIS_CATEGORIES,
  type DiagnosisCategory,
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
