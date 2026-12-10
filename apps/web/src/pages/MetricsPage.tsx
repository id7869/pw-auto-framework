/**
 * 度量看板（plan §9 验收指标）：自动闭环率 / 产品结论误判率 / 同层循环次数分布 / 通道矩阵复用率，
 * 并把所选运行的 contrastMatrix 以表格呈现（通道 × 输入 × 通过 / 失败 / 业务请求数 + verdict 高亮）。
 *
 * **两类口径必须分开读**（B2）：
 * 1. 自动闭环率：读后端只读端点 GET /api/v1/metrics（用例链路、全库）；前端只做百分比换算，
 *    端点不可用 / 无数据一律显示「未采集」，不回退本地 run 级公式，也不显示 0%；
 * 2. 其余三类：读 GET /api/v1/runs 的分页窗口，按「最近 N 次运行」聚合 —— **窗口 ≠ 全库**，
 *    必须把窗口与分子/分母一起展示，禁止裸报百分比，也不得把前端窗口聚合说成后端统计口径。
 */
import type { ApiResult } from '../api/http.ts';
import type { MetricsReport, Run } from '../api/types.ts';
import { useState } from 'react';
import { ESCALATION_OPTIONS_DEFAULTS } from '@pw-auto/contracts';
import { useApi } from '../api/context.tsx';
import type { Api } from '../api/endpoints.ts';
import {
  AutoCloseRateCard,
  ChannelDiagnosisTable,
  ContrastMatrixTable,
  EvidenceGateViolationTable,
  LoopDistributionTable,
  MetricCard,
  MetricScopeBadge,
  MetricWindowNotice,
} from '../components/MetricsPanels.tsx';
import {
  Card,
  ErrorState,
  KeyValueList,
  LoadingState,
  PageHeader,
  ReloadButton,
  SelectField,
} from '../components/ui.tsx';
import { useApiResource } from '../hooks/use-api-resource.ts';
import {
  METRIC_LOOP_NOTE,
  METRIC_MATRIX_REUSE_NOTE,
  METRIC_MISJUDGE_NOTE,
  METRIC_SCOPE_LABELS,
  METRIC_TARGETS,
  METRIC_WINDOW_NOTE,
} from '../lib/labels.ts';
import {
  autoCloseRateStateOf,
  channelDiagnosis,
  evidenceGateMisjudgeMetric,
  matrixReuseMetric,
  pickMatrixRun,
  ratioMetric,
  runsWithMatrix,
  sameChannelLoopDistribution,
  summarizeWindow,
} from '../lib/metrics.ts';

/** 可选窗口（运行条数）：接口分页上限 100 条/页，看板逐页取满 */
export const WINDOW_SIZES = [100, 200, 300] as const;
const PAGE_SIZE = 100;
const MAX_PAGES = 20;

/**
 * 取「最近 N 次运行」窗口：按 requestedAt 倒序逐页取，直到取满窗口或没有更多。
 * 任一分页失败即整体失败（宁可报错，也不用半个窗口冒充全窗口）。
 */
export async function loadRunWindow(api: Pick<Api, 'listRuns'>, size: number): Promise<ApiResult<Run[]>> {
  const collected: Run[] = [];
  let cursor: string | undefined;
  const maxPages = Math.min(MAX_PAGES, Math.ceil(size / PAGE_SIZE) + 1);
  for (let page = 0; page < maxPages && collected.length < size; page++) {
    const result = await api.listRuns({
      limit: PAGE_SIZE,
      order: 'desc',
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (!result.ok) return result;
    collected.push(...result.data.items);
    const next = result.data.nextCursor;
    if (!result.data.hasMore || next === null) break;
    cursor = next;
  }
  return { ok: true, data: collected.slice(0, size) };
}

/**
 * 自动闭环率取数（B2）：独立资源，端点失败只影响这一张卡（不影响窗口指标，反之亦然）。
 * 单独导出是为了能在没有 DOM 的环境里覆盖「端点有数据 / 端点失败」两种返回。
 */
export function loadAutoCloseRate(api: Pick<Api, 'metrics'>): Promise<ApiResult<MetricsReport>> {
  return api.metrics();
}

export function MetricsPage() {
  const api = useApi();
  const [windowSize, setWindowSize] = useState<number>(WINDOW_SIZES[0]);
  const runs = useApiResource<Run[]>(() => loadRunWindow(api, windowSize), [windowSize]);
  /** 闭环率是端点口径（全库、用例链路），与窗口无关：单独取数，失败不影响窗口指标 */
  const autoCloseResource = useApiResource<MetricsReport>(() => loadAutoCloseRate(api), []);
  const [matrixRunId, setMatrixRunId] = useState('');

  const window = summarizeWindow(runs.data ?? [], windowSize);
  const autoCloseState = autoCloseRateStateOf(autoCloseResource);
  const misjudge = evidenceGateMisjudgeMetric(runs.data ?? []);
  const loop = sameChannelLoopDistribution(runs.data ?? []);
  const reuse = matrixReuseMetric(runs.data ?? []);
  const matrixRuns = runsWithMatrix(runs.data ?? []);
  const selected = pickMatrixRun(runs.data ?? [], matrixRunId);
  const diagnosis = channelDiagnosis(runs.data ?? [], selected?.contrastMatrix);
  const loopMetric = ratioMetric(loop.violationRuns, loop.runsWithEscalations);
  const maxAttemptsPerRound = ESCALATION_OPTIONS_DEFAULTS.maxAttemptsPerRound;
  /** 窗口口径的三类指标：每张卡都必须能单独读到时间窗（不能只在页面顶部出现） */
  const scope = '最近 ' + String(windowSize) + ' 次运行（实际计入 ' + String(window.counted) + ' 次）';

  return (
    <div className="page">
      <PageHeader
        title="度量看板"
        description="方案 §9 的验收指标：每个数字都带分子 / 分母与口径。自动闭环率读后端端点（用例链路、全库）；其余三类按「最近 N 次运行」窗口统计（窗口 ≠ 全库）。分母为 0 或端点不可用时显示「未采集」，不显示 0%。"
        actions={
          <ReloadButton
            onClick={() => {
              runs.reload();
              autoCloseResource.reload();
            }}
            label="刷新指标"
          />
        }
      />

      <Card
        title="统计窗口"
        description="窗口只约束下面三类指标（误判率 / 同层循环 / 矩阵复用率）：按 GET /api/v1/runs 分页取最近 N 次运行。窗口条数越大越接近全库，但始终不是全库；自动闭环率不在此列。"
        actions={
          <SelectField
            id="metrics-window"
            label="窗口大小"
            value={String(windowSize)}
            onChange={(value) => setWindowSize(Number(value))}
            options={WINDOW_SIZES.map((size) => ({ value: String(size), label: '最近 ' + String(size) + ' 次运行' }))}
          />
        }
      >
        {runs.error ? (
          <ErrorState error={runs.error} title="运行窗口读取失败" onRetry={runs.reload} />
        ) : runs.loading && runs.data === null ? (
          <LoadingState label="正在统计运行窗口…" />
        ) : (
          <MetricWindowNotice window={window} />
        )}
        <p className="muted">{METRIC_WINDOW_NOTE}</p>
        <KeyValueList
          ariaLabel="两类统计口径"
          items={[
            { label: '自动闭环率', value: <MetricScopeBadge scope="caseChain" /> },
            { label: '其余三类指标', value: <MetricScopeBadge scope="window" /> },
          ]}
        />
      </Card>

      <div className="two-col-cards">
        <AutoCloseRateCard
          state={autoCloseState}
          target={METRIC_TARGETS.autoClose}
          onRetry={autoCloseResource.reload}
        />
        <MetricCard
          title="产品结论误判率（证据门）"
          description="申报 productDefect 却被证据门判为「证据不足」的比例（目标 0%：每一次都应被拦下）。"
          metric={misjudge}
          note={METRIC_MISJUDGE_NOTE}
          target={METRIC_TARGETS.misjudge}
          tone={misjudge.rate === null ? 'neutral' : misjudge.rate === 0 ? 'success' : 'danger'}
          extraItems={[
            { label: '统计口径', value: <MetricScopeBadge scope="window" /> },
            { label: '统计窗口', value: scope },
            { label: '申报证据门的运行', value: String(misjudge.gatedRuns) },
            { label: '违规条数（全部结论）', value: String(misjudge.totalViolations) },
          ]}
          emptyHint="窗口内没有申报过 productDefect 的运行：显示「未采集」，不代表误判率为 0%。"
        />
        <MetricCard
          title="同层循环违规率"
          description="同一通道连续失败达到门禁上限（第 3 次必须升级）的运行比例；分布见下方表格。"
          metric={loopMetric}
          note={METRIC_LOOP_NOTE}
          target={METRIC_TARGETS.loop}
          tone={loopMetric.rate === null ? 'neutral' : loopMetric.rate === 0 ? 'success' : 'danger'}
          extraItems={[
            { label: '统计口径', value: <MetricScopeBadge scope="window" /> },
            { label: '统计窗口', value: scope },
            { label: '带升级轨迹的运行', value: String(loop.runsWithEscalations) },
            { label: '最长同层连续失败', value: String(loop.longestLoop) + ' 次' },
          ]}
          emptyHint="窗口内没有任何带 escalations 的运行：显示「未采集」，不代表没有同层循环。"
        />
        <MetricCard
          title="通道矩阵复用率"
          description="失败用例运行中已带 contrastMatrix 的比例（矩阵常驻、可回放，不必重跑探针）。"
          metric={reuse}
          note={METRIC_MATRIX_REUSE_NOTE}
          target={METRIC_TARGETS.matrixReuse}
          tone={reuse.rate === null ? 'neutral' : reuse.rate >= 100 ? 'success' : 'warning'}
          extraItems={[
            { label: '统计口径', value: <MetricScopeBadge scope="window" /> },
            { label: '统计窗口', value: scope },
            { label: '窗口内矩阵总数', value: String(reuse.matrices) },
            {
              label: '矩阵结论分布',
              value: reuse.verdicts
                .map((item) => item.verdict + ' ' + String(item.count))
                .join(' · '),
            },
          ]}
          emptyHint="窗口内没有失败用例运行：显示「未采集」，不代表矩阵覆盖为 0%。"
        />
      </div>

      <Card
        title="同层循环次数分布"
        description="每条运行取「同通道连续失败」的峰值：0 / 1 / 2 达标，≥3 属于门禁违规（第 3 次必须换通道）。"
      >
        <LoopDistributionTable distribution={loop} />
      </Card>

      <Card
        title="证据门违规规则分布"
        description="按稳定规则码分组，用来看「误判是哪一类缺口」：缺 E1 对照 / 缺 E2 产物 / 可复现次数不足。"
      >
        <EvidenceGateViolationTable metric={misjudge} />
      </Card>

      <Card
        title="通道矩阵（通道 × 输入 × 复现次数）"
        description="矩阵来自该运行的运行期探针结果（常驻证据，可直接回放）；verdict=通道问题时高亮「可通过通道」与「失败通道」。"
        actions={
          <SelectField
            id="metrics-matrix-run"
            label="选择运行"
            value={selected?.id ?? ''}
            onChange={(value) => setMatrixRunId(value)}
            options={matrixRuns.map((run) => ({
              value: run.id,
              label: run.id + '（' + run.status + '）',
            }))}
            emptyLabel={matrixRuns.length === 0 ? '窗口内没有带矩阵的运行' : undefined}
            disabled={matrixRuns.length === 0}
          />
        }
      >
        <ContrastMatrixTable matrix={selected?.contrastMatrix} />
      </Card>

      <Card
        title="通道诊断报告"
        description="逐通道：窗口内的升级尝试 / 失败次数 + 所选矩阵的通过 / 失败 / 业务请求数。"
      >
        <ChannelDiagnosisTable rows={diagnosis} maxAttemptsPerRound={maxAttemptsPerRound} />
      </Card>
    </div>
  );
}
