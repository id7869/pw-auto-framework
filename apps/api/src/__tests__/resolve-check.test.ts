/**
 * validate 定位预检（plan §4.1）端到端：诊断产出 + run 阻断 + 回退开关。
 *
 * 探针通过 startApi({ resolveProbe }) 注入 FakeProbe —— 不碰真浏览器/外网，
 * 只验证「求解 count → 产诊断 → 阻断 run」这条确定性链路。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { describeTarget, type Target } from '@pw-auto/contracts';
import { UNAVAILABLE_PROBE, type ResolveProbe } from '../services/resolve-check.ts';
import { createFakeEngine } from './fake-engine.ts';
import { call, cleanupDir, dataOf, startApi, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

/** 命中数按 describeTarget 文本配置；未配置的定位器一律视为唯一（count=1） */
function fakeProbe(counts: Record<string, number>, options: { reachable?: boolean; available?: boolean } = {}): ResolveProbe {
  return {
    kind: 'fake',
    isAvailable: () => options.available !== false,
    open: async () => options.reachable !== false,
    count: async (target: Target) => {
      const key = describeTarget(target);
      const value = counts[key];
      return { count: value === undefined ? 1 : value };
    },
    close: async () => {},
  };
}

const AMBIGUOUS_STEP = { by: 'text' as const, text: '保存成功' };
const AMBIGUOUS_KEY = describeTarget(AMBIGUOUS_STEP);

async function createCase(steps: unknown[]): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name: '定位预检用例',
    mode: 'steps',
    steps,
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

const gotoStep = { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' };
const ambiguousAssertStep = { id: 'st_2', action: 'expectVisible', target: AMBIGUOUS_STEP };

describe('validate 定位预检（resolve-check）', () => {
  it('同一文案多命中 → AMBIGUOUS_TARGET（含候选与消歧建议），并阻断 run（422）', async () => {
    api = await startApi({ engine: createFakeEngine(), resolveProbe: fakeProbe({ [AMBIGUOUS_KEY]: 5 }) });
    const caseId = await createCase([gotoStep, ambiguousAssertStep]);

    const validated = await call<{ data: Record<string, any> }>(api.baseUrl, 'POST', `/api/v1/cases/${caseId}/validate`, {});
    expect(validated.status).toBe(200);
    const diagnostics = validated.body.data.diagnostics as Record<string, any>[];
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.kind).toBe('AMBIGUOUS_TARGET');
    expect(diagnostics[0]!.stepIndex).toBe(1);
    expect(diagnostics[0]!.suggestion).toBeTruthy();
    expect(diagnostics[0]!.candidates[0].count).toBe(5);

    // 门禁：诊断命中 → run 被拒，且不落库（列表仍为空）
    const rejected = await call<{ error: { code: string; details?: { path: string; message: string }[] } }>(
      api.baseUrl,
      'POST',
      '/api/v1/runs',
      { target: { kind: 'case', caseId } },
    );
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe('VALIDATION_FAILED');
    expect(rejected.body.error.details?.[0]?.message).toContain('AMBIGUOUS_TARGET');

    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toHaveLength(0);
  });

  it('validate?resolveCheck=false 回退：不产诊断，run 恢复放行', async () => {
    api = await startApi({ engine: createFakeEngine(), resolveProbe: fakeProbe({ [AMBIGUOUS_KEY]: 5 }) });
    const caseId = await createCase([gotoStep, ambiguousAssertStep]);

    const validated = await call<{ data: Record<string, any> }>(
      api.baseUrl,
      'POST',
      `/api/v1/cases/${caseId}/validate?resolveCheck=false`,
      {},
    );
    expect(validated.status).toBe(200);
    expect(validated.body.data.diagnostics).toBeUndefined();

    const created = await call<{ data: { id: string; options: Record<string, any> } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect([200, 202]).toContain(created.status);
    // 回退只影响「有没有诊断可用来阻断」：run 选项仍按缺省 resolveCheck=true 记录，但诊断为空
    expect(created.body.data.options.validate.diagnostics).toEqual([]);
  });

  it('一个都没命中 → TARGET_NOT_FOUND；UNREACHED 不算失败不阻断', async () => {
    api = await startApi({
      engine: createFakeEngine(),
      resolveProbe: fakeProbe({ [AMBIGUOUS_KEY]: 0 }),
    });
    const missingCaseId = await createCase([gotoStep, ambiguousAssertStep]);
    const missing = await call<{ data: Record<string, any> }>(
      api.baseUrl,
      'POST',
      `/api/v1/cases/${missingCaseId}/validate`,
      {},
    );
    expect(missing.body.data.diagnostics[0].kind).toBe('TARGET_NOT_FOUND');

    // 没有 goto → 页面上下文未知 → UNREACHED（未验证，不阻断）
    const unreachedCaseId = await createCase([ambiguousAssertStep]);
    const unreached = await call<{ data: Record<string, any> }>(
      api.baseUrl,
      'POST',
      `/api/v1/cases/${unreachedCaseId}/validate`,
      {},
    );
    expect(unreached.body.data.diagnostics[0].kind).toBe('UNREACHED');

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: unreachedCaseId },
    });
    expect([200, 202]).toContain(created.status);
  });

  it('探针不可用：不产诊断、不阻断，只回 RESOLVE_CHECK_UNAVAILABLE 警告（绝不伪造结论）', async () => {
    api = await startApi({ engine: createFakeEngine(), resolveProbe: UNAVAILABLE_PROBE });
    const caseId = await createCase([gotoStep, ambiguousAssertStep]);
    const validated = await call<{ data: Record<string, any> }>(api.baseUrl, 'POST', `/api/v1/cases/${caseId}/validate`, {});
    expect(validated.status).toBe(200);
    expect(validated.body.data.diagnostics).toBeUndefined();
    expect((validated.body.data.warnings as { code: string }[]).map((item) => item.code)).toContain(
      'RESOLVE_CHECK_UNAVAILABLE',
    );
  });

  it('诊断过期（步骤已改）不再阻断 run，只留 warning（不拿过期结论拦运行）', async () => {
    api = await startApi({ engine: createFakeEngine(), resolveProbe: fakeProbe({ [AMBIGUOUS_KEY]: 3 }) });
    const caseId = await createCase([gotoStep, ambiguousAssertStep]);
    const validated = await call<{ data: Record<string, any> }>(api.baseUrl, 'POST', `/api/v1/cases/${caseId}/validate`, {});
    expect(validated.body.data.diagnostics).toHaveLength(1);

    const current = await call<{ data: { version: number } }>(api.baseUrl, 'GET', `/api/v1/cases/${caseId}`);
    const patched = await call(api.baseUrl, 'PATCH', `/api/v1/cases/${caseId}`, {
      steps: [gotoStep, { id: 'st_3', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '首页' } }],
    }, { headers: { 'if-match': String(current.body.data.version) } });
    expect(patched.status).toBe(200);

    const created = await call<{ data: { id: string; diagnostics: { warnings: string[] } } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect([200, 202]).toContain(created.status);
  });
});
