/**
 * packages/automation 的公共类型契约。
 *
 * 来源：
 * - docs/architecture.md §3.2（ExecutionEngine 接口、EngineRunRequest/Result/Item/Artifact、EnvironmentFingerprint）
 * - docs/api-contract.md §5.1/§5.2/§5.5（Run/RunItem/Artifact 字段口径）
 * - docs/api-contract.md §2.2（Step/Target 模型）
 *
 * 本文件不定义 HTTP 层字段（id/runId 由 apps/api 生成），只描述执行引擎的输入/输出与统计口径。
 */

import path from 'node:path';

import {
  CASE_CONFIG_USE_KEYS,
  SCREENSHOT_ANIMATIONS,
  SCREENSHOT_CARETS,
  SCREENSHOT_SCALES,
  STEP_ACTIONS as CONTRACT_STEP_ACTIONS,
  resolveSelection,
  selectionSchema,
  UPDATE_SNAPSHOT_MODES as CONTRACT_UPDATE_SNAPSHOT_MODES,
  type CaseConfig,
  type RunOptions as ContractRunOptions,
  type Step as ContractStep,
  type StepAction as ContractStepAction,
  type SelectionMode,
  type Target as ContractTarget,
  type UpdateSnapshotMode as ContractUpdateSnapshotMode,
} from '@pw-auto/contracts';

// ---------------------------------------------------------------------------
// 运行状态 / 选项
// ---------------------------------------------------------------------------

/** 引擎返回的终态（RunStatus 去掉 queued/running）；failed 与 error 的区分见 runner 注释。 */
export const ENGINE_RUN_STATUSES = ['passed', 'failed', 'cancelled', 'error'] as const;
export type EngineRunStatus = (typeof ENGINE_RUN_STATUSES)[number];

export const TRACE_MODES = ['off', 'retain-on-failure', 'on'] as const;
export type TraceMode = (typeof TRACE_MODES)[number];

export const SCREENSHOT_MODES = ['off', 'only-on-failure', 'on'] as const;
export type ScreenshotMode = (typeof SCREENSHOT_MODES)[number];

export const VIDEO_MODES = ['off', 'retain-on-failure', 'on'] as const;
export type VideoMode = (typeof VIDEO_MODES)[number];

/**
 * v3：基线更新策略（官方 config.updateSnapshots / --update-snapshots 的受控子集）。
 * 取值域只有一处事实来源：contracts 的 UPDATE_SNAPSHOT_MODES（none|missing|all）。
 * 门禁（confirm + 审计）在服务层执行，本包只做编译期透传，不加确认逻辑。
 */
export const UPDATE_SNAPSHOT_MODES = CONTRACT_UPDATE_SNAPSHOT_MODES;
export type UpdateSnapshotMode = ContractUpdateSnapshotMode;

export const BROWSER_NAMES = ['chromium', 'chrome', 'msedge', 'firefox', 'webkit'] as const;
export type BrowserName = (typeof BROWSER_NAMES)[number];

export interface EngineProxyOption {
  /** 官方 use.proxy.server 原样值（如 http://127.0.0.1:8080）。 */
  server: string;
  /** 官方 use.proxy.bypass，逗号分隔域列表。 */
  bypass?: string;
}

/**
 * v4：登录态注入开关。
 *
 * 目前只支持 state 模式：把存档文件挂到**业务项目**的 use.storageState
 * （P0 实测：全局 use.storageState 会注入 setup 项目造成 cookie 泄漏，因此不做全局形态）。
 */
export interface EngineAuthStateOption {
  mode: 'state';
  /** 存档文件绝对路径（runner 运行前会预检存在性与结构） */
  statePath: string;
  /**
   * v5：sessionStorage 侧路种子（sidecar）绝对路径（缺省 = 不注入）。
   * 只走生成期 seed fixture，不进 playwright.config；runner 预检可读后才会传给编译器。
   */
  sessionStoragePath?: string;
}

/** 调用方可选字段：缺省值由 resolveEngineRunOptions 统一补齐。 */
export interface EngineRunOptions {
  /** 运行级超时（整次 run，含编译与执行），默认 600000ms。 */
  timeoutMs?: number;
  /** 用例级超时（官方 config.timeout），默认 60000ms。 */
  caseTimeoutMs?: number;
  /** 官方 config.retries，默认 0。 */
  retries?: number;
  /** 官方 config.workers，默认 1。 */
  workers?: number;
  /** 官方 use.trace，默认 retain-on-failure。 */
  trace?: TraceMode;
  /** 官方 use.screenshot，默认 only-on-failure。 */
  screenshot?: ScreenshotMode;
  /** 官方 use.video，默认 off。 */
  video?: VideoMode;
  /** 官方 use.headless 的反面，默认 false（headless）。 */
  headed?: boolean;
  /** 浏览器/channel，默认 chromium。 */
  browser?: BrowserName;
  /** 官方 failOnFlakyTests（v1.52+），默认 false。 */
  failOnFlaky?: boolean;
  /** 官方 use.proxy 形态。 */
  proxy?: EngineProxyOption;
  /** v4：登录态注入（缺省 = 不注入，行为与今天完全一致）。 */
  auth?: EngineAuthStateOption;
  // ---------------------------------------------------------------- v2 增量
  /** 分片执行（官方 config.shard；缺省 null = 不分片）。 */
  shard?: ContractRunOptions['shard'];
  /** 每个用例重复次数（官方 config.repeatEach；缺省 1）。 */
  repeatEach?: ContractRunOptions['repeatEach'];
  /** 失败上限（官方 config.maxFailures；缺省 0 = 不限制）。 */
  maxFailures?: ContractRunOptions['maxFailures'];
  /** 只允许存在 .only（官方 config.forbidOnly；缺省 false）。 */
  forbidOnly?: ContractRunOptions['forbidOnly'];
  /** 全局超时毫秒（官方 config.globalTimeout；缺省 0 = 不限制）。 */
  globalTimeout?: ContractRunOptions['globalTimeout'];
  /** 运行级 use 覆盖（键白名单同 case.config.use）。 */
  use?: ContractRunOptions['use'];
  /** 项目矩阵（缺省空 = 单项目 pw-auto）。 */
  projects?: ContractRunOptions['projects'];
  /** 断言配置（官方 config.expect 全量子集：timeout + toHaveScreenshot + toMatchAriaSnapshot）。 */
  expect?: ContractRunOptions['expect'];
  // ---------------------------------------------------------------- v3 增量
  /** 基线更新策略（官方 config.updateSnapshots；缺省 none = 不更新）。 */
  updateSnapshots?: UpdateSnapshotMode;
  /** 快照路径模板（官方 config.snapshotPathTemplate；缺省 = 不发射该键，用官方默认布局）。 */
  snapshotPathTemplate?: string;
  /** 证据包开关（失败用例自动采集 aria/console/network 并打包 evidence.zip；缺省 true）。 */
  evidence?: boolean;
  /**
   * t8-F6：blob reporter 开关。缺省（undefined）= 仅在分片（shard.total > 1）时开启，
   * 保证单项目 run 的产物清单与 v2 一致；true 强制开、false 强制关。
   */
  blobReport?: boolean;
  // ---------------------------------------------------------------- P1 增量（plan §4.5 择跑 / §4.6 合并输入）
  /**
   * P1（plan §4.5）：择跑。形状与 contracts 的 runOptions.selection **完全一致**，
   * api 侧原样透传即可（改字段名等于让人传了不生效，所以不另立扁平键）。
   * 映射：grep → 官方 --grep；changed → 官方 --only-changed；all/lastFailed → 不产生 CLI 参数。
   */
  selection?: ContractRunOptions['selection'];
  /**
   * P1（plan §4.6）：**其它分片**的 blob 目录（绝对路径）。缺省 [] = 只合并本 run 自己
   * workspace 下的 blob-report（分片编排在 api 侧，引擎不猜哪些分片属于同一次运行）。
   */
  mergeBlobDirs?: string[];
}

/** 择跑（plan §4.5）的规范化取值：mode='all' 时 grep/since 均为 null（不产生 CLI 参数）。 */
export interface ResolvedSelection {
  mode: SelectionMode;
  grep: string | null;
  since: string | null;
}

/** 内部使用的已补齐选项。 */
export interface ResolvedEngineRunOptions {
  timeoutMs: number;
  caseTimeoutMs: number;
  retries: number;
  workers: number;
  trace: TraceMode;
  screenshot: ScreenshotMode;
  video: VideoMode;
  headed: boolean;
  browser: BrowserName;
  failOnFlaky: boolean;
  proxy?: EngineProxyOption;
  /** v4：登录态注入（缺省 = 不注入）。 */
  auth?: EngineAuthStateOption;
  // ---------------------------------------------------------------- v2 增量
  /** 官方 config.shard（null = 不分片）。 */
  shard: { current: number; total: number } | null;
  /** 官方 config.repeatEach。 */
  repeatEach: number;
  /** 官方 config.maxFailures（0 = 不限制）。 */
  maxFailures: number;
  /** 官方 config.forbidOnly。 */
  forbidOnly: boolean;
  /** 官方 config.globalTimeout（0 = 不限制）。 */
  globalTimeout: number;
  /** 运行级 use 覆盖（已按白名单校验）。 */
  use: NonNullable<ContractRunOptions['use']>;
  /** 项目矩阵（空数组 = 单项目 pw-auto）。 */
  projects: NonNullable<ContractRunOptions['projects']>;
  /** 官方 config.expect 覆盖（v3 起含 toHaveScreenshot / toMatchAriaSnapshot 全量）。 */
  expect: NonNullable<ContractRunOptions['expect']>;
  // ---------------------------------------------------------------- v3 增量
  /** 官方 config.updateSnapshots（缺省 none = 不发射该键）。 */
  updateSnapshots: UpdateSnapshotMode;
  /** 官方 config.snapshotPathTemplate（null = 不发射该键）。 */
  snapshotPathTemplate: string | null;
  /** 证据包开关（失败用例产 evidence 附件 + evidence.zip；成功用例零产物）。 */
  evidence: boolean;
  /** blob reporter 开关（null = 按分片自动决定，见 config.shouldEmitBlobReport）。 */
  blobReport: boolean | null;
  // ---------------------------------------------------------------- P1 增量
  /** 择跑（已规范化；缺省 {mode:'all',grep:null,since:null} = 不产生 CLI 参数，与 P0 一致）。 */
  selection: ResolvedSelection;
  /** 其它分片的 blob 目录（绝对路径，已去重；缺省 [] = 只合并本 run 自己的 blob）。 */
  mergeBlobDirs: string[];
}

export const DEFAULT_ENGINE_RUN_OPTIONS: ResolvedEngineRunOptions = {
  timeoutMs: 600_000,
  caseTimeoutMs: 60_000,
  retries: 0,
  workers: 1,
  trace: 'retain-on-failure',
  screenshot: 'only-on-failure',
  video: 'off',
  headed: false,
  browser: 'chromium',
  failOnFlaky: false,
  // v2：缺省值与 v1 行为等价（不分片/不重复/不限制失败/不禁止 only/无全局超时/不覆盖）
  shard: null,
  repeatEach: 1,
  maxFailures: 0,
  forbidOnly: false,
  globalTimeout: 0,
  use: {},
  projects: [],
  expect: {},
  // v3：缺省与 v2 行为等价（不更新基线 / 不覆盖快照路径）；证据包只对失败用例落盘
  updateSnapshots: 'none',
  snapshotPathTemplate: null,
  evidence: true,
  // t8-F6：缺省 null = 按分片自动决定（单项目 run 不产 blob-report，产物清单与 v2 一致）
  blobReport: null,
  // P1：缺省不择跑（不产生任何 CLI 参数）、不合并其它分片的 blob
  selection: { mode: 'all', grep: null, since: null },
  mergeBlobDirs: [],
};

// ---------------------------------------------------------------------------
// 用例快照 / 步骤模型
// ---------------------------------------------------------------------------

/**
 * v2：动作表真相在 contracts（v1 的 18 个动作 + 54 个增量），本包直接复用同一份常量，
 * 不再维护第二份动作清单（避免「表里有、编译器里没有」）。
 */
export const STEP_ACTIONS = CONTRACT_STEP_ACTIONS;
export type StepAction = ContractStepAction;

export const TARGET_TYPES = ['role', 'testId', 'label', 'placeholder', 'text', 'alt', 'title', 'css'] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

export const WAIT_STATES = ['visible', 'hidden', 'attached', 'detached'] as const;
export type WaitState = (typeof WAIT_STATES)[number];

/**
 * v2：目标定位器直接复用 contracts 的 Target
 * （v1 八族 + xpath/page/frame + pipeline 链式算子）。
 * 编译期仍以 unknown 入参做运行时校验，类型只服务于调用方构造。
 */
export type StepTarget = ContractTarget;

/**
 * v2：步骤模型直接复用 contracts 的 Step（含 targetTo/strictMode/soft/button/... 全部 v2 字段）。
 * 旧字段（value/url/key/state/fullPage/width/height/timeoutMs/exact/semanticId/args）逐字保留。
 */
export type CaseStep = ContractStep;

export type DataCell = string | number | boolean | null;

/** 数据集行（已按 enabled 过滤，rowIndex 为原始稳定行号）。 */
export interface CaseDataRow {
  rowIndex: number;
  data: Record<string, DataCell>;
}

/** v5 增量：业务语义参数声明（与 contracts 的 semanticParamSchema 对齐）。 */
export interface SemanticParamSnapshot {
  name: string;
  description?: string;
  required?: boolean;
  defaultValue?: string;
}

/** v5 增量：编译期可用的业务语义闭包（run 快照固化，编译期不再查库）。 */
export interface SemanticSnapshot {
  id: string;
  name: string;
  version: number;
  params?: SemanticParamSnapshot[];
  /** 语义内部步骤（结构同 CaseStep，允许再引用其它语义） */
  steps: unknown[];
}

/**
 * 用例快照：由 apps/api 在创建 run 时固化后传入。
 *
 * steps 使用 unknown[] 是为了让 apps/api 直接传其持久化 JSON（不强迫跨包共享类型）；
 * 引擎在编译前做完整运行时校验（INVALID_STEP / UNKNOWN_COLUMN）。
 */
export interface CaseSnapshot {
  caseId: string;
  name: string;
  description?: string;
  mode: 'steps' | 'code';
  steps: unknown[];
  code: string | null;
  tags?: string[];
  /** 已过滤 enabled 的数据行；为空/缺省表示不使用数据集（单 test，itemKey=caseId）。 */
  rows?: CaseDataRow[];
  /** 数据集列（可缺省，缺省时由 rows 并集推导）。 */
  columns?: string[];
  datasetId?: string | null;
  /**
   * v5 增量：用例引用的业务语义闭包（含递归依赖）。
   * 缺省 = 旧快照；此时出现 semantic 步骤会在编译期报 SEMANTIC_NOT_FOUND。
   */
  semantics?: SemanticSnapshot[];
  /**
   * v2 增量：用例级原生配置（官方 test.use / configure / title 选项 / testStatus）。
   * 缺省或 null = 不发射任何用例级配置，输出与 v1 逐字节一致。
   */
  config?: CaseConfig | null;
  /**
   * v3 增量：是否串行执行（等价 config.serial；任一为 true 即串行）。
   * 判定统一走 contracts 的 resolveCaseSerial，编译器不再各判一次。
   */
  serial?: boolean;
}

// ---------------------------------------------------------------------------
// 运行结果
// ---------------------------------------------------------------------------

export interface EngineRunStats {
  expected: number;
  unexpected: number;
  flaky: number;
  skipped: number;
  durationMs: number;
}

export const ENGINE_ARTIFACT_KINDS = [
  'trace',
  'screenshot',
  'video',
  'json-report',
  'stdout',
  'stderr',
  'spec',
  'snapshot',
  'console',
  'other',
  // ---------------------------------------------------------------- v3 增量（与 contracts ARTIFACT_KINDS 对齐）
  /** 失败证据包（evidence.zip：aria + console + network + manifest） */
  'evidence-bundle',
  /** 分片 blob 报告合并出的 HTML 报告 */
  'merged-html-report',
  /** 失败用例的 aria 结构快照（.yml） */
  'aria-failure',
] as const;
export type EngineArtifactKind = (typeof ENGINE_ARTIFACT_KINDS)[number];

/** 与 api-contract §5.5 Artifact 对齐；relPath 相对于 workspaceDir（POSIX 分隔符）。 */
export interface EngineRunArtifact {
  itemKey: string | null;
  kind: EngineArtifactKind;
  relPath: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  contentType: string;
  /** 文件 mtime（ISO-8601 毫秒）。 */
  createdAt: string;
}

export interface EngineErrorLocation {
  file: string;
  line: number;
  column: number;
}

export interface EngineStepError {
  message: string;
  stack?: string;
  snippet?: string;
  location?: EngineErrorLocation;
}

export interface EngineRunStep {
  title: string;
  durationMs: number;
  error: string | null;
  steps?: EngineRunStep[];
}

export interface EngineRunAttachment {
  name: string;
  contentType: string;
  /** 由 apps/api 回填的产物 id；引擎内恒为 null。 */
  artifactId: string | null;
  /** 产物相对 workspaceDir 的路径（便于 apps/api 关联 artifacts 表）。 */
  relPath?: string;
}

export const ATTEMPT_STATUSES = ['passed', 'failed', 'timedOut', 'skipped', 'interrupted'] as const;
export type EngineAttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export interface EngineRunItemAttempt {
  /** 0 基；官方 JSONReport.results[].retry。 */
  attempt: number;
  status: EngineAttemptStatus;
  durationMs: number;
  startTime: string;
  error: EngineStepError | null;
  /** 官方 results[].errors[] 全量（首个同时放入 error，便于归因）。 */
  errors?: EngineStepError[];
  /** sha256(规范化 error.message)，无错误为 ''。 */
  errorHash: string;
  steps: EngineRunStep[];
  attachments: EngineRunAttachment[];
  /** ≤ 8 KiB（UTF-8 字节），超出截断。 */
  stdout: string;
  stderr: string;
  truncated: boolean;
}

export const ITEM_OUTCOMES = ['expected', 'unexpected', 'flaky', 'skipped', 'missing', 'unknown'] as const;
export type EngineItemOutcome = (typeof ITEM_OUTCOMES)[number];

export interface EngineRunItem {
  /** 稳定业务键：`${caseId}#row:${rowIndex}` 或 `${caseId}`（api-contract §5.2）。 */
  itemKey: string;
  caseId: string;
  rowIndex: number | null;
  /** 官方 test 标题（含 `[row:N]` 标记）。 */
  title: string;
  projectName: string | null;
  outcome: EngineItemOutcome;
  durationMs: number;
  attempts: EngineRunItemAttempt[];
}

export interface EnvironmentFingerprint {
  node: string;
  playwright: string;
  browser: string;
  os: string;
  timezone: string;
}

export interface EngineRunDiagnostics {
  playwrightCliPath: string;
  /** 官方命令回显（argv 全量，不含密钥）。 */
  command: string[];
  specPath: string | null;
  reportPath: string | null;
  /** v3：本次运行注入的证据包 preamble 行数（0 = 未注入）；供 preview 行号对齐追溯。 */
  specLineOffset?: number;
  workspaceDir: string;
  warnings: string[];
  playwrightVersion: string;
  browser: string;
  nodeVersion: string;
  durationMs: number;
}

export interface EngineRunError {
  code: string;
  message: string;
  detail?: unknown;
}

/** 分片 blob 合并出的统一 HTML 报告（plan §4.6；产物清单里对应 kind=merged-html-report）。 */
export interface EngineMergedHtmlReport {
  /** 合并输出目录的绝对路径（产物的 relPath 相对 workspaceDir，通常是 'merged-report'）。 */
  dir: string;
  /** 落在该目录下的文件数（至少 1：index.html）。 */
  files: number;
  /**
   * 实际参与合并的 blob zip 数（= 各分片 blob 汇总到临时目录后的份数）。
   * 可选：老调用方（含 apps/api 的 fake 引擎）没统计时可以不传，不影响类型兼容。
   */
  blobCount?: number;
  /** 是否只合并了成功的分片（取值恒等于 EngineRunResult.mergedPartial）。 */
  partial: boolean;
}

export interface EngineRunResult {
  runId: string;
  status: EngineRunStatus;
  exitCode: number | null;
  stats: EngineRunStats;
  items: EngineRunItem[];
  artifacts: EngineRunArtifact[];
  environment: EnvironmentFingerprint;
  /** 官方 JSON 报告绝对路径；未产出时为 ''。 */
  reportPath: string;
  error?: EngineRunError;
  diagnostics: EngineRunDiagnostics;
  /**
   * P1（plan §4.6）：本次分片 run 合并出的统一 HTML 报告。
   * 缺省/undefined = 本次没有合并（单项目 run 不产 merged-html-report，产物清单与 P0 一致）。
   */
  mergedHtmlReport?: EngineMergedHtmlReport;
  /**
   * P1（plan §4.6）：分片合并不完整（某分片 blob 缺失 / 合并失败 / 合并超预算）。
   * 只作**标注**：各分片自己的 json 与其它产物原样保留，run 状态不受影响。
   */
  mergedPartial?: boolean;
}

export interface EngineRunRequest {
  /** 后端生成，用于工作区命名与结果关联。 */
  runId: string;
  /** 绝对路径，已由后端创建（引擎会确保子目录存在）。 */
  workspaceDir: string;
  /** 产物根（默认 <repo>/.data）；引擎只读用，不写库。 */
  dataRoot: string;
  caseSnapshot: CaseSnapshot;
  options: EngineRunOptions;
}

export const ENGINE_PHASES = ['validate', 'compile', 'prepare', 'execute', 'parse', 'artifacts', 'done'] as const;
export type EnginePhase = (typeof ENGINE_PHASES)[number];

export interface EngineRunContext {
  onPhase: (phase: EnginePhase) => void;
  signal: AbortSignal;
  logger: (message: string) => void;
}

export interface ExecutionEngine {
  run(req: EngineRunRequest, ctx: EngineRunContext): Promise<EngineRunResult>;
  cancel(runId: string): Promise<void>;
  /** 编译校验（不执行、不落盘）。 */
  compile(input: { caseSnapshot: CaseSnapshot }): Promise<CompileResult>;
  /** 进程清理（可选；apps/api 退出时调用）。 */
  shutdown?(): Promise<void>;
  /** 官方入口探测（可选；GET /api/v1/meta 使用）。 */
  getPlaywrightInfo?(): Promise<PlaywrightInfo>;
}

export interface PlaywrightInfo {
  available: boolean;
  cliPath: string | null;
  version: string | null;
  expectedVersion: string;
  error?: string;
}

// ---------------------------------------------------------------------------
// 编译结果
// ---------------------------------------------------------------------------

export interface CompileWarning {
  code: string;
  message: string;
  stepId?: string;
}

export interface CompileIssue {
  code: string;
  message: string;
  path?: string;
  stepId?: string;
  detail?: unknown;
}

export interface CompileResult {
  ok: boolean;
  stepsCount: number;
  rowsCount: number;
  warnings: CompileWarning[];
  /** 校验失败明细（ok=false 时非空）；apps/api 映射 422。 */
  errors: CompileIssue[];
  /** 仅内存中的规格文本（compile 不落盘）；code 模式为完整文件内容。 */
  specSource: string | null;
  specFileName: string | null;
  itemKeys: string[];
  /**
   * v3：证据包 preamble 相对 preview 多出的行数（0/缺省 = 未注入证据 fixture）。
   * runner 用它把运行期 spec 行号换算回 preview 行号（error.location 对齐）。
   */
  specLineOffset?: number;
  /**
   * P1（plan §4.7）：serial 判定 + 整链语义引用链（传递闭包，首见顺序）。
   * 缺省/undefined = 非 steps 模式或旧调用方（零回归）；enabled=true 时整条链编译进同一个
   * serial describe，链路随 CompileResult 固化，供报告/诊断追溯「整链串行」。
   */
  serial?: CompileSerialInfo;
}

/** P1（plan §4.7）：serial 判定与整链语义引用链（编译期固化）。 */
export interface CompileSerialInfo {
  /** 整链是否串行（顶层 case.serial 与 config.serial 逻辑或，判定见 contracts 的 resolveCaseSerial） */
  enabled: boolean;
  /** 链上被展开的业务语义 id（传递闭包，首见顺序；重复引用只记一次） */
  semanticChain: string[];
  /** 串行来源：case=顶层 serial / config=config.serial / null=非串行 */
  source: 'case' | 'config' | null;
}

// ---------------------------------------------------------------------------
// 选项规范化
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function pickNumber(value: unknown, fallback: number, min: number, max: number, field: string): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${field} 必须是数字`);
  }
  // t8-F3：与 contracts 的 .int() 同口径 —— 非整数直接报错，绝不 Math.floor 静默截断（1.5 → 1 是错误不是宽容）
  if (!Number.isInteger(value)) {
    throw new RangeError(`${field} 必须是整数（收到 ${String(value)}）`);
  }
  if (value < min || value > max) throw new RangeError(`${field} 必须在 ${min}..${max} 之间`);
  return value;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T, field: string): T {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new RangeError(`${field} 必须是 ${allowed.join('|')} 之一`);
  }
  return value as T;
}

/** 补齐并校验 EngineRunOptions；非法值抛 RangeError（由调用方映射 VALIDATION_FAILED）。 */
export function resolveEngineRunOptions(options?: EngineRunOptions): ResolvedEngineRunOptions {
  const input: Record<string, unknown> = isRecord(options) ? options : {};
  const resolved: ResolvedEngineRunOptions = {
    // v2：先铺缺省（缺省即 v1 行为），再由入参覆盖
    ...DEFAULT_ENGINE_RUN_OPTIONS,
    timeoutMs: pickNumber(input['timeoutMs'], DEFAULT_ENGINE_RUN_OPTIONS.timeoutMs, 1_000, 3_600_000, 'options.timeoutMs'),
    caseTimeoutMs: pickNumber(input['caseTimeoutMs'], DEFAULT_ENGINE_RUN_OPTIONS.caseTimeoutMs, 1_000, 3_600_000, 'options.caseTimeoutMs'),
    retries: pickNumber(input['retries'], DEFAULT_ENGINE_RUN_OPTIONS.retries, 0, 5, 'options.retries'),
    workers: pickNumber(input['workers'], DEFAULT_ENGINE_RUN_OPTIONS.workers, 1, 4, 'options.workers'),
    trace: pickEnum(input['trace'], TRACE_MODES, DEFAULT_ENGINE_RUN_OPTIONS.trace, 'options.trace'),
    screenshot: pickEnum(input['screenshot'], SCREENSHOT_MODES, DEFAULT_ENGINE_RUN_OPTIONS.screenshot, 'options.screenshot'),
    video: pickEnum(input['video'], VIDEO_MODES, DEFAULT_ENGINE_RUN_OPTIONS.video, 'options.video'),
    headed: input['headed'] === true,
    browser: pickEnum(input['browser'], BROWSER_NAMES, DEFAULT_ENGINE_RUN_OPTIONS.browser, 'options.browser'),
    failOnFlaky: input['failOnFlaky'] === true,
  };
  const proxy = input['proxy'];
  if (proxy !== undefined && proxy !== null) {
    if (!isRecord(proxy) || typeof proxy['server'] !== 'string' || proxy['server'].trim() === '') {
      throw new RangeError('options.proxy.server 必须是非空字符串');
    }
    if (proxy['bypass'] !== undefined && proxy['bypass'] !== null && typeof proxy['bypass'] !== 'string') {
      throw new RangeError('options.proxy.bypass 必须是字符串');
    }
    resolved.proxy = {
      server: proxy['server'],
      ...(typeof proxy['bypass'] === 'string' ? { bypass: proxy['bypass'] } : {}),
    };
  }
  const auth = input['auth'];
  if (auth !== undefined && auth !== null) {
    if (!isRecord(auth)) throw new RangeError('options.auth 必须是对象');
    if (auth['mode'] !== 'state') throw new RangeError('options.auth.mode 目前只支持 state');
    const statePath = auth['statePath'];
    if (typeof statePath !== 'string' || statePath.trim() === '') {
      throw new RangeError('options.auth.statePath 必须是非空绝对路径');
    }
    if (!path.isAbsolute(statePath)) {
      throw new RangeError('options.auth.statePath 必须是非空绝对路径');
    }
    const sessionStoragePath = auth['sessionStoragePath'];
    if (sessionStoragePath !== undefined && sessionStoragePath !== null) {
      if (
        typeof sessionStoragePath !== 'string' ||
        sessionStoragePath.trim() === '' ||
        !path.isAbsolute(sessionStoragePath)
      ) {
        throw new RangeError('options.auth.sessionStoragePath 必须是非空绝对路径');
      }
      resolved.auth = { mode: 'state', statePath, sessionStoragePath };
    } else {
      resolved.auth = { mode: 'state', statePath };
    }
  }
  // ---------------------------------------------------------------- v2 增量
  const shard = input['shard'];
  if (shard !== undefined && shard !== null) {
    if (!isRecord(shard)) throw new RangeError('options.shard 必须是对象');
    const current = pickNumber(shard['current'], Number.NaN, 1, 64, 'options.shard.current');
    const total = pickNumber(shard['total'], Number.NaN, 1, 64, 'options.shard.total');
    if (!Number.isFinite(current) || !Number.isFinite(total) || current > total) {
      throw new RangeError('options.shard 必须满足 1 ≤ current ≤ total ≤ 64');
    }
    resolved.shard = { current, total };
  }
  resolved.repeatEach = pickNumber(input['repeatEach'], 1, 1, 20, 'options.repeatEach');
  resolved.maxFailures = pickNumber(input['maxFailures'], 0, 0, 1000, 'options.maxFailures');
  resolved.forbidOnly = input['forbidOnly'] === true;
  resolved.globalTimeout = pickNumber(input['globalTimeout'], 0, 0, 86_400_000, 'options.globalTimeout');
  resolved.use = pickUseMap(input['use'], 'options.use');
  resolved.projects = pickProjects(input['projects']);
  resolved.expect = pickExpect(input['expect']);
  // ---------------------------------------------------------------- v3 增量
  resolved.updateSnapshots = pickEnum(
    input['updateSnapshots'],
    UPDATE_SNAPSHOT_MODES,
    DEFAULT_ENGINE_RUN_OPTIONS.updateSnapshots,
    'options.updateSnapshots',
  );
  const snapshotPathTemplate = input['snapshotPathTemplate'];
  if (snapshotPathTemplate !== undefined && snapshotPathTemplate !== null) {
    if (typeof snapshotPathTemplate !== 'string' || snapshotPathTemplate.trim() === '') {
      throw new RangeError('options.snapshotPathTemplate 必须是非空字符串');
    }
    if (snapshotPathTemplate.length > 4096) {
      throw new RangeError('options.snapshotPathTemplate 长度不能超过 4096');
    }
    resolved.snapshotPathTemplate = snapshotPathTemplate;
  }
  if (input['evidence'] !== undefined && input['evidence'] !== null && typeof input['evidence'] !== 'boolean') {
    throw new RangeError('options.evidence 必须是布尔值');
  }
  resolved.evidence = input['evidence'] !== false;
  const blobReport = input['blobReport'];
  if (blobReport !== undefined && blobReport !== null && typeof blobReport !== 'boolean') {
    throw new RangeError('options.blobReport 必须是布尔值');
  }
  resolved.blobReport = typeof blobReport === 'boolean' ? blobReport : null;
  // ---------------------------------------------------------------- P1 增量（plan §4.5 择跑 / §4.6 合并输入）
  resolved.selection = pickSelection(input['selection']);
  resolved.mergeBlobDirs = pickBlobDirs(input['mergeBlobDirs']);
  return resolved;
}

/**
 * 择跑（plan §4.5）：直接复用 contracts 的 selectionSchema（.strict() + 跨字段收紧），
 * 再用 resolveSelection 收敛缺省值 —— 口径只有一处事实来源，引擎不另立一套规则。
 * 非法值抛 RangeError（调用方映射 VALIDATION_FAILED），绝不静默当「全量跑」。
 */
function pickSelection(value: unknown): ResolvedSelection {
  if (value === undefined || value === null) return resolveSelection(undefined);
  const parsed = selectionSchema.safeParse(value);
  if (!parsed.success) {
    throw new RangeError('options.selection 不合法：' + parsed.error.issues.map((entry) => entry.message).join('；'));
  }
  return resolveSelection(parsed.data);
}

/**
 * 分片 blob 合并目录（plan §4.6）：本 run 自己 workspace 下的 blob-report 由 runner 补齐，
 * 这里只收调用方给的**其它分片**目录 —— 必须是绝对路径、去重、保持入参顺序。
 */
function pickBlobDirs(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new RangeError('options.mergeBlobDirs 必须是绝对路径数组');
  const output: string[] = [];
  for (const [index, entry] of value.entries()) {
    if (typeof entry !== 'string' || entry.trim() === '' || !path.isAbsolute(entry)) {
      throw new RangeError(`options.mergeBlobDirs[${index}] 必须是非空绝对路径`);
    }
    if (!output.includes(entry)) output.push(entry);
  }
  return output;
}

/** use 覆盖值：官方 test.use 里常用的标量/字符串数组（与 contracts 的取值域一致）。 */
function pickUseMap(value: unknown, field: string): NonNullable<ContractRunOptions['use']> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new RangeError(`${field} 必须是对象`);
  const output: Record<string, string | number | boolean | string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!(CASE_CONFIG_USE_KEYS as readonly string[]).includes(key)) {
      throw new RangeError(`${field}.${key} 不在官方 test.use 白名单内`);
    }
    if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
      output[key] = entry;
      continue;
    }
    if (Array.isArray(entry) && entry.every((item) => typeof item === 'string')) {
      output[key] = entry as string[];
      continue;
    }
    throw new RangeError(`${field}.${key} 只允许字符串/数字/布尔/字符串数组`);
  }
  return output as NonNullable<ContractRunOptions['use']>;
}

/** 项目矩阵：每项必须带 name，use 走同一白名单。 */
function pickProjects(value: unknown): NonNullable<ContractRunOptions['projects']> {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new RangeError('options.projects 必须是数组');
  if (value.length > 8) throw new RangeError('options.projects 最多 8 项');
  const names = new Set<string>();
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new RangeError(`options.projects[${index}] 必须是对象`);
    const name = entry['name'];
    if (typeof name !== 'string' || name.trim() === '' || name.length > 64) {
      throw new RangeError(`options.projects[${index}].name 必须是 1..64 字符`);
    }
    if (names.has(name)) throw new RangeError(`options.projects 项目名重复：${name}`);
    names.add(name);
    const use = pickUseMap(entry['use'], `options.projects[${index}].use`);
    return { name, use };
  }) as NonNullable<ContractRunOptions['projects']>;
}

// ---------------------------------------------------------------- v3：expect 全量
type ResolvedExpect = NonNullable<ContractRunOptions['expect']>;
type ResolvedScreenshotExpect = NonNullable<ResolvedExpect['toHaveScreenshot']>;
type ResolvedAriaExpect = NonNullable<ResolvedExpect['toMatchAriaSnapshot']>;

/** 官方 config.expect 允许的键（与 contracts caseExpectConfigSchema 同一口径；未登记的键一律拒绝） */
const EXPECT_KEYS: readonly string[] = ['timeoutMs', 'toHaveScreenshot', 'toMatchAriaSnapshot'];
const TO_HAVE_SCREENSHOT_KEYS: readonly string[] = [
  'maxDiffPixels',
  'maxDiffPixelRatio',
  'threshold',
  'animations',
  'caret',
  'scale',
  'stylePath',
];
const TO_MATCH_ARIA_SNAPSHOT_KEYS: readonly string[] = ['timeoutMs'];

function assertKnownKeys(value: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new RangeError(`${field}.${key} 不是官方 config.expect 支持的配置项`);
  }
}

/** 0..1 的比值（官方 maxDiffPixelRatio / threshold；两端点都合法） */
function pickRatio(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`${field} 必须是数字`);
  if (value < 0 || value > 1) throw new RangeError(`${field} 必须在 0..1 之间`);
  return value;
}

function pickNonEmptyString(value: unknown, maxLength: number, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new RangeError(`${field} 必须是非空字符串`);
  if (value.length > maxLength) throw new RangeError(`${field} 长度不能超过 ${maxLength}`);
  return value;
}

function pickScreenshotExpect(value: unknown): ResolvedScreenshotExpect {
  if (!isRecord(value)) throw new RangeError('options.expect.toHaveScreenshot 必须是对象');
  assertKnownKeys(value, TO_HAVE_SCREENSHOT_KEYS, 'options.expect.toHaveScreenshot');
  const parsed: ResolvedScreenshotExpect = {};
  if (value['maxDiffPixels'] !== undefined && value['maxDiffPixels'] !== null) {
    parsed.maxDiffPixels = pickNumber(value['maxDiffPixels'], 0, 0, 100_000, 'options.expect.toHaveScreenshot.maxDiffPixels');
  }
  if (value['maxDiffPixelRatio'] !== undefined && value['maxDiffPixelRatio'] !== null) {
    parsed.maxDiffPixelRatio = pickRatio(value['maxDiffPixelRatio'], 'options.expect.toHaveScreenshot.maxDiffPixelRatio');
  }
  if (value['threshold'] !== undefined && value['threshold'] !== null) {
    parsed.threshold = pickRatio(value['threshold'], 'options.expect.toHaveScreenshot.threshold');
  }
  if (value['animations'] !== undefined && value['animations'] !== null) {
    parsed.animations = pickEnum(
      value['animations'],
      SCREENSHOT_ANIMATIONS,
      'disabled',
      'options.expect.toHaveScreenshot.animations',
    );
  }
  if (value['caret'] !== undefined && value['caret'] !== null) {
    parsed.caret = pickEnum(value['caret'], SCREENSHOT_CARETS, 'hide', 'options.expect.toHaveScreenshot.caret');
  }
  if (value['scale'] !== undefined && value['scale'] !== null) {
    parsed.scale = pickEnum(value['scale'], SCREENSHOT_SCALES, 'css', 'options.expect.toHaveScreenshot.scale');
  }
  if (value['stylePath'] !== undefined && value['stylePath'] !== null) {
    parsed.stylePath = pickNonEmptyString(value['stylePath'], 4096, 'options.expect.toHaveScreenshot.stylePath');
  }
  return parsed;
}

function pickAriaSnapshotExpect(value: unknown): ResolvedAriaExpect {
  if (!isRecord(value)) throw new RangeError('options.expect.toMatchAriaSnapshot 必须是对象');
  assertKnownKeys(value, TO_MATCH_ARIA_SNAPSHOT_KEYS, 'options.expect.toMatchAriaSnapshot');
  const parsed: ResolvedAriaExpect = {};
  if (value['timeoutMs'] !== undefined && value['timeoutMs'] !== null) {
    parsed.timeoutMs = pickNumber(
      value['timeoutMs'],
      0,
      0,
      120_000,
      'options.expect.toMatchAriaSnapshot.timeoutMs',
    );
  }
  return parsed;
}

/**
 * 断言配置（v3 全量：官方 config.expect 的 timeout / toHaveScreenshot / toMatchAriaSnapshot）。
 * 未登记的键抛 RangeError —— 配置错误不许静默穿透（与 contracts 的 .strict() 同纪律）。
 */
function pickExpect(value: unknown): ResolvedExpect {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new RangeError('options.expect 必须是对象');
  assertKnownKeys(value, EXPECT_KEYS, 'options.expect');
  const output: ResolvedExpect = {};
  if (value['timeoutMs'] !== undefined && value['timeoutMs'] !== null) {
    output.timeoutMs = pickNumber(value['timeoutMs'], 5000, 100, 120_000, 'options.expect.timeoutMs');
  }
  if (value['toHaveScreenshot'] !== undefined && value['toHaveScreenshot'] !== null) {
    output.toHaveScreenshot = pickScreenshotExpect(value['toHaveScreenshot']);
  }
  if (value['toMatchAriaSnapshot'] !== undefined && value['toMatchAriaSnapshot'] !== null) {
    output.toMatchAriaSnapshot = pickAriaSnapshotExpect(value['toMatchAriaSnapshot']);
  }
  return output;
}
