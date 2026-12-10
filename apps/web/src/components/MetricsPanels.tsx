/**
 * P2 度量看板组件（plan §9）：指标卡（分子/分母/口径/时间窗）、同层循环分布、
 * 证据门违规规则表、通道矩阵表格（channel × input × pass/fail/netRequests + verdict 高亮）、
 * 通道诊断报告（升级轨迹 + 矩阵按通道汇总）。
 *
 * 纪律：
 * - 只展示后端产出的事实（run.escalations / run.evidenceGate / run.contrastMatrix 与窗口聚合），
 *   前端不重新判定通道、不重新判定证据门；
 * - 没有数据一律「未采集」，不显示 0% 或「无问题」；
 * - 每个数字都必须能和口径说明一起读到（分子/分母/时间窗由调用方传入并原样展示）。
 */
import type { ReactNode } from 'react';
import { CONTRAST_VERDICT_LABELS } from '@pw-auto/contracts';
import type { ContrastMatrix, EscalationChannel } from '../api/types.ts';
import { formatDateTime } from '../lib/format.ts';
import {
  CONTRAST_INPUT_LABELS,
  CONTRAST_VERDICT_HINTS,
  CONTRAST_VERDICT_TONES,
  ESCALATION_CHANNEL_SHORT_LABELS,
  NOT_COLLECTED,
} from '../lib/labels.ts';
import type {
  AutoCloseRateState,
  ChannelDiagnosisRow,
  EvidenceGateMetric,
  LoopDistribution,
  MetricWindow,
  RateMetric,
} from '../lib/metrics.ts';
import { formatPercent, hasChannelDiagnosis } from '../lib/metrics.ts';
import type { Tone } from '../lib/labels.ts';
import {
  METRIC_AUTO_CLOSE_NOTE,
  METRIC_ENDPOINT_UNAVAILABLE_NOTE,
  METRIC_SCOPE_LABELS,
} from '../lib/labels.ts';
import { Badge, Card, EmptyState, ErrorState, KeyValueList, Notice, TableWrap } from './ui.tsx';

/**
 * 指标卡：数值 + 分子/分母 + 目标 + 口径 + 时间窗。
 * metric.rate === null（分母为 0）时展示「未采集」，并明确「不是 0%」。
 */
export function MetricCard({
  title,
  description,
  metric,
  note,
  target,
  tone,
  extraItems = [],
  emptyHint = '窗口内没有符合条件的运行（分母为 0）：这里显示「未采集」，不是 0%。',
}: {
  title: string;
  description?: string;
  metric: RateMetric;
  note: string;
  target: string;
  tone: Tone;
  extraItems?: { label: string; value: ReactNode }[];
  emptyHint?: string;
}) {
  const collected = metric.rate !== null;
  return (
    <Card title={title} description={description}>
      <p className="metric-value">
        {collected ? (
          <Badge tone={tone}>{formatPercent(metric.rate)}</Badge>
        ) : (
          <Badge tone="neutral">{NOT_COLLECTED}</Badge>
        )}
      </p>
      <KeyValueList
        ariaLabel={title + '口径'}
        items={[
          { label: '分子 / 分母', value: String(metric.numerator) + ' / ' + String(metric.denominator) },
          { label: '目标', value: target },
          ...extraItems,
          { label: '口径', value: <span className="muted">{note}</span> },
        ]}
      />
      {collected ? null : <p className="muted">{emptyHint}</p>}
    </Card>
  );
}

/**
 * 口径徽标：两类口径必须分开标注（B2）。
 * 「用例链路（全库）」= 后端只读端点算好的数；「最近 N 次运行」= 前端窗口聚合，窗口 ≠ 全库。
 */
export function MetricScopeBadge({ scope }: { scope: 'caseChain' | 'window' }) {
  return <Badge tone={scope === 'caseChain' ? 'info' : 'neutral'}>{METRIC_SCOPE_LABELS[scope]}</Badge>;
}

/** 「未采集」的占位指标：端点失败 / 加载中时用它，绝不填 0 */
const NOT_COLLECTED_METRIC: RateMetric = { numerator: 0, denominator: 0, rate: null };

/**
 * 自动闭环率卡（B2）：数字只来自后端只读端点 GET /api/v1/metrics（用例链路、全库）。
 *
 * 三种情况都降级成「未采集」而不是 0%：
 * 1) 正在读端点；2) 端点不可用（404 / 网络 / 5xx）；3) 端点返回 failedCases=0（闭环率不成立）。
 * 前端不再用窗口内的 run 列表自己算这个比率 —— run 级公式与后端口径不同，不能冒充后端结论。
 */
export function AutoCloseRateCard({
  state,
  target,
  onRetry,
}: {
  state: AutoCloseRateState;
  target: string;
  onRetry?: () => void;
}) {
  const title = '自动闭环率（C1）';
  const description = '失败用例经升级换通道后最终跑通的用例占比（plan §9 目标 ≥80%）；口径 = 用例链路、全库。';
  if (state.kind === 'error') {
    return (
      <Card title={title} description={description}>
        <p className="metric-value">
          <Badge tone="neutral">{NOT_COLLECTED}</Badge>
        </p>
        <KeyValueList
          ariaLabel={title + '口径'}
          items={[
            { label: '统计口径', value: <MetricScopeBadge scope="caseChain" /> },
            { label: '数据来源', value: 'GET /api/v1/metrics' },
            { label: '目标', value: target },
            { label: '口径', value: <span className="muted">{METRIC_ENDPOINT_UNAVAILABLE_NOTE}</span> },
          ]}
        />
        <ErrorState
          error={state.error}
          title="自动闭环率端点读取失败：显示「未采集」，不是 0%"
          onRetry={onRetry}
        />
      </Card>
    );
  }
  const ready = state.kind === 'ready';
  const metric: RateMetric = ready ? state.metric : NOT_COLLECTED_METRIC;
  const note = ready && state.metric.note !== ''
    ? METRIC_AUTO_CLOSE_NOTE + ' 端点说明：' + state.metric.note
    : METRIC_AUTO_CLOSE_NOTE;
  const extraItems: { label: string; value: ReactNode }[] = [
    { label: '统计口径', value: <MetricScopeBadge scope="caseChain" /> },
    { label: '数据来源', value: 'GET /api/v1/metrics' },
  ];
  if (ready) {
    extraItems.push({
      label: '口径定义',
      value: (
        <span className="muted">
          {state.metric.numeratorDefinition}；{state.metric.denominatorDefinition}
        </span>
      ),
    });
    if (state.metric.generatedAt !== '') {
      extraItems.push({ label: '端点生成时间', value: formatDateTime(state.metric.generatedAt) });
    }
  }
  return (
    <MetricCard
      title={title}
      description={description}
      metric={metric}
      note={note}
      target={target}
      tone={metric.rate === null ? 'neutral' : metric.rate >= 80 ? 'success' : 'warning'}
      extraItems={extraItems}
      emptyHint={
        ready
          ? '端点返回 failedCases=0：还没有失败用例，闭环率不成立（不是 0%）。'
          : '正在读取 GET /api/v1/metrics…读取完成前显示「未采集」，不显示 0%。'
      }
    />
  );
}

/** 统计窗口说明（只约束窗口口径的三类指标：窗口 ≠ 全库） */
export function MetricWindowNotice({ window }: { window: MetricWindow }) {
  const range =
    window.from === null || window.to === null
      ? '无数据'
      : formatDateTime(window.from) + ' → ' + formatDateTime(window.to);
  return (
    <Notice tone={window.truncated ? 'info' : 'warning'} title="统计窗口">
      <p>
        请求最近 {String(window.requested)} 次运行，实际计入 <strong>{String(window.counted)}</strong> 次；
        时间范围：{range}
        {window.truncated ? '（窗口已抓满，数字只代表该窗口，不代表更早的历史）' : '（窗口内运行数不足，已按实际条数统计）'}。
      </p>
      <p className="muted">
        口径：按下发顺序取最近 N 次运行（requestedAt 倒序）；分页上限 100 条/页，看板会逐页取满所选窗口。
      </p>
    </Notice>
  );
}

/** 同层循环次数分布（0 / 1 / 2 / ≥3；≥3 视为门禁违规） */
export function LoopDistributionTable({ distribution }: { distribution: LoopDistribution }) {
  if (distribution.runsWithEscalations === 0) {
    return (
      <EmptyState
        title={'同层循环分布：' + NOT_COLLECTED}
        description="窗口内没有任何带 escalations 的运行：没有升级轨迹就无法统计同层循环，这里不显示 0。"
      />
    );
  }
  return (
    <>
      {distribution.violationRuns === 0 ? (
        <Notice tone="success" title="没有同层循环违规">
          窗口内 {String(distribution.runsWithEscalations)} 条带升级轨迹的运行，最长同层连续失败{' '}
          {String(distribution.longestLoop)} 次（门禁要求 ≤{String(distribution.maxAttemptsPerRound - 1)} 次，第{' '}
          {String(distribution.maxAttemptsPerRound)} 次必须升级）。
        </Notice>
      ) : (
        <Notice tone="danger" title={'同层循环违规 ' + String(distribution.violationRuns) + ' 条'}>
          <p>
            这些运行在同一通道连续失败达到 {String(distribution.maxAttemptsPerRound)} 次仍未升级，应被
            「升级门禁」以 409 HEAL_ESCALATION_REQUIRED 拦下：
          </p>
          <ul className="tight-list">
            {distribution.violationRunIds.map((runId) => (
              <li key={runId}>
                <code className="mono break-all">{runId}</code>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <TableWrap label="同层循环次数分布">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">同层连续失败次数</th>
              <th scope="col">运行数</th>
              <th scope="col">判定</th>
            </tr>
          </thead>
          <tbody>
            {distribution.buckets.map((bucket) => (
              <tr key={bucket.key}>
                <td>{bucket.label}</td>
                <td>{bucket.runs}</td>
                <td>
                  {bucket.violation ? (
                    <Badge tone="danger">违规</Badge>
                  ) : (
                    <span className="muted">达标</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </>
  );
}

/** 证据门违规按规则码分组（定位「误判是哪一类缺口」） */
export function EvidenceGateViolationTable({ metric }: { metric: EvidenceGateMetric }) {
  if (metric.gatedRuns === 0) {
    return (
      <EmptyState
        title={'证据门违规：' + NOT_COLLECTED}
        description="窗口内没有申报过 evidenceGate 的运行：没有申报就没有违规记录，这里不显示 0 条。"
      />
    );
  }
  if (metric.violationsByRule.length === 0) {
    return (
      <p className="muted">
        窗口内 {String(metric.gatedRuns)} 条运行申报了证据门，违规 0 条（每条结论都满足证据要求）。
      </p>
    );
  }
  return (
    <TableWrap label="证据门违规规则分布">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">规则码</th>
            <th scope="col">违规条数</th>
          </tr>
        </thead>
        <tbody>
          {metric.violationsByRule.map((item) => (
            <tr key={item.rule}>
              <td className="mono break-all">{item.rule}</td>
              <td>{item.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

function channelsOf(matrix: ContrastMatrix): EscalationChannel[] {
  const ordered: EscalationChannel[] = [];
  for (const cell of matrix.cells) {
    if (!ordered.includes(cell.channel)) ordered.push(cell.channel);
  }
  return ordered;
}

/** 全通过通道（该通道所有格 pass>0 且 fail=0） */
function passingChannels(matrix: ContrastMatrix): EscalationChannel[] {
  return channelsOf(matrix).filter((channel) => {
    const cells = matrix.cells.filter((cell) => cell.channel === channel);
    return cells.length > 0 && cells.every((cell) => cell.fail === 0 && cell.pass > 0);
  });
}

/** 全失败通道（该通道所有格 fail>0 且 pass=0） */
function failingChannels(matrix: ContrastMatrix): EscalationChannel[] {
  return channelsOf(matrix).filter((channel) => {
    const cells = matrix.cells.filter((cell) => cell.channel === channel);
    return cells.length > 0 && cells.every((cell) => cell.pass === 0 && cell.fail > 0);
  });
}

/**
 * 通道矩阵表格：通道 × 输入方式 × 通过/失败/业务请求数。
 * verdict=channel 时**高亮**「可通过通道」与「失败通道」两行，让「换通道就好」一眼可见。
 */
export function ContrastMatrixTable({ matrix }: { matrix?: ContrastMatrix }) {
  if (matrix === undefined) {
    return (
      <EmptyState
        title={'通道矩阵：' + NOT_COLLECTED}
        description="该运行还没有跑通道探针（POST /api/v1/runs/{runId}/probe）。没有矩阵时不下通道结论。"
      />
    );
  }
  const passing = matrix.verdict === 'channel' ? passingChannels(matrix) : [];
  const failing = matrix.verdict === 'channel' ? failingChannels(matrix) : [];
  const verdictTone = CONTRAST_VERDICT_TONES[matrix.verdict] ?? 'neutral';
  return (
    <>
      <Notice tone={verdictTone} title={CONTRAST_VERDICT_LABELS[matrix.verdict] ?? matrix.verdict}>
        <p>{CONTRAST_VERDICT_HINTS[matrix.verdict] ?? '按后端判定呈现，不在前端重算。'}</p>
        {matrix.reasons.length > 0 ? (
          <ul className="tight-list">
            {matrix.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        ) : null}
        <p className="muted">
          每格重复 {String(matrix.repeat)} 次 · 生成于 {formatDateTime(matrix.generatedAt)}
          {matrix.tags === undefined || matrix.tags.length === 0 ? '' : ' · 标签：' + matrix.tags.join('、')}
        </p>
      </Notice>
      <TableWrap label="通道矩阵">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">通道</th>
              <th scope="col">输入方式</th>
              <th scope="col">通过</th>
              <th scope="col">失败</th>
              <th scope="col">业务请求数</th>
              <th scope="col">标注</th>
              <th scope="col">失败摘要</th>
            </tr>
          </thead>
          <tbody>
            {matrix.cells.map((cell, index) => {
              const highlight = passing.includes(cell.channel)
                ? 'passing'
                : failing.includes(cell.channel)
                  ? 'failing'
                  : null;
              return (
                <tr
                  key={cell.channel + ':' + cell.input + ':' + String(index)}
                  className={highlight === null ? undefined : 'matrix-row-' + highlight}
                >
                  <td>{ESCALATION_CHANNEL_SHORT_LABELS[cell.channel] ?? cell.channel}</td>
                  <td>{CONTRAST_INPUT_LABELS[cell.input] ?? cell.input}</td>
                  <td>{cell.pass}</td>
                  <td>{cell.fail}</td>
                  <td>{cell.netRequests}</td>
                  <td>
                    {highlight === 'passing' ? (
                      <Badge tone="success">可通过通道</Badge>
                    ) : highlight === 'failing' ? (
                      <Badge tone="danger">失败通道</Badge>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td>
                    {cell.notes === undefined || cell.notes.length === 0 ? (
                      <span className="muted">—</span>
                    ) : (
                      <details>
                        <summary>{String(cell.notes.length)} 条</summary>
                        <ul className="tight-list">
                          {cell.notes.map((note, noteIndex) => (
                            <li key={String(noteIndex) + ':' + note.slice(0, 40)}>{note}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </>
  );
}

/**
 * 通道诊断报告：逐通道的升级尝试 / 失败 + 所选矩阵的通过 / 失败 / 业务请求数。
 * 没有升级轨迹也没有矩阵时给「未采集」，不显示一排 0。
 */
export function ChannelDiagnosisTable({
  rows,
  maxAttemptsPerRound,
}: {
  rows: readonly ChannelDiagnosisRow[];
  maxAttemptsPerRound: number;
}) {
  if (!hasChannelDiagnosis(rows)) {
    return (
      <EmptyState
        title={'通道诊断：' + NOT_COLLECTED}
        description="窗口内既没有升级轨迹（escalations），所选运行也没有通道矩阵。没有对照证据时不做通道归因。"
      />
    );
  }
  return (
    <TableWrap label="通道诊断报告">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">通道</th>
            <th scope="col">升级次数</th>
            <th scope="col">失败次数</th>
            <th scope="col">矩阵通过</th>
            <th scope="col">矩阵失败</th>
            <th scope="col">业务请求数</th>
            <th scope="col">判定</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.channel}>
              <td>{ESCALATION_CHANNEL_SHORT_LABELS[row.channel] ?? row.channel}</td>
              <td>{row.attempts}</td>
              <td>{row.failures}</td>
              <td>{row.matrixPass}</td>
              <td>{row.matrixFail}</td>
              <td>{row.netRequests}</td>
              <td>
                {row.failures >= maxAttemptsPerRound ? (
                  <Badge tone="danger">达到同层上限，应升级</Badge>
                ) : row.attempts === 0 && row.matrixPass + row.matrixFail === 0 ? (
                  <span className="muted">未采集</span>
                ) : (
                  <span className="muted">达标</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}
