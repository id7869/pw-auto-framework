/**
 * §1 健康与元信息路由。
 * - `GET /api/health`（webServer 探活，例外不带 v1）
 * - `GET /api/v1/meta`（前端设置页 / e2e 断言）
 */

import {
  AGENT_ENTRIES,
  APP_NAME,
  APP_VERSION,
  SEMANTIC_LIMITS,
  STEP_ACTIONS,
  TARGET_OPS,
  type HealthResponse,
  type MetaResponse,
} from '@pw-auto/contracts';
import { BODY_LIMIT_BYTES } from '../config.ts';
import { sendData } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import { metaVersionFields } from '../official.ts';
import type { AppServices } from '../services/container.ts';
import { paritySummary } from '../services/parity.ts';

const startedAt = Date.now();

export function registerMetaRoutes(router: Router, services: AppServices): void {
  router.get('/api/health', (ctx) => {
    const db = services.healthCheck();
    const payload: HealthResponse = {
      status: db === 'ok' ? 'ok' : 'degraded',
      uptimeMs: Date.now() - startedAt,
      db,
      version: APP_VERSION,
    };
    sendData(ctx.res, 200, payload, ctx.requestId);
  });

  router.get('/api/v1/meta', (ctx) => {
    const config = services.config;
    // 启动时已探测并缓存（createServices 预热）；这里只读缓存，不重复 spawn 子进程。
    // 版本来源（cli|fallback）与失败原因由 metaVersionFields 统一构造，fallback 时必带 playwrightVersionError。
    const versionFields = metaVersionFields(services.playwrightInfo);
    const payload: MetaResponse = {
      app: { name: APP_NAME },
      versions: {
        node: process.versions.node,
        ...versionFields,
        browser: { name: config.browser },
        os: `${process.platform}-${process.arch}-${process.release?.name ?? 'unknown'}`,
      },
      limits: {
        runTimeoutMs: config.runTimeoutMs,
        caseTimeoutMs: config.caseTimeoutMs,
        maxConcurrentRuns: config.maxConcurrentRuns,
        keepRuns: config.keepRuns,
        bodyLimitBytes: BODY_LIMIT_BYTES,
      },
      env: {
        bindHost: config.bindHost,
        port: config.port,
        dataDir: config.dataDir,
        // 前端类型为 string；未启用静态托管时给空串（不虚构路径）
        staticDir: config.staticDir ?? '',
        corsOrigins: [...config.corsOrigins],
      },
      capabilities: {
        mcp: { enabled: services.surfaces.mcp !== null, sessions: services.mcp.activeSessionCount() },
        cli: { enabled: services.surfaces.cli !== null, unsafeEnabled: config.enableUnsafeTools },
        agents: { entries: [...AGENT_ENTRIES] },
        sse: true,
        unsafeTools: config.enableUnsafeTools,
        // v5：业务语义（多步骤组合复用）——只读统计 + 编译期硬上限（契约已声明，不再用交叉类型绕过）
        semantics: {
          enabled: true,
          count: services.semantics.count(),
          maxDepth: SEMANTIC_LIMITS.maxDepth,
          maxExpandedSteps: SEMANTIC_LIMITS.maxExpandedSteps,
        },
        // v4：被测系统与登录态能力（capture 明细按环境探测，不虚构）
        auth: {
          // v4 M11：总开关关闭时对外声明不可用（注入也会被 planForCase 关闭）
          enabled: config.authEnabled !== false && services.engine.engine !== null,
          systems: services.systems.count(),
          capture: {
            upload: true,
            cli: services.surfaces.cli !== null,
            mcp: false,
            localBrowser: config.authAllowLocalBrowser,
          },
        },
        // v2 增量：结构化动作/目标算子计数 + 官方对齐摘要（与 /api/v1/parity 同源）。
        // contracts 的 metaResponseSchema 已收录这两个键（capabilities.steps / capabilities.parity），
        // 因此这里不再需要 as 断言，整包由 MetaResponse 类型 + 单测的 strict 契约双重校验。
        // P0-5 补口（t15）：parity 摘要现在并列透出两条指标（classificationRate / declarableCoverageRate
        // + declarable 分子分母 + gateOk），数值全部来自 paritySummary() 对同一 parityReportCore() 的投影，
        // meta 侧不重算；coverage 保留为 classificationRate 的兼容别名。
        steps: { actions: STEP_ACTIONS.length, targetOps: TARGET_OPS.length },
        parity: paritySummary(),
      },
    };
    sendData(ctx.res, 200, payload, ctx.requestId);
  });
}