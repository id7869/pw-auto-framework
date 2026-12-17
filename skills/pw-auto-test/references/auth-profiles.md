# 登录态档案与「先解析系统再运行」（auth-profiles）

> 本文件是 skill 侧的**操作手册**；实现口径与限制见仓库 `docs/AUTH.md`。

## 0. 铁律

1. **禁止把账号、密码、token、cookie 值写进 NL 文本、step `value`、`label` 或任何日志**。凭据只能放**数据集**（`{{列}}`）或在浏览器里人工登录，绝不落进用例字面量。
   登录配方（setup 策略）绑定数据集时**必须恰好一行 enabled**：0 行或多行会被 422 `AUTH_PROFILE_INVALID`（『登录配方需恰好一行凭据』）拒绝。
2. 失败若表现为「被重定向到 /login /signin /401」，**禁止改断言或放宽定位器**，按 §5 报环境问题并触发重抓（见 `templates/heal.md` 第一条）。
3. 只有 `cdp` 通道能抓 IndexedDB；`cli` 只有 cookies + localStorage；**MCP 抓取未实现**、**extension 未接**。
4. **sessionStorage 登录态**：`setup` / `local-browser` 会自动采集侧路种子（sidecar）并在业务运行里注入，**用例里不要再写「登录」步骤**；`cli` 通道不产 sidecar（token 只在 sessionStorage 的站点必须改用 `setup` 或 `local-browser`）。种子不可用时框架会写 `AUTH_SESSION_SEED_INVALID` / `AUTH_SESSION_STORAGE_EMPTY` / `AUTH_SESSION_ORIGIN_MISMATCH` 告警，运行不因此失败——先看 `sessionStorageNotice` 再判断是否环境问题。

## 1. 端点（与 `apps/api/src/routes/systems.ts` / `routes/auth.ts` 一致）

| 方法/路径 | 用途 |
|---|---|
| `GET /api/v1/systems` | 列系统（`?limit=&q=&enabled=`） |
| `POST /api/v1/systems` | `{name, baseUrl, domains?, enabled?}` → 201 |
| `GET /api/v1/systems/{systemId}/auth` | 读系统策略（未配置返回 `strategy:"none"` 默认视图） |
| `PUT /api/v1/systems/{systemId}/auth` | 写策略（`strategy: local-browser|setup|none` 等） |
| `GET /api/v1/auth/status?systemId={systemId}` | 状态徽标（含 `settings/profile/ageMs/expiresInMs/refreshable`；v5 增 `sessionStorage` + `sessionStorageNotice`） |
| `GET /api/v1/auth/profiles` | 档案列表（只含元数据） |
| `POST /api/v1/auth/profiles` | 上传 `{name, storageState, verifyUrl?, sessionStorage?}`（≤ 5 MiB）；`sessionStorage` 可选，`{format?, capturedAt?, origins}`，**不接受 `source`**（服务端写 `upload`） |
| `POST /api/v1/auth/profiles/capture` | 抓取：`{name, method:"cdp"|"cli", endpoint?, indexedDB?}` |
| `POST /api/v1/auth/profiles/{profileId}/verify` | 用 `verifyUrl` 判失效（302 到登录页即失效） |
| `DELETE /api/v1/auth/profiles/{profileId}` | 删除（运行中占用 → 409 `AUTH_PROFILE_IN_USE`） |
| `POST /api/v1/systems/{systemId}/auth/refresh` | 仅 `local-browser`：从本机浏览器重抓并换绑新档案 |

用例字段：`systemId` / `authMode("inherit"|"none")` / `authProfileId`；运行可加 `options.authProfileId`。

## 2. 三策略怎么选

| 场景 | 选择 | 理由 |
|---|---|---|
| 站点用 cookie/localStorage 记住登录态，且能导出 storageState | `local-browser` + 一份档案 | 最快、无登录动作；过期可刷新 |
| 登录有验证码、一次性 token、或多步 SSO | `setup` + 一条登录配方用例 | 每次运行前真登录一次，产物落 `setup-<systemId>.json` |
| 只有 sessionStorage 存 token | `setup`（推荐）或 `local-browser` | v5 **侧路种子（sidecar）**：`setup` / `local-browser` 采集 `setup-<systemId>.session.json` / `<profileId>.session.json`，业务 spec 编译期自动注入（steps 零改动）；`cli` 通道无此能力（`hasSessionStorage=false`）。判据：status/档案摘要看 `hasSessionStorage`，而不是猜 |
| 纯公开页面 | `none` 或用例 `authMode:"none"` | 避免无谓注入 |

## 3. 抓取方式

- **cdp（推荐）**：后端 `PW_AUTH_ALLOW_LOCAL_BROWSER=1`；浏览器带 `--remote-debugging-port=9222 --user-data-dir=<专用目录>` 启动并人工登录；
  `POST /api/v1/auth/profiles/capture {"name":"...","method":"cdp","indexedDB":true}`。
- **cli**：同样需要 `PW_AUTH_ALLOW_LOCAL_BROWSER=1`；先用框架 CLI 端点 `open` / `attach` 并把浏览器登录好，再 capture
  （内部执行官方 `state-save` 并扫描 `<dataDir>/cli/.playwright-cli/storage-state-*.json` 取最新；**只有 cookies + localStorage**）。
- **上传**：外部已导出 storageState 时，直接 `POST /api/v1/auth/profiles`。
- **未实现**：`method:"mcp"` 返回 403 `CAPABILITY_DISABLED`（`meta.capabilities.auth.capture.mcp = false`）；`extension` 通道未接。

## 4. 运行前预检（agent 必须按这个顺序）

1. **解析用例所属系统**：`GET /api/v1/cases/{caseId}` 读 `systemId`；为空时由框架按首个 goto 域名推断（多命中会 422 `SYSTEM_AMBIGUOUS`，需让用户在用例上显式指定）。
2. **读策略**：`GET /api/v1/systems/{systemId}/auth` → `strategy`。
3. **读状态**：`GET /api/v1/auth/status?systemId={systemId}` → `status`。

| 读到 | 你要做的 |
|---|---|
| `strategy:"none"` 且用例含登录语义 | 提示用户：上传/抓取档案（local-browser）或指定登录配方用例（setup）；**不要**擅自运行后把失败当用例问题 |
| `ready` | 直接跑 |
| `expiring` | 可跑，但在报告里提示「即将过期」 |
| `expired` | 先刷新（local-browser）或改用 setup；直接跑会被 **422 `AUTH_PROFILE_EXPIRED`** |
| `missing` | local-browser → 缺档案；setup → 缺登录配方；按提示补配 |
| `disabled` | 该系统关了登录态：确认是否本意 |
| `unknown` | 调用 verify 再判断 |

4. **跑**：`POST /api/v1/runs {target:{kind:"case",caseId}}`（需要指定档案时加 `options.authProfileId`）→ 轮询到终态。
5. **看归因**：run 的 `error.code` 命中 `AUTH_*` 时，按 §5 处理；report 里 `AUTH_SETUP_FAILED` / `AUTH_EXPIRED_AT_RUNTIME` 都说明「登录态问题」，不是断言问题。

## 4.5 Healer 门禁（healable）

- 两个端点都返回 `healable`：`GET /api/v1/auth/status?systemId=` 与 `GET /api/v1/runs/{runId}`。
- **先查 healable，false 禁止 heal**：false 表示登录态/环境问题（`AUTH_*` 归因或登录态不健康），只能回报并触发重抓或改 setup，**不得改业务断言**。
- setup 策略首次运行前 `setup-<systemId>.json` 不存在 → status=missing / healable=false（正常现象）。

## 5. 失败处置（AUTH_* → 动作）

| 错误码 | 动作 |
|---|---|
| `AUTH_PROFILE_EXPIRED` | 刷新档案（local-browser）或改 setup；**不要**重试同一个过期档案 |
| `AUTH_PROFILE_UNAVAILABLE` | 存档文件缺失/不可读（消息里只有文件名）→ 重新抓取/上传 |
| `AUTH_SETUP_FAILED` | 登录配方本身失败：检查配方用例（是否 steps 模式、是否绑了数据集、选择器是否变化）；**禁止**改业务用例断言 |
| `AUTH_EXPIRED_AT_RUNTIME` | 运行期登录态失效（框架已做一次 environmentRetry）→ 刷新登录态后**重跑**，并回报环境问题 |
| `AUTH_CAPTURE_FAILED` | 抓取前置条件不满足（CDP 未开/未登录、CLI 没产出）→ 按 AUTH.md §6 处理 |
| `AUTH_PROFILE_IN_USE` | 等运行结束再删档案 |
| `SYSTEM_AMBIGUOUS` | 让用户在用例上显式指定 `systemId` |
| `AUTH_PROFILE_INVALID` | 存档结构非法 / setup 缺配方 / 配方是 code 模式 |

## 6. 报告要求

- 每次运行后在报告里写清：`caseId` / 所属 `systemId` / `strategy` / 档案名（**不写 cookie 值**）/ run 状态 / `error.code`。
- 运行响应自带真实解析结果：`Run.auth`（运行级摘要：strategy/profileId/profileName/source/savedAt/expiresAt/resolution）与 `Run.authCases`（逐用例 `{caseId,systemId,authMode?,plan}`）；`resolution` 取 `default|case|suite|local-refresh|setup|none`。**只贴元数据，不要贴存档内容/路径**（详见仓库 `docs/AUTH.md` §10）。
- 运行级 `options.authProfileId` 已生效（优先级高于用例与系统设置），需要临时换档案时用它，不要改系统设置。
- 引用证据时只贴元数据（`sha256`、`sizeBytes`、`expiresAt`），不要贴存档内容。
