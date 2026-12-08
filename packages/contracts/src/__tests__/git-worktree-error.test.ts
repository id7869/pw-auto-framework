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
    expect(ERROR_CODES[ERROR_CODES.length - 1]).toBe('NOT_A_GIT_WORKTREE');
    // 既有码表顺序不动（抽样锁定）＋ 总数与 common.ts 头注释的 58 项一致
    expect(ERROR_CODES[0]).toBe('INVALID_JSON');
    expect(ERROR_CODES).toContain('SERIAL_CONFLICT');
    expect(ERROR_CODES).toContain('SEMANTIC_IN_USE');
    expect(ERROR_CODES).toHaveLength(58);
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
