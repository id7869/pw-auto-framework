import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildPlaywrightConfig, shouldEmitBlobReport } from '../index.ts';
import { DEFAULT_ENGINE_RUN_OPTIONS, resolveEngineRunOptions, type ResolvedEngineRunOptions } from '../types.ts';

const BASE_INPUT = {
  workspaceDir: '/ws',
  specsDir: '/ws/specs',
  outputDir: '/ws/test-results',
  reportPath: '/ws/report.json',
};

function options(overrides: Partial<ResolvedEngineRunOptions> = {}): ResolvedEngineRunOptions {
  return { ...DEFAULT_ENGINE_RUN_OPTIONS, ...overrides };
}

function evaluateConfig(content: string): Record<string, unknown> {
  const body = content
    .replace("import { defineConfig } from '@playwright/test';", '')
    .replace('export default defineConfig(', 'return defineConfig(');
  const factory = new Function('defineConfig', body) as (fn: (config: unknown) => unknown) => Record<string, unknown>;
  return factory((config) => config);
}

describe('runner/config · v3 expect 全量透传', () => {
  it('timeout + toHaveScreenshot + toMatchAriaSnapshot 全部落进官方 expect（键排序固定）', () => {
    const content = buildPlaywrightConfig({
      ...BASE_INPUT,
      options: options({
        expect: {
          timeoutMs: 12_000,
          toHaveScreenshot: { threshold: 0.2, maxDiffPixels: 12, animations: 'disabled' },
          toMatchAriaSnapshot: { timeoutMs: 3000 },
        },
      }),
    }).content;
    expect(content).toContain(
      '  expect: { timeout: 12000, toHaveScreenshot: { animations: "disabled", maxDiffPixels: 12, threshold: 0.2 }, toMatchAriaSnapshot: { timeout: 3000 } },',
    );
    const config = evaluateConfig(content);
    expect(config['expect']).toEqual({
      timeout: 12_000,
      toHaveScreenshot: { animations: 'disabled', maxDiffPixels: 12, threshold: 0.2 },
      toMatchAriaSnapshot: { timeout: 3000 },
    });
  });

  it('同一输入两次生成逐字节一致；expect 键插入顺序不影响输出（确定性）', () => {
    const first = buildPlaywrightConfig({
      ...BASE_INPUT,
      options: options({ expect: { timeoutMs: 6000, toHaveScreenshot: { threshold: 0.1, maxDiffPixels: 3 } } }),
    }).content;
    const second = buildPlaywrightConfig({
      ...BASE_INPUT,
      options: options({ expect: { toHaveScreenshot: { maxDiffPixels: 3, threshold: 0.1 }, timeoutMs: 6000 } }),
    }).content;
    expect(first).toBe(second);
  });

  it('缺省 expect 只发射 timeout（与 v2 逐字节一致，不产生多余键）', () => {
    const content = buildPlaywrightConfig({ ...BASE_INPUT, options: options() }).content;
    expect(content).toContain('  expect: { timeout: 5000 },');
    expect(content).not.toContain('toHaveScreenshot');
    expect(content).not.toContain('toMatchAriaSnapshot');
  });
});

describe('runner/config · v3 快照基线与 blob reporter', () => {
  it('snapshotPathTemplate / updateSnapshots 按官方键名发射，并可被官方 config 结构接受', () => {
    const content = buildPlaywrightConfig({
      ...BASE_INPUT,
      options: options({
        snapshotPathTemplate: '{testDir}/__snapshots__/{testFilePath}/{arg}{ext}',
        updateSnapshots: 'all',
      }),
    }).content;
    expect(content).toContain('  snapshotPathTemplate: "{testDir}/__snapshots__/{testFilePath}/{arg}{ext}",');
    expect(content).toContain('  updateSnapshots: "all",');
    const config = evaluateConfig(content);
    expect(config['snapshotPathTemplate']).toBe('{testDir}/__snapshots__/{testFilePath}/{arg}{ext}');
    expect(config['updateSnapshots']).toBe('all');
  });

  it('缺省（none + null）不发射这两行', () => {
    const content = buildPlaywrightConfig({ ...BASE_INPUT, options: options() }).content;
    expect(content).not.toContain('snapshotPathTemplate');
    expect(content).not.toContain('updateSnapshots');
  });

  it('blob reporter 与 json 并存（json 永远第一），缺省不发射', () => {
    const withBlob = buildPlaywrightConfig({
      ...BASE_INPUT,
      blobReportDir: '/ws/blob-report',
      options: options(),
    }).content;
    expect(withBlob).toContain(
      '  reporter: [[\'json\', { outputFile: "/ws/report.json" }], [\'blob\', { outputDir: "/ws/blob-report" }]],',
    );
    const reporter = evaluateConfig(withBlob)['reporter'] as unknown[][];
    expect(reporter.map((entry) => entry[0])).toEqual(['json', 'blob']);
    const withoutBlob = buildPlaywrightConfig({ ...BASE_INPUT, options: options() }).content;
    expect(withoutBlob).not.toContain('blob');
  });
});

describe('types · v3 运行选项解析', () => {
  it('expect / updateSnapshots / snapshotPathTemplate / evidence 全量解析', () => {
    const resolved = resolveEngineRunOptions({
      expect: {
        timeoutMs: 9000,
        toHaveScreenshot: {
          maxDiffPixels: 0,
          maxDiffPixelRatio: 0,
          threshold: 1,
          animations: 'allow',
          caret: 'initial',
          scale: 'device',
          stylePath: '/ws/overrides.css',
        },
        toMatchAriaSnapshot: { timeoutMs: 0 },
      },
      updateSnapshots: 'missing',
      snapshotPathTemplate: '{testDir}/{arg}{ext}',
      evidence: false,
    });
    expect(resolved.expect).toEqual({
      timeoutMs: 9000,
      toHaveScreenshot: {
        maxDiffPixels: 0,
        maxDiffPixelRatio: 0,
        threshold: 1,
        animations: 'allow',
        caret: 'initial',
        scale: 'device',
        stylePath: '/ws/overrides.css',
      },
      toMatchAriaSnapshot: { timeoutMs: 0 },
    });
    expect(resolved.updateSnapshots).toBe('missing');
    expect(resolved.snapshotPathTemplate).toBe('{testDir}/{arg}{ext}');
    expect(resolved.evidence).toBe(false);
  });

  it('缺省：updateSnapshots=none / snapshotPathTemplate=null / evidence=true', () => {
    const resolved = resolveEngineRunOptions();
    expect(resolved.updateSnapshots).toBe('none');
    expect(resolved.snapshotPathTemplate).toBeNull();
    expect(resolved.evidence).toBe(true);
  });

  it('非法 expect 键 / 越界容差 / 非法枚举 一律拒绝（配置错误不静默穿透）', () => {
    expect(() => resolveEngineRunOptions({ expect: { unknownKey: 1 } as never })).toThrow(/不是官方 config.expect 支持的配置项/);
    expect(() => resolveEngineRunOptions({ expect: { toHaveScreenshot: { maxDiffPixels: 100_001 } } })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ expect: { toHaveScreenshot: { maxDiffPixelRatio: 1.5 } } })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ expect: { toHaveScreenshot: { animations: 'nope' } } as never })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ expect: { toMatchAriaSnapshot: { unknown: 1 } } as never })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ updateSnapshots: 'always' as never })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ snapshotPathTemplate: '   ' })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ evidence: 'yes' as never })).toThrow(RangeError);
  });

  it('configPath 仍是 <workspaceDir>/playwright.config.ts', () => {
    expect(buildPlaywrightConfig({ ...BASE_INPUT, options: options() }).configPath).toBe(
      path.join('/ws', 'playwright.config.ts'),
    );
  });
});

describe('types · t8-F3：数值不再被 Math.floor 静默截断', () => {
  it('非整数一律报错（与 contracts 的 .int() 同口径）', () => {
    expect(() => resolveEngineRunOptions({ timeoutMs: 1.5 })).toThrow(/必须是整数/);
    expect(() => resolveEngineRunOptions({ caseTimeoutMs: 60_000.5 })).toThrow(/必须是整数/);
    expect(() => resolveEngineRunOptions({ expect: { timeoutMs: 5000.5 } })).toThrow(/必须是整数/);
    expect(() => resolveEngineRunOptions({ expect: { toHaveScreenshot: { maxDiffPixels: 1.5 } } })).toThrow(/必须是整数/);
    expect(() => resolveEngineRunOptions({ expect: { toMatchAriaSnapshot: { timeoutMs: 900.5 } } })).toThrow(/必须是整数/);
  });

  it('负数 / 字符串 / NaN 同样报错，绝不"截断后放行"', () => {
    expect(() => resolveEngineRunOptions({ retries: -0.1 })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ workers: -0.5 })).toThrow(RangeError);
    expect(() => resolveEngineRunOptions({ timeoutMs: '3' as never })).toThrow(/必须是数字/);
    expect(() => resolveEngineRunOptions({ retries: Number.NaN })).toThrow(/必须是数字/);
    expect(() => resolveEngineRunOptions({ expect: { toHaveScreenshot: { maxDiffPixels: 3.0001 } } })).toThrow(/必须是整数/);
  });

  it('整数（含边界）仍正常通过', () => {
    const resolved = resolveEngineRunOptions({ timeoutMs: 600_000, retries: 5, expect: { toHaveScreenshot: { maxDiffPixels: 0 } } });
    expect(resolved.timeoutMs).toBe(600_000);
    expect(resolved.retries).toBe(5);
    expect(resolved.expect.toHaveScreenshot?.maxDiffPixels).toBe(0);
  });
});

describe('runner/config · t8-F6：blob reporter 只在分片或显式要求时开启', () => {
  it('单项目（无 shard）→ 不开启；shard.total=1 → 不开启；shard.total>1 → 开启', () => {
    expect(shouldEmitBlobReport(options())).toBe(false);
    expect(shouldEmitBlobReport(options({ blobReport: null, shard: { current: 1, total: 1 } }))).toBe(false);
    expect(shouldEmitBlobReport(options({ blobReport: null, shard: { current: 1, total: 2 } }))).toBe(true);
    expect(shouldEmitBlobReport(options({ blobReport: null, shard: { current: 2, total: 4 } }))).toBe(true);
  });

  it('显式开关优先：blobReport=true 强制开（即使不分片），false 强制关（即使分片）', () => {
    expect(shouldEmitBlobReport(options({ blobReport: true }))).toBe(true);
    expect(shouldEmitBlobReport(options({ blobReport: false, shard: { current: 1, total: 4 } }))).toBe(false);
  });

  it('resolveEngineRunOptions：blobReport 缺省 null，显式布尔透传，非布尔拒绝', () => {
    expect(resolveEngineRunOptions().blobReport).toBeNull();
    expect(resolveEngineRunOptions({ blobReport: true }).blobReport).toBe(true);
    expect(resolveEngineRunOptions({ blobReport: false }).blobReport).toBe(false);
    expect(() => resolveEngineRunOptions({ blobReport: 'yes' as never })).toThrow(RangeError);
  });

  it('单项目 run 的生成 config 不含 blob（与 v2 逐字节一致），分片 run 才发射 blob reporter', () => {
    const single = buildPlaywrightConfig({
      ...BASE_INPUT,
      options: options({ blobReport: null, shard: null }),
      ...(shouldEmitBlobReport(options()) ? { blobReportDir: '/ws/blob-report' } : {}),
    }).content;
    expect(single).not.toContain('blob');
    expect(single).toContain('  reporter: [[\'json\', { outputFile: "/ws/report.json" }]],');

    const shardedOptions = options({ blobReport: null, shard: { current: 1, total: 2 } });
    const sharded = buildPlaywrightConfig({
      ...BASE_INPUT,
      options: shardedOptions,
      ...(shouldEmitBlobReport(shardedOptions) ? { blobReportDir: '/ws/blob-report' } : {}),
    }).content;
    expect(sharded).toContain("['blob', { outputDir: \"/ws/blob-report\" }]");
    expect(sharded).toContain('  shard: { current: 1, total: 2 },');
  });
});
