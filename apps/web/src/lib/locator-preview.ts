/**
 * 定位器「官方 API 文本」预览：把 Target（含 pipeline）渲染成官方 Playwright 表达式，
 * 供 LocatorBuilder 实时展示「这一步最终会编译成什么」。
 *
 * 与 packages/automation/src/compiler/locator.ts 的口径保持一致：
 * - role/testId/label/placeholder/text/alt/title/css → getByRole / getByTestId / … / locator
 * - xpath → locator("xpath=…")（编译期产生 XPATH_SELECTOR 告警）
 * - page → page
 * - frame → frameLocator("iframe[name=…]") / <locator>.contentFrame()
 * - pipeline → 官方链式算子 .nth()/.first()/.last()/.filter({…})/.and()/.or()/相对定位/frameLocator()
 *
 * 纪律：这里只是**展示**，不参与执行。真正编译以 automation 包为准；
 * 含 {{列}} 变量时表达式里的字面量会在运行期按行替换（预览保留占位符原文）。
 */
import {
  PIPELINE_MAX_DEPTH,
  PIPELINE_MAX_OPS,
  ROLE_STATE_FLAGS,
  TARGET_OPS,
} from '../api/types.ts';
import type { PipelineOp, Target } from '../api/types.ts';

/** JS 字符串字面量（双引号，与官方编译器的 jsonLiteral 同口径） */
function lit(value: string): string {
  return JSON.stringify(value);
}

function hasText(value: string | undefined): value is string {
  return typeof value === 'string' && value !== '';
}

/** role 的状态筛选（只输出显式给出的，顺序固定） */
function roleStateOptions(target: Extract<Target, { by: 'role' }>): string[] {
  const parts: string[] = [];
  for (const flag of ROLE_STATE_FLAGS) {
    const value = target[flag];
    if (typeof value === 'boolean') parts.push(flag + ': ' + String(value));
  }
  return parts;
}

function roleOptions(target: Extract<Target, { by: 'role' }>): string {
  const parts: string[] = [];
  if (hasText(target.name)) parts.push('name: ' + lit(target.name));
  if (target.exact === true) parts.push('exact: true');
  if (typeof target.level === 'number') parts.push('level: ' + String(target.level));
  parts.push(...roleStateOptions(target));
  return parts.length === 0 ? '' : ', { ' + parts.join(', ') + ' }';
}

const TEXT_METHODS: Readonly<Record<string, string>> = {
  label: 'getByLabel',
  placeholder: 'getByPlaceholder',
  text: 'getByText',
  alt: 'getByAltText',
  title: 'getByTitle',
};

/** 叶子定位族（非 page / 非 pipeline）挂在给定基准表达式上 */
function previewLeaf(target: Target, base: string): string {
  switch (target.by) {
    case 'role':
      return base + '.getByRole(' + lit(target.role) + roleOptions(target) + ')';
    case 'testId':
      return base + '.getByTestId(' + lit(target.testId) + ')';
    case 'label':
    case 'placeholder':
    case 'text':
    case 'alt':
    case 'title':
      return base + '.' + (TEXT_METHODS[target.by] ?? 'getByText') + '(' + lit(target.text) + (target.exact === true ? ', { exact: true }' : '') + ')';
    case 'css':
      return base + '.locator(' + lit(target.selector) + ')';
    case 'xpath':
      return base + '.locator(' + lit('xpath=' + target.selector) + ')';
    default:
      return base;
  }
}

/** iframe 目标 → FrameLocator 表达式 */
function previewFrame(target: Extract<Target, { by: 'frame' }>, base: string): string {
  if (target.target !== undefined) return previewRelative(target.target, base) + '.contentFrame()';
  if (hasText(target.name)) return base + '.frameLocator(' + lit('iframe[name="' + target.name + '"]') + ')';
  if (hasText(target.url)) return base + '.frameLocator(' + lit('iframe[src*="' + target.url + '"]') + ')';
  if (typeof target.index === 'number') return base + '.locator("iframe").nth(' + String(target.index) + ').contentFrame()';
  return base + '.frameLocator("iframe")';
}

function previewFilter(op: Extract<PipelineOp, { op: 'filter' }>): string {
  const parts: string[] = [];
  if (hasText(op.hasText)) parts.push('hasText: ' + lit(op.hasText));
  if (hasText(op.hasNotText)) parts.push('hasNotText: ' + lit(op.hasNotText));
  if (typeof op.visible === 'boolean') parts.push('visible: ' + String(op.visible));
  if (op.has !== undefined) parts.push('has: ' + previewRelative(op.has, 'page'));
  if (op.hasNot !== undefined) parts.push('hasNot: ' + previewRelative(op.hasNot, 'page'));
  return '.filter({ ' + parts.join(', ') + ' })';
}

function previewOp(op: PipelineOp, base: string): string {
  switch (op.op) {
    case 'nth':
      return base + '.nth(' + String(op.index) + ')';
    case 'first':
      return base + '.first()';
    case 'last':
      return base + '.last()';
    case 'filter':
      return base + previewFilter(op);
    case 'and':
      return base + '.and(' + previewRelative(op.target, 'page') + ')';
    case 'or':
      return base + '.or(' + previewRelative(op.target, 'page') + ')';
    case 'child':
      return previewRelative(op.target, base);
    case 'frame':
      return previewRelative(op.target, base) + '.contentFrame()';
    default:
      return base;
  }
}

/** child/frame 算子的相对目标：元素族挂在基准上，pipeline 递归 */
function previewRelative(target: Target, base: string): string {
  if (target.by === 'pipeline') return previewPipeline(target);
  if (target.by === 'page') return base;
  if (target.by === 'frame') return previewFrame(target, base);
  return previewLeaf(target, base);
}

function previewPipeline(target: Extract<Target, { by: 'pipeline' }>): string {
  const root = previewRelative(target.root, 'page');
  return target.ops.reduce((expr, op) => previewOp(op, expr), root);
}

/**
 * 官方 API 表达式预览（不含 await）。
 * page 目标返回 "page"；pipeline 返回完整链式表达式。
 */
export function previewLocator(target: Target | undefined): string {
  if (target === undefined) return 'page';
  if (target.by === 'page') return 'page';
  if (target.by === 'pipeline') return previewPipeline(target);
  if (target.by === 'frame') return previewFrame(target, 'page');
  return previewLeaf(target, 'page');
}

/** 表达式产出的官方对象类型（UI 用它提示「这是元素还是 iframe」） */
export function previewTargetKind(target: Target | undefined): 'page' | 'locator' | 'frameLocator' {
  if (target === undefined || target.by === 'page') return 'page';
  if (target.by === 'frame') return 'frameLocator';
  if (target.by === 'pipeline') {
    const last = target.ops[target.ops.length - 1];
    if (last !== undefined && last.op === 'frame') return 'frameLocator';
    return 'locator';
  }
  return 'locator';
}

/** 结构约束（与 contracts validateTarget 同口径）：空管道 / 算子上限 / 嵌套上限 / frame 顺序 */
export function locatorIssues(target: Target | undefined): string[] {
  const issues: string[] = [];
  const visit = (node: Target | undefined, depth: number): void => {
    if (node === undefined) return;
    if (node.by === 'frame') {
      visit(node.target, depth);
      return;
    }
    if (node.by !== 'pipeline') return;
    if (node.root.by === 'page') issues.push('pipeline 的基准定位器不能是「页面」');
    visit(node.root, depth);
    if (node.ops.length === 0) issues.push('pipeline 至少要有 1 个算子');
    if (node.ops.length > PIPELINE_MAX_OPS) issues.push('pipeline 算子最多 ' + String(PIPELINE_MAX_OPS) + ' 个');
    if (depth + 1 > PIPELINE_MAX_DEPTH) issues.push('pipeline 嵌套最多 ' + String(PIPELINE_MAX_DEPTH) + ' 层');
    const frameIndex = node.ops.findIndex((op) => op.op === 'frame');
    if (frameIndex >= 0) {
      node.ops.forEach((op, index) => {
        if (index <= frameIndex) return;
        if (['nth', 'first', 'last', 'and', 'or'].includes(op.op)) {
          issues.push('进入 iframe 后不能再用 ' + op.op + '()（FrameLocator 不支持），请改用 child/filter/getBy 系列');
        }
      });
    }
    for (const op of node.ops) {
      if (op.op === 'filter') {
        visit(op.has, depth + 1);
        visit(op.hasNot, depth + 1);
        continue;
      }
      if (op.op === 'and' || op.op === 'or' || op.op === 'child' || op.op === 'frame') visit(op.target, depth + 1);
    }
  };
  visit(target, 1);
  return issues;
}

/** 管道算子中文名（下拉与行标题用） */
export const TARGET_OP_LABELS: Readonly<Record<(typeof TARGET_OPS)[number], string>> = {
  nth: '第 n 个（nth）',
  first: '首个（first）',
  last: '最后一个（last）',
  filter: '过滤（filter）',
  and: '同时满足（and）',
  or: '任一满足（or）',
  child: '子元素（locator）',
  frame: '进入 iframe（frameLocator）',
};

/** 新建一个算子（带合理默认值，便于直接编辑） */
export function emptyOp(op: (typeof TARGET_OPS)[number]): PipelineOp {
  switch (op) {
    case 'nth':
      return { op: 'nth', index: 0 };
    case 'first':
      return { op: 'first' };
    case 'last':
      return { op: 'last' };
    case 'filter':
      return { op: 'filter', hasText: '' };
    case 'and':
    case 'or':
    case 'child':
    case 'frame':
      return { op, target: { by: 'testId', testId: '' } };
    default:
      return { op: 'first' };
  }
}
