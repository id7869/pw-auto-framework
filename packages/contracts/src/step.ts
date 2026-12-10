/**
 * 步骤模型与步骤级校验（v2：**元数据驱动**）。
 *
 * 权威来源：docs/api-contract.md §2.2「步骤级约束」与附录 A.3；动作真相在 actions.ts。
 * 本文件只做**纯函数校验**，不触碰 Playwright、不执行任何代码；编译（生成 .spec.ts）由
 * packages/automation 负责，apps/api 只做入库前拦截。
 *
 * v2 变更（纯增量）：
 * - 校验不再写 18 个 case 的 switch，统一由 ACTION_META 的字段规则驱动（新增动作只改 actions.ts）；
 * - 新增 strictMode（strict/first/last）；
 * - collectStepVariables 改为递归深扫描整步 JSON（pipeline / files / headers 里的 {{列}} 都能收集到）；
 * - 新增 XPATH_SELECTOR 警告（与既有 CSS_SELECTOR 同级，只警告不阻断）。
 *
 * N4 增量（plan §5 N4）：坐标与触屏动作 mouseClick / mouseDown / mouseUp / tap / locatorTap
 * **不需要改本文件** —— 必填、范围（x/y 0..10000）、枚举（button）全部由 actions.ts 的
 * ACTION_META 元数据驱动，这里只消费元数据。新增动作的接受与拒绝行为由
 * __tests__/mouse-touch-actions.test.ts 逐条覆盖（缺 x/y、负数、外来字段、缺 target）。
 */

import { z } from 'zod';
import {
  ACTION_META,
  CLOCK_MAX_MS,
  GENERIC_FIELD_RULES,
  STEP_ACTIONS,
  STEP_FIELD_NAMES,
  stepActionSchema,
  STRICT_MODES,
  type ActionFieldRule,
  type ActionMeta,
  type StepAction,
} from './actions.ts';
import { isIsoDateTime, isoDateTimeParamSchema } from './common.ts';
import { describeTarget, targetSchema, validateTarget, type Target } from './target.ts';

export { STEP_ACTIONS, stepActionSchema };
export type { StepAction };

export const WAIT_FOR_STATES = ['visible', 'hidden', 'attached', 'detached'] as const;
export type WaitForState = (typeof WAIT_FOR_STATES)[number];

/** 官方 page.waitForLoadState 的取值 */
export const LOAD_STATES = ['load', 'domcontentloaded', 'networkidle'] as const;
export type LoadState = (typeof LOAD_STATES)[number];

/**
 * 业务语义参数名 / 引用 args 键的合法格式（v5 增量）。
 * 编译期内联时它们会成为 JS 对象键与参数名，因此必须是安全标识符（禁止空格/引号/连字符/中文）。
 */
export const SEMANTIC_ARG_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export const stepSchema = z
  .object({
    id: z.string().min(1).max(64),
    action: stepActionSchema,
    label: z.string().max(200).optional(),
    target: targetSchema.optional(),
    /** v2：第二个目标（dragTo 的拖拽终点） */
    targetTo: targetSchema.optional(),
    value: z.string().max(8192).optional(),
    url: z.string().max(4096).optional(),
    key: z.string().max(64).optional(),
    state: z.enum(WAIT_FOR_STATES).optional(),
    fullPage: z.boolean().optional(),
    width: z.number().int().min(100).max(4096).optional(),
    height: z.number().int().min(100).max(4096).optional(),
    timeoutMs: z.number().int().min(0).max(120000).optional(),
    exact: z.boolean().optional(),
    /** v5 增量（业务语义）：被引用的语义 id（1..160，与 resourceIdSchema 一致） */
    semanticId: z.string().min(1).max(160).optional(),
    /** v5 增量（业务语义）：实参映射（键 = 语义 params.name；值可含 {{列}} 变量） */
    args: z.record(z.string().min(1).max(64), z.string().max(8192)).optional(),
    // ---------------------------------------------------------------- v2 增量
    /** strict mode 处理：strict（默认，冲突即失败）/ first / last */
    strictMode: z.enum(STRICT_MODES).optional(),
    /** 软断言：失败只记录，不中断用例 */
    soft: z.boolean().optional(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
    delayMs: z.number().int().min(0).max(5000).optional(),
    /** 文件上传路径（1..10 个，支持 {{列}} 变量） */
    files: z.array(z.string().min(1).max(1024)).min(1).max(10).optional(),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).optional(),
    headers: z.record(z.string().min(1).max(128), z.string().max(4096)).optional(),
    body: z.string().max(65536).optional(),
    expectedStatus: z.number().int().min(100).max(599).optional(),
    count: z.number().int().min(0).max(10000).optional(),
    routeAction: z.enum(['fulfill', 'abort', 'continue', 'fallback']).optional(),
    routeStatus: z.number().int().min(100).max(599).optional(),
    routeBody: z.string().max(65536).optional(),
    routeContentType: z.string().max(128).optional(),
    eventType: z.string().min(1).max(64).optional(),
    eventInit: z.string().max(8192).optional(),
    loadState: z.enum(LOAD_STATES).optional(),
    colorScheme: z.enum(['light', 'dark', 'no-preference']).optional(),
    reducedMotion: z.enum(['reduce', 'no-preference']).optional(),
    forcedColors: z.enum(['active', 'none']).optional(),
    media: z.enum(['screen', 'print']).optional(),
    offline: z.boolean().optional(),
    dialogAction: z.enum(['accept', 'dismiss']).optional(),
    tabIndex: z.number().int().min(0).max(20).optional(),
    savePath: z.string().min(1).max(1024).optional(),
    path: z.string().min(1).max(1024).optional(),
    attachName: z.string().min(1).max(200).optional(),
    contentType: z.string().min(1).max(128).optional(),
    name: z.string().min(1).max(128).optional(),
    x: z.number().int().min(-10000).max(10000).optional(),
    y: z.number().int().min(-10000).max(10000).optional(),
    // ---------------------------------------------------------------- P1 增量（plan §4.10 时钟族）
    /** ISO-8601 时间（必须带 Z 或 ±HH:MM 偏移）；只收字符串 —— 函数 / Date 一律拒 */
    isoTime: isoDateTimeParamSchema.optional(),
    /** 毫秒数（0..CLOCK_MAX_MS）；只收数字 —— 函数 / "30:00" 这类字符串时长一律拒 */
    ms: z.number().int().min(0).max(CLOCK_MAX_MS).optional(),
    /** clockInstall：把时间冻结在 isoTime（等价官方 page.clock.setFixedTime） */
    fixed: z.boolean().optional(),
    // ---------------------------------------------------------------- P0-1 增量（plan §5 N3 副作用断言）
    /** expectNetworkSideEffect：URL 匹配模式（glob 或完整 URL，可含 {{列}} 变量） */
    pattern: z.string().min(1).max(4096).optional(),
    /** 副作用观察窗口毫秒（0..120000）：超时由发射器转成可读断言失败 */
    withinMs: z.number().int().min(0).max(120000).optional(),
  })
  .strict();

export type Step = z.infer<typeof stepSchema>;

/** 校验问题 code（v2 新增 XPATH_SELECTOR，与 CSS_SELECTOR 同级） */
export const STEP_ISSUE_CODES = ['INVALID_STEP', 'UNKNOWN_COLUMN', 'CSS_SELECTOR', 'XPATH_SELECTOR'] as const;
export type StepIssueCode = (typeof STEP_ISSUE_CODES)[number];

export interface StepIssue {
  code: StepIssueCode;
  message: string;
  path: string;
  stepId?: string;
}

const VARIABLE_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** 提取字符串中的 {{列名}} 变量（去重、保持出现顺序） */
export function extractVariables(text: string | undefined | null): string[] {
  if (!text) return [];
  const found: string[] = [];
  for (const match of text.matchAll(VARIABLE_PATTERN)) {
    const name = match[1];
    if (typeof name === 'string' && name.length > 0 && !found.includes(name)) found.push(name);
  }
  return found;
}

/**
 * 收集一个步骤引用的全部变量（v2：**递归深扫描整步 JSON**）。
 * 覆盖 value/url/key/label、target 内所有文本、pipeline 的 hasText、files 数组、headers 值、args 值——
 * 新增字段无需再改这里。
 */
export function collectStepVariables(step: Step): string[] {
  const variables: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const name of extractVariables(value)) if (!variables.includes(name)) variables.push(name);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value && typeof value === 'object') {
      for (const key of Object.keys(value)) visit((value as Record<string, unknown>)[key]);
    }
  };
  visit(step);
  return variables;
}

/** 步骤的可读标题（元数据驱动：动作中文名 + 目标 + 关键字段） */
export function describeStep(step: Step): string {
  const meta = ACTION_META[step.action];
  if (!meta) return `${step.action} ${step.target ? describeTarget(step.target) : ''}`.trim();
  const head = meta.target === 'none' ? meta.label : `${meta.label} ${describeTarget(step.target)}`.trim();
  const detail = describeStepDetail(step, meta);
  return detail ? `${head} ${detail}`.trim() : head;
}

function describeStepDetail(step: Step, meta: ActionMeta): string {
  const required = meta.fields.filter((rule) => rule.required === true);
  const parts: string[] = [];
  for (const rule of required) {
    const value = (step as Record<string, unknown>)[rule.name];
    if (value === undefined || value === null) continue;
    if (rule.name === 'targetTo') continue;
    const rendered = Array.isArray(value) ? value.join(',') : String(value);
    parts.push(required.length === 1 ? rendered : `${rule.name}=${rendered}`);
  }
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// 校验（元数据驱动）
// ---------------------------------------------------------------------------

function isVariableUrl(url: string): boolean {
  return url.includes('{{');
}

/** URL 协议校验：含变量时延到运行时（由引擎按行值校验） */
function checkUrlScheme(value: string, path: string, stepId: string, issues: StepIssue[], stepIndex: number, action: string): void {
  if (isVariableUrl(value)) return;
  let parsed: URL | null = null;
  try {
    parsed = new URL(value);
  } catch {
    parsed = null;
  }
  if (parsed === null) {
    issues.push({
      code: 'INVALID_STEP',
      message: `第 ${stepIndex + 1} 步（${action}）的 URL 不是合法绝对地址：${value}`,
      path,
      stepId,
    });
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    issues.push({
      code: 'INVALID_STEP',
      message: `第 ${stepIndex + 1} 步（${action}）的 URL 只允许 http/https（官方浏览器不支持 file:// 等协议）：${value}`,
      path,
      stepId,
    });
  }
}

interface FieldIssueContext {
  readonly step: Step;
  readonly rule: ActionFieldRule;
  readonly path: string;
  readonly stepId: string;
  readonly stepIndex: number;
  readonly action: string;
  readonly issues: StepIssue[];
}

function pushFieldIssue(context: FieldIssueContext, message: string): void {
  context.issues.push({ code: 'INVALID_STEP', message, path: context.path, stepId: context.stepId });
}

/** 单字段校验（必填 / 枚举 / 长度 / 数值范围 / 数组 / 键名模式 / URL 格式） */
function validateFieldRule(context: FieldIssueContext): void {
  const { step, rule } = context;
  const raw = (step as Record<string, unknown>)[rule.name];
  const label = `第 ${context.stepIndex + 1} 步（${context.action}）`;

  if (raw === undefined || raw === null) {
    if (rule.required === true) {
      pushFieldIssue(context, `${label}缺少 ${rule.name}${rule.note ? `（${rule.note}）` : ''}`);
    }
    return;
  }

  if (rule.enumValues !== undefined) {
    if (typeof raw !== 'string' || !rule.enumValues.includes(raw)) {
      pushFieldIssue(context, `${label}的 ${rule.name} 非法：${String(raw)}（只允许 ${rule.enumValues.join(' / ')}）`);
    }
    return;
  }
  if (typeof raw === 'number') {
    if (rule.min !== undefined && raw < rule.min) pushFieldIssue(context, `${label}的 ${rule.name} 不能小于 ${rule.min}：${raw}`);
    if (rule.max !== undefined && raw > rule.max) pushFieldIssue(context, `${label}的 ${rule.name} 不能大于 ${rule.max}：${raw}`);
    return;
  }
  if (typeof raw === 'boolean') return;
  if (typeof raw === 'string') {
    if (rule.maxLength !== undefined && raw.length > rule.maxLength) {
      pushFieldIssue(context, `${label}的 ${rule.name} 超过长度上限 ${rule.maxLength}：${raw.length}`);
      return;
    }
    if (rule.minLength !== undefined && raw.length < rule.minLength) {
      pushFieldIssue(context, `${label}的 ${rule.name} 长度不足 ${rule.minLength}`);
      return;
    }
    if (rule.format === 'absoluteUrl') {
      checkUrlScheme(raw, context.path, context.stepId, context.issues, context.stepIndex, context.action);
    }
    if (rule.format === 'isoDateTime' && !isIsoDateTime(raw)) {
      pushFieldIssue(context, `${label}的 ${rule.name} 不是合法 ISO-8601 时间（必须带 Z 或 ±HH:MM 偏移）：${raw}`);
    }
    return;
  }
  if (Array.isArray(raw)) {
    if (rule.minLength !== undefined && raw.length < rule.minLength) {
      pushFieldIssue(context, `${label}的 ${rule.name} 至少需要 ${rule.minLength} 项`);
    }
    if (rule.maxLength !== undefined && raw.length > rule.maxLength) {
      pushFieldIssue(context, `${label}的 ${rule.name} 最多允许 ${rule.maxLength} 项`);
    }
    return;
  }
  if (typeof raw === 'object' && rule.keyPattern !== undefined) {
    for (const key of Object.keys(raw as Record<string, unknown>)) {
      if (!rule.keyPattern.test(key)) {
        // 键级错误要精确到 `args.<key>`，便于前端定位到具体输入框
        context.issues.push({
          code: 'INVALID_STEP',
          message: `${label}的 ${rule.name} 键不合法：${key}（只允许字母/数字/下划线，且不能以数字开头）`,
          path: `${context.path}.${key}`,
          stepId: context.stepId,
        });
      }
    }
  }
}

/**
 * 结构字段：由 stepSchema 统一承载、任何动作都允许出现（不是「动作参数」）。
 * 注意 targetTo 不在此列 —— 它是 dragTo 的专属第二目标，靠动作白名单放行。
 */
const STRUCTURAL_STEP_FIELDS: ReadonlySet<string> = new Set(['id', 'action', 'target']);

/** 动作字段校验（动作专属字段优先于通用字段） */
function validateStepFields(step: Step, meta: ActionMeta, stepIndex: number, path: string, issues: StepIssue[]): void {
  const rules: ActionFieldRule[] = [];
  const seen = new Set<string>();
  for (const rule of [...meta.fields, ...GENERIC_FIELD_RULES]) {
    if (seen.has(rule.name)) continue;
    seen.add(rule.name);
    rules.push(rule);
  }
  for (const rule of rules) {
    validateFieldRule({ step, rule, path: `${path}.${rule.name}`, stepId: step.id, stepIndex, action: meta.action, issues });
  }
  for (const group of meta.requireAny ?? []) {
    const provided = group.some((name) => (step as Record<string, unknown>)[name] !== undefined);
    if (!provided) {
      issues.push({
        code: 'INVALID_STEP',
        message: `第 ${stepIndex + 1} 步（${meta.action}）缺少 ${group.join(' 或 ')}`,
        path: `${path}.${group[0]}`,
        stepId: step.id,
      });
    }
  }
  // 条件必填（元数据驱动）：如 clockInstall 的 fixed=true 时必须给 isoTime
  for (const conditional of meta.requireWhen ?? []) {
    const trigger = (step as Record<string, unknown>)[conditional.when];
    if (trigger !== conditional.equals) continue;
    for (const name of conditional.require) {
      if ((step as Record<string, unknown>)[name] !== undefined) continue;
      issues.push({
        code: 'INVALID_STEP',
        message: `第 ${stepIndex + 1} 步（${meta.action}）在 ${conditional.when}=${String(conditional.equals)} 时必须给 ${name}${conditional.note ? `（${conditional.note}）` : ''}`,
        path: `${path}.${name}`,
        stepId: step.id,
      });
    }
  }
  // CF3（t8 评审）：该动作**不接受**的已声明字段一律拒 —— 与 selection「传了不生效就拒」同纪律。
  // 只在 STEP_FIELD_NAMES 里遍历：stepSchema 是 .strict()，未声明的键在形状层就被挡掉；
  // 这里专治「键合法、但这个动作不用它」的静默忽略（如 clockResume.ms / click.value）。
  const allowedFields = new Set<string>([...STRUCTURAL_STEP_FIELDS, ...rules.map((rule) => rule.name)]);
  for (const name of STEP_FIELD_NAMES) {
    if (allowedFields.has(name)) continue;
    if ((step as Record<string, unknown>)[name] === undefined) continue;
    issues.push({
      code: 'INVALID_STEP',
      message: `第 ${stepIndex + 1} 步（${meta.action}）不接受 ${name}（该动作没有这个参数，传了不会生效）`,
      path: `${path}.${name}`,
      stepId: step.id,
    });
  }
}

/** 目标存在性 / 目标类别校验 */
function validateStepTarget(step: Step, meta: ActionMeta, stepIndex: number, path: string, issues: StepIssue[]): void {
  const target = step.target;
  if (meta.target === 'required' && target === undefined) {
    issues.push({
      code: 'INVALID_STEP',
      message: `第 ${stepIndex + 1} 步（${meta.action}）缺少 target（目标定位器）`,
      path: `${path}.target`,
      stepId: step.id,
    });
    return;
  }
  if (target === undefined) return;
  if (meta.targetKind === 'locator' && target.by === 'page') {
    issues.push({
      code: 'INVALID_STEP',
      message: `第 ${stepIndex + 1} 步（${meta.action}）的 target 必须是元素定位器，不接受 by:'page'`,
      path: `${path}.target`,
      stepId: step.id,
    });
    return;
  }
  if (meta.targetKind === 'page' && target.by === 'pipeline') {
    issues.push({
      code: 'INVALID_STEP',
      message: `第 ${stepIndex + 1} 步（${meta.action}）是页面级动作，target 必须是 by:'page'（或省略），不接受 pipeline`,
      path: `${path}.target`,
      stepId: step.id,
    });
  }
}

/** 目标结构校验（pipeline 的算子数量 / 嵌套 / frame 顺序） */
function validateStepTargetShape(step: Step, stepIndex: number, path: string, issues: StepIssue[]): void {
  const pairs: Array<[Target | undefined, string]> = [
    [step.target, `${path}.target`],
    [step.targetTo, `${path}.targetTo`],
  ];
  for (const [target, targetPath] of pairs) {
    for (const issue of validateTarget(target)) {
      issues.push({
        code: 'INVALID_STEP',
        message: `第 ${stepIndex + 1} 步（${step.action}）的 ${issue.message}`,
        path: targetPath,
        stepId: step.id,
      });
    }
  }
}

/** 选择器降级告警：css → CSS_SELECTOR，xpath → XPATH_SELECTOR（都只告警，不阻断保存） */
function emitSelectorWarnings(step: Step, stepIndex: number, path: string, issues: StepIssue[]): void {
  for (const leaf of collectSelectorLeaves(step)) {
    if (leaf.by === 'css') {
      issues.push({
        code: 'CSS_SELECTOR',
        message: `第 ${stepIndex + 1} 步使用 css 兜底定位（官方推荐 role/testId 等语义定位器）：${leaf.selector}`,
        path,
        stepId: step.id,
      });
    } else {
      issues.push({
        code: 'XPATH_SELECTOR',
        message: `第 ${stepIndex + 1} 步使用 xpath 定位（官方不推荐，优先 role/testId 等语义定位器）：${leaf.selector}`,
        path,
        stepId: step.id,
      });
    }
  }
}

/** 收集 target（含 pipeline 嵌套）里的 css/xpath 叶子 */
function collectSelectorLeaves(step: Step): Array<{ by: 'css' | 'xpath'; selector: string }> {
  const leaves: Array<{ by: 'css' | 'xpath'; selector: string }> = [];
  const visit = (target: Target | undefined): void => {
    if (!target) return;
    if (target.by === 'css' || target.by === 'xpath') {
      leaves.push({ by: target.by, selector: target.selector });
      return;
    }
    if (target.by === 'frame') {
      visit(target.target);
      return;
    }
    if (target.by !== 'pipeline') return;
    visit(target.root);
    for (const op of target.ops) {
      if (op.op === 'filter') {
        visit(op.has);
        visit(op.hasNot);
      } else if (op.op === 'and' || op.op === 'or' || op.op === 'child' || op.op === 'frame') {
        visit(op.target);
      }
    }
  };
  visit(step.target);
  visit(step.targetTo);
  return leaves;
}

/**
 * 步骤语义校验（api-contract §2.2）：返回全部问题（不短路），便于 UI 一次展示多条。
 * v2 起完全由 ACTION_META 驱动，新增动作不需要改这里。
 */
export function validateSteps(steps: readonly Step[]): StepIssue[] {
  const issues: StepIssue[] = [];
  const seenIds = new Set<string>();

  steps.forEach((step, index) => {
    const path = `steps[${index}]`;
    const before = issues.length;

    if (seenIds.has(step.id)) {
      issues.push({
        code: 'INVALID_STEP',
        message: `第 ${index + 1} 步的 id 与前面的步骤重复：${step.id}`,
        path: `${path}.id`,
        stepId: step.id,
      });
    }
    seenIds.add(step.id);

    const meta = ACTION_META[step.action];
    if (!meta) {
      issues.push({
        code: 'INVALID_STEP',
        message: `第 ${index + 1} 步的动作不在白名单：${String(step.action)}`,
        path: `${path}.action`,
        stepId: step.id,
      });
    } else {
      // 先校验 target（与 v1 的问题顺序一致：先 target 再 value）
      validateStepTarget(step, meta, index, path, issues);
      validateStepFields(step, meta, index, path, issues);
    }
    validateStepTargetShape(step, index, path, issues);

    // 选择器告警只在没有其它错误时给出（与 v1 行为一致，避免噪声）
    if (issues.length === before) emitSelectorWarnings(step, index, path, issues);
  });

  return issues;
}

/** 变量 → 数据集列校验（api-contract §2.2：列不存在 → UNKNOWN_COLUMN） */
export function validateStepColumns(steps: readonly Step[], columns: readonly string[]): StepIssue[] {
  const issues: StepIssue[] = [];
  const columnSet = new Set(columns);
  steps.forEach((step, index) => {
    for (const variable of collectStepVariables(step)) {
      if (!columnSet.has(variable)) {
        issues.push({
          code: 'UNKNOWN_COLUMN',
          message: `第 ${index + 1} 步引用了数据集不存在的列：{{${variable}}}`,
          path: `steps[${index}]`,
          stepId: step.id,
        });
      }
    }
  });
  return issues;
}

/** 分离阻断性问题与警告（css 兜底 / xpath 只算警告） */
export function splitStepIssues(issues: readonly StepIssue[]): { errors: StepIssue[]; warnings: StepIssue[] } {
  return {
    errors: issues.filter((issue) => issue.code !== 'CSS_SELECTOR' && issue.code !== 'XPATH_SELECTOR'),
    warnings: issues.filter((issue) => issue.code === 'CSS_SELECTOR' || issue.code === 'XPATH_SELECTOR'),
  };
}

export type { StepIssue as ContractStepIssue };
export { describeStep as describeStepTitle };
