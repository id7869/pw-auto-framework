/**
 * N4 坐标与触屏动作契约单测（plan §5 N4 / §8 / 附录 B 第 1–4 条）。
 *
 * 覆盖四件事：
 * 1. 五个动作追加在 STEP_ACTIONS 末位，v1 18 前缀与既有顺序不动；
 * 2. ACTION_META：group / target / **真实官方签名**（page.mouse.click / down / up、page.touchscreen.tap、locator.tap）
 *    以及 mouseClick 的 button / clickCount / delayMs 三个官方选项；
 * 3. step.ts 语义校验接受新动作，并拒绝非法参数（缺 x/y、负数/越界坐标、非整数、外来字段、缺 target）；
 * 4. parity.ts：Mouse 族全部为 step，Touchscreen.tap 与 Locator.tap（含 deprecated 别名）从 code-only/mcp 迁出为 step。
 */

import { describe, expect, it } from 'vitest';
import {
  ACTION_GROUPS,
  ACTION_META,
  OFFICIAL_PARITY,
  STEP_ACTIONS,
  STEP_ACTIONS_V1,
  stepActionSchema,
  stepSchema,
  validateSteps,
  type ParityEntry,
  type Step,
} from '../index.ts';

const N4_ACTIONS = ['mouseClick', 'mouseDown', 'mouseUp', 'tap', 'locatorTap'] as const;

/** 绕过 schema 造一个「schema 挡不住、但语义校验必须挡住」的步骤（模拟外部脏数据） */
function rawStep(id: string, partial: Record<string, unknown>): Step {
  return { id, ...partial } as unknown as Step;
}

describe('contracts/actions N4：动作与元数据', () => {
  it('五个动作追加在 STEP_ACTIONS 末位，且既有顺序未动（v1 前缀仍是前 18 个）', () => {
    // 锚点断言：N4 块之后还会继续追加（如 P0-1 副作用断言），故按锚点定位而不是 slice(-N)
    const anchor = STEP_ACTIONS.indexOf('mouseClick');
    expect(anchor).toBeGreaterThan(0);
    expect(STEP_ACTIONS.slice(anchor, anchor + N4_ACTIONS.length)).toEqual([...N4_ACTIONS]);
    expect(STEP_ACTIONS.slice(0, STEP_ACTIONS_V1.length)).toEqual([...STEP_ACTIONS_V1]);
    // 追加点在上一个增量块（P1 时钟族）之后：clockResume 仍在 N4 之前
    expect(STEP_ACTIONS.indexOf('clockResume')).toBeLessThan(STEP_ACTIONS.indexOf('mouseClick'));
    expect(stepActionSchema.options).toEqual([...STEP_ACTIONS]);
  });

  it('ACTION_META 五条都有合法 group 与真实官方签名（逐字对账官方 API）', () => {
    const expected: Record<
      (typeof N4_ACTIONS)[number],
      { group: string; official: string; target: string; targetKind: string }
    > = {
      mouseClick: { group: '键盘鼠标', official: 'page.mouse.click(x, y, options?)', target: 'none', targetKind: 'page' },
      mouseDown: { group: '键盘鼠标', official: 'page.mouse.down(options?)', target: 'none', targetKind: 'page' },
      mouseUp: { group: '键盘鼠标', official: 'page.mouse.up(options?)', target: 'none', targetKind: 'page' },
      tap: { group: '键盘鼠标', official: 'page.touchscreen.tap(x, y)', target: 'none', targetKind: 'page' },
      locatorTap: { group: '交互', official: 'locator.tap(options?)', target: 'required', targetKind: 'locator' },
    };
    const problems: string[] = [];
    for (const action of N4_ACTIONS) {
      const meta = ACTION_META[action];
      const want = expected[action];
      if (meta.action !== action) problems.push(action + ' 的 action 字段与键不一致：' + meta.action);
      if (!(ACTION_GROUPS as readonly string[]).includes(meta.group)) problems.push(action + ' 的 group 非法：' + meta.group);
      if (meta.group !== want.group) problems.push(action + ' 的 group 应为 ' + want.group + '，实际 ' + meta.group);
      if (meta.official !== want.official) problems.push(action + ' 的 official 应为 ' + want.official + '，实际 ' + meta.official);
      if (meta.target !== want.target) problems.push(action + ' 的 target 应为 ' + want.target + '，实际 ' + meta.target);
      if (meta.targetKind !== want.targetKind) {
        problems.push(action + ' 的 targetKind 应为 ' + want.targetKind + '，实际 ' + meta.targetKind);
      }
      if (meta.label.trim() === '') problems.push(action + ' 缺少中文短名');
      if (meta.soft === true) problems.push(action + ' 不是断言动作，不应标记 soft');
    }
    expect(problems).toEqual([]);
  });

  it('mouseClick 带官方三个选项：button / clickCount / delayMs（官方 click 的 delay）', () => {
    expect(ACTION_META.mouseClick.fields.map((rule) => rule.name)).toEqual(['x', 'y', 'button', 'clickCount', 'delayMs']);
    const byName = new Map(ACTION_META.mouseClick.fields.map((rule) => [rule.name, rule]));
    expect(byName.get('x')?.required).toBe(true);
    expect(byName.get('y')?.required).toBe(true);
    expect(byName.get('button')?.enumValues).toEqual(['left', 'right', 'middle']);
    expect(byName.get('clickCount')?.min).toBe(1);
    expect(byName.get('delayMs')?.max).toBe(5000);
    // clickCount=2 就是官方的 dblclick 形态，注释里必须说清楚（避免与 dblclick 动作混淆）
    expect(byName.get('clickCount')?.note ?? '').toContain('dblclick');
  });

  it('tap / locatorTap 写明 hasTouch 依赖（触屏动作的运行时前提，官方要求）', () => {
    const tapX = ACTION_META.tap.fields.find((rule) => rule.name === 'x');
    const tapY = ACTION_META.tap.fields.find((rule) => rule.name === 'y');
    expect(tapX?.note ?? '').toContain('hasTouch');
    expect(tapY?.note ?? '').toContain('hasTouch');
    // locatorTap 没有专属字段，依赖说明写在 actions.ts 的元数据注释里，
    // 并由 automation 的 TOUCH_REQUIRES_HASTOUCH 编译告警兜住（见 __tests__/mouse-touch-compile.test.ts）
    expect(ACTION_META.locatorTap.fields).toEqual([]);
    expect(ACTION_META.locatorTap.target).toBe('required');
  });
});

describe('contracts/step N4：接受新动作、拒绝非法参数（元数据驱动）', () => {
  it('六个合法基线全部零问题（坐标点击 / 按下 / 抬起 / 坐标轻点 / 元素轻点）', () => {
    const issues = validateSteps([
      rawStep('st_1', { action: 'mouseClick', x: 120, y: 240 }),
      rawStep('st_2', { action: 'mouseClick', x: 0, y: 0, button: 'right', clickCount: 2, delayMs: 50 }),
      rawStep('st_3', { action: 'mouseDown', x: 10, y: 20, button: 'left' }),
      rawStep('st_4', { action: 'mouseUp', x: 10, y: 20 }),
      rawStep('st_5', { action: 'tap', x: 30, y: 40 }),
      rawStep('st_6', { action: 'locatorTap', target: { by: 'role', role: 'button', name: '提交' } }),
    ]);
    expect(issues).toEqual([]);
  });

  it('mouseClick 缺 x / 缺 y → INVALID_STEP，且精确定位到 steps[0].x / steps[0].y', () => {
    const missingX = validateSteps([rawStep('st_1', { action: 'mouseClick', y: 20 })]);
    expect(missingX.map((issue) => [issue.code, issue.path])).toEqual([['INVALID_STEP', 'steps[0].x']]);
    expect(missingX[0]?.message).toContain('缺少 x');
    const missingY = validateSteps([rawStep('st_1', { action: 'mouseClick', x: 10 })]);
    expect(missingY.map((issue) => issue.path)).toEqual(['steps[0].y']);
    // tap 同口径：缺坐标直接拒
    expect(validateSteps([rawStep('st_1', { action: 'tap' })]).map((issue) => issue.path)).toEqual([
      'steps[0].x',
      'steps[0].y',
    ]);
  });

  it('坐标越界 / 负数 → INVALID_STEP（官方坐标是视口内的非负数）', () => {
    const negative = validateSteps([rawStep('st_1', { action: 'mouseClick', x: -1, y: 20 })]);
    expect(negative.map((issue) => issue.path)).toEqual(['steps[0].x']);
    expect(negative[0]?.message).toContain('不能小于 0');
    const tooLarge = validateSteps([rawStep('st_1', { action: 'tap', x: 10001, y: 0 })]);
    expect(tooLarge.map((issue) => issue.path)).toEqual(['steps[0].x']);
    expect(tooLarge[0]?.message).toContain('不能大于 10000');
  });

  it('x/y 非数值 / 非整数在形状层就被拒（stepSchema 只收整数）', () => {
    for (const bad of ['10', 10.5, Number.NaN, null, true, {}]) {
      expect(stepSchema.safeParse({ id: 'st_1', action: 'mouseClick', x: bad, y: 20 }).success, String(bad)).toBe(false);
    }
    expect(stepSchema.safeParse({ id: 'st_1', action: 'mouseClick', x: 10, y: 20 }).success).toBe(true);
    expect(stepSchema.safeParse({ id: 'st_1', action: 'tap', x: 0, y: 0 }).success).toBe(true);
  });

  it('clickCount / delayMs / button 的边界在形状层与语义层都被拒', () => {
    for (const bad of [
      { clickCount: 0 },
      { clickCount: 4 },
      { delayMs: -1 },
      { delayMs: 5001 },
      { button: 'back' },
    ]) {
      expect(stepSchema.safeParse({ id: 'st_1', action: 'mouseClick', x: 1, y: 1, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
    // 绕过形状的脏数据同样被语义校验拦住
    const issues = validateSteps([rawStep('st_1', { action: 'mouseClick', x: 1, y: 1, clickCount: 0 })]);
    expect(issues.map((issue) => issue.path)).toEqual(['steps[0].clickCount']);
  });

  it('CF3：该动作不接受的已声明字段一律拒（mouseClick.key / mouseClick.value / tap.fullPage）', () => {
    const keyOnClick = validateSteps([rawStep('st_1', { action: 'mouseClick', x: 1, y: 2, key: 'Enter' })]);
    expect(keyOnClick.map((issue) => issue.path)).toEqual(['steps[0].key']);
    expect(keyOnClick[0]?.message).toContain('不接受');
    const valueOnClick = validateSteps([rawStep('st_1', { action: 'mouseClick', x: 1, y: 2, value: 'x' })]);
    expect(valueOnClick.map((issue) => issue.path)).toEqual(['steps[0].value']);
    const pageOnTap = validateSteps([rawStep('st_1', { action: 'tap', x: 1, y: 2, fullPage: true })]);
    expect(pageOnTap.map((issue) => issue.path)).toEqual(['steps[0].fullPage']);
  });

  it('locatorTap 缺 target → INVALID_STEP；tap 是页面级动作（pipeline target 被拒）', () => {
    const noTarget = validateSteps([rawStep('st_1', { action: 'locatorTap' })]);
    expect(noTarget.map((issue) => [issue.code, issue.path])).toEqual([['INVALID_STEP', 'steps[0].target']]);
    const pipelineTarget = validateSteps([
      rawStep('st_1', {
        action: 'tap',
        x: 1,
        y: 1,
        target: { by: 'pipeline', root: { by: 'testId', testId: 'x' }, ops: [{ op: 'nth', index: 0 }] },
      }),
    ]);
    expect(pipelineTarget.map((issue) => issue.path)).toEqual(['steps[0].target']);
    expect(pipelineTarget[0]?.message).toContain('pipeline');
  });
});

describe('contracts/parity N4：Mouse / Touchscreen / Locator.tap 改判为 step', () => {
  it('Mouse 族 6 个成员全部是 step（改判前 click→rightclick、down/up→mcp）', () => {
    const mouse = OFFICIAL_PARITY.Mouse;
    const nonStep = Object.entries(mouse)
      .filter(([, entry]) => entry.kind !== 'step')
      .map(([member, entry]) => member + ':' + entry.kind);
    expect(nonStep).toEqual([]);
    // N0 起映射同时带 equivalence：坐标动作是 exact（编译产物就是对应官方调用）
    expect(mouse.click).toEqual({ kind: 'step', value: 'mouseClick', equivalence: 'exact' });
    expect(mouse.dblclick).toEqual({ kind: 'step', value: 'mouseClick', equivalence: 'exact' });
    expect(mouse.down).toEqual({ kind: 'step', value: 'mouseDown', equivalence: 'exact' });
    expect(mouse.move).toEqual({ kind: 'step', value: 'mouseMove', equivalence: 'exact' });
    expect(mouse.up).toEqual({ kind: 'step', value: 'mouseUp', equivalence: 'exact' });
    expect(mouse.wheel).toEqual({ kind: 'step', value: 'mouseWheel', equivalence: 'exact' });
    // 「Mouse 族 5/5 为 step」的口径：坐标/按键五个动作（click/down/move/up/wheel）无一是 mcp 或 code-only
    const coordinateMembers = ['click', 'down', 'move', 'up', 'wheel'] as const;
    expect(coordinateMembers.filter((member) => mouse[member].kind !== 'step')).toEqual([]);
    // 反向：Mouse 族里不许再有 mcp 承载（MCP 工具不进编译产物）
    expect(Object.entries(mouse).filter(([, entry]) => entry.kind === 'mcp')).toEqual([]);
  });

  it('Touchscreen.tap（Page.touchscreen）与 Locator.tap 从 code-only 迁出为 step', () => {
    expect(OFFICIAL_PARITY.Page.touchscreen).toEqual({ kind: 'step', value: 'tap', equivalence: 'exact' });
    expect(OFFICIAL_PARITY.Locator.tap).toEqual({ kind: 'step', value: 'locatorTap', equivalence: 'exact' });
    // deprecated 旧别名同口径：Page.tap / Frame.tap 都是 locator.tap() 的旧入口
    expect(OFFICIAL_PARITY.Page.tap).toEqual({ kind: 'step', value: 'locatorTap', equivalence: 'exact' });
    expect(OFFICIAL_PARITY.Frame.tap).toEqual({ kind: 'step', value: 'locatorTap', equivalence: 'exact' });
  });

  it('五个新动作在官方表里都有真实的 step 承载行（不是靠动作族补丁）', () => {
    const carriers = new Set<string>();
    for (const table of Object.values(OFFICIAL_PARITY)) {
      for (const entry of Object.values(table as Record<string, ParityEntry>)) {
        if (entry.kind === 'step') carriers.add(entry.value);
      }
    }
    expect([...N4_ACTIONS].filter((action) => !carriers.has(action))).toEqual([]);
  });
});
