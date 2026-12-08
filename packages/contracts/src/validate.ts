/**
 * 校验（validate）与定位预检（resolve-check）合同（contracts v3 增量）。
 * 权威来源：docs/OPTIMIZATION_PLAN.md §4.1（定位预检）、§4.14（定位策略 lint）、§5 契约变更清单。
 *
 * 为什么单独一个文件：预检结论（diagnostics）既要挂在运行选项里（runOptions.validate），
 * 又要出现在用例校验响应里（validateCaseResponse.diagnostics）。若定义在 run.ts，
 * case.ts 就得反向 import run.ts，形成循环依赖；因此把「纯形状」收敛到本文件，
 * run.ts / case.ts 都只依赖这里。
 *
 * 纪律（与 v2 一致，不得违反）：
 * - 全部字段可选：缺省即 v2 行为（不做预检），旧请求一个字都不用改；
 * - 对象一律 .strict()：新增键必须显式声明，配置错误不许静默穿透；
 * - 缺省值只写在 RUN_VALIDATE_DEFAULTS（供服务层单一取值点引用），不用 .default()，
 *   避免把输出类型收紧成必填而逼既有调用方补字段。
 */

import { z } from 'zod';

/**
 * 预检结论种类（plan §4.1）：
 * - AMBIGUOUS_TARGET 命中多个（strict mode 假失败的根因，D1）；
 * - TARGET_NOT_FOUND 一个都没命中（文案/角色变了）；
 * - UNREACHED 需要前置步骤才能到达该页面 —— 标记「未验证」，不算失败。
 * count=1 为通过，不落诊断。
 */
export const VALIDATE_DIAGNOSTIC_KINDS = ['AMBIGUOUS_TARGET', 'TARGET_NOT_FOUND', 'UNREACHED'] as const;
export type ValidateDiagnosticKind = (typeof VALIDATE_DIAGNOSTIC_KINDS)[number];
export const validateDiagnosticKindSchema = z.enum(VALIDATE_DIAGNOSTIC_KINDS);

/**
 * 候选命中项：count>1 时逐条给出候选定位器与命中数。
 * ref 是 MCP 侧句柄（browser_find 返回），拿不到时省略，不伪造。
 */
export const validateDiagnosticCandidateSchema = z
  .object({
    locator: z.string().min(1).max(2048),
    count: z.number().int().min(0).max(10000),
    ref: z.string().min(1).max(2048).optional(),
  })
  .strict();

export type ValidateDiagnosticCandidate = z.infer<typeof validateDiagnosticCandidateSchema>;

/** 单步预检诊断 */
export const validateDiagnosticSchema = z
  .object({
    /** steps[] 下标（0 起） */
    stepIndex: z.number().int().min(0).max(200),
    /** NL 行号（1 起，与 stepOrigin 口径一致）；手写 steps 无 NL 来源时为 null */
    stepOrigin: z.number().int().min(1).nullable(),
    kind: validateDiagnosticKindSchema,
    /** 候选命中（AMBIGUOUS_TARGET 时给出；其余情形可省略） */
    candidates: z.array(validateDiagnosticCandidateSchema).max(50).optional(),
    /** 消歧建议（中文，可直接展示给用户；如「用 filter({ hasText }) 收敛到唯一行」） */
    suggestion: z.string().min(1).max(2000).optional(),
  })
  .strict();

export type ValidateDiagnostic = z.infer<typeof validateDiagnosticSchema>;

/** 诊断列表上限：一个用例最多 200 步，诊断不超过步数 */
export const validateDiagnosticsSchema = z.array(validateDiagnosticSchema).max(200);

/** 定位策略 lint 档位（plan §4.14；off=不做、warn=只告警、error=阻断） */
export const LOCATOR_LINT_MODES = ['off', 'warn', 'error'] as const;
export type LocatorLintMode = (typeof LOCATOR_LINT_MODES)[number];
export const locatorLintModeSchema = z.enum(LOCATOR_LINT_MODES);

/** 定位 lint 缺省档位（服务层单一取值点）：warn —— 只告警不阻断，与 P0 的「没有 lint」相比不改变任何判定 */
export const DEFAULT_LOCATOR_LINT: LocatorLintMode = 'warn';

/**
 * runOptions.validate 子对象（plan §4.1「validate?: { resolveCheck?: boolean }」+ §4.14 locatorLint）。
 * - resolveCheck：预检开关，缺省 true（服务层按 RUN_VALIDATE_DEFAULTS 解析）；
 * - locatorLint：定位策略 lint 档位 off|warn|error，缺省 warn（只告警不阻断）；
 * - diagnostics：本次运行沿用的预检结论（validate 期算出、运行记录里留痕），缺省空数组。
 *   它是「只读回填」：运行前由框架写入，不接受调用方伪造阻断。
 */
export const runValidateOptionsSchema = z
  .object({
    resolveCheck: z.boolean().optional(),
    locatorLint: locatorLintModeSchema.optional(),
    diagnostics: validateDiagnosticsSchema.optional(),
  })
  .strict();

export type RunValidateOptions = z.infer<typeof runValidateOptionsSchema>;

/** validate 预检缺省值（服务层唯一取值点；schema 侧刻意保持 optional） */
export const RUN_VALIDATE_DEFAULTS = {
  resolveCheck: true,
  locatorLint: DEFAULT_LOCATOR_LINT,
  diagnostics: [],
} as const;

/** 解析本次运行生效的定位 lint 档位（缺省 warn；与 case.locatorPolicy 的静态检查配套） */
export function resolveLocatorLint(validate?: RunValidateOptions | null): LocatorLintMode {
  return validate?.locatorLint ?? RUN_VALIDATE_DEFAULTS.locatorLint;
}
