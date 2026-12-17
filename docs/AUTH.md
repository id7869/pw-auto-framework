# 登录态（AUTH）：被测系统、登录配方与自愈

> 一句话：**登录态按「被测系统」继承**；存档（storageState）只注入到业务项目的 `use`，预登录（setup）是一次独立的官方 `--project=setup` 跑批；失败一律给机器可读的 `AUTH_*` 错误码，绝不出现「全 skip 通过」。

**本文是实现口径的唯一来源**：与 `apps/api/src/routes/systems.ts`、`apps/api/src/routes/auth.ts`、`apps/api/src/services/auth.ts`、`packages/automation/src/auth/*` 保持一致。
实测依据见 [docs/research/auth-spike.md](research/auth-spike.md)（P0 事实校验：setup 依赖口径、报告口径、CDP 抓取、路由 body 限额）。

---

## 0. 未实现项（先看这张表，避免误期待）

| 项 | 现状 | 表现 / 依据 |
|---|---|---|
| **MCP 抓取** | ❌ **未实现** | `POST /api/v1/auth/profiles/capture` 传 `method:"mcp"` 返回 **403 `CAPABILITY_DISABLED`**；`GET /api/v1/meta` 的 `capabilities.auth.capture.mcp = false` |
| **浏览器扩展抓取（extension）** | ❌ **未接** | 仅 `cdp` 通道可用；合同里的 `localSource:"extension"` 目前只是可存储的枚举值，不改变抓取实现 |
| **手动刷新 setup 策略** | ❌ 不支持 | `POST /systems/:id/auth/refresh` 仅对 `local-browser` 生效，否则 403；`setup` 由**每次运行时自动重跑** |
| **sessionStorage 承载 token 的站点** | ✅ 支持（v5 侧路种子） | `setup` / `local-browser` 采集 sessionStorage 侧路种子（sidecar：`<statePath 去 .json>.session.json`），业务 spec 编译期自动注入 `context.addInitScript`；**`cli` 通道不产 sidecar**（官方 `state-save` 无 sessionStorage）；详见 §13 |
| **`PW_AUTH_EXPIRY_POLICY`** | ✅ 已生效 | `block`（默认）：过期即 422 `AUTH_PROFILE_EXPIRED`；`warn`：预检**放行**并在 run 的 `diagnostics.warnings` 写一条中文警告 |
| **跨进程 profile 独占锁** | ⚠️ 仅进程内串行 | 并发运行共享同一存档文件（只读，安全）；同一档案的刷新在**进程内**串行，并用「临时文件 + rename」**原子原地覆盖**（不再新建档案）；多进程同时刷新同一档案仍无文件锁 |

---

## 1. 官方能力矩阵（抓取通道 × 能力）

| 通道 | 覆盖内容 | IndexedDB | 状态 | 依据 |
|---|---|---|---|---|
| 手工上传（`upload`） | 调用方给的 storageState 文件 | 文件里有就有 | ✅ 已支持 | `POST /api/v1/auth/profiles`（上限 5 MiB） |
| 本机浏览器 CDP（`cdp`） | cookies + localStorage + IndexedDB | ✅ 可带 | ✅ 已支持 | P0 §3.4：`connectOverCDP` → `contexts()[0].storageState({path,indexedDB:true})` |
| 官方 CLI `state-save`（`cli`） | cookies + localStorage | ❌ 恒 false | ✅ 已支持（走 CLI 白名单子进程） | P0 §3.7：`state-save` 无 `indexedDB` 选项，落盘只有 cookies/localStorage |
| 官方 MCP（`mcp`） | — | — | ❌ 未实现（403） | 见 §0 |

> `hasIndexedDB` 不是随手写的布尔值：抓取侧用 `authSourceAllowsIndexedDB(source)` 夹紧——`cli` / `mcp` 恒为 false。

---

## 2. 数据模型与继承

| 资源 | 说明 | 关键字段 |
|---|---|---|
| `systems` | 被测系统（登录态归属单元） | `id / name / baseUrl / domains[] / enabled` |
| `auth_profiles` | 登录态档案（**只存元数据**，内容在 `<dataDir>/auth-profiles/<id>.json`） | `id / name / source / savedAt / expiresAt / sizeBytes / sha256 / domains / origins / hasIndexedDB` |
| `auth_settings` | 系统级策略（一系统一行） | `strategy / profileId / loginCaseId / localSource / allowLocalBrowser / autoRefresh / verifyUrl / enabled` |

**用例归属与继承优先级**（`services/auth.ts` 的 `planForCase`，逐用例解析）：

1. `case.authMode = "none"` → **不注入**（公开页面用例）；
2. `case.authProfileId` 指定了档案 → **用该档案**；
3. 否则按**用例所属系统**的设置：`case.systemId` 显式指定优先；未指定时取**首个 goto 的 host** 与启用系统的 `domains` 匹配（0 命中 → 不注入；**多命中 → 422 `SYSTEM_AMBIGUOUS`**，必须在用例上显式指定）。

未归属任何系统的旧用例：**行为与 v3 完全一致**（不注入、不加参数），由 A19-0 用例锁定。

---

## 3. 三策略

| 策略 | 运行期行为 | 适用 |
|---|---|---|
| `local-browser` | 把绑定档案作为**项目级** `use.storageState` 注入业务项目 `pw-auto`（全局 `use` 绝不写：P0 §3.5 实测全局会注入 setup 项目造成 cookie 泄漏） | 有可复用登录态、希望「过期自动刷新」 |
| `setup` | 运行前对每个系统**串行**跑一次独立预登录：写 `auth.setup.ts` + 独立 `auth-setup.config.ts` → `node <cli> test --config <cfg> --project setup`；成功后业务用例全部走 state 模式 | 登录有验证码/一次性 token、或存档易过期 |
| `none` | 不注入 | 纯公开页面 |

**为什么 setup 不是「项目依赖」**：业务 config 不含 setup 项目、不使用 `dependencies`（P0 §4.2：依赖形态下 `--project=pw-auto` 会拉起所有 setup 项目，多系统会登录 N 次）。setup 成功后产物落到 `<dataDir>/auth-profiles/setup-<systemId>.json`，同一次 run 内按系统缓存，不重复登录。

---

## 4. 端点清单（与路由实现逐条对应）

| 方法/路径 | 说明 |
|---|---|
| `GET /api/v1/systems` | 列表（`limit/cursor/q/enabled`） |
| `POST /api/v1/systems` | `{name, baseUrl, domains?, enabled?}` → 201 |
| `GET/PATCH/DELETE /api/v1/systems/{systemId}` | 详情 / 更新 / 软删除（204） |
| `GET /api/v1/systems/{systemId}/auth` | 返回系统级策略（未配置时返回 `strategy:"none"` 的默认视图） |
| `PUT /api/v1/systems/{systemId}/auth` | `{strategy, profileId?, loginCaseId?, localSource?, allowLocalBrowser?, autoRefresh?, verifyUrl?, enabled?}` |
| `POST /api/v1/systems/{systemId}/auth/refresh` | 仅 `local-browser`：从本机浏览器重抓并**原地覆盖**同一档案（id/relPath 不变，更新 sha256/savedAt/过期时间/sizeBytes/域名/origins/hasIndexedDB，档案总数不增长） |
| `POST /api/v1/systems/{systemId}/auth/verify` | 校验系统绑定档案是否仍有效（未绑定返回 `status:"missing"`） |
| `GET /api/v1/auth/profiles` | 档案列表（分页，只回元数据） |
| `POST /api/v1/auth/profiles` | 上传 `{name, storageState, verifyUrl?}`（**唯一放宽到 5 MiB 的路由**，其余仍 1 MiB） |
| `POST /api/v1/auth/profiles/capture` | 抓取 `{name, method:"cdp"|"cli"|"mcp", endpoint?, localSource?, verifyUrl?, indexedDB?}` |
| `GET/DELETE /api/v1/auth/profiles/{profileId}` | 详情 / 删除（被运行占用 → 409 `AUTH_PROFILE_IN_USE`） |
| `POST /api/v1/auth/profiles/{profileId}/verify` | 用 `verifyUrl` 判定是否被重定向到登录页 |
| `GET /api/v1/auth/status?systemId=` | 状态视图（UI 徽标 / Healer 门禁共用） |

**用例与运行相关字段**：`POST/PATCH /cases` 可带 `systemId / authMode("inherit"|"none") / authProfileId`；`POST /runs` 的 `options.authProfileId` 可强制指定本次运行的档案（缺省 null = 按继承解析）。

---

## 5. 环境变量

| 变量 | 默认 | 作用 |
|---|---|---|
| `PW_AUTH_ALLOW_LOCAL_BROWSER` | `0` | 是否允许**接管本机真实浏览器**（CDP 抓取 / CLI `attach`）。关闭时：抓取与 `allowLocalBrowser:true` 的保存都返回 403 |
| `PW_AUTH_CDP_ENDPOINT` | `http://127.0.0.1:9222` | CDP 端点默认值（请求体里的 `endpoint` 优先） |
| `PW_AUTH_EXPIRY_POLICY` | `block` | 过期策略：`block` 建 run 时 422 拒绝；`warn` 放行并把中文警告写进 run 的 `diagnostics.warnings` |
| `PW_AUTH_CAPTURE_TTL_MS` | `600000` | CLI 抓取产物（`<dataDir>/cli/.playwright-cli/storage-state-*.json`）的保留时长 |

---

## 6. 前置条件

**CDP（本机浏览器）**
1. 后端以 `PW_AUTH_ALLOW_LOCAL_BROWSER=1` 启动；
2. 浏览器带远程调试端口启动（示例见 P0 §3.4）：`chrome.exe --remote-debugging-port=9222 --user-data-dir=<专用目录>`；
3. 在该浏览器里**人工完成登录**，再点「连接本机浏览器（重新抓取）」或调用 capture。

> 注意：不要用**默认用户数据目录**开远程调试端口（上游 Chromium 对默认 profile + 远调端口有限制，且会污染用户会话）。P0 §5 已把它列为上线前必须手工实测的风险项。

**CLI 抓取**
1. 同样需要 `PW_AUTH_ALLOW_LOCAL_BROWSER=1`；
2. 先通过框架 CLI 端点把浏览器打开/接管（`open` / `attach`）并人工登录，再调用 capture（内部执行官方 `state-save` 并扫描落盘目录取最新文件）；
3. 产物只含 cookies + localStorage（P0 §3.7）。

**setup（真登录）**
- 需要一条**登录配方用例**：`mode:"steps"`、步骤里完成「打开登录页 → 输入账号 → 提交」；
- **可以绑定数据集，但必须恰好一行 enabled**（0 行或多行 → 422 `AUTH_PROFILE_INVALID`，文案『登录配方需恰好一行凭据』）；一行时 `{{列}}` 用该行渲染。
- 凭据请放**一行数据集**，**禁止**写进 NL 文本或 step 字面量（skill 侧硬约束见 `references/auth-profiles.md`）。

---

## 7. 安全与限制

- **只回元数据**：档案响应只含 `id/name/source/savedAt/expiresAt/sizeBytes/sha256/domains/origins/hasIndexedDB/verifiedAt/verifyUrl`（v5 增 `hasSessionStorage/sessionStorageOrigins/sessionStorageBytes/sessionStorageCapturedAt`）；**绝不回** cookie 值、localStorage 内容、sessionStorage 值、存档文件内容、相对/绝对路径。A19-8 用例对 run 详情、items、artifacts 内容、profiles、systems 做全量哨兵 grep。
- **错误脱敏**：官方 `Error reading storage state from C:\...\state.json` 会被识别并**替换成中文文案**（只保留文件名）；setup 失败摘要同样抹掉绝对路径。
- **不做鉴权**：平台仅限本机 `127.0.0.1`（见 README 的安全边界），因此任何登录态都等价于「本机操作者自己的登录态」。
- **sessionStorage 由「侧路种子（sidecar）」承载**（见 §13）：官方 `storageState` 不含 sessionStorage，框架另存一份同目录同基名的 `.session.json`，业务 spec 运行时按 origin 注入。三条限制：
  1. **只采登录结束时仍打开的 page**——登录配方应停在已登录页面；弹窗登录后立即关闭的场景可能采不到；
  2. **sessionStorage 是标签页级语义**——种子只代表登录那一刻的值，应用后续自己轮换的值不受影响（init script 只在文档脚本执行前写入一次）；
  3. **`cli` 通道不产 sidecar**（`hasSessionStorage=false`），`code` 模式 spec 不注入（P1 不覆盖）。

  注入开关：系统设置 `injectSessionStorage:"auto"|"off"`（默认 `auto`）、环境变量总闸 `PW_AUTH_SESSION_STORAGE=0`（只关注入，不关采集/展示）；`PW_AUTH_ENABLED=0` 时行为完全回到 v4。
- **无 profile 独占锁**：见 §0。
- **过期策略**：见 §0（目前等价 block）。

---

## 8. 失败码与处置

| 错误码 | HTTP | 触发 | 处置 |
|---|---|---|---|
| `SYSTEM_NOT_FOUND` | 404 | 系统不存在/已软删 | 检查 `systemId` |
| `SYSTEM_AMBIGUOUS` | 422 | 多个启用系统命中同一 host | 在用例上显式指定 `systemId` |
| `AUTH_PROFILE_NOT_FOUND` | 404 | 档案不存在 | 重新上传/抓取 |
| `AUTH_PROFILE_UNAVAILABLE` | 409 | 存档文件缺失/不可读（被外部删除、路径失效） | 重新抓取；消息里只有文件名 |
| `AUTH_PROFILE_EXPIRED` | 422 | 建 run 预检发现 `expiresAt` 已过 | 刷新/重抓，或改用 setup |
| `AUTH_PROFILE_INVALID` | 422 | 存档结构非法 / setup 策略缺登录配方 / 配方是 code 模式 | 按提示修档案或用例 |
| `AUTH_PROFILE_IN_USE` | 409 | 删除正被运行使用的档案 | 等运行结束后删 |
| `AUTH_CAPTURE_FAILED` | 502 | CDP 连不上 / CLI 没产出存档 | 见 §6 前置条件 |
| `AUTH_SETUP_FAILED` | 502 | setup 跑批失败、超时、或未产出可解析存档 | 看 setup 报告与登录配方；**不要**改断言 |
| `AUTH_EXPIRED_AT_RUNTIME` | 409 | 运行期检测到登录跳转/401，且 environmentRetry 一次仍失败 | 刷新登录态后重跑 |
| `AUTH_SELF_HEAL_FAILED` | 502 | 预留（自愈链路上游失败） | 按错误详情处理 |

> 建 run 预检失败时**不会**创建 run（不落库）；因此「预检被拒」与「运行失败」是两类证据。

---

## 9. 自愈与 Healer 门禁

- **setup 失败即运行失败**：整体 run 归因 `AUTH_SETUP_FAILED`，未执行的用例以非 `expected` 结果出现，`stats.skipped` 为 0——不存在「全 skip 通过」。
- **运行期登录失效**：失败项里出现登录跳转/401 语义时，框架做**一次** environmentRetry；仍失败则 run 归因 `AUTH_EXPIRED_AT_RUNTIME`。
- **Healer 硬规则**：失败若属于登录跳转/401/受保护页 302，**禁止**修改断言或放宽定位器，必须把它报成环境/登录态问题并触发重抓（见 skill 的 `templates/heal.md` 第一条）。
- **UI 徽标**：`GET /api/v1/auth/status` 返回 `ready|expiring|expired|missing|disabled|unknown`，前端在「被测系统」页展示存档年龄、过期倒计时与最近刷新。

---

## 10. 运行结果的登录态来源（Run.auth / Run.authCases）

运行详情页与运行列表**不靠前端推断**：创建 run 时后端就把逐用例解析结果固化进运行快照，
并在 `GET /api/v1/runs/{id}` 与 `GET /api/v1/runs` 的响应里回显两个**可选**字段。

**`Run.auth`（运行级摘要，可为 `null`）**

| 字段 | 含义 |
|---|---|
| `strategy` | `local-browser` / `setup` / `none` |
| `profileId` / `profileName` | 本次使用的档案（setup / none 时为 `null`） |
| `source` | 档案来源：`upload` / `cdp` / `cli` / `mcp`（无档案时 `null`） |
| `savedAt` / `expiresAt` | 存档时间与过期时间（无则 `null`） |
| `resolution` | 本次解析来源（见下表） |

**`Run.authCases`（逐用例明细；套件运行时多条）**：每条为 `{ caseId, systemId, authMode?, plan }`，
其中 `plan` 的结构与 `Run.auth` 相同。

**`resolution` 取值含义**

| 值 | 含义 |
|---|---|
| `default` | 按**用例所属系统的默认策略**解析（local-browser + 系统绑定的档案） |
| `case` | **显式指定**：用例 `authProfileId` 或运行级 `options.authProfileId` |
| `suite` | 套件运行、成员各自解析；多个成员结果不一致时 `Run.auth` 为 `null`（逐条看 `authCases`） |
| `local-refresh` | **预留**：本机浏览器刷新链路（当前刷新是原地覆盖同一档案，不单独标注该值） |
| `setup` | setup 预登录策略（真登录一次后注入存档） |
| `none` | 不注入：公开页用例、未归属系统、系统未配置或已关闭 |

**边界与安全**

- 这些字段**只含元数据**：不含 cookie 值、localStorage 内容、存档文件内容或任何绝对路径
  （A19-8 对 run 详情、items、artifacts 内容、profiles、systems 做全量哨兵 grep）。
- 运行级 `options.authProfileId` **已生效**，优先级为：`authMode="none"` > 运行级指定 > 用例 `authProfileId` > 系统设置。
- setup 预登录失败时：run 归因 `AUTH_SETUP_FAILED`，未执行用例以非 `expected` 可见，且 `stats.unexpected` 计入被阻断用例数（`skipped` 保持 0）。
- 旧运行（v4 之前）或未解析时：`auth` 为 `null`（或缺省），前端显示「无登录态」。

---

## 11. 手工门禁与运维开关（v4 复核补齐）

**Healer 门禁（R3）**

- `GET /api/v1/auth/status?systemId=` 与 `GET /api/v1/runs/{id}` 都返回 `healable: boolean`。
- 判定：登录态 `status ∈ {ready, expiring}` → auth 侧 healable=true；run 侧 `status==='failed'` 且 `error.code` **不是** `AUTH_*` → healable=true。
- **先查 healable，false 禁止 heal**：外部 healer 必须先读该字段；false 时只能回报登录态/环境问题并触发重抓或改 setup，**不得改业务断言**。
- setup 策略的 status 现在看 `setup-<systemId>.json`（此前恒 missing），因此 setup 首次运行前 healable=false 属正常。

**R1 错误码口径（以合同为准）**

- 运行级 `options.authProfileId` 指向**不存在的档案** → 建 run 前返回 **404 `AUTH_PROFILE_NOT_FOUND`**（沿用 `ERROR_HTTP_STATUS` 既有映射，**不是** 422）。
- 档案存在但存档文件缺失/不可读 → 409 `AUTH_PROFILE_UNAVAILABLE`；档案过期 → 422 `AUTH_PROFILE_EXPIRED`（`PW_AUTH_EXPIRY_POLICY=warn` 时放行并写 warning）。

**setup 存档锁（M8）**

- `setup-<systemId>.json` 跨 run 共享且开跑前先删旧存档，因此对 `<statePath>.lock` 做**跨进程独占锁**（`open(wx)` + 120s 超时 + `finally` 释放），超时报 `AUTH_SETUP_FAILED`。
- 锁粒度：**每系统一把锁**，进程内与同机多进程生效；不承诺跨机器分布式锁（仅本机单实例）。

**全局回滚开关（M11）**

- `PW_AUTH_ENABLED=0` → 所有 auth 读写入口（upload / get / list / verify / capture / refresh / delete / settingsOf / status）返回 **403 `CAPABILITY_DISABLED`**；
  `planForCase` 一律不注入、`meta.capabilities.auth.enabled=false`；**建 run 不受影响**（precheck 直接返回空计划，公开页用例照常跑）——行为回到 v3。

**脱敏（M2/M3/R7）**

- 官方报告顶层 `errors[].message` 进 `diagnostics.warnings` 前统一脱敏：盘符/UNC/绝对路径 → `…/文件名`（URL 不动），凭据键值 → `key=***`。
- 生成的 `playwright.config.ts` / `auth-setup.config.ts` **不进产物索引**（含 storageState 绝对路径）；setup 的 spec/config/report 跑完即删，原始输出先写 `auth-setup/<systemId>/setup-output.log`（已脱敏），清理 setup 目录前搬到常驻路径 **`<dataDir>/logs/auth-setup/<systemId>.log`**。

---

## 12. 验收与实测依据

| 证据 | 位置 |
|---|---|
| P0 事实校验（setup 依赖/报告口径、全局 storageState 泄漏、CDP IndexedDB、CLI state-save 结构、路由 body 限额） | [docs/research/auth-spike.md](research/auth-spike.md) §3.1–§3.7 |
| 端到端登录态验收（9 场景） | `tests/e2e/specs/a19-auth.spec.ts` |
| 单元覆盖（归属推断/继承优先级/预检错误码/body 限额/A10 键名/脱敏） | `apps/api/src/__tests__/auth-systems.test.ts`、`apps/api/src/__tests__/auth-db.test.ts` |
| 自动化层（配置两形态、报告过滤、ENOENT 脱敏、runAuthSetup、抓取能力边界） | `packages/automation/src/__tests__/auth-*.test.ts` |

---

## 13. sessionStorage 侧路种子（sidecar，v5）

> 实施契约：[docs/SESSION_STORAGE_AUTH_CONTRACT.md](SESSION_STORAGE_AUTH_CONTRACT.md)；设计稿：[docs/DESIGN_SESSION_STORAGE_AUTH.md](DESIGN_SESSION_STORAGE_AUTH.md)。

**为什么**：官方 `context.storageState()` 只含 cookies + localStorage（+ 可选 IndexedDB），**不含 sessionStorage**；
token 只在 sessionStorage 的站点（如 ETMS）用任何存档策略都接不住。框架给现有登录态产物配一份 sessionStorage 旁路种子，
不动官方 storageState 格式、不新增 strategy、不碰用户 steps。

**路径（由 statePath 派生，不新增配置项）**

- `sessionSeedPathFor(statePath)` = 去掉尾部 `.json`（大小写不敏感）再拼 `.session.json`；
- `setup` 策略 → `setup-<systemId>.session.json`；档案 → `<profileId>.session.json`；均与 storageState 同目录。

**文件结构**（`format` 是版本闸门：不等于 `pw-auto-session-storage/1` 一律判 invalid）

```jsonc
{
  "format": "pw-auto-session-storage/1",
  "capturedAt": "2026-12-16T04:00:00.000Z",
  "source": "setup",            // setup | cdp | upload（cli / mcp 无此能力）
  "origins": [{ "origin": "http://host:8012", "items": [{ "name": "token", "value": "…" }] }]
}
```

**上限与校验**（`SESSION_SEED_LIMITS`，契约与实现共用一份常量）：文件 ≤ 1 MiB、origins ≤ 50、每 origin items ≤ 200、
`name` ≤ 256、`value` ≤ 65536（64 KiB；真实业务系统的用户信息/路由表常 10–30 KB，如 ETMS 的 `appUserInfo` 13322 字符、`routers` 12925 字符）、
origin 必须可归一为 http/https 源。`origins` 写盘按字典序升序、同 origin 只出现一次；
items 保持页面枚举顺序。校验失败 → `AUTH_SESSION_SEED_INVALID`：upload 入口 422 拒绝；运行/状态场景降级为告警文本（按无种子继续，不阻断）。
**写读一致**：setup 采集段在落盘前按同一套上限裁剪（超长 name/value 的 item 整项丢弃并计数、items ≤ 200、origins ≤ 50、总字节 ≤ 1 MiB 时从尾部回退），
裁剪计数以 `console.warn` 输出（只含文件名）；因此采集段写出的 sidecar 一定能被读回。

**采集**

| 来源 | 做法 |
|---|---|
| `setup`（主路径） | 生成的 `auth.setup.ts` 在 `context.storageState()` 之后追加框架生成的采集段：遍历 `context.pages()`，只保留命中 `system.domains` 的 origin，用官方 `page.sessionStorage.items()` 读全量 → 写 sidecar（0600）。每次 run 重跑登录，种子天然新鲜；`runAuthSetup` 跑前同时删除旧 sidecar，跑后校验新产出（空采集 → `origins: []` + `AUTH_SESSION_STORAGE_EMPTY` 告警，不算失败） |
| `local-browser`（CDP） | `captureStorageStateFromCdp()` 抓完 storageState 后遍历 `context.pages()` 同规则采集并写 sidecar；`refresh(systemId)` 走同一函数并**传 `system.domains` 作为 `allowedDomains`**（只采本系统的 origin，不会把用户浏览器其它打开页的 sessionStorage 采进来）；新采集为空 → 删除旧 sidecar + 摘要 4 字段清零。**首次 `capture()` 的限制**：档案此刻尚未绑定系统、拿不到 `system.domains`，因此按「不过滤」采集——需要严格限定范围时，先建档案再设 `local-browser` 策略并用 `refresh` 重采 |
| `upload` | `POST /api/v1/auth/profiles` 增可选 `sessionStorage: { format?, capturedAt?, origins }`（**不接受 `source`**，服务端强制 `'upload'`）；校验失败 422 `AUTH_SESSION_SEED_INVALID` |
| `cli` / `mcp` | 不产 sidecar，`hasSessionStorage=false` |

**注入（业务 steps 模式）**

- `runs.ts` 的 `caseEngineOptions.auth` 增加可选 `sessionStoragePath`；`testRunner` 预检可读后作为 `authSessionSeedPath` 传给编译器；
- 编译器在业务 spec 顶部发射一个 `auto: true` fixture（`_pwAutoAuthSeed`）：**spec 只写 sidecar 路径、不写值**，运行时 `fs.readFileSync` 后对每个 origin 调
  `context.addInitScript(({target,entries}) => { if (location.origin !== target) return; …sessionStorage.setItem… })`（origin 守卫 + try/catch）；
- 与证据包 fixture 合并为**同一次** `pwAutoBaseTest.extend({...})`；**无 seed 时完全不发射（零 diff）**，`playwright.config.ts` 不新增任何行；
- 种子不可读/损坏：`console.warn('AUTH_SESSION_SEED_INVALID：…（文件名）')` 后继续 `await use()`（基础设施抖动不让业务用例假失败）；**文案只出现文件名，不含绝对路径**（与 C10 一致）；
- 运行期闸门（api `sessionSeedGateOf`）：文件非法、origins 为空、或与 `system.domains` 无交集 → 不注入并写对应告警；
  **`system.domains` 为空数组与「交集为空」同义**：采集侧不过滤（能采到），但闸门不注入并给 `AUTH_SESSION_ORIGIN_MISMATCH`，`status` 视图给出同一条 notice（`sessionStorageNotice`）；
  系统设置 `injectSessionStorage='off'` 或 `PW_AUTH_SESSION_STORAGE=0` → 不注入（采集/展示仍工作）；`setup` 项目的 spec 不注入；`code` 模式不发射、不告警。

**校验（verify）**：`verifyStorageState` 存在 sidecar 时在 `newPage()` 之前把种子注册为 context 级 init script；响应带可选 `sessionSeedApplied`。

**状态与摘要（只回元数据，绝不回 value）**

| Schema | 新增可选字段 |
|---|---|
| `authProfileSummary` | `hasSessionStorage`、`sessionStorageOrigins`、`sessionStorageBytes`、`sessionStorageCapturedAt`（服务端恒填，旧档案为 `false/[]/0/null`；sha256 只进审计） |
| `authSettings` / `putAuthSettingsRequest` | `injectSessionStorage: 'auto' \\| 'off'`（默认 `auto`） |
| `authStatusResponse` | `sessionStorage: { present, origins, capturedAt } \\| null`、`sessionStorageNotice: string \\| null`（**不改状态机**：`status` 仍只看 storageState / 档案 `expiresAt`） |
| `runAuthSnapshot` | `sessionStorageInjected?: boolean`（本次运行是否真的把 sidecar 交给了引擎；run 记录落 `runs.session_storage_injected`，NULL = 未记录） |
| `verifyAuthProfileResponse` | `sessionSeedApplied?: boolean` |

**错误码与告警（只追加）**

| 码 | 级别 | HTTP 映射 | 含义 |
|---|---|---|---|
| `AUTH_SESSION_SEED_INVALID` | error | 422 | sidecar 损坏/超限/非法 origin → upload 拒绝；运行/状态场景降级为告警文本 |
| `AUTH_SESSION_STORAGE_EMPTY` | warning | 409（占位，从不产生响应） | 采集成功但 `origins: []` |
| `AUTH_SESSION_ORIGIN_MISMATCH` | warning | 409（占位，从不产生响应） | 种子 origins 与 `system.domains` 无交集（不注入） |
