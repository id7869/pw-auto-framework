/**
 * v3：框架自带的「证据包 fixture」——由 specCompiler 内联进生成的规格文件。
 *
 * 设计要点（docs/OPTIMIZATION_PLAN.md §4.3）：
 * - 用官方 test.extend + { auto: true } 注入，用例代码零改动；
 * - 只在用例失败 / 超时（status !== expectedStatus）时采集，成功用例直接 return，不落任何文件；
 * - 采集三样证据 + 一份清单，统一走 testInfo.attach 挂到官方附件（JSON 报告会记录附件 path）：
 *   aria（.yml，page.locator('body').ariaSnapshot()）、console（.txt）、network（.json）、manifest（.json）；
 * - 真正的 evidence.zip 由 runner（src/runner/evidence.ts）按 itemKey 打包，
 *   规格侧只负责「把证据落到 testInfo.outputDir」，这样生成代码保持小而确定。
 *
 * 为什么内联而不是 import 框架模块：生成规格在 <workspace>/specs 下，
 * 工作区可能在仓库外（只保证能解析 @playwright/test），内联可彻底避免模块解析不确定性。
 */

import { ARTIFACT_CONTENT_TYPES } from '@pw-auto/contracts';
import { jsonLiteral } from './expressions.ts';

/** 证据附件名前缀（runner 按此前缀识别证据附件并打包） */
export const EVIDENCE_ATTACHMENT_PREFIX = 'evidence-';

/** 证据附件名（官方 JSON 报告里的 attachments[].name） */
export const EVIDENCE_ATTACHMENT_NAMES = {
  aria: 'evidence-aria',
  console: 'evidence-console',
  network: 'evidence-network',
  manifest: 'evidence-manifest',
} as const;

/** 证据包内的文件名（与附件文件 basename 保持一致） */
export const EVIDENCE_FILE_NAMES = {
  aria: 'aria.yml',
  console: 'console.txt',
  network: 'network.json',
  manifest: 'manifest.json',
} as const;

/** 证据包产物名（runner 写入 <workspace>/evidence/<itemKey>/evidence.zip） */
export const EVIDENCE_BUNDLE_FILE_NAME = 'evidence.zip';

/** 证据包目录名（相对 workspaceDir） */
export const EVIDENCE_BUNDLE_DIR_NAME = 'evidence';

/**
 * 附件名 / 文件名占位符 → 常量值（在模块加载期替换进模板）。
 * 纪律（t8-F1）：规格里绝不再写第二份附件名；改 EVIDENCE_ATTACHMENT_NAMES / EVIDENCE_FILE_NAMES
 * 即自动生效，单测断言「模板包含每个常量值」会在漏改时变红。
 * aria 的 contentType 也取自 contracts 的 ARTIFACT_CONTENT_TYPES（t8-F2 单一来源）。
 */
const EVIDENCE_NAME_PLACEHOLDERS: Readonly<Record<string, string>> = {
  __ATT_ARIA__: `'${EVIDENCE_ATTACHMENT_NAMES.aria}'`,
  __FILE_ARIA__: `'${EVIDENCE_FILE_NAMES.aria}'`,
  __CT_ARIA__: `'${ARTIFACT_CONTENT_TYPES['aria-failure']}'`,
  __ATT_CONSOLE__: `'${EVIDENCE_ATTACHMENT_NAMES.console}'`,
  __FILE_CONSOLE__: `'${EVIDENCE_FILE_NAMES.console}'`,
  __ATT_NETWORK__: `'${EVIDENCE_ATTACHMENT_NAMES.network}'`,
  __FILE_NETWORK__: `'${EVIDENCE_FILE_NAMES.network}'`,
  __ATT_MANIFEST__: `'${EVIDENCE_ATTACHMENT_NAMES.manifest}'`,
  __FILE_MANIFEST__: `'${EVIDENCE_FILE_NAMES.manifest}'`,
};

function substituteEvidenceNames(line: string): string {
  let output = line;
  for (const [token, value] of Object.entries(EVIDENCE_NAME_PLACEHOLDERS)) {
    output = output.split(token).join(value);
  }
  return output;
}

/**
 * 证据包 fixture 的**前缀块**模板（占位符 __CASE_ID__ / __CASE_NAME__ 由 JSON 字面量替换）：
 * 常量声明 + 空行 + 说明注释。与成员块拆开是为了 v5 能和 sessionStorage 种子 fixture
 * 合并到同一次 `pwAutoBaseTest.extend({...})`（分开 extend 会互相覆盖）。
 */
const FIXTURE_PREFIX_TEMPLATE_SOURCE: readonly string[] = [
  "const PW_AUTO_EVIDENCE = { caseId: __CASE_ID__, caseName: __CASE_NAME__ };",
  "",
  "// v3 证据包 fixture（框架生成，auto: true）：失败/超时才采集，成功用例不产出任何文件。",
];

/** 证据包 fixture 的**成员块**模板（不含 extend 包装） */
const FIXTURE_MEMBER_TEMPLATE_SOURCE: readonly string[] = [
  "  pwAutoEvidence: [",
  "    async ({ page }, use, testInfo) => {",
  "      const consoleLines = [];",
  "      const networkEntries = [];",
  "      const onConsole = (message) => {",
  "        if (consoleLines.length < 500) consoleLines.push(message.type() + ': ' + message.text());",
  "      };",
  "      const onResponse = (response) => {",
  "        if (networkEntries.length >= 500) return;",
  "        const request = response.request();",
  "        networkEntries.push({ method: request.method(), url: request.url(), resourceType: request.resourceType(), status: response.status() });",
  "      };",
  "      const onRequestFailed = (request) => {",
  "        if (networkEntries.length >= 500) return;",
  "        const failure = request.failure();",
  "        networkEntries.push({ method: request.method(), url: request.url(), resourceType: request.resourceType(), status: null, failure: failure === null || failure === undefined ? 'unknown' : failure.errorText });",
  "      };",
  "      page.on('console', onConsole);",
  "      page.on('response', onResponse);",
  "      page.on('requestfailed', onRequestFailed);",
  "      await use();",
  "      page.off('console', onConsole);",
  "      page.off('response', onResponse);",
  "      page.off('requestfailed', onRequestFailed);",
  "      // 成功用例（含 skip）不产出证据包：只对「实际结果 !== 期望结果」采集。",
  "      if (testInfo.status === testInfo.expectedStatus) return;",
  "      const evidenceDir = path.join(testInfo.outputDir, 'evidence');",
  "      fs.mkdirSync(evidenceDir, { recursive: true });",
  "      const writeEvidence = (name, body) => {",
  "        const filePath = path.join(evidenceDir, name);",
  "        fs.writeFileSync(filePath, body, 'utf8');",
  "        return filePath;",
  "      };",
  "      let aria = '';",
  "      try {",
  "        aria = await page.locator('body').ariaSnapshot();",
  "      } catch (error) {",
  "        const reason = error !== null && error !== undefined && error.message ? error.message : String(error);",
  "        aria = '# aria snapshot unavailable: ' + reason + '\\n';",
  "      }",
  "      // 空 aria（页面无可访问树）也要落非空占位：产物契约要求 sizeBytes > 0（A5-1）",
  "      if (aria.trim() === '') aria = '# (empty aria snapshot)';",
  "      const manifest = {",
  "        schemaVersion: 1,",
  "        caseId: PW_AUTO_EVIDENCE.caseId,",
  "        caseName: PW_AUTO_EVIDENCE.caseName,",
  "        title: testInfo.title,",
  "        projectName: testInfo.project.name,",
  "        status: testInfo.status,",
  "        expectedStatus: testInfo.expectedStatus,",
  "        retry: testInfo.retry,",
  "        files: [__FILE_ARIA__, __FILE_CONSOLE__, __FILE_NETWORK__],",
  "      };",
  "      const entries = [",
  "        [__ATT_ARIA__, __FILE_ARIA__, aria, __CT_ARIA__],",
  "        [__ATT_CONSOLE__, __FILE_CONSOLE__, consoleLines.length === 0 ? '(no console output)' : consoleLines.join('\\n') + '\\n', 'text/plain'],",
  "        [__ATT_NETWORK__, __FILE_NETWORK__, JSON.stringify({ entries: networkEntries }, null, 2) + '\\n', 'application/json'],",
  "        [__ATT_MANIFEST__, __FILE_MANIFEST__, JSON.stringify(manifest, null, 2) + '\\n', 'application/json'],",
  "      ];",
  "      for (const entry of entries) {",
  "        await testInfo.attach(entry[0], { path: writeEvidence(entry[1], entry[2]), contentType: entry[3] });",
  "      }",
  "    },",
  "    { auto: true },",
  "  ],",
];

/** 已代入附件名/文件名常量的模板（模块加载期一次完成，保证确定性） */
const FIXTURE_PREFIX_TEMPLATE: readonly string[] = FIXTURE_PREFIX_TEMPLATE_SOURCE.map(substituteEvidenceNames);
const FIXTURE_MEMBER_TEMPLATE: readonly string[] = FIXTURE_MEMBER_TEMPLATE_SOURCE.map(substituteEvidenceNames);

/** 证据包前缀块行数（常量 + 空行 + 注释） */
export const EVIDENCE_FIXTURE_PREFIX_LINES = FIXTURE_PREFIX_TEMPLATE.length;

/** 证据包成员块行数（不含 extend 包装） */
export const EVIDENCE_FIXTURE_MEMBER_LINES = FIXTURE_MEMBER_TEMPLATE.length;

/** 证据包 fixture 整块行数（前缀 + extend 开 + 成员 + extend 闭）—— 值保持与重构前一致 */
export const EVIDENCE_FIXTURE_BLOCK_LINES = EVIDENCE_FIXTURE_PREFIX_LINES + 2 + EVIDENCE_FIXTURE_MEMBER_LINES;

function substituteCase(input: { caseId: string; caseName: string }, line: string): string {
  return line.replace('__CASE_ID__', jsonLiteral(input.caseId)).replace('__CASE_NAME__', jsonLiteral(input.caseName));
}

/** 前缀块：`const PW_AUTO_EVIDENCE = {...};` + 空行 + 注释行（不含 extend 包装） */
export function buildEvidenceFixturePrefixLines(input: { caseId: string; caseName: string }): string[] {
  return FIXTURE_PREFIX_TEMPLATE.map((line) => substituteCase(input, line));
}

/** 成员块：`pwAutoEvidence: [ ... { auto: true } ],`（不含 extend 包装；成员块本身不含用例字面量） */
export function buildEvidenceFixtureMemberLines(input: { caseId: string; caseName: string }): string[] {
  void input;
  return [...FIXTURE_MEMBER_TEMPLATE];
}

/**
 * 证据包 preamble 相对「无 fixture 规格」多出的行数 —— 供 runner 把运行期行号换算回 preview 行号：
 * - import 由 1 行变 3 行（+2）；
 * - fixture 块 EVIDENCE_FIXTURE_BLOCK_LINES 行；
 * - 块后空行（+1）。
 * 合计 = 块行数 + 3；该口径由单测锁定（编译产物实际行差必须等于本常量）。
 */
export const EVIDENCE_FIXTURE_PREAMBLE_LINES = EVIDENCE_FIXTURE_BLOCK_LINES + 3;

/**
 * 生成证据包 fixture 的规格源码行（确定性：同 caseId/caseName 必得同一份文本）。
 * 调用方负责先发射 `import { test as pwAutoBaseTest, expect } from '@playwright/test'` 与
 * `import fs from 'node:fs'` / `import path from 'node:path'`。
 */
export function buildEvidenceFixtureLines(input: { caseId: string; caseName: string }): string[] {
  return [
    ...buildEvidenceFixturePrefixLines(input),
    'const test = pwAutoBaseTest.extend({',
    ...buildEvidenceFixtureMemberLines(input),
    '});',
  ];
}
