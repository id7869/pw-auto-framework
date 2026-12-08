# 全量验证报告（t17 · verification-round-2 · 最终版）

> 验证者：verifier（独立验证身份，非实现者）
> 时间：2026-12-04 13:12–13:24（Asia/Shanghai）
> 基线：HEAD `e5c6ffc` + 工作区（`git status --porcelain` 199 项，指纹 `sha256:4313ef56daba08d75fecb36f575475b225fbc5304c0b377daedff9d66968c70b`）
> 工具链：Node v24.22.1 / pnpm 11.22.0 / @playwright/test 1.65.0
> **结论：PASS** — 三门禁（typecheck / 单测 / e2e）+ 两道生成物门禁全部通过；parity 覆盖率 100.00%。

---

## 0. 版本演进（本报告的由来）

| 轮次 | 状态 | 结论 |
|---|---|---|
| t8（第一轮，12:22–12:52） | 未通过 | F1 typecheck TS2741、F2/F3 硬编码 72、F4 attach 安全口径漂移、F5 config-print；报告曾记录 3 道门禁全红 |
| t16（repair-round-2） | 修复 | F1 elementScreenshot 入 ACTION_EMITTERS；F2 计数派生自 `STEP_ACTIONS.length`/`TARGET_OPS.length`；F3 e2e 改为与 `discoverCliCommands()` 动态比较；F4 attach/detach → needsConfirm + exec 取更严者；F5 config-print 恒 deny |
| **t17（本轮，最终）** | **通过** | 三门禁 + 两道生成物 + 全部核对项 PASS（详见下） |

t14（契约补齐 elementScreenshot）与 t16（修复）均已 completed；本轮结果代表最终工作区状态。

---

## 1. 门禁总表（全部 PASS）

| # | 门禁 | 命令 | 结果 | 退出码 | 规模/用时 |
|---|---|---|---|---|---|
| G1 | 类型检查 | `pnpm -C pw-auto-framework -r typecheck` | **PASS** | 0 | 5 个 workspace 包全部 Done |
| G2 | 全部单测 | `pnpm -C pw-auto-framework -r test:unit` | **PASS** | 0 | 97 文件 / 915 用例全过 |
| G3 | 端到端验收 | `pnpm -C pw-auto-framework test:e2e` | **PASS** | 0 | 68 用例全过（4.7m） |
| G4 | 官方清单生成物 | `node pw-auto-framework/scripts/gen-official-surface.mjs --check` | **PASS** | 0 | 16 类 / 436 成员 / 39 配置键 |
| G5 | 对齐报表生成物 | `node pw-auto-framework/scripts/gen-parity-report.mjs --check` | **PASS** | 0 | 475 条 / 覆盖率 100.00% / 动作 73 |

分包含计（G2）：contracts 13 文件 / 158 用例；automation 19 文件 / 237 用例；apps/api 28 文件 / 223 用例；apps/web 37 文件 / 297 用例。

包级复核（t17 合同指定命令）：
```
pnpm -C pw-auto-framework/packages/automation run typecheck  → EXIT=0
pnpm -C pw-auto-framework/packages/automation run test:unit  → 19 files / 237 tests 全过，EXIT=0
```

---

## 2. t14 专项断言（elementScreenshot 契约）

| 断言 | 结果 | 证据 |
|---|---|---|
| `stepSchema` 接受 `elementScreenshot`（带 target） | PASS | `step.test.ts:230` `safeParse({ action:'elementScreenshot', target:{by:'role',role:'img'} }).success === true` |
| `stepSchema` 拒绝缺 target | PASS | `step.test.ts:218` `validateSteps` 报 `INVALID_STEP`（"缺少 target（目标定位器）"） |
| 非法字段被拒 | PASS | `step.test.ts:231` 带 `unknownField` → `safeParse.success === false` |
| `STEP_ACTIONS_V1` 仍 18 项且顺序不变 | PASS | `actions.test.ts:50` 前缀逐项相等；`:56` 末位为 `elementScreenshot` |
| `ACTION_META.elementScreenshot` 元数据 | PASS | `actions.test.ts:59-60`：group=`取证`、target=`required`、targetKind=`locator`、official=`locator.screenshot(options?)` |
| `Locator.screenshot` 承载为 `step('elementScreenshot')` | PASS | `parity.ts:454`（LOCATOR_PARITY 段 388–473）；`Page.screenshot` 仍 `step('screenshot')`（`parity.ts:613`，PAGE_PARITY 段 518–648） |
| `ACTION_EMITTERS` 收录该动作（类型闭合） | PASS | `actionEmitters.ts:692` `elementScreenshot: elementScreenshotEmitter`；`Record<StepAction, Emitter>` 不再缺键 |
| apps/web step-meta 一致性测试 | PASS | `apps/web/src/api/step-meta.generated.test.ts` 6 例通过（含 `gen-web-step-meta.mjs --check` 门禁 2 例） |

---

## 3. 验收核对（逐条）

| 验收点 | 结果 | 证据 |
|---|---|---|
| 未归类官方成员 = 0 | PASS | 独立 `computeParity()`：475 行（436 成员 + 39 配置键），`unclassified=0`、`staleEntries=0`、`coverage=100` |
| policy-excluded 均有 reason | PASS | **6 条**（`Page.pause`、`TestType.only`、`PlaywrightTestConfig.{globalSetup,globalTeardown,projects,webServer}`），reason 全为中文且非空。**计数修正（t11, 2026-12-07）**：本报告 t17 时点为 7 条（含 `PlaywrightTestConfig.updateSnapshots`）；v3 P0 起 `updateSnapshots` 升级为受控 runOption（confirm + 审计 + 台账），故排除项降为 6、runOption 由 45 升为 46。当前口径以 `docs/CAPABILITY_PARITY.md` 与 `gen-parity-report.mjs --check` 为准。 |
| v1 golden 9 条逐字节一致 | PASS | 用 `e5c6ffc`（改动前实现）在临时 worktree 重放当前 9 条语料：`allIdentical=true`（01-base…09-screenshot-target 逐条 specFileName/specSource/itemKeys/rows/steps/warnings 全等）；09 条 `warnings=[]`、仅 `page.screenshot`、无 `locator.screenshot` |
| conformance 覆盖方案能力点 | PASS | `conformance.test.ts` 13 例真实 headless chromium（rightclick / setInputFiles / dragTo / route+unroute / dialogHandle / newPage+switchPage+closePage / waitForDownload / storageSave-cookiesClear-storageLoad / iframe pipeline / filter+role 状态 / soft 断言 / apiRequest+expectResponse / ariaSnapshot+attach+pdf+emulateMedia+expectCSS） |
| MCP 工具数 = 官方 tools/list | PASS | `MCP_CATALOGUE_TOOL_NAMES.length=72`；`mcp.integration.test.ts` 9 例（含与实测 tools/list 逐项相同）与 `mcp-tool-access.test.ts` 5 例全过 |
| CLI source=discovered / 动态目录同源 | PASS | `cli-catalogue-live.test.ts` 2 例通过；e2e a8/a17 改为与 `discoverCliCommands()` 逐项比较并通过（attach/detach ∈ needsConfirm、config-print ∈ deny） |
| 安全口径（F4/F5 回归） | PASS | `packages/contracts/src/cli.ts` 的 `CLI_NEEDS_CONFIRM_COMMANDS` 含 attach/detach、`CLI_DENY_COMMANDS` 含 config-print；`automation/src/cli/whitelist.ts` 同步；e2e a8 断言 `needsConfirm` 含 attach/detach、`deny` 含 config-print 并通过 |

---

## 4. 已知限制（显式登记）

**L1 · projects 矩阵下的 itemKey 去重**
- 同一 `{caseId}#row:{n}` 重复出现时追加 `#idx:{k}`：`buildItemKey()`（`packages/contracts/src/run.ts:317-323`），运行时按官方顺序累计：`packages/automation/src/runner/jsonReport.ts:432-435`。
- 项目名不进入 itemKey，单独记录在 `run_items.project_name`（`apps/api/src/db/migrations.ts:108`、`apps/api/src/repositories/runs.ts:392-400`、`apps/api/src/services/runs.ts:1251`）。
- 后果：**跨运行稳定性依赖项目声明顺序**（`k` 按出现次序分配，不是按项目名稳定哈希）；调整 projects 顺序会使同一逻辑项 itemKey 变化，回归对比需按 `project_name` 归并。

**L2 · changedPaths 门禁（环境事实）**
- t1–t13 报告"任何路径都被判 undeclared"。t8 实测：`changedPaths=["pw-auto-framework/docs/verification/parity-verification.md"]`（任务 inScope 内）**被接受**；t17 同样接受。
- 结论修正：该门禁**并非恒判 undeclared**，实际口径是"路径必须落在任务声明的 inScope 内（归一化后）"；历史失败应与各任务 inScope 写法不一致有关。仍按验收要求登记该现象。

**L3 · e2e 会重写 tracked 产物**
- 每次 `test:e2e` 重写 `docs/verification/evidence/**`（tracked，属设计）；`tests/e2e/test-results/`、`*.log` 被 `.gitignore` 忽略且已清理。

---

## 5. 工作区清洁性

- 验证脚本与临时 worktree（`%TEMP%/t17-head`，基于 `e5c6ffc`）全部在系统临时目录，已删除；`.git/worktrees` 已 prune（`git worktree list` 仅剩主工作区）。
- 全仓扫描 `*.png / *.log / .tmp-* / *.bak / tmp-* / .DS_Store`：**无残留**；`tests/e2e/test-results/` 仅 `e2e-report.json`（gitignored）已清理。
- 本任务唯一改动：`docs/verification/parity-verification.md`（本报告，覆盖更新）。
- 说明：`scripts/probe-mcp-tools.mjs` 是批次内的正式工具（生成/校验 MCP 目录快照，带 `--check`），非临时探针残留。

---

## 6. 复现命令（最终 PASS 口径）

```bash
pnpm -C pw-auto-framework -r typecheck
pnpm -C pw-auto-framework -r test:unit
node pw-auto-framework/scripts/gen-official-surface.mjs --check
node pw-auto-framework/scripts/gen-parity-report.mjs --check
pnpm -C pw-auto-framework test:e2e
```

预期：G1 exit 0；G2 97 文件 / 915 用例全过；G4/G5 exit 0（475 条 / 100.00% / 73 动作）；G3 68 passed。

---

## 7. 最终结论

**PASS。** 整批改动在 t14/t16 之后的最终工作区上满足方案验收：三门禁全绿、两道生成物门禁一致、parity 覆盖率 100.00%（unclassified/staleEntries 均为 0，policy-excluded 6 条均带中文 reason；t17 时点为 7 条，v3 起 `updateSnapshots` 改 runOption，见 §3 计数修正）、v1 golden 9 条逐字节零回归、elementScreenshot 契约与编译侧行为一致（含安全口径回归）。已知限制 L1/L2/L3 已在 §4 登记，不影响本次验收结论。
