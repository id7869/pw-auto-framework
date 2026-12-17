/**
 * 为每次 run 生成官方 playwright.config.ts（确定性，无用户输入拼接到代码结构里）。
 *
 * 官方依据：
 * - config 选项：https://playwright.dev/docs/test-configuration（testDir/outputDir/timeout/retries/workers/fullyParallel/
 *   failOnFlakyTests/reporter/use/projects）
 * - trace/screenshot/video：https://playwright.dev/docs/test-use-options
 * - 代理：https://playwright.dev/docs/network#http-proxy（use.proxy{server,bypass}）
 * - v3 断言配置：https://playwright.dev/docs/test-api/class-testconfig#property-testconfig-expect
 *   （timeout / toHaveScreenshot{maxDiffPixels,maxDiffPixelRatio,threshold,animations,caret,scale,stylePath} /
 *    toMatchAriaSnapshot）
 * - v3 基线：snapshotPathTemplate / updateSnapshots（class-testconfig）
 * - v3 blob reporter（与 json 并存，供 merge-reports 合并）：https://playwright.dev/docs/test-sharding
 *
 * 纪律：缺省值不发射任何多余键 —— 同输入同输出，且与 v2 逐字节一致（键排序用 localeCompare）。
 */

import path from 'node:path';

import type { EngineAuthStateOption, ResolvedEngineRunOptions } from '../types.ts';
import { jsonLiteral } from '../compiler/expressions.ts';

export const PLAYWRIGHT_PROJECT_NAME = 'pw-auto';

/** v4：独立 setup 跑批的项目名（与业务 config 分离，不用 dependencies） */
export const AUTH_SETUP_PROJECT_NAME = 'setup';

/**
 * v2：非受信任配置（webServer / globalSetup / globalTeardown）。
 * 这三个字段能拉起任意进程，因此只有显式设置 PW_ENABLE_UNTRUSTED_CONFIG=1 时才透传。
 */
export interface UntrustedPlaywrightConfig {
  webServer?: unknown;
  globalSetup?: string;
  globalTeardown?: string;
}

export interface PlaywrightConfigInput {
  workspaceDir: string;
  specsDir: string;
  outputDir: string;
  reportPath: string;
  htmlReportDir?: string;
  /** v3：blob 报告目录（与 json 并存；由 runner 经 shouldEmitBlobReport 决定是否传入） */
  blobReportDir?: string;
  options: ResolvedEngineRunOptions;
  /** v4：登录态（只写业务项目 use，绝不进全局 use） */
  auth?: EngineAuthStateOption;
  /** v2：非受信任配置（默认丢弃，见 UntrustedPlaywrightConfig 注释） */
  untrusted?: UntrustedPlaywrightConfig;
}

/** 项目级 use 覆盖 → 官方 config 文本片段（键排序保证确定性） */
function projectUseEntries(project: NonNullable<ResolvedEngineRunOptions['projects']>[number]): string[] {
  const use = project.use as Record<string, string | number | boolean | string[]> | undefined;
  if (use === undefined) return [];
  return Object.keys(use)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => key + ': ' + jsonLiteral(use[key]));
}

/** 合并项目 use：基准项（browserName/channel/storageState）在前，覆盖项在后 */
function mergeProjectUse(base: readonly string[], overrides: readonly string[]): string[] {
  const merged = new Map<string, string>();
  const keyOf = (entry: string): string => entry.slice(0, entry.indexOf(':'));
  for (const entry of base) merged.set(keyOf(entry), entry);
  for (const entry of overrides) merged.set(keyOf(entry), entry);
  return [...merged.values()];
}

export interface GeneratedPlaywrightConfig {
  configPath: string;
  content: string;
}

/**
 * t8-F6：blob reporter 何时开启。
 *
 * 缺省只在分片（shard.total > 1）时开启 —— 单项目 run 的产物清单必须与 v2 一致，
 * 不能因为 v3 加了 blob 双写就每次多一个 blob-report/report.zip。
 * 显式 blobReport=true/false 时以调用方为准（分片合并场景可强制打开）。
 */
export function shouldEmitBlobReport(options: Pick<ResolvedEngineRunOptions, 'shard' | 'blobReport'>): boolean {
  if (options.blobReport !== null) return options.blobReport;
  return options.shard !== null && options.shard.total > 1;
}

/** 官方 config.expect 的对象字面量（键排序 localeCompare，保证同输入同输出）。 */
function buildExpectLiteral(
  expect: ResolvedEngineRunOptions['expect'],
  caseTimeoutMs: number,
): string {
  const timeout = expect.timeoutMs ?? Math.min(5000, caseTimeoutMs);
  const parts: string[] = [`timeout: ${timeout}`];
  const screenshot = expect.toHaveScreenshot;
  if (screenshot !== undefined) {
    const keys = Object.keys(screenshot).sort((a, b) => a.localeCompare(b));
    if (keys.length > 0) {
      const body = keys
        .map((key) => `${key}: ${jsonLiteral((screenshot as Record<string, unknown>)[key])}`)
        .join(', ');
      parts.push(`toHaveScreenshot: { ${body} }`);
    }
  }
  // 契约字段是 timeoutMs，官方 config.expect.toMatchAriaSnapshot 的键名是 timeout（1.65 实测可加载）。
  const aria = expect.toMatchAriaSnapshot;
  if (aria !== undefined && aria.timeoutMs !== undefined) {
    parts.push(`toMatchAriaSnapshot: { timeout: ${aria.timeoutMs} }`);
  }
  return `{ ${parts.join(', ')} }`;
}

interface BrowserSelection {
  browserName: 'chromium' | 'firefox' | 'webkit';
  channel?: 'chrome' | 'msedge';
}

export function mapBrowserSelection(browser: ResolvedEngineRunOptions['browser']): BrowserSelection {
  switch (browser) {
    case 'chrome':
      return { browserName: 'chromium', channel: 'chrome' };
    case 'msedge':
      return { browserName: 'chromium', channel: 'msedge' };
    case 'firefox':
      return { browserName: 'firefox' };
    case 'webkit':
      return { browserName: 'webkit' };
    case 'chromium':
    default:
      return { browserName: 'chromium' };
  }
}

function assertAbsolute(label: string, value: string): void {
  if (!path.isAbsolute(value)) {
    throw new Error(`${label} 必须是绝对路径：${value}`);
  }
}

/**
 * 生成配置文本与路径。纯函数（不写盘），便于单测断言。
 */
export function buildPlaywrightConfig(input: PlaywrightConfigInput): GeneratedPlaywrightConfig {
  assertAbsolute('workspaceDir', input.workspaceDir);
  assertAbsolute('specsDir', input.specsDir);
  assertAbsolute('outputDir', input.outputDir);
  assertAbsolute('reportPath', input.reportPath);
  const browser = mapBrowserSelection(input.options.browser);
  const options = input.options;
  // v2：运行级 use 覆盖（已按官方 test.use 白名单校验；空对象时输出与 v1 逐字节一致）
  const runUseEntries = Object.keys(options.use)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => key + ': ' + jsonLiteral((options.use as Record<string, unknown>)[key]));
  // v2/v3：官方 config.expect（缺省 timeout 仍是 v1 的 min(5000, caseTimeoutMs)；其余键按入参全量透传）
  const expectLiteral = buildExpectLiteral(options.expect, options.caseTimeoutMs);

  const commonUse: string[] = [];
  commonUse.push(`headless: ${input.options.headed ? 'false' : 'true'}`);
  commonUse.push(`trace: ${jsonLiteral(input.options.trace)}`);
  commonUse.push(`screenshot: ${jsonLiteral(input.options.screenshot)}`);
  commonUse.push(`video: ${jsonLiteral(input.options.video)}`);
  if (input.options.proxy !== undefined) {
    const proxyParts = [`server: ${jsonLiteral(input.options.proxy.server)}`];
    if (input.options.proxy.bypass !== undefined) proxyParts.push(`bypass: ${jsonLiteral(input.options.proxy.bypass)}`);
    commonUse.push(`proxy: { ${proxyParts.join(', ')} }`);
  }
  commonUse.push(...runUseEntries);

  const projectUse: string[] = [`browserName: ${jsonLiteral(browser.browserName)}`];
  if (browser.channel !== undefined) projectUse.push(`channel: ${jsonLiteral(browser.channel)}`);
  // v4：登录态只能挂业务项目。P0 实测：写进全局 use 会注入 setup 项目造成 cookie 泄漏。
  if (input.auth !== undefined) {
    assertAbsolute('auth.statePath', input.auth.statePath);
    projectUse.push(`storageState: ${jsonLiteral(input.auth.statePath)}`);
    // v5：sidecar 只做路径校验，**不在 config 里发射任何新行**（种子只走 spec fixture；无 seed 时 config 零 diff）
    if (input.auth.sessionStoragePath !== undefined) {
      assertAbsolute('auth.sessionStoragePath', input.auth.sessionStoragePath);
    }
  }

  // JSON 报告永远是第一 reporter（唯一入库契约）；html / blob 只做并存追加，不解析 stdout。
  const reporterParts: string[] = [`['json', { outputFile: ${jsonLiteral(input.reportPath)} }]`];
  if (input.htmlReportDir !== undefined) {
    assertAbsolute('htmlReportDir', input.htmlReportDir);
    reporterParts.push(`['html', { outputFolder: ${jsonLiteral(input.htmlReportDir)}, open: 'never' }]`);
  }
  if (input.blobReportDir !== undefined) {
    assertAbsolute('blobReportDir', input.blobReportDir);
    reporterParts.push(`['blob', { outputDir: ${jsonLiteral(input.blobReportDir)} }]`);
  }

  const lines: string[] = [];
  lines.push('// generated by pw-auto-framework; do not edit.');
  lines.push("import { defineConfig } from '@playwright/test';");
  lines.push('');
  lines.push('export default defineConfig({');
  lines.push(`  testDir: ${jsonLiteral(input.specsDir)},`);
  lines.push(`  outputDir: ${jsonLiteral(input.outputDir)},`);
  lines.push(`  timeout: ${input.options.caseTimeoutMs},`);
  lines.push(`  expect: ${expectLiteral},`);
  // v3：快照路径模板 / 基线更新策略（缺省值不发射 → 与 v2 逐字节一致）
  if (options.snapshotPathTemplate !== null) {
    lines.push(`  snapshotPathTemplate: ${jsonLiteral(options.snapshotPathTemplate)},`);
  }
  if (options.updateSnapshots !== 'none') {
    lines.push(`  updateSnapshots: ${jsonLiteral(options.updateSnapshots)},`);
  }
  lines.push(`  retries: ${input.options.retries},`);
  lines.push(`  workers: ${input.options.workers},`);
  lines.push(`  fullyParallel: ${input.options.workers > 1 ? 'true' : 'false'},`);
  // v2：分片 / 重复 / 失败上限 / forbid-only / 全局超时（缺省值不输出任何行 → 零回归）
  if (options.shard !== null) {
    lines.push(`  shard: { current: ${options.shard.current}, total: ${options.shard.total} },`);
  }
  if (options.repeatEach !== 1) lines.push(`  repeatEach: ${options.repeatEach},`);
  if (options.maxFailures !== 0) lines.push(`  maxFailures: ${options.maxFailures},`);
  if (options.forbidOnly) lines.push('  forbidOnly: true,');
  if (options.globalTimeout !== 0) lines.push(`  globalTimeout: ${options.globalTimeout},`);
  lines.push(`  failOnFlakyTests: ${input.options.failOnFlaky ? 'true' : 'false'},`);
  lines.push(`  reporter: [${reporterParts.join(', ')}],`);
  lines.push(`  use: { ${commonUse.join(', ')} },`);
  lines.push('  projects: [');
  if (options.projects.length === 0) {
    lines.push(`    { name: ${jsonLiteral(PLAYWRIGHT_PROJECT_NAME)}, use: { ${projectUse.join(', ')} } },`);
  } else {
    // v2：项目矩阵（每项都是业务项目；登录态仍只挂业务项目 use）
    for (const project of options.projects) {
      const merged = mergeProjectUse(projectUse, projectUseEntries(project));
      lines.push(`    { name: ${jsonLiteral(project.name)}, use: { ${merged.join(', ')} } },`);
    }
  }
  lines.push('  ],');
  // v2：非受信任配置默认丢弃（webServer/globalSetup/globalTeardown 可执行任意进程）
  const untrusted = input.untrusted;
  if (untrusted !== undefined && process.env['PW_ENABLE_UNTRUSTED_CONFIG'] === '1') {
    if (untrusted.globalSetup !== undefined) lines.push(`  globalSetup: ${jsonLiteral(untrusted.globalSetup)},`);
    if (untrusted.globalTeardown !== undefined) {
      lines.push(`  globalTeardown: ${jsonLiteral(untrusted.globalTeardown)},`);
    }
    if (untrusted.webServer !== undefined) lines.push(`  webServer: ${JSON.stringify(untrusted.webServer)},`);
  }
  lines.push('});');
  lines.push('');

  return {
    configPath: path.join(input.workspaceDir, 'playwright.config.ts'),
    content: lines.join('\n'),
  };
}

export interface AuthSetupConfigInput {
  /** 绝对路径：config 落在这里，官方 test 也在这里执行（node_modules 解析依赖它） */
  workspaceDir: string;
  /** 绝对路径：auth.setup.ts 所在目录（只放 setup 用例） */
  setupDir: string;
  /** 绝对路径：setup 的 JSON 报告输出 */
  reportPath: string;
}

/**
 * v4：独立的 setup 跑批配置（一次 --project=setup 调用）。
 *
 * 刻意**不含**业务项目、不含 dependencies、不含 storageState：
 * 业务用例的登录态由 state 模式注入（见 buildPlaywrightConfig），setup 只负责产出存档。
 */
export function buildAuthSetupConfig(input: AuthSetupConfigInput): GeneratedPlaywrightConfig {
  assertAbsolute('workspaceDir', input.workspaceDir);
  assertAbsolute('setupDir', input.setupDir);
  assertAbsolute('reportPath', input.reportPath);
  const outputDir = path.join(input.workspaceDir, 'test-results-auth-setup');
  const lines: string[] = [];
  lines.push('// generated by pw-auto-framework; auth setup config; do not edit.');
  lines.push("import { defineConfig } from '@playwright/test';");
  lines.push('');
  lines.push('export default defineConfig({');
  lines.push(`  testDir: ${jsonLiteral(input.setupDir)},`);
  lines.push(`  outputDir: ${jsonLiteral(outputDir)},`);
  lines.push('  timeout: 120000,');
  lines.push('  retries: 0,');
  lines.push('  workers: 1,');
  lines.push('  fullyParallel: false,');
  lines.push(`  reporter: [['json', { outputFile: ${jsonLiteral(input.reportPath)} }]],`);
  lines.push('  projects: [');
  lines.push(`    { name: ${jsonLiteral(AUTH_SETUP_PROJECT_NAME)}, testMatch: /\\.setup\\.ts$/, default: false },`);
  lines.push('  ],');
  lines.push('});');
  lines.push('');
  return { configPath: path.join(input.workspaceDir, 'auth-setup.config.ts'), content: lines.join('\n') };
}
