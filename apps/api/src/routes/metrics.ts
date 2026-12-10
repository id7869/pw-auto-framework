/**
 * 只读度量路由（评审 B2）。
 *
 * - `GET /api/v1/metrics`：自动闭环率（**用例链路**口径）+ 口径说明 + 生成时间。
 *
 * 为什么单开一个端点：AUTO_CLOSE_RATE_SQL 之前只被单测调用，看板拿不到生产数字；
 * 这里把它接出来，口径仍然只有 escalation.ts 那一份（本路由不写任何统计逻辑）。
 *
 * 纪律：只读 —— 不写库、不建 run、不触发 probe/升级；无鉴权变更（与其它只读 GET 一致）。
 */

import { sendData } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { buildMetrics } from '../services/metrics.ts';

export function registerMetricsRoutes(router: Router, services: AppServices): void {
  router.get('/api/v1/metrics', (ctx) => {
    sendData(ctx.res, 200, buildMetrics(services.db), ctx.requestId);
  });
}
