# P1 能力明细（§10–§18 原文）与口径数字

> 本文件是 `SKILL.md` 的**明细落点**：为守住 `scripts/verify.mjs` 的 `SKILL.md:<=400-lines` 门禁，
> §10–§18 的字段表 / 命令 / 边界原文整体移到这里，**小节号（§10–§18）原样保留**，`SKILL.md` 与其他文档里的 §11/§13/§17 引用仍然有效。
> 只做位置迁移，**没有删减任何信息**；原 §18 末尾的「口径与门禁」数字表放在文末。

> **P1（阶段二）增量**：§10–§18 是 P0 之上新增的能力，全部**只增不改**（新字段一律可选，旧请求一个字都不用改）。
> 每节都写清两件事：**怎么开**、**边界（不满足时报什么错，绝不静默糊过去）**。§18 是「能力 → 选项或端点 → 适用场景」速查表。
> P2（`routeFromHAR` 录制/回放、设备矩阵、`assertEventually`、组件级复现 CT）**已取消**，不在本 skill 范围，不要承诺。

## 10. P1 能力总览（都挂在 run options 上）

| 能力 | 挂在哪 | 详见 |
|---|---|---|
| 择跑：只跑应跑的子集 | `options.selection` | §11 |
| 分片与统一报告 | `options.shard` → `run.shards[]` / `run.mergedPartial` / `merged-html-report` 产物 | §12 |
| flaky 台账与预算 | `GET /api/v1/runs/{runId}/flaky-summary?window=N`、`GET /api/v1/cases/{caseId}/flaky-history?window=N` + `options.flakyBudget` | §13 |
| 事实基线 Fact Base / 结构基线 | `PUT\|GET /api/v1/systems/{systemId}/facts`、`GET …/facts/history` + `case.structureBaseline` | §14 |
| 定位 lint / step 字段校验 | `options.validate.locatorLint` + 动作白名单（`INVALID_STEP`） | §15 |
| 证据包与失败诊断 | 失败项 `diagnosis` + `evidence-bundle` / `aria-failure` 产物 | §16 |
| 快照基线（视觉/结构） | `options.expect` / `options.snapshotPathTemplate` / `options.updateSnapshots` + `GET /api/v1/runs/{runId}/baseline-changes` | §17 |
| 时间仿真 page.clock 五动作 | **step 的 `action`**（写进 steps，不是 run option） | `SKILL.md` §2「默认执行链路」+ `references/action-catalog.md` |

> 原则：**没有第二条链路**。你仍然走 `SKILL.md` §2 的 1–12 步，只是在第 10 步多给几个可选键，再多读几个只读台账端点。

## 11. 择跑（selection）：只跑该跑的那部分

**怎么开**：`options.selection`。子集在 **api 侧算完**，逐调用**不透传给官方 CLI**；`run.options.selection` 只做留档。

| `mode` | 子集怎么算 | 在哪算 | 边界（**一律显式报错，不静默跑全量**） |
|---|---|---|---|
| `all`（缺省） | 全量 | — | 不发射任何择跑参数，行为与 P0 完全一致 |
| `lastFailed` | **同目标最近一次已结束运行**（passed/failed/error/cancelled）的失败项；失败项带 `rowIndex` → 只跑那几行，不带 → 整个用例跑 | api（读框架 SQLite 的 `run_items`，`outcome=unexpected`） | 该目标没有历史运行 → `422`；上次全绿（0 失败项）→ `422`「没有可执行子集」 |
| `grep` | 按**用例名 + tags** 正则预筛（如 `@smoke`、`^登录流程$`） | api（先筛出用例，再逐个调引擎） | 表达式非法 → `422`；命中 0 个 → `422` |
| `changed` | 逐用例比较**执行相关快照**的 sha256 与基准运行 | api（见下方三条口径） | 无基准运行 → `422`；全部快照一致 → `422`；**显式传 `since` → `422`** |

三条必须记住的口径（写错就会误判）：

1. **`lastFailed` 由框架 SQLite 自持，不依赖官方 last-run 缓存**：官方那份「last run」缓存文件换个机器、换个工作区就失效；框架直接读自己的数据库，所以换机、清缓存都不影响择跑结果。
2. **`grep` 由框架侧按用例名与 tags 预筛，逐调用不透传官方 `--grep`**：框架是逐用例调引擎，官方 `--grep` 只匹配测试标题，透传会**二次过滤**（tag-only 的 `@smoke`、带锚点的 `^…$` 会被筛成 0 项 → `ENGINE_ERROR`）。所以 `buildEngineOptions` 不发射 `selection` 键，`run.options.selection` 仍原样留档供审计。
3. **`changed` 是「用例快照级」，不是官方 `--only-changed` 的文件级**：
   - 粒度 = **用例**；判据 = 快照 sha256（`mode / steps / code / tags / config / dataset(列与行) / semantics / structureBaseline`，**刻意不含 `name`/`description`** —— 改名不改变执行行为）；上次运行里没有该用例 = 变化。
   - **完全不依赖 git**；**不支持 `since`**（框架级语义下没有 git 基线，显式传就 `422` 说清楚，不静默忽略）。
   - 基准 = **同目标最近一次终态运行**，不是 git 引用。官方 `--only-changed` 面对 `.gitignore` 里的动态 spec 会选 0 项（最坏是「0 用例静默通过」），所以这里是**语义替换**，不是删测试。

**留档与可解释性**：`run.options.selection` 原样留档（`mode` / `grep` / `since`）；每条择跑还产 `notes` 写进 `run.diagnostics.warnings`（例：「本次择跑：changed（基准运行 `run_x`）：2/9 个用例的快照发生变化」+「未变化的用例本次没有执行，不能当通过」）。**绝不把子集运行伪装成全量绿。**

```jsonc
// 只复验上次失败项（跨机器有效，不吃官方 last-run 缓存）
{ "target": { "kind": "case", "caseId": "case_x" },
  "options": { "selection": { "mode": "lastFailed" } } }

// 只跑打了 @smoke 的用例（框架侧预筛，不是官方 --grep）
{ "options": { "selection": { "mode": "grep", "grep": "@smoke" } } }

// 只跑「用例快照」变了的用例（不依赖 git，不支持 since）
{ "options": { "selection": { "mode": "changed" } } }
```

## 12. 分片与合并（shard + blob + merge-reports）

**怎么开**：`options.shard: { current, total }`，例如 `1/4`、`2/4`…**每个分片各提交一次运行**。

| 你会看到 | 含义 |
|---|---|
| 每个分片一条独立 run | 分片在 **api 层按用例切分**（每用例/每行一次引擎调用）；**逐调用不传官方 `--shard`**（官方 shard 只用于批模式，**当前未启用**） |
| `run.shards[]` | 分片明细 `current / total / blobPath / status`（`pending` / `running` / `passed` / `failed` / `missing`） |
| `merged-html-report` 产物 | 一批全部终态后，由 api 调 `mergeShardBlobDirs` 把各分片 blob 交给官方 `playwright merge-reports`，产出 `<workspace>/merged-report/index.html`（`contentType: text/html`） |
| `run.mergedPartial = true` | 合并**不完整**（缺分片 / 合并失败 / 未解析到 CLI）；**只标注，不改判**任何分片 run 的 status |

**一批怎么算 + 何时合并**：

- **一批**（batch）= 同 target + 同 `shard.total` + 各 `current` 覆盖 `1..total`。
- 合并在**收口那片终态之前同步执行**（不异步、不延后）；**分片自己的 JSON 才是结果来源**，统一报告只是更好看的汇总。

**三条纪律（决定你怎么理解失败）**：

- **合并失败/缺片只标 `mergedPartial`，不改判**：不把 passed 变 failed，也不伪造成功。
- 合并**失败或跳过时必须清掉本次输出目录**（否则上一轮残留的 `index.html` 会变成本次的假产物）；只清理「不存在 / 空 / 框架自有」三类目录，**绝不** `rm -rf` 用户目录。
- 官方 `merge-reports` 只接受**单个目录位置参数**，且必须 `--config` 传 `reporter=html` 的配置 —— 这两点由框架处理，你不要自己拼命令。

**使用纪律**：

- **一个 target 同一时刻只应有一批同 `total` 的分片**：批的判定只看「target + total + current 覆盖 1..total」，同时提交两批会被当成同一批（互相抢收口与合并）。
- 分片成员少于分片数时（例：只有 1 个用例、提交 `2/2`），该分片**不调引擎**、判 `passed` 且 `items` 为空，并留 warning（「本分片（2/2）没有成员：用例数 1 < 分片数 2，未调用引擎」）。

```jsonc
{ "target": { "kind": "suite", "suiteId": "suite_x" },
  "options": { "shard": { "current": 1, "total": 4 } } }
```

## 13. flaky 台账与预算

三个东西**别混**（混了就会互相打架）：

| 名字 | 看什么 | 默认 |
|---|---|---|
| 既有 `failOnFlaky` | 本次**有没有** flaky 项（有就判失败） | 关；P1 **一字未改** |
| **flaky 台账**（只读） | 以官方 JSON `status=flaky` 为源（`run_items.outcome=flaky`），按用例/按步骤聚合近 N 次 run | 只读视图，不影响判定 |
| **flaky 预算**（门禁） | 本次 flaky **率**上限 / 是否**禁止重复 flaky** | 不设 = 行为与 P0 完全一致（显式 opt-in） |

**读台账（两个只读端点）**：

- `GET /api/v1/runs/{runId}/flaky-summary?window=N`：本次 flaky 明细 + 用例榜 + 步骤榜 + 预算结论；`window` 缺省 **10**、上限 **50**。
- `GET /api/v1/cases/{caseId}/flaky-history?window=N`：单个用例近 N 次的 flaky 历史。

**开预算**：

```jsonc
{ "options": { "flakyBudget": {
  "maxRate": 0.02,       // 本次 flaky 率 > 2% 即判失败（0..1）
  "forbidRepeat": true   // 同一用例「上次出现时也 flaky」→ 本次再 flaky 就判失败
} } }
```

**四条口径（最容易误读）**：

1. **率按用例自身项算**：分母是本次判定的项数（`expected+unexpected+flaky+skipped`），不是只数失败项 —— 否则 1 个 flaky 在 3 个用例和 300 个用例里都是 33%，失去意义。
2. **预算只在 `passed` 时上调为 `failed`**：`run.error.code = FLAKY_BUDGET_EXCEEDED`，`error.detail.reasons` 带全部判据。这是**运行级码**（`run.error.code` 是自由字符串），**不进 63 项 `ERROR_CODES`**。
3. **`forbidRepeat` = 同一用例在它上次出现时也 flaky**（**用例级**回溯），**不是**「同目标上一次 run 里有 flaky 项」。分片批里排除「本次 + 同批兄弟分片」，否则分片下这条规则形同虚设。
4. **summary 与门禁同源**：run 已被判 `FLAKY_BUDGET_EXCEEDED` → summary 直接复述门禁当时的结论（`reasons` 与 `run.error.message` 去前缀后逐字一致）；否则用同一个 `evaluateFlakyBudget` 实时判定。**已判失败的运行上不会出现「未超预算」。**

## 14. Fact Base（事实基线）与结构基线

**写**：`PUT /api/v1/systems/{systemId}/facts`

```jsonc
{ "url": "https://erp.example.com/credit/open",
  "ariaSnapshot": "- heading \"资信开户\"\n- textbox \"客户名称\"",
  "keyLocators": ["role=textbox[name=客户名称]", "role=button[name=保存]"] }
```

- `domSignature` 可不给：不给就按 `ariaSnapshot` 派生（同一份快照 → 同一指纹，可复现）。
- `capturedAt` **不能写成未来时间**（超过当前时间 5 分钟 → `422` 且**不写入**，否则这条基线永远不过期）。

**读**：

- `GET /api/v1/systems/{systemId}/facts?url=…`：单条事实；**读不到就 `404` / 空列表**，不拿「最像的那条」糊过去。
- `GET /api/v1/systems/{systemId}/facts/history?url=…`：历史快照链，用来回答「结构什么时候变的」。

**什么时候算 stale —— 只有两条依据**（不因为「最近没用过」判过期）：

1. **TTL**：缺省 **7 天**，`PW_FACT_TTL_DAYS` 可配（0..365；设 0 表示永不过期，仅调试用）；
2. **`domSignature` 变化**。

**history 记什么**：

| 场景 | 记什么 |
|---|---|
| 结构指纹变了 | `DOM_SIGNATURE_CHANGED` |
| **指纹未变但内容变了**（显式给的指纹太粗/写错） | `CONTENT_CHANGED`（否则旧快照会被静默覆盖，历史链断在「指纹说没变」这句话上） |
| 内容与指纹都没变 | **只刷新 `capturedAt`**，不产生 history（不制造假变更） |

**双写**：DB 是索引（可查询/可比），文件是证据（`<dataDir>/facts/`：`.yml` 人读 + `.json` 元数据）；**写盘失败不阻断落库，但绝不谎报「写了」**（`file: null`）。

**结构基线怎么用起来**：`case.structureBaseline = true` → 只用**存在且未过期**的事实，用既有的 `expect.toMatchAriaSnapshot` 生成**结构断言**（容差与超时见 §17）；取不到时把**可读理由**（「该 URL 没有事实」/「事实已过期」）写进运行诊断，**不静默跳过**让你以为生效了。

## 15. 定位 lint 与 step 字段校验（两道不同的门）

两件事别混：

| 机制 | 解决什么 | 形态 |
|---|---|---|
| validate 的定位**预检**（`resolveCheck`） | 这条定位器**现在命中几个**（动态 `locator.count()` 真求解） | `diagnostics[]`；`AMBIGUOUS_TARGET` / `TARGET_NOT_FOUND` → `422 VALIDATION_FAILED` |
| 定位 **lint**（`locatorLint`） | 这条定位器**写法本身有多脆弱**（**纯静态**，不开页面、不执行 JS） | `warnings[]`；4 条规则 |

**lint 档位**：`options.validate.locatorLint = off | warn | error`，缺省 **`warn`**（单点取值 `resolveLocatorLint()`）。

- 规则来自 `case.locatorPolicy`（缺省 `maxNthChain=2`、`maxCssDepth=4`、`preferTestId=true`、`forbidBareText=false`）。
- 告警码：`LOCATOR_LINT_NTH_CHAIN` / `LOCATOR_LINT_CSS_DEPTH` / `LOCATOR_LINT_PREFER_TEST_ID` / `LOCATOR_LINT_BARE_TEXT`。
- 位置：`suggestion` 自带「文件:行」——NL 行号优先（`stepOrigin`），没有就退回 `steps[i]`，**绝不猜行号**。
- **`error` 档在建工作区之前就 `422`**：`422 VALIDATION_FAILED`，`details[].path = steps[i]`（例：`steps[1]`），**不建工作区、不会真的开始跑**。
- lint **只报告、不改写** steps / 定位器（自动改写等于替你改用例）。

**step 字段白名单**（`INVALID_STEP`，422）：`stepSchema` 是 `.strict()`（未声明键在形状层就被挡），语义层再按**动作白名单**拒收「键合法但该动作不用它」的字段：

- `allowed = { id, action, target } ∪ ACTION_META[action].fields ∪ { label, timeoutMs, strictMode }`；
- 越界 → `422 INVALID_STEP`，message 形如「第 N 步（clockResume）不接受 ms（该动作没有这个参数，传了不会生效）」；
- 反例：`clockInstall+ms`、`clockResume+ms`、`click+value`、`click+targetTo`、`goto+width` 全部拒收；`dragTo.targetTo`、`screenshot.fullPage` 与通用 `label/timeoutMs/strictMode` 不受影响。

> 纪律：**传了不生效就拒收**，不许静默穿透。写 steps 时只给该动作声明的字段。

## 16. 证据包与失败诊断（不打开 trace 也能判断）

**失败 run 自动产出 `evidence-bundle`**（成功用例**零**证据产物）：

- 路径 `evidence/case_<n>/evidence.zip`，`contentType: application/zip`；
- **四条目**：`aria.yml`（现场无障碍树）+ `console.txt` + `network.json` + `manifest.json`；
- **空内容写占位**（空文件也在 zip 里有一条，不是缺条目）；
- **证据类产物 `sizeBytes` 必然 > 0**：0 字节**不登记**（宁可没有产物，也不给空壳）；
- 另产出 `aria-failure`（`text/yaml`，失败现场 aria 快照，机器可读）。

**诊断 `runItem.diagnosis`**（仅失败项）：

- `category`：**7 类**确定性归类 `STRICT_MODE_VIOLATION` / `ACTIONABILITY_INTERCEPTED` / `TIMEOUT_WAIT` / `NET_ERROR` / `ASSERTION_MISMATCH` / `NAVIGATION` / `AUTH`，规则都没命中才落 **`UNKNOWN`** 兜底（不硬塞类别）；
- `evidence[]`：命中的错误串 / 状态码 / 选择器原文；
- `recommendations[]`：可直接照做的中文建议；
- 这是**规则计算**（`verdictBasis=computed`），**不是 LLM 归因**。

```bash
API=${PW_API_BASE:-http://127.0.0.1:8787}

# 失败项：看 outcome=unexpected 的 diagnosis（category / evidence / recommendations）
curl -s "$API/api/v1/runs/$RUN_ID/items"

# 产物：找 kind=evidence-bundle（失败）与 aria-failure，再 GET /api/v1/runs/{runId}/artifacts/{artifactId}/content 下载
curl -s "$API/api/v1/runs/$RUN_ID/artifacts"
```

## 17. 快照基线（视觉 / 结构）

**run options 三件套**（run 与 case **共用同一 schema**，容差口径只有一处）：

| 选项 | 取值 | 说明 |
|---|---|---|
| `expect.toHaveScreenshot.*` | `maxDiffPixels`(0..100000) / `maxDiffPixelRatio`(0..1) / `threshold`(0..1) / `animations`(disabled\|allow) / `caret`(hide\|initial) / `scale`(css\|device) / `stylePath` | 视觉断言容差（官方同名键） |
| `expect.toMatchAriaSnapshot.timeoutMs` | 0..120000 | 结构断言超时（**官方键名是 `timeout`**，映射在 `automation/runner/config.ts`） |
| `expect.timeoutMs` | 100..120000 | 根级 `timeout` |
| `snapshotPathTemplate` | string 1..4096 | 官方 `snapshotPathTemplate`；不给就用官方默认布局 |
| `updateSnapshots` | `none`（缺省）/ `missing` / `all` | 官方 `--update-snapshots` |

**门禁**：`updateSnapshots` **非 `none` 必须在请求体传 `confirm: true`**，否则 `428 CONFIRM_REQUIRED`，且**不落库、不建工作区、不写文件**。

```jsonc
{ "target": { "kind": "case", "caseId": "case_x" },
  "confirm": true,
  "options": { "updateSnapshots": "all",
    "expect": { "toHaveScreenshot": { "maxDiffPixelRatio": 0.01 } } } }
```

**更新后逐文件登记**：`GET /api/v1/runs/{runId}/baseline-changes` → `200 { runId, items: [...] }`（一次返回全部台账行，**没有分页与 total**），每条含 `caseId` / `path` / `change` / `sha256` / `sizeBytes` / `mode` / `createdAt`：

- `added`：本次扫到某基线文件，而台账里没有该路径的上一版（「删了又加」也落 added）；
- `updated`：有上一版且 **sha256 不同**（只改 mtime 不算）；
- 内容 sha256 相同 → **不落台账**（不是第四态）；
- `removed`：**只在三条件同时成立**时记 —— ① `updateSnapshots=all` ② 未分片 ③ 本用例本次全部 `expected` 且确有产出项。missing 模式、分片、用例失败时**一律不记**（每次运行都是全新工作区，「这次没生成」≠「历史基线被删」）。

**框架不自动 commit 基线**：基线文件只写进本次运行工作区 + 台账；你要自己复核三态清单，认可后再自行提交（防止「改基线蒙过缺陷」）。

## 18. 能力速查表（能力 → 选项/端点 → 适用场景）

| 能力 | 对应 run option 或端点 | 适用场景 |
|---|---|---|
| 定位预检（命中几个） | `POST /api/v1/cases/{caseId}/validate?resolveCheck=on\|off` → 响应 `diagnostics[]` | 写 steps 前确认定位唯一/可达；多命中在建单前被 `422` 拦下 |
| 择跑 `lastFailed` | `options.selection:{mode:"lastFailed"}` | 改完 bug 只复验上次失败项（换机/清缓存不影响） |
| 择跑 `grep` | `options.selection:{mode:"grep",grep:"@smoke"}` | 冒烟集、按标签分组（框架侧按用例名与 tags 预筛） |
| 择跑 `changed` | `options.selection:{mode:"changed"}` | 只跑用例快照变了的用例（不依赖 git、不支持 since） |
| 分片 | `options.shard:{current,total}` | 大套件并行切片，每片一条 run |
| 统一报告 | 批收口自动合并 → `merged-html-report`；`run.shards[]` / `run.mergedPartial` | 分片跑完后看一份 HTML，且能看出是否缺片 |
| flaky 台账 | `GET /api/v1/runs/{runId}/flaky-summary?window=N`、`GET /api/v1/cases/{caseId}/flaky-history?window=N` | 排查不稳定用例、按用例/步骤维度看趋势 |
| flaky 预算 | `options.flakyBudget:{maxRate,forbidRepeat}` | CI 卡「flaky 率」与「同一用例重复 flaky」 |
| Fact Base 写/读 | `PUT /api/v1/systems/{id}/facts`、`GET /api/v1/systems/{id}/facts?url=` | 固化页面事实，减少重复探索与 heal |
| Fact 历史 | `GET /api/v1/systems/{id}/facts/history?url=` | 回答「页面结构什么时候变的」（含 `CONTENT_CHANGED`） |
| 结构基线 | `case.structureBaseline:true`（消费 Fact Base） | 用 aria 快照做结构回归 |
| 定位 lint | `options.validate.locatorLint:"off\|warn\|error"`（缺省 warn） | 提前发现脆弱写法；`error` 直接在建工作区前拦 run |
| step 字段白名单 | 建单/校验时自动（`422 INVALID_STEP`） | 防「传了不生效」的字段被静默忽略 |
| 证据包 | 失败自动 → `evidence-bundle`（`evidence/case_<n>/evidence.zip`）+ `aria-failure` | 不开 trace 判断是页面结构/文案问题还是数据问题 |
| 失败诊断 | `runItem.diagnosis`（`GET /api/v1/runs/{runId}/items`） | 7 类确定性归类 + 可照做的建议 |
| 视觉容差 | `options.expect.toHaveScreenshot.*` | 截图断言按容差而不是逐像素 |
| 结构断言超时 | `options.expect.toMatchAriaSnapshot.timeoutMs` | aria 快照断言放宽超时 |
| 快照路径模板 | `options.snapshotPathTemplate` | 自定义基线文件布局 |
| 更新基线 | `options.updateSnapshots:"missing\|all"` + body `confirm:true` | 意图性更新基线（无 confirm → `428`） |
| 基线变更台账 | `GET /api/v1/runs/{runId}/baseline-changes` | 人工复核三态后自行提交（框架不 commit） |
| 时间仿真 | steps 里 `clockInstall` / `clockFastForward` / `clockRunFor` / `clockPauseAt` / `clockResume` | 到期、账期切换、定时任务等「跟时间有关」的用例 |
| 数据驱动 | 请求体 `datasetId` + steps 里的 `{{列}}` | 一个用例跑多行数据 |
| 登录态 | `GET /api/v1/systems/{systemId}/auth`、`GET /api/v1/auth/status?systemId=`、`options.authProfileId` | 运行前确认/覆盖登录态（见 `SKILL.md` §2 第 1 步） |
| serial 零重试 | `case.serial` | 单据唯一性/串行链；冲突 `422 SERIAL_CONFLICT` |
| 对齐双指标 | `GET /api/v1/parity`（`classificationRate` + `declarableCoverageRate` + `gate.ok`）、`GET /api/v1/meta` 的 `capabilities.parity` | 禁止裸报一个 100%；门禁违规 `422 PARITY_EQUIVALENCE_INVALID`（§19.1） |
| 归因两维 | `run.attribution` / `items[].attribution`（`GET /api/v1/runs/{runId}`、`GET …/items`） | 看「通道/时序/数据/环境/产品/未知」哪个维度、命中了哪些信号（§19.2） |
| 证据门 | `POST /api/v1/runs` 的 `options.evidenceGate` → `run.evidenceGate` | 结论必须挂 E1–E4 机器证据且可复现 ≥3；缺证据 `422 EVIDENCE_GATE_UNMET`（§19.3） |
| 升级门禁 | `POST /api/v1/runs/{runId}/escalations` → `run.escalations[]` | 同层第 3 次必须换通道：`409 HEAL_ESCALATION_REQUIRED`；阶梯末端 `409 CHANNEL_EXHAUSTED`（§19.4） |
| 通道矩阵 | `POST /api/v1/runs/{runId}/probe`（已实施；契约 `options.probe`）+ `templates/probe-matrix.md` | 记录「通道 × 输入 × 重复」对照，作为证据门 **E1** 的 `contrastMatrixRef`（E3/E4 不要求矩阵；§19.3/§19.5） |
| 预检门禁 | `options.preflight.mode`（`off\|warn\|enforce`）→ `run.preflight` | 建 run 前拦仓库/依赖/浏览器/登录态/数据集红灯：`422 PREFLIGHT_FAILED`（§19.6） |

### 口径与门禁（数字对得上才算数）

| 指标 | 值 |
|---|---|
| 动作总数 | **83**（v1 18 + v2 增量 65；P1 加 clock 五动作 73 → 78，P0-1 加坐标/触屏五动作 78 → **83**） |
| 指标一 归类率 | **475**（436 成员 + 39 配置键）全部已归类 = **100.00%**；未归类 / 陈旧映射 **0/0**（`classificationRate`；`coverage` 是它的兼容别名） |
| 指标二 可声明化覆盖率 | **100.00%**（exact 可声明化成员 280 / 可声明化成员 280）；`partial`/`tool-only`/`code-only` 不计入分子（`declarableCoverageRate`，见 §19.1） |
| 错误码 | **63** 项（只追加、禁改名；`ERROR_CODES.length === 63` 由单测锁定） |
| 单元测试 | **1478 passed + 1 skipped**（147 文件；唯一 skip = 真实 Chromium 定位探针） |
| 端到端 | **68 passed / 0 failed**（`tests/e2e`，`workers:1 / retries:0`，无 retry/flaky）—— **已实跑**：t9 首跑 66/2 红（A17-2/A17-4 的 SKILL.md≤400 行门禁）→ t16 修复 → t17 / 队长 / t21 复跑均 68/0（`--list` = 68 tests in 21 files） |
| parity 报表 | 动作 **83**；`node scripts/gen-parity-report.mjs --check` 必须退出码 0（输出含「归类率 100.00% / 可声明化覆盖率 100.00%」） |

> 数字来源：`docs/AUTONOMY_DELIVERY_P0.md`（P0 收口实测）与 `docs/p1-delivery.md`（P1 基线）。动作清单一律以 `references/action-catalog.md` 为准；**不要凭记忆写 73 或 78**。
