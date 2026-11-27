# P0 事实校验：setup 依赖 / 报告口径 / CDP 抓取 / 路由 body 限额

- 任务：t1（T1-spike），只读验证，不改产品代码。
- 工作目录：`C:\dsh-workspace\branch1`
- 实测环境：Windows 10.0.26200，Node **v24.22.1**，官方 `@playwright/test` **1.65.0**（`node node_modules/@playwright/test/cli.js --version` → `Version 1.65.0`）
- 临时工程：`%TEMP%\pw-auth-spike`（跑完已删除；本文是该目录唯一需要长期保留的产物）
- 被测对象：`pw-auto-framework` 既有实现（`packages/automation/src/runner/*`、`apps/api/src/http/*`）与官方行为，**未修改任何产品代码 / 既有断言**

---

## 1. 结论表

| # | 待验证问题 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | `test --project=pw-auto` 时 setup 依赖项目是否必然先跑 | **是，必然先跑**；只有显式加 `--no-deps` 才跳过；`default:false` 不影响“被依赖时照跑” | 2 tests（setup → pw-auto）；加 `--no-deps` → 1 test |
| 2 | setup 失败时依赖项目用例在 JSON 报告里的 status / projectName | **用例仍在报告里**：`projectName:"pw-auto"、status:"skipped"、expectedStatus:"passed"、results:[]、spec.ok:true`；同时 `stats.skipped=1、stats.unexpected=1`、`errors:[]`、进程退出码 1 | 见 §3.2 原始 JSON 摘要 |
| 3 | `default:false` 项目被其它项目 `dependencies` 引用时是否照常运行 | **照常运行**；不被引用时不跑（隔离语义成立），`--project=solo` 仍能单独选中 | RUN F/G/H，见 §3.3 |
| 4 | `chromium.connectOverCDP()` 后 `contexts()[0].storageState({path, indexedDB:true})` 是否含 cookies/origins/indexedDB | **是**：`{cookies, origins:[{origin,localStorage,indexedDB}]}`；不加 `indexedDB:true` 时无 `indexedDB` 键 | 见 §3.4（含 indexedDB 结构原文） |
| 5 | 全局 `use.storageState` 是否作用于 setup 项目 | **会作用于 setup 项目**（cookie 被注入 setup 的 context）→ 注入**必须放项目级** | 全局：setup 见到 `globalCookie`；项目级：setup 见 `[]`、pw-auto 见 `["globalCookie"]` |
| 6 | `bodyLimitBytes` 的注入点 / 路由级上限改法 | 唯一注入点 `app.ts:147` → `createRequestContext()`；限额在 `rawBody()` 首次读取时懒加载生效，**没有别的服务端限额**；路由级上限改 `router.ts` + `app.ts`，`body.ts` 不用动 | 1 MiB 下 2 MiB 请求 413；路由级 5 MiB 下 2 MiB 200、6 MiB 413（§3.6） |
| 7 | 官方 `playwright cli state-save` 的落盘文件名与 `--json` 输出结构 | 默认落盘 `<cwd>/.playwright-cli/storage-state-<ts>.json`；`--json` 只给 `{"result":"- [Storage state](<path>)"}`（**markdown 链接字符串，无结构化 path 字段**，Windows 下是反斜杠相对路径）；内容仅 cookies + localStorage，**不含 indexedDB** | 见 §3.7 |

---

## 2. 复现方式（摘要）

临时工程（`%TEMP%\pw-auth-spike`）结构：

~~~text
playwright.config.cjs            # setup + pw-auto，全局 use.storageState
playwright.config.project.cjs    # setup + pw-auto，仅 pw-auto 项目级 storageState
playwright.config.isolation.cjs  # 追加 solo(default:false)，验证 default 隔离
playwright.config.missing-state.cjs
tests/global.setup.js  tests/main.spec.js  tests/solo.spec.js
state.global.json                # 只含一条 domain=.spike.test 的 cookie
cdp-capture.cjs  body-limit-spike.mjs  serve.cjs
~~~

运行方式（临时目录内，`NODE_PATH` 指向仓库 node_modules，保证 `require('@playwright/test')` 可解析）：

~~~bash
NODE_PATH=C:/dsh-workspace/branch1/pw-auto-framework/node_modules \
  node C:/dsh-workspace/branch1/pw-auto-framework/node_modules/@playwright/test/cli.js \
  test -c playwright.config.isolation.cjs [--project=...] [--no-deps]
~~~

---

## 3. 逐项实测记录

### 3.1 项 1：setup 依赖项目必然先运行

配置（`default:false` + `dependencies:['setup']`）：

~~~js
projects: [
  { name: 'setup',   testMatch: 'global.setup.js', default: false },
  { name: 'pw-auto', dependencies: ['setup'], testMatch: 'main.spec.js' },
]
~~~

命令与原始输出：

~~~text
$ node <cli.js> test -c playwright.config.cjs --project=pw-auto
Running 2 tests using 1 worker
  ok 1 [setup] › tests\global.setup.js:6:1 › setup login (65ms)
  ok 2 [pw-auto] › tests\main.spec.js:6:1 › main case A (75ms)
  2 passed (1.5s)

$ node <cli.js> test -c playwright.config.cjs --project=pw-auto --no-deps
Running 1 test using 1 worker
  ok 1 [pw-auto] › tests\main.spec.js:6:1 › main case A (69ms)
  1 passed (750ms)
~~~

- `--project=pw-auto` **不会**把依赖挡掉；`--no-deps` 才会（官方帮助原文：`--no-deps  Do not run project dependencies`）。
- 顺序由依赖保证：setup 先跑完（`out/setup-seen.json` 时间戳 1795668329330 早于 `out/main-seen.json` 的 1795668330092）。

### 3.2 项 2：setup 失败时依赖项目的报告口径

命令（`SPIKE_FAIL_SETUP=1` 让 setup 抛错）：

~~~text
$ SPIKE_FAIL_SETUP=1 node <cli.js> test -c playwright.config.isolation.cjs --project=pw-auto
Running 2 tests using 1 worker
  x  1 [setup] › tests\global.setup.js:6:1 › setup login (62ms)
    Error: spike: setup failed on purpose
  1 failed
    [setup] › tests\global.setup.js:6:1 › setup login
  1 did not run
EXIT_CODE=1
~~~

`reports/report.json` 摘要（只列差异字段）：

~~~json
{
  "stats": { "expected": 0, "skipped": 1, "unexpected": 1, "flaky": 0 },
  "errors": [],
  "setup|setup login": {
    "status": "unexpected", "expectedStatus": "passed", "results": 1,
    "err": "Error: spike: setup failed on purpose"
  },
  "pw-auto|main case A": {
    "status": "skipped", "expectedStatus": "passed", "results": 0
  }
}
~~~

补充事实（同一份报告的结构化观察）：

- 依赖项目用例**没有缺失**，仍在 `suites[].specs[].tests[]` 里，`projectName:"pw-auto"`。
- 它对应 `spec.ok === true`（官方不把 skipped 当失败）——**任何用 `spec.ok` 判绿的逻辑都会误判**。
- `results` 为空数组（没有任何 attempt），`stats.duration` 只含 setup 的耗时。
- 顶层 `errors` 为空：失败原因只在 setup 那条 test 的 `results[0].error.message` 里。
- 进程退出码 1；官方 stdout 记为 “1 failed / 1 did not run”。

### 3.3 项 3：`default:false` 项目被依赖引用照常运行

配置：在项 1 两个项目之外再挂一个**无人依赖**的 `solo`（`default:false`）。

~~~js
projects: [
  { name: 'setup',   testMatch: 'global.setup.js', default: false },
  { name: 'pw-auto', dependencies: ['setup'], testMatch: 'main.spec.js' },
  { name: 'solo',    testMatch: 'solo.spec.js', default: false },
]
~~~

~~~text
$ # RUN F：不加任何过滤
Running 2 tests using 1 worker
  ok 1 [setup] › tests\global.setup.js:6:1 › setup login (55ms)
  ok 2 [pw-auto] › tests\main.spec.js:6:1 › main case A (64ms)
  2 passed (1.5s)          # ← solo 没跑（default:false 生效）

$ # RUN G：--project=solo
Running 1 test using 1 worker
  ok 1 [solo] › tests\solo.spec.js:2:1 › solo case (2ms)
  1 passed (625ms)

$ # RUN H：--project=setup（只选上游）
Running 1 test using 1 worker
  ok 1 [setup] › tests\global.setup.js:6:1 › setup login (57ms)
  1 passed (767ms)         # ← 依赖单向：选 setup 不会连带跑 pw-auto
~~~

- `default:false` 的语义**只是“默认不被选中”**，与“能否作为依赖运行”无关。
- 官方类型定义确认该字段存在：`playwright/types/test.d.ts:173  default?: boolean`，注释写明 “Now `npx playwright test` only runs `chromium`, while `npx playwright test --project=slow` runs `slow`”。
- RUN H 正是 `runAuthSetup()（只跑 --project=setup）` 需要的语义：不会连带触发被测项目。

### 3.4 项 4：connectOverCDP + storageState({indexedDB:true})

脚本 `cdp-capture.cjs`：起一个本地 HTTP 页面（写 `document.cookie`、`localStorage`、IndexedDB `spike-db/kv`），用官方 `chromium.executablePath()` 拉起带 `--remote-debugging-port=9333 --user-data-dir=<临时>` 的浏览器，再 `connectOverCDP`。

原始输出：

~~~text
chromium-from: playwright
chromium-exe: C:\Users\chengyx\AppData\Local\ms-playwright\chromium-1254\chrome-win64\chrome.exe
cdp-version: {"Browser":"Chrome/158.0.8127.18","webSocketDebuggerUrl":"string"}
browser-contexts: 1 isPersistent: true
context-cookies: ["cdpCookie"]
STATE-with-idb topKeys: [ 'cookies', 'origins' ]
STATE-with-idb cookies: [{"name":"cdpCookie","domain":"127.0.0.1","path":"/"}]
STATE-with-idb origins: [{"origin":"http://127.0.0.1:4173","keys":["origin","localStorage","indexedDB"],"ls":["lsKey"],"idbType":"object"}]
STATE-with-idb indexedDB: [{"name":"spike-db","version":1,"stores":[{"name":"kv","autoIncrement":false,"records":[{"key":"idbKey","value":"idbVal"}],"indexes":[]}]}]
STATE-with-idb bytes: 813
STATE-no-idb topKeys: [ 'cookies', 'origins' ] origins[0].keys: [ 'origin', 'localStorage' ] bytes: 402
~~~

- `browser.contexts()` 长度 1，就是持久化 context（CDP 连接下拿到的是唯一默认 context），`contexts()[0].storageState({path,indexedDB:true})` 可用。
- `indexedDB` 段结构：`[{name, version, stores:[{name, autoIncrement, records:[{key,value}], indexes:[]}]}]`（同源多库时为数组）。
- 不带 `indexedDB:true`：`origins[0]` 只有 `origin` / `localStorage`（813 B → 402 B 的差异即 IndexedDB）。
- `--headless=new` 也能开 CDP 端口，抓取不要求有头浏览器。

### 3.5 项 5：全局 `use.storageState` 会作用到 setup 项目

`state.global.json` 里只有一条 `domain=.spike.test name=globalCookie`，两个 spec 都只做 `context.cookies()`（不导航）。

| 配置形态 | setup 项目看到的 cookie | pw-auto 项目看到的 cookie |
|---|---|---|
| 全局 `use.storageState` | `["globalCookie"]` ← **泄漏** | `["globalCookie"]` |
| 仅 pw-auto 项目级 `use.storageState` | `[]` | `["globalCookie"]` |

~~~json
// 全局形态：out/setup-seen.json
{"at":1795668329330,"project":"setup","cookieNames":["globalCookie"]}
// 项目级形态：out/setup-seen.json / out/main-seen.json
{"at":1795668350618,"project":"setup","cookieNames":[]}
[{"at":1795668351349,"project":"pw-auto","cookieNames":["globalCookie"], ...}]
~~~

**结论：v4 要求“storageState 只挂 pw-auto 项目级、不得进全局 `use`”是硬约束，不是风格偏好。** 否则 setup 预登录会带着上一次的存档跑，登录配方可能被“已有 cookie”直接短路，自愈逻辑失真。

**额外实测（同项衍生，直接影响 setup 策略）**：项目级 `use.storageState` 指向一个**不存在**的文件时：

~~~text
$ node <cli.js> test -c playwright.config.missing-state.cjs
  ok 1 [setup] › global.setup.js › setup login (96ms)
  x  2 [pw-auto] › main.spec.js › main case A (11ms)
    Error: Error reading storage state from C:\...\missing\never-written.json:
    ENOENT: no such file or directory, open 'C:\...\missing\never-written.json'
  1 failed / 1 passed
report: setup|setup login      → status="expected"
        pw-auto|main case A    → status="unexpected", err=上面那段 ENOENT 原文
~~~

→ Playwright 在 **context 创建时**才校验存档文件；缺失时报**英文原始 ENOENT 并带绝对路径**，且该错误会进入 run item 的 `error.message`（落库、经 API 返回）。setup 策略下必须先由 setup 写盘（依赖顺序能保证），并对这种错误做**错误码映射 + 路径脱敏**。

### 3.6 项 6：`bodyLimitBytes` 注入点与路由级上限改法

代码事实（只读核对，行号为当前分支）：

| 位置 | 现状 |
|---|---|
| `apps/api/src/config.ts:14` | `export const BODY_LIMIT_BYTES = 1024 * 1024;` |
| `apps/api/src/config.ts:128` | `bodyLimitBytes: BODY_LIMIT_BYTES`（`AppConfig` 字段见 `:35`） |
| `apps/api/src/app.ts:147` | **唯一注入点**：`createRequestContext({ ... bodyLimitBytes: config.bodyLimitBytes })`，所有路由共用 |
| `apps/api/src/http/router.ts:57` | `RequestContextOptions.bodyLimitBytes` |
| `apps/api/src/http/router.ts:64-69` | `rawBody()` 懒加载：首次读取时才 `readRawBody(req, options.bodyLimitBytes)`，结果缓存 |
| `apps/api/src/http/body.ts:8-31` | 限额实现：`content-length` 预检 + 流式累计超限，均抛 `PAYLOAD_TOO_LARGE` |
| `apps/api/src/routes/meta.ts:46` | 对外上报 `limits.bodyLimitBytes: BODY_LIMIT_BYTES` |

没有第二处限额（`createServer` 未设请求体上限；`tryServeStatic` 不读请求体）。

**可行性实测**（临时脚本 `body-limit-spike.mjs` 直接 import 真实的 `http/router.ts` + `http/respond.ts`，不改产品代码，用“命中路由决定限额”的方式驱动）：

~~~text
CASE1 cases 2MiB          -> 413 {"error":{"code":"PAYLOAD_TOO_LARGE","message":"请求体超过上限 1024 KiB"}}
CASE2 auth/profiles 2MiB  -> 200 {"data":{"route":"auth-profiles","bytes":2097142}}
CASE3 cases 0.5MiB        -> 200
CASE4 auth/profiles 6MiB  -> 413 {"error":{"code":"PAYLOAD_TOO_LARGE","message":"请求体超过上限 5120 KiB"}}
~~~

**结论：路由级上限只需改“限额的选择”，不需要动 `body.ts` 的读取逻辑。** 两种改法（推荐 A）：

- **A（推荐，声明式）**：`Router.add()` 增可选 `{ bodyLimitBytes }`，`RouteEntry` 存起来，`resolve()` 的 `{type:'match'}` 结果带上它；`app.ts:147` 改为 `bodyLimitBytes: resolution.bodyLimitBytes ?? config.bodyLimitBytes`。上传路由注册处写 `AUTH_LIMITS.maxBytes`（t2 新增，5 MiB），一处可审计。
- **B（命令式，最省改动）**：`RequestContext` 增 `setBodyLimit(bytes)`，`createRequestContext` 内把 `options.bodyLimitBytes` 换成可变 `let limitBytes`；仅允许在首次 `rawBody()` 之前调用（已开始读取则抛 `AppError('INTERNAL_ERROR', ...)`，避免半读歧义）。上传路由 handler 首行 `ctx.setBodyLimit(AUTH_LIMITS.maxBytes)`。

零回归红线（已锁定具体断言，**不得改这些测试**）：

- `tests/e2e/specs/a0-meta.spec.ts:57`：`expect(meta.limits['bodyLimitBytes']).toBe(1024*1024)` → 全局常量与 meta 上报**保持 1 MiB**。
- `apps/api/src/__tests__/health-meta.test.ts:131-137`：`POST /api/v1/cases` 超 1 MiB → 413。
- `tests/e2e/specs/a10-security.spec.ts:95-100`：`POST /api/v1/cases` 2 MiB → 413 `PAYLOAD_TOO_LARGE`。
- 三条断言打的都是 `/api/v1/cases`，所以**只给登录态上传路由放宽**即可全绿；无测试断言“1024 KiB”这段文案，但前端 `apps/web/src/lib/labels.ts:150` 的固定文案“请求体超过 1 MiB 上限”对上传路由会不准确，建议 t6 改成中性措辞。

### 3.7 项 7：官方 `playwright cli state-save` 的落盘与 `--json` 结构

入口：官方 `@playwright/test/cli.js` 自带 `cli` 子命令（仓库内**没有** `playwright-cli` 可执行文件，`node_modules/.bin` 只有 `playwright`；只能 `node <cli.js> cli <cmd>`）。

~~~text
$ node <cli.js> cli -s=spike open http://127.0.0.1:4188 --json
{ "session": "spike", "pid": 17048, "result": { "snapshot": { "file": ".playwright-cli\\page-....yml" } } }

$ node <cli.js> cli -s=spike state-save            # 省略文件名（文本输出）
### Result
- [Storage state](.playwright-cli\storage-state-2026-11-26T04-46-56-618Z.json)
### Ran Playwright code
await page.context().storageState({ path: '.playwright-cli\\storage-state-2026-11-26T04-46-56-618Z.json' });

$ node <cli.js> cli -s=spike2 state-save --json     # 省略文件名 + --json
{
  "result": "- [Storage state](.playwright-cli\\storage-state-2026-11-26T04-47-16-520Z.json)"
}

$ node <cli.js> cli -s=spike2 state-save --raw      # --raw：去掉 JSON 外壳
- [Storage state](.playwright-cli\storage-state-2026-11-26T04-47-18-507Z.json)

$ node <cli.js> cli -s=spike2 state-save raw-state.json --json
{ "result": "- [Storage state](./raw-state.json)" }
~~~

落盘文件：

- 目录：**相对当前工作目录**的 `.playwright-cli/`（不是 home；`~/.playwright-cli` 不存在）。
- 默认文件名：`storage-state-<YYYY-MM-DDTHH-MM-SS-mmmZ>.json`（时间戳里的 `:` 与 `.` 全部替换成 `-`）。
- 指定文件名时按给定路径落盘（`raw-state.json` 落在 cwd，408 B）。
- 内容口径（实测）：

~~~json
storage-state-...json  bytes 408  topKeys ['cookies','origins']
  cookies: [{"name":"cliCookie","domain":"127.0.0.1", ...}]
  origins: [{"origin":"http://127.0.0.1:4188","keys":["origin","localStorage"]}]
~~~

→ **CLI `state-save` 拿不到 IndexedDB**：`state-save --help` 没有 `indexedDB` 选项，落盘内容只含 cookies + localStorage（页面里写的 `cli-db/kv` 未出现）。要 IndexedDB 只能走 CDP（项 4 已证可行）或 MCP 的 storage-state 工具（本次未覆盖，见 §5）。

→ `--json` 的输出**没有结构化路径字段**，只有一个 markdown 链接字符串；Windows 下是反斜杠相对路径。编排侧（t5）应**自己传明确的输出文件名**并自行解析路径，最多用这条字符串做交叉校验，**不得**只依赖它定位文件。

---

## 4. 与方案 v4 不符 / 需要修订的地方

> 说明：v4 原文不在本仓库内；下面按任务清单条目（t4 / t5 / t10 中的具体表述）定位，给出“现状 vs v4 表述 vs 需要的修订”。

### 4.1 【需改 t4 “jsonReport.ts” 条】“依赖项目失败不得映射为 skipped 通过”不够，实际口径更刁

v4 表述：`projectName==='setup' 的 test 不计入 items/stats；依赖项目失败不得映射为 skipped 通过`。

实测：依赖项目用例是 `status:"skipped"、results:[]、spec.ok:true`，且 `report.stats.expected/skipped` 里已经算进了 setup 那条 test。因此仅“不映射为 skipped 通过”会漏三件事：

1. **不能沿用官方 `stats`**：过滤掉 setup 后必须**用过滤后的 items 重算** `expected/unexpected/flaky/skipped`，否则 setup 那条会虚增 `expected`（本次 `stats.expected=0` 只是因为 setup 恰好失败）。
2. **必须识别 `spec.ok===true` 的陷阱**：官方对 skipped 的 spec 给 `ok:true`，任何 `ok` 汇总都会误判为通过。
3. **skipped 要归因，不要只“不当通过”**：setup 失败时，依赖项目的 item 应映射为 `unexpected/failed + AUTH_SETUP_FAILED`；若只标 `skipped`，run 详情页会显示“跳过”，与 `AUTH_SETUP_FAILED` 的对外语义冲突。

另外 `parsed.items.length === 0 → ENGINE_ERROR('拒绝伪造通过')`（`testRunner.ts:579-605`）在“setup 失败 + 过滤掉 setup”时会抢先命中，必须**先映射 `AUTH_SETUP_FAILED`、再进 0 项守卫**。

### 4.2 【需改 t4 “runner/config.ts setup 项目”条 + t5 setup 编排】依赖方向与项目名耦合

- `{ name:'setup', default:false, testMatch:/\.setup\.ts$/ }` 本身可用（项 3 实测），**但**：`dependencies` 只能写在 `pw-auto` 项目上，且项目名固定 `pw-auto`（`PLAYWRIGHT_PROJECT_NAME`）。
- 若将来按系统生成多个 setup 项目（`setup-a` / `setup-b`）并全部挂到 `pw-auto.dependencies`，`--project=pw-auto` 会让**所有** setup 项目都跑（每次 run 登录 N 次）。因此 t4 / t5 必须采用**“一次 run 只生成一个 setup 项目”**的形态（v4 现有描述即如此，落地时别扩散）。
- `runAuthSetup() 只跑 --project=setup` 的语义已实测安全（项 3 RUN H：不会连带跑 pw-auto）。

### 4.3 【需改 t5 “抓取（MCP attach / CLI state-save 编排）”条】CLI `state-save` 不支持 IndexedDB，且 `--json` 无结构化路径

- v4 的 capture 能力矩阵若承诺 `hasIndexedDB`，则 **CLI 路径必须标注“仅 cookies + localStorage”**；IndexedDB 只走 CDP（项 4 已证可行）或 MCP（待补测，§5）。
- `--json` 返回的是 markdown 字符串（`{"result":"- [Storage state](.playwright-cli\\...json)"}`），**没有 path 字段**；编排必须自己给文件名、自己算绝对路径，不能依赖返回值定位文件。
- 默认落盘目录是 **cwd 的 `.playwright-cli/`**（不是 home）：API 侧编排要把 CLI 的 cwd 指到受控工作目录，并把该目录纳入 `PW_AUTH_CAPTURE_TTL_MS` 的清理范围。

### 4.4 【需补 t4 / t5】项目级 `storageState` 的“文件缺失”是英文原始错误 + 绝对路径泄漏

项 5 衍生实测：存档文件不存在时，用例直接失败在 context 创建阶段，错误原文是 `Error reading storage state from C:\...\...json: ENOENT ...`。

→ 需要在 `jsonReport.ts` / `testRunner.ts` 增加映射（识别 `Error reading storage state` 前缀）：

- state 模式 → `AUTH_PROFILE_UNAVAILABLE`
- setup 模式 → `AUTH_SETUP_FAILED`

并把错误文本里的绝对路径抹掉再入库 / 出 API（v4 t5 已要求“任何响应禁止出现绝对路径”，但当前实现会把这条原文透传）。v4 现有条目只写了“state 模式运行前预检”，**没有覆盖 setup 模式“setup 假成功但没写盘”的这条路径**，需要补。

### 4.5 【与 v4 一致，仅记录加固点】全局 `use.storageState` 会污染 setup

v4 表述（t4）：`state（storageState 挂到 pw-auto 项目的 use，不进全局 use）` —— **实测支持，照做即可**；本文只是把它从“风格”升级为“硬约束”，并给出可复现的反例（§3.5 表格与原始 JSON）。

### 4.6 【需改 t5 “上传路由放宽 body 到 5MiB”条的实现位置】按 §3.6 的 A / B 两种改法落地

v4 表述（t5）：`上传路由放宽 body 到 5MiB（按 T1 结论改 http 层，全局仍 1MiB）` —— 修正为：**不需要改 `http/body.ts`**，只改 `http/router.ts`（可选路由级限额）+ `app.ts:147`（按命中路由取限额）；`config.BODY_LIMIT_BYTES` / `meta.limits.bodyLimitBytes` 保持 1 MiB；5 MiB 常量放 `@pw-auto/contracts` 的 `AUTH_LIMITS.maxBytes`（t2）作为单一事实来源；错误码仍是 `PAYLOAD_TOO_LARGE` / 413，文案随生效限额变化（无测试断言文案）。

---

## 5. 本次未覆盖 / 建议补测（不要当作已验证）

1. **真实用户 Chrome 默认 profile + `--remote-debugging-port`**：本次只用临时 `--user-data-dir`（不碰用户会话）。上游 Chromium 对“默认 profile 目录 + 远调端口”有限制，v4 的“本机浏览器自动刷新”若依赖直连用户已开 Chrome，**上线前必须单独实测**（风险点：端口不监听 / 需先关浏览器 / 需专用 profile）。建议 t4 / t5 实现前补一次手工实测并把结论补进本文。
2. **MCP `browser_storage_state` / `browser_set_storage_state` 是否带 IndexedDB**：需真实 MCP 会话，本次未跑。
3. **扩展（extension）抓取路径**：未覆盖。
4. **多 setup 项目并存的登录次数**：只做了单 setup 项目实测；建议 t4 用配置快照单测锁定“一次 run 只生成一个 setup 项目”。
5. **`sessionStorage`**：官方 `storageState` 不支持，本次未测（与 v4 已知限制一致）。

---

## 6. 清理

`%TEMP%\pw-auth-spike`（配置、spec、报告、CDP profile、抓取脚本）在本次收尾时整目录删除；仓库内除本文件外无任何改动（该目录不是 git 工作树，用“只写 docs/research”自证）。
