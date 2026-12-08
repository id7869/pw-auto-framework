/**
 * 官方 test CLI 参数拼装（plan §4.5 择跑）。
 *
 * 纪律：
 * - 只有 grep / changed 两种择跑模式产生 CLI 参数；all / lastFailed 一律**不产生**
 *   （lastFailed 的「哪些用例要跑」由 apps/api 生成子集，引擎不猜、不读官方 last-run 缓存）；
 * - 参数顺序固定（test → --config → 择跑），便于 diagnostics.command 断言与现场复现；
 * - 官方实据（@playwright/test 1.65）：`-g, --grep <grep>` 与 `--only-changed [ref]`。
 *   ref 用 `--only-changed=<ref>` 形式：commander 对可选值选项不会吃掉后面的 positional 过滤项。
 */

import type { ResolvedSelection } from '../types.ts';

/** 择跑 → 官方 test CLI 参数（空数组 = 不择跑，行为与 P0 逐字节一致）。 */
export function selectionCliArgs(selection: ResolvedSelection): string[] {
  switch (selection.mode) {
    case 'grep': {
      // contracts 的 selectionSchema 已保证 mode=grep 时 grep 非空；这里再 fail-closed 一次：
      // 宁可抛错，也绝不发射 `--grep undefined` 把一次择跑跑成全量。
      if (selection.grep === null) throw new Error('selection.mode=grep 时 grep 不能为空');
      return ['--grep', selection.grep];
    }
    case 'changed':
      // 官方 --only-changed [ref]：给了基线引用就带上，没给 = 只看未提交改动（官方缺省语义）。
      return selection.since === null ? ['--only-changed'] : ['--only-changed=' + selection.since];
    case 'all':
    case 'lastFailed':
      return [];
  }
}

export interface TestCliArgsInput {
  /** 生成的 playwright.config.ts 绝对路径 */
  configPath: string;
  selection: ResolvedSelection;
}

/** 官方 test argv（不含 node 可执行文件）：['test', '--config', <cfg>, ...择跑参数]。 */
export function buildTestCliArgs(input: TestCliArgsInput): string[] {
  return ['test', '--config', input.configPath, ...selectionCliArgs(input.selection)];
}
