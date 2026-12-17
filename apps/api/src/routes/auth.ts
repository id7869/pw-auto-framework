/**
 * v4：登录态档案与状态路由。
 *
 * 上传路由是本项目唯一放宽请求体上限的路由（AUTH_LIMITS.maxBytes = 5 MiB），
 * 其余路由仍走全局 1 MiB（见 http/router.ts 的 RouteOptions.bodyLimitBytes）。
 */

import {
  AUTH_LIMITS,
  captureAuthProfileRequestSchema,
  paginationQuerySchema,
  uploadAuthProfileRequestSchema,
  type CaptureAuthProfileRequest,
  type PaginationQuery,
  type UploadAuthProfileRequest,
} from '@pw-auto/contracts';
import { AppError } from '../errors.ts';
import { sendData, sendNoContent } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { param } from './helpers.ts';

export function registerAuthRoutes(router: Router, services: AppServices): void {
  router.get('/api/v1/auth/profiles', (ctx) => {
    const query = ctx.query<PaginationQuery>(paginationQuerySchema);
    sendData(ctx.res, 200, services.auth.list(query), ctx.requestId);
  });

  // 唯一放宽上限的路由：storageState 可能到 5 MiB（其余路由仍 1 MiB）
  router.post(
    '/api/v1/auth/profiles',
    async (ctx) => {
      let body: UploadAuthProfileRequest;
      try {
        body = await ctx.json<UploadAuthProfileRequest>(uploadAuthProfileRequestSchema);
      } catch (error) {
        // v5：sidecar 入参非法 → AUTH_SESSION_SEED_INVALID（用户可纠正，契约 §3.6），
        // 其余字段问题仍是 VALIDATION_FAILED（不改变既有语义）。
        if (
          error instanceof AppError &&
          error.code === 'VALIDATION_FAILED' &&
          (error.details ?? []).some((detail) => detail.path.startsWith('sessionStorage'))
        ) {
          throw new AppError(
            'AUTH_SESSION_SEED_INVALID',
            'sessionStorage 侧路种子不合法：' + (error.details?.[0]?.message ?? '格式不正确'),
            error.details,
          );
        }
        throw error;
      }
      sendData(ctx.res, 201, services.auth.upload(body, ctx.actor), ctx.requestId);
    },
    { bodyLimitBytes: AUTH_LIMITS.maxBytes },
  );

  router.post('/api/v1/auth/profiles/capture', async (ctx) => {
    const body = await ctx.json<CaptureAuthProfileRequest>(captureAuthProfileRequestSchema);
    sendData(ctx.res, 201, await services.auth.capture(body, ctx.actor), ctx.requestId);
  });

  router.get('/api/v1/auth/profiles/:profileId', (ctx) => {
    sendData(ctx.res, 200, services.auth.get(param(ctx, 'profileId')), ctx.requestId);
  });

  router.delete('/api/v1/auth/profiles/:profileId', (ctx) => {
    services.auth.delete(param(ctx, 'profileId'), ctx.actor);
    sendNoContent(ctx.res, ctx.requestId);
  });

  router.post('/api/v1/auth/profiles/:profileId/verify', async (ctx) => {
    sendData(ctx.res, 200, await services.auth.verify(param(ctx, 'profileId'), ctx.actor), ctx.requestId);
  });

  // 状态视图（UI 徽标 / Healer 门禁）：systemId 必填
  router.get('/api/v1/auth/status', (ctx) => {
    const systemId = ctx.url.searchParams.get('systemId');
    if (systemId === null || systemId.trim() === '') {
      throw new AppError('VALIDATION_FAILED', '缺少查询参数 systemId', [{ path: 'systemId', message: '必填' }]);
    }
    sendData(ctx.res, 200, services.auth.status(systemId.trim()), ctx.requestId);
  });
}
