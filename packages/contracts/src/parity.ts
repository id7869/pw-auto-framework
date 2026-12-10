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
 *
 * 等价性纪律（plan §5 N0，案例 E 的机制修复）：
 * 5. **归类 ≠ 等价**：kind 只说「归给了谁」，equivalence 说「等价到什么程度」。
 *    案例 E 就是只报归类率——Mouse.click 归给 step('rightclick')（locator 右击 ≠ 坐标点击），
 *    报表 100%、坐标点击却不可声明。故本文件同时产出两个指标，禁止裸报一个 100%。
 * 6. 每个成员必须显式声明 equivalence；partial / tool-only 必填中文 why；code-only 必填
 *    fallbackClass（FALLBACK_CLASSES 之一）与中文 why —— **没有任何默认值兜底**，
 *    缺字段就是编译错误（ParityEntry 是可辨识联合）。
 * 7. 邻域 lint（lintParityNeighborhoods）兜第二层：同一官方类里只要有 step 承载，
 *    其余 code-only / mcp / cli 成员就必须写 why，否则视为「静默降级」报违规。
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

/**
 * 等价性（plan §5 N0）：与 kind **正交**的质量维度。
 *
 * - exact      该官方成员的核心语义被声明式承载完整表示，且编译产物就是该官方调用（参数映射见动作字段表）；
 * - partial    声明式承载只覆盖该成员的一部分语义（有已知缺口），**必须写 why** 说明缺口；
 * - tool-only  只能经官方工具面（MCP / CLI）承载 —— 工具面不进编译产物，步骤里发不出来；
 * - none       框架没有任何声明式承载（code-only / policy-excluded）。
 *
 * 注意：equivalence 判的是**成员级能力等价**，不是「官方全部可选参数是否逐项暴露」；
 * 可选参数缺失属于字段表覆盖面，不因此降级为 partial。
 */
export const EQUIVALENCE_KINDS = ['exact', 'partial', 'tool-only', 'none'] as const;

export type EquivalenceKind = (typeof EQUIVALENCE_KINDS)[number];

/** 结构化面种类：这四种才会进编译产物，是「可声明化覆盖率」的分母口径 */
export const STRUCTURED_PARITY_KINDS = ['step', 'target', 'runOption', 'caseConfig'] as const;
export type StructuredParityKind = (typeof STRUCTURED_PARITY_KINDS)[number];

/**
 * code-only 的降级分类（plan §5 N0「fallbackClass: 7 类之一或 notApplicable」）。
 * 前 7 类对齐 skills/pw-auto-test/references/locator-capability.md §5 的「不可声明化」判定；
 * notApplicable 用于与 steps 语义无关的成员（属性读取 / 事件订阅 / 对象句柄 / 生命周期钩子）。
 * 纪律：每条 code-only 都必须**显式**给出本字段，禁止默认值兜底。
 */
export const FALLBACK_CLASSES = [
  'any-js',
  'runtime-control-flow',
  'custom-fixture',
  'polling-assertion',
  'har-rewrite',
  'server-orchestration',
  'visual-coordinate',
  'notApplicable',
] as const;

export type FallbackClass = (typeof FALLBACK_CLASSES)[number];

/** fallbackClass → 中文标签（报表与错误信息用，避免外部读到裸英文枚举） */
export const FALLBACK_CLASS_LABELS: Readonly<Record<FallbackClass, string>> = {
  'any-js': '任意 JS 执行',
  'runtime-control-flow': '运行期动态控制流',
  'custom-fixture': '自定义 fixture / 依赖注入',
  'polling-assertion': '轮询断言（expect.poll）',
  'har-rewrite': 'HAR 精细编辑',
  'server-orchestration': '服务编排 / 全局钩子（webServer、globalSetup）',
  'visual-coordinate': '视觉坐标类精细操作',
  notApplicable: '与 steps 语义无关',
};

/**
 * 一条对齐记录（可辨识联合：缺字段 = 编译错误，这是「不靠默认值兜底」的第一层门禁）。
 *
 * - 结构化承载（step/target/runOption/caseConfig）：equivalence 只能是 exact 或 partial，
 *   partial 必须带中文 why；
 * - 工具面承载（mcp/cli）：equivalence 固定 tool-only，必须带中文 why（说明为什么没有
 *   更结构化的入口，而不是「懒得做」）；
 * - code-only：equivalence 固定 none，fallbackClass + why 均必填；
 * - policy-excluded：equivalence 固定 none，reason 必填（进入 exclusions）。
 */
export interface StructuredParityEntry {
  readonly kind: StructuredParityKind;
  readonly value: string;
  readonly equivalence: 'exact';
  readonly why?: string;
}

export interface PartialStructuredParityEntry {
  readonly kind: StructuredParityKind;
  readonly value: string;
  readonly equivalence: 'partial';
  /** 必填：说明缺口在哪（缺了就无法区分「真等价」与「打折等价」） */
  readonly why: string;
}

export interface ToolParityEntry {
  readonly kind: 'mcp' | 'cli';
  /** 官方工具名 / CLI 命令（取自 mcp.ts / cli.ts 的白名单） */
  readonly value: string;
  readonly equivalence: 'tool-only';
  /** 必填：为什么只能走工具面（而不是结构化步骤） */
  readonly why: string;
}

export interface CodeOnlyParityEntry {
  readonly kind: 'code-only';
  /** code-only 不指定载体，固定空串 */
  readonly value: '';
  readonly equivalence: 'none';
  /** 必填：7 类之一定位 + notApplicable */
  readonly fallbackClass: FallbackClass;
  /** 必填：逐条中文理由 */
  readonly why: string;
}

export interface ExcludedParityEntry {
  readonly kind: 'policy-excluded';
  readonly value: '';
  readonly equivalence: 'none';
  /** 必填：中文排除原因，进入 computeParity().exclusions */
  readonly reason: string;
}

export type ParityEntry =
  | StructuredParityEntry
  | PartialStructuredParityEntry
  | ToolParityEntry
  | CodeOnlyParityEntry
  | ExcludedParityEntry;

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

/**
 * 结构化载体工厂：**默认 exact**（等价性锚点）。
 * 为什么默认 exact：这四种 kind 的编译产物就是对应官方调用（step→发射器、target→定位链、
 * runOption/caseConfig→官方配置键透传），成员级能力等价成立；若某个承载只能表达成员的一部分语义，
 * 必须改用 partialStep/partialTarget（带 why），**不允许**默默按 exact 记账。
 */
const step = (value: StepAction): ParityEntry => ({ kind: 'step', value, equivalence: 'exact' });
const target = (value: TargetBy | TargetOp): ParityEntry => ({ kind: 'target', value, equivalence: 'exact' });

/** 打折的 step 承载：只覆盖成员语义的一部分，必须写中文 why（缺口写清楚） */
const partialStep = (value: StepAction, why: string): ParityEntry => ({
  kind: 'step',
  value,
  equivalence: 'partial',
  why,
});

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
  // N4 改判的连带修正（plan 附录 B 第 1 条）：Mouse.click 从 step('rightclick') 改成 step('mouseClick') 后，
  // rightclick 不能再借 Mouse.click 挂靠 —— 它本来就是「Locator.click 带 button:'right'」这一个官方成员，
  // 与 click 同族共享，故按族显式登记（不是靠名字前缀推导）。
  'Locator.click': ['click', 'rightclick'],
  // P0-1（plan §5 N3）：副作用断言没有独立官方成员 —— 官方清单里没有 Expect 类（expect.poll 不在
  // 16 类表面上），故两条断言按「它收敛的官方成员」登记：网络侧收敛到 page.waitForRequest，
  // DOM 侧收敛到 locator.ariaSnapshot 的轮询。
  'Page.waitForRequest': ['waitForRequest', 'expectNetworkSideEffect'],
  'Locator.ariaSnapshot': ['ariaSnapshot', 'expectDomMutation'],
};

/** 反查：动作 → 共享它的官方成员（`Class.member`）；不属于任何族时返回 null */
export function findStepFamilyCarrier(action: StepAction): string | null {
  for (const [carrier, actions] of Object.entries(STEP_FAMILY_OFFICIAL_CARRIERS)) {
    if (actions.includes(action)) return carrier;
  }
  return null;
}
const runOption = (value: RunOptionKey): ParityEntry => ({ kind: 'runOption', value, equivalence: 'exact' });
const caseConfig = (value: CaseConfigKey): ParityEntry => ({ kind: 'caseConfig', value, equivalence: 'exact' });

/** 工具面承载：equivalence 固定 tool-only，why 必填（说明为什么没有结构化入口） */
const mcp = (value: McpToolKey, why: string): ParityEntry => ({ kind: 'mcp', value, equivalence: 'tool-only', why });
const cli = (value: CliCommandKey, why: string): ParityEntry => ({ kind: 'cli', value, equivalence: 'tool-only', why });

/**
 * 框架不提供声明式入口：只在 case.mode = 'code' 的手写代码 / 编译产物里出现。
 * **两个参数都必填**（plan §5 N0 / 附录 B 第 6 条）：fallbackClass 定位降级类别，why 写清理由 ——
 * 没有默认值，漏写就是编译错误；这是「186 条 code-only 无理由」的直接修复。
 */
const codeOnly = (fallbackClass: FallbackClass, why: string): ParityEntry => ({
  kind: 'code-only',
  value: '',
  equivalence: 'none',
  fallbackClass,
  why,
});

/** 明确不做：必须写中文原因（equivalence 固定 none） */
const excluded = (reason: string): ParityEntry => ({
  kind: 'policy-excluded',
  value: '',
  equivalence: 'none',
  reason,
});

// ---------------------------------------------------------------------------
// 库面：网络与浏览器对象
// ---------------------------------------------------------------------------

/** APIRequestContext：框架不做接口测试，请求上下文只在 code 模式手写代码里出现 */
const API_REQUEST_CONTEXT_PARITY: Readonly<Record<OfficialMembersOf<'APIRequestContext'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly('notApplicable', '符号方法（await using 语法糖），没有声明式等价入口'),
  addCookies: codeOnly('notApplicable', 'cookie 注入由登录态/context 面承载（storageLoad），request 面不重复开'),
  clearCookies: codeOnly('notApplicable', 'cookie 清理有 cookiesClear（context 面），request 面不重复开'),
  cookies: codeOnly('notApplicable', 'cookie 读取只经官方 MCP browser_storage_state，不进编译产物'),
  delete: step('apiRequest'),
  dispose: codeOnly('notApplicable', 'request 上下文由框架生命周期管理，用例不需要手动释放'),
  fetch: step('apiRequest'),
  get: step('apiRequest'),
  head: step('apiRequest'),
  patch: step('apiRequest'),
  post: step('apiRequest'),
  put: step('apiRequest'),
  storageState: codeOnly('notApplicable', '存储态读写有 storageSave/storageLoad（context 面），request 面不重复开'),
  tracing: codeOnly('notApplicable', '请求级 trace 由运行选项 use.trace 统一承载，不单独声明'),
};

/** APIResponse：同上，响应对象只在 code 模式里断言 */
const API_RESPONSE_PARITY: Readonly<Record<OfficialMembersOf<'APIResponse'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly('notApplicable', '符号方法（await using 语法糖），没有声明式等价入口'),
  body: codeOnly('notApplicable', '响应体读取属代码面：steps 的 expectResponse 只断言状态码'),
  dispose: codeOnly('notApplicable', '响应对象由框架持有，用例不需要手动释放'),
  headers: codeOnly('notApplicable', '响应头读取属代码面：steps 不断言任意响应头'),
  headersArray: codeOnly('notApplicable', '同 headers：响应头数组（含重复头）只在 code 模式可见'),
  json: codeOnly('notApplicable', 'JSON 响应体解析属代码面：steps 不做响应体断言（避免自造断言 DSL）'),
  ok: step('expectResponse'),
  securityDetails: codeOnly('notApplicable', 'TLS 细节（证书/协议）属诊断信息，用例不用它做断言'),
  serverAddr: codeOnly('notApplicable', '服务端地址属诊断信息，用例不用它做断言'),
  status: step('expectResponse'),
  statusText: codeOnly('notApplicable', '状态文案是派生信息：断言用 expectedStatus（数字）表达'),
  text: codeOnly('notApplicable', '文本响应体读取属代码面：steps 不断言响应正文'),
  timing: codeOnly('notApplicable', '请求耗时属诊断信息，用例不用它做断言'),
  url: codeOnly('notApplicable', '实际请求 URL 属诊断信息；URL 断言用 expectURL 针对页面'),
};

/** Browser：浏览器进程管理归 automation 包，声明式面只暴露关闭 */
const BROWSER_PARITY: Readonly<Record<OfficialMembersOf<'Browser'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly('notApplicable', '符号方法（await using 语法糖），没有声明式等价入口'),
  addListener: codeOnly('notApplicable', '事件订阅要收回调，steps 不收函数（任何回调都只在 code 模式）'),
  bind: codeOnly('notApplicable', '绑定是调试期手动操作（配合 Playwright 工具），自动化链路不用'),
  browserType: codeOnly('notApplicable', '浏览器类型由运行选项 use.browserName 决定，不需要用例读取'),
  close: mcp('browser_close', '浏览器进程由框架托管，只能经官方 MCP 的 browser_close 关闭（不进编译产物）'),
  contexts: codeOnly('notApplicable', '上下文列表属运行期对象面：框架只管自己创建的单个上下文'),
  isConnected: codeOnly('notApplicable', '连接状态属诊断信息，用例不用它做断言'),
  newBrowserCDPSession: codeOnly('any-js', 'CDP 会话等于执行任意脚本/协议调用，属官方安全边界外'),
  newContext: codeOnly('notApplicable', '上下文由框架按运行选项创建，用例不手工新建'),
  newPage: codeOnly('notApplicable', '新建页面有页面级动作 newPage（context.newPage），不在 browser 面上重复开'),
  off: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调与订阅句柄'),
  on: codeOnly('notApplicable', '事件监听属代码面，steps 不暴露回调'),
  once: codeOnly('notApplicable', '一次性事件监听同 on：steps 不暴露回调'),
  prependListener: codeOnly('notApplicable', '监听器顺序控制属 Node EventEmitter 细节，与自动化语义无关'),
  removeAllListeners: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  removeListener: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  startTracing: codeOnly('any-js', 'trace 采集由运行选项 use.trace 统一开关，手工 tracing 属调试代码面'),
  stopTracing: codeOnly('any-js', 'trace 采集由运行选项 use.trace 统一开关，手工 tracing 属调试代码面'),
  unbind: codeOnly('notApplicable', '解绑是调试期手动操作，自动化链路不用'),
  version: codeOnly('notApplicable', '浏览器版本由启动期版本探测记录进运行报告，用例不读取'),
};

/** BrowserContext：默认超时与 trace 由运行选项承载，存储态走 MCP storage 组 */
const BROWSER_CONTEXT_PARITY: Readonly<Record<OfficialMembersOf<'BrowserContext'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly('notApplicable', '符号方法（await using 语法糖），没有声明式等价入口'),
  // 依据：storageLoad 发射器用 context.addCookies(authState.cookies) 应用 cookie 状态
  addCookies: step('storageLoad'),
  addInitScript: codeOnly('any-js', '注入任意 JS（页面启动前执行），属官方安全边界：steps 永不暴露 JS'),
  addListener: codeOnly('notApplicable', '事件订阅要收回调，steps 不收函数'),
  backgroundPages: codeOnly('notApplicable', '后台页列表属运行期对象面，steps 不枚举页面对象'),
  browser: codeOnly('notApplicable', 'Browser 句柄读取属运行期对象面，用例不需要拿句柄'),
  clearCookies: step('cookiesClear'),
  // 依据：权限由 use.permissions 配置键承载（与 grantPermissions 同族）
  clearPermissions: runOption('use'),
  // plan §4.10：时钟族走 clockInstall 起（同族的 fastForward/runFor/pauseAt/resume 见
  // STEP_FAMILY_OFFICIAL_CARRIERS —— 官方 Clock 实例没有独立类，整族共享这一个成员）
  clock: step('clockInstall'),
  close: mcp('browser_close', '上下文/浏览器关闭由框架生命周期管理，只经官方 MCP browser_close'),
  cookies: mcp('browser_storage_state', 'cookie 存储只经官方 MCP browser_storage_state 读写（不进编译产物）'),
  credentials: codeOnly('notApplicable', 'HTTP 凭据属运行选项 use.httpCredentials 的装配期配置，不在步骤里改'),
  debugger: codeOnly('notApplicable', '调试器句柄属调试期对象面，自动化链路不用'),
  exposeBinding: codeOnly('custom-fixture', '把函数暴露进页面属自定义桥接，需要代码注册回调'),
  exposeFunction: codeOnly('custom-fixture', '同 exposeBinding：页面回调函数只能在代码里注册'),
  grantPermissions: runOption('use'),
  isClosed: codeOnly('notApplicable', '关闭状态属诊断信息，用例不读取'),
  newCDPSession: codeOnly('any-js', 'CDP 会话等于执行任意协议脚本，属官方安全边界外'),
  newPage: step('newPage'),
  off: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  on: codeOnly('notApplicable', '事件监听属代码面，steps 不暴露回调'),
  once: codeOnly('notApplicable', '一次性监听同 on：steps 不暴露回调'),
  pages: step('switchPage'),
  prependListener: codeOnly('notApplicable', '监听器顺序控制属 Node EventEmitter 细节'),
  removeAllListeners: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  removeListener: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  request: codeOnly('notApplicable', '独立 request 上下文由契约的 apiRequest 动作（request fixture）承载'),
  route: step('route'),
  // 反向修正：框架 route 动作只发 fulfill/abort/continue/fallback，没有 HAR 逐条改写
  routeFromHAR: codeOnly('har-rewrite', 'HAR 按请求改写 body/header 属精细编辑，声明式 route 只覆盖四态拦截'),
  // 反向修正：框架没有 WebSocket 路由发射器（route 只覆盖 HTTP）
  routeWebSocket: codeOnly('notApplicable', 'WebSocket 路由没有对应声明式动作（route 只覆盖 HTTP），属能力缺口'),
  serviceWorkers: codeOnly('notApplicable', 'Service Worker 对象属运行期对象面，steps 不枚举'),
  setDefaultNavigationTimeout: runOption('timeoutMs'),
  setDefaultTimeout: runOption('timeoutMs'),
  setExtraHTTPHeaders: runOption('use'),
  setGeolocation: codeOnly('notApplicable', '地理定位属装配期配置（use.geolocation），不在步骤里改'),
  setHTTPCredentials: codeOnly('notApplicable', 'HTTP 凭据属装配期配置（use.httpCredentials），不在步骤里改'),
  setOffline: step('setOffline'),
  setStorageState: step('storageLoad'),
  storageState: step('storageSave'),
  tracing: runOption('trace'),
  unroute: step('unroute'),
  unrouteAll: step('unroute'),
  waitForEvent: codeOnly('notApplicable', '等等待事件要收 Promise/回调，声明式等待用 waitForRequest/waitForResponse'),
};

/** Dialog：官方 MCP 的 handle_dialog 工具是框架唯一的结构化入口 */
const DIALOG_PARITY: Readonly<Record<OfficialMembersOf<'Dialog'>, ParityEntry>> = {
  accept: step('dialogHandle'),
  defaultValue: codeOnly('notApplicable', 'prompt 默认值属诊断信息，用例只需给 accept 文本'),
  dismiss: step('dialogHandle'),
  message: codeOnly('notApplicable', '对话框文案属信息读取，打断言面会诱导做文案耦合'),
  page: codeOnly('notApplicable', '对话框所属页面句柄属运行期对象面'),
  type: codeOnly('notApplicable', '对话框类型（alert/confirm/prompt）由 dialogHandle 的行为隐式覆盖'),
};

/** Download：框架不落盘用户下载物，只在 code 模式处理 */
const DOWNLOAD_PARITY: Readonly<Record<OfficialMembersOf<'Download'>, ParityEntry>> = {
  cancel: codeOnly('notApplicable', '下载取消属代码面：waitForDownload 只负责等待并落盘'),
  createReadStream: codeOnly('any-js', '读取下载流要写 Node 文件流代码，属任意 JS 面'),
  delete: codeOnly('notApplicable', '删除下载文件属代码面：产物清理由框架 outputDir 负责'),
  failure: codeOnly('notApplicable', '下载失败原因属诊断信息，由运行报告承载'),
  page: codeOnly('notApplicable', '下载所属页面句柄属运行期对象面'),
  path: codeOnly('notApplicable', '落盘路径由 waitForDownload 的 savePath 决定，不需读取句柄'),
  saveAs: step('waitForDownload'),
  suggestedFilename: step('waitForDownload'),
  url: codeOnly('notApplicable', '下载 URL 属诊断信息，用例不用它做断言'),
};

/** Frame：与 Page 同构的动作/断言子集走结构化步骤，其余 code-only */
const FRAME_PARITY: Readonly<Record<OfficialMembersOf<'Frame'>, ParityEntry>> = {
  $: target('css'),
  $$: target('css'),
  $$eval: codeOnly('any-js', '在页面里跑任意 JS 并回收结果，属官方安全边界：steps 永不暴露 JS'),
  $eval: codeOnly('any-js', '同上：$eval 是选择器 + 任意 JS 的合体，steps 不表达'),
  addScriptTag: codeOnly('any-js', '向页面注入脚本标签（执行任意 JS），steps 不表达'),
  addStyleTag: codeOnly('notApplicable', '注入样式属页面改造手段，用例不该靠改样式推进流程'),
  check: step('check'),
  childFrames: codeOnly('notApplicable', '子 frame 列表属运行期对象面：跨 frame 用 target.by=frame 表达'),
  click: step('click'),
  content: codeOnly('notApplicable', '整页 HTML 快照属诊断信息：结构断言用 expectAriaSnapshot'),
  dblclick: step('dblclick'),
  dispatchEvent: step('dispatchEvent'),
  dragAndDrop: step('dragTo'),
  evaluate: codeOnly('any-js', '页面内跑 JS 属官方安全边界，steps 永不暴露'),
  evaluateHandle: codeOnly('any-js', '返回 JS 句柄继续操作，本质仍是任意 JS'),
  fill: step('fill'),
  focus: step('focus'),
  frameElement: codeOnly('notApplicable', 'frame 的 elementHandle 属运行期对象面：跨 frame 用 target.by=frame'),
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
  innerHTML: codeOnly('notApplicable', 'innerHTML 读取属代码面：属性断言用 expectAttribute/expectCSS'),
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
  name: codeOnly('notApplicable', 'frame 名称是装配期信息（name 属性），steps 的 target 用 frame 族表达'),
  // by:'page' 的承载：Frame.page 返回所属 Page（页面级目标的官方成员入口）
  page: target('page'),
  parentFrame: codeOnly('notApplicable', '父 frame 句柄属运行期对象面，steps 不反向导航'),
  press: step('press'),
  selectOption: step('select'),
  setChecked: step('check'),
  setContent: codeOnly('notApplicable', '整页替换 HTML 属页面改造手段，用例不该重写页面'),
  setInputFiles: step('setInputFiles'),
  // 依据：Frame.tap(selector) 是 locator.tap() 的旧别名（官方已标记 deprecated），承载同一动作
  tap: step('locatorTap'),
  textContent: step('expectText'),
  title: step('expectTitle'),
  type: step('type'),
  uncheck: step('uncheck'),
  url: step('expectURL'),
  waitForFunction: codeOnly('any-js', '等待任意 JS 条件成立，属官方安全边界：steps 用 waitFor/期望断言收敛'),
  waitForLoadState: step('waitForLoadState'),
  waitForNavigation: codeOnly('notApplicable', '导航等待已由 waitForURL/waitForLoadState 覆盖（deprecated 别名）'),
  waitForSelector: step('waitFor'),
  waitForTimeout: step('waitForTimeout'),
  waitForURL: step('waitForURL'),
  webmcp: codeOnly('notApplicable', 'WebMCP 工具调用是实验性页面能力，框架不聚合（MCP 面自有工具）'),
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
  owner: codeOnly('notApplicable', '反向查 owner 属调试导航能力，steps 只做正向定位链'),
};

/** Keyboard：只有 press 有结构化步骤（步骤的 key 字段） */
const KEYBOARD_PARITY: Readonly<Record<OfficialMembersOf<'Keyboard'>, ParityEntry>> = {
  down: step('keyboardDown'),
  insertText: codeOnly('notApplicable', '插入不派发按键事件的文本（输入法模拟），逐字输入有 type 动作'),
  press: step('press'),
  type: step('type'),
  up: step('keyboardUp'),
};

/** Locator：动作/断言走步骤与目标，其余能力只在 code 模式 */
const LOCATOR_PARITY: Readonly<Record<OfficialMembersOf<'Locator'>, ParityEntry>> = {
  all: codeOnly('notApplicable', '枚举全部匹配元素属运行期对象面：断言数量用 expectCount'),
  allInnerTexts: codeOnly('notApplicable', '批量文本读取属代码面：逐元素断言用 target 链 + expectText'),
  allTextContents: codeOnly('notApplicable', '批量文本读取属代码面（textContent 变体），steps 不聚合'),
  and: target('and'),
  // 依据：ariaSnapshot 动作 → locator.ariaSnapshot()
  ariaSnapshot: step('ariaSnapshot'),
  ariaSnapshotJSON: codeOnly('notApplicable', '结构化 aria 快照（JSON）属数据面：步骤用 ariaSnapshot/expectAriaSnapshot'),
  blur: step('blur'),
  boundingBox: codeOnly('notApplicable', '几何位置读取属代码面：可见性用 expectInViewport，坐标点击用 mouseClick'),
  check: step('check'),
  clear: step('clear'),
  click: step('click'),
  contentFrame: target('frame'),
  count: step('expectCount'),
  dblclick: step('dblclick'),
  describe: codeOnly('notApplicable', '可访问性描述文本读取属代码面：断言用 expectAttribute/expectText'),
  description: codeOnly('notApplicable', '同 describe：描述文本不是声明式断言目标'),
  dispatchEvent: step('dispatchEvent'),
  dragTo: step('dragTo'),
  drop: step('dragTo'),
  elementHandle: codeOnly('notApplicable', '元素句柄属运行期对象面：声明式步骤只用定位器与断言'),
  elementHandles: codeOnly('notApplicable', '句柄数组属运行期对象面，steps 不持有句柄'),
  evaluate: codeOnly('any-js', '页面内跑 JS 属官方安全边界，steps 永不暴露'),
  evaluateAll: codeOnly('any-js', '批量任意 JS 执行，同 evaluate'),
  evaluateHandle: codeOnly('any-js', '返回 JS 句柄继续操作，本质仍是任意 JS'),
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
  hideHighlight: codeOnly('notApplicable', '高亮是调试期可视化辅助，自动化链路不依赖'),
  highlight: cli('highlight', '元素高亮只经官方 CLI highlight 命令做调试，不进编译产物'),
  hover: step('hover'),
  innerHTML: codeOnly('notApplicable', 'innerHTML 读取属代码面：属性/样式断言用 expectAttribute/expectCSS'),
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
  normalize: codeOnly('notApplicable', '空白归一化是链式选项（normalize-space），steps 用 exact 表达匹配口径'),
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
  selectText: codeOnly('notApplicable', '文本选择属代码面：取值/输入分别有 expectValue 与 fill'),
  setChecked: step('check'),
  setInputFiles: step('setInputFiles'),
  // 改判（plan 附录 B 第 4 条）：Locator.tap 从 code-only 迁出 —— 官方 locator.tap() 有声明式承载
  // （依赖 context hasTouch: true，见 actions.ts 的 tap/locatorTap 说明与自动化的 TOUCH_REQUIRES_HASTOUCH 告警）
  tap: step('locatorTap'),
  textContent: step('expectText'),
  toString: codeOnly('notApplicable', '对象字符串化是调试输出，与自动化语义无关'),
  type: codeOnly('notApplicable', 'deprecated 别名：逐字输入走 pressSequentially（动作 type）'),
  uncheck: step('uncheck'),
  // 依据：expectVisible → toBeVisible()（visible 属性是同义查询）
  visible: step('expectVisible'),
  waitFor: step('waitFor'),
  waitForFunction: codeOnly('any-js', '等待任意 JS 条件成立，属官方安全边界：steps 用 waitFor/期望断言收敛'),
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
  toBeEmpty: codeOnly('notApplicable', '空内容断言属断言族缺口（22 条里未含），不是不可声明化'),
  toBeEnabled: step('expectEnabled'),
  toBeFocused: step('expectFocused'),
  toBeHidden: step('expectHidden'),
  toBeInViewport: step('expectInViewport'),
  toBeVisible: step('expectVisible'),
  toContainClass: codeOnly('notApplicable', '子串 class 断言属断言族缺口（expectClass 只做整体匹配）'),
  toContainText: step('expectText'),
  toHaveAccessibleDescription: codeOnly('notApplicable', '可访问性描述断言属断言族缺口，尚未结构化'),
  toHaveAccessibleErrorMessage: codeOnly('notApplicable', '可访问性错误文案断言属断言族缺口，尚未结构化'),
  toHaveAccessibleName: codeOnly('notApplicable', '可访问性名称断言属断言族缺口，尚未结构化'),
  toHaveAttribute: step('expectAttribute'),
  toHaveCSS: step('expectCSS'),
  toHaveClass: step('expectClass'),
  toHaveCount: step('expectCount'),
  toHaveId: codeOnly('notApplicable', 'id 断言可用 expectAttribute(name=id) 表达，不单独开动作'),
  toHaveJSProperty: codeOnly('any-js', 'JS 属性断言要读页面对象属性，属任意 JS 面'),
  toHaveRole: codeOnly('notApplicable', '角色断言属断言族缺口：定位已用 role，断言尚未结构化'),
  toHaveScreenshot: step('expectScreenshot'),
  toHaveText: step('expectText'),
  toHaveValue: step('expectValue'),
  // 反向修正：expectValue 只发 toHaveValue(单个字符串)，不支持 toHaveValues(数组)
  toHaveValues: codeOnly('notApplicable', '多值断言属断言族缺口：expectValue 只收单个字符串'),
  toMatchAriaSnapshot: step('expectAriaSnapshot'),
};

/**
 * Mouse：坐标级操作**全部**由 N4 动作族承载（plan §5 N4 / 附录 B 第 1–2 条）。
 *
 * 改判前的两处失真（案例 E 的根因）：
 * - click → step('rightclick')：locator 右击是「元素的右按钮点击」，不是「坐标点击」——不等价；
 * - down/up → mcp('browser_mouse_*')：MCP 工具不进编译产物，步骤里根本发不出来。
 * 结果整族 6 个成员只有 move/wheel 是真 step，报表却按「有唯一归类」算 100%。
 * 现在 click/dblclick/down/up 都落到 N4 动作上，Mouse 族 6/6 全是 step。
 */
const MOUSE_PARITY: Readonly<Record<OfficialMembersOf<'Mouse'>, ParityEntry>> = {
  click: step('mouseClick'),
  // 依据：官方 page.mouse.dblclick(x, y) 就是同一坐标连按两次，等价 mouseClick(x, y, { clickCount: 2 })
  dblclick: step('mouseClick'),
  // 依据：官方 Mouse.down 不收坐标；框架的 mouseDown 先 page.mouse.move(x, y) 再 down
  down: step('mouseDown'),
  move: step('mouseMove'),
  // 依据：同上，official up 不收坐标，框架先 move 再 up
  up: step('mouseUp'),
  wheel: step('mouseWheel'),
};

/** Page：导航/动作/断言/截图走结构化步骤，网络与调试能力走 MCP 或 code-only */
const PAGE_PARITY: Readonly<Record<OfficialMembersOf<'Page'>, ParityEntry>> = {
  '[Symbol.asyncDispose]': codeOnly('notApplicable', '符号方法（await using 语法糖），没有声明式等价入口'),
  $: target('css'),
  $$: target('css'),
  $$eval: codeOnly('any-js', '选择器 + 任意 JS 执行，属官方安全边界：steps 永不暴露 JS'),
  $eval: codeOnly('any-js', '同上：$eval 在页面里跑任意 JS 并回收结果'),
  addInitScript: codeOnly('any-js', '页面启动前注入任意 JS，属官方安全边界'),
  addListener: codeOnly('notApplicable', '事件订阅要收回调，steps 不收函数'),
  addLocatorHandler: codeOnly('any-js', '拦截定位器命中要写回调（可含任意 JS），属代码面'),
  addScriptTag: codeOnly('any-js', '注入脚本标签即执行任意 JS'),
  addStyleTag: codeOnly('notApplicable', '注入样式属页面改造手段，用例不该靠改样式推进流程'),
  ariaSnapshot: step('ariaSnapshot'),
  ariaSnapshotJSON: codeOnly('notApplicable', '结构化 aria 快照（JSON）属数据面：步骤用 ariaSnapshot/expectAriaSnapshot'),
  bringToFront: codeOnly('notApplicable', '把标签页提到前台属人工交互，自动化不需要'),
  cancelPickLocator: cli('generate-locator', '定位器拾取/取消是官方 CLI 调试面能力，不进编译产物'),
  check: step('check'),
  clearConsoleMessages: codeOnly('notApplicable', '控制台消息清空属调试辅助，断言面不读控制台'),
  clearPageErrors: codeOnly('notApplicable', '页面错误清空属调试辅助，错误由运行报告承载'),
  click: step('click'),
  // plan §4.10：page.clock 从 code-only 迁到结构化动作族（clockInstall 是同族入口）
  clock: step('clockInstall'),
  close: step('closePage'),
  consoleMessages: mcp('browser_console_messages', '控制台消息只经官方 MCP browser_console_messages 读取（诊断面）'),
  content: codeOnly('notApplicable', '整页 HTML 快照属诊断信息：结构断言用 expectAriaSnapshot'),
  context: codeOnly('notApplicable', '上下文句柄属运行期对象面：上下文能力有 storage/route 等专用动作'),
  coverage: codeOnly('any-js', 'JS 覆盖率采集属调试面，需要代码开关与产物解析'),
  dblclick: step('dblclick'),
  dispatchEvent: step('dispatchEvent'),
  dragAndDrop: step('dragTo'),
  emulateMedia: step('emulateMedia'),
  evaluate: codeOnly('any-js', '页面内跑 JS 属官方安全边界，steps 永不暴露'),
  evaluateHandle: codeOnly('any-js', '返回 JS 句柄继续操作，本质仍是任意 JS'),
  exposeBinding: codeOnly('custom-fixture', '把函数暴露进页面属自定义桥接，需要代码注册回调'),
  exposeFunction: codeOnly('custom-fixture', '同 exposeBinding：页面回调函数只能在代码里注册'),
  fill: step('fill'),
  // 依据：focus 动作 → locator.focus()（Page.focus 是同一能力的 selector 版）
  focus: step('focus'),
  frame: codeOnly('notApplicable', '按 name/url 取子 frame 属运行期对象面：跨 frame 用 target.by=frame'),
  frameLocator: target('frame'),
  frames: codeOnly('notApplicable', 'frame 列表属运行期对象面：steps 直接按 frame 定位，不枚举句柄'),
  // 依据：expectAttribute → toHaveAttribute(name, value)
  getAttribute: step('expectAttribute'),
  getByAltText: target('alt'),
  getByLabel: target('label'),
  getByPlaceholder: target('placeholder'),
  getByRef: codeOnly('notApplicable', '按 AI 快照引用取元素是实验性能力，与框架语义定位族不重叠'),
  getByRole: target('role'),
  getByTestId: target('testId'),
  getByText: target('text'),
  getByTitle: target('title'),
  goBack: step('goBack'),
  goForward: step('goForward'),
  goto: step('goto'),
  hideHighlight: codeOnly('notApplicable', '高亮是调试期可视化辅助，自动化链路不依赖'),
  hover: step('hover'),
  innerHTML: codeOnly('notApplicable', 'innerHTML 读取属代码面：属性/样式断言用 expectAttribute/expectCSS'),
  innerText: step('expectText'),
  inputValue: step('expectValue'),
  // 依据：expectChecked → toBeChecked()
  isChecked: step('expectChecked'),
  isClosed: codeOnly('notApplicable', '页面关闭状态属诊断信息，用例不读取'),
  // 依据：expectDisabled → toBeDisabled()
  isDisabled: step('expectDisabled'),
  // 依据：expectEditable → toBeEditable()
  isEditable: step('expectEditable'),
  // 依据：expectEnabled → toBeEnabled()
  isEnabled: step('expectEnabled'),
  // 依据：expectHidden → toBeHidden()
  isHidden: step('expectHidden'),
  isVisible: step('expectVisible'),
  keyboard: codeOnly('notApplicable', '键盘对象句柄属运行期对象面：按键有 press/keyboardDown/keyboardUp 动作'),
  localStorage: codeOnly('notApplicable', 'localStorage 读写属代码面：存储态用 storageSave/storageLoad 承载'),
  locator: target('css'),
  mainFrame: codeOnly('notApplicable', '主 frame 句柄属运行期对象面，steps 不需要拿句柄'),
  mouse: codeOnly('notApplicable', '鼠标对象句柄属运行期对象面：坐标动作已有 mouseClick/mouseMove 等'),
  off: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  on: codeOnly('notApplicable', '事件监听属代码面，steps 不暴露回调'),
  once: codeOnly('notApplicable', '一次性监听同 on：steps 不暴露回调'),
  opener: codeOnly('notApplicable', 'opener 页面句柄属运行期对象面：多标签用 switchPage 表达'),
  pageErrors: codeOnly('notApplicable', '页面错误列表属诊断信息，由运行报告承载'),
  pause: excluded('pause 会挂起会话等待人工恢复，自动化链路里会永久占住 worker，框架禁止使用'),
  pdf: step('pdf'),
  pickLocator: cli('generate-locator', '定位器拾取是官方 CLI 调试面能力，用于写步骤时取事实，不进编译产物'),
  prependListener: codeOnly('notApplicable', '监听器顺序控制属 Node EventEmitter 细节，与自动化语义无关'),
  press: step('press'),
  reload: step('reload'),
  removeAllListeners: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  removeListener: codeOnly('notApplicable', '事件退订属代码面，steps 不暴露回调句柄'),
  removeLocatorHandler: codeOnly('any-js', '移除定位器拦截器要配对代码注册的处理器，属代码面'),
  request: codeOnly('notApplicable', '独立 request 上下文由契约的 apiRequest 动作（request fixture）承载'),
  requestGC: codeOnly('notApplicable', '手动触发 GC 属调试手段，自动化链路不用'),
  requests: mcp('browser_network_requests', '网络请求记录只经官方 MCP browser_network_requests 读取（诊断面）'),
  route: step('route'),
  routeFromHAR: codeOnly('har-rewrite', 'HAR 按请求改写 body/header 属精细编辑：声明式 route 只覆盖四态拦截'),
  routeWebSocket: codeOnly('notApplicable', 'WebSocket 路由没有对应声明式动作（route 只覆盖 HTTP），属能力缺口'),
  screencast: codeOnly('notApplicable', '录屏属取证辅助，框架用截图/trace 作为证据'),
  screenshot: step('screenshot'),
  selectOption: step('select'),
  sessionStorage: codeOnly('notApplicable', 'sessionStorage 读写属代码面：存储态用 storageSave/storageLoad 承载'),
  setChecked: step('check'),
  setContent: codeOnly('notApplicable', '整页替换 HTML 属页面改造手段，用例不该重写页面'),
  setDefaultNavigationTimeout: runOption('timeoutMs'),
  setDefaultTimeout: runOption('timeoutMs'),
  setExtraHTTPHeaders: runOption('use'),
  setInputFiles: step('setInputFiles'),
  setViewportSize: step('setViewport'),
  // 依据：Page.tap(selector) 同 Frame.tap，是 locator.tap() 的旧别名（deprecated）
  tap: step('locatorTap'),
  textContent: step('expectText'),
  title: step('expectTitle'),
  // 改判（plan 附录 B 第 3 条）：Touchscreen.tap 从 code-only 迁出为 step('tap')。
  // 官方 Touchscreen 实例只有 tap 一个成员，因此这一行就是整个触屏坐标面。
  touchscreen: step('tap'),
  type: step('type'),
  uncheck: step('uncheck'),
  unroute: step('unroute'),
  unrouteAll: step('unroute'),
  url: step('expectURL'),
  video: runOption('video'),
  // 依据：初始视口由 use.viewport 配置键承载（运行期改视口用 setViewport 动作）
  viewportSize: runOption('use'),
  waitForEvent: codeOnly('notApplicable', '等待任意事件要收 Promise/回调：结构化等待用 waitForRequest/waitForResponse'),
  waitForFunction: codeOnly('any-js', '等待任意 JS 条件成立，属官方安全边界：steps 用 waitFor/期望断言收敛'),
  waitForLoadState: step('waitForLoadState'),
  waitForNavigation: codeOnly('notApplicable', '导航等待已由 waitForURL/waitForLoadState 覆盖（deprecated 别名）'),
  waitForRequest: step('waitForRequest'),
  waitForResponse: step('waitForResponse'),
  waitForSelector: step('waitFor'),
  waitForTimeout: step('waitForTimeout'),
  waitForURL: step('waitForURL'),
  webmcp: codeOnly('notApplicable', 'WebMCP 工具调用是实验性页面能力，框架不聚合（MCP 面自有工具）'),
  workers: codeOnly('notApplicable', 'Worker 句柄属运行期对象面，steps 不枚举 worker'),
};

/** PageAssertions：URL / 标题断言有专用步骤，其余 code-only */
const PAGE_ASSERTIONS_PARITY: Readonly<Record<OfficialMembersOf<'PageAssertions'>, ParityEntry>> = {
  not: codeOnly('notApplicable', '页面断言取反没有声明式形态：否定断言请用对应的 expectUnchecked 等动作'),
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
  context: codeOnly('custom-fixture', '夹具由框架按需注入（newPage/storageSave 等自动带上），不暴露给用户声明'),
  mount: codeOnly('custom-fixture', '组件挂载夹具（实验性）需要自定义 fixture 与组件运行时，属注入面'),
  page: codeOnly('custom-fixture', 'page 夹具由编译器自动注入，用户不需要也不能声明它'),
  request: codeOnly('custom-fixture', 'request 夹具由编译器在 apiRequest 步骤里自动注入，用户不声明'),
};

/** TestType：官方 test 内核由编译器生成 spec 时使用；超时由运行选项统一收敛 */
const TEST_TYPE_PARITY: Readonly<Record<OfficialMembersOf<'TestType'>, ParityEntry>> = {
  abort: codeOnly('runtime-control-flow', '运行期中止用例属命令式控制流，steps 是静态声明'),
  afterAll: codeOnly('server-orchestration', '整文件级钩子属编排面：框架生成的 spec 自己排版，不开放给步骤'),
  afterEach: codeOnly('server-orchestration', '每条用例级钩子属编排面，由编译器排版'),
  beforeAll: codeOnly('server-orchestration', '整文件级钩子属编排面：登录态用 setup 项目承载'),
  beforeEach: codeOnly('server-orchestration', '每条用例级钩子属编排面，由编译器排版'),
  describe: caseConfig('serial'),
  expect: codeOnly('notApplicable', 'expect 由编译器在生成 spec 时注入，用户只写声明式断言动作'),
  extend: codeOnly('custom-fixture', '自定义 fixture 与依赖注入是 7 类不可声明化之一，只能 code 模式'),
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
 *
 * P0-5 补口（t15）：关闭「第二个裸报覆盖率的出口」——
 * 以前 meta 只有 coverage 单值，消费方读 meta 会以为覆盖率就是那个数（其实是归类率）。
 * 现在把两条指标并列给出，coverage 明确为 classificationRate 的兼容别名。
 *
 * t18 修正（评审 F-摘要必填）：这四个字段是 paritySummary() **必然产出**的，
 * 写成 optional 会让「实现漏发某个指标」变成静默通过（schema 比现实更宽松＝门禁失效）。
 * 因此改为**必填**；需要读历史快照（t15 之前的响应形状）时用 parityMetaSummaryLegacySchema。
 */
export const parityMetaSummarySchema = z
  .object({
    /** 生成清单时的官方包版本 */
    officialVersion: z.string().min(1),
    /**
     * 已归类覆盖率（0..100）。
     * **兼容别名**：恒等于 classificationRate；新代码请读 classificationRate。
     */
    coverage: z.number().min(0).max(100),
    /** 【指标一】归类率（= coverage 的规范名，两者恒等） */
    classificationRate: z.number().min(0).max(100),
    /** 【指标二】可声明化覆盖率（equivalence=exact 且可编译 / 可声明化成员） */
    declarableCoverageRate: z.number().min(0).max(100),
    /** 可声明化覆盖率的分子/分母（只看百分比回答不了「差多少」） */
    declarable: z
      .object({
        declarableMembers: z.number().int().nonnegative(),
        exactDeclarableMembers: z.number().int().nonnegative(),
      })
      .strict(),
    /** 对齐门禁结论（与 GET /api/v1/parity 的 gate.ok 同源） */
    gateOk: z.boolean(),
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

/**
 * 历史快照兼容 schema（只用于**读取**旧数据：t15 之前 meta 摘要只有 6 个字段）。
 *
 * 纪律：新响应一律用 parityMetaSummarySchema 校验（四个双指标字段必填）；
 * 只有「翻旧快照/旧导出」这类读路径才用本 schema —— 它把那四个字段放回可选，
 * 其余字段与 strict 规则完全一致，避免旧数据读不出来。
 */
export const parityMetaSummaryLegacySchema = parityMetaSummarySchema.partial({
  classificationRate: true,
  declarableCoverageRate: true,
  declarable: true,
  gateOk: true,
});

export type LegacyParityMetaSummary = z.infer<typeof parityMetaSummaryLegacySchema>;

/** 官方成员引用（class + member） */
export interface ParityMemberRef {
  readonly class: string;
  readonly member: string;
}

/** policy-excluded 明细（含中文原因） */
export interface ParityExclusion extends ParityMemberRef {
  readonly reason: string;
}

/** 可声明化统计（双指标里「可声明化覆盖率」的分子 / 分母 / 坏载体明细） */
export interface DeclarableStats {
  /**
   * 分母：可声明化成员数 = kind 属于 STRUCTURED_PARITY_KINDS（step / target / runOption / caseConfig）
   * 且官方确实存在的成员。工具面（mcp / cli）与 code-only 不进分母 —— 它们本就不承诺可声明化。
   */
  readonly declarableMembers: number;
  /** 分子：其中 equivalence=exact 且承载值在契约词表里可编译的成员数 */
  readonly exactDeclarableMembers: number;
  /** 承载值不在 PARITY_VALUE_VOCABULARY 里的结构化成员（门禁必须为空；非空＝映射指向了不存在的动作） */
  readonly brokenCarriers: readonly ParityMemberRef[];
}

/** 邻域 lint 违规项：类名 + 成员名（门禁日志能直接定位到具体一行映射） */
export interface ParityNeighborhoodViolation {
  readonly class: string;
  readonly member: string;
  readonly kind: ParityKind;
  readonly message: string;
}

/** 对齐计算结果 */
export interface ParityReport {
  /** 生成清单时的官方包版本（与 PLAYWRIGHT_VERSION 必须一致） */
  readonly officialVersion: string;
  /**
   * 【指标一：归类率】已归类官方成员 / 官方成员总数（0..100）。
   * 口径：每个官方成员在表里有且只有一条映射（唯一归类），与等价性无关。
   * coverage 是它的历史别名（apps/api 与前端沿用），两者恒等。
   */
  readonly coverage: number;
  /** 同 coverage：归类率（0..100），命名与报表口径对齐 */
  readonly classificationRate: number;
  /**
   * 【指标二：可声明化覆盖率】equivalence=exact 且可编译的结构化承载成员 / 可声明化成员（0..100）。
   * 口径：分母 = kind 属于 step / target / runOption / caseConfig 的官方成员；
   * 分子只数 exact 且承载值可编译的成员。partial（打折等价）、tool-only（工具面）、
   * code-only 一律不计入分子 —— 这正是案例 E 被单一归类率掩盖的地方。
   */
  readonly declarableCoverageRate: number;
  /** 可声明化统计的分子 / 分母 / 坏载体明细（报表与门禁复算用） */
  readonly declarable: DeclarableStats;
  /** 官方有、映射表没有的成员（门禁必须为空） */
  readonly unclassified: readonly ParityMemberRef[];
  /** 映射表有、官方已没有的成员（门禁必须为空） */
  readonly staleEntries: readonly ParityMemberRef[];
  /** 明确不做的成员（每条都带中文原因） */
  readonly exclusions: readonly ParityExclusion[];
  /** 邻域 lint 违规（门禁必须为空）：同族已有 step 时，code-only / mcp / cli 必须写 why */
  readonly neighborhoodViolations: readonly ParityNeighborhoodViolation[];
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

/** kind 是否属于结构化面（「可声明化覆盖率」的分母口径） */
export function isStructuredParityKind(kind: ParityKind): kind is StructuredParityKind {
  return (STRUCTURED_PARITY_KINDS as readonly string[]).includes(kind);
}

/** 结构化承载值是否可编译（只有落在契约词表里的值才可能被编译器发射） */
export function isCarrierCompilable(entry: ParityEntry): boolean {
  if (!isStructuredParityKind(entry.kind)) return false;
  return (PARITY_VALUE_VOCABULARY[entry.kind] as readonly string[]).includes(entry.value);
}

/** 遍历「官方有 + 表里有」的成员（hasOwn 避开 toString 这类名字命中原型链） */
function forEachMappedMember(
  parity: PartialParityMap,
  surface: ParitySurfaceInput,
  visit: (className: string, member: string, entry: ParityEntry) => void,
): void {
  const classMaps = parity as Readonly<Record<string, Readonly<Record<string, ParityEntry>> | undefined>>;
  for (const className of surface.classes) {
    const mapped = classMaps[className];
    if (mapped === undefined) continue;
    for (const member of surface.surfaces[className] ?? []) {
      if (!Object.hasOwn(mapped, member.name)) continue;
      const entry = mapped[member.name];
      if (entry === undefined) continue;
      visit(className, member.name, entry);
    }
  }
  const configMapped = classMaps.PlaywrightTestConfig;
  if (configMapped !== undefined) {
    for (const key of surface.configKeys) {
      if (!Object.hasOwn(configMapped, key)) continue;
      const entry = configMapped[key];
      if (entry === undefined) continue;
      visit('PlaywrightTestConfig', key, entry);
    }
  }
}

/**
 * 可声明化统计（纯函数）：双指标里「可声明化覆盖率」的分子 / 分母。
 *
 * 分母 = kind 属于 step / target / runOption / caseConfig 的**官方**成员；
 * 分子 = 其中 equivalence=exact 且承载值可编译（落在 PARITY_VALUE_VOCABULARY）的成员。
 * partial / tool-only / code-only 不计入分子（它们都不是「可声明地等价」）。
 */
export function collectDeclarableStats(
  parity: PartialParityMap = OFFICIAL_PARITY,
  surface: ParitySurfaceInput = readOfficialSurface(),
): DeclarableStats {
  let declarableMembers = 0;
  let exactDeclarableMembers = 0;
  const brokenCarriers: ParityMemberRef[] = [];
  forEachMappedMember(parity, surface, (className, member, entry) => {
    if (!isStructuredParityKind(entry.kind)) return;
    declarableMembers += 1;
    const compilable = isCarrierCompilable(entry);
    if (!compilable) brokenCarriers.push({ class: className, member });
    if (entry.equivalence === 'exact' && compilable) exactDeclarableMembers += 1;
  });
  return { declarableMembers, exactDeclarableMembers, brokenCarriers };
}

/**
 * 邻域 lint（plan §5 N0 / §7 对齐门禁）：防「兄弟成员被掩盖」。
 *
 * 规则：同一官方类内只要存在 kind=step 的承载，该族其余成员若为 code-only / mcp / cli，
 * 就必须写非空中文 why —— 族内已经证明这个能力面可以结构化，兄弟成员却悄悄退回
 * 代码面 / 工具面，就必须给出理由，否则报违规（类名 + 成员名 + 说明）。
 *
 * 纪律：这是第二层门禁；第一层是 ParityEntry 的类型（code-only / mcp / cli 的 why 必填）。
 */
export function lintParityNeighborhoods(parity: PartialParityMap = OFFICIAL_PARITY): ParityNeighborhoodViolation[] {
  const surface = readOfficialSurface();
  const classMaps = parity as Readonly<Record<string, Readonly<Record<string, ParityEntry>> | undefined>>;
  const violations: ParityNeighborhoodViolation[] = [];
  const classNames: string[] = [...surface.classes, 'PlaywrightTestConfig'];
  for (const className of classNames) {
    const mapped = classMaps[className];
    if (mapped === undefined) continue;
    const entries = Object.entries(mapped);
    const hasStep = entries.some(([, entry]) => entry.kind === 'step');
    if (!hasStep) continue;
    for (const [member, entry] of entries) {
      if (entry.kind !== 'code-only' && entry.kind !== 'mcp' && entry.kind !== 'cli') continue;
      const why = entry.why;
      if (typeof why === 'string' && why.trim() !== '') continue;
      violations.push({
        class: className,
        member,
        kind: entry.kind,
        message:
          className +
          '.' +
          member +
          '（' +
          entry.kind +
          '）在同族已有 step 承载时缺少 why：必须说明为什么退回代码面 / 工具面，否则属于静默降级',
      });
    }
  }
  return violations;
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

  // 双指标（plan §5 N0）：两个数的分子/分母完全不同，必须并列，禁止裸报一个 100%。
  const classificationRate = total === 0 ? 0 : Math.round((classified / total) * 10000) / 100;
  const declarable = collectDeclarableStats(parity, surface);
  const declarableCoverageRate =
    declarable.declarableMembers === 0
      ? 0
      : Math.round((declarable.exactDeclarableMembers / declarable.declarableMembers) * 10000) / 100;
  return {
    officialVersion: surface.officialVersion,
    // coverage 保留为 classificationRate 的历史别名（apps/api 与前端仍在读）
    coverage: classificationRate,
    classificationRate,
    declarableCoverageRate,
    declarable,
    unclassified,
    staleEntries,
    exclusions,
    neighborhoodViolations: lintParityNeighborhoods(parity),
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
