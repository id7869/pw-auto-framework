/**
 * 官方 `playwright cli` 命令面（docs/api-contract.md §9）。
 *
 * 口径（t6 起）：
 * - **启动期动态发现**：`node <cli.js> cli --help` 解析分组命令集，进程内缓存一次；
 * - PW_CLI_DISCOVERY=0（或探测失败）→ 用本文件的内置快照兜底，绝不放宽为「未知即放行」；
 * - denied = install / install-browser / install-deps / uninstall（安装副作用）+ config-print
 *   （导出运行配置，可能含凭据；即使动态发现到也一律 deny，不允许退化成 unknown/allow）；
 * - needsConfirm = run-code / eval（任意代码执行）+ attach / detach（接管用户真实浏览器，特权操作）；
 * - 其余官方命令（route、unroute、route-list、resume、show、step-over、recording-start/stop、video-* 系列）放行。
 */

import { runProcess } from '../process/process-tree.ts';
import { resolvePlaywrightCli } from '../playwrightCli.ts';

/** 内置快照：官方 `cli --help` 实测命令集（探测关闭/失败时兜底） */
export const CLI_SNAPSHOT_COMMANDS = [
  'open', 'attach', 'close', 'detach', 'goto', 'type', 'click', 'dblclick', 'fill', 'drag', 'drop',
  'hover', 'select', 'upload', 'check', 'uncheck', 'snapshot', 'find',
  'dialog-accept', 'dialog-dismiss', 'resize', 'delete-data',
  'go-back', 'go-forward', 'reload',
  'press', 'keydown', 'keyup',
  'mousemove', 'mousedown', 'mouseup', 'mousewheel',
  'screenshot', 'pdf',
  'tab-list', 'tab-new', 'tab-close', 'tab-select',
  'state-load', 'state-save',
  'cookie-list', 'cookie-get', 'cookie-set', 'cookie-delete', 'cookie-clear',
  'localstorage-list', 'localstorage-get', 'localstorage-set', 'localstorage-delete', 'localstorage-clear',
  'sessionstorage-list', 'sessionstorage-get', 'sessionstorage-set', 'sessionstorage-delete', 'sessionstorage-clear',
  'set-color-scheme', 'set-reduced-motion', 'set-forced-colors', 'set-contrast', 'set-media',
  'clear-color-scheme', 'clear-reduced-motion', 'clear-forced-colors', 'clear-contrast', 'clear-media',
  'requests', 'request', 'request-headers', 'request-body', 'response-headers', 'response-body',
  'route', 'route-list', 'unroute', 'network-state-set',
  'console',
  'recording-start', 'recording-stop',
  'tracing-start', 'tracing-stop',
  'video-start', 'video-stop', 'video-chapter', 'video-show-actions', 'video-hide-actions',
  'show', 'pause-at', 'resume', 'step-over', 'generate-locator', 'highlight',
  'webmcp-list', 'webmcp-call',
  'list', 'close-all', 'kill-all',
] as const;

/**
 * 需二次确认（等价任意 Playwright 代码执行 / 接管用户真实浏览器）。
 * t16 口径裁定：attach、detach 属特权操作，必须 confirm + PW_ENABLE_UNSAFE_TOOLS=1，
 * 不得因为官方目录“有这条命令”就落到 allow。
 */
export const CLI_CONFIRM_COMMANDS = ['run-code', 'eval', 'attach', 'detach'] as const;

/**
 * 显式拒绝（安装副作用 / 导出运行配置；即使发现到也一律拒绝）。
 * t16 口径裁定：config-print 会导出可能含凭据的运行配置，即使动态发现到也必须保持 deny。
 */
export const CLI_DENIED_COMMANDS = ['install', 'install-browser', 'install-deps', 'uninstall', 'config-print'] as const;

/** 全局选项（不是命令；发现时排除） */
export const CLI_GLOBAL_OPTIONS = ['--help', '--json', '--raw', '--version'] as const;

export type CliCommand = (typeof CLI_SNAPSHOT_COMMANDS)[number];

/** 命令目录（发现结果或快照兜底） */
export interface CliCommandCatalogue {
  allow: string[];
  needsConfirm: string[];
  deny: string[];
  /** discovered = 来自官方 --help 实测；snapshot = 内置快照兜底 */
  source: 'discovered' | 'snapshot';
  /** 分组名 → 该组命令（仅 discovered 时非空） */
  groups: Record<string, string[]>;
  /** 探测失败原因（source=snapshot 且曾尝试探测时非空） */
  error?: string;
}

const DENIED = new Set<string>(CLI_DENIED_COMMANDS);
const CONFIRM = new Set<string>(CLI_CONFIRM_COMMANDS);
const GLOBAL_OPTIONS = new Set<string>(CLI_GLOBAL_OPTIONS);

/** 解析官方 `cli --help` 输出：分组标题 + 每行首个 token 即命令 */
export function parseCliHelpCommands(text: string): { commands: string[]; groups: Record<string, string[]> } {
  const commands: string[] = [];
  const groups: Record<string, string[]> = {};
  let currentGroup = 'General';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '');
    const trimmed = line.trim();
    if (trimmed === '') continue;
    // 分组标题：`Core:` / `Save as:` / `Global options:`（行首无缩进，冒号结尾）
    const groupMatch = /^([A-Za-z][A-Za-z ]*):$/.exec(trimmed);
    if (groupMatch !== null && !line.startsWith(' ')) {
      currentGroup = groupMatch[1] as string;
      continue;
    }
    // 命令行：缩进 2 空格 + 小写命令名（其后是参数/说明或行尾）
    const commandMatch = /^\s{1,8}([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?:\s|$)/.exec(line);
    if (commandMatch === null) continue;
    const command = commandMatch[1] as string;
    if (GLOBAL_OPTIONS.has(command)) continue;
    if (commands.includes(command)) continue;
    commands.push(command);
    const bucket = groups[currentGroup] ?? (groups[currentGroup] = []);
    if (!bucket.includes(command)) bucket.push(command);
  }
  return { commands, groups };
}

/** 由命令全集构造目录（denied/confirm 分流；deny 优先） */
export function buildCliCatalogue(input: {
  commands: readonly string[];
  source: 'discovered' | 'snapshot';
  groups?: Record<string, string[]>;
  error?: string;
}): CliCommandCatalogue {
  const allow: string[] = [];
  // 确认命令始终登记（即使发现结果里没有，也绝不放行到 allow）
  const needsConfirm: string[] = [...CLI_CONFIRM_COMMANDS];
  const deny: string[] = [...CLI_DENIED_COMMANDS];
  for (const command of input.commands) {
    if (DENIED.has(command)) continue;
    if (CONFIRM.has(command)) {
      if (!needsConfirm.includes(command)) needsConfirm.push(command);
      continue;
    }
    if (!allow.includes(command)) allow.push(command);
  }
  return {
    allow,
    needsConfirm,
    deny,
    source: input.source,
    groups: input.groups ?? {},
    ...(input.error === undefined ? {} : { error: input.error }),
  };
}

/** 内置快照目录（同步、永不抛错） */
export function snapshotCliCatalogue(error?: string): CliCommandCatalogue {
  return buildCliCatalogue({
    commands: CLI_SNAPSHOT_COMMANDS,
    source: 'snapshot',
    ...(error === undefined ? {} : { error }),
  });
}

let cachedCatalogue: CliCommandCatalogue | null = null;

/** 读取当前目录（未探测过 = 内置快照） */
export function getCliCommandCatalogue(): CliCommandCatalogue {
  return cachedCatalogue ?? snapshotCliCatalogue();
}

/** 注入发现结果（供适配器启动期调用 / 单测） */
export function setCliCommandCatalogue(catalogue: CliCommandCatalogue): void {
  cachedCatalogue = catalogue;
}

/** 清空缓存（单测用） */
export function resetCliCommandCatalogue(): void {
  cachedCatalogue = null;
}

function defaultCliPath(): string {
  try {
    return resolvePlaywrightCli();
  } catch {
    return '';
  }
}

/**
 * 启动期动态发现：`node <cli.js> cli --help` → 解析 → 缓存。
 * 只在 enabled 时 spawn 一次；失败返回快照目录并带 error（不抛异常、不放宽）。
 */
export async function discoverCliCommands(options: {
  enabled?: boolean;
  cliPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
} = {}): Promise<CliCommandCatalogue> {
  const enabled = options.enabled ?? process.env['PW_CLI_DISCOVERY'] !== '0';
  if (!enabled) {
    const catalogue = snapshotCliCatalogue();
    cachedCatalogue = catalogue;
    return catalogue;
  }
  const cliPath = options.cliPath ?? defaultCliPath();
  if (cliPath === '') {
    const catalogue = snapshotCliCatalogue('未解析到 @playwright/test/cli.js，回退内置快照');
    cachedCatalogue = catalogue;
    return catalogue;
  }
  try {
    const result = await runProcess(process.execPath, [cliPath, 'cli', '--help'], {
      timeoutMs: options.timeoutMs ?? 15_000,
      maxBufferBytes: 256 * 1024,
      label: 'playwright-cli-help',
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (result.spawnError !== null || result.exitCode !== 0) {
      const reason = result.spawnError ?? `cli --help 退出码 ${String(result.exitCode)}`;
      const catalogue = snapshotCliCatalogue(`官方 cli --help 探测失败：${reason}`);
      cachedCatalogue = catalogue;
      return catalogue;
    }
    const parsed = parseCliHelpCommands(`${result.stdout}\n${result.stderr}`);
    if (parsed.commands.length === 0) {
      const catalogue = snapshotCliCatalogue('官方 cli --help 未解析到任何命令，回退内置快照');
      cachedCatalogue = catalogue;
      return catalogue;
    }
    const catalogue = buildCliCatalogue({ commands: parsed.commands, source: 'discovered', groups: parsed.groups });
    cachedCatalogue = catalogue;
    return catalogue;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const catalogue = snapshotCliCatalogue(`官方 cli --help 探测异常：${reason}`);
    cachedCatalogue = catalogue;
    return catalogue;
  }
}

export function isAllowedCliCommand(command: string): boolean {
  return getCliCommandCatalogue().allow.includes(command);
}

export function needsConfirmCliCommand(command: string): boolean {
  return getCliCommandCatalogue().needsConfirm.includes(command);
}

export function isDeniedCliCommand(command: string): boolean {
  return getCliCommandCatalogue().deny.includes(command);
}

/** 供 GET /api/v1/cli/commands 直接返回（形状不变，另加 source/groups） */
export function describeCliCommands(): { allow: string[]; needsConfirm: string[]; deny: string[] } {
  const catalogue = getCliCommandCatalogue();
  return { allow: [...catalogue.allow], needsConfirm: [...catalogue.needsConfirm], deny: [...catalogue.deny] };
}

export const CLI_ALLOWED_COMMANDS = CLI_SNAPSHOT_COMMANDS;
