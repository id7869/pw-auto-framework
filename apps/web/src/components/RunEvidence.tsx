/**
 * 失败证据包（v3，plan §4.3）呈现：aria / console / network 三块可展开预览 + 下载。
 *
 * 纪律：
 * - 只读已登记产物（通过后端的受控 content 端点），不按路径拼接；
 * - ZIP 不解析，只给下载；单文件证据才做页面内预览；
 * - 没有证据时给空态与原因，不把「成功用例不采集」说成故障。
 */
import { useState } from 'react';
import type { Artifact, RunItem } from '../api/types.ts';
import {
  EVIDENCE_BUNDLE_ENTRY_NAMES,
  EVIDENCE_PART_HINTS,
  EVIDENCE_PART_KEYS,
  EVIDENCE_PART_LABELS,
  type EvidenceGroup,
  type EvidencePartKey,
  countEvidenceParts,
  evidencePreviewActionLabel,
  fetchArtifactText,
  isEvidencePreviewExpanded,
  isTextReadableArtifact,
  type EvidencePreviewStatus,
} from '../lib/evidence.ts';
import { formatBytes, formatDateTime, truncateText } from '../lib/format.ts';
import { CodeText, EmptyState, PlainText } from './ui.tsx';

const DEFAULT_PREVIEW_CHARS = 20_000;

interface PreviewState {
  status: EvidencePreviewStatus;
  text: string;
  truncated: boolean;
  message: string | null;
}

/** 单文件证据的惰性文本预览：只有用户点「展开查看」才发一次请求 */
export function EvidenceTextPreview({
  url,
  maxChars = DEFAULT_PREVIEW_CHARS,
}: {
  url: string;
  maxChars?: number;
}) {
  const [state, setState] = useState<PreviewState>({ status: 'idle', text: '', truncated: false, message: null });
  // 只有「已读到内容」才算展开；失败/超时态保持未展开，按钮变成「重试」可直接再点
  const open = isEvidencePreviewExpanded(state.status);
  const actionLabel = evidencePreviewActionLabel(state.status);

  const toggle = async (): Promise<void> => {
    if (open) {
      setState({ status: 'idle', text: '', truncated: false, message: null });
      return;
    }
    setState({ status: 'loading', text: '', truncated: false, message: null });
    const result = await fetchArtifactText(url, { maxChars });
    if (!result.ok) {
      setState({ status: 'error', text: '', truncated: false, message: result.message });
      return;
    }
    setState({ status: 'ready', text: result.text, truncated: result.truncated, message: null });
  };

  return (
    <div className="evidence-preview">
      <button type="button" className="button button-small" aria-expanded={open} onClick={() => void toggle()}>
        {actionLabel}
      </button>
      {state.status === 'error' ? <p className="field-error">{state.message}</p> : null}
      {state.status === 'ready' ? (
        state.text.trim() === '' ? (
          <p className="muted">该证据文件为空（没有记录到内容）。</p>
        ) : (
          <>
            <CodeText>{state.text}</CodeText>
            {state.truncated ? (
              <p className="muted">仅展示前 {String(maxChars)} 个字符，完整内容请下载原件。</p>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}

/** 单块证据（aria / console / network）：下载 + 可选预览；未采集到给中性空态 */
export function EvidencePartCard({
  partKey,
  artifacts,
  contentUrl,
  maxChars,
}: {
  partKey: EvidencePartKey;
  artifacts: readonly Artifact[];
  contentUrl: (artifact: Artifact) => string;
  maxChars?: number;
}) {
  const primary = artifacts[0];
  return (
    <section className="evidence-part" aria-label={EVIDENCE_PART_LABELS[partKey]}>
      <h4>{EVIDENCE_PART_LABELS[partKey]}</h4>
      <p className="muted">{EVIDENCE_PART_HINTS[partKey]}</p>
      {primary === undefined ? (
        <p className="muted">未登记到该证据文件（可能用例通过、该阶段无数据，或仅存在于证据包 ZIP 内）。</p>
      ) : (
        <>
          <p className="muted mono break-all">
            {primary.fileName} · {formatBytes(primary.sizeBytes)} · {primary.contentType}
          </p>
          <div className="row-actions">
            <a className="button button-small" href={contentUrl(primary)} target="_blank" rel="noreferrer">
              打开 / 下载
            </a>
            {artifacts.length > 1 ? (
              <span className="muted">共 {artifacts.length} 份（多次尝试各一份）</span>
            ) : null}
          </div>
          {isTextReadableArtifact(primary) ? (
            <EvidenceTextPreview url={contentUrl(primary)} maxChars={maxChars} />
          ) : (
            <p className="muted">该类型不支持页面内预览，请下载后查看。</p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * 证据包面板（运行详情用）：按结果项归组，每项给三块证据 + evidence.zip 下载。
 * 没有证据产物 → 空态（说明采集条件），而不是报错。
 */
export function EvidenceBundlePanel({
  groups,
  items,
  contentUrl,
  maxChars,
}: {
  groups: readonly EvidenceGroup[];
  items?: readonly RunItem[];
  contentUrl: (artifact: Artifact) => string;
  maxChars?: number;
}) {
  if (groups.length === 0) {
    return (
      <EmptyState
        title="暂无失败证据包"
        description="证据包只在失败或超时的结果项上采集（aria / console / network 各一份）；通过项与成功运行不会产出证据。"
      />
    );
  }

  const titles = new Map<string, string>();
  for (const item of items ?? []) titles.set(item.itemKey, item.title);
  // 口径（F3 / t10 评审）：itemKey=null 是运行级产物（没能绑定到结果项），不能算进「结果项」数
  const itemGroupCount = groups.filter((group) => group.itemKey !== null).length;
  const runLevelGroupCount = groups.length - itemGroupCount;
  const bundleCount = groups.reduce((sum, group) => sum + group.bundles.length, 0);
  const totalBytes = groups.reduce((sum, group) => sum + group.totalBytes, 0);

  return (
    <div className="evidence-groups">
      <p className="muted">
        结果项 {itemGroupCount} 个带证据
        {runLevelGroupCount > 0
          ? ` · 另有运行级证据 ${String(runLevelGroupCount)} 组（未绑定到具体结果项）`
          : ''}{' '}
        · {bundleCount} 个证据包（evidence.zip） · 合计 {formatBytes(totalBytes)}。
        证据包内含 {EVIDENCE_BUNDLE_ENTRY_NAMES.join(' / ')}；前端不解析 ZIP，单文件证据按块预览。
      </p>
      {groups.map((group) => {
        const title = group.itemKey === null ? null : titles.get(group.itemKey);
        const parts = countEvidenceParts(group);
        const createdLabel = group.latestCreatedAt === null ? '' : ' · 生成于 ' + formatDateTime(group.latestCreatedAt);
        return (
          <article className="evidence-group" key={group.itemKey ?? '__run-level'}>
            <header className="evidence-head">
              <div>
                <strong className="mono break-all">{group.itemKey ?? '运行级证据（未绑定结果项）'}</strong>
                <div className="muted cell-sub">
                  {title === null || title === undefined ? (
                    '（未在逐项结果中找到标题）'
                  ) : (
                    <PlainText text={truncateText(title, 120)} />
                  )}
                  {' · '}采集到 {parts} / {EVIDENCE_PART_KEYS.length} 块证据
                  {createdLabel}
                </div>
              </div>
              <div className="row-actions">
                {group.bundles.length === 0 ? (
                  <span className="muted">未生成 evidence.zip（只登记到单文件证据）</span>
                ) : (
                  group.bundles.map((bundle) => (
                    <a
                      key={bundle.id}
                      className="button button-small"
                      href={contentUrl(bundle)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      下载证据包（{formatBytes(bundle.sizeBytes)}）
                    </a>
                  ))
                )}
              </div>
            </header>
            <div className="evidence-parts">
              {EVIDENCE_PART_KEYS.map((partKey) => (
                <EvidencePartCard
                  key={partKey}
                  partKey={partKey}
                  artifacts={group.parts[partKey]}
                  contentUrl={contentUrl}
                  maxChars={maxChars}
                />
              ))}
            </div>
          </article>
        );
      })}
    </div>
  );
}
