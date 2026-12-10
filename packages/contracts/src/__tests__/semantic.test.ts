import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  NL_TARGET_KINDS,
  SEMANTIC_LIMITS,
  STEP_ACTIONS,
  STEP_ACTIONS_V1,
  collectStepVariables,
  createSemanticRequestSchema,
  describeStep,
  metaResponseSchema,
  nlGenerationListQuerySchema,
  nlGenerationQueueQuerySchema,
  nlGenerationSchema,
  patchSemanticRequestSchema,
  semanticListItemSchema,
  semanticParamSchema,
  semanticSchema,
  stepSchema,
  submitNlGenerationRequestSchema,
  validateStepColumns,
  validateSteps,
  type Step,
} from '../index.ts';

const ISO = '2026-11-27T02:03:04.567Z';
const HASH = 'ab12cd34ef56cd78';

function step(partial: Partial<Step> & { id: string; action: Step['action'] }): Step {
  return stepSchema.parse(partial);
}

const draftNl = {
  text: '打开登录页，输入用户名与密码后登录，并断言看到「欢迎」',
  status: 'draft' as const,
  sourceHash: HASH,
  origin: null,
  generatorVersion: null,
  warnings: [],
  lines: [],
  updatedAt: ISO,
};

function semantic(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sem_login',
    name: '登录',
    description: '输入账号密码并登录',
    steps: [{ id: 's1', action: 'goto', url: 'https://demo.example.com/login' }],
    params: [],
    version: 1,
    createdAt: ISO,
    updatedAt: ISO,
    deletedAt: null,
    ...overrides,
  };
}

function generation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'nlg_1',
    caseId: 'case_x',
    generator: 'agent',
    status: 'ready',
    sourceHash: HASH,
    origin: 'agent',
    generatorVersion: 'skill/1.0.0',
    leaseId: null,
    leaseExpiresAt: null,
    leaseAttempts: 1,
    fallback: false,
    caseName: '登录冒烟',
    nlText: '打开登录页并登录',
    datasetColumns: [],
    steps: null,
    code: null,
    warnings: [],
    error: null,
    submittedAt: null,
    acceptedAt: null,
    rejectedAt: null,
    failedAt: null,
    createdAt: ISO,
    updatedAt: ISO,
    ...overrides,
  };
}

/** GET /api/v1/meta 的最小合法响应（semantics 可选；用于 strict 校验回归） */
function metaResponse(
  overrides: { semantics?: Record<string, unknown> } = {},
): Record<string, unknown> {
  const capabilities: Record<string, unknown> = {
    mcp: { enabled: true, sessions: 0 },
    cli: { enabled: true, unsafeEnabled: false },
    agents: { entries: ['claude', 'codex', 'deepseek'] },
    sse: true,
    unsafeTools: false,
  };
  if (overrides.semantics !== undefined) capabilities.semantics = overrides.semantics;
  return {
    app: { name: 'pw-auto-framework' },
    versions: {
      node: '24.22.1',
      playwright: '1.65.0',
      playwrightCliPath: '/opt/cli.js',
      browser: { name: 'chromium' },
      os: 'linux-x64-linux',
    },
    limits: { runTimeoutMs: 600000, caseTimeoutMs: 60000, maxConcurrentRuns: 1, keepRuns: 200, bodyLimitBytes: 1048576 },
    env: {
      bindHost: '127.0.0.1',
      port: 8787,
      dataDir: '/tmp/pw',
      staticDir: '',
      corsOrigins: ['http://127.0.0.1:4173'],
    },
    capabilities,
  };
}

describe('contracts/semantic 资源 schema', () => {
  it('meta.capabilities.semantics 可选且 strict（v5 增量，不再依赖交叉类型绕过）', () => {
    const base = metaResponse();
    // 旧响应（不带 semantics）仍然合法
    expect(metaResponseSchema.safeParse(base).success).toBe(true);
    expect(
      metaResponseSchema.safeParse(metaResponse({ semantics: { enabled: true, count: 2, maxDepth: 3, maxExpandedSteps: 500 } }))
        .success,
    ).toBe(true);
    // count 可选：只给三个必填字段同样合法
    expect(
      metaResponseSchema.safeParse(metaResponse({ semantics: { enabled: true, maxDepth: 3, maxExpandedSteps: 500 } })).success,
    ).toBe(true);
    // 缺 maxExpandedSteps / 多未知键 → 拒绝
    expect(metaResponseSchema.safeParse(metaResponse({ semantics: { enabled: true, maxDepth: 3 } })).success).toBe(false);
    expect(
      metaResponseSchema.safeParse(
        metaResponse({ semantics: { enabled: true, maxDepth: 3, maxExpandedSteps: 500, unknown: true } }),
      ).success,
    ).toBe(false);
  });

  it('AUDIT_ACTIONS 末尾恰好追加 4 个语义审计动作（不改名/不重排）', () => {
    // 之后只允许 P1-3 的 run.preflight-override 与 P0-5 补口的 run.preflight-root（末尾追加，不改名/不重排）
    expect(AUDIT_ACTIONS.slice(-6)).toEqual([
      'semantic.create',
      'semantic.update',
      'semantic.delete',
      'semantic.accept',
      'run.preflight-override',
      'run.preflight-root',
    ]);
    expect(AUDIT_ACTIONS[0]).toBe('case.create');
    expect(AUDIT_ACTIONS).toHaveLength(34);
  });

  it('SEMANTIC_LIMITS 五项硬上限固定', () => {
    expect(SEMANTIC_LIMITS).toEqual({
      maxSteps: 50,
      maxParams: 20,
      maxDepth: 3,
      maxExpandedSteps: 500,
      maxNameChars: 60,
    });
  });

  it('strict 拒绝未知字段（不夹带未发布字段）', () => {
    expect(semanticSchema.safeParse(semantic()).success).toBe(true);
    expect(semanticSchema.safeParse(semantic({ unknownField: 1 })).success).toBe(false);
    expect(semanticSchema.safeParse(semantic({ params: [{ name: 'user', extra: true }] })).success).toBe(false);
  });

  it('草稿态：steps 为空但有 nl 通过；steps 与 nl 皆空被拒', () => {
    expect(semanticSchema.safeParse(semantic({ steps: [], nl: draftNl })).success).toBe(true);
    const empty = semanticSchema.safeParse(semantic({ steps: [] }));
    expect(empty.success).toBe(false);
    if (!empty.success) expect(JSON.stringify(empty.error.issues)).toContain('必须至少有 1 个步骤');
  });

  it('名称/步骤/参数超上限被拒（边界值本身合法）', () => {
    expect(semanticSchema.safeParse(semantic({ name: 'x'.repeat(60) })).success).toBe(true);
    expect(semanticSchema.safeParse(semantic({ name: 'x'.repeat(61) })).success).toBe(false);
    const manySteps = Array.from({ length: 51 }, (_, index) => ({ id: `s${index}`, action: 'screenshot' }));
    expect(semanticSchema.safeParse(semantic({ steps: manySteps })).success).toBe(false);
    const manyParams = Array.from({ length: 21 }, (_, index) => ({ name: `p${index}` }));
    expect(semanticSchema.safeParse(semantic({ params: manyParams })).success).toBe(false);
  });

  it('semanticParamSchema：默认值 + 安全标识符 + strict', () => {
    expect(semanticParamSchema.parse({ name: 'username' })).toEqual({
      name: 'username',
      description: '',
      required: false,
    });
    expect(semanticParamSchema.safeParse({ name: '用户' }).success).toBe(false);
    expect(semanticParamSchema.safeParse({ name: '1abc' }).success).toBe(false);
    expect(semanticParamSchema.safeParse({ name: 'a b' }).success).toBe(false);
    expect(semanticParamSchema.safeParse({ name: 'username', required: 'yes' }).success).toBe(false);
    const withDefault = semanticParamSchema.parse({ name: 'p', required: true, defaultValue: '{{用户名}}' });
    expect(withDefault.required).toBe(true);
    expect(withDefault.defaultValue).toBe('{{用户名}}');
  });

  it('create/patch 请求：草稿态、strict、至少一个字段', () => {
    expect(createSemanticRequestSchema.safeParse({ name: '登录' }).success).toBe(false);
    expect(createSemanticRequestSchema.safeParse({ name: '登录', nl: { text: '输入账号密码并登录' } }).success).toBe(true);
    expect(createSemanticRequestSchema.safeParse({ name: '登录', unknown: 1 }).success).toBe(false);
    const created = createSemanticRequestSchema.safeParse({
      name: '登录',
      steps: [{ id: 's1', action: 'screenshot' }],
    });
    expect(created.success).toBe(true);
    if (created.success) expect(created.data.params).toEqual([]);
    expect(patchSemanticRequestSchema.safeParse({}).success).toBe(false);
    expect(patchSemanticRequestSchema.safeParse({ name: '改名' }).success).toBe(true);
  });

  it('列表项省略 steps，只给计数（且仍 strict）', () => {
    const item = {
      id: 'sem_login',
      name: '登录',
      description: '',
      params: [],
      version: 1,
      createdAt: ISO,
      updatedAt: ISO,
      deletedAt: null,
      stepsCount: 1,
      paramsCount: 0,
      hasNl: false,
    };
    expect(semanticListItemSchema.safeParse(item).success).toBe(true);
    expect(semanticListItemSchema.safeParse({ ...item, steps: [] }).success).toBe(false);
    expect(semanticListItemSchema.safeParse({ ...item, unknownField: 1 }).success).toBe(false);
  });
});

describe('contracts/step semantic 扩展', () => {
  it('STEP_ACTIONS 保留 v1 前缀且恰好一个 semantic（v2 只允许在尾部追加）', () => {
    // 硬断言 18 已过时（v2 动作表扩到 72）：改为引用实际长度 + 锁 v1 前缀不变
    expect(STEP_ACTIONS.length).toBeGreaterThanOrEqual(STEP_ACTIONS_V1.length);
    expect(STEP_ACTIONS.slice(0, STEP_ACTIONS_V1.length)).toEqual([...STEP_ACTIONS_V1]);
    expect(STEP_ACTIONS.filter((action) => action === 'semantic')).toHaveLength(1);
  });

  it('旧 steps JSON（无 semanticId/args）仍可解析（回归）', () => {
    const parsed = stepSchema.parse({
      id: 's1',
      action: 'fill',
      target: { by: 'label', text: '名称' },
      value: '{{name}}',
    });
    expect(parsed.semanticId).toBeUndefined();
    expect(parsed.args).toBeUndefined();
    expect(
      stepSchema.safeParse({ id: 's1', action: 'semantic', semanticId: 'sem_login', args: { username: '{{用户名}}' } })
        .success,
    ).toBe(true);
  });

  it('semantic 步骤：semanticId 必填 → INVALID_STEP', () => {
    const issues = validateSteps([step({ id: 's1', action: 'semantic' })]);
    expect(issues.map((issue) => issue.code)).toEqual(['INVALID_STEP']);
    expect(issues[0]?.path).toBe('steps[0].semanticId');
    expect(validateSteps([step({ id: 's1', action: 'semantic', semanticId: 'sem_login' })])).toEqual([]);
  });

  it('semantic 步骤：args 键必须是安全标识符', () => {
    const issues = validateSteps([
      step({
        id: 's1',
        action: 'semantic',
        semanticId: 'sem_login',
        args: { 'bad key': 'x', 用户名: 'y', ok_1: 'z' },
      }),
    ]);
    expect(issues.map((issue) => issue.path)).toEqual(['steps[0].args.bad key', 'steps[0].args.用户名']);
    expect(issues.every((issue) => issue.code === 'INVALID_STEP')).toBe(true);
  });

  it('collectStepVariables 收集 args 内 {{列}} 并去重', () => {
    const value = step({
      id: 's1',
      action: 'semantic',
      semanticId: 'sem_login',
      args: { username: '{{用户名}}', password: '{{密码}}', retry: '{{用户名}}' },
    });
    expect(collectStepVariables(value)).toEqual(['用户名', '密码']);
  });

  it('describeStep 支持 semantic（无 target 也不抛错）', () => {
    const title = describeStep(step({ id: 's1', action: 'semantic', semanticId: 'sem_login' }));
    expect(title).toContain('业务语义');
    expect(title).toContain('sem_login');
  });

  it('validateStepColumns 覆盖 args 变量（UNKNOWN_COLUMN）', () => {
    const issues = validateStepColumns(
      [
        step({
          id: 's1',
          action: 'semantic',
          semanticId: 'sem_login',
          args: { username: '{{用户名}}', password: '{{密码}}' },
        }),
      ],
      ['用户名'],
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('UNKNOWN_COLUMN');
    expect(issues[0]?.message).toContain('密码');
  });
});

describe('contracts/nl targetKind 泛化', () => {
  it('NL_TARGET_KINDS 恰为 case|semantic', () => {
    expect(NL_TARGET_KINDS).toEqual(['case', 'semantic']);
  });

  it('旧记录只有 caseId 仍可解析（targetKind 缺省视为 case）', () => {
    const parsed = nlGenerationSchema.safeParse(generation());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.caseId).toBe('case_x');
      expect(parsed.data.targetId).toBeUndefined();
      expect(parsed.data.targetKind).toBeUndefined();
    }
  });

  it('semantic 目标：targetKind + targetId；缺 targetId 或非法 targetKind 被拒', () => {
    const ok = nlGenerationSchema.safeParse(
      generation({ caseId: undefined, targetKind: 'semantic', targetId: 'sem_login' }),
    );
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.targetKind).toBe('semantic');
    // targetKind=semantic 只给兼容别名 caseId 不够
    expect(nlGenerationSchema.safeParse(generation({ caseId: undefined, targetKind: 'semantic' })).success).toBe(false);
    // 两个 id 都没有 → 拒绝
    expect(nlGenerationSchema.safeParse(generation({ caseId: undefined })).success).toBe(false);
    // 非法 targetKind → 拒绝
    expect(nlGenerationSchema.safeParse(generation({ targetKind: 'suite' })).success).toBe(false);
  });

  it('submit 支持可选 params（键值均为字符串）', () => {
    const base = {
      leaseId: 'lease_12345678',
      steps: [{ id: 's1', action: 'screenshot' }],
      generatorVersion: 'skill/1.0.0',
    };
    expect(submitNlGenerationRequestSchema.safeParse(base).success).toBe(true);
    expect(submitNlGenerationRequestSchema.safeParse({ ...base, params: { username: '{{用户名}}' } }).success).toBe(true);
    expect(submitNlGenerationRequestSchema.safeParse({ ...base, params: { username: 1 } }).success).toBe(false);
  });

  it('列表/队列查询支持 targetKind 过滤', () => {
    expect(nlGenerationListQuerySchema.parse({ targetKind: 'semantic' }).targetKind).toBe('semantic');
    expect(nlGenerationListQuerySchema.parse({}).targetKind).toBeUndefined();
    expect(nlGenerationListQuerySchema.safeParse({ targetKind: 'suite' }).success).toBe(false);
    expect(nlGenerationQueueQuerySchema.parse({ targetKind: 'case' }).targetKind).toBe('case');
    expect(nlGenerationQueueQuerySchema.safeParse({ targetKind: 'suite' }).success).toBe(false);
  });
});

describe('contracts/common SEMANTIC_* 错误码', () => {
  it('6 个错误码登记并从错误码表映射 HTTP 状态', () => {
    const expected = [
      ['SEMANTIC_NOT_FOUND', 404],
      ['SEMANTIC_CYCLE', 422],
      ['SEMANTIC_DEPTH_EXCEEDED', 422],
      ['SEMANTIC_PARAM_MISSING', 422],
      ['SEMANTIC_EXPANSION_LIMIT', 422],
      ['SEMANTIC_IN_USE', 409],
    ] as const;
    for (const [code, status] of expected) {
      expect(ERROR_CODES).toContain(code);
      expect(ERROR_HTTP_STATUS[code]).toBe(status);
    }
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });
});
