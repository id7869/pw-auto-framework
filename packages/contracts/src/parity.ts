/**
 * 官方能力对齐映射（OFFICIAL_PARITY）与对齐计算（computeParity）。
 *
 * 目的：把官方 @playwright/test 的**每一个**公开成员（official-surface.generated.ts）
 * 逐条登记到框架的承载点上，使「未归类官方成员 = 0」成为可执行门禁：
 * - 编译期：每条映射都写在按类名/成员名严格约束的表里，少一条 = 类型错误；
 * - 运行期：computeParity() 复核 unclassified / staleEntries / exclusions。
 *
 * 纪律（不得违反）：
 * 1. **禁止运行时启发式分类**：不允许按名字前缀、正则、反射推导 kind；
 *    每条映射必须是本文件里的一行显式声明（新增官方成员 → 加一行，否则门禁红）。
 * 2. 允许的 kind 只有本文件 PARITY_KINDS 里的 8 种，含义见下：
 *    - step          结构化步骤：value 取自 STEP_ACTIONS（如 click / goto）
 *    - target        目标定位：value 取自 TARGET_BY（如 role / testId）
 *    - runOption     运行期配置：value 取自 runOptionsSchema 键或官方配置键（编译期透传）
 *    - caseConfig    用例级配置：value 取自 caseSchema 字段
 *    - mcp           只能经官方 MCP 工具面承载：value 取自官方工具名白名单/unsafe 名单
 *    - cli           只能经官方 CLI 面承载：value 取自 CLI 允许/需确认/拒绝命令
 *    - code-only     框架不提供声明式入口，能力只出现在 case.mode = 'code' 的手写代码里
 *                    （或由编译器内部生成，不对用户暴露结构化声明）
 *    - policy-excluded 明确不做：必须写中文 reason，且会被 computeParity() 汇总进 exclusions
 * 3. 一个官方成员若被多种面承载，记**最结构化**的那一条（step > target > runOption >
 *    caseConfig > mcp > cli）；mcp / cli 只用于「没有更结构化声明入口」的成员。
 * 4. 官方成员只读：本文件不修改官方包，也不引入任何第三方依赖。
 */

import { z } from 'zod';
import { caseConfigSchema } from './case.ts';
import { CLI_ALLOW_COMMANDS, CLI_DENY_COMMANDS, CLI_NEEDS_CONFIRM_COMMANDS } from './cli.ts';
import {
  MCP_TOOL_WHITELIST,
  MCP_UNSAFE_TOOL_NAMES,
  type McpUnsafeTool,
  type McpWhitelistedTool,
} from './mcp.ts';
import {
  OFFICIAL_CLASS_MEMBERS,
  OFFICIAL_CONFIG_KEYS,
  OFFICIAL_PACKAGE_VERSION,
  OFFICIAL_SURFACE_CLASSES,
  OFFICIAL_SURFACE_FINGERPRINT,
  OFFICIAL_TYPES_ENTRY,
  type OfficialConfigKey,
  type OfficialMemberSurface,
  type OfficialSurfaceClassName,
} from './official-surface.generated.ts';
import { runOptionsSchema } from './run.ts';
import { STEP_ACTIONS, type StepAction } from './step.ts';
import { TARGET_BY, TARGET_OPS, type TargetBy, type TargetOp } from './target.ts';

/** 对齐种类（顺序即文档顺序；新增种类必须同步 PARITY_VALUE_VOCABULARY） */
export const PARITY_KINDS = [
  'step',
  'target',
  'runOption',
  'caseConfig',
  'mcp',
  'cli',
  'code-only',
  'policy-excluded',
] as const;

export type ParityKind = (typeof PARITY_KINDS)[number];

/** 一条对齐记录：承载种类 + 承载标识 +（仅 policy-excluded）中文排除原因 */
export interface ParityEntry {
  readonly kind: ParityKind;
  /** 框架侧承载标识；code-only / policy-excluded 固定为空串（不指定载体） */
  readonly value: string;
  /** 仅 policy-excluded 必填：中文排除原因，进入 computeParity().exclusions */
  readonly reason?: string;
}

/** 官方类名 -> 该类的成员名字面量联合（来自生成的清单，编译期约束） */
export type OfficialMembersOf<C extends OfficialSurfaceClassName> =
  (typeof OFFICIAL_CLASS_MEMBERS)[C][number]['name'];

/** 配置面在映射表里的名字（与 OFFICIAL_CLASS_MEMBERS 的类名并列） */
export type ParitySurfaceName = OfficialSurfaceClassName | 'PlaywrightTestConfig';

/**
 * 完整对齐表类型：每个官方类、每个官方成员都**必须**有一项，配置键同理。
 * 缺任何一项都是编译期错误，这是「未归类 = 0」的第一道门禁。
 */
export type OfficialParityMap = {
  readonly [C in OfficialSurfaceClassName]: Readonly<Record<OfficialMembersOf<C>, ParityEntry>>;
} & {
  readonly PlaywrightTestConfig: Readonly<Record<OfficialConfigKey, ParityEntry>>;
};

/** 计算用入参类型：允许缺项（单测据此验证「删任意一条映射 → unclassified 报出来」） */
export type PartialParityMap = {
  readonly [C in OfficialSurfaceClassName]?: Readonly<Partial<Record<OfficialMembersOf<C>, ParityEntry>>>;
} & {
  readonly PlaywrightTestConfig?: Readonly<Partial<Record<OfficialConfigKey, ParityEntry>>>;
};

/** runOptionsSchema 的键（框架自己的运行选项） */
type RunOptionShapeKey = keyof typeof runOptionsSchema.shape;

/** 运行期承载键：框架运行选项键 + 编译期透传的官方配置键 */
export type RunOptionKey = RunOptionShapeKey | OfficialConfigKey;

/** 运行期承载键全量（供门禁断言 value 不越界） */
export const RUN_OPTION_KEYS: readonly RunOptionKey[] = [
  ...(Object.keys(runOptionsSchema.shape) as RunOptionShapeKey[]),
  ...OFFICIAL_CONFIG_KEYS,
];

/** 用例级承载键：case.config 的字段名（use / expect / projects / timeoutMs / retries / annotations / tags / testStatus / serial） */
export type CaseConfigKey = keyof typeof caseConfigSchema.shape;

/** MCP 承载标识：官方工具名（白名单 + unsafe 名单） */
export type McpToolKey = McpWhitelistedTool | McpUnsafeTool;

/** CLI 承载标识：官方 CLI 命令（允许 / 需确认 / 拒绝） */
export type CliCommandKey =
  | (typeof CLI_ALLOW_COMMANDS)[number]
  | (typeof CLI_NEEDS_CONFIRM_COMMANDS)[number]
  | (typeof CLI_DENY_COMMANDS)[number];

/** 每种 kind 允许的 value 词表（测试据此断言 value 不越界；code-only / policy-excluded 无 value） */
export const PARITY_VALUE_VOCABULARY: Readonly<Record<ParityKind, readonly string[]>> = {
  step: STEP_ACTIONS,
  target: [...TARGET_BY, ...TARGET_OPS],
  runOption: RUN_OPTION_KEYS,
  caseConfig: Object.keys(caseConfigSchema.shape),
  mcp: [...MCP_TOOL_WHITELIST, ...MCP_UNSAFE_TOOL_NAMES],
  cli: [...CLI_ALLOW_COMMANDS, ...CLI_NEEDS_CONFIRM_COMMANDS, ...CLI_DENY_COMMANDS],
  'code-only': [],
  'policy-excluded': [],
};

const step = (value: StepAction): ParityEntry => ({ kind: 'step', value });
const target = (value: TargetBy | TargetOp): ParityEntry => ({ kind: 'target', value });

/**
 * 动作族共享同一个官方成员的**显式**登记（plan §4.10 page.clock）。
 *
 * 为什么需要：官方清单里 page.clock 只是一个 property（Clock 实例在 16 类清单里没有独立类），
 * install / fastForward / runFor / pauseAt / resume 这一族都挂在这同一个成员上，
 * 而一条 ParityEntry 只能登记一个承载值 —— 所以整族登记一次，其余动作靠本表声明「同族共享」。
 *
 * 纪律：只允许在此逐条显式登记，禁止按名字前缀 / 正则推导；每个值必须是真实存在的 step 行
 * （parity-coverage 单测会交叉校验：族内动作 ∈ STEP_ACTIONS、carrier 必须是 kind=step 的行）。
 */
export const STEP_FAMILY_OFFICIAL_CARRIERS: Readonly<Record<string, readonly StepAction[]>> = {
  'Page.clock': ['clockInstall', 'clockFastForward', 'clockRunFor', 'clockPauseAt', 'clockResume'],
};

/** 反查：动作 → 共享它的官方成员（`Class.member`）；不属于任何族时返回 null */
export function findStepFamilyCarrier(action: StepAction): string | null {
  for (const [carrier, actions] of Object.entries(STEP_FAMILY_OFFICIAL_CARRIERS)) {
    if (actions.includes(action)) return carrier;
  }
  return null;
}
const runOption = (value: RunOptionKey): ParityEntry => ({ kind: 'runOption', value });
const caseConfig = (value: CaseConfigKey): ParityEntry => ({ kind: 'caseConfig', value });
const mcp = (value: McpToolKey): ParityEntry => ({ kind: 'mcp', value });
const cli = (value: CliCommandKey): ParityEntry => ({ kind: 'cli', value });

/** 框架不提供声明式入口：只在 case.mode = 'code' 的手写代码 / 编译产物里出现 */
const codeOnly: ParityEntry = { kind: 'code-only', value: '' };

/** 明确不做：必须写中文原因 */
const excluded = (reason: string): ParityEntry => ({ kind: 'policy-excluded', value: '', reason });

// ---------------------------------------------------------------------------
// 库面：网络与浏览器对象
// ---------------------------------------------------------------------------

/** APIRequestContext：框架不做接口测试，请求上下文只在 code 模式手写代码里出现 */
const API_REQUEST_CONTEXT_PARITY: Readonly<Record<OfficialMembersOf<'APIRequestContext'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly,
  addCookies: codeOnly,
  clearCookies: codeOnly,
  cookies: codeOnly,
  delete: step('apiRequest'),
  dispose: codeOnly,
  fetch: step('apiRequest'),
  get: step('apiRequest'),
  head: step('apiRequest'),
  patch: step('apiRequest'),
  post: step('apiRequest'),
  put: step('apiRequest'),
  storageState: codeOnly,
  tracing: codeOnly,
};

/** APIResponse：同上，响应对象只在 code 模式里断言 */
const API_RESPONSE_PARITY: Readonly<Record<OfficialMembersOf<'APIResponse'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly,
  body: codeOnly,
  dispose: codeOnly,
  headers: codeOnly,
  headersArray: codeOnly,
  json: codeOnly,
  ok: step('expectResponse'),
  securityDetails: codeOnly,
  serverAddr: codeOnly,
  status: step('expectResponse'),
  statusText: codeOnly,
  text: codeOnly,
  timing: codeOnly,
  url: codeOnly,
};

/** Browser：浏览器进程管理归 automation 包，声明式面只暴露关闭 */
const BROWSER_PARITY: Readonly<Record<OfficialMembersOf<'Browser'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly,
  addListener: codeOnly,
  bind: codeOnly,
  browserType: codeOnly,
  close: mcp('browser_close'),
  contexts: codeOnly,
  isConnected: codeOnly,
  newBrowserCDPSession: codeOnly,
  newContext: codeOnly,
  newPage: codeOnly,
  off: codeOnly,
  on: codeOnly,
  once: codeOnly,
  prependListener: codeOnly,
  removeAllListeners: codeOnly,
  removeListener: codeOnly,
  startTracing: codeOnly,
  stopTracing: codeOnly,
  unbind: codeOnly,
  version: codeOnly,
};

/** BrowserContext：默认超时与 trace 由运行选项承载，存储态走 MCP storage 组 */
const BROWSER_CONTEXT_PARITY: Readonly<Record<OfficialMembersOf<'BrowserContext'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly,
  // 依据：storageLoad 发射器用 context.addCookies(authState.cookies) 应用 cookie 状态
  addCookies: step('storageLoad'),
  addInitScript: codeOnly,
  addListener: codeOnly,
  backgroundPages: codeOnly,
  browser: codeOnly,
  clearCookies: step('cookiesClear'),
  // 依据：权限由 use.permissions 配置键承载（与 grantPermissions 同族）
  clearPermissions: runOption('use'),
  // plan §4.10：时钟族走 clockInstall 起（同族的 fastForward/runFor/pauseAt/resume 见
  // STEP_FAMILY_OFFICIAL_CARRIERS —— 官方 Clock 实例没有独立类，整族共享这一个成员）
  clock: step('clockInstall'),
  close: mcp('browser_close'),
  cookies: mcp('browser_storage_state'),
  credentials: codeOnly,
  debugger: codeOnly,
  exposeBinding: codeOnly,
  exposeFunction: codeOnly,
  grantPermissions: runOption('use'),
  isClosed: codeOnly,
  newCDPSession: codeOnly,
  newPage: step('newPage'),
  off: codeOnly,
  on: codeOnly,
  once: codeOnly,
  pages: step('switchPage'),
  prependListener: codeOnly,
  removeAllListeners: codeOnly,
  removeListener: codeOnly,
  request: codeOnly,
  route: step('route'),
  // 反向修正：框架 route 动作只发 fulfill/abort/continue/fallback，没有 HAR 逐条改写
  routeFromHAR: codeOnly,
  // 反向修正：框架没有 WebSocket 路由发射器（route 只覆盖 HTTP）
  routeWebSocket: codeOnly,
  serviceWorkers: codeOnly,
  setDefaultNavigationTimeout: runOption('timeoutMs'),
  setDefaultTimeout: runOption('timeoutMs'),
  setExtraHTTPHeaders: runOption('use'),
  setGeolocation: codeOnly,
  setHTTPCredentials: codeOnly,
  setOffline: step('setOffline'),
  setStorageState: step('storageLoad'),
  storageState: step('storageSave'),
  tracing: runOption('trace'),
  unroute: step('unroute'),
  unrouteAll: step('unroute'),
  waitForEvent: codeOnly,
};

/** Dialog：官方 MCP 的 handle_dialog 工具是框架唯一的结构化入口 */
const DIALOG_PARITY: Readonly<Record<OfficialMembersOf<'Dialog'>, ParityEntry>> = {
  accept: step('dialogHandle'),
  defaultValue: codeOnly,
  dismiss: step('dialogHandle'),
  message: codeOnly,
  page: codeOnly,
  type: codeOnly,
};

/** Download：框架不落盘用户下载物，只在 code 模式处理 */
const DOWNLOAD_PARITY: Readonly<Record<OfficialMembersOf<'Download'>, ParityEntry>> = {
  cancel: codeOnly,
  createReadStream: codeOnly,
  delete: codeOnly,
  failure: codeOnly,
  page: codeOnly,
  path: codeOnly,
  saveAs: step('waitForDownload'),
  suggestedFilename: step('waitForDownload'),
  url: codeOnly,
};

/** Frame：与 Page 同构的动作/断言子集走结构化步骤，其余 code-only */
const FRAME_PARITY: Readonly<Record<OfficialMembersOf<'Frame'>, ParityEntry>> = {
  $: target('css'),
  $$: target('css'),
  $$eval: codeOnly,
  $eval: codeOnly,
  addScriptTag: codeOnly,
  addStyleTag: codeOnly,
  check: step('check'),
  childFrames: codeOnly,
  click: step('click'),
  content: codeOnly,
  dblclick: step('dblclick'),
  dispatchEvent: step('dispatchEvent'),
  dragAndDrop: step('dragTo'),
  evaluate: codeOnly,
  evaluateHandle: codeOnly,
  fill: step('fill'),
  focus: step('focus'),
  frameElement: codeOnly,
  frameLocator: target('frame'),
  // 依据：expectAttribute → toHaveAttribute(name, value)（与 Locator.getAttribute 同口径）
  getAttribute: step('expectAttribute'),
  getByAltText: target('alt'),
  getByLabel: target('label'),
  getByPlaceholder: target('placeholder'),
  getByRole: target('role'),
  getByTestId: target('testId'),
  getByText: target('text'),
  getByTitle: target('title'),
  goto: step('goto'),
  hover: step('hover'),
  innerHTML: codeOnly,
  innerText: step('expectText'),
  inputValue: step('expectValue'),
  // 依据：expectChecked → expect(locator).toBeChecked()
  isChecked: step('expectChecked'),
  isDetached: step('expectDetached'),
  // 依据：expectDisabled → toBeDisabled()
  isDisabled: step('expectDisabled'),
  // 依据：expectEditable → toBeEditable()
  isEditable: step('expectEditable'),
  // 依据：expectEnabled → toBeEnabled()
  isEnabled: step('expectEnabled'),
  // 依据：expectHidden → toBeHidden()
  isHidden: step('expectHidden'),
  isVisible: step('expectVisible'),
  // by:'xpath' 的承载：Frame.locator(selector) 与 page.locator 同一入口，xpath= 前缀由框架编译
  locator: target('xpath'),
  name: codeOnly,
  // by:'page' 的承载：Frame.page 返回所属 Page（页面级目标的官方成员入口）
  page: target('page'),
  parentFrame: codeOnly,
  press: step('press'),
  selectOption: step('select'),
  setChecked: step('check'),
  setContent: codeOnly,
  setInputFiles: step('setInputFiles'),
  tap: codeOnly,
  textContent: step('expectText'),
  title: step('expectTitle'),
  type: step('type'),
  uncheck: step('uncheck'),
  url: step('expectURL'),
  waitForFunction: codeOnly,
  waitForLoadState: step('waitForLoadState'),
  waitForNavigation: codeOnly,
  waitForSelector: step('waitFor'),
  waitForTimeout: step('waitForTimeout'),
  waitForURL: step('waitForURL'),
  webmcp: codeOnly,
};

/**
 * FrameLocator：定位器族本身有等价 Target，但「第 n 个 / 嵌套 frame / owner」这类
 * 结构性遍历在 Target 模型里没有表达，故只把 getBy* / locator 记成 target。
 */
const FRAME_LOCATOR_PARITY: Readonly<Record<OfficialMembersOf<'FrameLocator'>, ParityEntry>> = {
  first: target('first'),
  frameLocator: target('frame'),
  getByAltText: target('alt'),
  getByLabel: target('label'),
  getByPlaceholder: target('placeholder'),
  getByRole: target('role'),
  getByTestId: target('testId'),
  getByText: target('text'),
  getByTitle: target('title'),
  last: target('last'),
  locator: target('child'),
  nth: target('nth'),
  owner: codeOnly,
};

/** Keyboard：只有 press 有结构化步骤（步骤的 key 字段） */
const KEYBOARD_PARITY: Readonly<Record<OfficialMembersOf<'Keyboard'>, ParityEntry>> = {
  down: step('keyboardDown'),
  insertText: codeOnly,
  press: step('press'),
  type: step('type'),
  up: step('keyboardUp'),
};

/** Locator：动作/断言走步骤与目标，其余能力只在 code 模式 */
const LOCATOR_PARITY: Readonly<Record<OfficialMembersOf<'Locator'>, ParityEntry>> = {
  all: codeOnly,
  allInnerTexts: codeOnly,
  allTextContents: codeOnly,
  and: target('and'),
  // 依据：ariaSnapshot 动作 → locator.ariaSnapshot()
  ariaSnapshot: step('ariaSnapshot'),
  ariaSnapshotJSON: codeOnly,
  blur: step('blur'),
  boundingBox: codeOnly,
  check: step('check'),
  clear: step('clear'),
  click: step('click'),
  contentFrame: target('frame'),
  count: step('expectCount'),
  dblclick: step('dblclick'),
  describe: codeOnly,
  description: codeOnly,
  dispatchEvent: step('dispatchEvent'),
  dragTo: step('dragTo'),
  drop: step('dragTo'),
  elementHandle: codeOnly,
  elementHandles: codeOnly,
  evaluate: codeOnly,
  evaluateAll: codeOnly,
  evaluateHandle: codeOnly,
  fill: step('fill'),
  filter: target('filter'),
  first: target('first'),
  focus: step('focus'),
  frameLocator: target('frame'),
  getAttribute: step('expectAttribute'),
  getByAltText: target('alt'),
  getByLabel: target('label'),
  getByPlaceholder: target('placeholder'),
  getByRole: target('role'),
  getByTestId: target('testId'),
  getByText: target('text'),
  getByTitle: target('title'),
  hideHighlight: codeOnly,
  highlight: cli('highlight'),
  hover: step('hover'),
  innerHTML: codeOnly,
  innerText: step('expectText'),
  inputValue: step('expectValue'),
  // 依据：expectChecked → toBeChecked()
  isChecked: step('expectChecked'),
  // 依据：expectDisabled → toBeDisabled()
  isDisabled: step('expectDisabled'),
  // 依据：expectEditable → toBeEditable()
  isEditable: step('expectEditable'),
  // 依据：expectEnabled → toBeEnabled()
  isEnabled: step('expectEnabled'),
  // 依据：expectHidden → toBeHidden()
  isHidden: step('expectHidden'),
  isVisible: step('expectVisible'),
  last: target('last'),
  locator: target('child'),
  normalize: codeOnly,
  nth: target('nth'),
  or: target('or'),
  // 依据：by:'page' 的承载（与 Frame.page 同口径：定位器所属页面）
  page: target('page'),
  press: step('press'),
  pressSequentially: step('type'),
  // 元素截图由 elementScreenshot 承担（整页截图仍是 Page.screenshot → step('screenshot')）
  screenshot: step('elementScreenshot'),
  scrollIntoViewIfNeeded: step('scrollIntoViewIfNeeded'),
  selectOption: step('select'),
  selectText: codeOnly,
  setChecked: step('check'),
  setInputFiles: step('setInputFiles'),
  tap: codeOnly,
  textContent: step('expectText'),
  toString: codeOnly,
  type: codeOnly,
  uncheck: step('uncheck'),
  // 依据：expectVisible → toBeVisible()（visible 属性是同义查询）
  visible: step('expectVisible'),
  waitFor: step('waitFor'),
  waitForFunction: codeOnly,
  // by:'pipeline' 的承载：within() 与 pipeline 同为「在作用域内再组合」的链式算子
  within: target('pipeline'),
};

/** LocatorAssertions：五个断言步骤覆盖最常见的可见性/文本/值断言，其余 code-only */
const LOCATOR_ASSERTIONS_PARITY: Readonly<Record<OfficialMembersOf<'LocatorAssertions'>, ParityEntry>> = {
  not: step('expectUnchecked'),
  toBeAttached: step('expectAttached'),
  toBeChecked: step('expectChecked'),
  toBeDisabled: step('expectDisabled'),
  toBeEditable: step('expectEditable'),
  toBeEmpty: codeOnly,
  toBeEnabled: step('expectEnabled'),
  toBeFocused: step('expectFocused'),
  toBeHidden: step('expectHidden'),
  toBeInViewport: step('expectInViewport'),
  toBeVisible: step('expectVisible'),
  toContainClass: codeOnly,
  toContainText: step('expectText'),
  toHaveAccessibleDescription: codeOnly,
  toHaveAccessibleErrorMessage: codeOnly,
  toHaveAccessibleName: codeOnly,
  toHaveAttribute: step('expectAttribute'),
  toHaveCSS: step('expectCSS'),
  toHaveClass: step('expectClass'),
  toHaveCount: step('expectCount'),
  toHaveId: codeOnly,
  toHaveJSProperty: codeOnly,
  toHaveRole: codeOnly,
  toHaveScreenshot: step('expectScreenshot'),
  toHaveText: step('expectText'),
  toHaveValue: step('expectValue'),
  // 反向修正：expectValue 只发 toHaveValue(单个字符串)，不支持 toHaveValues(数组)
  toHaveValues: codeOnly,
  toMatchAriaSnapshot: step('expectAriaSnapshot'),
};

/** Mouse：坐标级操作只由官方 MCP 的 vision/unsafe 工具面承载 */
const MOUSE_PARITY: Readonly<Record<OfficialMembersOf<'Mouse'>, ParityEntry>> = {
  // step rightclick 的承载：官方 Mouse.click 支持 button:'right'（框架编译成 locator.click({button:'right'})）
  click: step('rightclick'),
  dblclick: codeOnly,
  down: mcp('browser_mouse_down'),
  move: step('mouseMove'),
  up: mcp('browser_mouse_up'),
  wheel: step('mouseWheel'),
};

/** Page：导航/动作/断言/截图走结构化步骤，网络与调试能力走 MCP 或 code-only */
const PAGE_PARITY: Readonly<Record<OfficialMembersOf<'Page'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly,
  $: target('css'),
  $$: target('css'),
  $$eval: codeOnly,
  $eval: codeOnly,
  addInitScript: codeOnly,
  addListener: codeOnly,
  addLocatorHandler: codeOnly,
  addScriptTag: codeOnly,
  addStyleTag: codeOnly,
  ariaSnapshot: step('ariaSnapshot'),
  ariaSnapshotJSON: codeOnly,
  bringToFront: codeOnly,
  cancelPickLocator: cli('generate-locator'),
  check: step('check'),
  clearConsoleMessages: codeOnly,
  clearPageErrors: codeOnly,
  click: step('click'),
  // plan §4.10：page.clock 从 code-only 迁到结构化动作族（clockInstall 是同族入口）
  clock: step('clockInstall'),
  close: step('closePage'),
  consoleMessages: mcp('browser_console_messages'),
  content: codeOnly,
  context: codeOnly,
  coverage: codeOnly,
  dblclick: step('dblclick'),
  dispatchEvent: step('dispatchEvent'),
  dragAndDrop: step('dragTo'),
  emulateMedia: step('emulateMedia'),
  evaluate: codeOnly,
  evaluateHandle: codeOnly,
  exposeBinding: codeOnly,
  exposeFunction: codeOnly,
  fill: step('fill'),
  // 依据：focus 动作 → locator.focus()（Page.focus 是同一能力的 selector 版）
  focus: step('focus'),
  frame: codeOnly,
  frameLocator: target('frame'),
  frames: codeOnly,
  // 依据：expectAttribute → toHaveAttribute(name, value)
  getAttribute: step('expectAttribute'),
  getByAltText: target('alt'),
  getByLabel: target('label'),
  getByPlaceholder: target('placeholder'),
  getByRef: codeOnly,
  getByRole: target('role'),
  getByTestId: target('testId'),
  getByText: target('text'),
  getByTitle: target('title'),
  goBack: step('goBack'),
  goForward: step('goForward'),
  goto: step('goto'),
  hideHighlight: codeOnly,
  hover: step('hover'),
  innerHTML: codeOnly,
  innerText: step('expectText'),
  inputValue: step('expectValue'),
  // 依据：expectChecked → toBeChecked()
  isChecked: step('expectChecked'),
  isClosed: codeOnly,
  // 依据：expectDisabled → toBeDisabled()
  isDisabled: step('expectDisabled'),
  // 依据：expectEditable → toBeEditable()
  isEditable: step('expectEditable'),
  // 依据：expectEnabled → toBeEnabled()
  isEnabled: step('expectEnabled'),
  // 依据：expectHidden → toBeHidden()
  isHidden: step('expectHidden'),
  isVisible: step('expectVisible'),
  keyboard: codeOnly,
  localStorage: codeOnly,
  locator: target('css'),
  mainFrame: codeOnly,
  mouse: codeOnly,
  off: codeOnly,
  on: codeOnly,
  once: codeOnly,
  opener: codeOnly,
  pageErrors: codeOnly,
  pause: excluded('pause 会挂起会话等待人工恢复，自动化链路里会永久占住 worker，框架禁止使用'),
  pdf: step('pdf'),
  pickLocator: cli('generate-locator'),
  prependListener: codeOnly,
  press: step('press'),
  reload: step('reload'),
  removeAllListeners: codeOnly,
  removeListener: codeOnly,
  removeLocatorHandler: codeOnly,
  request: codeOnly,
  requestGC: codeOnly,
  requests: mcp('browser_network_requests'),
  route: step('route'),
  routeFromHAR: codeOnly,
  routeWebSocket: codeOnly,
  screencast: codeOnly,
  screenshot: step('screenshot'),
  selectOption: step('select'),
  sessionStorage: codeOnly,
  setChecked: step('check'),
  setContent: codeOnly,
  setDefaultNavigationTimeout: runOption('timeoutMs'),
  setDefaultTimeout: runOption('timeoutMs'),
  setExtraHTTPHeaders: runOption('use'),
  setInputFiles: step('setInputFiles'),
  setViewportSize: step('setViewport'),
  tap: codeOnly,
  textContent: step('expectText'),
  title: step('expectTitle'),
  touchscreen: codeOnly,
  type: step('type'),
  uncheck: step('uncheck'),
  unroute: step('unroute'),
  unrouteAll: step('unroute'),
  url: step('expectURL'),
  video: runOption('video'),
  // 依据：初始视口由 use.viewport 配置键承载（运行期改视口用 setViewport 动作）
  viewportSize: runOption('use'),
  waitForEvent: codeOnly,
  waitForFunction: codeOnly,
  waitForLoadState: step('waitForLoadState'),
  waitForNavigation: codeOnly,
  waitForRequest: step('waitForRequest'),
  waitForResponse: step('waitForResponse'),
  waitForSelector: step('waitFor'),
  waitForTimeout: step('waitForTimeout'),
  waitForURL: step('waitForURL'),
  webmcp: codeOnly,
  workers: codeOnly,
};

/** PageAssertions：URL / 标题断言有专用步骤，其余 code-only */
const PAGE_ASSERTIONS_PARITY: Readonly<Record<OfficialMembersOf<'PageAssertions'>, ParityEntry>> = {
  not: codeOnly,
  toHaveScreenshot: step('expectScreenshot'),
  toHaveTitle: step('expectTitle'),
  toHaveURL: step('expectURL'),
  toMatchAriaSnapshot: step('expectAriaSnapshot'),
};

// ---------------------------------------------------------------------------
// 测试面：夹具与 test 内核
// ---------------------------------------------------------------------------

/** TestArgs（官方声明名 PlaywrightTestArgs）：夹具由框架编排，不对用户暴露声明式入口 */
const TEST_ARGS_PARITY: Readonly<Record<OfficialMembersOf<'TestArgs'>, ParityEntry>> = {
  context: codeOnly,
  mount: codeOnly,
  page: codeOnly,
  request: codeOnly,
};

/** TestType：官方 test 内核由编译器生成 spec 时使用；超时由运行选项统一收敛 */
const TEST_TYPE_PARITY: Readonly<Record<OfficialMembersOf<'TestType'>, ParityEntry>> = {
  abort: codeOnly,
  afterAll: codeOnly,
  afterEach: codeOnly,
  beforeAll: codeOnly,
  beforeEach: codeOnly,
  describe: caseConfig('serial'),
  expect: codeOnly,
  extend: codeOnly,
  fail: caseConfig('testStatus'),
  fixme: caseConfig('testStatus'),
  info: step('attach'),
  // 策略：框架禁用 test.only（CI 以 forbidOnly 拒绝），限定范围请用运行参数
  only: excluded('框架生成的 spec 禁止 test.only：CI 以 forbidOnly 拒绝 only 用例，需限定范围请用运行参数'),
  setTimeout: runOption('timeoutMs'),
  skip: caseConfig('testStatus'),
  slow: caseConfig('testStatus'),
  step: step('semantic'),
  use: caseConfig('use'),
};

// ---------------------------------------------------------------------------
// 配置面：PlaywrightTestConfig 顶层键
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 配置面：PlaywrightTestConfig 顶层键
// ---------------------------------------------------------------------------

/**
 * PlaywrightTestConfig：框架会生成受控的官方配置文件，键分三类：
 * - 与框架运行选项等价 → runOption（timeout 统一收敛为 timeoutMs，failOnFlakyTests → failOnFlaky）；
 * - 编译期透传 / 框架固定值 → runOption（同名键）；
 * - 框架明确不开放（防止绕过登录态、基线、被测服务边界）→ policy-excluded + 中文原因。
 */
const CONFIG_PARITY: Readonly<Record<OfficialConfigKey, ParityEntry>> = {
  build: runOption('build'),
  captureGitInfo: runOption('captureGitInfo'),
  expect: runOption('expect'),
  failOnFlakyTests: runOption('failOnFlaky'),
  forbidOnly: runOption('forbidOnly'),
  fullyParallel: runOption('fullyParallel'),
  globalSetup: excluded('框架用 setup 项目承载登录态，不允许任意全局脚本进入编排层'),
  globalTeardown: excluded('全局钩子不开放：必须在框架的登录态与产物门禁内收尾'),
  globalTimeout: runOption('globalTimeout'),
  grep: runOption('grep'),
  grepInvert: runOption('grepInvert'),
  ignoreSnapshots: runOption('ignoreSnapshots'),
  maxFailures: runOption('maxFailures'),
  metadata: runOption('metadata'),
  name: runOption('name'),
  outputDir: runOption('outputDir'),
  preserveOutput: runOption('preserveOutput'),
  projects: excluded('框架只生成单项目配置（一个用例一个 spec 文件），多项目语义由运行参数表达'),
  quiet: runOption('quiet'),
  repeatEach: runOption('repeatEach'),
  reportSlowTests: runOption('reportSlowTests'),
  reporter: runOption('reporter'),
  respectGitIgnore: runOption('respectGitIgnore'),
  retries: runOption('retries'),
  retryStrategy: runOption('retryStrategy'),
  shard: runOption('shard'),
  snapshotDir: runOption('snapshotDir'),
  snapshotPathTemplate: runOption('snapshotPathTemplate'),
  // 官方 tag 过滤在框架里由用例标签（case.config.tags）承载
  tag: caseConfig('tags'),
  testDir: runOption('testDir'),
  testIgnore: runOption('testIgnore'),
  testMatch: runOption('testMatch'),
  timeout: runOption('timeoutMs'),
  tsconfig: runOption('tsconfig'),
  // v3 起 updateSnapshots 从「明确排除」升级为「受控开放」：契约收口取值（none/missing/all）。
  // 门禁在服务层且只校验 confirm（apps/api 的 RunService.create 调
  // services/baseline-gate.ts 的 assertSnapshotUpdateConfirmed，非 none 未确认 → 428 CONFIRM_REQUIRED）；
  // 「只在 accept 之后允许」由既有 NL 门禁间接覆盖（RunService.create 的 assertNlGate → services/nl.ts 的 gateNl），
  // 不是本门禁的独立前置。按最结构化承载登记为 runOption。
  updateSnapshots: runOption('updateSnapshots'),
  updateSourceMethod: runOption('updateSourceMethod'),
  use: runOption('use'),
  webServer: excluded('被测系统的服务生命周期由用户/环境负责，框架不代管 webServer 启动'),
  workers: runOption('workers'),
};

/**
 * 官方能力对齐表（唯一事实来源）。
 * 类型是 OfficialParityMap：官方清单里任何一个成员/配置键缺映射都会编译失败。
 */
export const OFFICIAL_PARITY: OfficialParityMap = {
  APIRequestContext: API_REQUEST_CONTEXT_PARITY,
  APIResponse: API_RESPONSE_PARITY,
  Browser: BROWSER_PARITY,
  BrowserContext: BROWSER_CONTEXT_PARITY,
  Dialog: DIALOG_PARITY,
  Download: DOWNLOAD_PARITY,
  Frame: FRAME_PARITY,
  FrameLocator: FRAME_LOCATOR_PARITY,
  Keyboard: KEYBOARD_PARITY,
  Locator: LOCATOR_PARITY,
  LocatorAssertions: LOCATOR_ASSERTIONS_PARITY,
  Mouse: MOUSE_PARITY,
  Page: PAGE_PARITY,
  PageAssertions: PAGE_ASSERTIONS_PARITY,
  TestArgs: TEST_ARGS_PARITY,
  TestType: TEST_TYPE_PARITY,
  PlaywrightTestConfig: CONFIG_PARITY,
};

/**
 * meta.capabilities.parity 的摘要契约（与 GET /api/v1/parity 同源，只做投影）。
 * 放在 parity.ts 里而不是 meta.ts：摘要口径必须跟着 computeParity() 走，避免两处漂移。
 */
export const parityMetaSummarySchema = z
  .object({
    /** 生成清单时的官方包版本 */
    officialVersion: z.string().min(1),
    /** 已归类覆盖率（0..100） */
    coverage: z.number().min(0).max(100),
    /** 未归类成员条数（门禁口径：必须为 0） */
    unclassified: z.number().int().nonnegative(),
    /** 映射表里官方已不存在的成员条数（必须为 0） */
    staleEntries: z.number().int().nonnegative(),
    /** 明确排除的成员条数 */
    exclusions: z.number().int().nonnegative(),
    /** 官方成员总数（含配置键） */
    officialMembers: z.number().int().nonnegative(),
  })
  .strict();

export type ParityMetaSummary = z.infer<typeof parityMetaSummarySchema>;

/** 官方成员引用（class + member） */
export interface ParityMemberRef {
  readonly class: string;
  readonly member: string;
}

/** policy-excluded 明细（含中文原因） */
export interface ParityExclusion extends ParityMemberRef {
  readonly reason: string;
}

/** 对齐计算结果 */
export interface ParityReport {
  /** 生成清单时的官方包版本（与 PLAYWRIGHT_VERSION 必须一致） */
  readonly officialVersion: string;
  /** 已归类覆盖率（0..100）；100 表示「未归类官方成员 = 0」 */
  readonly coverage: number;
  /** 官方有、映射表没有的成员（门禁必须为空） */
  readonly unclassified: readonly ParityMemberRef[];
  /** 映射表有、官方已没有的成员（门禁必须为空） */
  readonly staleEntries: readonly ParityMemberRef[];
  /** 明确不做的成员（每条都带中文原因） */
  readonly exclusions: readonly ParityExclusion[];
}

/** 官方清单输入（默认取生成的清单；单测可注入） */
export interface ParitySurfaceInput {
  readonly officialVersion: string;
  readonly classes: readonly string[];
  readonly surfaces: Readonly<Record<string, readonly OfficialMemberSurface[]>>;
  readonly configKeys: readonly string[];
}

/** 当前生成的官方清单（只读快照，供测试与工具复用） */
export function readOfficialSurface(): ParitySurfaceInput {
  return {
    officialVersion: OFFICIAL_PACKAGE_VERSION,
    classes: OFFICIAL_SURFACE_CLASSES,
    surfaces: OFFICIAL_CLASS_MEMBERS,
    configKeys: OFFICIAL_CONFIG_KEYS,
  };
}

function collectClassParity(
  parity: PartialParityMap,
  surfaces: Readonly<Record<string, readonly OfficialMemberSurface[]>>,
  className: string,
  unclassified: ParityMemberRef[],
  exclusions: ParityExclusion[],
): number {
  const classMaps = parity as Readonly<Record<string, Readonly<Record<string, ParityEntry>> | undefined>>;
  const mapped = classMaps[className] ?? {};
  const officialMembers = surfaces[className] ?? [];
  let classified = 0;
  for (const member of officialMembers) {
    // 必须用 hasOwn：官方成员里有 toString 这类名字，直接取值会命中原型链上的 Object.prototype
    const entry = Object.hasOwn(mapped, member.name) ? mapped[member.name] : undefined;
    if (entry === undefined) {
      unclassified.push({ class: className, member: member.name });
      continue;
    }
    classified += 1;
    if (entry.kind === 'policy-excluded') {
      exclusions.push({ class: className, member: member.name, reason: entry.reason ?? '' });
    }
  }
  return classified;
}

function collectStale(
  parity: PartialParityMap,
  surfaces: Readonly<Record<string, readonly OfficialMemberSurface[]>>,
  className: string,
  staleEntries: ParityMemberRef[],
): void {
  const classMaps = parity as Readonly<Record<string, Readonly<Record<string, ParityEntry>> | undefined>>;
  const mapped = classMaps[className] ?? {};
  const officialNames = new Set((surfaces[className] ?? []).map((member) => member.name));
  for (const memberName of Object.keys(mapped)) {
    if (!officialNames.has(memberName)) staleEntries.push({ class: className, member: memberName });
  }
}

/**
 * 计算官方对齐结果（**纯函数**：不读磁盘、不猜名字、不做任何启发式分类）。
 *
 * @param parity 对齐表；默认取 OFFICIAL_PARITY。测试会传入「删掉一条」的影子表，
 *               用来证明缺失映射一定被门禁抓到。
 */
export function computeParity(parity: PartialParityMap = OFFICIAL_PARITY): ParityReport {
  const surface = readOfficialSurface();
  const unclassified: ParityMemberRef[] = [];
  const staleEntries: ParityMemberRef[] = [];
  const exclusions: ParityExclusion[] = [];
  let total = 0;
  let classified = 0;

  for (const className of surface.classes) {
    const officialMembers = surface.surfaces[className] ?? [];
    total += officialMembers.length;
    classified += collectClassParity(parity, surface.surfaces, className, unclassified, exclusions);
    collectStale(parity, surface.surfaces, className, staleEntries);
  }

  const classMaps = parity as Readonly<Record<string, Readonly<Record<string, ParityEntry>> | undefined>>;
  const configMapped = classMaps.PlaywrightTestConfig ?? {};
  const officialConfig = new Set<string>(surface.configKeys);
  for (const key of surface.configKeys) {
    total += 1;
    const entry = Object.hasOwn(configMapped, key) ? configMapped[key] : undefined;
    if (entry === undefined) {
      unclassified.push({ class: 'PlaywrightTestConfig', member: key });
      continue;
    }
    classified += 1;
    if (entry.kind === 'policy-excluded') {
      exclusions.push({ class: 'PlaywrightTestConfig', member: key, reason: entry.reason ?? '' });
    }
  }
  for (const key of Object.keys(configMapped)) {
    if (!officialConfig.has(key)) staleEntries.push({ class: 'PlaywrightTestConfig', member: key });
  }

  const coverage = total === 0 ? 0 : Math.round((classified / total) * 10000) / 100;
  return {
    officialVersion: surface.officialVersion,
    coverage,
    unclassified,
    staleEntries,
    exclusions,
  };
}

/** 官方清单指纹（生成文件里的常量；门禁日志里回显，便于定位漂移批次） */
export const PARITY_SURFACE_FINGERPRINT = OFFICIAL_SURFACE_FINGERPRINT;

/** 官方类型入口（相对仓库根；门禁日志里回显，便于确认读的是哪个包） */
export const PARITY_OFFICIAL_TYPES_ENTRY = OFFICIAL_TYPES_ENTRY;

/** 按 kind 汇总各条数（报表/门禁用；不含 kind 之外的信息） */
export function countParityByKind(parity: PartialParityMap = OFFICIAL_PARITY): Record<ParityKind, number> {
  const counts: Record<ParityKind, number> = {
    step: 0,
    target: 0,
    runOption: 0,
    caseConfig: 0,
    mcp: 0,
    cli: 0,
    'code-only': 0,
    'policy-excluded': 0,
  };
  const classMaps = parity as Readonly<Record<string, Readonly<Record<string, ParityEntry>> | undefined>>;
  for (const table of Object.values(classMaps)) {
    if (!table) continue;
    for (const entry of Object.values(table)) counts[entry.kind] += 1;
  }
  return counts;
}
