/**
 * 用例服务：两种模式（结构化步骤 / 原始 Playwright Test 代码）的校验与 CRUD。
 * 契约：docs/api-contract.md §2。
 *
 * 纪律：
 * - 步骤只做**语义校验**，编译成 .spec.ts 由 packages/automation 负责；
 * - 模式与字段必须自洽（steps 模式禁止 code，code 模式禁止 steps），否则 422；
 * - PATCH 必须带 If-Match 版本号，版本不符 409 VERSION_CONFLICT。
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  caseConfigSchema,
  splitStepIssues,
  validateStepColumns,
  validateSteps,
  type Case,
  type CaseConfig,
  type CaseListQuery,
  type CaseListItem,
  type CaseMode,
  type CreateCaseRequest,
  type Page,
  type PatchCaseRequest,
  type RowData,
  type Step,
  type StepIssue,
  type LocatorLintMode,
  type ValidateCaseResponse,
  RUN_VALIDATE_DEFAULTS,
  resolveLocatorLint,
} from '@pw-auto/contracts';
import type { EngineHandle } from '../engine.ts';
import { AppError } from '../errors.ts';
import * as caseRepo from '../repositories/cases.ts';
import * as datasetRepo from '../repositories/datasets.ts';
import { writeAudit } from '../repositories/audit.ts';
import type { NlService } from './nl.ts';
import { ResolveCheckCache } from './resolve-cache.ts';
import { UNAVAILABLE_PROBE, runResolveCheck, targetUrlOf, type ResolveProbe } from './resolve-check.ts';
import { lintLocatorSteps, locatorLintWarnings } from './locator-lint.ts';
import { assertSemanticRefsRunnable, collectSemanticClosure, collectSemanticWarnings } from './semantic-closure.ts';
import { isoNow, jsonText, sha256Hex } from '../utils.ts';

export interface CaseServiceDeps {
  db: DatabaseSync;
  engine: EngineHandle;
  /** NL 门禁（无 nl 的旧用例完全不受影响） */
  nl: NlService;
  /**
   * v3：定位预检探针（plan §4.1）。缺省 = 不可用探针（预检跳过、不产诊断、不阻断）；
   * 生产装配由容器按环境注入，单测注入 FakeProbe。
   */
  resolveProbe?: ResolveProbe;
  /** 定位预检结果缓存（缺省新建；TTL 10 分钟，见 ResolveCheckCache） */
  resolveCache?: ResolveCheckCache;
  // 注意：case.config 不设「非受信配置」门禁 —— use / projects 属于普通官方测试配置
  // （键受 contracts 的 CASE_CONFIG_USE_KEYS 白名单约束，值只允许标量/字符串数组），默认即可用。
  // PW_ENABLE_UNTRUSTED_CONFIG 只作用于 run 级 webServer / globalSetup / globalTeardown（见 config.ts）。
}

export interface CaseWriteInput {
  name: string;
  description: string;
  mode: CaseMode;
  steps: Step[];
  code: string | null;
  tags: string[];
  /** v2：用例级原生配置（已归一：null = 未配置） */
  config: CaseConfig | null;
}

/**
 * v2：用例级原生配置的**服务端统一校验点**（create / patch 共用）。
 *
 * - 结构由 contracts 的 caseConfigSchema 严格校验（未声明的键、越界枚举一律 422）；
 * - `use` / `projects` 属于普通官方测试配置（键受 CASE_CONFIG_USE_KEYS 白名单约束，
 *   值只允许标量/字符串数组），**默认即可用**，不受 PW_ENABLE_UNTRUSTED_CONFIG 影响；
 *   该开关只覆盖 run 级 webServer / globalSetup / globalTeardown（宿主进程权限）；
 * - 空对象归一为 null（= 不覆盖任何配置，编译产物与 v1 逐字节一致）。
 */
export function normalizeCaseConfig(config: unknown): CaseConfig | null {
  if (config === undefined || config === null) return null;
  const parsed = caseConfigSchema.safeParse(config);
  if (!parsed.success) {
    throw new AppError(
      'VALIDATION_FAILED',
      '用例配置（config）不合法',
      parsed.error.issues.map((issue) => ({
        path: `config.${issue.path.map((part) => String(part)).join('.')}`,
        message: issue.message,
      })),
    );
  }
  return Object.keys(parsed.data).length === 0 ? null : parsed.data;
}

/**
 * v3：把顶层 serial 收口进 config.serial（唯一存储位）。
 * 为什么合并：cases 表没有 serial 列，config_json 是唯一持久位；合并后
 * resolveCaseSerial({ config }) 与编译器 / 运行门禁读到的口径完全一致，
 * 避免出现「请求里写了 serial、库里却没生效」这类静默丢失。
 */
function withCaseSerial(config: CaseConfig | null, serial: boolean | null | undefined): CaseConfig | null {
  if (serial === undefined) return config;
  const base: CaseConfig = config ?? {};
  if (serial === null) {
    const rest: CaseConfig = { ...base };
    delete rest.serial;
    return Object.keys(rest).length === 0 ? null : rest;
  }
  return { ...base, serial };
}

/** If-Match: "3" / 3 / W/"3" → 3 */
export function parseIfMatch(header: string | undefined): number {
  if (header === undefined || header.trim() === '') {
    throw new AppError('VALIDATION_FAILED', 'PATCH 请求必须带 If-Match 头（当前版本号），防止并发覆盖', [
      { path: 'If-Match', message: '必填' },
    ]);
  }
  const normalized = header.trim().replace(/^W\//, '').replace(/^"|"$/g, '');
  const version = Number(normalized);
  if (!Number.isInteger(version) || version < 1) {
    throw new AppError('VALIDATION_FAILED', `If-Match 版本号非法：${header}（应为正整数，如 "3"）`, [
      { path: 'If-Match', message: '必须是正整数版本号' },
    ]);
  }
  return version;
}

function normalizeShape(
  input: CaseWriteInput,
  columns: readonly string[] | null,
): { steps: Step[]; code: string | null; config: CaseConfig | null; warnings: StepIssue[] } {
  const semantic = validateSteps(input.steps);
  const split = splitStepIssues(semantic);
  if (split.errors.length > 0) {
    throw new AppError(
      'INVALID_STEP',
      split.errors[0]?.message ?? '步骤校验失败',
      split.errors.map((issue) => ({ path: issue.path, message: issue.message })),
    );
  }

  if (input.mode === 'code') {
    if (input.code === null || input.code.trim() === '') {
      throw new AppError('VALIDATION_FAILED', 'mode=code 时 code 必填（1..200000 字符）', [
        { path: 'code', message: '必填' },
      ]);
    }
    if (input.steps.length > 0) {
      throw new AppError('VALIDATION_FAILED', 'mode=code 时 steps 必须为空（两种模式互斥）', [
        { path: 'steps', message: '必须为空数组' },
      ]);
    }
  } else if (input.code !== null && input.code.trim() !== '') {
    throw new AppError('VALIDATION_FAILED', 'mode=steps 时 code 必须为空（两种模式互斥）', [
      { path: 'code', message: '必须为 null' },
    ]);
  }

  if (columns !== null) {
    const columnIssues = validateStepColumns(input.steps, columns);
    if (columnIssues.length > 0) {
      throw new AppError(
        'UNKNOWN_COLUMN',
        columnIssues[0]?.message ?? '引用了不存在的数据列',
        columnIssues.map((issue) => ({ path: issue.path, message: issue.message })),
      );
    }
  }

  return {
    steps: input.steps,
    code: input.mode === 'code' ? input.code : null,
    config: input.config,
    // v2：保留结构化 issue（含真实 code），由调用方决定回显 or 只做审计
    warnings: split.warnings,
  };
}

function dedupeTags(tags: readonly string[]): string[] {
  const seen: string[] = [];
  for (const tag of tags) if (!seen.includes(tag)) seen.push(tag);
  return seen;
}

export class CaseService {
  private readonly db: DatabaseSync;
  private readonly engine: EngineHandle;
  private readonly nl: NlService;
  private readonly resolveProbe: ResolveProbe;
  private readonly resolveCache: ResolveCheckCache;

  constructor(deps: CaseServiceDeps) {
    this.db = deps.db;
    this.engine = deps.engine;
    this.nl = deps.nl;
    this.resolveProbe = deps.resolveProbe ?? UNAVAILABLE_PROBE;
    this.resolveCache = deps.resolveCache ?? new ResolveCheckCache();
  }

  list(query: CaseListQuery): Page<CaseListItem> {
    return caseRepo.listCases(this.db, query);
  }

  get(id: string): Case {
    const found = caseRepo.getCaseById(this.db, id);
    if (!found) throw new AppError('NOT_FOUND', `用例不存在或已删除：${id}`);
    return found;
  }

  create(input: CreateCaseRequest, actor: string): Case {
    // v2：契约已收录 config —— 有则按 caseConfigSchema 校验，缺省/null = 不覆盖任何配置。
    // use / projects 属普通官方测试配置，默认即可用（不做非受信门禁）。
    const config = withCaseSerial(normalizeCaseConfig(input.config), input.serial);
    const normalized = normalizeShape(
      {
        name: input.name,
        description: input.description,
        mode: input.mode,
        steps: input.steps,
        code: input.code,
        tags: dedupeTags(input.tags),
        config,
      },
      null,
    );
    // v5 保存门禁：引用的业务语义必须存在且可编译（草稿态 → 422 NL_NOT_GENERATED）
    assertSemanticRefsRunnable(this.db, normalized.steps);
    const created = caseRepo.insertCase(this.db, {
      name: input.name,
      description: input.description,
      mode: input.mode,
      steps: normalized.steps,
      code: normalized.code,
      tags: dedupeTags(input.tags),
      config: normalized.config,
      ...(input.systemId === undefined ? {} : { systemId: input.systemId }),
      ...(input.authMode === undefined ? {} : { authMode: input.authMode }),
      ...(input.authProfileId === undefined ? {} : { authProfileId: input.authProfileId }),
      // P1（plan §4.14 / §4.9）：两个开关真的落库（此前「可写但静默忽略」= 偏差 B1/B2）
      locatorPolicy: input.locatorPolicy ?? null,
      structureBaseline: input.structureBaseline === true,
      ...(input.nl === undefined ? {} : { nl: this.nl.buildInitialRecord(input.nl.text) }),
    });
    writeAudit(this.db, {
      actor,
      action: 'case.create',
      target: created.id,
      detail: {
        mode: created.mode,
        stepsCount: created.steps.length,
        warnings: normalized.warnings.length,
        config: normalized.config === null ? 'none' : 'custom',
      },
    });
    return created;
  }

  patch(id: string, expectedVersion: number, patch: PatchCaseRequest, actor: string): Case {
    const current = this.get(id);
    // 同 create：config 由服务层「有则校验」，缺省 = 保持既有值、null = 清空（If-Match 语义不变）
    // v3：顶层 serial 与 config 一起收敛（只给 serial 时基于当前 config 改写，不丢既有配置）
    const patchConfig =
      patch.config === undefined && patch.serial === undefined
        ? undefined
        : withCaseSerial(
            patch.config === undefined ? (current.config ?? null) : normalizeCaseConfig(patch.config),
            patch.serial,
          );
    const merged: CaseWriteInput = {
      name: patch.name ?? current.name,
      description: patch.description ?? current.description,
      mode: patch.mode ?? current.mode,
      steps: patch.steps ?? current.steps,
      code: patch.code !== undefined ? patch.code : current.code,
      tags: patch.tags !== undefined ? dedupeTags(patch.tags) : current.tags,
      config: patchConfig === undefined ? (current.config ?? null) : patchConfig,
    };
    const normalized = normalizeShape(merged, null);
    // v5 保存门禁（PATCH 同样拦截草稿态语义）
    assertSemanticRefsRunnable(this.db, normalized.steps);
    const updated = caseRepo.updateCase(this.db, id, expectedVersion, {
      name: merged.name,
      description: merged.description,
      mode: merged.mode,
      steps: normalized.steps,
      code: normalized.code,
      tags: merged.tags,
      config: normalized.config,
      status: patch.status,
      ...(patch.systemId === undefined ? {} : { systemId: patch.systemId }),
      ...(patch.authMode === undefined ? {} : { authMode: patch.authMode }),
      ...(patch.authProfileId === undefined ? {} : { authProfileId: patch.authProfileId }),
      // P1：undefined = 保持原值，null = 清空回缺省策略（与 config/serial 的 nullish 语义一致）
      ...(patch.locatorPolicy === undefined ? {} : { locatorPolicy: patch.locatorPolicy }),
      ...(patch.structureBaseline === undefined ? {} : { structureBaseline: patch.structureBaseline === true }),
    });
    writeAudit(this.db, {
      actor,
      action: 'case.update',
      target: id,
      detail: { version: updated.version, fields: Object.keys(patch) },
    });
    return updated;
  }

  remove(id: string, actor: string): void {
    caseRepo.softDeleteCase(this.db, id);
    writeAudit(this.db, { actor, action: 'case.delete', target: id });
  }

  /**
   * 编译校验（不执行）：api-contract §2.8。
   * 若引擎提供 compile 则委托官方编译校验；否则做本地语义校验并显式标注「未接入官方编译」。
   */
  async validate(
    id: string,
    datasetId: string | undefined,
    options: { resolveCheck?: boolean; locatorLint?: LocatorLintMode } = {},
  ): Promise<ValidateCaseResponse> {
    const found = this.get(id);
    // NL 门禁（§12.4）：draft/generating/invalid → 422 NL_NOT_GENERATED；stale → 校验继续并带 warning
    const nlWarnings = this.nl.gate(found.id, 'validate', false).map((warning) => ({
      code: warning.code,
      message: warning.message,
    }));
    // v5：语义闭包（含递归依赖）必须在 caseSnapshot 里，缺省会让官方编译误报 SEMANTIC_NOT_FOUND
    const semantics = collectSemanticClosure(this.db, found.steps);
    // v5：被引用语义的 NL 已过期（stale）→ 只告警（仍用上次 accept 的步骤校验/运行）
    const semanticWarnings = collectSemanticWarnings(this.db, found.steps).map((warning) => ({
      code: warning.code,
      message: warning.message,
      ...(warning.stepId === undefined ? {} : { stepId: warning.stepId }),
    }));
    // 与真实运行（POST /runs）一致的数据集解析：只取启用行，列集合来自数据集；
    // 必须随 caseSnapshot 一起传给官方 compile —— 否则引擎看不到列，会把合法变量误报为 UNKNOWN_COLUMN（F2）。
    let datasetSnapshot: { id: string; columns: string[]; rows: { rowIndex: number; data: RowData }[] } | null = null;
    let rowsCount = 0;
    if (datasetId !== undefined) {
      const dataset = datasetRepo.getDatasetById(this.db, datasetId);
      if (!dataset) throw new AppError('NOT_FOUND', `数据集不存在或已删除：${datasetId}`);
      if (dataset.caseId !== found.id) {
        throw new AppError('VALIDATION_FAILED', '数据集不属于该用例', [{ path: 'datasetId', message: '用例不匹配' }]);
      }
      const enabledRows = datasetRepo.listEnabledRows(this.db, dataset.id);
      if (enabledRows.length === 0) {
        throw new AppError('EMPTY_DATASET', '数据集没有启用行，无法执行数据驱动用例');
      }
      datasetSnapshot = {
        id: dataset.id,
        columns: dataset.columns,
        rows: enabledRows.map((row) => ({ rowIndex: row.rowIndex, data: row.data })),
      };
      rowsCount = enabledRows.length;
    }

    const normalized = normalizeShape(
      {
        name: found.name,
        description: found.description,
        mode: found.mode,
        steps: found.steps,
        code: found.code,
        tags: found.tags,
        config: found.config ?? null,
      },
      datasetSnapshot?.columns ?? null,
    );

    // v2 修复：告警码必须透传 contracts 的真实 issue.code（CSS_SELECTOR / XPATH_SELECTOR / …）。
    // 旧实现把一切告警硬编码成 CSS_SELECTOR，会把 xpath 降级告警误报成 css 降级。
    const warnings = normalized.warnings.map((issue) => ({
      code: issue.code,
      message: `${issue.message}（${issue.path}）`,
      ...(issue.stepId === undefined ? {} : { stepId: issue.stepId }),
    }));

    // P1（plan §4.14）：定位策略 lint（静态写法检查，不打开页面）。
    // 与下面的 resolve-check（动态命中数）**并存**：lint 结论只进 warnings，diagnostics 字段仍归 resolve-check，
    // 两边各用各的 code（LOCATOR_LINT_* / RESOLVE_CHECK_*），合并只做数组拼接 —— 谁也不覆盖谁。
    const lintMode = resolveLocatorLint({ locatorLint: options.locatorLint });
    const lintWarnings =
      lintMode === 'off'
        ? []
        : locatorLintWarnings(
            lintLocatorSteps(found.steps, found.locatorPolicy ?? null, {
              caseId: found.id,
              stepOrigin: found.stepOrigin ?? null,
            }),
          );

    // v3（plan §4.1）：定位预检（resolve-check）。默认开（RUN_VALIDATE_DEFAULTS 单点取值）；
    // 探针不可用 → 不产诊断、不阻断，只回一条 warning（绝不伪造「通过」或「失败」）。
    const resolveCheckEnabled = options.resolveCheck ?? RUN_VALIDATE_DEFAULTS.resolveCheck;
    // 预检结果缓存（t13）：键 = systemId + 目标URL + steps 指纹；命中时连浏览器都不启。
    // 只缓存「真的测到了」的结果（probed > 0），避免把一次浏览器起不来固化成 10 分钟假结论。
    const stepsHash = sha256Hex(jsonText(found.steps));
    const cacheKey = this.resolveCache.keyOf({
      systemId: found.systemId ?? null,
      url: targetUrlOf(found.steps),
      stepsHash,
    });
    const cachedOutcome = resolveCheckEnabled ? this.resolveCache.get(cacheKey) : null;
    const freshOutcome =
      resolveCheckEnabled && cachedOutcome === null
        ? await runResolveCheck(found.steps, this.resolveProbe, { stepOrigin: found.stepOrigin ?? null })
        : null;
    const resolveOutcome = freshOutcome ?? cachedOutcome ?? { diagnostics: [], warnings: [], probed: 0 };
    if (freshOutcome !== null && freshOutcome.probed > 0) {
      this.resolveCache.set(cacheKey, {
        diagnostics: freshOutcome.diagnostics,
        warnings: freshOutcome.warnings,
        probed: freshOutcome.probed,
      });
    }
    const diagnostics = resolveOutcome.diagnostics;
    // 契约里 diagnostics 是可选字段：无诊断时不发射，保持与 v2 响应逐字节兼容
    const diagnosticsField = diagnostics.length > 0 ? { diagnostics } : {};
    const resolveWarnings = resolveOutcome.warnings;
    // 落库：run 建单时据此阻断；stepsHash 用于判过期（步骤一改，旧诊断自动失效）
    caseRepo.saveCaseValidation(this.db, found.id, { diagnostics, stepsHash, validatedAt: isoNow() });

    if (this.engine.engine) {
      try {
        const result = await this.engine.engine.compile({
          caseSnapshot: {
            caseId: found.id,
            name: found.name,
            description: found.description,
            mode: found.mode,
            steps: found.steps,
            code: found.code,
            tags: found.tags,
            semantics,
            ...(datasetSnapshot === null
              ? {}
              : { rows: datasetSnapshot.rows, columns: datasetSnapshot.columns, datasetId: datasetSnapshot.id }),
          },
        });
        const engineWarnings = result.warnings.map((warning) => ({
          code: warning.code,
          message: warning.message,
          ...(warning.stepId === undefined ? {} : { stepId: warning.stepId }),
        }));
        const engineErrors = result.errors.map((issue) => ({
          code: issue.code,
          message: `官方编译校验：${issue.message}`,
          ...(issue.stepId === undefined ? {} : { stepId: issue.stepId }),
        }));
        return {
          ok: result.ok && engineErrors.length === 0,
          compiledSpecPath: null,
          stepsCount: result.stepsCount,
          rowsCount,
          warnings: [
            ...nlWarnings,
            ...semanticWarnings,
            ...warnings,
            ...lintWarnings,
            ...resolveWarnings,
            ...engineWarnings,
            ...engineErrors,
          ],
          ...diagnosticsField,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          compiledSpecPath: null,
          stepsCount: found.steps.length,
          rowsCount,
          warnings: [
            ...nlWarnings,
            ...semanticWarnings,
            ...warnings,
            ...lintWarnings,
            ...resolveWarnings,
            { code: 'ENGINE_ERROR', message: `官方编译校验失败：${message}` },
          ],
          ...diagnosticsField,
        };
      }
    }

    return {
      ok: true,
      compiledSpecPath: null,
      stepsCount: found.steps.length,
      rowsCount,
      warnings: [
        ...nlWarnings,
        ...semanticWarnings,
        ...warnings,
        ...lintWarnings,
        ...resolveWarnings,
        {
          code: 'ENGINE_UNAVAILABLE',
          message: this.engine.reason ?? '执行引擎不可用：已跳过官方编译校验（仅做本地语义校验）',
        },
      ],
      ...diagnosticsField,
    };
  }
}