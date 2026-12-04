import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { compileCaseSnapshot } from '../index.ts';
import { V1_CORPUS } from './helpers/v1-corpus.ts';

interface GoldenEntry {
  name: string;
  specFileName: string | null;
  specSource: string | null;
  itemKeys: string[];
  warnings: string[];
  rowsCount: number;
  stepsCount: number;
}

/**
 * v1 黄金快照：golden/v1-spec.golden.json 由**改动前**的实现（git HEAD 的 specCompiler/expressions/types）
 * 编译同一份语料生成，因此本测试等价于「v1 编译输出逐字节零回归」的机器证明。
 *
 * 注意：golden 是**只读**契约，禁止为了让测试通过而改它；要改行为必须先改语料并说明影响面。
 */
const golden = JSON.parse(
  readFileSync(new URL('./golden/v1-spec.golden.json', import.meta.url), 'utf8'),
) as GoldenEntry[];

describe('compiler/golden · v1 语料逐字节零回归', () => {
  it('golden 与语料一一对应（顺序也一致）', () => {
    expect(golden.map((entry) => entry.name)).toEqual(V1_CORPUS.map((entry) => entry.name));
  });

  for (const [index, entry] of V1_CORPUS.entries()) {
    it(entry.name + ' · spec 文本与改动前逐字节一致', async () => {
      const expected = golden[index];
      expect(expected, '缺少 golden 条目：' + entry.name).toBeDefined();
      const result = await compileCaseSnapshot(
        entry.snapshot,
        entry.authSetup === undefined ? {} : { authSetup: entry.authSetup },
      );
      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.specFileName).toBe(expected?.specFileName);
      expect(result.specSource).toBe(expected?.specSource);
      expect(result.itemKeys).toEqual(expected?.itemKeys);
      expect(result.rowsCount).toBe(expected?.rowsCount);
      expect(result.stepsCount).toBe(expected?.stepsCount);
      expect(result.warnings.map((warning) => warning.code)).toEqual(expected?.warnings);
    });
  }

  it('css 兜底定位在 golden 里确实产生了 CSS_SELECTOR 告警', () => {
    const entry = golden.find((item) => item.name === '02-targets');
    expect(entry?.warnings).toContain('CSS_SELECTOR');
  });
});
