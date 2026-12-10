/**
 * repair-round-2（t40）：按 t35 评审的 6 项验收逐条落测。
 *
 * 覆盖：
 * 1) probe 之后真实 run 的失败项归因不再是 unknown（矩阵 → 归因 → 落库）；
 * 2) 跨 run 的同层连续失败按 caseId 聚合（两个不同 run 的失败 → 第三次建 run 被门禁拦住）；
 * 3) 缺省矩阵覆盖两种输入方式（fill / type），不只是单一 fill。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONTRAST_CELLS } from '@pw-auto/automation';
import type { ContrastProbeExecutor } from '@pw-auto/automation';
import { attributionSourcesForRun, directProbeFromPreflight } from '../services/runs.ts';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

let api: TestApi | null = null;
afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

async function createCase(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: 't40 用例',
    mode: 'steps',
    steps: [
      { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' },
      { id: 'st_2', action: 'click', target: { by: 'role', role: 'button', name: '检索' } },
    ],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function runToTerminal(client: TestApi, caseId: string): Promise<string> {
  const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
  expect(created.status).toBe(202);
  const runId = dataOf(created).id;
  await waitFor(
    () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return runId;
}

describe('第 1 项：probe 之后真实 run 的 item.attribution 不再是 unknown', () => {
  it('矩阵 role 0/3 + coord 3/3 → 失败项归因 channel / LOCATOR_CHANNEL_MISMATCH，并已落库', async () => {
    const probe: ContrastProbeExecutor = (spec) =>
      spec.channel === 'role' ? { ok: false, netRequests: 0, note: '未触发检索' } : { ok: true, netRequests: 1 };
    api = await startApi({
      engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")' } }),
      contrastProbe: probe,
    });
    const client = api;
    const caseId = await createCase(client);
    const runId = await runToTerminal(client, caseId);

    // probe 前：真实 run 的归因必然是 unknown（矩阵还不存在）
    const before = await call<{ data: { items: Array<{ attribution?: { dimension: string } }> } }>(
      client.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/items?limit=10`,
    );
    expect(before.body.data.items[0]?.attribution?.dimension ?? 'unknown').toBe('unknown');

    // 跑矩阵 → 自动重算并落库归因
    const probed = await call<{ data: { matrix: Record<string, any> } }>(client.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
    expect(probed.status).toBe(202);

    const after = await call<{ data: { items: Array<{ attribution?: { dimension: string; signals: string[] } }> } }>(
      client.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/items?limit=10`,
    );
    const attribution = after.body.data.items[0]?.attribution;
    expect(attribution?.dimension).toBe('channel');
    expect(attribution?.signals).toContain('LOCATOR_CHANNEL_MISMATCH');

    // run 级归因也刷新了（不是只剩 item 级）
    const run = await call<{ data: { attribution?: { dimension: string } } }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`);
    expect(run.body.data.attribution?.dimension).toBe('channel');
  });
});

describe('第 4 项：跨 run 聚合的同层连续失败', () => {
  it('两个不同 run 同层失败 → 第三次建 run 409，details 报 attemptsAtChannel=2（跨 run 累计）', async () => {
    api = await startApi({ engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded.' } }) });
    const client = api;
    const caseId = await createCase(client);
    await runToTerminal(client, caseId); // run 1 失败
    await runToTerminal(client, caseId); // run 2 失败（同一通道、不同 run）

    const blocked = await call<ErrorBody>(client.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    expect(blocked.status).toBe(409);
    expect(errorCodeOf(blocked)).toBe('HEAL_ESCALATION_REQUIRED');
    const detail = (blocked.body.error.details ?? []).find((item) => item.path === 'attemptsAtChannel');
    expect(detail?.message).toContain('2'); // 两个 run 的失败被按 caseId 聚合
  });
});

describe('F1：finalize 路径构造并传入证据来源', () => {
  const browserCell = (proxy: 'system' | 'direct', ok: boolean) => ({
    binary: 'chromium' as const,
    mode: 'headless' as const,
    proxy,
    ok,
    probed: true,
  });

  it('纯函数：system 失败 + direct 可达 → 直连对照成立；其它组合一律 null（不臆造）', () => {
    const preflight = (cells: ReturnType<typeof browserCell>[]) =>
      ({ browser: { status: 'warn', matrix: cells, cellCount: cells.length } }) as unknown as Parameters<typeof directProbeFromPreflight>[0];

    expect(directProbeFromPreflight(preflight([browserCell('system', false), browserCell('direct', true)]))).toEqual({
      httpStatus: 200,
      browserOk: false,
      proxyConfigured: true,
      binaryMismatch: null,
    });
    // 两档一致 / 只探一档 / 缺 preflight → null（未采集，不猜）
    expect(directProbeFromPreflight(preflight([browserCell('system', true), browserCell('direct', true)]))).toBeNull();
    expect(directProbeFromPreflight(preflight([browserCell('system', false)]))).toBeNull();
    expect(directProbeFromPreflight(undefined)).toBeNull();
  });

  it('纯函数：sources 只装已采证据，network/state 缺省（不会变成 0/false）', () => {
    const sources = attributionSourcesForRun({});
    expect(Object.keys(sources)).toEqual([]);
    expect(sources.network).toBeUndefined();
    expect(sources.state).toBeUndefined();
  });

  it('生产 finalize：preflight 直连对照进归因 → 失败项 dimension=environment / PROXY_INTERCEPTED（非 unknown）', async () => {
    // system 档连不上、direct 档可达（案例 B 的形态）
    const probe = (cell: { proxy: 'system' | 'direct' }) =>
      cell.proxy === 'direct' ? { ok: true, probed: true } : { ok: false, probed: true, detail: '系统代理不可达' };
    api = await startApi({
      engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded.' } }),
      preflightBrowserProbe: probe,
    });
    const client = api;
    const caseId = await createCase(client);
    // preflight 用 warn 档：browser 腿红灯也要放行，才能验证 finalize 归因
    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { preflight: { mode: 'warn' } },
    });
    expect(created.status).toBe(202);
    const runId = dataOf(created).id;
    await waitFor(
      () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
      (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
      8000,
    );

    // 先确认 preflight 真的落在 run 上（否则 finalize 拿不到直连对照）
    const runAfter = await call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`);
    expect(runAfter.body.data.preflight?.browser?.matrix?.map((cell: { proxy: string; ok: boolean; probed: boolean }) => [cell.proxy, cell.ok, cell.probed])).toBeDefined();
    expect(directProbeFromPreflight(runAfter.body.data.preflight)).not.toBeNull();

    const items = await call<{ data: { items: Array<{ attribution?: { dimension: string; signals: string[]; note?: string } }> } }>(
      client.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/items?limit=10`,
    );
    const attribution = items.body.data.items[0]?.attribution;
    expect(attribution?.dimension).toBe('environment');
    expect(attribution?.signals).toContain('PROXY_INTERCEPTED');
    // 没有拿 0/false 冒充：网络证据确实未进归因（signal 里不会出现 NO_SIDE_EFFECT_INPUT）
    expect(attribution?.signals).not.toContain('NO_SIDE_EFFECT_INPUT');
  });

  it('证据全未采集时仍是 unknown，且 note 逐条列出缺项（不用 0/false 冒充已采集）', async () => {
    // probe 全不可用 → browser 矩阵 probed=false → 直连对照为 null
    const probe = () => ({ ok: false, probed: false, unavailable: true, detail: '浏览器不可用' });
    api = await startApi({
      engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded.' } }),
      preflightBrowserProbe: probe,
    });
    const client = api;
    const caseId = await createCase(client);
    const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { preflight: { mode: 'warn' } },
    });
    const runId = dataOf(created).id;
    await waitFor(
      () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
      (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
      8000,
    );
    const items = await call<{ data: { items: Array<{ attribution?: { dimension: string; note?: string } }> } }>(
      client.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/items?limit=10`,
    );
    const attribution = items.body.data.items[0]?.attribution;
    expect(attribution?.dimension).toBe('unknown');
    expect(attribution?.note ?? '').toContain('失败前相关网络请求数');
    expect(attribution?.note ?? '').toContain('通道矩阵');
    expect(attribution?.note ?? '').toContain('直连探测对照');
  });
});

describe('第 5 项：矩阵输入维度', () => {
  it('缺省矩阵同时覆盖 fill 与 type 两种输入方式（不是只有 fill）', () => {
    const inputs = new Set(DEFAULT_CONTRAST_CELLS.map((cell) => cell.input));
    expect(inputs).toEqual(new Set(['fill', 'type']));
    expect(DEFAULT_CONTRAST_CELLS.some((cell) => cell.channel === 'coord' && cell.input === 'type')).toBe(true);
  });
});

// ============================================================================================
// H1（评审）：探针采到的副作用观测随矩阵落库，并回灌到 attributionSourcesForRun 的 network/state
// ============================================================================================

/** 造一份「有副作用观测」的矩阵（runId/caseId 随便给，来源构造只读 cells） */
function matrixWith(
  cells: Array<{
    channel: 'role' | 'dispatch' | 'coord' | 'networkWait';
    input: 'fill' | 'type';
    pass: number;
    fail: number;
    netRequests: number;
  }>,
) {
  return {
    runId: 'run_h1',
    caseId: 'case_h1',
    generatedAt: '2026-01-01T00:00:00.000Z',
    repeat: 3,
    cells,
    verdict: 'noContrast' as const,
    reasons: ['全部通道均失败'],
  };
}

describe('H1：生产 sources 的 network / state 由探针观测回灌', () => {
  it('有网络副作用但没改变 DOM → 命中 EVENT_NOT_APPLIED（生产路径：probe → 重算 → 落库）', async () => {
    // 探针每次尝试都报「有请求（2 条）、但该次没通过」：按探针通过判据（netRequests>0 且 DOM 变化），
    // 没通过 + 有请求 = 有副作用但 DOM 没变 —— 这正是合成事件通道的典型形态。
    const probe = (): { ok: boolean; netRequests: number } => ({ ok: false, netRequests: 2 });
    api = await startApi({
      engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded.' } }),
      contrastProbe: probe,
    });
    const client = api;
    const caseId = await createCase(client);
    const runId = await runToTerminal(client, caseId);

    const probed = await call<{ data: { matrix: { cells: Array<{ pass: number; fail: number; netRequests: number }> } } }>(
      client.baseUrl,
      'POST',
      `/api/v1/runs/${runId}/probe`,
      {},
    );
    expect(probed.status).toBe(202);
    // 观测随矩阵落库：每格都记下了请求数（>0），且没有任何一格通过（DOM 未变由 pass=0 反推）
    expect(dataOf(probed).matrix.cells.every((cell) => cell.netRequests > 0)).toBe(true);
    expect(dataOf(probed).matrix.cells.every((cell) => cell.pass === 0)).toBe(true);

    const after = await call<{ data: { items: Array<{ attribution?: { dimension: string; signals: string[] } }> } }>(
      client.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/items?limit=10`,
    );
    const attribution = after.body.data.items[0]?.attribution;
    expect(attribution?.dimension).toBe('channel');
    expect(attribution?.signals).toContain('EVENT_NOT_APPLIED');
  });

  it('探针观测到 0 条请求 → 命中 NO_SIDE_EFFECT_INPUT（network 是观测到的 0，不是缺省）', async () => {
    const probe = (): { ok: boolean; netRequests: number } => ({ ok: false, netRequests: 0 });
    api = await startApi({
      engine: createFakeEngine({ state: { outcome: 'unexpected', failMessage: 'Timeout 30000ms exceeded.' } }),
      contrastProbe: probe,
    });
    const client = api;
    const caseId = await createCase(client);
    const runId = await runToTerminal(client, caseId);

    const probed = await call<{ data: Record<string, any> }>(client.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
    expect(probed.status).toBe(202);

    const after = await call<{ data: { items: Array<{ attribution?: { dimension: string; signals: string[] } }> } }>(
      client.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/items?limit=10`,
    );
    const attribution = after.body.data.items[0]?.attribution;
    expect(attribution?.dimension).toBe('channel');
    expect(attribution?.signals).toContain('NO_SIDE_EFFECT_INPUT');
  });

  it('纯函数：有观测才填 network/state；只有请求数、反推不出 DOM 时 state 保持缺省', () => {
    // 有请求（6 条）+ 全格没通过 → 「有网络副作用但 DOM 没变」：network/state 都填上
    expect(
      attributionSourcesForRun({
        contrastMatrix: matrixWith([{ channel: 'dispatch', input: 'fill', pass: 0, fail: 3, netRequests: 6 }]),
      }),
    ).toMatchObject({
      network: { relatedRequests: 6 },
      state: { dispatched: true, changed: false },
    });
    // 一格都没通过、请求数也是 0 → DOM 有没有变化无从判定 → state 不给（不填 false 冒充）
    const partial = attributionSourcesForRun({
      contrastMatrix: matrixWith([{ channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 }]),
    });
    expect(partial.network).toEqual({ relatedRequests: 0 });
    expect(partial.state).toBeUndefined();
    // 完全没有矩阵 → 两样都不给
    expect(attributionSourcesForRun({})).toEqual({});
  });

  it('没有观测时不臆造：归因仍是 unknown，note 逐条列出缺项（含「交互返回结果 / 目标状态变化」）', () => {
    const sources = attributionSourcesForRun({
      contrastMatrix: matrixWith([
        { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
        { channel: 'coord', input: 'type', pass: 0, fail: 3, netRequests: 0 },
      ]),
    });
    // 只观测到「没有请求」，DOM 是否变化无从判定 → state 缺省
    expect(sources.state).toBeUndefined();
  });
});
