/**
 * resolve-check 的 stepOrigin 读取（plan §4.1 诊断定位；t17 修的 P0 遗留缺陷）。
 *
 * 缺陷回顾：旧实现把 stepOrigin 的值当裸 number 读，而契约形状是 { [stepId]: { nlLine } }，
 * 于是诊断的 stepOrigin **恒为 null** —— 「来自第几行 NL」这条定位信息被静默丢掉。
 *
 * 本文件直接对 runResolveCheck 做单测（诊断就在这一层产出），覆盖：
 * ① 契约形状 {nlLine} → 取到真实行号；② 历史裸 number → 仍可用；③ 缺省/非法值 → null（不猜）。
 */

import { describe, expect, it } from 'vitest';
import { describeTarget, type Step, type StepOrigin, type Target } from '@pw-auto/contracts';
import { runResolveCheck, type ResolveProbe } from '../services/resolve-check.ts';

const AMBIGUOUS_TARGET: Target = { by: 'text', text: '保存成功' };
const AMBIGUOUS_KEY = describeTarget(AMBIGUOUS_TARGET);

/** 命中数按描述文本配置：未配置的定位器一律视为唯一（count=1，不产诊断） */
function fakeProbe(counts: Record<string, number> = { [AMBIGUOUS_KEY]: 5 }): ResolveProbe {
  return {
    kind: 'fake',
    isAvailable: () => true,
    open: async () => true,
    count: async (target: Target) => ({ count: counts[describeTarget(target)] ?? 1 }),
    close: async () => {},
  };
}

const STEPS = [
  { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' },
  { id: 'st_2', action: 'expectVisible', target: AMBIGUOUS_TARGET },
] as unknown as Step[];

async function diagnose(stepOrigin: StepOrigin | null | undefined) {
  const outcome = await runResolveCheck(STEPS, fakeProbe(), { stepOrigin });
  expect(outcome.diagnostics).toHaveLength(1);
  return outcome.diagnostics[0]!;
}

describe('resolve-check：stepOrigin 读取（t17）', () => {
  it('契约形状 { nlLine }：诊断 stepOrigin 取到真实行号（非 null）', async () => {
    const diagnostic = await diagnose({ st_2: { nlLine: 12 } });
    expect(diagnostic.kind).toBe('AMBIGUOUS_TARGET');
    expect(diagnostic.stepOrigin).not.toBeNull();
    expect(diagnostic.stepOrigin).toBe(12);
  });

  it('历史裸 number：仍可用（P0 存量数据不回填也能给出行号）', async () => {
    // 旧数据形状不符合契约类型，这里显式窄化：验证的是「运行期兼容」而不是类型放宽
    const legacy = { st_2: 7 } as unknown as StepOrigin;
    const diagnostic = await diagnose(legacy);
    expect(diagnostic.stepOrigin).toBe(7);
  });

  it('缺省 / 无该步 / 非法值 → null（不猜行号）', async () => {
    expect((await diagnose(undefined)).stepOrigin).toBeNull();
    expect((await diagnose(null)).stepOrigin).toBeNull();
    // 该步没有映射
    expect((await diagnose({ st_1: { nlLine: 3 } })).stepOrigin).toBeNull();
    // 空对象 / nlLine 非数字 / 0 / 负数
    expect((await diagnose({ st_2: {} as never })).stepOrigin).toBeNull();
    expect((await diagnose({ st_2: { nlLine: '12' } as never })).stepOrigin).toBeNull();
    expect((await diagnose({ st_2: { nlLine: 0 } })).stepOrigin).toBeNull();
    expect((await diagnose({ st_2: { nlLine: -3 } })).stepOrigin).toBeNull();
    expect((await diagnose({ st_2: 0 } as unknown as StepOrigin)).stepOrigin).toBeNull();
  });

  it('多步各取各的行号（不同步不串号）', async () => {
    const steps = [
      { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' },
      { id: 'st_2', action: 'expectVisible', target: AMBIGUOUS_TARGET },
      { id: 'st_3', action: 'expectVisible', target: { by: 'text', text: '列表' } },
    ] as unknown as Step[];
    const counts = { [AMBIGUOUS_KEY]: 5, [describeTarget({ by: 'text', text: '列表' })]: 3 };
    const outcome = await runResolveCheck(steps, fakeProbe(counts), {
      stepOrigin: { st_2: { nlLine: 12 }, st_3: { nlLine: 15 } },
    });
    expect(outcome.diagnostics.map((item) => item.stepOrigin)).toEqual([12, 15]);
  });
});
