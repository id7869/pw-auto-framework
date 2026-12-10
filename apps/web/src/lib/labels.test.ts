import { describe, expect, it } from 'vitest';
import { ARTIFACT_KINDS, BASELINE_CHANGE_KINDS, DIAGNOSIS_CATEGORIES } from '@pw-auto/contracts';
import {
  ARTIFACT_KIND_LABELS,
  ATTRIBUTION_CATEGORY_LABELS,
  ATTRIBUTION_CONFIDENCE_LABELS,
  ATTRIBUTION_DISCLAIMER,
  BASELINE_SCOPE_LABELS,
  BASELINE_CHANGE_LABELS,
  CASE_MODE_LABELS,
  COMPARISON_CHANGE_LABELS,
  DATASET_SOURCE_LABELS,
  DIAGNOSIS_CATEGORY_HINTS,
  DIAGNOSIS_CATEGORY_LABELS,
  ERROR_CODE_LABELS,
  FAILURE_CATEGORY_LABELS,
  METRIC_AUTO_CLOSE_NOTE,
  METRIC_ENDPOINT_UNAVAILABLE_NOTE,
  METRIC_LOOP_NOTE,
  METRIC_MATRIX_REUSE_NOTE,
  METRIC_MISJUDGE_NOTE,
  METRIC_SCOPE_LABELS,
  METRIC_WINDOW_NOTE,
  OUTCOME_LABELS,
  PASS_RATE_NOTE,
  RUN_STATUS_LABELS,
  SELECTION_MODE_LABELS,
  UPDATE_SNAPSHOT_MODE_LABELS,
  VERDICT_BASIS_NOTE,
  agentLoopLabel,
  errorCodeLabel,
  failureCategoryLabel,
  labelOf,
  selectionLabel,
} from './labels.ts';

describe('lib/labels：中文文案映射', () => {
  it('运行 6 态', () => {
    expect(Object.keys(RUN_STATUS_LABELS)).toEqual(['queued', 'running', 'passed', 'failed', 'cancelled', 'error']);
    expect(RUN_STATUS_LABELS.queued).toBe('排队中');
    expect(RUN_STATUS_LABELS.running).toBe('运行中');
    expect(RUN_STATUS_LABELS.passed).toBe('通过');
  });

  it('逐项结果 6 态与 10 类差异', () => {
    expect(Object.keys(OUTCOME_LABELS)).toHaveLength(6);
    expect(OUTCOME_LABELS.flaky).toContain('偶发');
    expect(Object.keys(COMPARISON_CHANGE_LABELS)).toHaveLength(10);
    expect(COMPARISON_CHANGE_LABELS.newly_failed).toBe('新增失败');
    expect(COMPARISON_CHANGE_LABELS.became_flaky).toContain('偶发');
  });

  it('产物类型与合同包 ARTIFACT_KINDS 同源（v3 共 13 类）、基线、模式、数据集来源', () => {
    expect(Object.keys(ARTIFACT_KIND_LABELS).sort()).toEqual([...ARTIFACT_KINDS].sort());
    expect(ARTIFACT_KIND_LABELS['evidence-bundle']).toContain('证据');
    expect(ARTIFACT_KIND_LABELS.trace).toContain('Trace');
    expect(BASELINE_SCOPE_LABELS.case).toBe('用例');
    expect(CASE_MODE_LABELS.code).toContain('原始');
    expect(DATASET_SOURCE_LABELS.csv).toContain('CSV');
  });

  it('错误码覆盖合同 §10 的固定枚举', () => {
    for (const code of [
      'INVALID_JSON',
      'PATH_FORBIDDEN',
      'CAPABILITY_DISABLED',
      'NOT_FOUND',
      'VERSION_CONFLICT',
      'CONFIRM_REQUIRED',
      'VALIDATION_FAILED',
      'INVALID_STEP',
      'UNKNOWN_COLUMN',
      'EMPTY_DATASET',
      'RUN_NOT_TERMINAL',
      'NOT_IMPLEMENTED',
      'SUBPROCESS_ERROR',
      'TOOL_TIMEOUT',
      'RUN_INTERRUPTED',
      'INTERNAL_ERROR',
    ]) {
      expect(ERROR_CODE_LABELS[code]?.length).toBeGreaterThan(0);
    }
    expect(errorCodeLabel('UNKNOWN_X')).toBe('UNKNOWN_X');
    expect(errorCodeLabel('INVALID_STEP')).toBe('步骤配置不合法');
  });

  it('归因标签与免责声明（推断）', () => {
    expect(FAILURE_CATEGORY_LABELS.locator_not_found).toBe('元素未找到');
    expect(FAILURE_CATEGORY_LABELS.unknown).toBe('无法归因');
    expect(ATTRIBUTION_CONFIDENCE_LABELS.high).toContain('置信度');
    expect(ATTRIBUTION_DISCLAIMER).toContain('推断');
    expect(VERDICT_BASIS_NOTE).toContain('胶水层计算');
    expect(PASS_RATE_NOTE).toContain('胶水层');
  });

  it('8 类失败原因分类全部有中文标签，且与旧别名一致', () => {
    const expected: Record<string, string> = {
      locator_not_found: '元素未找到',
      timeout: '超时',
      assertion_mismatch: '断言不匹配',
      navigation_error: '导航错误',
      network_error: '网络错误',
      data_error: '数据问题',
      environment_error: '环境问题',
      unknown: '无法归因',
    };
    expect(Object.keys(FAILURE_CATEGORY_LABELS)).toHaveLength(8);
    for (const [category, label] of Object.entries(expected)) {
      expect(FAILURE_CATEGORY_LABELS[category as keyof typeof FAILURE_CATEGORY_LABELS]).toBe(label);
      expect(failureCategoryLabel(category)).toBe(label);
      expect(ATTRIBUTION_CATEGORY_LABELS[category as keyof typeof ATTRIBUTION_CATEGORY_LABELS]).toBe(label);
    }
    expect(failureCategoryLabel('assertion_mismatch')).toBe('断言不匹配');
    expect(failureCategoryLabel(null)).toBe('无失败分类');
    expect(failureCategoryLabel(undefined)).toBe('无失败分类');
    expect(failureCategoryLabel('unknown_category')).toBe('unknown_category');
  });

  it('v3：8 类失败诊断与 3 类基线变更文案齐全', () => {
    expect(Object.keys(DIAGNOSIS_CATEGORY_LABELS).sort()).toEqual([...DIAGNOSIS_CATEGORIES].sort());
    for (const category of DIAGNOSIS_CATEGORIES) {
      expect(DIAGNOSIS_CATEGORY_LABELS[category].length).toBeGreaterThan(0);
      expect(DIAGNOSIS_CATEGORY_HINTS[category].length).toBeGreaterThan(0);
    }
    expect(DIAGNOSIS_CATEGORY_LABELS.ASSERTION_MISMATCH).toContain('断言');
    expect(DIAGNOSIS_CATEGORY_LABELS.UNKNOWN).toContain('无法归因');
    // F1（t10 评审）：NET_ERROR 文案必须与后端规则一致（只匹配 net:: 与 5xx 子集；401/403 归 AUTH）
    expect(DIAGNOSIS_CATEGORY_HINTS.NET_ERROR).not.toContain('4xx');
    expect(DIAGNOSIS_CATEGORY_HINTS.NET_ERROR).toContain('net::ERR');
    expect(DIAGNOSIS_CATEGORY_HINTS.NET_ERROR).toContain('502');
    expect(DIAGNOSIS_CATEGORY_HINTS.AUTH).toContain('401/403');
    expect(UPDATE_SNAPSHOT_MODE_LABELS.none).toContain('不更新');
    expect(Object.keys(BASELINE_CHANGE_LABELS).sort()).toEqual([...BASELINE_CHANGE_KINDS].sort());
    expect(BASELINE_CHANGE_LABELS.added).toContain('新增');
  });

  it('agent loop 中文标签与兜底', () => {
    expect(agentLoopLabel('claude')).toBe('Claude Code');
    expect(agentLoopLabel('vscode-legacy')).toContain('legacy');
    expect(agentLoopLabel('other')).toBe('other');
    expect(labelOf(RUN_STATUS_LABELS, 'passed')).toBe('通过');
    expect(labelOf(RUN_STATUS_LABELS, null)).toBe('—');
  });

  // P1（plan §4.5）：择跑文案 —— 缺省/全量要中性，子集要带上真正的筛选参数（t27 语义）
  it('择跑文案按模式动态生成，且不夸大框架真实能力', () => {
    expect(Object.keys(SELECTION_MODE_LABELS).sort()).toEqual(['all', 'changed', 'grep', 'lastFailed']);
    expect(SELECTION_MODE_LABELS.all).toBe('全量执行');
    expect(selectionLabel(undefined)).toContain('全量执行');
    expect(selectionLabel(null)).toContain('未指定子集');
    expect(selectionLabel({ mode: 'all' })).toContain('全量执行');
    expect(selectionLabel({ mode: 'lastFailed' })).toBe('只跑上次失败项');
    // t27：grep 由框架侧按「用例名 + 标签」预筛，官方 --grep 不再参与 → 不能写「按标题筛选」
    expect(selectionLabel({ mode: 'grep' })).toBe('按用例名与标签在框架侧预筛');
    expect(selectionLabel({ mode: 'grep', grep: '登录' })).toBe('按用例名与标签在框架侧预筛：登录');
    expect(SELECTION_MODE_LABELS.grep).not.toContain('标题筛选');
    // t27：changed 比较用例执行相关快照（框架级），不是 git 文件级改动
    expect(selectionLabel({ mode: 'changed' })).toBe('只跑用例快照有变化的用例');
    expect(SELECTION_MODE_LABELS.changed).not.toContain('受改动影响');
    expect(SELECTION_MODE_LABELS.changed).not.toContain('文件');
    // since 仍在契约里（历史留档兼容），但 api 对 changed+since 直接 422 → 文案不再回显它
    expect(selectionLabel({ mode: 'changed', since: 'origin/main' })).toBe('只跑用例快照有变化的用例');
    expect(selectionLabel({ mode: 'changed', since: 'origin/main' })).not.toContain('origin/main');
  });
});

// B2（评审）：看板闭环率改读后端端点后，文案必须写真实情况 —— 窗口口径与后端口径是两回事
describe('lib/labels：度量口径文案（B2）', () => {
  it('自动闭环率标明来源（GET /api/v1/metrics）、用例链路与全库', () => {
    expect(METRIC_AUTO_CLOSE_NOTE).toContain('GET /api/v1/metrics');
    expect(METRIC_AUTO_CLOSE_NOTE).toContain('用例链路');
    expect(METRIC_AUTO_CLOSE_NOTE).toContain('全库');
    expect(METRIC_AUTO_CLOSE_NOTE).toContain('closedCases');
    expect(METRIC_AUTO_CLOSE_NOTE).toContain('failedCases');
    // 旧版本把「前端窗口公式」说成「与后端 AUTO_CLOSE_RATE_SQL 同源」：假声明必须消失
    expect(METRIC_AUTO_CLOSE_NOTE).not.toContain('同源');
  });

  it('窗口口径明写「窗口 ≠ 全库」，且不再声称与后端 SQL 同源', () => {
    expect(METRIC_WINDOW_NOTE).toContain('窗口 ≠ 全库');
    expect(METRIC_WINDOW_NOTE).not.toContain('同源');
    for (const note of [METRIC_MISJUDGE_NOTE, METRIC_LOOP_NOTE, METRIC_MATRIX_REUSE_NOTE]) {
      expect(note).not.toContain('同源');
      expect(note).toContain('口径');
    }
  });

  it('两类口径分别标注：用例链路（全库）与窗口（不是全库）不能混用', () => {
    expect(METRIC_SCOPE_LABELS.caseChain).toContain('全库');
    expect(METRIC_SCOPE_LABELS.caseChain).toContain('GET /api/v1/metrics');
    expect(METRIC_SCOPE_LABELS.window).toContain('不是全库');
    expect(METRIC_SCOPE_LABELS.caseChain).not.toBe(METRIC_SCOPE_LABELS.window);
  });

  it('端点不可用的说明：未采集 + 不回退本地公式 + 不把缺数据当 0%', () => {
    expect(METRIC_ENDPOINT_UNAVAILABLE_NOTE).toContain('GET /api/v1/metrics');
    expect(METRIC_ENDPOINT_UNAVAILABLE_NOTE).toContain('未采集');
    expect(METRIC_ENDPOINT_UNAVAILABLE_NOTE).toContain('不回退');
    expect(METRIC_ENDPOINT_UNAVAILABLE_NOTE).toContain('0%');
  });
});