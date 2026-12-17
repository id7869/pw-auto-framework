/**
 * 运行编排服务：状态机、并发队列、取消、超时、逐项结果与产物入库。
 * 契约：docs/api-contract.md §5、§0.5。
 *
 * 关键纪律
 * - 状态唯一口径：`passed ⇔ unexpected===0 && (failOnFlaky ? flaky===0 : true) && exitCode===0`（deriveRunStatus）；
 * - `cancelled`/`error` 由内部事件决定，不看退出码；
 * - 引擎（packages/automation）是唯一执行方，本服务只编排、入库、发事件；
 * - 不伪造任何结果：引擎缺失/异常 → 运行置 error，并写清机器可读错误码。
 */

import type { DatabaseSync } from 'node:sqlite';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import {
  ARTIFACT_CONTENT_TYPES,
  EMPTY_RUN_STATS,
  CHANNEL_EXHAUSTED_MESSAGE,
  EVIDENCE_GATE_UNMET_MESSAGE,
  HEAL_ESCALATION_REQUIRED_MESSAGE,
  PREFLIGHT_FAILED_MESSAGE,
  STREAM_TRUNCATE_BYTES,
  buildItemKey,
  caseIdFromItemKey,
  deriveRunStatus,
  isTerminalRunStatus,
  rowIndexFromItemKey,
  runOptionsSchema,
  validateStepColumns,
  type Artifact,
  type ArtifactKind,
  type ArtifactListQuery,
  type CreateRunRequest,
  type EnvironmentFingerprint,
  type ItemOutcome,
  type Page,
  type Run,
  type RunDiagnostics,
  type RunError,
  type RunItem,
  type RunItemAttempt,
  type RunItemListQuery,
  type RunListQuery,
  type EvidenceGate,
  type RunOptions,
  type RunStats,
  type RunStatus,
  type RunShard,
  type RunAuthCase,
  type RunAuthSnapshot,
  type ContrastMatrix,
  type AuthResolution,
  resolveAuthProfileId,
  resolveEvidenceGateMode,
  resolvePreflightMode,
  resolvePreflightProxyMode,
  resolveEscalationOptions,
  escalationRoundOf,
  type Preflight,
  type Step,
  type StepTrace,
  type ErrorDetail,
  type ValidateDiagnostic,
  RUN_VALIDATE_DEFAULTS,
  resolveCaseSerial,
  resolveLocatorLint,
} from '@pw-auto/contracts';
import type {
  CaseSnapshot,
  EngineRunArtifact,
  EngineRunItem,
  EngineRunItemAttempt,
  EngineRunOptions,
  EngineRunRequest,
  EngineRunResult,
  ExecutionEngine,
} from '@pw-auto/automation';
import { findRepoRoot } from '../config.ts';
import { withTransaction } from '../db/sql.ts';
// P0-2（plan §5 N1）：归因是纯规则（无 IO / 无 LLM / 无网络），判定在 diagnosis.ts，这里只负责在收口时调用与入库
import { aggregateRunAttribution, sideEffectSourcesFromMatrix, withRunItemAttribution } from '../diagnosis.ts';
// P0-3（plan §5 N5）：证据门同样是纯函数（无 IO / 无 LLM / 无网络），本文件只负责在建 run 与 finalize 两个时机调用
import { evaluateEvidenceClaim, evaluateEvidenceGate, probeRequestIssues } from './evidence-gate.ts';
// P1-3（plan §5 N6）：预检同样是确定性检查（同步、可注入探针），本文件只负责在建 run 前调用与留痕
import { failingPreflightLegs, runPreflight, type BrowserChannelProbe } from './preflight.ts';
import { controlFingerprintOf } from './facts.ts';
// P0-4 补口（F3）：重跑前的同层升级门禁与 POST /escalations 共用同一套计数（evaluateEscalationGate）
import { escalationRefusalDetails, escalationStateForCase, requestEscalation, escalationBudgetForCase } from './regression.ts';
// P1-4（plan §5 C1）：自动升级控制器（纯判定 + 编排；预算走 t22 口径，不接受请求侧放宽）
import { runEscalationRound, type EscalationRoundResult } from './escalation.ts';
// P1-2（plan §5 N2）：通道矩阵探针（执行器注入，本服务只负责触发、落库与回读）
import { runChannelProbe, type ContrastCellSpec, type ContrastProbeExecutor } from '@pw-auto/automation';
// P1-2（t36）：真实通道探针（工厂形态）+ 计划构造 + 不可用信号
import {
  ContrastProbeUnavailableError,
  buildContrastProbePlan,
  isContrastProbeFactory,
  isGuardedContrastProbe,
  type ContrastProbeFactory,
} from './contrast-probe-playwright.ts';
import { AppError, evidenceGateUnmet, serialConflict } from '../errors.ts';
import type { EngineHandle } from '../engine.ts';
import type { AuthPlan, AuthService, CaseAuthInput, SessionSeedMeta } from './auth.ts';
import type { NlService } from './nl.ts';
import type { FactsService } from './facts.ts';
import { evaluateFlakyBudget, FLAKY_BUDGET_EXCEEDED_CODE, type FlakyService } from './flaky.ts';
import {
  collectMergedReportArtifacts,
  defaultShardMergeExecutor,
  type ShardMergeExecutor,
  type ShardMergeOutcome,
} from './shard-merge.ts';
import { newId } from '../ids.ts';
import { baseEnvironment, resolvePlaywrightCliPath } from '../official.ts';
import { assertWithinRoot, ensureDir, isWithinRoot, runWorkspaceDir, toRelativePosix } from '../paths.ts';
import { writeAudit } from '../repositories/audit.ts';
import {
  insertBaselineChanges,
  listBaselineChanges,
  listLatestBaselineFilesForCase,
  type BaselineChangeInput,
  type BaselineChangeRecord,
} from '../repositories/baseline-changes.ts';
import * as caseRepo from '../repositories/cases.ts';
import * as datasetRepo from '../repositories/datasets.ts';
import { getIdempotency, saveIdempotency } from '../repositories/idempotency.ts';
import * as runRepo from '../repositories/runs.ts';
import type { ArtifactInsert } from '../repositories/runs.ts';
import * as suiteRepo from '../repositories/suites.ts';
import { requireSystem } from '../repositories/systems.ts';
import type { RunCaseSnapshot, RunSnapshot } from '../snapshot.ts';
import { hashError, isoNow, jsonText, sha256Hex, truncateUtf8 } from '../utils.ts';
import { assertSnapshotUpdateConfirmed, diffSnapshotFiles, scanSnapshotFiles, snapshotUpdateWarning } from './baseline-gate.ts';
import { blockingDiagnostics, summarizeDiagnostics } from './resolve-check.ts';
import { lintCaseLocators, type LocatorLintFinding } from './locator-lint.ts';
import { applySelection, planSelection } from './selection.ts';
import { RunEventBus, type RunEventListener } from './events.ts';
import { collectSemanticClosure, collectSemanticWarnings } from './semantic-closure.ts';

export interface RunServiceConfig {
  /**
   * P1-3（plan §5 N6）：仓库根（预检的 repo/deps 腿检查这里）。
   * 可选：装配层（container）不传时由 findRepoRoot() 兜底（源码就在仓库内，必然能定位），
   * 这样既不改容器装配，又能让预检真正查对目录。
   */
  repoRoot?: string;
  dataDir: string;
  runTimeoutMs: number;
  caseTimeoutMs: number;
  maxConcurrentRuns: number;
  keepRuns: number;
  queueLimit: number;
  browser: string;
  headed: boolean;
  /** v5：sessionStorage sidecar 的全局注入开关（PW_AUTH_SESSION_STORAGE=0 → 全局不注入；undefined = 开启） */
  authSessionStorageEnabled?: boolean;
}

export interface RunServiceDeps {
  db: DatabaseSync;
  engine: EngineHandle;
  config: RunServiceConfig;
  log: (message: string) => void;
  /** NL 门禁（无 nl 的旧用例完全不受影响） */
  nl: NlService;
  /** v4：登录态解析与 setup 预登录 */
  auth: AuthService;
  /** P1（plan §4.9）：事实基线（structureBaseline 注入 aria 结构断言） */
  facts: FactsService;
  /** P1（plan §4.8）：flaky 台账（预算门禁的上一次 flaky 一侧） */
  flaky: FlakyService;
  /** P1（plan §4.6）：分片批合并执行器（缺省走 automation；单测注入 fake） */
  mergeExecutor?: ShardMergeExecutor;
  /**
   * P1-2（plan §5 N2）：通道矩阵探针执行器。
   * - 工厂（ContrastProbeFactory，t36 生产缺省）：每次矩阵用 run 的 plan 现造执行器；
   * - 两参执行器（单测注入的 fake）：行为与 t27 完全一致，不需要真浏览器；
   * - undefined = 未接入（PW_CONTRAST_PROBE=off）→ POST /probe 返回 501 并说明原因，不假装跑过。
   */
  contrastProbe?: ContrastProbeExecutor | ContrastProbeFactory;
  /**
   * P1-3 余项（t29）：预检 browser 腿探针（单测注入 fake；不传则用 preflight 的生产探针，
   * 开关是 PW_PREFLIGHT_BROWSER=1，默认关闭 → 只 warn 不误杀）。
   */
  preflightBrowserProbe?: BrowserChannelProbe;
}

interface ActiveState {
  controller: AbortController;
  timedOut: boolean;
  cancelRequested: boolean;
  finalized: boolean;
  graceTimer: NodeJS.Timeout | null;
}

interface ExecuteOutcome {
  items: RunItem[];
  artifacts: ArtifactInsert[];
  stats: RunStats;
  exitCode: number | null;
  environment: EnvironmentFingerprint | null;
  reportPath: string | null;
  specPath: string | null;
  command: string[];
  warnings: string[];
  cancelled: boolean;
  error: RunError | null;
  /** v3（plan §4.4）：updateSnapshots 非 none 时本次运行产出的基线变更（逐文件） */
  baselineChanges: BaselineChangeInput[];
  /** P1（plan §4.6）：引擎报告的分片合并不完整（跨 run 的最终判定见 finalizeRun） */
  mergedPartial: boolean;
  /**
   * v5：本次运行是否真的把 sessionStorage sidecar 交给了引擎。
   * null = 没有需要登录态的成员（不记录）；true/false = 有结论（落 runs.session_storage_injected）。
   */
  sessionStorageInjected: boolean | null;
}

/**
 * run 状态 → 分片状态（plan §4.6 的 5 态）。
 * cancelled / error 归 missing：这种分片没有可合并的完整 blob，「缺一片」必须如实反映成 partial，
 * 不能因为 run 只是「异常结束」就假装它是一片成功的分片。
 */
const SHARD_STATUS_BY_RUN_STATUS: Record<RunStatus, RunShard['status']> = {
  queued: 'pending',
  running: 'running',
  passed: 'passed',
  failed: 'failed',
  cancelled: 'missing',
  error: 'missing',
};

/**
 * 批模式开关（**当前恒为 false = 未启用**）。
 *
 * 背景（t7 端到端实测 F2）：官方 shard 是**按测试文件**分片的，而本框架的执行模型是
 * 「每个用例 / 每行数据一次引擎调用」。把 shard={current,total} 写进逐调用 config，会让只含 1 个
 * test 的调用在 shard 2/2 下选中 0 项，直接报 ENGINE_ERROR（套件与单用例多数据行两种场景都复现）。
 *
 * 因此默认改走 **api 层切成员**（splitMembersForShard）并逐调用不传 shard；官方 shard 与
 * mergeBlobDirs 只在「一次引擎调用跑整批成员」的批模式里才有意义 —— 那个模式还没做，
 * 落地时把本开关打开，并在 buildEngineOptions 里补回 shard 与 mergeBlobDirs 的透传。
 */
const BATCH_SHARD_MODE = false;

const CANCEL_GRACE_MS = 3000;
const DEFAULT_RUN_OPTIONS: RunOptions = {
  retries: 0,
  workers: 1,
  timeoutMs: 60000,
  trace: 'retain-on-failure',
  screenshot: 'only-on-failure',
  video: 'off',
  headed: false,
  browser: 'chromium',
  failOnFlaky: false,
  allowStaleNl: false,
};

/**
 * 逐调用**不再**透传择跑参数（t27 / t10 评审 S1+S2）：
 * - grep：api 已按用例名+tags 过滤，官方 --grep 只匹配标题 → 二次过滤会让 tag-only/带锚点表达式选 0 项；
 * - changed：api 用快照指纹算出子集，官方 --only-changed 依赖 git（生成 spec 在 .gitignore 下会选 0 项）；
 * - lastFailed / all：本来就不产生 CLI 参数。
 * 因此 buildEngineOptions 不再发射 `selection` 键；引擎侧的 selection→CLI 映射留给「一次调用跑整批」的批模式。
 */
/** v4：把用例记录裁剪成登录态解析所需的最小输入 */
function authInputOf(record: {
  id: string;
  steps: unknown;
  systemId?: string | null;
  authMode?: 'inherit' | 'none';
  authProfileId?: string | null;
}): CaseAuthInput {
  return {
    caseId: record.id,
    steps: record.steps,
    ...(record.systemId === undefined ? {} : { systemId: record.systemId }),
    ...(record.authMode === undefined ? {} : { authMode: record.authMode }),
    ...(record.authProfileId === undefined ? {} : { authProfileId: record.authProfileId }),
  };
}

/**
 * 从预检 browser 矩阵派生「直连对照」（t40 / F1）。
 *
 * 判定口径（只在两项都探测过时才给结论，否则返回 null = 未采集）：
 * - 绕过代理的档（proxy='direct'）探测通过，且经过系统代理的档（proxy='system'）探测失败
 *   → 直连可达、浏览器（走代理）不可达 → { httpStatus: 200, browserOk: false, proxyConfigured: true }；
 * - 其它组合一律 null：探不了、只探了一档、两档结论一致 —— 都不构成「代理拦截」的对照。
 *
 * 说明：httpStatus 在这里用「绕过代理探测可达 = 200」代换（预检是真浏览器 goto，不是 curl）；
 * binaryMismatch 未采集 → null（不臆造）。
 */
/** C1 循环等待新 run 终态的上限（毫秒）：超时按 stopped 收尾，不把请求挂死 */
const ESCALATION_WAIT_TIMEOUT_MS = 120_000;
/** 轮询间隔（毫秒）：run 由 pump 在同一个事件循环里推进，25ms 足够且不占 CPU */
const ESCALATION_WAIT_INTERVAL_MS = 25;
/** case:<caseId> 解析矩阵时最多翻几页（每页 100 份运行）；只是防御性上限，正常一两页就命中 */
const CASE_MATRIX_SCAN_MAX_PAGES = 50;

export function directProbeFromPreflight(
  preflight: Preflight | undefined,
): import('../diagnosis.ts').AttributionDirectProbe | null {
  if (preflight === undefined) return null;
  const cells = preflight.browser?.matrix ?? [];
  const direct = cells.find((cell) => cell.proxy === 'direct' && cell.probed);
  const system = cells.find((cell) => cell.proxy === 'system' && cell.probed);
  if (direct === undefined || system === undefined) return null;
  if (direct.ok !== true || system.ok !== false) return null;
  return { httpStatus: 200, browserOk: false, proxyConfigured: true, binaryMismatch: null };
}

/** finalize 归因的证据来源（纯函数，便于单测）：缺什么就留空，不补假数据 */
export function attributionSourcesForRun(run: {
  contrastMatrix?:
    | {
        cells: readonly {
          channel: string;
          input: string;
          pass: number;
          fail: number;
          netRequests: number;
        }[];
      }
    | undefined;
  preflight?: Preflight | undefined;
}): import('../diagnosis.ts').AttributionEvidenceSources {
  const sources: import('../diagnosis.ts').AttributionEvidenceSources = {};
  if (run.contrastMatrix !== undefined) {
    sources.matrix = run.contrastMatrix.cells;
    // t48（评审 H1）：探针采到的副作用观测（业务请求数 / DOM 是否变化）已随矩阵落库，
    // 这里回灌成归因的 network / state —— 反推不出来的那一半仍然保持缺省（= null），不填 0/false。
    Object.assign(sources, sideEffectSourcesFromMatrix(run.contrastMatrix.cells));
  }
  const directProbe = directProbeFromPreflight(run.preflight);
  if (directProbe !== null) sources.directProbe = directProbe;
  // network / state 的其余情形保持缺省（= null 未采集）：引擎还没采，绝不填 0/false
  return sources;
}

export class RunService {
  private readonly db: DatabaseSync;
  private readonly engine: EngineHandle;
  private readonly config: RunServiceConfig;
  private readonly log: (message: string) => void;
  private readonly nl: NlService;
  private readonly bus = new RunEventBus();
  private readonly active = new Map<string, ActiveState>();
  private readonly playwrightCliPath = resolvePlaywrightCliPath();
  private pumping = false;
  /** 进程关闭后禁止再写库（避免 shutdown 后异步收尾造成「已关闭数据库」异常） */
  private closed = false;
  /** v4：正在运行且注入过登录态的档案 id（删除档案时判 AUTH_PROFILE_IN_USE） */
  /** v4 M7：档案占用计数（同一档案被多个运行共享时不被误判为空闲而误删） */
  private readonly activeAuthProfiles = new Map<string, number>();
  private readonly auth: AuthService;
  private readonly facts: FactsService;
  private readonly flaky: FlakyService;
  private readonly mergeExecutor: ShardMergeExecutor;
  /** P1-2：通道探针执行器（工厂或 fake；undefined = 未接入，POST /probe 给 501） */
  private readonly contrastProbe: ContrastProbeExecutor | ContrastProbeFactory | undefined;
  /** P1-3 余项（t29）：预检 browser 腿探针（undefined = 用 preflight 的缺省生产探针） */
  private readonly preflightBrowserProbe: BrowserChannelProbe | undefined;

  constructor(deps: RunServiceDeps) {
    this.db = deps.db;
    this.engine = deps.engine;
    this.config = deps.config;
    this.log = deps.log;
    this.nl = deps.nl;
    this.auth = deps.auth;
    this.facts = deps.facts;
    this.flaky = deps.flaky;
    this.mergeExecutor = deps.mergeExecutor ?? defaultShardMergeExecutor;
    this.contrastProbe = deps.contrastProbe;
    this.preflightBrowserProbe = deps.preflightBrowserProbe;
    ensureDir(join(this.config.dataDir, 'runs'));
  }

  get eventBus(): RunEventBus {
    return this.bus;
  }

  /** v4：当前被运行占用的登录态档案（AuthService 删除前查询） */
  activeAuthProfileIds(): ReadonlySet<string> {
    return new Set(this.activeAuthProfiles.keys());
  }

  subscribe(runId: string, listener: RunEventListener): () => void {
    return this.bus.subscribe(runId, listener);
  }

  /** 启动恢复：非终态置 error(RUN_INTERRUPTED)；按保留策略清理最旧运行（跳过基线引用） */
  recover(): void {
    const interrupted = runRepo.markInterruptedRuns(this.db, isoNow());
    if (interrupted.length > 0) {
      this.log(`[runs] 启动恢复：${interrupted.length} 个未完成运行已置为 error(RUN_INTERRUPTED)`);
    }
    const stale = runRepo.listRunIdsForRetention(this.db, this.config.keepRuns);
    for (const runId of stale) {
      runRepo.deleteRunCascade(this.db, runId);
      this.removeWorkspace(runId);
    }
    if (stale.length > 0) this.log(`[runs] 保留策略：清理 ${stale.length} 个最旧运行`);
  }

  private removeWorkspace(runId: string): void {
    const dir = runWorkspaceDir(this.config.dataDir, runId);
    try {
      if (isWithinRoot(join(this.config.dataDir, 'runs'), dir)) rmSync(dir, { recursive: true, force: true });
    } catch {
      // 工作区清理失败不影响主流程
    }
  }

  // ── 创建运行 ────────────────────────────────────────────────────────────

  create(
    input: CreateRunRequest,
    idempotencyKey: string | null,
    actor: string,
    authWarnings: readonly string[] = [],
  ): { run: Run; replayed: boolean } {
    // 幂等哈希覆盖**完整请求体**（target/datasetId/options/reason），options 先按 schema 归一化
    // （补齐默认值 + 丢弃未知键），保证「同体不同字段顺序」稳定命中重放。
    const normalizedOptions = runOptionsSchema.parse(input.options ?? {});
    const requestHash = sha256Hex(
      jsonText({
        target: input.target,
        datasetId: input.datasetId ?? null,
        options: normalizedOptions,
        reason: input.reason ?? null,
      }),
    );

    if (idempotencyKey !== null) {
      const existing = getIdempotency(this.db, idempotencyKey);
      if (existing) {
        if (existing.scope !== 'run' || existing.requestHash !== requestHash) {
          throw new AppError('IDEMPOTENCY_CONFLICT', '同一 Idempotency-Key 已被不同请求体使用，拒绝复用');
        }
        const found = runRepo.getRunById(this.db, existing.resourceId);
        if (found) return { run: found, replayed: true };
      }
    }

    const queuedCount = runRepo.countRunsInStatuses(this.db, ['queued']);
    if (queuedCount >= this.config.queueLimit) {
      throw new AppError('TOO_MANY_RUNS', `排队运行已达上限 ${this.config.queueLimit}，请等待当前运行结束`);
    }

    // P1（plan §4.5）：择跑在**建快照之后、任何门禁之前**收口 ——
    // 先把「这次到底跑哪些用例 / 哪些数据行」算成子集，之后所有门禁、快照、引擎都只看这个子集，
    // 避免出现「择跑说只跑 2 个、serial 门禁却按 50 个报冲突」这类口径分叉。
    const rawSnapshot = this.buildSnapshot(input);
    const selectionPlan = planSelection({
      db: this.db,
      snapshot: rawSnapshot,
      options: normalizedOptions,
      target: input.target,
      datasetId: input.datasetId ?? null,
    });
    const snapshot = applySelection(rawSnapshot, selectionPlan);
    // P1-3（plan §5 N6 / §7 预检门禁）：在建工作区、占排队名额之前过五条腿。
    // enforce（缺省）红灯 → 422 PREFLIGHT_FAILED；warn/off → 放行但留痕（run.preflight 可回读）。
    const preflightOutcome = this.preflightGate(snapshot, normalizedOptions, { actor, target: input.target });
    // P0-4 补口（评审 F3 / 方案 §7）：升级门禁必须在**重跑入口**（POST /runs）也生效。
    // 位置刻意排在预检之后：环境/装配红灯优先报（那是「跑不起来」），升级门禁报的是「不该再用同一通道跑」。
    this.assertEscalationRunnable(snapshot);
    // P1（plan §4.14）：定位策略 lint。warn 只留痕，error 在建工作区之前 422 拒绝（可执行建议见 details）。
    const lintWarnings = this.locatorLintGate(snapshot, normalizedOptions);
    const overrideProfileId = resolveAuthProfileId(normalizedOptions);
    // v4：创建时固化逐用例登录态解析计划（只存元数据；详情/列表按它展示，执行期按它注入）
    snapshot.authPlan = this.buildAuthPlan(snapshot, overrideProfileId);
    // NL 门禁（§12.4）：必须在建工作区/入队前拒绝；stale 运行需 options.allowStaleNl=true
    this.assertNlGate(input.target, normalizedOptions.allowStaleNl);
    // v5：被引用语义的 NL 已过期（stale）不阻断运行，但必须进运行诊断（证据链要能看出跑的是旧步骤）
    const semanticWarnings = this.semanticStaleWarnings(input);
    // v3（plan §4.4）：基线更新门禁 —— updateSnapshots 非 none 必须显式 confirm（428），且在建工作区之前拒绝
    const confirmBaseline = (input as CreateRunRequest & { confirm?: boolean }).confirm === true;
    assertSnapshotUpdateConfirmed(normalizedOptions.updateSnapshots, confirmBaseline);
    // P0-3（plan §5 N5 / §7 证据门禁）：在**建工作区/入队之前**判一次申报（结构规则）。
    // enforce（缺省）违规 → 422 EVIDENCE_GATE_UNMET，不消耗排队名额、不留一条「假运行」；
    // warn → 放行但把违规写进 warnings（finalize 还会把完整结论落库，可回读）。
    const evidenceGateWarnings = this.evidenceGateClaimGate(normalizedOptions);
    // v3（plan §4.7）：serial 用例强制 retries=0/workers=1/repeatEach=1；显式冲突 → 422 SERIAL_CONFLICT
    const serialCaseIds = this.assertSerialRunnable(snapshot, input.options);
    // v3（plan §4.1）：定位预检结论命中即阻断 run（validate.resolveCheck=false 可回退）
    const resolveGate = this.resolveGate(snapshot, normalizedOptions);
    const baseOptions: RunOptions = input.options ?? { ...DEFAULT_RUN_OPTIONS, timeoutMs: this.config.caseTimeoutMs };
    const options: RunOptions = {
      ...baseOptions,
      // serial：强制零重试/单 worker/不重复（冲突已在上面 422 拒绝，这里只是最后一道收口）
      ...(serialCaseIds.length > 0 ? { retries: 0, workers: 1, repeatEach: 1 } : {}),
      // 预检开关与结论随运行固化：run 记录里能看出「这次跑之前有没有做预检、结论是什么」
      validate: {
        resolveCheck: normalizedOptions.validate?.resolveCheck ?? RUN_VALIDATE_DEFAULTS.resolveCheck,
        // 显式给了 lint 档位才落库（缺省不落，避免与 P0 的运行记录逐字节不一致）：
        // 运行记录要能回答「这次为什么没被 lint 拦」，档位就是答案
        ...(normalizedOptions.validate?.locatorLint === undefined
          ? {}
          : { locatorLint: normalizedOptions.validate.locatorLint }),
        diagnostics: resolveGate.diagnostics,
      },
    };
    const runId = newId('run');
    const workspaceDir = ensureDir(runWorkspaceDir(this.config.dataDir, runId));
    assertWithinRoot(join(this.config.dataDir, 'runs'), workspaceDir, '运行工作区越界');
    const now = isoNow();
    const run: Run = {
      id: runId,
      kind: input.target.kind,
      caseId: input.target.kind === 'case' ? input.target.caseId : null,
      suiteId: input.target.kind === 'suite' ? input.target.suiteId : null,
      datasetId: input.datasetId ?? null,
      options,
      status: 'queued',
      queuePosition: null,
      requestedAt: now,
      startedAt: null,
      finishedAt: null,
      cancelRequestedAt: null,
      exitCode: null,
      stats: { ...EMPTY_RUN_STATS },
      itemsCount: 0,
      artifactsCount: 0,
      environment: baseEnvironment(options.browser),
      error: null,
      diagnostics: {
        playwrightCliPath: this.playwrightCliPath,
        command: [],
        specPath: null,
        reportPath: null,
        workspaceDir,
        warnings: [
          ...(this.engine.engine === null ? [this.engine.reason ?? '执行引擎不可用'] : []),
          ...authWarnings,
          // P1（plan §4.5）：择跑留痕 —— 报告上要能直接看出「这次只跑了上次失败项」
          ...selectionPlan.notes,
          ...semanticWarnings,
          // v4 R17：运行级 override 优先于用例/系统设置，显式记录（跨系统时可能是误配）
          ...(overrideProfileId === null
            ? []
            : ['本次运行使用运行级登录态档案（options.authProfileId=' + overrideProfileId + '），优先于用例与系统设置']),
          ...(serialCaseIds.length === 0
            ? []
            : [`serial 用例 ${serialCaseIds.join('、')}：已强制 retries=0 / workers=1 / repeatEach=1（防止重试/并行重复建单）`]),
          ...resolveGate.warnings,
          // P1（plan §4.14）：lint 与 resolve-check 诊断**并存**（前者进 warnings，后者进 options.validate.diagnostics）
          ...lintWarnings,
          ...(snapshotUpdateWarning(normalizedOptions.updateSnapshots) === null
            ? []
            : [snapshotUpdateWarning(normalizedOptions.updateSnapshots) as string]),
          ...(resolveGate.diagnostics.length === 0
            ? []
            : [`定位预检产出 ${resolveGate.diagnostics.length} 条诊断（详见 options.validate.diagnostics）`]),
          // P0-3：证据门 warn 档的留痕（enforce 档在这里已经 422，走不到下面）
          ...evidenceGateWarnings,
          // P1-3：预检 warn/off 档的留痕（enforce 红灯在这里已经 422）
          ...preflightOutcome.warnings,
        ],
        // P1-3：预检结论随运行落库（落库载体，对外投影成 run.preflight）
        preflight: preflightOutcome.preflight,
      },
      idempotencyKey,
      };

    withTransaction(this.db, () => {
      runRepo.insertRun(this.db, { run, snapshot, workspaceDir, idempotencyKey });
      if (idempotencyKey !== null) {
        saveIdempotency(this.db, {
          key: idempotencyKey,
          scope: 'run',
          requestHash,
          resourceId: runId,
          responseStatus: 202,
          createdAt: now,
        });
      }
    });

    // P1-3（plan §5 N6）：预检被降级（off/warn）且确实有红灯 → 审计留痕。
    // enforce 档在 preflightGate 里已经 422，走不到这里；能到这里的 fail 一定是 override。
    if (preflightOutcome.preflight.verdict === 'fail') {
      writeAudit(this.db, {
        actor,
        action: 'run.preflight-override',
        target: runId,
        detail: {
          mode: preflightOutcome.preflight.mode,
          legs: failingPreflightLegs(preflightOutcome.preflight),
          fixHints: preflightOutcome.preflight.fixHints.map((hint) => hint.leg),
        },
      });
    }

    writeAudit(this.db, {
      actor,
      action: 'run.create',
      target: runId,
      detail: {
        kind: run.kind,
        caseId: run.caseId,
        suiteId: run.suiteId,
        datasetId: run.datasetId,
        reason: input.reason ?? null,
      },
    });

    // v3（plan §4.4）：带 confirm 的基线更新在「请求侧」留审计；
    // 执行侧的逐文件变更在 finalizeRun 落 run.baseline-change（actor=system，框架自身写入）。
    if ((normalizedOptions.updateSnapshots ?? 'none') !== 'none') {
      writeAudit(this.db, {
        actor,
        action: 'run.baseline-update',
        target: runId,
        detail: {
          mode: normalizedOptions.updateSnapshots,
          confirm: confirmBaseline,
          phase: 'requested',
          caseIds: this.casesOf(snapshot).map((item) => item.caseId),
        },
      });
    }

    this.pump();
    return { run: this.requireRun(runId), replayed: false };
  }

  // ── 升级门禁（P0-4 / plan §5 C1、§7；F3 补口：重跑路径） ────────────────

  /**
   * 重跑前的同层升级门禁（方案 §7「升级门禁：heal / 重跑前」）。
   *
   * 以前只有 POST /runs/{runId}/escalations 查这个门禁，走 POST /runs 重跑同一用例完全不查 ——
   * 于是同一通道可以无限重跑、永远见不到 409。现在建 run 之前按用例逐个判：
   * 同层连续失败达到「单轮上限 - 1」次就必须先升级（409 HEAL_ESCALATION_REQUIRED，details 给 nextChannel）；
   * 已在阶梯末端还给 409 CHANNEL_EXHAUSTED（带通道诊断报告）。
   * 计数与通道来源全部复用 escalationStateForCase()（内部走 evaluateEscalationGate），不复制第二套规则；
   * 预算（maxAttemptsPerRound）也由它按「该用例最近一次失败 run」取，**不看本次请求的 options**（评审 R5）。
   */
  private assertEscalationRunnable(snapshot: RunSnapshot): void {
    for (const item of this.casesOf(snapshot)) {
      // R5：预算由 escalationStateForCase 内部按「该用例最近一次失败 run」取，
      // 这里刻意**不传**本次请求的 options —— 请求方不能把同层上限调大来给自己放额度
      const state = escalationStateForCase(this.db, item.caseId);
      if (!state.upgradeRequired) continue;
      const details = escalationRefusalDetails(state);
      if (state.exhausted) {
        throw new AppError(
          'CHANNEL_EXHAUSTED',
          `${CHANNEL_EXHAUSTED_MESSAGE}（用例 ${item.caseId} / 通道 ${state.channel}）`,
          details,
        );
      }
      throw new AppError(
        'HEAL_ESCALATION_REQUIRED',
        `${HEAL_ESCALATION_REQUIRED_MESSAGE}（用例 ${item.caseId} / 通道 ${state.channel} → ${state.nextChannel}）`,
        details,
      );
    }
  }

  /** 预检 browser 腿的目标 origin：取用例首个 goto 的绝对地址（含 {{变量}} 的跳过） */
  private preflightTargetOrigin(snapshot: RunSnapshot): string | null {
    for (const item of this.casesOf(snapshot)) {
      for (const step of item.steps) {
        if (step.action !== 'goto') continue;
        const url = (step as { url?: unknown }).url;
        if (typeof url !== 'string' || url === '' || url.includes('{{')) continue;
        try {
          return new URL(url).origin;
        } catch {
          continue;
        }
      }
    }
    return null;
  }

  // ── 预检门禁（P1-3 / plan §5 N6、§7） ────────────────────────────────────

  /**
   * 五条腿的预检门禁：repo/deps/browser 由 preflight 服务判，dataset 由本次快照算；
   * auth 交给既有 AuthService（这里传 null=skip，避免与 authExpiryPolicy 出现两套口径）。
   * off/warn/enforce 只决定**拦不拦**，检查本身照跑 —— 否则 override 的留痕就是空话。
   */
  private preflightGate(
    snapshot: RunSnapshot,
    options: RunOptions,
    context: { actor: string; target: CreateRunRequest['target'] },
  ): { preflight: Preflight; warnings: string[] } {
    const mode = resolvePreflightMode(options.preflight);
    const targetOrigin = this.preflightTargetOrigin(snapshot);
    const preflight = runPreflight({
      // 三档来源交给预检自己判定并留痕（config = 显式配置；env = PW_PREFLIGHT_REPO_ROOT；auto = 按仓库定位）。
      // 以前这里先把三档合成一个 repoRoot 再传下去，结果是「预检说 pass」可能只是因为它扫了另一个目录，
      // 而结果里看不出这件事 —— 现在来源与路径都进结果，非 auto 还要写审计。
      configuredRoot: this.config.repoRoot ?? null,
      autoRoot: () => {
        try {
          return findRepoRoot();
        } catch {
          return process.cwd();
        }
      },
      mode,
      // 运行时数据目录（run 工作区）若在检查根内，由预检按相对前缀排除：
      // 那些是生成物（playwright.config.ts / *.spec.ts），当成「被 ignore 的源码」会天天红灯
      dataDir: this.config.dataDir,
      dataset: this.datasetPreflight(snapshot),
      // t29：browser 腿 —— proxyMode 来自 runOptions.preflight（缺省 system，direct 时绕代理探），
      // targetOrigin 取自用例首个 goto（真探针据此做直连 vs 浏览器对照）；
      // 探针缺省用 preflight 的生产探针（PW_PREFLIGHT_BROWSER=1 才真探），单测可注入 fake。
      proxyMode: resolvePreflightProxyMode(options.preflight),
      ...(targetOrigin === null ? {} : { targetOrigin }),
      ...(this.preflightBrowserProbe === undefined ? {} : { browserProbe: this.preflightBrowserProbe }),
      audit: (event) => {
        writeAudit(this.db, {
          actor: context.actor,
          action: 'run.preflight-root',
          target: context.target.kind === 'case' ? context.target.caseId : context.target.suiteId,
          detail: { ...event },
        });
      },
    });
    const legs = failingPreflightLegs(preflight);
    if (mode === 'enforce' && preflight.verdict === 'fail') {
      throw new AppError(
        'PREFLIGHT_FAILED',
        `${PREFLIGHT_FAILED_MESSAGE}（红灯腿：${legs.join('、')}）`,
        preflight.fixHints.map((hint) => ({ path: `preflight.${hint.leg}`, message: hint.message })),
      );
    }
    return {
      preflight,
      warnings:
        preflight.verdict === 'fail'
          ? [`预检(${mode}) 存在红灯：${legs.join('、')} —— 已按 ${mode} 放行并留痕（详见 run.preflight）`]
          : [],
    };
  }

  /** 本次快照的数据集列检查（无数据集 → null=skip）；口径与 UNKNOWN_COLUMN 同源 */
  private datasetPreflight(snapshot: RunSnapshot): { columnsOk: boolean; missingColumns?: string[] } | null {
    const cases =
      snapshot.kind === 'suite' ? (snapshot.suite?.cases ?? []) : snapshot.case === null ? [] : [snapshot.case];
    const missing = new Set<string>();
    let checked = false;
    for (const item of cases) {
      if (item.dataset === null) continue;
      checked = true;
      for (const issue of validateStepColumns(item.steps, item.dataset.columns)) missing.add(issue.path);
    }
    if (!checked) return null;
    return missing.size === 0 ? { columnsOk: true } : { columnsOk: false, missingColumns: [...missing] };
  }

  // ── 证据门（P0-3 / plan §5 N5、§7） ──────────────────────────────────────

  /**
   * 建 run 时的证据门：只看申报本身（结构规则），不依赖还没产生的运行结果。
   * 返回要追加进 diagnostics.warnings 的提示；enforce 违规直接 422（不建工作区、不占排队名额）。
   */
  private evidenceGateClaimGate(options: RunOptions): string[] {
    const claim = options.evidenceGate;
    if (claim === undefined) return [];
    const violations = evaluateEvidenceClaim(claim);
    if (violations.length === 0) return [];
    if (resolveEvidenceGateMode(claim) === 'enforce') {
      throw evidenceGateUnmet(
        `${EVIDENCE_GATE_UNMET_MESSAGE}（结论 ${claim.conclusion}）`,
        violations.map((item) => ({ path: item.rule, message: item.message })),
      );
    }
    return [
      `证据门(warn) 未通过：结论 ${claim.conclusion} 有 ${violations.length} 条违规——${violations
        .map((item) => item.message)
        .join('；')}`,
    ];
  }

  /**
   * 该用例最近一份通道矩阵（case:<caseId> 的解析口径）。
   *
   * t48（M1）：不再只看「最近 20 个 run」—— 那会把更早的合法矩阵挡在窗外；
   * 这里按 requested_at 倒序翻页，直到找到带矩阵的那一份或翻完为止。
   */
  private latestCaseContrastMatrix(caseId: string): ContrastMatrix | null {
    let cursor: string | undefined;
    for (let page = 0; page < CASE_MATRIX_SCAN_MAX_PAGES; page += 1) {
      const listed = runRepo.listRuns(this.db, {
        caseId,
        limit: 100,
        order: 'desc',
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const run of listed.items) {
        if (run.contrastMatrix !== undefined) return run.contrastMatrix;
      }
      if (listed.nextCursor === null) return null;
      cursor = listed.nextCursor;
    }
    return null;
  }

  /** finalize 时的证据门：带上运行最终状态再判一次（结论与结果矛盾会被抓出来） */
  private evidenceGateAtFinalize(options: RunOptions, status: RunStatus): EvidenceGate | undefined {
    const claim = options.evidenceGate;
    if (claim === undefined) return undefined;
    // t48（评审 M1）：按 ref **精确**解析矩阵 —— 引用哪份就校验哪份，
    // 不再拿「最近 20 个 run 里的第一份矩阵」去凑（会误拒更早的合法 ref，也会拿 A 的矩阵校验 B 的 ref）。
    // 解析不到时由 evaluateMatrixEvidence 判 EVIDENCE_MATRIX_REF_UNRESOLVED 并提示先跑 probe。
    // t54（第二轮评审）：解到矩阵后先判**完整性**（cells 非空 / 覆盖 ESCALATION_CHANNELS / 每格 ≥3 次）——
    // 空矩阵或单通道矩阵给 EVIDENCE_MATRIX_INCOMPLETE，不进入「全通道失败 / 存在可通过通道」的方向判定。
    return evaluateEvidenceGate(claim, {
      runStatus: status,
      contrastMatrixOf: (target) =>
        target.kind === 'run'
          ? (runRepo.getRunById(this.db, target.value)?.contrastMatrix ?? null)
          : this.latestCaseContrastMatrix(target.value),
    });
  }

  /**
   * 结论类字段的呈现口径：证据门与预检都落库在 diagnostics（复用既有 runs.diagnostics_json，
   * 不新增表/列），对外只以 run.evidenceGate / run.preflight 一处出现 ——
   * 从 diagnostics 摘掉，避免同一事实在响应里出现两遍。
   */
  private projectRunEnhancements(run: Run): Run {
    const gate = run.diagnostics.evidenceGate;
    const preflight = run.diagnostics.preflight;
    if (gate === undefined && preflight === undefined) return run;
    const diagnostics = { ...run.diagnostics };
    delete diagnostics.evidenceGate;
    delete diagnostics.preflight;
    return {
      ...run,
      diagnostics,
      ...(gate === undefined ? {} : { evidenceGate: gate }),
      ...(preflight === undefined ? {} : { preflight }),
    };
  }

  /** 固化运行快照：用例 + 数据集 enabled 行（套件运行逐 case 取默认数据集） */
  private assertNlGate(target: CreateRunRequest['target'], allowStaleNl: boolean): void {
    if (target.kind === 'case') {
      this.nl.gate(target.caseId, 'run', allowStaleNl);
      return;
    }
    const suite = suiteRepo.getSuiteById(this.db, target.suiteId);
    if (!suite) throw new AppError('NOT_FOUND', `套件不存在或已删除：${target.suiteId}`);
    for (const caseId of suite.caseIds) {
      this.nl.gate(caseId, 'run', allowStaleNl);
    }
  }

  /**
   * v5：运行快照内所有用例的「语义 NL stale」告警（只读诊断，不阻断运行）。
   * 用例自身 NL 的 stale 由 assertNlGate 处理（409 需 allowStaleNl）；语义 stale 只留痕。
   */
  private semanticStaleWarnings(input: CreateRunRequest): string[] {
    const stepsList: (readonly Step[])[] = [];
    if (input.target.kind === 'case') {
      const found = caseRepo.getCaseById(this.db, input.target.caseId);
      if (found !== null) stepsList.push(found.steps);
    } else {
      const suite = suiteRepo.getSuiteById(this.db, input.target.suiteId);
      for (const caseId of suite?.caseIds ?? []) {
        const found = caseRepo.getCaseById(this.db, caseId);
        if (found !== null) stepsList.push(found.steps);
      }
    }
    const messages: string[] = [];
    for (const steps of stepsList) {
      for (const warning of collectSemanticWarnings(this.db, steps)) {
        if (!messages.includes(warning.message)) messages.push(warning.message);
      }
    }
    return messages;
  }

  /**
   * v3（t23）：能否证明「某条历史基线被删除」。
   *
   * 为什么需要这么保守：每次运行都是全新工作区，运行结束时的文件清单只代表「这次生成了什么」，
   * 不代表「历史基线还在不在」。把「没生成」直接当「被删除」会大面积误报，台账反而更不可信。
   *
   * 仅当三个条件同时满足才认为可证：
   * 1) updateSnapshots = 'all'：官方语义是**全量重写**本次运行遇到的每个快照；
   * 2) 未分片（shard 为空）：分片只跑一部分用例，未出现的基线属于「这次没跑到」；
   * 3) 本用例全部通过且确有产出项：失败/中途退出时没写文件不能归因为删除。
   * 其余情形一律不记 removed —— 这是刻意的取舍，不是遗漏。
   */
  private canProveBaselineRemoved(options: RunOptions, result: EngineRunResult): boolean {
    if ((options.updateSnapshots ?? 'none') !== 'all') return false;
    if (options.shard !== undefined && options.shard !== null) return false;
    const items = result.items ?? [];
    if (items.length === 0) return false;
    return items.every((item) => item.outcome === 'expected');
  }

  /**
   * v3（plan §4.7）：serial 用例的零重试/零并行保护。
   *
   * 返回串行用例 id 列表；只要出现与「串行 + 零重试」冲突的显式配置，直接 422
   * （SERIAL_CONFLICT，码由 contracts 收口）—— 不静默降级，避免「以为串行了其实并行」。
   *
   * F1（t9 评审）：**必须同时查用例级 config**。只查 run 级 options 时，
   * case.config.retries 会被 specCompiler 一起发射进 spec（同时发 mode:'serial' 与 retries），
   * 于是「serial ⇒ retries=0」这条保证实际不成立 —— 这就叫保证不成立，不是边界情况。
   */
  private assertSerialRunnable(snapshot: RunSnapshot, rawOptions: CreateRunRequest['options']): string[] {
    const serialCases = this.casesOf(snapshot).filter((item) => resolveCaseSerial({ serial: item.serial, config: null }));
    if (serialCases.length === 0) return [];
    const conflicts: ErrorDetail[] = [];
    // ── run 级：调用方显式请求与 serial 语义冲突
    if (rawOptions?.retries !== undefined && rawOptions.retries > 0) {
      conflicts.push({ path: 'options.retries', message: 'serial 用例要求 retries=0（重试会重复建单）' });
    }
    if (rawOptions?.workers !== undefined && rawOptions.workers > 1) {
      conflicts.push({ path: 'options.workers', message: 'serial 用例要求 workers=1（并行会互踩）' });
    }
    if (rawOptions?.repeatEach !== undefined && rawOptions.repeatEach > 1) {
      conflicts.push({ path: 'options.repeatEach', message: 'serial 用例要求 repeatEach=1（重复执行会重复建单）' });
    }
    // ── 用例级（F1）：config.retries 会被编译进 spec，必须一并拦。
    // contracts 目前只声明 config.retries；workers/repeatEach 用防御性读取 ——
    // 将来契约补上这两个键时，这里的保护会自动生效，不会静默漏掉。
    for (const item of serialCases) {
      const config = (item.config ?? {}) as { retries?: unknown; workers?: unknown; repeatEach?: unknown };
      const prefix = snapshot.kind === 'case' ? 'case.config' : `cases[${item.caseId}].config`;
      if (typeof config.retries === 'number' && config.retries > 0) {
        conflicts.push({
          path: `${prefix}.retries`,
          message: `用例 ${item.caseId} 是 serial：用例级 retries 会与串行语义冲突（重试会重复建单），请置 0 或移除`,
        });
      }
      if (typeof config.workers === 'number' && config.workers > 1) {
        conflicts.push({
          path: `${prefix}.workers`,
          message: `用例 ${item.caseId} 是 serial：用例级 workers 必须为 1（并行会互踩）`,
        });
      }
      if (typeof config.repeatEach === 'number' && config.repeatEach > 1) {
        conflicts.push({
          path: `${prefix}.repeatEach`,
          message: `用例 ${item.caseId} 是 serial：用例级 repeatEach 必须为 1（重复执行会重复建单）`,
        });
      }
    }
    if (conflicts.length > 0) {
      throw serialConflict(
        `serial 用例（${serialCases.map((item) => item.caseId).join('、')}）不允许重试/并行/重复执行，请去掉 ${conflicts.map((item) => item.path).join('、')}`,
        conflicts,
      );
    }
    return serialCases.map((item) => item.caseId);
  }

  /**
   * v3（plan §4.1）：定位预检门禁。
   * - 消费 validate 期落库的诊断（不在建 run 时再起浏览器，避免每次建单都多花 3~8s）；
   * - steps 指纹不符 = 诊断过期 → 不阻断，只留 warning（不拿过期结论拦运行）；
   * - UNREACHED 不算失败（blockingDiagnostics 已排除）。
   */
  private resolveGate(snapshot: RunSnapshot, options: RunOptions): { diagnostics: ValidateDiagnostic[]; warnings: string[] } {
    const resolveCheck = options.validate?.resolveCheck ?? RUN_VALIDATE_DEFAULTS.resolveCheck;
    if (!resolveCheck) {
      return {
        diagnostics: [],
        warnings: ['本次运行关闭了定位预检（options.validate.resolveCheck=false）：多命中/未命中目标不再阻断'],
      };
    }
    const diagnostics: ValidateDiagnostic[] = [];
    const warnings: string[] = [];
    for (const caseSnapshot of this.casesOf(snapshot)) {
      const record = caseRepo.getCaseValidation(this.db, caseSnapshot.caseId);
      if (record === null || record.diagnostics.length === 0) continue;
      const currentHash = sha256Hex(jsonText(caseSnapshot.steps));
      if (record.stepsHash !== currentHash) {
        warnings.push(`用例 ${caseSnapshot.caseId} 的定位预检结论已过期（步骤已变更），本次不阻断；建议重新 validate`);
        continue;
      }
      diagnostics.push(...record.diagnostics);
    }
    const blocking = blockingDiagnostics(diagnostics);
    if (blocking.length > 0) {
      throw new AppError(
        'VALIDATION_FAILED',
        `${summarizeDiagnostics(diagnostics)}；请按 diagnostics 消歧后重新 validate（或显式 options.validate.resolveCheck=false 回退）`,
        blocking.slice(0, 20).map((item) => ({
          path: `steps[${item.stepIndex}]`,
          message: `${item.kind}${item.suggestion === undefined ? '' : '：' + item.suggestion}`,
        })),
      );
    }
    return { diagnostics, warnings };
  }

  private buildSnapshot(input: CreateRunRequest): RunSnapshot {
    if (input.target.kind === 'case') {
      const found = caseRepo.getCaseById(this.db, input.target.caseId);
      if (!found) throw new AppError('NOT_FOUND', `用例不存在或已删除：${input.target.caseId}`);
      return {
        kind: 'case',
        case: {
          caseId: found.id,
          name: found.name,
          mode: found.mode,
          steps: found.steps,
          code: found.code,
          tags: found.tags,
          dataset: this.buildDatasetSnapshot(found.id, found, input.datasetId),
          systemId: found.systemId ?? null,
          ...(found.authMode === undefined ? {} : { authMode: found.authMode }),
          authProfileId: found.authProfileId ?? null,
          // v3：serial 随快照固化（resolveCaseSerial 单点收敛；运行期不回读用例最新配置）
          ...(resolveCaseSerial({ serial: found.serial, config: found.config }) ? { serial: true } : {}),
          // P1（plan §4.9）：结构基线开关随快照固化（关闭时不发射该键，与 P0 快照逐字节一致）
          ...(found.structureBaseline === true ? { structureBaseline: true } : {}),
          // v3/F1：用例级 config 也要进快照（serial 保护需要读 config.retries）
          config: found.config ?? null,
          // v5：语义闭包随快照固化（草稿/缺失在这里就以 422/404 拒绝，不进入队列）
          semantics: collectSemanticClosure(this.db, found.steps),
        },
        suite: null,
      };
    }

    const suite = suiteRepo.getSuiteById(this.db, input.target.suiteId);
    if (!suite) throw new AppError('NOT_FOUND', `套件不存在或已删除：${input.target.suiteId}`);
    if (input.datasetId !== undefined) {
      throw new AppError('VALIDATION_FAILED', '套件运行不支持指定数据集（数据集是用例级绑定，套件内每个用例使用其默认数据集）', [
        { path: 'datasetId', message: '套件运行时必须省略' },
      ]);
    }
    const cases: RunCaseSnapshot[] = [];
    const missing: string[] = [];
    for (const caseId of suite.caseIds) {
      const found = caseRepo.getCaseById(this.db, caseId);
      if (!found) {
        missing.push(caseId);
        continue;
      }
      cases.push({
        caseId: found.id,
        name: found.name,
        mode: found.mode,
        steps: found.steps,
        code: found.code,
        tags: found.tags,
        dataset: this.buildDefaultDatasetSnapshot(found),
        systemId: found.systemId ?? null,
        ...(found.authMode === undefined ? {} : { authMode: found.authMode }),
        authProfileId: found.authProfileId ?? null,
        ...(resolveCaseSerial({ serial: found.serial, config: found.config }) ? { serial: true } : {}),
        ...(found.structureBaseline === true ? { structureBaseline: true } : {}),
        config: found.config ?? null,
        semantics: collectSemanticClosure(this.db, found.steps),
      });
    }
    if (missing.length > 0) {
      throw new AppError(
        'UNKNOWN_CASE',
        `套件内用例已被删除：${missing.join('、')}`,
        missing.map((id) => ({ path: 'suiteId', message: `用例不存在：${id}` })),
      );
    }
    return { kind: 'suite', case: null, suite: { suiteId: suite.id, name: suite.name, cases } };
  }

  private buildDatasetSnapshot(
    caseId: string,
    caseRecord: { steps: RunCaseSnapshot['steps']; mode: RunCaseSnapshot['mode'] },
    datasetId: string | undefined,
  ): RunCaseSnapshot['dataset'] {
    if (datasetId === undefined) return null;

    const dataset = datasetRepo.getDatasetById(this.db, datasetId);
    if (!dataset) throw new AppError('NOT_FOUND', `数据集不存在或已删除：${datasetId}`);
    if (dataset.caseId !== caseId) {
      throw new AppError('VALIDATION_FAILED', '数据集不属于该用例', [{ path: 'datasetId', message: '用例与数据集不匹配' }]);
    }
    const rows = datasetRepo.listEnabledRows(this.db, dataset.id);
    if (rows.length === 0) throw new AppError('EMPTY_DATASET', '数据集没有启用行（全部 disabled），无法执行数据驱动运行');

    if (caseRecord.mode === 'steps') {
      const issues = validateStepColumns(caseRecord.steps, dataset.columns);
      if (issues.length > 0) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          issues[0]?.message ?? '步骤引用了数据集不存在的列',
          issues.map((issue) => ({ path: issue.path, message: issue.message })),
        );
      }
    }

    return {
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns,
      rows: rows.map((row) => ({ rowIndex: row.rowIndex, data: row.data })),
    };
  }

  /** 套件内单 case：有默认数据集且存在 enabled 行 → 数据驱动；否则单次执行 */
  private buildDefaultDatasetSnapshot(caseRecord: {
    id: string;
    steps: RunCaseSnapshot['steps'];
    mode: RunCaseSnapshot['mode'];
  }): RunCaseSnapshot['dataset'] {
    const dataset = datasetRepo.getFirstDatasetForCase(this.db, caseRecord.id);
    if (!dataset) return null;
    const rows = datasetRepo.listEnabledRows(this.db, dataset.id);
    if (rows.length === 0) return null;
    if (caseRecord.mode === 'steps') {
      const issues = validateStepColumns(caseRecord.steps, dataset.columns);
      if (issues.length > 0) {
        throw new AppError(
          'UNKNOWN_COLUMN',
          `用例 ${caseRecord.id} 的步骤引用了其数据集不存在的列`,
          issues.map((issue) => ({ path: issue.path, message: issue.message })),
        );
      }
    }
    return {
      id: dataset.id,
      name: dataset.name,
      columns: dataset.columns,
      rows: rows.map((row) => ({ rowIndex: row.rowIndex, data: row.data })),
    };
  }

  /**
   * v4：建 run 前的登录态预检（失败 → 4xx，不落库）。
   * 套件运行逐成员检查；任一成员不可用就拒绝整次运行（避免半绿）。
   */
  async precheckAuth(input: CreateRunRequest): Promise<string[]> {
    const cases: CaseAuthInput[] = [];
    if (input.target.kind === 'case') {
      const found = caseRepo.getCaseById(this.db, input.target.caseId);
      if (!found) return []; // 不存在交给 create() 的既有 404
      cases.push(authInputOf(found));
    } else {
      const suite = suiteRepo.getSuiteById(this.db, input.target.suiteId);
      if (!suite) return [];
      for (const caseId of suite.caseIds) {
        const found = caseRepo.getCaseById(this.db, caseId);
        if (found) cases.push(authInputOf(found));
      }
    }
    // v4 R1：运行级 override 必须先校验（存在/未过期/可解析），命中即跳过系统档案预检
    return this.auth.precheck(cases, resolveAuthProfileId(input.options ?? {}));
  }

  // ── 查询 ────────────────────────────────────────────────────────────────

  list(query: RunListQuery): Page<Run> {
    const page = runRepo.listRuns(this.db, query);
    return { ...page, items: page.items.map((run) => this.projectRunEnhancements(run)) };
  }

  requireRun(runId: string): Run {
    const found = runRepo.getRunById(this.db, runId);
    if (!found) throw new AppError('NOT_FOUND', `运行不存在：${runId}`);
    return this.projectRunEnhancements(found);
  }

  // ── 自动升级控制器（P1-4 / plan §5 C1；t30） ────────────────────────────

  /**
   * 触发一轮自动升级（POST /api/v1/runs/{runId}/escalate）。
   *
   * 流程：取失败 run 的归因与矩阵可用性 → 判定下一通道 →（可用时）登记升级记录 + 按新通道重跑。
   * - frozen（阶梯末端/超预算）→ 抛 409 CHANNEL_EXHAUSTED，details 带通道诊断报告；
   * - stopped（产品维度/归因未知）→ 正常返回 decision，说明缺什么证据，绝不自己下产品结论；
   * - 预算只用「该用例最近一次失败 run」的 options.escalation（t22），请求侧传什么都放宽不了。
   */
  async escalateRound(runId: string, actor: string): Promise<EscalationRoundResult> {
    const run = this.requireRun(runId);
    if (!['passed', 'failed', 'cancelled', 'error'].includes(run.status)) {
      throw new AppError('RUN_NOT_TERMINAL', `运行尚未结束（当前状态：${run.status}），无法触发自动升级`);
    }
    if (run.caseId === null) {
      throw new AppError('VALIDATION_FAILED', '套件运行需要按成员用例单独触发自动升级');
    }
    const caseId = run.caseId;
    const result = await runEscalationRound(
      {
        recordEscalation: (id, channel) => {
          const decision = requestEscalation(this.db, id, { channel }, actor);
          return { channel: decision.channel, round: decision.round };
        },
        rerun: (targetCaseId) => this.create({ target: { kind: 'case', caseId: targetCaseId } }, null, actor, []).run.id,
        stateOf: (targetCaseId) => {
          const state = escalationStateForCase(this.db, targetCaseId);
          return {
            channel: state.channel,
            attemptsAtChannel: state.attemptsAtChannel,
            trail: state.trail,
            budget: resolveEscalationOptions(escalationBudgetForCase(this.db, targetCaseId)),
            // t20 的 report 用 total/failed；控制器口径是 attempts/failed（同一事实，改个名字）
            report: state.report.map((entry) => ({ channel: entry.channel, attempts: entry.total, failed: entry.failed })),
          };
        },
        // t42（F2）：一次调用跑完 R0→R3 —— 每轮重跑后等新 run 到终态，再据新证据继续判
        waitForTerminal: async (id) => {
          const deadline = Date.now() + ESCALATION_WAIT_TIMEOUT_MS;
          for (;;) {
            const current = runRepo.getRunById(this.db, id);
            if (current === null) return 'failed';
            if (current.status === 'passed') return 'passed';
            if (current.status === 'failed' || current.status === 'cancelled' || current.status === 'error') return 'failed';
            if (Date.now() >= deadline) return 'stopped';
            await new Promise((resolve) => setTimeout(resolve, ESCALATION_WAIT_INTERVAL_MS));
          }
        },
        matrixAvailableOf: (id) => runRepo.getRunById(this.db, id)?.contrastMatrix !== undefined,
        // t36：矩阵缺失时 C1 自己取证 —— 触发一次 probe（同一 run 幂等：probe() 已有矩阵直接回放）。
        // 执行器不可用（PW_CONTRAST_PROBE=off / 浏览器起不来 → 501）时返回 false，判定口径与 t30 一致。
        probeMatrixOf: async (id) => {
          try {
            await this.probe(id);
          } catch {
            return false;
          }
          return runRepo.getRunById(this.db, id)?.contrastMatrix !== undefined;
        },
        attributionOf: (id) => runRepo.getRunById(this.db, id)?.attribution ?? null,
      },
      { runId, caseId },
    );

    if (result.status === 'frozen') {
      const decision = result.decision;
      const details = [
        ...decision.report.map((entry) => ({
          path: `channel:${entry.channel}`,
          message: `第 ${escalationRoundOf(entry.channel)} 轮 ${entry.channel}：${entry.attempts} 次尝试 / ${entry.failed} 次失败`,
        })),
        {
          path: 'budget',
          message: `预算：maxRounds=${decision.budget.maxRounds} / maxAttemptsPerRound=${decision.budget.maxAttemptsPerRound}（取自该用例最近一次失败 run，不可由请求放宽）`,
        },
        ...(decision.nextAction === null ? [] : [{ path: 'nextAction', message: decision.nextAction }]),
        ...decision.missingEvidence.map((item) => ({ path: 'missingEvidence', message: item })),
      ];
      throw new AppError('CHANNEL_EXHAUSTED', `${CHANNEL_EXHAUSTED_MESSAGE}（用例 ${caseId}）`, details);
    }
    return result;
  }

  // ── 通道矩阵探针（P1-2 / plan §5 N2、§6.5） ─────────────────────────────

  /**
   * 触发通道矩阵（POST /api/v1/runs/{runId}/probe）。
   *
   * 幂等：已经有矩阵就直接回放（不重跑、不覆盖）——矩阵是常驻证据，重复触发不该改历史结论
   *（所以「矩阵不完整想补跑」必须**另建 run**，同一 run 的 probe 永远回放旧矩阵）。
   * 执行器未接入（生产默认）→ 501 NOT_IMPLEMENTED，绝不用假数据凑一张矩阵。
   * t58 / 第四轮评审：请求本身不完整（空 cells / 缺定位通道 / repeat<3）→ 422 VALIDATION_FAILED，
   * 且**不落库**（不写 matrix、不写 control_profile）—— 判据与证据门同一套（probeRequestIssues）。
   */
  async probe(
    runId: string,
    input: { repeat?: number; cells?: readonly ContrastCellSpec[] } = {},
  ): Promise<{ runId: string; status: 'done'; matrix: ContrastMatrix }> {
    const run = this.requireRun(runId);
    // 先判请求：不完整的请求不该先跑一遍再让证据门拒（也避免落一张注定无效的矩阵）
    const issues = probeRequestIssues({
      ...(input.repeat === undefined ? {} : { repeat: input.repeat }),
      ...(input.cells === undefined ? {} : { cells: input.cells }),
    });
    if (issues.length > 0) {
      throw new AppError(
        'VALIDATION_FAILED',
        `通道矩阵请求不完整：${issues.join('；')}`,
        issues.map((message) => ({ path: 'probe', message })),
      );
    }
    if (run.contrastMatrix !== undefined) {
      return { runId, status: 'done', matrix: run.contrastMatrix };
    }
    if (this.contrastProbe === undefined) {
      throw new AppError(
        'NOT_IMPLEMENTED',
        '通道探针执行器未接入：当前环境无法驱动浏览器，暂不能产出通道矩阵（单测可注入假执行器验证链路）',
      );
    }
    if (run.caseId === null) {
      throw new AppError('VALIDATION_FAILED', '通道矩阵目前只支持用例运行（套件运行请按成员用例单独触发）');
    }
    const caseId = run.caseId;
    // t36：生产缺省是「工厂」——每次矩阵按该 run 的快照造一个绑定目标的执行器。
    // 计划取不到（无 goto / 无 target / URL 含变量）→ 明确 422 拒绝，不猜目标去跑假矩阵。
    let execute: ContrastProbeExecutor = this.contrastProbe as ContrastProbeExecutor;
    if (isContrastProbeFactory(this.contrastProbe)) {
      const probeSnapshot = runRepo.getStoredRun(this.db, run.id)?.snapshot.case ?? null;
      const plan = buildContrastProbePlan(probeSnapshot);
      if (plan === null) {
        throw new AppError(
          'VALIDATION_FAILED',
          '通道探针无法确定驱动目标：用例需要可静态求值的 goto URL 与带 target 的交互步骤（含 {{列}} 变量或套件运行暂不支持）',
        );
      }
      execute = this.contrastProbe(plan);
    }
    // 可用性守卫（t36）：真执行器在矩阵开跑前预热浏览器；起不来 → 501，且不写任何矩阵列。
    if (isGuardedContrastProbe(execute)) {
      try {
        await execute.ensureAvailable();
      } catch (error) {
        if (error instanceof ContrastProbeUnavailableError) {
          throw new AppError('NOT_IMPLEMENTED', '通道探针不可用：' + error.message);
        }
        throw error;
      }
    }
    let matrix: Awaited<ReturnType<typeof runChannelProbe>>;
    try {
      matrix = await runChannelProbe({
        runId: run.id,
        caseId,
        ...(input.repeat === undefined ? {} : { repeat: input.repeat }),
        ...(input.cells === undefined ? {} : { cells: input.cells }),
        execute,
        now: isoNow,
      });
    } catch (error) {
      if (error instanceof ContrastProbeUnavailableError) {
        // 探针不可用（浏览器起不来/目标页打不开）：回 501，且**不落任何半成品矩阵**
        //（下面这行 setRunContrastMatrix 走不到，矩阵列保持 NULL）
        throw new AppError('NOT_IMPLEMENTED', '通道探针不可用：' + error.message);
      }
      throw error;
    }
    // 运行中浏览器崩了：runChannelProbe 会把每格计成失败，那种矩阵是假结论 → 丢弃并回 501。
    if (isGuardedContrastProbe(execute)) {
      const unavailable = execute.unavailableReason();
      if (unavailable !== null) {
        throw new AppError('NOT_IMPLEMENTED', '通道探针不可用：' + unavailable);
      }
    }
    runRepo.setRunContrastMatrix(this.db, run.id, matrix);
    // P0-2（t40 / 评审 t35 第 1 项）：矩阵一到手就**重算并落库**失败项的归因。
    // 为什么不是 finalize 时算：矩阵是 run 结束后才由 probe 产出的，finalize 那一刻证据还不存在，
    // 于是真实 run 的 attribution 永远是 unknown（这正是上一轮被点名的缺口）。
    // 现在 probe 拿到矩阵后，用同一份 cells 重算 run_items.attribution，并把 run 级归因一起刷新。
    this.recomputeAttributionFromMatrix(run.id, matrix);

    // P2（plan §10；t32）：矩阵沉淀进「控件能力档案」——下次同一控件可直接复用「哪个通道能通」。
    // 归档键 = systemId + 用例首个 target 的指纹；没有 systemId/target 就跳过（不编键）。
    const stored = runRepo.getStoredRun(this.db, run.id);
    const caseSnapshot = stored?.snapshot.case ?? null;
    const systemId = caseSnapshot?.systemId ?? null;
    if (systemId !== null) {
      this.facts.recordControlProfileFromMatrix({
        systemId,
        steps: caseSnapshot?.steps ?? [],
        matrix,
      });
    }
    const after = runRepo.getRunById(this.db, run.id);
    if (after) this.bus.publish(run.id, 'run.updated', this.projectRunEnhancements(after));
    return { runId, status: 'done', matrix };
  }

  /**
   * 用通道矩阵重算失败项归因并落库（t40 补口）。
   *
   * 口径：
   * - 证据来源 = 本 run 的 contrastMatrix（t48 / H1 起探针的业务请求数 / DOM 变化随矩阵落库，
   *   经 attributionSourcesForRun 回灌成 network / state；采不到的那一半仍是 null，绝不臆造）；
   * - 只改 run_items.attribution_json 与 run.attribution，终态其它列不动；
   * - 通过项不落归因（withRunItemAttribution 同口径）。
   */
  private recomputeAttributionFromMatrix(runId: string, matrix: ContrastMatrix): void {
    const stored = runRepo.getStoredRun(this.db, runId);
    if (stored === null) return;
    const items = runRepo.listRunItems(this.db, runId, { limit: 1000, order: 'asc' }).items;
    if (items.length === 0) return;
    // t48（H1）：矩阵不只是通道对照，还带回探针采到的副作用观测（network / state）
    const sources = attributionSourcesForRun({ contrastMatrix: matrix });
    const attributed = withRunItemAttribution(items, sources);
    runRepo.insertRunItems(this.db, runId, attributed);
    const runAttribution = aggregateRunAttribution(attributed);
    if (runAttribution === undefined) return;
    runRepo.finishRun(this.db, runId, {
      status: stored.run.status as Run['status'],
      finishedAt: stored.run.finishedAt ?? isoNow(),
      exitCode: stored.run.exitCode,
      stats: stored.run.stats,
      error: stored.run.error,
      environment: stored.run.environment,
      diagnostics: stored.run.diagnostics,
      ...(stored.run.shards === undefined ? {} : { shards: stored.run.shards }),
      ...(stored.run.mergedPartial === undefined ? {} : { mergedPartial: stored.run.mergedPartial }),
      attribution: runAttribution,
    });
  }

  /**
   * 读控件能力档案（GET /api/v1/runs/{runId}/control-profile；t32）。
   * 空态也返回 200：区分「运行不存在」（404）与「这个控件还没有档案」（available=false + 原因）。
   */
  controlProfileOf(runId: string, fingerprintOverride?: string): {
    runId: string;
    systemId: string | null;
    fingerprint: string | null;
    locatorText: string | null;
    available: boolean;
    profile: import('../repositories/facts.ts').ControlProfileRecord | null;
    reason: string | null;
  } {
    const run = this.requireRun(runId);
    const stored = runRepo.getStoredRun(this.db, run.id);
    const caseSnapshot = stored?.snapshot.case ?? null;
    const systemId = caseSnapshot?.systemId ?? null;
    const key = fingerprintOverride === undefined ? controlFingerprintOf(caseSnapshot?.steps ?? []) : null;
    const fingerprint = fingerprintOverride ?? key?.fingerprint ?? null;
    if (systemId === null) {
      return { runId, systemId, fingerprint, locatorText: null, available: false, profile: null, reason: '该用例未绑定被测系统（systemId 为空），无法归档控件能力' };
    }
    if (fingerprint === null) {
      return { runId, systemId, fingerprint: null, locatorText: null, available: false, profile: null, reason: '用例首个步骤没有定位目标，无法生成控件指纹' };
    }
    const profile = this.facts.getControlProfile(systemId, fingerprint);
    if (profile === null) {
      return {
        runId,
        systemId,
        fingerprint,
        locatorText: key?.locatorText ?? null,
        available: false,
        profile: null,
        reason: '该控件还没有能力档案：先 POST /api/v1/runs/{runId}/probe 跑一次通道矩阵，矩阵会自动沉淀',
      };
    }
    return { runId, systemId, fingerprint, locatorText: profile.locatorText, available: true, profile, reason: null };
  }

  /**
   * 读取通道矩阵（GET /api/v1/runs/{runId}/contrast-matrix）。
   * 没有矩阵时给**明确空态**（available=false + 中文原因），而不是 404 —— 消费方要能区分
   * 「运行不存在」（404）与「运行存在但还没跑过探针」。
   */
  contrastMatrixOf(runId: string): {
    runId: string;
    available: boolean;
    matrix: ContrastMatrix | null;
    reason: string | null;
  } {
    const run = this.requireRun(runId);
    if (run.contrastMatrix === undefined) {
      return {
        runId,
        available: false,
        matrix: null,
        reason: '该运行还没有通道矩阵：先 POST /api/v1/runs/{runId}/probe 触发探针（矩阵会常驻，不会被保留策略清理）',
      };
    }
    return { runId, available: true, matrix: run.contrastMatrix, reason: null };
  }

  items(runId: string, query: RunItemListQuery): Page<RunItem> {
    this.requireRun(runId);
    return runRepo.listRunItems(this.db, runId, query);
  }

  item(runId: string, itemKey: string): RunItem {
    this.requireRun(runId);
    const found = runRepo.getRunItemByKey(this.db, runId, itemKey);
    if (!found) throw new AppError('NOT_FOUND', `运行项不存在：${itemKey}`);
    return found;
  }

  /** v3（plan §4.4）：基线变更台账（GET /api/v1/runs/{runId}/baseline-changes） */
  baselineChanges(runId: string): { runId: string; items: BaselineChangeRecord[] } {
    this.requireRun(runId);
    return { runId, items: listBaselineChanges(this.db, runId) };
  }

  artifacts(runId: string, query: ArtifactListQuery): Page<Artifact> {
    this.requireRun(runId);
    return runRepo.listArtifacts(this.db, runId, query);
  }

  /** 产物内容定位：DB 登记 + 工作区前缀双重校验（api-contract §5.5） */
  artifactFile(runId: string, artifactId: string): { artifact: Artifact; absolutePath: string } {
    const found = runRepo.getStoredArtifact(this.db, runId, artifactId);
    if (!found) throw new AppError('NOT_FOUND', `产物不存在：${artifactId}`);
    const stored = runRepo.getStoredRun(this.db, runId);
    if (!stored) throw new AppError('NOT_FOUND', `运行不存在：${runId}`);
    const absolute = assertWithinRoot(
      stored.workspaceDir,
      isAbsolute(found.relPath) ? found.relPath : join(stored.workspaceDir, found.relPath),
      '产物路径越出运行工作区，已拒绝',
    );
    return { artifact: found.artifact, absolutePath: absolute };
  }

  // ── 取消 ────────────────────────────────────────────────────────────────

  async cancel(runId: string, actor: string): Promise<{ run: Run; replayed: boolean }> {
    const current = this.requireRun(runId);
    if (isTerminalRunStatus(current.status)) return { run: current, replayed: true };

    writeAudit(this.db, { actor, action: 'run.cancel', target: runId });

    if (current.status === 'queued') {
      this.finalizeTerminal(runId, {
        status: 'cancelled',
        error: null,
        stats: { ...EMPTY_RUN_STATS },
        exitCode: null,
        warnings: ['运行在排队阶段被取消（未开始执行）'],
      });
      return { run: this.requireRun(runId), replayed: false };
    }

    runRepo.setCancelRequested(this.db, runId, isoNow());
    this.bus.publish(runId, 'run.updated', this.requireRun(runId));

    const state = this.active.get(runId);
    if (!state) {
      this.finalizeTerminal(runId, {
        status: 'cancelled',
        error: null,
        stats: current.stats,
        exitCode: current.exitCode,
        warnings: ['取消时未找到运行内存态，已按已产出结果收尾'],
      });
      return { run: this.requireRun(runId), replayed: false };
    }

    state.cancelRequested = true;
    state.controller.abort();
    if (this.engine.engine) {
      try {
        await this.engine.engine.cancel(runId);
      } catch (error) {
        this.log(`[runs] 引擎取消回调失败（已继续强停）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.scheduleForcedFinalize(runId, 'cancel');
    return { run: this.requireRun(runId), replayed: false };
  }

  // ── 队列与执行 ──────────────────────────────────────────────────────────

  private pump(): void {
    if (this.pumping) return;
    this.pumping = true;
    try {
      let guard = 0;
      while (this.active.size < this.config.maxConcurrentRuns && guard < 64) {
        guard += 1;
        const next = runRepo.listQueuedRuns(this.db)[0];
        if (!next) break;
        this.startRun(next.id);
      }
      this.refreshQueuePositions();
    } finally {
      this.pumping = false;
    }
  }

  private refreshQueuePositions(): void {
    runRepo.listQueuedRuns(this.db).forEach((queued, index) => {
      runRepo.setQueuePosition(this.db, queued.id, index + 1);
    });
  }

  private startRun(runId: string): void {
    const stored = runRepo.getStoredRun(this.db, runId);
    if (!stored) return;
    if (stored.run.status !== 'queued') return;

    const controller = new AbortController();
    const state: ActiveState = { controller, timedOut: false, cancelRequested: false, finalized: false, graceTimer: null };
    this.active.set(runId, state);
    runRepo.markRunRunning(this.db, runId, isoNow());
    this.bus.publish(runId, 'run.updated', this.requireRun(runId));
    this.log(`[runs] 开始运行 ${runId}（kind=${stored.run.kind}）`);

    const timeoutTimer = setTimeout(() => {
      if (state.finalized) return;
      state.timedOut = true;
      this.log(`[runs] 运行 ${runId} 超时（>${this.config.runTimeoutMs}ms），开始中止`);
      state.controller.abort();
      if (this.engine.engine) {
        void Promise.resolve(this.engine.engine.cancel(runId)).catch(() => undefined);
      }
      this.scheduleForcedFinalize(runId, 'timeout');
    }, this.config.runTimeoutMs);
    timeoutTimer.unref();

    void this.execute(runId, stored, state).finally(() => clearTimeout(timeoutTimer));
  }

  private scheduleForcedFinalize(runId: string, reason: 'cancel' | 'timeout'): void {
    const state = this.active.get(runId);
    if (!state || state.finalized) return;
    if (state.graceTimer) clearTimeout(state.graceTimer);
    state.graceTimer = setTimeout(() => {
      if (state.finalized) return;
      const current = runRepo.getRunById(this.db, runId);
      if (!current || isTerminalRunStatus(current.status)) return;
      this.finalizeTerminal(runId, {
        status: reason === 'timeout' ? 'error' : 'cancelled',
        error:
          reason === 'timeout'
            ? {
                code: 'RUN_TIMEOUT',
                message: `运行超过 ${this.config.runTimeoutMs}ms 未结束，已被强制中止（引擎未在 3s 内响应取消）`,
              }
            : null,
        stats: current.stats,
        exitCode: current.exitCode,
        warnings: [reason === 'timeout' ? '运行超时强停' : '取消强停（引擎未在 3s 内响应）'],
      });
    }, CANCEL_GRACE_MS);
    state.graceTimer.unref();
  }

  private async execute(runId: string, stored: runRepo.StoredRun, state: ActiveState): Promise<void> {
    let outcome: ExecuteOutcome;
    try {
      outcome = await this.executeSnapshot(stored, state);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcome = {
        items: [],
        artifacts: [],
        stats: { ...EMPTY_RUN_STATS },
        exitCode: null,
        environment: null,
        reportPath: null,
        specPath: null,
        command: [],
        warnings: [],
        cancelled: false,
        error: { code: 'ENGINE_ERROR', message: `执行引擎异常：${message}` },
        baselineChanges: [],
        mergedPartial: false,
        sessionStorageInjected: null,
      };
    }
    // P1（plan §4.6）：分片批的「最后一片」在收口前把各分片 blob 合并成统一 HTML（产物随终态一起入库）。
    // 放在 finalizeRun 之前：合并产出的 artifacts / mergedPartial 能随同一次事务落库，不需要事后再改一次行。
    // 合并异常绝不阻断收口（t23/F3）：一旦它抛出而没兜住，finalizeRun 会被跳过，run 会卡在 running ——
    // 这比「合并没做成」严重得多，所以这里必须兜底并如实降级成 partial。
    try {
      await this.mergeShardBatchIfLast(stored, outcome);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcome.mergedPartial = true;
      outcome.warnings.push('分片合并发生异常，已降级为 partial（不阻断收口）：' + message);
    }
    this.finalizeRun(runId, stored, state, outcome);
  }

  private async executeSnapshot(stored: runRepo.StoredRun, state: ActiveState): Promise<ExecuteOutcome> {
    const engine: ExecutionEngine | null = this.engine.engine;
    const base: ExecuteOutcome = {
      items: [],
      artifacts: [],
      stats: { ...EMPTY_RUN_STATS },
      exitCode: null,
      environment: null,
      reportPath: null,
      specPath: null,
      command: [],
      warnings: [],
      cancelled: false,
      error: null,
      baselineChanges: [],
      mergedPartial: false,
      sessionStorageInjected: null,
    };
    if (engine === null) {
      return {
        ...base,
        error: {
          code: 'ENGINE_ERROR',
          message: this.engine.reason ?? '执行引擎不可用（官方执行适配由 packages/automation 提供）',
        },
      };
    }

    const allCases = this.casesOf(stored.snapshot);
    // P1（plan §4.6 / F2）：分片在 **api 层**按成员切分，逐调用不再带官方 shard。
    const shard = stored.run.options.shard;
    const cases = this.splitMembersForShard(allCases, shard);
    if (cases.length === 0) {
      // 分片批里「这个分片没有成员」是合法结果（成员数 < 分片数），不是错误：
      // 不调引擎、不产 items，按 0 项通过收口（exitCode=0），并把原因写进诊断。
      if (allCases.length > 0 && shard !== undefined && shard !== null && shard.total > 1) {
        return {
          ...base,
          exitCode: 0,
          warnings: [
            `本分片（${shard.current}/${shard.total}）没有成员：用例数 ${allCases.length} < 分片数 ${shard.total}，未调用引擎`,
          ],
        };
      }
      return { ...base, error: { code: 'ENGINE_ERROR', message: '运行快照为空（用例或套件成员已全部缺失）' } };
    }

    const engineOptions = this.buildEngineOptions(stored.run.options);
    let exitCode: number | null = null;
    let allExitZero = true;
    // v4：setup 策略按系统缓存（逐系统串行，一次 run 内不重复登录）；失效重试与归因标记
    // v5：缓存 setup 产物 { statePath, sessionStorage }，避免重复读 sidecar
    const setupCache = new Map<
      string,
      { statePath: string; sessionStorage: SessionSeedMeta; seedPath: string | null; notice: string | null }
    >();
    let authRetried = false;
    /** v4 R2 残留：逐成员最终退出码（重试成功只改本成员，不重置全局标志） */
    const memberExitCodes: number[] = [];
    /** v3（plan §4.4）：基线变更清单（逐用例逐文件去重，终态统一入库） */
    const seenBaselinePaths = new Set<string>();
    const updateSnapshotsMode = stored.run.options.updateSnapshots ?? 'none';
    let authExpiredAtRuntime = false;
    // F-SUITE-1：任一成员用例「引擎级失败」必须反映到 run 终态，且未执行的成员要在 items 中可见。
    const caseErrors: { caseId: string; code: string; message: string; detail?: unknown }[] = [];

    for (let seq = 0; seq < cases.length; seq += 1) {
      let caseSnapshot = cases[seq];
      if (!caseSnapshot) continue;
      if (state.controller.signal.aborted) return { ...base, cancelled: true };

      // P1（plan §4.9）：structureBaseline=true 时用 Fact Base 的 ariaSnapshot 追加一条结构断言
      // （走既有 expectAriaSnapshot 动作 → 官方 toMatchAriaSnapshot，不新增动作、不改编译器）。
      const baseline = this.applyStructureBaseline(caseSnapshot);
      caseSnapshot = baseline.snapshot;
      if (baseline.note !== null) base.warnings.push(baseline.note);

      const caseWorkspace = ensureDir(join(stored.workspaceDir, `case-${seq}`));
      assertWithinRoot(stored.workspaceDir, caseWorkspace, '用例工作区越界');

      // v4：逐用例解析登录态（authMode=none > 用例档案 > 系统设置）；setup 策略逐系统串行预登录
      let caseEngineOptions = engineOptions;
      let injectedProfileId: string | null = null;
      try {
        const plan = this.auth.planForCase({
          caseId: caseSnapshot.caseId,
          steps: caseSnapshot.steps,
          ...(caseSnapshot.systemId === undefined ? {} : { systemId: caseSnapshot.systemId }),
          ...(caseSnapshot.authMode === undefined ? {} : { authMode: caseSnapshot.authMode }),
          ...(caseSnapshot.authProfileId === undefined ? {} : { authProfileId: caseSnapshot.authProfileId }),
        }, resolveAuthProfileId(stored.run.options));
        if (plan.mode === 'state') {
          // v4 H2：只有「系统设置解析出的档案」且临近/已过期才刷新；用例/运行级 override 不触发系统刷新；
          // 同一 run 内按 systemId 去重（避免 N 个用例抓 N 次）。
          const fromSystemSettings =
            (caseSnapshot.authProfileId === undefined || caseSnapshot.authProfileId === null) &&
            resolveAuthProfileId(stored.run.options) === null;
          if (plan.systemId !== null) {
            const cacheKey = stored.run.id + ':' + plan.systemId;
            let refreshWarning = this.autoRefreshCache.get(cacheKey);
            if (refreshWarning === undefined) {
              refreshWarning = await this.auth.autoRefreshFor(plan.systemId, {
                fromSystemSettings,
                expiresAt: plan.snapshot.expiresAt,
              });
              this.autoRefreshCache.set(cacheKey, refreshWarning);
            }
            if (refreshWarning !== null) base.warnings.push(refreshWarning);
          }
          injectedProfileId = plan.profileId;
          // v5：sidecar 闸门（文件校验 + 域名交集 + 系统开关 + 全局开关）；不注入时留下带码前缀的告警
          const injectForState =
            this.config.authSessionStorageEnabled !== false &&
            (plan.systemId === null || this.auth.settingsOf(plan.systemId).injectSessionStorage !== 'off');
          const gate = await this.auth.sessionSeedGateOf({
            sessionSeedPath: plan.sessionSeedPath,
            domains: plan.systemId === null ? null : requireSystem(this.db, plan.systemId).domains,
            inject: injectForState,
          });
          if (gate.notice !== null && !base.warnings.includes(gate.notice)) base.warnings.push(gate.notice);
          caseEngineOptions = {
            ...engineOptions,
            auth: {
              mode: 'state',
              statePath: plan.statePath,
              ...(gate.path === null ? {} : { sessionStoragePath: gate.path }),
            },
          };
          base.sessionStorageInjected = base.sessionStorageInjected === true || gate.path !== null;
        } else if (plan.mode === 'setup') {
          let cached = setupCache.get(plan.systemId);
          if (cached === undefined) {
            const ran = await this.auth.runSetup(plan, stored.workspaceDir, state.controller.signal);
            base.warnings.push(...ran.warnings);
            const injectForSetup =
              this.config.authSessionStorageEnabled !== false &&
              this.auth.settingsOf(plan.systemId).injectSessionStorage !== 'off';
            const setupGate = await this.auth.sessionSeedGateOf({
              sessionSeedPath: plan.sessionSeedPath,
              domains: requireSystem(this.db, plan.systemId).domains,
              inject: injectForSetup,
            });
            cached = { statePath: ran.statePath, sessionStorage: ran.sessionStorage, seedPath: setupGate.path, notice: setupGate.notice };
            setupCache.set(plan.systemId, cached);
          }
          if (cached.notice !== null && !base.warnings.includes(cached.notice)) base.warnings.push(cached.notice);
          caseEngineOptions = {
            ...engineOptions,
            auth: {
              mode: 'state',
              statePath: cached.statePath,
              ...(cached.seedPath === null ? {} : { sessionStoragePath: cached.seedPath }),
            },
          };
          base.sessionStorageInjected = base.sessionStorageInjected === true || cached.seedPath !== null;
        }
      } catch (error) {
        const mapped = adapterErrorOf(error);
        caseErrors.push({ caseId: caseSnapshot.caseId, code: mapped.code, message: mapped.message });
        base.warnings.push('用例 ' + caseSnapshot.caseId + ' 登录态不可用（' + mapped.code + '）：' + mapped.message);
        const blockedItems = this.syntheticMissingItems(
          caseSnapshot,
          mapped.code,
          '登录态不可用：' + mapped.message,
          new Set<string>(),
        );
        base.items = [...base.items, ...blockedItems];
        // v4：被登录态阻断的用例必须计入 unexpected（不得全 0，也不得算 skipped）
        base.stats = { ...base.stats, unexpected: base.stats.unexpected + blockedItems.length };
        continue;
      }
      if (injectedProfileId !== null) this.acquireAuthProfile(injectedProfileId);

      // P1（plan §4.6 / F2）：api 层分片后，逐调用**不传** official shard，也不再传 mergeBlobDirs ——
      // 各分片成员互不重叠，同一个 case-<seq> 目录在不同分片里是不同成员，跨分片按目录合并会串成员。
      // 合并与 blob 归组留给批模式（BATCH_SHARD_MODE）与 api 侧 run.shards 记账。
      let result: EngineRunResult;
      try {
        const request = this.buildEngineRequest(stored.run.id, caseWorkspace, caseSnapshot, caseEngineOptions);
        result = await engine.run(request, {
          onPhase: (phase) => this.bus.publish(stored.run.id, 'run.log', { message: `phase=${phase} case=${caseSnapshot.caseId}` }),
          signal: state.controller.signal,
          logger: (message) => this.bus.publish(stored.run.id, 'run.log', { message }),
        });
      } catch (error) {
        if (injectedProfileId !== null) this.releaseAuthProfile(injectedProfileId);
        if (state.controller.signal.aborted) return { ...base, cancelled: true };
        const mapped = adapterErrorOf(error);
        caseErrors.push({ caseId: caseSnapshot.caseId, code: mapped.code, message: mapped.message });
        base.warnings.push(`用例 ${caseSnapshot.caseId} 执行失败（${mapped.code}）：${mapped.message}`);
        base.items = [
          ...base.items,
          ...this.syntheticMissingItems(caseSnapshot, mapped.code, `官方执行失败：${mapped.message}`, new Set<string>()),
        ];
        continue;
      }

      if (injectedProfileId !== null) this.releaseAuthProfile(injectedProfileId);
      // v4 R2：记录首轮结果边界——environmentRetry 成功时要整段回滚并改写为第 2 轮结果
      const itemsBeforeRetry = base.items.length;
      const artifactsBeforeRetry = base.artifacts.length;
      const statsBeforeRetry = { ...base.stats };
      let retryApplied = false;
      base.items = [...base.items, ...this.caseRunItems(result, caseSnapshot.caseId)];
      base.stats = mergeStats(base.stats, result.stats);
      if (exitCode === null) exitCode = result.exitCode;
      if (result.exitCode !== 0) allExitZero = false;

      const collected = this.collectArtifacts(stored.workspaceDir, caseWorkspace, `case-${seq}`, result.artifacts);
      base.artifacts = [...base.artifacts, ...collected.artifacts];
      base.warnings = [...base.warnings, ...collected.warnings];
      // P1（plan §4.6）：引擎报的 partial 只做「向上传递」，跨 run 的最终判定在 finalizeRun 里合并
      if (result.mergedPartial === true) base.mergedPartial = true;

      // 引擎自带诊断（官方命令回显 / 编译产物路径 / 报告路径）：优先采用，不自行编造。
      // 注意：失败成员的 command 通常为 []，不得覆盖此前成功成员已回显的命令。
      const engineDiagnostics = result.diagnostics;
      if (engineDiagnostics) {
        if (arrayOfStrings(engineDiagnostics.command) && engineDiagnostics.command.length > 0 && base.command.length === 0) {
          base.command = [...engineDiagnostics.command];
        }
        if (typeof engineDiagnostics.specPath === 'string' && engineDiagnostics.specPath !== '') {
          base.specPath = base.specPath ?? engineDiagnostics.specPath;
        }
        if (Array.isArray(engineDiagnostics.warnings)) {
          base.warnings = [...base.warnings, ...engineDiagnostics.warnings.filter((item): item is string => typeof item === 'string')];
        }
      }

      if (typeof result.reportPath === 'string' && result.reportPath !== '') {
        const reportAbs = isAbsolute(result.reportPath)
          ? assertIfWithin(stored.workspaceDir, result.reportPath)
          : assertIfWithin(stored.workspaceDir, join(stored.workspaceDir, `case-${seq}`, result.reportPath));
        if (reportAbs) {
          base.reportPath = base.reportPath ?? reportAbs;
          const reportArtifact = fileArtifact('json-report', reportAbs, stored.workspaceDir, null);
          if (reportArtifact && !base.artifacts.some((item) => item.relPath === reportArtifact.relPath)) {
            base.artifacts.push(reportArtifact);
          }
        } else {
          base.warnings.push('官方 JSON 报告位于运行工作区之外，已跳过索引（不允许越界读取）');
        }
      }

      if (result.environment) base.environment = result.environment;

      // 逐成员进度落库：running 期间轮询 GET /runs/{id} 即可看到合并 stats 单调增长；
      // 终态仍由 finishRun 一次性收口（items/artifacts 在终态统一入库）。
      runRepo.saveRunProgress(this.db, stored.run.id, {
        stats: base.stats,
        ...(base.environment === null ? {} : { environment: base.environment }),
        ...(base.sessionStorageInjected === null ? {} : { sessionStorageInjected: base.sessionStorageInjected }),
      });
      const progressRun = runRepo.getRunById(this.db, stored.run.id);
      if (progressRun) this.bus.publish(stored.run.id, 'run.updated', progressRun);

      if (result.status === 'cancelled') return { ...base, cancelled: true };
      // v4：检测到登录跳转/401 → 做一次 environmentRetry；仍失败则归因 AUTH_EXPIRED_AT_RUNTIME
      if (caseEngineOptions.auth !== undefined && result.status !== 'passed' && this.looksLikeAuthExpiry(result)) {
        if (!authRetried) {
          authRetried = true;
          base.warnings.push('用例 ' + caseSnapshot.caseId + ' 疑似登录态失效，已按 environmentRetry 重试一次');
          try {
            const retryRequest = this.buildEngineRequest(stored.run.id, caseWorkspace, caseSnapshot, caseEngineOptions);
            const retried = await engine.run(retryRequest, {
              onPhase: (phase) => this.bus.publish(stored.run.id, 'run.log', { message: 'retry phase=' + phase }),
              signal: state.controller.signal,
              logger: (message) => this.bus.publish(stored.run.id, 'run.log', { message }),
            });
            if (retried.status !== 'cancelled') {
              result = retried;
              retryApplied = true;
            }
          } catch {
            authExpiredAtRuntime = true;
          }
        }
        if (this.looksLikeAuthExpiry(result)) authExpiredAtRuntime = true;
      }
      // v4 R2：重试成功 → 丢弃首轮 items/stats/artifacts，改用第 2 轮（否则重试通过仍被判 failed）
      if (retryApplied) {
        base.items = base.items.slice(0, itemsBeforeRetry);
        base.artifacts = base.artifacts.slice(0, artifactsBeforeRetry);
        base.stats = statsBeforeRetry;
        base.items = [...base.items, ...this.caseRunItems(result, caseSnapshot.caseId)];
        base.stats = mergeStats(base.stats, result.stats);
        const retryCollected = this.collectArtifacts(
          stored.workspaceDir,
          caseWorkspace,
          `case-${seq}-retry`,
          result.artifacts,
        );
        base.artifacts = [...base.artifacts, ...retryCollected.artifacts];
        base.warnings = [...base.warnings, ...retryCollected.warnings];
        // v4 R2 残留：重试成功只代表**本成员**恢复，不得重置全局 allExitZero/exitCode（套件更早成员失败仍要非 0）
        if (result.exitCode !== 0 && exitCode === null) exitCode = result.exitCode;
        base.warnings.push('environmentRetry 已生效：采用第 2 轮结果（首轮失败已丢弃）');
      }
      if (result.status === 'error') {
        const engineError: RunError = result.error ?? {
          code: 'ENGINE_ERROR',
          message: '官方执行返回 error 但未提供原因',
        };
        caseErrors.push({
          caseId: caseSnapshot.caseId,
          code: engineError.code,
          message: engineError.message,
          ...(engineError.detail === undefined ? {} : { detail: engineError.detail }),
        });
        base.warnings.push(`用例 ${caseSnapshot.caseId} 引擎级失败（${engineError.code}）：${engineError.message}`);
        const producedItemKeys = new Set(
          this.caseRunItems(result, caseSnapshot.caseId).map((item) => item.itemKey),
        );
        const engineMissing = this.syntheticMissingItems(
          caseSnapshot,
          engineError.code,
          `引擎级失败：${engineError.message}`,
          producedItemKeys,
        );
        base.items = [...base.items, ...engineMissing];
        // v4 R15：引擎级失败时 stats 不得全 0——未执行的用例计入 unexpected（skipped 保持 0）
        base.stats = { ...base.stats, unexpected: base.stats.unexpected + engineMissing.length };
        continue;
      }
      // v3（plan §4.4 / t23）：**真变更判定** —— 用 diffSnapshotFiles 对比「台账里的上一版」
      // 与「本次工作区扫描」，产出 added / updated；内容未变（sha256 相同）不落台账。
      // 原先一律记 'added'，覆盖既有基线时口径失真（t9 F4 / t10 F2：diffSnapshotFiles 无调用者）。
      // 只登记磁盘上真实存在的文件（路径 + sha256 + 大小都从文件读，不按声明伪造）。
      if (updateSnapshotsMode !== 'none') {
        const currentFiles = scanSnapshotFiles(caseWorkspace);
        const previousFiles = listLatestBaselineFilesForCase(this.db, caseSnapshot.caseId);
        for (const change of diffSnapshotFiles(previousFiles, currentFiles)) {
          // removed 的可达条件很窄：见 canProveBaselineRemoved 的注释（宁缺勿误报）
          if (change.change === 'removed' && !this.canProveBaselineRemoved(stored.run.options, result)) continue;
          const key = `${caseSnapshot.caseId}:${change.path}`;
          if (seenBaselinePaths.has(key)) continue;
          seenBaselinePaths.add(key);
          base.baselineChanges.push({
            caseId: caseSnapshot.caseId,
            path: `case-${seq}/${change.path}`,
            change: change.change,
            sha256: change.sha256,
            sizeBytes: change.sizeBytes,
          });
        }
      }
      // v4 R2：真正跑过引擎的成员入账（上面的引擎级 error 已 continue，不参与聚合）
      memberExitCodes.push(result.exitCode ?? 1);
    }

    // v4 R2 残留：按成员聚合 exitCode——只统计**真正跑过引擎**的成员；
    // 引擎级 error 走自己的归因（沿用既有 allExitZero/exitCode 语义），不参与聚合以免误报。
    // 这样「成员1 失败 + 成员2 重试成功」仍是非 0，而「A 成功 + B 引擎 error」保持既有行为。
    if (memberExitCodes.length > 0) {
      // 用**聚合结果**覆盖全局残留值：单用例「首轮失败 → 次轮重试通过」时不再留下 exitCode=1/allExitZero=false
      allExitZero = memberExitCodes.every((code) => code === 0);
      exitCode = memberExitCodes.find((code) => code !== 0) ?? 0;
    }
    for (const key of [...this.autoRefreshCache.keys()]) {
      if (key.startsWith(stored.run.id + ':')) this.autoRefreshCache.delete(key);
    }
    const outcome: ExecuteOutcome = { ...base, exitCode: allExitZero ? 0 : exitCode };
    if (caseErrors.length === 0) {
      if (authExpiredAtRuntime) {
        return {
          ...outcome,
          error: {
            code: 'AUTH_EXPIRED_AT_RUNTIME',
            message: '登录态在运行期间失效（检测到登录跳转/401），已做一次 environmentRetry 仍失败',
          },
        };
      }
      return outcome;
    }

    const first = caseErrors[0] as (typeof caseErrors)[number];
    const detailOf = (item: (typeof caseErrors)[number]): string =>
      `${item.caseId}（${item.code}：${clipMessage(item.message)}）`;
    const message =
      stored.snapshot.kind === 'case'
        ? `用例执行失败：${detailOf(first)}`
        : `套件中 ${caseErrors.length} 个成员用例执行失败：${caseErrors.map(detailOf).join('、')}；已完成的成员结果已保留`;
    return { ...outcome, error: { code: first.code, message, detail: { cases: caseErrors } } };
  }

  /**
   * 为「未产生官方结果」的成员补一条 missing 项：让缺失在 /items 与回归对比中可见，
   * 而不是静默消失（F-SUITE-1）。已产出 itemKey 不重复插入（避免覆盖真实结果）。
   */
  private syntheticMissingItems(
    caseSnapshot: RunCaseSnapshot,
    code: string,
    message: string,
    existingItemKeys: ReadonlySet<string>,
  ): RunItem[] {
    const rowIndexes: (number | null)[] =
      caseSnapshot.dataset !== null && caseSnapshot.dataset.rows.length > 0
        ? caseSnapshot.dataset.rows.map((row) => row.rowIndex)
        : [null];
    const startTime = isoNow();
    const items: RunItem[] = [];
    for (const rowIndex of rowIndexes) {
      const itemKey = buildItemKey(caseSnapshot.caseId, rowIndex);
      if (existingItemKeys.has(itemKey)) continue;
      items.push({
        itemKey,
        caseId: caseSnapshot.caseId,
        rowIndex,
        title: `${caseSnapshot.name}${rowIndex === null ? '' : ` [row:${rowIndex}]`}（未执行：${code}）`,
        projectName: null,
        // 官方报告里没有该项 → missing；attempt 记录失败原因，便于定位是哪个成员未成功执行
        outcome: 'missing',
        durationMs: 0,
        attempts: [
          {
            attempt: 0,
            status: 'failed',
            durationMs: 0,
            startTime,
            error: { message: `${code}: ${message}` },
            errorHash: hashError(message),
            steps: [],
            attachments: [],
            stdout: '',
            stderr: '',
            truncated: false,
          },
        ],
      });
    }
    return items;
  }

  /** v4 H2：同一次运行内按 systemId 去重的自动刷新结果 */
  private readonly autoRefreshCache = new Map<string, string | null>();

  /** v4 M7：占用计数 +1（并发共享同一档案时不会被误删） */
  private acquireAuthProfile(profileId: string): void {
    this.activeAuthProfiles.set(profileId, (this.activeAuthProfiles.get(profileId) ?? 0) + 1);
  }

  /** v4 M7：占用计数 -1（归零才移出） */
  private releaseAuthProfile(profileId: string): void {
    const next = (this.activeAuthProfiles.get(profileId) ?? 1) - 1;
    if (next <= 0) this.activeAuthProfiles.delete(profileId);
    else this.activeAuthProfiles.set(profileId, next);
  }

  /** v4：逐用例固化登录态解析结果（只含策略/档案名/时间等元数据，不含 cookie 与路径） */
  private buildAuthPlan(snapshot: RunSnapshot, overrideProfileId: string | null): RunAuthCase[] {
    const out: RunAuthCase[] = [];
    for (const caseSnapshot of this.casesOf(snapshot)) {
      const explicitProfile =
        overrideProfileId !== null ||
        (caseSnapshot.authProfileId !== undefined && caseSnapshot.authProfileId !== null);
      const resolution: AuthResolution =
        caseSnapshot.authMode === 'none'
          ? 'none'
          : overrideProfileId !== null
            ? 'run'
            : explicitProfile
              ? 'case'
              : snapshot.kind === 'suite'
                ? 'suite'
                : 'default';
      let plan: AuthPlan;
      try {
        plan = this.auth.planForCase(
          {
            caseId: caseSnapshot.caseId,
            steps: caseSnapshot.steps,
            ...(caseSnapshot.systemId === undefined ? {} : { systemId: caseSnapshot.systemId }),
            ...(caseSnapshot.authMode === undefined ? {} : { authMode: caseSnapshot.authMode }),
            ...(caseSnapshot.authProfileId === undefined ? {} : { authProfileId: caseSnapshot.authProfileId }),
          },
          overrideProfileId,
        );
      } catch {
        plan = { mode: 'none', reason: '登录态解析失败（详见建 run 预检日志）', systemId: caseSnapshot.systemId ?? null };
      }
      const planSnapshot: RunAuthSnapshot =
        plan.mode === 'state'
          ? { ...plan.snapshot, resolution }
          : plan.mode === 'setup'
            ? { strategy: 'setup', profileId: null, profileName: null, source: null, savedAt: null, expiresAt: null, resolution: 'setup' }
            : { strategy: 'none', profileId: null, profileName: null, source: null, savedAt: null, expiresAt: null, resolution: 'none' };
      out.push({
        caseId: caseSnapshot.caseId,
        systemId: plan.systemId ?? caseSnapshot.systemId ?? null,
        ...(caseSnapshot.authMode === undefined ? {} : { authMode: caseSnapshot.authMode }),
        plan: planSnapshot,
      });
    }
    return out;
  }

  /** v4：失败项里是否出现登录跳转/401 语义（AUTH_EXPIRED_AT_RUNTIME 归因用） */
  private looksLikeAuthExpiry(result: EngineRunResult): boolean {
    const pattern = /\/login|\/signin|401|Unauthorized|登录页/i;
    return (result.items ?? []).some((item) =>
      (item.attempts ?? []).some((attempt) => pattern.test(this.authSignalText(attempt.error?.message ?? ''))),
    );
  }

  /**
   * 只保留「错误正文」用于 auth 归因：剥 ANSI，去掉栈帧/代码框/绝对路径行。
   * 原因：官方错误消息会附带生成 spec 的绝对路径（含 runId），若 runId 恰好含 401 等字样会被误判为登录失效
   * （A6 回归实测：run_4012… → 误触发 environmentRetry → AUTH_EXPIRED_AT_RUNTIME）。
   */
  private authSignalText(message: string): string {
    return message
      .replace(/\u001b\[[0-9;]*m/g, '')
      .split('\n')
      .filter((line) => !/^\s*at\s+\S+:\d+:\d+/.test(line))
      .filter((line) => !/^\s*\d+\s*\|/.test(line))
      .filter((line) => !/[A-Za-z]:\\/.test(line) && !line.includes('/runs/') && !line.includes('\\runs\\'))
      .join('\n');
  }

  private casesOf(snapshot: RunSnapshot): RunCaseSnapshot[] {
    if (snapshot.kind === 'case') return snapshot.case ? [snapshot.case] : [];
    return snapshot.suite?.cases ?? [];
  }

  /**
   * P1（plan §4.9）：把 Fact Base 的结构基线落成一条 aria 结构断言。
   *
   * 走**既有动作** expectAriaSnapshot（编译成官方 toMatchAriaSnapshot），不新增动作、不改编译器 ——
   * api 只负责「拿事实 → 追加一步」。目标固定为 body（整页结构），与官方取证口径一致。
   *
   * 纪律：
   * - 只在 case.structureBaseline=true 时动作；缺省 false = 快照与引擎请求都与 P0 逐字节一致；
   * - 没事实 / 已过期 → **不追加**，并在运行诊断里写清原因（开了开关却没生效必须看得见）；
   * - 不拿「最像的那条事实」：url 只能来自用例自己的首个 goto。
   */
  private applyStructureBaseline(caseSnapshot: RunCaseSnapshot): { snapshot: RunCaseSnapshot; note: string | null } {
    if (caseSnapshot.structureBaseline !== true) return { snapshot: caseSnapshot, note: null };
    const url = this.firstGotoUrlOf(caseSnapshot.steps);
    const resolved = this.facts.freshFor(caseSnapshot.systemId ?? null, url);
    if (resolved.fact === null) {
      return {
        snapshot: caseSnapshot,
        note: `用例 ${caseSnapshot.caseId} 开启了 structureBaseline，但本次未追加结构断言：${resolved.reason}`,
      };
    }
    const fact = resolved.fact;
    const stepId = caseSnapshot.steps.some((step) => step.id === 'st_fact_baseline')
      ? 'st_fact_baseline_2'
      : 'st_fact_baseline';
    const step: Step = {
      id: stepId,
      action: 'expectAriaSnapshot',
      label: '结构基线（Fact Base）',
      target: { by: 'css', selector: 'body' },
      value: fact.ariaSnapshot,
    };
    return {
      snapshot: { ...caseSnapshot, steps: [...caseSnapshot.steps, step] },
      note:
        `用例 ${caseSnapshot.caseId} 追加 aria 结构断言（Fact Base：${fact.url}，capturedAt=${fact.capturedAt}，` +
        `domSignature=${fact.domSignature.slice(0, 12)}…）`,
    };
  }

  /** 用例的首个 goto url（Fact Base 的索引键）；没有 goto 则为 null（结构断言无处可锚） */
  private firstGotoUrlOf(steps: readonly Step[]): string | null {
    for (const step of steps) {
      if (step.action === 'goto' && typeof step.url === 'string' && step.url.trim() !== '') return step.url.trim();
    }
    return null;
  }

  /**
   * 本次 run 所属的分片批：同目标 + 同 shard.total 的其它 run（不含自己）。
   * 契约里没有「分片批 id」，target + shard.total 是唯一稳定可判的组合；
   * 同 current 被重跑时的去重放在 shardViewsFor（后者覆盖前者）。
   */
  private shardBatch(run: Run): Run[] {
    const shard = run.options.shard;
    if (shard === undefined || shard === null || shard.total <= 1) return [];
    const target =
      run.kind === 'case' && run.caseId !== null
        ? ({ kind: 'case', caseId: run.caseId } as const)
        : run.suiteId !== null
          ? ({ kind: 'suite', suiteId: run.suiteId } as const)
          : null;
    if (target === null) return [];
    return runRepo.listShardBatchRuns(this.db, target, shard.total, run.id);
  }

  /**
   * 某个 run 在本批里的 blob 目录候选（按它自己跑了几个用例推导：<ws>/case-<i>/blob-report）。
   *
   * 为什么不扫盘：分片成员由 api 切分决定，快照里的用例数就是权威口径；
   * 目录不存在也照传 —— 缺分片的判定交给合并实现（scanBlobDirs），api 不提前「补全」。
   */
  private blobDirsFor(stored: runRepo.StoredRun): string[] {
    // 用例目录名是「本分片子集内的序号」（case-0、case-1…），不是全局下标 ——
    // 所以这里必须先按分片切出本 run 真正的成员数，再推目录。
    const subset = this.splitMembersForShard(this.casesOf(stored.snapshot), stored.run.options.shard);
    return subset.map((_, index) => join(stored.workspaceDir, `case-${index}`, 'blob-report'));
  }

  /**
   * P1（plan §4.6）：分片批收口时合并各分片 blob → 统一 HTML（api 侧编排）。
   *
   * 触发条件（三条同时满足才动手）：
   * 1) 本 run 是分片 run（shard.total > 1）；
   * 2) 本批分片**齐了**（self + 其它分片的 current 覆盖 1..total）—— 否则留给最后收口的那一片；
   * 3) 其它分片都已终态（还在跑的批不该提前合并）。
   *
   * 纪律：合并失败 / 缺分片 → 只把 mergedPartial 置 true 并写可读 warning，**绝不改判**各分片 run 状态；
   * 合并产物落在本 run 工作区的 merged-report/ 下，复用既有产物端点下载。
   */
  private async mergeShardBatchIfLast(stored: runRepo.StoredRun, outcome: ExecuteOutcome): Promise<void> {
    const shard = stored.run.options.shard;
    if (shard === undefined || shard === null || shard.total <= 1) return;

    const siblings = this.shardBatch(stored.run);
    const covered = new Set<number>([shard.current]);
    for (const sibling of siblings) {
      const siblingShard = sibling.options.shard;
      if (siblingShard === undefined || siblingShard === null) continue;
      covered.add(siblingShard.current);
    }
    if (covered.size < shard.total) return; // 本批还没齐：留给最后一片
    if (siblings.some((item) => !isTerminalRunStatus(item.status))) return; // 还有分片在跑

    const batch: { stored: runRepo.StoredRun; blobDirs: string[] }[] = [];
    for (const sibling of siblings) {
      const siblingStored = runRepo.getStoredRun(this.db, sibling.id);
      if (siblingStored === null) continue;
      batch.push({ stored: siblingStored, blobDirs: this.blobDirsFor(siblingStored) });
    }
    batch.push({ stored, blobDirs: this.blobDirsFor(stored) });
    batch.sort((left, right) => {
      const leftCurrent = left.stored.run.options.shard?.current ?? 0;
      const rightCurrent = right.stored.run.options.shard?.current ?? 0;
      return leftCurrent - rightCurrent;
    });

    const blobDirs = batch.flatMap((item) => item.blobDirs);
    if (blobDirs.length === 0) {
      outcome.warnings.push('分片合并跳过：本批没有任何成员（没有可合并的 blob 目录）');
      return;
    }
    // 缺分片只看**别的分片**：自己这一片此刻在库里还是 running（终态还没写），不能算缺失。
    const missingShards = batch
      .filter((item) => item.stored.run.id !== stored.run.id && item.stored.run.status !== 'passed')
      .map((item) => `${item.stored.run.options.shard?.current ?? '?'}/${shard.total}`);

    let result: ShardMergeOutcome;
    try {
      result = await this.mergeExecutor({
        workspaceDir: stored.workspaceDir,
        blobDirs,
        cliPath: this.playwrightCliPath,
        timeoutMs: Math.min(120_000, this.config.runTimeoutMs),
        label: `merge-reports ${stored.run.id}`,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = {
        status: 'failed',
        partial: true,
        partialReason: '分片合并执行器抛错：' + message,
        reportDir: null,
        files: 0,
        warnings: [],
      };
    }

    outcome.warnings.push(...result.warnings);
    if (result.partial) outcome.mergedPartial = true;
    if (missingShards.length > 0) {
      outcome.mergedPartial = true;
      outcome.warnings.push(
        `分片合并不完整：分片 ${missingShards.join('、')} 未跑绿（没有可合并的完整 blob）。各分片自己的 json 与产物原样保留，不因此改判 run 状态`,
      );
    }

    if (result.status === 'merged' && result.reportDir !== null) {
      const collected = collectMergedReportArtifacts(stored.workspaceDir, result.reportDir);
      outcome.artifacts = [...outcome.artifacts, ...collected.artifacts];
      outcome.warnings.push(...collected.warnings);
      if (collected.artifacts.length === 0) {
        // 生成了但一个也登记不了 → 绝不能承诺「可下载」（t23/F3：文案与事实不许不一致）
        outcome.mergedPartial = true;
        outcome.warnings.push(
          `分片合并：统一 HTML 报告已生成（${String(result.files)} 个文件）但**未登记任何产物**，当前不可下载；原因：` +
            (collected.warnings.length === 0 ? '报告目录为空' : collected.warnings.join('；')),
        );
        return;
      }
      // 登记数就是用户能取到的数：文案给出可直接用的过滤查询，并说明分页口径
      // （默认产物列表按 created_at 升序、limit=20，失败 run 的逐项产物多时报告会落在最后一页）。
      outcome.warnings.push(
        `分片合并完成：统一 HTML 报告 ${String(result.files)} 个文件，已登记 ${String(collected.artifacts.length)} 个产物（kind=merged-html-report）；` +
          `可直接取：GET /api/v1/runs/${stored.run.id}/artifacts?kind=merged-html-report（默认产物列表按创建时间升序分页，产物多时合并报告在最后一页）`,
      );
      return;
    }
    outcome.warnings.push(
      `分片合并未产出统一 HTML（status=${result.status}）` +
        (result.partialReason === null ? '' : '：' + result.partialReason) +
        '；各分片自己的 json 与产物原样保留',
    );
  }

  /**
   * api 层分片切分（plan §4.6 / F2）：按**稳定顺序**取模分配成员（用例）。
   *
   * 确定性：成员顺序就是快照里的顺序（套件按 seq 固定，单用例恒为 1 个成员），
   * 因此同样的输入必得同样的切分 —— 不同分片的成员集合互不重叠，并集恰为全体。
   * 成员数少于分片数时，后面的分片拿到空集（由调用方按「0 项通过」收口，不是错误）。
   */
  private splitMembersForShard<T>(
    members: readonly T[],
    shard: { current: number; total: number } | null | undefined,
  ): T[] {
    if (shard === undefined || shard === null || shard.total <= 1) return [...members];
    return members.filter((_, index) => index % shard.total === shard.current - 1);
  }

  /**
   * 单个 run → 分片描述（blobPath 取该 run 已入库的 blob 产物；没有则 null）。
   * statusOverride 用于「自己的这一片」：收口时行里还是 running，必须用**刚算出的终态**，
   * 否则会把本次运行记成 pending/running，进而把整批误判成 partial。
   */
  private shardViewOf(run: Run, statusOverride?: RunStatus): RunShard {
    const shard = run.options.shard as { current: number; total: number };
    const blobs = runRepo.listBlobArtifactPaths(this.db, run.id);
    return {
      current: shard.current,
      total: shard.total,
      blobPath: blobs[0] ?? null,
      status: SHARD_STATUS_BY_RUN_STATUS[statusOverride ?? run.status],
    };
  }

  /**
   * run 级分片视图（plan §4.6）：自己 + 同批其它分片，按 current 升序。
   * 同一 current 若被重跑过，保留最后创建的那条（listShardBatchRuns 按 requested_at ASC，后者覆盖前者）。
   * 非分片 run 返回 null（不发射 shards 字段，响应与 P0 一致）。
   */
  private shardViewsFor(run: Run, selfStatus: RunStatus): RunShard[] | null {
    const shard = run.options.shard;
    if (shard === undefined || shard === null || shard.total <= 1) return null;
    const byCurrent = new Map<number, RunShard>();
    for (const sibling of this.shardBatch(run)) {
      const siblingShard = sibling.options.shard;
      if (siblingShard === undefined || siblingShard === null) continue;
      byCurrent.set(siblingShard.current, this.shardViewOf(sibling));
    }
    byCurrent.set(shard.current, this.shardViewOf(run, selfStatus));
    return [...byCurrent.values()].sort((left, right) => left.current - right.current);
  }

  /**
   * run 级 mergedPartial = 引擎报的 partial **或** 同批分片里任一没跑绿。
   * 后半句是 api 必须自己判的部分：某个分片直接在引擎里崩了，别的分片的引擎根本看不到它。
   */
  private resolveMergedPartial(enginePartial: boolean, shards: RunShard[] | null): boolean {
    if (shards === null) return false;
    return enginePartial || shards.some((shard) => shard.status !== 'passed');
  }

  /** lint 的 details 路径：单用例跑用 steps[i]，套件跑带用例前缀（与 serial 冲突的错误路径同风格） */
  private lintDetailPath(snapshot: RunSnapshot, caseId: string, stepIndex: number): string {
    return snapshot.kind === 'case' ? `steps[${stepIndex}]` : `cases[${caseId}].steps[${stepIndex}]`;
  }

  /**
   * P1（plan §4.14）：定位策略 lint 门禁。
   *
   * - 档位只取 `options.validate.locatorLint`（contracts 的 resolveLocatorLint 单点，缺省 warn）；
   * - **off**：连计算都跳过（不产诊断，也不留痕）；
   * - **warn**：写进 run.diagnostics.warnings，绝不阻断；
   * - **error**：422 阻断，details 里给 `文件:行` 式建议（NL 行号优先，可直接照着改）。
   *
   * 与 resolve-check 严格分工、互不覆盖：resolve-check 的结论写 options.validate.diagnostics（动态命中数），
   * 本方法只写 warnings（静态写法）—— 两者都是「定位体检报告」的一部分，谁也不许顶掉谁。
   * 策略来源：用例当前 locatorPolicy（lint 是建 run 时的前置建议，按最新策略判才有意义）。
   */
  private locatorLintGate(snapshot: RunSnapshot, options: RunOptions): string[] {
    const mode = resolveLocatorLint(options.validate);
    if (mode === 'off') return [];
    const findings: { caseId: string; finding: LocatorLintFinding }[] = [];
    for (const caseSnapshot of this.casesOf(snapshot)) {
      const record = caseRepo.getCaseById(this.db, caseSnapshot.caseId);
      const report = lintCaseLocators(
        caseSnapshot.caseId,
        caseSnapshot.steps,
        record?.locatorPolicy ?? null,
        record?.stepOrigin ?? null,
      );
      for (const finding of report.findings) findings.push({ caseId: caseSnapshot.caseId, finding });
    }
    if (findings.length === 0) return [];
    const first = findings[0] as { caseId: string; finding: LocatorLintFinding };
    // details 只带前 20 条：文案必须说清「仅列前 N 条」，否则「拦下 X 处」与明细条数对不上（t10 评审 S3）
    const detailLimit = 20;
    const truncationNote =
      findings.length > detailLimit ? `（明细仅列前 ${detailLimit} 条，共 ${findings.length} 处）` : '';
    if (mode === 'error') {
      throw new AppError(
        'VALIDATION_FAILED',
        `定位策略 lint（validate.locatorLint=error）拦下 ${findings.length} 处脆弱定位器${truncationNote}：${first.finding.message}。按 details 里的「文件:行」改写后重试，或把 validate.locatorLint 调到 warn/off`,
        findings.slice(0, detailLimit).map(({ caseId, finding }) => ({
          path: this.lintDetailPath(snapshot, caseId, finding.stepIndex),
          message: `${finding.code}：${finding.message}；建议：${finding.suggestion}`,
        })),
      );
    }
    return [
      `定位策略 lint（validate.locatorLint=warn，不阻断）产出 ${findings.length} 条建议${truncationNote}：`,
      ...findings
        .slice(0, detailLimit)
        .map(({ caseId, finding }) => `${this.lintDetailPath(snapshot, caseId, finding.stepIndex)} ${finding.code}：${finding.message}；建议：${finding.suggestion}`),
    ];
  }

  /**
   * v3（t14）：run 请求选项 → 引擎选项的**全量**接线。
   *
   * 为什么要有这么长的注释：v2 时代这里是白名单，v3 契约扩了字段但接线没跟上，
   * 而 TypeScript 的可选字段让「漏接」完全不报错 —— 后果是 updateSnapshots 门禁放行了、
   * 引擎收不到值 → 基线永不更新、run_baseline_changes 恒空（**假门禁**）；expect 容差同理不生效。
   *
   * 口径（三条，别改）：
   * 1) v2 的 9 个基础字段照旧必带（runOptionsSchema 已在解析期补默认值，行为与 v2 逐字节一致）；
   * 2) v2/v3 增量字段**只在调用方真的传了才展开**：undefined 不得以 own-property 形式出现，
   *    否则会把引擎侧的缺省值（repeatEach=1 / maxFailures=0 / updateSnapshots=none / use={} …）
   *    覆盖成 undefined，等于把「没传」变成「传了非法值」；
   * 3) `validate` / `allowStaleNl` / `authProfileId` 不是引擎字段，**绝不透传**
   *    （预检结论留在 run 记录、登录态走 auth 计划），漏一个就会把契约字段泄进引擎配置；
   * 4) serial 的强制值（retries=0/workers=1/repeatEach=1）在 create 期已写进 run.options，
   *    这里读到的就是强制后的值，因此「门禁/校验按强制值、引擎收到原值」的分叉不会发生。
   */
  private buildEngineOptions(options: RunOptions): EngineRunOptions {
    return {
      // ── v1/v2 基础字段（schema 默认值保证非空）
      timeoutMs: this.config.runTimeoutMs,
      caseTimeoutMs: options.timeoutMs,
      retries: options.retries,
      workers: options.workers,
      trace: options.trace,
      screenshot: options.screenshot,
      video: options.video,
      headed: options.headed || this.config.headed,
      browser: options.browser,
      failOnFlaky: options.failOnFlaky,
      // ── v2 增量：显式传值才透传（undefined 不覆盖引擎缺省）
      // 分片：**逐调用绝不传 shard**（官方按测试文件分片，逐调用会选空；见 BATCH_SHARD_MODE）。
      ...(options.shard === undefined || !BATCH_SHARD_MODE ? {} : { shard: options.shard }),
      // 分片 run 额外让引擎产官方 blob（供 api 侧 blob 归组与将来批模式合并）；单项目 run 不发射该键
      ...(options.shard === undefined || options.shard === null || options.shard.total <= 1 ? {} : { blobReport: true }),
      ...(options.repeatEach === undefined ? {} : { repeatEach: options.repeatEach }),
      ...(options.maxFailures === undefined ? {} : { maxFailures: options.maxFailures }),
      ...(options.forbidOnly === undefined ? {} : { forbidOnly: options.forbidOnly }),
      ...(options.globalTimeout === undefined ? {} : { globalTimeout: options.globalTimeout }),
      ...(options.use === undefined ? {} : { use: options.use }),
      ...(options.projects === undefined ? {} : { projects: options.projects }),
      ...(options.expect === undefined ? {} : { expect: options.expect }),
      // ── v3 增量：updateSnapshots 是 428 门禁放行后的真实值，只有到这里才真的能改基线
      ...(options.updateSnapshots === undefined ? {} : { updateSnapshots: options.updateSnapshots }),
      ...(options.snapshotPathTemplate === undefined ? {} : { snapshotPathTemplate: options.snapshotPathTemplate }),
    };
  }

  private buildEngineRequest(
    runId: string,
    caseWorkspace: string,
    caseSnapshot: RunCaseSnapshot,
    options: EngineRunOptions,
  ): EngineRunRequest {
    // 官方 CaseSnapshot 已原生支持数据集行（rows/columns/datasetId），直接透传（引擎负责编译与列校验）
    const snapshotPayload: CaseSnapshot = {
      caseId: caseSnapshot.caseId,
      name: caseSnapshot.name,
      mode: caseSnapshot.mode,
      steps: caseSnapshot.steps,
      code: caseSnapshot.code,
      tags: caseSnapshot.tags,
      rows: caseSnapshot.dataset?.rows ?? [],
      columns: caseSnapshot.dataset?.columns ?? [],
      datasetId: caseSnapshot.dataset?.id ?? null,
      // v5：空/缺省 = 无引用；有引用时编译期据此内联（旧快照缺省时由编译期报 SEMANTIC_NOT_FOUND）
      semantics: caseSnapshot.semantics ?? [],
    };

    return {
      runId,
      workspaceDir: caseWorkspace,
      dataRoot: this.config.dataDir,
      caseSnapshot: snapshotPayload,
      options,
    };
  }

  private environmentOf(result: EngineRunResult): EnvironmentFingerprint | null {
    const env = result.environment as unknown;
    if (env === null || typeof env !== 'object') return null;
    const record = env as Partial<Record<keyof EnvironmentFingerprint, unknown>>;
    return {
      node: typeof record.node === 'string' ? record.node : process.versions.node,
      playwright: typeof record.playwright === 'string' ? record.playwright : '1.65.0',
      browser: typeof record.browser === 'string' ? record.browser : this.config.browser,
      os: typeof record.os === 'string' ? record.os : `${process.platform}-${process.arch}`,
      timezone: typeof record.timezone === 'string' ? record.timezone : (Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'unknown'),
    };
  }

  /**
   * 官方结果 → 运行逐项结果；官方报告缺 error.location 时，用「外层 test.step 调用行」补位。
   * 只对「自身有错且子步骤也失败」的分组步骤（如语义父步骤 / box:true）补位，行号取自**本次真正执行的 spec 文件**，
   * 不做猜测：标题在 spec 里找不到对应 test.step 时保持 undefined。
   */
  private caseRunItems(result: EngineRunResult, caseId: string): RunItem[] {
    const items = this.toRunItems(result.items, caseId);
    const specPath = typeof result.diagnostics?.specPath === 'string' ? result.diagnostics.specPath : null;
    this.attachEnclosingStepLocations(items, specPath === '' ? null : specPath);
    return items;
  }

  /** 为缺失 location 的失败尝试补「外层 test.step 调用行」（同一 run 工作区内的生成 spec） */
  private attachEnclosingStepLocations(items: readonly RunItem[], specPath: string | null): void {
    if (specPath === null) return;
    let specLines: string[];
    try {
      specLines = readFileSync(specPath, 'utf8').split('\n');
    } catch {
      return;
    }
    for (const item of items) {
      for (const attempt of item.attempts) {
        if (attempt.error === null || attempt.error.location !== undefined) continue;
        const enclosingTitle = this.failedEnclosingStep(attempt.steps);
        if (enclosingTitle === null) continue;
        const needle = `test.step(${JSON.stringify(enclosingTitle)}`;
        const index = specLines.findIndex((line) => line.includes(needle));
        if (index < 0) continue;
        attempt.error.location = { file: specPath, line: index + 1, column: 0 };
      }
    }
  }

  /** 最外层「失败且内部也有失败子步骤」的步骤标题（语义父步骤的稳定标识） */
  private failedEnclosingStep(steps: readonly StepTrace[]): string | null {
    for (const step of steps) {
      const children = step.steps ?? [];
      if (step.error !== null && children.some((child) => child.error !== null)) return step.title;
    }
    return null;
  }

  private toRunItems(items: readonly EngineRunItem[] | undefined, fallbackCaseId: string): RunItem[] {
    if (!items) return [];
    return items.map((item) => {
      const caseId = item.caseId || caseIdFromItemKey(item.itemKey) || fallbackCaseId;
      const rowIndex = item.rowIndex ?? rowIndexFromItemKey(item.itemKey);
      return {
        itemKey: item.itemKey || buildItemKey(caseId, rowIndex),
        caseId,
        rowIndex,
        title: item.title,
        projectName: item.projectName ?? null,
        outcome: item.outcome as ItemOutcome,
        durationMs: item.durationMs,
        attempts: (item.attempts ?? []).map((attempt) => this.toAttempt(attempt)),
      };
    });
  }

  private toAttempt(attempt: EngineRunItemAttempt): RunItemAttempt {
    const raw = attempt as unknown as Record<string, unknown>;
    const error = attempt.error
      ? {
          message: attempt.error.message,
          // 官方 error.snippet（JSON 报告 results[].error.snippet）原样保留，便于定位
          ...(attempt.error.snippet === undefined ? {} : { snippet: attempt.error.snippet }),
          ...(attempt.error.stack === undefined ? {} : { stack: attempt.error.stack }),
          ...(attempt.error.location === undefined ? {} : { location: attempt.error.location }),
        }
      : null;
    const engineSteps = Array.isArray(attempt.steps) ? attempt.steps : Array.isArray(raw['steps']) ? (raw['steps'] as StepTrace[]) : [];
    const engineAttachments = Array.isArray(attempt.attachments)
      ? attempt.attachments
      : Array.isArray(raw['attachments'])
        ? (raw['attachments'] as { name: string; contentType: string; artifactId: string | null }[])
        : [];
    const stdoutRaw = typeof attempt.stdout === 'string' ? attempt.stdout : typeof raw['stdout'] === 'string' ? raw['stdout'] : '';
    const stderrRaw = typeof attempt.stderr === 'string' ? attempt.stderr : typeof raw['stderr'] === 'string' ? raw['stderr'] : '';
    const stdout = truncateUtf8(stdoutRaw, STREAM_TRUNCATE_BYTES);
    const stderr = truncateUtf8(stderrRaw, STREAM_TRUNCATE_BYTES);
    const engineErrors = Array.isArray(attempt.errors)
      ? attempt.errors.map((item) => ({
          message: item.message,
          ...(item.stack === undefined ? {} : { stack: item.stack }),
          ...(item.snippet === undefined ? {} : { snippet: item.snippet }),
          ...(item.location === undefined ? {} : { location: item.location }),
        }))
      : undefined;
    return {
      attempt: attempt.attempt,
      status: attempt.status,
      durationMs: attempt.durationMs,
      startTime: attempt.startTime,
      error,
      ...(engineErrors === undefined ? {} : { errors: engineErrors }),
      errorHash: typeof attempt.errorHash === 'string' ? attempt.errorHash : hashError(attempt.error?.message),
      steps: engineSteps as StepTrace[],
      attachments: engineAttachments.map((attachment) => ({
        name: attachment.name,
        contentType: attachment.contentType,
        artifactId: attachment.artifactId ?? null,
      })),
      stdout: stdout.text,
      stderr: stderr.text,
      truncated: Boolean(attempt.truncated) || stdout.truncated || stderr.truncated,
    };
  }

  /** v4 M3：生成的 playwright.config.ts / auth-setup.config.ts 含 storageState 绝对路径，一律不进产物索引 */
  private static readonly NON_INDEXED_ARTIFACTS = new Set(['playwright.config.ts', 'auth-setup.config.ts']);

  private collectArtifacts(
    runWorkspace: string,
    _caseWorkspace: string,
    casePrefix: string,
    artifacts: readonly EngineRunArtifact[] | undefined,
  ): { artifacts: ArtifactInsert[]; warnings: string[] } {
    const inserted: ArtifactInsert[] = [];
    const warnings: string[] = [];
    const seen = new Set<string>();

    for (const artifact of artifacts ?? []) {
      const relPathRaw = artifact.relPath ?? '';
      // v4 M3：生成的 playwright.config.ts / auth-setup.config.ts 含 storageState 绝对路径 → 不入索引
      if (RunService.NON_INDEXED_ARTIFACTS.has(basename(relPathRaw))) {
        warnings.push(`产物 ${basename(relPathRaw)} 含敏感路径，已跳过索引（${casePrefix}）`);
        continue;
      }
      if (relPathRaw === '') {
        warnings.push(`产物缺少相对路径（${casePrefix}），已跳过索引`);
        continue;
      }
      let runRelative: string;
      if (isAbsolute(relPathRaw)) {
        if (!isWithinRoot(runWorkspace, relPathRaw)) {
          warnings.push(`产物路径越出运行工作区，已跳过索引：${basename(relPathRaw)}`);
          continue;
        }
        runRelative = toRelativePosix(runWorkspace, relPathRaw);
      } else {
        runRelative = `${casePrefix}/${relPathRaw.split('\\').join('/')}`;
      }
      if (seen.has(runRelative)) continue;
      seen.add(runRelative);

      const kind = artifact.kind as ArtifactKind;
      const sha256 = /^[a-f0-9]{64}$/.test(artifact.sha256)
        ? artifact.sha256
        : sha256Hex(`${runRelative}:${artifact.sizeBytes}`);
      const rawItemKey = (artifact as unknown as Record<string, unknown>)['itemKey'];
      inserted.push({
        id: newId('artifact'),
        itemKey: typeof artifact.itemKey === 'string' ? artifact.itemKey : typeof rawItemKey === 'string' ? rawItemKey : null,
        kind,
        relPath: runRelative,
        fileName:
          typeof artifact.fileName === 'string' && artifact.fileName !== '' ? artifact.fileName : basename(runRelative),
        sizeBytes: artifact.sizeBytes,
        sha256,
        contentType: artifact.contentType || ARTIFACT_CONTENT_TYPES[kind] || 'application/octet-stream',
        createdAt: typeof artifact.createdAt === 'string' && artifact.createdAt !== '' ? artifact.createdAt : isoNow(),
      });
    }

    return { artifacts: inserted, warnings };
  }

  private finalizeRun(runId: string, stored: runRepo.StoredRun, state: ActiveState, outcome: ExecuteOutcome): void {
    if (state.finalized || this.closed) return;
    state.finalized = true;
    if (state.graceTimer) clearTimeout(state.graceTimer);

    const failOnFlaky = stored.run.options.failOnFlaky;
    let status: RunStatus;
    let error = outcome.error;
    if (state.timedOut) {
      status = 'error';
      error = { code: 'RUN_TIMEOUT', message: `运行超过 ${this.config.runTimeoutMs}ms 未结束，已中止` };
    } else if (state.cancelRequested || outcome.cancelled) {
      status = 'cancelled';
      error = null;
    } else if (outcome.error) {
      status = 'error';
    } else {
      status = deriveRunStatus({ stats: outcome.stats, exitCode: outcome.exitCode, failOnFlaky });
    }

    // P1（plan §4.8）：flaky 预算门禁 —— 显式 opt-in（不设 flakyBudget 时行为与 P0 完全一致）。
    // 判定口径与 failOnFlaky 一致（「flaky 也算失败」），但判据不同：failOnFlaky 看「有没有 flaky」，
    // 预算看「flaky 率是否超上限 / 是否连续 flaky」。只在 deriveRunStatus 判 passed 时上调为 failed，
    // 绝不覆盖已有的 failed / error / cancelled。
    let budgetWarning: string | null = null;
    if (stored.run.options.flakyBudget !== undefined && status === 'passed') {
      const flakyCaseIds = outcome.items.filter((item) => item.outcome === 'flaky').map((item) => item.caseId);
      const evaluation = evaluateFlakyBudget({
        budget: stored.run.options.flakyBudget,
        items: outcome.items.length,
        flakyItems: flakyCaseIds.length,
        flakyCaseIds,
        // 显式传「本次 flaky 的用例」：门禁跑在 finalize 之前，本次 items 尚未入库
        previousFlakyCaseIds: this.flaky.previousFlakyCaseIdsForRun(runId, flakyCaseIds),
      });
      if (evaluation.violated) {
        status = 'failed';
        error = {
          code: FLAKY_BUDGET_EXCEEDED_CODE,
          message: 'flaky 预算超限：' + evaluation.reasons.join('；'),
          detail: {
            maxRate: evaluation.maxRate,
            forbidRepeat: evaluation.forbidRepeat,
            rate: evaluation.rate,
            flakyItems: evaluation.flakyItems,
            items: evaluation.items,
            repeats: evaluation.repeats,
            // reasons 也落进 detail：flaky-summary 直接复述门禁结论（同源），不再事后重算（t11 F1）
            reasons: evaluation.reasons,
          },
        };
        budgetWarning = 'flaky 预算超限，本次运行已判为 failed：' + evaluation.reasons.join('；');
      } else {
        budgetWarning =
          'flaky 预算检查通过：本次 flaky ' +
          evaluation.flakyItems +
          '/' +
          evaluation.items +
          '（率 ' +
          evaluation.rate +
          '），maxRate=' +
          String(evaluation.maxRate) +
          '，forbidRepeat=' +
          String(evaluation.forbidRepeat);
      }
    }

    // P1（plan §4.6）：分片汇总的 run 级视图。shards 是「收口时刻」的快照；
    // mergedPartial 必须跨 run 判定 —— 引擎只看得到自己那份 blob，缺分片由 api 合并判断。
    const shards = this.shardViewsFor(stored.run, status);
    const mergedPartial = this.resolveMergedPartial(outcome.mergedPartial, shards);
    const shardWarnings: string[] = [];
    if (shards !== null) {
      const summary = shards.map((shard) => `${shard.current}/${shard.total}:${shard.status}`).join('、');
      shardWarnings.push(
        mergedPartial
          ? `分片合并不完整（mergedPartial=true）：分片状态 ${summary}。各分片自己的 json 与其它产物原样保留，不因此改判 run 状态`
          : `分片汇总完成：分片状态 ${summary}`,
      );
    }

    // P0-3（plan §5 N5 / §7 证据门禁）：finalize 处带上「运行最终状态」再判一次。
    // 这一次不是为了重复校验，而是抓「运行已经全绿 / 被取消，却声明了失败类结论」这种自相矛盾。
    // 判定结果随 diagnostics 落库（既有列），对外以 run.evidenceGate 呈现；enforce 违规 → 结论无效，运行置 error。
    const evidenceGate = this.evidenceGateAtFinalize(stored.run.options, status);
    let evidenceGateWarning: string | null = null;
    if (evidenceGate !== undefined) {
      evidenceGateWarning =
        evidenceGate.verdict === 'pass'
          ? `证据门通过：结论 ${evidenceGate.conclusion}（证据 ${evidenceGate.evidence.length} 条）`
          : `证据门未通过（${evidenceGate.mode}）：结论 ${evidenceGate.conclusion} 有 ${evidenceGate.violations.length} 条违规（${evidenceGate.violations
              .map((item) => item.rule)
              .join('、')}）`;
      if (evidenceGate.verdict === 'fail' && evidenceGate.mode === 'enforce') {
        status = 'error';
        error = {
          code: 'EVIDENCE_GATE_UNMET',
          message: `${EVIDENCE_GATE_UNMET_MESSAGE}（结论 ${evidenceGate.conclusion}）`,
          detail: { violations: evidenceGate.violations },
        };
      }
    }

    const diagnostics: RunDiagnostics = {
      playwrightCliPath: stored.run.diagnostics.playwrightCliPath || this.playwrightCliPath,
      command: outcome.command,
      specPath: outcome.specPath,
      reportPath: outcome.reportPath,
      workspaceDir: stored.workspaceDir,
      warnings: [
        ...stored.run.diagnostics.warnings,
        ...outcome.warnings,
        ...(budgetWarning === null ? [] : [budgetWarning]),
        ...shardWarnings,
        ...(evidenceGateWarning === null ? [] : [evidenceGateWarning]),
      ],
      // 证据门结论随运行一并落库（唯一载体，read 侧摘出来做 run.evidenceGate）
      ...(evidenceGate === undefined ? {} : { evidenceGate }),
      // 预检结论是建 run 时写进 diagnostics 的，finalize 重建 diagnostics 时必须带上，否则会丢
      ...(stored.run.diagnostics.preflight === undefined ? {} : { preflight: stored.run.diagnostics.preflight }),
    };

    const baselineMode = stored.run.options.updateSnapshots ?? 'none';
    /**
     * P0-2（plan §5 N1 / §6.3）：归因两维入库。
     * 口径：
     * - 逐项归因只给**失败项**（通过项不落字段，与 diagnosis 同规矩）；
     * - 运行级归因是对失败项的归纳（主维度取多数），没有失败项 → 不发射该字段；
     * - 两级与终态同事务写入，保证「回读到的 run.attribution」与「items[].attribution」同源同批，
     *   不会出现「run 说通道、item 说时序」这种时序错位。
     * 证据缺口会让归因落成 unknown + 「证据不足」——这是刻意的：
     * 宁可明说证据不足，也不编一个看起来合理的维度。
     */
    // P0-2 补口（t40 / 评审 F1）：finalize 路径必须把**已采到的证据**传进去，
    // 否则矩阵/直连对照永远进不了归因（三条通道规则在生产永不命中）。
    // t48 / H1 后已采到的证据（都经 attributionSourcesForRun 汇入）：
    // (a) 本 run 的 contrastMatrix（若 probe 先跑过）→ 通道对照 + 探针采到的业务请求数 / DOM 变化；
    // (b) 重复执行结果由 attributeRunItem 内部从 attempts 序列派生（diagnosis.ts attributeRunItem）；
    // (c) 由 run.preflight 的 browser 矩阵派生的直连对照。
    // 仍未采到的（预检未探测 / probe 未跑）→ 显式留空（null），note 据此列出缺项，绝不用 0/false 冒充。
    // 注意：preflight 是**服务层投影**（落库载体在 diagnostics 里），stored.run 上没有；
    // 先投影再取来源，否则直连对照永远进不了归因（这正是 F1 的坑）。
    const attributionSources = attributionSourcesForRun(this.projectRunEnhancements(stored.run));
    const attributedItems = withRunItemAttribution(outcome.items, attributionSources);
    const runAttribution = aggregateRunAttribution(attributedItems);
    withTransaction(this.db, () => {
      runRepo.insertRunItems(this.db, runId, attributedItems);
      runRepo.insertArtifacts(this.db, runId, outcome.artifacts);
      // v3（plan §4.4）：基线变更与终态同事务入库，避免「运行成了但变更没记」
      insertBaselineChanges(this.db, runId, baselineMode, outcome.baselineChanges);
      runRepo.finishRun(this.db, runId, {
        status,
        finishedAt: isoNow(),
        exitCode: outcome.exitCode,
        stats: outcome.stats,
        error,
        environment: outcome.environment ?? undefined,
        diagnostics,
        ...(shards === null ? {} : { shards }),
        ...(mergedPartial ? { mergedPartial: true } : {}),
        ...(runAttribution === undefined ? {} : { attribution: runAttribution }),
        ...(outcome.sessionStorageInjected === null ? {} : { sessionStorageInjected: outcome.sessionStorageInjected }),
      });
    });

    if (outcome.baselineChanges.length > 0) {
      writeAudit(this.db, {
        actor: 'system',
        action: 'run.baseline-change',
        target: runId,
        detail: {
          mode: baselineMode,
          files: outcome.baselineChanges.length,
          paths: outcome.baselineChanges.slice(0, 10).map((item) => item.path),
        },
      });
    }

    this.active.delete(runId);
    const run = runRepo.getRunById(this.db, runId);
    if (run) this.bus.publish(runId, 'run.updated', this.projectRunEnhancements(run));
    this.log(`[runs] 运行结束 ${runId} status=${status}`);
    this.pump();
  }

  /** 不经引擎直接落终态（排队取消 / 强停收尾） */
  private finalizeTerminal(
    runId: string,
    patch: { status: RunStatus; error: RunError | null; stats: RunStats; exitCode: number | null; warnings: string[] },
  ): void {
    if (this.closed) return;
    const stored = runRepo.getStoredRun(this.db, runId);
    if (!stored) return;
    const state = this.active.get(runId);
    if (state) {
      state.finalized = true;
      if (state.graceTimer) clearTimeout(state.graceTimer);
    }
    this.active.delete(runId);
    withTransaction(this.db, () => {
      runRepo.finishRun(this.db, runId, {
        status: patch.status,
        finishedAt: isoNow(),
        exitCode: patch.exitCode,
        stats: patch.stats,
        error: patch.error,
        diagnostics: { ...stored.run.diagnostics, warnings: [...stored.run.diagnostics.warnings, ...patch.warnings] },
      });
    });
    const run = runRepo.getRunById(this.db, runId);
    if (run) this.bus.publish(runId, 'run.updated', this.projectRunEnhancements(run));
    this.log(`[runs] 运行结束 ${runId} status=${patch.status}（无引擎收尾）`);
    this.pump();
  }

  /** 进程退出：中止活动运行并解绑引擎（状态由下次启动的 recover 收尾） */
  shutdown(): void {
    this.closed = true;
    for (const [runId, state] of this.active) {
      state.controller.abort();
      if (this.engine.engine) void Promise.resolve(this.engine.engine.cancel(runId)).catch(() => undefined);
      if (state.graceTimer) clearTimeout(state.graceTimer);
    }
    this.active.clear();
    this.bus.clear();
  }
}

function mergeStats(a: RunStats, b: RunStats): RunStats {  return {
    expected: a.expected + b.expected,
    unexpected: a.unexpected + b.unexpected,
    flaky: a.flaky + b.flaky,
    skipped: a.skipped + b.skipped,
    durationMs: a.durationMs + b.durationMs,
  };
}

function assertIfWithin(root: string, candidate: string): string | null {
  return isWithinRoot(root, candidate) ? candidate : null;
}

function arrayOfStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** 从 automation 抛出的错误里取出机器可读 code（AutomationError 与 api-contract 同名） */
function adapterErrorOf(error: unknown): { code: string; message: string } {
  const record = typeof error === 'object' && error !== null ? (error as Record<string, unknown>) : null;
  const rawCode = record?.['code'];
  const message =
    (typeof record?.['message'] === 'string' && record['message'] !== '' && record['message']) ||
    (error instanceof Error ? error.message : String(error));
  return {
    code: typeof rawCode === 'string' && rawCode !== '' ? rawCode : 'ENGINE_ERROR',
    message,
  };
}

/** 运行级错误文案里限制单个成员消息长度，避免把整段堆栈塞进 message（详情在 error.detail.cases） */
function clipMessage(message: string, maxLength = 300): string {
  const singleLine = message.replace(/\s+/g, ' ').trim();
  return singleLine.length <= maxLength ? singleLine : `${singleLine.slice(0, maxLength)}…`;
}

/** 把工作区内的文件登记为产物（只读一次、大小/哈希写实，不伪造） */
export function fileArtifact(
  kind: ArtifactKind,
  absolutePath: string,
  runWorkspace: string,
  itemKey: string | null,
): ArtifactInsert | null {
  try {
    const stat = statSync(absolutePath);
    if (!stat.isFile()) return null;
    const relPath = toRelativePosix(runWorkspace, absolutePath);
    return {
      id: newId('artifact'),
      itemKey,
      kind,
      relPath,
      fileName: basename(relPath),
      sizeBytes: stat.size,
      sha256: sha256Hex(readFileSync(absolutePath)),
      contentType: ARTIFACT_CONTENT_TYPES[kind],
      createdAt: isoNow(),
    };
  } catch {
    return null;
  }
}
