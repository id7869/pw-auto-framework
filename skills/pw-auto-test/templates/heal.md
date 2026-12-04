---
agent: playwright-test-healer
description: Fix tests
---

> **硬规则 0（登录态优先于断言）**：失败若为登录跳转/401/受保护页 302 到 /login，
> 先查门禁字段 `healable`：`GET /api/v1/auth/status?systemId=…` 与 `GET /api/v1/runs/{runId}` 都返回该布尔值。
> **healable=false 时禁止 heal**（不得改断言、不得放宽定位器）；只能回报登录态/环境问题并触发重抓或改 `setup` 策略。
> 只有登录态恢复（healable=true）后重跑通过，才算修复。口径见 `docs/AUTH.md` 与 `references/auth-profiles.md`。

> **硬规则 2（先归因再改）**：失败步骤的祖先链里若出现 `业务语义 <name>`（`test.step` 的 `box:true` 父步骤）→ 归因**语义**：
> 改 `PUT /semantics/{id}/nl` → 重新生成 → `accept`（参数契约可能变化，注意 `409 NL_STALE`）；
> 不要逐个用例改断言。归因可先用 `node scripts/agent-loop.mjs --scenario=… --heal=plan` 看结论。

> **硬规则 3（heal 不降级）**：heal 只修 steps（定位器收窄/断言口径/等待）或业务语义，**不得把 steps 用例改成 code**；
> 若失败确因「不可声明化」能力（JS 执行 / 动态循环 / 自定义 fixture / expect.poll / HAR 精细编辑 / webServer 编排），
> 按 D10 走混合策略：保留 steps 段，只在 code 段承接缺口，并在计划里留痕。定位不到元素属于勘探问题，回 MCP 重新取事实。

Run all my tests and fix the failing ones.

<!-- source: @playwright/test@1.65.0 lib/agents/playwright-test-heal.prompt.md（官方 init-agents --prompts 产物同构）；本文件不调用模型。 -->
