# P0 交付说明（自主回归强化 v2 · N0/N1/N4/N5 + 三道门禁 + skill/模板）

> 对应方案：`docs/AUTONOMY_PLAN_V2.md`（§10 分阶段实施）。
> 本文只写**已落地的事实**：字段名 / 错误码 / 端点 / 数字都取自代码与本轮实测输出；未做到的写在 §6，不美化。
> 交付形态：**同一工作树、未 commit**（按本轮纪律不提交）。
> **时效口径（t51 / 评审 B3·M2 整改）**：本文是 **P0 当轮（t16）交付快照**；P0 之后 t29–t49 又改了实现（预检 `browser` 腿、矩阵端点、C1 控制器、证据门矩阵内容校验、归因证据回灌、只读度量端点）。**凡本文与 §6.6 冲突，以 §6.6 与代码为准**；§6.1 另更正「手工对照集 vs 6 个真实 run 回放」的混淆。

## 0. 结论

P0 的六个阶段（P0-0 … P0-5）+ 两个补口（对齐门禁双指标透出、预检目录来源留痕）+ P1-3 预检门禁落地（**repo / deps / auth / dataset 四腿真拦、有 422 用例；「browser 腿」P0 当轮仅注入探针时生效、生产默认 `warn`；`proxyMode` P0 当轮未实施 —— t29/t37 后已改为「生产探针缺省启用（`PW_PREFLIGHT_BROWSER` opt-out）+ 首探 fire-and-forget + 60s 缓存」，`proxyMode` 也已实现于预检侧，见 §6.6**）；四道门禁里**三道真拦**（预检 / 升级 / 证据），**对齐门禁没有 HTTP 抛出点**（靠 `gen-parity-report.mjs --check` 退出码 1）。双指标与归因两维已进契约、API、Web 与 skill。**四处「实现与对外声明不一致」已在 §6.5 如实更正（F2/F5/F6/F7）。**

| 项 | 本轮结果 |
|---|---|
| 契约只追加 | ✅ 旧请求一字不改；`ERROR_CODES` 63 项、`AUDIT_ACTIONS` 34 项、动作 83 个（均由单测锁定） |
| 双指标 | 归类率 **100.00%**（475/475）+ 可声明化覆盖率 **100.00%**（280/280） |
| 门禁 | 预检（`422 PREFLIGHT_FAILED`，四腿真拦）/ 升级（`409`）/ 证据（`422 EVIDENCE_GATE_UNMET`）；**对齐门禁无 HTTP 抛出点**：`/api/v1/parity` 只回报 `gate.ok`，拦截在 `gen-parity-report.mjs --check`（退出码 1），`PARITY_EQUIVALENCE_INVALID(422)` 目前只有契约定义 |
| 类型检查 / 单测 | `pnpm -r run typecheck` **exit 0**；`pnpm -r run test:unit` **exit 0**（147 文件 / **1478 passed + 1 skipped**） |
| skill | `SKILL.md` **version 1.3.0**（291 行，守住 `SKILL.md:<=400-lines` 硬门禁）；§19 明细在 `references/p0-gates.md`，§10–§18 明细在 `references/p1-capabilities.md` |
| 未做 | 见 §6：**P0-2 验收线「6 个真实 run 回放 ≥5 正确归因」未达成**（已做的是**手工 6 场景对照集**：4 可判 + 2 按纪律 unknown，两者不得混为一谈，见 §6.1）；code-only 未逐条重估；**对齐门禁无运行期 422**；P0 当轮的 P1/P2 未实施（t30–t49 已实施，见 §6.6 与 `AUTONOMY_DELIVERY_P1P2.md`）。**证据门「不校验矩阵内容」、`browser` 腿「生产恒 warn」、`proxyMode`「未实施」三条在 P0 之后均已被改掉**，现状见 §6.6 |

## 1. 交付总览（阶段 → 机器判据 → 入口）

| 阶段 | 内容 | 机器判据 | 开关 / 入口 |
|---|---|---|---|
| **P0-0** | N0 对齐口径与等价性 | 双指标 + 邻域 lint + `equivalence` | `GET /api/v1/parity`；`node scripts/gen-parity-report.mjs --check` |
| **P0-1** | N4 坐标与触屏动作 | 5 个新 step 可编译：`mouseClick` / `mouseDown` / `mouseUp` / `tap` / `locatorTap` | steps 里直接写动作名（`references/action-catalog.md`） |
| **P0-2** | N1 归因两维 | 6 维 × 6 信号 + 五条纯规则 | `options.attribution`；`run.attribution` / `items[].attribution` |
| **P0-3** | N5 证据门 | 结论 × E1–E4 × 可复现 ≥3 | `options.evidenceGate`；`run.evidenceGate` |
| **P0-4** | 升级门禁 | 同层连续 2 次失败 → 第 3 次必须升级 | 两个入口都拦：`POST /api/v1/runs`（建 run/重跑，`assertEscalationRunnable`）与 `POST /api/v1/runs/{runId}/escalations`；预算 `options.escalation`（取该用例最近一次失败 run，请求不可自调） |
| **P0-5** | skill §19 + 模板 + 本文 | grep 可查 §19 四关键词；模板与真实错误码一致 | `skills/pw-auto-test/SKILL.md` §19、`templates/{evidence-gate,probe-matrix}.md` |
| 补口 | 对齐门禁双指标透出（/parity 与 meta 同源） | `gate.ok` 六条不变量 | `GET /api/v1/parity`、`GET /api/v1/meta` |
| 补口 | 预检目录来源留痕 | `rootSource` 必带 + 审计 | `PW_PREFLIGHT_REPO_ROOT`；`run.preflight.rootSource` |
| **P1-3** | N6 预检门禁 | **repo / deps / auth / dataset 四腿真拦**（任一 `fail` → 建 run 前 422，有 HTTP 用例）；`browser` 腿**P0 当轮**仅注入探针时生效、生产恒 `warn`（§6.5 F2）；**现状（t29/t37）**：生产探针缺省启用（opt-out）+ 首探 fire-and-forget + 60s 缓存，`proxyMode` 已实现于预检侧（§6.6） | `options.preflight.mode`；`run.preflight` |
| Web | 归因 / 证据门 / 双指标展示 | 缺字段统一降级「未采集」 | `apps/web` 的 Capabilities / RunDetail 页 |

## 2. 每阶段文件落点

### 2.1 P0-0 对齐口径（N0）

| 类型 | 文件 |
|---|---|
| 改 | `packages/contracts/src/parity.ts`（`EQUIVALENCE_KINDS` / `FALLBACK_CLASSES` 与标签 / `STRUCTURED_PARITY_KINDS` / 逐条 `equivalence` 与 `fallbackClass` / 邻域规则） |
| 改 | `packages/contracts/src/actions.ts`、`step.ts`（动作与步骤形状随 N4 同步） |
| 改 | `scripts/gen-parity-report.mjs`（双指标 + 每族缺口 + 动作数） |
| 生成物 | `docs/CAPABILITY_PARITY.md`、`skills/pw-auto-test/references/action-catalog.md`（`--check` 门禁，**不许手改**） |
| 新 | `packages/contracts/src/__tests__/parity-equivalence.test.ts` |

### 2.2 P0-1 坐标与触屏（N4）

| 类型 | 文件 |
|---|---|
| 改 | `packages/contracts/src/actions.ts`（`mouseClick` / `mouseDown` / `mouseUp` / `tap` / `locatorTap`）、`step.ts` |
| 改 | `packages/automation/src/compiler/actionEmitters.ts`（发射 `page.mouse.*` / `page.touchscreen.tap` / `locator.tap`） |
| 生成物 | `apps/web/src/api/step-meta.generated.ts` |
| 新 | `packages/contracts/src/__tests__/mouse-touch-actions.test.ts`、`packages/automation/src/__tests__/mouse-touch-compile.test.ts` |

### 2.3 P0-2 归因两维（N1）

| 类型 | 文件 |
|---|---|
| 改 | `packages/contracts/src/run.ts`（`ATTRIBUTION_DIMENSIONS` / `ATTRIBUTION_SIGNALS` / `attributionSchema` / `attributionOptionsSchema`） |
| 改 | `apps/api/src/diagnosis.ts`（`ATTRIBUTION_RULES` 五条 + `attributeFailure` / `attributeRunItem` / `aggregateRunAttribution`） |
| 改 | `apps/api/src/services/runs.ts`、`apps/api/src/repositories/runs.ts` |
| 迁移 | `v12 attribution`（`runs.attribution_json` + `run_items.attribution_json`，只加列） |
| 改 | `apps/web/src/components/RunDiagnosis.tsx`、`RunPanels.tsx`、`pages/RunDetailPage.tsx`、`lib/labels.ts`、`api/types.ts` |
| 新 | `apps/api/src/__tests__/attribution.test.ts` / `attribution-http.test.ts` / `attribution-persistence.test.ts`、`packages/contracts/src/__tests__/attribution.test.ts` |

### 2.4 P0-3 证据门（N5）

| 类型 | 文件 |
|---|---|
| 改 | `packages/contracts/src/run.ts`（`CONCLUSION_KINDS` / `EVIDENCE_KINDS` / `EVIDENCE_KIND_LABELS` / `evidenceGateClaimSchema` / `evidenceGateSchema`） |
| 改 | `packages/contracts/src/common.ts`（`EVIDENCE_GATE_UNMET` + 固定文案） |
| 改 | `apps/api/src/errors.ts` |
| 新 | `apps/api/src/services/evidence-gate.ts`（纯规则：14 条规则码 + 结论×证据匹配表；含矩阵方向与完整性） |
| 改 | `apps/api/src/services/runs.ts`（建 run 前 + finalize 两个判定时机；`run.evidenceGate` 投影） |
| 新 | `apps/api/src/__tests__/evidence-gate.test.ts` / `evidence-gate-run.test.ts`、`packages/contracts/src/__tests__/evidence-gate.test.ts` |

### 2.5 P0-4 升级门禁

| 类型 | 文件 |
|---|---|
| 改 | `packages/contracts/src/run.ts`（`ESCALATION_CHANNELS` / `runEscalationSchema` / `escalationRequestSchema` / `escalationDecisionSchema` / 预算） |
| 改 | `packages/contracts/src/common.ts`（`HEAL_ESCALATION_REQUIRED` + `CHANNEL_EXHAUSTED` + 两条固定文案） |
| 改 | `apps/api/src/services/regression.ts`（`evaluateEscalationGate` / `requestEscalation`） |
| 改 | `apps/api/src/routes/regression.ts`（`POST /api/v1/runs/:runId/escalations`） |
| 改 | `apps/api/src/repositories/runs.ts` |
| 迁移 | `v13 run-escalations`（`runs.escalations_json`，只加列） |
| 新 | `apps/api/src/__tests__/escalation-gate.test.ts`、`packages/contracts/src/__tests__/escalation.test.ts` |
| 改 | `skills/pw-auto-test/templates/heal.md`（P0-5 补「硬规则 4：同层第 3 次必须升级」） |

### 2.6 P0-5 skill / 模板 / 交付说明

| 类型 | 文件 |
|---|---|
| 改 | `skills/pw-auto-test/SKILL.md`：**version 1.2.0 → 1.3.0**（t16 把 §10–§18/§19 明细下沉 `references/p1-capabilities.md` / `references/p0-gates.md`，SKILL.md 291 行）、新增 §19、修正「78 → 83 个动作」四处、把「7 类不可声明化」改成 `FALLBACK_CLASSES`（8 个值 = 7 类 + `notApplicable`）口径并补双指标口径、§18 增 6 行速查、口径表改双指标 / 错误码 63 / 单测 1478 |
| 新 | `skills/pw-auto-test/templates/evidence-gate.md` |
| 新 | `skills/pw-auto-test/templates/probe-matrix.md` |
| 改 | `skills/pw-auto-test/templates/generate.md`（动作数 78 → 83，与 SKILL 同步） |
| 新 | `docs/AUTONOMY_DELIVERY_P0.md`（本文） |
| **未改** | `skills/pw-auto-test/references/action-catalog.md`（生成物；它在本工作树里的改动来自生成器重跑，不是手改） |

### 2.7 两个补口 + P1-3 预检 + Web

| 阶段 | 文件 |
|---|---|
| 对齐门禁补口 | `apps/api/src/services/parity.ts`（`parityReportCore()` 唯一计算点 + `evaluateAlignmentGate`）、`apps/api/src/routes/parity.ts`、`apps/api/src/routes/meta.ts`、`packages/contracts/src/parity.ts`（`parityMetaSummarySchema` 可选增量）、`apps/api/src/__tests__/parity-route.test.ts` |
| 预检门禁（P1-3） | 新 `apps/api/src/services/preflight.ts`；改 `apps/api/src/services/runs.ts`、`packages/contracts/src/run.ts`（`preflightSchema` 等）、`packages/contracts/src/common.ts`（`PREFLIGHT_FAILED` + 两个审计动作）；新 `apps/api/src/__tests__/preflight.test.ts` / `preflight-gate.test.ts` / `preflight-root-source.test.ts`、`packages/contracts/src/__tests__/preflight.test.ts` |
| Web 展示 | `apps/web/src/pages/CapabilitiesPage.tsx`、`pages/RunDetailPage.tsx`、`components/RunDiagnosis.tsx`、`components/RunPanels.tsx`、`lib/labels.ts`、`api/types.ts` + 3 个测试文件 |

## 3. 验收命令与实测（本轮真跑，退出码取自实际命令）

| # | 命令 | 退出码 | 关键输出 |
|---|---|---|---|
| G1 | `pnpm -r run typecheck` | **0** | contracts / e2e / automation / web / api 全 `Done`（5 of 6 workspace projects） |
| G2 | `pnpm -r run test:unit` | **0** | 逐包见下；合计 **147 文件 / 1478 passed + 1 skipped** |
| G4 | `node scripts/gen-official-surface.mjs --check` | **0** | `一致：@playwright/test@1.65.0，16 类 / 436 成员 / 39 配置键` |
| G5 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 个）` |

单测逐包（G2 明细）：

| 包 | 文件 | 用例 |
|---|---|---|
| `packages/contracts` | 25 | **309 passed** |
| `packages/automation` | 28 | **357 passed** |
| `apps/api` | 52 | **441 passed + 1 skipped**（唯一 skip = 真实 Chromium 定位探针，需 `PW_RESOLVE_CHECK_REAL_BROWSER=1`） |
| `apps/web` | 42 | **371 passed** |
| **合计** | **147** | **1478 passed + 1 skipped** |

**如实记录一次跑法干扰**：为拿逐包数字，我一度**同时**起了四个 vitest 进程（contracts / automation / api / web），`apps/web` 出现 **1 例失败**（`Test Files 1 failed | 41 passed`），未记录到具体用例名；随后按门禁口径**顺序执行** `pnpm -r run test:unit` **exit 0**，`apps/web` 单独复跑 **42 文件 / 371 passed 全绿**。并发跑法不是门禁口径，本轮未据此改任何断言。

**端到端（已实跑，不再写「未重跑」）**：`pnpm run test:e2e`（`tests/e2e`，`workers:1 / retries:0`）→ **68 passed / 0 failed**。来龙去脉：t9 首跑 **66 passed / 2 failed**（红的是 A17-2/A17-4 的 `SKILL.md:<=400-lines` 门禁，不是功能回归）→ t16 把 §10–§18/§19 明细下沉 references、SKILL.md 压到 291 行 → **t17 与队长独立复跑均 68 passed / 0 failed** → **t21 复跑同样 68/0**（`--list` 口径 `Total: 68 tests in 21 files`，`pnpm run test:e2e` **exit 0**）。

## 4. 回滚点（每阶段独立可回滚）

**总原则**：契约只追加、错误码只追加、每阶段「新增文件 + 开关」，缺省行为不变 —— 所以回滚按**阶段**做，不是整轮回退。

### 4.1 开关级回滚（不动代码）

| 想关掉 | 怎么做 | 副作用 |
|---|---|---|
| 预检门禁拦截 | `options.preflight.mode = 'off'`（或 `'warn'`） | 检查**照跑**、结论照存（`run.preflight` 仍可读），只是不拦 |
| 证据门拦截 | `options.evidenceGate.mode = 'warn'` | 放行但违规明细照样落库（`verdict` 仍是 `fail`） |
| 归因采集 | `options.attribution.enabled = false`（本就是缺省） | 不再做重复采集；已落的归因不删 |
| 升级门禁 | 不调用 `POST /api/v1/runs/{runId}/escalations` | 门禁只在申请升级这条路径上生效，不影响 run 本身 |
| 对齐门禁 | 不跑 `gen-parity-report.mjs --check` / 不读 `gate.ok` | 报表只读，不影响运行期 |

### 4.2 代码级回滚（按阶段）

| 阶段 | 回滚动作 |
|---|---|
| P0-0 | `git checkout -- packages/contracts/src/parity.ts scripts/gen-parity-report.mjs docs/CAPABILITY_PARITY.md skills/pw-auto-test/references/action-catalog.md`；删 `parity-equivalence.test.ts` |
| P0-1 | `git checkout -- packages/contracts/src/actions.ts packages/contracts/src/step.ts packages/automation/src/compiler/actionEmitters.ts apps/web/src/api/step-meta.generated.ts`；删两个 mouse-touch 测试 |
| P0-2 | `git checkout -- packages/contracts/src/run.ts apps/api/src/diagnosis.ts apps/api/src/services/runs.ts apps/api/src/repositories/runs.ts`；删三个 attribution 测试（**注意**：`run.ts` 同时承载 P0-3/P0-4 的结构，整文件 checkout 等于一并回滚它们） |
| P0-3 | 删 `apps/api/src/services/evidence-gate.ts` + 两个测试；`git checkout -- apps/api/src/errors.ts`（`run.ts` / `common.ts` 同理按块撤） |
| P0-4 | `git checkout -- apps/api/src/services/regression.ts apps/api/src/routes/regression.ts`；删 `escalation-gate.test.ts` |
| P0-5 | `git checkout -- skills/pw-auto-test/SKILL.md skills/pw-auto-test/templates/generate.md skills/pw-auto-test/templates/heal.md`；删 `templates/evidence-gate.md`、`templates/probe-matrix.md`、本文 |
| 预检 | 删 `apps/api/src/services/preflight.ts` + 三个测试；撤 `services/runs.ts` 里的 `preflightGate` |

> 提醒：`packages/contracts/src/run.ts` 与 `common.ts` 是**多阶段共写**的文件，逐阶段回滚只能撤对应代码块；`git checkout` 会整文件退回，等于一次回滚多个阶段。

### 4.3 数据级（不可逆，但可安全共存）

- 迁移 `v12 attribution`、`v13 run-escalations` 都是 `ALTER TABLE ... ADD COLUMN`，**只加列**：老库升级后既有行恒为 `NULL`，读取侧把 `NULL` 读成「无归因 / 没升级过」，不报错、不臆造。
- **回滚时不要 `DROP COLUMN`**：留空列对旧代码无影响（不写即 `NULL`），删列才会真的丢历史。
- 预检与证据门**不新增列**：结论落在既有 `runs.diagnostics_json` 里，对外由服务层投影成 `run.preflight` / `run.evidenceGate`。

### 4.4 三条不许碰的红线

1. 不改 `skills/pw-auto-test/references/action-catalog.md` 与 `docs/CAPABILITY_PARITY.md`（生成物；手改会被 `--check` 判不一致）。
2. 不改错误码名、不改 `ERROR_CODES` 顺序（会让 5 个「末位断言」测试文件一起红）。
3. 不放宽断言换绿灯：本轮唯一一次既有测试红（预检的 `git ls-files` 未带 `--directory`，全量套件 20s → 82s、`repair-round2` 超时）是**在实现层修掉**的，没有动任何断言。

## 5. 口径速查（六条最容易误读的）

1. **「100%」必须带口径**：归类率 ≠ 可声明化覆盖率，见 `SKILL.md` §19.1。
2. **`run` 没有 `attribution`** = 没有失败项 / 没有产出归因，**不是**「没问题」。
3. **`dimension='unknown'`** = 证据不足（`note` 写明缺哪几类），**不是**「产品/通道没问题」。
4. **`run` 没有 `evidenceGate`** = 本次没申报结论；框架**不会自己产出结论**。
5. **`evidenceGate.mode='warn'` 放行** ≠ 证据通过（`verdict` 仍是 `fail`）。
6. **`preflight.verdict='pass'`** 只代表没有红灯：`browser`（P0 当轮默认不探测 → `warn`；t37 起缺省真探，但**首次探测仍是 fire-and-forget → `warn`**，缓存命中后才是真结论）与 `auth`（`skip`）两条腿**没有被证明**没问题。
7. **闭环率只有一个口径**：看板上的自动闭环率读的是只读端点 `GET /api/v1/metrics`（**用例链路、全库**，取数就是 `AUTO_CLOSE_RATE_SQL`）；其余三类指标仍是「最近 N 次运行」的前端窗口聚合。**窗口 ≠ 全库**，两者不得相加或互相代替（见 §6.6）。

## 6. 未达成 / 未做（不得美化）

### 6.1 方案 §10 P0-2 验收线「6 个真实 run 回放 ≥5 正确归因」**未达成**

> **口径（t51 整改，评审 B3/M2）：「手工 6 场景对照集」与「6 个真实 run 回放」是两件事，不得混为一谈。**

- **未达成的是验收线本身**：方案 §10 P0-2 的判据是「6 run 回放 ≥5 正确归因」（`docs/AUTONOMY_PLAN_V2.md:336`），验收输入必须是方案 §9 的**回归对照集** —— 那 6 个实测 run（`run_57019 / 5119 / 6ee9 / a18a / bb7e / 1cb1`，`AUTONOMY_PLAN_V2.md:326`）。重放它们需要真浏览器 + 真被测系统，本轮**没有重放**，所以**这条验收线未达成，不得声称达成**。
- **已做到的是另一样东西**：`apps/api/src/__tests__/attribution-replay.test.ts` 里**手工构造的 6 场景对照集**（`attribution-replay.test.ts:2-10`）：**6/6 条结论与预期一致，其中 4 条可判、2 条按纪律必须 `unknown`**。它把 t26（副作用断言）/ t27（通道矩阵）产出的**证据形状**原样喂进规则，证明「该可判的规则真的可判、缺证据必 `unknown`」。该文件头与汇总用例**自己写明**：这是手工对照集，**不等于**方案 §10 的「6 个真实 run 回放」，**不能**宣称「≥5/6 历史 run 回放正确」（`attribution-replay.test.ts:131-195`）。
- **能力现状（t28/t40/t48 后，与 P0 当轮不同）**：归因现在会消费**已采到**的证据 —— 本 run 的 `contrastMatrix` → `contrastCells`，并用矩阵每格的 `netRequests` 与「动作后 DOM 是否变化」**回灌** `relatedNetworkRequests` / `interactionDispatched` / `targetStateChanged`；`run.preflight` 的 browser 矩阵 → `directProbe`；`attempts[]` 序列 → `TIMING_NOT_READY`（`apps/api/src/services/runs.ts:306-332`、`apps/api/src/diagnosis.ts:332-337`）。**没有矩阵时这几类仍是 `null`**，不许用 0/false 冒充（`runs.ts:330`）。
- **结论**：能宣称的是「归因规则对已采到的证据形状可判、`unknown` 显式且有原因（手工对照集）」；**不能**宣称「6 个历史 run 回放 ≥5 正确归因」——后者是**未达成**的验收线。

### 6.2 证据门（N5）只能拦「申报的结论」

- 框架本轮**不会自己产出结论**：没有 `run.options.evidenceGate` 就没有 `run.evidenceGate`，门禁不参与。
- 结论所需的机器证据：**E1 跨通道矩阵**现在**可由探针真实产出**（`POST /api/v1/runs/{runId}/probe`，t27/t36），并由证据门按 ref **精确解析后校验内容**（t43/t48，方向按结论区分：`productDefect` 要「全通道失败」、`automationChannel` 要「存在可通过通道」，见 §6.6 与 `references/p0-gates.md` §19.3）；**E2 产品侧采集**仍只有「申报 + 引用」——没有自动采集产品侧可观测产物，`refs` 由申报方自己给。
- 因此方案 §9 的「产品结论误判率 0」**只对「走申报路径的结论」成立**，**不能**宣称对全量失败 run 成立（历史 6 个 run 里没有任何一个走过证据门申报）。

### 6.3 code-only 181 条没有逐条做「可声明化」重估

- 现状：`code-only` 181 条、`policy-excluded` 6 条；等价值分布 `exact` 280 / `partial` 0 / `tool-only` 8 / `none` 187。
- 大量 `fallbackClass` 落在 `notApplicable`（「与 steps 语义无关」）—— 这是**模板化理由**，只满足「必须写理由」的形式要求，**没有做逐条可声明化重估**。
- 方案把「逐条评审 + 重新归类」放在 P2；本轮**没有**做，所以不能把「可声明化覆盖率 100%」读成「这 181 条都真的不可声明化」。

### 6.4 方案里属于下一轮、**P0 当轮**未实施的部分（「现状」列已按 t30–t49 更新）

| 方案项 | 状态 | 怎么核实 |
|---|---|---|
| **P1-1 N3 副作用断言**（`expectNetworkSideEffect` / `expectDomMutation`） | P0 当轮未实施；**t26 已实施** | 重新核实：`packages/contracts/src/actions.ts` / `step.ts` 已有这两个动作（`grep -rn expectNetworkSideEffect packages/contracts/src` 有命中），SKILL.md §19 也已列为可用 |
| **P1-2 N2 通道矩阵探针 + 端点**（`POST /runs/{id}/probe`、`GET …/contrast-matrix`） | P0 当轮未实施；**t27 + t36 已实施** | 重新核实：`apps/api/src/routes/runs.ts:74`（`POST /api/v1/runs/:runId/probe`）与 `:90`（`GET /api/v1/runs/:runId/contrast-matrix`）；t36 接入真实 Playwright 执行器（`services/contrast-probe-playwright.ts`），不可用 → **501 且不落半成品矩阵**；已有矩阵**幂等回放**（`services/runs.ts:1250`）；矩阵随 run 落库（`repositories/runs.ts`） |
| **P1-4 C1 升级控制器**（自动 R0→R3） | P0 当轮未实施；**t30 + t36 已实施** | 重新核实：`apps/api/src/services/escalation.ts`（`decideEscalationRound` / `runEscalationRound`，含 `stopReason='product_requires_evidence_gate'`）+ `routes/regression.ts:87`（`POST /api/v1/runs/:runId/escalate` → **202 + decision**）；t36 起矩阵缺失会**先自己补跑一次 probe** 再判（`services/runs.ts:1211`） |
| **P2 控件能力档案（Fact Base 扩展）、控件级视觉基线、度量看板** | P0 当轮未实施；**t31（度量看板）+ t32（控件能力档案）已实施；控件级视觉基线仍未做** | 重新核实：看板 `apps/web/src/pages/MetricsPage.tsx`；档案迁移 v15 `control_profiles` + `GET /api/v1/runs/{runId}/control-profile`（无档案 200 + `available=false`）；控件级视觉基线**确无实现**（见 `AUTONOMY_DELIVERY_P1P2.md` §6） |
| 方案 §6.5 其余端点（`GET /runs/{id}/evidence-gate`、`GET /parity/coverage`） | **仍未实施**（t49 之后也未加） | 双指标已并入 `GET /api/v1/parity`；证据门结论直接在 `run.evidenceGate` 上读。注：t49 新增的是**另一个**只读端点 `GET /api/v1/metrics`（闭环率），与这两条无关 |
| 端到端 `tests/e2e` | **已跑：68 passed / 0 failed** | t9 首跑 66/2 红（A17-2/A17-4 的 SKILL.md≤400 行）→ t16 修复 → t17 与队长复跑均 68/0 |

补充两条**能力边界**（不是缺陷，但容易被读成缺陷）：

- `browser` 预检腿**生产恒为 `warn`**（不是「偶尔 warn」）：`runPreflight` 的探针 `browserProbe` 只在单测里注入，生产入口 `apps/api/src/services/runs.ts` **不传** → 每格 `probed=false` → 该腿永不拦截；缺省矩阵只有 `chromium×headless×{system,direct}` 两格，**`proxyMode` 未实现**（见 §6.5 F2/F2b）。
- `auth` 预检腿由调用方传 `null` → `skip`：登录态门禁仍归既有 `AuthService` 与 `SKILL.md` §2 第 1 步，避免两套口径；所以 `skip` **不代表登录态没问题**。

### 6.5 四处「实现与对外声明不一致」的如实更正（评审 F2 / F5 / F6 / F7）

> 本节是**撤回声明**，不是新功能：原文在 §0 / §1 / §19 里写成「已生效」，与代码实际行为不符。逐条按代码更正，并写明依赖的下一轮项。
> **时效提醒（t51）**：下表 **F2 / F2b / F6** 的「代码实际行为」是 **P0 当轮**事实；t29（browser 探针 + proxyMode）、t43/t48（矩阵内容 + 方向）、t37（opt-out）之后**已被改掉**，现状以 **§6.6** 为准。

| 编号 | 原声明（撤回） | 代码实际行为（可核实） | 依赖的下一轮项 |
|---|---|---|---|
| **F2** | 「P1-3 预检门禁**全部**落地」「五条腿任一 fail → 建 run 前 422」 | 只有 **repo / deps / auth / dataset 四腿**会在 `runs.ts` 里产出 `fail`（并有 422 HTTP 用例）；**P0 当轮**：`browser` 腿在生产恒 `warn` —— `runPreflight` 的 `browserProbe` 只有单测注入，生产入口不传 → 每格 `probed=false`。**t29/t37 后已修正**：`isBrowserProbeEnabled()` 缺省 true（只有 `0/false/off` 才关；`NODE_ENV=test` 未显式开时关），`runPreflight` 缺省用 `createPreflightBrowserProbe()` 生产探针；首探 fire-and-forget → 当次 `warn`，后台 60s 缓存后同 origin 拿真结论（真失败 → 422）。核实：`services/preflight.ts:447-452`、`474-494`、`runs.ts:705-710` | 已由 **t29 + t37** 完成 |
| **F2b** | 「browser 腿覆盖 proxy / headless 矩阵」「proxyMode」 | **P0 当轮**：`proxyMode` 未实现（`proxy` 只是矩阵里的枚举列，缺省矩阵只 `chromium×headless×{system,direct}` 两格），案例 B 建 run 前拦不住。**t29 后已修正**：`runOptions.preflight.proxyMode = system 或 direct` 真正改变探测档位 —— `direct` 时**只探 direct 档**且 fixHint 写明「绕代理」，`system` 档失败时也会建议用 `direct` 对照（`services/preflight.ts:382-392`、`584-594`）。**仍未做**：运行期 `use.proxy` 不消费该开关（代理问题只能靠预检拦，不能靠开关把运行本身切直连），真实代理环境未实跑 | **P1-3 续**：运行期接 `proxyMode` + 真实代理环境验证 |
| **F5** | 「对齐门禁违反 → `422 PARITY_EQUIVALENCE_INVALID`」 | **没有任何 HTTP 抛出点**：该错误码只有契约定义（`ERROR_CODES` 末位 + 固定文案），`apps/api` 里无抛出；`GET /api/v1/parity` 只回报 `gate.ok` / `gate.reasons`。真正拦截是 CI 脚本 `node scripts/gen-parity-report.mjs --check` → **退出码 1**（生成物与契约不一致） | 若要运行期 422，需新增建 run 前对齐校验或专用端点；**当前口径是构建期门禁** |
| **F6** | 「证据门校验结论 ↔ 机器证据（含 E1 全通道失败）」 | **P0 当轮**：门只校验「申报里**有**对应证据类 + `contrastMatrixRef` 这个**字符串存在**」，不校验矩阵内容（抄一个不存在的 id 同样过门）。**t43 + t48 后已修正**：按 ref **精确解析**（`matrix:<runId>` / `run:<runId>` / `case:<caseId>` / 裸 id 先 run 再 case）再校验内容 —— 解析不到 → `EVIDENCE_MATRIX_REF_UNRESOLVED`；方向错 → `EVIDENCE_MATRIX_HAS_PASSING_CHANNEL`（productDefect 却存在可通过通道）/ `EVIDENCE_MATRIX_NO_PASSING_CHANNEL`（automationChannel 却全通道失败）。核实：`services/evidence-gate.ts:188-208`（ref 解析）、`:256-290`（完整性）、`:293-379`（方向判定）、`runs.ts:782-813`。**仍有限制**：矩阵必须真实存在（先 probe）且**完整**（t54），只在 finalize 判定 | **P1-2** 已完成（t27/t36/t43/t48）；剩余：每格重复次数的校验 |
| **F7** | 原声明：e2e 只沿用 P1 基线（本轮没跑）；`SKILL.md` 版本号仍写 1.2.0 | e2e **已实跑 68 passed / 0 failed**（t9 首跑 66/2 红 → t16 修 SKILL.md 行数 → t17 / 队长 / **t21** 三次复跑均 68/0，`--list` 为 68 tests in 21 files、`pnpm run test:e2e` exit 0）；`SKILL.md` **version 1.3.0**、**291 行** | 无（数字已对齐；后续改动须同步本文与 §3） |

### 6.6 现状以本节为准：P0 之后（t29–t49）的实现变化

> 本节是 t51（评审 B3/M2）的**正向更新**：§0 / §1 / §5 / §6.4 / §6.5 里凡是与本节冲突的表述，都是 **P0 当轮**状态 —— 按本节与代码读。

| # | 主题 | 现状（可核实） |
|---|---|---|
| 1 | 预检 `browser` 腿 | 生产探针**缺省启用**（`PW_PREFLIGHT_BROWSER` **opt-out**：只有 `0/false/off` 才关；`NODE_ENV=test` 且未显式开启时关，避免单测拉浏览器）。首次探测是 fire-and-forget → 当次该腿 `warn`；后台按 `(binary/mode/proxy/origin)` 共享 **60s 缓存**，之后同 origin 建 run 拿真结论（真失败 → `422 PREFLIGHT_FAILED`）。核实：`services/preflight.ts:447-452`、`474-494`、`runs.ts:705-710` |
| 2 | `proxyMode` | **预检侧已实现**：`runOptions.preflight.proxyMode = system 或 direct`，`direct` 时只探 direct 档并给「绕代理」fixHint。**运行期未接**：`use.proxy` 不消费该开关，真实代理环境未实跑验证。核实：`services/preflight.ts:382-392`、`584-594` |
| 3 | 通道矩阵端点 | `POST /api/v1/runs/{runId}/probe`（缺省 `repeat=3`，四通道真驱动浏览器）与 `GET /api/v1/runs/{runId}/contrast-matrix` 均已实施；**幂等常驻**（已有矩阵直接回放，不重跑、不覆盖）；执行器不可用 → **501 且不落半成品矩阵**。核实：`routes/runs.ts:74`、`:90`、`services/contrast-probe-playwright.ts` |
| 4 | C1 升级控制器 | `POST /api/v1/runs/{runId}/escalate` → **202 + decision**；`frozen` → `409 CHANNEL_EXHAUSTED`；`dimension=product` 一律 `stopped(product_requires_evidence_gate)`；矩阵缺失会先自己补跑一次 probe 再判。核实：`routes/regression.ts:87-89`、`services/escalation.ts:26`、`:131`、`runs.ts:1211` |
| 5 | 证据门矩阵内容 | 按 ref **精确解析**后先判**完整性**（t54：`cells` 非空 / 覆盖 `role`+`dispatch`+`coord`（`MATRIX_REQUIRED_CHANNELS` = `ESCALATION_CHANNELS` 去掉 `networkWait`）/ `repeat≥3` 且每格 ≥3 次 → 否则 `EVIDENCE_MATRIX_INCOMPLETE`，**不进方向判定**），再按结论判方向：**`productDefect` 要「全通道失败」**（无通道 `pass>0` 且 `verdict≠channel`）、**`automationChannel` 要「存在可通过通道」**（`verdict='channel'`）；`E3/E4/unstable` **不要求**通道矩阵（`CONTRAST_MATRIX_REF_REQUIRED` 只对 E1 生效）。规则码共 **14 条**。核实：`services/evidence-gate.ts:44-64`（规则码）、`:163-172`（只对 E1 要 ref）、`:188-208`（ref 解析）、`:240-290`（完整性/通道集合）、`:340-379`（方向判定） |
| 6 | 归因证据回灌 | 矩阵 `cells[].netRequests` + 「动作后 DOM 是否变化」回灌成 `relatedNetworkRequests` / `interactionDispatched` / `targetStateChanged`；`run.preflight` 的 browser 矩阵派生 `directProbe`；**没有矩阵时保持 `null`**。核实：`runs.ts:306-332`、`diagnosis.ts:332-337` |
| 7 | 只读度量端点 | **`GET /api/v1/metrics` 已实施**（t49 后端 / t50 前端）：返回 `autoCloseRate{closedCases,failedCases,rate,note}` + `semantics{numerator,denominator,unit:'case',source:'AUTO_CLOSE_RATE_SQL',rateDefinition}` + `generatedAt`。**口径 = 用例链路、全库**，取数就是 `AUTO_CLOSE_RATE_SQL`（不写第二份 SQL）；分母 0 → `rate=null`（不编 0%）。核实：`routes/metrics.ts:17-20`、`services/metrics.ts:54-86`、`services/escalation.ts:364-397`、`apps/api/src/app.ts:109` |
| 8 | 看板口径 | 自动闭环率改读上面的端点（**全库、用例链路**）；**其余三类**（产品结论误判率 / 同层循环违规率 / 通道矩阵复用率）仍是**前端窗口聚合**（最近 100/200/300 次运行）。**窗口 ≠ 全库**，页面对两类口径分别打徽标。核实：`apps/web/src/lib/labels.ts:430-454`、`apps/web/src/api/endpoints.ts:181` |

**一句话口径（别再把两件事混起来）**：闭环率看 `GET /api/v1/metrics`（全库、按用例链路）；其余看板数字是「最近 N 次运行」的窗口值 —— 两者不可相加、不可互相代替。

## 7. 复核入口（照抄可跑）

```bash
cd pw-auto-framework

# 1) 门禁（顺序执行；退出码取 $?，不要用管道截断）
pnpm -r run typecheck                                         ; echo "G1=$?"
pnpm -r run test:unit                                         ; echo "G2=$?"
node scripts/gen-official-surface.mjs --check                 ; echo "G4=$?"
node scripts/gen-parity-report.mjs --check                    ; echo "G5=$?"

# 2) 双指标 + 对齐门禁（需 API 在跑：pnpm --filter @pw-auto/api run dev）
API=${PW_API_BASE:-http://127.0.0.1:8787}
curl -s "$API/api/v1/parity"   # classificationRate / declarableCoverageRate / declarable / neighborhoodViolations / gate
curl -s "$API/api/v1/meta"     # capabilities.parity，与 /parity 同源
curl -s "$API/api/v1/metrics"  # （t49）自动闭环率：用例链路 + 全库；rate=null = 还没有失败用例（不编 0%）

# 3) 归因 / 证据门 / 预检 / 升级轨迹（都在 run 本体上）
curl -s "$API/api/v1/runs/$RUN_ID"        # attribution / evidenceGate / preflight / escalations
curl -s "$API/api/v1/runs/$RUN_ID/items"  # items[].attribution

# 4) skill 交付自检（§19 关键词 + version + 模板 + 生成物未手改）
grep -n "可声明化覆盖率\|归因\|证据门\|升级门禁" skills/pw-auto-test/SKILL.md | head
grep -n "^version:" skills/pw-auto-test/SKILL.md
ls skills/pw-auto-test/templates/
git status --porcelain -- skills/pw-auto-test/references/action-catalog.md
```

## 8. 本轮改动清单（工作树，未 commit）

**处数以 `git status --porcelain` 实测为准**（本文不再写死：工作树随后续任务变化，抄进别的文档就会过期）。本节只承诺一件事：工作树里的改动 = 本轮产物（源码 / 测试 / 文档 / 生成物）+ 前序任务遗留，**没有临时日志或报告目录**。下面是按包/目录的改动面（内容口径，不是计数）；P0-5 自己动了 **7 个文件**：改 `skills/pw-auto-test/SKILL.md`、`templates/generate.md`、`templates/plan.md`、`templates/heal.md`；新增 `templates/evidence-gate.md`、`templates/probe-matrix.md`、`docs/AUTONOMY_DELIVERY_P0.md`。

| 包 / 目录 | 主要改动 |
|---|---|
| `packages/contracts/src` | `run.ts`（归因 / 证据门 / 预检 / 升级四组契约）、`common.ts`（5 个错误码 + 2 个审计动作 + 文案）、`parity.ts`（等价性 / 双指标 / 元摘要）、`actions.ts` + `step.ts`（坐标触屏五动作） |
| `packages/automation/src` | `compiler/actionEmitters.ts`（五个新动作的发射） |
| `apps/api/src` | 新 `services/evidence-gate.ts`、`services/preflight.ts`；改 `diagnosis.ts`、`services/runs.ts` / `parity.ts` / `regression.ts`、`routes/parity.ts` / `meta.ts` / `regression.ts`、`repositories/runs.ts`、`errors.ts`、`db/migrations.ts`（v12 / v13） |
| `apps/web/src` | `CapabilitiesPage`（双指标）、`RunDetailPage` / `RunDiagnosis` / `RunPanels`（归因 + 证据门）、`labels.ts`、`api/types.ts`、`api/step-meta.generated.ts`（生成物） |
| `scripts` | `gen-parity-report.mjs`（双指标 + 每族缺口） |
| `skills/pw-auto-test` | `SKILL.md`（§19 + 口径修正）、`templates/evidence-gate.md` 与 `templates/probe-matrix.md`（新）、`templates/generate.md` / `heal.md`、`references/action-catalog.md`（生成物） |
| `docs` | `AUTONOMY_PLAN_V2.md`（方案）、`CAPABILITY_PARITY.md`（生成物）、`AUTONOMY_DELIVERY_P0.md`（本文） |
