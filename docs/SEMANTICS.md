# 业务语义（SEMANTICS）：多步骤组合复用 + NL 维护

> 一句话：把「一段可复用的业务操作」做成**一等资源**（步骤组合 + 参数声明 + NL 维护入口），引用方只写一行
> `semantic` 步骤和实参；编译期把它**内联**成嵌套 `test.step`，运行期没有任何新机制、不调模型。

**本文是实现口径的唯一来源**：与 `packages/contracts/src/semantic.ts`、`packages/automation/src/compiler/specCompiler.ts`、
`apps/api/src/services/{semantic-closure,semantics,nl,nl-generations,cases,runs}.ts`、`apps/api/src/routes/semantics.ts` 逐条对应。
关联：[`skills/pw-auto-test/references/workspace-layout.md`](../skills/pw-auto-test/references/workspace-layout.md)（本地用例集目录）、
[`docs/AUTH.md`](AUTH.md)（登录态）。

---

## 0. 未实现 / 非目标（先看，避免误期待）

| 项 | 现状 | 表现 |
|---|---|---|
| 运行期「理解」语义 | ❌ 不做 | 语义在**编译期**展开为官方步骤；运行期不调模型、不做视觉识别 |
| 语义内使用数据集列 `{{列}}` | ❌ 不允许 | 语义内部只认**形参** `{{param}}`；列只能在**调用点** `args` 里出现（`args.path = "{{路径}}"`） |
| 语义内条件/循环/分支 | ❌ 不支持 | 只支持 17 个官方原子动作的线性组合（`semantic` 可嵌套，深度 ≤ 3） |
| 语义版本历史 / 回滚 | ❌ 无 | 只有 `version` 整数（乐观锁）与审计；历史靠 NL 文本与 `nl.generations` |
| 语义级数据集 | ❌ 无 | 数据集仍归属用例；语义参数化通过调用点 `args` 传 `{{列}}` 实现 |
| 语义导入/导出（单独端点） | ❌ 无 | 文本层面由 `workspace.mjs` 的语义目录（默认 `语义/*.semantic.md`，`dirs.semantics` 可配）承载 |
| 语义删除的物理清理 | ❌ 仅软删 | `deleted_at` 置位，允许同名重建；引用扫描只算未软删用例 |
| 语义被多级嵌套时的间接影响面 | ⚠️ 只扫直接引用 | `scanSemanticImpact` 扫 `cases.steps_json` 的直接 `semantic` 调用；嵌套语义的影响由编译期 `SEMANTIC_PARAM_MISSING` 兜底 |
| `meta.capabilities.semantics.count` | ⚠️ 翻页统计 | 仓储只有游标分页（无 COUNT），服务层按 100/页翻到末尾求和（语义是人工资源，量级小） |
| `promote-to-semantic`（用例一键沉淀为语义） | ❌ **P1 未交付（本次验收外）** | 语义只能人工新建/维护；不会把现有用例 steps 反向抽成语义（D5 只要求给建议、人工确认） |
| `materialize-case`（语义物化为独立用例） | ❌ **P1 未交付（本次验收外）** | 语义只能在用例里以 `semantic` 步骤引用；不会生成副本用例/副本 steps |

> **为什么本期不做自动判定/双向物化**：D5 已把「无目录、无明说 → 默认用例；只在用户确认时沉淀为语义」定义为
> agent 行为规则（`skills/pw-auto-test/SKILL.md` §2、`references/nl-to-case.md` §9）；结构化 `semantic` 步骤 +
> 本地目录容器已消除大部分歧义，自动物化属于 P1 体验优化，本期不实现、也不在 API/脚本里留半成品入口。

---

## 1. 调研结论

### 1.1 视觉/自然语言驱动方案（以 Midscene 为代表）

公开资料与同类实现的共同机制（Midscene：字节跳动开源，midscenejs.com；同类还有 skyvern、browser-use 等）：

1. **运行期理解**：每步取截图（+ DOM/tree）→ 多模态模型输出「动作 + 目标 + 参数」→ 执行；
2. **自然语言即脚本**：`aiAction("点击登录")`、`aiQuery("价格")`、`aiAssert("页面显示欢迎语")` 这类 API 直接写在测试里；
3. **能力**：跨 Web / Android / iOS、视觉定位、断言、报告与缓存；
4. **代价**：每次执行都要推理（成本/时延/模型可用性）、结果**非确定**（同一脚本两次路径可能不同）、
   业务数据会进模型上下文（合规风险）、失败难以精确归因到「哪一行业务意图」。

结论：它解决「**怎么写**」，但没有解决「**怎么治理复用**」——没有参数契约、没有引用影响面、没有可审计的固定产物。

### 1.2 官方 Playwright 1.65 的能力（本框架唯一承重）

| 能力 | 对语义的可用性 |
|---|---|
| `test.step(title, body, { box, params })` | ✅ **核心承重**：可嵌套、`box:true` 在报告里分组、`params` 附着结构化元数据 |
| `expect` Web-First 断言 | ✅ 语义内部只用官方断言，不自造等待 |
| 数据集（`forEach` 生成多个 `test()`） | ✅ 调用点 `args` 可含 `{{列}}`，逐行展开由官方机制完成 |
| trace / JSON reporter | ✅ 语义父步骤在 report 里可定位；`params.args` 进 trace |
| MCP / CLI / Agents | ✅ 生成阶段的事实来源；与语义运行时无关 |

官方**没有**的东西：没有「语义资源」、没有参数契约、没有引用扫描、没有语义与 NL 的绑定。
官方层面的复用只有**代码复用**（helper 函数 / Page Object / fixture），业务用户无法维护，也无法治理引用。

### 1.3 差距（为什么不能照搬视觉方案）

| 维度 | 视觉/NL 运行期方案 | 业务语义（本实现） |
|---|---|---|
| 复用单元 | 提示词片段 / 代码函数 | **资源**：步骤组合 + 参数声明 + NL |
| 参数契约 | 无（提示词里嵌变量） | `params[]`：名称/必填/默认值，编译期校验 |
| 引用治理 | 无 | 删除前扫描（`SEMANTIC_IN_USE`）、参数变更影响面（`409 NL_STALE`） |
| 确定性 | 每次都要模型决策 | **零模型**：编译期内联，产物固定可审 |
| 可审计 | 只看得到提示词 | 快照固化 `version` + `test.step.params` + 报告分组 |
| 维护入口 | 改提示词（无校验） | NL 五步（生成 → claim → submit → accept）+ 试编译 `preview` |

### 1.4 结论

把「业务语义」定义为**编译期资源**：业务侧用自然语言维护，工程侧在编译期确定性地展开为官方 `test.step`。
模型只出现在**生成阶段**（外部 harness 领取任务、提交 steps），运行期与模型彻底解耦。

---

## 2. 决策 D1–D9（与已批准方案逐条对齐）

> 编号与措辞**直接采用已批准方案**（本文件 v1 曾用另一组 D 编号，历史对照见 §2.1）。

| # | 决策 | 落地 / 证据 |
|---|---|---|
| **D1** | **作用域占位符**：语义内部 `{{x}}` 只认**形参**；数据集列只在调用点 `args` 可见 | `packages/automation/src/compiler/expressions.ts` 的 `params` 绑定；语义内部 `columns: NO_COLUMNS`；误用列 → `INVALID_STEP`（`steps[0].steps[0].value`） |
| **D2** | **嵌套深度 3**：语义可嵌套引用，深度上限 3（含自身） | `SEMANTIC_LIMITS.maxDepth=3`；API 闭包与编译期**双处同源**（§3.2 第 6 条 / §3.3 门禁） |
| **D3** | **UI 范围**：语义列表/新建/编辑/删除 + 用例步骤编辑器「复用 · 业务语义」行 + 通用 NL 编辑器复用；**不做**可视化编排画布 | `apps/web/src/pages/SemanticsPage.tsx`、`components/StepEditor.tsx`、`components/nl/NlTargetEditor.tsx`（case/semantic 单一实现） |
| **D4** | `nl_generations` **重建**为 `(target_kind, target_id)` 双目标，语义与用例共用队列 | 迁移 v5（`apps/api/src/db/migrations.ts`）；`GET /nl/generations?targetKind=semantic` |
| **D5** | **默认用例**：用户没给目录、也没明说用途 → 按**用例**处理；若内容像「会被多条用例复用的业务操作」，给**一句**「可存为业务语义」建议；只有用户确认才沉淀 | agent 行为规则写入 `skills/pw-auto-test/SKILL.md` §2、`references/nl-to-case.md` §9；本期不做自动判定（§0） |
| **D6** | **无内联目标语法**：`semantic` 步骤只接受 `semanticId + args`，不支持内联 `target/steps` 定义 | `packages/contracts/src/step.ts` 的 `semanticId/args`；`validateSteps` 只校验这两项；快照缺语义 → `SEMANTIC_NOT_FOUND` |
| **D7** | **目录命名可配**：`_meta.json` 用 `format` + `dirs{cases,semantics,datasets}`；默认**中文**目录，英文旧名作为别名继续接受 | `skills/pw-auto-test/scripts/workspace.mjs` 的 `readMeta/readDirsMeta/collectManagedFiles`；旧 `schemaVersion:1` 兼容 |
| **D8** | **不做 workspaces 端点**：不新增 `/api/v1/workspaces*`；本地目录同步由 skill 脚本调用既有资源 API | 路由表无 workspaces（`apps/api/src/app.ts`）；`skills/pw-auto-test/scripts/workspace.mjs` |
| **D9** | **冲突默认 skip**：`workspace.mjs apply --on-conflict` 默认 `skip`，`overwrite/new` 必须显式 | `parseArgs` 校验 + `printApply`；`references/workspace-layout.md` §5 |

### 2.1 旧文档编号对照（避免历史引用错位）

| 旧编号（本文件 v1） | 旧含义 | 现在位置 |
|---|---|---|
| D1 | 语义是资源，不是新执行动作 | D1/D6 + §3.1 |
| D2 | 编译期内联 | §3.2（实现口径） |
| D3 | 参数一律字符串、语义内部只认形参 | D1 |
| D4 | 上限双处同源 | D2 + §3.1 |
| D5 | 草稿态合法 | §3.1（资源 refine）与 §3.3 门禁 |
| D6 | 参数由 accept 派生 | §4.3 |
| D7 | 影响面扫描 + force | §5 |
| D8 | 共用 NL 状态机 | D4 |
| D9 | 无版本历史 | §8 限制 |

---

## 3. 设计

### 3.1 契约（`packages/contracts/src/semantic.ts`）

```ts
export const SEMANTIC_LIMITS = {
  maxSteps: 50,          // 语义自身步骤数
  maxParams: 20,         // 参数声明数
  maxDepth: 3,           // 嵌套深度（含自身）
  maxExpandedSteps: 500, // 一次引用展开后的原子步骤总数
  maxNameChars: 60,      // 语义名（进 test.step 标题）
} as const;
```

**参数声明**（`semanticParamSchema`，strict）：

| 字段 | 类型 | 约束 |
|---|---|---|
| `name` | string | `^[A-Za-z_][A-Za-z0-9_]{0,63}$`（编译期成为 `const arg_<name>` 与对象键，必须 ASCII） |
| `description` | string | ≤ 500，默认 `''` |
| `required` | boolean | 默认 `false`；**派生时显式写 true** |
| `defaultValue` | string? | ≤ 8192；有默认值则调用点可省略 |

> **`required` 分层口径（刻意如此，有测试）**：契约里 `required` 默认 `false`（兼容手工 `POST/PATCH /semantics` 的草稿）；
> NL accept 派生的参数**显式写 `true`**（§4.3）；**编译期口径**是「所有声明参数都必须有实参或 `defaultValue`」——
> `required` 只影响错误文案里的「必填」二字（`required:false` 且无默认值、调用点省略 → 仍 `SEMANTIC_PARAM_MISSING`）。
> 三条差异都有回归：`packages/automation/src/__tests__/semantic-compile.test.ts`（optional 无默认值省略 → 缺参报错）、
> `packages/contracts/src/__tests__/semantic.test.ts`（默认值合法性）、`apps/api/src/__tests__/semantics.test.ts`（accept 派生 required:true）。

**资源**（`semanticSchema`，strict）：`id / name / description / steps[] / params[] / nl? / stepOrigin? / version / createdAt / updatedAt / deletedAt`，
另有 `refine`：`steps.length > 0 || nl != null`（两者皆空既不可执行也不可维护）。
列表项 `semanticListItemSchema` 省略 `steps`，给 `stepsCount / paramsCount / hasNl`。

**步骤扩展**（`packages/contracts/src/step.ts`）：

```jsonc
{ "id": "s3", "action": "semantic", "semanticId": "sem_123",
  "args": { "path": "/login", "account": "{{用户名}}" }, "label": "可选：报告里的父步骤标题" }
```

- `STEP_ACTIONS` 末位恰好追加 `'semantic'`（17 → 18）；旧快照/旧用例不受影响；
- `semanticId`：1..160 字符；`args`：`Record<string,string>`（键需满足 `SEMANTIC_ARG_KEY_PATTERN`，值 ≤ 8192）；
- `collectStepVariables` 会收集 `args` 的值 → 数据集列校验对实参同样生效；
- 默认步骤标题：`业务语义 <semanticId>`（`label` 可覆盖）。

### 3.2 编译产物（`specCompiler.ts` 的 `compileSemanticStep`）

一次 `semantic` 步骤展开为「父 `test.step` + 内部原子 `test.step`」：

```ts
await test.step('业务语义 打开登录页', async () => {
  const arg_path = '/login';                 // 调用点编译（可含 {{列}}）；无实参则用 defaultValue
  const arg_account = row['用户名'];          // 数据集列只在调用点可见
  await test.step('打开页面', async () => {
    await page.goto(arg_path);
  });
  await test.step('标题可见', async () => {
    await expect(page.getByRole('heading', { name: '登录' })).toBeVisible();
  });
}, { box: true, params: {
  semanticId: 'sem_123',
  semanticName: '打开登录页',
  semanticVersion: 3,
  args: { path: '/login', account: '{{用户名}}' },   // ← 绑定模板原文，不含行数据
} });
```

关键规则（与实现逐条对应）：

1. **父步骤**：`box: true`（报告分组）+ `params: { semanticId, semanticName, semanticVersion, args }`；
   标题 = `step.label`（若给）否则 `业务语义 <name>`。
2. **`params.args` 记录绑定模板原文**（`args: { account: "{{用户名}}" }`），**不写行数据、不写求值结果**：
   便于追溯「这个用例给语义传了什么」，同时避免 trace/报告泄露业务数据（dataset 行值只在运行期变量里）。
3. **实参在调用点编译**：`args[k]` 用调用方的环境（含数据集列）编译成 `const arg_k = ...`；
   形参是**该语义内部的唯一变量来源**（语义内部环境 `columns: NO_COLUMNS`，写 `{{列}}` 会报未定义变量）。
4. **绑定优先级**：`args[k]` → 参数声明的 `defaultValue` → 缺参 `SEMANTIC_PARAM_MISSING`。
5. **未声明的实参键**：只 **warning `SEMANTIC_ARG_UNDECLARED`**（不参与绑定、不静默改绑定）。
6. **递归展开**：语义内可再引用语义；`stack` 检环（`SEMANTIC_CYCLE`）、深度 >3（`SEMANTIC_DEPTH_EXCEEDED`）、
   展开 >500（`SEMANTIC_EXPANSION_LIMIT`，触发后不再继续展开以免级联报错）。
   计数口径：**编译期**按实际发射的原子 `test.step` 计数；**API 闭包**按每层语义的 `steps.length` 累加（更保守），
   两者共用同一个 `SEMANTIC_LIMITS.maxExpandedSteps = 500`，但 API 侧可能先报错。
7. **截图命名**：语义内截图文件名追加 `sem<调用序号>-<sanitized semanticId>`，避免同一语义多次调用撞名。
8. **快照缺失即报错**：`caseSnapshot.semantics` 里没有该 id → `SEMANTIC_NOT_FOUND`（旧快照不会「猜」语义）。
9. **空步骤语义**：编译期 `INVALID_STEP`（草稿态不可被引用；正常路径已被 API 门禁拦住）。

### 3.3 快照与门禁顺序

```jsonc
// POST /runs 固化的 caseSnapshot（新增可选字段 semantics[]，含递归依赖）
{
  "caseId": "case_1", "name": "登录冒烟", "mode": "steps",
  "steps": [{ "id": "s1", "action": "semantic", "semanticId": "sem_123", "args": { "path": "/login" } }],
  "semantics": [
    { "id": "sem_123", "name": "打开登录页", "version": 3,
      "params": [{ "name": "path", "required": true }],
      "steps": [ { "id": "i1", "action": "goto", "url": "{{path}}" } ] }
  ],
  "tags": [], "code": null
}
```

- **固化点**：`validate` / `spec?preview=1` / 建 `run`（case 与 suite 两条路径）都会先收集闭包再编译；
  运行期只读快照，**改语义不影响历史 run**。
- **门禁顺序**（API 与编译期同优先级）：不存在（`404 SEMANTIC_NOT_FOUND`）→ 草稿态（`422 NL_NOT_GENERATED`）
  → 缺必填实参（`422 SEMANTIC_PARAM_MISSING`）→ 环（`422 SEMANTIC_CYCLE`）→ 超深（`422 SEMANTIC_DEPTH_EXCEEDED`）
  → 展开超限（`422 SEMANTIC_EXPANSION_LIMIT`）。
- **保存用例**（`POST/PATCH /cases`）只做「存在 + 可编译（非草稿）」，实参完整性留到 validate/run：
  允许「先引用、后补实参」的编辑顺序，但运行前一定挡住。
- **语义 NL stale 只告警不阻断**：语义 NL 文本改过但未重新生成时，语义仍用「上次 accept 的步骤」；
  `POST /cases/{id}/validate` 会返回 `warnings[{code:'SEMANTIC_STALE'}]`（带 `stepId`），建 run 时写入
  `run.diagnostics.warnings`（证据链可看出「这次跑的是旧步骤」）。草稿态（`draft/generating/invalid`）才是硬门禁（`422 NL_NOT_GENERATED`）。

### 3.4 API 端点（与 `routes/semantics.ts` 逐条对应）

| 方法/路径 | 说明 |
|---|---|
| `GET /api/v1/semantics` | 列表：`limit(1..100)/cursor/order/q`；项含 `stepsCount/paramsCount/hasNl` |
| `POST /api/v1/semantics` | `{name, description?, steps?, params?, nl?:{text}}` → 201；草稿态（`steps:[]`+`nl`）合法 |
| `GET /api/v1/semantics/{id}` | 完整资源（含 `steps/nl/stepOrigin/version`） |
| `PATCH /api/v1/semantics/{id}` | **需 `If-Match: <version>`**；`{name?,description?,steps?,params?}`；清空 steps 且无 nl → 422 |
| `DELETE /api/v1/semantics/{id}` | 软删；仍被未软删用例引用 → **`409 SEMANTIC_IN_USE`**（details 逐条列引用用例/步骤） |
| `GET /api/v1/semantics/{id}/usage` | `{active[], deleted[], activeStepReferences}`（活跃引用 / 已软删用例的历史引用） |
| `POST /api/v1/semantics/{id}/preview` | 试编译：用探针用例编译（实参取 `defaultValue ?? ''`），返回 `{text, stepsCount, rowsCount, warnings}`；官方编译的错误会以 `官方编译校验：<message>` 形式进 `warnings`；只读不落盘 |
| `GET/PUT/DELETE /api/v1/semantics/{id}/nl` | NL 文本（与用例 NL 同构；PUT `{text}`；DELETE 204） |
| `POST /api/v1/semantics/{id}/nl/generations` | `{generator:"agent", hints?, force?}` → 202 `queued` |
| `GET /api/v1/semantics/{id}/nl/generations` | 该语义的任务列表（分页） |
| `GET /api/v1/semantics/{id}/nl/generations/{generationId}` | 单任务 |
| `POST …/{generationId}/accept` | `{force?}`：写回 `steps/params/stepOrigin/nl` + `version+1`（单事务） |
| `POST …/{generationId}/reject` · `/cancel` | `{reason}` / 仅 `queued|running` |
| `GET /api/v1/nl/generations?status=queued&targetKind=semantic` | **共用队列**，按 `targetKind` 过滤；claim/submit 仍用 `/api/v1/nl/generations/{id}/claim|submit` |
| `GET /api/v1/meta` | `capabilities.semantics = { enabled, count, maxDepth: 3, maxExpandedSteps: 500 }`（契约 `packages/contracts/src/meta.ts` 已声明为可选 strict 对象，响应可被整包 strict 校验） |

说明：语义**没有**独立的 claim/submit 端点——队列与租约是公共资源（方案 D4），任务本身已带 `targetKind/targetId`。

### 3.5 错误码（只追加，不改名）

| code | HTTP | 触发点 | 处置 |
|---|---|---|---|
| `SEMANTIC_NOT_FOUND` | 404 | 引用不存在的语义；快照缺闭包 | 检查 `semanticId` / 重新 validate（刷新快照） |
| `SEMANTIC_IN_USE` | 409 | 删除仍被用例引用 | 先解引用；details 列出 `caseId/stepId` |
| `SEMANTIC_PARAM_MISSING` | 422 | 必填实参缺失且无默认值 | 调用点补 `args`，或给参数加 `defaultValue` |
| `SEMANTIC_CYCLE` | 422 | 语义互相引用 | 打断环（把其中一层改成原子步骤） |
| `SEMANTIC_DEPTH_EXCEEDED` | 422 | 嵌套深度 > 3 | 拆分复用粒度 |
| `SEMANTIC_EXPANSION_LIMIT` | 422 | 单次引用展开 > 500 原子步骤 | 拆分语义或减少嵌套 |

复用既有错误码：`VALIDATION_FAILED(422)`、`VERSION_CONFLICT(409)`（If-Match 失配）、`NL_NOT_GENERATED(422)`、
`NL_STALE(409)`（NL 文本已改 / 参数契约变更需 force）、`NL_GENERATION_CONFLICT(409)`、`NL_SUBMIT_INVALID(422)`。

---

## 4. NL 维护（五步）与「三处差异」

语义的 NL 与用例 NL **同构**：同一套文本模型（`NlSource`：`text/status/sourceHash/lines/warnings`）、
同一套 7 态生成任务（`queued → running → ready → accepted|rejected|failed|cancelled`）、同一套租约。

### 4.1 五步

```bash
API=http://127.0.0.1:8787
SEM=sem_123

# 1) 写/改业务句子（一行一句；可先只有意图 = 草稿态）
curl -s -X PUT $API/api/v1/semantics/$SEM/nl -H 'content-type: application/json' \
  -d '{"text":"打开 {{path}}\n页面上应该看到标题「登录」\n在「账号」输入 {{account}}"}'

# 2) 建生成任务（同语义已有活跃任务 → 409；确需重来 force:true）
curl -s -X POST $API/api/v1/semantics/$SEM/nl/generations -H 'content-type: application/json' \
  -d '{"generator":"agent","hints":{"skill":"pw-auto-test/1.1.0"}}'

# 3) 领取（共用队列，可按 targetKind 过滤）
curl -s "$API/api/v1/nl/generations?status=queued&targetKind=semantic"
curl -s -X POST $API/api/v1/nl/generations/$GEN/claim -H 'content-type: application/json' -d '{"leaseSeconds":120}'

# 4) 提交（steps 必填；params 仅语义目标支持）
curl -s -X POST $API/api/v1/nl/generations/$GEN/submit -H 'content-type: application/json' -d '{
  "leaseId":"…","generatorVersion":"pw-auto-test/1.1.0",
  "steps":[{"id":"s1","action":"goto","url":"{{path}}"},
           {"id":"s2","action":"expectTitle","value":"登录"},
           {"id":"s3","action":"fill","target":{"by":"label","text":"账号"},"value":"{{account}}"}],
  "stepOrigin":{"s1":{"nlLine":1},"s2":{"nlLine":2},"s3":{"nlLine":3}},
  "params":{"path":"/login","account":"{{用户名}}"},
  "warnings":[]
}'

# 5) 人审接受（唯一写回路径；参数契约在此派生）
curl -s -X POST $API/api/v1/semantics/$SEM/nl/generations/$GEN/accept \
  -H 'content-type: application/json' -d '{"force":false}'
```

### 4.2 与「用例 NL」的三处差异

| # | 差异 | 用例 NL | 语义 NL |
|---|---|---|---|
| 1 | submit 的 `params` | 字段被接受但**忽略**（用例没有参数契约，不参与任何写回） | **接受并校验**：键必须是目标语义自身或提交步骤中引用语义已声明的参数名，否则 `422 NL_SUBMIT_INVALID`。**仅做键名校验、不落库**（参数契约由 accept 派生） |
| 2 | accept 的写回 | 只写 `steps/stepOrigin/nl` | 额外**派生 `params`**（`{{变量}}` → 入参）并做**影响面扫描**；破坏性变更未 `force` → `409 NL_STALE`（消息含「影响 N 个用例」+ details 逐条 `caseId/stepId`） |
| 3 | code 模式 / 数据集 | 可接受 `code`，可带 `datasetId` | **都不支持**：`code` 非空 → `422 NL_SUBMIT_INVALID`；带 `datasetId` → `422 NL_SUBMIT_INVALID`；空 `steps` 同样 422 |

> 语义的「accept」是**唯一**能改参数契约的动作；直接 `PATCH /semantics/{id}` 的 `params` 只用于初始声明/人工修，
> 不经影响面门禁。因此 `workspace.mjs` 更新语义时**只写 name/description/NL 文本**。

### 4.3 参数派生与合并规则（实现口径）

`deriveSemanticParams(steps, currentParams)`：

1. 扫描提交步骤（含嵌套引用步骤的 `args`？——只扫**本语义步骤自身**的字符串字段）里出现的全部 `{{变量}}`，
   按**首次出现顺序**得到参数名集合；
2. 每个派生参数：`required: true`（**显式写布尔值**，不依赖契约默认值——默认是 `false`，省略会把「必填」丢掉）。
   换句话说：**派生项 required 显式 true**，这是文档与实现共同约束（序列化后不能靠默认值「猜」必填）；
3. **同名旧参数保留元数据**：`description` 与 `defaultValue` 原样保留（人工补充不丢）；`required` 以派生规则为准
   （哪怕旧值是 `false` 也会被升级为 `true`——**这正是影响面扫描存在的意义**）；
4. 新出现的参数 `description` = `"由生成步骤自动派生"`；
5. 不再出现的旧参数**被移除**（契约收缩），同样触发影响面扫描。

---

## 5. 影响面与 accept 门禁

```text
accept 前置（顺序即错误优先级）
  1) 任务属于该语义且为 ready              → 否则 404 / 409 NL_GENERATION_CONFLICT
  2) NL 文本存在且 hash 一致               → 否则 409 NL_STALE（force 可越过）
  3) 生成 steps 非空且通过步骤校验          → 否则 422 NL_SUBMIT_INVALID
  4) 派生 nextParams（§4.3）
  5) 契约变化 → scanSemanticImpact：
       · 遍历所有「未软删用例」的 steps，找 action=semantic && semanticId=本语义的调用点
       · missing = 新契约必填但调用点没给（且新参数无 defaultValue）
       · extra   = 调用点给了但新契约已没有
       · 有任何命中且未 force → 409 NL_STALE：「影响 N 个用例（缺少必填实参或存在多余实参）」
  6) 单事务：任务 accepted + 语义 steps/params/stepOrigin/nl 写回 + version+1 + 审计
```

示例错误：

```json
{
  "error": {
    "code": "NL_STALE",
    "message": "接受该生成结果会改变参数契约，影响 2 个用例（缺少必填实参或存在多余实参）；如确认请传 force:true",
    "details": [
      { "path": "cases[case_7].steps[st_2].args", "message": "缺少实参：account" }
    ]
  }
}
```

处置顺序：**先修调用点**（补 `args`）→ 再 accept；只有在明确「这些用例我负责修」时才 `force:true`（一次写完，
之后 `validate` 会把缺参用例逐个报出来）。

---

## 6. 失败归因（从错误码到「改哪里」）

| 阶段 | 现象 / 错误码 | 定位 | 处置 |
|---|---|---|---|
| 保存用例 | `422 NL_NOT_GENERATED`（消息含语义名） | 引用了草稿态语义（无步骤 / nl=draft/generating/invalid） | 先完成该语义的生成 + accept |
| 保存用例 | `422 SEMANTIC_PARAM_MISSING` | 缺必填实参（保存只查存在/草稿，实参留到 validate；若报错说明 PATCH 路径也带了校验） | 补 `args` |
| validate / 建 run | `422 SEMANTIC_NOT_FOUND` | 快照未固化该语义 / id 写错 | 重新 validate；检查 `semanticId` |
| compile | `422 SEMANTIC_CYCLE` / `SEMANTIC_DEPTH_EXCEEDED` / `SEMANTIC_EXPANSION_LIMIT` | 语义组合结构问题 | 拆环 / 拆层 / 拆粒度 |
| compile | `422 SEMANTIC_PARAM_MISSING` | 语义内部用了未声明的 `{{x}}`，或调用点漏传 | 给语义补参数声明（重新 accept）或调用点补 `args` |
| 运行失败 | 报告里父步骤标题 `业务语义 <name>`（`box:true` 分组），内部失败步骤在子级 | 官方 JSON 报告 `steps[]`；截图名含 `sem<n>-<semanticId>` | 归因到**语义**：改语义 NL → 生成 → accept；再重跑用例 |
| 运行失败 | 父步骤内子步骤定位/断言失败 | 语义内部定位器问题（所有引用方都会挂） | 修语义（不是逐个改用例） |
| validate / 建 run | warning `SEMANTIC_STALE`（运行写 `diagnostics.warnings`） | 语义 NL 文本已改但未重新生成（仍用旧步骤，不阻断） | 改语义 NL → 生成 → accept；确认要旧步骤可继续跑 |
| accept | `409 NL_STALE`（含「影响 N 个用例」） | 参数契约变更 | 见 §5 |
| 删除 | `409 SEMANTIC_IN_USE` | 仍被引用 | 先解引用；details 给出 `caseId/stepId` |
| trace | `params.args` 只有模板原文 | 设计如此（不落行数据） | 需要具体行值看 dataset 快照 / run 的 `datasetId` |

**heal 归因规则（`agent-loop.mjs --heal`）**：失败步骤的祖先链里若出现 `业务语义 …` 父步骤 →
`attribution="semantic"`（对该 `semanticId` 重排生成任务）；否则 `attribution="case"`（重排用例生成任务）。

---

## 7. 本地用例集目录约定（摘要）

完整契约见 [`workspace-layout.md`](../skills/pw-auto-test/references/workspace-layout.md)（与 `workspace.mjs` 逐条一致）。

```text
<root>/                    # 必须在 %USERPROFILE%\Desktop 或 %TEMP% 之下
├─ _meta.json              # format=pw-auto-workspace/1 + name + baseUrl + dirs（无 BOM）；旧 schemaVersion:1 仍兼容
├─ .pw-sync.json           # 同步基线（apply 写入，无 BOM）
├─ 用例/**/*.spec.md       # 用例（dirs.cases，默认 用例/；cases/ 作为英文别名同样被扫描）
├─ 语义/*.semantic.md      # 语义（dirs.semantics，默认 语义/）
└─ 数据集/*.csv            # 数据集（dirs.datasets，默认 数据集/；被且仅被一个用例引用）
```

- 六态：`added / updated / unchanged / conflict / deleted / invalid`；
- 冲突策略：`--on-conflict=skip|overwrite|new`（默认 skip）；`--prune` 才删远端；`--generate=semantic-first|all` 只排队不生成；
- `scan` 默认在线（判 conflict），无 API 用 `--offline`；`apply` 必须在线；连续 apply 幂等；
- `init` 写**新格式** `_meta.json`（`format` + `dirs` 默认中文目录）；目录名可在 `_meta.dirs` 改（单层名、三个不能重名），
  **英文旧名 `cases/semantics/datasets` 始终作为别名接受**；旧格式（`schemaVersion:1` + 英文目录）继续可 `scan/apply`，
  不做自动迁移（不改用户文件）；`_meta.systemId` 作为用例 `systemId` 的兜底，`_meta.baseUrl` 优先于旧 `apiBase`；
- 语义的 `params` 在文件里只是草稿声明，**契约最终由 accept 派生**。

---

## 8. 限制与非目标（诚实清单）

1. **运行期零模型**：语义不参与任何运行期决策；改语义后必须重新 validate/建 run 才会进新快照。
2. **语义内部不能用数据集列**：只能用形参；需要逐行差异时在调用点传 `args`（`"account": "{{用户名}}"`）。
3. **只支持线性组合**：无条件分支/循环/重试；需要分支就拆成多个语义或在用例层组合。
4. **嵌套深度 3 / 展开 500**：超限在保存/建 run 阶段就会失败，不做运行期降级。
5. **无版本历史**：只有 `version` 与审计；要「回滚」只能重新生成或手工改回步骤。
6. **影响面只扫直接引用**：嵌套语义的间接影响由编译期兜底（`SEMANTIC_PARAM_MISSING`）。
7. **软删**：删除后同名可重建；`usage` 会同时给历史引用（已软删用例）。
8. **NL 生成仍是外部 agent**：框架只提供任务、租约、校验与 accept；不会自己产 steps，也不评判业务正确性。
9. **语义计数**：`meta.capabilities.semantics.count` 是翻页累加，不是 SQL COUNT。
10. **试编译的实参**：`preview` 用 `defaultValue ?? ''` 填所有参数，只验证可编译性，不验证真实取值。
11. **失败位置口径（A20-9 实测）**：官方 JSON 报告（1.65）对 `expect` 断言失败**不提供 `error.location`，也不提供 spec 栈帧**
    （`report.json` 里两者都缺失，`error.stack` 只有消息文本）。框架因此在 glue 层补位：对「自身有错且子步骤也失败」的
    **分组步骤**（语义父步骤 `业务语义 <name>` / `box:true`），用其标题在**本次真正执行的生成 spec** 中定位外层
    `test.step(...)` 行，写入 `attempts[].error.location = { file: <生成 spec>, line, column: 0 }`——即**语义调用点行**；
    标题在 spec 里找不到对应 `test.step` 时保持 `undefined`（不猜）。可用证据链：父步骤 `error` 非空 + 失败子步骤 `error` 非空
    + `location.line` 等于 `GET /cases/{id}/spec?preview=1` 中外层调用行行号（A20-9 断言 `parentLine < innerLine`，且 `location.line === parentLine`）。
    注意：`box:true` 只负责报告分组，不改变官方错误位置；`location` 是框架补的归因位置，不是官方原始字段。
12. **双向物化未交付（P1）**：`promote-to-semantic`（用例→语义）与 `materialize-case`（语义→用例）本期不做，见 §0。

---

## 9. 验收与复现

| 检查 | 命令 / 位置 |
|---|---|
| 契约单测 | `pnpm -C pw-auto-framework --filter @pw-auto/contracts test:unit`（含 `semantic.test.ts` 22 例，含 meta 能力与审计动作追加断言） |
| 编译期内联单测 | `pnpm -C pw-auto-framework --filter @pw-auto/automation test:unit`（含 `semantic-compile.test.ts` 13 例，含 optional 无默认值缺参边界） |
| API 语义路由单测 | `pnpm -C pw-auto-framework --filter @pw-auto/api test:unit`（`semantics.test.ts` 15 例） |
| 端到端验收 | `tests/e2e/specs/a20-semantics.spec.ts`（9 例：引用运行/改语义生效/删除门禁/环与缺参与超深/NL 闭环/stale 告警/参数破坏性变更/目录同步（含中文目录·英文别名·旧格式·dirs 自定义）/内部断言失败定位；全套 21 spec / 68 用例） |
| 目录同步自检 | `node skills/pw-auto-test/scripts/workspace.mjs scan --root=<桌面/临时目录>` |
| skill 自检 | `node skills/pw-auto-test/scripts/verify.mjs` |
