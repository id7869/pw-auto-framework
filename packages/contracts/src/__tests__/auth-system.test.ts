import { describe, expect, it } from 'vitest';
import {
  AUTH_CAPTURE_METHODS,
  AUTH_LIMITS,
  AUTH_SOURCES_WITHOUT_INDEXEDDB,
  AUTH_STRATEGIES,
  CLI_DENY_COMMANDS,
  CLI_LOCAL_ATTACH_COMMANDS,
  CLI_NEEDS_CONFIRM_COMMANDS,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  MCP_TOOL_WHITELIST,
  authProfileSummarySchema,
  authSourceAllowsIndexedDB,
  captureAuthProfileRequestSchema,
  caseSchema,
  classifyCliCommand,
  cliExecRequestSchema,
  createCaseRequestSchema,
  createSystemRequestSchema,
  matchesSystemDomain,
  mcpProfileRequestSchema,
  metaResponseSchema,
  patchCaseRequestSchema,
  patchSystemRequestSchema,
  resolveAuthProfileId,
  runOptionsSchema,
  storageStateSchema,
  systemDomainSchema,
  systemListQuerySchema,
  systemSchema,
} from '../index.ts';

const V4_ERROR_CODES = [
  'SYSTEM_NOT_FOUND',
  'SYSTEM_AMBIGUOUS',
  'AUTH_PROFILE_NOT_FOUND',
  'AUTH_PROFILE_UNAVAILABLE',
  'AUTH_PROFILE_EXPIRED',
  'AUTH_PROFILE_INVALID',
  'AUTH_PROFILE_IN_USE',
  'AUTH_CAPTURE_FAILED',
  'AUTH_SETUP_FAILED',
  'AUTH_EXPIRED_AT_RUNTIME',
  'AUTH_SELF_HEAL_FAILED',
] as const;

describe('contracts/auth 错误码（下游按名断言，禁止改名）', () => {
  it('11 个 v4 错误码全部在目录里', () => {
    for (const code of V4_ERROR_CODES) {
      expect(ERROR_CODES).toContain(code);
    }
  });

  it('每个错误码都有 HTTP 状态映射', () => {
    for (const code of ERROR_CODES) {
      expect(typeof ERROR_HTTP_STATUS[code]).toBe('number');
    }
  });

  it('登录态关键映射符合契约', () => {
    expect(ERROR_HTTP_STATUS.AUTH_PROFILE_EXPIRED).toBe(422);
    expect(ERROR_HTTP_STATUS.AUTH_PROFILE_INVALID).toBe(422);
    expect(ERROR_HTTP_STATUS.AUTH_PROFILE_UNAVAILABLE).toBe(409);
    expect(ERROR_HTTP_STATUS.AUTH_PROFILE_IN_USE).toBe(409);
    expect(ERROR_HTTP_STATUS.AUTH_SETUP_FAILED).toBe(502);
    expect(ERROR_HTTP_STATUS.AUTH_CAPTURE_FAILED).toBe(502);
    expect(ERROR_HTTP_STATUS.SYSTEM_NOT_FOUND).toBe(404);
  });
});

describe('contracts/auth 抓取方式与 IndexedDB 语义', () => {
  it('抓取方式恰为 cdp/cli/mcp（顺序即契约）', () => {
    expect([...AUTH_CAPTURE_METHODS]).toEqual(['cdp', 'cli', 'mcp']);
  });

  it('只有 cdp（与手工上传）允许 hasIndexedDB=true；cli/mcp 恒 false', () => {
    expect(AUTH_SOURCES_WITHOUT_INDEXEDDB).toEqual(['cli', 'mcp']);
    expect(authSourceAllowsIndexedDB('cdp')).toBe(true);
    expect(authSourceAllowsIndexedDB('upload')).toBe(true);
    expect(authSourceAllowsIndexedDB('cli')).toBe(false);
    expect(authSourceAllowsIndexedDB('mcp')).toBe(false);
  });

  it('AUTH_LIMITS 为 5 MiB / 50 份', () => {
    expect(AUTH_LIMITS.maxBytes).toBe(5 * 1024 * 1024);
    expect(AUTH_LIMITS.maxProfiles).toBe(50);
  });

  it('策略与用例级模式取值固定', () => {
    expect([...AUTH_STRATEGIES]).toEqual(['local-browser', 'setup', 'none']);
  });
});

describe('contracts/auth storageState 结构', () => {
  const minimal = {
    cookies: [{ name: 'sid', value: 'v', domain: '127.0.0.1', path: '/' }],
    origins: [{ origin: 'http://127.0.0.1:4173', localStorage: [{ name: 'k', value: 'v' }] }],
  };

  it('接受官方最小结构并忽略未知增量键', () => {
    const parsed = storageStateSchema.parse({
      ...minimal,
      cookies: [{ ...minimal.cookies[0], partitionKey: 'x' }],
    });
    expect(parsed.cookies).toHaveLength(1);
    expect('partitionKey' in parsed.cookies[0]!).toBe(false);
  });

  it('IndexedDB 段结构可校验', () => {
    const parsed = storageStateSchema.parse({
      ...minimal,
      origins: [
        {
          origin: 'http://127.0.0.1:4173',
          indexedDB: [
            {
              name: 'spike-db',
              version: 1,
              stores: [{ name: 'kv', autoIncrement: false, records: [{ key: 'k', value: 'v' }], indexes: [] }],
            },
          ],
        },
      ],
    });
    expect(parsed.origins[0]!.indexedDB?.[0]?.stores?.[0]?.name).toBe('kv');
  });

  it('拒绝缺少 cookies 的文件', () => {
    expect(storageStateSchema.safeParse({ origins: [] }).success).toBe(false);
  });

  it('抓取请求的 indexedDB 默认 true，method 只认三值', () => {
    expect(captureAuthProfileRequestSchema.parse({ name: 'p', method: 'cdp' }).indexedDB).toBe(true);
    expect(captureAuthProfileRequestSchema.safeParse({ name: 'p', method: 'upload' }).success).toBe(false);
  });
});

describe('contracts/auth 档案摘要不含凭据', () => {
  it('摘要字段齐全且拒绝未知字段（防止把 cookie 值塞进响应）', () => {
    const summary = {
      id: 'authprof_1234567890',
      name: '系统 A 登录态',
      source: 'cdp',
      savedAt: '2026-11-26T04:00:00.000Z',
      expiresAt: null,
      sizeBytes: 813,
      sha256: 'a'.repeat(64),
      domains: ['127.0.0.1'],
      origins: ['http://127.0.0.1:4173'],
      hasIndexedDB: true,
      verifiedAt: null,
      verifyUrl: null,
    };
    expect(authProfileSummarySchema.safeParse(summary).success).toBe(true);
    expect(authProfileSummarySchema.safeParse({ ...summary, cookies: [] }).success).toBe(false);
    expect(authProfileSummarySchema.safeParse({ ...summary, sha256: 'ABC' }).success).toBe(false);
  });
});

describe('contracts/run 登录态选项（零回归）', () => {
  it('runOptionsSchema 缺省解析不含强制字段，语义值为 null', () => {
    const parsed = runOptionsSchema.parse({});
    expect(parsed.authProfileId).toBeUndefined();
    expect(resolveAuthProfileId(parsed)).toBeNull();
    expect(resolveAuthProfileId({ authProfileId: 'authprof_x' })).toBe('authprof_x');
  });

  it('authProfileId 接受 string/null，拒绝非字符串', () => {
    expect(runOptionsSchema.safeParse({ authProfileId: 'authprof_x' }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ authProfileId: null }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ authProfileId: 1 }).success).toBe(false);
  });

  it('既有字面量（不带 authProfileId）仍可赋给 RunOptions', () => {
    const legacy = {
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
    } as const;
    const parsed = runOptionsSchema.parse(legacy);
    expect(parsed.retries).toBe(0);
  });
});

describe('contracts/case 登录态归属（纯增量）', () => {
  it('旧请求体（不带新字段）照旧通过', () => {
    expect(createCaseRequestSchema.safeParse({ name: 'c' }).success).toBe(true);
    expect(patchCaseRequestSchema.safeParse({ name: 'c2' }).success).toBe(true);
  });

  it('新字段可传，authMode 只认 inherit/none', () => {
    const parsed = createCaseRequestSchema.parse({
      name: 'c',
      systemId: 'sys_1234567890',
      authMode: 'none',
      authProfileId: null,
    });
    expect(parsed.authMode).toBe('none');
    expect(parsed.systemId).toBe('sys_1234567890');
    expect(createCaseRequestSchema.safeParse({ name: 'c', authMode: 'inherit' }).success).toBe(true);
    expect(createCaseRequestSchema.safeParse({ name: 'c', authMode: 'auto' }).success).toBe(false);
  });

  it('caseSchema 允许旧行（无新字段）；strict 拒绝未知字段', () => {
    const base = {
      id: 'case_1234567890',
      name: 'c',
      description: '',
      mode: 'steps',
      steps: [],
      code: null,
      tags: [],
      status: 'active',
      version: 1,
      createdAt: '2026-11-26T04:00:00.000Z',
      updatedAt: '2026-11-26T04:00:00.000Z',
      deletedAt: null,
    };
    expect(caseSchema.safeParse(base).success).toBe(true);
    expect(caseSchema.safeParse({ ...base, systemId: null, authMode: 'inherit' }).success).toBe(true);
    expect(caseSchema.safeParse({ ...base, nope: 1 }).success).toBe(false);
  });
});

describe('contracts/system 被测系统', () => {
  it('域名条目不接受协议/路径', () => {
    expect(systemDomainSchema.safeParse('app.example.com').success).toBe(true);
    expect(systemDomainSchema.safeParse('127.0.0.1:4173').success).toBe(true);
    expect(systemDomainSchema.safeParse('https://app.example.com').success).toBe(false);
    expect(systemDomainSchema.safeParse('app.example.com/login').success).toBe(false);
    expect(systemDomainSchema.safeParse('APP.Example.com').success).toBe(false);
  });

  it('创建/更新/列表查询默认值符合契约', () => {
    const created = createSystemRequestSchema.parse({ name: 'A', baseUrl: 'https://a.example.com' });
    expect(created.domains).toEqual([]);
    expect(created.enabled).toBe(true);
    expect(patchSystemRequestSchema.safeParse({}).success).toBe(false);
    expect(systemListQuerySchema.parse({}).limit).toBe(20);
    expect(systemListQuerySchema.parse({ enabled: 'false' }).enabled).toBe(false);
    expect(systemListQuerySchema.safeParse({ enabled: 'no' }).success).toBe(false);
  });

  it('系统响应 strict：含未知字段即拒绝', () => {
    const base = {
      id: 'sys_1234567890',
      name: 'A',
      baseUrl: 'https://a.example.com',
      domains: ['a.example.com'],
      enabled: true,
      createdAt: '2026-11-26T04:00:00.000Z',
      updatedAt: '2026-11-26T04:00:00.000Z',
      deletedAt: null,
    };
    expect(systemSchema.safeParse(base).success).toBe(true);
    expect(systemSchema.safeParse({ ...base, secret: 'x' }).success).toBe(false);
    expect(systemSchema.safeParse({ ...base, baseUrl: 'ftp://a.example.com' }).success).toBe(false);
  });

  it('域名匹配：大小写不敏感、条目无端口时兼容任意端口', () => {
    expect(matchesSystemDomain('app.example.com', 'APP.example.com')).toBe(true);
    expect(matchesSystemDomain('app.example.com', 'app.example.com:8443')).toBe(true);
    expect(matchesSystemDomain('app.example.com:8443', 'app.example.com')).toBe(false);
    expect(matchesSystemDomain('app.example.com', 'evil-app.example.com')).toBe(false);
    expect(matchesSystemDomain('', 'app.example.com')).toBe(false);
    expect(matchesSystemDomain('127.0.0.1:4173', '127.0.0.1:4173')).toBe(true);
  });
});

describe('contracts/cli attach 语义（v4 变更）', () => {
  it('attach 从 deny 移入 needsConfirm，并登记为本地连接命令', () => {
    expect(CLI_NEEDS_CONFIRM_COMMANDS).toContain('attach');
    expect(CLI_DENY_COMMANDS).not.toContain('attach');
    expect([...CLI_LOCAL_ATTACH_COMMANDS]).toEqual(['attach']);
    expect(classifyCliCommand('attach')).toBe('needsConfirm');
    expect(classifyCliCommand('install')).toBe('deny');
  });

  it('cliExecRequest 新增 persistent/profile 可选字段', () => {
    const parsed = cliExecRequestSchema.parse({ argv: ['state-save'] });
    expect(parsed.persistent).toBeUndefined();
    expect(parsed.profile).toBeUndefined();
    expect(cliExecRequestSchema.safeParse({ argv: ['attach'], persistent: true, profile: 'pw-auth' }).success).toBe(true);
    expect(cliExecRequestSchema.safeParse({ argv: ['attach'], persistent: 'yes' }).success).toBe(false);
  });
});

describe('contracts/mcp storage 工具白名单（v4 增量）', () => {
  it('白名单含 storage 两件套', () => {
    expect(MCP_TOOL_WHITELIST).toContain('browser_storage_state');
    expect(MCP_TOOL_WHITELIST).toContain('browser_set_storage_state');
  });

  it('createMcpSession 的 profile 可选且 mode 受控', () => {
    expect(mcpProfileRequestSchema.safeParse({ mode: 'cdp', cdpEndpoint: 'http://127.0.0.1:9222' }).success).toBe(true);
    expect(mcpProfileRequestSchema.safeParse({ mode: 'attach' }).success).toBe(false);
  });
});

describe('contracts/meta capabilities.auth（增量且向后兼容）', () => {
  const baseMeta = {
    app: { name: 'pw-auto' },
    versions: {
      node: '24.22.1',
      playwright: '1.65.0',
      playwrightCliPath: 'C:/x/cli.js',
      browser: { name: 'chromium' },
      os: 'win32-x64',
    },
    limits: { runTimeoutMs: 600000, caseTimeoutMs: 60000, maxConcurrentRuns: 1, keepRuns: 50, bodyLimitBytes: 1048576 },
    env: { bindHost: '127.0.0.1', port: 8787, dataDir: 'C:/d', staticDir: null, corsOrigins: [] },
    capabilities: {
      mcp: { enabled: true, sessions: 0 },
      cli: { enabled: true, unsafeEnabled: false },
      agents: { entries: ['claude', 'codex', 'deepseek'] },
      sse: true,
      unsafeTools: false,
    },
  };

  it('不带 auth 的旧响应仍合法（零回归）', () => {
    expect(metaResponseSchema.safeParse(baseMeta).success).toBe(true);
  });

  it('带 auth 的新响应合法，capture 四通道齐全', () => {
    const withAuth = {
      ...baseMeta,
      capabilities: {
        ...baseMeta.capabilities,
        auth: {
          enabled: true,
          systems: 2,
          capture: { upload: true, cli: true, mcp: true, localBrowser: false },
        },
      },
    };
    expect(metaResponseSchema.safeParse(withAuth).success).toBe(true);
    const broken = { ...withAuth, capabilities: { ...withAuth.capabilities, auth: { enabled: true, systems: 0 } } };
    expect(metaResponseSchema.safeParse(broken).success).toBe(false);
  });
});
