/**
 * 登录态服务（v4）：档案上传/抓取/校验/删除/状态、系统级设置、运行时解析与 setup 预登录。
 *
 * 纪律（docs/research/auth-spike.md）：
 * - 对外只回元数据（profile 摘要），**禁止**回 cookie 值/存档内容/绝对路径；
 * - state 注入只发生在业务运行（automation 负责写项目级 use）；setup 是独立一次跑批，不用 dependencies；
 * - 抓取能力边界：cdp 可带 IndexedDB；cli/mcp 恒 false（官方 state-save / 扩展都不读 IndexedDB）。
 */

import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  AUTH_LIMITS,
  AUTH_SESSION_STORAGE_EMPTY_MESSAGE,
  authSessionOriginMismatchMessage,
  clampAuthSessionNotice,
  authSourceAllowsIndexedDB,
  type AuthProfileSource,
  type AuthProfileSummary,
  type AuthSettings,
  type AuthStatus,
  type AuthStatusResponse,
  type CaptureAuthProfileRequest,
  type CaptureAuthProfileResponse,
  type Page,
  type PaginationQuery,
  type PutAuthSettingsRequest,
  type RunAuthSnapshot,
  type UploadSessionStorageSeed,
  matchesSystemDomain,
  type StorageState,
  type UploadAuthProfileRequest,
  type VerifyAuthProfileResponse,
} from '@pw-auto/contracts';
import {
  buildSessionSeedFromOrigins,
  buildAuthSetupSpec,
  captureStorageStateFromCdp,
  checkStorageStateFile,
  isAutomationError,
  readSessionSeed,
  readSessionSeedSync,
  removeSessionSeed,
  sessionSeedMetaOf,
  sessionSeedOriginsInDomains,
  sessionSeedPathFor,
  verifyStorageState,
  writeSessionSeed,
  writeSessionSeedSync,
  type SessionStorageSeed,
} from '@pw-auto/automation';
import type { AppConfig } from '../config.ts';
import type { EngineHandle } from '../engine.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { ensureDir } from '../paths.ts';
import { withSetupLock } from './setup-lock.ts';
import { writeAudit } from '../repositories/audit.ts';
import {
  clearAuthProfileRefs,
  countAuthProfiles,
  deleteAuthProfile,
  getAuthProfileRecord,
  getAuthSettings,
  insertAuthProfile,
  listAuthProfiles,
  markAuthProfileVerified,
  putAuthSettings,
  replaceAuthProfileState,
  requireAuthProfileRecord,
  type AuthSettingsInput,
} from '../repositories/auth-profiles.ts';
import { getCaseById } from '../repositories/cases.ts';
import * as datasetRepo from '../repositories/datasets.ts';
import { listEnabledSystems, requireSystem } from '../repositories/systems.ts';
import { isoNow, sha256Hex } from '../utils.ts';
import type { CliService } from './cli.ts';
import { expandSemanticStepsForHost } from './semantic-closure.ts';

const PROFILES_DIR = 'auth-profiles';
const SETUP_FILE_PREFIX = 'setup-';
const EXPIRING_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * 抓取注入点（测试/离线抓取用；缺省走真实 CDP/CLI）。
 * v5：可返回 `{ state, seed }` 以模拟 CDP 同时采集 sessionStorage；返回 StorageState 时视为无 sidecar。
 */
export type CaptureStateHook = (target: {
  method: 'cdp' | 'cli';
  endpoint?: string;
  indexedDB: boolean;
  /** v5：采集白名单（= system.domains）；缺省/空 = 不过滤 */
  allowedDomains?: readonly string[];
}) => Promise<StorageState | { state: StorageState; seed?: SessionStorageSeed | null }>;

export interface AuthServiceDeps {
  db: DatabaseSync;
  /** 覆盖抓取实现（单测注入；生产不传） */
  captureState?: CaptureStateHook;
  config: AppConfig;
  engine: EngineHandle;
  cli: CliService;
  /** 正在运行且注入过某档案的 run（删除时判 AUTH_PROFILE_IN_USE） */
  activeProfileIds?: () => ReadonlySet<string>;
  log: (message: string) => void;
}

/**
 * v5：sidecar 元数据（对外只回 origins/条数/字节/capturedAt，**绝不回 value**）。
 * present=false 时其余字段为空值。
 */
export interface SessionSeedMeta {
  present: boolean;
  origins: string[];
  bytes: number;
  capturedAt: string | null;
  /** 内部展示用（item 总数）；不进契约摘要 */
  itemCount: number;
}

const EMPTY_SEED_META: SessionSeedMeta = { present: false, origins: [], bytes: 0, capturedAt: null, itemCount: 0 };

export type AuthPlan =
  | { mode: 'none'; reason: string; systemId: string | null }
  | {
      mode: 'state';
      profileId: string;
      statePath: string;
      systemId: string | null;
      snapshot: RunAuthSnapshot;
      /** v5：档案 sidecar 的派生路径（文件可能不存在 → 运行期闸门再判） */
      sessionSeedPath: string;
    }
  | {
      mode: 'setup';
      systemId: string;
      loginCaseId: string;
      statePath: string;
      snapshot: RunAuthSnapshot;
      /** v5：setup 策略 sidecar 的派生路径 */
      sessionSeedPath: string;
    };

/** 运行快照里与登录态相关的用例字段（repositories/runs.ts 的 RunCaseSnapshot 子集） */
export interface CaseAuthInput {
  caseId: string;
  steps: unknown;
  systemId?: string | null | undefined;
  authMode?: 'inherit' | 'none' | undefined;
  authProfileId?: string | null | undefined;
}

interface RunnerWithAuthSetup {
  runAuthSetup(request: {
    workspaceDir: string;
    setupDir?: string;
    setupSource: string;
    statePath: string;
    sessionStoragePath?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    statePath: string;
    sessionStorage?: { path: string; bytes: number; origins: string[] } | null;
    warnings?: string[];
    /** v4 R6b：setup 内部产物（跑完即删，不留在工作区） */
    specPath?: string;
    configPath?: string;
    reportPath?: string;
    error?: { code: string; message: string };
  }>;
}

function channelOf(browser: AppConfig['browser']): 'chrome' | 'msedge' | undefined {
  if (browser === 'chrome') return 'chrome';
  if (browser === 'msedge') return 'msedge';
  return undefined;
}

/** 最小正 cookie 过期时间（秒 → ISO）；无过期 cookie 返回 null */
function expiresAtOf(state: StorageState): string | null {
  let min: number | null = null;
  for (const cookie of state.cookies) {
    const expires = (cookie as { expires?: unknown }).expires;
    if (typeof expires !== 'number' || !Number.isFinite(expires) || expires <= 0) continue;
    if (min === null || expires < min) min = expires;
  }
  return min === null ? null : new Date(min * 1000).toISOString();
}

function domainsOf(state: StorageState): string[] {
  const set = new Set<string>();
  for (const cookie of state.cookies) {
    const domain = String((cookie as { domain?: unknown }).domain ?? '').trim().toLowerCase();
    if (domain !== '') set.add(domain.replace(/^\./, ''));
  }
  return [...set].sort();
}

function originsOf(state: StorageState): string[] {
  const set = new Set<string>();
  for (const origin of state.origins) {
    const value = String((origin as { origin?: unknown }).origin ?? '').trim();
    if (value !== '') set.add(value);
  }
  return [...set].sort();
}

function hasIndexedDBOf(state: StorageState): boolean {
  return state.origins.some((origin) => {
    const indexedDB = (origin as { indexedDB?: unknown }).indexedDB;
    return Array.isArray(indexedDB) && indexedDB.length > 0;
  });
}

export class AuthService {
  private readonly deps: AuthServiceDeps;
  /** 同一 profileId 的刷新串行（避免并发写同一 relPath） */
  private readonly profileLocks = new Map<string, Promise<unknown>>();

  constructor(deps: AuthServiceDeps) {
    this.deps = deps;
  }

  private get db(): DatabaseSync {
    return this.deps.db;
  }

  private get config(): AppConfig {
    return this.deps.config;
  }

  /** v4 M11：全局总开关——关闭时所有 auth 能力（含读写）一律 403 CAPABILITY_DISABLED */
  private assertEnabled(): void {
    // 注意：以 === false 判定（测试/嵌入方可能构造出没有该字段的 config，缺省视为开启）
    if (this.config.authEnabled === false) {
      throw new AppError('CAPABILITY_DISABLED', '登录态能力已被 PW_AUTH_ENABLED=0 关闭');
    }
  }

  /** 串行执行同一档案的写入：前一次 settle（成功或失败）后才开始下一次 */
  private withProfileLock<T>(profileId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.profileLocks.get(profileId) ?? Promise.resolve();
    const current = previous.then(task, task);
    this.profileLocks.set(
      profileId,
      current.then(
        () => undefined,
        () => undefined,
      ),
    );
    return current;
  }

  private profilesDir(): string {
    return ensureDir(path.join(this.config.dataDir, PROFILES_DIR));
  }

  /** 档案文件绝对路径（内部使用，绝不外泄） */
  statePathOf(profileId: string): string {
    return path.join(this.profilesDir(), profileId + '.json');
  }

  /** v5：档案级 sidecar 路径（= sessionSeedPathFor(statePathOf(profileId))，唯一派生来源在 automation） */
  sessionSeedPathOf(profileId: string): string {
    return sessionSeedPathFor(this.statePathOf(profileId));
  }

  /**
   * v5：读 sidecar 元数据（不存在/非法 → present:false，不抛）。
   * 非法时返回降级文案（带 AUTH_SESSION_SEED_INVALID 前缀，不含 value/绝对路径）。
   */
  async sessionSeedMetaOf(statePath: string): Promise<{ meta: SessionSeedMeta; notice: string | null }> {
    const seedPath = sessionSeedPathFor(statePath);
    const checked = await readSessionSeed(seedPath);
    if (!checked.ok) {
      if (checked.reason === 'missing') return { meta: { ...EMPTY_SEED_META }, notice: null };
      return {
        meta: { ...EMPTY_SEED_META },
        notice: 'AUTH_SESSION_SEED_INVALID：' + checked.message + '；按无种子继续',
      };
    }
    const meta = sessionSeedMetaOf(checked.seed);
    return {
      meta: {
        present: true,
        origins: meta.origins,
        bytes: checked.sizeBytes,
        capturedAt: meta.capturedAt,
        itemCount: meta.itemCount,
      },
      notice: checked.seed.origins.length === 0 ? AUTH_SESSION_STORAGE_EMPTY_MESSAGE : null,
    };
  }

  /**
   * v5：运行期闸门——文件校验 + 域名交集 + 开关，决定是否把 sidecar 交给引擎。
   *
   * 三条不注入的理由都会留下带码前缀的 notice（不阻断运行，契约 §9-D8）：
   * - 文件缺失 → 静默（不是问题，旧站点本来就没有 sidecar）；
   * - 文件非法 → AUTH_SESSION_SEED_INVALID；
   * - 采集为空 → AUTH_SESSION_STORAGE_EMPTY；
   * - 与 system.domains 无交集 → AUTH_SESSION_ORIGIN_MISMATCH。
   */
  async sessionSeedGateOf(input: {
    sessionSeedPath: string;
    /** null = 未知系统（运行级 override 档案），不做域名交集判定 */
    domains: readonly string[] | null;
    /** settings.injectSessionStorage === 'auto' && config.authSessionStorageEnabled */
    inject: boolean;
  }): Promise<{ path: string | null; notice: string | null; meta: SessionSeedMeta }> {
    if (this.config.authEnabled === false) return { path: null, notice: null, meta: { ...EMPTY_SEED_META } };
    const checked = await readSessionSeed(input.sessionSeedPath);
    if (!checked.ok) {
      if (checked.reason === 'missing') return { path: null, notice: null, meta: { ...EMPTY_SEED_META } };
      return {
        path: null,
        notice: clampAuthSessionNotice('AUTH_SESSION_SEED_INVALID：' + checked.message + '；按无种子继续'),
        meta: { ...EMPTY_SEED_META },
      };
    }
    const seedMeta = sessionSeedMetaOf(checked.seed);
    const meta: SessionSeedMeta = {
      present: true,
      origins: seedMeta.origins,
      bytes: checked.sizeBytes,
      capturedAt: seedMeta.capturedAt,
      itemCount: seedMeta.itemCount,
    };
    if (!input.inject) return { path: null, notice: null, meta };
    if (checked.seed.origins.length === 0) {
      return { path: null, notice: AUTH_SESSION_STORAGE_EMPTY_MESSAGE, meta };
    }
    if (input.domains !== null) {
      const hit = sessionSeedOriginsInDomains(checked.seed, input.domains);
      if (hit.length === 0) {
        return {
          path: null,
          notice: authSessionOriginMismatchMessage(meta.origins, [...input.domains]),
          meta,
        };
      }
    }
    return { path: input.sessionSeedPath, notice: null, meta };
  }

  /**
   * v5：status 视图的 sidecar 补充元数据（同步读文件；不改变状态机，只补 sessionStorage / sessionStorageNotice）。
   * - setup 策略：从 setupStatePath 派生；local-browser：从绑定档案的 statePath 派生；none/disabled：null。
   */
  private statusSeedOf(
    systemId: string,
    settings: AuthSettings,
    record: { relPath: string } | null,
  ): { sessionStorage: AuthStatusResponse['sessionStorage']; sessionStorageNotice: string | null } {
    if (!settings.enabled || settings.strategy === 'none') {
      return { sessionStorage: null, sessionStorageNotice: null };
    }
    const absent = { sessionStorage: { present: false, origins: [] as string[], capturedAt: null as string | null }, sessionStorageNotice: null };
    let statePath: string;
    if (settings.strategy === 'setup') {
      statePath = this.setupStatePath(systemId);
    } else {
      if (record === null) return absent;
      statePath = path.join(this.config.dataDir, record.relPath);
    }
    const seedPath = sessionSeedPathFor(statePath);
    // t4-F5：复用 automation 的 readSessionSeedSync（与运行期 readSessionSeed 同一口径：
    // 1 MiB 字节上限 + JSON/schema 校验 + 脱敏文案），不再在 api 侧自行 readFileSync/parse。
    const checked = readSessionSeedSync(seedPath);
    if (!checked.ok) {
      if (checked.reason === 'missing') return absent;
      return {
        sessionStorage: { present: false, origins: [], capturedAt: null },
        sessionStorageNotice: clampAuthSessionNotice('AUTH_SESSION_SEED_INVALID：' + checked.message + '；按无种子继续'),
      };
    }
    const seed = checked.seed;
    const origins = seed.origins.map((entry) => entry.origin);
    const meta = { present: true, origins, capturedAt: seed.capturedAt };
    if (origins.length === 0) return { sessionStorage: meta, sessionStorageNotice: AUTH_SESSION_STORAGE_EMPTY_MESSAGE };
    let domains: string[] = [];
    try {
      domains = requireSystem(this.db, systemId).domains;
    } catch {
      domains = [];
    }
    // t4-F6：与 sessionSeedGateOf 同口径——domains 为空数组同样视为「交集为空 → 不注入」，并明确告警
    // （不再静默跳过：此前 status 不提示、run 也不注入，用户无从得知原因）。
    if (sessionSeedOriginsInDomains(seed, domains).length === 0) {
      return { sessionStorage: meta, sessionStorageNotice: authSessionOriginMismatchMessage(origins, domains) };
    }
    return { sessionStorage: meta, sessionStorageNotice: null };
  }

  // ── 档案 ────────────────────────────────────────────────────────────────

  list(query: PaginationQuery): Page<AuthProfileSummary> {
    this.assertEnabled();
    return listAuthProfiles(this.db, query);
  }

  get(profileId: string): AuthProfileSummary {
    this.assertEnabled();
    return requireAuthProfileRecord(this.db, profileId).summary;
  }

  upload(body: UploadAuthProfileRequest, actor: string): AuthProfileSummary {
    this.assertEnabled();
    // v5：可选接收 sidecar（source 由服务端强制 'upload'，契约 §3.6）
    const seed = body.sessionStorage === undefined ? null : this.uploadSeedOf(body.sessionStorage);
    return this.register({
      name: body.name,
      source: 'upload',
      state: body.storageState,
      verifyUrl: body.verifyUrl ?? null,
      actor,
      ...(seed === null ? {} : { seed }),
    });
  }

  /** 上传入参 → 完整 sidecar（强制 source='upload'；超限/非法 → AUTH_SESSION_SEED_INVALID） */
  private uploadSeedOf(input: UploadSessionStorageSeed): SessionStorageSeed {
    const built = buildSessionSeedFromOrigins({
      source: 'upload',
      origins: input.origins,
      ...(input.capturedAt === undefined ? {} : { capturedAt: input.capturedAt }),
    });
    const invalid = built.warnings.filter((line) => line.startsWith('AUTH_SESSION_SEED_INVALID：'));
    if (invalid.length > 0) {
      throw new AppError('AUTH_SESSION_SEED_INVALID', invalid.join('；'));
    }
    return built.seed;
  }

  private register(input: {
    name: string;
    source: AuthProfileSource;
    state: StorageState;
    verifyUrl: string | null;
    actor: string;
    /** v5：sidecar（缺省 = 无；cli/mcp 通道恒无） */
    seed?: SessionStorageSeed | null;
  }): AuthProfileSummary {
    const text = JSON.stringify(input.state);
    const sizeBytes = Buffer.byteLength(text, 'utf8');
    if (sizeBytes > AUTH_LIMITS.maxBytes) {
      throw new AppError(
        'PAYLOAD_TOO_LARGE',
        '登录态存档超过上限 ' + String(Math.round(AUTH_LIMITS.maxBytes / 1024)) + ' KiB',
      );
    }
    if (countAuthProfiles(this.db) >= AUTH_LIMITS.maxProfiles) {
      throw new AppError(
        'VALIDATION_FAILED',
        '登录态档案数量已达上限 ' + String(AUTH_LIMITS.maxProfiles) + '，请先删除不用的档案',
      );
    }
    if (input.state.cookies.length === 0 && input.state.origins.length === 0) {
      throw new AppError('AUTH_PROFILE_INVALID', '存档为空：至少需要一条 cookie 或一个 origin（localStorage）');
    }
    const id = newId('authProfile');
    const relPath = PROFILES_DIR + '/' + id + '.json';
    const absolute = path.join(this.config.dataDir, relPath);
    ensureDir(path.dirname(absolute));
    try {
      writeFileSync(absolute, text, 'utf8');
    } catch (error) {
      throw new AppError(
        'INTERNAL_ERROR',
        '登录态存档写入失败：' + (error instanceof Error ? error.message : String(error)),
      );
    }
    // v5：写 sidecar（value 只落文件；摘要字段落库）。写失败 → 回滚档案文件，避免半成品
    const seed = input.seed ?? null;
    let seedMeta: { bytes: number; origins: string[]; capturedAt: string; sha256: string } | null = null;
    if (seed !== null) {
      try {
        seedMeta = this.writeSeedForProfile(id, seed);
      } catch (error) {
        try {
          rmSync(absolute, { force: true });
        } catch {
          // 回滚失败不影响归因
        }
        throw error;
      }
    }
    const record = insertAuthProfile(this.db, {
      id,
      name: input.name,
      source: input.source,
      savedAt: isoNow(),
      expiresAt: expiresAtOf(input.state),
      sizeBytes,
      sha256: sha256Hex(text),
      domains: domainsOf(input.state),
      origins: originsOf(input.state),
      hasIndexedDB: hasIndexedDBOf(input.state),
      verifyUrl: input.verifyUrl,
      relPath,
      hasSessionStorage: seedMeta !== null,
      sessionStorageOrigins: seedMeta?.origins ?? [],
      sessionStorageBytes: seedMeta?.bytes ?? 0,
      sessionStorageCapturedAt: seedMeta?.capturedAt ?? null,
    });
    writeAudit(this.db, {
      actor: input.actor,
      action: input.source === 'upload' ? 'auth.profile.create' : 'auth.profile.capture',
      target: record.summary.id,
      detail: {
        source: input.source,
        sizeBytes,
        hasIndexedDB: record.summary.hasIndexedDB,
        // v5：审计只记元数据与指纹（sha256 只进审计，不进摘要；契约 §9-D6）
        ...(seedMeta === null
          ? {}
          : {
              hasSessionStorage: true,
              sessionStorageBytes: seedMeta.bytes,
              sessionStorageSha256: seedMeta.sha256,
            }),
      },
    });
    return record.summary;
  }

  /**
   * v5：写档案 sidecar 并返回落库元数据。
   *
   * t4-F5：直接复用 automation 的 writeSessionSeedSync（与异步 writeSessionSeed 共享
   * sessionStorageSeedSchema 校验、1 MiB 上限、临时文件 + rename 原子覆盖与 0600 权限），
   * 不再在 api 侧重写一份（此前缺 1 MiB 校验，属实质口径漂移）。
   * 之所以用同步版：register/upload 是同步链路（HTTP handler 之外还有同步调用方），无法 await。
   */
  private writeSeedForProfile(
    profileId: string,
    seed: SessionStorageSeed,
  ): { bytes: number; origins: string[]; capturedAt: string; sha256: string } {
    const seedPath = this.sessionSeedPathOf(profileId);
    try {
      const written = writeSessionSeedSync({ path: seedPath, seed });
      return {
        bytes: written.bytes,
        origins: written.origins,
        capturedAt: seed.capturedAt,
        // 指纹按**落盘文本**计算（与摘要/审计口径一致），不再另写一份序列化
        sha256: sha256Hex(written.text),
      };
    } catch (error) {
      if (isAutomationError(error) && error.code === 'AUTH_SESSION_SEED_INVALID') {
        throw new AppError('AUTH_SESSION_SEED_INVALID', error.message);
      }
      throw new AppError(
        'INTERNAL_ERROR',
        'sessionStorage 侧路种子写入失败：' + (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * 抓取一份存档到内存（首次抓取与 refresh 共用；不落正式档案目录）。
   * v5：CDP 通道同时采集 sessionStorage 侧路种子（cli/mcp 无此能力 → 恒 null）。
   * t4-F1：allowedDomains（= system.domains）必须透传到采集侧——否则会把用户浏览器里**所有**打开页的
   * sessionStorage 采进 sidecar，并在档案摘要暴露与该系统无关的 origins（隐私面）。
   * 传 undefined 时采集侧按「不过滤」处理（capture() 的档案尚未绑定系统，无系统上下文）。
   */
  private async captureStateOf(
    method: 'cdp' | 'cli',
    endpoint: string | undefined,
    indexedDB: boolean,
    allowedDomains?: readonly string[],
  ): Promise<{ state: StorageState; seed: SessionStorageSeed | null }> {
    if (this.deps.captureState !== undefined) {
      const captured = await this.deps.captureState({
        method,
        ...(endpoint === undefined ? {} : { endpoint }),
        indexedDB,
        ...(allowedDomains === undefined ? {} : { allowedDomains }),
      });
      if (typeof captured === 'object' && captured !== null && 'state' in captured) {
        return { state: captured.state, seed: captured.seed ?? null };
      }
      return { state: captured as StorageState, seed: null };
    }
    if (method === 'cli') return { state: await this.captureViaCli(), seed: null };
    this.requireLocalBrowser();
    const tempDir = ensureDir(path.join(this.config.dataDir, 'auth-capture'));
    const tempFile = path.join(tempDir, newId('authProfile') + '.json');
    const tempSeed = sessionSeedPathFor(tempFile);
    try {
      const captured = await captureStorageStateFromCdp({
        endpoint: endpoint ?? this.config.authCdpEndpoint,
        outPath: tempFile,
        indexedDB,
        // v5：只关注入开关（PW_AUTH_SESSION_STORAGE=0）不关采集——保留可观测性
        sessionStoragePath: tempSeed,
        ...(allowedDomains === undefined ? {} : { allowedDomains: [...allowedDomains] }),
      });
      const checked = await checkStorageStateFile(tempFile);
      if (!checked.ok) throw new AppError('AUTH_CAPTURE_FAILED', checked.message);
      const state = { cookies: checked.state.cookies, origins: checked.state.origins } as StorageState;
      if (captured.sessionStorage === null) return { state, seed: null };
      const seed = await readSessionSeed(tempSeed);
      return { state, seed: seed.ok ? seed.seed : null };
    } finally {
      await fsp.rm(tempFile, { force: true }).catch(() => undefined);
      await removeSessionSeed(tempSeed);
    }
  }

  async capture(body: CaptureAuthProfileRequest, actor: string): Promise<CaptureAuthProfileResponse> {
    this.assertEnabled();
    if (body.method === 'mcp') {
      throw new AppError(
        'CAPABILITY_DISABLED',
        'MCP 抓取暂未启用：请使用 cdp（本机浏览器远调端口）或 cli（官方 state-save）',
      );
    }
    const indexedDB = body.indexedDB === true && authSourceAllowsIndexedDB('cdp');
    // t4-F1：capture() 的档案此刻**还没有系统归属**（profile 尚未创建、未绑定 system），拿不到 system.domains，
    // 因此这里按「不过滤」采集（allowedDomains 省略）。限制已写进 docs/AUTH.md §13：
    // 首次抓取可能带上其它 origin 的 sessionStorage；需要严格限定范围时，先建档案再在系统上设 local-browser
    // 策略并用 refresh（它带 system.domains）重采。
    const captured =
      body.method === 'cli'
        ? await this.captureStateOf('cli', undefined, false)
        : await this.captureStateOf('cdp', body.endpoint, indexedDB);
    return {
      profile: this.register({
        name: body.name,
        source: body.method,
        state: captured.state,
        verifyUrl: body.verifyUrl ?? null,
        actor,
        seed: captured.seed,
      }),
    };
  }

  /**
   * 官方 CLI 抓取：state-save 落盘 <workDir>/.playwright-cli/storage-state-<ts>.json。
   * --json 只回 markdown 链接（无结构化 path），因此这里直接扫目录取最新；indexedDB 恒 false。
   */
  private async captureViaCli(): Promise<StorageState> {
    this.requireLocalBrowser();
    const workDir = path.join(this.config.dataDir, 'cli');
    await this.deps.cli.exec({ argv: ['state-save'], timeoutMs: 60_000, confirm: false, persistent: true }, 'system');
    const dropDir = path.join(workDir, '.playwright-cli');
    const newest = newestStateFile(dropDir);
    if (newest === null) {
      throw new AppError(
        'AUTH_CAPTURE_FAILED',
        'CLI 未产出存档：请先用 playwright cli 打开/接管本机浏览器并完成登录，再执行抓取（IndexedDB 未包含）',
      );
    }
    const checked = await checkStorageStateFile(newest);
    if (!checked.ok) throw new AppError('AUTH_CAPTURE_FAILED', checked.message);
    this.pruneCliDrops(dropDir);
    return { cookies: checked.state.cookies, origins: checked.state.origins } as StorageState;
  }

  private pruneCliDrops(dropDir: string): void {
    const ttl = this.config.authCaptureTtlMs;
    if (!Number.isFinite(ttl) || ttl <= 0) return;
    const now = Date.now();
    try {
      for (const name of readdirSync(dropDir)) {
        if (!name.startsWith('storage-state-') || !name.endsWith('.json')) continue;
        const file = path.join(dropDir, name);
        try {
          if (now - statSync(file).mtimeMs > ttl) rmSync(file, { force: true });
        } catch {
          // 单个文件清理失败不影响抓取
        }
      }
    } catch {
      // 目录不可读时忽略
    }
  }

  private requireLocalBrowser(): void {
    if (!this.config.authAllowLocalBrowser) {
      throw new AppError('CAPABILITY_DISABLED', '需显式开启本机浏览器接管（PW_AUTH_ALLOW_LOCAL_BROWSER=1）');
    }
  }

  async verify(profileId: string, actor: string): Promise<VerifyAuthProfileResponse> {
    // v4 收尾：总开关关闭时校验入口也要 403（且必须在起浏览器/读存档之前）
    this.assertEnabled();
    const record = requireAuthProfileRecord(this.db, profileId);
    const verifyUrl = record.summary.verifyUrl;
    if (verifyUrl === null || verifyUrl.trim() === '') {
      throw new AppError('VALIDATION_FAILED', '该档案没有 verifyUrl，无法校验（上传时可指定登录后的受保护页面地址）', [
        { path: 'verifyUrl', message: '缺少校验地址' },
      ]);
    }
    const statePath = path.join(this.config.dataDir, record.relPath);
    const channel = channelOf(this.config.browser);
    // v5：sidecar 存在则注册为 init script（否则对 sessionStorage-only 站点永远误判「被重定向到登录页」）
    const seedPath = sessionSeedPathFor(statePath);
    const result = await verifyStorageState({
      statePath,
      url: verifyUrl,
      ...(channel === undefined ? {} : { channel }),
      ...(existsSync(seedPath) ? { sessionStoragePath: seedPath } : {}),
    });
    const verified = markAuthProfileVerified(this.db, profileId, { verifyUrl, verifiedAt: isoNow() });
    writeAudit(this.db, {
      actor,
      action: 'auth.profile.verify',
      target: profileId,
      detail: { ok: result.ok, redirectedToLogin: result.redirectedToLogin, sessionSeedApplied: result.sessionSeedApplied },
    });
    return {
      ok: result.ok,
      status: result.ok ? 'ready' : 'expired',
      verifiedAt: verified.summary.verifiedAt,
      redirectedTo: result.redirectedToLogin ? result.finalUrl : null,
      reason: result.reason,
      sessionSeedApplied: result.sessionSeedApplied,
    };
  }

  delete(profileId: string, actor: string): void {
    this.assertEnabled();
    const active = this.deps.activeProfileIds?.() ?? new Set<string>();
    if (active.has(profileId)) {
      throw new AppError('AUTH_PROFILE_IN_USE', '该登录态档案正被运行占用，请等运行结束后再删除');
    }
    const removed = deleteAuthProfile(this.db, profileId);
    // v4 M5：同事务内清空引用（避免留下悬挂 settings）
    clearAuthProfileRefs(this.db, profileId);
    const file = path.join(this.config.dataDir, removed.relPath);
    if (existsSync(file)) {
      try {
        rmSync(file, { force: true });
      } catch {
        // 文件删除失败不影响 DB 记录删除（残留文件由下次抓取覆盖/人工清理）
      }
    }
    // v5：连带删除该档案的 sidecar（失败不影响 DB 删除）
    try {
      rmSync(this.sessionSeedPathOf(profileId), { force: true });
    } catch {
      // 同上
    }
    writeAudit(this.db, { actor, action: 'auth.profile.delete', target: profileId, detail: {} });
  }

  // ── 系统设置 ────────────────────────────────────────────────────────────

  settingsOf(systemId: string): AuthSettings {
    // v4 L1：设置读入口同样受总开关约束（禁用后不留可探测的登录态配置）
    this.assertEnabled();
    const system = requireSystem(this.db, systemId);
    const row = getAuthSettings(this.db, systemId);
    if (row !== null) return row;
    return {
      strategy: 'none',
      profileId: null,
      loginCaseId: null,
      localSource: 'cdp',
      allowLocalBrowser: false,
      autoRefresh: true,
      verifyUrl: null,
      enabled: true,
      injectSessionStorage: 'auto',
      updatedAt: system.updatedAt,
    };
  }

  /**
   * 写入系统级设置。
   * allowLocalBrowser 在契约 schema 里是 default(false)（HTTP 层解析后必存在）；
   * 这里对内部调用放宽为可选，缺省视为 false，避免调用方为了补齐字段而重复默认值。
   */
  putSettings(
    systemId: string,
    body: Omit<PutAuthSettingsRequest, 'allowLocalBrowser' | 'injectSessionStorage'> & {
      allowLocalBrowser?: boolean;
      injectSessionStorage?: PutAuthSettingsRequest['injectSessionStorage'];
    },
    actor: string,
  ): AuthSettings {
    this.assertEnabled();
    const allowLocalBrowser = body.allowLocalBrowser === true;
    if (allowLocalBrowser && !this.config.authAllowLocalBrowser) {
      throw new AppError(
        'CAPABILITY_DISABLED',
        '需显式开启本机浏览器接管（PW_AUTH_ALLOW_LOCAL_BROWSER=1）后才能启用本机登录态',
      );
    }
    if (body.strategy === 'local-browser' && (body.profileId === undefined || body.profileId === null)) {
      throw new AppError('VALIDATION_FAILED', '策略 local-browser 需要绑定一份登录态档案（profileId）', [
        { path: 'profileId', message: '缺少档案 id' },
      ]);
    }
    if (body.strategy === 'setup' && (body.loginCaseId === undefined || body.loginCaseId === null)) {
      throw new AppError('VALIDATION_FAILED', '策略 setup 需要指定登录配方用例（loginCaseId）', [
        { path: 'loginCaseId', message: '缺少登录配方用例 id' },
      ]);
    }
    if (body.strategy === 'local-browser' && body.profileId !== undefined && body.profileId !== null) {
      if (getAuthProfileRecord(this.db, body.profileId) === null) {
        throw new AppError('VALIDATION_FAILED', '登录态档案不存在：' + body.profileId, [
          { path: 'profileId', message: '档案不存在或已删除' },
        ]);
      }
    }
    if (body.strategy === 'setup' && body.loginCaseId !== undefined && body.loginCaseId !== null) {
      if (getCaseById(this.db, body.loginCaseId) === null) {
        throw new AppError('AUTH_PROFILE_INVALID', '登录配方用例不存在：' + body.loginCaseId, [
          { path: 'loginCaseId', message: '用例不存在或已删除' },
        ]);
      }
    }
    const saved = putAuthSettings(this.db, systemId, { ...body, allowLocalBrowser } as AuthSettingsInput);
    if (allowLocalBrowser) {
      writeAudit(this.db, { actor, action: 'auth.local.allow', target: systemId, detail: { strategy: body.strategy } });
    }
    return saved;
  }

  status(systemId: string): AuthStatusResponse {
    this.assertEnabled();
    const settings = this.settingsOf(systemId);
    const record = settings.profileId === null ? null : getAuthProfileRecord(this.db, settings.profileId);
    const profile = record === null ? null : record.summary;
    // v5：sidecar 元数据只做补充展示（**不改状态机**：status 仍只看 storageState / 档案 expiresAt）
    const sessionSeed = this.statusSeedOf(systemId, settings, record);
    const now = Date.now();
    let status: AuthStatus = 'unknown';
    let expiresInMs: number | null = null;
    let ageOverride: number | null = null;
    if (!settings.enabled || settings.strategy === 'none') {
      status = 'disabled';
    } else if (settings.strategy === 'setup') {
      // v4 R4：setup 策略没有 profile，改为看 setup 存档（setup-<systemId>.json）——否则徽标恒 missing、门禁永久阻断
      const setupFile = this.setupStatePath(systemId);
      if (!existsSync(setupFile)) {
        status = 'missing';
      } else {
        // v4 M5：不能只看 mtime——先解析 JSON（失败 → unknown），再按最早过期的 cookie 判定
        try {
          const info = statSync(setupFile);
          ageOverride = Math.max(0, now - info.mtimeMs);
          const parsed = JSON.parse(readFileSync(setupFile, 'utf8')) as {
            cookies?: { expires?: number }[];
            origins?: unknown[];
          };
          if (!Array.isArray(parsed.cookies) || !Array.isArray(parsed.origins)) {
            status = 'unknown';
          } else {
            const expiries = parsed.cookies
              .map((cookie) => cookie.expires)
              .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);
            if (expiries.length === 0) {
              status = 'ready';
            } else {
              const earliest = Math.min(...expiries) * 1000;
              expiresInMs = earliest - now;
              status = expiresInMs <= 0 ? 'expired' : expiresInMs <= EXPIRING_WINDOW_MS ? 'expiring' : 'ready';
            }
          }
        } catch {
          status = 'unknown';
        }
      }
    } else if (profile === null) {
      status = 'missing';
    } else if (profile.expiresAt !== null) {
      const expiresAt = Date.parse(profile.expiresAt);
      if (Number.isFinite(expiresAt)) {
        expiresInMs = expiresAt - now;
        status = expiresInMs <= 0 ? 'expired' : expiresInMs <= EXPIRING_WINDOW_MS ? 'expiring' : 'ready';
      } else {
        status = 'ready';
      }
    } else {
      status = 'ready';
    }
    const ageMs = profile !== null ? Math.max(0, now - Date.parse(profile.savedAt)) : ageOverride;
    const localBrowserAvailable = this.config.authAllowLocalBrowser;
    const refreshable = settings.strategy === 'local-browser' ? localBrowserAvailable : settings.strategy === 'setup';
    return {
      systemId,
      settings,
      status,
      profile,
      ageMs,
      expiresInMs,
      refreshable,
      localBrowserAvailable,
      // v4 R3：Healer 门禁——只有登录态健康（ready/expiring）才允许自动修复
      healable: status === 'ready' || status === 'expiring',
      // v5：sidecar 元数据 + 降级提示（不改变上面的 status 判定）
      sessionStorage: sessionSeed.sessionStorage,
      sessionStorageNotice: sessionSeed.sessionStorageNotice,
      reason:
        status === 'expired'
          ? '登录态已过期，请刷新或重新抓取'
          : status === 'missing'
            ? settings.strategy === 'setup'
              ? '尚未运行 setup 预登录（首次运行时会自动生成）'
              : '尚未绑定登录态档案'
            : null,
    };
  }

  /**
   * 刷新：**原地更新**现有档案（复用同一 profileId 与 relPath），避免每跑一次多一份档案。
   *
   * 抓取到内存 → 序列化 → 写临时文件 → 校验 JSON/cookies/origins → rename 原子覆盖 →
   * 更新摘要（savedAt/expiresAt/sha256/sizeBytes/domains/origins/hasIndexedDB）→ 审计 detail.mode='refresh'。
   * 同一 profileId 的刷新在进程内串行（避免并发写坏文件）；**不删除**仍可能被运行占用的档案。
   */
  async refresh(systemId: string, actor: string): Promise<AuthProfileSummary> {
    this.assertEnabled();
    const settings = this.settingsOf(systemId);
    if (settings.strategy !== 'local-browser') {
      throw new AppError('CAPABILITY_DISABLED', '仅 local-browser 策略支持手动刷新；setup 策略会在运行时自动重跑预登录');
    }
    if (settings.profileId === null) {
      throw new AppError('AUTH_PROFILE_NOT_FOUND', '该系统尚未绑定登录态档案');
    }
    if (!settings.allowLocalBrowser) {
      throw new AppError(
        'CAPABILITY_DISABLED',
        '该系统未允许本机浏览器接管：请先在系统登录态设置里勾选「允许接管本机浏览器」',
      );
    }
    const profileId = settings.profileId;
    // v4 R14b：正在被运行使用的档案不允许刷新（与原位覆盖导致的执行期换档冲突）
    const active = this.deps.activeProfileIds?.() ?? new Set<string>();
    if (active.has(profileId)) {
      throw new AppError('AUTH_PROFILE_IN_USE', '该登录态档案正被运行占用，请等运行结束后再刷新');
    }
    const record = requireAuthProfileRecord(this.db, profileId);
    const absolute = path.join(this.config.dataDir, record.relPath);
    return this.withProfileLock(profileId, async () => {
      // t4-F1：refresh 有系统上下文，必须按 system.domains 过滤采集（只采本系统的 origin）
      const domains = requireSystem(this.db, systemId).domains;
      const captured = await this.captureStateOf('cdp', this.config.authCdpEndpoint, true, domains);
      const state = captured.state;
      const text = JSON.stringify(state);
      const sizeBytes = Buffer.byteLength(text, 'utf8');
      if (sizeBytes > AUTH_LIMITS.maxBytes) {
        throw new AppError(
          'PAYLOAD_TOO_LARGE',
          '登录态存档超过上限 ' + String(Math.round(AUTH_LIMITS.maxBytes / 1024)) + ' KiB',
        );
      }
      if (state.cookies.length === 0 && state.origins.length === 0) {
        throw new AppError('AUTH_PROFILE_INVALID', '抓取到的存档为空：至少需要一条 cookie 或一个 origin');
      }
      ensureDir(path.dirname(absolute));
      const tempFile = absolute + '.tmp-' + newId('authProfile');
      try {
        writeFileSync(tempFile, text, 'utf8');
        const checked = await checkStorageStateFile(tempFile);
        if (!checked.ok) throw new AppError('AUTH_PROFILE_INVALID', checked.message);
        renameSync(tempFile, absolute);
      } finally {
        if (existsSync(tempFile)) rmSync(tempFile, { force: true });
      }
      // v5：refresh 同时覆盖 sidecar；新采集为空 → 删除旧 sidecar 并把摘要 4 字段清零（防旧 token 残留）
      const seedPath = this.sessionSeedPathOf(profileId);
      let seedMeta = { has: false, bytes: 0, origins: [] as string[], capturedAt: null as string | null };
      if (captured.seed !== null && captured.seed.origins.length > 0) {
        const written = await writeSessionSeed({ path: seedPath, seed: captured.seed });
        seedMeta = { has: true, bytes: written.bytes, origins: written.origins, capturedAt: captured.seed.capturedAt };
      } else {
        await removeSessionSeed(seedPath);
      }
      const updated = replaceAuthProfileState(this.db, profileId, {
        savedAt: isoNow(),
        expiresAt: expiresAtOf(state),
        sizeBytes,
        sha256: sha256Hex(text),
        domains: domainsOf(state),
        origins: originsOf(state),
        hasIndexedDB: hasIndexedDBOf(state),
        hasSessionStorage: seedMeta.has,
        sessionStorageOrigins: seedMeta.origins,
        sessionStorageBytes: seedMeta.bytes,
        sessionStorageCapturedAt: seedMeta.capturedAt,
      });
      writeAudit(this.db, {
        actor,
        action: 'auth.profile.capture',
        target: profileId,
        detail: {
          mode: 'refresh',
          surface: 'local-browser',
          sizeBytes,
          hasIndexedDB: updated.summary.hasIndexedDB,
          hasSessionStorage: updated.summary.hasSessionStorage === true,
          sessionStorageBytes: updated.summary.sessionStorageBytes ?? 0,
        },
      });
      return updated.summary;
    });
  }

  // ── 运行时解析 ──────────────────────────────────────────────────────────

  /**
   * 逐用例解析登录态计划（优先级：authMode=none > 运行级指定档案 > 用例档案 > 系统设置）。
   * overrideProfileId 来自 run.options.authProfileId（显式强制本次运行使用某档案）。
   */
  planForCase(caseSnapshot: CaseAuthInput, overrideProfileId?: string | null): AuthPlan {
    // v4 M11：全局总开关（PW_AUTH_ENABLED=0）→ 一律不注入（回滚主开关）
    if (this.config.authEnabled === false) {
      return { mode: 'none', reason: '登录态总开关已关闭（PW_AUTH_ENABLED=0）', systemId: null };
    }
    if (caseSnapshot.authMode === 'none') return { mode: 'none', reason: '用例显式关闭登录态', systemId: null };
    if (overrideProfileId !== undefined && overrideProfileId !== null && overrideProfileId !== '') {
      const override = requireAuthProfileRecord(this.db, overrideProfileId);
      return {
        mode: 'state',
        profileId: override.summary.id,
        statePath: path.join(this.config.dataDir, override.relPath),
        systemId: null,
        snapshot: snapshotOf(override.summary),
        sessionSeedPath: this.sessionSeedPathOf(override.summary.id),
      };
    }
    let systemId: string | null = null;
    if (caseSnapshot.systemId !== undefined && caseSnapshot.systemId !== null && caseSnapshot.systemId !== '') {
      systemId = caseSnapshot.systemId;
    } else {
      systemId = this.inferSystemId(caseSnapshot.steps);
    }
    if (
      caseSnapshot.authProfileId !== undefined &&
      caseSnapshot.authProfileId !== null &&
      caseSnapshot.authProfileId !== ''
    ) {
      const record = requireAuthProfileRecord(this.db, caseSnapshot.authProfileId);
      return {
        mode: 'state',
        profileId: record.summary.id,
        statePath: path.join(this.config.dataDir, record.relPath),
        systemId,
        snapshot: snapshotOf(record.summary),
        sessionSeedPath: this.sessionSeedPathOf(record.summary.id),
      };
    }
    if (systemId === null) return { mode: 'none', reason: '用例未归属被测系统', systemId: null };
    const settings = this.settingsOf(systemId);
    if (!settings.enabled || settings.strategy === 'none') {
      return { mode: 'none', reason: '被测系统未配置登录态', systemId };
    }
    if (settings.strategy === 'setup') {
      if (settings.loginCaseId === null) {
        throw new AppError('AUTH_PROFILE_INVALID', '系统设置为 setup 策略但未指定登录配方用例');
      }
      return {
        mode: 'setup',
        systemId,
        loginCaseId: settings.loginCaseId,
        statePath: this.setupStatePath(systemId),
        sessionSeedPath: sessionSeedPathFor(this.setupStatePath(systemId)),
        snapshot: {
          strategy: 'setup',
          profileId: null,
          profileName: null,
          source: null,
          savedAt: null,
          expiresAt: null,
        },
      };
    }
    if (settings.profileId === null) {
      throw new AppError('AUTH_PROFILE_UNAVAILABLE', '系统设置为 local-browser 策略但没有绑定登录态档案');
    }
    const record = requireAuthProfileRecord(this.db, settings.profileId);
    return {
      mode: 'state',
      profileId: record.summary.id,
      statePath: path.join(this.config.dataDir, record.relPath),
      systemId,
      snapshot: snapshotOf(record.summary),
      sessionSeedPath: this.sessionSeedPathOf(record.summary.id),
    };
  }

  private inferSystemId(steps: unknown): string | null {
    // v5：语义内联展开后再取首个 goto —— 用例只写「调用登录语义」时也要能推断出被测系统
    const host = hostOfSteps(expandSemanticStepsForHost(this.db, steps));
    if (host === null) return null;
    const matched = listEnabledSystems(this.db).filter((system) =>
      system.domains.some((domain) => matchesSystemDomain(domain, host)),
    );
    if (matched.length === 0) return null;
    if (matched.length > 1) {
      throw new AppError(
        'SYSTEM_AMBIGUOUS',
        '多个被测系统都能匹配域名 ' + host + '，请在用例上显式指定 systemId',
        matched.map((system) => ({ path: 'systemId', message: '候选系统：' + system.name })),
      );
    }
    return matched[0]!.id;
  }

  setupStatePath(systemId: string): string {
    return path.join(this.profilesDir(), SETUP_FILE_PREFIX + systemId + '.json');
  }

  /**
   * 建 run 时预检：把不可用/过期/配方缺失挡在 4xx（运行期再兜底一次）。
   * 过期策略：block（默认）→ 422 AUTH_PROFILE_EXPIRED；warn → 放行并返回中文警告（写入 run diagnostics.warnings）。
   * v4 R1：运行级 override（options.authProfileId）**先校验**（存在/未过期/可解析），命中即跳过系统档案预检。
   */
  async precheck(cases: readonly CaseAuthInput[], overrideProfileId?: string | null): Promise<string[]> {
    // v4 H1：总开关关闭时预检**放行**（返回空计划），注入由 planForCase 关闭——
    // 不能在这里 403，否则 PW_AUTH_ENABLED=0 后连公开页用例都建不了 run（与 docs/AUTH.md『行为回到 v3』矛盾）。
    if (this.config.authEnabled === false) return [];
    const warnings: string[] = [];
    if (overrideProfileId !== undefined && overrideProfileId !== null && overrideProfileId !== '') {
      // v4 L7：先做格式校验（非 authprof_ 前缀 → 422，而不是落到 404）
      if (typeof overrideProfileId !== 'string' || !overrideProfileId.startsWith('authprof_')) {
        throw new AppError('VALIDATION_FAILED', 'options.authProfileId 格式非法（应形如 authprof_…）', [
          { path: 'options.authProfileId', message: '档案 id 格式非法' },
        ]);
      }
      const record = requireAuthProfileRecord(this.db, overrideProfileId);
      const checked = await checkStorageStateFile(path.join(this.config.dataDir, record.relPath));
      if (!checked.ok) throw new AppError('AUTH_PROFILE_UNAVAILABLE', checked.message);
      const expired = this.expiryWarningOf({
        profileId: record.summary.id,
        name: record.summary.name,
        expiresAt: record.summary.expiresAt,
      });
      if (expired !== null) warnings.push(expired);
      return warnings;
    }
    for (const caseSnapshot of cases) {
      const plan = this.planForCase(caseSnapshot);
      if (plan.mode === 'state') {
        const checked = await checkStorageStateFile(plan.statePath);
        if (!checked.ok) throw new AppError('AUTH_PROFILE_UNAVAILABLE', checked.message);
        const expired = this.expiryWarningOf({
          profileId: plan.profileId,
          name: plan.snapshot.profileName,
          expiresAt: plan.snapshot.expiresAt,
        });
        if (expired !== null) warnings.push(expired);
        // v5：sidecar 非法 → 降级警告（不阻断）；缺失/为空不告警（precheck 只报需要人处理的问题）
        const seed = await readSessionSeed(plan.sessionSeedPath);
        if (!seed.ok && seed.reason === 'invalid') {
          const notice = 'AUTH_SESSION_SEED_INVALID：' + seed.message + '；按无种子继续';
          if (!warnings.includes(notice)) warnings.push(notice);
        }
      } else if (plan.mode === 'setup') {
        const loginCase = getCaseById(this.db, plan.loginCaseId);
        if (loginCase === null) {
          throw new AppError('AUTH_PROFILE_INVALID', '登录配方用例不存在或已删除：' + plan.loginCaseId);
        }
        if (loginCase.mode !== 'steps') {
          throw new AppError('AUTH_PROFILE_INVALID', '登录配方用例必须是 steps 模式（code 模式无法注入保存登录态）');
        }
        // v4 R6a：绑定数据集时必须是**恰好 1 行 enabled**（0 行无处取值，多行会重复登录）
        const recipeDataset = datasetRepo.getFirstDatasetForCase(this.db, loginCase.id);
        if (recipeDataset !== null) {
          const enabledRows = datasetRepo.listEnabledRows(this.db, recipeDataset.id);
          if (enabledRows.length !== 1) {
            throw new AppError(
              'AUTH_PROFILE_INVALID',
              '登录配方需恰好一行凭据：当前数据集「' + recipeDataset.name + '」启用行为 ' + String(enabledRows.length),
            );
          }
        }
      }
    }
    return warnings;
  }

  /** 过期判断：warn → 返回警告文本；block → 抛 422（R1 的 override 与系统档案共用同一口径） */
  private expiryWarningOf(input: { profileId: string; name: string | null; expiresAt: string | null }): string | null {
    if (input.expiresAt === null) return null;
    const expiresAt = Date.parse(input.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt > Date.now()) return null;
    const who = input.name ?? input.profileId;
    if (this.config.authExpiryPolicy === 'warn') {
      return '登录态档案已过期（' + who + '）：PW_AUTH_EXPIRY_POLICY=warn，已放行但运行可能失败；建议先刷新或重新抓取';
    }
    throw new AppError('AUTH_PROFILE_EXPIRED', '登录态档案已过期（' + who + '），请刷新或重新抓取');
  }

  /**
   * v4 H2：运行前自动刷新（严格语义，避免误刷/重复刷）。
   * - 只有**由系统设置解析出的档案**才可能触发（用例 override / 运行级 override 一律不刷）；
   * - 只有 status ∈ {expiring, expired} 才刷（ready 不刷、无 expiresAt 不刷）；
   * - 同一次运行内由调用方按 systemId 去重（见 runs.executeSnapshot）。
   * 返回 null = 无需/已完成刷新；返回文本 = 刷新失败并已回落到上一次存档（写入 run warnings）。
   */
  async autoRefreshFor(
    systemId: string,
    input: { fromSystemSettings: boolean; expiresAt: string | null },
  ): Promise<string | null> {
    if (!input.fromSystemSettings) return null;
    if (input.expiresAt === null) return null;
    const expiresAt = Date.parse(input.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt > Date.now() + EXPIRING_WINDOW_MS) return null;
    const settings = this.settingsOf(systemId);
    if (!settings.enabled || settings.strategy !== 'local-browser' || !settings.autoRefresh) return null;
    if (!this.config.authAllowLocalBrowser || !settings.allowLocalBrowser) return null;
    try {
      await this.refresh(systemId, 'system');
      return null;
    } catch (error) {
      const code = error instanceof AppError ? error.code : 'AUTH_CAPTURE_FAILED';
      return '登录态自动刷新失败（' + code + '），已回落到上一次存档';
    }
  }

  /**
   * 运行一个系统的 setup 预登录（同一 run 内由调用方缓存，逐系统串行）。
   * v4 M8：跨 run 共享同一 setup 存档 → 用跨进程 lock 文件串行化（超时 120s，finally 释放）。
   */
  async runSetup(
    plan: Extract<AuthPlan, { mode: 'setup' }>,
    workspaceDir: string,
    signal?: AbortSignal,
  ): Promise<{ statePath: string; sessionStorage: SessionSeedMeta; warnings: string[] }> {
    return withSetupLock(plan.statePath, () => this.runSetupUnlocked(plan, workspaceDir, signal));
  }

  private async runSetupUnlocked(
    plan: Extract<AuthPlan, { mode: 'setup' }>,
    workspaceDir: string,
    signal?: AbortSignal,
  ): Promise<{ statePath: string; sessionStorage: SessionSeedMeta; warnings: string[] }> {
    const loginCase = getCaseById(this.db, plan.loginCaseId);
    if (loginCase === null) throw new AppError('AUTH_SETUP_FAILED', '登录配方用例不存在或已删除：' + plan.loginCaseId);
    // v4 R6a：登录配方按用例的**启用数据集行**渲染（与普通用例一致），否则 {{列}} 会被判 UNKNOWN_COLUMN
    const dataset = datasetRepo.getFirstDatasetForCase(this.db, loginCase.id);
    const rows = dataset === null ? [] : datasetRepo.listEnabledRows(this.db, dataset.id);
    // v5：采集白名单 = 系统域名（system.domains）；sidecar 路径由 statePath 派生
    const domains = requireSystem(this.db, plan.systemId).domains;
    const seedPath = sessionSeedPathFor(plan.statePath);
    const built = await buildAuthSetupSpec(
      {
        caseId: loginCase.id,
        name: loginCase.name,
        mode: loginCase.mode,
        steps: loginCase.steps,
        code: loginCase.code,
        tags: loginCase.tags,
        rows: rows.map((row) => ({ rowIndex: row.rowIndex, data: row.data })),
        columns: dataset === null ? [] : dataset.columns,
      },
      { statePath: plan.statePath, sessionStoragePath: seedPath, allowedDomains: domains },
    );
    if (!built.ok || built.source === null) {
      throw new AppError('AUTH_SETUP_FAILED', built.error ?? '登录配方编译失败');
    }
    const runner = this.authSetupRunner();
    ensureDir(path.dirname(plan.statePath));
    const result = await runner.runAuthSetup({
      workspaceDir,
      setupDir: path.join(workspaceDir, 'auth-setup', plan.systemId),
      setupSource: built.source,
      statePath: plan.statePath,
      sessionStoragePath: seedPath,
      timeoutMs: 180_000,
      ...(signal === undefined ? {} : { signal }),
    });
    const warnings: string[] = [...(result.warnings ?? [])];
    try {
      if (!result.ok) {
        throw new AppError('AUTH_SETUP_FAILED', result.error?.message ?? '登录态预登录（setup）失败');
      }
    } finally {
      // v4 R6b：setup 的 spec/config/report 属于内部实现，跑完即删（不留在工作区、不进产物索引）
      for (const file of [result.specPath, result.configPath, result.reportPath]) {
        if (file === undefined || file === '') continue;
        try {
          rmSync(file, { force: true });
        } catch {
          // 清理失败不影响归因
        }
      }
      // v4 M2：setup 原始日志要保留——清理 setup 目录前先搬到常驻目录 <dataDir>/logs/auth-setup/<systemId>.log
      const logSource = path.join(workspaceDir, 'auth-setup', plan.systemId, 'setup-output.log');
      if (existsSync(logSource)) {
        const logTarget = path.join(this.config.dataDir, 'logs', 'auth-setup', plan.systemId + '.log');
        ensureDir(path.dirname(logTarget));
        try {
          copyFileSync(logSource, logTarget);
        } catch {
          // 日志搬迁失败不影响归因
        }
      }
      if (result.specPath !== undefined && result.specPath !== '') {
        try {
          rmSync(path.dirname(result.specPath), { recursive: true, force: true });
        } catch {
          // 同上
        }
      }
    }
    // v5：读新 sidecar 元数据（runAuthSetup 已校验；missing → present:false）
    const checked = await readSessionSeed(seedPath);
    const sessionStorage: SessionSeedMeta = checked.ok
      ? {
          present: true,
          origins: sessionSeedMetaOf(checked.seed).origins,
          bytes: checked.sizeBytes,
          capturedAt: checked.seed.capturedAt,
          itemCount: sessionSeedMetaOf(checked.seed).itemCount,
        }
      : { ...EMPTY_SEED_META };
    writeAudit(this.db, {
      actor: 'system',
      action: 'auth.setup.run',
      target: plan.systemId,
      detail: {
        loginCaseId: plan.loginCaseId,
        hasSessionStorage: sessionStorage.present,
        sessionStorageOrigins: sessionStorage.origins.length,
        sessionStorageBytes: sessionStorage.bytes,
      },
    });
    return { statePath: plan.statePath, sessionStorage, warnings };
  }

  private authSetupRunner(): RunnerWithAuthSetup {
    const engine = this.deps.engine.engine as unknown as { getRunner?: () => RunnerWithAuthSetup } | null;
    const runner = engine?.getRunner?.();
    if (runner === undefined || typeof runner.runAuthSetup !== 'function') {
      throw new AppError('CAPABILITY_DISABLED', '执行引擎不支持 setup 预登录（需要官方 PlaywrightTestRunner）');
    }
    return runner;
  }
}

function snapshotOf(summary: AuthProfileSummary): RunAuthSnapshot {
  return {
    strategy: 'local-browser',
    profileId: summary.id,
    profileName: summary.name,
    source: summary.source,
    savedAt: summary.savedAt,
    expiresAt: summary.expiresAt,
  };
}

function hostOfSteps(steps: unknown): string | null {
  if (!Array.isArray(steps)) return null;
  for (const raw of steps) {
    if (raw === null || typeof raw !== 'object') continue;
    const step = raw as { action?: unknown; url?: unknown };
    if (step.action !== 'goto' || typeof step.url !== 'string') continue;
    try {
      return new URL(step.url.trim()).host.toLowerCase();
    } catch {
      continue;
    }
  }
  return null;
}

function newestStateFile(dropDir: string): string | null {
  let best: { file: string; mtime: number } | null = null;
  try {
    for (const name of readdirSync(dropDir)) {
      if (!name.startsWith('storage-state-') || !name.endsWith('.json')) continue;
      const file = path.join(dropDir, name);
      try {
        const mtime = statSync(file).mtimeMs;
        if (best === null || mtime > best.mtime) best = { file, mtime };
      } catch {
        continue;
      }
    }
  } catch {
    return null;
  }
  return best === null ? null : best.file;
}
