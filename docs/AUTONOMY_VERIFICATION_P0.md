# P0 全量门禁验证报告（AUTONOMY_PLAN_V2 · t9 round-1 + t17 round-2）

> 执行者：verifier（门禁验证员）。只读源码、只跑命令，未改动任何源码 / 断言 / 生成物；除本文件外工作树无新增改动（见 §6）。
> 判定纪律：以下结论全部取自实跑 exitCode 与真实输出；未把「部分通过」写成通过，有失败即如实标注并给出归属。

## 0. 验证上下文

| 项 | 值 |
|---|---|
| 工作树 | C:/dsh-workspace/branch1/pw-auto-framework（工作区根） |
| HEAD | a7653e7 fix(automation): agents 恢复模块的 --prompts 警告文案与契约测试对齐 |
| 未提交改动 | 71 项（49 改 + 22 新增），全部来自 t1–t15；tests/e2e 0 改动（见 §3.3） |
| 环境 | Windows / node v24.22.1 / pnpm 11.22.0 / @playwright/test 1.65.0 / vitest 5.1.0 |
| 执行时间 | 2026-12-09 12:11–12:40（Asia/Shanghai），各门禁串行执行（避免并发跑法干扰） |
| 计划依据 | docs/AUTONOMY_PLAN_V2.md §7 门禁（四道机器判）+ §10 分阶段验收；命令口径见 docs/AUTONOMY_DELIVERY_P0.md §3 |

## 1. 门禁总表（命令 / exitCode / 摘要 / 失败归属）

| 序号 | 命令 | exitCode | 摘要 | 失败归属（t1–t15） |
|---|---|---|---|---|
| G1 | `pnpm typecheck` | **0** | 5 个 workspace 项目（contracts / tests-e2e / automation / web / api）全部 `Done`，0 个 TS 错误 | 无失败 |
| G2 | `pnpm test:unit` | **0** | **147 文件 / 1478 passed + 1 skipped**（skip 为原有）；逐包：contracts 25/309、web 42/371、automation 28/357、api 52 文件 441 passed + 1 skipped | 无失败 |
| G3 | `pnpm build` | **0** | contracts / automation / api 的 `tsc -p` 全 `Done`；web `vite build` `Done`（196 modules，index js 759.39 kB / gzip 221.03 kB）；仅 1 条 chunk>500 kB 警告（非错误） | 无失败 |
| G4 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 个）` | 无失败 |
| G5 | `node scripts/gen-web-step-meta.mjs --check` | **0** | `一致：apps/web/src/api/step-meta.generated.ts` | 无失败 |
| G6 | `pnpm test:e2e` | **1** | **66 passed / 2 failed（5.6m，68 用例，21 spec，workers:1 / retries:0）**；P1 基线为 68 passed | **t8（本轮放大到 683 行）** ＋ **既有失败**（HEAD 上已红，自提交 50f3a52 起）；详见 §3 |

**结论（round-1，2026-12-09 12:11–12:40）：六类门禁 5 绿 1 红，未达「全绿」；唯一红灯是 G6 的 2 条 e2e（A17-2 / A17-4，同源单因，根因 SKILL.md 683 行 > verify.mjs:92 的 400 行上限）。round-1 全过程与失败定位保留在 §2–§7。**

**结论（round-2 复验，2026-12-09 12:46–13:02，t16 修复 SKILL.md 之后）：六类门禁 6/6 全绿；e2e 68 passed / 0 failed（4.7m），与 P1 基线 68 一致。详见 §8。**

## 2. 逐条明细

### G1 `pnpm typecheck` → exitCode 0

```
$ pnpm -r run typecheck   (Scope: 5 of 6 workspace projects)
packages/contracts typecheck$ tsc --noEmit -p tsconfig.json            → Done
tests/e2e typecheck$ tsc --noEmit -p tsconfig.json                     → Done
packages/automation typecheck$ tsc --noEmit -p tsconfig.json && ...    → Done
apps/web typecheck$ tsc --noEmit -p tsconfig.json                      → Done
apps/api typecheck$ tsc --noEmit -p tsconfig.json && ...               → Done
```

### G2 `pnpm test:unit` → exitCode 0（147 文件 / 1478 passed + 1 skipped）

| 包 | 测试文件 | 用例 | vitest Duration |
|---|---|---|---|
| packages/contracts | 25 | 309 passed | 2.48s |
| apps/web | 42 | 371 passed | 3.19s |
| packages/automation | 28 | 357 passed | 192.79s |
| apps/api | 52 | 441 passed + 1 skipped (442) | 61.22s |
| **合计** | **147** | **1478 passed + 1 skipped** | — |

口径说明：G2 实际跑了两遍（首遍 4.65 min、exitCode 0；为取逐包摘要按门禁口径串行重跑一遍，4.7 min、exitCode 0）。两遍均全绿。

### G3 `pnpm build` → exitCode 0

```
packages/contracts build$ tsc -p tsconfig.json   → Done
packages/automation build$ tsc -p tsconfig.json  → Done
apps/api build$ tsc -p tsconfig.json             → Done
apps/web build$ vite build
  ✓ 196 modules transformed.
  dist/index.html 0.97 kB / dist/assets/index-*.css 25.65 kB / dist/assets/index-*.js 759.39 kB (gzip 221.03 kB)
  (!) Some chunks are larger than 500 kB after minification.  ← 警告，不改变退出码
```

### G4 / G5 生成物 --check → 均 exitCode 0

- G4：`[gen-parity-report] 一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 个）`
- G5：`[gen-web-step-meta] 一致：apps/web/src/api/step-meta.generated.ts`
- 附加（非本任务验收必需，顺手取证）：`node scripts/gen-official-surface.mjs --check` → exitCode 0，输出 `一致：packages/contracts/src/official-surface.generated.ts（@playwright/test@1.65.0，16 类 / 436 成员 / 39 配置键）`

### G6 `pnpm test:e2e` → exitCode 1（66 passed / 2 failed，5.6m）

根脚本展开为 `playwright test -c tests/e2e/playwright.config.ts`；跑前确认 4173 / 4174 / 8787 三端口空闲，Playwright 浏览器已安装，配置 `reuseExistingServer=false` / `workers:1` / `retries:0`。

## 3. e2e 失败详情与归属判定

### 3.1 失败用例（2 条，均在同一 spec）

| # | 用例 | 失败断言位置 | 现象 |
|---|---|---|---|
| F1 | `a17-skill-harness.spec.ts:237` A17-2「verify.mjs 只读自检：exit 0、检查项全过、skills 文件列表/mtime 不变」 | `tests/e2e/specs/a17-skill-harness.spec.ts:244` 的 `expect(result.exitCode).toBe(0)` | Expected 0 / Received 1 |
| F2 | `a17-skill-harness.spec.ts:408` A17-4「手工放置（用户动作）：harness 目录出现同一份 skill；verify 只读不写任何 harness 目录」 | 同文件 `:421` 同一断言 | Expected 0 / Received 1 |

### 3.2 共同根因（单点、可复算）

- 两条用例都先跑 `skills/pw-auto-test/scripts/verify.mjs`，断言其 exitCode=0；实际 exitCode=1。
- 规则位置：`skills/pw-auto-test/scripts/verify.mjs:92`
  `check(checks, "SKILL.md:<=400-lines", lines.length <= 400, 实际 ${lines.length} 行)`
- 实测取值：`skills/pw-auto-test/SKILL.md` 的 `lines.length = 683` → 该 check 必红。
- 复现取证（以真实 API 跑同一条命令，排除框架探针误伤）：用 `PW_PORT=8799` + 临时数据目录起临时 API，执行 `node skills/pw-auto-test/scripts/verify.mjs --json --api-base=http://127.0.0.1:8799`，结果：
  `ok=false，checks=43，failed=["SKILL.md:<=400-lines"]`；其余 42 项（framework:health / framework:meta / framework:harnesses / framework:no-skills-api / framework:no-agents-loops-GET|POST / 13 项 skill-file:* / 5 项 no-installer:* / frontmatter 等）全绿。
  → 两条 e2e 失败同源单因，不是 API 环境或竞态问题。

### 3.3 是否由本轮改动引入？（git diff 触及文件 vs 失败用例覆盖面）

**结论：不是本轮新增回归；是「HEAD 上已红」的既有失败，本轮 t8 使其恶化（524 → 683 行）但未修复。**

判定依据（三条独立证据）：

1. **失败覆盖面只落在 skill 静态包，不覆盖本轮任何运行期改动。**
   A17-2 / A17-4 的断言链 = verify.mjs 的 43 项检查（13 项 skill-file:* + 5 项 no-installer:* + SKILL.md 4 项静态检查 + scripts 2 项 + 6 项只读 API 探针）。
   它不读 parity 双指标、不读归因 / 证据门 / 预检 / 升级门禁的任何新字段；本轮改动的 packages/contracts、packages/automation、apps/api、apps/web 均不在其断言面内。
   失败用例覆盖范围内唯一被本轮修改的文件就是 `skills/pw-auto-test/SKILL.md`（t8）。
2. **直接原因文件的量级变化**：`git diff --numstat -- skills/` → `SKILL.md +172 / -14`（t8 新增 §19 与口径表），使 lines.length 从 524 增至 683；规则阈值 400 未变。
3. **HEAD 上本来就红**：
   - `git show HEAD:skills/pw-auto-test/SKILL.md` 用同一 split 逻辑计数 = **524 行** > 400 → 该 check 在 HEAD 上确定性失败；
   - verify.mjs 在 HEAD 未改动（`git status --porcelain -- skills/pw-auto-test/scripts` 为空）；
   - 逐提交行数：dad5e68 = 239 行（≤400，绿）→ 50f3a52（2026-12-08 13:43）= 524 行（红）→ 31f5bee（HEAD）= 524 行（红）。
   → 400 行红线是在提交 50f3a52 被第一次突破的，早于本轮全部未提交改动；P1 基线「68 passed」是在 dad5e68 或其之前测得的，此后 e2e 未再全量跑过（docs/AUTONOMY_DELIVERY_P0.md §3 也如实写了「本轮未重跑 e2e」）。

补充：本轮**没有削弱门禁** —— tests/e2e 零改动（git status 无 tests/e2e 条目），用例总数 68 = P1 基线 68（未删、未 skip、未改断言），retries:0 未放宽。

### 3.4 与 P1 基线对照（端到端）

| 指标 | P1 基线（2026-12-08） | 本轮实测（2026-12-09） | 差异 |
|---|---|---|---|
| spec 数 | 21 | 21 | 一致 |
| 用例总数 | 68 | **68** | 一致（未删未跳） |
| passed | 68 | **66** | **-2** |
| failed | 0 | **2**（A17-2 / A17-4） | +2，同源单因 |
| retry / flaky | 0 | 0（retries:0） | 一致 |
| 耗时 | 6.6m | 5.6m | 更快，无超时 |

## 4. 归属汇总（t1–t15）

| 门禁 | 结果 | 归属任务 | 需要谁做什么 |
|---|---|---|---|
| G1 typecheck | 绿 | — | — |
| G2 unit（147 文件 / 1478 passed + 1 skipped） | 绿 | — | — |
| G3 build | 绿 | — | — |
| G4 gen-parity-report --check | 绿 | — | — |
| G5 gen-web-step-meta --check | 绿 | — | — |
| G6 e2e A17-2 / A17-4 | **红** | **t8**（`skills/pw-auto-test/SKILL.md` +172 行 → 683 行，突破 verify.mjs:92 的 400 行上限）；根因最早由**提交 50f3a52**（非本团队任务）引入，属既有失败 | 把 SKILL.md 压回 ≤400 行（§19 明细外移到 references/ 或 templates/），而不是放宽阈值；改 verify.mjs:92 阈值属于削弱既有门禁，不建议 |

## 5. 未达成 / 不得美化（如实记录）

1. **六类门禁未全绿**：G6 有 2 条失败（A17-2 / A17-4），阻塞「全量门禁收口」。
2. **失败不是本轮新增回归，但也不能忽略**：HEAD 上已经红，本轮 t8 把越界从 124 行（524−400）扩大到 283 行（683−400）。P0 交付文档里「单测全绿」等结论有效，但 e2e 一行写的是「未跑」，所以此前没人发现这条红灯。
3. **未做的对照实验**：没有在 HEAD 的干净检出上再跑一遍 e2e（成本 5.6 min，且 e2e 会重写 docs/verification/evidence/** 已跟踪文件）。改用确定性证明（规则 + 行数 + 提交历史）替代，理由见 §3.3；若需 100% 实测式证明，需另起 worktree 跑一遍。
4. 本报告未对任何失败做「重试到过」「跳过」「改断言」处理。

## 6. 工作树副作用与还原

- e2e 套件按设计把关键响应写成证据（tests/e2e/support/evidence.ts → docs/verification/evidence/<scenario>/，且这些是**已跟踪文件**），因此跑 G6 会把 docs/verification/evidence/** 下大量文件改写为 modified。
- 本次运行后已执行 `git checkout -- docs/verification/evidence` 还原（只还原 e2e 自己写的证据快照，不涉及源码 / 断言）。
- 还原后 `git status --porcelain | wc -l` = **71**，与本任务开始前完全一致；本任务唯一新增文件即本报告。
- 全程未 git commit、未改任何源码、未动 tests/e2e、未引入依赖。

## 7. 复核命令（逐条可重跑）

```bash
cd pw-auto-framework
pnpm typecheck                                   ; echo "G1=$?"   # 期望 0
pnpm test:unit                                   ; echo "G2=$?"   # 期望 0，147 文件 / 1478 passed + 1 skipped
pnpm build                                       ; echo "G3=$?"   # 期望 0
node scripts/gen-parity-report.mjs --check       ; echo "G4=$?"   # 期望 0
node scripts/gen-web-step-meta.mjs --check       ; echo "G5=$?"   # 期望 0
pnpm test:e2e                                    ; echo "G6=$?"   # 当前 1：A17-2 / A17-4 因 SKILL.md 683 行越限
```

红灯单项复现（无需跑完整 e2e，另起临时 API 即可）：

```bash
PW_PORT=8799 PW_DATA_DIR=/tmp/pw-verify-api-data node apps/api/src/main.ts &   # 临时 API
node skills/pw-auto-test/scripts/verify.mjs --json --api-base=http://127.0.0.1:8799
# 期望输出：ok=false，failed=["SKILL.md:<=400-lines"]（实际 683 行）
```

## 8. round-2 复验（任务 t17，t16 repair 之后）

### 8.1 前置状态

- SKILL.md：683 → **291 行**（verify.mjs 的 `split(/\r?\n/).length` 口径 = 292 ≤ 400），§19 明细外移到 `references/p0-gates.md`、P1 明细外移到 `references/p1-capabilities.md`（t16）。
- `skills/pw-auto-test/scripts/verify.mjs` 与 `tests/e2e/` 均零改动（`git status` 对两处为空）→ 断言与门禁阈值未被放松。
- 本轮入场时工作树 90 项（65 M + 25 ??）：除 t1–t15 的改动外，`docs/verification/evidence/**` 已有 16 个文件被 t16 期间那次被终止的全量 e2e 改写；本轮跑完 e2e 后统一还原（§8.4）。

### 8.2 门禁总表（round-2）

| 序号 | 命令 | exitCode | 摘要 | 失败归属（t1–t16） |
|---|---|---|---|---|
| G1 | `pnpm typecheck` | **0** | 5 个 workspace 项目全 `Done`，0 TS 错误 | 无失败 |
| G2 | `pnpm test:unit` | **0** | **147 文件 / 1478 passed + 1 skipped**（最终全量跑；首跑有 1 例 flake，见 §8.3） | 无失败（flake 归测试基建，非 t1–t16） |
| G3 | `pnpm build` | **0** | contracts / automation / api `tsc` + web `vite build` 全 `Done`（196 modules，仅 chunk>500kB 警告） | 无失败 |
| G4 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 个）` | 无失败 |
| G5 | `node scripts/gen-web-step-meta.mjs --check` | **0** | `一致：apps/web/src/api/step-meta.generated.ts` | 无失败 |
| G6 | `pnpm test:e2e` | **0** | **68 passed / 0 failed（4.7m，68 用例，21 spec，workers:1 / retries:0）**；A17-2 / A17-4 转绿 | 无失败（round-1 红灯由 t16 修复并复验） |

### 8.3 一次 flake（如实记录，已复核为非本轮改动）

- 首跑根 unit（12:50）出现 1 例失败：`apps/api/src/__tests__/resources.test.ts > 套件 CRUD > 创建/查询/改成员/改名/删除；成员数正确`，错误 `TypeError: fetch failed / Caused by: Error: bad port`（`apps/api/src/__tests__/helpers.ts:210`）。
- 复核：`pnpm --filter @pw-auto/api run test:unit` 连跑两次均 52 文件 / 441 passed + 1 skipped、exit 0；随后根 `pnpm test:unit` 全量 147 文件 / 1478 passed + 1 skipped、exit 0。
- 归因：测试基建的随机端口问题——`helpers.ts` 用系统分配临时端口（`listen(0)`），因系统分配端口可能落在 undici 的 fetch 禁用列表而抛 `bad port`；该文件与 `resources.test.ts` 均不在 `git status`（等于 HEAD 原样），用例只走「套件 CRUD」，与本轮 t1–t16 任何改动无交集 → **既有 flake，不是本轮引入**。
- 口径：门禁按「最终一次全量 root 运行 exit 0」判绿，同时如实记录首跑 1 例 flake，不隐藏、不重试到过再宣称。

### 8.4 工作树副作用与还原（round-2）

- e2e 按设计重写 `docs/verification/evidence/**`（已跟踪），本轮结束后统一 `git checkout -- docs/verification/evidence` 还原。
- 结束态：`git status --porcelain | wc -l` = **74**（71 项基线 + t16 新增 2 个 references + 本报告），`docs/verification` 干净；本任务唯一写盘文件仍是本报告。
- 未 git commit、未改源码 / 断言、未改 tests/e2e、未引入依赖。

### 8.5 e2e 三轮对照

| 指标 | P1 基线（2026-12-08） | round-1（t9） | round-2（t17） |
|---|---|---|---|
| 用例总数 | 68 | 68 | **68** |
| passed | 68 | 66 | **68** |
| failed | 0 | 2（A17-2 / A17-4） | **0** |
| 耗时 | 6.6m | 5.6m | 4.7m |
| retry / flaky | 0 | 0 | 0（`retries:0`） |

A17-2（`tests/e2e/specs/a17-skill-harness.spec.ts:237`）本轮 `ok 29`、A17-4（`:408`）本轮 `ok 31`，两条均在 68 passed 内 → round-1 的唯一红灯已消除，且未靠改阈值/删断言实现。

### 8.6 round-2 总结

**六类门禁 6/6 全绿（typecheck / unit / build / 两个生成器 --check / e2e），e2e 68 passed = P1 基线 68，本轮未削弱任何既有门禁。** round-1 记录的 2 条红灯已由 t16 修复并在本轮复验通过；唯一插曲是 §8.3 的既有测试基建 flake，已复核与 P0 改动无关。

### 8.7 t17 契约 verify 清单（逐条实跑）

| 命令 | exitCode | 摘要 |
|---|---|---|
| `pnpm --filter @pw-auto/contracts run typecheck` | **0** | `tsc --noEmit -p tsconfig.json` 无输出错误 |
| `pnpm --filter @pw-auto/automation run typecheck` | **0** | `tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.test.json` 均通过 |
| `pnpm --filter @pw-auto/contracts run test:unit` | **0** | 25 文件 / 309 passed（Duration 4.90s） |
| `pnpm --filter @pw-auto/automation run test:unit` | **0** | 28 文件 / 357 passed（165.49s） |
| `node scripts/gen-parity-report.mjs --check` | **0** | 475 成员 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 |
| `node scripts/gen-web-step-meta.mjs --check` | **0** | step-meta.generated.ts 一致 |

## 9. 最终树复验（t24 / R6，2026-12-09 13:52–14:03）

> 本节是本报告的**当前口径**；§1–§8 的 round-1 / round-2 数字是历史留痕，不再是最终树的数字。

**结论：六类门禁 6/6 全绿（exitCode 全 0），最终树与报告数字已对齐。**

### 9.1 六类门禁（最终树）

| 序号 | 命令 | exitCode | 摘要 | 失败归属 |
|---|---|---|---|---|
| G1 | `pnpm typecheck` | **0** | 5 个 workspace 项目（contracts / tests-e2e / automation / web / api）全 `Done`，0 TS 错误 | 无失败 |
| G2 | `pnpm test:unit` | **0** | **148 文件 / 1485 passed + 1 skipped**（逐包见 §9.2） | 无失败 |
| G3 | `pnpm build` | **0** | contracts / automation / api `tsc -p` 全 `Done`；web `vite build` `Done`（196 modules，index js 759.44 kB / gzip 221.05 kB，仅 chunk>500 kB 警告） | 无失败 |
| G4 | `node scripts/gen-parity-report.mjs --check` | **0** | `一致：2 份生成物（官方成员 475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 个）` | 无失败 |
| G5 | `node scripts/gen-web-step-meta.mjs --check` | **0** | `一致：apps/web/src/api/step-meta.generated.ts` | 无失败 |
| G6 | `pnpm test:e2e` | **0** | **68 passed / 0 failed（5.1m，68 用例，21 spec，workers:1 / retries:0）** | 无失败 |

### 9.2 最终树数字（本次实跑，替代 t17 的 147 / 1478）

| 包 | 测试文件 | 用例 | vitest Duration |
|---|---|---|---|
| packages/contracts | 25 | 309 passed | 3.57s |
| apps/web | 42 | 371 passed | 10.37s |
| packages/automation | 28 | 357 passed | 182.29s |
| apps/api | 53 | 448 passed + 1 skipped (449) | 46.92s |
| **合计** | **148** | **1485 passed + 1 skipped** | — |

- 端到端：**68 passed**（21 spec / 68 用例 / 5.1m / 0 failed / 0 flaky / `retries:0`），与 P1 基线 68 一致。
- 生成器：parity `475 条 / 归类率 100.00% / 可声明化覆盖率 100.00% / 动作 83 个`；step-meta `apps/web/src/api/step-meta.generated.ts` 一致。
- 与 t17（§8）差异：147 → **148** 文件、1478 → **1485** passed（+7 例：t20 重跑门禁 +4、t22 预算冻结 +2、t18 旧消费者用例拆分 +1），api 52 → **53** 文件、441 → **448** passed；skipped 仍为 1（原有）。

### 9.3 工作树与复原

- 本轮入场与结束均为 **77 项**（51 M + 26 ??）；`tests/e2e`、`skills/pw-auto-test/scripts/verify.mjs` 均零改动。
- e2e 按设计重写 `docs/verification/evidence/**`（已跟踪），跑完执行 `git checkout -- docs/verification/evidence` 复原；`git status --porcelain -- docs/verification` 现为 **0 行**。
- 本任务唯一写盘文件即本报告；未 commit、未改源码 / 断言 / 生成产物、未引入依赖。

### 9.4 历史轮次索引

| 轮次 | 任务 | 门禁结果 | 关键数字 |
|---|---|---|---|
| round-1 | t9 | 5 绿 1 红（e2e A17-2/A17-4） | 147 文件 / 1478 passed + 1 skipped；e2e 66 passed / 2 failed |
| round-2 | t17 | 6/6 全绿 | 147 文件 / 1478 passed + 1 skipped；e2e 68 passed |
| **最终树** | **t24** | **6/6 全绿** | **148 文件 / 1485 passed + 1 skipped；e2e 68 passed（5.1m）** |
