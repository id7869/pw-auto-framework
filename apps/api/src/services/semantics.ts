/**
 * 业务语义服务（v5）：语义资源 CRUD、引用用量、试编译（preview）、NL 文本入口。
 *
 * 契约：packages/contracts/src/semantic.ts（最终方案 §5.2/§5.7/§5.8）。
 * 纪律：
 * - 展开（内联）发生在 packages/automation 的编译期；本服务只做资源与门禁；
 * - 删除前必须做引用扫描：仍被未软删用例引用 → 409 SEMANTIC_IN_USE（details 带引用用例）；
 * - NL 文本读写的 targetKind='semantic' 走泛化后的 NlService，行为与用例 NL 同构；
 * - 生成任务（创建/领取/提交/accept/reject/cancel）由 NlGenerationService 的 *ForTarget 承担，
 *   路由直接委派，避免服务之间出现构造环。
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  splitStepIssues,
  validateSteps,
  type CreateSemanticRequest,
  type NlSource,
  type NlSpecPreview,
  type Page,
  type PatchSemanticRequest,
  type Semantic,
  type SemanticListItem,
  type SemanticListQuery,
  type SemanticParam,
  type Step,
} from '@pw-auto/contracts';
import type { EngineHandle } from '../engine.ts';
import { AppError } from '../errors.ts';
import { writeAudit } from '../repositories/audit.ts';
import * as semanticRepo from '../repositories/semantics.ts';
import type { NlService } from './nl.ts';
import { collectSemanticClosure, semanticDraftStatus } from './semantic-closure.ts';

export interface SemanticServiceDeps {
  db: DatabaseSync;
  engine: EngineHandle;
  nl: NlService;
}

export class SemanticService {
  private readonly db: DatabaseSync;
  private readonly engine: EngineHandle;
  private readonly nl: NlService;

  constructor(deps: SemanticServiceDeps) {
    this.db = deps.db;
    this.engine = deps.engine;
    this.nl = deps.nl;
  }

  list(query: SemanticListQuery): Page<SemanticListItem> {
    return semanticRepo.listSemantics(this.db, query);
  }

  get(id: string): Semantic {
    return semanticRepo.requireSemantic(this.db, id);
  }

  /**
   * 未软删语义总数（meta.capabilities.semantics）。
   * 说明：repositories/semantics.ts（t3 已冻结）只提供游标分页、没有 COUNT 入口，
   * 这里按 100/页翻到末尾统计（语义是人工维护资源，量级很小）。
   */
  count(): number {
    let total = 0;
    let cursor: string | null = null;
    for (let page = 0; page < 100; page += 1) {
      const result = semanticRepo.listSemantics(this.db, {
        limit: 100,
        order: 'asc',
        ...(cursor === null ? {} : { cursor }),
      });
      total += result.items.length;
      if (!result.hasMore || result.nextCursor === null) return total;
      cursor = result.nextCursor;
    }
    return total;
  }

  create(input: CreateSemanticRequest, actor: string): Semantic {
    const steps = this.normalizeSteps(input.steps);
    const created = semanticRepo.insertSemantic(this.db, {
      name: input.name,
      description: input.description,
      steps,
      params: input.params,
      ...(input.nl === undefined ? {} : { nl: this.nl.buildInitialRecord(input.nl.text) }),
    });
    writeAudit(this.db, {
      actor,
      action: 'semantic.create',
      target: created.id,
      detail: { name: created.name, stepsCount: created.steps.length, paramsCount: created.params.length },
    });
    return created;
  }

  patch(id: string, expectedVersion: number, patch: PatchSemanticRequest, actor: string): Semantic {
    const current = this.get(id);
    const steps = patch.steps === undefined ? current.steps : this.normalizeSteps(patch.steps);
    const params = patch.params ?? current.params;
    const hasNl = current.nl !== null && current.nl !== undefined;
    // 草稿态规则（与 createSemanticRequestSchema 的 refine 同口径）：清空 steps 且没有 nl → 既不可执行也不可维护
    if (steps.length === 0 && !hasNl) {
      throw new AppError('VALIDATION_FAILED', '业务语义必须至少有 1 个步骤，或保留 nl（草稿态：先写意图，再由 NL 生成 steps）', [
        { path: 'steps', message: '不能清空（当前没有 nl 承载意图）' },
      ]);
    }
    const updated = semanticRepo.updateSemantic(this.db, id, expectedVersion, { ...patch, steps, params });
    writeAudit(this.db, {
      actor,
      action: 'semantic.update',
      target: id,
      detail: { version: updated.version, fields: Object.keys(patch) },
    });
    return updated;
  }

  /** 软删除：仍被未软删用例引用 → 409 SEMANTIC_IN_USE（details 列出引用用例，便于前端提示） */
  remove(id: string, actor: string): void {
    this.get(id);
    const usage = semanticRepo.semanticUsage(this.db, id);
    if (usage.active.length > 0) {
      throw new AppError(
        'SEMANTIC_IN_USE',
        `业务语义仍被 ${usage.active.length} 个用例引用，无法删除：${usage.active.map((item) => item.caseName).join('、')}`,
        usage.active.map((item) => ({
          path: `cases[${item.caseId}]`,
          message: `用例「${item.caseName}」引用了该语义（步骤：${item.stepIds.join(', ')}）`,
        })),
      );
    }
    semanticRepo.softDeleteSemantic(this.db, id);
    writeAudit(this.db, { actor, action: 'semantic.delete', target: id });
  }

  /** 引用用量（GET /semantics/{id}/usage）：活跃引用 + 已软删用例的历史引用 */
  usage(id: string): ReturnType<typeof semanticRepo.semanticUsage> {
    this.get(id);
    return semanticRepo.semanticUsage(this.db, id);
  }

  /**
   * 试编译（POST /semantics/{id}/preview）：不改库、不落盘，复用官方 compile。
   * 用一个「只调用该语义的探针用例」编译，闭包与运行期完全一致；
   * 探针实参用占位空串（预览只验证可编译性，真实取值由调用点提供）。
   */
  async preview(id: string): Promise<NlSpecPreview> {
    const semantic = this.get(id);
    if (!this.engine.engine) {
      throw new AppError('NOT_IMPLEMENTED', this.engine.reason ?? '执行引擎不可用，无法试编译业务语义');
    }
    const args: Record<string, string> = {};
    for (const param of semantic.params) args[param.name] = param.defaultValue ?? '';
    const probe: Step = {
      id: 'st_semantic_preview',
      action: 'semantic',
      label: `试编译 ${semantic.name}`,
      semanticId: semantic.id,
      ...(Object.keys(args).length === 0 ? {} : { args }),
    };
    const semantics = collectSemanticClosure(this.db, [probe]);
    const result = await this.engine.engine.compile({
      caseSnapshot: {
        caseId: `semantic:${semantic.id}`,
        name: semantic.name,
        mode: 'steps',
        steps: [probe],
        code: null,
        tags: [],
        semantics,
      },
    });
    const warnings = [
      ...result.errors.map((issue) => `官方编译校验：${issue.message}`),
      ...result.warnings.map((warning) => warning.message),
    ];
    return { text: result.specSource ?? '', stepsCount: result.stepsCount, rowsCount: result.rowsCount, warnings };
  }

  // ── NL 文本入口（与用例 NL 同构；读写走 NlService 的 targetKind 泛化实现）──────

  getNl(id: string): NlSource {
    this.get(id);
    return this.nl.getForTarget('semantic', id);
  }

  putNl(id: string, text: string, actor: string): NlSource {
    this.get(id);
    return this.nl.putForTarget('semantic', id, text, actor);
  }

  removeNl(id: string, actor: string): void {
    this.get(id);
    this.nl.removeForTarget('semantic', id, actor);
  }

  /** 供路由/其它服务判断：语义当前是否可被引用（草稿态返回原因，便于给出可读错误） */
  draftStatus(id: string): 'draft' | 'generating' | 'invalid' | null {
    return semanticDraftStatus(this.get(id));
  }

  /** 步骤级校验（与用例同口径：target/URL/args 键等 INVALID_STEP） */
  private normalizeSteps(steps: Step[]): Step[] {
    const split = splitStepIssues(validateSteps(steps));
    if (split.errors.length > 0) {
      throw new AppError(
        'INVALID_STEP',
        split.errors[0]?.message ?? '步骤校验失败',
        split.errors.map((issue) => ({ path: issue.path, message: issue.message })),
      );
    }
    return steps;
  }
}

export type { SemanticParam };
