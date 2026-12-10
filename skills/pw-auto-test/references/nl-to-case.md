# NL 到官方用例（书写规则与动词映射）

> NL 是**生成输入**，最终执行的是官方 Playwright Test steps。模型（harness）负责把 NL 转成步骤；
> 框架负责校验、接受（accept）、编译和执行。不要伪造 `mode:"nl"`；`mode` 仍为 `steps|code`。

## 1. 一行一句

- 一行 = 一个可执行意图；空行、`#` 开头为注释（仍占 NL 行号）。
- 每行都必须能映射到一个官方动作；不能确定时生成 `NL_LINE_UNMAPPED`/`NL_UNSUPPORTED_ACTION` 告警，**不要猜**。
- 每个生成步骤必须写 `stepOrigin: { stepId: { nlLine: N } }`，N 为 1 基 NL 行号；submit 时框架会校验覆盖与范围。

## 2. 变量 `{{列}}`

- 任一字符串字段都可含 `{{列名}}`；列名来自数据集 `columns`（≤60 字符，1..50 列）。
- 允许出现的位置：`url`、`value`、`target.name/text`、`target.role` 等字符串字段。
- **不要**在 NL 或 steps 里把 `{{列}}` 替换成某一行字面值；逐行执行由官方 `forEach` 完成。
- 无数据集时步骤里不能出现 `{{列}}`（`UNKNOWN_COLUMN`）；数据驱动用例请先建数据集或用带 `datasetId` 的 validate。

## 3. 动作映射（v2：72 个官方动作，完整字段见 `action-catalog.md`）

> 下表只列**最常用的 v1 18 个**；v2 增量（右击/上传/拖拽/派发事件/键盘鼠标/22 条断言/等待/网络/对话框/页面/存储/仿真/取证/API）
> 的字段与示例**一律以 `references/action-catalog.md` 为准**（该文件由 contracts 生成，改契约不改文档会被 `--check` 判红）。

| NL 意图（示例） | 官方 action | 必填 |
|---|---|---|
| 打开/访问 `<url>` | `goto` | `url`（http/https；`{{列}}` 开头为动态 origin） |
| 点击「登录」 | `click` | `target` |
| 双击「…」 | `dblclick` | `target` |
| 在「用户名」输入 `{{用户名}}` / 填写 | `fill` | `target` + `value` |
| 按 `Enter` / 按 `Control+A` | `press` | `key`（target 可选） |
| 选择「选项」/ 下拉选择 | `select` | `target` + `value` |
| 勾选/取消勾选 | `check` / `uncheck` | `target` |
| 悬停「…」 | `hover` | `target` |
| 等待「…」出现/可见 | `waitFor` 或 `expectVisible` | 有 target；无 target 仅 `state=visible/attached`（页面加载等待） |
| 看到/应该出现文本「…」 | `expectText` | `target` + `value` |
| 输入框的值应为「…」 | `expectValue` | `target` + `value` |
| 地址应为 `…` / 标题应为「…」 | `expectURL` / `expectTitle` | `url`/`value` |
| 截图 | `screenshot` | 无 |
| 设置视口 `WxH` | `setViewport` | `width` + `height`（100..4096） |

**v2 已全部结构化**（不要再以「不支持」为由跳过）：右击 `rightclick`、上传 `setInputFiles`、拖拽 `dragTo`、
派发事件 `dispatchEvent`、键盘鼠标原语、iframe（`by:'frame'` + pipeline 的 `frame` 算子）、多标签页
（`newPage/switchPage/closePage`）、网络拦截（`route/unroute`）、索引与过滤（`nth/first/last/filter/and/or/child`）、
22 条断言（含 `soft`）、等待/存储/仿真/取证/API 请求、**坐标与触屏五动作**（P0：`mouseClick` / `mouseDown` / `mouseUp` / `tap` / `locatorTap`；后两个需 context `hasTouch: true`，编译期固定产出 `TOUCH_REQUIRES_HASTOUCH` 告警，**不要**因为「没有触屏」就降级 code）。

> **降级规则（D10）**：默认 steps，只有契约 `FALLBACK_CLASSES` 里的 **7 类「不可声明化」能力**才降级 code ——
> 任意 JS 执行（`evaluate`/`waitForFunction`/`addInitScript`）、运行时数据驱动的动态循环/分支、自定义 fixture、
> `expect.poll` 轮询断言、HAR 精细编辑、`webServer`/`globalSetup` 级编排、视觉坐标类精细操作（**坐标点击已结构化**：
> `mouseClick`/`mouseDown`/`mouseUp`/`tap`/`locatorTap`，此类只剩「分辨率相关的像素级精细操作」）。
> `FALLBACK_CLASSES` 还有第 8 个值 `notApplicable`（与 steps 语义无关，如属性读取 / 事件订阅）：它**不是能力缺口**，
> 也不许用它掩盖「其实能声明化」的成员（同族已有 step 的必须写清为什么）。
> **定位找不到、超时、元素重复，属于勘探不足**，应回 MCP 重新取事实并修 steps（换语义定位器 / `exact` / `filter` / `nth`），**不得降级**。
> 被跳过的 NL 行必须产出 `NL_UNSUPPORTED_ACTION`/`NL_LINE_UNMAPPED` 告警并在计划里记录。
> 完整映射与判定见 `references/locator-capability.md`。

## 4. Target 书写

harness 通过框架 MCP 快照/查找获得页面事实后，把 target 写成官方 locator 声明（v1 八族 + v2 四族）：

```jsonc
// v1 八族（形状不变）
{ "by": "role", "role": "button", "name": "登录", "exact": true, "checked": false, "disabled": false }
{ "by": "testId", "testId": "hello" }
{ "by": "label", "text": "用户名" }
{ "by": "placeholder", "text": "请输入" }
{ "by": "text", "text": "提交", "exact": true }
{ "by": "alt", "text": "图片说明" }
{ "by": "title", "text": "提示" }
{ "by": "css", "selector": "#submit" }          // 兜底；UI 标注“不推荐”，必出 CSS_SELECTOR 告警
// v2 四族
{ "by": "xpath", "selector": "//button[@id='go']" }  // 必出 XPATH_SELECTOR 告警
{ "by": "page" }                                     // 页面级动作的显式目标
{ "by": "frame", "name": "pay-frame" }               // 或 {"url":"…"} / {"index":0} / {"target":{…}}
// pipeline：root + 算子链（nth/first/last/filter/and/or/child/frame，≤8 个算子里；嵌套 ≤4）
{ "by": "pipeline",
  "root": { "by": "css", "selector": "tr.vxe-body--row" },
  "ops": [ { "op": "filter", "hasText": "缺省账户" },
           { "op": "child", "target": { "by": "role", "role": "button", "name": "编辑" } },
           { "op": "nth", "index": 0 } ] }
```

优先级：role → testId → label/placeholder/text/alt/title → css/xpath（兜底，必告警）→ pipeline（多元素/作用域/iframe）。
避免动态 class 与 `nth-child`；需要"第几个/范围内"时用 pipeline 算子而不是拼字符串。
断言必须是官方 Web-First 断言（`expect(locator).toBeVisible()/toHaveText()/toHaveValue()`）；不要 sleep，不要自造断言。

## 5. 生成产物的最小 shape

```jsonc
{
  "steps": [
    { "id": "s1", "action": "goto", "url": "http://127.0.0.1:4174/" },
    { "id": "s2", "action": "expectText", "target": { "by": "testId", "testId": "hello" }, "value": "你好，自动化" }
  ],
  "stepOrigin": { "s1": { "nlLine": 2 }, "s2": { "nlLine": 3 } },
  "generatorVersion": "pw-auto-test/1.0.0"
}
```

`stepOrigin` 每个 stepId 都必须有；行号必须落在 NL 文本行数范围内。submit 时若行号越界/缺失会 `422 NL_SUBMIT_INVALID`。

## 6. 告警码（来自服务端）

| code | 含义 | 处理 |
|---|---|---|
| `NL_LINE_UNMAPPED` | 某行未映射到步骤 | 补生成/标记为注释；不可忽略 |
| `NL_TARGET_AMBIGUOUS` | 定位器可能匹配多个元素 | 用框架 MCP snapshot 收紧 name/exact |
| `NL_UNSUPPORTED_ACTION` | 动作不在 **83** 动作白名单 | 先用 `action-catalog.md` 找等价动作；确属 `FALLBACK_CLASSES` 的 7 类不可声明化能力才走 `mode:code`（`notApplicable` 不算缺口） |
| `NL_NO_ASSERTION` | 只有操作、没有断言 | 至少补一条官方 expect |

## 7. 示例：数据驱动

NL：

```text
# 两行问候
打开 http://127.0.0.1:4174/?name={{名字}}
页面上应该出现「你好，{{名字}}」
```

数据行：`[{"名字":"自动化"},{"名字":"张三"}]`；生成后保留 `{{名字}}`，带 `datasetId` 运行 → 每行一个 item
（`itemKey=caseId#row:N`，`title` 含 `[row:N]`）。详见 `data-driven.md`。

## 8. 业务语义（复用一段业务流程）

「多步骤组合复用」用 `semantic` 步骤表达，**不要复制**内部原子步骤：

```jsonc
{ "id": "s3", "action": "semantic", "semanticId": "sem_123",
  "args": { "path": "/login", "account": "{{用户名}}" } }
```

规则：

- 实参 `args` 的值是**绑定模板**：可以含 `{{列}}`（调用点可见数据集），也可以是字面量；
- 语义**内部**只认形参：写 `{{用户名}}` 会报「未定义变量」（`INVALID_STEP`），必须用 `{{account}}` 再由调用点映射；
- 必填参数（`required:true` 且无 `defaultValue`）缺失 → `SEMANTIC_PARAM_MISSING`；未声明的键只警告 `SEMANTIC_ARG_UNDECLARED`；
- 报告标题默认 `业务语义 <name>`（可用步骤 `label` 覆盖）；编译产物是 `test.step(..., { box:true, params:{ semanticId, semanticName, semanticVersion, args } })`，
  其中 `params.args` 是**模板原文**（不含行数据，避免 trace 泄露业务数据）。

### 语义的 NL 与用例 NL 的三处差异

| # | 用例 NL | 语义 NL |
|---|---|---|
| 1 | submit 不接受 `params` | submit 可带 `params`（键必须在目标/被引用语义已声明），**仅键名校验、不落库** |
| 2 | accept 只写 `steps/stepOrigin/nl` | accept 额外**派生 `params`** 并做影响面扫描（破坏性变更需 `force`，否则 `409 NL_STALE`） |
| 3 | 可接受 `code` 模式 | **不支持 code**：生成结果必须给 `steps` |

完整口径（D1–D9、快照、影响面门禁、失败归因）见仓库 `docs/SEMANTICS.md`。

## 9. 默认判定：用例 vs 业务语义（D5）

用户只给「一段业务描述」时，**默认按用例**处理（一行一句 → `POST /cases`），不要主动拆成语义。判定规则：

| 情形 | 做法 |
|---|---|
| 没给目录、没说用途 | **默认用例**；写进 `用例/`（本地目录场景）或直接建 NL 用例 |
| 内容像「会被多条用例复用的业务操作」（登录 / 下单 / 审批 / 提交表单） | 先生成用例；再给**一句**建议：「这段可存为业务语义，后续多条用例只写一行引用」 |
| 用户明确说「做成语义 / 复用」 | 才走 §8 的语义链路（草稿 → 生成 → accept → 用例引用） |
| 用户只说「先跑通」 | 用例，不做语义抽象（不为复用而拆分） |

纪律：**不自动创建语义、不自动把现有用例抽成语义、不猜目录归属**；沉淀必须是用户确认后的显式动作
（自动物化属 P1 未交付，见 `docs/SEMANTICS.md` §0）。
