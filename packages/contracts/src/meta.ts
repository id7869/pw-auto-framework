/**
 * 元信息（GET /api/v1/meta）与能力开关合同。
 * 权威来源：docs/api-contract.md §1.2。
 *
 * 注意：`env` 只暴露绑定地址/端口/数据目录等非敏感信息，**禁止**任何密钥。
 */

import { z } from 'zod';
import { BROWSERS } from './run.ts';
import { agentEntrySchema } from './nl.ts';
import { parityMetaSummarySchema } from './parity.ts';

export const metaResponseSchema = z
  .object({
    app: z
      .object({
        name: z.string().min(1),
      })
      .strict(),
    versions: z
      .object({
        node: z.string().min(1),
        playwright: z.string().min(1),
        playwrightCliPath: z.string(),
        /**
         * 版本来源（增量字段）：
         * - `cli`：启动时执行 `node <cli.js> --version` 解析得到的真实版本；
         * - `fallback`：探测失败，回退到冻结常量（此时 `playwrightVersionError` 给出原因）。
         */
        playwrightSource: z.enum(['cli', 'fallback']).optional(),
        playwrightVersionError: z.string().optional(),
        browser: z
          .object({
            name: z.string().min(1),
            channel: z.string().optional(),
            version: z.string().optional(),
          })
          .strict(),
        os: z.string().min(1),
      })
      .strict(),
    limits: z
      .object({
        runTimeoutMs: z.number().int().positive(),
        caseTimeoutMs: z.number().int().positive(),
        maxConcurrentRuns: z.number().int().min(1).max(2),
        keepRuns: z.number().int().min(5),
        bodyLimitBytes: z.number().int().positive(),
      })
      .strict(),
    env: z
      .object({
        bindHost: z.string().min(1),
        port: z.number().int().min(1).max(65535),
        dataDir: z.string().min(1),
        staticDir: z.string().nullable(),
        corsOrigins: z.array(z.string()),
      })
      .strict(),
    capabilities: z
      .object({
        mcp: z
          .object({
            enabled: z.boolean(),
            sessions: z.number().int().nonnegative(),
          })
          .strict(),
        cli: z
          .object({
            enabled: z.boolean(),
            unsafeEnabled: z.boolean(),
          })
          .strict(),
        agents: z
          .object({
            /** 用户裁定：仅三入口（claude/codex/deepseek），不再暴露 6 loop */
            entries: z.array(agentEntrySchema),
          })
          .strict(),
        sse: z.boolean(),
        unsafeTools: z.boolean(),
        /**
         * v4 增量（保持 optional，纯增量）：被测系统与登录态能力。
         * 旧响应（不返回该字段）仍然合法；t5 装配后恒返回。
         */
        auth: z
          .object({
            enabled: z.boolean(),
            /** 已配置的被测系统数量（只读统计；不含名称/地址） */
            systems: z.number().int().nonnegative(),
            capture: z
              .object({
                /** 手工上传 storageState */
                upload: z.boolean(),
                /** 官方 CLI state-save（P0 实测：仅 cookies + localStorage） */
                cli: z.boolean(),
                /** 官方 MCP storage 能力组 */
                mcp: z.boolean(),
                /** 本机浏览器 CDP 抓取（唯一可能带 IndexedDB 的通道） */
                localBrowser: z.boolean(),
              })
              .strict(),
          })
          .strict()
          .optional(),
        /**
         * v5 增量（保持 optional，纯增量）：业务语义（多步骤组合复用）。
         * 旧响应（不返回该字段）仍然合法；语义能力装配后恒返回。
         */
        semantics: z
          .object({
            enabled: z.boolean(),
            /** 已装配的（未软删）业务语义数量：只读统计（可选，不虚构） */
            count: z.number().int().nonnegative().optional(),
            /** 编译期展开深度上限（与 SEMANTIC_LIMITS.maxDepth 同源，禁止写死不同数字） */
            maxDepth: z.number().int().min(1),
            /** 编译期展开后的原子步骤上限（SEMANTIC_LIMITS.maxExpandedSteps） */
            maxExpandedSteps: z.number().int().min(1),
          })
          .strict()
          .optional(),
        /**
         * v2 增量（保持 optional，纯增量）：结构化动作与目标算子的计数。
         * 旧响应（不返回该字段）仍然合法；apps/api 装配后恒返回（与 STEP_ACTIONS / TARGET_OPS 同源）。
         */
        steps: z
          .object({
            /** STEP_ACTIONS 个数（结构化动作总数） */
            actions: z.number().int().positive(),
            /** TARGET_OPS 个数（pipeline 算子总数） */
            targetOps: z.number().int().positive(),
          })
          .strict()
          .optional(),
        /**
         * v2 增量（保持 optional，纯增量）：官方对齐摘要（与 GET /api/v1/parity 同源）。
         * 完整明细在 /api/v1/parity，这里只放能一眼判断「有没有漏归类」的计数。
         */
        parity: parityMetaSummarySchema.optional(),
      })
      .strict(),
  })
  .strict();

export type MetaResponse = z.infer<typeof metaResponseSchema>;

export const browserNameSchema = z.enum(BROWSERS);

/** 服务端能力探测结果（内部用，同时决定 /meta 的 enabled 字段） */
export interface SurfaceAvailability {
  /** v4 增量：被测系统 + 登录态能力（capture 明细由服务层按环境探测） */
  auth: boolean;
  mcp: boolean;
  cli: boolean;
  agents: boolean;
  sse: boolean;
  unsafeTools: boolean;
  reasons: Record<string, string>;
}