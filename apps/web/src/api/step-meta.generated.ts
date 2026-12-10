/**
 * 前端步骤/定位器元数据（**生成物，请勿手工修改**）。
 *
 * 生成器：scripts/gen-web-step-meta.mjs（数据来源 packages/contracts/src/actions.ts + target.ts）。
 * 重新生成：node scripts/gen-web-step-meta.mjs
 * 一致性门禁：src/api/step-meta.generated.test.ts 会重跑生成器 --check 比对，手改必红。
 */

export const STEP_META_GENERATED_FROM = "packages/contracts/src/actions.ts + target.ts";

/** 元数据指纹（sha256）：contracts 动作/定位器元数据变化即变化 */
export const STEP_META_FINGERPRINT = "sha256:be2d6bcade7693a50cc4480bf367d2875e8a170be7c2488f43e9a2b58c5c4749";

/** v1 的 18 个动作（顺序冻结，是 STEP_ACTIONS 的前缀） */
export const STEP_ACTIONS_V1 = [
  "goto",
  "click",
  "dblclick",
  "fill",
  "press",
  "select",
  "check",
  "uncheck",
  "hover",
  "waitFor",
  "expectVisible",
  "expectText",
  "expectValue",
  "expectURL",
  "expectTitle",
  "screenshot",
  "setViewport",
  "semantic",
] as const;

/** 全量动作（v1 18 个在前，其后为 v2 增量） */
export const STEP_ACTIONS = [
  "goto",
  "click",
  "dblclick",
  "fill",
  "press",
  "select",
  "check",
  "uncheck",
  "hover",
  "waitFor",
  "expectVisible",
  "expectText",
  "expectValue",
  "expectURL",
  "expectTitle",
  "screenshot",
  "setViewport",
  "semantic",
  "goBack",
  "goForward",
  "reload",
  "rightclick",
  "type",
  "clear",
  "focus",
  "blur",
  "dragTo",
  "setInputFiles",
  "dispatchEvent",
  "scrollIntoViewIfNeeded",
  "keyboardDown",
  "keyboardUp",
  "mouseMove",
  "mouseWheel",
  "expectHidden",
  "expectAttached",
  "expectDetached",
  "expectEnabled",
  "expectDisabled",
  "expectEditable",
  "expectFocused",
  "expectInViewport",
  "expectChecked",
  "expectUnchecked",
  "expectCount",
  "expectAttribute",
  "expectCSS",
  "expectClass",
  "expectScreenshot",
  "expectAriaSnapshot",
  "expectResponse",
  "waitForLoadState",
  "waitForURL",
  "waitForRequest",
  "waitForResponse",
  "waitForDownload",
  "waitForTimeout",
  "route",
  "unroute",
  "dialogHandle",
  "newPage",
  "switchPage",
  "closePage",
  "storageSave",
  "storageLoad",
  "cookiesClear",
  "emulateMedia",
  "setOffline",
  "attach",
  "ariaSnapshot",
  "pdf",
  "apiRequest",
  "elementScreenshot",
  "clockInstall",
  "clockFastForward",
  "clockRunFor",
  "clockPauseAt",
  "clockResume",
  "mouseClick",
  "mouseDown",
  "mouseUp",
  "tap",
  "locatorTap",
  "expectNetworkSideEffect",
  "expectDomMutation",
] as const;

/** 动作分组（与 contracts 一致） */
export const ACTION_GROUPS = [
  "导航",
  "交互",
  "键盘鼠标",
  "断言",
  "等待",
  "网络",
  "对话框",
  "页面",
  "视口",
  "存储",
  "仿真",
  "取证",
  "API",
  "复用",
  "副作用",
] as const;

/** strictMode 取值 */
export const STRICT_MODES = [
  "strict",
  "first",
  "last",
] as const;

/** 步骤可携带的字段名 */
export const STEP_FIELD_NAMES = [
  "value",
  "url",
  "key",
  "state",
  "fullPage",
  "width",
  "height",
  "timeoutMs",
  "exact",
  "semanticId",
  "args",
  "label",
  "strictMode",
  "soft",
  "button",
  "clickCount",
  "delayMs",
  "files",
  "method",
  "headers",
  "body",
  "expectedStatus",
  "count",
  "routeAction",
  "routeStatus",
  "routeBody",
  "routeContentType",
  "eventType",
  "eventInit",
  "loadState",
  "colorScheme",
  "reducedMotion",
  "forcedColors",
  "media",
  "offline",
  "dialogAction",
  "tabIndex",
  "savePath",
  "path",
  "attachName",
  "contentType",
  "name",
  "x",
  "y",
  "targetTo",
  "isoTime",
  "ms",
  "fixed",
  "pattern",
  "withinMs",
] as const;

/** v1 的 8 个定位族 */
export const TARGET_BY_V1 = [
  "role",
  "testId",
  "label",
  "placeholder",
  "text",
  "alt",
  "title",
  "css",
] as const;

/** 全量定位族（v1 八族在前） */
export const TARGET_BY = [
  "role",
  "testId",
  "label",
  "placeholder",
  "text",
  "alt",
  "title",
  "css",
  "xpath",
  "page",
  "frame",
  "pipeline",
] as const;

/** pipeline 算子（与官方 Locator/FrameLocator 方法对应） */
export const TARGET_OPS = [
  "nth",
  "first",
  "last",
  "filter",
  "and",
  "or",
  "child",
  "frame",
] as const;

/** role 定位的布尔状态筛选 */
export const ROLE_STATE_FLAGS = [
  "checked",
  "disabled",
  "expanded",
  "includeHidden",
  "pressed",
  "selected",
] as const;

/** 单个 pipeline 最多算子数 */
export const PIPELINE_MAX_OPS = 8;
/** pipeline 最大嵌套层数 */
export const PIPELINE_MAX_DEPTH = 4;

/** 动作 id（与 contracts 的 StepAction 同源） */
export type WebStepAction = (typeof STEP_ACTIONS)[number];
/** 动作分组 */
export type WebActionGroup = (typeof ACTION_GROUPS)[number];
/** 定位器族（v1 八族 + v2 的 xpath/page/frame/pipeline） */
export type WebTargetBy = (typeof TARGET_BY)[number];
/** 管道算子 */
export type WebTargetOp = (typeof TARGET_OPS)[number];
/** 步骤字段名 */
export type WebStepFieldName = (typeof STEP_FIELD_NAMES)[number];
/** strictMode 取值 */
export type WebStrictMode = (typeof STRICT_MODES)[number];

/** 一条字段约束（contracts ActionFieldRule 的纯数据投影） */
export interface WebActionFieldRule {
  readonly name: WebStepFieldName;
  readonly required?: boolean;
  readonly enumValues?: readonly string[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly min?: number;
  readonly max?: number;
  readonly format?: 'absoluteUrl' | 'isoDateTime';
  /** 对象字段的键名模式（正则源码；semantic.args 用） */
  readonly keyPattern?: string;
  readonly note?: string;
}

/** 一条动作的完整元数据（UI 与前端校验共用） */
export interface WebActionMeta {
  readonly action: WebStepAction;
  readonly label: string;
  readonly group: WebActionGroup;
  readonly target: 'required' | 'optional' | 'none';
  readonly targetKind: 'locator' | 'page' | 'any';
  /** 官方 API 签名（与 contracts 一致，UI 直接展示） */
  readonly official: string;
  /** 断言动作支持 soft（软断言） */
  readonly soft?: boolean;
  readonly fields: readonly WebActionFieldRule[];
  /** 「至少给一个」的字段组 */
  readonly requireAny?: readonly (readonly WebStepFieldName[])[];
}

/** 所有动作都接受的通用字段 */
export const GENERIC_FIELD_RULES: readonly WebActionFieldRule[] = [
  { name: "label", maxLength: 200 },
  { name: "timeoutMs", min: 0, max: 120000 },
  { name: "strictMode", enumValues: ["strict", "first", "last"] },
];

export const ACTION_META: Readonly<Record<WebStepAction, WebActionMeta>> = {
  // ── 导航 ────────────────────────
  goto: {
    action: "goto",
    label: "打开网址",
    group: "导航",
    target: "none",
    targetKind: "page",
    official: "page.goto(url, options?)",
    fields: [
      { name: "url", required: true, minLength: 1, maxLength: 4096, format: "absoluteUrl" },
    ],
  },
  // ── 交互 ────────────────────────
  click: {
    action: "click",
    label: "点击",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.click(options?)",
    fields: [
      { name: "button", enumValues: ["left", "right", "middle"] },
      { name: "clickCount", min: 1, max: 3 },
    ],
  },
  dblclick: {
    action: "dblclick",
    label: "双击",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.dblclick(options?)",
    fields: [
      { name: "button", enumValues: ["left", "right", "middle"] },
    ],
  },
  fill: {
    action: "fill",
    label: "填写",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.fill(value, options?)",
    fields: [
      { name: "value", required: true, minLength: 0, maxLength: 8192 },
    ],
  },
  press: {
    action: "press",
    label: "按键",
    group: "交互",
    target: "optional",
    targetKind: "locator",
    official: "locator.press(key) / page.keyboard.press(key)",
    fields: [
      { name: "key", required: true, minLength: 1, maxLength: 64 },
      { name: "delayMs", min: 0, max: 5000 },
    ],
  },
  select: {
    action: "select",
    label: "选择下拉项",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.selectOption(values)",
    fields: [
      { name: "value", required: true, maxLength: 8192, note: "多个值用英文逗号分隔，编译成数组" },
    ],
  },
  check: {
    action: "check",
    label: "勾选",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.check(options?)",
    fields: [],
  },
  uncheck: {
    action: "uncheck",
    label: "取消勾选",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.uncheck(options?)",
    fields: [],
  },
  hover: {
    action: "hover",
    label: "悬停",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.hover(options?)",
    fields: [],
  },
  // ── 等待 ────────────────────────
  waitFor: {
    action: "waitFor",
    label: "等待元素状态",
    group: "等待",
    target: "optional",
    targetKind: "locator",
    official: "locator.waitFor(options?) / page.waitForSelector(selector)",
    fields: [
      { name: "state", enumValues: ["visible", "hidden", "attached", "detached"] },
    ],
  },
  // ── 断言 ────────────────────────
  expectVisible: {
    action: "expectVisible",
    label: "可见",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeVisible()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectText: {
    action: "expectText",
    label: "文本",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toHaveText(text)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "value", required: true, maxLength: 8192 },
      { name: "exact" },
    ],
  },
  expectValue: {
    action: "expectValue",
    label: "输入值",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toHaveValue(value)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "value", required: true, maxLength: 8192 },
    ],
  },
  expectURL: {
    action: "expectURL",
    label: "页面 URL",
    group: "断言",
    target: "optional",
    targetKind: "page",
    official: "expect(page).toHaveURL(url)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "url", maxLength: 4096, format: "absoluteUrl" },
      { name: "value", maxLength: 4096 },
    ],
    requireAny: [
      ["url", "value"],
    ],
  },
  expectTitle: {
    action: "expectTitle",
    label: "页面标题",
    group: "断言",
    target: "optional",
    targetKind: "page",
    official: "expect(page).toHaveTitle(title)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "value", required: true, maxLength: 4096 },
    ],
  },
  // ── 取证 ────────────────────────
  screenshot: {
    action: "screenshot",
    label: "截图",
    group: "取证",
    target: "optional",
    targetKind: "any",
    official: "page.screenshot(options?)",
    fields: [
      { name: "fullPage" },
      { name: "path", maxLength: 1024 },
      { name: "name", maxLength: 200 },
    ],
  },
  // ── 视口 ────────────────────────
  setViewport: {
    action: "setViewport",
    label: "设置视口",
    group: "视口",
    target: "none",
    targetKind: "page",
    official: "page.setViewportSize({ width, height })",
    fields: [
      { name: "width", required: true, min: 100, max: 4096 },
      { name: "height", required: true, min: 100, max: 4096 },
    ],
  },
  // ── 复用 ────────────────────────
  semantic: {
    action: "semantic",
    label: "业务语义",
    group: "复用",
    target: "none",
    targetKind: "page",
    official: "test.step(title, body)（业务语义内联为嵌套步骤，不新增官方 API）",
    fields: [
      { name: "semanticId", required: true, minLength: 1, maxLength: 160 },
      { name: "args", keyPattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$", note: "实参映射：键为安全标识符，值可含 {{列}}" },
    ],
  },
  // ── 导航 ────────────────────────
  goBack: {
    action: "goBack",
    label: "后退",
    group: "导航",
    target: "optional",
    targetKind: "page",
    official: "page.goBack(options?)",
    fields: [],
  },
  goForward: {
    action: "goForward",
    label: "前进",
    group: "导航",
    target: "optional",
    targetKind: "page",
    official: "page.goForward(options?)",
    fields: [],
  },
  reload: {
    action: "reload",
    label: "刷新页面",
    group: "导航",
    target: "optional",
    targetKind: "page",
    official: "page.reload(options?)",
    fields: [],
  },
  // ── 交互 ────────────────────────
  rightclick: {
    action: "rightclick",
    label: "右键点击",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.click({ button: 'right' })",
    fields: [],
  },
  type: {
    action: "type",
    label: "逐字输入",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.pressSequentially(text)",
    fields: [
      { name: "value", required: true, maxLength: 8192 },
      { name: "delayMs", min: 0, max: 5000 },
    ],
  },
  clear: {
    action: "clear",
    label: "清空输入框",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.clear()",
    fields: [],
  },
  focus: {
    action: "focus",
    label: "聚焦",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.focus()",
    fields: [],
  },
  blur: {
    action: "blur",
    label: "失焦",
    group: "交互",
    target: "optional",
    targetKind: "locator",
    official: "locator.blur()",
    fields: [],
  },
  dragTo: {
    action: "dragTo",
    label: "拖拽到目标",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.dragTo(target, options?)",
    fields: [
      { name: "targetTo", required: true, note: "拖拽终点定位器" },
    ],
  },
  setInputFiles: {
    action: "setInputFiles",
    label: "上传文件",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.setInputFiles(files)",
    fields: [
      { name: "files", required: true, minLength: 1, maxLength: 10, note: "文件路径数组，支持 {{列}} 变量" },
    ],
  },
  dispatchEvent: {
    action: "dispatchEvent",
    label: "派发 DOM 事件",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.dispatchEvent(type, eventInit?)",
    fields: [
      { name: "eventType", required: true, maxLength: 64 },
      { name: "eventInit", maxLength: 8192, note: "JSON 字符串" },
    ],
  },
  scrollIntoViewIfNeeded: {
    action: "scrollIntoViewIfNeeded",
    label: "滚动到可见",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.scrollIntoViewIfNeeded(options?)",
    fields: [],
  },
  // ── 键盘鼠标 ────────────────────
  keyboardDown: {
    action: "keyboardDown",
    label: "按下按键",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.keyboard.down(key)",
    fields: [
      { name: "key", required: true, minLength: 1, maxLength: 64 },
    ],
  },
  keyboardUp: {
    action: "keyboardUp",
    label: "抬起按键",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.keyboard.up(key)",
    fields: [
      { name: "key", required: true, minLength: 1, maxLength: 64 },
    ],
  },
  mouseMove: {
    action: "mouseMove",
    label: "移动鼠标",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.mouse.move(x, y, options?)",
    fields: [
      { name: "x", required: true, min: 0, max: 10000 },
      { name: "y", required: true, min: 0, max: 10000 },
    ],
  },
  mouseWheel: {
    action: "mouseWheel",
    label: "滚轮",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.mouse.wheel(deltaX, deltaY)",
    fields: [
      { name: "x", required: true, min: -10000, max: 10000 },
      { name: "y", required: true, min: -10000, max: 10000 },
    ],
  },
  // ── 断言 ────────────────────────
  expectHidden: {
    action: "expectHidden",
    label: "隐藏",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeHidden()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectAttached: {
    action: "expectAttached",
    label: "已挂载",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeAttached()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectDetached: {
    action: "expectDetached",
    label: "已分离",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeDetached()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectEnabled: {
    action: "expectEnabled",
    label: "可用",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeEnabled()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectDisabled: {
    action: "expectDisabled",
    label: "禁用",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeDisabled()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectEditable: {
    action: "expectEditable",
    label: "可编辑",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeEditable()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectFocused: {
    action: "expectFocused",
    label: "已聚焦",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeFocused()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectInViewport: {
    action: "expectInViewport",
    label: "在视口内",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeInViewport()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectChecked: {
    action: "expectChecked",
    label: "已勾选",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toBeChecked()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectUnchecked: {
    action: "expectUnchecked",
    label: "未勾选",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).not.toBeChecked()",
    soft: true,
    fields: [
      { name: "soft" },
    ],
  },
  expectCount: {
    action: "expectCount",
    label: "元素数量",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toHaveCount(count)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "count", required: true, min: 0, max: 10000 },
    ],
  },
  expectAttribute: {
    action: "expectAttribute",
    label: "属性值",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toHaveAttribute(name, value)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "name", required: true, minLength: 1, maxLength: 128 },
      { name: "value", required: true, maxLength: 8192 },
    ],
  },
  expectCSS: {
    action: "expectCSS",
    label: "CSS 属性",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toHaveCSS(name, value)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "name", required: true, minLength: 1, maxLength: 128 },
      { name: "value", required: true, maxLength: 1024 },
    ],
  },
  expectClass: {
    action: "expectClass",
    label: "class 包含",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toHaveClass(value)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "value", required: true, maxLength: 4096 },
    ],
  },
  expectScreenshot: {
    action: "expectScreenshot",
    label: "截图基线",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toHaveScreenshot()",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "name", maxLength: 200 },
      { name: "fullPage" },
    ],
  },
  expectAriaSnapshot: {
    action: "expectAriaSnapshot",
    label: "aria 快照",
    group: "断言",
    target: "required",
    targetKind: "locator",
    official: "expect(locator).toMatchAriaSnapshot(yaml)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "value", required: true, maxLength: 32768 },
    ],
  },
  expectResponse: {
    action: "expectResponse",
    label: "接口响应",
    group: "断言",
    target: "none",
    targetKind: "page",
    official: "expect(response).toBeOK() / toHaveStatus(code)",
    soft: true,
    fields: [
      { name: "soft" },
      { name: "expectedStatus", min: 100, max: 599 },
    ],
  },
  // ── 等待 ────────────────────────
  waitForLoadState: {
    action: "waitForLoadState",
    label: "等待加载状态",
    group: "等待",
    target: "none",
    targetKind: "page",
    official: "page.waitForLoadState('load' | 'domcontentloaded' | 'networkidle')",
    fields: [
      { name: "loadState", enumValues: ["load", "domcontentloaded", "networkidle"] },
    ],
  },
  waitForURL: {
    action: "waitForURL",
    label: "等待 URL",
    group: "等待",
    target: "none",
    targetKind: "page",
    official: "page.waitForURL(url, options?)",
    fields: [
      { name: "url", required: true, maxLength: 4096, format: "absoluteUrl" },
    ],
  },
  waitForRequest: {
    action: "waitForRequest",
    label: "等待请求",
    group: "等待",
    target: "none",
    targetKind: "page",
    official: "page.waitForRequest(urlOrPredicate)",
    fields: [
      { name: "url", required: true, maxLength: 4096 },
    ],
  },
  waitForResponse: {
    action: "waitForResponse",
    label: "等待响应",
    group: "等待",
    target: "none",
    targetKind: "page",
    official: "page.waitForResponse(urlOrPredicate)",
    fields: [
      { name: "url", required: true, maxLength: 4096 },
      { name: "expectedStatus", min: 100, max: 599 },
    ],
  },
  waitForDownload: {
    action: "waitForDownload",
    label: "等待下载",
    group: "等待",
    target: "optional",
    targetKind: "page",
    official: "page.waitForEvent('download') + download.saveAs(path)",
    fields: [
      { name: "savePath", maxLength: 1024 },
    ],
  },
  waitForTimeout: {
    action: "waitForTimeout",
    label: "固定等待（慎用）",
    group: "等待",
    target: "none",
    targetKind: "page",
    official: "page.waitForTimeout(ms)",
    fields: [
      { name: "timeoutMs", required: true, min: 0, max: 120000 },
    ],
  },
  // ── 网络 ────────────────────────
  route: {
    action: "route",
    label: "拦截网络请求",
    group: "网络",
    target: "none",
    targetKind: "page",
    official: "page.route(url, handler)",
    fields: [
      { name: "url", required: true, maxLength: 2048 },
      { name: "routeAction", required: true, enumValues: ["fulfill", "abort", "continue", "fallback"] },
      { name: "routeStatus", min: 100, max: 599 },
      { name: "routeBody", maxLength: 65536 },
      { name: "routeContentType", maxLength: 128 },
    ],
  },
  unroute: {
    action: "unroute",
    label: "取消网络拦截",
    group: "网络",
    target: "none",
    targetKind: "page",
    official: "page.unroute(url?)",
    fields: [
      { name: "url", maxLength: 2048 },
    ],
  },
  // ── 对话框 ──────────────────────
  dialogHandle: {
    action: "dialogHandle",
    label: "处理对话框",
    group: "对话框",
    target: "none",
    targetKind: "page",
    official: "page.once('dialog', dialog => dialog.accept()/dismiss())",
    fields: [
      { name: "dialogAction", required: true, enumValues: ["accept", "dismiss"] },
      { name: "value", maxLength: 4096, note: "accept 时可填 prompt 文本" },
    ],
  },
  // ── 页面 ────────────────────────
  newPage: {
    action: "newPage",
    label: "新建标签页",
    group: "页面",
    target: "none",
    targetKind: "page",
    official: "context.newPage()",
    fields: [],
  },
  switchPage: {
    action: "switchPage",
    label: "切换标签页",
    group: "页面",
    target: "none",
    targetKind: "page",
    official: "context.pages()[index]",
    fields: [
      { name: "tabIndex", required: true, min: 0, max: 20 },
    ],
  },
  closePage: {
    action: "closePage",
    label: "关闭标签页",
    group: "页面",
    target: "none",
    targetKind: "page",
    official: "page.close()",
    fields: [],
  },
  // ── 存储 ────────────────────────
  storageSave: {
    action: "storageSave",
    label: "保存存储状态",
    group: "存储",
    target: "none",
    targetKind: "page",
    official: "context.storageState({ path })",
    fields: [
      { name: "path", required: true, maxLength: 1024 },
    ],
  },
  storageLoad: {
    action: "storageLoad",
    label: "加载存储状态",
    group: "存储",
    target: "none",
    targetKind: "page",
    official: "browser.newContext({ storageState: path })",
    fields: [
      { name: "path", required: true, maxLength: 1024 },
    ],
  },
  cookiesClear: {
    action: "cookiesClear",
    label: "清空 Cookie",
    group: "存储",
    target: "none",
    targetKind: "page",
    official: "context.clearCookies()",
    fields: [],
  },
  // ── 仿真 ────────────────────────
  emulateMedia: {
    action: "emulateMedia",
    label: "媒体/配色仿真",
    group: "仿真",
    target: "none",
    targetKind: "page",
    official: "page.emulateMedia({ media, colorScheme, reducedMotion, forcedColors })",
    fields: [
      { name: "media", enumValues: ["screen", "print"] },
      { name: "colorScheme", enumValues: ["light", "dark", "no-preference"] },
      { name: "reducedMotion", enumValues: ["reduce", "no-preference"] },
      { name: "forcedColors", enumValues: ["active", "none"] },
    ],
  },
  setOffline: {
    action: "setOffline",
    label: "离线模式",
    group: "仿真",
    target: "none",
    targetKind: "page",
    official: "context.setOffline(offline)",
    fields: [
      { name: "offline", required: true },
    ],
  },
  // ── 取证 ────────────────────────
  attach: {
    action: "attach",
    label: "附加产物",
    group: "取证",
    target: "none",
    targetKind: "page",
    official: "testInfo.attach(name, { body | path, contentType })",
    fields: [
      { name: "attachName", required: true, minLength: 1, maxLength: 200 },
      { name: "path", maxLength: 1024 },
      { name: "contentType", maxLength: 128 },
      { name: "value", maxLength: 65536, note: "内联文本内容（与 path 二选一）" },
    ],
    requireAny: [
      ["path", "value"],
    ],
  },
  ariaSnapshot: {
    action: "ariaSnapshot",
    label: "aria 快照",
    group: "取证",
    target: "optional",
    targetKind: "any",
    official: "locator.ariaSnapshot() / page.ariaSnapshot()",
    fields: [
      { name: "path", maxLength: 1024 },
      { name: "name", maxLength: 200 },
    ],
  },
  pdf: {
    action: "pdf",
    label: "导出 PDF",
    group: "取证",
    target: "none",
    targetKind: "page",
    official: "page.pdf(options?)",
    fields: [
      { name: "path", maxLength: 1024 },
      { name: "fullPage" },
    ],
  },
  // ── API ──────────────────────
  apiRequest: {
    action: "apiRequest",
    label: "发接口请求",
    group: "API",
    target: "none",
    targetKind: "page",
    official: "request.fetch(url, { method, headers, data })",
    fields: [
      { name: "method", required: true, enumValues: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] },
      { name: "url", required: true, maxLength: 4096 },
      { name: "headers" },
      { name: "body", maxLength: 65536 },
      { name: "expectedStatus", min: 100, max: 599 },
    ],
  },
  // ── 取证 ────────────────────────
  elementScreenshot: {
    action: "elementScreenshot",
    label: "元素截图",
    group: "取证",
    target: "required",
    targetKind: "locator",
    official: "locator.screenshot(options?)",
    fields: [
      { name: "fullPage", note: "官方 locator.screenshot 无此选项：automation 告警忽略" },
    ],
  },
  // ── 仿真 ────────────────────────
  clockInstall: {
    action: "clockInstall",
    label: "安装页面时钟",
    group: "仿真",
    target: "none",
    targetKind: "page",
    official: "page.clock.install({ time }) / page.clock.setFixedTime(time)",
    fields: [
      { name: "isoTime", maxLength: 64, format: "isoDateTime", note: "可选：起算时间（ISO-8601，带 Z 或 ±HH:MM）；缺省=安装后从当前时间开始走" },
      { name: "fixed", note: "true=时间冻结在 isoTime（等价官方 setFixedTime），此时 isoTime 必填" },
    ],
  },
  clockFastForward: {
    action: "clockFastForward",
    label: "快进时钟",
    group: "仿真",
    target: "none",
    targetKind: "page",
    official: "page.clock.fastForward(ms)",
    fields: [
      { name: "ms", required: true, min: 0, max: 31536000000, note: "毫秒，0..365 天；只收数字，不收函数或 \"30:00\" 这类字符串时长" },
    ],
  },
  clockRunFor: {
    action: "clockRunFor",
    label: "推进时钟（触发定时器）",
    group: "仿真",
    target: "none",
    targetKind: "page",
    official: "page.clock.runFor(ms)",
    fields: [
      { name: "ms", required: true, min: 0, max: 31536000000, note: "毫秒，0..365 天；推进并触发期间到点的定时器" },
    ],
  },
  clockPauseAt: {
    action: "clockPauseAt",
    label: "暂停在指定时间",
    group: "仿真",
    target: "none",
    targetKind: "page",
    official: "page.clock.pauseAt(time)",
    fields: [
      { name: "isoTime", required: true, maxLength: 64, format: "isoDateTime", note: "ISO-8601，带 Z 或 ±HH:MM 偏移" },
    ],
  },
  clockResume: {
    action: "clockResume",
    label: "恢复时钟",
    group: "仿真",
    target: "none",
    targetKind: "page",
    official: "page.clock.resume()",
    fields: [],
  },
  // ── 键盘鼠标 ────────────────────
  mouseClick: {
    action: "mouseClick",
    label: "坐标点击",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.mouse.click(x, y, options?)",
    fields: [
      { name: "x", required: true, min: 0, max: 10000, note: "视口坐标（CSS 像素，页面左上角为原点）" },
      { name: "y", required: true, min: 0, max: 10000, note: "视口坐标（CSS 像素，页面左上角为原点）" },
      { name: "button", enumValues: ["left", "right", "middle"] },
      { name: "clickCount", min: 1, max: 3, note: "2 = 同一坐标连按两次（等价官方 page.mouse.dblclick(x, y)）" },
      { name: "delayMs", min: 0, max: 5000, note: "按下与抬起之间的毫秒间隔（官方 click 的 delay）" },
    ],
  },
  mouseDown: {
    action: "mouseDown",
    label: "按下鼠标",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.mouse.down(options?)",
    fields: [
      { name: "x", required: true, min: 0, max: 10000, note: "先 page.mouse.move(x, y) 再按下（官方 down 本身不收坐标）" },
      { name: "y", required: true, min: 0, max: 10000, note: "先 page.mouse.move(x, y) 再按下（官方 down 本身不收坐标）" },
      { name: "button", enumValues: ["left", "right", "middle"] },
    ],
  },
  mouseUp: {
    action: "mouseUp",
    label: "抬起鼠标",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.mouse.up(options?)",
    fields: [
      { name: "x", required: true, min: 0, max: 10000, note: "先 page.mouse.move(x, y) 再抬起（官方 up 本身不收坐标）" },
      { name: "y", required: true, min: 0, max: 10000, note: "先 page.mouse.move(x, y) 再抬起（官方 up 本身不收坐标）" },
      { name: "button", enumValues: ["left", "right", "middle"] },
    ],
  },
  tap: {
    action: "tap",
    label: "坐标轻点（触屏）",
    group: "键盘鼠标",
    target: "none",
    targetKind: "page",
    official: "page.touchscreen.tap(x, y)",
    fields: [
      { name: "x", required: true, min: 0, max: 10000, note: "需 context hasTouch: true（官方要求；未开启会抛错）" },
      { name: "y", required: true, min: 0, max: 10000, note: "需 context hasTouch: true（官方要求；未开启会抛错）" },
    ],
  },
  // ── 交互 ────────────────────────
  locatorTap: {
    action: "locatorTap",
    label: "元素轻点（触屏）",
    group: "交互",
    target: "required",
    targetKind: "locator",
    official: "locator.tap(options?)",
    fields: [],
  },
  // ── 副作用 ──────────────────────
  expectNetworkSideEffect: {
    action: "expectNetworkSideEffect",
    label: "网络副作用断言",
    group: "副作用",
    target: "none",
    targetKind: "page",
    official: "page.waitForRequest(urlOrPredicate, options?)",
    fields: [
      { name: "pattern", required: true, minLength: 1, maxLength: 4096, note: "URL 匹配模式（glob 或完整 URL，可含 {{列}} 变量）" },
      { name: "withinMs", required: true, min: 0, max: 120000, note: "观察窗口毫秒；超时转成可读断言失败（含最近请求）" },
    ],
  },
  expectDomMutation: {
    action: "expectDomMutation",
    label: "DOM 变化断言",
    group: "副作用",
    target: "required",
    targetKind: "locator",
    official: "expect.poll(async () => locator.ariaSnapshot(), { timeout })",
    fields: [
      { name: "withinMs", required: true, min: 0, max: 120000, note: "观察窗口毫秒（expect.poll 的 timeout）" },
    ],
  },
};
