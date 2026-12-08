/**
 * v4：被测系统路由（CRUD + 系统级登录态设置/状态）。
 */

import {
  createSystemRequestSchema,
  patchSystemRequestSchema,
  putAuthSettingsRequestSchema,
  systemListQuerySchema,
  type CreateSystemRequest,
  type PatchSystemRequest,
  type PutAuthSettingsRequest,
  type SystemListQuery,
} from '@pw-auto/contracts';
import { z } from 'zod';
import { sendData, sendNoContent } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { param } from './helpers.ts';

/**
 * 事实基线写入体（plan §4.9）。api-local 契约：字段名与 FactRecord 一致，
 * 上限与 services/facts.ts 的 FACT_LIMITS 对齐（这里拦形状，语义校验在服务层，仍是一处口径）。
 */
export const putFactRequestSchema = z
  .object({
    url: z.string().min(1).max(2048),
    ariaSnapshot: z.string().min(1).max(200_000),
    keyLocators: z.array(z.string().min(1).max(2048)).max(50).optional(),
    domSignature: z.string().min(1).max(128).optional(),
    capturedAt: z.string().min(1).max(64).optional(),
  })
  .strict();

export type PutFactRequest = z.infer<typeof putFactRequestSchema>;

export function registerSystemRoutes(router: Router, services: AppServices): void {
  router.get('/api/v1/systems', (ctx) => {
    const query = ctx.query<SystemListQuery>(systemListQuerySchema);
    sendData(ctx.res, 200, services.systems.list(query), ctx.requestId);
  });

  router.post('/api/v1/systems', async (ctx) => {
    const body = await ctx.json<CreateSystemRequest>(createSystemRequestSchema);
    sendData(ctx.res, 201, services.systems.create(body), ctx.requestId);
  });

  router.get('/api/v1/systems/:systemId', (ctx) => {
    sendData(ctx.res, 200, services.systems.get(param(ctx, 'systemId')), ctx.requestId);
  });

  router.patch('/api/v1/systems/:systemId', async (ctx) => {
    const body = await ctx.json<PatchSystemRequest>(patchSystemRequestSchema);
    sendData(ctx.res, 200, services.systems.patch(param(ctx, 'systemId'), body), ctx.requestId);
  });

  router.delete('/api/v1/systems/:systemId', (ctx) => {
    services.systems.remove(param(ctx, 'systemId'));
    sendNoContent(ctx.res, ctx.requestId);
  });

  // ── 事实基线 Fact Base（plan §4.9；按 systemId + url 索引）────────────────
  router.get('/api/v1/systems/:systemId/facts', (ctx) => {
    const systemId = param(ctx, 'systemId');
    services.systems.get(systemId); // 系统不存在 → 404（不给「空事实列表」这种误导性成功）
    const url = ctx.url.searchParams.get('url');
    if (url !== null && url.trim() !== '') {
      sendData(ctx.res, 200, { systemId, facts: [services.facts.get(systemId, url)] }, ctx.requestId);
      return;
    }
    sendData(ctx.res, 200, services.facts.list(systemId), ctx.requestId);
  });

  // 历史快照（被 domSignature 变化顶掉的旧事实）：回答「结构什么时候变的」
  router.get('/api/v1/systems/:systemId/facts/history', (ctx) => {
    const systemId = param(ctx, 'systemId');
    services.systems.get(systemId);
    const url = ctx.url.searchParams.get('url');
    sendData(ctx.res, 200, services.facts.history(systemId, url ?? undefined), ctx.requestId);
  });

  router.put('/api/v1/systems/:systemId/facts', async (ctx) => {
    const systemId = param(ctx, 'systemId');
    services.systems.get(systemId);
    const body = await ctx.json<PutFactRequest>(putFactRequestSchema);
    sendData(ctx.res, 200, services.facts.put(systemId, body, ctx.actor), ctx.requestId);
  });

  // ── 系统级登录态 ────────────────────────────────────────────────────────
  router.get('/api/v1/systems/:systemId/auth', (ctx) => {
    sendData(ctx.res, 200, services.auth.settingsOf(param(ctx, 'systemId')), ctx.requestId);
  });

  router.put('/api/v1/systems/:systemId/auth', async (ctx) => {
    const body = await ctx.json<PutAuthSettingsRequest>(putAuthSettingsRequestSchema);
    sendData(ctx.res, 200, services.auth.putSettings(param(ctx, 'systemId'), body, ctx.actor), ctx.requestId);
  });

  router.post('/api/v1/systems/:systemId/auth/refresh', async (ctx) => {
    const profile = await services.auth.refresh(param(ctx, 'systemId'), ctx.actor);
    sendData(ctx.res, 200, { profile }, ctx.requestId);
  });

  router.post('/api/v1/systems/:systemId/auth/verify', async (ctx) => {
    const systemId = param(ctx, 'systemId');
    const settings = services.auth.settingsOf(systemId);
    const profileId = settings.profileId;
    if (profileId === null) {
      sendData(
        ctx.res,
        200,
        { ok: false, status: 'missing', verifiedAt: null, redirectedTo: null, reason: '该系统尚未绑定登录态档案' },
        ctx.requestId,
      );
      return;
    }
    sendData(ctx.res, 200, await services.auth.verify(profileId, ctx.actor), ctx.requestId);
  });
}
