# P1/P2 全量门禁验证报告（任务 t34）

> 执行者：verifier（门禁验证员）。只读源码、只跑命令，未改任何源码 / 断言 / 生成物；除本文件外工作树无新增改动（见 §6）。
> 判定纪律：全部结论取自实跑 exitCode 与真实输出；有红即如实记录并定位归属，不把「部分通过」写成通过。

## 0. 验证上下文

| 项 | 值 |
|---|---|
| 工作树 | C:/dsh-workspace/branch1/pw-auto-framework（工作区根） |
| HEAD | a7653e7 fix(automation): agents 恢复模块的 --prompts 警告文案与契约测试对齐 |
| 未提交改动 | 109 项（62 改 + 47 新增），来自 P0（t1–t25）与 P1/P2（t26–t33、t36、t37）；tests/e2e 0 改动 |
| 环境 | Windows / node v24.22.1 / pnpm 11.22.0 / @playwright/test 1.65.0 / vitest 5.1.0 |
| 执行时间 | 2026-12-09 16:17–16:40（Asia/Shanghai），六类门禁串行执行 |
| 计划依据 | docs/AUTONOMY_PLAN_V2.md §9 验收指标 + §10 分阶段（P1-1 N3 / P1-2 N2 / P1-4 C1 / P2）；命令口径见 docs/AUTONOMY_DELIVERY_P1P2.md §3 |

## 1. 门禁总表（命令 / exitCode / 摘要 / 失败归属）

| 序号 | 命令 | exitCode | 摘要 | 失败归属 |
|---|---|---|---|---|
| G1 | `pnpm typecheck` | **0** | 5 个 workspace 项目（contracts / tests-e2e / automation / web / api）全 `Done`，0 TS 错误 | 无失败 |
| G2 | `pnpm test:unit` | **0** | **162 文件 / 1605 passed + 1 skipped**；逐包：contracts 26/322、web 45/401、automation 30/375、api 61/507+1skip | 无失败 |
| G3 | `pnpm build` | **0** | contracts / automation / api `tsc -p` 全 `Done`；web `vite build` `Done`（index js 779.82 kB / gzip 227.49 kB），仅 chunk>500 kB 警告 | 无失败 |
| G4 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 85 个）`（83 → 85 为 t26 新增 N3 两动作） | 无失败 |
| G5 | `node scripts/gen-web-step-meta.mjs --check` | **0** | `一致：apps/web/src/api/step-meta.generated.ts` | 无失败 |
| G6 | `pnpm test:e2e` | **1** | **39 passed / 21 failed / 8 did not run（3.9m，68 用例，21 spec，workers:1 / retries:0）**；P1 基线 68 passed | **t37（主责，缺省启用 browser 腿）＋ t29（direct 档探测实现）**；详见 §3 |

**结论（不得美化）：六类门禁 5 绿 1 红，未达「全绿」，本轮不得宣称通过。**

**round-2 复验（§8，t38 修复 direct 档之后）：六类门禁 6/6 全绿，e2e 68 passed / 0 failed（5.7m）= P1 基线 68；§1–§7 保留 round-1 的 21 条红与根因定位作为历史留痕。**
唯一红灯是 G6：21 条 e2e 失败同源单因 —— 预检 browser 腿缺省启用后，direct 档探测恒失败，导致同一 origin 的后续建 run 全被 422 PREFLIGHT_FAILED 拦掉（§3）。

## 2. 逐条明细（G1–G5）

### G1 `pnpm typecheck` → 0
```
$ pnpm -r run typecheck   (Scope: 5 of 6 workspace projects)
packages/contracts / tests/e2e / packages/automation / apps/web / apps/api 全 → Done
```

### G2 `pnpm test:unit` → 0（162 文件 / 1605 passed + 1 skipped）

| 包 | 文件 | 用例 | Duration |
|---|---|---|---|
| packages/contracts | 26 | 322 passed | 3.45s |
| apps/web | 45 | 401 passed | 4.27s |
| packages/automation | 30 | 375 passed | 208.62s |
| apps/api | 61 | 507 passed + 1 skipped (508) | 65.37s |
| **合计** | **162** | **1605 passed + 1 skipped** | — |

### G3 `pnpm build` → 0
```
packages/contracts / packages/automation / apps/api: tsc -p → Done
apps/web: vite build → Done（196 modules；index js 779.82 kB / gzip 227.49 kB）
(!) Some chunks are larger than 500 kB after minification.  ← 警告，不改变退出码
```

### G4 / G5 → 均 0
- G4：`[gen-parity-report] 一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 85 个）`
- G5：`[gen-web-step-meta] 一致：apps/web/src/api/step-meta.generated.ts`

## 3. G6 e2e 失败详情与归属

### 3.1 计数：68 = 39 passed + 21 failed + 8 did not run
- 8 did not run 全部来自 a19-auth.spec.ts（该文件 `test.describe.configure({ mode: serial })`：首例 A19-0 失败后，同组 8 例未执行，属中止而非失败）。
- `retries: 0`、`workers: 1`、`reuseExistingServer: false` 均未放宽；tests/e2e 零改动、用例总数仍 68（未删未 skip）。

### 3.2 21 条失败清单（全部同一错误）

**统一错误**：`ApiError: 422 PREFLIGHT_FAILED ... （红灯腿：browser）`，抛在 `tests/e2e/support/api.ts:108` 的 `unwrap`，调用点 `createRun`（`tests/e2e/support/api.ts:223`）。

| # | 用例（spec:line） | # | 用例（spec:line） |
|---|---|---|---|
| 1 | a10-security.spec.ts:39 S1 密钥不出现 | 12 | a14-nl-api.spec.ts:285 A14-2 |
| 2 | a10-security.spec.ts:140 S4 命令注入 | 13 | a17-skill-harness.spec.ts:269 A17-3 |
| 3 | a10-security.spec.ts:200 S6/S7 | 14 | a18-legacy.spec.ts:49 A18-1 |
| 4 | a11-errors.spec.ts:85 A11-2 | 15 | a19-auth.spec.ts:138 A19-0 |
| 5 | a11-errors.spec.ts:144 A11-3 | 16 | a2-contract.spec.ts:23 A2 |
| 6 | a11-errors.spec.ts:181 A11-4 | 17 | a4-suite.spec.ts:90 A4 负路径 |
| 7 | a11-errors.spec.ts:242 A11-5 | 18 | a5-history-artifacts.spec.ts:33 A5-1 |
| 8 | a12-idempotency.spec.ts:20 A12-1/2 | 19 | a5-history-artifacts.spec.ts:94 A5-2 |
| 9 | a12-idempotency.spec.ts:79 A12-3 | 20 | a6-regression.spec.ts:34 A6 基线对比 |
| 10 | a13-repair-regressions.spec.ts:24 A13 | 21 | a6-regression.spec.ts:145 A6-flaky |
| 11 | a14-nl-api.spec.ts:98 A14-1 | | |

### 3.3 根因（已复现，可逐步重跑）

**一句话**：preflight 的 browser 腿缺省启用后，direct 通道格用 `proxy: { server: "direct://" }` 起 chromium，本机实测该写法等于「走系统代理且连不上」→ 该格 `probed=true, ok=false` → 腿 fail → `verdict=fail` → 之后同一 origin 的每次建 run 都是 422。

**证据 1（端到端复现）**：起 fixture（127.0.0.1:4175）+ API（8799，临时数据目录），建一个首步 `goto http://127.0.0.1:4175/` 的用例，连续两次 POST /runs：
```
run1 → 202（首次探测进行中 → 按未探测处理 → warn，放行）
等待 12s（后台探测完成并落 60s 缓存）
run2 → 422 {"code":"PREFLIGHT_FAILED", "...红灯腿：browser"}
  details[0]: 浏览器通道不可用：chromium/headless/direct。先按案例 B 二分：拿 direct（绕代理）复跑这一格……
```

**证据 2（direct 格实现缺陷，直接对比）**：对同一可达地址 `http://127.0.0.1:4175/`：
```
chromium.launch({ headless: true, proxy: { server: "direct://" } }) → page.goto 报 net::ERR_PROXY_CONNECTION_FAILED
chromium.launch({ headless: true })                                  → 打开同一 URL 正常
```
即：`direct://` 不是「绕过代理」，而是让 chromium 去连系统代理（127.0.0.1:7890 之类）并失败。实现位置：`apps/api/src/services/preflight.ts:530-536`（`...(cell.proxy === "direct" ? { proxy: { server: "direct://" } } : {})`）。

**机制（读码定位）**：
- `apps/api/src/services/preflight.ts:344-365` `checkBrowser`：`probed && !ok` → 该格失败；`probedFailures.length > 0` → 腿 `fail`；
- `apps/api/src/services/preflight.ts:495-519`：首次探测返回 `unavailable:true`（当次 warn），后台完成后写 60s 缓存；缓存命中即返回 `ok:false, probed:true`；
- `apps/api/src/services/preflight.ts:599-601`：`verdict` 只看 `fail` 腿 → 建 run 前 422（`services/runs.ts` 的预检门禁）。

**证据 3（因果对照，同一棵树只改一个开关）**：`PW_PREFLIGHT_BROWSER=off` 跑同一条失败 spec：
```
PW_PREFLIGHT_BROWSER=off node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts tests/e2e/specs/a10-security.spec.ts
→ 5 passed (15.5s)   // 默认开启时该 spec 为 1 passed / 3 failed
```
→ 红灯由 browser 腿「缺省启用 + direct 格探测失败」造成，与用例本身、与 P0 的其它能力无关。

### 3.4 是否本轮引入：**是（本轮引入的回归）**

| 判定依据 | 事实 |
|---|---|
| 基线对照 | t24 收口时六类全绿、e2e **68 passed**（当时 browser 腿缺省关，恒 warn） |
| 本轮改动 | **t37** 把 browser 腿改为缺省启用（`isBrowserProbeEnabled` 缺省 true，`apps/api/src/services/preflight.ts:441-447`）；**t29** 把 direct 档探测实现为 `proxy:{server:"direct://"}`（同文件 :530-536） |
| 失败覆盖面 | 21 条失败**全部**是 `422 PREFLIGHT_FAILED / 红灯腿 browser`，无第二种错误；全部发生在「同 origin 第二次及以后建 run」 |
| 反证 | 仅把开关设为 off，同 spec 立即 5 passed；tests/e2e 零改动、用例数 68 不变 |
| 结论 | 非既有失败，是 P1/P2 本轮把 browser 腿从「warn」改成「硬拦」后暴露的 direct 档实现缺陷；t37 的交付说明里「e2e 没有红灯变化」的结论**被本次全量实跑推翻**（当时只测了建 run 耗时，没有跑全量 e2e） |

### 3.5 与 P1 基线对照

| 指标 | P1 基线（2026-12-08） | 本轮实测（2026-12-09） | 差异 |
|---|---|---|---|
| spec 数 | 21 | 21 | 一致 |
| 用例总数 | 68 | 68 | 一致（未删未跳） |
| passed | 68 | **39** | **-29** |
| failed | 0 | **21** | +21（同源单因） |
| did not run | 0 | **8**（a19 serial 组） | +8（中止，非失败） |
| retry / flaky | 0 | 0（`retries:0`） | 一致 |

## 4. 归属汇总

| 门禁 | 结果 | 归属任务 | 修复方向（建议，未自行修改） |
|---|---|---|---|
| G1 typecheck | 绿 | — | — |
| G2 unit（162 / 1605+1） | 绿 | — | — |
| G3 build | 绿 | — | — |
| G4 / G5 生成物 --check | 绿 | — | — |
| G6 e2e（39/21/8） | **红** | **t37**（platform-dev，缺省启用 browser 腿，把 warn 变成硬拦）＋ **t29**（platform-dev，direct 档 `direct://` 实现） | ① direct 格不要再传 `proxy:{server:"direct://"}`：实测不传 proxy 即可直连（或显式 bypass 列表）；② 探测失败与「浏览器环境不可用」继续区分（unavailable→warn）；③ 修完必须重跑 `pnpm test:e2e` 全量，不允许用 `PW_PREFLIGHT_BROWSER=off` 或改 tests/e2e 绕过 |

## 5. 未达成 / 不得美化

1. **六类门禁未全绿**：G6 21 条失败，阻塞 P1/P2 收口。
2. **失败性质**：本轮引入（t37 + t29），不是既有失败；修复前 `pnpm test:e2e` 会稳定红（复现步骤见 §3.3）。
3. **未做**：未重试到过、未 skip、未改断言、未改 tests/e2e、未改源码；`PW_PREFLIGHT_BROWSER=off` 只用于**因果对照**（单独跑 a10），不作为门禁结果。
4. **G4 动作数 83 → 85**：t26 新增 N3 两动作（expectNetworkSideEffect / expectDomMutation），生成物一致，不是漂移。

## 6. 工作树与复原

- e2e 按设计重写 `docs/verification/evidence/**`（已跟踪），跑完已 `git checkout -- docs/verification/evidence` 复原；`git status --porcelain -- docs/verification` = **0 行**。
- 复现用的临时 API / fixture 进程均在系统临时目录，已全部 kill；未在仓库留日志或临时文件。
- 工作树入场与结束均为 **109 项**；本任务唯一写盘文件即本报告；未 commit、未改源码 / 断言 / 生成产物、未引入依赖。

## 7. 复核命令

```bash
cd pw-auto-framework
pnpm typecheck                              ; echo "G1=$?"
pnpm test:unit                              ; echo "G2=$?"   # 162 文件 / 1605 passed + 1 skipped
pnpm build                                  ; echo "G3=$?"
node scripts/gen-parity-report.mjs --check  ; echo "G4=$?"
node scripts/gen-web-step-meta.mjs --check  ; echo "G5=$?"
pnpm test:e2e                               ; echo "G6=$?"   # 当前 1：21 条 422 PREFLIGHT_FAILED（红灯腿 browser）
```

红灯最小复现（不跑全量 e2e）：

```bash
node tests/e2e/fixtures/server.mjs --port 4175 &
PW_PORT=8799 PW_DATA_DIR=/tmp/pw-repro node apps/api/src/main.ts &
CID=$(curl -s -X POST http://127.0.0.1:8799/api/v1/cases -H "content-type: application/json" \
  -d "{'name':'repro','steps':[{'id':'st_1','action':'goto','url':'http://127.0.0.1:4175/'}]}" | node -pe "JSON.parse(require('fs').readFileSync(0)).data.id")
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://127.0.0.1:8799/api/v1/runs -H "content-type: application/json" -d "{'target':{'kind':'case','caseId':'$CID'}}"   # 202
sleep 12
curl -s -X POST http://127.0.0.1:8799/api/v1/runs -H "content-type: application/json" -d "{'target':{'kind':'case','caseId':'$CID'}}"   # 422 PREFLIGHT_FAILED
```

## 8. round-2 复验（t39，t38 repair 之后，2026-12-09 17:03–17:20）

> 本节是**当前口径**；§1–§7 的 39 passed / 21 failed 是 round-1 历史留痕，不再是最终结论。

**结论：六类门禁 6/6 全绿（exitCode 全 0），e2e 68 passed / 0 failed（5.7m）与 P1 基线 68 一致。**

### 8.1 修复点（t38，已核对代码）

- `apps/api/src/services/preflight.ts:542`：direct 档由 `proxy: { server: "direct://" }` 改为 `args: ["--proxy-server=direct://"]`（Chromium 官方真直连写法）。函数头已写 A/B/C/D 实测记录，防止被改回。
- 新增 `apps/api/src/__tests__/preflight-browser-real.test.ts`（真 chromium + 本地 fixture，断言 probed=true / ok=true / detail 含「direct 档可达」且不含 ERR_PROXY_CONNECTION_FAILED）。
- 未关 browser 腿、未设 `PW_PREFLIGHT_BROWSER=off`、`unavailable ≠ fail` 语义未动、`tests/e2e` 零改动。

### 8.2 六类门禁（round-2）

| 序号 | 命令 | exitCode | 摘要 | 失败归属 |
|---|---|---|---|---|
| G1 | `pnpm typecheck` | **0** | 5 个 workspace 项目全 `Done`，0 TS 错误 | 无失败 |
| G2 | `pnpm test:unit` | **0** | **163 文件 / 1606 passed + 1 skipped**；逐包：contracts 26/322、web 45/401、automation 30/375、api 62/508+1skip | 无失败 |
| G3 | `pnpm build` | **0** | contracts / automation / api `tsc` + web `vite build` 全 `Done`（仅 chunk>500 kB 警告） | 无失败 |
| G4 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 85 个` | 无失败 |
| G5 | `node scripts/gen-web-step-meta.mjs --check` | **0** | `一致：apps/web/src/api/step-meta.generated.ts` | 无失败 |
| G6 | `pnpm test:e2e` | **0** | **68 passed / 0 failed（5.7m，68 用例，21 spec，workers:1 / retries:0）** | 无失败（round-1 的 21 条红已由 t38 修复并在本轮复验） |

### 8.3 e2e 三轮对照

| 指标 | P1 基线（2026-12-08） | round-1（t34） | round-2（t39） |
|---|---|---|---|
| 用例总数 | 68 | 68 | **68** |
| passed | 68 | 39 | **68** |
| failed | 0 | 21（全部 422 红灯腿 browser） | **0** |
| did not run | 0 | 8（a19 serial） | **0** |
| 耗时 | 6.6m | 3.9m | 5.7m |
| retry / flaky | 0 | 0 | 0（`retries:0`） |

关键回归项取证（本轮日志实读）：
- `a10-security.spec.ts` 5/5 全 ok（round-1 有 3 条失败：S1 / S4 / S6-S7）；
- `a19-auth.spec.ts` A19-0 → A19-8 共 9 条全 ok（round-1 是 A19-0 失败 + 同组 8 条 did not run）；
- 本轮 e2e 日志中 `PREFLIGHT_FAILED` 出现 **0 次**（round-1 为 37 次）—— 422 静默绕行通道已关闭。

### 8.4 「是否本轮引入」的复核

round-1 判定「t37 缺省启用 + t29/t37 direct 档写法」导致的 21 条红**属本轮引入**；本轮只改 direct 档一行写法（`preflight.ts:542`），e2e 即从 39 passed / 21 failed 变为 **68 passed / 0 failed**，进一步证明：红灯是代码缺陷（`direct://` 被 Playwright 当代理地址），不是环境不可用，也不是 e2e 断言问题。

### 8.5 工作树与复原（round-2）

- 入场 111 项（t38 新增 `preflight-browser-real.test.ts` + 本报告），结束仍 **111 项**；`tests/e2e` 零改动。
- e2e 按设计重写 `docs/verification/evidence/**`，跑完已 `git checkout -- docs/verification/evidence` 复原；`git status --porcelain -- docs/verification` = **0 行**。
- 本任务唯一写盘文件即本报告；未 commit、未改源码 / 断言 / 生成产物。

## 9. 修复后最终树（t45：F1/F2/F3/F5 修复后全量复验，2026-12-10 09:34–09:50 CST）

> 本节是**最终口径**。§8（t39 round-2）的 163 文件 / 1606 passed 是修复前数字；t40（F1/F4）、t42（F2）、t43（F3）、t44（F5）落盘后重新实跑，本节数字全部来自本次执行，未沿用任何旧数字。

**结论：六类门禁 6/6 全绿（exitCode 全 0）；unit 164 文件 / 1624 passed + 1 skipped；e2e 68 passed / 0 failed（5.8m，21 spec）。四项额外取证全部找到对应测试，无「未取证」。**

### 9.1 验证上下文

| 项 | 值 |
|---|---|
| 工作树 | C:/dsh-workspace/branch1/pw-auto-framework |
| HEAD | `a7653e7` fix(automation): agents 恢复模块的 --prompts 警告文案与契约测试对齐 |
| 未提交改动 | 入场 112 项 / 结束 112 项（含本报告，未跟踪；`dist/**` 走 gitignore 不计）；`tests/e2e` 0 改动 |
| 环境 | Windows / node v24.22.1 / pnpm 11.22.0 / @playwright/test 1.65.0 / vitest 5.1.0 |
| 执行时间 | 2026-12-10 09:34–09:50（Asia/Shanghai），六类门禁串行；e2e 段 09:42–09:48:41 |

### 9.2 六类门禁（本轮实跑）

| 序号 | 命令 | exitCode | 摘要 | 失败归属 |
|---|---|---|---|---|
| G1 | `pnpm typecheck` | **0** | 5 个 workspace 项目（contracts / tests-e2e / automation / web / api）全 `Done`，0 TS 错误 | 无失败 |
| G2 | `pnpm test:unit` | **0** | **164 文件 / 1624 passed + 1 skipped**；逐包：contracts 26/322、web 45/401、automation 30/375、api 63/526+1skip | 无失败 |
| G3 | `pnpm build` | **0** | contracts / automation / api `tsc -p` 全 `Done`；web `vite build` `Done`（199 modules；index js 779.82 kB / gzip 227.49 kB），仅 chunk>500 kB 警告 | 无失败 |
| G4 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 85 个）` | 无失败 |
| G5 | `node scripts/gen-web-step-meta.mjs --check` | **0** | `一致：apps/web/src/api/step-meta.generated.ts` | 无失败 |
| G6 | `pnpm test:e2e` | **0** | **68 passed / 0 failed / 0 did not run（5.8m，68 用例，21 spec，workers:1 / retries:0）** | 无失败 |

unit 逐包明细（本轮）：

| 包 | 文件 | 用例 | 结果 |
|---|---|---|---|
| packages/contracts | 26 | 322 passed | 通过 |
| apps/web | 45 | 401 passed | 通过 |
| packages/automation | 30 | 375 passed | 通过 |
| apps/api | 63 | 526 passed + 1 skipped | 通过 |
| **合计** | **164** | **1624 passed + 1 skipped** | — |

与 §8.2（163 / 1606+1）的差异逐项对账：t40 新增 `attribution-probe-writeback.test.ts` 7 例 → 文件 +1、用例 +7；t42 escalation-controller +5；t43 evidence-gate-run +3；t44 escalation-controller +3 → 用例 +7+5+3+3 = **+18**，与 1624−1606 精确相符；skip 仍为 1（既有 skip，非本轮新增）。

### 9.3 四项额外取证（逐条给出测试名）

**(1) 生产 finalize 传 sources —— 已取证**
- 测试文件：`apps/api/src/__tests__/attribution-probe-writeback.test.ts`
- describe：`F1：finalize 路径构造并传入证据来源`
- 用例：`生产 finalize：preflight 直连对照进归因 → 失败项 dimension=environment / PROXY_INTERCEPTED（非 unknown）`
- 断言要点：preflight=warn 建 run（202）→ 等终态 → `directProbeFromPreflight(run.preflight)` 非空 → `items[0].attribution.dimension === 'environment'`、signals 含 `PROXY_INTERCEPTED`、且**不含** `NO_SIDE_EFFECT_INPUT`（证明没拿 0/false 冒充已采集）。
- 生产接线（只读核对）：`apps/api/src/services/runs.ts:2783-2784` —— `attributionSourcesForRun(this.projectRunEnhancements(stored.run))` → `withRunItemAttribution(outcome.items, attributionSources)`；定义在 `runs.ts:292`（directProbeFromPreflight）/ `runs.ts:305`（attributionSourcesForRun）。
- 本轮实跑：`✓ 生产 finalize：…`（verbose 112ms）。

**(2) C1 自动多轮 —— 已取证**
- 测试文件：`apps/api/src/__tests__/escalation-controller.test.ts`
- describe：`F2：一次调用自动跑完多轮（R0→R3）`
- 用例：`R0 失败 → 自动升 R1 后通过：status=passed，只跑 1 轮`（断言 status=passed、rounds 长度 1、rounds[0].channel=dispatch、nextRunId=run_1、调用序列 record→rerun）。
- 用例：`每轮都失败 → 自动跑满阶梯后冻结（R0→R1→R2→R3），不无限重跑`（rounds=[dispatch,coord,networkWait]、stopReason=budget_exhausted、3 次登记 + 3 次重跑）。
- 用例：`probe 触发后重算归因再判定：probe 前 unknown → probe 后 channel 并升级`。
- HTTP 端到端：同文件 describe `HTTP：POST /api/v1/runs/{runId}/escalate` → `一次 POST escalate 自动跑完阶梯：矩阵取证 → 每轮重跑 → 阶梯耗尽 409 CHANNEL_EXHAUSTED`。
- 本轮实跑：上述四条均 `✓`（verbose 1ms / 1ms / 412ms 等）。

**(3) 假 ref 被拒 —— 已取证**
- 测试文件：`apps/api/src/__tests__/evidence-gate-run.test.ts`
- describe：`证据门（HTTP）`
- 用例：`F3：假 ref（指向不存在的 run）→ EVIDENCE_MATRIX_REF_UNRESOLVED`（`contrastMatrixRef='matrix:run_does_not_exist'` + warn 档 → `evidenceGate.verdict='fail'`，violations 含该规则码）。
- 旁证（同文件）：`F3：用例完全没有矩阵却声明 E1 → EVIDENCE_MATRIX_REF_UNRESOLVED，提示先跑 probe`；`F3：真 ref 但矩阵没有可通过通道（verdict≠channel）→ EVIDENCE_MATRIX_NO_PASSING_CHANNEL`。
- 本轮实跑：`✓`（verbose 128ms / 85ms / 122ms）。

**(4) 闭环率 > 0 —— 已取证**
- 测试文件：`apps/api/src/__tests__/escalation-controller.test.ts`
- describe：`F5：自动闭环率按用例链路统计（旧口径结构性恒 0）`
- 用例：`失败 → 升级 → 重跑通过：闭环率 > 0（旧口径在同一份数据上是 0）`（closedCases=1 / failedCases=1 / rate=1，且同一份数据上旧口径 SQL 得 0 行）。
- 旁证：`未升级直接重跑通过 → 只进分母，不计入分子（口径不虚高）`（failedCases=2 / closedCases=1 / rate=0.5）；`升级了但一直没跑通 → 进分母不进分子（不美化）`（closedCases=0 / rate=0）。
- 本轮实跑：`✓`（verbose 12ms / 10ms / 10ms）。

> 取证方法补充：G2 已覆盖这 3 个测试文件（含在 api 63 文件 / 526 passed 内）；因 vitest 默认报告对快用例只汇总到文件级，另以 `--reporter=verbose` 单跑这 3 个文件取逐条用例名（**3 文件 / 34 passed，exitCode 0**），只读、未改任何断言。

### 9.4 e2e 与证据目录（写脏 → 复原）

- 入场：`git status --porcelain -- docs/verification` = 0 行；`git ls-files docs/verification/evidence` = **103** 个文件。
- 跑完：**93** 个证据文件被重写（状态 `M`，全部位于 `docs/verification/evidence/**`）。
- 复原：`git checkout -- docs/verification/evidence` → 结束 `git status --porcelain -- docs/verification` = **0 行**，仍为 **103** 个文件；`tests/e2e` 全程 0 改动。

### 9.5 纪律与工作树

- 本任务唯一写盘文件即本报告；未改源码 / 断言 / 生成产物、未 commit、未引入依赖。
- 工作树入场 112 项 / 结束 112 项（本报告自 round-2 起即为未跟踪文件，故计数不变）；`dist/**` 由 gitignore 排除。
- 额外执行的命令只有六类门禁 + 1 次 `--reporter=verbose` 取证（只读）；e2e 的 `PW_*` 开关未使用、未 skip、未 retry 到过。

### 9.6 复核命令

```bash
cd pw-auto-framework
pnpm typecheck                              ; echo "G1=$?"
pnpm test:unit                              ; echo "G2=$?"   # 164 文件 / 1624 passed + 1 skipped
pnpm build                                  ; echo "G3=$?"
node scripts/gen-parity-report.mjs --check  ; echo "G4=$?"
node scripts/gen-web-step-meta.mjs --check  ; echo "G5=$?"
pnpm test:e2e                               ; echo "G6=$?"   # 68 passed（5.8m，21 spec）
# 四项额外取证（逐条用例名；只读）
cd apps/api && pnpm exec vitest run src/__tests__/escalation-controller.test.ts src/__tests__/evidence-gate-run.test.ts src/__tests__/attribution-probe-writeback.test.ts --reporter=verbose
```

## 10. 第三轮修复后（t52，t48–t51 之后全量复验，2026-12-10 11:11–11:27 CST）

> 本节是**最新口径**。§9（t45）为第二轮 164 文件 / 1624 passed；t48（B1/M1/H1）、t49（B2 后端）、t50（B2 前端）、t51（B3/M2 文档）落盘后重新实跑，本节数字全部来自本次执行。

**结论：六类门禁 6/6 全绿（exitCode 全 0）；unit 165 文件 / 1677 passed + 1 skipped；e2e 68 passed / 0 failed（6.2m，21 spec）。五项取证全部找到对应测试/文档，无「未取证」。**

### 10.1 验证上下文

| 项 | 值 |
|---|---|
| 工作树 | C:/dsh-workspace/branch1/pw-auto-framework |
| HEAD | `a7653e7` fix(automation): agents 恢复模块的 --prompts 警告文案与契约测试对齐 |
| 未提交改动 | 入场 118 项 / 结束 118 项（含本报告，未跟踪；`dist/**` 走 gitignore 不计）；`tests/e2e` 0 改动 |
| 环境 | Windows / node v24.22.1 / pnpm 11.22.0 / @playwright/test 1.65.0 / vitest 5.1.0 |
| 执行时间 | 2026-12-10 11:11–11:27（Asia/Shanghai），六类门禁串行；e2e 段 ≈11:17:45–11:23:57（6.2m） |

### 10.2 六类门禁（本轮实跑）

| 序号 | 命令 | exitCode | 摘要 | 失败归属 |
|---|---|---|---|---|
| G1 | `pnpm typecheck` | **0** | 5 个 workspace 项目（contracts / tests-e2e / automation / web / api）全 `Done`，0 TS 错误 | 无失败 |
| G2 | `pnpm test:unit` | **0** | **165 文件 / 1677 passed + 1 skipped**；逐包：contracts 26/322、web 45/422、automation 30/375、api 64/558+1skip | 无失败 |
| G3 | `pnpm build` | **0** | contracts / automation / api `tsc -p` 全 `Done`；web `vite build` `Done`（199 modules；index js 783.29 kB / gzip 228.58 kB；css 25.65 kB），仅 chunk>500 kB 警告 | 无失败 |
| G4 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 85 个）` | 无失败 |
| G5 | `node scripts/gen-web-step-meta.mjs --check` | **0** | `一致：apps/web/src/api/step-meta.generated.ts` | 无失败 |
| G6 | `pnpm test:e2e` | **0** | **68 passed / 0 failed / 0 did not run（6.2m，68 用例，21 spec，workers:1 / retries:0）** | 无失败 |

unit 逐包明细（本轮）：

| 包 | 文件 | 用例 | 结果 |
|---|---|---|---|
| packages/contracts | 26 | 322 passed | 通过 |
| apps/web | 45 | 422 passed | 通过 |
| packages/automation | 30 | 375 passed | 通过 |
| apps/api | 64 | 558 passed + 1 skipped | 通过 |
| **合计** | **165** | **1677 passed + 1 skipped** | — |

与 §9（164 / 1624+1）的差异：**+1 文件 / +53 passed**。逐包对账：api 63/526 → 64/558（文件 +1、用例 +32，新增 `metrics-route.test.ts` 并扩写证据门/归因测试）；web 45/401 → 45/422（文件数不变、用例 +21）；contracts 26/322 与 automation 30/375 未变；skip 仍 1（既有 skip）。

### 10.3 五项取证（逐条给出测试名 / grep 结果）

**(1) B1：E1 方向按结论区分 —— 已取证**

- 文件：`apps/api/src/__tests__/evidence-gate.test.ts`（单测）
  - `E1 方向：productDefect 要「全通道失败」（B1）` › `全通道失败矩阵 + E2 → 通过`
  - `E1 方向：productDefect 要「全通道失败」（B1）` › `存在可通过通道（verdict=channel）→ 拒：那是通道问题，不是产品缺陷`（断言 `EVIDENCE_MATRIX_HAS_PASSING_CHANNEL`，文案含「全通道失败」「automationChannel」）
  - `E1 方向：automationChannel 要「存在可通过通道」（B1）` › `verdict=channel → 通过`
  - `E1 方向：automationChannel 要「存在可通过通道」（B1）` › `全通道失败（verdict≠channel）→ 拒`（`EVIDENCE_MATRIX_NO_PASSING_CHANNEL`）
  - `E3 / E4 / unstable 不要求通道矩阵（B1）` › `testData + E3 无 contrastMatrixRef → 结构校验通过`；`testData + E3 即使给了矩阵语境也不判方向`；`environment（E4）/ unstable 一直都不需要矩阵`
- 文件：`apps/api/src/__tests__/evidence-gate-run.test.ts`（HTTP 生产路径）
  - `productDefect + 全通道失败矩阵 + E2 → 门禁通过，运行保持 failed（B1 正确方向）`
  - `productDefect + 存在可通过通道（verdict=channel）→ EVIDENCE_MATRIX_HAS_PASSING_CHANNEL（B1）`
  - `automationChannel + verdict=channel → 门禁通过（通道问题的正确方向）`
  - `automationChannel + 全通道失败 → EVIDENCE_MATRIX_NO_PASSING_CHANNEL`
  - `testData(E3) 完全不给通道矩阵也过（B1：E3 不再被强制要求矩阵）`
- 本轮实跑：上述 10 条均 `✓`（api verbose 日志 0–305ms）。

**(2) M1：较早 run 的合法 ref 不再被误拒 —— 已取证**

- 单测：`apps/api/src/__tests__/evidence-gate.test.ts` › `矩阵 ref 精确解析（M1）` › **`较早 run 的合法 ref 不被误拒（旧实现只看最近 20 个 run 的第一份矩阵）`**（用例最新矩阵是 channel 形态、被引用的较早 run 是全失败形态，按 ref 精确取后通过）。
- HTTP：`apps/api/src/__tests__/evidence-gate-run.test.ts` › `证据门（HTTP）` › **`M1：较早 run 产出的矩阵，ref 仍精确命中（之后又跑过新的 run）`**。
- 旁证（同 describe）：`matrix:<runId> / run:<runId> 按该 run 取，不被「最近一份」盖掉；case:<caseId> 取该用例的`；`引用不存在的 runId → 解析不到 → EVIDENCE_MATRIX_REF_UNRESOLVED`；`裸 id 先按 runId 再按 caseId；同名时 runId 优先`；`ref 语法：matrix:/run:/case:/裸 id 都解析成候选，非法写法一律 null`。
- 本轮实跑：`✓`（0ms / 280ms）。

**(3) H1：生产 sources 回灌 network/state —— 已取证**

- 文件：`apps/api/src/__tests__/attribution-probe-writeback.test.ts`
- describe：`H1：生产 sources 的 network / state 由探针观测回灌`
  - `有网络副作用但没改变 DOM → 命中 EVENT_NOT_APPLIED（生产路径：probe → 重算 → 落库）`
  - `探针观测到 0 条请求 → 命中 NO_SIDE_EFFECT_INPUT（network 是观测到的 0，不是缺省）`
  - `纯函数：有观测才填 network/state；只有请求数、反推不出 DOM 时 state 保持缺省`
  - `没有观测时不臆造：归因仍是 unknown，note 逐条列出缺项（含「交互返回结果 / 目标状态变化」）`
- 本轮实跑：`✓`（180ms / 236ms / 2ms / 0ms）。

**(4) B2：GET /api/v1/metrics（后端）+ 看板改读端点（前端） —— 已取证**

- 后端 HTTP：`apps/api/src/__tests__/metrics-route.test.ts`（新文件，6 例）
  - `GET /api/v1/metrics（只读，闭环率按用例链路）` › `没有失败用例：rate=null（不编 0%），并给出分子/分母/unit=case 与说明字段`
  - 同 describe › `失败 → 升级 → 重跑通过：rate=1（>0），且旧的 run 级口径在同一份数据上恒 0`
  - 同 describe › `未升级直接重跑通过：只进分母，不计入分子（rate=0，不是 1）`
  - 同 describe › `只读：连续调用数字稳定且不产生新运行；非 GET → 405`
  - `口径只有一份（不另写统计逻辑）` › `metrics service 直接复用 escalation.ts 的生产 SQL / 除法 / 口径文案，不复制第二份 SQL`
  - 同 describe › `metrics 路由不写统计逻辑：只装配 service 并 sendData`
- 前端改读端点：
  - `apps/web/src/api/endpoints.test.ts` › `api/endpoints：路径、方法与合同字段` › **`度量端点：GET /api/v1/metrics，原样解包 data（不改口径）`**；旁证 `旧后端没有度量端点（404）→ 结构化错误，页面据此显示「未采集」`
  - `apps/web/src/lib/metrics.test.ts` › `lib/metrics：自动闭环率（数据源 = GET /api/v1/metrics，用例链路 / 全库）` › **`不再用本地 run 级公式：源码里没有 autoCloseMetric，口径指向端点`**
  - `apps/web/src/components/MetricsPanels.test.tsx` › `components/MetricsPanels：自动闭环率卡（端点口径，B2）` › `有数据：百分比 + 分子/分母 + 用例链路口径 + 数据来源 + 目标`；`端点无数据（failedCases=0）：显示「未采集」并说明闭环率不成立（不是 0%）`；`端点失败：未采集 + 错误码 + 明确不回退本地公式，不显示 0%`
- 本轮实跑：api metrics 6 例全 `✓`（1724ms / 649ms / 730ms / 96ms / 2ms / 1ms）；web 相关用例全 `✓`。

**(5) B3：文档「未达成」表述 —— 已取证（grep 结果）**

- `grep -n "未达成" docs/AUTONOMY_DELIVERY_P0.md` → **4 行**：`L19`（概览「未做」行）、`L186`（§6.1 标题「**未达成**」）、`L190`（「未达成的是验收线本身 … 不得声称达成」）、`L193`（「不能宣称 …——后者是**未达成**的验收线」）。
- 撤回旧声明的反证：`grep -rn "P0-2.{0,20}(已达|已达成)|已达.{0,10}P0-2" docs/` → **0 命中**（「已达 P0-2 验收线」旧表述已不存在）。
- 口径同源：`docs/AUTONOMY_DELIVERY_P0.md:186-193` 明确「手工 6 场景对照集（6/6 一致，4 可判 + 2 按纪律 unknown）≠ 方案 §10 的 6 个真实 run 回放」，并给出未达成的判据来源 `docs/AUTONOMY_PLAN_V2.md:336`；`skills/pw-auto-test/references/p0-gates.md:74` 有同一口径提醒。

> 取证方法补充：六类门禁的 G2 已覆盖上述全部测试文件；因 vitest 默认报告对快用例只汇总到文件级，另以 `--reporter=verbose` 单跑取证（只读、未改断言）：api 4 文件 / **63 passed**、web 3 文件 / **56 passed**，exitCode 均 0。

### 10.4 e2e 与证据目录（写脏 → 复原）

- 入场：`git status --porcelain -- docs/verification` = 0 行；`git ls-files docs/verification/evidence` = **103** 个文件。
- 跑完：**93** 个证据文件被重写（状态 `M`，全部位于 `docs/verification/evidence/**`）。
- 复原：`git checkout -- docs/verification/evidence` → 结束 `git status --porcelain -- docs/verification` = **0 行**，仍为 **103** 个文件；`tests/e2e` 全程 0 改动。

### 10.5 纪律与工作树

- 本任务唯一写盘文件即本报告；未改源码 / 断言 / 生成产物、未 commit、未引入依赖。
- 工作树入场 118 项 / 结束 118 项（本报告仍是未跟踪文件，故计数不变）；`dist/**` 由 gitignore 排除。
- 额外执行的命令只有六类门禁 + 2 次 `--reporter=verbose` 取证（只读）；e2e 未用 `PW_*` 开关绕过、未 skip / 未重试到过。

### 10.6 复核命令

```bash
cd pw-auto-framework
pnpm typecheck                              ; echo "G1=$?"
pnpm test:unit                              ; echo "G2=$?"   # 165 文件 / 1677 passed + 1 skipped
pnpm build                                  ; echo "G3=$?"
node scripts/gen-parity-report.mjs --check  ; echo "G4=$?"
node scripts/gen-web-step-meta.mjs --check  ; echo "G5=$?"
pnpm test:e2e                               ; echo "G6=$?"   # 68 passed（6.2m，21 spec）
# 五项取证（逐条用例名；只读）
cd apps/api && pnpm exec vitest run src/__tests__/evidence-gate.test.ts src/__tests__/evidence-gate-run.test.ts src/__tests__/attribution-probe-writeback.test.ts src/__tests__/metrics-route.test.ts --reporter=verbose
cd apps/web && pnpm exec vitest run src/api/endpoints.test.ts src/lib/metrics.test.ts src/components/MetricsPanels.test.tsx --reporter=verbose
grep -n "未达成" docs/AUTONOMY_DELIVERY_P0.md
```
