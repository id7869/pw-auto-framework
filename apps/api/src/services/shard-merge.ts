/**
 * 分片批合并（plan §4.6；t20 把分片改成 api 层切分后，合并也由 api 收口）。
 *
 * 为什么合并要放在 api：官方 shard 只在「一次调用跑整批」时才有意义；api 层切分后每个分片是
 * 一条独立 run、逐调用不带 shard，引擎自己不会做 merge-reports —— 只能由 api 在「一批全部终态」
 * 时收集各分片的 blob 目录，调用 automation 的合并能力产出统一 HTML。
 *
 * 纪律：
 * - **只标注、不改判**：合并失败/缺分片 → mergedPartial=true + 可读 warning，各分片 run 的状态原样保留
 *   （分片自己的 json 才是结果来源）；
 * - 合并产物必须落在**本次 run 的工作区**内（merged-report/），这样既有产物端点可直接下载/预览；
 * - 合并执行器可注入：单测用 fake，生产走 automation（优先 t21 的 mergeShardBlobDirs，退回 mergeBlobReports）。
 */

import { readdirSync, readFileSync, statSync, type Dirent } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { ARTIFACT_CONTENT_TYPES, type ArtifactKind } from '@pw-auto/contracts';
import { newId } from '../ids.ts';
import type { ArtifactInsert } from '../repositories/runs.ts';
import { isoNow, sha256Hex } from '../utils.ts';

/** 合并产物在工作区里的目录名（与 automation 的 MERGED_REPORT_DIR_NAME 保持一致） */
export const MERGED_REPORT_DIRNAME = 'merged-report';

/** 单次合并最多索引多少个报告文件（HTML 报告会有 assets，给一个上限，超出如实告警） */
export const MERGED_REPORT_MAX_FILES = 500;

export interface ShardMergeInput {
  /** 合并产出目录的宿主：输出固定写 <workspaceDir>/merged-report */
  workspaceDir: string;
  /** 各分片的 blob 目录（绝对路径，按分片 current 升序；缺目录由合并实现自己判 partial） */
  blobDirs: string[];
  /** 官方 CLI 入口（automation 的合并实现用它 spawn；null = 未解析到，直接跳过） */
  cliPath: string | null;
  timeoutMs: number;
  /** 进进程标签，便于诊断「这次合并是谁触发的」 */
  label: string;
}

export interface ShardMergeOutcome {
  status: 'merged' | 'skipped' | 'failed';
  /** 是否只合并了部分分片（缺 blob / 汇总失败 / 合并失败） */
  partial: boolean;
  partialReason: string | null;
  /** 合并输出目录（绝对路径；未产出为 null） */
  reportDir: string | null;
  files: number;
  warnings: string[];
}

/** 可注入的合并执行器（单测替换；签名与默认实现一致） */
export type ShardMergeExecutor = (input: ShardMergeInput) => Promise<ShardMergeOutcome>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** 把 automation 的合并结果收窄成 api 的 ShardMergeOutcome（不信任外部形状，缺字段按失败处理） */
function normalizeOutcome(raw: unknown): ShardMergeOutcome {
  const record = asRecord(raw);
  if (record === null) {
    return { status: 'failed', partial: true, partialReason: '合并实现返回了非对象结果', reportDir: null, files: 0, warnings: [] };
  }
  const status = record['status'];
  const warnings = Array.isArray(record['warnings'])
    ? (record['warnings'] as unknown[]).filter((item): item is string => typeof item === 'string')
    : [];
  return {
    status: status === 'merged' || status === 'skipped' || status === 'failed' ? status : 'failed',
    partial: record['partial'] === true,
    partialReason: typeof record['partialReason'] === 'string' ? record['partialReason'] : null,
    reportDir: typeof record['reportDir'] === 'string' ? record['reportDir'] : null,
    files: typeof record['files'] === 'number' ? record['files'] : 0,
    warnings,
  };
}

/**
 * 默认执行器：走 automation。
 * - 优先 t21 的 mergeShardBlobDirs（一旦导出就自动生效，api 侧零改动）；
 * - 未导出时退回既有的 mergeBlobReports（同样能产出 <workspaceDir>/merged-report）；
 * - 两者都没有 / 没有 CLI 入口 → skipped + partial（**不伪造合并成功**）。
 */
export const defaultShardMergeExecutor: ShardMergeExecutor = async (input) => {
  if (input.cliPath === null || input.cliPath === '') {
    return {
      status: 'skipped',
      partial: true,
      partialReason: '未解析到官方 CLI 入口，无法调用 merge-reports',
      reportDir: null,
      files: 0,
      warnings: ['分片合并跳过：未解析到官方 CLI 入口'],
    };
  }
  const mod = (await import('@pw-auto/automation')) as unknown as Record<string, unknown>;
  const shardFn = mod['mergeShardBlobDirs'];
  if (typeof shardFn === 'function') {
    // t21 的签名是位置参数：mergeShardBlobDirs(dirs, outDir?, deps?) —— 必须按位置调，
    // 传成对象会被它当成「dirs 非数组」而直接判 partial（这类形状错最容易在生产才暴露）。
    const call = shardFn as (
      dirs: readonly string[],
      outDir?: string,
      deps?: { cliPath?: string; timeoutMs?: number; label?: string },
    ) => Promise<unknown>;
    const raw = await call(input.blobDirs, join(input.workspaceDir, MERGED_REPORT_DIRNAME), {
      cliPath: input.cliPath,
      timeoutMs: input.timeoutMs,
      label: input.label,
    });
    return normalizeOutcome(raw);
  }
  const baseFn = mod['mergeBlobReports'];
  if (typeof baseFn === 'function') {
    const raw = await (baseFn as (arg: unknown) => Promise<unknown>)({
      workspaceDir: input.workspaceDir,
      blobDirs: input.blobDirs,
      cliPath: input.cliPath,
      timeoutMs: input.timeoutMs,
      label: input.label,
    });
    return normalizeOutcome(raw);
  }
  return {
    status: 'skipped',
    partial: true,
    partialReason: '执行引擎未提供分片合并能力（automation 未导出 mergeShardBlobDirs / mergeBlobReports）',
    reportDir: null,
    files: 0,
    warnings: ['分片合并跳过：执行引擎未提供合并能力'],
  };
};

const EXTENSION_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ico': 'image/x-icon',
  '.map': 'application/json',
};

function contentTypeOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot >= 0) {
    const found = EXTENSION_CONTENT_TYPES[fileName.slice(dot).toLowerCase()];
    if (found !== undefined) return found;
  }
  return ARTIFACT_CONTENT_TYPES['merged-html-report'] || 'application/octet-stream';
}

function listFilesRecursive(rootDir: string): string[] {
  const files: string[] = [];
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      // 符号链接一律跳过：报告目录是产物，不该把工作区外的东西带进索引
      if (entry.isSymbolicLink()) continue;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(absolute);
        continue;
      }
      if (entry.isFile()) files.push(absolute);
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

/**
 * 把合并出来的报告目录索引成 run 产物（kind=merged-html-report）。
 * - relPath 相对**run 工作区**（既有产物端点按这个口径定位与鉴权）；
 * - sha256/size 取磁盘真实值（不按路径猜），保证下载与登记对得上；
 * - 超过上限截断并告警（不静默丢文件）。
 */
export function collectMergedReportArtifacts(
  runWorkspace: string,
  reportDir: string,
  maxFiles: number = MERGED_REPORT_MAX_FILES,
): { artifacts: ArtifactInsert[]; warnings: string[] } {
  const warnings: string[] = [];
  const all = listFilesRecursive(reportDir);
  if (all.length === 0) {
    return { artifacts: [], warnings: ['分片合并报告目录为空（未登记任何产物）'] };
  }
  const selected = all.slice(0, maxFiles);
  if (all.length > selected.length) {
    warnings.push(
      '分片合并报告文件数 ' + String(all.length) + ' 超过索引上限 ' + String(maxFiles) + '，只登记前 ' + String(maxFiles) + ' 个',
    );
  }
  const artifacts: ArtifactInsert[] = [];
  const kind: ArtifactKind = 'merged-html-report';
  let rejected = 0;
  for (const absolute of selected) {
    let sizeBytes = 0;
    let sha256 = '';
    try {
      sizeBytes = statSync(absolute).size;
      sha256 = sha256Hex(readFileSync(absolute));
    } catch {
      warnings.push('分片合并报告文件读取失败，已跳过：' + basename(absolute));
      continue;
    }
    const relPath = relative(runWorkspace, absolute).split('\\').join('/');
    // 产物必须落在 run 工作区内：越界的 relPath 会被下载端点拒绝（登记了却下不到 = 承诺与事实不符），
    // 所以这里直接不收，并在调用方文案里说明「未登记」的原因。
    if (relPath === '' || relPath.startsWith('..') || isAbsolute(relPath)) {
      rejected += 1;
      continue;
    }
    artifacts.push({
      id: newId('artifact'),
      itemKey: null,
      kind,
      relPath,
      fileName: basename(absolute),
      sizeBytes,
      sha256,
      contentType: contentTypeOf(basename(absolute)),
      createdAt: isoNow(),
    });
  }
  if (rejected > 0) {
    warnings.push(
      String(rejected) + ' 个报告文件落在运行工作区之外，未登记（因此不可下载）：' + reportDir,
    );
  }
  return { artifacts, warnings };
}
