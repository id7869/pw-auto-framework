# pw-auto-framework 优化设计方案

> **输入 1（设计初衷）**：README/ARCHITECTURE —— NL-first 给普通用户；官方 @playwright/test 唯一承重；框架不内置 LLM；planner/generator/healer 交给外部 agent（claude/codex/deepseek 三入口）；框架负责存储/编译/执行/证据/回归，并守住 submit → accept → validate → run 的门禁。
> **输入 2（实测劣势）**：2026-12-04 / 12-07 两轮「资信开户」用例实测（37 步 Playwright 那轮止步第 6 步、healer 迭代 11 轮；ego lite 那轮把根因挖到附件配置层）。
> **输入 3（官方能力）**：@playwright/test@1.65.0 官方套件（github.com/microsoft/playwright）。
> **红线**：① 不把 LLM 塞进框架；② steps 永远声明式，不向用例暴露任意 JS；③ 新能力必须落到官方 API/配置；④ 不削弱现有门禁与 unsafe 三重闸门。

---

## 0. 结论先行

实测暴露的 6 类劣势，本质是三条「台阶没打通」：

1. **把「跑挂」当「失败」**：多命中/遮挡/等待不足这类**脚本侧问题**在 run 阶段才炸，且错误没被翻译 → 需要 **validate 期定位预检 + 失败分类器**。
2. **把「步骤结果」当「证据」**：存了 trace，却没有「失败现场自解释」的包（aria 快照、网络摘要、截图差异、建议动作）→ 需要 **证据包 Evidence Bundle**。
3. **把「全量」当「回归」**：shard 有了但没有 blob/merge 汇总，没有择跑（last-failed / grep / only-changed），没有 serial 保护与 flaky 台账 → 需要 **回归治理四件套**。

另有两条官方能力没接（当前只是 code-only，无结构化入口）：**页面时钟 page.clock**、**HAR 录制回放 routeFromHAR**；以及一条配置缺口：**expect 只暴露了 timeoutMs**，导致 toHaveScreenshot / toMatchAriaSnapshot 的容差与基线路径无法调。

---

## 1. 现状盘点（先确认「已有」，避免重复建设）

| 已有 | 事实来源 | 说明 |
|---|---|---|
| 官方覆盖率 100% | docs/CAPABILITY_PARITY.md | 475 官方成员全归类（v3 起 6 条 policy-excluded、46 条 runOption：`updateSnapshots` 已升级为受控 runOption） |
| 78 个结构化动作 | packages/contracts + skill action-catalog.md | 含 screenshot / elementScreenshot / ariaSnapshot / attach / pdf / apiRequest / route / unroute / emulateMedia / setOffline / storageSave / storageLoad / cookiesClear / dialogHandle / waitFor*；**P1 增** clockInstall / clockFastForward / clockRunFor / clockPauseAt / clockResume |
| 12 定位族 + 8 管道算子 | parity §4 | role/testId/label/placeholder/text/alt/title/css/xpath/frameLocator + nth/first/last/filter/and/or/child/frame |
| 断言 22 条（含 soft） | compiler/actionEmitters.ts:181 assertOf | expect 与 expect.soft 均支持 |
| 视觉/结构断言动作 | actionEmitters.ts:873 toHaveScreenshot、expectAriaSnapshot | **动作有，配置不可调**（见 §4.4） |
| 运行选项 | packages/contracts/src/run.ts | retries/workers/timeoutMs/trace/screenshot/video/headed/browser/failOnFlaky/authProfileId/shard/repeatEach/maxFailures/forbidOnly/globalTimeout/use/projects/expect(timeoutMs) |
| 回归资产 | apps/api/src/services/regression.ts | baseline + comparison + FailureCategory + 确定性归因（verdictBasis=computed） |
| 产物索引 | packages/automation/src/runner/artifacts.ts | trace/screenshot/video/json/stdout/stderr |

**结论**：动作面够全，短板集中在「跑之前的体检」「跑挂之后的解释」「跑完之后的治理」三段，外加两条官方能力没接。

---

## 2. 实测劣势 → 根因

| 编号 | 实测现象（证据） | 根因 | 归属 |
|---|---|---|---|
| **D1** | getByText(保存成功) 命中 5 个 toast → strict mode 假失败，业务其实成功 | 目标唯一性在 run 时才校验，validate 只校验 schema | 预检缺失 |
| **D2** | 失败只能看到 errorHash + 失败步骤，回答不了「是脚本错还是产品错」 | 错误未分类、无建议；证据只有 trace（要人打开看） | 解释层缺失 |
| **D3** | healer 迭代 11 轮才收敛，每轮重新探索同一页面 | 探索事实（snapshot/locator）不落盘、不复用 | 事实层缺失 |
| **D4** | 只有文本/属性断言好用；视觉、结构、网络契约、时间相关场景无处下手 | expect 配置仅 timeoutMs；page.clock、routeFromHAR 无结构化入口 | 官方能力未接 |
| **D5** | 只能全量跑；分片跑完没有统一报告；「开户→送审」这类流水线会被并行/重试重复建单 | 无择跑 / 无 blob 汇总 / 无 serial / 无 flaky 台账 | 治理层缺失 |
| **D6** | 想抓接口真值只能靠人工直连网关 | 无「受控取证」通道（不是要开 unsafe） | 证据采集缺失 |

---

## 3. 优化点总览

| # | 优化点 | 解决 | 官方依据 | 优先级 | 粗估 |
|---|---|---|---|---|---|
| 1 | Validate 期定位预检（消歧） | D1 | Locator.count()、browser_find、generate_locator | P0 | 3 人日 |
| 2 | 失败分类器 v2 + 建议器 | D2 | 官方 TestError（message/stack/snippet/location）+ JSON 报告 | P0 | 2 人日 |
| 3 | 证据包 Evidence Bundle | D2/D6 | testInfo.attach、trace、request fixture、ariaSnapshot | P0 | 4 人日 |
| 4 | expect 配置扩展 + 基线更新门禁 | D4 | testConfig.expect、snapshotPathTemplate、--update-snapshots | P0 | 3 人日 |
| 5 | 择跑：last-failed / grep / only-changed | D5 | --last-failed、--grep、--only-changed | P1 | 4 人日 |
| 6 | 分片汇总：blob + merge-reports | D5 | reporter=blob、playwright merge-reports | P1 | 3 人日 |
| 7 | serial 用例与零重试保护 | D5 | test.describe.configure({mode:serial}) | P1 | 2 人日 |
| 8 | flaky 台账与门禁产品化 | D5 | JSON 报告 status=flaky、failOnFlakyTests | P1 | 3 人日 |
| 9 | 事实基线 Fact Base（探索复用） | D3 | ariaSnapshot / toMatchAriaSnapshot、locator.count() | P1 | 6 人日 |
| 10 | page.clock 结构化动作族 | D4 | page.clock.install/fastForward/runFor/pauseAt/resume | P1 | 3 人日 |
| 11 | routeFromHAR 录制/回放/更新 | D4/D6 | page.routeFromHAR(path,{url,update,notFound}) | P2 | 4 人日 |
| 12 | 设备矩阵（devices 预设展开） | D5 | devices 预设 + projects | P2 | 2 人日 |
| 13 | assertEventually（受限 poll） | D4 | expect.poll / expect.toPass | P2 | 3 人日 |
| 14 | 组件级复现（CT，可选） | D3/D4 | @playwright/experimental-ct-* | P2 | 需前端配合 |
| 15 | 定位策略 lint（locatorPolicy） | D1 | 官方 Locator 推荐（role/testId 优先） | P1 | 2 人日 |

> **2026-12-07 决策（用户）**：阶段三 P2 不做。表中 P2 条目（§4.11 HAR、§4.12 设备矩阵、§4.13 assertEventually、§4.15 CT）仅作备查，**不排期、不实现**；对应小节保留原文以避免重复评估。
>
> **2026-12-08 阶段二收口**：P0（#1~#4）与 P1（#5~#10、#15）全部落地；P2（#11~#14）已取消。逐项状态见 §4.x 标题与 §4.17 结清记录，交付清单见 [p1-delivery.md](p1-delivery.md)。

---

## 4. 详细设计

### 4.1 【P0】Validate 期定位预检（消歧）· ✅ 已实现（阶段一）

**问题**：D1。多命中在 run 期间才炸，代价是「跑一轮 + healer 一轮」。

**设计**：validate 阶段增加可选步骤 resolve-check（默认开，可 validate.resolveCheck=false 关）：

1. 起一个 MCP 会话（headless，仅 browser_navigate / browser_find / browser_snapshot 白名单）；
2. 逐 step 静态展开定位器链，在目标页上下文求解 count；
3. 判定：count=1 PASS；count>1 → AMBIGUOUS_TARGET（附候选 ref 与建议管道：role 精确名 / filter / nth 收敛）；count=0 → TARGET_NOT_FOUND（附相似节点，提示文案/角色变化）；需前置步骤才能到达 → UNREACHED（不算失败，标「未验证」）；
4. 诊断写入 case.validation，与 NL_SUBMIT_INVALID 同级；validate 不通过 → 拒绝 run（保持门禁语义）。

**契约变更**：

    validate?: { resolveCheck?: boolean }   // 默认 true
    diagnostics?: Array<{ stepIndex: number; stepOrigin: number; kind: 'AMBIGUOUS_TARGET' | 'TARGET_NOT_FOUND' | 'UNREACHED'; candidates?: Array<{ locator: string; count: number; ref?: string }>; suggestion?: string }>

**验收**：回放本轮——getByText(保存成功) 这类断言在 validate 阶段即报 AMBIGUOUS_TARGET，不再进入 run。

**风险**：多一步 MCP 建连（+3~8s）。仅对「含断言且目标可静态解析」的 steps 执行。

---

### 4.2 【P0】失败分类器 v2 + 建议器 · ✅ 已实现（阶段一）

**设计**：纯规则分类器（无 LLM、可单测），输入官方 error 文本，输出类别 + 建议：

| 类别 | 特征串 | 建议动作 |
|---|---|---|
| STRICT_MODE_VIOLATION | strict mode violation / resolved to N elements | 回 §4.1，给消歧管道 |
| ACTIONABILITY_INTERCEPTED | intercepts pointer events / element is not visible | 检查遮罩与弹窗（本项目「版本更新提示」即典型） |
| TIMEOUT_WAIT | Timeout N ms exceeded / waiting for | 换等待条件，补 assertEventually |
| NET_ERROR | net::ERR_ / ECONNREFUSED / 502 / 504 | 查网关与代理；用 route 打桩或 routeFromHAR 固化 |
| ASSERTION_MISMATCH | expect(received).toHaveText 等 | 看 diff，判断「文案变了」还是「数据变了」 |
| NAVIGATION | navigation interrupted / frame was detached | 加 waitForURL / waitForLoadState |
| AUTH | 401 / 403 / AUTH_PROFILE_EXPIRED | 走 AUTH 修复流程 |

**接口**：GET /api/v1/runs/{runId}/items 每项增 diagnosis{ category, evidence[], recommendations[] }。

**验收**：失败项 100% 有 category；≥80% 有可执行建议；与人工判断一致率 ≥90%（用本轮 6 个真实缺陷 + 历史 run 做标注集）。

**刻意不做**：不引入 LLM 归因，保持确定性可测；attribution 仍标 verdictBasis=computed。

---

### 4.3 【P0】证据包 Evidence Bundle（受控取证，不开 unsafe）· ✅ 已实现（阶段一）

**设计**：在 specCompiler 生成的规格里注入**框架自带 fixture**（test.extend，不是用户代码）：

    const test = base.extend({
      evidence: [async ({ page }, use, testInfo) => {
        const consoleBuf: string[] = [];
        const netBuf: Array<{url: string, status?: number}> = [];
        page.on('console', m => consoleBuf.push(m.type() + ': ' + m.text()));
        page.on('response', r => netBuf.push({ url: r.url(), status: r.status() }));
        await use({ consoleBuf, netBuf });
        if (testInfo.status !== testInfo.expectedStatus) {
          await testInfo.attach('aria', { body: await page.ariaSnapshot(), contentType: 'text/yaml' });
          await testInfo.attach('console', { body: consoleBuf.join('\n'), contentType: 'text/plain' });
          await testInfo.attach('network', { body: JSON.stringify(netBuf, null, 2), contentType: 'application/json' });
        }
      }, { auto: true }],
    });

新增 artifact kind：evidence-bundle（evidence.zip：aria + console + network + 失败截图 + trace 直链），run 详情页直接可见。

**受控取证动作**（补 D6，不破红线）：apiRequest 已有（官方 request fixture，携带 storageState），文档补一档「对账用法」——用同一登录态直连网关校验业务真值（本项目：attach/byIds、configMenuByTenant），断言 status 与 json。**这是 ego 的优势，但用官方能力就能在声明式动作里完成。**

**明确不做**：page.evaluate 的结构化入口（保持 code 模式 + 留痕）。

---

### 4.4 【P0】expect 配置扩展 + 基线更新门禁 · ✅ 已实现（阶段一）

**问题**：runOptionsSchema.expect 只有 { timeoutMs } 且 .strict()，toHaveScreenshot 的 maxDiffPixels / threshold / animations / mask 与 snapshotPathTemplate 都调不了 → 视觉断言实际不可用。

**设计**：

    expect: z.object({
      timeoutMs: z.number().int().min(100).max(120000).optional(),
      toHaveScreenshot: z.object({
        maxDiffPixels: z.number().int().min(0).optional(),
        maxDiffPixelRatio: z.number().min(0).max(1).optional(),
        threshold: z.number().min(0).max(1).optional(),
        animations: z.enum(['disabled','allow']).optional(),
        caret: z.enum(['hide','initial']).optional(),
        scale: z.enum(['css','device']).optional(),
        stylePath: z.string().optional(),
      }).strict().optional(),
      toMatchAriaSnapshot: z.object({ timeoutMs: z.number().int().optional() }).strict().optional(),
    }).strict().optional()
    snapshotPathTemplate?: string   // 缺省用官方默认
    updateSnapshots?: 'none' | 'missing' | 'all'   // 缺省 none

**基线更新门禁**（关键）：updateSnapshots 非 none 时必须带 confirm + 写审计（audit_log），且只在 accept 之后允许；产生 baseline-change 事件，UI 显示「本次新增/变更基线 N 个」需人工确认入库，防止「改基线蒙过缺陷」。

**实施口径（以代码为准，t7 评审 F2/F5 修正后）**：本门禁**只校验 confirm** —— `apps/api/src/services/baseline-gate.ts:122-130` 的 `assertSnapshotUpdateConfirmed`，非 `none` 且未确认 → `428 CONFIRM_REQUIRED`，且校验发生在 `RunService.create` 最前面（不落库、不建工作区）。上文「只在 accept 之后允许」**不是本门禁的独立前置**，由既有 NL 门禁承担：`apps/api/src/services/runs.ts` 的 `assertNlGate` → `apps/api/src/services/nl.ts` 的 `gateNl`（draft/generating/invalid → `422 NL_NOT_GENERATED`；stale → `409 NL_STALE`，`allowStaleNl` 可放行；无 NL 的用例放行）。两处各判一次必然漂移，所以这里不重复；也不放宽它的结论。确认后的留痕 = `run.baseline-update` / `run.baseline-change` 审计 + `run_baseline_changes` 台账（三态语义见 §4.16 与 [api-contract.md](api-contract.md)）。

**验收**：含 expectAriaSnapshot + toHaveScreenshot 的用例连跑三遍无 flaky，基线变更可追。

---

### 4.5 【P1】择跑：last-failed / grep / only-changed · ✅ 已实现（阶段二，changed 语义以 §4.17 为准）

**设计**：

    selection?: { mode: 'all' | 'lastFailed' | 'grep' | 'changed'; grep?: string; since?: string }

- lastFailed：框架自持（SQLite 已有 run_item 结果），不依赖官方 last-run 缓存文件（跨机器易失效）；实现为「编译期只生成上次失败用例的 spec」。
- changed：调官方 --only-changed（要求规格目录在 git 仓库内）；不在仓库内 → 422 NOT_A_GIT_WORKTREE，退回 lastFailed。
- 报告显式标注 selection，避免「跑了一半就以为全绿」。

**验收**：37 步用例集单次回归时长下降 ≥60%（3 次中位数）。

> **实现偏差（t27 落定，以此为准）**：
> - **lastFailed 框架自持**：读框架 SQLite 的 `run_items.outcome='unexpected'`（同目标最近一次终态运行），**不读官方 last-run 缓存**（那份缓存跨机器/跨工作区即失效）；失败项带行号时做行级子集。
> - **grep 只在 api 侧过滤**（用例名 + tags）：本框架逐用例调引擎，官方 `--grep` 只匹配测试标题，透传给引擎会二次过滤（tag-only 命中或带锚点表达式 → 0 项 → ENGINE_ERROR）。`run.options.selection` 仍留档。
> - **changed 改为框架级语义**，不再调官方 `--only-changed`：判据是「**用例执行相关快照**的 sha256」（mode/steps/code/tags/config/dataset/semantics/structureBaseline，**刻意不含 name**）与**同目标最近一次终态运行**比较。**粒度是用例，不是文件；不依赖 git；不支持 since（显式传 422）**。
> - 边界全部显式：无基准运行 / 全部快照一致 / grep 命中 0 个 → 一律 `422 VALIDATION_FAILED` + 可读理由，**空子集绝不静默降级成全量**。

---

### 4.6 【P1】分片汇总：blob + merge-reports · ✅ 已实现（阶段二）

**问题**：shard 已支持，但每个分片各出一份 report.json，没有官方合并，UI 看到 N 条互不相关的 run。

**设计**：分片 run 时 reporter 组合 [json, blob]；run 记录增 shards[{current,total,blobPath,status}]；全部分片结束后调 merge-reports 生成统一 HTML（artifact: merged-html-report）；某分片崩时仍可只合并成功 blob，标 mergedPartial=true。

**验收**：shard=1/4…4/4 跑完，UI 单条 run 展示统一 HTML + 统一逐行结果。

---

### 4.7 【P1】serial 用例与零重试保护 · ✅ 已实现（阶段二：语义引用链整体串行已接）

**问题**：业务流水线（新增单据→附件→送审→BPM 审批）并行会互踩、重试会重复建单（本项目就留了一张临时单）。

**设计**：case.serial 默认 false → 编译成 test.describe.configure({ mode: 'serial' })；serial=true 时强制 retries=0 / workers=1 / repeatEach=1，冲突报 422 SERIAL_CONFLICT；语义引用链里有 serial 时整条链串行。

**验收**：serial 用例连跑两次不产生重复单据（用 apiRequest 断言「该客户单据数 = 1」）。

---

### 4.8 【P1】flaky 台账与门禁产品化 · ✅ 已实现（阶段二）

**设计**：新增 flakyRate 指标（按 case / 按 step）；报告增「Flaky 榜」（近 N 次 run 中 flaky 过的用例、首次 flaky 时间、关联 errorHash）；failOnFlaky 默认 false 保持兼容，新增 flakyBudget（如允许 ≤2%，且同一用例不允许连续 2 次 flaky）。

**验收**：把「vxe 首屏不渲染」这类不确定性显式化，不再伪装成稳定通过。

---

### 4.9 【P1】事实基线 Fact Base（压 healer 轮次） · ✅ 已实现（阶段二）

**设计**：探索阶段产出 FactRecord{ systemId, url, ariaSnapshot, keyLocators[], domSignature, capturedAt } 落盘；生成器优先复用；过期判定为 domSignature 变化或 TTL(7d) 超时；run 期可选 structureBaseline=true 生成 toMatchAriaSnapshot（结构回归，比文本稳）；失败时若 domSignature 变了则提示「页面结构变化，需重新探索」而不是无脑 heal 定位。

**验收**：同类用例 healer 轮次 11 → ≤3；探索时长下降 ≥50%。

---

### 4.10 【P1】page.clock 动作族 · ✅ 已实现（阶段二）

**设计**：新增 clockInstall / clockFastForward / clockRunFor / clockPauseAt / clockResume 五个动作（setFixedTime 并入 clockInstall 的 fixed 参数）。参数只接受 ISO 时间或毫秒，**不接受函数**。

**验收**：可把系统时间推到 2027-01-01 验证「资信额度到期」（本项目恰好有天数/日期字段）。

---

### 4.11 【P2】routeFromHAR 录制/回放/更新 · ✖ 已取消（阶段三不做）

**设计**：动作 harRoute({ harPath, urlGlob, mode: 'replay' | 'record' | 'update' }) + harUnroute；record/update 需 PW_ENABLE_UNSAFE_TOOLS=1 + confirm（会覆盖文件），replay 默认允许；产物 artifact: har-<name> 并与 system 绑定，作为环境契约基线。

**验收**：断网环境下用 HAR 回放跑通一条依赖外部接口的用例。

---

### 4.12 【P2】设备矩阵（devices 预设展开） · ✖ 已取消（阶段三不做）

**设计**：projects[i].device?: string（预设名）→ **服务端解析**成显式 use 键（viewport / deviceScaleFactor / isMobile / hasTouch / userAgent）再写进配置，保持「配置确定、无代码拼接」。

**验收**：一条用例三项目跑（Desktop Chrome / Pixel 7 / iPhone 15），报告按项目分组。

---

### 4.13 【P2】assertEventually（受限 poll） · ✖ 已取消（阶段三不做）

**设计**：只开放可声明化子集 { action:'assertEventually', target, assertion:{kind:'text'|'value'|'count'|'visible'}, expected, timeoutMs }，编译成官方自带重试的 toHaveText 或 expect.poll(async () => locator.count())；**不接受任意回调**。

**验收**：异步列表刷新（本项目「共 0 条 → 共 N 条」）可稳定断言。

---

### 4.14 【P1】定位策略 lint（locatorPolicy） · ✅ 已实现（阶段二）

**设计**：validate 期静态检查，策略可配 maxNthChain（默认 2）、forbidBareText（默认 false）、preferTestId（默认 true，仅 warning）、maxCssDepth（默认 4）；输出 warning 不阻断，与 4.1 的 AMBIGUOUS_TARGET 一起形成「定位体检报告」。

---

### 4.15 【P2，可选】组件级复现（Playwright CT） · ✖ 已取消（阶段三不做）

**设计**：新增「复现用例」类型（不进主回归）：给定前端工程路径 + 组件 + 场景，用 @playwright/experimental-ct-* 跑最小复现，产出截图/trace 给开发。需前端工程接入，标注实验性、单独开关。

---

### 4.16 偏差记录（阶段一收口，2026-12-07）

> **2026-12-08 更新**：本节 B1~B6 已全部结清，逐项结清记录见 §4.17。本节保留原文，用于追溯「当时为什么这样登记」。

> 纪律：偏差只登记、不偷偷实现。凡「字段已落但实现未接」的项，api 一律**静默忽略**（不报错、不伪造效果），避免把未实现能力伪装成已生效。

| # | 偏差 | 归属包 | 现状 | 影响 | 处置 |
|---|---|---|---|---|---|
| B1 | `case.locatorPolicy`（§4.14 定位策略 lint） | packages/contracts → apps/api | **字段已落、实现待 P1、api 当前静默忽略**：契约 `caseLocatorPolicySchema` / `resolveCaseLocatorPolicy` 与单测齐备；`apps/api` 收到该字段既不落库也不产 lint warning | validate 不会给出 nth 链长 / CSS 深度类提示；调用方传了会以为生效 | 阶段二 §4.14 落地；在此之前仅作前向兼容预留 |
| B2 | `case.structureBaseline`（§4.9 事实基线） | packages/contracts → apps/api | 同上：**字段已落、实现待 P1、api 当前静默忽略** | 打开它不会生成 `toMatchAriaSnapshot` 结构基线，也不会做 domSignature 变化提示 | 阶段二 §4.9 落地 |
| B3 | `run.shards[]` / `run.mergedPartial`（§4.6） | packages/contracts → apps/api | 契约已声明（v3 增量），**api 未填充**（分片记录与合并编排未接）；automation 侧已按分片发射 blob、已能识别 `merged-html-report` 产物 | 分片 run 在 UI 仍是 N 条互不相关的 run；没有统一 report | 阶段二 §4.6 收尾（merge-reports 编排） |
| B4 | `runOptions.selection`（§4.5 择跑） | packages/contracts | **未落契约**（`runOptionsSchema` 仍 `.strict()`，传 `selection` 会被拒 → 422） | 择跑不可用 | 阶段二 §4.5 |
| B5 | §4.4「逐文件登记新增/变更/删除」 | apps/api | **removed 刻意收窄**：仅当 ①`updateSnapshots='all'` ②未分片 ③本用例本次全部 expected 且确有产出项 三者同时成立才可能登记 removed；其余情形一律不记（每次运行都是全新工作区，「这次没生成」≠「历史基线被删」） | 台账不会把「这次没生成」误报成删除；代价是部分真实删除查不到 | 保留（宁缺勿误报），有反例测试；口径见 `canProveBaselineRemoved` 注释 |
| B6 | §4.7 serial（原 P1） | packages/contracts + packages/automation + apps/api | **部分提前到 P0**：`case.serial`（顶层与 `config.serial` 逻辑或）→ 编译 `mode:'serial'`；跨级冲突（含用例级 `config.retries/workers/repeatEach`）→ `422 SERIAL_CONFLICT`；非冲突时强制 0/1/1 | 「语义引用链整体串行」与「连跑两次不重复建单」的验收仍属阶段二 | 阶段二 §4.7 收尾 |

---

## 4.17 阶段二结清记录（2026-12-08）

### 4.17.1 阶段一遗留偏差的结清

| # | 阶段一偏差 | 结清情况 | 落点（以实现为准） |
|---|---|---|---|
| B1 | `case.locatorPolicy` 契约已落、api 未接 | ✅ **已接** | `apps/api/src/services/locator-lint.ts`（4 条纯静态规则：maxNthChain / maxCssDepth / preferTestId / forbidBareText）+ 档位 `runOptions.validate.locatorLint` = off/warn/error（缺省 warn）；只报告、不改写 steps |
| B2 | `case.structureBaseline` 契约已落、api 未接 | ✅ **已接** | `apps/api/src/services/facts.ts` + `services/runs.ts`：只消费**存在且未过期**的事实生成结构基线；取不到时把**可读理由**写进运行诊断（不静默跳过） |
| B3 | `run.shards[]` / `mergedPartial` 契约已声明、api 未填充 | ✅ **已接** | `apps/api/src/services/shard-merge.ts`：api 层切分片、批收口后**同步**合并；缺分片/合并失败**只标 mergedPartial 不改判**；失败与跳过都清理本次输出目录 |
| B4 | `runOptions.selection` 未落契约 | ✅ **已落契约并实现** | `packages/contracts/src/run.ts` 的 `selectionSchema`；`apps/api/src/services/selection.ts`。**changed 语义已替换为框架级用例快照比较**（见 §4.5 实现偏差与 api-contract §10.2） |
| B5 | §4.4 removed 刻意收窄 | **保留（设计选择）** | 「这次没生成」≠「历史基线被删」；口径见 api-contract §6.1 与 `canProveBaselineRemoved` 注释 |
| B6 | serial 部分提前到 P0 | ✅ **结清** | 语义引用链**整体串行**（`packages/automation` serial-chain）+ 编译期仍报 `SEMANTIC_CYCLE` + `422 SERIAL_CONFLICT` + 非冲突强制 0/1/1 |

### 4.17.2 阶段二新增的偏差登记（不隐瞒）

| # | 偏差 | 现状 | 处置 |
|---|---|---|---|
| N1 | `NOT_A_GIT_WORKTREE`（§4.5 原设计） | 错误码与文案保留，**api 已无构造点**（changed 改框架级语义后不再需要） | 保留备用（批模式恢复官方 git 语义时用）；契约与测试仍锁定 58 项计数 |
| N2 | Fact Base 的 `FactView` / `PutFactResult` | **api-local 形状**，未进 packages/contracts | 登记为后续项（p1-delivery 遗留项 L1） |
| N3 | `superseded.reason = CONTENT_CHANGED` | **api-local 取值**（与 DOM_SIGNATURE_CHANGED 并列） | 前端按取值分支；后续随 N2 一并入契约 |
| N4 | `elementScreenshot.fullPage` 声明但忽略 | 传了不生效，与「传了不生效就拒」纪律不一致 | 登记待统一（L2） |
| N5 | `screenshot.target` 被忽略 | 截图整页，不按 target 裁剪 | 同 L2 |
| N6 | `apps/web/src/lib/steps.ts` 独立校验一份 | 与 contracts 动作白名单并行，存在漂移风险 | 登记待收敛（L3） |

### 4.17.3 阶段二退出条件的实际达成

| 退出条件 | 达成情况 | 证据 / 缺口 |
|---|---|---|
| 增量回归时长 −60% | **框架能力达成**（择跑四模式 + 边界 422） | 时长指标需 37 步业务用例集真跑度量，本轮未实测（未覆盖项 1） |
| 分片 run 单条展示 | ✅ 达成 | `run.shards[]` + `mergedPartial` + `merged-html-report` 产物；缺分片/合并失败不改判 |
| serial 零重复建单 | **框架能力达成**（链继承串行 + 强制 0/1/1 + 422 冲突） | 「该客户单据数 = 1」需真实业务试点验证（未覆盖项 1） |
| healer 轮次中位数 ≤3 | **复用入口已就绪**（Fact Base + structureBaseline） | 11 → ≤3 需真实业务试点度量（未覆盖项 1） |

### 4.17.4 本轮未覆盖（如实登记）

1. **业务度量三项**（回归时长 −60% / healer 轮次 ≤3 / 单据数 = 1）：需要真实被测系统 + 37 步业务用例集，P1 交付的是**能力与自动化证据**，不是业务试点结论。
2. **真机 4 分片批的 merged-html-report 端到端**：合并链路用「真实坏 zip 触发官方 CLI 失败」的集成用例 + 单测覆盖，未跑真实 4 分片全链路。
3. **跨平台**：仍为 Windows-only 验证环境。
4. **前端 UI 目视验收**：只有自动化渲染测试（组件级断言），未做人工目视。

---

## 5. 契约变更清单（contracts v3 草案）

| 层 | 变更 | 兼容性 |
|---|---|---|
| runOptionsSchema | 增 selection、updateSnapshots、snapshotPathTemplate；扩 expect | 新增可选键（当前 .strict()，需先加键才允许传入） |
| caseSchema | 增 serial、locatorPolicy、structureBaseline | 可选 |
| projects[i] | 增 device?: string | 可选 |
| STEP_ACTIONS | 增 clockInstall/clockFastForward/clockRunFor/clockPauseAt/clockResume、harRoute/harUnroute、assertEventually | 动作表新增，parity 报表需重算 |
| artifacts | 增 kind：evidence-bundle、merged-html-report、har、aria-failure | 只增不改 |
| run/item | 增 diagnosis{category,evidence,recommendations}、run.shards[]、mergedPartial | 只增不改 |
| validate | 增 resolveCheck 与 diagnostics[] | 默认开，可参数回退 |

> parity 门禁提醒：新增动作必须同步 packages/contracts/src/parity.ts 显式映射，否则 --check 会以退出码 1 拦住（这是好事）。

**P1 落地情况**：上表除 `projects[i].device`（§4.12）与 `harRoute/harUnroute/assertEventually`（§4.11/§4.13）随阶段三取消而不实现外，**其余全部已实现**；`STEP_ACTIONS` 动作面 73 → **78**（时钟五动作），parity 覆盖率仍 **100.00%**（475 成员）。

---

## 6. 路线图

**阶段一（P0，约 2 周，可独立发布 v0.2）**：4.1 定位预检 → 4.2 分类器 → 4.3 证据包 → 4.4 expect 扩展与基线段门禁。
退出条件：validate 能拦下多命中；失败项 100% 有分类与建议；失败 run 自动产出 evidence.zip；视觉/aria 断言可调容差且基线变更有审计。

**实施状态（2026-12-07 收口；逐文件交付清单见 [docs/p0-delivery.md](p0-delivery.md)，验证取证见 [docs/verification/p0-verification.md](verification/p0-verification.md)）**：

| 子项 | 状态 | 落地位置（实现） | 口径要点 |
|---|---|---|---|
| §4.1 定位预检 | ✅ 已实现 | `apps/api/src/services/resolve-check.ts` / `resolve-probe-playwright.ts` / `resolve-cache.ts`；`packages/contracts/src/validate.ts` | AMBIGUOUS_TARGET / TARGET_NOT_FOUND 阻断 run（422）；UNREACHED 只标「未验证」不阻断；探针不可用只回 `RESOLVE_CHECK_UNAVAILABLE` 警告；`?resolveCheck=false` 可回退 |
| §4.2 分类器 v2 | ✅ 已实现 | `apps/api/src/diagnosis.ts`；契约 `DIAGNOSIS_CATEGORIES` + `runItem.diagnosis` | 7 类规则 + UNKNOWN 兜底（不硬塞）；纯规则无 LLM；归因仍 `verdictBasis=computed` |
| §4.3 证据包 | ✅ 已实现 | `packages/automation/src/compiler/evidenceFixture.ts` + `runner/evidence.ts`；artifact kind `evidence-bundle` / `aria-failure` | 仅失败用例产出 `evidence.zip`（aria/console/network/manifest）；成功用例零证据产物；未开 page.evaluate |
| §4.4 expect + 基线门禁 | ✅ 已实现 | `packages/contracts/src/case.ts`（`caseExpectConfigSchema` / toHaveScreenshot / toMatchAriaSnapshot）+ `run.ts`（`updateSnapshots` / `snapshotPathTemplate`）；`apps/api/src/services/baseline-gate.ts` + `repositories/baseline-changes.ts` | 非 none 未 confirm → 428（不落库不建工作区）；台账三态 added/updated/removed；内容未变不落台账；removed 可达条件见 §4.16 B5 |
| §4.14 locatorPolicy | ⚠️ 仅落契约 | `packages/contracts/src/case.ts` | api 未接、静默忽略 → §4.16 B1 |
| §4.9 structureBaseline | ⚠️ 仅落契约 | `packages/contracts/src/case.ts` | api 未接、静默忽略 → §4.16 B2 |
| §4.7 serial（原 P1） | ✅ 部分提前落地 | contracts `resolveCaseSerial` + automation 编译 + api `SERIAL_CONFLICT` | 冲突 422、非冲突强制 0/1/1；其余验收属阶段二 → §4.16 B6 |

阶段一退出条件复核（全部满足）：多命中在 validate 即被拦（AMBIGUOUS_TARGET 阻断 run）；失败项 100% 带 category（规则 + UNKNOWN 兜底）；失败 run 自动产出 evidence.zip；expect 容差与 snapshotPathTemplate 可调、基线变更走 confirm + 审计 + 台账。



**阶段二（P1，约 4 周）**：4.5 择跑 → 4.6 blob/merge → 4.7 serial → 4.8 flaky 台账 → 4.9 Fact Base → 4.10 clock → 4.14 locator lint。
退出条件：增量回归时长 −60%；分片 run 单条展示；serial 零重复建单；healer 轮次中位数 ≤3。

**实施状态（2026-12-08 收口；逐文件交付清单见 [docs/p1-delivery.md](p1-delivery.md)，验证取证见 [docs/verification/p1-verification.md](verification/p1-verification.md)）**：

| 子项 | 状态 | 落地位置（实现） | 口径要点 |
|---|---|---|---|
| §4.5 择跑 | ✅ 已实现 | contracts `selectionSchema`；api `services/selection.ts` | lastFailed 框架自持；grep 只在 api 侧过滤；**changed = 用例快照比较**（不依赖 git、无 since）；空子集一律 422 |
| §4.6 分片汇总 | ✅ 已实现 | api `services/shard-merge.ts`；automation `runner/mergeReports.ts` | api 层切成员、逐调用不传官方 shard；批收口同步合并；失败只标 partial；失败/跳过清理输出目录；outDir 只清自有/空目录 |
| §4.7 serial | ✅ 已实现 | contracts `resolveCaseSerial`；automation serial-chain；api `SERIAL_CONFLICT` | 语义引用链整体串行；编译期环仍报 `SEMANTIC_CYCLE`；冲突 422、非冲突强制 0/1/1 |
| §4.8 flaky 台账与预算 | ✅ 已实现 | api `services/flaky.ts` + `repositories/flaky.ts`；`GET /runs/{id}/flaky-summary`、`GET /cases/{id}/flaky-history` | forbidRepeat = **同一用例上次出现也 flaky**；summary 与门禁**同源**；率分母按 decide 项数 |
| §4.9 Fact Base | ✅ 已实现 | api `services/facts.ts`、`repositories/facts.ts`；contracts `structureBaseline` | TTL 7d + domSignature 双依据；capturedAt 拒未来 >5min；DOM_SIGNATURE_CHANGED / CONTENT_CHANGED 都进 history；同内容重写不产生历史 |
| §4.10 clock 动作族 | ✅ 已实现 | contracts 五动作 + automation actionEmitters | 只收 ISO/毫秒、**不收函数**；日期真实性含闰年校验；每动作只收自己字段（否则 `INVALID_STEP`） |
| §4.14 定位 lint | ✅ 已实现 | api `services/locator-lint.ts`；contracts `locatorPolicy` + `validate.locatorLint` | 4 条静态规则、档位 off/warn/error（缺省 warn）；只报告不改写；位置优先 NL 行号 |

**阶段二退出条件复核**：择跑四模式落地（业务时长指标待试点实测，见 §4.17.3）；分片 run 单条展示已接（shards + merged-html-report）；serial 链继承已接（业务「单据数=1」待试点）；healer 轮次靠 Fact Base 提供复用入口（度量待试点）。

**阶段三（P2）**：**不做**（2026-12-07 用户决定取消）。涉及 4.11 HAR、4.12 设备矩阵、4.13 assertEventually、4.15 CT；相关小节保留为「已评估、不在计划内」，后续如需启用须重新评估并单独审批。

---

## 7. 验收指标

| 指标 | 现状（P0 起点实测） | 目标 | 阶段二实测（2026-12-08） |
|---|---|---|---|
| 多命中/遮挡导致的假失败 | 出现（保存成功 ×5） | 0（validate 拦截） | ✅ P0 已达成（AMBIGUOUS_TARGET / TARGET_NOT_FOUND 在 run 创建即 422）；P1 未回归 |
| 失败归因可解释率 | 低（只有 errorHash） | ≥95% 有 category，≥80% 有建议 | ✅ P0 已达成（失败项 100% 带 category，8 类含 UNKNOWN 兜底 + recommendations） |
| healer 迭代轮次 | 11 轮 | ≤3 轮 | ⏳ **未实测**：Fact Base + structureBaseline 复用入口已落地，度量需真实业务试点（§4.17.3） |
| 失败现场自解释（不打开 trace 即可判断） | 否 | 是（evidence bundle） | ✅ P0 已达成（失败用例产出 evidence.zip + aria-failure） |
| 全量回归时长 | 基线 1.0 | ≤0.4（择跑） | ⏳ **未实测**：择跑四模式与边界均已落地，时长需 37 步业务用例集度量（§4.17.3） |
| 视觉/结构断言可用性 | 动作有、配置不可调 | 可调 + 基线审计 | ✅ P0 已达成（expect 容差全套 + confirm/审计/台账） |
| 业务流水线重复建单 | 会发生（重试/并行） | 0（serial 保护） | ✅ P1 能力达成（链继承串行 + 422 冲突 + 强制 0/1/1）；「单据数=1」待业务试点 |

---

## 8. 与设计初衷的一致性核对

| 红线 | 是否触碰 | 说明 |
|---|---|---|
| 不内置 LLM | 未触碰 | 分类器/建议器/预检全是确定性规则 |
| steps 保持声明式 | 未触碰 | 新增能力都是参数化动作；fixture 由框架提供 |
| 官方唯一承重 | 未触碰 | clock / HAR / blob / merge / expect / serial / devices 全为官方 API、配置或 CLI |
| 门禁不削弱 | 更强 | validate 增 resolve-check；基线更新加 confirm + 审计 |
| 安全不开口子 | 未触碰 | 仍禁 evaluate/坐标；HAR 写入需 unsafe 开关 + confirm；取证走 request / attach / aria |

---

## 9. 明确不做（控制范围）

1. 不做任意 page.evaluate 结构化动作（等于给用例开后门）；需要时走 mode:code 并留痕。
2. 不做 LLM 自动改 steps 的黑盒修复——healer 仍是外部 agent + accept 门禁。
3. 不做自研截图 diff 引擎——用官方 toHaveScreenshot 与其 diff 产物。
4. 不做跨机器 blob 缓存共享（先单机）。
5. 不做组件测试的默认开启（实验性、需前端配合）。

---

## 10. 风险与回滚

| 风险 | 影响 | 回滚 |
|---|---|---|
| resolve-check 增加 validate 时延 | 每用例 +3~8s | 开关 validate.resolveCheck=false；仅对有断言用例启用 |
| 证据包增大产物体积 | 磁盘 | 只对失败用例产出；evidence.zip 保留 N 天 |
| expect schema 放宽引入非法键 | 配置错误 | schema 保持 .strict()，新增键必须显式声明 |
| 分片合并失败 | 报告缺失 | mergedPartial 标记 + 保留各分片 json |
| serial 限制过严 | 无法并行 | 默认 false 按需开；冲突报 422 而非静默降级 |
| 基线更新被滥用 | 蒙过缺陷 | confirm + 审计 + UI 显式确认 |

---

## 附：本轮实测 → 方案映射

| 实测现象 | 对应优化点 |
|---|---|
| 保存成功 命中 5 个 toast → strict 假失败 | 4.1 定位预检、4.2 STRICT_MODE_VIOLATION |
| 程序已发布新版本 模态拦截点击 | 4.2 ACTIONABILITY_INTERCEPTED、4.3 证据包（失败截图 + aria） |
| 列表「共 0 条」但接口有数据（vxe 首屏不渲染） | 4.9 结构基线、4.8 flaky 台账显式化 |
| 送审 500 需要判断缺哪类附件 | 4.3 apiRequest 对账（读 attach/byIds、configMenuByTenant） |
| healer 11 轮 | 4.9 Fact Base、4.14 locator lint |
| 全量回归慢 | 4.5 择跑、4.6 分片汇总 |
| 开户→附件→送审 重试会重复建单 | 4.7 serial + 零重试 |
| 日期/额度到期类场景无法构造 | 4.10 page.clock |
| 外部接口不稳定导致偶发失败 | 4.11 HAR 回放 |
