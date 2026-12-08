# 阶段二（P1）全量验证报告（t7）

> 验证者：qa-verify（独立验证身份，非实现者；不引用实现方自测结论）
> 时点：2026-12-08 10:52–11:20（Asia/Shanghai）
> 起点：P0 收口树 HEAD `dad5e68` + 工作区 `git status` **120 项**（61 个受跟踪改动 + 59 个新增）
> 工具链：Node `v24.22.1` / pnpm `11.22.0` / @playwright/test `1.65.0` / vitest `5.1.0`
> **结论：五道门禁全绿（e2e 68 passed），但端到端抽查发现 2 个 blocker（§4.6 分片汇总真跑不可用）→ 阶段二 P1 不放行。** 详见 §4。

---

## 0. revision 绑定（开跑前 / 全部跑完后 逐项一致）

| 凭据 | 值（开跑前 = 收尾后，实测逐项相同） |
|---|---|
| HEAD | `dad5e6864fdcaee858c8e189b66bf3d07aa5bd23` |
| 受跟踪文件改动 | **61** |
| 未跟踪新文件 | **59** |
| `git status` 项数 | **120** |
| `git diff` 全文 sha256 | `c3932aa4923aea532b5ce57c508c6e3c9f2eea826e0abc3252b363d64179b016`（321,670 字节） |
| `git status --porcelain`（排序）sha256 | `fb3783eb63694055480bb8d5973ba3ff076d76c7bcb99a37673eab952dcc28e0` |
| 未跟踪文件内容（排序）sha256 | `0c2bf8505b166ce97c7c35fdfb6d639721647c57978ef259ddf83099f9be6d28` |
| 产品指纹（排除 p0/p1 报告自身） | `7e879c7b0a3443c76cca162be04dc76e145425e5e5bd85f8d45497ad3ce68d50` |
| `docs/verification/evidence` 改动 | **0**（e2e 后已 `git restore`，见 §2） |

复现命令（在 `pw-auto-framework/` 下，顺序固定）：

```bash
git rev-parse HEAD
git status --porcelain | sort | sha256sum
git diff | sha256sum
git ls-files --others --exclude-standard | xargs -r sha256sum | sort | sha256sum
git ls-files --others --exclude-standard \
  | grep -vE '^docs/verification/p[01]-(verification|baseline)\.md$' \
  | xargs -r sha256sum | sort | sha256sum   # 产品指纹
```

**绑定有效性实测**：五道门禁 + 全量 e2e + 八项端到端抽查全部跑完后，重登上表 7 项 → 与开跑前**逐项一致**（含 `git diff` 321,670 字节、status 120 项），验证期间产品字节零漂移；唯一变化是本报告自身（未跟踪文件），已由「产品指纹」排除。

---

## 1. 五道门禁（全部真跑，退出码取自实际命令）

| # | 门禁 | 命令 | 退出码 | 关键数字 | 与基线阈值对照 |
|---|---|---|---|---|---|
| G1 | 类型检查 | `pnpm -r run typecheck` | **0** | 5 个 workspace 包全部 `Done`（contracts / automation / api / web / e2e） | 一致（基线：5 包 Done） |
| G2 | 全部单测 | `pnpm -r run test:unit` | **0** | **127 文件 / 1206 passed + 1 skipped** | 阈值 ≥1166 → **+40** |
| G3 | 构建 | `pnpm -r run build` | **0** | contracts/automation/api `tsc` + web `vite` 全 Done | 一致 |
| G4 | 官方清单生成物 | `node scripts/gen-official-surface.mjs --check` | **0** | @playwright/test@1.65.0：16 类 / 436 成员 / 39 配置键，一致 | 一致 |
| G5 | 对齐报表生成物 | `node scripts/gen-parity-report.mjs --check` | **0** | 2 份生成物一致：**475 成员 / 100.00% / 78 动作** | 阈值 475/100.00%/78 → **一致** |
| G6 | 端到端验收 | `node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`（干净 DATA_DIR） | **0** | **68 passed（5.2m）**，21 个 spec 文件 | 阈值 ≥68 → **68，达标** |

### 1.1 单测逐包明细（与派发基线逐包对照）

| 包 | 文件 | 用例 | 派发基线 | 差值 |
|---|---|---|---|---|
| `packages/contracts` | 19 | 231 passed | 231 | 0 |
| `apps/web` | 41 | 344 passed | 327 | **+17**（t6 P1-5 前端） |
| `packages/automation` | 26 | 322 passed | 322 | 0 |
| `apps/api` | 41 | 309 passed + **1 skipped** | 286 + 1skip | **+23**（facts/flaky/selection/locator-lint/serial 等 P1 增量） |
| **合计** | **127** | **1206 passed + 1 skipped** | 1166 | **+40** |

**跳过项说明（skip ≠ 未验证）**：唯一 skip 仍是 `apps/api/src/__tests__/resolve-probe-default.test.ts` 的 `describe.skipIf(!REAL_BROWSER)`（真实 Chromium 探针开关 `PW_RESOLVE_CHECK_REAL_BROWSER=1`）。本任务的门禁口径是默认环境，不计入 1206；该探针在端到端抽查里由**真实浏览器**路径覆盖（见 §3 检查 D/G 的真实引擎跑）。

---

## 2. 端到端验收（G6）与证据目录复原

- 命令：`node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`；**退出码 0**；`68 passed (5.2m)`；21 个 spec（`a0`…`a20`）；`workers: 1`、`retries: 0`、`fullyParallel: false`、`forbidOnly: true`；日志中**无 retry / flaky 记录**（`flaky` 仅出现在「A6-flaky 官方重试语义」用例标题）。
- **干净 DATA_DIR**：显式 `unset PW_E2E_KEEP_DATA`；`tests/e2e/playwright.config.ts` 在主进程求值时 `rmSync` 清空 `DATA_DIR`/`WORK_DIR`（系统临时目录 `<tmp>/pw-e2e-acceptance`，不在仓库内）；开跑前实测 4173 / 4174 / 8787 端口空闲。
- **证据目录复原**：e2e 后 `git restore -- docs/verification/evidence` → `git status --porcelain -- docs/verification/evidence | wc -l` = **0**；工作树仍 120 项，`git diff` sha256 与开跑前一致。

---

## 3. 八项端到端抽查（真实 API + 真实引擎 + 真实 Chromium）

方法：在**仓库外**（系统临时目录）写一次性 Node 脚本，`spawn node apps/api/src/main.ts` 起真实后端（`PW_DATA_DIR` 指向临时目录），本地起一个零依赖 fixture 站点（与仓库 e2e 的 4174 无关），全程只走 `docs/api-contract.md` 的 HTTP 端点。跑完删除脚本、临时数据目录与 API 进程。

### 汇总

| # | 抽查项 | 结果 | 关键取证 |
|---|---|---|---|
| A | `selection=lastFailed` 真跑子集 / 空子集 422 | **PASS** | 全量 run 2 项（1 失败）→ lastFailed run **1 项且正是失败用例** |
| B | `page.clock` 真推时间 | **PASS** | 对照页「未到期」vs `clockInstall{fixed, 2027-01-01T00:00:00Z}` 后「已到期」+ 页面日期 `2027-01-01` |
| C | `flakyBudget` 超限真判 failed | **PASS** | 无预算 → passed/flaky=1；`maxRate:0` → **failed + FLAKY_BUDGET_EXCEEDED**（100.00% > 0.00%） |
| D | Fact Base 写→读→stale | **PASS** | 新事实 stale=false；`capturedAt` 8 天前 → **stale=true / TTL_EXPIRED**；domSignature 变化 → 旧快照进 history（1 条） |
| E | `locatorLint=error` 真阻断 run | **PASS** | 422 + `details[0].path = "steps[1]"`；同用例 `locatorLint=off` → 202 且跑完 passed |
| F | `selection=changed` 非 git → 422 真码 | **PASS** | **422 `NOT_A_GIT_WORKTREE`**（规格目录在临时数据目录内） |
| G | 分片汇总：merged-html-report + 跨 run mergedPartial | **FAIL** | 编排面正常（mergeBlobDirs 传递、分片状态映射、mergedPartial=true 都对），但**官方 merge-reports 真跑 exit 1**，且 **shard 2/2 选到 0 个 test → ENGINE_ERROR**（见 §4） |
| H | 诊断 `stepOrigin` 非 null | **PASS** | 契约形状 `{st_2:{nlLine:12}}` → stepOrigin=**12**；历史裸 number `7` → **7**；非法 `0` → **null** |

### 3.1 A. lastFailed（真跑子集 + 空子集不偷偷跑全量）

```
POST /api/v1/runs {target:{kind:'suite',suiteId}, options:{}}                    → 202，run failed，items 2（outcomes: unexpected, expected）
POST /api/v1/runs {target:{kind:'suite',suiteId}, options:{selection:{mode:'lastFailed'}}}
   → 202，run failed，items **1**（caseId == 失败用例）
   diagnostics.warnings: "本次择跑：lastFailed（依据上次运行 run_7b10fed… 的 1 个失败项：case_08ffe…）"
全绿套件再 lastFailed → 422 VALIDATION_FAILED
   "上次运行 run_30717836… 没有失败项（全绿）：selection.mode=lastFailed 没有可执行子集，请改用 selection.mode=all"
```
「不依赖官方 last-run 缓存」取证：跑完检查 `<repo>/.last-run.json` 与 `<DATA_DIR>/.last-run.json` **均不存在**（`found: []`），子集仍由框架 SQLite 的失败项得出。

### 3.2 B. page.clock（真浏览器推时间）

```
对照用例：goto /expire → expectText #exp "未到期"                     → run passed
时钟用例：clockInstall{isoTime:"2027-01-01T00:00:00Z", fixed:true}
          → goto /expire → expectText #exp "已到期" → expectText #now "2027-01-01"  → run passed
```
页面用 `new Date()` 自己算「到期/未到期」并渲染日期，断言通过即证明时间真的被推到 2027（当前系统时间 2026-12-08）。

### 3.3 C. flakyBudget（真 flaky 由官方重试产生）

fixture `/flaky` 页第 1 次请求返回 `pending`、第 2 次返回 `done`，用例断言 `done` + `retries:1` → 官方重试语义产出真 flaky。

```
run#1 options {retries:1}                        → status passed，stats.flaky = 1
run#2 options {retries:1, flakyBudget:{maxRate:0}} → status failed
   error.code = FLAKY_BUDGET_EXCEEDED
   error.message = "flaky 预算超限：本次 flaky 率 100.00%（1/1）超过预算上限 0.00%"
   error.detail  = {maxRate:0, forbidRepeat:false, rate:1, flakyItems:1, items:1, repeats:[]}
```

### 3.4 D. Fact Base（写 → 读 → stale）

```
POST /api/v1/systems {name, baseUrl}                              → 201
PUT  /api/v1/systems/{id}/facts {url, ariaSnapshot, domSignature:"sig-1"} → 200，fact.stale=false，facts/<sys>/<hash>.yml 已落盘
PUT  ... 同 url，ariaSnapshot 变、domSignature:"sig-2"              → 200，revision=2
GET  .../facts/history                                              → 1 条旧快照（sig-1 + 旧 aria 原文）
PUT  ... {url:/expire, capturedAt: 8 天前}                          → 200/GET → stale=true，staleReason="TTL_EXPIRED"，
                                                                    ageMs=691200009 > ttlMs=604800000（7 天）
```
> 复验说明：本轮第一次抽查把「domSignature 变化 → 新事实 stale=true」当预期，得到 false；核对 `facts.test.ts` 与实现后确认**契约是「过期判定 = TTL 过期 / 结构变化时旧快照进 history」**，新写入的事实当然是 fresh —— 属**验证脚本断言写错**，已按契约改正后实跑通过（见 §5）。

### 3.5 E. locatorLint=error 真阻断

```
用例：goto /list → click pipeline[testId:rows, nth(0), first(), last()]（3 级 nth 链 > 上限 2）
POST /api/v1/runs {options:{validate:{locatorLint:'error'}}} → 422 VALIDATION_FAILED
   details[0].path = "steps[1]"
   details[0].message = "LOCATOR_LINT_NTH_CHAIN：… 连了 3 级 nth/first/last，超过策略上限 2 …；位置 case_849cf…:steps[1]"
POST /api/v1/runs {options:{validate:{locatorLint:'off'}}}   → 202，run passed（off 档不阻断）
```

### 3.6 F. changed 非 git 工作树 → 422 真码

```
POST /api/v1/runs {options:{selection:{mode:'changed'}}} → 422 NOT_A_GIT_WORKTREE
   message: "规格目录不在 git 工作树内，无法使用 --only-changed 择跑；请退回 lastFailed 择跑，或改为全量执行
             （当前规格目录：<DATA_DIR>/runs）"
   details: [{path:"options.selection.mode", message:"规格目录不在 git 工作树内"}]
```
（`specRoot = <dataDir>/runs`，本抽查的 DATA_DIR 在系统临时目录 → 非 git 工作树，符合 `services/runs.ts` 的 `specRoot()` 口径。）

### 3.7 G. 分片汇总 —— **FAIL（2 个 blocker，见 §4）**

```
套件（2 用例）分片：shard 1/2 → run failed（items 2）；shard 2/2 → run **error**
   shard 2/2 error.code = ENGINE_ERROR
   "套件中 2 个成员用例执行失败：…（ENGINE_ERROR：官方 JSON 报告未包含任何 test 结果（0 项），拒绝伪造通过）"
   单用例 2 行数据驱动分片复现：shard 1/2 passed（items 2）；shard 2/2 **ENGINE_ERROR（0 项）**
   跨 run 聚合正确：run.shards = [{1/2, blobPath:"case-0/blob-report/report-1.zip", status:"failed"},{2/2, blobPath:null, status:"missing"}]
                     run.mergedPartial = true
   产物：artifacts kinds = [spec, json-report, other, other, stdout, stderr] —— **无 merged-html-report**（无从下载）
   引擎侧真实告警：官方 merge-reports 退出码 1：
     "error: too many arguments for 'merge-reports'. Expected 1 argument but got 2:
      <run2>/case-0/blob-report, <run1>/case-0/blob-report."
```

### 3.8 H. 诊断 stepOrigin（t17 修复点）

```
runResolveCheck(steps, probe, {stepOrigin:{st_2:{nlLine:12}}})  → diagnostics[0].kind=AMBIGUOUS_TARGET，stepOrigin=12
runResolveCheck(steps, probe, {stepOrigin:{st_2:7}})            → stepOrigin=7（历史裸 number 兼容）
runResolveCheck(steps, probe, {stepOrigin:{st_2:{nlLine:0}}})   → stepOrigin=null（非法值不猜）
```
> 复验说明：本轮第一次用 `runResolveCheck({snapshot, probe, stepOrigin})`（对象入参）调用 → 抛 `Cannot read properties of undefined (reading 'isAvailable')`；核对签名是 `runResolveCheck(steps, probe, options)` 的位置参数后改正，实跑通过（见 §5）。

---

## 4. 阻塞发现（blocker）

### F1（blocker，packages/automation）merge-reports 参数与官方 CLI 契约不符 → 统一 HTML 永不产出

- 现象：每次分片合成都以退出码 1 结束，告警原文：
  `官方 merge-reports 退出码 1：error: too many arguments for 'merge-reports'. Expected 1 argument but got 2: <dirA>, <dirB>`
- 官方契约（本机实测 `node node_modules/@playwright/test/cli.js merge-reports --help`）：
  `Usage: npx playwright merge-reports [options] [dir]` —— **只接受 1 个位置参数**（目录内含多份 blob zip），不是多目录变参。
- 实现侧：`packages/automation/src/runner/mergeReports.ts` 的 `buildMergeReportsArgs()` 返回
  `[cliPath, 'merge-reports', '--config', cfg, ...blobDirs]`，注释亦写「`merge-reports --config <file> <blob-dir...>`」（复数），与该版本 CLI 不符。
- 影响：`run.artifacts` 永远没有 `merged-html-report`（本报告 §3.7 实测产物清单里确实没有），plan §4.6 的验收「shard=1/4…4/4 跑完，UI 单条 run 展示统一 HTML」**不可达**；`mergedPartial` 会一直是 true（因为合并被判失败）。
- 建议修法：合并前把各分片目录里的 `*.zip` 汇总到**一个临时目录**（复制或硬链接，避免动分片原始产物），再以单目录调用 `merge-reports --config <cfg> <临时目录>`；同时把 `merge-reports.test.ts` 里按「多位置参数」写的断言改成按官方单目录契约（现有单测把这个错误契约锁死了，所以单测全绿而真跑必红）。补充一条**真跑**集成断言（合并后 `merged-report/index.html` 存在）。

### F2（blocker，apps/api × packages/automation）分片 run 逐用例/逐行调用引擎，shard 过滤器被套在「只有 1 个 test」的调用上 → shard≠1 的 run 判 error

- 现象（两套场景都复现）：
  - 套件（2 用例）shard 2/2：`ENGINE_ERROR：官方 JSON 报告未包含任何 test 结果（0 项），拒绝伪造通过`（两个成员用例都如此）。
  - 单用例 + 2 行数据驱动 shard 2/2：同样 `0 项`；同批 shard 1/2 却 passed。
- 根因链（已取证）：`packages/automation/src/runner/config.ts` 在 `options.shard !== null` 时把 `shard: { current, total }` 写进生成的 `playwright.config.ts`；而 `apps/api` 的套件/数据行是**逐个成员用例（逐个 test）一次引擎调用**，于是 shard 2/2 在「恰好 1 个 test」的调用上按官方规则选中 **0 个** test → 引擎如实报「0 项」→ 该 run 判 `error`。
- 影响：`shard.total > 1` 的分片 run 只有 `current=1` 能跑出结果，其余分片必红；`run.shards` 里其它分片一律 `missing`、`mergedPartial` 恒 true。plan §4.6 的分片链路端到端不可用（与 F1 叠加后既无统一 HTML、也没有完整分片结果）。
- 建议修法（二选一，需实现方定夺）：
  1. **api 侧按分片切用例/行**：由 api 决定本次分片承载哪些成员（而不是把 `shard` 透传给每个单 test 调用），引擎调用不再带 shard，或
  2. **一次调用跑整批**：分片 run 时把整批用例编译进一次引擎调用（与 P0 单用例调用形态分开），再让官方 shard 在整批 test 上分配。
  无论哪种，都应补一条**真跑**用例（shard 1/2 + 2/2 都 passed）作为回归锁；当前 api 单测用 fake 引擎，看不到「0 项」这条真实失败。

---

## 5. 抖动 / 误判的定性记录（先单跑复验，再定性）

| 事件 | 首轮结果 | 复验 | 定性 |
|---|---|---|---|
| 抽查 D（Fact Base stale） | FAIL：重新 PUT 新 domSignature 后 stale=false | 核对 `facts.test.ts` 与实现：**过期判定 = TTL 过期 / 结构变化时旧快照进 history**；新事实 fresh 是正确语义 | **验证脚本断言写错**（不是产品缺陷）。改正后：TTL 8 天 → stale=true/TTL_EXPIRED，history 1 条，PASS |
| 抽查 H（stepOrigin） | FAIL：`Cannot read properties of undefined (reading 'isAvailable')` | 核对签名 `runResolveCheck(steps, probe, options)` 是位置参数 | **验证脚本调用写错**。改正后：12 / 7 / null 三态全对，PASS |
| 门禁 G2（全量 unit） | 一次通过（exit 0） | — | 本轮无抖动，无需定性 |
| 门禁 G6（e2e） | 一次通过（68 passed / 5.2m） | — | 本轮无抖动（`cli.integration`、`step-meta` 等已知抖动项未复现） |

> 纪律说明：D/H 的两次 FAIL 都是**我自己的脚本**问题，已在同一次验证内复验纠正，并保留在此表以避免「用复跑掩盖首轮红」的嫌疑；产品侧真红只有 §4 的 F1/F2，且两者都在**真实引擎**下重复复现（套件场景 + 单用例数据行场景）。

---

## 6. 未覆盖项（显式列出）

1. **P1 新面缺 e2e 覆盖**：`tests/e2e/specs` 仍是 a0–a20（21 个），P1 的择跑 / clock / flaky 预算 / Fact Base / locator lint / 分片汇总**没有** e2e 用例；因此这六项的端到端证据来自本报告的仓库外脚本（真实 API + 真实引擎），回归保护依赖单测（fake 引擎）——F1/F2 正是「单测绿、真跑红」的典型，建议 P1 收口前补 e2e 或至少补真跑集成用例。
2. NL 来源的 `stepOrigin` HTTP 全链路（NL 文本 → 步骤行号映射 → validate 诊断）未跑：NL 生成依赖模型/agent，本机离线跑不通；改以 `runResolveCheck` 服务层直调覆盖（契约形状 / 历史形状 / 非法值三态），**diagnostic 出现在 `POST /cases/{id}/validate` 响应的形状未实测**。
3. 分片 `shard.current = 1` 的 blob 与 `merged-report` 的**真 HTML 内容**（`index.html` 渲染、逐行结果合并）未验证——被 F1 阻断，无从取证。
4. 真实 `updateSnapshots=all` 的引擎行为、真实 4 分片（1/4…4/4）、跨平台（macOS/Linux）、A7/A8 外部进程依赖、前端目视验收：沿用 P0 §6 的未覆盖项，本轮无新增覆盖。
5. `flakyBudget.forbidRepeat`（连续两次 flaky）只跑了 `maxRate`：同一用例连续两次 flaky 需要受控的两次真 flaky，本轮未构造（单测已用 fake 引擎覆盖语义）。

---

## 7. 结论

- **五道门禁全部真跑、退出码 0**：typecheck 5 包、unit **127 文件 / 1206 passed + 1 skip**（阈值 1166，+40）、build、parity **475 / 100.00% / 78 动作**、e2e **68 passed**（阈值 68）。
- **证据纪律达标**：e2e 用干净 DATA_DIR；跑完 `git restore` 后证据目录 **0 改动**；全部门禁/抽查结束后 revision 凭据**逐项不变**（产品字节零漂移）。
- **端到端抽查 8 项：6 项 PASS，1 项 FAIL（G 分片汇总，含 2 个 blocker），1 项（H）经纠正后 PASS**。
- **放行判断：不放行。** 建议先修 F1（merge-reports 单目录契约，含改掉锁死错误契约的单测）、F2（分片在逐 test 调用下的语义），修完复跑：`unit`（automation + api）+ `e2e` + 本报告 §3.7 的分片真跑场景；其余门禁可只做回归确认。

---

## 12. 附录 D：round-2 复验（t19）

> 时点：2026-12-08 11:36–12:12（Asia/Shanghai）
> 背景：t18 修 F1（merge-reports 单目录契约 + 引擎空分片语义）、t20 修 F2（分片改 api 层切分，逐调用不再传官方 shard）。
> 依 captain 指示：G 项（分片汇总端到端）原定挂起等 t21 / t22；**收口时 t21、t22 均已 completed 且树未再变（仍为 `ebbac494…`、124 项）**，故本轮已补跑 G 并给出最终判定（§D.5 / §D.7）。

### D.0 revision 绑定（**请注意：本轮验证期间树在变**）

| 凭据 | 开跑时（11:36） | 收尾时（最终绑定） |
|---|---|---|
| HEAD | `dad5e68` | `dad5e68` |
| 受跟踪改动 | 61 | **61** |
| 未跟踪新文件 | 60 | **63** |
| `git status` 项数 | 121 | **124** |
| `git diff` sha256 | `89e078d9…` | **`ebbac4945649a9bd264dd766ad0e6fd694ec3b8264b611f680873060cc3165e4`**（337,552 字节） |
| `git status --porcelain`（排序）sha256 | — | `45d8e6fdfdf3c69ec271ccafd7ce94e413bd682636aa63acdc3d67079f4f2cb1` |
| 未跟踪文件内容（排序）sha256 | — | `af1f7ecdc76f150318b3422ddf10e8e87f661475f5f1d94672cdc4d2b1648537` |
| 产品指纹（排除 p0/p1 报告自身） | — | `cec985a617ef69c439c003da0c71bc77b5259b28216b49dfc5f71a1ddd6371bf` |

**树为何漂移**：t21 / t22 在本轮验证进行中落地（新增 `packages/automation/src/__tests__/merge-shard-blob-dirs.test.ts`、`apps/api/src/services/shard-merge.ts`、`apps/api/src/__tests__/shard-merge.test.ts`，121 → 124 项）。
**下文所有数字一律绑定 `ebbac494…` + 124 项**；全部门禁/抽查跑完后复核 `git diff` sha256 与产品指纹**不变**（验证期间产品字节零漂移），证据目录 **0 改动**。

复现命令同 §0，把「产品指纹」的排除正则保持一致（`p[01]-(verification|baseline)`）。

### D.1 五道门禁（最终态，绑定 `ebbac494…`）

| # | 门禁 | 命令 | 退出码 | 关键数字 | 与阈值对照 |
|---|---|---|---|---|---|
| G1 | 类型检查 | `pnpm -r run typecheck` | **0** | 5 包全 Done | 一致 |
| G2 | 全部单测 | `pnpm -r run test:unit` | **0** | **129 文件 / 1225 passed + 1 skipped** | 阈值 ≥1211 → **+14** |
| G3 | 构建 | `pnpm -r run build` | **0** | tsc×3 + vite 全 Done | 一致 |
| G4 | 官方清单 | `node scripts/gen-official-surface.mjs --check` | **0** | 16 类 / 436 成员 / 39 配置键，一致 | 一致 |
| G5 | 对齐报表 | `node scripts/gen-parity-report.mjs --check` | **0** | 475 成员 / **100.00%** / 78 动作 | 阈值 475/100.00%/78 → **一致** |
| G6 | 端到端 | `node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`（干净 DATA_DIR） | **0** | **68 passed（4.3m）** | 阈值 ≥68 → **达标** |

单测逐包：`contracts` 19 文件/231、`apps/web` 41/344、`packages/automation` 27/**333**、`apps/api` 42/**317 + 1 skip**（api 286 → 317 = +31，来自 facts/flaky/selection/locator-lint/serial/shard 等 P1 增量；automation 322 → 333）。
唯一 skip 仍是 `resolve-probe-default.test.ts` 的真实 Chromium 探针开关（skip ≠ 未验证：该探针在 round-1 已显式开启实跑 8/8，本轮无代码改动触及它）。

e2e 后 `git restore -- docs/verification/evidence` → `git status --porcelain -- docs/verification/evidence | wc -l` = **0**。

### D.2 抖动与纠正记录（一律先单跑复验，再定性）

| 事件 | 首次观测 | 单跑复验 | 定性 |
|---|---|---|---|
| 全量 unit #1（11:39，树 121 项 / `89e078d9…`） | **exit 1**：apps/api **79 例红**（16 文件），多为 `run did not reach passed/failed/cancelled/error` | 同树单跑 api 包 → **exit 0 / 42 文件 314 passed + 1skip**；且 `services/shard-merge.ts` 创建于失败前 263s（t22 正在写） | **在飞编辑造成的假红**（树随后 121 → 124），不是产品缺陷 |
| 全量 unit #2（11:47，树已稳 124 项） | **exit 1**：packages/automation 的 **`cli.integration`** 3 例红（`expect(open.exitCode).toBe(0)` 实得 1） | 单跑该文件 **9/9 passed，exit 0（10.96s）** | 已知抖动（官方 CLI 进程争用），复跑全绿；`pnpm -r` 默认 bail，导致本轮的 api 包未执行 |
| 全量 unit #3 | **exit 0**：129 文件 / 1225 passed + 1 skip | — | 采信本次 |
| 全量 e2e #1（12:04） | **exit 1**：**A8-1** 失败（该例耗时 2.0m），67 passed / 8.5m | 单跑 `a8-cli.spec.ts` → **2/2 passed（12.3s）** | 抖动（官方 CLI 浏览器争用）。**如实披露**：我在该轮 e2e 尚未结束时误执行了一次 `git restore docs/verification/evidence`（只动证据目录，A8-1 不读它；但不能排除加载干扰） |
| 全量 e2e #2（12:14，无干扰） | **exit 0：68 passed（4.3m）** | — | 采信本次；随后 restore → 证据目录 0 改动 |

### D.3 防放宽专项（t18 动了「0 项」判定，逐条给证据）

| # | 边界 | 观测（真实 API / 真实引擎） | 判定 |
|---|---|---|---|
| L1 | **分片 run 0 项** → 允许 passed + warning | `POST /runs {target:case, options:{shard:{current:2,total:2}}}`（用例只有 1 个成员）→ `status=passed`、`itemsCount=0`、`error=null`、`exitCode=0`；warnings：`本分片（2/2）没有成员：用例数 1 < 分片数 2，未调用引擎` | **PASS（放宽仅限分片）** |
| L2 | **非分片 run 0 项** → 必须仍 ENGINE_ERROR | 引擎直调（真实官方 CLI）：同一用例 + `options.selection={mode:'grep',grep:'__P1_NO_SUCH_TEST__'}`（非分片）→ `status=error`、`items=0`、`exitCode=1`、`error.code=ENGINE_ERROR`、`"官方 JSON 报告未包含任何 test 结果（0 项），拒绝伪造通过"` | **PASS（未被顺手放宽）** |
| L3 | **merge 失败/缺分片** → 只标 mergedPartial，不改判 run 状态 | 引擎直调：`options={shard:{1,2}, blobReport:true, mergeBlobDirs:[<不存在的目录>]}` → `status=passed`（**未因合并失败改判**）、`mergedPartial=true`、`mergedHtmlReport={files:1, blobCount:1, partial:true}`；warning：`分片合并不完整：部分分片缺 blob（缺失：…no-such-blob-dir），只合并了 1 个目录的 1 份 blob` | **PASS** |

### D.4 t7 其余 7 项回归（全部 PASS）

| # | 抽查项 | 关键观测 |
|---|---|---|
| R1 | lastFailed 真跑子集 / 空子集 422 | 全量 2 项（1 失败）→ lastFailed run **1 项且正是失败用例**；全绿目标再 lastFailed → **422 VALIDATION_FAILED** |
| R2 | clock 真推时间 | 对照页「未到期」passed；`clockInstall{fixed,2027-01-01T00:00:00Z}` + goto + 「已到期」+ `#now=2027-01-01` passed |
| R3 | flakyBudget 超限 | 无预算 → passed/flaky=1；`maxRate:0` → **failed + FLAKY_BUDGET_EXCEEDED**（`本次 flaky 率 100.00%（1/1）超过预算上限 0.00%`） |
| R4 | Fact Base 写/读/stale | 新事实 stale=false；换 domSignature → revision=2、旧快照进 history(1)；`capturedAt` 8 天前 → **stale=true / TTL_EXPIRED** |
| R5 | locatorLint=error 阻断 | 422 + `details[0].path="steps[1]"`；同用例 `off` → 202 且 run passed |
| R6 | changed 非 git → 422 真码 | **422 NOT_A_GIT_WORKTREE**（`规格目录不在 git 工作树内…请退回 lastFailed 择跑`） |
| R7 | stepOrigin 非 null | 契约 `{nlLine:12}` → **12**；历史裸 `7` → **7**；非法 `{nlLine:0}` → **null** |

### D.5 G 项：分片汇总端到端 —— **已覆盖（全部真跑，真实 API + 真实引擎 + 真实 Chromium）**

| # | 场景 | 观测（关键输出） | 判定 |
|---|---|---|---|
| G-1 | **全绿 2 分片批**（套件 4 用例，2 片各 2 个成员） | shard 1/2 passed（2 个 test 结果）、shard 2/2 passed（2 个 test 结果）；`run.shards=[{1/2, blobPath:"case-0/blob-report/report.zip", status:"passed"},{2/2, status:"passed"}]`；批收口时由 api 合并 → shard 2/2 产物新增 **`index.html`（522,682 字节，contentType=text/html）**；`GET /runs/{id}/artifacts/{aid}/content` → **200 / text/html / 522,415 字节**，正文以 `<!DOCTYPE html><html …` 开头 | **PASS** |
| G-2 | **部分合并**（失败用例落在前一分片，最后收口的分片全绿） | shard 1/2 **failed**（2 项，未被改判）、shard 2/2 passed（2 项）；两片 `mergedPartial=true`；shard 2/2 产物含 **`index.html`（527,030 字节，text/html）** + 报告资产；warnings：`分片合并不完整：分片 1/2 未跑绿（没有可合并的完整 blob）。各分片自己的 json 与产物原样保留，不因此改判 run 状态`、`分片合并完成：统一 HTML 报告（27 个文件，27 个已登记）可在产物里下载` | **PASS** |
| G-3 | **单项目 run 不产该产物** | run passed；产物 kinds=`[spec, json-report, other, stdout, stderr]`（**无 merged-html-report**）；`shards` / `mergedPartial` 字段均不出现（`null`） | **PASS** |
| G-4 | **边界：最后收口的分片自己失败** | 合并确实执行（warning 声称「统一 HTML 报告（36 个文件，36 个已登记）可在产物里下载」），但**两片产物端点轮询 12s 都取不到 `merged-html-report`**（V6-2 与 V7 两次独立复现）；两片 run 状态未被改判、`mergedPartial=true` | **FAIL → 记为非阻塞 finding F3**（见下） |

**F3（medium，非阻塞）：失败分片最后收口时，合并 HTML 只出现在 warning 文案里，产物端点取不到。**
- 复现：套件 4 用例（含 1 个必失败用例）跑 shard 1/2、2/2；当**失败用例所在分片最后收口**时，warning 写「统一 HTML 报告（36 个文件，36 个已登记）可在产物里下载」，但 `GET /runs/{id}/artifacts` 两片均无 `kind=merged-html-report`（轮询 12s 仍无）。
- 对照：同样的批里只要**最后收口的分片跑绿**（G-1 全绿批、G-2 部分合并批），合并产物 `index.html` 都正常登记并可下载。
- 影响：仅「批的最后一个分片自己失败」这一边界；run 状态不被改判、其它产物完整，但**文案与可下载事实不一致**（误导「报告可下载」）。
- 未定位到底层原因（不在本轮改动范围）：怀疑失败 run 的收口路径未把 `outcome.artifacts` 中的合并产物落库（`mergeShardBatchIfLast` 里 `collected.artifacts` 已并入 `outcome.artifacts` 并打出「已登记」）。建议 api-dev 修 F3 时一并加一条「合并产物必须能在产物端点取到」的真跑断言。

### D.6 本轮新增未覆盖项

1. **F3 的修复后复验**：见 §D.5（失败分片最后收口的合并产物可见性）——本轮只做取证，未复验修复（尚无修复）。
2. `flakyBudget.forbidRepeat`（连续两次真 flaky）仍未构造，沿用 §6.5。
3. 其余沿用 §6：P1 新面仍无 e2e 用例（六项端到端证据来自仓库外脚本）、NL→stepOrigin 的 HTTP 全链路、真实 4 分片、跨平台、A7/A8 外部进程、前端目视。

### D.7 结论：**放行（PASS）**，附 1 条非阻塞 finding（F3）

- 五道门禁在 **`ebbac494…` / 124 项** 上全部真跑且退出码 0：typecheck 5 包、unit **129 文件 / 1225 passed + 1 skip**（阈值 1211 → +14）、build、parity **475 / 100.00% / 78 动作**、e2e **68 passed（4.3m，阈值 68）**；e2e 后 `git restore` → 证据目录 **0 改动**；跑完复核 `git diff` sha256 与产品指纹**不变**。
- **防放宽 3 条全部 PASS**：分片 0 项 → passed + warning（`本分片（2/2）没有成员…未调用引擎`）；**非分片 0 项仍 `ENGINE_ERROR`**（`0 项，拒绝伪造通过`）；缺分片合并只标 `mergedPartial=true`、run 状态不变。
- **t7 七项回归全部 PASS**（lastFailed / clock / flakyBudget / FactBase / locatorLint / NOT_A_GIT_WORKTREE / stepOrigin）。
- **G 已覆盖**：全绿批与部分合并批都真实产出 `merged-html-report`（`index.html` 522,682 / 527,030 字节、text/html、下载 200）；单项目 run 不产该产物；跨 run `mergedPartial` 与 `run.shards` 正确且不掩盖失败分片。
- **唯一 finding：F3（medium，非阻塞）** —— 「最后收口的分片自己失败」时，合并 HTML 的 warning 文案与「产物端点能否取到」不一致（取不到）。影响仅限该边界，不改判任何 run 状态、不丢其它产物；建议 api-dev 修复并补真跑断言后再复验。
- **判定：P1 放行**（F3 作为后续小修项，不阻塞）。前置条件提醒：本轮所有数字绑定 `ebbac494…`（HEAD `dad5e68` + 61 改动 + 63 新增 = 124 项）；若之后还有提交，应按最终提交态**至少重跑 unit + e2e** 再沿用本结论。

