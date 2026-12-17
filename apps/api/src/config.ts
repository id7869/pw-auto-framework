/**
 * 运行时配置（环境变量，见 docs/architecture.md §7）。
 * 纪律：全部有默认值；非法值立即失败并给出中文指引（不允许静默降级）。
 */

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSERS, DEFAULT_MCP_CAPS, MCP_CAPS, type BrowserName, type McpCap } from '@pw-auto/contracts';
import { FACT_TTL_DAYS_DEFAULT, FACT_TTL_DAYS_MAX, FACT_TTL_DAYS_MIN } from './services/facts.ts';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const BODY_LIMIT_BYTES = 1024 * 1024;
export const QUEUE_LIMIT = 32;
export const MCP_MAX_SESSIONS = 2;

export interface AppConfig {
  repoRoot: string;
  dataDir: string;
  staticDir: string | null;
  bindHost: string;
  port: number;
  corsOrigins: string[];
  runTimeoutMs: number;
  caseTimeoutMs: number;
  maxConcurrentRuns: number;
  browser: BrowserName;
  headed: boolean;
  keepRuns: number;
  enableUnsafeTools: boolean;
  logLevel: LogLevel;
  queueLimit: number;
  /** v2：MCP 会话上限（PW_MCP_MAX_SESSIONS，默认 2） */
  mcpMaxSessions: number;
  /** v2：MCP 默认能力组（PW_MCP_DEFAULT_CAPS；缺省 = testing/storage/network） */
  mcpDefaultCaps: McpCap[];
  /**
   * v2：run 级「非受信配置」开关（PW_ENABLE_UNTRUSTED_CONFIG），默认关闭。
   *
   * 作用域**只覆盖**生成的 playwright.config 里的 webServer / globalSetup / globalTeardown
   * （可拉起任意宿主进程），由 packages/automation 读取同名 env 生效。
   * case.config 的 use / projects 是普通官方测试配置（键受 contracts 白名单约束），**不受此开关影响**。
   */
  enableUntrustedConfig: boolean;
  /**
   * v2：是否向官方 CLI 探测「实际命令集」（PW_CLI_DISCOVERY，默认关闭）。
   * 探测在首次请求时执行一次并进程内缓存（不重复 spawn）。
   */
  cliDiscovery: boolean;
  bodyLimitBytes: number;
  nlMaxLines: number;
  nlMaxChars: number;
  nlMaxSteps: number;
  nlGenerationTimeoutMs: number;
  nlLeaseTimeoutMs: number;
  nlRuleFallbackEnabled: boolean;
  /** v4：是否允许 API 接管本机真实浏览器（CLI attach / CDP 抓取） */
  /** v4 M11：全局登录态总开关（PW_AUTH_ENABLED=0 → 关闭所有 auth 能力与注入，用于回滚） */
  authEnabled: boolean;
  authAllowLocalBrowser: boolean;
  /** v4：本机浏览器 CDP 端点默认值（PW_AUTH_CDP_ENDPOINT） */
  authCdpEndpoint: string;
  /** v4：登录态过期策略（block = 建 run 时拒绝；warn = 允许但告警） */
  authExpiryPolicy: 'block' | 'warn';
  /** v4：抓取产物（<workDir>/.playwright-cli/*.json）保留时长 */
  authCaptureTtlMs: number;
  /**
   * v5：sessionStorage 侧路种子的全局注入开关（PW_AUTH_SESSION_STORAGE=0 → 全局不注入）。
   * 只关**注入**，不关采集/展示（便于线上快速止血，同时保留可观测性）。
   */
  authSessionStorageEnabled: boolean;
  /** P1（plan §4.9）：事实基线 Fact Base 的 TTL（天）；0 = 永不过期（仅调试） */
  factTtlDays: number;
}

export const AUTH_EXPIRY_POLICIES = ['block', 'warn'] as const;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** 从模块位置向上查找 `pnpm-workspace.yaml`：源码直跑与 dist 运行深度一致，均可命中 */
export function findRepoRoot(startDir?: string): string {
  let current = startDir ?? dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  // 兜底：工作目录（e2e 与 dev 均从仓库内的目录启动）
  let cwd = process.cwd();
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(cwd, 'pnpm-workspace.yaml'))) return cwd;
    const parent = dirname(cwd);
    if (parent === cwd) break;
    cwd = parent;
  }
  throw new ConfigError('无法定位仓库根（未找到 pnpm-workspace.yaml），请设置 PW_DATA_DIR 为绝对路径');
}

function readInt(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} 必须是 ${min}..${max} 的整数，当前值：${raw}`);
  }
  return value;
}

function readAuthExpiryPolicy(env: NodeJS.ProcessEnv): 'block' | 'warn' {
  const raw = env['PW_AUTH_EXPIRY_POLICY'];
  if (raw === undefined || raw.trim() === '') return 'block';
  if (raw === 'block' || raw === 'warn') return raw;
  throw new ConfigError(`PW_AUTH_EXPIRY_POLICY 只接受 block/warn，当前值：${raw}`);
}

function readBool01(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (raw === '1' || raw === 'true') return true;
  if (raw === '0' || raw === 'false') return false;
  throw new ConfigError(`${name} 只接受 0/1，当前值：${raw}`);
}

/** 官方 MCP 能力组（逗号分隔）；非法值立即失败，不静默降级 */
function readMcpCaps(env: NodeJS.ProcessEnv): McpCap[] {
  const raw = env['PW_MCP_DEFAULT_CAPS'];
  if (raw === undefined || raw.trim() === '') return [...DEFAULT_MCP_CAPS];
  const items = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  if (items.length === 0) {
    throw new ConfigError(`PW_MCP_DEFAULT_CAPS 不能为空（留空即用默认值 ${DEFAULT_MCP_CAPS.join(',')}），当前值：${raw}`);
  }
  const invalid = items.filter((item) => !(MCP_CAPS as readonly string[]).includes(item));
  if (invalid.length > 0) {
    throw new ConfigError(`PW_MCP_DEFAULT_CAPS 只接受官方能力组 ${MCP_CAPS.join('/')}，非法值：${invalid.join(',')}`);
  }
  const caps: McpCap[] = [];
  for (const item of items as McpCap[]) if (!caps.includes(item)) caps.push(item);
  return caps;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const repoRoot = env['PW_REPO_ROOT'] ? resolve(env['PW_REPO_ROOT']) : findRepoRoot();
  const dataDir = env['PW_DATA_DIR'] ? resolve(env['PW_DATA_DIR']) : join(repoRoot, '.data');
  const staticDirRaw = env['PW_STATIC_DIR'];
  const staticDir = staticDirRaw && staticDirRaw.trim() !== '' ? resolve(staticDirRaw) : null;

  const port = readInt(env, 'PW_PORT', 8787, 1, 65535);
  const browser = (env['PW_BROWSER'] ?? 'chromium') as BrowserName;
  if (!(BROWSERS as readonly string[]).includes(browser)) {
    throw new ConfigError(`PW_BROWSER 只接受官方 5 个取值：${BROWSERS.join(' / ')}，当前值：${browser}`);
  }

  const logLevelRaw = (env['PW_LOG_LEVEL'] ?? 'info') as LogLevel;
  if (!(LOG_LEVELS as readonly string[]).includes(logLevelRaw)) {
    throw new ConfigError(`PW_LOG_LEVEL 只接受 debug/info/warn/error，当前值：${logLevelRaw}`);
  }

  const corsOrigins = (env['PW_CORS_ORIGINS'] ?? 'http://127.0.0.1:5173,http://localhost:5173')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  return {
    repoRoot,
    dataDir,
    staticDir,
    bindHost: env['PW_BIND_HOST'] ?? '127.0.0.1',
    port,
    corsOrigins,
    runTimeoutMs: readInt(env, 'PW_RUN_TIMEOUT_MS', 600000, 5000, 86_400_000),
    caseTimeoutMs: readInt(env, 'PW_CASE_TIMEOUT_MS', 60000, 1000, 3_600_000),
    maxConcurrentRuns: readInt(env, 'PW_MAX_CONCURRENT_RUNS', 1, 1, 2),
    browser,
    headed: readBool01(env, 'PW_HEADED', false),
    keepRuns: readInt(env, 'PW_KEEP_RUNS', 50, 5, 100_000),
    enableUnsafeTools: readBool01(env, 'PW_ENABLE_UNSAFE_TOOLS', false),
    logLevel: logLevelRaw,
    queueLimit: QUEUE_LIMIT,
    mcpMaxSessions: readInt(env, 'PW_MCP_MAX_SESSIONS', MCP_MAX_SESSIONS, 1, 10),
    mcpDefaultCaps: readMcpCaps(env),
    // v2：只影响 run 级 webServer/globalSetup/globalTeardown 透传（case.config 不设门禁）
    enableUntrustedConfig: readBool01(env, 'PW_ENABLE_UNTRUSTED_CONFIG', false),
    cliDiscovery: readBool01(env, 'PW_CLI_DISCOVERY', false),
    bodyLimitBytes: BODY_LIMIT_BYTES,
    nlMaxLines: readInt(env, 'PW_NL_MAX_LINES', 200, 1, 1000),
    nlMaxChars: readInt(env, 'PW_NL_MAX_CHARS', 20000, 100, 200000),
    nlMaxSteps: readInt(env, 'PW_NL_MAX_STEPS', 200, 1, 500),
    nlGenerationTimeoutMs: readInt(env, 'PW_NL_GENERATION_TIMEOUT_MS', 900000, 5000, 3_600_000),
    nlLeaseTimeoutMs: readInt(env, 'PW_NL_LEASE_TIMEOUT_MS', 120000, 5000, 600000),
    nlRuleFallbackEnabled: readBool01(env, 'PW_ENABLE_NL_RULE_FALLBACK', false),
    authEnabled: readBool01(env, 'PW_AUTH_ENABLED', true),
    authAllowLocalBrowser: readBool01(env, 'PW_AUTH_ALLOW_LOCAL_BROWSER', false),
    authCdpEndpoint: (env['PW_AUTH_CDP_ENDPOINT'] ?? 'http://127.0.0.1:9222').trim(),
    authExpiryPolicy: readAuthExpiryPolicy(env),
    authCaptureTtlMs: readInt(env, 'PW_AUTH_CAPTURE_TTL_MS', 600000, 1000, 86_400_000),
    // v5：只关注入（采集/展示照旧）；PW_AUTH_ENABLED=0 时行为完全回到 v4
    authSessionStorageEnabled: readBool01(env, 'PW_AUTH_SESSION_STORAGE', true),
    // P1（plan §4.9）：事实基线过期判定只有两条依据之一就是 TTL，缺省 7 天（PW_FACT_TTL_DAYS 可配）
    factTtlDays: readInt(env, 'PW_FACT_TTL_DAYS', FACT_TTL_DAYS_DEFAULT, FACT_TTL_DAYS_MIN, FACT_TTL_DAYS_MAX),
  };
}
