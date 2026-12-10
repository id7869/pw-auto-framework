# 官方能力对齐报表（CAPABILITY_PARITY）

> 本文件由 `scripts/gen-parity-report.mjs` 自动生成，**请勿手改**。
> 重新生成：`node scripts/gen-parity-report.mjs`
> 一致性校验：`node scripts/gen-parity-report.mjs --check`（CI 门禁，不一致退出码 1）

事实来源：`packages/contracts/src/official-surface.generated.ts`（官方类型清单）与 `packages/contracts/src/parity.ts`（逐条显式映射）。

## 1. 双指标（归类率 + 可声明化覆盖率）

口径纪律（plan §5 N0）：**禁止只报一个 100%**。归类只说「归给了谁」，等价性说「等价到什么程度」；案例 E 就是靠单一归类率掩盖了「Mouse.click 归给 locator 右击、坐标点击不可声明」的失真，所以两个数必须并列。

| 指标 | 分子 / 分母 | 值 | 目标 |
|---|---|---|---|
| 归类率 | 已归类官方成员 475 / 官方成员总数 475 | 100.00% | 100% |
| 可声明化覆盖率 | equivalence=exact 且可编译 280 / 可声明化成员 280 | 100.00% | 100% |

| 其他口径 | 值 |
|---|---|
| 官方包 | @playwright/test@1.65.0 |
| 官方成员（含 PlaywrightTestConfig 键） | 475 |
| 未归类 | 0 |
| 陈旧映射 | 0 |
| 坏载体（承载值不在契约词表） | 0 |
| 邻域 lint 违规（同族有 step 却缺 why） | 0 |
| 明确排除（policy-excluded） | 6 |

可声明化分母口径 = kind 属于 `step` / `target` / `runOption` / `caseConfig` 的官方成员；partial / tool-only / code-only 不计入分子。

## 2. 按承载种类统计（含等价性分布）

| kind | 含义 | 条数 | 等价性 |
|---|---|---|---|
| `step` | 结构化步骤（STEP_ACTIONS 有同名动作） | 174 | `exact` |
| `target` | 定位器族 / 管道算子（TARGET_BY / TARGET_OPS） | 53 | `exact` |
| `runOption` | 运行期配置（runOptionsSchema 或编译期透传的官方配置键） | 46 | `exact` |
| `caseConfig` | 用例级配置（case.config） | 7 | `exact` |
| `mcp` | 官方 MCP 工具面（白名单 / unsafe 名单） | 5 | `tool-only` |
| `cli` | 官方 CLI 命令面 | 3 | `tool-only` |
| `code-only` | 框架不提供声明式入口，只在 case.mode=code 的手写代码里出现 | 181 | `none` |
| `policy-excluded` | 明确排除（附中文原因） | 6 | `none` |

等价值分布：`exact` 280；`partial` 0；`tool-only` 8；`none` 187。

## 3. 每族缺口清单（邻域视检）

规则（plan §5 N0 邻域 lint）：**同一官方类内只要有 step 承载**，其余退回 code-only / 工具面（mcp、cli）的成员必须写中文 why，否则视为静默降级 —— 族内已证明该能力面可结构化。缺口成员标注 fallbackClass（7 类不可声明化之一或「与 steps 语义无关」）。

| 官方类 | 成员 | step | 其它结构化 | code-only | 工具面 | 缺口成员（fallbackClass / 工具面） |
|---|---|---|---|---|---|---|
| APIRequestContext | 14 | 7 | 0 | 7 | 0 | `[Symbol.asyncDispose]`（与 steps 语义无关）<br>`addCookies`（与 steps 语义无关）<br>`clearCookies`（与 steps 语义无关）<br>`cookies`（与 steps 语义无关）<br>`dispose`（与 steps 语义无关）<br>`storageState`（与 steps 语义无关）<br>`tracing`（与 steps 语义无关） |
| APIResponse | 14 | 2 | 0 | 12 | 0 | `[Symbol.asyncDispose]`（与 steps 语义无关）<br>`body`（与 steps 语义无关）<br>`dispose`（与 steps 语义无关）<br>`headers`（与 steps 语义无关）<br>`headersArray`（与 steps 语义无关）<br>`json`（与 steps 语义无关）<br>`securityDetails`（与 steps 语义无关）<br>`serverAddr`（与 steps 语义无关）<br>`statusText`（与 steps 语义无关）<br>`text`（与 steps 语义无关）<br>`timing`（与 steps 语义无关）<br>`url`（与 steps 语义无关） |
| Browser | 20 | 0 | 0 | 19 | 1 | —（族内无 step，不要求理由） |
| BrowserContext | 43 | 11 | 6 | 24 | 2 | `[Symbol.asyncDispose]`（与 steps 语义无关）<br>`addInitScript`（任意 JS 执行）<br>`addListener`（与 steps 语义无关）<br>`backgroundPages`（与 steps 语义无关）<br>`browser`（与 steps 语义无关）<br>`close`（mcp）<br>`cookies`（mcp）<br>`credentials`（与 steps 语义无关）<br>`debugger`（与 steps 语义无关）<br>`exposeBinding`（自定义 fixture / 依赖注入）<br>`exposeFunction`（自定义 fixture / 依赖注入）<br>`isClosed`（与 steps 语义无关）<br>`newCDPSession`（任意 JS 执行）<br>`off`（与 steps 语义无关）<br>`on`（与 steps 语义无关）<br>`once`（与 steps 语义无关）<br>`prependListener`（与 steps 语义无关）<br>`removeAllListeners`（与 steps 语义无关）<br>`removeListener`（与 steps 语义无关）<br>`request`（与 steps 语义无关）<br>`routeFromHAR`（HAR 精细编辑）<br>`routeWebSocket`（与 steps 语义无关）<br>`serviceWorkers`（与 steps 语义无关）<br>`setGeolocation`（与 steps 语义无关）<br>`setHTTPCredentials`（与 steps 语义无关）<br>`waitForEvent`（与 steps 语义无关） |
| Dialog | 6 | 2 | 0 | 4 | 0 | `defaultValue`（与 steps 语义无关）<br>`message`（与 steps 语义无关）<br>`page`（与 steps 语义无关）<br>`type`（与 steps 语义无关） |
| Download | 9 | 2 | 0 | 7 | 0 | `cancel`（与 steps 语义无关）<br>`createReadStream`（任意 JS 执行）<br>`delete`（与 steps 语义无关）<br>`failure`（与 steps 语义无关）<br>`page`（与 steps 语义无关）<br>`path`（与 steps 语义无关）<br>`url`（与 steps 语义无关） |
| Frame | 61 | 33 | 12 | 16 | 0 | `$$eval`（任意 JS 执行）<br>`$eval`（任意 JS 执行）<br>`addScriptTag`（任意 JS 执行）<br>`addStyleTag`（与 steps 语义无关）<br>`childFrames`（与 steps 语义无关）<br>`content`（与 steps 语义无关）<br>`evaluate`（任意 JS 执行）<br>`evaluateHandle`（任意 JS 执行）<br>`frameElement`（与 steps 语义无关）<br>`innerHTML`（与 steps 语义无关）<br>`name`（与 steps 语义无关）<br>`parentFrame`（与 steps 语义无关）<br>`setContent`（与 steps 语义无关）<br>`waitForFunction`（任意 JS 执行）<br>`waitForNavigation`（与 steps 语义无关）<br>`webmcp`（与 steps 语义无关） |
| FrameLocator | 13 | 0 | 12 | 1 | 0 | —（族内无 step，不要求理由） |
| Keyboard | 5 | 4 | 0 | 1 | 0 | `insertText`（与 steps 语义无关） |
| Locator | 72 | 34 | 18 | 19 | 1 | `all`（与 steps 语义无关）<br>`allInnerTexts`（与 steps 语义无关）<br>`allTextContents`（与 steps 语义无关）<br>`ariaSnapshotJSON`（与 steps 语义无关）<br>`boundingBox`（与 steps 语义无关）<br>`describe`（与 steps 语义无关）<br>`description`（与 steps 语义无关）<br>`elementHandle`（与 steps 语义无关）<br>`elementHandles`（与 steps 语义无关）<br>`evaluate`（任意 JS 执行）<br>`evaluateAll`（任意 JS 执行）<br>`evaluateHandle`（任意 JS 执行）<br>`hideHighlight`（与 steps 语义无关）<br>`highlight`（cli）<br>`innerHTML`（与 steps 语义无关）<br>`normalize`（与 steps 语义无关）<br>`selectText`（与 steps 语义无关）<br>`toString`（与 steps 语义无关）<br>`type`（与 steps 语义无关）<br>`waitForFunction`（任意 JS 执行） |
| LocatorAssertions | 28 | 19 | 0 | 9 | 0 | `toBeEmpty`（与 steps 语义无关）<br>`toContainClass`（与 steps 语义无关）<br>`toHaveAccessibleDescription`（与 steps 语义无关）<br>`toHaveAccessibleErrorMessage`（与 steps 语义无关）<br>`toHaveAccessibleName`（与 steps 语义无关）<br>`toHaveId`（与 steps 语义无关）<br>`toHaveJSProperty`（任意 JS 执行）<br>`toHaveRole`（与 steps 语义无关）<br>`toHaveValues`（与 steps 语义无关） |
| Mouse | 6 | 6 | 0 | 0 | 0 | 无 |
| Page | 119 | 48 | 16 | 50 | 4 | `$$eval`（任意 JS 执行）<br>`$eval`（任意 JS 执行）<br>`[Symbol.asyncDispose]`（与 steps 语义无关）<br>`addInitScript`（任意 JS 执行）<br>`addListener`（与 steps 语义无关）<br>`addLocatorHandler`（任意 JS 执行）<br>`addScriptTag`（任意 JS 执行）<br>`addStyleTag`（与 steps 语义无关）<br>`ariaSnapshotJSON`（与 steps 语义无关）<br>`bringToFront`（与 steps 语义无关）<br>`cancelPickLocator`（cli）<br>`clearConsoleMessages`（与 steps 语义无关）<br>`clearPageErrors`（与 steps 语义无关）<br>`consoleMessages`（mcp）<br>`content`（与 steps 语义无关）<br>`context`（与 steps 语义无关）<br>`coverage`（任意 JS 执行）<br>`evaluate`（任意 JS 执行）<br>`evaluateHandle`（任意 JS 执行）<br>`exposeBinding`（自定义 fixture / 依赖注入）<br>`exposeFunction`（自定义 fixture / 依赖注入）<br>`frame`（与 steps 语义无关）<br>`frames`（与 steps 语义无关）<br>`getByRef`（与 steps 语义无关）<br>`hideHighlight`（与 steps 语义无关）<br>`innerHTML`（与 steps 语义无关）<br>`isClosed`（与 steps 语义无关）<br>`keyboard`（与 steps 语义无关）<br>`localStorage`（与 steps 语义无关）<br>`mainFrame`（与 steps 语义无关）<br>`mouse`（与 steps 语义无关）<br>`off`（与 steps 语义无关）<br>`on`（与 steps 语义无关）<br>`once`（与 steps 语义无关）<br>`opener`（与 steps 语义无关）<br>`pageErrors`（与 steps 语义无关）<br>`pickLocator`（cli）<br>`prependListener`（与 steps 语义无关）<br>`removeAllListeners`（与 steps 语义无关）<br>`removeListener`（与 steps 语义无关）<br>`removeLocatorHandler`（任意 JS 执行）<br>`request`（与 steps 语义无关）<br>`requestGC`（与 steps 语义无关）<br>`requests`（mcp）<br>`routeFromHAR`（HAR 精细编辑）<br>`routeWebSocket`（与 steps 语义无关）<br>`screencast`（与 steps 语义无关）<br>`sessionStorage`（与 steps 语义无关）<br>`setContent`（与 steps 语义无关）<br>`waitForEvent`（与 steps 语义无关）<br>`waitForFunction`（任意 JS 执行）<br>`waitForNavigation`（与 steps 语义无关）<br>`webmcp`（与 steps 语义无关）<br>`workers`（与 steps 语义无关） |
| PageAssertions | 5 | 4 | 0 | 1 | 0 | `not`（与 steps 语义无关） |
| TestArgs | 4 | 0 | 0 | 4 | 0 | —（族内无 step，不要求理由） |
| TestType | 17 | 2 | 7 | 7 | 0 | `abort`（运行期动态控制流）<br>`afterAll`（服务编排 / 全局钩子（webServer、globalSetup））<br>`afterEach`（服务编排 / 全局钩子（webServer、globalSetup））<br>`beforeAll`（服务编排 / 全局钩子（webServer、globalSetup））<br>`beforeEach`（服务编排 / 全局钩子（webServer、globalSetup））<br>`expect`（与 steps 语义无关）<br>`extend`（自定义 fixture / 依赖注入） |
| PlaywrightTestConfig | 39 | 0 | 35 | 0 | 0 | —（族内无 step，不要求理由） |

## 4. 动作 → 官方承载（85）

| 动作 | 分组 | 官方 API | 承载的官方成员 |
|---|---|---|---|
| `goto` | 导航 | `page.goto(url, options?)` | `Frame.goto`<br>`Page.goto` |
| `click` | 交互 | `locator.click(options?)` | `Frame.click`<br>`Locator.click`<br>`Page.click` |
| `dblclick` | 交互 | `locator.dblclick(options?)` | `Frame.dblclick`<br>`Locator.dblclick`<br>`Page.dblclick` |
| `fill` | 交互 | `locator.fill(value, options?)` | `Frame.fill`<br>`Locator.fill`<br>`Page.fill` |
| `press` | 交互 | `locator.press(key) / page.keyboard.press(key)` | `Frame.press`<br>`Keyboard.press`<br>`Locator.press`<br>`Page.press` |
| `select` | 交互 | `locator.selectOption(values)` | `Frame.selectOption`<br>`Locator.selectOption`<br>`Page.selectOption` |
| `check` | 交互 | `locator.check(options?)` | `Frame.check`<br>`Frame.setChecked`<br>`Locator.check`<br>`Locator.setChecked`<br>`Page.check`<br>`Page.setChecked` |
| `uncheck` | 交互 | `locator.uncheck(options?)` | `Frame.uncheck`<br>`Locator.uncheck`<br>`Page.uncheck` |
| `hover` | 交互 | `locator.hover(options?)` | `Frame.hover`<br>`Locator.hover`<br>`Page.hover` |
| `waitFor` | 等待 | `locator.waitFor(options?) / page.waitForSelector(selector)` | `Frame.waitForSelector`<br>`Locator.waitFor`<br>`Page.waitForSelector` |
| `expectVisible` | 断言 | `expect(locator).toBeVisible()` | `Frame.isVisible`<br>`Locator.isVisible`<br>`Locator.visible`<br>`LocatorAssertions.toBeVisible`<br>`Page.isVisible` |
| `expectText` | 断言 | `expect(locator).toHaveText(text)` | `Frame.innerText`<br>`Frame.textContent`<br>`Locator.innerText`<br>`Locator.textContent`<br>`LocatorAssertions.toContainText`<br>`LocatorAssertions.toHaveText`<br>`Page.innerText`<br>`Page.textContent` |
| `expectValue` | 断言 | `expect(locator).toHaveValue(value)` | `Frame.inputValue`<br>`Locator.inputValue`<br>`LocatorAssertions.toHaveValue`<br>`Page.inputValue` |
| `expectURL` | 断言 | `expect(page).toHaveURL(url)` | `Frame.url`<br>`Page.url`<br>`PageAssertions.toHaveURL` |
| `expectTitle` | 断言 | `expect(page).toHaveTitle(title)` | `Frame.title`<br>`Page.title`<br>`PageAssertions.toHaveTitle` |
| `screenshot` | 取证 | `page.screenshot(options?)` | `Page.screenshot` |
| `setViewport` | 视口 | `page.setViewportSize({ width, height })` | `Page.setViewportSize` |
| `semantic` | 复用 | `test.step(title, body)（业务语义内联为嵌套步骤，不新增官方 API）` | `TestType.step` |
| `goBack` | 导航 | `page.goBack(options?)` | `Page.goBack` |
| `goForward` | 导航 | `page.goForward(options?)` | `Page.goForward` |
| `reload` | 导航 | `page.reload(options?)` | `Page.reload` |
| `rightclick` | 交互 | `locator.click({ button: 'right' })` | `Locator.click`（动作族共享） |
| `type` | 交互 | `locator.pressSequentially(text)` | `Frame.type`<br>`Keyboard.type`<br>`Locator.pressSequentially`<br>`Page.type` |
| `clear` | 交互 | `locator.clear()` | `Locator.clear` |
| `focus` | 交互 | `locator.focus()` | `Frame.focus`<br>`Locator.focus`<br>`Page.focus` |
| `blur` | 交互 | `locator.blur()` | `Locator.blur` |
| `dragTo` | 交互 | `locator.dragTo(target, options?)` | `Frame.dragAndDrop`<br>`Locator.dragTo`<br>`Locator.drop`<br>`Page.dragAndDrop` |
| `setInputFiles` | 交互 | `locator.setInputFiles(files)` | `Frame.setInputFiles`<br>`Locator.setInputFiles`<br>`Page.setInputFiles` |
| `dispatchEvent` | 交互 | `locator.dispatchEvent(type, eventInit?)` | `Frame.dispatchEvent`<br>`Locator.dispatchEvent`<br>`Page.dispatchEvent` |
| `scrollIntoViewIfNeeded` | 交互 | `locator.scrollIntoViewIfNeeded(options?)` | `Locator.scrollIntoViewIfNeeded` |
| `keyboardDown` | 键盘鼠标 | `page.keyboard.down(key)` | `Keyboard.down` |
| `keyboardUp` | 键盘鼠标 | `page.keyboard.up(key)` | `Keyboard.up` |
| `mouseMove` | 键盘鼠标 | `page.mouse.move(x, y, options?)` | `Mouse.move` |
| `mouseWheel` | 键盘鼠标 | `page.mouse.wheel(deltaX, deltaY)` | `Mouse.wheel` |
| `expectHidden` | 断言 | `expect(locator).toBeHidden()` | `Frame.isHidden`<br>`Locator.isHidden`<br>`LocatorAssertions.toBeHidden`<br>`Page.isHidden` |
| `expectAttached` | 断言 | `expect(locator).toBeAttached()` | `LocatorAssertions.toBeAttached` |
| `expectDetached` | 断言 | `expect(locator).toBeDetached()` | `Frame.isDetached` |
| `expectEnabled` | 断言 | `expect(locator).toBeEnabled()` | `Frame.isEnabled`<br>`Locator.isEnabled`<br>`LocatorAssertions.toBeEnabled`<br>`Page.isEnabled` |
| `expectDisabled` | 断言 | `expect(locator).toBeDisabled()` | `Frame.isDisabled`<br>`Locator.isDisabled`<br>`LocatorAssertions.toBeDisabled`<br>`Page.isDisabled` |
| `expectEditable` | 断言 | `expect(locator).toBeEditable()` | `Frame.isEditable`<br>`Locator.isEditable`<br>`LocatorAssertions.toBeEditable`<br>`Page.isEditable` |
| `expectFocused` | 断言 | `expect(locator).toBeFocused()` | `LocatorAssertions.toBeFocused` |
| `expectInViewport` | 断言 | `expect(locator).toBeInViewport()` | `LocatorAssertions.toBeInViewport` |
| `expectChecked` | 断言 | `expect(locator).toBeChecked()` | `Frame.isChecked`<br>`Locator.isChecked`<br>`LocatorAssertions.toBeChecked`<br>`Page.isChecked` |
| `expectUnchecked` | 断言 | `expect(locator).not.toBeChecked()` | `LocatorAssertions.not` |
| `expectCount` | 断言 | `expect(locator).toHaveCount(count)` | `Locator.count`<br>`LocatorAssertions.toHaveCount` |
| `expectAttribute` | 断言 | `expect(locator).toHaveAttribute(name, value)` | `Frame.getAttribute`<br>`Locator.getAttribute`<br>`LocatorAssertions.toHaveAttribute`<br>`Page.getAttribute` |
| `expectCSS` | 断言 | `expect(locator).toHaveCSS(name, value)` | `LocatorAssertions.toHaveCSS` |
| `expectClass` | 断言 | `expect(locator).toHaveClass(value)` | `LocatorAssertions.toHaveClass` |
| `expectScreenshot` | 断言 | `expect(locator).toHaveScreenshot()` | `LocatorAssertions.toHaveScreenshot`<br>`PageAssertions.toHaveScreenshot` |
| `expectAriaSnapshot` | 断言 | `expect(locator).toMatchAriaSnapshot(yaml)` | `LocatorAssertions.toMatchAriaSnapshot`<br>`PageAssertions.toMatchAriaSnapshot` |
| `expectResponse` | 断言 | `expect(response).toBeOK() / toHaveStatus(code)` | `APIResponse.ok`<br>`APIResponse.status` |
| `waitForLoadState` | 等待 | `page.waitForLoadState('load' \| 'domcontentloaded' \| 'networkidle')` | `Frame.waitForLoadState`<br>`Page.waitForLoadState` |
| `waitForURL` | 等待 | `page.waitForURL(url, options?)` | `Frame.waitForURL`<br>`Page.waitForURL` |
| `waitForRequest` | 等待 | `page.waitForRequest(urlOrPredicate)` | `Page.waitForRequest` |
| `waitForResponse` | 等待 | `page.waitForResponse(urlOrPredicate)` | `Page.waitForResponse` |
| `waitForDownload` | 等待 | `page.waitForEvent('download') + download.saveAs(path)` | `Download.saveAs`<br>`Download.suggestedFilename` |
| `waitForTimeout` | 等待 | `page.waitForTimeout(ms)` | `Frame.waitForTimeout`<br>`Page.waitForTimeout` |
| `route` | 网络 | `page.route(url, handler)` | `BrowserContext.route`<br>`Page.route` |
| `unroute` | 网络 | `page.unroute(url?)` | `BrowserContext.unroute`<br>`BrowserContext.unrouteAll`<br>`Page.unroute`<br>`Page.unrouteAll` |
| `dialogHandle` | 对话框 | `page.once('dialog', dialog => dialog.accept()/dismiss())` | `Dialog.accept`<br>`Dialog.dismiss` |
| `newPage` | 页面 | `context.newPage()` | `BrowserContext.newPage` |
| `switchPage` | 页面 | `context.pages()[index]` | `BrowserContext.pages` |
| `closePage` | 页面 | `page.close()` | `Page.close` |
| `storageSave` | 存储 | `context.storageState({ path })` | `BrowserContext.storageState` |
| `storageLoad` | 存储 | `browser.newContext({ storageState: path })` | `BrowserContext.addCookies`<br>`BrowserContext.setStorageState` |
| `cookiesClear` | 存储 | `context.clearCookies()` | `BrowserContext.clearCookies` |
| `emulateMedia` | 仿真 | `page.emulateMedia({ media, colorScheme, reducedMotion, forcedColors })` | `Page.emulateMedia` |
| `setOffline` | 仿真 | `context.setOffline(offline)` | `BrowserContext.setOffline` |
| `attach` | 取证 | `testInfo.attach(name, { body \| path, contentType })` | `TestType.info` |
| `ariaSnapshot` | 取证 | `locator.ariaSnapshot() / page.ariaSnapshot()` | `Locator.ariaSnapshot`<br>`Page.ariaSnapshot` |
| `pdf` | 取证 | `page.pdf(options?)` | `Page.pdf` |
| `apiRequest` | API | `request.fetch(url, { method, headers, data })` | `APIRequestContext.delete`<br>`APIRequestContext.fetch`<br>`APIRequestContext.get`<br>`APIRequestContext.head`<br>`APIRequestContext.patch`<br>`APIRequestContext.post`<br>`APIRequestContext.put` |
| `elementScreenshot` | 取证 | `locator.screenshot(options?)` | `Locator.screenshot` |
| `clockInstall` | 仿真 | `page.clock.install({ time }) / page.clock.setFixedTime(time)` | `BrowserContext.clock`<br>`Page.clock` |
| `clockFastForward` | 仿真 | `page.clock.fastForward(ms)` | `Page.clock`（动作族共享） |
| `clockRunFor` | 仿真 | `page.clock.runFor(ms)` | `Page.clock`（动作族共享） |
| `clockPauseAt` | 仿真 | `page.clock.pauseAt(time)` | `Page.clock`（动作族共享） |
| `clockResume` | 仿真 | `page.clock.resume()` | `Page.clock`（动作族共享） |
| `mouseClick` | 键盘鼠标 | `page.mouse.click(x, y, options?)` | `Mouse.click`<br>`Mouse.dblclick` |
| `mouseDown` | 键盘鼠标 | `page.mouse.down(options?)` | `Mouse.down` |
| `mouseUp` | 键盘鼠标 | `page.mouse.up(options?)` | `Mouse.up` |
| `tap` | 键盘鼠标 | `page.touchscreen.tap(x, y)` | `Page.touchscreen` |
| `locatorTap` | 交互 | `locator.tap(options?)` | `Frame.tap`<br>`Locator.tap`<br>`Page.tap` |
| `expectNetworkSideEffect` | 副作用 | `page.waitForRequest(urlOrPredicate, options?)` | `Page.waitForRequest`（动作族共享） |
| `expectDomMutation` | 副作用 | `expect.poll(async () => locator.ariaSnapshot(), { timeout })` | `Locator.ariaSnapshot`（动作族共享） |

动作族共享（一条官方成员承载多个动作，官方清单里没有对应的独立类）：`Page.clock` → `clockInstall`、`clockFastForward`、`clockRunFor`、`clockPauseAt`、`clockResume`；`Locator.click` → `click`、`rightclick`；`Page.waitForRequest` → `waitForRequest`、`expectNetworkSideEffect`；`Locator.ariaSnapshot` → `ariaSnapshot`、`expectDomMutation`。

## 5. 定位器族与管道算子（20）

| 值 | 类别 | 承载的官方成员 |
|---|---|---|
| `role` | 定位族 | `Frame.getByRole`<br>`FrameLocator.getByRole`<br>`Locator.getByRole`<br>`Page.getByRole` |
| `testId` | 定位族 | `Frame.getByTestId`<br>`FrameLocator.getByTestId`<br>`Locator.getByTestId`<br>`Page.getByTestId` |
| `label` | 定位族 | `Frame.getByLabel`<br>`FrameLocator.getByLabel`<br>`Locator.getByLabel`<br>`Page.getByLabel` |
| `placeholder` | 定位族 | `Frame.getByPlaceholder`<br>`FrameLocator.getByPlaceholder`<br>`Locator.getByPlaceholder`<br>`Page.getByPlaceholder` |
| `text` | 定位族 | `Frame.getByText`<br>`FrameLocator.getByText`<br>`Locator.getByText`<br>`Page.getByText` |
| `alt` | 定位族 | `Frame.getByAltText`<br>`FrameLocator.getByAltText`<br>`Locator.getByAltText`<br>`Page.getByAltText` |
| `title` | 定位族 | `Frame.getByTitle`<br>`FrameLocator.getByTitle`<br>`Locator.getByTitle`<br>`Page.getByTitle` |
| `css` | 定位族 | `Frame.$`<br>`Frame.$$`<br>`Page.$`<br>`Page.$$`<br>`Page.locator` |
| `xpath` | 定位族 | `Frame.locator` |
| `page` | 定位族 | `Frame.page`<br>`Locator.page` |
| `frame` | 定位族 | `Frame.frameLocator`<br>`FrameLocator.frameLocator`<br>`Locator.contentFrame`<br>`Locator.frameLocator`<br>`Page.frameLocator` |
| `pipeline` | 管道（root + ops） | `Locator.within` |
| `nth` | 管道算子 | `FrameLocator.nth`<br>`Locator.nth` |
| `first` | 管道算子 | `FrameLocator.first`<br>`Locator.first` |
| `last` | 管道算子 | `FrameLocator.last`<br>`Locator.last` |
| `filter` | 管道算子 | `Locator.filter` |
| `and` | 管道算子 | `Locator.and` |
| `or` | 管道算子 | `Locator.or` |
| `child` | 管道算子 | `FrameLocator.locator`<br>`Locator.locator` |
| `frame` | 管道算子 | `Frame.frameLocator`<br>`FrameLocator.frameLocator`<br>`Locator.contentFrame`<br>`Locator.frameLocator`<br>`Page.frameLocator` |

管道上限：算子 ≤ 8，嵌套 ≤ 4；role 状态位：checked / disabled / expanded / includeHidden / pressed / selected。

## 6. 官方成员明细

### APIRequestContext（14）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | `none` | — | 与 steps 语义无关：符号方法（await using 语法糖），没有声明式等价入口 |
| `addCookies` | method | `code-only` | `none` | — | 与 steps 语义无关：cookie 注入由登录态/context 面承载（storageLoad），request 面不重复开 |
| `clearCookies` | method | `code-only` | `none` | — | 与 steps 语义无关：cookie 清理有 cookiesClear（context 面），request 面不重复开 |
| `cookies` | method | `code-only` | `none` | — | 与 steps 语义无关：cookie 读取只经官方 MCP browser_storage_state，不进编译产物 |
| `delete` | method | `step` | `exact` | `apiRequest` |  |
| `dispose` | method | `code-only` | `none` | — | 与 steps 语义无关：request 上下文由框架生命周期管理，用例不需要手动释放 |
| `fetch` | method | `step` | `exact` | `apiRequest` |  |
| `get` | method | `step` | `exact` | `apiRequest` |  |
| `head` | method | `step` | `exact` | `apiRequest` |  |
| `patch` | method | `step` | `exact` | `apiRequest` |  |
| `post` | method | `step` | `exact` | `apiRequest` |  |
| `put` | method | `step` | `exact` | `apiRequest` |  |
| `storageState` | method | `code-only` | `none` | — | 与 steps 语义无关：存储态读写有 storageSave/storageLoad（context 面），request 面不重复开 |
| `tracing` | property | `code-only` | `none` | — | 与 steps 语义无关：请求级 trace 由运行选项 use.trace 统一承载，不单独声明 |

### APIResponse（14）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | `none` | — | 与 steps 语义无关：符号方法（await using 语法糖），没有声明式等价入口 |
| `body` | method | `code-only` | `none` | — | 与 steps 语义无关：响应体读取属代码面：steps 的 expectResponse 只断言状态码 |
| `dispose` | method | `code-only` | `none` | — | 与 steps 语义无关：响应对象由框架持有，用例不需要手动释放 |
| `headers` | method | `code-only` | `none` | — | 与 steps 语义无关：响应头读取属代码面：steps 不断言任意响应头 |
| `headersArray` | method | `code-only` | `none` | — | 与 steps 语义无关：同 headers：响应头数组（含重复头）只在 code 模式可见 |
| `json` | method | `code-only` | `none` | — | 与 steps 语义无关：JSON 响应体解析属代码面：steps 不做响应体断言（避免自造断言 DSL） |
| `ok` | method | `step` | `exact` | `expectResponse` |  |
| `securityDetails` | method | `code-only` | `none` | — | 与 steps 语义无关：TLS 细节（证书/协议）属诊断信息，用例不用它做断言 |
| `serverAddr` | method | `code-only` | `none` | — | 与 steps 语义无关：服务端地址属诊断信息，用例不用它做断言 |
| `status` | method | `step` | `exact` | `expectResponse` |  |
| `statusText` | method | `code-only` | `none` | — | 与 steps 语义无关：状态文案是派生信息：断言用 expectedStatus（数字）表达 |
| `text` | method | `code-only` | `none` | — | 与 steps 语义无关：文本响应体读取属代码面：steps 不断言响应正文 |
| `timing` | method | `code-only` | `none` | — | 与 steps 语义无关：请求耗时属诊断信息，用例不用它做断言 |
| `url` | method | `code-only` | `none` | — | 与 steps 语义无关：实际请求 URL 属诊断信息；URL 断言用 expectURL 针对页面 |

### Browser（20）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | `none` | — | 与 steps 语义无关：符号方法（await using 语法糖），没有声明式等价入口 |
| `addListener` | method | `code-only` | `none` | — | 与 steps 语义无关：事件订阅要收回调，steps 不收函数（任何回调都只在 code 模式） |
| `bind` | method | `code-only` | `none` | — | 与 steps 语义无关：绑定是调试期手动操作（配合 Playwright 工具），自动化链路不用 |
| `browserType` | method | `code-only` | `none` | — | 与 steps 语义无关：浏览器类型由运行选项 use.browserName 决定，不需要用例读取 |
| `close` | method | `mcp` | `tool-only` | `browser_close` | 浏览器进程由框架托管，只能经官方 MCP 的 browser_close 关闭（不进编译产物） |
| `contexts` | method | `code-only` | `none` | — | 与 steps 语义无关：上下文列表属运行期对象面：框架只管自己创建的单个上下文 |
| `isConnected` | method | `code-only` | `none` | — | 与 steps 语义无关：连接状态属诊断信息，用例不用它做断言 |
| `newBrowserCDPSession` | method | `code-only` | `none` | — | 任意 JS 执行：CDP 会话等于执行任意脚本/协议调用，属官方安全边界外 |
| `newContext` | method | `code-only` | `none` | — | 与 steps 语义无关：上下文由框架按运行选项创建，用例不手工新建 |
| `newPage` | method | `code-only` | `none` | — | 与 steps 语义无关：新建页面有页面级动作 newPage（context.newPage），不在 browser 面上重复开 |
| `off` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调与订阅句柄 |
| `on` | method | `code-only` | `none` | — | 与 steps 语义无关：事件监听属代码面，steps 不暴露回调 |
| `once` | method | `code-only` | `none` | — | 与 steps 语义无关：一次性事件监听同 on：steps 不暴露回调 |
| `prependListener` | method | `code-only` | `none` | — | 与 steps 语义无关：监听器顺序控制属 Node EventEmitter 细节，与自动化语义无关 |
| `removeAllListeners` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `removeListener` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `startTracing` | method | `code-only` | `none` | — | 任意 JS 执行：trace 采集由运行选项 use.trace 统一开关，手工 tracing 属调试代码面 |
| `stopTracing` | method | `code-only` | `none` | — | 任意 JS 执行：trace 采集由运行选项 use.trace 统一开关，手工 tracing 属调试代码面 |
| `unbind` | method | `code-only` | `none` | — | 与 steps 语义无关：解绑是调试期手动操作，自动化链路不用 |
| `version` | method | `code-only` | `none` | — | 与 steps 语义无关：浏览器版本由启动期版本探测记录进运行报告，用例不读取 |

### BrowserContext（43）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | `none` | — | 与 steps 语义无关：符号方法（await using 语法糖），没有声明式等价入口 |
| `addCookies` | method | `step` | `exact` | `storageLoad` |  |
| `addInitScript` | method | `code-only` | `none` | — | 任意 JS 执行：注入任意 JS（页面启动前执行），属官方安全边界：steps 永不暴露 JS |
| `addListener` | method | `code-only` | `none` | — | 与 steps 语义无关：事件订阅要收回调，steps 不收函数 |
| `backgroundPages` | method | `code-only` | `none` | — | 与 steps 语义无关：后台页列表属运行期对象面，steps 不枚举页面对象 |
| `browser` | method | `code-only` | `none` | — | 与 steps 语义无关：Browser 句柄读取属运行期对象面，用例不需要拿句柄 |
| `clearCookies` | method | `step` | `exact` | `cookiesClear` |  |
| `clearPermissions` | method | `runOption` | `exact` | `use` |  |
| `clock` | property | `step` | `exact` | `clockInstall` |  |
| `close` | method | `mcp` | `tool-only` | `browser_close` | 上下文/浏览器关闭由框架生命周期管理，只经官方 MCP browser_close |
| `cookies` | method | `mcp` | `tool-only` | `browser_storage_state` | cookie 存储只经官方 MCP browser_storage_state 读写（不进编译产物） |
| `credentials` | property | `code-only` | `none` | — | 与 steps 语义无关：HTTP 凭据属运行选项 use.httpCredentials 的装配期配置，不在步骤里改 |
| `debugger` | property | `code-only` | `none` | — | 与 steps 语义无关：调试器句柄属调试期对象面，自动化链路不用 |
| `exposeBinding` | method | `code-only` | `none` | — | 自定义 fixture / 依赖注入：把函数暴露进页面属自定义桥接，需要代码注册回调 |
| `exposeFunction` | method | `code-only` | `none` | — | 自定义 fixture / 依赖注入：同 exposeBinding：页面回调函数只能在代码里注册 |
| `grantPermissions` | method | `runOption` | `exact` | `use` |  |
| `isClosed` | method | `code-only` | `none` | — | 与 steps 语义无关：关闭状态属诊断信息，用例不读取 |
| `newCDPSession` | method | `code-only` | `none` | — | 任意 JS 执行：CDP 会话等于执行任意协议脚本，属官方安全边界外 |
| `newPage` | method | `step` | `exact` | `newPage` |  |
| `off` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `on` | method | `code-only` | `none` | — | 与 steps 语义无关：事件监听属代码面，steps 不暴露回调 |
| `once` | method | `code-only` | `none` | — | 与 steps 语义无关：一次性监听同 on：steps 不暴露回调 |
| `pages` | method | `step` | `exact` | `switchPage` |  |
| `prependListener` | method | `code-only` | `none` | — | 与 steps 语义无关：监听器顺序控制属 Node EventEmitter 细节 |
| `removeAllListeners` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `removeListener` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `request` | property | `code-only` | `none` | — | 与 steps 语义无关：独立 request 上下文由契约的 apiRequest 动作（request fixture）承载 |
| `route` | method | `step` | `exact` | `route` |  |
| `routeFromHAR` | method | `code-only` | `none` | — | HAR 精细编辑：HAR 按请求改写 body/header 属精细编辑，声明式 route 只覆盖四态拦截 |
| `routeWebSocket` | method | `code-only` | `none` | — | 与 steps 语义无关：WebSocket 路由没有对应声明式动作（route 只覆盖 HTTP），属能力缺口 |
| `serviceWorkers` | method | `code-only` | `none` | — | 与 steps 语义无关：Service Worker 对象属运行期对象面，steps 不枚举 |
| `setDefaultNavigationTimeout` | method | `runOption` | `exact` | `timeoutMs` |  |
| `setDefaultTimeout` | method | `runOption` | `exact` | `timeoutMs` |  |
| `setExtraHTTPHeaders` | method | `runOption` | `exact` | `use` |  |
| `setGeolocation` | method | `code-only` | `none` | — | 与 steps 语义无关：地理定位属装配期配置（use.geolocation），不在步骤里改 |
| `setHTTPCredentials` | method | `code-only` | `none` | — | 与 steps 语义无关：HTTP 凭据属装配期配置（use.httpCredentials），不在步骤里改 |
| `setOffline` | method | `step` | `exact` | `setOffline` |  |
| `setStorageState` | method | `step` | `exact` | `storageLoad` |  |
| `storageState` | method | `step` | `exact` | `storageSave` |  |
| `tracing` | property | `runOption` | `exact` | `trace` |  |
| `unroute` | method | `step` | `exact` | `unroute` |  |
| `unrouteAll` | method | `step` | `exact` | `unroute` |  |
| `waitForEvent` | method | `code-only` | `none` | — | 与 steps 语义无关：等等待事件要收 Promise/回调，声明式等待用 waitForRequest/waitForResponse |

### Dialog（6）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `accept` | method | `step` | `exact` | `dialogHandle` |  |
| `defaultValue` | method | `code-only` | `none` | — | 与 steps 语义无关：prompt 默认值属诊断信息，用例只需给 accept 文本 |
| `dismiss` | method | `step` | `exact` | `dialogHandle` |  |
| `message` | method | `code-only` | `none` | — | 与 steps 语义无关：对话框文案属信息读取，打断言面会诱导做文案耦合 |
| `page` | method | `code-only` | `none` | — | 与 steps 语义无关：对话框所属页面句柄属运行期对象面 |
| `type` | method | `code-only` | `none` | — | 与 steps 语义无关：对话框类型（alert/confirm/prompt）由 dialogHandle 的行为隐式覆盖 |

### Download（9）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `cancel` | method | `code-only` | `none` | — | 与 steps 语义无关：下载取消属代码面：waitForDownload 只负责等待并落盘 |
| `createReadStream` | method | `code-only` | `none` | — | 任意 JS 执行：读取下载流要写 Node 文件流代码，属任意 JS 面 |
| `delete` | method | `code-only` | `none` | — | 与 steps 语义无关：删除下载文件属代码面：产物清理由框架 outputDir 负责 |
| `failure` | method | `code-only` | `none` | — | 与 steps 语义无关：下载失败原因属诊断信息，由运行报告承载 |
| `page` | method | `code-only` | `none` | — | 与 steps 语义无关：下载所属页面句柄属运行期对象面 |
| `path` | method | `code-only` | `none` | — | 与 steps 语义无关：落盘路径由 waitForDownload 的 savePath 决定，不需读取句柄 |
| `saveAs` | method | `step` | `exact` | `waitForDownload` |  |
| `suggestedFilename` | method | `step` | `exact` | `waitForDownload` |  |
| `url` | method | `code-only` | `none` | — | 与 steps 语义无关：下载 URL 属诊断信息，用例不用它做断言 |

### Frame（61）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `$` | method | `target` | `exact` | `css` |  |
| `$$` | method | `target` | `exact` | `css` |  |
| `$$eval` | method | `code-only` | `none` | — | 任意 JS 执行：在页面里跑任意 JS 并回收结果，属官方安全边界：steps 永不暴露 JS |
| `$eval` | method | `code-only` | `none` | — | 任意 JS 执行：同上：$eval 是选择器 + 任意 JS 的合体，steps 不表达 |
| `addScriptTag` | method | `code-only` | `none` | — | 任意 JS 执行：向页面注入脚本标签（执行任意 JS），steps 不表达 |
| `addStyleTag` | method | `code-only` | `none` | — | 与 steps 语义无关：注入样式属页面改造手段，用例不该靠改样式推进流程 |
| `check` | method | `step` | `exact` | `check` |  |
| `childFrames` | method | `code-only` | `none` | — | 与 steps 语义无关：子 frame 列表属运行期对象面：跨 frame 用 target.by=frame 表达 |
| `click` | method | `step` | `exact` | `click` |  |
| `content` | method | `code-only` | `none` | — | 与 steps 语义无关：整页 HTML 快照属诊断信息：结构断言用 expectAriaSnapshot |
| `dblclick` | method | `step` | `exact` | `dblclick` |  |
| `dispatchEvent` | method | `step` | `exact` | `dispatchEvent` |  |
| `dragAndDrop` | method | `step` | `exact` | `dragTo` |  |
| `evaluate` | method | `code-only` | `none` | — | 任意 JS 执行：页面内跑 JS 属官方安全边界，steps 永不暴露 |
| `evaluateHandle` | method | `code-only` | `none` | — | 任意 JS 执行：返回 JS 句柄继续操作，本质仍是任意 JS |
| `fill` | method | `step` | `exact` | `fill` |  |
| `focus` | method | `step` | `exact` | `focus` |  |
| `frameElement` | method | `code-only` | `none` | — | 与 steps 语义无关：frame 的 elementHandle 属运行期对象面：跨 frame 用 target.by=frame |
| `frameLocator` | method | `target` | `exact` | `frame` |  |
| `getAttribute` | method | `step` | `exact` | `expectAttribute` |  |
| `getByAltText` | method | `target` | `exact` | `alt` |  |
| `getByLabel` | method | `target` | `exact` | `label` |  |
| `getByPlaceholder` | method | `target` | `exact` | `placeholder` |  |
| `getByRole` | method | `target` | `exact` | `role` |  |
| `getByTestId` | method | `target` | `exact` | `testId` |  |
| `getByText` | method | `target` | `exact` | `text` |  |
| `getByTitle` | method | `target` | `exact` | `title` |  |
| `goto` | method | `step` | `exact` | `goto` |  |
| `hover` | method | `step` | `exact` | `hover` |  |
| `innerHTML` | method | `code-only` | `none` | — | 与 steps 语义无关：innerHTML 读取属代码面：属性断言用 expectAttribute/expectCSS |
| `innerText` | method | `step` | `exact` | `expectText` |  |
| `inputValue` | method | `step` | `exact` | `expectValue` |  |
| `isChecked` | method | `step` | `exact` | `expectChecked` |  |
| `isDetached` | method | `step` | `exact` | `expectDetached` |  |
| `isDisabled` | method | `step` | `exact` | `expectDisabled` |  |
| `isEditable` | method | `step` | `exact` | `expectEditable` |  |
| `isEnabled` | method | `step` | `exact` | `expectEnabled` |  |
| `isHidden` | method | `step` | `exact` | `expectHidden` |  |
| `isVisible` | method | `step` | `exact` | `expectVisible` |  |
| `locator` | method | `target` | `exact` | `xpath` |  |
| `name` | method | `code-only` | `none` | — | 与 steps 语义无关：frame 名称是装配期信息（name 属性），steps 的 target 用 frame 族表达 |
| `page` | method | `target` | `exact` | `page` |  |
| `parentFrame` | method | `code-only` | `none` | — | 与 steps 语义无关：父 frame 句柄属运行期对象面，steps 不反向导航 |
| `press` | method | `step` | `exact` | `press` |  |
| `selectOption` | method | `step` | `exact` | `select` |  |
| `setChecked` | method | `step` | `exact` | `check` |  |
| `setContent` | method | `code-only` | `none` | — | 与 steps 语义无关：整页替换 HTML 属页面改造手段，用例不该重写页面 |
| `setInputFiles` | method | `step` | `exact` | `setInputFiles` |  |
| `tap` | method | `step` | `exact` | `locatorTap` |  |
| `textContent` | method | `step` | `exact` | `expectText` |  |
| `title` | method | `step` | `exact` | `expectTitle` |  |
| `type` | method | `step` | `exact` | `type` |  |
| `uncheck` | method | `step` | `exact` | `uncheck` |  |
| `url` | method | `step` | `exact` | `expectURL` |  |
| `waitForFunction` | method | `code-only` | `none` | — | 任意 JS 执行：等待任意 JS 条件成立，属官方安全边界：steps 用 waitFor/期望断言收敛 |
| `waitForLoadState` | method | `step` | `exact` | `waitForLoadState` |  |
| `waitForNavigation` | method | `code-only` | `none` | — | 与 steps 语义无关：导航等待已由 waitForURL/waitForLoadState 覆盖（deprecated 别名） |
| `waitForSelector` | method | `step` | `exact` | `waitFor` |  |
| `waitForTimeout` | method | `step` | `exact` | `waitForTimeout` |  |
| `waitForURL` | method | `step` | `exact` | `waitForURL` |  |
| `webmcp` | property | `code-only` | `none` | — | 与 steps 语义无关：WebMCP 工具调用是实验性页面能力，框架不聚合（MCP 面自有工具） |

### FrameLocator（13）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `first` | method | `target` | `exact` | `first` |  |
| `frameLocator` | method | `target` | `exact` | `frame` |  |
| `getByAltText` | method | `target` | `exact` | `alt` |  |
| `getByLabel` | method | `target` | `exact` | `label` |  |
| `getByPlaceholder` | method | `target` | `exact` | `placeholder` |  |
| `getByRole` | method | `target` | `exact` | `role` |  |
| `getByTestId` | method | `target` | `exact` | `testId` |  |
| `getByText` | method | `target` | `exact` | `text` |  |
| `getByTitle` | method | `target` | `exact` | `title` |  |
| `last` | method | `target` | `exact` | `last` |  |
| `locator` | method | `target` | `exact` | `child` |  |
| `nth` | method | `target` | `exact` | `nth` |  |
| `owner` | method | `code-only` | `none` | — | 与 steps 语义无关：反向查 owner 属调试导航能力，steps 只做正向定位链 |

### Keyboard（5）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `down` | method | `step` | `exact` | `keyboardDown` |  |
| `insertText` | method | `code-only` | `none` | — | 与 steps 语义无关：插入不派发按键事件的文本（输入法模拟），逐字输入有 type 动作 |
| `press` | method | `step` | `exact` | `press` |  |
| `type` | method | `step` | `exact` | `type` |  |
| `up` | method | `step` | `exact` | `keyboardUp` |  |

### Locator（72）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `all` | method | `code-only` | `none` | — | 与 steps 语义无关：枚举全部匹配元素属运行期对象面：断言数量用 expectCount |
| `allInnerTexts` | method | `code-only` | `none` | — | 与 steps 语义无关：批量文本读取属代码面：逐元素断言用 target 链 + expectText |
| `allTextContents` | method | `code-only` | `none` | — | 与 steps 语义无关：批量文本读取属代码面（textContent 变体），steps 不聚合 |
| `and` | method | `target` | `exact` | `and` |  |
| `ariaSnapshot` | method | `step` | `exact` | `ariaSnapshot` |  |
| `ariaSnapshotJSON` | method | `code-only` | `none` | — | 与 steps 语义无关：结构化 aria 快照（JSON）属数据面：步骤用 ariaSnapshot/expectAriaSnapshot |
| `blur` | method | `step` | `exact` | `blur` |  |
| `boundingBox` | method | `code-only` | `none` | — | 与 steps 语义无关：几何位置读取属代码面：可见性用 expectInViewport，坐标点击用 mouseClick |
| `check` | method | `step` | `exact` | `check` |  |
| `clear` | method | `step` | `exact` | `clear` |  |
| `click` | method | `step` | `exact` | `click` |  |
| `contentFrame` | method | `target` | `exact` | `frame` |  |
| `count` | method | `step` | `exact` | `expectCount` |  |
| `dblclick` | method | `step` | `exact` | `dblclick` |  |
| `describe` | method | `code-only` | `none` | — | 与 steps 语义无关：可访问性描述文本读取属代码面：断言用 expectAttribute/expectText |
| `description` | method | `code-only` | `none` | — | 与 steps 语义无关：同 describe：描述文本不是声明式断言目标 |
| `dispatchEvent` | method | `step` | `exact` | `dispatchEvent` |  |
| `dragTo` | method | `step` | `exact` | `dragTo` |  |
| `drop` | method | `step` | `exact` | `dragTo` |  |
| `elementHandle` | method | `code-only` | `none` | — | 与 steps 语义无关：元素句柄属运行期对象面：声明式步骤只用定位器与断言 |
| `elementHandles` | method | `code-only` | `none` | — | 与 steps 语义无关：句柄数组属运行期对象面，steps 不持有句柄 |
| `evaluate` | method | `code-only` | `none` | — | 任意 JS 执行：页面内跑 JS 属官方安全边界，steps 永不暴露 |
| `evaluateAll` | method | `code-only` | `none` | — | 任意 JS 执行：批量任意 JS 执行，同 evaluate |
| `evaluateHandle` | method | `code-only` | `none` | — | 任意 JS 执行：返回 JS 句柄继续操作，本质仍是任意 JS |
| `fill` | method | `step` | `exact` | `fill` |  |
| `filter` | method | `target` | `exact` | `filter` |  |
| `first` | method | `target` | `exact` | `first` |  |
| `focus` | method | `step` | `exact` | `focus` |  |
| `frameLocator` | method | `target` | `exact` | `frame` |  |
| `getAttribute` | method | `step` | `exact` | `expectAttribute` |  |
| `getByAltText` | method | `target` | `exact` | `alt` |  |
| `getByLabel` | method | `target` | `exact` | `label` |  |
| `getByPlaceholder` | method | `target` | `exact` | `placeholder` |  |
| `getByRole` | method | `target` | `exact` | `role` |  |
| `getByTestId` | method | `target` | `exact` | `testId` |  |
| `getByText` | method | `target` | `exact` | `text` |  |
| `getByTitle` | method | `target` | `exact` | `title` |  |
| `hideHighlight` | method | `code-only` | `none` | — | 与 steps 语义无关：高亮是调试期可视化辅助，自动化链路不依赖 |
| `highlight` | method | `cli` | `tool-only` | `highlight` | 元素高亮只经官方 CLI highlight 命令做调试，不进编译产物 |
| `hover` | method | `step` | `exact` | `hover` |  |
| `innerHTML` | method | `code-only` | `none` | — | 与 steps 语义无关：innerHTML 读取属代码面：属性/样式断言用 expectAttribute/expectCSS |
| `innerText` | method | `step` | `exact` | `expectText` |  |
| `inputValue` | method | `step` | `exact` | `expectValue` |  |
| `isChecked` | method | `step` | `exact` | `expectChecked` |  |
| `isDisabled` | method | `step` | `exact` | `expectDisabled` |  |
| `isEditable` | method | `step` | `exact` | `expectEditable` |  |
| `isEnabled` | method | `step` | `exact` | `expectEnabled` |  |
| `isHidden` | method | `step` | `exact` | `expectHidden` |  |
| `isVisible` | method | `step` | `exact` | `expectVisible` |  |
| `last` | method | `target` | `exact` | `last` |  |
| `locator` | method | `target` | `exact` | `child` |  |
| `normalize` | method | `code-only` | `none` | — | 与 steps 语义无关：空白归一化是链式选项（normalize-space），steps 用 exact 表达匹配口径 |
| `nth` | method | `target` | `exact` | `nth` |  |
| `or` | method | `target` | `exact` | `or` |  |
| `page` | method | `target` | `exact` | `page` |  |
| `press` | method | `step` | `exact` | `press` |  |
| `pressSequentially` | method | `step` | `exact` | `type` |  |
| `screenshot` | method | `step` | `exact` | `elementScreenshot` |  |
| `scrollIntoViewIfNeeded` | method | `step` | `exact` | `scrollIntoViewIfNeeded` |  |
| `selectOption` | method | `step` | `exact` | `select` |  |
| `selectText` | method | `code-only` | `none` | — | 与 steps 语义无关：文本选择属代码面：取值/输入分别有 expectValue 与 fill |
| `setChecked` | method | `step` | `exact` | `check` |  |
| `setInputFiles` | method | `step` | `exact` | `setInputFiles` |  |
| `tap` | method | `step` | `exact` | `locatorTap` |  |
| `textContent` | method | `step` | `exact` | `expectText` |  |
| `toString` | method | `code-only` | `none` | — | 与 steps 语义无关：对象字符串化是调试输出，与自动化语义无关 |
| `type` | method | `code-only` | `none` | — | 与 steps 语义无关：deprecated 别名：逐字输入走 pressSequentially（动作 type） |
| `uncheck` | method | `step` | `exact` | `uncheck` |  |
| `visible` | method | `step` | `exact` | `expectVisible` |  |
| `waitFor` | method | `step` | `exact` | `waitFor` |  |
| `waitForFunction` | method | `code-only` | `none` | — | 任意 JS 执行：等待任意 JS 条件成立，属官方安全边界：steps 用 waitFor/期望断言收敛 |
| `within` | method | `target` | `exact` | `pipeline` |  |

### LocatorAssertions（28）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `not` | property | `step` | `exact` | `expectUnchecked` |  |
| `toBeAttached` | method | `step` | `exact` | `expectAttached` |  |
| `toBeChecked` | method | `step` | `exact` | `expectChecked` |  |
| `toBeDisabled` | method | `step` | `exact` | `expectDisabled` |  |
| `toBeEditable` | method | `step` | `exact` | `expectEditable` |  |
| `toBeEmpty` | method | `code-only` | `none` | — | 与 steps 语义无关：空内容断言属断言族缺口（22 条里未含），不是不可声明化 |
| `toBeEnabled` | method | `step` | `exact` | `expectEnabled` |  |
| `toBeFocused` | method | `step` | `exact` | `expectFocused` |  |
| `toBeHidden` | method | `step` | `exact` | `expectHidden` |  |
| `toBeInViewport` | method | `step` | `exact` | `expectInViewport` |  |
| `toBeVisible` | method | `step` | `exact` | `expectVisible` |  |
| `toContainClass` | method | `code-only` | `none` | — | 与 steps 语义无关：子串 class 断言属断言族缺口（expectClass 只做整体匹配） |
| `toContainText` | method | `step` | `exact` | `expectText` |  |
| `toHaveAccessibleDescription` | method | `code-only` | `none` | — | 与 steps 语义无关：可访问性描述断言属断言族缺口，尚未结构化 |
| `toHaveAccessibleErrorMessage` | method | `code-only` | `none` | — | 与 steps 语义无关：可访问性错误文案断言属断言族缺口，尚未结构化 |
| `toHaveAccessibleName` | method | `code-only` | `none` | — | 与 steps 语义无关：可访问性名称断言属断言族缺口，尚未结构化 |
| `toHaveAttribute` | method | `step` | `exact` | `expectAttribute` |  |
| `toHaveCSS` | method | `step` | `exact` | `expectCSS` |  |
| `toHaveClass` | method | `step` | `exact` | `expectClass` |  |
| `toHaveCount` | method | `step` | `exact` | `expectCount` |  |
| `toHaveId` | method | `code-only` | `none` | — | 与 steps 语义无关：id 断言可用 expectAttribute(name=id) 表达，不单独开动作 |
| `toHaveJSProperty` | method | `code-only` | `none` | — | 任意 JS 执行：JS 属性断言要读页面对象属性，属任意 JS 面 |
| `toHaveRole` | method | `code-only` | `none` | — | 与 steps 语义无关：角色断言属断言族缺口：定位已用 role，断言尚未结构化 |
| `toHaveScreenshot` | method | `step` | `exact` | `expectScreenshot` |  |
| `toHaveText` | method | `step` | `exact` | `expectText` |  |
| `toHaveValue` | method | `step` | `exact` | `expectValue` |  |
| `toHaveValues` | method | `code-only` | `none` | — | 与 steps 语义无关：多值断言属断言族缺口：expectValue 只收单个字符串 |
| `toMatchAriaSnapshot` | method | `step` | `exact` | `expectAriaSnapshot` |  |

### Mouse（6）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `click` | method | `step` | `exact` | `mouseClick` |  |
| `dblclick` | method | `step` | `exact` | `mouseClick` |  |
| `down` | method | `step` | `exact` | `mouseDown` |  |
| `move` | method | `step` | `exact` | `mouseMove` |  |
| `up` | method | `step` | `exact` | `mouseUp` |  |
| `wheel` | method | `step` | `exact` | `mouseWheel` |  |

### Page（119）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `$` | method | `target` | `exact` | `css` |  |
| `$$` | method | `target` | `exact` | `css` |  |
| `$$eval` | method | `code-only` | `none` | — | 任意 JS 执行：选择器 + 任意 JS 执行，属官方安全边界：steps 永不暴露 JS |
| `$eval` | method | `code-only` | `none` | — | 任意 JS 执行：同上：$eval 在页面里跑任意 JS 并回收结果 |
| `[Symbol.asyncDispose]` | method | `code-only` | `none` | — | 与 steps 语义无关：符号方法（await using 语法糖），没有声明式等价入口 |
| `addInitScript` | method | `code-only` | `none` | — | 任意 JS 执行：页面启动前注入任意 JS，属官方安全边界 |
| `addListener` | method | `code-only` | `none` | — | 与 steps 语义无关：事件订阅要收回调，steps 不收函数 |
| `addLocatorHandler` | method | `code-only` | `none` | — | 任意 JS 执行：拦截定位器命中要写回调（可含任意 JS），属代码面 |
| `addScriptTag` | method | `code-only` | `none` | — | 任意 JS 执行：注入脚本标签即执行任意 JS |
| `addStyleTag` | method | `code-only` | `none` | — | 与 steps 语义无关：注入样式属页面改造手段，用例不该靠改样式推进流程 |
| `ariaSnapshot` | method | `step` | `exact` | `ariaSnapshot` |  |
| `ariaSnapshotJSON` | method | `code-only` | `none` | — | 与 steps 语义无关：结构化 aria 快照（JSON）属数据面：步骤用 ariaSnapshot/expectAriaSnapshot |
| `bringToFront` | method | `code-only` | `none` | — | 与 steps 语义无关：把标签页提到前台属人工交互，自动化不需要 |
| `cancelPickLocator` | method | `cli` | `tool-only` | `generate-locator` | 定位器拾取/取消是官方 CLI 调试面能力，不进编译产物 |
| `check` | method | `step` | `exact` | `check` |  |
| `clearConsoleMessages` | method | `code-only` | `none` | — | 与 steps 语义无关：控制台消息清空属调试辅助，断言面不读控制台 |
| `clearPageErrors` | method | `code-only` | `none` | — | 与 steps 语义无关：页面错误清空属调试辅助，错误由运行报告承载 |
| `click` | method | `step` | `exact` | `click` |  |
| `clock` | property | `step` | `exact` | `clockInstall` |  |
| `close` | method | `step` | `exact` | `closePage` |  |
| `consoleMessages` | method | `mcp` | `tool-only` | `browser_console_messages` | 控制台消息只经官方 MCP browser_console_messages 读取（诊断面） |
| `content` | method | `code-only` | `none` | — | 与 steps 语义无关：整页 HTML 快照属诊断信息：结构断言用 expectAriaSnapshot |
| `context` | method | `code-only` | `none` | — | 与 steps 语义无关：上下文句柄属运行期对象面：上下文能力有 storage/route 等专用动作 |
| `coverage` | property | `code-only` | `none` | — | 任意 JS 执行：JS 覆盖率采集属调试面，需要代码开关与产物解析 |
| `dblclick` | method | `step` | `exact` | `dblclick` |  |
| `dispatchEvent` | method | `step` | `exact` | `dispatchEvent` |  |
| `dragAndDrop` | method | `step` | `exact` | `dragTo` |  |
| `emulateMedia` | method | `step` | `exact` | `emulateMedia` |  |
| `evaluate` | method | `code-only` | `none` | — | 任意 JS 执行：页面内跑 JS 属官方安全边界，steps 永不暴露 |
| `evaluateHandle` | method | `code-only` | `none` | — | 任意 JS 执行：返回 JS 句柄继续操作，本质仍是任意 JS |
| `exposeBinding` | method | `code-only` | `none` | — | 自定义 fixture / 依赖注入：把函数暴露进页面属自定义桥接，需要代码注册回调 |
| `exposeFunction` | method | `code-only` | `none` | — | 自定义 fixture / 依赖注入：同 exposeBinding：页面回调函数只能在代码里注册 |
| `fill` | method | `step` | `exact` | `fill` |  |
| `focus` | method | `step` | `exact` | `focus` |  |
| `frame` | method | `code-only` | `none` | — | 与 steps 语义无关：按 name/url 取子 frame 属运行期对象面：跨 frame 用 target.by=frame |
| `frameLocator` | method | `target` | `exact` | `frame` |  |
| `frames` | method | `code-only` | `none` | — | 与 steps 语义无关：frame 列表属运行期对象面：steps 直接按 frame 定位，不枚举句柄 |
| `getAttribute` | method | `step` | `exact` | `expectAttribute` |  |
| `getByAltText` | method | `target` | `exact` | `alt` |  |
| `getByLabel` | method | `target` | `exact` | `label` |  |
| `getByPlaceholder` | method | `target` | `exact` | `placeholder` |  |
| `getByRef` | method | `code-only` | `none` | — | 与 steps 语义无关：按 AI 快照引用取元素是实验性能力，与框架语义定位族不重叠 |
| `getByRole` | method | `target` | `exact` | `role` |  |
| `getByTestId` | method | `target` | `exact` | `testId` |  |
| `getByText` | method | `target` | `exact` | `text` |  |
| `getByTitle` | method | `target` | `exact` | `title` |  |
| `goBack` | method | `step` | `exact` | `goBack` |  |
| `goForward` | method | `step` | `exact` | `goForward` |  |
| `goto` | method | `step` | `exact` | `goto` |  |
| `hideHighlight` | method | `code-only` | `none` | — | 与 steps 语义无关：高亮是调试期可视化辅助，自动化链路不依赖 |
| `hover` | method | `step` | `exact` | `hover` |  |
| `innerHTML` | method | `code-only` | `none` | — | 与 steps 语义无关：innerHTML 读取属代码面：属性/样式断言用 expectAttribute/expectCSS |
| `innerText` | method | `step` | `exact` | `expectText` |  |
| `inputValue` | method | `step` | `exact` | `expectValue` |  |
| `isChecked` | method | `step` | `exact` | `expectChecked` |  |
| `isClosed` | method | `code-only` | `none` | — | 与 steps 语义无关：页面关闭状态属诊断信息，用例不读取 |
| `isDisabled` | method | `step` | `exact` | `expectDisabled` |  |
| `isEditable` | method | `step` | `exact` | `expectEditable` |  |
| `isEnabled` | method | `step` | `exact` | `expectEnabled` |  |
| `isHidden` | method | `step` | `exact` | `expectHidden` |  |
| `isVisible` | method | `step` | `exact` | `expectVisible` |  |
| `keyboard` | property | `code-only` | `none` | — | 与 steps 语义无关：键盘对象句柄属运行期对象面：按键有 press/keyboardDown/keyboardUp 动作 |
| `localStorage` | property | `code-only` | `none` | — | 与 steps 语义无关：localStorage 读写属代码面：存储态用 storageSave/storageLoad 承载 |
| `locator` | method | `target` | `exact` | `css` |  |
| `mainFrame` | method | `code-only` | `none` | — | 与 steps 语义无关：主 frame 句柄属运行期对象面，steps 不需要拿句柄 |
| `mouse` | property | `code-only` | `none` | — | 与 steps 语义无关：鼠标对象句柄属运行期对象面：坐标动作已有 mouseClick/mouseMove 等 |
| `off` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `on` | method | `code-only` | `none` | — | 与 steps 语义无关：事件监听属代码面，steps 不暴露回调 |
| `once` | method | `code-only` | `none` | — | 与 steps 语义无关：一次性监听同 on：steps 不暴露回调 |
| `opener` | method | `code-only` | `none` | — | 与 steps 语义无关：opener 页面句柄属运行期对象面：多标签用 switchPage 表达 |
| `pageErrors` | method | `code-only` | `none` | — | 与 steps 语义无关：页面错误列表属诊断信息，由运行报告承载 |
| `pause` | method | `policy-excluded` | `none` | — | pause 会挂起会话等待人工恢复，自动化链路里会永久占住 worker，框架禁止使用 |
| `pdf` | method | `step` | `exact` | `pdf` |  |
| `pickLocator` | method | `cli` | `tool-only` | `generate-locator` | 定位器拾取是官方 CLI 调试面能力，用于写步骤时取事实，不进编译产物 |
| `prependListener` | method | `code-only` | `none` | — | 与 steps 语义无关：监听器顺序控制属 Node EventEmitter 细节，与自动化语义无关 |
| `press` | method | `step` | `exact` | `press` |  |
| `reload` | method | `step` | `exact` | `reload` |  |
| `removeAllListeners` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `removeListener` | method | `code-only` | `none` | — | 与 steps 语义无关：事件退订属代码面，steps 不暴露回调句柄 |
| `removeLocatorHandler` | method | `code-only` | `none` | — | 任意 JS 执行：移除定位器拦截器要配对代码注册的处理器，属代码面 |
| `request` | property | `code-only` | `none` | — | 与 steps 语义无关：独立 request 上下文由契约的 apiRequest 动作（request fixture）承载 |
| `requestGC` | method | `code-only` | `none` | — | 与 steps 语义无关：手动触发 GC 属调试手段，自动化链路不用 |
| `requests` | method | `mcp` | `tool-only` | `browser_network_requests` | 网络请求记录只经官方 MCP browser_network_requests 读取（诊断面） |
| `route` | method | `step` | `exact` | `route` |  |
| `routeFromHAR` | method | `code-only` | `none` | — | HAR 精细编辑：HAR 按请求改写 body/header 属精细编辑：声明式 route 只覆盖四态拦截 |
| `routeWebSocket` | method | `code-only` | `none` | — | 与 steps 语义无关：WebSocket 路由没有对应声明式动作（route 只覆盖 HTTP），属能力缺口 |
| `screencast` | property | `code-only` | `none` | — | 与 steps 语义无关：录屏属取证辅助，框架用截图/trace 作为证据 |
| `screenshot` | method | `step` | `exact` | `screenshot` |  |
| `selectOption` | method | `step` | `exact` | `select` |  |
| `sessionStorage` | property | `code-only` | `none` | — | 与 steps 语义无关：sessionStorage 读写属代码面：存储态用 storageSave/storageLoad 承载 |
| `setChecked` | method | `step` | `exact` | `check` |  |
| `setContent` | method | `code-only` | `none` | — | 与 steps 语义无关：整页替换 HTML 属页面改造手段，用例不该重写页面 |
| `setDefaultNavigationTimeout` | method | `runOption` | `exact` | `timeoutMs` |  |
| `setDefaultTimeout` | method | `runOption` | `exact` | `timeoutMs` |  |
| `setExtraHTTPHeaders` | method | `runOption` | `exact` | `use` |  |
| `setInputFiles` | method | `step` | `exact` | `setInputFiles` |  |
| `setViewportSize` | method | `step` | `exact` | `setViewport` |  |
| `tap` | method | `step` | `exact` | `locatorTap` |  |
| `textContent` | method | `step` | `exact` | `expectText` |  |
| `title` | method | `step` | `exact` | `expectTitle` |  |
| `touchscreen` | property | `step` | `exact` | `tap` |  |
| `type` | method | `step` | `exact` | `type` |  |
| `uncheck` | method | `step` | `exact` | `uncheck` |  |
| `unroute` | method | `step` | `exact` | `unroute` |  |
| `unrouteAll` | method | `step` | `exact` | `unroute` |  |
| `url` | method | `step` | `exact` | `expectURL` |  |
| `video` | method | `runOption` | `exact` | `video` |  |
| `viewportSize` | method | `runOption` | `exact` | `use` |  |
| `waitForEvent` | method | `code-only` | `none` | — | 与 steps 语义无关：等待任意事件要收 Promise/回调：结构化等待用 waitForRequest/waitForResponse |
| `waitForFunction` | method | `code-only` | `none` | — | 任意 JS 执行：等待任意 JS 条件成立，属官方安全边界：steps 用 waitFor/期望断言收敛 |
| `waitForLoadState` | method | `step` | `exact` | `waitForLoadState` |  |
| `waitForNavigation` | method | `code-only` | `none` | — | 与 steps 语义无关：导航等待已由 waitForURL/waitForLoadState 覆盖（deprecated 别名） |
| `waitForRequest` | method | `step` | `exact` | `waitForRequest` |  |
| `waitForResponse` | method | `step` | `exact` | `waitForResponse` |  |
| `waitForSelector` | method | `step` | `exact` | `waitFor` |  |
| `waitForTimeout` | method | `step` | `exact` | `waitForTimeout` |  |
| `waitForURL` | method | `step` | `exact` | `waitForURL` |  |
| `webmcp` | property | `code-only` | `none` | — | 与 steps 语义无关：WebMCP 工具调用是实验性页面能力，框架不聚合（MCP 面自有工具） |
| `workers` | method | `code-only` | `none` | — | 与 steps 语义无关：Worker 句柄属运行期对象面，steps 不枚举 worker |

### PageAssertions（5）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `not` | property | `code-only` | `none` | — | 与 steps 语义无关：页面断言取反没有声明式形态：否定断言请用对应的 expectUnchecked 等动作 |
| `toHaveScreenshot` | method | `step` | `exact` | `expectScreenshot` |  |
| `toHaveTitle` | method | `step` | `exact` | `expectTitle` |  |
| `toHaveURL` | method | `step` | `exact` | `expectURL` |  |
| `toMatchAriaSnapshot` | method | `step` | `exact` | `expectAriaSnapshot` |  |

### TestArgs（4）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `context` | property | `code-only` | `none` | — | 自定义 fixture / 依赖注入：夹具由框架按需注入（newPage/storageSave 等自动带上），不暴露给用户声明 |
| `mount` | property | `code-only` | `none` | — | 自定义 fixture / 依赖注入：组件挂载夹具（实验性）需要自定义 fixture 与组件运行时，属注入面 |
| `page` | property | `code-only` | `none` | — | 自定义 fixture / 依赖注入：page 夹具由编译器自动注入，用户不需要也不能声明它 |
| `request` | property | `code-only` | `none` | — | 自定义 fixture / 依赖注入：request 夹具由编译器在 apiRequest 步骤里自动注入，用户不声明 |

### TestType（17）

| 成员 | 官方形态 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|---|
| `abort` | method | `code-only` | `none` | — | 运行期动态控制流：运行期中止用例属命令式控制流，steps 是静态声明 |
| `afterAll` | method | `code-only` | `none` | — | 服务编排 / 全局钩子（webServer、globalSetup）：整文件级钩子属编排面：框架生成的 spec 自己排版，不开放给步骤 |
| `afterEach` | method | `code-only` | `none` | — | 服务编排 / 全局钩子（webServer、globalSetup）：每条用例级钩子属编排面，由编译器排版 |
| `beforeAll` | method | `code-only` | `none` | — | 服务编排 / 全局钩子（webServer、globalSetup）：整文件级钩子属编排面：登录态用 setup 项目承载 |
| `beforeEach` | method | `code-only` | `none` | — | 服务编排 / 全局钩子（webServer、globalSetup）：每条用例级钩子属编排面，由编译器排版 |
| `describe` | property | `caseConfig` | `exact` | `serial` |  |
| `expect` | property | `code-only` | `none` | — | 与 steps 语义无关：expect 由编译器在生成 spec 时注入，用户只写声明式断言动作 |
| `extend` | method | `code-only` | `none` | — | 自定义 fixture / 依赖注入：自定义 fixture 与依赖注入是 7 类不可声明化之一，只能 code 模式 |
| `fail` | property | `caseConfig` | `exact` | `testStatus` |  |
| `fixme` | method | `caseConfig` | `exact` | `testStatus` |  |
| `info` | method | `step` | `exact` | `attach` |  |
| `only` | method | `policy-excluded` | `none` | — | 框架生成的 spec 禁止 test.only：CI 以 forbidOnly 拒绝 only 用例，需限定范围请用运行参数 |
| `setTimeout` | method | `runOption` | `exact` | `timeoutMs` |  |
| `skip` | method | `caseConfig` | `exact` | `testStatus` |  |
| `slow` | method | `caseConfig` | `exact` | `testStatus` |  |
| `step` | property | `step` | `exact` | `semantic` |  |
| `use` | method | `caseConfig` | `exact` | `use` |  |

### PlaywrightTestConfig（39）

| 配置键 | kind | 等价性 | 承载值 | 备注 |
|---|---|---|---|---|
| `build` | `runOption` | `exact` | `build` |  |
| `captureGitInfo` | `runOption` | `exact` | `captureGitInfo` |  |
| `expect` | `runOption` | `exact` | `expect` |  |
| `failOnFlakyTests` | `runOption` | `exact` | `failOnFlaky` |  |
| `forbidOnly` | `runOption` | `exact` | `forbidOnly` |  |
| `fullyParallel` | `runOption` | `exact` | `fullyParallel` |  |
| `globalSetup` | `policy-excluded` | `none` | — | 框架用 setup 项目承载登录态，不允许任意全局脚本进入编排层 |
| `globalTeardown` | `policy-excluded` | `none` | — | 全局钩子不开放：必须在框架的登录态与产物门禁内收尾 |
| `globalTimeout` | `runOption` | `exact` | `globalTimeout` |  |
| `grep` | `runOption` | `exact` | `grep` |  |
| `grepInvert` | `runOption` | `exact` | `grepInvert` |  |
| `ignoreSnapshots` | `runOption` | `exact` | `ignoreSnapshots` |  |
| `maxFailures` | `runOption` | `exact` | `maxFailures` |  |
| `metadata` | `runOption` | `exact` | `metadata` |  |
| `name` | `runOption` | `exact` | `name` |  |
| `outputDir` | `runOption` | `exact` | `outputDir` |  |
| `preserveOutput` | `runOption` | `exact` | `preserveOutput` |  |
| `projects` | `policy-excluded` | `none` | — | 框架只生成单项目配置（一个用例一个 spec 文件），多项目语义由运行参数表达 |
| `quiet` | `runOption` | `exact` | `quiet` |  |
| `repeatEach` | `runOption` | `exact` | `repeatEach` |  |
| `reportSlowTests` | `runOption` | `exact` | `reportSlowTests` |  |
| `reporter` | `runOption` | `exact` | `reporter` |  |
| `respectGitIgnore` | `runOption` | `exact` | `respectGitIgnore` |  |
| `retries` | `runOption` | `exact` | `retries` |  |
| `retryStrategy` | `runOption` | `exact` | `retryStrategy` |  |
| `shard` | `runOption` | `exact` | `shard` |  |
| `snapshotDir` | `runOption` | `exact` | `snapshotDir` |  |
| `snapshotPathTemplate` | `runOption` | `exact` | `snapshotPathTemplate` |  |
| `tag` | `caseConfig` | `exact` | `tags` |  |
| `testDir` | `runOption` | `exact` | `testDir` |  |
| `testIgnore` | `runOption` | `exact` | `testIgnore` |  |
| `testMatch` | `runOption` | `exact` | `testMatch` |  |
| `timeout` | `runOption` | `exact` | `timeoutMs` |  |
| `tsconfig` | `runOption` | `exact` | `tsconfig` |  |
| `updateSnapshots` | `runOption` | `exact` | `updateSnapshots` |  |
| `updateSourceMethod` | `runOption` | `exact` | `updateSourceMethod` |  |
| `use` | `runOption` | `exact` | `use` |  |
| `webServer` | `policy-excluded` | `none` | — | 被测系统的服务生命周期由用户/环境负责，框架不代管 webServer 启动 |
| `workers` | `runOption` | `exact` | `workers` |  |

## 7. 明确排除（policy-excluded，6）

| 类.成员 | 原因 |
|---|---|
| `Page.pause` | pause 会挂起会话等待人工恢复，自动化链路里会永久占住 worker，框架禁止使用 |
| `TestType.only` | 框架生成的 spec 禁止 test.only：CI 以 forbidOnly 拒绝 only 用例，需限定范围请用运行参数 |
| `PlaywrightTestConfig.globalSetup` | 框架用 setup 项目承载登录态，不允许任意全局脚本进入编排层 |
| `PlaywrightTestConfig.globalTeardown` | 全局钩子不开放：必须在框架的登录态与产物门禁内收尾 |
| `PlaywrightTestConfig.projects` | 框架只生成单项目配置（一个用例一个 spec 文件），多项目语义由运行参数表达 |
| `PlaywrightTestConfig.webServer` | 被测系统的服务生命周期由用户/环境负责，框架不代管 webServer 启动 |
