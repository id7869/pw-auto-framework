/**
 * P0-4 契约测试：运行选项增项（plan §6.2）+ 升级阶梯/门禁（plan §5 C1、§7）。
 *
 * 锁三件事：
 * 1) 四组选项的 strict 与缺省值（preflight=enforce、maxRounds=4、maxAttemptsPerRound=3、reproduce=3）；
 * 2) 阶梯顺序与 helper（序号 / 下一档）—— 挪动顺序会静默改掉历史 run 的通道语义；
 * 3) 两个 409 错误码只追加、状态 409。
 */

import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTION_REPRODUCE_DEFAULT,
  CHANNEL_EXHAUSTED_MESSAGE,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  ESCALATION_CHANNELS,
  ESCALATION_OPTIONS_DEFAULTS,
  HEAL_ESCALATION_REQUIRED_MESSAGE,
  PREFLIGHT_OPTIONS_DEFAULTS,
  PROBE_CHANNELS,
  escalationDecisionSchema,
  escalationRequestSchema,
  escalationRoundOf,
  nextEscalationChannel,
  resolveAttributionOptions,
  resolveEscalationOptions,
  resolvePreflightMode,
  resolveProbeOptions,
  runEscalationSchema,
  runOptionsSchema,
  runSchema,
} from '../index.ts';

const RUN = {
  id: 'run_0000000000000003',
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

const ESCALATION = { channel: 'dispatch' as const, round: 2, result: 'failed' as const, runId: 'run_1' };

describe('runOptions 四组增项（plan §6.2）', () => {
  it('全都可省略（旧请求零回归），且 strict 拒收未知键', () => {
    expect(runOptionsSchema.safeParse({}).success).toBe(true);
    expect(runOptionsSchema.safeParse({ attribution: { enabled: true, reproduce: 3 } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ probe: { channels: ['role', 'coord'], repeat: 2 } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ preflight: { mode: 'warn' } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ escalation: { maxRounds: 2, maxAttemptsPerRound: 2 } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ escalation: { maxRounds: 2, bogus: 1 } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ preflight: { mode: 'strict' } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ probe: { channels: ['coord', 'magic'] } }).success).toBe(false);
  });

  it('缺省值：preflight=enforce、maxRounds=4、maxAttemptsPerRound=3、reproduce=3', () => {
    expect(resolvePreflightMode(undefined)).toBe('enforce');
    expect(PREFLIGHT_OPTIONS_DEFAULTS.mode).toBe('enforce');
    expect(resolveEscalationOptions(undefined)).toEqual({ maxRounds: 4, maxAttemptsPerRound: 3 });
    expect(ESCALATION_OPTIONS_DEFAULTS).toEqual({ maxRounds: 4, maxAttemptsPerRound: 3 });
    expect(ATTRIBUTION_REPRODUCE_DEFAULT).toBe(3);
    expect(resolveAttributionOptions(undefined)).toEqual({ enabled: false, reproduce: 3 });
  });

  it('探针缺省覆盖三档通道（role/dispatch/coord），且不改调用方数组', () => {
    expect([...PROBE_CHANNELS]).toEqual(['role', 'dispatch', 'coord']);
    const options = resolveProbeOptions(undefined);
    expect(options.channels).toEqual(['role', 'dispatch', 'coord']);
    expect(options.inputs).toEqual([]);
    expect(options.repeat).toBe(1);
    const provided = ['role'];
    const resolved = resolveProbeOptions({ channels: provided as ('role')[] });
    resolved.channels.push('coord');
    expect(provided).toEqual(['role']);
  });

  it('显式值覆盖缺省', () => {
    expect(resolvePreflightMode({ mode: 'off' })).toBe('off');
    expect(resolveEscalationOptions({ maxRounds: 2, maxAttemptsPerRound: 5 })).toEqual({
      maxRounds: 2,
      maxAttemptsPerRound: 5,
    });
    expect(resolveAttributionOptions({ enabled: true })).toEqual({ enabled: true, reproduce: 3 });
  });
});

describe('升级阶梯（plan §5 C1）', () => {
  it('四档顺序固定：role → dispatch → coord → networkWait', () => {
    expect([...ESCALATION_CHANNELS]).toEqual(['role', 'dispatch', 'coord', 'networkWait']);
    expect(ESCALATION_CHANNELS.map((channel) => escalationRoundOf(channel))).toEqual([1, 2, 3, 4]);
  });

  it('下一档：逐级上升，末端为 null', () => {
    expect(nextEscalationChannel('role')).toBe('dispatch');
    expect(nextEscalationChannel('dispatch')).toBe('coord');
    expect(nextEscalationChannel('coord')).toBe('networkWait');
    expect(nextEscalationChannel('networkWait')).toBeNull();
  });
});

describe('升级记录与门禁请求/答复 schema', () => {
  it('Run.escalations 可选；带上合法记录能通过', () => {
    expect(runSchema.safeParse(RUN).success).toBe(true);
    expect(runSchema.safeParse({ ...RUN, escalations: [ESCALATION] }).success).toBe(true);
  });

  it('记录要求 channel/round/result，未知结果拒收', () => {
    expect(runEscalationSchema.safeParse(ESCALATION).success).toBe(true);
    expect(runEscalationSchema.safeParse({ ...ESCALATION, result: 'maybe' }).success).toBe(false);
    expect(runEscalationSchema.safeParse({ ...ESCALATION, round: 5 }).success).toBe(false);
    expect(runEscalationSchema.safeParse({ ...ESCALATION, extra: 1 }).success).toBe(false);
  });

  it('请求体 strict（只有 channel/caseId 两个可选项）', () => {
    expect(escalationRequestSchema.safeParse({}).success).toBe(true);
    expect(escalationRequestSchema.safeParse({ channel: 'coord', caseId: 'case_1' }).success).toBe(true);
    expect(escalationRequestSchema.safeParse({ channel: 'magic' }).success).toBe(false);
    expect(escalationRequestSchema.safeParse({ rounds: 2 }).success).toBe(false);
  });

  it('答复 schema 要求 nextChannel 显式 null（阶梯末端）而不是缺省', () => {
    const decision = {
      runId: 'run_1',
      caseId: 'case_1',
      channel: 'role',
      round: 1,
      nextChannel: 'dispatch',
      attemptsAtChannel: 1,
      maxAttemptsPerRound: 3,
      remainingAttempts: 2,
      escalation: { ...ESCALATION, channel: 'role', round: 1 },
      note: '放行',
    };
    expect(escalationDecisionSchema.safeParse(decision).success).toBe(true);
    expect(escalationDecisionSchema.safeParse({ ...decision, nextChannel: null }).success).toBe(true);
    const { nextChannel: _omitted, ...withoutNext } = decision;
    expect(escalationDecisionSchema.safeParse(withoutNext).success).toBe(false);
  });
});

describe('两个 409 错误码只追加（plan §6.4）', () => {
  it('追加在末尾，且状态都是 409', () => {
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
    expect(ERROR_HTTP_STATUS.HEAL_ESCALATION_REQUIRED).toBe(409);
    expect(ERROR_HTTP_STATUS.CHANNEL_EXHAUSTED).toBe(409);
  });

  it('文案必须给出下一步（升级建议 / 预算冻结后该做什么）', () => {
    expect(HEAL_ESCALATION_REQUIRED_MESSAGE).toContain('nextChannel');
    expect(CHANNEL_EXHAUSTED_MESSAGE).toContain('通道诊断报告');
  });
});
