/**
 * v2 meta 能力字段单测：capabilities.steps / capabilities.parity 已进契约（strict），
 * 且保持 optional（旧响应不返回这两个键仍然合法）。
 */
import { describe, expect, it } from 'vitest';
import { STEP_ACTIONS, TARGET_OPS, metaResponseSchema, parityMetaSummarySchema } from '../index.ts';

const BASE_META = {
  app: { name: 'pw-auto-framework' },
  versions: {
    node: 'v24.0.0',
    playwright: '1.65.0',
    playwrightCliPath: 'node_modules/.pnpm/playwright@1.65.0/node_modules/playwright/cli.js',
    browser: { name: 'chromium' },
    os: 'win32-x64-win32',
  },
  limits: { runTimeoutMs: 3600000, caseTimeoutMs: 60000, maxConcurrentRuns: 1, keepRuns: 20, bodyLimitBytes: 1048576 },
  env: { bindHost: '127.0.0.1', port: 4174, dataDir: '/tmp/pw-auto', staticDir: null, corsOrigins: [] },
  capabilities: {
    mcp: { enabled: false, sessions: 0 },
    cli: { enabled: false, unsafeEnabled: false },
    agents: { entries: [] },
    sse: true,
    unsafeTools: false,
  },
};

const PARITY_SUMMARY = {
  officialVersion: '1.65.0',
  // coverage 是 classificationRate 的兼容别名（两者恒等）
  coverage: 100,
  // t18（评审 F-摘要必填）：四个双指标字段是 paritySummary() 必然产出的，schema 里改为必填
  classificationRate: 100,
  declarableCoverageRate: 100,
  declarable: { declarableMembers: 280, exactDeclarableMembers: 280 },
  gateOk: true,
  unclassified: 0,
  staleEntries: 0,
  exclusions: 6,
  officialMembers: 475,
};

describe('contracts/meta v2 能力字段', () => {
  it('收录 capabilities.steps 与 parity 摘要（计数与 STEP_ACTIONS / TARGET_OPS 同源）', () => {
    const payload = {
      ...BASE_META,
      capabilities: {
        ...BASE_META.capabilities,
        steps: { actions: STEP_ACTIONS.length, targetOps: TARGET_OPS.length },
        parity: PARITY_SUMMARY,
      },
    };
    const parsed = metaResponseSchema.safeParse(payload);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    expect(parsed.success && parsed.data.capabilities.steps).toEqual({
      actions: STEP_ACTIONS.length,
      targetOps: TARGET_OPS.length,
    });
    expect(parsed.success && parsed.data.capabilities.parity?.coverage).toBe(100);
  });

  it('保持 optional：旧响应（不含 steps/parity）仍然合法', () => {
    expect(metaResponseSchema.safeParse(BASE_META).success).toBe(true);
  });

  it('两个新字段也是 strict 的：未知键 / 越界值被拒', () => {
    const withSteps = (steps: unknown) => ({
      ...BASE_META,
      capabilities: { ...BASE_META.capabilities, steps },
    });
    expect(metaResponseSchema.safeParse(withSteps({ actions: 72, targetOps: 8, unknown: 1 })).success).toBe(false);
    expect(metaResponseSchema.safeParse(withSteps({ actions: 0, targetOps: 8 })).success).toBe(false);
    expect(parityMetaSummarySchema.safeParse({ ...PARITY_SUMMARY, extra: 1 }).success).toBe(false);
    expect(parityMetaSummarySchema.safeParse({ ...PARITY_SUMMARY, coverage: 101 }).success).toBe(false);
    expect(parityMetaSummarySchema.safeParse({ ...PARITY_SUMMARY, unclassified: -1 }).success).toBe(false);
    expect(parityMetaSummarySchema.safeParse({ ...PARITY_SUMMARY, officialMembers: undefined }).success).toBe(false);
  });

  it('capabilities 整体仍 strict：未声明的能力键会让 /meta 契约失败', () => {
    const payload = { ...BASE_META, capabilities: { ...BASE_META.capabilities, unknownCapability: true } };
    expect(metaResponseSchema.safeParse(payload).success).toBe(false);
  });
});
