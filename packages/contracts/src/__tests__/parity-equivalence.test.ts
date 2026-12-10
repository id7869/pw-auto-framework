/**
 * N0 对齐口径与等价性单测（plan §5 N0 / §7 对齐门禁 / 附录 B 第 5–6 条）。
 *
 * 覆盖五件事：
 * 1. equivalence 词表（exact / partial / tool-only / none）与「kind ↔ equivalence」一致性；
 * 2. 强制标注：partial / tool-only 必须有非空中文 why，code-only 必须有 fallbackClass + why，
 *    policy-excluded 保留中文 reason —— 且 code-only **全量逐条**满足（不允许默认值兜底）；
 * 3. 双指标：归类率与可声明化覆盖率并列产出，分子/分母可复算；
 * 4. 反证：把一条 step 改成 partial / 坏载体，**归类率仍是 100%**，但可声明化覆盖率必须跌破 100%
 *    —— 这正是案例 E（单一归类率掩盖坐标点击缺口）的机器证明；
 * 5. 邻域 lint 正例 / 反例，违规项能定位到「类名 + 成员名」。
 */

import { describe, expect, it } from 'vitest';
import {
  ACTION_META,
  EQUIVALENCE_KINDS,
  FALLBACK_CLASSES,
  FALLBACK_CLASS_LABELS,
  OFFICIAL_PARITY,
  PARITY_KINDS,
  STRUCTURED_PARITY_KINDS,
  collectDeclarableStats,
  computeParity,
  isCarrierCompilable,
  isStructuredParityKind,
  lintParityNeighborhoods,
  type ParityEntry,
  type PartialParityMap,
} from '../index.ts';

/** 深拷贝对齐表并替换一条映射（反证用；只改一条，其余保持真实） */
function shadowWith(className: string, member: string, entry: ParityEntry): PartialParityMap {
  const clone = JSON.parse(JSON.stringify(OFFICIAL_PARITY)) as Record<string, Record<string, ParityEntry>>;
  const table = clone[className];
  if (table === undefined) throw new Error('影子表构造失败：' + className + ' 不在对齐表里');
  table[member] = entry;
  return clone as unknown as PartialParityMap;
}

interface Row {
  at: string;
  entry: ParityEntry;
}

/** 全量遍历映射表（类名.成员 → 条目） */
function allRows(map: PartialParityMap = OFFICIAL_PARITY): Row[] {
  const rows: Row[] = [];
  for (const [className, table] of Object.entries(map as Record<string, Record<string, ParityEntry>>)) {
    for (const [member, entry] of Object.entries(table)) rows.push({ at: className + '.' + member, entry });
  }
  return rows;
}

describe('contracts/parity N0：等价性词表与 kind 一致性', () => {
  it('EQUIVALENCE_KINDS 恰好是 exact / partial / tool-only / none（顺序即报表顺序）', () => {
    expect([...EQUIVALENCE_KINDS]).toEqual(['exact', 'partial', 'tool-only', 'none']);
    expect(new Set(EQUIVALENCE_KINDS).size).toBe(4);
  });

  it('fallbackClass 词表 = 7 类不可声明化 + notApplicable，且都有中文标签', () => {
    expect([...FALLBACK_CLASSES]).toEqual([
      'any-js',
      'runtime-control-flow',
      'custom-fixture',
      'polling-assertion',
      'har-rewrite',
      'server-orchestration',
      'visual-coordinate',
      'notApplicable',
    ]);
    for (const value of FALLBACK_CLASSES) {
      const label = FALLBACK_CLASS_LABELS[value];
      expect(typeof label, value).toBe('string');
      expect(label.trim().length, value).toBeGreaterThan(0);
      // 中文标签（避免报表里出现裸英文枚举）
      expect(label, value).toMatch(/[\u4e00-\u9fa5]/);
    }
  });

  it('kind ↔ equivalence 一致：结构化=exact/partial，mcp/cli=tool-only，code-only/policy-excluded=none', () => {
    const problems: string[] = [];
    for (const { at, entry } of allRows()) {
      if (!PARITY_KINDS.includes(entry.kind)) problems.push(at + ' 的 kind 非法：' + entry.kind);
      const allowed = isStructuredParityKind(entry.kind)
        ? ['exact', 'partial']
        : entry.kind === 'mcp' || entry.kind === 'cli'
          ? ['tool-only']
          : ['none'];
      if (!allowed.includes(entry.equivalence)) {
        problems.push(at + ' 的 equivalence=' + entry.equivalence + ' 与 kind=' + entry.kind + ' 不匹配（应为 ' + allowed.join('|') + '）');
      }
    }
    expect(problems).toEqual([]);
  });

  it('partial / tool-only 必填非空中文 why；policy-excluded 保留中文 reason', () => {
    const problems: string[] = [];
    for (const { at, entry } of allRows()) {
      if (entry.equivalence === 'partial' || entry.equivalence === 'tool-only') {
        const why = entry.why;
        if (typeof why !== 'string' || why.trim() === '') problems.push(at + ' 缺少 why');
        else if (!/[\u4e00-\u9fa5]/.test(why)) problems.push(at + ' 的 why 必须是中文说明');
      }
      if (entry.kind === 'policy-excluded') {
        if (typeof entry.reason !== 'string' || entry.reason.trim() === '') problems.push(at + ' 缺少中文 reason');
      }
    }
    expect(problems).toEqual([]);
    // 反向自检：表里确实存在 tool-only（mcp/cli）条目，否则上面的断言会空转
    const toolOnly = allRows().filter((row) => row.entry.equivalence === 'tool-only');
    expect(toolOnly.length).toBeGreaterThan(0);
  });
});

describe('contracts/parity N0：code-only 全量逐条标注（附录 B 第 6 条）', () => {
  const codeOnlyRows = allRows().filter((row) => row.entry.kind === 'code-only');

  it('每条 code-only 都有 fallbackClass（词表内）与非空中文 why —— 没有默认值兜底', () => {
    const problems: string[] = [];
    for (const { at, entry } of codeOnlyRows) {
      if (entry.kind !== 'code-only') continue;
      if (!(FALLBACK_CLASSES as readonly string[]).includes(entry.fallbackClass)) {
        problems.push(at + ' 的 fallbackClass 非法：' + String(entry.fallbackClass));
      }
      if (typeof entry.why !== 'string' || entry.why.trim() === '') problems.push(at + ' 缺少 why');
      else if (!/[\u4e00-\u9fa5]/.test(entry.why)) problems.push(at + ' 的 why 必须是中文说明');
      if (entry.value !== '') problems.push(at + ' 的 code-only 不应带承载值');
    }
    expect(problems).toEqual([]);
  });

  it('181 条 code-only 全量在册（plan 的 186 条里已有 5 条在 P0-1a 迁成 step）', () => {
    // 逐条留痕：数字变了必须同步论文档口径，避免「悄悄少审几条」。
    expect(codeOnlyRows.length).toBe(181);
    const byClass = new Map<string, number>();
    for (const { at, entry } of codeOnlyRows) {
      if (entry.kind !== 'code-only') continue;
      byClass.set(entry.fallbackClass, (byClass.get(entry.fallbackClass) ?? 0) + 1);
      expect(at.length).toBeGreaterThan(0);
    }
    // 每个用到的 fallbackClass 都在词表里（统计口径自洽）
    for (const key of byClass.keys()) expect(FALLBACK_CLASSES as readonly string[]).toContain(key);
    // 7 类 + notApplicable 的分布必须覆盖到「至少 4 类」，否则说明分类退化成大一统
    expect(byClass.size).toBeGreaterThanOrEqual(4);
  });

  it('分类抽查：关键条目落在正确的 fallbackClass（7 类各自的代表）', () => {
    const samples: Array<[string, string]> = [
      ['Page.evaluate', 'any-js'],
      ['Page.routeFromHAR', 'har-rewrite'],
      ['Browser.newBrowserCDPSession', 'any-js'],
      ['TestType.extend', 'custom-fixture'],
      ['TestArgs.page', 'custom-fixture'],
      ['TestType.beforeEach', 'server-orchestration'],
      ['TestType.abort', 'runtime-control-flow'],
      ['Page.on', 'notApplicable'],
    ];
    const table = OFFICIAL_PARITY as unknown as Record<string, Record<string, ParityEntry>>;
    const found: string[] = [];
    for (const [at, fallbackClass] of samples) {
      const [className, member] = at.split('.') as [string, string];
      const entry = table[className]?.[member];
      if (entry === undefined || entry.kind !== 'code-only') {
        found.push(at + ' 不是 code-only');
        continue;
      }
      if (entry.fallbackClass !== fallbackClass) {
        found.push(at + ' 的 fallbackClass 应为 ' + fallbackClass + '，实际 ' + entry.fallbackClass);
      }
    }
    expect(found).toEqual([]);
  });
});

describe('contracts/parity N0：双指标（归类率 + 可声明化覆盖率）', () => {
  it('computeParity 同时产出两个指标，且分子/分母可复算', () => {
    const report = computeParity();
    expect(report.classificationRate).toBe(100);
    expect(report.declarableCoverageRate).toBe(100);
    // coverage 是 classificationRate 的历史别名，两者恒等
    expect(report.coverage).toBe(report.classificationRate);
    const { declarableMembers, exactDeclarableMembers, brokenCarriers } = report.declarable;
    expect(declarableMembers).toBeGreaterThan(0);
    expect(exactDeclarableMembers).toBe(declarableMembers);
    expect(brokenCarriers).toEqual([]);
    // 分母只数结构化面（step/target/runOption/caseConfig），与 kind 计数自洽
    const structured = allRows().filter((row) => isStructuredParityKind(row.entry.kind)).length;
    expect(declarableMembers).toBe(structured);
    // 复算：分子/分母 * 100 四舍五入到两位
    expect(report.declarableCoverageRate).toBe(Math.round((exactDeclarableMembers / declarableMembers) * 10000) / 100);
  });

  it('exact 必须有参数映射：每个 step 载体都能在 ACTION_META 里找到字段表与官方签名', () => {
    const table = OFFICIAL_PARITY as unknown as Record<string, Record<string, ParityEntry>>;
    const problems: string[] = [];
    void table;
    for (const { at, entry } of allRows()) {
      if (entry.kind !== 'step') continue;
      const meta = (ACTION_META as Record<string, { official?: string; fields?: readonly unknown[] } | undefined>)[
        entry.value
      ];
      if (meta === undefined) {
        problems.push(at + ' 的载体 ' + entry.value + ' 不在 ACTION_META 里（没有参数映射）');
        continue;
      }
      if (typeof meta.official !== 'string' || meta.official.trim() === '') {
        problems.push(at + ' 的载体 ' + entry.value + ' 缺少官方签名');
      }
    }
    expect(problems).toEqual([]);
  });

  it('STRUCTURED_PARITY_KINDS 与可声明化口径一致（四种结构化面）', () => {
    expect([...STRUCTURED_PARITY_KINDS]).toEqual(['step', 'target', 'runOption', 'caseConfig']);
    expect(collectDeclarableStats().declarableMembers).toBe(computeParity().declarable.declarableMembers);
  });

  it('反证（案例 E 回放）：把一条 step 改成 partial，归类率仍 100% 但可声明化覆盖率跌破 100%', () => {
    const shadow = shadowWith('Mouse', 'click', {
      kind: 'step',
      value: 'mouseClick',
      equivalence: 'partial',
      why: '反证用：模拟「归了类但只等价一部分」的成员',
    });
    const report = computeParity(shadow);
    expect(report.classificationRate).toBe(100);
    expect(report.declarableCoverageRate).toBeLessThan(100);
    expect(report.declarable.exactDeclarableMembers).toBe(report.declarable.declarableMembers - 1);
  });

  it('反证：承载值不可编译（指向不存在的动作）→ 进 brokenCarriers 且覆盖率跌破 100%', () => {
    const shadow = shadowWith('Mouse', 'click', {
      kind: 'step',
      value: 'notARealAction' as never,
      equivalence: 'exact',
    });
    const report = computeParity(shadow);
    expect(report.classificationRate).toBe(100);
    expect(report.declarableCoverageRate).toBeLessThan(100);
    expect(report.declarable.brokenCarriers).toEqual([{ class: 'Mouse', member: 'click' }]);
  });

  it('isCarrierCompilable 只对结构化承载且值在词表里为真', () => {
    expect(isCarrierCompilable({ kind: 'step', value: 'mouseClick', equivalence: 'exact' })).toBe(true);
    expect(isCarrierCompilable({ kind: 'step', value: 'nope' as never, equivalence: 'exact' })).toBe(false);
    expect(isCarrierCompilable({ kind: 'code-only', value: '', equivalence: 'none', fallbackClass: 'any-js', why: 'x' })).toBe(
      false,
    );
    expect(
      isCarrierCompilable({ kind: 'mcp', value: 'browser_close', equivalence: 'tool-only', why: 'x' }),
    ).toBe(false);
  });
});

describe('contracts/parity N0：邻域 lint（防兄弟成员被掩盖）', () => {
  it('正例：当前对齐表零违规', () => {
    expect(lintParityNeighborhoods()).toEqual([]);
    expect(computeParity().neighborhoodViolations).toEqual([]);
  });

  it('反例：同族已有 step 时，code-only 缺 why → 报违规并点名类名 + 成员名', () => {
    const shadow = shadowWith('Page', 'content', {
      kind: 'code-only',
      value: '',
      equivalence: 'none',
      fallbackClass: 'notApplicable',
      why: '   ',
    });
    const violations = lintParityNeighborhoods(shadow);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.class).toBe('Page');
    expect(violations[0]?.member).toBe('content');
    expect(violations[0]?.kind).toBe('code-only');
    expect(violations[0]?.message).toContain('Page.content');
    // computeParity 也把违规透出（门禁口径一致）
    expect(computeParity(shadow).neighborhoodViolations).toHaveLength(1);
  });

  it('反例：同族的 mcp 承载缺 why 也报（工具面不是免检通道）', () => {
    const shadow = shadowWith('Page', 'consoleMessages', {
      kind: 'mcp',
      value: 'browser_console_messages',
      equivalence: 'tool-only',
      why: '',
    });
    const violations = lintParityNeighborhoods(shadow);
    expect(violations.map((item) => item.member)).toEqual(['consoleMessages']);
  });

  it('不误报：族内没有 step 承载时，不要求 code-only 写 why（如 TestArgs）', () => {
    const shadow = shadowWith('TestArgs', 'page', {
      kind: 'code-only',
      value: '',
      equivalence: 'none',
      fallbackClass: 'custom-fixture',
      why: '',
    });
    expect(lintParityNeighborhoods(shadow)).toEqual([]);
  });
});
