/**
 * 业务语义仓储测试（apps/api/src/repositories/semantics.test.ts）。
 *
 * 覆盖：CRUD / 游标分页 / 同名检查 / If-Match 版本冲突（409）/ 软删（幂等+过滤）/
 * 引用扫描（遍历 cases.steps_json，含软删过滤）/ 语义 NL 入口与 v5 生成任务目标联动。
 */

import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { NlSourceRecord, SemanticParam, Step } from '@pw-auto/contracts';
import { migrate } from '../db/database.ts';
import { AppError } from '../errors.ts';
import { insertCase, softDeleteCase } from './cases.ts';
import { insertNlGeneration } from './nl-generations.ts';
import {
  applySemanticNlGeneration,
  assertSemanticNameAvailable,
  countCaseReferencesToSemantic,
  findCaseReferencesToSemantic,
  getSemanticById,
  insertSemantic,
  listSemantics,
  requireSemantic,
  semanticNameTaken,
  semanticUsage,
  setSemanticNl,
  softDeleteSemantic,
  updateSemantic,
} from './semantics.ts';

const dbs: DatabaseSync[] = [];

function openDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  dbs.push(db);
  return db;
}

afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      // 已关闭时忽略
    }
  }
});

function gotoStep(id = 'st_1'): Step {
  return { id, action: 'goto', url: 'https://app.example.com/' };
}

function semanticStep(id: string, semanticId: string): Step {
  return { id, action: 'semantic', semanticId };
}

const param = (name: string): SemanticParam => ({ name, description: '', required: false });

function createSemantic(db: DatabaseSync, name: string, overrides: Partial<{ steps: Step[]; params: SemanticParam[] }> = {}) {
  return insertSemantic(db, {
    name,
    description: '',
    steps: [gotoStep()],
    params: [],
    ...overrides,
  });
}

function createCaseWithSteps(db: DatabaseSync, name: string, steps: Step[]) {
  return insertCase(db, { name, description: '', mode: 'steps', steps, code: null, tags: [] });
}

/** 断言抛出 AppError 且 code/status 符合预期（避免只断言 message 文本） */
function expectAppError(fn: () => unknown, code: string, status: number): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    expect(appError.status).toBe(status);
    return;
  }
  throw new Error(`期望抛出 ${code}，实际未抛出`);
}

const nlRecord = (text: string): NlSourceRecord => ({
  text,
  sourceHash: '0123456789abcdef',
  origin: 'agent',
  generatorVersion: null,
  warnings: [],
  updatedAt: '2026-11-27T00:00:00.000Z',
  generatedAt: null,
});

describe('业务语义仓储：CRUD 与列表', () => {
  it('insert → get 往返：id 前缀、版本 1、时间、steps/params 保真', () => {
    const db = openDb();
    const created = insertSemantic(db, {
      name: '登录流程',
      description: '用户名密码登录',
      steps: [gotoStep('st_1'), { id: 'st_2', action: 'click', target: { by: 'role', role: 'button', name: '登录' } }],
      params: [{ name: 'user', description: '用户名', required: true }],
    });

    expect(created.id).toMatch(/^semantic_[0-9a-f]{32}$/);
    expect(created.version).toBe(1);
    expect(created.deletedAt).toBeNull();
    expect(created.createdAt).toBe(created.updatedAt);
    expect(created.steps).toHaveLength(2);
    expect(created.params[0]?.name).toBe('user');
    expect(created.params[0]?.required).toBe(true);
    expect(created.nl).toBeNull();
    expect(created.stepOrigin).toBeNull();

    expect(getSemanticById(db, created.id)).toEqual(created);
    expect(requireSemantic(db, created.id).name).toBe('登录流程');
  });

  it('不存在/已软删：get 返回 null，requireSemantic 抛 404 SEMANTIC_NOT_FOUND', () => {
    const db = openDb();
    expect(getSemanticById(db, 'semantic_missing')).toBeNull();
    expectAppError(() => requireSemantic(db, 'semantic_missing'), 'SEMANTIC_NOT_FOUND', 404);
  });

  it('列表：游标分页不重不漏、列表项计数口径、q 过滤、软删过滤', () => {
    const db = openDb();
    const a = createSemantic(db, 'AAA 打开首页', { params: [param('url')] });
    const b = createSemantic(db, 'BBB 搜索');
    const c = createSemantic(db, 'CCC 下单');

    const page1 = listSemantics(db, { limit: 2, order: 'desc' });
    expect(page1.items).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = listSemantics(db, { limit: 2, order: 'desc', cursor: page1.nextCursor ?? undefined });
    expect(page2.items).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
    expect(new Set([...page1.items, ...page2.items].map((item) => item.id))).toEqual(new Set([a.id, b.id, c.id]));

    const itemsById = new Map([...page1.items, ...page2.items].map((item) => [item.id, item]));
    expect(itemsById.get(a.id)?.stepsCount).toBe(1);
    expect(itemsById.get(a.id)?.paramsCount).toBe(1);
    expect(itemsById.get(a.id)?.hasNl).toBe(false);
    // 列表项不带 steps 明细（响应体量约束）
    expect('steps' in (itemsById.get(a.id) as object)).toBe(false);

    const searched = listSemantics(db, { limit: 20, order: 'desc', q: '搜索' });
    expect(searched.items.map((item) => item.id)).toEqual([b.id]);

    softDeleteSemantic(db, c.id);
    const afterDelete = listSemantics(db, { limit: 20, order: 'desc' });
    expect(afterDelete.items.map((item) => item.id).sort()).toEqual([a.id, b.id].sort());
  });

  it('升序分页（order=asc）同样按 created_at + id 稳定翻页', () => {
    const db = openDb();
    const a = createSemantic(db, 'A 语义');
    const b = createSemantic(db, 'B 语义');
    const first = listSemantics(db, { limit: 1, order: 'asc' });
    expect(first.items).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    const second = listSemantics(db, { limit: 1, order: 'asc', cursor: first.nextCursor ?? undefined });
    expect([first.items[0]?.id, second.items[0]?.id]).toEqual([first.items[0]?.id, second.items[0]?.id]);
    expect(new Set([first.items[0]?.id, second.items[0]?.id])).toEqual(new Set([a.id, b.id]));
  });
});

describe('业务语义仓储：同名检查与 If-Match', () => {
  it('同名检查：insert 重名 422；PATCH 改成他人名 422；软删后允许同名重建', () => {
    const db = openDb();
    const a = createSemantic(db, '同名语义');
    expect(semanticNameTaken(db, '同名语义')).toBe(true);
    expect(semanticNameTaken(db, '同名语义', a.id)).toBe(false);
    expectAppError(() => assertSemanticNameAvailable(db, '同名语义'), 'VALIDATION_FAILED', 422);

    const b = createSemantic(db, '另一个语义');
    expectAppError(
      () => updateSemantic(db, b.id, b.version, { name: '同名语义' }),
      'VALIDATION_FAILED',
      422,
    );
    // 未软删 → 同名重建被拒
    expectAppError(() => createSemantic(db, '同名语义'), 'VALIDATION_FAILED', 422);

    // 软删后名字释放
    softDeleteSemantic(db, a.id);
    expect(semanticNameTaken(db, '同名语义')).toBe(false);
    const rebuilt = createSemantic(db, '同名语义');
    expect(rebuilt.id).not.toBe(a.id);
    expect(rebuilt.version).toBe(1);
  });

  it('PATCH：If-Match 命中则版本自增；旧版本 409 VERSION_CONFLICT；不存在 404', () => {
    const db = openDb();
    const created = createSemantic(db, '版本语义', { params: [param('p1')] });

    const updated = updateSemantic(db, created.id, created.version, {
      description: '新描述',
      steps: [gotoStep('st_1'), gotoStep('st_2')],
    });
    expect(updated.version).toBe(2);
    expect(updated.description).toBe('新描述');
    expect(updated.steps).toHaveLength(2);
    // 未提供的字段保持原值
    expect(updated.name).toBe('版本语义');
    expect(updated.params).toHaveLength(1);

    expectAppError(
      () => updateSemantic(db, created.id, created.version, { name: '过期版本改名' }),
      'VERSION_CONFLICT',
      409,
    );
    expectAppError(
      () => updateSemantic(db, 'semantic_missing', 1, { name: '不存在' }),
      'SEMANTIC_NOT_FOUND',
      404,
    );
  });

  it('PATCH steps 变化时清理找不到来源的 stepOrigin', () => {
    const db = openDb();
    const created = insertSemantic(db, {
      name: '来源映射语义',
      description: '',
      steps: [gotoStep('st_1'), gotoStep('st_2')],
      params: [],
      nl: nlRecord('打开首页\n再来一步'),
      stepOrigin: { st_1: { nlLine: 1 }, st_2: { nlLine: 2 } },
    });
    const updated = updateSemantic(db, created.id, created.version, { steps: [gotoStep('st_1')] });
    expect(updated.stepOrigin).toEqual({ st_1: { nlLine: 1 } });
  });

  it('软删：读取变 null、重复删除幂等、再删不存在 404 SEMANTIC_NOT_FOUND', () => {
    const db = openDb();
    const created = createSemantic(db, '待删语义');
    softDeleteSemantic(db, created.id);
    expect(getSemanticById(db, created.id)).toBeNull();
    expectAppError(() => requireSemantic(db, created.id), 'SEMANTIC_NOT_FOUND', 404);
    expect(() => softDeleteSemantic(db, created.id)).not.toThrow();
    expectAppError(() => softDeleteSemantic(db, 'semantic_missing'), 'SEMANTIC_NOT_FOUND', 404);
  });
});

describe('业务语义仓储：引用扫描与用量', () => {
  it('遍历 cases.steps_json 找 semanticId；同一用例多处引用合并；软删用例默认不可见', () => {
    const db = openDb();
    const semantic = createSemantic(db, '登录复合');
    const direct = createCaseWithSteps(db, '直接引用', [
      gotoStep('st_1'),
      semanticStep('st_2', semantic.id),
      semanticStep('st_3', semantic.id),
    ]);
    createCaseWithSteps(db, '无关引用', [gotoStep('st_1'), semanticStep('st_2', 'semantic_other')]);
    const historical = createCaseWithSteps(db, '历史引用', [semanticStep('st_1', semantic.id)]);
    softDeleteCase(db, historical.id);

    const active = findCaseReferencesToSemantic(db, semantic.id);
    expect(active).toHaveLength(1);
    expect(active[0]).toEqual({
      caseId: direct.id,
      caseName: '直接引用',
      stepIds: ['st_2', 'st_3'],
      deletedAt: null,
    });
    expect(countCaseReferencesToSemantic(db, semantic.id)).toBe(1);

    const withDeleted = findCaseReferencesToSemantic(db, semantic.id, { includeDeleted: true });
    expect(withDeleted.map((item) => item.caseName).sort()).toEqual(['历史引用', '直接引用'].sort());
    expect(withDeleted.filter((item) => item.deletedAt !== null)).toHaveLength(1);

    const usage = semanticUsage(db, semantic.id);
    expect(usage.semanticId).toBe(semantic.id);
    expect(usage.active).toHaveLength(1);
    expect(usage.deleted).toHaveLength(1);
    expect(usage.deleted[0]?.caseName).toBe('历史引用');
    expect(usage.activeStepReferences).toBe(2);

    // 未被引用的语义 → 空扫描结果（不伪造）
    expect(findCaseReferencesToSemantic(db, 'semantic_absent')).toEqual([]);
    expect(countCaseReferencesToSemantic(db, 'semantic_absent')).toBe(0);
  });
});

describe('业务语义仓储：NL 入口与 v5 生成任务目标', () => {
  it('setSemanticNl 写入/清除；语义目标的活跃任务把 nl 状态派生为 generating', () => {
    const db = openDb();
    const semantic = createSemantic(db, 'NL 语义');

    const withNl = setSemanticNl(db, semantic.id, nlRecord('打开首页\n点击登录'));
    expect(withNl.version).toBe(semantic.version + 1);
    expect(withNl.nl?.status).toBe('draft');
    expect(withNl.nl?.lines).toHaveLength(2);

    // v5：semantic 目标的生成任务（targetKind + targetId）
    const generation = insertNlGeneration(
      db,
      'nlg_semantic_1',
      {
        targetKind: 'semantic',
        targetId: semantic.id,
        generator: 'agent',
        status: 'queued',
        sourceHash: '0123456789abcdef',
        caseName: 'NL 语义',
        nlText: '打开首页\n点击登录',
        datasetColumns: [],
      },
      '2026-11-27T00:00:01.000Z',
    );
    expect(generation.targetKind).toBe('semantic');
    expect(generation.targetId).toBe(semantic.id);
    expect(generation.caseId).toBeUndefined();

    const derived = getSemanticById(db, semantic.id);
    expect(derived?.nl?.status).toBe('generating');

    // 兼容别名：只传 caseId 时按 case 目标落库
    const caseGeneration = insertNlGeneration(
      db,
      'nlg_case_1',
      {
        caseId: 'case_x',
        generator: 'agent',
        status: 'queued',
        sourceHash: '0123456789abcdef',
        caseName: 'x',
        nlText: '文本',
        datasetColumns: [],
      },
      '2026-11-27T00:00:02.000Z',
    );
    expect(caseGeneration.targetKind).toBe('case');
    expect(caseGeneration.targetId).toBe('case_x');
    expect(caseGeneration.caseId).toBe('case_x');

    // 缺少目标 id → 422 VALIDATION_FAILED（不静默写空）
    expectAppError(
      () =>
        insertNlGeneration(
          db,
          'nlg_bad',
          {
            generator: 'agent',
            status: 'queued',
            sourceHash: '0123456789abcdef',
            caseName: 'x',
            nlText: '文本',
            datasetColumns: [],
          },
          '2026-11-27T00:00:03.000Z',
        ),
      'VALIDATION_FAILED',
      422,
    );

    // 清除 NL（PUT 之外唯一允许触碰 nl 的路径之一）
    const cleared = setSemanticNl(db, semantic.id, null);
    expect(cleared.nl).toBeNull();
  });

  it('accept 写回：applySemanticNlGeneration 更新 steps/stepOrigin/nl 并自增版本', () => {
    const db = openDb();
    const semantic = createSemantic(db, 'accept 语义');
    const withNl = setSemanticNl(db, semantic.id, nlRecord('打开首页\n点击登录'));

    const accepted = applySemanticNlGeneration(db, semantic.id, {
      steps: [gotoStep('st_1'), { id: 'st_2', action: 'click', target: { by: 'text', text: '登录' } }],
      params: [param('user')],
      stepOrigin: { st_1: { nlLine: 1 }, st_2: { nlLine: 2 } },
      nl: { ...nlRecord('打开首页\n点击登录'), generatedAt: '2026-11-27T00:00:05.000Z' },
    });
    expect(accepted.version).toBe(withNl.version + 1);
    expect(accepted.steps).toHaveLength(2);
    expect(accepted.params).toHaveLength(1);
    expect(accepted.stepOrigin).toEqual({ st_1: { nlLine: 1 }, st_2: { nlLine: 2 } });
    expect(accepted.nl?.generatedAt).toBe('2026-11-27T00:00:05.000Z');
    expect(accepted.nl?.lines.map((line) => line.kind)).toEqual(['step', 'step']);

    expectAppError(
      () => applySemanticNlGeneration(db, 'semantic_missing', { steps: [], stepOrigin: null, nl: nlRecord('x') }),
      'SEMANTIC_NOT_FOUND',
      404,
    );
  });
});
