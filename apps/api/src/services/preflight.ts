/**
 * 预检服务（P1-3 / plan §5 N6、§7「预检门禁」、§6.2 preflight 模式）。
 *
 * 要挡住的两类真实事故（方案 §4 案例 A/B）：
 *   A 仓库装配：.gitignore 的裸规则把源码一起吞了 → 文件从未入库，换机器就炸；
 *   B 环境通道：系统代理对内网生效/不可达，浏览器连不上而 curl 直连 200。
 * 预检的目的是把这两类问题**在建 run 之前**变成一句可执行的中文指引（422 PREFLIGHT_FAILED），
 * 而不是等跑完一轮再把「环境问题」记成「测试失败」。
 *
 * 设计约束（都很具体）：
 * - 五条腿：repo / deps / browser / auth / dataset，每条腿只输出 pass|fail|warn|skip —— 不猜；
 * - 浏览器矩阵**必须可注入**：默认不启动浏览器（无浏览器环境也要能跑），未探测只算 warn；
 *   只有「真的探测过且失败」才把这条腿判 fail（案例 B 的拦截靠注入探针/矩阵常驻，不是靠默认硬探）；
 * - 函数是同步的：建 run 的路径是同步的，预检不能把 create 变成 async；耗时动作（git ls-files）有超时上限；
 * - 拿不到结论（不是 git 工作树、git 不存在）时**不臆造红灯**：ignoredSrc 记空数组，不编违规。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative, isAbsolute } from 'node:path';
import type {
  BrowserName,
  Preflight,
  PreflightFixHint,
  PreflightLegStatus,
  PreflightMode,
  PreflightProxyMode,
  PreflightRootSource,
} from '@pw-auto/contracts';
import { findRepoRoot } from '../config.ts';

/** 缺省必需文件（相对 repoRoot）：仓库能自洽跑起来的最小集合 */
export const PREFLIGHT_DEFAULT_REQUIRED_FILES = ['package.json', 'pnpm-workspace.yaml'] as const;

/** 缺省依赖来源（任一存在即视为有锁文件） */
export const PREFLIGHT_LOCKFILES = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'] as const;

/**
 * 产物/依赖目录前缀：这些目录里的「被 ignore 文件」是正常的，不参与源码判定。
 * 为什么必须排除：pnpm 仓库里 node_modules 下有海量被 ignore 的 .js，全算进来等于天天红灯。
 */
export const PREFLIGHT_OUTPUT_DIR_PREFIXES = [
  'node_modules/',
  'dist/',
  'build/',
  'coverage/',
  'data/',
  // 框架自己的数据目录（run 工作区里的 playwright.config.ts/spec 都是生成物，不是源码）
  '.data/',
  'tmp/',
  'out/',
  '.git/',
  '.cache/',
  '.turbo/',
  '.vite/',
  '.playwright/',
  '.playwright-cli/',
  'playwright-report/',
  'test-results/',
] as const;

/** 视为「源码」的扩展名：只有它们被 ignore 才算案例 A */
export const PREFLIGHT_SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs'] as const;

/** git 查询上限（毫秒）：预检不许拖慢建 run */
export const PREFLIGHT_GIT_TIMEOUT_MS = 5000;

/** 通道矩阵的待测单元格（binary × mode × proxy） */
export interface PreflightProbeCell {
  binary: BrowserName;
  mode: 'headless' | 'headed';
  proxy: 'system' | 'direct';
}

/** 探针结论：probed 缺省 true（给了探针就视为探测过） */
export interface BrowserProbeOutcome {
  ok: boolean;
  probed?: boolean;
  detail?: string;
  /**
   * P1-3 余项（t29）：探测**不可用**（没装浏览器/首次探测未完成/被开关关掉）。
   * 这不是「通道坏了」——按 warn 处理并带上原因，绝不判 fail（不误杀正常环境）。
   */
  unavailable?: boolean;
}

/** 探针上下文：目标 origin 与本次代理口径（真探针据此决定绕不绕代理） */
export interface BrowserProbeContext {
  targetOrigin?: string;
  proxyMode: PreflightProxyMode;
}

/** 浏览器通道探针（可注入替换；必须是同步的 —— 建 run 的路径是同步的） */
export type BrowserChannelProbe = (cell: PreflightProbeCell, context: BrowserProbeContext) => BrowserProbeOutcome;

/**
 * 缺省矩阵：同一 binary 下 system / direct 两列 —— 正好复现案例 B 的「代理 vs 直连」对照。
 * 不默认加 msedge：没装 Edge 的机器上空增一条红灯没有意义。
 */
export const PREFLIGHT_DEFAULT_BROWSER_CELLS: readonly PreflightProbeCell[] = [
  { binary: 'chromium', mode: 'headless', proxy: 'system' },
  { binary: 'chromium', mode: 'headless', proxy: 'direct' },
];

export interface PreflightAuthInput {
  systemId: string | null;
  status: 'ready' | 'expired' | 'missing';
}

export interface PreflightDatasetInput {
  columnsOk: boolean;
  missingColumns?: readonly string[];
}

/** 环境变量名：显式把检查根指到另一个目录（CI/沙箱用；非 auto 档会留痕 + 告警） */
export const PREFLIGHT_ROOT_ENV = 'PW_PREFLIGHT_REPO_ROOT';

/** 检查根解析结果：路径 + 它是哪一档来的 */
export interface PreflightRoot {
  rootPath: string;
  rootSource: PreflightRootSource;
}

/** 非 auto 来源时的审计事件（由服务层写 audit_log；预检本身不碰 DB） */
export interface PreflightTraceEvent {
  rootSource: PreflightRootSource;
  rootPath: string;
  mode: PreflightMode;
  verdict: 'pass' | 'fail';
}

/**
 * 检查根三档解析（优先级：显式配置 > 环境变量 > 按仓库自动定位）。
 * 三档都能生效，但**必须能看出是哪一档**：前两档会把 repo/deps 扫到另一个目录，
 * 而预检仍可能报 pass —— 这正是要关闭的静默绕行通道。
 */
export function resolvePreflightRoot(input: {
  configuredRoot?: string | null;
  env?: NodeJS.ProcessEnv;
  autoRoot?: () => string;
}): PreflightRoot {
  const configured = input.configuredRoot;
  if (typeof configured === 'string' && configured !== '') {
    return { rootPath: configured, rootSource: 'config' };
  }
  const fromEnv = (input.env ?? process.env)[PREFLIGHT_ROOT_ENV];
  if (typeof fromEnv === 'string' && fromEnv !== '') {
    return { rootPath: fromEnv, rootSource: 'env' };
  }
  return { rootPath: input.autoRoot === undefined ? defaultAutoRoot() : input.autoRoot(), rootSource: 'auto' };
}

/** auto 档的缺省定位：按仓库定位，拿不到就退回 cwd（预检不许因此炸掉建 run） */
function defaultAutoRoot(): string {
  try {
    return findRepoRoot();
  } catch {
    return process.cwd();
  }
}

/** 运行时数据目录若在检查根内，按相对前缀排除（生成物不是源码） */
function exclusionFor(rootPath: string, dataDir: string | undefined): string[] {
  if (dataDir === undefined || dataDir === '') return [];
  const relativePath = relative(rootPath, dataDir).split('\\').join('/');
  if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) return [];
  return [relativePath.endsWith('/') ? relativePath : `${relativePath}/`];
}

export interface PreflightInput {
  /** 已解析的检查根（兼容旧调用：显式传入视为 config 档） */
  repoRoot?: string;
  /** 显式配置的检查根（config 档；与 repoRoot 同义，二选一） */
  configuredRoot?: string | null;
  /** 环境变量表（缺省 process.env；单测可注入） */
  env?: NodeJS.ProcessEnv;
  /** auto 档的定位函数（缺省 findRepoRoot） */
  autoRoot?: () => string;
  /** 运行时数据目录（若在检查根内会自动排除） */
  dataDir?: string;
  /** 门禁档位（只影响调用方是否拦截；结论本身与档位无关） */
  mode: PreflightMode;
  /** 必需文件（缺省 PREFLIGHT_DEFAULT_REQUIRED_FILES） */
  requiredFiles?: readonly string[];
  /** 依赖检查根（缺省 = repoRoot） */
  depsRoot?: string;
  /** 登录态（null = 不适用/交给既有 AuthService 判定 → skip，避免与 authExpiryPolicy 双口径） */
  auth?: PreflightAuthInput | null;
  /** 数据集列检查（null = 本次无数据集 → skip） */
  dataset?: PreflightDatasetInput | null;
  /** 浏览器矩阵单元格（缺省 PREFLIGHT_DEFAULT_BROWSER_CELLS；proxyMode='direct' 时只探 direct 档） */
  browserCells?: readonly PreflightProbeCell[];
  /** 代理口径（缺省 system）：direct 时绕代理探一次，并把 fixHint 指向「代理问题」 */
  proxyMode?: PreflightProxyMode;
  /** 目标 origin（browser 腿的真探针用它做直连 vs 浏览器对照） */
  targetOrigin?: string;
  /** 浏览器通道探针（null/缺省 = 不探测，只 warn） */
  browserProbe?: BrowserChannelProbe | null;
  /** 真探针开关（缺省按 PW_PREFLIGHT_BROWSER=1 开；关闭时探针返回 unavailable → 只 warn） */
  browserProbeEnabled?: boolean;
  /** 额外排除的目录前缀（相对 repoRoot，POSIX 带尾斜杠；用于排除运行时数据目录） */
  excludePaths?: readonly string[];
  /** 时钟（可注入，便于单测固定 checkedAt） */
  now?: () => string;
  /** 非 auto 来源时的审计回调（谁把检查根指到了另一个目录，必须可查） */
  audit?: (event: PreflightTraceEvent) => void;
}

interface Leg<T> {
  value: T;
  hints: PreflightFixHint[];
}

/** 仓库装配：必需文件齐不齐 + 源码有没有被 .gitignore 吞掉（案例 A） */
function checkRepo(
  repoRoot: string,
  requiredFiles: readonly string[],
  excludePaths: readonly string[],
): Leg<Preflight['repo']> {
  const missingFiles = requiredFiles.filter((file) => !existsSync(join(repoRoot, file)));
  const scan = scanIgnoredSources(repoRoot, excludePaths);
  const ignoredSrc = scan.files;
  // 三态判定（不许静默 pass）：硬红灯优先；否则「没查过」只能是 warn。
  const status: PreflightLegStatus =
    missingFiles.length > 0 || ignoredSrc.length > 0 ? 'fail' : scan.checked ? 'pass' : 'warn';
  const hints: PreflightFixHint[] = [];
  if (missingFiles.length > 0) {
    hints.push({
      leg: 'repo',
      message: `仓库缺少必需文件：${missingFiles.join('、')}。先确认它们没被删/没被 ignore（git ls-files 里应能看到），补齐后再建运行`,
    });
  }
  if (ignoredSrc.length > 0) {
    hints.push({
      leg: 'repo',
      message: `.gitignore 吞掉了 ${ignoredSrc.length} 个源码文件（如 ${ignoredSrc[0]}）。把规则收窄成只忽略产物目录（dist/、data/），再 git add 这些源码 —— 否则换机器必然缺文件`,
    });
  }
  if (!scan.checked && ignoredSrc.length === 0) {
    hints.push({
      leg: 'repo',
      message: `忽略检查未执行（${scan.reason ?? '未知原因'}）：本腿只核对了必需文件，不能据此认为仓库装配没问题；请修好 git / 在 git 工作树内重跑预检`,
    });
  }
  return {
    value: {
      requiredFiles: [...requiredFiles],
      missingFiles,
      ignoredSrc,
      ignoredChecked: scan.checked,
      ...(scan.checked ? {} : { ignoredSkippedReason: scan.reason ?? '未知原因' }),
      status,
    },
    hints,
  };
}

/**
 * 列出「被 git 忽略、但看起来是源码」的文件（相对 repoRoot，POSIX）。
 * 拿不到结论（非 git 工作树 / git 不可用 / 超时）返回空数组：预检不臆造红灯。
 */
export interface IgnoredSourceScan {
  /** 被 ignore 的源码（目录折叠成一条带尾斜杠的条目） */
  files: string[];
  /** 是否真的拿到了 git 结论：false = 没查过（绝不能当成「查过没问题」） */
  checked: boolean;
  /** 未执行的原因（checked=false 时必有，中文） */
  reason?: string;
}

/**
 * 扫「被 ignore 的源码」。与旧接口的区别：它把「有没有真的查过」也讲清楚 ——
 * git 不可用 / 非工作树 / 超时 一律 checked=false + reason，调用方据此判 warn 而不是 pass。
 */
export function scanIgnoredSources(repoRoot: string, excludePaths: readonly string[] = []): IgnoredSourceScan {
  if (!existsSync(repoRoot)) {
    return { files: [], checked: false, reason: `检查根不存在：${repoRoot}` };
  }
  // 必须带 --directory：不带的话 pnpm 仓库会逐条列出 node_modules / 数据目录里的几万个文件，
  // 实测单次 0.8s（建 run 会被拖垮）；带上后被整体忽略的目录折叠成一条，实测 0.03s。
  const result = spawnSync(
    'git',
    ['-C', repoRoot, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
    { encoding: 'utf8', timeout: PREFLIGHT_GIT_TIMEOUT_MS, windowsHide: true },
  );
  if (result.error !== undefined && result.error !== null) {
    return { files: [], checked: false, reason: `git 不可用（${result.error.message}）` };
  }
  if (result.status !== 0 || typeof result.stdout !== 'string') {
    const detail =
      typeof result.stderr === 'string' ? (result.stderr.trim().split('\n')[0] ?? '').trim() : '';
    return {
      files: [],
      checked: false,
      reason: detail === '' ? 'git 返回非 0（可能不是 git 工作树）' : `git 返回非 0：${detail}`,
    };
  }
  const entries = result.stdout
    .split('\u0000')
    .filter((entry) => entry !== '')
    .map((entry) => entry.split('\\').join('/'));
  const prefixes = [...PREFLIGHT_OUTPUT_DIR_PREFIXES, ...excludePaths];
  const excluded = (entry: string): boolean =>
    prefixes.some((prefix) => entry.startsWith(prefix) || entry.includes(`/${prefix}`));
  const sources = entries.filter((entry) => {
    if (excluded(entry)) return false;
    // 折叠出来的目录（以 / 结尾）：只认「源码区」（路径里有 src/ 段）——
    // 案例 A 就是 packages/automation/src/agents/ 整个目录被裸规则 agents/ 吞掉；
    // 反过来，IDE/缓存目录（.idea/、.vscode/ 等）不在这条判定里，避免天天误报。
    if (entry.endsWith('/')) {
      const dir = entry.slice(0, -1);
      return dir.startsWith('src/') || dir.includes('/src/');
    }
    return PREFLIGHT_SOURCE_EXTENSIONS.some((extension) => entry.endsWith(extension));
  });
  return { files: [...new Set(sources)].sort().slice(0, 100), checked: true };
}

/** 兼容包装：只要文件清单（既有调用与单测沿用；是否需要判「没查过」请用 scanIgnoredSources） */
export function listIgnoredSourceFiles(repoRoot: string, excludePaths: readonly string[] = []): string[] {
  return scanIgnoredSources(repoRoot, excludePaths).files;
}

/** 依赖：装没装 + 锁文件在不在（锁文件缺失只 warn：能跑，但版本不可复现） */
function checkDeps(depsRoot: string): Leg<Preflight['deps']> {
  const installed = existsSync(join(depsRoot, 'node_modules'));
  const lockfilePresent = PREFLIGHT_LOCKFILES.some((file) => existsSync(join(depsRoot, file)));
  const status: PreflightLegStatus = !installed ? 'fail' : lockfilePresent ? 'pass' : 'warn';
  const hints: PreflightFixHint[] = [];
  if (!installed) {
    hints.push({ leg: 'deps', message: `依赖未安装（${join(depsRoot, 'node_modules')} 不存在）：先在仓库根执行 pnpm install --frozen-lockfile` });
  } else if (!lockfilePresent) {
    hints.push({ leg: 'deps', message: `未找到锁文件（${PREFLIGHT_LOCKFILES.join(' / ')}）：依赖版本不可复现，请把锁文件提交入库` });
  }
  return { value: { installed, lockfile: lockfilePresent ? 'frozen' : 'missing', status }, hints };
}

/** 浏览器通道矩阵：未探测只 warn；真探测过且失败才 fail（案例 B） */
function checkBrowser(
  cells: readonly PreflightProbeCell[],
  probe: BrowserChannelProbe | null,
  context: BrowserProbeContext,
): Leg<Preflight['browser']> {
  const matrix = cells.map((cell) => {
    if (probe === null) {
      return {
        ...cell,
        ok: false,
        probed: false,
        detail: '未探测：预检默认不启动浏览器（无浏览器环境也要能跑）；需要真探时注入通道探针',
      };
    }
    const outcome = probe(cell, context);
    // unavailable = 探不了（没装浏览器/首次探测未完成/开关关掉）：按「未探测」处理 → 只 warn
    const probed = outcome.unavailable === true ? false : outcome.probed !== false;
    return {
      ...cell,
      ok: probed ? outcome.ok : false,
      probed,
      ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
    };
  });
  const probedFailures = matrix.filter((cell) => cell.probed && !cell.ok);
  const status: PreflightLegStatus =
    probedFailures.length > 0 ? 'fail' : matrix.some((cell) => !cell.probed) ? 'warn' : 'pass';
  const hints: PreflightFixHint[] = [];
  if (probedFailures.length > 0) {
    const text = probedFailures.map((cell) => `${cell.binary}/${cell.mode}/${cell.proxy}`).join('、');
    hints.push({
      leg: 'browser',
      message: `浏览器通道不可用：${text}。先按案例 B 二分：拿 direct（绕代理）复跑这一格；direct 通说明是代理问题（给内网加 no_proxy 或换 direct），都不通再看浏览器二进制/版本`,
    });
  }
  if (matrix.some((cell) => !cell.probed)) {
    const reason = matrix.find((cell) => !cell.probed)?.detail ?? '探针未返回结论';
    hints.push({
      leg: 'browser',
      message: `浏览器通道未探测（只 warn，不误判失败）：${reason}`,
    });
  }
  // 代理口径影响修复指引：direct = 本次已绕代理；system = 提示可用 direct 做对照（案例 B）
  if (context.proxyMode === 'direct') {
    hints.push({
      leg: 'browser',
      message:
        'proxyMode=direct：本次按绕过系统代理探测；若 direct 能通而 system 档失败，说明是系统代理问题 —— 给内网域名加 no_proxy，或用 PW_PROXY_MODE 之类开关让运行也走直连',
    });
  } else if (probedFailures.length > 0) {
    hints.push({
      leg: 'browser',
      message: '也可用 runOptions.preflight.proxyMode=direct 重探一次：direct 通过 = 代理问题；direct 也失败 = 浏览器二进制/网络问题',
    });
  }
  return { value: { matrix, status }, hints };
}

/** 登录态：ready 通过；expired/missing 红灯；null → skip（交给既有 AuthService 判，避免双口径） */
function checkAuth(auth: PreflightAuthInput | null): Leg<Preflight['auth']> {
  if (auth === null) return { value: { systemId: null, status: 'skipped', leg: 'skip' }, hints: [] };
  const leg: PreflightLegStatus = auth.status === 'ready' ? 'pass' : 'fail';
  const hints: PreflightFixHint[] =
    leg === 'fail'
      ? [
          {
            leg: 'auth',
            message:
              auth.status === 'expired'
                ? '登录态已过期：重新抓取 storageState（系统设置 → 登录态 → 重新抓取）后再建运行'
                : '缺少登录态档案：先为该被测系统配置登录态，或把用例改成 authMode=none',
          },
        ]
      : [];
  return { value: { systemId: auth.systemId, status: auth.status, leg }, hints };
}

/** 数据集列：列齐才 pass；缺列给具体列名（与 UNKNOWN_COLUMN 同源口径） */
function checkDataset(dataset: PreflightDatasetInput | null): Leg<Preflight['dataset']> {
  if (dataset === null) return { value: { columnsOk: true, status: 'skip' }, hints: [] };
  if (dataset.columnsOk) return { value: { columnsOk: true, status: 'pass' }, hints: [] };
  const missing = [...(dataset.missingColumns ?? [])];
  return {
    value: {
      columnsOk: false,
      status: 'fail',
      ...(missing.length === 0 ? {} : { missingColumns: missing }),
    },
    hints: [
      {
        leg: 'dataset',
        message: `数据集缺列：${missing.length === 0 ? '（未给出具体列名，见用例步骤里的 {{列名}} 引用）' : missing.join('、')}；补齐列或把引用改成固定值`,
      },
    ],
  };
}

/** 真浏览器探测的开关环境变量：**缺省启用**，只有显式 off 才关闭（t37 / 评审 F2） */
export const PREFLIGHT_BROWSER_ENV = 'PW_PREFLIGHT_BROWSER';

/**
 * 开关口径（opt-out，t37 修正）：
 * - 缺省 = 启用：否则 browser 腿恒为 warn、永远拦不住「系统代理 + headless 连不上」这类环境问题
 *   （案例 B 会伪装成用例失败），等于评审 F2 换个形式复发；
 * - 只有显式 0/false/off 才关闭（拼错的值不会静默关掉预检，与 resolveProbeEnvEnabled 同口径）；
 * - 测试环境（NODE_ENV=test）默认不起真浏览器：单测一律注入探针验证语义，
 *   否则每次建 run 都会在后台拉一次 chromium，污染耗时与本地端口（这是测试环境守卫，不是生产降级）。
 */
export function isBrowserProbeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = (env[PREFLIGHT_BROWSER_ENV] ?? '').trim().toLowerCase();
  if (value === '0' || value === 'false' || value === 'off') return false;
  if (value === '1' || value === 'true' || value === 'on') return true;
  return env['NODE_ENV'] !== 'test';
}

interface ProbeCacheEntry {
  outcome: BrowserProbeOutcome;
  at: number;
}

/** 缓存 60s：建 run 是高频动作，同一个通道不该每次都起一次浏览器 */
const PREFLIGHT_BROWSER_CACHE_TTL_MS = 60_000;
const probeCache = new Map<string, ProbeCacheEntry>();
const probeInFlight = new Set<string>();

/**
 * 生产用浏览器通道探针（t29 / 评审 F2 补口）。
 *
 * 为什么是「缓存 + 后台刷新」：建 run 的路径是同步的，而真正起浏览器必然异步。
 * 所以第一次调用返回 **unavailable（原因：首次探测进行中）→ 只 warn**，后台跑完后
 * 后续建 run 直接用缓存结论；探测不可用（没装浏览器/没有目标 origin）同样只 warn，绝不误判 fail。
 *
 * 闭环场景（案例 B）：system 档 goto 失败、direct 档成功 → browser 腿 fail（红灯），
 * fixHint 直接指向「代理问题」，不用等跑一轮用例才发现。
 */
export function createPreflightBrowserProbe(options: {
  enabled?: boolean;
  now?: () => number;
  /** 真探测实现（单测注入点：不启动浏览器也能验「首次 warn → 缓存命中 → 红灯」整条语义） */
  refresh?: (cell: PreflightProbeCell, origin: string) => Promise<BrowserProbeOutcome>;
} = {}): BrowserChannelProbe {
  const enabled = options.enabled ?? isBrowserProbeEnabled();
  const now = options.now ?? (() => Date.now());
  if (!enabled) {
    return () => ({
      ok: false,
      probed: false,
      unavailable: true,
      detail: `真浏览器探测已关闭（${PREFLIGHT_BROWSER_ENV}=off）：本条按未探测处理，只 warn 不判失败`,
    });
  }
  // 注入了实现（单测）→ 用实例缓存，避免跨用例互相污染；生产走模块级共享缓存（60s TTL 才有意义）
  const cache = options.refresh === undefined ? probeCache : new Map<string, ProbeCacheEntry>();
  const inFlight = options.refresh === undefined ? probeInFlight : new Set<string>();
  const refresh =
    options.refresh ?? ((probeCell: PreflightProbeCell, probeOrigin: string) => refreshProbe('', probeCell, probeOrigin));
  return (cell, context) => {
    const origin = context.targetOrigin;
    if (origin === undefined || origin === '') {
      return { ok: false, probed: false, unavailable: true, detail: '没有目标 origin：用例首步不是 goto 绝对地址，无法做浏览器通道对照' };
    }
    const key = `${cell.binary}|${cell.mode}|${cell.proxy}|${origin}`;
    const cached = cache.get(key);
    const at = now();
    if (cached !== undefined && at - cached.at < PREFLIGHT_BROWSER_CACHE_TTL_MS) {
      return cached.outcome;
    }
    if (!inFlight.has(key)) {
      inFlight.add(key);
      void refresh(cell, origin)
        .then((outcome) => cache.set(key, { outcome, at: now() }))
        .catch(() => cache.set(key, { outcome: { ok: false, probed: false, unavailable: true, detail: '探测异常' }, at: now() }))
        .finally(() => inFlight.delete(key));
    }
    return {
      ok: false,
      probed: false,
      unavailable: true,
      detail: `首次探测进行中（${cell.binary}/${cell.mode}/${cell.proxy} → ${origin}）：本次按未探测处理，后续建 run 会用缓存结论`,
    };
  };
}

/**
 * 后台刷新一次真探测：起 headless chromium（direct 档用 Chromium 官方的 --proxy-server=direct:// 真直连）
 * → goto 目标 origin。
 *
 * t38 根因记录（评审请勿再改回 proxy 选项）：direct 档原先写 `proxy: { server: 'direct://' }`，
 * Playwright 会把它当成一个**真实的代理地址**，page.goto 直接报 net::ERR_PROXY_CONNECTION_FAILED；
 * 实测（真 chromium + 本地 http origin）：不传 proxy = OK、proxy:{server:'direct://'} = ERR_PROXY_CONNECTION_FAILED、
 * args:['--proxy-server=direct://'] = OK。所以 direct 档改用 args 官方写法；system 档保持不传
 * （让 chromium 按系统代理设置走），两档才有「代理 vs 直连」的对照意义。
 */
async function refreshProbe(
  _key: string,
  cell: PreflightProbeCell,
  origin: string,
): Promise<BrowserProbeOutcome> {
  try {
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch({
      headless: cell.mode !== 'headed',
      // direct 档 = 真直连：Chromium 官方的绕代理写法（proxy 选项会把 direct:// 当代理地址，见上方根因记录）
      ...(cell.proxy === 'direct' ? { args: ['--proxy-server=direct://'] } : {}),
    });
    try {
      const page = await browser.newPage();
      await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: PREFLIGHT_BROWSER_TIMEOUT_MS });
      return { ok: true, probed: true, detail: `${cell.proxy} 档可达 ${origin}` };
    } finally {
      await browser.close().catch(() => undefined);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 起不来（没装浏览器）与「连不上目标」要分开：前者 unavailable（不误杀），后者才是通道红灯
    const launchFailure = /Executable doesn't exist|Cannot find module|Failed to launch|browserType\.launch/i.test(message);
    if (launchFailure) {
      return { ok: false, probed: false, unavailable: true, detail: `浏览器不可用：${message.slice(0, 300)}` };
    }
    return { ok: false, probed: true, detail: `${cell.proxy} 档连不上 ${origin}：${message.slice(0, 300)}` };
  }
}

/** 单次探测超时（毫秒）：预检不许把建 run 拖成分钟级 */
export const PREFLIGHT_BROWSER_TIMEOUT_MS = 8000;

/**
 * 跑一次预检（唯一入口，同步）。
 * verdict = 任一腿 fail 即 fail；warn/skip 不影响 verdict（未探测 ≠ 红灯）。
 */
export function runPreflight(input: PreflightInput): Preflight {
  // 检查根三档解析（显式传入的 repoRoot 与 configuredRoot 同义 = config 档）
  const explicitRoot = typeof input.repoRoot === 'string' && input.repoRoot !== '' ? input.repoRoot : undefined;
  const resolved = resolvePreflightRoot({
    configuredRoot: explicitRoot ?? input.configuredRoot ?? null,
    env: input.env,
    autoRoot: input.autoRoot,
  });
  const excludePaths = [...(input.excludePaths ?? []), ...exclusionFor(resolved.rootPath, input.dataDir)];
  const repo = checkRepo(
    resolved.rootPath,
    input.requiredFiles ?? PREFLIGHT_DEFAULT_REQUIRED_FILES,
    excludePaths,
  );
  const deps = checkDeps(input.depsRoot ?? resolved.rootPath);
  const proxyMode: PreflightProxyMode = input.proxyMode ?? 'system';
  // proxyMode=direct：只探 direct 档（这就是「探测参数被 proxyMode 消费」）；
  // system：两档都探，形成对比（案例 B 的对照就来自这里）
  const defaultCells: readonly PreflightProbeCell[] =
    proxyMode === 'direct'
      ? PREFLIGHT_DEFAULT_BROWSER_CELLS.filter((cell) => cell.proxy === 'direct')
      : PREFLIGHT_DEFAULT_BROWSER_CELLS;
  const probe = input.browserProbe ?? (input.browserProbeEnabled === false ? null : createPreflightBrowserProbe());
  const browser = checkBrowser(input.browserCells ?? defaultCells, probe, {
    ...(input.targetOrigin === undefined ? {} : { targetOrigin: input.targetOrigin }),
    proxyMode,
  });
  const auth = checkAuth(input.auth ?? null);
  const dataset = checkDataset(input.dataset ?? null);
  // 非 auto 档必须显式告警：扫的是「别人指定的目录」，不是按仓库自动定位的那个
  const rootHints: PreflightFixHint[] =
    resolved.rootSource === 'auto'
      ? []
      : [
          {
            leg: 'repo',
            message: `检查根来自${resolved.rootSource === 'config' ? '显式配置（RunServiceConfig.repoRoot）' : `环境变量 ${PREFLIGHT_ROOT_ENV}`}（${resolved.rootPath}）：本次 repo/deps 扫的是这个目录，而不是按仓库自动定位的那个；若它不是你预期检查的检出目录，请去掉该配置改用自动探测`,
          },
        ];
  const fixHints = [...repo.hints, ...rootHints, ...deps.hints, ...browser.hints, ...auth.hints, ...dataset.hints];
  const verdict = [repo.value.status, deps.value.status, browser.value.status, auth.value.leg, dataset.value.status].includes(
    'fail',
  )
    ? 'fail'
    : 'pass';
  const preflight: Preflight = {
    mode: input.mode,
    // 来源与路径一律留痕（旧数据没有这两个字段也能读，schema 侧是可选的）
    rootSource: resolved.rootSource,
    rootPath: resolved.rootPath,
    repo: repo.value,
    deps: deps.value,
    browser: browser.value,
    auth: auth.value,
    dataset: dataset.value,
    verdict,
    fixHints,
    checkedAt: (input.now ?? (() => new Date().toISOString()))(),
  };
  // 非 auto 来源写审计（预检本身不碰 DB：由调用方注入回调）
  if (resolved.rootSource !== 'auto' && input.audit !== undefined) {
    input.audit({
      rootSource: resolved.rootSource,
      rootPath: resolved.rootPath,
      mode: input.mode,
      verdict,
    });
  }
  return preflight;
}

/** 红灯的腿名清单（进 422 文案与审计，便于一眼看出「哪几条红了」） */
export function failingPreflightLegs(preflight: Preflight): Array<'repo' | 'deps' | 'browser' | 'auth' | 'dataset'> {
  const legs: Array<'repo' | 'deps' | 'browser' | 'auth' | 'dataset'> = [];
  if (preflight.repo.status === 'fail') legs.push('repo');
  if (preflight.deps.status === 'fail') legs.push('deps');
  if (preflight.browser.status === 'fail') legs.push('browser');
  if (preflight.auth.leg === 'fail') legs.push('auth');
  if (preflight.dataset.status === 'fail') legs.push('dataset');
  return legs;
}
