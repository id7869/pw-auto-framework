/**
 * P0-2 归因白盒测试（plan §5 N1）：五条规则各一个正例 + 一组「证据不足」反例 + 纯度守卫。
 *
 * 反例比正例重要：归因的价值全在「没有证据时敢说不知道」。
 * 所以每条规则都补了「采不到 → 必须 unknown 且 signals 为空」的用例。
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RunItem, RunItemAttempt } from '@pw-auto/contracts';
import { ATTRIBUTION_INSUFFICIENT_EVIDENCE } from '@pw-auto/contracts';
import {
  ATTRIBUTION_RULES,
  ATTRIBUTION_TIMING_MIN_SAMPLES,
  aggregateRunAttribution,
  attributeFailure,
  attributeRunItem,
  sideEffectSourcesFromMatrix,
  withRunItemAttribution,
  type AttributionEvidence,
} from '../diagnosis.ts';

/** 一条「什么都没采到」的基线证据：所有可空字段都是 null（= 未采集，不是 0/false） */
function blankEvidence(overrides: Partial<AttributionEvidence> = {}): AttributionEvidence {
  return {
    categories: [],
    relatedNetworkRequests: null,
    interactionDispatched: null,
    targetStateChanged: null,
    contrastCells: [],
    repeatedOutcomes: [],
    directProbe: null,
    ...overrides,
  };
}

function attemptOf(index: number, status: RunItemAttempt['status'], message: string | null): RunItemAttempt {
  return {
    attempt: index,
    status,
    durationMs: 10,
    startTime: '2026-01-01T00:00:00.000Z',
    error: message === null ? null : { message },
    errorHash: `hash-${index}`,
    steps: [],
    attachments: [],
    stdout: '',
    stderr: '',
    truncated: false,
  };
}

function itemOf(itemKey: string, attempts: RunItemAttempt[]): RunItem {
  return {
    itemKey,
    caseId: itemKey,
    rowIndex: null,
    title: itemKey,
    projectName: null,
    outcome: 'unexpected',
    durationMs: attempts.reduce((sum, attempt) => sum + attempt.durationMs, 0),
    attempts,
  };
}

const TIMEOUT_MESSAGE = 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")';

describe('五条归因规则的正例（plan §5 N1）', () => {
  it('规则1：断言/超时失败 + 失败前 0 条相关请求 → NO_SIDE_EFFECT_INPUT（通道）', () => {
    const result = attributeFailure(
      blankEvidence({ categories: ['TIMEOUT_WAIT'], relatedNetworkRequests: 0 }),
    );
    expect(result.dimension).toBe('channel');
    expect(result.signals).toEqual(['NO_SIDE_EFFECT_INPUT']);
    expect(result.evidenceRefs[0]).toContain('0 条');
    expect(result.note).toBeUndefined();
  });

  it('规则2：click/dispatch 返回成功但目标状态未变 → EVENT_NOT_APPLIED（通道）', () => {
    const result = attributeFailure(blankEvidence({ interactionDispatched: true, targetStateChanged: false }));
    expect(result.dimension).toBe('channel');
    expect(result.signals).toEqual(['EVENT_NOT_APPLIED']);
  });

  it('规则3：矩阵里 role 全败而坐标全过 → LOCATOR_CHANNEL_MISMATCH（通道）', () => {
    const result = attributeFailure(
      blankEvidence({
        contrastCells: [
          { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
          { channel: 'dispatch', input: 'fill', pass: 1, fail: 2, netRequests: 3 },
          { channel: 'coord', input: '逐字', pass: 3, fail: 0, netRequests: 3 },
        ],
      }),
    );
    expect(result.dimension).toBe('channel');
    expect(result.signals).toEqual(['LOCATOR_CHANNEL_MISMATCH']);
    expect(result.evidenceRefs.join()).toContain('coord');
  });

  it('规则4：同一断言 3 次结果不一致 → TIMING_NOT_READY（时序）', () => {
    const result = attributeFailure(blankEvidence({ repeatedOutcomes: ['failed', 'passed', 'failed'] }));
    expect(result.dimension).toBe('timing');
    expect(result.signals).toEqual(['TIMING_NOT_READY']);
    expect(ATTRIBUTION_TIMING_MIN_SAMPLES).toBe(3);
  });

  it('规则5a：直连 200 + 浏览器失败 + 经代理 → PROXY_INTERCEPTED（环境）', () => {
    const result = attributeFailure(
      blankEvidence({ directProbe: { httpStatus: 200, browserOk: false, proxyConfigured: true, binaryMismatch: null } }),
    );
    expect(result.dimension).toBe('environment');
    expect(result.signals).toEqual(['PROXY_INTERCEPTED']);
  });

  it('规则5b：直连 200 + 浏览器失败 + 未走代理但二进制不一致 → CHANNEL_BINARY_MISMATCH（环境）', () => {
    const result = attributeFailure(
      blankEvidence({ directProbe: { httpStatus: 200, browserOk: false, proxyConfigured: false, binaryMismatch: true } }),
    );
    expect(result.dimension).toBe('environment');
    expect(result.signals).toEqual(['CHANNEL_BINARY_MISMATCH']);
  });
});

describe('证据不足必须是 unknown，且不得臆造信号（铁律）', () => {
  it('什么都没采到 → unknown + signals=[] + note 以「证据不足」开头', () => {
    const result = attributeFailure(blankEvidence({ categories: ['TIMEOUT_WAIT'] }));
    expect(result.dimension).toBe('unknown');
    expect(result.signals).toEqual([]);
    expect(result.evidenceRefs).toEqual([]);
    expect(result.note?.startsWith(ATTRIBUTION_INSUFFICIENT_EVIDENCE)).toBe(true);
    // note 要说清「缺什么」，否则用户不知道该补哪项采集
    expect(result.note).toContain('缺少');
  });

  it('网络请求数非 0（副作用已发生）→ 不得判 NO_SIDE_EFFECT_INPUT', () => {
    const result = attributeFailure(blankEvidence({ categories: ['TIMEOUT_WAIT'], relatedNetworkRequests: 3 }));
    expect(result.dimension).toBe('unknown');
    expect(result.signals).toEqual([]);
  });

  it('交互成功但状态未知 → 不得判 EVENT_NOT_APPLIED', () => {
    const result = attributeFailure(blankEvidence({ interactionDispatched: true, targetStateChanged: null }));
    expect(result.dimension).toBe('unknown');
    expect(result.signals).toEqual([]);
  });

  it('矩阵只有 role 失败、没有坐标对照 → 不得判 LOCATOR_CHANNEL_MISMATCH', () => {
    const result = attributeFailure(
      blankEvidence({ contrastCells: [{ channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 }] }),
    );
    expect(result.dimension).toBe('unknown');
    expect(result.signals).toEqual([]);
  });

  it('重复不足 3 次 → 不判时序（阈值就是计划里的 3 次）', () => {
    const result = attributeFailure(blankEvidence({ repeatedOutcomes: ['failed', 'passed'] }));
    expect(result.dimension).toBe('unknown');
    expect(result.signals).toEqual([]);
  });

  it('直连 200 + 浏览器失败，但代理与二进制都没采到 → unknown（两个都不猜）', () => {
    const result = attributeFailure(
      blankEvidence({ directProbe: { httpStatus: 200, browserOk: false, proxyConfigured: null, binaryMismatch: null } }),
    );
    expect(result.dimension).toBe('unknown');
    expect(result.signals).toEqual([]);
    expect(result.note?.startsWith(ATTRIBUTION_INSUFFICIENT_EVIDENCE)).toBe(true);
  });

  it('直连本身就失败（如 502）→ 不归到环境通道，保持 unknown', () => {
    const result = attributeFailure(
      blankEvidence({ directProbe: { httpStatus: 502, browserOk: false, proxyConfigured: true, binaryMismatch: true } }),
    );
    expect(result.dimension).toBe('unknown');
    expect(result.signals).toEqual([]);
  });
});

describe('多规则命中时的收敛口径', () => {
  it('主维度按规则优先级取（通道 > 时序），信号是全部命中信号', () => {
    const result = attributeFailure(
      blankEvidence({
        categories: ['ASSERTION_MISMATCH'],
        relatedNetworkRequests: 0,
        repeatedOutcomes: ['failed', 'passed', 'failed'],
      }),
    );
    expect(result.dimension).toBe('channel');
    expect([...result.signals].sort()).toEqual(['NO_SIDE_EFFECT_INPUT', 'TIMING_NOT_READY']);
  });

  it('信号顺序稳定（按 ATTRIBUTION_SIGNALS），不随规则命中顺序变化', () => {
    const a = attributeFailure(
      blankEvidence({ repeatedOutcomes: ['failed', 'passed', 'failed'], interactionDispatched: true, targetStateChanged: false }),
    );
    expect(a.signals).toEqual(['EVENT_NOT_APPLIED', 'TIMING_NOT_READY']);
  });

  it('每条规则在输入不变时结果完全一致（纯函数）', () => {
    const evidence = blankEvidence({ categories: ['TIMEOUT_WAIT'], relatedNetworkRequests: 0 });
    expect(attributeFailure(evidence)).toEqual(attributeFailure(evidence));
  });
});

describe('归因函数是纯函数（无 IO / 无 LLM / 无网络）', () => {
  it('输入被冻结也不报错（不写输入，不缓存副作用）', () => {
    const evidence = Object.freeze(
      blankEvidence({ categories: Object.freeze(['TIMEOUT_WAIT']) as unknown as AttributionEvidence['categories'], relatedNetworkRequests: 0 }),
    );
    expect(() => attributeFailure(evidence)).not.toThrow();
  });

  it('返回同步结果而不是 Promise（调用方不需要 await 就能入库）', () => {
    const result = attributeFailure(blankEvidence({ categories: ['TIMEOUT_WAIT'], relatedNetworkRequests: 0 }));
    expect(typeof (result as unknown as { then?: unknown }).then).toBe('undefined');
  });

  it('源码只依赖 contracts，不引入任何 node 内建 / 网络 / LLM 依赖', () => {
    const source = readFileSync(new URL('../diagnosis.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) {
      expect(specifier).toBe('@pw-auto/contracts');
    }
    expect(source).not.toContain('fetch(');
    expect(source).not.toContain('process.env');
  });

  it('ATTRIBUTION_RULES 五条规则名字固定、维度都在词表内', () => {
    expect(ATTRIBUTION_RULES).toHaveLength(5);
    expect(ATTRIBUTION_RULES.map((rule) => rule.dimension)).toEqual([
      'channel',
      'channel',
      'channel',
      'timing',
      'environment',
    ]);
  });
});

describe('逐项归因 attributeRunItem', () => {
  it('通过项不落归因字段', () => {
    expect(attributeRunItem(itemOf('case_1', [attemptOf(0, 'passed', null)]))).toBeUndefined();
  });

  it('单次超时失败 → 现有证据不足，判 unknown 并标注证据不足', () => {
    const result = attributeRunItem(itemOf('case_1', [attemptOf(0, 'timedOut', TIMEOUT_MESSAGE)]));
    expect(result?.dimension).toBe('unknown');
    expect(result?.signals).toEqual([]);
    expect(result?.note?.startsWith(ATTRIBUTION_INSUFFICIENT_EVIDENCE)).toBe(true);
  });

  it('重试三次「失败/失败/通过」→ 现成的时序证据可判 TIMING_NOT_READY', () => {
    const result = attributeRunItem(
      itemOf('case_1', [
        attemptOf(0, 'failed', TIMEOUT_MESSAGE),
        attemptOf(1, 'failed', TIMEOUT_MESSAGE),
        attemptOf(2, 'passed', null),
      ]),
    );
    expect(result?.dimension).toBe('timing');
    expect(result?.signals).toEqual(['TIMING_NOT_READY']);
  });

  it('三次全失败不算「不一致」→ 保持 unknown', () => {
    const result = attributeRunItem(
      itemOf('case_1', [
        attemptOf(0, 'failed', TIMEOUT_MESSAGE),
        attemptOf(1, 'failed', TIMEOUT_MESSAGE),
        attemptOf(2, 'failed', TIMEOUT_MESSAGE),
      ]),
    );
    expect(result?.dimension).toBe('unknown');
    expect(result?.signals).toEqual([]);
  });

  it('批量补归因：通过项原样返回（不注入 attribution 键）', () => {
    const passed = itemOf('case_ok', [attemptOf(0, 'passed', null)]);
    const failed = itemOf('case_bad', [attemptOf(0, 'timedOut', TIMEOUT_MESSAGE)]);
    const [first, second] = withRunItemAttribution([passed, failed]);
    expect('attribution' in (first as object)).toBe(false);
    expect(second?.attribution?.dimension).toBe('unknown');
  });
});

describe('运行级归纳 aggregateRunAttribution', () => {
  const channel = {
    dimension: 'channel' as const,
    signals: ['NO_SIDE_EFFECT_INPUT' as const],
    evidenceRefs: ['失败前相关网络请求 0 条'],
  };
  const timing = { dimension: 'timing' as const, signals: ['TIMING_NOT_READY' as const], evidenceRefs: ['3 次不一致'] };

  it('没有任何失败项归因 → 不发射结论（undefined，而不是空壳）', () => {
    expect(aggregateRunAttribution([])).toBeUndefined();
    expect(aggregateRunAttribution([itemOf('case_ok', [attemptOf(0, 'passed', null)])])).toBeUndefined();
  });

  it('取多数维度，evidenceRefs 带 itemKey 前缀', () => {
    const aggregated = aggregateRunAttribution([
      { ...itemOf('case_a', []), attribution: channel },
      { ...itemOf('case_b', []), attribution: channel },
      { ...itemOf('case_c', []), attribution: timing },
    ]);
    expect(aggregated?.dimension).toBe('channel');
    expect(aggregated?.signals).toEqual(['NO_SIDE_EFFECT_INPUT']);
    expect(aggregated?.evidenceRefs[0]).toContain('case_a：');
  });

  it('并列时按词表顺序取靠前维度（确定性，不靠插入顺序）', () => {
    const aggregated = aggregateRunAttribution([
      { ...itemOf('case_a', []), attribution: timing },
      { ...itemOf('case_b', []), attribution: channel },
    ]);
    expect(aggregated?.dimension).toBe('channel');
  });

  it('全是 unknown 时运行级也必须是 unknown + 证据不足', () => {
    const unknown = {
      dimension: 'unknown' as const,
      signals: [],
      evidenceRefs: [],
      note: `${ATTRIBUTION_INSUFFICIENT_EVIDENCE}：未采集`,
    };
    const aggregated = aggregateRunAttribution([{ ...itemOf('case_a', []), attribution: unknown }]);
    expect(aggregated?.dimension).toBe('unknown');
    expect(aggregated?.signals).toEqual([]);
    expect(aggregated?.note?.startsWith(ATTRIBUTION_INSUFFICIENT_EVIDENCE)).toBe(true);
  });
});

// ============================================================================================
// H1（评审）：矩阵里的副作用观测 → 归因来源（network / state）
// ============================================================================================

describe('sideEffectSourcesFromMatrix：只回灌确实观测到的量', () => {
  const cell = (
    channel: 'role' | 'dispatch' | 'coord' | 'networkWait',
    pass: number,
    fail: number,
    netRequests: number,
  ) => ({ channel, input: 'fill' as const, pass, fail, netRequests });

  it('没有单元格 → 两样都不给（未采集，不是 0/false）', () => {
    expect(sideEffectSourcesFromMatrix([])).toEqual({});
    expect(sideEffectSourcesFromMatrix(null)).toEqual({});
    expect(sideEffectSourcesFromMatrix(undefined)).toEqual({});
  });

  it('「有请求但没通过」= 有网络副作用、DOM 没变 → changed=false（EVENT_NOT_APPLIED 的前提）', () => {
    expect(sideEffectSourcesFromMatrix([cell('dispatch', 0, 3, 6)])).toEqual({
      network: { relatedRequests: 6 },
      state: { dispatched: true, changed: false },
    });
  });

  it('任一格通过 → changed=true；多格按归因口径求和请求数', () => {
    expect(sideEffectSourcesFromMatrix([cell('role', 0, 3, 0), cell('coord', 3, 0, 3)])).toEqual({
      network: { relatedRequests: 3 },
      state: { dispatched: true, changed: true },
    });
  });

  it('一格也没通过且 0 请求 → 只给 network，state 保持缺省（不填 false 冒充）', () => {
    const sources = sideEffectSourcesFromMatrix([cell('role', 0, 3, 0)]);
    expect(sources.network).toEqual({ relatedRequests: 0 });
    expect(sources.state).toBeUndefined();
  });

  it('0 条请求是「观测到的 0」，与「未采集」用两种形状区分', () => {
    expect(sideEffectSourcesFromMatrix([cell('role', 0, 3, 0)]).network).toEqual({ relatedRequests: 0 });
    expect(sideEffectSourcesFromMatrix([]).network).toBeUndefined();
  });

  it('networkWait 不在归因矩阵口径里：只给它 → 视为未采集', () => {
    expect(sideEffectSourcesFromMatrix([cell('networkWait', 3, 0, 3)])).toEqual({});
  });
});
