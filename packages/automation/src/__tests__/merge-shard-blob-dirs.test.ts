import { mkdtempSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { mergeShardBlobDirs, type MergeReportsRunner, type ProcessRunResult } from '../index.ts';

const workspaces: string[] = [];

function workspace(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pw-auto-msbd-'));
  workspaces.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of workspaces.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

async function makeBlobDir(root: string, rel: string, shard: number): Promise<string> {
  const dir = path.join(root, rel);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'report-' + String(shard) + '.zip'), 'blob-bytes-' + String(shard), 'utf8');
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

/** 从临时 merge config 里取出 html reporter 的 outputFolder（官方真正落盘的位置）。 */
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

/** 临时目录里由本模块创建的 staging / 默认输出目录（用于断言「用完即删」）。 */
async function listTempArtifacts(): Promise<string[]> {
  const entries = await fs.readdir(os.tmpdir(), { withFileTypes: true });
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        (entry.name.startsWith('pw-auto-merge-blobs-') ||
          entry.name.startsWith('pw-auto-merge-') ||
          entry.name.startsWith('pw-auto-merged-report-')),
    )
    .map((entry) => entry.name)
    .sort();
}

describe('P1 §4.6 显式入口 mergeShardBlobDirs：坏输入只标 partial，绝不抛', () => {
  it('空数组 / 非数组 / 全空串 → partial=true + warning，不抛', async () => {
    const inputs: unknown[] = [[], null, undefined, ['', '   ']];
    for (const input of inputs) {
      const result = await mergeShardBlobDirs(input as string[]);
      expect(result.partial, JSON.stringify(input)).toBe(true);
      expect(result.warnings.length, JSON.stringify(input)).toBeGreaterThan(0);
      expect(result.files).toBe(0);
      expect(result.reportDir).toBeNull();
      expect(result.status).toBe('failed');
    }
  });

  it('目录不存在（没有任何 blob）→ partial=true、reportDir=null，不抛', async () => {
    const root = workspace();
    const result = await mergeShardBlobDirs([path.join(root, 'nope')], path.join(root, 'out'));
    expect(result.status).toBe('skipped');
    expect(result.partial).toBe(true);
    expect(result.reportDir).toBeNull();
    expect(result.warnings.join(' ')).toContain('分片合并跳过');
  });

  it('CLI 不存在（真实 spawn 失败）→ partial=true，不抛', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const result = await mergeShardBlobDirs([blob], path.join(root, 'out'), {
      cliPath: path.join(root, 'no-such-cli.js'),
    });
    expect(result.status).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.reportDir).toBeNull();
    expect(result.warnings.join(' ')).toContain('merge-reports');
  });

  it('执行器抛异常 / 超时 → partial=true，不抛', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const thrown = await mergeShardBlobDirs([blob], path.join(root, 'out1'), {
      cliPath: '/repo/cli.js',
      run: async () => {
        throw new Error('spawn EACCES');
      },
    });
    expect(thrown.status).toBe('failed');
    expect(thrown.partial).toBe(true);
    expect(thrown.warnings.join(' ')).toContain('EACCES');

    const timedOut = await mergeShardBlobDirs([blob], path.join(root, 'out2'), {
      cliPath: '/repo/cli.js',
      run: async () => fakeResult({ exitCode: null, timedOut: true }),
    });
    expect(timedOut.status).toBe('failed');
    expect(timedOut.partial).toBe(true);
    expect(timedOut.warnings.join(' ')).toContain('超时');
  });
});

describe('P1 §4.6 显式入口 mergeShardBlobDirs：两个分片目录 → 单一 outDir', () => {
  it('合并产出 index.html，源 zip 逐字节不变，临时目录不残留', async () => {
    const root = workspace();
    const blobA = await makeBlobDir(root, 'shard-1', 1);
    const blobB = await makeBlobDir(root, 'shard-2', 2);
    const outDir = path.join(root, 'api-merged');
    const beforeTemp = await listTempArtifacts();

    const result = await mergeShardBlobDirs([blobA, blobB], outDir, { cliPath: '/repo/cli.js', run: writingRunner });

    expect(result.status).toBe('merged');
    expect(result.partial).toBe(false);
    expect(result.files).toBe(1);
    expect(result.blobCount).toBe(2);
    expect(result.reportDir).toBe(path.resolve(outDir));
    expect(result.sourceDirs).toEqual([blobA, blobB]);
    const html = await fs.readFile(path.join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('merged');
    // 源分片 blob 只读：内容逐字节不变
    await expect(fs.readFile(path.join(blobA, 'report-1.zip'), 'utf8')).resolves.toBe('blob-bytes-1');
    await expect(fs.readFile(path.join(blobB, 'report-2.zip'), 'utf8')).resolves.toBe('blob-bytes-2');
    // staging（pw-auto-merge-blobs-*）与 merge config 目录都用完即删
    expect(await listTempArtifacts()).toEqual(beforeTemp);
  });

  it('outDir 缺省 → 用系统临时目录并把路径回传（调用方负责后续清理）', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const result = await mergeShardBlobDirs([blob], undefined, { cliPath: '/repo/cli.js', run: writingRunner });
    expect(result.status).toBe('merged');
    expect(result.reportDir).not.toBeNull();
    expect(path.basename(result.reportDir as string).startsWith('pw-auto-merged-report-')).toBe(true);
    await fs.rm(result.reportDir as string, { recursive: true, force: true });
  });

  it('部分目录缺 blob → 仍合成，但 partial=true 且原因点名缺失目录', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const missing = path.join(root, 'crashed-shard', 'blob-report');
    const result = await mergeShardBlobDirs([blob, missing], path.join(root, 'out'), {
      cliPath: '/repo/cli.js',
      run: writingRunner,
    });
    expect(result.status).toBe('merged');
    expect(result.partial).toBe(true);
    expect(result.warnings.join(' ')).toContain('分片合并不完整');
  });
});

describe('P1 §4.6（R2）outDir 归属护栏：不删用户目录', () => {
  it('非空且非本框架命名的 outDir → 拒绝合并（partial），用户文件原样保留', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const userDir = path.join(root, '用户目录');
    await fs.mkdir(userDir, { recursive: true });
    await fs.writeFile(path.join(userDir, 'keep.txt'), 'user-data', 'utf8');
    const result = await mergeShardBlobDirs([blob], userDir, { cliPath: '/repo/cli.js', run: writingRunner });
    expect(result.status).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.warnings.join(' ')).toContain('拒绝递归删除');
    // 用户目录与其中的文件一个都不能被删/覆盖
    await expect(fs.readFile(path.join(userDir, 'keep.txt'), 'utf8')).resolves.toBe('user-data');
    await expect(fs.stat(path.join(userDir, 'index.html'))).rejects.toThrow();
  });

  it('按框架约定命名为 merged-report 的非空目录 → 正常重建（旧残留被清掉）', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const outDir = path.join(root, 'merged-report');
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, 'stale.txt'), 'old', 'utf8');
    const result = await mergeShardBlobDirs([blob], outDir, { cliPath: '/repo/cli.js', run: writingRunner });
    expect(result.status).toBe('merged');
    expect(result.reportDir).toBe(outDir);
    await expect(fs.stat(path.join(outDir, 'index.html'))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(outDir, 'stale.txt'))).rejects.toThrow();
  });

  it('空目录 outDir → 允许写入（无内容可毁）', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const outDir = path.join(root, 'empty-out');
    await fs.mkdir(outDir, { recursive: true });
    const result = await mergeShardBlobDirs([blob], outDir, { cliPath: '/repo/cli.js', run: writingRunner });
    expect(result.status).toBe('merged');
    expect(result.reportDir).toBe(outDir);
  });

  it('失败时我们自己的输出目录被清掉（R3：不给误登记留机会）', async () => {
    const root = workspace();
    const blob = await makeBlobDir(root, 'blob-report', 1);
    const outDir = path.join(root, 'merged-report');
    const writeThenFail: MergeReportsRunner = async (_executable, argv) => {
      const outputFolder = await readOutputFolder(argv[argv.indexOf('--config') + 1] as string);
      await fs.mkdir(outputFolder, { recursive: true });
      await fs.writeFile(path.join(outputFolder, 'index.html'), '<html>half</html>', 'utf8');
      return fakeResult({ exitCode: 1, stderr: 'boom' });
    };
    const result = await mergeShardBlobDirs([blob], outDir, { cliPath: '/repo/cli.js', run: writeThenFail });
    expect(result.status).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.reportDir).toBeNull();
    await expect(fs.stat(path.join(outDir, 'index.html'))).rejects.toThrow();
  });
});
