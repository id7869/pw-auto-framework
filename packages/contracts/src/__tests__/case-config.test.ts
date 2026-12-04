/**
 * v2 用例级配置 / 运行选项单测：新字段全部可选，缺省 = v1 行为。
 */
import { describe, expect, it } from 'vitest';
import {
  CASE_CONFIG_USE_KEYS,
  CASE_TEST_STATUSES,
  RUN_OPTIONS_V2_DEFAULTS,
  caseConfigSchema,
  caseSchema,
  createCaseRequestSchema,
  patchCaseRequestSchema,
  runOptionsSchema,
} from '../index.ts';

const BASE_CASE = {
  id: 'case_1',
  name: '示例用例',
  description: '',
  mode: 'steps',
  steps: [],
  code: null,
  tags: [],
  status: 'active',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
};

describe('contracts/case v2 用例级配置', () => {
  it('v1 用例（无 config 字段）原样通过', () => {
    expect(caseSchema.safeParse(BASE_CASE).success).toBe(true);
    expect(caseSchema.parse(BASE_CASE).config).toBeUndefined();
  });

  it('config 支持 use/expect/projects/timeoutMs/retries/annotations/tags/testStatus/serial', () => {
    const parsed = caseSchema.parse({
      ...BASE_CASE,
      config: {
        use: { trace: 'on', baseURL: 'http://127.0.0.1:4174/', acceptDownloads: true, viewport: '1280x720' },
        expect: { timeoutMs: 5000, toHaveScreenshot: { maxDiffPixelRatio: 0.01 } },
        projects: ['pw-auto'],
        timeoutMs: 60000,
        retries: 1,
        annotations: [{ type: 'issue', description: '#42' }],
        tags: ['smoke'],
        testStatus: 'fixme',
        serial: true,
      },
    });
    expect(parsed.config?.testStatus).toBe('fixme');
    expect(parsed.config?.serial).toBe(true);
    expect(parsed.config?.projects).toEqual(['pw-auto']);
    expect(parsed.config?.expect?.toHaveScreenshot?.maxDiffPixelRatio).toBe(0.01);
  });

  it('config.use 只允许白名单键（防止任意配置穿透）', () => {
    expect(CASE_CONFIG_USE_KEYS).toContain('trace');
    expect(caseConfigSchema.safeParse({ use: { execArgv: '--inspect' } }).success).toBe(false);
    expect(caseConfigSchema.safeParse({ use: { trace: 'on' } }).success).toBe(true);
  });

  it('config 是 strict 的：未知字段被拒', () => {
    expect(caseConfigSchema.safeParse({ unknownField: 1 }).success).toBe(false);
    expect(caseSchema.safeParse({ ...BASE_CASE, config: { unknownField: 1 } }).success).toBe(false);
  });

  it('testStatus 只允许 skip/fixme/fail/slow', () => {
    expect([...CASE_TEST_STATUSES]).toEqual(['skip', 'fixme', 'fail', 'slow']);
    expect(caseConfigSchema.safeParse({ testStatus: 'quarantine' }).success).toBe(false);
  });

  it('config 允许显式 null（清空配置）', () => {
    expect(caseSchema.safeParse({ ...BASE_CASE, config: null }).success).toBe(true);
  });
});

describe('contracts/run v2 运行选项', () => {
  it('缺省值等于现有行为：新字段全部 optional', () => {
    const parsed = runOptionsSchema.parse({});
    expect(parsed.retries).toBe(0);
    expect(parsed.workers).toBe(1);
    expect(parsed.repeatEach).toBeUndefined();
    expect(parsed.maxFailures).toBeUndefined();
    expect(parsed.forbidOnly).toBeUndefined();
    expect(parsed.globalTimeout).toBeUndefined();
    expect(parsed.shard).toBeUndefined();
    expect(parsed.use).toBeUndefined();
    expect(parsed.projects).toBeUndefined();
    expect(parsed.expect).toBeUndefined();
  });

  it('RUN_OPTIONS_V2_DEFAULTS 与「缺省即 v1 行为」一致', () => {
    expect(RUN_OPTIONS_V2_DEFAULTS).toMatchObject({
      shard: null,
      repeatEach: 1,
      maxFailures: 0,
      forbidOnly: false,
      globalTimeout: 0,
    });
  });

  it('接受 shard / repeatEach / maxFailures / forbidOnly / globalTimeout / use / projects / expect', () => {
    const parsed = runOptionsSchema.parse({
      shard: { current: 1, total: 4 },
      repeatEach: 2,
      maxFailures: 3,
      forbidOnly: true,
      globalTimeout: 600000,
      use: { trace: 'on', baseURL: 'http://127.0.0.1:4174/' },
      projects: [{ name: 'pw-auto', use: { viewport: '1280x720' } }],
      expect: { timeoutMs: 5000 },
    });
    expect(parsed.shard).toEqual({ current: 1, total: 4 });
    expect(parsed.projects?.[0]?.name).toBe('pw-auto');
  });

  it('越界取值被拒（shard 非法 / repeatEach 过大 / use 非白名单键）', () => {
    expect(runOptionsSchema.safeParse({ shard: { current: 0, total: 4 } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ repeatEach: 100 }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ use: { execArgv: 'x' } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { timeoutMs: 10 } }).success).toBe(false);
  });
});

describe('contracts/case v2 写入面（POST/PATCH 带 config）', () => {
  it('createCaseRequestSchema 接受 config；不传时 config 缺省（旧行为不变）', () => {
    const withoutConfig = createCaseRequestSchema.parse({ name: '无配置' });
    expect(withoutConfig.config).toBeUndefined();

    const withConfig = createCaseRequestSchema.parse({
      name: '带配置',
      config: { timeoutMs: 30000, retries: 2, tags: ['smoke'], testStatus: 'skip', serial: true },
    });
    expect(withConfig.config).toMatchObject({ timeoutMs: 30000, retries: 2, testStatus: 'skip', serial: true });
  });

  it('createCaseRequestSchema 仍 strict：未知顶层字段与未知 config 字段都被拒', () => {
    expect(createCaseRequestSchema.safeParse({ name: 'x', unknownField: 1 }).success).toBe(false);
    expect(createCaseRequestSchema.safeParse({ name: 'x', config: { unknownField: 1 } }).success).toBe(false);
  });

  it('patchCaseRequestSchema 接受「只带 config」的补丁，null 表示清空', () => {
    const patch = patchCaseRequestSchema.parse({ config: { serial: true } });
    expect(patch.config).toEqual({ serial: true });
    const cleared = patchCaseRequestSchema.parse({ config: null });
    expect(cleared.config).toBeNull();
  });

  it('patchCaseRequestSchema 仍 strict：新增 config 不放宽未知字段，空补丁仍被 refine 拒绝', () => {
    expect(patchCaseRequestSchema.safeParse({ unknownField: 1 }).success).toBe(false);
    expect(patchCaseRequestSchema.safeParse({ config: { serial: true }, unknownField: 1 }).success).toBe(false);
    expect(patchCaseRequestSchema.safeParse({}).success).toBe(false);
  });

  it('写入的 config 能经 caseSchema 原样读回（请求契约与响应契约同源）', () => {
    const config = {
      use: { trace: 'on' },
      expect: { timeoutMs: 3000 },
      projects: ['pw-auto'],
      timeoutMs: 60000,
      retries: 1,
      annotations: [{ type: 'issue', description: '#42' }],
      tags: ['smoke'],
      testStatus: 'fail',
      serial: true,
    } as const;
    const request = createCaseRequestSchema.parse({
      name: '读回',
      steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
      config,
    });
    const stored = caseSchema.parse({ ...BASE_CASE, steps: request.steps, config: request.config ?? null });
    expect(stored.config).toEqual(config);
  });
});

