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
  type ParityEntry,
  type ParityExclusion,
  type ParityKind,
  type ParityMemberRef,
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
  /** 已归类覆盖率 0..100（100 = 未归类官方成员为 0） */
  coverage: number;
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

let cachedReport: Omit<ParityReportResponse, 'runtime'> | null = null;

/** 对齐报告（纯计算 + 进程内缓存：官方清单在构建期已冻结，不会运行期变化） */
export function buildParityReport(runtime: { detectedVersion: string; source: 'cli' | 'fallback' }): ParityReportResponse {
  if (cachedReport === null) {
    const parity = computeParity();
    cachedReport = {
      officialVersion: parity.officialVersion,
      expectedVersion: PLAYWRIGHT_VERSION,
      versionMatches: parity.officialVersion === PLAYWRIGHT_VERSION,
      coverage: parity.coverage,
      unclassified: [...parity.unclassified],
      staleEntries: [...parity.staleEntries],
      exclusions: [...parity.exclusions],
      counts: countParity(),
      fingerprint: PARITY_SURFACE_FINGERPRINT,
      typesEntry: PARITY_OFFICIAL_TYPES_ENTRY,
    };
  }
  return { ...cachedReport, runtime };
}

/** meta.capabilities.parity 的摘要（与 /api/v1/parity 同源，只做投影） */
export function paritySummary(): {
  officialVersion: string;
  coverage: number;
  unclassified: number;
  staleEntries: number;
  exclusions: number;
  officialMembers: number;
} {
  const parity = computeParity();
  const counts = countParity();
  return {
    officialVersion: parity.officialVersion,
    coverage: parity.coverage,
    unclassified: parity.unclassified.length,
    staleEntries: parity.staleEntries.length,
    exclusions: parity.exclusions.length,
    officialMembers: counts.officialMembers,
  };
}
