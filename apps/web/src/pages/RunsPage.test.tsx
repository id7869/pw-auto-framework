/**
 * 列表页择跑标记（t12 F1）。
 *
 * 页面级 SSR 只有加载/空态（拿不到数据行），所以这里直接渲染导出的行组件 RunListRow，
 * 并断言它用的徽标与详情页 SelectionBadge 逐字一致 —— 两处口径必须同一份实现。
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Run } from '../api/types.ts';
import { SelectionBadge } from '../components/RunFlaky.tsx';
import { RunListRow, RunSelectionTag } from './RunsPage.tsx';

function runFixture(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run_1',
    kind: 'case',
    caseId: 'case_1',
    suiteId: null,
    datasetId: null,
    options: {
      retries: 0,
      workers: 1,
      timeoutMs: 30000,
      trace: 'off',
      screenshot: 'off',
      video: 'off',
      headed: false,
      browser: 'chromium',
      failOnFlaky: false,
    },
    status: 'passed',
    queuePosition: null,
    requestedAt: '2026-11-11T12:00:00.000Z',
    startedAt: '2026-11-11T12:00:01.000Z',
    finishedAt: '2026-11-11T12:00:05.000Z',
    cancelRequestedAt: null,
    exitCode: 0,
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0, durationMs: 4000 },
    itemsCount: 1,
    artifactsCount: 0,
    environment: {
      node: 'v22.0.0',
      playwright: '1.56.0',
      browser: 'chromium 141',
      os: 'win32',
      timezone: 'Asia/Shanghai',
    },
    error: null,
    diagnostics: {
      playwrightCliPath: 'npx playwright',
      command: ['test'],
      specPath: null,
      reportPath: null,
      workspaceDir: '.data/runs/run_1',
      warnings: [],
    },
    idempotencyKey: null,
    ...overrides,
  };
}

function withSelection(selection: NonNullable<Run['options']['selection']>): Run {
  const base = runFixture();
  return { ...base, options: { ...base.options, selection } };
}

const rowProps = { caseLabel: '登录流程', suiteLabel: '回归套件', onCancel: () => undefined };

describe('pages/RunsPage：列表页择跑标记（t12 F1）', () => {
  it('子集运行的行内出现择跑标记，且与详情页同一个 SelectionBadge', () => {
    const selection = { mode: 'lastFailed' as const };
    const badge = renderToStaticMarkup(<SelectionBadge selection={selection} />);
    expect(badge).toContain('只跑上次失败项');

    const row = renderToStaticMarkup(<RunListRow run={withSelection(selection)} {...rowProps} />);
    expect(row).toContain('只跑上次失败项');
    // 逐字一致：列表页不许自己拼一套「择跑」文案
    expect(row).toContain(badge);
  });

  it('grep 子集在列表里回显表达式（与详情页同一文案）', () => {
    const selection = { mode: 'grep' as const, grep: '登录' };
    const row = renderToStaticMarkup(<RunListRow run={withSelection(selection)} {...rowProps} />);
    expect(row).toContain('按用例名与标签在框架侧预筛：登录');
  });

  it('全量运行不加噪音：行内没有择跑标记，RunSelectionTag 渲染为空', () => {
    expect(renderToStaticMarkup(<RunSelectionTag run={runFixture()} />)).toBe('');
    const row = renderToStaticMarkup(<RunListRow run={runFixture()} {...rowProps} />);
    expect(row).not.toContain('只跑');
    expect(row).not.toContain('全量执行');
  });

  it('原有行内信息未被改动破坏（状态/统计/对象/入口）', () => {
    const row = renderToStaticMarkup(<RunListRow run={runFixture()} {...rowProps} />);
    expect(row).toContain('run_1');
    expect(row).toContain('登录流程');
    expect(row).toContain('通过');
    expect(row).toContain('详情');
    expect(row).toContain('/runs/run_1');
  });
});
