/**
 * B2（评审）：只读度量端点 GET /api/v1/metrics。
 *
 * 为什么必须有 HTTP 用例：AUTO_CLOSE_RATE_SQL 之前只有单测在跑它，没有任何生产调用方 ——
 * 「算得对」和「看板拿得到」是两件事。这里验证后者：真实端点 + 真实库 + 同一份生产 SQL。
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTO_CLOSE_RATE_SQL } from '../services/escalation.ts';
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

interface MetricsBody {
  autoCloseRate: { closedCases: number; failedCases: number; rate: number | null; note: string | null };
  semantics: { numerator: string; denominator: string; unit: string; source: string; rateDefinition: string };
  generatedAt: string;
}

async function createCase(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: '闭环率用例',
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function runToTerminal(client: TestApi, caseId: string): Promise<{ id: string; status: string }> {
  const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId },
  });
  expect(created.status).toBe(202);
  const runId = dataOf(created).id;
  const finished = await waitFor(
    () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return { id: runId, status: finished.body.data.status };
}

/** 直接在服务端库里跑生产 SQL：用来证明端点的数字不是另写的口径 */
function countsByProductionSql(client: TestApi): { closedCases: number; failedCases: number } {
  const row = client.app.services.db.prepare(AUTO_CLOSE_RATE_SQL).get() as unknown as {
    closedCases?: number;
    failedCases?: number;
  };
  return { closedCases: Number(row?.closedCases ?? 0), failedCases: Number(row?.failedCases ?? 0) };
}

async function fetchMetrics(client: TestApi): Promise<MetricsBody> {
  const response = await call<{ data: MetricsBody }>(client.baseUrl, 'GET', '/api/v1/metrics');
  expect(response.status).toBe(200);
  return dataOf(response);
}

describe('GET /api/v1/metrics（只读，闭环率按用例链路）', () => {
  it('没有失败用例：rate=null（不编 0%），并给出分子/分母/unit=case 与说明字段', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const client = api;
    const body = await fetchMetrics(client);

    expect(body.autoCloseRate).toMatchObject({ closedCases: 0, failedCases: 0, rate: null });
    expect(body.autoCloseRate.note ?? '').toContain('failedCases=0');
    expect(body.semantics.unit).toBe('case');
    expect(body.semantics.numerator.length).toBeGreaterThan(0);
    expect(body.semantics.denominator.length).toBeGreaterThan(0);
    expect(body.semantics.source).toBe('AUTO_CLOSE_RATE_SQL');
    expect(body.semantics.rateDefinition).toContain('null');
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false);
    // 与生产 SQL 同源：同一份库、同一份 SQL
    expect(body.autoCloseRate).toMatchObject(countsByProductionSql(client));
  });

  it('失败 → 升级 → 重跑通过：rate=1（>0），且旧的 run 级口径在同一份数据上恒 0', async () => {
    const engine = createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } });
    api = await startApi({ engine });
    const client = api;
    const caseId = await createCase(client);

    const failed = await runToTerminal(client, caseId);
    expect(failed.status).toBe('failed');
    // 走真实门禁登记升级（不直接改库）
    const escalated = await call<{ data: Record<string, any> }>(
      client.baseUrl,
      'POST',
      `/api/v1/runs/${failed.id}/escalations`,
      {},
    );
    expect(escalated.status).toBe(201);

    engine.state.outcome = 'expected';
    const passed = await runToTerminal(client, caseId);
    expect(passed.status).toBe('passed');

    const body = await fetchMetrics(client);
    expect(body.autoCloseRate.closedCases).toBe(1);
    expect(body.autoCloseRate.failedCases).toBe(1);
    expect(body.autoCloseRate.rate).toBe(1);
    expect(body.autoCloseRate.rate).toBeGreaterThan(0);
    expect(body.autoCloseRate).toMatchObject(countsByProductionSql(client));

    // 反证：旧的 run 级口径（同一个 run 既 passed 又带升级记录）在这份真实数据上是 0 行
    const legacy = client.app.services.db
      .prepare(
        "SELECT COUNT(*) AS n FROM runs WHERE kind = 'case' AND status = 'passed' AND escalations_json IS NOT NULL AND escalations_json != '[]'",
      )
      .get() as unknown as { n?: number };
    expect(Number(legacy.n ?? 0)).toBe(0);
  });

  it('未升级直接重跑通过：只进分母，不计入分子（rate=0，不是 1）', async () => {
    const engine = createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } });
    api = await startApi({ engine });
    const client = api;
    const caseId = await createCase(client);
    const failed = await runToTerminal(client, caseId);
    expect(failed.status).toBe('failed');

    engine.state.outcome = 'expected';
    const passed = await runToTerminal(client, caseId);
    expect(passed.status).toBe('passed');

    const body = await fetchMetrics(client);
    expect(body.autoCloseRate).toMatchObject({ closedCases: 0, failedCases: 1, rate: 0 });
    expect(body.autoCloseRate).toMatchObject(countsByProductionSql(client));
  });

  it('只读：连续调用数字稳定且不产生新运行；非 GET → 405', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const client = api;
    await createCase(client);
    const before = await call<{ data: { items: unknown[] } }>(client.baseUrl, 'GET', '/api/v1/runs');

    const first = await fetchMetrics(client);
    const second = await fetchMetrics(client);
    expect(first.autoCloseRate).toEqual(second.autoCloseRate);
    expect(first.semantics).toEqual(second.semantics);

    const after = await call<{ data: { items: unknown[] } }>(client.baseUrl, 'GET', '/api/v1/runs');
    expect(after.body.data.items.length).toBe(before.body.data.items.length);

    const post = await call<{ error: { code: string } }>(client.baseUrl, 'POST', '/api/v1/metrics', {});
    expect(post.status).toBe(405);
    expect(post.body.error.code).toBe('METHOD_NOT_ALLOWED');
  });
});

describe('口径只有一份（不另写统计逻辑）', () => {
  const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

  it('metrics service 直接复用 escalation.ts 的生产 SQL / 除法 / 口径文案，不复制第二份 SQL', () => {
    const source = read('../services/metrics.ts');
    // 必须 import 生产 SQL：证明端点的数字来自同一份口径
    expect(source).toContain("from './escalation.ts'");
    expect(source).toContain('AUTO_CLOSE_RATE_SQL');
    expect(source).toContain('autoCloseRate');
    expect(source).toContain('AUTO_CLOSE_RATE_SEMANTICS');
    // 不得自带 SQL：出现 CTE / 查询子句就算另写了一套（注释里提到 SELECT 不算）
    expect(source).not.toMatch(/WITH\s+failed_cases/i);
    expect(source).not.toMatch(/failed_cases\s+AS/i);
    expect(source).not.toMatch(/\bFROM\s+runs\b/i);
    expect(source).not.toMatch(/\bGROUP\s+BY\b/i);
    // 只读：不写库
    expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });

  it('metrics 路由不写统计逻辑：只装配 service 并 sendData', () => {
    const source = read('../routes/metrics.ts');
    expect(source).toContain('buildMetrics');
    expect(source).toContain("router.get('/api/v1/metrics'");
    expect(source).not.toMatch(/\bSELECT\b/i);
    expect(source).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });
});
