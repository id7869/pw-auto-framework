/**
 * 基线变更台账（Run Baseline Changes）DTO —— contracts v3 补丁（t15）。
 *
 * 权威来源（不发明字段，逐项对齐 api 实际返回）：
 * - apps/api/src/repositories/baseline-changes.ts # BaselineChangeRecord；
 * - apps/api/src/services/runs.ts # baselineChanges()：返回 { runId, items: BaselineChangeRecord[] }；
 * - apps/api/src/routes/runs.ts：GET /api/v1/runs/:runId/baseline-changes（只读端点）。
 *
 * 为什么单独成文件而不是塞进 run.ts：runSchema 是 .strict() 且不含该字段，
 * 台账以独立只读端点暴露；DTO 也独立，避免污染 Run 资源形状。
 * 原先 apps/web 因 contracts 未定义而镜像声明了一份（t5），本文件收口后 web 应直接引用这里的类型
 * （apps 侧改动不在本任务范围）。
 */

import { z } from 'zod';
import { isoDateTimeSchema, resourceIdSchema } from './common.ts';
import { UPDATE_SNAPSHOT_MODES } from './run.ts';

/** 逐文件变更类型（与 api 服务层 BaselineChangeKind 完全一致） */
export const BASELINE_CHANGE_KINDS = ['added', 'updated', 'removed'] as const;
export type BaselineChangeKind = (typeof BASELINE_CHANGE_KINDS)[number];
export const baselineChangeKindSchema = z.enum(BASELINE_CHANGE_KINDS);

/**
 * 单个文件的一条基线变更。
 *
 * 字段对照（api → 契约，全部必填，无可选字段）：
 * | api（BaselineChangeRecord） | 契约字段   | 约束 |
 * |---|---|---|
 * | runId                       | runId      | 资源 id |
 * | caseId                      | caseId     | 资源 id 或 null（套件/系统级变更无归属用例） |
 * | path                        | path       | 非空，≤2048 |
 * | change                      | change     | added / updated / removed |
 * | sha256                      | sha256     | 64 位小写十六进制 |
 * | sizeBytes                   | sizeBytes  | 非负整数 |
 * | mode                        | mode       | none / missing / all（= 运行选项 updateSnapshots ?? 'none'） |
 * | createdAt                   | createdAt  | UTC ISO-8601 毫秒（api 用 new Date().toISOString()） |
 */
export const runBaselineChangeSchema = z
  .object({
    runId: resourceIdSchema,
    caseId: resourceIdSchema.nullable(),
    /** 相对运行工作区的快照文件路径（POSIX 分隔符） */
    path: z.string().min(1).max(2048),
    change: baselineChangeKindSchema,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    sizeBytes: z.number().int().nonnegative(),
    /** 本次运行请求的快照更新策略（api 侧 = run.options.updateSnapshots ?? 'none'） */
    mode: z.enum(UPDATE_SNAPSHOT_MODES),
    createdAt: isoDateTimeSchema,
  })
  .strict();

export type RunBaselineChange = z.infer<typeof runBaselineChangeSchema>;

/**
 * 台账响应：{ runId, items }。
 * 刻意不加 total / 分页：api 该端点一次返回该运行的全部台账行，没有分页与总数（不发明字段）。
 */
export const runBaselineChangeListSchema = z
  .object({
    runId: resourceIdSchema,
    items: z.array(runBaselineChangeSchema).max(10000),
  })
  .strict();

export type RunBaselineChangeList = z.infer<typeof runBaselineChangeListSchema>;
