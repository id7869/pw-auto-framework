/**
 * v5：sessionStorage 侧路种子（sidecar）契约单测（docs/SESSION_STORAGE_AUTH_CONTRACT.md §6.1）。
 *
 * 锁定三件事：
 * 1. 新 schema 的边界与上限（与 SESSION_SEED_LIMITS 同源，防两处漂移）；
 * 2. upload 入参不接受 source（服务端强制 'upload'）；
 * 3. 旧档案/旧响应/旧运行快照（无新字段）仍可解析（C5：只增可选字段）。
 */

import { describe, expect, it } from 'vitest';
import {
  authSessionOriginMismatchMessage,
  AUTH_SESSION_STORAGE_EMPTY_MESSAGE,
  AUTH_SESSION_NOTICE_MAX_LENGTH,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  INJECT_SESSION_STORAGE_MODES,
  SESSION_SEED_FORMAT,
  SESSION_SEED_LIMITS,
  SESSION_SEED_SOURCES,
  authProfileSummarySchema,
  authSettingsSchema,
  authStatusResponseSchema,
  clampAuthSessionNotice,
  normalizeSessionSeedOrigin,
  putAuthSettingsRequestSchema,
  runAuthSnapshotSchema,
  sessionStorageSeedSchema,
  uploadAuthProfileRequestSchema,
  uploadSessionStorageSeedSchema,
  verifyAuthProfileResponseSchema,
} from '../index.ts';

const ORIGIN = 'http://172.31.240.153:8012';

function item(index: number): { name: string; value: string } {
  return { name: 'k' + String(index), value: 'v' + String(index) };
}

function seed(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: SESSION_SEED_FORMAT,
    capturedAt: '2026-12-16T04:00:00.000Z',
    source: 'setup',
    origins: [{ origin: ORIGIN, items: [{ name: 'token', value: 'tok-1' }] }],
    ...overrides,
  };
}

describe('sessionStorageSeedSchema · 合法样例', () => {
  it('最小合法样例通过，且常量取值与契约一致', () => {
    expect(SESSION_SEED_FORMAT).toBe('pw-auto-session-storage/1');
    expect([...SESSION_SEED_SOURCES]).toEqual(['setup', 'cdp', 'upload']);
    expect([...INJECT_SESSION_STORAGE_MODES]).toEqual(['auto', 'off']);
    expect(sessionStorageSeedSchema.safeParse(seed()).success).toBe(true);
    // 空采集（origins: []）是合法文件态：用于区分「采集过但为空」与「没采集过」
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: [] })).success).toBe(true);
  });

  it('三种 source 都接受；未知 source 拒绝', () => {
    for (const source of ['setup', 'cdp', 'upload']) {
      expect(sessionStorageSeedSchema.safeParse(seed({ source })).success).toBe(true);
    }
    expect(sessionStorageSeedSchema.safeParse(seed({ source: 'cli' })).success).toBe(false);
  });
});

describe('sessionStorageSeedSchema · 上限与非法输入', () => {
  it('format 是版本闸门：不等于 pw-auto-session-storage/1 一律拒绝', () => {
    expect(sessionStorageSeedSchema.safeParse(seed({ format: 'pw-auto-session-storage/2' })).success).toBe(false);
    expect(sessionStorageSeedSchema.safeParse(seed({ format: undefined })).success).toBe(false);
  });

  it('origins 上限 50：50 通过、51 拒绝', () => {
    const make = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ origin: 'http://h' + String(index) + '.example.com', items: [] }));
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: make(SESSION_SEED_LIMITS.maxOrigins) })).success).toBe(true);
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: make(SESSION_SEED_LIMITS.maxOrigins + 1) })).success).toBe(false);
  });

  it('单 origin items 上限 200：200 通过、201 拒绝', () => {
    const make = (count: number) => [{ origin: ORIGIN, items: Array.from({ length: count }, (_, index) => item(index)) }];
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: make(SESSION_SEED_LIMITS.maxItemsPerOrigin) })).success).toBe(true);
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: make(SESSION_SEED_LIMITS.maxItemsPerOrigin + 1) })).success).toBe(false);
  });

  it('name 长度上限 256：256 通过、257 拒绝；空 name 拒绝', () => {
    const at = (length: number) => seed({ origins: [{ origin: ORIGIN, items: [{ name: 'a'.repeat(length), value: 'v' }] }] });
    expect(sessionStorageSeedSchema.safeParse(at(SESSION_SEED_LIMITS.maxNameLength)).success).toBe(true);
    expect(sessionStorageSeedSchema.safeParse(at(SESSION_SEED_LIMITS.maxNameLength + 1)).success).toBe(false);
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: [{ origin: ORIGIN, items: [{ name: '', value: 'v' }] }] })).success).toBe(false);
  });

  it('value 长度上限 65536（64 KiB，t11 由 8192 提升）：上限通过、上限+1 拒绝', () => {
    const at = (length: number) => seed({ origins: [{ origin: ORIGIN, items: [{ name: 'token', value: 'v'.repeat(length) }] }] });
    expect(sessionStorageSeedSchema.safeParse(at(SESSION_SEED_LIMITS.maxValueLength)).success).toBe(true);
    expect(sessionStorageSeedSchema.safeParse(at(SESSION_SEED_LIMITS.maxValueLength + 1)).success).toBe(false);
    // ETMS 真实量级：appUserInfo 13322 / routers 12925 字符必须通过（旧上限 8192 会把整份 sidecar 判 invalid）
    expect(sessionStorageSeedSchema.safeParse(at(13322)).success).toBe(true);
    expect(sessionStorageSeedSchema.safeParse(at(12925)).success).toBe(true);
  });

  it('origin 必须是可归一的 http/https 源：ftp/javascript/about:blank/相对串都拒绝', () => {
    for (const origin of ['ftp://a.example.com', 'javascript:alert(1)', 'about:blank', 'not a url', '']) {
      const bad = seed({ origins: [{ origin, items: [] }] });
      expect(sessionStorageSeedSchema.safeParse(bad).success, origin).toBe(false);
    }
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: [{ origin: 'https://a.example.com/path', items: [] }] })).success).toBe(true);
  });

  it('strict：顶层 / origin / item 多出未知键一律拒绝', () => {
    expect(sessionStorageSeedSchema.safeParse(seed({ extra: 1 })).success).toBe(false);
    expect(sessionStorageSeedSchema.safeParse(seed({ origins: [{ origin: ORIGIN, items: [], extra: 1 }] })).success).toBe(false);
    expect(
      sessionStorageSeedSchema.safeParse(seed({ origins: [{ origin: ORIGIN, items: [{ name: 'a', value: 'b', extra: 1 }] }] })).success,
    ).toBe(false);
  });
});

describe('uploadSessionStorageSeedSchema · 上传入参不是文件态', () => {
  it('不传 source 通过；传 source 拒绝（服务端强制 upload）', () => {
    const base = { origins: [{ origin: ORIGIN, items: [{ name: 'token', value: 'v' }] }] };
    expect(uploadSessionStorageSeedSchema.safeParse(base).success).toBe(true);
    expect(uploadSessionStorageSeedSchema.safeParse({ ...base, source: 'upload' }).success).toBe(false);
    expect(uploadSessionStorageSeedSchema.safeParse({ ...base, source: 'setup' }).success).toBe(false);
  });

  it('format 可缺省；传了就必须正确', () => {
    const base = { origins: [] };
    expect(uploadSessionStorageSeedSchema.safeParse(base).success).toBe(true);
    expect(uploadSessionStorageSeedSchema.safeParse({ ...base, format: SESSION_SEED_FORMAT }).success).toBe(true);
    expect(uploadSessionStorageSeedSchema.safeParse({ ...base, format: 'v0' }).success).toBe(false);
  });

  it('capturedAt 可缺省；传了必须是 ISO；origins 必填且 ≤50', () => {
    expect(uploadSessionStorageSeedSchema.safeParse({ capturedAt: '2026-12-16T04:00:00.000Z', origins: [] }).success).toBe(true);
    expect(uploadSessionStorageSeedSchema.safeParse({ capturedAt: 'yesterday', origins: [] }).success).toBe(false);
    expect(uploadSessionStorageSeedSchema.safeParse({}).success).toBe(false);
    const many = Array.from({ length: SESSION_SEED_LIMITS.maxOrigins + 1 }, (_, index) => ({
      origin: 'http://h' + String(index) + '.example.com',
      items: [],
    }));
    expect(uploadSessionStorageSeedSchema.safeParse({ origins: many }).success).toBe(false);
  });

  it('uploadAuthProfileRequestSchema 可选接收 sessionStorage（旧请求不带该字段仍通过）', () => {
    const legacy = { name: 'p', storageState: { cookies: [], origins: [] } };
    expect(uploadAuthProfileRequestSchema.safeParse(legacy).success).toBe(true);
    const withSeed = { ...legacy, sessionStorage: { origins: [{ origin: ORIGIN, items: [{ name: 'token', value: 'v' }] }] } };
    expect(uploadAuthProfileRequestSchema.safeParse(withSeed).success).toBe(true);
    expect(uploadAuthProfileRequestSchema.safeParse({ ...legacy, sessionStorage: { origins: [], source: 'setup' } }).success).toBe(false);
  });
});

describe('SESSION_SEED_LIMITS 与 schema 边界一致', () => {
  it('常量取值与契约 §2.3 一致', () => {
    expect(SESSION_SEED_LIMITS.maxBytes).toBe(1048576);
    expect(SESSION_SEED_LIMITS.maxOrigins).toBe(50);
    expect(SESSION_SEED_LIMITS.maxItemsPerOrigin).toBe(200);
    expect(SESSION_SEED_LIMITS.maxNameLength).toBe(256);
    // t11：8192 → 65536（真实业务系统 10–30 KB 的 JSON 值很常见；其余上限不变）
    expect(SESSION_SEED_LIMITS.maxValueLength).toBe(65536);
    expect(SESSION_SEED_LIMITS.maxBytes).toBe(1048576);
    expect(SESSION_SEED_LIMITS.maxOrigins).toBe(50);
    expect(SESSION_SEED_LIMITS.maxItemsPerOrigin).toBe(200);
    expect(SESSION_SEED_LIMITS.maxOriginLength).toBe(2048);
  });

  it('normalizeSessionSeedOrigin 与 schema 同口径', () => {
    expect(normalizeSessionSeedOrigin('http://a.example.com:8080/x?y=1')).toBe('http://a.example.com:8080');
    expect(normalizeSessionSeedOrigin('ftp://a.example.com')).toBeNull();
    expect(normalizeSessionSeedOrigin('nope')).toBeNull();
  });
});

describe('向后兼容（C5）：旧响应仍可解析', () => {
  it('无 4 个新字段的档案摘要可解析（authProfileSummarySchema）', () => {
    const legacy = {
      id: 'authprof_legacy',
      name: '旧档案',
      source: 'cli',
      savedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: null,
      sizeBytes: 12,
      sha256: 'a'.repeat(64),
      domains: ['a.example.com'],
      origins: ['http://a.example.com'],
      hasIndexedDB: false,
      verifiedAt: null,
      verifyUrl: null,
    };
    const parsed = authProfileSummarySchema.safeParse(legacy);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.hasSessionStorage).toBeUndefined();
  });

  it('无 sessionStorage / sessionStorageNotice 的 status 响应可解析；旧 settings 可解析', () => {
    const settings = {
      strategy: 'none',
      profileId: null,
      loginCaseId: null,
      localSource: 'cdp',
      allowLocalBrowser: false,
      autoRefresh: true,
      verifyUrl: null,
      enabled: true,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    expect(authSettingsSchema.safeParse(settings).success).toBe(true);
    const legacyStatus = {
      systemId: 'sys_1',
      settings,
      status: 'disabled',
      profile: null,
      ageMs: null,
      expiresInMs: null,
      refreshable: false,
      localBrowserAvailable: false,
      reason: null,
    };
    const parsed = authStatusResponseSchema.safeParse(legacyStatus);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.sessionStorage).toBeUndefined();
    expect(parsed.data.sessionStorageNotice).toBeUndefined();
  });

  it('新字段可被解析：status.sessionStorage / summary 四字段 / verify.sessionSeedApplied', () => {
    const status = {
      systemId: 'sys_1',
      settings: {
        strategy: 'setup',
        profileId: null,
        loginCaseId: 'case_login',
        localSource: 'cdp',
        allowLocalBrowser: false,
        autoRefresh: true,
        verifyUrl: null,
        enabled: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
        injectSessionStorage: 'auto',
      },
      status: 'ready',
      profile: null,
      ageMs: 1000,
      expiresInMs: null,
      refreshable: true,
      localBrowserAvailable: false,
      reason: null,
      sessionStorage: { present: true, origins: [ORIGIN], capturedAt: '2026-12-16T04:00:00.000Z' },
      sessionStorageNotice: null,
    };
    expect(authStatusResponseSchema.safeParse(status).success).toBe(true);
    expect(verifyAuthProfileResponseSchema.safeParse({ ok: true, status: 'ready', verifiedAt: null, redirectedTo: null, reason: null }).success).toBe(true);
    expect(
      verifyAuthProfileResponseSchema.safeParse({ ok: true, status: 'ready', verifiedAt: null, redirectedTo: null, reason: null, sessionSeedApplied: true })
        .success,
    ).toBe(true);
  });

  it('无 sessionStorageInjected 的 run 登录态快照可解析；有该字段也可解析', () => {
    const legacy = {
      strategy: 'local-browser',
      profileId: 'authprof_x',
      profileName: '档案',
      source: 'cdp',
      savedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: null,
    };
    expect(runAuthSnapshotSchema.safeParse(legacy).success).toBe(true);
    const withFlag = runAuthSnapshotSchema.safeParse({ ...legacy, sessionStorageInjected: true });
    expect(withFlag.success).toBe(true);
    if (withFlag.success) expect(withFlag.data.sessionStorageInjected).toBe(true);
  });

  it('putAuthSettingsRequestSchema：injectSessionStorage 缺省 auto，off 可写', () => {
    const base = { strategy: 'none' };
    const parsed = putAuthSettingsRequestSchema.parse(base);
    expect(parsed.injectSessionStorage).toBe('auto');
    expect(putAuthSettingsRequestSchema.parse({ ...base, injectSessionStorage: 'off' }).injectSessionStorage).toBe('off');
    expect(putAuthSettingsRequestSchema.safeParse({ ...base, injectSessionStorage: 'always' }).success).toBe(false);
  });
});

describe('新增错误码（只追加）', () => {
  it('3 个新码在 ERROR_CODES 末尾，且 HTTP 映射齐全', () => {
    expect(ERROR_CODES.slice(-3)).toEqual(['AUTH_SESSION_SEED_INVALID', 'AUTH_SESSION_STORAGE_EMPTY', 'AUTH_SESSION_ORIGIN_MISMATCH']);
    for (const code of ERROR_CODES) expect(typeof ERROR_HTTP_STATUS[code]).toBe('number');
    expect(ERROR_HTTP_STATUS.AUTH_SESSION_SEED_INVALID).toBe(422);
    expect(ERROR_HTTP_STATUS.AUTH_SESSION_STORAGE_EMPTY).toBe(409);
    expect(ERROR_HTTP_STATUS.AUTH_SESSION_ORIGIN_MISMATCH).toBe(409);
  });

  it('告警文案带固定码前缀，且不回显任何 value', () => {
    expect(AUTH_SESSION_STORAGE_EMPTY_MESSAGE.startsWith('AUTH_SESSION_STORAGE_EMPTY：')).toBe(true);
    const mismatch = authSessionOriginMismatchMessage(['http://a.example.com'], ['b.example.com']);
    expect(mismatch.startsWith('AUTH_SESSION_ORIGIN_MISMATCH：')).toBe(true);
    expect(mismatch).toContain('http://a.example.com');
    expect(mismatch).toContain('b.example.com');
  });

  /**
   * t4-F4：`sessionStorageNotice` 契约上限 max(500)，而 origins（≤50 条）与 domains（≤20 条）拼接会远超。
   * 生成处必须收敛：保留码前缀 + 前若干项 + 「等 N 个」，总长恒 ≤ 500。
   */
  it('多 origin/多 domain 的 mismatch 文案恒 ≤500 字，且保留码前缀与计数', () => {
    const origins = Array.from({ length: 50 }, (_, index) => 'http://host-' + String(index).padStart(2, '0') + '.example.com:8080');
    const domains = Array.from({ length: 20 }, (_, index) => 'target-' + String(index) + '.example.com');
    const message = authSessionOriginMismatchMessage(origins, domains);
    expect(message.length).toBeLessThanOrEqual(AUTH_SESSION_NOTICE_MAX_LENGTH);
    expect(message.length).toBeLessThanOrEqual(500);
    expect(message.startsWith('AUTH_SESSION_ORIGIN_MISMATCH：')).toBe(true);
    // 前 3 项列出，其余只报数量（避免撑爆 notice）
    expect(message).toContain('host-00.example.com');
    expect(message).toContain('等 50 个');
    expect(message).toContain('等 20 个');
    expect(message).not.toContain('host-49.example.com');
  });

  it('clampAuthSessionNotice：短文案原样返回；超长截断并以 … 结尾（仍保留码前缀）', () => {
    expect(clampAuthSessionNotice('AUTH_X：短')).toBe('AUTH_X：短');
    const long = 'AUTH_SESSION_SEED_INVALID：' + 'x'.repeat(900);
    const clamped = clampAuthSessionNotice(long);
    expect(clamped.length).toBe(AUTH_SESSION_NOTICE_MAX_LENGTH);
    expect(clamped.endsWith('…')).toBe(true);
    expect(clamped.startsWith('AUTH_SESSION_SEED_INVALID：')).toBe(true);
    // 常规规模（3 项以内）不触发截断
    expect(authSessionOriginMismatchMessage(['http://a.example.com'], ['a.example.com'])).not.toContain('…');
  });
});
