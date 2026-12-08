/**
 * 类型单源守卫（v3 收口 + P1 CF2）：apps/web 不得镜像 contracts 已定义的类型。
 *
 * 背景：t5 因 contracts 未定义该资源而临时镜像了 RunBaselineChange(s)，t15 把 DTO 上游化后，
 * t16 删掉镜像、改为从 @pw-auto/contracts 转发；P1（t24/CF2）同样把 Selection / FlakyBudget
 * 改回 contracts 单源。本文件把「同型」这件事钉在 typecheck 上：
 * 一旦有人重新手写一份、或字段有一处不同，下面的 Equal<...> 断言就会编译失败。
 */
import { describe, expect, it } from 'vitest';
import { BASELINE_CHANGE_KINDS, SELECTION_MODES } from '@pw-auto/contracts';
import type {
  BaselineChangeKind as ContractBaselineChangeKind,
  FlakyBudget as ContractFlakyBudget,
  RunBaselineChange as ContractRunBaselineChange,
  RunBaselineChangeList as ContractRunBaselineChangeList,
  Selection as ContractSelection,
  SelectionMode as ContractSelectionMode,
} from '@pw-auto/contracts';
import type {
  BaselineChangeKind,
  FlakyBudget,
  RunBaselineChange,
  RunBaselineChangeList,
  Selection,
  SelectionMode,
} from './types.ts';

/** 严格的类型相等（不是「兼容」）：双向结构一致才算 true */
type Equal<A, B> = [(<T>() => T extends A ? 1 : 2)] extends [(<T>() => T extends B ? 1 : 2)] ? true : false;

// 编译期断言（写死为 true 才会通过 typecheck）
const sameChange: Equal<RunBaselineChange, ContractRunBaselineChange> = true;
const sameList: Equal<RunBaselineChangeList, ContractRunBaselineChangeList> = true;
const sameKind: Equal<BaselineChangeKind, ContractBaselineChangeKind> = true;
// P1（§4.5 / §4.8，CF2）：择跑与 flaky 预算同样必须与 contracts 严格同型
const sameSelection: Equal<Selection, ContractSelection> = true;
const sameSelectionMode: Equal<SelectionMode, ContractSelectionMode> = true;
const sameFlakyBudget: Equal<FlakyBudget, ContractFlakyBudget> = true;

describe('api/types：择跑与 flaky 预算类型来自 contracts（不镜像）', () => {
  it('编译期类型相等断言通过（web 出口 === contracts）', () => {
    expect([sameSelection, sameSelectionMode, sameFlakyBudget]).toEqual([true, true, true]);
  });

  it('SelectionMode 与 contracts 的 SELECTION_MODES 同源（顺序与取值都不另写一份）', () => {
    expect([...SELECTION_MODES]).toEqual(['all', 'lastFailed', 'grep', 'changed']);
    // 运行时列表可赋给 web 出口的联合类型：类型单源 + 取值单源两件事都不靠人记
    const modes: SelectionMode[] = [...SELECTION_MODES];
    expect(modes).toHaveLength(4);
  });

  it('Selection 形状由 schema 决定：mode 必填，grep / since 只按模式出现', () => {
    const all: Selection = { mode: 'all' };
    const grep: Selection = { mode: 'grep', grep: '登录' };
    const changed: Selection = { mode: 'changed', since: 'origin/main' };
    expect(all.mode).toBe('all');
    expect(grep.grep).toBe('登录');
    expect(changed.since).toBe('origin/main');
    expect(Object.keys(grep).sort()).toEqual(['grep', 'mode']);
    expect(Object.keys(changed).sort()).toEqual(['mode', 'since']);
  });

  it('FlakyBudget 两项都可选：缺省 = 不设限（与 P0 判定一致）', () => {
    const empty: FlakyBudget = {};
    const bounded: FlakyBudget = { maxRate: 0.2, forbidRepeat: true };
    expect(Object.keys(empty)).toEqual([]);
    expect(bounded.maxRate).toBe(0.2);
    expect(bounded.forbidRepeat).toBe(true);
  });
});

describe('api/types：基线变更 DTO 来自 contracts（不镜像）', () => {
  it('编译期类型相等断言通过（web 出口与 contracts 同型）', () => {
    expect([sameChange, sameList, sameKind]).toEqual([true, true, true]);
  });

  it('变更枚举取自 contracts 的 BASELINE_CHANGE_KINDS', () => {
    expect([...BASELINE_CHANGE_KINDS]).toEqual(['added', 'updated', 'removed']);
  });

  it('台账响应形状与后端端点一致：只有 runId + items（无 total、无分页；mode 是逐条字段）', () => {
    const list: RunBaselineChangeList = {
      runId: 'run_1',
      items: [
        {
          runId: 'run_1',
          caseId: null,
          path: 'case_1-snapshots/home.png',
          change: 'added',
          sha256: 'a'.repeat(64),
          sizeBytes: 1024,
          mode: 'none',
          createdAt: '2026-11-11T02:00:00.000Z',
        },
      ],
    };
    expect(Object.keys(list).sort()).toEqual(['items', 'runId']);
    expect(Object.keys(list.items[0]!).sort()).toEqual([
      'caseId',
      'change',
      'createdAt',
      'mode',
      'path',
      'runId',
      'sha256',
      'sizeBytes',
    ]);
  });
});
