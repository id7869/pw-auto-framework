/**
 * 运行快照（内部类型，不对外暴露；用于固化「运行时可见的用例/数据集」）。
 *
 * 为什么需要快照：api-contract §2.7/§3.2 规定历史运行必须可在用例/数据集被修改或删除后
 * 仍然可读、可比对，因此运行创建时把用例（含数据集 enabled 行）整体固化进 DB。
 */

import type { SemanticSnapshot } from '@pw-auto/automation';
import type { CellValue, RowData, RunAuthSnapshot, Step } from '@pw-auto/contracts';

export interface RunDatasetSnapshot {
  id: string;
  name: string;
  columns: string[];
  rows: { rowIndex: number; data: RowData }[];
}

export interface RunCaseSnapshot {
  caseId: string;
  name: string;
  mode: 'steps' | 'code';
  steps: Step[];
  code: string | null;
  tags: string[];
  /** 无数据集时为 null（单次执行） */
  dataset: RunDatasetSnapshot | null;
  /** v4：登录态归属（随快照固化，运行期不再读最新用例配置） */
  systemId?: string | null;
  authMode?: 'inherit' | 'none';
  authProfileId?: string | null;
  /**
   * v5：用例引用的业务语义闭包（含递归依赖）。
   * 建 run / validate / specPreview 时固化；编译期据此内联，缺省会报 SEMANTIC_NOT_FOUND。
   */
  semantics?: SemanticSnapshot[];
}

export interface RunSuiteSnapshot {
  suiteId: string;
  name: string;
  cases: RunCaseSnapshot[];
}

/** v4：创建 run 时固化的逐用例登录态解析计划（只存元数据：无 cookie、无文件路径） */
export interface RunAuthCasePlan {
  caseId: string;
  systemId: string | null;
  authMode?: 'inherit' | 'none';
  plan: RunAuthSnapshot;
}

export interface RunSnapshot {
  kind: 'case' | 'suite';
  /** kind=case 时存在 */
  case: RunCaseSnapshot | null;
  /** kind=suite 时存在 */
  suite: RunSuiteSnapshot | null;
  /** v4：逐用例登录态解析计划（创建时固化，执行期不再重新解析展示口径） */
  authPlan?: RunAuthCasePlan[];
}

export type CellValueType = CellValue;