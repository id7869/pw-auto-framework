# P0 机器判据（§19 原文：双指标 / 归因两维 / 证据门 / 升级门禁 / 通道矩阵 / 预检）

> 本文件是 `SKILL.md` §19 的**明细落点**：为守住 `scripts/verify.mjs` 的 `SKILL.md:<=400-lines` 门禁，
> §19.1–§19.8 的字段表 / 判定口径 / 复核命令原文整体移到这里，**小节号原样保留**；`SKILL.md` §19 只留结论级摘要与链接。
> 只做位置迁移，**没有删减任何信息**。

> **定位**：§10–§18（见 `references/p1-capabilities.md`）解决「能力有没有」，本节解决「**判定算不算数**」。
> 纪律：本节判据全是**纯规则**（无 LLM、无网络、无 IO），字段名/错误码/命令以代码与生成报表为准；每个数字都能用 §19.8 的命令复核。

## 19.1 双指标口径（禁止裸报 100%）

**为什么必须两条**：报表写「100.00% 覆盖」时，那个 100% 只是**归类率**（每个官方成员有唯一归属），**不是**可声明化覆盖率（能否用 steps 编出来）。案例 E 就是靠单一归类率掩盖了「坐标点击不可声明」。

| 指标 | 字段 | 分子 / 分母 | 目标 | 现状 |
|---|---|---|---|---|
| 指标一 归类率 | `classificationRate`（`coverage` 是它的**兼容别名**，两者恒等） | 已归类官方成员 / 官方成员总数 = 475 / 475 | 100% | **100.00%** |
| 指标二 可声明化覆盖率 | `declarableCoverageRate` | `equivalence=exact` 且可编译 / 可声明化成员 = 280 / 280 | 100% | **100.00%** |

- 可声明化分母口径 = `STRUCTURED_PARITY_KINDS`（`step` / `target` / `runOption` / `caseConfig`）；`partial` / `tool-only` / `code-only` **不计入分子**。
- 等价值分布：`exact` 280 / `partial` 0 / `tool-only` 8 / `none` 187；`code-only` 181 条、`policy-excluded` 6 条（逐条见 `docs/CAPABILITY_PARITY.md`）。
- **读哪里**：
  - `GET /api/v1/parity` → `classificationRate` / `declarableCoverageRate` / `declarable{declarableMembers, exactDeclarableMembers, brokenCarriers}` / `neighborhoodViolations[]` / `gate{ok, reasons, …}` / `unclassified[]` / `staleEntries[]` / `exclusions[]` / `counts` / `fingerprint` / `runtime`。
  - `GET /api/v1/meta` 的 `capabilities.parity` 与上面**同源**（`paritySummary()` 投影同一份 `parityReportCore()`，进程内缓存、不重算）：`classificationRate` / `declarableCoverageRate` / `declarable{declarableMembers, exactDeclarableMembers}` / `gateOk` / `coverage`（别名）。
- **对齐门禁**：六条不变量（归类率 = 100%、可声明化覆盖率 = 100%、`unclassified` = 0、`staleEntries` = 0、坏载体 = 0、邻域静默降级 = 0）。
- **它在哪里拦（必须说清，别指望 422）**：`GET /api/v1/parity` 只**回报** `gate.ok` / `gate.reasons[]` / 各项计数，**没有任何 HTTP 抛出点** —— `PARITY_EQUIVALENCE_INVALID(422)` 目前只有契约定义（`ERROR_CODES` 末位 + 固定文案），**代码里没有任何地方会抛它**。真正拦对齐的是 CI 脚本：`node scripts/gen-parity-report.mjs --check` 在「生成物与契约不一致」时**退出码 1**（并打印差异摘要）。所以对齐门禁是**构建期门禁**，不是运行期 422。
- **邻域静默降级**：同一官方类内只要有 step 承载，其余退回 code-only / 工具面（`mcp`、`cli`）的成员必须写中文 `why`；不写就是「静默降级」，进 `neighborhoodViolations`。

```bash
cd pw-auto-framework
node scripts/gen-parity-report.mjs --check   # 期望：一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 个）
```

## 19.2 归因两维（维度 + 信号）

失败项有两层信息：**维度**（往哪修）与**信号**（观测到什么）。契约里刻意分开，不许混着说。

| 维度（`ATTRIBUTION_DIMENSIONS`，6 类） | 含义 |
|---|---|
| `channel` | 通道：role / dispatch / 坐标 / 网络等待这些自动化手段本身的问题 |
| `timing` | 时序：就绪条件不足，同一断言时好时坏 |
| `data` | 数据：测试数据不满足前提（需 N5 证据） |
| `environment` | 环境：代理 / 浏览器 / 网络差异 |
| `product` | 产品：被测系统缺陷（需 E1 矩阵 + E2 产品侧证据） |
| `unknown` | 未知：证据不足，**不得臆造** |

| 信号（`ATTRIBUTION_SIGNALS`，6 个） | 命中条件 |
|---|---|
| `NO_SIDE_EFFECT_INPUT` | 断言/超时失败，且失败前**相关网络请求 0 条** |
| `EVENT_NOT_APPLIED` | click/dispatch 返回成功，但目标状态没变 |
| `LOCATOR_CHANNEL_MISMATCH` | 通道矩阵里 role 全挂、coord 全过 |
| `TIMING_NOT_READY` | 同一断言重复 **≥3 次**结果不一致 |
| `PROXY_INTERCEPTED` | 直连返回 200、浏览器失败，且经过代理 |
| `CHANNEL_BINARY_MISMATCH` | 直连返回 200、浏览器失败，且二进制/通道与预期不一致 |

**五条规则（顺序即优先级，先命中者为主维度）**：① 断言/超时 + 零网络请求 → channel；② 交互成功但状态未变 → channel；③ 矩阵 role 全挂 / coord 全过 → channel；④ 重复 ≥3 次不一致 → timing；⑤ 直连 200 + 代理/二进制 → environment。

**纪律**（契约 `attributionSchema` 的 refine 强制）：
- `dimension='unknown'` 时 `signals` 必须是空数组，且 `note` 必须以「证据不足」开头（`ATTRIBUTION_INSUFFICIENT_EVIDENCE`）；
- `data` / `product` 两个维度**目前没有能自证的规则**，只是词表占位：等证据门（E1+E2）齐了才允许产出；
- 只给**失败项**产出归因，通过项不落字段（`run.attribution` 也一样：没有失败项就不发射）。

**选项与回读**：
- `options.attribution = { enabled?: boolean（缺省 false）, reproduce?: 1..10（缺省 3） }`（`resolveAttributionOptions()` 是唯一取值点）。
- `GET /api/v1/runs/{runId}` → `run.attribution`；`GET /api/v1/runs/{runId}/items` → `items[].attribution`（两级同事务写入，同源同批）。

**采集现状（t51 按代码更新；P0 当轮「四类证据恒 `null`」的写法已过时）**：finalize 会把**已采到**的证据喂进规则（`apps/api/src/services/runs.ts:306-332`）：
- **通道矩阵** → `contrastCells`（本 run 若有 `contrastMatrix`）；
- **网络请求数 / 交互态** → 由矩阵每格 `netRequests` 与「动作后 DOM 是否变化」**回灌** `relatedNetworkRequests` / `interactionDispatched` / `targetStateChanged`（t48 / 评审 H1；**没有矩阵时仍为 `null`**，不填 0/false）；
- **直连对照** → `run.preflight` 的 browser 矩阵派生 `directProbe`（t40 / 评审 F1）；
- **重复执行结果** → 由 `attempts[]` 序列派生（`TIMING_NOT_READY` 需要 ≥3 次尝试）。

所以：有矩阵 / 有直连对照时，三条通道规则（`NO_SIDE_EFFECT_INPUT` / `EVENT_NOT_APPLIED` / `LOCATOR_CHANNEL_MISMATCH`）与 `PROXY_INTERCEPTED` 可判；**没采到的那几类**才落 `unknown` + 「证据不足：缺少…」——这是**刻意的**（宁可明说证据不足，也不编一个看起来合理的维度）。`unknown` **不等于**「没问题」，只等于「现在判不了」。

> **验收口径（别混）**：`apps/api/src/__tests__/attribution-replay.test.ts` 的**手工 6 场景对照集**（4 可判 + 2 按纪律 `unknown`）证明的是「规则对这批证据形状可判」，**不等于**方案 §10 的「6 个真实 run 回放 ≥5 正确归因」——后者**未达成**（见 `docs/AUTONOMY_DELIVERY_P0.md` §6.1）。

## 19.3 证据门（结论 ↔ 机器证据）

把「下结论」变成一次**可机器校验的申报**：结论 × 证据类（E1–E4）× 可复现次数（≥3）。逐条自检用 `templates/evidence-gate.md`。

- 申报位置：`POST /api/v1/runs` 的 `options.evidenceGate = { conclusion, evidence[{kind, refs[], reproducibleRuns}], contrastMatrixRef?, stable?, mode? }`（`.strict()`）。
- 结论 6 类：`automationChannel` / `productDefect` / `testData` / `environment` / `unstable` / `unknown`。
- 证据 4 类：`crossChannelContrast`（E1）/ `productSideObservable`（E2）/ `singleVariableControl`（E3）/ `baselineDelta`（E4）；**人工对照不是证据类**。
- 匹配：`productDefect` 需 E1 **且** E2；`automationChannel` 需 E1；`testData` 需 E3；`environment` 需 E4；`unstable` 需 E3 或显式 `stable:false`。**只有 E1 必须给 `contrastMatrixRef`**（`CONTRAST_MATRIX_REF_REQUIRED` 只对 E1 生效）；E3 / E4 / `unstable` **不要求**通道矩阵（t48 / 评审 B1）。
- **E1 的方向按结论区分（t48 / 评审 B1，这条最容易写错）**：`productDefect` 的 E1 要「**全通道失败**」（矩阵里没有任何通道 `pass>0` 且 `verdict≠channel`）；`automationChannel` 的 E1 要「**存在可通过通道**」（`verdict='channel'`）。**两者方向相反，不是一律要求 `verdict=channel`。** 判错时的机器码：`EVIDENCE_MATRIX_HAS_PASSING_CHANNEL`（产品缺陷，却存在可通过通道 → 其实该报 `automationChannel`）、`EVIDENCE_MATRIX_NO_PASSING_CHANNEL`（通道问题，矩阵却全通道失败）。
- 两个判定时机：**建 run 前**只看申报自身（enforce → `422 EVIDENCE_GATE_UNMET`，`details[].path` = 规则码，**不建工作区、不占排队名额**）；**finalize** 再叠「结论 vs 运行结果」，enforce 违规把运行置 `error`（`run.error.code = EVIDENCE_GATE_UNMET`，结论不成立）。
- 档位：`mode` 缺省 `enforce`，可降 `warn`（放行但违规明细照样落库）。
- 回读：`run.evidenceGate {conclusion, mode, verdict, violations[], evidence[], contrastMatrixRef?, stable?}`；落库在 `diagnostics`，读取时摘出来，响应里不重复。
- **矩阵内容校验（t43 + t48，已不是「只验字符串」）**：`finalize` 时按 `contrastMatrixRef` **精确解析**出那一份矩阵再判方向。ref 写法：`matrix:<runId>` / `run:<runId>` / `case:<caseId>` / 裸 id（裸 id 先按 runId、再按 caseId；同名时 runId 优先）；空串或含非法字符 → 解析失败 → `EVIDENCE_MATRIX_REF_UNRESOLVED`；指向不存在或没产出过矩阵的运行**不会拿别的矩阵顶替**，同样报 `EVIDENCE_MATRIX_REF_UNRESOLVED`（`services/evidence-gate.ts:179-199`）。
  - 生产取矩阵两条路：`run:<runId>` → `getRunById(runId).contrastMatrix`（**不再看「最近 20 个 run」**）；`case:<caseId>` → 按 `requested_at` 倒序翻页取该用例最近一份带矩阵的运行（`services/runs.ts:782-813`）。
  - **矩阵完整性（t54 / 第二轮评审）**：方向判定之前先判完整性 —— ① `cells` 非空；② 覆盖**定位通道** role/dispatch/coord（与 `ATTRIBUTION_MATRIX_CHANNELS` 同源；networkWait 不算定位对照）；③ `matrix.repeat ≥ 3` 且每格实测 `pass+fail ≥ 3`（plan 原则 P3「三次一致」）。不满足 → **`EVIDENCE_MATRIX_INCOMPLETE`**，不进入「全通道失败 / 存在可通过通道」的方向判定。服务层同样拒绝 `cells: []`（`VALIDATION_FAILED`，不落空矩阵）。

## 19.4 升级门禁（同层第 3 次必须升级）

阶梯（`ESCALATION_CHANNELS`，顺序**只允许末尾追加**）：`role`（R1）→ `dispatch`（R2）→ `coord`（R3）→ `networkWait`（R4）。

- 预算：`options.escalation = { maxRounds?: 1..4（缺省 4）, maxAttemptsPerRound?: 1..5（缺省 3） }`。
  - 边界（R8，设计取舍）：额度按「该用例最近一次失败 run」的配置走。若运维**每次建 run 都显式**写 `maxAttemptsPerRound: 5`，同层上限会随之变成 4（受契约上限 5 约束）；这是运维显式设定的策略、会被记录在 run 里，**不是请求方单方面放宽**（单次请求调大不生效）。想固定为最严口径就别在 run 上写该字段，用缺省 3（同层上限 2）。
- 判定阈值 = `maxAttemptsPerRound - 1`（默认 2）：同层连续失败 2 次后，**第 3 次申请必须换通道**。
- 入口一：`POST /api/v1/runs/{runId}/escalations`，body `{ channel?, caseId? }`（`.strict()`；缺省通道 = 该 run 已登记的最后一条，再无则 `role`；缺省用例 = `run.caseId`）。
- 入口二（**同样受约束**）：`POST /api/v1/runs` **建 run / 重跑**也会被升级门禁拦 —— `runs.ts` 的 `assertEscalationRunnable()` 在预检之后、建工作区/落库之前，按快照里每个用例逐个判；**同用例同通道连续失败达 `maxAttemptsPerRound - 1` 次（缺省 2）**即 `409 HEAL_ESCALATION_REQUIRED`（`details`：`caseId` / `nextChannel` / `attemptsAtChannel` / `howToEscalate`），阶梯末端 `409 CHANNEL_EXHAUSTED`（`details` 带 `trail` / `channel:<档>` / `budget`）；**不占排队名额、不建工作区**。额度取「该用例最近一次失败 run」的 `options.escalation`（R5）——**请求体把 `maxAttemptsPerRound` 调大不给放额度**。
- 结果三态：
  - **201** 放行 → 返回 `escalationDecision`（`channel` / `round` / `nextChannel` / `attemptsAtChannel` / `maxAttemptsPerRound` / `remainingAttempts` / `escalation` / `note`），并在 `run.escalations[]` 追加一条 `{channel, round, result:'failed', runId, recordedAt, note}`。
  - **409 `HEAL_ESCALATION_REQUIRED`** → 该升级了：`details` 给 `nextChannel`（下一步通道）与 `attemptsAtChannel`（本层已连续失败几次）。
  - **409 `CHANNEL_EXHAUSTED`** → 阶梯末端仍连续失败：预算冻结，`details` 就是「通道诊断报告」（`channel:<档>` 逐档尝试/失败数 + `budget` + `nextAction`）。
- 计数口径：用**框架自持的 `run_item` 结果**（`outcome=unexpected` / `missing` 即失败），不读官方 last-run 缓存；换通道即断链、中间有一次不失败也断链。
- 前置：run 必须已终态（否则 `RUN_NOT_TERMINAL`）；套件运行需显式 `caseId`（否则 `VALIDATION_FAILED`）。
- **C1 升级控制器（t30 起）**：`POST /api/v1/runs/{runId}/escalate` → **202 + decision**（`fromChannel` / `nextChannel` / `round` / `dimension` / `signals` / `reason` / `missingEvidence` / `budget` / `report` / `nextAction` / `stopReason`）；`frozen` → `409 CHANNEL_EXHAUSTED`（details = 逐档 attempts/failed + budget + nextAction + missingEvidence）。**它不替你下产品结论**：`dimension=product` → `stopped(product_requires_evidence_gate)`，`missingEvidence` 列 E1 / E2 / reproducibleRuns≥3。
- **边界**：C1 只做「换通道 + 重跑 + 留痕」，阶梯走完仍失败就是 `CHANNEL_EXHAUSTED`。

## 19.5 通道矩阵（probe）：实探端点 + 常驻证据

| 事实 | 状态 |
|---|---|
| `POST /api/v1/runs/{runId}/probe` | **已实施**：body `{ repeat?: 1..5（缺省 3）, cells?: [{channel,input}] }`（`.strict()`；缺省四通道 role/dispatch/coord/networkWait） |
| `GET /api/v1/runs/{runId}/contrast-matrix` | **已实施**：有矩阵返回矩阵；没有则明确空态（`available=false` + 原因） |
| 矩阵形状 | `{ runId, caseId, generatedAt, repeat, cells[{channel,input,pass,fail,netRequests,notes?}], verdict, reasons[], tags? }` |
| `verdict` | `channel`（存在可通过通道）/ `unstable`（同格结果不一致）/ `noContrast`（全通道一致失败或不可比） |
| 常驻与幂等 | **已有矩阵就回放**（不重跑、不覆盖）：矩阵是常驻证据，重复触发不改历史结论；`tags` 带 probe 的矩阵不被保留策略清理 |
| 请求完整性（t58） | 请求本身不完整（`cells: []` / 缺 role·dispatch·coord / `repeat<3`）→ **当场 `422 VALIDATION_FAILED`**（`details[].path='probe'`），**不落库**（不写 matrix、不写 `control_profile`、执行器零调用）。判据与证据门同一套（`MATRIX_REQUIRED_CHANNELS` / `MATRIX_MIN_ATTEMPTS`，见 `evidence-gate.ts` 的 `probeRequestIssues`） |
| 补救（t58） | 矩阵不完整时**不能在同一 run 重跑 probe**（幂等回放只返回旧矩阵）；须**另建一个 run** 再跑 probe，ref 写 `matrix:<新 runId>`。当前**没有显式替换入口**（请求体 `.strict()` 只有 `repeat`/`cells`） |
| 不可用语义 | `PW_CONTRAST_PROBE=off` 或浏览器起不来 → **501**，**不写任何半成品矩阵**；运行中浏览器崩溃 → 丢弃整张矩阵并 501（绝不把挂掉伪装成「所有通道都失败」） |

**E1 可以直接由矩阵提供**：证据门的 `crossChannelContrast` 用该 run 的矩阵作 `refs`（`contrastMatrixRef` 写 `matrix:<runId>` 或 `run:<runId>`），不必再手工编表。**方向按结论读**：`productDefect` 要「全通道失败」（`verdict≠channel`）、`automationChannel` 要「存在可通过通道」（`verdict=channel`）—— 见 §19.3。矩阵不可用（`POST /probe` 返回 501）时**不要伪造 E1**，按「证据不足」处理。判读规则与 §19.2 的 `LOCATOR_CHANNEL_MISMATCH` / `TIMING_NOT_READY` 同源。

## 19.6 预检门禁（建 run 之前拦）

- 选项：`options.preflight = { mode?: 'off' | 'warn' | 'enforce' }`，**缺省 `enforce`**（`resolvePreflightMode()` 是唯一取值点）。
- 五条腿：`repo`（必需文件 + 被 `.gitignore` 吞掉的源码）/ `deps`（`node_modules`、锁文件）/ `browser`（binary × mode × proxy 矩阵）/ `auth`（`ready|expired|missing|skipped`）/ `dataset`（列是否齐）；腿状态 `pass|fail|warn|skip`，`verdict` = **任一腿 fail 即 fail**（`warn`/`skip` 不拉红）。
- **`browser` 腿缺省已启用（t37 起 opt-out）**：`PW_PREFLIGHT_BROWSER` 缺省开，只有显式 `off`/`0`/`false` 才关（拼错不会静默关）；`NODE_ENV=test` 且未显式开启时关闭（测试环境守卫，单测一律注入探针）。缺省矩阵两格：`chromium/headless/system` 与 `chromium/headless/direct`（不默认加 msedge）。
- **首次探测是 fire-and-forget**：当次建 run 拿不到结论 → 该腿 `warn`；后台按 `(binary/mode/proxy/origin)` 共享 60s 缓存，之后同 origin 的建 run 会拿到真结论（真失败 → `verdict=fail` → 422）。**「第一次 warn、之后能拦」是设计，不是永远不拦。**
- **`proxyMode` 已实现（预检侧）**：`runOptions.preflight.proxyMode = system|direct` 会真正改变 browser 腿探测档位——`direct` 时**只探 direct 档**，并在 fixHint 里写明「绕代理」；`system` 档失败时也会建议用 `direct` 重探做对照（案例 B 的诊断路径）。注意：**运行期** `use.proxy` 尚未消费该开关（代理问题目前只能靠预检拦下，不能靠开关把运行本身切直连）。
- 三种档位只决定「拦不拦」，**检查照跑**：
  - `enforce` + `verdict=fail` → `422 PREFLIGHT_FAILED`，`details[].path = preflight.<腿>`，`message` = 该腿中文修复指引；**不建 run、不占排队名额**。
  - `warn` / `off` → 放行，结论照样落库：`run.preflight` 可回读真实结论，`diagnostics.warnings` 留一条中文提示，`verdict=fail` 时写审计 `run.preflight-override`。
- **检查根来源必须留痕**：`rootSource` 三档 `config` > `env`（`PW_PREFLIGHT_REPO_ROOT`）> `auto`；非 `auto` 时多一条中文 `fixHint` 并写审计 `run.preflight-root` —— 否则就是「扫了另一个目录却报 pass」的静默绕行。
- **「没查过」≠「查过没问题」**：`repo.ignoredChecked=false`（git 不可用 / 非工作树 / 超时）时该腿最多 `warn`，并带中文原因。
- **两处刻意的 `warn`/`skip` 不要在报告里读成「通过」**：`browser` 腿缺省**真探**（opt-out），但**首次探测是 fire-and-forget** → 当次 `probed=false` → `warn`；后台 60s 缓存命中后同 origin 的后续建 run 才有真结论（真失败 → 422）。`auth` 腿由调用方传 `null` → `skip`（登录态门禁仍归 `AuthService` 与 `SKILL.md` §2 第 1 步的登录态预检）。合起来：这两条腿的 `warn`/`skip` 都**没有被证明**没问题。

## 19.7 常见误读（读到字段先按这张表校正）

| 你看到的 | 不成立的读法 | 正确读法 |
|---|---|---|
| 「覆盖率 100%」 | 以为「官方能力全都能用 steps 写」 | 先问是**归类率**还是**可声明化覆盖率**；两者都要报 |
| `run` 没有 `attribution` 字段 | 「没有归因问题」 | 没有失败项（或该 run 未产出归因），不是「通过」 |
| `attribution.dimension='unknown'` | 「产品/通道没问题」 | 证据不足，暂时判不了；`note` 里写着缺哪几类证据 |
| `run` 没有 `evidenceGate` | 「证据充分」 | 本次**没有申报结论**；框架不会自己产出结论 |
| `evidenceGate.mode='warn'` 放行 | 「证据门通过了」 | `verdict` 仍是 `fail`，只是没拦；违规明细已落库 |
| `run.escalations[]` 有记录 | 「已经升级成功」 | 只代表「该次失败已入账」；是否必须升级看 409 与 `nextChannel` |
| `run.preflight.verdict='pass'` | 「五条腿都没问题」 | 只代表没有红灯；`warn` / `skip` 的腿**没有被证明**没问题 |

## 19.8 复核入口（照抄可跑）

```bash
API=${PW_API_BASE:-http://127.0.0.1:8787}

# 双指标 + 对齐门禁（与 meta 同源）
curl -s "$API/api/v1/parity"
curl -s "$API/api/v1/meta"

# 归因 / 证据门 / 预检 / 升级轨迹（都在 run 本体上）
curl -s "$API/api/v1/runs/$RUN_ID"
curl -s "$API/api/v1/runs/$RUN_ID/items"

# 升级门禁：放行 → 201；该升级 → 409 HEAL_ESCALATION_REQUIRED；阶梯末端 → 409 CHANNEL_EXHAUSTED
curl -s -X POST "$API/api/v1/runs/$RUN_ID/escalations" -H 'content-type: application/json' -d '{}'

# 生成物一致性（两条都必须退出码 0）
cd pw-auto-framework
node scripts/gen-official-surface.mjs --check
node scripts/gen-parity-report.mjs --check
```

## 19.9 P1/P2 落地后的口径更新（t30 / t31 / t32 / t36 / t37 / t43 / t48 / t49）

- **N3 副作用断言（P1-1）**：steps 新增 `expectNetworkSideEffect`（等业务请求，官方 `waitForRequest` 收敛）与 `expectDomMutation`（可见文本变化，官方 `waitForFunction` 收敛）。归因里的 `NO_SIDE_EFFECT_INPUT` 从此可以**主动断言**，而不只是事后推断。
- **E1 方向（t48 / 评审 B1）**：证据门的通道矩阵方向**按结论区分** —— `productDefect` 要「全通道失败」、`automationChannel` 要「存在可通过通道」；`E3/E4/unstable` 不再被要求提供通道矩阵。详见 §19.3。
- **矩阵完整性（t54 / 第二轮评审）**：方向之前先判完整性 —— `cells` 非空、覆盖定位通道 role/dispatch/coord（与 `ATTRIBUTION_MATRIX_CHANNELS` 同源）、`repeat ≥ 3` 且每格 ≥3 次；不满足 → `EVIDENCE_MATRIX_INCOMPLETE`，**不进入方向判定**。空矩阵/单通道/只跑 networkWait 都不是「全通道失败」。
- **C1 时序（必须写清）**：t30 时矩阵缺失 → C1 `stopped(no_attribution)`（不据缺矩阵猜通道）；**t36 接入真实探针后**，C1 在矩阵缺失时会**先自己触发一次 probe**（`probe()` 幂等回放）再判；执行器不可用仍按 stopped 处理。
- **度量看板（#/metrics，P2 / t31；t49/t50 改口径）**：**自动闭环率**现在读只读端点 **`GET /api/v1/metrics`**（t49 后端 / t50 前端）——口径 = **用例链路、全库**，取数就是 `AUTO_CLOSE_RATE_SQL`（不写第二份 SQL）；响应含 `autoCloseRate{closedCases,failedCases,rate,note}` + `semantics{numerator,denominator,unit:'case',source:'AUTO_CLOSE_RATE_SQL',rateDefinition}` + `generatedAt`；`failedCases=0` → `rate=null`（**未采集，不编 0%**）。**其余三类**指标（产品结论误判率 / 同层循环违规率 / 通道矩阵复用率）仍是**前端窗口聚合**（最近 100/200/300 次运行），**窗口 ≠ 全库**。复核：`curl -s "$API/api/v1/metrics"`（`routes/metrics.ts:17-20`、`services/metrics.ts:54-86`、`escalation.ts:364-397`）。
- **控件能力档案（P2 / t32）**：矩阵落库后自动写回 `control_profiles`；`GET /api/v1/runs/{runId}/control-profile` 读回，无档案返回 200 + `available=false` + 中文原因（与「运行不存在」的 404 区分）；`source='manual'` 的条目**不被覆盖**。
