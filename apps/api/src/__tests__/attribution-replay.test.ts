/**
 * P0-2 补口（t28）：归因消费 N2/N3 证据的**手工对照集**。
 *
 * 口径澄清（t48 / 评审 B3，不得再被读成「验收线已达成」）：
 * - 这里是**手工构造的 6 场景对照集**（4 个可判 + 2 个按纪律必须 unknown），
 *   把 t26（副作用断言）与 t27（通道矩阵）产出的证据形状原样喂进规则，验证「永远 unknown」的规则真的可判；
 * - 它**不等于**方案 §10 要求的「6 个真实 run 回放」—— 那需要真浏览器 + 真被测系统，本轮拿不到，
 *   交付文档 §6.1（docs/AUTONOMY_DELIVERY_P0.md）已如实记为**未达成**；
 * - 因此本文件只证明「归因规则按证据形状可判 / 缺证据必 unknown」，
 *   **不能**宣称「≥5/6 历史 run 回放正确」。
 */

import { describe, expect, it } from 'vitest';
import type { RunItem, RunItemAttempt } from '@pw-auto/contracts';
import {
  attributeFailure,
  attributeRunItem,
  evidenceFromSources,
  type AttributionEvidenceSources,
} from '../diagnosis.ts';

/** 一条「什么都没采到」的基线：四个来源都缺失 */
const NO_SOURCES: AttributionEvidenceSources = {};

function attemptOf(index: number, status: RunItemAttempt['status'], message: string | null): RunItemAttempt {
  return {
    attempt: index,
    status,
    durationMs: 10,
    startTime: '2026-01-01T00:00:00.000Z',
    error: message === null ? null : { message },
    errorHash: `h-${index}`,
    steps: [],
    attachments: [],
    stdout: '',
    stderr: '',
    truncated: false,
  };
}

function itemOf(attempts: RunItemAttempt[]): RunItem {
  return {
    itemKey: 'case_c',
    caseId: 'case_c',
    rowIndex: null,
    title: '检索客户',
    projectName: null,
    outcome: 'unexpected',
    durationMs: 10,
    attempts,
  };
}

const TIMEOUT = 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")';

describe('附录 A 对照集（案例 C：role 0/3、dispatch 1/3、coord 3/3）', () => {
  it('场景1 role 覆盖 0/3 且失败前 0 条检索请求 → NO_SIDE_EFFECT_INPUT（通道）', () => {
    const attribution = attributeFailure(
      evidenceFromSources(
        {
          matrix: [{ channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 }],
          network: { relatedRequests: 0 },
        },
        ['TIMEOUT_WAIT'],
      ),
    );
    expect(attribution.dimension).toBe('channel');
    expect(attribution.signals).toContain('NO_SIDE_EFFECT_INPUT');
    expect(attribution.evidenceRefs.join()).toContain('0 条');
  });

  it('场景2 dispatch 覆盖 1/3（有请求但结果不一致）→ TIMING_NOT_READY（时序）', () => {
    const attribution = attributeFailure(
      evidenceFromSources(
        {
          matrix: [{ channel: 'dispatch', input: 'fill', pass: 1, fail: 2, netRequests: 3 }],
          network: { relatedRequests: 3 },
          repeatedOutcomes: ['failed', 'passed', 'failed'],
        },
        ['TIMEOUT_WAIT'],
      ),
    );
    expect(attribution.dimension).toBe('timing');
    expect(attribution.signals).toEqual(['TIMING_NOT_READY']);
  });

  it('场景3 coord 覆盖 3/3 但没有对照通道 → 不下结论（unknown，且注明证据不足）', () => {
    const attribution = attributeFailure(
      evidenceFromSources({ matrix: [{ channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 }] }, [
        'TIMEOUT_WAIT',
      ]),
    );
    expect(attribution.dimension).toBe('unknown');
    expect(attribution.signals).toEqual([]);
    expect(attribution.note).toContain('证据不足');
  });

  it('场景4 click 返回成功但目标状态未变 → EVENT_NOT_APPLIED（通道）', () => {
    const attribution = attributeFailure(
      evidenceFromSources({ state: { dispatched: true, changed: false } }, ['ASSERTION_MISMATCH']),
    );
    expect(attribution.dimension).toBe('channel');
    expect(attribution.signals).toEqual(['EVENT_NOT_APPLIED']);
  });

  it('场景5 role 全败 + coord 全过（N2 矩阵对照）→ LOCATOR_CHANNEL_MISMATCH（通道）', () => {
    const attribution = attributeFailure(
      evidenceFromSources(
        {
          matrix: [
            { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
            { channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 },
          ],
        },
        ['TIMEOUT_WAIT'],
      ),
    );
    expect(attribution.dimension).toBe('channel');
    expect(attribution.signals).toEqual(['LOCATOR_CHANNEL_MISMATCH']);
    expect(attribution.evidenceRefs.join()).toContain('coord');
  });

  it('场景6 什么证据都没有 → unknown + signals=[] + note 说明缺哪几项', () => {
    const attribution = attributeFailure(evidenceFromSources(NO_SOURCES, ['TIMEOUT_WAIT']));
    expect(attribution.dimension).toBe('unknown');
    expect(attribution.signals).toEqual([]);
    expect(attribution.note).toContain('证据不足');
    expect(attribution.note).toContain('缺少');
  });

  it('对照集汇总：手工 6 场景（4 可判 + 2 按纪律 unknown）逐个重算 → 结论与预期一致（**不是**真实 run 回放）', () => {
    // 真实 run 的 6 份报告/证据本轮拿不到（需要真浏览器与真被测系统，本机不可用），
    // 因此这里只是把这 6 个**手工构造**的场景用同一份输入重算，聚合成一条汇总断言：
    // 断言的是「规则对这批证据形状的判定稳定」，**不等于**方案要求的 6 个真实 run 回放
    // （交付文档 §6.1 记为未达成）；并对每条结果同时断言「结论」与「是否可判」。
    const scenarios: Array<{ name: string; sources: AttributionEvidenceSources; categories: ('TIMEOUT_WAIT' | 'ASSERTION_MISMATCH')[]; expected: string; decidable: boolean }> = [
      {
        name: 'role 0/3 + 0 请求',
        sources: { matrix: [{ channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 }], network: { relatedRequests: 0 } },
        categories: ['TIMEOUT_WAIT'],
        expected: 'NO_SIDE_EFFECT_INPUT',
        decidable: true,
      },
      {
        name: 'dispatch 1/3',
        sources: {
          matrix: [{ channel: 'dispatch', input: 'fill', pass: 1, fail: 2, netRequests: 3 }],
          network: { relatedRequests: 3 },
          repeatedOutcomes: ['failed', 'passed', 'failed'],
        },
        categories: ['TIMEOUT_WAIT'],
        expected: 'TIMING_NOT_READY',
        decidable: true,
      },
      {
        name: 'coord 3/3 无对照',
        sources: { matrix: [{ channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 }] },
        categories: ['TIMEOUT_WAIT'],
        expected: 'unknown',
        decidable: false,
      },
      {
        name: '状态未变',
        sources: { state: { dispatched: true, changed: false } },
        categories: ['ASSERTION_MISMATCH'],
        expected: 'EVENT_NOT_APPLIED',
        decidable: true,
      },
      {
        name: 'role 全败 + coord 全过',
        sources: {
          matrix: [
            { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
            { channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 },
          ],
        },
        categories: ['TIMEOUT_WAIT'],
        expected: 'LOCATOR_CHANNEL_MISMATCH',
        decidable: true,
      },
      { name: '全无证据', sources: {}, categories: ['TIMEOUT_WAIT'], expected: 'unknown', decidable: false },
    ];

    const results = scenarios.map((scenario) => {
      const attribution = attributeFailure(evidenceFromSources(scenario.sources, scenario.categories));
      const matched = scenario.expected === 'unknown' ? attribution.dimension === 'unknown' : attribution.signals.includes(scenario.expected as never);
      return { ...scenario, dimension: attribution.dimension, matched };
    });

    const matched = results.filter((result) => result.matched);
    const decidable = results.filter((result) => result.decidable);
    // 汇总断言：6 条结论与预期一致；其中 4 条能给出确定信号，2 条按纪律必须 unknown
    // （coord 3/3 无对照 + 全无证据）。诚实口径：早先汇报写「5 个可判 + 1 个负例」是把
    // 「coord 3/3 无对照」错算成可判了，实际是 4 可判 + 2 负例；
    // 这**只是手工对照集**，不构成方案 §10「6 个真实 run 回放 ≥5 正确归因」的验收证据（该项未达成）。
    expect(results).toHaveLength(6);
    expect(matched).toHaveLength(6);
    expect(decidable).toHaveLength(4);
    expect(matched.map((result) => result.name)).toEqual(scenarios.map((scenario) => scenario.name));
  });
});

describe('四条规则的「证据齐备命中 / 证据缺失 unknown」成对校验', () => {
  const pairs = [
    {
      rule: 'NO_SIDE_EFFECT_INPUT',
      hit: { network: { relatedRequests: 0 } },
      categories: ['TIMEOUT_WAIT'] as const,
      dimension: 'channel',
    },
    {
      rule: 'EVENT_NOT_APPLIED',
      hit: { state: { dispatched: true, changed: false } },
      categories: ['ASSERTION_MISMATCH'] as const,
      dimension: 'channel',
    },
    {
      rule: 'LOCATOR_CHANNEL_MISMATCH',
      hit: {
        matrix: [
          { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
          { channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 },
        ],
      },
      categories: ['TIMEOUT_WAIT'] as const,
      dimension: 'channel',
    },
    {
      rule: 'TIMING_NOT_READY',
      hit: { repeatedOutcomes: ['failed', 'passed', 'failed'] as const },
      categories: ['TIMEOUT_WAIT'] as const,
      dimension: 'timing',
    },
  ];

  for (const pair of pairs) {
    it(`${pair.rule}：证据齐备 → 命中且维度正确`, () => {
      const attribution = attributeFailure(evidenceFromSources(pair.hit, [...pair.categories]));
      expect(attribution.signals).toContain(pair.rule);
      expect(attribution.dimension).toBe(pair.dimension);
    });

    it(`${pair.rule}：证据缺失 → unknown 且不臆造信号`, () => {
      const attribution = attributeFailure(evidenceFromSources({}, [...pair.categories]));
      expect(attribution.signals).not.toContain(pair.rule);
      expect(attribution.dimension).toBe('unknown');
      expect(attribution.signals).toEqual([]);
    });
  }
});

describe('attributeRunItem 真正消费来源（端到端接线）', () => {
  it('传 matrix 来源 → 失败项得到通道归因；不传 → 仍然 unknown', () => {
    const item = itemOf([attemptOf(0, 'failed', TIMEOUT)]);

    const withMatrix = attributeRunItem(item, {
      matrix: [
        { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
        { channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 },
      ],
    });
    expect(withMatrix?.dimension).toBe('channel');
    expect(withMatrix?.signals).toContain('LOCATOR_CHANNEL_MISMATCH');

    const without = attributeRunItem(item);
    expect(without?.dimension).toBe('unknown');
    expect(without?.signals).toEqual([]);
  });

  it('来源里的 networkWait 单元格不进归因矩阵口径（只做定位通道对照）', () => {
    const evidence = evidenceFromSources(
      {
        matrix: [
          { channel: 'networkWait', input: 'fill', pass: 3, fail: 0, netRequests: 3 },
          { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
        ],
      },
      ['TIMEOUT_WAIT'],
    );
    expect(evidence.contrastCells?.map((cell) => cell.channel)).toEqual(['role']);
  });

  it('纯函数不变：同一来源两次调用结果完全一致', () => {
    const sources: AttributionEvidenceSources = {
      matrix: [{ channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 }],
      network: { relatedRequests: 0 },
    };
    const first = attributeFailure(evidenceFromSources(sources, ['TIMEOUT_WAIT']));
    const second = attributeFailure(evidenceFromSources(sources, ['TIMEOUT_WAIT']));
    expect(first).toEqual(second);
  });
});
