/**
 * 测试用 ZIP 读取器（只支持「仅存储」条目 —— 证据包正是这种格式）。
 * 生产代码用 src/runner/evidence.ts 的 createStoredZip 写；这里只做独立校验（含 CRC 复算）。
 */

import { crc32 } from '../../runner/evidence.ts';

export interface StoredZipEntry {
  name: string;
  data: Buffer;
  /** 条目 CRC32 与 central directory 记录一致 */
  crcOk: boolean;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;

export function readStoredZip(buffer: Buffer): StoredZipEntry[] {
  let eocd = -1;
  for (let index = buffer.length - 22; index >= 0; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error('ZIP 缺少 EOCD 记录');
  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries: StoredZipEntry[] = [];
  for (let index = 0; index < total; index += 1) {
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) throw new Error('central directory 头非法');
    const method = buffer.readUInt16LE(offset + 10);
    const expectedCrc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (method !== 0) throw new Error(`只支持 stored 条目，实际 method=${method}（${name}）`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    entries.push({ name, data, crcOk: crc32(data) === expectedCrc });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
