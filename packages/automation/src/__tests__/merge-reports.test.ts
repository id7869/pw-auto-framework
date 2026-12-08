import { mkdtempSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  MERGED_REPORT_DIR_NAME,
  buildMergeReportsArgs,
  mergeBlobReports,
  resolveBlobDirs,
  scanBlobDirs,
  shouldMergeReports,
  stageBlobZips,
  type MergeReportsInput,
  type MergeReportsRunner,
  type ProcessRunResult,
} from '../index.ts';

const workspaces: string[] = [];

function workspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pw-auto-merge-test-'));
  workspaces.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of workspaces.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeBlobDir(root: string, rel: string, shard = 1): Promise<string> {
  const dir = path.join(root, rel);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'report-' + String(shard) + '.zip'), 'blob-bytes', 'utf8');
  return dir;
}

function fakeResult(overrides: Partial<ProcessRunResult> = {}): ProcessRunResult {
  return {
    pid: 1,
    exitCode: 0,
    signal: null,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    durationMs: 1,
    timedOut: false,
    aborted: false,
    spawnError: null,
    ...overrides,
  };
}

/** 从临时 merge config 里取出 outputFolder（官方 html reporter 真正的落盘位置）。 */
async function readOutputFolder(configPath: string): Promise<string> {
  const content = await fs.readFile(configPath, 'utf8');
  const match = /outputFolder:\s*"((?:[^"\\]|\\.)*)"/.exec(content);
  if (match === null) throw new Error('merge config 缺少 outputFolder：' + content);
  return JSON.parse('"' + (match[1] as string) + '"') as string;
}

/** 模拟官方 merge-reports 成功：按 config 的 outputFolder 写 index.html。 */
const writingRunner: MergeReportsRunner = async (_executable, argv) => {
  const configPath = argv[argv.indexOf('--config') + 1] as string;
  const outputFolder = await readOutputFolder(configPath);
  await fs.mkdir(outputFolder, { recursive: true });
  await fs.writeFile(path.join(outputFolder, 'index.html'), '<html>merged</html>', 'utf8');
  return fakeResult();
};

function input(root: string, blobDirs: string[], overrides: Partial<MergeReportsInput> = {}): MergeReportsInput {
  return {
    workspaceDir: root,
    cliPath: '/repo/node_modules/@playwright/test/cli.js',
    blobDirs,
    timeoutMs: 60_000,
    label: 'merge-reports:run_1',
    ...overrides,
  };
}

describe('P1 §4.6 分片合并：何时做、从哪些目录', () => {
  it('单项目 / shard.total=1 / blobReport=false 都不合并；shard.total>1 才合并', () => {
    expect(shouldMergeReports({ shard: null, blobReport: null })).toBe(false);
    expect(shouldMergeReports({ shard: { current: 1, total: 1 }, blobReport: null })).toBe(false);
    expect(shouldMergeReports({ shard: { current: 1, total: 2 }, blobReport: null })).toBe(true);
    expect(shouldMergeReports({ shard: { current: 3, total: 4 }, blobReport: true })).toBe(true);
    expect(shouldMergeReports({ shard: { current: 1, total: 4 }, blobReport: false })).toBe(false);
  });

  it('blob 目录 = 本 run 自己的 blob-report 在前，再接其它分片（去重保序）', () => {
    const root = path.resolve('/ws/run_1');
    expect(resolveBlobDirs(root, [])).toEqual([path.join(root, 'blob-report')]);
    expect(resolveBlobDirs(root, ['/ws/run_0/blob-report', path.join(root, 'blob-report')])).toEqual([
      path.join(root, 'blob-report'),
      '/ws/run_0/blob-report',
    ]);
  });

  it('scanBlobDirs：含 zip 的算可用，不存在/空目录算缺失', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const empty = path.join(root, 'empty');
    await fs.mkdir(empty, { recursive: true });
    const scan = await scanBlobDirs([blob, empty, path.join(root, 'nope')]);
    expect(scan.usable).toEqual([blob]);
    expect(scan.missing).toEqual([empty, path.join(root, 'nope')]);
    expect(scan.blobCount).toBe(1);
  });

  it('官方 argv：merge-reports + --config + 唯一一个 blob 目录（多目录官方直接报错，且绝不带 --reporter）', () => {
    const argv = buildMergeReportsArgs({
      cliPath: '/repo/cli.js',
      configPath: '/tmp/merge.config.ts',
      blobDir: '/tmp/staged-blobs',
    });
    expect(argv).toEqual(['/repo/cli.js', 'merge-reports', '--config', '/tmp/merge.config.ts', '/tmp/staged-blobs']);
    // 位置参数恰好 1 个：@playwright/test 1.65 实测「多目录 = error: too many arguments」
    expect(argv.slice(4)).toHaveLength(1);
    expect(argv).not.toContain('--reporter=html');
  });
});

describe('P1 §4.6 分片合并：多目录必须先汇总成单目录（repair-round-2 真跑口径）', () => {
  it('stageBlobZips：把两个分片目录的 zip 汇总到临时目录，源文件一个不动', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const b = await makeBlobDir(root, 'other-shard', 2);
    const staged = await stageBlobZips([a, b]);
    try {
      expect(staged.stagedCount).toBe(2);
      expect(staged.failures).toEqual([]);
      // 序号前缀保证不同目录里的同名 report-1.zip 不会互相覆盖
      expect((await fs.readdir(staged.stagingDir)).sort()).toEqual(['01-report-1.zip', '02-report-2.zip']);
      // 源目录的 blob 内容一个字节都没动（硬链接只新增目录项，不复制、不改写）
      await expect(fs.readFile(path.join(a, 'report-1.zip'), 'utf8')).resolves.toBe('blob-bytes');
      await expect(fs.readFile(path.join(b, 'report-2.zip'), 'utf8')).resolves.toBe('blob-bytes');
    } finally {
      await fs.rm(staged.stagingDir, { recursive: true, force: true });
    }
  });

  it('两个分片目录 → 合并调用只带一个目录参数（临时汇总目录含 2 份 zip），跑完即清理', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const b = await makeBlobDir(root, 'other-shard', 2);
    const calls: { argv: string[]; stagedDir: string; zips: string[] }[] = [];
    const capturing: MergeReportsRunner = async (_executable, argv) => {
      const stagedDir = argv[argv.length - 1] as string;
      calls.push({ argv: [...argv], stagedDir, zips: (await fs.readdir(stagedDir)).sort() });
      const outputFolder = await readOutputFolder(argv[argv.indexOf('--config') + 1] as string);
      await fs.mkdir(outputFolder, { recursive: true });
      await fs.writeFile(path.join(outputFolder, 'index.html'), '<html>merged</html>', 'utf8');
      return fakeResult();
    };
    const result = await mergeBlobReports(input(root, [a, b]), capturing);
    expect(result.status).toBe('merged');
    expect(result.blobCount).toBe(2);
    expect(result.sourceDirs).toEqual([a, b]);
    expect(calls).toHaveLength(1);
    const call = calls[0] as { argv: string[]; stagedDir: string; zips: string[] };
    // argv = [cli.js, 'merge-reports', '--config', <cfg>, <stagedDir>]：位置参数只有 1 个
    expect(call.argv.slice(4)).toEqual([call.stagedDir]);
    expect(call.zips).toEqual(['01-report-1.zip', '02-report-2.zip']);
    // 汇总目录用完即删；各分片自己的 blob 原地保留
    await expect(fs.stat(call.stagedDir)).rejects.toThrow();
    await expect(fs.stat(path.join(a, 'report-1.zip'))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(b, 'report-2.zip'))).resolves.toBeTruthy();
  });
});

describe('P1 §4.6 分片合并：成功 / 缺分片 / 失败可辨', () => {
  it('全部分片有 blob → merged，产出 merged-report，partial=false', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const b = await makeBlobDir(root, 'other-shard', 2);
    const result = await mergeBlobReports(input(root, [a, b]), writingRunner);
    expect(result.status).toBe('merged');
    expect(result.partial).toBe(false);
    expect(result.partialReason).toBeNull();
    expect(result.reportDir).toBe(path.join(root, MERGED_REPORT_DIR_NAME));
    expect(result.files).toBe(1);
    expect(result.exitCode).toBe(0);
    expect(result.command[1]).toBe('merge-reports');
    expect(result.warnings).toEqual([]);
    await expect(fs.stat(path.join(root, MERGED_REPORT_DIR_NAME, 'index.html'))).resolves.toBeTruthy();
    // merge config 写在系统临时目录、用完即删：不留在工作区冒充产物
    const configPath = result.command[result.command.indexOf('--config') + 1] as string;
    await expect(fs.stat(configPath)).rejects.toThrow();
  });

  it('某分片缺 blob → 仍合并成功的那份，partial=true 且原因点名缺失目录', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const missing = path.join(root, 'crashed-shard', 'blob-report');
    const result = await mergeBlobReports(input(root, [a, missing]), writingRunner);
    expect(result.status).toBe('merged');
    expect(result.partial).toBe(true);
    expect(result.partialReason).toContain(missing);
    expect(result.warnings.join(' ')).toContain('分片合并不完整');
  });

  it('一个 blob 都没有 → skipped + partial（合并不完整可辨），不伪造 merged-report', async () => {
    const root = workspace();
    const result = await mergeBlobReports(input(root, [path.join(root, 'blob-report')]), writingRunner);
    expect(result.status).toBe('skipped');
    expect(result.partial).toBe(true);
    expect(result.reportDir).toBeNull();
    expect(result.files).toBe(0);
    expect(result.warnings.join(' ')).toContain('分片合并跳过');
    await expect(fs.stat(path.join(root, MERGED_REPORT_DIR_NAME))).rejects.toThrow();
  });

  it('合并进程非 0 退出 → failed + partial，且不动各分片自己的 json', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const reportPath = path.join(root, 'report.json');
    await fs.writeFile(reportPath, '{"stats":{}}', 'utf8');
    const failing: MergeReportsRunner = async () =>
      fakeResult({ exitCode: 1, stderr: 'Error: boom happened' });
    const result = await mergeBlobReports(input(root, [a]), failing);
    expect(result.status).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.reportDir).toBeNull();
    expect(result.exitCode).toBe(1);
    expect(result.partialReason).toContain('boom happened');
    // 分片自己的 json 原样保留（合并失败绝不掩盖结果来源）
    await expect(fs.readFile(reportPath, 'utf8')).resolves.toBe('{"stats":{}}');
  });

  it('退出码 0 但没产出 index.html → 仍判 failed（不假装合并成功）', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const result = await mergeBlobReports(input(root, [a]), async () => fakeResult());
    expect(result.status).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.partialReason).toContain('index.html');
  });

  it('启动失败 / 超时 / 取消 → failed + partial（三种进程异常都不改判 run 状态）', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const spawnError = await mergeBlobReports(
      input(root, [a]),
      async () => fakeResult({ exitCode: null, spawnError: 'ENOENT' }),
    );
    expect(spawnError.status).toBe('failed');
    expect(spawnError.partial).toBe(true);
    expect(spawnError.partialReason).toContain('ENOENT');

    const timedOut = await mergeBlobReports(
      input(root, [a]),
      async () => fakeResult({ exitCode: null, timedOut: true }),
    );
    expect(timedOut.status).toBe('failed');
    expect(timedOut.partialReason).toContain('超时');

    const aborted = await mergeBlobReports(
      input(root, [a]),
      async () => fakeResult({ exitCode: null, aborted: true }),
    );
    expect(aborted.status).toBe('failed');
    expect(aborted.partialReason).toContain('取消');
  });

  it('执行器抛错也不外泄异常（run 不能被合并拖红）', async () => {
    const root = workspace();
    const a = await makeBlobDir(root, 'blob-report', 1);
    const result = await mergeBlobReports(input(root, [a]), async () => {
      throw new Error('spawn EACCES');
    });
    expect(result.status).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.partialReason).toContain('EACCES');
  });
});

describe('P1 §4.6（R3）失败/跳过分支不留下会被误登记为 merged-html-report 的 index.html', () => {
  it('合并失败但 CLI 已写出半份 index.html → 结果目录被清掉，工作区无残留', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const writeThenFail: MergeReportsRunner = async (_executable, argv) => {
      const configPath = argv[argv.indexOf('--config') + 1] as string;
      const outputFolder = await readOutputFolder(configPath);
      await fs.mkdir(outputFolder, { recursive: true });
      // 官方 html reporter 在报中途失败时确实会先写一份不完整报告 —— 这正是误登记来源
      await fs.writeFile(path.join(outputFolder, 'index.html'), '<html>half</html>', 'utf8');
      return fakeResult({ exitCode: 1, stderr: 'Error: reporter crashed' });
    };
    const result = await mergeBlobReports(input(root, [blob]), writeThenFail);
    expect(result.status).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.reportDir).toBeNull();
    // 关键断言：merged-report/ 与其中的 index.html 都不残留（否则会被产物索引登记成
    // kind=merged-html-report，而结果里并没有 mergedHtmlReport 字段 —— 假产物）
    await expect(fs.stat(path.join(root, MERGED_REPORT_DIR_NAME))).rejects.toThrow();
    await expect(fs.stat(path.join(root, MERGED_REPORT_DIR_NAME, 'index.html'))).rejects.toThrow();
  });

  it('没有 blob 可合并（skipped）→ 上一轮残留的 merged-report/index.html 也清掉', async () => {
    const root = workspace();
    // 模拟历史残留：工作区里已有上一轮的 merged-report/index.html
    await fs.mkdir(path.join(root, MERGED_REPORT_DIR_NAME), { recursive: true });
    await fs.writeFile(path.join(root, MERGED_REPORT_DIR_NAME, 'index.html'), '<html>stale</html>', 'utf8');
    const result = await mergeBlobReports(input(root, [path.join(root, 'no-blob')]), async () => fakeResult());
    expect(result.status).toBe('skipped');
    expect(result.partial).toBe(true);
    await expect(fs.stat(path.join(root, MERGED_REPORT_DIR_NAME, 'index.html'))).rejects.toThrow();
  });

  it('成功路径登记行为不变：合成后 merged-report/index.html 保留，reportDir 回传', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const result = await mergeBlobReports(input(root, [blob]), writingRunner);
    expect(result.status).toBe('merged');
    expect(result.reportDir).toBe(path.join(root, MERGED_REPORT_DIR_NAME));
    await expect(fs.stat(path.join(root, MERGED_REPORT_DIR_NAME, 'index.html'))).resolves.toBeTruthy();
  });
});
