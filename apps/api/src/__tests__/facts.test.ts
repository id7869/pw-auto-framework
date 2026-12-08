/**
 * 事实基线 Fact Base（plan §4.9）端到端。
 *
 * 四条路径：写入 / 读取 / TTL 过期 / domSignature 变化（旧快照进 history）；
 * 外加 structureBaseline 接线：run 期把事实落成 toMatchAriaSnapshot 断言（用真实编译器验证产物）。
 */

import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { compileCaseSnapshot, type CaseSnapshot } from '@pw-auto/automation';
import { createFakeEngine } from './fake-engine.ts';
import { call, cleanupDir, dataOf, readTextFile, startApi, waitFor, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

const DAY = 24 * 60 * 60 * 1000;
const SITE = 'http://127.0.0.1:4174';
const LIST_URL = SITE + '/list';
const ARIA_V1 = '- navigation:\n  - link "首页"\n- list:\n  - listitem "甲"';
const ARIA_V2 = '- navigation:\n  - link "首页"\n- table:\n  - row "甲"';

interface FactView {
  systemId: string;
  url: string;
  ariaSnapshot: string;
  keyLocators: string[];
  domSignature: string;
  capturedAt: string;
  revision: number;
  stale: boolean;
  staleReason: string | null;
  ageMs: number;
  ttlMs: number;
  file: string | null;
}

async function createSystem(name = '事实系统'): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/systems', { name, baseUrl: SITE });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function putFact(systemId: string, body: Record<string, unknown>): Promise<Record<string, any>> {
  const response = await call<{ data: any; error: any }>(api!.baseUrl, 'PUT', `/api/v1/systems/${systemId}/facts`, body);
  return { status: response.status, body: response.body };
}

async function runAndWait(body: unknown): Promise<Record<string, any>> {
  const created = await call<{ data: Record<string, any>; error: any }>(api!.baseUrl, 'POST', '/api/v1/runs', body);
  expect(created.status).toBe(202);
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${created.body.data.id}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return response.body.data;
}

describe('Fact Base：写入 / 读取 / TTL（plan §4.9）', () => {
  it('F3：capturedAt 是未来时间 → 422（容忍 5 分钟时钟偏差）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const systemId = await createSystem();

    const future = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const rejected = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1, capturedAt: future });
    expect(rejected.status).toBe(422);
    expect((rejected.body as { error: { message: string } }).error.message).toContain('未来时间');
    // 未来的事实没被写进去（否则 age 夹 0 → 永不 stale）
    const list = await call<{ data: { facts: FactView[] } }>(api.baseUrl, 'GET', `/api/v1/systems/${systemId}/facts`);
    expect(list.body.data.facts).toHaveLength(0);

    // 容忍范围内的轻微时钟偏差仍可写
    const slightFuture = new Date(Date.now() + 2 * 60 * 1000).toISOString();
    const accepted = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1, capturedAt: slightFuture });
    expect(accepted.status).toBe(200);
    expect((accepted.body.data.fact as FactView).stale).toBe(false);
  });

  it('F4：domSignature 没变但内容变了 → 旧快照仍进 history（CONTENT_CHANGED）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const systemId = await createSystem();

    const first = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1, domSignature: 'sig-fixed' });
    expect(first.status).toBe(200);
    expect(first.body.data.superseded).toBeNull();

    // 指纹故意保持不变，内容变了 —— 旧实现会把它当「没变」直接覆盖，历史链断掉
    const second = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V2, domSignature: 'sig-fixed' });
    expect(second.status).toBe(200);
    expect(second.body.data.superseded).toMatchObject({ reason: 'CONTENT_CHANGED', domSignature: 'sig-fixed' });
    expect((second.body.data.fact as FactView).ariaSnapshot).toBe(ARIA_V2);

    const history = await call<{ data: { items: Record<string, any>[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/systems/${systemId}/facts/history?url=${encodeURIComponent(LIST_URL)}`,
    );
    expect(history.body.data.items).toHaveLength(1);
    expect(history.body.data.items[0]!.ariaSnapshot).toBe(ARIA_V1);
    expect(history.body.data.items[0]!.supersededReason).toBe('CONTENT_CHANGED');

    // 内容与指纹都没变 → 不进 history（不制造假变更）
    const third = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V2, domSignature: 'sig-fixed' });
    expect(third.body.data.superseded).toBeNull();
    const historyAgain = await call<{ data: { items: Record<string, any>[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/systems/${systemId}/facts/history?url=${encodeURIComponent(LIST_URL)}`,
    );
    expect(historyAgain.body.data.items).toHaveLength(1);
  });

  it('写入落库 + 落盘，读取回同一份事实（含 ttl 元数据）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const systemId = await createSystem();

    const put = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1, keyLocators: ['getByRole("list")'] });
    expect(put.status).toBe(200);
    const fact = put.body.data.fact as FactView;
    expect(fact.url).toBe(LIST_URL);
    expect(fact.revision).toBe(1);
    expect(fact.stale).toBe(false);
    expect(fact.staleReason).toBeNull();
    expect(fact.domSignature).toMatch(/^[a-f0-9]{64}$/); // 缺省按 ariaSnapshot 派生
    expect(fact.file).toMatch(/^facts\/.+\.yml$/);
    // 落盘：文件真的写了，内容就是 aria 快照
    expect(readTextFile(join(api.dataDir, fact.file as string))).toBe(ARIA_V1);

    // 按 url 读
    const single = await call<{ data: { facts: FactView[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/systems/${systemId}/facts?url=${encodeURIComponent(LIST_URL)}`,
    );
    expect(single.status).toBe(200);
    expect(single.body.data.facts).toHaveLength(1);
    expect(single.body.data.facts[0]!.ariaSnapshot).toBe(ARIA_V1);
    expect(single.body.data.facts[0]!.keyLocators).toEqual(['getByRole("list")']);

    // 列表（不传 url）
    const list = await call<{ data: { systemId: string; ttlDays: number; facts: FactView[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/systems/${systemId}/facts`,
    );
    expect(list.body.data.systemId).toBe(systemId);
    expect(list.body.data.ttlDays).toBe(7);
    expect(list.body.data.facts).toHaveLength(1);

    // 未知 url → 404（不拿「最像的」糊过去）
    const missing = await call<{ error: { code: string } }>(
      api.baseUrl,
      'GET',
      `/api/v1/systems/${systemId}/facts?url=${encodeURIComponent(SITE + '/nowhere')}`,
    );
    expect(missing.status).toBe(404);
  });

  it('TTL：capturedAt 超过 7 天 → stale + TTL_EXPIRED，但事实仍可读', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const systemId = await createSystem();
    const old = new Date(Date.now() - 8 * DAY).toISOString();
    const put = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1, capturedAt: old });
    expect(put.status).toBe(200);
    expect((put.body.data.fact as FactView).stale).toBe(true);
    expect((put.body.data.fact as FactView).staleReason).toBe('TTL_EXPIRED');

    const list = await call<{ data: { facts: FactView[] } }>(api.baseUrl, 'GET', `/api/v1/systems/${systemId}/facts`);
    const fact = list.body.data.facts[0]!;
    expect(fact.stale).toBe(true);
    expect(fact.staleReason).toBe('TTL_EXPIRED');
    expect(fact.ageMs).toBeGreaterThan(7 * DAY);
    // 过期不等于删除：内容仍在（读得到，才能判断「旧结构长什么样」）
    expect(fact.ariaSnapshot).toBe(ARIA_V1);
  });

  it('domSignature 变化：旧快照进 history（DOM_SIGNATURE_CHANGED），revision 递增', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const systemId = await createSystem();

    const first = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1, domSignature: 'sig-v1' });
    expect((first.body.data.fact as FactView).revision).toBe(1);
    expect(first.body.data.superseded).toBeNull();

    const second = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V2, domSignature: 'sig-v2' });
    expect(second.status).toBe(200);
    const fact = second.body.data.fact as FactView;
    expect(fact.revision).toBe(2);
    expect(fact.domSignature).toBe('sig-v2');
    expect(fact.ariaSnapshot).toBe(ARIA_V2);
    // 被顶替的旧快照必须可追溯（不是悄悄覆盖）
    expect(second.body.data.superseded).toMatchObject({ reason: 'DOM_SIGNATURE_CHANGED', domSignature: 'sig-v1' });

    const history = await call<{ data: { items: Record<string, any>[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/systems/${systemId}/facts/history?url=${encodeURIComponent(LIST_URL)}`,
    );
    expect(history.status).toBe(200);
    expect(history.body.data.items).toHaveLength(1);
    expect(history.body.data.items[0]!.domSignature).toBe('sig-v1');
    expect(history.body.data.items[0]!.ariaSnapshot).toBe(ARIA_V1);
    expect(history.body.data.items[0]!.supersededReason).toBe('DOM_SIGNATURE_CHANGED');

    // 同一 domSignature 再写一次：只刷新时间，不进 history
    const third = await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V2, domSignature: 'sig-v2' });
    expect(third.body.data.superseded).toBeNull();
    const historyAgain = await call<{ data: { items: Record<string, any>[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/systems/${systemId}/facts/history?url=${encodeURIComponent(LIST_URL)}`,
    );
    expect(historyAgain.body.data.items).toHaveLength(1);
  });
});

describe('structureBaseline：Fact Base → toMatchAriaSnapshot（plan §4.9）', () => {
  it('case.structureBaseline=true：run 期追加 expectAriaSnapshot，真实编译产物含 toMatchAriaSnapshot', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const systemId = await createSystem();
    await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1 });

    const created = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
      name: '结构基线用例',
      mode: 'steps',
      systemId,
      structureBaseline: true,
      steps: [{ id: 'st_1', action: 'goto', url: LIST_URL }],
    });
    expect(created.status).toBe(201);
    const caseId = dataOf(created).id;

    const run = await runAndWait({ target: { kind: 'case', caseId } });
    expect(run.status).toBe('passed');

    // engine 收到的 steps 末尾多了一条 expectAriaSnapshot（值就是事实里的 aria 快照）
    const sentSteps = (engine.calls[0]!.caseSnapshot as unknown as { steps: Record<string, any>[] }).steps;
    const injected = sentSteps[sentSteps.length - 1]!;
    expect(injected.action).toBe('expectAriaSnapshot');
    expect(injected.value).toBe(ARIA_V1);
    expect(injected.target).toEqual({ by: 'css', selector: 'body' });
    // 运行诊断留痕：能看出这次为什么有结构断言
    expect((run.diagnostics.warnings as string[]).join('\n')).toContain('追加 aria 结构断言');

    // 真实编译器：把引擎收到的快照原样编译，产物必须含官方 toMatchAriaSnapshot
    const compiled = await compileCaseSnapshot(engine.calls[0]!.caseSnapshot as unknown as CaseSnapshot);
    expect(compiled.ok).toBe(true);
    expect(compiled.specSource ?? '').toContain('toMatchAriaSnapshot');
    // 断言内容就是事实里的 aria 快照（整页结构），不是别的东西
    expect(compiled.specSource ?? '').toContain('listitem');
    expect(compiled.specSource ?? '').toContain('page.locator("body")');
  });

  it('structureBaseline=true 但没有事实 → 不追加，并在诊断里写明原因', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const systemId = await createSystem();
    const created = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
      name: '无事实用例',
      mode: 'steps',
      systemId,
      structureBaseline: true,
      steps: [{ id: 'st_1', action: 'goto', url: LIST_URL }],
    });
    const caseId = dataOf(created).id;
    const run = await runAndWait({ target: { kind: 'case', caseId } });
    expect(run.status).toBe('passed');
    expect((run.diagnostics.warnings as string[]).join('\n')).toContain('未追加结构断言');
    const sentSteps = (engine.calls[0]!.caseSnapshot as unknown as { steps: Record<string, any>[] }).steps;
    expect(sentSteps.some((step) => step.action === 'expectAriaSnapshot')).toBe(false);
  });

  it('structureBaseline=true 但事实已过期 → 不追加，提示重新探索', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const systemId = await createSystem();
    await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1, capturedAt: new Date(Date.now() - 30 * DAY).toISOString() });
    const created = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
      name: '过期事实用例',
      mode: 'steps',
      systemId,
      structureBaseline: true,
      steps: [{ id: 'st_1', action: 'goto', url: LIST_URL }],
    });
    const run = await runAndWait({ target: { kind: 'case', caseId: dataOf(created).id } });
    const warnings = (run.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('未追加结构断言');
    expect(warnings).toContain('已过期');
  });

  it('未开启 structureBaseline → 引擎请求与 P0 逐字节一致（不追加任何步骤）', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const systemId = await createSystem();
    await putFact(systemId, { url: LIST_URL, ariaSnapshot: ARIA_V1 });
    const created = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
      name: '默认关闭',
      mode: 'steps',
      systemId,
      steps: [{ id: 'st_1', action: 'goto', url: LIST_URL }],
    });
    await runAndWait({ target: { kind: 'case', caseId: dataOf(created).id } });
    const sentSteps = (engine.calls[0]!.caseSnapshot as unknown as { steps: Record<string, any>[] }).steps;
    expect(sentSteps).toHaveLength(1);
    expect(sentSteps[0]!.action).toBe('goto');
  });
});
