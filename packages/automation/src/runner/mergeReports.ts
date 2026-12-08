/**
 * 分片 blob 汇总（plan §4.6）：调官方 `merge-reports` 把各分片 blob 合并成统一 HTML。
 *
 * 官方依据（@playwright/test 1.65 实测，repair-round-2 复核）：
 * - `merge-reports` **只接受 1 个目录参数**：传两个目录直接 `error: too many arguments for
 *   'merge-reports'. Expected 1 argument but got 2`（exit 1）。所以合并前必须先把各分片的
 *   *.zip 汇总到一个临时目录（优先硬链接、跨卷退回复制），再用该单目录调用；
 *   分片原始产物一个字节都不动（只读）。
 * - 传 `--reporter=html` 会**覆盖** config 里的 reporter，outputFolder/open 随之丢失，
 *   所以本模块只用 --config 传 ['html', { outputFolder, open: 'never' }]（并额外禁掉自动打开）。
 *
 * 口径（与 plan §4.6 一致）：
 * - 只合并「存在且含 blob zip」的目录；缺失目录不算硬失败，但结果标 partial —— 某分片崩了，
 *   仍应把成功的那几份合并出来；
 * - 合并失败/缺分片**绝不改判 run 状态**，也**绝不动各分片自己的 json**（分片报告才是唯一结果来源）；
 * - 输出目录固定 `<workspaceDir>/merged-report`（产物侧按 kind=merged-html-report 识别）；
 * - merge config 写系统临时目录、用完即删 —— 不往工作区塞配置文件冒充产物。
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { runProcess, type ProcessRegistry, type ProcessRunResult } from '../process/process-tree.ts';
import { resolvePlaywrightCli } from '../playwrightCli.ts';
import type { ResolvedEngineRunOptions } from '../types.ts';

/** 合并后的 HTML 报告目录名（相对 workspaceDir；artifacts 侧按此约定兜底识别）。 */
export const MERGED_REPORT_DIR_NAME = 'merged-report';

/**
 * 是否该做分片合并：分片（shard.total > 1）且 blob reporter 没被显式关掉。
 * 单项目 run 一律 false —— 产物清单必须与 P0 逐项一致，不能凭空多出 merged-report/。
 */
export function shouldMergeReports(options: Pick<ResolvedEngineRunOptions, 'shard' | 'blobReport'>): boolean {
  if (options.shard === null || options.shard.total <= 1) return false;
  return options.blobReport !== false;
}

/** 待合并的 blob 目录：本 run 自己的先，再接调用方给的其它分片（去重、保持顺序）。 */
export function resolveBlobDirs(workspaceDir: string, extraDirs: readonly string[]): string[] {
  const dirs = [path.join(path.resolve(workspaceDir), 'blob-report'), ...extraDirs];
  const seen = new Set<string>();
  const output: string[] = [];
  for (const dir of dirs) {
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(dir);
  }
  return output;
}

export interface BlobScan {
  /** 含 blob zip 的目录（保持入参顺序） */
  usable: string[];
  /** 不存在或不含 blob zip 的目录（= 该分片没产出可合并的 blob） */
  missing: string[];
  /** 找到的 blob zip 总数（正常每个分片目录恰好 1 个） */
  blobCount: number;
}

async function listBlobZips(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.zip'))
      .map((entry) => path.join(dir, entry.name))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** 扫描 blob 目录：usable / missing / 总数（不读文件内容，只看有没有 blob zip）。 */
export async function scanBlobDirs(dirs: readonly string[]): Promise<BlobScan> {
  const usable: string[] = [];
  const missing: string[] = [];
  let blobCount = 0;
  for (const dir of dirs) {
    const zips = await listBlobZips(dir);
    if (zips.length === 0) {
      missing.push(dir);
      continue;
    }
    usable.push(dir);
    blobCount += zips.length;
  }
  return { usable, missing, blobCount };
}

export interface MergeReportsInput {
  /** 本次 run 的工作区（merged-report 固定落在这里） */
  workspaceDir: string;
  /** 官方 CLI 入口（@playwright/test/cli.js） */
  cliPath: string;
  /** 待合并的 blob 目录（绝对路径；由 resolveBlobDirs 组装） */
  blobDirs: readonly string[];
  /** 合并自身的硬超时（受 run 级剩余预算约束） */
  timeoutMs: number;
  label: string;
  registry?: ProcessRegistry;
  signal?: AbortSignal;
}

export interface MergeReportsResult {
  /** skipped = 没有可合并的 blob（不算失败）；merged = 产出了统一 HTML；failed = 合并本身失败 */
  status: 'skipped' | 'merged' | 'failed';
  /** 是否只合并了部分分片（缺 blob 或合并失败）—— 对应 EngineRunResult.mergedPartial */
  partial: boolean;
  /** partial 的原因（不 partial 时为 null） */
  partialReason: string | null;
  /** 合并输出目录（绝对路径；未产出时为 null） */
  reportDir: string | null;
  /** reportDir 下的文件数（status=merged 时 >= 1） */
  files: number;
  /** 实际送进 merge-reports 的 blob zip 数（stage 之后的真实份数） */
  blobCount: number;
  /** 参与合并的源分片目录（保持入参顺序；用于诊断/追溯） */
  sourceDirs: string[];
  /** 官方 argv 全量（不含 node 可执行文件；便于诊断） */
  command: string[];
  exitCode: number | null;
  warnings: string[];
}

/** 可注入的进程执行器（单测替换用；签名与 runProcess 一致）。 */
export type MergeReportsRunner = (
  executable: string,
  argv: string[],
  options: Parameters<typeof runProcess>[2],
) => Promise<ProcessRunResult>;

/**
 * 官方 argv：['<cli.js>', 'merge-reports', '--config', <cfg>, <blobDir>]。
 *
 * 只有**一个**目录参数是官方硬约束（多目录 = 直接报错退出），所以这里刻意收成单值签名：
 * 想合并多分片必须先 stageBlobZips() 汇总成一个临时目录，从类型上堵住「传一串目录」的老错。
 */
export function buildMergeReportsArgs(input: {
  cliPath: string;
  configPath: string;
  blobDir: string;
}): string[] {
  return [input.cliPath, 'merge-reports', '--config', input.configPath, input.blobDir];
}

export interface StagedBlobs {
  /** 汇总目录（系统临时目录下的 mkdtemp） */
  stagingDir: string;
  /** 成功汇总的 zip 数 */
  stagedCount: number;
  /** 汇总失败的源文件（硬链接与复制都失败时记录，不静默丢） */
  failures: string[];
}

/**
 * 把各分片目录的 *.zip 汇总到一个临时目录（优先硬链接，跨卷/权限不允许时复制）。
 *
 * 只读源目录：分片自己的 blob 与 json 一律不动 —— 合并失败时它们仍是唯一结果来源。
 * 目标文件名加序号前缀，避免不同目录里同名 report-1.zip 互相覆盖。
 */
export async function stageBlobZips(dirs: readonly string[]): Promise<StagedBlobs> {
  const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-auto-merge-blobs-'));
  const failures: string[] = [];
  let stagedCount = 0;
  for (const dir of dirs) {
    for (const zip of await listBlobZips(dir)) {
      const name = String(stagedCount + 1).padStart(2, '0') + '-' + path.basename(zip);
      const target = path.join(stagingDir, name);
      try {
        await fs.link(zip, target);
        stagedCount += 1;
        continue;
      } catch {
        // 硬链接失败（跨卷、FAT、权限）→ 退回复制
      }
      try {
        await fs.copyFile(zip, target);
        stagedCount += 1;
      } catch (error) {
        failures.push(zip + '（' + (error as Error).message + '）');
      }
    }
  }
  return { stagingDir, stagedCount, failures };
}

function clip(text: string, maxLength = 400): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length <= maxLength ? singleLine : singleLine.slice(0, maxLength) + '…';
}

async function countFiles(rootDir: string): Promise<number> {
  let total = 0;
  const stack: string[] = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const absolutePath = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(absolutePath);
        continue;
      }
      if (entry.isFile()) total += 1;
    }
  }
  return total;
}

async function fileExists(absolutePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(absolutePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

/** 合并内核的输入：reportDir 由调用方给定（批模式 = <workspace>/merged-report，显式入口 = 调用方 outDir）。 */
interface MergeCoreInput {
  readonly blobDirs: readonly string[];
  /** 合并输出目录（绝对路径） */
  readonly reportDir: string;
  /**
   * 该输出目录是否由本框架管理（R2）：只有 true 才允许对**非空**目录做递归重建/删除。
   * 批模式恒为 true（<workspace>/merged-report 是本框架写的）；显式入口只在
   * 「自己 mkdtemp 出来的临时目录」或「按框架约定命名为 merged-report」时为 true，
   * 其余调用方给的 outDir 一律 false —— 空目录/不存在仍可用，非空则拒绝删除。
   */
  readonly ownsReportDir: boolean;
  readonly cliPath: string;
  readonly timeoutMs: number;
  readonly label: string;
  readonly registry?: ProcessRegistry;
  readonly signal?: AbortSignal;
}

/** 合并内核结论（批模式与显式入口共用；不含 reportDir 归属判断）。 */
interface MergeCoreOutcome {
  status: 'skipped' | 'merged' | 'failed';
  partial: boolean;
  partialReason: string | null;
  files: number;
  blobCount: number;
  sourceDirs: string[];
  command: string[];
  exitCode: number | null;
  warnings: string[];
}

/**
 * R2 护栏：判断能否对 reportDir 做「删掉重建」。
 *
 * 允许的三种情况：目录不存在 / 目录为空 / 目录归本框架所有（ownsDir）。
 * 其它情况（非空且非本框架管理）一律拒绝 —— 绝不因为要给合并腾地方就 rm -rf 用户目录。
 */
async function canResetReportDir(
  dir: string,
  ownsDir: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return { ok: true }; // 不存在：创建即可
  }
  if (entries.length === 0) return { ok: true }; // 空目录：没有可毁的内容
  if (ownsDir) return { ok: true }; // 本框架管理（<ws>/merged-report 或自己 mkdtemp 的目录）
  return {
    ok: false,
    reason:
      '拒绝递归删除非空且非本框架管理的目录：' +
      dir +
      '（调用方给 outDir 时，目录必须不存在、为空，或按框架约定命名为 ' +
      MERGED_REPORT_DIR_NAME +
      '；本框架不会删用户目录）',
  };
}

/**
 * 合并内核：扫描 → 汇总到单一临时目录 → 官方 merge-reports → 结论。
 *
 * 不抛可预期异常：缺 blob / 汇总失败 / CLI 失败 / 超时 一律落成 status+partial+warnings。
 * 批模式（mergeBlobReports）与显式入口（mergeShardBlobDirs）共用这一份逻辑，避免两套口径漂移。
 */
async function runMergeCore(input: MergeCoreInput, run: MergeReportsRunner): Promise<MergeCoreOutcome> {
  const warnings: string[] = [];
  const reportDir = input.reportDir;
  const scan = await scanBlobDirs(input.blobDirs);

  if (scan.usable.length === 0) {
    const reason =
      scan.missing.length === 0 ? null : '未找到任何可合并的 blob（缺失：' + scan.missing.join('、') + '）';
    if (reason !== null) warnings.push('分片合并跳过：' + reason);
    // R3：没有合并成功时，本框架管理的输出目录必须清掉 —— 否则残留的 index.html 会被产物索引
    // 按 merged-report/ 约定登记成 merged-html-report，而结果里根本没有该字段（假产物）。
    if (input.ownsReportDir) await fs.rm(reportDir, { recursive: true, force: true }).catch(() => undefined);
    return {
      status: 'skipped',
      // 一个 blob 都没有 = 合并不完整（正常情况下每个分片都应产出 blob），标 partial 让上层可辨。
      partial: reason !== null,
      partialReason: reason,
      files: 0,
      blobCount: 0,
      sourceDirs: [...scan.usable],
      command: [],
      exitCode: null,
      warnings,
    };
  }

  const partialFromScan = scan.missing.length > 0;
  const partialReason = partialFromScan
    ? '部分分片缺 blob（缺失：' +
      scan.missing.join('、') +
      '），只合并了 ' +
      String(scan.usable.length) +
      ' 个目录的 ' +
      String(scan.blobCount) +
      ' 份 blob'
    : null;
  if (partialReason !== null) warnings.push('分片合并不完整：' + partialReason);

  // R2：重建前先过归属护栏 —— 非空且非本框架管理的目录一律拒绝，绝不 rm -rf 用户目录。
  const reset = await canResetReportDir(reportDir, input.ownsReportDir);
  if (!reset.ok) {
    warnings.push(reset.reason);
    return {
      status: 'failed',
      partial: true,
      partialReason: reset.reason,
      files: 0,
      blobCount: 0,
      sourceDirs: [...scan.usable],
      command: [],
      exitCode: null,
      warnings,
    };
  }
  // 合并产物必须是「本次」的：不能把上次残留当成这次的结果（仅在上面的护栏允许范围内重建）。
  await fs.rm(reportDir, { recursive: true, force: true });

  // 官方只吃一个目录参数 → 先把各分片的 *.zip 汇总到临时目录（分片原始产物只读、一个字节都不动）。
  const sourceDirs = [...scan.usable];
  const staged = await stageBlobZips(sourceDirs);
  if (staged.stagedCount === 0) {
    await fs.rm(staged.stagingDir, { recursive: true, force: true });
    const reason = '无法把分片 blob 汇总到临时目录（硬链接与复制均失败）：' + staged.failures.join('；');
    warnings.push(reason);
    return {
      status: 'failed',
      partial: true,
      partialReason: reason,
      files: 0,
      blobCount: 0,
      sourceDirs,
      command: [],
      exitCode: null,
      warnings,
    };
  }
  if (staged.failures.length > 0) {
    warnings.push('部分 blob 汇总失败（未参与合并）：' + staged.failures.join('；'));
  }
  // 汇总失败也是「合并不完整」，与缺分片同一口径标 partial。
  const stagedIncomplete = staged.failures.length > 0;
  const finalPartial = partialFromScan || stagedIncomplete;
  const finalPartialReason =
    [partialReason, stagedIncomplete ? '部分 blob 汇总失败（' + staged.failures.join('；') + '）' : null]
      .filter((item): item is string => item !== null)
      .join('；') || null;

  const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pw-auto-merge-'));
  const configPath = path.join(configDir, 'merge-reports.config.ts');
  const configSource = [
    '// generated by pw-auto-framework; do not edit.',
    'export default {',
    "  reporter: [['html', { outputFolder: " + JSON.stringify(reportDir) + ", open: 'never' }]],",
    '};',
    '',
  ].join('\n');
  await fs.writeFile(configPath, configSource, 'utf8');
  const command = buildMergeReportsArgs({
    cliPath: input.cliPath,
    configPath,
    blobDir: staged.stagingDir,
  });

  let result: ProcessRunResult | null = null;
  let thrown: string | null = null;
  try {
    // command[0] 就是 @playwright/test/cli.js 本身（JS 入口），所以 argv 直接用 command，不再 slice。
    result = await run(process.execPath, command, {
      cwd: configDir,
      timeoutMs: input.timeoutMs,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.registry === undefined ? {} : { registry: input.registry }),
      label: input.label,
      maxBufferBytes: 2 * 1024 * 1024,
      // 官方 html reporter 默认可能自动打开报告；合并是后台动作，绝不允许弹浏览器。
      env: { ...process.env, PW_TEST_HTML_REPORT_OPEN: 'never' },
    });
  } catch (error) {
    thrown = '官方 merge-reports 调用抛错：' + (error as Error).message;
  } finally {
    await fs.rm(configDir, { recursive: true, force: true });
    // 汇总目录只服务于本次合并，跑完即删（工作区里不留临时 blob 拷贝）。
    await fs.rm(staged.stagingDir, { recursive: true, force: true });
  }

  const failed = async (reason: string): Promise<MergeCoreOutcome> => {
    warnings.push(reason);
    // R3：失败分支一律清掉本次（可能只写了一半的）输出目录 —— 不留会被误登记为
    // merged-html-report 的 index.html；各分片自己的 blob/json 不受影响。
    // 走到这里说明 canResetReportDir 已放行（自有 / 空 / 不存在），删除只作用于本次产物。
    await fs.rm(reportDir, { recursive: true, force: true }).catch(() => undefined);
    return {
      status: 'failed',
      partial: true,
      partialReason: reason,
      files: 0,
      blobCount: staged.stagedCount,
      sourceDirs,
      command,
      exitCode: result?.exitCode ?? null,
      warnings,
    };
  };

  if (thrown !== null) return failed(thrown);
  if (result === null) return failed('官方 merge-reports 未执行（原因未知）');
  if (result.spawnError !== null) return failed('官方 merge-reports 启动失败：' + clip(result.spawnError));
  if (result.aborted) return failed('分片合并被取消（各分片 blob/json 原样保留）');
  if (result.timedOut) return failed('分片合并超时（' + String(input.timeoutMs) + 'ms）');
  if (result.exitCode !== 0) {
    const detail = (result.stderr.trim() === '' ? result.stdout : result.stderr).trim();
    return failed(
      '官方 merge-reports 退出码 ' + String(result.exitCode) + (detail === '' ? '' : '：' + clip(detail)),
    );
  }

  const files = await countFiles(reportDir);
  if (!(await fileExists(path.join(reportDir, 'index.html')))) {
    return failed('官方 merge-reports 退出码 0 但未产出 index.html（' + reportDir + '）');
  }
  return {
    status: 'merged',
    partial: finalPartial,
    partialReason: finalPartialReason,
    files,
    blobCount: staged.stagedCount,
    sourceDirs,
    command,
    exitCode: result.exitCode,
    warnings,
  };
}

/**
 * 合并分片 blob → <workspaceDir>/merged-report（引擎内部批模式）。
 * 不抛异常：任何可预期失败都变成 status='failed' + partial=true + warnings（run 状态不受影响）。
 */
export async function mergeBlobReports(
  input: MergeReportsInput,
  run: MergeReportsRunner = runProcess,
): Promise<MergeReportsResult> {
  const reportDir = path.join(path.resolve(input.workspaceDir), MERGED_REPORT_DIR_NAME);
  const core = await runMergeCore(
    {
      blobDirs: input.blobDirs,
      reportDir,
      // 批模式：<workspace>/merged-report 是本框架写的目录，允许非空重建（R2 护栏的 owns=true 分支）。
      ownsReportDir: true,
      cliPath: input.cliPath,
      timeoutMs: input.timeoutMs,
      label: input.label,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
      ...(input.registry === undefined ? {} : { registry: input.registry }),
    },
    run,
  );
  return {
    status: core.status,
    partial: core.partial,
    partialReason: core.partialReason,
    reportDir: core.status === 'merged' ? reportDir : null,
    files: core.files,
    blobCount: core.blobCount,
    sourceDirs: core.sourceDirs,
    command: core.command,
    exitCode: core.exitCode,
    warnings: core.warnings,
  };
}

/* ------------------------------------------------------------------ *
 * 显式入口（与执行模型无关）：api 层按分片切分后逐调用不再带官方 shard，
 * 引擎的 shouldMergeReports 就永不为真 —— 于是由调用方显式发起合并。
 * ------------------------------------------------------------------ */

/** mergeShardBlobDirs 的可选依赖（测试注入用；缺省走真实 CLI + 真实 runProcess）。 */
export interface MergeShardBlobDirsDeps {
  /** 官方 CLI 入口；缺省自动 resolvePlaywrightCli() */
  cliPath?: string;
  /** 合并硬超时，缺省 120s */
  timeoutMs?: number;
  label?: string;
  registry?: ProcessRegistry;
  signal?: AbortSignal;
  /** 注入的进程执行器（单测替代真实 CLI） */
  run?: MergeReportsRunner;
}

/** mergeShardBlobDirs 的结论：partial=true 表示「没合成/只合成一部分」，绝不代表 run 失败。 */
export interface MergeShardBlobDirsResult {
  status: 'merged' | 'failed' | 'skipped';
  /** 合并输出目录下的文件数（status='merged' 时 >= 1） */
  files: number;
  /** 合并不完整（空输入 / 缺 blob / CLI 失败 / 超时 / 未产出 index.html） */
  partial: boolean;
  warnings: string[];
  /** 输出目录；没产出合并结果时为 null（outDir 由调用方给时原样回传） */
  reportDir: string | null;
  /** 实际送进 merge-reports 的 blob zip 数 */
  blobCount: number;
  /** 参与合并的源分片目录（顺序同入参） */
  sourceDirs: string[];
  /** 官方 argv（诊断用；未执行时为空） */
  command: string[];
  exitCode: number | null;
}

/** 默认合并超时：合并只是读 blob 拼 HTML，不需要跑用例那么久。 */
const MERGE_SHARD_BLOB_DIRS_TIMEOUT_MS = 120_000;

/**
 * 显式合并若干「分片 blob 目录」（与官方 shard 无关的入口）。
 *
 * 用途：api 层把成员用例切分到多次引擎调用后，每次调用都不带 shard，引擎内部不会再合并；
 * 由 api 在全部调用结束后把各调用工作区的 blob-report 目录交过来，统一产出一份 HTML。
 *
 * 纪律：
 * - 只读入参目录（stageBlobZips 硬链接/复制到临时目录，原始 zip 逐字节不变）；
 * - 空 dirs / 坏输入 / CLI 解析失败 / CLI 失败 / 超时 / 未产出 index.html 一律只标 partial=true + warning，**绝不抛错**；
 * - outDir 缺省时在系统临时目录 mkdtemp 一份，并把路径放进返回值（调用方负责后续清理/读取）。
 */
export async function mergeShardBlobDirs(
  dirs: readonly string[],
  outDir?: string,
  deps: MergeShardBlobDirsDeps = {},
): Promise<MergeShardBlobDirsResult> {
  const warnings: string[] = [];
  const failedResult = (reason: string): MergeShardBlobDirsResult => {
    warnings.push(reason);
    return {
      status: 'failed',
      files: 0,
      partial: true,
      warnings,
      reportDir: null,
      blobCount: 0,
      sourceDirs: [],
      command: [],
      exitCode: null,
    };
  };

  // 坏输入（非数组 / 空数组 / 全空串）只标 partial，不抛。
  if (!Array.isArray(dirs)) {
    return failedResult('mergeShardBlobDirs：dirs 必须是字符串数组（已按 partial 处理，不抛错）');
  }
  const candidates: string[] = [];
  for (const dir of dirs) {
    if (typeof dir === 'string' && dir.trim() !== '') {
      candidates.push(dir);
    } else {
      warnings.push('mergeShardBlobDirs：忽略非法目录项 ' + JSON.stringify(dir));
    }
  }
  if (candidates.length === 0) {
    return failedResult('mergeShardBlobDirs：没有可合并的分片目录（已按 partial 处理，不抛错）');
  }

  const createdTempDir = outDir === undefined;
  let reportDir: string;
  try {
    reportDir =
      outDir === undefined
        ? await fs.mkdtemp(path.join(os.tmpdir(), 'pw-auto-merged-report-'))
        : path.resolve(outDir);
  } catch (error) {
    return failedResult('mergeShardBlobDirs：无法准备输出目录（' + (error as Error).message + '）');
  }

  try {
    let cliPath = deps.cliPath;
    if (cliPath === undefined) {
      try {
        cliPath = await resolvePlaywrightCli();
      } catch (error) {
        if (createdTempDir) await fs.rm(reportDir, { recursive: true, force: true });
        return failedResult(
          'mergeShardBlobDirs：无法解析官方 Playwright CLI（' + (error as Error).message + '），未执行合并',
        );
      }
    }
    // R2 归属：我们自己 mkdtemp 的目录，或调用方按框架约定命名的 merged-report 才算「本框架管理」；
    // 其它调用方给的 outDir 一律 false —— 非空时会被 canResetReportDir 拒绝，绝不删用户目录。
    const ownsReportDir = createdTempDir || path.basename(reportDir) === MERGED_REPORT_DIR_NAME;
    const core = await runMergeCore(
      {
        blobDirs: candidates,
        reportDir,
        ownsReportDir,
        cliPath,
        timeoutMs: deps.timeoutMs ?? MERGE_SHARD_BLOB_DIRS_TIMEOUT_MS,
        label: deps.label ?? 'merge-shard-blob-dirs',
        ...(deps.signal === undefined ? {} : { signal: deps.signal }),
        ...(deps.registry === undefined ? {} : { registry: deps.registry }),
      },
      deps.run ?? runProcess,
    );
    const merged = core.status === 'merged';
    if (!merged && createdTempDir) {
      // 内核已清理过一次；这里再兜一次（幂等）：调用方没给 outDir 时这个空目录是我们造的，不该留。
      await fs.rm(reportDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return {
      status: core.status,
      files: core.files,
      partial: core.partial,
      warnings: core.warnings,
      reportDir: merged ? reportDir : null,
      blobCount: core.blobCount,
      sourceDirs: core.sourceDirs,
      command: core.command,
      exitCode: core.exitCode,
    };
  } catch (error) {
    // 兜底：任何未预期异常也降级成 partial，绝不把合并异常甩给调用方（更不能改判 run 状态）。
    if (createdTempDir) await fs.rm(reportDir, { recursive: true, force: true }).catch(() => undefined);
    return failedResult('mergeShardBlobDirs：合并过程异常（已按 partial 处理，不抛错）：' + (error as Error).message);
  }
}
