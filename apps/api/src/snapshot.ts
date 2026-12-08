/**
 * 运行快照（内部类型，不对外暴露；用于固化「运行时可见的用例/数据集」）。
 *
 * 为什么需要快照：api-contract §2.7/§3.2 规定历史运行必须可在用例/数据集被修改或删除后
 * 仍然可读、可比对，因此运行创建时把用例（含数据集 enabled 行）整体固化进 DB。
 */

import type { SemanticSnapshot } from '@pw-auto/automation';
import type { CaseConfig, CellValue, RowData, RunAuthSnapshot, Step } from '@pw-auto/contracts';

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
   * v3：是否串行执行（plan §4.7）。随快照固化，运行期按快照判定，不回读用例最新配置；
   * 取值统一由 contracts 的 resolveCaseSerial 收敛（顶层 serial 与 config.serial 逻辑或）。
   */
  serial?: boolean;
  /**
   * P1（plan §4.9）：是否用 Fact Base 生成 aria 结构基线（等价 case.structureBaseline）。
   * 随快照固化：运行期按快照判定，避免「建单后改了用例开关」导致同一次运行半套行为。
   */
  structureBaseline?: boolean;
  /**
   * v3：用例级原生配置（随快照固化）。
   * 为什么必须进快照：serial 的「零重试/零并行」不能只看 run.options ——
   * 用例级 config.retries 会被编译器一起发射（specCompiler 同时发 mode:'serial' 与 retries），
   * 只查 run 级会造成「宣称 0/1/1、实际能绕过」（t9 评审 F1）。
   */
  config?: CaseConfig | null;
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