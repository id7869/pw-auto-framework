# API 速查（pw-auto-framework v1）

- Base：`http://127.0.0.1:8787`（`PW_PORT`/`PW_API_BASE` 可改）；仅本机、无鉴权，**不要**暴露公网。
- 成功信封：`{ "data": ... }`；分页：`{ "data": { "items": [], "nextCursor": null, "hasMore": false } }`。
- 错误信封：`{ "error": { "code": "NL_STALE", "message": "中文", "details": [...], "requestId": "..." } }`。
- 所有请求 `content-type: application/json`；UTF-8。
- 时间 UTC ISO-8601；`itemKey`：无数据集=`caseId`，有数据集=`caseId#row:N`。

## 0. 登录态（v4）

登录态端点、三策略、抓取与失败处置见 `references/auth-profiles.md`（实现口径与未实现项见仓库 `docs/AUTH.md`）。
速记：`GET /api/v1/systems` · `GET|PUT /api/v1/systems/{id}/auth` · `GET /api/v1/auth/status?systemId=` · `GET|POST /api/v1/auth/profiles` · `POST /api/v1/auth/profiles/capture` · `GET|DELETE /api/v1/auth/profiles/{id}`。
## 1. 预检

```bash
curl -s $API/api/health
curl -s $API/api/v1/meta
curl -s $API/api/v1/agents/harnesses
```

`meta.versions` 关键字段：`playwright`（1.65.0）、`playwrightSource`（必须 `cli`）、`playwrightVersionError`（fallback 时非空）、`playwrightCliPath`。
`harnesses.items[]` 恰 3 项：`entry/label/officialLoop/requiresMcp/skillPaths/notes`；deepseek 的 `officialLoop` 为 `null`，全部 `requiresMcp:false`。

## 2. 用例与 NL

| 方法/路径 | 说明 |
|---|---|
| `POST /api/v1/cases` | `{name, description?, mode:"steps", steps:[], tags?, nl?:{text}}` → `201 Case` |
| `GET /api/v1/cases/{caseId}` | 返回完整 `Case`（含可选 `nl`/`stepOrigin`） |
| `PATCH /api/v1/cases/{caseId}` | 只改 name/description/mode/steps/code/tags/status；**不接受 nl/stepOrigin** |
| `GET /api/v1/cases/{caseId}/nl` | `200 NlSource` 或 `404` |
| `PUT /api/v1/cases/{caseId}/nl` | `{text}`；已有 accepted 生成 → `status:"stale"` |
| `DELETE /api/v1/cases/{caseId}/nl` | `204`（移除 nl/stepOrigin，保留 steps） |
| `POST /api/v1/cases/{caseId}/validate?resolveCheck=&locatorLint=` | body 只接 `{datasetId?}`（`.strict()`）；两个开关走 **query** → `{ok,compiledSpecPath,stepsCount,rowsCount,warnings[],diagnostics?}`；不执行（口径见 §9.1） |
| `GET /api/v1/cases/{caseId}/spec?preview=1` | 只读编译预览（必须 `preview=1`） |

```bash
# 创建 NL 用例
CASE=$(curl -s -X POST $API/api/v1/cases -H 'content-type: application/json' -d '{
  "name":"登录冒烟","mode":"steps","steps":[],"tags":["@smoke"],
  "nl":{"text":"打开 https://example.com/\n页面上应该出现「Example Domain」"}
}')
CASE_ID=$(echo "$CASE" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")

# 已有用例：只更新 NL
curl -s -X PUT $API/api/v1/cases/$CASE_ID/nl -H 'content-type: application/json' \
  -d '{"text":"打开 https://example.com/\n页面上应该看到标题「Example Domain」"}'
```

`NlSource`：`text/status(draft|generating|generated|stale|invalid)/sourceHash(16hex)/origin(agent|rule|null)/
generatorVersion/warnings[]/lines[]/updatedAt/generatedAt`。

## 3. 生成任务（7 态）

| 方法/路径 | 说明 |
|---|---|
| `POST /api/v1/cases/{caseId}/nl/generations` | `{generator:"agent",hints?,force?}` → `202` queued |
| `GET /api/v1/cases/{caseId}/nl/generations` | 按用例列任务（分页） |
| `GET /api/v1/cases/{caseId}/nl/generations/{id}` | 单任务 |
| `GET /api/v1/nl/generations?status=queued` | harness 队列（含 `caseName/nlText/datasetColumns/hints`） |
| `POST /api/v1/nl/generations/{id}/claim` | `{leaseSeconds?}` → `running + leaseId` |
| `POST /api/v1/nl/generations/{id}/submit` | `{leaseId,steps?,code?,warnings?,generatorVersion,stepOrigin?,datasetId?}` → ready |
| `POST /api/v1/cases/{c}/nl/generations/{id}/accept` | `{force?}` → `{case,generation}`；stale 需 force |
| `POST /api/v1/cases/{c}/nl/generations/{id}/reject` | `{reason}` |
| `POST /api/v1/cases/{c}/nl/generations/{id}/cancel` | 仅 queued/running |

```bash
GEN=$(curl -s -X POST $API/api/v1/cases/$CASE_ID/nl/generations -H 'content-type: application/json' \
  -d '{"generator":"agent","hints":{"skill":"pw-auto-test/1.0.0"}}')
GEN_ID=$(echo "$GEN" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")

# harness 领取
CLAIM=$(curl -s -X POST $API/api/v1/nl/generations/$GEN_ID/claim -H 'content-type: application/json' -d '{"leaseSeconds":120}')
LEASE=$(echo "$CLAIM" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.leaseId")

# 提交（steps + stepOrigin；数据驱动再加 datasetId）
curl -s -X POST $API/api/v1/nl/generations/$GEN_ID/submit -H 'content-type: application/json' -d "{
  \"leaseId\":\"$LEASE\",\"generatorVersion\":\"pw-auto-test/1.0.0\",
  \"steps\":[{\"id\":\"s1\",\"action\":\"goto\",\"url\":\"https://example.com/\"},
             {\"id\":\"s2\",\"action\":\"expectTitle\",\"value\":\"Example Domain\"}],
  \"stepOrigin\":{\"s1\":{\"nlLine\":1},\"s2\":{\"nlLine\":2}},
  \"warnings\":[]
}"

# 接受（唯一写 steps 的路径）
curl -s -X POST $API/api/v1/cases/$CASE_ID/nl/generations/$GEN_ID/accept \
  -H 'content-type: application/json' -d '{"force":false}'
```

- `202` 创建、`409 NL_GENERATION_CONFLICT` 已有活跃任务、`403 NL_RULE_FALLBACK_DISABLED`（规则兜底默认关）。
- claim 租约默认 120s；超时可重新 claim（最多 3 次，之后 `NL_GENERATION_TIMEOUT`）。
- `422 NL_SUBMIT_INVALID`：steps/列/stepOrigin 不合法；`409 NL_STALE`：NL 文本已改。
- `422 NL_NOT_GENERATED`：NL 未生成（validate/run 门禁）；`allowStaleNl:true` 可放行 stale（不推荐）。

## 4. 数据集与运行

| 方法/路径 | 说明 |
|---|---|
| `POST /api/v1/cases/{caseId}/datasets` | `{name,source:"manual|json|csv",rows:[{data,enabled?}]}` |
| `GET /api/v1/datasets/{id}` | 含 `columns/rowsCount/enabledRowsCount` |
| `GET /api/v1/datasets/{id}/rows` | 分页行（`rowIndex/data/enabled`） |
| `PUT /api/v1/datasets/{id}/rows` | 全量替换行 |
| `POST /api/v1/runs` | `{target:{kind:"case",caseId},datasetId?,options?,reason?}` |
| `GET /api/v1/runs/{runId}` | 轮询到 `passed|failed|cancelled|error` |
| `GET /api/v1/runs/{runId}/items` | 逐项结果（`itemKey/rowIndex/outcome/attempts[]`） |
| `GET /api/v1/runs/{runId}/artifacts?kind=&limit=&cursor=&order=` | 产物索引（trace/screenshot/video/json-report/evidence-bundle/merged-html-report/…）；`limit` 1..100 缺省 **20**、`order` 缺省 `asc`；分页用 **`cursor`/`nextCursor`**，**没有 `offset`** |
| `GET /api/v1/runs/{runId}/artifacts/{artifactId}/content` | 下载已登记产物（单段 `Range` → 206；只按「DB 登记 + 工作区前缀」定位，未登记 → 404） |

```bash
RUN=$(curl -s -X POST $API/api/v1/runs -H 'content-type: application/json' \
  -d "{\"target\":{\"kind\":\"case\",\"caseId\":\"$CASE_ID\"},\"reason\":\"skill\"}")
RUN_ID=$(echo "$RUN" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")
# 轮询 GET /api/v1/runs/$RUN_ID 直到终态；再取 items/artifacts
```

`Run` 关键字段：`status/stats{expected,unexpected,flaky,skipped,durationMs}/exitCode/environment/
diagnostics{command[],specPath,reportPath,workspaceDir,warnings[]}`。

## 5. 框架托管的 MCP（浏览器探索）

```bash
S=$(curl -s -X POST $API/api/v1/mcp/sessions -H 'content-type: application/json' \
  -d '{"caps":["testing","storage","network"],"headless":true,"isolated":true}')
SID=$(echo "$S" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")

curl -s -X POST $API/api/v1/mcp/sessions/$SID/calls -H 'content-type: application/json' \
  -d '{"tool":"browser_navigate","arguments":{"url":"https://example.com/"}}'
curl -s -X POST $API/api/v1/mcp/sessions/$SID/calls -H 'content-type: application/json' \
  -d '{"tool":"browser_snapshot","arguments":{}}'
curl -s -X DELETE $API/api/v1/mcp/sessions/$SID
```

- 只允许 **28 个合同白名单工具**；未知/未白名单 → `403 CAPABILITY_DISABLED`。
- unsafe 精确集合（8 个：`browser_run_code_unsafe`、`browser_evaluate`、`browser_mouse_*` down/up/wheel 等）需
  `PW_ENABLE_UNSAFE_TOOLS=1` + `confirm:true`；**本 skill 不使用**。
- 不修改 harness 的 MCP 配置；浏览器由框架子进程托管。

## 6. 常见错误码

| code | HTTP | 说明 |
|---|---|---|
| `NOT_FOUND` | 404 | 资源不存在/已删除 |
| `VALIDATION_FAILED` | 422 | zod 校验失败（看 `details[].path`） |
| `INVALID_STEP` / `UNKNOWN_COLUMN` | 422 | 步骤非法 / 变量列不存在 |
| `EMPTY_DATASET` | 422 | 数据集无启用行 |
| `NL_NOT_GENERATED` | 422 | NL 未生成（draft/generating/invalid） |
| `NL_STALE` | 409 | NL 文本已改，生成结果过期 |
| `NL_GENERATION_CONFLICT` | 409 | 已有活跃任务/租约失效/状态不允许 |
| `NL_GENERATION_TIMEOUT` | 500 | 生成任务排队/租约重试超限 |
| `NL_SUBMIT_INVALID` | 422 | 提交的 steps/列/stepOrigin 非法 |
| `SEMANTIC_NOT_FOUND` | 404 | 业务语义不存在/已删除；快照未固化该语义 |
| `SEMANTIC_IN_USE` | 409 | 删除仍被未软删用例引用的语义（details 列引用用例） |
| `SEMANTIC_PARAM_MISSING` | 422 | 语义必填实参缺失（且参数无 defaultValue） |
| `SEMANTIC_CYCLE` / `SEMANTIC_DEPTH_EXCEEDED` / `SEMANTIC_EXPANSION_LIMIT` | 422 | 语义组合：环 / 嵌套 >3 / 展开 >500 |
| `NL_RULE_FALLBACK_DISABLED` | 403 | 规则兜底默认关闭 |
| `HARNESS_NOT_SUPPORTED` | 422 | 旧 loop/未知 entry（只接 claude/codex/deepseek） |
| `CAPABILITY_DISABLED` | 403 | MCP/CLI 白名单、unsafe 未开启 |
| `CONFIRM_REQUIRED` | 428 | 危险动作未确认（基线更新 `updateSnapshots` 非 `none`、回归归档类）→ body **顶层** `confirm:true` |
| `RUN_TIMEOUT` | 504 | 运行超时（看 `diagnostics.command` 与 `timeoutMs`） |
| `ENGINE_ERROR` / `SUBPROCESS_ERROR` | 502 | 引擎（官方 CLI）/子进程失败（看 `diagnostics`） |
| `SERIAL_CONFLICT` | 422 | serial 用例与 `retries/workers/repeatEach` 冲突（含用例级 `config.*`）；**非冲突时框架强制 `0/1/1`** |
| `NOT_A_GIT_WORKTREE` | 422 | P1 保留码：`changed` 改成「用例快照级」后 **api 已无构造点**（不再依赖 git）；只在批模式恢复官方 git 语义时才产生，文案固定提示「可退回 `lastFailed`」 |

> 错误码总数 **58**（`ERROR_CODES`：只追加，禁改名/删除；`ERROR_HTTP_STATUS` 与之一一对应）。
> `FLAKY_BUDGET_EXCEEDED` **不在这 58 项里**：它是**运行级**失败原因码（`run.error.code` 在契约里是自由字符串），`flakyBudget` 超限时写入，判据看 `GET /runs/{runId}/flaky-summary` 的 `budget`。

## 7. Node 客户端用法

```js
import { PwAutoApi } from './scripts/api.mjs';
const api = new PwAutoApi({ baseUrl: process.env.PW_API_BASE });
const meta = await api.meta();
const created = await api.createCase({ name: 'demo', mode: 'steps', steps: [], nl: { text: '打开 https://example.com/' } });
const gen = await api.createGeneration(created.id, { generator: 'agent' });
const claimed = await api.claimGeneration(gen.id, 120);
await api.submitGeneration(gen.id, { leaseId: claimed.leaseId, generatorVersion: 'pw-auto-test/1.0.0', steps: [...], stepOrigin: {...} });
await api.acceptGeneration(created.id, gen.id);
const validated = await api.validateCase(created.id);
const run = await api.createRun({ target: { kind: 'case', caseId: created.id } });
const done = await api.waitForRun(run.id);
```

## 8. 业务语义（v5：多步骤组合复用 + NL 维护）

| 方法/路径 | 说明 |
|---|---|
| `GET /api/v1/semantics` | 列表（`limit/cursor/order/q`）；项含 `stepsCount/paramsCount/hasNl` |
| `POST /api/v1/semantics` | `{name, description?, steps?, params?, nl?:{text}}` → 201（草稿态：`steps:[]`+`nl`） |
| `GET/PATCH/DELETE /api/v1/semantics/{id}` | `PATCH` 需 `If-Match: <version>`；`DELETE` 被引用 → 409 `SEMANTIC_IN_USE` |
| `GET /api/v1/semantics/{id}/usage` | `{active[], deleted[], activeStepReferences}` |
| `POST /api/v1/semantics/{id}/preview` | 试编译（只读）：`{text, stepsCount, rowsCount, warnings}`；产物含 `box: true, params: {semanticId,…}` |
| `GET/PUT/DELETE /api/v1/semantics/{id}/nl` | 语义 NL 文本（与用例 NL 同构） |
| `POST/GET /api/v1/semantics/{id}/nl/generations` | 语义生成任务（`202 queued`） |
| `POST …/nl/generations/{genId}/accept` | `{force?}`：写回 `steps/params/stepOrigin/nl`（参数契约在此派生） |
| `POST …/{genId}/reject` · `/cancel` | `{reason}` / 仅 `queued|running` |
| `GET /api/v1/nl/generations?status=queued&targetKind=semantic` | 共用队列；claim/submit 仍走 `/api/v1/nl/generations/{id}/…` |

```bash
SEM=$(curl -s -X POST $API/api/v1/semantics -H 'content-type: application/json' -d '{
  "name":"打开登录页","steps":[],"params":[],
  "nl":{"text":"打开 {{path}}\n页面上应该看到标题「登录」"}
}' | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")

GEN=$(curl -s -X POST $API/api/v1/semantics/$SEM/nl/generations -H 'content-type: application/json' -d '{"generator":"agent"}')
GEN_ID=$(echo "$GEN" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")
# claim/submit 与用例相同；语义 submit 额外支持 params（仅键名校验、不落库）
# accept 后参数契约由步骤里的 {{变量}} 派生（required 显式 true）
curl -s -X POST $API/api/v1/semantics/$SEM/nl/generations/$GEN_ID/accept \
  -H 'content-type: application/json' -d '{"force":false}'

# 引用：用例里写一条 semantic 步骤（args 可含 {{列}}）
curl -s -X POST $API/api/v1/cases -H 'content-type: application/json' -d "{
  \"name\":\"复用登录\",\"mode\":\"steps\",\"steps\":[
    {\"id\":\"s1\",\"action\":\"semantic\",\"semanticId\":\"$SEM\",\"args\":{\"path\":\"/login\"}}]
}"
```

- 快照：`validate` / `spec?preview=1` / `POST /runs` 会把语义**闭包（含递归依赖）**写进 `caseSnapshot.semantics`；
  旧快照缺该字段 → 编译期 `SEMANTIC_NOT_FOUND`。
- 引用门禁：语义仍是草稿（无 steps / nl=draft|generating|invalid）→ `422 NL_NOT_GENERATED`；必填实参缺失 → `422 SEMANTIC_PARAM_MISSING`；成环 `422 SEMANTIC_CYCLE`、超 3 层 `422 SEMANTIC_DEPTH_EXCEEDED`（在 `preview` / `validate` / 建 run 时拦）。
- 语义 NL stale（文本改过未重新生成）**不阻断**：`validate` 返回 `warnings[{code:"SEMANTIC_STALE"}]`，运行时写 `run.diagnostics.warnings`；要修就改语义 NL → 生成 → accept。
- `meta.capabilities.semantics = { enabled, count, maxDepth, maxExpandedSteps }`（strict 契约）；生成任务队列（`/api/v1/nl/generations`）支持 `targetKind` 维度过滤。
- 语义 **不支持 code 模式**；submit 的 `params` 只做键名校验、不落库；参数契约由 accept 派生并做影响面扫描（`409 NL_STALE`）。
- 本地用例集目录（`_meta.json` + `.pw-sync.json` + 六态同步）见 `references/workspace-layout.md`。

## 9. P1 增量端点（校验开关 / 择跑 / 分片 / flaky 台账 / 基线台账 / Fact Base）

> 权威口径：`docs/api-contract.md` §6、§10~§13 与 `packages/contracts/src/*.ts`。本节只写「怎么调、返回什么、什么时候拒」。

### 9.1 用例校验：`validate` 的两个开关 + 两类结论

| 方法/路径 | 说明 |
|---|---|
| `POST /api/v1/cases/{caseId}/validate?resolveCheck=&locatorLint=` | body 仍只接 `{datasetId?}`（`.strict()`，加键即 422）；两个开关**只走 query** |

- `resolveCheck`：`false`/`0`/`off` 关闭动态预检；`true`/`1`/`on` 打开；**缺省或其它值 → 用缺省（开）**。环境开关 `PW_RESOLVE_CHECK_BROWSER=0` 关探针。
- `locatorLint`：`off`/`warn`/`error`；**缺省或其它值 → 用缺省（`warn`）**。`error` 是把**同一批** lint 结论升级成阻断（走 `VALIDATION_FAILED`），不是另一套规则。
- 响应：`{ ok, compiledSpecPath, stepsCount, rowsCount, warnings[] }`；**只有真有诊断时才多一个** `diagnostics[]`（无诊断不发射该键，保持与旧响应逐字节兼容）。
- `warnings[]` 元素：`{ code, message, stepId? }`。多来源并存、只做数组拼接：NL 门禁、语义门禁、步骤形状（`CSS_SELECTOR`/…）、`LOCATOR_LINT_*`（4 条：`LOCATOR_LINT_NTH_CHAIN`/`_CSS_DEPTH`/`_PREFER_TEST_ID`/`_BARE_TEXT`）、`RESOLVE_CHECK_UNAVAILABLE`（探针起不来时**只告警、不伪造**通过/失败）、官方编译校验。
- `diagnostics[]` 元素：`{ stepIndex(0 起), stepOrigin(1 起 NL 行号|null), kind, candidates?[{locator,count,ref?}], suggestion? }`；`kind` ∈ `AMBIGUOUS_TARGET`（命中多个，strict mode 假失败根因）/ `TARGET_NOT_FOUND`（一个都没命中）/ `UNREACHED`（**只标「未验证」，不算失败**）。
- lint **只报告不改写** steps；位置优先用 `stepOrigin`（NL 行号），没有才退回 `steps[i]` 下标 —— 绝不猜行号。
- 阻断发生在**建 run 时**（消费落库诊断）：`AMBIGUOUS_TARGET`/`TARGET_NOT_FOUND` → `422 VALIDATION_FAILED`；steps 指纹变了 → 诊断过期，**不阻断**只留 warning。

### 9.2 运行侧只读端点

| 方法/路径 | 返回 / 关键约束 |
|---|---|
| `GET /api/v1/runs/{runId}/flaky-summary?window=N` | 本次 flaky 明细 + 近 N 次 run 的用例榜/步骤榜 + 预算判定；`window` 缺省 **10**、夹到 `[1,50]`，非法值回落缺省（台账是读接口，不为错误参数 422） |
| `GET /api/v1/cases/{caseId}/flaky-history?window=N` | 该用例近 N 次**单用例 run** 逐条 + 汇总（suite run 里没有单用例的稳定身份，不计入曲线） |
| `GET /api/v1/runs/{runId}/baseline-changes` | 基线变更台账 `{runId, items[]}`：一次全返回，**无分页、无 total** |
| `GET /api/v1/runs/{runId}/artifacts?kind=&limit=&cursor=&order=` | 产物索引；`limit` 1..100 缺省 **20**，`order` 缺省 `asc`；`kind` 取 `artifactKindSchema` 枚举：`trace`/`screenshot`/`video`/`json-report`/`stdout`/`stderr`/`spec`/`snapshot`/`console`/`evidence-bundle`/`merged-html-report`/`aria-failure`/`other` |
| `GET /api/v1/runs/{runId}/artifacts/{artifactId}/content` | 下载已登记产物：单段 `Range` → `206`；文件缺失 → `404` |

- `flaky-summary` 字段：`runId` / `scope{kind,caseId,suiteId}` / `window` / `runsConsidered` / `items` / `flakyItems` / `flakyRate` / `runFlakyItems[]{itemKey,caseId,rowIndex,title,errorHashes[],stepTitles[]}` / `budget` / `cases[]` / `steps[]` / `generatedAt`。
- `budget`（`FlakyBudgetEvaluation`）：`{maxRate|null, forbidRepeat, rate, items, flakyItems, violateRate, repeats[], violated, reasons[]}`。`run.error.code = FLAKY_BUDGET_EXCEEDED` 时 summary **直接复述门禁结论**，否则用**同一个**判定函数实时算 —— 所以「已判失败的运行上不会显示未超预算」。
- `flaky-history` 字段：`{caseId, window, totals{runs,items,flakyItems,flakyRate,firstFlakyAt,lastFlakyAt}, entries[]{runId,requestedAt,finishedAt,status,items,flakyItems,flakyRate,caseIds[],errorHashes[]}, generatedAt}`。
- `baseline-changes` 行：`{runId, caseId|null, path, change(added|updated|removed), sha256, sizeBytes, mode(none|missing|all), createdAt}`；`removed` **只**在 `updateSnapshots='all'` + 未分片 + 本次全绿时记（刻意的窄口径）。

### 9.3 事实基线 Fact Base

| 方法/路径 | 说明 |
|---|---|
| `PUT /api/v1/systems/{systemId}/facts` | body `{url, ariaSnapshot, keyLocators?, domSignature?, capturedAt?}` → `{fact, superseded|null}` |
| `GET /api/v1/systems/{systemId}/facts` | `{systemId, ttlDays, ttlMs, facts[]}` |
| `GET /api/v1/systems/{systemId}/facts?url=…` | `{systemId, facts:[一条]}`；该 url 无事实 → `404 NOT_FOUND`（**不拿「最像的那条」糊**） |
| `GET /api/v1/systems/{systemId}/facts/history?url=…` | 被顶替的旧事实 `{systemId, items[]}`；`url` 可省 = 该系统全部历史 |

- `FactView`：`{systemId,url,ariaSnapshot,keyLocators[],domSignature,capturedAt,updatedAt,revision,stale,staleReason(TTL_EXPIRED|null),ageMs,ttlMs,file|null}`。
- `superseded.reason`：`DOM_SIGNATURE_CHANGED`（指纹变）/ `CONTENT_CHANGED`（**指纹没变但内容变了**）—— 两者都进 history；内容与指纹都没变 → **只刷新 `capturedAt`、不产生 history**。
- 过期**只有两条依据**：TTL（`PW_FACT_TTL_DAYS`，缺省 7，0..365，0=永不过期仅调试）+ `domSignature` 变化；**不因为「最近没用过」判过期**。
- 拒收：`capturedAt` 晚于「当前 + 5 分钟」→ `422` 且**不写入**（未来时间会让基线永远不过期）。
- 上限：`url` 2048、`ariaSnapshot` 200000、`keyLocators` 50 条（每条 2048）、`domSignature` 128；`systemId` 不存在 → `404`。
- 双写：DB 是索引，文件是证据（`<dataDir>/facts/`，`.yml` 人读 + `.json` 元数据）；写盘失败**不阻断落库**，但 `file: null`，不谎报写了。

### 9.4 分片口径（一句话版）

`options.shard{current,total}` 只决定「**哪些成员归本片**」；分片在 **api 层切成员**，逐调用**不传官方 `--shard`**（官方 shard 是文件级，逐用例调用会选中 0 项 → `ENGINE_ERROR`）。一批 = 同 target + 同 `shard.total` + `current` 覆盖 `1..total`；合并在**收口片终态之前同步执行**，缺片/合并失败**只标 `run.mergedPartial=true` + 可读 warning，不改判任何分片状态**。

## 10. 可直接复制的请求体（P1 全字段）

> 注释只作说明；`jsonc` 去掉注释即为合法 JSON。`confirm` 是 **body 顶层**字段，不在 `options` 里。

### 10.1 一条完整跑：断言容差 + 定位开关 + flaky 预算

```json
{
  "target": { "kind": "case", "caseId": "case_xxx" },
  "reason": "skill/单用例复验",
  "options": {
    "retries": 1,
    "workers": 1,
    "timeoutMs": 60000,
    "failOnFlaky": false,
    "expect": {
      "timeoutMs": 5000,
      "toHaveScreenshot": {
        "maxDiffPixelRatio": 0.01,
        "threshold": 0.2,
        "animations": "disabled",
        "caret": "hide",
        "scale": "css"
      },
      "toMatchAriaSnapshot": { "timeoutMs": 10000 }
    },
    "validate": { "resolveCheck": true, "locatorLint": "warn" },
    "selection": { "mode": "all" },
    "flakyBudget": { "maxRate": 0.02, "forbidRepeat": true }
  }
}
```

- `expect.toMatchAriaSnapshot` 只开放 `timeoutMs`（映射到官方键 `timeout`，不是 `timeoutMs`）；`expect.timeoutMs` 映射到根级 `timeout`。
- `flakyBudget` 超限 → 运行判 `failed`，`run.error.code = FLAKY_BUDGET_EXCEEDED`，判据在 `error.detail.reasons` 与该 run 的 `flaky-summary.budget`。

### 10.2 择跑三模式（`selection`）

```jsonc
// lastFailed：只复验「同目标最近一次终态运行」的失败项（读框架 SQLite，不依赖官方 last-run 缓存）
{ "target": { "kind": "case", "caseId": "case_xxx" }, "options": { "selection": { "mode": "lastFailed" } } }

// grep：按「用例名 + 标签」在框架侧预筛；mode=grep 必须给 grep，其它模式带 grep → 422
{ "target": { "kind": "suite", "suiteId": "suite_xxx" }, "options": { "selection": { "mode": "grep", "grep": "@smoke" } } }

// changed：只跑「用例执行快照变了」的用例（不依赖 git；带 since → 422）
{ "target": { "kind": "suite", "suiteId": "suite_xxx" }, "options": { "selection": { "mode": "changed" } } }
```

空子集**一律 422**（不静默跑全量、不出现「0 用例静默通过」）；子集运行的说明写进 `run.diagnostics.warnings`。

### 10.3 分片跑（每片一次请求，只改 `shard.current`）

```json
{
  "target": { "kind": "suite", "suiteId": "suite_xxx" },
  "options": {
    "shard": { "current": 2, "total": 4 },
    "retries": 0,
    "workers": 1
  }
}
```

`current`/`total` 都是 1..64；`shard.total=1` 等价不分片。收口片（本批齐了的那一片）会同步合并各分片 blob，产出 `merged-html-report`。

### 10.4 更新基线（`updateSnapshots` 非 `none` 必须 `confirm`）

```json
{
  "target": { "kind": "case", "caseId": "case_xxx" },
  "confirm": true,
  "reason": "skill/基线更新（人工复核后提交）",
  "options": {
    "updateSnapshots": "all",
    "snapshotPathTemplate": "snapshots/{arg}{ext}"
  }
}
```

未带 `confirm:true` → `428 CONFIRM_REQUIRED`，且**不落库、不建工作区、不写文件**；确认后逐文件变更在 `GET /api/v1/runs/{runId}/baseline-changes`。框架**不自动 commit** 基线。

## 11. 基线数字（P0 收口，供对齐与 grep 校验）

| 项 | 值 | 出处 |
|---|---|---|
| 动作总数 | **83**（v1 18 + v2 增量 65；其中 P1 补 clock 五动作、P0 补坐标/触屏五动作） | `packages/contracts/src/actions.ts` / `references/action-catalog.md` |
| 官方成员 | **475**（436 成员 + 39 配置键）；**归类率（指标一）100.00%** 与 **可声明化覆盖率（指标二）100.00%** 并列（`classificationRate` / `declarableCoverageRate`；`coverage` 是前者的兼容别名） | `node scripts/gen-parity-report.mjs --check`、`GET /api/v1/parity` |
| 动作面（parity） | **83** | 同上（parity 生成物） |
| 错误码 | **63** | `ERROR_CODES`（见 §6） |
| 单测 | **1478 passed + 1 skipped**（147 文件） | `pnpm -r run test:unit` |
| 端到端 | **68 passed / 0 failed**（**已实跑**；`--list` = 68 tests in 21 files，`workers:1 / retries:0`） | `node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts` |

### 11.1 坐标与触屏五动作（P0 增量）

| 动作 | 官方 API | 关键字段 | 前置条件 / 告警 |
|---|---|---|---|
| `mouseClick` | `page.mouse.click(x, y, options?)` | `x` / `y` 必填（0..10000，视口 CSS 像素）；`button`（left/right/middle）、`clickCount`（1..3，2 = 双击）、`delayMs`（0..5000） | 不需要 `target`；坐标点击**必须配状态断言**（编码 / 行选中态），不接受「点了没报错」 |
| `mouseDown` | `page.mouse.down(options?)` | `x` / `y` 必填（内部先 `page.mouse.move(x, y)` 再按下，官方 down 本身不收坐标）、`button` | 同上 |
| `mouseUp` | `page.mouse.up(options?)` | `x` / `y` 必填（内部先 move 再抬起）、`button` | 同上 |
| `tap` | `page.touchscreen.tap(x, y)` | `x` / `y` 必填（0..10000） | **依赖 context `hasTouch: true`**；未开启运行期抛错，编译期固定产出 `TOUCH_REQUIRES_HASTOUCH` 告警（不阻断编译） |
| `locatorTap` | `locator.tap(options?)` | `target` **必填**（元素定位器）；通用字段 `label` / `timeoutMs` / `strictMode` 照常可用 | 与 `tap` 同一前置条件（同一条 `TOUCH_REQUIRES_HASTOUCH` 告警） |

> `hasTouch` 怎么开：用例 `config.use.hasTouch: true`（用例级 `config.use` 受 `PW_ENABLE_UNTRUSTED_CONFIG=1` 约束，见 README §1）或项目 `use`。字段级约束一律以 `references/action-catalog.md` 为准，本文只给决策要点。

## 12. 官方依据

- CLI/Test：`https://playwright.dev/docs/test-cli`
- MCP：`https://playwright.dev/mcp`
- Agents：`https://playwright.dev/docs/test-agents`
- 本框架接口：以项目根 `README.md` 的 NL/API 摘要与本文为准。
