# 设计：sessionStorage 登录态适配（pw-auto-framework）

- 状态：**已实现（P1+P2）**（2026-12-17 集成收尾；实现差异、验证证据与遗留见 §10 与 [SESSION_STORAGE_AUTH_DELIVERY.md](./SESSION_STORAGE_AUTH_DELIVERY.md)）
- 日期：2026-12-16
- 适用版本：`@playwright/test@1.65.0`（官方 API 以该版本类型定义为准）
- 范围：`packages/contracts`、`packages/automation`、`apps/api`、`docs`、skill `references/auth-profiles.md`
- 触发案例：ETMS 快递运输管理系统（`http://172.31.240.153:8012`）——token 只在 sessionStorage，现有 `local-browser` / `setup` 策略均接不住

---

## 0. 摘要

**给现有登录态产物配一份 sessionStorage 旁路种子（sidecar），业务用例编译期自动注入 `context.addInitScript`。**

- 不动官方 `storageState` 文件格式，不新增 strategy，不碰用户 steps；
- `setup` 策略在登录配方末尾顺手把 `context.pages()` 里各 origin 的 sessionStorage 快照成 sidecar；
- `local-browser` 的 CDP 抓取同样产出 sidecar；`upload` 可选接收；`cli` 无此能力（照实标注）；
- 业务 run 编译 steps 规格时，在 spec 顶部发射一个 `test.extend({ auto: true })` fixture：读 sidecar 路径（**只写路径，不写值**），对每个 origin 调 `context.addInitScript(({origin, items}) => { if (location.origin !== origin) return; …sessionStorage.setItem… })`；
- 页面第一次 `goto` 时 token 已在 sessionStorage 里，应用启动即读到；应用自己后续轮换的值不受影响。

---

## 1. 背景与问题

### 1.1 现象（ETMS 实测）

- 登录后 `localStorage` 只有 `loginAccount` / `loginPwd`（“记住我”的明文凭据），**没有 token**；
- `sessionStorage` 有 `token` / `curAuth` / `appUserInfo` / `routers` / `tagViews` 等 16 个键；
- 清空 sessionStorage 后访问根路径 → 被重定向到 `#/login`；
- 实测 4 条 ETMS 回归用例只能采用「数据集凭据 + 用例内登录」的兜底方式（可跑通，见 §1.3）。

### 1.2 根因（代码级）

| 事实 | 依据 |
|---|---|
| 官方 `storageState` 结构只有 `cookies` + `origins[].localStorage`（`indexedDB` 需显式开启），**不含 sessionStorage** | `playwright-core@1.65.0` 的 `types.d.ts`：`storageState()` 返回类型；`browserContext.storageState()` 落盘同构 |
| 框架只把存档挂到业务项目的 `use.storageState` | [config.ts:174](../packages/automation/src/runner/config.ts) `projectUse.push('storageState: …')` |
| `setup` 策略的 `auth.setup.ts` 末尾只调 `context.storageState({ path })` | [specCompiler.ts:952-956](../packages/automation/src/compiler/specCompiler.ts) |
| 文档「sessionStorage 用 setup 策略即可」不成立 | [AUTH.md:17](./AUTH.md)、[AUTH.md:125](./AUTH.md)；skill [auth-profiles.md:36](../skills/pw-auto-test/references/auth-profiles.md) 同 |

> 结论：现有两条存档型策略（`local-browser` 注入存档 / `setup` 预登录写存档）产出的 `storageState` 都不含 token，
> 业务用例打开后仍停在登录页——不是配置问题，是能力缺口。

### 1.3 现状兜底（未适配前的替代）

- 用例内写「打开登录页 → 填 `{{账号}}`/`{{密码}}`（数据集一行）→ 点登录」，系统 auth 策略保持 `none`；
- 优点：零框架改动、立刻可用（ETMS 4 条用例两轮全绿即用此法）；
- 局限：每条用例都登录一次（N 次），凭据进数据集，无过期/续期管理，登录失败会污染业务断言。

---

## 2. 目标 / 非目标

**目标**

1. G1：sessionStorage-only 站点在 `setup` 与 `local-browser` 策略下复用登录态，业务 steps 零改动；
2. G2：只用官方 API（`page.sessionStorage.items()`、`context.addInitScript`），不 patch Playwright；
3. G3：契约只增可选字段，旧档案/旧用例/旧响应形状不受影响；无种子时生成物逐字节不变；
4. G4：token 值不进入 API 响应、日志、spec 文本与可索引产物；
5. G5：`verify` / 状态视图对这类站点给出正确结论（不再是“永远未登录”）。

**非目标**

- 不支持 `cli` 通道（官方 `state-save` 无 sessionStorage）；
- 不做跨设备同步、不做 token 自动续期；
- 不解决 `sessionStorage` 之外的其他存储（IndexedDB 已由现有 `indexedDB` 选项覆盖）。

---

## 3. 方案选型

| 方案 | 结论 | 理由 |
|---|---|---|
| A. 给官方 `storageState` 增补 sessionStorage 字段 | ❌ 否决 | 官方读写器都不认该字段，等于伪造契约，破坏「官方承重」 |
| B. 让用例写 code 模式 `addInitScript` | ⚠️ 不作主方案 | `addInitScript` 在 parity 里本就是 code-only 降级；把成本转嫁给每条用例 |
| **C. sidecar 种子 + 生成期 `context.addInitScript`** | ✅ **采用** | 纯官方 API；对 steps 零侵入；与现有策略正交；可审计 |
| D. project dependencies 共享登录上下文 | ❌ 否决 | 依赖项目仍是独立 BrowserContext，只有 storageState 传递，sessionStorage 不共享 |
| E. 用例内数据集登录（当前兜底） | ⚠️ 保留 | 适配落地前 / `cli` 来源 / 无 token 站点仍可用 |

---

## 4. 详细设计

### 4.1 总体流程

```
setup 策略（每次 run 自动重跑登录配方）
  auth.setup.ts
    ① 执行登录配方 steps（数据集 1 行凭据）
    ② await context.storageState({ path })                 → setup-<systemId>.json      （官方，不变）
    ③ 遍历 context.pages() → page.sessionStorage.items()   → setup-<systemId>.session.json（新增 sidecar）

业务 run（steps 模式）
  runs.ts 解析 auth plan → caseEngineOptions.auth = { mode:'state', statePath, sessionStoragePath? }
    → 编译 spec 时若 sidecar 存在：spec 顶部发射 auto fixture
    → fixture: fs.readFileSync(sidecar) → 对每个 origin: context.addInitScript(origin-guarded setItem)
    → 用例第一步 goto：document 脚本执行前 sessionStorage 已就位 → 应用启动即读到 token
```

`local-browser` 策略同构：CDP 抓取时同时产出 sidecar；刷新（refresh）时一起重采。

### 4.2 旁路种子文件（sidecar）

路径：与 storageState 同目录、同名换后缀——`<statePath 去 .json>.session.json`
（即 `setup-<systemId>.session.json` / `<profileId>.session.json`），由 `statePath` 派生，不新增配置项。

```jsonc
{
  "format": "pw-auto-session-storage/1",
  "capturedAt": "2026-12-16T04:00:00.000Z",
  "source": "setup",                       // setup | cdp | upload
  "origins": [
    {
      "origin": "http://172.31.240.153:8012",
      "items": [
        { "name": "token", "value": "…" },
        { "name": "curAuth", "value": "…" }
      ]
    }
  ]
}
```

约束（校验失败 → `AUTH_SESSION_SEED_INVALID`，按「无种子」处理并给出原因，不静默通过）：

| 项 | 上限 |
|---|---|
| 文件大小 | 1 MiB |
| origins 数 | 50 |
| 每 origin items 数 | 200 |
| name 长度 | 256 |
| value 长度 | 65536（64 KiB；t11 由 8192 提升，见契约 §9-D17） |
| origin 形状 | 必须能 `new URL().origin` 归一且为 http/https |

> **写前裁剪（t11，与读侧上限共用同一套 `SESSION_SEED_LIMITS`）**：采集段落盘前**必须**先裁剪——
> 空/超长 `name`（>256）或超长 `value`（>`maxValueLength`=65536）的 item **整项丢弃并计数（绝不截断字符串值）**；
> 每 origin items 最多保留 200；origins 排序后最多保留 50；序列化文本（含末尾换行）超过 1 MiB 时
> 从尾部逐项丢弃 items、整条丢弃 origins，直到 ≤1 MiB。有丢弃时以 `console.warn` 输出计数
> （只含文件名，不含绝对路径/值/name）。**保证采集段写出的文件一定能被 `readSessionSeed` 读回。**
>
> 上限溯源：65536 于 **t11 由 8192 提升**——真实站点 ETMS 实测 `appUserInfo` 13322 字符、
> `routers` 12925 字符，旧上限会让读侧逐项校验把整份 sidecar 判 `AUTH_SESSION_SEED_INVALID`（详见契约 §9-D17）。

### 4.3 采集

| 来源 | 做法 | 说明 |
|---|---|---|
| `setup`（主路径） | 在生成的 `auth.setup.ts` 里、`context.storageState()` 之后追加**框架生成**的采集段：遍历 `context.pages()`，只保留 `system.domains` 命中的 origin，用官方 `page.sessionStorage.items()` 读全量 → 写 sidecar（0600） | 每次 run 重新登录，种子天然新鲜；`runAuthSetup` 在跑前要**同时删旧 sidecar**（与现有「先删旧存档」同理，防旧文件掩盖假成功） |
| `local-browser`（CDP） | `captureStorageStateFromCdp()` 抓完 storageState 后同样遍历 `context.pages()` 采集（[capture.ts:57](../packages/automation/src/auth/capture.ts)） | refresh 走同一函数，自动带上 |
| `upload` | `POST /api/v1/auth/profiles` 增可选 `sessionStorage` 字段（同 schema 对象） | 兼容外部工具产出的种子 |
| `cli` | 官方 `state-save` 无 sessionStorage → 不产 sidecar，`hasSessionStorage=false` | 与 `authSourceAllowsIndexedDB()` 同样的「按来源夹紧」纪律 |

采集细节：

- 跳过 `about:blank` / 已关闭 / 跨域的 page（`try/catch`）；
- 同一 origin 只取一份（取首个非空）；
- 采集段是**框架生成的 setup 代码**，不是用户 steps——不破坏「steps 不含任意 JS」的边界；
- 若登录成功但所有 page 的 sessionStorage 为空 → 不写文件（或写 `origins: []`），状态里 `present=false`，仅告警 `AUTH_SESSION_STORAGE_EMPTY`，不算失败。

### 4.4 注入（核心）

**传递链**

1. `apps/api/src/services/runs.ts`（`caseEngineOptions.auth` 组装处，约 L1761-1768）：若 sidecar 存在，附带 `sessionStoragePath`；
2. `packages/automation/src/types.ts` 的 auth 选项增加可选 `sessionStoragePath`（绝对路径校验同 statePath）；
3. `testRunner.ts` 调 `compileCaseSnapshot(...)` 时传入 `authSessionSeedPath`；
4. `specCompiler` **仅在 steps 模式的业务 spec** 发射 seed fixture（setup spec、code 模式不发）。

**生成的 spec 形态**（示意；与证据包 fixture 合并为**同一次** `pwAutoBaseTest.extend`，避免二次 extend 互相覆盖）：

```ts
import { test as pwAutoBaseTest, expect } from '@playwright/test';
import fs from 'node:fs';

const test = pwAutoBaseTest.extend({
  _pwAutoAuthSeed: [async ({ context }, use) => {
    const seed = JSON.parse(fs.readFileSync("<sidecar 绝对路径>", "utf8"));
    for (const o of seed.origins) {
      await context.addInitScript(({ origin, items }) => {
        try {
          if (location.origin !== origin) return;          // 只种目标 origin
          for (const it of items) sessionStorage.setItem(it.name, it.value);
        } catch {}
      }, o);
    }
    await use();
  }, { auto: true }],
});
```

**关键设计点**

| 点 | 选择 | 理由 |
|---|---|---|
| 注入时机 | `context.addInitScript`（context 级） | 对 context 内已有 page 的下一次导航、以及之后新开的 page 都生效；页面脚本执行**之前**执行 |
| 不采用「先 goto 再 setItem 再 reload」 | — | 那样会先经历一次未登录启动，可能被重定向/清状态/触发登录接口 |
| 值放哪 | **spec 只写 sidecar 路径**，运行时 `fs.readFileSync` | token 不落进 spec 文本（spec 会被产物索引）；与 config 的「敏感路径不索引」同理 |
| origin 守卫 | init script 内 `location.origin !== origin` 直接 return | 不把 token 写进第三方 origin / iframe；`try/catch` 兜住不可访问 sessionStorage 的上下文 |
| 与证据包 fixture 的关系 | 合并为一次 `test.extend` | 两者都用 `auto: true`，分开 extend 后者覆盖前者 |
| 无 seed 时 | 完全不发射（零 diff 纪律） | 旧用例编译产物逐字节不变，便于回归断言 |
| 新开标签页 | 自动生效 | `addInitScript` 作用于 context 内所有新 page，按 origin 匹配 |

### 4.5 验证、状态与过期

- `verifyStorageState()`（[capture.ts:127](../packages/automation/src/auth/capture.ts)）当前只 `newContext({ storageState })`；**必须**同时把 sidecar 注册为 init script，否则对 sessionStorage 站点永远误判「被重定向到登录页」。
- `auth status`：`setup` 仍以「setup 存档存在且可解析」判 ready（[auth.ts:516](../apps/api/src/services/auth.ts) 一带）；sidecar 只补充展示（present/origins/capturedAt），不改变原状态机。
- 过期：sidecar 无官方过期语义（`capturedAt` 仅展示年龄）；`setup` 策略每次 run 重登，天然新鲜；`local-browser` 策略的过期风险与原 storageState 相同。可选三期：对疑似 JWT 的 value 解 `exp` 做「提示级」过期参考（不作门禁）。

### 4.6 契约增量（全部可选，additive）

| Schema | 新增字段 |
|---|---|
| `authProfileSummarySchema` | `hasSessionStorage?: boolean`、`sessionStorageOrigins?: string[]`、`sessionStorageBytes?: number`、`sessionStorageCapturedAt?: string \| null` |
| `authSettingsSchema` / `putAuthSettingsRequestSchema` | `injectSessionStorage?: 'auto' \| 'off'`（默认 `auto`） |
| `authStatusResponseSchema` | `sessionStorage?: { present: boolean; origins: string[]; capturedAt: string \| null } \| null` |
| `runAuthSnapshotSchema` | `sessionStorageInjected?: boolean`（run 记录可审计是否注入了种子） |
| 新文件 schema | `sessionStorageSeedSchema`（§4.2 的 format/origins/items） |

### 4.7 错误码与告警（只追加）

| 码 | 级别 | 含义 |
|---|---|---|
| `AUTH_SESSION_SEED_INVALID` | error | sidecar 损坏/超限/非法 origin → 按无种子处理，信息里说明原因 |
| `AUTH_SESSION_STORAGE_EMPTY` | warning | 登录成功但未采到任何 sessionStorage 项 |
| `AUTH_SESSION_ORIGIN_MISMATCH` | warning | 种子 origin 与 `system.domains` 无交集（不注入） |

### 4.8 安全

- sidecar 与 auth 档案同目录，写文件 `0600`；不随 API 返回内容，**只回元数据**（origins/条数/字节/sha256/capturedAt）；
- 日志、错误信息、诊断不回显 value；`injectSessionStorage:'off'` 或环境变量可全局关闭注入；
- 注入只对 `seed.origins` 且与 `system.domains` 交集内的 origin 生效；setup 项目不注入；
- 注意：Playwright trace 本身可能记录网络请求（token 在请求头里）——这是既有风险，不在本设计范围内新增。

---

## 5. 改动清单

| 文件 | 改动 |
|---|---|
| `packages/contracts/src/auth.ts` | 新增 seed schema；summary/settings/status 可选字段 |
| `packages/contracts/src/common.ts` | 新错误码（`ERROR_CODES` + HTTP 映射） |
| `packages/automation/src/compiler/specCompiler.ts` | ① `authSetup` 尾部追加 sessionStorage 采集段（`options.authSetup` 增 `sessionStoragePath`、`allowedOrigins`）；② 业务 spec 新增 seed fixture 发射（`options.authSessionSeedPath`） |
| `packages/automation/src/compiler/sessionSeedFixture.ts`（新，照 `evidenceFixture.ts` 先例） | 生成 auto fixture 代码；与 `evidenceFixture` 合并 extend |
| `packages/automation/src/auth/capture.ts` | CDP 采集补 sessionStorage；`verifyStorageState` 注册 seed init script |
| `packages/automation/src/auth/sessionSeed.ts`（新） | sidecar 读写/校验/上限/派生路径 `sessionSeedPathFor(statePath)` |
| `packages/automation/src/runner/config.ts` / `types.ts` / `testRunner.ts` | auth 选项加 `sessionStoragePath`；`runAuthSetup` 删旧 sidecar + 校验新 sidecar；编译调用传 `authSessionSeedPath` |
| `apps/api/src/services/auth.ts` | 档案摘要/状态/verify/refresh 汇总 sidecar 元数据；upload 接可选 `sessionStorage` |
| `apps/api/src/services/runs.ts` | 组 `caseEngineOptions.auth` 时带 sidecar 路径；run 快照写 `sessionStorageInjected` |
| `docs/AUTH.md` | 修正 §0 / §7 的「sessionStorage 不支持，请用 setup」说法，写明 sidecar 机制与 `cli` 限制 |
| skill `references/auth-profiles.md` | 同步（策略表、限制说明） |

---

## 6. 分期实施

| 期 | 范围 | 验收 |
|---|---|---|
| **P1（最小闭环）** | setup 策略采集 + steps 注入 + verify/状态 + 文档修正 | ETMS 切 `setup` 策略后 4 条用例去掉登录步骤仍全绿 |
| P2 | CDP `local-browser` 采集、upload、UI 展示（origins/条数）、run 快照字段 | 对应单测 + e2e |
| P3 | JWT exp 过期提示、多标签/多 origin 细节、code 模式支持 | 可选 |

---

## 7. 测试与验收

**单元测试**

- seed schema：合法/超限/非法 origin/未知 format；
- `sessionSeedPathFor()` 派生；
- setup spec 含采集段（字符串断言）；无 seed 时业务 spec **逐字节不变**；
- seed fixture 的 origin 守卫：不同 origin 不写；`try/catch` 不抛；
- `verifyStorageState` 带 seed 判 ready；
- 契约：旧响应（无新字段）仍可解析。

**e2e（fixture 站点：token 只写 sessionStorage）**

1. `setup` 策略：登录配方 → 业务用例（无登录步骤）→ passed；
2. `local-browser` CDP 抓取 → 同 1；
3. 反向对照：移除 sidecar → 落到登录页（证明是种子生效，不是碰巧）；
4. origin 不匹配 → 不注入；
5. 现有 auth 回归（A19 等）全绿。

**ETMS 验收（真实站点）**

- 系统 auth 切到 `setup`：登录配方用例（现有 5 步 + 一行凭据数据集）；
- 4 条业务 NL 用例删掉「登录」那一步，保留其余步骤；
- 预期：一次 run 只登录 1 次（setup），4 条用例全 passed；
- 反向对照：不带 sidecar 时落回 `#/login`。

---

## 8. 风险与边界

1. **只能采到当时仍打开的 page**：登录配方应结束在已登录页面；弹窗登录后即关闭的场景可能采不到（后续可在 recipe 期间监听 `context.on('page')` 捕获）。
2. **sessionStorage 是标签页级**：种子只代表登录那一刻；应用运行中自己轮换的值不会被覆盖（init script 只在导航开始时设置）。
3. **单账号单会话的站点**（ETMS 即是：异地登录会把旧会话挤成 401「当前账户已在其他地方登录」）：`setup` 每次 run 会重新登录 → 会踢掉人工在其他浏览器上的会话；并行 run 若共用同一账号也会互踢。框架现有跨 run setup 锁只能串行化同一系统，建议这类站点用独立测试账号或串行执行。
4. **`cli` 来源无能力**：照实标注 `hasSessionStorage=false`，文档明示。
5. **code 模式**（P1 不覆盖）：code 模式 spec 不走 `compileCaseSnapshot` 的 steps 发射；仍可用 `use.storageState`，但没有 seed 注入 → 需要 P3 或在 code 模式里自行 `addInitScript`。

---

## 9. 参考

- [AUTH.md](./AUTH.md)：现有登录态（档案/策略/状态机/端点）
- [specCompiler.ts:952-956](../packages/automation/src/compiler/specCompiler.ts)：setup 只写 storageState 的位置
- [config.ts:174](../packages/automation/src/runner/config.ts)：`use.storageState` 注入点
- [capture.ts:57](../packages/automation/src/auth/capture.ts) / [:127](../packages/automation/src/auth/capture.ts)：CDP 抓取 / verify
- [evidenceFixture.ts:74](../packages/automation/src/compiler/evidenceFixture.ts)：`test.extend + auto:true` 先例
- Playwright 1.65 官方 API：`page.sessionStorage.items()`（`WebStorage`）、`browserContext.addInitScript(script, arg?)`

---

## 10. 实施状态（2026-12-17 集成收尾）

**结论：P1 + P2 已按本设计与 [SESSION_STORAGE_AUTH_CONTRACT.md](./SESSION_STORAGE_AUTH_CONTRACT.md) 落地**，
独立验证（t3 首轮 → t7 复验）、两轮评审（t4 needs_revision → t9 复审）、真实站点验收（t12，含 t11 修复）均已闭环；本轮交付证据与逐文件清单见
[SESSION_STORAGE_AUTH_DELIVERY.md](./SESSION_STORAGE_AUTH_DELIVERY.md) 与
[verification/SESSION_STORAGE_AUTH_VERIFICATION.md](./verification/SESSION_STORAGE_AUTH_VERIFICATION.md)、
[verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md](./verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md)。

### 10.1 已实现范围

| 能力 | 状态 | 说明 |
|---|---|---|
| `setup` 采集 sidecar | ✅ P1 | 生成 `auth.setup.ts` 末尾追加采集段（仅命中 `system.domains` 的 origin）；**写前裁剪**（超限 item 整项丢弃并计数、items ≤ 200、origins ≤ 50、序列化 > 1 MiB 时截断；与读侧共用 `SESSION_SEED_LIMITS`，保证写读一致）；`runAuthSetup` 跑前删旧 sidecar、跑后校验新产出；空采集写 `origins: []` 并告警 `AUTH_SESSION_STORAGE_EMPTY` |
| steps 模式注入 | ✅ P1 | 业务 spec 顶部单一 `pwAutoBaseTest.extend` 合并证据包 fixture 与 `_pwAutoAuthSeed`（auto）；spec 只写 sidecar 路径；无 seed 零 diff、config 零 diff |
| `verify` 判活 | ✅ P1 | `verifyStorageState` 在 `newPage()` 前注册 seed init script；响应增 `sessionSeedApplied` |
| 状态 / 摘要 / upload | ✅ P1+P2 | 档案摘要 4 个可选元数据字段；`auth status.sessionStorage` + `sessionStorageNotice`（不改状态机）；`upload` 可选 `sessionStorage`（422 `AUTH_SESSION_SEED_INVALID`） |
| CDP（`local-browser`）采集 | ✅ P2 | `captureStorageStateFromCdp` 同规则采集；`refresh(systemId)` 传 `system.domains` 作 `allowedDomains`；首次 `capture()` 见 §10.3 限制 |
| 运行期闸门与审计 | ✅ P2 | `sessionSeedGateOf` 按域名交集/开关判定是否注入；`runs.session_storage_injected`（迁移 16）落库并回读为 `sessionStorageInjected` |
| 开关 | ✅ P2 | 系统设置 `injectSessionStorage: 'auto' \| 'off'`；环境变量总闸 `PW_AUTH_SESSION_STORAGE=0`（只关注入） |
| 文档 | ✅ | `docs/AUTH.md` §13、`docs/api-contract.md` §16 + 错误码 66 项、README、USER_GUIDE、skill `SKILL.md` / `references/auth-profiles.md` 同步 |

### 10.2 与设计稿的差异（均已写入契约并由测试锁定）

1. **摘要不回 sidecar `sha256`**：§4.8 曾把 `sha256` 列入「只回元数据」，按契约 §9-D6 实现为只回 4 个字段
   （`hasSessionStorage` / `sessionStorageOrigins` / `sessionStorageBytes` / `sessionStorageCapturedAt`）；
   `sha256` 只写审计 detail，不进入 API 响应（验证报告 §2.2 实测确认）。
2. **`specLineOffset` 单一来源**：§4.4 的「证据包 + seed 行数相加」在 evidence+seed 并存时会多算 4 行（合并后 `extend` 开/闭只保留一份），
   实现改用 `fixturePreambleLines({ evidence, seed })` 单一来源；四组合实测行差 0 / 73 / 29 / 98 与 `specLineOffset` 完全一致
   （契约 §4.4、§9-D16）。
3. **同步读写 API**：api 的 `status`/`register`/`upload` 是同步链路，`sessionSeed` 模块在异步版之外增补
   `readSessionSeedSync` / `writeSessionSeedSync`，与异步版共用同一校验与原子写实现（契约 §4.1、§4.11 已补记）。
4. **告警文案收敛**：`AUTH_SESSION_ORIGIN_MISMATCH` 文案改为计数式摘要（每侧前 3 项 + 「等 N 个」）并经
   `clampAuthSessionNotice` 限制在 500 字内；生成 spec 的 `console.warn` 只输出文件名（编译期 basename），不输出绝对路径（§9-D16）。
5. **空 `domains` 语义统一**：`system.domains = []` 与「交集为空」同义——采集侧不过滤，运行期闸门不注入并给
   `AUTH_SESSION_ORIGIN_MISMATCH`，`status` 给同一条 notice（§9-D15）。
6. **落库与告警码细节**：`sessionStorageInjected` 落 `runs.session_storage_injected` 列（迁移 16）；
   `AUTH_SESSION_SEED_INVALID` HTTP 映射 422，两个 warning 码映射 409 仅作占位、从不产生响应；错误码 63 → 66。
7. **`local-browser` 首次 `capture()` 的范围限制**：档案尚未绑定系统，拿不到 `system.domains`，首次抓取按「不过滤」采集；
   需要严格限定范围时先建档案、再设 `local-browser` 策略并 `refresh` 重采（`refresh` 已传 `allowedDomains`）。
8. **单值上限 65536 + 采集段写前裁剪**（t11，契约 §9-D17/D18）：`maxValueLength` 由 8192 提升到 65536（64 KiB）——
   真实站点 ETMS 的 `appUserInfo` 13322 / `routers` 12925 字符超过旧上限，旧实现会让读侧把整份 sidecar 判
   `AUTH_SESSION_SEED_INVALID`；同时采集段落盘前按上限裁剪（超限 item **整项丢弃**并计数、绝不截断字符串值、
   items ≤ 200、origins ≤ 50、1 MiB 截断），保证写出的文件一定能被 `readSessionSeed` 读回。

### 10.3 未覆盖 / 遗留（后续项）

- **Web UI 展示未做**（契约 N1）：契约字段与后端响应已就绪，`apps/web` 本轮未改，尚不展示 origins/条数/采集时间。
- **P3 未做**：JWT `exp` 过期提示（只允许提示级、不得作门禁）与 **code 模式 seed 注入**（code 模式目前静默忽略 seed，不发射、不告警）。
- **非目标**：`cli` / `mcp` 来源不产 sidecar（官方 `state-save` 无 sessionStorage）；不做 token 自动续期、跨设备同步、多标签增量同步。
- **ETMS 真实站点验收已完成**（t12，2026-12-17）：反向对照 `strategy=none` 的 `run_dd591c6b…` = failed 且失败截图目视确认落在 ETMS 登录页；
  切 `setup` 后同一**无登录步骤**业务用例 `run_cdf24a98…` = passed、`resolution=setup`、`sessionStorageInjected=true`，
  `status.sessionStorage.present=true`；验证后已恢复 `strategy=none` 并保留 sidecar。详见
  [verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md](./verification/SESSION_STORAGE_AUTH_REAL_SITE_VERIFICATION.md)。
- **运维注意（t12 实测）**：改代码后必须重启框架 API（Node 直跑 TS 无热加载；旧进程用旧常量会误判，t12 首次 setup 失败即此原因）；
  `preflight-browser-real` 并发跑易偶发超时，建议与 automation 串行。
- **已知可观测性小缺口（非阻塞，不改代码）**：`verifyStorageState` 返回的 `sessionSeedWarning` 未由 api `verify()` 上抛；
   `verify` 响应按契约 §3.4 只要求 `sessionSeedApplied`，同一错误码仍可从 `status.sessionStorageNotice` 看到。后续可在 verify 响应中增补可选告警字段。
- **边界风险照旧**（设计 §8）：只采当前仍打开的 page；sessionStorage 是标签页级语义；单账号单会话站点（如 ETMS）setup 重登会挤掉其他会话，需独立测试账号或串行执行。
