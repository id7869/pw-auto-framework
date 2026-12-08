# 阶段一（P0）交付清单

> 交付人：integrator（集成收尾）
> 时间：2026-12-07（Asia/Shanghai）
> 仓库：`pw-auto-framework`（HEAD `dad5e68`，**未执行任何 git commit / push**；工作区 = 本轮全部改动）
> 基线：v2（`dad5e68`）；本轮为 P0 阶段增量，只增不改
> 关联：[方案 OPTIMIZATION_PLAN.md](OPTIMIZATION_PLAN.md) · [API 契约 v3](api-contract.md) · [用户指南 USER_GUIDE.md](USER_GUIDE.md) · [验证报告 verification/p0-verification.md](verification/p0-verification.md) · [对齐报表 CAPABILITY_PARITY.md](CAPABILITY_PARITY.md)

---

## 0. 结论

**阶段一（P0）四项全部落地，五道门禁全绿，可交付。**

| 交付项 | 状态 | 一句话 |
|---|---|---|
| §4.1 validate 定位预检 | ✅ 已实现 | 多命中/未命中在 validate 即出诊断，run 创建时阻断（422 VALIDATION_FAILED） |
| §4.2 失败分类器 v2 + 建议器 | ✅ 已实现 | 7 类规则 + UNKNOWN 兜底，纯规则无 LLM，失败项 100% 有 category |
| §4.3 证据包 Evidence Bundle | ✅ 已实现 | 失败用例自动产出 `evidence.zip`（aria/console/network/manifest），成功用例零证据产物 |
| §4.4 expect 扩展 + 基线门禁 | ✅ 已实现 | 视觉/结构容差可调；`updateSnapshots` 非 none 需 confirm（428），变更落审计 + 台账三态 |

**交付门禁提示（需 Captain 决策，不属于本次代码改动）**：团队状态里的 delivery 检查当前报「t7/t8/t9/t10/t18 的判据绑定的 revision 已不存在」——因为这四路评审与 t18 验证之后，t19~t24 整改又改了对应文件字节（评审结论本身是 pass，只是判据没绑定到最终字节）。同时它要求 t11 完成。本轮集成已把最终字节跑过五道门禁（见 §2），若需要「判据绑定最终字节」，需由 Captain 决定是否补一轮复评/复验。

---

## 1. 改动总览（79 项 = 44 改 + 35 新；逐文件任务归属见 §3）

| 包 | 改动项 | 说明 |
|---|---|---|
| `packages/contracts` | 11（5 改 + 6 新） | v3 契约增量：expect 扩展 / updateSnapshots / validate / diagnosis / artifact kinds / 基线变更 DTO / SERIAL_CONFLICT |
| `packages/automation` | 14（6 改 + 8 新） | 证据包 fixture + evidence.zip、expect 全量透传、serial 编译、blob 仅在分片时开、0 字节证据拒登记 |
| `apps/api` | 29（18 改 + 11 新） | 定位预检与缓存、诊断门禁、基线门禁与台账三态、迁移 v7、serial 冲突门禁、run 选项透传 |
| `apps/web` | 17（10 改 + 7 新） | 运行详情：诊断卡 / 证据卡 / 基线变更卡；文案与空态纠偏；取文本超时与可重试 |
| `docs` | 7（3 改 + 4 新） | 方案状态、API 契约 v3、用户指南、对齐报表、验证报告、parity 报告计数修正、本交付清单 |
| 根 `README.md` | 1 改 | policy-excluded 名单纠偏（`updateSnapshots` 已升级为 runOption） |

---

## 2. 最终验证（全部真跑；红项无）

| # | 门禁 | 命令 | 退出码 | 关键数字 | 基线对照 |
|---|---|---|---|---|---|
| G1 | 类型检查 | `pnpm -r run typecheck` | **0** | 5 个包全部 Done（contracts / tests-e2e / automation / web / api） | 一致 |
| G2 | 全部单测 | `pnpm -r run test:unit` | **0** | **113 文件 / 1077 通过 + 1 跳过**：contracts 16/199、web 40/327、automation 22/284、api 35/267+1skip | 一致（各包数与基线完全相同；captain 给的合计 1072 应为加总笔误：199+327+284+267=1077） |
| G3 | 构建 | `pnpm -r run build` | **0** | contracts/automation/api `tsc` + web `vite build`（dist js 718.57 kB / gzip 209.01 kB，仅 chunk>500kB 提示） | 一致 |
| G4 | 官方清单生成物 | `node scripts/gen-official-surface.mjs --check` | **0** | 一致：16 类 / 436 成员 / 39 配置键 | 一致 |
| G5 | 对齐报表生成物 | `node scripts/gen-parity-report.mjs --check` | **0** | 一致：官方成员 **475** 条 / 覆盖率 **100.00%** / 动作 **73** 个 | 一致（100%） |
| G6 | 端到端验收 | `node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`（干净 DATA_DIR，未设 `PW_E2E_KEEP_DATA`） | **0** | **68 passed（4.5m）** | 一致（68/68） |

补充说明：

- **e2e 运行纪律**：命令开头显式 `unset PW_E2E_KEEP_DATA`（日志首行记录 `KEEP=<unset>`），config 会在主进程清空 `DATA_DIR`/`WORK_DIR`；全程无「复用旧数据」。
- **e2e 后已复原证据目录**：e2e 会重写 `docs/verification/evidence/**` 下 91 个受跟踪文件；跑完执行 `git restore -- docs/verification/evidence`，复验 `git status --porcelain docs/verification/evidence` → **0 行**（已复原）。
- **单元跳过项**：唯一 skipped 是 `resolve-probe-default.test.ts` 的真实 Chromium 探针（需 `PW_RESOLVE_CHECK_REAL_BROWSER=1`）；该用例在 t18 验证轮已显式开启真跑通过，本次按默认口径跳过。
- **本次未出现已知抖动**：全量单测一次通过，`cli.integration`（真实子进程）与 web `step-meta` 均未抖（历史抖动与处置见 §7）。
- **验证树时序（可核对）**：G1–G6 在包含本轮**全部代码与文档（除本交付清单）**改动的树上跑完；e2e 之后仅新增/修订 `docs/p0-delivery.md`（纯 Markdown，不参与编译、不被任何测试读取），故门禁结论对最终代码字节有效。

---

## 3. 改动文件清单（逐文件 + 任务归属）

### 3.1 `packages/contracts/src`（11）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `run.ts` | t2 / t20 | v3 运行选项增量（`expect` 扩 toHaveScreenshot/toMatchAriaSnapshot、`updateSnapshots`、`snapshotPathTemplate`、`validate`）、`DIAGNOSIS_CATEGORIES`、`runItem.diagnosis`、`runShardsSchema`；t20 把 `updateSnapshots` 注释改为「只校验 confirm、accept 前置由 NL 门禁承担」的实口径 |
| `case.ts` | t2 / t20 | `caseExpectConfigSchema` 全量扩展、`caseLocatorPolicySchema`、`case.serial`/`locatorPolicy`/`structureBaseline`、`resolveCaseSerial`；t20 修正 `toMatchAriaSnapshot` 注释（官方键名是 `timeout`，映射在 automation config.ts） |
| `common.ts` | t12 | `ERROR_CODES` 增 `SERIAL_CONFLICT`（→ 422），56 → 57 项 |
| `artifact.ts` | t2 | 产物 kind 增 `evidence-bundle` / `merged-html-report` / `aria-failure` + contentType（`ARTIFACT_CONTENT_TYPES` 单一来源） |
| `index.ts` | t2 / t15 | 导出 `validate.ts` 与 `baseline-changes.ts` |
| `parity.ts` | t2 / t20 | `updateSnapshots` 从 policy-excluded 升级为 `runOption`（45→46、excluded 7→6）；t20 同步注释口径 |
| `validate.ts`（新） | t2 | 预检诊断契约：`VALIDATE_DIAGNOSTIC_KINDS`、`validateDiagnosticSchema`、`runValidateOptionsSchema`、`RUN_VALIDATE_DEFAULTS` |
| `baseline-changes.ts`（新） | t15 | 基线变更台账 DTO（`runBaselineChangeSchema` / `runBaselineChangeListSchema` + 三态枚举） |
| `__tests__/contracts-v3.test.ts`（新） | t2 | 27 例：三层 strict、缺省=v2、诊断与 case 新字段、未知键被拒 |
| `__tests__/serial-confirm.test.ts`（新） | t12 | 6 例：`createRunRequest.confirm` 与 serial 相关契约 |
| `__tests__/baseline-changes.test.ts`（新） | t15 | 8 例：台账 DTO 必填、sha256/createdAt 格式、未知字段拒绝 |

### 3.2 `packages/automation/src`（14）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `compiler/evidenceFixture.ts`（新） | t3 / t17 / t21 | 证据包 fixture 模板（console/network 采集 + 失败 attach + evidence.zip 落盘）、preamble 行数常量、空内容占位；t21 附件名改为常量插值 |
| `compiler/specCompiler.ts` | t3 / t17 | 注入证据 fixture、serial → `test.describe.configure({mode:'serial'})`；`CompileResult.specLineOffset`（行号对齐偏移） |
| `runner/evidence.ts`（新） | t3 | evidence.zip 组装（aria/console/network/manifest 四件，stored） |
| `runner/config.ts` | t3 / t21 | `expect` 全量映射（`expect.timeoutMs`→官方 `timeout`、`toMatchAriaSnapshot.timeoutMs`→官方 `timeout`）、reporter json→blob 顺序；t21 新增 `shouldEmitBlobReport`（仅分片或显式要求） |
| `runner/testRunner.ts` | t3 / t17 / t21 | 证据选项与 specLineOffset 回填（`alignSpecLocations` 减 preamble、缺 location 用外层 step 补位）；blob 目录条件化 |
| `runner/artifacts.ts` | t3 / t17 / t21 | 证据/合并报告产物识别；0 字节证据文件拒登记 + warning；contentType 取自 contracts |
| `cli/client.ts` | t21 | `.yml/.yaml` 产物 contentType 对齐 contracts |
| `types.ts` | t3 / t17 / t21 | `EngineRunOptions` 扩 expect/updateSnapshots/snapshotPathTemplate/blobReport、`specLineOffset`；t21 `pickNumber` 拒绝非整数（不再 Math.floor 静默截断） |
| `index.ts` | t3 / t17 / t21 | 导出证据相关常量、preamble 行数、`shouldEmitBlobReport` |
| `__tests__/compiler-v3.test.ts`（新） | t3 / t17 | 编译确定性、serial 发射、`specLineOffset` 与实测行差自证 |
| `__tests__/config-v3.test.ts`（新） | t3 / t21 | expect 键序确定性、缺省只发 timeout、blob 闸门矩阵、整数矩阵 |
| `__tests__/evidence.test.ts`（新） | t3 / t17 / t21 | 证据只在失败时产出、zip 四条目、空占位、0 字节拒登记、contentType 单源 |
| `__tests__/engine.integration.test.ts` | t3 / t17 / t21 | 真实浏览器：证据包（失败有/成功无）、行号对齐、blob 单项目 vs 分片双情形 |
| `__tests__/helpers/zip-read.ts`（新） | t3 | 测试用极简 ZIP 读取（校验条目与 CRC） |

### 3.3 `apps/api/src`（29）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `diagnosis.ts`（新） | t4 | 失败分类器 v2：7 类规则 + UNKNOWN 兜底 + 中文建议，纯规则 |
| `services/resolve-check.ts`（新） | t4 / t13 / t22 | 定位预检求值、`blockingDiagnostics`/`summarizeDiagnostics`、探针不可用降级；t22 `null` 不计 probed（不写缓存） |
| `services/resolve-probe-playwright.ts`（新） | t4 / t13 | Chromium 探针（navigate + `locator.count()`，不用 MCP） |
| `services/resolve-cache.ts`（新） | t13 | 预检结果缓存（systemId+URL+steps 指纹，TTL 10min，可注入时钟） |
| `services/baseline-gate.ts`（新） | t4 / t19 | `isSnapshotPath`/`scanSnapshotFiles`/`diffSnapshotFiles`、`assertSnapshotUpdateConfirmed`（428）、warning；t19 删本地重复枚举改引契约类型 |
| `repositories/baseline-changes.ts`（新） | t4 / t19 / t23 | 台账读写与类型收窄/读取守卫；t23 新增 `listLatestBaselineFilesForCase`（上一版基线，tombstone 不回退）与 `caseBaselineRelPath` |
| `services/runs.ts` | t4 / t12 / t14 / t22 / t23 | 预检门禁（消费落库诊断、过期只 warning）、台账三态采集与审计；`confirm` 门禁；引擎选项全量接线；serial 冲突（含用例级 `config.*`）；t23 `diffSnapshotFiles` 真变更判定 + `canProveBaselineRemoved` |
| `services/cases.ts` | t4 | validate 接线预检（resolveCheck 开关、诊断落库）；顶层 `serial` 收口进 `config.serial`（唯一存储位） |
| `snapshot.ts` | t4 / t22 | 运行快照写入 validate 结论/steps 指纹；`RunCaseSnapshot.config`（serial 判定依据） |
| `repositories/cases.ts` | t4 | cases 表读写 `validate_diagnostics_json` / `validate_steps_hash` / `validated_at` |
| `repositories/runs.ts` | t4 | 台账插入/查询、审计写入 |
| `routes/cases.ts` | t4 / t13 | `POST /cases/:id/validate` 支持 `?resolveCheck=`（query 开关，body 契约不变） |
| `routes/runs.ts` | t4 | 新增 `GET /api/v1/runs/:runId/baseline-changes`（只读） |
| `errors.ts` | t12 | `serialConflict` 错误构造（`SERIAL_CONFLICT` → 422） |
| `db/migrations.ts` | t4 | 迁移 v7 `validate-baseline`：cases 三列 + `run_baseline_changes` 表与索引（整段事务、可重入） |
| `app.ts` | t4 | 接线新的服务/路由 |
| `services/container.ts` | t4 / t13 | 容器装配预检服务与缓存 |
| `__tests__/baseline-serial.test.ts`（新） | t4 / t12 / t19 / t22 | confirm 门禁零副作用、审计+台账、serial 三源 + 用例级 config 冲突、真实响应过契约 parse |
| `__tests__/baseline-changes-guards.test.ts`（新） | t19 | 5 例：mode/change 枚举守卫、往返、脏值拒绝 |
| `__tests__/baseline-changes-diff.test.ts`（新） | t23 | 3 例：added/updated/unchanged、removed 与「删了又加」、missing 不误报 |
| `__tests__/resolve-check.test.ts`（新） | t4 | 5 例：多命中/未命中/UNREACHED/探针降级/过期诊断 |
| `__tests__/resolve-probe-default.test.ts`（新） | t4 / t13 / t22 | 7 例：默认开启、缓存 TTL（注入时钟）、null 不缓存；1 例真浏览器（默认 skip） |
| `__tests__/diagnosis.test.ts`（新） | t4 | 7 例：七类真实报错串 + UNKNOWN + 优先级 |
| `__tests__/engine-passthrough.test.ts`（新） | t14 | 3 例：run 选项 → 引擎选项全量透传、未传字段不覆盖缺省 |
| `__tests__/fake-engine.ts` | t4 / t23 | 假引擎支持 snapshotFiles 内容可控（访问器），支撑多次运行链路 |
| `__tests__/helpers.ts` | t4 / t13 | 测试辅助（预检/引擎装配） |
| `__tests__/auth-db.test.ts` `__tests__/cases-config.test.ts` `db/migrations.test.ts` | t4 | 迁移版本断言 1..6 → 1..7，并新增空库冷启动/重入用例 |

### 3.4 `apps/web/src`（17）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `components/RunDiagnosis.tsx`（新） | t5 | 失败诊断卡（类别/依据/建议 + 免责声明） |
| `components/RunEvidence.tsx`（新） | t5 / t24 | 证据卡（结果项证据 + 运行级证据分组）；t24 计数口径拆开、预览按钮状态机与重试 |
| `components/RunBaselineChanges.tsx`（新） | t5 / t24 | 基线变更卡（三态计数、空态、删除可达条件说明） |
| `components/RunPanels.tsx` | t5 / t24 | 产物表接入中性空态措辞 |
| `components/RunInsights.test.tsx`（新） | t5 / t24 | 14 例：四组件空态/加载/404/正常渲染 + 计数口径 + 删除可达条件 |
| `components/RunPanels.test.tsx` | t5 / t24 | 空态断言改为中性措辞 |
| `pages/RunDetailPage.tsx` | t5 / t24 | 挂载三张新卡；产物分页提示 + 中性空态；基线卡描述收窄 |
| `api/endpoints.ts` | t5 / t16 | `listRunBaselineChanges`（旧后端 404 → 面板空态） |
| `api/types.ts` | t5 / t16 | v3 类型；t16 改为从 contracts 导入/转发（删除手写镜像） |
| `api/contract-types.test.ts`（新） | t16 | 3 例：web 出口类型 === contracts 类型的编译期守卫 |
| `lib/labels.ts` | t5 / t24 | 诊断类别/产物/基线/更新策略的中文文案；t24 纠正 NET_ERROR 判定与「4xx/5xx」措辞 |
| `lib/labels.test.ts` | t5 / t24 | 文案与契约枚举全等 + 否定断言（不含「4xx」） |
| `lib/evidence.ts`（新） | t5 / t24 | 证据分类/归组/去重/取文本；t24 增超时与 AbortController、预览状态机 |
| `lib/evidence.test.ts`（新） | t5 / t24 | 分类归组 + 超时（假 fetch，零真实等待）+ 四态按钮文案 |
| `lib/artifacts.ts` | t24 | 新增 `artifactsPageNotice({hasMore,shown})` 纯函数 |
| `lib/artifacts.test.ts` | t24 | 2 例：hasMore 有无两种提示 |
| `styles.css` | t5 | 三张新卡的样式 |

### 3.5 文档与根文件（8）

| 文件 | 任务 | 改动说明 |
|---|---|---|
| `docs/OPTIMIZATION_PLAN.md`（新） | t1 / t11 | 方案输入（t1 落盘）；t11 补 §4 各小节状态标记、§4.16 偏差记录、§6 阶段一实施状态表、阶段三取消口径 |
| `docs/api-contract.md`（新） | t11 | **v3 契约增补**：run 选项 / expect 映射 / 基线门禁 / validate 预检 / 台账三态真实语义 / 产物 kinds / 错误码 / 偏差 B1–B6 |
| `docs/USER_GUIDE.md` | t11 | 新增「8.1 apiRequest 对账用法」、失败归类与证据包读法、9.1 基线更新与台账（不自动 commit） |
| `docs/CAPABILITY_PARITY.md` | t2 | parity 重算生成物：runOption 45→46、policy-excluded 7→6（由 `--check` 守住） |
| `docs/verification/parity-verification.md` | t11 | 「policy-excluded 7 条」→ **6 条**（附计数修正说明：t17 时点为 7，v3 起 `updateSnapshots` 改 runOption） |
| `docs/verification/p0-verification.md`（新） | t6 / t18 | P0 全量验证报告 + 附录 B 复验（A20-9 / A5-1 由红转绿） |
| `README.md` | t11 | 第 34 行 policy-excluded 名单纠偏（`Page.pause`、`TestType.only`、globalSetup/globalTeardown/projects/webServer = 6 条；`updateSnapshots` 已改 runOption） |
| `docs/p0-delivery.md`（新） | t11 | 本交付清单（改动文件 × 任务、验证结果、偏差、遗留、CI 建议、阶段二入口） |

---

## 4. 契约 / 能力对齐核查

- `gen-official-surface.mjs --check` → exit 0：16 类 / 436 成员 / 39 配置键，生成物未改动。
- `gen-parity-report.mjs --check` → exit 0：官方成员 **475**、覆盖率 **100.00%**、动作 **73**、`unclassified=0`、`staleEntries=0`。
- 承载种类：`step 165`、`target 53`、`runOption 46`（+1 = `updateSnapshots`）、`caseConfig 7`、`mcp 7`、`cli 3`、`code-only 188`、`policy-excluded 6`（-1）。
- 本轮**未新增 step 动作**（`updateSnapshots`/expect 是 runOption，不是动作）→ 动作数仍 73，parity 报表无需重算动作面。
- 三处文档口径已与实现对齐：`docs/CAPABILITY_PARITY.md`（6/46）、`README.md:34`（6 条名单）、`docs/verification/parity-verification.md`（7→6 + 修正说明）。

---

## 5. 偏差记录（如实登记，不实现）

| # | 偏差 | 归属 | 现状 | 影响 | 处置 |
|---|---|---|---|---|---|
| B1 | `case.locatorPolicy`（§4.14 定位策略 lint） | contracts → apps/api | **字段已落、实现待 P1、api 当前静默忽略**（既不落库也不产 lint warning） | validate 不提示 nth 链长 / CSS 深度；调用方传了会以为生效 | 阶段二 §4.14 |
| B2 | `case.structureBaseline`（§4.9 事实基线） | contracts → apps/api | 同上：**字段已落、实现待 P1、api 当前静默忽略** | 打开它不生成 `toMatchAriaSnapshot` 结构基线、无 domSignature 变化提示 | 阶段二 §4.9 |
| B3 | `run.shards[]` / `run.mergedPartial`（§4.6） | contracts → apps/api | 契约已声明，**api 未填充**；automation 侧已按分片发射 blob、已能识别 `merged-html-report` | 分片 run 在 UI 仍是 N 条独立 run，无统一报告 | 阶段二 §4.6（merge-reports 编排） |
| B4 | `runOptions.selection`（§4.5 择跑） | contracts | **未落契约**（`runOptionsSchema` 仍 strict → 传了 422） | 择跑不可用 | 阶段二 §4.5 |
| B5 | §4.4「逐文件登记新增/变更/删除」 | apps/api | **removed 刻意收窄**：仅 `updateSnapshots='all'` + 未分片 + 本用例全部 expected 且确有产出项 三条件同时成立才可能登记 | 部分真实删除查不到（宁缺勿误报：每次运行全新工作区，「这次没生成」≠ 历史基线被删） | 保留 + 反例测试；口径见 `canProveBaselineRemoved` |
| B6 | §4.7 serial（原 P1） | contracts + automation + api | **部分提前到 P0**：`case.serial` → 编译 `mode:'serial'`，冲突（含用例级 `config.retries/workers/repeatEach`）→ 422 `SERIAL_CONFLICT`，非冲突强制 0/1/1 | 「语义引用链整体串行」与「连跑两次不重复建单」验收仍属阶段二 | 阶段二 §4.7 收尾 |

> B5 的口径已同步写进 `docs/api-contract.md` §6.1 与 `docs/OPTIMIZATION_PLAN.md` §4.16；B1/B2/B3 也已写进 `api-contract.md` §7，避免下游误以为「传了就生效」。

---

## 6. 评审遗留登记（不实现，交阶段二排期）

> 说明：四条整改任务（t19/t20/t21/t22/t23/t24）已覆盖四路评审的全部 **medium** 与大部分 low；下列为**未处理**的低危项，原文见各评审任务输出。

| 来源 | 编号 | 归属包 | 问题 | 影响 | 建议方向 |
|---|---|---|---|---|---|
| t7 契约层评审 | F1 | packages/contracts → apps/api | `case.locatorPolicy`/`structureBaseline` 可写但 api 完全不接（201 后静默无效） | 同 B1/B2 | 与阶段二 §4.14/§4.9 一起接线；接线前可先回 warning 或从写请求面移除 |
| t7 | F3 | packages/contracts | `RUN_OPTIONS_V3_DEFAULTS` 无生产消费者，`'none'` 字面量在 api 侧重复三处 | 常量漂移时无人报错 | 服务层改用该常量（与 `RUN_VALIDATE_DEFAULTS` 同口径） |
| t7 | F4 | apps/api | `errors.ts` 的探测式兜底已成死代码，测试复制同一探测 | 契约删码时静默退化 | 改编译期断言（`satisfies`/`Record` 完备性） |
| t7 | F7 | packages/contracts | run 请求/响应共用 `validate` schema，客户端传 `diagnostics` 被 api 静默丢弃 | 调用方误以为能预置诊断 | 拆请求/响应 schema，或对传入值回 warning |
| t8 编译/运行层评审 | F4 | packages/automation | 行号换算不校验 `location.file` 是否本次 spec | 指向别的文件时会被莫名减掉 preamble | 换算前比对 spec 路径 |
| t8 | F5 | packages/automation | `aria-failure` 判定用 `includes('/evidence/')`，与 `isEvidenceArtifact` 的 `startsWith('evidence/')` 口径不一致 | 根目录 `evidence/` 下文件分类不同 | 统一走 `isEvidenceArtifact` |
| t8 | F7 | packages/automation | 证据取第一次 attempt（先到先得），`retries>0` 时封进包的是最初失败现场 | 重试后看证据会误判「最终失败原因」 | 取最后一次失败 attempt，或两者都收 |
| t9 服务层评审 | F5 | apps/api | `resolveGate` 阻断 details 只有 `steps[N]`，套件多用例时定位不到用例 | 套件被拦时排障慢 | details 增 `cases[caseId].steps[N]` 维度 |
| t9 | F6 | apps/api | `PW_CASE_TIMEOUT_MS` 只对「完全不带 options」的请求生效 | 运维以为全局生效 | 取值时与契约默认合并而非只读契约默认 |
| t10 前端评审 | F4（残余） | apps/web | 产物分页提示与空态已修（t24），但**诊断/汇总仍基于已加载的 items**（>100 条时漏算） | 超量运行页内汇总偏小 | 后端提供汇总端点，或前端按 hasMore 标注「统计基于前 N 条」 |

---

## 7. 测试基础设施建议（不实现，供 CI 采纳）

1. **`packages/automation` 的 `cli.integration.test.ts` 在满载并发下会抖**：历史复现为 `open→snapshot`、`screenshot --filename` 两例子进程超时（单跑 9/9 绿、降载后全量绿）。建议：CI 中给该文件单独重试（retry 1–2）或降低并发（`--maxWorkers`），并与业务回归**分开统计成败**，避免把环境抖动记成回归。
2. **`apps/web` 的 `step-meta` 一致性测试**有 5s 超时，满载下同样会抖；处置同上（单独重试）。
3. **判定纪律（已在本次执行）**：全量单测出现上述两类失败时，先单跑该文件复验再定性，禁止直接判红或直接放过（本次全量一次通过，未触发）。
4. **`docs/verification/evidence/` 被纳入版本控制**：每跑一次 e2e 就产生 91 个受跟踪文件的 diff，工作树必脏。建议改为忽略目录（`.gitignore` 加 `docs/verification/evidence/`）或按 run 生成到 `docs/verification/evidence/<runId>/` 并在 CI 里作为 artifact 上传；短期内维持「跑完 `git restore`」的约定（本次已照做）。

---

## 8. 基线入库口径（重要）

- **框架不自动 commit、不改仓库**：`updateSnapshots` 非 `none` 时，确认（`confirm: true`）后只把快照写进**本次运行工作区**，并落 `audit_log`（`run.baseline-update` / `run.baseline-change`）与 `run_baseline_changes` 台账。
- 台账三态（以 t23 实现为准）：`added`（台账无上一版）· `updated`（sha256 变化）· `removed`（仅 all + 未分片 + 用例全部通过时可达）；**内容未变不落台账**（不是第四态）。
- 正确姿势：跑完 → `GET /api/v1/runs/{runId}/baseline-changes` 复核三态 → 认可后由人**自行提交**基线文件（防止「改基线蒙过缺陷」）。

---

## 9. 清理记录

| 项 | 处置 | 佐证 |
|---|---|---|
| e2e 运行数据 | 使用干净 DATA_DIR（`KEEP=<unset>`），跑完删除 `%TEMP%/pw-e2e-acceptance` | `ls -d /tmp/pw-* → 空` |
| e2e 证据产物 | `git restore -- docs/verification/evidence` | `git status --porcelain docs/verification/evidence → 0 行` |
| 单测 / e2e 日志 | 删除 `/tmp/pw-unit.log`、`/tmp/pw-e2e.log` | `ls -d /tmp/pw-* → 空` |
| e2e 报告目录 | 删除 `tests/e2e/test-results`（gitignore，按需重建） | 目录已不存在 |
| 临时脚本 / 临时目录 | 本轮未新增（无 `.tmp`、无 `*.log`、无 `*.bak`） | `git status --porcelain \| grep -E 'tmp\|log$\|bak\|~$' → NONE` |
| 工作树最终状态 | 79 项：apps/api 29、apps/web 17、automation 14、contracts 11、docs 7、README 1；`tests/e2e` **0** | `git status --porcelain \| wc -l` → **79**；**无 commit** |

---

## 10. 下一步：阶段二（P1）入口

阶段三（P2）**已取消**（2026-12-07 用户决定）；阶段二按序推进，入口小节：

| 顺序 | 小节 | 内容 | 前置 |
|---|---|---|---|
| 1 | §4.5 | 择跑：last-failed / grep / only-changed（契约尚未落，见 B4） | 无 |
| 2 | §4.6 | 分片汇总：blob + merge-reports（补齐 B3 的 `run.shards[]` 与合并编排） | §4.5 可并行 |
| 3 | §4.7 | serial 收尾：语义引用链整体串行 + 「连跑两次不重复建单」验收（B6 已提前落地门禁） | 无 |
| 4 | §4.8 | flaky 台账与门禁产品化（flakyRate / flakyBudget） | §4.6 |
| 5 | §4.9 | 事实基线 Fact Base（含 B2 `structureBaseline` 接线） | §4.5 |
| 6 | §4.10 | page.clock 动作族（5 个动作，parity 需重算动作面） | 无 |
| 7 | §4.14 | 定位策略 lint（含 B1 `locatorPolicy` 接线，与 §4.1 预检合并成「定位体检报告」） | §4.1 |

阶段二退出条件（plan §6）：增量回归时长 −60%；分片 run 单条展示；serial 零重复建单；healer 轮次中位数 ≤3。
