/**
 * MCP 会话服务（官方 `playwright mcp` 子进程由 automation 适配面托管）。
 * 契约：docs/api-contract.md §8。
 *
 * 安全纪律（t12 起）：运行时放行 = 「会话 tools/list ∩ 非拒绝集」，判定委托 automation 的
 * classifyMcpToolAccess —— HTTP 层不再持有第二份静态白名单；unsafe 段默认关闭，
 * 开启需 PW_ENABLE_UNSAFE_TOOLS=1 且请求体 confirm:true。
 */

import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import {
  MCP_CATALOGUE_FINGERPRINT,
  MCP_CATALOGUE_TOOL_NAMES,
  classifyMcpToolAccess,
} from '@pw-auto/automation';
import {
  MCP_CAPS,
  MCP_UNSAFE_TOOL_NAMES,
  OFFICIAL_PACKAGE_VERSION,
  type CreateMcpSessionRequest,
  type McpCap,
  type McpSession,
  type McpToolCallRequest,
  type McpToolCallResponse,
  type SurfaceBundle,
} from '@pw-auto/contracts';
import { AppError, fromAdapterError } from '../errors.ts';
import { newId } from '../ids.ts';
import { assertWithinRoot, ensureDir, mcpSessionDir } from '../paths.ts';
import { writeAudit } from '../repositories/audit.ts';
import * as mcpRepo from '../repositories/mcp.ts';
import { isoNow } from '../utils.ts';

const TOOL_TIMEOUT_MS = 30000;

export interface McpServiceDeps {
  db: DatabaseSync;
  surfaces: SurfaceBundle;
  dataDir: string;
  enableUnsafeTools: boolean;
  maxSessions: number;
  /** v2：默认能力组（PW_MCP_DEFAULT_CAPS；缺省 = testing/storage/network） */
  defaultCaps?: readonly McpCap[];
  log: (message: string) => void;
}

/** GET /api/v1/mcp/tools 的响应：官方工具目录快照 + 当前 caps + unsafe 说明 + 来源标记 */
export interface McpToolCatalogue {
  /** discovered = 至少有一个活动会话回传了官方 tools/list；catalogue = 契约工具目录 */
  source: 'discovered' | 'catalogue';
  /** 生成官方清单时的官方版本（与 /api/v1/parity 同源） */
  officialVersion: string;
  catalogue: {
    /** 官方 tools/list 实测目录（离线快照；运行时不据此裁剪，以会话 tools/list 为准） */
    whitelist: string[];
    /** unsafe 段工具（默认关闭，需 PW_ENABLE_UNSAFE_TOOLS=1 + confirm） */
    unsafe: string[];
  };
  /** 实测目录指纹（scripts/probe-mcp-tools.mjs 生成，漂移可诊断） */
  catalogueFingerprint: string;
  /** 活动会话实测到的工具目录（无活动会话时为 null，不伪造） */
  discovered: {
    tools: string[];
    sessions: { id: string; caps: McpCap[]; tools: string[] }[];
  } | null;
  caps: {
    /** 官方 --caps 全部取值 */
    available: string[];
    /** 当前默认能力组（PW_MCP_DEFAULT_CAPS） */
    defaults: McpCap[];
    maxSessions: number;
    /** vision 组会拉进视觉坐标工具，故默认关闭 */
    visionRequiresUnsafe: boolean;
  };
  unsafe: {
    enabled: boolean;
    names: string[];
    note: string;
  };
  activeSessions: number;
}

export class McpService {
  private readonly db: DatabaseSync;
  private readonly surfaces: SurfaceBundle;
  private readonly dataDir: string;
  private readonly enableUnsafeTools: boolean;
  private readonly maxSessions: number;
  private readonly defaultCaps: readonly McpCap[];
  private readonly log: (message: string) => void;

  constructor(deps: McpServiceDeps) {
    this.db = deps.db;
    this.surfaces = deps.surfaces;
    this.dataDir = deps.dataDir;
    this.enableUnsafeTools = deps.enableUnsafeTools;
    this.maxSessions = deps.maxSessions;
    this.defaultCaps = deps.defaultCaps === undefined || deps.defaultCaps.length === 0 ? ['testing', 'storage', 'network'] : deps.defaultCaps;
    this.log = deps.log;
  }

  list(): McpSession[] {
    return mcpRepo.listMcpSessions(this.db);
  }

  /** 活动会话数（starting/ready/closing），用于 /api/meta 与上限判定 */
  activeSessionCount(): number {
    return mcpRepo.countActiveMcpSessions(this.db);
  }

  /**
   * 官方工具目录快照（GET /api/v1/mcp/tools）。
   *
   * 来源标记纪律：只有**活动会话真的回传了 tools/list** 才标 discovered；
   * 否则一律 catalogue（契约目录），两者不混用。
   */
  toolCatalogue(): McpToolCatalogue {
    const ready = mcpRepo
      .listMcpSessions(this.db)
      .filter((session) => session.status === 'ready' && session.tools.length > 0);
    const discoveredTools: string[] = [];
    const sessions = ready.map((session) => {
      for (const tool of session.tools) if (!discoveredTools.includes(tool.name)) discoveredTools.push(tool.name);
      return { id: session.id, caps: [...session.caps], tools: session.tools.map((tool) => tool.name) };
    });

    return {
      source: discoveredTools.length > 0 ? 'discovered' : 'catalogue',
      officialVersion: OFFICIAL_PACKAGE_VERSION,
      catalogue: {
        // 官方 tools/list 实测快照（scripts/probe-mcp-tools.mjs 生成物）；运行时仍以会话 tools/list 为准
        whitelist: [...MCP_CATALOGUE_TOOL_NAMES],
        unsafe: [...MCP_UNSAFE_TOOL_NAMES],
      },
      catalogueFingerprint: MCP_CATALOGUE_FINGERPRINT,
      discovered: discoveredTools.length === 0 ? null : { tools: discoveredTools, sessions },
      caps: {
        available: [...MCP_CAPS],
        defaults: [...this.defaultCaps],
        maxSessions: this.maxSessions,
        visionRequiresUnsafe: true,
      },
      unsafe: {
        enabled: this.enableUnsafeTools,
        names: [...MCP_UNSAFE_TOOL_NAMES],
        note: 'unsafe 段（run-code / evaluate / 视觉坐标）默认关闭：需 PW_ENABLE_UNSAFE_TOOLS=1，且每次调用带 confirm:true',
      },
      activeSessions: mcpRepo.countActiveMcpSessions(this.db),
    };
  }

  get(id: string): McpSession {
    const found = mcpRepo.getMcpSessionById(this.db, id);
    if (!found) throw new AppError('NOT_FOUND', `MCP 会话不存在：${id}`);
    return found;
  }

  async create(input: CreateMcpSessionRequest, actor: string): Promise<McpSession> {
    const surface = this.surfaces.mcp;
    if (!surface) {
      throw new AppError('NOT_IMPLEMENTED', this.surfaces.reasons['mcp'] ?? '官方 playwright mcp 适配不可用');
    }
    const caps: McpCap[] = input.caps ?? [...this.defaultCaps];
    if (caps.includes('vision') && !this.enableUnsafeTools) {
      throw new AppError('CAPABILITY_DISABLED', 'vision（视觉坐标）能力默认关闭：需 PW_ENABLE_UNSAFE_TOOLS=1 并在请求体 confirm:true');
    }
    if (mcpRepo.countActiveMcpSessions(this.db) >= this.maxSessions) {
      throw new AppError('TOO_MANY_MCP_SESSIONS', `MCP 会话数已达上限 ${this.maxSessions}，请先关闭不用的会话`);
    }

    const sessionId = newId('mcpSession');
    const mcpRoot = ensureDir(join(this.dataDir, 'mcp'));
    const workDir = ensureDir(mcpSessionDir(this.dataDir, sessionId));
    assertWithinRoot(mcpRoot, workDir, 'MCP 工作目录越界');

    const startedAt = isoNow();
    const base: McpSession = {
      id: sessionId,
      status: 'starting',
      serverInfo: null,
      protocolVersion: null,
      caps,
      tools: [],
      headless: input.headless,
      isolated: input.isolated,
      workDir,
      pid: null,
      startedAt,
      endedAt: null,
      error: null,
    };

    try {
      const handle = await surface.createSession({
        sessionId,
        caps,
        headless: input.headless,
        ...(input.browser !== undefined ? { browser: input.browser } : {}),
        isolated: input.isolated,
        workDir,
      });
      const session: McpSession = {
        ...base,
        status: 'ready',
        serverInfo: handle.serverInfo,
        protocolVersion: handle.protocolVersion,
        tools: handle.tools,
        pid: handle.pid,
      };
      mcpRepo.insertMcpSession(this.db, session);
      writeAudit(this.db, { actor, action: 'mcp.session.create', target: sessionId, detail: { caps } });
      return session;
    } catch (error) {
      const mapped = fromAdapterError(error, '官方 playwright mcp 启动/握手失败', 'SUBPROCESS_ERROR');
      this.log(`[mcp] 启动官方 MCP 子进程失败：${mapped.message}`);
      mcpRepo.insertMcpSession(this.db, {
        ...base,
        status: 'error',
        endedAt: isoNow(),
        error: { code: mapped.code, message: mapped.message },
      });
      throw mapped;
    }
  }

  async callTool(sessionId: string, input: McpToolCallRequest, actor: string): Promise<McpToolCallResponse> {
    const session = this.get(sessionId);
    if (session.status !== 'ready') {
      throw new AppError('SESSION_NOT_READY', `MCP 会话未就绪（当前状态：${session.status}）`);
    }
    const tool = input.tool;
    // 放行判定唯一来源：automation 的 classifyMcpToolAccess（会话暴露 → 拒绝集 → unsafe → 收窄）
    const access = classifyMcpToolAccess({
      toolName: tool,
      exposed: session.tools.some((item) => item.name === tool),
      unsafeEnabled: this.enableUnsafeTools,
      ...(input.confirm === undefined ? {} : { confirm: input.confirm }),
    });
    if (!access.allowed) {
      throw new AppError(access.code, access.message);
    }

    const surface = this.surfaces.mcp;
    if (!surface) throw new AppError('NOT_IMPLEMENTED', this.surfaces.reasons['mcp'] ?? '官方 playwright mcp 适配不可用');

    const started = Date.now();
    try {
      const result = await surface.callTool({
        sessionId,
        tool,
        arguments: input.arguments ?? {},
        timeoutMs: TOOL_TIMEOUT_MS,
        confirm: input.confirm === true,
      });
      writeAudit(this.db, { actor, action: 'mcp.tool.call', target: sessionId, detail: { tool } });
      return { ...result, durationMs: result.durationMs || Date.now() - started };
    } catch (error) {
      const mapped = fromAdapterError(error, `MCP 工具调用失败（${tool}）`, 'SUBPROCESS_ERROR');
      if (mapped.code === 'TOOL_TIMEOUT' || /timeout|timed out/i.test(mapped.message)) {
        throw new AppError('TOOL_TIMEOUT', `MCP 工具调用超时（${TOOL_TIMEOUT_MS}ms）：${tool}`);
      }
      throw mapped;
    }
  }

  async close(sessionId: string, actor: string): Promise<void> {
    const session = this.get(sessionId);
    const surface = this.surfaces.mcp;
    mcpRepo.updateMcpSession(this.db, sessionId, { status: 'closing' });
    if (surface) {
      try {
        await surface.closeSession(sessionId);
      } catch (error) {
        this.log(`[mcp] 关闭会话失败（仍标记 closed）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    mcpRepo.updateMcpSession(this.db, sessionId, { status: 'closed', endedAt: isoNow() });
    writeAudit(this.db, { actor, action: 'mcp.session.close', target: sessionId, detail: { caps: session.caps } });
  }
}

