import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Artifact, RunBaselineChange, RunBaselineChangeList, RunItem } from '../api/types.ts';
import type { EvidenceGroup } from '../lib/evidence.ts';
import {
  AttributionDetail,
  EvidenceGatePanel,
  FailureDiagnosisPanel,
  ItemAttributionCell,
  ItemDiagnosisCell,
  RunAttributionPanel,
} from './RunDiagnosis.tsx';
import { EvidenceBundlePanel } from './RunEvidence.tsx';
import { RunBaselineChangesPanel, baselineChangesTitle } from './RunBaselineChanges.tsx';

function item(overrides: Partial<RunItem> & { itemKey: string }): RunItem {
  return {
    itemKey: overrides.itemKey,
    caseId: overrides.caseId ?? 'case_1',
    rowIndex: overrides.rowIndex ?? 1,
    title: overrides.title ?? '首页问候',
    projectName: overrides.projectName ?? 'chromium',
    outcome: overrides.outcome ?? 'unexpected',
    durationMs: overrides.durationMs ?? 1500,
    attempts: overrides.attempts ?? [],
    diagnosis: overrides.diagnosis,
    attribution: overrides.attribution,
  };
}

const diagnosis = {
  category: 'ASSERTION_MISMATCH' as const,
  evidence: ['expect(locator).toHaveText: 断言不匹配', 'Expected: "你好" Received: "你好 "'],
  recommendations: ['核对期望文本是否包含首尾空格', '必要时改用 toContainText'],
};

function evidenceArtifact(overrides: Partial<Artifact> & { fileName: string }): Artifact {
  return {
    id: overrides.id ?? 'art_1',
    runId: 'run_1',
    itemKey: overrides.itemKey ?? 'case_1#row:1',
    kind: overrides.kind ?? 'other',
    fileName: overrides.fileName,
    sizeBytes: overrides.sizeBytes ?? 20,
    sha256: overrides.sha256 ?? 'a'.repeat(64),
    contentType: overrides.contentType ?? 'application/octet-stream',
    createdAt: overrides.createdAt ?? '2026-11-11T02:00:00.000Z',
  };
}

const contentUrl = (artifact: Artifact): string => `/api/v1/runs/run_1/artifacts/${artifact.id}/content`;

describe('components/RunDiagnosis：失败诊断呈现', () => {
  it('无 diagnosis 时给中性占位（通过项不产生诊断）', () => {
    expect(renderToStaticMarkup(<ItemDiagnosisCell diagnosis={undefined} />)).toContain('—');
  });

  it('有 diagnosis 时展示中文类别、证据摘要与建议动作，且可折叠', () => {
    const output = renderToStaticMarkup(<ItemDiagnosisCell diagnosis={diagnosis} />);
    expect(output).toContain('<details');
    expect(output).toContain('断言不匹配');
    expect(output).toContain('证据 2 条 · 建议 2 条');
    expect(output).toContain('判定证据（原文片段）');
    expect(output).toContain('Expected: &quot;你好&quot;');
    expect(output).toContain('建议动作');
    expect(output).toContain('核对期望文本是否包含首尾空格');
    expect(output).toContain('规则推断');
  });

  it('汇总面板：没有诊断时为空态', () => {
    const output = renderToStaticMarkup(<FailureDiagnosisPanel items={[item({ itemKey: 'case_1#row:1', outcome: 'expected' })]} />);
    expect(output).toContain('暂无失败诊断');
    expect(output).toContain('通过项不落 diagnosis 字段');
  });

  it('汇总面板：按类别计数并标注推断', () => {
    const output = renderToStaticMarkup(
      <FailureDiagnosisPanel
        items={[
          item({ itemKey: 'case_1#row:1', diagnosis }),
          item({ itemKey: 'case_1#row:2', diagnosis: { ...diagnosis, category: 'AUTH' } }),
          item({ itemKey: 'case_1#row:3', diagnosis: { ...diagnosis, evidence: [], recommendations: [] } }),
        ]}
      />,
    );
    expect(output).toContain('共 <strong>3</strong> 个结果项带失败诊断');
    expect(output).toContain('断言不匹配');
    expect(output).toContain('2 项');
    expect(output).toContain('登录态失效');
    expect(output).toContain('非官方结论');
  });
});

describe('components/RunDiagnosis：归因两维（N1）', () => {
  const attribution = {
    dimension: 'channel' as const,
    signals: ['LOCATOR_CHANNEL_MISMATCH' as const],
    evidenceRefs: ['通道矩阵：role 失败 / 坐标成功（3/3）'],
  };

  it('没有归因字段时给「未采集」，不猜维度', () => {
    expect(renderToStaticMarkup(<ItemAttributionCell attribution={undefined} />)).toContain('未采集');
    const detail = renderToStaticMarkup(<AttributionDetail attribution={undefined} />);
    expect(detail).toContain('未采集');
    expect(detail).not.toContain('未知');
  });

  it('逐项单元展示维度中文名与信号数', () => {
    const output = renderToStaticMarkup(<ItemAttributionCell attribution={attribution} />);
    expect(output).toContain('通道');
    expect(output).toContain('信号 1 个');
  });

  it('归因正文展示维度、信号、证据原文与「非官方结论」声明', () => {
    const output = renderToStaticMarkup(<AttributionDetail attribution={attribution} />);
    expect(output).toContain('通道');
    expect(output).toContain('LOCATOR_CHANNEL_MISMATCH');
    expect(output).toContain('定位通道不匹配');
    expect(output).toContain('通道矩阵：role 失败 / 坐标成功（3/3）');
    expect(output).toContain('非官方结论');
    expect(output).toContain('归因信号（1 个）');
  });

  it('维度为「未知」时信号必然为空，正文明确说明证据不足', () => {
    const output = renderToStaticMarkup(
      <AttributionDetail
        attribution={{ dimension: 'unknown', signals: [], evidenceRefs: [], note: '证据不足：规则未命中可自证特征' }}
      />,
    );
    expect(output).toContain('未知');
    expect(output).toContain('没有命中任何信号');
    expect(output).toContain('证据不足：规则未命中可自证特征');
  });

  it('汇总面板：运行级与逐项都没有归因时为空态「未采集」', () => {
    const output = renderToStaticMarkup(
      <RunAttributionPanel items={[item({ itemKey: 'case_1#row:1', outcome: 'expected' })]} />,
    );
    expect(output).toContain('归因两维：未采集');
    expect(output).toContain('不等于「没有归因问题」');
  });

  it('汇总面板：运行级归因 + 逐项维度分布计数', () => {
    const output = renderToStaticMarkup(
      <RunAttributionPanel
        attribution={attribution}
        items={[
          item({ itemKey: 'case_1#row:1', attribution }),
          item({
            itemKey: 'case_1#row:2',
            attribution: { dimension: 'timing', signals: ['TIMING_NOT_READY'], evidenceRefs: ['3 次结果不一致'] },
          }),
        ]}
      />,
    );
    expect(output).toContain('运行级归因');
    expect(output).toContain('逐项归因分布（2 个结果项有归因）');
    expect(output).toContain('时序');
    expect(output).toContain('· 1 项');
  });
});

describe('components/RunDiagnosis：证据门（N5）', () => {
  it('没有申报时给「未采集」，并声明「不代表证据充分」', () => {
    const output = renderToStaticMarkup(<EvidenceGatePanel gate={undefined} />);
    expect(output).toContain('证据门结论：未采集');
    expect(output).toContain('不代表证据充分');
  });

  it('通过：展示结论、证据类、可复现次数与矩阵引用', () => {
    const output = renderToStaticMarkup(
      <EvidenceGatePanel
        gate={{
          conclusion: 'productDefect',
          mode: 'enforce',
          verdict: 'pass',
          violations: [],
          evidence: [
            { kind: 'crossChannelContrast', refs: ['matrix#1'], reproducibleRuns: 3 },
            { kind: 'productSideObservable', refs: ['aria#2'], reproducibleRuns: 3 },
          ],
          contrastMatrixRef: 'matrix#1',
          stable: true,
        }}
      />,
    );
    expect(output).toContain('证据充分（结论成立）');
    expect(output).toContain('被测系统缺陷');
    expect(output).toContain('E1 跨通道对照');
    expect(output).toContain('E2 产品侧可观测');
    expect(output).toContain('3 / 3');
    expect(output).toContain('达标');
    expect(output).toContain('matrix#1');
    expect(output).toContain('人工对照一律不算证据');
  });

  it('不通过：展示规则码、中文违规说明与「可复现次数不足」', () => {
    const output = renderToStaticMarkup(
      <EvidenceGatePanel
        gate={{
          conclusion: 'productDefect',
          mode: 'enforce',
          verdict: 'fail',
          violations: [
            { rule: 'PRODUCT_DEFECT_REQUIRES_E1_E2', message: 'productDefect 结论必须同时提供 E1 跨通道对照与 E2 产品侧可观测' },
            { rule: 'REPRODUCIBLE_RUNS_BELOW_MIN', message: '可复现次数 1 次低于最低要求 3 次' },
          ],
          evidence: [{ kind: 'crossChannelContrast', refs: ['matrix#1'], reproducibleRuns: 1 }],
        }}
      />,
    );
    expect(output).toContain('证据不足（结论被判无效）');
    expect(output).toContain('PRODUCT_DEFECT_REQUIRES_E1_E2');
    expect(output).toContain('可复现次数 1 次低于最低要求 3 次');
    expect(output).toContain('1 / 3');
    expect(output).toContain('不足（任意结论都要求 ≥3）');
  });
});

describe('components/RunEvidence：证据包呈现', () => {
  it('没有证据产物时为空态（说明采集条件）', () => {
    const output = renderToStaticMarkup(<EvidenceBundlePanel groups={[]} contentUrl={contentUrl} />);
    expect(output).toContain('暂无失败证据包');
    expect(output).toContain('通过项与成功运行不会产出证据');
  });

  it('F3：结果项计数不含运行级分组，单独列出「运行级证据 N 组」', () => {
    const groups: EvidenceGroup[] = [
      {
        itemKey: 'case_1#row:1',
        bundles: [],
        parts: {
          aria: [evidenceArtifact({ id: 'art_aria2', fileName: 'aria.yml', kind: 'aria-failure', contentType: 'application/yaml' })],
          console: [],
          network: [],
        },
        totalBytes: 10,
        latestCreatedAt: null,
      },
      {
        itemKey: null,
        bundles: [],
        parts: {
          aria: [],
          console: [],
          network: [evidenceArtifact({ id: 'art_net2', itemKey: null, fileName: 'network.json', contentType: 'application/json' })],
        },
        totalBytes: 20,
        latestCreatedAt: null,
      },
    ];
    const output = renderToStaticMarkup(<EvidenceBundlePanel groups={groups} contentUrl={contentUrl} />);
    expect(output).toContain('结果项 1 个带证据');
    expect(output).toContain('运行级证据 1 组');
    expect(output).not.toContain('2 个结果项带证据');
  });

  it('有证据时展示三块证据、证据包下载与未采集块的空态', () => {
    const groups: EvidenceGroup[] = [
      {
        itemKey: 'case_1#row:1',
        bundles: [evidenceArtifact({ id: 'art_zip', fileName: 'evidence.zip', kind: 'evidence-bundle', contentType: 'application/zip', sizeBytes: 2048, sha256: 'b'.repeat(64) })],
        parts: {
          aria: [evidenceArtifact({ id: 'art_aria', fileName: 'aria.yml', kind: 'aria-failure', contentType: 'application/yaml' })],
          console: [evidenceArtifact({ id: 'art_console', fileName: 'console.txt', contentType: 'text/plain', sha256: 'c'.repeat(64) })],
          network: [],
        },
        totalBytes: 2088,
        latestCreatedAt: '2026-11-11T02:00:00.000Z',
      },
    ];
    const output = renderToStaticMarkup(
      <EvidenceBundlePanel groups={groups} items={[item({ itemKey: 'case_1#row:1', title: '首页问候' })]} contentUrl={contentUrl} />,
    );
    expect(output).toContain('case_1#row:1');
    expect(output).toContain('首页问候');
    expect(output).toContain('采集到 2 / 3 块证据');
    expect(output).toContain('下载证据包');
    expect(output).toContain('页面结构快照（aria）');
    expect(output).toContain('浏览器控制台（console）');
    expect(output).toContain('网络请求（network）');
    expect(output).toContain('/api/v1/runs/run_1/artifacts/art_aria/content');
    expect(output).toContain('展开查看');
    expect(output).toContain('未登记到该证据文件');
    expect(output).toContain('aria.yml');
  });
});

describe('components/RunBaselineChanges：基线变更呈现', () => {
  const baseProps = {
    data: null as RunBaselineChangeList | null,
    loading: false,
    error: null,
    updateSnapshots: 'none' as const,
    onRetry: () => undefined,
  };

  const change = (kind: RunBaselineChange['change'], path: string): RunBaselineChange => ({
    runId: 'run_1',
    caseId: 'case_1',
    path,
    change: kind,
    sha256: 'f'.repeat(64),
    sizeBytes: 10,
    mode: 'all',
    createdAt: '2026-11-11T02:00:00.000Z',
  });

  it('首次加载时为加载态', () => {
    const output = renderToStaticMarkup(<RunBaselineChangesPanel {...baseProps} loading />);
    expect(output).toContain('正在加载基线变更');
  });

  it('后端没有该端点时给空态而不是报错', () => {
    const output = renderToStaticMarkup(
      <RunBaselineChangesPanel {...baseProps} error={{ code: 'NOT_FOUND', message: '路由不存在', httpStatus: 404 }} />,
    );
    expect(output).toContain('当前后端未提供基线变更台账');
    expect(output).toContain('baseline-changes');
  });

  it('没有变更时为空态并回显更新策略', () => {
    const output = renderToStaticMarkup(
      <RunBaselineChangesPanel {...baseProps} data={{ runId: 'run_1', items: [] }} updateSnapshots="none" />,
    );
    expect(output).toContain('本次运行没有基线变更');
    expect(output).toContain('不更新（none）');
  });

  it('请求了非 none 但没有命中快照时给出中性提示', () => {
    const output = renderToStaticMarkup(
      <RunBaselineChangesPanel {...baseProps} data={{ runId: 'run_1', items: [] }} updateSnapshots="all" />,
    );
    expect(output).toContain('已请求 updateSnapshots=all');
    expect(output).toContain('没有命中任何快照');
  });

  it('有变更时提示「需人工确认」并逐文件列表', () => {
    const data: RunBaselineChangeList = {
      runId: 'run_1',
      items: [
        { runId: 'run_1', caseId: 'case_1', path: 'case_1-snapshots/home.png', change: 'added', sha256: 'd'.repeat(64), sizeBytes: 1024, mode: 'all', createdAt: '2026-11-11T02:00:00.000Z' },
        { runId: 'run_1', caseId: null, path: 'case_1-snapshots/list.png', change: 'updated', sha256: 'e'.repeat(64), sizeBytes: 2048, mode: 'all', createdAt: '2026-11-11T02:00:01.000Z' },
      ],
    };
    const output = renderToStaticMarkup(<RunBaselineChangesPanel {...baseProps} data={data} updateSnapshots="all" />);
    // P0 F1：标题由三态动态拼出（这里是 1 新增 + 1 变更、无删除），不再钉死一句固定文案
    const title = baselineChangesTitle(data.items);
    expect(output).toContain(title);
    expect(title).toContain('新增 1 个');
    expect(title).toContain('变更 1 个');
    expect(title).not.toContain('删除');
    expect(output).toContain('新增 1 · 变更 1 · 删除 0');
    expect(output).toContain('case_1-snapshots/home.png');
    expect(output).toContain('case_1-snapshots/list.png');
    expect(output).toContain('新增快照');
    expect(output).toContain('变更快照');
    // 文案与后端可达条件对齐（t23）：删除只在 all + 未分片 + 用例通过时才可能登记
    expect(output).toContain('updateSnapshots=all');
    expect(output).toContain('不会被当成删除');
  });

  // ── P0 F1（t6）：标题三态 —— 有删除时必须显式写「删除」 ──
  it('只有新增时标题不出现变更/删除', () => {
    const title = baselineChangesTitle([change('added', 'a.png'), change('added', 'b.png')]);
    expect(title).toBe('本次新增 2 个快照基线，需人工确认');
    expect(title).not.toContain('变更');
    expect(title).not.toContain('删除');
  });

  it('只有变更时标题只写变更', () => {
    const title = baselineChangesTitle([change('updated', 'u.png')]);
    expect(title).toBe('本次变更 1 个快照基线，需人工确认');
    expect(title).not.toContain('删除');
  });

  it('removed-only：标题显式写「删除」，不冒充新增/变更', () => {
    const title = baselineChangesTitle([change('removed', 'gone.png'), change('removed', 'old.png')]);
    expect(title).toBe('本次删除 2 个快照基线，需人工确认');
    expect(title).not.toContain('新增');
    expect(title).not.toContain('变更');
  });

  it('三种变更同时出现时按 新增/变更/删除 全写出', () => {
    const title = baselineChangesTitle([
      change('removed', 'r.png'),
      change('added', 'a.png'),
      change('updated', 'u.png'),
    ]);
    expect(title).toBe('本次新增 1 个 / 变更 1 个 / 删除 1 个快照基线，需人工确认');
  });

  it('removed-only 渲染为危险提示并给出删除徽标', () => {
    const data: RunBaselineChangeList = { runId: 'run_1', items: [change('removed', 'gone.png')] };
    const output = renderToStaticMarkup(
      <RunBaselineChangesPanel {...baseProps} data={data} updateSnapshots="all" />,
    );
    const title = baselineChangesTitle(data.items);
    expect(output).toContain(title);
    expect(title).toContain('删除 1 个');
    expect(title).not.toContain('新增');
    expect(output).toContain('notice-danger');
    expect(output).toContain('删除快照');
  });

  it('其它错误走可重试错误态', () => {
    const output = renderToStaticMarkup(
      <RunBaselineChangesPanel {...baseProps} error={{ code: 'INTERNAL_ERROR', message: '服务异常' }} />,
    );
    expect(output).toContain('基线变更加载失败');
    expect(output).toContain('重试');
  });
});
