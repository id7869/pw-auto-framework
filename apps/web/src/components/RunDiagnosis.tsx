/**
 * 失败诊断（plan §4.2 失败分类器 v2）呈现：类别中文名 + 证据摘要 + 建议动作。
 *
 * 纪律：
 * - 只展示后端回填的 diagnosis（规则推断）；前端不重新分类、不改写原始证据片段；
 * - 证据按原文展示（仅剥离 ANSI 控制符），建议按后端顺序展示；
 * - 通过/跳过项不落该字段 → 给中性空态，而不是显示「未知失败」。
 */
import type { RunItem, RunItemDiagnosis } from '../api/types.ts';
import {
  ATTRIBUTION_DISCLAIMER,
  DIAGNOSIS_CATEGORY_HINTS,
  DIAGNOSIS_CATEGORY_LABELS,
  DIAGNOSIS_CATEGORY_TONES,
} from '../lib/labels.ts';
import { Badge, EmptyState, PlainText } from './ui.tsx';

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
