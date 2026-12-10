/**
 * P0-2 归因回读（HTTP 面）：GET /runs/{id} 与 GET /runs/{id}/items 必须带 attribution。
 *
 * 为什么要一条 HTTP 用例：仓储层单测只证明「列能读」，这条证明「收口 → 落库 → 接口回显」整条链通。
 * 断言口径刻意包含「当前证据不足 → unknown + 证据不足」：P0-2 还没采网络/交互/矩阵证据，
 * 引擎跑出来的失败项此刻就该老实说不知道，而不是编一个维度。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { ATTRIBUTION_INSUFFICIENT_EVIDENCE } from '@pw-auto/contracts';
import { call, cleanupDir, dataOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

const TIMEOUT_MESSAGE = 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")';

describe('归因回读（HTTP）', () => {
  it('失败运行的 run 与 item 都能回读到 attribution（证据不足时是 unknown）', async () => {
    const engine = createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } });
    const testApi = await startApi({ engine });
    api = testApi;

    const caseResponse = await call<{ data: { id: string } }>(testApi.baseUrl, 'POST', '/api/v1/cases', {
      name: '检索客户',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
    });
    expect(caseResponse.status).toBe(201);
    const caseId = dataOf(caseResponse).id;

    const created = await call<{ data: { id: string } }>(testApi.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    const runId = dataOf(created).id;

    const run = await waitFor(
      () => call<{ data: Record<string, any> }>(testApi.baseUrl, 'GET', `/api/v1/runs/${runId}`),
      (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
      8000,
    );
    expect(run.body.data.status).toBe('failed');

    // 运行级归因（对失败项的归纳）
    const runAttribution = run.body.data.attribution as { dimension: string; signals: string[]; note?: string };
    expect(runAttribution).toBeDefined();
    expect(runAttribution.dimension).toBe('unknown');
    expect(runAttribution.signals).toEqual([]);
    expect(runAttribution.note?.startsWith(ATTRIBUTION_INSUFFICIENT_EVIDENCE)).toBe(true);

    // 逐项归因（同一个失败项）
    const items = await call<{
      data: { items: { itemKey: string; outcome: string; attribution?: { dimension: string; signals: string[]; note?: string } }[] };
    }>(testApi.baseUrl, 'GET', `/api/v1/runs/${runId}/items`);
    expect(items.status).toBe(200);
    const item = items.body.data.items[0]!;
    expect(item.outcome).toBe('unexpected');
    expect(item.attribution?.dimension).toBe('unknown');
    expect(item.attribution?.signals).toEqual([]);
    expect(item.attribution?.note?.startsWith(ATTRIBUTION_INSUFFICIENT_EVIDENCE)).toBe(true);
  });
});
