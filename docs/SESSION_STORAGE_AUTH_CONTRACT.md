# 实施契约：sessionStorage 登录态适配（P1 + P2）

- 状态：**契约（待实现）**；实现与本文件不一致时，以本文件为准（要改先改本文件）
- 日期：2026-12-16
- 上游依据：[DESIGN_SESSION_STORAGE_AUTH.md](./DESIGN_SESSION_STORAGE_AUTH.md)（已批准设计稿，下称「设计」）
- 适用版本：`@playwright/test@1.65.0`（`page.sessionStorage: WebStorage` 已在该版本类型定义中，见 `WebStorage.items()`）
- 读者：实现者（P1/P2 各提交）、验证者（按 §6/§7 验收）、文档维护者（§8）
- 范围声明：本文件只交付**契约**，不改任何代码；设计稿未定项在 §9 一次性定死

---

## 0. 术语与命名约定

| 术语 | 含义 |
|---|---|
| storageState 存档 | 官方 `context.storageState({path})` 产物，只含 cookies + localStorage（+ 可选 IndexedDB） |
| sidecar / 侧路种子 / 种子 | 框架自有的 sessionStorage 快照文件（§2），与 storageState **同目录同基名**、后缀不同 |
| 采集 | 把 `context.pages()` 各 origin 的 `page.sessionStorage.items()` 写成 sidecar |
| 注入 | 业务 spec 顶部生成的 `auto: true` fixture，用 `context.addInitScript` 在文档脚本执行前写入 sessionStorage |
| P1 | setup 采集 + steps 注入 + verify/状态 + 文档修正（设计 §6） |
| P2 | CDP（local-browser）采集、upload 可选、run 快照字段（设计 §6） |
| 来源 `source` | sidecar 的产生通道：`setup` / `cdp` / `upload`（`cli`、`mcp` 无此能力） |

命名总纪律：**sidecar 只存元数据进契约与响应，value 只存在于文件里**（设计 §4.8）。

---

## 1. 范围与非目标

### 1.1 本轮范围（P1 + P2）

| # | 能力 | 设计依据 | 本轮 |
|---|---|---|---|
| S1 | `setup` 策略在登录配方末尾采集 sidecar（框架生成代码，不进用户 steps） | §4.3、§4.1 | ✅ P1 |
| S2 | 业务 spec（steps 模式）发射 seed fixture 注入 | §4.4 | ✅ P1 |
| S3 | `verifyStorageState` 注册 sidecar，对 sessionStorage 站点给出正确结论 | §4.5 | ✅ P1 |
| S4 | `auth status` / 档案摘要补充 sidecar 元数据（**不改状态机**） | §4.5、§4.6 | ✅ P1 |
| S5 | 文档修正（AUTH.md / USER_GUIDE.md / README / skill 参考） | §5 | ✅ P1 |
| S6 | `local-browser` 的 CDP 采集（首抓 + refresh 共用） | §4.3 | ✅ P2 |
| S7 | `upload` 可选接收 sidecar | §4.3 | ✅ P2 |
| S8 | run 快照字段 `sessionStorageInjected` | §4.6 | ✅ P2 |
| S9 | `injectSessionStorage` 设置项 + 环境变量总闸 | §4.6、§4.8 | ✅ P2 |

### 1.2 非目标（本轮明确不做）

| # | 不做 | 理由 |
|---|---|---|
| N1 | **Web UI 展示**（origins/条数/采集时间等前端呈现） | 设计 §6 把「UI 展示」放在 P2 的展示项；本团队本轮范围只到契约与后端/引擎（含契约字段，前端消费留给 UI 轮次） |
| N2 | **P3：JWT `exp` 过期提示** | 设计 §6 标 P3 可选；不允许以任何形式参与门禁 |
| N3 | **P3：code 模式支持**（code spec 里的 seed 注入） | 设计 §4.4/§8.5；code 模式本轮「不发射、不告警」 |
| N4 | `cli` / `mcp` 来源产出 sidecar | 官方 `state-save` 无 sessionStorage（设计 §2 非目标、§4.3） |
| N5 | token 自动续期、跨设备同步、多标签/多 origin 的增量同步 | 设计 §2、§8.2 |
| N6 | 修改官方 `storageState` 文件格式 / 新增 strategy | 设计 §3 方案 A 否决 |
| N7 | 用户 steps 里注入任意 JS | 设计 §4.3「采集段是框架生成代码」 |

---

## 2. 数据模型：sidecar（设计 §4.2）

### 2.1 路径派生规则（唯一来源）

```
sessionSeedPathFor(statePath) = (statePath 去尾部 .json，大小写不敏感) + '.session.json'
```

| 输入 `statePath` | 输出 sidecar 路径 |
|---|---|
| `<dataDir>/auth-profiles/setup-sys_abc.json` | `<dataDir>/auth-profiles/setup-sys_abc.session.json` |
| `<dataDir>/auth-profiles/authprof_x.json` | `<dataDir>/auth-profiles/authprof_x.session.json` |
| `<tmp>/state.JSON` | `<tmp>/state.session.json` |
| `<tmp>/state`（无后缀） | `<tmp>/state.session.json` |

硬约束：

- 只由 `statePath` 派生，**不新增任何配置项**（设计 §4.2）；
- 入参必须是绝对路径，否则抛 `AutomationError('VALIDATION_FAILED', '存档路径必须是绝对路径：<statePath>')`；
- 派生函数是**纯函数**（`packages/automation/src/auth/sessionSeed.ts` 导出），api / runner / 编译器不得各写一份。

### 2.2 文件结构（format 与字段）

```jsonc
{
  "format": "pw-auto-session-storage/1",
  "capturedAt": "2026-12-16T04:00:00.000Z",   // ISO 8601（UTC，毫秒）
  "source": "setup",                            // setup | cdp | upload
  "origins": [
    {
      "origin": "http://172.31.240.153:8012",   // 已归一：new URL(u).origin，且协议必须是 http/https
      "items": [ { "name": "token", "value": "…" }, { "name": "curAuth", "value": "…" } ]
    }
  ]
}
```

- `format` 是版本闸门：不等于 `pw-auto-session-storage/1` → 判 invalid（不尝试兼容猜测）；
- `origins` 写盘时按 `origin` 字典序升序，**同一 origin 只出现一次**；`items` 保持页面枚举顺序（不排序）；
- `source` 由**产生方**决定：setup 采集段恒写 `'setup'`；CDP 恒写 `'cdp'`；upload 由服务端**强制**写 `'upload'`（拒绝客户端指定，见 §3.6）；
- 空采集也要落盘：`origins: []`（用于区分「采集过但为空」与「没采集过」，见 §9-D6）。

### 2.3 上限与校验（设计 §4.2，逐条落地）

| 项 | 上限 | 超限/非法时 |
|---|---|---|
| 文件字节 | 1 MiB（`1048576`） | invalid |
| `origins` 条数 | 50 | invalid |
| 单 origin `items` 条数 | 200 | invalid |
| `name` 长度 | 256 | invalid |
| `value` 长度 | 65536（64 KiB；t11 由 8192 提升，见 §9-D17） | invalid |
| `origin` 形状 | `new URL(origin).origin` 可归一 + 协议 ∈ {http:, https:} | invalid |
| 顶层形状 | 必须是对象；`format`/`capturedAt`/`source`/`origins` 齐备且类型正确 | invalid |

校验失败语义：**按「无种子」处理并给出原因，不静默通过**（设计 §4.2）——

- upload 场景：4xx `AUTH_SESSION_SEED_INVALID`（用户可纠正，必须拒绝）；
- 运行/状态场景：降级为**警告文本**（前缀同码）进 `run.diagnostics.warnings` / `authStatus.sessionStorageNotice`，不阻断运行、不改状态机（见 §9-D8）。

文案纪律（复用 `storageState.ts` 既有口径）：

- 只出现**文件名**（`baseNameOf`），绝不出现绝对路径；使用 `redactAbsolutePaths()` 兜底；
- 绝不出现任何 item 的 `name`/`value`。

### 2.4 读写与权限

| 项 | 规则 |
|---|---|
| 写 | `writeSessionSeed({ path, seed })`：先 `mkdir -p` 目录，`writeFile(tmp)` → `rename` 原子覆盖；`mode: 0o600`（Windows 上 mode 不生效但必须传） |
| 读 | `readSessionSeed(path)`：**不抛异常**，返回 `{ok:true,seed,sizeBytes} | {ok:false,reason:'missing'|'invalid',message}` |
| 删 | `removeSessionSeed(path)`：`fs.rm(path,{force:true})`，不抛 |
| 缺失 | `reason:'missing'`（不是 invalid）——供上层区分 EMPTY / MISSING |

### 2.5 采集规则（设计 §4.3）

| 规则 | 说明 |
|---|---|
| 只采当前仍打开的 page | `context.pages()` 快照；`page.isClosed()` → 跳过（设计 §8.1） |
| 跳过 `about:blank` / 非 http(s) | `page.url()` 为空、`about:blank`、协议不是 http/https → 跳过 |
| 域名过滤 | 传了 `allowedDomains`（= `system.domains`）时，`new URL(url).host` 必须命中其中之一，匹配口径**复用 `matchesSystemDomain(domain, host)`**（contracts 单一事实来源） |
| 同一 origin 只取一份 | 取**首个 items 非空**的 page；后续同 origin 直接跳过 |
| items 为空 | 该 page 不贡献 origin（不写 `origins: []` 条目） |
| 异常兜底 | 任一 page 读取抛错 → `try/catch` 跳过，不影响其它 page（设计 §4.3） |
| 全空 | 仍写 `origins: []`，上层判 `AUTH_SESSION_STORAGE_EMPTY`（warning，不算失败） |
| **写前裁剪（t11，写读一致）** | 采集段落盘前**必须**按 `SESSION_SEED_LIMITS` 裁剪（见 §9-D18）：空/超长 `name`（>256）或超长 `value`（>`maxValueLength`）的 item **整项丢弃并计数**（不截断字符串值）；每 origin items 截到 200；origins 按升序截到 50；序列化文本（含末尾换行）字节数 > `maxBytes`（1 MiB）时从尾部逐项丢弃 items、整条丢弃 origins，直到 ≤ 1 MiB。丢弃计数经 `console.warn` 输出（只含文件名，不含绝对路径、不含任何 value/name）。**保证采集段写出的文件一定能被 `readSessionSeed` 读回** |

采集实现归属：

- `setup`：**框架生成的采集段内联在 `auth.setup.ts`**（不 import 框架模块，理由同 `evidenceFixture.ts` 头部注释：工作区可能在仓库外）；
- `local-browser`：`packages/automation/src/auth/capture.ts` 的 `collectSessionStorageFromContext()`（同一份匹配/去重规则）。

---

## 3. 契约增量（设计 §4.6 / §4.7，全部可选、additive）

改动文件：`packages/contracts/src/auth.ts`、`packages/contracts/src/common.ts`、`apps/api/src/db/migrations.ts`（版本 16）、`apps/api/src/repositories/{auth-profiles,auth-settings}.ts`。

### 3.1 `authProfileSummarySchema`（+4 可选字段）

| 字段 | 类型 | 缺省/默认 | 约束与语义 |
|---|---|---|---|
| `hasSessionStorage` | `boolean?` | 省略 = false | 该档案旁是否有**可解析**的 sidecar |
| `sessionStorageOrigins` | `string[]?` | 省略 = `[]` | 去重升序；每项 ≤2048；最多 50 |
| `sessionStorageBytes` | `number?` | 省略 = 0 | int，`0 ≤ v ≤ 1048576` |
| `sessionStorageCapturedAt` | `string \| null?` | 省略 = null | ISO 8601 |

- 服务端**恒填**四字段（`source='cli'/'mcp'` 时固定 `false/[]/0/null`）；
- 契约侧保持 `.optional()`：旧档案（DB 无新列）与旧响应仍可解析（§5）。

### 3.2 `authSettingsSchema` / `putAuthSettingsRequestSchema`

| Schema | 字段 | 类型 | 默认 |
|---|---|---|---|
| `authSettingsSchema` | `injectSessionStorage` | `'auto' \| 'off'` | `'auto'`（字段 optional，服务端恒填） |
| `putAuthSettingsRequestSchema` | `injectSessionStorage` | `z.enum(['auto','off']).default('auto')` | `'auto'` |

语义：`off` = 该系统的业务 run 一律不注入（但仍采集/展示）；`auto` = 有可用 sidecar 就注入。
环境变量总闸（设计 §4.8）：`PW_AUTH_SESSION_STORAGE=0` ⇒ 全局等同 `off`（系统设置不可覆盖为 on）。

### 3.3 `authStatusResponseSchema`

| 字段 | 类型 | 缺省 | 语义 |
|---|---|---|---|
| `sessionStorage` | `{ present: boolean; origins: string[]; capturedAt: string \| null } \| null` | `null` | 与「当前策略对应的那个 statePath」的 sidecar 元数据；无 sidecar → `present:false, origins:[], capturedAt:null` |
| `sessionStorageNotice` | `string \| null` | `null` | ≤500 字的中文说明，承载 `AUTH_SESSION_STORAGE_EMPTY` / `AUTH_SESSION_ORIGIN_MISMATCH` / `AUTH_SESSION_SEED_INVALID` 的降级文案（§9-D8） |

**状态机不变**（设计 §4.5）：`status` 仍只按 storageState 判定（`setup` 看 `setup-<systemId>.json`，`local-browser` 看档案 `expiresAt`）。sidecar 只补元数据与 notice。

### 3.4 `runAuthSnapshotSchema` / `runSchema`

| Schema | 字段 | 类型 | 缺省 | 语义 |
|---|---|---|---|---|
| `runAuthSnapshotSchema` | `sessionStorageInjected` | `boolean?` | 省略 = 未记录 | 本次运行**是否真的**把 sidecar 交给了引擎 |
| `verifyAuthProfileResponseSchema` | `sessionSeedApplied` | `boolean?` | 省略 = 未尝试 | 校验时是否成功注册了 seed init script |

落库：`runs.session_storage_injected INTEGER`（`NULL` = 未记录；`0/1` = 有结论）。读取时由 `repositories/runs.ts` 写入 `run.auth.sessionStorageInjected` 与 `run.authCases[].plan.sessionStorageInjected`（§4.9）。

### 3.5 新文件 schema：`sessionStorageSeedSchema`（完整文件态）

```ts
export const SESSION_SEED_FORMAT = 'pw-auto-session-storage/1' as const;
export const sessionSeedSourceSchema = z.enum(['setup', 'cdp', 'upload']);
export const sessionSeedItemSchema = z.object({ name: z.string().min(1).max(256), value: z.string().max(65536) }).strict();
export const sessionSeedOriginSchema = z.object({ origin: z.string().min(1).max(2048), items: z.array(sessionSeedItemSchema).max(200) }).strict();
export const sessionStorageSeedSchema = z.object({
  format: z.literal(SESSION_SEED_FORMAT),
  capturedAt: isoDateTimeSchema,
  source: sessionSeedSourceSchema,
  origins: z.array(sessionSeedOriginSchema).max(50),
}).strict();
```

- 导出 `SESSION_SEED_LIMITS`（§2.3 的六个上限，`as const`），schema 与 automation 实现**共用同一份常量**；
- `origin` 的「可归一 + http/https」用 `superRefine` 校验（`normalizeSeedOrigin` 口径一致）。

### 3.6 `uploadAuthProfileRequestSchema`（P2）

```ts
sessionStorage?: uploadSessionStorageSeedSchema   // 可选；不传 = 无 sidecar
```

`uploadSessionStorageSeedSchema`（**上传入参**，不是文件态）：

```ts
z.object({
  format: z.literal(SESSION_SEED_FORMAT).optional(),   // 传了就必须正确
  capturedAt: isoDateTimeSchema.optional(),            // 传了就用（展示用）；否则服务端取 isoNow()
  origins: z.array(sessionSeedOriginSchema).max(50),    // 必填
}).strict()
```

- 字段名定死为 **`sessionStorage`**（设计 §4.3 用词），不用 `sessionStorageSeed`/`sessionSidecar`（§9-D1）；
- **不接受 `source`**：服务端强制 `source:'upload'`（防伪造来源），`.strict()` 下多传 `source` 直接 422；
- 校验失败 → 422 `AUTH_SESSION_SEED_INVALID`（用户可纠正）。

### 3.7 错误码与告警（设计 §4.7）

`packages/contracts/src/common.ts`：`ERROR_CODES` 末尾追加 3 条，`ERROR_HTTP_STATUS` 同步补齐。

| 码 | 级别 | HTTP 映射 | 触发点 | 是否阻断 |
|---|---|---|---|---|
| `AUTH_SESSION_SEED_INVALID` | error | 422 | upload 入参非法；运行前 sidecar 解析非法（降级为 warning 文本） | upload 阻断；运行不阻断 |
| `AUTH_SESSION_STORAGE_EMPTY` | warning | 409 | 采集成功但 `origins: []` | 从不阻断 |
| `AUTH_SESSION_ORIGIN_MISMATCH` | warning | 409 | sidecar origins ∩ `system.domains` 为空（不注入） | 从不阻断 |

说明（§9-D7）：两条 warning 码也进 `ERROR_CODES`，是为了让「告警文本前缀」有单一枚举来源；它们**不会**作为 `AppError` 抛出，因此从不产生 HTTP 响应；409 只是 `Record<ErrorCode, number>` 的必填占位。

告警文本格式（固定前缀 + 中文原因，禁止 value/绝对路径）：

```
AUTH_SESSION_STORAGE_EMPTY：登录成功但未采集到任何 sessionStorage 项（该站点可能不用 sessionStorage）
AUTH_SESSION_ORIGIN_MISMATCH：侧路种子 origin 与被测系统域名无交集，已跳过注入（种子：a、b；系统域名：c）
AUTH_SESSION_SEED_INVALID：sessionStorage 侧路种子不可用：<文件名>（原因）；按无种子继续
```

### 3.8 数据库迁移（版本 16）

`apps/api/src/db/migrations.ts` 追加：

```ts
{
  version: 16,
  name: 'auth-session-storage',
  statements: [
    `ALTER TABLE auth_profiles ADD COLUMN has_session_storage INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE auth_profiles ADD COLUMN session_storage_origins_json TEXT NOT NULL DEFAULT '[]'`,
    `ALTER TABLE auth_profiles ADD COLUMN session_storage_bytes INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE auth_profiles ADD COLUMN session_storage_captured_at TEXT`,
    `ALTER TABLE auth_settings ADD COLUMN inject_session_storage TEXT NOT NULL DEFAULT 'auto'`,
    `ALTER TABLE runs ADD COLUMN session_storage_injected INTEGER`,
  ],
}
```

决策（§9-D9）：档案摘要的 4 个 sidecar 字段**落库**而不是每次列表都读文件——`GET /auth/profiles` 是分页热路径，50×1 MiB 的 IO 不可接受；sidecar 文件仍是 value 的唯一载体。

---

## 4. 函数与文件落点（设计 §5 的落地细化）

### 4.1 新增 `packages/automation/src/auth/sessionSeed.ts`

```ts
export const SESSION_SEED_FORMAT = 'pw-auto-session-storage/1';
export const SESSION_SEED_LIMITS: {
  maxBytes: 1048576; maxOrigins: 50; maxItemsPerOrigin: 200; maxNameLength: 256; maxValueLength: 65536;
};
export type SessionSeedSource = 'setup' | 'cdp' | 'upload';
export interface SessionSeedItem { name: string; value: string }
export interface SessionSeedOrigin { origin: string; items: SessionSeedItem[] }
export interface SessionStorageSeed {
  format: typeof SESSION_SEED_FORMAT;
  capturedAt: string;
  source: SessionSeedSource;
  origins: SessionSeedOrigin[];
}

/** 纯函数：statePath → sidecar 路径（§2.1） */
export function sessionSeedPathFor(statePath: string): string;

/** 归一化 origin；非法/非 http(s) 返回 null */
export function normalizeSeedOrigin(raw: string): string | null;

/** 归一 + 去重 + 排序 + 上限裁剪；超限项被丢弃并计入 warnings（不抛） */
export function buildSessionSeedFromOrigins(input: {
  source: SessionSeedSource;
  origins: { origin: string; items: SessionSeedItem[] }[];
  capturedAt?: string;
}): { seed: SessionStorageSeed; warnings: string[] };

/** 空采集种子（origins: []），供 EMPTY 场景落盘 */
export function emptySessionSeed(source: SessionSeedSource, capturedAt?: string): SessionStorageSeed;

export type SessionSeedCheck =
  | { ok: true; seed: SessionStorageSeed; sizeBytes: number }
  | { ok: false; reason: 'missing' | 'invalid'; message: string };

/** 读 + 校验（§2.3）；不抛异常 */
export async function readSessionSeed(filePath: string): Promise<SessionSeedCheck>;

/** 同步版读 + 校验（api status 同步视图用）；与异步版共用 checkSessionSeedText，不抛异常 */
export function readSessionSeedSync(filePath: string): SessionSeedCheck;

/** 原子写 + 0600（§2.4） */
export async function writeSessionSeed(input: {
  path: string; seed: SessionStorageSeed;
}): Promise<{ path: string; bytes: number; origins: string[] }>;

/** 同步版原子写 + 0600（api 同步链路用）；与异步版共用 prepareSessionSeed；额外返回落盘 text 供审计 sha256 */
export function writeSessionSeedSync(input: { path: string; seed: SessionStorageSeed }): {
  path: string; bytes: number; origins: string[]; text: string;
};

/** force 删除；不抛 */
export async function removeSessionSeed(filePath: string): Promise<void>;

/** seed.origins ∩ domains（复用 contracts 的 matchesSystemDomain），返回命中的 origin 列表 */
export function sessionSeedOriginsInDomains(seed: SessionStorageSeed, domains: readonly string[]): string[];

/** 供契约/响应使用的元数据（不含 value） */
export function sessionSeedMetaOf(seed: SessionStorageSeed): {
  present: boolean; origins: string[]; capturedAt: string | null; itemCount: number;
};
```

导出位置：`packages/automation/src/index.ts` 追加导出块（与既有 `auth/storageState.ts` 一致，按文件分组注释）。

### 4.2 新增 `packages/automation/src/compiler/sessionSeedFixture.ts`

```ts
export const SESSION_SEED_FIXTURE_NAME = '_pwAutoAuthSeed';
export const SESSION_SEED_FIXTURE_COMMENT = '// v5 sessionStorage 侧路种子（框架生成，auto: true）：spec 只写路径，运行时读文件后按 origin 注入。';

/** 成员块（`_pwAutoAuthSeed: [ ... { auto: true } ],`），由 specCompiler 塞进同一次 extend */
export function buildSessionSeedFixtureLines(input: { sessionStoragePath: string }): string[];
export const SESSION_SEED_FIXTURE_BLOCK_LINES: number;          // = 上述数组长度
export const SESSION_SEED_FIXTURE_PREAMBLE_LINES: number;       // 相对「无该 fixture」多出的行数（单测实测锁定）
```

生成的成员块**必须**满足（设计 §4.4「关键设计点」全部落地）：

1. spec 里**只出现 sidecar 绝对路径**，不出现任何 token/值（design §4.4「值放哪」）；
2. 运行时 `fs.readFileSync(path,'utf8')` + `JSON.parse`；
3. 对每个 origin 调一次 `context.addInitScript(({target,entries}) => {...}, {target, entries})`，脚本内首行做 `if (location.origin !== target) return;`（origin 守卫）；
4. `sessionStorage.setItem` 包在 `try {} catch {}` 里（不可访问上下文不抛）；
5. 解析失败/文件不可读：**`console.warn('AUTH_SESSION_SEED_INVALID：…')` 后继续 `await use()`**，不让用例因基础设施抖动而假失败（§9-D8）；
6. `{ auto: true }`，并**与证据包 fixture 合并到同一次** `pwAutoBaseTest.extend({...})`（design §4.4「与证据包 fixture 的关系」）。

参考文本（不要求逐字符相同，但上述 1–6 与下列结构必须成立；`specLineOffset` 由实测锁定）：

```ts
const _pwAutoAuthSeedPath = "<sidecar 绝对路径>";
const test = pwAutoBaseTest.extend({
  _pwAutoAuthSeed: [
    async ({ context }, use) => {
      let seed = null;
      try {
        seed = JSON.parse(fs.readFileSync(_pwAutoAuthSeedPath, 'utf8'));
      } catch (error) {
        console.warn('AUTH_SESSION_SEED_INVALID：侧路种子不可读或不是合法 JSON（' + _pwAutoAuthSeedPath + '）；按无种子继续');
      }
      const origins = seed !== null && Array.isArray(seed.origins) ? seed.origins : [];
      for (const origin of origins) {
        if (origin === null || typeof origin !== 'object') continue;
        const items = Array.isArray(origin.items) ? origin.items : [];
        await context.addInitScript(({ target, entries }) => {
          try {
            if (location.origin !== target) return;
            for (const entry of entries) sessionStorage.setItem(entry.name, entry.value);
          } catch {}
        }, { target: String(origin.origin), entries: items });
      }
      await use();
    },
    { auto: true },
  ],
});
```

### 4.3 `packages/automation/src/compiler/evidenceFixture.ts`：最小重构（零 diff 前提）

现状 `buildEvidenceFixtureLines()` 自带 `const test = pwAutoBaseTest.extend({...});` 整块。增加 seed 后必须**合并成一次 extend**（否则后者覆盖前者），因此拆成「成员块 + 前缀」：

| 导出 | 说明 |
|---|---|
| `EVIDENCE_FIXTURE_MEMBER_LINES` / `buildEvidenceFixtureMemberLines({caseId,caseName})` | **新**：`pwAutoEvidence: [ ... ],` 成员块（不含 extend 包装） |
| `EVIDENCE_FIXTURE_PREFIX_LINES` / `buildEvidenceFixturePrefixLines(...)` | **新**：`const PW_AUTO_EVIDENCE = {...};` + 空行 + 注释行 |
| `buildEvidenceFixtureLines({caseId,caseName})` | **保留**（既有单测/黄金依赖）：内部 = 前缀 + `const test = pwAutoBaseTest.extend({` + 成员块 + `});` |
| `EVIDENCE_FIXTURE_BLOCK_LINES` / `EVIDENCE_FIXTURE_PREAMBLE_LINES` | **保持不变**（值不得改变） |

硬断言（单测锁定）：`buildEvidenceFixtureLines(x).join('\n')` 与重构前的方法体产物**逐字节相等**。

### 4.4 `packages/automation/src/compiler/specCompiler.ts`

**选项（设计 §5 ①②的落地）**

```ts
export interface CompileSpecOptions {
  authSetup?: {
    statePath: string;
    indexedDB?: boolean;
    /** v5：setup 采集段输出路径（缺省 = 不采集，输出与今天逐字节一致） */
    sessionStoragePath?: string;
    /** v5：采集白名单（= system.domains 的 host 模式）；缺省 = 不过滤 */
    allowedDomains?: string[];
  };
  evidence?: boolean;
  /** v5：业务 spec 的 sidecar 绝对路径（缺省 = 不发射，输出与今天逐字节一致） */
  authSessionSeedPath?: string;
}
```

选项名定死：**`authSessionSeedPath`**（对齐设计 §5 与 §4.4「testRunner 传入 `authSessionSeedPath`」），不改名为 `sessionSeedPath`/`authSessionStoragePath`（§9-D1）。

**发射规则**

| 场景 | 发射行为 |
|---|---|
| `mode==='code'` | 忽略 `authSessionSeedPath`（不发射、不告警）；`authSetup` 仍按今天报 `VALIDATION_FAILED` |
| `authSetup !== undefined`（setup spec） | 只发**采集段**，不发 seed fixture |
| `mode==='steps' && authSetup===undefined && authSessionSeedPath` | 发 seed fixture（与 evidence fixture 合并 extend） |
| `mode==='steps' && authSetup===undefined && !authSessionSeedPath` | 与今天逐字节一致（含 evidence-only 情形） |

**setup 采集段的发射位置**：紧跟今天「保存登录态」`setup.step` **之后**、同一 test 体内（设计 §4.1 ①②③ 顺序）。

**采集段必须成立的语义**（§2.5；参考文本）：

```ts
      await setup.step('采集 sessionStorage 侧路种子', async () => {
        const allowedHosts = ["172.31.240.153", "app.example.com"];
        const collected = [];
        for (const page of context.pages()) {
          if (page.isClosed()) continue;
          const url = page.url();
          if (url === '' || url === 'about:blank') continue;
          let origin = '';
          let host = '';
          try {
            const parsed = new URL(url);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
            origin = parsed.origin;
            host = parsed.host.toLowerCase();
          } catch { continue; }
          const hostAllowed = allowedHosts.length === 0 || allowedHosts.some((target) =>
            target === host || (!target.includes(':') && target === host.replace(/:\d+$/, '')));
          if (!hostAllowed) continue;
          if (collected.some((entry) => entry.origin === origin)) continue;
          try {
            const items = await page.sessionStorage.items();
            if (items.length === 0) continue;
            collected.push({ origin, items: items.map((item) => ({ name: item.name, value: item.value })) });
          } catch {}
        }
        collected.sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0));
        fs.writeFileSync("<sidecar 绝对路径>", JSON.stringify({
          format: 'pw-auto-session-storage/1',
          capturedAt: new Date().toISOString(),
          source: 'setup',
          origins: collected,
        }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      });
```

- `allowedDomains` 用 `JSON.stringify` 字面量发射；空数组 = 不过滤（与 `matchesSystemDomain` 语义一致：**domain 带端口则要求 host 完全相等，不带端口则允许 strip 端口后相等**）；
- 采集段是**框架生成代码**，不进用户 steps（设计 §4.3）。
- **写读一致（t11）**：上面的参考文本只示意采集；实际生成的采集段在 `collected.sort(...)` 之后还内联了按 `SESSION_SEED_LIMITS` 的裁剪逻辑（limits 数值由 `SESSION_SEED_LIMITS` 在编译期以字面量发射，单一事实来源）：
  逐 item 丢弃空/超长 name（>256）与超长 value（>maxValueLength）并累计 `droppedItems`；每 origin items 超 200 的部分丢弃并计数；排序后 origins 超 50 截到前 50 并累计 `droppedOrigins`；
  之后按字节上限（`Buffer.byteLength(JSON.stringify(seed, null, 2) + '\n')`）逐 origin 试放，放不下时用二分找该 origin 最多可保留的前缀 items 数（丢弃尾部 items 并计数），整条放不下才丢弃该 origin；
  最后若有丢弃则 `console.warn('sessionStorage 侧路种子采集：已按上限裁剪（丢弃超限 items N 项、origins M 个；文件：<文件名>）')`（只含文件名），再把 `seedText()` 写入 sidecar（`mode: 0o600`）。
  裁剪**只丢弃整项/整条，不截断字符串值**（截断会产出无效 token，更难排查）。

**行号偏移**

```ts
specLineOffset = fixturePreambleLines({ evidence: evidenceInjected, seed: seedInjected })
// 0 / EVIDENCE_FIXTURE_PREAMBLE_LINES(73) / SESSION_SEED_FIXTURE_PREAMBLE_LINES(29)
// / (EVIDENCE_FIXTURE_BLOCK_LINES + SESSION_SEED_FIXTURE_BLOCK_LINES + 1)(98)
```

> **修订（t4-F7 / 实现期发现）**：原稿写成「两个 preamble 相加」，但 evidence 与 seed 合并为**同一次** `extend` 后，
> 各自 preamble 里的 `extend` 开/闭两行只能保留一份，且 import 也从「各 1 行」合并为一次。
> 实测并存时行差为 **98**，而相加式给出 73+29=102 —— 相加式**多算 4 行**（extend 开/闭 2 行 + import 1 行 + 空行 1 行）。
> 因此实现改为单一来源 `fixturePreambleLines({ evidence, seed })`（`packages/automation/src/compiler/sessionSeedFixture.ts`），
> evidence-only 仍恒等于未变的 `EVIDENCE_FIXTURE_PREAMBLE_LINES`。

四种组合（无/仅 evidence/仅 seed/两者）都必须有单测实测：`编译产物行数 − 无 fixture 基线行数 === specLineOffset`。

**import 行**（保证零 diff 的写法）

| evidence | seed | 顶部 import |
|---|---|---|
| 否 | 否 | `import { test, expect } from '@playwright/test';`（setup spec 另加 `test as setup`，同今天） |
| 是 | 否 | `test as pwAutoBaseTest, expect` + `fs` + `path`（同今天，3 行） |
| 否 | 是 | `test as pwAutoBaseTest, expect` + `fs`（2 行） |
| 是 | 是 | `test as pwAutoBaseTest, expect` + `fs` + `path`（3 行） |

**extend 组装顺序**（两者都在时）：`const test = pwAutoBaseTest.extend({` → evidence 成员块 → seed 成员块 → `});` → 空行。evidence-only 时产物必须与今天**逐字节一致**（不允许因为重构多出/少掉空行）。

### 4.5 `packages/automation/src/auth/setupSpec.ts`

```ts
export interface BuildAuthSetupSpecOptions {
  statePath: string;
  indexedDB?: boolean;
  /** v5：采集段输出路径（缺省 = 不采集） */
  sessionStoragePath?: string;
  /** v5：采集白名单 */
  allowedDomains?: string[];
}
```

透传：`compileCaseSnapshot(snapshot, { authSetup: { statePath, indexedDB, sessionStoragePath, allowedDomains } })`。其余校验（一行数据集、code 模式拒绝）**不变**。

### 4.6 `packages/automation/src/auth/capture.ts`

```ts
export interface CaptureFromCdpOptions {
  endpoint: string;
  outPath: string;
  indexedDB?: boolean;
  /** v5：sidecar 输出路径（缺省 = 不采集，行为与今天一致） */
  sessionStoragePath?: string;
  /** v5：采集白名单（= system.domains）；缺省 = 不过滤 */
  allowedDomains?: string[];
}

export interface CaptureFromCdpResult {
  outPath: string;
  bytes: number;
  indexedDB: boolean;
  /** v5：未配置 sessionStoragePath 时为 null */
  sessionStorage: { outPath: string; bytes: number; origins: string[] } | null;
}

/** v5：从 BrowserContext 采集（setup 段与 CDP 共用同一规则的自动化侧实现，便于单测注入假 page） */
export interface SessionStoragePageLike {
  url(): string;
  isClosed(): boolean;
  sessionStorage: { items(): Promise<{ name: string; value: string }[]> };
}
export async function collectSessionStorageFromContext(
  context: { pages(): SessionStoragePageLike[] },
  options: { allowedDomains?: readonly string[] },
): Promise<SessionSeedOrigin[]>;

export interface VerifyStorageStateOptions {
  statePath: string;
  url: string;
  channel?: 'chrome' | 'msedge';
  timeoutMs?: number;
  /** v5：sidecar 路径（存在则注册 addInitScript；缺省 = 不注册，行为与今天一致） */
  sessionStoragePath?: string;
}

export interface VerifyStorageStateResult {
  ok: boolean;
  finalUrl: string;
  redirectedToLogin: boolean;
  reason: string | null;
  /** v5：是否成功注册 seed init script */
  sessionSeedApplied: boolean;
  /** v5：seed 不可用时的中文原因（不含 value/绝对路径）；可用时为 null */
  sessionSeedWarning: string | null;
}
```

`verifyStorageState` 行为：`browser.newContext({storageState})` 之后、`newPage()` 之前，若 `sessionStoragePath` 且 `readSessionSeed` 成功 → 逐 origin `await context.addInitScript(...)`（与 §4.2 同一段脚本语义，origin 守卫 + try/catch）并置 `sessionSeedApplied:true`；读失败/非法 → `sessionSeedApplied:false` + `sessionSeedWarning`，**继续**校验（按无种子，结论照旧判定）。

### 4.7 `packages/automation/src/runner/{types,config,testRunner}.ts`

**types.ts**

```ts
export interface EngineAuthStateOption {
  mode: 'state';
  statePath: string;
  /** v5：sessionStorage 侧路种子绝对路径（缺省 = 不注入） */
  sessionStoragePath?: string;
}
```

`EngineRunOptions.auth` / `ResolvedEngineRunOptions.auth` 自动继承；`resolveEngineRunOptions` **不改默认值、不做补全**（缺省即 undefined）。

**config.ts**（生成 config 零变化）

```ts
if (input.auth !== undefined) {
  assertAbsolute('auth.statePath', input.auth.statePath);
  projectUse.push(`storageState: ${jsonLiteral(input.auth.statePath)}`);
  if (input.auth.sessionStoragePath !== undefined) {
    assertAbsolute('auth.sessionStoragePath', input.auth.sessionStoragePath);
  }
}
```

**禁止**在 config 里发射任何与 seed 相关的新行（seed 只走 spec fixture）。

**testRunner.ts**

1) `run()` 预检（紧跟 `checkStorageStateFile` 之后）：

```ts
let sessionSeedPath: string | null = null;
if (options.auth?.sessionStoragePath !== undefined) {
  const seed = await readSessionSeed(options.auth.sessionStoragePath);
  if (seed.ok) sessionSeedPath = options.auth.sessionStoragePath;
  else warnings.push('AUTH_SESSION_SEED_INVALID：' + seed.message + '（按无种子继续）');
}
```

2) 编译调用：

```ts
const compiled = await compileCaseSnapshot(request.caseSnapshot, {
  evidence: options.evidence,
  ...(sessionSeedPath === null ? {} : { authSessionSeedPath: sessionSeedPath }),
});
```

3) `AuthSetupRunRequest` 增 `sessionStoragePath?: string`（缺省 = `sessionSeedPathFor(statePath)`）。

4) `AuthSetupRunResult` 增：

```ts
sessionStorage: { path: string; bytes: number; origins: string[] } | null;
warnings: string[];
```

5) `runAuthSetup` 清理/校验规则（设计 §4.3「`runAuthSetup` 在跑前要同时删旧 sidecar」）：

| 阶段 | 规则 |
|---|---|
| 跑前 | `await fs.rm(statePath,{force:true})` **之后**新增 `await fs.rm(sessionSeedPath,{force:true})`（防旧文件掩盖假成功，与既有「先删旧存档」同理） |
| 跑后-成功 | 先 `checkStorageStateFile(statePath)`（不变，不 ok → `AUTH_SETUP_FAILED`）；再 `readSessionSeed(sessionSeedPath)`：<br>• `ok` 且 `origins.length > 0` → `result.sessionStorage = {path,bytes,origins}`<br>• `ok` 且 `origins.length === 0` → `result.sessionStorage` 同上，另 `warnings.push('AUTH_SESSION_STORAGE_EMPTY：…')`<br>• `reason:'missing'` → `result.sessionStorage = null`，**不告警、不失败**<br>• `reason:'invalid'` → `result.sessionStorage = null` + `warnings.push('AUTH_SESSION_SEED_INVALID：…')`，**不失败** |
| 失败/取消 | 与今天一致（`AUTH_SETUP_FAILED`），`sessionStorage: null` |

### 4.8 `apps/api/src/services/auth.ts`

**新增/改动成员**

```ts
/** sidecar 元数据（对外只回 origins/条数/字节/时间） */
export interface SessionSeedMeta { present: boolean; origins: string[]; bytes: number; capturedAt: string | null }

export type AuthPlan =
  | { mode: 'none'; reason: string; systemId: string | null }
  | { mode: 'state'; profileId: string; statePath: string; sessionSeedPath: string; systemId: string | null; snapshot: RunAuthSnapshot }
  | { mode: 'setup'; systemId: string; loginCaseId: string; statePath: string; sessionSeedPath: string; snapshot: RunAuthSnapshot };

/** 档案级 sidecar 路径（= sessionSeedPathFor(statePathOf(profileId))） */
private sessionSeedPathOf(profileId: string): string;

/** 读 sidecar 元数据；不存在 → present:false（不抛） */
async sessionSeedMetaOf(statePath: string): Promise<{ meta: SessionSeedMeta; notice: string | null }>;

/** 运行期闸门：文件校验 + 域名交集 + 开关 → 决定是否把 sidecar 交给引擎 */
async sessionSeedGateOf(input: {
  sessionSeedPath: string;
  domains: readonly string[] | null;   // null = 未知系统（override 档案）
  inject: boolean;                     // settings.injectSessionStorage === 'auto' && config.authSessionStorageEnabled
}): Promise<{ path: string | null; notice: string | null; meta: SessionSeedMeta }>;

/** setup 预登录：返回 sidecar 元数据与告警（签名变更，内部契约） */
async runSetup(plan: Extract<AuthPlan, { mode: 'setup' }>, workspaceDir: string, signal?: AbortSignal):
  Promise<{ statePath: string; sessionStorage: SessionSeedMeta; warnings: string[] }>;
```

**逐方法改动**

| 方法 | 改动 |
|---|---|
| `upload()` | 新增 `body.sessionStorage` 处理：`buildSessionSeedFromOrigins({source:'upload', origins, capturedAt})`；（超限/非法 → `PAYLOAD_TOO_LARGE` / `AUTH_SESSION_SEED_INVALID`）；把 `seed` 传给 `register()` |
| `register({..., sessionSeed?})` | 写 sidecar（`writeSessionSeed`）到 `sessionSeedPathOf(id)`；DB 写入 4 个 sidecar 字段；审计 detail 追加 `hasSessionStorage`、`sessionStorageBytes`、`sessionStorageSha256`（§9-D10） |
| `captureStateOf()` | 返回 `{ state, sessionSeed }`：CDP 路径传 `sessionStoragePath`+`allowedDomains`（= 档案 systemId 的 domains，若可解析）→ `captureStorageStateFromCdp` 产物里取 `sessionStorage`，再 `readSessionSeed` 归一为 `SessionStorageSeed | null`；cli 路径恒 `null` |
| `capture()` | 把 `captureStateOf` 的 `sessionSeed` 传给 `register()`；`source` 分别 `'cdp'` / `'cli'` |
| `refresh()` | 与 capture 同构：原地覆盖 storageState 后，**同时**覆盖 sidecar（`writeSessionSeed`）或删除旧 sidecar（新采集为空 → `removeSessionSeed` + 4 字段清零）；审计 detail 追加 `hasSessionStorage` |
| `verify()` | `verifyStorageState({..., sessionStoragePath: <存在则传>})`；响应带 `sessionSeedApplied` |
| `status()` | 计算 `sessionStorage` 与 `sessionStorageNotice`：`strategy==='setup'` 用 `setupStatePath` 派生；`local-browser` 用档案 statePath 派生；`none/disabled` → `null`。**`status` 字段判定保持原样** |
| `planForCase()` | `state` / `setup` 两种返回都补 `sessionSeedPath`（`mode:'none'` 不加） |
| `precheck()` | `state` 分支追加 sidecar 校验：`reason:'invalid'` → warnings 追加降级文案；不阻断 |
| `delete()` | 删除档案时一并 `removeSessionSeed(sessionSeedPathOf(id))` |
| `settingsOf()` / `putSettings()` | 读写 `injectSessionStorage`（缺省 `'auto'`） |

### 4.9 `apps/api/src/services/runs.ts` + `repositories/{runs,auth-profiles,auth-settings}.ts`

| 位置 | 改动 |
|---|---|
| `executeSnapshot`（约 L1761/L1768 两处 `caseEngineOptions.auth`） | 先 `const gate = await this.auth.sessionSeedGateOf({ sessionSeedPath: plan.sessionSeedPath, domains, inject })`；`gate.notice !== null` → `base.warnings.push(gate.notice)`；仅当 `gate.path !== null` 才 `auth: { mode:'state', statePath, sessionStoragePath: gate.path }`；置 `sessionStorageInjected = true` |
| `domains` 取值 | `plan.systemId !== null` → `requireSystem(db, plan.systemId).domains`；否则 `null` |
| `setupCache` | 改为缓存 `{ statePath, sessionStorage }` 对象（setup 只跑一次，元数据复用） |
| `setup` 分支 | `const setup = await this.auth.runSetup(...)`；`base.warnings.push(...setup.warnings)`；`auth: { mode:'state', statePath: setup.statePath, ...(gate.path ? {sessionStoragePath: gate.path} : {}) }` |
| 记账 | `base.sessionStorageInjected = base.sessionStorageInjected \|\| (caseEngineOptions.auth?.sessionStoragePath !== undefined)`；终态经 `finishRun(..., { sessionStorageInjected })` 落 `runs.session_storage_injected`；`runRepo.saveRunProgress` 同步可选写入 |
| `repositories/runs.ts` `authFieldsOf(snapshotJson, sessionStorageInjected)` | 当 `sessionStorageInjected === null` 时**不发射**该字段；否则给每个 plan 追加 `sessionStorageInjected` |
| `repositories/auth-profiles.ts` | 4 列读写 + `mapSummary` 补 4 字段；`updateAuthProfileMeta` 支持覆盖 sidecar 字段（refresh 用） |
| `repositories/auth-settings.ts` | `inject_session_storage` 读写 |
| `snapshot.ts` | `RunAuthCasePlan.plan` 已含 `sessionStorageInjected`（通过 `RunAuthSnapshot` 可选字段，无需改结构） |

### 4.10 `apps/api/src/config.ts`

```ts
/** v5：sessionStorage 侧路种子的全局注入开关（PW_AUTH_SESSION_STORAGE=0 → 全局不注入） */
authSessionStorageEnabled: boolean;
```

读取：`readBool01(env, 'PW_AUTH_SESSION_STORAGE', true)`（与 `PW_AUTH_ENABLED` 同口径）。`PW_AUTH_ENABLED=0` 时行为完全回到 v4（不采集、不注入、不展示）。

### 4.11 契约导出

`packages/contracts/src/auth.ts` 追加导出的类型/常量：`SessionSeedSource`、`SessionSeedItem`、`SessionSeedOrigin`、`SessionStorageSeed`、`sessionStorageSeedSchema`、`uploadSessionStorageSeedSchema`、`SESSION_SEED_FORMAT`、`SESSION_SEED_LIMITS`、`SESSION_SEED_SOURCES`、`INJECT_SESSION_STORAGE_MODES = ['auto','off'] as const`、`AUTH_SESSION_NOTICE_MAX_LENGTH`（= 500）、`clampAuthSessionNotice`（告警文案截断，§9-D16）。`index.ts` 已经 `export * from './auth.ts'`，无需改。

---

## 5. 兼容与零 diff 约束（设计 §2 G3、§4.4「无 seed 时」）

| # | 约束 | 机器证明方式 |
|---|---|---|
| C1 | 无 seed 时业务 spec **逐字节不变** | `compiler-golden.test.ts`（v1 语料黄金）+ 现有 `compiler*.test.ts` 全绿；新增「evidence-only 产物 === 重构前函数产物」单测 |
| C2 | 无 seed 时 `playwright.config.ts` **不新增任何行** | 现有 `config-v2/config-v3` 单测全绿；新增「`auth.sessionStoragePath` 不影响 config 文本」断言 |
| C3 | `specLineOffset` 在无 seed 时值不变 | 既有行号换算单测（`json-report` / `alignSpecLocations`）全绿 |
| C4 | 旧档案可解析 | DB 旧行（新列默认值）→ summary 4 字段为 `false/[]/0/null`；`authProfileSummarySchema` 仍解析通过 |
| C5 | 旧响应可解析 | 契约新字段全部 `.optional()`；`authStatusResponseSchema`/`authProfileSummarySchema`/`runAuthSnapshotSchema` 用旧 JSON 解析必须通过（单测） |
| C6 | `auth status` 状态机不变 | 现有 `auth-systems/auth-remediation` 单测全绿；新增「sidecar 存在/损坏都不改变 status」断言 |
| C7 | `cli`/`mcp` 来源能力不变 | `hasSessionStorage === false`，无 sidecar 文件；`authSourceAllowsIndexedDB` 语义不动 |
| C8 | 总闸关闭回到 v4 | `PW_AUTH_ENABLED=0` 时：不采集、不注入、`run.auth.sessionStorageInjected` 不发射 |
| C9 | 迁移幂等 | `migrations.test.ts` 全绿；旧库升级后既有行读得出 |
| C10 | 文案无泄漏 | 任何新增 message/warning 不含 value、不含绝对路径（`redactAbsolutePaths` / `baseNameOf`）；e2e 断言响应与产物不含种子值 |

---

## 6. 测试清单（设计 §7 的落地口径）

### 6.1 契约单测 — `packages/contracts/src/__tests__/auth-session-storage.test.ts`（新）

- `sessionStorageSeedSchema`：合法样例通过；`format` 错 → 拒；`origins` 51 条 → 拒；单 origin 201 项 → 拒；`name` 257 → 拒；`value` 8193 → 拒；`origin` 非 http(s)（`ftp://`、`javascript:`、`about:blank`）→ 拒；多余键 → 拒（`.strict()`）；
- `uploadSessionStorageSeedSchema`：不传 `source` 通过；传 `source` → 拒；`format` 缺省通过、传错拒；
- `SESSION_SEED_LIMITS` 与 schema 边界一致（防止两处漂移）；
- 旧 JSON 解析：无 4 个新字段的 summary、无 `sessionStorage` 的 status response、无 `sessionStorageInjected` 的 run auth 快照都能 parse 通过（C5）；
- `ERROR_CODES` 含新 3 码且 `ERROR_HTTP_STATUS` 齐全（`Record` 完整性）。

### 6.2 automation 单测

| 文件 | 覆盖 |
|---|---|
| `session-seed.test.ts`（新） | `sessionSeedPathFor` 四种输入（§2.1 表格）；`normalizeSeedOrigin`；`buildSessionSeedFromOrigins` 去重/排序/裁剪 + warnings；`readSessionSeed` 的 missing/invalid/ok 三分支与文案（无绝对路径、无 value）；`writeSessionSeed` 原子写 + 0600 + 返回 origins；1 MiB 上限；`sessionSeedOriginsInDomains`（带端口/不带端口） |
| `session-seed-fixture.test.ts`（新） | 生成的成员块含 sidecar 路径、含 origin 守卫、含 try/catch、含 `{ auto: true }`、**不含任何 token**；`SESSION_SEED_FIXTURE_BLOCK_LINES` 与数组长度一致 |
| `compiler-v5-seed.test.ts`（新） | ①无 seed：产物与 `compileCaseSnapshot(snapshot,{evidence:true})` 逐字节相等；②seed + evidence：**只有一次** `pwAutoBaseTest.extend(`，两个成员都在；③仅 seed：import 2 行形态；④四种组合的 `specLineOffset === 实测行差`；⑤code 模式传 `authSessionSeedPath` 不发射；⑥setup spec 含采集段、含 `page.sessionStorage.items()`、含 `mode: 0o600`、含 `source:'setup'`，且**不含** seed fixture |
| `auth-helpers.test.ts`（扩） | `collectSessionStorageFromContext`：closed page 跳过、about:blank 跳过、跨域（不命中 domains）跳过、同 origin 只取首个非空、items 抛错跳过、全空返回 `[]` |
| `auth-config.test.ts`（扩） | `auth.sessionStoragePath` 相对路径 → 抛；绝对路径不改变 config 文本（C2） |
| `compiler-golden.test.ts`（不改） | 必须全绿（C1） |

### 6.3 api 单测

| 文件 | 覆盖 |
|---|---|
| `auth-session-storage.test.ts`（新） | upload 带 `sessionStorage` → summary 4 字段正确 + 文件落盘（0600）；upload 传坏 `format` → 422 `AUTH_SESSION_SEED_INVALID`；upload 传 `source` → 422；`status` 返回 `sessionStorage` 元数据且 `status` 仍按 storageState 判定（C6）；`setup` 策略下 `sessionStorage` 从 `setup-<systemId>.session.json` 派生；`injectSessionStorage='off'` 持久化并可读回；`PW_AUTH_SESSION_STORAGE=0` → 注入关闭但采集/展示仍工作；`delete` 档案连带删 sidecar；`refresh` 覆盖 sidecar / 空采集清空旧 sidecar |
| `run-auth-session.test.ts`（新） | 建 run 跑假引擎：带 sidecar → `engine.run` 收到的 `options.auth.sessionStoragePath` 等于派生路径；sidecar 缺失 → 不传路径（C1 语义）且无告警；sidecar origins 与 system.domains 无交集 → 不传 + warning `AUTH_SESSION_ORIGIN_MISMATCH`；sidecar 损坏 → 不传 + warning `AUTH_SESSION_SEED_INVALID`；run 终态 `run.auth.sessionStorageInjected === true/false` 与 DB 列一致 |
| `auth-db.test.ts`（扩） | 迁移 16 幂等；旧行升级后 4 字段为默认值（C9/C4） |
| 既有 `auth-*.test.ts` / `run-auth.test.ts` / `runs.test.ts` | 必须全绿 |

### 6.4 e2e（设计 §7「e2e」1–5）

新增 `tests/e2e/specs/a21-auth-session-storage.spec.ts`（`a19-auth.spec.ts` 不动、必须全绿）。

**fixture 站点增量**（`tests/e2e/fixtures/server.mjs`，本轮 e2e 的前置）：

| 路由 | 行为 |
|---|---|
| `GET /session-login` | 登录壳页；`[data-testid=session-login-submit]` 点击后执行 `sessionStorage.setItem('pw_session_token', <token>)` 并 `location.assign('/session-protected')` |
| `GET /session-protected` | `<head>` 内联脚本：`if (!sessionStorage.getItem('pw_session_token')) location.replace('/session-login?next=%2Fsession-protected')`；有 token 时渲染 `[data-testid=session-protected-content]` 哨兵文本 |

token 常量与 `AUTH_COOKIE_VALUE` 同源方式：`support/env.ts` 新增 `SESSION_TOKEN`（默认 `pw-e2e-session-token-9c31`，env `PW_E2E_SESSION_TOKEN`），config 的 fixture `env` 传入。服务端**不读** sessionStorage（浏览器侧不可读），只提供外壳。

用例：

| # | 场景 | 断言 |
|---|---|---|
| E1 | `setup` 策略：登录配方 = 打开 `/session-login` + 点提交 + 停在 `/session-protected`；业务用例只 `goto /session-protected` + 断言哨兵文本 | 业务用例 passed；`GET /auth/status` 的 `sessionStorage.present === true`、`origins` 含 fixture origin；`run.auth.sessionStorageInjected === true` |
| E2 | `local-browser` 策略：CDP 抓取后同 E1 | 同 E1（需 `PW_AUTH_ALLOW_LOCAL_BROWSER=1` 与可用端点；不可用时 skip 并显式标注） |
| E3 | 反向对照：删除 `setup-<systemId>.session.json` 后重跑业务用例 | 用例 failed 且最终 URL 落在 `/session-login`（证明是种子生效，不是碰巧） |
| E4 | origin 不匹配：把 sidecar 的 `origin` 改成另一 host（如 `http://127.0.0.1:9`）后重跑 | run warnings 含 `AUTH_SESSION_ORIGIN_MISMATCH`（与系统 domains 无交集 → 不注入）；业务用例最终 URL 落回 `/session-login` |
| E5 | 既有登录态回归 `a19-auth.spec.ts` | 全绿 |

### 6.5 ETMS 真实站点验收（设计 §7 末段，人工）

1. 系统 `ETMS` 的 auth 切到 `setup`（登录配方 = 现有 5 步 + 一行凭据数据集）；
2. 跑一次 run，确认 `setup-<systemId>.session.json` 生成且 `origins` 含 `http://172.31.240.153:8012`；
3. 4 条业务 NL 用例**删掉「登录」步骤**后跑 run：一次 run 只登录 1 次（setup），4 条全 passed；
4. 反向对照：删 sidecar 后重跑，落回 `#/login`；
5. 记录到 `docs/verification/`（沿用既有验收证据目录约定）。

---

## 7. 验收命令（按此顺序跑，任一红即不得合并）

```bash
cd pw-auto-framework

# 1) 三个包的类型检查（渐进零错误）
pnpm -r run typecheck

# 2) 三包单测（contracts / automation / api）
pnpm --filter @pw-auto/contracts run test:unit
pnpm --filter @pw-auto/automation run test:unit
pnpm --filter @pw-auto/api run test:unit
# 等价一次性：pnpm -r run test:unit

# 3) e2e（自动拉起 fixture 站点 + API + Vite，见 tests/e2e/playwright.config.ts）
pnpm test:e2e -- a21-auth-session-storage.spec.ts a19-auth.spec.ts
# 全量回归：pnpm test:e2e

# 4) 契约/能力面漂移检查（contracts 有 gen:surface 纪律）
pnpm --filter @pw-auto/contracts run parity:check
```

判定：1/2/4 必须 0 失败；3 中 E1/E3/E4/E5 必须通过，E2 允许在「本机无 CDP 端点」时 skip（skip 理由必须写明 `AUTH_SESSION_*` 以外的前置条件）。

---

## 8. 文档修正清单（设计 §5 末两行）

| 文件 | 位置 | 现状 | 改成 |
|---|---|---|---|
| `docs/AUTH.md` | L17（§0 能力表） | 「sessionStorage 承载 token 的站点 ❌ 不支持；请改用 setup 策略」 | 改为 ✅ 支持（`setup` / `local-browser` 产 sidecar + 生成期注入；`cli` 无此能力），指向本契约 §2/§4.4 |
| `docs/AUTH.md` | L125（§7 限制） | 「sessionStorage 不支持：见 §0；请用 setup 策略」 | 改写为「sidecar 机制 + 三条限制：只采当时打开的 page、标签页级语义、`cli` 不产 sidecar」，并写明 `PW_AUTH_SESSION_STORAGE=0` 与 `injectSessionStorage:'off'` |
| `docs/AUTH.md` | 新增小节 | — | 新增「§X sessionStorage 侧路种子」：路径派生、format、上限、错误码与告警、注入开关、审计字段 |
| `docs/USER_GUIDE.md` | L385 | 「sessionStorage 承载 token 的站点（请改用 setup 策略）」 | 改为「setup / local-browser 自动适配；`cli` 不支持」，并给出「删掉用例内登录步骤」的操作建议 |
| `README.md` | L25（登录态行） | 「**未实现**：… sessionStorage 承载 token」 | 从「未实现」清单移除，改述为「sessionStorage 侧路种子（P1+P2）」 |
| `skills/pw-auto-test/references/auth-profiles.md` | L36（策略表） | 「只有 sessionStorage 存 token → `setup`；官方 storageState 不覆盖 sessionStorage」 | 改为「`setup`（推荐）/ `local-browser`：sidecar 采集 + 生成期注入；`cli` 不支持；判据改为看 `hasSessionStorage`」 |
| `docs/api-contract.md` | 档案上传/状态章节 | 无 `sessionStorage` 字段 | 追加 `sessionStorage`（upload）、4 个摘要字段、`sessionStorage`/`sessionStorageNotice`（status）、`injectSessionStorage`（settings），字段口径见 §3 |

---

## 9. 设计稿未定项：明确决定（含理由）

| 编号 | 设计稿未定/含混处 | 本轮决定 | 理由 |
|---|---|---|---|
| D1 | 编译选项名、fixture 名、upload 字段名 | 编译选项 `authSessionSeedPath`（业务）/ `authSetup.sessionStoragePath`（采集）/ `authSetup.allowedDomains`；fixture 名 `_pwAutoAuthSeed`；upload 字段 `sessionStorage`；设置项 `injectSessionStorage` | 与设计 §5 命名保持一致；采集白名单在编译期只知道 `system.domains`（host 模式），故用 `allowedDomains` 而非 `allowedOrigins` |
| D2 | 采集白名单过滤在哪一侧 | **采集侧**（setup 段内联 matcher / CDP 的 `collectSessionStorageFromContext`）；注入侧只按 sidecar 自身 origins + origin 相等守卫 | 设计 §4.3 要求「只保留 system.domains 命中的 origin」；注入侧再算交集需要把 domains 拼进 spec，徒增 spec 体积与漂移风险 |
| D3 | §4.8「注入只对 seed.origins 且与 system.domains 交集内」怎么落实 | 运行期在 **api** 做一次交集判定（`sessionSeedGateOf`）：交集空 → 不注入 + `AUTH_SESSION_ORIGIN_MISMATCH` 警告 | 该场景主要来自 upload/跨系统复用档案，编译期不具备 domains 上下文 |
| D4 | sidecar 空采集：不写文件 vs `origins: []` | **写 `origins: []`** | 能区分「采集过但为空」（EMPTY）与「没跑过 setup」（missing），诊断价值高；配合跑前删除旧 sidecar，不会掩盖假成功 |
| D5 | `sessionStorageInjected` 写在哪 | `runs.session_storage_injected` 列 + 读取时注入到 `run.auth` 与 `run.authCases[].plan` | 创建 run 时无法预知注入结果（setup 在 executeSnapshot 才跑）；写列可保证非 uniform 的 run 也能看到事实 |
| D6 | 摘要是否回 `sha256` | **不回**（§4.6 的 4 字段为准）；sha256 只写审计 detail | §4.6 与 §4.8 口径不一致；摘要是对 UI 的载荷，sha256 无展示用途，避免多一个需要长期兼容的字段 |
| D7 | warning 级错误码是否进 `ERROR_CODES` | 进（供统一前缀），但**不抛**、不产生响应；HTTP 映射填 409 占位 | `ERROR_CODES` 已是告警文本前缀的单一来源；`Record<ErrorCode, number>` 必须齐全 |
| D8 | sidecar 非法时「按无种子处理」与「不静默通过」如何同时满足 | 分场景：**upload** → 422 拒绝；**运行/状态** → 不阻断，但必须留下带码前缀的 warning（run warnings / `sessionStorageNotice` / `console.warn`） | 用户可纠正的错误在入口拒绝；基础设施抖动不应让业务用例假失败，但必须可归因 |
| D9 | 摘要 4 字段落库 vs 读文件 | **落库**（迁移 16） | 列表是分页热路径；sidecar 仍是 value 唯一载体 |
| D10 | 是否需要在摘要里区分「种子来自哪个通道」 | 不新增字段；`source` 已在档案 `source` 里 | 避免冗余；`setup` 派生的 status 元数据不需要来源字段 |
| D11 | `verify` 是否也要注入 | 要（`sessionStoragePath` 可选参数，默认不传即维持旧行为） | 设计 §4.5 G5：不注入会对 sessionStorage 站点永远误判 |
| D12 | `PW_AUTH_SESSION_STORAGE` 的语义 | 只关**注入**，不关采集/展示 | 便于线上快速止血：保留可观测性，只停掉影响面 |
| D13 | setup spec 里采集段的 `capturedAt` 是否确定性 | 不需要（运行时产物，不进黄金快照） | 只有 *编译产物* 需要字节确定；采集文件是运行产物 |
| D14 | code 模式传入 seed 的处理 | 静默忽略（不发射、不告警） | code 模式 spec 由用户自带，框架无发射点；P3 再议 |
| D15 | `system.domains = []`（未配置域名）时三处口径 | **统一为「交集为空 → 不注入」**：采集侧仍不过滤（能采到 sidecar，保持可观测），运行期闸门 `sessionSeedGateOf` 不注入并给 `AUTH_SESSION_ORIGIN_MISMATCH`，status 视图给出**同一条** notice | 空域名系统的 `sessionSeedOriginsInDomains` 必然返回 `[]`；若 status 静默跳过（原实现 `domains.length > 0 &&`），用户会看到「能采到却永不注入且无提示」。让 gate 与 status 同一结论，才能从 `sessionStorageNotice` 一眼归因；采集侧保持「空=不过滤」是为了不丢诊断信息（域名可后补） |
| D16 | 侧路种子告警文案是否允许出现绝对路径 | **不允许**：`authSessionOriginMismatchMessage` 做计数式摘要（前 3 项 + 「等 N 个」）并 `clampAuthSessionNotice` 收敛到 500 字；生成的 seed fixture `console.warn` 只输出**文件名**（编译期取 basename），绝对路径仅用于 `fs.readFileSync` | 契约 §2.3/C10 要求文案不含绝对路径，而 §4.2 参考文本曾把 `_pwAutoAuthSeedPath` 拼进 warn —— 两处矛盾以 C10 为准（Playwright stdout/日志会进运行产物与索引） |
| D17 | `maxValueLength` 是否仍为 8192 | **提升到 65536（64 KiB）**；其余上限（文件 1 MiB、origins 50、每 origin items 200、name 256、origin 2048）不变 | t11（ETMS 真实验收）：真实业务系统会在 sessionStorage 放整份用户信息/路由表 —— ETMS 实测 `appUserInfo` 13322 字符、`routers` 12925 字符，旧上限 8192 使读侧逐项校验把整份 sidecar 判 `AUTH_SESSION_SEED_INVALID`、注入被闸门拒绝（功能在真实站点完全不可用）。10–30 KB 的 JSON 值在业务系统里很常见，64 KiB 留足余量；总量仍由 `maxBytes=1 MiB` 兜底（防炸内存边界，不放大） |
| D18 | 写侧（setup 采集段）与读侧校验口径不一致 | **写前按同一套 `SESSION_SEED_LIMITS` 裁剪**：超长 name/value 的 item 整项丢弃并计数（**不截断字符串值**——截断会产出无效 token 更难排查）、每 origin items ≤200、origins ≤50、序列化字节 >1 MiB 时从尾部丢弃 items/整条 origins（逐 origin 试放 + 二分找该 origin 可保留的前缀 items）；丢弃计数经 `console.warn`（只含文件名）。CDP 路径由 `buildSessionSeedFromOrigins` 同规则裁剪并返回 warnings | t11：旧实现把 `page.sessionStorage.items()` 原样落盘，ETMS 的 13 KB value 直接写出一个自己读不回来的文件（blocker）。写读必须同源：`readSessionSeed` 的每条上限，采集段落盘前都要满足 |

---

## 10. 分期与提交检查点

| 阶段 | 交付 | 检查点（可独立评审） |
|---|---|---|
| **P1-a 契约** | `packages/contracts/src/auth.ts` + `common.ts` 增量；本文件 §3 的 schema 单测 | `pnpm --filter @pw-auto/contracts run test:unit` 全绿 |
| **P1-b 种子与编译** | `sessionSeed.ts`、`sessionSeedFixture.ts`、`evidenceFixture` 拆分、`specCompiler` 选项、`setupSpec` 透传 | `compiler-golden` 全绿 + 新增零 diff 单测 |
| **P1-c setup 采集 + 注入链路** | `testRunner`（预检/编译传参/`runAuthSetup` 清理校验）、`runner/types`、`runner/config` | automation 单测全绿 |
| **P1-d verify + 状态 + 文档** | `capture.verifyStorageState`、`api/auth.status/verify/precheck/planForCase/runSetup`、文档 4 处 | api 单测 + 文档 diff 审阅 |
| **P1-e ETMS 验收** | 设计 §7 末段 4 步 | 4 条用例全 passed、一次 run 只登录 1 次 |
| **P2-a CDP 采集 + upload** | `captureStorageStateFromCdp` 采集、api `capture/refresh/upload/register`、迁移 16 | api 单测 + 迁移幂等 |
| **P2-b run 快照 + 开关** | `runs.ts` 闸门与记账、`repositories/runs` 读取、`config.authSessionStorageEnabled`、`injectSessionStorage` | `run.auth.sessionStorageInjected` 单测 |
| **P2-c e2e** | fixture 站点增量 + `a21-auth-session-storage.spec.ts`（E1–E5） | §7 命令 3 全绿 |

> 合并前置：§5 的 C1–C10 有机器证明，§6 的测试清单逐项有对应测试文件，§7 的四条命令全绿。
