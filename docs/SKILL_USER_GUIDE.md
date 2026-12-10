# 用 Agent + pw-auto-test skill 跑自然语言测试

> 面向使用者：你只写中文业务用例，不选 `click` / `fill` / `goto`，不写选择器。  
> Agent 通过 `pw-auto-test` skill 把用例生成官方 Playwright 测试，执行并返回报告与证据。  
> 适用：Web 冒烟、回归、验收、数据驱动场景。  
> 版本：`pw-auto-test v1.0.0` · `@playwright/test 1.65.0`

---

## 1. 你会得到什么

- 一份可读的自然语言用例：操作步骤 + 预期结果；
- Agent 自动生成官方 Playwright steps / 断言；
- 真实运行结果：`runId`、`status`、`stats`、逐行结果、trace/截图；
- 失败时 Agent 根据证据修复并重跑，而不是“口头说修好了”；
- 失败项还带**证据包**（`evidence.zip`：aria 快照 + console + network + manifest）与**确定性失败归类**（7 类规则 + 兜底），另有基线变更台账、flaky 榜等可交付记录；
- 三个入口：Claude Code、Codex CLI、DeepSeek Harness。

你不需要：

- 选择“点击/输入/断言”这类语义动作；
- 写 CSS/XPath、等待时间或测试代码；
- 配置 `playwright mcp`（框架已托管 MCP）；
- 提供模型 API Key（模型由你使用的 Agent 提供）。

---

## 2. 一次性准备

### 2.1 启动框架

在项目根目录执行：

```bash
pnpm -C pw-auto-framework install --frozen-lockfile
pnpm -C pw-auto-framework run dev
```

- Web 控制台：<http://127.0.0.1:5173>
- API：<http://127.0.0.1:8787>

看到 API 可访问即可；Agent 会自己检查 `/api/health` 和版本。

### 2.2 放置 skill

把项目里的整个 `skills/pw-auto-test/` 目录复制到你所使用 harness 的 skills 根目录：

| Harness | 推荐放置路径 |
|---|---|
| Claude Code | `.claude/skills/pw-auto-test/` 或 `~/.claude/skills/pw-auto-test/` |
| Codex CLI | `~/.codex/skills/pw-auto-test/` 或 `.codex/skills/pw-auto-test/` 或 `~/.agents/skills/pw-auto-test/` |
| DeepSeek Harness | `~/.dsh/skills/pw-auto-test/` 或 `.agents/skills/pw-auto-test/` |

- 同一份目录，直接复制；**没有安装器、没有安装 API、没有安装态**。
- 不需要改 `.mcp.json` / `config.toml` / `cordis.patch.yml`。
- 放置后重开 harness 会话，或让 Agent 读取 `skills/pw-auto-test/SKILL.md`。

### 2.3 准备测试环境

- 被测地址（测试/预发环境）；
- 测试账号（用 `{{账号}}` / `{{密码}}` 占位，不要把真实密码写进用例）；
- 需要批量验证时，先准备数据表；
- 不要把生产数据、Token、Cookie 放进用例文件。

---

## 3. 写一个用例

一份用例只需要四块：

1. **基本信息**：名称、地址、优先级、标签、前置条件；
2. **操作步骤**：一行一句，只写“做什么”；
3. **预期结果**：单独一段，只写“应该看到什么”；
4. **测试数据**（可选）：一行数据 = 一个独立 test。

示例：

```markdown
# 用例名称：登录成功冒烟

## 基本信息
| 字段 | 内容 |
|---|---|
| 被测地址 | https://demo.example.com/login |
| 优先级 | P0 |
| 标签 | @smoke @login |
| 前置条件 | 测试账号已开通 |

## 操作步骤
1. 打开 https://demo.example.com/login
2. 在「用户名」输入 {{用户名}}
3. 在「密码」输入 {{密码}}
4. 点击「登录」

## 预期结果
- 页面上应该出现「欢迎，{{用户名}}」
- 地址应该是「https://demo.example.com/home」
- 页面上不应该出现「登录失败」

## 测试数据
| 用户名 | 密码 | 启用 |
|---|---|---|
| zhangsan | Passw0rd! | 是 |
```

写作要点：

- 用页面真实文案，例如「用户名」「登录」；
- 变量统一写 `{{列名}}`，列名和测试数据表头一致；
- 预期结果写“看到/看不到/地址是/文本等于”，不要写“点击后应该正常”这种模糊描述；
- 不写选择器、`sleep`、Playwright 代码；
- 多步骤业务动作可以成句，例如“完成登录”“提交订单”，Agent 会拆成官方步骤；
- 数据表里的「启用」列只控制该行是否执行，不作为 `{{列}}` 变量。

---

## 4. 让 Agent 执行

把用例发给 Agent，并附上这段执行口令：

```text
请用 pw-auto-test skill 执行下面的自然语言用例。

- 框架地址：http://127.0.0.1:8787
- 目标地址：<被测地址>
- 执行模式：全自动（默认） / review（生成后停在 accept 前等我确认）
- 数据驱动：有测试数据表时创建数据集，带 datasetId 运行，逐行报告 [row:N] 和 itemKey
- 要求：
  1) 不要让我选择 click/fill/goto 等动作；由你完成自然语言→官方 steps
  2) 只通过框架 HTTP API 操作；不要直连浏览器、不要直接跑 playwright test、不要改 MCP 配置
  3) 失败时读 trace/errorHash，用 healer 修复；只有新 run 通过才算修复
  4) 最后给我 caseId / generationId / runId、status、stats、逐行结果、失败证据链接和中文摘要
```

### Agent 会替你做什么

1. 预检：框架 health、Playwright 版本来源、三个 harness 入口；
2. 创建 NL 用例（可带数据集）；
3. 创建生成任务 → 领取 → 必要时用框架 MCP 探索页面；
4. 使用官方 planner / generator / healer 模板生成 steps；
5. 提交并默认 accept（`review` 模式会停在这一步）；
6. validate → run → 轮询到终态；
7. 读取 items / artifacts，输出逐行结果；
8. 失败时重新生成并重跑，直到真实通过。

### 你还能让 Agent 驱动哪些能力（P0/P1）

除「生成 → 运行 → 修复」主链之外，下面这些能力也已落地，**说清意图就行**，Agent 会按契约调对应入口（完整口径见 [api-contract.md](api-contract.md)、逐文件交付见 [p1-delivery.md](p1-delivery.md)）：

| 你会这么说 | Agent 会做什么（入口） | 关键口径（不生效时的边界） |
|---|---|---|
| 「先做定位预检：这几个按钮是不是命中多个？」 | `POST /api/v1/cases/{caseId}/validate`（`resolveCheck`，缺省开）→ 读 `diagnostics` | 多命中 / 未命中会让建 run 直接 `422 VALIDATION_FAILED`；浏览器起不来只回 `RESOLVE_CHECK_UNAVAILABLE` 警告，**不伪造结论** |
| 「顺便看看我的定位器写得脆不脆」 | `run.options.validate.locatorLint`（`off` / `warn` 缺省 / `error`）+ `case.locatorPolicy` | 4 条纯静态规则（nth 链 / CSS 深度 / 优先 testId / 裸文本），**只报告不改写**；`error` 档会阻断运行 |
| 「失败别只说跑挂了，把证据包给我」 | 读 `GET /api/v1/runs/{runId}/artifacts` 里的 `evidence-bundle` | **只有失败用例**产出 `evidence/case_<n>/evidence.zip`（内含 `aria.yml` / `console.txt` / `network.json` / `manifest.json`） |
| 「到底是严格模式、超时，还是网络？」 | 读 `GET /api/v1/runs/{runId}/items` 的 `runItem.diagnosis` | 7 类规则 + `UNKNOWN` 兜底，附命中原文与中文建议；**纯规则计算，不是 LLM 归因** |
| 「只重跑上次失败的」/「只跑 @smoke」/「只跑改过的用例」 | `run.options.selection.mode` = `lastFailed` / `grep` / `changed` | 空子集一律 `422`，**绝不偷偷跑全量**；`changed` 按**用例快照**比（不依赖 git、不支持 `since`） |
| 「这次分 4 片跑，最后给我一份统一报告」 | `run.options.shard{current,total}` → `run.shards[]` + 产物 `merged-html-report` | 缺分片 / 合并失败只标 `mergedPartial`，各分片状态**不改判** |
| 「把 flaky 排个榜，并卡 2% 预算」 | `GET /api/v1/runs/{runId}/flaky-summary?window=N`、`GET /api/v1/cases/{caseId}/flaky-history`、`run.options.flakyBudget` | 超限运行判 `failed`（`run.error.code = FLAKY_BUDGET_EXCEEDED`）；既有 `failOnFlaky` 语义不变 |
| 「把页面事实存下来，少探索少 heal」 | `PUT /api/v1/systems/{systemId}/facts`（读用 `GET …/facts`、`…/facts/history`）；用例开 `structureBaseline` | 过期只看 TTL（7 天，`PW_FACT_TTL_DAYS`）+ `domSignature` 变化；`capturedAt` 不能写未来（超 5 分钟即 `422` 且不写入） |
| 「这个场景要冻结 / 穿越时间」 | step `clockInstall` / `clockFastForward` / `clockRunFor` / `clockPauseAt` / `clockResume` | 官方 `page.clock`；只收 ISO 时间串或毫秒数、**不收函数**；越界字段 → `422 INVALID_STEP` |
| 「基线要更新，但先让我看改了哪些」 | `run.options.updateSnapshots`（`none` / `missing` / `all`）+ `confirm`；读 `GET /api/v1/runs/{runId}/baseline-changes` | 非 `none` 不确认 → `428 CONFIRM_REQUIRED`；框架**不自动 commit** 基线文件，人工复核三态台账后再提交 |
| 「官方能力到底覆盖到什么程度？」 | `GET /api/v1/parity`（`classificationRate` / `declarableCoverageRate` / `gate.ok`）、`GET /api/v1/meta` 的 `capabilities.parity` | **两条指标必须并列看**：**归类率**（每个官方成员有唯一归属）与**可声明化覆盖率**（`equivalence=exact` 且可编译 / 可声明化成员；`partial` / `tool-only` / `code-only` 不计入分子）；`coverage` 是前者的兼容别名。口径见 [CAPABILITY_PARITY.md](CAPABILITY_PARITY.md) §1，**不接受只报一个 100%** |

> 降级口径也有契约词表：`code-only` 必须落到 `FALLBACK_CLASSES`（7 个具体「不可声明化」类目 + `notApplicable`）之一，并写中文 `why`；逐条缺口见 [CAPABILITY_PARITY.md](CAPABILITY_PARITY.md) §3「每族缺口清单」，「与 steps 语义无关」（`notApplicable`）不等于能力缺口。

**一条边界请记住**：`pw-auto-test` skill **只描述能力与契约**——哪个端点、哪个 run option、哪个 step 动作、字段边界是什么；它**不内置 LLM**、没有任何模型调用，也不替你判断业务对错。生成 steps 与修 bug 仍由你 harness 里的 coding agent 完成，框架只负责执行、证据与回归。

---

## 5. 怎么判断结果可交付

| 检查项 | 说明 |
|---|---|
| `status=passed` | 真实 run 通过，不是只生成了 steps |
| `stats` | expected / unexpected / flaky / skipped 与逐行一致 |
| `items` | 数据驱动时每个启用行都有 item，`itemKey=caseId#row:N` |
| `artifacts` | 失败项有 trace / screenshot / errorHash |
| 修复 | 必须出现新的 run；只改 steps、不重跑不算修复 |
| 安全 | 结果里没有真实密码、Token、Cookie |

---

## 6. 失败时怎么办

| 现象 | 处理 |
|---|---|
| `422 NL_NOT_GENERATED` | 用例还没生成/accept；先完成生成与 accept，再 validate/run |
| `409 NL_STALE` | 生成后文本又被修改；重新生成，确需旧结果才用 force |
| `409 NL_GENERATION_CONFLICT` | 同一用例已有活跃生成任务；等待/接受/拒绝，或 force 重来 |
| `422 NL_SUBMIT_INVALID` | steps 结构、列名或行号不合法；让 Agent 按 details 修 |
| `403 CAPABILITY_DISABLED` | 碰到了 unsafe/非白名单工具；本 skill 不使用 unsafe，让 Agent 改用白名单 |
| run `failed` | 让 Agent 读 trace、errorHash、items 失败行，用 healer 修复后重跑 |
| 页面打不开 | 检查目标地址、网络、测试环境；不要直接改框架 |
| 找不到 skill | 确认目录已复制、重开会话，或让 Agent 读取 `SKILL.md` |
| 版本 fallback | `meta.versions.playwrightSource` 不是 `cli` 时，先修环境，不要假装已校验 |

---

## 7. 三种入口的差异

| 入口 | 特点 | 注意 |
|---|---|---|
| Claude Code | 原生 skills 目录 | 放到 `.claude/skills/` 或用户级目录 |
| Codex CLI | skills 发现路径 | `~/.codex/skills/`、项目 `.codex/skills/` 或 `~/.agents/skills/` |
| DeepSeek Harness | 自定义 skill 加载 | 官方没有 deepseek loop（`officialLoop=null`）；不要伪造 loop，使用静态 skill + 官方模板 |

三者都 `requiresMcp:false`；不需要给 harness 配 Playwright MCP。

---

## 8. 最佳实践

- 一条用例只验证一个业务目标，失败时容易定位；
- 预期结果写具体文案/地址/可见性，不写“应该正常”；
- 元素名用页面真实文案，少用“第一个按钮”；
- 数据驱动先小规模（2–3 行），确认链路后再扩；
- 失败修复后保留 runId 和 trace，方便复盘；
- 测试环境专用账号，定期轮换；不要把密码写进 Markdown；
- 复杂流程拆成多条用例，再用套件组织；
- 不把本地框架暴露到公网（无鉴权，仅绑定 127.0.0.1）。

---

## 9. 登录态复用（推荐：一次登录，长期复用）

要让测试进到「登录后」的页面，不用每次真输账号：

1. **建被测系统**：`#/systems` → 名称、根地址、归属域名（域名用于把用例归类到该系统；推断不出来时可让 Agent 在用例上显式指定）。
2. **准备登录态**（二选一）：
   - 上传 `storageState` JSON（浏览器扩展或官方 `state-save` 导出；上限 5 MiB）；
   - 本机浏览器抓取：后端需 `PW_AUTH_ALLOW_LOCAL_BROWSER=1` 启动，Chrome 用 `--remote-debugging-port=9222 --user-data-dir=<专用目录>` 打开并人工登录，再点「连接本机浏览器（重新抓取）」。只有 CDP 能带 IndexedDB。
3. **选策略**（登录态面板）：`本机浏览器（自动刷新）` / `真登录（setup 预登录，选一条不绑数据集的登录配方用例）` / `不使用`。

给 Agent 的口令：「**先做登录态预检再跑**」——它会读 `systemId` → `GET /api/v1/auth/status`，`expired` 先刷新、`missing` 提示你补档案；`AUTH_*` 失败一律按登录态处置，不要改用例断言。

> 未实现（别期待）：MCP 抓取、浏览器扩展抓取、手动刷新 setup、`sessionStorage` 承载 token 的站点（改用 setup 策略）。细节见 [AUTH.md](../docs/AUTH.md) 与 `references/auth-profiles.md`。

---

## 10. 业务语义与本地用例集目录（Agent 怎么驱动）

**判定规则**：你说「存成业务语义 / 复用 / 封装 / 常用步骤」→ Agent 建/改**语义**；你说「跑一遍 / 验证 / 回归 / 写用例」→ 建**用例**；两者都不明确 → Agent **默认按用例**处理，只给一句「这段可存为语义」的建议，**不会**自动创建语义、也不会猜目录。

**语义的 NL 维护（五步）**：你在 `#/semantics` 写名称 + 业务句子 → Agent 建生成任务（`targetKind=semantic`）并领取 → 提交步骤与参数 → 你审阅对照并**接受**（唯一写回路径，版本 +1）→ 用例即可引用，下一次运行生效。

**目录驱动**（批量/多系统推荐）：把 `用例/`、`语义/`、`数据/` 放进桌面或 `%TEMP%` 下的用例集目录：

```bash
node skills/pw-auto-test/scripts/workspace.mjs scan  --root="<用例集目录>"
node skills/pw-auto-test/scripts/workspace.mjs apply --root="<用例集目录>" --generate=semantic-first
```

`scan` 只报差异（create/update/unchanged/conflict/orphan/invalid）；`apply` 幂等入库（语义先于用例），默认冲突不覆盖（`--on-conflict=overwrite|new` 才改）。契约与六态见 `references/workspace-layout.md`。

**失败归因**：首个失败步骤落在语义内部（`attempts[].steps[]` 树）→ 让 Agent **改语义**（改业务句子→重新生成→接受），不要改用例；`SEMANTIC_PARAM_MISSING` 或断言值与实参不符 → 改用例实参。

---

## 11. 一页速查

```text
1. 启动：pnpm -C pw-auto-framework run dev
2. 放 skill：skills/pw-auto-test → harness 的 skills 目录
3. 登录态：建被测系统 → 传/抓 storageState → 选策略（一次登录长期复用）
4. 写用例：操作步骤 + 预期结果 + 可选数据表（{{列}} 绑定数据）
5. 复用：常用多步骤存「业务语义」，用例里当一步引用（可 NL 生成后人工接受）
6. 批量：桌面对例集目录 → workspace.mjs scan/apply（语义先于用例、默认不覆盖）
7. 发口令：请用 pw-auto-test skill 执行这个用例；先做登录态预检
8. 看结果：runId / status / stats / items（语义步骤是树）/ trace
9. 失败：先归因（语义内部→改语义；参数/断言→改用例；AUTH_*→修登录态）；新 run 通过才算修复
10. 进阶：择跑 / 分片 / flaky 预算 / Fact Base / clock / 定位 lint —— 说清意图即可，Agent 按契约设 run option 与 step 动作
```

配套材料：

- 自然语言用例示例：桌面《自然语言测试用例模板.md》
- Agent 操作手册：`skills/pw-auto-test/SKILL.md`
- 项目用户手册：`docs/USER_GUIDE.md`
- 架构图：`ARCHITECTURE.html`、`SKILL_ARCHITECTURE.html`

---

> **pw-auto-framework · 自然语言驱动 Playwright**  
> 官方 Test / MCP / CLI / planner·generator·healer 承重；`pw-auto-test` 只做编排。  
> 本指南面向使用者；更细的技术参数由 Agent 按 skill 处理，你只需要写清业务意图和预期结果。