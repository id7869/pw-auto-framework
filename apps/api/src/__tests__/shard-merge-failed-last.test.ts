/**
 * F3 回归（t23）：最后收口的分片自己失败时，「合并完成」的提示必须与事实一致。
 *
 * 实测根因（见 output）：**不是没登记**，而是产物列表默认按 created_at 升序、limit=20（contracts 的
 * artifactListQuerySchema + repositories/runs.ts 的 listArtifacts）。合并产物是收口前最后创建的，
 * 排在最后；失败 run 的逐项产物（trace/screenshot/evidence/aria…）一多，首页就只看得到最早那 20 条 →
 * 「取不到 merged-html-report」。最后一片绿时产物少，合并产物落在首页 → 「正常」。
 *
 * 因此这里断言两件事：
 * 1) 合并产物确实登记且可下载（kind 过滤 + 下载 200 非空）；
 * 2) 提示给出**可达**的取法与分页口径（不再是一句无路径承诺）。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShardMergeExecutor, ShardMergeInput } from '../services/shard-merge.ts';
import { createFakeEngine } from './fake-engine.ts';
import { call, cleanupDir, startApi, waitFor, type ApiResponse, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

interface ArtifactItem {
  id: string;
  kind: string;
  fileName: string;
}

/** 假合并：在 workspaceDir/merged-report 下写 N 个资产 + index.html */
function mergeInWorkspace(assets: number, partial: boolean, calls: ShardMergeInput[]): ShardMergeExecutor {
  return async (input) => {
    calls.push(input);
    const reportDir = join(input.workspaceDir, 'merged-report');
    mkdirSync(join(reportDir, 'data'), { recursive: true });
    for (let index = 0; index < assets; index += 1) {
      writeFileSync(join(reportDir, 'data', `asset-${index}.js`), 'x' + String(index), 'utf8');
    }
    writeFileSync(join(reportDir, 'index.html'), '<html><body>merged fail-last report</body></html>', 'utf8');
    return {
      status: 'merged',
      partial,
      partialReason: partial ? '部分分片缺 blob' : null,
      reportDir,
      files: assets + 1,
      warnings: [],
    };
  };
}

/** 复现「失败 run 逐项产物很多」：每个用例调用都额外带 25 个产物 */
function noisyArtifacts(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    relPath: `artifacts/dummy-${index}.txt`,
    fileName: `dummy-${index}.txt`,
    kind: 'stdout' as const,
    sizeBytes: 3,
    sha256: 'a'.repeat(64),
    contentType: 'text/plain',
    itemKey: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  }));
}

async function createCase(name: string): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name,
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  return (response.body as { data: { id: string } }).data.id;
}

async function createSuite(caseIds: string[]): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/suites', {
    name: 'F3 套件',
    caseIds,
  });
  return (response.body as { data: { id: string } }).data.id;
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
  const created: ApiResponse<{ data: Record<string, any> }> = await call(api!.baseUrl, 'POST', '/api/v1/runs', body);
  expect(created.status).toBe(202);
  return waitTerminal(created.body.data.id as string);
}

async function listArtifacts(runId: string, query = ''): Promise<ArtifactItem[]> {
  const response = await call<{ data: { items: ArtifactItem[] } }>(
    api!.baseUrl,
    'GET',
    `/api/v1/runs/${runId}/artifacts${query}`,
  );
  expect(response.status).toBe(200);
  return response.body.data.items;
}

describe('F3：最后收口分片失败时的合并产物（提示与事实一致）', () => {
  it('最后一片失败：合并产物确实登记且可下载；提示给出可达取法与分页口径', async () => {
    const calls: ShardMergeInput[] = [];
    // 失败 run 会产出大量逐项产物 —— 这里用 25 个假产物还原「首页放不下」的现场
    const engine = createFakeEngine({ state: { outcome: 'expected' }, artifacts: noisyArtifacts(25) });
    api = await startApi({ engine, mergeExecutor: mergeInWorkspace(35, true, calls) });
    const suiteId = await createSuite([await createCase('A'), await createCase('B'), await createCase('C'), await createCase('D')]);

    const shard1 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
    expect(shard1.status).toBe('passed');
    engine.state.outcome = 'unexpected'; // 最后收口的分片自己失败
    const shard2 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });
    expect(shard2.status).toBe('failed');
    expect(calls).toHaveLength(1);

    // ① 根因事实：默认首页（created_at 升序 + limit 20）确实不含合并产物
    const defaultPage = await listArtifacts(shard2.id as string);
    expect(defaultPage.length).toBe(20);
    expect(defaultPage.filter((item) => item.kind === 'merged-html-report')).toHaveLength(0);

    // ② 用提示里给的过滤条件就能完整取到
    const merged = await listArtifacts(shard2.id as string, '?kind=merged-html-report&limit=100');
    expect(merged).toHaveLength(36);
    expect(merged.every((item) => item.kind === 'merged-html-report')).toBe(true);
    const indexArtifact = merged.find((item) => item.fileName === 'index.html');
    expect(indexArtifact).toBeDefined();
    const download = await call<string>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${shard2.id}/artifacts/${indexArtifact!.id}/content`,
    );
    expect(download.status).toBe(200);
    expect(download.text.length).toBeGreaterThan(0);
    expect(download.text).toContain('merged fail-last report');

    // ③ 提示必须与事实一致：给出过滤查询、登记数、分页口径（而不是一句无路径承诺）
    const warnings = (shard2.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('分片合并完成');
    expect(warnings).toContain('已登记 36 个产物');
    expect(warnings).toContain(`/api/v1/runs/${shard2.id}/artifacts?kind=merged-html-report`);
    expect(warnings).toContain('最后一页');
    // 分片状态未被改判
    expect(shard2.mergedPartial).toBe(true);
    const shards = shard2.shards as { current: number; status: string }[];
    expect(shards.map((item) => item.current + ':' + item.status)).toEqual(['1:passed', '2:failed']);
  });

  it('对照：最后一片绿且产物不多时，合并产物在默认首页就能看到（原有观感不变）', async () => {
    const calls: ShardMergeInput[] = [];
    const engine = createFakeEngine();
    api = await startApi({ engine, mergeExecutor: mergeInWorkspace(5, false, calls) });
    const suiteId = await createSuite([await createCase('A'), await createCase('B')]);

    await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
    const shard2 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });
    expect(shard2.status).toBe('passed');
    expect(shard2.mergedPartial).toBeUndefined();

    const defaultPage = await listArtifacts(shard2.id as string);
    expect(defaultPage.filter((item) => item.kind === 'merged-html-report').length).toBeGreaterThan(0);
    const merged = await listArtifacts(shard2.id as string, '?kind=merged-html-report&limit=100');
    expect(merged).toHaveLength(6);
  });

  it('报告目录落在运行工作区之外 → 一个都不登记，提示明确「未登记、不可下载」', async () => {
    const calls: ShardMergeInput[] = [];
    const outside = mkdtempSync(join(tmpdir(), 'pw-merge-outside-'));
    try {
      const outsideMerge: ShardMergeExecutor = async (input) => {
        calls.push(input);
        const reportDir = join(outside, 'merged-report');
        mkdirSync(reportDir, { recursive: true });
        writeFileSync(join(reportDir, 'index.html'), '<html>outside</html>', 'utf8');
        return { status: 'merged', partial: false, partialReason: null, reportDir, files: 1, warnings: [] };
      };
      const engine = createFakeEngine();
      api = await startApi({ engine, mergeExecutor: outsideMerge });
      const suiteId = await createSuite([await createCase('A'), await createCase('B')]);

      await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
      const shard2 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });

      expect(await listArtifacts(shard2.id as string, '?kind=merged-html-report')).toHaveLength(0);
      const warnings = (shard2.diagnostics.warnings as string[]).join('\n');
      expect(warnings).toContain('未登记任何产物');
      expect(warnings).toContain('不可下载');
      // 不许出现「已登记 … 可直接取」这类承诺
      expect(warnings).not.toContain('已登记 1 个产物');
      expect(shard2.mergedPartial).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('合并执行器抛错 → 收口不被阻断（run 照常终态），并如实降级为 partial', async () => {
    const throwing: ShardMergeExecutor = async () => {
      throw new Error('模拟合并器崩溃');
    };
    const engine = createFakeEngine();
    api = await startApi({ engine, mergeExecutor: throwing });
    const suiteId = await createSuite([await createCase('A'), await createCase('B')]);

    await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
    const shard2 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });

    // 关键：run 必须正常收口（旧风险是合并抛错把 finalizeRun 跳过后卡在 running）
    expect(shard2.status).toBe('passed');
    expect(shard2.mergedPartial).toBe(true);
    const warnings = (shard2.diagnostics.warnings as string[]).join('\n');
    // 执行器抛错在合并方法内部就被收窄成 failed 结论（不抛给调用方），因此诊断里是这条可读原因；
    // 外层 try/catch 只是最后一道保险（DB/序列化等意外），两者都不许阻断收口。
    expect(warnings).toContain('分片合并执行器抛错');
    expect(warnings).toContain('模拟合并器崩溃');
    expect(warnings).toContain('分片合并不完整');
  });
});
