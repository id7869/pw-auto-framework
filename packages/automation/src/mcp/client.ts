/**
 * 官方 Playwright MCP 适配器（stdio）。
 *
 * 官方入口：`node <resolved @playwright/test/cli.js> mcp [--headless] [--isolated] [--browser ...] [--caps ...]`
 * 协议实现：@modelcontextprotocol/sdk@1.32.2 的 Client + StdioClientTransport（不手写分帧）。
 *
 * 合同（docs/api-contract.md §8）：
 * - 默认 caps = ["testing","storage","network"]；
 * - 工具名必须来自实测 tools/list，且落在默认白名单；未知/未授权 → CAPABILITY_DISABLED；
 * - unsafe 工具（browser_run_code_unsafe / browser_evaluate / *_xy）需 PW_ENABLE_UNSAFE_TOOLS=1 + confirm:true；
 * - 会话可诊断：workDir、pid、serverInfo、protocolVersion、时间与错误；
 * - 关闭时强杀进程树。
 */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';

import { AutomationError } from '../errors.ts';
import { killProcessTree, ProcessRegistry } from '../process/process-tree.ts';
import { resolvePlaywrightCli } from '../playwrightCli.ts';
import {
  classifyMcpToolAccess,
  MCP_CATALOGUE_CAPS,
  MCP_CATALOGUE_FINGERPRINT,
  MCP_CATALOGUE_PROTOCOL_VERSION,
  MCP_CATALOGUE_SERVER,
  MCP_CATALOGUE_SOURCE,
  MCP_CATALOGUE_TOOL_NAMES,
  MCP_CATALOGUE_TOOLS,
  MCP_DEFAULT_CAPS,
  MCP_DENIED_TOOL_NAMES,
} from './whitelist.ts';

/** 官方 MCP 协议版本（api-contract §8.1 期望值；服务端会回显客户端请求版本）。 */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

const MCP_REQUEST_TIMEOUT_CODE = -32001;
const MCP_CONNECTION_CLOSED_CODE = -32000;

export const MCP_SESSION_STATUSES = ['starting', 'ready', 'closing', 'closed', 'error'] as const;
export type McpSessionStatus = (typeof MCP_SESSION_STATUSES)[number];

export interface McpSessionInfo {
  id: string;
  status: McpSessionStatus;
  serverInfo: { name: string; version: string } | null;
  protocolVersion: string | null;
  caps: string[];
  tools: { name: string; description?: string }[];
  headless: boolean;
  isolated: boolean;
  workDir: string;
  pid: number | null;
  startedAt: string;
  endedAt: string | null;
  error: { code: string; message: string } | null;
}

export interface McpAdapterOptions {
  playwrightCliPath?: string;
  registry?: ProcessRegistry;
  /** initialize + listTools 的启动超时，默认 30000ms。 */
  startupTimeoutMs?: number;
  /** 默认 ["testing","storage","network"]。 */
  defaultCaps?: string[];
  /** 可选**收窄**：配置后只放行这些工具（缺省 = 会话 tools/list 全放行）。 */
  allowedTools?: readonly string[];
  /** 可选**拒绝集**：优先级高于收窄与 unsafe 判定。 */
  deniedTools?: readonly string[];
  /** 默认读取 PW_ENABLE_UNSAFE_TOOLS=1。 */
  unsafeToolsEnabled?: boolean;
  /** 配置后强制 workDir 位于这些目录之下（防穿越）。 */
  allowedWorkDirRoots?: string[];
}

export interface McpCreateSessionInput {
  id?: string;
  caps?: string[];
  headless?: boolean;
  isolated?: boolean;
  /** chromium 为官方默认；chrome/msedge/firefox/webkit 映射为 --browser。 */
  browser?: 'chromium' | 'chrome' | 'msedge' | 'firefox' | 'webkit';
  workDir: string;
  /** 官方 --config（受控：必须位于 workDir 内）。 */
  configFile?: string;
  /** 官方 --allowed-origins（分号分隔透传）。 */
  allowedOrigins?: readonly string[];
  /** 官方 --blocked-origins（分号分隔透传）。 */
  blockedOrigins?: readonly string[];
  /** 官方 --user-agent。 */
  userAgent?: string;
  /** 官方 --viewport-size，形如 1280x720。 */
  viewportSize?: string;
  /** 官方 --proxy-server。 */
  proxyServer?: string;
  /** 官方 --proxy-bypass。 */
  proxyBypass?: string;
  /** 官方 --timeout-action（ms）。 */
  timeoutActionMs?: number;
  /** 官方 --timeout-navigation（ms）。 */
  timeoutNavigationMs?: number;
  /** 官方 --output-dir（受控：必须位于 workDir 内）。 */
  outputDir?: string;
  /** 官方 --save-trace。 */
  saveTrace?: boolean;
  /** 官方 --snapshot-mode。 */
  snapshotMode?: 'full' | 'compact' | 'none';
  /** 官方 --image-responses。 */
  imageResponses?: 'allow' | 'omit';
  /** 官方 --grant-permissions（逗号分隔透传）。 */
  grantPermissions?: readonly string[];
  /** 官方 --storage-state（受控：必须位于 workDir 内）。 */
  storageStatePath?: string;
  /** 官方 --cdp-endpoint（http/https/ws 地址）。 */
  cdpEndpoint?: string;
  /** 官方 --extension：连接已运行的 Chrome/Edge。 */
  extension?: boolean;
  /** 官方 --no-sandbox：仅 unsafe 开关打开时允许。 */
  noSandbox?: boolean;
  /** 官方 --executable-path：仅 unsafe 开关打开时允许，且必须是 workDir 内的绝对路径。 */
  executablePath?: string;
}

export interface McpCallOptions {
  confirm?: boolean;
  timeoutMs?: number;
}

export interface McpCallResult {
  content: unknown[];
  isError: boolean;
  durationMs: number;
  structuredContent?: unknown;
}

interface SessionRecord {
  info: McpSessionInfo;
  client: Client | null;
  transport: StdioClientTransport | null;
  stderr: string;
}

type RequestLike = { method: string; params?: Record<string, unknown> };
type RequestFn = (request: RequestLike, schema?: unknown, options?: unknown) => Promise<unknown>;

function isInside(rootDir: string, targetPath: string): boolean {
  const relative = path.relative(rootDir, targetPath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function toErrorCode(error: unknown): number | null {
  if (typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'number') {
    return (error as { code: number }).code;
  }
  return null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createSessionId(): string {
  return `mcps_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

function cloneSession(info: McpSessionInfo): McpSessionInfo {
  return {
    ...info,
    serverInfo: info.serverInfo === null ? null : { ...info.serverInfo },
    caps: [...info.caps],
    tools: info.tools.map((tool) => ({ ...tool })),
    error: info.error === null ? null : { ...info.error },
  };
}

export class McpAdapter {
  private readonly options: McpAdapterOptions;
  private readonly registry: ProcessRegistry;
  private readonly sessions = new Map<string, SessionRecord>();
  /** null = 不额外收窄（默认：会话 tools/list 即白名单） */
  private readonly narrowedTools: ReadonlySet<string> | null;
  private readonly deniedTools: ReadonlySet<string>;
  private readonly unsafeToolsEnabled: boolean;
  private readonly defaultCaps: string[];

  constructor(options: McpAdapterOptions = {}) {
    this.options = options;
    this.registry = options.registry ?? new ProcessRegistry();
    this.narrowedTools = options.allowedTools === undefined ? null : new Set(options.allowedTools);
    this.deniedTools = new Set([...MCP_DENIED_TOOL_NAMES, ...(options.deniedTools ?? [])]);
    this.unsafeToolsEnabled = options.unsafeToolsEnabled ?? process.env['PW_ENABLE_UNSAFE_TOOLS'] === '1';
    this.defaultCaps = options.defaultCaps === undefined ? [...MCP_DEFAULT_CAPS] : [...options.defaultCaps];
  }

  isUnsafeToolsEnabled(): boolean {
    return this.unsafeToolsEnabled;
  }

  getDefaultCaps(): string[] {
    return [...this.defaultCaps];
  }

  /** 当前允许范围：收窄时=收窄集，否则=官方实测目录（仅诊断展示；放行以会话 tools/list 为准） */
  getAllowedTools(): string[] {
    return this.narrowedTools === null ? [...MCP_CATALOGUE_TOOL_NAMES] : [...this.narrowedTools];
  }

  /** 官方工具目录快照（scripts/probe-mcp-tools.mjs 实测，离线可用） */
  getToolCatalogue(): {
    source: typeof MCP_CATALOGUE_SOURCE;
    server: { readonly name: string; readonly version: string };
    protocolVersion: string;
    caps: readonly string[];
    fingerprint: string;
    tools: readonly { readonly name: string; readonly description: string }[];
  } {
    return {
      source: MCP_CATALOGUE_SOURCE,
      server: MCP_CATALOGUE_SERVER,
      protocolVersion: MCP_CATALOGUE_PROTOCOL_VERSION,
      caps: MCP_CATALOGUE_CAPS,
      fingerprint: MCP_CATALOGUE_FINGERPRINT,
      tools: MCP_CATALOGUE_TOOLS,
    };
  }

  listSessions(): McpSessionInfo[] {
    return [...this.sessions.values()].map((record) => cloneSession(record.info));
  }

  getSession(sessionId: string): McpSessionInfo {
    const record = this.sessions.get(sessionId);
    if (record === undefined) {
      throw new AutomationError('NOT_FOUND', `MCP 会话不存在：${sessionId}`);
    }
    return cloneSession(record.info);
  }

  async createSession(input: McpCreateSessionInput): Promise<McpSessionInfo> {
    const cliPath = resolvePlaywrightCli(this.options.playwrightCliPath);
    const workDir = this.validateWorkDir(input.workDir);
    await fs.mkdir(workDir, { recursive: true });
    const caps = this.validateCaps(input.caps === undefined ? this.defaultCaps : input.caps);
    const headless = input.headless !== false;
    const isolated = input.isolated !== false;
    const sessionId = input.id === undefined || input.id === '' ? createSessionId() : input.id;
    if (this.sessions.has(sessionId)) {
      throw new AutomationError('VALIDATION_FAILED', `MCP 会话 id 已存在：${sessionId}`);
    }

    const argv = this.buildSessionArgv(cliPath, input, caps, headless, isolated, workDir);

    const info: McpSessionInfo = {
      id: sessionId,
      status: 'starting',
      serverInfo: null,
      protocolVersion: null,
      caps,
      tools: [],
      headless,
      isolated,
      workDir,
      pid: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
      error: null,
    };
    const record: SessionRecord = { info, client: null, transport: null, stderr: '' };
    this.sessions.set(sessionId, record);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: argv,
      cwd: workDir,
      stderr: 'pipe',
    });
    record.transport = transport;
    const stderrStream = transport.stderr;
    stderrStream?.on('data', (chunk: Buffer) => {
      if (record.stderr.length < 16_384) record.stderr += chunk.toString('utf8');
    });

    const client = new Client({ name: 'pw-auto-framework', version: '0.1.0' }, { capabilities: {} });
    record.client = client;

    // 让 SDK 请求合同钉死的协议版本，并记录服务端实际回显值（可诊断）。
    const mutable = client as unknown as { request: RequestFn };
    const originalRequest = mutable.request.bind(client);
    let negotiated: string | null = null;
    mutable.request = async (request, schema, options) => {
      if (request.method === 'initialize' && request.params !== undefined) {
        request.params['protocolVersion'] = MCP_PROTOCOL_VERSION;
      }
      const result = (await originalRequest(request, schema, options)) as
        | { protocolVersion?: unknown }
        | undefined;
      if (request.method === 'initialize' && typeof result?.protocolVersion === 'string') {
        negotiated = result.protocolVersion;
        info.protocolVersion = result.protocolVersion;
      }
      return result;
    };

    const timeoutMs = this.options.startupTimeoutMs ?? 30_000;
    try {
      await client.connect(transport, { timeout: timeoutMs });
      info.pid = transport.pid;
      if (info.pid !== null && info.pid > 0) this.registry.register(info.pid, `mcp:${sessionId}`);
      const serverVersion = client.getServerVersion();
      info.serverInfo =
        serverVersion === undefined
          ? null
          : { name: serverVersion.name, version: serverVersion.version };
      if (negotiated === null) info.protocolVersion = MCP_PROTOCOL_VERSION;
      const listed = await client.listTools(undefined, { timeout: timeoutMs });
      info.tools = listed.tools.map((tool: Tool) => ({
        name: tool.name,
        ...(tool.description === undefined ? {} : { description: tool.description }),
      }));
      if (info.pid === null && transport.pid !== null) info.pid = transport.pid;
      info.status = 'ready';
      return cloneSession(info);
    } catch (error) {
      info.status = 'error';
      info.endedAt = new Date().toISOString();
      info.pid = info.pid ?? transport.pid;
      info.error = {
        code: toErrorCode(error) === MCP_REQUEST_TIMEOUT_CODE ? 'TOOL_TIMEOUT' : 'SUBPROCESS_ERROR',
        message: errorMessage(error),
      };
      await this.forceClose(record);
      const code = info.error.code === 'TOOL_TIMEOUT' ? 'TOOL_TIMEOUT' : 'SUBPROCESS_ERROR';
      throw new AutomationError(
        code,
        `官方 MCP 服务器握手失败：${info.error.message}。自检命令：node "${cliPath}" mcp --help`,
        {
          detail: {
            session: cloneSession(info),
            stderr: record.stderr.slice(-4000),
            command: [process.execPath, ...argv],
          },
        },
      );
    }
  }

  async callTool(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown> = {},
    options: McpCallOptions = {},
  ): Promise<McpCallResult> {
    const record = this.sessions.get(sessionId);
    if (record === undefined) throw new AutomationError('NOT_FOUND', `MCP 会话不存在：${sessionId}`);
    if (record.info.status !== 'ready' || record.client === null) {
      throw new AutomationError('SESSION_NOT_READY', `MCP 会话未就绪（当前状态：${record.info.status}）`, {
        detail: { sessionId },
      });
    }
    if (typeof toolName !== 'string' || toolName.trim() === '') {
      throw new AutomationError('VALIDATION_FAILED', 'tool 不能为空');
    }
    // 运行时白名单 = 会话 tools/list ∩ 非拒绝集：官方暴露即可调用（不再用静态清单裁剪）
    const decision = classifyMcpToolAccess({
      toolName,
      exposed: record.info.tools.some((tool) => tool.name === toolName),
      unsafeEnabled: this.unsafeToolsEnabled,
      ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
      denied: [...this.deniedTools],
      narrowed: this.narrowedTools === null ? null : [...this.narrowedTools],
    });
    if (!decision.allowed) {
      throw new AutomationError(decision.code, decision.message, {
        detail: {
          reason: decision.reason,
          availableTools: record.info.tools.map((tool) => tool.name),
        },
      });
    }

    const timeoutMs = options.timeoutMs === undefined ? 60_000 : options.timeoutMs;
    const startedAt = Date.now();
    try {
      const result = (await record.client.callTool({ name: toolName, arguments: args }, undefined, {
        timeout: timeoutMs,
      })) as CallToolResult;
      return {
        content: Array.isArray(result.content) ? (result.content as unknown[]) : [],
        isError: result.isError === true,
        durationMs: Date.now() - startedAt,
        ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
      };
    } catch (error) {
      const code = toErrorCode(error);
      if (code === MCP_REQUEST_TIMEOUT_CODE) {
        throw new AutomationError('TOOL_TIMEOUT', `MCP 工具「${toolName}」调用超时（${timeoutMs}ms）`, {
          detail: { sessionId, tool: toolName, timeoutMs },
        });
      }
      if (code === MCP_CONNECTION_CLOSED_CODE) {
        record.info.status = 'error';
        record.info.error = { code: 'SUBPROCESS_ERROR', message: errorMessage(error) };
        throw new AutomationError('SUBPROCESS_ERROR', `MCP 连接已关闭：${errorMessage(error)}`, {
          detail: { sessionId },
        });
      }
      throw new AutomationError('SUBPROCESS_ERROR', `MCP 工具「${toolName}」调用失败：${errorMessage(error)}`, {
        detail: { sessionId, tool: toolName },
      });
    }
  }

  async closeSession(sessionId: string): Promise<McpSessionInfo> {
    const record = this.sessions.get(sessionId);
    if (record === undefined) throw new AutomationError('NOT_FOUND', `MCP 会话不存在：${sessionId}`);
    if (record.info.status === 'closed') return cloneSession(record.info);
    record.info.status = 'closing';
    await this.forceClose(record);
    record.info.status = 'closed';
    record.info.endedAt = new Date().toISOString();
    return cloneSession(record.info);
  }

  async closeAll(): Promise<void> {
    const ids = [...this.sessions.values()]
      .filter((record) => record.info.status === 'ready' || record.info.status === 'starting')
      .map((record) => record.info.id);
    await Promise.all(ids.map(async (id) => this.closeSession(id)));
  }

  /** 强杀（client.close + taskkill 兜底），并清空引用。 */
  private async forceClose(record: SessionRecord): Promise<void> {
    const pid = record.info.pid;
    try {
      await record.client?.close();
    } catch {
      // 关闭失败继续强杀。
    }
    if (pid !== null) {
      await killProcessTree(pid);
      this.registry.unregister(pid);
    }
    record.client = null;
    record.transport = null;
  }

  /**
   * 组装官方 `playwright mcp` argv：核心旗标 + 官方扩展旗标。
   * 纪律：
   * - 路径类参数（--config / --output-dir / --storage-state / --executable-path）必须落在 workDir 内；
   * - --no-sandbox / --executable-path 会削弱隔离 → 必须 unsafe 开关打开；
   * - 所有取值做形状校验，非法一律 VALIDATION_FAILED（不静默丢弃）。
   */
  private buildSessionArgv(
    cliPath: string,
    input: McpCreateSessionInput,
    caps: string[],
    headless: boolean,
    isolated: boolean,
    workDir: string,
  ): string[] {
    const argv = [cliPath, 'mcp'];
    if (headless) argv.push('--headless');
    if (isolated) argv.push('--isolated');
    if (input.browser !== undefined && input.browser !== 'chromium') argv.push(`--browser=${input.browser}`);
    if (caps.length > 0) argv.push(`--caps=${caps.join(',')}`);

    const withinWorkDir = (label: string, value: string): string => {
      const resolved = path.isAbsolute(value) ? path.resolve(value) : path.resolve(workDir, value);
      if (!isInside(workDir, resolved)) {
        throw new AutomationError('PATH_FORBIDDEN', `${label} 必须位于 workDir 内：${value}`);
      }
      return resolved;
    };

    if (input.configFile !== undefined) argv.push(`--config=${withinWorkDir('configFile', input.configFile)}`);
    if (input.outputDir !== undefined) argv.push(`--output-dir=${withinWorkDir('outputDir', input.outputDir)}`);
    if (input.storageStatePath !== undefined) {
      argv.push(`--storage-state=${withinWorkDir('storageStatePath', input.storageStatePath)}`);
    }
    if (input.allowedOrigins !== undefined && input.allowedOrigins.length > 0) {
      argv.push(`--allowed-origins=${this.requireOrigins('allowedOrigins', input.allowedOrigins)}`);
    }
    if (input.blockedOrigins !== undefined && input.blockedOrigins.length > 0) {
      argv.push(`--blocked-origins=${this.requireOrigins('blockedOrigins', input.blockedOrigins)}`);
    }
    if (input.userAgent !== undefined) argv.push(`--user-agent=${this.requireText('userAgent', input.userAgent)}`);
    if (input.viewportSize !== undefined) {
      if (!/^\d{1,5}x\d{1,5}$/.test(input.viewportSize)) {
        throw new AutomationError('VALIDATION_FAILED', `viewportSize 必须是 WxH（如 1280x720）：${input.viewportSize}`);
      }
      argv.push(`--viewport-size=${input.viewportSize}`);
    }
    if (input.proxyServer !== undefined) argv.push(`--proxy-server=${this.requireText('proxyServer', input.proxyServer)}`);
    if (input.proxyBypass !== undefined) argv.push(`--proxy-bypass=${this.requireText('proxyBypass', input.proxyBypass)}`);
    if (input.timeoutActionMs !== undefined) {
      argv.push(`--timeout-action=${this.requireTimeout('timeoutActionMs', input.timeoutActionMs)}`);
    }
    if (input.timeoutNavigationMs !== undefined) {
      argv.push(`--timeout-navigation=${this.requireTimeout('timeoutNavigationMs', input.timeoutNavigationMs)}`);
    }
    if (input.saveTrace === true) argv.push('--save-trace');
    if (input.snapshotMode !== undefined) {
      if (input.snapshotMode !== 'full' && input.snapshotMode !== 'compact' && input.snapshotMode !== 'none') {
        throw new AutomationError('VALIDATION_FAILED', `snapshotMode 只接受 full/compact/none：${String(input.snapshotMode)}`);
      }
      argv.push(`--snapshot-mode=${input.snapshotMode}`);
    }
    if (input.imageResponses !== undefined) {
      if (input.imageResponses !== 'allow' && input.imageResponses !== 'omit') {
        throw new AutomationError('VALIDATION_FAILED', `imageResponses 只接受 allow/omit：${String(input.imageResponses)}`);
      }
      argv.push(`--image-responses=${input.imageResponses}`);
    }
    if (input.grantPermissions !== undefined && input.grantPermissions.length > 0) {
      argv.push(`--grant-permissions=${input.grantPermissions.join(',')}`);
    }
    if (input.cdpEndpoint !== undefined) {
      let url: URL;
      try {
        url = new URL(input.cdpEndpoint);
      } catch {
        throw new AutomationError('VALIDATION_FAILED', `cdpEndpoint 不是合法 URL：${input.cdpEndpoint}`);
      }
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
        throw new AutomationError('VALIDATION_FAILED', `cdpEndpoint 只接受 http/https/ws/wss：${input.cdpEndpoint}`);
      }
      argv.push(`--cdp-endpoint=${input.cdpEndpoint}`);
    }
    if (input.extension === true) {
      if (isolated) {
        throw new AutomationError('VALIDATION_FAILED', 'extension 与 isolated 互斥：连接已运行浏览器请传 isolated=false');
      }
      argv.push('--extension');
    }
    if (input.noSandbox === true) {
      this.requireUnsafeFlag('noSandbox');
      argv.push('--no-sandbox');
    }
    if (input.executablePath !== undefined) {
      this.requireUnsafeFlag('executablePath');
      argv.push(`--executable-path=${withinWorkDir('executablePath', input.executablePath)}`);
    }
    return argv;
  }

  private requireText(label: string, value: string): string {
    if (typeof value !== 'string' || value.trim() === '' || value.length > 2048 || value.includes('\u0000')) {
      throw new AutomationError('VALIDATION_FAILED', `${label} 必须是非空且不含 NUL 的字符串（≤2048）`);
    }
    return value;
  }

  private requireOrigins(label: string, values: readonly string[]): string {
    for (const origin of values) {
      let url: URL;
      try {
        url = new URL(origin);
      } catch {
        throw new AutomationError('VALIDATION_FAILED', `${label} 含非法 origin：${origin}`);
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new AutomationError('VALIDATION_FAILED', `${label} 只接受 http/https origin：${origin}`);
      }
    }
    return values.join(';');
  }

  private requireTimeout(label: string, value: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 100 || value > 600_000) {
      throw new AutomationError('VALIDATION_FAILED', `${label} 必须是 100..600000 的整数毫秒`);
    }
    return value;
  }

  private requireUnsafeFlag(label: string): void {
    if (!this.unsafeToolsEnabled) {
      throw new AutomationError(
        'CAPABILITY_DISABLED',
        `${label} 会削弱浏览器隔离；需设置 PW_ENABLE_UNSAFE_TOOLS=1 后重启服务`,
      );
    }
  }

  private validateCaps(caps: string[]): string[] {
    if (!Array.isArray(caps)) throw new AutomationError('VALIDATION_FAILED', 'caps 必须是字符串数组');
    const normalized: string[] = [];
    for (const cap of caps) {
      if (typeof cap !== 'string' || !/^[a-z][a-z0-9-]*$/i.test(cap)) {
        throw new AutomationError('VALIDATION_FAILED', `非法的 caps 值：${String(cap)}`);
      }
      if (!normalized.includes(cap)) normalized.push(cap);
    }
    return normalized;
  }

  private validateWorkDir(workDir: string): string {
    if (typeof workDir !== 'string' || workDir.trim() === '' || !path.isAbsolute(workDir)) {
      throw new AutomationError('VALIDATION_FAILED', 'MCP 会话 workDir 必须是绝对路径');
    }
    const resolved = path.resolve(workDir);
    const roots = this.options.allowedWorkDirRoots;
    if (roots !== undefined && roots.length > 0) {
      const allowed = roots.some((root) => isInside(path.resolve(root), resolved));
      if (!allowed) {
        throw new AutomationError('PATH_FORBIDDEN', `MCP 会话 workDir 越出受控根：${workDir}`);
      }
    }
    return resolved;
  }
}

export function createMcpAdapter(options: McpAdapterOptions = {}): McpAdapter {
  return new McpAdapter(options);
}