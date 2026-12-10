# 通道矩阵模板（probe matrix）

> 用途：同一控件在**不同通道 × 不同输入方式 × 重复次数**下的对照实验结果表，用来回答「到底是自动化通道的问题，还是产品的问题」。
> 契约侧形状：`options.probe`（`packages/contracts/src/run.ts`）；判定侧规则：`apps/api/src/diagnosis.ts`（归因）与证据门 E1。
> 本文件是**操作模板**（不是官方 `--prompts` 产物）。

## 0. 现状（t36 起：框架真的会跑矩阵）

| 事实 | 状态 |
|---|---|
| `POST /api/v1/runs/{runId}/probe` | **已实施**：body `{ repeat?: 1..5（缺省 3）, cells?: [{channel,input}] }`（`.strict()`）。**t58 起请求本身不完整直接 422 `VALIDATION_FAILED`**（`details[].path='probe'`，逐条说明）：`cells: []` / 显式 `cells` 缺定位通道（role·dispatch·coord）/ `repeat<3`；不传 `cells` = 跑缺省四通道（合法）。**非法请求不落库**（不写 matrix、不写 control_profile）。核查：`apps/api/src/services/evidence-gate.ts:302-327`（判据复用 `MATRIX_REQUIRED_CHANNELS`/`MATRIX_MIN_ATTEMPTS`）、`apps/api/src/services/runs.ts:1264-1274`（抛 422，`details[].path='probe'`）、`packages/contracts/src/common.ts:113`（`VALIDATION_FAILED: 422`）、测试 `apps/api/src/__tests__/contrast-matrix.test.ts:132/156/175` |
| `GET /api/v1/runs/{runId}/contrast-matrix` | **已实施**：有矩阵返回矩阵；没有则 `available=false` + 原因 |
| 矩阵字段 | `runId / caseId / generatedAt / repeat / cells[{channel,input,pass,fail,netRequests,notes?}] / verdict / reasons[] / tags?` |
| `verdict` | `channel`（存在可通过通道）/ `unstable`（同格结果不一致）/ `noContrast`（全通道一致失败或不可比） |
| 常驻 | **幂等回放**：已有矩阵不重跑、不覆盖；`tags` 带 probe 的矩阵不被保留策略清理 |
| 不可用 | `PW_CONTRAST_PROBE=off` / 浏览器起不来 → **501**，且**不落半成品矩阵**（绝不把浏览器挂掉伪装成「全通道失败」） |

**结论**：矩阵由框架真跑（四通道 role / dispatch / coord / networkWait 真实驱动浏览器），你只需要**触发 → 读 → 引用**：
`POST /probe` 触发 → `GET /contrast-matrix` 读 → 证据门的 `contrastMatrixRef` 写 **`matrix:<runId>`**（或 `run:<runId>` / `case:<caseId>`；裸 id 先按 runId 再按 caseId）、矩阵本体放 `refs`。
手工表只在离线复盘时用，且必须标清楚「手工材料」。

## 1. 三个维度

- **通道**（4 档，与升级阶梯一致）：`role`（语义定位）→ `dispatch`（合成事件）→ `coord`（坐标点击）→ `networkWait`（先等业务请求再交互）。两处口径不同，别混：`options.probe.channels` 只列前 3 档（契约 `PROBE_CHANNELS`），而**探针缺省集合含第 4 档**（`POST /probe` 缺省四通道）；只要子集就显式传 `cells`。
- **输入方式**：`inputs`（自由字符串，如 `fill` / `pressSequentially`（逐字））。
- **重复次数**：`repeat`（1..10，契约缺省 1）。**判定要 3 次**：3 次一致才算事实（方案原则 P3）。
- **完整性（t54 / 证据门强制）**：矩阵要当 E1 用，必须 ① `cells` 非空；② **覆盖定位通道** role / dispatch / coord（与归因的 `ATTRIBUTION_MATRIX_CHANNELS` 同源；`networkWait` 只负责等待就绪，不算定位对照）；③ `matrix.repeat ≥ 3` 且每格实测 `pass+fail ≥ 3`。缺一条 → `EVIDENCE_MATRIX_INCOMPLETE`，方向判定直接跳过；单通道矩阵（或只跑 networkWait）只能说「这条通道不行」，说不了「全通道都失败」。

## 2. 矩阵表（照这个填）

| 目标 | 通道 | 输入 | 次数 | 通过 | 失败 | 检索/相关请求数 | 单格结论 |
|---|---|---|---|---|---|---|---|
| 客户名称 | role | fill | 3 | 0 | 3 | 0 | 输入没产生副作用 |
| 客户名称 | dispatch | fill | 3 | 1 | 2 | 3 | 命中不稳定 |
| 客户名称 | coord | 逐字 | 3 | 3 | 0 | 3 | 通道可解 |

机器记录（下面是人读的矩阵样例；**`contrastMatrixRef` 不能填这种中文标签** —— 门禁按 ref 精确解析，必须是 `matrix:<真实 runId>` 或 `run:<runId>` / `case:<caseId>`，否则 `EVIDENCE_MATRIX_REF_UNRESOLVED`，见 `apps/api/src/services/evidence-gate.ts:188-208`）：

```jsonc
{
  "runId": "run_20261209_ab12",          // ← contrastMatrixRef 就写 matrix:run_20261209_ab12
  "caseId": "case_x",
  "generatedAt": "2026-12-09T10:00:00.000Z",
  "repeat": 3,                            // 矩阵级：每格重复次数（证据门要求 ≥3）
  "cells": [
    { "channel": "role",     "input": "fill", "pass": 0, "fail": 3, "netRequests": 0 },
    { "channel": "dispatch", "input": "fill", "pass": 1, "fail": 2, "netRequests": 3 },
    { "channel": "coord",    "input": "逐字", "pass": 3, "fail": 0, "netRequests": 3 }
  ],
  "verdict": "channel",                   // 存在可通过通道 → 这份矩阵只能当 automationChannel 的 E1
  "reasons": ["coord 3/3 通过、role 0/3 全败：定位通道可解"]
}
```

> 形状以 `contrastMatrixSchema` 为准（`packages/contracts/src/run.ts:580-597`；**`repeat` 在矩阵级，不在每格**）。
> 反例（`productDefect` 要的 E1）：同形状但**三格 `pass` 全为 0**、`verdict: "noContrast"`。全通道失败矩阵**不能**报 `automationChannel`（撞 `EVIDENCE_MATRIX_NO_PASSING_CHANNEL`）；反过来，上面这种「有通道能过」的矩阵报 `productDefect` 会撞 `EVIDENCE_MATRIX_HAS_PASSING_CHANNEL`。

## 3. 判读规则（与归因 / 证据门同源，别自己发明）

| 矩阵形态 | 归因信号 | 可用结论 | 还缺什么 |
|---|---|---|---|
| `role` 全挂（pass=0）且 `coord` 全过 | `LOCATOR_CHANNEL_MISMATCH` | `automationChannel` | 只需 E1（矩阵本身） |
| 同一格 3 次里 1~2 次通过 | `TIMING_NOT_READY` | `unstable` | E3 或显式 `stable:false` |
| 全通道全挂，且**有**产品侧异常产物 | — | `productDefect` | 必须再补 E2（矩阵只是 E1） |
| 全通道全挂，**没有**产品侧产物 | — | `unknown` / `environment` | 补 E2 或 E4；**不许**直接定产品缺陷 |
| 有通道能过，但只是偶发 | `TIMING_NOT_READY` | `unstable` | 3 次一致才升级为事实 |
| 矩阵不完整（空 / 单通道 / 只跑 networkWait / repeat<3） | —（不进方向判定） | **任何结论都不行** | **另建一个 run** 再跑 probe：覆盖 role+dispatch+coord 且 `repeat=3`（同一 run 的 probe 是幂等回放，不会覆盖旧矩阵）；否则 `EVIDENCE_MATRIX_INCOMPLETE` |

## 4. 与升级门禁的配合

- 同一断言在同一通道连续失败 2 次后，**第 3 次必须换通道**：`POST /api/v1/runs/{runId}/escalations` 会返回 `409 HEAL_ESCALATION_REQUIRED`（`details` 给 `nextChannel`）。
- 阶梯（`ESCALATION_CHANNELS`）：`role` → `dispatch` → `coord` → `networkWait`；到末端仍连续失败 → `409 CHANNEL_EXHAUSTED`（预算冻结 + 通道诊断报告）。
- 矩阵是「换通道」这条路线的**证据**：换之前先确认目标通道真的值得换。

## 5. 纪律（踩过的坑）

1. **不接受「点了没报错」当通过**：坐标通道必须配状态断言（编码/行选中态），否则是假通过。
2. **矩阵不能替代 E2**：`productDefect` 需要 E1 **和** E2，矩阵只证明 E1。
3. **不要拿单条「MCP role 点击无效」下结论**：那只是一格，不是矩阵。
4. **`contrastMatrixRef` 写「矩阵存在哪个 run 上」**：`matrix:<runId>`（或 `run:<runId>` / `case:<caseId>`），**不是**日期/目标标签（中文标签过不了 ref 解析 → `EVIDENCE_MATRIX_REF_UNRESOLVED`；解析口径见 `apps/api/src/services/evidence-gate.ts:188-208`）。没有 ref 的 **E1** 会被 `CONTRAST_MATRIX_REF_REQUIRED` 拦下（E3/E4/不稳定不要求矩阵）；日期与目标写在 `reasons` 或运行说明里即可。
5. 矩阵结论**只在当次环境有效**：换浏览器通道/代理/版本后要重做，不要复用旧矩阵下新结论。
6. **不要拿不完整矩阵下结论**：`POST /probe` 的请求若 `cells: []`、缺定位通道（role·dispatch·coord）或 `repeat<3`，会**当场 422 `VALIDATION_FAILED`**（`details[].path='probe'`，且不落库 —— `services/evidence-gate.ts:302-327`、`services/runs.ts:1264-1274`）；已经跑出来的不完整矩阵会被证据门判 `EVIDENCE_MATRIX_INCOMPLETE` —— 那都是「没取证」，不是「全通道失败」。
7. **修不完整矩阵 = 另建 run**：`POST /probe` 对**同一个 run** 是**幂等回放**（已有矩阵直接返回，不重跑不覆盖），所以在原 runId 上重试永远拿回旧矩阵；补救只能**新建一个 run** 再跑 probe，然后用 `matrix:<新 runId>` 作为 `contrastMatrixRef`。**没有显式替换入口**：`POST /probe` 请求体 `.strict()` 只有 `repeat` / `cells`（`packages/contracts/src/run.ts:600-610`），幂等返回见 `services/runs.ts:1275-1277`，证据门文案同口径见 `services/evidence-gate.ts:285`。
   > **建档前先看升级门禁**：若该用例在同一通道已连续失败 2 次，直接新建 run 会被 `409 HEAL_ESCALATION_REQUIRED` 拦下（见 §4）。顺序应是「先按 `details.nextChannel` 升通道（`POST /runs/{runId}/escalations`）→ 再新建 run 跑 probe」，否则补救动作本身会被门禁拒绝。
