---
agent: playwright-test-generator
description: Generate test plan
---

Generate tests for the test plan's bullet 1.1 Add item to card.

Test plan: `specs/coverage.plan.md`

> **业务语义（v5）**：计划里要复用的业务能力（如「登录」「下单」）应生成**一条** `semantic` 步骤，
> 不要复制语义内部的原子步骤：`{"id":"s3","action":"semantic","semanticId":"sem_123","args":{"account":"{{用户名}}"}}`。
> `args` 的值写**绑定模板**（可含 `{{列}}`）；语义内部只认形参，写列名会报未定义变量。
> 必填实参缺失 → `SEMANTIC_PARAM_MISSING`；未声明的实参键只告警（`SEMANTIC_ARG_UNDECLARED`）。

<!-- source: @playwright/test@1.65.0 lib/agents/playwright-test-generate.prompt.md（官方 init-agents --prompts 产物同构）；本文件不调用模型。 -->
