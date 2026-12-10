/**
 * 前端消费的 HTTP 合同类型，逐字段对应 docs/api-contract.md（v1.0 冻结）。
 *
 * 纪律：
 * - 只在这里声明「后端已合同化」的字段；不得发明接口或字段。
 * - 与 packages/contracts 重叠的枚举/常量从合同包导入（单一来源），其余
 *   因合同包当前只导出了少量公共类型，在前端按合同文档镜像声明。
 */
import type {
  ArtifactKind as ContractArtifactKind,
  AttributionDimension,
  AttributionSignal,
  BaselineChangeKind,
  ComparisonChange,
  ConclusionKind,
  ContrastInput,
  ContrastMatrix,
  ContrastVerdict,
  EscalationChannel,
  EscalationResult,
  EvidenceGate,
  EvidenceKind,
  FlakyBudget,
  ItemOutcome,
  ParityNeighborhoodViolation as ContractParityNeighborhoodViolation,
  RunAttribution,
  RunBaselineChange,
  RunBaselineChangeList,
  RunEscalation,
  RunItemDiagnosis,
  RunStatus,
  RunValidateOptions,
  Selection,
  SelectionMode,
  UpdateSnapshotMode,
} from '@pw-auto/contracts';
import {
  ACTION_GROUPS as GENERATED_ACTION_GROUPS,
  PIPELINE_MAX_DEPTH as GENERATED_PIPELINE_MAX_DEPTH,
  PIPELINE_MAX_OPS as GENERATED_PIPELINE_MAX_OPS,
  ROLE_STATE_FLAGS as GENERATED_ROLE_STATE_FLAGS,
  STEP_ACTIONS as GENERATED_STEP_ACTIONS,
  STEP_ACTIONS_V1 as GENERATED_STEP_ACTIONS_V1,
  STRICT_MODES as GENERATED_STRICT_MODES,
  TARGET_BY as GENERATED_TARGET_BY,
  TARGET_BY_V1 as GENERATED_TARGET_BY_V1,
  TARGET_OPS as GENERATED_TARGET_OPS,
} from './step-meta.generated.ts';

export type {
  AttributionDimension,
  AttributionSignal,
  BaselineChangeKind,
  ComparisonChange,
  ConclusionKind,
  ContrastInput,
  ContrastMatrix,
  ContrastVerdict,
  EscalationChannel,
  EscalationResult,
  EvidenceGate,
  EvidenceKind,
  FlakyBudget,
  ItemOutcome,
  RunAttribution,
  RunBaselineChange,
  RunBaselineChangeList,
  RunEscalation,
  RunItemDiagnosis,
  RunStatus,
  Selection,
  SelectionMode,
  UpdateSnapshotMode,
};

/** 通用分页容器，见 api-contract §0.1 / 附录 A.2 */
export interface PageResult<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** GET /api/health，见 §1.1 */
export interface Health {
  status: 'ok' | 'degraded';
  uptimeMs: number;
  db: 'ok' | 'error';
  version: string;
}

/** GET /api/v1/meta，见 §1.2 */
export interface Meta {
  app: { name: string };
  versions: {
    node: string;
    playwright: string;
    playwrightCliPath: string;
    browser: { name: string; channel?: string; version?: string };
    os: string;
  };
  limits: {
    runTimeoutMs: number;
    caseTimeoutMs: number;
    maxConcurrentRuns: number;
    keepRuns: number;
    bodyLimitBytes: number;
  };
  env: {
    bindHost: string;
    port: number;
    dataDir: string;
    staticDir: string | null;
    corsOrigins: string[];
  };
  capabilities: {
    mcp: { enabled: boolean; sessions: number };
    cli: { enabled: boolean; unsafeEnabled: boolean };
    agents: { entries: AgentEntry[] };
    sse: boolean;
    unsafeTools: boolean;
    /** v4 增量（可选）：被测系统与登录态能力 */
    auth?: {
      enabled: boolean;
      systems: number;
      capture: { upload: boolean; cli: boolean; mcp: boolean; localBrowser: boolean };
    };
  };
}

// ── 定位器 v2（v1 八族逐字段兼容 + xpath/page/frame/pipeline 增量）───────
// 元数据单一来源：api/step-meta.generated.ts（由 packages/contracts 生成，勿手改）

/** 全量定位族（v1 八族在前，保证旧值不变） */
export const TARGET_BY = GENERATED_TARGET_BY;
export type TargetBy = (typeof TARGET_BY)[number];
/** v1 的 8 个定位族 */
export const TARGET_BY_V1 = GENERATED_TARGET_BY_V1;
export type TargetByV1 = (typeof TARGET_BY_V1)[number];
/** pipeline 算子（与官方 Locator / FrameLocator 方法一一对应） */
export const TARGET_OPS = GENERATED_TARGET_OPS;
export type TargetOp = (typeof TARGET_OPS)[number];
/** role 的布尔状态筛选 */
export const ROLE_STATE_FLAGS = GENERATED_ROLE_STATE_FLAGS;
export type RoleStateFlag = (typeof ROLE_STATE_FLAGS)[number];
/** 单个 pipeline 最多算子数 */
export const PIPELINE_MAX_OPS = GENERATED_PIPELINE_MAX_OPS;
/** pipeline 最大嵌套层数 */
export const PIPELINE_MAX_DEPTH = GENERATED_PIPELINE_MAX_DEPTH;

/** v1：role 定位（字段冻结） */
export interface RoleTargetV1 {
  by: 'role';
  role: string;
  name?: string;
  exact?: boolean;
  level?: number;
}

/** v2：role 定位（v1 字段 + 状态筛选） */
export interface RoleTarget extends RoleTargetV1 {
  checked?: boolean;
  disabled?: boolean;
  expanded?: boolean;
  includeHidden?: boolean;
  pressed?: boolean;
  selected?: boolean;
}

export interface TestIdTarget {
  by: 'testId';
  testId: string;
}

/** label / placeholder / text / alt / title 五族共用 text + exact */
export interface TextLikeTarget {
  by: 'label' | 'placeholder' | 'text' | 'alt' | 'title';
  text: string;
  exact?: boolean;
}

export interface CssTarget {
  by: 'css';
  selector: string;
}

export interface XpathTarget {
  by: 'xpath';
  selector: string;
}

/** 页面级动作的显式目标（page.goto / page.reload / expect(page) …） */
export interface PageTarget {
  by: 'page';
}

/** iframe 目标（page.frameLocator / frameLocator.frameLocator） */
export interface FrameTarget {
  by: 'frame';
  name?: string;
  url?: string;
  index?: number;
  /** 或用定位器描述 iframe 元素本身（优先于 name/url/index） */
  target?: Target;
}

/** filter 算子：官方 locator.filter({ hasText, hasNotText, has, hasNot, visible }) */
export interface FilterOp {
  op: 'filter';
  hasText?: string;
  hasNotText?: string;
  visible?: boolean;
  has?: Target;
  hasNot?: Target;
}

export interface NthOp {
  op: 'nth';
  index: number;
}

export interface FirstOp {
  op: 'first';
}

export interface LastOp {
  op: 'last';
}

/** and / or / child / frame：都需要一个相对目标 */
export interface TargetOpWithTarget {
  op: 'and' | 'or' | 'child' | 'frame';
  target: Target;
}

export type PipelineOp = NthOp | FirstOp | LastOp | FilterOp | TargetOpWithTarget;

/** 管道：root 是基准定位器，ops 依次追加（等于官方链式调用顺序） */
export interface PipelineTarget {
  by: 'pipeline';
  root: Target;
  ops: PipelineOp[];
}

/** 元素级定位器（可执行 click/fill 等动作） */
export type LocatorTarget = RoleTarget | TestIdTarget | TextLikeTarget | CssTarget | XpathTarget | PipelineTarget;

/** 定位器目标，见 §2.2（v2 形状；v1 八族保持兼容） */
export type Target = LocatorTarget | PageTarget | FrameTarget;

// ── 动作 v2（与定位器同源生成，不手写）────────────────────────────────────

/** 全量动作（v1 18 个在前 + v2 增量） */
export const STEP_ACTIONS = GENERATED_STEP_ACTIONS;
export type StepAction = (typeof STEP_ACTIONS)[number];
/** v1 的 18 个动作（顺序冻结） */
export const STEP_ACTIONS_V1 = GENERATED_STEP_ACTIONS_V1;
/** 动作分组 */
export const ACTION_GROUPS = GENERATED_ACTION_GROUPS;
export type ActionGroup = (typeof ACTION_GROUPS)[number];
/** strictMode 取值 */
export const STRICT_MODES = GENERATED_STRICT_MODES;
export type StrictMode = (typeof STRICT_MODES)[number];

export const WAIT_STATES = ['visible', 'hidden', 'attached', 'detached'] as const;
export type WaitState = (typeof WAIT_STATES)[number];

// ── NL-first（api-contract §12）────────────────────────────────────────────
export const NL_STATUSES = ['draft', 'generating', 'generated', 'stale', 'invalid'] as const;
export type NlStatus = (typeof NL_STATUSES)[number];

export const NL_ORIGINS = ['agent', 'rule'] as const;
export type NlOrigin = (typeof NL_ORIGINS)[number];

export const NL_WARNING_CODES = [
  'NL_LINE_UNMAPPED',
  'NL_TARGET_AMBIGUOUS',
  'NL_UNSUPPORTED_ACTION',
  'NL_NO_ASSERTION',
] as const;
export type NlWarningCode = (typeof NL_WARNING_CODES)[number];

export const NL_LINE_KINDS = ['blank', 'comment', 'instruction', 'step', 'unmapped'] as const;
export type NlLineKind = (typeof NL_LINE_KINDS)[number];

export interface NlLine {
  line: number;
  text: string;
  kind: NlLineKind;
  stepId?: string | null;
}

export interface NlWarning {
  code: NlWarningCode;
  line: number;
  message: string;
}

export interface NlSource {
  text: string;
  status: NlStatus;
  sourceHash: string;
  origin: NlOrigin | null;
  generatorVersion: string | null;
  warnings: NlWarning[];
  lines: NlLine[];
  updatedAt: string;
  generatedAt?: string | null;
}

/** stepId → NL 行号（1 基） */
export type StepOrigin = Record<string, { nlLine: number }>;

export const NL_GENERATION_STATUSES = [
  'queued',
  'running',
  'ready',
  'accepted',
  'rejected',
  'failed',
  'cancelled',
] as const;
export type NlGenerationStatus = (typeof NL_GENERATION_STATUSES)[number];

export type NlGenerator = 'agent' | 'rule';

export interface NlGeneration {
  id: string;
  /** v5：目标类型（缺省 = case，兼容旧记录） */
  targetKind?: 'case' | 'semantic';
  /** v5：目标 id（case 或 semantic 的 id） */
  targetId?: string;
  /** 兼容别名：targetKind=case 时服务端继续输出 caseId */
  caseId?: string;
  generator: NlGenerator;
  status: NlGenerationStatus;
  sourceHash: string;
  origin: NlOrigin | null;
  generatorVersion: string | null;
  leaseId: string | null;
  leaseExpiresAt: string | null;
  leaseAttempts: number;
  fallback: boolean;
  caseName: string;
  nlText: string;
  datasetColumns: string[];
  hints?: Record<string, string>;
  stepOrigin?: StepOrigin | null;
  steps: unknown[] | null;
  code: string | null;
  warnings: NlWarning[];
  error: { code: string; message: string } | null;
  submittedAt: string | null;
  acceptedAt: string | null;
  rejectedAt: string | null;
  failedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NlSpecPreview {
  text: string;
  stepsCount: number;
  rowsCount: number;
  warnings: string[];
}

/** 结构化步骤，见 §2.2（每个步骤 = 一次官方 API 调用） */
export interface Step {
  id: string;
  action: StepAction;
  label?: string;
  /** 目标定位器（v2 全量形状，含 pipeline） */
  target?: Target;
  /** v2：第二个目标（dragTo 的拖拽终点） */
  targetTo?: Target;
  value?: string;
  url?: string;
  key?: string;
  state?: WaitState;
  fullPage?: boolean;
  width?: number;
  height?: number;
  timeoutMs?: number;
  exact?: boolean;
  /** v5：semantic 步骤引用的业务语义 id（1..160） */
  semanticId?: string;
  /** v5：实参映射（键 = 语义 params.name；值可含 {{列}} 变量） */
  args?: Record<string, string>;
  // ── v2 增量：与 contracts stepSchema 一一对应（未使用即不写入，避免 422）──
  /** strict mode 处理：strict（默认）/ first / last */
  strictMode?: StrictMode;
  /** 软断言：失败只记录，不中断用例（仅断言动作） */
  soft?: boolean;
  button?: 'left' | 'right' | 'middle';
  clickCount?: number;
  delayMs?: number;
  /** 文件上传路径（1..10 个，支持 {{列}} 变量） */
  files?: string[];
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  expectedStatus?: number;
  count?: number;
  routeAction?: 'fulfill' | 'abort' | 'continue' | 'fallback';
  routeStatus?: number;
  routeBody?: string;
  routeContentType?: string;
  eventType?: string;
  eventInit?: string;
  loadState?: 'load' | 'domcontentloaded' | 'networkidle';
  colorScheme?: 'light' | 'dark' | 'no-preference';
  reducedMotion?: 'reduce' | 'no-preference';
  forcedColors?: 'active' | 'none';
  media?: 'screen' | 'print';
  offline?: boolean;
  dialogAction?: 'accept' | 'dismiss';
  tabIndex?: number;
  savePath?: string;
  path?: string;
  attachName?: string;
  contentType?: string;
  name?: string;
  x?: number;
  y?: number;
}

// ── v2：用例级原生配置（官方 test.use / configure 的白名单投影）─────────

/** use 允许清单（官方 test.use 白名单键；与 contracts 一致） */
export const CASE_CONFIG_USE_KEYS = [
  'trace',
  'video',
  'screenshot',
  'headless',
  'browser',
  'viewport',
  'baseURL',
  'locale',
  'timezoneId',
  'colorScheme',
  'permissions',
  'extraHTTPHeaders',
  'storageState',
  'javaScriptEnabled',
  'ignoreHTTPSErrors',
  'acceptDownloads',
  'deviceScaleFactor',
  'hasTouch',
  'isMobile',
] as const;
export type CaseConfigUseKey = (typeof CASE_CONFIG_USE_KEYS)[number];

/** use 的取值：标量或字符串数组（官方 test.use 的常用形态） */
export type CaseConfigUseValue = string | number | boolean | string[];

/** 用例级 test 状态（官方 test.skip / fixme / fail / slow） */
export const CASE_TEST_STATUSES = ['skip', 'fixme', 'fail', 'slow'] as const;
export type CaseTestStatus = (typeof CASE_TEST_STATUSES)[number];

/** 截图断言阈值（官方 toHaveScreenshot 的子集） */
export interface CaseExpectScreenshotConfig {
  maxDiffPixelRatio?: number;
  maxDiffPixels?: number;
  threshold?: number;
}

/** 断言配置（官方 expect 的子集） */
export interface CaseExpectConfig {
  timeoutMs?: number;
  toHaveScreenshot?: CaseExpectScreenshotConfig;
}

/** 用例级原生配置（v2 增量，纯可选；缺省 = 行为与 v1 逐字节一致） */
export interface CaseConfig {
  use?: Partial<Record<CaseConfigUseKey, CaseConfigUseValue>>;
  expect?: CaseExpectConfig;
  projects?: string[];
  timeoutMs?: number;
  retries?: number;
  annotations?: { type: string; description?: string }[];
  tags?: string[];
  testStatus?: CaseTestStatus;
  serial?: boolean;
}

export type CaseMode = 'steps' | 'code';
export type CaseStatus = 'active' | 'archived';

/** 用例资源，见 §2.1 */
export interface Case {
  id: string;
  name: string;
  description: string;
  mode: CaseMode;
  steps?: Step[];
  code?: string | null;
  tags: string[];
  status: CaseStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /** NL-first 增量：只读派生；无 NL 的旧用例为 null/缺省 */
  nl?: NlSource | null;
  /** stepId → NL 行号（accept 写入） */
  stepOrigin?: StepOrigin | null;
  /** v4：登录态归属（systemId 为 null = 未归属；authMode=none = 不使用登录态） */
  systemId?: string | null;
  authMode?: 'inherit' | 'none';
  authProfileId?: string | null;
  /** v2：用例级原生配置（null/缺省 = 不覆盖任何配置，行为与 v1 一致） */
  config?: CaseConfig | null;
}

/** 列表项：省略 steps/code，仅给 stepsCount（见 §2.3） */
export type CaseListItem = Omit<Case, 'steps' | 'code'> & { stepsCount: number };

/** 创建/更新用例的请求体（§2.4 / §2.6） */
export interface CaseInput {
  name: string;
  description?: string;
  mode?: CaseMode;
  steps?: Step[];
  code?: string | null;
  tags?: string[];
  status?: CaseStatus;
  /** POST /cases 可选 NL 初值；PATCH 不接受 */
  nl?: { text: string };
  /** v4：登录态归属（全部可选；null 表示清空） */
  systemId?: string | null;
  authMode?: 'inherit' | 'none';
  authProfileId?: string | null;
  /** v2：用例级原生配置（null 表示清空；缺省 = 不改变） */
  config?: CaseConfig | null;
}

/** POST /cases/{id}/validate 响应（§2.8） */
export interface CaseValidateResult {
  ok: boolean;
  compiledSpecPath: string | null;
  stepsCount: number;
  rowsCount: number;
  warnings: { code: string; message: string; stepId?: string }[];
}

// ── v5：业务语义（多步骤组合复用 + NL 维护）──────────────────────────────

/** 语义参数声明（键 = 参数名，安全标识符；值可被调用点 args 覆盖） */
export interface SemanticParam {
  name: string;
  description?: string;
  required?: boolean;
  defaultValue?: string;
}

/** 业务语义资源（GET /semantics/{id}） */
export interface Semantic {
  id: string;
  name: string;
  description: string;
  steps: Step[];
  params: SemanticParam[];
  /** NL 维护入口（与用例同构；草稿态可只有 nl 没有 steps） */
  nl?: NlSource | null;
  stepOrigin?: StepOrigin | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** 列表项：省略 steps，只给计数（GET /semantics，§5.7） */
export type SemanticListItem = Omit<Semantic, 'steps'> & {
  stepsCount: number;
  paramsCount: number;
  hasNl: boolean;
};

/** POST /semantics 请求体（草稿态：steps 为空 + nl 合法） */
export interface SemanticInput {
  name: string;
  description?: string;
  steps?: Step[];
  params?: SemanticParam[];
  nl?: { text: string };
}

/** PATCH /semantics/{id} 请求体（至少一个字段） */
export interface SemanticPatchInput {
  name?: string;
  description?: string;
  steps?: Step[];
  params?: SemanticParam[];
}

/** 一条用例对某语义的引用（删除被引用 → 409 SEMANTIC_IN_USE 的 details 来源） */
export interface SemanticCaseReference {
  caseId: string;
  caseName: string;
  stepIds: string[];
  deletedAt: string | null;
}

/** GET /semantics/{id}/usage */
export interface SemanticUsage {
  semanticId: string;
  active: SemanticCaseReference[];
  deleted: SemanticCaseReference[];
  activeStepReferences: number;
}

/** 语义生成任务 accept 的结果（targetKind=semantic） */
export interface SemanticNlAcceptResult {
  semantic: Semantic;
  generation: NlGeneration;
}

/** 用例生成任务 accept 的结果（保持既有形状） */
export interface CaseNlAcceptResult {
  case: Case;
  generation: NlGeneration;
}

/** 数据集资源，见 §3.1 */
export type DatasetSource = 'manual' | 'json' | 'csv';

export interface Dataset {
  id: string;
  caseId: string;
  name: string;
  source: DatasetSource;
  columns: string[];
  rowsCount: number;
  enabledRowsCount: number;
  createdAt: string;
  updatedAt: string;
}

export type CellValue = string | number | boolean | null;

export interface DatasetRow {
  id: string;
  datasetId: string;
  rowIndex: number;
  data: Record<string, CellValue>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 行写入形态：PUT rows 全量替换（§3.2） */
export interface DatasetRowInput {
  data: Record<string, CellValue>;
  enabled?: boolean;
}

export interface DatasetCreateInput {
  name: string;
  source: DatasetSource;
  rows: DatasetRowInput[];
}

/** 套件资源，见 §4 */
export interface Suite {
  id: string;
  name: string;
  description: string;
  caseIds: string[];
  casesCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SuiteCreateInput {
  name: string;
  description?: string;
  caseIds: string[];
}

// ── P1：择跑（§4.5）与 flaky 预算（§4.8）────────────────────────────────
// 类型单源在 contracts：SelectionMode / Selection（selectionSchema 的 z.infer）与
// FlakyBudget（flakyBudgetSchema 的 z.infer），由文件顶部 import + export type 转发。
// 这里**不再手写镜像** —— 手写副本会和后端 schema 悄悄漂移（t8 评审 CF2）；
// 「web 出口 === contracts 类型」由 contract-types.test.ts 的 Equal<> 双向断言在编译期钉住。
// 展示层的模式名/文案仍在 lib/labels.ts（那是 UI 文案，不是合同类型）。

/** 运行选项，见 §5.3 / 附录 A.4 */
export type TraceMode = 'off' | 'retain-on-failure' | 'on';
export type ScreenshotMode = 'off' | 'only-on-failure' | 'on';
export type VideoMode = 'off' | 'retain-on-failure' | 'on';
export type BrowserName = 'chromium' | 'chrome' | 'msedge' | 'firefox' | 'webkit';

export interface RunOptions {
  retries: number;
  workers: number;
  timeoutMs: number;
  trace: TraceMode;
  screenshot: ScreenshotMode;
  video: VideoMode;
  headed: boolean;
  browser: BrowserName;
  failOnFlaky: boolean;
  /** NL stale 时是否允许继续运行（默认 false → 409 NL_STALE） */
  allowStaleNl?: boolean;
  /** v3：快照基线更新策略（缺省 = none；非 none 需服务端 confirm=true 门禁） */
  updateSnapshots?: UpdateSnapshotMode;
  /** v3：定位预检结论（服务端固化；缺省 = 未预检） */
  validate?: RunValidateOptions;
  /** P1（§4.5）：择跑范围留档；缺省 = 全量。后端写入后不可变，详情页据此标注子集运行 */
  selection?: Selection;
  /** P1（§4.8）：flaky 预算（opt-in）；前端只展示后端判定结论，不重算 */
  flakyBudget?: FlakyBudget;
}

export interface RunStats {
  expected: number;
  unexpected: number;
  flaky: number;
  skipped: number;
  durationMs: number;
}

export interface EnvironmentFingerprint {
  node: string;
  playwright: string;
  browser: string;
  os: string;
  timezone: string;
}

export interface RunDiagnostics {
  playwrightCliPath: string;
  command: string[];
  specPath: string | null;
  reportPath: string | null;
  workspaceDir: string;
  warnings: string[];
}

/** 运行资源，见 §5.1 */
export interface Run {
  id: string;
  kind: 'case' | 'suite';
  caseId: string | null;
  suiteId: string | null;
  datasetId: string | null;
  /** v4：options.authProfileId 为本次运行强制指定的登录态档案（缺省 = 按系统继承） */
  options: RunOptions & { authProfileId?: string | null };
  /** v4：本次运行的登录态解析摘要（无登录态/未解析 → null） */
  auth?: RunAuthSnapshot | null;
  /** v4：逐用例解析明细（套件运行时多条目） */
  authCases?: RunAuthCase[];
  status: RunStatus;
  queuePosition: number | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  cancelRequestedAt: string | null;
  exitCode: number | null;
  stats: RunStats;
  itemsCount: number;
  artifactsCount: number;
  environment: EnvironmentFingerprint;
  error: { code: string; message: string; detail?: unknown } | null;
  diagnostics: RunDiagnostics;
  idempotencyKey: string | null;
  /**
   * P0-1 增量（N1 归因两维）：整次运行的归因结论（维度 + 信号 + 证据原文）。
   * 旧运行/未采集中没有该字段 → 前端必须按「未采集」降级，不得臆造维度。
   */
  attribution?: RunAttribution;
  /**
   * P0-3 增量（N5 证据门）：本次运行申报的结论与机器证据的判定结果。
   * 只有申报过 evidenceGate 的运行才有；缺失 = 未申报（不是「证据充分」）。
   */
  evidenceGate?: EvidenceGate;
  /**
   * P0-4 增量（升级门禁 / C1 控制器）：本次运行的升级审计轨迹（通道 + 轮次 + 结果）。
   * 缺失 = 没有登记过升级（不是「没失败过」）；旧运行同样没有该字段。
   */
  escalations?: RunEscalation[];
  /**
   * P1-2 增量（N2 通道矩阵）：通道 × 输入方式 × repeat 次的对照矩阵。
   * 带矩阵的运行是「常驻证据」（不随保留策略清理），可被归因 / 证据门 / 看板直接回放。
   */
  contrastMatrix?: ContrastMatrix;
}

/** 逐项结果（含逐行），见 §5.2 */
export type ItemOutcomeValue = ItemOutcome;

export interface RunItemError {
  message: string;
  stack?: string;
  snippet?: string;
  location?: { file: string; line: number; column: number };
}

export interface RunItemStep {
  title: string;
  durationMs: number;
  error: string | null;
  steps?: unknown[];
}

export interface RunItemAttachment {
  name: string;
  contentType: string;
  artifactId: string | null;
}

export interface RunItemAttempt {
  attempt: number;
  status: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
  durationMs: number;
  startTime: string;
  error: RunItemError | null;
  errorHash: string;
  steps: RunItemStep[];
  attachments: RunItemAttachment[];
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export interface RunItem {
  itemKey: string;
  caseId: string;
  rowIndex: number | null;
  title: string;
  projectName: string | null;
  outcome: ItemOutcomeValue;
  durationMs: number;
  attempts: RunItemAttempt[];
  /**
   * v3 增量：失败诊断（类别 + 证据片段 + 建议动作），类型直接取自 @pw-auto/contracts。
   * 只有失败/超时的结果项会带该字段（通过项不发射 → undefined）。
   */
  diagnosis?: RunItemDiagnosis;
  /**
   * P0-1 增量（N1 归因两维）：逐项归因（dimension + signals + evidenceRefs）。
   * 只有真正采到证据的结果项才会带该字段；缺失时前端展示「未采集」。
   */
  attribution?: RunAttribution;
}

/** 运行创建请求，见 §5.3 / 附录 A.4 */
export type RunTarget =
  | { kind: 'case'; caseId: string }
  | { kind: 'suite'; suiteId: string };

export interface RunCreateRequest {
  target: RunTarget;
  datasetId?: string;
  options?: Partial<RunOptions>;
  reason?: string;
}

/** 产物资源，见 §5.5 */
/**
 * 产物类型：直接取自 @pw-auto/contracts 的 ARTIFACT_KINDS（单一来源，不在此重复罗列）。
 * v3 增量：evidence-bundle（失败证据包）/ merged-html-report / aria-failure。
 */
export type ArtifactKind = ContractArtifactKind;

export interface Artifact {
  id: string;
  runId: string;
  itemKey: string | null;
  kind: ArtifactKind;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  contentType: string;
  createdAt: string;
}

/** 回归基线，见 §6.1 */
export type BaselineScope = 'case' | 'suite';
export type BaselineCreator = 'user' | 'agent' | 'system';

export interface Baseline {
  id: string;
  scope: BaselineScope;
  scopeId: string;
  runId: string;
  name: string;
  note: string | null;
  isDefault: boolean;
  archivedAt: string | null;
  createdBy: BaselineCreator;
  createdAt: string;
}

export interface BaselineCreateInput {
  scope: BaselineScope;
  scopeId: string;
  runId: string;
  name: string;
  note?: string;
  createdBy?: BaselineCreator;
}

// ── v3：基线变更台账（GET /api/v1/runs/{runId}/baseline-changes）────────────
// DTO 已在 contracts 侧定义（packages/contracts/src/baseline-changes.ts，t15）：
//   RunBaselineChange / RunBaselineChangeList / BaselineChangeKind / BASELINE_CHANGE_KINDS
// 这里只做出口转发（见文件顶部 export type {...}），apps/web 不再镜像声明，
// 避免字段漂移（曾因 contracts 未定义而临时镜像过一份，t15 后收口；单源由 contract-types.test.ts 守卫）。

// ── P1：flaky 台账（plan §4.8，GET /api/v1/runs/{runId}/flaky-summary?window=N）──
// 字段逐条对齐 apps/api/src/services/flaky.ts（该读视图尚未上游化到 contracts）。
// 纪律：口径只认官方 JSON status=flaky（后端已按此落 run_items.outcome），前端不做二次裁决；
// 后端改字段时必须同步这里 —— 镜像声明只能靠人守，改一处要连另一处。
export interface FlakyCaseStat {
  caseId: string;
  /** 该用例在窗口内出现过的 run 数 */
  runs: number;
  items: number;
  flakyItems: number;
  flakyRate: number;
  firstFlakyAt: string | null;
  lastFlakyAt: string | null;
  /** 关联错误指纹（attempts[].errorHash 去重；同根因的多次 flaky 可据此归并） */
  errorHashes: string[];
}

export interface FlakyStepStat {
  caseId: string;
  stepTitle: string;
  flakyItems: number;
  firstFlakyAt: string | null;
  lastFlakyAt: string | null;
}

/** 预算判定（只读结论；violated/reasons 由后端算，前端不重算） */
export interface FlakyBudgetEvaluation {
  maxRate: number | null;
  forbidRepeat: boolean;
  rate: number;
  items: number;
  flakyItems: number;
  violateRate: boolean;
  /** forbidRepeat 命中项：本次与它上次出现时都 flaky 的用例（t28 用例级口径，不是「上一次运行有 flaky」） */
  repeats: string[];
  violated: boolean;
  reasons: string[];
}

/** 本次运行自己的 flaky 项（不受窗口影响） */
export interface RunFlakyItem {
  itemKey: string;
  caseId: string;
  rowIndex: number | null;
  title: string;
  errorHashes: string[];
  /** 失败尝试里自身出错的步骤标题（递归展开） */
  stepTitles: string[];
}

export interface FlakySummary {
  runId: string;
  scope: { kind: 'case' | 'suite'; caseId: string | null; suiteId: string | null };
  window: number;
  runsConsidered: number;
  /** 窗口内（近 window 次终态 run）的总项数与 flaky 项数 */
  items: number;
  flakyItems: number;
  flakyRate: number;
  runFlakyItems: RunFlakyItem[];
  budget: FlakyBudgetEvaluation;
  /** 用例榜（只列真的 flaky 过的用例，已按 flakyRate desc → flakyItems desc → caseId asc 排序） */
  cases: FlakyCaseStat[];
  steps: FlakyStepStat[];
  generatedAt: string;
}

// ── v4：被测系统与登录态 ────────────────────────────────────────────────

/** 被测系统（登录态归属单元） */
export interface SystemRecord {
  id: string;
  name: string;
  baseUrl: string;
  domains: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SystemInput {
  name: string;
  baseUrl: string;
  domains?: string[];
  enabled?: boolean;
}

export type AuthStrategy = 'local-browser' | 'setup' | 'none';
export type AuthLocalSource = 'cdp' | 'extension';
export type AuthProfileSource = 'upload' | 'cdp' | 'cli' | 'mcp';
export type AuthStatusValue = 'ready' | 'expiring' | 'expired' | 'missing' | 'disabled' | 'unknown';

/** 登录态档案摘要（只含元数据，不含任何 cookie 值） */
export interface AuthProfileSummary {
  id: string;
  name: string;
  source: AuthProfileSource;
  savedAt: string;
  expiresAt: string | null;
  sizeBytes: number;
  sha256: string;
  domains: string[];
  origins: string[];
  hasIndexedDB: boolean;
  verifiedAt: string | null;
  verifyUrl: string | null;
}

/** 系统级登录态设置 */
export interface AuthSettings {
  strategy: AuthStrategy;
  profileId: string | null;
  loginCaseId: string | null;
  localSource: AuthLocalSource;
  allowLocalBrowser: boolean;
  autoRefresh: boolean;
  verifyUrl: string | null;
  enabled: boolean;
  updatedAt: string;
}

export interface AuthSettingsInput {
  strategy: AuthStrategy;
  profileId?: string | null;
  loginCaseId?: string | null;
  localSource?: AuthLocalSource;
  allowLocalBrowser?: boolean;
  autoRefresh?: boolean;
  verifyUrl?: string | null;
  enabled?: boolean;
}

/** GET /auth/status（UI 徽标与 Healer 门禁共用） */
export interface AuthStatus {
  systemId: string;
  settings: AuthSettings;
  status: AuthStatusValue;
  profile: AuthProfileSummary | null;
  ageMs: number | null;
  expiresInMs: number | null;
  refreshable: boolean;
  localBrowserAvailable: boolean;
  reason: string | null;
}

export type AuthResolution = 'default' | 'case' | 'run' | 'suite' | 'local-refresh' | 'setup' | 'none';

/** v4：run 级登录态解析摘要（元数据 only：无 cookie、无路径） */
export interface RunAuthSnapshot {
  strategy: AuthStrategy;
  profileId: string | null;
  profileName: string | null;
  source: AuthProfileSource | null;
  savedAt: string | null;
  expiresAt: string | null;
  resolution?: AuthResolution;
}

/** v4：逐用例登录态解析结果 */
export interface RunAuthCase {
  caseId: string;
  systemId: string | null;
  authMode?: 'inherit' | 'none';
  plan: RunAuthSnapshot;
}

export interface AuthProfileUploadInput {
  name: string;
  storageState: { cookies: unknown[]; origins: unknown[] };
  verifyUrl?: string;
}


/** 回归对比，见 §6.2 */
export interface ComparisonSummary {
  total: number;
  newly_failed: number;
  newly_passed: number;
  still_failed: number;
  still_passed: number;
  flaky: number;
  became_flaky: number;
  skipped: number;
  new_item: number;
  missing_item: number;
  unknown: number;
  verdict: 'regression' | 'improvement' | 'unchanged' | 'mixed';
  verdictBasis: 'computed';
}

/** 失败原因分类（PRD R3.5；胶水层规则推断，非官方结论） */
export const FAILURE_CATEGORIES = [
  'locator_not_found',
  'timeout',
  'assertion_mismatch',
  'navigation_error',
  'network_error',
  'data_error',
  'environment_error',
  'unknown',
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

export interface ComparisonAttribution {
  /** 回归变化型归因（new_failure / fixed / item_missing …），描述与基线相比发生了什么 */
  category: string;
  /** 失败原因分类；仅失败类变化有值，非失败变化为 null（后端合同 §6.2） */
  failureCategory?: FailureCategory | null;
  confidence: 'low' | 'medium' | 'high';
  evidence: string[];
}

export interface ComparisonItem {
  itemKey: string;
  rowIndex: number | null;
  change: ComparisonChange;
  baseOutcome: ItemOutcomeValue;
  targetOutcome: ItemOutcomeValue;
  errorChanged: boolean;
  baseErrorHash: string | null;
  targetErrorHash: string | null;
  durationDeltaMs: number | null;
  artifactDelta: { added: string[]; removed: string[] };
  attribution?: ComparisonAttribution | null;
}

export interface Comparison {
  id: string;
  baselineId: string;
  baselineRunId: string;
  runId: string;
  scope: BaselineScope;
  scopeId: string;
  summary: ComparisonSummary;
  createdAt: string;
}

/** GET /comparisons/{id} 的 data 形态，见 §6.2 */
export interface ComparisonDetail {
  comparison: Comparison;
  items: ComparisonItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** Agent 脚手架，见 §13（三入口；deepseek 无官方 loop） */
export type AgentEntry = 'claude' | 'codex' | 'deepseek';
/** 旧 6 loop 类型仅保留给历史字段/旧端点，不再用于 UI 入口 */
export type AgentLoop = 'claude' | 'codex' | 'copilot' | 'opencode' | 'vscode' | 'vscode-legacy';

export const AGENT_ENTRIES = ['claude', 'codex', 'deepseek'] as const;

export interface HarnessSkillPath {
  scope: 'project' | 'user' | 'shared';
  path: string;
}

export interface AgentHarness {
  entry: AgentEntry;
  label: string;
  officialLoop: 'claude' | 'codex' | null;
  requiresMcp: false;
  skillPaths: HarnessSkillPath[];
  notes?: string;
}

export interface AgentEntryInfo {
  entry: AgentEntry;
  loop: 'claude' | 'codex' | null;
  description: string;
}

export interface ScaffoldFile {
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface Scaffold {
  id: string;
  /** 实际执行的官方 loop（deepseek 无官方 loop → null） */
  loop: string | null;
  entry: AgentEntry;
  officialLoop: 'claude' | 'codex' | null;
  prompts: boolean;
  targetDir: string;
  status: 'completed' | 'failed';
  command: string[];
  files: ScaffoldFile[];
  missing: string[];
  notes?: string;
  error: { code: string; message: string } | null;
  createdAt: string;
  finishedAt: string;
}

export interface ScaffoldCreateInput {
  entry: AgentEntry;
  prompts?: boolean;
  confirm: true;
}

/** GET /agents/loops（历史兼容端点；UI 不再使用，改读 /agents/harnesses） */
export interface AgentLoopInfo {
  entry?: AgentEntry;
  loop: AgentLoop | string | null;
  description: string;
}

export type AgentPromptKey = 'plan' | 'generate' | 'heal' | 'coverage';

export interface AgentPrompt {
  key: AgentPromptKey;
  title: string;
  body: string;
  source: 'official' | 'framework';
}

export interface WorkspaceEntry {
  path: string;
  sizeBytes: number;
  mtime: string;
}

/** MCP 会话，见 §8.1 */
export type McpSessionStatus = 'starting' | 'ready' | 'closing' | 'closed' | 'error';

export interface McpTool {
  name: string;
  description?: string;
}

export interface McpSession {
  id: string;
  status: McpSessionStatus;
  serverInfo: { name: string; version: string } | null;
  protocolVersion: string | null;
  caps: string[];
  tools: McpTool[];
  headless: boolean;
  isolated: boolean;
  workDir: string;
  pid: number | null;
  startedAt: string;
  endedAt: string | null;
  error: { code: string; message: string } | null;
}

export interface McpSessionCreateInput {
  caps?: string[];
  headless?: boolean;
  browser?: string;
  isolated?: boolean;
}

export interface McpCallResult {
  content: unknown[];
  isError: boolean;
  durationMs: number;
}

/**
 * CLI 命令目录，见 §9.1。
 * v2 追加 source/discovered/drift（探测未开启或失败时 source=catalogue，绝不用契约目录冒充官方输出）。
 */
export interface CliCommands {
  allow: string[];
  needsConfirm: string[];
  deny: string[];
  /** discovered = 来自官方帮助实测；catalogue = 契约目录 */
  source?: 'catalogue' | 'discovered';
  discovered?: {
    ok: boolean;
    enabled: boolean;
    attempted: boolean;
    commands: string[] | null;
    error: { code: string; message: string } | null;
  };
  drift?: {
    comparable: boolean;
    missingFromOfficial: string[];
    unknownInOfficial: string[];
    counts: { catalogue: number; discovered: number | null };
    note: string;
  };
}

/** 官方对齐种类（GET /api/v1/parity 的 byKind 键） */
export type ParityKind =
  | 'step'
  | 'target'
  | 'runOption'
  | 'caseConfig'
  | 'mcp'
  | 'cli'
  | 'code-only'
  | 'policy-excluded';

/** 一条官方成员引用（class + member） */
export interface ParityMemberRef {
  class: string;
  member: string;
}

/** policy-excluded 明细（含中文原因） */
export interface ParityExclusion extends ParityMemberRef {
  reason: string;
}

/** 对齐计数（四面 + 按承载种类） */
export interface ParityCounts {
  officialMembers: number;
  libraryMembers: number;
  testMembers: number;
  mcpMembers: number;
  cliMembers: number;
  byKind: Record<ParityKind, number>;
  actions: number;
  targetOps: number;
  configKeys: number;
}

/** 可声明化统计（双指标里「可声明化覆盖率」的分子 / 分母 / 坏载体明细） */
export interface ParityDeclarableStats {
  /** 分母：可声明化成员（kind ∈ step/target/runOption/caseConfig） */
  declarableMembers: number;
  /** 分子：其中 equivalence=exact 且承载值可编译的成员 */
  exactDeclarableMembers: number;
  /** 承载值不在契约词表里的结构化成员（门禁必须为空） */
  brokenCarriers: ParityMemberRef[];
}

/** 邻域 lint 违规项：同族已有 step 时，其余成员必须写 why（否则报「邻域静默降级」） */
export type ParityNeighborhoodViolation = ContractParityNeighborhoodViolation;

/**
 * 对齐门禁结论（后端纯函数 evaluateAlignmentGate 的输出）。
 * 前端只按 gate.ok 与 gate.reasons 展示，不重算任何不变量。
 */
export interface ParityAlignmentGate {
  ok: boolean;
  reasons: string[];
  classificationOk: boolean;
  declarableCoverageOk: boolean;
  unclassified: number;
  staleEntries: number;
  neighborhoodViolations: number;
  brokenCarriers: number;
}

/**
 * GET /api/v1/parity（v2）：官方对齐度量只读视图。
 *
 * P0-0 增量（N0 对齐口径）：除 coverage（兼容别名 = classificationRate）外，
 * 新增「可声明化覆盖率」classificationRate / declarableCoverageRate / declarable /
 * neighborhoodViolations / gate —— 单一归类率 100% 不足以说明「能用 steps 编出来」。
 * 新字段一律可选：旧后端（未升级）不返回时前端必须按「未采集」降级。
 */
export interface ParityReport {
  officialVersion: string;
  expectedVersion: string;
  versionMatches: boolean;
  /** 【指标一】归类率的历史别名，恒等于 classificationRate（新代码请读 classificationRate） */
  coverage: number;
  /** 【指标一】归类率 0..100（每个官方成员有且只有一条映射） */
  classificationRate?: number;
  /** 【指标二】可声明化覆盖率 0..100（equivalence=exact 且可编译 / 可声明化成员） */
  declarableCoverageRate?: number;
  declarable?: ParityDeclarableStats;
  neighborhoodViolations?: ParityNeighborhoodViolation[];
  /** 对齐门禁结论（六条不变量的合并判定） */
  gate?: ParityAlignmentGate;
  unclassified: ParityMemberRef[];
  staleEntries: ParityMemberRef[];
  exclusions: ParityExclusion[];
  counts: ParityCounts;
  fingerprint: string;
  typesEntry: string;
  runtime: { detectedVersion: string; source: 'cli' | 'fallback' };
}

/** GET /api/v1/mcp/tools（v2）：官方 MCP 工具目录快照 */
export interface McpToolCatalogue {
  source: 'discovered' | 'catalogue';
  officialVersion: string;
  catalogue: { whitelist: string[]; unsafe: string[] };
  discovered: {
    tools: string[];
    sessions: { id: string; caps: string[]; tools: string[] }[];
  } | null;
  caps: {
    available: string[];
    defaults: string[];
    maxSessions: number;
    visionRequiresUnsafe: boolean;
  };
  unsafe: { enabled: boolean; names: string[]; note: string };
  activeSessions: number;
}

export interface CliArtifactRef {
  kind: string;
  path: string;
}

export interface CliExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  json: unknown;
  parsed: unknown;
  durationMs: number;
  artifacts: CliArtifactRef[];
}

export interface CliExecInput {
  argv: string[];
  session?: string;
  workDir?: string;
  timeoutMs?: number;
  confirm?: boolean;
}

/**
 * GET /api/v1/metrics（B2）：只读度量端点。
 *
 * 该端点由评审 B2 的后端实现（t49）提供，**尚未写进 docs/api-contract.md**（本轮不改契约）；
 * 字段逐个对应后端 services/metrics.ts 的响应体，前端不新增、不改名、不自己算口径。
 *
 * 自动闭环率按「用例链路」口径在**全库**上统计（分母 = 至少失败过一次的用例数），
 * 与看板其余三类指标的「最近 N 次运行」**窗口**口径不是一回事：展示时必须分开标注。
 * 旧后端没有该路由时返回 404，页面据此显示「未采集」，绝不退回本地 run 级公式。
 */
export interface MetricsAutoCloseRate {
  /** 分子：坏过、升级过、且失败之后又跑通过的用例数 */
  closedCases: number;
  /** 分母：至少失败过一次的用例数 */
  failedCases: number;
  /** closedCases / failedCases（0..1）；分母为 0 → null（未采集，不编 0%） */
  rate: number | null;
  /** 后端给出的读法（rate 为 null 时说明原因） */
  note: string | null;
}

export interface MetricsSemantics {
  numerator: string;
  denominator: string;
  /** 统计单位：用例链路（不是 run） */
  unit: 'case';
  /** 生产取数来源（后端只读服务实际执行的那条 SQL） */
  source: string;
  rateDefinition: string;
}

export interface MetricsReport {
  autoCloseRate: MetricsAutoCloseRate;
  semantics: MetricsSemantics;
  /** 生成时间（UTC ISO 毫秒） */
  generatedAt: string;
}
