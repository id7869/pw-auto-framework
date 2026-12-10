/**
 * §1.x 官方对齐度量路由（v2 新增；P0-5 补口）。
 *
 * 只读端点：把 contracts 的官方对齐表（OFFICIAL_PARITY）运行期结果原样透出，
 * 供前端/CI 直接判断门禁是否达标；不在这里做任何二次分类、也不自己算指标。
 *
 * P0-5（方案 §12 第 6 条）补口：响应同时给**两条指标** ——
 *   classificationRate（归类率，coverage 是它的兼容别名）
 *   declarableCoverageRate（可声明化覆盖率，含分子/分母与坏载体明细）
 * 外加 neighborhoodViolations 明细与统一的门禁结论 gate.ok/reasons；
 * meta.capabilities.parity 与这里取自同一份 parityReportCore()，不重复实现。
 */

import { sendData } from '../http/respond.ts';
import type { Router } from '../http/router.ts';
import type { AppServices } from '../services/container.ts';
import { buildParityReport } from '../services/parity.ts';

export function registerParityRoutes(router: Router, services: AppServices): void {
  router.get('/api/v1/parity', (ctx) => {
    sendData(
      ctx.res,
      200,
      buildParityReport({
        detectedVersion: services.playwrightInfo.version,
        source: services.playwrightInfo.source,
      }),
      ctx.requestId,
    );
  });
}
