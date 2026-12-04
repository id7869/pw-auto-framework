import { afterEach, describe, expect, it } from 'vitest';
import type { SurfaceBundle } from '@pw-auto/contracts';
import { call, cleanupDir, dataOf, makeTempDir, startApiIn, type TestApi } from './helpers.ts';

/**
 * t12：HTTP 面的 MCP 鉴权改为「会话 tools/list ∩ automation classifyMcpToolAccess」。
 * 断言：①官方 tools/list 里但不在旧 contracts 白名单的工具（browser_cookie_list）可调用；
 * ②unsafe（browser_evaluate / *_xy）无 env+confirm 仍 403；③未暴露工具 403。
 */

const dirs: string[] = [];
const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

const OFFICIAL_TOOLS = [
  'browser_navigate',
  'browser_snapshot',
  'browser_cookie_list',
  'browser_evaluate',
  'browser_mouse_move_xy',
];

interface SeenCall {
  tool: string;
  confirm?: boolean;
}

function fakeMcpSurface(seen: { calls: SeenCall[]; sessions: number }): SurfaceBundle {
  return {
    agents: null,
    cli: null,
    reasons: {},
    mcp: {
      async createSession() {
        seen.sessions += 1;
        return {
          serverInfo: { name: 'Playwright', version: '1.65.0' },
          protocolVersion: '2025-06-18',
          tools: OFFICIAL_TOOLS.map((name) => ({ name })),
          pid: 4242,
        };
      },
      async callTool(input) {
        seen.calls.push({ tool: input.tool, ...(input.confirm === undefined ? {} : { confirm: input.confirm }) });
        return { content: [{ type: 'text', text: 'ok:' + input.tool }], isError: false, durationMs: 2 };
      },
      async closeSession() {
        // no-op
      },
    },
  };
}

async function open(options: { enableUnsafeTools?: boolean } = {}): Promise<{
  api: TestApi;
  seen: { calls: SeenCall[]; sessions: number };
}> {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const seen = { calls: [] as SeenCall[], sessions: 0 };
  const api = await startApiIn(dataDir, {
    engine: null,
    playwrightCliPath: '',
    surfaces: fakeMcpSurface(seen),
    config: { enableUnsafeTools: options.enableUnsafeTools === true },
  });
  apis.push(api);
  return { api, seen };
}

async function createSession(api: TestApi): Promise<string> {
  const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/mcp/sessions', {});
  expect(created.status).toBe(201);
  return dataOf(created).id;
}

describe('MCP HTTP 面：动态工具目录（t12）', () => {
  it('官方 tools/list 里但不在旧 contracts 白名单的工具可调用（browser_cookie_list 不再 403）', async () => {
    const { api, seen } = await open();
    const sessionId = await createSession(api);

    const result = await call<{ data: { content: unknown[]; isError: boolean } }>(
      api.baseUrl,
      'POST',
      '/api/v1/mcp/sessions/' + sessionId + '/calls',
      { tool: 'browser_cookie_list', arguments: {} },
    );
    expect(result.status).toBe(200);
    expect(dataOf(result).isError).toBe(false);
    expect(seen.calls.map((item) => item.tool)).toEqual(['browser_cookie_list']);
  });

  it('unsafe：无 env → 403；有 env 但无 confirm → 403；env + confirm → 200 且 confirm 透传到适配面', async () => {
    const locked = await open({ enableUnsafeTools: false });
    const lockedSession = await createSession(locked.api);
    for (const tool of ['browser_evaluate', 'browser_mouse_move_xy']) {
      const denied = await call<{ error: { code: string } }>(
        locked.api.baseUrl,
        'POST',
        '/api/v1/mcp/sessions/' + lockedSession + '/calls',
        { tool, arguments: {} },
      );
      expect(denied.status, tool).toBe(403);
      expect(denied.body.error.code).toBe('CAPABILITY_DISABLED');
    }
    expect(locked.seen.calls).toEqual([]);

    const unlocked = await open({ enableUnsafeTools: true });
    const sessionId = await createSession(unlocked.api);
    const withoutConfirm = await call<{ error: { code: string } }>(
      unlocked.api.baseUrl,
      'POST',
      '/api/v1/mcp/sessions/' + sessionId + '/calls',
      { tool: 'browser_evaluate', arguments: {} },
    );
    expect(withoutConfirm.status).toBe(403);
    expect(withoutConfirm.body.error.code).toBe('CAPABILITY_DISABLED');

    const withConfirm = await call<{ data: { isError: boolean } }>(
      unlocked.api.baseUrl,
      'POST',
      '/api/v1/mcp/sessions/' + sessionId + '/calls',
      { tool: 'browser_evaluate', arguments: {}, confirm: true },
    );
    expect(withConfirm.status).toBe(200);
    expect(unlocked.seen.calls).toEqual([{ tool: 'browser_evaluate', confirm: true }]);
  });

  it('未暴露的工具（不在会话 tools/list）一律 403', async () => {
    const { api, seen } = await open({ enableUnsafeTools: true });
    const sessionId = await createSession(api);
    const denied = await call<{ error: { code: string; message: string } }>(
      api.baseUrl,
      'POST',
      '/api/v1/mcp/sessions/' + sessionId + '/calls',
      { tool: 'browser_not_exists', arguments: {}, confirm: true },
    );
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('CAPABILITY_DISABLED');
    expect(denied.body.error.message).toContain('tools/list');
    expect(seen.calls).toEqual([]);
  });
});
