import { describe, expect, it } from 'vitest';

import { compileCaseSnapshot, type CaseSnapshot } from '../index.ts';

function snapshot(steps: unknown[], overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_clock',
    name: '时钟用例',
    mode: 'steps',
    steps,
    code: null,
    tags: [],
    ...overrides,
  };
}

const FIVE_CLOCK_STEPS = [
  { id: 'c1', action: 'clockInstall', isoTime: '2027-01-01T00:00:00Z', fixed: true },
  { id: 'c2', action: 'clockPauseAt', isoTime: '2027-01-01T00:00:00Z' },
  { id: 'c3', action: 'clockFastForward', ms: 86400000 },
  { id: 'c4', action: 'clockRunFor', ms: 1000 },
  { id: 'c5', action: 'clockResume' },
];

describe('P1 §4.10 clock 五动作编译回归（整条链仍可编译、顺序与官方 API 一致）', () => {
  it('五动作同链编译：顺序固定、只发官方 page.clock.*，无函数入参', async () => {
    const result = await compileCaseSnapshot(snapshot(FIVE_CLOCK_STEPS));
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    const source = result.specSource ?? '';
    const fragments = [
      'await page.clock.setFixedTime("2027-01-01T00:00:00Z");',
      'await page.clock.pauseAt("2027-01-01T00:00:00Z");',
      'await page.clock.fastForward(86400000);',
      'await page.clock.runFor(1000);',
      'await page.clock.resume();',
    ];
    let previous = -1;
    for (const fragment of fragments) {
      const index = source.indexOf(fragment);
      expect(index, '缺少片段：' + fragment).toBeGreaterThanOrEqual(0);
      expect(index, '顺序错乱：' + fragment).toBeGreaterThan(previous);
      previous = index;
    }
    // 绝不引入函数/回调形态（plan §4.10：参数只接受 ISO 时间或毫秒）
    expect(source).not.toMatch(/clock\.(install|fastForward|runFor|pauseAt|setFixedTime)\(\s*\(\)/);
  });

  it('clockInstall 不带 isoTime → 官方 install()；fixed=true 缺 isoTime → 编译期报错（不静默降级）', async () => {
    const plain = await compileCaseSnapshot(snapshot([{ id: 'c1', action: 'clockInstall' }]));
    expect(plain.ok).toBe(true);
    expect(plain.specSource).toContain('await page.clock.install();');

    const invalid = await compileCaseSnapshot(
      snapshot([{ id: 'c1', action: 'clockInstall', fixed: true }]),
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.errors.map((error) => error.code)).toContain('INVALID_STEP');
  });

  it('clockFastForward 传函数 → 编译期拒绝（schema 层已禁函数）', async () => {
    const result = await compileCaseSnapshot(
      snapshot([{ id: 'c1', action: 'clockFastForward', ms: (() => 1) as unknown as number }]),
    );
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});
