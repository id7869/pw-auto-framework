/**
 * 事实基线（Fact Base）服务（plan §4.9）。
 *
 * 目标（D3）：探索期把「页面实际长什么样」固化下来（ariaSnapshot + keyLocators + domSignature），
 * 生成/运行期优先复用，压 healer 轮次。**过期只有两条依据**：
 * 1) TTL（缺省 7 天，PW_FACT_TTL_DAYS 可配）；
 * 2) domSignature 变化（再次探索写入时发现结构指纹不同 → 旧快照进 history，标 DOM_SIGNATURE_CHANGED）。
 *
 * 纪律：
 * - 落库 + 落盘双写：DB 是索引（可查询/可比较），文件是证据（可 diff / 可人读，进 dataDir/facts/）；
 * - 不猜：读不到 url 对应事实就是 404（FACT_NOT_FOUND 语义），不拿「最像的那条」糊过去；
 * - 不伪造新鲜度：stale 只由上面两条依据决定，不因为「最近没用过」就判过期。
 */

import type { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import { ensureDir, toRelativePosix } from '../paths.ts';
import { writeAudit } from '../repositories/audit.ts';
import * as factRepo from '../repositories/facts.ts';
import { isoNow, sha256Hex } from '../utils.ts';

/** 事实 TTL 缺省 7 天（plan §4.9） */
export const FACT_TTL_DAYS_DEFAULT = 7;
export const FACT_TTL_DAYS_MIN = 0;
export const FACT_TTL_DAYS_MAX = 365;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** capturedAt 允许的最大「未来偏差」（时钟漂移容忍）；超过一律 422，避免基线永远不过期 */
export const FACT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** 字段上限（与 step 契约的 value 上限（32768）一致：aria 快照要能直接塞进 expectAriaSnapshot） */
export const FACT_LIMITS = {
  url: 2048,
  ariaSnapshot: 200_000,
  keyLocators: 50,
  keyLocator: 2048,
  domSignature: 128,
} as const;

export interface FactsServiceDeps {
  db: DatabaseSync;
  dataDir: string;
  /** TTL（天）；0 = 永不过期（只用于调试，生产别用） */
  ttlDays: number;
}

export interface FactInput {
  url: string;
  ariaSnapshot: string;
  keyLocators?: string[];
  /** 结构指纹；不给时按 ariaSnapshot 派生（同一份快照 → 同一指纹，可复现） */
  domSignature?: string;
  capturedAt?: string;
}

/** 对外视图（api-local 形状；契约同步由 t13 收口） */
export interface FactView {
  systemId: string;
  url: string;
  ariaSnapshot: string;
  keyLocators: string[];
  domSignature: string;
  capturedAt: string;
  updatedAt: string;
  revision: number;
  /** 是否过期（只看 TTL；domSignature 变化的历史快照在 history 里单独标） */
  stale: boolean;
  staleReason: 'TTL_EXPIRED' | null;
  ageMs: number;
  ttlMs: number;
  /** 落盘文件（相对 dataDir 的 POSIX 路径；写盘失败时为 null —— 不假装写了 */
  file: string | null;
}

export interface PutFactResult {
  fact: FactView;
  /**
   * 上一次快照被顶替的信息（内容与指纹都没变时为 null）。
   * - DOM_SIGNATURE_CHANGED：结构指纹变了；
   * - CONTENT_CHANGED：**指纹没变但内容变了**（显式指纹算得太粗/写错），旧快照同样进 history。
   */
  superseded: { reason: 'DOM_SIGNATURE_CHANGED' | 'CONTENT_CHANGED'; domSignature: string; capturedAt: string } | null;
}

function asHttpUrl(raw: string): string {
  const value = raw.trim();
  if (value === '' || value.length > FACT_LIMITS.url) {
    throw new AppError('VALIDATION_FAILED', '事实的 url 必填（1..2048 字符）', [{ path: 'url', message: '必填且不超过 2048 字符' }]);
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new AppError('VALIDATION_FAILED', '事实的 url 必须是合法的绝对地址（含 http/https scheme）', [
      { path: 'url', message: '不是合法 URL' },
    ]);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('VALIDATION_FAILED', '事实的 url 只接受 http/https', [{ path: 'url', message: 'scheme 不支持' }]);
  }
  return value;
}

/** 目录段安全化：systemId 进文件路径，禁止路径分隔/上跳 */
function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_');
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'system' : cleaned;
}

// ── 控件能力档案（P2 / plan §10；t32） ──────────────────────────────────────

/** 控件指纹长度：16 位十六进制既可读也够区分（同一 system 下几十万控件也几乎不会撞） */
const CONTROL_FINGERPRINT_LENGTH = 16;

/**
 * 把 step 的 target 规范化成稳定字符串（键排序，去掉运行期易变字段）。
 * 为什么不用原始 JSON：对象键顺序会变、行值会变；指纹必须只跟「定位方式 + 定位值」有关。
 */
export function canonicalLocatorText(target: Record<string, unknown> | null | undefined): string | null {
  if (target === null || target === undefined) return null;
  const keys = Object.keys(target)
    .filter((key) => target[key] !== undefined && target[key] !== null && target[key] !== '')
    .sort();
  if (keys.length === 0) return null;
  return keys.map((key) => `${key}=${String(target[key])}`).join('&');
}

/**
 * 用例的「控件指纹」：取首个带 target 的步骤（role/name、testId 等），
 * 规范化后 sha256 取前 16 位。没有 target → null（没有控件可归档，不编键）。
 */
export function controlFingerprintOf(
  steps: readonly { target?: unknown }[],
): { fingerprint: string; locatorText: string } | null {
  for (const step of steps) {
    const target = step.target;
    if (target === null || typeof target !== 'object') continue;
    const locatorText = canonicalLocatorText(target as Record<string, unknown>);
    if (locatorText === null) continue;
    return {
      fingerprint: sha256Hex(locatorText).slice(0, CONTROL_FINGERPRINT_LENGTH),
      locatorText,
    };
  }
  return null;
}

/** 把通道矩阵按通道汇总成档案需要的 pass/fail（同一通道多输入方式 → 相加） */
export function channelsFromMatrix(matrix: {
  cells: readonly { channel: string; pass: number; fail: number }[];
  runId: string;
}): Record<string, { pass: number; fail: number; sourceRunId: string }> {
  const channels: Record<string, { pass: number; fail: number; sourceRunId: string }> = {};
  for (const cell of matrix.cells) {
    const current = channels[cell.channel] ?? { pass: 0, fail: 0, sourceRunId: matrix.runId };
    channels[cell.channel] = {
      pass: current.pass + cell.pass,
      fail: current.fail + cell.fail,
      sourceRunId: matrix.runId,
    };
  }
  return channels;
}

/**
 * 建议通道：通过数最多且**没有失败**的那一档；并列取阶梯靠前的；没有全通通道 → null（不猜）。
 * 与 N1 归因口径一致：只有「干净通过」才叫建议，混合结果不给建议。
 */
export function suggestChannelOf(channels: Record<string, { pass: number; fail: number }>): string | null {
  const clean = Object.entries(channels)
    .filter(([, stat]) => stat.fail === 0 && stat.pass > 0)
    .sort((a, b) => b[1].pass - a[1].pass);
  return clean[0]?.[0] ?? null;
}

export class FactsService {
  private readonly db: DatabaseSync;
  private readonly dataDir: string;
  private readonly ttlDays: number;

  constructor(deps: FactsServiceDeps) {
    this.db = deps.db;
    this.dataDir = deps.dataDir;
    // 越界一律回落缺省（不静默关掉 TTL：关掉等于把「结构基线」变成永久有效）
    this.ttlDays =
      Number.isFinite(deps.ttlDays) && deps.ttlDays >= FACT_TTL_DAYS_MIN && deps.ttlDays <= FACT_TTL_DAYS_MAX
        ? deps.ttlDays
        : FACT_TTL_DAYS_DEFAULT;
  }

  get ttlMs(): number {
    return this.ttlDays * DAY_MS;
  }

  /**
   * 矩阵回写控件能力档案（t32）：探针跑完后调用。
   * - 键 = systemId + 用例首个 target 的指纹；没有 target → 返回 null（不编键）；
   * - 人工条目（source='manual'）一律不覆盖（仓储层拦截并返回 skippedManual）。
   */
  recordControlProfileFromMatrix(input: {
    systemId: string;
    steps: readonly { target?: unknown }[];
    matrix: { runId: string; generatedAt: string; cells: readonly { channel: string; pass: number; fail: number }[] };
  }): { profile: factRepo.ControlProfileRecord; skippedManual: boolean } | null {
    const key = controlFingerprintOf(input.steps);
    if (key === null) return null;
    const channels = channelsFromMatrix(input.matrix);
    return factRepo.recordControlProfile(this.db, {
      systemId: input.systemId,
      fingerprint: key.fingerprint,
      locatorText: key.locatorText,
      channels,
      suggestChannel: suggestChannelOf(channels),
      observedAt: input.matrix.generatedAt,
    });
  }

  /** 读控件档案（没有 → null；route 负责转空态，不报错） */
  getControlProfile(systemId: string, fingerprint: string): factRepo.ControlProfileRecord | null {
    return factRepo.getControlProfile(this.db, systemId, fingerprint);
  }

  /** 把仓储记录转成对外视图（含 stale 判定与落盘路径） */
  private viewOf(record: factRepo.FactRecord, now: Date = new Date()): FactView {
    const captured = new Date(record.capturedAt);
    const ageMs = Number.isFinite(captured.getTime()) ? Math.max(0, now.getTime() - captured.getTime()) : 0;
    const ttlMs = this.ttlMs;
    const expired = ttlMs > 0 && ageMs > ttlMs;
    return {
      systemId: record.systemId,
      url: record.url,
      ariaSnapshot: record.ariaSnapshot,
      keyLocators: record.keyLocators,
      domSignature: record.domSignature,
      capturedAt: record.capturedAt,
      updatedAt: record.updatedAt,
      revision: record.revision,
      stale: expired,
      staleReason: expired ? 'TTL_EXPIRED' : null,
      ageMs,
      ttlMs,
      file: this.relativeFactFile(record.systemId, record.url),
    };
  }

  /** 系统的全部事实（含每条的新鲜度） */
  list(systemId: string): { systemId: string; ttlDays: number; ttlMs: number; facts: FactView[] } {
    const now = new Date();
    return {
      systemId,
      ttlDays: this.ttlDays,
      ttlMs: this.ttlMs,
      facts: factRepo.listFacts(this.db, systemId).map((record) => this.viewOf(record, now)),
    };
  }

  get(systemId: string, url: string): FactView {
    const normalized = asHttpUrl(url);
    const record = factRepo.getFact(this.db, systemId, normalized);
    if (record === null) {
      throw new AppError('NOT_FOUND', '该系统下没有这个 url 的事实基线：先探索写入（PUT），或用 GET 列表看看已有哪些 url', [
        { path: 'url', message: '未找到事实基线' },
      ]);
    }
    return this.viewOf(record);
  }

  /**
   * 写入（或刷新）事实。
   * - 快照**内容**与 domSignature 都没变：只刷新 capturedAt（等同于「又确认了一次」），不进 history；
   * - domSignature 变了：旧快照进 history（reason=DOM_SIGNATURE_CHANGED）；
   * - domSignature 显式给成同一个值、但内容变了（调用方指纹算得太粗/写错）：**仍然**进 history
   *   （reason=CONTENT_CHANGED）—— 否则旧快照被静默覆盖，历史链就断在「指纹说没变」这句话上（t11 F4）。
   * - capturedAt 不允许写成未来时间（> now + 5 分钟时钟偏差）：age 会被夹成 0 → 永不 stale（t11 F3）。
   */
  put(systemId: string, input: FactInput, actor = 'system'): PutFactResult {
    const url = asHttpUrl(input.url);
    const ariaSnapshot = typeof input.ariaSnapshot === 'string' ? input.ariaSnapshot : '';
    if (ariaSnapshot.trim() === '') {
      throw new AppError('VALIDATION_FAILED', '事实的 ariaSnapshot 必填（空快照没有比对价值）', [
        { path: 'ariaSnapshot', message: '必填' },
      ]);
    }
    if (ariaSnapshot.length > FACT_LIMITS.ariaSnapshot) {
      throw new AppError('VALIDATION_FAILED', '事实的 ariaSnapshot 过长', [
        { path: 'ariaSnapshot', message: '上限 ' + FACT_LIMITS.ariaSnapshot + ' 字符' },
      ]);
    }
    const keyLocators = input.keyLocators ?? [];
    if (!Array.isArray(keyLocators) || keyLocators.length > FACT_LIMITS.keyLocators) {
      throw new AppError('VALIDATION_FAILED', '事实的 keyLocators 不合法', [
        { path: 'keyLocators', message: '最多 ' + FACT_LIMITS.keyLocators + ' 条' },
      ]);
    }
    for (const locator of keyLocators) {
      if (typeof locator !== 'string' || locator.trim() === '' || locator.length > FACT_LIMITS.keyLocator) {
        throw new AppError('VALIDATION_FAILED', '事实的 keyLocators 每项必须是 1..2048 字符的字符串', [
          { path: 'keyLocators', message: '存在非法项' },
        ]);
      }
    }
    const domSignature = (input.domSignature ?? '').trim() === ''
      ? sha256Hex(ariaSnapshot)
      : (input.domSignature as string).trim();
    if (domSignature.length > FACT_LIMITS.domSignature) {
      throw new AppError('VALIDATION_FAILED', '事实的 domSignature 过长', [
        { path: 'domSignature', message: '上限 ' + FACT_LIMITS.domSignature + ' 字符' },
      ]);
    }
    const capturedAt = input.capturedAt === undefined ? isoNow() : new Date(input.capturedAt).toISOString();
    const capturedMs = new Date(capturedAt).getTime();
    if (!Number.isFinite(capturedMs)) {
      throw new AppError('VALIDATION_FAILED', '事实的 capturedAt 必须是 ISO-8601 时间', [
        { path: 'capturedAt', message: '非法时间' },
      ]);
    }
    // 未来时间会让 age 夹成 0 → 永远不 stale（t11 F3）。容忍 5 分钟时钟偏差，再往后一律拒收。
    if (capturedMs > Date.now() + FACT_FUTURE_TOLERANCE_MS) {
      throw new AppError(
        'VALIDATION_FAILED',
        `事实的 capturedAt 不能是未来时间（当前 ${isoNow()}，给了 ${capturedAt}，最多容忍 ${FACT_FUTURE_TOLERANCE_MS / 60000} 分钟时钟偏差）：未来时间会让基线永远不过期`,
        [{ path: 'capturedAt', message: '未来时间' }],
      );
    }

    const previous = factRepo.getFact(this.db, systemId, url);
    let superseded: PutFactResult['superseded'] = null;
    const now = isoNow();
    if (previous !== null) {
      const signatureChanged = previous.domSignature !== domSignature;
      // 内容是否变化不能只听 domSignature：调用方可以显式给一个没变的指纹，
      // 那样内容一变就把旧快照覆盖掉了，历史链断掉（t11 F4）。所以这里独立再算一次内容哈希。
      const contentChanged = sha256Hex(previous.ariaSnapshot) !== sha256Hex(ariaSnapshot);
      if (signatureChanged || contentChanged) {
        const reason: NonNullable<PutFactResult['superseded']>['reason'] = signatureChanged
          ? 'DOM_SIGNATURE_CHANGED'
          : 'CONTENT_CHANGED';
        factRepo.insertFactHistory(this.db, {
          systemId,
          url,
          ariaSnapshot: previous.ariaSnapshot,
          keyLocators: previous.keyLocators,
          domSignature: previous.domSignature,
          capturedAt: previous.capturedAt,
          supersededAt: now,
          supersededReason: reason,
        });
        superseded = {
          reason,
          domSignature: previous.domSignature,
          capturedAt: previous.capturedAt,
        };
      }
    }

    const written = factRepo.upsertFact(this.db, {
      systemId,
      url,
      ariaSnapshot,
      keyLocators: [...keyLocators],
      domSignature,
      capturedAt,
      updatedAt: now,
    });
    const file = this.persistFile(written);
    // 写事实是「改基线」级动作：留审计（谁、哪条、结构指纹变没变），便于追溯
    writeAudit(this.db, {
      actor,
      action: 'fact.put',
      target: systemId + ':' + url,
      detail: {
        revision: written.revision,
        domSignature: written.domSignature,
        capturedAt: written.capturedAt,
        superseded: superseded === null ? null : superseded.reason,
        file,
      },
    });
    return { fact: { ...this.viewOf(written), file }, superseded };
  }

  /** 历史快照（被顶替的旧事实）；可按 url 收窄 */
  history(systemId: string, url?: string): { systemId: string; items: factRepo.FactHistoryRecord[] } {
    return { systemId, items: factRepo.listFactHistory(this.db, systemId, url) };
  }

  /**
   * 结构基线用：只回「存在且未过期」的事实。
   * 过期/不存在的理由是**可读的**（写进运行诊断），不静默跳过 ——
   * 否则「开了 structureBaseline 却没生效」会变成查不出来的假象。
   */
  freshFor(systemId: string | null, url: string | null): { fact: FactView; reason: null } | { fact: null; reason: string } {
    if (systemId === null || systemId === '') return { fact: null, reason: '用例未归属被测系统（systemId 为空）' };
    if (url === null || url === '') return { fact: null, reason: '用例没有 goto 步骤，无法定位 Fact Base 的 url' };
    const record = factRepo.getFact(this.db, systemId, url);
    if (record === null) {
      return { fact: null, reason: '未找到该 url 的事实基线（先探索写入 /api/v1/systems/' + systemId + '/facts）' };
    }
    const view = this.viewOf(record);
    if (view.stale) {
      return {
        fact: null,
        reason: '事实基线已过期（capturedAt=' + view.capturedAt + '，TTL ' + this.ttlDays + ' 天）：请重新探索刷新',
      };
    }
    return { fact: view, reason: null };
  }

  /** 落盘路径（相对 dataDir）；写盘由 persistFile 完成 */
  relativeFactFile(systemId: string, url: string): string {
    return 'facts/' + safeSegment(systemId) + '/' + sha256Hex(url).slice(0, 16) + '.yml';
  }

  /** 落盘：aria 快照存 .yml（人读/diff 友好），元数据存同名 .json */
  private persistFile(record: factRepo.FactRecord): string | null {
    const relative = this.relativeFactFile(record.systemId, record.url);
    const absolute = join(this.dataDir, relative);
    try {
      ensureDir(join(this.dataDir, 'facts', safeSegment(record.systemId)));
      writeFileSync(absolute, record.ariaSnapshot, 'utf8');
      writeFileSync(
        absolute.replace(/\.yml$/, '.json'),
        JSON.stringify(
          {
            systemId: record.systemId,
            url: record.url,
            domSignature: record.domSignature,
            capturedAt: record.capturedAt,
            updatedAt: record.updatedAt,
            revision: record.revision,
            keyLocators: record.keyLocators,
          },
          null,
          2,
        ),
        'utf8',
      );
      return toRelativePosix(this.dataDir, absolute);
    } catch {
      // 写盘失败不阻断落库（DB 才是索引与判定依据），但绝不谎报「写了」
      return null;
    }
  }
}
