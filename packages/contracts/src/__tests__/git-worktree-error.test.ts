/**
 * contracts P1 补丁单测（plan §4.5 择跑 changed 模式）：
 * ERROR_CODES / ERROR_HTTP_STATUS 增 NOT_A_GIT_WORKTREE(422) —— 规格目录不在 git 工作树内，
 * 官方 --only-changed 不可用；文案必须提示「可退回 lastFailed」。
 *
 * 与 t12（SERIAL_CONFLICT）同款守护：码存在且唯一、末尾追加、映射 422、码表与状态表一一对应。
 * 新增码忘配状态 / 漏进 schema / 名字写错 / 文案丢掉出路 → 这里红。
 */

import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  NOT_A_GIT_WORKTREE_MESSAGE,
  errorCodeSchema,
  errorEnvelopeSchema,
  type ErrorCode,
} from '../index.ts';

describe('contracts P1：NOT_A_GIT_WORKTREE 错误码', () => {
  it('ERROR_CODES 末尾追加且只出现一次（只增不改，既有码与顺序不动）', () => {
    expect(ERROR_CODES).toContain('NOT_A_GIT_WORKTREE');
    expect(ERROR_CODES.filter((code) => code === 'NOT_A_GIT_WORKTREE')).toHaveLength(1);
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    // 只增不改：NOT_A_GIT_WORKTREE 仍在 P1 段原位，之后追加的是 P0-3 的 EVIDENCE_GATE_UNMET
    // 与 P0-4 的两个 409（HEAL_ESCALATION_REQUIRED / CHANNEL_EXHAUSTED）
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
    // 既有码表顺序不动（抽样锁定）
    expect(ERROR_CODES[0]).toBe('INVALID_JSON');
    expect(ERROR_CODES).toContain('NOT_A_GIT_WORKTREE');
  });

  it('ERROR_HTTP_STATUS 映射为 422，且与 ERROR_CODES 一一对应（新增码不许漏映射）', () => {
    expect(ERROR_HTTP_STATUS.NOT_A_GIT_WORKTREE).toBe(422);
    expect(Object.keys(ERROR_HTTP_STATUS).sort()).toEqual([...ERROR_CODES].sort());
    for (const code of ERROR_CODES) {
      const status = ERROR_HTTP_STATUS[code as ErrorCode];
      expect(Number.isInteger(status), code + ' 的 HTTP 状态必须是整数').toBe(true);
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThanOrEqual(599);
    }
  });

  it('文案必须提示可退回 lastFailed（否则用户只看到报错、没有出路）', () => {
    expect(NOT_A_GIT_WORKTREE_MESSAGE).toContain('lastFailed');
    expect(NOT_A_GIT_WORKTREE_MESSAGE).toContain('git');
    expect(NOT_A_GIT_WORKTREE_MESSAGE).toContain('--only-changed');
    expect(NOT_A_GIT_WORKTREE_MESSAGE.trim().length).toBeGreaterThan(0);
  });

  it('errorCodeSchema 接受该码、拒绝近似码；错误信封可直接带它返回', () => {
    expect(errorCodeSchema.safeParse('NOT_A_GIT_WORKTREE').success).toBe(true);
    expect(errorCodeSchema.safeParse('NOT_A_GIT_WORKTREE_').success).toBe(false);
    expect(errorCodeSchema.safeParse('NOT_GIT_WORKTREE').success).toBe(false);
    const envelope = errorEnvelopeSchema.safeParse({
      error: {
        code: 'NOT_A_GIT_WORKTREE',
        message: NOT_A_GIT_WORKTREE_MESSAGE,
        requestId: 'req_1234567890abcdef',
      },
    });
    expect(envelope.success, envelope.success ? '' : JSON.stringify(envelope.error?.issues)).toBe(true);
  });
});
