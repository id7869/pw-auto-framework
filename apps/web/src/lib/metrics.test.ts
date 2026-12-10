import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ContrastMatrix, MetricsReport, Run, RunEscalation } from '../api/types.ts';
import {
  autoCloseRateFromEndpoint,
  autoCloseRateStateOf,
  channelDiagnosis,
  evidenceGateMisjudgeMetric,
  formatPercent,
  hasChannelDiagnosis,
  longestSameChannelFailures,
  matrixReuseMetric,
  pickMatrixRun,
  rateFractionToPercent,
  ratioMetric,
  ratioPercent,
  runsWithMatrix,
  sameChannelLoopDistribution,
  summarizeWindow,
} from './metrics.ts';

/** 最小可用的 Run 夹具：只填看板会用到的字段，其余按契约给中性值 */
function run(overrides: Partial<Run> & { id: string }): Run {
  return {
    id: overrides.id,
    kind: overrides.kind ?? 'case',
    caseId: overrides.caseId ?? 'case_1',
    suiteId: overrides.suiteId ?? null,
    datasetId: null,
    options: {
      retries: 1,
      workers: 1,
      timeoutMs: 60000,
      trace: 'retain-on-failure',
      screenshot: 'only-on-failure',
      video: 'off',
      headed: false,
      browser: 'chromium',
      failOnFlaky: false,
    },
    status: overrides.status ?? 'failed',
    queuePosition: null,
    requestedAt: overrides.requestedAt ?? '2026-12-09T02:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    cancelRequestedAt: null,
    exitCode: null,
    stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 0, durationMs: 0 },
    itemsCount: 0,
    artifactsCount: 0,
    environment: { node: '24', playwright: '1.65.0', browser: 'chromium', os: 'win32', timezone: 'Asia/Shanghai' },
    error: null,
    diagnostics: {
      playwrightCliPath: 'cli.js',
      command: [],
      specPath: null,
      reportPath: null,
      workspaceDir: '.',
      warnings: [],
    },
    idempotencyKey: null,
    ...(overrides.escalations === undefined ? {} : { escalations: overrides.escalations }),
    ...(overrides.contrastMatrix === undefined ? {} : { contrastMatrix: overrides.contrastMatrix }),
    ...(overrides.evidenceGate === undefined ? {} : { evidenceGate: overrides.evidenceGate }),
  };
}

const escalation = (
  channel: RunEscalation['channel'],
  result: RunEscalation['result'],
  round = 1,
): RunEscalation => ({ channel, round, result });

function matrix(overrides: Partial<ContrastMatrix> & { runId: string }): ContrastMatrix {
  return {
    runId: overrides.runId,
    caseId: overrides.caseId ?? 'case_1',
    generatedAt: overrides.generatedAt ?? '2026-12-09T02:10:00.000Z',
    repeat: overrides.repeat ?? 3,
    cells: overrides.cells ?? [],
    verdict: overrides.verdict ?? 'noContrast',
    reasons: overrides.reasons ?? [],
    ...(overrides.tags === undefined ? {} : { tags: overrides.tags }),
  };
}

describe('lib/metrics：比率与未采集', () => {
  it('分母为 0 时 rate=null（未采集），不是 0%', () => {
    expect(ratioPercent(0, 0)).toBeNull();
    expect(ratioMetric(0, 0)).toEqual({ numerator: 0, denominator: 0, rate: null });
    expect(formatPercent(null)).toBe('未采集');
  });

  it('百分比保留两位小数', () => {
    expect(ratioPercent(3, 4)).toBe(75);
    expect(ratioPercent(1, 3)).toBe(33.33);
    expect(formatPercent(33.33)).toBe('33.33%');
  });
});

/** GET /api/v1/metrics 的最小响应夹具（形状与后端 services/metrics.ts 一致） */
function metricsReport(overrides: Partial<MetricsReport> = {}): MetricsReport {
  return {
    autoCloseRate: { closedCases: 3, failedCases: 4, rate: 0.75, note: '闭环率 75%（3/4 个用例）' },
    semantics: {
      numerator: 'closedCases：坏过、升级过、并且失败之后又跑通过的用例数',
      denominator: 'failedCases：至少失败过一次的用例数',
      unit: 'case',
      source: 'AUTO_CLOSE_RATE_SQL',
      rateDefinition: 'rate = closedCases / failedCases（0..1，四位小数）；failedCases=0 → rate=null',
    },
    generatedAt: '2026-12-09T02:00:00.000Z',
    ...overrides,
  };
}

describe('lib/metrics：自动闭环率（数据源 = GET /api/v1/metrics，用例链路 / 全库）', () => {
  it('不再用本地 run 级公式：源码里没有 autoCloseMetric，口径指向端点', () => {
    const source = readFileSync(new URL('./metrics.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/export function autoCloseMetric/u);
    expect(source).toContain('/api/v1/metrics');
  });

  it('端点有数据：0..1 换成百分比，分子/分母与口径原样取自后端（不按窗口重算）', () => {
    const metric = autoCloseRateFromEndpoint(metricsReport());
    expect(metric).toMatchObject({ numerator: 3, denominator: 4, rate: 75, closedCases: 3, failedCases: 4 });
    expect(metric.source).toBe('GET /api/v1/metrics');
    expect(formatPercent(metric.rate)).toBe('75%');
    expect(metric.numeratorDefinition).toContain('closedCases');
    expect(metric.denominatorDefinition).toContain('至少失败过一次的用例数');
    expect(metric.rateDefinition).toContain('failedCases=0');
    expect(metric.generatedAt).toBe('2026-12-09T02:00:00.000Z');
  });

  it('分母 > 0 且闭环 0：这是真实的 0%（与「未采集」区分）', () => {
    const metric = autoCloseRateFromEndpoint(
      metricsReport({ autoCloseRate: { closedCases: 0, failedCases: 2, rate: 0, note: null } }),
    );
    expect(metric.rate).toBe(0);
    expect(formatPercent(metric.rate)).toBe('0%');
  });

  it('failedCases=0（端点 rate=null）：未采集，不编 0%', () => {
    const metric = autoCloseRateFromEndpoint(
      metricsReport({ autoCloseRate: { closedCases: 0, failedCases: 0, rate: null, note: null } }),
    );
    expect(metric.rate).toBeNull();
    expect(formatPercent(metric.rate)).toBe('未采集');
    expect(metric.note).toContain('failedCases=0');
  });

  it('旧后端缺字段也不崩：计数兜底 0，分母 0 时 rate 仍为 null（显示未采集）', () => {
    const broken = { autoCloseRate: {}, semantics: {}, generatedAt: undefined } as unknown as MetricsReport;
    const metric = autoCloseRateFromEndpoint(broken);
    expect([metric.numerator, metric.denominator, metric.rate]).toEqual([0, 0, null]);
    expect(metric.note).toContain('未采集');
    expect(metric.source).toBe('GET /api/v1/metrics');
    expect(metric.denominatorDefinition.length).toBeGreaterThan(0);
  });

  it('0..1 → 百分比：两位小数四舍五入；null / 非有限数按未采集', () => {
    expect(rateFractionToPercent(0.8333)).toBe(83.33);
    expect(rateFractionToPercent(1)).toBe(100);
    expect(rateFractionToPercent(0)).toBe(0);
    expect(rateFractionToPercent(null)).toBeNull();
    expect(rateFractionToPercent(Number.NaN)).toBeNull();
  });
});

describe('lib/metrics：端点三态（有数据 / 端点失败 / 读取中）', () => {
  it('端点失败：kind=error（页面显示「未采集」），不回退本地公式', () => {
    const error = { code: 'HTTP_404', message: '资源不存在或已删除', httpStatus: 404 };
    expect(autoCloseRateStateOf({ data: null, error, loading: false })).toEqual({ kind: 'error', error });
  });

  it('有数据：kind=ready，指标按端点口径换算', () => {
    const state = autoCloseRateStateOf({ data: metricsReport(), error: null, loading: false });
    expect(state.kind).toBe('ready');
    if (state.kind !== 'ready') return;
    expect(state.metric.rate).toBe(75);
    expect(formatPercent(state.metric.rate)).toBe('75%');
  });

  it('既无数据也无错误：kind=loading（读取完成前不显示 0%）', () => {
    expect(autoCloseRateStateOf({ data: null, error: null, loading: true })).toEqual({ kind: 'loading' });
  });
});

describe('lib/metrics：产品结论误判率（证据门）', () => {
  it('只把 productDefect 申报计入分子/分母，违规规则全量计数', () => {
    const metric = evidenceGateMisjudgeMetric([
      run({
        id: 'r1',
        evidenceGate: {
          conclusion: 'productDefect',
          mode: 'enforce',
          verdict: 'fail',
          violations: [{ rule: 'PRODUCT_DEFECT_REQUIRES_E1_E2', message: '缺 E2' }],
          evidence: [],
        },
      }),
      run({
        id: 'r2',
        evidenceGate: {
          conclusion: 'productDefect',
          mode: 'enforce',
          verdict: 'pass',
          violations: [],
          evidence: [{ kind: 'crossChannelContrast', refs: ['m#1'], reproducibleRuns: 3 }],
        },
      }),
      run({
        id: 'r3',
        evidenceGate: {
          conclusion: 'automationChannel',
          mode: 'enforce',
          verdict: 'fail',
          violations: [{ rule: 'AUTOMATION_CHANNEL_REQUIRES_E1', message: '缺 E1' }],
          evidence: [],
        },
      }),
    ]);
    expect(metric.productDefectClaimed).toBe(2);
    expect(metric.productDefectRejected).toBe(1);
    expect(metric.rate).toBe(50);
    expect(metric.gatedRuns).toBe(3);
    expect(metric.totalViolations).toBe(2);
    expect(metric.violationsByRule.map((item) => item.rule)).toEqual([
      'AUTOMATION_CHANNEL_REQUIRES_E1',
      'PRODUCT_DEFECT_REQUIRES_E1_E2',
    ]);
  });

  it('没有申报时未采集（不显示 0%）', () => {
    const metric = evidenceGateMisjudgeMetric([run({ id: 'r1' })]);
    expect(metric.rate).toBeNull();
    expect(metric.gatedRuns).toBe(0);
    expect(metric.violationsByRule).toEqual([]);
  });
});

describe('lib/metrics：同层循环', () => {
  it('换通道或非 failed 轮次断链', () => {
    expect(longestSameChannelFailures([])).toBe(0);
    expect(
      longestSameChannelFailures([escalation('role', 'failed'), escalation('role', 'failed'), escalation('dispatch', 'failed')]),
    ).toBe(2);
    expect(
      longestSameChannelFailures([escalation('role', 'failed'), escalation('role', 'passed'), escalation('role', 'failed')]),
    ).toBe(1);
  });

  it('分布按峰值分桶，≥3 次记违规', () => {
    const distribution = sameChannelLoopDistribution([
      run({ id: 'r1', escalations: [escalation('role', 'failed')] }),
      run({ id: 'r2', escalations: [escalation('role', 'failed'), escalation('role', 'failed')] }),
      run({
        id: 'r3',
        escalations: [escalation('role', 'failed'), escalation('role', 'failed'), escalation('role', 'failed')],
      }),
    ]);
    expect(distribution.runsWithEscalations).toBe(3);
    expect(distribution.longestLoop).toBe(3);
    expect(distribution.violationRuns).toBe(1);
    expect(distribution.violationRunIds).toEqual(['r3']);
    expect(distribution.buckets.map((bucket) => bucket.runs)).toEqual([0, 1, 1, 1]);
  });

  it('没有升级轨迹时全部为 0（页面据此给未采集）', () => {
    const distribution = sameChannelLoopDistribution([run({ id: 'r1' })]);
    expect(distribution.runsWithEscalations).toBe(0);
    expect(distribution.violationRuns).toBe(0);
  });
});

describe('lib/metrics：通道矩阵复用率与通道诊断', () => {
  const withMatrix = run({
    id: 'r1',
    status: 'failed',
    contrastMatrix: matrix({
      runId: 'r1',
      verdict: 'channel',
      cells: [
        { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0 },
        { channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 },
      ],
    }),
  });

  it('复用率只数失败用例运行，另外单列矩阵总数与结论分布', () => {
    const metric = matrixReuseMetric([withMatrix, run({ id: 'r2', status: 'failed' }), run({ id: 'r3', status: 'passed' })]);
    expect(metric.failedCaseRuns).toBe(2);
    expect(metric.numerator).toBe(1);
    expect(metric.rate).toBe(50);
    expect(metric.matrices).toBe(1);
    expect(metric.verdicts).toEqual([
      { verdict: 'channel', count: 1 },
      { verdict: 'unstable', count: 0 },
      { verdict: 'noContrast', count: 0 },
    ]);
  });

  it('没有失败用例运行 → 未采集；有失败运行但无矩阵 → 真实的 0%（两者不能混）', () => {
    const noSample = matrixReuseMetric([run({ id: 'r1', status: 'passed' })]);
    expect(noSample.rate).toBeNull();
    expect(noSample.matrices).toBe(0);
    // 分母 = 1（有失败运行），分子 = 0：这是「确实一个矩阵都没有」的 0%，不能显示成未采集
    const zero = matrixReuseMetric([run({ id: 'r2', status: 'failed' })]);
    expect(zero.rate).toBe(0);
    expect(zero.denominator).toBe(1);
  });

  it('通道诊断按固定通道顺序汇总升级与矩阵', () => {
    const rows = channelDiagnosis([withMatrix], withMatrix.contrastMatrix);
    expect(rows.map((row) => row.channel)).toEqual(['role', 'dispatch', 'coord', 'networkWait']);
    expect(rows[0]).toMatchObject({ attempts: 0, failures: 0, matrixPass: 0, matrixFail: 3 });
    expect(rows[2]).toMatchObject({ matrixPass: 3, matrixFail: 0, netRequests: 3 });
    expect(hasChannelDiagnosis(rows)).toBe(true);
    expect(hasChannelDiagnosis(channelDiagnosis([run({ id: 'r2' })]))).toBe(false);
  });

  it('矩阵选择：按 id 命中，缺省取最新一个', () => {
    const runs = [
      run({ id: 'r1', contrastMatrix: matrix({ runId: 'r1' }) }),
      run({ id: 'r2', contrastMatrix: matrix({ runId: 'r2' }) }),
    ];
    expect(runsWithMatrix(runs)).toHaveLength(2);
    expect(pickMatrixRun(runs, 'r2')?.id).toBe('r2');
    expect(pickMatrixRun(runs, 'missing')?.id).toBe('r1');
    expect(pickMatrixRun([run({ id: 'r3' })], '')?.id).toBeUndefined();
  });
});

describe('lib/metrics：窗口摘要', () => {
  it('给出请求量 / 实际条数 / 时间范围 / 是否抓满', () => {
    const window = summarizeWindow(
      [
        run({ id: 'r2', requestedAt: '2026-12-09T03:00:00.000Z' }),
        run({ id: 'r1', requestedAt: '2026-12-08T03:00:00.000Z' }),
      ],
      2,
    );
    expect(window).toEqual({
      requested: 2,
      counted: 2,
      from: '2026-12-08T03:00:00.000Z',
      to: '2026-12-09T03:00:00.000Z',
      truncated: true,
    });
    expect(summarizeWindow([], 100)).toMatchObject({ counted: 0, from: null, to: null, truncated: false });
  });
});
