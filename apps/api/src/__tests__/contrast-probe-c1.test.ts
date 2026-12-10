/**
 * t36：C1 自动取证（编排侧）。
 *
 * 验收要的是「C1 在矩阵缺失且执行器可用时必须自己触发一次 probe，拿到矩阵后再判通道」，
 * 以及「执行器不可用（501）时行为与 t30 一致（stopped + 点名 contrastMatrix）」。
 * 这里用注入 deps 的方式直接验编排，不跑真浏览器（真实执行器已在 contrast-probe-playwright.test.ts 验证）。
 */

import { describe, expect, it } from 'vitest';
import type { RunAttribution } from '@pw-auto/contracts';

import { runEscalationRound, type EscalationRoundDeps } from '../services/escalation.ts';

const BUDGET = { maxRounds: 4, maxAttemptsPerRound: 3 };

const CHANNEL_ATTRIBUTION: RunAttribution = {
  dimension: 'channel',
  signals: ['LOCATOR_CHANNEL_MISMATCH'],
  evidenceRefs: ['contrastMatrix'],
};

interface Harness {
  deps: EscalationRoundDeps;
  calls: string[];
  probeCalls: () => number;
}

function harness(options: {
  attribution?: RunAttribution;
  matrixAvailable?: () => boolean;
  probeMatrixOf?: EscalationRoundDeps['probeMatrixOf'];
} = {}): Harness {
  const calls: string[] = [];
  let probeCalls = 0;
  const deps: EscalationRoundDeps = {
    recordEscalation: (runId, channel) => {
      calls.push('record:' + channel);
      return { channel, round: 2 };
    },
    rerun: (caseId, channel) => {
      calls.push('rerun:' + channel);
      return 'run_next';
    },
    stateOf: () => ({
      channel: 'role',
      attemptsAtChannel: 2,
      trail: ['role'],
      budget: BUDGET,
      report: [{ channel: 'role', attempts: 3, failed: 2 }],
    }),
    matrixAvailableOf: options.matrixAvailable ?? (() => false),
    attributionOf: () => options.attribution ?? CHANNEL_ATTRIBUTION,
    ...(options.probeMatrixOf === undefined
      ? {}
      : {
          probeMatrixOf: async (runId: string): Promise<boolean> => {
            probeCalls += 1;
            calls.push('probe');
            return options.probeMatrixOf === undefined ? false : await options.probeMatrixOf(runId);
          },
        }),
  };
  return { deps, calls, probeCalls: () => probeCalls };
}

describe('t36 C1 自动取证：矩阵缺失时自己跑一次 probe', () => {
  it('矩阵缺失 + 执行器可用 → 先 probe 取证，再按矩阵/归因升级到 dispatch（不再点名缺矩阵）', async () => {
    let available = false;
    const { deps, calls, probeCalls } = harness({
      matrixAvailable: () => available,
      probeMatrixOf: async () => {
        available = true; // 探针跑成功：矩阵落库
        return true;
      },
    });
    const result = await runEscalationRound(deps, { runId: 'run_1', caseId: 'case_1' });

    // 1) 自己取过证（一次），且顺序在登记升级之前
    expect(probeCalls()).toBe(1);
    expect(calls).toEqual(['probe', 'record:dispatch', 'rerun:dispatch']);
    // 2) 拿到矩阵后按通道归因升级
    expect(result.status).toBe('escalated');
    expect(result.decision.nextChannel).toBe('dispatch');
    expect(result.nextRunId).toBe('run_next');
    // 3) 矩阵已可用 → missingEvidence 不再出现 contrastMatrix
    expect(result.decision.missingEvidence.join()).not.toContain('contrastMatrix');
  });

  it('同一 run 幂等：矩阵已存在时不再触发 probe（不重复跑）', async () => {
    const { deps, probeCalls } = harness({ matrixAvailable: () => true, probeMatrixOf: async () => true });
    const result = await runEscalationRound(deps, { runId: 'run_1', caseId: 'case_1' });
    expect(probeCalls()).toBe(0);
    expect(result.status).toBe('escalated');
  });

  it('执行器不可用（501）→ 与 t30 一致：归因 unknown 时 stopped，missingEvidence 点名 contrastMatrix 并说明原因', async () => {
    const { deps, probeCalls } = harness({
      attribution: { dimension: 'unknown', signals: [], evidenceRefs: [], note: '证据不足：缺通道矩阵' },
      matrixAvailable: () => false,
      probeMatrixOf: async () => false, // 501：没有执行器/浏览器起不来
    });
    const result = await runEscalationRound(deps, { runId: 'run_1', caseId: 'case_1' });

    expect(probeCalls()).toBe(1); // 尝试过取证（执行器不可用也要留痕）
    expect(result.status).toBe('stopped');
    expect(result.decision.stopReason).toBe('no_attribution');
    expect(result.decision.nextChannel).toBeNull();
    const missing = result.decision.missingEvidence.join();
    expect(missing).toContain('contrastMatrix');
    expect(missing).toContain('501');
  });

  it('没有接入自动取证（probeMatrixOf 缺省）→ 保持 t30 行为：不 probe，仍点名缺矩阵', async () => {
    const { deps, calls } = harness({
      attribution: { dimension: 'unknown', signals: [], evidenceRefs: [], note: '证据不足' },
      matrixAvailable: () => false,
    });
    const result = await runEscalationRound(deps, { runId: 'run_1', caseId: 'case_1' });
    expect(calls).toEqual([]);
    expect(result.status).toBe('stopped');
    expect(result.decision.missingEvidence.join()).toContain('contrastMatrix');
  });

  it('取证抛错也不改变判定口径（矩阵仍缺失 → 点名 contrastMatrix；不吞缺口、不伪造可用）', async () => {
    const { deps } = harness({
      matrixAvailable: () => false,
      probeMatrixOf: async () => {
        throw new Error('浏览器启动失败');
      },
    });
    const result = await runEscalationRound(deps, { runId: 'run_1', caseId: 'case_1' });
    // 归因是 channel（可判）→ 仍按阶梯升级，但缺失证据如实点名
    expect(result.status).toBe('escalated');
    expect(result.decision.missingEvidence.join()).toContain('contrastMatrix');
  });
});
