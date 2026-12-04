/**
 * v2 定位器编译器：把 contracts 的 `Target` 编译成**官方 locator / frameLocator 表达式**。
 *
 * 官方对应关系（https://playwright.dev/docs/locators）：
 * - role/testId/label/placeholder/text/alt/title/css → getByRole / getByTestId / … / locator(css)
 * - xpath → locator('xpath=…')（编译期必出 XPATH_SELECTOR 告警，与 css 的 CSS_SELECTOR 同级）
 * - page → 页面级动作的显式目标（page.goto / page.reload / expect(page) …）
 * - frame → frameLocator / <locator>.contentFrame()（进入 iframe 后再定位）
 * - pipeline → 官方链式算子 .nth()/.first()/.last()/.filter({…})/.and()/.or()/子定位器/.frameLocator()
 *
 * 冻结纪律：v1 八族（role/testId/label/placeholder/text/alt/title/css）的发射文本**逐字节不变**，
 * 因此本文件里 v1 分支的选项顺序（name → exact → level）与 expressions.ts 完全一致。
 */

import {
  PIPELINE_MAX_OPS,
  ROLE_STATE_FLAGS,
  TARGET_BY,
  type RoleStateFlag,
} from '@pw-auto/contracts';

import {
  compileValueExpression,
  isRecord,
  jsonLiteral,
  pushIssue,
  type ExpressionCompileContext,
} from './expressions.ts';

/** 定位器的接收者：页面 / 元素 / 已进入的 iframe。 */
export type LocatorReceiver = 'page' | 'locator' | 'frameLocator';

export interface CompiledTarget {
  /** 官方表达式文本（可直接拼到 await 后面）。 */
  expr: string;
  /** 表达式产出的官方对象类型。 */
  kind: 'page' | 'locator' | 'frameLocator';
  /** 链上是否已出现过 nth/first/last（strictMode 补索引时用）。 */
  indexed: boolean;
}

const TARGET_BY_SET: ReadonlySet<string> = new Set<string>(TARGET_BY);
const MAX_ROLE_LENGTH = 64;
const MAX_SELECTOR_LENGTH = 2048;

function baseOf(receiver: LocatorReceiver, baseExpr: string | undefined): CompiledTarget {
  if (receiver === 'page') return { expr: 'page', kind: 'page', indexed: false };
  return { expr: baseExpr ?? 'page', kind: receiver, indexed: false };
}

function requireString(
  value: unknown,
  ctx: ExpressionCompileContext,
  path: string,
  message: string,
  maxLength: number,
): string | null {
  if (typeof value !== 'string' || value === '') {
    pushIssue(ctx, 'INVALID_STEP', message, path);
    return null;
  }
  if (value.length > maxLength) {
    pushIssue(ctx, 'INVALID_STEP', `${message}（长度超过 ${maxLength}）`, path);
    return null;
  }
  return value;
}

/** role 的布尔状态（只输出显式给出的，顺序固定为 ROLE_STATE_FLAGS） */
function roleStateOptions(target: Record<string, unknown>): string[] {
  const parts: string[] = [];
  for (const flag of ROLE_STATE_FLAGS) {
    const value = target[flag as RoleStateFlag];
    if (typeof value === 'boolean') parts.push(`${flag}: ${value ? 'true' : 'false'}`);
  }
  return parts;
}

/** JS 字符串拼接表达式：('a' + <middle> + 'b')（中间件已是合法 JS 表达式） */
function concatStringExpr(prefix: string, middle: string, suffix: string): string {
  return `(${jsonLiteral(prefix)} + ${middle} + ${jsonLiteral(suffix)})`;
}

/** CSS 属性值转义（name/url 片段进 iframe[attr="…"] 前必须处理引号与反斜杠） */
function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * 编译叶子定位族（非 pipeline / 非 page）。
 * base 决定方法挂在 page、locator 还是 frameLocator 上。
 */
export function compileLeaf(
  target: Record<string, unknown>,
  by: string,
  ctx: ExpressionCompileContext,
  base: CompiledTarget,
): CompiledTarget | null {
  switch (by) {
    case 'role': {
      const role = requireString(target['role'], ctx, 'target.role', 'target.by=role 时必须提供 role', MAX_ROLE_LENGTH);
      if (role === null) return null;
      const options: string[] = [];
      if (typeof target['name'] === 'string' && target['name'] !== '') {
        const nameExpr = compileValueExpression(target['name'], ctx, 'target.name');
        options.push(`name: ${nameExpr.expr}`);
      }
      if (target['exact'] === true) options.push('exact: true');
      const level = target['level'];
      if (level !== undefined && level !== null) {
        if (typeof level !== 'number' || !Number.isInteger(level) || level < 1 || level > 6) {
          // 与 contracts 的 roleSchema 一致：level 只能是 1..6
          pushIssue(ctx, 'INVALID_STEP', 'target.level 必须是 1..6 的整数', 'target.level');
        } else {
          options.push(`level: ${level}`);
        }
      }
      options.push(...roleStateOptions(target));
      const optionText = options.length === 0 ? '' : `, { ${options.join(', ')} }`;
      return { expr: `${base.expr}.getByRole(${jsonLiteral(role)}${optionText})`, kind: 'locator', indexed: false };
    }
    case 'testId': {
      const testId = requireString(target['testId'], ctx, 'target.testId', 'target.by=testId 时必须提供 testId', 1024);
      if (testId === null) return null;
      const expr = compileValueExpression(testId, ctx, 'target.testId');
      return { expr: `${base.expr}.getByTestId(${expr.expr})`, kind: 'locator', indexed: false };
    }
    case 'label':
    case 'placeholder':
    case 'text':
    case 'alt':
    case 'title': {
      const text = requireString(target['text'], ctx, 'target.text', `target.by=${by} 时必须提供 text`, 4096);
      if (text === null) return null;
      const expr = compileValueExpression(text, ctx, 'target.text');
      const optionText = target['exact'] === true ? ', { exact: true }' : '';
      const method =
        by === 'label'
          ? 'getByLabel'
          : by === 'placeholder'
            ? 'getByPlaceholder'
            : by === 'text'
              ? 'getByText'
              : by === 'alt'
                ? 'getByAltText'
                : 'getByTitle';
      return { expr: `${base.expr}.${method}(${expr.expr}${optionText})`, kind: 'locator', indexed: false };
    }
    case 'css': {
      const selector = requireString(
        target['selector'],
        ctx,
        'target.selector',
        'target.by=css 时必须提供 selector',
        MAX_SELECTOR_LENGTH,
      );
      if (selector === null) return null;
      ctx.warnings.push({
        code: 'CSS_SELECTOR',
        message: `第 ${ctx.stepId ?? '?'} 步使用 css 兜底定位（不推荐，优先 role/testId/label）`,
        ...(ctx.stepId === undefined ? {} : { stepId: ctx.stepId }),
      });
      const expr = compileValueExpression(selector, ctx, 'target.selector');
      return { expr: `${base.expr}.locator(${expr.expr})`, kind: 'locator', indexed: false };
    }
    case 'xpath': {
      const selector = requireString(
        target['selector'],
        ctx,
        'target.selector',
        'target.by=xpath 时必须提供 selector',
        MAX_SELECTOR_LENGTH,
      );
      if (selector === null) return null;
      ctx.warnings.push({
        code: 'XPATH_SELECTOR',
        message: `第 ${ctx.stepId ?? '?'} 步使用 xpath 定位（官方不推荐，优先 role/testId 等语义定位器）`,
        ...(ctx.stepId === undefined ? {} : { stepId: ctx.stepId }),
      });
      const expr = compileValueExpression(selector, ctx, 'target.selector');
      // 官方要求 xpath 选择器带 "xpath=" 前缀；静态值直接把前缀拼进字面量，动态值用字符串相加。
      const xpathExpr = expr.dynamic ? `("xpath=" + ${expr.expr})` : jsonLiteral(`xpath=${selector}`);
      return { expr: `${base.expr}.locator(${xpathExpr})`, kind: 'locator', indexed: false };
    }
    default: {
      pushIssue(ctx, 'INVALID_STEP', `未知的 target.by：${by}`, 'target.by');
      return null;
    }
  }
}

/** iframe 目标 → FrameLocator 表达式 */
function compileFrame(
  target: Record<string, unknown>,
  ctx: ExpressionCompileContext,
  receiver: LocatorReceiver,
  baseExpr: string | undefined,
): CompiledTarget | null {
  const base = baseOf(receiver, baseExpr);
  const inner = target['target'];
  if (inner !== undefined && inner !== null) {
    const compiled = compileTarget(
      inner,
      ctx,
      base.kind === 'page' ? 'page' : base.kind,
      base.kind === 'page' ? undefined : base.expr,
    );
    if (compiled === null) return null;
    if (compiled.kind === 'page') {
      pushIssue(ctx, 'INVALID_STEP', 'frame.target 不能是 by:page（必须是元素定位器）', 'target.target');
      return null;
    }
    return { expr: `${compiled.expr}.contentFrame()`, kind: 'frameLocator', indexed: false };
  }
  const name = typeof target['name'] === 'string' && target['name'] !== '' ? target['name'] : null;
  const url = typeof target['url'] === 'string' && target['url'] !== '' ? target['url'] : null;
  const index = typeof target['index'] === 'number' ? target['index'] : null;
  if (name !== null) {
    const expr = compileValueExpression(name, ctx, 'target.name');
    const selectorExpr = expr.dynamic
      ? concatStringExpr('iframe[name="', expr.expr, '"]')
      : jsonLiteral(`iframe[name="${escapeCssAttrValue(name)}"]`);
    return { expr: `${base.expr}.frameLocator(${selectorExpr})`, kind: 'frameLocator', indexed: false };
  }
  if (url !== null) {
    const expr = compileValueExpression(url, ctx, 'target.url');
    const selectorExpr = expr.dynamic
      ? concatStringExpr('iframe[src*="', expr.expr, '"]')
      : jsonLiteral(`iframe[src*="${escapeCssAttrValue(url)}"]`);
    return { expr: `${base.expr}.frameLocator(${selectorExpr})`, kind: 'frameLocator', indexed: false };
  }
  if (index !== null) {
    if (!Number.isInteger(index) || index < 0 || index > 64) {
      pushIssue(ctx, 'INVALID_STEP', 'target.index 必须是 0..64 的整数', 'target.index');
      return null;
    }
    return { expr: `${base.expr}.locator("iframe").nth(${index}).contentFrame()`, kind: 'frameLocator', indexed: false };
  }
  // 未给任何限定：官方 frameLocator('iframe') 取第一个 iframe
  return { expr: `${base.expr}.frameLocator("iframe")`, kind: 'frameLocator', indexed: false };
}

/**
 * 把目标编译为官方表达式。
 *
 * @param target   contracts 的 Target（运行时按 unknown 校验，坏数据不会导致崩溃）
 * @param ctx      编译上下文（issues/warnings/列集合）
 * @param receiver 目标挂载的接收者：页面 / 元素 / iframe
 * @param baseExpr receiver 不是 page 时的基准表达式（默认 "page"）
 */
export function compileTarget(
  target: unknown,
  ctx: ExpressionCompileContext,
  receiver: LocatorReceiver = 'page',
  baseExpr?: string,
): CompiledTarget | null {
  if (!isRecord(target)) {
    pushIssue(ctx, 'INVALID_STEP', '缺少 target（目标元素）', 'target');
    return null;
  }
  const by = target['by'];
  if (typeof by !== 'string' || !TARGET_BY_SET.has(by)) {
    pushIssue(ctx, 'INVALID_STEP', `target.by 必须是 ${TARGET_BY.join('|')} 之一`, 'target.by');
    return null;
  }
  if (by === 'page') {
    if (receiver !== 'page') {
      pushIssue(ctx, 'INVALID_STEP', "by:'page' 只能作为页面级动作的目标", 'target.by');
      return null;
    }
    return { expr: 'page', kind: 'page', indexed: false };
  }
  if (by === 'frame') return compileFrame(target, ctx, receiver, baseExpr);
  if (by === 'pipeline') return compilePipeline(target, ctx, receiver, baseExpr);
  return compileLeaf(target, by, ctx, baseOf(receiver, baseExpr));
}

/** 相对叶子：and/or/child/filter.has/frame 的右侧定位器（挂在给定基准上）。 */
export function compileLeafRelative(
  target: unknown,
  ctx: ExpressionCompileContext,
  base: CompiledTarget,
): CompiledTarget | null {
  return compileTarget(target, ctx, base.kind === 'page' ? 'page' : base.kind, base.kind === 'page' ? undefined : base.expr);
}

function compilePipeline(
  target: Record<string, unknown>,
  ctx: ExpressionCompileContext,
  receiver: LocatorReceiver,
  baseExpr: string | undefined,
): CompiledTarget | null {
  const root = target['root'];
  if (root === undefined || root === null) {
    pushIssue(ctx, 'INVALID_STEP', 'pipeline 缺少 root（基准定位器）', 'target.root');
    return null;
  }
  // 逻辑组合（and/or/filter.has）的右侧官方语义是「同一根上下文的定位器」，
  // 因此额外记住一个 rootBase，而不是永远挂在链尾。
  const rootBase = baseOf(receiver, baseExpr);
  let current = compileTarget(root, ctx, receiver, baseExpr);
  if (current === null) return null;
  if (current.kind === 'page') {
    pushIssue(ctx, 'INVALID_STEP', "pipeline 的 root 必须是元素定位器（不能是 by:'page'）", 'target.root');
    return null;
  }
  const ops = Array.isArray(target['ops']) ? target['ops'] : [];
  if (ops.length === 0) {
    pushIssue(ctx, 'INVALID_STEP', 'pipeline 至少要有 1 个算子', 'target.ops');
    return null;
  }
  if (ops.length > PIPELINE_MAX_OPS) {
    pushIssue(ctx, 'INVALID_STEP', `pipeline 有 ${ops.length} 个算子，超过上限 ${PIPELINE_MAX_OPS}`, 'target.ops');
    return null;
  }
  let indexed = false;
  for (const [opIndex, rawOp] of ops.entries()) {
    if (current === null) return null;
    const path = `target.ops[${opIndex}]`;
    if (!isRecord(rawOp)) {
      pushIssue(ctx, 'INVALID_STEP', 'pipeline 算子必须是对象', path);
      return null;
    }
    const op = rawOp['op'];
    switch (op) {
      case 'nth': {
        const index = rawOp['index'];
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 9999) {
          pushIssue(ctx, 'INVALID_STEP', 'nth.index 必须是 0..9999 的整数', `${path}.index`);
          return null;
        }
        current = { ...current, expr: `${current.expr}.nth(${index})`, indexed: true };
        indexed = true;
        break;
      }
      case 'first':
        current = { ...current, expr: `${current.expr}.first()`, indexed: true };
        indexed = true;
        break;
      case 'last':
        current = { ...current, expr: `${current.expr}.last()`, indexed: true };
        indexed = true;
        break;
      case 'filter': {
        const parts: string[] = [];
        const hasText = rawOp['hasText'];
        if (typeof hasText === 'string' && hasText !== '') {
          parts.push(`hasText: ${compileValueExpression(hasText, ctx, `${path}.hasText`).expr}`);
        }
        const hasNotText = rawOp['hasNotText'];
        if (typeof hasNotText === 'string' && hasNotText !== '') {
          parts.push(`hasNotText: ${compileValueExpression(hasNotText, ctx, `${path}.hasNotText`).expr}`);
        }
        if (rawOp['visible'] === true) parts.push('visible: true');
        for (const key of ['has', 'hasNot'] as const) {
          const nested = rawOp[key];
          if (nested === undefined) continue;
          const compiled = compileLeafRelative(nested, ctx, rootBase);
          if (compiled === null) return null;
          if (compiled.kind !== 'locator') {
            pushIssue(ctx, 'INVALID_STEP', `filter.${key} 必须是元素定位器`, `${path}.${key}`);
            return null;
          }
          parts.push(`${key}: ${compiled.expr}`);
        }
        current = { ...current, expr: `${current.expr}.filter({ ${parts.join(', ')} })` };
        break;
      }
      case 'and':
      case 'or': {
        if (current.kind !== 'locator') {
          pushIssue(ctx, 'INVALID_STEP', `${op} 只能用于 locator（FrameLocator 不支持）`, path);
          return null;
        }
        const other = compileLeafRelative(rawOp['target'], ctx, rootBase);
        if (other === null) return null;
        if (other.kind !== 'locator') {
          pushIssue(ctx, 'INVALID_STEP', `${op}.target 必须是元素定位器`, `${path}.target`);
          return null;
        }
        current = { ...current, expr: `${current.expr}.${op}(${other.expr})` };
        break;
      }
      case 'child': {
        // child 的右侧相对「当前元素」：base=current 时叶子已发射成 current.locator(...) / current.getBy...
        const other = compileLeafRelative(rawOp['target'], ctx, current);
        if (other === null) return null;
        if (other.kind !== 'locator') {
          pushIssue(ctx, 'INVALID_STEP', 'child.target 必须是元素定位器', `${path}.target`);
          return null;
        }
        current = other;
        break;
      }
      case 'frame': {
        // frame 的右侧是 iframe 元素本身（相对当前元素），再进入 contentFrame()
        const other = compileLeafRelative(rawOp['target'], ctx, current);
        if (other === null) return null;
        if (other.kind !== 'locator') {
          pushIssue(ctx, 'INVALID_STEP', 'frame.target 必须是元素定位器', `${path}.target`);
          return null;
        }
        current = { expr: `${other.expr}.contentFrame()`, kind: 'frameLocator', indexed: false };
        indexed = false;
        break;
      }
      default: {
        pushIssue(ctx, 'INVALID_STEP', `未知的 pipeline 算子：${String(op)}`, path);
        return null;
      }
    }
  }
  if (current === null) return null;
  return { ...current, indexed };
}

/** 便捷包装：只要表达式文本。 */
export function compileTargetExpression(
  target: unknown,
  ctx: ExpressionCompileContext,
  receiver: LocatorReceiver = 'page',
): string | null {
  return compileTarget(target, ctx, receiver)?.expr ?? null;
}

/** 给已编译的定位器补上 strictMode 的显式索引（未显式索引时）。 */
export function applyStrictMode(
  compiled: CompiledTarget,
  strictMode: 'strict' | 'first' | 'last' | undefined,
): CompiledTarget {
  if (compiled.kind !== 'locator' || compiled.indexed) return compiled;
  if (strictMode === 'first') return { ...compiled, expr: `${compiled.expr}.first()`, indexed: true };
  if (strictMode === 'last') return { ...compiled, expr: `${compiled.expr}.last()`, indexed: true };
  return compiled;
}
