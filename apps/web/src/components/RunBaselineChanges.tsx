/**
 * 基线变更（v3，plan §4.4）呈现：本次运行新增/变更/删除了哪些快照文件，需人工确认。
 *
 * 数据来源：GET /api/v1/runs/{runId}/baseline-changes（后端只读台账，与 audit_log 同源）。
 * 纪律：
 * - 前端只呈现台账，绝不写基线；确认动作仍在服务端（confirm=true 门禁）；
 * - 没有变更 / 后端未提供该端点 → 空态说明，不当作错误；
 * - 标题按三态（新增/变更/删除）动态生成，有删除时必须显式写「删除」（P0 F1）。
 */
import type { ApiErrorInfo } from '../api/http.ts';
import type { RunBaselineChange, RunBaselineChangeList } from '../api/types.ts';
import type { UpdateSnapshotMode } from '@pw-auto/contracts';
import { BASELINE_CHANGE_LABELS, BASELINE_CHANGE_TONES, UPDATE_SNAPSHOT_MODE_LABELS } from '../lib/labels.ts';
import { formatBytes, formatDateTime, shortId } from '../lib/format.ts';
import { Badge, EmptyState, ErrorState, LoadingState, Notice, TableWrap } from './ui.tsx';

function countByChange(items: readonly RunBaselineChange[]): { added: number; updated: number; removed: number } {
  let added = 0;
  let updated = 0;
  let removed = 0;
  for (const item of items) {
    if (item.change === 'added') added += 1;
    else if (item.change === 'updated') updated += 1;
    else removed += 1;
  }
  return { added, updated, removed };
}

/**
 * 标题按「本次实际出现的变更种类」动态生成（P0 F1）：只有新增就只写新增，
 * 有删除时必须显式写出「删除」—— 混成一句「新增/变更」会让人以为只增不减。
 * 空清单不进这里（调用方先走空态分支），所以不返回空态文案。
 */
export function baselineChangesTitle(items: readonly RunBaselineChange[]): string {
  const { added, updated, removed } = countByChange(items);
  const parts: string[] = [];
  if (added > 0) parts.push(`新增 ${String(added)} 个`);
  if (updated > 0) parts.push(`变更 ${String(updated)} 个`);
  if (removed > 0) parts.push(`删除 ${String(removed)} 个`);
  if (parts.length === 0) return '本次运行没有基线变更';
  return `本次${parts.join(' / ')}快照基线，需人工确认`;
}

export function RunBaselineChangesPanel({
  data,
  loading,
  error,
  updateSnapshots,
  onRetry,
}: {
  data: RunBaselineChangeList | null;
  loading: boolean;
  error: ApiErrorInfo | null;
  /** 本次运行请求的快照更新策略（缺省 = 后端默认 none） */
  updateSnapshots?: UpdateSnapshotMode;
  onRetry: () => void;
}) {
  const items = data?.items ?? [];
  const modeLabel = updateSnapshots === undefined ? '未指定（后端默认 none）' : UPDATE_SNAPSHOT_MODE_LABELS[updateSnapshots];
  const endpointMissing = error !== null && (error.code === 'NOT_FOUND' || error.httpStatus === 404);

  if (loading && data === null) {
    return <LoadingState label="正在加载基线变更…" />;
  }

  if (endpointMissing) {
    return (
      <EmptyState
        title="当前后端未提供基线变更台账"
        description="该只读端点（GET /api/v1/runs/{runId}/baseline-changes）属于阶段一增量能力；旧版本后端没有时不影响本次运行的其它信息。"
      />
    );
  }

  if (error !== null) {
    return <ErrorState error={error} title="基线变更加载失败" onRetry={onRetry} />;
  }

  const { added, updated, removed } = countByChange(items);

  if (items.length === 0) {
    return (
      <div className="baseline-changes">
        <p className="muted">本次运行的快照更新策略：{modeLabel}。</p>
        {updateSnapshots !== undefined && updateSnapshots !== 'none' ? (
          <Notice tone="info" title={`已请求 updateSnapshots=${updateSnapshots}，但本次没有命中任何快照`}>
            没有新增或覆盖基线文件；若预期应更新，请确认用例是否使用了 toHaveScreenshot / toMatchAriaSnapshot 快照断言。
          </Notice>
        ) : (
          <EmptyState
            title="本次运行没有基线变更"
            description="updateSnapshots 为 none（默认）时不会写入或覆盖任何快照基线文件；开启后，内容未变（sha256 相同）也不会落台账，因此「没有变更」不等于「没有快照」。"
          />
        )}
      </div>
    );
  }

  return (
    <div className="baseline-changes">
      <Notice tone={removed > 0 ? 'danger' : 'warning'} title={baselineChangesTitle(items)}>
        新增 {added} · 变更 {updated} · 删除 {removed}（updateSnapshots = {modeLabel}）。这些文件已写入用例工作区，
        同时登记到基线变更台账与 audit_log；请复核 diff 后再作为新基线入库。
      </Notice>
      <p className="muted">
        删除的可达条件很窄：仅当 updateSnapshots=all、本次未分片且该用例全部通过时才可能登记（宁缺勿误报）；
        missing 模式或分片运行时，「这次没生成」不会被当成删除。
      </p>
      <TableWrap label="本次运行的基线变更清单">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">快照文件</th>
              <th scope="col">变更</th>
              <th scope="col">归属用例</th>
              <th scope="col">大小</th>
              <th scope="col">SHA-256（前 12 位）</th>
              <th scope="col">记录时间</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={`${item.path}:${item.change}:${item.sha256.slice(0, 8)}`}>
                <td className="mono break-all">{item.path}</td>
                <td>
                  <Badge tone={BASELINE_CHANGE_TONES[item.change] ?? 'neutral'}>
                    {BASELINE_CHANGE_LABELS[item.change] ?? item.change}
                  </Badge>
                </td>
                <td className="mono break-all">{item.caseId === null ? '—' : item.caseId}</td>
                <td>{formatBytes(item.sizeBytes)}</td>
                <td className="mono">{shortId(item.sha256, 12)}</td>
                <td>{formatDateTime(item.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </div>
  );
}
