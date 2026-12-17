# 交付说明：sessionStorage 登录态适配（P1 + P2）

- 交付日期：2026-12-17
- 状态：**已交付（P1 + P2）**；独立验证复验 `verdict=pass`（t7），两轮评审批次 `verdict=pass`（t9，reviewed t8），真实站点验收 `verdict=pass`（t12，含 t11 修复）
- 上游依据：[DESIGN_SESSION_STORAGE_AUTH.md](./DESIGN_SESSION_STORAGE_AUTH.md)（设计稿，状态已更新为「已实现（P1+P2）」）、[SESSION_STORAGE_AUTH_CONTRACT.md](./SESSION_STORAGE_AUTH_CONTRACT.md)（实施契约，含 §9-D1..D18）
- 独立验证报告：[verification/SESSION_STORAGE_AUTH_VERIFICATION.md](./verification/SESSION_STORAGE_AUTH_VERIFICATION.md)（t3 首轮 → t7 复验）
- 真实站点验证报告：[verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md](./verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md)（t12：ETMS 真机 none 反向 / setup 正向 + 裁剪与上限修复）
- 实现口径：[AUTH.md](./AUTH.md) §13、skill 参考 [auth-profiles.md](../skills/pw-auto-test/references/auth-profiles.md)

---

## 0. 一句话结论

`setup` 与 `local-browser` 策略现在会为登录态产物采集一份 sessionStorage 旁路种子（sidecar，`*.session.json`），
业务 steps 模式用例在编译期生成 `auto: true` 的 `_pwAutoAuthSeed` fixture（只写 sidecar 路径、不写值），
运行期通过 `context.addInitScript` 在文档脚本执行前按 origin 注入；token 只在 sessionStorage 的站点（如 ETMS）
可直接复用登录态，**业务 steps 零改动**。`verify`、`auth status`、档案摘要、`upload`、`injectSessionStorage` 开关与
run 快照字段（`sessionStorageInjected`）一并落地；`cli`/`mcp` 不产 sidecar。

### 0.1 交付范围对照

| 项 | 结果 |
|---|---|
| P1：`setup` 采集、steps 注入、`verify`/状态、文档修正 | ✅ 已实现并验证 |
| P2：`local-browser` CDP 采集、`upload`、run 快照字段、开关、UI 后端契约字段 | ✅ 已实现并验证（**Web UI 展示未做**，见 §5） |
| P3：JWT `exp` 提示、code 模式支持 | ⛔ 未做（后续项） |
| 契约：错误码 63 → 66、迁移 16、全部新增字段可选（additive） | ✅ |
| 独立 e2e（fixture 站点，真实 API + 引擎 + Chromium）：a21 5 例 + a19 9 例 | ✅ 14/14 passed（t9 复跑，1.3m） |
| ETMS 真实站点验收（设计 §7 人工项，t12） | ✅ 已完成：反向对照 `run_dd591c6b73288d6a39115ef1f4bc40ee` = failed 且落登录页（截图目视确认）；正向 `run_cdf24a98546f2d558649e022823f8f91` = passed、`resolution=setup`、`sessionStorageInjected=true`；详见 [REAL_SITE_VERIFICATION](./verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md) |

---

## 1. 改动文件清单

> 以当前 `git status --porcelain` 为准：**41 个已跟踪文件修改 + 15 个新增文件**（含本交付说明与 3 份 verifier 报告）。
> `apps/web/**` 未改动；`docs/verification/**` 与 `tests/e2e/**` 为 verifier 产物，集成阶段未修改、未删除。
> t11（ETMS 真机验收后修复）在既有文件上增量修改，未新增文件；逐项见 §2.5。

### 1.1 contracts（`packages/contracts/src`）

| 文件 | 类型 | 改动摘要 |
|---|---|---|
| `auth.ts` | 修改 | 新增 `SESSION_SEED_FORMAT` / `SESSION_SEED_LIMITS` / `SESSION_SEED_SOURCES`、`sessionSeedItemSchema` / `sessionSeedOriginSchema` / `sessionStorageSeedSchema` / `uploadSessionStorageSeedSchema`、`normalizeSessionSeedOrigin`；summary 增 4 个可选元数据字段；`authSettings`/`putAuthSettingsRequest` 增 `injectSessionStorage`；`authStatusResponse` 增 `sessionStorage` + `sessionStorageNotice`；`runAuthSnapshot` 增 `sessionStorageInjected`；verify 响应增 `sessionSeedApplied`；新增 `AUTH_SESSION_NOTICE_MAX_LENGTH = 500`、`clampAuthSessionNotice`、`AUTH_SESSION_STORAGE_EMPTY_MESSAGE`、`authSessionOriginMismatchMessage` |
| `common.ts` | 修改 | `ERROR_CODES` 追加 `AUTH_SESSION_SEED_INVALID` / `AUTH_SESSION_STORAGE_EMPTY` / `AUTH_SESSION_ORIGIN_MISMATCH`（63 → 66），HTTP 映射（422 / 409 占位） |
| `__tests__/auth-session-storage.test.ts` | **新增**（331 行，24 例） | seed schema 合法/超限/非法 origin/未知 format、旧响应兼容、错误码 63→66、notice ≤500、value 65536 边界（t11）等 |
| `__tests__/{escalation,evidence-gate,git-worktree-error,preflight,serial-confirm}.test.ts` | 修改 | 错误码总数锚点断言 63 → 66 |

### 1.2 automation（`packages/automation/src`）

| 文件 | 类型 | 改动摘要 |
|---|---|---|
| `auth/sessionSeed.ts` | **新增**（353 行） | sidecar 读写/校验/上限/派生路径 `sessionSeedPathFor`；`normalizeSeedOrigin`、`buildSessionSeedFromOrigins`、`emptySessionSeed`、`sessionSeedMetaOf`、`sessionSeedOriginsInDomains`、`removeSessionSeed`；异步 `readSessionSeed`/`writeSessionSeed` + 同步 `readSessionSeedSync`/`writeSessionSeedSync`（共用 `checkSessionSeedText` 1 MiB/schema/脱敏与 `prepareSessionSeed` 原子写 0600）；`readFailureOf` 仅 ENOENT → missing，其余读错误 → invalid 带错误码 |
| `auth/capture.ts` | 修改 | CDP 采集 sessionStorage（`collectSessionStorageFromContext`，支持 `allowedDomains` 过滤）；`captureStateOf` 第 4 参透传（`refresh(systemId)` 传 `system.domains`，首次 `capture()` 不传）；`verifyStorageState` 在 `newPage()` 前注册 seed init script 并返回 `sessionSeedApplied` / `sessionSeedWarning`；加可选 api 注入点（测试专用、additive） |
| `auth/setupSpec.ts` | 修改 | `authSetup` 选项补 `sessionStoragePath` / `allowedDomains` 透传 |
| `compiler/sessionSeedFixture.ts` | **新增**（229 行） | `_pwAutoAuthSeed` 生成、`fixturePreambleLines({evidence,seed})` 单一来源、`console.warn` 只输出编译期 basename；t11 增采集段写前裁剪（内嵌 `SESSION_SEED_LIMITS`、超限整项丢弃+计数、1 MiB 截断） |
| `compiler/evidenceFixture.ts` | 修改 | 证据包 fixture 与 seed fixture 合并为一次 `pwAutoBaseTest.extend`；无 seed 零 diff |
| `compiler/specCompiler.ts` | 修改 | ① setup spec 在 `storageState()` 后追加框架生成采集段（有采集段时补 `import fs from 'node:fs';`，setup-only 仍零 diff）；② steps 业务 spec 按 `authSessionSeedPath` 发射 seed fixture，setup/code 模式不发 |
| `runner/config.ts` | 修改 | `auth.sessionStoragePath` 不进入 `playwright.config.ts`（config 零 diff） |
| `runner/testRunner.ts` | 修改 | 预检 sidecar 可读后作为 `authSessionSeedPath` 传编译器；`runAuthSetup` 跑前删旧 sidecar、跑后校验新产出（空采集告警不算失败） |
| `types.ts` / `errors.ts` / `index.ts` | 修改 | auth 选项增 `sessionStoragePath`；错误文案/新导出（`readSessionSeedSync`、`writeSessionSeedSync`、`fixturePreambleLines` 等） |
| `__tests__/session-seed.test.ts` | **新增**（459 行，24 例） | 派生路径、读写三分支（含目录 EISDIR、sync/async 等价、sync 1 MiB、sync 写盘）、原子写+0600、域名交集；t11 +4（ETMS 量级往返、65536 边界、超限丢弃+告警、31 KB sync） |
| `__tests__/compiler-v5-seed.test.ts` | **新增**（962 行，32 例） | 零 diff（无 seed 逐字节不变）、单次 `extend`、四组合 `specLineOffset`（0/73/29/98）、`expectNodeBuiltinsBound` + setup import、vm 可执行性、真实 Chromium setup 集成、warn 不含路径；t11 +6（裁剪逻辑/vm A/B/C/真实 Chromium 13322+12925+70000） |
| `__tests__/auth-verify-seed.test.ts` | **新增**（222 行） | 5 例：合法 seed → `applied=true` 且顺序 `addInitScript→newPage→goto`；无 seed → `false/null`；缺失/坏 JSON/>1 MiB → `false` + `AUTH_SESSION_SEED_INVALID` 不抛；有/无 seed 的 ready vs 落登录页对照 |
| `__tests__/auth-helpers.test.ts` | 修改 | CDP 采集/`allowedDomains`/verify 注入等 helper 扩展用例 |

### 1.3 api（`apps/api/src`）

| 文件 | 类型 | 改动摘要 |
|---|---|---|
| `config.ts` | 修改 | `PW_AUTH_SESSION_STORAGE=0` 总闸（`authSessionStorageEnabled`，只关**注入**，不关采集/展示） |
| `db/migrations.ts` / `db/migrations.test.ts` | 修改 | 迁移 16：`auth_profiles` 4 列（`has_session_storage` / `session_storage_origins` / `session_storage_bytes` / `session_storage_captured_at`）、`auth_settings.inject_session_storage`、`runs.session_storage_injected`；幂等与旧库升级测试 |
| `routes/auth.ts` | 修改 | upload 接可选 `sessionStorage`（422 `AUTH_SESSION_SEED_INVALID`）、settings 透传 `injectSessionStorage`、verify/status 响应形状 |
| `repositories/auth-profiles.ts` | 修改 | 4 列读写；删除未用 `updateAuthProfileSessionSeedMeta`；清未用导入 |
| `repositories/runs.ts` | 修改 | 落库/回读 `session_storage_injected` → `run.auth.sessionStorageInjected` 与 `run.authCases[].plan.sessionStorageInjected` |
| `services/auth.ts` | 修改 | 档案摘要/状态/verify/refresh/upload 汇总 sidecar 元数据；`statusSeedOf` 用 `readSessionSeedSync`、`writeSeedForProfile` 用 `writeSessionSeedSync`（sha256 取落盘文本，且只进审计 detail）；`refresh(systemId)` 传 `allowedDomains = requireSystem(...).domains`；delete/refresh 联动 sidecar；空 `domains` 与交集为空同口径给 notice；notice 截断 ≤500 |
| `services/runs.ts` | 修改 | 运行期闸门 `sessionSeedGateOf`（域名交集 / `injectSessionStorage='off'` / `PW_AUTH_SESSION_STORAGE=0`）；组装 `caseEngineOptions.auth.sessionStoragePath`；记录 `sessionStorageInjected` |
| `services/container.ts` | 修改 | 注入引擎采集钩子（测试用/默认不改变行为） |
| `__tests__/auth-session-storage.test.ts` | **新增**（786 行，19 例） | upload 可选 seed/422、摘要只回元数据、状态机不变、delete/refresh 联动、refresh 传 `allowedDomains` 且无关 origin 不落盘、>1 MiB sidecar 判 invalid+notice、空 domains gate/status/对照组/`null`、真实 Chromium verify（seed → ready+applied=true；坏 sidecar → expired+false+/login）；t11 +2（ETMS 量级 upload 与手工 37 KB sidecar 的 status/gate） |
| `__tests__/run-auth-session.test.ts` | **新增**（250 行） | run 闸门四种结论 + `sessionStorageInjected` 与 DB 列一致 |
| `__tests__/{attribution-persistence,auth-db,cases-config,helpers,parity-route}.test.ts` | 修改 | 迁移 16 / 新列 / 新契约字段适配与新断言 |

### 1.4 文档与 skill

| 文件 | 类型 | 改动摘要 |
|---|---|---|
| `docs/DESIGN_SESSION_STORAGE_AUTH.md` | **新增/本次更新** | 设计稿；状态更新为「已实现（P1+P2）」，新增 §10 实施状态（实现差异、未覆盖/遗留） |
| `docs/SESSION_STORAGE_AUTH_CONTRACT.md` | **新增/本次补记** | 实施契约（D1–D16）；本次补记 §4.1 的 `readSessionSeedSync`/`writeSessionSeedSync` 与 §4.11 的 `AUTH_SESSION_NOTICE_MAX_LENGTH`/`clampAuthSessionNotice` |
| `docs/SESSION_STORAGE_AUTH_DELIVERY.md` | **新增** | 本交付说明 |
| `docs/AUTH.md` | 修改 | 修正「sessionStorage 不支持，用 setup」旧说法：§0 能力矩阵、§13 新增 sidecar 全章（路径/结构/上限/三类采集/注入/verify/字段/错误码；含首次 `capture()` 限制） |
| `docs/api-contract.md` | 修改 | 错误码 58 → 66（标题/基线/决策表/速查表同步）；新增 §16 v5 字段与 sidecar 结构 |
| `docs/USER_GUIDE.md`、`README.md`、`skills/pw-auto-test/SKILL.md`、`skills/pw-auto-test/references/auth-profiles.md` | 修改 | 统一改为「已支持 + sidecar 机制 + cli 不支持」；SKILL.md 295 行（≤400 门禁） |
| `docs/verification/SESSION_STORAGE_AUTH_VERIFICATION.md` | 新增（verifier 产物） | t3 首轮 → t7 复验独立验证报告（374 行）；集成阶段未改动 |
| `tests/e2e/fixtures/server.mjs`、`tests/e2e/playwright.config.ts`、`tests/e2e/support/{api,env}.ts`、`tests/e2e/specs/a21-auth-session-storage.spec.ts`（新增） | 修改/新增（verifier 产物） | 新增 `/session-login`、`/session-protected` 与 a21 5 个真实 e2e 场景；集成阶段未改动 |

> 未触碰：`apps/web/**`（UI 不改）；`tests/e2e/**`、`docs/verification/**` 仅由 verifier 写入。

---

## 2. 验证证据摘要

### 2.1 独立验证（t3 首轮 → t7 复验，详见验证报告）

| 阶段 | 结论 | 关键事实 |
|---|---|---|
| t3 首轮 | `verdict = needs_revision` | 门禁 4/4 绿、P2 路径独立 e2e 通过；但发现 **blocker**：生成的 `auth.setup.ts` 采集段使用 `fs.writeFileSync` 却未 `import fs` → **所有 setup 策略运行必败**（A21-1/A21-5 FAIL）；另有 high 测试缺口（单测只断言文本，未校验绑定/可执行性） |
| t6 修复 | 完成 | `specCompiler.ts` 单一判定 `setupSessionStoragePath`：有采集段才补 `import fs from 'node:fs';`（setup-only 仍零 diff）；新增 `expectNodeBuiltinsBound`、vm 可执行性、真实 Chromium setup 集成三处防线（automation 411 → 414） |
| t7 复验 | **`verdict = pass`** | 修复正确性与零 diff 独立探针通过；同一 a21 + a19 e2e 复跑 **14/14 passed（1.3m）**：A21-1 setup 采集注入 passed、A21-2 upload 注入/删 sidecar 失败并落回登录页、A21-3 origin 闸门、A21-4 浏览器级 origin 守卫、A21-5 无 sessionStorage 的 setup 回归面；A19 9 例无回归 |
| 安全抽查（t7） | 通过 | 全量字节扫描 `DATA_DIR`：token 仅命中 `*.session.json` sidecar（5 个），`pw-auto.db` / runs 工作区 / 报告 / setup 日志 0 命中；spec 只含 `_pwAutoAuthSeedPath` 与 origin 守卫，不含 token；API 响应只回元数据 |

### 2.2 评审与修复闭环（t4 → t8 → t9）

- **t4（review round 1，reviewed t2）：`verdict = needs_revision`** —— 核心目标基本达成，提出 1 个 high + 2 个 medium + 5 个 low，共 **8 条 findings（F1–F8）**：

| ID | 严重度 | 问题 | t9 关闭确认（读码 + 真跑取证） |
|---|---|---|---|
| F1 | high | local-browser CDP 抓取/刷新未传 `allowedDomains`，可能把用户浏览器无关 origin 的 sessionStorage 采入 sidecar/摘要 | 已关闭：`captureStateOf` 第 4 参透传到注入钩子与 CDP 采集；`refresh(systemId)` 传 `requireSystem(...).domains`；`capture()` 不传并在代码 + AUTH.md §13 记录限制；api 新测无关 origin 不落盘/不进摘要 |
| F2 | medium | `verifyStorageState` 的 seed 分支缺单测 | 已关闭：新增 `auth-verify-seed.test.ts` 5 例；api 侧真实 Chromium verify（有 seed → ready+true；坏 sidecar → expired+false+`/login`） |
| F3 | medium | README/USER_GUIDE/SKILL/api-contract 文档仍写不支持或错误码数量滞后 | 已关闭：三处改为「已支持 + sidecar + cli 不支持」；api-contract 错误码 66 项、新增 §16；SKILL.md 295 行 |
| F4 | low | `sessionStorageNotice` 可能超 500 字 | 已关闭：contracts 加 `AUTH_SESSION_NOTICE_MAX_LENGTH` + `clampAuthSessionNotice`，mismatch 文案改计数式（每侧前 3 + 等 N 个）；50 origins × 20 domains 单测 ≤500 |
| F5 | low | api 侧绕过统一读写（超限口径漂移）与死代码 | 已关闭：新增 `readSessionSeedSync`/`writeSessionSeedSync` 共用校验/原子写；api `statusSeedOf`/`writeSeedForProfile` 改用同步版；删除 `updateAuthProfileSessionSeedMeta` 及仓储实现与未用导入；>1 MiB sidecar 在 status 与运行期同判 invalid+notice |
| F6 | low | `system.domains=[]` 时 gate/status/采集口径不一致（status 静默跳过） | 已关闭：契约 D15 统一为「`domains=[]` ≡ 交集为空」——采集不过滤、gate 不注入并告警、status 给同一条 notice；api 新测 gate/status/有交集对照组/`domains=null` 四情形 |
| F7 | low | 契约 §4.4 行号相加式与真实多算 4 行不符；fixture `console.warn` 可能输出绝对路径 | 已关闭：契约改为 `fixturePreambleLines` 并写明原式多算 4 行（实测 0/73/29/98）、新增 D16；`console.warn` 改编译期 basename，单测断言不含路径 |
| F8 | low | `readSessionSeed` 把 EACCES/EISDIR 等读错误静默当 missing | 已关闭：`readFailureOf` 仅 ENOENT → missing，其余 → invalid 带错误码；sync/async 同口径；新增 4 项测试（含目录 EISDIR、sync/async 等价、sync 1 MiB、sync 写盘） |

- **t8（repair round 2）**：完成 F1–F8；门禁 typecheck 5 包 Done，contracts 346 / automation 424 / api 596(+1 skip)。
- **t9（review round 2，reviewed t8）：`verdict = pass`** —— 上述 8 条 findings 全部关闭，未引入回归。t9 独立复跑：typecheck 5 包 Done；contracts 27/346；automation 33/424；api 66/596+1 skip；`parity:check` 一致 + 12 passed；build Done；e2e a21 + a19 **14 passed（1.3m）**。
- **t9 两条非阻塞观察**：
  1. 契约 §4.1 / §4.11 清单滞后（未列 `readSessionSeedSync`、`writeSessionSeedSync`、`AUTH_SESSION_NOTICE_MAX_LENGTH`、`clampAuthSessionNotice`）→ **本次已在契约补齐**（§1.4）。
  2. `verifyStorageState` 返回的 `sessionSeedWarning` 未由 api `verify()` 上抛（契约 §3.4 只要求 `sessionSeedApplied`；同一错误码仍可从 `status.sessionStorageNotice` 看到）→ **不改代码**，列为已知可观测性小缺口与后续项（§5）。

### 2.3 集成收尾全量门禁（t5，2026-12-17 本机真跑）

环境：Node `v24.22.1` / pnpm `11.22.0`；工作区 `pw-auto-framework/`。

| # | 命令 | 退出码 | 结果摘要 |
|---|---|---|---|
| G1 | `pnpm -C pw-auto-framework -r run typecheck` | **0** | 5 个 workspace 项目全部 `Done`：contracts、tests/e2e、automation、apps/web、apps/api（`scope: 5 of 6`，根目录无 typecheck） |
| G2a | `cd pw-auto-framework/packages/contracts && ../../node_modules/.bin/vitest run` | **0** | **Test Files 27 passed (27)，Tests 346 passed (346)**，3.32s |
| G2b | `cd pw-auto-framework/packages/automation && ../../node_modules/.bin/vitest run` | **0** | **Test Files 33 passed (33)，Tests 424 passed (424)**，200.38s（含真实 Chromium setup / verify seed 用例） |
| G2c | `cd pw-auto-framework/apps/api && ../../node_modules/.bin/vitest run` | **0** | **Test Files 66 passed (66)，Tests 596 passed \| 1 skipped (597)**，61.28s |
| G3 | `pnpm -C pw-auto-framework -r run build` | **0** | contracts/automation/api `tsc` Done + apps/web `vite build` Done（`dist/assets/index-p3pUFxjc.js` 784.88 kB / gzip 229.01 kB，仅 chunk 体积提示） |
| G4（附加） | `pnpm --filter @pw-auto/contracts run parity:check` | **0** | `gen-official-surface --check` 一致 + `parity.test.ts` **12 passed (12)**（t9 记录：16 类 / 436 成员 / 39 配置键） |
| E2E（t9 最近一次复跑，非 t5 重复） | `node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts a21-auth-session-storage a19-auth` | **0**（t9） | **14 passed (1.3m)**：A21-1…A21-5 + A19-0…A19-8 |

> 说明：t5 按契约 verify 命令跑了 G1–G3，并加了 G4；e2e 最近一次由 t9 在 t8 修复后复跑（14 passed），t5 未再重复跑 e2e。
> 构建产物与本轮运行副产物已在验证后清理（见 §6）。

### 2.4 新增/关键单测覆盖（对应契约 §6）

- contracts：`auth-session-storage.test.ts` 24 例（seed schema 上限/format 闸门/strict、旧 JSON 兼容、错误码 63→66、notice 截断、value 65536 边界）。
- automation：`session-seed.test.ts` 24 例、`compiler-v5-seed.test.ts` 32 例（零 diff、单次 extend、四组合行号、import 绑定/可执行性、真实 Chromium setup、t11 裁剪）、`auth-verify-seed.test.ts` 5 例、`auth-helpers.test.ts` 扩展。
- api：`auth-session-storage.test.ts` 19 例（upload/422/摘要/状态机/delete+refresh/allowedDomains/>1 MiB/空 domains/真实 Chromium verify/ETMS 量级）、`run-auth-session.test.ts` 6 例（闸门四结论 + 快照与 DB 一致）。

### 2.5 t11 + t12：真实站点验收暴露的缺陷与修复（2026-12-17）

> 背景：t9 通过后首次 ETMS 真实站点验收（t11）暴露两个 P1 缺陷；修复后由 t12 独立复验（真实站点 + vm 裁剪场景 + 门禁），
> `verdict=pass`。完整报告：[verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md](./verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md)。

#### 缺陷 1：采集段未按上限裁剪 → 写出的 sidecar 可能读不回

修复（`packages/automation/src/compiler/sessionSeedFixture.ts` 的 `buildSetupSessionStorageCollectionLines`）：编译期把
`SESSION_SEED_LIMITS` 以字面量 `seedLimits` 嵌入生成代码（单一来源），落盘前**写前裁剪**：

- `name` 空/非字符串/超 256，或 `value` 非字符串/超 `maxValueLength` → **整项丢弃并计数，绝不截断字符串值**；
- 每 origin items 超 200 的部分丢弃并计数；origins 排序后超 50 截到前 50 并计数；
- 序列化文本超 1 MiB 时按 origin 顺序试放，放不下的用二分找该 origin 最多可保留的前缀 items，整条放不下才丢该 origin；
- 有丢弃时 `console.warn` 输出计数（只含 basename，不含绝对路径/value/name）；写文件 `mode: 0o600`；
- **写读一致**：写出的文本保证能被 `readSessionSeed` 读回（同属缺陷 1 的核心症状）。

#### 缺陷 2：单值上限 8192 过小 → ETMS 整份 sidecar 被判 invalid

修复：`SESSION_SEED_LIMITS.maxValueLength` **8192 → 65536（64 KiB）**，其余上限不变（文件 1 MiB、origins 50、每 origin items 200、
name 256、origin 2048）。依据：ETMS 实测 `appUserInfo` **13322** 字符、`routers` **12925** 字符，10–30 KB 的 JSON 值在业务系统很常见；
旧上限下读侧逐项校验会把整份 sidecar 判 `AUTH_SESSION_SEED_INVALID`、闸门不注入（旧 API 进程上原样复现：`present=false` +
notice `期望 string <=8192 字符`）。契约新增 **§9-D17（上限决定）/ §9-D18（写前裁剪）**。

#### 边界测试（t12 独立复算）

| value 长度 | `readSessionSeed`（async） | `readSessionSeedSync` |
|---|---|---|
| 8192（旧上限值） | ok=true | — |
| 8193（旧上限 +1） | ok=true（旧上限不再生效） | — |
| 13322（ETMS `appUserInfo`） | ok=true | — |
| **65536（新上限，边界）** | **ok=true** | **ok=true** |
| **65537（新上限 +1）** | **ok=false（invalid）** | **ok=false** |

真实 ETMS sidecar（37794 B、8 items）在新代码下 `readSessionSeed` / `readSessionSeedSync` 均 `ok=true`。

#### vm 真跑生成采集段（场景 A/B/C）

| 场景 | 构造 | 落盘 | 读回 | 裁剪结果 | 告警 |
|---|---|---|---|---|---|
| **A** 全类型超限 | 55 origins；o0 含 70000 字符 value；o1 含 257 字符 name；o2 含 65536 字符 value；o3 含 205 items | 145,219 B，mode `0o600` | **ok=true** | origins **55→50**；items/origin ≤**200**；超 64 KiB 与超长 name **整项丢弃**；**65536 边界原样保留** | `丢弃超限 items 10 项、origins 5 个；文件：scenarioA.session.json` |
| **B** 总字节 > 1 MiB | 50 origins × 10 items × ~3000 字符 | **1,046,910 B ≤ 1 MiB** | **ok=true** | items **500→340**；origins **50→34**；value 均未截断 | `丢弃超限 items 160 项、origins 16 个；文件：scenarioB.session.json` |
| **C** ETMS 量级（不应裁剪） | token 216 / appUserInfo 13322 / routers 12925 / other 500 | — | **ok=true** | **一项不丢** | **无告警** |

测试增量：automation **424 → 434**（`session-seed` +4、`compiler-v5-seed` +6，含真实 Chromium 集成）、contracts 边界 2 处、
api **596 → 598**（upload ETMS 量级 + 手工放置 37 KB 级 sidecar 的 status/gate）。

#### ETMS 真实站点证据（t12）

| 项 | 证据 |
|---|---|
| 被测系统 / 登录配方 / 业务用例 | `sys_67ff3f9e86a6cc025e810490f74a5b50` / `case_21424cd176230996ae1ccc581a1c089c`（steps，数据集 1 行）/ `case_49d2d065c9583e018565cc9c93e6ffb8`（**无登录步骤**：goto 订单列表 + 断言【查询】按钮） |
| 采集产物 | `.data/auth-profiles/setup-sys_67ff….session.json`：37794 B、sha256 `31d76de6…`、1 origin、8 items（`appUserInfo` 13322 / `routers` 12925） |
| **反向对照（none）** | `run_dd591c6b73288d6a39115ef1f4bc40ee` = **failed**，`error=null`，`auth.resolution=none`；失败截图 `test-failed-1.png`（133,696 B，sha256 `cc7c7797…`）目视确认落在 ETMS 登录页（无【查询】按钮/「订单列表」） |
| **正向（setup）** | `run_cdf24a98546f2d558649e022823f8f91` = **passed**，`resolution=setup`，`sessionStorageInjected=true`（`auth` 与 `authCases[0].plan` 均 true）；stats 1 expected / 0 unexpected；无 `AUTH_SESSION_*` 告警 |
| 状态视图 | 跑前/跑后 `status=ready`、`sessionStorage.present=true`（origins `http://172.31.240.153:8012`）、`sessionStorageNotice=null` |
| 收尾 | 已恢复 `strategy=none`；sidecar 保留作为证据 |

同一业务用例在 `none` 下 failed、切 `setup` 后 passed，且用例**没有任何登录步骤** → 登录态确实由 setup 采集 + 自动注入复用。

#### 过程说明（非代码缺陷）与运维建议

- 首次 setup 复验失败，根因是 8787 上的 API 进程（PID 9544，10:34 启动）早于 t11 代码（`auth.ts` 10:42、`sessionSeedFixture.ts` 10:43），
  Node 直跑 TS **无热加载**，内存里仍是 `maxValueLength=8192`：该进程上 `run_09753827f298f8d7beb4fad501c55b20` = failed、
  `sessionStorageInjected=false`、notice 报 `期望 string <=8192 字符`。重启（PID 2760，11:13:35）后同一 sidecar、同一用例**一次通过**。
- **运维建议**：改代码后必须重启框架 API，建议把「API 启动时间 ≥ 源码 mtime」作为前置检查；
  `preflight-browser-real` 并发跑易偶发 30s 超时（api 首次 1 failed / 597 passed，单跑 1 passed，整套复跑 598 passed + 1 skip），建议与 automation 串行执行。

#### t11 改动文件

`packages/contracts/src/auth.ts`（`maxValueLength` 65536）、`packages/automation/src/compiler/sessionSeedFixture.ts`（裁剪逻辑 + limits 字面量）、
`packages/automation/src/__tests__/{session-seed,compiler-v5-seed}.test.ts`、`packages/contracts/src/__tests__/auth-session-storage.test.ts`、
`apps/api/src/__tests__/auth-session-storage.test.ts`；文档 `docs/SESSION_STORAGE_AUTH_CONTRACT.md`（§2.3/§3.5/§4.1/§2.5/§4.2/§9-D17/D18）、
`docs/AUTH.md` §13；t12 另修 `docs/api-contract.md` §16.2 与设计稿 §4.2 的 65536 残留。

#### 门禁（t12，最终字节）

| # | 命令 | 结果 |
|---|---|---|
| G1 | `pnpm -C pw-auto-framework -r run typecheck` | exit 0，5 个 workspace 项目 Done |
| G2 | contracts vitest | 27 文件 / **346 passed** |
| G3 | automation vitest | 33 文件 / **434 passed**（+10） |
| G4 | api vitest | 66 文件 / **598 passed + 1 skipped**（+2） |
| 零 diff 探针 | 直调编译器 | 无 seed 业务 spec 19 行、setup-only 19 行且无 `node:fs`，未被破坏 |

> t12 按任务未跑 build（避免 `dist/` 撞交付审计文件上限）；build 证据沿用 t5（exit 0）。

---

## 3. 两处有意偏差（实现与设计/契约原文的差异，均被单测锁定）

1. **`specLineOffset` 使用单一来源 `fixturePreambleLines({evidence, seed})`**：契约 §4.4 原「证据包行数 + seed 行数」相加式在 evidence+seed 并存时多算 4 行（合并后 `extend` 的开/闭只保留一份），实测行差 0 / 73 / 29 / 98；实现以单一来源保证 `specLineOffset === 实际行差`，evidence-only 仍等于 `EVIDENCE_FIXTURE_PREAMBLE_LINES`（73），无 seed 零 diff。
2. **摘要不回 sidecar `sha256`**：按契约 §9-D6，档案摘要只回 `hasSessionStorage` / `sessionStorageOrigins` / `sessionStorageBytes` / `sessionStorageCapturedAt` 四个字段；`sha256` 只写审计 detail（设计 §4.8 曾把它列进响应元数据，以此为准）。
3. **采集段写前裁剪 + 单值上限 65536**（t11，契约 §9-D17/D18）：真实站点 ETMS 的 `appUserInfo` 13322 / `routers` 12925 字符超过旧上限 8192，
   旧实现会让读侧把整份 sidecar 判 invalid；现提升到 65536，并在生成采集段落盘前按同一套 `SESSION_SEED_LIMITS` 裁剪
   （超限 item 整项丢弃并计数、items ≤ 200、origins ≤ 50、1 MiB 截断），保证写出的文件一定能被 `readSessionSeed` 读回；**绝不截断字符串值**。

其他实现口径（详见设计稿 §10.2 与契约 §9）：`domains=[]` ≡ 交集为空（D15）；空采集写 `origins: []`（D4）；warning 文案计数式 + 500 字截断且不含绝对路径（D16）；首次 `capture()` 无系统上下文不传 `allowedDomains`，`refresh(systemId)` 才收紧；采集段写前裁剪与 65536 上限（D17/D18，见上）。

---

## 4. 文档一致性核对

| 文档 | 核对点 | 结果 |
|---|---|---|
| `docs/AUTH.md` | §0 能力矩阵（sessionStorage 支持、cli 不支持）；§13 全章：sidecar 路径/结构/上限（`value ≤ 65536` + 写读一致）、`setup`/`local-browser`/`upload`/`cli` 采集、`refresh` 传 domains 与首次 `capture()` 限制、注入/闸门/开关、verify、字段表、错误码表 | ✅ 与实现一致（并用 grep 核对 `captureStorageStateFromCdp`、`sessionSeedPathFor`、`readSessionSeedSync`、`sessionSeedGateOf` 等符号） |
| `skills/pw-auto-test/references/auth-profiles.md` | §0 铁律第 4 条（已支持 + sidecar + cli 不支持 + 三类告警）；§1 端点（status 增 `sessionStorage`/notice、upload 可选 `sessionStorage`）；§2 策略表（sessionStorage → setup 推荐或 local-browser，看 `hasSessionStorage`） | ✅ 与实现一致 |
| `README.md`、`docs/USER_GUIDE.md`、`skills/pw-auto-test/SKILL.md` | 不再写「sessionStorage 不支持」；统一为「已支持 + sidecar 机制 + cli 不支持」；SKILL.md 295 行（≤400） | ✅ |
| `docs/api-contract.md` | 错误码 66 项（标题/基线/决策表/速查表同步）；§16 v5 字段与 sidecar 结构；§16.2 `value ≤ 65536` | ✅（t12 将 §16.2 的 8192 修为 65536） |
| `docs/SESSION_STORAGE_AUTH_CONTRACT.md` | §4.1 补记 `readSessionSeedSync`/`writeSessionSeedSync`；§4.11 补记 `AUTH_SESSION_NOTICE_MAX_LENGTH`/`clampAuthSessionNotice`；§2.3/§3.5/§4.1 数值 65536、§2.5/§4.2 写前裁剪、§9-D17/D18 | ✅（t11/t12 已同步） |
| `docs/DESIGN_SESSION_STORAGE_AUTH.md` | 状态：**已实现（P1+P2）**；§4.2 `value 65536` + 写前裁剪；§10 实施状态：差异 + 真机验收已完成 + 未覆盖项（Web UI、P3 JWT exp / code 模式、已知可观测性小缺口） | ✅（t12/t13 已同步） |
| `docs/verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md` | t12 真机验收 + 裁剪/上限修复报告（366 行） | ✅ 只读引用，未修改 |
| `apps/web/**` | 无 `sessionStorage` 相关消费代码 → Web UI 展示确未做（与契约 N1、设计 §10.3 一致） | ✅ 已核对 |

---

## 5. 非目标、未覆盖项与后续项

**本轮明确未做（非目标/后续）**

1. **Web UI 展示**（契约 N1）：契约字段与后端响应已就绪，但 `apps/web` 未改，尚不展示 origins / 条数 / 采集时间。
2. **P3：JWT `exp` 过期提示**：未做；设计只允许提示级，不得作门禁。
3. **P3：code 模式 seed 注入**：未做；code 模式目前静默忽略 seed（不发射、不告警），需要时可在用户 code 里自行 `addInitScript`。
4. **`cli` / `mcp` 不产 sidecar**：官方 `state-save` 无 sessionStorage；`hasSessionStorage=false`，token 只在 sessionStorage 的站点必须用 `setup` 或 `local-browser`。
5. **不做**：token 自动续期、跨设备同步、多标签/多 origin 增量同步；不改官方 `storageState` 格式、不新增 strategy；不向用户 steps 注入任意 JS。

**已知可观测性小缺口（非阻塞，不改代码）**

- `verifyStorageState` 返回的 `sessionSeedWarning` 未由 api `verify()` 上抛；`verify` 响应按契约 §3.4 只要求 `sessionSeedApplied`，同一错误码仍可通过 `status.sessionStorageNotice` 看到。后续可在 verify 响应中增补可选告警字段。

**运维建议（t12 真机实测）**

1. **改代码后必须重启框架 API**：Node 直跑 TS 无热加载。t12 首次 setup 失败即 8787 旧进程（PID 9544，10:34 启动）未加载 t11 代码（10:42/10:43），
   重启（PID 2760，11:13:35）后同一 sidecar/用例一次通过；建议把「API 启动时间 ≥ 源码 mtime」作为前置检查。
2. **`preflight-browser-real` 并发易偶发**：api 首次整套出现 1 failed / 597 passed（首次探测 30s 未完成），单跑该文件 1 passed（900ms），
   整套复跑 598 passed + 1 skip；建议与 automation 串行执行，避免 Chromium 争用。

**已知边界/风险（设计 §8 原样保留）**

- 只采当前仍打开的 page（弹窗登录后立即关闭可能采不到；后续可在 recipe 期间监听 `context.on('page')`）；
- sessionStorage 是标签页级语义，种子只代表登录那一刻，应用运行中自己轮换的值不受影响；
- 单账号单会话站点（ETMS 即如此）：`setup` 每次 run 重登会挤掉其他会话，并行 run 共用账号会互踢 → 建议独立测试账号或串行执行；
- 首次 `local-browser` `capture()` 无系统上下文，按不过滤采集；需严格限定范围时先建档案再 `refresh` 重采。

---

## 6. 清理记录

- 本轮集成只改文档：`docs/DESIGN_SESSION_STORAGE_AUTH.md`（状态 + §10）、`docs/SESSION_STORAGE_AUTH_CONTRACT.md`（§4.1/§4.11 补记）、新增 `docs/SESSION_STORAGE_AUTH_DELIVERY.md`。未改 `packages/**`、`apps/**`、`tests/**`。
- 跑完 build 与测试后已删除本次产生的构建/运行副产物（均属 `.gitignore`）：
  - `pw-auto-framework/apps/api/dist`
  - `pw-auto-framework/apps/web/dist`
  - `pw-auto-framework/packages/contracts/dist`
  - `pw-auto-framework/packages/automation/dist`
  - `pw-auto-framework/tests/e2e/test-results`
  删除后已确认这些目录不存在；未新增其他临时文件（未创建一次性脚本或临时报告）。
- **未删除/未修改** verifier 产物：`tests/e2e/**`、`docs/verification/SESSION_STORAGE_AUTH_VERIFICATION.md`；未删除任何他人文件。
- **t13 收口（2026-12-17）**：仅改本文件与设计稿 §10；复核 5 个 `dist`/`test-results` 目录仍不存在；`git status` 为 41 个已跟踪文件修改 +
  15 个新增（其中 3 份为 verifier 报告），无临时脚本残留；`.tmp` 由 captain 另行清理。t12 按任务未跑 build（typecheck 覆盖 `tsconfig.json` 与 `tsconfig.test.json`）。

### 6.1 t13 文档一致性自检（grep 实测）

```bash
cd pw-auto-framework
grep -rn '8192' docs/SESSION_STORAGE_AUTH_CONTRACT.md docs/api-contract.md docs/AUTH.md \
        docs/DESIGN_SESSION_STORAGE_AUTH.md docs/SESSION_STORAGE_AUTH_DELIVERY.md
grep -rc '65536' docs/SESSION_STORAGE_AUTH_CONTRACT.md docs/api-contract.md docs/AUTH.md docs/DESIGN_SESSION_STORAGE_AUTH.md
```

| 检查项 | 实测结果 |
|---|---|
| `8192`（sessionStorage 语境） | 命中 **全部为「由 8192 提升」类决策溯源文字**或 t11/t12 缺陷叙述（契约 §2.3/§9-D17、api-contract §16.2、设计稿 §4.2/§10.2、本文件）；**无一处作为生效上限** |
| `8192`（非 sessionStorage） | `packages/contracts/src/{actions,dataset,step,semantic,nl}.ts`、`apps/web/src/lib/*`、`skills/pw-auto-test/{scripts/workspace.mjs,references/*}` 中的**数据集单元格 / 动作 value / 语义参数**上限 —— 与侧路种子无关，未改动 |
| `65536` 四处齐全 | 契约 **4** 处（§2.3 上限表 / §3.5 schema / §4.1 limits / §9-D17）、api-contract **1** 处（§16.2）、AUTH.md **1** 处（§13）、设计稿 **4** 处（§4.2 表 / §4.2 裁剪指引 / §4.2 溯源 / §10.2 第 8 条） |
| 契约 §9 决策表条数 | 以 `D\d+` 开头的表格行共 **18** 条（D1–D18；D17 上限、D18 写前裁剪） |
| 设计稿 §4.2 数值 | `value 长度 = 65536（64 KiB；t11 由 8192 提升，见契约 §9-D17）`，表下含写前裁剪指引 ✅ |
| 构建副产物 | `apps/api/dist`、`apps/web/dist`、`packages/contracts/dist`、`packages/automation/dist`、`tests/e2e/test-results` 均**不存在** ✅ |
| `git status` | 41 `M` + 15 `??`（含 3 份 verifier 报告），无临时脚本/探针目录残留 ✅ |
