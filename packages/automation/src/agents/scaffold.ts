/**
 * Agent 交接适配面：官方 \`playwright init-agents\` 脚手架 + 产物索引 + 受控目录浏览。
 *
 * 规则来源：packages/contracts/src/agent.ts（合同）、docs/api-contract.md §7。
 * 纪律：
 * - 只调用官方 CLI（\`node <cli.js> init-agents --loop <loop> [--prompts]\`），shell:false；
 * - 命令 argv 全量回显；不声称「已生成测试/已修复」；missing 只做结构存在性结论；
 * - 目录访问一律受 agentsRoot 约束（防穿越）。
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { SCAFFOLD_EXPECTED_PATHS, type AgentPrompt, type AgentPrompt as AgentPromptType } from '@pw-auto/contracts';

import { AutomationError } from '../errors.ts';
import { resolvePlaywrightCli } from '../playwrightCli.ts';
import { runProcess } from '../process/process-tree.ts';
import { FRAMEWORK_PROMPT_TEMPLATES, type AgentPromptKey } from './prompts.ts';

export const AGENT_LOOPS = ['claude', 'codex', 'copilot', 'opencode', 'vscode', 'vscode-legacy'] as const;
export type AgentLoop = (typeof AGENT_LOOPS)[number];

export const AGENT_LOOP_DESCRIPTIONS: Record<AgentLoop, string> = {
  claude: 'Claude Code（官方 init-agents loop=claude）',
  codex: 'Codex CLI（官方 init-agents loop=codex）',
  copilot: 'GitHub Copilot（官方 init-agents loop=copilot）',
  opencode: 'opencode（官方 init-agents loop=opencode）',
  vscode: 'VS Code + MCP（官方 init-agents loop=vscode）',
  'vscode-legacy': 'VS Code 旧版（官方 init-agents loop=vscode-legacy）',
};

/** 各 loop 的期望产物（结构存在性基线；只对 claude/codex 有合同清单） */
export const AGENT_LOOP_FILES: Record<AgentLoop, readonly string[]> = {
  claude: SCAFFOLD_EXPECTED_PATHS.claude,
  codex: SCAFFOLD_EXPECTED_PATHS.codex,
  copilot: [],
  opencode: [],
  vscode: [],
  'vscode-legacy': [],
};

export interface AgentScaffoldFile {
  path: string;
  sizeBytes: number;
  sha256: string;
}

export interface AgentScaffoldInput {
  scaffoldId: string;
  loop: AgentLoop;
  prompts?: boolean;
  /** 受控目标目录（缺省 = <agentsRoot>/<scaffoldId>） */
  targetDir?: string;
  timeoutMs?: number;
}

export interface AgentScaffoldResult {
  scaffoldId: string;
  loop: AgentLoop;
  targetDir: string;
  status: 'completed' | 'failed';
  command: string[];
  files: AgentScaffoldFile[];
  missing: string[];
  promptTemplates: AgentPrompt[];
  warnings: string[];
  notes?: string;
  error: { code: string; message: string } | null;
}

export interface AgentWorkspaceInput {
  scaffoldId: string;
  path?: string;
}

export interface AgentWorkspaceEntry {
  path: string;
  sizeBytes: number;
  mtime: string;
}

export interface AgentPromptsInput {
  scaffoldId?: string;
}

export interface AgentsAdapterOptions {
  agentsRoot: string;
  playwrightCliPath?: string;
  repoRoot?: string;
}

const MAX_WALK_ENTRIES = 5000;
const MAX_WALK_DEPTH = 12;
const PROMPT_FILE_KEYS: Record<string, AgentPromptKey> = {
  'playwright-test-plan.md': 'plan',
  'playwright-test-generate.md': 'generate',
  'playwright-test-heal.md': 'heal',
  'playwright-test-coverage.md': 'coverage',
};

function isLoop(value: unknown): value is AgentLoop {
  return typeof value === 'string' && (AGENT_LOOPS as readonly string[]).includes(value);
}

function isLoopPublic(input: AgentScaffoldInput): AgentLoop {
  if (!isLoop(input.loop)) {
    throw new AutomationError('VALIDATION_FAILED', `不支持的官方 loop：${String(input.loop)}`, {
      details: [{ path: 'loop', message: `必须是 ${AGENT_LOOPS.join('/')} 之一` }],
    });
  }
  return input.loop;
}

function safeScaffoldId(scaffoldId: string): string {
  if (typeof scaffoldId !== 'string' || scaffoldId.trim() === '') {
    throw new AutomationError('INVALID_PATH', 'scaffoldId 不能为空');
  }
  if (!/^[A-Za-z0-9._-]+$/.test(scaffoldId) || scaffoldId === '.' || scaffoldId === '..') {
    throw new AutomationError('INVALID_PATH', `scaffoldId 含非法字符：${scaffoldId}`);
  }
  return scaffoldId;
}

function assertWithin(root: string, candidate: string): string {
  const rootResolved = path.resolve(root);
  const target = path.resolve(candidate);
  const rel = path.relative(rootResolved, target);
  if (rel === '' ) return target;
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new AutomationError('PATH_FORBIDDEN', `路径越出受控目录：${candidate}`);
  }
  return target;
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}

function sha256Of(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    if (depth > MAX_WALK_DEPTH || out.length >= MAX_WALK_ENTRIES) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_WALK_ENTRIES) return;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, depth + 1);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  };
  visit(root, 0);
  return out.sort();
}

/** 六个官方 loop 的等价信息（兼容既有引用；deepseek 无官方 loop，由后端单独处理） */
export function listAgentLoops(): { loop: AgentLoop; description: string }[] {
  return AGENT_LOOPS.map((loop) => ({ loop, description: AGENT_LOOP_DESCRIPTIONS[loop] }));
}

export class AgentsAdapter {
  private readonly agentsRoot: string;
  private readonly playwrightCliPath: string | undefined;

  constructor(options: AgentsAdapterOptions) {
    if (typeof options?.agentsRoot !== 'string' || options.agentsRoot.trim() === '') {
      throw new AutomationError('INVALID_PATH', 'agentsRoot 必须是非空绝对路径');
    }
    this.agentsRoot = path.resolve(options.agentsRoot);
    this.playwrightCliPath = options.playwrightCliPath;
  }

  listLoops(): { loop: AgentLoop; description: string }[] {
    return listAgentLoops();
  }

  /** 执行官方 init-agents 并索引产物 */
  async scaffold(input: AgentScaffoldInput): Promise<AgentScaffoldResult> {
    const loop = isLoopPublic(input);
    const scaffoldId = safeScaffoldId(input.scaffoldId);
    const cliPath = resolvePlaywrightCli(this.playwrightCliPath);
    if (!existsSync(cliPath)) {
      throw new AutomationError('NOT_IMPLEMENTED', `官方 Playwright CLI 不可用：${cliPath}`);
    }

    const targetDir =
      input.targetDir === undefined
        ? path.join(this.agentsRoot, scaffoldId)
        : assertWithin(this.agentsRoot, input.targetDir);
    mkdirSync(targetDir, { recursive: true });

    const command = [
      process.execPath,
      cliPath,
      'init-agents',
      '--loop',
      loop,
      ...(input.prompts === true ? ['--prompts'] : []),
    ];

    const result = await runProcess(command[0] as string, command.slice(1), {
      cwd: targetDir,
      timeoutMs: input.timeoutMs ?? 120_000,
      label: `init-agents:${loop}`,
    });

    const files: AgentScaffoldFile[] = walkFiles(targetDir).map((absolute) => ({
      path: toPosix(path.relative(targetDir, absolute)),
      sizeBytes: statSync(absolute).size,
      sha256: sha256Of(absolute),
    }));

    const expected = AGENT_LOOP_FILES[loop];
    const present = new Set(files.map((file) => file.path));
    const missing = expected.filter((relative) => !present.has(relative));

    const warnings: string[] = [];
    const promptTemplates = input.prompts === true ? this.readOfficialPrompts(targetDir) : [];
    if (input.prompts === true && promptTemplates.length === 0) {
      warnings.push(`loop=${loop} 的官方 init-agents 未生成提示词文件（未产出 --prompts 提示词，回退框架模板）`);
    }

    const completed = result.exitCode === 0 && result.spawnError === null && !result.timedOut;
    const error = completed
      ? null
      : {
          code: result.timedOut ? 'TOOL_TIMEOUT' : 'SUBPROCESS_ERROR',
          message: [
            `官方 init-agents 执行失败（exitCode=${String(result.exitCode)}）`,
            result.spawnError ?? '',
            result.stderr.trim().slice(0, 800),
          ]
            .filter((part) => part !== '')
            .join('：'),
        };

    return {
      scaffoldId,
      loop,
      targetDir,
      status: completed ? 'completed' : 'failed',
      command,
      files,
      missing,
      promptTemplates,
      warnings,
      ...(completed ? {} : { notes: result.stdout.trim().slice(0, 800) }),
      error,
    };
  }

  /** 读取官方 --prompts 产物（无产物返回空数组，由调用方回退框架模板） */
  async getPrompts(input?: AgentPromptsInput): Promise<AgentPromptType[]> {
    if (input?.scaffoldId === undefined || input.scaffoldId.trim() === '') {
      return FRAMEWORK_PROMPT_TEMPLATES.map((template) => ({ ...template }));
    }
    const targetDir = assertWithin(this.agentsRoot, path.join(this.agentsRoot, safeScaffoldId(input.scaffoldId)));
    if (!existsSync(targetDir)) {
      throw new AutomationError('NOT_FOUND', `脚手架目录不存在：${targetDir}`);
    }
    const official = this.readOfficialPrompts(targetDir);
    return official.length > 0 ? official : FRAMEWORK_PROMPT_TEMPLATES.map((template) => ({ ...template }));
  }

  /** 受控目录浏览（只读；防穿越） */
  async listWorkspace(input: AgentWorkspaceInput): Promise<AgentWorkspaceEntry[]> {
    const scaffoldId = safeScaffoldId(input.scaffoldId);
    const base = assertWithin(this.agentsRoot, path.join(this.agentsRoot, scaffoldId));
    if (!existsSync(base)) {
      throw new AutomationError('NOT_FOUND', `脚手架目录不存在：${base}`);
    }
    let target = base;
    const rel = input.path;
    if (rel !== undefined && rel.trim() !== '' && rel !== '.') {
      if (path.isAbsolute(rel)) {
        throw new AutomationError('PATH_FORBIDDEN', `不接受绝对路径：${rel}`);
      }
      const normalized = path.normalize(rel);
      if (normalized.split(/[\\\\/]/).includes('..')) {
        throw new AutomationError('PATH_FORBIDDEN', `路径不得包含 ..：${rel}`);
      }
      target = assertWithin(base, path.join(base, normalized));
      if (!existsSync(target)) {
        throw new AutomationError('NOT_FOUND', `目录不存在：${rel}`);
      }
    }
    const stat = statSync(target);
    if (!stat.isDirectory()) {
      return [{ path: toPosix(path.relative(base, target)), sizeBytes: stat.size, mtime: stat.mtime.toISOString() }];
    }
    return walkFiles(target).map((absolute) => {
      const entryStat = statSync(absolute);
      return {
        path: toPosix(path.relative(base, absolute)),
        sizeBytes: entryStat.size,
        mtime: entryStat.mtime.toISOString(),
      };
    });
  }

  /** 在脚手架目录内查找官方 playwright-test-*.md 提示词 */
  private readOfficialPrompts(targetDir: string): AgentPrompt[] {
    const found: AgentPrompt[] = [];
    for (const absolute of walkFiles(targetDir)) {
      const base = path.basename(absolute);
      const key = PROMPT_FILE_KEYS[base];
      if (key === undefined) continue;
      let body = '';
      try {
        body = readFileSync(absolute, 'utf8');
      } catch {
        continue;
      }
      if (body.trim() === '') continue;
      found.push({ key, title: `官方提示词 ${base}`, body, source: 'official' });
    }
    const order = ['plan', 'generate', 'heal', 'coverage'];
    found.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
    return found;
  }
}

export function createAgentsAdapter(options: AgentsAdapterOptions): AgentsAdapter {
  return new AgentsAdapter(options);
}
