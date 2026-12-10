/**
 * 事实基线（Fact Base）仓储（plan §4.9）。
 *
 * SQL 只出现在这一层：service 负责口径（TTL / domSignature 变化判定），仓储只负责存取。
 * 表结构见 migrations v8：facts（当前事实，PK = system_id + url）与 fact_history（被顶替的历史快照）。
 */

import type { DatabaseSync } from 'node:sqlite';
import { all, get, run } from '../db/sql.ts';
import { jsonText, safeJsonParse } from '../utils.ts';

/** 当前事实（每个 system + url 至多一条） */
export interface FactRecord {
  systemId: string;
  url: string;
  ariaSnapshot: string;
  keyLocators: string[];
  /** 结构指纹：变化即视为「页面结构变了」（缺省由 ariaSnapshot 派生） */
  domSignature: string;
  capturedAt: string;
  updatedAt: string;
  revision: number;
}

/** 被顶替的历史快照（domSignature 变化时落入） */
export interface FactHistoryRecord {
  id: number;
  systemId: string;
  url: string;
  ariaSnapshot: string;
  keyLocators: string[];
  domSignature: string;
  capturedAt: string;
  supersededAt: string;
  supersededReason: string;
}

interface FactRow {
  system_id: string;
  url: string;
  aria_snapshot: string;
  key_locators_json: string;
  dom_signature: string;
  captured_at: string;
  updated_at: string;
  revision: number;
}

interface FactHistoryRow {
  id: number;
  system_id: string;
  url: string;
  aria_snapshot: string;
  key_locators_json: string;
  dom_signature: string;
  captured_at: string;
  superseded_at: string;
  superseded_reason: string;
}

function mapFact(row: FactRow): FactRecord {
  return {
    systemId: row.system_id,
    url: row.url,
    ariaSnapshot: row.aria_snapshot,
    keyLocators: safeJsonParse<string[]>(row.key_locators_json, []),
    domSignature: row.dom_signature,
    capturedAt: row.captured_at,
    updatedAt: row.updated_at,
    revision: Number(row.revision),
  };
}

function mapFactHistory(row: FactHistoryRow): FactHistoryRecord {
  return {
    id: Number(row.id),
    systemId: row.system_id,
    url: row.url,
    ariaSnapshot: row.aria_snapshot,
    keyLocators: safeJsonParse<string[]>(row.key_locators_json, []),
    domSignature: row.dom_signature,
    capturedAt: row.captured_at,
    supersededAt: row.superseded_at,
    supersededReason: row.superseded_reason,
  };
}

export function getFact(db: DatabaseSync, systemId: string, url: string): FactRecord | null {
  const row = get<FactRow>(db, 'SELECT * FROM facts WHERE system_id = ? AND url = ?', [systemId, url]);
  return row === null ? null : mapFact(row);
}

/** 系统的全部事实（按最近更新倒序） */
export function listFacts(db: DatabaseSync, systemId: string): FactRecord[] {
  return all<FactRow>(db, 'SELECT * FROM facts WHERE system_id = ? ORDER BY updated_at DESC, url ASC', [
    systemId,
  ]).map(mapFact);
}

export interface UpsertFactInput {
  systemId: string;
  url: string;
  ariaSnapshot: string;
  keyLocators: string[];
  domSignature: string;
  capturedAt: string;
  updatedAt: string;
}

/**
 * 写入当前事实（存在即覆盖，revision + 1）。
 * 为什么用 UPSERT 而不是「先删后插」：主键就是 (system_id, url)，一次写、不留中间态；
 * revision 单调递增，能回答「这份事实被覆盖过几次」。
 */
export function upsertFact(db: DatabaseSync, input: UpsertFactInput): FactRecord {
  const existing = getFact(db, input.systemId, input.url);
  const revision = existing === null ? 1 : existing.revision + 1;
  run(
    db,
    'INSERT INTO facts(system_id, url, aria_snapshot, key_locators_json, dom_signature, captured_at, updated_at, revision) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(system_id, url) DO UPDATE SET ' +
      'aria_snapshot = excluded.aria_snapshot, key_locators_json = excluded.key_locators_json, ' +
      'dom_signature = excluded.dom_signature, captured_at = excluded.captured_at, ' +
      'updated_at = excluded.updated_at, revision = excluded.revision',
    [
      input.systemId,
      input.url,
      input.ariaSnapshot,
      jsonText(input.keyLocators),
      input.domSignature,
      input.capturedAt,
      input.updatedAt,
      revision,
    ],
  );
  const written = getFact(db, input.systemId, input.url);
  if (written === null) throw new Error('事实写入后读取失败（facts UPSERT 异常）');
  return written;
}

export interface InsertFactHistoryInput {
  systemId: string;
  url: string;
  ariaSnapshot: string;
  keyLocators: string[];
  domSignature: string;
  capturedAt: string;
  supersededAt: string;
  supersededReason: string;
}

export function insertFactHistory(db: DatabaseSync, input: InsertFactHistoryInput): void {
  run(
    db,
    'INSERT INTO fact_history(system_id, url, aria_snapshot, key_locators_json, dom_signature, captured_at, superseded_at, superseded_reason) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [
      input.systemId,
      input.url,
      input.ariaSnapshot,
      jsonText(input.keyLocators),
      input.domSignature,
      input.capturedAt,
      input.supersededAt,
      input.supersededReason,
    ],
  );
}

/** 历史快照（可按 url 收窄）；倒序返回，最近被顶替的在前 */
export function listFactHistory(db: DatabaseSync, systemId: string, url?: string): FactHistoryRecord[] {
  const rows =
    url === undefined
      ? all<FactHistoryRow>(
          db,
          'SELECT * FROM fact_history WHERE system_id = ? ORDER BY superseded_at DESC, id DESC',
          [systemId],
        )
      : all<FactHistoryRow>(
          db,
          'SELECT * FROM fact_history WHERE system_id = ? AND url = ? ORDER BY superseded_at DESC, id DESC',
          [systemId, url],
        );
  return rows.map(mapFactHistory);
}

// ── 控件能力档案（P2 / plan §10；t32） ──────────────────────────────────────
//
// 与 facts 表的区别（刻意分表）：
// - facts 是「页面结构基线」（人工/结构指纹驱动），本表是「这个控件在哪个通道上能通」；
// - 两表分开后，矩阵回写**不可能覆盖人工录入**，也不需要给 facts 加开关；
// - 写入方只允许 source='matrix-probe'；读到 source='manual' 的行一律不覆盖（原样返回）。

/** 单通道的观测累计 */
export interface ControlChannelStat {
  pass: number;
  fail: number;
  /** 最后一次观测时间（UTC ISO 毫秒） */
  lastObservedAt: string;
  /** 来源 run（可回溯到那张通道矩阵） */
  sourceRunId: string;
}

/** 控件能力档案（键 = systemId + locator 指纹） */
export interface ControlProfileRecord {
  systemId: string;
  fingerprint: string;
  locatorText: string;
  channels: Record<string, ControlChannelStat>;
  /** 建议通道：通过最多且没有失败的那一档；没有则 null（不猜） */
  suggestChannel: string | null;
  /** matrix-probe = 矩阵回写；manual = 人工录入（永远不被覆盖） */
  source: string;
  observations: number;
  firstSeenAt: string;
  updatedAt: string;
  revision: number;
}

interface ControlProfileRow {
  system_id: string;
  fingerprint: string;
  locator_text: string;
  channels_json: string;
  suggest_channel: string | null;
  source: string;
  observations: number;
  first_seen_at: string;
  updated_at: string;
  revision: number;
}

function mapControlProfile(row: ControlProfileRow): ControlProfileRecord {
  return {
    systemId: row.system_id,
    fingerprint: row.fingerprint,
    locatorText: row.locator_text,
    channels: safeJsonParse<Record<string, ControlChannelStat>>(row.channels_json, {}),
    suggestChannel: row.suggest_channel,
    source: row.source,
    observations: Number(row.observations),
    firstSeenAt: row.first_seen_at,
    updatedAt: row.updated_at,
    revision: Number(row.revision),
  };
}

/** 读档（没有 → null；调用方负责给空态文案，不报错） */
export function getControlProfile(db: DatabaseSync, systemId: string, fingerprint: string): ControlProfileRecord | null {
  const row = get<ControlProfileRow>(
    db,
    'SELECT * FROM control_profiles WHERE system_id = ? AND fingerprint = ?',
    [systemId, fingerprint],
  );
  return row === null || row === undefined ? null : mapControlProfile(row);
}

/** 列出某系统的全部控件档案（按最近观测排序） */
export function listControlProfiles(db: DatabaseSync, systemId: string): ControlProfileRecord[] {
  return all<ControlProfileRow>(
    db,
    'SELECT * FROM control_profiles WHERE system_id = ? ORDER BY updated_at DESC, fingerprint ASC',
    [systemId],
  ).map(mapControlProfile);
}

export interface RecordControlProfileInput {
  systemId: string;
  fingerprint: string;
  locatorText: string;
  /** 本次观测（按通道累计） */
  channels: Record<string, { pass: number; fail: number; sourceRunId: string }>;
  suggestChannel: string | null;
  observedAt: string;
}

/**
 * 矩阵回写（t32）：累计各通道 pass/fail，并记住最近一次观测时间与来源 runId。
 *
 * 覆盖策略：
 * - 同一控件多次观测 → **累计**（pass/fail 相加）+ 更新 lastObservedAt / sourceRunId；
 * - 已有人工条目（source='manual'）→ **不覆盖**，原样返回并标记 skippedManual；
 * - 只有 matrix-probe 行会被更新，revision 单调 +1。
 */
export function recordControlProfile(db: DatabaseSync, input: RecordControlProfileInput): {
  profile: ControlProfileRecord;
  skippedManual: boolean;
} {
  const existing = getControlProfile(db, input.systemId, input.fingerprint);
  if (existing !== null && existing.source === 'manual') {
    return { profile: existing, skippedManual: true };
  }
  const channels: Record<string, ControlChannelStat> = {};
  for (const [channel, stat] of Object.entries(existing?.channels ?? {})) channels[channel] = { ...stat };
  for (const [channel, observed] of Object.entries(input.channels)) {
    const current = channels[channel] ?? {
      pass: 0,
      fail: 0,
      lastObservedAt: input.observedAt,
      sourceRunId: observed.sourceRunId,
    };
    channels[channel] = {
      pass: current.pass + observed.pass,
      fail: current.fail + observed.fail,
      lastObservedAt: input.observedAt,
      sourceRunId: observed.sourceRunId,
    };
  }
  const revision = existing === null ? 1 : existing.revision + 1;
  run(
    db,
    'INSERT INTO control_profiles(system_id, fingerprint, locator_text, channels_json, suggest_channel, source, observations, first_seen_at, updated_at, revision) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(system_id, fingerprint) DO UPDATE SET ' +
      'locator_text = excluded.locator_text, channels_json = excluded.channels_json, ' +
      'suggest_channel = excluded.suggest_channel, observations = excluded.observations, ' +
      'updated_at = excluded.updated_at, revision = excluded.revision',
    [
      input.systemId,
      input.fingerprint,
      input.locatorText,
      jsonText(channels),
      input.suggestChannel,
      'matrix-probe',
      (existing?.observations ?? 0) + 1,
      existing?.firstSeenAt ?? input.observedAt,
      input.observedAt,
      revision,
    ],
  );
  const written = getControlProfile(db, input.systemId, input.fingerprint);
  if (written === null) throw new Error('控件档案写入后读取失败（control_profiles UPSERT 异常）');
  return { profile: written, skippedManual: false };
}

