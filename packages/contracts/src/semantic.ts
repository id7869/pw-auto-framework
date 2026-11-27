/**
 * 业务语义（Semantic）合同：多步骤组合复用的一等资源。
 * 权威来源：最终方案 §5.2「业务语义多步骤组合复用 + NL 维护 + 本地用例集目录」。
 *
 * 纪律：
 * - 语义本体只是「步骤组合 + 参数声明」；展开（内联）由 packages/automation 在**编译期**完成，
 *   本文件只做纯 schema 校验，不触碰 Playwright、不执行任何代码；
 * - 参数值一律是字符串（可含 {{列}} 变量），参数名必须是安全标识符（内联后成为对象键/参数名）；
 * - 草稿态：允许只有 nl（自然语言意图）而没有 steps，便于「先写意图、再由 NL 生成」；
 *   但 steps 与 nl 不允许同时为空（既不可执行也不可维护）。
 */

import { z } from 'zod';
import { isoDateTimeSchema, resourceIdSchema } from './common.ts';
import { createNlSourceInputSchema, nlSourceSchema, stepOriginSchema } from './nl.ts';
import { SEMANTIC_ARG_KEY_PATTERN, stepSchema } from './step.ts';

/** 业务语义硬上限：编译期展开前必须先过这些边界，避免组合爆炸 */
export const SEMANTIC_LIMITS = {
  maxSteps: 50,
  maxParams: 20,
  maxDepth: 3,
  maxExpandedSteps: 500,
  maxNameChars: 60,
} as const;

/** 语义参数声明：引用方用 args 覆盖；未传时取 defaultValue（required=true 时必须传） */
export const semanticParamSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(SEMANTIC_ARG_KEY_PATTERN, '参数名只允许字母/数字/下划线，且不能以数字开头'),
    description: z.string().max(500).default(''),
    required: z.boolean().default(false),
    defaultValue: z.string().max(8192).optional(),
  })
  .strict();

export type SemanticParam = z.infer<typeof semanticParamSchema>;

/** 草稿态判定：steps 为空时必须有 nl（两者皆空既不可执行也不可维护） */
function hasStepsOrNl(value: { steps: readonly unknown[]; nl?: unknown }): boolean {
  return value.steps.length > 0 || (value.nl !== undefined && value.nl !== null);
}

const SEMANTIC_DRAFT_MESSAGE = '业务语义必须至少有 1 个步骤，或提供 nl（草稿态：先写意图，再由 NL 生成 steps）';

/**
 * 资源基座（未加草稿态 refine）。
 * 单独持有以便派生列表项（omit steps）时不丢失 strict 纪律。
 */
const semanticRecordSchema = z
  .object({
    id: resourceIdSchema,
    /** 语义名（可读中文名，≤60 字；编译期内联后进入 test.step 标题） */
    name: z.string().min(1).max(SEMANTIC_LIMITS.maxNameChars),
    description: z.string().max(2000),
    /** 步骤组合（草稿态允许为空数组，由 nl 承载意图） */
    steps: z.array(stepSchema).max(SEMANTIC_LIMITS.maxSteps),
    /** 参数声明（≤20 个；引用方 args 的键必须在此声明，由服务层/编译期校验） */
    params: z.array(semanticParamSchema).max(SEMANTIC_LIMITS.maxParams),
    /** NL 维护入口（与 Case 同形态；accept 后写回 steps/stepOrigin） */
    nl: nlSourceSchema.nullable().optional(),
    /** 由 NL 生成并被人工 accept 后的行号映射（与 Case 一致） */
    stepOrigin: stepOriginSchema.nullable().optional(),
    version: z.number().int().min(1),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    deletedAt: isoDateTimeSchema.nullable(),
  })
  .strict();

/** 业务语义资源（GET /semantics/{id} 等响应的完整形态；strict 拒绝未知字段） */
export const semanticSchema = semanticRecordSchema.refine((value) => hasStepsOrNl(value), {
  message: SEMANTIC_DRAFT_MESSAGE,
  path: ['steps'],
});

export type Semantic = z.infer<typeof semanticSchema>;

/** 列表项：省略 steps，只给计数（避免列表响应过大） */
export const semanticListItemSchema = semanticRecordSchema
  .omit({ steps: true })
  .extend({
    stepsCount: z.number().int().nonnegative(),
    paramsCount: z.number().int().nonnegative(),
    hasNl: z.boolean(),
  })
  .strict();

export type SemanticListItem = z.infer<typeof semanticListItemSchema>;

/** POST /semantics 的请求体（草稿态同样合法：steps 空 + nl） */
export const createSemanticRequestSchema = z
  .object({
    name: z.string().min(1).max(SEMANTIC_LIMITS.maxNameChars),
    description: z.string().max(2000).default(''),
    steps: z.array(stepSchema).max(SEMANTIC_LIMITS.maxSteps).default([]),
    params: z.array(semanticParamSchema).max(SEMANTIC_LIMITS.maxParams).default([]),
    /** 可选 NL 初值（只接受 text；status/sourceHash/lines 由服务端派生） */
    nl: createNlSourceInputSchema.optional(),
  })
  .strict()
  .refine((value) => hasStepsOrNl(value), { message: SEMANTIC_DRAFT_MESSAGE, path: ['steps'] });

export type CreateSemanticRequest = z.infer<typeof createSemanticRequestSchema>;

/** PATCH /semantics/{id} 的请求体（至少一个字段；清空 steps 的合法性与当前 nl 由服务层判定） */
export const patchSemanticRequestSchema = z
  .object({
    name: z.string().min(1).max(SEMANTIC_LIMITS.maxNameChars).optional(),
    description: z.string().max(2000).optional(),
    steps: z.array(stepSchema).max(SEMANTIC_LIMITS.maxSteps).optional(),
    params: z.array(semanticParamSchema).max(SEMANTIC_LIMITS.maxParams).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: '至少提供一个待更新字段' });

export type PatchSemanticRequest = z.infer<typeof patchSemanticRequestSchema>;

/** GET /semantics 的列表查询 */
export const semanticListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  q: z.string().min(1).max(100).optional(),
});

export type SemanticListQuery = z.infer<typeof semanticListQuerySchema>;
