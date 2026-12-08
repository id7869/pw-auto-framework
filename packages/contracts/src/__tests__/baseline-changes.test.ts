/**
 * contracts v3 补丁：基线变更台账 DTO（GET /api/v1/runs/{runId}/baseline-changes）。
 *
 * 事实来源是 api 实际返回（repositories/baseline-changes.ts 的 BaselineChangeRecord、
 * services/runs.ts#baselineChanges 的 { runId, items }）。因此这里锁三件事：
 * 1. 完整合法响应能通过；
 * 2. 该端点每个字段都必填（api 从不省略；caseId 是 null 而不是缺失）——缺一个键就拒；
 * 3. 两层都是 .strict()：未知键拒；类型/边界越界（change 枚举、sha256、sizeBytes、createdAt、mode）也拒。
 */

import { describe, expect, it } from 'vitest';
import {
  BASELINE_CHANGE_KINDS,
  runBaselineChangeListSchema,
  runBaselineChangeSchema,
} from '../index.ts';

const ITEM = {
  runId: 'run_0123456789abcdef',
  caseId: 'case_0123456789abcdef',
  path: '__screenshots__/login.png',
  change: 'added',
  sha256: 'a'.repeat(64),
  sizeBytes: 20480,
  mode: 'all',
  createdAt: '2026-12-07T09:00:00.000Z',
} as const;

const LIST = { runId: 'run_0123456789abcdef', items: [ITEM] };

describe('contracts v3：RunBaselineChange 单条', () => {
  it('合法记录通过（含 caseId 为 null 的套件级变更）', () => {
    const parsed = runBaselineChangeSchema.parse(ITEM);
    expect(parsed.change).toBe('added');
    expect(parsed.mode).toBe('all');
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, caseId: null }).success).toBe(true);
  });

  it('未知键被拒（item 级 .strict()）', () => {
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, unknownField: 1 }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, kind: 'screenshot' }).success).toBe(false);
  });

  it('八个字段全部必填：缺任一键即被拒（api 从不省略；caseId 用 null 表达「无归属」）', () => {
    const required = ['runId', 'caseId', 'path', 'change', 'sha256', 'sizeBytes', 'mode', 'createdAt'] as const;
    for (const key of required) {
      const partial: Record<string, unknown> = { ...ITEM };
      delete partial[key];
      expect(runBaselineChangeSchema.safeParse(partial).success, '缺 ' + key + ' 应被拒').toBe(false);
    }
  });

  it('枚举与格式边界：change / mode 只认固定取值，sha256 必须 64 位小写十六进制', () => {
    expect([...BASELINE_CHANGE_KINDS]).toEqual(['added', 'updated', 'removed']);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, change: 'updated' }).success).toBe(true);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, change: 'deleted' }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, mode: 'missing' }).success).toBe(true);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, mode: 'always' }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, sha256: 'A'.repeat(64) }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, sha256: 'abc' }).success).toBe(false);
  });

  it('路径 / 大小 / 时间边界', () => {
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, path: '' }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, sizeBytes: 0 }).success).toBe(true);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, sizeBytes: -1 }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, sizeBytes: 1.5 }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, createdAt: '2026-12-07T09:00:00Z' }).success).toBe(false);
    expect(runBaselineChangeSchema.safeParse({ ...ITEM, createdAt: '2026-12-07T09:00:00.000Z' }).success).toBe(true);
  });
});

describe('contracts v3：RunBaselineChangeList', () => {
  it('合法响应通过；空台账（items: []）也是合法响应', () => {
    expect(runBaselineChangeListSchema.parse(LIST).items).toHaveLength(1);
    expect(runBaselineChangeListSchema.safeParse({ runId: 'run_0123456789abcdef', items: [] }).success).toBe(true);
  });

  it('未知键被拒（list 级 .strict()，也不接受凭空加的 total/page）', () => {
    expect(runBaselineChangeListSchema.safeParse({ ...LIST, unknownField: 1 }).success).toBe(false);
    expect(runBaselineChangeListSchema.safeParse({ ...LIST, total: 1 }).success).toBe(false);
    expect(runBaselineChangeListSchema.safeParse({ ...LIST, items: [{ ...ITEM, extra: true }] }).success).toBe(false);
  });

  it('runId 必填且类型受限；items 必须是数组', () => {
    expect(runBaselineChangeListSchema.safeParse({ items: [] }).success).toBe(false);
    expect(runBaselineChangeListSchema.safeParse({ runId: '', items: [] }).success).toBe(false);
    expect(runBaselineChangeListSchema.safeParse({ runId: 'run_0123456789abcdef', items: 'nope' }).success).toBe(false);
  });
});
