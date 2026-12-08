/**
 * 框架提供的 Agent 交接提示词模板（官方 `init-agents --prompts` 无产物时的回退）。
 *
 * 纪律：框架不内置 LLM、不声称「已生成测试/已修复」；模板只描述与官方
 * planner/generator/healer/coverage 对齐的**输入要求**，source 固定为 framework，
 * UI 必须据此标注来源。
 */

import type { AgentPrompt } from '@pw-auto/contracts';

export const AGENT_PROMPT_KEYS = ['plan', 'generate', 'heal', 'coverage'] as const;
export type AgentPromptKey = (typeof AGENT_PROMPT_KEYS)[number];

export interface AgentPromptTemplate extends AgentPrompt {
  key: AgentPromptKey;
  source: 'framework';
}

export const FRAMEWORK_PROMPT_TEMPLATES: AgentPromptTemplate[] = [
  {
    key: 'plan',
    title: '规划（planner 交接模板 · 框架提供）',
    body: [
      '目标：与官方 playwright-test planner 对齐的规划输入。',
      '1) 先由外部 coding agent 加载官方 planner 定义（init-agents 产物），不要在本框架内伪造 AI 规划。',
      '2) 提供被测页面入口 URL、期望业务路径、边界与错误场景。',
      '3) 要求输出 Markdown 计划：每个场景含标题、步骤、期望结果、初始状态假设。',
      '4) 计划落盘到受控目录（specs/），由本框架的只读浏览接口展示。',
    ].join('\n'),
    source: 'framework',
  },
  {
    key: 'generate',
    title: '生成（generator 交接模板 · 框架提供）',
    body: [
      '目标：与官方 playwright-test generator 对齐的生成输入。',
      '1) 逐条把 plan 中的场景交给 generator，一次只做一个场景，不并行。',
      '2) generator 需在真实浏览器中逐步执行并写入 tests/<group>/<scenario>.spec.ts（官方 generator_write_test）。',
      '3) 生成后用本框架「运行」功能以官方 @playwright/test 复核，禁止用本框架自研断言。',
    ].join('\n'),
    source: 'framework',
  },
  {
    key: 'heal',
    title: '修复（healer 交接模板 · 框架提供）',
    body: [
      '目标：与官方 playwright-test healer 对齐的失败修复输入。',
      '1) 先在本框架创建运行，取失败项的官方错误、trace、截图（GET /runs/{id}/items、/artifacts）。',
      '2) 把失败明细交给外部 coding agent 的 healer，由其 test_run/test_debug 取证并修改测试代码。',
      '3) 修不好且确认测试正确时，官方约定用 test.fixme() 并写注释；本框架不承诺「一键修复成功」。',
    ].join('\n'),
    source: 'framework',
  },
  {
    key: 'coverage',
    title: '覆盖（coverage 交接模板 · 框架提供）',
    body: [
      '目标：补齐覆盖缺口。',
      '1) 以本框架用例/数据集/运行历史为清单，找出未覆盖的业务路径。',
      '2) 交回 planner → generator 流程；一个场景一个测试文件。',
      '3) 覆盖结论由人工与外部 coding agent 判定，本框架只提供清单与运行证据。',
    ].join('\n'),
    source: 'framework',
  },
];

/** 取框架模板（可按 key 过滤；未知 key 忽略）。 */
export function getFrameworkPromptTemplates(keys?: readonly string[]): AgentPromptTemplate[] {
  if (keys === undefined || keys.length === 0) return [...FRAMEWORK_PROMPT_TEMPLATES];
  const wanted = new Set(keys);
  return FRAMEWORK_PROMPT_TEMPLATES.filter((template) => wanted.has(template.key));
}
