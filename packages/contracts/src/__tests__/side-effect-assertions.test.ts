/**
 * P0-1 副作用断言契约单测（plan §5 N3 / §8）。
 *
 * 覆盖五件事：
 * 1. 两个动作追加在 STEP_ACTIONS 末位（v1 前缀与既有顺序不动）；
 * 2. ACTION_META：新分组「副作用」+ 真实官方签名（page.waitForRequest / expect.poll）+ 必填字段；
 * 3. step.ts 语义校验接受新动作，并拒绝非法参数（缺 pattern / 缺 withinMs / 越界 / 缺 target /
 *    外来字段 / 软断言）；
 * 4. 与既有「22 条断言一律支持 soft」门禁的关系：副作用断言是独立分组，不稀释该门禁；
 * 5. parity：两个动作都有显式承载（动作族登记），且邻域 lint 0 违规。
 */

import { describe, expect, it } from 'vitest';
import {
  ACTION_GROUPS,
  ACTION_META,
  ASSERTION_ACTIONS,
  OFFICIAL_PARITY,
  STEP_ACTIONS,
  STEP_ACTIONS_V1,
  STEP_FAMILY_OFFICIAL_CARRIERS,
  lintParityNeighborhoods,
  stepSchema,
  validateSteps,
  type Step,
} from '../index.ts';

const SIDE_EFFECT_ACTIONS = ['expectNetworkSideEffect', 'expectDomMutation'] as const;

function rawStep(id: string, partial: Record<string, unknown>): Step {
  return { id, ...partial } as unknown as Step;
}

describe('contracts/actions 副作用断言：动作与元数据', () => {
  it('两个动作追加在 STEP_ACTIONS 末位，v1 前缀与既有顺序未动', () => {
    expect(STEP_ACTIONS.slice(-2)).toEqual([...SIDE_EFFECT_ACTIONS]);
    expect(STEP_ACTIONS.slice(0, STEP_ACTIONS_V1.length)).toEqual([...STEP_ACTIONS_V1]);
    expect(STEP_ACTIONS.indexOf('locatorTap')).toBeLessThan(STEP_ACTIONS.indexOf('expectNetworkSideEffect'));
  });

  it('新分组「副作用」已登记，且两个动作都在该组', () => {
    expect(ACTION_GROUPS).toContain('副作用');
    for (const action of SIDE_EFFECT_ACTIONS) {
      expect(ACTION_META[action].group).toBe('副作用');
    }
  });

  it('官方签名逐字对账：page.waitForRequest / expect.poll + locator.ariaSnapshot', () => {
    expect(ACTION_META.expectNetworkSideEffect.official).toBe('page.waitForRequest(urlOrPredicate, options?)');
    expect(ACTION_META.expectDomMutation.official).toBe('expect.poll(async () => locator.ariaSnapshot(), { timeout })');
    // 页面级 vs 元素级
    expect(ACTION_META.expectNetworkSideEffect).toMatchObject({ target: 'none', targetKind: 'page' });
    expect(ACTION_META.expectDomMutation).toMatchObject({ target: 'required', targetKind: 'locator' });
  });

  it('必填字段：pattern + withinMs（网络）/ withinMs（DOM），范围 0..120000', () => {
    const net = new Map(ACTION_META.expectNetworkSideEffect.fields.map((rule) => [rule.name, rule]));
    expect(net.get('pattern')?.required).toBe(true);
    expect(net.get('withinMs')?.required).toBe(true);
    expect(net.get('withinMs')?.min).toBe(0);
    expect(net.get('withinMs')?.max).toBe(120000);
    const dom = new Map(ACTION_META.expectDomMutation.fields.map((rule) => [rule.name, rule]));
    expect(dom.get('withinMs')?.required).toBe(true);
    expect(dom.has('pattern')).toBe(false);
  });

  it('不并入「断言」组：ASSERTION_ACTIONS 仍 22 条（既有 soft 门禁不稀释）', () => {
    // 原因：这两条的失败路径是 expect(false, 中文原因).toBe(true) 的可读断言失败，
    // 且官方 expect.poll 与 expect.soft.poll 语义不同（软断言下轮询失败不该中断），
    // 故单列「副作用」组，保持「22 条断言一律支持 soft」这条门禁原样。
    expect(ASSERTION_ACTIONS).toHaveLength(22);
    for (const action of SIDE_EFFECT_ACTIONS) {
      expect(ASSERTION_ACTIONS).not.toContain(action);
      expect(ACTION_META[action].soft).toBeUndefined();
    }
  });
});

describe('contracts/step 副作用断言：接受新动作、拒绝非法参数', () => {
  it('合法基线零问题', () => {
    const issues = validateSteps([
      rawStep('st_1', { action: 'expectNetworkSideEffect', pattern: '**/api/search*', withinMs: 3000 }),
      rawStep('st_2', { action: 'expectDomMutation', target: { by: 'role', role: 'table' }, withinMs: 2000 }),
    ]);
    expect(issues).toEqual([]);
  });

  it('expectNetworkSideEffect 缺 pattern / 缺 withinMs → INVALID_STEP，精确定位', () => {
    const missingPattern = validateSteps([rawStep('st_1', { action: 'expectNetworkSideEffect', withinMs: 1000 })]);
    expect(missingPattern.map((issue) => issue.path)).toEqual(['steps[0].pattern']);
    expect(missingPattern[0]?.message).toContain('缺少 pattern');
    const missingWindow = validateSteps([rawStep('st_1', { action: 'expectNetworkSideEffect', pattern: '**/api/x' })]);
    expect(missingWindow.map((issue) => issue.path)).toEqual(['steps[0].withinMs']);
  });

  it('非法 withinMs：负数 / 超上限 → INVALID_STEP', () => {
    const negative = validateSteps([rawStep('st_1', { action: 'expectDomMutation', target: { by: 'testId', testId: 'x' }, withinMs: -1 })]);
    expect(negative.map((issue) => issue.path)).toEqual(['steps[0].withinMs']);
    expect(negative[0]?.message).toContain('不能小于 0');
    const tooLarge = validateSteps([
      rawStep('st_1', { action: 'expectNetworkSideEffect', pattern: '**/x', withinMs: 120001 }),
    ]);
    expect(tooLarge.map((issue) => issue.path)).toEqual(['steps[0].withinMs']);
    expect(tooLarge[0]?.message).toContain('不能大于 120000');
  });

  it('withinMs 非数值 / 非整数在形状层就被拒（stepSchema）', () => {
    for (const bad of ['3000', 3.5, null, true]) {
      expect(
        stepSchema.safeParse({ id: 'st_1', action: 'expectDomMutation', target: { by: 'testId', testId: 'x' }, withinMs: bad })
          .success,
        String(bad),
      ).toBe(false);
    }
    expect(
      stepSchema.safeParse({ id: 'st_1', action: 'expectDomMutation', target: { by: 'testId', testId: 'x' }, withinMs: 0 }).success,
    ).toBe(true);
  });

  it('expectDomMutation 缺 target → INVALID_STEP；网络动作不接受 target 之外的非法组合', () => {
    const noTarget = validateSteps([rawStep('st_1', { action: 'expectDomMutation', withinMs: 1000 })]);
    expect(noTarget.map((issue) => [issue.code, issue.path])).toEqual([['INVALID_STEP', 'steps[0].target']]);
    // 网络副作用断言是页面级：pipeline target 被拒
    const pipelineTarget = validateSteps([
      rawStep('st_1', {
        action: 'expectNetworkSideEffect',
        pattern: '**/x',
        withinMs: 1000,
        target: { by: 'pipeline', root: { by: 'testId', testId: 'x' }, ops: [{ op: 'nth', index: 0 }] },
      }),
    ]);
    expect(pipelineTarget.map((issue) => issue.path)).toEqual(['steps[0].target']);
  });

  it('CF3：副作用断言不接受 soft / 其它动作的已声明字段', () => {
    const soft = validateSteps([
      rawStep('st_1', { action: 'expectNetworkSideEffect', pattern: '**/x', withinMs: 1000, soft: true }),
    ]);
    expect(soft.map((issue) => issue.path)).toEqual(['steps[0].soft']);
    expect(soft[0]?.message).toContain('不接受');
    const foreign = validateSteps([
      rawStep('st_1', { action: 'expectDomMutation', target: { by: 'testId', testId: 'x' }, withinMs: 1000, value: 'v' }),
    ]);
    expect(foreign.map((issue) => issue.path)).toEqual(['steps[0].value']);
  });
});

describe('contracts/parity 副作用断言：承载与邻域 lint', () => {
  it('两条动作都有显式承载：动作族登记挂在真实 step 行上', () => {
    expect(STEP_FAMILY_OFFICIAL_CARRIERS['Page.waitForRequest']).toEqual(['waitForRequest', 'expectNetworkSideEffect']);
    expect(STEP_FAMILY_OFFICIAL_CARRIERS['Locator.ariaSnapshot']).toEqual(['ariaSnapshot', 'expectDomMutation']);
    // 承载行本身仍是 step，且首元素就是该成员的承载值
    const page = OFFICIAL_PARITY.Page as unknown as Record<string, { kind: string; value: string }>;
    const locator = OFFICIAL_PARITY.Locator as unknown as Record<string, { kind: string; value: string }>;
    expect(page.waitForRequest).toMatchObject({ kind: 'step', value: 'waitForRequest' });
    expect(locator.ariaSnapshot).toMatchObject({ kind: 'step', value: 'ariaSnapshot' });
  });

  it('邻域 lint 仍 0 违规（新动作没有引入静默降级）', () => {
    expect(lintParityNeighborhoods()).toEqual([]);
  });
});
