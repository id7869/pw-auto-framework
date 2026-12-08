/**
 * 官方产物索引：trace / 截图 / 视频 / JSON 报告 / stdout / stderr / 规格文件。
 *
 * 只读 workspaceDir；不解析 stdout 冒充结果。产物 sha256 用于回归对比的“产物变化”证据。
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { ARTIFACT_CONTENT_TYPES } from '@pw-auto/contracts';
import { EVIDENCE_BUNDLE_FILE_NAME } from '../compiler/evidenceFixture.ts';
import type { EngineArtifactKind, EngineRunArtifact } from '../types.ts';

export interface ArtifactIndexInput {
  workspaceDir: string;
  reportPath: string;
  stdoutLogPath: string;
  stderrLogPath: string;
  specsDir: string;
  htmlReportDir?: string;
  /** v3：分片 blob 报告合并出的 HTML 报告目录（merge-reports 产物；缺省按 ../merged-report/ 约定识别）。 */
  mergedReportDir?: string;
  /** 官方附件绝对路径 → itemKey（来自 JSON 报告 results[].attachments[].path）。 */
  attachmentItemKeys: Map<string, string>;
}

export interface ArtifactIndexResult {
  artifacts: EngineRunArtifact[];
  warnings: string[];
}

/** Windows 路径大小写不敏感，统一 key。 */
export function pathKey(absolutePath: string): string {
  const normalized = path.resolve(absolutePath);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function toPosixRelative(rootDir: string, absolutePath: string): string {
  const relative = path.relative(rootDir, absolutePath);
  return relative.split(path.sep).join('/');
}

/**
 * content-type 单一来源（t8-F2）：引擎产物里凡是 contracts 定义了 kind 的，一律取
 * ARTIFACT_CONTENT_TYPES，不在本文件另立一份口径。
 * 例外只有两类（contracts 每个 kind 只登记一种值，而我们要按扩展名精确）：
 * - screenshot：image/png|jpeg|webp 按扩展名；
 * - video：webm/mp4 按扩展名。
 */
/** 合并报告内部资产的 content-type（只影响展示，不参与任何结论）。 */
const MERGED_ASSET_CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function classify(absolutePath: string, input: ArtifactIndexInput): { kind: EngineArtifactKind; contentType: string } {
  const rel = toPosixRelative(input.workspaceDir, absolutePath);
  const lower = rel.toLowerCase();
  const baseName = path.basename(lower);
  if (pathKey(absolutePath) === pathKey(input.reportPath)) {
    return { kind: 'json-report', contentType: ARTIFACT_CONTENT_TYPES['json-report'] };
  }
  if (pathKey(absolutePath) === pathKey(input.stdoutLogPath)) {
    return { kind: 'stdout', contentType: ARTIFACT_CONTENT_TYPES['stdout'] };
  }
  if (pathKey(absolutePath) === pathKey(input.stderrLogPath)) {
    return { kind: 'stderr', contentType: ARTIFACT_CONTENT_TYPES['stderr'] };
  }
  if (lower.startsWith(toPosixRelative(input.workspaceDir, input.specsDir).toLowerCase()) && lower.endsWith('.spec.ts')) {
    return { kind: 'spec', contentType: ARTIFACT_CONTENT_TYPES['spec'] };
  }
  const ext = path.extname(baseName);
  if (baseName === 'trace.zip' || (ext === '.zip' && lower.includes('trace'))) {
    return { kind: 'trace', contentType: ARTIFACT_CONTENT_TYPES['trace'] };
  }
  // ---------------------------------------------------------------- v3 增量（与 contracts ARTIFACT_KINDS 对齐）
  // 失败证据包：<workspace>/evidence/<itemKey>/evidence.zip
  if (ext === '.zip' && baseName === EVIDENCE_BUNDLE_FILE_NAME) {
    return { kind: 'evidence-bundle', contentType: ARTIFACT_CONTENT_TYPES['evidence-bundle'] };
  }
  // 失败用例的 aria 结构快照：.../evidence/aria.yml，或官方复制后的 evidence-aria-<hash>.yml
  if (
    lower.includes('/evidence/') &&
    (ext === '.yml' || ext === '.yaml') &&
    (baseName.startsWith('aria') || baseName.includes('aria-'))
  ) {
    return { kind: 'aria-failure', contentType: ARTIFACT_CONTENT_TYPES['aria-failure'] };
  }
  // 分片 blob 报告合并出的 HTML 报告（官方 merge-reports 产物，plan §4.6）
  const mergedReportDir = input.mergedReportDir;
  const mergedKey = mergedReportDir === undefined ? null : pathKey(mergedReportDir);
  const absoluteKey = pathKey(absolutePath);
  const insideMergedReport =
    mergedKey === null
      ? lower.startsWith('merged-report/') || lower.includes('/merged-report/')
      : absoluteKey === mergedKey || absoluteKey.startsWith(mergedKey + path.sep);
  if (insideMergedReport) {
    if (ext === '.html' || baseName === 'index.html') {
      return { kind: 'merged-html-report', contentType: ARTIFACT_CONTENT_TYPES['merged-html-report'] };
    }
    // 报告内部资产（data/*.zip、*.js、*.css，以及同名 .png 图标）一律算 other：
    // 报告资产不是用例产物 —— 混进 screenshot 等于伪造「本次运行产出了截图」。
    return { kind: 'other', contentType: MERGED_ASSET_CONTENT_TYPES[ext] ?? 'application/octet-stream' };
  }
  // blob reporter 产物（blob-report/report.zip）：明确 content-type，不当作未知二进制
  if (ext === '.zip' && lower.includes('blob-report')) {
    return { kind: 'other', contentType: 'application/zip' };
  }
  if (IMAGE_CONTENT_TYPES[ext] !== undefined) {
    return { kind: 'screenshot', contentType: IMAGE_CONTENT_TYPES[ext] as string };
  }
  if (ext === '.webm') return { kind: 'video', contentType: 'video/webm' };
  if (ext === '.mp4') return { kind: 'video', contentType: 'video/mp4' };
  if (ext === '.pdf') return { kind: 'other', contentType: 'application/pdf' };
  if (lower.startsWith('.playwright-cli/')) {
    if (baseName.startsWith('page-') && (ext === '.yml' || ext === '.yaml')) {
      return { kind: 'snapshot', contentType: ARTIFACT_CONTENT_TYPES['snapshot'] };
    }
    if (baseName.startsWith('console-')) return { kind: 'console', contentType: ARTIFACT_CONTENT_TYPES['console'] };
  }
  if (baseName === 'error-context.md') return { kind: 'other', contentType: 'text/markdown' };
  if (baseName === '.last-run.json') return { kind: 'other', contentType: 'application/json' };
  if (ext === '.html') return { kind: 'other', contentType: 'text/html' };
  if (ext === '.json') return { kind: 'other', contentType: 'application/json' };
  if (ext === '.log') return { kind: 'console', contentType: ARTIFACT_CONTENT_TYPES['console'] };
  if (ext === '.yml' || ext === '.yaml') return { kind: 'snapshot', contentType: ARTIFACT_CONTENT_TYPES['snapshot'] };
  return { kind: 'other', contentType: 'application/octet-stream' };
}

async function hashFile(absolutePath: string, sizeBytes: number): Promise<string> {
  if (sizeBytes <= 8 * 1024 * 1024) {
    return createHash('sha256').update(await fs.readFile(absolutePath)).digest('hex');
  }
  return new Promise<string>((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(absolutePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

interface WalkEntry {
  absolutePath: string;
  itemKey: string | null;
}

function buildDirectoryItemKeys(attachmentItemKeys: Map<string, string>): Map<string, string> {
  const byDirectory = new Map<string, string>();
  for (const [absolutePath, itemKey] of attachmentItemKeys.entries()) {
    const dir = pathKey(path.dirname(absolutePath));
    if (!byDirectory.has(dir)) byDirectory.set(dir, itemKey);
  }
  return byDirectory;
}

function resolveItemKey(absolutePath: string, byDirectory: Map<string, string>, attachmentItemKeys: Map<string, string>): string | null {
  const direct = attachmentItemKeys.get(pathKey(absolutePath));
  if (direct !== undefined) return direct;
  const directExact = attachmentItemKeys.get(absolutePath);
  if (directExact !== undefined) return directExact;
  let current = path.dirname(absolutePath);
  for (let depth = 0; depth < 8; depth += 1) {
    const found = byDirectory.get(pathKey(current));
    if (found !== undefined) return found;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

async function walkFiles(rootDir: string, warnings: string[]): Promise<string[]> {
  const files: string[] = [];
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch (error) {
      warnings.push(`无法读取目录：${current}（${(error as Error).message}）`);
      continue;
    }
    for (const entry of entries) {
      const absolutePath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.cache') continue;
        stack.push(absolutePath);
        continue;
      }
      if (entry.isFile()) files.push(absolutePath);
    }
  }
  return files;
}

/**
 * v3：是否为「证据类」产物（evidence.zip / aria-failure / test-results 下的 evidence-* 附件）。
 * 判定只按 kind 与路径约定，不读文件内容。
 */
export function isEvidenceArtifact(kind: EngineArtifactKind, relPath: string): boolean {
  if (kind === 'evidence-bundle' || kind === 'aria-failure') return true;
  const lower = relPath.toLowerCase();
  return (
    lower.startsWith('evidence/') ||
    lower.includes('/evidence/') ||
    lower.includes('evidence-console') ||
    lower.includes('evidence-aria') ||
    lower.includes('evidence-network') ||
    lower.includes('evidence-manifest')
  );
}

/**
 * 索引本次 run 的全部产物。
 * @throws Error 仅当无法读取文件系统；目录读失败记录 warning 并继续。
 */
export async function indexRunArtifacts(input: ArtifactIndexInput): Promise<ArtifactIndexResult> {
  const warnings: string[] = [];
  const files = await walkFiles(input.workspaceDir, warnings);
  const byDirectory = buildDirectoryItemKeys(input.attachmentItemKeys);
  const seen = new Set<string>();
  const artifacts: EngineRunArtifact[] = [];

  for (const absolutePath of files) {
    const key = pathKey(absolutePath);
    if (seen.has(key)) continue;
    seen.add(key);
    let stat;
    try {
      stat = await fs.stat(absolutePath);
    } catch (error) {
      warnings.push(`无法读取产物：${toPosixRelative(input.workspaceDir, absolutePath)}（${(error as Error).message}）`);
      continue;
    }
    if (!stat.isFile()) continue;
    const classified = classify(absolutePath, input);
    const relPath = toPosixRelative(input.workspaceDir, absolutePath);
    // v3：0 字节「证据」文件不登记为产物（A5-1 要求所有产物 sizeBytes > 0）。
    // 规格侧已写占位内容，这里是索引层兜底：历史 work-space 里遗留的空 console/aria 不得进产物清单。
    if (stat.size === 0 && isEvidenceArtifact(classified.kind, relPath)) {
      warnings.push(`证据文件为空（0 字节），未登记为产物：${relPath}`);
      continue;
    }
    let sha256: string;
    try {
      sha256 = await hashFile(absolutePath, stat.size);
    } catch (error) {
      warnings.push(`无法计算哈希：${toPosixRelative(input.workspaceDir, absolutePath)}（${(error as Error).message}）`);
      continue;
    }
    artifacts.push({
      itemKey: resolveItemKey(absolutePath, byDirectory, input.attachmentItemKeys),
      kind: classified.kind,
      relPath: toPosixRelative(input.workspaceDir, absolutePath),
      fileName: path.basename(absolutePath),
      sizeBytes: stat.size,
      sha256,
      contentType: classified.contentType,
      createdAt: stat.mtime.toISOString(),
    });
  }

  artifacts.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { artifacts, warnings };
}