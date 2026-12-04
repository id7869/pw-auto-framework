/**
 * 探测官方 MCP 服务器的 tools/list，生成 automation 的静态工具目录快照。
 *
 * 用法：
 *   node scripts/probe-mcp-tools.mjs            # 重新生成 packages/automation/src/mcp/catalogue.generated.ts
 *   node scripts/probe-mcp-tools.mjs --check    # 只校验快照是否与官方实测一致（不一致退出码 1）
 *   node scripts/probe-mcp-tools.mjs --stdout   # 只打印实测结果（不写文件）
 *
 * 纪律：
 * - 只读官方 tools/list，不调用任何工具、不启动浏览器页面；
 * - 生成物入库（离线可用），另有 --check 作为 CI 门禁；
 * - 不发明工具名：实测拿到什么就写什么（按 name 排序，便于逐条 diff）。
 */

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const OUT_FILE = join(REPO_ROOT, 'packages/automation/src/mcp/catalogue.generated.ts');
const AUTH_PACKAGE_JSON = join(REPO_ROOT, 'packages/automation/package.json');
const AUTOMATION_REQUIRE = createRequire(pathToFileURL(AUTH_PACKAGE_JSON));

/** 探测用 caps：取官方全部能力组 → 快照是「并集工具面」，任何会话的 tools/list 都应是它的子集 */
const PROBE_CAPS = ['testing', 'storage', 'network', 'devtools', 'pdf', 'vision', 'config'];

const ARGS = new Set(process.argv.slice(2));
const CHECK = ARGS.has('--check');
const STDOUT_ONLY = ARGS.has('--stdout');

function resolveSdk(moduleName) {
  return AUTOMATION_REQUIRE.resolve(moduleName);
}

function resolveCliPath() {
  try {
    return AUTOMATION_REQUIRE.resolve('@playwright/test/cli.js');
  } catch {
    return join(dirname(AUTOMATION_REQUIRE.resolve('@playwright/test/package.json')), 'cli.js');
  }
}

async function probe() {
  const sdkClient = await import(pathToFileURL(resolveSdk('@modelcontextprotocol/sdk/client/index.js')).href);
  const sdkStdio = await import(pathToFileURL(resolveSdk('@modelcontextprotocol/sdk/client/stdio.js')).href);
  const cliPath = resolveCliPath();
  const workDir = mkdtempSync(join(tmpdir(), 'pw-mcp-probe-'));
  const transport = new sdkStdio.StdioClientTransport({
    command: process.execPath,
    args: [cliPath, 'mcp', '--headless', '--isolated', `--caps=${PROBE_CAPS.join(',')}`],
    cwd: workDir,
    stderr: 'pipe',
  });
  const client = new sdkClient.Client({ name: 'pw-auto-probe', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport, { timeout: 60_000 });
    const listed = await client.listTools(undefined, { timeout: 60_000 });
    const serverVersion = client.getServerVersion();
    const tools = listed.tools
      .map((tool) => ({ name: tool.name, description: typeof tool.description === 'string' ? tool.description : '' }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (tools.length === 0) throw new Error('官方 tools/list 返回空列表（拒绝生成空快照）');
    return {
      cliPath,
      server: { name: serverVersion?.name ?? 'unknown', version: serverVersion?.version ?? 'unknown' },
      protocolVersion: client.getNegotiatedProtocolVersion?.() ?? '2025-06-18',
      caps: [...PROBE_CAPS],
      tools,
    };
  } finally {
    try {
      await client.close();
    } catch {
      // 关闭失败不阻塞生成
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}

function fingerprintOf(tools) {
  const normalized = tools.map((tool) => `${tool.name}\u0000${tool.description}`).join('\u0001');
  return `sha256:${createHash('sha256').update(normalized, 'utf8').digest('hex')}`;
}

function render(result) {
  const fingerprint = fingerprintOf(result.tools);
  const lines = [];
  lines.push('/**');
  lines.push(' * 本文件由 scripts/probe-mcp-tools.mjs 自动生成，请勿手改。');
  lines.push(' *');
  lines.push(' * 重新生成：node scripts/probe-mcp-tools.mjs');
  lines.push(' * 一致性校验：node scripts/probe-mcp-tools.mjs --check（CI 门禁，漂移退出码 1）');
  lines.push(' *');
  lines.push(' * 数据来源：官方 MCP 服务器 initialize + tools/list（不调用任何工具）。');
  lines.push(' */');
  lines.push('');
  lines.push("export const MCP_CATALOGUE_SOURCE = 'tools/list' as const;");
  lines.push('');
  lines.push(`export const MCP_CATALOGUE_SERVER = { name: ${JSON.stringify(result.server.name)}, version: ${JSON.stringify(result.server.version)} } as const;`);
  lines.push('');
  lines.push(`export const MCP_CATALOGUE_PROTOCOL_VERSION = ${JSON.stringify(result.protocolVersion)} as const;`);
  lines.push('');
  lines.push('/** 生成快照时启用的官方能力组（并集口径：任何会话的 tools/list 都是本快照的子集） */');
  lines.push(`export const MCP_CATALOGUE_CAPS: readonly string[] = ${JSON.stringify(result.caps)} as const;`);
  lines.push('');
  lines.push(`export const MCP_CATALOGUE_FINGERPRINT = ${JSON.stringify(fingerprint)} as const;`);
  lines.push('');
  lines.push('export interface McpCatalogueTool {');
  lines.push('  readonly name: string;');
  lines.push('  readonly description: string;');
  lines.push('}');
  lines.push('');
  lines.push('/** 官方 tools/list 实测快照（按 name 字母序） */');
  lines.push('export const MCP_CATALOGUE_TOOLS: readonly McpCatalogueTool[] = [');
  for (const tool of result.tools) {
    lines.push(`  { name: ${JSON.stringify(tool.name)}, description: ${JSON.stringify(tool.description)} },`);
  }
  lines.push('] as const;');
  lines.push('');
  return lines.join('\n');
}

const result = await probe();
if (STDOUT_ONLY) {
  process.stdout.write(`${JSON.stringify({ server: result.server, protocolVersion: result.protocolVersion, count: result.tools.length, tools: result.tools.map((t) => t.name) }, null, 2)}\n`);
  process.exit(0);
}

const rendered = render(result);
const fingerprint = fingerprintOf(result.tools);

if (CHECK) {
  if (!existsSync(OUT_FILE)) {
    console.error(`[probe-mcp-tools] 缺少快照文件：${OUT_FILE}`);
    process.exit(1);
  }
  const current = readFileSync(OUT_FILE, 'utf8');
  if (current !== rendered) {
    console.error('[probe-mcp-tools] 快照与官方 tools/list 不一致，请运行 node scripts/probe-mcp-tools.mjs 重新生成');
    process.exit(1);
  }
  console.log(`[probe-mcp-tools] OK：${result.tools.length} 个工具，指纹 ${fingerprint}`);
  process.exit(0);
}

writeFileSync(OUT_FILE, rendered, 'utf8');
console.log(`[probe-mcp-tools] 已写入 ${OUT_FILE}`);
console.log(`[probe-mcp-tools] 工具数 ${result.tools.length}，server=${result.server.name}@${result.server.version}，指纹 ${fingerprint}`);
