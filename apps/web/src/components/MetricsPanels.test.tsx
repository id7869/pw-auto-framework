import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ContrastMatrix } from '../api/types.ts';
import type {
  AutoCloseRateMetric,
  ChannelDiagnosisRow,
  EvidenceGateMetric,
  LoopDistribution,
  MetricWindow,
} from '../lib/metrics.ts';
import {
  AutoCloseRateCard,
  ChannelDiagnosisTable,
  ContrastMatrixTable,
  EvidenceGateViolationTable,
  LoopDistributionTable,
  MetricCard,
  MetricScopeBadge,
  MetricWindowNotice,
} from './MetricsPanels.tsx';

const window: MetricWindow = {
  requested: 100,
  counted: 2,
  from: '2026-12-08T03:00:00.000Z',
  to: '2026-12-09T03:00:00.000Z',
  truncated: false,
};

const loop: LoopDistribution = {
  buckets: [
    { key: 'none', label: '0 次（无同层连续失败）', runs: 0, violation: false },
    { key: 'one', label: '1 次', runs: 1, violation: false },
    { key: 'two', label: '2 次', runs: 0, violation: false },
    { key: 'many', label: '≥3 次（应被升级门禁拦住）', runs: 1, violation: true },
  ],
  runsWithEscalations: 2,
  violationRuns: 1,
  violationRunIds: ['run_bad_loop'],
  longestLoop: 3,
  maxAttemptsPerRound: 3,
};

const misjudge: EvidenceGateMetric = {
  numerator: 1,
  denominator: 2,
  rate: 50,
  gatedRuns: 2,
  productDefectClaimed: 2,
  productDefectRejected: 1,
  totalViolations: 3,
  violationsByRule: [{ rule: 'PRODUCT_DEFECT_REQUIRES_E1_E2', count: 2 }],
};

const matrix: ContrastMatrix = {
  runId: 'run_1',
  caseId: 'case_1',
  generatedAt: '2026-12-09T02:10:00.000Z',
  repeat: 3,
  cells: [
    { channel: 'role', input: 'fill', pass: 0, fail: 3, netRequests: 0, notes: ['客户名称回车后编码仍为空'] },
    { channel: 'coord', input: 'type', pass: 3, fail: 0, netRequests: 3 },
  ],
  verdict: 'channel',
  reasons: ['role 全失败而 coord 全通过：对照成立'],
  tags: ['probe', 'contrast-matrix'],
};

describe('components/MetricsPanels：指标卡', () => {
  it('有数据时展示百分比、分子/分母、目标与口径', () => {
    const html = renderToStaticMarkup(
      <MetricCard
        title="自动闭环率（C1）"
        metric={{ numerator: 3, denominator: 4, rate: 75 }}
        note="口径：升级后通过 / 失败用例运行"
        target="目标 ≥80%"
        tone="success"
      />,
    );
    expect(html).toContain('自动闭环率（C1）');
    expect(html).toContain('75%');
    expect(html).toContain('3 / 4');
    expect(html).toContain('目标 ≥80%');
    expect(html).toContain('口径：升级后通过 / 失败用例运行');
  });

  it('分母为 0 时显示「未采集」，并说明不是 0%', () => {
    const html = renderToStaticMarkup(
      <MetricCard
        title="产品结论误判率（证据门）"
        metric={{ numerator: 0, denominator: 0, rate: null }}
        note="口径：productDefect 被拒 / productDefect 申报"
        target="目标 0%"
        tone="neutral"
      />,
    );
    expect(html).toContain('未采集');
    expect(html).toContain('0 / 0');
    expect(html).toContain('不是 0%');
    expect(html).not.toContain('>0%<');
  });
});

describe('components/MetricsPanels：窗口与分布', () => {
  it('窗口说明带请求量、实际条数与时间范围', () => {
    const html = renderToStaticMarkup(<MetricWindowNotice window={window} />);
    expect(html).toContain('请求最近 100 次运行');
    expect(html).toContain('<strong>2</strong>');
    expect(html).toContain('已按实际条数统计');
    const truncated = renderToStaticMarkup(<MetricWindowNotice window={{ ...window, counted: 100, truncated: true }} />);
    expect(truncated).toContain('窗口已抓满');
  });

  it('同层循环：没有升级轨迹时为空态「未采集」', () => {
    const html = renderToStaticMarkup(
      <LoopDistributionTable
        distribution={{
          buckets: [],
          runsWithEscalations: 0,
          violationRuns: 0,
          violationRunIds: [],
          longestLoop: 0,
          maxAttemptsPerRound: 3,
        }}
      />,
    );
    expect(html).toContain('同层循环分布：未采集');
    expect(html).toContain('不显示 0');
  });

  it('同层循环：有违规时给出违规运行清单', () => {
    const html = renderToStaticMarkup(<LoopDistributionTable distribution={loop} />);
    expect(html).toContain('同层循环违规 1 条');
    expect(html).toContain('run_bad_loop');
    expect(html).toContain('HEAL_ESCALATION_REQUIRED');
    expect(html).toContain('≥3 次（应被升级门禁拦住）');
    expect(html).toContain('违规');
  });

  it('同层循环：无违规时给达标结论', () => {
    const html = renderToStaticMarkup(
      <LoopDistributionTable distribution={{ ...loop, violationRuns: 0, violationRunIds: [], longestLoop: 2 }} />,
    );
    expect(html).toContain('没有同层循环违规');
    expect(html).toContain('最长同层连续失败');
  });

  it('证据门违规：未申报时「未采集」，0 违规与有违规分开表达', () => {
    const empty = renderToStaticMarkup(
      <EvidenceGateViolationTable metric={{ ...misjudge, gatedRuns: 0, violationsByRule: [], totalViolations: 0 }} />,
    );
    expect(empty).toContain('证据门违规：未采集');
    const clean = renderToStaticMarkup(
      <EvidenceGateViolationTable metric={{ ...misjudge, violationsByRule: [], totalViolations: 0 }} />,
    );
    expect(clean).toContain('违规 0 条');
    const dirty = renderToStaticMarkup(<EvidenceGateViolationTable metric={misjudge} />);
    expect(dirty).toContain('PRODUCT_DEFECT_REQUIRES_E1_E2');
    expect(dirty).toContain('<td>2</td>');
  });
});

describe('components/MetricsPanels：通道矩阵', () => {
  it('没有矩阵时为空态「未采集」并说明不据此下通道结论', () => {
    const html = renderToStaticMarkup(<ContrastMatrixTable matrix={undefined} />);
    expect(html).toContain('通道矩阵：未采集');
    expect(html).toContain('不下通道结论');
  });

  it('有矩阵时逐格展示 通道 / 输入 / 通过 / 失败 / 业务请求数，并高亮对照通道', () => {
    const html = renderToStaticMarkup(<ContrastMatrixTable matrix={matrix} />);
    expect(html).toContain('通道问题（对照成立）');
    expect(html).toContain('role 全失败而 coord 全通过：对照成立');
    expect(html).toContain('role（R0）');
    expect(html).toContain('一次填充（fill）');
    expect(html).toContain('逐字输入（type）');
    expect(html).toContain('可通过通道');
    expect(html).toContain('失败通道');
    expect(html).toContain('matrix-row-passing');
    expect(html).toContain('每格重复 3 次');
    expect(html).toContain('客户名称回车后编码仍为空');
  });

  it('通道诊断：没有升级轨迹也没有矩阵时为空态', () => {
    const emptyRows: ChannelDiagnosisRow[] = [
      { channel: 'role', attempts: 0, failures: 0, matrixPass: 0, matrixFail: 0, netRequests: 0 },
    ];
    expect(renderToStaticMarkup(<ChannelDiagnosisTable rows={emptyRows} maxAttemptsPerRound={3} />)).toContain(
      '通道诊断：未采集',
    );
  });

  it('通道诊断：逐通道给出尝试 / 失败与矩阵列，达上限标红', () => {
    const rows: ChannelDiagnosisRow[] = [
      { channel: 'role', attempts: 3, failures: 3, matrixPass: 0, matrixFail: 3, netRequests: 0 },
      { channel: 'coord', attempts: 0, failures: 0, matrixPass: 3, matrixFail: 0, netRequests: 3 },
    ];
    const html = renderToStaticMarkup(<ChannelDiagnosisTable rows={rows} maxAttemptsPerRound={3} />);
    expect(html).toContain('通道诊断报告');
    expect(html).toContain('role（R0）');
    expect(html).toContain('coord（R2）');
    expect(html).toContain('达到同层上限，应升级');
    expect(html).toContain('达标');
  });
});

// B2（评审）：自动闭环率只信后端端点 —— 有数据 / 无数据 / 端点失败三态都不能崩、不能编 0%
const endpointMetric: AutoCloseRateMetric = {
  numerator: 3,
  denominator: 4,
  rate: 75,
  closedCases: 3,
  failedCases: 4,
  note: '闭环率 75%（3/4 个用例）',
  source: 'GET /api/v1/metrics',
  numeratorDefinition: 'closedCases：坏过、升级过、并且失败之后又跑通过的用例数',
  denominatorDefinition: 'failedCases：至少失败过一次的用例数',
  rateDefinition: 'rate = closedCases / failedCases；failedCases=0 → null（未采集）',
  generatedAt: '2026-12-09T02:00:00.000Z',
};

describe('components/MetricsPanels：自动闭环率卡（端点口径，B2）', () => {
  it('有数据：百分比 + 分子/分母 + 用例链路口径 + 数据来源 + 目标', () => {
    const html = renderToStaticMarkup(
      <AutoCloseRateCard state={{ kind: 'ready', metric: endpointMetric }} target="目标 ≥80%" />,
    );
    expect(html).toContain('自动闭环率（C1）');
    expect(html).toContain('75%');
    expect(html).toContain('3 / 4');
    expect(html).toContain('用例链路（全库，GET /api/v1/metrics）');
    expect(html).toContain('目标 ≥80%');
    expect(html).toContain('端点说明：闭环率 75%（3/4 个用例）');
    expect(html).toContain('端点生成时间');
    expect(html).toContain('closedCases');
  });

  it('端点无数据（failedCases=0）：显示「未采集」并说明闭环率不成立（不是 0%）', () => {
    const empty = {
      ...endpointMetric,
      numerator: 0,
      denominator: 0,
      rate: null,
      closedCases: 0,
      failedCases: 0,
      note: '还没有失败用例（failedCases=0）：闭环率不成立，返回 null 而不是 0%',
    };
    const html = renderToStaticMarkup(<AutoCloseRateCard state={{ kind: 'ready', metric: empty }} target="目标 ≥80%" />);
    expect(html).toContain('未采集');
    expect(html).toContain('failedCases=0');
    expect(html).toContain('不是 0%');
    expect(html).not.toContain('>0%<');
  });

  it('端点失败：未采集 + 错误码 + 明确不回退本地公式，不显示 0%', () => {
    const html = renderToStaticMarkup(
      <AutoCloseRateCard
        state={{ kind: 'error', error: { code: 'HTTP_404', message: '资源不存在或已删除', httpStatus: 404 } }}
        target="目标 ≥80%"
      />,
    );
    expect(html).toContain('未采集');
    expect(html).toContain('HTTP_404');
    expect(html).toContain('资源不存在或已删除');
    expect(html).toContain('不回退');
    expect(html).toContain('不是 0%');
    expect(html).not.toContain('>0%<');
  });

  it('读取中：未采集，读取完成前不先给百分比', () => {
    const html = renderToStaticMarkup(<AutoCloseRateCard state={{ kind: 'loading' }} target="目标 ≥80%" />);
    expect(html).toContain('正在读取 GET /api/v1/metrics');
    expect(html).toContain('未采集');
    expect(html).not.toContain('>0%<');
  });

  it('口径徽标：用例链路（全库）与窗口（不是全库）分开标注', () => {
    expect(renderToStaticMarkup(<MetricScopeBadge scope="caseChain" />)).toContain(
      '用例链路（全库，GET /api/v1/metrics）',
    );
    expect(renderToStaticMarkup(<MetricScopeBadge scope="window" />)).toContain('不是全库');
  });
});
