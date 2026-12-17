/**
 * 服务容器装配（应用启动唯一入口）：打开数据库、装载引擎与官方能力适配面、构造各 service。
 *
 * 可注入点（单测用）：
 * - `engine`：fake ExecutionEngine（避免真实子进程/浏览器）；
 * - `surfaces`：fake Agent/MCP/CLI 适配面（验证 501/403 之外的成功路径）；
 * - `config`：临时目录与并发/超时设置。
 */

import type { DatabaseSync } from 'node:sqlite';
import type { ContrastProbeExecutor, ExecutionEngine } from '@pw-auto/automation';
import type { BrowserChannelProbe } from './preflight.ts';
import type { SurfaceBundle } from '@pw-auto/contracts';
import type { AppConfig } from '../config.ts';
import { closeDatabase, checkDatabase, openDatabase } from '../db/database.ts';
import { bootstrapEngine, type EngineHandle } from '../engine.ts';
import { probePlaywrightVersion, resolvePlaywrightCliPath, type PlaywrightVersionInfo } from '../official.ts';
import { markStaleMcpSessions } from '../repositories/mcp.ts';
import { loadSurfaces } from '../surfaces.ts';
import { AgentService } from './agents.ts';
import { AuthService } from './auth.ts';
import { SystemService } from './systems.ts';
import { CaseService } from './cases.ts';
import { CliService } from './cli.ts';
import { DatasetService } from './datasets.ts';
import { FactsService } from './facts.ts';
import { FlakyService } from './flaky.ts';
import { McpService } from './mcp.ts';
import { NlGenerationService } from './nl-generations.ts';
import { NlService } from './nl.ts';
import { BaselineService, ComparisonService } from './regression.ts';
import { RunService } from './runs.ts';
import { createEnvContrastProbe, type ContrastProbeFactory } from './contrast-probe-playwright.ts';
import { createEnvResolveProbe } from './resolve-probe-playwright.ts';
import { RESOLVE_CACHE_TTL_MS, ResolveCheckCache } from './resolve-cache.ts';
import type { ResolveProbe } from './resolve-check.ts';
import { SemanticService } from './semantics.ts';
import type { ShardMergeExecutor } from './shard-merge.ts';
import { SuiteService } from './suites.ts';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type Logger = (level: LogLevel, message: string) => void;

export const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createConsoleLogger(minLevel: LogLevel): Logger {
  return (level, message) => {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;
    const line = `[pw-auto-api][${level}] ${message}`;
    if (level === 'error' || level === 'warn') console.error(line);
    else console.log(line);
  };
}

export type SilentLogger = Logger;

export interface AppServices {
  config: AppConfig;
  db: DatabaseSync;
  engine: EngineHandle;
  surfaces: SurfaceBundle;
  logger: Logger;
  /** 启动时探测的官方 CLI 版本信息（meta 只读缓存，不重复 spawn） */
  playwrightInfo: PlaywrightVersionInfo;
  /** P1（plan §4.9）：事实基线 Fact Base */
  facts: FactsService;
  /** P1（plan §4.8）：flaky 台账与预算 */
  flaky: FlakyService;
  cases: CaseService;
  datasets: DatasetService;
  suites: SuiteService;
  runs: RunService;
  baselines: BaselineService;
  comparisons: ComparisonService;
  agents: AgentService;
  mcp: McpService;
  cli: CliService;
  /** v4：被测系统与登录态 */
  systems: SystemService;
  auth: AuthService;
  /** NL 用例（R6） */
  nl: NlService;
  nlGenerations: NlGenerationService;
  /** v5：业务语义（多步骤组合复用） */
  semantics: SemanticService;
  healthCheck(): 'ok' | 'error';
}

export interface CreateServicesOptions {
  config: AppConfig;
  /** 显式注入引擎（null 表示不可用）；undefined 表示按 automation 包装配 */
  engine?: ExecutionEngine | null | undefined;
  /** 显式注入官方能力适配面；undefined 表示按 automation 包发现 */
  surfaces?: SurfaceBundle | undefined;
  logger?: Logger | undefined;
  /** 覆盖官方 CLI 路径（测试注入无效路径以验证 fallback 语义） */
  playwrightCliPath?: string | undefined;
  /**
   * v3/t13：定位预检探针（plan §4.1）。缺省按环境装配：
   * 默认 = 官方 locator 探针（健康即用）；PW_RESOLVE_CHECK_BROWSER=0 → 不可用探针（预检跳过、不阻断）。
   * 单测注入 FakeProbe / 假启动器即可端到端验证，无需真浏览器。
   */
  resolveProbe?: ResolveProbe | undefined;
  /** t13：预检结果缓存（缺省按 PW_RESOLVE_CHECK_CACHE_TTL_MS 装配，10 分钟） */
  resolveCache?: ResolveCheckCache | undefined;
  /** P1（plan §4.6）：分片合并执行器（缺省走 automation；单测注入 fake） */
  mergeExecutor?: ShardMergeExecutor | undefined;
  /**
   * P1-2（plan §5 N2）：通道探针执行器。
   * t36：缺省接入真实 Playwright 执行器工厂（懒启动，装配期不碰浏览器）；
   * PW_CONTRAST_PROBE=off → 不接（POST /probe 仍 501，原因明确、不伪造矩阵）。
   * 单测可注入假执行器（两参函数）或假工厂，行为不变。
   */
  contrastProbe?: ContrastProbeExecutor | ContrastProbeFactory | undefined;
  /** P1-3 余项（t29）：预检 browser 腿探针（缺省用生产探针，PW_PREFLIGHT_BROWSER=1 才真探） */
  preflightBrowserProbe?: BrowserChannelProbe | undefined;
}

export interface ServicesHandle {
  services: AppServices;
  close(): Promise<void>;
}

/**
 * PW_RESOLVE_CHECK_CACHE_TTL_MS：预检缓存存活时间（缺省 10 分钟；0 = 关闭缓存）。
 * 非法值不静默降级成 0（那等于悄悄关掉缓存），统一回落缺省。
 */
function resolveCacheTtlFromEnv(): number {
  const raw = (process.env.PW_RESOLVE_CHECK_CACHE_TTL_MS ?? '').trim();
  if (raw === '') return RESOLVE_CACHE_TTL_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : RESOLVE_CACHE_TTL_MS;
}

export function createServices(options: CreateServicesOptions): ServicesHandle {
  const { config } = options;
  const logger = options.logger ?? createConsoleLogger(config.logLevel);
  const db = openDatabase(config.dataDir);

  // 启动时探测并缓存官方 CLI 版本（真实 `node <cli.js> --version`；失败才回退常量并标注来源）
  const playwrightInfo = probePlaywrightVersion(options.playwrightCliPath ?? resolvePlaywrightCliPath());
  if (playwrightInfo.source === 'cli') {
    logger('info', `官方 Playwright 版本：${playwrightInfo.version}（来自 ${playwrightInfo.cliPath}）`);
  } else {
    logger('warn', `官方 Playwright 版本探测失败，回退常量 ${playwrightInfo.version}：${playwrightInfo.error ?? '未知原因'}`);
  }

  const engine: EngineHandle =
    options.engine === undefined
      ? bootstrapEngine()
      : options.engine === null
        ? { engine: null, reason: '测试注入：执行引擎不可用' }
        : { engine: options.engine, reason: null };
  if (engine.engine === null && engine.reason) logger('warn', engine.reason);

  const surfaces =
    options.surfaces ??
    loadSurfaces({ repoRoot: config.repoRoot, dataDir: config.dataDir, enableUnsafeTools: config.enableUnsafeTools });
  for (const [name, reason] of Object.entries(surfaces.reasons)) {
    logger('warn', `官方能力 ${name} 不可用：${reason}`);
  }

  if (config.enableUntrustedConfig) {
    logger(
      'warn',
      'PW_ENABLE_UNTRUSTED_CONFIG=1：run 级 webServer/globalSetup/globalTeardown 将透传进生成的 playwright.config（case.config 不受影响）',
    );
  }

  const nl = new NlService({ db, config, engine });
  // v5：语义服务只依赖 db/engine/nl（生成任务由 NlGenerationService 的 *ForTarget 承担，避免构造环）
  const semantics = new SemanticService({ db, engine, nl });
  // v2：case.config 的 use/projects 属普通官方测试配置（键由 contracts 白名单约束），默认即可用；
  // PW_ENABLE_UNTRUSTED_CONFIG 只作用于 run 级 webServer/globalSetup/globalTeardown。
  const resolveProbe = options.resolveProbe ?? createEnvResolveProbe();
  const resolveCache = options.resolveCache ?? new ResolveCheckCache({ ttlMs: resolveCacheTtlFromEnv() });
  const cases = new CaseService({ db, engine, nl, resolveProbe, resolveCache });
  const datasets = new DatasetService(db);
  const suites = new SuiteService(db);

  // v4：系统/登录态服务。runs 依赖 auth，auth 又要查询“正在跑的 run 占用了哪些档案”，
  // 因此用一个可变持有者打破构造顺序（运行期才解引用，绝不会在构造期间调用）。
  const runsHolder: { current: RunService | null } = { current: null };
  const systems = new SystemService({ db });
  // P1（plan §4.9 / §4.8）：事实基线（落库 + 落盘）与 flaky 台账（只读聚合）
  const facts = new FactsService({ db, dataDir: config.dataDir, ttlDays: config.factTtlDays });
  const flaky = new FlakyService({ db });
  const cli = new CliService({
    db,
    surfaces,
    dataDir: config.dataDir,
    enableUnsafeTools: config.enableUnsafeTools,
    authAllowLocalBrowser: config.authAllowLocalBrowser,
    cliDiscovery: config.cliDiscovery,
    log: (message) => logger('info', message),
  });
  const auth = new AuthService({
    db,
    config,
    engine,
    cli,
    activeProfileIds: () => runsHolder.current?.activeAuthProfileIds() ?? new Set<string>(),
    log: (message) => logger('info', message),
  });

  // t36：通道矩阵探针缺省接入真实执行器（工厂形态：每次矩阵按 run 的 plan 现造执行器）。
  const contrastProbe = options.contrastProbe ?? createEnvContrastProbe();
  if (contrastProbe === undefined && options.contrastProbe === undefined) {
    logger('warn', 'PW_CONTRAST_PROBE 已关闭：通道矩阵探针不接入，POST /runs/{id}/probe 将返回 501（不伪造矩阵）');
  }

  const runs = new RunService({
    db,
    nl,
    auth,
    facts,
    flaky,
    ...(options.mergeExecutor === undefined ? {} : { mergeExecutor: options.mergeExecutor }),
    ...(contrastProbe === undefined ? {} : { contrastProbe }),
    ...(options.preflightBrowserProbe === undefined ? {} : { preflightBrowserProbe: options.preflightBrowserProbe }),
    engine,
    config: {
      dataDir: config.dataDir,
      runTimeoutMs: config.runTimeoutMs,
      caseTimeoutMs: config.caseTimeoutMs,
      maxConcurrentRuns: config.maxConcurrentRuns,
      keepRuns: config.keepRuns,
      queueLimit: config.queueLimit,
      browser: config.browser,
      headed: config.headed,
      authSessionStorageEnabled: config.authSessionStorageEnabled,
    },
    log: (message) => logger('info', message),
  });
  runsHolder.current = runs;
  const baselines = new BaselineService(db);
  const comparisons = new ComparisonService(db);
  const agents = new AgentService({
    db,
    repoRoot: config.repoRoot,
    surfaces,
    log: (message) => logger('info', message),
  });
  const mcp = new McpService({
    db,
    surfaces,
    dataDir: config.dataDir,
    enableUnsafeTools: config.enableUnsafeTools,
    maxSessions: config.mcpMaxSessions,
    defaultCaps: config.mcpDefaultCaps,
    log: (message) => logger('info', message),
  });
  runs.recover();
  const nlGenerations = new NlGenerationService({ db, config, nl });
  const nlRecovery = nlGenerations.recover();
  if (nlRecovery.failed > 0 || nlRecovery.requeued > 0) {
    logger(
      'warn',
      `启动恢复：NL 生成任务 ${nlRecovery.failed} 个置为 failed，${nlRecovery.requeued} 个租约过期回 queued`,
    );
  }
  const staleSessions = markStaleMcpSessions(db, new Date().toISOString());
  if (staleSessions > 0) logger('warn', `启动恢复：${staleSessions} 个 MCP 会话已置为 error(RUN_INTERRUPTED)`);

  const services: AppServices = {
    config,
    db,
    engine,
    surfaces,
    logger,
    playwrightInfo,
    facts,
    flaky,
    cases,
    datasets,
    suites,
    runs,
    baselines,
    comparisons,
    agents,
    mcp,
    cli,
    systems,
    auth,
    nl,
    nlGenerations,
    semantics,
    healthCheck: () => (checkDatabase(db) ? 'ok' : 'error'),
  };

  return {
    services,
    close: async () => {
      runs.shutdown();
      try {
        // 官方引擎可选：强杀登记的子进程/浏览器（Windows 下 taskkill /F /T）
        await engine.engine?.shutdown?.();
      } catch (error) {
        logger('warn', `执行引擎关闭失败：${error instanceof Error ? error.message : String(error)}`);
      }
      closeDatabase(db);
    },
  };
}
