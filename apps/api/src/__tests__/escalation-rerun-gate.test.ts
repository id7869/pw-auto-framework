/**
 * P0-4 补口（评审 F3）单测：升级门禁必须挂在**重跑入口**（POST /api/v1/runs），
 * 不能只挂在 POST /runs/{runId}/escalations 上 —— 否则同一通道可以无限重跑、永远见不到 409。
 *
 * 口径与 t5 一致：通道取该用例最近一次 escalation 记录的 channel（缺省 role）；
 * 连续失败计数只用框架自持的 run_item 结果（unexpected/missing）。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { RunEscalation } from '@pw-auto/contracts';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine, type FakeEngine } from './fake-engine.ts';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const TIMEOUT_MESSAGE = 'Timeout 30000ms exceeded. Call log: waiting for locator("#q")';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

function failingEngine(): FakeEngine {
  return createFakeEngine({ state: { outcome: 'unexpected', failMessage: TIMEOUT_MESSAGE } });
}

async function createCase(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: '检索客户',
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function runCase(
  client: TestApi,
  caseId: string,
  options?: Record<string, unknown>,
): Promise<string> {
  const created = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId },
    ...(options === undefined ? {} : { options }),
  });
  expect(created.status).toBe(202);
  const runId = dataOf(created).id;
  const terminal = await waitFor(
    () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  expect(terminal.body.data.status).toBe('failed');
  return runId;
}

async function runCount(client: TestApi): Promise<number> {
  const response = await call<{ data: { items: unknown[] } }>(client.baseUrl, 'GET', '/api/v1/runs');
  return response.body.data.items.length;
}

describe('重跑入口的升级门禁（F3）', () => {
  it('同层连续失败 2 次后，第 3 次 POST /runs → 409 HEAL_ESCALATION_REQUIRED（含 nextChannel，且不占名额）', async () => {
    api = await startApi({ engine: failingEngine() });
    const caseId = await createCase(api);

    await runCase(api, caseId); // 第 1 次失败
    await runCase(api, caseId); // 第 2 次失败 → 仍放行（阈值是「单轮上限 - 1」= 2）

    const before = await runCount(api);
    const blocked = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });

    expect(blocked.status).toBe(409);
    expect(errorCodeOf(blocked)).toBe('HEAL_ESCALATION_REQUIRED');
    const details = blocked.body.error.details ?? [];
    expect(details.map((item) => item.path)).toContain('nextChannel');
    expect(details.find((item) => item.path === 'nextChannel')?.message).toContain('dispatch');
    expect(details.find((item) => item.path === 'attemptsAtChannel')?.message).toContain('2');
    // 不占名额：拦截发生在建工作区/落库之前，运行列表条数不变
    expect(await runCount(api)).toBe(before);
  });

  it('阶梯末端（networkWait）连续失败 2 次 → 409 CHANNEL_EXHAUSTED，details 带通道诊断', async () => {
    api = await startApi({ engine: failingEngine() });
    const caseId = await createCase(api);

    const first = await runCase(api, caseId);
    // 先按 t5 的接口把通道升到阶梯末端
    const promoted = await call<{ data: { channel: string; nextChannel: string | null } }>(
      api.baseUrl,
      'POST',
      `/api/v1/runs/${first}/escalations`,
      { channel: 'networkWait' },
    );
    expect(promoted.status).toBe(201);
    expect(dataOf(promoted).channel).toBe('networkWait');

    await runCase(api, caseId); // 末端第 1 次失败
    await runCase(api, caseId); // 末端第 2 次失败

    const blocked = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    expect(blocked.status).toBe(409);
    expect(errorCodeOf(blocked)).toBe('CHANNEL_EXHAUSTED');
    const paths = (blocked.body.error.details ?? []).map((item) => item.path);
    expect(paths).toContain('trail');
    expect(paths).toContain('channel:networkWait');
    expect(paths).toContain('budget');
  });

  it('先声明更高通道（POST escalations）→ 重跑放行，并留下 escalation 记录', async () => {
    api = await startApi({ engine: failingEngine() });
    const caseId = await createCase(api);

    await runCase(api, caseId);
    const second = await runCase(api, caseId);
    // 此刻本该被拒
    expect((await call(api.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } })).status).toBe(409);

    // 声明升级到 dispatch（t5 的接口写入 escalation 记录）
    const escalated = await call<{ data: { channel: string } }>(
      api.baseUrl,
      'POST',
      `/api/v1/runs/${second}/escalations`,
      { channel: 'dispatch' },
    );
    expect(escalated.status).toBe(201);
    expect(dataOf(escalated).channel).toBe('dispatch');

    // 换通道后放行（新通道上的第 1 次尝试）
    const rerun = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect(rerun.status).toBe(202);

    // escalation 记录可回读
    const run = await call<{ data: { escalations?: RunEscalation[] } }>(api.baseUrl, 'GET', `/api/v1/runs/${second}`);
    expect(run.body.data.escalations?.[0]).toMatchObject({ channel: 'dispatch', result: 'failed' });
  });

  it('R5：请求把 maxAttemptsPerRound 调成 5 也不能放宽同层上限（额度不可自调）', async () => {
    api = await startApi({ engine: failingEngine() });
    const caseId = await createCase(api);

    await runCase(api, caseId);
    await runCase(api, caseId);

    const blocked = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      // 请求方试图给自己放额度：把单轮上限从 3 调到 5
      options: { escalation: { maxAttemptsPerRound: 5 } },
    });
    expect(blocked.status).toBe(409);
    expect(errorCodeOf(blocked)).toBe('HEAL_ESCALATION_REQUIRED');
    // details 里报的仍是历史预算（缺省 3），不是请求里的 5
    const detail = (blocked.body.error.details ?? []).find((item) => item.path === 'attemptsAtChannel');
    expect(detail?.message).toContain('单轮上限 3');
    expect(detail?.message).not.toContain('单轮上限 5');
  });

  it('R5：预算取自历史失败 run 的配置 —— 历史写 maxAttemptsPerRound=2，则第 2 次请求就被拦', async () => {
    api = await startApi({ engine: failingEngine() });
    const caseId = await createCase(api);

    // 第 1 次失败：该 run 自己声明「单轮上限 2」
    await runCase(api, caseId, { escalation: { maxAttemptsPerRound: 2 } });

    // 第 2 次请求**不带任何 options**（缺省是 3）：按请求判会放行，按历史判必须拦 —— 断言它被拦
    const blocked = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    expect(blocked.status).toBe(409);
    expect(errorCodeOf(blocked)).toBe('HEAL_ESCALATION_REQUIRED');
    const detail = (blocked.body.error.details ?? []).find((item) => item.path === 'attemptsAtChannel');
    expect(detail?.message).toContain('单轮上限 2');
  });

  it('只有 1 次失败时重跑放行（不误伤正常重跑）', async () => {
    api = await startApi({ engine: failingEngine() });
    const caseId = await createCase(api);
    await runCase(api, caseId);
    const second = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect(second.status).toBe(202);
  });
});
