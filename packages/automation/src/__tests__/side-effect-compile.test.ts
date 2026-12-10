/**
 * P0-1 副作用断言编译单测（plan §5 N3 / §8）。
 *
 * 重点不是「有没有调 waitForRequest」，而是：
 * 1. 超时分支被转成**可读断言失败**（含 pattern、withinMs、实测观察），文案能被单测逐段断言；
 * 2. DOM 变化断言用 expect.poll 轮询 ariaSnapshot，超时文案带目标定位表达式与当前快照；
 * 3. 参数非法一律 INVALID_STEP 且不产出 spec（缺 pattern / 缺 withinMs / 缺 target / 越界）。
 */

import { describe, expect, it } from 'vitest';

import { compileCaseSnapshot } from '../index.ts';
import type { CaseSnapshot } from '../types.ts';

function snapshotWith(step: unknown, overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_side_effect',
    name: '副作用断言',
    mode: 'steps',
    code: null,
    tags: [],
    steps: [step],
    ...overrides,
  };
}

async function compileOne(step: unknown, overrides: Partial<CaseSnapshot> = {}) {
  const result = await compileCaseSnapshot(snapshotWith(step, overrides));
  return { result, source: result.specSource ?? '' };
}

const TEST_ID = { by: 'testId', testId: 'result-table' } as const;

describe('compiler/N3 网络副作用断言', () => {
  it('发射官方 page.waitForRequest，并在前后挂/摘请求记录器（不裸等）', async () => {
    const { result, source } = await compileOne({
      id: 's1',
      action: 'expectNetworkSideEffect',
      pattern: '**/api/search*',
      withinMs: 3000,
    });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(source).toContain('await page.waitForRequest("**/api/search*", { timeout: 3000 });');
    expect(source).toContain("page.on('request', sideEffectRecord);");
    expect(source).toContain("page.off('request', sideEffectRecord);");
    // 不是裸等待：不允许用 waitForTimeout 冒充
    expect(source).not.toContain('page.waitForTimeout');
    // 记录器最多留 5 条，避免长跑用例把内存拉满
    expect(source).toContain('sideEffectUrls.length < 5');
  });

  it('超时分支是可读断言失败：含 pattern、withinMs 与实测观察到的最近请求', async () => {
    const { source } = await compileOne({
      id: 's1',
      action: 'expectNetworkSideEffect',
      pattern: '**/api/search*',
      withinMs: 3000,
    });
    // 断言失败（expect(false, 原因).toBe(true)）而不是 throw 一句英文超时
    expect(source).toContain(".toBe(true)");
    expect(source).toContain('未观察到副作用：交互后 3000ms 内没有匹配');
    expect(source).toContain('最近观察到的请求');
    expect(source).toContain("sideEffectUrls.length === 0 ? '（无）' : sideEffectUrls.join('、')");
    // 原因里必须回显用户写的 pattern（String(...) 兼容 {{列}} 变量）
    expect(source).toContain('String("**/api/search*")');
  });

  it('pattern 支持 {{列}} 变量：编译成 String(row[...])，文案同样回显运行期值', async () => {
    const { result, source } = await compileOne(
      { id: 's1', action: 'expectNetworkSideEffect', pattern: '**/api/{{关键词}}*', withinMs: 1500 },
      { columns: ['关键词'], rows: [{ rowIndex: 0, data: { 关键词: '发票' } }] },
    );
    expect(result.errors).toEqual([]);
    // compileValueExpression 会把插值整体加括号（"..." + String(row[...]) + "..."）
    expect(source).toContain('await page.waitForRequest(("**/api/" + String(row["关键词"]) + "*"), { timeout: 1500 });');
    expect(source).toContain('String(("**/api/" + String(row["关键词"]) + "*"))');
  });
});

describe('compiler/N3 DOM 变化断言', () => {
  it('先取基线 ariaSnapshot，再用 expect.poll 轮询到变化', async () => {
    const { result, source } = await compileOne({
      id: 's1',
      action: 'expectDomMutation',
      target: TEST_ID,
      withinMs: 2000,
    });
    expect(result.errors).toEqual([]);
    expect(source).toContain('const mutationBaseline = await page.getByTestId("result-table").ariaSnapshot();');
    expect(source).toContain('.poll(async () => { mutationLatest = await page.getByTestId("result-table").ariaSnapshot();');
    expect(source).toContain('timeout: 2000');
    expect(source).not.toContain('page.waitForTimeout');
  });

  it('超时文案含目标定位表达式、withinMs 与当前快照片段', async () => {
    const { source } = await compileOne({
      id: 's1',
      action: 'expectDomMutation',
      target: TEST_ID,
      withinMs: 2000,
    });
    expect(source).toContain('未观察到 DOM 变化：');
    expect(source).toContain('"page.getByTestId(\\"result-table\\")"');
    expect(source).toContain(' 在 2000ms 内 ariaSnapshot 未变化');
    expect(source).toContain('当前快照片段');
    expect(source).toContain('String(mutationLatest).slice(0, 200)');
  });
});

describe('compiler/N3 副作用断言：非法参数不静默', () => {
  it('缺 pattern / 缺 withinMs / 缺 target / 越界 → INVALID_STEP 且不产出 spec', async () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['缺 pattern', { action: 'expectNetworkSideEffect', withinMs: 1000 }, 'steps[0].pattern'],
      ['缺 withinMs', { action: 'expectNetworkSideEffect', pattern: '**/x' }, 'steps[0].withinMs'],
      ['withinMs 负', { action: 'expectNetworkSideEffect', pattern: '**/x', withinMs: -5 }, 'steps[0].withinMs'],
      ['withinMs 越界', { action: 'expectDomMutation', target: TEST_ID, withinMs: 120001 }, 'steps[0].withinMs'],
      ['缺 target', { action: 'expectDomMutation', withinMs: 1000 }, 'steps[0].target'],
    ];
    for (const [label, step, path] of cases) {
      const { result, source } = await compileOne({ id: 's1', ...step });
      expect(result.ok, label).toBe(false);
      expect(result.errors[0]?.code, label).toBe('INVALID_STEP');
      expect(result.errors[0]?.path, label).toBe(path);
      expect(source, label).toBe('');
    }
  });

  it('withinMs 非数值 → INVALID_STEP（发射器不猜类型）', async () => {
    const { result } = await compileOne({ id: 's1', action: 'expectDomMutation', target: TEST_ID, withinMs: '2000' });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.message).toContain('必须是整数');
  });
});
