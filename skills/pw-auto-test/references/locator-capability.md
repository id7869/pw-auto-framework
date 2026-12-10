# 定位能力：官方 API ↔ steps 映射、组合范式与已知陷阱

> 权威来源：`packages/contracts/src/target.ts`（12 个定位族 + 8 个管道算子）、`packages/automation/src/compiler/locator.ts`（代码生成）。
> 机器可读的对齐报表见 `docs/CAPABILITY_PARITY.md`（由 `scripts/gen-parity-report.mjs` 生成）。
>
> 一句话：**steps 的定位表达力 = 官方 Locator 链式 API 的声明式子集**（12 族 + 8 算子，无任意 JS），
> 只有「不可声明化」能力才需要 `mode:"code"`（见 §5）。

## 1. 定位族 ↔ 官方代码

| `target.by` | 生成代码 | 可带参数 | 告警 |
|---|---|---|---|
| `role` | `page.getByRole(role, { name, exact, level, checked, disabled, expanded, includeHidden, pressed, selected })` | role(必填,≤64)、name(≤4096)、exact、level(1..6)、6 个状态位 | — |
| `testId` | `page.getByTestId(testId)` | testId(必填,≤1024) | — |
| `label` | `page.getByLabel(text, { exact })` | text(必填,≤4096)、exact | — |
| `placeholder` | `page.getByPlaceholder(text, { exact })` | 同上 | — |
| `text` | `page.getByText(text, { exact })` | 同上 | — |
| `alt` | `page.getByAltText(text, { exact })` | 同上 | — |
| `title` | `page.getByTitle(text, { exact })` | 同上 | — |
| `css` | `page.locator(selector)` | selector(必填,≤2048) | **CSS_SELECTOR**（兜底，仅告警） |
| `xpath` | `page.locator("xpath=" + selector)` | selector(必填,≤2048) | **XPATH_SELECTOR**（仅告警） |
| `page` | 页面级接收者（`page`/`context`） | — | — |
| `frame` | `page.frameLocator(name/url/index/target)` | name、url、index，或 `target`（用定位器描述 iframe 元素） | — |
| `pipeline` | `root` 起链，逐个算子追加（见 §2） | root + ops(1..8) | 依 root/叶子而定 |

> role 的状态位取官方 `getByRole` 的 `checked/disabled/expanded/includeHidden/pressed/selected`；
> 例：`{"by":"role","role":"checkbox","name":"同意","checked":true}` → `getByRole("checkbox",{name:"同意",checked:true})`。

## 2. 管道算子 ↔ 官方链式调用

| 算子 | 生成代码 | 参数 |
|---|---|---|
| `nth` | `.nth(index)` | index(0..9999) |
| `first` | `.first()` | — |
| `last` | `.last()` | — |
| `filter` | `.filter({ hasText, hasNotText, visible, has, hasNot })` | 至少一个条件；`has`/`hasNot` 是嵌套 target |
| `and` | `.and(target)` | 目标定位器 |
| `or` | `.or(target)` | 目标定位器 |
| `child` | `.locator(selector)`（相对子定位） | 目标定位器 |
| `frame` | `frameLocator(...)` / `.contentFrame()` | 目标定位器（进入子 frame） |

硬约束：**算子 ≤ 8 个、嵌套 ≤ 4 层**；`frame` 之后不能再接 `nth/first/last/and/or`（FrameLocator 不支持索引与集合运算），
只能接 `child/filter/frame`。违规由契约校验直接返回 `INVALID_STEP`，消息会指出第几个算子。

## 3. 组合范式（真实业务用过）

### 3.1 按行文本过滤表格行，再点该行的按钮

```jsonc
{ "by": "pipeline",
  "root": { "by": "css", "selector": "tr.vxe-body--row" },
  "ops": [
    { "op": "filter", "hasText": "缺省账户" },
    { "op": "child", "target": { "by": "role", "role": "button", "name": "编辑" } },
    { "op": "nth", "index": 0 }
  ] }
```

### 3.2 同名按钮的隐藏副本（strict mode violation）

```jsonc
{ "by": "pipeline",
  "root": { "by": "role", "role": "button", "name": "保存", "exact": true },
  "ops": [ { "op": "filter", "visible": true }, { "op": "first" } ] }
```

等价于官方 `.filter({ visible: true }).first()`；**不要**在 css 里拼 `:nth-match(...)`（索引随渲染顺序变，换数据即失效）。

### 3.3 表单字段作用域（避免命中只读副本）

```jsonc
{ "by": "pipeline",
  "root": { "by": "css", "selector": ".elPlus-form-item" },
  "ops": [
    { "op": "filter", "hasText": "总正式额度" },
    { "op": "child", "target": { "by": "css", "selector": "input:not([disabled])" } }
  ] }
```

### 3.4 iframe 内定位

```jsonc
{ "by": "pipeline",
  "root": { "by": "text", "text": "外层" },
  "ops": [
    { "op": "frame", "target": { "by": "css", "selector": "iframe#pay" } },
    { "op": "child", "target": { "by": "role", "role": "button", "name": "确认支付" } }
  ] }
```

单层 iframe 也可以直接写 `{"by":"frame","name":"pay-frame"}`（生成的 `frameLocator` 只接受定位器族/子定位）。

### 3.5 多标签页

`newPage` → `switchPage`（`tabIndex`）→ 操作 → `closePage`；不要手写 `page.waitForEvent("popup")`（steps 已有结构化动作）。

## 4. 已知陷阱（踩过的）

1. **金额/数字控件会自动格式化**：`fill "20000"` 后输入框显示 `20000.00`，断言必须写 `expectValue: "20000.00"`，否则永远红。
2. **vxe/自绘表格的行选中与行内编辑需要双击**：用 `dblclick` 动作，不要用 `click` 两次。
3. **自绘复选框**：`input[type=checkbox]` 常被隐藏，语义定位应落到 `role=checkbox` 或单元格文本；必要时先 `dispatchEvent("click")`。
4. **css 的 `:has-text` 命中的是容器**：对 `input` 执行 `fill` 会报 `Element is not an <input>`；改用 pipeline 的 `filter` + `child`。
5. **同一标签出现两次（原值/新值）**：先看 `disabled` 状态，用 `filter({ visible: true })` 或 role 的 `disabled: false` 收窄。
6. **等待不要 sleep**：`waitFor`（state: visible/hidden/attached/detached）/ `waitForLoadState` / `waitForResponse` 已覆盖；
   `waitForTimeout` 只用于第三方动画明确不可观测的场景，且要写理由。
7. **strict mode**：多元素命中时优先用 `nth/first/last/filter` 收窄；`strictMode: "first"|"last"` 是显式兜底，评审时必须能解释为什么。

## 5. 降级判定（D10 收敛版）

**默认一律 `mode:"steps"`。只有契约 `FALLBACK_CLASSES` 词表里的类目才允许降级 `mode:"code"`**。
词表共 **8 个取值**（7 个具体「不可声明化」类目 + `notApplicable`），逐字以 `packages/contracts/src/parity.ts` 为准：

| `fallbackClass`（契约值） | 中文标签（`FALLBACK_CLASS_LABELS`） | 判定 | 依据 |
|---|---|---|---|
| `any-js` | 任意 JS 执行 | 降级 code | `evaluate` / `waitForFunction` / `addInitScript` 属官方安全边界，steps 永不暴露 JS |
| `runtime-control-flow` | 运行期动态控制流 | 降级 code | steps 是静态声明，无运行期循环/分支 |
| `custom-fixture` | 自定义 fixture / 依赖注入 | 降级 code | 需要官方 `test.extend` |
| `polling-assertion` | 轮询断言（`expect.poll`） | 降级 code | 22 条断言无轮询形态 |
| `har-rewrite` | HAR 精细编辑 | 降级 code | `routeFromHAR` 的逐条改写不在声明式范围 |
| `server-orchestration` | 服务编排 / 全局钩子（webServer、globalSetup） | 降级 code（或环境侧） | 框架不代管被测服务与全局钩子 |
| `visual-coordinate` | 视觉坐标类精细操作 | 降级 code | **坐标点击已结构化**（`mouseClick` / `mouseDown` / `mouseUp` / `tap` / `locatorTap`，见 §5 下方「明确不降级」），此类只剩「分辨率相关的像素级精细操作」；仍需优先语义定位 |
| `notApplicable` | 与 steps 语义无关 | **不是能力缺口** | 属性读取 / 事件订阅 / 对象句柄 / 生命周期钩子：这些成员不是「编不出来」，而是「与 steps 语义无关」；**不得**用它掩盖本可声明化的成员（同族已有 step 的必须写清为什么） |

> 纪律：每条 `code-only` 都必须**显式**给出 `fallbackClass` 与中文 `why`（无默认值兜底）；缺口逐条落在
> `docs/CAPABILITY_PARITY.md` §3「每族缺口清单（邻域视检）」，对齐门禁要求「邻域静默降级 = 0」。

**明确不降级**（这些曾经被误判为缺口，现在全部结构化）：

| 曾经的缺口 | 现在的 steps 表达 |
|---|---|
| 右击 / 二级菜单 | `rightclick` + `hover` + `click` |
| 文件上传 | `setInputFiles`（`files` 数组，支持 `{{列}}`） |
| 拖拽 | `dragTo`（`target` + `targetTo`） |
| 派发自定义事件 | `dispatchEvent`（`eventType`/`eventInit`） |
| 坐标点击 / 触屏 | `mouseClick`（`page.mouse.click`）/ `mouseDown`+`mouseUp`（先 `page.mouse.move` 再 down/up）/ `tap`（`page.touchscreen.tap`，需 context `hasTouch: true`）/ `locatorTap`（`locator.tap`，同需 `hasTouch`） |
| 索引/过滤/作用域 | pipeline 的 `nth/first/last/filter/and/or/child` |
| iframe | `by:"frame"` / `frame` 算子 |
| 多标签页 | `newPage`/`switchPage`/`closePage` |
| 网络拦截/stub | `route`（fulfill/abort/continue/fallback）+ `unroute` |
| 视觉断言 | `expectScreenshot`/`expectAriaSnapshot` + 22 条断言（含 `soft`） |
| 存储/仿真/取证/PDF | `storageSave`/`storageLoad`/`cookiesClear`、`emulateMedia`/`setOffline`、`attach`/`ariaSnapshot`/`pdf` |
| API 断言 | `apiRequest` + `expectResponse` |

**定位失败不是能力缺口**：找不到元素、超时、等待不足、同名元素重复 → 回 MCP 重新勘探（`browser_snapshot`/`browser_find`），
改 steps 的定位族/`exact`/pipeline 算子，**不得降级**。

降级必须留痕：在 plan 的「降级」小节写明被跳过的 NL 行号、能力类别、为何无法声明化；被跳过行产出
`NL_UNSUPPORTED_ACTION`/`NL_TARGET_AMBIGUOUS`/`NL_LINE_UNMAPPED` 告警；报告里分别给出 steps 段与 code 段的通过率。

## 6. 自检清单（生成/接受 steps 前）

1. `action` 在 `references/action-catalog.md` 里？必填字段齐？枚举值合法？
2. `target` 用的是语义定位族（role/testId/label/placeholder/text/alt/title）？用了 css/xpath 是否已在计划里说明理由？
3. 多元素是否已用 pipeline 收窄（`filter`/`nth`）而不是猜索引？
4. 断言是官方 Web-First（22 条之一）且给了可判定值？软断言用 `soft: true` 且确实需要"失败继续"？
5. 每个步骤都有 `stepOrigin` 行号？被跳过行有告警？
