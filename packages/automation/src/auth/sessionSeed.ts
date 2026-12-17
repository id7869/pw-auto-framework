/**
 * v5：sessionStorage 侧路种子（sidecar）的读写、校验、上限与路径派生。
 *
 * 为什么需要 sidecar：官方 storageState 只有 cookies + localStorage（+ 可选 IndexedDB），
 * 不含 sessionStorage；token 只在 sessionStorage 的站点（如 ETMS）无法靠存档复用登录态。
 * 框架把登录后各 page 的 sessionStorage 快照成一份与 storageState 同目录同基名的
 * `<statePath 去 .json>.session.json`，业务 spec 运行时按 origin 注入（见 sessionSeedFixture.ts）。
 *
 * 纪律（docs/SESSION_STORAGE_AUTH_CONTRACT.md §2）：
 * - 只由 statePath 派生，不新增配置项；
 * - value 只存在于文件里：读失败文案只出现文件名（baseNameOf / redactAbsolutePaths），绝不出现 value 或 item name；
 * - 上限与 schema 共用 contracts 的 SESSION_SEED_LIMITS（单一事实来源）；
 * - readSessionSeed 不抛异常（返回 missing / invalid 结论），writeSessionSeed 原子覆盖 + 0600。
 */

import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SESSION_SEED_FORMAT,
  SESSION_SEED_LIMITS,
  matchesSystemDomain,
  normalizeSessionSeedOrigin,
  sessionStorageSeedSchema,
  type SessionSeedItem,
  type SessionSeedOrigin,
  type SessionSeedSource,
  type SessionStorageSeed,
} from '@pw-auto/contracts';
import { AutomationError } from '../errors.ts';
import { baseNameOf, redactAbsolutePaths } from './storageState.ts';

export { SESSION_SEED_FORMAT, SESSION_SEED_LIMITS };
export type { SessionSeedItem, SessionSeedOrigin, SessionSeedSource, SessionStorageSeed };

/** 侧路种子文件名后缀（与 statePath 同基名） */
export const SESSION_SEED_SUFFIX = '.session.json';

/**
 * 纯函数：statePath → sidecar 路径（契约 §2.1 唯一来源）。
 * - 去掉尾部 `.json`（大小写不敏感）再拼 `.session.json`；无 `.json` 后缀则直接拼；
 * - 入参必须是绝对路径，否则抛 VALIDATION_FAILED（与 statePath 校验同口径）。
 */
export function sessionSeedPathFor(statePath: string): string {
  if (typeof statePath !== 'string' || !path.isAbsolute(statePath)) {
    throw new AutomationError('VALIDATION_FAILED', '存档路径必须是绝对路径：' + String(statePath));
  }
  const withoutJson = /\.json$/i.test(statePath) ? statePath.slice(0, -'.json'.length) : statePath;
  return withoutJson + SESSION_SEED_SUFFIX;
}

/** 归一化 origin（与契约同一口径）：非法/非 http(s) 返回 null */
export function normalizeSeedOrigin(raw: string): string | null {
  return normalizeSessionSeedOrigin(raw);
}

function nowIso(): string {
  return new Date().toISOString();
}

/** 空采集种子（origins: []），供 EMPTY 场景落盘（区分「采集过但为空」与「没采集过」） */
export function emptySessionSeed(source: SessionSeedSource, capturedAt?: string): SessionStorageSeed {
  return {
    format: SESSION_SEED_FORMAT,
    capturedAt: capturedAt ?? nowIso(),
    source,
    origins: [],
  };
}

/**
 * 归一 + 去重 + 排序 + 上限裁剪（契约 §4.1）。
 * 超限项被丢弃并计入 warnings（不抛；warnings 不含任何 value / item name / 绝对路径）。
 */
export function buildSessionSeedFromOrigins(input: {
  source: SessionSeedSource;
  origins: readonly { origin: string; items: readonly SessionSeedItem[] }[];
  capturedAt?: string;
}): { seed: SessionStorageSeed; warnings: string[] } {
  const warnings: string[] = [];
  const merged = new Map<string, SessionSeedItem[]>();
  let droppedOrigins = 0;
  let droppedItems = 0;
  for (const raw of input.origins) {
    const origin = normalizeSeedOrigin(raw.origin);
    if (origin === null) {
      droppedOrigins += 1;
      warnings.push('AUTH_SESSION_SEED_INVALID：丢弃 1 个非法 origin（必须可归一为 http/https 源）');
      continue;
    }
    let bucket = merged.get(origin);
    if (bucket === undefined) {
      if (merged.size >= SESSION_SEED_LIMITS.maxOrigins) {
        droppedOrigins += 1;
        continue;
      }
      bucket = [];
      merged.set(origin, bucket);
    }
    for (const item of raw.items) {
      if (typeof item?.name !== 'string' || item.name.length === 0 || item.name.length > SESSION_SEED_LIMITS.maxNameLength) {
        droppedItems += 1;
        continue;
      }
      if (typeof item.value !== 'string' || item.value.length > SESSION_SEED_LIMITS.maxValueLength) {
        droppedItems += 1;
        continue;
      }
      if (bucket.length >= SESSION_SEED_LIMITS.maxItemsPerOrigin) {
        droppedItems += 1;
        continue;
      }
      bucket.push({ name: item.name, value: item.value });
    }
  }
  if (droppedOrigins > 0 && merged.size >= SESSION_SEED_LIMITS.maxOrigins) {
    warnings.push('AUTH_SESSION_SEED_INVALID：origins 超过上限 ' + String(SESSION_SEED_LIMITS.maxOrigins) + '，超出部分已丢弃（共丢弃 ' + String(droppedOrigins) + ' 个）');
  }
  if (droppedItems > 0) {
    warnings.push(
      'AUTH_SESSION_SEED_INVALID：有 ' +
        String(droppedItems) +
        ' 个 sessionStorage 项超限或非法（name ≤ ' +
        String(SESSION_SEED_LIMITS.maxNameLength) +
        '、value ≤ ' +
        String(SESSION_SEED_LIMITS.maxValueLength) +
        '、每 origin ≤ ' +
        String(SESSION_SEED_LIMITS.maxItemsPerOrigin) +
        '），已丢弃',
    );
  }
  const origins: SessionSeedOrigin[] = [...merged.entries()]
    .map(([origin, items]) => ({ origin, items }))
    .sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0));
  const seed: SessionStorageSeed = {
    format: SESSION_SEED_FORMAT,
    capturedAt: input.capturedAt ?? nowIso(),
    source: input.source,
    origins,
  };
  // 字节上限：从末尾 origin 起整条丢弃，直到序列化体积落入 1 MiB（不抛；留下带码前缀的 warning）
  let size = Buffer.byteLength(JSON.stringify(seed), 'utf8');
  let trimmedForBytes = 0;
  while (size > SESSION_SEED_LIMITS.maxBytes && seed.origins.length > 0) {
    seed.origins.pop();
    trimmedForBytes += 1;
    size = Buffer.byteLength(JSON.stringify(seed), 'utf8');
  }
  if (trimmedForBytes > 0) {
    warnings.push('AUTH_SESSION_SEED_INVALID：侧路种子超过 1 MiB 上限，已丢弃 ' + String(trimmedForBytes) + ' 个 origin');
  }
  if (size > SESSION_SEED_LIMITS.maxBytes) {
    // origins 已空仍超限（理论上不可能）：退化为空采集种子，保证写出的文件一定可读
    seed.origins = [];
    warnings.push('AUTH_SESSION_SEED_INVALID：侧路种子超过 1 MiB 上限，已按空采集处理');
  }
  return { seed, warnings };
}

export type SessionSeedCheck =
  | { ok: true; seed: SessionStorageSeed; sizeBytes: number }
  | { ok: false; reason: 'missing' | 'invalid'; message: string };

function invalidSeedMessage(filePath: string, reason: string): string {
  return redactAbsolutePaths('sessionStorage 侧路种子不可用：' + baseNameOf(filePath) + '（' + reason + '）');
}

/**
 * 纯函数：校验已读入的 seed 文本（大小上限 → JSON → schema）。
 * 同步/异步读盘共用这一份口径，避免 api 侧再写一份解析逻辑（t4-F4）。
 */
function checkSessionSeedText(filePath: string, text: string): SessionSeedCheck {
  const sizeBytes = Buffer.byteLength(text, 'utf8');
  if (sizeBytes > SESSION_SEED_LIMITS.maxBytes) {
    return {
      ok: false,
      reason: 'invalid',
      message: invalidSeedMessage(filePath, '文件超过 1 MiB 上限（' + String(sizeBytes) + ' 字节）'),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, reason: 'invalid', message: invalidSeedMessage(filePath, '不是合法 JSON') };
  }
  const checked = sessionStorageSeedSchema.safeParse(parsed);
  if (!checked.success) {
    const first = checked.error.issues[0];
    const where = first === undefined ? '' : first.path.join('.');
    const why = first === undefined ? '结构不合法' : (where === '' ? '' : where + '：') + first.message;
    return { ok: false, reason: 'invalid', message: invalidSeedMessage(filePath, '格式校验未通过（' + why + '）') };
  }
  return { ok: true, seed: checked.data, sizeBytes };
}

/** 读 + 校验（契约 §2.3）；不抛异常。文案只含文件名与原因，绝不含 value / item name / 绝对路径。 */
export async function readSessionSeed(filePath: string): Promise<SessionSeedCheck> {
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    return readFailureOf(filePath, error);
  }
  return checkSessionSeedText(filePath, text);
}

/**
 * 同步版 readSessionSeed（api 的 status 是同步视图，不能改成 async 冒泡到路由之外的调用点）。
 * 与异步版共用 checkSessionSeedText：1 MiB 上限、JSON/schema 校验与脱敏文案完全一致。
 */
export function readSessionSeedSync(filePath: string): SessionSeedCheck {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (error) {
    return readFailureOf(filePath, error);
  }
  return checkSessionSeedText(filePath, text);
}

/**
 * 读失败归因（t4-F8）：只有 ENOENT 才是「没采集过」（missing → 上层静默）；
 * EACCES / EISDIR / EPERM / IO 错误等「文件在但读不了」一律判 invalid（带 AUTH_SESSION_SEED_INVALID 告警），
 * 不静默降级成 missing（否则用户只看到「无种子」而无归因）。文案只含文件名 + 错误码。
 */
function readFailureOf(filePath: string, error: unknown): SessionSeedCheck {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const codeText = typeof code === 'string' && code !== '' ? code : 'unknown';
  if (codeText === 'ENOENT') {
    return { ok: false, reason: 'missing', message: invalidSeedMessage(filePath, '文件不存在') };
  }
  return { ok: false, reason: 'invalid', message: invalidSeedMessage(filePath, '侧路种子读取失败（' + codeText + '）') };
}

/** 写盘前的统一校验 + 序列化（同步/异步写共用，避免两处漂移） */
function prepareSessionSeed(input: { path: string; seed: SessionStorageSeed }): {
  text: string;
  bytes: number;
  seed: SessionStorageSeed;
} {
  const checked = sessionStorageSeedSchema.safeParse(input.seed);
  if (!checked.success) {
    const first = checked.error.issues[0];
    throw new AutomationError(
      'AUTH_SESSION_SEED_INVALID',
      invalidSeedMessage(input.path, '待写入的种子不合法' + (first === undefined ? '' : '（' + first.path.join('.') + '）')),
    );
  }
  const text = JSON.stringify(checked.data, null, 2) + '\n';
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > SESSION_SEED_LIMITS.maxBytes) {
    throw new AutomationError('AUTH_SESSION_SEED_INVALID', invalidSeedMessage(input.path, '超过 1 MiB 上限'));
  }
  return { text, bytes, seed: checked.data };
}

const tempSuffixOf = (): string => '.tmp-' + process.pid.toString(36) + '-' + Date.now().toString(36);

/** 原子写 + 0600（契约 §2.4）：先 mkdir -p，写临时文件后 rename 覆盖 */
export async function writeSessionSeed(input: {
  path: string;
  seed: SessionStorageSeed;
}): Promise<{ path: string; bytes: number; origins: string[] }> {
  const prepared = prepareSessionSeed(input);
  await fs.mkdir(path.dirname(input.path), { recursive: true });
  const temp = input.path + tempSuffixOf();
  try {
    await fs.writeFile(temp, prepared.text, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, input.path);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
  return {
    path: input.path,
    bytes: prepared.bytes,
    origins: prepared.seed.origins.map((entry) => entry.origin),
  };
}

/**
 * 同步版 writeSessionSeed（t4-F4）：api 的 register/upload 是同步链路，无法 await。
 * 与异步版共用 prepareSessionSeed（schema + 1 MiB 上限 + 序列化）与同样的临时文件 + rename + 0600 语义；
 * 额外返回 text 供审计计算 sha256（避免调用方另写一份序列化导致指纹漂移）。
 */
export function writeSessionSeedSync(input: { path: string; seed: SessionStorageSeed }): {
  path: string;
  bytes: number;
  origins: string[];
  text: string;
} {
  const prepared = prepareSessionSeed(input);
  mkdirSync(path.dirname(input.path), { recursive: true });
  const temp = input.path + tempSuffixOf();
  try {
    writeFileSync(temp, prepared.text, { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, input.path);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // 临时文件清理失败不影响归因
    }
    throw error;
  }
  return {
    path: input.path,
    bytes: prepared.bytes,
    origins: prepared.seed.origins.map((entry) => entry.origin),
    text: prepared.text,
  };
}

/** force 删除；不抛 */
export async function removeSessionSeed(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    // 删除失败不影响调用方（下次写入会覆盖）
  }
}

/** seed.origins ∩ domains（复用 contracts 的 matchesSystemDomain），返回命中的 origin 列表 */
export function sessionSeedOriginsInDomains(seed: SessionStorageSeed, domains: readonly string[]): string[] {
  if (domains.length === 0) return [];
  const hit: string[] = [];
  for (const entry of seed.origins) {
    let host: string;
    try {
      host = new URL(entry.origin).host.toLowerCase();
    } catch {
      continue;
    }
    if (domains.some((domain) => matchesSystemDomain(domain, host))) hit.push(entry.origin);
  }
  return hit;
}

/** 供契约/响应使用的元数据（不含 value；itemCount 只用于内部展示） */
export function sessionSeedMetaOf(seed: SessionStorageSeed): {
  present: boolean;
  origins: string[];
  capturedAt: string | null;
  itemCount: number;
} {
  return {
    present: true,
    origins: seed.origins.map((entry) => entry.origin),
    capturedAt: seed.capturedAt,
    itemCount: seed.origins.reduce((total, entry) => total + entry.items.length, 0),
  };
}
