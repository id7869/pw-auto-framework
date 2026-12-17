/**
 * P0-3 契约测试：证据门（plan §5 N5 / §6.1 / §6.4 / §7）。
 *
 * 锁死两件事：
 * 1) 两张词表（6 结论 / 4 证据类）与「≥3 次」阈值 —— 下游按名字与顺序断言；
 * 2) 证据门结论必须自洽（fail 必须带违规、pass 不得带违规），且 error 码只追加、状态 422。
 */

import { describe, expect, it } from 'vitest';
import {
  CONCLUSION_KINDS,
  EVIDENCE_GATE_UNMET_MESSAGE,
  EVIDENCE_ITEM_MIN_RUNS,
  EVIDENCE_KINDS,
  EVIDENCE_KIND_LABELS,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  evidenceGateClaimSchema,
  evidenceGateSchema,
  runItemSchema,
  runOptionsSchema,
  runSchema,
} from '../index.ts';

const RUN = {
  id: 'run_0000000000000002',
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

const ITEM = {
  itemKey: 'case_1',
  caseId: 'case_1',
  rowIndex: null,
  title: '检索客户',
  projectName: null,
  outcome: 'unexpected' as const,
  durationMs: 12,
  attempts: [],
};

const CLAIM = {
  conclusion: 'productDefect' as const,
  evidence: [
    { kind: 'crossChannelContrast' as const, refs: ['matrix:1'], reproducibleRuns: 3 },
    { kind: 'productSideObservable' as const, refs: ['artifact:log'], reproducibleRuns: 3 },
  ],
  contrastMatrixRef: 'matrix:1',
};

const GATE_PASS = {
  conclusion: 'productDefect' as const,
  mode: 'enforce' as const,
  verdict: 'pass' as const,
  violations: [],
  evidence: CLAIM.evidence,
  contrastMatrixRef: 'matrix:1',
};

describe('证据门词表（plan §6.1）', () => {
  it('CONCLUSION_KINDS 恰好 6 类且顺序固定', () => {
    expect([...CONCLUSION_KINDS]).toEqual([
      'automationChannel',
      'productDefect',
      'testData',
      'environment',
      'unstable',
      'unknown',
    ]);
  });

  it('EVIDENCE_KINDS 恰好 4 类且顺序固定（E1–E4）', () => {
    expect([...EVIDENCE_KINDS]).toEqual([
      'crossChannelContrast',
      'productSideObservable',
      'singleVariableControl',
      'baselineDelta',
    ]);
    expect(EVIDENCE_KIND_LABELS.crossChannelContrast).toBe('E1 跨通道对照');
    expect(EVIDENCE_KIND_LABELS.productSideObservable).toBe('E2 产品侧可观测');
  });

  it('可复现阈值是 3（plan §5 N5）', () => {
    expect(EVIDENCE_ITEM_MIN_RUNS).toBe(3);
  });
});

describe('错误码只追加（plan §6.4）', () => {
  it('EVIDENCE_GATE_UNMET 在 P0-3 段（其后只允许 P0-4 追加的两个 409），状态 422', () => {
    expect(ERROR_CODES).toContain('EVIDENCE_GATE_UNMET');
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
    expect(ERROR_HTTP_STATUS.EVIDENCE_GATE_UNMET).toBe(422);
  });

  it('错误信封前缀文案把「人工对照不算证据」写出来了', () => {
    expect(EVIDENCE_GATE_UNMET_MESSAGE).toContain('人工对照');
  });
});

describe('evidenceGateSchema（结果侧）', () => {
  it('pass 不能带违规、fail 必须带违规明细', () => {
    expect(evidenceGateSchema.safeParse(GATE_PASS).success).toBe(true);
    expect(
      evidenceGateSchema.safeParse({ ...GATE_PASS, violations: [{ rule: 'X', message: 'y' }] }).success,
    ).toBe(false);
    expect(evidenceGateSchema.safeParse({ ...GATE_PASS, verdict: 'fail' }).success).toBe(false);
    expect(
      evidenceGateSchema.safeParse({
        ...GATE_PASS,
        verdict: 'fail',
        violations: [{ rule: 'PRODUCT_DEFECT_REQUIRES_E1_E2', message: '缺 E2' }],
      }).success,
    ).toBe(true);
  });

  it('未知结论 / 未知证据类 / 多余字段一律拒收', () => {
    expect(evidenceGateSchema.safeParse({ ...GATE_PASS, conclusion: 'bug' }).success).toBe(false);
    expect(
      evidenceGateSchema.safeParse({
        ...GATE_PASS,
        evidence: [{ kind: 'humanReview', refs: ['x'], reproducibleRuns: 3 }],
      }).success,
    ).toBe(false);
    expect(evidenceGateSchema.safeParse({ ...GATE_PASS, extra: 1 }).success).toBe(false);
  });
});

describe('evidenceGateClaimSchema（申报侧）', () => {
  it('合法申报通过；证据 refs 不能为空数组（空引用等于空口）', () => {
    expect(evidenceGateClaimSchema.safeParse(CLAIM).success).toBe(true);
    expect(
      evidenceGateClaimSchema.safeParse({ ...CLAIM, evidence: [{ kind: 'crossChannelContrast', refs: [], reproducibleRuns: 3 }] })
        .success,
    ).toBe(false);
  });

  it('mode 只接受 enforce / warn', () => {
    expect(evidenceGateClaimSchema.safeParse({ ...CLAIM, mode: 'warn' }).success).toBe(true);
    expect(evidenceGateClaimSchema.safeParse({ ...CLAIM, mode: 'off' }).success).toBe(false);
  });
});

describe('Run / RunItem / runOptions 的证据门字段是可选增量', () => {
  it('旧数据（没有 evidenceGate）照常通过', () => {
    expect(runSchema.safeParse(RUN).success).toBe(true);
    expect(runItemSchema.safeParse(ITEM).success).toBe(true);
    expect(runOptionsSchema.safeParse({}).success).toBe(true);
  });

  it('run 带上证据门结论、options 带上申报都能通过', () => {
    expect(runSchema.safeParse({ ...RUN, evidenceGate: GATE_PASS }).success).toBe(true);
    expect(runItemSchema.safeParse({ ...ITEM, evidenceGate: GATE_PASS }).success).toBe(true);
    const options = runOptionsSchema.parse({ evidenceGate: CLAIM });
    expect(options.evidenceGate?.conclusion).toBe('productDefect');
  });
});
