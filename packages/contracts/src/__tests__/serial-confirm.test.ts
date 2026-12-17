/**
 * contracts v6 补丁单测（P0 治理两处契约缺口，均属 contracts 职责，禁止 api 侧硬编码）：
 * 1. ERROR_CODES / ERROR_HTTP_STATUS 增 SERIAL_CONFLICT(422) —— serial 用例与 retries/workers/repeatEach 冲突时返回；
 * 2. createRunRequestSchema 增可选 confirm?: boolean —— 基线更新确认，与既有 CONFIRM_REQUIRED(428) 机制同口径
 *    （body 里 confirm:true，不引入 X-Confirm 之类的新通道）。
 *
 * 另外把「错误码必须都有 HTTP 映射」变成可执行门禁：新增码忘配状态 → 这里红。
 */

import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  createRunRequestSchema,
  errorCodeSchema,
  errorEnvelopeSchema,
  type ErrorCode,
} from '../index.ts';

describe('contracts v6：SERIAL_CONFLICT 错误码', () => {
  it('ERROR_CODES 含 SERIAL_CONFLICT，且只出现一次（只追加不改名）', () => {
    expect(ERROR_CODES).toContain('SERIAL_CONFLICT');
    expect(ERROR_CODES.filter((code) => code === 'SERIAL_CONFLICT')).toHaveLength(1);
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    // 只追加：SERIAL_CONFLICT 仍在 v6 段原位，之后依次是 P1 的 NOT_A_GIT_WORKTREE、P0-3 的 EVIDENCE_GATE_UNMET
    // 与 P0-4 的两个 409（顺序即文档顺序，前端按名字断言）
    // 锚点断言（强度不降反升）：从 SEMANTIC_IN_USE 到末尾的整段顺序都被锁住 ——
    // 插队、改名、删除、漏追加都会红；只看「末位 + 总数」反而会漏掉中间被挪动。
    const anchor = ERROR_CODES.indexOf('SEMANTIC_IN_USE');
    expect(anchor).toBeGreaterThan(-1);
    expect(ERROR_CODES.slice(anchor)).toEqual([
      'SEMANTIC_IN_USE',
      'SERIAL_CONFLICT',
      'NOT_A_GIT_WORKTREE',
      'EVIDENCE_GATE_UNMET',
      'HEAL_ESCALATION_REQUIRED',
      'CHANNEL_EXHAUSTED',
      'PREFLIGHT_FAILED',
      'PARITY_EQUIVALENCE_INVALID',
      'AUTH_SESSION_SEED_INVALID',
      'AUTH_SESSION_STORAGE_EMPTY',
      'AUTH_SESSION_ORIGIN_MISMATCH',
    ]);
    expect(ERROR_CODES).toHaveLength(66);
    expect(ERROR_CODES).toContain('SEMANTIC_IN_USE');
  });

  it('ERROR_HTTP_STATUS 映射为 422，且与 ERROR_CODES 一一对应（新增码不许漏映射）', () => {
    expect(ERROR_HTTP_STATUS.SERIAL_CONFLICT).toBe(422);
    expect(Object.keys(ERROR_HTTP_STATUS).sort()).toEqual([...ERROR_CODES].sort());
    for (const code of ERROR_CODES) {
      const status = ERROR_HTTP_STATUS[code as ErrorCode];
      expect(Number.isInteger(status), code + ' 的 HTTP 状态必须是整数').toBe(true);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThanOrEqual(599);
    }
  });

  it('errorCodeSchema 接受该码、拒绝未知码；错误信封可直接带它返回', () => {
    expect(errorCodeSchema.safeParse('SERIAL_CONFLICT').success).toBe(true);
    expect(errorCodeSchema.safeParse('SERIAL_CONFLICTS').success).toBe(false);
    const envelope = errorEnvelopeSchema.safeParse({
      error: {
        code: 'SERIAL_CONFLICT',
        message: 'serial 用例不允许 retries > 0 / workers > 1 / repeatEach > 1',
        requestId: 'req_1234567890abcdef',
      },
    });
    expect(envelope.success, envelope.success ? '' : JSON.stringify(envelope.error?.issues)).toBe(true);
  });
});

describe('contracts v6：createRunRequest.confirm', () => {
  const baseCaseTarget = { kind: 'case', caseId: 'case_1' } as const;

  it('接受 confirm:true / confirm:false；省略时仍通过（旧请求零回归）', () => {
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget }).success).toBe(true);
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, confirm: true }).success).toBe(true);
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, confirm: false }).success).toBe(true);

    // 基线更新 + 确认 的完整形态（updateSnapshots 非 none 时服务层要求 confirm:true）
    const withBaselineUpdate = createRunRequestSchema.parse({
      target: { kind: 'suite', suiteId: 'suite_1' },
      options: { updateSnapshots: 'all', expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01 } } },
      confirm: true,
      reason: '新增基线需人工确认入库',
    });
    expect(withBaselineUpdate.confirm).toBe(true);
    expect(withBaselineUpdate.options?.updateSnapshots).toBe('all');
  });

  it('confirm 非法类型被拒（string / number / null）', () => {
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, confirm: 'yes' }).success).toBe(false);
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, confirm: 1 }).success).toBe(false);
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, confirm: null }).success).toBe(false);
  });

  it('仍为 .strict()：未知键被拒（不会因为新增 confirm 就放宽）', () => {
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, unknownField: 1 }).success).toBe(false);
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, confirmX: true }).success).toBe(false);
    expect(createRunRequestSchema.safeParse({ target: baseCaseTarget, header: { 'X-Confirm': 'true' } }).success).toBe(false);
  });
});
