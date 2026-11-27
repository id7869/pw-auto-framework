/**
 * §5 业务语义路由（v5，最终方案 §5.7/§5.8）。
 *
 * 端点：
 * - GET/POST           /api/v1/semantics
 * - GET/PATCH/DELETE   /api/v1/semantics/{semanticId}（PATCH 需 If-Match；DELETE 被引用 → 409 SEMANTIC_IN_USE）
 * - GET                /api/v1/semantics/{semanticId}/usage
 * - POST               /api/v1/semantics/{semanticId}/preview（试编译，只读、不落盘）
 * - GET/PUT/DELETE     /api/v1/semantics/{semanticId}/nl（与用例 NL 同构）
 * - POST/GET           /api/v1/semantics/{semanticId}/nl/generations
 * - GET                /api/v1/semantics/{semanticId}/nl/generations/{generationId}
 * - POST               …/accept|reject|cancel（7 态流转；accept 原子写 steps/params/stepOrigin）
 *
 * 队列/领取/提交保持与用例共用：GET /api/v1/nl/generations（可按 targetKind 过滤）、
 * POST /api/v1/nl/generations/{id}/claim|submit —— 任务本身已带 targetKind/targetId。
 */

import {
  acceptNlGenerationRequestSchema,
  createNlGenerationRequestSchema,
  createSemanticRequestSchema,
  nlGenerationListQuerySchema,
  patchSemanticRequestSchema,
  putNlRequestSchema,
  rejectNlGenerationRequestSchema,
  semanticListQuerySchema,
  type AcceptNlGenerationRequest,
  type CreateNlGenerationRequest,
  type CreateSemanticRequest,
  type NlGenerationListQuery,
  type PatchSemanticRequest,
  type PutNlRequest,
  type RejectNlGenerationRequest,
  type SemanticListQuery,
} from '@pw-auto/contracts';
import { sendData, sendNoContent } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { ifMatchOf, param } from './helpers.ts';

export function registerSemanticRoutes(router: Router, services: AppServices): void {
  // ── 语义资源 ────────────────────────────────────────────────────────────
  router.get('/api/v1/semantics', (ctx) => {
    const query = ctx.query<SemanticListQuery>(semanticListQuerySchema);
    sendData(ctx.res, 200, services.semantics.list(query), ctx.requestId);
  });

  router.post('/api/v1/semantics', async (ctx) => {
    const body = await ctx.json<CreateSemanticRequest>(createSemanticRequestSchema);
    sendData(ctx.res, 201, services.semantics.create(body, ctx.actor), ctx.requestId);
  });

  router.get('/api/v1/semantics/:semanticId', (ctx) => {
    sendData(ctx.res, 200, services.semantics.get(param(ctx, 'semanticId')), ctx.requestId);
  });

  router.patch('/api/v1/semantics/:semanticId', async (ctx) => {
    const version = ifMatchOf(ctx);
    const patch = await ctx.json<PatchSemanticRequest>(patchSemanticRequestSchema);
    const updated = services.semantics.patch(param(ctx, 'semanticId'), version, patch, ctx.actor);
    sendData(ctx.res, 200, updated, ctx.requestId);
  });

  router.delete('/api/v1/semantics/:semanticId', (ctx) => {
    services.semantics.remove(param(ctx, 'semanticId'), ctx.actor);
    sendNoContent(ctx.res, ctx.requestId);
  });

  router.get('/api/v1/semantics/:semanticId/usage', (ctx) => {
    sendData(ctx.res, 200, services.semantics.usage(param(ctx, 'semanticId')), ctx.requestId);
  });

  // 试编译：只读（不改库、不落盘），失败仍以统一错误信封返回（环路/超深/超限/缺参）
  router.post('/api/v1/semantics/:semanticId/preview', async (ctx) => {
    const preview = await services.semantics.preview(param(ctx, 'semanticId'));
    sendData(ctx.res, 200, preview, ctx.requestId);
  });

  // ── NL 文本（与用例 NL 同构）────────────────────────────────────────────
  router.get('/api/v1/semantics/:semanticId/nl', (ctx) => {
    sendData(ctx.res, 200, services.semantics.getNl(param(ctx, 'semanticId')), ctx.requestId);
  });

  router.put('/api/v1/semantics/:semanticId/nl', async (ctx) => {
    const body = await ctx.json<PutNlRequest>(putNlRequestSchema);
    sendData(ctx.res, 200, services.semantics.putNl(param(ctx, 'semanticId'), body.text, ctx.actor), ctx.requestId);
  });

  router.delete('/api/v1/semantics/:semanticId/nl', (ctx) => {
    services.semantics.removeNl(param(ctx, 'semanticId'), ctx.actor);
    sendNoContent(ctx.res, ctx.requestId);
  });

  // ── 生成任务（targetKind=semantic）──────────────────────────────────────
  router.post('/api/v1/semantics/:semanticId/nl/generations', async (ctx) => {
    const body = await ctx.json<CreateNlGenerationRequest>(createNlGenerationRequestSchema);
    const created = services.nlGenerations.createForTarget('semantic', param(ctx, 'semanticId'), body, ctx.actor);
    sendData(ctx.res, 202, created, ctx.requestId);
  });

  router.get('/api/v1/semantics/:semanticId/nl/generations', (ctx) => {
    const query = ctx.query<NlGenerationListQuery>(nlGenerationListQuerySchema);
    sendData(
      ctx.res,
      200,
      services.nlGenerations.listForTarget('semantic', param(ctx, 'semanticId'), query),
      ctx.requestId,
    );
  });

  router.get('/api/v1/semantics/:semanticId/nl/generations/:generationId', (ctx) => {
    const generation = services.nlGenerations.requireForTarget(
      'semantic',
      param(ctx, 'semanticId'),
      param(ctx, 'generationId'),
    );
    sendData(ctx.res, 200, generation, ctx.requestId);
  });

  router.post('/api/v1/semantics/:semanticId/nl/generations/:generationId/accept', async (ctx) => {
    const body = await ctx.json<AcceptNlGenerationRequest>(acceptNlGenerationRequestSchema);
    const result = services.nlGenerations.acceptForTarget(
      'semantic',
      param(ctx, 'semanticId'),
      param(ctx, 'generationId'),
      body,
      ctx.actor,
    );
    sendData(ctx.res, 200, result, ctx.requestId);
  });

  router.post('/api/v1/semantics/:semanticId/nl/generations/:generationId/reject', async (ctx) => {
    const body = await ctx.json<RejectNlGenerationRequest>(rejectNlGenerationRequestSchema);
    sendData(
      ctx.res,
      200,
      services.nlGenerations.rejectForTarget(
        'semantic',
        param(ctx, 'semanticId'),
        param(ctx, 'generationId'),
        body,
        ctx.actor,
      ),
      ctx.requestId,
    );
  });

  router.post('/api/v1/semantics/:semanticId/nl/generations/:generationId/cancel', (ctx) => {
    sendData(
      ctx.res,
      200,
      services.nlGenerations.cancelForTarget(
        'semantic',
        param(ctx, 'semanticId'),
        param(ctx, 'generationId'),
        ctx.actor,
      ),
      ctx.requestId,
    );
  });
}
