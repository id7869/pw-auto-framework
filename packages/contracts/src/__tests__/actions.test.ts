/**
 * 动作表单测：每个动作都必须有 group 与 official；表与 schema 不得漂移；22 条断言都支持 soft。
 */
import { describe, expect, it } from 'vitest';
import {
  ACTION_GROUPS,
  ACTION_META,
  ASSERTION_ACTIONS,
  GENERIC_FIELD_RULES,
  STEP_ACTIONS,
  STEP_ACTIONS_V1,
  STEP_FIELD_NAMES,
  getActionMeta,
  listActionsByGroup,
  stepActionSchema,
  stepSchema,
} from '../index.ts';

describe('contracts/actions 动作表完整性', () => {
  it('每个动作都有非空 group（且属于 ACTION_GROUPS）与非空 official', () => {
    const problems: string[] = [];
    for (const action of STEP_ACTIONS) {
      const meta = ACTION_META[action];
      if (!meta) {
        problems.push(action + ' 缺少 ActionMeta');
        continue;
      }
      if (!meta.group || !(ACTION_GROUPS as readonly string[]).includes(meta.group)) {
        problems.push(action + ' 的 group 非法：' + String(meta.group));
      }
      if (typeof meta.official !== 'string' || meta.official.trim().length === 0) {
        problems.push(action + ' 缺少 official 签名');
      }
      if (typeof meta.label !== 'string' || meta.label.trim().length === 0) {
        problems.push(action + ' 缺少 label');
      }
      if (meta.action !== action) problems.push(action + ' 的 action 字段与键不一致：' + meta.action);
    }
    expect(problems).toEqual([]);
  });

  it('official 必须指向真实存在的官方 API 面（防虚构）', () => {
    const officialPattern = /(locator\.|page\.|context\.|browser\.|request\.|expect\(|testInfo\.|test\.step\()/;
    const invalid = STEP_ACTIONS.filter((action) => !officialPattern.test(ACTION_META[action].official));
    expect(invalid).toEqual([]);
  });

  it('STEP_ACTIONS 以 v1 的 18 个动作为前缀（零回归），且只追加', () => {
    expect(STEP_ACTIONS_V1).toHaveLength(18);
    expect(STEP_ACTIONS.slice(0, STEP_ACTIONS_V1.length)).toEqual([...STEP_ACTIONS_V1]);
    expect(STEP_ACTIONS.length).toBeGreaterThan(STEP_ACTIONS_V1.length);
    expect(new Set(STEP_ACTIONS).size).toBe(STEP_ACTIONS.length);
  });

  it('新增动作只追加在尾部：v2 增量 → P1 时钟族 → N4 坐标触屏（v1 前缀与顺序不动）', () => {
    // 追加顺序锁定：v1 18 → v2 增量（末位 elementScreenshot）→ P1 page.clock 动作族
    //              → N4 坐标与触屏（plan §5 N4，末位 locatorTap）
    // 用锚点而不是 slice(-N)：其后还会继续追加，锚点断言不依赖「当前谁在最后」，
    // 但对「已发布块的内部顺序」仍然逐字锁定。
    const anchor = STEP_ACTIONS.indexOf('elementScreenshot');
    expect(anchor).toBeGreaterThan(0);
    expect(STEP_ACTIONS.slice(anchor, anchor + 6)).toEqual([
      'elementScreenshot',
      'clockInstall',
      'clockFastForward',
      'clockRunFor',
      'clockPauseAt',
      'clockResume',
    ]);
    // 锚点断言（不依赖「当前谁在最后」）：N4 坐标与触屏块 → P0-1 副作用断言块
    const n4Anchor = STEP_ACTIONS.indexOf('mouseClick');
    expect(n4Anchor).toBeGreaterThan(0);
    expect(STEP_ACTIONS.slice(n4Anchor, n4Anchor + 5)).toEqual(['mouseClick', 'mouseDown', 'mouseUp', 'tap', 'locatorTap']);
    const sideEffectAnchor = STEP_ACTIONS.indexOf('expectNetworkSideEffect');
    expect(sideEffectAnchor).toBe(n4Anchor + 5);
    expect(STEP_ACTIONS.slice(sideEffectAnchor)).toEqual(['expectNetworkSideEffect', 'expectDomMutation']);
    expect(STEP_ACTIONS_V1).toHaveLength(18);
    expect(STEP_ACTIONS.slice(0, 18)).toEqual([...STEP_ACTIONS_V1]);
    expect(ACTION_META.elementScreenshot).toMatchObject({ group: '取证', target: 'required', targetKind: 'locator' });
    expect(ACTION_META.elementScreenshot.official).toBe('locator.screenshot(options?)');
    // 整页截图收敛为 page.screenshot（locator 版由 elementScreenshot 承担）
    expect(ACTION_META.screenshot.official).toBe('page.screenshot(options?)');
  });

  it('stepActionSchema 与 STEP_ACTIONS 完全一致', () => {
    expect(stepActionSchema.options).toEqual([...STEP_ACTIONS]);
  });

  it('断言恰好 22 条，且每条都支持 soft', () => {
    expect(ASSERTION_ACTIONS).toHaveLength(22);
    for (const action of ['expectVisible', 'expectText', 'expectValue', 'expectURL', 'expectTitle', 'expectScreenshot', 'expectResponse']) {
      expect(ASSERTION_ACTIONS).toContain(action);
    }
    for (const action of ASSERTION_ACTIONS) {
      expect(ACTION_META[action].soft).toBe(true);
      expect(ACTION_META[action].fields.some((rule) => rule.name === 'soft')).toBe(true);
    }
  });

  it('动作表字段与 stepSchema / STEP_FIELD_NAMES 三方不漂移', () => {
    const schemaKeys = new Set(Object.keys(stepSchema.shape));
    const declared = new Set<string>(STEP_FIELD_NAMES);
    // 1) 表里声明的字段都必须在 schema 里
    expect([...declared].filter((name) => !schemaKeys.has(name))).toEqual([]);
    // 2) schema 里的业务字段（除去结构字段）都必须在表里声明
    const structural = new Set(['id', 'action', 'target', 'targetTo']);
    expect([...schemaKeys].filter((name) => !declared.has(name) && !structural.has(name))).toEqual([]);
    // 3) 每条规则引用的字段名都要在 STEP_FIELD_NAMES 里
    const unknownRules: string[] = [];
    for (const action of STEP_ACTIONS) {
      for (const rule of ACTION_META[action].fields) {
        if (!declared.has(rule.name)) unknownRules.push(action + '.' + rule.name);
      }
    }
    for (const rule of GENERIC_FIELD_RULES) {
      if (!declared.has(rule.name)) unknownRules.push('GENERIC.' + rule.name);
    }
    expect(unknownRules).toEqual([]);
  });

  it('必填字段规则只引用真实字段，且 requireAny 组也合法', () => {
    const declared = new Set<string>(STEP_FIELD_NAMES);
    const broken: string[] = [];
    for (const action of STEP_ACTIONS) {
      const meta = ACTION_META[action];
      for (const rule of meta.fields) if (rule.required === true && !declared.has(rule.name)) broken.push(action + '.' + rule.name);
      for (const group of meta.requireAny ?? []) {
        if (group.length === 0) broken.push(action + ' 的空 requireAny 组');
        for (const name of group) if (!declared.has(name)) broken.push(action + ' 的 requireAny 引用了未知字段 ' + name);
      }
    }
    expect(broken).toEqual([]);
  });

  it('listActionsByGroup / getActionMeta 与表一致', () => {
    expect(listActionsByGroup('导航')).toEqual(['goto', 'goBack', 'goForward', 'reload']);
    expect(listActionsByGroup('断言')).toEqual([...ASSERTION_ACTIONS]);
    expect(getActionMeta('click')?.action).toBe('click');
    expect(getActionMeta('not-an-action')).toBeUndefined();
  });
});
