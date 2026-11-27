# 本地用例集目录约定（workspace.mjs 行为契约）

> 一句话：把「用例 / 业务语义 / 数据集」写成**目录里的 Markdown + CSV**，用 `scripts/workspace.mjs` 与框架
> API 双向对齐（本地是唯一可编辑源），`.pw-sync.json` 记录基线，因此**重复 apply 幂等**、冲突可判、可回滚。

**本文是实现口径的唯一来源**：与 `skills/pw-auto-test/scripts/workspace.mjs` 逐条对应（命令、六个状态、
front-matter 字段、限额、白名单、`_meta.json` / `.pw-sync.json` 字段）。改脚本必须同步改本文，反之亦然。

---

## 0. 边界（先看）

| 项 | 约定 |
|---|---|
| 根目录白名单 | **仅** `%USERPROFILE%\Desktop` 与 `%TEMP%`（含 `TMP` 与 `os.tmpdir()` 别名）之下；其他路径一律 `exit 2`，不提供绕过开关 |
| 写盘范围 | 只写根目录内的 `.pw-sync.json` 与 `init` 时的 `_meta.json`；**不写** harness 的 skills 目录、不写仓库 |
| 远端范围 | 只调本机框架 API（`--api-base` > `$PW_API_BASE` > `_meta.baseUrl`（新）/`_meta.apiBase`（旧）> `http://127.0.0.1:8787`） |
| 模型 | 不调用任何模型端点：生成任务由外部 agent 领取（`--generate` 只建任务，不生成步骤） |
| 编码 | 读写 UTF-8；`_meta.json` / `.pw-sync.json` **必须无 BOM**；读入时容忍并剥离 BOM（旧文件） |
| 零依赖 | 只用 Node 内置 + `scripts/api.mjs`；不需要 npm 安装 |

---

## 1. 目录树

```text
<root>/                                  # 必须在桌面或 %TEMP% 之下（见 §7）
├─ _meta.json                            # 必填：用例集元信息（init 生成，无 BOM；含 format + dirs）
├─ .pw-sync.json                         # 工具生成：同步基线（apply 写入，无 BOM；不要手改）
├─ 用例/                                  # 用例（dirs.cases；可再分子目录，深度 ≤ 4）
│  ├─ login.spec.md
│  └─ checkout/
│     └─ refund.spec.md
├─ 语义/                                  # 业务语义（dirs.semantics；单层，不递归）
│  └─ open-login.semantic.md
└─ 数据集/                                # 数据集（dirs.datasets；单层，CSV；首行列名）
   └─ login.csv
```

规则：

1. **目录名可配（D7）**：默认中文 `用例/ 语义/ 数据集/`；可在 `_meta.json` 的 `dirs{cases,semantics,datasets}` 改名。
   无论配置成什么，**中英文别名始终被扫描**：`用例`/`cases`、`语义`/`semantics`、`数据集`/`datasets`
   （三个候选目录若都存在，会合并扫描；manifest 里记录实际相对路径）。旧目录布局无需迁移即可继续用。
2. 文件名/后缀才是类型判据，与目录名无关：`.spec.md` = 用例、`.semantic.md` = 语义、`.csv` = 数据集
   （子目录只在用例目录允许，且深度 ≤ 4；语义/数据集只扫单层）。
3. 其他文件（`README.md`、图片、`notes/*.md` 等）被**忽略**并在输出里列在「忽略」行；不会被删除，也不会同步。
4. 以 `.` 开头的文件/目录被跳过（`.git`、`.pw-sync.json` 等）。
5. 每个 `.spec.md` 只能引用一个数据集；每个 CSV 必须且只能被**一个**用例引用（API 的数据集归属用例），
   否则该条目为 `invalid`。数据集引用可写实际路径（`数据集/login.csv`）、英文别名（`datasets/login.csv`）
   或唯一裸文件名（`login.csv`，仅当只有一个同名 CSV 时）。

---

## 2. `_meta.json`

`init` 生成**新格式**；必填字段只有 `format` 与 `name`，其余可人工补充。

```json
{
  "format": "pw-auto-workspace/1",
  "name": "login-suite",
  "description": "本地用例集（workspace.mjs 维护；约定见 references/workspace-layout.md）",
  "systemId": "sys_abc",
  "baseUrl": "http://127.0.0.1:8787",
  "dirs": { "cases": "用例", "semantics": "语义", "datasets": "数据集" },
  "defaultTags": ["@workspace"],
  "createdAt": "2026-11-27T04:20:00.000Z",
  "updatedAt": "2026-11-27T04:20:00.000Z"
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `format` | string | ✅（新格式） | 必须是 `pw-auto-workspace/1`；其他值 `exit 2`（拒绝猜测语义） |
| `name` | string | ✅ | 非空；仅用于报告与未来套件命名，不参与同步 |
| `description` | string | ❌ | 任意说明，不上传 |
| `systemId` | string | ❌ | 用例未写 `systemId` 时的兜底（被测系统 id）；≤ 160 字符 |
| `baseUrl` | string | ❌ | 默认 API 地址（新格式）。优先级：`--api-base` > `$PW_API_BASE` > 本字段 > `http://127.0.0.1:8787`；必须是 http(s) |
| `dirs` | object | ❌ | `{cases, semantics, datasets}`：三个**单层**目录名（不含 `/`、`\`、盘符，不以 `.` 开头，不能重名）；缺省为中文默认名 |
| `defaultTags` | string[] | ❌ | 合并到每个用例 tags（去重后 ≤ 20） |
| `createdAt` / `updatedAt` | ISO-8601 | ❌ | `init` 写入，之后不强制更新 |

**旧格式兼容（不迁移、不破坏）**：只有 `schemaVersion: 1` 而没有 `format` 的 `_meta.json` 继续可 `scan/apply`，
`apiBase` 作为 `baseUrl` 的旧名继续生效，目录默认取 `用例/语义/数据集` **同时**扫描英文 `cases/semantics/datasets`。
`init` 只在没有 `_meta.json` 时写新格式（`--force` 才重建），因此老用例集不会被自动改写。

> `_meta.json` **不参与** diff；它不产生远端对象。缺文件 → `exit 2`（提示先 `init`）。
> `_meta.json`/`.pw-sync.json` 都是 UTF-8 无 BOM；读入时容忍旧文件 BOM。

---

## 3. `.spec.md` / `.semantic.md`：front-matter + 正文

front-matter 是**极简 key: value**（不引入 YAML 依赖）：

- 第一行必须是 `---`，结束行也是 `---`；中间每行 `key: value`（单行值），`#` 开头为注释。
- **未知字段直接报错**（`invalid`），避免拼写错误被静默忽略；字段重复也报错。
- 结束 `---` 之后的全部内容是 NL 正文（一行一句，规则见 `nl-to-case.md`）；正文为空 → `invalid`。

### 3.1 用例 `.spec.md`

```markdown
---
name: 登录后看到欢迎语
description: 冒烟：登录 → 欢迎语
tags: @smoke, @auth
dataset: 数据集/login.csv
semantics: 打开登录页, 提交登录
systemId: sys_abc
enabled: true
---
打开 https://demo.example.com/login
在「用户名」输入 {{用户名}}
点击「登录」
页面上应该出现「欢迎，{{用户名}}」
```

| 字段 | 必填 | 取值 | 说明 |
|---|---|---|---|
| `name` | ❌ | ≤ 200 字 | 缺省 = 文件名去 `.spec.md` |
| `description` | ❌ | ≤ 2000 字 | 缺省空串 |
| `tags` | ❌ | 逗号分隔，≤ 20 个，单个 ≤ 30 字 | 与 `_meta.defaultTags` 合并去重 |
| `dataset` | ❌ | `数据集/xxx.csv`（或 `datasets/xxx.csv` / 唯一裸文件名） | 必须存在且只被本用例引用；目录名按 `dirs` 解析，中英文别名都接受 |
| `semantics` | ❌ | 逗号分隔的语义 `name` | 仅 `--generate=semantic-first` 时做门禁（引用未 accept 的语义 → 跳过生成任务） |
| `systemId` | ❌ | 资源 id | 登录态归属（见 `auth-profiles.md`） |
| `enabled` | ❌ | `true` / `false`（兼容 `1/0`、`yes/no`） | `false` = 保留远端、跳过同步（状态显示 `unchanged` + disabled 备注）；其他取值 → `invalid` |

### 3.2 业务语义 `.semantic.md`

```markdown
---
name: 打开登录页
description: 打开登录页并等待表单可见
params: path, timeout=5000
---
打开 {{path}}
页面上应该看到标题「登录」
```

| 字段 | 必填 | 取值 | 说明 |
|---|---|---|---|
| `name` | ❌ | ≤ 60 字 | 缺省 = 文件名去 `.semantic.md`；同名语义由 API 拒绝（422） |
| `description` | ❌ | ≤ 2000 字 | 缺省空串 |
| `params` | ❌ | 逗号分隔，≤ 20 个 | 每项 `name`（必填）或 `name=defaultValue`（可选 + 默认值） |

**参数名必须是 ASCII 标识符**：`^[A-Za-z_][A-Za-z0-9_]{0,63}$`（编译期会生成 `const arg_<name> = ...`，
并作为 `test.step` 的 `params.args` 对象键）。中文参数名 → `invalid`；参数**值**可以含中文/变量。

> 语义的**参数契约最终由 accept 从生成步骤派生**（见 `../docs/SEMANTICS.md` §4）：本文件里的 `params`
> 只是「草稿态初始声明」。`workspace.mjs` 更新语义时只写 `name/description/NL 文本`，**不直接 PATCH `params`**
> （否则会绕过影响面门禁：参数契约变更未 `force` → `409 NL_STALE`，消息含受影响用例数）。

### 3.3 数据集 `.csv`

```csv
用户名,密码
automation,pw-123
张三,pw-456
```

- 首行为列名（1..50 列，不能重复、不能含 `{{` / `}}`）；每行单元格按列名转成 `{data:{列:值}}`。
- 支持双引号包裹与 `""` 转义；CRLF/LF 均可；允许 BOM（读入剥离）。
- 行数 ≤ 500，单元格 ≤ 8192 字符；行/列不匹配 → `invalid`（整条不入库）。
- 数据集**没有版本号**，因此不做远端冲突检测：本地变了就整表替换（`PUT /datasets/{id}/rows`）。
- 用例引用数据集时可以写实际目录（`数据集/login.csv`）、英文别名（`datasets/login.csv`）或唯一裸文件名（`login.csv`）；
  多个同名 CSV 时裸文件名会判 `invalid`（歧义不猜）。

---

## 4. 六个同步状态（scan 与 apply 共用同一判据）

先定义：

- `localHash` = 文件字节的 SHA-256 前 16 位十六进制（UTF-8）；
- `baseline` = `.pw-sync.json` 里该路径的记录（`localHash`、`remoteVersion`）；
- 远端版本：用例/语义 `GET` 返回的 `version`；数据集没有版本（恒视为未漂移）。

| 状态 | 判据（全部条件成立） | scan | apply |
|---|---|---|---|
| `added` | 本地文件存在，`baseline` 不存在 | 进计划 | 创建远端对象 + 写 baseline |
| `updated` | `localHash ≠ baseline.localHash`，且远端 `version = baseline.remoteVersion`（或离线） | 进计划 | 更新远端 + 写 baseline |
| `unchanged` | `localHash = baseline.localHash`，且远端 `version = baseline.remoteVersion` | 仅报告 | 不写 |
| `conflict` | ① `localHash ≠ baseline` 且远端 `version ≠ baseline.remoteVersion`（`both-changed`）；② 本地未变但远端已变（`remote-drift`）；③ 远端对象 404（`remote-missing`） | 进计划 | 按 `--on-conflict` |
| `deleted` | `baseline` 有记录，本地文件不存在 | 进计划 | 默认只报告；`--prune` 才删除远端 |
| `invalid` | front-matter/CSV 解析失败、超限额、类型与 baseline 不一致、dataset 悬空/被多用、路径越界 | 报告 | 跳过并计入失败（`exit 1`） |

补充：

- `enabled:false` 的用例记为 `unchanged` 并附 `disabled` 备注（不参与同步）。
- `scan` 默认**在线**（要判 `conflict`）；没有 API 时用 `scan --offline`，此时只有 `added/updated/unchanged/deleted/invalid`，
  `conflict` 不会因远端漂移产生（但 `remote-missing` 也不会被发现）。
- `apply` 必须在线（它要写远端）；离线 → 失败退出。
- `--dry-run`：照常探测远端并给出完整计划，但**不写远端、不写 `.pw-sync.json`**（`exit 0`）。

---

## 5. 命令与选项

```bash
node scripts/workspace.mjs init  --root="%USERPROFILE%\Desktop\my-suite"
node scripts/workspace.mjs scan  --root="..." [--offline] [--json]
node scripts/workspace.mjs apply --root="..." [--on-conflict=skip|overwrite|new] \
     [--generate=none|semantic-first|all] [--prune] [--dry-run] [--json]
```

| 选项 | 默认 | 语义 |
|---|---|---|
| `--root=<dir>` | `$PW_CASE_ROOT` | 必填（不用当前目录兜底）；必须在白名单内 |
| `--api-base=<url>` | `$PW_API_BASE` / `_meta.apiBase` / `127.0.0.1:8787` | 框架地址；优先级：命令行 > 环境变量 > `_meta.apiBase` > 默认 8787 |
| `--offline` | 关 | 仅 `scan`：跳过远端校验 |
| `--on-conflict` | `skip` | `skip` 不动远端/不动 baseline（冲突保持，下次仍报）；`overwrite` 用本地覆盖远端；`new` 新建「本地副本」并把该本地文件重新绑定到副本 id（原远端对象保留） |
| `--generate` | `none` | `all`：为本次 `added/updated` 的用例建生成任务；`semantic-first`：先给本次 `added/updated` 的语义建任务，再给用例建任务，且用例 `semantics:` 里引用的语义未 accept 时**跳过**并告警 `SEMANTIC_NOT_READY` |
| `--prune` | 关 | 删除 `deleted` 状态对应的远端对象（用例软删、语义软删、数据集删除） |
| `--dry-run` | 关 | 只出计划 |
| `--json` | 关 | 输出机器可读报告（字段见 §9） |

退出码：

| code | 含义 |
|---|---|
| `0` | 成功（`scan` 恒为 0；`apply` 无冲突/无失败；`--dry-run` 也是 0） |
| `1` | `apply` 存在 `conflict`（含 `deleted-without-prune`）或 `invalid`/API 失败 |
| `2` | 参数错误、根目录越界、`_meta.json`/`.pw-sync.json` 结构错误、缺文件 |

---

## 6. `.pw-sync.json`（同步基线）

由 `apply` 写入，**不要手改**（手改会导致误判 `updated`/`conflict`）。无 BOM、2 空格缩进、末尾换行。

```json
{
  "schemaVersion": 1,
  "root": "C:\\Users\\me\\Desktop\\my-suite",
  "apiBase": "http://127.0.0.1:8787",
  "updatedAt": "2026-11-27T04:31:57.452Z",
  "files": {
    "cases/login.spec.md": {
      "kind": "case",
      "id": "case_2",
      "name": "登录后看到欢迎语",
      "localHash": "5d3d4ffba3f92e6b",
      "remoteVersion": 1,
      "syncedAt": "2026-11-27T04:31:57.045Z"
    },
    "semantics/open-login.semantic.md": {
      "kind": "semantic", "id": "sem_1", "name": "打开登录页",
      "localHash": "9909a42446820742", "remoteVersion": 1,
      "syncedAt": "2026-11-27T04:31:57.040Z"
    },
    "datasets/login.csv": {
      "kind": "dataset", "id": "ds_3", "name": "login",
      "localHash": "0a3988b48684a9c6", "caseId": "case_2", "rowsCount": 2,
      "syncedAt": "2026-11-27T04:31:57.047Z"
    }
  }
}
```

| 字段 | 说明 |
|---|---|
| `schemaVersion` | 必须为 `1` |
| `root` | 记录 apply 时的根目录（换目录后需重新 apply；不匹配不阻断） |
| `apiBase` | 记录本次使用的 API（仅供排查；apply 不据此切换地址） |
| `files[<相对路径>]` | POSIX 相对路径（`/` 分隔）；一个本地文件一条记录 |
| `kind` | `case` / `semantic` / `dataset` |
| `id` | 远端资源 id |
| `localHash` | 上次同步时的本地内容 hash（16 hex） |
| `remoteVersion` | 上次同步时的远端版本（仅 case/semantic；dataset 无） |
| `caseId` / `rowsCount` | 仅 dataset：归属用例与行数 |
| `syncedAt` | 上次刷新时间 |

**幂等性**：连续两次 `apply`（本地未改、远端未改）第二次必为 `unchanged×N`、写入 0 项、`exit 0`。
这是验收口径之一（见 `verify.mjs` 之外的回归步骤 `workspace.mjs` 自测）。

---

## 7. 根目录白名单（安全边界）

`resolveRoot()` 流程：`resolve` → 存在性/目录校验 → `realpath`（解开符号链接）→ 与白名单逐项比较
（Windows 不区分大小写，且比较时补目录分隔符，避免 `C:\Temp2` 命中 `C:\Temp`）。

白名单来源（去重后）：

1. `%USERPROFILE%\Desktop`（`os.homedir()/Desktop`）
2. `os.tmpdir()`（Windows 即 `%TEMP%`）
3. 环境变量 `TEMP` / `TMP`（存在时，通常与第 2 项重合）

不在白名单 → `exit 2`，消息里打印实际路径与白名单。**没有** `--allow-any-root` 之类的绕过开关。

为什么这么严：本工具会**删除**远端对象（`--prune`）、**覆盖**用例（`--on-conflict=overwrite`）；
把可写范围收敛到「用户桌面/临时目录」可避免误把整个仓库或系统目录当成用例集。

---

## 8. 限额（超过即 `invalid`，不静默截断）

| 项 | 上限 | 依据 |
|---|---|---|
| 单个受管文件 | 200 KiB | 防止把二进制/大文件塞进目录 |
| 受管文件总数 | 500 | 一次 apply 的 API 调用上限 |
| 用例 `name` | 200 字 | `contracts` `createCaseRequestSchema` |
| 语义 `name` | 60 字 | `SEMANTIC_LIMITS.maxNameChars` |
| 语义参数 | 20 个 | `SEMANTIC_LIMITS.maxParams` |
| 用例 tags | 20 个（单个 ≤ 30 字） | `tagSchema` |
| CSV 列 / 行 / 单元格 | 50 / 500 / 8192 字 | `DATASET_LIMITS` |
| 用例目录（`dirs.cases`）子目录深度 | 4 | 防止误扫整个目录树 |

---

## 9. 报告字段（`--json`）

```jsonc
// scan
{
  "command": "scan", "root": "...", "apiBase": "...", "offline": false,
  "meta": { "name": "...", "format": "pw-auto-workspace/1", "systemId": null,
            "dirs": { "cases": "用例", "semantics": "语义", "datasets": "数据集" } },
  "states": { "added": 1, "updated": 0, "unchanged": 2, "conflict": 1, "deleted": 0, "invalid": 0 },
  "plan": [
    { "state": "conflict", "kind": "case", "path": "cases/login.spec.md", "name": "登录后看到欢迎语",
      "id": "case_2", "localHash": "…", "reason": "both-changed：本地与远端都改了" }
  ],
  "ignored": ["README.md"]
}

// apply（额外字段）
{
  "command": "apply", "dryRun": false, "onConflict": "skip", "generate": "all", "prune": false,
  "actions": [{ "state": "updated", "kind": "case", "path": "cases/login.spec.md", "id": "case_5" }],
  "conflicts": [{ "path": "cases/login.spec.md", "kind": "case", "reason": "both-changed：…", "id": "case_5" }],
  "failures": [{ "path": "semantics/x.semantic.md", "reason": "参数名不合法：路径" }],
  "warnings": [{ "path": "cases/a.spec.md", "code": "SEMANTIC_NOT_READY", "message": "跳过生成任务：打开登录页（未 accept）" }],
  "generations": [{ "kind": "case", "id": "case_5", "generationId": "gen_6", "status": "queued" }],
  "manifestPath": "...\.pw-sync.json"
}
```

---

## 10. 外部 agent 的操作规则

1. **先 `scan` 再改**：确认状态与冲突，不要直接 `apply`。
2. **只编辑 `dirs` 配置的三个目录**（默认 `用例/`、`语义/`、`数据集/`；英文旧名同样有效）；
   `_meta.json` 只改 `name/description/systemId/baseUrl/dirs/defaultTags`；**绝不手改 `.pw-sync.json`**。
2b. **默认用例（D5）**：用户没给目录、也没明说「复用」→ 一律写 `用例/`（或新建 NL 用例），不要主动建 `语义/`；
   只有用户确认「这段要复用」时才写 `.semantic.md` 并按 `SKILL.md` §2 走语义链路（不自动拆分、不自动物化）。
3. **不猜路径**：`--root` 必须是用户给的目录；被白名单拒绝时报告用户，不要尝试其他路径。
4. **冲突按策略走**：默认 `skip` 报告给用户；只有用户明确「以本地为准」才 `--on-conflict=overwrite`，
   只有用户明确「保留远端 + 本地另存」才 `--on-conflict=new`。
5. **删除要显式**：`--prune` 属于破坏性操作，必须得到用户确认；没有 `--prune` 时 `deleted` 只报告。
6. **生成任务只排队**：`--generate` 只创建 `queued` 任务；真正的 NL→steps 由你（harness）按
   `../SKILL.md` §2 的 claim → submit → accept 完成；不要声称「已生成」。
7. **语义参数不改**：语义 `params` 只通过 accept 派生；不要在文件里「手写契约」并期望远端一致。
8. **中文编码**：一律 UTF-8；Windows PowerShell 5.1 读日志请加 `-Encoding UTF8`。
9. **失败不吞**：`exit 1/2` 必须原样报告错误码与路径，不得重试成「成功」。

---

## 11. 与框架 API 的映射（实现口径）

| 本地动作 | API 调用 |
|---|---|
| 新建用例 | `POST /api/v1/cases`（`mode:"steps"`, `steps:[]`, `nl:{text}`, `tags`, `systemId?`；`systemId` 缺省回落到 `_meta.systemId`） |
| 更新用例 | `GET /cases/{id}` → `PATCH /cases/{id}`（`If-Match` 当前版本；仅 name/description/tags）→ `PUT /cases/{id}/nl` |
| 新建/更新语义 | `POST /semantics` / `PATCH /semantics/{id}`（`If-Match`）+ `PUT /semantics/{id}/nl` |
| 数据集 | `POST /cases/{caseId}/datasets`（`source:"csv"`）或 `PUT /datasets/{id}/rows` |
| 生成任务 | `POST /cases/{id}/nl/generations` / `POST /semantics/{id}/nl/generations` |
| 删除（`--prune`） | `DELETE /cases/{id}` / `DELETE /semantics/{id}` / `DELETE /datasets/{id}` |

> `PATCH` 一律带 `If-Match: <version>`；版本冲突时 API 返回 `409 VERSION_CONFLICT`，本次条目记为失败，
> 下一次 `scan` 会把它判成 `conflict(remote-drift)`。

---

## 12. 最小工作流（可直接抄）

```bash
export PW_API_BASE=http://127.0.0.1:8787
ROOT="$USERPROFILE/Desktop/my-suite"

node scripts/workspace.mjs init --root="$ROOT"
# init 已创建 用例/ 语义/ 数据集/（中文默认；可在 _meta.dirs 改名）
# 写 用例/login.spec.md / 语义/open-login.semantic.md / 数据集/login.csv（见 §3 示例；英文目录名同样可被扫描）

node scripts/workspace.mjs scan --root="$ROOT"          # 先看六态与冲突
node scripts/workspace.mjs apply --root="$ROOT" --generate=semantic-first
# → 语义/用例已入库、生成任务已排队；接下来按 SKILL.md §2 完成 claim→submit→accept

node scripts/workspace.mjs apply --root="$ROOT"         # 第二次：应全为 unchanged（幂等）
```
