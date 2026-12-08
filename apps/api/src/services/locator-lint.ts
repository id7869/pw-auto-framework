/**
 * 定位策略 lint（plan §4.14「定位策略 lint（locatorPolicy）」）。
 *
 * 分工（别混，混了会互相覆盖）：
 * - resolve-check.ts 解决「这条定位器现在命中几个」（动态 count 探测，产出 diagnostics）；
 * - 本文件解决「这条定位器写法本身有多脆弱」（纯静态规则，不打开页面、不执行 JS，产出 warnings）。
 *
 * 纪律：
 * - 阈值只从 case.locatorPolicy 取（缺省见 contracts 的 CASE_LOCATOR_POLICY_DEFAULTS），本文件不写第二份默认值；
 * - 档位只从 runOptions.validate.locatorLint 取（缺省见 RUN_VALIDATE_DEFAULTS，单点取值 resolveLocatorLint）；
 * - 只报告、不改写：lint 绝不修改 steps / 定位器（自动改写等于替调用方改用例，是另一种伪造）；
 * - 每条结论都带「可执行建议 + 文件:行位置」：位置优先用 NL 行号（stepOrigin），没有就退回 steps 下标。
 */

import {
  describeTarget,
  resolveCaseLocatorPolicy,
  type CaseLocatorPolicy,
  type Step,
  type StepOrigin,
  type Target,
  type ValidationWarning,
} from '@pw-auto/contracts';
import { isElementTarget } from './resolve-check.ts';

/** 四条静态规则的稳定标识（同时就是 case.locatorPolicy 的字段名，便于「哪条策略触发」直接对上） */
export const LOCATOR_LINT_RULES = ['maxNthChain', 'maxCssDepth', 'preferTestId', 'forbidBareText'] as const;
export type LocatorLintRule = (typeof LOCATOR_LINT_RULES)[number];

/**
 * 告警码（warnings[].code）：字面量稳定，调用方/前端按码过滤。
 * 刻意与 resolve-check 的 RESOLVE_CHECK_* 码分开 —— 两套诊断各用各的码，合并时谁都不会被覆盖。
 */
export const LOCATOR_LINT_CODES: Readonly<Record<LocatorLintRule, string>> = Object.freeze({
  maxNthChain: 'LOCATOR_LINT_NTH_CHAIN',
  maxCssDepth: 'LOCATOR_LINT_CSS_DEPTH',
  preferTestId: 'LOCATOR_LINT_PREFER_TEST_ID',
  forbidBareText: 'LOCATOR_LINT_BARE_TEXT',
});

export interface LocatorLintFinding {
  rule: LocatorLintRule;
  /** 机器可读告警码（= LOCATOR_LINT_CODES[rule]） */
  code: string;
  /** steps[] 下标（0 起） */
  stepIndex: number;
  /** 步骤 id（进 warnings[].stepId；没有合法 id 时为 null） */
  stepId: string | null;
  /** 定位器文本（describeTarget 口径） */
  locator: string;
  /** 实际值（nth 链长 / CSS 深度）；布尔类规则为 null */
  actual: number | null;
  /** 策略上限（布尔类规则为 null） */
  limit: number | null;
  /** 现象描述（不含位置，位置在 suggestion 里，避免同一句话里位置出现两次） */
  message: string;
  /** 可执行改法 + 「文件:行」位置 */
  suggestion: string;
  /** 「文件:行」形态的位置（NL 行号优先，否则 steps 下标）：case:<id>:12 / case:<id>:steps[3] */
  location: string;
}

export interface LocatorLintOptions {
  /** 用例 id（拼进 location 的「文件」段；缺省 'case'） */
  caseId?: string;
  /** NL 行号映射（stepId → 1 起行号；手写 steps 通常没有） */
  stepOrigin?: StepOrigin | null;
}

/** 定位器文本：describeTarget 对未知形状会抛，这里兜底成 JSON —— lint 不许把 validate 打挂 */
export function locatorTextOf(target: Target): string {
  try {
    return describeTarget(target);
  } catch {
    return JSON.stringify(target);
  }
}

/**
 * nth 链长：pipeline 里 nth / first / last 的**总个数**。
 * 口径：嵌套目标（filter.has / filter.hasNot / and / or / child / frame）里的链也算进去 ——
 * 因为它们在官方语义里是同一条链式调用，只数最外层会漏掉「filter 里再 nth」这种真实脆法。
 */
export function nthChainLengthOf(target: Target): number {
  if (target.by !== 'pipeline') return 0;
  let count = 0;
  for (const op of target.ops) {
    switch (op.op) {
      case 'nth':
      case 'first':
      case 'last':
        count += 1;
        break;
      case 'filter':
        if (op.has !== undefined) count += nthChainLengthOf(op.has);
        if (op.hasNot !== undefined) count += nthChainLengthOf(op.hasNot);
        break;
      case 'and':
      case 'or':
      case 'child':
      case 'frame':
        count += nthChainLengthOf(op.target);
        break;
      default:
        break;
    }
  }
  return count;
}

/**
 * CSS 选择器深度：顶层（圆括号/方括号之外）被组合器分隔的段数。
 * 口径：`div > span` 与 `div span` 都算 2 段；`:has(a b)`、`[data-x="a b"]` 里的内容不计。
 */
export function cssDepthOf(selector: string): number {
  const text = selector.trim();
  if (text === '') return 0;
  let depth = 1;
  let nesting = 0;
  let separator = false;
  for (const ch of text) {
    if (ch === '(' || ch === '[') {
      nesting += 1;
      separator = false;
      continue;
    }
    if (ch === ')' || ch === ']') {
      nesting = Math.max(0, nesting - 1);
      continue;
    }
    if (nesting > 0) continue;
    if (ch === '>' || ch === '+' || ch === '~' || /\s/.test(ch)) {
      separator = true;
      continue;
    }
    if (separator) {
      depth += 1;
      separator = false;
    }
  }
  return depth;
}

/** 基准定位器（pipeline 取 root，其余取自身）：族级规则只判基准族，不重复判嵌套子目标 */
function baseTargetOf(target: Target): Target {
  return target.by === 'pipeline' ? baseTargetOf(target.root) : target;
}

/** 一步里真正是元素定位器的目标（page / frame 目标不是元素，跳过） */
function stepTargetsOf(step: Step): Target[] {
  const record = step as unknown as { target?: Target; targetTo?: Target };
  const targets: Target[] = [];
  if (isElementTarget(record.target)) targets.push(record.target);
  if (isElementTarget(record.targetTo)) targets.push(record.targetTo);
  return targets;
}

/**
 * NL 行号取值：`stepOrigin` 的契约为 `{ [stepId]: { nlLine: number } }`（见 contracts 的 stepOriginSchema）。
 * 裸数字是历史数据的兼容分支（早期版本写过 number），读不到就返回 undefined —— 绝不猜行号。
 */
function lineAt(origin: StepOrigin | null | undefined, stepId: string): number | undefined {
  if (origin === null || origin === undefined) return undefined;
  const value = (origin as Record<string, unknown>)[stepId];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value !== null && typeof value === 'object') {
    const line = (value as { nlLine?: unknown }).nlLine;
    if (typeof line === 'number' && Number.isFinite(line)) return line;
  }
  return undefined;
}

/** 「文件:行」位置：NL 行号优先，没有 NL 来源时退回 steps 下标（同样可跳转，不含猜测） */
function locationOf(options: LocatorLintOptions, stepIndex: number, stepId: string | null): string {
  const file = options.caseId ?? 'case';
  const line = stepId === null ? undefined : lineAt(options.stepOrigin, stepId);
  return line === undefined ? `${file}:steps[${stepIndex}]` : `${file}:${line}`;
}

/**
 * 静态检查一个用例的 steps，返回全部 finding。
 * 纯函数：不读库、不起浏览器、不改入参；档位（off/warn/error）由调用方决定怎么用这些 finding。
 */
export function lintLocatorSteps(
  steps: readonly Step[],
  policy?: CaseLocatorPolicy | null,
  options: LocatorLintOptions = {},
): LocatorLintFinding[] {
  const rules = resolveCaseLocatorPolicy(policy);
  const findings: LocatorLintFinding[] = [];

  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (step === undefined) continue;
    const stepId = typeof step.id === 'string' && step.id !== '' ? step.id : null;
    const location = locationOf(options, index, stepId);

    for (const target of stepTargetsOf(step)) {
      const locator = locatorTextOf(target);
      const base = baseTargetOf(target);

      // ① nth 链长（maxNthChain，缺省 2）
      const chain = nthChainLengthOf(target);
      if (chain > rules.maxNthChain) {
        findings.push({
          rule: 'maxNthChain',
          code: LOCATOR_LINT_CODES.maxNthChain,
          stepIndex: index,
          stepId,
          locator,
          actual: chain,
          limit: rules.maxNthChain,
          location,
          message: `${locator} 连了 ${chain} 级 nth/first/last，超过策略上限 ${rules.maxNthChain}（位置数错的根因之一）`,
          suggestion: `改用 role+name（exact: true）或 getByTestId 收敛到唯一元素，最多保留 ${rules.maxNthChain} 级 nth；位置 ${location}`,
        });
      }

      // ② CSS 深度（maxCssDepth，缺省 4）
      if (base.by === 'css') {
        const depth = cssDepthOf(base.selector);
        if (depth > rules.maxCssDepth) {
          findings.push({
            rule: 'maxCssDepth',
            code: LOCATOR_LINT_CODES.maxCssDepth,
            stepIndex: index,
            stepId,
            locator,
            actual: depth,
            limit: rules.maxCssDepth,
            location,
            message: `CSS 选择器 ${locator} 深度 ${depth}，超过策略上限 ${rules.maxCssDepth}（页面一改版就整体失效）`,
            suggestion: `收敛到 ${rules.maxCssDepth} 段以内：用最近的稳定容器 + getByRole/getByTestId 收尾；位置 ${location}`,
          });
        }
      }

      // ③ 优先 testId（preferTestId，缺省 true）：只对结构性选择器告警，避免 role/label 这类语义定位被噪音淹没
      if (rules.preferTestId && (base.by === 'css' || base.by === 'xpath')) {
        findings.push({
          rule: 'preferTestId',
          code: LOCATOR_LINT_CODES.preferTestId,
          stepIndex: index,
          stepId,
          locator,
          actual: null,
          limit: null,
          location,
          message: `${locator} 用的是 ${base.by} 结构选择器，元素层级/属性一改就失效`,
          suggestion: `优先 getByTestId('…')（或 role+name）；确实只能用 ${base.by} 时，把用例 locatorPolicy.preferTestId 置 false 显式豁免；位置 ${location}`,
        });
      }

      // ④ 禁止裸文本（forbidBareText，缺省 false：只有用例显式开启才管）
      if (rules.forbidBareText && base.by === 'text') {
        findings.push({
          rule: 'forbidBareText',
          code: LOCATOR_LINT_CODES.forbidBareText,
          stepIndex: index,
          stepId,
          locator,
          actual: null,
          limit: null,
          location,
          message: `${locator} 是裸文本定位：文案/多语言一改就失效，且文案重复时会命中多个元素`,
          suggestion: `改用 role+name（exact: true）/ getByLabel / getByTestId；位置 ${location}`,
        });
      }
    }
  }

  return findings;
}

/**
 * finding → validate/run 的 warnings（code + message + stepId）。
 * 注意 message 里只保留一次位置（suggestion 自带），避免同一条告警里出现两个行号。
 */
export function locatorLintWarnings(findings: readonly LocatorLintFinding[]): ValidationWarning[] {
  return findings.map((finding) => ({
    code: finding.code,
    message: `${finding.message}；建议：${finding.suggestion}`,
    ...(finding.stepId === null ? {} : { stepId: finding.stepId }),
  }));
}

/** 一次 lint 的整体结果（档位 + 原始 finding + 已转好的 warnings） */
export interface LocatorLintReport {
  findings: LocatorLintFinding[];
  warnings: ValidationWarning[];
}

/** 对单个用例做 lint 并给出 warnings（off 档在调用方短路，不调本函数） */
export function lintCaseLocators(
  caseId: string,
  steps: readonly Step[],
  policy?: CaseLocatorPolicy | null,
  stepOrigin?: StepOrigin | null,
): LocatorLintReport {
  const findings = lintLocatorSteps(steps, policy, { caseId, stepOrigin: stepOrigin ?? null });
  return { findings, warnings: locatorLintWarnings(findings) };
}
