# sessionStorage 登录态适配（P1+P2）独立验证报告（t3 首轮 → t7 复验）

> 验证者：verifier（独立验证身份，不引用实现方自测结论，另建真实 e2e 场景取证）
> 时点：首轮 t3 2026-12-16 15:32–16:05；复验 t7 2026-12-16 16:31–16:45（Asia/Shanghai）
> 依据：[DESIGN_SESSION_STORAGE_AUTH.md](../DESIGN_SESSION_STORAGE_AUTH.md)、[SESSION_STORAGE_AUTH_CONTRACT.md](../SESSION_STORAGE_AUTH_CONTRACT.md)
> 工具链：Node `v24.22.1` / pnpm `11.22.0` / @playwright/test `1.65.0` / vitest `5.1.0`
>
> **复验结论（t7，最终）：`verdict = pass`。** t6 已修复 t3 报出的 blocker（`auth.setup.ts` 采集段缺 `import fs`）；
> 复验中门禁 1–4 全绿，独立 e2e 14/14 通过（a21 5 例含 A21-1 setup 采集注入、A21-5 setup 回归面；a19 9 例），
> 安全抽查（seed 值只在 sidecar）通过。详见 **§9 第二轮复验**。
>
> 首轮 t3 结论（留档）：`verdict = needs_revision`——门禁与 P2 路径通过，但 §3 发现 blocker：生成的 `auth.setup.ts` 采集段引用了未导入的 `fs`，
> 导致 **所有 `setup` 策略运行必然失败**（不止 sessionStorage 站点）。t6 已修复（§9）。

---

## 0. revision 绑定

| 凭据 | 值 |
|---|---|
| HEAD | `7d7adb6da3f5b61e1c0a346b588e8c8e31933e9a` |
| `git status --porcelain` 项数 | 开跑前 **42**（t2 交付）→ 收尾后 **48**（t2 42 + 本次新增 6：`tests/e2e` 4 改 + 1 新 spec + 本报告） |
| 验证工作区 | `pw-auto-framework/`（Windows，本地 Chromium `chromium-1254`） |

本次验证**未修改** `packages/` 与 `apps/`（契约 out-of-scope）：改动只落在
`tests/e2e/**` 与 `docs/verification/**`。缺陷定位通过「编译产物 + 官方 CLI 直跑 + 单行补丁反证」完成，不依赖改产品代码。

---

## 1. 首轮门禁（t3，真跑，退出码取自实际命令；复验数字见 §9.1）

| # | 门禁 | 命令 | 退出码 | 关键数字 |
|---|---|---|---|---|
| G1 | 类型检查 | `pnpm -C pw-auto-framework -r run typecheck` | **0** | 5 个 workspace 包全部 `Done`（contracts / automation / api / web / e2e） |
| G2a | contracts 单测 | `cd packages/contracts && ../../node_modules/.bin/vitest run` | **0** | **27 文件 / 344 passed** |
| G2b | automation 单测 | `cd packages/automation && ../../node_modules/.bin/vitest run` | **0** | **32 文件 / 411 passed**（163.13s） |
| G2c | api 单测 | `cd apps/api && ../../node_modules/.bin/vitest run` | **0** | **66 文件 / 590 passed + 1 skipped**（72.12s） |
| G3 | 构建 | `pnpm -C pw-auto-framework -r run build` | **0** | contracts/automation/api `tsc` Done + web `vite build` Done（`dist` 784.88 kB，仅 chunk 体积提示） |
| G4 | 契约/能力面漂移 | `pnpm --filter @pw-auto/contracts run parity:check` | **0** | 官方清单一致（16 类 / 436 成员 / 39 配置键）+ parity 12 passed |

### 1.1 新增 sessionStorage seed 相关单测（首轮 t3 逐条确认真实存在并通过；t7 增至 automation 414）

| 包 | 文件 | 用例数 | 关键断言（本次抽查确认） |
|---|---|---|---|
| contracts | `auth-session-storage.test.ts` | 22 | seed schema 上限/`format` 闸门/`.strict()`、旧 JSON 兼容（C5）、`ERROR_CODES` 63→66 |
| automation | `session-seed.test.ts` | 16 | `sessionSeedPathFor`、`readSessionSeed` 三分支、`writeSessionSeed` 原子写+0600、域名交集 |
| automation | `compiler-v5-seed.test.ts` | 18 | 零 diff（无 seed 逐字节不变）、单次 `extend`、四组合 `specLineOffset`、`import` 形态、setup 采集段内容 |
| api | `auth-session-storage.test.ts` | 11 | upload 可选 seed / 422 `AUTH_SESSION_SEED_INVALID` / 摘要只回元数据 / 状态机不变 / delete+refresh 联动 |
| api | `run-auth-session.test.ts` | 6 | run 闸门四种结论 + `sessionStorageInjected` 与 DB 列一致 |

> 单测层面这些断言**都是绿的**，但见 §3：首轮单测只断言生成文本**含**采集段，未断言采集段依赖的 `fs` 已导入——
> 这正是 blocker 逃过 411 条 automation 单测的原因（t6 已补 F2 防线，见 §9.4）。

---

## 2. 独立复算的两处「有意偏差」（不复述实现方结论）

### 2.1 `specLineOffset` 单一来源（契约 §4.4 的加法式在 evidence+seed 并存时多算 2 行）

用一次性脚本直接调 `compileCaseSnapshot`，四组合实测「产物行数 − 无 fixture 基线行数」与 `specLineOffset` 对比：

```
{"evidence":false,"seed":false,"delta":0,  "specLineOffset":0,  "match":true}
{"evidence":true, "seed":false,"delta":73, "specLineOffset":73, "match":true}
{"evidence":false,"seed":true, "delta":29, "specLineOffset":29, "match":true}
{"evidence":true, "seed":true, "delta":98, "specLineOffset":98, "match":true}
```

**判定：实现的不变式（offset === 实际行差）成立，实现方对契约 §4.4 加法式的修正是必要的**；
evidence-only 仍等于 `EVIDENCE_FIXTURE_PREAMBLE_LINES`（73），无 fixture 为 0，零 diff 纪律未被破坏。

### 2.2 摘要不回 sidecar sha256（契约 §9-D6）

抽查 `POST /api/v1/auth/profiles` 与 `GET /api/v1/auth/profiles` 响应：4 个元数据字段（`hasSessionStorage` /
`sessionStorageOrigins` / `sessionStorageBytes` / `sessionStorageCapturedAt`）恒填，`sessionStorageSha256` **不存在**；
sha256 只出现在审计 detail。与契约 §9-D6 一致。

---

## 3. 独立 e2e 场景（真实 API + 真实引擎 + 真实 Chromium）

新增 `tests/e2e/specs/a21-auth-session-storage.spec.ts`（5 个用例），并给 fixture 站点补了
`/session-login`（提交时**只** `sessionStorage.setItem`，不写任何 cookie）与
`/session-protected`（页面脚本只认 sessionStorage，缺失即 `location.replace` 回登录壳页）。

命令（自动拉起 fixture 4174 + API 8787 + Vite 4173，干净 `DATA_DIR`）：

```bash
cd pw-auto-framework
node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts a21-auth-session-storage a19-auth
```

结果：**12 passed / 2 failed（1.5m）**。

| # | 场景 | 结果 | 取证 |
|---|---|---|---|
| A21-1 | `setup` 策略：登录配方只写 sessionStorage → 采集 sidecar → 业务 steps 注入后通过 | **FAIL (blocker)** | run `status=error`，`error.code=AUTH_SETUP_FAILED`；见 §4 |
| A21-2 | upload 种子 + local-browser：注入后通过；**删 sidecar 后同一用例失败**且落回登录页 | **PASS** (19.9s) | 正向 run `passed` + `sessionStorageInjected=true`；删 sidecar 后 run `failed` + `sessionStorageInjected=false`；「落回登录页」探针 run `passed` |
| A21-3 | 运行期 origin 闸门：sidecar origins 与 `system.domains` 无交集 → 不注入 + 告警 | **PASS** (10.9s) | run `failed`、`sessionStorageInjected=false`、warnings 含 `AUTH_SESSION_ORIGIN_MISMATCH`、落回登录页探针 `passed` |
| A21-4 | 浏览器级 origin 守卫：闸门放行但 origin 不同（同 host 异端口 4175 vs 4174） | **PASS** (11.4s) | 先证闸门放行（`sessionStorageInjected=true` 且无 MISMATCH 告警），再证受保护页拿不到 token（`failed`）→ init script 守卫真实生效 |
| A21-5 | 回归面：登录配方**完全不碰 sessionStorage** 的 setup 策略 | **FAIL (blocker)** | 同样 `AUTH_SETUP_FAILED`；证明缺陷不属于「sessionStorage 适配」而是 setup 通用路径 |
| A19-0…8 | 既有登录态回归（9 例） | **9 passed** (39.2s) | 含 A19-5「setup 预登录失败 → AUTH_SETUP_FAILED」——该用例**故意**期望失败，因此不能作为 setup 健康的证据 |

> A19-5 通过具有误导性：它断言的是「setup 失败要被正确归因」，与 §4 的故障恰好同向，故既有 e2e 全绿也发现不了本缺陷。

---

## 4. 缺陷（blocker）：生成的 `auth.setup.ts` 采集段引用未导入的 `fs`

### 4.1 复现（最小步骤）

1. 新建被测系统（`domains: ['127.0.0.1']`）+ 登录配方用例（`mode=steps`，任意步骤）；
2. `PUT /api/v1/systems/{id}/auth` 设 `strategy: 'setup'`、`loginCaseId`；
3. 建任意归属该系统的业务用例并建 run；
4. 结果：run `status=error`，`error.code=AUTH_SETUP_FAILED`，`error.message=登录态预登录（setup）执行失败（退出码 1）：登录配方用例未通过`（消息本身已脱敏，符合设计）；
5. 真因在 `<DATA_DIR>/logs/auth-setup/<systemId>.log`：

```
[1/1] [setup] › auth-setup\sys_xxxx\auth.setup.ts:12:5 › 登录配方
  1) ... › 采集 sessionStorage 侧路种子
    ReferenceError: fs is not defined
      > 57 |  fs.writeFileSync("...\\setup-sys_xxxx.session.json", JSON.stringify({
         |  ^
        at …/auth.setup.ts:57:9
```

同一日志在 A21-5（登录配方**完全不碰** sessionStorage）下复现同样报错（`auth.setup.ts:48:9`）。

### 4.2 定位

| 位置 | 现状 |
|---|---|
| `packages/automation/src/compiler/specCompiler.ts:913-917` | `evidenceFixture = options.evidence === true && authSetup === undefined`；`seedFixture = authSetup === undefined && …` → **setup spec 两者恒 false** |
| 同文件 `:920-932` | `if (evidenceFixture \|\| seedFixture)` 才发射 `import fs from 'node:fs';`；否则走 else 只发 `import { test, test as setup, expect } from '@playwright/test';` |
| 同文件 `:990-998` | `authSetup.sessionStoragePath` 存在时发射采集段，段内调用 `fs.writeFileSync(...)` / `mode: 0o600` |

即：**采集段依赖 `fs`，而 setup spec 的 import 分支永远不会导入 `fs`**。只要系统的 auth 策略是 `setup`，
`runSetup` 就必然带上 `sessionStoragePath`（`apps/api/src/services/auth.ts` 的 `runSetupUnlocked` 恒传
`sessionStoragePath: sessionSeedPathFor(plan.statePath)`），因此该路径是**无条件触发**的。

编译产物实证（一次性脚本直调 `buildAuthSetupSpec`，未改产品码）：

```
total lines: 55
import lines: import { test, test as setup, expect } from '@playwright/test';
signature:     setup("登录配方" + (row.__rowIndex >= 0 ? ` [row:${row.__rowIndex}]` : ''), async ({ page, context }) => {
fs refs: 1
```

### 4.3 归因反证（单行补丁即可通过，证明缺陷唯一）

把**同一份**编译产物只在首行补 `import fs from 'node:fs';`（其余逐字节不动），用官方 CLI 直跑该 setup 工程：

```
$ node node_modules/@playwright/test/cli.js test --config auth-setup.config.ts --project setup
  1 passed (979ms)
EXIT: 0
```

产出 sidecar 正确：

```json
{
  "format": "pw-auto-session-storage/1",
  "capturedAt": "2026-12-16T08:00:44.725Z",
  "source": "setup",
  "origins": [{ "origin": "http://127.0.0.1:4174",
                "items": [{ "name": "pw_session_token", "value": "<token>" }] }]
}
```

→ 采集段的**逻辑**（page 遍历、origin 过滤、去重、排序、`source:'setup'`、0600）是正确的，
唯一致命问题是缺少 `fs` 导入。

### 4.4 影响面与严重度

- **严重度：blocker**。`strategy='setup'` 的所有运行 100% 失败（不是 sessionStorage 站点专属）；
- 团队目标「ETMS 这类 token 只在 sessionStorage 的站点能用 setup 复用登录态」**完全不可达**；
- 既有 v4 setup 用户被回归打挂，且被 `AUTH_SETUP_FAILED` 归类为「登录配方未通过」，会误导用户去改断言（与设计 §9 Healer 门禁的意图相反）；
- §4.4/§6.2 的验收口径（E1「setup 采集 + steps 注入后通过」）**未满足**。

### 4.5 建议修复（不属本次 in-scope，供实现方采纳）

1. `specCompiler.ts` 的 import 发射：当 `authSetup?.sessionStoragePath` 非空时，在 else 分支补
   `import fs from 'node:fs';`（即 setup 形态为 2 行 import）；或
2. 让 `buildSetupSessionStorageCollectionLines` 不依赖外部 `fs`（但方案 1 更小、更符合「零 diff」纪律：
   只有配置了采集段的 setup spec 才多一行）；
3. 补测试（当前缺口）：在 `compiler-v5-seed.test.ts` 的 ⑥setup spec 用例里断言
   **采集段存在 ⇒ 顶层出现 `import fs from 'node:fs';`**，并在 api setup 侧（`run-auth-session` 或
   `auth-session-storage`）加一条「setup spec 可执行」的用例（例如对生成源码做一次 `new Function` 级语法/绑定检查，
   或直接跑一次真实 setup）。否则同类缺陷仍会逃过全部单测。

---

## 5. 安全检查（抽查记录，全部通过）

在 A21-2（真实通过的注入运行）上由用例断言抽查，并对整个 `DATA_DIR` 做一次全量字节扫描（覆盖 setup 失败日志、
DB、run 工作区与官方报告）：

| 抽查面 | 结果 |
|---|---|
| 生成 spec 文本（`kind=spec` 产物） | 含 `_pwAutoAuthSeedPath`、`.session.json`、`location.origin !== target`；**不含** seed 值（token） |
| 其它文本产物（stdout / stderr / json-report / console / snapshot / other） | 逐条读取，**均不含** seed 值 |
| API 响应（run 详情 / items / artifacts / auth status / profiles / systems / upload 回显） | 均**不含** seed 值；upload 响应也不回显 value |
| setup 日志 `<DATA_DIR>/logs/auth-setup/<systemId>.log`（A21-1/A21-5 真实失败产生） | 全量字节扫描**不含** seed 值 |
| 数据目录全量字节扫描（`DATA_DIR` 递归 `grep` token） | 命中**仅** 3 个 `*.session.json` sidecar；sidecar 之外的文本类文件（`pw-auto.db` / runs 工作区 / 报告 / 日志）**0 命中** |

命令（结果以 A21 用例内断言固化，可复跑）：

```bash
grep -rlF "<SESSION_TOKEN>" "$DATA_DIR" | grep -v '\.session\.json$'   # → (none)
```

结论：**seed 值唯一载体是 `.session.json`**，与设计 §4.8「sidecar 只存元数据进契约与响应，value 只存在于文件里」一致。

---

## 6. 首轮逐条验收对照（t3；复验最终结论见 §9.7）

| 验收项 | 结论 | 证据 |
|---|---|---|
| `pnpm -C pw-auto-framework -r run typecheck` 通过 | ✅ | G1：5 包 Done，exit 0 |
| 三包 vitest 全绿且含新增 seed 单测 | ✅ | G2a/b/c：344 / 411 / 590(+1 skip)；§1.1 五个新文件 73 例 |
| 端到端：setup 采集 + steps 注入后通过 | ❌ **未满足** | A21-1 FAIL（§4：`fs is not defined`） |
| 端到端：移除 seed 的反向对照落回登录页 | ✅ | A21-2（upload 路径）：删 sidecar → run `failed` + 落回登录页探针 `passed` |
| 端到端：不同 origin 不被注入 | ✅ | A21-3（运行期闸门，warning 归因）+ A21-4（浏览器级守卫，闸门放行仍不写入） |
| 安全检查：seed 值不在 spec / API / 日志 | ✅ | §5 全量字节扫描，仅 sidecar 命中 |
| 构建可编译 | ✅ | G3 exit 0 |
| 验证报告落盘 | ✅ | 本文件 |

> 说明：反向对照与 origin 守卫的**能力本身**已在 P2 路径（upload / run 闸门 / init script）上独立验证通过；
> 唯一未满足的是 **P1 的 setup 采集主路径**——而它恰是本团队目标的核心路径。

---

## 7. 复跑指引

```bash
cd pw-auto-framework

# 门禁
pnpm -r run typecheck
(cd packages/contracts && ../../node_modules/.bin/vitest run)
(cd packages/automation && ../../node_modules/.bin/vitest run)
(cd apps/api && ../../node_modules/.bin/vitest run)
pnpm -r run build

# 本次新增 e2e（自动拉起 fixture / API / Vite；端口 4173/4174/8787 需空闲）
node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts a21-auth-session-storage a19-auth
# 复跑前建议清理：%TEMP%/pw-e2e-acceptance（playwright.config.ts 主进程会自动清空）
```

修复 §4 后，A21-1 与 A21-5 应当转绿；A21-2/3/4 应保持绿（回归基线）。

---

## 8. 结论

- **P2（CDP/upload/run 闸门/注入/origin 守卫/快照字段/不泄漏）质量良好**：独立 e2e 证明 seed 能真实生效、能被正确关闭、能被 origin 守卫拦住，且值不外泄。
- **P1 的 setup 采集主路径存在 1 个 blocker**：生成的 `auth.setup.ts` 用了 `fs` 却没有 import，导致**全部 setup 策略运行失败**。
- 因此 **`verdict = needs_revision`**，不得进入 review/integration；请实现方按 §4.5 修复并补 `import` 断言后重跑本报告 §7 的命令。

> 本次验证未改动 `packages/**` 与 `apps/**`；新增/修改文件见 `git status`：
> `tests/e2e/specs/a21-auth-session-storage.spec.ts`（新）、`tests/e2e/fixtures/server.mjs`、
> `tests/e2e/support/{env,api}.ts`、`tests/e2e/playwright.config.ts`、本报告。

---

## 9. 第二轮复验（t7：t6 修复后，2026-12-16 16:31–16:45）

> 复验者同为 verifier，但**只复跑命令与独立探针取证**，不采信 t6 的自证数字。
> 修复相关改动已 review：`packages/automation/src/compiler/specCompiler.ts`（+`setupSessionStoragePath` 单一判定）、
> `packages/automation/src/__tests__/compiler-v5-seed.test.ts`（新增 F1 三道防线）。

### 9.1 门禁（全部真跑，退出码取自实际命令）

| # | 命令 | 退出码 | 关键数字 |
|---|---|---|---|
| G1 | `pnpm -C pw-auto-framework -r run typecheck` | **0** | 5 包全部 `Done`（contracts / automation / api / web / tests-e2e） |
| G2a | `cd packages/contracts && ../../node_modules/.bin/vitest run` | **0** | **27 文件 / 344 passed** |
| G2b | `cd packages/automation && ../../node_modules/.bin/vitest run` | **0** | **32 文件 / 414 passed**（241.80s；较 t3 的 411 **+3**，即 F2 新增防线） |
| G2c | `cd apps/api && ../../node_modules/.bin/vitest run` | **0** | **66 文件 / 590 passed + 1 skipped**（85.69s） |
| G3 | `pnpm -C pw-auto-framework -r run build` | **0** | contracts/automation/api `tsc` Done + web `vite build` Done |

### 9.2 独立 e2e 复跑（同一 a21 + a19，未修改任何用例）

```bash
cd pw-auto-framework
node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts a21-auth-session-storage a19-auth
```

**`14 passed (1.3m)`，exit 0**（t3 时同为 14 例但有 2 failed）：

| 用例 | t3 首轮 | t7 复验 | 关键取证 |
|---|---|---|---|
| A21-1 setup 采集 sidecar → 注入通过 | FAIL | **PASS (5.3s)** | run `status=passed`；sidecar `format/source=setup`、`origins=[http://127.0.0.1:4174]`、token 命中；`auth.sessionStorageInjected=true` |
| A21-2 upload 注入通过 / 删 sidecar 后失败 / 落回登录页 | PASS | **PASS (14.7s)** | 正向 passed + `injected=true`；反向 failed + `injected=false`；落回登录页探针 passed |
| A21-3 闸门无交集不注入 + 告警 | PASS | **PASS (10.4s)** | `AUTH_SESSION_ORIGIN_MISMATCH` + `injected=false` + 落回登录页 |
| A21-4 浏览器级 origin 守卫（同 host 异端口） | PASS | **PASS (10.9s)** | 闸门放行 `injected=true`，但受保护页仍 failed（守卫阻止写入） |
| A21-5 setup 回归面（不碰 sessionStorage） | FAIL | **PASS (5.1s)** | 修复前必败的既有 v4 setup 路径已恢复 |
| A19-0…A19-8 既有登录态回归 | 9 PASS | **9 PASS** | 无回归（A19-5 仍按预期归因 `AUTH_SETUP_FAILED`） |

真实 setup 产物（本轮 `DATA_DIR` 实际落盘，仅列元数据）：

```
auth-profiles/setup-sys_aa74bf…json         （官方 storageState，不含 token）
auth-profiles/setup-sys_aa74bf….session.json {"format":"pw-auto-session-storage/1","source":"setup",
                                              "origins":[{"origin":"http://127.0.0.1:4174",
                                              "items":[{"name":"pw_session_token","value":"…"}]}]}
logs/auth-setup/<systemId>.log              （仅含 A19 故意失败配方的断言错误，无 token）
```

### 9.3 修复正确性与「零 diff」的独立探针（不依赖单测）

直接调 `buildAuthSetupSpec` / `compileCaseSnapshot`（一次性脚本，未改产品码）：

```
== setup+collection  ok=true lines=56
   imports: import { test, test as setup, expect } from '@playwright/test'; | import fs from 'node:fs';
   fs refs: 1 | node:fs present: true
== setup-only        ok=true lines=22
   imports: import { test, test as setup, expect } from '@playwright/test';
   fs refs: 0 | node:fs present: false        ← 无采集段时零 diff，未多出 import
```

业务 spec 四组合（零 diff / 单次 extend / import 形态 / offset）依旧成立：

```
{"label":"none","delta":0,"offset":0,"match":true,"extends":0,"imports":["import { test, expect } from '@playwright/test';"]}
{"label":"evidence","delta":73,"offset":73,"match":true,"extends":1,"imports":[base,fs,path]}
{"label":"seed","delta":29,"offset":29,"match":true,"extends":1,"imports":[base,fs]}
{"label":"evidence+seed","delta":98,"offset":98,"match":true,"extends":1,"imports":[base,fs,path]}
```

结论：修复是**最小且定向**的——只为「存在采集段的 setup spec」增加 1 行 `import fs`；业务 spec 的
evidence/seed import 形态、`specLineOffset`、单次 `extend` 均与 t3 首轮实测完全一致（无副作用回归）。

### 9.4 F2 测试缺口的闭环确认（读代码 + 实跑双证）

`compiler-v5-seed.test.ts` 新增三处防线（本轮实读，非转述）：
1. `expectNodeBuiltinsBound(source)`：源级绑定校验——源码出现 `fs.`/`path.` 就要求顶层 import 区有对应默认导入，
   并锁定同一 import 最多出现一次（ESM 重复默认导入是语法错误）；
2. `importHeaderOf(source)` 精确锁定 setup-only 的 import 区 == 单行 `import { test, test as setup, expect } …`（零 diff）；
3. **可执行性 + 真实浏览器集成**：vm 沙箱复现「去掉 `import fs` → `fs is not defined`、不写盘」，真实 Chromium 跑
   `runAuthSetup` 复现「修复后 1 passed + sidecar 含 token / 去掉 import fs → `AUTH_SETUP_FAILED`」。

实跑：automation **414 passed**（t3 为 411，+3 与新增用例数一致），其中 F1 集成用例在 241.80s 的总时长里贡献了真实浏览器跑批。

### 9.5 安全抽查（复验重跑，结论不变）

对**本轮修复后真实跑通**的 `DATA_DIR` 重新做全量字节扫描：

```bash
grep -rlF "<SESSION_TOKEN>" "$DATA_DIR" | grep -v '\.session\.json$'   # → (none)
grep -rlF "<SESSION_TOKEN>" "$DATA_DIR"                                # → 仅 5 个 *.session.json
```

- 命中**仅** 5 个 sidecar（含 1 个 setup 派生的 `setup-<systemId>.session.json`）；
- 侧车之外的文本类文件（`pw-auto.db`、runs 工作区、官方 JSON 报告、`logs/auth-setup/*.log`）**0 命中**；
- 生成 spec 仍只写 `_pwAutoAuthSeedPath` 路径 + `location.origin !== target` 守卫，不含任何 token（A21-1/A21-2 用例内断言）。

### 9.6 t3 findings 关闭情况

| finding | 严重度 | 状态 | 复验证据 |
|---|---|---|---|
| F1：setup 采集段缺 `import fs` → 所有 setup 运行必败 | blocker | **已关闭** | A21-1/A21-5 由 FAIL→PASS；探针显示 setup+collection 产物含 `import fs from 'node:fs';` |
| F2：单测只断言文本、不校验绑定/可执行性 | high | **已关闭** | 新增 `expectNodeBuiltinsBound` + vm 可执行性 + 真实 Chromium 集成三处防线；automation 411→414 |

### 9.7 复验结论

**`verdict = pass`。** t3 报告的 blocker 与 high 测试缺口均已修复并由独立取证确认；
门禁 4/4 绿（typecheck / 三包单测 344+414+590(+1 skip) / build），独立 e2e 14/14 绿，
验收口径的三条端到端要求（setup 采集+注入通过、移除 seed 落回登录页、不同 origin 不注入）**全部实际满足**，安全检查通过。
可进入 review（t4）与集成（t5）。
