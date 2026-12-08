/**
 * 分片批合并编排（plan §4.6；t22）。
 *
 * 背景：t20 把分片改成「api 层切成员、逐调用不带官方 shard」，于是引擎自己不会再做 merge-reports；
 * 合并改由 api 在**一批分片全部终态**时收口：最后收口的那一片收集各分片 blob → 合并 → 登记
 * merged-html-report（复用既有产物端点下载/预览）。合并失败或缺分片只标 mergedPartial + warning，
 * 绝不改判各分片 run 状态。
 *
 * 本文件用**注入的 fake 合并执行器**（不 spawn 官方 merge-reports）：只验 api 的触发时机、入参、
 * 产物登记与 mergedPartial 口径。
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectMergedReportArtifacts,
  defaultShardMergeExecutor,
  type ShardMergeExecutor,
  type ShardMergeInput,
} from '../services/shard-merge.ts';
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
  contentType: string;
}

/** 路径归一：断言只关心「哪次 run 的哪个用例目录」 */
function posix(path: string): string {
  return path.split('\\').join('/');
}

/** fake 合并执行器：merged 时真的在 workspaceDir 下写一份报告（产物登记/下载要用真实文件） */
function fakeMerge(behavior: 'merged' | 'failed', calls: ShardMergeInput[]): ShardMergeExecutor {
  return async (input) => {
    calls.push(input);
    if (behavior === 'failed') {
      return {
        status: 'failed',
        partial: true,
        partialReason: '官方 merge-reports 退出码 1：模拟合并失败',
        reportDir: null,
        files: 0,
        warnings: ['分片合并不完整：模拟合并失败'],
      };
    }
    const reportDir = join(input.workspaceDir, 'merged-report');
    mkdirSync(join(reportDir, 'data'), { recursive: true });
    writeFileSync(join(reportDir, 'index.html'), '<html><body>merged shard report</body></html>', 'utf8');
    writeFileSync(join(reportDir, 'data', 'app.js'), 'console.log("merged")', 'utf8');
    return { status: 'merged', partial: false, partialReason: null, reportDir, files: 2, warnings: [] };
  };
}

async function createCase(name: string): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name,
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return (response.body as { data: { id: string } }).data.id;
}

async function createSuite(caseIds: string[]): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/suites', {
    name: '合并批',
    caseIds,
  });
  expect(response.status).toBe(201);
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

describe('默认合并执行器（defaultShardMergeExecutor 形状契约）', () => {
  it('空目录入参时真的调到了 automation（返回它的「没有可合并的分片目录」，而非「未导出」）', async () => {
    // 空数组不会触达 CLI，因此这条用例不 spawn 任何进程 —— 它验的是「适配层调对了入口与形状」。
    const outcome = await defaultShardMergeExecutor({
      workspaceDir: tmpdir(),
      blobDirs: [],
      cliPath: join(tmpdir(), 'playwright-cli.js'),
      timeoutMs: 1000,
      label: 'shape-contract',
    });
    expect(outcome.status).toBe('failed');
    expect(outcome.partial).toBe(true);
    const text = outcome.warnings.join('\n');
    expect(text).toContain('没有可合并的分片目录');
    // 反证：没有走到「未导出合并能力」的分支（否则说明 automation 的导出名又变了）
    expect(text).not.toContain('未导出');
  });

  it('没有 CLI 入口 → skipped + partial，不伪造合并成功', async () => {
    const outcome = await defaultShardMergeExecutor({
      workspaceDir: tmpdir(),
      blobDirs: [join(tmpdir(), 'x')],
      cliPath: null,
      timeoutMs: 1000,
      label: 'no-cli',
    });
    expect(outcome.status).toBe('skipped');
    expect(outcome.partial).toBe(true);
    expect(outcome.reportDir).toBeNull();
  });
});

describe('合并产物索引（collectMergedReportArtifacts）', () => {
  it('索引真实文件：relPath 相对 run 工作区、sha256/size 取磁盘真实值、超上限如实告警', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'pw-merge-artifacts-'));
    try {
      const runWorkspace = join(dataDir, 'runs', 'run_x');
      const reportDir = join(runWorkspace, 'merged-report');
      mkdirSync(join(reportDir, 'data'), { recursive: true });
      writeFileSync(join(reportDir, 'index.html'), '<html>ok</html>', 'utf8');
      writeFileSync(join(reportDir, 'data', 'app.js'), 'x', 'utf8');

      const collected = collectMergedReportArtifacts(runWorkspace, reportDir);
      expect(collected.artifacts.map((item) => item.relPath).sort()).toEqual([
        'merged-report/data/app.js',
        'merged-report/index.html',
      ]);
      expect(collected.artifacts.every((item) => item.kind === 'merged-html-report')).toBe(true);
      const index = collected.artifacts.find((item) => item.fileName === 'index.html')!;
      expect(index.contentType).toBe('text/html');
      expect(index.sizeBytes).toBe(Buffer.byteLength('<html>ok</html>', 'utf8'));
      expect(index.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(index.itemKey).toBeNull();

      // 上限截断：只登记 1 个 + 明确告警（不静默丢文件）
      const capped = collectMergedReportArtifacts(runWorkspace, reportDir, 1);
      expect(capped.artifacts).toHaveLength(1);
      expect(capped.warnings.join('\n')).toContain('超过索引上限');
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('分片批合并编排（plan §4.6）', () => {
  it('2 分片批全部终态后产出 merged-html-report 并可下载（只在最后一片触发一次）', async () => {
    const calls: ShardMergeInput[] = [];
    const engine = createFakeEngine();
    api = await startApi({ engine, mergeExecutor: fakeMerge('merged', calls) });
    const suiteId = await createSuite([await createCase('用例A'), await createCase('用例B')]);

    const shard1 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
    expect(shard1.status).toBe('passed');
    // 本批还没齐（分片 2 尚不存在）→ 不该合并
    expect(calls).toHaveLength(0);
    expect(await listArtifacts(shard1.id, 'merged-html-report')).toHaveLength(0);

    const shard2 = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });
    expect(shard2.status).toBe('passed');
    // 恰好触发一次，且入参覆盖两片的 blob 目录
    expect(calls).toHaveLength(1);
    const mergeInput = calls[0]!;
    expect(posix(mergeInput.workspaceDir)).toBe(posix(join(api.dataDir, 'runs', shard2.id as string)));
    expect(mergeInput.blobDirs).toHaveLength(2);
    const dirs = mergeInput.blobDirs.map(posix);
    expect(dirs.some((dir) => dir.includes(posix(shard1.id as string)) && dir.endsWith('/case-0/blob-report'))).toBe(true);
    expect(dirs.some((dir) => dir.includes(posix(shard2.id as string)) && dir.endsWith('/case-0/blob-report'))).toBe(true);
    expect(mergeInput.label).toContain(shard2.id as string);
    expect(mergeInput.cliPath === null || typeof mergeInput.cliPath === 'string').toBe(true);

    // 产物：两份文件都登记为 merged-html-report，且能下载
    const artifacts = await listArtifacts(shard2.id, 'merged-html-report');
    expect(artifacts.map((item) => item.fileName).sort()).toEqual(['app.js', 'index.html']);
    const indexArtifact = artifacts.find((item) => item.fileName === 'index.html')!;
    expect(indexArtifact.contentType).toBe('text/html');
    const download = await call<string>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${shard2.id}/artifacts/${indexArtifact.id}/content`,
    );
    expect(download.status).toBe(200);
    expect(download.text).toContain('merged shard report');
    // 完整合并 → 不标 partial
    expect(shard2.mergedPartial).toBeUndefined();
    expect((shard2.diagnostics.warnings as string[]).join('\n')).toContain('分片合并完成');
  });

  it('合并失败 / 有分片没跑绿 → mergedPartial=true 且不掩盖各分片状态', async () => {
    const calls: ShardMergeInput[] = [];
    const engine = createFakeEngine({ state: { outcome: 'unexpected' } });
    api = await startApi({ engine, mergeExecutor: fakeMerge('failed', calls) });
    const suiteId = await createSuite([await createCase('用例A'), await createCase('用例B')]);

    const failedShard = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 1, total: 2 } } });
    expect(failedShard.status).toBe('failed');

    engine.state.outcome = 'expected';
    const mergedShard = await runAndWait({ target: { kind: 'suite', suiteId }, options: { shard: { current: 2, total: 2 } } });
    expect(mergedShard.status).toBe('passed');

    // 合并失败 → partial；且分片 1 没跑绿也要标出来
    expect(mergedShard.mergedPartial).toBe(true);
    expect(calls).toHaveLength(1);
    const warnings = (mergedShard.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('分片合并不完整');
    expect(warnings).toContain('模拟合并失败');
    expect(warnings).toContain('分片合并未产出统一 HTML');
    expect(await listArtifacts(mergedShard.id, 'merged-html-report')).toHaveLength(0);

    // 不改判：分片 1 仍 failed，分片 2 仍 passed；shards 两态可辨
    const refetched = await call<{ data: Record<string, any> }>(api.baseUrl, 'GET', `/api/v1/runs/${failedShard.id}`);
    expect(refetched.body.data.status).toBe('failed');
    const shards = mergedShard.shards as { current: number; status: string }[];
    expect(shards.map((item) => item.current + ':' + item.status)).toEqual(['1:failed', '2:passed']);
  });

  it('单项目 run 完全不走合并路径（无 merged-html-report、无额外产物）', async () => {
    const calls: ShardMergeInput[] = [];
    const engine = createFakeEngine();
    api = await startApi({ engine, mergeExecutor: fakeMerge('merged', calls) });
    const caseId = await createCase('单项目');

    const run = await runAndWait({ target: { kind: 'case', caseId } });
    expect(run.status).toBe('passed');
    expect(calls).toHaveLength(0);
    expect(run.mergedPartial).toBeUndefined();
    expect(run.shards).toBeUndefined();
    const merged = await listArtifacts(run.id, 'merged-html-report');
    expect(merged).toHaveLength(0);
    // 只有引擎给的报告产物（json-report），没有「凭空多出来的」合并目录
    const all = await listArtifacts(run.id);
    expect(all.every((item) => item.kind !== 'merged-html-report')).toBe(true);
  });
});
