# API 契约（阶段一 P0 增补 + 阶段二 P1 增量）

> **权威来源**：`packages/contracts/src/*.ts` 的 zod schema 是唯一权威；本文只解释**语义、门禁口径与已知偏差**，字段形状以 schema 为准。
> **基线**：v2（P0 起点 HEAD `dad5e68`）。各轮都**只增不改**：新增字段全部可选，旧请求一个字都不用改；错误码只允许追加（当前 **66 项**，见 §8）。
> **关联文档**：方案见 [OPTIMIZATION_PLAN.md](OPTIMIZATION_PLAN.md)；逐文件交付见 [p0-delivery.md](p0-delivery.md) 与 [p1-delivery.md](p1-delivery.md)；验证取证见 [verification/p0-verification.md](verification/p0-verification.md) 与 [verification/p1-verification.md](verification/p1-verification.md)。

---

## 0. 兼容性纪律（四条，不可违反）

1. 新增字段一律可选/可空；**不**把输出类型收紧成必填（不用 zod `.default()`，缺省值只写在常量里供服务层单点取用）。
2. 对象一律 `.strict()`：新增键必须显式声明，配置错误返回 422，**不许静默穿透**。
3. 契约字段名与官方键名不同时，**映射只存在一处**：`packages/automation/src/runner/config.ts`。改字段必须同步改映射点。
4. **（P1 追加）传了不生效就拒收**：`selection.mode='grep'` 必须给 `grep`、其它模式不许带 `grep`；`since` 只属于 `changed`（且 `changed` 已改框架级语义，显式传就 422）；step 字段按**动作白名单**校验（见 §3.2）。

---

## 1. 运行选项增量（`runOptionsSchema`）

| 字段 | 取值 / 约束 | 缺省 | 语义 |
|---|---|---|---|
| `expect` | 见 §1.1 | `{}`（不覆盖官方） | 断言配置；**run 与 case 共用同一 schema**（`caseExpectConfigSchema`），容差口径只有一处 |
| `updateSnapshots` | `none` / `missing` / `all` | `none` | 官方 `--update-snapshots`；门禁见 §2 |
| `snapshotPathTemplate` | string 1..4096 | 不发射该键 | 官方 `snapshotPathTemplate`；缺省用官方默认布局 |
| `validate` | `{ resolveCheck?: boolean; locatorLint?: off\|warn\|error; diagnostics?: ValidateDiagnostic[] }` | `{ resolveCheck: true, locatorLint: 'warn', diagnostics: [] }` | 定位预检开关 + **定位 lint 档位**（§3.1） + 预检结论回填（§3） |
| `selection` | `{ mode: all\|lastFailed\|grep\|changed; grep?: string(1..512); since?: string(1..200) }` | 不发射 = `mode:'all'` | **P1 增量**：择跑。跨字段收紧；子集在 **api 侧**算完，**逐调用不透传给官方 CLI**（见 §10） |
| `flakyBudget` | `{ maxRate?: number(0..1); forbidRepeat?: boolean }` | 两项都不设 | **P1 增量**：flaky 预算门禁（显式 opt-in；不设时行为与 P0 完全一致，见 §12） |

### 1.1 `expect` 子结构（v3 从「只有 timeoutMs」扩到视觉/结构断言）

| 契约字段 | 约束 | 官方键（映射在 automation/runner/config.ts） |
|---|---|---|
| `timeoutMs` | int 100..120000 | 根级 `timeout` |
| `toHaveScreenshot.maxDiffPixels` | int 0..100000 | 同名 |
| `toHaveScreenshot.maxDiffPixelRatio` | 0..1 | 同名 |
| `toHaveScreenshot.threshold` | 0..1 | 同名 |
| `toHaveScreenshot.animations` | `disabled` / `allow` | 同名 |
| `toHaveScreenshot.caret` | `hide` / `initial` | 同名 |
| `toHaveScreenshot.scale` | `css` / `device` | 同名 |
| `toHaveScreenshot.stylePath` | string 1..4096 | 同名 |
| `toMatchAriaSnapshot.timeoutMs` | int 0..120000 | **官方键名是 `timeout`**（不是 timeoutMs） |

> 提醒：`toMatchAriaSnapshot` 只开放 `timeoutMs` 一个键；官方该对象没有其它可用键。改这个字段名必须同步改映射点，否则官方配置读不到。

---

## 2. 基线更新门禁（`updateSnapshots`）

| 项 | 实口径 |
|---|---|
| 校验点 | `RunService.create` **最前面**：`apps/api/src/services/baseline-gate.ts` 的 `assertSnapshotUpdateConfirmed(mode, confirm)` |
| 规则 | 非 `none` 且 `confirm !== true` → **`428 CONFIRM_REQUIRED`**，且**不落库、不建工作区、不写文件** |
| 「只在 accept 之后允许」 | **不是本门禁的独立前置**：由既有 NL 门禁承担（`assertNlGate` → `gateNl`：draft/generating/invalid → `422 NL_NOT_GENERATED`；stale → `409 NL_STALE`，`allowStaleNl` 可放行；无 NL 用例放行）。两处各判一次必然漂移，所以不重复判 |
| 确认后留痕 | `audit_log`：`run.baseline-update`（策略生效）与 `run.baseline-change`（逐文件变更）；台账见 §6 |
| 入库口径 | **框架不自动 commit**：基线文件只写进本次运行工作区 + 台账；人工复核三态清单后自行提交（防止「改基线蒙过缺陷」） |

---

## 3. validate 与定位预检（resolve-check）

**端点**：`POST /api/v1/cases/{caseId}/validate`（body 仍是 `.strict()`，只接 `datasetId`）

| 项 | 实口径 |
|---|---|
| 开关位置 | **query**：`?resolveCheck=false` / `0` / `off` 关闭；`true` / `1` / `on` 打开；缺省或其它值 → 用默认（**开**）。body 不参与该开关，避免破坏 body 契约 |
| 响应增量 | `diagnostics?: ValidateDiagnostic[]`（缺省 = 未做预检的旧行为），上限 200 条 |
| 诊断形状 | `{ stepIndex: int 0..200; stepOrigin: int\|null; kind; candidates?: [{locator, count, ref?}]; suggestion? }` |
| `kind` 语义 | `AMBIGUOUS_TARGET` 命中多个（count>1，strict mode 假失败根因）· `TARGET_NOT_FOUND` 一个都没命中 · `UNREACHED` 需前置步骤才能到达（**只标「未验证」，不算失败**） |
| 阻断规则 | run 创建时**消费落库的诊断**（不在建单时再起浏览器）：`AMBIGUOUS_TARGET` / `TARGET_NOT_FOUND` → **`422 VALIDATION_FAILED`**，`details[].path = steps[i]`，message 由 `summarizeDiagnostics()` 给出 |
| 诊断过期 | steps 指纹变化 → 诊断视为过期 → **不阻断**，只留 warning（不拿过期结论拦运行） |
| 探针不可用 | 浏览器起不来 → **不产诊断、不阻断**，只回 `RESOLVE_CHECK_UNAVAILABLE` 警告（绝不伪造通过/失败） |
| 探针数据源 | 官方 locator API（`locator.count()`）真实求解；**不走官方 MCP**：`browser_find` 只回人类可读文本、没有结构化命中数 |
| 环境开关 | `PW_RESOLVE_CHECK_BROWSER=0` 显式关闭探针 |
| 缓存 | 按 (systemId + 目标 URL + steps 指纹) 缓存，TTL 10 分钟；命中缓存不启浏览器；「无法静态解析」（null）**不计入 probed**、不写缓存 |

### 3.1 定位策略 lint（`case.locatorPolicy`，plan §4.14）

| 项 | 实口径 |
|---|---|
| 分工 | `resolve-check.ts` 解决「这条定位器现在命中几个」（动态 count 探测 → `diagnostics`）；`locator-lint.ts` 解决「这条定位器写法本身有多脆弱」（**纯静态**规则，不开页面、不执行 JS → `warnings`） |
| 策略来源 | 只从 `case.locatorPolicy` 取，缺省见 `CASE_LOCATOR_POLICY_DEFAULTS`：`maxNthChain=2`（0..8）、`maxCssDepth=4`（1..16）、`preferTestId=true`、`forbidBareText=false` |
| 档位来源 | 只从 `runOptions.validate.locatorLint` 取：`off` / `warn`（**缺省**）/ `error`；单点取值 `resolveLocatorLint()` |
| 告警码 | `LOCATOR_LINT_NTH_CHAIN` / `LOCATOR_LINT_CSS_DEPTH` / `LOCATOR_LINT_PREFER_TEST_ID` / `LOCATOR_LINT_BARE_TEXT`（与 `LOCATOR_LINT_RULES` 同名一一对应，便于反查哪条策略触发） |
| 位置 | `suggestion` 自带「文件:行」：NL 行号优先（`stepOrigin`），没有就退回 `steps[i]` 下标 —— **绝不猜行号** |
| 只报告、不改写 | lint **绝不修改 steps / 定位器**（自动改写等于替调用方改用例） |
| 口径细节 | nth 链长按 pipeline 里 `nth/first/last` 总数算，**嵌套目标**（filter.has / and / or / child / frame）内的链也算；CSS 深度统计顶层（圆括号/方括号之外）被组合器分隔的段数 |
| `error` 档位 | 与 `warn` 用同一批 finding，只是把结论升级为阻断（走 `VALIDATION_FAILED`），**不是另一套规则** |

### 3.2 step 字段校验（t25 CF3，`INVALID_STEP`）

`stepSchema` 是 `.strict()`，**未声明键**在形状层就被挡。语义层再按**动作白名单**拒收「键合法但该动作不用它」的字段：

- `allowed = { id, action, target } ∪ ACTION_META[action].fields ∪ { label, timeoutMs, strictMode }`；
- 凡「已在 step 上声明、但不在 allowed」→ `422 INVALID_STEP`，message 形如「第 N 步（clockResume）不接受 ms（该动作没有这个参数，传了不会生效）」；
- 例：`clockInstall+ms`、`clockResume+ms`、`click+value`、`click+targetTo`、`goto+width` 全部拒收；`dragTo.targetTo`、`screenshot.fullPage` 与通用 `label/timeoutMs/strictMode` 不受影响。

---

## 4. Run / RunItem 增量

| 字段 | 状态 | 语义 |
|---|---|---|
| `runItem.diagnosis` | ✅ 已接（P0） | 仅失败项出现：`{ category, evidence[], recommendations[] }`。`category` ∈ `STRICT_MODE_VIOLATION` / `ACTIONABILITY_INTERCEPTED` / `TIMEOUT_WAIT` / `NET_ERROR` / `ASSERTION_MISMATCH` / `NAVIGATION` / `AUTH` / `UNKNOWN`（规则都没命中才 UNKNOWN）。归因仍 `verdictBasis=computed`，非 LLM |
| `run.options.validate.diagnostics` | ✅ 已接（P0） | 预检结论随运行留痕（只读回填，调用方无法伪造阻断） |
| `run.shards[]` / `run.mergedPartial` | ✅ **已接（P1 §4.6）** | 分片明细（`current/total/blobPath/status`，status ∈ `pending/running/passed/failed/missing`）+「合并是否不完整」标记；合并失败/缺分片**只标 mergedPartial 不改判**（见 §11） |
| `run.options.selection` | ✅ **已接（P1 §4.5）** | 择跑**原样留档**（mode/grep/since）；子集由 api 算完，**不再透传给官方 CLI**（见 §10） |
| `run.options.flakyBudget` | ✅ **已接（P1 §4.8）** | flaky 预算；超限时 `run.error.code = FLAKY_BUDGET_EXCEEDED` —— 这是**运行级码**（`runErrorSchema.code` 是自由字符串），**不进** `ERROR_CODES`（见 §12） |
| `runItem.flakyBudgetViolation` | —（刻意不存在） | 预算结论是**运行级**的，明细见 `GET /runs/{id}/flaky-summary`；不在 item 上伪造逐项判定 |

---

## 5. 产物 kinds（只增不改）

| kind | contentType | 何时产出 |
|---|---|---|
| `evidence-bundle` | `application/zip` | **仅失败用例**：`evidence/case_<n>/evidence.zip`，内含 `aria.yml` + `console.txt` + `network.json` + `manifest.json` |
| `aria-failure` | `text/yaml` | 失败现场 aria 快照（机器可读，不用打开 trace） |
| `merged-html-report` | `text/html` | 分片 blob 经官方 `playwright merge-reports` 合并出的统一 HTML（P1 §4.6 已实现）。**合并失败/跳过时不登记**：本次（可能写了一半的）输出目录会被清掉，历史残留也不得冒充本次产物 |

成功用例**不**产出证据包（有专门测试锁定「零证据产物」）。contentType 单一来源 = `packages/contracts/src/artifact.ts` 的 `ARTIFACT_CONTENT_TYPES`（automation 与 api 都从这里取，不再各写一份）。

---

## 6. 基线变更台账：`GET /api/v1/runs/{runId}/baseline-changes`

> 为什么不并进 `Run`：`runSchema` 是 `.strict()` 且不含该字段；台账以**独立只读端点**暴露，避免污染 Run 资源形状。

**响应**：`200 { runId, items: RunBaselineChange[] }`（一次返回该运行全部台账行，**没有分页与 total**）

| 字段 | 约束 | 说明 |
|---|---|---|
| `runId` | 资源 id | |
| `caseId` | 资源 id \| null | 套件/系统级变更可能无归属用例 |
| `path` | 非空 ≤2048 | 相对运行工作区的 POSIX 路径（已剥掉 `case-N/` 前缀） |
| `change` | `added` \| `updated` \| `removed` | 见 §6.1「三态真实语义」 |
| `sha256` | 64 位小写十六进制 | 变更**后**内容的摘要（removed 为删除前摘要） |
| `sizeBytes` | 非负整数 | |
| `mode` | `none` \| `missing` \| `all` | 本次运行请求的 `updateSnapshots`（缺省 `none`） |
| `createdAt` | UTC ISO-8601（毫秒） | |

### 6.1 三态真实语义（以 t23 实现为准，不是「看到什么就记什么」）

| 态 | 什么时候出现 | 备注 |
|---|---|---|
| `added` | 本次工作区扫到某基线文件，而台账里**没有**该路径的上一版 | 「删了又加」也落 added（见下方 tombstone 口径） |
| `updated` | 有上一版且 **sha256 不同** | 只改 mtime 不算变更 |
| （不落台账） | 内容 sha256 相同 | **不是第四态**：无变更就没有记录（旧实现每跑一次都加一条 added，已修） |
| `removed` | **仅当三条件同时成立**：① `updateSnapshots='all'` ②未分片（`shard` 为空）③本用例本次**全部 expected** 且确有产出项 | 刻意收窄：每次运行都是**全新工作区**，「这次没生成」≠「历史基线被删」。missing 模式、分片、用例失败时**一律不记 removed**（有反例测试） |

**「上一版」从哪来**：磁盘上没有历史基线（每次运行全新工作区），所以由**台账自身**重建 —— 按 `(caseId, 去前缀路径)` 取最新一条记录（`ORDER BY id DESC`）。若最新一条是 `removed`，该路径视为「已不存在」，**不回退**到更早的 `added`（否则「删了又加」会被误判成 unchanged，实测踩过）。

---

## 7. 契约字段 ↔ 实现状态偏差（必读）

> 纪律：**字段已落但实现未接**的项，api 一律**静默忽略**（不报错、不伪造效果）。不要以为「请求里写了就生效」。
> P1 收口后 P0 的 B1~B6 已全部结清（见 p1-delivery.md 的结清对照）；下表 B-* 是**当前仍然成立**的口径差异，N-* 是**本轮新登记**的同族不一致（不是隐瞒，是明确登记）。

| # | 字段 / 能力 | 现状 | 影响 |
|---|---|---|---|
| B5 | §4.4「逐文件登记新增/变更/删除」 | **removed 刻意收窄**（见 §6.1） | 部分真实删除查不到，换取不误报 |
| B7 | `case.structureBaseline` | ✅ 已接（P1 §4.9）：只消费**存在且未过期**的事实；取不到时把**可读理由**进运行诊断（不静默跳过） | 「开了却没生效」变成可查，而不是假象 |
| B8 | `runOptions.selection.mode='changed'` | ✅ 已接，但**语义已替换**：框架级**用例快照**比较，不是官方文件级 | 见 §10.2「用例级 vs 官方文件级」；t4 的 changed 用例属**语义替换**而非删测试 |
| N1 | `NOT_A_GIT_WORKTREE`（§8） | **错误码与文案保留，api 已无构造点** | changed 改框架级语义后不再需要它；只在「批模式恢复官方 git 语义」时才会重新产生。契约与测试仍锁定该码（66 项计数 + 文案须提示可退回 lastFailed） |
| N2 | Fact Base 的 `FactView` / `PutFactResult` | **api-local 形状**（`services/facts.ts` 导出），未进 `packages/contracts` | 前端要按 api 形状写分支；契约同步列为后续项（p1-delivery 遗留项 L1） |
| N3 | `superseded.reason = CONTENT_CHANGED` | **api-local 取值**（与 `DOM_SIGNATURE_CHANGED` 并列） | 前端需按取值分支；不是 `ERROR_CODES` 里的码 |
| N4 | `elementScreenshot.fullPage` | **声明但忽略**（动作元数据有该字段，运行时不用） | 传了不生效；与 §3.2 的「传了不生效就拒」纪律不一致，登记待统一（L2） |
| N5 | `screenshot.target` | **被忽略**（截图整页，不按 target 裁剪） | 同上，同族不一致 |
| N6 | `apps/web/src/lib/steps.ts` | **独立校验一份**（与 contracts 的动作白名单并行） | 两套口径存在漂移风险，登记待收敛（L3） |

---

## 8. 错误码目录（`ERROR_CODES`，66 项）

> 纪律：**只允许追加，禁止改名/删除**（下游按名字断言）。`ERROR_HTTP_STATUS` 必须与 `ERROR_CODES` **一一对应**：单测锁定 `ERROR_CODES.length === 66` 且 `Object.keys(ERROR_HTTP_STATUS).sort() === [...ERROR_CODES].sort()`。

| 错误码 | HTTP | 触发 |
|---|---|---|
| `INVALID_JSON` | 400 | 请求体不是合法 JSON |
| `INVALID_PATH` | 400 | 路径参数/查询串形状非法 |
| `PATH_FORBIDDEN` | 403 | 路径越界或越权访问受控目录 |
| `CAPABILITY_DISABLED` | 403 | 能力被显式关闭（如 MCP 抓取、unsafe 工具） |
| `NOT_FOUND` | 404 | 通用资源不存在 |
| `METHOD_NOT_ALLOWED` | 405 | 方法不支持 |
| `PAYLOAD_TOO_LARGE` | 413 | 请求体超限 |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Content-Type 不支持 |
| `VERSION_CONFLICT` | 409 | `If-Match` 版本冲突（乐观锁） |
| `IDEMPOTENCY_CONFLICT` | 409 | 幂等键命中但载荷不同 |
| `BASELINE_SCOPE_MISMATCH` | 409 | 基线与被测对象作用域不一致 |
| `COMPARISON_SCOPE_MISMATCH` | 409 | 对比双方作用域不一致 |
| `SESSION_NOT_READY` | 409 | 会话尚未就绪 |
| `CONFIRM_REQUIRED` | 428 | 危险动作未确认（含 `updateSnapshots` 非 none） |
| `VALIDATION_FAILED` | 422 | 校验失败（含阻断性预检诊断、择跑无子集） |
| `INVALID_STEP` | 422 | step 形状/字段/动作白名单不合法（§3.2） |
| `UNKNOWN_COLUMN` | 422 | 引用了数据集不存在的列 |
| `INVALID_DATASET` | 422 | 数据集定义非法 |
| `EMPTY_DATASET` | 422 | 数据集没有可用行 |
| `ROW_LIMIT_EXCEEDED` | 422 | 行数超限 |
| `ROW_TOO_LARGE` | 422 | 单行数据超限 |
| `UNKNOWN_CASE` | 422 | 引用不存在的用例（含套件成员） |
| `RUN_NOT_TERMINAL` | 422 | 运行未终态，动作不适用 |
| `TOO_MANY_RUNS` | 429 | 排队/并发超限 |
| `TOO_MANY_MCP_SESSIONS` | 429 | MCP 会话超限 |
| `NOT_IMPLEMENTED` | 501 | 显式未实现 |
| `SUBPROCESS_ERROR` | 502 | 子进程失败 |
| `ENGINE_ERROR` | 502 | 引擎（官方 CLI）失败 |
| `TOOL_TIMEOUT` | 504 | 工具超时 |
| `RUN_TIMEOUT` | 504 | 运行超时 |
| `RUN_INTERRUPTED` | 502 | 运行被中断 |
| `INTERNAL_ERROR` | 500 | 兜底内部错误 |
| `NL_NOT_GENERATED` | 422 | NL 未生成/生成中/生成失败 |
| `NL_STALE` | 409 | NL 已改但未重新生成 |
| `NL_GENERATION_CONFLICT` | 409 | 生成任务状态冲突 |
| `NL_GENERATION_TIMEOUT` | 504 | 生成任务超时 |
| `NL_SUBMIT_INVALID` | 422 | 提交的生成结果非法 |
| `NL_RULE_FALLBACK_DISABLED` | 403 | 规则兜底被关闭 |
| `HARNESS_NOT_SUPPORTED` | 422 | harness 不支持 |
| `SYSTEM_NOT_FOUND` | 404 | 被测系统不存在 |
| `SYSTEM_AMBIGUOUS` | 422 | 被测系统无法唯一确定 |
| `AUTH_PROFILE_NOT_FOUND` | 404 | 登录态档案不存在 |
| `AUTH_PROFILE_UNAVAILABLE` | 409 | 登录态档案不可用 |
| `AUTH_PROFILE_EXPIRED` | 422 | 登录态档案过期 |
| `AUTH_PROFILE_INVALID` | 422 | 登录态档案内容非法 |
| `AUTH_PROFILE_IN_USE` | 409 | 档案被引用，删除冲突 |
| `AUTH_CAPTURE_FAILED` | 502 | 登录态抓取失败 |
| `AUTH_SETUP_FAILED` | 502 | setup 策略执行失败 |
| `AUTH_EXPIRED_AT_RUNTIME` | 409 | 运行期发现登录态过期 |
| `AUTH_SELF_HEAL_FAILED` | 502 | 登录态自愈失败 |
| `SEMANTIC_NOT_FOUND` | 404 | 业务语义不存在 |
| `SEMANTIC_CYCLE` | 422 | 语义引用成环 |
| `SEMANTIC_DEPTH_EXCEEDED` | 422 | 语义展开超深 |
| `SEMANTIC_PARAM_MISSING` | 422 | 语义必填参数缺失 |
| `SEMANTIC_EXPANSION_LIMIT` | 422 | 语义展开步数超限 |
| `SEMANTIC_IN_USE` | 409 | 语义仍被引用 |
| `SERIAL_CONFLICT` | 422 | serial 用例与 `retries/workers/repeatEach` 冲突（含用例级 `config.*`） |
| `NOT_A_GIT_WORKTREE` | 422 | 规格目录不在 git 工作树内 → 官方 `--only-changed` 不可用（**P1 追加，api 当前无构造点**，见 §8.1） |
| `EVIDENCE_GATE_UNMET` | 422 | 结论与机器证据不匹配（证据门 E1–E4 未满足） |
| `HEAL_ESCALATION_REQUIRED` | 409 | 同断言同通道连续失败，必须升通道 |
| `CHANNEL_EXHAUSTED` | 409 | 通道阶梯到末端仍失败，预算冻结 |
| `PREFLIGHT_FAILED` | 422 | 预检红灯（环境/装配前提不满足，未创建 run） |
| `PARITY_EQUIVALENCE_INVALID` | 422 | 对齐门禁未通过（归类率/可声明化覆盖率） |
| `AUTH_SESSION_SEED_INVALID` | 422 | sessionStorage 侧路种子损坏/超限/非法 origin：upload 入口拒绝；运行与状态场景降级为带码前缀的告警文本（不阻断） |
| `AUTH_SESSION_STORAGE_EMPTY` | 409（占位，从不产生响应） | 采集成功但没有任何 sessionStorage 项（warning 级，只作告警前缀） |
| `AUTH_SESSION_ORIGIN_MISMATCH` | 409（占位，从不产生响应） | 种子 origins 与被测系统域名无交集（不注入；warning 级，只作告警前缀） |

### 8.1 P1 新增：`NOT_A_GIT_WORKTREE`

| 项 | 实口径 |
|---|---|
| 语义 | `selection.mode='changed'` 的**原始设计**要求规格目录在 git 仓库内，否则官方 `--only-changed` 无意义 |
| 文案 | 固定常量 `NOT_A_GIT_WORKTREE_MESSAGE`（在 contracts 里）：必须写出「可退回 `lastFailed`」这条出路，否则用户只看到报错没有出路（单测锁定文案含 `lastFailed` / `git` / `--only-changed`） |
| 现状 | **保留但 api 已无构造点**：t27 把 changed 改为**框架级用例快照语义**（不依赖 git），所以不再产生此码。它留在 `ERROR_CODES` 末尾，供「批模式恢复官方 git 语义」时使用 |

---

## 9. 官方映射速查

| 框架能力 | 官方承载 |
|---|---|
| `expect.*` | `testConfig.expect`（`expect.timeoutMs` → 根级 `timeout`；`toMatchAriaSnapshot.timeoutMs` → `timeout`） |
| `updateSnapshots` | `testConfig.updateSnapshots` / `--update-snapshots` |
| `snapshotPathTemplate` | `testConfig.snapshotPathTemplate` |
| 证据包 | `testInfo.attach`（fixture 由框架注入，不是用户代码） |
| apiRequest 动作 | `request.fetch()`（官方 `request` fixture，应用 `storageState`） |
| clock 动作族 | `page.clock.install / setFixedTime / fastForward / runFor / pauseAt / resume` |
| 分片 blob | `reporter: 'blob'` + `playwright merge-reports`（**合并编排在 api**，见 §11） |
| 结构基线 | 官方 `toMatchAriaSnapshot`（由 `case.structureBaseline` + Fact Base 生成期望值） |

---

## 10. P1 增量：择跑（`selection`，plan §4.5）

### 10.1 四种模式与落地位置

| mode | 子集怎么算 | 在哪算 | 边界（全部显式，不静默） |
|---|---|---|---|
| `all`（缺省） | 子集 = 全部 | — | 不发射任何择跑参数，行为与 P0 一致 |
| `lastFailed` | 取**同目标最近一次已结束运行**（passed/failed/error/cancelled）的失败项；失败项带 `rowIndex` 时做**行级**子集，不带则整个用例跑 | **api**（读框架 SQLite 的 `run_items`） | 没有历史运行 → `422`；上次全绿（0 失败项）→ `422`「没有可执行子集」 |
| `grep` | 按**用例名 + tags** 正则预筛 | **api**（逐用例调引擎，api 筛完即可） | 表达式非法 → 422；命中 0 个 → `422`（不静默跑全量） |
| `changed` | 比较每个用例的**执行相关快照指纹**与基准运行 | **api**（见 §10.2） | 无基准运行 → 422；全部快照一致 → `422`「没有可执行子集」；显式传 `since` → `422`（框架级语义用不上 since） |

**lastFailed 不依赖官方缓存**：官方「last run」缓存文件跨机器/跨工作区即失效；本框架直接读自己的 SQLite（`run_items.outcome='unexpected'`），所以换机器、换工作区、清缓存都不影响。这是刻意的设计选择，不是实现偷懒。

**grep 不透传官方 `--grep`**：本框架是**逐用例**调引擎（一个用例一个 spec 文件），官方 `--grep` 只匹配测试标题 —— 再把 `selection` 透传给引擎会**二次过滤**：tag-only 命中（`@smoke`）与带锚点的表达式（`^登录流程$`）会在引擎里被筛成 0 项 → `ENGINE_ERROR`。所以 `buildEngineOptions` **不发射 `selection` 键**，`run.options.selection` 仍原样留档供审计。

### 10.2 `changed`：用例级 vs 官方文件级（必须分清）

| 维度 | 官方 `--only-changed` | 本框架 `selection.mode='changed'` |
|---|---|---|
| 判据 | **git 变更文件** → 反查哪些测试文件变了 | **用例执行相关快照的 sha256** |
| 粒度 | **文件** | **用例** |
| 依赖 | 需要 git 仓库 + 规格目录在工作树内 | **完全不依赖 git** |
| 快照含什么 | — | `mode / steps / code / tags / config / dataset(列与行) / semantics / structureBaseline`；**刻意不含 `name`/`description`**（改名不改变执行行为，算进去只会产生无意义的变化子集） |
| 「新增用例」 | 文件新增即视为变化 | 上次运行里**没有该用例** → 视为变化 |
| 基准 | git 引用（`since`） | **同目标最近一次终态运行**；不支持 `since`（传了就 422） |
| 内部 spec 位置 | 会看到 `<dataDir>/runs`（通常被 `.gitignore`）→ 选 0 项 | 不受影响 |

> 为什么必须换语义：旧实现把判据根设在 spec 目录，而该目录在 `.gitignore` 里 —— 官方 `--only-changed` 面对未跟踪文件时要么选 0 用例、要么全量，功能等于**不成立**，最坏情况是「0 用例静默通过」。所以 t27 把 t4 的用例**语义替换**（不是删测试）。

### 10.3 留档与可解释性

- 每条择跑都产 `notes`，写进 `run.diagnostics.warnings`：报告上必须能直接看出「这次只跑了一半」，不允许把子集运行伪装成全量绿。
- `notes` 里同时写明**与官方 `--only-changed` 的差异**（官方按 git 文件、本框架按用例快照），避免下游误读。
- 空子集**不静默降级成全量**：宁可 422 说清「没得跑」，也不偷偷跑全量（那是最贵的欺骗）。

---

## 11. P1 增量：分片汇总（blob + merge-reports，plan §4.6）

| 项 | 实口径 |
|---|---|
| 分片位置 | **api 层切成员**：每用例/每行一次引擎调用 ⇒ 逐调用**不传官方 `--shard`**；官方 shard 只用于（未启用的）批模式 |
| 一批的判定 | `batch` = 同 target + 同 `shard.total` + `current` 覆盖 `1..total` |
| blob 目录 | 用**子集内序号**（各分片自己写自己的 blob 目录） |
| 合并时机 | api 批收口后，在**收口片终态之前同步**执行 `mergeShardBlobDirs`（不异步、不延后） |
| 合并产物 | `<workspace>/merged-report/index.html` → 产物 kind `merged-html-report` |
| 失败语义 | 缺分片 / 合并失败 / 未解析到 CLI → **只标 `mergedPartial=true` + 可读 warning，不改判各分片 run 的状态**（分片自己的 json 才是结果来源） |
| 输出目录纪律 | 只允许清理「不存在 / 空 / 归本框架所有（批模式的 `<workspace>/merged-report`，或自己 `mkdtemp` 的临时目录）」三类目录；非空且非框架自有的目录**拒绝递归删除**并回 partial + reason（绝不 `rm -rf` 用户目录） |
| 残留纪律 | **失败/跳过必须清理本次输出目录**：否则上一轮残留的 `index.html` 会被识别成 `merged-html-report` 假产物 |
| 官方 CLI 口径 | `playwright merge-reports` **只接受单个目录位置参数**，且必须 `--config` 传 reporter=`html` 的配置；这两点是硬约束（踩过） |

---

## 12. P1 增量：flaky 台账与预算（plan §4.8）

### 12.1 三个口径（别混）

| 口径 | 看什么 | 谁负责 |
|---|---|---|
| **台账** | 以官方 JSON 的 `status=flaky` 为源（`run_items.outcome='flaky'`），按用例 / 按步骤聚合近 N 次 run | `GET /runs/{runId}/flaky-summary`、`GET /cases/{caseId}/flaky-history` |
| **预算** | `flakyBudget{maxRate, forbidRepeat}` 显式 opt-in 门禁 | `services/flaky.ts` 的 `evaluateFlakyBudget` |
| **failOnFlaky** | 既有语义**一字不改**（看「本次有没有 flaky」） | 运行收口逻辑 |

### 12.2 判定口径（t28 落定）

| 项 | 口径 |
|---|---|
| 率的分母 | **本次 decide 的项数**（`expected+unexpected+flaky+skipped`），不是只数失败项 —— 否则 1 个 flaky 在 3 个用例与 300 个用例里都是 33%，失去意义 |
| `forbidRepeat` | **同一用例在它上次出现时也 flaky**（逐用例回溯「该用例最近一次出现的终态运行是否 flaky」），**不是**「同目标上一次 run 里有 flaky 项」 |
| 分片批 | 回溯时排除「本次 + 同批兄弟分片」（同一批不该互相当基准）—— 否则分片下 `repeats` 恒空，`forbidRepeat` 形同虚设 |
| 超限后果 | 运行判 **failed**，`run.error.code = FLAKY_BUDGET_EXCEEDED`，`error.detail.reasons` 带全部判据 |
| summary 与门禁**同源** | run 已被判 `FLAKY_BUDGET_EXCEEDED` → summary **直接复述门禁当时的结论**（`reasons` 与 `run.error.message` 去前缀后逐字一致）；否则用**同一个** `evaluateFlakyBudget` 实时判定。事后重算会随新 run 漂移，详情页就会「说没超预算但 status=failed」 |
| 字面量单点 | `FLAKY_BUDGET_EXCEEDED` 只在 `services/flaky.ts` 导出（`FLAKY_BUDGET_EXCEEDED_CODE`），门禁写它、summary 读它 |
| 榜排序 | `flakyRate desc → flakyItems desc → caseId asc`（榜要可复现，不许依赖 SQL 返回顺序） |
| 窗口 | `?window=N`，缺省 10、上限 50 |

---

## 13. P1 增量：事实基线 Fact Base（plan §4.9）

**端点**：`PUT /api/v1/systems/{systemId}/facts`、`GET /api/v1/systems/{systemId}/facts[?url=…]`、`GET /api/v1/systems/{systemId}/facts/history[?url=…]`

| 项 | 实口径 |
|---|---|
| 内容 | `{ url, ariaSnapshot, keyLocators[], domSignature, capturedAt }`（`domSignature` 不给时按 `ariaSnapshot` 派生：同一份快照 → 同一指纹，可复现） |
| 双写 | DB 是索引（可查询/可比），文件是证据（`<dataDir>/facts/`，`.yml` 人读 + `.json` 元数据）；**写盘失败不阻断落库，但绝不谎报「写了」**（`file: null`） |
| 过期依据 | **只有两条**：① TTL（缺省 7 天，`PW_FACT_TTL_DAYS`，0..365，0 = 永不过期仅调试）；② `domSignature` 变化。**不因为「最近没用过」判过期** |
| `capturedAt` | **拒绝 now + 5 分钟之后**的时间（`422`，且**不写入**）：未来时间会让 age 夹成 0 → 永远不 stale |
| history 何时写 | 指纹变 → `DOM_SIGNATURE_CHANGED`；**指纹没变但内容变了 → `CONTENT_CHANGED`**（调用方显式给同一指纹时，内容变化不能把旧快照静默覆盖）；两者都把旧快照写进 history 并回填 `superseded` |
| 同内容重写 | 内容与指纹都没变 → **只刷新 `capturedAt`**（等同「又确认了一次」），**不产生 history**（不制造假变更） |
| 读不到 | 直接 404 / 空列表，不拿「最像的那条」糊过去 |
| 消费方 | `case.structureBaseline=true` → 优先复用未过期事实生成 `toMatchAriaSnapshot` 期望值；取不到时把**可读理由**写进运行诊断 |

---

## 14. P1 增量：page.clock 动作族（plan §4.10）

| 动作 | 字段 | 官方承载 |
|---|---|---|
| `clockInstall` | `isoTime?`（ISO-8601，带 `Z` 或 `±HH:MM`；缺省=装好后从当前时间开始走）、`fixed?`（`true`=时间冻结在 `isoTime`，此时 `isoTime` **必填**） | `page.clock.install({ time })` / `page.clock.setFixedTime(time)` |
| `clockFastForward` | `ms`（必填，0..`CLOCK_MAX_MS` = 365 天） | `page.clock.fastForward(ms)` |
| `clockRunFor` | `ms`（必填，同上；**推进并触发**期间到点的定时器） | `page.clock.runFor(ms)` |
| `clockPauseAt` | `isoTime`（必填） | `page.clock.pauseAt(time)` |
| `clockResume` | 无参数 | `page.clock.resume()` |

**参数纪律（结构性，不是约定）**：

- 只接受 **ISO 时间字符串**或 **毫秒数字**，**不接受函数** —— 官方收 `Date` / `() => Date` 的那部分 API 刻意不开放（否则等于给用例开代码后门）。
- `ms` 只收数字，不收 `"30:00"` 这类字符串时长。
- 时间字符串做**日期真实性**校验（含闰年）：`0000-02-29` 合法（0000 能被 400 整除）、`1900-02-29` 与 `0100-02-29` 非法、`0000-02-30` 非法 —— 不能靠 `Date.UTC` 的两位年映射（会把 0..99 年拽到 1900+）。
- 每个动作只接受自己的字段：`clockResume` 传 `ms` → `422 INVALID_STEP`（见 §3.2）。
- 与 `page.clock` 的绑定是**用例内**的：装好时钟后，本用例后续所有步骤都在仿真时间里跑；跨用例不共享。

---

## 15. 变更速查（P0 + P1 汇总）

| 层 | 变更 | 兼容性 |
|---|---|---|
| `runOptionsSchema` | P0：`updateSnapshots`、`snapshotPathTemplate`、`expect` 扩展；P1：`selection`、`flakyBudget`、`validate.locatorLint` | 全部可选，旧请求零改动 |
| `caseSchema` | `serial`、`locatorPolicy`、`structureBaseline` | 可选 |
| `STEP_ACTIONS` | `clockInstall/clockFastForward/clockRunFor/clockPauseAt/clockResume`（动作表 **78** 项） | 新增动作；parity 报表已重算 |
| `artifact` kinds | `evidence-bundle`、`merged-html-report`、`aria-failure` | 只增不改 |
| `run` / `runItem` | `diagnosis`、`run.shards[]`、`run.mergedPartial` | 只增不改 |
| `ERROR_CODES` | 56 → **66**（`SERIAL_CONFLICT`、`NOT_A_GIT_WORKTREE`、P0-3/P0-4/P1-3/P0-5 五项、sessionStorage 三项） | 只追加，禁改名 |

> parity 门禁提醒：新增动作必须同步 `packages/contracts/src/parity.ts` 显式映射，否则 `gen-parity-report.mjs --check` 会以退出码 1 拦住（这是好事）。

---

## 16. v5 增量：sessionStorage 侧路种子（P1 + P2）

> 设计：[DESIGN_SESSION_STORAGE_AUTH.md](DESIGN_SESSION_STORAGE_AUTH.md)；实施契约：[SESSION_STORAGE_AUTH_CONTRACT.md](SESSION_STORAGE_AUTH_CONTRACT.md)；
> 运维口径与限制：[AUTH.md §13](AUTH.md)。**全部只增可选字段**，旧档案/旧请求/旧响应零改动；`value` 只存在于 sidecar 文件里，API 只回元数据。

### 16.1 字段增量

| 资源 / Schema | 新增字段 | 说明 |
|---|---|---|
| `authProfileSummary`（`GET /auth/profiles`、`/auth/profiles/{id}`、上传/抓取响应） | `hasSessionStorage?: boolean`、`sessionStorageOrigins?: string[]`、`sessionStorageBytes?: number`、`sessionStorageCapturedAt?: string \| null` | 服务端恒填；`cli`/`mcp` 来源固定 `false/[]/0/null`。旧档案（无新列）读出同为默认值 |
| `authSettings` / `putAuthSettingsRequest`（`GET/PUT /systems/{id}/auth`） | `injectSessionStorage?: 'auto' \| 'off'` | 默认 `auto`；`off` = 该系统业务 run 一律不注入（仍采集/展示）。全局总闸 `PW_AUTH_SESSION_STORAGE=0` |
| `authStatusResponse`（`GET /auth/status?systemId=`） | `sessionStorage?: { present: boolean; origins: string[]; capturedAt: string \| null } \| null`、`sessionStorageNotice?: string \| null` | 只补元数据，**不改变 `status` 状态机**（仍只看 storageState / 档案 `expiresAt`）；notice ≤500 字，承载 `AUTH_SESSION_*` 降级文案 |
| `uploadAuthProfileRequest`（`POST /auth/profiles`） | `sessionStorage?: { format?, capturedAt?, origins }` | 可选；**不接受 `source`**（服务端强制 `upload`）；非法 → 422 `AUTH_SESSION_SEED_INVALID` |
| `runAuthSnapshot`（`Run.auth` / `Run.authCases[].plan`） | `sessionStorageInjected?: boolean` | 本次运行是否真的把 sidecar 交给了引擎（落 `runs.session_storage_injected`；`NULL` = 未记录） |
| `verifyAuthProfileResponse`（`POST /auth/profiles/{id}/verify`） | `sessionSeedApplied?: boolean` | 校验时是否成功注册了 seed init script |

### 16.2 侧路种子文件（不是 API 资源）

路径由 `statePath` 派生（`sessionSeedPathFor`）：去掉尾部 `.json` 再拼 `.session.json`，与 storageState 同目录同基名。
结构 `{ format: 'pw-auto-session-storage/1', capturedAt, source: 'setup'|'cdp'|'upload', origins: [{ origin, items: [{ name, value }] }] }`；
上限：文件 ≤ 1 MiB、origins ≤ 50、每 origin items ≤ 200、`name` ≤ 256、`value` ≤ 65536（64 KiB；t11 由 8192 提升，见 `docs/SESSION_STORAGE_AUTH_CONTRACT.md` §9-D17）、origin 必须可归一为 http/https 源。

### 16.3 新增错误码（3 项，总数 63 → 66）

见 §8 表末三行：`AUTH_SESSION_SEED_INVALID`(422，upload 阻断)、`AUTH_SESSION_STORAGE_EMPTY` / `AUTH_SESSION_ORIGIN_MISMATCH`（warning 级，只作告警前缀，从不抛 `AppError`）。
