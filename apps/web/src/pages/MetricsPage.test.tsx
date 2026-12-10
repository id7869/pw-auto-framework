import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiProvider } from '../api/context.tsx';
import { Api } from '../api/endpoints.ts';
import { ApiClient } from '../api/http.ts';
import type { MetricsReport, PageResult, Run } from '../api/types.ts';
import { MetricsPage, WINDOW_SIZES, loadAutoCloseRate, loadRunWindow } from './MetricsPage.tsx';

function run(id: string): Run {
  return {
    id,
    kind: 'case',
    caseId: 'case_1',
    suiteId: null,
    datasetId: null,
    options: {
      retries: 1,
      workers: 1,
      timeoutMs: 60000,
      trace: 'retain-on-failure',
      screenshot: 'only-on-failure',
      video: 'off',
      headed: false,
      browser: 'chromium',
      failOnFlaky: false,
    },
    status: 'failed',
    queuePosition: null,
    requestedAt: '2026-12-09T02:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    cancelRequestedAt: null,
    exitCode: null,
    stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 0, durationMs: 0 },
    itemsCount: 0,
    artifactsCount: 0,
    environment: { node: '24', playwright: '1.65.0', browser: 'chromium', os: 'win32', timezone: 'Asia/Shanghai' },
    error: null,
    diagnostics: {
      playwrightCliPath: 'cli.js',
      command: [],
      specPath: null,
      reportPath: null,
      workspaceDir: '.',
      warnings: [],
    },
    idempotencyKey: null,
  };
}

function page(items: Run[], nextCursor: string | null): PageResult<Run> {
  return { items, nextCursor, hasMore: nextCursor !== null };
}

const emptyRunPage = { items: [], nextCursor: null, hasMore: false };

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

const api = new Api(
  new ApiClient({
    fetchImpl: (async () => jsonResponse(emptyRunPage)) as typeof fetch,
    getRetries: 0,
    sleep: async () => undefined,
  }),
);

describe('pages/MetricsPage：运行窗口取数', () => {
  it('窗口大小可选 100 / 200 / 300', () => {
    expect([...WINDOW_SIZES]).toEqual([100, 200, 300]);
  });

  it('逐页取满窗口（按 cursor 续取）', async () => {
    const calls: { limit?: number; cursor?: string; order?: string }[] = [];
    const first = Array.from({ length: 100 }, (_value, index) => run('run_a' + String(index)));
    const second = Array.from({ length: 100 }, (_value, index) => run('run_b' + String(index)));
    const fake = {
      listRuns: (query: { limit?: number; cursor?: string; order?: string } = {}) => {
        calls.push(query);
        const payload = query.cursor === undefined ? page(first, 'cursor_1') : page(second, null);
        return Promise.resolve({ ok: true as const, data: payload });
      },
    };
    const result = await loadRunWindow(fake as never, 200);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data).toHaveLength(200);
    expect(result.data[0]?.id).toBe('run_a0');
    expect(result.data[199]?.id).toBe('run_b99');
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ limit: 100, order: 'desc' });
    expect(calls[1]?.cursor).toBe('cursor_1');
  });

  it('窗口小于一页时按实际条数截断', async () => {
    const fake = {
      listRuns: () => Promise.resolve({ ok: true as const, data: page([run('run_1'), run('run_2')], null) }),
    };
    const result = await loadRunWindow(fake as never, 50);
    expect(result.ok && result.data.map((item) => item.id)).toEqual(['run_1', 'run_2']);
  });

  it('任一分页失败即整体失败（不拿半个窗口冒充全窗口）', async () => {
    const fake = {
      listRuns: () =>
        Promise.resolve({ ok: false as const, error: { code: 'HTTP_500', message: '读取失败', httpStatus: 500 } }),
    };
    const result = await loadRunWindow(fake as never, 100);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('HTTP_500');
  });
});

describe('pages/MetricsPage：SSR 骨架与空态', () => {
  it('页面骨架：标题、窗口卡、四类指标与矩阵区（无数据一律「未采集」）', () => {
    const html = renderToStaticMarkup(
      <ApiProvider api={api}>
        <MetricsPage />
      </ApiProvider>,
    );
    expect(html).toContain('度量看板');
    expect(html).toContain('统计窗口');
    expect(html).toContain('正在统计运行窗口…');
    expect(html).toContain('自动闭环率（C1）');
    expect(html).toContain('产品结论误判率（证据门）');
    expect(html).toContain('同层循环违规率');
    expect(html).toContain('通道矩阵复用率');
    expect(html).toContain('刷新指标');
    // B2：闭环率走后端端点（用例链路 / 全库），其余三类窗口口径必须单独标注「窗口 ≠ 全库」
    expect(html).toContain('用例链路（全库，GET /api/v1/metrics）');
    expect(html).toContain('最近 N 次运行（窗口，不是全库）');
    expect(html).toContain('正在读取 GET /api/v1/metrics');
    // 旧版本把窗口公式说成「与后端 SQL 同源」：这个假声明不得再出现
    expect(html).not.toContain('同源');
    // 四个指标卡都按「未采集」降级（不是 0%），且每张卡片自带时间窗
    expect(html).toContain('未采集');
    expect(html).toContain('最近 100 次运行（实际计入 0 次）');
    expect(html).toContain('同层循环分布：未采集');
    expect(html).toContain('证据门违规：未采集');
    expect(html).toContain('通道矩阵：未采集');
    expect(html).toContain('通道诊断：未采集');
    // 窗口未加载完时不得先给百分比
    expect(html).not.toContain('>0%<');
  });
});

/** GET /api/v1/metrics 的最小响应夹具（与后端 services/metrics.ts 同形状） */
function metricsReport(): MetricsReport {
  return {
    autoCloseRate: { closedCases: 3, failedCases: 4, rate: 0.75, note: '闭环率 75%（3/4 个用例）' },
    semantics: {
      numerator: 'closedCases：坏过、升级过、并且失败之后又跑通过的用例数',
      denominator: 'failedCases：至少失败过一次的用例数',
      unit: 'case',
      source: 'AUTO_CLOSE_RATE_SQL',
      rateDefinition: 'rate = closedCases / failedCases；failedCases=0 → null',
    },
    generatedAt: '2026-12-10T02:00:00.000Z',
  };
}

describe('pages/MetricsPage：自动闭环率读 GET /api/v1/metrics（B2）', () => {
  it('端点有数据：一次请求取回端点响应（页面不再用窗口 run 列表算这个数）', async () => {
    let calls = 0;
    const fake = {
      metrics: () => {
        calls += 1;
        return Promise.resolve({ ok: true as const, data: metricsReport() });
      },
    };
    const result = await loadAutoCloseRate(fake as never);
    expect(calls).toBe(1);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.autoCloseRate).toMatchObject({ closedCases: 3, failedCases: 4, rate: 0.75 });
  });

  it('端点失败（旧后端没有该路由）：结构化错误，页面据此显示「未采集」而不是 0%', async () => {
    const api = new Api(
      new ApiClient({
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ error: { code: 'NOT_FOUND', message: '资源不存在或已删除', requestId: 'req_1' } }),
            { status: 404, headers: { 'Content-Type': 'application/json' } },
          )) as typeof fetch,
        getRetries: 0,
        sleep: async () => undefined,
      }),
    );
    const result = await loadAutoCloseRate(api);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('NOT_FOUND');
    expect(result.error.httpStatus).toBe(404);
  });

  it('页面源码：闭环率走端点；不再有本地 run 级公式；不再声称与后端 SQL 同源', () => {
    const source = readFileSync(new URL('./MetricsPage.tsx', import.meta.url), 'utf8');
    expect(source).toContain('loadAutoCloseRate');
    expect(source).toContain('autoCloseRateStateOf');
    expect(source).toContain('/api/v1/metrics');
    expect(source).not.toContain('autoCloseMetric(');
    expect(source).not.toContain('同源');
    expect(source).toContain('窗口 ≠ 全库');
  });
});
