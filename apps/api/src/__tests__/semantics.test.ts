/**
 * 业务语义 HTTP 单测（v5，最终方案 §5.6~§5.9）。
 *
 * 覆盖：
 * - 语义资源 CRUD / If-Match / 同名 / 软删 / 引用扫描（SEMANTIC_IN_USE）；
 * - 6 个 SEMANTIC_* 错误码全部可被 HTTP 触发（NOT_FOUND / CYCLE / DEPTH_EXCEEDED /
 *   PARAM_MISSING / EXPANSION_LIMIT / IN_USE）；
 * - 语义 NL 镜像端点与用例同构（7 态流转、accept 原子写 steps/params/stepOrigin、reject/cancel）；
 * - accept 影响面扫描（破坏性参数变更未 force → 409 NL_STALE，消息含受影响用例数）；
 * - 4 个 caseSnapshot 构建点（validate / specPreview / run(case) / run(suite)）均带 semantics[]；
 * - 草稿态语义被引用 → 422 NL_NOT_GENERATED（保存与运行两处门禁）；
 * - inferSystemId 穿透语义内 goto；meta.capabilities.semantics 可读。
 */

import { metaResponseSchema } from '@pw-auto/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeEngine, type FakeEngine } from './fake-engine.ts';
import { call, startApi, waitFor, type TestApi } from './helpers.ts';

type Json = Record<string, any>;

const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
});

async function open(options: { engine?: FakeEngine } = {}): Promise<TestApi> {
  const api = await startApi({ engine: options.engine ?? createFakeEngine() });
  apis.push(api);
  return api;
}

function gotoStep(id: string, url = 'https://app.example.com/'): Json {
  return { id, action: 'goto', url };
}

function semanticStep(id: string, semanticId: string, args?: Record<string, string>): Json {
  return { id, action: 'semantic', semanticId, ...(args === undefined ? {} : { args }) };
}

async function createSemantic(api: TestApi, body: Json): Promise<Json> {
  const res = await call<{ data: Json }>(api.baseUrl, 'POST', '/api/v1/semantics', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
}

async function createCase(api: TestApi, name: string, steps: Json[]): Promise<Json> {
  const res = await call<{ data: Json }>(api.baseUrl, 'POST', '/api/v1/cases', { name, mode: 'steps', steps });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
}

async function putSemanticNl(api: TestApi, semanticId: string, text: string): Promise<Json> {
  const res = await call<{ data: Json }>(api.baseUrl, 'PUT', `/api/v1/semantics/${semanticId}/nl`, { text });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
}

async function createSemanticGeneration(api: TestApi, semanticId: string): Promise<Json> {
  const res = await call<{ data: Json }>(
    api.baseUrl,
    'POST',
    `/api/v1/semantics/${semanticId}/nl/generations`,
    { generator: 'agent' },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body.data;
}

async function claimGeneration(api: TestApi, generationId: string): Promise<Json> {
  const res = await call<{ data: Json }>(api.baseUrl, 'POST', `/api/v1/nl/generations/${generationId}/claim`, {});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
}

async function submitGeneration(api: TestApi, generationId: string, leaseId: string, steps: Json[], stepOrigin?: Json): Promise<Json> {
  const res = await call<{ data: Json }>(api.baseUrl, 'POST', `/api/v1/nl/generations/${generationId}/submit`, {
    leaseId,
    steps,
    generatorVersion: 'skill/1',
    ...(stepOrigin === undefined ? {} : { stepOrigin }),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data;
}

async function acceptGeneration(api: TestApi, semanticId: string, generationId: string, body: Json = {}): Promise<Json> {
  return call<{ data: Json }>(
    api.baseUrl,
    'POST',
    `/api/v1/semantics/${semanticId}/nl/generations/${generationId}/accept`,
    body,
  );
}

async function waitRunTerminal(api: TestApi, runId: string): Promise<Json> {
  const response = await waitFor(
    () => call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    6000,
  );
  return response.body.data;
}

const errorCode = (body: Json): string => body.error?.code ?? '';

describe('业务语义资源：CRUD 与 If-Match', () => {
  it('POST/GET/list/PATCH/DELETE 全链路；If-Match 必填、旧版本 409、软删后 404', async () => {
    const api = await open();
    const created = await createSemantic(api, {
      name: '登录流程',
      description: '用户名密码登录',
      steps: [gotoStep('st_1'), { id: 'st_2', action: 'click', target: { by: 'role', role: 'button', name: '登录' } }],
      params: [{ name: 'user', description: '用户名', required: true }],
    });
    expect(created.id).toMatch(/^semantic_[0-9a-f]{32}$/);
    expect(created.version).toBe(1);
    expect(created.params[0]).toMatchObject({ name: 'user', required: true });
    expect(created.nl).toBeNull();

    const list = await call<{ data: { items: Json[] } }>(api.baseUrl, 'GET', '/api/v1/semantics');
    expect(list.status).toBe(200);
    expect(list.body.data.items.map((item) => item.id)).toEqual([created.id]);
    expect(list.body.data.items[0]).toMatchObject({ stepsCount: 2, paramsCount: 1, hasNl: false });

    const fetched = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${created.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.data.name).toBe('登录流程');

    const noIfMatch = await call<{ error: Json }>(api.baseUrl, 'PATCH', `/api/v1/semantics/${created.id}`, {
      description: 'x',
    });
    expect(noIfMatch.status).toBe(422);
    expect(errorCode(noIfMatch.body)).toBe('VALIDATION_FAILED');

    const patched = await call<{ data: Json }>(api.baseUrl, 'PATCH', `/api/v1/semantics/${created.id}`, {
      description: '更新后的描述',
    }, { headers: { 'If-Match': `"${created.version}"` } });
    expect(patched.status).toBe(200);
    expect(patched.body.data.version).toBe(2);
    expect(patched.body.data.description).toBe('更新后的描述');

    const conflict = await call<{ error: Json }>(api.baseUrl, 'PATCH', `/api/v1/semantics/${created.id}`, {
      name: '换名',
    }, { headers: { 'If-Match': '"1"' } });
    expect(conflict.status).toBe(409);
    expect(errorCode(conflict.body)).toBe('VERSION_CONFLICT');

    const removed = await call(api.baseUrl, 'DELETE', `/api/v1/semantics/${created.id}`);
    expect(removed.status).toBe(204);
    const gone = await call<{ error: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${created.id}`);
    expect(gone.status).toBe(404);
    expect(errorCode(gone.body)).toBe('SEMANTIC_NOT_FOUND');
  });

  it('同名检查 422 VALIDATION_FAILED；软删后允许同名重建', async () => {
    const api = await open();
    const first = await createSemantic(api, { name: '同名语义', steps: [gotoStep('st_1')] });
    const duplicate = await call<{ error: Json }>(api.baseUrl, 'POST', '/api/v1/semantics', {
      name: '同名语义',
      steps: [gotoStep('st_1')],
    });
    expect(duplicate.status).toBe(422);
    expect(errorCode(duplicate.body)).toBe('VALIDATION_FAILED');

    expect((await call(api.baseUrl, 'DELETE', `/api/v1/semantics/${first.id}`)).status).toBe(204);
    const rebuilt = await createSemantic(api, { name: '同名语义', steps: [gotoStep('st_1')] });
    expect(rebuilt.id).not.toBe(first.id);
  });

  it('DELETE 仍被用例引用 → 409 SEMANTIC_IN_USE（details 带引用用例）；usage 可查', async () => {
    const api = await open();
    const semantic = await createSemantic(api, { name: '被引用语义', steps: [gotoStep('st_1')] });
    const created = await createCase(api, '引用用例', [semanticStep('st_1', semantic.id)]);

    const usage = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}/usage`);
    expect(usage.status).toBe(200);
    expect(usage.body.data.active.map((item: Json) => item.caseId)).toEqual([created.id]);
    expect(usage.body.data.activeStepReferences).toBe(1);
    expect(usage.body.data.deleted).toEqual([]);

    const blocked = await call<{ error: Json }>(api.baseUrl, 'DELETE', `/api/v1/semantics/${semantic.id}`);
    expect(blocked.status).toBe(409);
    expect(errorCode(blocked.body)).toBe('SEMANTIC_IN_USE');
    expect(JSON.stringify(blocked.body.error.details)).toContain('引用用例');
  });
});

describe('业务语义预览与 SEMANTIC_* 错误码', () => {
  it('preview 试编译成功，并把语义闭包带进官方编译的 caseSnapshot', async () => {
    const engine = createFakeEngine();
    const api = await open({ engine });
    const semantic = await createSemantic(api, { name: '预览语义', steps: [gotoStep('st_1')] });

    const preview = await call<{ data: Json }>(api.baseUrl, 'POST', `/api/v1/semantics/${semantic.id}/preview`);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.data.text).toBe('// fake spec');
    expect(preview.body.data.stepsCount).toBe(1);
    expect(engine.compileCalls.at(-1)?.caseSnapshot.semantics?.map((item) => item.id)).toEqual([semantic.id]);
  });

  it('循环引用 → 422 SEMANTIC_CYCLE', async () => {
    const api = await open();
    const a = await createSemantic(api, { name: '语义 A', steps: [gotoStep('st_a')] });
    const b = await createSemantic(api, { name: '语义 B', steps: [semanticStep('st_b', a.id)] });
    const patched = await call<{ data: Json }>(api.baseUrl, 'PATCH', `/api/v1/semantics/${a.id}`, {
      steps: [semanticStep('st_a', b.id)],
    }, { headers: { 'If-Match': `"${a.version}"` } });
    expect(patched.status).toBe(200);

    const preview = await call<{ error: Json }>(api.baseUrl, 'POST', `/api/v1/semantics/${a.id}/preview`);
    expect(preview.status).toBe(422);
    expect(errorCode(preview.body)).toBe('SEMANTIC_CYCLE');
  });

  it('嵌套超过 3 层 → 422 SEMANTIC_DEPTH_EXCEEDED', async () => {
    const api = await open();
    const s4 = await createSemantic(api, { name: '层4', steps: [gotoStep('st_4')] });
    const s3 = await createSemantic(api, { name: '层3', steps: [semanticStep('st_3', s4.id)] });
    const s2 = await createSemantic(api, { name: '层2', steps: [semanticStep('st_2', s3.id)] });
    const s1 = await createSemantic(api, { name: '层1', steps: [semanticStep('st_1', s2.id)] });

    const preview = await call<{ error: Json }>(api.baseUrl, 'POST', `/api/v1/semantics/${s1.id}/preview`);
    expect(preview.status).toBe(422);
    expect(errorCode(preview.body)).toBe('SEMANTIC_DEPTH_EXCEEDED');
  });

  it('展开后的原子步骤超过 500 → 422 SEMANTIC_EXPANSION_LIMIT', async () => {
    const api = await open();
    const innerSteps = Array.from({ length: 50 }, (_unused, index) => gotoStep(`inner_${index}`));
    const inner = await createSemantic(api, { name: '大语义', steps: innerSteps });
    const outer = await createSemantic(api, {
      name: '外层语义',
      steps: Array.from({ length: 11 }, (_unused, index) => semanticStep(`call_${index}`, inner.id)),
    });

    const preview = await call<{ error: Json }>(api.baseUrl, 'POST', `/api/v1/semantics/${outer.id}/preview`);
    expect(preview.status).toBe(422);
    expect(errorCode(preview.body)).toBe('SEMANTIC_EXPANSION_LIMIT');
  });

  it('调用点缺必填实参 → 422 SEMANTIC_PARAM_MISSING（validate）', async () => {
    const api = await open();
    const semantic = await createSemantic(api, {
      name: '必填参数语义',
      steps: [gotoStep('st_1')],
      params: [{ name: 'user', description: '用户名', required: true }],
    });
    // 保存不校验实参完整性（允许先保存后补），validate / run 才校验
    const created = await createCase(api, '缺参用例', [semanticStep('st_1', semantic.id)]);

    const validated = await call<{ error: Json }>(api.baseUrl, 'POST', `/api/v1/cases/${created.id}/validate`, {});
    expect(validated.status).toBe(422);
    expect(errorCode(validated.body)).toBe('SEMANTIC_PARAM_MISSING');
  });
});

describe('语义 NL 镜像：7 态流转与原子 accept', () => {
  it('PUT nl → create → claim → submit → accept：steps/params/stepOrigin 原子写回且 version+1', async () => {
    const api = await open();
    const semantic = await createSemantic(api, { name: '登录复合语义', steps: [gotoStep('st_0')] });

    const missingNl = await call<{ error: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}/nl`);
    expect(missingNl.status).toBe(404);

    const nl = await putSemanticNl(api, semantic.id, '打开登录页\n在「用户名」输入 {{user}}');
    expect(nl.status).toBe('draft');
    expect(nl.lines).toHaveLength(2);
    // PUT nl 本身会让 version+1；accept 的 version 期望从「当前版本」起算
    const afterNl = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}`);
    const baseVersion = afterNl.body.data.version as number;

    const generation = await createSemanticGeneration(api, semantic.id);
    expect(generation.targetKind).toBe('semantic');
    expect(generation.targetId).toBe(semantic.id);
    expect(generation.caseId).toBeUndefined();
    expect(generation.status).toBe('queued');

    const generating = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}`);
    expect(generating.body.data.nl.status).toBe('generating');

    // 共享队列按 targetKind 过滤（用例/语义共用同一队列端点）
    const queue = await call<{ data: { items: Json[] } }>(
      api.baseUrl,
      'GET',
      '/api/v1/nl/generations?status=queued&targetKind=semantic',
    );
    expect(queue.status).toBe(200);
    expect(queue.body.data.items.map((item) => item.id)).toEqual([generation.id]);
    const caseQueue = await call<{ data: { items: Json[] } }>(
      api.baseUrl,
      'GET',
      '/api/v1/nl/generations?status=queued&targetKind=case',
    );
    expect(caseQueue.body.data.items).toEqual([]);

    const history = await call<{ data: { items: Json[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/semantics/${semantic.id}/nl/generations`,
    );
    expect(history.status).toBe(200);
    expect(history.body.data.items.map((item) => item.id)).toEqual([generation.id]);

    const claimed = await claimGeneration(api, generation.id);
    const steps = [
      gotoStep('st_1', 'https://login.example.com/'),
      { id: 'st_2', action: 'fill', target: { by: 'label', text: '用户名' }, value: '{{user}}' },
    ];
    const submitted = await submitGeneration(api, generation.id, claimed.leaseId, steps, {
      st_1: { nlLine: 1 },
      st_2: { nlLine: 2 },
    });
    expect(submitted.status).toBe('ready');

    const accepted = await acceptGeneration(api, semantic.id, generation.id);
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const acceptedSemantic = accepted.body.data.semantic as Json;
    const acceptedGeneration = accepted.body.data.generation as Json;
    expect(acceptedSemantic.version).toBe(baseVersion + 1);
    expect(acceptedSemantic.steps).toHaveLength(2);
    // 派生参数必须显式 required:true（不能依赖契约默认值 false）
    expect(acceptedSemantic.params).toEqual([
      expect.objectContaining({ name: 'user', required: true }),
    ]);
    expect(acceptedSemantic.stepOrigin).toEqual({ st_1: { nlLine: 1 }, st_2: { nlLine: 2 } });
    expect(acceptedSemantic.nl.status).toBe('generated');
    expect(acceptedGeneration.status).toBe('accepted');

    const reread = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}`);
    expect(reread.body.data.nl.status).toBe('generated');
    expect(reread.body.data.params[0].required).toBe(true);

    // accept 幂等：重复接受返回同一结果，不重复自增版本
    const replay = await acceptGeneration(api, semantic.id, generation.id);
    expect(replay.status).toBe(200);
    expect(replay.body.data.semantic.version).toBe(acceptedSemantic.version);

    // NL DELETE：移除 nl 与 stepOrigin，保留 steps
    const removed = await call(api.baseUrl, 'DELETE', `/api/v1/semantics/${semantic.id}/nl`);
    expect(removed.status).toBe(204);
    const afterRemove = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}`);
    expect(afterRemove.body.data.nl).toBeNull();
    expect(afterRemove.body.data.steps).toHaveLength(2);
  });

  it('reject / cancel；accept 过期文本 → 409 NL_STALE 且不半写（force 后成功）', async () => {
    const api = await open();
    const semantic = await createSemantic(api, { name: '流转语义', steps: [gotoStep('st_0')] });
    await putSemanticNl(api, semantic.id, '打开首页\n点击登录');
    const stepOrigin = { st_1: { nlLine: 1 } };

    // cancel：queued 直接取消
    const cancelledGen = await createSemanticGeneration(api, semantic.id);
    const cancelled = await call<{ data: Json }>(
      api.baseUrl,
      'POST',
      `/api/v1/semantics/${semantic.id}/nl/generations/${cancelledGen.id}/cancel`,
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');

    // reject：ready 后拒绝
    const rejectedGen = await createSemanticGeneration(api, semantic.id);
    const rejectedClaim = await claimGeneration(api, rejectedGen.id);
    await submitGeneration(api, rejectedGen.id, rejectedClaim.leaseId, [gotoStep('st_1')], stepOrigin);
    const rejected = await call<{ data: Json }>(
      api.baseUrl,
      'POST',
      `/api/v1/semantics/${semantic.id}/nl/generations/${rejectedGen.id}/reject`,
      { reason: '业务语义不符' },
    );
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.status).toBe('rejected');
    expect(rejected.body.data.error.code).toBe('NL_GENERATION_REJECTED');

    // 过期文本：submit 后改文本 → accept 409，任务仍 ready、语义未被写（不半写）
    const staleGen = await createSemanticGeneration(api, semantic.id);
    const staleClaim = await claimGeneration(api, staleGen.id);
    await submitGeneration(api, staleGen.id, staleClaim.leaseId, [gotoStep('st_1')], stepOrigin);
    await putSemanticNl(api, semantic.id, '打开首页\n点击登录\n确认登录');
    const beforeAccept = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}`);
    const versionBeforeAccept = beforeAccept.body.data.version as number;

    const blocked = await acceptGeneration(api, semantic.id, staleGen.id);
    expect(blocked.status).toBe(409);
    expect(errorCode(blocked.body)).toBe('NL_STALE');

    const stillReady = await call<{ data: Json }>(
      api.baseUrl,
      'GET',
      `/api/v1/semantics/${semantic.id}/nl/generations/${staleGen.id}`,
    );
    expect(stillReady.body.data.status).toBe('ready');
    const untouched = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${semantic.id}`);
    expect(untouched.body.data.version).toBe(versionBeforeAccept);

    const forced = await acceptGeneration(api, semantic.id, staleGen.id, { force: true });
    expect(forced.status, JSON.stringify(forced.body)).toBe(200);
    expect(forced.body.data.generation.status).toBe('accepted');
    expect(forced.body.data.semantic.version).toBe(versionBeforeAccept + 1);
  });

  it('影响面扫描：破坏性参数变更未 force → 409 NL_STALE（消息含受影响用例数）', async () => {
    const api = await open();
    const semantic = await createSemantic(api, {
      name: '带参数语义',
      steps: [gotoStep('st_0')],
      params: [{ name: 'user', description: '用户名', required: true }],
    });
    // 用例调用点显式传 user 实参；保存时语义可运行（无 nl）
    const created = await createCase(api, '受参数影响用例', [semanticStep('st_1', semantic.id, { user: '固定用户' })]);
    await putSemanticNl(api, semantic.id, '打开首页\n点击登录');
    const generation = await createSemanticGeneration(api, semantic.id);
    const claimed = await claimGeneration(api, generation.id);
    // 新结果不再使用任何 {{变量}} → 参数契约变为空；旧用例的 user 实参变成「多余实参」
    await submitGeneration(api, generation.id, claimed.leaseId, [gotoStep('st_1')], { st_1: { nlLine: 1 } });

    const blocked = await acceptGeneration(api, semantic.id, generation.id);
    expect(blocked.status).toBe(409);
    expect(errorCode(blocked.body)).toBe('NL_STALE');
    expect(blocked.body.error.message).toMatch(/影响 1 个用例/);
    expect(JSON.stringify(blocked.body.error.details)).toContain(created.id);

    const forced = await acceptGeneration(api, semantic.id, generation.id, { force: true });
    expect(forced.status, JSON.stringify(forced.body)).toBe(200);
    expect(forced.body.data.semantic.params).toEqual([]);
  });
});

describe('业务语义快照与门禁', () => {
  it('草稿态语义被引用 → 422 NL_NOT_GENERATED（保存与运行两处）', async () => {
    const api = await open();
    const draft = await createSemantic(api, { name: '草稿语义', steps: [], nl: { text: '打开首页并登录' } });

    const rejected = await call<{ error: Json }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '引用草稿用例',
      steps: [semanticStep('st_1', draft.id)],
    });
    expect(rejected.status).toBe(422);
    expect(errorCode(rejected.body)).toBe('NL_NOT_GENERATED');

    // 运行门禁：先建可运行语义 + 用例，再把语义改成草稿态（有 nl、steps 清空）
    const runnable = await createSemantic(api, { name: '可运行语义', steps: [gotoStep('st_1')] });
    const created = await createCase(api, '运行门禁用例', [semanticStep('st_1', runnable.id)]);
    await putSemanticNl(api, runnable.id, '打开首页');
    // PUT nl 会让 version+1，PATCH 的 If-Match 必须取最新版本
    const runnableNow = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/semantics/${runnable.id}`);
    const emptied = await call<{ data: Json }>(api.baseUrl, 'PATCH', `/api/v1/semantics/${runnable.id}`, {
      steps: [],
    }, { headers: { 'If-Match': `"${runnableNow.body.data.version}"` } });
    expect(emptied.status).toBe(200);

    const run = await call<{ error: Json }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: created.id },
    });
    expect(run.status).toBe(422);
    expect(errorCode(run.body)).toBe('NL_NOT_GENERATED');
  });

  it('4 个 caseSnapshot 构建点均带 semantics[]（validate / specPreview / run case / run suite）', async () => {
    const engine = createFakeEngine();
    const api = await open({ engine });
    const semantic = await createSemantic(api, { name: '快照语义', steps: [gotoStep('st_sem', 'https://app.example.com/home')] });
    const created = await createCase(api, '快照用例', [semanticStep('st_1', semantic.id)]);
    const expectedIds = [semantic.id];

    // 1) validate
    const validated = await call<{ data: Json }>(api.baseUrl, 'POST', `/api/v1/cases/${created.id}/validate`, {});
    expect(validated.status).toBe(200);
    expect(engine.compileCalls.at(-1)?.caseSnapshot.semantics?.map((item) => item.id)).toEqual(expectedIds);

    // 2) specPreview
    const preview = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/cases/${created.id}/spec?preview=1`);
    expect(preview.status).toBe(200);
    expect(engine.compileCalls.at(-1)?.caseSnapshot.semantics?.map((item) => item.id)).toEqual(expectedIds);

    // 3) run（case）
    const caseRun = await call<{ data: Json }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: created.id },
    });
    expect(caseRun.status).toBe(202);
    await waitRunTerminal(api, caseRun.body.data.id);
    expect(engine.calls.at(-1)?.caseSnapshot.semantics?.map((item) => item.id)).toEqual(expectedIds);

    // 4) run（suite）
    const suite = await call<{ data: Json }>(api.baseUrl, 'POST', '/api/v1/suites', {
      name: '快照套件',
      caseIds: [created.id],
    });
    expect(suite.status).toBe(201);
    const suiteRun = await call<{ data: Json }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'suite', suiteId: suite.body.data.id },
    });
    expect(suiteRun.status).toBe(202);
    await waitRunTerminal(api, suiteRun.body.data.id);
    expect(engine.calls.at(-1)?.caseSnapshot.semantics?.map((item) => item.id)).toEqual(expectedIds);
  });

  it('inferSystemId 穿透语义内 goto：用例只调用语义也能推断被测系统', async () => {
    const api = await open();
    const system = await call<{ data: Json }>(api.baseUrl, 'POST', '/api/v1/systems', {
      name: '登录系统',
      baseUrl: 'https://login.example.test',
      domains: ['login.example.test'],
      enabled: true,
    });
    expect(system.status).toBe(201);

    const semantic = await createSemantic(api, {
      name: '登录语义',
      steps: [gotoStep('st_login', 'https://login.example.test/signin')],
    });
    const created = await createCase(api, '只调用语义的用例', [semanticStep('st_1', semantic.id)]);

    const run = await call<{ data: Json }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: created.id },
    });
    expect(run.status).toBe(202);
    await waitRunTerminal(api, run.body.data.id);
    const detail = await call<{ data: Json }>(api.baseUrl, 'GET', `/api/v1/runs/${run.body.data.id}`);
    expect(detail.body.data.authCases[0].systemId).toBe(system.body.data.id);
  });

  it('meta.capabilities.semantics 可读（enabled/计数/展开硬上限）并可被 strict 契约校验通过', async () => {
    const api = await open();
    await createSemantic(api, { name: '计数语义', steps: [gotoStep('st_1')] });
    const meta = await call<{ data: Json }>(api.baseUrl, 'GET', '/api/v1/meta');
    expect(meta.status).toBe(200);
    const semantics = meta.body.data.capabilities.semantics as Json;
    expect(semantics.enabled).toBe(true);
    expect(semantics.count).toBeGreaterThanOrEqual(1);
    expect(semantics.maxDepth).toBe(3);
    expect(semantics.maxExpandedSteps).toBe(500);
    // 严格契约（strict）：meta 响应**整包**必须被 contracts 的 metaResponseSchema 接受。
    // v2 起 capabilities.steps / capabilities.parity 已进契约，不再做投影（不再剥字段后再 parse）。
    const parsed = metaResponseSchema.safeParse(meta.body.data);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    // 新增能力字段仍单独断言语义（契约只保证形状，计数口径由 /api/v1/parity 用例覆盖）
    expect(meta.body.data.capabilities.steps).toEqual({ actions: expect.any(Number), targetOps: expect.any(Number) });
    expect(meta.body.data.capabilities.parity).toMatchObject({ coverage: expect.any(Number), unclassified: 0 });
  });
});
