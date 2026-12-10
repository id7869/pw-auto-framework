/**
 * P0-2 契约测试：归因两维（plan §5 N1 / §6.1 / §6.3）。
 *
 * 断言只锁「词表与形状」——判定规则的测试在 apps/api/src/__tests__/attribution.test.ts。
 * 锁死的原因：这两个常量是前后端与下游工具的名字来源，改名/改序会静默打断报表与断言。
 */

import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_DIMENSIONS,
  ATTRIBUTION_INSUFFICIENT_EVIDENCE,
  ATTRIBUTION_SIGNALS,
  DIAGNOSIS_CATEGORIES,
  attributionSchema,
  runItemSchema,
  runSchema,
} from '../index.ts';

const ITEM = {
  itemKey: 'case_1',
  caseId: 'case_1',
  rowIndex: null,
  title: '登录后能查到客户',
  projectName: null,
  outcome: 'unexpected' as const,
  durationMs: 12,
  attempts: [],
};

const RUN = {
  id: 'run_0000000000000001',
  kind: 'case' as const,
  caseId: 'case_1',
  suiteId: null,
  datasetId: null,
  options: {},
  status: 'failed' as const,
  queuePosition: null,
  requestedAt: '2026-01-01T00:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  cancelRequestedAt: null,
  exitCode: 1,
  stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0, durationMs: 12 },
  itemsCount: 1,
  artifactsCount: 0,
  environment: { node: 'v22.0.0', playwright: '1.65.0', browser: 'chromium', os: 'linux', timezone: 'UTC' },
  error: null,
  diagnostics: { playwrightCliPath: '', command: [], specPath: null, reportPath: null, workspaceDir: '/tmp', warnings: [] },
  idempotencyKey: null,
};

const CHANNEL_ATTRIBUTION = {
  dimension: 'channel' as const,
  signals: ['NO_SIDE_EFFECT_INPUT' as const],
  evidenceRefs: ['失败前相关网络请求 0 条'],
};

describe('归因词表（plan §6.1）', () => {
  it('ATTRIBUTION_DIMENSIONS 恰好 6 维且顺序固定', () => {
    expect([...ATTRIBUTION_DIMENSIONS]).toEqual(['channel', 'timing', 'data', 'environment', 'product', 'unknown']);
  });

  it('ATTRIBUTION_SIGNALS 恰好 6 个且顺序固定', () => {
    expect([...ATTRIBUTION_SIGNALS]).toEqual([
      'NO_SIDE_EFFECT_INPUT',
      'EVENT_NOT_APPLIED',
      'LOCATOR_CHANNEL_MISMATCH',
      'TIMING_NOT_READY',
      'PROXY_INTERCEPTED',
      'CHANNEL_BINARY_MISMATCH',
    ]);
  });

  it('既有 7 类诊断分类一字未改（只追加归因维度，不动错误分类）', () => {
    expect([...DIAGNOSIS_CATEGORIES]).toEqual([
      'STRICT_MODE_VIOLATION',
      'ACTIONABILITY_INTERCEPTED',
      'TIMEOUT_WAIT',
      'NET_ERROR',
      'ASSERTION_MISMATCH',
      'NAVIGATION',
      'AUTH',
      'UNKNOWN',
    ]);
  });

  it('「证据不足」是本条铁律的固定标注词', () => {
    expect(ATTRIBUTION_INSUFFICIENT_EVIDENCE).toBe('证据不足');
  });
});

describe('attributionSchema', () => {
  it('合法的通道归因通过校验', () => {
    const parsed = attributionSchema.parse(CHANNEL_ATTRIBUTION);
    expect(parsed.dimension).toBe('channel');
    expect(parsed.signals).toEqual(['NO_SIDE_EFFECT_INPUT']);
  });

  it('unknown 必须写 note（否则等于给了个没解释的结论）', () => {
    const result = attributionSchema.safeParse({ dimension: 'unknown', signals: [], evidenceRefs: [] });
    expect(result.success).toBe(false);
  });

  it('unknown 不得发射 signals（证据不足时臆造信号就是编结论）', () => {
    const result = attributionSchema.safeParse({
      dimension: 'unknown',
      signals: ['TIMING_NOT_READY'],
      evidenceRefs: [],
      note: '证据不足：未采集',
    });
    expect(result.success).toBe(false);
  });

  it('unknown + 空 signals + note 合法', () => {
    const result = attributionSchema.safeParse({
      dimension: 'unknown',
      signals: [],
      evidenceRefs: [],
      note: '证据不足：未采集到可判定的证据',
    });
    expect(result.success).toBe(true);
  });

  it('未知维度 / 未知信号 / 多余字段一律拒收（.strict）', () => {
    expect(attributionSchema.safeParse({ ...CHANNEL_ATTRIBUTION, dimension: 'network' }).success).toBe(false);
    expect(attributionSchema.safeParse({ ...CHANNEL_ATTRIBUTION, signals: ['MAGIC'] }).success).toBe(false);
    expect(attributionSchema.safeParse({ ...CHANNEL_ATTRIBUTION, extra: 1 }).success).toBe(false);
  });
});

describe('Run / RunItem 的 attribution 是可选增量字段', () => {
  it('旧数据（没有 attribution）照常通过校验', () => {
    expect(runItemSchema.safeParse(ITEM).success).toBe(true);
    expect(runSchema.safeParse(RUN).success).toBe(true);
  });

  it('带上 attribution 也能通过，并原样保留', () => {
    const item = runItemSchema.parse({ ...ITEM, attribution: CHANNEL_ATTRIBUTION });
    expect(item.attribution?.dimension).toBe('channel');
    const run = runSchema.parse({ ...RUN, attribution: { ...CHANNEL_ATTRIBUTION, note: '主维度取多数' } });
    expect(run.attribution?.signals).toEqual(['NO_SIDE_EFFECT_INPUT']);
  });
});
