/**
 * P1（plan §4.5 / §4.8）：择跑标注与 flaky 台账呈现。
 *
 * 纪律：
 * - 择跑是**子集**运行：必须显眼标注（一次全绿 ≠ 全量回归）；全量执行时不打扰用户（空态中性）；
 * - flaky 只认后端台账（源口径 = 官方 JSON status=flaky），前端不重算率、不推断根因；
 * - 没有 flaky / 旧后端没有该端点都不是错误：给中性空态，不报警。
 */
import type { ApiErrorInfo } from '../api/http.ts';
import type { FlakyBudgetEvaluation, FlakySummary, Run, Selection } from '../api/types.ts';
import { formatDateTime, formatRate } from '../lib/format.ts';
import { buildHref } from '../lib/hash-router.ts';
import { SELECTION_MODE_LABELS, SELECTION_MODE_TONES, selectionLabel } from '../lib/labels.ts';
import { Badge, EmptyState, ErrorState, KeyValueList, LoadingState, Notice, PlainText, TableWrap } from './ui.tsx';

/** flaky 台账窗口档位（后端把 window 夹在 [1,50]；这里只给常用档位，避免自由输入打错） */
export const FLAKY_WINDOW_OPTIONS = [10, 20, 50] as const;

/** 是否真的只跑了子集（缺省 / mode=all 都不算择跑） */
export function selectionIsSubset(selection: Selection | null | undefined): boolean {
  return selection !== undefined && selection !== null && selection.mode !== 'all';
}

/** 每种择跑模式的「跑到了什么 / 没跑到什么」说明（避免把子集结果读成全量） */
function selectionHint(selection: Selection): string {
  if (selection.mode === 'lastFailed') {
    return 'lastFailed 取「同一目标最近一次已结束运行」的失败项作为子集：上次失败的这次可能仍然失败，没跑到的用例保持上次结论，不代表这次也验证过。';
  }
  if (selection.mode === 'grep') {
    return 'grep 由框架侧按用例名与标签预筛（不走官方 --grep）：表达式没命中的用例本次没有结论，也没有被跳过或忽略的记录。';
  }
  return 'changed 比较每个用例的执行相关快照（步骤 / 代码 / 标签 / 配置 / 数据集 / 业务语义等）与同一目标上一次终态运行的差异：快照未变化的用例本次不跑，没跑到的用例没有本次结论。';
}

/**
 * 择跑标注：只在真的传了子集时出现。
 * 全量运行（缺省 / mode=all）返回 null —— 这是中性空态，不是「缺信息」。
 */
export function SelectionNotice({ run }: { run: Pick<Run, 'options'> }) {
  const selection = run.options.selection;
  if (!selectionIsSubset(selection)) return null;
  const subset = selection as Selection;
  return (
    <Notice tone="warning" title={`本次为择跑：${SELECTION_MODE_LABELS[subset.mode]}`}>
      <p>
        本次只执行了<strong>子集</strong>（{selectionLabel(subset)}），<strong>不是全量回归</strong>：
        未命中的用例或数据行本次没有结论，请勿把这次的全绿当作全量通过。
      </p>
      <p className="muted">{selectionHint(subset)}</p>
    </Notice>
  );
}

/** 本次运行自己的 flaky 项（明细表） */
function RunFlakyItems({ summary }: { summary: FlakySummary }) {
  if (summary.runFlakyItems.length === 0) {
    return (
      <EmptyState
        title="本次运行没有 flaky 项"
        description="flaky = 首次失败、重试通过（官方判定）。没有 flaky 不等于全绿：unexpected 项请到「逐项结果」与「失败诊断」查看。"
      />
    );
  }
  return (
    <TableWrap label="本次运行的 flaky 项">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">结果项</th>
            <th scope="col">标题</th>
            <th scope="col">用例 / 行</th>
            <th scope="col">失败步骤</th>
            <th scope="col">errorHash</th>
          </tr>
        </thead>
        <tbody>
          {summary.runFlakyItems.map((item) => (
            <tr key={item.itemKey}>
              <td className="mono break-all">{item.itemKey}</td>
              <td>
                <PlainText text={item.title} />
              </td>
              <td className="mono break-all">
                {item.caseId}
                {item.rowIndex === null ? '' : ` · 行 ${String(item.rowIndex)}`}
              </td>
              <td>
                {item.stepTitles.length === 0 ? (
                  <span className="muted">—</span>
                ) : (
                  <ul className="tight-list">
                    {item.stepTitles.map((title) => (
                      <li key={title}>
                        <PlainText text={title} />
                      </li>
                    ))}
                  </ul>
                )}
              </td>
              <td className="mono break-all">
                {item.errorHashes.length === 0 ? <span className="muted">—</span> : item.errorHashes.join('、')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** 近 N 次运行的 flaky 用例榜（首次/最近时间 + 关联 errorHash） */
function FlakyCaseRanking({ summary }: { summary: FlakySummary }) {
  if (summary.cases.length === 0) {
    return (
      <EmptyState
        title={`近 ${String(summary.window)} 次运行没有 flaky 用例`}
        description="榜只列真的 flaky 过的用例：通过项与失败项都不入榜（失败看 unexpected 项，不是 flaky）。"
      />
    );
  }
  return (
    <TableWrap label="flaky 用例榜">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">用例</th>
            <th scope="col">flaky 项</th>
            <th scope="col">结果项</th>
            <th scope="col">flaky 率</th>
            <th scope="col">首次 flaky</th>
            <th scope="col">最近 flaky</th>
            <th scope="col">关联 errorHash</th>
          </tr>
        </thead>
        <tbody>
          {summary.cases.map((item) => (
            <tr key={item.caseId}>
              <td className="mono break-all">
                <a href={buildHref(`/cases/${encodeURIComponent(item.caseId)}/edit`)}>{item.caseId}</a>
                <div className="muted cell-sub">{item.runs} 次运行中出现</div>
              </td>
              <td>{item.flakyItems}</td>
              <td>{item.items}</td>
              <td>{formatRate(item.flakyRate)}</td>
              <td>{formatDateTime(item.firstFlakyAt)}</td>
              <td>{formatDateTime(item.lastFlakyAt)}</td>
              <td className="mono break-all">
                {item.errorHashes.length === 0 ? <span className="muted">—</span> : item.errorHashes.join('、')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

/** 按失败步骤聚合（次要视图：同一用例里到底哪一步在抖） */
function FlakyStepRanking({ summary }: { summary: FlakySummary }) {
  if (summary.steps.length === 0) return null;
  return (
    <details>
      <summary>按失败步骤聚合（{summary.steps.length} 条）</summary>
      <TableWrap label="flaky 步骤榜">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">用例</th>
              <th scope="col">失败步骤</th>
              <th scope="col">次数</th>
              <th scope="col">首次</th>
              <th scope="col">最近</th>
            </tr>
          </thead>
          <tbody>
            {summary.steps.map((item) => (
              <tr key={`${item.caseId}:${item.stepTitle}`}>
                <td className="mono break-all">{item.caseId}</td>
                <td>
                  <PlainText text={item.stepTitle} />
                </td>
                <td>{item.flakyItems}</td>
                <td>{formatDateTime(item.firstFlakyAt)}</td>
                <td>{formatDateTime(item.lastFlakyAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </details>
  );
}

export type FlakyBudgetConclusionSource = 'run-error' | 'ledger' | 'none';

export interface FlakyBudgetConclusion {
  source: FlakyBudgetConclusionSource;
  violated: boolean;
  /** 运行级结论与台账推算不一致（两源冲突时以 run 错误为准，不静默择一） */
  conflict: boolean;
  reasons: string[];
  errorMessage: string | null;
}

/**
 * flaky 预算结论的单一判定入口（t12 F2）。
 *
 * 为什么要交叉校验：台账（summary.budget）是**读视图**，按本次已落库的项重算 flaky 率与连续 flaky
 * （forbidRepeat 的 t28 口径：同一**用例**在它上次出现时也 flaky，不是「同目标上一次运行有 flaky」）；
 * 而 run.error.code=FLAKY_BUDGET_EXCEEDED 是后端**真的把这次运行判成 failed** 的事实。
 * 正常情况下台账与终态门禁同源、结论一致；差异只可能来自取数时点/窗口（运行未结束、结果项被清理、窗口截断）。
 * 所以：运行级错误优先；两源不一致时显式标注 conflict，绝不把「已判失败」显示成「未超预算」。
 */
export function resolveFlakyBudgetConclusion(input: {
  runErrorCode?: string | null;
  runErrorMessage?: string | null;
  budget: FlakyBudgetEvaluation;
}): FlakyBudgetConclusion {
  const configured = input.budget.maxRate !== null || input.budget.forbidRepeat;
  if (input.runErrorCode === 'FLAKY_BUDGET_EXCEEDED') {
    return {
      source: 'run-error',
      violated: true,
      conflict: !input.budget.violated,
      reasons: input.budget.reasons,
      errorMessage: input.runErrorMessage ?? null,
    };
  }
  if (configured) {
    return {
      source: 'ledger',
      violated: input.budget.violated,
      conflict: input.budget.violated,
      reasons: input.budget.reasons,
      errorMessage: null,
    };
  }
  return { source: 'none', violated: false, conflict: false, reasons: [], errorMessage: null };
}

/**
 * flaky 台账面板：本次明细 + 近 N 次用例榜 + 预算判定（run 级错误优先）。
 * 数据来自 GET /api/v1/runs/{runId}/flaky-summary；窗口切换只改 window 参数；
 * runError 由运行详情传入 —— 预算结论以它为准（见 resolveFlakyBudgetConclusion）。
 */
export function FlakySummaryPanel({
  summary,
  loading,
  error,
  runError,
  window,
  onWindowChange,
  onRetry,
}: {
  summary: FlakySummary | null;
  loading: boolean;
  error: ApiErrorInfo | null;
  /** 运行级错误（run.error）：FLAKY_BUDGET_EXCEEDED 时优先于台账推算 */
  runError?: { code: string; message: string } | null;
  window: number;
  onWindowChange: (window: number) => void;
  onRetry: () => void;
}) {
  const endpointMissing = error !== null && (error.code === 'NOT_FOUND' || error.httpStatus === 404);

  if (loading && summary === null) {
    return <LoadingState label="正在加载 flaky 台账…" />;
  }

  if (endpointMissing) {
    return (
      <EmptyState
        title="当前后端未提供 flaky 台账"
        description="该只读端点（GET /api/v1/runs/{runId}/flaky-summary）属于阶段一增量能力；旧版本后端没有它时不影响本次运行的其它信息。"
      />
    );
  }

  if (error !== null) {
    return <ErrorState error={error} title="flaky 台账加载失败" onRetry={onRetry} />;
  }

  if (summary === null) {
    return <EmptyState title="暂无 flaky 台账数据" description="稍后重试，或检查后端是否已启动。" />;
  }

  const budget = summary.budget;
  const conclusion = resolveFlakyBudgetConclusion({
    runErrorCode: runError?.code ?? null,
    runErrorMessage: runError?.message ?? null,
    budget,
  });

  return (
    <div className="flaky-ledger">
      <div className="card-actions-inline">
        <span className="muted">统计窗口</span>
        <div role="group" aria-label="flaky 统计窗口" className="inline-links">
          {FLAKY_WINDOW_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              className={option === window ? 'button button-small button-primary' : 'button button-small'}
              aria-pressed={option === window}
              onClick={() => onWindowChange(option)}
            >
              近 {option} 次
            </button>
          ))}
          <button type="button" className="button button-small" onClick={onRetry} disabled={loading}>
            {loading ? '加载中…' : '刷新台账'}
          </button>
        </div>
      </div>

      <KeyValueList
        ariaLabel="flaky 台账摘要"
        items={[
          { label: '本次 flaky 项', value: `${String(summary.runFlakyItems.length)} 个` },
          {
            label: '窗口内 flaky',
            value: `${String(summary.flakyItems)} / ${String(summary.items)} 项（${formatRate(summary.flakyRate)}）`,
          },
          { label: '覆盖运行', value: `近 ${String(summary.window)} 次终态运行中取到 ${String(summary.runsConsidered)} 次` },
          {
            label: '预算',
            value:
              conclusion.source === 'run-error'
                ? '已超预算（运行级判定）'
                : conclusion.source === 'none'
                  ? '未设置（不设限）'
                  : conclusion.violated
                    ? '台账推算：已超预算'
                    : '未超预算',
          },
        ]}
      />

      {conclusion.source === 'run-error' ? (
        <Notice tone="danger" title="本次运行因 flaky 预算被判为失败">
          <ul className="tight-list">
            <li>
              运行级错误码：<code>FLAKY_BUDGET_EXCEEDED</code>
              {conclusion.errorMessage === null ? null : (
                <>
                  ；原因：<PlainText text={conclusion.errorMessage} />
                </>
              )}
            </li>
            <li>
              上限：{budget.maxRate === null ? '未设率上限' : `率 ${formatRate(budget.maxRate)}`}；禁止同一用例连续 flaky（本次与它上次出现相比）：
              {budget.forbidRepeat ? '是' : '否'}
            </li>
            {budget.reasons.map((reason) => (
              <li key={reason}>
                <PlainText text={reason} />
              </li>
            ))}
          </ul>
          {conclusion.conflict ? (
            <p className="muted">
              台账推算显示「未超预算」，与运行级结论不一致 —— <strong>以运行级判定为准</strong>：两者同源
              （forbidRepeat 按「同一用例在它上次出现时也 flaky」判），差异通常来自取数时点或窗口
              （运行未结束、结果项被清理、窗口截断），不是判定口径不同。
            </p>
          ) : (
            <p className="muted">台账推算与运行级结论一致。</p>
          )}
        </Notice>
      ) : conclusion.source === 'ledger' ? (
        <Notice
          tone={conclusion.violated ? 'warning' : 'success'}
          title={conclusion.violated ? '台账推算：本次 flaky 超出预算' : '本次 flaky 未超预算'}
        >
          <ul className="tight-list">
            <li>
              上限：{budget.maxRate === null ? '未设率上限' : `率 ${formatRate(budget.maxRate)}`}；禁止同一用例连续 flaky（本次与它上次出现相比）：
              {budget.forbidRepeat ? '是' : '否'}
            </li>
            <li>
              本次：{budget.flakyItems} / {budget.items} 项（{formatRate(budget.rate)}）
            </li>
            {budget.reasons.map((reason) => (
              <li key={reason}>
                <PlainText text={reason} />
              </li>
            ))}
          </ul>
          {conclusion.conflict ? (
            <p className="muted">
              运行记录里没有 FLAKY_BUDGET_EXCEEDED 错误：本结论是台账按当前数据推算的结果，本次运行是否被判失败以运行状态与运行错误为准。
            </p>
          ) : null}
        </Notice>
      ) : (
        <p className="muted">
          本次运行未设置 flaky 预算（flakyBudget 缺省 = 不设限，判定口径与 P0 一致）；需要门禁时在运行参数里显式给出
          maxRate / forbidRepeat。
        </p>
      )}

      <h4>本次运行的 flaky 明细</h4>
      <RunFlakyItems summary={summary} />

      <h4>近 {summary.window} 次运行的 flaky 用例榜</h4>
      <p className="muted">
        排序固定：flaky 率降序 → flaky 项数降序 → 用例 ID 升序；分子分母都按「该用例自己跑过的项」算，套件里别人的通过项不稀释本用例的率。
      </p>
      <FlakyCaseRanking summary={summary} />

      <FlakyStepRanking summary={summary} />

      <p className="muted">
        台账生成时间：{formatDateTime(summary.generatedAt)}；口径：官方 JSON 报告 tests[].status=flaky（一次执行内首次失败、重试通过），
        前端不做二次裁决。
        {summary.scope.kind === 'suite' ? ' 套件运行按套件维度统计。' : ''}
      </p>
    </div>
  );
}

/** 运行参数面板用的择跑徽标（全量时给中性徽标，不制造「缺失」错觉） */
export function SelectionBadge({ selection }: { selection: Selection | null | undefined }) {
  const mode = selection?.mode ?? 'all';
  return <Badge tone={SELECTION_MODE_TONES[mode]}>{selectionIsSubset(selection) ? selectionLabel(selection) : SELECTION_MODE_LABELS.all}</Badge>;
}
