/**
 * 动作表（ActionMeta）：steps 契约里**唯一**的动作事实来源。
 *
 * 为什么要有这张表：
 * - step.ts 的校验、describeStep、前端动作选择器、automation 的发射器都必须以它为准，
 *   避免「表里有、校验里没有」的双份维护（v1 的手写 switch 就是这个问题）；
 * - 每条 ActionMeta 都写明 **group**（分组）与 **official**（对应官方 API 签名），
 *   使「steps 能表达什么」与官方 API 一一可对账（配合 packages/contracts/src/parity.ts）。
 *
 * 冻结纪律：
 * - STEP_ACTIONS_V1 的 18 个动作保持在 STEP_ACTIONS 的最前面，名字与顺序不得改动（旧用例/旧快照依赖）；
 * - 新增动作只能**追加**，且必须给出真实存在的官方 API（不允许虚构）。
 */

import { z } from 'zod';

/** v1 的 18 个动作（顺序冻结，作为 STEP_ACTIONS 的前缀） */
export const STEP_ACTIONS_V1 = [
  'goto',
  'click',
  'dblclick',
  'fill',
  'press',
  'select',
  'check',
  'uncheck',
  'hover',
  'waitFor',
  'expectVisible',
  'expectText',
  'expectValue',
  'expectURL',
  'expectTitle',
  'screenshot',
  'setViewport',
  'semantic',
] as const;

export type StepActionV1 = (typeof STEP_ACTIONS_V1)[number];

/** v2 全量动作（v1 18 个在前，其后为增量） */
export const STEP_ACTIONS = [
  ...STEP_ACTIONS_V1,
  // 导航
  'goBack',
  'goForward',
  'reload',
  // 交互（含右击 / 上传 / 拖拽 / 派发事件）
  'rightclick',
  'type',
  'clear',
  'focus',
  'blur',
  'dragTo',
  'setInputFiles',
  'dispatchEvent',
  'scrollIntoViewIfNeeded',
  // 键盘鼠标
  'keyboardDown',
  'keyboardUp',
  'mouseMove',
  'mouseWheel',
  // 断言（v1 已有 5 条，这里补 17 条，合计 22 条）
  'expectHidden',
  'expectAttached',
  'expectDetached',
  'expectEnabled',
  'expectDisabled',
  'expectEditable',
  'expectFocused',
  'expectInViewport',
  'expectChecked',
  'expectUnchecked',
  'expectCount',
  'expectAttribute',
  'expectCSS',
  'expectClass',
  'expectScreenshot',
  'expectAriaSnapshot',
  'expectResponse',
  // 等待
  'waitForLoadState',
  'waitForURL',
  'waitForRequest',
  'waitForResponse',
  'waitForDownload',
  'waitForTimeout',
  // 网络
  'route',
  'unroute',
  // 对话框
  'dialogHandle',
  // 页面
  'newPage',
  'switchPage',
  'closePage',
  // 存储
  'storageSave',
  'storageLoad',
  'cookiesClear',
  // 仿真
  'emulateMedia',
  'setOffline',
  // 取证
  'attach',
  'ariaSnapshot',
  'pdf',
  // API
  'apiRequest',
  // v2 增量：元素截图（target 必填；整页截图仍是 screenshot，见 t9 的语义裁定）
  'elementScreenshot',
  // P1 增量（plan §4.10）：page.clock 动作族 —— 安装 / 快进 / 推进 / 暂停到指定时间 / 恢复；
  // 参数只收 ISO 时间或毫秒，**不收函数**（官方 clock API 收回调的那部分刻意不开结构化入口）
  'clockInstall',
  'clockFastForward',
  'clockRunFor',
  'clockPauseAt',
  'clockResume',
  // N4 增量（plan §5 N4 / §8 / 附录 B 第 1–4 条）：坐标与触屏动作。
  // 为什么必须补：v2 的 Mouse 族只承载了 move/wheel —— 官方 Mouse.click 被错判成 step('rightclick')
  // （locator 右击 ≠ 坐标点击）、Mouse.down/up 被记成 mcp('browser_mouse_*')（MCP 工具不进编译产物），
  // 触屏 tap 族全是 code-only。结果「坐标点击」在 steps 里根本没法声明，只能整例降级 code（案例 E）。
  'mouseClick',
  'mouseDown',
  'mouseUp',
  'tap',
  'locatorTap',
  // P0-1 增量（plan §5 N3 / §8）：副作用断言 —— 把「打字了但没发检索请求」「点了但目标状态没变」
  // 从「只能人看日志」变成机器可断言。官方承载：page.waitForRequest（网络收敛，超时转可读失败）
  // 与 expect.poll + locator.ariaSnapshot（DOM 变化轮询）。
  'expectNetworkSideEffect',
  'expectDomMutation',
] as const;

export type StepAction = (typeof STEP_ACTIONS)[number];

export const stepActionSchema = z.enum(STEP_ACTIONS);

/** 动作分组（沿用 v1 前端既有分组名，新增组只追加） */
export const ACTION_GROUPS = [
  '导航',
  '交互',
  '键盘鼠标',
  '断言',
  '等待',
  '网络',
  '对话框',
  '页面',
  '视口',
  '存储',
  '仿真',
  '取证',
  'API',
  '复用',
  // P0-1 追加：副作用断言组（expect.poll 没有官方 soft 形态，故不并入「断言」组，
  // 也就不会稀释「22 条断言一律支持 soft」这条既有门禁）
  '副作用',
] as const;

export type ActionGroup = (typeof ACTION_GROUPS)[number];

/** strictMode：显式声明 strict mode 处理方式（严格 / 取首个 / 取最后一个） */
export const STRICT_MODES = ['strict', 'first', 'last'] as const;
export type StrictMode = (typeof STRICT_MODES)[number];

/**
 * 时钟毫秒参数上限（plan §4.10）：365 天。
 * 为什么设上限：官方 fastForward/runFor 收 number（毫秒），但没人会「快进十年」；
 * 给一个明确上界既是契约边界，也能挡住把秒当毫秒传的常见误用（如 86400 想说 1 天，实际 86.4 秒）。
 */
export const CLOCK_MAX_MS = 31536000000;

/** 步骤可携带的字段名（与 step.ts 的 stepSchema 一一对应，单测会断言二者不漏） */
export const STEP_FIELD_NAMES = [
  // v1
  'value',
  'url',
  'key',
  'state',
  'fullPage',
  'width',
  'height',
  'timeoutMs',
  'exact',
  'semanticId',
  'args',
  'label',
  // v2
  'strictMode',
  'soft',
  'button',
  'clickCount',
  'delayMs',
  'files',
  'method',
  'headers',
  'body',
  'expectedStatus',
  'count',
  'routeAction',
  'routeStatus',
  'routeBody',
  'routeContentType',
  'eventType',
  'eventInit',
  'loadState',
  'colorScheme',
  'reducedMotion',
  'forcedColors',
  'media',
  'offline',
  'dialogAction',
  'tabIndex',
  'savePath',
  'path',
  'attachName',
  'contentType',
  'name',
  'x',
  'y',
  'targetTo',
  // P1 增量（plan §4.10 时钟族）：ISO 时间 / 毫秒 / 冻结开关
  'isoTime',
  'ms',
  'fixed',
  // P0-1 增量（plan §5 N3 副作用断言）：网络匹配模式 + 观察窗口
  'pattern',
  'withinMs',
] as const;

export type StepFieldName = (typeof STEP_FIELD_NAMES)[number];

/** 单个字段的约束（必填 / 枚举 / 长度 / 数值范围 / 格式 / 键名模式） */
export interface ActionFieldRule {
  readonly name: StepFieldName;
  readonly required?: boolean;
  readonly enumValues?: readonly string[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly min?: number;
  readonly max?: number;
  /**
   * absoluteUrl：必须是 http/https 绝对地址（含 {{列}} 变量时延到运行时校验）；
   * isoDateTime：必须是带时区偏移的 ISO-8601 时间（plan §4.10 时钟族）
   */
  readonly format?: 'absoluteUrl' | 'isoDateTime';
  /** 对象字段的键名模式（semantic.args 用） */
  readonly keyPattern?: RegExp;
  /** 中文提示，用于错误信息补充 */
  readonly note?: string;
}

/** 一条动作的完整元数据 */
export interface ActionMeta {
  readonly action: StepAction;
  /** 中文短名（UI 与你 describeStep 使用） */
  readonly label: string;
  readonly group: ActionGroup;
  /** target 是必填 / 可选 / 不接受 */
  readonly target: 'required' | 'optional' | 'none';
  /** target 的语义类别：元素定位器 / 页面 / 两者皆可 */
  readonly targetKind: 'locator' | 'page' | 'any';
  /** 动作专属字段约束（通用字段见 GENERIC_FIELD_RULES） */
  readonly fields: readonly ActionFieldRule[];
  /** 「至少给一个」的字段组（如 expectURL 的 url 或 value） */
  readonly requireAny?: readonly (readonly StepFieldName[])[];
  /** 条件必填（如 clockInstall 的 fixed=true 时必须给 isoTime）；缺省 = 无条件必填 */
  readonly requireWhen?: readonly ActionConditionalRequirement[];
  /** 官方 API 签名（必须真实存在，见 packages/contracts/src/parity.ts） */
  readonly official: string;
  /** 是否为断言动作（断言动作一律支持 soft） */
  readonly soft?: boolean;
}

/**
 * 条件必填规则（元数据驱动，不在 step.ts 里写动作专属 if）：
 * 当 `when` 字段等于 `equals` 时，`require` 里的字段必填。
 */
export interface ActionConditionalRequirement {
  readonly when: StepFieldName;
  readonly equals: string | number | boolean;
  readonly require: readonly StepFieldName[];
  /** 中文提示，用于错误信息补充 */
  readonly note?: string;
}

const f = (name: StepFieldName, extra: Omit<ActionFieldRule, 'name'> = {}): ActionFieldRule => ({ name, ...extra });

/** 所有动作都接受的通用字段（不属于具体动作语义，但同样做类型/范围校验） */
export const GENERIC_FIELD_RULES: readonly ActionFieldRule[] = [
  f('label', { maxLength: 200 }),
  f('timeoutMs', { min: 0, max: 120000 }),
  f('strictMode', { enumValues: STRICT_MODES }),
];

function meta(
  action: StepAction,
  label: string,
  group: ActionGroup,
  target: ActionMeta['target'],
  targetKind: ActionMeta['targetKind'],
  official: string,
  fields: readonly ActionFieldRule[] = [],
  extra: Pick<ActionMeta, 'requireAny' | 'requireWhen'> = {},
): ActionMeta {
  return { action, label, group, target, targetKind, official, fields, ...extra };
}

/** 断言动作统一：target 必填（locator 或 page）、支持 soft、统一 timeoutMs 约束 */
function assertion(
  action: StepAction,
  label: string,
  official: string,
  fields: readonly ActionFieldRule[] = [],
  options: { target?: ActionMeta['target']; targetKind?: ActionMeta['targetKind']; requireAny?: ActionMeta['requireAny'] } = {},
): ActionMeta {
  return {
    action,
    label,
    group: '断言',
    target: options.target ?? 'required',
    targetKind: options.targetKind ?? 'locator',
    official,
    fields: [f('soft'), ...fields],
    requireAny: options.requireAny,
    soft: true,
  };
}

/**
 * 动作表（唯一事实来源）。
 * 类型是 Record<StepAction, ActionMeta>：漏一个动作即编译失败。
 */
export const ACTION_META: Readonly<Record<StepAction, ActionMeta>> = {
  // ------------------------------------------------------------------ 导航
  goto: meta('goto', '打开网址', '导航', 'none', 'page', 'page.goto(url, options?)', [
    f('url', { required: true, minLength: 1, maxLength: 4096, format: 'absoluteUrl' }),
  ]),
  goBack: meta('goBack', '后退', '导航', 'optional', 'page', 'page.goBack(options?)'),
  goForward: meta('goForward', '前进', '导航', 'optional', 'page', 'page.goForward(options?)'),
  reload: meta('reload', '刷新页面', '导航', 'optional', 'page', 'page.reload(options?)'),

  // ------------------------------------------------------------------ 交互
  click: meta('click', '点击', '交互', 'required', 'locator', 'locator.click(options?)', [
    f('button', { enumValues: ['left', 'right', 'middle'] }),
    f('clickCount', { min: 1, max: 3 }),
  ]),
  dblclick: meta('dblclick', '双击', '交互', 'required', 'locator', 'locator.dblclick(options?)', [
    f('button', { enumValues: ['left', 'right', 'middle'] }),
  ]),
  rightclick: meta('rightclick', '右键点击', '交互', 'required', 'locator', "locator.click({ button: 'right' })"),
  fill: meta('fill', '填写', '交互', 'required', 'locator', 'locator.fill(value, options?)', [
    f('value', { required: true, minLength: 0, maxLength: 8192 }),
  ]),
  type: meta('type', '逐字输入', '交互', 'required', 'locator', 'locator.pressSequentially(text)', [
    f('value', { required: true, maxLength: 8192 }),
    f('delayMs', { min: 0, max: 5000 }),
  ]),
  clear: meta('clear', '清空输入框', '交互', 'required', 'locator', 'locator.clear()'),
  select: meta('select', '选择下拉项', '交互', 'required', 'locator', 'locator.selectOption(values)', [
    f('value', { required: true, maxLength: 8192, note: '多个值用英文逗号分隔，编译成数组' }),
  ]),
  check: meta('check', '勾选', '交互', 'required', 'locator', 'locator.check(options?)'),
  uncheck: meta('uncheck', '取消勾选', '交互', 'required', 'locator', 'locator.uncheck(options?)'),
  hover: meta('hover', '悬停', '交互', 'required', 'locator', 'locator.hover(options?)'),
  focus: meta('focus', '聚焦', '交互', 'required', 'locator', 'locator.focus()'),
  blur: meta('blur', '失焦', '交互', 'optional', 'locator', 'locator.blur()'),
  dragTo: meta('dragTo', '拖拽到目标', '交互', 'required', 'locator', 'locator.dragTo(target, options?)', [
    f('targetTo', { required: true, note: '拖拽终点定位器' }),
  ]),
  setInputFiles: meta('setInputFiles', '上传文件', '交互', 'required', 'locator', 'locator.setInputFiles(files)', [
    f('files', { required: true, minLength: 1, maxLength: 10, note: '文件路径数组，支持 {{列}} 变量' }),
  ]),
  dispatchEvent: meta('dispatchEvent', '派发 DOM 事件', '交互', 'required', 'locator', 'locator.dispatchEvent(type, eventInit?)', [
    f('eventType', { required: true, maxLength: 64 }),
    f('eventInit', { maxLength: 8192, note: 'JSON 字符串' }),
  ]),
  scrollIntoViewIfNeeded: meta('scrollIntoViewIfNeeded', '滚动到可见', '交互', 'required', 'locator', 'locator.scrollIntoViewIfNeeded(options?)'),

  // -------------------------------------------------------------- 键盘鼠标
  press: meta('press', '按键', '交互', 'optional', 'locator', 'locator.press(key) / page.keyboard.press(key)', [
    f('key', { required: true, minLength: 1, maxLength: 64 }),
    f('delayMs', { min: 0, max: 5000 }),
  ]),
  keyboardDown: meta('keyboardDown', '按下按键', '键盘鼠标', 'none', 'page', 'page.keyboard.down(key)', [
    f('key', { required: true, minLength: 1, maxLength: 64 }),
  ]),
  keyboardUp: meta('keyboardUp', '抬起按键', '键盘鼠标', 'none', 'page', 'page.keyboard.up(key)', [
    f('key', { required: true, minLength: 1, maxLength: 64 }),
  ]),
  mouseMove: meta('mouseMove', '移动鼠标', '键盘鼠标', 'none', 'page', 'page.mouse.move(x, y, options?)', [
    f('x', { required: true, min: 0, max: 10000 }),
    f('y', { required: true, min: 0, max: 10000 }),
  ]),
  mouseWheel: meta('mouseWheel', '滚轮', '键盘鼠标', 'none', 'page', 'page.mouse.wheel(deltaX, deltaY)', [
    f('x', { required: true, min: -10000, max: 10000 }),
    f('y', { required: true, min: -10000, max: 10000 }),
  ]),

  // ---------------------------------------------------------------- 断言 22
  expectVisible: assertion('expectVisible', '可见', 'expect(locator).toBeVisible()'),
  expectHidden: assertion('expectHidden', '隐藏', 'expect(locator).toBeHidden()'),
  expectText: assertion('expectText', '文本', 'expect(locator).toHaveText(text)', [
    f('value', { required: true, maxLength: 8192 }),
    f('exact'),
  ]),
  expectValue: assertion('expectValue', '输入值', 'expect(locator).toHaveValue(value)', [
    f('value', { required: true, maxLength: 8192 }),
  ]),
  expectURL: assertion('expectURL', '页面 URL', 'expect(page).toHaveURL(url)', [
    f('url', { maxLength: 4096, format: 'absoluteUrl' }),
    f('value', { maxLength: 4096 }),
  ], { target: 'optional', targetKind: 'page', requireAny: [['url', 'value']] }),
  expectTitle: assertion('expectTitle', '页面标题', 'expect(page).toHaveTitle(title)', [
    f('value', { required: true, maxLength: 4096 }),
  ], { target: 'optional', targetKind: 'page' }),
  expectAttached: assertion('expectAttached', '已挂载', 'expect(locator).toBeAttached()'),
  expectDetached: assertion('expectDetached', '已分离', 'expect(locator).toBeDetached()'),
  expectEnabled: assertion('expectEnabled', '可用', 'expect(locator).toBeEnabled()'),
  expectDisabled: assertion('expectDisabled', '禁用', 'expect(locator).toBeDisabled()'),
  expectEditable: assertion('expectEditable', '可编辑', 'expect(locator).toBeEditable()'),
  expectFocused: assertion('expectFocused', '已聚焦', 'expect(locator).toBeFocused()'),
  expectInViewport: assertion('expectInViewport', '在视口内', 'expect(locator).toBeInViewport()'),
  expectChecked: assertion('expectChecked', '已勾选', 'expect(locator).toBeChecked()'),
  expectUnchecked: assertion('expectUnchecked', '未勾选', 'expect(locator).not.toBeChecked()'),
  expectCount: assertion('expectCount', '元素数量', 'expect(locator).toHaveCount(count)', [
    f('count', { required: true, min: 0, max: 10000 }),
  ]),
  expectAttribute: assertion('expectAttribute', '属性值', 'expect(locator).toHaveAttribute(name, value)', [
    f('name', { required: true, minLength: 1, maxLength: 128 }),
    f('value', { required: true, maxLength: 8192 }),
  ]),
  expectCSS: assertion('expectCSS', 'CSS 属性', 'expect(locator).toHaveCSS(name, value)', [
    f('name', { required: true, minLength: 1, maxLength: 128 }),
    f('value', { required: true, maxLength: 1024 }),
  ]),
  expectClass: assertion('expectClass', 'class 包含', 'expect(locator).toHaveClass(value)', [
    f('value', { required: true, maxLength: 4096 }),
  ]),
  expectScreenshot: assertion('expectScreenshot', '截图基线', 'expect(locator).toHaveScreenshot()', [
    f('name', { maxLength: 200 }),
    f('fullPage'),
  ]),
  expectAriaSnapshot: assertion('expectAriaSnapshot', 'aria 快照', 'expect(locator).toMatchAriaSnapshot(yaml)', [
    f('value', { required: true, maxLength: 32768 }),
  ]),
  expectResponse: assertion('expectResponse', '接口响应', 'expect(response).toBeOK() / toHaveStatus(code)', [
    f('expectedStatus', { min: 100, max: 599 }),
  ], { target: 'none', targetKind: 'page' }),

  // ------------------------------------------------------------------ 等待
  waitFor: meta('waitFor', '等待元素状态', '等待', 'optional', 'locator', 'locator.waitFor(options?) / page.waitForSelector(selector)', [
    f('state', { enumValues: ['visible', 'hidden', 'attached', 'detached'] }),
  ]),
  waitForLoadState: meta('waitForLoadState', '等待加载状态', '等待', 'none', 'page', "page.waitForLoadState('load' | 'domcontentloaded' | 'networkidle')", [
    f('loadState', { enumValues: ['load', 'domcontentloaded', 'networkidle'] }),
  ]),
  waitForURL: meta('waitForURL', '等待 URL', '等待', 'none', 'page', 'page.waitForURL(url, options?)', [
    f('url', { required: true, maxLength: 4096, format: 'absoluteUrl' }),
  ]),
  waitForRequest: meta('waitForRequest', '等待请求', '等待', 'none', 'page', 'page.waitForRequest(urlOrPredicate)', [
    f('url', { required: true, maxLength: 4096 }),
  ]),
  waitForResponse: meta('waitForResponse', '等待响应', '等待', 'none', 'page', 'page.waitForResponse(urlOrPredicate)', [
    f('url', { required: true, maxLength: 4096 }),
    f('expectedStatus', { min: 100, max: 599 }),
  ]),
  waitForDownload: meta('waitForDownload', '等待下载', '等待', 'optional', 'page', "page.waitForEvent('download') + download.saveAs(path)", [
    f('savePath', { maxLength: 1024 }),
  ]),
  waitForTimeout: meta('waitForTimeout', '固定等待（慎用）', '等待', 'none', 'page', 'page.waitForTimeout(ms)', [
    f('timeoutMs', { required: true, min: 0, max: 120000 }),
  ]),

  // ------------------------------------------------------------------ 网络
  route: meta('route', '拦截网络请求', '网络', 'none', 'page', 'page.route(url, handler)', [
    f('url', { required: true, maxLength: 2048 }),
    f('routeAction', { required: true, enumValues: ['fulfill', 'abort', 'continue', 'fallback'] }),
    f('routeStatus', { min: 100, max: 599 }),
    f('routeBody', { maxLength: 65536 }),
    f('routeContentType', { maxLength: 128 }),
  ]),
  unroute: meta('unroute', '取消网络拦截', '网络', 'none', 'page', 'page.unroute(url?)', [
    f('url', { maxLength: 2048 }),
  ]),

  // ---------------------------------------------------------------- 对话框
  dialogHandle: meta('dialogHandle', '处理对话框', '对话框', 'none', 'page', "page.once('dialog', dialog => dialog.accept()/dismiss())", [
    f('dialogAction', { required: true, enumValues: ['accept', 'dismiss'] }),
    f('value', { maxLength: 4096, note: 'accept 时可填 prompt 文本' }),
  ]),

  // ------------------------------------------------------------------ 页面
  newPage: meta('newPage', '新建标签页', '页面', 'none', 'page', 'context.newPage()'),
  switchPage: meta('switchPage', '切换标签页', '页面', 'none', 'page', 'context.pages()[index]', [
    f('tabIndex', { required: true, min: 0, max: 20 }),
  ]),
  closePage: meta('closePage', '关闭标签页', '页面', 'none', 'page', 'page.close()'),
  setViewport: meta('setViewport', '设置视口', '视口', 'none', 'page', 'page.setViewportSize({ width, height })', [
    f('width', { required: true, min: 100, max: 4096 }),
    f('height', { required: true, min: 100, max: 4096 }),
  ]),

  // ------------------------------------------------------------------ 存储
  storageSave: meta('storageSave', '保存存储状态', '存储', 'none', 'page', 'context.storageState({ path })', [
    f('path', { required: true, maxLength: 1024 }),
  ]),
  storageLoad: meta('storageLoad', '加载存储状态', '存储', 'none', 'page', 'browser.newContext({ storageState: path })', [
    f('path', { required: true, maxLength: 1024 }),
  ]),
  cookiesClear: meta('cookiesClear', '清空 Cookie', '存储', 'none', 'page', 'context.clearCookies()'),

  // ------------------------------------------------------------------ 仿真
  emulateMedia: meta('emulateMedia', '媒体/配色仿真', '仿真', 'none', 'page', 'page.emulateMedia({ media, colorScheme, reducedMotion, forcedColors })', [
    f('media', { enumValues: ['screen', 'print'] }),
    f('colorScheme', { enumValues: ['light', 'dark', 'no-preference'] }),
    f('reducedMotion', { enumValues: ['reduce', 'no-preference'] }),
    f('forcedColors', { enumValues: ['active', 'none'] }),
  ]),
  setOffline: meta('setOffline', '离线模式', '仿真', 'none', 'page', 'context.setOffline(offline)', [
    f('offline', { required: true }),
  ]),

  // ------------------------------------------------------------------ 取证
  // v1 语义冻结：screenshot 一律是整页截图（target 即便传了也不参与编译），官方签名只写 page.screenshot
  screenshot: meta('screenshot', '截图', '取证', 'optional', 'any', 'page.screenshot(options?)', [
    f('fullPage'),
    f('path', { maxLength: 1024 }),
    f('name', { maxLength: 200 }),
  ]),
  // 元素截图：target 必填（locator.screenshot）；fullPage 官方无此选项，automation 会告警 ELEMENT_SCREENSHOT_FULLPAGE_IGNORED 并忽略
  elementScreenshot: meta('elementScreenshot', '元素截图', '取证', 'required', 'locator', 'locator.screenshot(options?)', [
    f('fullPage', { note: '官方 locator.screenshot 无此选项：automation 告警忽略' }),
  ]),
  attach: meta('attach', '附加产物', '取证', 'none', 'page', 'testInfo.attach(name, { body | path, contentType })', [
    f('attachName', { required: true, minLength: 1, maxLength: 200 }),
    f('path', { maxLength: 1024 }),
    f('contentType', { maxLength: 128 }),
    f('value', { maxLength: 65536, note: '内联文本内容（与 path 二选一）' }),
  ], { requireAny: [['path', 'value']] }),
  ariaSnapshot: meta('ariaSnapshot', 'aria 快照', '取证', 'optional', 'any', 'locator.ariaSnapshot() / page.ariaSnapshot()', [
    f('path', { maxLength: 1024 }),
    f('name', { maxLength: 200 }),
  ]),
  pdf: meta('pdf', '导出 PDF', '取证', 'none', 'page', 'page.pdf(options?)', [
    f('path', { maxLength: 1024 }),
    f('fullPage'),
  ]),

  // ------------------------------------------------------------------- API
  apiRequest: meta('apiRequest', '发接口请求', 'API', 'none', 'page', 'request.fetch(url, { method, headers, data })', [
    f('method', { required: true, enumValues: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] }),
    f('url', { required: true, maxLength: 4096 }),
    f('headers'),
    f('body', { maxLength: 65536 }),
    f('expectedStatus', { min: 100, max: 599 }),
  ]),

  // ------------------------------------------------------------------ 复用
  semantic: meta('semantic', '业务语义', '复用', 'none', 'page', 'test.step(title, body)（业务语义内联为嵌套步骤，不新增官方 API）', [
    f('semanticId', { required: true, minLength: 1, maxLength: 160 }),
    f('args', { keyPattern: /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, note: '实参映射：键为安全标识符，值可含 {{列}}' }),
  ]),
  // ------------------------------------------------------- 时钟（plan §4.10）
  // 官方 page.clock 只收 ISO 时间 / 毫秒；这里刻意不开放收函数的那部分 API（clock.setSystemTime(Date) 之类）。
  clockInstall: meta('clockInstall', '安装页面时钟', '仿真', 'none', 'page', 'page.clock.install({ time }) / page.clock.setFixedTime(time)', [
    f('isoTime', { maxLength: 64, format: 'isoDateTime', note: '可选：起算时间（ISO-8601，带 Z 或 ±HH:MM）；缺省=安装后从当前时间开始走' }),
    f('fixed', { note: 'true=时间冻结在 isoTime（等价官方 setFixedTime），此时 isoTime 必填' }),
  ], { requireWhen: [{ when: 'fixed', equals: true, require: ['isoTime'], note: '固定时间必须给 isoTime' }] }),
  clockFastForward: meta('clockFastForward', '快进时钟', '仿真', 'none', 'page', 'page.clock.fastForward(ms)', [
    f('ms', { required: true, min: 0, max: CLOCK_MAX_MS, note: '毫秒，0..365 天；只收数字，不收函数或 "30:00" 这类字符串时长' }),
  ]),
  clockRunFor: meta('clockRunFor', '推进时钟（触发定时器）', '仿真', 'none', 'page', 'page.clock.runFor(ms)', [
    f('ms', { required: true, min: 0, max: CLOCK_MAX_MS, note: '毫秒，0..365 天；推进并触发期间到点的定时器' }),
  ]),
  clockPauseAt: meta('clockPauseAt', '暂停在指定时间', '仿真', 'none', 'page', 'page.clock.pauseAt(time)', [
    f('isoTime', { required: true, maxLength: 64, format: 'isoDateTime', note: 'ISO-8601，带 Z 或 ±HH:MM 偏移' }),
  ]),
  clockResume: meta('clockResume', '恢复时钟', '仿真', 'none', 'page', 'page.clock.resume()'),

  // ------------------------------------------------- 坐标与触屏（plan §5 N4）
  // 案例 E 的直接修复：官方 page.mouse.click(x, y, options) 是**页面坐标**点击，与 locator.click
  // （按元素中心点）不是同一能力 —— 前者能点「没有定位器可用的画布 / 热区 / 坐标手势」。
  mouseClick: meta('mouseClick', '坐标点击', '键盘鼠标', 'none', 'page', 'page.mouse.click(x, y, options?)', [
    f('x', { required: true, min: 0, max: 10000, note: '视口坐标（CSS 像素，页面左上角为原点）' }),
    f('y', { required: true, min: 0, max: 10000, note: '视口坐标（CSS 像素，页面左上角为原点）' }),
    f('button', { enumValues: ['left', 'right', 'middle'] }),
    f('clickCount', { min: 1, max: 3, note: '2 = 同一坐标连按两次（等价官方 page.mouse.dblclick(x, y)）' }),
    f('delayMs', { min: 0, max: 5000, note: '按下与抬起之间的毫秒间隔（官方 click 的 delay）' }),
  ]),
  // 官方 Mouse.down/up **不收坐标**（在「当前」指针位置按下/抬起），所以 x/y 是框架的「先移过去」语义：
  // 编译成 page.mouse.move(x, y) 紧跟 page.mouse.down/up —— 坐标对用户显式，且不虚构官方签名。
  mouseDown: meta('mouseDown', '按下鼠标', '键盘鼠标', 'none', 'page', 'page.mouse.down(options?)', [
    f('x', { required: true, min: 0, max: 10000, note: '先 page.mouse.move(x, y) 再按下（官方 down 本身不收坐标）' }),
    f('y', { required: true, min: 0, max: 10000, note: '先 page.mouse.move(x, y) 再按下（官方 down 本身不收坐标）' }),
    f('button', { enumValues: ['left', 'right', 'middle'] }),
  ]),
  mouseUp: meta('mouseUp', '抬起鼠标', '键盘鼠标', 'none', 'page', 'page.mouse.up(options?)', [
    f('x', { required: true, min: 0, max: 10000, note: '先 page.mouse.move(x, y) 再抬起（官方 up 本身不收坐标）' }),
    f('y', { required: true, min: 0, max: 10000, note: '先 page.mouse.move(x, y) 再抬起（官方 up 本身不收坐标）' }),
    f('button', { enumValues: ['left', 'right', 'middle'] }),
  ]),
  // 触屏（附录 B 第 3 条：Touchscreen.tap / Page.touchscreen 从 code-only 迁出）。
  // **依赖**：官方 page.touchscreen.tap(x, y) 要求 context 以 hasTouch: true 创建
  // （用例 config.use.hasTouch 或项目 use），否则运行期直接抛 "hasTouch must be enabled"。
  // 编译期不能改写用例配置，故 automation 编译时固定发 TOUCH_REQUIRES_HASTOUCH 告警把依赖说清楚。
  tap: meta('tap', '坐标轻点（触屏）', '键盘鼠标', 'none', 'page', 'page.touchscreen.tap(x, y)', [
    f('x', { required: true, min: 0, max: 10000, note: '需 context hasTouch: true（官方要求；未开启会抛错）' }),
    f('y', { required: true, min: 0, max: 10000, note: '需 context hasTouch: true（官方要求；未开启会抛错）' }),
  ]),
  // 元素轻点（附录 B 第 4 条：Locator.tap 从 code-only 迁出）。
  // **依赖**：官方 locator.tap(options?) 同样要求 context hasTouch: true（与 tap 同一前置条件，
  // 见上方说明与 automation 的 TOUCH_REQUIRES_HASTOUCH 告警）。
  locatorTap: meta('locatorTap', '元素轻点（触屏）', '交互', 'required', 'locator', 'locator.tap(options?)'),

  // --------------------------------------------- 副作用断言（plan §5 N3）
  // 为什么单列一组：这两条是「交互之后必须发生什么」的断言，但没有软断言形态
  //（官方 expect.poll 不在 expect.soft 上），因此不进「断言」组，也不破坏「断言一律支持 soft」门禁。
  //
  // 语义：交互后在 withinMs 内必须出现匹配 pattern 的请求，否则**断言失败**并给出中文原因
  //（含 pattern、withinMs 与实测观察到的最近请求）—— 不是裸 waitForTimeout，也不是含糊的超时。
  expectNetworkSideEffect: meta(
    'expectNetworkSideEffect',
    '网络副作用断言',
    '副作用',
    'none',
    'page',
    'page.waitForRequest(urlOrPredicate, options?)',
    [
      f('pattern', { required: true, minLength: 1, maxLength: 4096, note: 'URL 匹配模式（glob 或完整 URL，可含 {{列}} 变量）' }),
      f('withinMs', { required: true, min: 0, max: 120000, note: '观察窗口毫秒；超时转成可读断言失败（含最近请求）' }),
    ],
  ),
  // 语义：用 expect.poll 轮询目标的 ariaSnapshot，要求 withinMs 内发生变化；超时给出
  //「未观察到 DOM 变化」+ 目标定位表达式 + 当前快照片段，而不是只说一句超时。
  expectDomMutation: meta(
    'expectDomMutation',
    'DOM 变化断言',
    '副作用',
    'required',
    'locator',
    'expect.poll(async () => locator.ariaSnapshot(), { timeout })',
    [
      f('withinMs', { required: true, min: 0, max: 120000, note: '观察窗口毫秒（expect.poll 的 timeout）' }),
    ],
  ),
};

/** 22 条断言动作（顺序与 STEP_ACTIONS 内一致；单测断言恰好 22 条且都支持 soft） */
export const ASSERTION_ACTIONS = STEP_ACTIONS.filter((action) => ACTION_META[action].group === '断言');

/** 取动作元数据（未知动作返回 undefined，由调用方报 INVALID_STEP） */
export function getActionMeta(action: string): ActionMeta | undefined {
  return (ACTION_META as Readonly<Record<string, ActionMeta>>)[action];
}

/** 按分组列出动作（前端动作选择器 / 文档直接复用） */
export function listActionsByGroup(group: ActionGroup): readonly StepAction[] {
  return STEP_ACTIONS.filter((action) => ACTION_META[action].group === group);
}
