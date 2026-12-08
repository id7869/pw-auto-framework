---
name: pw-auto-test
description: 通过本机 pw-auto-framework API 用自然语言驱动 Playwright 测试：预检（含登录态预检：先解析被测系统与 auth/status 再运行）→NL 用例→生成任务→官方 planner/generator/healer→submit/accept→validate→run→逐行与产物报告；并支持业务语义（多步骤组合复用 + NL 维护）与本地用例集目录同步（scripts/workspace.mjs）；同时覆盖 P1 能力：择跑（lastFailed/grep/changed）、分片与合并报告、flaky 台账与预算、Fact Base 与结构基线、页面时钟（page.clock）、定位 lint 与 step 字段校验、失败证据包与七类诊断、视觉/结构快照基线。Use when the user wants to create, run, or repair Playwright tests in a local pw-auto-framework workspace.
version: 1.1.0
playwrightVersion: 1.65.0
entrypoints: [claude, codex, deepseek]
requiresMcp: false
---

# pw-auto-test · 自然语言驱动 Playwright 测试

本 skill 是**外部 coding agent 的驱动程序**：模型由你所在 harness 提供，框架本身**不内置 LLM、不调用任何模型端点**。
你只通过本机 `pw-auto-framework` HTTP API 操作（默认 `http://127.0.0.1:8787`，`PW_API_BASE` 可改）；不直连浏览器、不直接运行
`playwright test`、不修改 harness 的 MCP 配置。MCP 浏览器由框架托管，你只调用框架的 MCP 会话 API。

- 框架版本钉住：`@playwright/test@1.65.0`；`GET /api/v1/meta` 的 `versions.playwrightSource` 必须为 `cli`（否则先报错，不要假装已校验版本）。
- 官方能力边界：Test / MCP / CLI / Agents 都只在框架内使用；本 skill **不**伪造官方 loop，`deepseek` 的 `officialLoop` 为 `null`。
- 无鉴权、仅本机：仅连接 `127.0.0.1`/`localhost`，不要把框架暴露到公网，不要在 skill 里保存任何密钥。

## 0. 先放置（用户手动，框架不安装）

同一份目录可放到任一 harness 的 skills 根目录（推荐路径如下；无需 MCP 配置，`requiresMcp: false`）：

| entry | harness | 推荐放置路径（复制整个 `pw-auto-test/` 目录） | officialLoop |
|---|---|---|---|
| `claude` | Claude Code | `<repo>/.claude/skills/pw-auto-test/` 或 `~/.claude/skills/pw-auto-test/` | `claude` |
| `codex` | Codex CLI | `~/.codex/skills/pw-auto-test/` 或 `<repo>/.codex/skills/pw-auto-test/`（共享 `~/.agents/skills/pw-auto-test/`） | `codex` |
| `deepseek` | DeepSeek Harness | `~/.dsh/skills/pw-auto-test/` 或 `<repo>/.agents/skills/pw-auto-test/` | `null`（官方无 deepseek loop，不伪造） |

`GET /api/v1/agents/harnesses` 只读返回上述 `skillPaths`；框架不复制、不记录“是否已安装”。放置后重开 harness 会话，
或运行只读自检：`node scripts/verify.mjs`。详见 `references/harness-matrix.md`。

## 1. 输入与输出

**输入**：用户的一句/多行自然语言用例（可含 `{{列}}` 变量），可选数据集（手工行 / JSON / CSV），以及被测页面 URL。
**输出**：可执行的官方 Playwright Test 步骤 + `stepOrigin`（步骤→NL 行号）+ 真实运行结果 + 逐行/产物/回归证据 + 中文摘要。

增量（v5）：

- **业务语义（复用一段业务流程）**：`semantic` 资源 = 步骤组合 + 参数声明 + NL 维护入口；用例里只写一条
  `{"action":"semantic","semanticId":"…","args":{…}}`，编译期展开为嵌套 `test.step`（`box:true, params`），**运行期零模型**。
- **本地用例集目录**：桌面/临时目录下默认 `用例/*.spec.md` + `语义/*.semantic.md` + `数据集/*.csv`
  （`_meta.json` 的 `dirs` 可改目录名；英文 `cases/semantics/datasets` 作为别名继续被扫描），
  用 `scripts/workspace.mjs` 与 API 双向同步（六态 diff + 幂等 apply + 冲突策略）；约定见 `references/workspace-layout.md`。
NL 是**生成输入**，不是第三种 `mode`：`POST /cases` 仍创建 `steps|code` 用例，NL 通过 `nl` 字段或 `PUT …/nl` 附加；
只有 `accept` 才把生成的 steps 写入用例。

## 2. 全自动编排（默认无需人工；`--review` 在 accept 前停）

按顺序执行；每一步失败都要**显式报告**（错误码 + 中文原因 + 已产生的 id），不得跳过或伪造成功。

1. **预检**：`GET /api/health` → `GET /api/v1/meta`（`playwrightSource === "cli"`）→ `GET /api/v1/agents/harnesses`（恰 3 项）。
   > **登录态预检（v4，必须先做）**：先 `GET /api/v1/cases/{caseId}` 解析 `systemId`（为空则由框架按首个 goto 域名推断，多命中会 422 `SYSTEM_AMBIGUOUS`）→ 读 `GET /api/v1/systems/{systemId}/auth` 的 `strategy` → 读 `GET /api/v1/auth/status?systemId={systemId}` 的 `status`。
   > - `ready`/`expiring`：按策略直接跑；`expired`：先刷新（local-browser）或改用 setup，直接跑会被 422 `AUTH_PROFILE_EXPIRED`；`missing`：local-browser 缺档案 / setup 缺登录配方；`disabled`：确认是否有意关闭。
   > - 策略三选一：`local-browser`（项目级 `use.storageState` 注入）/ `setup`（运行前真登录一次，独立 `--project=setup` 跑批）/ `none`。
   > - **禁止**把账号、密码、token、cookie 值写进 NL 文本或 step 字面量；凭据只用数据集 `{{列}}` 或人工登录。
   > - 未实现（不要承诺）：**MCP 抓取未实现**（403 `CAPABILITY_DISABLED`，`meta.capabilities.auth.capture.mcp=false`）、**extension 通道未接**（仅 `cdp`）、refresh 仅 `local-browser`、`sessionStorage` 承载 token 的站点请改用 `setup`。详见 `references/auth-profiles.md`。
2. **创建/更新 NL 用例**：`POST /api/v1/cases`（`mode:"steps"`, `steps:[]`, `nl:{text}`）或对已有用例 `PUT /api/v1/cases/{caseId}/nl`。
   注意：`PATCH /cases/{id}` 不接受 `nl`；NL 只能走 `/nl` 专用端点。
3. **数据集（可选）**：`POST /api/v1/cases/{caseId}/datasets`（`source:"manual|json|csv"`, `rows`）→ 读取返回的 `columns`。
   `{{列名}}` 必须在列中存在；列不存在会在编译/提交阶段得到 `UNKNOWN_COLUMN`/`NL_SUBMIT_INVALID`。
4. **创建生成任务**：`POST /api/v1/cases/{caseId}/nl/generations`，`{generator:"agent", hints?, force?}` → `202` + `NlGeneration`（`status=queued`）。
   同用例已有活跃任务会 `409 NL_GENERATION_CONFLICT`；确需重来用 `force:true`（取消旧任务）。
5. **领取**：`GET /api/v1/nl/generations?status=queued` → `POST /api/v1/nl/generations/{id}/claim {leaseSeconds}` → 使用返回的 `leaseId`。
   租约默认 120s，超时可重新 claim（同一任务最多 3 次）。
6. **探索（默认必做，D10）**：创建框架 MCP 会话 `POST /api/v1/mcp/sessions`（默认 caps `testing,storage,network`，headless）→ 只用
   **28 个官方白名单工具**（`browser_navigate`/`browser_snapshot`/`browser_find`/`browser_click`/`browser_verify_*` 等）→ 关闭会话。
   **禁止** `browser_run_code_unsafe`、`browser_evaluate`、任何 `*_xy`/mouse unsafe 工具（需 `PW_ENABLE_UNSAFE_TOOLS=1` + `confirm`，本 skill 一律不用）。
7. **生成 steps（模型由 harness 提供）**：按 `references/agent-handoff.md` 使用官方模板：
   `templates/plan.md`（planner）→ `templates/generate.md`（generator）→ `templates/heal.md`（healer）；覆盖度用 `templates/coverage.md`。
   页面事实只来自框架 MCP 的 snapshot/console/network 结果；定位器只使用官方 locator（优先 role/testId/label/placeholder/text），
   **不要**写 sleep、不要自造断言。每个结构化步骤必须映射到 NL 行号（1 基）→ `stepOrigin`。
8. **提交**：`POST /api/v1/nl/generations/{id}/submit`，请求必须含：
   `leaseId`、`generatorVersion:"pw-auto-test/1.0.0"`、`steps`（可含 `{{列}}`）、`stepOrigin`、可选 `datasetId`；`warnings` 可为空数组。
   `422 NL_SUBMIT_INVALID` 表示 steps schema/列/行号不合法；`409` 表示租约失效，重新 claim。
9. **接受**：默认自动 `POST /api/v1/cases/{caseId}/nl/generations/{id}/accept {force:false}`；只有 ready 可接受。
   NL 文本在生成后改过会 `409 NL_STALE`：先确认是否接受旧结果，确需接受才 `force:true`。`--review` 时打印 caseId/generationId 后停，等人工确认。
10. **校验与运行**：`POST /api/v1/cases/{caseId}/validate {datasetId?}` → `POST /api/v1/runs`
    （`target:{kind:"case",caseId}`, `datasetId?`, `options:{allowStaleNl:false}`）→ 轮询 `GET /api/v1/runs/{runId}` 到终态。
11. **结果与报告**：`GET /api/v1/runs/{runId}/items`、`GET /api/v1/runs/{runId}/artifacts`；按 `references/data-driven.md` 输出逐行报告。
12. **失败修复**：读取失败 item 的 `attempts[].errorHash`、`error`、`artifacts`（trace/screenshot）→ 用 healer 模板诊断 →
    `POST …/nl/generations {generator:"agent", force:true}` 重走 5–11；只有新 run 通过后才能说已修复。

> **P1 选项统一入口**：第 10 步 `POST /api/v1/runs` 的 `options` 就是 P1 能力的入口（`selection` / `shard` / `flakyBudget` /
> `expect` / `snapshotPathTemplate` / `updateSnapshots` / `validate.locatorLint`），全部**可选、只增不改**；逐节见 §10–§18。

**默认判定（D5：先当用例，别乱沉淀）**：用户没给目录、也没明说用途 → **默认按用例**生成（上面 1–12 步）。
只有「这段内容会被多条用例复用」且用户确认时，才沉淀为业务语义：给**一句**建议（例：「这段登录流程可以存为业务语义，
以后多条用例只写一行引用；需要我建吗？」），不要自动创建语义、不要把用户没要求的用例拆成语义。本地目录同理：
没指定目录 → 默认用例（`用例/`），不要猜「这条应该进语义目录」。

**业务语义（可选，多步骤复用）**：用户要复用一段业务流程（登录 / 下单 / 审批）时，**不要复制**原子步骤：

1. `POST /api/v1/semantics`（`steps:[]` + `nl:{text}` = 草稿态）→ `POST …/nl/generations` → claim →
   `submit {steps, params?}` → `accept`（**参数契约在此从 `{{变量}}` 派生**，`required` 显式 true）；
2. 用例里写一条 `{"action":"semantic","semanticId":"…","args":{…}}`；`args` 的值可含 `{{列}}`，语义内部**只认形参**；
3. 破坏性改参数 → `409 NL_STALE`（消息含「影响 N 个用例」），先修调用点再 `force`；删除仍被引用 → `409 SEMANTIC_IN_USE`；
4. 失败归因：报告里父步骤 `业务语义 <name>` 下的失败 = 语义问题 → 改语义 NL 重新生成/accept，再重跑
   （`--heal` 可自动归因并重排生成任务）。完整口径见仓库 `docs/SEMANTICS.md`。

**默认执行链路（D10：MCP 探路 → steps 优先 → code 只兜底）**：

1. **探索必做**：生成 steps 之前，先用框架 MCP 会话拿页面事实（`browser_navigate`/`browser_snapshot`/`browser_find`/真实 locator），
   把「页面结构 + 可用的 role/name/testId/label」写进 plan。**没有 MCP 事实的 steps 一律视为猜测，不得直接 submit。**
2. **默认 steps**：一律 `mode:"steps"`，按 planner → generator → healer 走 nlg 契约（claim → submit → accept → validate → run）。
3. **降级 code 仅限「不可声明化」能力**（共 7 类，完整判定见 `references/locator-capability.md`）：
   - 任意 JS 执行：`evaluate` / `waitForFunction` / `addInitScript`（官方安全边界，steps 永不暴露 JS）；
   - 运行时数据驱动的**动态循环/分支**（次数或分支取决于运行期读到的页面数据）；
   - **自定义 fixture** 及其依赖注入；
   - `expect.poll` 之类的轮询断言；
   - **HAR 精细编辑**（`routeFromHAR` 的按请求改写）；
   - `webServer` / `globalSetup` / `globalTeardown` 级别的编排（框架不代管被测服务与全局钩子）；
   - 上述之外的**其余能力已全部结构化**：右击、文件上传、拖拽、派发事件、键盘鼠标原语、iframe、多标签页、
     网络拦截（route/unroute）、`.first()/.nth()/.last()/.filter()/.and()/.or()` 与子定位、22 条断言（含 soft）、
     等待/存储/仿真/取证/API 请求 —— **一律写 steps（78 个动作见 `references/action-catalog.md`），不得降级**。
   - **时间仿真：page.clock 五动作（P1 新增）** —— `clockInstall`（`isoTime?` + `fixed?`；**`fixed=true` 时必须给 `isoTime`**，JSON 里写 `"fixed": true`）、
     `clockFastForward`（`ms`）、`clockRunFor`（`ms`，推进**并触发**期间到点的定时器）、`clockPauseAt`（`isoTime` 必填）、
     `clockResume`（无参数）。参数**只接受 ISO 时间字符串或毫秒数字，不接受函数**（官方收 `Date` / `() => Date` 的 API 刻意未开放，
     否则等于给用例留代码后门）；`ms` 也不收 `"30:00"` 这类字符串；**每个动作只收自己的字段**（`clockResume` 传 `ms` → `422 INVALID_STEP`）。
     时钟**用例内**生效、跨用例不共享；字段表见 `references/action-catalog.md`，业务用法见 `docs/USER_GUIDE.md` §17。
4. **定位失败不得降级**：找不到元素、超时、等待不足、同名元素重复，都是**勘探不足**，一律回到 MCP 重新取事实并
   **修正 steps 定位**（换 role/testId/label、加 `exact`、用 pipeline 的 `filter/nth` 收窄）；不得用 code 掩盖。
5. **混合优于整条降级**：同一业务用例拆成「steps 段（保留 stepOrigin 与 accept 门禁）+ code 段（承担能力缺口）」，
   共享登录态与数据集；报告里分别给出两段的通过率与耗时。
6. **降级必须留痕**：在 plan 的「降级」小节与被跳过的 NL 行上产出 `NL_UNSUPPORTED_ACTION`/`NL_TARGET_AMBIGUOUS`/`NL_LINE_UNMAPPED` 告警，
   并在报告里写明「X 行走 steps、Y 行降级 code」，不得只报总数。

## 3. API 速查（完整样例见 references/api-cheatsheet.md）

```bash
API=${PW_API_BASE:-http://127.0.0.1:8787}

curl -s $API/api/health
curl -s $API/api/v1/meta
curl -s $API/api/v1/agents/harnesses

# NL 用例
CASE=$(curl -s -X POST $API/api/v1/cases -H 'content-type: application/json' \
  -d '{"name":"登录冒烟","mode":"steps","steps":[],"nl":{"text":"打开 https://example.com/\n页面上应该出现「Example Domain」"}}')
CASE_ID=$(echo "$CASE" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")

# 触发生成 → 领取
GEN=$(curl -s -X POST $API/api/v1/cases/$CASE_ID/nl/generations -H 'content-type: application/json' -d '{"generator":"agent"}')
GEN_ID=$(echo "$GEN" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")
curl -s -X POST $API/api/v1/nl/generations/$GEN_ID/claim -H 'content-type: application/json' -d '{"leaseSeconds":120}'
```

```bash
# 业务语义（复用）：草稿 → 任务 → claim/submit(params) → accept → 用例引用
SEM=$(curl -s -X POST $API/api/v1/semantics -H 'content-type: application/json' \
  -d '{"name":"打开登录页","steps":[],"params":[],"nl":{"text":"打开 {{path}}\n页面上应该看到标题「登录」"}}' \
  | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")
GEN=$(curl -s -X POST $API/api/v1/semantics/$SEM/nl/generations -H 'content-type: application/json' -d '{"generator":"agent"}')
GEN_ID=$(echo "$GEN" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")
curl -s -X POST $API/api/v1/semantics/$SEM/nl/generations/$GEN_ID/accept -H 'content-type: application/json' -d '{"force":false}'
curl -s -X POST $API/api/v1/semantics/$SEM/preview          # 只读：产物应含 box:true + params.semanticId
```

> 直接调用可用 `node scripts/api.mjs GET /api/v1/meta`；脚本会把成功信封解包为 `data`。
> 语义端点/错误码见 `references/api-cheatsheet.md` §8；语义设计（D1–D9、快照、门禁）见仓库 `docs/SEMANTICS.md`。

## 4. 数据驱动（`{{列}}`）

- 数据集创建后返回 `columns`；生成任务的 `datasetColumns` 是创建时快照。提交时传入 `datasetId` 会按该数据集列做真实校验。
- NL 文本与生成的 steps 都**保留** `{{列}}`；不要在 skill 里替换成某一行的字面值。
- 带 `datasetId` 运行；结果每个数据行一个 item：`itemKey = caseId#row:N`、`title` 含 `[row:N]`。
- 报告必须逐行输出 `rowIndex/itemKey/outcome/durationMs/errorHash`，并汇总 `stats.expected/unexpected/flaky/skipped`。
- 全行 disabled → `422 EMPTY_DATASET`；列不存在 → `UNKNOWN_COLUMN`；单元格超长 → `ROW_TOO_LARGE`。

## 5. 三 harness 交接

同一份静态目录，无安装器、无 manifest、无安装 API。放置后：

- **Claude Code**：skill 出现在 `.claude/skills/` catalog；项目内可直接读取 `SKILL.md`。
- **Codex**：按 codex 的 skills 发现路径放置（`~/.codex/skills` 或项目 `.codex/skills`/`~/.agents/skills`）。
- **DeepSeek Harness**：`~/.dsh/skills/` 或 `<repo>/.agents/skills/`；`officialLoop:null`，能力来自官方四模板 + 本 skill + 项目 README。
- 三者都 `requiresMcp:false`：**不要**给 harness 配 `playwright mcp`；需要浏览器事实时调用框架的 `/mcp/sessions`。

详细矩阵/依据：`references/harness-matrix.md`。

## 6. 模式与参数

```bash
node scripts/verify.mjs                    # 只读：health/meta/harnesses + skill 文件 + 无安装 API
node scripts/agent-loop.mjs --scenario=full  # 确定性模拟 agent 跑通 NL→claim→submit→accept→validate→run
node scripts/agent-loop.mjs --scenario=data  # 2 行数据集 + 逐行报告
node scripts/agent-loop.mjs --scenario=all --base-url=http://127.0.0.1:4174/
node scripts/agent-loop.mjs --scenario=full --review   # 停在 accept 前，人工确认
node scripts/agent-loop.mjs --target=semantic       # 语义链路：NL→生成→accept→preview→引用用例→run
node scripts/agent-loop.mjs --target=auto           # 按队列项 targetKind 分派（semantic 优先）
node scripts/agent-loop.mjs --scenario=full --heal=requeue  # 失败后按归因重排（语义内失败→重生成语义）

# 本地用例集目录（桌面/临时目录；默认 用例/ 语义/ 数据集/，可在 _meta.dirs 改；六态 diff + 幂等 apply）
node scripts/workspace.mjs init  --root="%USERPROFILE%\Desktop\my-suite"
node scripts/workspace.mjs scan  --root="..." [--offline]
node scripts/workspace.mjs apply --root="..." --on-conflict=skip --generate=semantic-first
```

- `--base-url`：被测页面；默认 `http://127.0.0.1:4174/`（可用 `tests/e2e/fixtures/server.mjs --port 4174` 启动）。
- `--api-base`：框架地址；默认 `$PW_API_BASE` 或 `http://127.0.0.1:8787`。
- `--review`：默认全自动；加此参数在 accept 前停，保留用例现场（不自动删除）。
- `--skip-mcp`：跳过框架 MCP 探索（仍走 NL→run 全链路）；正常验收不要跳过。
- `--target=case|semantic|auto`：显式选链路；`auto` 看队列首个 queued 任务的 `targetKind`（读不到队列时按 case）。
- `--heal=off|plan|requeue`：失败后归因（`semantic` / `case`）；`plan` 只报告，`requeue` 额外建 `force:true` 生成任务。
- `workspace.mjs`：`init` / `scan` / `apply`；根目录仅限桌面与 `%TEMP%`；`.pw-sync.json` 记录基线（无 BOM），
  六态 `added/updated/unchanged/conflict/deleted/invalid`；`--on-conflict=skip|overwrite|new`、`--generate`、`--prune`。
- `agent-loop.mjs` 是**确定性模拟**，不调用模型、不生成“聪明”步骤；它的 steps 只用于验证 skill/框架链路。

## 7. 失败与诊断（详见 references/troubleshooting.md）

| 现象 | 处理 |
|---|---|
| health 失败 | 框架未启动/端口不对；`PW_PORT` 与 `PW_API_BASE` 对齐 |
| `meta.playwrightSource=fallback` | 版本探测失败；看 `playwrightVersionError`，修复依赖后重启框架；不要声称已校验版本 |
| `409 NL_GENERATION_CONFLICT` | 已有活跃任务；等待/accept/reject，或 `force:true` |
| `409 NL_STALE` | NL 文本已改；重新生成，或明确接受旧结果才 `force:true` |
| `422 NL_SUBMIT_INVALID` | steps schema/列/`stepOrigin` 行号不合法；按 details 修正后重新 submit |
| `422 NL_NOT_GENERATED` | NL 还是 draft/generating/invalid；先完成 accept |
| `404 SEMANTIC_NOT_FOUND` | `semanticId` 写错，或快照未固化该语义；重新 validate（刷新闭包） |
| `422 SEMANTIC_PARAM_MISSING` | 调用点缺必填实参（且无默认值）：补 `args`，或给参数加 `defaultValue` |
| `422 SEMANTIC_CYCLE` / `SEMANTIC_DEPTH_EXCEEDED` / `SEMANTIC_EXPANSION_LIMIT` | 语义组合结构超限（环 / 深度>3 / 展开>500）：拆环、拆层、拆粒度 |
| `409 SEMANTIC_IN_USE` | 删除仍被用例引用的语义：先解引用（details 列出 caseId/stepId） |
| `403 CAPABILITY_DISABLED`（MCP/CLI） | 工具/命令不在白名单或 unsafe 未开；本 skill 不使用 unsafe |
| run `error`/`failed` | 看 `diagnostics.command/reportPath`、items 的 `errorHash`、artifacts（trace）；按 healer 修复 |
| 中文 JSON 乱码 | 一律用 UTF-8 解析（Node `JSON.parse`），不要在 PowerShell 里手工拼接中文 |

## 8. 硬性边界（不可协商）

- 不调用模型端点、不在脚本/模板里放 API Key/Token/Cookie。
- 不直连浏览器、不直接运行 `playwright test`、不修改 harness 的 MCP 配置文件；浏览器只由框架 MCP 子进程托管。
- 不伪造 `deepseek` 官方 loop；不声称框架内置 AI/自动修复；只有真实 run 通过才算修复。
- 只使用已文档化官方能力与框架 API；unsafe 工具（run-code/evaluate/视觉坐标）一律拒绝。
- 统一用中文摘要；引用版本以 `GET /api/v1/meta` 为准（`@playwright/test@1.65.0`）。

## 9. 参考文件

- `references/nl-to-case.md`：NL 书写规则/动词映射/告警码
- `references/locator-capability.md`：**官方定位 API ↔ steps 映射（12 族 + 8 个管道算子）+ 组合范式 + 已知陷阱 + 降级判定**
- `references/action-catalog.md`：**78 个动作的字段/官方 API/示例（由 contracts 生成，`gen-parity-report.mjs --check` 门禁）**
- `references/api-cheatsheet.md`：端点、请求体、错误码
- `references/data-driven.md`：数据集、逐行报告
- `references/agent-handoff.md`：planner/generator/healer 与官方模板来源
- `references/harness-matrix.md`：三 harness 放置与边界
- `references/auth-profiles.md`：登录态档案、三策略、抓取通道与失败处置（先解析系统再运行）
- `references/troubleshooting.md`：常见错误与离线诊断
- `references/workspace-layout.md`：本地用例集目录（`_meta.json`、front-matter、六态、`.pw-sync.json`、安全边界）
- `templates/`：官方 `--prompts` 同构模板（带来源注释）

---

> **P1（阶段二）增量**：§10–§18 是 P0 之上新增的能力，全部**只增不改**（新字段一律可选，旧请求一个字都不用改）。
> 每节都写清两件事：**怎么开**、**边界（不满足时报什么错，绝不静默糊过去）**。末尾 §18 是「能力 → 选项或端点 → 适用场景」速查表。
> P2（`routeFromHAR` 录制/回放、设备矩阵、`assertEventually`、组件级复现 CT）**已取消**，不在本 skill 范围，不要承诺。

## 10. P1 能力总览（都挂在 run options 上）

| 能力 | 挂在哪 | 详见 |
|---|---|---|
| 择跑：只跑应跑的子集 | `options.selection` | §11 |
| 分片与统一报告 | `options.shard` → `run.shards[]` / `run.mergedPartial` / `merged-html-report` 产物 | §12 |
| flaky 台账与预算 | `GET /api/v1/runs/{runId}/flaky-summary?window=N`、`GET /api/v1/cases/{caseId}/flaky-history?window=N` + `options.flakyBudget` | §13 |
| 事实基线 Fact Base / 结构基线 | `PUT\|GET /api/v1/systems/{systemId}/facts`、`GET …/facts/history` + `case.structureBaseline` | §14 |
| 定位 lint / step 字段校验 | `options.validate.locatorLint` + 动作白名单（`INVALID_STEP`） | §15 |
| 证据包与失败诊断 | 失败项 `diagnosis` + `evidence-bundle` / `aria-failure` 产物 | §16 |
| 快照基线（视觉/结构） | `options.expect` / `options.snapshotPathTemplate` / `options.updateSnapshots` + `GET /api/v1/runs/{runId}/baseline-changes` | §17 |
| 时间仿真 page.clock 五动作 | **step 的 `action`**（写进 steps，不是 run option） | §2「默认执行链路」+ `references/action-catalog.md` |

> 原则：**没有第二条链路**。你仍然走 §2 的 1–12 步，只是在第 10 步多给几个可选键，再多读几个只读台账端点。

## 11. 择跑（selection）：只跑该跑的那部分

**怎么开**：`options.selection`。子集在 **api 侧算完**，逐调用**不透传给官方 CLI**；`run.options.selection` 只做留档。

| `mode` | 子集怎么算 | 在哪算 | 边界（**一律显式报错，不静默跑全量**） |
|---|---|---|---|
| `all`（缺省） | 全量 | — | 不发射任何择跑参数，行为与 P0 完全一致 |
| `lastFailed` | **同目标最近一次已结束运行**（passed/failed/error/cancelled）的失败项；失败项带 `rowIndex` → 只跑那几行，不带 → 整个用例跑 | api（读框架 SQLite 的 `run_items`，`outcome=unexpected`） | 该目标没有历史运行 → `422`；上次全绿（0 失败项）→ `422`「没有可执行子集」 |
| `grep` | 按**用例名 + tags** 正则预筛（如 `@smoke`、`^登录流程$`） | api（先筛出用例，再逐个调引擎） | 表达式非法 → `422`；命中 0 个 → `422` |
| `changed` | 逐用例比较**执行相关快照**的 sha256 与基准运行 | api（见下方三条口径） | 无基准运行 → `422`；全部快照一致 → `422`；**显式传 `since` → `422`** |

三条必须记住的口径（写错就会误判）：

1. **`lastFailed` 由框架 SQLite 自持，不依赖官方 last-run 缓存**：官方那份「last run」缓存文件换个机器、换个工作区就失效；框架直接读自己的数据库，所以换机、清缓存都不影响择跑结果。
2. **`grep` 由框架侧按用例名与 tags 预筛，逐调用不透传官方 `--grep`**：框架是逐用例调引擎，官方 `--grep` 只匹配测试标题，透传会**二次过滤**（tag-only 的 `@smoke`、带锚点的 `^…$` 会被筛成 0 项 → `ENGINE_ERROR`）。所以 `buildEngineOptions` 不发射 `selection` 键，`run.options.selection` 仍原样留档供审计。
3. **`changed` 是「用例快照级」，不是官方 `--only-changed` 的文件级**：
   - 粒度 = **用例**；判据 = 快照 sha256（`mode / steps / code / tags / config / dataset(列与行) / semantics / structureBaseline`，**刻意不含 `name`/`description`** —— 改名不改变执行行为）；上次运行里没有该用例 = 变化。
   - **完全不依赖 git**；**不支持 `since`**（框架级语义下没有 git 基线，显式传就 `422` 说清楚，不静默忽略）。
   - 基准 = **同目标最近一次终态运行**，不是 git 引用。官方 `--only-changed` 面对 `.gitignore` 里的动态 spec 会选 0 项（最坏是「0 用例静默通过」），所以这里是**语义替换**，不是删测试。

**留档与可解释性**：`run.options.selection` 原样留档（`mode` / `grep` / `since`）；每条择跑还产 `notes` 写进 `run.diagnostics.warnings`（例：「本次择跑：changed（基准运行 `run_x`）：2/9 个用例的快照发生变化」+「未变化的用例本次没有执行，不能当通过」）。**绝不把子集运行伪装成全量绿。**

```jsonc
// 只复验上次失败项（跨机器有效，不吃官方 last-run 缓存）
{ "target": { "kind": "case", "caseId": "case_x" },
  "options": { "selection": { "mode": "lastFailed" } } }

// 只跑打了 @smoke 的用例（框架侧预筛，不是官方 --grep）
{ "options": { "selection": { "mode": "grep", "grep": "@smoke" } } }

// 只跑「用例快照」变了的用例（不依赖 git，不支持 since）
{ "options": { "selection": { "mode": "changed" } } }
```

## 12. 分片与合并（shard + blob + merge-reports）

**怎么开**：`options.shard: { current, total }`，例如 `1/4`、`2/4`…**每个分片各提交一次运行**。

| 你会看到 | 含义 |
|---|---|
| 每个分片一条独立 run | 分片在 **api 层按用例切分**（每用例/每行一次引擎调用）；**逐调用不传官方 `--shard`**（官方 shard 只用于批模式，**当前未启用**） |
| `run.shards[]` | 分片明细 `current / total / blobPath / status`（`pending` / `running` / `passed` / `failed` / `missing`） |
| `merged-html-report` 产物 | 一批全部终态后，由 api 调 `mergeShardBlobDirs` 把各分片 blob 交给官方 `playwright merge-reports`，产出 `<workspace>/merged-report/index.html`（`contentType: text/html`） |
| `run.mergedPartial = true` | 合并**不完整**（缺分片 / 合并失败 / 未解析到 CLI）；**只标注，不改判**任何分片 run 的 status |

**一批怎么算 + 何时合并**：

- **一批**（batch）= 同 target + 同 `shard.total` + 各 `current` 覆盖 `1..total`。
- 合并在**收口那片终态之前同步执行**（不异步、不延后）；**分片自己的 JSON 才是结果来源**，统一报告只是更好看的汇总。

**三条纪律（决定你怎么理解失败）**：

- **合并失败/缺片只标 `mergedPartial`，不改判**：不把 passed 变 failed，也不伪造成功。
- 合并**失败或跳过时必须清掉本次输出目录**（否则上一轮残留的 `index.html` 会变成本次的假产物）；只清理「不存在 / 空 / 框架自有」三类目录，**绝不** `rm -rf` 用户目录。
- 官方 `merge-reports` 只接受**单个目录位置参数**，且必须 `--config` 传 `reporter=html` 的配置 —— 这两点由框架处理，你不要自己拼命令。

**使用纪律**：

- **一个 target 同一时刻只应有一批同 `total` 的分片**：批的判定只看「target + total + current 覆盖 1..total」，同时提交两批会被当成同一批（互相抢收口与合并）。
- 分片成员少于分片数时（例：只有 1 个用例、提交 `2/2`），该分片**不调引擎**、判 `passed` 且 `items` 为空，并留 warning（「本分片（2/2）没有成员：用例数 1 < 分片数 2，未调用引擎」）。

```jsonc
{ "target": { "kind": "suite", "suiteId": "suite_x" },
  "options": { "shard": { "current": 1, "total": 4 } } }
```

## 13. flaky 台账与预算

三个东西**别混**（混了就会互相打架）：

| 名字 | 看什么 | 默认 |
|---|---|---|
| 既有 `failOnFlaky` | 本次**有没有** flaky 项（有就判失败） | 关；P1 **一字未改** |
| **flaky 台账**（只读） | 以官方 JSON `status=flaky` 为源（`run_items.outcome=flaky`），按用例/按步骤聚合近 N 次 run | 只读视图，不影响判定 |
| **flaky 预算**（门禁） | 本次 flaky **率**上限 / 是否**禁止重复 flaky** | 不设 = 行为与 P0 完全一致（显式 opt-in） |

**读台账（两个只读端点）**：

- `GET /api/v1/runs/{runId}/flaky-summary?window=N`：本次 flaky 明细 + 用例榜 + 步骤榜 + 预算结论；`window` 缺省 **10**、上限 **50**。
- `GET /api/v1/cases/{caseId}/flaky-history?window=N`：单个用例近 N 次的 flaky 历史。

**开预算**：

```jsonc
{ "options": { "flakyBudget": {
  "maxRate": 0.02,       // 本次 flaky 率 > 2% 即判失败（0..1）
  "forbidRepeat": true   // 同一用例「上次出现时也 flaky」→ 本次再 flaky 就判失败
} } }
```

**四条口径（最容易误读）**：

1. **率按用例自身项算**：分母是本次判定的项数（`expected+unexpected+flaky+skipped`），不是只数失败项 —— 否则 1 个 flaky 在 3 个用例和 300 个用例里都是 33%，失去意义。
2. **预算只在 `passed` 时上调为 `failed`**：`run.error.code = FLAKY_BUDGET_EXCEEDED`，`error.detail.reasons` 带全部判据。这是**运行级码**（`run.error.code` 是自由字符串），**不进 58 项 `ERROR_CODES`**。
3. **`forbidRepeat` = 同一用例在它上次出现时也 flaky**（**用例级**回溯），**不是**「同目标上一次 run 里有 flaky 项」。分片批里排除「本次 + 同批兄弟分片」，否则分片下这条规则形同虚设。
4. **summary 与门禁同源**：run 已被判 `FLAKY_BUDGET_EXCEEDED` → summary 直接复述门禁当时的结论（`reasons` 与 `run.error.message` 去前缀后逐字一致）；否则用同一个 `evaluateFlakyBudget` 实时判定。**已判失败的运行上不会出现「未超预算」。**

## 14. Fact Base（事实基线）与结构基线

**写**：`PUT /api/v1/systems/{systemId}/facts`

```jsonc
{ "url": "https://erp.example.com/credit/open",
  "ariaSnapshot": "- heading \"资信开户\"\n- textbox \"客户名称\"",
  "keyLocators": ["role=textbox[name=客户名称]", "role=button[name=保存]"] }
```

- `domSignature` 可不给：不给就按 `ariaSnapshot` 派生（同一份快照 → 同一指纹，可复现）。
- `capturedAt` **不能写成未来时间**（超过当前时间 5 分钟 → `422` 且**不写入**，否则这条基线永远不过期）。

**读**：

- `GET /api/v1/systems/{systemId}/facts?url=…`：单条事实；**读不到就 `404` / 空列表**，不拿「最像的那条」糊过去。
- `GET /api/v1/systems/{systemId}/facts/history?url=…`：历史快照链，用来回答「结构什么时候变的」。

**什么时候算 stale —— 只有两条依据**（不因为「最近没用过」判过期）：

1. **TTL**：缺省 **7 天**，`PW_FACT_TTL_DAYS` 可配（0..365；设 0 表示永不过期，仅调试用）；
2. **`domSignature` 变化**。

**history 记什么**：

| 场景 | 记什么 |
|---|---|
| 结构指纹变了 | `DOM_SIGNATURE_CHANGED` |
| **指纹未变但内容变了**（显式给的指纹太粗/写错） | `CONTENT_CHANGED`（否则旧快照会被静默覆盖，历史链断在「指纹说没变」这句话上） |
| 内容与指纹都没变 | **只刷新 `capturedAt`**，不产生 history（不制造假变更） |

**双写**：DB 是索引（可查询/可比），文件是证据（`<dataDir>/facts/`：`.yml` 人读 + `.json` 元数据）；**写盘失败不阻断落库，但绝不谎报「写了」**（`file: null`）。

**结构基线怎么用起来**：`case.structureBaseline = true` → 只用**存在且未过期**的事实，用既有的 `expect.toMatchAriaSnapshot` 生成**结构断言**（容差与超时见 §17）；取不到时把**可读理由**（「该 URL 没有事实」/「事实已过期」）写进运行诊断，**不静默跳过**让你以为生效了。

## 15. 定位 lint 与 step 字段校验（两道不同的门）

两件事别混：

| 机制 | 解决什么 | 形态 |
|---|---|---|
| validate 的定位**预检**（`resolveCheck`） | 这条定位器**现在命中几个**（动态 `locator.count()` 真求解） | `diagnostics[]`；`AMBIGUOUS_TARGET` / `TARGET_NOT_FOUND` → `422 VALIDATION_FAILED` |
| 定位 **lint**（`locatorLint`） | 这条定位器**写法本身有多脆弱**（**纯静态**，不开页面、不执行 JS） | `warnings[]`；4 条规则 |

**lint 档位**：`options.validate.locatorLint = off | warn | error`，缺省 **`warn`**（单点取值 `resolveLocatorLint()`）。

- 规则来自 `case.locatorPolicy`（缺省 `maxNthChain=2`、`maxCssDepth=4`、`preferTestId=true`、`forbidBareText=false`）。
- 告警码：`LOCATOR_LINT_NTH_CHAIN` / `LOCATOR_LINT_CSS_DEPTH` / `LOCATOR_LINT_PREFER_TEST_ID` / `LOCATOR_LINT_BARE_TEXT`。
- 位置：`suggestion` 自带「文件:行」——NL 行号优先（`stepOrigin`），没有就退回 `steps[i]`，**绝不猜行号**。
- **`error` 档在建工作区之前就 `422`**：`422 VALIDATION_FAILED`，`details[].path = steps[i]`（例：`steps[1]`），**不建工作区、不会真的开始跑**。
- lint **只报告、不改写** steps / 定位器（自动改写等于替你改用例）。

**step 字段白名单**（`INVALID_STEP`，422）：`stepSchema` 是 `.strict()`（未声明键在形状层就被挡），语义层再按**动作白名单**拒收「键合法但该动作不用它」的字段：

- `allowed = { id, action, target } ∪ ACTION_META[action].fields ∪ { label, timeoutMs, strictMode }`；
- 越界 → `422 INVALID_STEP`，message 形如「第 N 步（clockResume）不接受 ms（该动作没有这个参数，传了不会生效）」；
- 反例：`clockInstall+ms`、`clockResume+ms`、`click+value`、`click+targetTo`、`goto+width` 全部拒收；`dragTo.targetTo`、`screenshot.fullPage` 与通用 `label/timeoutMs/strictMode` 不受影响。

> 纪律：**传了不生效就拒收**，不许静默穿透。写 steps 时只给该动作声明的字段。

## 16. 证据包与失败诊断（不打开 trace 也能判断）

**失败 run 自动产出 `evidence-bundle`**（成功用例**零**证据产物）：

- 路径 `evidence/case_<n>/evidence.zip`，`contentType: application/zip`；
- **四条目**：`aria.yml`（现场无障碍树）+ `console.txt` + `network.json` + `manifest.json`；
- **空内容写占位**（空文件也在 zip 里有一条，不是缺条目）；
- **证据类产物 `sizeBytes` 必然 > 0**：0 字节**不登记**（宁可没有产物，也不给空壳）；
- 另产出 `aria-failure`（`text/yaml`，失败现场 aria 快照，机器可读）。

**诊断 `runItem.diagnosis`**（仅失败项）：

- `category`：**7 类**确定性归类 `STRICT_MODE_VIOLATION` / `ACTIONABILITY_INTERCEPTED` / `TIMEOUT_WAIT` / `NET_ERROR` / `ASSERTION_MISMATCH` / `NAVIGATION` / `AUTH`，规则都没命中才落 **`UNKNOWN`** 兜底（不硬塞类别）；
- `evidence[]`：命中的错误串 / 状态码 / 选择器原文；
- `recommendations[]`：可直接照做的中文建议；
- 这是**规则计算**（`verdictBasis=computed`），**不是 LLM 归因**。

```bash
API=${PW_API_BASE:-http://127.0.0.1:8787}

# 失败项：看 outcome=unexpected 的 diagnosis（category / evidence / recommendations）
curl -s "$API/api/v1/runs/$RUN_ID/items"

# 产物：找 kind=evidence-bundle（失败）与 aria-failure，再 GET /api/v1/runs/{runId}/artifacts/{artifactId}/content 下载
curl -s "$API/api/v1/runs/$RUN_ID/artifacts"
```

## 17. 快照基线（视觉 / 结构）

**run options 三件套**（run 与 case **共用同一 schema**，容差口径只有一处）：

| 选项 | 取值 | 说明 |
|---|---|---|
| `expect.toHaveScreenshot.*` | `maxDiffPixels`(0..100000) / `maxDiffPixelRatio`(0..1) / `threshold`(0..1) / `animations`(disabled\|allow) / `caret`(hide\|initial) / `scale`(css\|device) / `stylePath` | 视觉断言容差（官方同名键） |
| `expect.toMatchAriaSnapshot.timeoutMs` | 0..120000 | 结构断言超时（**官方键名是 `timeout`**，映射在 `automation/runner/config.ts`） |
| `expect.timeoutMs` | 100..120000 | 根级 `timeout` |
| `snapshotPathTemplate` | string 1..4096 | 官方 `snapshotPathTemplate`；不给就用官方默认布局 |
| `updateSnapshots` | `none`（缺省）/ `missing` / `all` | 官方 `--update-snapshots` |

**门禁**：`updateSnapshots` **非 `none` 必须在请求体传 `confirm: true`**，否则 `428 CONFIRM_REQUIRED`，且**不落库、不建工作区、不写文件**。

```jsonc
{ "target": { "kind": "case", "caseId": "case_x" },
  "confirm": true,
  "options": { "updateSnapshots": "all",
    "expect": { "toHaveScreenshot": { "maxDiffPixelRatio": 0.01 } } } }
```

**更新后逐文件登记**：`GET /api/v1/runs/{runId}/baseline-changes` → `200 { runId, items: [...] }`（一次返回全部台账行，**没有分页与 total**），每条含 `caseId` / `path` / `change` / `sha256` / `sizeBytes` / `mode` / `createdAt`：

- `added`：本次扫到某基线文件，而台账里没有该路径的上一版（「删了又加」也落 added）；
- `updated`：有上一版且 **sha256 不同**（只改 mtime 不算）；
- 内容 sha256 相同 → **不落台账**（不是第四态）；
- `removed`：**只在三条件同时成立**时记 —— ① `updateSnapshots=all` ② 未分片 ③ 本用例本次全部 `expected` 且确有产出项。missing 模式、分片、用例失败时**一律不记**（每次运行都是全新工作区，「这次没生成」≠「历史基线被删」）。

**框架不自动 commit 基线**：基线文件只写进本次运行工作区 + 台账；你要自己复核三态清单，认可后再自行提交（防止「改基线蒙过缺陷」）。

## 18. 能力速查表（能力 → 选项/端点 → 适用场景）

| 能力 | 对应 run option 或端点 | 适用场景 |
|---|---|---|
| 定位预检（命中几个） | `POST /api/v1/cases/{caseId}/validate?resolveCheck=on\|off` → 响应 `diagnostics[]` | 写 steps 前确认定位唯一/可达；多命中在建单前被 `422` 拦下 |
| 择跑 `lastFailed` | `options.selection:{mode:"lastFailed"}` | 改完 bug 只复验上次失败项（换机/清缓存不影响） |
| 择跑 `grep` | `options.selection:{mode:"grep",grep:"@smoke"}` | 冒烟集、按标签分组（框架侧按用例名与 tags 预筛） |
| 择跑 `changed` | `options.selection:{mode:"changed"}` | 只跑用例快照变了的用例（不依赖 git、不支持 since） |
| 分片 | `options.shard:{current,total}` | 大套件并行切片，每片一条 run |
| 统一报告 | 批收口自动合并 → `merged-html-report`；`run.shards[]` / `run.mergedPartial` | 分片跑完后看一份 HTML，且能看出是否缺片 |
| flaky 台账 | `GET /api/v1/runs/{runId}/flaky-summary?window=N`、`GET /api/v1/cases/{caseId}/flaky-history?window=N` | 排查不稳定用例、按用例/步骤维度看趋势 |
| flaky 预算 | `options.flakyBudget:{maxRate,forbidRepeat}` | CI 卡「flaky 率」与「同一用例重复 flaky」 |
| Fact Base 写/读 | `PUT /api/v1/systems/{id}/facts`、`GET /api/v1/systems/{id}/facts?url=` | 固化页面事实，减少重复探索与 heal |
| Fact 历史 | `GET /api/v1/systems/{id}/facts/history?url=` | 回答「页面结构什么时候变的」（含 `CONTENT_CHANGED`） |
| 结构基线 | `case.structureBaseline:true`（消费 Fact Base） | 用 aria 快照做结构回归 |
| 定位 lint | `options.validate.locatorLint:"off\|warn\|error"`（缺省 warn） | 提前发现脆弱写法；`error` 直接在建工作区前拦 run |
| step 字段白名单 | 建单/校验时自动（`422 INVALID_STEP`） | 防「传了不生效」的字段被静默忽略 |
| 证据包 | 失败自动 → `evidence-bundle`（`evidence/case_<n>/evidence.zip`）+ `aria-failure` | 不开 trace 判断是页面结构/文案问题还是数据问题 |
| 失败诊断 | `runItem.diagnosis`（`GET /api/v1/runs/{runId}/items`） | 7 类确定性归类 + 可照做的建议 |
| 视觉容差 | `options.expect.toHaveScreenshot.*` | 截图断言按容差而不是逐像素 |
| 结构断言超时 | `options.expect.toMatchAriaSnapshot.timeoutMs` | aria 快照断言放宽超时 |
| 快照路径模板 | `options.snapshotPathTemplate` | 自定义基线文件布局 |
| 更新基线 | `options.updateSnapshots:"missing\|all"` + body `confirm:true` | 意图性更新基线（无 confirm → `428`） |
| 基线变更台账 | `GET /api/v1/runs/{runId}/baseline-changes` | 人工复核三态后自行提交（框架不 commit） |
| 时间仿真 | steps 里 `clockInstall` / `clockFastForward` / `clockRunFor` / `clockPauseAt` / `clockResume` | 到期、账期切换、定时任务等「跟时间有关」的用例 |
| 数据驱动 | 请求体 `datasetId` + steps 里的 `{{列}}` | 一个用例跑多行数据 |
| 登录态 | `GET /api/v1/systems/{systemId}/auth`、`GET /api/v1/auth/status?systemId=`、`options.authProfileId` | 运行前确认/覆盖登录态（见 §2 第 1 步） |
| serial 零重试 | `case.serial` | 单据唯一性/串行链；冲突 `422 SERIAL_CONFLICT` |

### 口径与门禁（数字对得上才算数）

| 指标 | 值 |
|---|---|
| 动作总数 | **78**（v1 18 + v2 增量 60；P1 新增 clock 五动作，73 → **78**） |
| 官方成员对齐 | **475**（436 成员 + 39 配置键），覆盖率 **100.00%**，未归类/陈旧映射 **0/0** |
| 错误码 | **58** 项（只追加、禁改名；`ERROR_CODES.length === 58` 由单测锁定） |
| 单元测试 | **1265 passed + 1 skipped**（131 文件；唯一 skip = 真实 Chromium 定位探针） |
| 端到端 | **68 passed**（`tests/e2e`，`workers:1 / retries:0`，无 retry/flaky） |
| parity 报表 | 动作 **78**；`node scripts/gen-parity-report.mjs --check` 必须退出码 0 |

> 数字来源：`docs/p1-delivery.md`（G2 / G4 / G5 / G6 实测）。动作清单一律以 `references/action-catalog.md` 为准；**不要凭记忆写 73**。