import { STEP_ACTIONS, TARGET_OPS } from '@pw-auto/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { call, cleanupDir, makeTempDir, startApiIn, type TestApi } from './helpers.ts';

/**
 * v2 官方对齐度量端点（GET /api/v1/parity）与 meta 摘要的验收测试。
 *
 * 关键断言：coverage=100 且 unclassified=[]（「未归类官方成员 = 0」的运行期表达），
 * exclusions 每条都带中文原因，四面计数自洽。
 */

const dirs: string[] = [];
const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

interface ParityPayload {
  officialVersion: string;
  expectedVersion: string;
  versionMatches: boolean;
  coverage: number;
  unclassified: { class: string; member: string }[];
  staleEntries: { class: string; member: string }[];
  exclusions: { class: string; member: string; reason: string }[];
  counts: {
    officialMembers: number;
    libraryMembers: number;
    testMembers: number;
    mcpMembers: number;
    cliMembers: number;
    byKind: Record<string, number>;
    actions: number;
    targetOps: number;
    configKeys: number;
  };
  fingerprint: string;
  typesEntry: string;
  runtime: { detectedVersion: string; source: 'cli' | 'fallback' };
}

interface MetaPayload {
  capabilities: {
    steps: { actions: number; targetOps: number };
    parity: {
      officialVersion: string;
      coverage: number;
      unclassified: number;
      staleEntries: number;
      exclusions: number;
      officialMembers: number;
    };
  };
}

/** 注入空 CLI 路径：探测直接走 fallback，不 spawn 子进程（用例快且确定） */
async function open(): Promise<TestApi> {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const api = await startApiIn(dataDir, { engine: null, playwrightCliPath: '' });
  apis.push(api);
  return api;
}

describe('GET /api/v1/parity（官方对齐度量）', () => {
  it('coverage=100、unclassified/staleEntries 为空、exclusions 均带中文原因、四面计数自洽', async () => {
    const api = await open();
    const response = await call<{ data: ParityPayload }>(api.baseUrl, 'GET', '/api/v1/parity');
    expect(response.status).toBe(200);
    const data = response.body.data;

    // 门禁的两个核心不变量
    expect(data.coverage).toBe(100);
    expect(data.unclassified).toEqual([]);
    expect(data.staleEntries).toEqual([]);

    // 官方版本与清单来源
    expect(data.officialVersion).toBe('1.65.0');
    expect(data.expectedVersion).toBe('1.65.0');
    expect(data.versionMatches).toBe(true);
    expect(data.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(data.typesEntry).toContain('@playwright+test@1.65.0');
    expect(data.runtime.source).toBe('fallback');

    // 明确不做的成员必须给出原因（空串 = 契约缺陷）
    expect(data.exclusions.length).toBeGreaterThan(0);
    expect(data.exclusions.every((item) => item.reason.trim().length > 0)).toBe(true);
    expect(data.exclusions.some((item) => item.member === 'pause' && item.class === 'Page')).toBe(true);

    // 四面 + 分桶计数自洽
    const counts = data.counts;
    expect(counts.officialMembers).toBe(counts.libraryMembers + counts.testMembers);
    expect(Object.values(counts.byKind).reduce((sum, value) => sum + value, 0)).toBe(counts.officialMembers);
    // 数量从 contracts 派生（不硬编码）：动作表/定位器族扩增时这里自动跟随
    expect(counts.actions).toBe(STEP_ACTIONS.length);
    expect(counts.targetOps).toBe(TARGET_OPS.length);
    expect(counts.mcpMembers).toBeGreaterThan(0);
    expect(counts.cliMembers).toBeGreaterThan(0);
    expect(counts.configKeys).toBeGreaterThan(0);
  });

  it('meta.capabilities.steps 与 parity.summary 与 /parity 同源', async () => {
    const api = await open();
    const meta = await call<{ data: MetaPayload }>(api.baseUrl, 'GET', '/api/v1/meta');
    const parity = await call<{ data: ParityPayload }>(api.baseUrl, 'GET', '/api/v1/parity');
    expect(meta.status).toBe(200);
    expect(meta.body.data.capabilities.steps).toEqual({
      actions: STEP_ACTIONS.length,
      targetOps: TARGET_OPS.length,
    });
    const summary = meta.body.data.capabilities.parity;
    expect(summary.coverage).toBe(100);
    expect(summary.unclassified).toBe(0);
    expect(summary.staleEntries).toBe(0);
    expect(summary.coverage).toBe(parity.body.data.coverage);
    expect(summary.exclusions).toBe(parity.body.data.exclusions.length);
    expect(summary.officialMembers).toBe(parity.body.data.counts.officialMembers);
    expect(summary.officialVersion).toBe(parity.body.data.officialVersion);
  });
});
