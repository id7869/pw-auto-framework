# P1/P2 交付说明（N3 副作用断言 / N2 矩阵探针 / C1 控制器 / 预检 browser 腿 / P2 看板与控件档案）

> 对应任务：t30（C1）、t31（度量看板）、t32（控件能力档案）、t36（探针真实执行器）、t37（预检 browser 腿 opt-out）+ t33（本文与 skill 收口）+ t48/t49/t50（口径修订：E1 方向、只读度量端点、前端切端点）。
> 纪律：字段名 / 端点 / 错误码全部到代码与本轮实测里核对过；**未做到的写在 §6**，不美化。
> 交付形态：同一工作树、**未 commit**。
> **时效口径（t51 / 评审 B3·M2 整改）**：t48（E1 方向 + 矩阵 ref 精确解析）、t49（后端 `GET /api/v1/metrics`）、t50（前端切到该端点）之后，本文「度量没有全库端点」「E1 = `verdict=channel`」两处口径已变，**已在正文就地更正**；其余「未做」项仍以 §6 为准。

## 0. 结论（一句话）

P1/P2 的五项能力都落地了，但**三条口径限制必须一起读**：
1. **度量：闭环率已改读后端端点，其余仍是前端窗口聚合**（最近 100/200/300 次运行）。t31 当轮后端**没有** `/api/v1/metrics`（只有 service 内的 `AUTO_CLOSE_RATE_SQL` / `autoCloseRate()`）；**t49 已加只读 `GET /api/v1/metrics`（用例链路、全库），t50 前端切到该端点**。所以现在「闭环率 = 全库口径，其余三类 = 窗口口径」，**窗口 ≠ 全库**；
2. **C1 的取证能力分两段**：t30 只有判定与编排（矩阵缺失 → `stopped(no_attribution)`），**t36 接入真实探针后**才会自己触发一次 `POST /probe` 取证再判；
3. **`proxyMode` 已在预检侧实现、运行侧未接**：`runOptions.preflight.proxyMode = system|direct` 会真正改变 browser 腿的探测档位（`direct` 时只探 direct 档，并给出「绕代理」的中文 fixHint）；但**运行期**（Playwright `use.proxy`）尚未消费该开关，真实代理环境也未验证。

## 1. 交付总览（能力 → 入口 → 判据）

| 能力 | 入口 | 机器判据 / 落地物 |
|---|---|---|
| **N3 副作用断言**（P1-1） | steps 的 `expectNetworkSideEffect` / `expectDomMutation` | 断言「有没有产生业务请求 / 可见文本有没有变」；官方 `waitForRequest` / `waitForFunction` 收敛 |
| **N2 矩阵探针**（P1-2 / t36） | `POST /api/v1/runs/{runId}/probe`、`GET /api/v1/runs/{runId}/contrast-matrix` | 四通道真驱动浏览器；矩阵 `verdict` = `channel`/`unstable`/`noContrast`；幂等常驻；不可用 501 |
| **C1 升级控制器**（P1-4 / t30） | `POST /api/v1/runs/{runId}/escalate` → **202 + decision** | `fromChannel`/`nextChannel`/`round`/`dimension`/`signals`/`reason`/`missingEvidence`/`budget`/`report`/`nextAction`；`frozen` → 409 `CHANNEL_EXHAUSTED` |
| **预检 browser 腿**（P1-3 续 / t37） | `PW_PREFLIGHT_BROWSER`（缺省开，**opt-out**） | 首次探测 fire-and-forget（当次 `warn`），后台 60s 缓存后同 origin 会拿真结论（真失败 → `422 PREFLIGHT_FAILED`） |
| **度量看板**（P2 / t31；t49/t50 改口径） | `#/metrics`（前端路由；闭环率读 `GET /api/v1/metrics` —— t49 新增的只读端点） | 四类指标：自动闭环率（**用例链路、全库**，来自端点）/ 产品结论误判率 / 同层循环违规率 / 通道矩阵复用率（后三类仍是前端窗口）；分母 0 → 「未采集」`null` |
| **控件能力档案**（P2 / t32） | 矩阵落库后自动写 `control_profiles`；`GET /api/v1/runs/{runId}/control-profile` | 无档案 200 + `available=false` + 原因；`source='manual'` 不被覆盖 |

## 2. 每阶段文件落点

| 阶段 | 文件（新增 / 修改） |
|---|---|
| **t30 C1** | 新 `apps/api/src/services/escalation.ts`（`decideEscalationRound` 纯判定 / `runEscalationRound` 编排 / `AUTO_CLOSE_RATE_SQL` / `autoCloseRate`）；新 `apps/api/src/__tests__/escalation-controller.test.ts`（10 例）；改 `services/runs.ts`（`escalateRound`）、`routes/regression.ts`（`POST /runs/:runId/escalate`） |
| **t31 看板** | 新 `apps/web/src/pages/MetricsPage.tsx`、`apps/web/src/lib/metrics.ts`、`apps/web/src/components/MetricsPanels.tsx`；改 `apps/web/src/lib/hash-router.ts`（`metrics` 路由 + NAV 第 11 项）、`apps/web/src/app.tsx`、`apps/web/src/api/types.ts` |
| **t32 控件档案** | 迁移 **v15**（新表 `control_profiles` + `idx_control_profiles_system`，**不写 facts 表**）；改 `apps/api/src/repositories/facts.ts`（`recordControlProfile` / `getControlProfile` / `listControlProfiles`）、`apps/api/src/services/facts.ts`（`controlFingerprintOf` / `channelsFromMatrix` / `suggestChannelOf`）、`services/runs.ts`（probe 后写回）、`routes/runs.ts`（`GET …/control-profile`）；新 `__tests__/control-profile.test.ts`（7 例） |
| **t36 探针** | 新 `apps/api/src/services/contrast-probe-playwright.ts`（四通道真执行器 + `ensureAvailable`/`unavailableReason`）；改 `services/container.ts`（`PW_CONTRAST_PROBE` 开关）、`services/runs.ts`（probe 可用性守卫 / 幂等回放）、`services/escalation.ts`（`probeMatrixOf` 自动取证）；新 `__tests__/contrast-probe-playwright.test.ts` 等 17 例 |
| **t37 预检** | 改 `apps/api/src/services/preflight.ts`（`isBrowserProbeEnabled` opt-out + `NODE_ENV=test` 守卫 + `refresh` 注入点）；新 `__tests__/preflight-browser-default.test.ts`（5 例） |
| **t33 文档** | 改 `skills/pw-auto-test/SKILL.md`（§19 摘要补 N3/N2/C1 + browser 腿真实行为）、`references/p0-gates.md`（§19.4/§19.5/§19.6 改写 + 新 §19.9）、`templates/probe-matrix.md`、`templates/evidence-gate.md`；新本文 |

## 3. 验收命令与实测

> 口径：**本轮（t33）只改了 5 个文档（4 改 1 新）**，没有动代码；下面「来自各任务」的数字来自对应任务的验收记录，本轮**未重跑**全量套件（如实标注，不冒充）。

| # | 命令 | 结果 | 来源 |
|---|---|---|---|
| G1 | `pnpm --filter @pw-auto/contracts run test:unit` | 26 文件 / **322 passed** | t30 记录 |
| G2 | `pnpm --filter @pw-auto/api run test:unit` | 61 文件 / **507 passed + 1 既有 skip** | t37 记录 |
| G3 | `pnpm --filter @pw-auto/api run typecheck` | exit **0** | t37 记录 |
| G4 | `pnpm --filter @pw-auto/web run typecheck` + `test:unit` | 0 错误 / 45 文件 **401 passed** | t31 记录 |
| G5 | `pnpm run test:e2e` | **68 passed / 0 failed** | t21 实跑 + `--list` = 68 tests in 21 files |
| G6 | `wc -l skills/pw-auto-test/SKILL.md` | **291 行**（≤400 门禁；明细在 references） | 本轮实测 |
| G7 | `node scripts/gen-parity-report.mjs --check` | exit **0**（475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 **85**） | 生成物门禁 |

**t37 的 e2e 开销实测**（不是推断）：同进程连续 5 次 `POST /api/v1/runs`，`PW_PREFLIGHT_BROWSER=off` 单次 `[74,50,47,44,42]` ms；缺省（启用）`[364,56,104,122,85]` ms —— 首次 +290ms，之后每次 +40~80ms，总 +16%；**无红灯变化**（首次仍 warn，浏览器不可用仍 unavailable→warn）。

## 4. 回滚点（每项独立）

| 能力 | 开关级回滚（不动代码） | 代码级回滚 |
|---|---|---|
| N3 断言 | 不写这两个 step 即零影响（纯追加动作） | 删 `actions.ts` 两条 + emitter 两段 + 契约测试 |
| N2 探针 | `PW_CONTRAST_PROBE=off` → `POST /probe` 回 **501**，不伪造矩阵 | 删 `services/contrast-probe-playwright.ts`；`container.ts` 不注入工厂 |
| C1 控制器 | 不调 `POST /runs/{id}/escalate` 即不触发（t20/t22 的重跑门禁仍独立生效） | 删 `services/escalation.ts` + `routes/regression.ts` 那条路由 |
| 预检 browser 腿 | `PW_PREFLIGHT_BROWSER=off`（回到「只 warn」） | 删 `isBrowserProbeEnabled` 接线，探针固定 unavailable |
| 度量看板 | 前端路由：摘掉 NAV 项 + `metrics` 路由即下线（t50 后前端还会调只读 `GET /api/v1/metrics`；摘页面不影响该端点，它只读、无副作用） | 删 `pages/MetricsPage.tsx` / `lib/metrics.ts` / `components/MetricsPanels.tsx`；`GET /api/v1/metrics` 独立存在，要撤需单独删 `routes/metrics.ts` + `services/metrics.ts` |
| 控件档案 | 不回滚也不影响 run（写入失败不阻断 probe；读不到回 `available=false`） | 删 `recordControlProfileFromMatrix` 调用 + 路由；**迁移 v15 不要 DROP**（留空表最安全） |

## 5. 口径速查（最容易读错的五条）

1. **两类口径要分开说**：`#/metrics` 的**自动闭环率**读 `GET /api/v1/metrics`（t49；用例链路、**全库**）；其余三类才是「最近 100/200/300 次运行」的**窗口**聚合。把窗口数字当全库结论 = 错，把全库闭环率说成窗口值同样错。
2. **C1 分两段**：t30 只有判定/编排（缺矩阵 → `stopped(no_attribution)`），t36 起会自己补跑 probe 再判；历史决策里的 stopped 不代表现在还会 stop。
3. **矩阵是常驻证据**：`POST /probe` 幂等（已有矩阵直接回放），不可用时 **501 且不落半成品**——「501」不等于「全通道失败」。
4. **预检 browser 腿是 opt-out**：缺省开；首次建 run 拿不到结论是 `warn`（后台探测中），缓存命中后才是真结论。
5. **E1 可由矩阵直接提供，但方向按结论区分**（t48）：`contrastMatrixRef` 写 `matrix:<runId>` / `run:<runId>` / `case:<caseId>`（裸 id 先 run 再 case）；`productDefect` 要「全通道失败」、`automationChannel` 要「存在可通过通道」（**不是一律 `verdict=channel`**）；矩阵不可用时**不要伪造 E1**。

## 6. 未达成 / 未做（不得美化）

| 项 | 现状 | 依赖 / 建议 |
|---|---|---|
| **控件级视觉基线** | **未做**（未见实现；证据门 E2 仍靠接口/后端产物，视觉基线只有页面级 `expectScreenshot`） | 下一轮：控件级截图基线 + 与 `control_profiles` 关联 |
| **运行期代理开关未接 + 真实代理环境未验证** | 预检侧 `proxyMode` **已实现**（`system` 或 `direct` 改变探测档位、`direct` 只探 direct 档）；**运行期** `use.proxy` 未消费该开关；真实代理环境未实跑 | P1-3 续：运行期接 `proxyMode` + 在真实系统代理环境跑一遍矩阵 |
| **指标无全库端点** → **已由 t49/t50 解决** | t33 当轮：后端只有 `AUTO_CLOSE_RATE_SQL` / `autoCloseRate()`，`GET /api/v1/metrics` 不存在。**现状**：只读端点 `GET /api/v1/metrics` 已实施（用例链路、全库；`failedCases=0` → `rate=null`，不编 0%），前端闭环率已切到该端点 | 剩余：其余三类指标仍无全库端点（目前是窗口口径） |
| **C1 无自动定时触发** | 只有端点驱动（`POST /runs/{id}/escalate`）；没有「失败后自动排期」的调度器 | P1-4 续：失败终态后自动触发一次 |
| **矩阵依赖本机 chromium** | 探针用官方自带 chromium；跨机器/跨版本没有常量或基线比对 | 记录 binary/version 到矩阵元数据后再谈跨机复用 |
| **`e2e` 未重跑本轮** | 68/0 是 t21 的实跑结果；t33 只改文档，未重跑 | 收口轮统一复跑 |

## 7. 复核入口（照抄可跑）

```bash
cd pw-auto-framework

# 文档门禁：SKILL.md 行数（≤400）与关键词
wc -l skills/pw-auto-test/SKILL.md
grep -n "expectNetworkSideEffect\|contrast-matrix\|/escalate\|PW_PREFLIGHT_BROWSER" skills/pw-auto-test/SKILL.md | head

# 生成物一致性（不许手改）
node scripts/gen-parity-report.mjs --check     ; echo "G7=$?"

# 探针 / C1 / 档案 的真实端点（需 API 在跑）
API=${PW_API_BASE:-http://127.0.0.1:8787}
curl -s -X POST "$API/api/v1/runs/$RUN_ID/probe" -H 'content-type: application/json' -d '{}'
curl -s "$API/api/v1/runs/$RUN_ID/contrast-matrix"
curl -s -X POST "$API/api/v1/runs/$RUN_ID/escalate" -H 'content-type: application/json'
curl -s "$API/api/v1/runs/$RUN_ID/control-profile"
```
