/**
 * v2 定位器 AST 单测：v1 八族逐字节兼容、role 状态、xpath/page/frame、pipeline 合法与非法组合。
 */
import { describe, expect, it } from 'vitest';
import {
  PIPELINE_MAX_DEPTH,
  PIPELINE_MAX_OPS,
  TARGET_BY,
  TARGET_BY_V1,
  describeTarget,
  splitStepIssues,
  stepSchema,
  targetSchema,
  targetSchemaV1,
  validateSteps,
  validateTarget,
  type Step,
  type Target,
} from '../index.ts';

/** 绕过 schema 直接造步骤：用于验证「历史脏数据」也能被 validateSteps 抓到 */
function rawStep(partial: Record<string, unknown>): Step {
  return partial as unknown as Step;
}

const V1_TARGETS: Target[] = [
  { by: 'role', role: 'button', name: '提交', exact: true, level: 2 },
  { by: 'testId', testId: 'submit' },
  { by: 'label', text: '名称', exact: true },
  { by: 'placeholder', text: '请输入客户名称' },
  { by: 'text', text: '保存' },
  { by: 'alt', text: '公司 logo' },
  { by: 'title', text: '提示' },
  { by: 'css', selector: '#submit' },
];

describe('contracts/target v1 八族（零回归）', () => {
  it('八族 v1 形状同时通过 v2 schema 与 v1 窄 schema', () => {
    expect(V1_TARGETS).toHaveLength(TARGET_BY_V1.length);
    for (const target of V1_TARGETS) {
      expect(targetSchema.safeParse(target).success).toBe(true);
      expect(targetSchemaV1.safeParse(target).success).toBe(true);
    }
  });

  it('TARGET_BY 以 v1 八族为前缀（v2 只允许追加）', () => {
    expect(TARGET_BY.slice(0, TARGET_BY_V1.length)).toEqual([...TARGET_BY_V1]);
    expect(TARGET_BY.length).toBeGreaterThan(TARGET_BY_V1.length);
  });

  it('v1 形状仍是 strict：未知字段被拒', () => {
    expect(targetSchemaV1.safeParse({ by: 'role', role: 'button', unknownField: 1 }).success).toBe(false);
    expect(targetSchema.safeParse({ by: 'css', selector: '#a', extra: true }).success).toBe(false);
  });

  it('v1 描述文案保持不变', () => {
    expect(describeTarget({ by: 'role', role: 'button', name: '保存' })).toBe('角色 button 名称 保存');
    expect(describeTarget({ by: 'testId', testId: 'submit' })).toBe('testId submit');
    expect(describeTarget({ by: 'css', selector: '#a' })).toBe('CSS #a');
    expect(describeTarget({ by: 'text', text: '保存' })).toBe('text 保存');
    expect(describeTarget(undefined)).toBe('页面');
  });
});

describe('contracts/target v2 新定位族', () => {
  it('role 支持六种状态筛选', () => {
    const parsed = targetSchema.safeParse({
      by: 'role',
      role: 'checkbox',
      name: '同意',
      checked: true,
      disabled: false,
      expanded: true,
      includeHidden: true,
      pressed: false,
      selected: true,
    });
    expect(parsed.success).toBe(true);
    expect(describeTarget({ by: 'role', role: 'checkbox', checked: true })).toContain('checked=true');
  });

  it('xpath 目标只产生 XPATH_SELECTOR 警告，不阻断', () => {
    const issues = validateSteps([stepSchema.parse({ id: 's1', action: 'click', target: { by: 'xpath', selector: '//button' } })]);
    expect(issues.map((issue) => issue.code)).toEqual(['XPATH_SELECTOR']);
    expect(splitStepIssues(issues).errors).toEqual([]);
    expect(splitStepIssues(issues).warnings).toHaveLength(1);
    expect(issues[0]?.message).toContain('//button');
  });

  it('page / frame 目标可解析且描述可读', () => {
    expect(targetSchema.safeParse({ by: 'page' }).success).toBe(true);
    expect(targetSchema.safeParse({ by: 'frame', name: 'inner' }).success).toBe(true);
    expect(targetSchema.safeParse({ by: 'frame', target: { by: 'css', selector: 'iframe#inner' } }).success).toBe(true);
    expect(describeTarget({ by: 'page' })).toBe('页面');
    expect(describeTarget({ by: 'frame', name: 'inner' })).toBe('iframe inner');
  });

  it('元素级动作拒绝 by:page 目标', () => {
    const issues = validateSteps([rawStep({ id: 's1', action: 'click', target: { by: 'page' } })]);
    expect(issues[0]?.code).toBe('INVALID_STEP');
    expect(issues[0]?.message).toContain("by:'page'");
  });
});

describe('contracts/target v2 pipeline 合法组合', () => {
  const rows: Target = {
    by: 'pipeline',
    root: { by: 'css', selector: 'tr.vxe-body--row' },
    ops: [
      { op: 'filter', hasText: '缺省账户' },
      { op: 'child', target: { by: 'role', role: 'button', name: '编辑' } },
      { op: 'nth', index: 0 },
    ],
  };

  it('过滤 + 子定位 + 索引可解析且描述包含各算子', () => {
    expect(targetSchema.safeParse(rows).success).toBe(true);
    expect(validateTarget(rows)).toEqual([]);
    const description = describeTarget(rows);
    expect(description).toContain('tr.vxe-body--row');
    expect(description).toContain('filter(hasText=缺省账户)');
    expect(description).toContain('child(');
    expect(description).toContain('nth(0)');
  });

  it('iframe 内定位（frame 后接 child/filter）合法', () => {
    const target: Target = {
      by: 'pipeline',
      root: { by: 'text', text: '外层' },
      ops: [
        { op: 'frame', target: { by: 'css', selector: 'iframe#pay' } },
        { op: 'child', target: { by: 'role', role: 'button', name: '确认支付' } },
      ],
    };
    expect(validateTarget(target)).toEqual([]);
    expect(describeTarget(target)).toContain('iframe');
  });
});

describe('contracts/target v2 pipeline 非法组合（INVALID_STEP 且可读）', () => {
  it('ops 超过上限：schema 拒绝，validateSteps 仍给出可读 INVALID_STEP', () => {
    const target = {
      by: 'pipeline',
      root: { by: 'text', text: '行' },
      ops: Array.from({ length: PIPELINE_MAX_OPS + 1 }, () => ({ op: 'first' })),
    };
    expect(targetSchema.safeParse(target).success).toBe(false);
    const issues = validateSteps([rawStep({ id: 's1', action: 'click', target })]);
    expect(issues[0]?.code).toBe('INVALID_STEP');
    expect(issues[0]?.message).toContain(String(PIPELINE_MAX_OPS));
    expect(issues[0]?.path).toBe('steps[0].target');
  });

  it('嵌套超过上限：schema 拒绝，validateSteps 给出中文可读原因', () => {
    const build = (depth: number): Record<string, unknown> =>
      depth <= 1
        ? { by: 'text', text: '叶子' }
        : { by: 'pipeline', root: { by: 'text', text: '层' + depth }, ops: [{ op: 'child', target: build(depth - 1) }] };
    const target = build(PIPELINE_MAX_DEPTH + 1);
    expect(targetSchema.safeParse(target).success).toBe(false);
    const issues = validateSteps([rawStep({ id: 's1', action: 'click', target })]);
    expect(issues[0]?.code).toBe('INVALID_STEP');
    expect(issues[0]?.message).toContain('嵌套');
    expect(issues[0]?.message).toContain(String(PIPELINE_MAX_DEPTH));
  });

  it('frame 之后接 nth 判非法（FrameLocator 不支持索引）', () => {
    const target = {
      by: 'pipeline',
      root: { by: 'text', text: '外层' },
      ops: [{ op: 'frame', target: { by: 'css', selector: 'iframe' } }, { op: 'nth', index: 0 }],
    };
    // 结构上能解析（frame 顺序属于语义约束），但 validateTarget/validateSteps 必须报错
    expect(targetSchema.safeParse(target).success).toBe(true);
    const issues = validateSteps([rawStep({ id: 's1', action: 'click', target })]);
    expect(issues[0]?.code).toBe('INVALID_STEP');
    expect(issues[0]?.message).toContain('frame');
    expect(issues[0]?.message).toContain('nth');
    expect(issues[0]?.message).toContain('FrameLocator');
  });

  it('root 为 page / ops 为空也判非法', () => {
    const pageRoot = validateTarget({ by: 'pipeline', root: { by: 'page' }, ops: [{ op: 'first' }] });
    expect(pageRoot.map((issue) => issue.code)).toContain('PIPELINE_ROOT_INVALID');
    const emptyOps = validateTarget(rawStep({ by: 'pipeline', root: { by: 'text', text: 'x' }, ops: [] }) as unknown as Target);
    expect(emptyOps.map((issue) => issue.code)).toContain('PIPELINE_EMPTY');
  });
});
