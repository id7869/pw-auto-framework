# 官方能力对齐报表（CAPABILITY_PARITY）

> 本文件由 `scripts/gen-parity-report.mjs` 自动生成，**请勿手改**。
> 重新生成：`node scripts/gen-parity-report.mjs`
> 一致性校验：`node scripts/gen-parity-report.mjs --check`（CI 门禁，不一致退出码 1）

事实来源：`packages/contracts/src/official-surface.generated.ts`（官方类型清单）与 `packages/contracts/src/parity.ts`（逐条显式映射）。

## 1. 覆盖率

| 指标 | 值 |
|---|---|
| 官方包 | @playwright/test@1.65.0 |
| 官方成员（含 PlaywrightTestConfig 键） | 475 |
| 已归类 | 475 |
| 未归类 | 0 |
| 陈旧映射 | 0 |
| 覆盖率 | 100.00% |
| 明确排除（policy-excluded） | 6 |

## 2. 按承载种类统计

| kind | 含义 | 条数 |
|---|---|---|
| `step` | 结构化步骤（STEP_ACTIONS 有同名动作） | 167 |
| `target` | 定位器族 / 管道算子（TARGET_BY / TARGET_OPS） | 53 |
| `runOption` | 运行期配置（runOptionsSchema 或编译期透传的官方配置键） | 46 |
| `caseConfig` | 用例级配置（case.config） | 7 |
| `mcp` | 官方 MCP 工具面（白名单 / unsafe 名单） | 7 |
| `cli` | 官方 CLI 命令面 | 3 |
| `code-only` | 框架不提供声明式入口，只在 case.mode=code 的手写代码里出现 | 186 |
| `policy-excluded` | 明确排除（附中文原因） | 6 |

## 3. 动作 → 官方承载（78）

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
| `rightclick` | 交互 | `locator.click({ button: 'right' })` | `Mouse.click` |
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

动作族共享（一条官方成员承载多个动作，官方清单里没有对应的独立类）：`Page.clock` → `clockInstall`、`clockFastForward`、`clockRunFor`、`clockPauseAt`、`clockResume`。

## 4. 定位器族与管道算子（20）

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

## 5. 官方成员明细

### APIRequestContext（14）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | — |  |
| `addCookies` | method | `code-only` | — |  |
| `clearCookies` | method | `code-only` | — |  |
| `cookies` | method | `code-only` | — |  |
| `delete` | method | `step` | `apiRequest` |  |
| `dispose` | method | `code-only` | — |  |
| `fetch` | method | `step` | `apiRequest` |  |
| `get` | method | `step` | `apiRequest` |  |
| `head` | method | `step` | `apiRequest` |  |
| `patch` | method | `step` | `apiRequest` |  |
| `post` | method | `step` | `apiRequest` |  |
| `put` | method | `step` | `apiRequest` |  |
| `storageState` | method | `code-only` | — |  |
| `tracing` | property | `code-only` | — |  |

### APIResponse（14）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | — |  |
| `body` | method | `code-only` | — |  |
| `dispose` | method | `code-only` | — |  |
| `headers` | method | `code-only` | — |  |
| `headersArray` | method | `code-only` | — |  |
| `json` | method | `code-only` | — |  |
| `ok` | method | `step` | `expectResponse` |  |
| `securityDetails` | method | `code-only` | — |  |
| `serverAddr` | method | `code-only` | — |  |
| `status` | method | `step` | `expectResponse` |  |
| `statusText` | method | `code-only` | — |  |
| `text` | method | `code-only` | — |  |
| `timing` | method | `code-only` | — |  |
| `url` | method | `code-only` | — |  |

### Browser（20）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | — |  |
| `addListener` | method | `code-only` | — |  |
| `bind` | method | `code-only` | — |  |
| `browserType` | method | `code-only` | — |  |
| `close` | method | `mcp` | `browser_close` |  |
| `contexts` | method | `code-only` | — |  |
| `isConnected` | method | `code-only` | — |  |
| `newBrowserCDPSession` | method | `code-only` | — |  |
| `newContext` | method | `code-only` | — |  |
| `newPage` | method | `code-only` | — |  |
| `off` | method | `code-only` | — |  |
| `on` | method | `code-only` | — |  |
| `once` | method | `code-only` | — |  |
| `prependListener` | method | `code-only` | — |  |
| `removeAllListeners` | method | `code-only` | — |  |
| `removeListener` | method | `code-only` | — |  |
| `startTracing` | method | `code-only` | — |  |
| `stopTracing` | method | `code-only` | — |  |
| `unbind` | method | `code-only` | — |  |
| `version` | method | `code-only` | — |  |

### BrowserContext（43）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `[Symbol.asyncDispose]` | method | `code-only` | — |  |
| `addCookies` | method | `step` | `storageLoad` |  |
| `addInitScript` | method | `code-only` | — |  |
| `addListener` | method | `code-only` | — |  |
| `backgroundPages` | method | `code-only` | — |  |
| `browser` | method | `code-only` | — |  |
| `clearCookies` | method | `step` | `cookiesClear` |  |
| `clearPermissions` | method | `runOption` | `use` |  |
| `clock` | property | `step` | `clockInstall` |  |
| `close` | method | `mcp` | `browser_close` |  |
| `cookies` | method | `mcp` | `browser_storage_state` |  |
| `credentials` | property | `code-only` | — |  |
| `debugger` | property | `code-only` | — |  |
| `exposeBinding` | method | `code-only` | — |  |
| `exposeFunction` | method | `code-only` | — |  |
| `grantPermissions` | method | `runOption` | `use` |  |
| `isClosed` | method | `code-only` | — |  |
| `newCDPSession` | method | `code-only` | — |  |
| `newPage` | method | `step` | `newPage` |  |
| `off` | method | `code-only` | — |  |
| `on` | method | `code-only` | — |  |
| `once` | method | `code-only` | — |  |
| `pages` | method | `step` | `switchPage` |  |
| `prependListener` | method | `code-only` | — |  |
| `removeAllListeners` | method | `code-only` | — |  |
| `removeListener` | method | `code-only` | — |  |
| `request` | property | `code-only` | — |  |
| `route` | method | `step` | `route` |  |
| `routeFromHAR` | method | `code-only` | — |  |
| `routeWebSocket` | method | `code-only` | — |  |
| `serviceWorkers` | method | `code-only` | — |  |
| `setDefaultNavigationTimeout` | method | `runOption` | `timeoutMs` |  |
| `setDefaultTimeout` | method | `runOption` | `timeoutMs` |  |
| `setExtraHTTPHeaders` | method | `runOption` | `use` |  |
| `setGeolocation` | method | `code-only` | — |  |
| `setHTTPCredentials` | method | `code-only` | — |  |
| `setOffline` | method | `step` | `setOffline` |  |
| `setStorageState` | method | `step` | `storageLoad` |  |
| `storageState` | method | `step` | `storageSave` |  |
| `tracing` | property | `runOption` | `trace` |  |
| `unroute` | method | `step` | `unroute` |  |
| `unrouteAll` | method | `step` | `unroute` |  |
| `waitForEvent` | method | `code-only` | — |  |

### Dialog（6）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `accept` | method | `step` | `dialogHandle` |  |
| `defaultValue` | method | `code-only` | — |  |
| `dismiss` | method | `step` | `dialogHandle` |  |
| `message` | method | `code-only` | — |  |
| `page` | method | `code-only` | — |  |
| `type` | method | `code-only` | — |  |

### Download（9）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `cancel` | method | `code-only` | — |  |
| `createReadStream` | method | `code-only` | — |  |
| `delete` | method | `code-only` | — |  |
| `failure` | method | `code-only` | — |  |
| `page` | method | `code-only` | — |  |
| `path` | method | `code-only` | — |  |
| `saveAs` | method | `step` | `waitForDownload` |  |
| `suggestedFilename` | method | `step` | `waitForDownload` |  |
| `url` | method | `code-only` | — |  |

### Frame（61）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `$` | method | `target` | `css` |  |
| `$$` | method | `target` | `css` |  |
| `$$eval` | method | `code-only` | — |  |
| `$eval` | method | `code-only` | — |  |
| `addScriptTag` | method | `code-only` | — |  |
| `addStyleTag` | method | `code-only` | — |  |
| `check` | method | `step` | `check` |  |
| `childFrames` | method | `code-only` | — |  |
| `click` | method | `step` | `click` |  |
| `content` | method | `code-only` | — |  |
| `dblclick` | method | `step` | `dblclick` |  |
| `dispatchEvent` | method | `step` | `dispatchEvent` |  |
| `dragAndDrop` | method | `step` | `dragTo` |  |
| `evaluate` | method | `code-only` | — |  |
| `evaluateHandle` | method | `code-only` | — |  |
| `fill` | method | `step` | `fill` |  |
| `focus` | method | `step` | `focus` |  |
| `frameElement` | method | `code-only` | — |  |
| `frameLocator` | method | `target` | `frame` |  |
| `getAttribute` | method | `step` | `expectAttribute` |  |
| `getByAltText` | method | `target` | `alt` |  |
| `getByLabel` | method | `target` | `label` |  |
| `getByPlaceholder` | method | `target` | `placeholder` |  |
| `getByRole` | method | `target` | `role` |  |
| `getByTestId` | method | `target` | `testId` |  |
| `getByText` | method | `target` | `text` |  |
| `getByTitle` | method | `target` | `title` |  |
| `goto` | method | `step` | `goto` |  |
| `hover` | method | `step` | `hover` |  |
| `innerHTML` | method | `code-only` | — |  |
| `innerText` | method | `step` | `expectText` |  |
| `inputValue` | method | `step` | `expectValue` |  |
| `isChecked` | method | `step` | `expectChecked` |  |
| `isDetached` | method | `step` | `expectDetached` |  |
| `isDisabled` | method | `step` | `expectDisabled` |  |
| `isEditable` | method | `step` | `expectEditable` |  |
| `isEnabled` | method | `step` | `expectEnabled` |  |
| `isHidden` | method | `step` | `expectHidden` |  |
| `isVisible` | method | `step` | `expectVisible` |  |
| `locator` | method | `target` | `xpath` |  |
| `name` | method | `code-only` | — |  |
| `page` | method | `target` | `page` |  |
| `parentFrame` | method | `code-only` | — |  |
| `press` | method | `step` | `press` |  |
| `selectOption` | method | `step` | `select` |  |
| `setChecked` | method | `step` | `check` |  |
| `setContent` | method | `code-only` | — |  |
| `setInputFiles` | method | `step` | `setInputFiles` |  |
| `tap` | method | `code-only` | — |  |
| `textContent` | method | `step` | `expectText` |  |
| `title` | method | `step` | `expectTitle` |  |
| `type` | method | `step` | `type` |  |
| `uncheck` | method | `step` | `uncheck` |  |
| `url` | method | `step` | `expectURL` |  |
| `waitForFunction` | method | `code-only` | — |  |
| `waitForLoadState` | method | `step` | `waitForLoadState` |  |
| `waitForNavigation` | method | `code-only` | — |  |
| `waitForSelector` | method | `step` | `waitFor` |  |
| `waitForTimeout` | method | `step` | `waitForTimeout` |  |
| `waitForURL` | method | `step` | `waitForURL` |  |
| `webmcp` | property | `code-only` | — |  |

### FrameLocator（13）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `first` | method | `target` | `first` |  |
| `frameLocator` | method | `target` | `frame` |  |
| `getByAltText` | method | `target` | `alt` |  |
| `getByLabel` | method | `target` | `label` |  |
| `getByPlaceholder` | method | `target` | `placeholder` |  |
| `getByRole` | method | `target` | `role` |  |
| `getByTestId` | method | `target` | `testId` |  |
| `getByText` | method | `target` | `text` |  |
| `getByTitle` | method | `target` | `title` |  |
| `last` | method | `target` | `last` |  |
| `locator` | method | `target` | `child` |  |
| `nth` | method | `target` | `nth` |  |
| `owner` | method | `code-only` | — |  |

### Keyboard（5）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `down` | method | `step` | `keyboardDown` |  |
| `insertText` | method | `code-only` | — |  |
| `press` | method | `step` | `press` |  |
| `type` | method | `step` | `type` |  |
| `up` | method | `step` | `keyboardUp` |  |

### Locator（72）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `all` | method | `code-only` | — |  |
| `allInnerTexts` | method | `code-only` | — |  |
| `allTextContents` | method | `code-only` | — |  |
| `and` | method | `target` | `and` |  |
| `ariaSnapshot` | method | `step` | `ariaSnapshot` |  |
| `ariaSnapshotJSON` | method | `code-only` | — |  |
| `blur` | method | `step` | `blur` |  |
| `boundingBox` | method | `code-only` | — |  |
| `check` | method | `step` | `check` |  |
| `clear` | method | `step` | `clear` |  |
| `click` | method | `step` | `click` |  |
| `contentFrame` | method | `target` | `frame` |  |
| `count` | method | `step` | `expectCount` |  |
| `dblclick` | method | `step` | `dblclick` |  |
| `describe` | method | `code-only` | — |  |
| `description` | method | `code-only` | — |  |
| `dispatchEvent` | method | `step` | `dispatchEvent` |  |
| `dragTo` | method | `step` | `dragTo` |  |
| `drop` | method | `step` | `dragTo` |  |
| `elementHandle` | method | `code-only` | — |  |
| `elementHandles` | method | `code-only` | — |  |
| `evaluate` | method | `code-only` | — |  |
| `evaluateAll` | method | `code-only` | — |  |
| `evaluateHandle` | method | `code-only` | — |  |
| `fill` | method | `step` | `fill` |  |
| `filter` | method | `target` | `filter` |  |
| `first` | method | `target` | `first` |  |
| `focus` | method | `step` | `focus` |  |
| `frameLocator` | method | `target` | `frame` |  |
| `getAttribute` | method | `step` | `expectAttribute` |  |
| `getByAltText` | method | `target` | `alt` |  |
| `getByLabel` | method | `target` | `label` |  |
| `getByPlaceholder` | method | `target` | `placeholder` |  |
| `getByRole` | method | `target` | `role` |  |
| `getByTestId` | method | `target` | `testId` |  |
| `getByText` | method | `target` | `text` |  |
| `getByTitle` | method | `target` | `title` |  |
| `hideHighlight` | method | `code-only` | — |  |
| `highlight` | method | `cli` | `highlight` |  |
| `hover` | method | `step` | `hover` |  |
| `innerHTML` | method | `code-only` | — |  |
| `innerText` | method | `step` | `expectText` |  |
| `inputValue` | method | `step` | `expectValue` |  |
| `isChecked` | method | `step` | `expectChecked` |  |
| `isDisabled` | method | `step` | `expectDisabled` |  |
| `isEditable` | method | `step` | `expectEditable` |  |
| `isEnabled` | method | `step` | `expectEnabled` |  |
| `isHidden` | method | `step` | `expectHidden` |  |
| `isVisible` | method | `step` | `expectVisible` |  |
| `last` | method | `target` | `last` |  |
| `locator` | method | `target` | `child` |  |
| `normalize` | method | `code-only` | — |  |
| `nth` | method | `target` | `nth` |  |
| `or` | method | `target` | `or` |  |
| `page` | method | `target` | `page` |  |
| `press` | method | `step` | `press` |  |
| `pressSequentially` | method | `step` | `type` |  |
| `screenshot` | method | `step` | `elementScreenshot` |  |
| `scrollIntoViewIfNeeded` | method | `step` | `scrollIntoViewIfNeeded` |  |
| `selectOption` | method | `step` | `select` |  |
| `selectText` | method | `code-only` | — |  |
| `setChecked` | method | `step` | `check` |  |
| `setInputFiles` | method | `step` | `setInputFiles` |  |
| `tap` | method | `code-only` | — |  |
| `textContent` | method | `step` | `expectText` |  |
| `toString` | method | `code-only` | — |  |
| `type` | method | `code-only` | — |  |
| `uncheck` | method | `step` | `uncheck` |  |
| `visible` | method | `step` | `expectVisible` |  |
| `waitFor` | method | `step` | `waitFor` |  |
| `waitForFunction` | method | `code-only` | — |  |
| `within` | method | `target` | `pipeline` |  |

### LocatorAssertions（28）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `not` | property | `step` | `expectUnchecked` |  |
| `toBeAttached` | method | `step` | `expectAttached` |  |
| `toBeChecked` | method | `step` | `expectChecked` |  |
| `toBeDisabled` | method | `step` | `expectDisabled` |  |
| `toBeEditable` | method | `step` | `expectEditable` |  |
| `toBeEmpty` | method | `code-only` | — |  |
| `toBeEnabled` | method | `step` | `expectEnabled` |  |
| `toBeFocused` | method | `step` | `expectFocused` |  |
| `toBeHidden` | method | `step` | `expectHidden` |  |
| `toBeInViewport` | method | `step` | `expectInViewport` |  |
| `toBeVisible` | method | `step` | `expectVisible` |  |
| `toContainClass` | method | `code-only` | — |  |
| `toContainText` | method | `step` | `expectText` |  |
| `toHaveAccessibleDescription` | method | `code-only` | — |  |
| `toHaveAccessibleErrorMessage` | method | `code-only` | — |  |
| `toHaveAccessibleName` | method | `code-only` | — |  |
| `toHaveAttribute` | method | `step` | `expectAttribute` |  |
| `toHaveCSS` | method | `step` | `expectCSS` |  |
| `toHaveClass` | method | `step` | `expectClass` |  |
| `toHaveCount` | method | `step` | `expectCount` |  |
| `toHaveId` | method | `code-only` | — |  |
| `toHaveJSProperty` | method | `code-only` | — |  |
| `toHaveRole` | method | `code-only` | — |  |
| `toHaveScreenshot` | method | `step` | `expectScreenshot` |  |
| `toHaveText` | method | `step` | `expectText` |  |
| `toHaveValue` | method | `step` | `expectValue` |  |
| `toHaveValues` | method | `code-only` | — |  |
| `toMatchAriaSnapshot` | method | `step` | `expectAriaSnapshot` |  |

### Mouse（6）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `click` | method | `step` | `rightclick` |  |
| `dblclick` | method | `code-only` | — |  |
| `down` | method | `mcp` | `browser_mouse_down` |  |
| `move` | method | `step` | `mouseMove` |  |
| `up` | method | `mcp` | `browser_mouse_up` |  |
| `wheel` | method | `step` | `mouseWheel` |  |

### Page（119）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `$` | method | `target` | `css` |  |
| `$$` | method | `target` | `css` |  |
| `$$eval` | method | `code-only` | — |  |
| `$eval` | method | `code-only` | — |  |
| `[Symbol.asyncDispose]` | method | `code-only` | — |  |
| `addInitScript` | method | `code-only` | — |  |
| `addListener` | method | `code-only` | — |  |
| `addLocatorHandler` | method | `code-only` | — |  |
| `addScriptTag` | method | `code-only` | — |  |
| `addStyleTag` | method | `code-only` | — |  |
| `ariaSnapshot` | method | `step` | `ariaSnapshot` |  |
| `ariaSnapshotJSON` | method | `code-only` | — |  |
| `bringToFront` | method | `code-only` | — |  |
| `cancelPickLocator` | method | `cli` | `generate-locator` |  |
| `check` | method | `step` | `check` |  |
| `clearConsoleMessages` | method | `code-only` | — |  |
| `clearPageErrors` | method | `code-only` | — |  |
| `click` | method | `step` | `click` |  |
| `clock` | property | `step` | `clockInstall` |  |
| `close` | method | `step` | `closePage` |  |
| `consoleMessages` | method | `mcp` | `browser_console_messages` |  |
| `content` | method | `code-only` | — |  |
| `context` | method | `code-only` | — |  |
| `coverage` | property | `code-only` | — |  |
| `dblclick` | method | `step` | `dblclick` |  |
| `dispatchEvent` | method | `step` | `dispatchEvent` |  |
| `dragAndDrop` | method | `step` | `dragTo` |  |
| `emulateMedia` | method | `step` | `emulateMedia` |  |
| `evaluate` | method | `code-only` | — |  |
| `evaluateHandle` | method | `code-only` | — |  |
| `exposeBinding` | method | `code-only` | — |  |
| `exposeFunction` | method | `code-only` | — |  |
| `fill` | method | `step` | `fill` |  |
| `focus` | method | `step` | `focus` |  |
| `frame` | method | `code-only` | — |  |
| `frameLocator` | method | `target` | `frame` |  |
| `frames` | method | `code-only` | — |  |
| `getAttribute` | method | `step` | `expectAttribute` |  |
| `getByAltText` | method | `target` | `alt` |  |
| `getByLabel` | method | `target` | `label` |  |
| `getByPlaceholder` | method | `target` | `placeholder` |  |
| `getByRef` | method | `code-only` | — |  |
| `getByRole` | method | `target` | `role` |  |
| `getByTestId` | method | `target` | `testId` |  |
| `getByText` | method | `target` | `text` |  |
| `getByTitle` | method | `target` | `title` |  |
| `goBack` | method | `step` | `goBack` |  |
| `goForward` | method | `step` | `goForward` |  |
| `goto` | method | `step` | `goto` |  |
| `hideHighlight` | method | `code-only` | — |  |
| `hover` | method | `step` | `hover` |  |
| `innerHTML` | method | `code-only` | — |  |
| `innerText` | method | `step` | `expectText` |  |
| `inputValue` | method | `step` | `expectValue` |  |
| `isChecked` | method | `step` | `expectChecked` |  |
| `isClosed` | method | `code-only` | — |  |
| `isDisabled` | method | `step` | `expectDisabled` |  |
| `isEditable` | method | `step` | `expectEditable` |  |
| `isEnabled` | method | `step` | `expectEnabled` |  |
| `isHidden` | method | `step` | `expectHidden` |  |
| `isVisible` | method | `step` | `expectVisible` |  |
| `keyboard` | property | `code-only` | — |  |
| `localStorage` | property | `code-only` | — |  |
| `locator` | method | `target` | `css` |  |
| `mainFrame` | method | `code-only` | — |  |
| `mouse` | property | `code-only` | — |  |
| `off` | method | `code-only` | — |  |
| `on` | method | `code-only` | — |  |
| `once` | method | `code-only` | — |  |
| `opener` | method | `code-only` | — |  |
| `pageErrors` | method | `code-only` | — |  |
| `pause` | method | `policy-excluded` | — | pause 会挂起会话等待人工恢复，自动化链路里会永久占住 worker，框架禁止使用 |
| `pdf` | method | `step` | `pdf` |  |
| `pickLocator` | method | `cli` | `generate-locator` |  |
| `prependListener` | method | `code-only` | — |  |
| `press` | method | `step` | `press` |  |
| `reload` | method | `step` | `reload` |  |
| `removeAllListeners` | method | `code-only` | — |  |
| `removeListener` | method | `code-only` | — |  |
| `removeLocatorHandler` | method | `code-only` | — |  |
| `request` | property | `code-only` | — |  |
| `requestGC` | method | `code-only` | — |  |
| `requests` | method | `mcp` | `browser_network_requests` |  |
| `route` | method | `step` | `route` |  |
| `routeFromHAR` | method | `code-only` | — |  |
| `routeWebSocket` | method | `code-only` | — |  |
| `screencast` | property | `code-only` | — |  |
| `screenshot` | method | `step` | `screenshot` |  |
| `selectOption` | method | `step` | `select` |  |
| `sessionStorage` | property | `code-only` | — |  |
| `setChecked` | method | `step` | `check` |  |
| `setContent` | method | `code-only` | — |  |
| `setDefaultNavigationTimeout` | method | `runOption` | `timeoutMs` |  |
| `setDefaultTimeout` | method | `runOption` | `timeoutMs` |  |
| `setExtraHTTPHeaders` | method | `runOption` | `use` |  |
| `setInputFiles` | method | `step` | `setInputFiles` |  |
| `setViewportSize` | method | `step` | `setViewport` |  |
| `tap` | method | `code-only` | — |  |
| `textContent` | method | `step` | `expectText` |  |
| `title` | method | `step` | `expectTitle` |  |
| `touchscreen` | property | `code-only` | — |  |
| `type` | method | `step` | `type` |  |
| `uncheck` | method | `step` | `uncheck` |  |
| `unroute` | method | `step` | `unroute` |  |
| `unrouteAll` | method | `step` | `unroute` |  |
| `url` | method | `step` | `expectURL` |  |
| `video` | method | `runOption` | `video` |  |
| `viewportSize` | method | `runOption` | `use` |  |
| `waitForEvent` | method | `code-only` | — |  |
| `waitForFunction` | method | `code-only` | — |  |
| `waitForLoadState` | method | `step` | `waitForLoadState` |  |
| `waitForNavigation` | method | `code-only` | — |  |
| `waitForRequest` | method | `step` | `waitForRequest` |  |
| `waitForResponse` | method | `step` | `waitForResponse` |  |
| `waitForSelector` | method | `step` | `waitFor` |  |
| `waitForTimeout` | method | `step` | `waitForTimeout` |  |
| `waitForURL` | method | `step` | `waitForURL` |  |
| `webmcp` | property | `code-only` | — |  |
| `workers` | method | `code-only` | — |  |

### PageAssertions（5）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `not` | property | `code-only` | — |  |
| `toHaveScreenshot` | method | `step` | `expectScreenshot` |  |
| `toHaveTitle` | method | `step` | `expectTitle` |  |
| `toHaveURL` | method | `step` | `expectURL` |  |
| `toMatchAriaSnapshot` | method | `step` | `expectAriaSnapshot` |  |

### TestArgs（4）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `context` | property | `code-only` | — |  |
| `mount` | property | `code-only` | — |  |
| `page` | property | `code-only` | — |  |
| `request` | property | `code-only` | — |  |

### TestType（17）

| 成员 | 官方形态 | kind | 承载值 | 备注 |
|---|---|---|---|---|
| `abort` | method | `code-only` | — |  |
| `afterAll` | method | `code-only` | — |  |
| `afterEach` | method | `code-only` | — |  |
| `beforeAll` | method | `code-only` | — |  |
| `beforeEach` | method | `code-only` | — |  |
| `describe` | property | `caseConfig` | `serial` |  |
| `expect` | property | `code-only` | — |  |
| `extend` | method | `code-only` | — |  |
| `fail` | property | `caseConfig` | `testStatus` |  |
| `fixme` | method | `caseConfig` | `testStatus` |  |
| `info` | method | `step` | `attach` |  |
| `only` | method | `policy-excluded` | — | 框架生成的 spec 禁止 test.only：CI 以 forbidOnly 拒绝 only 用例，需限定范围请用运行参数 |
| `setTimeout` | method | `runOption` | `timeoutMs` |  |
| `skip` | method | `caseConfig` | `testStatus` |  |
| `slow` | method | `caseConfig` | `testStatus` |  |
| `step` | property | `step` | `semantic` |  |
| `use` | method | `caseConfig` | `use` |  |

### PlaywrightTestConfig（39）

| 配置键 | kind | 承载值 | 备注 |
|---|---|---|---|
| `build` | `runOption` | `build` |  |
| `captureGitInfo` | `runOption` | `captureGitInfo` |  |
| `expect` | `runOption` | `expect` |  |
| `failOnFlakyTests` | `runOption` | `failOnFlaky` |  |
| `forbidOnly` | `runOption` | `forbidOnly` |  |
| `fullyParallel` | `runOption` | `fullyParallel` |  |
| `globalSetup` | `policy-excluded` | — | 框架用 setup 项目承载登录态，不允许任意全局脚本进入编排层 |
| `globalTeardown` | `policy-excluded` | — | 全局钩子不开放：必须在框架的登录态与产物门禁内收尾 |
| `globalTimeout` | `runOption` | `globalTimeout` |  |
| `grep` | `runOption` | `grep` |  |
| `grepInvert` | `runOption` | `grepInvert` |  |
| `ignoreSnapshots` | `runOption` | `ignoreSnapshots` |  |
| `maxFailures` | `runOption` | `maxFailures` |  |
| `metadata` | `runOption` | `metadata` |  |
| `name` | `runOption` | `name` |  |
| `outputDir` | `runOption` | `outputDir` |  |
| `preserveOutput` | `runOption` | `preserveOutput` |  |
| `projects` | `policy-excluded` | — | 框架只生成单项目配置（一个用例一个 spec 文件），多项目语义由运行参数表达 |
| `quiet` | `runOption` | `quiet` |  |
| `repeatEach` | `runOption` | `repeatEach` |  |
| `reportSlowTests` | `runOption` | `reportSlowTests` |  |
| `reporter` | `runOption` | `reporter` |  |
| `respectGitIgnore` | `runOption` | `respectGitIgnore` |  |
| `retries` | `runOption` | `retries` |  |
| `retryStrategy` | `runOption` | `retryStrategy` |  |
| `shard` | `runOption` | `shard` |  |
| `snapshotDir` | `runOption` | `snapshotDir` |  |
| `snapshotPathTemplate` | `runOption` | `snapshotPathTemplate` |  |
| `tag` | `caseConfig` | `tags` |  |
| `testDir` | `runOption` | `testDir` |  |
| `testIgnore` | `runOption` | `testIgnore` |  |
| `testMatch` | `runOption` | `testMatch` |  |
| `timeout` | `runOption` | `timeoutMs` |  |
| `tsconfig` | `runOption` | `tsconfig` |  |
| `updateSnapshots` | `runOption` | `updateSnapshots` |  |
| `updateSourceMethod` | `runOption` | `updateSourceMethod` |  |
| `use` | `runOption` | `use` |  |
| `webServer` | `policy-excluded` | — | 被测系统的服务生命周期由用户/环境负责，框架不代管 webServer 启动 |
| `workers` | `runOption` | `workers` |  |

## 6. 明确排除（policy-excluded，6）

| 类.成员 | 原因 |
|---|---|
| `Page.pause` | pause 会挂起会话等待人工恢复，自动化链路里会永久占住 worker，框架禁止使用 |
| `TestType.only` | 框架生成的 spec 禁止 test.only：CI 以 forbidOnly 拒绝 only 用例，需限定范围请用运行参数 |
| `PlaywrightTestConfig.globalSetup` | 框架用 setup 项目承载登录态，不允许任意全局脚本进入编排层 |
| `PlaywrightTestConfig.globalTeardown` | 全局钩子不开放：必须在框架的登录态与产物门禁内收尾 |
| `PlaywrightTestConfig.projects` | 框架只生成单项目配置（一个用例一个 spec 文件），多项目语义由运行参数表达 |
| `PlaywrightTestConfig.webServer` | 被测系统的服务生命周期由用户/环境负责，框架不代管 webServer 启动 |
