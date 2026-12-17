# pw-auto-framework

> 面向普通用户的中文 Web 自动化测试平台：**用中文业务句子写用例（NL-first，不选动作），保存/生成/运行全部在浏览器里完成**。底层把「用例 + 数据集」确定性编译成官方 `@playwright/test` 规格并执行，把官方 JSON 报告与产物沉淀为**运行历史、回归基线与失败归因**；同时把官方 **MCP / CLI / planner·generator·healer 三 Agent** 以「可交接、可审计」的方式交由外部 coding agent（**仅 claude / codex / deepseek 三入口**）驱动。
>
> NL→steps 的转化**由外部 agent 完成**（一份静态通用 skill `skills/pw-auto-test/`，用户自行复制到 harness 的 skills 目录，框架不安装、无安装 API、无 MCP 手工配置）；框架只负责用例存储、生成任务、校验、执行、证据与回归。
>
> **P0 + P1 能力已落地**：证据包与失败诊断、定位预检与 lint、视觉/结构快照基线、择跑、分片汇总、flaky 台账与预算、事实基线、页面时钟（入口与口径见 §2 能力地图）。
>
> 文档导航：[用户指南](docs/USER_GUIDE.md) · [登录态（AUTH）](docs/AUTH.md) · [业务语义（SEMANTICS）](docs/SEMANTICS.md) · [skill 使用指南](docs/SKILL_USER_GUIDE.md) · [API 契约](docs/api-contract.md) · [P1 交付清单](docs/p1-delivery.md) · [P1 验证取证](docs/verification/p1-verification.md) · [项目架构图](ARCHITECTURE.html) · [通用 skill 架构图](SKILL_ARCHITECTURE.html) · [官方 Playwright 套件架构](PLAYWRIGHT_SUITE_ARCHITECTURE.html) · [通用 skill](skills/pw-auto-test/SKILL.md)。
>
> **本框架不内置任何 LLM**：用例规划、用例生成、失败修复由**外部** coding agent（Claude Code / Codex / DeepSeek Harness 三个入口）依据官方 Agent 定义完成；本框架负责**执行、证据与回归**。

---

## 1. 官方能力边界（唯一承重）

| 官方能力 | 本框架用法 | 来源 |
|---|---|---|
| **Playwright Test**（`playwright test`） | 执行回归：编译产物是官方规格（`test.describe`/`test`/`test.step`/`expect`），`--reporter json` 为唯一入库契约 | <https://playwright.dev/docs/test-cli> |
| **Playwright CLI**（`playwright cli`） | **动态对齐**官方命令目录（启动/取证/存储/网络/跟踪等 70+ 命令）：安装类与 `config-print` 永久拒绝，`run-code`/`eval`/`attach` 需 confirm + `PW_ENABLE_UNSAFE_TOOLS` | <https://playwright.dev/agent-cli/introduction> |
| **Playwright MCP**（`playwright mcp`） | **动态对齐**：运行期可用工具 = 官方 `tools/list` ∩ 非拒绝集（实测 72 工具 / 协议 2025-06-18），unsafe 工具三重闸门（`PW_ENABLE_UNSAFE_TOOLS` + confirm + 精确名单） | <https://playwright.dev/mcp/introduction> |
| **定位与动作表达力**（Locator 链式 API） | steps 覆盖官方 Locator 的声明式子集：**12 个定位族 + 8 个管道算子**（nth/first/last/filter/and/or/child/frame）+ **83 个动作**（P1 新增 clock 五动作，归入官方 `page.clock`；P0 新增坐标/触屏五动作：`mouseClick` / `mouseDown` / `mouseUp` / `tap` / `locatorTap`，其中 `tap` 与 `locatorTap` 需 context `hasTouch: true`）；parity **双指标：归类率 100.00%（475 成员）+ 可声明化覆盖率 100.00%，动作 83 个**；code-only 的降级理由按契约 `FALLBACK_CLASSES` 登记（7 类「不可声明化」+ `notApplicable`＝与 steps 语义无关） | 本框架 contracts v3（P0/P1 两轮只增不改；机器可读报表见 [docs/CAPABILITY_PARITY.md](docs/CAPABILITY_PARITY.md)） |
| **三个原生 Agent**（`playwright init-agents`） | 生成官方 planner/generator/healer 定义与 `specs/`、`seed.spec.ts` 脚手架，交给外部 coding agent；**后端只暴露 3 个 harness 入口**（`claude`/`codex`/`deepseek`），`deepseek` 无官方 loop（`officialLoop=null`，用官方 `--prompts` 同构模板） | <https://playwright.dev/docs/test-agents> |
| **Trace**（`playwright trace`） | 失败证据（trace 产物入库，可按需用官方 `show-trace` 打开） | <https://playwright.dev/docs/trace-viewer> |
| **登录态**（`storageState` / `test --project`） | 按被测系统继承：项目级 `use.storageState` 注入业务项目；`setup` 策略用独立 `--project=setup` 跑批预登录；`cdp` 通道抓取（可带 IndexedDB）。**sessionStorage 侧路种子（P1+P2）**：`setup` / `local-browser` 采集 `<statePath>.session.json`，业务 steps 运行期自动 `addInitScript` 注入（用例零改动），`upload` 可选接收；`cli` 通道不产种子。**未实现**：MCP 抓取、扩展抓取、setup 手动刷新——详见 [docs/AUTH.md](docs/AUTH.md) | 框架能力（承重仍是官方 `storageState` 与官方 CLI） |

版本：`@playwright/test@1.65.0`（单一依赖，内置上述全部子命令）；Node **>=24 <25**；pnpm 11.22.0。

**框架自有资产（非官方能力）**：`skills/pw-auto-test/` 是一份**静态**通用 skill（`SKILL.md` + 8 篇 references + 4 个 scripts + 5 个官方 `--prompts` 同构模板）。框架**不安装、不复制、不落盘**该 skill；用户按 `GET /api/v1/agents/harnesses` 返回的 `skillPaths` 自行复制到 harness 技能目录（`scripts/verify.mjs` 只做只读自检）。

**明确不使用**：`playwright-cli@0.262.0`（npm 已弃用空壳、无 bin）、单独安装的 `@playwright/mcp` / `@playwright/cli`（会引入 `playwright-core@1.66.0-alpha`，造成双 core 与双浏览器 registry）、`test.each`（官方不存在）、`page.perform` / `--run-agents`（官方 API 参考与类型声明均无）、`--only-changed`（官方仅支持 Git，本工作区非 git）。

**steps 表达力与开启方式（v2）**：

- 机器可读对齐报表：[`docs/CAPABILITY_PARITY.md`](docs/CAPABILITY_PARITY.md)（官方 475 个成员逐条登记，**两条指标并列**：归类率 100.00% 与 可声明化覆盖率 100.00%，动作 83 个，由 `node scripts/gen-parity-report.mjs --check` 做 CI 门禁）；动作目录：[`skills/pw-auto-test/references/action-catalog.md`](skills/pw-auto-test/references/action-catalog.md)（83 个动作的字段 / 官方 API / 示例）。P0 新增的五个动作是 `mouseClick` / `mouseDown` / `mouseUp`（官方 `page.mouse.click` / `down` / `up`）与 `tap` / `locatorTap`（官方 `page.touchscreen.tap` / `locator.tap`）；**后两个依赖 context `hasTouch: true`**，未在用例 `config.use.hasTouch` 或项目 `use` 开启时运行期会抛错，编译期固定产出 `TOUCH_REQUIRES_HASTOUCH` 告警（不阻断编译）。
- `policy-excluded`（6 条，均带中文原因）：`Page.pause`、`TestType.only`、`PlaywrightTestConfig.globalSetup` / `globalTeardown` / `projects` / `webServer`。（v3 起 `updateSnapshots` 已从排除名单升级为受控 runOption：非 `none` 必须显式 `confirm`，否则 `428 CONFIRM_REQUIRED`；详见 [docs/OPTIMIZATION_PLAN.md](docs/OPTIMIZATION_PLAN.md) §4.4 与 [docs/api-contract.md](docs/api-contract.md)。）
- 开关：用例级 `config.use` / `config.projects` 需 `PW_ENABLE_UNTRUSTED_CONFIG=1`（默认关闭，防任意配置渗透）；动作级 unsafe（`run-code`/`eval`/MCP unsafe 工具）需 `PW_ENABLE_UNSAFE_TOOLS=1` + 显式 confirm。

---

## 2. 能力地图（P0/P1）

> 两轮（P0 阶段一 / P1 阶段二）**只增不改**：新增字段全部可选，旧请求零改动；错误码只追加（当前 **63 项**）。字段形状以 [docs/api-contract.md](docs/api-contract.md) 为准，逐文件交付见 [docs/p1-delivery.md](docs/p1-delivery.md)。

| 能力 | 入口（run option / 端点 / step 动作） | 备注 |
|---|---|---|
| 证据包（evidence-bundle） | 产物 kind `evidence-bundle`；`GET /api/v1/runs/{runId}/artifacts` | **仅失败用例**产出 `evidence/case_<n>/evidence.zip`，内含 `aria.yml` + `console.txt` + `network.json` + `manifest.json`；成功用例**零证据产物**（有测试锁定） |
| 失败诊断（diagnosis，7 类） | `GET /api/v1/runs/{runId}/items` → `runItem.diagnosis` | 仅失败项：`category` 由 **7 类规则 + `UNKNOWN` 兜底**判定（`STRICT_MODE_VIOLATION` / `ACTIONABILITY_INTERCEPTED` / `TIMEOUT_WAIT` / `NET_ERROR` / `ASSERTION_MISMATCH` / `NAVIGATION` / `AUTH`），附 `evidence[]` 命中原文与 `recommendations[]` 中文建议；纯规则，`verdictBasis=computed`，**非 LLM** |
| 定位预检（resolve-check） | `POST /api/v1/cases/{caseId}/validate?resolveCheck=false`；`run.options.validate.resolveCheck` | 多命中 `AMBIGUOUS_TARGET` / 未命中 `TARGET_NOT_FOUND` → 建 run 时 `422 VALIDATION_FAILED`；探针不可用只回 `RESOLVE_CHECK_UNAVAILABLE` 警告（**不伪造通过/失败**）；按 steps 指纹缓存 10 分钟 |
| 定位 lint（locatorPolicy） | `run.options.validate.locatorLint`（`off` / `warn` 缺省 / `error`）+ `case.locatorPolicy` | 4 条**纯静态**规则：`LOCATOR_LINT_NTH_CHAIN` / `LOCATOR_LINT_CSS_DEPTH` / `LOCATOR_LINT_PREFER_TEST_ID` / `LOCATOR_LINT_BARE_TEXT`；**只报告不改写**；`error` 档与 `warn` 同一批 finding，只是升级为阻断 |
| 视觉 / 结构快照基线 | `run.options.expect.toHaveScreenshot.*`、`expect.toMatchAriaSnapshot.timeoutMs`、`run.options.snapshotPathTemplate`、`run.options.updateSnapshots`（`none` / `missing` / `all`）；step `expectScreenshot` / `expectAriaSnapshot` | `updateSnapshots` 非 `none` 且 `confirm !== true` → **`428 CONFIRM_REQUIRED`**（不落库、不建工作区）；变更台账 `GET /api/v1/runs/{runId}/baseline-changes`（三态 `added` / `updated` / `removed`） |
| 择跑（selection，三模式） | `run.options.selection.mode` = `lastFailed` / `grep` / `changed`（缺省 `all` 不发射） | 子集在 **api 侧**算完，**不透传**官方 `--grep` / `--only-changed`；空子集一律 `422`（绝不静默跑全量）；`changed` 比**用例快照**、不依赖 git、不支持 `since` |
| 分片汇总 | `run.options.shard{current,total}`；`run.shards[]` / `run.mergedPartial`；产物 `merged-html-report` | 分片在 api 层切成员（逐调用**不传**官方 `--shard`）；合并由 `mergeShardBlobDirs` 调官方 `playwright merge-reports`；缺分片/合并失败**只标 `mergedPartial` 不改判** |
| flaky 台账 + 预算 | `GET /api/v1/runs/{runId}/flaky-summary?window=N`（缺省 10、上限 50）、`GET /api/v1/cases/{caseId}/flaky-history`；`run.options.flakyBudget{maxRate,forbidRepeat}` | 超限运行判 `failed`、`run.error.code = FLAKY_BUDGET_EXCEEDED`（**运行级码，不进 `ERROR_CODES`**）；summary 与门禁**同源**；既有 `failOnFlaky` 语义一字不改 |
| 事实基线（Fact Base） | `PUT/GET /api/v1/systems/{systemId}/facts`、`GET /api/v1/systems/{systemId}/facts/history`；`case.structureBaseline = true` | 过期**只有两条依据**：TTL（7 天，`PW_FACT_TTL_DAYS`）+ `domSignature` 变化；`capturedAt` 拒未来 >5 分钟（`422` 且不写入）；`structureBaseline` 只用未过期事实生成 `toMatchAriaSnapshot` |
| 页面时钟（clock 五动作） | step `clockInstall` / `clockFastForward` / `clockRunFor` / `clockPauseAt` / `clockResume` | 官方 `page.clock.*`；只收 ISO 时间串或毫秒数、**不收函数**；每个动作只收自己的字段（`clockResume` 带 `ms` → `422 INVALID_STEP`） |
| 坐标与触屏动作（P0 五动作） | step `mouseClick` / `mouseDown` / `mouseUp` / `tap` / `locatorTap` | 官方 `page.mouse.click` / `page.mouse.down` / `page.mouse.up` / `page.touchscreen.tap` / `locator.tap`。`mouseDown` / `mouseUp` 内部先 `page.mouse.move(x, y)` 再按/抬（官方 down/up 本身不收坐标）；`mouseClick` 支持 `button`、`clickCount`（2 = 双击）与 `delayMs`。**`tap` 与 `locatorTap` 依赖 context `hasTouch: true`**（用例 `config.use.hasTouch` 或项目 `use`），未开启运行期抛错、编译期固定产出 `TOUCH_REQUIRES_HASTOUCH` 告警；`locatorTap` 的 `target` 必填，坐标动作不需要 `target` |

---

## 3. 架构概览

```
浏览器（React 19 + Vite 8，中文 UI）
        │  HTTP /api/v1（JSON）
后端 apps/api（node:http 自研路由 + zod 校验 + node:sqlite 持久化）
        │  进程内接口 ExecutionEngine
执行引擎 packages/automation（编译器 / 官方 CLI 执行 / JSON 报告解析 / MCP / CLI / Agents 适配）
        ├── 子进程：官方 playwright test（回归执行）
        ├── 子进程：官方 playwright mcp（stdio 工具面）
        ├── 子进程：官方 playwright cli（白名单命令）
        └── 子进程：官方 init-agents（Agent 脚手架）
共享：packages/contracts（zod schema / 类型 / 错误码 / 常量）
外部：harness（Claude Code / Codex / DeepSeek Harness）+ 静态 skill skills/pw-auto-test/（用户自行放置）
```

硬边界：只有 `packages/automation` 允许 spawn 官方子进程；只有 `apps/api` 读写数据库；只有 `packages/contracts` 定义 schema。

---

## 4. 快速开始（从零到跑通一个用例）

### 4.1 依赖与浏览器

```bash
# 工作区依赖（冻结安装，禁止改 lockfile）
pnpm -C pw-auto-framework install --frozen-lockfile

# 浏览器：本机已有 chromium-1254，无需下载
# 若缺失，才执行一次（先确认不会 GC 掉其他项目浏览器，见 §8）
# npx playwright install chromium
```

验证官方入口可用：

```bash
node node_modules/@playwright/test/cli.js --version   # 期望 Version 1.65.0
```

### 4.2 构建与启动

```bash
# 构建（后端 dist + 前端 dist）
pnpm -C pw-auto-framework run build

# 开发模式：同时启动 API(8787) 与 Web(5173)
pnpm -C pw-auto-framework run dev
```

启动后访问：

| 地址 | 说明 |
|---|---|
| <http://127.0.0.1:5173/#/cases> | 前端入口（用例列表） |
| <http://127.0.0.1:8787/api/health> | 后端健康检查 |
| <http://127.0.0.1:8787/api/v1/meta> | 版本/能力/限制元信息 |

生产单进程形态（同一端口托管前端静态产物）：

```bash
pnpm -C pw-auto-framework run build
PW_STATIC_DIR=pw-auto-framework/apps/web/dist node pw-auto-framework/apps/api/src/main.ts
# 然后访问 http://127.0.0.1:8787/
```

### 4.3 NL-first 最小示例（推荐：只写业务句子）

> 普通用户不需要选择 goto/click/fill。新建用例默认就是「业务句子」模式（`#/cases/new`），一行一句，可含 `{{列名}}`。

```bash
API=http://127.0.0.1:8787

# ① 建 NL 用例（nl.text 一行一句；不出现任何原子动作）
CASE=$(curl -s -X POST $API/api/v1/cases -H 'content-type: application/json' -d '{
  "name": "登录后看到欢迎语", "mode": "steps",
  "nl": { "text": "打开 https://demo.example.com/login\n在「用户名」输入 {{用户名}}\n点击「登录」\n页面上应该出现「欢迎，{{用户名}}」" }
}')
CASE_ID=$(echo "$CASE" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.id")

# ② 创建生成任务（默认 generator=agent；框架不调模型）
curl -s -X POST $API/api/v1/cases/$CASE_ID/nl/generations -H 'content-type: application/json' -d '{"generator":"agent"}'

# ③ 外部 agent（或本机确定性模拟 agent）领取 → 提交 → 接受
node skills/pw-auto-test/scripts/agent-loop.mjs --scenario=full --api-base=$API --base-url=https://demo.example.com

# ④ 校验（数据驱动用例请带 datasetId）+ 运行
curl -s -X POST $API/api/v1/cases/$CASE_ID/validate -H 'content-type: application/json' -d '{}'
curl -s -X POST $API/api/v1/runs -H 'content-type: application/json' \
  -d "{\"target\":{\"kind\":\"case\",\"caseId\":\"$CASE_ID\"}}"
```

- 生成成功但未 `accept` 前用例**不可运行**：`validate`/`run` 返回 `422 NL_NOT_GENERATED`；文本改过则 `409 NL_STALE`（`options.allowStaleNl=true` 放行）。
- 真实执行仍是官方 `playwright test`；`accept` 之后执行真相是 `steps[]`，NL 原文只用于展示/重生成/失败回标。

### 4.4 最小示例（API 三步跑通，结构化步骤）

> 示例目标为公网站点 `https://playwright.dev/`；离网环境请换成本地站点（如 `http://127.0.0.1:4174/` 之类可访问地址）。

```bash
# 1) 建用例（结构化步骤）
curl -s -X POST http://127.0.0.1:8787/api/v1/cases \
  -H 'content-type: application/json' \
  -d '{"name":"冒烟-示例站","mode":"steps","steps":[
        {"id":"s1","action":"goto","url":"https://playwright.dev/"},
        {"id":"s2","action":"expectVisible","target":{"by":"role","role":"heading","name":"Playwright"}}]}'

# 2) 运行（返回 202 + runId）
curl -s -X POST http://127.0.0.1:8787/api/v1/runs \
  -H 'content-type: application/json' -H 'Idempotency-Key: demo-1' \
  -d '{"target":{"kind":"case","caseId":"<上一步的 id>"}}'

# 3) 轮询到终态，再看逐项结果与产物
curl -s http://127.0.0.1:8787/api/v1/runs/<runId>
curl -s http://127.0.0.1:8787/api/v1/runs/<runId>/items
curl -s http://127.0.0.1:8787/api/v1/runs/<runId>/artifacts
```

### 4.5 业务语义与本地用例集目录（可选）

```bash
# 复用一段业务流程：语义 = 步骤组合 + 参数声明 + NL 维护入口
curl -s -X POST http://127.0.0.1:8787/api/v1/semantics -H 'content-type: application/json' \
  -d '{"name":"打开登录页","steps":[],"params":[],"nl":{"text":"打开 {{path}}\n页面上应该看到标题「登录」"}}'
# → 生成任务（外部 agent claim/submit）→ accept（参数契约从 {{变量}} 派生）
# 用例里只写一条：{"action":"semantic","semanticId":"sem_…","args":{"path":"{{路径}}"}}

# 本地用例集目录（桌面 / %TEMP%；六态 diff + 幂等 apply）
# init 写 _meta.json（format=pw-auto-workspace/1 + dirs）：默认中文目录 用例/语义/数据集；
# 目录名可在 _meta.dirs 改，英文 cases/semantics/datasets 作为别名始终被扫描；旧 schemaVersion:1 格式继续兼容
node skills/pw-auto-test/scripts/workspace.mjs init  --root="%USERPROFILE%\Desktop\my-suite"
node skills/pw-auto-test/scripts/workspace.mjs scan  --root="%USERPROFILE%\Desktop\my-suite"
node skills/pw-auto-test/scripts/workspace.mjs apply --root="%USERPROFILE%\Desktop\my-suite" --generate=semantic-first
```

语义设计、NL 五步、影响面门禁与失败归因见 [docs/SEMANTICS.md](docs/SEMANTICS.md)；目录约定见
[workspace-layout.md](skills/pw-auto-test/references/workspace-layout.md)。

更完整的 curl 流程（数据驱动、基线、对比、MCP/CLI/Agents 交接）见 [用户指南](docs/USER_GUIDE.md) 与 [skill API cheatsheet](skills/pw-auto-test/references/api-cheatsheet.md)。

---

## 5. 五条验收命令（交付门禁）

```bash
pnpm -C pw-auto-framework install --frozen-lockfile
pnpm -C pw-auto-framework run typecheck
pnpm -C pw-auto-framework run build
pnpm -C pw-auto-framework run test:unit
pnpm -C pw-auto-framework run test:e2e
```

| 命令 | 覆盖内容 |
|---|---|
| `install --frozen-lockfile` | 依赖冻结一致性（实现期禁改 `package.json` / `pnpm-lock.yaml`） |
| `typecheck` | 5 个包 `tsc --noEmit` |
| `build` | `packages/*` + `apps/api` → `dist`，`apps/web` → `vite build` |
| `test:unit` | 全包 vitest（contracts / automation / api / web）：**131 文件 / 1265 passed + 1 skipped**（contracts **235** / web **356** / automation **342** / api **332 + 1 skip**） |
| `test:e2e` | 官方 Playwright 验收套件：`tests/e2e/specs/` 下 **21 个 spec / 68 passed（A0~A20）**（A20 为业务语义与本地用例集目录验收，9 例），覆盖 UI 主流程、API 合同、数据驱动、回归/flaky、官方 MCP/CLI/Agents、安全抽查、修复回归与语义复用。配置固定 `testDir: './specs'` + `testIgnore: ['**/.tmp/**']`，临时数据目录在系统 temp（不写入仓库）；验收产物写入 `tests/e2e/test-results/`（运行期生成，不随交付） |

**当前门禁基线（P1 收口，2026-12-08）**：unit **1265 passed + 1 skipped**（131 文件：contracts 235 / web 356 / automation 342 / api 332 + 1 skip）、e2e **68 passed**（21 spec，`workers:1` / `retries:0`，全程无 retry/flaky）、parity **475 成员 / 100.00% / 78 动作**（`node scripts/gen-parity-report.mjs --check`）、错误码 **58 项**。口径见 [docs/p1-delivery.md](docs/p1-delivery.md) §3，取证见 [docs/verification/p1-verification.md](docs/verification/p1-verification.md)。**该行是 2026-12-08 的历史快照，数字保留不改**；当前基线（动作 83 / 错误码 63 / 单测 1478）见 [docs/AUTONOMY_DELIVERY_P0.md](docs/AUTONOMY_DELIVERY_P0.md) §3。

---

## 6. 目录结构

```
pw-auto-framework/
├─ apps/api/               # 后端：node:http 路由、zod 校验、node:sqlite 持久化、运行编排、回归对比
├─ apps/web/               # 前端：React 页面（用例/数据集/套件/运行/回归/Agent/健康）
├─ packages/automation/    # 执行引擎与官方能力适配（编译器、runner、MCP/CLI/Agents、进程树）
├─ packages/contracts/     # 共享合同（zod schema、类型、错误码、枚举、中文文案常量）
├─ tests/e2e/              # 官方 @playwright/test 验收套件（21 spec / 68 用例，A0~A20）
├─ docs/                   # 用户指南、登录态、业务语义、skill 使用指南（AUTH.md / SEMANTICS.md）
├─ ARCHITECTURE.html       # 可交互项目架构图（浏览器打开）
├─ SKILL_ARCHITECTURE.html # 通用 skill 架构图（浏览器打开）
├─ PLAYWRIGHT_SUITE_ARCHITECTURE.html # 官方 Playwright 套件架构图（浏览器打开）
├─ skills/pw-auto-test/     # 静态通用 skill（18 文件：SKILL.md + 8 references + 4 scripts + 5 templates；用户自行复制，框架不安装）
├─ .data/                  # 运行时数据（git 忽略）：pw-auto.db、runs/<runId>/、mcp/
└─ agents/                 # Agent 脚手架输出（git 忽略）：agents/<scaffoldId>/
```

| 包 | 名称 | 职责 |
|---|---|---|
| `apps/api` | `@pw-auto/api` | HTTP API / 持久化 / 运行编排 / 回归 |
| `apps/web` | `@pw-auto/web` | 中文 UI |
| `packages/automation` | `@pw-auto/automation` | 唯一允许触碰 Playwright 与子进程的层 |
| `packages/contracts` | `@pw-auto/contracts` | 前后端共享合同（唯一 schema 来源） |
| `tests/e2e` | `pw-auto-e2e` | 官方 Playwright 验收套件 |

> 工作区包暴露 `./src/index.ts` 作为入口（`main`/`types`/`exports`），因此 `dev` 与 e2e 可源码直跑，不依赖先 `build`。

---

## 7. 已实现能力一览

| 能力 | 状态 | 入口 |
|---|---|---|
| 用例 CRUD（结构化步骤 / 原始 Test 代码双模式） | ✅ | `#/cases`、`/api/v1/cases` |
| **NL-first 用例**（业务句子、行号/注释/`{{列}}`、无动作下拉） | ✅ | `#/cases/new`、`/api/v1/cases/{id}/nl` |
| **NL 生成任务**（7 态 + 租约 + 超时 + 单例互斥；claim/submit/accept/reject/cancel） | ✅ | `/api/v1/nl/generations`、`/cases/{id}/nl/generations` |
| NL 门禁（未生成 422、stale 409/警告、只读 spec 预览） | ✅ | `POST /validate`、`POST /runs`、`GET /cases/{id}/spec?preview=1` |
| 编译校验（不执行） | ✅ | `POST /api/v1/cases/{id}/validate` |
| 数据驱动（manual/json/csv；一行一个 test；标题 `[row:N]`） | ✅ | `#/datasets`、`POST /api/v1/runs {datasetId}` |
| 套件批量运行 | ✅ | `#/suites` |
| 运行编排（6 态状态机、并发上限、取消、超时、队列上限） | ✅ | `#/runs`、`POST /api/v1/runs` |
| 逐项/逐行结果与 attempts（flaky 可见） | ✅ | `GET /api/v1/runs/{id}/items` |
| 产物索引与下载（trace/截图/JSON 报告/日志/spec 等 10 类） | ✅ | `GET /api/v1/runs/{id}/artifacts` |
| 回归基线（仅 passed 运行可设、默认基线、归档） | ✅ | `#/regression`、`/api/v1/baselines` |
| 回归对比（10 类差异 + 归因 + `verdictBasis:"computed"`） | ✅ | `POST /api/v1/comparisons` |
| 运行进度推送（SSE + 轮询兜底） | ✅ | `GET /api/v1/runs/{id}/events` |
| Agent 交接：MCP 会话（工具白名单）/ CLI（命令白名单）/ init-agents 脚手架 | ✅ | `#/agents`、`/api/v1/mcp/*`、`/api/v1/cli/*`、`/api/v1/agents/*` |
| **三 harness 入口**（`claude`/`codex`/`deepseek`；`deepseek.officialLoop=null`） | ✅ | `GET /api/v1/agents/harnesses`（`/agents/loops` 已移除，任意方法返回 404） |
| **业务语义（多步骤组合复用 + NL 维护）** | ✅ | `#/semantics`、`/api/v1/semantics`（`…/nl`、`…/preview`、`…/nl/generations`）、`docs/SEMANTICS.md` |
| **本地用例集目录同步**（默认 `用例/` + `语义/` + `数据集/`；`_meta.dirs` 可配目录名，英文 `cases/semantics/datasets` 作为别名继续扫描；六态 + 幂等） | ✅ | `skills/pw-auto-test/scripts/workspace.mjs`、`references/workspace-layout.md` |
| **静态通用 skill**（`SKILL.md`+references+scripts+templates；用户自行放置） | ✅ | `skills/pw-auto-test/`、`scripts/verify.mjs`（只读自检） |
| 健康与元信息（版本、限制、能力开关） | ✅ | `#/health`、`/api/v1/meta` |

---

## 8. 依赖冻结与浏览器安装禁令（最高优先级纪律）

1. `package.json` 依赖段、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`tsconfig.base.json` 已冻结；**后续变更必须先报告 captain**，不得擅自安装或改动。
2. 禁止 `latest` / `^` / `~` 版本范围；禁止全局安装；代码内不写 `npx`（用 `createRequire().resolve('@playwright/test/cli.js')` 定位官方 CLI）。
3. **浏览器路径策略：沿用共享缓存 `%LOCALAPPDATA%\ms-playwright`（`chromium-1254` + `chromium_headless_shell-1254`）**，不设 `PLAYWRIGHT_BROWSERS_PATH`。
4. ⚠️ **禁止再执行 `playwright install` / `install-browser`**：官方安装器会 GC 掉「当前 registry 认为未使用」的浏览器目录（实测曾删除其他项目的 `chromium-1252`）。确需安装时先报告 captain，并在安装前后核对 `ms-playwright` 目录清单。
5. 无网/无 CfT 时可改用系统浏览器通道：`PW_BROWSER=chrome` 或 `msedge`（本机 Chrome/Edge 157 已安装）。

---

## 9. 已知限制（诚实清单）

| # | 限制 | 影响 / 说明 |
|---|---|---|
| L1 | Agent 页（`#/agents`）的脚手架提交**每次生成新的幂等键**（t27 复审 Low） | `POST /api/v1/agents/scaffolds` 若已成功但响应丢失，重试会创建第二个脚手架（额外文件写入），而不是幂等重放；运行对话框（`RunDialog`）已用稳定幂等键。非阻断项，下一轮统一 key 生命周期 |
| L2 | 单机单用户，**没有鉴权** | 默认只绑定 `127.0.0.1` + CORS 白名单；不要暴露到公网 |
| L3 | 不内置 LLM / 不做服务端自动规划修复 | 官方 Agent 定义本就不含模型调用；本框架只生成脚手架与提示词 |
| L4 | 视觉/结构基线**配置已开放，但框架不自动 commit 基线文件** | `expect.toHaveScreenshot.*`、`expect.toMatchAriaSnapshot.timeoutMs`、`snapshotPathTemplate`、`updateSnapshots` 均可配（P0 §4.4）；`updateSnapshots` 非 `none` 未带 `confirm` → `428 CONFIRM_REQUIRED`；基线只写进本次运行工作区 + 三态台账 `GET /api/v1/runs/{runId}/baseline-changes`，人工复核后自行提交（防「改基线蒙过缺陷」） |
| L5 | `--only-changed` 不可用 | 官方仅支持 Git；本工作区非 git 仓库 |
| L6 | MCP 只实现 `tools` 能力 | 官方服务端 `resources`/`prompts` 返回 `-32601`，本框架同样只做 `tools` |
| L7 | 前端构建有 >500 KB chunk 警告 | 非失败；后续按路由懒加载优化 |
| L8 | NL 生成需要外部 agent 领取任务；框架不产生 steps，也不评判业务语义 | 只校验结构与数据集列；未生成/生成中/失败时 `validate`/`run` 返回 `422 NL_NOT_GENERATED`。可用 `skills/pw-auto-test/scripts/agent-loop.mjs` 作确定性模拟 agent 跑通数据路径 |
| L9 | 对比接口返回「对比 + 首页 items」超集 | 便于前端一次拿全；分页取更多 items 走 `GET /api/v1/comparisons/{id}` |
| L10 | `meta.env.staticDir` 未启用静态托管时为空串 | 前端类型按合同为 string，不虚构路径 |
| L11 | 数据驱动用例**不带 `datasetId`** 做编译校验时，变量列无从校验 | 不带 `datasetId` 的 `POST /api/v1/cases/{id}/validate` 会返回 `ok:false` + `UNKNOWN_COLUMN`（因为此时没有任何列可对照，属预期语义，不是缺陷）；**带上 `datasetId` 即按启用行列做真实编译校验**（合法列 → `ok:true`；未知列 → `422 UNKNOWN_COLUMN`；全禁用 → `422 EMPTY_DATASET`）。修复前「带 `datasetId` 也误报」的问题已修 |
| L12 | 失败信息在**接口与产物中**保留 ANSI 转义序列 | 官方 reporter 输出原样入库（`\u001b[…m`），便于精确复现与粘贴；`errorHash` 计算前已剥离颜色码，因此指纹比较不受影响。**中文 Web UI 展示层已统一剥离**并提供「复制原始错误（含控制符）」入口；脚本/agent 消费时请自行 strip |

---

## 10. 安全提示

- 所有 API 响应**不含密钥**；产物下载走「DB 登记 + 工作区前缀 + 磁盘存在」三重校验，不支持任意路径读取。
- 请求体上限 1 MiB；CORS 精确白名单；子进程一律 `spawn(argv)`（`shell:false`），不做字符串拼接。
- 危险能力默认关闭：MCP **精确 unsafe 8 项**（`browser_run_code_unsafe`、`browser_evaluate`、`browser_mouse_move_xy`、`browser_mouse_click_xy`、`browser_mouse_drag_xy`、`browser_mouse_down`、`browser_mouse_up`、`browser_mouse_wheel`）与 CLI `run-code` / `eval` 需 `PW_ENABLE_UNSAFE_TOOLS=1` **且**请求体 `confirm:true`；集合之外的形似名字（如 `browser_mouse_teleport_xy`）一律 403，不按前缀放行。
- CLI 显式拒绝：`install`、`install-browser`、`attach`、`config-print`（副作用或未证实）。
- 官方原话提醒：Playwright MCP **不是**安全边界，`--allowed-origins` 不防重定向，`--secrets` 只是输出脱敏。本框架的安全边界在 API 层（本机绑定 + 白名单 + 受控目录），不依赖 MCP 自身。
- Windows 查看中文日志请用 `Get-Content <file> -Encoding UTF8`（PowerShell 5.1 默认按 ANSI 读取会乱码）。

---

## 11. 相关文档

| 文档 | 内容 |
|---|---|
| [README.md](README.md) | 本文件：定位、官方边界、启动与验收 |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | 普通用户完整操作流与失败排查 |
| [docs/SKILL_USER_GUIDE.md](docs/SKILL_USER_GUIDE.md) | 通过 Agent + pw-auto-test skill 驱动自然语言测试的用户指南 |
| [docs/api-contract.md](docs/api-contract.md) | API 契约（P0 增补 + P1 增量）：run options、错误码 58 项、择跑/分片/flaky/Fact Base/clock 口径与已知偏差 B/N 登记 |
| [docs/p1-delivery.md](docs/p1-delivery.md) | 阶段二（P1）交付清单：逐文件改动、门禁退出码、与基线对照、遗留项 L1~L10 |
| [docs/verification/p1-verification.md](docs/verification/p1-verification.md) | 阶段二（P1）全量验证报告：评审发现、复验与放行结论 |
| [ARCHITECTURE.html](ARCHITECTURE.html) | 可交互项目架构图（NL-first + 三 harness + 静态 skill） |
| [SKILL_ARCHITECTURE.html](SKILL_ARCHITECTURE.html) | 通用 skill 架构图（SKILL.md 编排、脚本/模板、框架 API 与官方套件） |
| [PLAYWRIGHT_SUITE_ARCHITECTURE.html](PLAYWRIGHT_SUITE_ARCHITECTURE.html) | 官方 Playwright 套件能力架构图（Test / API / MCP / CLI / Agents / 证据） |
| [docs/SEMANTICS.md](docs/SEMANTICS.md) | 业务语义：调研结论、决策 D1–D9、契约/编译产物/快照/API、NL 维护、影响面门禁、失败归因、限制 |
| [skills/pw-auto-test/references/workspace-layout.md](skills/pw-auto-test/references/workspace-layout.md) | 本地用例集目录约定（`_meta.json`、front-matter、六态、`.pw-sync.json`、白名单） |
| [skills/pw-auto-test/SKILL.md](skills/pw-auto-test/SKILL.md) | 通用 agent skill：NL→官方 Agent→执行与回归 |
