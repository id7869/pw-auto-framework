/**
 * 官方对齐门禁单测（packages/contracts）。
 *
 * 覆盖三件事：
 * 1. 覆盖率 100%：官方清单里没有任何成员/配置键未归类（unclassified 为空、staleEntries 为空）；
 * 2. policy-excluded 必须带中文原因，且会进入 computeParity().exclusions；
 * 3. 反证：**删掉任意一条映射**，computeParity() 必须把该成员报成 unclassified、覆盖率跌破 100%，
 *    也就是说「漏一条映射」一定让这条门禁红。
 *
 * 说明：真正的完整性强约束在编译期（OFFICIAL_PARITY 的类型按官方成员名逐个要求），
 * 本文件负责运行期复核 + 反证，二者叠加才能证明「未归类官方成员 = 0」。
 */

import { describe, expect, it } from 'vitest';
import {
  OFFICIAL_CLASS_MEMBERS,
  OFFICIAL_CONFIG_KEYS,
  OFFICIAL_PACKAGE_NAME,
  OFFICIAL_PACKAGE_VERSION,
  OFFICIAL_PARITY,
  OFFICIAL_SURFACE_CLASSES,
  PARITY_KINDS,
  PARITY_VALUE_VOCABULARY,
  PLAYWRIGHT_VERSION,
  STEP_ACTIONS,
  STEP_FAMILY_OFFICIAL_CARRIERS,
  TARGET_BY,
  TARGET_OPS,
  computeParity,
  type ParityEntry,
  type PartialParityMap,
} from '../index.ts';

type MutableParity = Record<string, Record<string, ParityEntry>>;

function toMutableParity(): MutableParity {
  const mutable: MutableParity = {};
  for (const [surfaceName, table] of Object.entries(OFFICIAL_PARITY)) {
    mutable[surfaceName] = { ...(table as Record<string, ParityEntry>) };
  }
  return mutable;
}

/** 造一个「少了某条映射」的影子表（模拟漏登记一条官方成员） */
function withoutMapping(surfaceName: string, member: string): PartialParityMap {
  const mutable = toMutableParity();
  const table = mutable[surfaceName];
  if (table === undefined) throw new Error('影子表构造失败：' + surfaceName + ' 不在对齐表里');
  delete table[member];
  return mutable as unknown as PartialParityMap;
}

function totalOfficialMembers(): number {
  let total = OFFICIAL_CONFIG_KEYS.length;
  for (const className of OFFICIAL_SURFACE_CLASSES) total += OFFICIAL_CLASS_MEMBERS[className].length;
  return total;
}

describe('official/parity：覆盖率与门禁口径', () => {
  it('官方包版本与契约钉死的承重版本一致', () => {
    expect(OFFICIAL_PACKAGE_NAME).toBe('@playwright/test');
    expect(OFFICIAL_PACKAGE_VERSION).toBe(PLAYWRIGHT_VERSION);
  });

  it('官方清单覆盖合同要求的 16 个类，且没有空类', () => {
    expect(OFFICIAL_SURFACE_CLASSES).toHaveLength(16);
    for (const className of OFFICIAL_SURFACE_CLASSES) {
      expect(OFFICIAL_CLASS_MEMBERS[className].length).toBeGreaterThan(0);
    }
    expect(OFFICIAL_CONFIG_KEYS.length).toBeGreaterThan(0);
  });

  it('computeParity() 覆盖率 100%：unclassified 与 staleEntries 都为空', () => {
    const report = computeParity();
    expect(report.officialVersion).toBe(PLAYWRIGHT_VERSION);
    expect(report.unclassified).toEqual([]);
    expect(report.staleEntries).toEqual([]);
    expect(report.coverage).toBe(100);
    expect(totalOfficialMembers()).toBeGreaterThan(400);
  });

  it('policy-excluded 每一条都带中文原因，并汇总进 exclusions', () => {
    const report = computeParity();
    expect(report.exclusions.length).toBeGreaterThan(0);
    for (const exclusion of report.exclusions) {
      expect(exclusion.reason.trim().length).toBeGreaterThan(0);
      expect(exclusion.reason).toMatch(/[\u4e00-\u9fa5]/);
    }
    // 排除项必须真的在表里标了 policy-excluded
    for (const exclusion of report.exclusions) {
      const table = (OFFICIAL_PARITY as unknown as Record<string, Record<string, ParityEntry>>)[exclusion.class];
      expect(table?.[exclusion.member]?.kind).toBe('policy-excluded');
    }
  });

  it('每条映射的 kind 合法、value 不越界、code-only 不带承载值', () => {
    const invalid: string[] = [];
    for (const [surfaceName, table] of Object.entries(OFFICIAL_PARITY)) {
      for (const [member, entry] of Object.entries(table as Record<string, ParityEntry>)) {
        const at = surfaceName + '.' + member;
        if (!PARITY_KINDS.includes(entry.kind)) invalid.push(at + ' 的 kind 非法：' + entry.kind);
        const vocabulary = PARITY_VALUE_VOCABULARY[entry.kind];
        if (entry.kind === 'code-only' || entry.kind === 'policy-excluded') {
          if (entry.value !== '') invalid.push(at + ' 的 ' + entry.kind + ' 不应带承载值');
        } else if (!vocabulary.includes(entry.value)) {
          invalid.push(at + ' 的承载值 ' + entry.value + ' 不在 ' + entry.kind + ' 词表里');
        }
        // N0 起只有 policy-excluded 带 reason（code-only 的说明字段叫 why，且必填）
        if (entry.kind !== 'policy-excluded' && 'reason' in entry) {
          invalid.push(at + ' 只有 policy-excluded 允许写 reason');
        }
      }
    }
    expect(invalid).toEqual([]);
  });
});

describe('official/parity：反证（删一条映射必须让门禁失败）', () => {
  it('删除任意一条映射，该成员都会被报成 unclassified 且覆盖率跌破 100%', () => {
    const undetected: string[] = [];
    for (const [surfaceName, table] of Object.entries(OFFICIAL_PARITY)) {
      for (const member of Object.keys(table as Record<string, ParityEntry>)) {
        const report = computeParity(withoutMapping(surfaceName, member));
        const listed = report.unclassified.some(
          (item) => item.class === surfaceName && item.member === member,
        );
        if (!listed) undetected.push(surfaceName + '.' + member + '（未出现在 unclassified）');
        if (report.coverage >= 100) undetected.push(surfaceName + '.' + member + '（覆盖率仍为 100%）');
        if (report.unclassified.length !== 1) {
          undetected.push(surfaceName + '.' + member + '（unclassified 数量应为 1，实际 ' + report.unclassified.length + '）');
        }
      }
    }
    expect(undetected).toEqual([]);
  });

  it('漏映射的成员会被点名列出（示例：Page.goto）', () => {
    const report = computeParity(withoutMapping('Page', 'goto'));
    expect(report.unclassified).toEqual([{ class: 'Page', member: 'goto' }]);
    expect(report.coverage).toBeLessThan(100);
  });

describe('official/parity：映射准确性（t13 审计结论，抽样锁定防回退）', () => {
  function tableOf(className: string): Record<string, ParityEntry> {
    return (OFFICIAL_PARITY as unknown as Record<string, Record<string, ParityEntry>>)[className] ?? {};
  }

  it('所有 step 值都属于 STEP_ACTIONS、所有 target 值都属于 TARGET_BY ∪ TARGET_OPS', () => {
    const stepValues = new Set<string>();
    const targetValues = new Set<string>();
    for (const table of Object.values(OFFICIAL_PARITY)) {
      for (const entry of Object.values(table as Record<string, ParityEntry>)) {
        if (entry.kind === 'step') stepValues.add(entry.value);
        if (entry.kind === 'target') targetValues.add(entry.value);
      }
    }
    expect([...stepValues].filter((value) => !(STEP_ACTIONS as readonly string[]).includes(value))).toEqual([]);
    const families = new Set<string>([...TARGET_BY, ...TARGET_OPS]);
    expect([...targetValues].filter((value) => !families.has(value))).toEqual([]);
    // 映射里确实用到了动作与全部定位族（否则上面的「属于」断言会因集合为空而空转）
    expect(stepValues.size).toBeGreaterThan(60);
    expect(targetValues.size).toBeGreaterThanOrEqual(TARGET_BY.length);
  });

  it('抽样锁定 8 条已知映射（改回 code-only 或换承载即红）', () => {
    const pinned: Array<[string, string, string, string]> = [
      ['BrowserContext', 'addCookies', 'step', 'storageLoad'],
      ['BrowserContext', 'clearPermissions', 'runOption', 'use'],
      ['BrowserContext', 'routeFromHAR', 'code-only', ''],
      ['Frame', 'isChecked', 'step', 'expectChecked'],
      ['Locator', 'visible', 'step', 'expectVisible'],
      ['Locator', 'page', 'target', 'page'],
      ['Page', 'focus', 'step', 'focus'],
      ['TestType', 'only', 'policy-excluded', ''],
    ];
    const mismatches: string[] = [];
    for (const [className, member, kind, value] of pinned) {
      const entry = tableOf(className)[member];
      if (!entry) {
        mismatches.push(className + '.' + member + ' 缺失');
        continue;
      }
      if (entry.kind !== kind || entry.value !== value) {
        mismatches.push(className + '.' + member + ' 期望 ' + kind + ':' + value + '，实际 ' + entry.kind + ':' + entry.value);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('page.clock 已从 code-only 迁到时钟动作族（plan §4.10）', () => {
    // Page.clock / BrowserContext.clock 都是官方 property（Clock 实例没有独立类），整族共享一条 step 行
    // N0 起每条映射都带 equivalence：结构化承载恒为 exact（否则可声明化覆盖率会掉下来）
    expect(tableOf('Page').clock).toEqual({ kind: 'step', value: 'clockInstall', equivalence: 'exact' });
    expect(tableOf('BrowserContext').clock).toEqual({ kind: 'step', value: 'clockInstall', equivalence: 'exact' });
    expect(STEP_FAMILY_OFFICIAL_CARRIERS['Page.clock']).toEqual([
      'clockInstall',
      'clockFastForward',
      'clockRunFor',
      'clockPauseAt',
      'clockResume',
    ]);
  });

  it('族内一致性：cookie 三兄弟不许一半 step 一半 code-only', () => {
    const ctx = tableOf('BrowserContext');
    expect(ctx.clearCookies).toEqual({ kind: 'step', value: 'cookiesClear', equivalence: 'exact' });
    expect(ctx.addCookies).toEqual({ kind: 'step', value: 'storageLoad', equivalence: 'exact' });
    expect(ctx.cookies).toEqual({
      kind: 'mcp',
      value: 'browser_storage_state',
      equivalence: 'tool-only',
      why: 'cookie 存储只经官方 MCP browser_storage_state 读写（不进编译产物）',
    });
    // 反向：routeFromHAR / routeWebSocket 没有发射器，必须回到 code-only
    expect(ctx.routeFromHAR?.kind).toBe('code-only');
    expect(ctx.routeWebSocket?.kind).toBe('code-only');
  });
});

  it('映射表里多出官方已不存在的成员会被判为 staleEntries', () => {
    const mutable = toMutableParity();
    const pageTable = mutable.Page;
    if (pageTable === undefined) throw new Error('影子表构造失败：Page 不在对齐表里');
    pageTable['removedInOfficial'] = { kind: 'code-only', value: '' };
    const report = computeParity(mutable as unknown as PartialParityMap);
    expect(report.staleEntries).toContainEqual({ class: 'Page', member: 'removedInOfficial' });
    expect(report.unclassified).toEqual([]);
  });
});
