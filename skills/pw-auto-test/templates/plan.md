---
agent: playwright-test-planner
description: Create test plan
---

Create test plan for "add to cart" functionality of my app.

- Seed file: `${seedFile}`
- Test plan: `specs/coverage.plan.md`

## 探索（框架增量：MCP 默认开启）

- 生成 steps 前先用框架 MCP 会话取事实：`POST /api/v1/mcp/sessions` → `browser_navigate` / `browser_snapshot` / `browser_find` → `DELETE /api/v1/mcp/sessions/{id}`。
- 计划里逐条记录真实定位事实（role+name、testId、label/placeholder、css 兜底及原因），以及页面结构要点。
- 禁止在没有 MCP 事实的情况下凭猜测写定位器。

## 降级判定（框架增量：D10）

- 默认整条用例走 steps（78 个动作，见 `references/action-catalog.md`）；右击/上传/拖拽/派发事件/键盘鼠标/iframe/
  多 tab/网络拦截/索引与过滤/22 条断言都有结构化步骤，**不得以这些理由降级**。
- 只有 7 类「不可声明化」能力才降级 code：任意 JS 执行（evaluate/waitForFunction/addInitScript）、运行时数据驱动的动态
  循环/分支、自定义 fixture、expect.poll 轮询断言、HAR 精细编辑、webServer/globalSetup 级编排。
- **定位失败不得降级**：找不到元素/超时/重复命中的处理是回 MCP 重新勘探并修 steps 定位。
- 降级必须在本节写明：**被跳过的 NL 行号、能力缺口、为何 steps 无法表达、由哪条 code 用例承接**。
- 能拆则拆：steps 段保留 stepOrigin 与 accept 门禁，code 段只承担缺口部分。

<!-- source: @playwright/test@1.65.0 lib/agents/playwright-test-plan.prompt.md（官方 init-agents --prompts 产物同构）；本文件不调用模型。 -->
