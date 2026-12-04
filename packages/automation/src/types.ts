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
  STEP_ACTIONS as CONTRACT_STEP_ACTIONS,
  type CaseConfig,
  type RunOptions as ContractRunOptions,
  type Step as ContractStep,
  type StepAction as ContractStepAction,
  type Target as ContractTarget,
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
  /** 断言配置（官方 config.expect 子集）。 */
  expect?: ContractRunOptions['expect'];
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
  /** 官方 config.expect 覆盖。 */
  expect: NonNullable<ContractRunOptions['expect']>;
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
  if (value < min || value > max) throw new RangeError(`${field} 必须在 ${min}..${max} 之间`);
  return Math.floor(value);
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
    resolved.auth = { mode: 'state', statePath };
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
  return resolved;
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

/** 断言配置：只支持官方 config.expect.timeout。 */
function pickExpect(value: unknown): NonNullable<ContractRunOptions['expect']> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new RangeError('options.expect 必须是对象');
  const timeoutMs = value['timeoutMs'];
  if (timeoutMs === undefined || timeoutMs === null) return {};
  return { timeoutMs: pickNumber(timeoutMs, 5000, 100, 120_000, 'options.expect.timeoutMs') };
}