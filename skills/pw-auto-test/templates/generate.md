---
agent: playwright-test-generator
description: Generate test plan
---

Generate tests for the test plan's bullet 1.1 Add item to card.

Test plan: `specs/coverage.plan.md`

> **动作与字段以 `references/action-catalog.md` 为准**（83 个动作的字段/官方 API/示例，由 contracts 生成）。
> 生成后先自查：动作名在目录里、必填字段齐全、target 用官方定位族（role/testId/label/placeholder/text/alt/title/css/xpath/page/frame/pipeline）。
> **坐标 / 触屏五动作**（`mouseClick`/`mouseDown`/`mouseUp`/`tap`/`locatorTap`）已结构化：坐标动作给 `x`/`y` 且**不要** `target`，
> `locatorTap` 必须给 `target`；`tap` 与 `locatorTap` 依赖 context `hasTouch: true`（用例 `config.use.hasTouch` 或项目 `use`），
> 编译期会产出 `TOUCH_REQUIRES_HASTOUCH` 告警。坐标点击必须配状态断言（「点了没报错」不算通过）。

> **业务语义（v5）**：计划里要复用的业务能力（如「登录」「下单」）应生成**一条** `semantic` 步骤，
> 不要复制语义内部的原子步骤：`{"id":"s3","action":"semantic","semanticId":"sem_123","args":{"account":"{{用户名}}"}}`。
> `args` 的值写**绑定模板**（可含 `{{列}}`）；语义内部只认形参，写列名会报未定义变量。
> 必填实参缺失 → `SEMANTIC_PARAM_MISSING`；未声明的实参键只告警（`SEMANTIC_ARG_UNDECLARED`）。

<!-- source: @playwright/test@1.65.0 lib/agents/playwright-test-generate.prompt.md（官方 init-agents --prompts 产物同构）；本文件不调用模型。 -->
