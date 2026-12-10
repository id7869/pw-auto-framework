/**
 * 官方对齐度量（GET /api/v1/parity 的唯一计算点，meta.parity 复用同一份摘要）。
 *
 * 纪律：
 * - 只在 contracts 的 OFFICIAL_PARITY / computeParity 上做**计数与投影**，不重新分类、不猜名字；
 * - coverage=100 且 unclassified 为空是 P0 门禁的运行期表达，这里原样透出（不做修饰）；
 * - policy-excluded 的每一条都必须带中文原因，缺失原因视为契约缺陷（原样透出，不伪造文案）。
 */

import {
  OFFICIAL_PARITY,
  PARITY_KINDS,
  PARITY_OFFICIAL_TYPES_ENTRY,
  PARITY_SURFACE_FINGERPRINT,
  PLAYWRIGHT_VERSION,
  STEP_ACTIONS,
  TARGET_OPS,
  computeParity,
  readOfficialSurface,
  type DeclarableStats,
  type ParityEntry,
  type ParityExclusion,
  type ParityKind,
  type ParityMemberRef,
  type ParityNeighborhoodViolation,
} from '@pw-auto/contracts';

/** 计数明细：总数 + 四面（library / test / mcp / cli）+ 按承载种类 */
export interface ParityCounts {
  /** 官方公开成员总数（16 个类 + PlaywrightTestConfig 的配置键） */
  officialMembers: number;
  /** 库面（除 TestArgs / TestType 之外的 14 个官方类） */
  libraryMembers: number;
  /** 测试面（TestArgs + TestType + PlaywrightTestConfig） */
  testMembers: number;
  /** 只能经官方 MCP 工具面承载的成员数（跨面切片） */
  mcpMembers: number;
  /** 只能经官方 CLI 面承载的成员数（跨面切片） */
  cliMembers: number;
  /** 按承载种类分桶（8 种，键顺序与 PARITY_KINDS 一致） */
  byKind: Record<ParityKind, number>;
  /** 结构化动作数（STEP_ACTIONS） */
  actions: number;
  /** 目标定位族数（TARGET_BY） */
  targetOps: number;
  /** 官方配置键数 */
  configKeys: number;
}

export interface ParityReportResponse {
  /** 生成官方清单时解析到的官方版本（official-surface.generated.ts） */
  officialVersion: string;
  /** 框架冻结的官方版本常量（PLAYWRIGHT_VERSION） */
  expectedVersion: string;
  /** 两者是否一致（版本漂移由 P0 生成器门禁判定，这里只回显事实） */
  versionMatches: boolean;
  /**
   * 已归类覆盖率 0..100（100 = 未归类官方成员为 0）。
   * **兼容别名**：等价于 classificationRate，保留给既有前端与 CI 脚本；新代码请读 classificationRate。
   */
  coverage: number;
  /** 【指标一】归类率 0..100（= coverage，同一 computeParity 结果，不做二次计算） */
  classificationRate: number;
  /** 【指标二】可声明化覆盖率 0..100（equivalence=exact 且可编译 / 可声明化成员） */
  declarableCoverageRate: number;
  /** 可声明化覆盖率的分子/分母/坏载体明细（只看到百分比就无法回答「差多少」） */
  declarable: DeclarableStats;
  /** 邻域 lint 违规明细（同族已有 step 时，code-only/mcp/cli 必须写 why） */
  neighborhoodViolations: ParityNeighborhoodViolation[];
  /** 对齐门禁结论（CI 与前端都按 gate.ok 判，不各自重算） */
  gate: ParityAlignmentGate;
  /** 官方有、映射表没有（门禁必须为空） */
  unclassified: ParityMemberRef[];
  /** 映射表有、官方已没有（门禁必须为空） */
  staleEntries: ParityMemberRef[];
  /** 明确不做（每条带中文原因） */
  exclusions: ParityExclusion[];
  counts: ParityCounts;
  /** 清单指纹（漂移批次定位用） */
  fingerprint: string;
  /** 清单读取的官方类型入口（确认读的是哪个包） */
  typesEntry: string;
  /** 运行期探测到的官方版本（启动期 version 探测缓存，不重复 spawn） */
  runtime: { detectedVersion: string; source: 'cli' | 'fallback' };
}

/** 按类名取对齐映射（PlaywrightTestConfig 也在其中）；缺失返回空表 */
function parityMapFor(className: string): Readonly<Record<string, ParityEntry>> {
  const maps = OFFICIAL_PARITY as unknown as Readonly<Record<string, Readonly<Record<string, ParityEntry>> | undefined>>;
  return maps[className] ?? {};
}

function countParity(): ParityCounts {
  const surface = readOfficialSurface();
  const byKind = Object.fromEntries(PARITY_KINDS.map((kind) => [kind, 0])) as Record<ParityKind, number>;
  let libraryMembers = 0;
  let testMembers = 0;
  let mcpMembers = 0;
  let cliMembers = 0;

  const tally = (entry: ParityEntry | undefined, isTestSurface: boolean): void => {
    if (entry === undefined) return;
    byKind[entry.kind] += 1;
    if (entry.kind === 'mcp') mcpMembers += 1;
    if (entry.kind === 'cli') cliMembers += 1;
    if (isTestSurface) testMembers += 1;
    else libraryMembers += 1;
  };

  for (const className of surface.classes) {
    const map = parityMapFor(className);
    const isTestSurface = className === 'TestArgs' || className === 'TestType';
    for (const member of surface.surfaces[className] ?? []) {
      tally(Object.hasOwn(map, member.name) ? map[member.name] : undefined, isTestSurface);
    }
  }
  const configMap = parityMapFor('PlaywrightTestConfig');
  for (const key of surface.configKeys) {
    tally(Object.hasOwn(configMap, key) ? configMap[key] : undefined, true);
  }

  return {
    officialMembers: libraryMembers + testMembers,
    libraryMembers,
    testMembers,
    mcpMembers,
    cliMembers,
    byKind,
    actions: STEP_ACTIONS.length,
    targetOps: TARGET_OPS.length,
    configKeys: surface.configKeys.length,
  };
}

/**
 * 对齐门禁的判定结果（plan §7：合并前 CI 与 /api/v1/parity 共用同一套不变量）。
 * 为什么把「不变量」集中成一个纯函数：门禁口径散在 CI 脚本与接口里必然漂移，
 * 而这条门禁正是用来防「只报一个覆盖率就宣布对齐完成」的。
 */
export interface ParityAlignmentGate {
  /** 全部不变量满足（CI 据此放行） */
  ok: boolean;
  /** 未满足的不变量（中文，逐条对应一个具体事实，不合并成一句话） */
  reasons: string[];
  classificationOk: boolean;
  declarableCoverageOk: boolean;
  unclassified: number;
  staleEntries: number;
  neighborhoodViolations: number;
  brokenCarriers: number;
}

/** 纯函数：按契约层的双指标与三张清单判对齐门禁（不做任何重新分类） */
export function evaluateAlignmentGate(input: {
  classificationRate: number;
  declarableCoverageRate: number;
  declarableMembers: number;
  exactDeclarableMembers: number;
  unclassified: readonly ParityMemberRef[];
  staleEntries: readonly ParityMemberRef[];
  neighborhoodViolations: readonly ParityNeighborhoodViolation[];
  brokenCarriers: readonly ParityMemberRef[];
}): ParityAlignmentGate {
  const classificationOk = input.classificationRate >= 100;
  const declarableCoverageOk = input.declarableCoverageRate >= 100;
  const reasons: string[] = [];
  if (!classificationOk) {
    reasons.push(`归类率 ${input.classificationRate}% 未达 100%（未归类官方成员 ${input.unclassified.length} 条）`);
  }
  if (input.unclassified.length > 0) {
    reasons.push(`未归类官方成员 ${input.unclassified.length} 条（必须为 0）`);
  }
  if (input.staleEntries.length > 0) {
    reasons.push(`映射表里官方已不存在的成员 ${input.staleEntries.length} 条（必须为 0）`);
  }
  if (!declarableCoverageOk) {
    reasons.push(
      `可声明化覆盖率 ${input.declarableCoverageRate}% 未达 100%（${input.exactDeclarableMembers}/${input.declarableMembers}）`,
    );
  }
  if (input.brokenCarriers.length > 0) {
    reasons.push(`坏载体 ${input.brokenCarriers.length} 条：映射指向了契约词表之外的承载值（必须为 0）`);
  }
  if (input.neighborhoodViolations.length > 0) {
    reasons.push(`邻域静默降级 ${input.neighborhoodViolations.length} 条：同族已有 step，其余成员必须写 why（必须为 0）`);
  }
  return {
    ok: reasons.length === 0,
    reasons,
    classificationOk,
    declarableCoverageOk,
    unclassified: input.unclassified.length,
    staleEntries: input.staleEntries.length,
    neighborhoodViolations: input.neighborhoodViolations.length,
    brokenCarriers: input.brokenCarriers.length,
  };
}

let cachedReport: Omit<ParityReportResponse, 'runtime'> | null = null;

/**
 * 对齐报告核心（纯计算 + 进程内缓存：官方清单在构建期已冻结，不会运行期变化）。
 * **唯一计算点**：/api/v1/parity 与 meta.capabilities.parity 都从这里取，绝不各算一遍 ——
 * 否则「接口说 100%、meta 说 99%」这种自相矛盾迟早出现。
 */
function parityReportCore(): Omit<ParityReportResponse, 'runtime'> {
  if (cachedReport === null) {
    const parity = computeParity();
    const gate = evaluateAlignmentGate({
      classificationRate: parity.classificationRate,
      declarableCoverageRate: parity.declarableCoverageRate,
      declarableMembers: parity.declarable.declarableMembers,
      exactDeclarableMembers: parity.declarable.exactDeclarableMembers,
      unclassified: parity.unclassified,
      staleEntries: parity.staleEntries,
      neighborhoodViolations: parity.neighborhoodViolations,
      brokenCarriers: parity.declarable.brokenCarriers,
    });
    cachedReport = {
      officialVersion: parity.officialVersion,
      expectedVersion: PLAYWRIGHT_VERSION,
      versionMatches: parity.officialVersion === PLAYWRIGHT_VERSION,
      // 兼容别名在前、规范名在后：读代码的人一眼能看出两者是同一口径
      coverage: parity.classificationRate,
      classificationRate: parity.classificationRate,
      declarableCoverageRate: parity.declarableCoverageRate,
      declarable: {
        declarableMembers: parity.declarable.declarableMembers,
        exactDeclarableMembers: parity.declarable.exactDeclarableMembers,
        brokenCarriers: [...parity.declarable.brokenCarriers],
      },
      neighborhoodViolations: [...parity.neighborhoodViolations],
      gate,
      unclassified: [...parity.unclassified],
      staleEntries: [...parity.staleEntries],
      exclusions: [...parity.exclusions],
      counts: countParity(),
      fingerprint: PARITY_SURFACE_FINGERPRINT,
      typesEntry: PARITY_OFFICIAL_TYPES_ENTRY,
    };
  }
  return cachedReport;
}

/** 对齐报告（对外端点 /api/v1/parity 的响应） */
export function buildParityReport(runtime: { detectedVersion: string; source: 'cli' | 'fallback' }): ParityReportResponse {
  return { ...parityReportCore(), runtime };
}

/**
 * meta.capabilities.parity 的摘要（与 /api/v1/parity **同一份** parityReportCore()，只做投影）。
 *
 * P0-5 补口（t15）：两条指标并列透出（含可声明化的分子/分母与门禁结论），
 * 关闭「读 meta 会以为覆盖率就是归类率」的误导出口。
 * coverage 保留为 classificationRate 的兼容别名（两者恒等），旧消费者只读它也不会报错。
 * 所有数值都从 core 取，meta 侧不重算。
 */
export function paritySummary(): {
  officialVersion: string;
  /** 兼容别名：恒等于 classificationRate */
  coverage: number;
  classificationRate: number;
  declarableCoverageRate: number;
  declarable: { declarableMembers: number; exactDeclarableMembers: number };
  gateOk: boolean;
  unclassified: number;
  staleEntries: number;
  exclusions: number;
  officialMembers: number;
} {
  const core = parityReportCore();
  return {
    officialVersion: core.officialVersion,
    coverage: core.coverage,
    classificationRate: core.classificationRate,
    declarableCoverageRate: core.declarableCoverageRate,
    declarable: {
      declarableMembers: core.declarable.declarableMembers,
      exactDeclarableMembers: core.declarable.exactDeclarableMembers,
    },
    gateOk: core.gate.ok,
    unclassified: core.unclassified.length,
    staleEntries: core.staleEntries.length,
    exclusions: core.exclusions.length,
    officialMembers: core.counts.officialMembers,
  };
}
