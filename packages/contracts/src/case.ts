/**
 * 用例（Case）资源与请求合同。
 * 权威来源：docs/api-contract.md §2、附录 A.3。
 */

import { z } from 'zod';
import { authModeSchema } from './auth.ts';
import { isoDateTimeSchema, resourceIdSchema } from './common.ts';
import { createNlSourceInputSchema, nlSourceSchema, stepOriginSchema } from './nl.ts';
import { stepSchema } from './step.ts';
import { validateDiagnosticsSchema } from './validate.ts';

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

/**
 * 定位策略 lint（plan §4.14）：validate 期静态检查，只出 warning 不阻断。
 * 缺省值见 CASE_LOCATOR_POLICY_DEFAULTS，取值统一走 resolveCaseLocatorPolicy。
 */
export const CASE_LOCATOR_POLICY_DEFAULTS = {
  /** 允许的 nth 链长上限（plan 默认 2） */
  maxNthChain: 2,
  /** 是否禁止裸 text 定位（默认 false：text 仍可用，只是不推荐） */
  forbidBareText: false,
  /** 是否优先 testId（默认 true，仅 warning） */
  preferTestId: true,
  /** CSS 选择器最大深度（默认 4） */
  maxCssDepth: 4,
} as const;

export const caseLocatorPolicySchema = z
  .object({
    maxNthChain: z.number().int().min(0).max(8).optional(),
    forbidBareText: z.boolean().optional(),
    preferTestId: z.boolean().optional(),
    maxCssDepth: z.number().int().min(1).max(16).optional(),
  })
  .strict();

export type CaseLocatorPolicy = z.infer<typeof caseLocatorPolicySchema>;

/** 解析用例最终生效的定位策略（缺省值单点收敛，避免调用方各写一份默认值） */
export function resolveCaseLocatorPolicy(policy?: CaseLocatorPolicy | null): Required<CaseLocatorPolicy> {
  return {
    maxNthChain: policy?.maxNthChain ?? CASE_LOCATOR_POLICY_DEFAULTS.maxNthChain,
    forbidBareText: policy?.forbidBareText ?? CASE_LOCATOR_POLICY_DEFAULTS.forbidBareText,
    preferTestId: policy?.preferTestId ?? CASE_LOCATOR_POLICY_DEFAULTS.preferTestId,
    maxCssDepth: policy?.maxCssDepth ?? CASE_LOCATOR_POLICY_DEFAULTS.maxCssDepth,
  };
}

/** 截图动画处理（官方 toHaveScreenshot.animations） */
export const SCREENSHOT_ANIMATIONS = ['disabled', 'allow'] as const;
export type ScreenshotAnimation = (typeof SCREENSHOT_ANIMATIONS)[number];

/** 截图光标处理（官方 toHaveScreenshot.caret） */
export const SCREENSHOT_CARETS = ['hide', 'initial'] as const;
export type ScreenshotCaret = (typeof SCREENSHOT_CARETS)[number];

/** 截图缩放口径（官方 toHaveScreenshot.scale） */
export const SCREENSHOT_SCALES = ['css', 'device'] as const;
export type ScreenshotScale = (typeof SCREENSHOT_SCALES)[number];

/**
 * toHaveScreenshot 容差（plan §4.4）。
 * 边界口径：比例类 0..1（含端点），像素类整数 0..100000；stylePath 指向覆盖样式文件。
 */
export const toHaveScreenshotOptionsSchema = z
  .object({
    maxDiffPixels: z.number().int().min(0).max(100000).optional(),
    maxDiffPixelRatio: z.number().min(0).max(1).optional(),
    threshold: z.number().min(0).max(1).optional(),
    animations: z.enum(SCREENSHOT_ANIMATIONS).optional(),
    caret: z.enum(SCREENSHOT_CARETS).optional(),
    scale: z.enum(SCREENSHOT_SCALES).optional(),
    stylePath: z.string().min(1).max(4096).optional(),
  })
  .strict();

export type ToHaveScreenshotOptions = z.infer<typeof toHaveScreenshotOptionsSchema>;

/**
 * toMatchAriaSnapshot 选项（契约层只开放一个键：timeoutMs）。
 * 口径提醒：官方 testConfig.expect.toMatchAriaSnapshot 的键名是 timeout，不是 timeoutMs；
 * 契约名 → 官方键名的映射在编译层：packages/automation 的 runner/config.ts 里由 buildExpectLiteral
 * 发射官方 expect 字面量时完成（`toMatchAriaSnapshot: { timeout: <timeoutMs> }`）；
 * expect.timeoutMs 同样在该函数里映射为官方根级 `timeout: <timeoutMs>`。
 * 改本字段必须同步映射点，否则官方配置读不到该键。
 */
export const toMatchAriaSnapshotOptionsSchema = z
  .object({
    timeoutMs: z.number().int().min(0).max(120000).optional(),
  })
  .strict();

export type ToMatchAriaSnapshotOptions = z.infer<typeof toMatchAriaSnapshotOptionsSchema>;

/**
 * 断言配置（官方 testConfig.expect 的子集；v3 从「只有 timeoutMs」扩到视觉/结构断言）。
 * runOptionsSchema.expect 与 case.config.expect 共用本 schema：容差口径只有一处。
 */
export const caseExpectConfigSchema = z
  .object({
    timeoutMs: z.number().int().min(100).max(120000).optional(),
    toHaveScreenshot: toHaveScreenshotOptionsSchema.optional(),
    toMatchAriaSnapshot: toMatchAriaSnapshotOptionsSchema.optional(),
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

/**
 * 解析用例是否串行执行（v3）：顶层 case.serial 与 case.config.serial 逻辑或 —— 任一为 true 即串行。
 * 单点收敛：编译器 / validate / 运行期都用它，避免三处各判一次而漂移。
 */
export function resolveCaseSerial(input: {
  serial?: boolean;
  config?: Pick<CaseConfig, 'serial'> | null;
}): boolean {
  return input.serial === true || input.config?.serial === true;
}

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
    /** v3 增量：是否串行执行（等价 config.serial；任一为 true 即串行，见 resolveCaseSerial） */
    serial: z.boolean().optional(),
    /** v3 增量：用例级定位策略 lint（null/缺省 = 用 CASE_LOCATOR_POLICY_DEFAULTS） */
    locatorPolicy: caseLocatorPolicySchema.nullable().optional(),
    /** v3 增量：是否生成/校验 aria 结构基线（plan §4.9；缺省 false） */
    structureBaseline: z.boolean().optional(),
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
    /** v3 增量：串行执行开关（等价 config.serial；逻辑或，见 resolveCaseSerial） */
    serial: z.boolean().optional(),
    /** v3 增量：定位策略 lint（null = 用缺省策略） */
    locatorPolicy: caseLocatorPolicySchema.nullish(),
    /** v3 增量：是否生成/校验 aria 结构基线（缺省 false） */
    structureBaseline: z.boolean().optional(),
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
    /** v3 增量：串行执行开关（null = 清空，回落 config.serial） */
    serial: z.boolean().nullish(),
    /** v3 增量：定位策略 lint（null = 清空，回落缺省策略） */
    locatorPolicy: caseLocatorPolicySchema.nullish(),
    /** v3 增量：结构基线开关（null = 清空） */
    structureBaseline: z.boolean().nullish(),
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
    /** v3 增量（可选）：定位预检诊断（resolveCheck=true 时产出；缺省 = 未做预检的旧行为） */
    diagnostics: validateDiagnosticsSchema.optional(),
  })
  .strict();

export type ValidateCaseResponse = z.infer<typeof validateCaseResponseSchema>;