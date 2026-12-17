# 用户指南（面向普通用户）

> 本指南按「打开页面 → 用中文业务句子写用例 → 生成并确认 → 跑起来 → 看结果 → 做回归」的顺序写，全部界面路径均对应真实实现。
> 技术细节与接口见 [README](../README.md) 与 [skill API cheatsheet](../skills/pw-auto-test/references/api-cheatsheet.md)。

---

## 1. 启动与打开

```bash
pnpm -C pw-auto-framework install --frozen-lockfile
pnpm -C pw-auto-framework run dev      # 同时启动后端 8787 与前端 5173
```

浏览器打开 <http://127.0.0.1:5173/> —— 默认进入「测试用例」页。

> 只启动前端不会工作：页面所有数据都来自后端 `http://127.0.0.1:8787`。
> 若端口被占用：后端会打印中文提示并退出码 3，改 `PW_PORT` 后重启即可。

页面清单（左侧导航）：

| 页面 | 地址 | 用途 |
|---|---|---|
| 测试用例 | `#/cases` | 新建（默认业务句子）、编辑、生成、运行 |
| 数据集 | `#/datasets` | 为用例维护数据行（数据驱动） |
| 套件 | `#/suites` | 用例分组、批量运行 |
| 运行记录 | `#/runs` | 实时状态、逐项结果、产物 |
| 回归对比 | `#/regression` | 基线、差异分析 |
| Agent 交接 | `#/agents` | 三 harness 入口、skill 推荐放置路径、MCP/CLI 面板 |
| 设置与健康 | `#/health` | 连接状态、执行环境、版本 |

---

## 2. 建一个用例（只写业务句子）

> 新建用例默认进入「业务句子」模式：**你不需要选择 goto / click / fill 等动作，也不用写定位器**。一行写一句中文即可。

1. 进入 `#/cases` → 点「新建用例」。
2. 填 **名称**（必填）与描述，然后在文本域里按行写业务步骤：

```text
打开 https://demo.example.com/login
在「用户名」输入 {{用户名}}
在「密码」输入 {{密码}}
点击「登录」
页面上应该出现「欢迎，{{用户名}}」
```

书写规则：

| 规则 | 说明 |
|---|---|
| 一行一句 | 空行忽略；`#` 开头是注释行 |
| 不选动作 | 用「打开/输入/点击/选择/勾选/悬停/按键/等待/应该看到/应该等于/截图」描述意图 |
| 变量 | 统一 `{{列名}}`（与数据集列同名），不要写 `${}` |
| 目标 | 用 `「」` 包住页面上的元素名/文案，例如「登录」「用户名」 |
| 断言 | 「页面上应该出现 X」「输入框里应该是 Y」「地址应该是 Z」 |

3. 点「保存」→ 再点「生成」（或「保存并生成」）：框架创建一个**生成任务**并等待外部 coding agent 领取。
   - 框架**不内置模型**，不会自己"猜"步骤；生成由外部 agent（Claude Code / Codex / DeepSeek Harness + 本框架 skill）完成。
4. 生成返回后，右侧会出现**步骤卡片预览**：每张卡显示来源行号、动作（中文标签）、定位器、值/期望、依据与未解析告警。
5. 检查无误后点「采纳」（accept）：此时才真正写入可执行步骤。不满意可「拒绝」并改句子后重新生成。
6. 点「编译校验」提前发现结构/列名问题（不执行浏览器）；再点「运行」。

> **三种视图**（同一份数据）：
> - **业务视图（默认）**：业务句子 + 步骤卡片，给普通用户；
> - **步骤视图**：只读 `steps[]`，给测试工程师核对定位器/参数；
> - **代码视图**：只读编译出的官方 `.spec.ts` 预览（`GET /cases/{id}/spec?preview=1`），可复制但不可编辑。
>
> 生成结果若被改动：文本改过但未重新生成时，用例变为 `stale`——校验会给 `NL_STALE` 警告，运行会被拒绝（`409 NL_STALE`），重新生成并采纳即可。

**生成失败怎么办**

| 现象 | 含意 | 处理 |
|---|---|---|
| 卡片上有「未识别动作」 | 该行没匹配到动作 | 改用「点击/输入/应该看到…」等动词开头 |
| 卡片上有「目标不明确」 | 同一句有多个候选元素 | 在候选里选一个，或把「」里的文案写更具体 |
| 用例状态 `invalid` | 生成失败（有行无法映射） | 按告警改句子后重新生成（不会产生猜测步骤） |
| 运行提示 `422 NL_NOT_GENERATED` | 还没生成/正在生成/生成失败 | 先完成生成并采纳 |
| 运行提示 `409 NL_STALE` | 文本已改但未重新生成 | 重新生成并采纳，或显式允许"用旧步骤跑" |

---

## 3. 高级：结构化步骤与原始代码模式

### 3.1 结构化步骤（等价能力，供需要精确控制的用户）

在用例编辑器切到「结构化步骤」，每步 = 一个动作 + 一个目标（定位）+ 可选参数：

| 动作 | 用途 | 必填 |
|---|---|---|
| `goto` | 打开网址 | `url`（支持 `{{列}}`；以 `{{列}}` 开头视为动态 origin，运行期由官方校验 http/https） |
| `click` / `dblclick` / `hover` | 点击/双击/悬停 | 目标 |
| `fill` | 输入文本 | 目标 + 值 |
| `press` | 按键（如 `Enter`） | `key`（目标可选） |
| `select` | 下拉选择 | 目标 + 值 |
| `check` / `uncheck` | 勾选/取消 | 目标 |
| `waitFor` | 等待元素状态；无目标时等待页面加载（仅 visible/attached） | 状态；目标可选（`hidden`/`detached` 必须给目标） |
| `expectVisible` | 断言元素可见（官方 Web-First 断言，自动重试） | 目标 |
| `expectText` | 断言文本（可勾选「精确匹配」） | 目标 + 期望文本 |
| `expectValue` | 断言输入框的值 | 目标 + 值 |
| `expectURL` / `expectTitle` | 断言地址 / 标题 | 值 |
| `screenshot` | 主动截图（进产物） | — |
| `setViewport` | 设置视口尺寸 | 宽 + 高 |

目标定位方式（推荐从好到差）：

| 定位方式 | 什么时候用 | 例 |
|---|---|---|
| `角色 role` | 按钮/标题/输入框等有语义的元素（**首选**） | 角色 `button` + 名称 `提交` |
| `testId` | 站点有 `data-testid` | `hello` |
| `label` / `placeholder` / `text` / `alt` / `title` | 表单与文案元素 | 标签 `用户名` |
| `css` | 兜底（不建议，容易随改版失效） | `#submit` |

> `waitFor` 无目标：`visible` → 官方 `page.waitForLoadState('load')`；`attached` → `page.waitForLoadState('domcontentloaded')`。`hidden`/`detached` 是元素状态，必须填写目标，否则返回 `422 INVALID_STEP`。

### 3.2 原始代码模式（进阶）

编辑器支持 `mode = code`：直接粘贴一段 `@playwright/test` 代码（`test()` 内可用 `page`、`expect`）。

- 适用：结构化步骤表达不了的复杂场景（网络拦截、多标签页、自定义 fixture 逻辑）。
- 风险：代码会**原样执行**（等价于运行任意脚本），仅在你信任内容时使用；不要粘贴来源不明代码。
- 校验：保存时只做结构与可编译性校验；真正的正确性由运行结果说话。

---

## 4. 数据驱动（一个用例跑多行数据）

### 4.1 建数据集

1. 进入 `#/datasets`（也可从用例编辑器跳转），选择目标用例。
2. 新建数据集，填名称与来源（`manual` 手工/`json` JSON/`csv` CSV）。
3. 逐行录入；每行是一组「列名 → 值」。列名会自动推导（`columns`），行可单独禁用（`enabled=false` 的行不执行）。
4. NL 编辑器下方会显示该用例的**列清单**，点列名即可插入 `{{列}}`。

边界：列 1..50 个、行 ≤500 行、单元格 ≤8192 字符；重复/空列名会被拒绝（`INVALID_DATASET`）。

### 4.2 在业务句子/步骤里引用列

把变量写进任意字符串：`{{列名}}`。例如：

- 业务句子：`在「用户名」输入 {{用户名}}`、`页面上应该出现「欢迎，{{用户名}}」`
- 结构化步骤：`goto` 的 `url`、`fill` 的值、`expectText` 的期望值都可写 `{{列}}`

> 引用不存在的列：带 `datasetId` 校验/生成提交会给出 `UNKNOWN_COLUMN` 并列出可用列；不带数据集校验时含 `{{列}}` 的用例必然 `ok:false`（没有列可对照，属预期）。

### 4.3 运行与逐行结果

在用例编辑器或运行页选择数据集后点「运行」：

- **一行数据 = 一个独立的 Playwright test**，标题带 `[row:N]`（N 从 0 开始）。
- 运行详情页有「逐行视图」：行号、状态、耗时、错误摘要、trace/截图链接。
- 若用例是 NL 用例，每行会**回标到业务句子行号**（`stepOrigin`），失败时能直接看到"哪一句错了"。
- `itemKey` 形如 `<caseId>#row:1`，跨运行稳定，便于做前后对比。

---

## 5. 业务语义（把常用步骤打包复用）

**什么是业务语义**：把「登录」「按订单号搜索」这类多步骤流程存成一个**命名资产**，之后在任意用例里把它当**一个步骤**引用。编译时它展开成官方的嵌套 `test.step`，所以报告里能看到「语义父步骤 + 内部原子子步骤」两层，失败定位不受影响。

### 5.1 建一个语义（两种方式）

- **手编**：`#/semantics` → 新建 → 填名称/描述 → 逐条加步骤（与用例编辑器同一套动作）。
- **只写业务句子（推荐）**：新建时只填名称 + 一段业务句子，点「生成」→ 外部 agent（或 `agent-loop.mjs`）领取后提交步骤 → 你审阅对照视图并点「**接受**」才真正写入。

业务句子里的 `{{账号}}`、`{{密码}}` **天然就是形参**（语义层没有数据集）；可选参数元数据写在注释行：

```text
打开 https://demo.example.com/login
在「用户名」输入 {{账号}}
在「密码」输入 {{密码}}
点击「登录」
页面上应该出现「欢迎」
# 参数: 密码 必填 默认=admin
```

> 未接受前旧步骤不变；接受后版本 +1，引用它的用例**下一次运行**自动用新版，历史运行仍按当时快照复现。

### 5.2 在用例里引用

用例编辑器的步骤行选「复用 · 业务语义」→ 选语义 → 按声明参数填实参（实参可以写 `{{列名}}` 绑定数据集）。**语义内部不允许直接写数据集列**，数据一律在调用点绑定。

### 5.3 维护与治理

- **改语义**：`#/semantics` → 编辑（或改业务句子重新生成并接受），每次接受 `version+1`。
- **影响面**：删改**必填参数**时，接受会返回「影响 N 个用例」，需强制确认；之后那些用例会明确报 `SEMANTIC_PARAM_MISSING`。
- **删除**：仍被引用时返回 `409 SEMANTIC_IN_USE` 并逐条列出引用用例——先删用例里的该步骤，再删语义。
- **门禁**：草稿态（未生成/未接受）的语义**不能被引用**（`422 NL_NOT_GENERATED`）；业务句子改过但没重新生成时按旧步骤运行，并给 `SEMANTIC_STALE` 警告（不阻断）。

### 5.4 用本地用例集目录驱动（可选，给 Agent 用）

```text
my-suit/
├─ _meta.json      # format=pw-auto-workspace/1、systemId、dirs（默认 用例/语义/数据集）
├─ 用例/            # 一个文件 = 一条用例
├─ 语义/            # 一个文件 = 一个语义
└─ 数据/            # 数据表（CSV/JSON）
```

```bash
node skills/pw-auto-test/scripts/workspace.mjs init  --root="%USERPROFILE%\Desktop\my-suit"
node skills/pw-auto-test/scripts/workspace.mjs scan  --root="%USERPROFILE%\Desktop\my-suit"
node skills/pw-auto-test/scripts/workspace.mjs apply --root="%USERPROFILE%\Desktop\my-suit" --on-conflict=skip
```

`scan` 只出差异（create/update/unchanged/conflict/orphan/invalid），`apply` 才写库并更新 `.pw-sync.json`；默认冲突不覆盖。细节见 [SEMANTICS.md](SEMANTICS.md) 与 [workspace-layout.md](../skills/pw-auto-test/references/workspace-layout.md)。

> 非目标（别期待）：语义里的条件分支/循环、单语义重试、语义物化成独立用例、用例一键抽成语义——都不在本期范围。

---

## 6. 套件（批量运行）

1. `#/suites` → 新建套件 → 选择若干用例（有序）。
2. 点「运行套件」：一次性按顺序执行套件内所有用例。
3. 套件运行**不使用数据集**（数据集是用例级绑定）：每个用例按其默认执行方式跑一次。
4. 套件成员的 NL 门禁逐成员检查：某成员未生成/失效会让该成员失败并给出对应错误码。

> 限制：套件内不允许重复用例（重复会返回 `422 UNKNOWN_CASE` 语义的校验失败）。

---

## 7. 运行与实时状态

点「运行」后跳到运行详情页，状态机共 6 态：

```
queued（排队中） → running（运行中） → passed / failed / cancelled / error
```

- 页面通过 SSE（`/api/v1/runs/{id}/events`）实时刷新，失败自动退回轮询。
- 顶部显示 `stats`：`expected`（通过）/`unexpected`（失败）/`flaky`（重试后通过）/`skipped`/总耗时。
- 「取消」：排队中直接取消；运行中会中止并强杀浏览器进程（已产出的结果保留）。
- 队列上限 32、并发默认 1（`PW_MAX_CONCURRENT_RUNS`，可设 1..2）；超限返回 `429 TOO_MANY_RUNS`。

运行详情里的诊断信息（`diagnostics`）包含：官方 CLI 路径、**官方命令 argv 回显**、编译出的 spec 路径、官方 JSON 报告路径、工作目录——用于复现问题。

---

## 8. 看结果：失败怎么读

「逐项结果」每条 = 一个 `itemKey`，含：

| 字段 | 含义 |
|---|---|
| `outcome` | `expected`（通过）/`unexpected`（失败）/`flaky`（重试后通过）/`skipped`/`missing`/`unknown` |
| `attempts[]` | 每次尝试：状态（`passed/failed/timedOut/skipped/interrupted`）、耗时、错误信息与位置 |
| `attachments[]` | trace / 截图 等附件 |
| `errorHash` | 错误指纹（用于对比「错误是否变化」，忽略颜色码与换行差异） |
| `diagnosis` | v3 增量：仅失败项带。确定性归类 `category`（8 类，含兜底 `UNKNOWN`）+ 判定依据 `evidence[]`（命中的错误串/状态码/选择器原文）+ 中文建议 `recommendations[]` |

**业务语义的步骤怎么读**：引用语义的测试，`attempts[].steps[]` 是**树**——外层是语义父步骤（标题形如「复用：登录」），内层才是逐条原子步骤。父步骤失败而子步骤也失败时，`error.location` 会补位指向**用例里的语义调用点**（官方报告不给 location 时由框架派生），据此判断是「语义本身要改」还是「调用参数传错」：前者去 `#/semantics` 改语义，后者改用例实参。详见 [SEMANTICS.md](SEMANTICS.md)。

**flaky 怎么理解**：首次失败、重试通过 → `outcome=flaky`，`attempts` 会有 2 条（第 1 条 failed、第 2 条 passed）。`stats.flaky > 0` 时页面顶部有告警条。若希望 flaky 也算失败，运行时勾选「flaky 视为失败」（`failOnFlaky`）。

**常见失败原因与排查**

| 现象 | 可能原因 | 处理 |
|---|---|---|
| `locator not found` / 元素不存在 | 定位器过期、页面改版 | 用「元素探查」重新取快照，改用 role/testId 定位；或改业务句子后重新生成 |
| 断言文本不一致 | 期望值写错、动态文案 | 打开 trace 看实际文本；改用包含/正则匹配 |
| 操作超时（默认用例 60s） | 页面慢、等待条件不足 | 加等待步骤；调大运行选项 `timeoutMs` |
| `net::ERR_*` / 打不开页面 | 站点不可达、代理、证书 | 检查目标 URL；企业网用 `PW_BROWSER` + 代理配置（见运维手册） |
| 全部行都 skipped | 数据集行被禁用 | 在数据集页启用行 |
| 运行 `failed` 但 status 显示 0 失败 | `failOnFlaky` 开启且有 flaky | 看顶部的 flaky 告警条 |
| 运行 `error` | 引擎/环境失败（非用例失败） | 看 `Run.error` 与后端日志；常见为浏览器缺失或 CLI 路径异常 |

**产物**：失败默认保留 trace 与截图（`trace: retain-on-failure`、`screenshot: only-on-failure`）。点击产物可直接下载；trace 也可用官方命令打开：

```bash
node node_modules/@playwright/test/cli.js show-trace <下载下来的 trace.zip>
```

**失败归类（diagnosis，v3）**：失败项额外带 `diagnosis`。`category` 是**确定性规则**判定（`STRICT_MODE_VIOLATION` / `ACTIONABILITY_INTERCEPTED` / `TIMEOUT_WAIT` / `NET_ERROR` / `ASSERTION_MISMATCH` / `NAVIGATION` / `AUTH` / `UNKNOWN`），`evidence[]` 是命中的原文片段，`recommendations[]` 是可直接照做的中文建议。规则都没命中才落 `UNKNOWN`——框架不硬塞类别；这是规则计算，**不是 LLM 归因**（attribution 仍标「依据：胶水层计算」）。

**证据包（evidence.zip，v3）**：失败用例自动产出 `evidence-bundle` 产物（ZIP：`aria.yml` 现场无障碍树 + `console.txt` + `network.json` + `manifest.json`），在运行详情页可直接下载；成功用例**不**产出证据包。另有 `aria-failure` 产物（失败现场的 aria 快照），不打开 trace 也能判断是「页面结构/文案变了」还是「数据不对」。证据包含页面快照与网络摘要，请按内部数据管理要求存放。

### 8.1 用 apiRequest 对账业务真值（受控取证）

业务失败常常不是「页面点不动」，而是「后端真值不对」（附件没挂上、配置没下发、单据重复）。这类判断不必打开 trace，也不要用 `page.evaluate`——用结构化动作 `apiRequest` 在**同一登录态**下直连网关，比对 status 即可。

原理：`apiRequest` 编译成官方 `request.fetch(...)`，用的是官方 `request` fixture；该 fixture 与 `browserContext` 一样**会应用运行配置里的 `storageState`**（框架按被测系统的登录态档案注入，运行级 `authProfileId` 覆盖优先），所以请求自带同一套 Cookie，不需要手工塞 token。

示例：下单后核对「附件确实挂到单据上」与「租户配置按预期下发」：

```jsonc
// 1) 按业务 id 批量查附件（对账「挂上了没有」）
{ "id": "s1", "action": "apiRequest", "method": "POST",
  "url": "{{gateway}}/api/attachment/attach/byIds",
  "headers": { "content-type": "application/json" },
  "body": "{\"billIds\":[\"{{billId}}\"]}",
  "expectedStatus": 200 }

// 2) 核对租户配置项（对账「配置对不对」）
{ "id": "s2", "action": "apiRequest", "method": "GET",
  "url": "{{gateway}}/api/config/configMenuByTenant?tenantId={{tenantId}}",
  "expectedStatus": 200 }
```

要点与边界：

- `expectedStatus` 缺省时按官方 `toBeOK()` 断言（2xx）；不存在「只取数不断言」——对账必须给出判定。
- `body` 是字符串（`{{列}}` 变量仍可用，长度 ≤65536）；GET/HEAD 不接受 `body`。
- `request` fixture 是**每个用例独立**的 `APIRequestContext`：Cookie 来自配置的 `storageState`，**不与浏览器 context 实时共享**。所以「页面里刚登录、紧接着对账」不会自动带上页面新产生的 Cookie——这类场景请先配好登录态档案（见 [AUTH.md](AUTH.md)）再对账。
- 对账失败与页面断言失败一样计入 `unexpected`，同样产出证据包与 `diagnosis`。
- 适合对账的场景：单据唯一性（serial + `apiRequest` 断言「该客户单据数 = 1」）、附件/配置是否落库、接口契约真值；不适合：需要浏览器内上下文的取数（那属于页面断言）。

---

## 9. 回归：基线 + 对比

1. 先跑出一个 **passed** 的运行（只有通过的运行才能设基线）。
2. 在运行详情或 `#/regression` 里「设为基线」，命名（如「v1.2 基线」）。同一范围（用例/套件）可有多条基线，其中一条是「默认」。
3. 后续改动后再跑一次，选择基线与新运行 → 「生成对比」。

对比结果：

- `summary`：10 类差异计数 + `verdict`（`regression`/`improvement`/`unchanged`/`mixed`）。
- 逐项 `change`：`newly_failed`、`newly_passed`、`still_failed`、`still_passed`、`flaky`、`became_flaky`、`skipped`、`new_item`、`missing_item`、`unknown`。
- 每条还带：`errorChanged`（错误指纹是否变化）、`durationDeltaMs`、`artifactDelta`、`attribution`（失败归因，**推断**）。

> 页面会标注「依据：胶水层计算」——`verdict` 与差异分类是规则计算，不是 Playwright 官方结论；官方只给 `expected/unexpected/flaky/skipped` 三态。

**基线管理注意**：归档基线需二次确认（`confirm:true`）；切换默认基线会改变后续对比口径，属于人工决策。

### 9.1 基线更新（updateSnapshots）与变更台账

- 运行选项 `updateSnapshots` 取 `none` / `missing` / `all`（缺省 `none`，即只校验不更新）；**非 none 必须在请求里带 `confirm: true`**，否则 `428 CONFIRM_REQUIRED`（不落库、不建工作区、不写文件）。
- 确认后：官方按策略把新快照写进**运行工作区**，框架同时写审计（`run.baseline-update` / `run.baseline-change`）与**基线台账**（`GET /api/v1/runs/{runId}/baseline-changes`）。
- 台账三态（`change`）：`added`（新增基线）、`updated`（内容 sha256 变化）、`removed`（删除）。**内容未变不落台账**；`removed` 只在「`updateSnapshots=all` + 未分片 + 本用例本次全部通过」时可达——因为每次运行都是全新工作区，「这次没生成」不等于「历史基线被删」，框架宁缺勿误报。
- **框架不自动 commit、不改仓库**：确认后的基线文件只落在运行工作区，需要你自己复核三态清单，认可后再自行提交入库（防止「改基线蒙过缺陷」）。

---

## 10. Agent 交接页（三 harness + 通用 skill）

`#/agents` 只展示 **3 个 harness 入口**（没有 6 loop、没有安装按钮），并按 `GET /api/v1/agents/harnesses` 显示各自推荐 skill 路径：

| 入口 | 官方 loop | 推荐放置路径（自己复制） |
|---|---|---|
| `claude`（Claude Code） | `claude` | `<repo>/.claude/skills/pw-auto-test/` 或 `~/.claude/skills/pw-auto-test/` |
| `codex`（Codex CLI） | `codex` | `~/.codex/skills/pw-auto-test/` 或 `<repo>/.codex/skills/pw-auto-test/` 或 `~/.agents/skills/pw-auto-test/` |
| `deepseek`（DeepSeek Harness） | **无**（`officialLoop=null`） | `~/.dsh/skills/pw-auto-test/` 或 `<repo>/.agents/skills/pw-auto-test/` |

**怎么用 skill**：

1. 把仓库里的 `skills/pw-auto-test/` **整个目录**复制到上表某个路径（同一份 skill，框架不安装、也没有安装 API）。
2. 重开对应 harness 会话，问一句「列出可用 skill」应能看到 `pw-auto-test`。
3. 之后直接用自然语言让它「按 skill 跑一遍登录冒烟 / 用 2 行数据跑」即可；skill 只调用本框架 HTTP API，**不需要你额外配置 MCP**。
4. 只读自检：`node skills/pw-auto-test/scripts/verify.mjs`（不复制、不修改任何文件）。

页面上另外两块仍可用：

1. **MCP 会话**：启动官方 `playwright mcp` 子进程（默认 caps = `testing,storage,network`，实测 51 个工具），可查看工具清单、调用白名单工具。危险工具（`browser_run_code_unsafe`/`browser_evaluate`/坐标类）默认禁用。
2. **CLI 命令面板**：以子进程执行官方 `playwright cli` 白名单命令（如 `snapshot`、`screenshot`、`generate-locator`），展示 `--json` 输出与退出码。`install*`/`attach` 永久拒绝。
3. **官方 Agent 脚手架**：`claude`/`codex` 调用官方 `init-agents` 生成 planner/generator/healer 定义与 `specs/`、`seed.spec.ts`；`deepseek` 官方无该 loop，只写入官方 `--prompts` 同构模板。

**重要边界**：真正「规划、写用例、修复失败」的是你在 Claude Code / Codex / DeepSeek Harness 里的 coding agent；框架只提供脚手架、产物浏览与执行证据。**不存在**「一键 AI 自动修复」按钮。

---

## 11. 登录态（被测系统与登录配方）

> 独立成页的实现口径、错误码与限制见 [AUTH.md](AUTH.md)；本节只讲怎么用。

**1) 建被测系统**：`#/systems` → 填名称、根地址、归属域名（如 `orders.example.com`，也可带端口）→ 创建。
域名用于「按首个 goto 推断归属」；多个系统命中同一域名时运行会被拒绝（`SYSTEM_AMBIGUOUS`），需在用例上显式选系统。

**2) 准备登录态档案**（二选一）：
- **上传**：从浏览器扩展或官方 `state-save` 导出 storageState JSON，粘贴到「登录态档案 → storageState JSON」→ 上传（上限 5 MiB）。
- **本机浏览器抓取（CDP）**：后端需以 `PW_AUTH_ALLOW_LOCAL_BROWSER=1` 启动，浏览器用 `--remote-debugging-port=9222 --user-data-dir=<专用目录>` 打开并人工登录 → 点「连接本机浏览器（重新抓取）」。
  只有 CDP 通道能带 IndexedDB；CLI `state-save` 只有 cookies + localStorage。

**3) 选策略并保存**（登录态面板，三选一）：
- `本机浏览器（自动刷新）`：绑定一份档案，运行时作为**项目级** `use.storageState` 注入（不会影响 setup/其它项目）；过期可刷新。
- `真登录（setup 预登录）`：选择一条**不绑数据集**的登录配方用例；每次运行前对每个系统串行真登录一次，成功后业务用例走存档。
- `不使用登录态`：纯公开页面。

**4) 用例侧**：用例编辑器可显式选「所属被测系统」（留空 = 按首个 goto 域名推断）；公开页用例可勾「不使用登录态」。

**5) 看结果**：运行详情页有「登录态来源」卡（运行级 `Run.auth` + 逐用例 `Run.authCases`，只含策略/档案名/时间等元数据，见 [AUTH.md §10](AUTH.md)）；运行列表也有登录态徽标。失败时看 `error.code`——`AUTH_*` 一律是登录态/环境问题，**不要**当作用例断言问题去改断言。

**sessionStorage 承载 token 的站点（已支持，v5 侧路种子）**：`setup` / `local-browser` 会在采集登录态时把各 origin 的 sessionStorage
一并存成旁路种子（`<存档名>.session.json`），业务 steps 用例运行期自动注入，**用例里不需要再写登录步骤**；`upload` 可手工带 `sessionStorage`。
`cli` 通道不产种子（官方 `state-save` 无 sessionStorage），这类站点请用 `setup` 或 `local-browser`。详见 [AUTH.md §13](AUTH.md)。

**未实现（别期待）**：MCP 抓取（403 `CAPABILITY_DISABLED`，`meta.capabilities.auth.capture.mcp=false`）、浏览器扩展抓取（仅 cdp）、手动刷新 setup 策略（每次运行自动重跑）。
过期策略：`PW_AUTH_EXPIRY_POLICY` 默认 `block`（建 run 时 422 拒绝过期档案）；设为 `warn` 则放行，并在运行诊断里写一条中文警告。
刷新行为：`local-browser` 的「连接本机浏览器（重新抓取）」是**原地覆盖**同一份档案（档案数不增长，id 不变）。

## 12. 常见问题（FAQ）

**Q：前端页面空白/一直转圈？**
A：确认后端已在 8787 运行（打开 <http://127.0.0.1:8787/api/health> 应返回 JSON）；前端代理默认指向 8787，可用 `PW_API_BASE` 覆盖后重启 vite。

**Q：运行提示浏览器不存在？**
A：本机应有 `chromium-1254`。**不要**随手跑 `playwright install`（会 GC 掉其他项目浏览器），先看 [OPERATIONS.md §3](OPERATIONS.md)；无 CfT 时可设 `PW_BROWSER=chrome`/`msedge` 用系统浏览器。

**Q：点了「生成」但一直没结果？**
A：生成是**异步任务**，需要外部 coding agent（或本机模拟 agent）领取后提交。框架不会自己生成。可在 `#/agents` 按上表放置 skill 并用 harness 驱动，或先用确定性模拟 agent 验证链路：
`node skills/pw-auto-test/scripts/agent-loop.mjs --scenario=full --api-base=http://127.0.0.1:8787 --base-url=<被测站点>`。

**Q：为什么「编译校验」通过但运行还是失败？**
A：校验只覆盖结构/列名，不执行浏览器。文案、时序、网络等只有真实运行才能发现。

**Q：数据驱动用例的「编译校验」报 `UNKNOWN_COLUMN`，是列名写错了吗？**
A：分两种情况：
- **选了数据集**：校验会按启用行 + 数据集列做真实编译。若报 `UNKNOWN_COLUMN`，说明引用的列确实不在该数据集中（错误详情会指到第几步）；列都对则是 `ok:true` 并显示启用行数。
- **没选数据集**：此时没有列可对照，含 `{{…}}` 的用例必然显示 `ok:false` + `UNKNOWN_COLUMN`，**这是预期语义而非故障**——请选上数据集再校验，或直接运行看真实结果。

**Q：生成好了，为什么运行说 `422 NL_NOT_GENERATED` / `409 NL_STALE`？**
A：`NL_NOT_GENERATED` = 还没生成、正在生成或生成失败；`NL_STALE` = 生成后又改了业务句子。前者请完成"生成→采纳"，后者请重新生成并采纳（或显式允许用旧步骤跑）。

**Q：用例保存/运行提示 `422 NL_NOT_GENERATED`，但我明明建了语义？**
A：语义还是**草稿态**（只有业务句子、没生成或没接受）。到 `#/semantics` 点「生成」→ 由 agent 提交 → 你点「接受」，之后用例才能引用。

**Q：语义改完，为什么这次运行还是旧行为？**
A：接受新版本后，**下一次新建的运行**才用新版；已跑完的历史运行固化的是当时快照（用于复现与对比）。若业务句子改过但没重新生成，校验与运行诊断会给 `SEMANTIC_STALE` 警告（不阻断）。

**Q：删除语义提示 `409 SEMANTIC_IN_USE`？**
A：还有用例在引用它（错误详情会列出具体用例）。先在这些用例里删掉该语义步骤，再删语义。

**Q：登录态相关报错（`AUTH_*`）要不要改用例？**
A：不要。`AUTH_*` 一律是登录态/环境问题，按 [AUTH.md §8](AUTH.md) 处置（过期先刷新或改用 setup 策略），改用例断言只会掩盖问题。

**Q：删除用例会连带删掉历史运行吗？**
A：不会。删除是软删除，历史运行已固化用例快照，仍可查看与对比。

**Q：为什么页面上看到的是干净的错误文字，但下载的日志/JSON 里有 `[2m`、`[31m`？**
A：官方 reporter 的原始输出带 ANSI 颜色控制符，接口与产物按原样保留（便于精确复现）。中文界面在展示时已统一剥离控制符，并提供「复制原始错误（含控制符）」入口；`errorHash` 计算前也已剥离，所以「错误是否变化」不受影响。

**Q：能多人同时用吗？**
A：当前是单机单用户、无鉴权设计；不要绑定到 `0.0.0.0` 或对外暴露。

**Q：数据存在哪里？怎么备份？**
A：默认 `<repo>/.data/`（`PW_DATA_DIR` 可改），含 `pw-auto.db`（运行历史/基线/NL 生成任务）与 `runs/<runId>/`（产物）。备份与恢复见 [OPERATIONS.md §6](OPERATIONS.md)。

---

> 以下五节是**阶段二（P1）新增能力**的用法：择跑 / 分片汇总 / Flaky 榜与预算 / 事实基线 / 页面时钟。每条都写明「不生效时的边界」——框架的纪律是**宁可报错，不静默糊过去**。

## 13. 只跑一部分：择跑（selection）

不想每次都全量跑？给运行加一个 `selection` 选项（接口字段是 `run.options.selection`，界面上是运行面板里的「择跑」）。

| 模式 | 怎么选 | 适合 | 不适合 / 会报错 |
|---|---|---|---|
| `all`（缺省） | 全跑 | 首次验证、发版前 | — |
| `lastFailed` | 取**同一目标最近一次已结束运行**里的失败项；失败项带行号时只跑那几个数据行，不带行号就整个用例跑 | 改完 bug 只复验失败项 | 该目标**还没有历史运行**（422）；上次**全绿**（422「没有可执行子集」） |
| `grep` | 按**用例名 + 标签**在框架侧预筛（例如 `@smoke`、`^登录流程$`） | 冒烟集、按标签分组 | 表达式非法（422）；命中 **0 个**（422，不会偷偷跑全量） |
| `changed` | 比较每个用例的**执行相关快照**与上一次终态运行，只跑**快照变了**的用例 | 改了某个用例的步骤/数据，只复验它 | 没有基准运行（422）；**全部用例快照都没变**（422）；带 `since`（422） |

**三个必须记住的口径**：

1. **`lastFailed` 不依赖官方缓存。** 官方那份「last run」缓存文件换个机器、换个工作区就失效；本框架直接读自己的数据库（上次失败的项），所以换机、清缓存都不影响择跑结果。
2. **`grep` 不走官方 `--grep`。** 框架是**逐用例**调引擎的，官方 `--grep` 只匹配测试标题，透传下去会二次过滤（只命中标签的 `@smoke`、带锚点的 `^…$` 会被筛成 0 项）。所以由框架先按「用例名 + 标签」预筛，再逐个调用。
3. **`changed` 是「用例级」不是「文件级」。** 官方 `--only-changed` 按 **git 变更文件**选测试；框架的 spec 是动态生成的、通常落在 `.gitignore` 里，照官方那套会选 0 个用例（最坏是「0 用例静默通过」）。所以框架改成比较**每个用例的执行相关快照**（模式/步骤/代码/标签/配置/数据集行列/业务语义/结构基线，**不含用例名**）：粒度是**用例**，**完全不依赖 git**，也不支持 `since`（框架级语义下没有 git 基线可用，显式传就 422 说清楚，不静默忽略）。

**跑完怎么确认「只跑了一部分」**：运行诊断里会写一条择跑说明（例如「本次择跑：changed（基准运行 `run_x`）：2/9 个用例的快照发生变化」+「未变化的用例本次没有执行，不能当通过」），运行列表与详情页也有择跑标记。**框架绝不把子集运行伪装成全量绿。**

## 14. 分片跑与统一报告（blob + merge-reports）

**怎么跑**：运行选项里给 `shard: { current, total }`，例如 `1/4`、`2/4`…每个分片各提交一次运行。

| 你会看到 | 含义 |
|---|---|
| 每个分片**一条独立 run** | 分片是 api 层切成员（每用例/每行一次引擎调用），**不向引擎传官方 `--shard`** |
| `run.shards[]` | 各分片明细：`current/total/blobPath/status`（`pending/running/passed/failed/missing`） |
| `merged-html-report` 产物 | 一批**全部终态**后，框架把各分片 blob 交给官方 `playwright merge-reports` 合并出的统一 HTML（在运行工作区的 `merged-report/` 下，可直接下载/预览） |
| `run.mergedPartial = true` | 合并**不完整**（缺分片 / 合并失败 / 找不到官方 CLI）：**各分片 run 的状态原样保留**，只是没有统一报告 |

**一批怎么算**：同目标 + 同 `shard.total` + 各 `current` 覆盖 `1..total`。合并在**收口那一片终态之前同步执行**（不会延后成异步任务）。

**两条纪律**（影响你怎么理解失败）：

- 合并失败**不改判**任何分片的 status —— 分片自己的 JSON 才是结果来源，统一报告只是「更好看的汇总」。
- 合并**失败或跳过时会清掉本次输出目录**：否则上一轮残留的 `index.html` 会被当成这次的产物（框架宁可没有产物，也不给假产物）。

## 15. Flaky 榜与预算：把「不稳定」摆到台面上

**先分清三个东西**（混在一起最容易互相打架）：

| 名字 | 看什么 | 默认 |
|---|---|---|
| 既有 `failOnFlaky` | 本次**有没有** flaky 项（有就判失败） | 关（false） |
| **Flaky 台账** | 以官方报告的 `status=flaky` 为源，按用例/按步骤聚合**近 N 次 run** | 只读视图，不影响判定 |
| **Flaky 预算** | 本次 flaky **率**上限 / 是否**禁止连续 flaky** | 不设（不改变任何既有判定） |

**在哪看**：运行详情页的「Flaky」面板（本次 flaky 明细 + 用例榜 + 步骤榜 + 预算结论）；接口是 `GET /api/v1/runs/{runId}/flaky-summary?window=N`（缺省窗口 10 次、上限 50）。单个用例的历史看 `GET /api/v1/cases/{caseId}/flaky-history`。

**怎么开预算**：运行选项里给 `flakyBudget`：

```jsonc
{
  "flakyBudget": {
    "maxRate": 0.02,        // 本次 flaky 率 > 2% 即判失败
    "forbidRepeat": true    // 同一用例「上次出现时也 flaky」→ 本次再 flaky 就判失败
  }
}
```

**四个容易误解的口径**：

1. **`forbidRepeat` 是「同一用例」的回溯，不是「上一次 run」**：看的是**该用例**在它**上次出现**的那次终态运行里是不是也 flaky。所以分片批里「兄弟分片」不会互相当基准（否则分片下这条规则形同虚设）。
2. **率的分母是本次判定的项数**（通过 + 失败 + flaky + 跳过），不是只数失败项 —— 否则 1 个 flaky 在 3 个用例和 300 个用例里都算 33%，没有意义。
3. **超限后运行直接判 `failed`，`run.error.code = FLAKY_BUDGET_EXCEEDED`**，原因写进错误信息与诊断。
4. **详情页的预算结论以「运行级判定」为准**：运行记录里已有该错误 → 直接复述当时的结论；没有该错误但台账推算超限 → 会明确标注「台账推算，运行记录里没有该错误，以运行状态与运行错误为准」。**已判失败的运行上不会出现「未超预算」**。

## 16. 事实基线（Fact Base）：少探索、少 heal

**它是什么**：把「这个页面实际长什么样」固化下来 —— 一组页面事实（`url` + aria 快照 + 关键定位器 + 结构指纹 `domSignature`）。生成时优先复用，运行时可当结构基线用，从而减少反复探索与无脑 heal。

**怎么写入**：`PUT /api/v1/systems/{systemId}/facts`，body 例如：

```jsonc
{
  "url": "https://erp.example.com/credit/open",
  "ariaSnapshot": "- heading \"资信开户\"\n- textbox \"客户名称\"",
  "keyLocators": ["role=textbox[name=客户名称]", "role=button[name=保存]"]
}
```

`domSignature` 可以不给：不给就按 aria 快照派生（同一份快照 → 同一指纹，可复现）。

**什么时候算过期**（**只有两条依据**，不因为「最近没用过」判过期）：

1. **TTL**：缺省 7 天，`PW_FACT_TTL_DAYS` 可配（0..365；设 0 表示永不过期，仅调试用）。
2. **结构指纹变了**：再写同一 `url` 且 `domSignature` 不同 → 旧快照进历史。

**历史（history）会记什么**：`GET /api/v1/systems/{systemId}/facts/history?url=…` 能回答「结构什么时候变的」：

| 场景 | 记什么 |
|---|---|
| 结构指纹变了 | `DOM_SIGNATURE_CHANGED` |
| **指纹没变但内容变了**（显式给的指纹太粗/写错） | `CONTENT_CHANGED`（否则旧快照会被静默覆盖，历史链就断在「指纹说没变」这句话上） |
| 内容与指纹都没变 | **只刷新采集时间**，不产生历史（不制造假变更） |

**两个硬边界**：`capturedAt` **不能写成未来时间**（超过当前时间 5 分钟 → 422 且不写入，否则这条基线永远不过期）；事实读不到就报 404 / 空列表，**不拿「最像的那条」糊过去**。事实同时落库与落盘（`<数据目录>/facts/`：`.yml` 人读、`.json` 元数据；写盘失败不阻断落库，但会如实标 `file: null`）。

**怎么用起来**：用例勾上「结构基线」（`case.structureBaseline = true`）→ 框架只用**存在且未过期**的事实生成结构断言（`toMatchAriaSnapshot`）；取不到时把**可读理由**写进运行诊断（例如「该 URL 没有事实」/「事实已过期」），不会静默跳过让你以为生效了。

## 17. 时间旅行：page.clock 五动作

测「资信额度到期」「账期切换」「定时任务」这类**跟时间有关**的业务，不用再改系统时间或等自然到点 —— 用官方 `page.clock`，五个结构化动作：

| 动作 | 参数 | 干什么 |
|---|---|---|
| `clockInstall` | `isoTime?`（ISO-8601）、`fixed?`（`true`=冻结时间，此时 `isoTime` 必填） | 装时钟（等价官方 `install` / `setFixedTime`） |
| `clockFastForward` | `ms`（0..365 天） | 快进（不触发期间到点的定时器，等价官方 `fastForward`） |
| `clockRunFor` | `ms` | 推进**并触发**期间到点的定时器（等价官方 `runFor`） |
| `clockPauseAt` | `isoTime`（必填） | 暂停在指定时刻 |
| `clockResume` | — | 恢复正常时间 |

示例：把时间推到 2027-01-01，点一下按钮读页面上的日期：

```jsonc
{ "id": "s1", "action": "clockInstall", "isoTime": "2027-01-01T00:00:00Z", "fixed": true }
{ "id": "s2", "action": "goto", "target": { "kind": "url", "url": "https://erp.example.com/clock" } }
{ "id": "s3", "action": "click", "target": { "kind": "role", "role": "button", "name": "read-clock" } }
{ "id": "s4", "action": "expectText", "target": { "kind": "css", "selector": "#clock-out" }, "expected": "2027-01-01" }
{ "id": "s5", "action": "clockFastForward", "ms": 86400000 }
{ "id": "s6", "action": "click", "target": { "kind": "role", "role": "button", "name": "read-clock" } }
{ "id": "s7", "action": "expectText", "target": { "kind": "css", "selector": "#clock-out" }, "expected": "2027-01-02" }
```

**参数纪律（不是建议，是硬校验）**：

- 只接受 **ISO 时间字符串**或**毫秒数字**，**不接受函数**（官方那部分收 `Date` / `() => Date` 的 API 刻意没开放，否则等于给用例开代码后门）；`ms` 也不收 `"30:00"` 这种字符串时长。
- 时间字符串会做**日期真实性**校验：`0000-02-29` 合法（0000 能被 400 整除）、`1900-02-29` 与 `0100-02-29` 非法、`0000-02-30` 非法 —— 不会被「两位年」映射糊过去。
- **每个动作只收自己的字段**：给 `clockResume` 传 `ms` 会直接 `422 INVALID_STEP`（「该动作没有这个参数，传了不会生效」），不会被静默忽略。
- 时钟是**用例内**生效：装好后本用例后续步骤都在仿真时间里跑，跨用例不共享。
