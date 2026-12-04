import { describe, expect, it } from 'vitest';
import { MCP_TOOL_WHITELIST, MCP_UNSAFE_TOOL_NAMES } from '@pw-auto/contracts';
import {
  classifyMcpToolAccess,
  isCatalogueMcpTool,
  isDeniedMcpTool,
  isUnsafeMcpTool,
  MCP_CATALOGUE_CAPS,
  MCP_CATALOGUE_FINGERPRINT,
  MCP_CATALOGUE_TOOL_NAMES,
  MCP_CATALOGUE_TOOLS,
  MCP_DEFAULT_ALLOWED_TOOLS,
  MCP_DENIED_TOOL_NAMES,
  MCP_UNSAFE_TOOLS,
} from '../index.ts';

/**
 * v2 MCP 工具面口径（纯单测，不 spawn 官方进程）：
 * - 运行时白名单 = 会话 tools/list ∩ 非拒绝集（静态清单不再裁剪）；
 * - unsafe 段仍需 env + confirm；
 * - 入库快照是官方 tools/list 实测（唯一名字、并集口径、指纹可校验）。
 */
describe('mcp/工具面口径（v2）', () => {
  it('实测快照：名字唯一、非空、指纹格式正确、caps 为官方 7 组', () => {
    expect(MCP_CATALOGUE_TOOLS.length).toBeGreaterThanOrEqual(25);
    expect(new Set(MCP_CATALOGUE_TOOL_NAMES).size).toBe(MCP_CATALOGUE_TOOL_NAMES.length);
    expect(MCP_CATALOGUE_FINGERPRINT).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect([...MCP_CATALOGUE_CAPS]).toEqual(['testing', 'storage', 'network', 'devtools', 'pdf', 'vision', 'config']);
    // 兼容导出：静态目录 = 实测快照（不再是调用白名单）
    expect([...MCP_DEFAULT_ALLOWED_TOOLS]).toEqual([...MCP_CATALOGUE_TOOL_NAMES]);
    expect(MCP_CATALOGUE_TOOL_NAMES).toContain('browser_navigate');
    expect(isCatalogueMcpTool('browser_navigate')).toBe(true);
    expect(isCatalogueMcpTool('browser_not_exists')).toBe(false);
  });

  it('contracts 白名单是实测目录的子集（官方能力不被静态清单裁剪）', () => {
    for (const name of MCP_TOOL_WHITELIST) {
      expect(MCP_CATALOGUE_TOOL_NAMES).toContain(name);
    }
    // 反过来不成立：官方目录里存在 contracts 未列出的工具（如 storage/devtools 组）
    expect(MCP_CATALOGUE_TOOL_NAMES.length).toBeGreaterThan(MCP_TOOL_WHITELIST.length);
    expect([...MCP_UNSAFE_TOOLS]).toEqual([...MCP_UNSAFE_TOOL_NAMES]);
    expect(MCP_DENIED_TOOL_NAMES).toEqual([]);
    expect(isDeniedMcpTool('browser_click')).toBe(false);
  });

  it('暴露即可调用：会话 tools/list 内的非 unsafe 工具一律放行', () => {
    const decision = classifyMcpToolAccess({ toolName: 'browser_cookie_list', exposed: true, unsafeEnabled: false });
    expect(decision.allowed).toBe(true);

    // 不在 tools/list（未知/形似）→ 拒绝，不按前缀猜测
    const unknown = classifyMcpToolAccess({ toolName: 'browser_mouse_fly_xy', exposed: false, unsafeEnabled: true, confirm: true });
    expect(unknown).toMatchObject({ allowed: false, code: 'CAPABILITY_DISABLED', reason: 'not_exposed' });
  });

  it('unsafe 段：开关关闭或未 confirm 一律 CAPABILITY_DISABLED；两者齐备才放行', () => {
    const noEnv = classifyMcpToolAccess({ toolName: 'browser_evaluate', exposed: true, unsafeEnabled: false, confirm: true });
    expect(noEnv).toMatchObject({ allowed: false, reason: 'unsafe_disabled' });

    const noConfirm = classifyMcpToolAccess({ toolName: 'browser_evaluate', exposed: true, unsafeEnabled: true });
    expect(noConfirm).toMatchObject({ allowed: false, reason: 'confirm_required' });

    expect(classifyMcpToolAccess({ toolName: 'browser_evaluate', exposed: true, unsafeEnabled: true, confirm: true }).allowed).toBe(true);
    // unsafe 判定仍是精确集合：形似名不是 unsafe
    expect(isUnsafeMcpTool('browser_run_code_safe')).toBe(false);
  });

  it('拒绝集/收窄：显式 denied 优先于 unsafe；allowedTools 收窄只影响被列出的工具', () => {
    const denied = classifyMcpToolAccess({
      toolName: 'browser_click',
      exposed: true,
      unsafeEnabled: true,
      confirm: true,
      denied: ['browser_click'],
    });
    expect(denied).toMatchObject({ allowed: false, reason: 'denied' });

    const narrowed = classifyMcpToolAccess({ toolName: 'browser_snapshot', exposed: true, unsafeEnabled: false, narrowed: ['browser_click'] });
    expect(narrowed).toMatchObject({ allowed: false, reason: 'narrowed' });
    expect(
      classifyMcpToolAccess({ toolName: 'browser_click', exposed: true, unsafeEnabled: false, narrowed: ['browser_click'] }).allowed,
    ).toBe(true);
  });
});
