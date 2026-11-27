/**
 * 被测系统仓储（SQL 只出现在这一层，service 不拼 SQL）。
 *
 * 契约视图：apps/api 的 systems 资源（@pw-auto/contracts 的 system.ts）；
 * 域名推断复用 contracts 的 matchesSystemDomain()，避免服务层与仓储各写一套匹配规则。
 */

import type { DatabaseSync } from 'node:sqlite';
import type { CreateSystemRequest, Page, PatchSystemRequest, System, SystemListQuery } from '@pw-auto/contracts';
import { matchesSystemDomain } from '@pw-auto/contracts';
import { paginate } from '../db/paginate.ts';
import { all, boolToInt, get, intToBool, run, type SqlValue } from '../db/sql.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { isoNow, jsonText, safeJsonParse } from '../utils.ts';

interface SystemRow {
  id: string;
  name: string;
  base_url: string;
  domains_json: string;
  enabled: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function mapSystem(row: SystemRow): System {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    domains: safeJsonParse<string[]>(row.domains_json, []),
    enabled: intToBool(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

export function insertSystem(db: DatabaseSync, input: CreateSystemRequest): System {
  const id = newId('system');
  const now = isoNow();
  run(
    db,
    'INSERT INTO systems(id, name, base_url, domains_json, enabled, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
    [id, input.name, input.baseUrl, jsonText(input.domains), boolToInt(input.enabled), now, now],
  );
  const created = getSystemById(db, id);
  if (created === null) throw new AppError('INTERNAL_ERROR', '系统写入后无法读回（数据库异常）');
  return created;
}

/** 读取未删除的系统；不存在/已软删返回 null（调用方统一 404 SYSTEM_NOT_FOUND） */
export function getSystemById(db: DatabaseSync, id: string): System | null {
  const row = get<SystemRow>(db, 'SELECT * FROM systems WHERE id = ? AND deleted_at IS NULL', [id]);
  return row === null ? null : mapSystem(row);
}

/** 必须存在的读取：不存在抛 404 SYSTEM_NOT_FOUND */
export function requireSystem(db: DatabaseSync, id: string): System {
  const system = getSystemById(db, id);
  if (system === null) throw new AppError('SYSTEM_NOT_FOUND', '被测系统不存在或已删除：' + id);
  return system;
}

export function listSystems(db: DatabaseSync, query: SystemListQuery): Page<System> {
  const where: string[] = ['deleted_at IS NULL'];
  const params: SqlValue[] = [];
  if (query.q !== undefined && query.q !== '') {
    where.push('(name LIKE ? OR base_url LIKE ?)');
    params.push('%' + query.q + '%', '%' + query.q + '%');
  }
  if (query.enabled !== undefined) {
    where.push('enabled = ?');
    params.push(boolToInt(query.enabled));
  }
  return paginate<System>({
    db,
    select: 'SELECT *',
    from: 'FROM systems',
    where,
    params,
    orderBy: 'created_at',
    idColumn: 'id',
    order: query.order,
    cursor: query.cursor,
    limit: query.limit,
    map: (row) => mapSystem(row as unknown as SystemRow),
  });
}

/**
 * 全部启用的系统（未软删 + enabled=1）。
 *
 * 域名推断的输入集合：用例未显式 systemId 时，服务层用它做 host → 系统匹配
 * （0 命中 → null；多命中 → SYSTEM_AMBIGUOUS）。
 */
export function listEnabledSystems(db: DatabaseSync): System[] {
  return all<SystemRow>(db, 'SELECT * FROM systems WHERE deleted_at IS NULL AND enabled = 1 ORDER BY created_at ASC, id ASC').map(
    mapSystem,
  );
}

/** 未软删的系统总数（meta.capabilities.auth.systems 用） */
export function countSystems(db: DatabaseSync): number {
  const row = get<{ total: number }>(db, 'SELECT COUNT(*) AS total FROM systems WHERE deleted_at IS NULL');
  return Number(row?.total ?? 0);
}

/** 按 host 命中启用系统（大小写/端口规则见 contracts 的 matchesSystemDomain） */
export function findSystemsByHost(db: DatabaseSync, host: string): System[] {
  return listEnabledSystems(db).filter((system) => system.domains.some((domain) => matchesSystemDomain(domain, host)));
}

/** 全量更新（系统无版本号字段，契约里也没有 If-Match 语义） */
export function updateSystem(db: DatabaseSync, id: string, patch: PatchSystemRequest): System {
  const current = requireSystem(db, id);
  const next = {
    name: patch.name ?? current.name,
    baseUrl: patch.baseUrl ?? current.baseUrl,
    domains: patch.domains ?? current.domains,
    enabled: patch.enabled ?? current.enabled,
  };
  run(
    db,
    'UPDATE systems SET name = ?, base_url = ?, domains_json = ?, enabled = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    [next.name, next.baseUrl, jsonText(next.domains), boolToInt(next.enabled), isoNow(), id],
  );
  const updated = getSystemById(db, id);
  if (updated === null) throw new AppError('INTERNAL_ERROR', '系统更新后无法读回（数据库异常）');
  return updated;
}

/** 软删除：deleted_at 置值 + enabled=0；重复删除幂等 */
export function softDeleteSystem(db: DatabaseSync, id: string): void {
  const row = get<{ id: string; deleted_at: string | null }>(db, 'SELECT id, deleted_at FROM systems WHERE id = ?', [id]);
  if (row === null) throw new AppError('SYSTEM_NOT_FOUND', '被测系统不存在：' + id);
  if (row.deleted_at !== null) return;
  const now = isoNow();
  run(db, 'UPDATE systems SET deleted_at = ?, enabled = 0, updated_at = ? WHERE id = ?', [now, now, id]);
}
