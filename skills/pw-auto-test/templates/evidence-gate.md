# 证据门自检表（evidence gate）

> 用途：**对外下结论之前**逐条自检。结论必须由 E1–E4 四类**机器**证据支撑，人工对照一律不算证据。
> 机器口径（唯一事实来源）：`packages/contracts/src/run.ts`（词表 + schema）+ `apps/api/src/services/evidence-gate.ts`（纯规则、无 LLM、无 IO）。
> 本文件是**操作模板**（不是官方 `--prompts` 产物）。

## 0. 一句话

「先有证据，后有结论」：`productDefect` 必须**同时**有 E1 跨通道对照 + E2 产品侧可观测；任意结论的可复现次数 ≥ 3。
缺一条 → `422 EVIDENCE_GATE_UNMET`（`enforce` 档），**不建 run、不占排队名额、不建工作区**。

## 1. 申报写在哪

`POST /api/v1/runs` 的 `options.evidenceGate`（复用既有 `options_json` 落库，不新增列）：

```jsonc
{
  "target": { "kind": "case", "caseId": "case_x" },
  "options": {
    "evidenceGate": {
      "conclusion": "productDefect",        // 6 选一（§2）
      "evidence": [
        { "kind": "crossChannelContrast",  "refs": ["matrix:run_20261209_ab12"], "reproducibleRuns": 3 },
        { "kind": "productSideObservable", "refs": ["req-400-body", "后端状态导出"], "reproducibleRuns": 3 }
      ],
      "contrastMatrixRef": "matrix:run_20261209_ab12",  // 用了 E1 必填（E3/E4/unstable 不要求，t48）；必须是 matrix:<真实 runId>，中文标签过不了 ref 解析
      "stable": true,                                    // false = 已知偶发（与 productDefect 互斥）
      "mode": "enforce"                                  // 缺省 enforce；warn = 放行但留痕
    }
  }
}
```

`evidenceGateClaimSchema` 是 `.strict()`：`conclusion` / `evidence`（可为空数组，但空数组必被判 `EVIDENCE_EMPTY`）/ `contrastMatrixRef?` / `stable?` / `mode?`，**多一个键就 422 `VALIDATION_FAILED`**。
每条证据 `evidenceItemSchema` 也是 `.strict()`：`kind` + `refs`（1..20 条，每条 1..2000 字符，**空引用等于空口**）+ `reproducibleRuns`（0..50）。

## 2. 结论 6 类（`CONCLUSION_KINDS`，顺序即报表顺序）

| 结论 | 中文名 | 含义 |
|---|---|---|
| `automationChannel` | 自动化通道问题 | 换通道能过 → 是自动化手段的问题 |
| `productDefect` | 产品缺陷 | 全通道稳定失败 **且** 产品侧有可观测异常 |
| `testData` | 测试数据问题 | 单变量对照：换数据即变 |
| `environment` | 环境问题 | 基线环境通过、当前环境失败 |
| `unstable` | 不稳定 | 显式 `stable:false`，或单变量对照 |
| `unknown` | 未知 | **不下结论**（等于不申报） |

## 3. 证据 4 类（`EVIDENCE_KINDS` = E1–E4）

| 证据 | 中文名 | 什么算数 |
|---|---|---|
| `crossChannelContrast` | E1 跨通道对照 | 同一控件换通道后：**要么存在可通过通道**（`automationChannel` 用），**要么全通道稳定失败**（`productDefect` 用，还必须叠 E2）——方向按结论区分，见下方说明。**t36 起可由框架实探矩阵直接提供**：`POST /api/v1/runs/{runId}/probe` 产出后，`contrastMatrixRef` 写 `matrix:<runId>`（或 `run:<runId>` / `case:<caseId>`）、`refs` 放矩阵标识（见 `templates/probe-matrix.md`） |
| `productSideObservable` | E2 产品侧可观测 | 接口 4xx/5xx + body、后端状态/单据导出、aria/视觉基线差异等**产品自身产物** |
| `singleVariableControl` | E3 单变量对照 | 只改一个变量（数据 / 输入方式）后结论翻转 |
| `baselineDelta` | E4 回归基线对照 | 基线环境通过、当前环境失败 |

> **E1 的机器支撑（t48 / 评审 B1：方向按结论区分，别读成「一律 verdict=channel」）**：
> - `productDefect` 的 E1 要「**全通道失败**」矩阵（没有任何通道 `pass>0` 且 `verdict≠channel`）；
> - `automationChannel` 的 E1 要「**存在可通过通道**」的对照（`verdict=channel`）。
>
> 矩阵不可用（`POST /probe` 返回 501）时**不要伪造 E1**，按「证据不足」处理。
> **矩阵还必须完整（t54）**：`cells` 非空、覆盖**定位通道** role/dispatch/coord（`MATRIX_REQUIRED_CHANNELS` = `ESCALATION_CHANNELS` 去掉 `networkWait`，与归因的 `ATTRIBUTION_MATRIX_CHANNELS` 同源；`networkWait` 是等待通道，不算定位对照）、`repeat ≥ 3` 且每格实测 `pass+fail ≥ 3`（`MATRIX_MIN_ATTEMPTS`，plan 原则 P3「三次一致」）；不完整 → `EVIDENCE_MATRIX_INCOMPLETE`，**两个方向都不放行**。探针缺省跑的四通道矩阵照样满足（多出的 networkWait 格不影响）。
>
> 机器口径（可直接核对）：规则码 `EVIDENCE_GATE_RULE_IDS` 共 **14** 条（`apps/api/src/services/evidence-gate.ts:44-64`）；完整性 `matrixCompletenessIssue()`（同文件 `:256-290`，通道集合 `:240`、`MATRIX_MIN_ATTEMPTS` `:242`）；方向判定 `judgeAllChannelsFailed` `:293` / `judgePassingChannel` `:315`（出口 `evaluateMatrixEvidence` `:340-379`）。

## 4. 结论 × 证据匹配表（`CONCLUSION_REQUIRED_EVIDENCE`）

| 结论 | 必需证据 |
|---|---|
| `productDefect` | E1 **且** E2 |
| `automationChannel` | E1 |
| `testData` | E3 |
| `environment` | E4 |
| `unstable` | E3 **或** `stable:false` + 3 次记录 |
| `unknown` | 无（不下结论） |

## 5. 违规规则码（`EVIDENCE_GATE_RULE_IDS`，共 14 条；机器码，别当文案用）

| rule | 触发 | 怎么补 |
|---|---|---|
| `EVIDENCE_EMPTY` | `evidence` 为空 | 去补 E1–E4，别写「人工确认过」 |
| `REPRODUCIBLE_RUNS_BELOW_MIN` | 某条证据 `reproducibleRuns < 3` | 复现到 3 次；单次偶发不得定性 |
| `PRODUCT_DEFECT_REQUIRES_E1_E2` | 产品缺陷缺 E1 或 E2 | 补另一类证据（只补一类不够） |
| `AUTOMATION_CHANNEL_REQUIRES_E1` | 通道结论缺 E1 | 补通道矩阵 |
| `TEST_DATA_REQUIRES_E3` | 数据结论缺 E3 | 补单变量对照（换数据重跑） |
| `ENVIRONMENT_REQUIRES_E4` | 环境结论缺 E4 | 补基线环境对照 |
| `UNSTABLE_REQUIRES_E3_OR_STABLE_FALSE` | 不稳定结论既无 E3 又没显式 `stable:false` | 二选一 |
| `PRODUCT_DEFECT_CONTRADICTS_UNSTABLE` | `stable:false` 却要定产品缺陷 | 偶发先按 `unstable` 处理 |
| `CONTRAST_MATRIX_REF_REQUIRED` | 用了 **E1**，但没给 `contrastMatrixRef`（**E3/E4/unstable 不要求矩阵**，t48） | 填矩阵引用（`matrix:<runId>` / `run:<runId>` / `case:<caseId>`） |
| `CONCLUSION_CONTRADICTS_RUN_OUTCOME` | finalize 阶段：运行 `passed` / `cancelled` 却申报失败类结论 | 换一次真实失败的运行，或改成 `unknown` |
| `EVIDENCE_MATRIX_REF_UNRESOLVED` | `contrastMatrixRef` 解析不到（写法非法 / 指向不存在或没产出过矩阵的运行） | 先 `POST /api/v1/runs/{runId}/probe`，再按真实 runId/caseId 写 ref |
| `EVIDENCE_MATRIX_INCOMPLETE` | 矩阵不完整：`cells` 为空 / 缺定位通道（role·dispatch·coord） / `repeat<3` / 每格不足 3 次（t54） | **另建一个 run** 再跑 probe（缺省四通道 + `repeat=3`），ref 写 `matrix:<新 runId>`：**同一 run 的 probe 是幂等回放**，原 runId 重试只拿回旧矩阵（`services/runs.ts:1275-1277`；请求体无替换入口）。请求阶段就 422 的情形（`cells: []` / 缺定位通道 / `repeat<3`）见 `templates/probe-matrix.md` §0 与 `services/evidence-gate.ts:302-327`。**不完整矩阵不能当 E1** |
| `EVIDENCE_MATRIX_HAS_PASSING_CHANNEL` | `productDefect` 却给了「存在可通过通道」的矩阵（方向反了） | 改报 `automationChannel`，或补一份真·全通道失败矩阵 |
| `EVIDENCE_MATRIX_NO_PASSING_CHANNEL` | `automationChannel` 却给了「全通道失败」的矩阵（方向反了） | 先修通道 / 换对照；产品缺陷才要全通道失败矩阵 |

## 6. 两个判定时机（同一个纯函数，context 不同）

| 时机 | 判什么 | 违规后果（`enforce`） | 违规后果（`warn`） |
|---|---|---|---|
| 建 run（`preflightGate` 之后） | 只看申报自身（结构规则） | `422 EVIDENCE_GATE_UNMET`，`details[].path` = 上述 rule | 放行；`run.diagnostics.warnings` 留一条中文提示 |
| run finalize | 再叠加「结论 vs 运行最终结果」 | 运行被置 `error`，`run.error.code = EVIDENCE_GATE_UNMET`，`run.error.detail.violations` 给出明细；**结论不成立** | 同上，只留痕 |

## 7. 回读（只读，不需要额外端点）

```bash
API=${PW_API_BASE:-http://127.0.0.1:8787}
curl -s "$API/api/v1/runs/$RUN_ID"     # → data.evidenceGate {conclusion,mode,verdict,violations[],evidence[],contrastMatrixRef?,stable?}
```

- `run.evidenceGate` 是**唯一呈现面**：落库在 `diagnostics` 里，读取时会被摘出来（响应里 `run.diagnostics` 不再重复出现同一事实）。
- 没有 `evidenceGate` 字段 = **本次没有申报结论**，不等于「证据充分」。
- 当前**没有** `GET /api/v1/runs/{runId}/evidence-gate` 端点（方案 §6.5 属 P1，未实施）。

## 8. 提交前自查（逐条打勾）

- [ ] 结论是 6 类之一，且我真的要下这个结论（不是「看起来像」）。
- [ ] 匹配表要求的证据类**一类不缺**；每条 `refs` 都能点开（不是「我知道」）。
- [ ] 每条证据 `reproducibleRuns ≥ 3`。
- [ ] 用了 **E1** → `contrastMatrixRef` 已填，矩阵本身可复核（见 `templates/probe-matrix.md`）；**E3/E4/unstable 不需要矩阵**。
- [ ] 矩阵**方向与结论一致**：`productDefect` → 全通道失败；`automationChannel` → 存在可通过通道。
- [ ] 矩阵**完整**：覆盖 role/dispatch/coord、`repeat≥3` 且每格 ≥3 次；否则会先撞 `EVIDENCE_MATRIX_INCOMPLETE`。**修法＝另建一个 run 重跑 probe**（同一 run 幂等回放，不会覆盖旧矩阵）。
- [ ] `stable:false` 时没有申报 `productDefect`。
- [ ] 运行状态与结论不矛盾（`passed` 的运行不能申报失败类结论）。

## 9. 不许说的话

- 「人工确认过是产品 bug」——人工对照不是证据类，进不到 `EVIDENCE_KINDS`。
- 「覆盖率 / 证据充分」——没有 `run.evidenceGate` 就别说证据齐。
- 「`warn` 档过了 = 证据通过」——`warn` 只是不拦，`verdict` 仍是 `fail`，违规明细照样落库。
