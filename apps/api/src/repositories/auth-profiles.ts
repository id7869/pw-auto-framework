/**
 * 登录态仓储：auth_profiles（档案元数据 + 存档文件相对路径）与 auth_settings（系统级设置）。
 *
 * 纪律：
 * - 存档**内容**永远不入库：库里只有 sha256/sizeBytes/relPath 等元数据，文件在
 *   <dataDir>/auth-profiles/ 下，由服务层读删；
 * - 库里的路径是**相对 dataDir** 的 POSIX 相对路径，避免把绝对路径带进 API 响应；
 * - hasIndexedDB 的语义由 contracts 的 authSourceAllowsIndexedDB() 约束（cli/mcp 恒 false）。
 */

import type { DatabaseSync } from 'node:sqlite';
import type {
  AuthProfileSource,
  AuthProfileSummary,
  AuthSettings,
  Page,
  PaginationQuery,
  PutAuthSettingsRequest,
} from '@pw-auto/contracts';
import { paginate } from '../db/paginate.ts';
import { all, boolToInt, get, intToBool, run, type SqlValue } from '../db/sql.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { isoNow, jsonText, safeJsonParse } from '../utils.ts';

interface AuthProfileRow {
  id: string;
  name: string;
  source: string;
  saved_at: string;
  expires_at: string | null;
  size_bytes: number;
  sha256: string;
  domains_json: string;
  origins_json: string;
  has_indexeddb: number;
  verified_at: string | null;
  verify_url: string | null;
  rel_path: string;
  // v5：sessionStorage 侧路种子（sidecar）元数据（摘要落库；value 只在文件里）
  has_session_storage: number;
  session_storage_origins_json: string;
  session_storage_bytes: number;
  session_storage_captured_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AuthSettingsRow {
  system_id: string;
  strategy: string;
  profile_id: string | null;
  login_case_id: string | null;
  local_source: string;
  allow_local_browser: number;
  auto_refresh: number;
  verify_url: string | null;
  enabled: number;
  inject_session_storage: string;
  updated_at: string;
}

export interface CreateAuthProfileRecord {
  /** 显式 id（服务层先算好文件名再用同一个 id，保证 rel_path 与主键一致）；缺省自动生成 */
  id?: string;
  name: string;
  source: AuthProfileSource;
  savedAt: string;
  expiresAt: string | null;
  sizeBytes: number;
  sha256: string;
  domains: string[];
  origins: string[];
  hasIndexedDB: boolean;
  verifyUrl: string | null;
  /** 相对 dataDir 的 POSIX 路径（例如 auth-profiles/authprof_xxx.json） */
  relPath: string;
  /** v5：sidecar 元数据（缺省 = false/[]/0/null；旧调用方可省略） */
  hasSessionStorage?: boolean;
  sessionStorageOrigins?: string[];
  sessionStorageBytes?: number;
  sessionStorageCapturedAt?: string | null;
}

/** 仓储返回体：对外摘要 + 内部存档相对路径（relPath 不得出现在 API 响应里） */
export interface AuthProfileRecord {
  summary: AuthProfileSummary;
  relPath: string;
}

function mapProfile(row: AuthProfileRow): AuthProfileRecord {
  return {
    summary: {
      id: row.id,
      name: row.name,
      source: row.source as AuthProfileSource,
      savedAt: row.saved_at,
      expiresAt: row.expires_at,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256,
      domains: safeJsonParse<string[]>(row.domains_json, []),
      origins: safeJsonParse<string[]>(row.origins_json, []),
      hasIndexedDB: intToBool(row.has_indexeddb),
      verifiedAt: row.verified_at,
      verifyUrl: row.verify_url,
      hasSessionStorage: intToBool(row.has_session_storage),
      sessionStorageOrigins: safeJsonParse<string[]>(row.session_storage_origins_json, []),
      sessionStorageBytes: Number(row.session_storage_bytes),
      sessionStorageCapturedAt: row.session_storage_captured_at,
    },
    relPath: row.rel_path,
  };
}

/** 同名档案是否已存在（唯一索引的友好前置校验；大小写敏感，与官方文件语义一致） */
export function authProfileNameTaken(db: DatabaseSync, name: string, exceptId?: string): boolean {
  const row =
    exceptId === undefined
      ? get<{ id: string }>(db, 'SELECT id FROM auth_profiles WHERE name = ?', [name])
      : get<{ id: string }>(db, 'SELECT id FROM auth_profiles WHERE name = ? AND id <> ?', [name, exceptId]);
  return row !== null;
}

export function countAuthProfiles(db: DatabaseSync): number {
  const row = get<{ total: number }>(db, 'SELECT COUNT(*) AS total FROM auth_profiles');
  return Number(row?.total ?? 0);
}

export function insertAuthProfile(db: DatabaseSync, input: CreateAuthProfileRecord): AuthProfileRecord {
  if (authProfileNameTaken(db, input.name)) {
    throw new AppError('VALIDATION_FAILED', '同名登录态档案已存在：' + input.name, [
      { path: 'name', message: '档案名必须唯一' },
    ]);
  }
  const id = input.id ?? newId('authProfile');
  const now = isoNow();
  run(
    db,
    'INSERT INTO auth_profiles(id, name, source, saved_at, expires_at, size_bytes, sha256, domains_json, origins_json, has_indexeddb, verified_at, verify_url, rel_path, created_at, updated_at, has_session_storage, session_storage_origins_json, session_storage_bytes, session_storage_captured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      id,
      input.name,
      input.source,
      input.savedAt,
      input.expiresAt,
      input.sizeBytes,
      input.sha256,
      jsonText(input.domains),
      jsonText(input.origins),
      boolToInt(input.hasIndexedDB),
      input.verifyUrl,
      input.relPath,
      now,
      now,
      boolToInt(input.hasSessionStorage === true),
      jsonText(input.sessionStorageOrigins ?? []),
      input.sessionStorageBytes ?? 0,
      input.sessionStorageCapturedAt ?? null,
    ],
  );
  const created = getAuthProfileRecord(db, id);
  if (created === null) throw new AppError('INTERNAL_ERROR', '档案写入后无法读回（数据库异常）');
  return created;
}

export function getAuthProfileRecord(db: DatabaseSync, id: string): AuthProfileRecord | null {
  const row = get<AuthProfileRow>(db, 'SELECT * FROM auth_profiles WHERE id = ?', [id]);
  return row === null ? null : mapProfile(row);
}

/** 必须存在的读取：不存在抛 404 AUTH_PROFILE_NOT_FOUND */
export function requireAuthProfileRecord(db: DatabaseSync, id: string): AuthProfileRecord {
  const record = getAuthProfileRecord(db, id);
  if (record === null) throw new AppError('AUTH_PROFILE_NOT_FOUND', '登录态档案不存在：' + id);
  return record;
}

export function listAuthProfiles(db: DatabaseSync, query: PaginationQuery): Page<AuthProfileSummary> {
  return paginate<AuthProfileSummary>({
    db,
    select: 'SELECT *',
    from: 'FROM auth_profiles',
    where: [],
    params: [] as SqlValue[],
    orderBy: 'saved_at',
    idColumn: 'id',
    order: query.order,
    cursor: query.cursor,
    limit: query.limit,
    map: (row) => mapProfile(row as unknown as AuthProfileRow).summary,
  });
}

/** 重命名（唯一性同 insert 规则） */
export function renameAuthProfile(db: DatabaseSync, id: string, name: string): AuthProfileRecord {
  requireAuthProfileRecord(db, id);
  if (authProfileNameTaken(db, name, id)) {
    throw new AppError('VALIDATION_FAILED', '同名登录态档案已存在：' + name, [{ path: 'name', message: '档案名必须唯一' }]);
  }
  run(db, 'UPDATE auth_profiles SET name = ?, updated_at = ? WHERE id = ?', [name, isoNow(), id]);
  return requireAuthProfileRecord(db, id);
}

/** 记录校验结论（verifyUrl 允许为空 = 未指定校验地址） */
export function markAuthProfileVerified(
  db: DatabaseSync,
  id: string,
  input: { verifyUrl: string | null; verifiedAt: string },
): AuthProfileRecord {
  requireAuthProfileRecord(db, id);
  run(db, 'UPDATE auth_profiles SET verify_url = ?, verified_at = ?, updated_at = ? WHERE id = ?', [
    input.verifyUrl,
    input.verifiedAt,
    isoNow(),
    id,
  ]);
  return requireAuthProfileRecord(db, id);
}

/** 硬删除档案行；返回 relPath 供服务层删文件 */
export function deleteAuthProfile(db: DatabaseSync, id: string): { relPath: string } {
  const record = requireAuthProfileRecord(db, id);
  run(db, 'DELETE FROM auth_profiles WHERE id = ?', [id]);
  return { relPath: record.relPath };
}

/** v4 M5：删除档案时清空所有引用它的系统设置（避免悬挂引用导致 status/plan 抛错） */
export function clearAuthProfileRefs(db: DatabaseSync, profileId: string): number {
  const rows = run(db, "UPDATE auth_settings SET profile_id = NULL, strategy = 'none', updated_at = ? WHERE profile_id = ?", [
    isoNow(),
    profileId,
  ]);
  return Number(rows.changes ?? 0);
}

export interface AuthProfileStateUpdate {
  savedAt: string;
  expiresAt: string | null;
  sizeBytes: number;
  sha256: string;
  domains: string[];
  origins: string[];
  hasIndexedDB: boolean;
  /** v5：sidecar 元数据（refresh 时一并覆盖；空采集 → false/[]/0/null） */
  hasSessionStorage?: boolean;
  sessionStorageOrigins?: string[];
  sessionStorageBytes?: number;
  sessionStorageCapturedAt?: string | null;
}

/**
 * 原地更新档案摘要（refresh 用）：id / rel_path / name / source 不变，只换存档内容相关字段。
 * verified_at 置空——内容已变，旧的校验结论不再成立。
 */
export function replaceAuthProfileState(
  db: DatabaseSync,
  id: string,
  input: AuthProfileStateUpdate,
): AuthProfileRecord {
  requireAuthProfileRecord(db, id);
  run(
    db,
    'UPDATE auth_profiles SET saved_at = ?, expires_at = ?, size_bytes = ?, sha256 = ?, domains_json = ?, origins_json = ?, has_indexeddb = ?, verified_at = NULL, updated_at = ?, has_session_storage = ?, session_storage_origins_json = ?, session_storage_bytes = ?, session_storage_captured_at = ? WHERE id = ?',
    [
      input.savedAt,
      input.expiresAt,
      input.sizeBytes,
      input.sha256,
      jsonText(input.domains),
      jsonText(input.origins),
      boolToInt(input.hasIndexedDB),
      isoNow(),
      boolToInt(input.hasSessionStorage === true),
      jsonText(input.sessionStorageOrigins ?? []),
      input.sessionStorageBytes ?? 0,
      input.sessionStorageCapturedAt ?? null,
      id,
    ],
  );
  return requireAuthProfileRecord(db, id);
}

// ---------------------------------------------------------------------------
// auth_settings（每系统一行；system_id 即主键 → 天然唯一）
// ---------------------------------------------------------------------------

function mapSettings(row: AuthSettingsRow): AuthSettings {
  return {
    strategy: row.strategy as AuthSettings['strategy'],
    profileId: row.profile_id,
    loginCaseId: row.login_case_id,
    localSource: row.local_source as AuthSettings['localSource'],
    allowLocalBrowser: intToBool(row.allow_local_browser),
    autoRefresh: intToBool(row.auto_refresh),
    verifyUrl: row.verify_url,
    enabled: intToBool(row.enabled),
    injectSessionStorage: row.inject_session_storage === 'off' ? 'off' : 'auto',
    updatedAt: row.updated_at,
  };
}

/** 未配置时返回 null（服务层按 strategy='none' 合成默认视图） */
export function getAuthSettings(db: DatabaseSync, systemId: string): AuthSettings | null {
  const row = get<AuthSettingsRow>(db, 'SELECT * FROM auth_settings WHERE system_id = ?', [systemId]);
  return row === null ? null : mapSettings(row);
}

/**
 * v5：写入设置的入参。契约 `putAuthSettingsRequestSchema` 里 `injectSessionStorage` 有默认值（'auto'），
 * HTTP 层解析后必有；内部调用（旧测试/服务层）可省略 → 这里放宽为可选，缺省按 'auto' 落库。
 */
export type AuthSettingsInput = Omit<PutAuthSettingsRequest, 'injectSessionStorage'> & {
  injectSessionStorage?: PutAuthSettingsRequest['injectSessionStorage'];
};

/** upsert：系统必须存在且未软删（否则 404 SYSTEM_NOT_FOUND） */
export function putAuthSettings(db: DatabaseSync, systemId: string, input: AuthSettingsInput): AuthSettings {
  const system = get<{ id: string }>(db, 'SELECT id FROM systems WHERE id = ? AND deleted_at IS NULL', [systemId]);
  if (system === null) throw new AppError('SYSTEM_NOT_FOUND', '被测系统不存在或已删除：' + systemId);
  const now = isoNow();
  run(
    db,
    'INSERT INTO auth_settings(system_id, strategy, profile_id, login_case_id, local_source, allow_local_browser, auto_refresh, verify_url, enabled, updated_at, inject_session_storage) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(system_id) DO UPDATE SET strategy = excluded.strategy, profile_id = excluded.profile_id, login_case_id = excluded.login_case_id, local_source = excluded.local_source, allow_local_browser = excluded.allow_local_browser, auto_refresh = excluded.auto_refresh, verify_url = excluded.verify_url, enabled = excluded.enabled, updated_at = excluded.updated_at, inject_session_storage = excluded.inject_session_storage',
    [
      systemId,
      input.strategy,
      input.profileId ?? null,
      input.loginCaseId ?? null,
      input.localSource,
      boolToInt(input.allowLocalBrowser),
      boolToInt(input.autoRefresh),
      input.verifyUrl ?? null,
      boolToInt(input.enabled),
      now,
      input.injectSessionStorage === 'off' ? 'off' : 'auto',
    ],
  );
  const saved = getAuthSettings(db, systemId);
  if (saved === null) throw new AppError('INTERNAL_ERROR', '登录态设置写入后无法读回（数据库异常）');
  return saved;
}

/** 删除系统设置（系统删除/重置时用）；不存在时幂等 */
export function deleteAuthSettings(db: DatabaseSync, systemId: string): void {
  run(db, 'DELETE FROM auth_settings WHERE system_id = ?', [systemId]);
}

/** 引用某档案的系统 id 列表（删除档案前的占用提示；运行时占用由服务层判断） */
export function listSystemIdsUsingProfile(db: DatabaseSync, profileId: string): string[] {
  return all<{ system_id: string }>(
    db,
    'SELECT system_id FROM auth_settings WHERE profile_id = ? ORDER BY system_id ASC',
    [profileId],
  ).map((row) => row.system_id);
}
