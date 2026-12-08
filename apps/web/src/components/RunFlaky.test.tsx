import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FlakyBudgetEvaluation, FlakySummary, Run } from '../api/types.ts';
import {
  FlakySummaryPanel,
  SelectionNotice,
  resolveFlakyBudgetConclusion,
  selectionIsSubset,
} from './RunFlaky.tsx';

const BASE_OPTIONS: Run['options'] = {
  retries: 0,
  workers: 1,
  timeoutMs: 30000,
  trace: 'off',
  screenshot: 'off',
  video: 'off',
  headed: false,
  browser: 'chromium',
  failOnFlaky: false,
};

function runWith(selection?: NonNullable<Run['options']['selection']>): Pick<Run, 'options'> {
  return { options: selection === undefined ? BASE_OPTIONS : { ...BASE_OPTIONS, selection } };
}

function summary(overrides: Partial<FlakySummary> = {}): FlakySummary {
  return {
    runId: 'run_1',
    scope: { kind: 'case', caseId: 'case_1', suiteId: null },
    window: 10,
    runsConsidered: 3,
    items: 12,
    flakyItems: 3,
    flakyRate: 0.25,
    runFlakyItems: [
      {
        itemKey: 'case_1#row:1',
        caseId: 'case_1',
        rowIndex: 1,
        title: '首页问候',
        errorHashes: ['h1'],
        stepTitles: ['点击登录'],
      },
    ],
    budget: {
      maxRate: null,
      forbidRepeat: false,
      rate: 0.083333,
      items: 12,
      flakyItems: 1,
      violateRate: false,
      repeats: [],
      violated: false,
      reasons: [],
    },
    cases: [
      {
        caseId: 'case_1',
        runs: 2,
        items: 6,
        flakyItems: 2,
        flakyRate: 0.333333,
        firstFlakyAt: '2026-11-01T12:00:00.000Z',
        lastFlakyAt: '2026-11-11T12:00:00.000Z',
        errorHashes: ['h1'],
      },
    ],
    steps: [
      {
        caseId: 'case_1',
        stepTitle: '点击登录',
        flakyItems: 2,
        firstFlakyAt: '2026-11-01T12:00:00.000Z',
        lastFlakyAt: '2026-11-11T12:00:00.000Z',
      },
    ],
    generatedAt: '2026-11-11T13:00:00.000Z',
    ...overrides,
  };
}

const okBudget: FlakyBudgetEvaluation = {
  maxRate: 0.5,
  forbidRepeat: false,
  rate: 0.083333,
  items: 12,
  flakyItems: 1,
  violateRate: false,
  repeats: [],
  violated: false,
  reasons: [],
};

const violatedBudget: FlakyBudgetEvaluation = {
  maxRate: 0.05,
  forbidRepeat: true,
  rate: 0.25,
  items: 12,
  flakyItems: 3,
  violateRate: true,
  repeats: ['case_1'],
  violated: true,
  reasons: [
    '本次 flaky 率 25.00%（3/12）超过预算上限 5.00%',
    '用例 case_1 连续两次 flaky（flakyBudget.forbidRepeat=true）',
  ],
};

describe('components/RunFlaky：择跑标注（plan §4.5）', () => {
  it('全量运行不渲染标注：空态中性，不制造「缺信息」错觉', () => {
    expect(selectionIsSubset(undefined)).toBe(false);
    expect(selectionIsSubset(null)).toBe(false);
    expect(selectionIsSubset({ mode: 'all' })).toBe(false);
    expect(selectionIsSubset({ mode: 'lastFailed' })).toBe(true);
    expect(renderToStaticMarkup(<SelectionNotice run={runWith()} />)).toBe('');
    expect(renderToStaticMarkup(<SelectionNotice run={runWith({ mode: 'all' })} />)).toBe('');
  });

  it('lastFailed：显眼标注「本次为择跑」并说明不是全量回归', () => {
    const output = renderToStaticMarkup(<SelectionNotice run={runWith({ mode: 'lastFailed' })} />);
    expect(output).toContain('本次为择跑：只跑上次失败项');
    expect(output).toContain('不是全量回归');
    expect(output).toContain('本次没有结论');
    expect(output).toContain('上次失败的这次可能仍然失败');
  });

  it('grep / changed 文案与框架真实语义一致（不夸大，t12 F3）', () => {
    const grep = renderToStaticMarkup(<SelectionNotice run={runWith({ mode: 'grep', grep: '登录' })} />);
    expect(grep).toContain('按用例名与标签在框架侧预筛');
    expect(grep).toContain('不走官方 --grep');
    expect(grep).toContain('登录');
    expect(grep).toContain('没有结论');
    expect(grep).not.toContain('按用例标题筛选');

    const changed = renderToStaticMarkup(<SelectionNotice run={runWith({ mode: 'changed', since: 'origin/main' })} />);
    expect(changed).toContain('执行相关快照');
    expect(changed).toContain('上一次终态运行');
    // 不得保留「受 git 改动影响」这类夸大：changed 是框架级快照比较，不是 git 文件级选择
    expect(changed).not.toContain('受改动影响');
    expect(changed).not.toContain('git 改动');
    // since 已不被 api 接受（changed+since → 422），文案不回显它，避免误导
    expect(changed).not.toContain('origin/main');
  });
});

describe('components/RunFlaky：flaky 台账面板（plan §4.8）', () => {
  const baseProps = { window: 10, onWindowChange: () => undefined, onRetry: () => undefined };

  it('首次加载为加载态', () => {
    const output = renderToStaticMarkup(<FlakySummaryPanel {...baseProps} summary={null} loading error={null} />);
    expect(output).toContain('正在加载 flaky 台账');
  });

  it('后端没有该端点时给中性空态而不是报错', () => {
    const output = renderToStaticMarkup(
      <FlakySummaryPanel
        {...baseProps}
        summary={null}
        loading={false}
        error={{ code: 'NOT_FOUND', message: '路由不存在', httpStatus: 404 }}
      />,
    );
    expect(output).toContain('当前后端未提供 flaky 台账');
    expect(output).not.toContain('flaky 台账加载失败');
  });

  it('其它错误走可重试错误态', () => {
    const output = renderToStaticMarkup(
      <FlakySummaryPanel
        {...baseProps}
        summary={null}
        loading={false}
        error={{ code: 'INTERNAL_ERROR', message: '服务异常' }}
      />,
    );
    expect(output).toContain('flaky 台账加载失败');
    expect(output).toContain('重试');
  });

  it('没有 flaky 时为空态（并区分「没有 flaky ≠ 全绿」）', () => {
    const output = renderToStaticMarkup(
      <FlakySummaryPanel
        {...baseProps}
        summary={summary({ runFlakyItems: [], cases: [], steps: [], flakyItems: 0, flakyRate: 0 })}
        loading={false}
        error={null}
      />,
    );
    expect(output).toContain('本次运行没有 flaky 项');
    expect(output).toContain('没有 flaky 不等于全绿');
    expect(output).toContain('近 10 次运行没有 flaky 用例');
    expect(output).toContain('未设置（不设限）');
  });

  it('有 flaky 时展示本次明细、用例榜（首次时间/errorHash）与步骤榜', () => {
    const output = renderToStaticMarkup(
      <FlakySummaryPanel {...baseProps} summary={summary()} loading={false} error={null} />,
    );
    expect(output).toContain('case_1#row:1');
    expect(output).toContain('首页问候');
    expect(output).toContain('点击登录');
    expect(output).toContain('h1');
    expect(output).toContain('/cases/case_1/edit');
    expect(output).toContain('33.33%');
    expect(output).toContain('2026-11-01');
    expect(output).toContain('2026-11-11');
    // 窗口切换按钮当前档位处于按下态
    expect(output).toContain('aria-pressed="true"');
    expect(output).toContain('近 20 次');
  });

  it('配置了 flaky 预算时回显上限与结论（超限为危险提示）', () => {
    const violated = renderToStaticMarkup(
      <FlakySummaryPanel
        {...baseProps}
        summary={summary({
          budget: {
            maxRate: 0.05,
            forbidRepeat: true,
            rate: 0.25,
            items: 12,
            flakyItems: 3,
            violateRate: true,
            repeats: ['case_1'],
            violated: true,
            reasons: [
              '本次 flaky 率 25.00%（3/12）超过预算上限 5.00%',
              '用例 case_1 连续两次 flaky（flakyBudget.forbidRepeat=true）',
            ],
          },
        })}
        loading={false}
        error={null}
      />,
    );
    expect(violated).toContain('台账推算：本次 flaky 超出预算');
    expect(violated).toContain('notice-warning');
    expect(violated).toContain('超过预算上限');
    expect(violated).toContain('连续两次 flaky');

    const ok = renderToStaticMarkup(
      <FlakySummaryPanel
        {...baseProps}
        summary={summary({
          budget: {
            maxRate: 0.5,
            forbidRepeat: false,
            rate: 0.083333,
            items: 12,
            flakyItems: 1,
            violateRate: false,
            repeats: [],
            violated: false,
            reasons: [],
          },
        })}
        loading={false}
        error={null}
      />,
    );
    expect(ok).toContain('本次 flaky 未超预算');
    expect(ok).toContain('率 50.00%');
  });

  // ── t12 F2：预算结论交叉校验（run.error 优先于台账推算） ──
  it('run 级 FLAKY_BUDGET_EXCEEDED 优先：台账说未超也按运行结论展示（冲突显式标注）', () => {
    const output = renderToStaticMarkup(
      <FlakySummaryPanel
        {...baseProps}
        summary={summary({ budget: okBudget })}
        loading={false}
        error={null}
        runError={{
          code: 'FLAKY_BUDGET_EXCEEDED',
          message: '用例 case_1 连续两次 flaky（flakyBudget.forbidRepeat=true）',
        }}
      />,
    );
    expect(output).toContain('本次运行因 flaky 预算被判为失败');
    expect(output).toContain('notice-danger');
    expect(output).toContain('连续两次 flaky');
    expect(output).toContain('以运行级判定为准');
    expect(output).toContain('台账推算显示「未超预算」');
    // 已经判失败的运行上，绝不能再出现「未超预算」的结论
    expect(output).not.toContain('本次 flaky 未超预算');
  });

  it('台账推算超限但 run 没有该错误：标为台账推算，并说明以运行状态为准', () => {
    const output = renderToStaticMarkup(
      <FlakySummaryPanel {...baseProps} summary={summary({ budget: violatedBudget })} loading={false} error={null} />,
    );
    expect(output).toContain('台账推算：本次 flaky 超出预算');
    expect(output).toContain('运行记录里没有 FLAKY_BUDGET_EXCEEDED 错误');
    expect(output).toContain('以运行状态与运行错误为准');
    expect(output).not.toContain('本次运行因 flaky 预算被判为失败');
  });

  it('两源一致时明确写「一致」，不制造虚假冲突', () => {
    const output = renderToStaticMarkup(
      <FlakySummaryPanel
        {...baseProps}
        summary={summary({ budget: violatedBudget })}
        loading={false}
        error={null}
        runError={{ code: 'FLAKY_BUDGET_EXCEEDED', message: '本次 flaky 率 25.00%（3/12）超过预算上限 5.00%' }}
      />,
    );
    expect(output).toContain('台账推算与运行级结论一致');
    expect(output).not.toContain('不一致');
  });

  it('resolveFlakyBudgetConclusion：两源优先级与冲突标记', () => {
    expect(
      resolveFlakyBudgetConclusion({
        runErrorCode: 'FLAKY_BUDGET_EXCEEDED',
        runErrorMessage: 'x',
        budget: okBudget,
      }),
    ).toMatchObject({ source: 'run-error', violated: true, conflict: true, errorMessage: 'x' });
    expect(resolveFlakyBudgetConclusion({ runErrorCode: null, budget: violatedBudget })).toMatchObject({
      source: 'ledger',
      violated: true,
      conflict: true,
    });
    expect(
      resolveFlakyBudgetConclusion({
        runErrorCode: null,
        budget: { ...okBudget, maxRate: null, forbidRepeat: false },
      }),
    ).toMatchObject({ source: 'none', violated: false, conflict: false });
  });
});
