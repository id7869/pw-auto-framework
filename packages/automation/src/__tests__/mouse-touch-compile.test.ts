/**
 * N4 坐标与触屏动作编译单测（plan §5 N4 / §8 / 附录 B 第 1–4 条）。
 *
 * 覆盖三件事：
 * 1. 五个动作发射**官方调用文本**（mouseClick 的 button/clickCount/delay；mouseDown/up 的 move+down/up；
 *    tap → page.touchscreen.tap；locatorTap → locator.tap）；
 * 2. 参数非法 → INVALID_STEP 且不产出 spec（缺坐标、越界、非数值、缺 target 都不静默降级）；
 * 3. tap / locatorTap 固定产出 TOUCH_REQUIRES_HASTOUCH 告警（hasTouch 前置条件说清楚），
 *    坐标鼠标动作不误报。
 *
 * 注：v1 的 18 个动作逐字节回归由 __tests__/compiler-golden.test.ts 的黄金快照锁定，本文件只覆盖 N4 增量。
 */

import { describe, expect, it } from 'vitest';

import { compileCaseSnapshot } from '../index.ts';
import type { CaseSnapshot } from '../types.ts';

function snapshotWith(step: unknown): CaseSnapshot {
  return {
    caseId: 'case_n4',
    name: 'n4 坐标与触屏',
    mode: 'steps',
    code: null,
    tags: [],
    steps: [step],
  };
}

async function compileOne(step: unknown) {
  const result = await compileCaseSnapshot(snapshotWith(step));
  return { result, source: result.specSource ?? '' };
}

const TEST_ID = { by: 'testId', testId: 'canvas' } as const;

describe('compiler/N4 坐标与触屏：官方发射文本', () => {
  it('mouseClick 无选项 → page.mouse.click(x, y)，步骤标题取契约中文短名', async () => {
    const { result, source } = await compileOne({ id: 's1', action: 'mouseClick', x: 120, y: 240 });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(source).toContain('await page.mouse.click(120, 240);');
    expect(source).toContain('步骤 1/1：坐标点击');
  });

  it('mouseClick 三个官方选项逐字落位（button / clickCount / delay，字段名是 delayMs）', async () => {
    const { result, source } = await compileOne({
      id: 's1',
      action: 'mouseClick',
      x: 5,
      y: 6,
      button: 'right',
      clickCount: 2,
      delayMs: 50,
    });
    expect(result.errors).toEqual([]);
    expect(source).toContain('await page.mouse.click(5, 6, { button: "right", clickCount: 2, delay: 50 });');
  });

  it('mouseDown / mouseUp 先 move 到坐标再按下/抬起（官方 down/up 不收坐标）', async () => {
    const down = await compileOne({ id: 's1', action: 'mouseDown', x: 10, y: 20, button: 'left' });
    expect(down.result.errors).toEqual([]);
    expect(down.source).toContain('await page.mouse.move(10, 20);');
    expect(down.source).toContain('await page.mouse.down({ button: "left" });');
    expect(down.source.indexOf('page.mouse.move(10, 20)')).toBeLessThan(
      down.source.indexOf('page.mouse.down({ button: "left" })'),
    );

    // 不给 button 时官方默认 left：发射不带 options（而不是发一个空对象）
    const up = await compileOne({ id: 's1', action: 'mouseUp', x: 10, y: 20 });
    expect(up.result.errors).toEqual([]);
    expect(up.source).toContain('await page.mouse.move(10, 20);');
    expect(up.source).toContain('await page.mouse.up();');
    expect(up.source).not.toContain('page.mouse.up({');
  });

  it('tap → page.touchscreen.tap(x, y)；locatorTap → locator.tap(options?)', async () => {
    const tap = await compileOne({ id: 's1', action: 'tap', x: 30, y: 40 });
    expect(tap.result.errors).toEqual([]);
    expect(tap.source).toContain('await page.touchscreen.tap(30, 40);');

    const locatorTap = await compileOne({ id: 's1', action: 'locatorTap', target: TEST_ID, timeoutMs: 2500 });
    expect(locatorTap.result.errors).toEqual([]);
    expect(locatorTap.source).toContain('await page.getByTestId("canvas").tap({ timeout: 2500 });');
  });
});

describe('compiler/N4 坐标与触屏：hasTouch 依赖告警', () => {
  it('tap 与 locatorTap 都产出 TOUCH_REQUIRES_HASTOUCH，文案点名 hasTouch', async () => {
    const cases: Array<Record<string, unknown>> = [
      { id: 's1', action: 'tap', x: 1, y: 2 },
      { id: 's1', action: 'locatorTap', target: TEST_ID },
    ];
    for (const step of cases) {
      const { result } = await compileOne(step);
      const warnings = result.warnings.filter((warning) => warning.code === 'TOUCH_REQUIRES_HASTOUCH');
      expect(warnings, String(step.action)).toHaveLength(1);
      expect(warnings[0]?.message).toContain('hasTouch');
      expect(warnings[0]?.stepId).toBe('s1');
      // 告警不阻断编译：官方调用照样发射
      expect(result.ok).toBe(true);
    }
  });

  it('坐标鼠标动作不误报 hasTouch（只有触屏族需要）', async () => {
    for (const step of [
      { id: 's1', action: 'mouseClick', x: 1, y: 2 },
      { id: 's1', action: 'mouseDown', x: 1, y: 2 },
      { id: 's1', action: 'mouseUp', x: 1, y: 2 },
    ]) {
      const { result } = await compileOne(step);
      expect(result.warnings.map((warning) => warning.code), String(step.action)).not.toContain('TOUCH_REQUIRES_HASTOUCH');
    }
  });
});

describe('compiler/N4 坐标与触屏：非法参数不静默', () => {
  it('缺坐标 / 负坐标 / 越界 → INVALID_STEP，且不产出 spec', async () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['缺 y', { action: 'mouseClick', x: 1 }, 'y'],
      ['缺 x', { action: 'mouseClick', y: 2 }, 'x'],
      ['负坐标', { action: 'mouseClick', x: -5, y: 1 }, 'x'],
      ['越界', { action: 'mouseClick', x: 1, y: 20000 }, 'y'],
      ['tap 缺坐标', { action: 'tap' }, 'x'],
      ['mouseDown 缺坐标', { action: 'mouseDown' }, 'x'],
    ];
    for (const [label, step, field] of cases) {
      const { result, source } = await compileOne({ id: 's1', ...step });
      expect(result.ok, label).toBe(false);
      expect(result.errors.length, label).toBeGreaterThan(0);
      expect(result.errors[0]?.code, label).toBe('INVALID_STEP');
      // 编译期问题路径带 steps[i] 前缀（与 apps/api 的 422 明细同口径）
      expect(result.errors[0]?.path, label).toBe('steps[0].' + field);
      expect(source, label).toBe('');
    }
  });

  it('x 非数值 → INVALID_STEP（发射器不猜类型，不静默转成字符串）', async () => {
    const { result } = await compileOne({ id: 's1', action: 'mouseClick', x: '10', y: 20 });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('INVALID_STEP');
    expect(result.errors[0]?.message).toContain('必须是整数');
  });

  it('locatorTap 缺 target → INVALID_STEP（不降级成 page.tap 之类）', async () => {
    const { result, source } = await compileOne({ id: 's1', action: 'locatorTap' });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.path).toBe('steps[0].target');
    expect(source).toBe('');
  });
});
