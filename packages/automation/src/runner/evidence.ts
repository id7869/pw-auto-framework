/**
 * v3：失败证据包（Evidence Bundle）打包器。
 *
 * 数据流（docs/OPTIMIZATION_PLAN.md §4.3）：
 * 1) 生成的规格里注入的 auto fixture 在**失败/超时**时把 aria.yml / console.txt / network.json / manifest.json
 *    写进 testInfo.outputDir，并通过 testInfo.attach 挂成官方附件；
 * 2) 官方 JSON 报告（唯一入库契约）的 results[].attachments 记录这些附件的绝对路径；
 * 3) 本模块按 itemKey 归组，用「仅存储（无压缩）」的 ZIP 写入 <workspace>/evidence/<itemKey>/evidence.zip；
 * 4) runner/artifacts.ts 把它识别成 evidence-bundle 产物（contracts ARTIFACT_KINDS v3）。
 *
 * 纪律：
 * - 成功用例没有证据附件 → 不产出任何 zip（绝不写空包冒充证据）；
 * - zip 字节确定（条目按名字排序、固定 DOS 时间戳 1980-01-01），同输入同产物 → 可做回归对比；
 * - 不解析 stdout、不读 JSON 报告以外的结果来源。
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  EVIDENCE_ATTACHMENT_NAMES,
  EVIDENCE_ATTACHMENT_PREFIX,
  EVIDENCE_BUNDLE_DIR_NAME,
  EVIDENCE_BUNDLE_FILE_NAME,
  EVIDENCE_FILE_NAMES,
} from '../compiler/evidenceFixture.ts';
import type { EngineRunItem } from '../types.ts';
import { pathKey, toPosixRelative } from './artifacts.ts';

export interface EvidenceFile {
  /** 证据附件名（官方 JSON 报告 attachments[].name，如 evidence-aria） */
  name: string;
  /** 附件绝对路径（来自 JSON 报告的 attachments[].path） */
  absolutePath: string;
  contentType: string;
}

export interface EvidenceBundle {
  itemKey: string;
  /** 相对 workspaceDir 的 POSIX 路径（产物索引口径） */
  relPath: string;
  absolutePath: string;
  /** zip 内条目名（排序后） */
  entryNames: string[];
  sizeBytes: number;
  sha256: string;
}

/**
 * 附件名 → 包内规范文件名。
 * 官方会把带 path 的附件复制成 `<附件名>-<hash><扩展名>` 落在 testInfo.outputDir，
 * 因此包内文件名必须由「附件名」映射，不能直接用磁盘 basename（否则每次跑 hash 都不同）。
 */
const EVIDENCE_ENTRY_NAMES: Record<string, string> = {
  [EVIDENCE_ATTACHMENT_NAMES.aria]: EVIDENCE_FILE_NAMES.aria,
  [EVIDENCE_ATTACHMENT_NAMES.console]: EVIDENCE_FILE_NAMES.console,
  [EVIDENCE_ATTACHMENT_NAMES.network]: EVIDENCE_FILE_NAMES.network,
  [EVIDENCE_ATTACHMENT_NAMES.manifest]: EVIDENCE_FILE_NAMES.manifest,
};

export interface PackageEvidenceOptions {
  workspaceDir: string;
  items: readonly EngineRunItem[];
  /** 单文件上限（缺省 4 MiB）；超出记 warning 并跳过该文件 */
  maxFileBytes?: number;
}

export interface PackageEvidenceResult {
  bundles: EvidenceBundle[];
  warnings: string[];
}

/** itemKey → 目录安全片段（case_1#row:0 → case_1_row_0） */
export function sanitizeEvidenceItemKey(itemKey: string): string {
  const cleaned = itemKey.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '_').slice(0, 120);
  return cleaned === '' ? 'item' : cleaned;
}

/** 从逐项结果里收集证据附件（按 itemKey 归组；同名条目只保留首次出现，保证确定性）。 */
export function collectEvidenceFiles(
  items: readonly EngineRunItem[],
  workspaceDir: string,
): Map<string, EvidenceFile[]> {
  const grouped = new Map<string, EvidenceFile[]>();
  for (const item of items) {
    const seenNames = new Set<string>();
    const files: EvidenceFile[] = [];
    for (const attempt of item.attempts) {
      for (const attachment of attempt.attachments) {
        if (!attachment.name.startsWith(EVIDENCE_ATTACHMENT_PREFIX)) continue;
        if (typeof attachment.relPath !== 'string' || attachment.relPath === '') continue;
        if (seenNames.has(attachment.name)) continue;
        seenNames.add(attachment.name);
        files.push({
          name: attachment.name,
          absolutePath: path.resolve(workspaceDir, attachment.relPath),
          contentType: attachment.contentType,
        });
      }
    }
    if (files.length > 0) grouped.set(item.itemKey, files);
  }
  return grouped;
}

// ---------------------------------------------------------------------------
// 仅存储 ZIP 写入（官方 merge-reports 不参与；这里只需要一个确定性的证据容器）
// ---------------------------------------------------------------------------

const CRC32_TABLE: number[] = (() => {
  const table: number[] = new Array<number>(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? (0xedb88320 ^ (value >>> 1)) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (CRC32_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** 固定 DOS 时间/日期（1980-01-01 00:00:00）：保证 zip 字节可复现 */
const DOS_TIME = 0x0000;
const DOS_DATE = 0x0021;
const UTF8_FLAG = 0x0800;

export interface ZipEntryInput {
  name: string;
  data: Buffer;
}

/** 生成「仅存储」ZIP（UTF-8 文件名、无压缩、固定时间戳） */
export function createStoredZip(entries: readonly ZipEntryInput[]): Buffer {
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const entry of sorted) {
    const nameBuffer = Buffer.from(entry.name, 'utf8');
    const checksum = crc32(entry.data);
    const size = entry.data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuffer, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);

    offset += local.length + nameBuffer.length + size;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

/**
 * 按 itemKey 打包 evidence.zip。
 * 只有失败用例会带证据附件；无附件的 itemKey 直接跳过（不写空包）。
 */
export async function packageEvidenceBundles(options: PackageEvidenceOptions): Promise<PackageEvidenceResult> {
  const warnings: string[] = [];
  const bundles: EvidenceBundle[] = [];
  const grouped = collectEvidenceFiles(options.items, options.workspaceDir);
  if (grouped.size === 0) return { bundles, warnings };
  const maxFileBytes = options.maxFileBytes ?? 4 * 1024 * 1024;

  for (const [itemKey, files] of grouped) {
    const entries: ZipEntryInput[] = [];
    const seen = new Set<string>();
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
      const entryName = EVIDENCE_ENTRY_NAMES[file.name] ?? path.basename(file.absolutePath);
      if (seen.has(pathKey(entryName))) continue;
      seen.add(pathKey(entryName));
      try {
        const stat = await fs.stat(file.absolutePath);
        if (!stat.isFile()) {
          warnings.push(`证据附件不是普通文件，已跳过：${entryName}（${itemKey}）`);
          continue;
        }
        if (stat.size > maxFileBytes) {
          warnings.push(`证据附件超过 ${maxFileBytes} 字节，已跳过：${entryName}（${itemKey}）`);
          continue;
        }
        entries.push({ name: entryName, data: await fs.readFile(file.absolutePath) });
      } catch (error) {
        warnings.push(`读取证据附件失败：${entryName}（${itemKey}）—— ${(error as Error).message}`);
      }
    }
    if (entries.length === 0) continue;
    const buffer = createStoredZip(entries);
    const absolutePath = path.join(
      options.workspaceDir,
      EVIDENCE_BUNDLE_DIR_NAME,
      sanitizeEvidenceItemKey(itemKey),
      EVIDENCE_BUNDLE_FILE_NAME,
    );
    try {
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, buffer);
    } catch (error) {
      warnings.push(`写入证据包失败：${itemKey} —— ${(error as Error).message}`);
      continue;
    }
    bundles.push({
      itemKey,
      relPath: toPosixRelative(options.workspaceDir, absolutePath),
      absolutePath,
      entryNames: entries.map((entry) => entry.name).sort((a, b) => a.localeCompare(b)),
      sizeBytes: buffer.length,
      sha256: createHash('sha256').update(buffer).digest('hex'),
    });
  }
  bundles.sort((a, b) => a.itemKey.localeCompare(b.itemKey));
  return { bundles, warnings };
}
