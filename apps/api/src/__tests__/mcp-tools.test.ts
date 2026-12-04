import { afterEach, describe, expect, it } from 'vitest';
import type { McpCap, SurfaceBundle } from '@pw-auto/contracts';
import { call, cleanupDir, makeTempDir, startApiIn, type TestApi } from './helpers.ts';

/**
 * v2 MCP 工具目录接口（GET /api/v1/mcp/tools）。
 *
 * 纪律：只有活动会话真的回传了 tools/list 才标 discovered；否则一律 catalogue。
 */

const dirs: string[] = [];
const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

const unavailableSurfaces: SurfaceBundle = {
  agents: null,
  mcp: null,
  cli: null,
  reasons: { mcp: '测试：官方 MCP 适配面不可用' },
};

function fakeMcpSurface(seen: { caps: McpCap[][] }): SurfaceBundle {
  return {
    agents: null,
    cli: null,
    reasons: {},
    mcp: {
      async createSession(input) {
        seen.caps.push([...input.caps]);
        return {
          serverInfo: { name: 'Playwright', version: '1.65.0' },
          protocolVersion: '2025-06-18',
          tools: [{ name: 'browser_navigate' }, { name: 'browser_snapshot' }],
          pid: 4242,
        };
      },
      async callTool() {
        return { content: [], isError: false, durationMs: 1 };
      },
      async closeSession() {
        // no-op
      },
    },
  };
}

interface ToolsPayload {
  source: 'discovered' | 'catalogue';
  officialVersion: string;
  catalogue: { whitelist: string[]; unsafe: string[] };
  discovered: { tools: string[]; sessions: { id: string; caps: string[]; tools: string[] }[] } | null;
  caps: { available: string[]; defaults: string[]; maxSessions: number; visionRequiresUnsafe: boolean };
  unsafe: { enabled: boolean; names: string[]; note: string };
  activeSessions: number;
}

async function open(options: { surfaces?: SurfaceBundle; config?: Record<string, unknown> } = {}): Promise<TestApi> {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const api = await startApiIn(dataDir, {
    engine: null,
    playwrightCliPath: '',
    ...(options.surfaces === undefined ? {} : { surfaces: options.surfaces }),
    config: options.config ?? {},
  });
  apis.push(api);
  return api;
}

describe('GET /api/v1/mcp/tools（官方工具目录快照）', () => {
  it('无活动会话：source=catalogue，白名单/unsafe/caps 默认值可读，不伪造 discovered', async () => {
    const api = await open({ surfaces: unavailableSurfaces });
    const response = await call<{ data: ToolsPayload }>(api.baseUrl, 'GET', '/api/v1/mcp/tools');
    expect(response.status).toBe(200);
    const data = response.body.data;

    expect(data.source).toBe('catalogue');
    expect(data.discovered).toBeNull();
    expect(data.catalogue.whitelist).toContain('browser_navigate');
    expect(data.catalogue.unsafe).toContain('browser_run_code_unsafe');
    expect(data.caps.available).toEqual(['testing', 'storage', 'network', 'devtools', 'pdf', 'vision', 'config']);
    expect(data.caps.defaults).toEqual(['testing', 'storage', 'network']);
    expect(data.caps.maxSessions).toBe(2);
    expect(data.caps.visionRequiresUnsafe).toBe(true);
    expect(data.unsafe.enabled).toBe(false);
    expect(data.unsafe.note).toContain('PW_ENABLE_UNSAFE_TOOLS');
    expect(data.officialVersion).toBe('1.65.0');
    expect(data.activeSessions).toBe(0);
  });

  it('有活动会话：source=discovered，回传官方 tools/list，且 caps 取 PW_MCP_DEFAULT_CAPS', async () => {
    const seen = { caps: [] as McpCap[][] };
    const api = await open({
      surfaces: fakeMcpSurface(seen),
      config: { mcpDefaultCaps: ['testing', 'pdf'], mcpMaxSessions: 3, enableUnsafeTools: true },
    });

    const before = await call<{ data: ToolsPayload }>(api.baseUrl, 'GET', '/api/v1/mcp/tools');
    expect(before.body.data.source).toBe('catalogue');
    expect(before.body.data.discovered).toBeNull();
    expect(before.body.data.caps.defaults).toEqual(['testing', 'pdf']);
    expect(before.body.data.caps.maxSessions).toBe(3);
    expect(before.body.data.unsafe.enabled).toBe(true);

    const created = await call<{ data: { id: string; caps: string[] } }>(api.baseUrl, 'POST', '/api/v1/mcp/sessions', {});
    expect(created.status).toBe(201);
    // 会话 caps 来自 PW_MCP_DEFAULT_CAPS（不再硬编码 DEFAULT_MCP_CAPS）
    expect(created.body.data.caps).toEqual(['testing', 'pdf']);
    expect(seen.caps).toEqual([['testing', 'pdf']]);

    const after = await call<{ data: ToolsPayload }>(api.baseUrl, 'GET', '/api/v1/mcp/tools');
    const data = after.body.data;
    expect(data.source).toBe('discovered');
    expect(data.discovered?.tools).toEqual(['browser_navigate', 'browser_snapshot']);
    expect(data.discovered?.sessions).toHaveLength(1);
    expect(data.discovered?.sessions[0]?.caps).toEqual(['testing', 'pdf']);
    expect(data.activeSessions).toBe(1);
    // 契约目录不因发现而消失（discovered 只是叠加的实测视图）
    expect(data.catalogue.whitelist).toContain('browser_click');
  });
});
