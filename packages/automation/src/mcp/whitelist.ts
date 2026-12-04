/**
 * 官方 MCP 工具面（docs/api-contract.md §8）。
 *
 * 口径（t6 起）：
 * - **运行时白名单 = 官方会话 tools/list ∩ 非拒绝集**：工具只要在当前会话的 tools/list 里就能调用，
 *   automation 不再用静态清单裁剪官方能力；
 * - 静态 MCP_CATALOGUE_TOOLS 是 scripts/probe-mcp-tools.mjs 的**实测快照**（离线展示 / capabilities 用），
 *   不参与调用放行判定；
 * - unsafe 段仍是精确集合（contracts 的 MCP_UNSAFE_TOOL_NAMES）：需 PW_ENABLE_UNSAFE_TOOLS=1 且
 *   请求体 confirm:true，否则 403 CAPABILITY_DISABLED；
 * - 拒绝集默认空（官方 MCP 工具没有必须一刀切禁止的项）：保留为显式逃生口，新增一条都要写理由。
 */

import { DEFAULT_MCP_CAPS, MCP_UNSAFE_TOOL_NAMES } from '@pw-auto/contracts';

export {
  MCP_CATALOGUE_CAPS,
  MCP_CATALOGUE_FINGERPRINT,
  MCP_CATALOGUE_PROTOCOL_VERSION,
  MCP_CATALOGUE_SERVER,
  MCP_CATALOGUE_SOURCE,
  MCP_CATALOGUE_TOOLS,
  type McpCatalogueTool,
} from './catalogue.generated.ts';

import { MCP_CATALOGUE_TOOLS } from './catalogue.generated.ts';

/** 默认 caps（testing,storage,network），与 contracts 完全一致。 */
export const MCP_DEFAULT_CAPS = DEFAULT_MCP_CAPS;

/** unsafe 精确集合（contracts 唯一定义；不按前缀/正则猜测）。 */
export const MCP_UNSAFE_TOOLS = MCP_UNSAFE_TOOL_NAMES;

/**
 * 明确拒绝的官方工具（默认空）。
 * 目前官方 MCP 工具面没有「即使暴露也必须拒绝」的项：
 * 危险能力（run-code/evaluate/视觉坐标）已由 unsafe 段按 env + confirm 精确闸门覆盖。
 */
export const MCP_DENIED_TOOL_NAMES: readonly string[] = [];

/** 实测快照的工具名（离线展示用；不作为调用放行依据）。 */
export const MCP_CATALOGUE_TOOL_NAMES: readonly string[] = MCP_CATALOGUE_TOOLS.map((tool) => tool.name);

/** 兼容旧导出：静态快照（语义已改为「实测目录」，不再是调用白名单）。 */
export const MCP_DEFAULT_ALLOWED_TOOLS = MCP_CATALOGUE_TOOL_NAMES;

/** 精确成员判定：不在 contracts 名单内的名字一律不是 unsafe。 */
export function isUnsafeMcpTool(toolName: string): boolean {
  return (MCP_UNSAFE_TOOLS as readonly string[]).includes(toolName);
}

/** 是否在显式拒绝集内。 */
export function isDeniedMcpTool(toolName: string): boolean {
  return MCP_DENIED_TOOL_NAMES.includes(toolName);
}

/** 是否出现在官方实测目录（离线展示/诊断用）。 */
export function isCatalogueMcpTool(toolName: string): boolean {
  return MCP_CATALOGUE_TOOL_NAMES.includes(toolName);
}

/** 兼容旧导出：等同 isCatalogueMcpTool。 */
export const isDefaultAllowedMcpTool = isCatalogueMcpTool;

export type McpToolAccessDecision =
  | { allowed: true }
  | { allowed: false; code: 'CAPABILITY_DISABLED'; reason: 'not_exposed' | 'denied' | 'unsafe_disabled' | 'confirm_required' | 'narrowed'; message: string };

/**
 * 工具调用放行判定（纯函数，便于单测）。
 *
 * 顺序即安全语义：
 * 1) 必须出现在当前会话的官方 tools/list（不在 = 拒绝，不按前缀猜测）；
 * 2) 显式拒绝集（默认空）优先于一切；
 * 3) unsafe 段：需开关开启且 confirm:true；
 * 4) 可选收窄（allowedTools 显式配置时），默认不裁剪。
 */
export function classifyMcpToolAccess(input: {
  toolName: string;
  exposed: boolean;
  unsafeEnabled: boolean;
  confirm?: boolean;
  denied?: readonly string[];
  narrowed?: readonly string[] | null;
}): McpToolAccessDecision {
  const denied = input.denied ?? MCP_DENIED_TOOL_NAMES;
  if (!input.exposed) {
    return {
      allowed: false,
      code: 'CAPABILITY_DISABLED',
      reason: 'not_exposed',
      message: `工具「${input.toolName}」不在当前会话的官方 tools/list 中，已拒绝`,
    };
  }
  if (denied.includes(input.toolName)) {
    return {
      allowed: false,
      code: 'CAPABILITY_DISABLED',
      reason: 'denied',
      message: `工具「${input.toolName}」在显式拒绝集内（MCP_DENIED_TOOL_NAMES）`,
    };
  }
  if (isUnsafeMcpTool(input.toolName)) {
    if (!input.unsafeEnabled) {
      return {
        allowed: false,
        code: 'CAPABILITY_DISABLED',
        reason: 'unsafe_disabled',
        message: `工具「${input.toolName}」等价于任意代码执行；需设置 PW_ENABLE_UNSAFE_TOOLS=1 后重启服务`,
      };
    }
    if (input.confirm !== true) {
      return {
        allowed: false,
        code: 'CAPABILITY_DISABLED',
        reason: 'confirm_required',
        message: `调用不安全工具「${input.toolName}」需要请求体 confirm:true`,
      };
    }
  }
  const narrowed = input.narrowed ?? null;
  if (narrowed !== null && !narrowed.includes(input.toolName)) {
    return {
      allowed: false,
      code: 'CAPABILITY_DISABLED',
      reason: 'narrowed',
      message: `工具「${input.toolName}」被显式收窄规则排除（McpAdapterOptions.allowedTools）`,
    };
  }
  return { allowed: true };
}
