/**
 * P0-3 证据门白盒测试（plan §5 N5 匹配表逐行）。
 *
 * 结论 × 证据类 × 可复现次数 的每一条都覆盖「通过 / 不通过」两半 ——
 * 门禁的价值全在「该拒的必须拒」，只测通过等于没测。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evidenceGateSchema, type ContrastMatrix, type EvidenceGateClaim, type EvidenceKind } from '@pw-auto/contracts';
import {
  CONCLUSION_REQUIRED_EVIDENCE,
  EVIDENCE_GATE_RULE_IDS,
  evaluateConclusionAgainstRun,
  evaluateEvidenceClaim,
  evaluateEvidenceGate,
  MATRIX_MIN_ATTEMPTS,
  MATRIX_REQUIRED_CHANNELS,
  parseMatrixRef,
  type MatrixRefTarget,
} from '../services/evidence-gate.ts';

function evidenceOf(kind: EvidenceKind, reproducibleRuns = 3) {
  return { kind, refs: [`ref:${kind}`], reproducibleRuns };
}

function claimOf(overrides: Partial<EvidenceGateClaim> = {}): EvidenceGateClaim {
  return {
    conclusion: 'productDefect',
    evidence: [evidenceOf('crossChannelContrast'), evidenceOf('productSideObservable')],
    contrastMatrixRef: 'matrix:1',
    ...overrides,
  };
}

const rulesOf = (claim: EvidenceGateClaim): string[] => {
  const result = evaluateEvidenceGate(claim);
  expect(evidenceGateSchema.safeParse(result).success).toBe(true);
  return result.violations.map((item) => item.rule);
};

describe('匹配表：每条结论都要「该过的过、该拒的拒」', () => {
  it('productDefect：E1 + E2 齐 → 通过；只有 E1 → 拒（缺 E2）', () => {
    expect(rulesOf(claimOf())).toEqual([]);
    expect(
      rulesOf(claimOf({ evidence: [evidenceOf('crossChannelContrast')] })),
    ).toContain('PRODUCT_DEFECT_REQUIRES_E1_E2');
  });

  it('productDefect：只有 E2 也没有 E1 → 拒', () => {
    expect(rulesOf(claimOf({ evidence: [evidenceOf('productSideObservable')] }))).toContain(
      'PRODUCT_DEFECT_REQUIRES_E1_E2',
    );
  });

  it('automationChannel：E1 → 通过；只有 E2 → 拒', () => {
    expect(
      rulesOf(claimOf({ conclusion: 'automationChannel', evidence: [evidenceOf('crossChannelContrast')] })),
    ).toEqual([]);
    expect(
      rulesOf(claimOf({ conclusion: 'automationChannel', evidence: [evidenceOf('productSideObservable')] })),
    ).toContain('AUTOMATION_CHANNEL_REQUIRES_E1');
  });

  it('testData：E3 → 通过；用 E1 顶替 → 拒', () => {
    expect(
      rulesOf(claimOf({ conclusion: 'testData', evidence: [evidenceOf('singleVariableControl')] })),
    ).toEqual([]);
    expect(
      rulesOf(claimOf({ conclusion: 'testData', evidence: [evidenceOf('crossChannelContrast')] })),
    ).toContain('TEST_DATA_REQUIRES_E3');
  });

  it('environment：E4 → 通过；用 E3 顶替 → 拒', () => {
    expect(rulesOf(claimOf({ conclusion: 'environment', evidence: [evidenceOf('baselineDelta')] }))).toEqual([]);
    expect(
      rulesOf(claimOf({ conclusion: 'environment', evidence: [evidenceOf('singleVariableControl')] })),
    ).toContain('ENVIRONMENT_REQUIRES_E4');
  });

  it('unstable：stable=false 或 E3 → 通过；stable=true 且没有 E3 → 拒', () => {
    expect(
      rulesOf(claimOf({ conclusion: 'unstable', evidence: [evidenceOf('baselineDelta')], stable: false, contrastMatrixRef: undefined })),
    ).toEqual([]);
    expect(
      rulesOf(claimOf({ conclusion: 'unstable', evidence: [evidenceOf('singleVariableControl')] })),
    ).toEqual([]);
    expect(
      rulesOf(claimOf({ conclusion: 'unstable', evidence: [evidenceOf('baselineDelta')], stable: true, contrastMatrixRef: undefined })),
    ).toContain('UNSTABLE_REQUIRES_E3_OR_STABLE_FALSE');
  });

  it('unknown：不下结论，任一类证据 ≥3 次即可通过；一条证据都没有 → 拒', () => {
    expect(rulesOf(claimOf({ conclusion: 'unknown', evidence: [evidenceOf('baselineDelta')], contrastMatrixRef: undefined }))).toEqual([]);
    expect(rulesOf(claimOf({ conclusion: 'unknown', evidence: [], contrastMatrixRef: undefined }))).toContain(
      'EVIDENCE_EMPTY',
    );
  });

  it('匹配表本身写全了 6 类结论', () => {
    expect(Object.keys(CONCLUSION_REQUIRED_EVIDENCE).sort()).toEqual([
      'automationChannel',
      'environment',
      'productDefect',
      'testData',
      'unknown',
      'unstable',
    ]);
  });
});

describe('通用规则：可复现 ≥3 次（任意结论）', () => {
  it('只复现 2 次 → 拒（且给出「不得定性」的说明）', () => {
    const result = evaluateEvidenceGate(
      claimOf({
        evidence: [
          { kind: 'crossChannelContrast', refs: ['matrix:1'], reproducibleRuns: 2 },
          { kind: 'productSideObservable', refs: ['artifact:log'], reproducibleRuns: 3 },
        ],
      }),
    );
    expect(result.violations.map((item) => item.rule)).toContain('REPRODUCIBLE_RUNS_BELOW_MIN');
    expect(result.violations.find((item) => item.rule === 'REPRODUCIBLE_RUNS_BELOW_MIN')?.message).toContain('2');
  });

  it('每条证据都 ≥3 次才放行（含 unknown）', () => {
    expect(
      evaluateEvidenceClaim(
        claimOf({
          conclusion: 'unknown',
          evidence: [evidenceOf('baselineDelta', 3)],
          contrastMatrixRef: undefined,
        }),
      ),
    ).toEqual([]);
    expect(
      evaluateEvidenceClaim(
        claimOf({ conclusion: 'unknown', evidence: [evidenceOf('baselineDelta', 1)], contrastMatrixRef: undefined }),
      ).map((item) => item.rule),
    ).toEqual(['REPRODUCIBLE_RUNS_BELOW_MIN']);
  });
});

describe('通用规则：E1 必须给对照矩阵引用（E3/E4 不要求）', () => {
  it('用了 E1 却没给 contrastMatrixRef → 拒', () => {
    expect(rulesOf(claimOf({ contrastMatrixRef: undefined }))).toContain('CONTRAST_MATRIX_REF_REQUIRED');
  });

  it('用了 E3 却没给 contrastMatrixRef → 不再拒（t48 / B1：E3 不是通道对照，不强制通道矩阵）', () => {
    expect(
      rulesOf(claimOf({ conclusion: 'testData', evidence: [evidenceOf('singleVariableControl')], contrastMatrixRef: undefined })),
    ).toEqual([]);
  });

  it('只用 E2/E4 时不要求矩阵引用', () => {
    expect(rulesOf(claimOf({ conclusion: 'environment', evidence: [evidenceOf('baselineDelta')], contrastMatrixRef: undefined }))).toEqual([]);
  });
});

describe('结论与运行结果不一致（finalize 才判）', () => {
  it('运行全绿却声明产品缺陷 → 拒', () => {
    const result = evaluateEvidenceGate(claimOf(), { runStatus: 'passed' });
    expect(result.verdict).toBe('fail');
    expect(result.violations.map((item) => item.rule)).toContain('CONCLUSION_CONTRADICTS_RUN_OUTCOME');
  });

  it('运行被取消 → 拒（没跑完不下结论）', () => {
    expect(evaluateConclusionAgainstRun(claimOf(), 'cancelled').map((item) => item.rule)).toEqual([
      'CONCLUSION_CONTRADICTS_RUN_OUTCOME',
    ]);
  });

  it('运行失败 → 不额外加违规', () => {
    expect(evaluateConclusionAgainstRun(claimOf(), 'failed')).toEqual([]);
  });

  it('unknown 与任何运行结果都不冲突', () => {
    expect(evaluateConclusionAgainstRun(claimOf({ conclusion: 'unknown' }), 'passed')).toEqual([]);
  });
});

describe('结果自洽与纯度', () => {
  it('verdict 与 violations 强绑定，且结果能被契约 schema 校验', () => {
    const fail = evaluateEvidenceGate(claimOf({ evidence: [evidenceOf('crossChannelContrast')] }));
    expect(fail.verdict).toBe('fail');
    expect(fail.violations.length).toBeGreaterThan(0);
    expect(evidenceGateSchema.safeParse(fail).success).toBe(true);

    const pass = evaluateEvidenceGate(claimOf());
    expect(pass.verdict).toBe('pass');
    expect(pass.violations).toEqual([]);
    expect(evidenceGateSchema.safeParse(pass).success).toBe(true);
  });

  it('默认档位是 enforce，显式 warn 会被带上（供服务层决定放行还是 422）', () => {
    expect(evaluateEvidenceGate(claimOf()).mode).toBe('enforce');
    expect(evaluateEvidenceGate(claimOf({ mode: 'warn' })).mode).toBe('warn');
  });

  it('纯函数：源码只依赖 contracts、冻结入参不抛、返回非 Promise、同输入同输出', () => {
    const source = readFileSync(new URL('../services/evidence-gate.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) expect(specifier).toBe('@pw-auto/contracts');
    expect(source).not.toContain('fetch(');
    expect(source).not.toContain('process.env');

    const claim = Object.freeze(claimOf());
    expect(() => evaluateEvidenceGate(claim)).not.toThrow();
    const result = evaluateEvidenceGate(claim);
    expect(typeof (result as unknown as { then?: unknown }).then).toBe('undefined');
    expect(evaluateEvidenceGate(claim)).toEqual(result);
  });

  it('规则名都是稳定机器码（测试与报表按它断言）', () => {
    expect(EVIDENCE_GATE_RULE_IDS).toContain('PRODUCT_DEFECT_REQUIRES_E1_E2');
    expect(EVIDENCE_GATE_RULE_IDS).toContain('REPRODUCIBLE_RUNS_BELOW_MIN');
    expect(EVIDENCE_GATE_RULE_IDS).toContain('CONCLUSION_CONTRADICTS_RUN_OUTCOME');
  });
});

// ============================================================================================
// t48（评审 B1）：E1 的方向按结论区分 —— 产品缺陷要全通道失败，通道问题要存在可通过通道
// ============================================================================================

/** 全通道失败的四格（t54：完整性要求覆盖 ESCALATION_CHANNELS 全部 4 档、每格 ≥3 次） */
const ALL_FAILED_CELLS: ContrastMatrix['cells'] = [
  { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
  { channel: 'dispatch', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
  { channel: 'coord', input: 'type', pass: 0, fail: 3, netRequests: 0 },
  { channel: 'networkWait', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
];

/** 造一份矩阵（缺省形态 = 通道问题：role 全败 / 其余三个通道全过 → verdict=channel；四通道 repeat=3 完整） */
function matrixOf(overrides: Partial<ContrastMatrix> = {}): ContrastMatrix {
  return {
    runId: 'run_matrix',
    caseId: 'case_matrix',
    generatedAt: '2026-01-01T00:00:00.000Z',
    repeat: 3,
    cells: [
      { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
      { channel: 'dispatch', input: 'fill', pass: 3, fail: 0, netRequests: 3 },
      { channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 },
      { channel: 'networkWait', input: 'fill', pass: 3, fail: 0, netRequests: 3 },
    ],
    verdict: 'channel',
    reasons: ['结论：通道问题（对照成立）'],
    tags: ['probe', 'contrast-matrix'],
    ...overrides,
  };
}

/** 全通道失败形态（产品缺陷的 E1）：四通道 pass=0 → verdict=noContrast（完整矩阵） */
function allFailedMatrix(runId = 'run_all_failed'): ContrastMatrix {
  return matrixOf({
    runId,
    verdict: 'noContrast',
    cells: ALL_FAILED_CELLS.map((cell) => ({ ...cell })),
    reasons: ['全部通道均失败：没有可对照的「可通过通道」'],
  });
}

/** 用固定的一份矩阵跑完整证据门（resolver 恒定返回它，避免 ref 字符串干扰方向判定） */
const rulesWithMatrix = (claim: EvidenceGateClaim, matrix: ContrastMatrix | null): string[] =>
  evaluateEvidenceGate(claim, { contrastMatrixOf: () => matrix }).violations.map((item) => item.rule);

/** 用「目标 → 矩阵」的查找表跑完整证据门（M1：按 ref 精确解析） */
const resolverOf =
  (map: Record<string, ContrastMatrix>) =>
  (target: MatrixRefTarget): ContrastMatrix | null =>
    map[`${target.kind}:${target.value}`] ?? null;

const rulesByRef = (claim: EvidenceGateClaim, map: Record<string, ContrastMatrix>): string[] =>
  evaluateEvidenceGate(claim, { contrastMatrixOf: resolverOf(map) }).violations.map((item) => item.rule);

describe('E1 方向：productDefect 要「全通道失败」（B1）', () => {
  it('全通道失败矩阵 + E2 → 通过', () => {
    expect(rulesWithMatrix(claimOf(), allFailedMatrix())).toEqual([]);
  });

  it('存在可通过通道（verdict=channel）→ 拒：那是通道问题，不是产品缺陷', () => {
    const gate = evaluateEvidenceGate(claimOf(), { contrastMatrixOf: () => matrixOf() });
    const violation = gate.violations.find((item) => item.rule === 'EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
    expect(violation).toBeDefined();
    expect(violation?.message).toContain('全通道失败');
    expect(violation?.message).toContain('automationChannel');
  });

  it('verdict=channel 或 pass>0 任一成立就拒（两个条件都判，不靠 verdict 单点兜底）', () => {
    // 完整矩阵（四通道 repeat=3）+ 全部 pass=0，但 verdict 谎称 channel → 靠 verdict 抓
    const verdictOnly = matrixOf({
      verdict: 'channel',
      cells: ALL_FAILED_CELLS.map((cell) => ({ ...cell })),
    });
    expect(rulesWithMatrix(claimOf(), verdictOnly)).toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
    // 完整矩阵 + verdict=noContrast，但某格 pass>0 → 靠 pass 抓
    const passOnly = matrixOf({
      verdict: 'noContrast',
      cells: [
        { channel: 'role', input: 'fill', pass: 1, fail: 2, netRequests: 1 },
        { channel: 'dispatch', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
        { channel: 'coord', input: 'type', pass: 0, fail: 3, netRequests: 0 },
        { channel: 'networkWait', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
      ],
    });
    expect(rulesWithMatrix(claimOf(), passOnly)).toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
  });
});

describe('E1 方向：automationChannel 要「存在可通过通道」（B1）', () => {
  const channelClaim = claimOf({ conclusion: 'automationChannel', evidence: [evidenceOf('crossChannelContrast')] });

  it('verdict=channel → 通过', () => {
    expect(rulesWithMatrix(channelClaim, matrixOf())).toEqual([]);
  });

  it('全通道失败（verdict≠channel）→ 拒', () => {
    expect(rulesWithMatrix(channelClaim, allFailedMatrix())).toContain('EVIDENCE_MATRIX_NO_PASSING_CHANNEL');
  });
});

describe('E3 / E4 / unstable 不要求通道矩阵（B1）', () => {
  it('testData + E3 无 contrastMatrixRef → 结构校验通过', () => {
    expect(
      rulesOf(claimOf({ conclusion: 'testData', evidence: [evidenceOf('singleVariableControl')], contrastMatrixRef: undefined })),
    ).toEqual([]);
  });

  it('testData + E3 即使给了矩阵语境也不判方向（E3 不是通道对照）', () => {
    expect(
      rulesWithMatrix(
        claimOf({ conclusion: 'testData', evidence: [evidenceOf('singleVariableControl')], contrastMatrixRef: 'matrix:anything' }),
        matrixOf(),
      ),
    ).toEqual([]);
  });

  it('environment（E4）/ unstable 一直都不需要矩阵', () => {
    expect(
      rulesOf(claimOf({ conclusion: 'environment', evidence: [evidenceOf('baselineDelta')], contrastMatrixRef: undefined })),
    ).toEqual([]);
    expect(
      rulesOf(
        claimOf({ conclusion: 'unstable', evidence: [evidenceOf('baselineDelta')], stable: false, contrastMatrixRef: undefined }),
      ),
    ).toEqual([]);
  });
});

// ============================================================================================
// t54（第二轮评审）：矩阵**完整性** —— 方向再对，矩阵不完整也不能当证据
// ============================================================================================

describe('矩阵完整性：空 / 单通道 / 只跑 networkWait / repeat<3 都不得放行（t54）', () => {
  const channelClaim = claimOf({ conclusion: 'automationChannel', evidence: [evidenceOf('crossChannelContrast')] });
  const failCell = (channel: ContrastMatrix['cells'][number]['channel'], attempts = 3) => ({
    channel,
    input: 'fill' as const,
    pass: 0,
    fail: attempts,
    netRequests: 0,
  });

  it('判据集合与归因同源：定位通道 = role/dispatch/coord（networkWait 不算）', () => {
    expect([...MATRIX_REQUIRED_CHANNELS]).toEqual(['role', 'dispatch', 'coord']);
    expect(MATRIX_MIN_ATTEMPTS).toBe(3);
  });

  it('空矩阵（cells=[]）：productDefect 与 automationChannel 都判 EVIDENCE_MATRIX_INCOMPLETE，不进方向判定', () => {
    const empty = matrixOf({ cells: [], verdict: 'noContrast', reasons: ['（空矩阵）'] });
    for (const claim of [claimOf(), channelClaim]) {
      const rules = rulesWithMatrix(claim, empty);
      expect(rules).toContain('EVIDENCE_MATRIX_INCOMPLETE');
      expect(rules).not.toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
      expect(rules).not.toContain('EVIDENCE_MATRIX_NO_PASSING_CHANNEL');
    }
  });

  it('只有 role 一个通道全败（无对照覆盖）：不能证明「全通道」—— productDefect 拒', () => {
    const single = matrixOf({ cells: [failCell('role')], verdict: 'noContrast' });
    const rules = rulesWithMatrix(claimOf(), single);
    expect(rules).toContain('EVIDENCE_MATRIX_INCOMPLETE');
    expect(rules).not.toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
  });

  it('只有 networkWait 全败（不在定位通道集合内）：同样判不完整，productDefect 拒', () => {
    const waitOnly = matrixOf({ cells: [failCell('networkWait')], verdict: 'noContrast' });
    const rules = rulesWithMatrix(claimOf(), waitOnly);
    expect(rules).toContain('EVIDENCE_MATRIX_INCOMPLETE');
    expect(rules).not.toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
  });

  it('repeat<3 的四格全败：plan P3「三次一致」不满足 —— productDefect 与 automationChannel 都拒', () => {
    const once = matrixOf({
      repeat: 1,
      cells: [failCell('role', 1), failCell('dispatch', 1), failCell('coord', 1), failCell('networkWait', 1)],
      verdict: 'noContrast',
    });
    for (const claim of [claimOf(), channelClaim]) {
      expect(rulesWithMatrix(claim, once)).toContain('EVIDENCE_MATRIX_INCOMPLETE');
    }
    expect(rulesWithMatrix(claimOf(), once)).not.toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
  });

  it('repeat 写 3 但某格实际只跑了 2 次：数据不完整，仍然拒（不靠 repeat 字段自证）', () => {
    const thin = matrixOf({
      cells: [failCell('role'), failCell('dispatch'), failCell('coord', 2), failCell('networkWait')],
      verdict: 'noContrast',
    });
    expect(rulesWithMatrix(claimOf(), thin)).toContain('EVIDENCE_MATRIX_INCOMPLETE');
  });

  it('合法情形仍通过：四通道 × repeat=3 全败 + E2 → productDefect 通过（防止修成一律拒绝）', () => {
    expect(rulesWithMatrix(claimOf(), allFailedMatrix())).toEqual([]);
  });

  it('automationChannel 方向不受影响：四通道 repeat=3 的 channel 形态 → 通过；全败 → NO_PASSING_CHANNEL', () => {
    expect(rulesWithMatrix(channelClaim, matrixOf())).toEqual([]);
    expect(rulesWithMatrix(channelClaim, allFailedMatrix())).toContain('EVIDENCE_MATRIX_NO_PASSING_CHANNEL');
  });

  it('完整性违规的 message 说清缺什么（单元格 / 定位通道 / 次数），并指路 probe', () => {
    const emptyViolation = evaluateEvidenceGate(claimOf(), {
      contrastMatrixOf: () => matrixOf({ cells: [], verdict: 'noContrast' }),
    }).violations.find((item) => item.rule === 'EVIDENCE_MATRIX_INCOMPLETE');
    expect(emptyViolation?.message).toContain('cells 为空');
    expect(emptyViolation?.message).toContain('probe');

    const singleViolation = evaluateEvidenceGate(claimOf(), {
      contrastMatrixOf: () => matrixOf({ cells: [failCell('role')], verdict: 'noContrast' }),
    }).violations.find((item) => item.rule === 'EVIDENCE_MATRIX_INCOMPLETE');
    expect(singleViolation?.message).toContain('dispatch');
    expect(singleViolation?.message).toContain('networkWait');

    const repeatViolation = evaluateEvidenceGate(claimOf(), {
      contrastMatrixOf: () =>
        matrixOf({
          repeat: 1,
          cells: [failCell('role', 1), failCell('dispatch', 1), failCell('coord', 1), failCell('networkWait', 1)],
          verdict: 'noContrast',
        }),
    }).violations.find((item) => item.rule === 'EVIDENCE_MATRIX_INCOMPLETE');
    expect(repeatViolation?.message).toContain('repeat=1');
    expect(repeatViolation?.message).toContain('三次一致');
  });

  it('t58：补救指引必须可执行 —— 说清「另建 run」且点明同一 run 是幂等回放', () => {
    const message =
      evaluateEvidenceGate(claimOf(), {
        contrastMatrixOf: () => matrixOf({ cells: [], verdict: 'noContrast' }),
      }).violations.find((item) => item.rule === 'EVIDENCE_MATRIX_INCOMPLETE')?.message ?? '';
    // 不能只写「重跑 probe」：同一 run 的 probe 是幂等回放，重跑拿回的是旧矩阵
    expect(message).toContain('另建一个 run');
    expect(message).toContain('幂等回放');
    expect(message).toContain('不会覆盖旧矩阵');
    expect(message).toContain('probe');
  });
});

describe('矩阵 ref 精确解析（M1）', () => {
  it('matrix:<runId> / run:<runId> 按该 run 取，不被「最近一份」盖掉；case:<caseId> 取该用例的', () => {
    const map = {
      'run:run_old': allFailedMatrix('run_old'),
      'case:case_1': matrixOf({ runId: 'run_new' }),
    };
    expect(rulesByRef(claimOf({ contrastMatrixRef: 'matrix:run_old' }), map)).toEqual([]);
    expect(rulesByRef(claimOf({ contrastMatrixRef: 'run:run_old' }), map)).toEqual([]);
    expect(rulesByRef(claimOf({ contrastMatrixRef: 'case:case_1' }), map)).toContain(
      'EVIDENCE_MATRIX_HAS_PASSING_CHANNEL',
    );
  });

  it('裸 id 先按 runId 再按 caseId；同名时 runId 优先', () => {
    const map = {
      'run:run_x': allFailedMatrix('run_x'),
      'case:case_y': allFailedMatrix('run_y'),
    };
    expect(rulesByRef(claimOf({ contrastMatrixRef: 'run_x' }), map)).toEqual([]);
    expect(rulesByRef(claimOf({ contrastMatrixRef: 'case_y' }), map)).toEqual([]);
    const both = {
      'run:id_1': allFailedMatrix('run_1'),
      'case:id_1': matrixOf({ runId: 'run_2' }),
    };
    // 裸 id 先命中 runId（全失败 → 产品缺陷可过）；若先按 caseId 就会判 HAS_PASSING_CHANNEL
    expect(rulesByRef(claimOf({ contrastMatrixRef: 'id_1' }), both)).toEqual([]);
  });

  it('引用不存在的 runId → 解析不到 → EVIDENCE_MATRIX_REF_UNRESOLVED（不拿别的矩阵顶替）', () => {
    const map = { 'case:case_1': matrixOf() };
    const rules = rulesByRef(claimOf({ contrastMatrixRef: 'matrix:run_missing' }), map);
    expect(rules).toContain('EVIDENCE_MATRIX_REF_UNRESOLVED');
    expect(rules).not.toContain('EVIDENCE_MATRIX_HAS_PASSING_CHANNEL');
  });

  it('较早 run 的合法 ref 不被误拒（旧实现只看最近 20 个 run 的第一份矩阵）', () => {
    // 用例最近一份矩阵是「通道问题」形态；被引用的较早 run 才是「全通道失败」形态。
    const older = allFailedMatrix('run_older');
    const newer = matrixOf({ runId: 'run_newer' });
    const rules = evaluateEvidenceGate(claimOf({ contrastMatrixRef: 'matrix:run_older' }), {
      contrastMatrixOf: (target) =>
        target.kind === 'run' ? (target.value === 'run_older' ? older : null) : newer,
    }).violations.map((item) => item.rule);
    // 拿「最近一份 = newer」去校验会误判 HAS_PASSING_CHANNEL；按 ref 精确取 older 则通过
    expect(rules).toEqual([]);
  });

  it('ref 语法：matrix:/run:/case:/裸 id 都解析成候选，非法写法一律 null', () => {
    expect(parseMatrixRef('matrix:run_1')).toEqual([{ kind: 'run', value: 'run_1' }]);
    expect(parseMatrixRef('run:run_1')).toEqual([{ kind: 'run', value: 'run_1' }]);
    expect(parseMatrixRef('case:case_1')).toEqual([{ kind: 'case', value: 'case_1' }]);
    expect(parseMatrixRef('plain_1')).toEqual([
      { kind: 'run', value: 'plain_1' },
      { kind: 'case', value: 'plain_1' },
    ]);
    expect(parseMatrixRef('')).toBeNull();
    expect(parseMatrixRef('matrix:')).toBeNull();
    expect(parseMatrixRef('run:')).toBeNull();
    expect(parseMatrixRef('case:')).toBeNull();
    expect(parseMatrixRef('a b')).toBeNull();
  });
});
