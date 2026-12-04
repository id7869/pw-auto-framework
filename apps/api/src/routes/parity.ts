/**
 * §1.x 官方对齐度量路由（v2 新增）。
 *
 * 只读端点：把 contracts 的官方对齐表（OFFICIAL_PARITY）运行期结果原样透出，
 * 供前端/CI 直接判断「未归类官方成员 = 0」；不在这里做任何二次分类。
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
