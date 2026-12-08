/**
 * 分片语义（plan §4.6 / F2 修复后）端到端。
 *
 * 口径（t20 起）：
 * - **api 层切成员**：按稳定顺序取模把用例分到各分片，只把本分片成员交给引擎；
 * - **逐调用不传官方 shard**：官方 shard 按测试文件分片，而一次引擎调用只跑一个用例（含其数据行），
 *   逐调用带 shard 会让 1 个 test 的调用在 shard k/total 下选中 0 项 → ENGINE_ERROR（t7 实测 F2）；
 * - 空分片（成员数 < 分片数）是合法结果：不调引擎、0 项通过，并在诊断里写清原因；
 * - run.shards / 跨分片 mergedPartial 仍由 api 记账（t15）；官方 shard + mergeBlobDirs 只在未启用的批模式里用。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { ShardMergeExecutor } from '../services/shard-merge.ts';
import { createFakeEngine, type FakeEngine } from './fake-engine.ts';
import { call, cleanupDir, dataOf, startApi, waitFor, type ApiResponse, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

interface RunBody {
  data: Record<string, any>;
  error: { code: string; message: string };
}

interface ArtifactItem {
  id: string;
  kind: string;
  fileName: string;
  contentType: string;
}

/**
 * 合并执行器桩：本文件只验「分片切分与 run.shards 记账」，合并编排由 shard-merge.test.ts 覆盖。
 * 不注入的话会走真实 automation 合并（spawn 官方 CLI），单元测试不该付这个代价。
 */
const noopMerge: ShardMergeExecutor = async () => ({
  status: 'skipped',
  partial: false,
  partialReason: null,
  reportDir: null,
  files: 0,
  warnings: ['测试桩：跳过合并'],
});

async function createCase(name: string): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name,
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function createSuite(caseIds: string[]): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/suites', {
    name: '分片套件',
    caseIds,
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function waitTerminal(runId: string): Promise<Record<string, any>> {
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return response.body.data;
}

async function runAndWait(body: unknown): Promise<Record<string, any>> {
  const created = await call<RunBody>(api!.baseUrl, 'POST', '/api/v1/runs', body);
  expect(created.status).toBe(202);
  return waitTerminal(created.body.data.id as string);
}

async function listArtifacts(runId: string, kind?: string): Promise<ArtifactItem[]> {
  const query = kind === undefined ? '' : `?kind=${encodeURIComponent(kind)}`;
  const response = await call<{ data: { items: ArtifactItem[] } }>(
    api!.baseUrl,
    'GET',
    `/api/v1/runs/${runId}/artifacts${query}`,
  );
  expect(response.status).toBe(200);
  return response.body.data.items;
}

/** 某次 run 实际交给引擎的成员（按调用顺序） */
function engineMembers(engine: FakeEngine, fromCall: number): string[] {
  return engine.calls.slice(fromCall).map((items) => (items.caseSnapshot as unknown as { caseId: string }).caseId);
}

describe('分片语义：api 层切成员（F2）', () => {
  it('2 分片切分：成员互不重叠、并集=全体；逐调用无 shard；每调用至少 1 个 test', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine, mergeExecutor: noopMerge });
    const caseIds = [
      await createCase('用例A'),
      await createCase('用例B'),
      await createCase('用例C'),
      await createCase('用例D'),
    ];
    const suiteId = await createSuite(caseIds);

    const shard1 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
    expect(shard1.status).toBe('passed');
    const shard1Members = engineMembers(engine, 0);
    expect(shard1Members).toHaveLength(2);

    const shard2 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });
    expect(shard2.status).toBe('passed');
    const shard2Members = engineMembers(engine, shard1Members.length);
    expect(shard2Members).toHaveLength(2);

    // 互不重叠
    expect(shard1Members.filter((caseId) => shard2Members.includes(caseId))).toEqual([]);
    // 并集 = 全体（顺序无关）
    expect([...shard1Members, ...shard2Members].sort()).toEqual([...caseIds].sort());

    // 逐调用：没有官方 shard，也没有 mergeBlobDirs（批模式未启用）；且每个调用都至少带 1 个成员步骤
    for (const request of engine.calls) {
      const options = request.options as Record<string, unknown>;
      expect('shard' in options).toBe(false);
      expect('mergeBlobDirs' in options).toBe(false);
      const steps = (request.caseSnapshot as unknown as { steps: unknown[] }).steps;
      expect(steps.length).toBeGreaterThanOrEqual(1);
    }

    // run.shards：两个分片状态都可辨
    const shards = shard2.shards as { current: number; status: string }[];
    expect(shards.map((item) => item.current + ':' + item.status)).toEqual(['1:passed', '2:passed']);
    expect(shard2.mergedPartial).toBeUndefined();
    expect((shard2.diagnostics.warnings as string[]).join('\n')).toContain('分片汇总完成');
  });

  it('空分片（成员数 < 分片数）：不调引擎、0 项通过，不出现 0 项 ENGINE_ERROR', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine, mergeExecutor: noopMerge });
    const caseId = await createCase('单用例');

    const shard1 = await runAndWait({ target: { kind: 'case', caseId }, options: { shard: { current: 1, total: 2 } } });
    expect(shard1.status).toBe('passed');
    const callsAfterShard1 = engine.calls.length;
    expect(callsAfterShard1).toBe(1);

    const shard2 = await runAndWait({ target: { kind: 'case', caseId }, options: { shard: { current: 2, total: 2 } } });
    expect(shard2.status).toBe('passed');
    expect(shard2.error).toBeNull();
    expect(shard2.itemsCount).toBe(0);
    expect(shard2.stats.expected).toBe(0);
    // 关键：空分片不该再调引擎（旧实现会因官方 shard 选中 0 项而报 ENGINE_ERROR）
    expect(engine.calls.length).toBe(callsAfterShard1);
    expect((shard2.diagnostics.warnings as string[]).join('\n')).toContain('没有成员');
    // 状态可辨：分片 2 是 passed（没成员 ≠ 失败），分片 1 也是 passed
    const shards = shard2.shards as { current: number; status: string }[];
    expect(shards.map((item) => item.current + ':' + item.status)).toEqual(['1:passed', '2:passed']);
  });

  it('跨 run mergedPartial：一个分片 failed + 另一个 merged → run 级可辨且不掩盖失败', async () => {
    const engine = createFakeEngine({ state: { outcome: 'unexpected' }, mergedHtmlReport: { partial: true } });
    api = await startApi({ engine, mergeExecutor: noopMerge });
    const caseIds = [await createCase('用例A'), await createCase('用例B')];
    const suiteId = await createSuite(caseIds);

    const failedShard = await runAndWait({
      target: { kind: 'suite', suiteId },
      options: { shard: { current: 1, total: 2 } },
    });
    expect(failedShard.status).toBe('failed');

    engine.state.outcome = 'expected';
    const mergedShard = await runAndWait({
      target: { kind: 'suite', suiteId },
      options: { shard: { current: 2, total: 2 } },
    });
    expect(mergedShard.status).toBe('passed');
    expect(mergedShard.mergedPartial).toBe(true);
    const shards = mergedShard.shards as { current: number; status: string }[];
    expect(shards.map((item) => item.current + ':' + item.status)).toEqual(['1:failed', '2:passed']);
    const warnings = (mergedShard.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('分片合并不完整');
    expect(warnings).toContain('不因此改判 run 状态');

    // 不掩盖失败：分片 1 仍是 failed
    const refetched = await call<{ data: Record<string, any> }>(api.baseUrl, 'GET', `/api/v1/runs/${failedShard.id}`);
    expect(refetched.body.data.status).toBe('failed');
  });

  it('引擎一旦产出 merged-html-report，api 侧如实登记并可下载（产物链路不受分片语义影响）', async () => {
    const engine = createFakeEngine({ mergedHtmlReport: { partial: false } });
    api = await startApi({ engine, mergeExecutor: noopMerge });
    const caseId = await createCase('合并产物');
    const merged = await runAndWait({ target: { kind: 'case', caseId }, options: { shard: { current: 1, total: 2 } } });
    expect(merged.status).toBe('passed');

    const artifacts = await listArtifacts(merged.id, 'merged-html-report');
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]!.kind).toBe('merged-html-report');
    expect(artifacts[0]!.fileName).toBe('index.html');
    expect(artifacts[0]!.contentType).toBe('text/html');
    const download = await call<string>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${merged.id}/artifacts/${artifacts[0]!.id}/content`,
    );
    expect(download.status).toBe(200);
    expect(download.text).toContain('merged report');
  });

  it('单项目 run（不分片）：与 P0 逐字节一致（无 shard/mergeBlobDirs/merged 产物，无 shards 字段）', async () => {
    // 不给 mergedHtmlReport：真实引擎在没有官方 shard 时本来就不会合并
    const engine = createFakeEngine();
    api = await startApi({ engine, mergeExecutor: noopMerge });
    const caseId = await createCase('单项目');

    const run = await runAndWait({ target: { kind: 'case', caseId } });
    expect(run.status).toBe('passed');
    const options = engine.calls[0]!.options as Record<string, unknown>;
    expect('shard' in options).toBe(false);
    expect('mergeBlobDirs' in options).toBe(false);
    expect('blobReport' in options).toBe(false);
    expect(run.shards).toBeUndefined();
    expect(run.mergedPartial).toBeUndefined();
    expect(await listArtifacts(run.id, 'merged-html-report')).toHaveLength(0);
  });
});
