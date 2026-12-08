import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ENGINE_RUN_OPTIONS,
  buildTestCliArgs,
  resolveEngineRunOptions,
  selectionCliArgs,
} from '../index.ts';

const ALL = { mode: 'all', grep: null, since: null } as const;

describe('P1 §4.5 择跑 → 官方 CLI 参数（grep / changed 只有这两条产生参数）', () => {
  it('mode=grep → [--grep, <expr>]', () => {
    expect(selectionCliArgs({ mode: 'grep', grep: '@smoke', since: null })).toEqual(['--grep', '@smoke']);
  });

  it('mode=changed → --only-changed；带 since → --only-changed=<ref>（= 形式不会吞后面的 positional）', () => {
    expect(selectionCliArgs({ mode: 'changed', grep: null, since: null })).toEqual(['--only-changed']);
    expect(selectionCliArgs({ mode: 'changed', grep: null, since: 'origin/main' })).toEqual([
      '--only-changed=origin/main',
    ]);
  });

  it('all / lastFailed 不产生任何参数（子集由 apps/api 生成，引擎不读官方 last-run 缓存）', () => {
    expect(selectionCliArgs(ALL)).toEqual([]);
    expect(selectionCliArgs({ mode: 'lastFailed', grep: null, since: null })).toEqual([]);
  });

  it('缺省（未传 selection）与 P0 逐字一致：只有 test --config', () => {
    expect(buildTestCliArgs({ configPath: '/ws/playwright.config.ts', selection: ALL })).toEqual([
      'test',
      '--config',
      '/ws/playwright.config.ts',
    ]);
  });

  it('择跑参数排在 --config 之后（顺序固定，便于 diagnostics.command 断言）', () => {
    expect(
      buildTestCliArgs({
        configPath: 'C:/ws/playwright.config.ts',
        selection: { mode: 'grep', grep: 'a|b', since: null },
      }),
    ).toEqual(['test', '--config', 'C:/ws/playwright.config.ts', '--grep', 'a|b']);
  });

  it('grep 模式缺 grep → fail-closed 抛错（绝不发射 --grep undefined 把择跑跑成全量）', () => {
    expect(() => selectionCliArgs({ mode: 'grep', grep: null, since: null })).toThrow(/grep/);
  });
});

describe('P1 §4.5 options.selection 规范化（与 contracts 同口径，非法即拒）', () => {
  it('缺省 = 全量：{mode:all, grep:null, since:null}', () => {
    expect(resolveEngineRunOptions(undefined).selection).toEqual(ALL);
    expect(resolveEngineRunOptions({}).selection).toEqual(ALL);
    expect(DEFAULT_ENGINE_RUN_OPTIONS.selection).toEqual(ALL);
  });

  it('合法值原样收下（未传的字段收敛成 null）', () => {
    expect(resolveEngineRunOptions({ selection: { mode: 'grep', grep: '@smoke' } }).selection).toEqual({
      mode: 'grep',
      grep: '@smoke',
      since: null,
    });
    expect(resolveEngineRunOptions({ selection: { mode: 'changed', since: 'HEAD~1' } }).selection).toEqual({
      mode: 'changed',
      grep: null,
      since: 'HEAD~1',
    });
    expect(resolveEngineRunOptions({ selection: { mode: 'changed' } }).selection).toEqual({
      mode: 'changed',
      grep: null,
      since: null,
    });
    expect(resolveEngineRunOptions({ selection: { mode: 'lastFailed' } }).selection).toEqual({
      mode: 'lastFailed',
      grep: null,
      since: null,
    });
  });

  it('非法组合一律拒收（传了不生效等于骗人）', () => {
    const rejected: unknown[] = [
      { mode: 'grep' }, // grep 模式必须给 grep
      { mode: 'all', grep: '@smoke' }, // 非 grep 模式带 grep
      { mode: 'lastFailed', grep: '@smoke' },
      { mode: 'grep', grep: 'x', since: 'HEAD' }, // since 只属于 changed
      { mode: 'all', since: 'HEAD' },
      { mode: 'last-failed' }, // 模式拼写错误
      { mode: 'grep', grep: '' }, // 空表达式
      { mode: 'grep', grep: 'x', extra: 1 }, // strict：未知键
      'grep',
    ];
    for (const selection of rejected) {
      expect(
        () => resolveEngineRunOptions({ selection: selection as never }),
        JSON.stringify(selection),
      ).toThrow(/selection/);
    }
  });

  it('mergeBlobDirs：绝对路径、去重、缺省空（相对路径/非数组拒收）', () => {
    expect(resolveEngineRunOptions({}).mergeBlobDirs).toEqual([]);
    expect(DEFAULT_ENGINE_RUN_OPTIONS.mergeBlobDirs).toEqual([]);
    expect(
      resolveEngineRunOptions({ mergeBlobDirs: ['/tmp/shard-1', '/tmp/shard-1', '/tmp/shard-2'] }).mergeBlobDirs,
    ).toEqual(['/tmp/shard-1', '/tmp/shard-2']);
    expect(() => resolveEngineRunOptions({ mergeBlobDirs: ['relative/dir'] })).toThrow(/mergeBlobDirs/);
    expect(() => resolveEngineRunOptions({ mergeBlobDirs: 'x' as never })).toThrow(/mergeBlobDirs/);
    expect(() => resolveEngineRunOptions({ mergeBlobDirs: [1] as never })).toThrow(/mergeBlobDirs/);
  });
});
