/**
 * 失败诊断（plan §4.2 失败分类器 v2）呈现：类别中文名 + 证据摘要 + 建议动作。
 *
 * 纪律：
 * - 只展示后端回填的 diagnosis（规则推断）；前端不重新分类、不改写原始证据片段；
 * - 证据按原文展示（仅剥离 ANSI 控制符），建议按后端顺序展示；
 * - 通过/跳过项不落该字段 → 给中性空态，而不是显示「未知失败」。
 */
import type { AttributionDimension, EvidenceGate, RunAttribution, RunItem, RunItemDiagnosis } from '../api/types.ts';
import { EVIDENCE_ITEM_MIN_RUNS, EVIDENCE_KIND_LABELS } from '@pw-auto/contracts';
import {
  ATTRIBUTION_DIMENSION_HINTS,
  ATTRIBUTION_DIMENSION_LABELS,
  ATTRIBUTION_DIMENSION_TONES,
  ATTRIBUTION_DISCLAIMER,
  ATTRIBUTION_SIGNAL_HINTS,
  ATTRIBUTION_SIGNAL_LABELS,
  ATTRIBUTION_TWO_DIM_NOTE,
  CONCLUSION_KIND_HINTS,
  CONCLUSION_KIND_LABELS,
  DIAGNOSIS_CATEGORY_HINTS,
  DIAGNOSIS_CATEGORY_LABELS,
  DIAGNOSIS_CATEGORY_TONES,
  EVIDENCE_GATE_MODE_LABELS,
  EVIDENCE_GATE_NOTE,
  EVIDENCE_GATE_VERDICT_LABELS,
  EVIDENCE_GATE_VERDICT_TONES,
  NOT_COLLECTED,
} from '../lib/labels.ts';
import { Badge, EmptyState, PlainText, TableWrap } from './ui.tsx';

function categoryLabel(category: RunItemDiagnosis['category']): string {
  return DIAGNOSIS_CATEGORY_LABELS[category] ?? category;
}

/** 诊断正文：判定依据 + 可执行建议 + 推断声明 */
export function DiagnosisDetail({ diagnosis }: { diagnosis: RunItemDiagnosis }) {
  return (
    <div className="diagnosis-detail">
      <p className="muted">{DIAGNOSIS_CATEGORY_HINTS[diagnosis.category] ?? '按规则命中的特征归类。'}</p>
      <p className="field-label">判定证据（原文片段）</p>
      {diagnosis.evidence.length === 0 ? (
        <p className="muted">规则未保留证据片段。</p>
      ) : (
        <ul className="tight-list">
          {diagnosis.evidence.map((text, index) => (
            <li key={`${String(index)}:${text.slice(0, 40)}`}>
              <PlainText text={text} />
            </li>
          ))}
        </ul>
      )}
      <p className="field-label">建议动作</p>
      {diagnosis.recommendations.length === 0 ? (
        <p className="muted">暂无可执行建议；请结合 trace / 截图 / 官方错误定位。</p>
      ) : (
        <ol className="diagnosis-actions">
          {diagnosis.recommendations.map((text, index) => (
            <li key={`${String(index)}:${text.slice(0, 40)}`}>
              <PlainText text={text} />
            </li>
          ))}
        </ol>
      )}
      <p className="muted">{ATTRIBUTION_DISCLAIMER}</p>
    </div>
  );
}

/** 逐项结果表格里的「诊断」单元：类别徽标 + 可折叠的证据/建议 */
export function ItemDiagnosisCell({ diagnosis }: { diagnosis?: RunItemDiagnosis }) {
  if (diagnosis === undefined) {
    return <span className="muted">—</span>;
  }
  return (
    <details className="diagnosis-box">
      <summary>
        <Badge tone={DIAGNOSIS_CATEGORY_TONES[diagnosis.category] ?? 'neutral'}>{categoryLabel(diagnosis.category)}</Badge>
        <span className="muted">
          {' '}
          证据 {diagnosis.evidence.length} 条 · 建议 {diagnosis.recommendations.length} 条
        </span>
      </summary>
      <DiagnosisDetail diagnosis={diagnosis} />
    </details>
  );
}

/** 整次运行的失败诊断汇总（按类别计数）；没有诊断时给空态 */
export function FailureDiagnosisPanel({ items }: { items: readonly RunItem[] }) {
  const diagnosed = items.filter((item) => item.diagnosis !== undefined);
  if (diagnosed.length === 0) {
    return (
      <EmptyState
        title="暂无失败诊断"
        description="诊断只挂在失败/超时的结果项上（通过项不落 diagnosis 字段）。本次运行没有需要归因的结果项。"
      />
    );
  }

  const counts = new Map<RunItemDiagnosis['category'], number>();
  for (const item of diagnosed) {
    const category = item.diagnosis?.category;
    if (category === undefined) continue;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const rows = [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));

  return (
    <div className="diagnosis-summary">
      <p>
        共 <strong>{diagnosed.length}</strong> 个结果项带失败诊断（规则推断，非官方结论）。
      </p>
      <ul className="diagnosis-counts">
        {rows.map(([category, count]) => (
          <li key={category}>
            <Badge tone={DIAGNOSIS_CATEGORY_TONES[category] ?? 'neutral'}>{categoryLabel(category)}</Badge>
            <span className="muted"> · {count} 项 · </span>
            <span className="muted">{DIAGNOSIS_CATEGORY_HINTS[category] ?? '按规则命中的特征归类。'}</span>
          </li>
        ))}
      </ul>
      <p className="muted">{ATTRIBUTION_DISCLAIMER}</p>
    </div>
  );
}

// ── P0-1（N1 归因两维）与 P0-3（N5 证据门）的呈现 ────────────────────────────
// 纪律（与既有诊断一致）：
// - 只展示后端产出的事实（dimension / signals / evidenceRefs / violations），前端不重新归因、不改判定；
// - 缺字段 = 「未采集」，绝不降级成「无问题」或 0；
// - 中文口径说明与结论一起展示，避免把规则推断读成官方结论。

/** 归因两维正文：维度 + 信号 + 证据原文；缺字段时明确显示「未采集」 */
export function AttributionDetail({ attribution }: { attribution?: RunAttribution }) {
  if (attribution === undefined) {
    return <p className="muted">本次未采集归因（旧运行或未开启归因采集）：{NOT_COLLECTED}。</p>;
  }
  const dimension = attribution.dimension;
  return (
    <div className="attribution-detail">
      <p>
        <Badge tone={ATTRIBUTION_DIMENSION_TONES[dimension] ?? 'neutral'}>
          {ATTRIBUTION_DIMENSION_LABELS[dimension] ?? dimension}
        </Badge>
        <span className="muted"> · 维度 </span>
        <code className="mono">{dimension}</code>
      </p>
      <p className="muted">{ATTRIBUTION_DIMENSION_HINTS[dimension] ?? '按规则命中的特征归类。'}</p>
      <p className="field-label">归因信号（{attribution.signals.length} 个）</p>
      {attribution.signals.length === 0 ? (
        <p className="muted">没有命中任何信号；维度为「未知」时信号必然为空（证据不足时不发射信号）。</p>
      ) : (
        <ul className="tight-list">
          {attribution.signals.map((signal) => (
            <li key={signal}>
              <code className="mono">{signal}</code> · {ATTRIBUTION_SIGNAL_LABELS[signal] ?? signal}
              <span className="muted">（{ATTRIBUTION_SIGNAL_HINTS[signal] ?? '无口径说明'}）</span>
            </li>
          ))}
        </ul>
      )}
      <p className="field-label">判定依据（证据原文）</p>
      {attribution.evidenceRefs.length === 0 ? (
        <p className="muted">规则未保留证据原文。</p>
      ) : (
        <ul className="tight-list">
          {attribution.evidenceRefs.map((text, index) => (
            <li key={`${String(index)}:${text.slice(0, 40)}`}>
              <PlainText text={text} />
            </li>
          ))}
        </ul>
      )}
      {attribution.note === undefined ? null : (
        <p className="muted">
          补充说明：<PlainText text={attribution.note} />
        </p>
      )}
      <p className="muted">{ATTRIBUTION_TWO_DIM_NOTE}</p>
    </div>
  );
}

/** 逐项结果表里的「归因」单元：维度徽标 + 信号数；缺失显示「未采集」 */
export function ItemAttributionCell({ attribution }: { attribution?: RunAttribution }) {
  if (attribution === undefined) {
    return <span className="muted">{NOT_COLLECTED}</span>;
  }
  return (
    <span className="attribution-cell">
      <Badge tone={ATTRIBUTION_DIMENSION_TONES[attribution.dimension] ?? 'neutral'}>
        {ATTRIBUTION_DIMENSION_LABELS[attribution.dimension] ?? attribution.dimension}
      </Badge>
      <span className="muted"> · 信号 {attribution.signals.length} 个</span>
    </span>
  );
}

/** 整次运行的归因汇总：运行级归因 + 逐项维度分布；两者都没有时给「未采集」空态 */
export function RunAttributionPanel({
  attribution,
  items,
}: {
  attribution?: RunAttribution;
  items: readonly RunItem[];
}) {
  const withAttribution = items.filter((item) => item.attribution !== undefined);
  if (attribution === undefined && withAttribution.length === 0) {
    return (
      <EmptyState
        title={`归因两维：${NOT_COLLECTED}`}
        description="旧运行或未开启归因采集时不会产出该字段。这里显示「未采集」，不等于「没有归因问题」。"
      />
    );
  }

  const counts = new Map<AttributionDimension, number>();
  for (const item of withAttribution) {
    const dimension = item.attribution?.dimension;
    if (dimension === undefined) continue;
    counts.set(dimension, (counts.get(dimension) ?? 0) + 1);
  }
  const rows = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([dimension, count]) => ({ dimension, count }));

  return (
    <div className="attribution-summary">
      <p className="field-label">运行级归因</p>
      <AttributionDetail attribution={attribution} />
      <p className="field-label">逐项归因分布（{withAttribution.length} 个结果项有归因）</p>
      {rows.length === 0 ? (
        <p className="muted">逐项结果没有归因字段（可能未开启归因采集，或本次没有需要归因的结果项）。</p>
      ) : (
        <ul className="diagnosis-counts">
          {rows.map((row) => (
            <li key={row.dimension}>
              <Badge tone={ATTRIBUTION_DIMENSION_TONES[row.dimension] ?? 'neutral'}>
                {ATTRIBUTION_DIMENSION_LABELS[row.dimension] ?? row.dimension}
              </Badge>
              <span className="muted"> · {row.count} 项</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 证据门结论：结论 + 判定 + 违规缺口 + 申报证据（含可复现次数） */
export function EvidenceGatePanel({ gate }: { gate?: EvidenceGate }) {
  if (gate === undefined) {
    return (
      <EmptyState
        title={`证据门结论：${NOT_COLLECTED}`}
        description="只有申报过「结论 + 机器证据」的运行才有该判定；缺失表示未申报，不代表证据充分。"
      />
    );
  }
  const verdictTone = EVIDENCE_GATE_VERDICT_TONES[gate.verdict] ?? 'neutral';
  return (
    <div className="evidence-gate">
      <p>
        <Badge tone={verdictTone}>{EVIDENCE_GATE_VERDICT_LABELS[gate.verdict] ?? gate.verdict}</Badge>
        <span className="muted"> · 结论 </span>
        <strong>{CONCLUSION_KIND_LABELS[gate.conclusion] ?? gate.conclusion}</strong>
        <code className="mono"> {gate.conclusion}</code>
      </p>
      <p className="muted">
        档位：{EVIDENCE_GATE_MODE_LABELS[gate.mode] ?? gate.mode} ·{' '}
        {CONCLUSION_KIND_HINTS[gate.conclusion] ?? '按契约规则判定。'}
      </p>
      {gate.stable === false ? <p className="muted">申报显式声明了 stable=false（已知偶发）。</p> : null}
      {gate.contrastMatrixRef === undefined ? null : (
        <p className="muted">
          通道矩阵引用：<code className="mono break-all">{gate.contrastMatrixRef}</code>
        </p>
      )}
      <p className="field-label">违规缺口（{gate.violations.length} 条）</p>
      {gate.violations.length === 0 ? (
        <p className="muted">没有违规：申报证据满足该结论的全部必要条件（verdict=pass 时必然为空）。</p>
      ) : (
        <ul className="tight-list">
          {gate.violations.map((violation) => (
            <li key={`${violation.rule}:${violation.message.slice(0, 24)}`}>
              <code className="mono">{violation.rule}</code>：<PlainText text={violation.message} />
            </li>
          ))}
        </ul>
      )}
      <p className="field-label">申报证据与可复现次数（{gate.evidence.length} 条）</p>
      {gate.evidence.length === 0 ? (
        <p className="muted">申报里没有证据条目（空证据必然被证据门拒绝）。</p>
      ) : (
        <TableWrap label="证据门申报证据">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">证据类</th>
                <th scope="col">引用</th>
                <th scope="col">可复现次数</th>
              </tr>
            </thead>
            <tbody>
              {gate.evidence.map((evidence, index) => {
                const enough = evidence.reproducibleRuns >= EVIDENCE_ITEM_MIN_RUNS;
                return (
                  <tr key={`${evidence.kind}:${String(index)}`}>
                    <td>
                      {EVIDENCE_KIND_LABELS[evidence.kind] ?? evidence.kind}{' '}
                      <span className="muted mono">{evidence.kind}</span>
                    </td>
                    <td>
                      <span className="mono">{evidence.refs.length}</span> 条
                      <span className="muted">（{evidence.refs.join('、')}）</span>
                    </td>
                    <td>
                      <Badge tone={enough ? 'success' : 'danger'}>
                        {evidence.reproducibleRuns} / {EVIDENCE_ITEM_MIN_RUNS}
                      </Badge>
                      <span className="muted"> {enough ? '达标' : '不足（任意结论都要求 ≥3）'}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      <p className="muted">{EVIDENCE_GATE_NOTE}</p>
    </div>
  );
}

