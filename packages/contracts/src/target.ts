/**
 * 目标定位器（`Target`）：v2 在**完全兼容 v1** 的前提下扩展官方 Playwright 的定位表达力。
 *
 * 兼容纪律：
 * - v1 八族扁平形状（role/testId/label/placeholder/text/alt/title/css）**逐字节保持不变**：
 *   字段名、必填、长度上限、strict 语义都不许动，旧用例 JSON 必须原样通过；
 * - v2 只做增量：role 追加状态字段、新增 xpath / page / frame 三族、新增 pipeline 管道 AST。
 *
 * 官方对应关系（playwright.dev/docs/locators）：
 * - role/testId/label/placeholder/text/alt/title/css → getByRole / getByTestId / … / locator(css)
 * - xpath → page.locator('xpath=…')（编译期必出 XPATH_SELECTOR 告警）
 * - page → 页面级动作的显式目标（page.goto / page.reload …）
 * - frame → page.frameLocator(...)（进入 iframe 后再定位）
 * - pipeline → 官方链式算子（.nth()/.first()/.last()/.filter({...})/.and()/.or()/子定位器/.frameLocator()）
 */

import { z } from 'zod';

/** v1 八族（顺序与名字冻结，前端 STEP_ACTION_META / 旧快照依赖） */
export const TARGET_BY_V1 = ['role', 'testId', 'label', 'placeholder', 'text', 'alt', 'title', 'css'] as const;
export type TargetByV1 = (typeof TARGET_BY_V1)[number];

/** v2 全量定位族（v1 八族在前，保证旧值不变） */
export const TARGET_BY = [...TARGET_BY_V1, 'xpath', 'page', 'frame', 'pipeline'] as const;
export type TargetBy = (typeof TARGET_BY)[number];

/** v2 新增的定位族 */
export const TARGET_BY_V2_ONLY = ['xpath', 'page', 'frame', 'pipeline'] as const;
export type TargetByV2Only = (typeof TARGET_BY_V2_ONLY)[number];

/** role 的布尔状态筛选（官方 getByRole 支持的状态位） */
export const ROLE_STATE_FLAGS = ['checked', 'disabled', 'expanded', 'includeHidden', 'pressed', 'selected'] as const;
export type RoleStateFlag = (typeof ROLE_STATE_FLAGS)[number];

/** pipeline 算子种类（与官方 Locator / FrameLocator 方法一一对应） */
export const TARGET_OPS = ['nth', 'first', 'last', 'filter', 'and', 'or', 'child', 'frame'] as const;
export type TargetOp = (typeof TARGET_OPS)[number];

/** 单个 pipeline 最多算子数（链式调用可读性上限） */
export const PIPELINE_MAX_OPS = 8;
/** pipeline 最大嵌套层数 */
export const PIPELINE_MAX_DEPTH = 4;

// ---------------------------------------------------------------------------
// 类型（先类型后 schema，用 z.ZodType 注解切断递归推断）
// ---------------------------------------------------------------------------

/** v1：role 定位（字段冻结） */
export interface RoleTargetV1 {
  readonly by: 'role';
  readonly role: string;
  readonly name?: string;
  readonly exact?: boolean;
  readonly level?: number;
}

/** v2：role 定位（v1 字段 + 状态筛选） */
export interface RoleTarget extends RoleTargetV1 {
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
  readonly includeHidden?: boolean;
  readonly pressed?: boolean;
  readonly selected?: boolean;
}

export interface TestIdTarget {
  readonly by: 'testId';
  readonly testId: string;
}

/** label / placeholder / text / alt / title 五族共用 text + exact */
export interface TextLikeTarget {
  readonly by: 'label' | 'placeholder' | 'text' | 'alt' | 'title';
  readonly text: string;
  readonly exact?: boolean;
}

export interface CssTarget {
  readonly by: 'css';
  readonly selector: string;
}

export interface XpathTarget {
  readonly by: 'xpath';
  readonly selector: string;
}

/** 页面级动作的显式目标（page.goto / page.reload / expect(page).toHaveURL …） */
export interface PageTarget {
  readonly by: 'page';
}

/** iframe 目标（page.frameLocator / frameLocator.frameLocator） */
export interface FrameTarget {
  readonly by: 'frame';
  /** iframe 的 name 属性 */
  readonly name?: string;
  /** iframe 的 url 片段/正则字符串 */
  readonly url?: string;
  /** 第几个 iframe（0 起） */
  readonly index?: number;
  /** 或用定位器描述 iframe 元素本身（优先于 name/url/index） */
  readonly target?: Target;
}

/** filter 算子：官方 locator.filter({ hasText, hasNotText, has, hasNot, visible }) */
export interface FilterOp {
  readonly op: 'filter';
  readonly hasText?: string;
  readonly hasNotText?: string;
  readonly visible?: boolean;
  readonly has?: Target;
  readonly hasNot?: Target;
}

export interface NthOp {
  readonly op: 'nth';
  readonly index: number;
}

export interface FirstOp {
  readonly op: 'first';
}

export interface LastOp {
  readonly op: 'last';
}

/** and / or / child / frame：都需要一个相对目标 */
export interface TargetOpWithTarget {
  readonly op: 'and' | 'or' | 'child' | 'frame';
  readonly target: Target;
}

export type PipelineOp = NthOp | FirstOp | LastOp | FilterOp | TargetOpWithTarget;

/** 管道：root 是基准定位器，ops 依次追加（等于官方链式调用顺序） */
export interface PipelineTarget {
  readonly by: 'pipeline';
  readonly root: Target;
  readonly ops: readonly PipelineOp[];
}

/** 元素级定位器（可执行 click/fill 等动作） */
export type LocatorTarget = RoleTarget | TestIdTarget | TextLikeTarget | CssTarget | XpathTarget | PipelineTarget;

/** v2 全量目标 */
export type Target = LocatorTarget | PageTarget | FrameTarget;

/** v1 目标（旧代码/旧数据的窄类型） */
export type TargetV1 = RoleTargetV1 | TestIdTarget | TextLikeTarget | CssTarget;

// ---------------------------------------------------------------------------
// schema（递归）
// ---------------------------------------------------------------------------

const textLike = {
  text: z.string().min(1).max(4096),
  exact: z.boolean().optional(),
};

const roleSchema = z
  .object({
    by: z.literal('role'),
    role: z.string().min(1).max(64),
    name: z.string().max(4096).optional(),
    exact: z.boolean().optional(),
    level: z.number().int().min(1).max(6).optional(),
    // v2 增量：状态筛选（缺省 = 不筛）
    checked: z.boolean().optional(),
    disabled: z.boolean().optional(),
    expanded: z.boolean().optional(),
    includeHidden: z.boolean().optional(),
    pressed: z.boolean().optional(),
    selected: z.boolean().optional(),
  })
  .strict();

const testIdSchema = z.object({ by: z.literal('testId'), testId: z.string().min(1).max(1024) }).strict();
const labelSchema = z.object({ by: z.literal('label'), ...textLike }).strict();
const placeholderSchema = z.object({ by: z.literal('placeholder'), ...textLike }).strict();
const textSchema = z.object({ by: z.literal('text'), ...textLike }).strict();
const altSchema = z.object({ by: z.literal('alt'), ...textLike }).strict();
const titleSchema = z.object({ by: z.literal('title'), ...textLike }).strict();
const cssSchema = z.object({ by: z.literal('css'), selector: z.string().min(1).max(2048) }).strict();
const xpathSchema = z.object({ by: z.literal('xpath'), selector: z.string().min(1).max(2048) }).strict();
const pageTargetSchema = z.object({ by: z.literal('page') }).strict();

const frameTargetSchema = z
  .object({
    by: z.literal('frame'),
    name: z.string().min(1).max(1024).optional(),
    url: z.string().min(1).max(2048).optional(),
    index: z.number().int().min(0).max(64).optional(),
    target: z.lazy(() => targetSchema).optional(),
  })
  .strict();

const filterOpSchema = z
  .object({
    op: z.literal('filter'),
    hasText: z.string().min(1).max(4096).optional(),
    hasNotText: z.string().min(1).max(4096).optional(),
    visible: z.boolean().optional(),
    has: z.lazy(() => targetSchema).optional(),
    hasNot: z.lazy(() => targetSchema).optional(),
  })
  .strict();

const nthOpSchema = z.object({ op: z.literal('nth'), index: z.number().int().min(0).max(9999) }).strict();
const firstOpSchema = z.object({ op: z.literal('first') }).strict();
const lastOpSchema = z.object({ op: z.literal('last') }).strict();
const opWithTargetSchema = z
  .object({ op: z.enum(['and', 'or', 'child', 'frame']), target: z.lazy(() => targetSchema) })
  .strict();

const pipelineOpSchema: z.ZodType<PipelineOp> = z.union([
  nthOpSchema,
  firstOpSchema,
  lastOpSchema,
  filterOpSchema,
  opWithTargetSchema,
]) as unknown as z.ZodType<PipelineOp>;

const pipelineSchema = z
  .object({
    by: z.literal('pipeline'),
    root: z.lazy(() => targetSchema),
    ops: z.array(pipelineOpSchema).min(1).max(PIPELINE_MAX_OPS),
  })
  .strict()
  .superRefine((value, ctx) => {
    // 嵌套层数是结构约束，schema 先拦一道；更可读的 INVALID_STEP 由 validateTarget 产出
    // 注意：opsNestingDepth 只算算子内部的嵌套，自身这一层要 +1
    const depth = 1 + opsNestingDepth(value.ops as readonly PipelineOp[]);
    if (depth > PIPELINE_MAX_DEPTH) {
      ctx.addIssue({ code: 'custom', message: `pipeline 嵌套层数 ${depth} 超过上限 ${PIPELINE_MAX_DEPTH}` });
    }
  });

/** 全量目标 schema（递归 union；v1 八族原样保留） */
export const targetSchema: z.ZodType<Target> = z.discriminatedUnion('by', [
  roleSchema,
  testIdSchema,
  labelSchema,
  placeholderSchema,
  textSchema,
  altSchema,
  titleSchema,
  cssSchema,
  xpathSchema,
  pageTargetSchema,
  frameTargetSchema,
  pipelineSchema,
]) as unknown as z.ZodType<Target>;

/** v1 目标 schema（只接受八族；旧数据/旧接口的窄校验） */
export const targetSchemaV1: z.ZodType<TargetV1> = z.discriminatedUnion('by', [
  roleSchema,
  testIdSchema,
  labelSchema,
  placeholderSchema,
  textSchema,
  altSchema,
  titleSchema,
  cssSchema,
]) as unknown as z.ZodType<TargetV1>;

// ---------------------------------------------------------------------------
// 结构校验（pipeline 算子数量 / 嵌套层数 / frame 顺序）
// ---------------------------------------------------------------------------

export type TargetIssueCode =
  | 'PIPELINE_EMPTY'
  | 'PIPELINE_OPS_LIMIT'
  | 'PIPELINE_DEPTH_LIMIT'
  | 'PIPELINE_FRAME_ORDER'
  | 'PIPELINE_ROOT_INVALID';

export interface TargetIssue {
  readonly code: TargetIssueCode;
  readonly message: string;
}

/** 算子内部嵌套目标的深度 */
function opsNestingDepth(ops: readonly PipelineOp[]): number {
  let deepest = 0;
  for (const op of ops) {
    for (const nested of nestedTargetsOf(op)) deepest = Math.max(deepest, targetNestingDepth(nested));
  }
  return deepest;
}

/** 目标所处嵌套层数（非 pipeline = 1） */
export function targetNestingDepth(target: Target): number {
  if (target.by === 'frame') return target.target ? 1 + targetNestingDepth(target.target) : 1;
  if (target.by !== 'pipeline') return 1;
  return 1 + opsNestingDepth(target.ops);
}

function nestedTargetsOf(op: PipelineOp): Target[] {
  if (op.op === 'filter') {
    const list: Target[] = [];
    if (op.has) list.push(op.has);
    if (op.hasNot) list.push(op.hasNot);
    return list;
  }
  if (op.op === 'and' || op.op === 'or' || op.op === 'child' || op.op === 'frame') return [op.target];
  return [];
}

/** frame 之后不允许再出现的算子（FrameLocator 不提供索引与集合运算） */
const OPS_FORBIDDEN_AFTER_FRAME = ['nth', 'first', 'last', 'and', 'or'] as const;

/** 目标结构校验（纯函数）：空管道、算子数量、嵌套层数、frame 顺序；返回中文可读消息 */
export function validateTarget(target: Target | undefined): TargetIssue[] {
  const issues: TargetIssue[] = [];
  visitTarget(target, issues);
  return issues;
}

function visitTarget(target: Target | undefined, issues: TargetIssue[]): void {
  if (!target) return;
  if (target.by === 'frame') {
    if (target.target) visitTarget(target.target, issues);
    return;
  }
  if (target.by !== 'pipeline') return;

  if (target.root.by === 'page') {
    issues.push({ code: 'PIPELINE_ROOT_INVALID', message: `pipeline 的 root 必须是元素定位器（不能是 by:'page'）` });
  }
  visitTarget(target.root, issues);

  if (target.ops.length === 0) {
    issues.push({ code: 'PIPELINE_EMPTY', message: 'pipeline 至少要有 1 个算子' });
  }
  if (target.ops.length > PIPELINE_MAX_OPS) {
    issues.push({
      code: 'PIPELINE_OPS_LIMIT',
      message: `pipeline 有 ${target.ops.length} 个算子，超过上限 ${PIPELINE_MAX_OPS}（链式调用太长，请拆分步骤或改用 code 模式）`,
    });
  }
  const depth = targetNestingDepth(target);
  if (depth > PIPELINE_MAX_DEPTH) {
    issues.push({
      code: 'PIPELINE_DEPTH_LIMIT',
      message: `pipeline 嵌套 ${depth} 层，超过上限 ${PIPELINE_MAX_DEPTH}`,
    });
  }

  const frameIndex = target.ops.findIndex((op) => op.op === 'frame');
  if (frameIndex >= 0) {
    target.ops.forEach((op, index) => {
      if (index <= frameIndex) return;
      if ((OPS_FORBIDDEN_AFTER_FRAME as readonly string[]).includes(op.op)) {
        issues.push({
          code: 'PIPELINE_FRAME_ORDER',
          message:
            `pipeline 第 ${frameIndex + 1} 个算子 frame 进入 iframe 后，第 ${index + 1} 个算子 ${op.op} 不合法：FrameLocator 不支持 nth/first/last/and/or，请改用 child/filter/getBy 系列`,
        });
      }
    });
  }

  for (const op of target.ops) for (const nested of nestedTargetsOf(op)) visitTarget(nested, issues);
}

// ---------------------------------------------------------------------------
// 可读描述
// ---------------------------------------------------------------------------

/** 目标的可读描述（自动生成 test.step 标题与错误定位用，不含用户数据） */
export function describeTarget(target: Target | undefined): string {
  if (!target) return '页面';
  switch (target.by) {
    case 'role': {
      const base = target.name ? `角色 ${target.role} 名称 ${target.name}` : `角色 ${target.role}`;
      const states = ROLE_STATE_FLAGS.filter((flag) => target[flag] !== undefined).map(
        (flag) => `${flag}=${String(target[flag])}`,
      );
      return states.length > 0 ? `${base}（${states.join(',')}）` : base;
    }
    case 'testId':
      return `testId ${target.testId}`;
    case 'css':
      return `CSS ${target.selector}`;
    case 'xpath':
      return `XPath ${target.selector}`;
    case 'page':
      return '页面';
    case 'frame': {
      const label = target.name ?? target.url ?? (target.index !== undefined ? '#' + target.index : '');
      return `iframe ${label}`.trim();
    }
    case 'pipeline':
      return `${describeTarget(target.root)} + ${target.ops.map(describeTargetOp).join(' + ')}`;
    default:
      return `${target.by} ${target.text}`;
  }
}

function describeTargetOp(op: PipelineOp): string {
  switch (op.op) {
    case 'nth':
      return `nth(${op.index})`;
    case 'first':
      return 'first()';
    case 'last':
      return 'last()';
    case 'filter': {
      const parts: string[] = [];
      if (op.hasText !== undefined) parts.push(`hasText=${op.hasText}`);
      if (op.hasNotText !== undefined) parts.push(`hasNotText=${op.hasNotText}`);
      if (op.visible !== undefined) parts.push(`visible=${String(op.visible)}`);
      if (op.has) parts.push(`has=${describeTarget(op.has)}`);
      if (op.hasNot) parts.push(`hasNot=${describeTarget(op.hasNot)}`);
      return `filter(${parts.join(',')})`;
    }
    case 'and':
    case 'or':
    case 'child':
    case 'frame':
      return `${op.op}(${describeTarget(op.target)})`;
    default:
      return String(op);
  }
}
