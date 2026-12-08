# 故障排查（只读诊断优先）

> 原则：先读 health/meta/diagnostics/items/artifacts，再改输入；不要靠猜、不要伪造成功。
> 所有命令默认 `API=http://127.0.0.1:8787`；脚本路径相对于本 skill 根目录。

## 1. 框架不可达

| 现象 | 检查 | 处理 |
|---|---|---|
| `NETWORK_ERROR`/`ECONNREFUSED` | 框架是否启动；端口是否一致 | `node apps/api/src/main.ts`；`PW_PORT` 与 `PW_API_BASE` 对齐；`curl $API/api/health` |
| `health.status != ok` | `data.db` | DB 不可用；看 API 日志；重启服务 |
| 401/403 不该出现（本机无鉴权） | 是否误连公网/代理 | 只连 `127.0.0.1`/`localhost`；不要对外暴露 |

## 2. 版本/环境

`GET /api/v1/meta`：

```jsonc
{ "versions": { "playwright": "1.65.0", "playwrightSource": "cli|fallback",
                "playwrightCliPath": "…/cli.js", "playwrightVersionError": "仅 fallback" } }
```

- `playwrightSource` 必须为 `cli`；`fallback` 表示 `node <cli.js> --version` 非零/超时/信号/spawn 失败/输出不匹配，
  `playwright` 只是冻结常量，**不得**当作真实探测结论。修复依赖后重启框架。
- `playwrightVersionError` 非空时先解决它，再跑 NL/生成/运行。

## 3. 生成任务相关

| code | 原因 | 处理 |
|---|---|---|
| `409 NL_GENERATION_CONFLICT` | 同用例已有 queued/running/ready 任务；或 claim 非 queued；或 lease 失效 | 等待/accept/reject；或创建时 `force:true`；lease 失效则重新 claim |
| `409 NL_STALE` | 生成后 NL 文本被改 | 重新生成；只有确认接受旧结果才 `force:true` |
| `422 NL_NOT_GENERATED` | NL 状态 draft/generating/invalid；validate/run 门禁 | 完成 submit+accept；或 `allowStaleNl`（stale 时） |
| `422 NL_SUBMIT_INVALID` | steps 不合 17 动作 schema、列不存在、stepOrigin 缺失/越界、空结果 | 按 `details[].path` 修；重新 claim+submit |
| `403 NL_RULE_FALLBACK_DISABLED` | `generator:"rule"` 默认关闭 | 用 `generator:"agent"`；或管理员显式开启规则兜底 |
| `NL_GENERATION_TIMEOUT` | 排队/租约重试超限 | 重新创建任务；检查 harness 是否及时 claim/submit |
| `HARNESS_NOT_SUPPORTED` | 旧 loop/未知 entry | 只支持 claude/codex/deepseek |

轮询：`GET /api/v1/cases/{caseId}/nl/generations/{id}`；终态 `ready|accepted|rejected|failed|cancelled`。租约默认 120s。

## 4. MCP / CLI

- `403 CAPABILITY_DISABLED`：工具/命令不在白名单，或 unsafe 工具未开 `PW_ENABLE_UNSAFE_TOOLS` + `confirm`。
  **本 skill 不使用 unsafe**；只走 `browser_navigate/snapshot/find/verify_*` 等 28 个白名单工具。
  注意：MCP/CLI 未授权统一为 `403 CAPABILITY_DISABLED`（无其他状态码）。
- MCP 会话上限 2（`TOO_MANY_MCP_SESSIONS`）：关闭不用的会话 `DELETE /mcp/sessions/{id}`。
- `TOOL_TIMEOUT`：缩小 snapshot 深度或减少探索；重试一次；仍失败则报告框架 API 不可用。
- MCP 启动失败：`502 SUBPROCESS_ERROR`；不要伪造工具清单，按官方 `playwright mcp --help` 自检。
- CLI 仅用于‘动作回放/取证’，不能用于生成测试；`install/install-browser/config-print` 永久拒绝（**deny**）；
  `run-code/eval` 需安全开关+confirm，本 skill 不使用；`attach`（接管本机真实浏览器）属 **needsConfirm**，且需后端 `PW_AUTH_ALLOW_LOCAL_BROWSER=1`，默认 403 `CAPABILITY_DISABLED`。

## 5. 运行/报告

| 现象 | 检查 |
|---|---|
| run 长期 `queued/running` | `GET /runs/{id}` 的 `queuePosition`；并发上限；`cancel` 后重试 |
| `RUN_TIMEOUT` | 用例超时/运行超时；减少步骤或调大 `options.timeoutMs`（API 上限 3600000） |
| `status=error` | `diagnostics.command/specPath/reportPath/workspaceDir/warnings`；错误码：`ENGINE_ERROR/SUBPROCESS_ERROR/NOT_IMPLEMENTED` |
| `status=failed` | 先看 `stats.unexpected` 与 items；失败 item 的 `attempts[0].errorHash` 用于比较是否同错 |
| API 报错文字含 ANSI | 官方 reporter 原样保留颜色；展示时自行 strip `\u001b\[[0-?]*[ -/]*[@-~]`，比较用 `errorHash` |
| 产物下载 404 | 只用 `artifacts` 列表里的 id；内容端点只读已登记产物 |
| `[row:N]`/itemKey 不符 | `diagnostics.warnings` 是否含 `[row:N]` 改写；数据集是否在生成后被替换（rowIndex 快照） |

## 6. 编码与平台

- 所有 JSON 用 UTF-8；PowerShell 5.1 直接读 UTF-8 中文会乱码，交给 Node `JSON.parse` 或 `node scripts/api.mjs`。
- Windows 路径不要作为 CLI 位置参数（官方 CLI 会按目标/正则解析）；文件使用相对 workDir 的路径。
- 本 skill 不修改 harness 的文件；`verify.mjs` 只读，`agent-loop.mjs` 只清理自己创建的用例（`--keep` 可保留）。

## 7. 快速自检

```bash
node scripts/verify.mjs --api-base=http://127.0.0.1:8787
node scripts/agent-loop.mjs --scenario=full --base-url=http://127.0.0.1:4174/
```

- `verify` 失败项会逐条列出；`--allow-fallback` 仅用于临时诊断，不能证明版本真实。
- `agent-loop` 预检要求 `playwrightSource=cli` 且 3 harness 齐全；失败会打印原因并以 2 退出。
- 需要真实被测页面：`node tests/e2e/fixtures/server.mjs --port 4174`（仓库内离线 fixture），或传 `--base-url` 指向你的站点。

## 8. 业务语义（SEMANTIC_*）

| 现象 | 处置 |
|---|---|
| 保存/运行 422 `NL_NOT_GENERATED`（引用语义） | 语义是草稿态：`#/semantics` 生成 → agent 提交 → 你接受 |
| 409 `NL_STALE`（语义 accept） | 本次改动影响 N 个用例（参数增删）：确认后 `force:true`，或先改用例实参 |
| 409 `SEMANTIC_IN_USE`（删除语义） | 先删用例里的该 `semantic` 步骤；错误 details 列出引用用例 |
| 422 `SEMANTIC_CYCLE` / `SEMANTIC_DEPTH_EXCEEDED` | 互相引用成环或嵌套 >3 层：拆平/减层（保存允许中间态，preview 与引用时才报） |
| 422 `SEMANTIC_PARAM_MISSING` | 调用点缺必填实参且无 `defaultValue`：补 args 或给参数加默认值 |
| 422 `SEMANTIC_EXPANSION_LIMIT` | 单用例展开后 >500 步：拆分语义或用例 |
| 语义改了但运行还是旧行为 | 接受新版本后**新 run** 才生效；历史 run 用快照复现 |
| 语义内失败 vs 用例失败 | 首个失败步骤在语义内部（`attempts[].steps[]` 树）→改语义；`SEMANTIC_PARAM_MISSING`/断言值不符→改用例实参 |
| `AUTH_*` 失败 | 不是断言问题：按 `references/auth-profiles.md §5` 处置（刷新档案/改 setup 策略），不要改断言 |

## 9. 四个「看着像故障、其实是既定口径」的现象

> 定位顺序固定：先读 `GET /api/v1/runs/{runId}` 的 `diagnostics.warnings` → 再看 `artifacts` 索引 → 最后才怀疑代码。
> 下面四条都**不要**靠改断言/改代码去「修」：先确认它是口径还是缺陷。

| # | 症状 | 定位（看什么） | 处置 |
|---|---|---|---|
| ① | 失败 run 有 `evidence.zip`，解包后 `console.txt` 只有 **19 字节** | 内容就是 `(no console output)` —— 本次页面**没有任何 console 输出**时写的是显式占位（产物契约要求 `sizeBytes > 0`，空文件本身才是缺陷） | **正常，不是截断**。证据包只在失败/超时用例产出，`aria.yml`/`console.txt`/`network.json`/`manifest.json` 四条恒非空；aria 抓不到访问树时同理写 `# (empty aria snapshot)` |
| ② | 分片 run **没有** `merged-html-report` 产物，但 `run.mergedPartial = true` | `diagnostics.warnings` 里所有以「分片合并」开头的行：缺片 / 合并失败 / 未解析到官方 CLI / 报告文件未落在运行工作区 | 按 warning 逐条处理（§9.2）；**不要改判分片状态** —— 分片自己的 JSON 才是结果来源，统一报告只是汇总；缺片就补齐后**重跑收口片**触发合并 |
| ③ | `shard 2/2` 的 run 出现「**0 项**」或 `ENGINE_ERROR` | 0 项：`warnings` 含「本分片（x/y）没有成员：用例数 N < 分片数 M，未调用引擎」；`ENGINE_ERROR`：把官方 `--shard` 透传给了「一次调用只含 1 个 test」的逐调用 | 官方 shard 是**按测试文件**分片，本框架是**逐用例/逐行一次引擎调用** → **不要给引擎传 shard**。成员少就减小 `shard.total`；切分一律走 api 层（§9.3） |
| ④ | 验证命令接了 `tail`/`head` 管道（`cmd \| tail`），明明失败却退出 0（假绿） | 管道退出码取的是**最后一个命令**（`tail`/`head` 恒 0）；`$?` 看着是 0，真实命令其实已经失败 | 用 `PIPESTATUS` 取管道首段，或不用管道，或 `set -o pipefail`（§9.4） |

### 9.1 证据包里的 `console.txt` 只有 19 字节（①）

```bash
RUN=run_xxx
# 证据包只在失败 run 上出现；先确认是哪个条目、多大
curl -s "$API/api/v1/runs/$RUN/artifacts?kind=evidence-bundle&limit=100" \
  | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).data.items.map(a=>a.fileName+':'+a.sizeBytes).join('\\n')"
```

- 19 字节 == `(no console output)`（恰好 19 个 ASCII 字符）：说明该用例页面上**没有 console 输出**，不是采集失败。
- 采不到 aria 时是 `# (empty aria snapshot)`，同样不是空文件；两个占位都由框架注入的证据 fixture 写入。
- 真要排查「console 有没有输出」，就读这行文本 + 核对用例的 console 采集范围，而不是去改断言。

### 9.2 分片没有统一报告但 `mergedPartial=true`（②）

```bash
RUN=run_xxx
curl -s "$API/api/v1/runs/$RUN" \
  | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8')).data; ['mergedPartial='+r.mergedPartial, 'shards='+(r.shards||[]).map(s=>s.current+'/'+s.total+':'+s.status).join(','), r.diagnostics.warnings.join('\\n')].join('\\n')"
```

常见 warning 与含义：

| warning 片段 | 含义 / 处置 |
|---|---|
| 「分片合并不完整：分片 x/y 未跑绿（没有可合并的完整 blob）」 | 有分片没跑绿或根本没跑：补齐缺失分片后重跑**收口片**；各分片状态不变 |
| 「分片合并跳过：未解析到官方 CLI 入口」 | `meta.versions.playwrightSource` 不是 `cli`：先修依赖（见 §2），再重跑收口片 |
| 「分片合并：统一 HTML 报告已生成（N 个文件）但**未登记任何产物**，当前不可下载」 | 报告落在运行工作区之外或目录为空：登记与下载同源，登不上就不承诺可下载 |
| 「分片合并未产出统一 HTML（status=…）」 | 合并器失败/超时：看同批 blob 是否齐全，必要时重跑收口片 |

- 合并**在收口片终态之前同步执行**，所以「run 已终态但没报告」只会出现在**失败/缺片**场景，不会是「还在后台跑」。
- 失败/跳过时框架会**清掉本次输出目录**（避免上一轮残留的 `index.html` 被当成这次的产物）；因此不要手工往 `merged-report/` 里塞文件。
- 取统一报告：`GET /api/v1/runs/{runId}/artifacts?kind=merged-html-report&limit=100`（产物列表默认 20 条、按创建时间升序，产物多时报告在最后一页）。

### 9.3 分片出现「0 项」或 `ENGINE_ERROR`（③）

| 现象 | 真实原因 | 处置 |
|---|---|---|
| 该分片 `stats` 全 0、`status=passed`、`exitCode=0`，`warnings` 含「本分片（x/y）没有成员」 | 成员数 < 分片数：**合法空片**，按 0 项通过收口，不调引擎 | **不是故障**。减小 `shard.total` 或增加成员；空片不代表「全绿」 |
| `status=error`、`error.code=ENGINE_ERROR` | 把官方 `--shard` 写进了**逐调用** config：官方按**测试文件**分片，一次调用只有 1 个 test，`2/2` 会选中 0 项（`run.diagnostics.command[]` 里能直接看到带的 `--shard` 参数） | 去掉官方 `--shard`：`options.shard` 只用于 **api 层切成员**（框架默认走这条路径），不要自建批模式硬透传 |

- 判断口径：`run.shards[]` 里该片 `status=missing`/`failed` 才需要补跑；`passed` + 0 项属空片。
- 一批怎么算：同 target + 同 `shard.total` + `current` 覆盖 `1..total`。

### 9.4 退出码假绿：管道 `tail` 恒 0（④）

```bash
# ❌ 假绿：$? 取的是 tail 的退出码，永远 0
pnpm -r run test:unit | tail -n 20

# ✅ PIPESTATUS：取管道第一段的真实退出码（必须在管道后**紧接着**读，中间别插命令）
pnpm -r run test:unit | tail -n 20; echo "exit=${PIPESTATUS[0]}"

# ✅ 不用管道：日志落盘，退出码直接可得
pnpm -r run test:unit >>/tmp/unit.log 2>&1; echo "exit=$?"

# ✅ 既要屏幕输出又要真退出码
set -o pipefail
pnpm -r run test:unit 2>&1 | tee /tmp/unit.log; echo "exit=$?"
```

- 门禁（类型检查 / 单测 / 构建 / 生成物 `--check` / e2e）的 **0 必须这样取**；管道 `tail` 得到的 0 **不能**当放行证据。
- 本 skill 的命令都在 bash（Windows 上是 MSYS bash）下跑，`PIPESTATUS` 与 `pipefail` 都可用；PowerShell 里对应的是 `$LASTEXITCODE`（不是 `$?`）。
