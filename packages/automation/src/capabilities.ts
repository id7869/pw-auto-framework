/**
 * 官方入口能力探测（供 GET /api/v1/meta 与前端"能力开关"展示）。
 *
 * 探测失败不抛异常：返回 available=false + error，由后端决定展示"官方入口不可用"。
 */

import { runProcess, type ProcessRunResult } from './process/process-tree.ts';
import { EXPECTED_PLAYWRIGHT_VERSION, parsePlaywrightVersion, resolvePlaywrightCli } from './playwrightCli.ts';
import { computeParity } from '@pw-auto/contracts';
import {
  MCP_CATALOGUE_FINGERPRINT,
  MCP_CATALOGUE_TOOL_NAMES,
  MCP_DEFAULT_ALLOWED_TOOLS,
  MCP_DEFAULT_CAPS,
} from './mcp/whitelist.ts';
import { listAgentLoops, type AgentLoop } from './agents/scaffold.ts';
import { discoverCliCommands } from './cli/whitelist.ts';
import { MCP_PROTOCOL_VERSION } from './mcp/client.ts';

export interface AutomationCapabilities {
  playwright: {
    available: boolean;
    cliPath: string | null;
    version: string | null;
    expectedVersion: string;
    error?: string;
  };
  mcp: {
    available: boolean;
    defaultCaps: string[];
    /** 官方实测工具目录（运行时放行以会话 tools/list 为准） */
    allowedTools: string[];
    protocolVersion: string;
    transports: ['stdio'];
    /** v2：工具面来源（discovered = 活动会话实测；catalogue = 入库实测快照） */
    toolsSource: 'discovered' | 'catalogue';
    toolCount: number;
    catalogueFingerprint: string;
  };
  cli: {
    available: boolean;
    allowedCommands: string[];
    needsConfirm: string[];
    denied: string[];
    unsafeEnabled: boolean;
    /** v2：命令目录来源（discovered = 官方 --help 实测；snapshot = 内置快照兜底） */
    source: 'discovered' | 'snapshot';
    /** v2：官方 --help 的分组命令（仅 discovered 时有内容） */
    groups: Record<string, string[]>;
  };
  agents: {
    available: boolean;
    loops: { loop: AgentLoop; description: string }[];
    prompts: true;
  };
  unsafeToolsEnabled: boolean;
  /** v2：官方对齐摘要（与 GET /api/v1/parity 同源，只做投影） */
  parity: {
    officialVersion: string;
    coverage: number;
    unclassified: number;
    exclusions: number;
  };
}

export interface DetectCapabilitiesOptions {
  playwrightCliPath?: string;
  unsafeToolsEnabled?: boolean;
  /** v2：是否探测官方 CLI 命令目录（缺省读 PW_CLI_DISCOVERY，=0 用内置快照） */
  cliDiscovery?: boolean;
}

function pickVersion(result: ProcessRunResult): string | null {
  const raw = `${result.stdout}\n${result.stderr}`;
  return parsePlaywrightVersion(raw);
}

export async function detectAutomationCapabilities(
  options: DetectCapabilitiesOptions = {},
): Promise<AutomationCapabilities> {
  const unsafeToolsEnabled =
    options.unsafeToolsEnabled ?? process.env['PW_ENABLE_UNSAFE_TOOLS'] === '1';
  let cliPath: string | null = null;
  let version: string | null = null;
  let error: string | undefined;
  try {
    cliPath = resolvePlaywrightCli(options.playwrightCliPath);
    const result = await runProcess(process.execPath, [cliPath, '--version'], {
      timeoutMs: 15_000,
      maxBufferBytes: 64 * 1024,
      label: 'playwright-version',
    });
    if (result.spawnError !== null) {
      error = result.spawnError;
    } else if (result.exitCode !== 0) {
      error = `官方 CLI --version 退出码 ${String(result.exitCode)}`;
    } else {
      version = pickVersion(result);
      if (version === null) error = '无法解析官方 CLI --version 输出';
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const available = cliPath !== null && version !== null;
  // v2：命令目录来自官方 `cli --help` 实测（失败回退内置快照，source 会如实标注）
  const cliCatalogue = await discoverCliCommands({
    enabled: options.cliDiscovery ?? process.env['PW_CLI_DISCOVERY'] !== '0',
    ...(cliPath === null ? {} : { cliPath }),
    timeoutMs: 15_000,
  });
  const parity = computeParity();

  return {
    playwright: {
      available,
      cliPath,
      version,
      expectedVersion: EXPECTED_PLAYWRIGHT_VERSION,
      ...(error === undefined ? {} : { error }),
    },
    mcp: {
      available,
      defaultCaps: [...MCP_DEFAULT_CAPS],
      allowedTools: [...MCP_DEFAULT_ALLOWED_TOOLS],
      protocolVersion: MCP_PROTOCOL_VERSION,
      transports: ['stdio'],
      // capabilities 是静态探测：不建会话，故工具面来自入库实测快照
      toolsSource: 'catalogue',
      toolCount: MCP_CATALOGUE_TOOL_NAMES.length,
      catalogueFingerprint: MCP_CATALOGUE_FINGERPRINT,
    },
    cli: {
      available,
      allowedCommands: [...cliCatalogue.allow],
      needsConfirm: [...cliCatalogue.needsConfirm],
      denied: [...cliCatalogue.deny],
      unsafeEnabled: unsafeToolsEnabled,
      source: cliCatalogue.source,
      groups: { ...cliCatalogue.groups },
    },
    agents: {
      available,
      loops: listAgentLoops(),
      prompts: true,
    },
    unsafeToolsEnabled,
    parity: {
      officialVersion: parity.officialVersion,
      coverage: parity.coverage,
      unclassified: parity.unclassified.length,
      exclusions: parity.exclusions.length,
    },
  };
}