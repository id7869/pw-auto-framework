/**
 * page.clock 动作族契约单测（plan §4.10）。
 *
 * 覆盖四件事：
 * 1. 五个动作进 STEP_ACTIONS（追加在 elementScreenshot 之后，顺序锁定）；
 * 2. 元数据：分组 / target / 官方签名 / 字段规则 / 条件必填（fixed=true 必须给 isoTime）；
 * 3. stepSchema 只收 ISO 时间或毫秒 —— **拒绝函数**、拒绝非法时间串、拒绝字符串时长、边界值；
 * 4. 元数据驱动的语义校验（缺必填 / 条件必填 / 非法 ISO 串）逐条报 INVALID_STEP。
 */

import { describe, expect, it } from 'vitest';
import {
  ACTION_META,
  CLOCK_MAX_MS,
  STEP_ACTIONS,
  isIsoDateTime,
  stepActionSchema,
  stepSchema,
  validateSteps,
  type Step,
} from '../index.ts';

const CLOCK_ACTIONS = ['clockInstall', 'clockFastForward', 'clockRunFor', 'clockPauseAt', 'clockResume'] as const;

/**
 * 绕过 schema 造一个「schema 挡不住、但语义校验必须挡住」的步骤（模拟外部直接传入的脏数据）。
 * id 必须逐条区分：validateSteps 会把重复 id 也报成 INVALID_STEP，混在一起就测不出目标规则。
 */
function rawStep(id: string, partial: Record<string, unknown>): Step {
  return { id, ...partial } as unknown as Step;
}

describe('contracts/actions 时钟族：动作与元数据', () => {
  it('五个动作都在 STEP_ACTIONS 里，且追加在 elementScreenshot 之后（顺序锁定）', () => {
    // 用锚点而不是 slice(-6)：时钟族之后还有 N4 坐标与触屏增量（plan §5 N4），
    // 「时钟块内部顺序」必须锁定，但不能假设时钟族永远是尾部。
    const anchor = STEP_ACTIONS.indexOf('elementScreenshot');
    expect(anchor).toBeGreaterThan(0);
    expect(STEP_ACTIONS.slice(anchor, anchor + 1 + CLOCK_ACTIONS.length)).toEqual(['elementScreenshot', ...CLOCK_ACTIONS]);
    for (const action of CLOCK_ACTIONS) {
      expect(stepActionSchema.options).toContain(action);
    }
  });

  it('元数据：group=仿真、页面级动作（target=none / targetKind=page）、官方签名指向 page.clock.*', () => {
    const problems: string[] = [];
    for (const action of CLOCK_ACTIONS) {
      const meta = ACTION_META[action];
      if (meta.group !== '仿真') problems.push(action + ' 的 group 应为 仿真，实际 ' + meta.group);
      if (meta.target !== 'none') problems.push(action + ' 不应要求 target');
      if (meta.targetKind !== 'page') problems.push(action + ' 的 targetKind 应为 page');
      if (!/^page\.clock\./u.test(meta.official)) problems.push(action + ' 的官方签名不是 page.clock.*：' + meta.official);
      if (meta.soft === true) problems.push(action + ' 不是断言动作，不应支持 soft');
    }
    expect(problems).toEqual([]);
  });

  it('字段规则：毫秒动作必填 ms（0..CLOCK_MAX_MS），时钟暂停必填 ISO 时间，resume 无字段', () => {
    for (const action of ['clockFastForward', 'clockRunFor'] as const) {
      const msRule = ACTION_META[action].fields.find((rule) => rule.name === 'ms');
      expect(msRule?.required).toBe(true);
      expect(msRule?.min).toBe(0);
      expect(msRule?.max).toBe(CLOCK_MAX_MS);
    }
    const pauseRule = ACTION_META.clockPauseAt.fields.find((rule) => rule.name === 'isoTime');
    expect(pauseRule?.required).toBe(true);
    expect(pauseRule?.format).toBe('isoDateTime');
    const installRule = ACTION_META.clockInstall.fields.find((rule) => rule.name === 'isoTime');
    expect(installRule?.required).toBeUndefined();
    expect(installRule?.format).toBe('isoDateTime');
    expect(ACTION_META.clockResume.fields).toEqual([]);
  });

  it('条件必填：clockInstall 的 fixed=true 时 isoTime 必填（元数据显式声明，不写动作专属 if）', () => {
    expect(ACTION_META.clockInstall.requireWhen).toEqual([
      { when: 'fixed', equals: true, require: ['isoTime'], note: '固定时间必须给 isoTime' },
    ]);
    for (const action of ['clockFastForward', 'clockRunFor', 'clockPauseAt', 'clockResume'] as const) {
      expect(ACTION_META[action].requireWhen).toBeUndefined();
    }
  });
});

describe('contracts/step 时钟族：schema 只收 ISO 时间与毫秒', () => {
  it('合法输入通过：安装（带/不带时间、冻结）、快进、推进、暂停、恢复', () => {
    const legal = [
      { action: 'clockInstall' },
      { action: 'clockInstall', isoTime: '2027-01-01T00:00:00Z' },
      { action: 'clockInstall', isoTime: '2027-01-01T08:00:00+08:00', fixed: true },
      { action: 'clockInstall', fixed: false },
      { action: 'clockFastForward', ms: 0 },
      { action: 'clockFastForward', ms: CLOCK_MAX_MS },
      { action: 'clockRunFor', ms: 86_400_000 },
      { action: 'clockPauseAt', isoTime: '2027-06-30T23:59:59.999Z' },
      { action: 'clockPauseAt', isoTime: '2027-06-30T23:59:59+00:00' },
      { action: 'clockResume' },
    ];
    const failures: string[] = [];
    for (const input of legal) {
      const parsed = stepSchema.safeParse({ id: 'st_1', ...input });
      if (!parsed.success) failures.push(JSON.stringify(input) + ' → ' + parsed.error.issues[0]?.message);
    }
    expect(failures).toEqual([]);
  });

  it('拒绝函数：isoTime / ms / fixed 传函数一律 schema 不过（参数只收 ISO 时间或毫秒）', () => {
    const rejected = [
      { action: 'clockInstall', isoTime: () => '2027-01-01T00:00:00Z' },
      { action: 'clockPauseAt', isoTime: () => '2027-01-01T00:00:00Z' },
      { action: 'clockFastForward', ms: () => 1000 },
      { action: 'clockRunFor', ms: () => 1000 },
      { action: 'clockInstall', isoTime: '2027-01-01T00:00:00Z', fixed: () => true },
    ];
    for (const input of rejected) {
      expect(stepSchema.safeParse({ id: 'st_1', ...input }).success).toBe(false);
    }
  });

  it('拒绝非法时间字符串：缺偏移 / 非 ISO 形状 / 月份越界 / 时分越界 / 2 月 30 日', () => {
    const invalidTimes = [
      '2027-01-01',
      '2027-01-01 00:00:00Z',
      '2027-01-01T00:00:00',
      '2027/01/01T00:00:00Z',
      'not-a-date',
      '2027-13-01T00:00:00Z',
      '2027-01-01T25:00:00Z',
      '2027-01-01T00:60:00Z',
      '2027-02-30T00:00:00Z',
      '2025-02-29T00:00:00Z',
    ];
    for (const isoTime of invalidTimes) {
      expect(stepSchema.safeParse({ id: 'st_1', action: 'clockPauseAt', isoTime }).success, isoTime).toBe(false);
    }
    // 闰年 2 月 29 日是合法的
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockPauseAt', isoTime: '2028-02-29T00:00:00Z' }).success).toBe(true);
  });

  it('拒绝字符串时长与越界毫秒（边界值逐档覆盖）', () => {
    for (const ms of ['30:00', '1000', -1, 1.5, CLOCK_MAX_MS + 1, Number.NaN]) {
      expect(stepSchema.safeParse({ id: 'st_1', action: 'clockFastForward', ms }).success, String(ms)).toBe(false);
    }
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockFastForward', ms: CLOCK_MAX_MS }).success).toBe(true);
    // 时间串长度边界：最短合法值 20 字符，上限 64
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockPauseAt', isoTime: '2027-01-01T00:00:00Z' }).success).toBe(true);
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockPauseAt', isoTime: '2027-01-01T00:00:00Z'.padEnd(65, '0') }).success).toBe(false);
  });

  it('strict：时钟族不接受未声明的键（如 setFixedTime 不是字段名）', () => {
    // 未在 stepSchema 里声明的键一律被拒（strict）
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockInstall', time: '2027-01-01T00:00:00Z' }).success).toBe(false);
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockInstall', setFixedTime: true }).success).toBe(false);
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockResume', clockMs: 1 }).success).toBe(false);
    // 注：stepSchema 是「整步共享形状」，只判「键是否声明过」—— clockResume 上多写一个已声明字段（如 ms）
    // 形状层会放过（与其它动作同口径）。动作边界由语义校验承担：见下方「CF3」用例。
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockResume', ms: 1 }).success).toBe(true);
  });
});

describe('contracts/step 时钟族：元数据驱动的语义校验', () => {
  it('缺必填字段逐条报 INVALID_STEP（clockPauseAt.isoTime / clockFastForward.ms / clockRunFor.ms）', () => {
    const issues = validateSteps([
      rawStep('st_1', { action: 'clockPauseAt' }),
      rawStep('st_2', { action: 'clockFastForward' }),
      rawStep('st_3', { action: 'clockRunFor' }),
    ]);
    expect(issues.map((issue) => issue.code)).toEqual(['INVALID_STEP', 'INVALID_STEP', 'INVALID_STEP']);
    expect(issues.map((issue) => issue.path)).toEqual(['steps[0].isoTime', 'steps[1].ms', 'steps[2].ms']);
  });

  it('条件必填：clockInstall fixed=true 而缺 isoTime → INVALID_STEP；fixed=false 或缺省则通过', () => {
    const missing = validateSteps([rawStep('st_1', { action: 'clockInstall', fixed: true })]);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.code).toBe('INVALID_STEP');
    expect(missing[0]?.path).toBe('steps[0].isoTime');
    expect(missing[0]?.message).toContain('fixed=true');

    expect(validateSteps([rawStep('st_1', { action: 'clockInstall', fixed: false })])).toEqual([]);
    expect(validateSteps([rawStep('st_1', { action: 'clockInstall', fixed: true, isoTime: '2027-01-01T00:00:00Z' })])).toEqual([]);
    expect(validateSteps([rawStep('st_1', { action: 'clockResume' })])).toEqual([]);
  });

  it('非法 ISO 时间串即使绕过 schema 也会被语义校验拦住（提示 ISO-8601）', () => {
    const issues = validateSteps([rawStep('st_1', { action: 'clockPauseAt', isoTime: '2027/01/01 00:00' })]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('INVALID_STEP');
    expect(issues[0]?.message).toContain('ISO-8601');
  });

  it('isIsoDateTime：形状 + 语义双重校验（不接受函数/Date）', () => {
    expect(isIsoDateTime('2027-01-01T00:00:00Z')).toBe(true);
    expect(isIsoDateTime('2027-01-01T00:00:00.123+08:00')).toBe(true);
    expect(isIsoDateTime('2027-01-01')).toBe(false);
    expect(isIsoDateTime('2027-02-30T00:00:00Z')).toBe(false);
    expect(isIsoDateTime(() => '2027-01-01T00:00:00Z')).toBe(false);
    expect(isIsoDateTime(new Date('2027-01-01T00:00:00Z'))).toBe(false);
  });

  it('CF4：0-99 年不做 1900+ 映射 —— 0000-02-29 合法，非闰年/越界日期仍拒', () => {
    // 0000 能被 400 整除 → 闰年；旧实现用 Date.UTC(0, 2, 0) 会把它算成 1900 年 2 月（28 天）而误拒。
    expect(isIsoDateTime('0000-02-29T00:00:00Z')).toBe(true);
    expect(stepSchema.safeParse({ id: 'st_1', action: 'clockPauseAt', isoTime: '0000-02-29T00:00:00Z' }).success).toBe(true);
    // 非闰年与越界日期仍然拒：0001/0099 非闰年，0100 受「百年不闰」约束，0200 同理，0400 再闰。
    for (const bad of [
      '0001-02-29T00:00:00Z',
      '0099-02-29T00:00:00Z',
      '0100-02-29T00:00:00Z',
      '0200-02-29T00:00:00Z',
      '0000-02-30T00:00:00Z',
      '0000-13-01T00:00:00Z',
      '0000-00-10T00:00:00Z',
    ]) {
      expect(isIsoDateTime(bad), bad).toBe(false);
      expect(stepSchema.safeParse({ id: 'st_1', action: 'clockPauseAt', isoTime: bad }).success, bad).toBe(false);
    }
    // 400 的倍数仍是闰年（0400-02-29 合法）
    expect(isIsoDateTime('0400-02-29T00:00:00Z')).toBe(true);
    // 0-99 年不再被拽到 1900+：1900 是非闰年，但「0000」是闰年 —— 两者结论不同才说明没走 Date.UTC 映射
    expect(isIsoDateTime('1900-02-29T00:00:00Z')).toBe(false);
  });
});

describe('contracts/step 时钟族：CF3 拒绝「该动作不接受的已声明字段」', () => {
  /** action → 合法基线 + 一个「已声明但不属于该动作」的外来字段 */
  const CASES: Array<{ action: Step['action']; base: Record<string, unknown>; field: string; value: unknown }> = [
    { action: 'clockInstall', base: {}, field: 'ms', value: 1000 },
    { action: 'clockFastForward', base: { ms: 0 }, field: 'isoTime', value: '2027-01-01T00:00:00Z' },
    { action: 'clockRunFor', base: { ms: 0 }, field: 'fixed', value: true },
    { action: 'clockPauseAt', base: { isoTime: '2027-01-01T00:00:00Z' }, field: 'ms', value: 1000 },
    { action: 'clockResume', base: {}, field: 'ms', value: 1000 },
  ];

  it('五个动作各自拒不属于它的已声明字段（如 clockResume.ms），报 INVALID_STEP + 精确定位', () => {
    const problems: string[] = [];
    for (const item of CASES) {
      // 基线：只带该动作自己的字段 → 必须干净（反例不能靠「本来就有别的问题」凑数）
      const clean = validateSteps([rawStep('st_1', { action: item.action, ...item.base })]);
      if (clean.length !== 0) problems.push(item.action + ' 的合法基线不应报错：' + JSON.stringify(clean));
      const issues = validateSteps([
        rawStep('st_1', { action: item.action, ...item.base, [item.field]: item.value }),
      ]);
      if (issues.length !== 1) {
        problems.push(item.action + ' 带外来 ' + item.field + ' 应恰好 1 条问题，实际 ' + String(issues.length) + '：' + JSON.stringify(issues));
        continue;
      }
      const issue = issues[0]!;
      if (issue.code !== 'INVALID_STEP') problems.push(item.action + ' 的问题码应为 INVALID_STEP，实际 ' + issue.code);
      if (issue.path !== 'steps[0].' + item.field) problems.push(item.action + ' 的定位应为 steps[0].' + item.field + '，实际 ' + issue.path);
      if (!issue.message.includes(item.field)) problems.push(item.action + ' 的文案应点名 ' + item.field + '，实际 ' + issue.message);
      if (!issue.message.includes('不接受')) problems.push(item.action + ' 的文案应说明「不接受」，实际 ' + issue.message);
    }
    expect(problems).toEqual([]);
  });

  it('同一机制对既有动作生效（click.value / click.targetTo / goto.width 也拒），不是时钟族特例', () => {
    const clickForeign = validateSteps([
      rawStep('st_1', { action: 'click', target: { by: 'role', role: 'button' }, value: '不该生效' }),
    ]);
    expect(clickForeign.map((issue) => issue.path)).toEqual(['steps[0].value']);
    const clickTargetTo = validateSteps([
      rawStep('st_1', { action: 'click', target: { by: 'role', role: 'button' }, targetTo: { by: 'role', role: 'link' } }),
    ]);
    expect(clickTargetTo.map((issue) => issue.path)).toEqual(['steps[0].targetTo']);
    const gotoForeign = validateSteps([rawStep('st_1', { action: 'goto', url: 'http://127.0.0.1:1/', width: 800 })]);
    expect(gotoForeign.map((issue) => issue.path)).toEqual(['steps[0].width']);
  });

  it('合法字段不受影响：dragTo 的 targetTo、screenshot 的 fullPage、通用 label/timeoutMs/strictMode', () => {
    expect(validateSteps([rawStep('st_1', { action: 'dragTo', target: { by: 'role', role: 'row' }, targetTo: { by: 'role', role: 'cell' } })])).toEqual([]);
    expect(validateSteps([rawStep('st_1', { action: 'screenshot', fullPage: true })])).toEqual([]);
    expect(
      validateSteps([
        rawStep('st_1', { action: 'click', target: { by: 'role', role: 'button' }, label: '点提交', timeoutMs: 5000, strictMode: 'first' }),
      ]),
    ).toEqual([]);
  });
});
