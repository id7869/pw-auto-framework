# 动作目录（action-catalog）

> 本文件由 `scripts/gen-parity-report.mjs` 从 `packages/contracts/src/actions.ts` 生成，**请勿手改**。
> 一致性校验：`node scripts/gen-parity-report.mjs --check`（契约改了没重生成 → CI 红）。
> 官方包：`@playwright/test@1.65.0`；动作总数 85（v1 18 + v2 增量 67）。

## 0. 速记

- 步骤最小 shape：`{"id":"s1","action":"click","target":{"by":"role","role":"button","name":"提交"}}`
- 通用字段（所有动作都接受）：`label`、`timeoutMs`、`strictMode`；`label` 覆盖 test.step 标题，`timeoutMs` 覆盖本步超时，`strictMode` 取 `strict|first|last`。
- 目标：8 族 v1（role/testId/label/placeholder/text/alt/title/css）+ 4 族 v2（xpath/page/frame/pipeline）；pipeline 算子 `nth`、`first`、`last`、`filter`、`and`、`or`、`child`、`frame`（最多 8 个，嵌套 ≤ 4）。
- 断言动作（22 条）一律支持 `soft: true`（软失败：记失败但不中断用例）。

## 1. 分组索引

| 分组 | 动作 |
|---|---|
| 导航 | `goto`、`goBack`、`goForward`、`reload` |
| 交互 | `click`、`dblclick`、`fill`、`press`、`select`、`check`、`uncheck`、`hover`、`rightclick`、`type`、`clear`、`focus`、`blur`、`dragTo`、`setInputFiles`、`dispatchEvent`、`scrollIntoViewIfNeeded`、`locatorTap` |
| 键盘鼠标 | `keyboardDown`、`keyboardUp`、`mouseMove`、`mouseWheel`、`mouseClick`、`mouseDown`、`mouseUp`、`tap` |
| 断言 | `expectVisible`、`expectText`、`expectValue`、`expectURL`、`expectTitle`、`expectHidden`、`expectAttached`、`expectDetached`、`expectEnabled`、`expectDisabled`、`expectEditable`、`expectFocused`、`expectInViewport`、`expectChecked`、`expectUnchecked`、`expectCount`、`expectAttribute`、`expectCSS`、`expectClass`、`expectScreenshot`、`expectAriaSnapshot`、`expectResponse` |
| 等待 | `waitFor`、`waitForLoadState`、`waitForURL`、`waitForRequest`、`waitForResponse`、`waitForDownload`、`waitForTimeout` |
| 网络 | `route`、`unroute` |
| 对话框 | `dialogHandle` |
| 页面 | `newPage`、`switchPage`、`closePage` |
| 视口 | `setViewport` |
| 存储 | `storageSave`、`storageLoad`、`cookiesClear` |
| 仿真 | `emulateMedia`、`setOffline`、`clockInstall`、`clockFastForward`、`clockRunFor`、`clockPauseAt`、`clockResume` |
| 取证 | `screenshot`、`attach`、`ariaSnapshot`、`pdf`、`elementScreenshot` |
| API | `apiRequest` |
| 复用 | `semantic` |
| 副作用 | `expectNetworkSideEffect`、`expectDomMutation` |

## 2. 逐动作

### `goto` · 打开网址

- 分组：导航；v1 动作；target：不需要（页面）；soft：不支持
- 官方 API：`page.goto(url, options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `url` | 是 | 长度 1..4096；http/https 绝对地址（可含 {{列}} 变量） |

```jsonc
{
  "id": "s1",
  "action": "goto",
  "url": "http://127.0.0.1:4174/list"
}
```

### `click` · 点击

- 分组：交互；v1 动作；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.click(options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `button` | 否 | 枚举：left / right / middle |
| `clickCount` | 否 | 范围 1..3 |

```jsonc
{
  "id": "s1",
  "action": "click",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `dblclick` · 双击

- 分组：交互；v1 动作；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.dblclick(options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `button` | 否 | 枚举：left / right / middle |

```jsonc
{
  "id": "s1",
  "action": "dblclick",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `fill` · 填写

- 分组：交互；v1 动作；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.fill(value, options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `value` | 是 | 长度 0..8192 |

```jsonc
{
  "id": "s1",
  "action": "fill",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "value": "示例值"
}
```

### `press` · 按键

- 分组：交互；v1 动作；target：可选（元素定位器）；soft：不支持
- 官方 API：`locator.press(key) / page.keyboard.press(key)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `key` | 是 | 长度 1..64 |
| `delayMs` | 否 | 范围 0..5000 |

```jsonc
{
  "id": "s1",
  "action": "press",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "key": "Enter"
}
```

### `select` · 选择下拉项

- 分组：交互；v1 动作；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.selectOption(values)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `value` | 是 | 长度 0..8192；多个值用英文逗号分隔，编译成数组 |

```jsonc
{
  "id": "s1",
  "action": "select",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "value": "示例值"
}
```

### `check` · 勾选

- 分组：交互；v1 动作；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.check(options?)`

```jsonc
{
  "id": "s1",
  "action": "check",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `uncheck` · 取消勾选

- 分组：交互；v1 动作；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.uncheck(options?)`

```jsonc
{
  "id": "s1",
  "action": "uncheck",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `hover` · 悬停

- 分组：交互；v1 动作；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.hover(options?)`

```jsonc
{
  "id": "s1",
  "action": "hover",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `waitFor` · 等待元素状态

- 分组：等待；v1 动作；target：可选（元素定位器）；soft：不支持
- 官方 API：`locator.waitFor(options?) / page.waitForSelector(selector)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `state` | 否 | 枚举：visible / hidden / attached / detached |

```jsonc
{
  "id": "s1",
  "action": "waitFor",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectVisible` · 可见

- 分组：断言；v1 动作；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeVisible()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectVisible",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectText` · 文本

- 分组：断言；v1 动作；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toHaveText(text)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `value` | 是 | 长度 0..8192 |
| `exact` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectText",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "value": "示例值"
}
```

### `expectValue` · 输入值

- 分组：断言；v1 动作；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toHaveValue(value)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `value` | 是 | 长度 0..8192 |

```jsonc
{
  "id": "s1",
  "action": "expectValue",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "value": "示例值"
}
```

### `expectURL` · 页面 URL

- 分组：断言；v1 动作；target：可选（页面）；soft：支持
- 官方 API：`expect(page).toHaveURL(url)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `url` | 否 | 长度 0..4096；http/https 绝对地址（可含 {{列}} 变量） |
| `value` | 否 | 长度 0..4096 |

- 至少给一个：`url` 或 `value`

```jsonc
{
  "id": "s1",
  "action": "expectURL",
  "target": {
    "by": "page"
  },
  "url": "http://127.0.0.1:4174/list"
}
```

### `expectTitle` · 页面标题

- 分组：断言；v1 动作；target：可选（页面）；soft：支持
- 官方 API：`expect(page).toHaveTitle(title)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `value` | 是 | 长度 0..4096 |

```jsonc
{
  "id": "s1",
  "action": "expectTitle",
  "target": {
    "by": "page"
  },
  "value": "示例值"
}
```

### `screenshot` · 截图

- 分组：取证；v1 动作；target：可选（元素或页面）；soft：不支持
- 官方 API：`page.screenshot(options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `fullPage` | 否 | — |
| `path` | 否 | 长度 0..1024 |
| `name` | 否 | 长度 0..200 |

```jsonc
{
  "id": "s1",
  "action": "screenshot",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `setViewport` · 设置视口

- 分组：视口；v1 动作；target：不需要（页面）；soft：不支持
- 官方 API：`page.setViewportSize({ width, height })`

| 字段 | 必填 | 约束 |
|---|---|---|
| `width` | 是 | 范围 100..4096 |
| `height` | 是 | 范围 100..4096 |

```jsonc
{
  "id": "s1",
  "action": "setViewport",
  "width": 1280,
  "height": 720
}
```

### `semantic` · 业务语义

- 分组：复用；v1 动作；target：不需要（页面）；soft：不支持
- 官方 API：`test.step(title, body)（业务语义内联为嵌套步骤，不新增官方 API）`

| 字段 | 必填 | 约束 |
|---|---|---|
| `semanticId` | 是 | 长度 1..160 |
| `args` | 否 | 键名 /^[A-Za-z_][A-Za-z0-9_]{0,63}$/；实参映射：键为安全标识符，值可含 {{列}} |

```jsonc
{
  "id": "s1",
  "action": "semantic",
  "semanticId": "sem_login"
}
```

### `goBack` · 后退

- 分组：导航；v2 增量；target：可选（页面）；soft：不支持
- 官方 API：`page.goBack(options?)`

```jsonc
{
  "id": "s1",
  "action": "goBack",
  "target": {
    "by": "page"
  }
}
```

### `goForward` · 前进

- 分组：导航；v2 增量；target：可选（页面）；soft：不支持
- 官方 API：`page.goForward(options?)`

```jsonc
{
  "id": "s1",
  "action": "goForward",
  "target": {
    "by": "page"
  }
}
```

### `reload` · 刷新页面

- 分组：导航；v2 增量；target：可选（页面）；soft：不支持
- 官方 API：`page.reload(options?)`

```jsonc
{
  "id": "s1",
  "action": "reload",
  "target": {
    "by": "page"
  }
}
```

### `rightclick` · 右键点击

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.click({ button: 'right' })`

```jsonc
{
  "id": "s1",
  "action": "rightclick",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `type` · 逐字输入

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.pressSequentially(text)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `value` | 是 | 长度 0..8192 |
| `delayMs` | 否 | 范围 0..5000 |

```jsonc
{
  "id": "s1",
  "action": "type",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "value": "示例值"
}
```

### `clear` · 清空输入框

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.clear()`

```jsonc
{
  "id": "s1",
  "action": "clear",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `focus` · 聚焦

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.focus()`

```jsonc
{
  "id": "s1",
  "action": "focus",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `blur` · 失焦

- 分组：交互；v2 增量；target：可选（元素定位器）；soft：不支持
- 官方 API：`locator.blur()`

```jsonc
{
  "id": "s1",
  "action": "blur",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `dragTo` · 拖拽到目标

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.dragTo(target, options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `targetTo` | 是 | 拖拽终点定位器 |

```jsonc
{
  "id": "s1",
  "action": "dragTo",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "targetTo": {
    "by": "text",
    "text": "目标位置"
  }
}
```

### `setInputFiles` · 上传文件

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.setInputFiles(files)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `files` | 是 | 长度 1..10；文件路径数组，支持 {{列}} 变量 |

```jsonc
{
  "id": "s1",
  "action": "setInputFiles",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "files": [
    "/tmp/a.pdf"
  ]
}
```

### `dispatchEvent` · 派发 DOM 事件

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.dispatchEvent(type, eventInit?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `eventType` | 是 | 长度 0..64 |
| `eventInit` | 否 | 长度 0..8192；JSON 字符串 |

```jsonc
{
  "id": "s1",
  "action": "dispatchEvent",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "eventType": "click"
}
```

### `scrollIntoViewIfNeeded` · 滚动到可见

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.scrollIntoViewIfNeeded(options?)`

```jsonc
{
  "id": "s1",
  "action": "scrollIntoViewIfNeeded",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `keyboardDown` · 按下按键

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.keyboard.down(key)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `key` | 是 | 长度 1..64 |

```jsonc
{
  "id": "s1",
  "action": "keyboardDown",
  "key": "Enter"
}
```

### `keyboardUp` · 抬起按键

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.keyboard.up(key)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `key` | 是 | 长度 1..64 |

```jsonc
{
  "id": "s1",
  "action": "keyboardUp",
  "key": "Enter"
}
```

### `mouseMove` · 移动鼠标

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.mouse.move(x, y, options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `x` | 是 | 范围 0..10000 |
| `y` | 是 | 范围 0..10000 |

```jsonc
{
  "id": "s1",
  "action": "mouseMove",
  "x": 0,
  "y": 0
}
```

### `mouseWheel` · 滚轮

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.mouse.wheel(deltaX, deltaY)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `x` | 是 | 范围 -10000..10000 |
| `y` | 是 | 范围 -10000..10000 |

```jsonc
{
  "id": "s1",
  "action": "mouseWheel",
  "x": 0,
  "y": 0
}
```

### `expectHidden` · 隐藏

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeHidden()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectHidden",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectAttached` · 已挂载

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeAttached()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectAttached",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectDetached` · 已分离

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeDetached()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectDetached",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectEnabled` · 可用

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeEnabled()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectEnabled",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectDisabled` · 禁用

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeDisabled()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectDisabled",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectEditable` · 可编辑

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeEditable()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectEditable",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectFocused` · 已聚焦

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeFocused()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectFocused",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectInViewport` · 在视口内

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeInViewport()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectInViewport",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectChecked` · 已勾选

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toBeChecked()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectChecked",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectUnchecked` · 未勾选

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).not.toBeChecked()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectUnchecked",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectCount` · 元素数量

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toHaveCount(count)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `count` | 是 | 范围 0..10000 |

```jsonc
{
  "id": "s1",
  "action": "expectCount",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "count": 1
}
```

### `expectAttribute` · 属性值

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toHaveAttribute(name, value)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `name` | 是 | 长度 1..128 |
| `value` | 是 | 长度 0..8192 |

```jsonc
{
  "id": "s1",
  "action": "expectAttribute",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "name": "样式名",
  "value": "示例值"
}
```

### `expectCSS` · CSS 属性

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toHaveCSS(name, value)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `name` | 是 | 长度 1..128 |
| `value` | 是 | 长度 0..1024 |

```jsonc
{
  "id": "s1",
  "action": "expectCSS",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "name": "样式名",
  "value": "示例值"
}
```

### `expectClass` · class 包含

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toHaveClass(value)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `value` | 是 | 长度 0..4096 |

```jsonc
{
  "id": "s1",
  "action": "expectClass",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "value": "示例值"
}
```

### `expectScreenshot` · 截图基线

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toHaveScreenshot()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `name` | 否 | 长度 0..200 |
| `fullPage` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "expectScreenshot",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectAriaSnapshot` · aria 快照

- 分组：断言；v2 增量；target：必填（元素定位器）；soft：支持
- 官方 API：`expect(locator).toMatchAriaSnapshot(yaml)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `value` | 是 | 长度 0..32768 |

```jsonc
{
  "id": "s1",
  "action": "expectAriaSnapshot",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "value": "示例值"
}
```

### `expectResponse` · 接口响应

- 分组：断言；v2 增量；target：不需要（页面）；soft：支持
- 官方 API：`expect(response).toBeOK() / toHaveStatus(code)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `soft` | 否 | — |
| `expectedStatus` | 否 | 范围 100..599 |

```jsonc
{
  "id": "s1",
  "action": "expectResponse"
}
```

### `waitForLoadState` · 等待加载状态

- 分组：等待；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.waitForLoadState('load' | 'domcontentloaded' | 'networkidle')`

| 字段 | 必填 | 约束 |
|---|---|---|
| `loadState` | 否 | 枚举：load / domcontentloaded / networkidle |

```jsonc
{
  "id": "s1",
  "action": "waitForLoadState"
}
```

### `waitForURL` · 等待 URL

- 分组：等待；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.waitForURL(url, options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `url` | 是 | 长度 0..4096；http/https 绝对地址（可含 {{列}} 变量） |

```jsonc
{
  "id": "s1",
  "action": "waitForURL",
  "url": "http://127.0.0.1:4174/list"
}
```

### `waitForRequest` · 等待请求

- 分组：等待；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.waitForRequest(urlOrPredicate)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `url` | 是 | 长度 0..4096 |

```jsonc
{
  "id": "s1",
  "action": "waitForRequest",
  "url": "http://127.0.0.1:4174/list"
}
```

### `waitForResponse` · 等待响应

- 分组：等待；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.waitForResponse(urlOrPredicate)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `url` | 是 | 长度 0..4096 |
| `expectedStatus` | 否 | 范围 100..599 |

```jsonc
{
  "id": "s1",
  "action": "waitForResponse",
  "url": "http://127.0.0.1:4174/list"
}
```

### `waitForDownload` · 等待下载

- 分组：等待；v2 增量；target：可选（页面）；soft：不支持
- 官方 API：`page.waitForEvent('download') + download.saveAs(path)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `savePath` | 否 | 长度 0..1024 |

```jsonc
{
  "id": "s1",
  "action": "waitForDownload",
  "target": {
    "by": "page"
  }
}
```

### `waitForTimeout` · 固定等待（慎用）

- 分组：等待；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.waitForTimeout(ms)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `timeoutMs` | 是 | 范围 0..120000 |

```jsonc
{
  "id": "s1",
  "action": "waitForTimeout",
  "timeoutMs": 5000
}
```

### `route` · 拦截网络请求

- 分组：网络；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.route(url, handler)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `url` | 是 | 长度 0..2048 |
| `routeAction` | 是 | 枚举：fulfill / abort / continue / fallback |
| `routeStatus` | 否 | 范围 100..599 |
| `routeBody` | 否 | 长度 0..65536 |
| `routeContentType` | 否 | 长度 0..128 |

```jsonc
{
  "id": "s1",
  "action": "route",
  "url": "http://127.0.0.1:4174/list",
  "routeAction": "fulfill"
}
```

### `unroute` · 取消网络拦截

- 分组：网络；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.unroute(url?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `url` | 否 | 长度 0..2048 |

```jsonc
{
  "id": "s1",
  "action": "unroute"
}
```

### `dialogHandle` · 处理对话框

- 分组：对话框；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.once('dialog', dialog => dialog.accept()/dismiss())`

| 字段 | 必填 | 约束 |
|---|---|---|
| `dialogAction` | 是 | 枚举：accept / dismiss |
| `value` | 否 | 长度 0..4096；accept 时可填 prompt 文本 |

```jsonc
{
  "id": "s1",
  "action": "dialogHandle",
  "dialogAction": "accept"
}
```

### `newPage` · 新建标签页

- 分组：页面；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`context.newPage()`

```jsonc
{
  "id": "s1",
  "action": "newPage"
}
```

### `switchPage` · 切换标签页

- 分组：页面；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`context.pages()[index]`

| 字段 | 必填 | 约束 |
|---|---|---|
| `tabIndex` | 是 | 范围 0..20 |

```jsonc
{
  "id": "s1",
  "action": "switchPage",
  "tabIndex": 0
}
```

### `closePage` · 关闭标签页

- 分组：页面；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.close()`

```jsonc
{
  "id": "s1",
  "action": "closePage"
}
```

### `storageSave` · 保存存储状态

- 分组：存储；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`context.storageState({ path })`

| 字段 | 必填 | 约束 |
|---|---|---|
| `path` | 是 | 长度 0..1024 |

```jsonc
{
  "id": "s1",
  "action": "storageSave",
  "path": "output/artifact.json"
}
```

### `storageLoad` · 加载存储状态

- 分组：存储；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`browser.newContext({ storageState: path })`

| 字段 | 必填 | 约束 |
|---|---|---|
| `path` | 是 | 长度 0..1024 |

```jsonc
{
  "id": "s1",
  "action": "storageLoad",
  "path": "output/artifact.json"
}
```

### `cookiesClear` · 清空 Cookie

- 分组：存储；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`context.clearCookies()`

```jsonc
{
  "id": "s1",
  "action": "cookiesClear"
}
```

### `emulateMedia` · 媒体/配色仿真

- 分组：仿真；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.emulateMedia({ media, colorScheme, reducedMotion, forcedColors })`

| 字段 | 必填 | 约束 |
|---|---|---|
| `media` | 否 | 枚举：screen / print |
| `colorScheme` | 否 | 枚举：light / dark / no-preference |
| `reducedMotion` | 否 | 枚举：reduce / no-preference |
| `forcedColors` | 否 | 枚举：active / none |

```jsonc
{
  "id": "s1",
  "action": "emulateMedia"
}
```

### `setOffline` · 离线模式

- 分组：仿真；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`context.setOffline(offline)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `offline` | 是 | — |

```jsonc
{
  "id": "s1",
  "action": "setOffline",
  "offline": true
}
```

### `attach` · 附加产物

- 分组：取证；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`testInfo.attach(name, { body | path, contentType })`

| 字段 | 必填 | 约束 |
|---|---|---|
| `attachName` | 是 | 长度 1..200 |
| `path` | 否 | 长度 0..1024 |
| `contentType` | 否 | 长度 0..128 |
| `value` | 否 | 长度 0..65536；内联文本内容（与 path 二选一） |

- 至少给一个：`path` 或 `value`

```jsonc
{
  "id": "s1",
  "action": "attach",
  "attachName": "证据"
}
```

### `ariaSnapshot` · aria 快照

- 分组：取证；v2 增量；target：可选（元素或页面）；soft：不支持
- 官方 API：`locator.ariaSnapshot() / page.ariaSnapshot()`

| 字段 | 必填 | 约束 |
|---|---|---|
| `path` | 否 | 长度 0..1024 |
| `name` | 否 | 长度 0..200 |

```jsonc
{
  "id": "s1",
  "action": "ariaSnapshot",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `pdf` · 导出 PDF

- 分组：取证；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.pdf(options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `path` | 否 | 长度 0..1024 |
| `fullPage` | 否 | — |

```jsonc
{
  "id": "s1",
  "action": "pdf"
}
```

### `apiRequest` · 发接口请求

- 分组：API；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`request.fetch(url, { method, headers, data })`

| 字段 | 必填 | 约束 |
|---|---|---|
| `method` | 是 | 枚举：GET / POST / PUT / PATCH / DELETE / HEAD |
| `url` | 是 | 长度 0..4096 |
| `headers` | 否 | — |
| `body` | 否 | 长度 0..65536 |
| `expectedStatus` | 否 | 范围 100..599 |

```jsonc
{
  "id": "s1",
  "action": "apiRequest",
  "method": "GET",
  "url": "http://127.0.0.1:4174/api/version"
}
```

### `elementScreenshot` · 元素截图

- 分组：取证；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.screenshot(options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `fullPage` | 否 | 官方 locator.screenshot 无此选项：automation 告警忽略 |

```jsonc
{
  "id": "s1",
  "action": "elementScreenshot",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `clockInstall` · 安装页面时钟

- 分组：仿真；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.clock.install({ time }) / page.clock.setFixedTime(time)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `isoTime` | 否 | 长度 0..64；ISO-8601 时间（带 Z 或 ±HH:MM 偏移）；可选：起算时间（ISO-8601，带 Z 或 ±HH:MM）；缺省=安装后从当前时间开始走 |
| `fixed` | 否 | true=时间冻结在 isoTime（等价官方 setFixedTime），此时 isoTime 必填 |

```jsonc
{
  "id": "s1",
  "action": "clockInstall"
}
```

### `clockFastForward` · 快进时钟

- 分组：仿真；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.clock.fastForward(ms)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `ms` | 是 | 范围 0..31536000000；毫秒，0..365 天；只收数字，不收函数或 "30:00" 这类字符串时长 |

```jsonc
{
  "id": "s1",
  "action": "clockFastForward",
  "ms": 0
}
```

### `clockRunFor` · 推进时钟（触发定时器）

- 分组：仿真；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.clock.runFor(ms)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `ms` | 是 | 范围 0..31536000000；毫秒，0..365 天；推进并触发期间到点的定时器 |

```jsonc
{
  "id": "s1",
  "action": "clockRunFor",
  "ms": 0
}
```

### `clockPauseAt` · 暂停在指定时间

- 分组：仿真；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.clock.pauseAt(time)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `isoTime` | 是 | 长度 0..64；ISO-8601 时间（带 Z 或 ±HH:MM 偏移）；ISO-8601，带 Z 或 ±HH:MM 偏移 |

```jsonc
{
  "id": "s1",
  "action": "clockPauseAt",
  "isoTime": "示例"
}
```

### `clockResume` · 恢复时钟

- 分组：仿真；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.clock.resume()`

```jsonc
{
  "id": "s1",
  "action": "clockResume"
}
```

### `mouseClick` · 坐标点击

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.mouse.click(x, y, options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `x` | 是 | 范围 0..10000；视口坐标（CSS 像素，页面左上角为原点） |
| `y` | 是 | 范围 0..10000；视口坐标（CSS 像素，页面左上角为原点） |
| `button` | 否 | 枚举：left / right / middle |
| `clickCount` | 否 | 范围 1..3；2 = 同一坐标连按两次（等价官方 page.mouse.dblclick(x, y)） |
| `delayMs` | 否 | 范围 0..5000；按下与抬起之间的毫秒间隔（官方 click 的 delay） |

```jsonc
{
  "id": "s1",
  "action": "mouseClick",
  "x": 0,
  "y": 0
}
```

### `mouseDown` · 按下鼠标

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.mouse.down(options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `x` | 是 | 范围 0..10000；先 page.mouse.move(x, y) 再按下（官方 down 本身不收坐标） |
| `y` | 是 | 范围 0..10000；先 page.mouse.move(x, y) 再按下（官方 down 本身不收坐标） |
| `button` | 否 | 枚举：left / right / middle |

```jsonc
{
  "id": "s1",
  "action": "mouseDown",
  "x": 0,
  "y": 0
}
```

### `mouseUp` · 抬起鼠标

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.mouse.up(options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `x` | 是 | 范围 0..10000；先 page.mouse.move(x, y) 再抬起（官方 up 本身不收坐标） |
| `y` | 是 | 范围 0..10000；先 page.mouse.move(x, y) 再抬起（官方 up 本身不收坐标） |
| `button` | 否 | 枚举：left / right / middle |

```jsonc
{
  "id": "s1",
  "action": "mouseUp",
  "x": 0,
  "y": 0
}
```

### `tap` · 坐标轻点（触屏）

- 分组：键盘鼠标；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.touchscreen.tap(x, y)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `x` | 是 | 范围 0..10000；需 context hasTouch: true（官方要求；未开启会抛错） |
| `y` | 是 | 范围 0..10000；需 context hasTouch: true（官方要求；未开启会抛错） |

```jsonc
{
  "id": "s1",
  "action": "tap",
  "x": 0,
  "y": 0
}
```

### `locatorTap` · 元素轻点（触屏）

- 分组：交互；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`locator.tap(options?)`

```jsonc
{
  "id": "s1",
  "action": "locatorTap",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  }
}
```

### `expectNetworkSideEffect` · 网络副作用断言

- 分组：副作用；v2 增量；target：不需要（页面）；soft：不支持
- 官方 API：`page.waitForRequest(urlOrPredicate, options?)`

| 字段 | 必填 | 约束 |
|---|---|---|
| `pattern` | 是 | 长度 1..4096；URL 匹配模式（glob 或完整 URL，可含 {{列}} 变量） |
| `withinMs` | 是 | 范围 0..120000；观察窗口毫秒；超时转成可读断言失败（含最近请求） |

```jsonc
{
  "id": "s1",
  "action": "expectNetworkSideEffect",
  "pattern": "示例",
  "withinMs": 0
}
```

### `expectDomMutation` · DOM 变化断言

- 分组：副作用；v2 增量；target：必填（元素定位器）；soft：不支持
- 官方 API：`expect.poll(async () => locator.ariaSnapshot(), { timeout })`

| 字段 | 必填 | 约束 |
|---|---|---|
| `withinMs` | 是 | 范围 0..120000；观察窗口毫秒（expect.poll 的 timeout） |

```jsonc
{
  "id": "s1",
  "action": "expectDomMutation",
  "target": {
    "by": "role",
    "role": "button",
    "name": "提交",
    "exact": true
  },
  "withinMs": 0
}
```
