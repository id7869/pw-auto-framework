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
import { sendData, sendNoContent } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { param } from './helpers.ts';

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
