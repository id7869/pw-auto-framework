# 阶段二（P1）基线验证报告（t1）

> 验证者：qa-verify（独立验证身份，非实现者）
> 时点：2026-12-08 08:57–09:11（Asia/Shanghai）
> 起点：P0 已收口树 —— HEAD `dad5e68` + 工作区未提交改动（44 个受跟踪文件改动 + 35 个新增文件 = 79 项）
> 工具链：Node `v24.22.1` / pnpm `11.22.0` / @playwright/test `1.65.0` / vitest `5.1.0` / TypeScript `5.9.3`
> **结论：基线可用（PASS）** —— 6 道门禁全部真跑且退出码 0；单测 **113 文件 / 1077 passed + 1 skip**、e2e **68 passed**、parity **475 成员 / 100.00% / 73 动作**，与 P0 收口值**逐项一致**。
> 本轮**未改任何业务代码**：仓库内唯一新增文件即本报告。

---

## 0. revision 绑定（开跑前 / 收尾后 逐项一致）

开跑前计算、全部门禁与 e2e 跑完并复原证据目录后**再算一次**，两次结果完全相同（含 `git diff` 字节数）：

| 凭据 | 值（开跑前 = 收尾后） |
|---|---|
| HEAD | `dad5e6864fdcaee858c8e189b66bf3d07aa5bd23` |
| 受跟踪文件改动 | **44** |
| 未跟踪新文件 | **35** |
| `git status` 项数 | **79** |
| `git status --porcelain`（排序）sha256 | `e874d6e339456cc7d9997b3e03113dd5e840c23007b7103d9dd21beb3275fd55` |
| `git diff` 全文 sha256 | `b3a8e9b76839d39b8eaebaf01810ed925ed558bb54c8c442b1a1fca038eae493`（183,078 字节） |
| 未跟踪文件内容（排序）sha256 | `05c0d7e885dfe0393a15c3aee40db91f68b57dbef17eceb929bffe1da1d5beb5`（35 个） |
| **产品指纹**（排除 `docs/verification/p0-verification.md` 自身） | `3acbc4ac618b0bbe391ff51c0fe9ea407dbe9cbd107f37221e1723a25c17aead`（34 个） |

复现命令（在 `pw-auto-framework/` 下、顺序固定；`docs/verification/evidence` 需先 `git restore`）：

```bash
git rev-parse HEAD
git status --porcelain | sort | sha256sum
git diff | sha256sum
git ls-files --others --exclude-standard | xargs -r sha256sum | sort | sha256sum
git ls-files --others --exclude-standard \
  | grep -v '^docs/verification/p0-verification.md$' \
  | xargs -r sha256sum | sort | sha256sum   # 产品指纹
```

### 0.1 与 P0 收口值（`p0-verification.md` §11 C.0）对照

| 凭据 | P0 收口值 | 本轮基线值 | 判定 |
|---|---|---|---|
| HEAD | `dad5e68…` | `dad5e68…` | **一致** |
| 改动 / 新增 | 44 / 35 | 44 / 35 | **一致** |
| `git diff` sha256 | `b3a8e9b7…ae493` | `b3a8e9b7…ae493` | **一致**（字节数同为 183,078） |
| `git status` sha256 | `e874d6e3…fd55` | `e874d6e3…fd55` | **一致** |
| 产品指纹 | `3acbc4ac…eaad` | `3acbc4ac…eaad` | **一致** |
| 未跟踪全量 sha256 | `8538b1dc…` | `05c0d7e8…` | 不同（**非产品漂移**，见下） |

**未跟踪全量哈希差异的定性（已取证，非猜测）**：P0 报告 `docs/verification/p0-verification.md` 本身就是未跟踪文件之一，其 §11 附录 C 在算出 `8538b1dc…` 之后又对报告正文做了修订（自引用），故「含报告自身」的全量哈希必然变化；**排除该文件后的产品指纹与 P0 完全相同**（`3acbc4ac…`），说明 34 个产品侧新增文件 + 44 个改动文件的字节与 P0 收口时**零漂移**。

**绑定有效性实测**：五道静态门禁 + 全量 e2e 全部跑完后，重登上表 8 项 → 与开跑前**逐项一致**（含 `git diff` 183,078 字节、status 79 项），验证期间产品字节零漂移。

---

## 1. 门禁总表（全部真跑，退出码取自实际命令）

| # | 门禁 | 命令 | 退出码 | 关键数字 | 与 P0 收口值对照 |
|---|---|---|---|---|---|
| G1 | 类型检查 | `pnpm -r run typecheck` | **0** | 5 个 workspace 包全部 `Done`（contracts / tests-e2e / web / automation / api） | 一致 |
| G2 | 全部单测 | `pnpm -r run test:unit` | **0** | **113 文件 / 1077 passed + 1 skipped**（见 §2） | **一致**（P0 亦为 113 / 1077 + 1skip） |
| G3 | 构建 | `pnpm -r run build` | **0** | contracts/automation/api `tsc` + web `vite`（403ms）全 Done，仅 chunk>500kB 提示 | 一致 |
| G4 | 官方清单生成物 | `node scripts/gen-official-surface.mjs --check` | **0** | `@playwright/test@1.65.0`：16 类 / 436 成员 / 39 配置键，生成物一致 | 一致 |
| G5 | 对齐报表生成物 | `node scripts/gen-parity-report.mjs --check` | **0** | 2 份生成物一致：475 成员 / **100.00%** / 73 动作 | 一致 |
| G6 | 端到端验收 | `node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`（干净 DATA_DIR） | **0** | **68 passed（6.4m）**，21 个 spec 文件 | **一致**（P0 68 passed / 6.6m） |

执行顺序（单进程串行，避免并行负载抖动）：G1 → G2 → G3 → G4 → G5 → G6。

---

## 2. 单测逐包明细

| 包 | 文件 | 用例 | 用时 |
|---|---|---|---|
| `packages/contracts` | 16 | 199 passed | 1.72s |
| `apps/web` | 40 | 327 passed | 3.01s |
| `packages/automation` | 22 | 284 passed | 155.44s |
| `apps/api` | 35 | 267 passed + **1 skipped** | 14.16s |
| **合计** | **113** | **1077 passed + 1 skipped** | — |

与 P0 §11 C.1 的逐包数字（contracts 199 / web 327 / automation 284 / api 267+1skip）**一一吻合**，无新增/丢失用例。

**跳过项说明（skip ≠ 未验证）**：唯一 skip 为 `apps/api/src/__tests__/resolve-probe-default.test.ts` 的 `describe.skipIf(!REAL_BROWSER)`（真实 Chromium 探针，需 `PW_RESOLVE_CHECK_REAL_BROWSER=1`）。本轮**额外显式开启**该开关真跑：

```
cd apps/api && PW_RESOLVE_CHECK_REAL_BROWSER=1 npx vitest run \
  src/__tests__/resolve-probe-default.test.ts --reporter=verbose
→ exit 0，Test Files 1 passed / Tests 8 passed（含「真实 Chromium 探针（手动开关）> navigate + count 走真实 locator API」1.65s）
```

该补充跑**不计入 G2 的 113/1077+1skip 口径**（G2 是默认环境口径，用于与 P0 逐项对齐）。

---

## 3. 端到端验收明细（G6）

- **命令**：`node node_modules/@playwright/test/cli.js test -c tests/e2e/playwright.config.ts`
- **退出码**：0；**结果**：`68 passed (6.4m)`；**spec 文件**：21 个（`a0`…`a20`）
- **配置口径**：`workers: 1`、`retries: 0`、`fullyParallel: false`、`forbidOnly: true`、`timeout: 180s`
- **无抖动**：全程无 retry/flaky 记录（日志中 `flaky` 仅出现在用例标题「A6-flaky 官方重试语义」中，属正常用例名，非实际重试）
- **干净 DATA_DIR**：`tests/e2e/playwright.config.ts` 在主进程求值时 `rmSync` 清空 `DATA_DIR`/`WORK_DIR`；本轮**显式 `unset PW_E2E_KEEP_DATA`**（该变量会复用数据并引发 `SYSTEM_AMBIGUOUS` 类假失败）。数据目录位于系统临时目录 `<tmp>/pw-e2e-acceptance/{data,work}`（`tests/e2e/support/env.ts`），**不在仓库内**。
- **端口纪律**：开跑前实测 4173（web）/ 4174（fixture）/ 8787（api）**均空闲**；`reuseExistingServer=false + strictPort`，冲突即失败不静默换端口。
- **与 P0 对照**：68 passed 一致（P0 附录 C 6.6m，本轮 6.4m）。

---

## 4. 收尾与运行纪律

| 项 | 结果 |
|---|---|
| e2e 后复原证据目录 | `git restore -- docs/verification/evidence` → `git status --porcelain -- docs/verification/evidence \| wc -l` = **0** |
| 复原后工作树 | 仍 **79 项**（44 改动 + 35 新增），`git diff` sha256 与开跑前一致 |
| 构建/测试产物残留 | `dist/`、`test-results/`、`playwright-report/`、`*.log`、`.tmp/` 均已在 `.gitignore` 内 → git 面 0 残留 |
| 临时文件 | 门禁日志（`/tmp/p1-*.log`）与 e2e 临时数据目录（`<tmp>/pw-e2e-acceptance`）已在收尾时删除 |
| 代码红线 | **未改任何业务代码/测试代码/生成物**；`official-surface.generated.ts` 未被写入（只跑 `--check`）；本报告是唯一新增文件 |

> 说明：本报告自身是新增未跟踪文件，会使「未跟踪全量 sha256」与「`git status` sha256」在报告落盘后变化（本轮实测：未跟踪 35→36、项数 79→80、status sha `e874d6e3…`→`9741663f…`，而 `git diff` sha256 与产品指纹不变）；因此判据一律以 **产品指纹（排除 p0/p1 报告）** + `git diff` sha256 为准。追加本报告后产品指纹**不变**（实测收尾复核时仍为 `3acbc4ac…`）。

---

## 5. 结论与后续 P1 任务的对照口径

**基线可用（PASS）**：6 道门禁在 §0 绑定的字节上全部真跑、退出码 0，且每一项数字与 P0 收口值逐项一致。

后续 §4.5–§4.14 各任务以此为回归对照基线：

| 基线指标 | 起点值（本报告） |
|---|---|
| 单测 | 113 文件 / **1077 passed** + 1 skip（contracts 199 / web 327 / automation 284 / api 267+1skip） |
| 端到端 | **68 passed**（21 spec，6.4m，workers=1 retries=0） |
| 对齐 | 475 成员 / **100.00%** / 73 动作；官方清单 16 类 / 436 成员 / 39 配置键 |
| 构建 | 5 包 `tsc` + web `vite` 通过（仅 chunk>500kB 提示） |

判据建议：P1 每个任务交付时，**单测数不得低于 1077、e2e 不得低于 68**，parity 覆盖率不得低于 100.00%；任一指标下降即视为回归，需先取证再定性。

---

## 6. 未覆盖项（沿用 P0 §6，本轮无新增缺口）

1. 真实仓库内 `updateSnapshots=all` 的真引擎行为（仅 fake engine / 引擎透传测试覆盖）。
2. 真实 shard 分片合并出的 merged-html-report 端到端产物（仅单测级）。
3. 跨平台（macOS / Linux）未覆盖，本机为 Windows-only 环境。
4. 定位预检的 iframe / shadow DOM / 多页跳转场景。
5. e2e 中 A7（官方 MCP）/ A8（官方 CLI）依赖外部进程的用例只按整套结果记录。
6. 前端 UI 目视验收未做（仅自动化用例覆盖）。

另：本报告的「P1 基线」是**默认环境口径**（未开 `PW_RESOLVE_CHECK_REAL_BROWSER`、未开 `PW_E2E_KEEP_DATA`）；真实浏览器探针另有 §2 的补充跑（8/8 通过）。
