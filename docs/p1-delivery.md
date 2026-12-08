# 阶段二（P1）交付清单

> 交付者：integrator（t13 集成收口，非实现者）
> 时点：2026-12-08（Asia/Shanghai）
> 起点：P0 收口树（[p1-baseline.md](verification/p1-baseline.md) 绑定：HEAD `dad5e68` + 44 改动/35 新增 = 79 项）
> 关联文档：[OPTIMIZATION_PLAN.md](OPTIMIZATION_PLAN.md)（方案与状态）· [api-contract.md](api-contract.md)（契约与口径）· [USER_GUIDE.md](USER_GUIDE.md)（用户用法）· [verification/p1-verification.md](verification/p1-verification.md)（评审验证取证）· [p0-delivery.md](p0-delivery.md)（上一阶段交付）

---

## 0. 结论

1. **阶段二 7 个优化点全部落地**：§4.5 择跑、§4.6 分片汇总、§4.7 serial 语义链、§4.8 flaky 台账与预算、§4.9 Fact Base、§4.10 clock 动作族、§4.14 定位 lint；P0 遗留两条 nit（web 基线标题三态、注释改引符号名）已清。
2. **五道门禁 + 完整 e2e 全绿**（全部真跑，退出码见 §3）。
3. **文档三件套已同步**：api-contract 新增 P1 增量章节并把错误码表补到 **58 项**、USER_GUIDE 新增五节、OPTIMIZATION_PLAN 阶段二状态与结清记录到位。
4. **无 git commit / push**；临时脚本与临时产物清零（§9 有 `git status` 佐证）。
5. **业务度量三项未实测**（时长 −60% / healer ≤3 / 单据数 = 1），交付的是**能力 + 自动化证据**，不是业务试点结论 —— 如实登记在 §6.

---

## 1. 交付总览（按包）

| 包 | 新增 | 改动 | P1 主要能力 |
|---|---|---|---|
| `packages/contracts` | **4** | **9** | `selectionSchema` / `flakyBudgetSchema` / `validate.locatorLint` / 五个 clock 动作 + parity 映射 / `NOT_A_GIT_WORKTREE`(422) / step 动作白名单（CF3）/ 闰年日期修正（CF4） |
| `packages/automation` | **7** | **9** | clock 五个动作发射、择跑 CLI 映射、`mergeShardBlobDirs`（blob 合并）、serial 语义链继承、merge 失败/跳过清理与 outDir 护栏 |
| `apps/api` | **15** | **13** | 择跑编排（lastFailed/grep/changed）、定位 lint、flaky 台账与预算、Fact Base、分片批合并编排、`GET /runs/{id}/flaky-summary`、`/systems/{id}/facts` |
| `apps/web` | **3** | **7** | Flaky 榜与预算面板、列表页/详情页择跑标记、基线标题三态、择跑文案与真实语义对齐 |
| `scripts` / `skills` | **0** | **3** | parity 报表动作面 73 → **78**、web step-meta 重生成、action-catalog 补时钟五动作 |
| `docs` | **3** | **5** | api-contract P1 章节、USER_GUIDE 五节、OPTIMIZATION_PLAN 阶段二状态、本交付清单、P1 基线与验证报告 |

> **口径（怎么算出「新增/改动」）**：P1 文件 = 当前 `git status` − P0 已交付 79 项（[p0-delivery.md §3](p0-delivery.md) 逐文件清单）− `docs/verification/evidence/`（e2e 产物目录）。P0 与 P1 在**同一个未提交工作树**里（本轮按要求不 commit），因此下表把「P1 新增」「P1 期间改动（含在 P0 文件上继续改）」分开列，避免把 P0 的功劳记到 P1。

---

## 2. 改动文件 ↔ 任务映射

### 2.1 `packages/contracts/src`（t2 主交付，t14 / t16 / t25 追加）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `step.ts`（新） | t2 / t25 | step 字段规则表 + **动作白名单**校验（CF3）：已声明但该动作不用的字段 → `422 INVALID_STEP`，path 精确到 `steps[i].X` |
| `run.ts` | t2 / t16 / t25 | `selectionSchema`（跨字段收紧：grep 只属 grep、since 只属 changed）、`flakyBudgetSchema`、`resolveSelection` / `resolveFlakyBudget`；t16 把跨文件行号注释改成符号名（P0 遗留 nit） |
| `actions.ts` | t2 | 五个 clock 动作元数据（`isoTime` / `fixed` / `ms`，只收 ISO 与毫秒，不收函数） |
| `common.ts` | t14 / t25 | `ERROR_CODES` 末位追加 `NOT_A_GIT_WORKTREE`(422) + 固定文案；CF4 用纯算术闰年判定替换 `Date.UTC` 两位年映射 |
| `parity.ts` | t2 | `Page.clock` / `BrowserContext.clock` 显式映射到 `clockInstall` 族（动作面 73 → 78） |
| `validate.ts` | t2 | `runValidateOptionsSchema.locatorLint`（off/warn/error，缺省 warn）+ `resolveLocatorLint` |
| `index.ts` | t2 | 导出 `step.ts` 新符号 |
| `__tests__/run-selection.test.ts`（新） | t2 | selection / flakyBudget 契约：跨字段拒收、边界取值、strict |
| `__tests__/clock-actions.test.ts`（新） | t2 / t25 | clock 编译期校验；CF3 五动作参数化反例 + 同机制抽查（click+value 等）+ 不误伤；CF4 年份边界（0000/1900/0100/0400-02-29） |
| `__tests__/git-worktree-error.test.ts`（新） | t14 | `NOT_A_GIT_WORKTREE` 位置（末位）、唯一性、`ERROR_CODES.length === 58`、HTTP 一一对应、文案必须提示可退回 lastFailed |
| `__tests__/actions.test.ts` | t2 | 动作表计数（78）与分组断言同步 |
| `__tests__/parity.test.ts` `__tests__/parity-coverage.test.ts` | t2 | clock 映射与「动作族共享一条官方成员」的覆盖率断言 |

### 2.2 `packages/automation/src`（t3 主交付，t21 / t26 追加）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `runner/cliArgs.ts`（新） | t3 | 择跑 → 官方 CLI 参数映射（**批模式专用**；api 逐调用路径不发射 selection，t27 口径） |
| `runner/mergeReports.ts`（新） | t21 / t26 | `mergeShardBlobDirs`：官方 `merge-reports` 只收单个目录位置参数且必须 `--config` 传 reporter=html；t26 加 `canResetReportDir` 护栏（只清「不存在/空/自有」目录）与失败/跳过清理本次输出目录 |
| `compiler/actionEmitters.ts` | t3 | clock 五动作 → `page.clock.install/setFixedTime/fastForward/runFor/pauseAt/resume` |
| `compiler/specCompiler.ts` | t3 | serial 语义链继承：引用链里有 serial → 整条链 `test.describe.configure({mode:'serial'})` |
| `types.ts` `index.ts` | t3 / t21 | 引擎选项扩 selection/clock 相关形状、导出 `mergeShardBlobDirs` |
| `runner/testRunner.ts` `runner/artifacts.ts` | t3 / t26 | merge 产物登记与残留清理联动（失败/跳过不得登记 `merged-html-report` 假产物） |
| `__tests__/p1-clock-compile.test.ts`（新） | t3 | clock 编译确定性 + 只出官方 API |
| `__tests__/selection-cli.test.ts`（新） | t3 | 择跑 CLI 参数矩阵 |
| `__tests__/serial-chain.test.ts`（新） | t3 / t26 | 语义链整体串行、自引用环不挂死且编译期仍报 `SEMANTIC_CYCLE`；t26 删死参数 ancestors |
| `__tests__/merge-reports.test.ts`（新） | t21 / t26 | 合并成功/失败/跳过、CLI 参数契约、**失败但已写半份 index.html → 目录被清、产物不登记** |
| `__tests__/merge-shard-blob-dirs.test.ts`（新） | t21 | 多 blob 目录合并 + 缺目录 partial |
| `__tests__/action-emitters.test.ts` `__tests__/helpers/fixture-server.ts` | t3 / t26 | clock 发射断言；夹具新增 `/clock` 页（读 `new Date()` 写进 `#clock-out`） |
| `__tests__/engine.integration.test.ts` | t3 / t26 | 真实 Chromium：clock 推时间真跑（2027-01-01 → 2027-01-02）、坏 zip 触发官方 merge 失败的完整链路 |

### 2.3 `apps/api/src`（t4 择跑/lint，t5 flaky/FactBase，t15/t20/t22/t23 分片，t27 / t28 整改）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `services/selection.ts`（新） | t4 / t27 | 四模式编排：lastFailed（读本框架 SQLite，**不读官方缓存**）、grep（api 侧按用例名+tags 预筛，**不透传官方 --grep**）、changed（t27 改为**框架级用例快照** sha256 比较，不依赖 git、不支持 since）、空子集一律 422 + notes 进 diagnostics |
| `services/locator-lint.ts`（新） | t4 | 4 条纯静态规则（nth 链长含嵌套 / CSS 深度 / 优先 testId / 裸文本）+ 档位，只报告不改写 |
| `services/flaky.ts`（新） | t5 / t28 | 台账聚合（用例榜/步骤榜，率分母按 decide 项数）+ `evaluateFlakyBudget`；`FLAKY_BUDGET_EXCEEDED_CODE` 单点导出；t28 summary 与门禁**同源** |
| `repositories/flaky.ts`（新） | t5 / t28 | 台账 SQL 聚合；t28 新增 `previousAppearanceForCase`（逐用例回溯，排除本次与同批兄弟分片） |
| `services/facts.ts`（新） | t5 / t28 | Fact Base：TTL 7d + domSignature 双依据、落库落盘双写、`capturedAt` 拒未来 >5min、`DOM_SIGNATURE_CHANGED` / `CONTENT_CHANGED` 进 history、同内容重写不产生历史 |
| `repositories/facts.ts`（新） | t5 | 事实与历史快照读写 |
| `services/shard-merge.ts`（新） | t15 / t22 / t23 | 分片批合并编排：批判定、同步合并、`mergedPartial` 只标注不改判；t23 收口片自身失败时的提示与产物一致 |
| `services/runs.ts` | t4 / t5 / t15 / t22 / t27 / t28 | 择跑接线 + flaky 门禁 + 分片批收口合并 + 定位 lint 档位；t27 `buildEngineOptions` 删除 selection 透传 + lint 文案与明细数量对齐（S3）；t28 门禁与 summary 取数同源 |
| `routes/runs.ts` | t5 | `GET /api/v1/runs/{runId}/flaky-summary?window=N` |
| `routes/systems.ts` | t5 | `GET/PUT /api/v1/systems/{systemId}/facts`、`GET …/facts/history` |
| `routes/cases.ts` | t4 | `GET /api/v1/cases/{caseId}/flaky-history` |
| `errors.ts` | t27 | 删除已无构造点的 `notGitWorktree` 辅助（错误码与文案仍在 contracts，批模式备用） |
| `config.ts` | t5 | `PW_FACT_TTL_DAYS` 等新配置（越界回落缺省） |
| `db/migrations.ts` | t5 | 迁移增 facts / facts_history / flaky 相关索引 |
| `snapshot.ts` `repositories/cases.ts` `repositories/runs.ts` `services/cases.ts` `services/container.ts` `routes/helpers.ts` | t4 / t5 / t15 | `structureBaseline` / `locatorPolicy` 持久化与快照、分片与合并字段、服务装配 |
| `__tests__/selection.test.ts`（新） | t4 / t27 | lastFailed/grep/changed 正反例：空子集不调引擎、changed 只跑快照变化项、since 显式 422、grep 不透传 |
| `__tests__/locator-lint.test.ts`（新） | t4 | 4 规则正反例 + 档位 + 不误伤 |
| `__tests__/flaky.test.ts`（新） | t5 / t28 | 台账聚合、预算判定；t28 forbidRepeat 分片批不再失效、summary 与门禁逐字一致 |
| `__tests__/facts.test.ts`（新） | t5 / t28 | TTL/stale、未来 capturedAt 拒收且不写入、CONTENT_CHANGED 进历史、同内容不造历史 |
| `__tests__/shards.test.ts` `__tests__/shard-merge.test.ts` `__tests__/shard-merge-failed-last.test.ts`（新） | t20 / t22 / t23 | 分片成员切分、合并对/缺/失败、收口片自身失败、outDir 护栏 |
| `__tests__/resolve-step-origin.test.ts`（新） | t17 | `stepOrigin` 取 `{nlLine}` 而非裸 number（P0 F3 修复的回归锁） |

### 2.4 `apps/web/src`（t6 主交付，t24 / t29 追加）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `components/RunFlaky.tsx`（新） | t6 / t29 | Flaky 面板：本次明细 + 用例榜/步骤榜 + 预算结论**三态**（run-error 优先 / 台账推算 / 未设置）；t29 抽出 `resolveFlakyBudgetConclusion` 做交叉校验并标注冲突 |
| `components/RunFlaky.test.tsx`（新） | t6 / t29 | 面板渲染 + 纯函数优先级 + 冲突场景不出「未超预算」 |
| `pages/RunsPage.tsx` | t6 / t29 | t29 抽 `RunListRow`/`RunSelectionTag`，列表行内显示择跑标记（复用详情页同一个 `SelectionBadge`，全量不渲染） |
| `pages/RunsPage.test.tsx`（新） | t29 | 4 项渲染断言：标记与详情页逐字一致、grep 回显、全量无噪音、原行内信息未被破坏 |
| `pages/RunDetailPage.tsx` | t6 / t29 | 挂 Flaky 面板；t29 择跑提示文案对齐 t27/t28 语义 |
| `lib/labels.ts` `lib/labels.test.ts` | t6 / t24 / t29 | t29 grep/changed 文案改为「按用例名与标签在框架侧预筛」「只跑用例快照有变化的用例」，不再回显 since；否定断言锁死旧措辞 |
| `api/types.ts` `api/endpoints.ts` `api/endpoints.test.ts` | t6 / t24 | selection / flakyBudget / flaky-summary / facts 相关类型与端点（types 从 contracts 单源转发） |
| `api/step-meta.generated.ts` | t2 | clock 五动作的生成物（由 `scripts/gen-web-step-meta.mjs` 重生成，--check 守住） |
| `lib/format.ts` `lib/format.test.ts` `styles.css` `components/RunPanels.tsx` | t6 / t24 | 基线标题三态与 flaky 面板样式/格式化（P0 遗留 nit 之一） |

### 2.5 `scripts` / `skills` / `docs`

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `scripts/gen-parity-report.mjs` | t2 | 动作族共享映射（`Page.clock` → 5 动作）与动作计数 |
| `scripts/gen-web-step-meta.mjs` | t2 | 生成 web 动作元数据（新增 clock 字段） |
| `skills/pw-auto-test/references/action-catalog.md` | t2 | 目录补 clock 五动作（与 parity 同步） |
| `docs/api-contract.md` | t13 | 改过时表述（B1~B6 结清 / shards 已填充 / merged 已实现）、**错误码表补到 58 项** + §8.1 `NOT_A_GIT_WORKTREE`、新增「P1 增量」章节（§10 择跑 / §11 分片 / §12 flaky / §13 Fact Base / §14 clock） |
| `docs/USER_GUIDE.md` | t13 | 新增五节：§13 择跑、§14 分片与统一报告、§15 Flaky 榜与预算、§16 Fact Base、§17 page.clock |
| `docs/OPTIMIZATION_PLAN.md` | t13 | §4.5~§4.10、§4.14 状态改 ✅；新增 **§4.17 阶段二结清记录**（B1~B6 结清 + N1~N6 新偏差 + 退出条件达成 + 未覆盖项）；§6 增阶段二实施状态表；§7 验收指标增「阶段二实测」列 |
| `docs/p1-delivery.md`（新） | t13 | 本交付清单 |
| `docs/verification/p1-baseline.md`（新） | t1 | P1 起点基线（revision 绑定 + 6 道门禁 + 逐包单测） |
| `docs/verification/p1-verification.md`（新） | t7 / t19 | P1 全量验证报告（含 blocker 发现、round-2 复验、放行结论） |

---

## 3. 最终验证（全部真跑；退出码取自实际命令）

> **取证纪律**：所有命令都**不用 `| tail` / `| head` 取退出码**；要么无管道（`cmd >>log 2>&1; E=$?`），要么 `set -o pipefail`。门禁日志落 `/tmp/p1-t13-*.log`（临时文件，收尾已删）。

### 3.1 五道门禁

| # | 门禁 | 命令 | 退出码 | 关键输出 |
|---|---|---|---|---|
| G1 | 类型检查 | `pnpm -r run typecheck` | **0** | contracts / e2e / web / automation / api 全部 `Done` |
| G2 | 全部单测 | `pnpm -r run test:unit` | **0** | **131 文件 / 1265 passed + 1 skipped**（逐包见 §3.2） |
| G3 | 构建 | `pnpm -r run build` | **0** | contracts/automation/api `tsc` + web `vite` 全 `Done` |
| G4 | 官方清单生成物 | `node scripts/gen-official-surface.mjs --check` | **0** | `一致：@playwright/test@1.65.0，16 类 / 436 成员 / 39 配置键` |
| G5 | 对齐报表生成物 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 覆盖率 100.00% / 动作 78 个）` |
| G6 | 端到端验收 | `env -u PW_E2E_KEEP_DATA node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts` | **0** | **68 passed（6.6m）**，`workers:1 / retries:0 / fullyParallel:false`，全程无 retry/flaky |

### 3.2 单测逐包（与 `p1-baseline.md` 逐包对照）

| 包 | 文件 | 用例 | 基线（P1 起点） | 差值 |
|---|---|---|---|---|
| `packages/contracts` | 19 | **235 passed** | 16 文件 / 199 | +3 文件 / +36 |
| `apps/web` | 42 | **356 passed** | 40 / 327 | +2 / +29 |
| `packages/automation` | 27 | **342 passed** | 22 / 284 | +5 / +58 |
| `apps/api` | 43 | **332 passed + 1 skipped** | 35 / 267 + 1 skip | +8 / +65 |
| **合计** | **131** | **1265 passed + 1 skipped** | 113 / 1077 + 1 skip | **+18 文件 / +188** |

- **阈值对照**：任务约定「unit 不得低于 **1265**」→ 本轮 **1265 passed + 1 skipped**，**踩线达标**（不低于）。
- **唯一 skip 说明**：`apps/api/src/__tests__/resolve-probe-default.test.ts` 的 `describe.skipIf(!REAL_BROWSER)`（真实 Chromium 探针，需 `PW_RESOLVE_CHECK_REAL_BROWSER=1`）。默认口径不计入，属既有约定，不是本轮新增缺口。

### 3.3 端到端（G6）口径

- **干净 DATA_DIR**：`tests/e2e/playwright.config.ts` 主进程求值时清空 `DATA_DIR`/`WORK_DIR`（位于系统临时目录，不在仓库内）；本轮**显式 `unset PW_E2E_KEEP_DATA`**（该变量会复用数据并引发 `SYSTEM_AMBIGUOUS` 类假失败）。
- **串行纪律**：`workers: 1` / `retries: 0` / `fullyParallel: false` / `forbidOnly: true`，与基线同口径。
- **证据目录复原**：跑完立即 `git restore -- docs/verification/evidence`。**如实记录**：首次执行返回 **128**（未定位到具体原因，疑与刚结束的 e2e 进程文件句柄/索引锁竞争有关，未做任何绕过），**立即重试 → 退出码 0**，随后 `git status --porcelain -- docs/verification/evidence` 输出 **0 行**（证据目录完全复原）。该复原动作**不涉及产品代码**，不影响 G6 结论（G6 的 0 是测试进程自身的退出码）。

### 3.4 对齐与生成物核对（parity）

| 指标 | 基线（p1-baseline.md） | 本轮 | 判定 |
|---|---|---|---|
| 官方成员总数 | 475（436 成员 + 39 配置键） | **475** | 一致 |
| 覆盖率 | 100.00% | **100.00%** | 一致 |
| 未归类 / 陈旧映射 | 0 / 0 | **0 / 0** | 一致 |
| 动作数 | 73 | **78**（+5 clock） | 增加符合预期（§4.10） |
| policy-excluded | 6 | **6** | 一致 |
| 生成物 `--check` | 退出码 0 | **退出码 0**（两份） | 一致 |

---

## 4. 与基线总对照

| 指标 | P1 基线（p1-baseline.md） | P1 收口（本清单） | 判定 |
|---|---|---|---|
| 单测 | 113 文件 / 1077 passed + 1 skip | **131 / 1265 passed + 1 skip** | ✅ 不低于 1077（且新增 188 例） |
| 端到端 | 68 passed（6.4m / 21 spec） | **68 passed（6.6m）** | ✅ 与基线一致（68 → 68，无 retry/flaky） |
| parity | 475 成员 / 100.00% / 73 动作 | **475 / 100.00% / 78** | ✅ 覆盖率未降 |
| 官方清单 | 16 类 / 436 成员 / 39 配置键 | **16 / 436 / 39** | ✅ 一致 |
| 构建 | 5 包通过 | **5 包通过** | ✅ 一致 |

---

## 5. 能力口径速查（文档已落，但最容易误读的六条）

1. **`changed` 是「用例级」不是「文件级」**：比较每个用例的**执行相关快照**（mode/steps/code/tags/config/dataset/semantics/structureBaseline，**不含 name**）sha256 与**同目标最近一次终态运行**；**不依赖 git**、**不支持 `since`**（显式传 → 422）；无基准 / 全部一致 → 422，**永不出现「0 用例静默通过」**。官方 `--only-changed` 按 git 变更文件选测试，本框架 spec 在 `.gitignore` 的 `.data` 下，照官方口径会选 0 项 → 所以是**语义替换**（t27），不是删测试。
2. **`grep` 只由 api 过滤**：api 逐用例调引擎，官方 `--grep` 只匹配测试标题；透传会二次过滤（tag-only/带锚点 → 0 项 → `ENGINE_ERROR`）。逐调用**不发射 selection**；`run.options.selection` 仍留档。
3. **`forbidRepeat` = 同一用例在它上次出现时也 flaky**（不是「同目标上一次 run 有 flaky」）；分片批里排除「本次 + 同批兄弟分片」。**summary 与门禁同源**：`run.error.code=FLAKY_BUDGET_EXCEEDED` 时 summary 直接复述门禁结论（`reasons` 与 `run.error.message` 去前缀后逐字一致），否则用同一个 `evaluateFlakyBudget` 实时判定。字面量单点在 `services/flaky.ts`。
4. **Fact Base 的过期只有两条依据**：TTL（缺省 7 天）+ `domSignature` 变化；`capturedAt` **拒收 now+5min 之后**（超限 422 且**不写入**）；指纹变 → `DOM_SIGNATURE_CHANGED`，**指纹没变但内容变 → `CONTENT_CHANGED`**（两者都进 history），同内容重写**不产生历史**。
5. **分片是 api 层切成员**：每用例/每行一次引擎调用，逐调用**不传官方 `--shard`**；一批 = 同 target + 同 `shard.total` + current 覆盖 1..total；合并**在收口片终态前同步执行**；缺分片/合并失败**只标 `mergedPartial` 不改判**；失败/跳过**必须清理本次输出目录**（否则残留 `index.html` 会变假产物）。官方 `merge-reports` 只收**单个目录位置参数**且必须 `--config` 传 reporter=html。
6. **字段校验**：step 层按动作白名单拒收「该动作不接受的已声明字段」（`422 INVALID_STEP`）；clock 只收 ISO/毫秒不收函数，日期真实性含闰年（`0000-02-29` 合法、`1900-02-29` 非法）。

---

## 6. 遗留项（影响 + 归属包 + 建议）

> 全部为**非阻塞**；没有一条会影响本阶段验收。前 6 条是「同一纪律没贯彻到所有字段」的同族不一致，后 4 条是未覆盖/卫生类。

| # | 遗留项 | 影响 | 归属包 | 建议 |
|---|---|---|---|---|
| L1 | Fact Base 的 `FactView` / `PutFactResult` / `CONTENT_CHANGED` 仍是 **api-local 形状**，未入 contracts | 前端要按 api 形状写分支；契约与实现有漂移风险 | `packages/contracts` + `apps/api` | 下一轮把 facts DTO 与 `superseded.reason` 联合类型提升为正式契约（含 `Equal<>` 编译期守卫，同 t24 做法） |
| L2 | `elementScreenshot.fullPage` **声明但忽略**；`screenshot.target` **被忽略** | 传了不生效，与「传了不生效就拒收」纪律冲突（用户以为裁剪了/以为整页了） | `packages/contracts` + `packages/automation` | 二选一：实现（`locator.screenshot({fullPage})` / `clip`）或从动作元数据删除并由白名单拒收；不要保留「声明了但不用」 |
| L3 | `apps/web/src/lib/steps.ts` **独立校验一份** steps | 与 contracts 的动作白名单是两套口径，易漂移（改一处忘另一处） | `apps/web` | 改为从 contracts 的 `STEP_FIELD_RULES`/`ACTION_META` 派生，删掉 web 本地副本 |
| L4 | CF3 同样**拒收非断言动作带 `soft`** | 想给 `click` 标「软失败」的用户会撞 422 | `packages/contracts` | 明确产品口径：若允许，则把它加入通用字段；若不允许，在 `INVALID_STEP` 文案里补一句「soft 只用于断言动作」 |
| L5 | `NOT_A_GIT_WORKTREE` 在 api **已无构造点**（changed 改框架级语义后成为备用码） | 无功能影响；属「契约里有、实现不用」的死码 | `packages/contracts` + `apps/api` | 保留（批模式恢复官方 git 语义时启用），文档已标注；下轮若不打算恢复，可考虑在契约注释里标 `@deprecated` |
| L6 | 代码内仍有**跨文件行号注释**（如「见 xxx.ts:181」） | 行号会随改动腐化，失去指引价值（P0 nit 只清了一部分） | 全包 | 统一改为符号名/小节名；可作为一条 lint 规则守住 |
| L7 | **业务度量三项未实测**：回归时长 −60%、healer 轮次 11→≤3、serial 下「单据数 = 1」 | 阶段二退出条件的**业务侧**结论尚无数据；框架能力与自动化证据齐备 | 试点（业务侧） | 用 37 步「资信开户」用例集跑 3 次取中位数；serial + apiRequest 断言单据数 |
| L8 | **真机 4 分片批的 merged-html-report 端到端**未跑 | 合并链路有「真实坏 zip 触发官方 CLI 失败」+ 单测双覆盖，但缺「4 分片全绿出统一 HTML」的整链证据 | `packages/automation` + `apps/api` | 补一条 4 分片真跑用例（真实 API + 真实引擎），断言 `merged-html-report` 可下载且 `mergedPartial` 缺省 false |
| L9 | **唯一 skip**：真实 Chromium 定位探针默认 `skipIf` | 默认门禁不覆盖真浏览器探针路径 | `apps/api` | 纳入 CI 单独一轮（显式 `PW_RESOLVE_CHECK_REAL_BROWSER=1`），与默认口径分开统计 |
| L10 | **跨平台未覆盖**（Windows-only）+ 前端无人工目视验收 | 平台差异风险；UI 只有组件级自动化断言 | 全包 | 至少在 Linux CI 跑一遍 G1~G5；UI 发布前做一轮人工目视 |

---

## 7. 阶段三（P2）已取消说明

2026-12-07 用户决定：**阶段三 P2 不做**。涉及 §4.11 `routeFromHAR` 录制/回放、§4.12 设备矩阵（devices 预设展开）、§4.13 `assertEventually`、§4.15 组件级复现（Playwright CT）。

- 相关小节在 [OPTIMIZATION_PLAN.md](OPTIMIZATION_PLAN.md) 里**保留原文并标注「已评估、不在计划内」**，避免将来重复评估；
- 本阶段**未实现任何 P2 能力**，也未为它们预埋半成品代码（`harRoute`/`harUnroute`/`assertEventually` 均未进 `STEP_ACTIONS`，`projects[].device` 未落契约）；
- 若将来启用，须重新评估并单独审批（涉及 unsafe 开关、前端工程配合）。

---

## 8. 后续建议

1. **evidence 产物的版本控制卫生（建议优先）**：`docs/verification/evidence/` 是**受版本控制**的验收证据目录，每次跑 e2e 都会被重写（本轮跑完必须 `git restore` 才能让工作树回到干净态）。建议改为：e2e 输出到仓库外目录（如 `$TMP/pw-e2e-evidence`），只把「需要长期留档的少量证据」手工拷入并单独提交；否则每次验收都会在 `git status` 里制造几十个假改动，掩盖真实改动。
2. **合并异步化（可选方案，非必需）**：当前合并在**收口片终态前同步执行**，好处是「run 终态即产物就绪」，坏处是收口片会被 merge 的耗时拖住（大 blob 时明显）。若将来分片数变多，可选做法：run 先终态，产物登记置为 `pending`，后台任务完成后追加 `merged-html-report` 并把 `mergedPartial` 从 `null` 改真值 —— 代价是「产物可能滞后于 run 终态」，UI 需要呈现这一中间态。**不建议**做成隐式后台任务（会让「为什么没有统一报告」变成查不出来的问题）。
3. **CI 抖动纪律（沿用并强化）**：`cli.integration` 与 `engine.integration`（真实子进程/真实浏览器）在满载并发下会抖；建议**分开统计、单独重试或降并发**，并且「先单跑复验再定性」，不要直接判红或放过（本轮 6 次抖动全部单跑复验为绿）。
4. **把 L2/L3/L4 作为「字段纪律」一次性收敛**：这三条是同一个病根（「声明了但不用/两套口径」），建议合并成一个专项，同时补一条 lint：动作元数据里的字段必须被发射器或校验器至少引用一次。

---

## 9. 清理记录（临时文件清零）

| 项 | 处置 | 佐证 |
|---|---|---|
| merge 临时 config（`merge-reports --config` 用的临时配置） | 由 `packages/automation` 在 `finally` 清理，测试断言目录不残留 | `merge-reports.test.ts` 断言 |
| `merged-report/` 目录 | 失败/跳过时清本次输出目录；成功目录在 run 工作区内（`.data/runs/…`，已在 `.gitignore`） | `git status` 无 `merged-report` 条目 |
| facts 落盘临时目录 | 单测用临时目录，用例结束即删 | `facts.test.ts` |
| 门禁/e2e 日志（`/tmp/p1-t13-*.log`） | 收尾删除 | 见下方命令 |
| 探针/临时脚本、`.tmp/` 探针目录 | 无（本轮未新增脚本；相关探针在 P0 已清） | `git status` 无 `*.mjs` 探针、无 `.tmp/` |
| e2e 证据目录改动 | `git restore -- docs/verification/evidence`（首次 128，立即重试 → **0**） | `git status --porcelain -- docs/verification/evidence` **0 行** |
| **git commit** | **未执行** | `git log -1` 仍为 `dad5e68`（HEAD 未动） |

**收尾时的工作树状态（`git status` 佐证，2026-12-08 13:26）**：

```text
HEAD=dad5e6864fdcaee858c8e189b66bf3d07aa5bd23     # 与 P1 起点一致 → 未 commit
tracked 改动 = 63                                   # P0 未提交项 + P1 在其上继续改
untracked   = 66                                    # 34 P0 产品文件 + 29 P1 产品文件 + 3 份 P1 文档
docs/verification/evidence 改动 = 0                  # e2e 跑完已复原
.tmp / merged-report / 探针 *.mjs = 0                # 无临时残留
/tmp/p1-t13-*.log = 0                                # 门禁与 e2e 日志已删
```

> 说明：66 个 untracked 全部是**源码/测试/文档**（逐条见 §2），没有日志、报告目录或截图。P0 与 P1 在同一个未提交工作树里（本轮按纪律不 commit），所以 untracked 计数同时包含两阶段的新增文件 —— [p1-baseline.md](verification/p1-baseline.md) 记录的起点是 35 个 untracked，本轮结束后为 66，差值与 §2 的「P1 新增 31 个文件」逐一对应（29 产品 + 本清单 + P1 验证报告；基线报告本身计入起点）。

---

## 10. 复核入口（照抄即可复现）

```bash
cd pw-auto-framework

# 1) 五道门禁（顺序执行，避免并发抖动；退出码取 $?，不用管道截断）
pnpm -r run typecheck                                            ; echo "G1=$?"
pnpm -r run test:unit                                            ; echo "G2=$?"
pnpm -r run build                                                ; echo "G3=$?"
node scripts/gen-official-surface.mjs --check                    ; echo "G4=$?"
node scripts/gen-parity-report.mjs --check                       ; echo "G5=$?"

# 2) 端到端（干净 DATA_DIR；跑完复原证据目录）
env -u PW_E2E_KEEP_DATA node node_modules/@playwright/test/cli.js \
  test -c tests/e2e/playwright.config.ts                         ; echo "G6=$?"
git restore -- docs/verification/evidence
git status --porcelain -- docs/verification/evidence   # 应为空

# 3) 清理核对
git status --porcelain | grep -E '\.tmp/|merged-report|/tmp/' || echo "无临时残留"
git log -1 --format=%H                                # 仍为 dad5e68…（未 commit）
```
