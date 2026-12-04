/**
 * 结构化步骤模型：动作元数据（生成物的前端视图）、默认值、增删移动、目标摘要与逐步骤校验。
 *
 * 元数据单一来源：packages/contracts/src/actions.ts → scripts/gen-web-step-meta.mjs →
 * api/step-meta.generated.ts。本文件**不再手写动作表**，只把生成物投影成 UI 视图，
 * 并用同一份字段规则做即时反馈校验；服务端仍权威（apps/api 二次校验，违规返回 422 INVALID_STEP）。
 */
import {
  ACTION_META as GENERATED_ACTION_META,
  ACTION_GROUPS,
  GENERIC_FIELD_RULES,
  PIPELINE_MAX_DEPTH,
  PIPELINE_MAX_OPS,
  ROLE_STATE_FLAGS,
  STEP_ACTIONS,
  STEP_ACTIONS_V1,
  STRICT_MODES,
  TARGET_OPS,
} from '../api/step-meta.generated.ts';
import type { WebActionFieldRule, WebActionMeta, WebStepFieldName } from '../api/step-meta.generated.ts';
import type {
  ActionGroup,
  FilterOp,
  FrameTarget,
  PipelineOp,
  PipelineTarget,
  RoleTarget,
  SemanticParam,
  Step,
  StepAction,
  Target,
  TargetBy,
  TextLikeTarget,
  WaitState,
} from '../api/types.ts';
import { TARGET_OP_LABELS } from './locator-preview.ts';
import type { FieldError } from './validation.ts';

/** 动作分组（= contracts 的 ActionGroup） */
export type StepGroup = ActionGroup;

/** UI 视图用的动作元数据（由生成物投影，不手写） */
export interface StepActionMeta {
  action: StepAction;
  label: string;
  group: StepGroup;
  /** 目标定位器的必填性 */
  target: 'required' | 'optional' | 'none';
  /** 目标的语义类别：元素定位器 / 页面 / 两者皆可 */
  targetKind: 'locator' | 'page' | 'any';
  /** 值（value）的必填性（v1 兼容视图） */
  value: 'required' | 'optional' | 'none';
  url: boolean;
  key: boolean;
  state: boolean;
  size: boolean;
  fullPage: boolean;
  exact: boolean;
  /** 官方 API 签名（必须真实存在，见 contracts parity） */
  official: string;
  hint: string;
  /** v5：业务语义（语义选择器 + 已声明参数 + 步数预览） */
  semantic?: boolean;
  /** 断言动作支持软断言（soft） */
  soft?: boolean;
  /** 动作专属字段规则（顺序即 UI 渲染顺序） */
  fields: readonly WebActionFieldRule[];
  /** 「至少给一个」的字段组 */
  requireAny?: readonly (readonly WebStepFieldName[])[];
}

/**
 * 业务语义参数名 / 引用 args 键的合法格式（与 packages/contracts/src/step.ts 的
 * SEMANTIC_ARG_KEY_PATTERN 同口径）。前端保留本地副本：本模块不引入 contracts 运行时代码。
 */
export const SEMANTIC_ARG_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** 语义步骤单个参数的取值提示（值可含 {{列}} 变量） */
export const SEMANTIC_ARG_HINT = '值可引用数据集列（{{列名}}），也可直接写固定文本';

/** 生成物 → UI 视图（唯一投影点：新增动作只改 contracts） */
function toViewMeta(meta: WebActionMeta): StepActionMeta {
  const names = new Set<WebStepFieldName>(meta.fields.map((rule) => rule.name));
  const valueRule = meta.fields.find((rule) => rule.name === 'value');
  return {
    action: meta.action,
    label: meta.label,
    group: meta.group,
    target: meta.target,
    targetKind: meta.targetKind,
    value: valueRule === undefined ? 'none' : valueRule.required === true ? 'required' : 'optional',
    url: names.has('url'),
    key: names.has('key'),
    state: names.has('state'),
    size: names.has('width') && names.has('height'),
    fullPage: names.has('fullPage'),
    exact: names.has('exact'),
    official: meta.official,
    hint: '官方 ' + meta.official,
    semantic: meta.action === 'semantic',
    ...(meta.soft === true ? { soft: true } : {}),
    fields: meta.fields,
    ...(meta.requireAny === undefined ? {} : { requireAny: meta.requireAny }),
  };
}

/** 动作元数据（Record<StepAction, …>：漏动作即编译失败） */
export const STEP_ACTION_META: Record<StepAction, StepActionMeta> = Object.fromEntries(
  STEP_ACTIONS.map((action) => [action, toViewMeta(GENERATED_ACTION_META[action])]),
) as Record<StepAction, StepActionMeta>;

export interface StepActionOption {
  action: StepAction;
  label: string;
  group: StepGroup;
}

export const STEP_ACTION_OPTIONS: StepActionOption[] = STEP_ACTIONS.map((action) => ({
  action,
  label: STEP_ACTION_META[action].label,
  group: STEP_ACTION_META[action].group,
}));

/** 分组后的动作（下拉 optgroup 直接用；空组不渲染） */
export const STEP_ACTION_GROUPS_VIEW: { group: StepGroup; items: StepActionOption[] }[] = ACTION_GROUPS.map((group) => ({
  group,
  items: STEP_ACTION_OPTIONS.filter((option) => option.group === group),
})).filter((entry) => entry.items.length > 0);

export interface TargetByOption {
  by: TargetBy;
  label: string;
  hint: string;
  recommended: boolean;
}

export const TARGET_BY_OPTIONS: TargetByOption[] = [
  { by: 'role', label: '角色（推荐）', hint: '官方 getByRole，贴近用户与无障碍语义', recommended: true },
  { by: 'label', label: '表单标签（推荐）', hint: '官方 getByLabel', recommended: true },
  { by: 'testId', label: '测试 ID（推荐）', hint: '官方 getByTestId，对应 data-testid', recommended: true },
  { by: 'pipeline', label: '复合定位（推荐）', hint: '官方链式调用：nth / first / last / filter / and / or / 子元素 / frameLocator', recommended: true },
  { by: 'placeholder', label: '占位提示', hint: '官方 getByPlaceholder', recommended: false },
  { by: 'text', label: '可见文本', hint: '官方 getByText', recommended: false },
  { by: 'alt', label: '图片替代文本', hint: '官方 getByAltText', recommended: false },
  { by: 'title', label: 'title 属性', hint: '官方 getByTitle', recommended: false },
  { by: 'frame', label: 'iframe 内部', hint: '官方 frameLocator：先进入 iframe，再定位里面的元素', recommended: false },
  { by: 'xpath', label: 'XPath（不推荐）', hint: '官方 locator("xpath=…")：编译期产生 XPATH_SELECTOR 告警', recommended: false },
  { by: 'css', label: 'CSS 选择器（不推荐）', hint: '兜底定位，页面改版后容易失效', recommended: false },
  { by: 'page', label: '页面（页面级动作）', hint: 'page.goto / page.reload / expect(page) 等页面级动作的目标', recommended: false },
];

/** pipeline 算子下拉选项 */
export const TARGET_OP_OPTIONS: { op: (typeof TARGET_OPS)[number]; label: string }[] = TARGET_OPS.map((op) => ({
  op,
  label: TARGET_OP_LABELS[op],
}));

export const COMMON_ROLES: string[] = [
  'button',
  'link',
  'heading',
  'textbox',
  'checkbox',
  'radio',
  'combobox',
  'listitem',
  'img',
  'dialog',
  'navigation',
  'main',
  'form',
  'table',
  'row',
  'cell',
  'tab',
  'menuitem',
];

export const WAIT_STATE_OPTIONS: { value: WaitState; label: string }[] = [
  { value: 'visible', label: '可见（visible）' },
  { value: 'hidden', label: '隐藏（hidden）' },
  { value: 'attached', label: '已挂载（attached）' },
  { value: 'detached', label: '已移除（detached）' },
];

/** 字段中文名（UI 标签与错误文案共用；未知字段回落到字段名） */
const FIELD_LABELS: Readonly<Partial<Record<WebStepFieldName, string>>> = {
  value: '值',
  url: '页面地址',
  key: '键名',
  state: '等待状态',
  fullPage: '整页截图',
  width: '视口宽度',
  height: '视口高度',
  timeoutMs: '步骤超时',
  exact: '精确匹配',
  label: '步骤标题',
  semanticId: '被引用的业务语义',
  args: '实参',
  strictMode: 'strict mode',
  soft: '软断言',
  button: '鼠标键',
  clickCount: '点击次数',
  delayMs: '输入延迟',
  files: '文件路径',
  method: 'HTTP 方法',
  headers: '请求头',
  body: '请求体',
  expectedStatus: '期望状态码',
  count: '元素数量',
  routeAction: '拦截动作',
  routeStatus: '响应状态码',
  routeBody: '响应体',
  routeContentType: '响应类型',
  eventType: '事件类型',
  eventInit: '事件参数',
  loadState: '加载状态',
  colorScheme: '配色方案',
  reducedMotion: '减弱动画',
  forcedColors: '强制颜色',
  media: '媒体类型',
  offline: '离线模式',
  dialogAction: '对话框动作',
  tabIndex: '标签页序号',
  savePath: '保存路径',
  path: '路径',
  attachName: '产物名称',
  contentType: '内容类型',
  name: '名称',
  x: 'X 坐标',
  y: 'Y 坐标',
  targetTo: '拖拽终点',
};

export function fieldLabel(name: WebStepFieldName): string {
  return FIELD_LABELS[name] ?? name;
}

/** 缺必填字段时的默认文案 */
const REQUIRED_MESSAGES: Readonly<Partial<Record<WebStepFieldName, string>>> = {
  value: '请填写值',
  key: '请填写键名，例如 Enter',
  semanticId: '请选择被引用的业务语义',
  files: '请至少添加一个要上传的文件路径',
  attachName: '请填写产物名称',
  eventType: '请填写 DOM 事件类型（例如 click）',
};

/** 个别动作对同一字段需要更贴切的文案 */
const REQUIRED_MESSAGES_BY_ACTION: Readonly<
  Partial<Record<StepAction, Readonly<Partial<Record<WebStepFieldName, string>>>>>
> = {
  apiRequest: { url: '请填写请求地址' },
  route: { url: '请填写要拦截的 URL 模式' },
  waitForRequest: { url: '请填写要等待的请求 URL' },
  waitForResponse: { url: '请填写要等待的响应 URL' },
  waitForURL: { url: '请填写要等待的 URL' },
  dragTo: { targetTo: '请填写拖拽终点定位器' },
  storageSave: { path: '请填写存储状态文件的保存路径' },
  storageLoad: { path: '请填写存储状态文件路径' },
  expectAttribute: { name: '请填写属性名' },
  expectCSS: { name: '请填写 CSS 属性名' },
};

function requiredMessage(action: StepAction, rule: WebActionFieldRule): string {
  return (
    REQUIRED_MESSAGES_BY_ACTION[action]?.[rule.name] ??
    REQUIRED_MESSAGES[rule.name] ??
    '请填写' + fieldLabel(rule.name)
  );
}

/** 生成合理的空定位器（切换定位方式时用，避免残留无关字段） */
export function defaultTarget(): Target {
  return { by: 'testId', testId: '' };
}

export function emptyTargetFor(by: TargetBy): Target {
  switch (by) {
    case 'role':
      return { by: 'role', role: '' };
    case 'testId':
      return { by: 'testId', testId: '' };
    case 'css':
      return { by: 'css', selector: '' };
    case 'xpath':
      return { by: 'xpath', selector: '' };
    case 'page':
      return { by: 'page' };
    case 'frame':
      return { by: 'frame' };
    case 'pipeline':
      return { by: 'pipeline', root: defaultTarget(), ops: [] };
    default:
      return { by, text: '' };
  }
}

/** 生成稳定且唯一的步骤 id（st_1、st_2…） */
export function nextStepId(steps: readonly Step[]): string {
  let max = 0;
  for (const step of steps) {
    const matched = /^st_(\d+)$/u.exec(step.id);
    const digits = matched?.[1];
    if (digits !== undefined) max = Math.max(max, Number(digits));
  }
  return 'st_' + String(max + 1);
}

/** 新建步骤的默认值（按字段名给唯一一份缺省；必填枚举取首项） */
const FIELD_DEFAULTS: Readonly<Partial<Record<WebStepFieldName, unknown>>> = {
  value: '',
  url: '',
  key: 'Enter',
  state: 'visible',
  width: 1280,
  height: 720,
  fullPage: false,
  semanticId: '',
  args: {},
};

/** 读取步骤上的任意字段（Step 是 interface，没有索引签名，需要经 unknown 转换） */
function readField(step: Step, name: string): unknown {
  return (step as unknown as Record<string, unknown>)[name];
}

function defaultForRule(action: StepAction, rule: WebActionFieldRule): unknown {
  if (Object.prototype.hasOwnProperty.call(FIELD_DEFAULTS, rule.name)) return FIELD_DEFAULTS[rule.name];
  if (action === 'expectURL' && rule.name === 'exact') return false;
  if (rule.required === true && rule.enumValues !== undefined && rule.enumValues.length > 0) return rule.enumValues[0];
  if (rule.required === true && rule.name === 'files') return [];
  return undefined;
}

function defaultTargetForAction(meta: StepActionMeta): Target {
  if (meta.targetKind === 'page') return { by: 'page' };
  return defaultTarget();
}

function setField(step: Partial<Step>, name: WebStepFieldName, value: unknown): void {
  (step as unknown as Record<string, unknown>)[name] = value;
}

/** 新建步骤：按元数据填充默认值（字段范围见合同 §2.2） */
export function createStep(action: StepAction, steps: readonly Step[]): Step {
  const meta = STEP_ACTION_META[action];
  const base: Partial<Step> = { id: nextStepId(steps), action };
  // expectURL 的 exact 不在字段规则里（合同只为它保留 exact 供 glob/精确匹配），单独给缺省
  if (action === 'expectURL') base.exact = false;
  if (meta.target === 'required' || (meta.target === 'optional' && meta.targetKind === 'locator')) {
    base.target = defaultTargetForAction(meta);
  }
  for (const rule of meta.fields) {
    const value = defaultForRule(action, rule);
    if (value !== undefined) setField(base, rule.name, value);
  }
  return base as Step;
}

/** 切换动作：保留 id/label/timeoutMs/strictMode 与仍适用的同名字段，其余丢弃 */
export function changeStepAction(step: Step, action: StepAction): Step {
  const meta = STEP_ACTION_META[action];
  const next: Partial<Step> = { id: step.id, action };
  if (step.label !== undefined && step.label !== '') next.label = step.label;
  if (step.timeoutMs !== undefined) next.timeoutMs = step.timeoutMs;
  if (step.strictMode !== undefined) next.strictMode = step.strictMode;
  if (meta.target !== 'none') next.target = step.target ?? defaultTargetForAction(meta);
  for (const rule of meta.fields) {
    const existing = readField(step, rule.name);
    if (existing !== undefined && existing !== null) {
      setField(next, rule.name, existing);
      continue;
    }
    const value = defaultForRule(action, rule);
    if (value !== undefined) setField(next, rule.name, value);
  }
  return next as Step;
}

export function moveStep(steps: readonly Step[], index: number, direction: -1 | 1): Step[] {
  const targetIndex = index + direction;
  if (index < 0 || index >= steps.length || targetIndex < 0 || targetIndex >= steps.length) {
    return [...steps];
  }
  const next = [...steps];
  const current = next[index];
  const other = next[targetIndex];
  if (!current || !other) return next;
  next[index] = other;
  next[targetIndex] = current;
  return next;
}

export function removeStep(steps: readonly Step[], index: number): Step[] {
  return steps.filter((_, current) => current !== index);
}

export function updateStepAt(steps: readonly Step[], index: number, patch: Partial<Step>): Step[] {
  return steps.map((step, current) => (current === index ? { ...step, ...patch } : step));
}

// ---------------------------------------------------------------------------
// 目标：可判空 / 结构校验 / 摘要 / 归一化
// ---------------------------------------------------------------------------

function hasText(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** 目标是否「有实际内容」（空 testId / 空角色视为未填，归一化时丢弃） */
export function isMeaningfulTarget(target: Target | undefined): boolean {
  if (target === undefined) return false;
  switch (target.by) {
    case 'role':
      return hasText(target.role);
    case 'testId':
      return hasText(target.testId);
    case 'css':
    case 'xpath':
      return hasText(target.selector);
    case 'label':
    case 'placeholder':
    case 'text':
    case 'alt':
    case 'title':
      return hasText(target.text);
    case 'page':
      return true;
    case 'frame':
      return hasText(target.name) || hasText(target.url) || target.index !== undefined || target.target !== undefined;
    case 'pipeline':
      return isMeaningfulTarget(target.root) && target.ops.length > 0;
    default:
      return false;
  }
}

/** 目标嵌套层数（非 pipeline = 1） */
export function targetNestingDepth(target: Target): number {
  const visit = (node: Target): number => {
    if (node.by === 'frame') return node.target === undefined ? 1 : 1 + visit(node.target);
    if (node.by !== 'pipeline') return 1;
    let deepest = 0;
    for (const op of node.ops) {
      for (const nested of nestedTargetsOf(op)) deepest = Math.max(deepest, visit(nested));
    }
    return 1 + deepest;
  };
  return visit(target);
}

function nestedTargetsOf(op: PipelineOp): Target[] {
  if (op.op === 'filter') {
    const list: Target[] = [];
    if (op.has !== undefined) list.push(op.has);
    if (op.hasNot !== undefined) list.push(op.hasNot);
    return list;
  }
  if (op.op === 'and' || op.op === 'or' || op.op === 'child' || op.op === 'frame') return [op.target];
  return [];
}

/** 目标结构校验（pipeline 空管道 / 数量 / 嵌套 / frame 顺序 + 各族的必填内容） */
export function validateTargetShape(
  target: Target,
  path: string,
  kind: 'locator' | 'page' | 'any' = 'locator',
): FieldError[] {
  switch (target.by) {
    case 'role': {
      const errors: FieldError[] = [];
      if (!hasText(target.role)) errors.push({ path: path + '.role', message: '请填写角色（如 button、heading）' });
      if (target.level !== undefined && (!Number.isInteger(target.level) || target.level < 1 || target.level > 6)) {
        errors.push({ path: path + '.level', message: '标题级别需在 1~6 之间' });
      }
      if (target.exact === true && !hasText(target.name)) {
        errors.push({ path: path + '.name', message: '启用「名称精确匹配」前请填写可访问名称' });
      }
      return errors;
    }
    case 'testId':
      return hasText(target.testId) ? [] : [{ path: path + '.testId', message: '请填写测试 ID（data-testid）' }];
    case 'css':
      return hasText(target.selector) ? [] : [{ path: path + '.selector', message: '请填写 CSS 选择器' }];
    case 'xpath':
      return hasText(target.selector) ? [] : [{ path: path + '.selector', message: '请填写 XPath 选择器' }];
    case 'label':
    case 'placeholder':
    case 'text':
    case 'alt':
    case 'title':
      return hasText(target.text) ? [] : [{ path: path + '.text', message: '请填写定位文本' }];
    case 'page':
      return kind === 'locator' ? [{ path, message: '该动作的目标必须是元素定位器（不能是页面）' }] : [];
    case 'frame': {
      const errors: FieldError[] = [];
      const hasSelector =
        hasText(target.name) || hasText(target.url) || target.index !== undefined || target.target !== undefined;
      if (!hasSelector) errors.push({ path, message: 'iframe 目标需要填 name / url / index 或内部定位器' });
      if (target.index !== undefined && (!Number.isInteger(target.index) || target.index < 0 || target.index > 64)) {
        errors.push({ path: path + '.index', message: 'iframe 序号需为 0~64 的整数' });
      }
      if (target.target !== undefined) errors.push(...validateTargetShape(target.target, path + '.target', 'locator'));
      return errors;
    }
    case 'pipeline': {
      const errors: FieldError[] = [];
      if (target.ops.length === 0) errors.push({ path: path + '.ops', message: 'pipeline 至少要有 1 个算子' });
      if (target.ops.length > PIPELINE_MAX_OPS) {
        errors.push({ path: path + '.ops', message: 'pipeline 算子最多 ' + String(PIPELINE_MAX_OPS) + ' 个' });
      }
      if (targetNestingDepth(target) > PIPELINE_MAX_DEPTH) {
        errors.push({ path: path + '.ops', message: 'pipeline 嵌套最多 ' + String(PIPELINE_MAX_DEPTH) + ' 层' });
      }
      if (target.root.by === 'page') {
        errors.push({ path: path + '.root', message: 'pipeline 的基准定位器不能是「页面」' });
      }
      errors.push(...validateTargetShape(target.root, path + '.root', 'locator'));

      const frameIndex = target.ops.findIndex((op) => op.op === 'frame');
      target.ops.forEach((op, index) => {
        if (frameIndex >= 0 && index > frameIndex && ['nth', 'first', 'last', 'and', 'or'].includes(op.op)) {
          errors.push({
            path: path + '.ops[' + String(index) + ']',
            message: '进入 iframe 后不能再用 ' + op.op + '()（FrameLocator 不支持），请改用 child/filter/getBy 系列',
          });
        }
        if (op.op === 'nth') {
          if (!Number.isInteger(op.index) || op.index < 0 || op.index > 9999) {
            errors.push({ path: path + '.ops[' + String(index) + '].index', message: '第 n 个的 n 需为 0~9999 的整数' });
          }
          return;
        }
        if (op.op === 'filter') {
          if (op.has !== undefined) {
            errors.push(...validateTargetShape(op.has, path + '.ops[' + String(index) + '].has', 'locator'));
          }
          if (op.hasNot !== undefined) {
            errors.push(...validateTargetShape(op.hasNot, path + '.ops[' + String(index) + '].hasNot', 'locator'));
          }
          return;
        }
        if (op.op === 'and' || op.op === 'or' || op.op === 'child' || op.op === 'frame') {
          errors.push(...validateTargetShape(op.target, path + '.ops[' + String(index) + '].target', 'locator'));
        }
      });
      return errors;
    }
    default:
      return [];
  }
}

/** 按动作校验目标（必填性 + 类别 + 结构） */
function validateTargetForAction(target: Target | undefined, meta: StepActionMeta, path: string): FieldError[] {
  if (target === undefined) {
    return meta.target === 'required' ? [{ path, message: '缺少目标定位器' }] : [];
  }
  if (meta.targetKind === 'locator' && target.by === 'page') {
    return [{ path, message: '该动作的目标必须是元素定位器（不能是页面）' }];
  }
  const errors = validateTargetShape(target, path, meta.targetKind === 'locator' ? 'locator' : 'any');
  if (meta.target === 'required' && errors.length === 0 && !isMeaningfulTarget(target)) {
    errors.push({ path, message: '缺少目标定位器' });
  }
  return errors;
}

/** 目标定位器的中文摘要 */
export function summarizeTarget(target: Target | undefined): string {
  if (!target) return '未设置目标';
  switch (target.by) {
    case 'role': {
      const name = hasText(target.name) ? '，名称「' + String(target.name) + '」' : '';
      const level = target.level !== undefined ? '，级别 ' + String(target.level) : '';
      const states = ROLE_STATE_FLAGS.filter((flag) => target[flag] !== undefined);
      const stateText =
        states.length > 0 ? '，状态 ' + states.map((flag) => flag + '=' + String(target[flag])).join('/') : '';
      return '角色「' + (hasText(target.role) ? target.role : '未填') + '」' + name + level + stateText;
    }
    case 'testId':
      return '测试 ID「' + target.testId + '」';
    case 'label':
      return '表单标签「' + target.text + '」';
    case 'placeholder':
      return '占位提示「' + target.text + '」';
    case 'text':
      return '可见文本「' + target.text + '」';
    case 'alt':
      return '图片替代文本「' + target.text + '」';
    case 'title':
      return 'title「' + target.text + '」';
    case 'css':
      return 'CSS「' + target.selector + '」';
    case 'xpath':
      return 'XPath「' + target.selector + '」';
    case 'page':
      return '页面';
    case 'frame':
      return (
        'iframe「' +
        (target.name ?? target.url ?? (target.index !== undefined ? '#' + String(target.index) : '首个')) +
        '」'
      );
    case 'pipeline':
      return summarizeTarget(target.root) + ' → ' + target.ops.map(summarizeOp).join(' → ');
    default:
      return '未设置目标';
  }
}

function summarizeOp(op: PipelineOp): string {
  switch (op.op) {
    case 'nth':
      return '第 ' + String(op.index) + ' 个';
    case 'first':
      return '首个';
    case 'last':
      return '最后一个';
    case 'filter': {
      const parts: string[] = [];
      if (hasText(op.hasText)) parts.push('含「' + String(op.hasText) + '」');
      if (hasText(op.hasNotText)) parts.push('不含「' + String(op.hasNotText) + '」');
      if (op.visible === true) parts.push('仅可见');
      if (op.has !== undefined) parts.push('包含 ' + summarizeTarget(op.has));
      if (op.hasNot !== undefined) parts.push('排除 ' + summarizeTarget(op.hasNot));
      return '过滤(' + (parts.length > 0 ? parts.join('，') : '未设置条件') + ')';
    }
    case 'and':
      return '同时满足 ' + summarizeTarget(op.target);
    case 'or':
      return '任一满足 ' + summarizeTarget(op.target);
    case 'child':
      return '子元素 ' + summarizeTarget(op.target);
    case 'frame':
      return '进入 iframe ' + summarizeTarget(op.target);
    default:
      return String(op);
  }
}

/** 步骤的中文摘要（列表折叠时展示）；语义步骤可传入语义名以免只显示 id */
export function summarizeStep(step: Step, semanticName?: string): string {
  const meta = STEP_ACTION_META[step.action];
  const parts: string[] = [meta.label];
  if (meta.semantic) {
    const name = semanticName?.trim();
    if (name) parts.push('「' + name + '」');
    else if (step.semanticId?.trim()) parts.push('「' + String(step.semanticId) + '」');
    else parts.push('未选择语义');
    const args = step.args ?? {};
    const keys = Object.keys(args);
    if (keys.length > 0) parts.push('实参 ' + keys.map((key) => key + '=' + (args[key] ?? '')).join('，'));
  }
  if (meta.url) {
    const url = step.url ?? step.value ?? '';
    if (url !== '') parts.push(url);
  }
  if (meta.target !== 'none') parts.push(summarizeTarget(step.target));
  if (meta.value === 'required' && step.value) parts.push('值为「' + step.value + '」');
  if (meta.key) parts.push('键名「' + (step.key ?? '') + '」');
  if (meta.state) parts.push('状态 ' + (step.state ?? 'visible'));
  if (meta.size) parts.push(String(step.width ?? '') + '×' + String(step.height ?? ''));
  if (step.files !== undefined && step.files.length > 0) parts.push(String(step.files.length) + ' 个文件');
  if (step.method !== undefined) parts.push(step.method);
  return parts.join(' · ');
}

/**
 * 按语义声明的参数重建 args：保留已填值，丢弃未声明键（编译期会告警），新参数留空。
 * 值允许含 {{列名}}，因此只做键对齐、不改值。
 */
export function syncSemanticArgs(step: Step, params: readonly SemanticParam[]): Step {
  const current = step.args ?? {};
  const args: Record<string, string> = {};
  for (const param of params) {
    args[param.name] = current[param.name] ?? param.defaultValue ?? '';
  }
  return { ...step, args };
}

/** 语义步骤当前实参中未在声明里出现的键（UI 提示用） */
export function undeclaredSemanticArgs(step: Step, params: readonly SemanticParam[]): string[] {
  const declared = new Set(params.map((param) => param.name));
  return Object.keys(step.args ?? {}).filter((key) => !declared.has(key));
}

/** 语义步骤缺失的必填参数名（required=true 且未填值） */
export function missingRequiredSemanticArgs(step: Step, params: readonly SemanticParam[]): string[] {
  const args = step.args ?? {};
  return params
    .filter((param) => param.required === true)
    .filter((param) => {
      const value = args[param.name];
      return value === undefined || value.trim() === '';
    })
    .map((param) => param.name);
}

export function stepTitle(step: Step, index: number): string {
  return step.label?.trim() ? step.label : '步骤 ' + String(index + 1) + '：' + STEP_ACTION_META[step.action].label;
}

// ---------------------------------------------------------------------------
// 校验（元数据驱动）
// ---------------------------------------------------------------------------

/** 动作字段 + 通用字段（同名以动作规则为准） */
function mergedRules(meta: StepActionMeta): WebActionFieldRule[] {
  const rules: WebActionFieldRule[] = [];
  const seen = new Set<string>();
  for (const rule of [...meta.fields, ...GENERIC_FIELD_RULES]) {
    if (seen.has(rule.name)) continue;
    seen.add(rule.name);
    rules.push(rule);
  }
  return rules;
}

function validateFieldRule(meta: StepActionMeta, step: Step, rule: WebActionFieldRule, path: string): FieldError[] {
  const raw = readField(step, rule.name);
  const errors: FieldError[] = [];
  const label = fieldLabel(rule.name);
  const absent = raw === undefined || raw === null || (typeof raw === 'string' && raw === '');

  if (absent) {
    if (rule.required === true) errors.push({ path, message: requiredMessage(meta.action, rule) });
    return errors;
  }

  if (rule.enumValues !== undefined) {
    if (typeof raw !== 'string' || !rule.enumValues.includes(raw)) {
      errors.push({ path, message: '请选择合法的' + label + '（' + rule.enumValues.join(' / ') + '）' });
    }
    return errors;
  }
  if (typeof raw === 'boolean') return errors;
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw)) {
      errors.push({ path, message: label + '需为整数' });
      return errors;
    }
    const tooSmall = rule.min !== undefined && raw < rule.min;
    const tooLarge = rule.max !== undefined && raw > rule.max;
    if (tooSmall || tooLarge) {
      const range = String(rule.min ?? '') + '~' + String(rule.max ?? '');
      errors.push({
        path,
        message:
          rule.name === 'timeoutMs'
            ? '步骤超时需为 ' + range + ' 毫秒（0 表示使用官方默认）'
            : label + '需为 ' + range + ' 的整数',
      });
    }
    return errors;
  }
  if (Array.isArray(raw)) {
    if (rule.minLength !== undefined && raw.length < rule.minLength) {
      errors.push({ path, message: label + '至少需要 ' + String(rule.minLength) + ' 项' });
    }
    if (rule.maxLength !== undefined && raw.length > rule.maxLength) {
      errors.push({ path, message: label + '最多允许 ' + String(rule.maxLength) + ' 项' });
    }
    if (rule.name === 'files' && raw.some((item) => typeof item !== 'string' || item.trim() === '')) {
      errors.push({ path, message: '文件路径不能为空' });
    }
    return errors;
  }
  if (typeof raw === 'object') {
    if (rule.keyPattern !== undefined) {
      const pattern = new RegExp(rule.keyPattern, 'u');
      for (const key of Object.keys(raw as Record<string, unknown>)) {
        if (!pattern.test(key)) {
          errors.push({
            path: path + '.' + key,
            message: '参数名「' + key + '」不合法（只允许字母/数字/下划线，且不能以数字开头）',
          });
        }
      }
    }
    return errors;
  }

  if (typeof raw !== 'string') return errors;
  const text = raw;
  if (rule.maxLength !== undefined && text.length > rule.maxLength) {
    errors.push({ path, message: label + '不能超过 ' + String(rule.maxLength) + ' 个字符' });
    return errors;
  }
  if (rule.minLength !== undefined && text.trim().length < rule.minLength) {
    errors.push({ path, message: label + '至少 ' + String(rule.minLength) + ' 个字符' });
    return errors;
  }
  if (rule.format === 'absoluteUrl' && (meta.action === 'goto' || meta.action === 'waitForURL')) {
    if (!/^https?:\/\//iu.test(text) && !text.includes('{{')) {
      errors.push({ path, message: label + '必须以 http:// 或 https:// 开头' });
    }
  }
  return errors;
}

/** requireAny 的文案（expectURL / attach 各一句） */
function requireAnyMessage(meta: StepActionMeta, group: readonly WebStepFieldName[]): string {
  if (meta.action === 'expectURL') return '请填写期望 URL 或匹配模式';
  if (meta.action === 'attach') return '请填写附件路径或内联文本（二选一）';
  return '请填写 ' + group.map((name) => fieldLabel(name)).join(' 或 ');
}

/** 单步校验（严格对应合同 §2.2 的必填表；服务端仍会二次校验） */
export function validateStep(step: Step, index: number): FieldError[] {
  const meta = STEP_ACTION_META[step.action];
  if (!meta) return [{ path: 'steps[' + String(index) + '].action', message: '未知动作：' + String(step.action) }];
  const prefix = '第 ' + String(index + 1) + ' 步：';
  const path = 'steps[' + String(index) + ']';
  const errors: FieldError[] = [];

  errors.push(...validateTargetForAction(step.target, meta, path + '.target'));

  for (const rule of mergedRules(meta)) {
    errors.push(...validateFieldRule(meta, step, rule, path + '.' + rule.name));
  }

  for (const group of meta.requireAny ?? []) {
    const provided = group.some((name) => {
      const value = readField(step, name);
      return typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null;
    });
    if (!provided) errors.push({ path: path + '.' + String(group[0]), message: requireAnyMessage(meta, group) });
  }

  return errors.map((error) => ({ path: error.path, message: prefix + error.message }));
}

export function validateSteps(steps: readonly Step[]): FieldError[] {
  const errors: FieldError[] = [];
  if (steps.length > 200) {
    errors.push({ path: 'steps', message: '步骤数量不能超过 200 项' });
  }
  const seen = new Set<string>();
  steps.forEach((step, index) => {
    if (step.id.trim() === '') {
      errors.push({ path: 'steps[' + String(index) + '].id', message: '第 ' + String(index + 1) + ' 步缺少步骤 ID' });
    } else if (seen.has(step.id)) {
      errors.push({ path: 'steps[' + String(index) + '].id', message: '第 ' + String(index + 1) + ' 步的步骤 ID 重复' });
    }
    seen.add(step.id);
    errors.push(...validateStep(step, index));
  });
  return errors;
}

export type { FieldError };

// ---------------------------------------------------------------------------
// 归一化（提交前剔除无关字段：合同 schema 是 strict）
// ---------------------------------------------------------------------------

function trimToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function normalizeOp(op: PipelineOp): PipelineOp {
  switch (op.op) {
    case 'nth':
      return { op: 'nth', index: op.index };
    case 'first':
      return { op: 'first' };
    case 'last':
      return { op: 'last' };
    case 'filter': {
      const out: FilterOp = { op: 'filter' };
      if (hasText(op.hasText)) out.hasText = op.hasText;
      if (hasText(op.hasNotText)) out.hasNotText = op.hasNotText;
      if (op.visible === true) out.visible = true;
      if (op.has !== undefined && isMeaningfulTarget(op.has)) out.has = normalizeTarget(op.has);
      if (op.hasNot !== undefined && isMeaningfulTarget(op.hasNot)) out.hasNot = normalizeTarget(op.hasNot);
      return out;
    }
    case 'and':
    case 'or':
    case 'child':
    case 'frame':
      return { op: op.op, target: normalizeTarget(op.target) };
    default:
      return op;
  }
}

/**
 * 目标归一化：Target 的 JSON Schema 是 strict（合同附录 A.3），
 * 提交前必须剔除当前定位方式无关的字段，避免后端 422。
 */
export function normalizeTarget(target: Target): Target {
  switch (target.by) {
    case 'role': {
      const out: RoleTarget = { by: 'role', role: target.role.trim() };
      const name = trimToUndefined(target.name);
      if (name !== undefined) out.name = name;
      if (target.exact === true) out.exact = true;
      if (target.level !== undefined) out.level = target.level;
      for (const flag of ROLE_STATE_FLAGS) {
        if (target[flag] === true) out[flag] = true;
      }
      return out;
    }
    case 'testId':
      return { by: 'testId', testId: target.testId.trim() };
    case 'css':
      return { by: 'css', selector: target.selector.trim() };
    case 'xpath':
      return { by: 'xpath', selector: target.selector.trim() };
    case 'page':
      return { by: 'page' };
    case 'label':
    case 'placeholder':
    case 'text':
    case 'alt':
    case 'title': {
      const out: TextLikeTarget = { by: target.by, text: target.text.trim() };
      if (target.exact === true) out.exact = true;
      return out;
    }
    case 'frame': {
      const out: FrameTarget = { by: 'frame' };
      const name = trimToUndefined(target.name);
      if (name !== undefined) out.name = name;
      const url = trimToUndefined(target.url);
      if (url !== undefined) out.url = url;
      if (target.index !== undefined) out.index = target.index;
      if (target.target !== undefined && isMeaningfulTarget(target.target)) out.target = normalizeTarget(target.target);
      return out;
    }
    case 'pipeline': {
      const pipeline: PipelineTarget = {
        by: 'pipeline',
        root: normalizeTarget(target.root),
        ops: target.ops.map(normalizeOp),
      };
      return pipeline;
    }
    default:
      return target;
  }
}

function normalizeFieldValue(rule: WebActionFieldRule, value: unknown): unknown {
  switch (rule.name) {
    case 'targetTo': {
      const nested = value as Target;
      return isMeaningfulTarget(nested) ? normalizeTarget(nested) : undefined;
    }
    case 'semanticId': {
      const text = typeof value === 'string' ? value.trim() : '';
      return text === '' ? undefined : text;
    }
    case 'args': {
      const out: Record<string, string> = {};
      for (const [rawKey, rawValue] of Object.entries(value as Record<string, string>)) {
        const key = rawKey.trim();
        if (key === '') continue;
        out[key] = rawValue ?? '';
      }
      return Object.keys(out).length === 0 ? undefined : out;
    }
    case 'files': {
      const list = (value as string[]).map((item) => item.trim()).filter((item) => item !== '');
      return list.length === 0 ? undefined : list;
    }
    case 'headers': {
      const out: Record<string, string> = {};
      for (const [rawKey, rawValue] of Object.entries(value as Record<string, string>)) {
        const key = rawKey.trim();
        if (key === '') continue;
        out[key] = String(rawValue);
      }
      return Object.keys(out).length === 0 ? undefined : out;
    }
    case 'exact':
      return value === true ? true : undefined;
    case 'fullPage':
      return value === true;
    default:
      break;
  }
  if (typeof value === 'string') {
    if (value === '') return rule.required === true ? '' : undefined;
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.length === 0 ? undefined : value;
  return value;
}

/** 步骤归一化：只保留当前动作使用的字段（与 Contract Step schema 对齐） */
export function normalizeStep(step: Step): Step {
  const meta = STEP_ACTION_META[step.action];
  const out: Record<string, unknown> = { id: step.id, action: step.action };
  const label = trimToUndefined(step.label);
  if (label !== undefined) out.label = label;

  if (meta.target !== 'none' && step.target !== undefined && isMeaningfulTarget(step.target)) {
    out.target = normalizeTarget(step.target);
  }

  // expectURL：期望值可以写在 value（旧数据）里，统一归一化到 url
  const skip = new Set<string>();
  if (step.action === 'expectURL') {
    const url = (step.url ?? step.value ?? '').trim();
    if (url !== '') out.url = url;
    if (step.exact === true) out.exact = true;
    skip.add('url');
    skip.add('value');
    skip.add('exact');
  }

  for (const rule of mergedRules(meta)) {
    if (skip.has(rule.name)) continue;
    const value = readField(step, rule.name);
    if (value === undefined || value === null) continue;
    const normalized = normalizeFieldValue(rule, value);
    if (normalized !== undefined) out[rule.name] = normalized;
  }

  return out as unknown as Step;
}

export function normalizeSteps(steps: readonly Step[]): Step[] {
  return steps.map((step) => normalizeStep(step));
}

export { STEP_ACTIONS, STEP_ACTIONS_V1, STRICT_MODES };
