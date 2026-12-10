/**
 * 通道矩阵探针单测（P1-2 / plan §5 N2）：聚合与判定都是纯函数，执行器注入假实现，
 * 不启动浏览器、不碰 Playwright。
 */

import { describe, expect, it } from 'vitest';
import { contrastMatrixSchema } from '@pw-auto/contracts';
import {
  DEFAULT_CONTRAST_CELLS,
  aggregateContrast,
  decideContrastVerdict,
  runChannelProbe,
  type ContrastAttempt,
  type ContrastCellSpec,
  type ContrastProbeExecutor,
} from '../runner/channelProbe.ts';

const CELLS: ContrastCellSpec[] = [
  { channel: 'role', input: 'fill' },
  { channel: 'coord', input: 'type' },
];

const attempt = (ok: boolean, netRequests: number, note?: string): ContrastAttempt => ({
  ok,
  netRequests,
  ...(note === undefined ? {} : { note }),
});

describe('聚合：0/3、1/3、3/3 三类 cell', () => {
  it('pass/fail/netRequests 逐格累计，notes 只收失败摘要', () => {
    const matrix = aggregateContrast({
      runId: 'run_1',
      caseId: 'case_1',
      repeat: 3,
      cells: CELLS,
      attempts: [
        // role：0/3 全失败，共 0 个检索请求（案例 C 的「没触发检索」形态）
        [attempt(false, 0, 'locator 超时'), attempt(false, 0, 'locator 超时'), attempt(false, 0, 'locator 超时')],
        // coord：3/3 全通过，共 3 个请求
        [attempt(true, 1), attempt(true, 1), attempt(true, 1)],
      ],
      now: () => '2026-01-01T00:00:00.000Z',
    });

    expect(matrix.cells[0]).toMatchObject({ channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 });
    expect(matrix.cells[0]?.notes).toHaveLength(3);
    expect(matrix.cells[1]).toMatchObject({ channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 });
    expect(matrix.cells[1]?.notes).toBeUndefined();
    expect(matrix.generatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(matrix.repeat).toBe(3);
    expect(matrix.tags).toEqual(['probe', 'contrast-matrix']);
    expect(contrastMatrixSchema.safeParse(matrix).success).toBe(true);
  });

  it('1/3 的混合格：pass=1 fail=2，netRequests 按次数累加', () => {
    const matrix = aggregateContrast({
      runId: 'run_1',
      caseId: 'case_1',
      repeat: 3,
      cells: [CELLS[0]!],
      attempts: [[attempt(true, 1), attempt(false, 0, '超时'), attempt(false, 0, '超时')]],
    });
    expect(matrix.cells[0]).toMatchObject({ pass: 1, fail: 2, netRequests: 1 });
  });
});

describe('判定口径（verdict）', () => {
  const cell = (channel: ContrastCellSpec['channel'], pass: number, fail: number) => ({
    channel,
    input: 'fill' as const,
    pass,
    fail,
    netRequests: pass,
  });

  it('一档 3/3、另一档 0/3 → channel（对照成立）', () => {
    const decided = decideContrastVerdict([cell('role', 0, 3), cell('coord', 3, 0)], 3);
    expect(decided.verdict).toBe('channel');
    expect(decided.reasons.join('\n')).toContain('对照成立');
    expect(decided.reasons.join('\n')).toContain('coord/fill');
  });

  it('只有混合格 → unstable', () => {
    expect(decideContrastVerdict([cell('role', 1, 2), cell('coord', 2, 1)], 3).verdict).toBe('unstable');
  });

  it('全失败 → noContrast（不许据此判通道问题）', () => {
    const decided = decideContrastVerdict([cell('role', 0, 3), cell('coord', 0, 3)], 3);
    expect(decided.verdict).toBe('noContrast');
    expect(decided.reasons.join('\n')).toContain('没有可对照');
  });

  it('全通过 → noContrast', () => {
    expect(decideContrastVerdict([cell('role', 3, 0), cell('coord', 3, 0)], 3).verdict).toBe('noContrast');
  });

  it('channel 优先于 unstable：存在对照组时，其它格的抖动不改变结论', () => {
    expect(decideContrastVerdict([cell('role', 0, 3), cell('dispatch', 1, 2), cell('coord', 3, 0)], 3).verdict).toBe(
      'channel',
    );
  });
});

describe('runChannelProbe：注入执行器，逐格 × repeat 调用', () => {
  it('按 repeat 跑满，执行器抛错按该次失败计入而不中断整张矩阵', async () => {
    const calls: string[] = [];
    const execute: ContrastProbeExecutor = (spec, index) => {
      calls.push(`${spec.channel}/${spec.input}#${index}`);
      if (spec.channel === 'role') throw new Error('locator 超时');
      return { ok: true, netRequests: 1 };
    };
    const matrix = await runChannelProbe({
      runId: 'run_9',
      caseId: 'case_9',
      repeat: 3,
      cells: CELLS,
      execute,
      now: () => '2026-02-02T00:00:00.000Z',
    });

    expect(calls).toHaveLength(6); // 2 格 × 3 次
    expect(matrix.cells[0]).toMatchObject({ channel: 'role', pass: 0, fail: 3 });
    expect(matrix.cells[0]?.notes?.[0]).toContain('locator 超时');
    expect(matrix.cells[1]).toMatchObject({ channel: 'coord', pass: 3, fail: 0 });
    expect(matrix.verdict).toBe('channel');
  });

  it('缺省矩阵 = plan 的四个对照格，repeat 缺省 3', async () => {
    let calls = 0;
    const matrix = await runChannelProbe({
      runId: 'run_1',
      caseId: 'case_1',
      execute: () => {
        calls += 1;
        return { ok: true, netRequests: 0 };
      },
    });
    expect(calls).toBe(DEFAULT_CONTRAST_CELLS.length * 3);
    expect(matrix.cells.map((cell) => `${cell.channel}/${cell.input}`)).toEqual([
      'role/fill',
      'dispatch/fill',
      'coord/type',
      'networkWait/fill',
    ]);
    expect(matrix.repeat).toBe(3);
    expect(matrix.verdict).toBe('noContrast'); // 全通过 → 不下通道结论
  });
});
