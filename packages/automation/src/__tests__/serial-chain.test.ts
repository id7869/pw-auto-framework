import { describe, expect, it } from 'vitest';

import {
  collectSemanticChain,
  compileCaseSnapshot,
  resolveSerialChain,
  type CaseSnapshot,
  type SemanticSnapshot,
} from '../index.ts';

function snapshot(overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_serial',
    name: '串行流水线',
    mode: 'steps',
    steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_outer' }],
    code: null,
    tags: [],
    ...overrides,
  };
}

const innerSemantic: SemanticSnapshot = {
  id: 'sem_inner',
  name: '内层',
  version: 1,
  steps: [{ id: 'i1', action: 'goto', url: 'http://127.0.0.1:1/inner' }],
};

const outerSemantic: SemanticSnapshot = {
  id: 'sem_outer',
  name: '外层',
  version: 2,
  steps: [
    { id: 'o1', action: 'goto', url: 'http://127.0.0.1:1/outer' },
    { id: 'o2', action: 'semantic', semanticId: 'sem_inner' },
  ],
};

const semantics = [innerSemantic, outerSemantic];

describe('P1 §4.7 serial 沿语义引用链继承（整链串行）', () => {
  it('serial 用例引用 semantic 链 → 整链只有一处 serial configure，链上步骤都在该作用域内', async () => {
    const result = await compileCaseSnapshot(snapshot({ serial: true, semantics }));
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    // 链路随编译结果固化：父在前、子在后，重复引用只记一次
    expect(result.serial).toEqual({
      enabled: true,
      semanticChain: ['sem_outer', 'sem_inner'],
      source: 'case',
    });

    const lines = (result.specSource ?? '').split('\n');
    expect(lines.filter((line) => line.includes('.describe.configure('))).toEqual([
      "  test.describe.configure({ mode: 'serial' });",
    ]);
    // 整链只有一个 describe 作用域：语义展开绝不另起 describe（否则串行语义会被切断）
    expect(lines.filter((line) => /(^|\s)test\.describe\(/.test(line))).toHaveLength(1);
    const configureIndex = lines.findIndex((line) => line.includes('.describe.configure('));
    const outerIndex = lines.findIndex((line) => line.includes('业务语义 外层'));
    const innerIndex = lines.findIndex((line) => line.includes('业务语义 内层'));
    expect(configureIndex).toBeGreaterThanOrEqual(0);
    expect(outerIndex).toBeGreaterThan(configureIndex);
    expect(innerIndex).toBeGreaterThan(outerIndex);
  });

  it('config.serial → 同样整链串行，source=config', async () => {
    const result = await compileCaseSnapshot(snapshot({ config: { serial: true }, semantics }));
    expect(result.serial).toEqual({
      enabled: true,
      semanticChain: ['sem_outer', 'sem_inner'],
      source: 'config',
    });
    expect(result.specSource).toContain("  test.describe.configure({ mode: 'serial' });");
  });

  it('非 serial 用例引用同一条链 → 不发射 configure，但链路仍固化（enabled=false）', async () => {
    const result = await compileCaseSnapshot(snapshot({ semantics }));
    expect(result.serial).toEqual({
      enabled: false,
      semanticChain: ['sem_outer', 'sem_inner'],
      source: null,
    });
    expect(result.specSource).not.toContain('describe.configure');
  });

  it('链上有语义自引用环：链收集不挂死，编译期仍报 SEMANTIC_CYCLE', async () => {
    const cycleA: SemanticSnapshot = {
      id: 'sem_a',
      name: 'A',
      version: 1,
      steps: [{ id: 'a1', action: 'semantic', semanticId: 'sem_b' }],
    };
    const cycleB: SemanticSnapshot = {
      id: 'sem_b',
      name: 'B',
      version: 1,
      steps: [{ id: 'b1', action: 'semantic', semanticId: 'sem_a' }],
    };
    const registry = new Map<string, SemanticSnapshot>([
      ['sem_a', cycleA],
      ['sem_b', cycleB],
    ]);
    expect(collectSemanticChain([{ action: 'semantic', semanticId: 'sem_a' }], registry)).toEqual([
      'sem_a',
      'sem_b',
    ]);
    const result = await compileCaseSnapshot(
      snapshot({
        serial: true,
        semantics: [cycleA, cycleB],
        steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_a' }],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.code)).toContain('SEMANTIC_CYCLE');
  });

  it('resolveSerialChain 直接用法：无参/非串行/顶层串行', () => {
    expect(resolveSerialChain({})).toEqual({ enabled: false, semanticChain: [], source: null });
    expect(resolveSerialChain({ serial: true })).toEqual({
      enabled: true,
      semanticChain: [],
      source: 'case',
    });
    expect(resolveSerialChain({ serial: false, config: { serial: true } })).toEqual({
      enabled: true,
      semanticChain: [],
      source: 'config',
    });
  });

  it('code 模式没有步骤语义链 → 不发射 serial 信息（零回归）', async () => {
    const result = await compileCaseSnapshot(
      snapshot({
        mode: 'code',
        code: "import { test } from '@playwright/test';\ntest('x', async () => {});\n",
        steps: [],
        serial: true,
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.serial).toBeUndefined();
  });
});
