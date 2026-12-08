import { mkdtempSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  createEngine,
  AutomationExecutionEngine,
  EVIDENCE_FIXTURE_PREAMBLE_LINES,
  mergeShardBlobDirs,
  type CaseSnapshot,
  type EngineRunOptions,
} from '../index.ts';
import { removeDirWithRetry } from './helpers/fs-cleanup.ts';
import { startFixtureServer, type FixtureServer } from './helpers/fixture-server.ts';
import { readStoredZip } from './helpers/zip-read.ts';

interface Harness {
  server: FixtureServer;
  engine: AutomationExecutionEngine;
  workspaces: string[];
  workspace: () => string;
}

async function createHarness(): Promise<Harness> {
  const server = await startFixtureServer();
  const engine = createEngine() as AutomationExecutionEngine;
  const workspaces: string[] = [];
  return {
    server,
    engine,
    workspaces,
    workspace: () => {
      const dir = mkdtempSync(join(tmpdir(), 'pw-auto-engine-'));
      workspaces.push(dir);
      return dir;
    },
  };
}

function baseSteps(port: number, name = '自动化'): CaseSnapshot['steps'] {
  return [
    { id: 's1', action: 'goto', url: `http://127.0.0.1:${port}/echo?name=${name}` },
    { id: 's2', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '演示站' } },
    { id: 's3', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: `你好，${name}` },
  ];
}

function snapshotFor(steps: CaseSnapshot['steps'], rows?: CaseSnapshot['rows']): CaseSnapshot {
  return {
    caseId: 'case_1',
    name: '演示用例',
    mode: 'steps',
    steps,
    code: null,
    tags: [],
    ...(rows === undefined ? {} : { rows }),
  };
}

function options(overrides: EngineRunOptions = {}): EngineRunOptions {
  return {
    timeoutMs: 600_000,
    caseTimeoutMs: 60_000,
    retries: 0,
    workers: 1,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    headed: false,
    browser: 'chromium',
    failOnFlaky: false,
    ...overrides,
  };
}

describe('engine.run · 官方 Playwright Test 离线集成', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness();
  });

  afterEach(async () => {
    for (const dir of harness.workspaces.splice(0)) {
      await removeDirWithRetry(dir);
    }
  });

  afterAll(async () => {
    await harness.engine.shutdown();
    await harness.server.close();
  });

  it('数据驱动 2 行（动态 origin + 页面级等待）→ 编译/校验/运行一致，逐行 itemKey/title/outcome 与产物齐全', async () => {
    const controller = new AbortController();
    const phases: string[] = [];
    const baseUrl = `http://127.0.0.1:${harness.server.port}`;
    const caseSnapshot = snapshotFor(
      [
        { id: 's1', action: 'goto', url: '{{base}}/echo?name={{名字}}' },
        { id: 's2', action: 'waitFor', state: 'visible', timeoutMs: 5000 },
        { id: 's3', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '演示站' } },
        { id: 's4', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，{{名字}}' },
        { id: 's5', action: 'fill', target: { by: 'placeholder', text: '姓名' }, value: '{{名字}}' },
        { id: 's6', action: 'press', key: 'Enter', target: { by: 'placeholder', text: '姓名' } },
        { id: 's7', action: 'setViewport', width: 1280, height: 720 },
        { id: 's8', action: 'screenshot' },
      ],
      [
        { rowIndex: 0, data: { base: baseUrl, 名字: '自动化' } },
        { rowIndex: 1, data: { base: baseUrl, 名字: '张三' } },
      ],
    );

    // create/validate 与 run 必须一致：动态 origin 编译期放行（warning），运行期由官方 page.goto 校验。
    const validated = await harness.engine.compile({ caseSnapshot });
    expect(validated.ok).toBe(true);
    expect(validated.itemKeys).toEqual(['case_1#row:0', 'case_1#row:1']);
    expect(validated.warnings.map((warning) => warning.code)).toContain('DYNAMIC_ORIGIN');

    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot,
        options: options(),
      },
      {
        onPhase: (phase) => phases.push(phase),
        signal: controller.signal,
        logger: () => {},
      },
    );

    expect(result.status).toBe('passed');
    expect(result.exitCode).toBe(0);
    expect(result.stats).toEqual({ expected: 2, unexpected: 0, flaky: 0, skipped: 0, durationMs: expect.any(Number) });
    expect(result.items.map((item) => item.itemKey)).toEqual(['case_1#row:0', 'case_1#row:1']);
    expect(result.items.map((item) => item.rowIndex)).toEqual([0, 1]);
    expect(result.items.every((item) => item.title.includes('[row:'))).toBe(true);
    expect(result.items.every((item) => item.outcome === 'expected')).toBe(true);
    expect(result.items[0]?.attempts[0]?.status).toBe('passed');
    expect(result.items[0]?.attempts[0]?.steps.length).toBeGreaterThanOrEqual(7);
    expect(result.diagnostics.warnings.some((warning) => warning.includes('编译期跳过协议静态校验'))).toBe(true);

    const kinds = new Set(result.artifacts.map((artifact) => artifact.kind));
    expect(kinds.has('json-report')).toBe(true);
    expect(kinds.has('spec')).toBe(true);
    expect(kinds.has('stdout')).toBe(true);
    expect(kinds.has('stderr')).toBe(true);
    expect(result.artifacts.find((artifact) => artifact.kind === 'json-report')?.sha256).toMatch(/^[0-9a-f]{64}$/);

    expect(result.environment.playwright).toBe('1.65.0');
    expect(result.environment.node).toBe(process.versions.node);
    expect(result.environment.timezone.length).toBeGreaterThan(0);
    expect(result.reportPath).toContain('report.json');
    expect(result.diagnostics.specPath).toContain('case_1.spec.ts');
    expect(result.diagnostics.reportPath).toBe(result.reportPath);
    expect(result.diagnostics.playwrightCliPath.endsWith('cli.js')).toBe(true);
    expect(result.diagnostics.command).toContain('test');
    expect(result.diagnostics.workspaceDir.length).toBeGreaterThan(0);
    expect(phases).toEqual(['compile', 'prepare', 'execute', 'parse', 'artifacts', 'done']);
  }, 180_000);

  it('断言失败 → failed，保留官方 error/errorHash 与 trace/截图产物', async () => {
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '不匹配的文本' },
        ]),
        options: options(),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );

    expect(result.status).toBe('failed');
    expect(result.exitCode).toBe(1);
    expect(result.stats.unexpected).toBe(1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.itemKey).toBe('case_1');
    expect(result.items[0]?.outcome).toBe('unexpected');
    const attempt = result.items[0]?.attempts[0];
    expect(attempt?.status).toBe('failed');
    expect(attempt?.error?.message).toContain('toHaveText');
    expect(attempt?.errorHash).toMatch(/^[0-9a-f]{64}$/);
    expect(attempt?.error?.location?.file).toContain('case_1.spec.ts');
    expect(attempt?.steps.length).toBeGreaterThan(0);

    const trace = result.artifacts.find((artifact) => artifact.kind === 'trace');
    const screenshot = result.artifacts.find((artifact) => artifact.kind === 'screenshot');
    expect(trace).toBeDefined();
    expect(trace?.itemKey).toBe('case_1');
    expect(screenshot).toBeDefined();
    expect(screenshot?.itemKey).toBe('case_1');
    expect(trace?.sizeBytes).toBeGreaterThan(0);
  }, 180_000);

  it('v3 证据包：失败用例产出 aria/console/network 附件与 evidence.zip，成功用例零证据产物', async () => {
    const failingWorkspace = harness.workspace();
    const failing = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: failingWorkspace,
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '不匹配的文本' },
        ]),
        options: options({ trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );

    expect(failing.status).toBe('failed');
    const attachmentNames = failing.items[0]?.attempts[0]?.attachments.map((attachment) => attachment.name) ?? [];
    expect(attachmentNames).toEqual(
      expect.arrayContaining(['evidence-aria', 'evidence-console', 'evidence-network', 'evidence-manifest']),
    );

    const bundles = failing.artifacts.filter((artifact) => artifact.kind === 'evidence-bundle');
    expect(bundles).toHaveLength(1);
    expect(bundles[0]?.relPath).toBe('evidence/case_1/evidence.zip');
    const zip = readStoredZip(await readFile(join(failingWorkspace, 'evidence/case_1/evidence.zip')));
    expect(zip.map((entry) => entry.name)).toEqual(['aria.yml', 'console.txt', 'manifest.json', 'network.json']);
    expect(zip.every((entry) => entry.crcOk)).toBe(true);
    const aria = zip.find((entry) => entry.name === 'aria.yml')?.data.toString('utf8') ?? '';
    expect(aria.length).toBeGreaterThan(0);
    const network = JSON.parse(zip.find((entry) => entry.name === 'network.json')?.data.toString('utf8') ?? '{}');
    expect(Array.isArray(network.entries)).toBe(true);
    expect(network.entries.length).toBeGreaterThan(0);
    // A5-1 口径在引擎侧也锁死：证据包四个条目全部非空（空 console 走占位）
    for (const entry of zip) expect(entry.data.length).toBeGreaterThan(0);
    // 产物清单里的证据类文件一律 >0 字节（0 字节证据在索引层被拒）
    const evidenceArtifacts = failing.artifacts.filter(
      (artifact) =>
        artifact.relPath.startsWith('evidence/') ||
        artifact.relPath.includes('/evidence/') ||
        artifact.fileName.startsWith('evidence-'),
    );
    expect(evidenceArtifacts.length).toBeGreaterThanOrEqual(3);
    expect(evidenceArtifacts.every((artifact) => artifact.sizeBytes > 0)).toBe(true);
    // 原始 aria 证据文件同样进产物清单（aria-failure）
    expect(failing.artifacts.some((artifact) => artifact.kind === 'aria-failure')).toBe(true);

    const passingWorkspace = harness.workspace();
    const passing = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: passingWorkspace,
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
        ]),
        options: options({ trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(passing.status).toBe('passed');
    const passingAttachments = passing.items[0]?.attempts[0]?.attachments ?? [];
    expect(passingAttachments.filter((attachment) => attachment.name.startsWith('evidence-'))).toEqual([]);
    expect(passing.artifacts.filter((artifact) => artifact.kind === 'evidence-bundle')).toEqual([]);
    expect(passing.artifacts.some((artifact) => artifact.kind === 'aria-failure')).toBe(false);
  }, 180_000);

  it('v3 行号对齐：语义内部失败时 error.location 为 preview 行号（已减证据包 preamble）', async () => {
    const semanticId = 'sem_loc_fail';
    const parentLabel = '复用：注定失败的语义';
    const caseSnapshot: CaseSnapshot = {
      ...snapshotFor([{ id: 'c1', action: 'semantic', semanticId, args: { n: '1' }, label: parentLabel }]),
      semantics: [
        {
          id: semanticId,
          name: '失败语义',
          version: 1,
          params: [{ name: 'n', required: true }],
          steps: [
            { id: 'sg_1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
            {
              id: 'sg_2',
              action: 'expectText',
              target: { by: 'testId', testId: 'hello' },
              value: '不匹配的文本',
              label: '断言行数文案',
            },
          ],
        },
      ],
    };
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot,
        options: options({ trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );

    expect(result.status).toBe('failed');
    expect(result.diagnostics.specLineOffset).toBe(EVIDENCE_FIXTURE_PREAMBLE_LINES);
    const location = result.items[0]?.attempts[0]?.error?.location;
    expect(location).toBeDefined();
    expect(location?.file.endsWith('.spec.ts')).toBe(true);

    // preview = 不注入证据包的编译产物（/spec?preview=1 走同一条 compile 路径）
    const preview = await harness.engine.compile({ caseSnapshot });
    expect(preview.specLineOffset).toBe(0);
    const needle = `test.step(${JSON.stringify(parentLabel)}`;
    const previewLine = (preview.specSource as string).split('\n').findIndex((line) => line.includes(needle)) + 1;
    expect(previewLine).toBeGreaterThan(0);
    expect(location?.line).toBe(previewLine);

    // 真正执行的 spec 里该行确实比 preview 多一个 preamble（证明是换算，不是碰巧）
    const executed = await readFile(result.diagnostics.specPath as string, 'utf8');
    const executedLine = executed.split('\n').findIndex((line) => line.includes(needle)) + 1;
    expect(executedLine - previewLine).toBe(EVIDENCE_FIXTURE_PREAMBLE_LINES);
  }, 180_000);

  it('t8-F6：单项目 run 不产 blob-report；shard.total>1 时才产 blob reporter 产物', async () => {
    const single = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
        ]),
        options: options({ trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(single.status).toBe('passed');
    // 与 v2 产物清单一致：不因 blob 双写多出 blob-report/report.zip
    expect(single.artifacts.some((artifact) => artifact.relPath.startsWith('blob-report/'))).toBe(false);
    // P1 §4.6：单项目 run 不做分片合并 —— 不产 merged-report，也不带 merged 字段
    expect(single.artifacts.some((artifact) => artifact.relPath.startsWith('merged-report/'))).toBe(false);
    expect(single.mergedHtmlReport).toBeUndefined();
    expect(single.mergedPartial).toBeUndefined();

    const sharded = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
        ]),
        options: options({ shard: { current: 1, total: 2 }, trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(sharded.status).toBe('passed');
    // 官方 blob reporter 按分片命名（report-<shard>.zip），这里按前缀+扩展名匹配
    const blob = sharded.artifacts.find((artifact) => /^blob-report\/report(-\d+)?\.zip$/.test(artifact.relPath));
    expect(blob, JSON.stringify(sharded.artifacts.map((artifact) => artifact.relPath))).toBeDefined();
    expect(blob?.contentType).toBe('application/zip');
    // P1 §4.6：分片 run 必须产出统一 HTML（官方 merge-reports 真跑），且不是 partial
    expect(sharded.mergedPartial).toBeUndefined();
    expect(sharded.mergedHtmlReport?.partial).toBe(false);
    const merged = sharded.artifacts.find((artifact) => artifact.kind === 'merged-html-report');
    expect(merged, JSON.stringify(sharded.artifacts.map((artifact) => artifact.relPath))).toBeDefined();
    expect(merged?.relPath).toBe('merged-report/index.html');
  }, 180_000);

  it('P1 §4.6：某分片 blob 缺失 → 仍产出统一 HTML，但标 mergedPartial 且不掩盖本分片 json', async () => {
    const ws = harness.workspace();
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: ws,
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
        ]),
        options: options({
          shard: { current: 1, total: 2 },
          mergeBlobDirs: [join(ws, 'shard-2', 'blob-report')],
          trace: 'off',
          screenshot: 'off',
        }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status).toBe('passed');
    expect(result.mergedPartial).toBe(true);
    expect(result.mergedHtmlReport?.partial, result.diagnostics.warnings.join(' | ')).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.kind === 'merged-html-report')).toBe(true);
    // 合并不完整绝不掩盖本分片自己的结果来源
    expect(result.artifacts.some((artifact) => artifact.kind === 'json-report' && artifact.relPath === 'report.json')).toBe(true);
    expect(result.diagnostics.warnings.join(' ')).toContain('分片合并不完整');
  }, 180_000);

  it('P1 §4.6（repair-round-2）：shard 1/2 + 2/2 都 passed（空分片不拖红），两份 blob 合并出可下载的统一 HTML', async () => {
    const ws1 = harness.workspace();
    const ws2 = harness.workspace();
    const caseSnapshot = snapshotFor([
      { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
      { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
    ]);
    const ctx = { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} };

    const shard1 = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: ws1,
        dataRoot: tmpdir(),
        caseSnapshot,
        options: options({ shard: { current: 1, total: 2 }, trace: 'off', screenshot: 'off' }),
      },
      ctx,
    );
    expect(shard1.status).toBe('passed');
    expect(shard1.items).toHaveLength(1);
    expect(shard1.artifacts.some((artifact) => artifact.relPath === 'blob-report/report-1.zip')).toBe(true);
    // 2/2 合并前先记下分片 1 的 blob 字节：合并必须只读分片产物（硬链接/复制都不能改源）
    const shard1BlobPath = join(ws1, 'blob-report', 'report-1.zip');
    const shard1BlobBefore = await readFile(shard1BlobPath);

    // 2/2：整批用例只有 1 个 test 时官方就是 0 项（退出码 0、照写 report.json 与 blob）——必须 passed
    const shard2 = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: ws2,
        dataRoot: tmpdir(),
        caseSnapshot,
        options: options({
          shard: { current: 2, total: 2 },
          mergeBlobDirs: [join(ws1, 'blob-report')],
          trace: 'off',
          screenshot: 'off',
        }),
      },
      ctx,
    );
    expect(shard2.status, shard2.error?.message).toBe('passed');
    expect(shard2.items).toHaveLength(0);
    expect(shard2.diagnostics.warnings.join(' ')).toContain('未分到任何 test');

    // 两份分片 blob 都进了合并（多目录先汇总成单目录），产出可下载的 merged-report/index.html
    expect(shard2.mergedPartial).toBeUndefined();
    expect(shard2.mergedHtmlReport?.partial).toBe(false);
    expect(shard2.mergedHtmlReport?.files).toBeGreaterThan(0);
    // 两份分片 blob（1/2 与 2/2）都进了同一次合并
    expect(shard2.mergedHtmlReport?.blobCount).toBe(2);
    const mergedHtml = shard2.artifacts.find(
      (artifact) => artifact.kind === 'merged-html-report' && artifact.relPath === 'merged-report/index.html',
    );
    expect(mergedHtml, JSON.stringify(shard2.artifacts.map((artifact) => artifact.relPath))).toBeDefined();
    expect(mergedHtml?.contentType).toBe('text/html');
    expect(mergedHtml?.sizeBytes).toBeGreaterThan(0);
    // 合并只读分片产物：分片 1 自己的 blob 逐字节未变、json 原地保留
    const shard1BlobAfter = await readFile(shard1BlobPath);
    expect(shard1BlobAfter.equals(shard1BlobBefore), '合并不得改动分片 blob').toBe(true);
    await expect(readFile(join(ws1, 'report.json'), 'utf8')).resolves.toContain('suites');
  }, 240_000);

  it('P1 §4.6（t21）：api 层切分后显式合并 —— 两个真实分片 blob → 非空 index.html，源字节不变', async () => {
    const ws1 = harness.workspace();
    const ws2 = harness.workspace();
    const outRoot = harness.workspace();
    const caseSnapshot = snapshotFor([
      { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
      { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
    ]);
    const ctx = { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} };
    // 模拟 api 层切分：两次独立引擎调用各自带一个官方分片（每个工作区各产一份 blob）
    const shard1 = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: ws1,
        dataRoot: tmpdir(),
        caseSnapshot,
        options: options({ shard: { current: 1, total: 2 }, trace: 'off', screenshot: 'off' }),
      },
      ctx,
    );
    const shard2 = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: ws2,
        dataRoot: tmpdir(),
        caseSnapshot,
        options: options({ shard: { current: 2, total: 2 }, trace: 'off', screenshot: 'off' }),
      },
      ctx,
    );
    expect(shard1.status, shard1.error?.message).toBe('passed');
    expect(shard2.status, shard2.error?.message).toBe('passed');

    const blob1 = join(ws1, 'blob-report', 'report-1.zip');
    const blob2 = join(ws2, 'blob-report', 'report-2.zip');
    const before1 = await readFile(blob1);
    const before2 = await readFile(blob2);
    const listStaging = async (): Promise<string[]> =>
      (await readdir(tmpdir())).filter((name) => name.startsWith('pw-auto-merge-blobs-')).sort();
    const stagingBefore = await listStaging();

    // 显式入口：与官方 shard 无关，调用方直接给分片 blob 目录 + 输出目录
    const outDir = join(outRoot, 'api-merged');
    const merged = await mergeShardBlobDirs([join(ws1, 'blob-report'), join(ws2, 'blob-report')], outDir);
    expect(merged.status, merged.warnings.join(' | ')).toBe('merged');
    expect(merged.partial).toBe(false);
    expect(merged.blobCount).toBe(2);
    expect(merged.files).toBeGreaterThan(0);
    expect(merged.reportDir).toBe(outDir);
    const html = await stat(join(outDir, 'index.html'));
    expect(html.isFile()).toBe(true);
    expect(html.size).toBeGreaterThan(0);
    // 合并只读源分片：两份 blob 逐字节不变；staging 临时目录不留残骸
    expect((await readFile(blob1)).equals(before1)).toBe(true);
    expect((await readFile(blob2)).equals(before2)).toBe(true);
    expect(await listStaging()).toEqual(stagingBefore);
  }, 300_000);

  it('P1 §4.6（R3）：合并失败不留下会被登记成 merged-html-report 的 index.html', async () => {
    const ws = harness.workspace();
    const badShard = join(ws, 'bad-shard');
    await mkdir(badShard, { recursive: true });
    // 坏 blob：扩展名是 .zip 但内容不是 zip → 官方 merge-reports 必然失败（真实失败路径）
    await writeFile(join(badShard, 'report-9.zip'), 'not-a-zip', 'utf8');
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: ws,
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
        ]),
        options: options({
          shard: { current: 1, total: 2 },
          mergeBlobDirs: [badShard],
          trace: 'off',
          screenshot: 'off',
        }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    // 合并失败绝不改判 run 状态（用例本身通过）
    expect(result.status, result.error?.message).toBe('passed');
    expect(result.mergedHtmlReport).toBeUndefined();
    expect(result.mergedPartial).toBe(true);
    // 走到的是「真实 CLI 失败」而不是「没有 blob 可合并」：warning 里必须有 merge-reports 失败原因、不含跳过语
    const mergeWarnings = result.diagnostics.warnings.join(' ');
    expect(mergeWarnings).toContain('merge-reports');
    expect(mergeWarnings).not.toContain('分片合并跳过');
    // 关键：工作区不残留 merged-report/（否则会被 artifact 索引按路径约定登记成 merged-html-report）
    await expect(stat(join(ws, 'merged-report'))).rejects.toThrow();
    expect(result.artifacts.some((artifact) => artifact.kind === 'merged-html-report')).toBe(false);
    // 本分片自己的结果来源不受影响
    expect(result.artifacts.some((artifact) => artifact.kind === 'json-report' && artifact.relPath === 'report.json')).toBe(true);
  }, 240_000);

  it('P1 §4.10（R4）：page.clock 真把时间推到未来 —— 真实浏览器断言可见日期', async () => {
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          // 先装假时钟，再打开页面：页面脚本读到的就是 2027-01-01
          { id: 'c1', action: 'clockInstall', isoTime: '2027-01-01T00:00:00Z' },
          { id: 'c2', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/clock` },
          { id: 'c3', action: 'click', target: { by: 'testId', testId: 'read-clock' } },
          { id: 'c4', action: 'expectText', target: { by: 'testId', testId: 'clock-out' }, value: '2027-01-01' },
          // 快进 1 天：官方 page.clock.fastForward 推进假时钟，页面重新读取即为次日
          { id: 'c5', action: 'clockFastForward', ms: 86400000 },
          { id: 'c6', action: 'click', target: { by: 'testId', testId: 'read-clock' } },
          { id: 'c7', action: 'expectText', target: { by: 'testId', testId: 'clock-out' }, value: '2027-01-02' },
        ]),
        options: options({ trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status, JSON.stringify(result.items[0]?.attempts[0]?.error)).toBe('passed');
    expect(result.stats.expected).toBe(1);
    expect(result.stats.unexpected).toBe(0);
  }, 180_000);

  it('重试后通过 → flaky 语义（stats.flaky + attempts[0]=failed/attempts[1]=passed）', async () => {
    const token = randomUUID();
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/flaky?token=${token}` },
          { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: 'ok' },
        ]),
        options: options({ retries: 1, failOnFlaky: false, trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );

    expect(result.status).toBe('passed');
    expect(result.stats.flaky).toBe(1);
    expect(result.stats.unexpected).toBe(0);
    expect(result.items[0]?.outcome).toBe('flaky');
    expect(result.items[0]?.attempts).toHaveLength(2);
    expect(result.items[0]?.attempts.map((attempt) => attempt.status)).toEqual(['failed', 'passed']);
    expect(result.items[0]?.attempts[0]?.error?.message).toContain('第一次失败');
  }, 180_000);

  it('AbortSignal 取消 → cancelled，进程树被清理', async () => {
    const controller = new AbortController();
    const startedAt = Date.now();
    const runPromise = harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/slow?ms=8000` },
        ]),
        options: options(),
      },
      { onPhase: () => {}, signal: controller.signal, logger: () => {} },
    );
    setTimeout(() => controller.abort(), 900);
    const result = await runPromise;
    expect(result.status).toBe('cancelled');
    expect(Date.now() - startedAt).toBeLessThan(60_000);
    expect(harness.engine.getRegistry().size()).toBe(0);
  }, 180_000);

  it('run 级超时（timeoutMs=1500）→ error + RUN_TIMEOUT', async () => {
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/slow?ms=8000` },
        ]),
        options: options({ timeoutMs: 1500 }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('RUN_TIMEOUT');
    expect(result.error?.message).toContain('运行级超时');
  }, 180_000);

  it('用例级超时（caseTimeoutMs=1200）→ 官方 timedOut 结果，run=failed', async () => {
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([
          { id: 's1', action: 'goto', url: `http://127.0.0.1:${harness.server.port}/slow?ms=8000` },
        ]),
        options: options({ caseTimeoutMs: 1200, trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status).toBe('failed');
    expect(result.stats.unexpected).toBe(1);
    const attempt = result.items[0]?.attempts[0];
    expect(attempt?.status).toBe('timedOut');
    expect(attempt?.error?.message.toLowerCase()).toContain('timeout');
  }, 180_000);

  it('官方入口不可用 → NOT_IMPLEMENTED（不伪造结果），compile 仍可用', async () => {
    const unavailable = createEngine({ playwrightCliPath: 'C:\\no-such-dir\\playwright-cli.js' });
    const result = await unavailable.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor(baseSteps(harness.server.port)),
        options: options(),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('NOT_IMPLEMENTED');
    expect(result.items).toEqual([]);
    // 早失败 run 的版本字段也必须非空（冻结版本占位），便于入库与诊断。
    expect(result.environment.playwright).toBe('1.65.0');
    expect(result.diagnostics.playwrightVersion).toBe('1.65.0');
    expect(result.diagnostics.warnings.some((warning) => warning.includes('入口不可用'))).toBe(true);

    const compiled = await unavailable.compile({ caseSnapshot: snapshotFor(baseSteps(harness.server.port)) });
    expect(compiled.ok).toBe(true);
  }, 60_000);

  it('invalid options 早失败：status=error + VALIDATION_FAILED，environment/diagnostics 版本占位非空', async () => {
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor(baseSteps(harness.server.port)),
        options: options({ workers: 9 }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('VALIDATION_FAILED');
    expect(result.items).toEqual([]);
    expect(result.environment.playwright).toBe('1.65.0');
    expect(result.diagnostics.playwrightVersion).toBe('1.65.0');
    expect(result.diagnostics.warnings.some((warning) => warning.includes('options 校验失败'))).toBe(true);
  }, 60_000);

  it('compile error 早失败：INVALID_STEP，且 CLI 路径/版本字段已探测非空', async () => {
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: snapshotFor([{ id: 's1', action: 'click' }]),
        options: options(),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('INVALID_STEP');
    expect(result.items).toEqual([]);
    expect(result.environment.playwright).toBe('1.65.0');
    expect(result.diagnostics.playwrightVersion).toBe('1.65.0');
    expect(result.diagnostics.playwrightCliPath.endsWith('cli.js')).toBe(true);
  }, 60_000);

  it('code 模式标题自带 [row:N]：不产生数据行 itemKey（rowIndex=null，itemKey=caseId）', async () => {
    const code = [
      "import { test, expect } from '@playwright/test';",
      '',
      "test('原生代码 [row:7]', async ({ page }) => {",
      "  await page.setContent('<h1>ok</h1>');",
      "  await expect(page.getByText('ok')).toBeVisible();",
      '});',
      '',
    ].join('\n');
    const result = await harness.engine.run(
      {
        runId: `run_${randomUUID()}`,
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot: {
          caseId: 'case_code',
          name: '代码用例 [row:9]',
          mode: 'code',
          steps: [],
          code,
          tags: [],
        },
        options: options({ trace: 'off', screenshot: 'off' }),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    expect(result.status).toBe('passed');
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.itemKey).toBe('case_code');
    expect(result.items[0]?.rowIndex).toBeNull();
    expect(result.items[0]?.title).toContain('[row:7]');
  }, 120_000);

  it('compile 校验未知列 → ok=false + UNKNOWN_COLUMN（供 /validate 映射 422）', async () => {
    const compiled = await harness.engine.compile({
      caseSnapshot: snapshotFor(
        [{ id: 's1', action: 'fill', target: { by: 'placeholder', text: '姓名' }, value: '{{不存在}}' }],
        [{ rowIndex: 0, data: { 名字: '张三' } }],
      ),
    });
    expect(compiled.ok).toBe(false);
    expect(compiled.errors[0]?.code).toBe('UNKNOWN_COLUMN');
    expect(compiled.errors[0]?.path).toBe('steps[0].value');
  });
});