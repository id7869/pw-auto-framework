/**
 * CLI 执行服务（官方 `playwright cli` 子进程由 automation 适配面托管）。
 * 契约：docs/api-contract.md §9。
 *
 * 纪律：argv 逐项透传（禁止命令字符串拼接）；argv[0] 白名单；安装/连接真实浏览器类命令禁止；
 * run-code / eval 需 PW_ENABLE_UNSAFE_TOOLS=1 + confirm。
 */

import type { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { CliCommandCatalogue } from '@pw-auto/automation';
import {
  CLI_ALLOW_COMMANDS,
  CLI_DENY_COMMANDS,
  CLI_LOCAL_ATTACH_COMMANDS,
  CLI_NEEDS_CONFIRM_COMMANDS,
  classifyCliCommand,
  type CliCommandsResponse,
  type CliExecRequest,
  type CliExecResponse,
  type SurfaceBundle,
} from '@pw-auto/contracts';
import { AppError, fromAdapterError } from '../errors.ts';
import { assertWithinRoot, ensureDir, resolveRelative } from '../paths.ts';
import type { CliSurfaceWithCatalogue } from '../surfaces.ts';
import { writeAudit } from '../repositories/audit.ts';

export interface CliServiceDeps {
  db: DatabaseSync;
  surfaces: SurfaceBundle;
  dataDir: string;
  enableUnsafeTools: boolean;
  /** v4：是否允许接管本机真实浏览器（attach / CDP 抓取），默认 false */
  authAllowLocalBrowser?: boolean;
  /** v2：是否向官方 CLI 探测实际命令集（PW_CLI_DISCOVERY，默认关闭） */
  cliDiscovery?: boolean;
  log: (message: string) => void;
}

/** 官方 CLI 命令发现结果（探测失败时 error 给出原因，绝不用契约目录冒充官方输出） */
export interface CliDiscoveryResult {
  ok: boolean;
  commands: string[] | null;
  error: { code: string; message: string } | null;
}

/** GET /api/v1/cli/commands 的响应（allow/needsConfirm/deny 形状与 v1 逐字节一致） */
export interface CliCommandsReport extends CliCommandsResponse {
  /** discovered = 来自官方帮助实测；catalogue = 契约目录（未开启或探测失败） */
  source: 'catalogue' | 'discovered';
  discovered: CliDiscoveryResult & { enabled: boolean; attempted: boolean };
  /** 官方 --help 的分组命令（automation 目录发现时给出） */
  groups?: Record<string, string[]>;
  drift: {
    comparable: boolean;
    /** 目录有、官方实测没有（官方下线命令） */
    missingFromOfficial: string[];
    /** 官方实测有、目录未纳管（同源驱动后恒为 0） */
    unknownInOfficial: string[];
    /** 仅存在于 contracts 离线快照、官方实测未出现的命令（文档比对用，不再是 gate） */
    contractsSnapshotOnly?: string[];
    counts: { catalogue: number; discovered: number | null };
    note: string;
  };
}

/** 目录角色判定（allow/needsConfirm/deny 优先级与 automation 一致） */
function roleFromCatalogue(
  catalogue: CliCommandCatalogue,
  command: string,
): 'allow' | 'needsConfirm' | 'deny' | 'unknown' {
  if (catalogue.deny.includes(command)) return 'deny';
  if (catalogue.needsConfirm.includes(command)) return 'needsConfirm';
  if (catalogue.allow.includes(command)) return 'allow';
  return 'unknown';
}

/**
 * 生效角色 = contracts 离线口径 与 automation 实测目录 的**更严者**（deny > needsConfirm > allow）。
 *
 * 为什么不是「只信目录」：
 * - automation 目录表达的是「官方 CLI 有哪些命令」（attach 在官方目录里是 allow）；
 * - 但 v4 明确要求 attach（本机浏览器接管）必须 confirm + PW_AUTH_ALLOW_LOCAL_BROWSER=1，
 *   并把 config-print 列为 deny —— 只信目录会放宽这两条；
 * - 目录里的 unknown 仍然保持 unknown（官方已下线/未暴露的命令不会因为 contracts 快照里有就被放行）。
 */
function stricterRole(
  contractsRole: 'allow' | 'needsConfirm' | 'deny' | 'unknown',
  catalogueRole: 'allow' | 'needsConfirm' | 'deny' | 'unknown',
): 'allow' | 'needsConfirm' | 'deny' | 'unknown' {
  if (catalogueRole === 'deny' || contractsRole === 'deny') return 'deny';
  if (catalogueRole === 'needsConfirm' || contractsRole === 'needsConfirm') return 'needsConfirm';
  if (catalogueRole === 'allow') return 'allow';
  return 'unknown';
}

/**
 * 帮助文本里的命令行：缩进 1..8 空格 + 小写命令名，且其后紧跟
 * 参数占位（<ref> / [dir]）、两列以上的说明间距或行尾 —— 避免把折行描述当命令。
 */
const HELP_COMMAND_LINE = /^\s{1,8}([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=\s*(?:<|\[|\s{2,}|$))/;

/** 帮助文本里的段标题/占位词（不是命令） */
const HELP_NOISE: ReadonlySet<string> = new Set(['usage', 'options', 'commands', 'examples', 'global', 'flags', 'aliases', 'help']);

/** 解析官方 `playwright cli --help` 输出为去重命令名（纯函数，便于单测） */
export function parseCliHelpCommands(text: string): string[] {
  const found: string[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\u001B\[[0-9;]*[A-Za-z]/g, '');
    if (line.trim() === '' || /^\s*-/.test(line)) continue;
    const match = HELP_COMMAND_LINE.exec(line);
    const command = match?.[1];
    if (command === undefined || HELP_NOISE.has(command)) continue;
    if (!found.includes(command)) found.push(command);
  }
  return found;
}

export class CliService {
  private readonly db: DatabaseSync;
  private readonly surfaces: SurfaceBundle;
  private readonly dataDir: string;
  private readonly enableUnsafeTools: boolean;
  private readonly authAllowLocalBrowser: boolean;
  private readonly cliDiscovery: boolean;
  private readonly log: (message: string) => void;
  /** 命令发现缓存：进程内最多 spawn 一次（并发调用共享同一 promise） */
  private discoveryPromise: Promise<CliDiscoveryResult> | null = null;
  /** automation 动态目录缓存（唯一事实来源；瘦适配面无该能力时为 null） */
  private automationCataloguePromise: Promise<CliCommandCatalogue | null> | null = null;
  private readonly cliRoot: string;
  private readonly defaultWorkDir: string;

  constructor(deps: CliServiceDeps) {
    this.db = deps.db;
    this.surfaces = deps.surfaces;
    this.dataDir = deps.dataDir;
    this.enableUnsafeTools = deps.enableUnsafeTools;
    this.authAllowLocalBrowser = deps.authAllowLocalBrowser === true;
    this.cliDiscovery = deps.cliDiscovery === true;
    this.log = deps.log;
    this.cliRoot = ensureDir(join(this.dataDir, 'cli'));
    this.defaultWorkDir = this.cliRoot;
  }

  /**
   * 命令目录（GET /api/v1/cli/commands）。
   *
   * 纪律：
   * - allow/needsConfirm/deny 三字段形状与 v1 完全一致（前端读法不变）；
   * - source 区分「契约目录」与「官方实测目录」，绝不把契约目录标成 discovered；
   * - PW_CLI_DISCOVERY=1 时首次调用做一次 `--help` 探测并进程内缓存（不重复 spawn）。
   */
  async commands(): Promise<CliCommandsReport> {
    // t12：命令面由 automation 的动态目录驱动（allow/needsConfirm/deny/source 全部同源）
    const automation = await this.automationCatalogue();
    if (automation !== null) return this.reportFromAutomation(automation);

    const catalogue: CliCommandsResponse = {
      allow: [...CLI_ALLOW_COMMANDS],
      needsConfirm: [...CLI_NEEDS_CONFIRM_COMMANDS],
      deny: [...CLI_DENY_COMMANDS],
    };
    const catalogueCommands = [...catalogue.allow, ...catalogue.needsConfirm, ...catalogue.deny];

    if (!this.cliDiscovery) {
      return {
        ...catalogue,
        source: 'catalogue',
        discovered: { enabled: false, attempted: false, ok: false, commands: null, error: null },
        drift: {
          comparable: false,
          missingFromOfficial: [],
          unknownInOfficial: [],
          counts: { catalogue: catalogueCommands.length, discovered: null },
          note: '未开启官方命令发现（PW_CLI_DISCOVERY=1 启用；默认不 spawn 子进程）',
        },
      };
    }

    const result = await this.discovery();
    if (!result.ok || result.commands === null) {
      return {
        ...catalogue,
        source: 'catalogue',
        discovered: { enabled: true, attempted: true, ...result },
        drift: {
          comparable: false,
          missingFromOfficial: [],
          unknownInOfficial: [],
          counts: { catalogue: catalogueCommands.length, discovered: null },
          note: `官方命令发现失败，已回退契约目录：${result.error?.message ?? '未知原因'}`,
        },
      };
    }

    const discoveredSet = new Set(result.commands);
    const catalogueSet = new Set(catalogueCommands);
    return {
      ...catalogue,
      source: 'discovered',
      discovered: { enabled: true, attempted: true, ...result },
      drift: {
        comparable: true,
        missingFromOfficial: catalogueCommands.filter((command) => !discoveredSet.has(command)),
        unknownInOfficial: result.commands.filter((command) => !catalogueSet.has(command)),
        counts: { catalogue: catalogueCommands.length, discovered: result.commands.length },
        note: 'source=discovered：missingFromOfficial 表示官方已下线（需清理契约），unknownInOfficial 表示官方新增未纳管（调用会被 403）',
      },
    };
  }

  /**
   * automation 侧动态命令目录（discoverCliCommands 的缓存结果）。
   *
   * - 真实 CliAdapter 一定实现 discoverCommands（apps/api/surfaces.ts 结构扩展）；
   * - 测试注入的瘦适配面没有该能力 → 返回 null，回退到本进程的 exec 探测（既有语义不变）。
   */
  private automationCatalogue(): Promise<CliCommandCatalogue | null> {
    if (this.automationCataloguePromise === null) {
      const surface = this.surfaces.cli as CliSurfaceWithCatalogue | null;
      this.automationCataloguePromise =
        surface?.discoverCommands === undefined ? Promise.resolve(null) : surface.discoverCommands();
    }
    return this.automationCataloguePromise;
  }

  /** 由 automation 目录直接构造响应（drift 只做诊断，不再决定放行） */
  private reportFromAutomation(catalogue: CliCommandCatalogue): CliCommandsReport {
    const allow = [...catalogue.allow];
    const needsConfirm = [...catalogue.needsConfirm];
    const deny = [...catalogue.deny];
    const discoveredSet = new Set([...allow, ...needsConfirm, ...deny]);
    // contracts 静态列表只作离线快照：与官方实测的差集单独列出（供文档比对，不影响调用）
    const contractsSnapshotOnly = [...CLI_ALLOW_COMMANDS, ...CLI_NEEDS_CONFIRM_COMMANDS, ...CLI_DENY_COMMANDS].filter(
      (command) => !discoveredSet.has(command),
    );
    const discovered = catalogue.source === 'discovered';
    return {
      allow,
      needsConfirm,
      deny,
      source: discovered ? 'discovered' : 'catalogue',
      discovered: {
        enabled: true,
        attempted: true,
        ok: discovered,
        commands: discovered ? [...allow, ...needsConfirm] : null,
        error: catalogue.error === undefined ? null : { code: 'CLI_DISCOVERY_FALLBACK', message: catalogue.error },
      },
      groups: { ...catalogue.groups },
      drift: {
        comparable: discovered,
        missingFromOfficial: [],
        unknownInOfficial: [],
        contractsSnapshotOnly,
        counts: { catalogue: discoveredSet.size, discovered: discovered ? allow.length + needsConfirm.length : null },
        note: 'allow/needsConfirm/deny 直接来自 automation 的动态命令目录（discoverCliCommands），unknownInOfficial 恒为 0（目录即官方实测集合）；contractsSnapshotOnly 是契约离线快照里官方实测未出现的命令（仅供文档比对，不再是 gate）；注意 exec 判定取「目录 ∩ contracts」的更严者（attach→needsConfirm、config-print→deny），因此执行比展示更严',
      },
    };
  }

  /** 进程内一次探测：并发调用共享同一 promise，失败结果同样缓存（不反复 spawn） */
  private discovery(): Promise<CliDiscoveryResult> {
    if (this.discoveryPromise === null) this.discoveryPromise = this.probeCommands();
    return this.discoveryPromise;
  }

  private async probeCommands(): Promise<CliDiscoveryResult> {
    const surface = this.surfaces.cli;
    if (!surface) {
      return {
        ok: false,
        commands: null,
        error: { code: 'NOT_IMPLEMENTED', message: this.surfaces.reasons['cli'] ?? '官方 playwright cli 适配不可用' },
      };
    }
    try {
      const result = await surface.exec({
        argv: ['--help'],
        workDir: this.defaultWorkDir,
        timeoutMs: 15000,
        allowUnsafe: false,
      });
      const commands = parseCliHelpCommands(`${result.stdout}\n${result.stderr}`);
      if (commands.length === 0) {
        return {
          ok: false,
          commands: null,
          error: { code: 'DISCOVERY_EMPTY', message: '官方 CLI 帮助输出未解析到任何命令（输出格式可能已变）' },
        };
      }
      this.log(`[cli] 官方命令发现完成：${commands.length} 条（source=discovered）`);
      return { ok: true, commands, error: null };
    } catch (error) {
      const mapped = fromAdapterError(error, '官方 CLI 命令发现失败');
      return { ok: false, commands: null, error: { code: mapped.code, message: mapped.message } };
    }
  }

  async exec(input: CliExecRequest, actor: string): Promise<CliExecResponse> {
    const surface = this.surfaces.cli;
    if (!surface) {
      throw new AppError('NOT_IMPLEMENTED', this.surfaces.reasons['cli'] ?? '官方 playwright cli 适配不可用');
    }

    const command = input.argv[0] ?? '';
    // t12：目录是运行时白名单；exec 取「contracts 口径 与 目录」的更严者（attach→needsConfirm、config-print→deny）
    // 瘦适配面（测试注入）没有目录能力 → 只用 contracts 快照，语义与改动前一致
    const automation = await this.automationCatalogue();
    const role =
      automation === null
        ? classifyCliCommand(command)
        : stricterRole(classifyCliCommand(command), roleFromCatalogue(automation, command));
    if (role === 'deny') {
      throw new AppError('CAPABILITY_DISABLED', `命令被禁止：${command}（安装类/未证实命令不允许通过 API 执行）`);
    }
    if (role === 'unknown') {
      throw new AppError(
        'CAPABILITY_DISABLED',
        `命令不在白名单内：${command}（白名单由官方 CLI --help 动态发现，见 GET /api/v1/cli/commands）`,
      );
    }
    // v4：接管本机真实浏览器（attach）必须显式开启，默认关闭 → 403（先于 needsConfirm 判定）
    if ((CLI_LOCAL_ATTACH_COMMANDS as readonly string[]).includes(command) && !this.authAllowLocalBrowser) {
      throw new AppError(
        'CAPABILITY_DISABLED',
        `命令 ${command} 需显式开启本机浏览器接管（PW_AUTH_ALLOW_LOCAL_BROWSER=1）`,
      );
    }
    if (role === 'needsConfirm' && (!this.enableUnsafeTools || input.confirm !== true)) {
      throw new AppError(
        'CAPABILITY_DISABLED',
        `命令 ${command} 需二次确认：需 PW_ENABLE_UNSAFE_TOOLS=1 且请求体 confirm:true`,
      );
    }

    const workDir =
      input.workDir === undefined
        ? this.defaultWorkDir
        : resolveRelative(this.cliRoot, input.workDir, 'CLI 工作目录越界');
    assertWithinRoot(this.dataDir, workDir, 'CLI 工作目录越出数据目录');

    try {
      const result = await surface.exec({
        argv: input.argv,
        ...(input.session !== undefined ? { session: input.session } : {}),
        workDir,
        timeoutMs: input.timeoutMs,
        allowUnsafe: this.enableUnsafeTools && input.confirm === true,
      });
      writeAudit(this.db, { actor, action: 'cli.exec', target: command, detail: { argv: input.argv.slice(0, 8) } });
      return result;
    } catch (error) {
      this.log(`[cli] 官方 CLI 执行失败：${error instanceof Error ? error.message : String(error)}`);
      throw fromAdapterError(error, '官方 playwright cli 执行失败');
    }
  }
}