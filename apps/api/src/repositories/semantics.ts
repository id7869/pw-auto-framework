/**
 * 业务语义仓储（SQL 只出现在这一层，service 不拼 SQL）。
 * 契约视图：packages/contracts/src/semantic.ts（最终方案 §5.2 / §5.6 / §5.7 的持久化落地）。
 *
 * 纪律：
 * - steps / params / nl / stepOrigin 以 JSON 落库，读回时解析（与 cases 表同口径）；
 * - 语义名在「未软删」范围内唯一：同名检查由本层前置给出友好错误（422 VALIDATION_FAILED），
 *   不用唯一索引，因为软删除后允许同名重建；
 * - 更新走 If-Match 版本号（version）：冲突 409 VERSION_CONFLICT、不存在 404 SEMANTIC_NOT_FOUND；
 * - 引用扫描遍历 cases.steps_json（判定 action='semantic' 且 semanticId 命中），
 *   默认只看未软删用例；软删用例的历史引用单独返回，仅作信息、不阻止删除。
 */

import type { DatabaseSync } from 'node:sqlite';
import type {
  NlSourceRecord,
  Page,
  PatchSemanticRequest,
  Semantic,
  SemanticListItem,
  SemanticListQuery,
  SemanticParam,
  Step,
  StepOrigin,
} from '@pw-auto/contracts';
import { paginate } from '../db/paginate.ts';
import { all, get, run, type SqlValue } from '../db/sql.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import { isoNow, jsonText, safeJsonParse } from '../utils.ts';
import { deriveNlSourceForTarget } from './nl-generations.ts';

/**
 * 语义 id：统一走 `src/ids.ts` 的 `newId('semantic')`。
 *
 * 与其它资源同一方案（`prefix_<32 hex>`：≥16 字符、不可猜测、带类型前缀），
 * 不再在本层重复实现随机 id（t7 集成清理：同一方案只保留一处）。
 */
function newSemanticId(): string {
  return newId('semantic');
}

interface SemanticRow {
  id: string;
  name: string;
  description: string;
  steps_json: string;
  params_json: string;
  nl_json: string | null;
  step_origin_json: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

function mapSemantic(db: DatabaseSync, row: SemanticRow): Semantic {
  const nlRecord = row.nl_json === null ? null : safeJsonParse<NlSourceRecord | null>(row.nl_json, null);
  const stepOrigin = row.step_origin_json === null ? null : safeJsonParse<StepOrigin | null>(row.step_origin_json, null);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    steps: safeJsonParse<Step[]>(row.steps_json, []),
    params: safeJsonParse<SemanticParam[]>(row.params_json, []),
    // 与 cases 一致：nl 的 status/lines 读取时由生成任务历史 + 文本哈希派生，不落库
    nl: nlRecord === null ? null : deriveNlSourceForTarget(db, 'semantic', row.id, nlRecord),
    stepOrigin,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

function mapListItem(db: DatabaseSync, row: SemanticRow): SemanticListItem {
  const item = mapSemantic(db, row);
  return {
    id: item.id,
    name: item.name,
    description: item.description,
    params: item.params,
    nl: item.nl,
    stepOrigin: item.stepOrigin,
    version: item.version,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    deletedAt: item.deletedAt,
    stepsCount: item.steps.length,
    paramsCount: item.params.length,
    hasNl: row.nl_json !== null,
  };
}

export interface CreateSemanticRecord {
  name: string;
  description: string;
  steps: Step[];
  params: SemanticParam[];
  /** NL 维护入口的存储形态（text/sourceHash/origin/warnings/updatedAt/generatedAt）；null/缺省 = 无 NL */
  nl?: NlSourceRecord | null;
  stepOrigin?: StepOrigin | null;
}

/** 同名检查（未软删范围内；exceptId 用于 PATCH 时排除自身） */
export function semanticNameTaken(db: DatabaseSync, name: string, exceptId?: string): boolean {
  const row =
    exceptId === undefined
      ? get<{ id: string }>(db, 'SELECT id FROM semantics WHERE name = ? AND deleted_at IS NULL', [name])
      : get<{ id: string }>(db, 'SELECT id FROM semantics WHERE name = ? AND id <> ? AND deleted_at IS NULL', [
          name,
          exceptId,
        ]);
  return row !== null;
}

/** 同名检查的断言形态：重名 → 422 VALIDATION_FAILED（details.path=name） */
export function assertSemanticNameAvailable(db: DatabaseSync, name: string, exceptId?: string): void {
  if (semanticNameTaken(db, name, exceptId)) {
    throw new AppError('VALIDATION_FAILED', `同名业务语义已存在：${name}`, [
      { path: 'name', message: '语义名在未删除资源内必须唯一' },
    ]);
  }
}

export function insertSemantic(db: DatabaseSync, input: CreateSemanticRecord): Semantic {
  assertSemanticNameAvailable(db, input.name);
  const id = newSemanticId();
  const now = isoNow();
  run(
    db,
    `INSERT INTO semantics(id, name, description, steps_json, params_json, nl_json, step_origin_json, version, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, NULL)`,
    [
      id,
      input.name,
      input.description,
      jsonText(input.steps),
      jsonText(input.params),
      input.nl === undefined || input.nl === null ? null : jsonText(input.nl),
      input.stepOrigin === undefined || input.stepOrigin === null ? null : jsonText(input.stepOrigin),
      now,
      now,
    ],
  );
  const created = getSemanticById(db, id);
  if (created === null) throw new AppError('INTERNAL_ERROR', '业务语义写入后无法读回（数据库异常）');
  return created;
}

/** 读取未删除的语义；不存在/已软删返回 null（调用方统一 404 SEMANTIC_NOT_FOUND） */
export function getSemanticById(db: DatabaseSync, id: string): Semantic | null {
  const row = get<SemanticRow>(db, 'SELECT * FROM semantics WHERE id = ? AND deleted_at IS NULL', [id]);
  return row === null ? null : mapSemantic(db, row);
}

/** 必须存在的读取：不存在/已软删 → 404 SEMANTIC_NOT_FOUND */
export function requireSemantic(db: DatabaseSync, id: string): Semantic {
  const semantic = getSemanticById(db, id);
  if (semantic === null) throw new AppError('SEMANTIC_NOT_FOUND', '业务语义不存在或已删除：' + id);
  return semantic;
}

export function listSemantics(db: DatabaseSync, query: SemanticListQuery): Page<SemanticListItem> {
  const where: string[] = ['deleted_at IS NULL'];
  const params: SqlValue[] = [];
  if (query.q !== undefined && query.q !== '') {
    where.push('(name LIKE ? OR description LIKE ?)');
    params.push('%' + query.q + '%', '%' + query.q + '%');
  }
  return paginate<SemanticListItem>({
    db,
    select: 'SELECT *',
    from: 'FROM semantics',
    where,
    params,
    orderBy: 'created_at',
    idColumn: 'id',
    order: query.order,
    cursor: query.cursor,
    limit: query.limit,
    map: (row) => mapListItem(db, row as unknown as SemanticRow),
  });
}

/**
 * 乐观锁更新（If-Match: "version"）。
 * 版本不匹配 → 409 VERSION_CONFLICT；不存在/已删除 → 404 SEMANTIC_NOT_FOUND。
 */
export function updateSemantic(db: DatabaseSync, id: string, expectedVersion: number, patch: PatchSemanticRequest): Semantic {
  const current = getSemanticById(db, id);
  if (current === null) throw new AppError('SEMANTIC_NOT_FOUND', `业务语义不存在或已删除：${id}`);
  if (current.version !== expectedVersion) {
    throw new AppError(
      'VERSION_CONFLICT',
      `业务语义已被修改（当前版本 ${current.version}，请求版本 ${expectedVersion}），请刷新后重试`,
    );
  }
  if (patch.name !== undefined && patch.name !== current.name) {
    assertSemanticNameAvailable(db, patch.name, id);
  }
  const next = {
    name: patch.name ?? current.name,
    description: patch.description ?? current.description,
    steps: patch.steps ?? current.steps,
    params: patch.params ?? current.params,
    version: current.version + 1,
    updatedAt: isoNow(),
  };
  // steps 变化时清理找不到来源的 stepOrigin（与 cases.updateCase 同口径）
  const stepIds = new Set(next.steps.map((step) => step.id));
  const nextStepOrigin: StepOrigin | null =
    current.stepOrigin === null || current.stepOrigin === undefined
      ? null
      : Object.fromEntries(Object.entries(current.stepOrigin).filter(([stepId]) => stepIds.has(stepId)));

  run(
    db,
    `UPDATE semantics SET name = ?, description = ?, steps_json = ?, params_json = ?, step_origin_json = ?,
       version = ?, updated_at = ?
     WHERE id = ? AND version = ? AND deleted_at IS NULL`,
    [
      next.name,
      next.description,
      jsonText(next.steps),
      jsonText(next.params),
      nextStepOrigin === null ? null : jsonText(nextStepOrigin),
      next.version,
      next.updatedAt,
      id,
      expectedVersion,
    ],
  );

  const updated = getSemanticById(db, id);
  if (updated === null) throw new AppError('INTERNAL_ERROR', '业务语义更新后无法读回（数据库异常）');
  return updated;
}

/** NL 文本写入/删除（PUT/DELETE 语义的 nl 入口）；不触碰 steps */
export function setSemanticNl(
  db: DatabaseSync,
  id: string,
  record: NlSourceRecord | null,
  stepOrigin?: StepOrigin | null,
): Semantic {
  const current = getSemanticById(db, id);
  if (current === null) throw new AppError('SEMANTIC_NOT_FOUND', `业务语义不存在或已删除：${id}`);
  const now = isoNow();
  const nextStepOrigin = stepOrigin === undefined ? (current.stepOrigin ?? null) : stepOrigin;
  run(
    db,
    `UPDATE semantics SET nl_json = ?, step_origin_json = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [record === null ? null : jsonText(record), nextStepOrigin === null ? null : jsonText(nextStepOrigin), now, id],
  );
  const updated = getSemanticById(db, id);
  if (updated === null) throw new AppError('INTERNAL_ERROR', '业务语义更新后无法读回（数据库异常）');
  return updated;
}

/** accept 生成结果：唯一允许「服务侧」写 steps/params/stepOrigin/nl 的路径（与 cases.applyNlGeneration 同口径） */
export function applySemanticNlGeneration(
  db: DatabaseSync,
  id: string,
  input: { steps: Step[]; params?: SemanticParam[]; stepOrigin: StepOrigin | null; nl: NlSourceRecord },
): Semantic {
  const current = getSemanticById(db, id);
  if (current === null) throw new AppError('SEMANTIC_NOT_FOUND', `业务语义不存在或已删除：${id}`);
  const now = isoNow();
  run(
    db,
    `UPDATE semantics SET steps_json = ?, params_json = ?, step_origin_json = ?, nl_json = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [
      jsonText(input.steps),
      jsonText(input.params ?? current.params),
      input.stepOrigin === null ? null : jsonText(input.stepOrigin),
      jsonText(input.nl),
      now,
      id,
    ],
  );
  const updated = getSemanticById(db, id);
  if (updated === null) throw new AppError('INTERNAL_ERROR', '业务语义更新后无法读回（数据库异常）');
  return updated;
}

/** 软删除：deleted_at 置值 + version 自增；重复删除幂等（不存在仍 404） */
export function softDeleteSemantic(db: DatabaseSync, id: string): void {
  const row = get<{ id: string; deleted_at: string | null }>(db, 'SELECT id, deleted_at FROM semantics WHERE id = ?', [id]);
  if (row === null) throw new AppError('SEMANTIC_NOT_FOUND', `业务语义不存在：${id}`);
  if (row.deleted_at !== null) return;
  const now = isoNow();
  run(db, 'UPDATE semantics SET deleted_at = ?, version = version + 1, updated_at = ? WHERE id = ?', [now, now, id]);
}

/** 一条用例对某语义的引用（同一用例内可能引用多次） */
export interface SemanticCaseReference {
  caseId: string;
  caseName: string;
  /** 引用该语义的步骤 id（按步骤顺序，去重） */
  stepIds: string[];
  /** 非空 = 该用例已软删（历史引用） */
  deletedAt: string | null;
}

interface CaseStepsRow {
  id: string;
  name: string;
  deleted_at: string | null;
  steps_json: string;
}

/**
 * 引用扫描：遍历 cases.steps_json，找出 action='semantic' 且 semanticId 命中的用例。
 *
 * 实现选择：在 JS 侧解析（而非 SQL json_each），因为 steps_json 可能来自历史版本，
 * safeJsonParse 的容错比 SQLite JSON 函数抛 malformed JSON 更稳；用例量级（人工维护）足够小。
 */
export function findCaseReferencesToSemantic(
  db: DatabaseSync,
  semanticId: string,
  options: { includeDeleted?: boolean } = {},
): SemanticCaseReference[] {
  const includeDeleted = options.includeDeleted === true;
  const rows = all<CaseStepsRow>(
    db,
    'SELECT id, name, deleted_at, steps_json FROM cases ORDER BY created_at ASC, id ASC',
  );
  const references: SemanticCaseReference[] = [];
  for (const row of rows) {
    if (row.deleted_at !== null && !includeDeleted) continue;
    const steps = safeJsonParse<Step[]>(row.steps_json, []);
    const stepIds: string[] = [];
    for (const step of steps) {
      if (step.action !== 'semantic' || step.semanticId !== semanticId) continue;
      if (step.id !== '' && !stepIds.includes(step.id)) stepIds.push(step.id);
    }
    if (stepIds.length === 0) continue;
    references.push({ caseId: row.id, caseName: row.name, stepIds, deletedAt: row.deleted_at });
  }
  return references;
}

/** 引用某语义的「未软删」用例数量（删除前 SEMANTIC_IN_USE 判定的输入） */
export function countCaseReferencesToSemantic(db: DatabaseSync, semanticId: string): number {
  return findCaseReferencesToSemantic(db, semanticId).length;
}

export interface SemanticUsage {
  semanticId: string;
  /** 未软删用例中的引用（会阻止删除） */
  active: SemanticCaseReference[];
  /** 已软删用例中的历史引用（仅信息，不阻止删除） */
  deleted: SemanticCaseReference[];
  /** 未软删用例内的引用步数合计（同一用例多处引用会计多次） */
  activeStepReferences: number;
}

/** 用量汇总（GET /semantics/{id}/usage 的仓储侧数据）：一次遍历同时给出活跃/历史引用 */
export function semanticUsage(db: DatabaseSync, semanticId: string): SemanticUsage {
  const all_ = findCaseReferencesToSemantic(db, semanticId, { includeDeleted: true });
  const active = all_.filter((item) => item.deletedAt === null);
  const deleted = all_.filter((item) => item.deletedAt !== null);
  return {
    semanticId,
    active,
    deleted,
    activeStepReferences: active.reduce((total, item) => total + item.stepIds.length, 0),
  };
}
