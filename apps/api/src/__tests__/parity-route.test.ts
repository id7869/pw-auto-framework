import {
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  PARITY_EQUIVALENCE_INVALID_MESSAGE,
  parityMetaSummaryLegacySchema,
  parityMetaSummarySchema,
  STEP_ACTIONS,
  TARGET_OPS,
  computeParity,
} from '@pw-auto/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlignmentGate } from '../services/parity.ts';
import { call, cleanupDir, makeTempDir, startApiIn, type TestApi } from './helpers.ts';

/**
 * v2 官方对齐度量端点（GET /api/v1/parity）与 meta 摘要的验收测试。
 *
 * 关键断言：coverage=100 且 unclassified=[]（「未归类官方成员 = 0」的运行期表达），
 * exclusions 每条都带中文原因，四面计数自洽。
 */

const dirs: string[] = [];
const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

interface ParityPayload {
  officialVersion: string;
  expectedVersion: string;
  versionMatches: boolean;
  coverage: number;
  classificationRate: number;
  declarableCoverageRate: number;
  declarable: { declarableMembers: number; exactDeclarableMembers: number; brokenCarriers: { class: string; member: string }[] };
  neighborhoodViolations: { class: string; member: string; kind: string; message: string }[];
  gate: {
    ok: boolean;
    reasons: string[];
    classificationOk: boolean;
    declarableCoverageOk: boolean;
    unclassified: number;
    staleEntries: number;
    neighborhoodViolations: number;
    brokenCarriers: number;
  };
  unclassified: { class: string; member: string }[];
  staleEntries: { class: string; member: string }[];
  exclusions: { class: string; member: string; reason: string }[];
  counts: {
    officialMembers: number;
    libraryMembers: number;
    testMembers: number;
    mcpMembers: number;
    cliMembers: number;
    byKind: Record<string, number>;
    actions: number;
    targetOps: number;
    configKeys: number;
  };
  fingerprint: string;
  typesEntry: string;
  runtime: { detectedVersion: string; source: 'cli' | 'fallback' };
}

interface MetaPayload {
  capabilities: {
    steps: { actions: number; targetOps: number };
    parity: {
      officialVersion: string;
      coverage: number;
      classificationRate: number;
      declarableCoverageRate: number;
      declarable: { declarableMembers: number; exactDeclarableMembers: number };
      gateOk: boolean;
      unclassified: number;
      staleEntries: number;
      exclusions: number;
      officialMembers: number;
    };
  };
}

/** 注入空 CLI 路径：探测直接走 fallback，不 spawn 子进程（用例快且确定） */
async function open(): Promise<TestApi> {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const api = await startApiIn(dataDir, { engine: null, playwrightCliPath: '' });
  apis.push(api);
  return api;
}

describe('GET /api/v1/parity（官方对齐度量）', () => {
  it('coverage=100、unclassified/staleEntries 为空、exclusions 均带中文原因、四面计数自洽', async () => {
    const api = await open();
    const response = await call<{ data: ParityPayload }>(api.baseUrl, 'GET', '/api/v1/parity');
    expect(response.status).toBe(200);
    const data = response.body.data;

    // 门禁的两个核心不变量
    expect(data.coverage).toBe(100);
    expect(data.unclassified).toEqual([]);
    expect(data.staleEntries).toEqual([]);

    // 官方版本与清单来源
    expect(data.officialVersion).toBe('1.65.0');
    expect(data.expectedVersion).toBe('1.65.0');
    expect(data.versionMatches).toBe(true);
    expect(data.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(data.typesEntry).toContain('@playwright+test@1.65.0');
    expect(data.runtime.source).toBe('fallback');

    // 明确不做的成员必须给出原因（空串 = 契约缺陷）
    expect(data.exclusions.length).toBeGreaterThan(0);
    expect(data.exclusions.every((item) => item.reason.trim().length > 0)).toBe(true);
    expect(data.exclusions.some((item) => item.member === 'pause' && item.class === 'Page')).toBe(true);

    // 四面 + 分桶计数自洽
    const counts = data.counts;
    expect(counts.officialMembers).toBe(counts.libraryMembers + counts.testMembers);
    expect(Object.values(counts.byKind).reduce((sum, value) => sum + value, 0)).toBe(counts.officialMembers);
    // 数量从 contracts 派生（不硬编码）：动作表/定位器族扩增时这里自动跟随
    expect(counts.actions).toBe(STEP_ACTIONS.length);
    expect(counts.targetOps).toBe(TARGET_OPS.length);
    expect(counts.mcpMembers).toBeGreaterThan(0);
    expect(counts.cliMembers).toBeGreaterThan(0);
    expect(counts.configKeys).toBeGreaterThan(0);

    // P0-5：两条指标必须同时出现，且**逐字等于** contracts 的 computeParity()（api 侧不许重算/改名）
    const source = computeParity();
    expect(data.classificationRate).toBe(source.classificationRate);
    expect(data.declarableCoverageRate).toBe(source.declarableCoverageRate);
    expect(data.coverage).toBe(source.classificationRate); // coverage = classificationRate 的兼容别名
    expect(data.declarable.declarableMembers).toBe(source.declarable.declarableMembers);
    expect(data.declarable.exactDeclarableMembers).toBe(source.declarable.exactDeclarableMembers);
    expect(data.declarable.brokenCarriers).toEqual([...source.declarable.brokenCarriers]);
    expect(data.neighborhoodViolations).toEqual([...source.neighborhoodViolations]);
    // 门禁口径：两条都是 100 且三张清单为空
    expect(data.classificationRate).toBe(100);
    expect(data.declarableCoverageRate).toBe(100);
    expect(data.gate.ok).toBe(true);
    expect(data.gate.reasons).toEqual([]);
    expect(data.gate.neighborhoodViolations).toBe(0);
    expect(data.gate.brokenCarriers).toBe(0);
  });

  it('meta.capabilities.steps 与 parity.summary 与 /parity 同源', async () => {
    const api = await open();
    const meta = await call<{ data: MetaPayload }>(api.baseUrl, 'GET', '/api/v1/meta');
    const parity = await call<{ data: ParityPayload }>(api.baseUrl, 'GET', '/api/v1/parity');
    expect(meta.status).toBe(200);
    expect(meta.body.data.capabilities.steps).toEqual({
      actions: STEP_ACTIONS.length,
      targetOps: TARGET_OPS.length,
    });
    const summary = meta.body.data.capabilities.parity;
    expect(summary.coverage).toBe(100);
    expect(summary.unclassified).toBe(0);
    expect(summary.staleEntries).toBe(0);
    expect(summary.coverage).toBe(parity.body.data.coverage);
    expect(summary.exclusions).toBe(parity.body.data.exclusions.length);
    expect(summary.officialMembers).toBe(parity.body.data.counts.officialMembers);
    expect(summary.officialVersion).toBe(parity.body.data.officialVersion);

    // t18：meta 与 /parity 必须**逐字一致**（同一 parityReportCore() 的两处投影）——
    // 两条指标、分子分母、门禁结论都要对上；只对 coverage 等于没测「第二个出口是否关严」。
    expect(summary.classificationRate).toBe(parity.body.data.classificationRate);
    expect(summary.declarableCoverageRate).toBe(parity.body.data.declarableCoverageRate);
    expect(summary.declarable).toEqual({
      declarableMembers: parity.body.data.declarable.declarableMembers,
      exactDeclarableMembers: parity.body.data.declarable.exactDeclarableMembers,
    });
    expect(summary.gateOk).toBe(parity.body.data.gate.ok);
    expect(summary.coverage).toBe(summary.classificationRate); // 兼容别名恒等
    expect(summary.coverage).toBe(parity.body.data.coverage);
    expect(summary.unclassified).toBe(parity.body.data.gate.unclassified);
    expect(summary.staleEntries).toBe(parity.body.data.gate.staleEntries);
  });
});

describe('对齐门禁的判定（plan §7 / §12 第 6 条）', () => {
  const healthy = {
    classificationRate: 100,
    declarableCoverageRate: 100,
    declarableMembers: 280,
    exactDeclarableMembers: 280,
    unclassified: [],
    staleEntries: [],
    neighborhoodViolations: [],
    brokenCarriers: [],
  };

  it('全部不变量满足 → ok=true（CI 可放行）', () => {
    const gate = evaluateAlignmentGate(healthy);
    expect(gate.ok).toBe(true);
    expect(gate.reasons).toEqual([]);
  });

  it('构造邻域违规 → ok=false（对齐门禁可判，且原因点名「邻域静默降级」）', () => {
    const gate = evaluateAlignmentGate({
      ...healthy,
      neighborhoodViolations: [{ class: 'Mouse', member: 'click', kind: 'mcp', message: '同族已有 step 却未写 why' }],
    });
    expect(gate.ok).toBe(false);
    expect(gate.neighborhoodViolations).toBe(1);
    expect(gate.reasons.some((reason) => reason.includes('邻域静默降级'))).toBe(true);
  });

  it('构造坏载体 → ok=false（原因点名「坏载体」）', () => {
    const gate = evaluateAlignmentGate({
      ...healthy,
      declarableCoverageRate: 99.64,
      brokenCarriers: [{ class: 'Page', member: 'route', }],
    });
    expect(gate.ok).toBe(false);
    expect(gate.brokenCarriers).toBe(1);
    expect(gate.declarableCoverageOk).toBe(false);
    expect(gate.reasons.some((reason) => reason.includes('坏载体'))).toBe(true);
    expect(gate.reasons.some((reason) => reason.includes('可声明化覆盖率'))).toBe(true);
  });

  it('构造未归类/过期条目 → ok=false（归类率不足与清单非空分别给原因）', () => {
    const gate = evaluateAlignmentGate({
      ...healthy,
      classificationRate: 99.79,
      unclassified: [{ class: 'Page', member: 'unknownThing' }],
      staleEntries: [{ class: 'Page', member: 'removedThing' }],
    });
    expect(gate.ok).toBe(false);
    expect(gate.classificationOk).toBe(false);
    expect(gate.unclassified).toBe(1);
    expect(gate.staleEntries).toBe(1);
    expect(gate.reasons.some((reason) => reason.includes('归类率'))).toBe(true);
    expect(gate.reasons.some((reason) => reason.includes('官方已不存在'))).toBe(true);
  });

  it('缺任一双指标字段必须解析失败（t18：schema 不得比实现更宽松）', () => {
    const full = {
      officialVersion: '1.65.0',
      coverage: 100,
      classificationRate: 100,
      declarableCoverageRate: 100,
      declarable: { declarableMembers: 280, exactDeclarableMembers: 280 },
      gateOk: true,
      unclassified: 0,
      staleEntries: 0,
      exclusions: 6,
      officialMembers: 475,
    };
    expect(parityMetaSummarySchema.safeParse(full).success).toBe(true);

    // 四个双指标字段逐个删 → 都必须失败：实现漏发任何一个指标都会被门禁抓到
    for (const key of ['classificationRate', 'declarableCoverageRate', 'declarable', 'gateOk'] as const) {
      const { [key]: _dropped, ...rest } = full;
      expect(parityMetaSummarySchema.safeParse(rest).success, `缺 ${key} 必须解析失败`).toBe(false);
    }
    // 兼容别名 coverage 同样必填（不许被改名/删掉）
    const { coverage: _omitted, ...withoutCoverage } = full;
    expect(parityMetaSummarySchema.safeParse(withoutCoverage).success).toBe(false);
    // declarable 的两个子字段也不能缺
    expect(parityMetaSummarySchema.safeParse({ ...full, declarable: { declarableMembers: 280 } }).success).toBe(false);
  });

  it('旧快照用 legacy schema 读：没有双指标字段也能解析，但新 schema 拒绝', () => {
    const legacyShape = {
      officialVersion: '1.65.0',
      coverage: 100,
      unclassified: 0,
      staleEntries: 0,
      exclusions: 6,
      officialMembers: 475,
    };
    expect(parityMetaSummarySchema.safeParse(legacyShape).success).toBe(false);
    const parsed = parityMetaSummaryLegacySchema.safeParse(legacyShape);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.coverage).toBe(100);
  });

  it('错误码 PARITY_EQUIVALENCE_INVALID 追加在末尾且映射 422', () => {
    // v5：其后只允许追加 sessionStorage sidecar 的 3 个码（只增不改；PARITY 仍是 P0-5 段末位）
    expect(ERROR_CODES).toContain('PARITY_EQUIVALENCE_INVALID');
    expect(ERROR_CODES.indexOf('PARITY_EQUIVALENCE_INVALID')).toBeLessThan(ERROR_CODES.indexOf('AUTH_SESSION_SEED_INVALID'));
    expect(ERROR_CODES.slice(-3)).toEqual(['AUTH_SESSION_SEED_INVALID', 'AUTH_SESSION_STORAGE_EMPTY', 'AUTH_SESSION_ORIGIN_MISMATCH']);
    expect(ERROR_HTTP_STATUS.PARITY_EQUIVALENCE_INVALID).toBe(422);
    expect(PARITY_EQUIVALENCE_INVALID_MESSAGE).toContain('可声明化覆盖率');
  });
});
