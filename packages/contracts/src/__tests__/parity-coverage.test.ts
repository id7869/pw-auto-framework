/**
 * 动作/定位器覆盖门禁（防「只改代码不改映射」）。
 *
 * 为什么需要它：OFFICIAL_PARITY 的完整性强约束只保证「官方成员都有映射」，
 * 不保证「框架新增的动作/定位器族有人在用」。t2 把动作表从 18 扩到 72、定位器族从 8 扩到 12、
 * 新增 8 个管道算子后，必须逐条确认它们在映射表里都有真实承载行，否则 parity 报表会骗人。
 */
import { describe, expect, it } from 'vitest';
import {
  OFFICIAL_PARITY,
  PARITY_KINDS,
  STEP_ACTIONS,
  STEP_FAMILY_OFFICIAL_CARRIERS,
  TARGET_BY,
  TARGET_OPS,
  computeParity,
  type ParityEntry,
} from '../index.ts';

function rowsByKind(kind: string): ParityEntry[] {
  const rows: ParityEntry[] = [];
  for (const table of Object.values(OFFICIAL_PARITY)) {
    for (const entry of Object.values(table as Record<string, ParityEntry>)) {
      if (entry.kind === kind) rows.push(entry);
    }
  }
  return rows;
}

describe('official/parity：动作与定位器覆盖', () => {
  it('每个 STEP_ACTIONS 动作都有真实承载：专属 step 行，或在显式登记的动作族里', () => {
    const covered = new Set(rowsByKind('step').map((entry) => entry.value));
    const familyActions = new Set<string>();
    for (const actions of Object.values(STEP_FAMILY_OFFICIAL_CARRIERS)) {
      for (const action of actions) familyActions.add(action);
    }
    const missing = STEP_ACTIONS.filter((action) => !covered.has(action) && !familyActions.has(action));
    expect(missing).toEqual([]);
  });

  it('动作族登记必须挂在真实 step 行上，且不许拿族当漏映射的补丁', () => {
    const stepRowValues = new Map<string, string>(); // Class.member -> 承载的动作
    const directValues = new Set<string>();
    for (const [className, table] of Object.entries(OFFICIAL_PARITY)) {
      for (const [member, entry] of Object.entries(table as Record<string, ParityEntry>)) {
        if (entry.kind !== 'step') continue;
        stepRowValues.set(className + '.' + member, entry.value);
        directValues.add(entry.value);
      }
    }
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const [carrier, actions] of Object.entries(STEP_FAMILY_OFFICIAL_CARRIERS)) {
      const direct = stepRowValues.get(carrier);
      if (direct === undefined) {
        problems.push('族登记 ' + carrier + ' 不是 kind=step 的官方成员行');
        continue;
      }
      if (actions.length === 0) problems.push('族 ' + carrier + ' 没有任何动作');
      if (actions[0] !== direct) problems.push('族 ' + carrier + ' 的首个动作必须是该成员自己的承载值 ' + direct);
      for (const action of actions) {
        if (!(STEP_ACTIONS as readonly string[]).includes(action)) problems.push('族 ' + carrier + ' 含未知动作 ' + action);
        if (seen.has(action)) problems.push('动作 ' + action + ' 被多个族重复登记');
        seen.add(action);
      }
      // 除首个动作（就是该成员自己的承载值）外，其余动作不许另有专属 step 行 —— 否则这条族登记是多余的
      for (const action of actions.slice(1)) {
        if (directValues.has(action)) problems.push('动作 ' + action + ' 已有专属 step 行，不应再登记为族共享');
      }
    }
    expect(problems).toEqual([]);
    // 族确实在起作用（否则上面的交叉校验会因表为空而空转）
    expect(seen.size).toBeGreaterThan(0);
  });

  it('每个定位器族（TARGET_BY）至少有一行 kind=target', () => {
    const covered = new Set(rowsByKind('target').map((entry) => entry.value));
    const missing = TARGET_BY.filter((family) => !covered.has(family));
    expect(missing).toEqual([]);
  });

  it('每个管道算子（TARGET_OPS）至少有一行 kind=target', () => {
    const covered = new Set(rowsByKind('target').map((entry) => entry.value));
    const missing = TARGET_OPS.filter((op) => !covered.has(op));
    expect(missing).toEqual([]);
  });

  it('exclusions 只剩带中文 reason 的 policy-excluded 项', () => {
    const report = computeParity();
    expect(report.exclusions.length).toBeGreaterThan(0);
    for (const exclusion of report.exclusions) {
      const table = (OFFICIAL_PARITY as unknown as Record<string, Record<string, ParityEntry>>)[exclusion.class];
      expect(table?.[exclusion.member]?.kind).toBe('policy-excluded');
      expect(exclusion.reason.trim().length).toBeGreaterThan(0);
      expect(exclusion.reason).toMatch(/[\u4e00-\u9fa5]/);
    }
    // 反向：所有 policy-excluded 行都必须进 exclusions（不许有「静默排除」）
    let policyRows = 0;
    for (const table of Object.values(OFFICIAL_PARITY)) {
      for (const entry of Object.values(table as Record<string, ParityEntry>)) {
        if (entry.kind === 'policy-excluded') policyRows += 1;
      }
    }
    expect(policyRows).toBe(report.exclusions.length);
  });

  it('kind 统计与 PARITY_KINDS 对齐（报表口径自洽）', () => {
    const counts = new Map<string, number>();
    for (const table of Object.values(OFFICIAL_PARITY)) {
      for (const entry of Object.values(table as Record<string, ParityEntry>)) {
        counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
      }
    }
    for (const kind of PARITY_KINDS) expect(counts.get(kind) ?? 0).toBeGreaterThanOrEqual(0);
    // 至少要有 step / target / runOption / caseConfig / mcp / code-only 六类真实使用
    for (const kind of ['step', 'target', 'runOption', 'caseConfig', 'mcp', 'code-only']) {
      expect(counts.get(kind) ?? 0).toBeGreaterThan(0);
    }
  });
});
