# 阶段一（P0）全量验证报告（t6）

> 验证者：qa-verify（独立验证身份，非实现者）
> 时间：2026-12-07 17:37–18:02（Asia/Shanghai）
> 基线：HEAD `dad5e68` + 工作区（`git status --porcelain` 67 项：apps/api 27、apps/web 14、packages/automation 13、packages/contracts 11、docs/CAPABILITY_PARITY.md 1、docs/OPTIMIZATION_PLAN.md 1）
> 工具链：Node v24.22.1 / pnpm 11.22.0 / @playwright/test 1.65.0（Chromium 158.0.8127.18）
> **结论（最终）：放行** —— 首轮曾红（e2e 2 例失败：A20-9 行号偏移、A5-1 零字节证据，见 §3），t17 修复后本轮复验 5 门禁全绿、**e2e 68/68 passed**（见 §10 附录 B）。
> **最终字节绑定（t26）**：HEAD `dad5e6864fdcaee858c8e189b66bf3d07aa5bd23` + `git diff` sha256 `b3a8e9b76839d39b8eaebaf01810ed925ed558bb54c8c442b1a1fca038eae493`（44 个改动文件 / 35 个新增文件，diff 183,078 字节）→ 复验结果与复现命令见 **§11 附录 C**。

---

## 0. 验证时点与范围

| 轮次 | 时点 | 覆盖范围 | 说明 |
|---|---|---|---|
| 首轮全量 | 17:37–17:47 | t2/t3/t4/t5/t12/t13/t14 | 首轮开始时 **t15 仍在进行、t16 未开始** → 首轮结果**未包含 t15/t16** |
| 附录 A（复跑） | 17:56–18:20 | 全部（t15+t16 已 completed） | t15/t16 落定后复跑 typecheck + unit + build + parity + e2e；**最终结论以附录 A 为准** |

约定：本报告只做验证与取证，**不改任何他人代码**；发现问题只记录并给出建议。

---

## 1. 门禁总表（最终态，附录 A）

| # | 门禁 | 命令 | 结果 | 退出码 | 规模 / 用时 |
|---|---|---|---|---|---|
| G1 | 类型检查 | `cd pw-auto-framework && pnpm -r run typecheck` | **PASS** | 0 | 5 个 workspace 包全部 Done |
| G2 | 全部单测 | `cd pw-auto-framework && pnpm -r run test:unit` | **PASS** | 0 | 111 文件 / 1044 通过 + 1 跳过（见 §5） |
| G3 | 端到端验收 | `cd pw-auto-framework && node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts` | **FAIL** | 1 | 66 passed / **2 failed**（4.6m） |
| G4 | 官方清单生成物 | `node scripts/gen-official-surface.mjs --check`（随 parity 链路） | PASS | 0 | 475 成员 / 100.00% / 73 动作 |
| G5 | 对齐报表生成物 | `node scripts/gen-parity-report.mjs --check` | **PASS** | 0 | 2 份生成物一致（475 成员 / 覆盖率 100.00% / 动作 73 个） |
| G6 | 构建 | `cd pw-auto-framework && pnpm -r run build` | **PASS** | 0 | contracts/automation/api tsc + web vite（716.72 kB，仅 chunk 提示） |

单测明细（最终态）：contracts 16 文件 / 199 用例；apps/web 40 / 322；packages/automation 22 / 267；apps/api 33 / 256 通过 + 1 跳过。
单测明细（首轮，未含 t15/t16）：contracts 15 / 191；web 39 / 319；automation 22 / 267；api 33 / 256 + 1 跳过 = 1033 通过。

---

## 2. 端到端核查（真实执行，非只看单测）

### 2.1 证据包 Evidence Bundle（acceptance 第 2 条，独立实测）

方法：在**仓库外**（系统临时目录）写一次性脚本，直接调用 `packages/automation` 的 `createEngine()` 跑**真实失败用例**（本地 http 页面 + 真实 Chromium），再独立解析产出的 ZIP；跑完清理脚本与临时目录。

| 项 | 失败用例 | 成功用例 |
|---|---|---|
| run.status | `failed` | `passed` |
| 附件（官方 attachments） | `evidence-aria` / `evidence-console` / `evidence-network` / `evidence-manifest` 四件齐全 | 无 |
| evidence-bundle 产物 | `evidence/case_1/evidence.zip`，926 字节 | **`evidence/` 目录不存在**，产物清单无 evidence-* |
| ZIP 条目（stored，method=0） | `aria.yml` 46B、`console.txt` 27B、`manifest.json` 288B、`network.json` 151B | — |
| 内容抽样 | aria.yml: `- heading "演示站" [level=1] - text: 你好`；console.txt: `log: evidence-console-line`；network.json: 真实 `GET http://127.0.0.1:<port>/` | — |
| 附带产物 | 另有 `aria-failure`（原始 aria.yml 进产物清单）、`error-context.md` | — |

结论：**失败用例确有 evidence.zip 且 aria/console/network/manifest 三项业务证据齐全；成功用例零证据产物**。PASS。

### 2.2 validate 定位预检（含真实浏览器）

命令：`cd apps/api && PW_RESOLVE_CHECK_REAL_BROWSER=1 npx vitest run src/__tests__/resolve-probe-default.test.ts src/__tests__/resolve-check.test.ts --reporter=verbose` → **exit 0，12/12 通过**。关键用例：

- `同一文案多命中 → AMBIGUOUS_TARGET（含候选与消歧建议），并阻断 run（422）` ✔
- `一个都没命中 → TARGET_NOT_FOUND；UNREACHED 不算失败不阻断` ✔
- `探针不可用：不产诊断、不阻断，只回 RESOLVE_CHECK_UNAVAILABLE 警告` ✔
- `诊断过期（步骤已改）不再阻断 run，只留 warning` ✔
- `真实 Chromium 探针（手动开关）> navigate + count 走真实 locator API` ✔（该用例默认跳过，本次显式开启后真跑）

### 2.3 serial 冲突 422 + 基线门禁 428

命令：`cd apps/api && npx vitest run src/__tests__/baseline-serial.test.ts --reporter=verbose` → **exit 0，6/6 通过**：

- `未 confirm（含 confirm=false）→ 428 CONFIRM_REQUIRED，且不建 run、不写审计、不落基线变更` ✔
- `带 confirm=true → 执行、写审计并落 baseline-change 记录（GET /baseline-changes 可读）` ✔
- `serial 用例 + 显式 retries>0 / workers>1 / repeatEach>1 → 422（三个冲突源全覆盖）` ✔
- `serial=true 固化进运行：retries/workers/repeatEach 被强制为 0/1/1` ✔
- `失败项带 diagnosis（类别来自契约词表）` ✔

### 2.4 迁移核对（v7）

- `apps/api/src/db/migrations.ts` 版本序列：1 init / 2 nl-first / 3 auth-systems / 4 semantics / 5 nl-target-kind / 6 case-config / **7 validate-baseline** → **1..7 连续无空洞**。
- v7 内容：`cases` 增 `validate_diagnostics_json` / `validate_steps_hash` / `validated_at`；`CREATE TABLE IF NOT EXISTS run_baseline_changes`（+ `idx_run_baseline_changes_run`）。整段单事务 + `schema_migrations` 记版本 → 可重入。
- 命令：`cd apps/api && npx vitest run src/db/migrations.test.ts --reporter=verbose` → **exit 0，5/5**；含 `空库：migrate() 版本 1..7 且可重复执行`（冷启动 + 幂等）与 `v3 种子库连续两次 migrate 不重复回填`。

### 2.5 集成测试（engine / json-report / compiler）

命令：`cd packages/automation && npx vitest run src/__tests__/engine.integration.test.ts src/__tests__/json-report.test.ts src/__tests__/compiler-golden.test.ts --reporter=verbose` → **exit 0，3 文件 / 31 用例**（71.4s，真实官方引擎 + 真实浏览器）：

- `v3 证据包：失败用例产出 aria/console/network 附件与 evidence.zip，成功用例零证据产物` ✔
- `断言失败 → failed，保留官方 error/errorHash 与 trace/截图产物` ✔
- `数据驱动 2 行 → 逐行 itemKey/title/outcome 与产物齐全` ✔
- `flaky / 取消 / run 级超时 / 用例级超时 / NOT_IMPLEMENTED 不伪造结果` ✔
- compiler golden：`01..09 spec 文本与改动前逐字节一致` 全部 ✔（v1 语料零回归）

### 2.6 黄金快照变更核对（任务重点项）

`git status --porcelain` 中与 golden/snapshot/fixture 相关的仅：`M apps/api/src/snapshot.ts`（实现文件）、`?? packages/automation/src/compiler/evidenceFixture.ts`（新增实现）。**没有任何 golden 语料/期望文件被改动**，`compiler-golden.test.ts` 本身也未改，其「逐字节一致」断言全部通过 → **不存在「为变绿改断言」的情况**。

---

## 3. 失败项清单（阻塞）

### F1（blocker）A20-9 失败：证据 fixture 前置行导致运行期 spec 行号整体 +71

- 用例：`tests/e2e/specs/a20-semantics.spec.ts:749` → `A20 业务语义…A20-9 语义内部断言失败…error.location 由外层 test.step 行补位`
- 现象：`Expected: 13, Received: 84`（`attempt.error.location.line` 与 preview 行号不等）
- 根因取证（独立复现，非推测）：
  - 用 `compileCaseSnapshot(snapshot, { evidence: false })` 编译：**22 行**，首个业务步骤在第 **14** 行；
  - 用 `{ evidence: true }` 编译：**93 行**，同一业务步骤在第 **85** 行；
  - 证据包 fixture 以 `const PW_AUTO_EVIDENCE = …` + `pwAutoBaseTest.extend({…})` 内联在**规格文件顶部**（产物第 2 行即 `pwAutoBaseTest`），preamble 固定 **71 行** → 行号整体 +71；A20-9 的 `13 + 71 = 84` 与实测完全吻合。
  - A20-9 的期望值取自 `GET /cases/{id}/spec?preview=1`（按设计 preview 不注入 fixture），而 `error.location.line` 取自**真正执行的 spec**（runner 默认注入 fixture）→ 两套行号体系不一致。
- 影响：所有依赖「生成 spec 行号」的归因/定位能力（error.location、步骤定位）在**运行期**与**预览期**错位 71 行，用户看到的定位行号对不上预览代码。属功能正确性问题，不只是测试问题。
- 建议修法（供实现方选择，验证方不代改）：在 runner 把官方报告 line 回填为 `location` 时减去注入 preamble 的行数（编译期把 preamble 行数/映射一并返回，或由 fixture 常量导出行数），使 `location.line` 与 preview 对齐；**不建议**把 A20-9 的期望改成 +71 了事。

### F2（blocker）A5-1 失败：空证据文件被登记为 0 字节产物

- 用例：`tests/e2e/specs/a5-history-artifacts.spec.ts:33` → `A5-1 失败运行产出 trace/截图等官方产物…`，断言 `expect(artifact.sizeBytes).toBeGreaterThan(0)` 失败（Received: 0）
- 根因取证（独立复现）：失败用例页面**没有 console 输出**时，证据 fixture 仍写出 `console.txt`（空文件）并 attach `evidence-console-*.txt`（空文件）；产物索引把它们以 `sizeBytes: 0`（sha256 = `e3b0c442…`，即空内容）登记。实测该 run 的 19 个产物中有 **2 个 0 字节**：`test-results/…/attachments/evidence-console-*.txt` 与 `test-results/…/evidence/console.txt`。
- 为什么 e2e 一定会撞上：`tests/e2e/fixtures/server.mjs` 的页面本身不产生 console 输出（文件里只有服务器启动/关闭的 stdout 日志），故 A5-1 的失败用例 console.txt 必为空。
- 影响：产物面出现 0 字节条目（历史行为是所有产物 sizeBytes>0），证据包里也会带一个 0 字节 console.txt；前端「采集到 X / 3 块证据」与下载体验劣化。
- 建议修法：证据落盘时对空内容写占位行（如 `// no console messages`），或产物索引跳过 0 字节的证据文件（`evidence-console-*` / `evidence/console.txt`），并补单测锁死；**不建议**放宽 A5-1 的 `sizeBytes > 0` 断言。

---

## 4. 明确「不跑」的项（避免污染工作树，非跳过即通过）

| 项 | 为什么没真跑 | 替代覆盖 |
|---|---|---|
| 真实仓库内 `updateSnapshots=all` 的运行 | 会在仓库生成真实基线文件、污染工作树（任务明确禁止） | `baseline-serial.test.ts`（fake engine 断言 428/confirm/台账）+ t14 `engine-passthrough.test.ts`（引擎收到的 options 含 updateSnapshots / expect / snapshotPathTemplate，且 `GET /runs/{id}/baseline-changes` 非空、mode='all'） |
| 真实分片（shard）下的 merged-html-report 产物 | 需多分片真实执行，成本高且易污染 | `evidence.test.ts` 中 mergedReportDir 识别单测 + artifacts 归类单测 |
| 跨平台（macOS/Linux） | 本机 Windows-only 环境 | 未覆盖，已在 §6 显式列出 |

---

## 5. 「跳过」项逐条说明（不存在跳过即通过）

最终态单测共 **1 个 skipped**：`apps/api/src/__tests__/resolve-probe-default.test.ts` 的 `describe.skipIf(!REAL_BROWSER)`（真实 Chromium 探针，需 `PW_RESOLVE_CHECK_REAL_BROWSER=1`）。

处置：本轮**显式开启该开关真跑**，`navigate + count 走真实 locator API` 通过（见 §2.2，12/12）。故不存在「跳过即通过」的项。

---

## 6. 未覆盖项（显式列出）

1. 真实仓库内 `updateSnapshots=all` 的真实引擎行为（见 §4 的替代覆盖，仍属未实测项）。
2. 真实 shard 分片合并出的 merged-html-report 端到端产物（仅单测级）。
3. 跨平台验证（macOS / Linux 未覆盖）。
4. 定位预检的复杂页面场景：iframe、shadow DOM、多页跳转下的 count 求值未覆盖。
5. e2e 中 A7（官方 MCP）/ A8（官方 CLI）依赖外部进程的用例只按整套结果记录，未逐条复核其外部依赖状态。
6. 前端 UI 的目视验收（截图/像素）未做，仅以 e2e A1/A20 等自动化用例覆盖。

---

## 7. 运行纪律与清理记录

- e2e **一律使用干净 DATA_DIR**：未设置 `PW_E2E_KEEP_DATA=1`（该变量会复用数据导致 `SYSTEM_AMBIGUOUS` 类假失败，t1 基线阶段已踩过）。
- e2e 会重写 `docs/verification/evidence/**` 下 89 个受跟踪文件；两轮 e2e 后均已 `git restore -- docs/verification/evidence` 复原，**当前该目录 0 改动**（已核对）。
- 验证期临时脚本与临时工作目录全部位于系统临时目录，已删除（`/tmp` 下 `p0-*` 计数为 0）。
- 本报告是本次验证**唯一新增文件**；未修改任何实现代码或他人测试代码。

---

## 8. 附录 A：t15/t16 落定后的复跑结果

背景：captain 说明 t15（contracts 上游化 RunBaselineChange）+ t16（web 改用 contracts 类型）会与本轮并行。首轮全量时 t15 `in_progress`、t16 `pending`，故首轮结果**未包含**二者。

t15、t16 均 `completed` 后复跑（17:56–18:20）：

| 命令 | 退出码 | 结果 |
|---|---|---|
| `pnpm -r run typecheck` | 0 | 5 包全 Done |
| `pnpm -r run test:unit` | 0 | 111 文件 / 1044 通过 + 1 跳过（contracts 16/199、web 40/322、automation 22/267、api 33/256+1skip） |
| `pnpm -r run build` | 0 | tsc×3 + vite 通过 |
| `node scripts/gen-parity-report.mjs --check` | 0 | 475 / 100.00% / 73 |
| e2e 全量 | **1** | 66 passed / **2 failed**（同 F1 A20-9、F2 A5-1；4.6m） |

与首轮对比：单测规模 1033 → 1044（+11，来自 t15/t16 新增用例），五道静态门禁仍全绿；**e2e 的 2 例失败在 t15/t16 前后完全一致**，说明与 t15/t16 无关，是 P0 实现自身的确定性回归。

---

## 9. 结论与放行判断

- **静态门禁（G1/G2/G4/G5/G6）全绿**：typecheck、111 文件 1044 单测、build、parity 100%。
- **功能面端到端核查通过**：证据包（失败有 zip / 成功零产物）、validate 预检（含真实浏览器多命中阻断 422）、serial 冲突 422、基线门禁 428 + 台账、迁移 v7 连续可重入、集成测试 31 例。
- **端到端门禁 G3 红**：2 个 blocker（F1 行号偏移、F2 空证据 0 字节产物），且均为 P0 新引入的确定性回归（基线 t1 时为 68/68 全绿）。
- **放行判断：不放行**。建议先修 F1/F2（不改断言、不放宽不变量），修完只需复跑 `e2e 全量`（其余门禁可只跑受影响包：automation + api），再由评审/集成收尾。

---

## 10. 附录 B：t17 修复后的复验（verification-round-2，**最终判定：放行**）

> 时点：2026-12-07 18:22–18:32（Asia/Shanghai）
> 修复来源：t17（repair-round-2，仅动 `packages/automation/src` 9 个文件）
> 基线：HEAD `dad5e68` + 工作区 68 项（66 项实现 + `docs/OPTIMIZATION_PLAN.md` + 本报告）

### B.1 门禁总表（本轮全部真跑）

| # | 门禁 | 命令 | 退出码 | 关键数字 |
|---|---|---|---|---|
| G1 | 类型检查 | `cd pw-auto-framework && pnpm -r run typecheck` | **0** | 5 个包全部 Done |
| G2 | 全部单测 | `cd pw-auto-framework && pnpm -r run test:unit` | **0** | 111 文件 / **1051 通过 + 1 跳过**（contracts 16/199、web 40/322、automation 22/**274**、api 33/256+1skip） |
| G3 | 构建 | `cd pw-auto-framework && pnpm -r run build` | **0** | tsc×3 + vite 通过（仅 chunk>500kB 提示） |
| G4 | 对齐报表生成物 | `cd pw-auto-framework && node scripts/gen-parity-report.mjs --check` | **0** | 475 成员 / 100.00% / 73 动作 |
| G5 | 端到端验收 | `cd pw-auto-framework && node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`（干净 DATA_DIR） | **0** | **68 passed（4.5m）** |

单测规模变化：1044（t6 附录 A）→ 1051（+7：t17 新增 compiler-v3 4 例 + evidence 2 例 + engine.integration 1 例）。
e2e 与基线 t1 一致：68 passed（t1 为 6.3m，本轮 4.5m）。

### B.2 A20-9（F1）修补前后对比

| 项 | 修补前（t6 首轮 + 附录 A） | 修补后（本轮） |
|---|---|---|
| e2e 结果 | FAIL：`Expected: 13, Received: 84` | **PASS**（整套 68/68） |
| preamble 行数 | fixture 前置实测 **71 行**，无处可查 | 由模板推导：`EVIDENCE_FIXTURE_PREAMBLE_LINES = 块 70 + import 2 + 空行 1 = 73` |
| 预览 spec 坐标 | 22 行，首个业务步骤第 14 行 | 不变（preview 仍不注入 fixture） |
| 运行 spec 坐标 | 93 行，同一行第 85 行（+71） | +73（`specLineOffset` 由 `CompileResult` 返回，不靠猜） |
| error.location.line | 84（运行期坐标，与预览错位） | **= 预览行号**（runner `alignSpecLocations` 减 `specLineOffset`；官方缺 location 时用外层 `test.step` 行补位，坐标同为 preview 坐标） |
| 断言是否被改 | — | **未改**：`tests/e2e` 目录 0 改动（见 B.5） |

锁定证据：`engine.integration.test.ts` 断言 `location.line === previewLine` 且 `executedLine - previewLine === EVIDENCE_FIXTURE_PREAMBLE_LINES`（第 320、325 行）；`compiler-v3.test.ts` 新增 4 例锁死 `specLineOffset`（注入=preamble、缺省=0、code/setup=0、编译失败=0；且实测行差与偏移完全一致）。

### B.3 A5-1（F2）修补前后对比

| 项 | 修补前 | 修补后 |
|---|---|---|
| e2e 结果 | FAIL：`artifact.sizeBytes` 期望 >0 实得 0 | **PASS**（整套 68/68） |
| 空 console | `console.txt` / `evidence-console-*.txt` 均 **0 字节**（sha256 `e3b0c442…`） | 写占位 **`(no console output)`（19 字节）** |
| 空 aria | 可能 0 字节 | 写占位 `# (empty aria snapshot)` |
| 产物索引 | 0 字节证据照常登记 | `isEvidenceArtifact()` + **0 字节证据一律拒登记**并留 warning（含 0 字节 evidence.zip）；非证据空文件行为不变 |
| 该 run 0 字节产物 | 19 个产物中 **2 个** | **0 个**（见 B.4 独立抽查） |
| 断言是否被放宽 | — | **未放宽**：A5-1 的 `sizeBytes > 0` 原样保留（`tests/e2e` 0 改动） |

锁定证据：`evidence.test.ts` 新增「三种证据都有非空兜底」「索引跳过 0 字节证据文件（不误伤 stdout.log 等非证据空文件）」2 例。

### B.4 证据包独立抽查（仓库外脚本 + 真实浏览器，最坏场景：页面无 console 输出）

| 项 | 失败 run | 成功 run |
|---|---|---|
| run.status | `failed` | `passed` |
| evidence.zip | **存在，907 字节** | `evidence/` 目录**不存在** |
| ZIP 四条目 | `aria.yml` 46B（`- heading "演示站" [level=1] - text: 你好`）、`console.txt` **19B**（`(no console output)`）、`manifest.json` 276B、`network.json` 152B（真实 GET） | — |
| 官方附件 | evidence-aria / evidence-console / evidence-network / evidence-manifest + error-context | 无 |
| 0 字节产物 | **0 个**（共 17 个产物） | 无证据类产物（0 个） |

### B.5 清理、纪律与红线

- e2e 全程**干净 DATA_DIR**（未设 `PW_E2E_KEEP_DATA=1`）。
- e2e 后已 `git restore -- docs/verification/evidence` → **该目录 0 改动**；工作树 68 项 = 66 项 P0 实现 + `docs/OPTIMIZATION_PLAN.md` + 本报告。
- 临时脚本与临时工作目录已删净（`/tmp` 下 `p0*` 计数 0），仓库内无残留。
- 红线复核（防「为变绿改断言」）：`git status` 中 **`tests/e2e` 0 改动、`tests/e2e/specs` 0 改动、golden/__snapshots__/fixtures 相关 0 改动**。

### B.6 复验结论

- **5 道门禁全绿**（typecheck / unit 1051 通过 / build / parity 100% / **e2e 68 passed**），且 e2e 与基线 t1 的 68/68 一致。
- F1、F2 两个 blocker 均已由修复转绿，且**通过加断言/加兜底的方式修，不是放宽断言**（`tests/e2e` 与 golden 语料零改动）。
- 证据包不变量保持：**失败 run 有 evidence.zip 四条目、成功 run 零 evidence 产物、无 0 字节产物**。
- 未覆盖项与 §6 相同（本轮无新增覆盖缺口）：真实 `updateSnapshots=all` 的真引擎行为、真实 shard 合并产物、跨平台、iframe/shadow DOM 预检、A7/A8 外部进程依赖、前端目视。
- **最终判定：放行（PASS）**。

---

## 11. 附录 C：最终字节复验（t26，revision 绑定，独立结论）

> 时点：2026-12-07 19:47–20:05（Asia/Shanghai）
> 验证者：qa-verify（独立验证，非实现者；**不引用 t11 的结论**）

### C.0 revision 绑定凭据（本轮判据绑定的就是这些字节）

| 凭据 | 值 |
|---|---|
| HEAD | `dad5e6864fdcaee858c8e189b66bf3d07aa5bd23` |
| 受跟踪文件改动 | **44** 个 |
| 未跟踪新文件 | **35** 个 |
| `git diff` 全文 sha256 | `b3a8e9b76839d39b8eaebaf01810ed925ed558bb54c8c442b1a1fca038eae493`（183,078 字节） |
| `git status --porcelain`（排序）sha256 | `e874d6e339456cc7d9997b3e03113dd5e840c23007b7103d9dd21beb3275fd55`（79 行） |
| 未跟踪文件内容（排序）sha256 | `8538b1dc4fe887fb276183907feca1efd0d065246acc3ca0b922819485dfd17d`（35 个） |
| **产品指纹**（排除本报告自身） | 未跟踪 34 个 → `3acbc4ac618b0bbe391ff51c0fe9ea407dbe9cbd107f37221e1723a25c17aead` + 上述 44 个改动文件 |

复现命令（在 `pw-auto-framework/` 下执行，顺序固定）：

```bash
git rev-parse HEAD
git status --porcelain | sort | sha256sum
git diff | sha256sum
git ls-files --others --exclude-standard | xargs sha256sum | sort | sha256sum
# 产品指纹（排除本报告，避免「追加报告后指纹变化」导致不可复现）
git ls-files --others --exclude-standard \
  | grep -v '^docs/verification/p0-verification.md$' \
  | xargs -r sha256sum | sort | sha256sum
```

**绑定有效性实测**：五道门禁与 e2e 全部跑完后，再次计算上表 5 项 → 与开跑前**逐项完全一致**（`STATUS_SHA256`/`DIFF_SHA256`/未跟踪哈希均未变），说明验证期间产品字节零漂移；唯一变化是本报告自身（未跟踪文件），已由「产品指纹」排除，故任何人按 C.0 命令仍可复现同一字节判据。

### C.1 门禁总表（5 项全部真跑，绑定 C.0 字节）

| # | 命令 | 退出码 | 关键数字 | 与基线对照 |
|---|---|---|---|---|
| G1 | `cd pw-auto-framework && pnpm -r run typecheck` | **0** | 5 个包全部 Done | 与 t1 基线一致 |
| G2 | `cd pw-auto-framework && pnpm -r run test:unit` | **0** | **113 文件 / 1077 通过 + 1 跳过**：contracts 16/**199**、web 40/**327**、automation 22/**284**、api 35/**267 + 1skip** | 逐包与派发基线吻合（199/327/284/267+1skip）✔ |
| G3 | `cd pw-auto-framework && pnpm -r run build` | **0** | contracts/automation/api tsc + web vite 全 Done（仅 chunk>500kB 提示） | 与基线一致 |
| G4 | `cd pw-auto-framework && node scripts/gen-parity-report.mjs --check` | **0** | 475 成员 / **100.00%** / 73 动作 / 2 份生成物一致 | 与基线一致 |
| G5 | `cd pw-auto-framework && node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`（干净 DATA_DIR） | **0** | **68 passed（6.6m）** | 与 t1 基线 68 一致（t1 6.3m） |

### C.2 单次抖动：如实记录与定性

| 步骤 | 结果 |
|---|---|
| 首次全量 unit | **exit 1**：`apps/api/src/__tests__/surfaces.test.ts > deepseek 入口：不执行 init-agents（command=[]、loop=null、officialLoop=null），写入 prompts 模板` 失败；该包 266 passed + 1 skipped |
| 单跑该文件 | `npx vitest run src/__tests__/surfaces.test.ts` → **12/12 通过，exit 0**（2.86s） |
| 全量复跑 | **exit 0**，四包全绿（contracts 199 / web 327 / automation 284 / api 267+1skip） |

定性：**并行负载下的抖动（flake），非缺陷**。依据：同一字节下「单跑通过 + 全量复跑通过」；首发失败发生在 vitest isolate 多 worker 高并发场景。放行结论不受影响；建议把该用例记入稳定性观察清单（若再现，再查进程/端口竞争，而不是改断言）。

### C.3 e2e 后证据复原与清理

- e2e 全程**干净 DATA_DIR**（未设 `PW_E2E_KEEP_DATA=1`）。
- e2e 后执行 `git restore -- docs/verification/evidence` → `git status --porcelain -- docs/verification/evidence | wc -l` = **0**（0 改动）。
- 临时脚本与临时日志已删净：`/tmp` 下 `p0*`、`unit-t26*` 计数 = **0**；仓库内无验证残留文件。

### C.4 独立结论（不引用 t11）

**最终字节判定：放行（PASS）。** 依据（全部为本轮自测所得）：

1. 5 道门禁在 C.0 绑定的字节上全部真跑且退出码为 0；unit 逐包数字与基线一一吻合（contracts 199 / web 327 / automation 284 / api 267+1skip）。
2. e2e **68/68 passed**，与 t1 基线（68 passed）一致。
3. 验证前后 revision 凭据**逐项一致** → 结论绑定到同一份字节，排除「跑完顺手改」的可能。
4. 唯一非绿事件（unit 首发 1 例）已按「单跑 + 全量复跑」定性为抖动，复跑通过，不影响放行。

**限制**：本结论只覆盖 5 道门禁与 §2/§B 的功能面核查，不覆盖代码评审质量与设计取舍（属评审任务职责）；未覆盖项沿用 §6（真实 `updateSnapshots=all` 真引擎行为、真实 shard 合并产物、跨平台、iframe/shadow DOM 预检、A7/A8 外部进程依赖、前端目视），本轮无新增缺口。
