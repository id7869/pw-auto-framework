import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, migrate, openDatabase } from '../db/database.ts';
import { all } from '../db/sql.ts';
import { AppError } from '../errors.ts';
import {
  authProfileNameTaken,
  countAuthProfiles,
  deleteAuthProfile,
  deleteAuthSettings,
  getAuthProfileRecord,
  getAuthSettings,
  insertAuthProfile,
  listAuthProfiles,
  listSystemIdsUsingProfile,
  markAuthProfileVerified,
  putAuthSettings,
  renameAuthProfile,
} from '../repositories/auth-profiles.ts';
import {
  findSystemsByHost,
  getSystemById,
  insertSystem,
  listEnabledSystems,
  listSystems,
  requireSystem,
  softDeleteSystem,
  updateSystem,
} from '../repositories/systems.ts';
import { cleanupDir, makeTempDir } from './helpers.ts';

const ISO = '2026-11-26T04:00:00.000Z';
const SHA = 'a'.repeat(64);

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) closeDatabase(db);
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

function freshDb(): DatabaseSync {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const db = openDatabase(dataDir);
  dbs.push(db);
  return db;
}

function profileInput(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    source: 'cdp' as const,
    savedAt: ISO,
    expiresAt: null,
    sizeBytes: 813,
    sha256: SHA,
    domains: ['127.0.0.1'],
    origins: ['http://127.0.0.1:4173'],
    hasIndexedDB: true,
    verifyUrl: null,
    relPath: 'auth-profiles/' + name + '.json',
    ...overrides,
  };
}

describe('DB v3 迁移（auth-systems）', () => {
  it('版本 1..11 全部记录，重复 migrate 幂等（ALTER 不会重复执行）', () => {
    const dataDir = makeTempDir();
    dirs.push(dataDir);
    const db = openDatabase(dataDir);
    dbs.push(db);

    const versions = () =>
      all<{ version: number }>(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) => Number(row.version));
    // v4（semantics）/ v5（目标泛化）/ v6（cases.config_json）/ v7（定位预检 + 基线台账）/ v8（Fact Base）/ v9（P1 用例列）/ v10（flaky 索引）/ v11（分片汇总列）/ v12（归因列）/ v13（升级轨迹列）/ v14（通道矩阵列）/ v15（控件能力档案表）/ v16（sessionStorage sidecar 元数据）→ 1..16
    expect(versions()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

    // 已应用过的迁移再次执行必须直接跳过（否则 ALTER TABLE 会抛 duplicate column name）
    expect(() => migrate(db)).not.toThrow();
    expect(versions()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('关闭后重开（真实重启路径）不重复迁移，表/列/唯一索引齐全', () => {
    const dataDir = makeTempDir();
    dirs.push(dataDir);
    const first = openDatabase(dataDir);
    closeDatabase(first);

    const db = openDatabase(dataDir);
    dbs.push(db);

    const versions = all<{ version: number }>(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) =>
      Number(row.version),
    );
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

    const tables = all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
    expect(tables).toEqual(expect.arrayContaining(['systems', 'auth_profiles', 'auth_settings']));

    const caseColumns = all<{ name: string }>(db, "SELECT * FROM pragma_table_info('cases')").map((row) => row.name);
    expect(caseColumns).toEqual(expect.arrayContaining(['system_id', 'auth_mode', 'auth_profile_id']));

    const systemsIndexes = all<{ name: string }>(db, "SELECT * FROM pragma_index_list('systems')").map((row) => row.name);
    expect(systemsIndexes).toContain('idx_systems_name');

    const profileIndexes = all<{ name: string; unique: number }>(db, "SELECT * FROM pragma_index_list('auth_profiles')");
    const nameIndex = profileIndexes.find((row) => row.name === 'uq_auth_profiles_name');
    expect(nameIndex).toBeDefined();
    expect(Number(nameIndex?.unique)).toBe(1);

    const settingsIndexes = all<{ name: string; unique: number }>(db, "SELECT * FROM pragma_index_list('auth_settings')");
    const systemIndex = settingsIndexes.find((row) => row.name === 'uq_auth_settings_system');
    expect(systemIndex).toBeDefined();
    expect(Number(systemIndex?.unique)).toBe(1);
  });
});

describe('v5 迁移 16：sessionStorage sidecar 元数据列', () => {
  it('新库：三张表新列齐全；不传 sidecar 字段的旧行读出默认 false/[]/0/null（C4/C9）', () => {
    const db = freshDb();
    const columnsOf = (table: string): string[] =>
      all<{ name: string }>(db, "SELECT name FROM pragma_table_info('" + table + "')").map((row) => row.name);
    expect(columnsOf('auth_profiles')).toEqual(
      expect.arrayContaining([
        'has_session_storage',
        'session_storage_origins_json',
        'session_storage_bytes',
        'session_storage_captured_at',
      ]),
    );
    expect(columnsOf('auth_settings')).toContain('inject_session_storage');
    expect(columnsOf('runs')).toContain('session_storage_injected');
    // 重复 migrate 幂等（ALTER 不会重复执行）
    expect(() => migrate(db)).not.toThrow();

    const legacy = insertAuthProfile(db, profileInput('旧档案'));
    expect(legacy.summary.hasSessionStorage).toBe(false);
    expect(legacy.summary.sessionStorageOrigins).toEqual([]);
    expect(legacy.summary.sessionStorageBytes).toBe(0);
    expect(legacy.summary.sessionStorageCapturedAt).toBeNull();

    const withSeed = insertAuthProfile(
      db,
      profileInput('新档案', {
        hasSessionStorage: true,
        sessionStorageOrigins: ['http://127.0.0.1:4174'],
        sessionStorageBytes: 123,
        sessionStorageCapturedAt: '2026-12-16T04:00:00.000Z',
      }),
    );
    expect(withSeed.summary.hasSessionStorage).toBe(true);
    expect(withSeed.summary.sessionStorageOrigins).toEqual(['http://127.0.0.1:4174']);
    expect(withSeed.summary.sessionStorageBytes).toBe(123);
    expect(withSeed.summary.sessionStorageCapturedAt).toBe('2026-12-16T04:00:00.000Z');
  });

  it('auth_settings.inject_session_storage：缺省 auto，off 可写可读回', () => {
    const db = freshDb();
    const system = insertSystem(db, { name: 'S', baseUrl: 'http://127.0.0.1:4174', domains: ['127.0.0.1'], enabled: true });
    const saved = putAuthSettings(db, system.id, {
      strategy: 'none',
      localSource: 'cdp',
      allowLocalBrowser: false,
      autoRefresh: true,
      enabled: true,
    });
    expect(saved.injectSessionStorage).toBe('auto');
    const off = putAuthSettings(db, system.id, {
      strategy: 'none',
      localSource: 'cdp',
      allowLocalBrowser: false,
      autoRefresh: true,
      enabled: true,
      injectSessionStorage: 'off',
    });
    expect(off.injectSessionStorage).toBe('off');
    expect(getAuthSettings(db, system.id)?.injectSessionStorage).toBe('off');
  });
});

describe('repositories/systems CRUD 往返', () => {
  it('创建/读取/列表/更新/软删除 + 域名推断', () => {
    const db = freshDb();
    const created = insertSystem(db, {
      name: '系统 A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
      enabled: true,
    });
    expect(created.id).toMatch(/^sys_[0-9a-f]{32}$/);
    expect(created.deletedAt).toBeNull();
    expect(getSystemById(db, created.id)?.name).toBe('系统 A');

    const disabled = insertSystem(db, {
      name: '系统 B',
      baseUrl: 'https://b.example.com',
      domains: ['b.example.com'],
      enabled: false,
    });

    const page = listSystems(db, { limit: 20, order: 'desc' });
    expect(page.items).toHaveLength(2);
    expect(page.hasMore).toBe(false);

    const onlyDisabled = listSystems(db, { limit: 20, order: 'desc', enabled: false });
    expect(onlyDisabled.items.map((item) => item.id)).toEqual([disabled.id]);

    const byName = listSystems(db, { limit: 20, order: 'desc', q: '系统 A' });
    expect(byName.items.map((item) => item.id)).toEqual([created.id]);

    const updated = updateSystem(db, created.id, { name: '系统 A2', domains: ['a.example.com', 'a2.example.com'] });
    expect(updated.name).toBe('系统 A2');
    expect(updated.domains).toEqual(['a.example.com', 'a2.example.com']);
    expect(updated.updatedAt >= created.updatedAt).toBe(true);

    // 域名推断：只认启用系统；端口/大小写规则来自 contracts
    expect(listEnabledSystems(db).map((item) => item.id)).toEqual([created.id]);
    expect(findSystemsByHost(db, 'A.Example.com').map((item) => item.id)).toEqual([created.id]);
    expect(findSystemsByHost(db, 'a.example.com:8443').map((item) => item.id)).toEqual([created.id]);
    expect(findSystemsByHost(db, 'b.example.com')).toHaveLength(0);
    expect(findSystemsByHost(db, 'unknown.test')).toHaveLength(0);

    softDeleteSystem(db, created.id);
    expect(getSystemById(db, created.id)).toBeNull();
    expect(() => requireSystem(db, created.id)).toThrowError(AppError);
    expect(findSystemsByHost(db, 'a.example.com')).toHaveLength(0);

    // 重复删除幂等；不存在的系统 404
    expect(() => softDeleteSystem(db, created.id)).not.toThrow();
    expect(() => softDeleteSystem(db, 'sys_missing')).toThrowError(AppError);
  });
});

describe('repositories/auth-profiles CRUD 往返', () => {
  it('创建/读取/列表/改名/校验/删除；同名被拒', () => {
    const db = freshDb();
    const first = insertAuthProfile(db, profileInput('档案 A'));
    expect(first.summary.id).toMatch(/^authprof_[0-9a-f]{32}$/);
    expect(first.summary.hasIndexedDB).toBe(true);
    expect(first.summary.source).toBe('cdp');
    expect(first.relPath).toBe('auth-profiles/档案 A.json');
    expect(countAuthProfiles(db)).toBe(1);

    const second = insertAuthProfile(db, profileInput('档案 B', { source: 'cli', hasIndexedDB: false }));
    expect(second.summary.source).toBe('cli');

    expect(authProfileNameTaken(db, '档案 A')).toBe(true);
    expect(authProfileNameTaken(db, '档案 A', first.summary.id)).toBe(false);
    expect(() => insertAuthProfile(db, profileInput('档案 A'))).toThrowError(AppError);

    const renamed = renameAuthProfile(db, second.summary.id, '档案 B2');
    expect(renamed.summary.name).toBe('档案 B2');
    expect(() => renameAuthProfile(db, second.summary.id, '档案 A')).toThrowError(AppError);

    const verified = markAuthProfileVerified(db, first.summary.id, {
      verifyUrl: 'https://a.example.com/protected',
      verifiedAt: ISO,
    });
    expect(verified.summary.verifiedAt).toBe(ISO);
    expect(verified.summary.verifyUrl).toBe('https://a.example.com/protected');

    const page = listAuthProfiles(db, { limit: 10, order: 'desc' });
    expect(page.items).toHaveLength(2);
    expect(page.hasMore).toBe(false);

    const deleted = deleteAuthProfile(db, first.summary.id);
    expect(deleted.relPath).toBe('auth-profiles/档案 A.json');
    expect(getAuthProfileRecord(db, first.summary.id)).toBeNull();
    expect(countAuthProfiles(db)).toBe(1);
    expect(() => deleteAuthProfile(db, first.summary.id)).toThrowError(AppError);
  });

  it('列表分页游标可用（limit 1 时 hasMore=true）', () => {
    const db = freshDb();
    insertAuthProfile(db, profileInput('p1'));
    insertAuthProfile(db, profileInput('p2', { savedAt: '2026-11-26T05:00:00.000Z' }));

    const page1 = listAuthProfiles(db, { limit: 1, order: 'desc' });
    expect(page1.items).toHaveLength(1);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = listAuthProfiles(db, { limit: 1, order: 'desc', cursor: page1.nextCursor ?? undefined });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0]?.id).not.toBe(page1.items[0]?.id);
  });
});

describe('repositories/auth-profiles auth_settings 往返', () => {
  it('未配置为 null；首次写入/覆盖写入/删除/引用查询', () => {
    const db = freshDb();
    const system = insertSystem(db, {
      name: '系统 A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
      enabled: true,
    });
    const profile = insertAuthProfile(db, profileInput('档案 A'));

    expect(getAuthSettings(db, system.id)).toBeNull();

    const saved = putAuthSettings(db, system.id, {
      strategy: 'local-browser',
      profileId: profile.summary.id,
      localSource: 'cdp',
      allowLocalBrowser: false,
      autoRefresh: true,
      enabled: true,
    });
    expect(saved.strategy).toBe('local-browser');
    expect(saved.profileId).toBe(profile.summary.id);
    expect(saved.loginCaseId).toBeNull();
    expect(saved.verifyUrl).toBeNull();
    expect(saved.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(listSystemIdsUsingProfile(db, profile.summary.id)).toEqual([system.id]);

    // upsert：同一 system_id 只保留一行
    const replaced = putAuthSettings(db, system.id, {
      strategy: 'setup',
      loginCaseId: 'case_login',
      localSource: 'extension',
      allowLocalBrowser: true,
      autoRefresh: false,
      verifyUrl: 'https://a.example.com/protected',
      enabled: false,
    });
    expect(replaced.strategy).toBe('setup');
    expect(replaced.profileId).toBeNull();
    expect(replaced.loginCaseId).toBe('case_login');
    expect(replaced.localSource).toBe('extension');
    expect(replaced.allowLocalBrowser).toBe(true);
    expect(replaced.autoRefresh).toBe(false);
    expect(replaced.enabled).toBe(false);
    expect(replaced.verifyUrl).toBe('https://a.example.com/protected');
    expect(all(db, 'SELECT system_id FROM auth_settings')).toHaveLength(1);
    expect(listSystemIdsUsingProfile(db, profile.summary.id)).toEqual([]);

    deleteAuthSettings(db, system.id);
    expect(getAuthSettings(db, system.id)).toBeNull();
    expect(() => deleteAuthSettings(db, system.id)).not.toThrow();

    // 系统不存在或已软删 → 404 SYSTEM_NOT_FOUND
    expect(() => putAuthSettings(db, 'sys_missing', { strategy: 'none', localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true })).toThrowError(AppError);
    softDeleteSystem(db, system.id);
    expect(() => putAuthSettings(db, system.id, { strategy: 'none', localSource: 'cdp', allowLocalBrowser: false, autoRefresh: true, enabled: true })).toThrowError(AppError);
  });
});
