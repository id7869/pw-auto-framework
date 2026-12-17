---
name: pw-auto-test
description: 通过本机 pw-auto-framework API 用自然语言驱动 Playwright 测试：预检（含登录态预检：先解析被测系统与 auth/status 再运行）→NL 用例→生成任务→官方 planner/generator/healer→submit/accept→validate→run→逐行与产物报告；并支持业务语义（多步骤组合复用 + NL 维护）与本地用例集目录同步（scripts/workspace.mjs）；同时覆盖 P1 能力：择跑（lastFailed/grep/changed）、分片与合并报告、flaky 台账与预算、Fact Base 与结构基线、页面时钟（page.clock）、定位 lint 与 step 字段校验、失败证据包与七类诊断、视觉/结构快照基线。Use when the user wants to create, run, or repair Playwright tests in a local pw-auto-framework workspace.
version: 1.3.0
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
- **本文档的阅读契约（渐进披露）**：`SKILL.md` 只放**核心编排流程（§0–§3）+ 硬性边界 + 章节索引**；字段表 / 命令 / 边界明细在 `references/` 下（§10 索引给落点）。「`SKILL.md` ≤ 400 行」是 `scripts/verify.mjs` 的硬门禁，**不得靠删信息达标**。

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
   > - `sessionStorage` 承载 token 的站点（v5 已支持）：`setup` / `local-browser` 会自动采集侧路种子并在业务 steps 运行期注入，**用例里不要再写登录步骤**；`cli` 通道不产种子（这类站点用 `setup`/`local-browser`），`upload` 可带 `sessionStorage`。种子不可用时看 `sessionStorageNotice`（`AUTH_SESSION_SEED_INVALID` / `AUTH_SESSION_STORAGE_EMPTY` / `AUTH_SESSION_ORIGIN_MISMATCH`，不阻断运行）。
   > - 未实现（不要承诺）：**MCP 抓取未实现**（403 `CAPABILITY_DISABLED`，`meta.capabilities.auth.capture.mcp=false`）、**extension 通道未接**（仅 `cdp`）、refresh 仅 `local-browser`。详见 `references/auth-profiles.md`。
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
> `expect` / `snapshotPathTemplate` / `updateSnapshots` / `validate.locatorLint`），全部**可选、只增不改**；逐节见 §10 索引与 `references/p1-capabilities.md`。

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
3. **降级 code 仅限「不可声明化」能力**（契约口径 `FALLBACK_CLASSES` 共 **8 个值** = 7 类「不可声明化」+ `notApplicable`（与 steps 语义无关）；机器判定见 `packages/contracts/src/parity.ts`，人读判定见 `references/locator-capability.md` §5）：
   - 任意 JS 执行：`evaluate` / `waitForFunction` / `addInitScript`（官方安全边界，steps 永不暴露 JS）；
   - 运行时数据驱动的**动态循环/分支**（次数或分支取决于运行期读到的页面数据）；
   - **自定义 fixture** 及其依赖注入；
   - `expect.poll` 之类的轮询断言；
   - **HAR 精细编辑**（`routeFromHAR` 的按请求改写）；
   - `webServer` / `globalSetup` / `globalTeardown` 级别的编排（框架不代管被测服务与全局钩子）；
   - 上述之外的**其余能力已全部结构化**：右击、文件上传、拖拽、派发事件、键盘鼠标原语、iframe、多标签页、
     网络拦截（route/unroute）、`.first()/.nth()/.last()/.filter()/.and()/.or()` 与子定位、22 条断言（含 soft）、
     等待/存储/仿真/取证/API 请求 —— **一律写 steps（83 个动作见 `references/action-catalog.md`），不得降级**。
   - **降级必须留理由，理由进指标**：每条 code-only 在 `packages/contracts/src/parity.ts` 里都要显式写 `fallbackClass`（`FALLBACK_CLASSES` 之一）+ 中文 `why`，**没有默认值兜底**；`notApplicable`（与 steps 语义无关）也算一条理由，但不许拿它掩盖「其实能声明化」的成员 —— 同族已有 step 的成员必须写 why，否则算「邻域静默降级」进对齐门禁。
   - **口径纪律（双指标）**：`100%` 不许裸报。**归类率**（`classificationRate`，兼容别名 `coverage`）只保证「每个官方成员有唯一归属」；**可声明化覆盖率**（`declarableCoverageRate`）保证「能用 steps 编出来」（`equivalence=exact` 且可编译 / 可声明化成员，`partial`/`tool-only`/`code-only` 不计入分子）。两条必须并列，详见 `references/p0-gates.md` §19.1。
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
- 逐行报告模板与数据源格式见 `references/data-driven.md`。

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
- `references/action-catalog.md`：**83 个动作的字段/官方 API/示例（由 contracts 生成，`gen-parity-report.mjs --check` 门禁）**
- `references/api-cheatsheet.md`：端点、请求体、错误码、基线数字
- `references/data-driven.md`：数据集、逐行报告
- `references/agent-handoff.md`：planner/generator/healer 与官方模板来源
- `references/harness-matrix.md`：三 harness 放置与边界
- `references/auth-profiles.md`：登录态档案、三策略、抓取通道与失败处置（先解析系统再运行）
- `references/troubleshooting.md`：常见错误与离线诊断
- `references/workspace-layout.md`：本地用例集目录（`_meta.json`、front-matter、六态、`.pw-sync.json`、安全边界）
- `references/p1-capabilities.md`：**P1 能力明细（§10–§18 原文：择跑/分片/flaky/Fact Base/lint/证据包/快照基线/能力速查 + 口径数字表）**
- `references/p0-gates.md`：**P0 机器判据明细（§19 原文：双指标/归因两维/证据门/升级门禁/通道矩阵/预检）**
- `templates/`：官方 `--prompts` 同构模板（带来源注释）；另有两份**操作模板**（非官方产物）：`templates/evidence-gate.md`（下结论前的证据自检）、`templates/probe-matrix.md`（通道矩阵记录与判读）

---

## 10. 章节索引（§11–§18 明细在 references/p1-capabilities.md）

> 本节只留**结论与入口**；字段表 / 命令 / 边界原文在 `references/p1-capabilities.md`（小节号 §10–§18 **原样保留**）。
> 这样拆是为了守住 `scripts/verify.mjs` 的 `SKILL.md:<=400-lines` 硬门禁（渐进披露），**没有删减信息**。

| 想知道 | 去哪读（`references/p1-capabilities.md`） |
|---|---|
| 择跑三模式（all / lastFailed / grep / changed）与三条必记口径 | §11 |
| 分片与统一报告（`merged-html-report` / `mergedPartial` 三态） | §12 |
| flaky 台账与预算（`failOnFlaky` / 台账 / 预算 三者别混） | §13 |
| Fact Base 与结构基线（TTL + `domSignature` 两条过期依据） | §14 |
| 定位 lint 与 step 字段白名单（`422 INVALID_STEP`） | §15 |
| 证据包与失败诊断（`evidence-bundle` 四条目 + 7 类 `diagnosis`） | §16 |
| 快照基线（`expect` 三件套 / `updateSnapshots` + `confirm` / 台账三态） | §17 |
| 能力速查表（能力 → 选项/端点 → 适用场景） | §18 |
| 口径数字（动作 83 / 双指标 / 错误码 63 / 单测 1478 / e2e 68） | §18 末尾「口径与门禁」 |

**最常用的几个入口**（完整字段见上表）：择跑 `options.selection`、分片 `options.shard`、flaky 预算 `options.flakyBudget`、
定位 lint `options.validate.locatorLint`（`off|warn|error`，缺省 warn）、快照 `options.expect` / `snapshotPathTemplate` /
`updateSnapshots`（非 `none` 必须 `confirm:true`，否则 `428`）。

## 19. P0 机器判据（结论级摘要；§19.1–§19.8 明细见 references/p0-gates.md）

> **定位**：§10–§18 解决「能力有没有」，本节解决「**判定算不算数**」。判据全是**纯规则**（无 LLM、无网络、无 IO）。
> 字段表、六条不变量、14 条规则码、复核命令在 `references/p0-gates.md`（小节号原样保留）。

- **双指标（§19.1）**：**归类率** `classificationRate`（475/475 = 100.00%，`coverage` 是兼容别名）与**可声明化覆盖率** `declarableCoverageRate`（280/280 = 100.00%）**必须并列**；六条不变量任一不满足 → `gate.ok=false`（**没有 HTTP 抛出点**：拦截在 `gen-parity-report.mjs --check` 退出码 1，见 `references/p0-gates.md` §19.1）。禁止裸报一个 100%。
- **归因两维（§19.2）**：维度 6 类（channel / timing / data / environment / product / unknown）× 信号 6 个；`unknown` 时 `signals` 必空、`note` 以「证据不足」开头；只给失败项产出。**现状（t28/t40/t48 后）**：finalize 会把已采证据喂进规则 —— 本 run 的通道矩阵 → `contrastCells`，矩阵每格 `netRequests` + 动作后 DOM 变化 → 网络/交互态，`preflight` 的 browser 矩阵 → 直连对照，`attempts[]` → 时序；**没有矩阵时这几类仍是 `null`**（不填 0/false）。**「手工 6 场景对照集」（4 可判 + 2 按纪律 unknown）≠ 方案 §10 的「6 个真实 run 回放 ≥5 正确归因」——后者未达成**（`docs/AUTONOMY_DELIVERY_P0.md` §6.1）。
- **证据门（§19.3）**：`options.evidenceGate` 申报「结论 × E1–E4 × 可复现 ≥3」；`productDefect` 必须 E1+E2；建 run 前 enforce 违规 → `422 EVIDENCE_GATE_UNMET`（不建工作区、不占名额），finalize 再判一次。**E1 的方向按结论区分（t48）**：`productDefect` 要「全通道失败」矩阵、`automationChannel` 要「存在可通过通道」，**不是一律要求 `verdict=channel`**；E3/E4/unstable 不要求矩阵。`contrastMatrixRef` 支持 `matrix:<runId>` / `run:<runId>` / `case:<caseId>` / 裸 id，按 ref **精确解析**后校验内容（解析不到 → `EVIDENCE_MATRIX_REF_UNRESOLVED`）。**矩阵完整性是前置**（t54）：`cells` 非空、覆盖**定位通道** `role`/`dispatch`/`coord`（= `ESCALATION_CHANNELS` 去掉等待通道 `networkWait`，与 `MATRIX_REQUIRED_CHANNELS` 同源）、`matrix.repeat ≥ 3` 且每格实测 `pass+fail ≥ 3`（plan P3「三次一致」）；不完整 → `EVIDENCE_MATRIX_INCOMPLETE`，**方向判定直接跳过**（空矩阵/单通道/只跑 `networkWait` 都不是「全通道失败」）。**结论不会由框架自己产出**。
- **升级门禁（§19.4）**：阶梯 `role`→`dispatch`→`coord`→`networkWait`；`POST /api/v1/runs/{runId}/escalations` → 201 放行 / `409 HEAL_ESCALATION_REQUIRED`（该升级，给 `nextChannel`）/ `409 CHANNEL_EXHAUSTED`（预算冻结 + 通道诊断报告）。阈值 = `maxAttemptsPerRound-1`（默认 2 → 第 3 次必须换通道）。**重跑同样受约束**：`POST /api/v1/runs` 建 run/重跑也会被 409 拦（同用例同通道连续失败达阈值；`details` 给 `caseId`/`nextChannel`/`attemptsAtChannel`，不占排队名额）。
- **副作用断言（N3 / P1-1）**：steps 新增 `expectNetworkSideEffect`（等业务请求，官方 `waitForRequest` 收敛）与 `expectDomMutation`（可见文本变化，官方 `waitForFunction` 收敛）——「输入了但没发出业务请求」现在能直接断言，不必人看日志。
- **通道矩阵实探（N2 / P1-2 / t36）**：`POST /api/v1/runs/{runId}/probe`（缺省 repeat=3，四通道 role/dispatch/coord/networkWait 真驱动浏览器；**请求不完整 → 422 `VALIDATION_FAILED` 且不落库**（`details[].path='probe'`；`services/evidence-gate.ts:302-327` + `services/runs.ts:1264-1274`，测试 `contrast-matrix.test.ts:132`）：`cells: []` / 显式 cells 缺定位通道 / `repeat<3`）与 `GET /api/v1/runs/{runId}/contrast-matrix`。矩阵**幂等常驻**：已有就回放、不重跑不覆盖（**所以「矩阵不完整」的补救是另建 run 再跑 probe**，不是在同一 runId 重试）；执行器不可用（`PW_CONTRAST_PROBE=off` 或浏览器起不来）→ **501 且不落半成品矩阵**（绝不把浏览器挂掉伪装成「所有通道都失败」）。`verdict` = `channel` / `unstable` / `noContrast`；证据门的 E1 现在可**直接由矩阵提供**（`contrastMatrixRef` 写 `matrix:<runId>` 或 `run:<runId>`）；方向按结论区分：`productDefect` 要全通道失败、`automationChannel` 要存在可通过通道（§19.3）。
- **C1 升级控制器（P1-4）**：`POST /api/v1/runs/{runId}/escalate` → **202 + decision**（`fromChannel` / `nextChannel` / `round` / `dimension` / `signals` / `reason` / `missingEvidence` / `budget` / `report` / `nextAction`）；预算只按「该用例最近一次失败 run」取（请求参数无效）；`dimension=product` 一律 **stopped**（C1 不下产品结论）；矩阵缺失时先自动补跑一次 probe 再判（t30 时代则是 stopped `no_attribution`）。
- **预检门禁（§19.6）**：`options.preflight.mode`（`off|warn|enforce`，缺省 enforce）→ 五腿（repo / deps / browser / auth / dataset）任一 fail → `422 PREFLIGHT_FAILED`（`details.path = preflight.<腿>`）；`run.preflight` 可回读；`rootSource` 非 `auto` 必须告警留痕。**限定**：`browser` 腿缺省**已启用**（t37 起 opt-out：只有 `PW_PREFLIGHT_BROWSER=off`/`0`/`false` 才关；`NODE_ENV=test` 且未显式开启时关闭以省资源）。首次探测是 fire-and-forget（当次该腿 `warn`），后台落 60s 缓存后同 origin 的后续建 run 会拿到真结论（真失败 → `422`）；**`proxyMode` 已在预检侧实现**（`runOptions.preflight.proxyMode = system|direct`：`direct` 时只探 direct 档并给「绕代理」fixHint；**运行期 `use.proxy` 仍未消费该开关**）。见 `references/p0-gates.md` §19.6。
- **度量端点（B2 / t49）**：自动闭环率有只读端点 `GET /api/v1/metrics`（**用例链路、全库**，取数仍是 `AUTO_CLOSE_RATE_SQL`；`failedCases=0` → `rate=null`，不编 0%）；看板其余三类指标仍是「最近 N 次运行」的**窗口**口径，**窗口 ≠ 全库**。

**三条最容易误读**（完整表见 `references/p0-gates.md` §19.7）：没有 `attribution` ≠ 没问题；没有 `evidenceGate` ≠ 证据充分；
`preflight.verdict=pass` ≠ 五条腿都没问题（`warn`/`skip` 的腿没有被证明）。
