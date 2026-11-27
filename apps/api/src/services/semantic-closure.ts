/**
 * 业务语义闭包与门禁（v5）：API 侧唯一的「语义 → 可执行上下文」解析实现。
 *
 * 三处用途（行为必须一致，因此集中在这里，而不是散落在各 service）：
 * 1) 快照：validate / specPreview / 建 run 时把闭包（含递归依赖）写进 caseSnapshot.semantics；
 * 2) 门禁：草稿态（steps 为空或 nl 处于 draft/generating/invalid）语义被引用 → 422 NL_NOT_GENERATED；
 * 3) 影响面：语义 accept 前静态扫描引用用例的实参（缺键/多键），破坏性变更需 force。
 *
 * 纪律：
 * - 只读仓储（不写库）；不引入 Playwright；错误码与编译期（packages/automation）同名同义；
 * - 展开深度/步骤数与 SEMANTIC_LIMITS 对齐（3 / 500），避免组合爆炸在 API 侧就被挡住。
 */

import type { DatabaseSync } from 'node:sqlite';
import type { SemanticSnapshot } from '@pw-auto/automation';
import {
  SEMANTIC_LIMITS,
  collectStepVariables,
  type Semantic,
  type SemanticParam,
  type Step,
} from '@pw-auto/contracts';
import { AppError } from '../errors.ts';
import * as caseRepo from '../repositories/cases.ts';
import * as semanticRepo from '../repositories/semantics.ts';

/** 与包级limits 对齐（这里显式取常量，避免两处写死不同数字） */
const MAX_DEPTH = SEMANTIC_LIMITS.maxDepth;
const MAX_EXPANDED_STEPS = SEMANTIC_LIMITS.maxExpandedSteps;

/** 语义读取缓存（同一请求内同一语义只查一次库；null = 不存在，也缓存避免反复查） */
class SemanticLookup {
  private readonly cache = new Map<string, Semantic | null>();
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(id: string): Semantic | null {
    if (this.cache.has(id)) return this.cache.get(id) ?? null;
    const found = semanticRepo.getSemanticById(this.db, id);
    this.cache.set(id, found);
    return found;
  }

  require(id: string, stepId: string): Semantic {
    const found = this.get(id);
    if (found === null) {
      throw new AppError('SEMANTIC_NOT_FOUND', `业务语义不存在或已删除：${id}`, [
        { path: `steps[${stepId}].semanticId`, message: '引用的业务语义不存在（或其已被删除）' },
      ]);
    }
    return found;
  }
}

/** 草稿态判定：无步骤 → draft；有步骤但 NL 处于 draft/generating/invalid → 该状态；可运行 → null */
export function semanticDraftStatus(semantic: Semantic): 'draft' | 'generating' | 'invalid' | null {
  if (semantic.steps.length === 0) return 'draft';
  const status = semantic.nl?.status;
  if (status === 'draft' || status === 'generating' || status === 'invalid') return status;
  return null;
}

/** 草稿门禁：不可编译的语义被引用 → 422 NL_NOT_GENERATED（与用例 NL 门禁同一错误码） */
function assertRunnable(semantic: Semantic, path: string): void {
  const status = semanticDraftStatus(semantic);
  if (status === null) return;
  const message =
    status === 'generating'
      ? `业务语义「${semantic.name}」正在生成中（${semantic.id}），尚不可被引用；请等待生成任务 accept`
      : status === 'invalid'
        ? `业务语义「${semantic.name}」上次生成失败（invalid，${semantic.id}），请重新生成或人工补齐步骤`
        : `业务语义「${semantic.name}」仍是草稿态（${semantic.id}），请先完成生成并 accept，再被用例/其它语义引用`;
  throw new AppError('NL_NOT_GENERATED', message, [{ path, message: '引用了草稿态业务语义' }]);
}

/** 调用点实参完整性：必填（required=true 且无默认值）参数必须有实参 */
function assertArgsComplete(semantic: Semantic, step: Step, stepIndex: number): void {
  const args = step.args ?? {};
  const missing = semantic.params
    .filter((param) => param.required === true && param.defaultValue === undefined)
    .filter((param) => typeof args[param.name] !== 'string')
    .map((param) => param.name);
  if (missing.length === 0) return;
  throw new AppError(
    'SEMANTIC_PARAM_MISSING',
    `调用业务语义「${semantic.name}」缺少必填实参：${missing.join('、')}（第 ${stepIndex + 1} 步）`,
    missing.map((name) => ({
      path: `steps[${stepIndex}].args.${name}`,
      message: `缺少业务语义「${semantic.name}」的必填参数 ${name}`,
    })),
  );
}

function paramSnapshots(params: readonly SemanticParam[]): NonNullable<SemanticSnapshot['params']> {
  return params.map((param) => ({
    name: param.name,
    ...(param.description === '' ? {} : { description: param.description }),
    // 显式写布尔值：编译期按 required 判定缺参，不依赖契约默认值
    required: param.required === true,
    ...(param.defaultValue === undefined ? {} : { defaultValue: param.defaultValue }),
  }));
}

function toSnapshot(semantic: Semantic): SemanticSnapshot {
  return {
    id: semantic.id,
    name: semantic.name,
    version: semantic.version,
    params: paramSnapshots(semantic.params),
    steps: semantic.steps,
  };
}

export interface SemanticClosureOptions {
  /** 草稿门禁（默认开）：被引用语义不可编译 → 422 NL_NOT_GENERATED */
  gate?: boolean;
  /** 实参完整性（默认开）：缺必填实参 → 422 SEMANTIC_PARAM_MISSING */
  checkArgs?: boolean;
}

/**
 * 收集语义闭包（含递归依赖，按引用顺序去重）。
 *
 * 错误顺序：不存在（404）→ 草稿（422）→ 缺实参（422）→ 环（422）→ 超深（422）→ 展开超限（422）。
 * 与编译期（packages/automation）保持同一优先级，保证 validate / preview / run 三处口径一致。
 */
export function collectSemanticClosure(
  db: DatabaseSync,
  steps: readonly Step[],
  options: SemanticClosureOptions = {},
): SemanticSnapshot[] {
  const gate = options.gate !== false;
  const checkArgs = options.checkArgs !== false;
  const lookup = new SemanticLookup(db);
  const snapshots = new Map<string, SemanticSnapshot>();
  const stack: string[] = [];
  let expandedSteps = 0;

  const walk = (currentSteps: readonly Step[], depth: number): void => {
    currentSteps.forEach((step, index) => {
      if (step.action !== 'semantic' || step.semanticId === undefined) return;
      const semantic = lookup.require(step.semanticId, step.id);
      if (gate) assertRunnable(semantic, `steps[${index}].semanticId`);
      if (checkArgs) assertArgsComplete(semantic, step, index);
      if (stack.includes(semantic.id)) {
        throw new AppError('SEMANTIC_CYCLE', `业务语义存在循环引用：${[...stack, semantic.id].join(' → ')}`, [
          { path: `steps[${index}].semanticId`, message: '循环引用会在编译期内联时无限展开，必须打断' },
        ]);
      }
      if (depth > MAX_DEPTH) {
        throw new AppError(
          'SEMANTIC_DEPTH_EXCEEDED',
          `业务语义嵌套超过 ${MAX_DEPTH} 层：${[...stack, semantic.id].join(' → ')}`,
          [{ path: `steps[${index}].semanticId`, message: `嵌套深度上限 ${MAX_DEPTH}` }],
        );
      }
      expandedSteps += semantic.steps.length;
      if (expandedSteps > MAX_EXPANDED_STEPS) {
        throw new AppError(
          'SEMANTIC_EXPANSION_LIMIT',
          `业务语义展开后的原子步骤超过上限 ${MAX_EXPANDED_STEPS}（当前至少 ${expandedSteps}），请拆分复用粒度`,
          [{ path: `steps[${index}].semanticId`, message: `展开步骤上限 ${MAX_EXPANDED_STEPS}` }],
        );
      }
      stack.push(semantic.id);
      walk(semantic.steps, depth + 1);
      stack.pop();
      if (!snapshots.has(semantic.id)) snapshots.set(semantic.id, toSnapshot(semantic));
    });
  };

  walk(steps, 1);
  return [...snapshots.values()];
}

/**
 * 保存用例门禁：引用的语义必须存在且可编译（草稿态拦截）；实参完整性留到 validate/run。
 * 与 collectSemanticClosure 共用实现，避免「保存能过、运行才炸」的口径分叉。
 */
export function assertSemanticRefsRunnable(db: DatabaseSync, steps: readonly Step[]): void {
  collectSemanticClosure(db, steps, { gate: true, checkArgs: false });
}

/**
 * 登录态归属推断用：把 semantic 步骤就地展开为扁平步骤序列（容错版）。
 *
 * 与 collectSemanticClosure 的差别：缺失/草稿/超深一律跳过而不是抛错——
 * inferSystemId 只是「推断」，不能因为某个语义不可用而让建 run 的登录态预检改变语义。
 */
export function expandSemanticStepsForHost(db: DatabaseSync, steps: unknown, level = 0): Step[] {
  const lookup = new SemanticLookup(db);
  const out: Step[] = [];

  const walk = (current: unknown, depth: number): void => {
    if (!Array.isArray(current)) return;
    for (const raw of current) {
      if (raw === null || typeof raw !== 'object') continue;
      const step = raw as Step;
      if (step.action === 'semantic' && typeof step.semanticId === 'string' && step.semanticId !== '') {
        if (depth >= MAX_DEPTH) continue;
        const semantic = lookup.get(step.semanticId);
        if (semantic === null) continue;
        walk(semantic.steps, depth + 1);
        continue;
      }
      out.push(step);
    }
  };

  walk(steps, level);
  return out;
}

/** 语义告警（非阻断）：目前只有「NL 文本已过期」一种，用于 validate 与运行诊断 */
export interface SemanticWarning {
  code: 'SEMANTIC_STALE';
  message: string;
  stepId?: string;
}

/**
 * 收集「被引用语义的 NL 已过期（stale）」告警（含递归依赖，按语义去重）。
 *
 * 与 collectSemanticClosure 的分工：
 * - 缺失/草稿/环/超深/超限 → 由闭包门禁抛错（422/404）；
 * - stale 只告警不阻断：语义仍可用「上次 accept 的步骤」运行，但必须让调用方看到「跑的是旧步骤」。
 * 容错遍历：引用缺失时跳过（不在这里重复报错），环由深度上限截断。
 */
export function collectSemanticWarnings(db: DatabaseSync, steps: readonly Step[]): SemanticWarning[] {
  const lookup = new SemanticLookup(db);
  const seen = new Set<string>();
  const warnings: SemanticWarning[] = [];

  const walk = (current: readonly Step[], depth: number, hostStepId: string | undefined): void => {
    if (depth > MAX_DEPTH) return;
    for (const step of current) {
      if (step.action !== 'semantic' || step.semanticId === undefined) continue;
      const semantic = lookup.get(step.semanticId);
      if (semantic === null) continue;
      if (!seen.has(semantic.id)) {
        seen.add(semantic.id);
        if (semantic.nl?.status === 'stale') {
          warnings.push({
            code: 'SEMANTIC_STALE',
            message: `业务语义「${semantic.name}」的 NL 文本已修改但未重新生成，本次使用上次 accept 的步骤`,
            ...(hostStepId === undefined ? {} : { stepId: hostStepId }),
          });
        }
      }
      walk(semantic.steps, depth + 1, step.id);
    }
  };

  walk(steps, 1, undefined);
  return warnings;
}

/**
 * 语义 accept 的参数派生：把生成步骤里出现的 {{变量}} 全部升级为「必填形参」。
 *
 * 说明：语义内部 {{x}} 只认形参（编译期口径），因此生成步骤里出现的变量就是该语义的入参契约；
 * required 必须**显式写 true**——契约 semanticParamSchema 的 required 默认是 false，
 * 依赖默认值会让「必填」在序列化后丢失。
 * 同名旧参数保留 description/defaultValue（不丢人工补充的说明与默认值）。
 */
export function deriveSemanticParams(steps: readonly Step[], currentParams: readonly SemanticParam[]): SemanticParam[] {
  const existing = new Map(currentParams.map((param) => [param.name, param]));
  const names: string[] = [];
  for (const step of steps) {
    for (const name of collectStepVariables(step)) {
      if (!names.includes(name)) names.push(name);
    }
  }
  return names.map((name) => {
    const prior = existing.get(name);
    return {
      name,
      description: prior?.description ?? '由生成步骤自动派生',
      required: true,
      ...(prior?.defaultValue === undefined ? {} : { defaultValue: prior.defaultValue }),
    };
  });
}

/** 参数契约的规范化序列化（用于「参数是否变化」的稳定比较） */
export function canonicalSemanticParams(params: readonly SemanticParam[]): string {
  return JSON.stringify(
    [...params]
      .map((param) => ({
        name: param.name,
        description: param.description ?? '',
        required: param.required === true,
        defaultValue: param.defaultValue ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
}

/** 一条影响面记录：某用例的某个语义调用点在参数契约变更后会失配 */
export interface SemanticImpactItem {
  caseId: string;
  caseName: string;
  stepId: string;
  /** 新契约要求但调用点未提供的必填实参 */
  missing: string[];
  /** 调用点提供了但新契约已不存在的实参 */
  extra: string[];
}

/**
 * 影响面静态扫描：找出所有「未软删用例」中引用该语义的调用点，按新参数契约判定缺键/多键。
 * 只扫直接引用（cases.steps_json 的 semantic 步骤）；嵌套语义的间接影响由编译期兜底。
 */
export function scanSemanticImpact(
  db: DatabaseSync,
  semanticId: string,
  nextParams: readonly SemanticParam[],
): SemanticImpactItem[] {
  const references = semanticRepo.findCaseReferencesToSemantic(db, semanticId);
  const paramNames = new Set(nextParams.map((param) => param.name));
  const requiredNames = nextParams
    .filter((param) => param.required === true && param.defaultValue === undefined)
    .map((param) => param.name);
  const impact: SemanticImpactItem[] = [];
  for (const reference of references) {
    const found = caseRepo.getCaseById(db, reference.caseId);
    if (found === null) continue;
    for (const step of found.steps) {
      if (step.action !== 'semantic' || step.semanticId !== semanticId) continue;
      const args = step.args ?? {};
      const missing = requiredNames.filter((name) => typeof args[name] !== 'string');
      const extra = Object.keys(args).filter((name) => !paramNames.has(name));
      if (missing.length > 0 || extra.length > 0) {
        impact.push({ caseId: found.id, caseName: found.name, stepId: step.id, missing, extra });
      }
    }
  }
  return impact;
}
