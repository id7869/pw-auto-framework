/**
 * 登录态（auth）合同：档案摘要、上传/抓取请求、系统级设置、状态视图、运行快照元数据。
 *
 * P0 实测硬约束（docs/research/auth-spike.md §3.4 / §3.7）：
 * - CLI 官方 `state-save` 只产出 cookies + localStorage，**没有 IndexedDB**（且无该选项）；
 * - 只有 CDP（connectOverCDP + storageState({indexedDB:true})）才可能带 IndexedDB。
 * 因此 hasIndexedDB **不允许随手写 true**：抓取侧必须用 authSourceAllowsIndexedDB() 判定/夹紧。
 */

import { z } from 'zod';
import { httpUrlSchema, isoDateTimeSchema, resourceIdSchema } from './common.ts';

/** 抓取方式（仅三种真实存在的抓取通道；上传不是“抓取”） */
export const AUTH_CAPTURE_METHODS = ['cdp', 'cli', 'mcp'] as const;
export type AuthCaptureMethod = (typeof AUTH_CAPTURE_METHODS)[number];
export const authCaptureMethodSchema = z.enum(AUTH_CAPTURE_METHODS);

/** 档案来源 = 手工上传 + 三种抓取方式（记录“这份存档是怎么来的”） */
export const AUTH_PROFILE_SOURCES = ['upload', 'cdp', 'cli', 'mcp'] as const;
export type AuthProfileSource = (typeof AUTH_PROFILE_SOURCES)[number];
export const authProfileSourceSchema = z.enum(AUTH_PROFILE_SOURCES);

/**
 * 恒不可能携带 IndexedDB 的来源：
 * - cli：官方 state-save 内容只有 cookies + localStorage（P0 实测）；
 * - mcp：官方 MCP 走扩展/连接模式，不读取 IndexedDB。
 */
export const AUTH_SOURCES_WITHOUT_INDEXEDDB = ['cli', 'mcp'] as const;

/**
 * 该来源的档案是否**允许** hasIndexedDB=true。
 * cdp 与 upload（文件可能由 CDP 侧产出）允许；cli / mcp 恒 false。
 */
export function authSourceAllowsIndexedDB(source: AuthProfileSource): boolean {
  return !(AUTH_SOURCES_WITHOUT_INDEXEDDB as readonly string[]).includes(source);
}

/** 系统级登录态策略 */
export const AUTH_STRATEGIES = ['local-browser', 'setup', 'none'] as const;
export type AuthStrategy = (typeof AUTH_STRATEGIES)[number];
export const authStrategySchema = z.enum(AUTH_STRATEGIES);

/** 本机浏览器的连接方式 */
export const AUTH_LOCAL_SOURCES = ['cdp', 'extension'] as const;
export type AuthLocalSource = (typeof AUTH_LOCAL_SOURCES)[number];
export const authLocalSourceSchema = z.enum(AUTH_LOCAL_SOURCES);

/** 用例级登录态开关：inherit（按系统继承）/ none（明确不使用登录态） */
export const AUTH_MODES = ['inherit', 'none'] as const;
export type AuthMode = (typeof AUTH_MODES)[number];
export const authModeSchema = z.enum(AUTH_MODES);

/** 档案数量与体积上限（上传路由按 maxBytes 放宽到 5 MiB；全局请求体仍 1 MiB） */
export const AUTH_LIMITS = {
  maxBytes: 5 * 1024 * 1024,
  maxProfiles: 50,
} as const;

/**
 * 官方 storageState 文件结构（Playwright 1.65 落盘 + CDP 抓取产物）。
 *
 * 刻意**不加 .strict()**：官方可能增量字段（如 cookie.partitionKey、indexes 细节），
 * 未知键丢弃而不是判定“档案非法”；必填键与类型仍然严格校验。
 */
export const storageStateCookieSchema = z.object({
  name: z.string().min(1),
  value: z.string(),
  domain: z.string().min(1),
  path: z.string().min(1),
  expires: z.number().optional(),
  httpOnly: z.boolean().optional(),
  secure: z.boolean().optional(),
  sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
});

export type StorageStateCookie = z.infer<typeof storageStateCookieSchema>;

export const storageStateKeyValueSchema = z.object({
  name: z.string(),
  value: z.string(),
});

export const indexedDBIndexSchema = z.object({
  name: z.string(),
  keyPath: z.union([z.string(), z.array(z.string())]).optional(),
  multiEntry: z.boolean().optional(),
  unique: z.boolean().optional(),
});

export const indexedDBRecordSchema = z.object({
  key: z.unknown(),
  value: z.unknown(),
});

export const indexedDBStoreSchema = z.object({
  name: z.string(),
  autoIncrement: z.boolean().optional(),
  records: z.array(indexedDBRecordSchema).optional(),
  indexes: z.array(indexedDBIndexSchema).optional(),
});

export const indexedDBDatabaseSchema = z.object({
  name: z.string(),
  version: z.number().optional(),
  stores: z.array(indexedDBStoreSchema).optional(),
});

export const storageStateOriginSchema = z.object({
  origin: z.string().min(1),
  localStorage: z.array(storageStateKeyValueSchema).optional(),
  /** 仅在抓取时显式开启 indexedDB 才会出现（CDP 路径） */
  indexedDB: z.array(indexedDBDatabaseSchema).optional(),
});

export const storageStateSchema = z.object({
  cookies: z.array(storageStateCookieSchema),
  origins: z.array(storageStateOriginSchema),
});

export type StorageState = z.infer<typeof storageStateSchema>;

/** 档案摘要（对外只回元数据：**禁止**任何 cookie/localStorage 值） */
export const authProfileSummarySchema = z
  .object({
    id: resourceIdSchema,
    name: z.string().min(1).max(100),
    source: authProfileSourceSchema,
    savedAt: isoDateTimeSchema,
    /** 按最小正 cookie 过期时间推导；无过期 cookie 时为 null（不是永不过期承诺） */
    expiresAt: isoDateTimeSchema.nullable(),
    sizeBytes: z.number().int().nonnegative().max(AUTH_LIMITS.maxBytes),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, 'sha256 必须是 64 位小写十六进制'),
    /** 存档覆盖的 cookie 域名（去重、升序） */
    domains: z.array(z.string().min(1).max(200)).max(50),
    /** 存档覆盖的 origin（去重、升序） */
    origins: z.array(z.string().min(1).max(2048)).max(50),
    hasIndexedDB: z.boolean(),
    verifiedAt: isoDateTimeSchema.nullable(),
    verifyUrl: z.string().max(2048).nullable(),
  })
  .strict();

export type AuthProfileSummary = z.infer<typeof authProfileSummarySchema>;

/** 上传既有 storageState（手工路径） */
export const uploadAuthProfileRequestSchema = z
  .object({
    name: z.string().min(1).max(100),
    storageState: storageStateSchema,
    verifyUrl: httpUrlSchema.max(2048).optional(),
  })
  .strict();

export type UploadAuthProfileRequest = z.infer<typeof uploadAuthProfileRequestSchema>;

/** 触发一次抓取（本机浏览器 CDP / CLI state-save / MCP） */
export const captureAuthProfileRequestSchema = z
  .object({
    name: z.string().min(1).max(100),
    method: authCaptureMethodSchema,
    /** CDP 端点；method=cdp 时必填（由服务层校验，避免 schema 造出难懂的条件必填） */
    endpoint: z.string().min(1).max(2048).optional(),
    /** 连接方式：cdp（远调端口）/ extension（浏览器扩展）；method=cli 时忽略 */
    localSource: authLocalSourceSchema.optional(),
    verifyUrl: httpUrlSchema.max(2048).optional(),
    /** 是否尝试抓 IndexedDB；仅 method=cdp 生效，cli/mcp 会被夹紧为 false */
    indexedDB: z.boolean().default(true),
  })
  .strict();

export type CaptureAuthProfileRequest = z.infer<typeof captureAuthProfileRequestSchema>;

export const captureAuthProfileResponseSchema = z
  .object({
    profile: authProfileSummarySchema,
  })
  .strict();

export type CaptureAuthProfileResponse = z.infer<typeof captureAuthProfileResponseSchema>;

export const authProfileListResponseSchema = z
  .object({
    items: z.array(authProfileSummarySchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  })
  .strict();

export type AuthProfileListResponse = z.infer<typeof authProfileListResponseSchema>;

/** 某系统当前的登录态设置（GET /systems/:id/auth） */
export const authSettingsSchema = z
  .object({
    strategy: authStrategySchema,
    profileId: z.string().min(1).max(160).nullable(),
    /** setup 策略下的登录配方用例 */
    loginCaseId: z.string().min(1).max(160).nullable(),
    localSource: authLocalSourceSchema,
    allowLocalBrowser: z.boolean(),
    autoRefresh: z.boolean(),
    verifyUrl: z.string().max(2048).nullable(),
    enabled: z.boolean(),
    updatedAt: isoDateTimeSchema,
  })
  .strict();

export type AuthSettings = z.infer<typeof authSettingsSchema>;

export const putAuthSettingsRequestSchema = z
  .object({
    strategy: authStrategySchema,
    profileId: z.string().min(1).max(160).nullable().optional(),
    loginCaseId: z.string().min(1).max(160).nullable().optional(),
    localSource: authLocalSourceSchema.default('cdp'),
    allowLocalBrowser: z.boolean().default(false),
    autoRefresh: z.boolean().default(true),
    verifyUrl: z.string().max(2048).nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .strict();

export type PutAuthSettingsRequest = z.infer<typeof putAuthSettingsRequestSchema>;

/**
 * 登录态状态（GET /auth/status 与 UI 徽标共用）：
 * - ready：存档可用且未过期；expiring：临近过期；expired：已过期；missing：无存档/文件丢失；
 * - disabled：系统关闭了登录态；unknown：尚未校验。
 */
export const AUTH_STATUSES = ['ready', 'expiring', 'expired', 'missing', 'disabled', 'unknown'] as const;
export type AuthStatus = (typeof AUTH_STATUSES)[number];
export const authStatusSchema = z.enum(AUTH_STATUSES);

export const authStatusResponseSchema = z
  .object({
    systemId: resourceIdSchema,
    settings: authSettingsSchema,
    status: authStatusSchema,
    profile: authProfileSummarySchema.nullable(),
    /** 存档年龄（毫秒）；无存档时为 null */
    ageMs: z.number().int().nonnegative().nullable(),
    /** 距过期剩余毫秒（可为负 = 已过期）；无过期时间/无存档时为 null */
    expiresInMs: z.number().int().nullable(),
    /** 是否具备刷新条件（本机浏览器可用或可跑 setup） */
    refreshable: z.boolean(),
    /** 本机 CDP 端点是否可连（只做探测结论，不返回端点细节） */
    localBrowserAvailable: z.boolean(),
    reason: z.string().max(2000).nullable(),
    /** v4 R3 增量（可选）：是否允许外部 healer 自动修复（status ∈ {ready,expiring} → true） */
    healable: z.boolean().optional(),
  })
  .strict();

export type AuthStatusResponse = z.infer<typeof authStatusResponseSchema>;

export const verifyAuthProfileResponseSchema = z
  .object({
    ok: z.boolean(),
    status: authStatusSchema,
    verifiedAt: isoDateTimeSchema.nullable(),
    /** 被重定向到的地址（登录页探测结论；不含凭据） */
    redirectedTo: z.string().max(2048).nullable(),
    reason: z.string().max(2000).nullable(),
  })
  .strict();

export type VerifyAuthProfileResponse = z.infer<typeof verifyAuthProfileResponseSchema>;

/**
 * 运行快照里的登录态元数据（t5 记录；**不含** cookie/storageState 内容）。
 * 未绑定系统 / 不注入登录态时为 null。
 */
/** v4：登录态解析来源（创建 run 时固化的真实解析结果，仅供展示，不含凭据） */
export const AUTH_RESOLUTIONS = ['default', 'case', 'run', 'suite', 'local-refresh', 'setup', 'none'] as const;
export type AuthResolution = (typeof AUTH_RESOLUTIONS)[number];
export const authResolutionSchema = z.enum(AUTH_RESOLUTIONS);

export const runAuthSnapshotSchema = z
  .object({
    strategy: authStrategySchema,
    profileId: z.string().max(160).nullable(),
    profileName: z.string().max(100).nullable(),
    source: authProfileSourceSchema.nullable(),
    savedAt: isoDateTimeSchema.nullable(),
    expiresAt: isoDateTimeSchema.nullable(),
    /** v4 增量（可选）：本次解析来源 */
    resolution: authResolutionSchema.optional(),
  })
  .strict();

export type RunAuthSnapshot = z.infer<typeof runAuthSnapshotSchema>;

/** v4 增量：逐用例的登录态解析结果（RunDetail 展示用；无凭据、无路径） */
export const runAuthCaseSchema = z
  .object({
    caseId: resourceIdSchema,
    systemId: z.string().min(1).max(160).nullable(),
    authMode: authModeSchema.optional(),
    plan: runAuthSnapshotSchema,
  })
  .strict();

export type RunAuthCase = z.infer<typeof runAuthCaseSchema>;
