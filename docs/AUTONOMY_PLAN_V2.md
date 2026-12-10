# pw-auto-framework 自主回归强化方案 v2（终稿 · 暂不实施）

> **定位**：把「自动化回归」从「能跑 + 能看」升级为「无人值守下能自己判定、自己升级、自己定级」。
> **输入**：Playwright 官方套件能力（原则层）、2026-12-07/08「资信开户」三轮真机实测（失败案例）、P0/P1 已交付能力现状（代码层）、以及本轮新发现的**对齐口径失真**（案例 E）。
> **状态**：**终稿，本轮不实施**。每条给出文件落点、契约形状、验收口径，可直接排期。

---

## 0. 一页结论

实测暴露的不是工具能力不足，而是**两条链同时断了**：

1. **判据链**：框架能采证据、能分类官方错误、能 heal、能降级 code，但**没有规则决定「何时必须换通道」**，也**没有门槛决定「什么证据才配下产品结论」**。
2. **对齐链**：对官方能力的「100% 对齐」实际算的是**归类率**（每个成员有唯一归属），不是**可声明化覆盖率**（能否用 steps 编译出来）。于是 `page.mouse.click(x,y)` 被映射成 `locator.click({button:'right'})`、`Mouse.down/up` 被映射成 MCP 工具——二者都算「已覆盖」，但用例里根本写不出来。

优化 = **7 个基元（N0–N6）+ 1 个控制器（C1）+ 4 道门禁 + 1 条指标纪律**：

| 编号 | 新增/强化 | 解决的实测问题 |
|---|---|---|
| **N0 对齐口径与等价性** | `equivalence` 字段 + 双指标（归类率 / 可声明化覆盖率）+ 邻域 lint | **100% 覆盖却没有坐标点击**（案例 E） |
| **N1 归因两维** | 官方错误 7 类（已有）+ 归因 6 维（通道/时序/数据/环境/产品/未知） | 6 次 run 全判 TIMEOUT_WAIT，没人发现是「事件没触发检索」 |
| **N2 通道矩阵探针** | 4 通道 × 2 输入方式 × 3 次，产出 contrastMatrix，常驻 | vxe 控件 12-07、12-08 两次重复踩；探针用完即删 |
| **N3 副作用断言** | 动作 → network / DOM 变化可断言 | 「打字了但没发检索请求」只能人看日志 |
| **N4 坐标与触屏动作** | `mouseClick/mouseDown/mouseUp/tap/locatorTap` | 78 动作无坐标点击，唯一确定性解只能走 code |
| **N5 证据门** | `evidenceGate` + 422 EVIDENCE_GATE_UNMET（四类**机器**证据，无人工对照） | 两次把推断写成「产品变更 / 可访问性缺陷」 |
| **N6 预检** | repo / deps / browser-channel / proxy / auth / dataset | 源码被 .gitignore 吞、系统代理+headless 连不上，都被当成「测试失败」 |
| **C1 升级控制器** | R0 role → R1 dispatch → R2 坐标 → R3 网络等待，≤4 轮全自动 | 同层 6 次，最后仍要人来反证 |
| 门禁 4 道 | 对齐门禁、预检门禁、升级门禁、证据门禁 | 「机制齐但没人执行」 |

---

## 1. 输入与约束

### 1.1 官方承重（方案只用官方 API / 配置 / CLI 表达能力）

| 基元 | 官方承载 | 现状 |
|---|---|---|
| N0 对齐口径 | 官方类型清单（475 成员）+ parity 映射表 | 有映射，缺等价性字段与双指标 |
| N2 通道矩阵 | locator.click / locator.dispatchEvent / page.mouse.click / page.waitForResponse + test.step | — |
| N3 副作用断言 | waitForRequest / waitForResponse / ariaSnapshot / expect.poll / expect.toPass | 前两者已有动作，poll/pass 未封装 |
| N4 坐标与触屏 | page.mouse.click / down / up、page.touchscreen.tap、locator.tap | **全部缺** |
| 输入方式维度 | locator.fill / locator.pressSequentially | 已有（动作 type） |
| 三次一致 | repeatEach=3 + failOnFlakyTests + json status | 有配置，未用于判定 |
| E2 产品侧证据 | request fixture（apiRequest 动作）、ariaSnapshot、toHaveScreenshot | 已有 |
| 可复现 | trace retain-on-failure、截图、evidence-bundle、revision 绑定 | 已有 |
| 环境通道 | use.channel（chrome/msedge）、use.launchOptions.args、use.proxy | 部分（无 proxy 直连开关） |
| 规模化 | shard + blob + merge-reports | P1 已实现 |

### 1.2 初衷的可操作定义

- **自动**：一次失败后不需要人给下一步，框架自己完成 归因→升级→重验→定级。
- **正确**：结论与证据同档；产品结论必须挂「产品自身可观测产物」；**能力覆盖必须用「可编译率」而不是「归类率」度量**。
- **智能**：确定性规则 + 自动实验设计（控制变量）+ 证据分级；LLM 只生成/修复用例文本，不参与判定。

### 1.3 硬不变量

1. 不内置 LLM；判定全部可单测。
2. steps 保持声明式；code 只作受控降级（混合模式）且必须留痕。
3. 现有门禁（submit/accept/validate/run）只增不削。
4. 证据可复现：revision + trace + 产物，可离线复算。
5. 无人值守：判定不得以「等人确认」收口。
6. **指标必须带口径**：归类率 / 可声明化覆盖率 / 端到端通过率，禁止裸报 100%。

---

## 2. 真实失败案例（5 起，均有一手证据）

| 案例 | 现象 | 直接原因 | 本应机器判定的信号 | 归属层 |
|---|---|---|---|---|
| **A 仓库装配** | API 启动即 ERR_MODULE_NOT_FOUND | .gitignore 裸规则 `agents/` 吞掉 `packages/automation/src/agents` 源码，两文件从未入库 | `git ls-files` 缺必需文件、ignored-src 扫描非空 | L1 装配 |
| **B 环境通道** | 浏览器访问内网 ERR_CONNECTION_CLOSED | 系统代理 `127.0.0.1:7890` 对内网生效且不可达；bundled chromium headless 另有兼容问题 | curl 直连 200 vs 浏览器失败；矩阵显示 msedge+绕代理可通 | L1 环境 |
| **C 控件通道/时序** | 客户名称回车后编码仍为空，60s 超时 | `fill()`+`press(Enter)` 不触发远程检索；补发 input/keyup 后仅 1/3 命中 | 网络日志无检索请求；通道矩阵结果不一致；6 次 run 2 次成功 | L2 通道 / L3 时序 |
| **D 结论纪律** | 两轮报告写「产品行为变更 / 可访问性缺陷」 | 只有「MCP role 点击无效」一条证据就定性 | 缺 E1 全通道失败矩阵、缺 E2 产品侧产物 | 判定层 |
| **E 对齐口径失真** | 报表 100.00% / 78 动作，但**没有坐标点击** | `Mouse.click → step('rightclick')`（locator 右击 ≠ 坐标点击）、`Mouse.down/up → mcp(...)`（MCP 工具不进编译产物）；同族的 `Keyboard.down/up` 却是真 step | 映射表缺 `equivalence`；一致性校验只验「有唯一归类」；186 条 code-only 无需理由 | 指标层 |

> 框架侧已修的同类：`.gitignore` 根锚定（6773149）、agents 模块入库与文案对齐（a7653e7）。§7 的预检门禁把这两类堵在 run 之前；**对齐门禁**把案例 E 堵在合并之前。

### 2.1 案例 E 的证据（可直接复核）

    packages/contracts/src/parity.ts:530  /** Mouse：坐标级操作只由官方 MCP 的 vision/unsafe 工具面承载 */
    packages/contracts/src/parity.ts:531  MOUSE_PARITY = {
    packages/contracts/src/parity.ts:533    // step rightclick 的承载：官方 Mouse.click 支持 button:'right'
    packages/contracts/src/parity.ts:535    down:  mcp('browser_mouse_down'),
    packages/contracts/src/parity.ts:536    move:  step('mouseMove'),
    packages/contracts/src/parity.ts:537    up:    mcp('browser_mouse_up'),
    packages/contracts/src/parity.ts:538    wheel: step('mouseWheel'),
    packages/contracts/src/parity.ts:404    down:  step('keyboardDown'),   // 同族却判法不同
    packages/contracts/src/parity.ts:408    up:    step('keyboardUp'),
    packages/contracts/src/parity.ts:367/484/648  tap: codeOnly
    packages/contracts/src/parity.ts:651    touchscreen: codeOnly
    docs/CAPABILITY_PARITY.md:31           code-only = 186 条（无 fallbackClass 约束）
    skills/.../locator-capability.md:110   只有 7 类「不可声明化」允许降级 code

结论：**「归类率 100%」为真，「可声明化覆盖率」从未被计算**；`locator.tap` / `page.touchscreen.tap` 依文档标准也不该进 code-only。

---

## 3. 失败根因模型（七层，机器可判）

| 层 | 定义 | 机器可观测信号 | 自动判定 |
|---|---|---|---|
| **L0 指标层** | 能力覆盖如何度量 | parity 映射的 equivalence、可编译性 | 可声明化覆盖率 < 100% → 合并门禁红（N0） |
| **L1 装配/环境** | 仓库、依赖、代理、浏览器通道、登录态 | 必需文件清单、ignored-src、curl 与浏览器差异、channel 探针、auth/status | 预检任一红灯 → 422 PREFLIGHT_FAILED |
| **L2 通道** | 同一控件能否被该交互通道驱动 | 通道矩阵（点击生效性、aria 可见性、事件到达） | 某通道稳定过、另一通道稳定挂 → AUTOMATION_CHANNEL |
| **L3 时序** | 异步检索/渲染是否就绪 | 交互前后是否出现预期请求；3 次结果是否一致 | 不一致 → UNSTABLE；稳定失败但无请求 → NO_SIDE_EFFECT_INPUT |
| **L4 数据** | 数据集列/行、客户/单据状态 | dataset schema、接口查询 | UNKNOWN_COLUMN / 空子集 422（已有） |
| **L5 产品** | 真实缺陷 | 产品侧产物：接口 4xx/5xx+body、后端状态、aria/视觉基线差异 | **必须** E1 全通道失败 + E2 产品产物 |
| **L6 用例表达** | NL→steps 偏差 | 断言口径、步骤缺失 | 覆盖率报告（已有 coverage 模板） |

---

## 4. 设计原则

| 编号 | 原则 | 落地要求 |
|---|---|---|
| P1 | **官方承重** | 新基元只做官方 API 的声明化封装；不新造协议、不引入私有驱动 |
| P2 | **单一变量** | 因果结论必须来自「只改一个变量」的 A/B |
| P3 | **三次一致才算事实** | 同通道 3 次一致才允许定级；不一致只能 UNSTABLE |
| P4 | **证据分级** | 结论只接受 E1–E4 四类**机器**证据，不接受人工对照 |
| P5 | **无人值守闭环** | 失败后由 C1 自动走完升级 |
| P6 | **可复现** | revision（HEAD + diff sha256）+ trace + evidence-bundle |
| P7 | **副作用可断言** | 关键交互都应能断言「有没有产生预期副作用」 |
| P8 | **指标带口径** | 任何覆盖率必须声明是 归类率 / 可声明化率 / 端到端率；裸报 100% 视为无效结论 |
| P9 | **等价性可审计** | 映射必须写清 exact/partial/tool-only/none，partial 与 tool-only 不计入可声明化覆盖 |

---

## 5. 目标能力模型（N0–N6 + C1）

### N0 对齐口径与等价性（新增，优先级最高）

    ParityEntry = {
      kind: 'step' | 'mcp' | 'runOption' | 'caseConfig' | 'codeOnly' | 'excluded',
      equivalence: 'exact' | 'partial' | 'tool-only' | 'none',   // 新增
      why?: string,                                               // partial/tool-only/codeOnly 必填
      fallbackClass?: SevenClasses,                                // codeOnly 必填（7 类之一或 notApplicable）
    }

双指标（报表并列，CI 分别校验）：

    归类率         = 已归类成员 / 475                     目标 100%（现状已达成）
    可声明化覆盖率 = equivalence=exact 且可编译的成员 / 可声明化成员   目标 100%（当前 <100%）

邻域 lint（防「兄弟成员被掩盖」）：同族（Mouse/Keyboard/Touchscreen/Clock…）内若存在 step，则其余成员的 codeOnly/mcp-only 必须写 why，否则报错。

### N1 归因两维（Attribution）

保留 7 类官方错误分类（STRICT_MODE_VIOLATION / ACTIONABILITY_INTERCEPTED / TIMEOUT_WAIT / NET_ERROR / ASSERTION_MISMATCH / NAVIGATION / AUTH / UNKNOWN），新增归因维度：

    attribution = {
      dimension: 'channel' | 'timing' | 'data' | 'environment' | 'product' | 'unknown',
      signals: ['NO_SIDE_EFFECT_INPUT','EVENT_NOT_APPLIED','LOCATOR_CHANNEL_MISMATCH',
                'TIMING_NOT_READY','PROXY_INTERCEPTED','CHANNEL_BINARY_MISMATCH'],
      evidenceRefs: [...]
    }

规则（纯规则、可单测）：
- 断言/超时失败 + 失败前无相关网络请求 → NO_SIDE_EFFECT_INPUT
- click/dispatch 返回成功但目标状态未变 → EVENT_NOT_APPLIED
- role 失败而坐标成功（矩阵） → LOCATOR_CHANNEL_MISMATCH
- 3 次结果不一致 → TIMING_NOT_READY
- curl 直连 200 而浏览器失败 → PROXY_INTERCEPTED / CHANNEL_BINARY_MISMATCH

### N2 通道矩阵探针（channelProbe）

    contrastMatrix = {
      target: '客户名称',
      cells: [ {channel:'role',     input:'fill', pass:0, fail:3, netRequests:0},
               {channel:'dispatch', input:'fill', pass:1, fail:2, netRequests:3},
               {channel:'coord',    input:'逐字', pass:3, fail:0, netRequests:3} ],
      verdict: 'channel'
    }

矩阵常驻（tags: probe），作为回归基线，不做「用完即删」。

### N3 副作用断言

    expectNetworkSideEffect(pattern, withinMs)      // waitForRequest 收敛
    expectDomMutation(target, { changedWithinMs })  // ariaSnapshot/waitForFunction 收敛

### N4 坐标与触屏动作（补齐缺口）

| 新动作 | 官方 API | 备注 |
|---|---|---|
| `mouseClick(x,y,{button,clickCount,delay})` | `page.mouse.click` | C1 的 R2 通道前置能力 |
| `mouseDown(x,y,{button})` / `mouseUp(x,y,{button})` | `page.mouse.down/up` | 替代原 `mcp(...)` 归类 |
| `tap(x,y)` | `page.touchscreen.tap` | 需 `hasTouch` |
| `locatorTap` | `locator.tap()` | 从 codeOnly 迁出 |

### N5 证据门（机器自证，无人工对照）

    CONCLUSION_KINDS = ['automationChannel','productDefect','testData','environment','unstable','unknown']
    EVIDENCE_KINDS   = ['crossChannelContrast','productSideObservable','singleVariableControl','baselineDelta']

    evidenceGate = {
      conclusion: CONCLUSION_KINDS,
      evidence: [{kind: EVIDENCE_KINDS, refs:[...], reproducibleRuns:3}],
      contrastMatrixRef: '...',   // E1/E3 必填
      stable: true
    }

| 结论 | 必须满足 |
|---|---|
| productDefect | E1 全通道失败矩阵 **且** E2 产品侧产物 |
| automationChannel | E1 存在「可通过通道」对照 |
| unstable | E3 或 stable=false + 3 次记录 |
| testData / environment | L4/L1 对应证据 |
| 任意结论 | reproducibleRuns ≥ 3 |

**人工对照被排除**；唯一人介入点是 EXTERNAL_BLOCKED（验证码/审批人），状态 blocked，不产出结论。

### N6 预检（preflight）

    preflight = {
      repo:    {requiredFiles:[...], ignoredSrc:[], status:'pass|fail'},
      deps:    {installed:true, lockfile:'frozen'},
      browser: {matrix:[{binary:'chromium',mode:'headless',proxy:'system',ok:false},
                        {binary:'msedge',  mode:'headless',proxy:'direct',ok:true}]},
      auth:    {systemId, status:'ready|expired|missing'},
      dataset: {columnsOk:true},
      verdict: 'pass|fail', fixHints:[...]
    }

任一红灯 → 422 PREFLIGHT_FAILED，不消耗 run 名额、不产生「测试失败」噪声。

### C1 升级控制器（状态机，全自动）

    R0 声明式通道（role / steps）
      ↓ 同断言连续 2 次失败，或 N1 判 timing
    R1 合成事件通道（dispatch + 副作用断言）
      ↓ 仍失败
    R2 坐标通道（mouseClick(x,y) + 可见行过滤）   ← 依赖 N4，当前不可用
      ↓ 仍失败
    R3 网络等待通道（waitForResponse 就绪后再交互）
      ↓ 三通道全稳定失败 + E2 产品产物
    产出 productDefect（带矩阵 + 产品证据）；否则 UNSTABLE / ENVIRONMENT

预算：≤4 轮；单轮 ≤3 次；总时长 = run 级 timeout；超预算冻结并出「通道诊断报告」。

---

## 6. 契约设计（草案）

### 6.1 常量（packages/contracts/src/run.ts）

    DIAGNOSIS_CATEGORIES        // 7 + UNKNOWN 不变
    ATTRIBUTION_DIMENSIONS     = ['channel','timing','data','environment','product','unknown']
    ATTRIBUTION_SIGNALS        = ['NO_SIDE_EFFECT_INPUT','EVENT_NOT_APPLIED',
                                  'LOCATOR_CHANNEL_MISMATCH','TIMING_NOT_READY',
                                  'PROXY_INTERCEPTED','CHANNEL_BINARY_MISMATCH']
    EQUIVALENCE_KINDS          = ['exact','partial','tool-only','none']
    CONCLUSION_KINDS / EVIDENCE_KINDS / evidenceGateSchema

### 6.2 runOptions 增项

    attribution?: {enabled?:boolean; reproduce?:number /*3*/}
    probe?: {channels?:Channel[]; inputs?:Input[]; repeat?:number}
    preflight?: {mode?:'off'|'warn'|'enforce'}          // 缺省 enforce
    escalation?: {maxRounds?:4; maxAttemptsPerRound?:3}

### 6.3 Run / RunItem 增字段

    Run.attribution / Run.evidenceGate / Run.preflight / Run.escalations[]
    RunItem.attribution / RunItem.evidenceGate

### 6.4 错误码（只追加）

    PREFLIGHT_FAILED            422
    EVIDENCE_GATE_UNMET         422
    PARITY_EQUIVALENCE_INVALID  422    // 新增：映射等价性/覆盖率不达标
    HEAL_ESCALATION_REQUIRED    409
    CHANNEL_EXHAUSTED           409

### 6.5 端点（P1）

    POST /api/v1/runs/{runId}/probe            触发通道矩阵
    GET  /api/v1/runs/{runId}/contrast-matrix  读矩阵
    POST /api/v1/runs/{runId}/escalate         手动触发一轮（控制器自动调用为主）
    GET  /api/v1/runs/{runId}/evidence-gate    读证据门结论
    GET  /api/v1/parity/coverage               读双指标（归类率 / 可声明化覆盖率）

---

## 7. 门禁（四道，全部机器判）

| 门禁 | 触发点 | 规则 | 违反后果 |
|---|---|---|---|
| **对齐门禁** | 合并前（CI） | `equivalence=exact` 必须有参数映射；codeOnly/mcp-only 必须有 why + fallbackClass；邻域 lint 通过；可声明化覆盖率 = 100% | 422 PARITY_EQUIVALENCE_INVALID |
| 预检门禁 | run 创建前 | preflight.verdict = pass | 422 PREFLIGHT_FAILED |
| 升级门禁 | heal / 重跑前 | 同层连续 2 次失败 → 必须升级通道 | 409 HEAL_ESCALATION_REQUIRED |
| 证据门禁 | run finalize | 结论 ↔ 证据类匹配 + 3 次一致 | 422 EVIDENCE_GATE_UNMET |

---

## 8. 与官方能力映射（本方案新增部分）

| 方案项 | 官方 API / 配置 | 现状 |
|---|---|---|
| mouseClick / mouseDown / mouseUp | page.mouse.click / down / up | **缺**（仅 mouseMove/mouseWheel） |
| tap / locatorTap | page.touchscreen.tap / locator.tap | **缺**（被误判 codeOnly 与 mcp） |
| 逐字输入 | locator.pressSequentially | 已有（动作 type） |
| 事件派发 | locator.dispatchEvent | 已有 |
| 网络就绪 | waitForResponse / waitForRequest | 已有动作 |
| 副作用轮询 | expect.poll / expect.toPass | 未结构化（N3 封装） |
| 结构/控件态 | ariaSnapshot / toMatchAriaSnapshot | 已有 |
| 视觉对照 | toHaveScreenshot | 已有 |
| 三次一致 | repeatEach + failOnFlakyTests + json status | 有配置，未用于判定 |
| 环境通道 | use.channel / launchOptions.args / proxy | 部分（无 proxy 直连开关） |

---

## 9. 验收指标（全机器可判）

| 指标 | 定义 | 目标 | 取证 |
|---|---|---|---|
| **可声明化覆盖率** | equivalence=exact 且可编译 / 可声明化成员 | 100%（**新门禁**） | parity 报表双指标 |
| **Mouse 族** | click/down/up/move/wheel 五成员 | **5/5 为 step** | parity 报表 |
| 归类率 | 每个官方成员唯一归属 | 100%（现状） | parity --check |
| 无人干预通过率 | 案例 C 类控件：矩阵自动选出稳定通道后 3/3 通过 | 100%（连续 3 轮） | contrastMatrix + run |
| 自动闭环率 | 失败 run 中由 C1 升级后最终通过的比例 | ≥80% | escalations |
| 产品结论误判率 | 历史 6 个 run 回放中被误判 productDefect 的比例 | **0** | 对照集 |
| 同层循环 | 同断言同通道连续失败次数 | ≤2（第 3 次必须升级） | heal 日志 |
| 证据完整率 | productDefect 结论附带 E1+E2 的比例 | 100% | evidenceGate |
| 预检覆盖 | 有红灯仍进入 run 的次数 | 0 | preflight 日志 |

**回归对照集**：6 个实测 run（run_57019 / 5119 / 6ee9 / a18a / bb7e / 1cb1）+ 案例 E 的 parity 快照，作为验收输入。

---

## 10. 分阶段实施

| 阶段 | 内容 | 文件落点 | 验收 |
|---|---|---|---|
| **P0-0** | **N0 对齐口径**：equivalence 字段、双指标、邻域 lint、Mouse/Touchscreen 归类改判 | contracts/parity.ts + scripts/gen-parity-report.mjs + docs/CAPABILITY_PARITY.md + skills §5 | 可声明化覆盖率 100%；Mouse 5/5 step；lint 0 违规 |
| **P0-1** | N4 坐标与触屏动作 | contracts/actions.ts + automation/actionEmitters.ts + web step-meta | 用例可直接写 mouseClick/tap |
| **P0-2** | N1 归因两维 | contracts/run.ts + api/diagnosis.ts + web 展示 | 6 run 回放 ≥5 正确归因 |
| **P0-3** | N5 证据门（无人工） | contracts（schema）+ api/services/evidence-gate.ts + 错误码 | 构造缺 E2 的 productDefect → 422 |
| **P0-4** | 升级门禁 + heal 三维 + escalation 必填 | skills/templates/heal.md + api 门禁 | 同层第 3 次失败被 409 |
| **P0-5** | skill §19 + templates/{evidence-gate,probe-matrix}.md | skills/pw-auto-test | 章节与模板入库、grep 可查 |
| **P1-1** | N3 副作用断言 | contracts/actions.ts + automation | 案例 C 的「无检索请求」变成断言 |
| **P1-2** | N2 通道矩阵探针 + 端点 | automation/runner/channelProbe.ts + api routes + tests/probes | 矩阵常驻、lastFailed 可跑 |
| **P1-3** | N6 预检 + proxyMode | api/services/preflight.ts + automation/config.ts | 代理/headless 问题在 run 前被拦 |
| **P1-4** | C1 控制器 | api/services/escalation.ts | 自动闭环率 ≥80% |
| **P2** | 控件能力档案（Fact Base 扩展）、控件级视觉基线、度量看板 | api/facts + web | 矩阵复用率、healer 轮次下降 |

改动纪律：契约只追加；错误码只追加；tests/e2e 断言不动；每阶段独立可回滚（新增文件 + 开关，缺省关闭）。

---

## 11. 风险与回滚

| 风险 | 影响 | 缓解 |
|---|---|---|
| 对齐门禁改判历史映射 | 大批成员需重新归类 | 先出「可声明化候选清单」评审，再逐族迁移；未归类项默认 `partial` 并计入缺口报表 |
| 多轮探针放大耗时 | run 时长上升 | 仅对「失败且 N1 判 channel/timing」启用；预算硬上限 |
| 坐标通道误击 | 假通过 | 坐标点击必须配状态断言（编码/行选中态），不接受「点了没报错」 |
| 证据门过严 | 阻断正常修复 | 缺省 enforce，可 `evidenceGate='warn'` 降级并留痕 |
| 预检误判 | 阻断批次 | 结果可缓存 + 单次 override（记录审计） |

---

## 12. 不做清单

1. 不引入内置 LLM 做归因或判定。
2. 不把 steps 全量转 code（只允许混合降级且留痕）。
3. 不以人工对照作为证据类（唯一例外 EXTERNAL_BLOCKED，不产出结论）。
4. 不做自研截图 diff 引擎（用官方 toHaveScreenshot）。
5. 不做跨机器 blob 缓存共享。
6. 不再接受「裸报覆盖率」的验收口径。

---

## 附录 A：案例 C 的矩阵预期（回放目标）

| 通道 | 输入 | 3 次结果 | 检索请求数 | 预期归因 |
|---|---|---|---|---|
| role + Enter | fill | 0/3 | 0 | NO_SIDE_EFFECT_INPUT |
| dispatch(input/keyup) + Enter | fill | 1/3 | 3 | TIMING_NOT_READY / UNSTABLE |
| 坐标点选 + 可见行过滤 | 逐字 | 3/3 | 3 | 通过（automationChannel 已解决） |

结论：**这是自动化通道问题，不是产品缺陷**；且不需要任何人手工回车。

## 附录 B：案例 E 的处理清单（P0-0 具体动作）

| # | 动作 | 现状 | 目标 |
|---|---|---|---|
| 1 | `Mouse.click` 改判 | `step('rightclick')`（不等价） | `step('mouseClick')`，`rightclick` 仍保留给 locator 右击 |
| 2 | `Mouse.down/up` 改判 | `mcp('browser_mouse_*')` | `step('mouseDown/mouseUp')` |
| 3 | `Touchscreen.tap` / `Page.touchscreen` | `codeOnly` | `step('tap')` |
| 4 | `Locator.tap` | `codeOnly` | `step('locatorTap')` |
| 5 | parity 报表 | 单一归类率 | 双指标 + 每族缺口清单 |
| 6 | code-only 186 条 | 无理由 | 补 `fallbackClass` 或 `why`，逐条评审 |

## 附录 C：术语

- **通道**：驱动同一控件的不同手段（role / dispatch / 坐标 / 网络等待）。
- **矩阵**：通道 × 输入方式 × 重复次数的实验表。
- **E1–E4**：跨通道对照 / 产品侧可观测 / 单变量对照 / 回归基线对照。
- **归类率 vs 可声明化覆盖率**：前者只保证「每个成员有归属」，后者保证「能用 steps 编出来」。
- **EXTERNAL_BLOCKED**：物理不可自动化（验证码、审批人），状态 blocked，非结论。
