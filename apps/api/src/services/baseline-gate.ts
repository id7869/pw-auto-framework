/**
 * 快照基线更新门禁 + 基线文件盘点（docs/OPTIMIZATION_PLAN.md §4.4）。
 *
 * 口径：
 * - updateSnapshots 非 none 时必须显式确认（confirm），否则 428 CONFIRM_REQUIRED ——
 *   与全仓既有 confirm 语义一致（regression 基线归档、agents 脚手架）；
 * - 确认后才允许执行，并且必须在 audit_log 留痕 + 落 baseline-change 记录，
 *   防止「改基线蒙过缺陷」；
 * - 基线文件只用官方产物布局识别（*-snapshots/、__screenshots__/、__aria_snapshots__/），
 *   排除 test-results 下的 *-diff/-actual/-expected 差异图（那是诊断产物，不是基线）。
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { BaselineChangeKind, UpdateSnapshotMode } from '@pw-auto/contracts';
import { AppError } from '../errors.ts';

export interface SnapshotFile {
  /** 相对扫描根的正斜杠路径 */
  path: string;
  sha256: string;
  sizeBytes: number;
}

/** 官方基线目录命名（snapshotPathTemplate 默认布局 + 常见自定义约定） */
const SNAPSHOT_DIR_MARKERS = ['-snapshots', '__screenshots__', '__aria_snapshots__'] as const;
const SNAPSHOT_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.yml', '.yaml'] as const;
/** 官方差异产物后缀（这些是诊断产物，不是基线） */
const DIFF_SUFFIXES = ['-diff.png', '-actual.png', '-expected.png'] as const;
const SCAN_SKIP_DIRS = new Set(['node_modules', '.git', 'playwright-report', 'test-results', 'blob-report']);

/** 该相对路径是否是基线文件（供单测直接断言识别口径） */
export function isSnapshotPath(relPosix: string): boolean {
  const lower = relPosix.toLowerCase();
  if (DIFF_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return false;
  if (!SNAPSHOT_EXTENSIONS.some((ext) => lower.endsWith(ext))) return false;
  const segments = lower.split('/');
  const dirs = segments.slice(0, -1);
  if (dirs.some((dir) => SNAPSHOT_DIR_MARKERS.some((marker) => dir.endsWith(marker) || dir === marker))) return true;
  // 文件名里也可能带 -snapshots 前缀（如 a-snapshots/b.png 已覆盖；这里兜底 a-snapshots.png 形态）
  return false;
}

/**
 * 递归盘点目录下的基线文件（不跟随符号链接；深度上限 8）。
 * 注意：相对路径必须**带着祖先目录段**往下传（prefix），否则 `__screenshots__/a.png`
 * 在递归到子目录后会被当成 `a.png`，识别不出基线（实测踩过这个坑）。
 */
export function scanSnapshotFiles(rootDir: string): SnapshotFile[] {
  const out: SnapshotFile[] = [];
  const walk = (dir: string, prefix: string, depth: number): void => {
    if (depth > 8) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const absolute = join(dir, entry.name);
      const relPath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        if (SCAN_SKIP_DIRS.has(entry.name)) continue;
        walk(absolute, relPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!isSnapshotPath(relPath)) continue;
      try {
        const stat = statSync(absolute);
        out.push({ path: relPath, sha256: sha256Of(readFileSync(absolute)), sizeBytes: stat.size });
      } catch {
        // 读不到就跳过（不伪造摘要）
      }
    }
  };
  walk(rootDir, '', 0);
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function sha256Of(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export interface BaselineChange {
  path: string;
  change: BaselineChangeKind;
  sha256: string;
  sizeBytes: number;
}

/** 前后两次盘点 → 变更清单（新增/变更/删除） */
export function diffSnapshotFiles(before: readonly SnapshotFile[], after: readonly SnapshotFile[]): BaselineChange[] {
  const beforeMap = new Map(before.map((file) => [file.path, file]));
  const afterMap = new Map(after.map((file) => [file.path, file]));
  const changes: BaselineChange[] = [];
  for (const file of after) {
    const previous = beforeMap.get(file.path);
    if (previous === undefined) changes.push({ path: file.path, change: 'added', sha256: file.sha256, sizeBytes: file.sizeBytes });
    else if (previous.sha256 !== file.sha256) {
      changes.push({ path: file.path, change: 'updated', sha256: file.sha256, sizeBytes: file.sizeBytes });
    }
  }
  for (const file of before) {
    if (!afterMap.has(file.path)) changes.push({ path: file.path, change: 'removed', sha256: file.sha256, sizeBytes: file.sizeBytes });
  }
  return changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * 基线更新门禁（plan §4.4「关键」）：非 none 必须 confirm。
 * 未确认 → 428 CONFIRM_REQUIRED（与全仓 confirm 语义一致），且**不落库、不建工作区**
 * （调用点在 RunService.create 的最前面，早于建工作区/入队）。
 *
 * 口径修正（t7 评审 F2/F5）：**本函数只校验 confirm**，不校验「用例是否已 accept」。
 * 「只在 accept 之后允许」这条前置由既有 NL 门禁承担 —— RunService.create 里的
 * assertNlGate(target,'run', ...) 会在建 run 前拒绝 draft/generating/invalid 的用例（422 NL_NOT_GENERATED）；
 * 这里不重复判（避免两处口径各写一遍而漂移），也不放宽它的结论。
 */
export function assertSnapshotUpdateConfirmed(mode: UpdateSnapshotMode | undefined, confirm: boolean | undefined): void {
  if (mode === undefined || mode === 'none') return;
  if (confirm === true) return;
  throw new AppError(
    'CONFIRM_REQUIRED',
    `更新快照基线（updateSnapshots=${mode}）会写入/覆盖基线文件，请显式确认：{"confirm": true}`,
    [{ path: 'confirm', message: '更新基线必须显式确认' }],
  );
}

/** 非 none 时的运行级提示（写进 run.diagnostics.warnings，前端无需额外字段即可看见） */
export function snapshotUpdateWarning(mode: UpdateSnapshotMode | undefined): string | null {
  if (mode === undefined || mode === 'none') return null;
  return `本次运行带 updateSnapshots=${mode}：基线变更将落 audit_log 与 run_baseline_changes，请人工复核后再入库`;
}
