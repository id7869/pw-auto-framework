/**
 * P1 契约单测：择跑 selection（plan §4.5）、flaky 预算 flakyBudget（plan §4.8）、
 * 定位 lint 开关 validate.locatorLint（plan §4.14）。
 *
 * 每个新增面都覆盖三件事：合法通过 / 未知键被拒 / 边界值（含「缺省即 P0 行为」）。
 */

import { describe, expect, it } from 'vitest';
import {
  FLAKY_BUDGET_DEFAULTS,
  LOCATOR_LINT_MODES,
  RUN_OPTIONS_V3_DEFAULTS,
  RUN_VALIDATE_DEFAULTS,
  SELECTION_DEFAULTS,
  SELECTION_MODES,
  flakyBudgetSchema,
  resolveFlakyBudget,
  resolveLocatorLint,
  resolveSelection,
  runOptionsSchema,
  runValidateOptionsSchema,
  selectionSchema,
} from '../index.ts';

describe('contracts/P1 择跑 selection（plan §4.5）', () => {
  it('四种模式都合法，且缺省是全量执行（与 P0 一致）', () => {
    expect([...SELECTION_MODES]).toEqual(['all', 'lastFailed', 'grep', 'changed']);
    for (const mode of SELECTION_MODES) {
      // grep 模式必须带 grep（跨字段规则），其余模式只给 mode 就合法
      const minimal = mode === 'grep' ? { mode, grep: '@smoke' } : { mode };
      expect(selectionSchema.safeParse(minimal).success, mode).toBe(true);
      expect(runOptionsSchema.safeParse({ selection: minimal }).success, mode).toBe(true);
    }
    expect(SELECTION_DEFAULTS).toEqual({ mode: 'all' });
    const parsed = runOptionsSchema.parse({});
    expect(parsed.selection).toBeUndefined();
  });

  it('grep 模式必须给 grep，其它模式不允许带 grep（传了不生效就直接拒）', () => {
    expect(selectionSchema.safeParse({ mode: 'grep', grep: '@smoke' }).success).toBe(true);
    const missing = selectionSchema.safeParse({ mode: 'grep' });
    expect(missing.success).toBe(false);
    if (!missing.success) expect(missing.error.issues[0]?.message).toContain('grep');
    for (const mode of ['all', 'lastFailed', 'changed'] as const) {
      expect(selectionSchema.safeParse({ mode, grep: '@smoke' }).success, mode).toBe(false);
    }
  });

  it('since 只属于 changed 模式', () => {
    expect(selectionSchema.safeParse({ mode: 'changed', since: 'origin/main' }).success).toBe(true);
    expect(selectionSchema.safeParse({ mode: 'changed' }).success).toBe(true);
    for (const mode of ['all', 'lastFailed', 'grep'] as const) {
      expect(selectionSchema.safeParse({ mode, since: 'HEAD~1', ...(mode === 'grep' ? { grep: 'x' } : {}) }).success, mode).toBe(false);
    }
  });

  it('边界值：grep 1..512、since 1..200，空串与超长都被拒', () => {
    expect(selectionSchema.safeParse({ mode: 'grep', grep: 'x' }).success).toBe(true);
    expect(selectionSchema.safeParse({ mode: 'grep', grep: 'x'.repeat(512) }).success).toBe(true);
    expect(selectionSchema.safeParse({ mode: 'grep', grep: 'x'.repeat(513) }).success).toBe(false);
    expect(selectionSchema.safeParse({ mode: 'grep', grep: '' }).success).toBe(false);
    expect(selectionSchema.safeParse({ mode: 'changed', since: 'x'.repeat(200) }).success).toBe(true);
    expect(selectionSchema.safeParse({ mode: 'changed', since: 'x'.repeat(201) }).success).toBe(false);
    expect(selectionSchema.safeParse({ mode: 'changed', since: '' }).success).toBe(false);
  });

  it('未知模式与未知键被拒（strict 不放宽）', () => {
    expect(selectionSchema.safeParse({ mode: 'last-failed' }).success).toBe(false);
    expect(selectionSchema.safeParse({ mode: 'grep', grep: 'x', extra: 1 }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ selectionX: { mode: 'all' } }).success).toBe(false);
  });

  it('resolveSelection：缺省/undefined/null 都收敛成全量', () => {
    expect(resolveSelection(undefined)).toEqual({ mode: 'all', grep: null, since: null });
    expect(resolveSelection(null)).toEqual({ mode: 'all', grep: null, since: null });
    expect(resolveSelection({ mode: 'grep', grep: '@smoke' })).toEqual({ mode: 'grep', grep: '@smoke', since: null });
    expect(resolveSelection({ mode: 'changed', since: 'main' })).toEqual({ mode: 'changed', grep: null, since: 'main' });
  });
});

describe('contracts/P1 flaky 预算 flakyBudget（plan §4.8）', () => {
  it('缺省即不设预算：failOnFlaky 语义不变（与 P0 一致）', () => {
    const parsed = runOptionsSchema.parse({});
    expect(parsed.flakyBudget).toBeUndefined();
    expect(parsed.failOnFlaky).toBe(false);
    expect(FLAKY_BUDGET_DEFAULTS).toEqual({ maxRate: null, forbidRepeat: false });
    expect(resolveFlakyBudget(undefined)).toEqual({ maxRate: null, forbidRepeat: false });
  });

  it('maxRate 边界 0..1：0 / 1 合法，越界与非法类型被拒', () => {
    expect(flakyBudgetSchema.safeParse({ maxRate: 0 }).success).toBe(true);
    expect(flakyBudgetSchema.safeParse({ maxRate: 0.02 }).success).toBe(true);
    expect(flakyBudgetSchema.safeParse({ maxRate: 1 }).success).toBe(true);
    expect(flakyBudgetSchema.safeParse({ maxRate: -0.001 }).success).toBe(false);
    expect(flakyBudgetSchema.safeParse({ maxRate: 1.001 }).success).toBe(false);
    expect(flakyBudgetSchema.safeParse({ maxRate: '0.5' }).success).toBe(false);
    expect(flakyBudgetSchema.safeParse({ maxRate: null }).success).toBe(false);
    expect(flakyBudgetSchema.safeParse({}).success).toBe(true);
  });

  it('forbidRepeat 只收布尔；未知键被拒', () => {
    expect(flakyBudgetSchema.safeParse({ forbidRepeat: true }).success).toBe(true);
    expect(flakyBudgetSchema.safeParse({ forbidRepeat: 'yes' }).success).toBe(false);
    expect(flakyBudgetSchema.safeParse({ forbidRepeat: true, extra: 1 }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ flakyBudget: { maxRate: 2 } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ flakyBudgetX: { maxRate: 0.1 } }).success).toBe(false);
  });

  it('resolveFlakyBudget：只补缺省，不偷偷改语义', () => {
    expect(resolveFlakyBudget({ maxRate: 0.02, forbidRepeat: true })).toEqual({ maxRate: 0.02, forbidRepeat: true });
    expect(resolveFlakyBudget({ maxRate: 0 })).toEqual({ maxRate: 0, forbidRepeat: false });
    expect(resolveFlakyBudget({ forbidRepeat: true })).toEqual({ maxRate: null, forbidRepeat: true });
    const parsed = runOptionsSchema.parse({ flakyBudget: { maxRate: 0.05, forbidRepeat: true } });
    expect(resolveFlakyBudget(parsed.flakyBudget)).toEqual({ maxRate: 0.05, forbidRepeat: true });
  });
});

describe('contracts/P1 定位 lint 开关 validate.locatorLint（plan §4.14）', () => {
  it('三档取值 off / warn / error；缺省 warn 由常量单点收敛', () => {
    expect([...LOCATOR_LINT_MODES]).toEqual(['off', 'warn', 'error']);
    for (const locatorLint of LOCATOR_LINT_MODES) {
      expect(runValidateOptionsSchema.safeParse({ locatorLint }).success, locatorLint).toBe(true);
      expect(runOptionsSchema.safeParse({ validate: { locatorLint } }).success, locatorLint).toBe(true);
    }
    expect(RUN_VALIDATE_DEFAULTS.locatorLint).toBe('warn');
    expect(RUN_OPTIONS_V3_DEFAULTS.validate.locatorLint).toBe('warn');
    expect(resolveLocatorLint(undefined)).toBe('warn');
    expect(resolveLocatorLint(null)).toBe('warn');
    expect(resolveLocatorLint({ locatorLint: 'error' })).toBe('error');
    expect(resolveLocatorLint({})).toBe('warn');
  });

  it('非法档位与未知键被拒（strict 不放宽）', () => {
    expect(runValidateOptionsSchema.safeParse({ locatorLint: 'silent' }).success).toBe(false);
    expect(runValidateOptionsSchema.safeParse({ locatorLint: 1 }).success).toBe(false);
    expect(runValidateOptionsSchema.safeParse({ locatorLint: 'warn', extra: true }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ validate: { locatorLint: 'block' } }).success).toBe(false);
  });

  it('与既有 validate 形状共存：resolveCheck / locatorLint / diagnostics 可同时给', () => {
    const parsed = runOptionsSchema.parse({
      validate: {
        resolveCheck: false,
        locatorLint: 'off',
        diagnostics: [{ stepIndex: 0, stepOrigin: null, kind: 'UNREACHED' }],
      },
    });
    expect(parsed.validate?.resolveCheck).toBe(false);
    expect(parsed.validate?.locatorLint).toBe('off');
    expect(parsed.validate?.diagnostics).toHaveLength(1);
    expect(resolveLocatorLint(parsed.validate)).toBe('off');
  });
});
