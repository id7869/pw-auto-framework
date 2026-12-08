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
