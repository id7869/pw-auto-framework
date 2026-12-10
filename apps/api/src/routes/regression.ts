/**
 * §6 回归路由：基线（Baseline）与对比（Comparison）。
 * 说明：`POST /comparisons` 的 data 是 Comparison 的超集（额外带 items 第一页），
 * 与 api-contract §6.2「201 Comparison（含 items 第一页）」一致；GET 单独返回 ComparisonDetail。
 */

import {
  baselineConfirmRequestSchema,
  baselineListQuerySchema,
  comparisonDetailQuerySchema,
  comparisonListQuerySchema,
  createBaselineRequestSchema,
  createComparisonRequestSchema,
  escalationRequestSchema,
  type BaselineConfirmRequest,
  type BaselineListQuery,
  type ComparisonDetailQuery,
  type ComparisonListQuery,
  type CreateBaselineRequest,
  type CreateComparisonRequest,
  type EscalationRequest,
} from '@pw-auto/contracts';
import { sendData } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { param } from './helpers.ts';

export function registerRegressionRoutes(router: Router, services: AppServices): void {
  router.get('/api/v1/baselines', (ctx) => {
    const query = ctx.query<BaselineListQuery>(baselineListQuerySchema);
    sendData(ctx.res, 200, services.baselines.list(query), ctx.requestId);
  });

  router.post('/api/v1/baselines', async (ctx) => {
    const body = await ctx.json<CreateBaselineRequest>(createBaselineRequestSchema);
    const created = services.baselines.create(body, ctx.actor);
    sendData(ctx.res, 201, created, ctx.requestId);
  });

  router.get('/api/v1/baselines/:baselineId', (ctx) => {
    sendData(ctx.res, 200, services.baselines.get(param(ctx, 'baselineId')), ctx.requestId);
  });

  router.post('/api/v1/baselines/:baselineId/default', (ctx) => {
    const updated = services.baselines.setDefault(param(ctx, 'baselineId'), ctx.actor);
    sendData(ctx.res, 200, updated, ctx.requestId);
  });

  router.post('/api/v1/baselines/:baselineId/archive', async (ctx) => {
    const body = await ctx.json<BaselineConfirmRequest>(baselineConfirmRequestSchema);
    const updated = services.baselines.archive(param(ctx, 'baselineId'), body.confirm, ctx.actor);
    sendData(ctx.res, 200, updated, ctx.requestId);
  });

  router.get('/api/v1/comparisons', (ctx) => {
    const query = ctx.query<ComparisonListQuery>(comparisonListQuerySchema);
    sendData(ctx.res, 200, services.comparisons.list(query), ctx.requestId);
  });

  router.post('/api/v1/comparisons', async (ctx) => {
    const body = await ctx.json<CreateComparisonRequest>(createComparisonRequestSchema);
    const detail = services.comparisons.create(body, ctx.actor);
    sendData(
      ctx.res,
      201,
      { ...detail.comparison, items: detail.items, nextCursor: detail.nextCursor, hasMore: detail.hasMore },
      ctx.requestId,
    );
  });

  /**
   * P0-4（plan §5 C1 / §7 升级门禁）：为一次失败申请「同层再试 / 升级下一档」。
   * 放行 201（登记一条 escalation 并给出下一档建议）；拒绝 409 HEAL_ESCALATION_REQUIRED / CHANNEL_EXHAUSTED。
   * 放在回归路由里的原因：它是「失败 → 重跑/修复」闭环的入口，与 baseline/comparison 同一批动作。
   */
  router.post('/api/v1/runs/:runId/escalations', async (ctx) => {
    const body = await ctx.json<EscalationRequest>(escalationRequestSchema);
    const decision = services.comparisons.requestEscalation(param(ctx, 'runId'), body, ctx.actor);
    sendData(ctx.res, 201, decision, ctx.requestId);
  });

  /**
   * P1-4（plan §5 C1；t30）：触发一轮自动升级（归因 → 选通道 → 重跑）。
   * 202 + decision；阶梯末端/超预算 → 409 CHANNEL_EXHAUSTED（details 带通道诊断报告）。
   * 放在回归路由里的原因与 t5 的 POST /escalations 一致：它是「失败 → 重跑/修复」闭环的入口。
   */
  router.post('/api/v1/runs/:runId/escalate', async (ctx) => {
    // t36：C1 在矩阵缺失时会先自己触发一次 probe 取证（异步），故这里要 await 后再回 202
    sendData(ctx.res, 202, await services.runs.escalateRound(param(ctx, 'runId'), ctx.actor), ctx.requestId);
  });

  router.get('/api/v1/comparisons/:comparisonId', (ctx) => {
    const query = ctx.query<ComparisonDetailQuery>(comparisonDetailQuerySchema);
    const detail = services.comparisons.get(param(ctx, 'comparisonId'), {
      itemsLimit: query.itemsLimit,
      itemsCursor: query.itemsCursor,
    });
    sendData(ctx.res, 200, detail, ctx.requestId);
  });
}