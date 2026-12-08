/**
 * §2 用例路由 + §3 数据集路由。
 */

import {
  caseListQuerySchema,
  createCaseRequestSchema,
  createDatasetRequestSchema,
  datasetRowListQuerySchema,
  paginationQuerySchema,
  patchCaseRequestSchema,
  patchDatasetRequestSchema,
  putDatasetRowsRequestSchema,
  validateCaseRequestSchema,
  type CaseListQuery,
  type LocatorLintMode,
  type CreateCaseRequest,
  type CreateDatasetRequest,
  type DatasetRowListQuery,
  type PaginationQuery,
  type PatchCaseRequest,
  type PatchDatasetRequest,
  type PutDatasetRowsRequest,
  type ValidateCaseRequest,
} from '@pw-auto/contracts';
import { AppError } from '../errors.ts';
import { sendData, sendNoContent } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { flakyWindowOf, ifMatchOf, param } from './helpers.ts';

/**
 * 预检开关解析（plan §4.1「可用 validate.resolveCheck=false 回退」）。
 * 只有显式 false/0 才关闭；缺省/其它值一律 undefined（= 用 RUN_VALIDATE_DEFAULTS，默认开）。
 */
export function resolveCheckQuery(raw: string | null): boolean | undefined {
  if (raw === null) return undefined;
  const value = raw.trim().toLowerCase();
  if (value === 'false' || value === '0' || value === 'off') return false;
  if (value === 'true' || value === '1' || value === 'on') return true;
  return undefined;
}

/**
 * 定位 lint 档位解析（plan §4.14）。
 * 只认 off/warn/error；缺省或其它值一律 undefined（= 用 RUN_VALIDATE_DEFAULTS，默认 warn）。
 * 与 resolveCheckQuery 同口径：走 query 而不进 body —— validateCaseRequestSchema 是 .strict()，
 * 不能为了一个调试开关去改请求体契约。
 */
export function locatorLintQuery(raw: string | null): LocatorLintMode | undefined {
  if (raw === null) return undefined;
  const value = raw.trim().toLowerCase();
  return value === 'off' || value === 'warn' || value === 'error' ? value : undefined;
}

export function registerCaseRoutes(router: Router, services: AppServices): void {
  // ── 用例 ────────────────────────────────────────────────────────────────
  router.get('/api/v1/cases', (ctx) => {
    const query = ctx.query<CaseListQuery>(caseListQuerySchema);
    sendData(ctx.res, 200, services.cases.list(query), ctx.requestId);
  });

  router.post('/api/v1/cases', async (ctx) => {
    const body = await ctx.json<CreateCaseRequest>(createCaseRequestSchema);
    const created = services.cases.create(body, ctx.actor);
    sendData(ctx.res, 201, created, ctx.requestId);
  });

  router.get('/api/v1/cases/:caseId', (ctx) => {
    sendData(ctx.res, 200, services.cases.get(param(ctx, 'caseId')), ctx.requestId);
  });

  router.patch('/api/v1/cases/:caseId', async (ctx) => {
    const version = ifMatchOf(ctx);
    const patch = await ctx.json<PatchCaseRequest>(patchCaseRequestSchema);
    const updated = services.cases.patch(param(ctx, 'caseId'), version, patch, ctx.actor);
    sendData(ctx.res, 200, updated, ctx.requestId);
  });

  router.delete('/api/v1/cases/:caseId', (ctx) => {
    services.cases.remove(param(ctx, 'caseId'), ctx.actor);
    sendNoContent(ctx.res, ctx.requestId);
  });

  router.post('/api/v1/cases/:caseId/validate', async (ctx) => {
    const body = await ctx.json<ValidateCaseRequest>(validateCaseRequestSchema);
    // v3：预检开关走 query（validateCaseRequestSchema 是 .strict() 且只声明 datasetId，
    // 不能往 body 里塞新键；query 不参与 body 契约，回退语义见 RUN_VALIDATE_DEFAULTS）。
    const result = await services.cases.validate(param(ctx, 'caseId'), body.datasetId, {
      resolveCheck: resolveCheckQuery(ctx.url.searchParams.get('resolveCheck')),
      locatorLint: locatorLintQuery(ctx.url.searchParams.get('locatorLint')),
    });
    sendData(ctx.res, 200, result, ctx.requestId);
  });

  // P1（plan §4.8）：用例级 flaky 历史（近 N 次 run 逐条 + 汇总）。
  // 只统计「该用例单独跑」的 run（kind=case）：suite run 里没有单用例的稳定身份，混进来会污染曲线。
  router.get('/api/v1/cases/:caseId/flaky-history', (ctx) => {
    const caseId = param(ctx, 'caseId');
    services.cases.get(caseId); // 404 语义与其它 case 子资源一致
    const window = flakyWindowOf(ctx.url.searchParams.get('window'));
    sendData(ctx.res, 200, services.flaky.historyForCase(caseId, window), ctx.requestId);
  });

  // ── 数据集（case 级） ──────────────────────────────────────────────────
  router.get('/api/v1/cases/:caseId/datasets', (ctx) => {
    const query = ctx.query<PaginationQuery>(paginationQuerySchema);
    sendData(ctx.res, 200, services.datasets.listForCase(param(ctx, 'caseId'), query), ctx.requestId);
  });

  router.post('/api/v1/cases/:caseId/datasets', async (ctx) => {
    const body = await ctx.json<CreateDatasetRequest>(createDatasetRequestSchema);
    const created = services.datasets.create(param(ctx, 'caseId'), body, ctx.actor);
    sendData(ctx.res, 201, created, ctx.requestId);
  });

  // ── 数据集（独立资源） ─────────────────────────────────────────────────
  router.get('/api/v1/datasets/:datasetId', (ctx) => {
    sendData(ctx.res, 200, services.datasets.get(param(ctx, 'datasetId')), ctx.requestId);
  });

  router.patch('/api/v1/datasets/:datasetId', async (ctx) => {
    const body = await ctx.json<PatchDatasetRequest>(patchDatasetRequestSchema);
    const name = body.name;
    if (name === undefined) {
      // schema 已 refine 拦截；这里保留显式防御，避免未来放宽 schema 时静默变成空操作
      throw new AppError('VALIDATION_FAILED', '至少提供一个待更新字段（name）', [
        { path: 'name', message: '至少提供一个待更新字段' },
      ]);
    }
    const updated = services.datasets.rename(param(ctx, 'datasetId'), name, ctx.actor);
    sendData(ctx.res, 200, updated, ctx.requestId);
  });

  router.delete('/api/v1/datasets/:datasetId', (ctx) => {
    services.datasets.remove(param(ctx, 'datasetId'), ctx.actor);
    sendNoContent(ctx.res, ctx.requestId);
  });

  router.get('/api/v1/datasets/:datasetId/rows', (ctx) => {
    const query = ctx.query<DatasetRowListQuery>(datasetRowListQuerySchema);
    sendData(ctx.res, 200, services.datasets.rows(param(ctx, 'datasetId'), query), ctx.requestId);
  });

  router.put('/api/v1/datasets/:datasetId/rows', async (ctx) => {
    const body = await ctx.json<PutDatasetRowsRequest>(putDatasetRowsRequestSchema);
    const updated = services.datasets.replaceRows(param(ctx, 'datasetId'), body, ctx.actor);
    sendData(ctx.res, 200, updated, ctx.requestId);
  });
}