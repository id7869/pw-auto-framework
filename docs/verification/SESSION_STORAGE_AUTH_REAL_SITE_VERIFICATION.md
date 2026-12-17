# sessionStorage 种子裁剪与上限修复 · 真实站点独立验证（t12）

> 验证者：verifier（独立验证身份；不采信 t11 自述，全部结论来自本机复现 + ETMS 真实站点实跑）
> 时点：2026-12-17 11:04–11:35（Asia/Shanghai）
> 验证对象：t11 的两个 P1 缺陷修复——①采集段未按上限裁剪（写出的文件可能读不回）②单值上限 8192 过小
> 依据：`docs/DESIGN_SESSION_STORAGE_AUTH.md`、`docs/SESSION_STORAGE_AUTH_CONTRACT.md`、`docs/AUTH.md`
> 工具链：Node `v24.22.1` / pnpm `11.22.0` / vitest `5.1.0` / @playwright/test `1.65.0`
> 真实站点：ETMS 快递运输管理系统(测试) `http://172.31.240.153:8012`（system `sys_67ff3f9e86a6cc025e810490f74a5b50`）

---

## 0. 结论

**`verdict = pass`。**

| 验收项 | 结论 |
|---|---|
| 缺陷复现（旧 8192 拒绝 / 新 65536 接受，ETMS 真实 sidecar） | ✅ 复现成立，修复有效 |
| 采集段裁剪正确性（超 64 KiB value / >200 items / >50 origins / >1 MiB） | ✅ 落盘文件全部可读回，丢弃有可见计数 |
| 新上限 65536 的契约与文档一致性（5 处落点） | ✅ 全部 65536，无残留 |
| **ETMS 真实站点**：none 反向 → setup 正向 | ✅ none `failed` 落登录页（截图佐证）；setup `passed` + `sessionStorageInjected=true` + `status.sessionStorage.present=true` |
| 门禁（typecheck 5 包 + 三包 vitest） | ✅ 全绿（contracts 346 / automation 434 / api 598+1 skip） |
| 无 seed 零 diff / setup-only 零 diff | ✅ 未被破坏 |

> ⚠️ **过程说明（不是代码缺陷）**：首次 ETMS setup 复验失败，根因是 8787 上的 API 进程（PID 9544，10:34 启动）早于 t11 完成，
> Node 直跑 TS 源码**无热加载**，进程内存里仍是 `maxValueLength=8192`。改用 11:13:35 启动的新实例（PID 2760，已加载 t11 代码）后，
> 同一 sidecar、同一用例一次通过。详见 §4.3，旧进程证据已留存。

---

## 1. 缺陷 1 + 2 复现：ETMS 真实 sidecar 在新旧上限下的判定差异

被验证的真实文件（t11 采集产物，本轮 setup 重跑后重新生成，字节数不变）：

```
.data/auth-profiles/setup-sys_67ff3f9e86a6cc025e810490f74a5b50.session.json
size  = 37794 B      sha256 = 31d76de67ebfd339e2d021d3690cb905d93bca257738d7c950e9ced2918b586f
format= pw-auto-session-storage/1   source = setup
origins = 1 (http://172.31.240.153:8012)   items = 8
```

| item | value 长度 |
|---|---|
| `token` | 216 |
| `shipCalWeightRound` | 779 |
| `shipCalRangeName` | 1089 |
| `shipCalContinueName` | 587 |
| `shipCalMinOrMax` | 547 |
| **`appUserInfo`** | **13322** |
| **`routers`** | **12925** |
| `shipCalType` | 738 |

独立复算（一次性脚本直调 `readSessionSeed` / `readSessionSeedSync`，未改产品码）：

```
== real ETMS sidecar ==
items: token:216, shipCalWeightRound:779, shipCalRangeName:1089, shipCalContinueName:587,
       shipCalMinOrMax:547, appUserInfo:13322, routers:12925, shipCalType:738
old maxValueLength=8192 would reject items: appUserInfo:13322, routers:12925
=> simulated old read verdict: INVALID (AUTH_SESSION_SEED_INVALID)
current readSessionSeed     ok= true sizeBytes=37794 origins=1 items=8
current readSessionSeedSync ok= true sizeBytes=37794
```

**旧上限的实际后果（真实站点事故复现）** —— 本轮在**旧进程**上确实观测到了同一现象：

```
GET /api/v1/auth/status?systemId=sys_67ff… →
{"status":"ready","sessionStorage":{"present":false,"origins":[],"capturedAt":null},
 "sessionStorageNotice":"AUTH_SESSION_SEED_INVALID：sessionStorage 侧路种子不可用：
  setup-sys_67ff….session.json（格式校验未通过（origins.0.items.5.value：数值过大：期望 string <=8192 字符））；按无种子继续"}
```

`origins.0.items.5` 正是 `appUserInfo`（13322 字符）。旧上限下整份 sidecar 被逐项校验判 invalid → 闸门不注入 → 业务用例失败。

### 1.1 边界：`maxValueLength = 65536`

| value 长度 | `readSessionSeed`（async） | `readSessionSeedSync` |
|---|---|---|
| 8192（旧上限值） | ok=true | — |
| 8193（旧上限 +1） | ok=true（证明旧上限不再生效） | — |
| 13322（ETMS `appUserInfo`） | ok=true | — |
| **65536（新上限，边界）** | **ok=true** | **ok=true** |
| **65537（新上限 +1）** | **ok=false，reason=invalid** | **ok=false** |

拒绝文案（脱敏、只含文件名，不含值/绝对路径）：
`sessionStorage 侧路种子不可用：seed-65537.session.json（格式校验未通过（origins.0.items.0.value：数…`

---

## 2. 缺陷 1 复现与修复：采集段写前裁剪

### 2.1 生成代码确实内嵌了 limits 与裁剪逻辑

直调 `buildAuthSetupSpec`（未改产品码）取出生成代码中的常量：

```
limits literal: {"maxBytes":1048576,"maxOrigins":50,"maxItemsPerOrigin":200,"maxNameLength":256,"maxValueLength":65536}
has trim logic: true (droppedItems) | has warn: true (已按上限裁剪) | write mode 0600: true
```

→ 生成代码用的就是 `SESSION_SEED_LIMITS` 的**字面量快照**（单一来源），不是另抄一份数字。

### 2.2 真跑生成代码（vm 沙箱执行生成的采集段，再交给真实 `readSessionSeed`）

| 场景 | 构造 | 落盘 | `readSessionSeed` | 裁剪结果 | 告警 |
|---|---|---|---|---|---|
| **A** 全类型超限 | 55 origins；o0 含 70000 字符 value；o1 含 257 字符 name；o2 含 65536 字符 value；o3 含 205 个 items | 145,219 B，mode `0o600` | **ok=true** | origins **55→50**；items/origin 最大 **200**；`over-64k` 与超长 name **均未落盘**；**65536 边界的 item 原样保留**（长度 65536）；o3 的 bulk items 保留 197 项 | `丢弃超限 items 10 项、origins 5 个；文件：scenarioA.session.json` |
| **B** 总字节 > 1 MiB | 50 origins × 10 items × ~3000 字符 | **1,046,910 B ≤ 1 MiB** | **ok=true** | origins 50→**34**，items 500→**340**，value 均未截断（max 3004） | `丢弃超限 items 160 项、origins 16 个；文件：scenarioB.session.json` |
| **C** ETMS 量级（不应裁剪） | 216 / 13322 / 12925 / 500 字符 | — | **ok=true** | **一项不丢**（`token:216, appUserInfo:13322, routers:12925, other:500`） | **无告警** |

关键点逐条核对：

- **写读一致**：三个场景的落盘文件都能被真实 `readSessionSeed` 读回（`ok=true`），缺陷 1 的核心症状「写出的文件读不回」不再复现；
- **绝不截断字符串值**：超 64 KiB 的项是**整项丢弃**（`over-64k` 不在落盘结果里），65536 边界的项**长度原样 65536**；
- **计数可见**：告警文本含 `items N 项、origins M 个`，且只含 `basename`（`scenarioA.session.json`）——**不含绝对路径、不含任何 value/name**；
- **写权限**：`mode: 384`（= `0o600`）随 `writeFileSync` 传入。

> 说明：首次跑场景 A/B 时我漏传 `allowedDomains` 且把多个 origin 都放在 `example.com` 下，被「同 origin 只取首个非空 page」规则去重，
> 导致 origins=0 的空种子。已修正探针（不传 domains + 每个 origin 用独立 host）后重跑，得到上表结果。这是**我的探针错误**，不是产品缺陷。

---

## 3. 契约与文档一致性（5 处落点全部 65536）

| # | 落点 | 内容 | 结论 |
|---|---|---|---|
| 1 | `docs/SESSION_STORAGE_AUTH_CONTRACT.md:108`（§2.3 上限表） | `65536（64 KiB；t11 由 8192 提升，见 §9-D17）` | ✅ |
| 2 | `docs/SESSION_STORAGE_AUTH_CONTRACT.md:870`（§9-D17 决策） | 提升理由 + ETMS 实测 13322/12925 + 其余上限不变 | ✅ |
| 3 | `docs/api-contract.md:421`（§16.2 侧路种子） | `value ≤ 65536（…t11 由 8192 提升…）` | ✅ **本轮由我修复**（原为 8192，t11 inScope 未含该文件） |
| 4 | `docs/AUTH.md:271`（§13 侧路种子） | `value ≤ 65536（64 KiB；…ETMS 的 appUserInfo 13322 / routers 12925）` | ✅ |
| 5 | `docs/DESIGN_SESSION_STORAGE_AUTH.md:132`（§4.2 约束表） | `65536（64 KiB；t11 由 8192 提升，见契约 §9-D17）` | ✅ **本轮由我修复**（原为 8192），并补写前裁剪指引（见下） |

本轮在设计稿 §4.2 表下新增的写前裁剪指引（与实现语义对齐，不只是改数字）：

> 空/超长 `name`（>256）或超长 `value`（>`maxValueLength`=65536）的 item **整项丢弃并计数（绝不截断字符串值）**；
> 每 origin items 最多 200；origins 排序后最多 50；序列化文本超过 1 MiB 时从尾部逐项丢弃 items、整条丢弃 origins；
> 有丢弃时 `console.warn` 输出计数（只含文件名）。**保证采集段写出的文件一定能被 `readSessionSeed` 读回。**

### 3.1 残留扫描

```bash
grep -rn "8192" docs/SESSION_STORAGE_AUTH_CONTRACT.md docs/api-contract.md docs/AUTH.md docs/DESIGN_SESSION_STORAGE_AUTH.md
```

剩余 4 条 8192 命中**全部是决策溯源文字**（「t11 由 8192 提升」/「D17 …是否仍为 8192」），**无一处作为生效上限**。

非 sessionStorage 的 8192（`packages/contracts/src/actions.ts`、`dataset.ts`、`step.ts`、`semantic.ts`、`nl.ts`、
`skills/.../action-catalog.md`、`data-driven.md`、`workspace-layout.md`、`docs/SEMANTICS.md`、`docs/USER_GUIDE.md:136`）
属于**数据集单元格 / 动作 value / 语义参数默认值**上限，与侧路种子无关，**不应改动**（已确认未误改）。

### 3.2 测试覆盖（旧量级与新边界各有）

| 文件 | 覆盖 |
|---|---|
| `packages/contracts/src/__tests__/auth-session-storage.test.ts:94-100,161-162` | schema 边界：13322 / 12925 / 65536 通过、65537 拒绝；`SESSION_SEED_LIMITS.maxValueLength === 65536` |
| `packages/automation/src/__tests__/session-seed.test.ts:370-436` | ETMS 量级 write→read 往返；65536 边界；超 65536 丢弃且 warning 含 `value ≤ 65536`；文件仍可读 |
| `packages/automation/src/__tests__/compiler-v5-seed.test.ts:459-467,591` | 生成代码裁剪逻辑；vm 执行采集段（ETMS 量级不丢 / 超限丢弃 + 计数 / items 205→200 / origins 55→50 / 超 1 MiB 截断）；真实 Chromium 集成 |

---

## 4. ETMS 真实站点复验

### 4.1 前置：环境与服务

| 项 | 值 |
|---|---|
| 被测系统 | `sys_67ff3f9e86a6cc025e810490f74a5b50`（ETMS快递运输管理系统(测试)，domains `['172.31.240.153']`） |
| 登录配方 | `case_21424cd176230996ae1ccc581a1c089c`（steps；数据集 `ds_f991c55d78584a4fc53842cf08fa8c9f`，1 行启用） |
| 业务用例 | `case_49d2d065c9583e018565cc9c93e6ffb8`「ETMS-验收-无登录步骤直开订单列表」（`goto #/order/list` + 断言【查询】按钮 + 「订单列表」文本） |
| API | 本机 `127.0.0.1` 端口 `8787`（`PW_DATA_DIR=.data`），**11:13:35 启动的新进程（PID 2760）**，已加载 t11 修复代码 |
| 站点连通性 | `curl http://172.31.240.153:8012/` → HTTP 200 |

### 4.2 升级门禁处理（如实记录）

该业务用例已有 2 次失败历史，直接 `POST /runs` 会返回 `409 HEAL_ESCALATION_REQUIRED`。
按框架设计先登记升级再重跑（两次登记链）：

```
POST /runs → 409 HEAL_ESCALATION_REQUIRED
  details: nextChannel=dispatch（role 已连续失败 2 次）
POST /runs/run_2f1ebd14…/escalations {channel:"dispatch"} → 201（round 2）
…
POST /runs → 409  details: nextChannel=coord（dispatch 已连续失败 2 次）
POST /runs/run_09753827…/escalations {channel:"coord"} → 201（round 3）
```

之后两轮运行正常创建。**这是框架的既有门禁行为，不是本次缺陷**。

### 4.3 首次失败的根因（旧进程，非代码缺陷）

| 项 | 证据 |
|---|---|
| 旧 API 进程 | PID 9544，`CreationDate = 2026/12/17 10:34:11`，`CommandLine = node apps/api/src/main.ts` |
| t11 代码写盘时间 | `packages/contracts/src/auth.ts` mtime **10:42:14**、`sessionSeedFixture.ts` **10:43:36** → **晚于**进程启动 |
| 现象 | 该进程上 setup run `run_09753827f298f8d7beb4fad501c55b20` = `failed`，`sessionStorageInjected=false`，notice 报 `期望 string <=8192 字符` |
| 处理 | `taskkill /F /PID 9544` → 用当前源码在 8787 重新启动（PID 2760，11:13:35） |
| 复验 | 同一 sidecar、同一用例，**一次通过**（§4.4） |

结论：Node 直跑 TS 源码无热加载，旧进程内存里仍是 8192 常量。**这是验证环境的进程陈旧问题，不是 t11 代码缺陷**；
旧进程的完整证据已另存（`t12-probe/out/etms-result-stale-api.json`、`none-control-stale-api.png`）。

### 4.4 反向对照（strategy=none）

```
run_dd591c6b73288d6a39115ef1f4bc40ee  status = failed   error = null
auth = {"strategy":"none", … "resolution":"none"}
warnings = ["产物 playwright.config.ts 含敏感路径，已跳过索引（case-0）"]
item: outcome=unexpected
error(截取): await expect(page.getByRole("button", { name: "查询" })).toBeVisible({ timeout: 30000 });
             at …case_49d2…spec.ts:90:64
```

失败截图（`test-failed-1.png`，133,696 B，sha256 `cc7c7797…`）经**目视确认落在 ETMS 登录页**：
页面为「ETMS管理平台」登录表单 + 「重庆医药（集团）股份有限公司版权所有©2026」页脚，**没有【查询】按钮、没有「订单列表」**
——与断言失败位置一致，反向对照成立。

### 4.5 正向（strategy=setup）

策略写入：

```
PUT /api/v1/systems/sys_67ff…/auth
{ strategy:"setup", loginCaseId:"case_21424cd176230996ae1ccc581a1c089c", localSource:"cdp",
  allowLocalBrowser:false, autoRefresh:true, enabled:true, injectSessionStorage:"auto" }
→ 200
```

**预跑状态**（证明读侧已认这份 37794 B 的 sidecar）：

```json
{"status":"ready",
 "sessionStorage":{"present":true,"origins":["http://172.31.240.153:8012"],
                   "capturedAt":"2026-12-17T03:11:21.769Z"},
 "sessionStorageNotice":null}
```

业务用例运行：

```
run_cdf24a98546f2d558649e022823f8f91   status = passed
auth = {"strategy":"setup", … "resolution":"setup", "sessionStorageInjected": true}
authCases[0].plan = {"strategy":"setup", … "sessionStorageInjected": true}
warnings = ["产物 playwright.config.ts 含敏感路径，已跳过索引（case-0）"]   ← 无任何 AUTH_SESSION_* 告警
stats = {"expected":1,"unexpected":0,"flaky":0,"skipped":0,"durationMs":7278}
```

**跑后状态**（setup 重跑采集后，sidecar 新鲜）：

```json
{"status":"ready",
 "sessionStorage":{"present":true,"origins":["http://172.31.240.153:8012"],
                   "capturedAt":"2026-12-17T03:15:46.286Z"},
 "sessionStorageNotice":null}
```

**副作用核对**：同一用例在 `strategy=none` 下 `failed`、切 `setup` 后 `passed`，且该用例**没有任何登录步骤**——
证明登录态确实由 setup 采集 + 自动注入复用，而不是用例自己登录。

### 4.6 收尾：恢复 ETMS 策略 + 保留证据

```
PUT /auth { strategy:"none", loginCaseId:null, … } → 200
GET  /auth  → {"strategy":"none","profileId":null,"loginCaseId":null,…}   ← 已恢复
```

sidecar 保留（**未被删除**，作为证据）：

```
.data/auth-profiles/setup-sys_67ff3f9e86a6cc025e810490f74a5b50.session.json
37794 B   mtime 2026-12-17 11:15   sha256 31d76de67ebfd339e2d021d3690cb905d93bca257738d7c950e9ced2918b586f
```

---

## 5. 门禁（在最终字节上真跑）

| # | 命令 | 退出码 | 结果 |
|---|---|---|---|
| G1 | `pnpm -C pw-auto-framework -r run typecheck` | **0** | 5 of 6 workspace projects 全部 `Done`（contracts / tests-e2e / automation / apps/web / api） |
| G2 | `cd packages/contracts && ../../node_modules/.bin/vitest run` | **0** | **27 文件 / 346 passed** |
| G3 | `cd packages/automation && ../../node_modules/.bin/vitest run` | **0** | **33 文件 / 434 passed**（237.62s；较 t9 的 424 **+10**，即 t11 新增的裁剪/上限用例） |
| G4 | `cd apps/api && ../../node_modules/.bin/vitest run` | **0** | **66 文件 / 598 passed + 1 skipped**（较 t9 的 596 **+2**） |

### 5.1 一次环境性假失败（已排除）

首次跑 api 时 `preflight-browser-real.test.ts`（真实浏览器探测）报 `unavailable:true`（首次探测 30s 未完成）：
`1 failed | 597 passed`。单独复跑该文件 → **1 passed（900ms）**；随后整套复跑 → **598 passed + 1 skipped，exit 0**。
判定：本机 Chromium 争用导致的偶发，**不是代码缺陷**（与 t10 观测到的同一现象同源）。
最终门禁数字以整套复跑为准。

### 5.2 零 diff 不变式（未被 t11 破坏）

直调编译器（一次性脚本）：

```
business no-fixture : lines=19  imports= `import { test, expect } from '@playwright/test';`
                      contains fixture= false
business seed       : imports= `test as pwAutoBaseTest` + `fs`   | extends= 1
setup-only          : lines=19  imports= `import { test, test as setup, expect } …`
                      has node:fs= false | has sessionStorage= false     ← setup-only 零 diff 保住
setup+collect       : lines=88  imports= + `import fs from 'node:fs';`  | trim logic= true
```

→ 无 seed 的业务 spec 仍与基线形态一致（19 行、单行 import、无 fixture）；**setup-only 仍不引入 `fs`/sessionStorage**（t6 的零 diff 纪律保持）；
只有「配置了采集段的 setup spec」才多 1 行 `import fs` 并携带裁剪逻辑。

### 5.3 本轮未跑 build

按任务要求未跑 `build`（会生成 `dist/`，抵触 delivery 审计 200 文件上限）；typecheck 已覆盖 `tsconfig.json` 与 `tsconfig.test.json` 两套类型面。

---

## 6. 本轮我改动的文件（inScope）

| 文件 | 改动 | sha256（改后） |
|---|---|---|
| `docs/api-contract.md:421` | `value ≤ 8192` → `≤ 65536（64 KiB；t11 由 8192 提升，见契约 §9-D17）` | `190f3257c9826e2200ead5c6de6f5a024529b81fc1fe2e183515b1c0f6cb93cb` |
| `docs/DESIGN_SESSION_STORAGE_AUTH.md` | §4.2 `value 长度 8192 → 65536`；表下新增写前裁剪指引 + 上限溯源（captain 裁决 (a) 加 inScope） | `2648d8de17f2175ee86184aadf1f0b2681c0418439118d307ece89bb82cb34a1` |
| `docs/verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md` | 本文件（新增） | — |

未触碰 `packages/**`、`apps/**`、`tests/e2e/**`（`git status --porcelain -- packages apps` 仍为 t11 的 39 项，与验证前一致）。
代码树摘要（供后续绑定）：`c0b847fdd32c7577b1e5ee59fb805236b008668e5ba6d8ea59531a17d4fb0977`（402 文件，排除 node_modules/dist/test-results）。

---

## 7. 复跑指引

```bash
cd pw-auto-framework

# 0) 关键：确认 8787 上的 API 是**当前源码**启动的（Node 直跑 TS 无热加载）
netstat -ano | grep ":8787.*LISTENING"        # 取 PID
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"ProcessId=<PID>\" | Select-Object CreationDate,CommandLine"
# 若 CreationDate 早于 packages/contracts/src/auth.ts 的 mtime → taskkill 后重启：node apps/api/src/main.ts

# 1) 缺陷复现（旧上限 vs 新上限，读真实 sidecar）
node -e "…readSessionSeed('.data/auth-profiles/setup-sys_67ff3f9e86a6cc025e810490f74a5b50.session.json')…"   # ok=true
# 边界：65536 通过 / 65537 invalid

# 2) 采集段裁剪：vm 执行生成采集段 → 落盘 → readSessionSeed 必须 ok=true，且 console.warn 含计数
# 3) ETMS 真实站点
PUT /api/v1/systems/sys_67ff…/auth {strategy:"setup", loginCaseId:"case_21424cd176230996ae1ccc581a1c089c", …}
POST /api/v1/runs {target:{kind:"case",caseId:"case_49d2d065c9583e018565cc9c93e6ffb8"}}   # 若 409 先登记 escalations
# 期望：passed + auth.sessionStorageInjected=true + status.sessionStorage.present=true
PUT /api/v1/systems/sys_67ff…/auth {strategy:"none"}     # 收尾务必恢复

# 4) 门禁
pnpm -C pw-auto-framework -r run typecheck
(cd packages/contracts && ../../node_modules/.bin/vitest run)
(cd packages/automation && ../../node_modules/.bin/vitest run)
(cd apps/api && ../../node_modules/.bin/vitest run)      # 勿与 automation 并发，避免 Chromium 争用
```

---

## 8. 结论与后续

- t11 的两个 P1 缺陷**均已修复且经真实站点验证**：侧路种子在 ETMS 这种「token + 13 KB 用户信息 + 12 KB 路由表只在 sessionStorage」
  的站点上，能采集、能落盘、能被读回、能被注入，业务用例删掉登录步骤后仍然通过。
- 采集段写前裁剪与读侧上限**共用同一套 `SESSION_SEED_LIMITS`**，写出的文件保证可读回；丢弃有可见计数且不泄漏值/路径。
- 上限与裁剪规则在**契约、api-contract、AUTH.md、设计稿**四处一致（本轮补掉 api-contract 与设计稿两处残留）。
- **遗留（非阻塞）**：①ETMS 为单账号单会话站点，setup 重登会挤掉其它会话（设计 §8 已记）；②验证环境的 API 进程需在代码更新后重启，
  建议后续在 CI/agent 流程里把「API 启动时间 ≥ 源码 mtime」作为前置检查；③`preflight-browser-real` 在并发跑时偶发超时，建议串行执行。

**`verdict = pass`。**
