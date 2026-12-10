/**
 * 动作发射器表（v2）：每个步骤动作 → **官方 Playwright API 调用文本**。
 *
 * 设计要点：
 * - `ACTION_EMITTERS` 的类型是 `Record<StepAction, Emitter>`：contracts 里新增/删除动作时这里是编译错误，
 *   不会出现「契约有、编译器没有」的静默缺口；
 * - 发射器只返回**行数组**（不含 test.step 包裹与缩进），由 specCompiler 统一包进 test.step(...)；
 * - v1 的 18 个动作发射文本**逐字节不变**（见 __tests__/golden 快照），v2 增量只追加；
 * - 静态字符串一律 JSON.stringify；{{列名}} 仍编译为 String(row["列名"])（compileValueExpression）。
 *
 * 官方 API 依据：https://playwright.dev/docs/api/class-locator / class-page / class-browsercontext /
 * class-download / class-dialog / class-apiRequestContext / class-genericassertions
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

import { CLOCK_MAX_MS, isIsoDateTime, type ActionMeta, type StepAction } from '@pw-auto/contracts';

import {
  compileMatcher,
  compileValueExpression,
  escapeRegExpSource,
  isRecord,
  jsonLiteral,
  pushIssue,
  type ExpressionCompileContext,
} from './expressions.ts';
import type { CompiledTarget } from './locator.ts';

/** 步骤额外需要的官方 fixtures（用于生成 test 回调的解构参数）。 */
export const STEP_FIXTURES: Partial<Record<StepAction, readonly ('context' | 'request')[]>> = {
  newPage: ['context'],
  switchPage: ['context'],
  closePage: ['context'],
  storageSave: ['context'],
  storageLoad: ['context'],
  cookiesClear: ['context'],
  setOffline: ['context'],
  apiRequest: ['request'],
};

export interface EmitInput {
  ctx: ExpressionCompileContext;
  step: Record<string, unknown>;
  meta: ActionMeta;
  /** 断言对象名：默认 expect；用例级 expect 配置时是 expectCase。 */
  assert: string;
  /** 主目标（已按 strictMode 处理；未提供时为 null）。 */
  target: CompiledTarget | null;
  /** 第二目标（dragTo 的拖拽终点）。 */
  targetTo: CompiledTarget | null;
  /** 有效 timeoutMs（仅 >0 时写入 options，与 v1 一致）。 */
  timeoutMs: number | undefined;
  /** 步骤序号（1 基；screenshot 的默认文件名依赖它）。 */
  stepIndex: number;
  /** 语义内部的截图去重标记。 */
  screenshotTag?: string;
}

export type Emitter = (input: EmitInput) => string[];

/**
 * 目标被**忽略**的动作：v1 的 screenshot 不看 target，永远整页截图
 * （沿用它才能与 git HEAD 输出逐字节一致；元素截图请用 elementScreenshot）。
 */
export const TARGET_IGNORED_ACTIONS: ReadonlySet<StepAction> = new Set<StepAction>(['screenshot']);

// ---------------------------------------------------------------------------
// 字段读取（校验 + 变量编译）
// ---------------------------------------------------------------------------

interface StringOptions {
  required?: boolean;
  allowEmpty?: boolean;
  maxLength?: number;
}

function fieldPath(ctx: ExpressionCompileContext, field: string): string {
  return ctx.pathPrefix + '.' + field;
}

function str(input: EmitInput, field: string, options: StringOptions = {}): string | null {
  const raw = input.step[field];
  const action = input.meta.action;
  if (raw === undefined || raw === null) {
    if (options.required === true) {
      pushIssue(input.ctx, 'INVALID_STEP', action + ' 缺少必填的 ' + field, field);
    }
    return null;
  }
  if (typeof raw !== 'string') {
    pushIssue(input.ctx, 'INVALID_STEP', action + ' 的 ' + field + ' 必须是字符串', field);
    return null;
  }
  if (raw === '' && options.allowEmpty !== true) {
    if (options.required === true) {
      pushIssue(input.ctx, 'INVALID_STEP', action + ' 缺少必填的 ' + field, field);
    }
    return null;
  }
  const maxLength = options.maxLength;
  if (maxLength !== undefined && raw.length > maxLength) {
    pushIssue(input.ctx, 'INVALID_STEP', field + ' 长度超过 ' + maxLength, field);
    return null;
  }
  return compileValueExpression(raw, input.ctx, field).expr;
}

function rawString(input: EmitInput, field: string): string | null {
  const raw = input.step[field];
  return typeof raw === 'string' && raw !== '' ? raw : null;
}

interface NumberOptions {
  min?: number;
  max?: number;
  required?: boolean;
}

function num(input: EmitInput, field: string, options: NumberOptions = {}): number | null {
  const raw = input.step[field];
  if (raw === undefined || raw === null) {
    if (options.required === true) {
      pushIssue(input.ctx, 'INVALID_STEP', input.meta.action + ' 缺少必填的 ' + field, field);
    }
    return null;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    pushIssue(input.ctx, 'INVALID_STEP', field + ' 必须是整数', field);
    return null;
  }
  if (options.min !== undefined && raw < options.min) {
    pushIssue(input.ctx, 'INVALID_STEP', field + ' 不能小于 ' + options.min, field);
    return null;
  }
  if (options.max !== undefined && raw > options.max) {
    pushIssue(input.ctx, 'INVALID_STEP', field + ' 不能大于 ' + options.max, field);
    return null;
  }
  return raw;
}

function boolOf(input: EmitInput, field: string): boolean | undefined {
  const raw = input.step[field];
  return typeof raw === 'boolean' ? raw : undefined;
}

/**
 * ISO 时间字段（plan §4.10 时钟族）：先按契约口径静态校验（带偏移的 ISO-8601），再交给变量编译。
 * 含 {{列}} 变量的值延到运行时校验（与 url 的 absoluteUrl 同口径）；非法值一律 INVALID_STEP，不做静默兜底。
 */
function isoTimeOf(input: EmitInput, field: string, required = false): string | null {
  const raw = rawString(input, field);
  if (raw !== null && !raw.includes('{{') && !isIsoDateTime(raw)) {
    pushIssue(
      input.ctx,
      'INVALID_STEP',
      input.meta.action + ' 的 ' + field + ' 不是合法 ISO-8601 时间（必须带 Z 或 ±HH:MM 偏移）',
      field,
    );
    return null;
  }
  return str(input, field, { required, maxLength: 64 });
}

function hasTarget(input: EmitInput): boolean {
  const target = input.step['target'];
  return target !== undefined && target !== null;
}

// ---------------------------------------------------------------------------
// 调用参数拼装
// ---------------------------------------------------------------------------

function timeoutEntries(input: EmitInput): string[] {
  return input.timeoutMs !== undefined && input.timeoutMs > 0 ? ['timeout: ' + String(input.timeoutMs)] : [];
}

/** 调用参数的**括号内**文本：'' / 'a: 1, b: 2'（调用点自己写 '(' … ')'） */
function callArgs(entries: string[]): string {
  return entries.length === 0 ? '' : '{ ' + entries.join(', ') + ' }';
}

/** 一个位置参数 + 可选 options 的括号内文本：x / x, { a: 1 } */
function positionalArgs(positional: string, entries: string[]): string {
  return entries.length === 0 ? positional : positional + ', { ' + entries.join(', ') + ' }';
}

function timeoutSuffix(entries: string[]): string {
  return entries.length === 0 ? '' : ', { ' + entries.join(', ') + ' }';
}

/** 断言选项：() / ({ timeout }) */
function assertionArgs(input: EmitInput): string {
  return callArgs(timeoutEntries(input));
}

/** 断言对象：expect / expect.soft / expectCase / expectCase.soft */
function assertOf(input: EmitInput, soft: boolean): string {
  return soft ? input.assert + '.soft' : input.assert;
}

/**
 * 产物路径表达式：静态绝对路径原样使用，其余落到官方 testInfo.outputPath(...)，
 * 保证产物一定落在 outputDir（workspace）内，不会被用户路径写到任意位置。
 */
function pathExpr(input: EmitInput, field: string, fallback: string): string {
  const compiled = str(input, field);
  const raw = rawString(input, field);
  if (compiled !== null && raw !== null) {
    if (!raw.includes('{{') && path.isAbsolute(raw)) return compiled;
    return 'test.info().outputPath(' + compiled + ')';
  }
  return 'test.info().outputPath(' + jsonLiteral(fallback) + ')';
}

function locatorOf(input: EmitInput): CompiledTarget | null {
  if (input.target === null) return null;
  if (input.target.kind !== 'locator') {
    pushIssue(input.ctx, 'INVALID_STEP', input.meta.action + ' 的 target 必须是元素定位器', 'target');
    return null;
  }
  return input.target;
}

/** 官方 headers 对象字面量（键排序保证确定性） */
function headersLiteral(input: EmitInput): string | null {
  const raw = input.step['headers'];
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) {
    pushIssue(input.ctx, 'INVALID_STEP', 'headers 必须是对象', 'headers');
    return null;
  }
  const parts = Object.keys(raw)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => {
      const value = raw[key];
      const expr =
        typeof value === 'string'
          ? compileValueExpression(value, input.ctx, 'headers.' + key).expr
          : jsonLiteral(String(value));
      return jsonLiteral(key) + ': ' + expr;
    });
  return '{ ' + parts.join(', ') + ' }';
}

function assertionTarget(input: EmitInput): string | null {
  if (input.target === null) return null;
  if (input.target.kind === 'locator') return input.target.expr;
  if (input.target.kind === 'page') return 'page';
  pushIssue(input.ctx, 'INVALID_STEP', input.meta.action + ' 的 target 不能是 frameLocator（需要元素定位器或 page）', 'target');
  return null;
}

/** 通用断言（22 条断言动作共用发射骨架） */
function emitAssertion(
  input: EmitInput,
  method: string,
  args: string,
  negate = false,
): string[] {
  const target = assertionTarget(input);
  if (target === null) return [];
  const soft = boolOf(input, 'soft') === true;
  return ['await ' + assertOf(input, soft) + '(' + target + ')' + (negate ? '.not' : '') + '.' + method + '(' + args + ');'];
}

// ---------------------------------------------------------------------------
// 发射器
// ---------------------------------------------------------------------------

/**
 * elementScreenshot（contracts 已收录，group=取证，target 必填元素定位器）：
 * 官方 locator.screenshot(...)；无 target / target 不是元素定位器 → INVALID_STEP
 * （不做「降级成整页」的静默兜底）。
 */
export const elementScreenshotEmitter: Emitter = (input) => {
  if (input.target === null) {
    pushIssue(input.ctx, 'INVALID_STEP', 'elementScreenshot 缺少 target（元素定位器）', 'target');
    return [];
  }
  if (input.target.kind !== 'locator') {
    pushIssue(input.ctx, 'INVALID_STEP', 'elementScreenshot 的 target 必须是元素定位器', 'target');
    return [];
  }
  const rawStepId = input.ctx.stepId ?? 'step-' + input.stepIndex;
  const safeStep = rawStepId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40) || 'step-' + input.stepIndex;
  const baseName = 'element-screenshot-' + input.stepIndex + '-' + safeStep;
  const fileName = input.screenshotTag === undefined ? baseName + '.png' : baseName + '-' + input.screenshotTag + '.png';
  const entries = ['path: test.info().outputPath(' + jsonLiteral(fileName) + ')'];
  if (boolOf(input, 'fullPage') === true) {
    input.ctx.warnings.push({
      code: 'ELEMENT_SCREENSHOT_FULLPAGE_IGNORED',
      message: 'elementScreenshot 不支持 fullPage（官方 locator.screenshot 无该选项），已忽略',
      ...(input.ctx.stepId === undefined ? {} : { stepId: input.ctx.stepId }),
    });
  }
  entries.push(...timeoutEntries(input));
  return ['await ' + input.target.expr + '.screenshot(' + callArgs(entries) + ');'];
};

/**
 * page.clock 动作族（plan §4.10；contracts 的 clockInstall/clockFastForward/clockRunFor/clockPauseAt/clockResume）：
 * 严格映射官方 page.clock.install({ time }) / setFixedTime(time) / fastForward(ms) / runFor(ms) / pauseAt(time) / resume()。
 * 参数只收 ISO 时间或毫秒 —— 官方时钟 API 里收回调 / 任意脚本的部分不在结构化面里开放。
 */
export const clockInstallEmitter: Emitter = (input) => {
  const fixed = boolOf(input, 'fixed') === true;
  const isoTime = isoTimeOf(input, 'isoTime', fixed);
  if (fixed) {
    if (isoTime === null) {
      pushIssue(input.ctx, 'INVALID_STEP', 'clockInstall 的 fixed=true 时必须给 isoTime', 'isoTime');
      return [];
    }
    // 官方 setFixedTime：时间冻结在指定瞬间（等价 install + 永不推进）
    return ['await page.clock.setFixedTime(' + isoTime + ');'];
  }
  if (isoTime === null) return ['await page.clock.install();'];
  return ['await page.clock.install({ time: ' + isoTime + ' });'];
};

export const clockFastForwardEmitter: Emitter = (input) => {
  const ms = num(input, 'ms', { min: 0, max: CLOCK_MAX_MS, required: true });
  if (ms === null) return [];
  return ['await page.clock.fastForward(' + String(ms) + ');'];
};

export const clockRunForEmitter: Emitter = (input) => {
  const ms = num(input, 'ms', { min: 0, max: CLOCK_MAX_MS, required: true });
  if (ms === null) return [];
  return ['await page.clock.runFor(' + String(ms) + ');'];
};

export const clockPauseAtEmitter: Emitter = (input) => {
  const isoTime = isoTimeOf(input, 'isoTime', true);
  if (isoTime === null) return [];
  return ['await page.clock.pauseAt(' + isoTime + ');'];
};

export const clockResumeEmitter: Emitter = () => ['await page.clock.resume();'];

// ---------------------------------------------------------------------------
// 坐标与触屏（plan §5 N4 / 附录 B 第 1–4 条）
// ---------------------------------------------------------------------------

/** 坐标（x, y）读取：必填、整数、0..10000；任一非法返回 null（错误已由 num 记入 issues） */
function mousePoint(input: EmitInput): string | null {
  const x = num(input, 'x', { required: true, min: 0, max: 10000 });
  const y = num(input, 'y', { required: true, min: 0, max: 10000 });
  if (x === null || y === null) return null;
  return String(x) + ', ' + String(y);
}

/** 鼠标按键选项：'' / '{ button: "left" }'（官方 down/up 的 options 只有 button） */
function mouseButtonArgs(input: EmitInput): string {
  const button = rawString(input, 'button');
  return button === null ? '' : '{ button: ' + jsonLiteral(button) + ' }';
}

/**
 * 触屏动作的运行时前提（plan §5 N4）：官方 Touchscreen.tap 与 Locator.tap **都要求**
 * context 以 hasTouch: true 创建，否则运行期直接抛 "hasTouch must be enabled"。
 * 编译期拿不到用例 config（EmitInput 只带步骤），所以固定发一条告警把依赖说清楚：
 * 不阻断编译，用例已开 hasTouch 时它只是提醒。
 */
function touchRequiresHasTouch(input: EmitInput): void {
  input.ctx.warnings.push({
    code: 'TOUCH_REQUIRES_HASTOUCH',
    message:
      input.meta.action +
      ' 依赖 context hasTouch: true（官方 Touchscreen.tap / Locator.tap 在未开启触摸能力的上下文会抛错）；请在用例 config.use.hasTouch 或项目 use 里开启',
    ...(input.ctx.stepId === undefined ? {} : { stepId: input.ctx.stepId }),
  });
}

export const ACTION_EMITTERS: Record<StepAction, Emitter> = {
  // ------------------------------------------------------------------ 导航
  goto: (input) => {
    const url = str(input, 'url', { required: true, maxLength: 4096 });
    if (url === null) return [];
    return ['await page.goto(' + url + timeoutSuffix(timeoutEntries(input)) + ');'];
  },
  goBack: (input) => ['await page.goBack(' + callArgs(timeoutEntries(input)) + ');'],
  goForward: (input) => ['await page.goForward(' + callArgs(timeoutEntries(input)) + ');'],
  reload: (input) => ['await page.reload(' + callArgs(timeoutEntries(input)) + ');'],

  // ------------------------------------------------------------------ 交互
  click: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    const entries: string[] = [];
    const button = rawString(input, 'button');
    if (button !== null) entries.push('button: ' + jsonLiteral(button));
    const clickCount = num(input, 'clickCount', { min: 1, max: 3 });
    if (clickCount !== null) entries.push('clickCount: ' + clickCount);
    return ['await ' + loc.expr + '.click(' + callArgs([...entries, ...timeoutEntries(input)]) + ');'];
  },
  dblclick: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    const entries: string[] = [];
    const button = rawString(input, 'button');
    if (button !== null) entries.push('button: ' + jsonLiteral(button));
    return ['await ' + loc.expr + '.dblclick(' + callArgs([...entries, ...timeoutEntries(input)]) + ');'];
  },
  rightclick: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.click(' + callArgs(['button: "right"', ...timeoutEntries(input)]) + ');'];
  },
  fill: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    const value = str(input, 'value', { required: true, maxLength: 8192 });
    if (value === null) return [];
    return ['await ' + loc.expr + '.fill(' + value + timeoutSuffix(timeoutEntries(input)) + ');'];
  },
  type: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    const value = str(input, 'value', { required: true, maxLength: 8192 });
    if (value === null) return [];
    const entries: string[] = [];
    const delayMs = num(input, 'delayMs', { min: 0, max: 5000 });
    if (delayMs !== null) entries.push('delay: ' + delayMs);
    entries.push(...timeoutEntries(input));
    return ['await ' + loc.expr + '.pressSequentially(' + positionalArgs(value, entries) + ');'];
  },
  clear: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.clear(' + callArgs(timeoutEntries(input)) + ');'];
  },
  select: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    const value = str(input, 'value', { required: true, maxLength: 8192 });
    if (value === null) return [];
    const rawValue = rawString(input, 'value') ?? '';
    // 官方 selectOption 支持多选（字符串数组）；v1 单值保持同一字符串字面量（逐字节一致）
    let selection = value;
    if (rawValue.includes(',') && !rawValue.includes('{{')) {
      const parts = rawValue
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== '');
      if (parts.length > 1) selection = '[' + parts.map((part) => jsonLiteral(part)).join(', ') + ']';
    }
    return ['await ' + loc.expr + '.selectOption(' + selection + timeoutSuffix(timeoutEntries(input)) + ');'];
  },
  check: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.check(' + callArgs(timeoutEntries(input)) + ');'];
  },
  uncheck: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.uncheck(' + callArgs(timeoutEntries(input)) + ');'];
  },
  hover: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.hover(' + callArgs(timeoutEntries(input)) + ');'];
  },
  focus: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.focus();'];
  },
  blur: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.blur(' + callArgs(timeoutEntries(input)) + ');'];
  },
  dragTo: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    if (input.targetTo === null || input.targetTo.kind !== 'locator') {
      pushIssue(input.ctx, 'INVALID_STEP', 'dragTo 缺少合法的 targetTo（拖拽终点定位器）', 'targetTo');
      return [];
    }
    const entries: string[] = [];
    const x = num(input, 'x', { min: -10000, max: 10000 });
    const y = num(input, 'y', { min: -10000, max: 10000 });
    if (x !== null && y !== null) entries.push('targetPosition: { x: ' + x + ', y: ' + y + ' }');
    entries.push(...timeoutEntries(input));
    return ['await ' + loc.expr + '.dragTo(' + positionalArgs(input.targetTo.expr, entries) + ');'];
  },
  setInputFiles: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    const raw = input.step['files'];
    if (!Array.isArray(raw) || raw.length === 0) {
      pushIssue(input.ctx, 'INVALID_STEP', 'setInputFiles 缺少必填的 files（1..10 个路径）', 'files');
      return [];
    }
    const expressions: string[] = [];
    for (const [index, entry] of raw.entries()) {
      if (typeof entry !== 'string' || entry === '') {
        pushIssue(input.ctx, 'INVALID_STEP', 'files 里的每一项都必须是非空路径字符串', 'files[' + index + ']');
        return [];
      }
      // 编译期文件存在性校验：只对**静态绝对路径**生效（相对路径的基准在运行期 workspace）
      if (!entry.includes('{{') && path.isAbsolute(entry) && !existsSync(entry)) {
        pushIssue(input.ctx, 'INVALID_STEP', 'files[' + index + '] 指向的文件不存在：' + entry, 'files[' + index + ']');
        return [];
      }
      expressions.push(compileValueExpression(entry, input.ctx, 'files[' + index + ']').expr);
    }
    const selection = expressions.length === 1 ? String(expressions[0]) : '[' + expressions.join(', ') + ']';
    return ['await ' + loc.expr + '.setInputFiles(' + selection + ');'];
  },
  dispatchEvent: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    const eventType = str(input, 'eventType', { required: true, maxLength: 64 });
    if (eventType === null) return [];
    const eventInit = rawString(input, 'eventInit');
    if (eventInit === null) return ['await ' + loc.expr + '.dispatchEvent(' + eventType + ');'];
    if (!eventInit.includes('{{')) {
      try {
        JSON.parse(eventInit);
      } catch {
        pushIssue(input.ctx, 'INVALID_STEP', 'eventInit 必须是合法 JSON 对象字符串', 'eventInit');
        return [];
      }
    }
    const initExpr = compileValueExpression(eventInit, input.ctx, 'eventInit').expr;
    return ['await ' + loc.expr + '.dispatchEvent(' + eventType + ', JSON.parse(' + initExpr + '));'];
  },
  scrollIntoViewIfNeeded: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    return ['await ' + loc.expr + '.scrollIntoViewIfNeeded(' + callArgs(timeoutEntries(input)) + ');'];
  },

  // -------------------------------------------------------------- 键盘鼠标
  press: (input) => {
    const key = str(input, 'key', { required: true, maxLength: 64 });
    if (key === null) return [];
    const entries: string[] = [];
    const delayMs = num(input, 'delayMs', { min: 0, max: 5000 });
    if (delayMs !== null) entries.push('delay: ' + delayMs);
    if (!hasTarget(input)) {
      entries.push(...timeoutEntries(input));
      return ['await page.keyboard.press(' + positionalArgs(key, entries) + ');'];
    }
    const loc = locatorOf(input);
    if (loc === null) return [];
    entries.push(...timeoutEntries(input));
    return ['await ' + loc.expr + '.press(' + positionalArgs(key, entries) + ');'];
  },
  keyboardDown: (input) => {
    const key = str(input, 'key', { required: true, maxLength: 64 });
    if (key === null) return [];
    return ['await page.keyboard.down(' + key + ');'];
  },
  keyboardUp: (input) => {
    const key = str(input, 'key', { required: true, maxLength: 64 });
    if (key === null) return [];
    return ['await page.keyboard.up(' + key + ');'];
  },
  mouseMove: (input) => {
    const x = num(input, 'x', { required: true, min: 0, max: 10000 });
    const y = num(input, 'y', { required: true, min: 0, max: 10000 });
    if (x === null || y === null) return [];
    return ['await page.mouse.move(' + x + ', ' + y + ');'];
  },
  mouseWheel: (input) => {
    const x = num(input, 'x', { required: true, min: -10000, max: 10000 });
    const y = num(input, 'y', { required: true, min: -10000, max: 10000 });
    if (x === null || y === null) return [];
    return ['await page.mouse.wheel(' + x + ', ' + y + ');'];
  },
  // ---------------------------------------------------- 坐标与触屏（plan §5 N4）
  // 官方 signature：page.mouse.click(x, y, options?) —— 坐标点击是 locator.click 覆盖不到的那条通道。
  mouseClick: (input) => {
    const point = mousePoint(input);
    if (point === null) return [];
    const entries: string[] = [];
    const button = rawString(input, 'button');
    if (button !== null) entries.push('button: ' + jsonLiteral(button));
    const clickCount = num(input, 'clickCount', { min: 1, max: 3 });
    if (clickCount !== null) entries.push('clickCount: ' + String(clickCount));
    // 契约字段叫 delayMs（与 type/press 的 delayMs 同口径），官方选项名是 delay
    const delayMs = num(input, 'delayMs', { min: 0, max: 5000 });
    if (delayMs !== null) entries.push('delay: ' + String(delayMs));
    return ['await page.mouse.click(' + positionalArgs(point, entries) + ');'];
  },
  // 官方 mouseDown/up 不收坐标：先 move 到 (x, y) 再按下/抬起，坐标语义才与声明一致。
  mouseDown: (input) => {
    const point = mousePoint(input);
    if (point === null) return [];
    return ['await page.mouse.move(' + point + ');', 'await page.mouse.down(' + mouseButtonArgs(input) + ');'];
  },
  mouseUp: (input) => {
    const point = mousePoint(input);
    if (point === null) return [];
    return ['await page.mouse.move(' + point + ');', 'await page.mouse.up(' + mouseButtonArgs(input) + ');'];
  },
  // 官方 signature：page.touchscreen.tap(x, y)（无 options；依赖 hasTouch，见 touchRequiresHasTouch）
  tap: (input) => {
    const point = mousePoint(input);
    if (point === null) return [];
    touchRequiresHasTouch(input);
    return ['await page.touchscreen.tap(' + point + ');'];
  },
  // 官方 signature：locator.tap(options?)（同样依赖 hasTouch）
  locatorTap: (input) => {
    const loc = locatorOf(input);
    if (loc === null) return [];
    touchRequiresHasTouch(input);
    return ['await ' + loc.expr + '.tap(' + callArgs(timeoutEntries(input)) + ');'];
  },
  // ----------------------------------------------- 副作用断言（plan §5 N3）
  // 语义：交互后在 withinMs 内必须出现匹配 pattern 的请求，否则**断言失败**。
  // 关键点（不是「包一层 waitForRequest」）：超时被 catch 住并转成一条可读断言失败，
  // 文案里带 pattern、withinMs 与实测观察到的最近请求（最多 5 条）——用户一眼看到
  //「交互没触发请求」还是「请求 URL 变了」，而不是一句含糊的 waitForRequest timeout。
  expectNetworkSideEffect: (input) => {
    const pattern = str(input, 'pattern', { required: true, maxLength: 4096 });
    const withinMs = num(input, 'withinMs', { required: true, min: 0, max: 120000 });
    if (pattern === null || withinMs === null) return [];
    const window = String(withinMs);
    const recent = "(sideEffectUrls.length === 0 ? '（无）' : sideEffectUrls.join('、'))";
    return [
      'const sideEffectUrls = [];',
      'const sideEffectRecord = (request) => { if (sideEffectUrls.length < 5) sideEffectUrls.push(request.url()); };',
      "page.on('request', sideEffectRecord);",
      'try {',
      '  await page.waitForRequest(' + pattern + ', { timeout: ' + window + ' });',
      '} catch (error) {',
      '  ' +
        input.assert +
        "(false, '未观察到副作用：交互后 " +
        window +
        "ms 内没有匹配 ' + String(" +
        pattern +
        ") + ' 的请求；最近观察到的请求：' + " +
        recent +
        " + '（官方 page.waitForRequest 超时）').toBe(true);",
      '} finally {',
      "  page.off('request', sideEffectRecord);",
      '}',
    ];
  },
  // 语义：用 expect.poll 轮询目标 ariaSnapshot（结构与文本的可观测面），要求 withinMs 内发生变化。
  // 超时同样转成可读断言失败：带目标定位表达式（编译期已确定）与当前快照片段，而不是只说超时。
  expectDomMutation: (input) => {
    const withinMs = num(input, 'withinMs', { required: true, min: 0, max: 120000 });
    if (withinMs === null) return [];
    const loc = locatorOf(input);
    if (loc === null) return [];
    const window = String(withinMs);
    const where = jsonLiteral(loc.expr);
    return [
      'const mutationBaseline = await ' + loc.expr + '.ariaSnapshot();',
      'let mutationLatest = mutationBaseline;',
      'try {',
      '  await ' +
        input.assert +
        '.poll(async () => { mutationLatest = await ' +
        loc.expr +
        '.ariaSnapshot(); return mutationLatest !== mutationBaseline; }, { timeout: ' +
        window +
        ", message: '未观察到 DOM 变化：' + " +
        where +
        " + ' 在 " +
        window +
        "ms 内 ariaSnapshot 未变化' }).toBe(true);",
      '} catch (error) {',
      '  ' +
        input.assert +
        "(false, '未观察到 DOM 变化：' + " +
        where +
        " + ' 在 " +
        window +
        "ms 内 ariaSnapshot 未变化；当前快照片段：' + String(mutationLatest).slice(0, 200)).toBe(true);",
      '}',
    ];
  },

  // ------------------------------------------------------------------ 等待
  waitFor: (input) => {
    const states = ['visible', 'hidden', 'attached', 'detached'];
    const rawState = input.step['state'];
    let state = 'visible';
    if (rawState !== undefined && rawState !== null) {
      if (typeof rawState !== 'string' || !states.includes(rawState)) {
        pushIssue(input.ctx, 'INVALID_STEP', 'state 必须是 ' + states.join('|') + ' 之一', 'state');
      } else {
        state = rawState;
      }
    }
    if (!hasTarget(input)) {
      // 合同允许 target 可选；无 target 时按官方页面级等待 page.waitForLoadState 实现。
      if (state === 'hidden' || state === 'detached') {
        pushIssue(
          input.ctx,
          'INVALID_STEP',
          'waitFor 无 target 仅支持页面加载等待（state=visible|attached）；hidden/detached 需要 target',
          'target',
        );
        return [];
      }
      const loadState = state === 'attached' ? 'domcontentloaded' : 'load';
      input.ctx.warnings.push({
        code: 'WAIT_FOR_LOAD_STATE',
        message:
          'waitFor 无 target：按官方 page.waitForLoadState(' +
          jsonLiteral(loadState) +
          ') 实现（state=' +
          state +
          ' 用于选择加载状态）',
        ...(input.ctx.stepId === undefined ? {} : { stepId: input.ctx.stepId }),
      });
      return ['await page.waitForLoadState(' + jsonLiteral(loadState) + timeoutSuffix(timeoutEntries(input)) + ');'];
    }
    const loc = locatorOf(input);
    if (loc === null) return [];
    return [
      'await ' +
        loc.expr +
        '.waitFor(' +
        callArgs(['state: ' + jsonLiteral(state), ...timeoutEntries(input)]) +
        ');',
    ];
  },
  waitForLoadState: (input) => {
    const loadState = rawString(input, 'loadState') ?? 'load';
    return ['await page.waitForLoadState(' + jsonLiteral(loadState) + timeoutSuffix(timeoutEntries(input)) + ');'];
  },
  waitForURL: (input) => {
    const url = str(input, 'url', { required: true, maxLength: 4096 });
    if (url === null) return [];
    return ['await page.waitForURL(' + url + timeoutSuffix(timeoutEntries(input)) + ');'];
  },
  waitForRequest: (input) => {
    const url = str(input, 'url', { required: true, maxLength: 4096 });
    if (url === null) return [];
    return ['await page.waitForRequest(' + url + timeoutSuffix(timeoutEntries(input)) + ');'];
  },
  waitForResponse: (input) => {
    const url = str(input, 'url', { required: true, maxLength: 4096 });
    if (url === null) return [];
    const lines = ['const waitResponse = await page.waitForResponse(' + url + timeoutSuffix(timeoutEntries(input)) + ');'];
    const expectedStatus = num(input, 'expectedStatus', { min: 100, max: 599 });
    if (expectedStatus !== null) {
      lines.push('await ' + input.assert + '(waitResponse.status()).toBe(' + expectedStatus + ');');
    }
    return lines;
  },
  waitForDownload: (input) => {
    const savePath = rawString(input, 'savePath');
    const targetPath = savePath === null ? 'download.suggestedFilename()' : pathExpr(input, 'savePath', 'download.bin');
    const waitSuffix = timeoutSuffix(timeoutEntries(input));
    const lines: string[] = [];
    if (hasTarget(input)) {
      const loc = locatorOf(input);
      if (loc === null) return [];
      lines.push('const downloadPromise = page.waitForEvent("download"' + waitSuffix + ');');
      lines.push('await ' + loc.expr + '.click();');
      lines.push('const download = await downloadPromise;');
    } else {
      lines.push('const download = await page.waitForEvent("download"' + waitSuffix + ');');
    }
    lines.push(
      savePath === null
        ? 'await download.saveAs(test.info().outputPath(download.suggestedFilename()));'
        : 'await download.saveAs(' + targetPath + ');',
    );
    return lines;
  },
  waitForTimeout: (input) => {
    const ms = num(input, 'timeoutMs', { required: true, min: 0, max: 120000 });
    if (ms === null) return [];
    return ['await page.waitForTimeout(' + ms + ');'];
  },

  // ------------------------------------------------------------------ 网络
  route: (input) => {
    const url = str(input, 'url', { required: true, maxLength: 2048 });
    if (url === null) return [];
    const action = rawString(input, 'routeAction') ?? '';
    const status = num(input, 'routeStatus', { min: 100, max: 599 });
    const body = rawString(input, 'routeBody');
    const contentType = rawString(input, 'routeContentType');
    const lines: string[] = ['await page.route(' + url + ', async (route) => {'];
    if (action === 'fulfill') {
      const parts: string[] = [];
      if (status !== null) parts.push('status: ' + status);
      if (body !== null) parts.push('body: ' + compileValueExpression(body, input.ctx, 'routeBody').expr);
      if (contentType !== null) parts.push('contentType: ' + jsonLiteral(contentType));
      lines.push('  await route.fulfill(' + callArgs(parts) + ');');
    } else if (action === 'abort') {
      lines.push('  await route.abort();');
    } else if (action === 'continue') {
      lines.push('  await route.continue();');
    } else if (action === 'fallback') {
      lines.push('  await route.fallback();');
    } else {
      pushIssue(input.ctx, 'INVALID_STEP', 'route 缺少合法的 routeAction（fulfill|abort|continue|fallback）', 'routeAction');
      return [];
    }
    lines.push('});');
    return lines;
  },
  unroute: (input) => {
    const url = str(input, 'url');
    return ['await page.unroute(' + (url === null ? '' : url) + ');'];
  },

  // ---------------------------------------------------------------- 对话框
  dialogHandle: (input) => {
    const action = rawString(input, 'dialogAction');
    const value = str(input, 'value');
    if (action !== 'accept' && action !== 'dismiss') {
      pushIssue(input.ctx, 'INVALID_STEP', 'dialogHandle 缺少合法的 dialogAction（accept|dismiss）', 'dialogAction');
      return [];
    }
    const call = action === 'accept' ? 'dialog.accept(' + (value === null ? '' : value) + ')' : 'dialog.dismiss()';
    return ['page.once("dialog", async (dialog) => {', '  await ' + call + ';', '});'];
  },

  // ------------------------------------------------------------------ 页面
  newPage: () => ['await context.newPage();'],
  switchPage: (input) => {
    const tabIndex = num(input, 'tabIndex', { required: true, min: 0, max: 20 });
    if (tabIndex === null) return [];
    return ['page = context.pages()[' + tabIndex + ']!;'];
  },
  closePage: () => ['await page.close();'],
  setViewport: (input) => {
    const width = num(input, 'width', { required: true, min: 100, max: 4096 });
    const height = num(input, 'height', { required: true, min: 100, max: 4096 });
    if (width === null || height === null) return [];
    return ['await page.setViewportSize({ width: ' + width + ', height: ' + height + ' });'];
  },

  // ------------------------------------------------------------------ 存储
  storageSave: (input) => {
    const target = pathExpr(input, 'path', 'storage-state.json');
    return ['await context.storageState({ path: ' + target + ' });'];
  },
  storageLoad: (input) => {
    const target = pathExpr(input, 'path', 'storage-state.json');
    return [
      'const authState = JSON.parse(await (await import("node:fs/promises")).readFile(' + target + ', "utf8"));',
      'await context.addCookies(authState.cookies);',
    ];
  },
  cookiesClear: () => ['await context.clearCookies();'],

  // ------------------------------------------------------------------ 仿真
  emulateMedia: (input) => {
    const entries: string[] = [];
    for (const field of ['media', 'colorScheme', 'reducedMotion', 'forcedColors']) {
      const value = rawString(input, field);
      if (value !== null) entries.push(field + ': ' + jsonLiteral(value));
    }
    if (entries.length === 0) {
      pushIssue(input.ctx, 'INVALID_STEP', 'emulateMedia 至少需要 media/colorScheme/reducedMotion/forcedColors 之一', 'media');
      return [];
    }
    return ['await page.emulateMedia(' + callArgs(entries) + ');'];
  },
  setOffline: (input) => {
    const offline = boolOf(input, 'offline');
    if (offline === undefined) {
      pushIssue(input.ctx, 'INVALID_STEP', 'setOffline 缺少必填的 offline（布尔）', 'offline');
      return [];
    }
    return ['await context.setOffline(' + (offline ? 'true' : 'false') + ');'];
  },

  // ------------------------------------------------------------- 时钟（plan §4.10）
  // page.clock 动作族：只发官方 install/setFixedTime/fastForward/runFor/pauseAt/resume，参数只收 ISO/毫秒
  clockInstall: clockInstallEmitter,
  clockFastForward: clockFastForwardEmitter,
  clockRunFor: clockRunForEmitter,
  clockPauseAt: clockPauseAtEmitter,
  clockResume: clockResumeEmitter,

  // ------------------------------------------------------------------ 取证
  screenshot: (input) => {
    const rawStepId = input.ctx.stepId ?? 'step-' + input.stepIndex;
    const safeStep = rawStepId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40) || 'step-' + input.stepIndex;
    const baseName = 'screenshot-' + input.stepIndex + '-' + safeStep;
    const fileName = input.screenshotTag === undefined ? baseName + '.png' : baseName + '-' + input.screenshotTag + '.png';
    const entries = ['path: test.info().outputPath(' + jsonLiteral(fileName) + ')'];
    if (boolOf(input, 'fullPage') === true) entries.push('fullPage: true');
    entries.push(...timeoutEntries(input));
    // v1 语义（零回归）：screenshot 无论是否带 target 都是 page.screenshot（整页）。
    // 元素截图是另一个动作 elementScreenshot（locator.screenshot），由 elementScreenshotEmitter 发射。
    return ['await page.screenshot(' + callArgs(entries) + ');'];
  },
  elementScreenshot: elementScreenshotEmitter,
  attach: (input) => {
    if (!hasRecord(input, 'attachName')) {
      pushIssue(input.ctx, 'INVALID_STEP', 'attach 缺少必填的 attachName', 'attachName');
      return [];
    }
    const name = str(input, 'attachName', { required: true, maxLength: 200 });
    if (name === null) return [];
    const pathField = str(input, 'path');
    const bodyField = str(input, 'value');
    const entries: string[] = [];
    if (pathField !== null) {
      entries.push('path: ' + pathExpr(input, 'path', 'attach.bin'));
    } else if (bodyField !== null) {
      entries.push('body: ' + bodyField);
    } else {
      pushIssue(input.ctx, 'INVALID_STEP', 'attach 需要 path 或 value 之一', 'path');
      return [];
    }
    const contentType = rawString(input, 'contentType');
    if (contentType !== null) entries.push('contentType: ' + jsonLiteral(contentType));
    return ['await test.info().attach(' + name + ', ' + callArgs(entries) + ');'];
  },
  ariaSnapshot: (input) => {
    const receiver = input.target !== null && input.target.kind === 'locator' ? input.target.expr : 'page';
    const name = rawString(input, 'name') ?? (input.ctx.stepId ?? 'aria') + '.aria.yml';
    return [
      'const ariaSnapshot = await ' + receiver + '.ariaSnapshot();',
      'await test.info().attach(' + jsonLiteral(name) + ', { body: ariaSnapshot, contentType: "application/yaml" });',
    ];
  },
  pdf: (input) => {
    const target = pathExpr(input, 'path', 'pdf-' + (input.ctx.stepId ?? input.stepIndex) + '.pdf');
    return ['await page.pdf({ path: ' + target + ' });'];
  },

  // ------------------------------------------------------------------- API
  apiRequest: (input) => {
    const method = rawString(input, 'method') ?? '';
    const url = str(input, 'url', { required: true, maxLength: 4096 });
    if (url === null) return [];
    if (method === '') {
      pushIssue(input.ctx, 'INVALID_STEP', 'apiRequest 缺少必填的 method', 'method');
      return [];
    }
    const options: string[] = ['method: ' + jsonLiteral(method)];
    const headers = headersLiteral(input);
    if (headers !== null) options.push('headers: ' + headers);
    const body = str(input, 'body', { maxLength: 65536 });
    // 官方 request.fetch：GET/HEAD 不接受 data
    if (body !== null && method !== 'GET' && method !== 'HEAD') options.push('data: ' + body);
    const expectedStatus = num(input, 'expectedStatus', { min: 100, max: 599 });
    const lines = ['const apiResponse = await request.fetch(' + url + ', { ' + options.join(', ') + ' });'];
    if (expectedStatus !== null) {
      lines.push('await ' + input.assert + '(apiResponse.status()).toBe(' + expectedStatus + ');');
    } else {
      lines.push('await ' + input.assert + '(apiResponse).toBeOK();');
    }
    return lines;
  },

  // ------------------------------------------------------------------ 断言 22
  expectVisible: (input) => emitAssertion(input, 'toBeVisible', assertionArgs(input)),
  expectHidden: (input) => emitAssertion(input, 'toBeHidden', assertionArgs(input)),
  expectAttached: (input) => emitAssertion(input, 'toBeAttached', assertionArgs(input)),
  expectDetached: (input) => emitAssertion(input, 'toBeDetached', assertionArgs(input)),
  expectEnabled: (input) => emitAssertion(input, 'toBeEnabled', assertionArgs(input)),
  expectDisabled: (input) => emitAssertion(input, 'toBeDisabled', assertionArgs(input)),
  expectEditable: (input) => emitAssertion(input, 'toBeEditable', assertionArgs(input)),
  expectFocused: (input) => emitAssertion(input, 'toBeFocused', assertionArgs(input)),
  expectInViewport: (input) => emitAssertion(input, 'toBeInViewport', assertionArgs(input)),
  expectChecked: (input) => emitAssertion(input, 'toBeChecked', assertionArgs(input)),
  expectUnchecked: (input) => emitAssertion(input, 'toBeChecked', assertionArgs(input), true),
  expectText: (input) => {
    const value = str(input, 'value', { required: true, maxLength: 8192 });
    if (value === null) return [];
    const matcher = compileMatcher(rawString(input, 'value') ?? '', 'text', boolOf(input, 'exact'), input.ctx, 'value');
    if (matcher === null) return [];
    return [
      'await ' +
        assertOf(input, boolOf(input, 'soft') === true) +
        '(' +
        (assertionTarget(input) ?? '') +
        ').' +
        matcher.method +
        '(' +
        matcher.expr +
        timeoutSuffix(timeoutEntries(input)) +
        ');',
    ];
  },
  expectValue: (input) => {
    const value = str(input, 'value', { required: true, maxLength: 8192 });
    if (value === null) return [];
    const matcher = compileMatcher(rawString(input, 'value') ?? '', 'value', boolOf(input, 'exact'), input.ctx, 'value');
    if (matcher === null) return [];
    return [
      'await ' +
        assertOf(input, boolOf(input, 'soft') === true) +
        '(' +
        (assertionTarget(input) ?? '') +
        ').' +
        matcher.method +
        '(' +
        matcher.expr +
        timeoutSuffix(timeoutEntries(input)) +
        ');',
    ];
  },
  expectURL: (input) => {
    const rawUrl = rawString(input, 'url') ?? rawString(input, 'value');
    if (rawUrl === null) {
      pushIssue(input.ctx, 'INVALID_STEP', 'expectURL 需要 url 或 value（glob）', 'url');
      return [];
    }
    const field = rawString(input, 'url') === null ? 'value' : 'url';
    const matcher = compileMatcher(rawUrl, 'url', boolOf(input, 'exact'), input.ctx, field);
    if (matcher === null) return [];
    return [
      'await ' +
        assertOf(input, boolOf(input, 'soft') === true) +
        '(page).' +
        matcher.method +
        '(' +
        matcher.expr +
        timeoutSuffix(timeoutEntries(input)) +
        ');',
    ];
  },
  expectTitle: (input) => {
    const value = str(input, 'value', { required: true, maxLength: 4096 });
    if (value === null) return [];
    const matcher = compileMatcher(rawString(input, 'value') ?? '', 'title', boolOf(input, 'exact'), input.ctx, 'value');
    if (matcher === null) return [];
    return [
      'await ' +
        assertOf(input, boolOf(input, 'soft') === true) +
        '(page).' +
        matcher.method +
        '(' +
        matcher.expr +
        timeoutSuffix(timeoutEntries(input)) +
        ');',
    ];
  },
  expectCount: (input) => {
    const count = num(input, 'count', { required: true, min: 0, max: 10000 });
    if (count === null) return [];
    return emitAssertion(input, 'toHaveCount', positionalArgs(String(count), timeoutEntries(input)));
  },
  expectAttribute: (input) => {
    const name = str(input, 'name', { required: true, maxLength: 128 });
    const value = str(input, 'value', { required: true, maxLength: 8192 });
    if (name === null || value === null) return [];
    return emitAssertion(input, 'toHaveAttribute', name + ', ' + value + timeoutSuffix(timeoutEntries(input)));
  },
  expectCSS: (input) => {
    const name = str(input, 'name', { required: true, maxLength: 128 });
    const value = str(input, 'value', { required: true, maxLength: 1024 });
    if (name === null || value === null) return [];
    return emitAssertion(input, 'toHaveCSS', name + ', ' + value + timeoutSuffix(timeoutEntries(input)));
  },
  expectClass: (input) => {
    const value = str(input, 'value', { required: true, maxLength: 4096 });
    if (value === null) return [];
    const raw = rawString(input, 'value') ?? '';
    // exact=false：官方 toHaveClass 支持 RegExp，等价于「包含该 class 片段」
    const expected =
      boolOf(input, 'exact') === false && !raw.includes('{{')
        ? 'new RegExp(' + jsonLiteral(escapeRegExpSource(raw)) + ')'
        : value;
    return emitAssertion(input, 'toHaveClass', expected + timeoutSuffix(timeoutEntries(input)));
  },
  expectScreenshot: (input) => {
    const name = str(input, 'name');
    const options: string[] = [];
    if (boolOf(input, 'fullPage') === true) options.push('fullPage: true');
    const callText = '(' + (name === null ? callArgs(options) : positionalArgs(name, options)) + ')';
    const target = assertionTarget(input);
    if (target === null) return [];
    return [
      'await ' + assertOf(input, boolOf(input, 'soft') === true) + '(' + target + ').toHaveScreenshot' + callText + ';',
    ];
  },
  expectAriaSnapshot: (input) => {
    const value = str(input, 'value', { required: true, maxLength: 32768 });
    if (value === null) return [];
    return emitAssertion(input, 'toMatchAriaSnapshot', positionalArgs(value, timeoutEntries(input)));
  },
  expectResponse: (input) => {
    const url = str(input, 'url', { maxLength: 4096 });
    const lines = [
      'const response = await page.waitForResponse(' +
        (url ?? '"**/*"') +
        timeoutSuffix(timeoutEntries(input)) +
        ');',
    ];
    const expectedStatus = num(input, 'expectedStatus', { min: 100, max: 599 });
    const soft = boolOf(input, 'soft') === true;
    if (expectedStatus !== null) {
      lines.push('await ' + assertOf(input, soft) + '(response.status()).toBe(' + expectedStatus + ');');
    } else {
      lines.push('await ' + assertOf(input, soft) + '(response).toBeOK();');
    }
    return lines;
  },

  // ------------------------------------------------------------------ 复用
  semantic: () => [],
};

function hasRecord(input: EmitInput, field: string): boolean {
  const raw = input.step[field];
  return typeof raw === 'string' && raw !== '';
}
