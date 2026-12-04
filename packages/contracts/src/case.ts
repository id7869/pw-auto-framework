/**
 * 用例（Case）资源与请求合同。
 * 权威来源：docs/api-contract.md §2、附录 A.3。
 */

import { z } from 'zod';
import { authModeSchema } from './auth.ts';
import { isoDateTimeSchema, resourceIdSchema } from './common.ts';
import { createNlSourceInputSchema, nlSourceSchema, stepOriginSchema } from './nl.ts';
import { stepSchema } from './step.ts';

export const CASE_MODES = ['steps', 'code'] as const;
export type CaseMode = (typeof CASE_MODES)[number];
export const caseModeSchema = z.enum(CASE_MODES);

export const CASE_STATUSES = ['active', 'archived'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const caseStatusSchema = z.enum(CASE_STATUSES);

export const tagSchema = z.string().min(1).max(30);

/** 用例级 use 允许清单（官方 test.use 白名单键；只允许这些，避免任意配置穿透） */
export const CASE_CONFIG_USE_KEYS = [
  'trace',
  'video',
  'screenshot',
  'headless',
  'browser',
  'viewport',
  'baseURL',
  'locale',
  'timezoneId',
  'colorScheme',
  'permissions',
  'extraHTTPHeaders',
  'storageState',
  'javaScriptEnabled',
  'ignoreHTTPSErrors',
  'acceptDownloads',
  'deviceScaleFactor',
  'hasTouch',
  'isMobile',
] as const;
export type CaseConfigUseKey = (typeof CASE_CONFIG_USE_KEYS)[number];

/** 用例级 test 状态（官方 test.skip / fixme / fail / slow） */
export const CASE_TEST_STATUSES = ['skip', 'fixme', 'fail', 'slow'] as const;
export type CaseTestStatus = (typeof CASE_TEST_STATUSES)[number];

/** use 的取值只允许标量或字符串数组（官方 test.use 的常用形态） */
const caseConfigUseValueSchema = z.union([
  z.string().max(4096),
  z.number(),
  z.boolean(),
  z.array(z.string().max(512)).max(16),
]);

/** 断言配置（官方 testConfig.expect 的子集） */
export const caseExpectConfigSchema = z
  .object({
    timeoutMs: z.number().int().min(100).max(120000).optional(),
    toHaveScreenshot: z
      .object({
        maxDiffPixelRatio: z.number().min(0).max(1).optional(),
        maxDiffPixels: z.number().int().min(0).max(100000).optional(),
        threshold: z.number().min(0).max(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type CaseExpectConfig = z.infer<typeof caseExpectConfigSchema>;

/**
 * 用例级原生配置（v2 增量，纯可选）。
 * 缺省时完全不发射任何 test.use / configure，行为与 v1 逐字节一致。
 */
export const caseConfigSchema = z
  .object({
    /** 官方 test.use({...})，键必须在 CASE_CONFIG_USE_KEYS 白名单内 */
    use: z.partialRecord(z.enum(CASE_CONFIG_USE_KEYS), caseConfigUseValueSchema).optional(),
    expect: caseExpectConfigSchema.optional(),
    /** 用例参与的项目名（官方 projects 矩阵的子集；缺省 = 全部项目） */
    projects: z.array(z.string().min(1).max(64)).max(8).optional(),
    timeoutMs: z.number().int().min(100).max(3600000).optional(),
    retries: z.number().int().min(0).max(5).optional(),
    annotations: z
      .array(
        z
          .object({
            type: z.string().min(1).max(64),
            description: z.string().max(500).optional(),
          })
          .strict(),
      )
      .max(10)
      .optional(),
    tags: z.array(tagSchema).max(10).optional(),
    testStatus: z.enum(CASE_TEST_STATUSES).optional(),
    /** test.describe.configure({ mode: 'serial' }) */
    serial: z.boolean().optional(),
  })
  .strict();

export type CaseConfig = z.infer<typeof caseConfigSchema>;

export const caseSchema = z
  .object({
    id: resourceIdSchema,
    name: z.string().min(1).max(200),
    description: z.string().max(2000),
    mode: caseModeSchema,
    steps: z.array(stepSchema).max(200),
    code: z.string().max(200000).nullable(),
    tags: z.array(tagSchema).max(20),
    status: caseStatusSchema,
    /** v4 增量：归属的被测系统（null/缺省 = 未归属；按首个 goto 推断在服务层完成） */
    systemId: resourceIdSchema.nullable().optional(),
    /** v4 增量：inherit（按系统继承登录态）/ none（明确不使用登录态） */
    authMode: authModeSchema.optional(),
    /** v4 增量：用例级登录态档案（优先于系统设置；null = 不指定） */
    authProfileId: z.string().min(1).max(160).nullable().optional(),
    /** NL-first 增量（R6）：只读派生视图；无 NL 的旧用例不返回该字段值（null） */
    /** v2 增量：用例级原生配置（null/缺省 = 不覆盖任何配置，行为与 v1 一致） */
    config: caseConfigSchema.nullable().optional(),
    nl: nlSourceSchema.nullable().optional(),
    /** stepId → NL 行号映射（accept 写入；手改 steps 后可能缺项） */
    stepOrigin: stepOriginSchema.nullable().optional(),
    version: z.number().int().min(1),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    deletedAt: isoDateTimeSchema.nullable(),
  })
  .strict();

export type Case = z.infer<typeof caseSchema>;

/** 列表项：省略 steps/code，只给 stepsCount（api-contract §2.3） */
export const caseListItemSchema = caseSchema
  .omit({ steps: true, code: true })
  .extend({
    stepsCount: z.number().int().nonnegative(),
    hasCode: z.boolean(),
  })
  .strict();

export type CaseListItem = z.infer<typeof caseListItemSchema>;

export const createCaseRequestSchema = z
  .object({
    name: z.string().min(1).max(200),
    description: z.string().max(2000).default(''),
    mode: caseModeSchema.default('steps'),
    steps: z.array(stepSchema).max(200).default([]),
    code: z.string().max(200000).nullable().default(null),
    tags: z.array(tagSchema).max(20).default([]),
    /** v4 增量：登录态归属（全部可选；不传即旧行为） */
    systemId: z.string().min(1).max(160).nullish(),
    authMode: authModeSchema.optional(),
    authProfileId: z.string().min(1).max(160).nullish(),
    /** 可选 NL 初值（只接受 text；status/sourceHash/lines 由服务端派生） */
    nl: createNlSourceInputSchema.optional(),
    /**
     * v2 增量：用例级原生配置（纯可选；不传 = 旧行为，null = 无覆盖）。
     * 与 caseSchema.config 同一 schema，保证「写入什么就校验什么」。
     */
    config: caseConfigSchema.nullish(),
  })
  .strict();

export type CreateCaseRequest = z.infer<typeof createCaseRequestSchema>;

export const patchCaseRequestSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    description: z.string().max(2000).optional(),
    mode: caseModeSchema.optional(),
    steps: z.array(stepSchema).max(200).optional(),
    code: z.string().max(200000).nullable().optional(),
    tags: z.array(tagSchema).max(20).optional(),
    status: caseStatusSchema.optional(),
    /** v4 增量：登录态归属（全部可选；null 表示清空） */
    systemId: z.string().min(1).max(160).nullish(),
    authMode: authModeSchema.optional(),
    authProfileId: z.string().min(1).max(160).nullish(),
    /** v2 增量：用例级原生配置（null = 清空；不传 = 保持既有值） */
    config: caseConfigSchema.nullish(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: '至少提供一个待更新字段' });

export type PatchCaseRequest = z.infer<typeof patchCaseRequestSchema>;

export const caseListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  q: z.string().min(1).max(100).optional(),
  status: caseStatusSchema.optional(),
  tag: z.string().min(1).max(30).optional(),
});

export type CaseListQuery = z.infer<typeof caseListQuerySchema>;

export const validateCaseRequestSchema = z
  .object({
    datasetId: z.string().min(1).max(160).optional(),
  })
  .strict();

export type ValidateCaseRequest = z.infer<typeof validateCaseRequestSchema>;

export const validationWarningSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    stepId: z.string().min(1).optional(),
  })
  .strict();

export type ValidationWarning = z.infer<typeof validationWarningSchema>;

export const validateCaseResponseSchema = z
  .object({
    ok: z.boolean(),
    compiledSpecPath: z.string().nullable(),
    stepsCount: z.number().int().nonnegative(),
    rowsCount: z.number().int().nonnegative(),
    warnings: z.array(validationWarningSchema),
  })
  .strict();

export type ValidateCaseResponse = z.infer<typeof validateCaseResponseSchema>;