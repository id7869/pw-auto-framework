import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { redactAbsolutePaths } from './storageState.ts';

/**
 * v4 R7：setup 原始输出只落受控日志文件，且必须脱敏。
 * - 绝对路径 → …/文件名（redactAbsolutePaths：URL 不动）
 * - 凭据键值（password/token/cookie/… = 值）→ ***
 */
const CREDENTIAL_PATTERN = /(password|passwd|pwd|token|secret|cookie|authorization|api[-_]?key)\s*[:=]\s*[^\s,;"'}]+/gi;

/** 统一脱敏：绝对路径 → …/文件名（URL 不动）+ 凭据键值 → key=***（M2/R7 共用） */
export function redactSensitive(text: string): string {
  return redactAbsolutePaths(text).replace(CREDENTIAL_PATTERN, (_match, key: string) => key + '=***');
}

export function sanitizeSetupLog(text: string): string {
  return redactSensitive(text);
}

/** 写 <setupDir>/setup-output.log（失败不抛出：日志写不进不能影响失败归因） */
export async function writeSetupLog(setupDir: string, stdout: string, stderr: string): Promise<string | null> {
  const file = path.join(setupDir, 'setup-output.log');
  try {
    await mkdir(setupDir, { recursive: true });
    await writeFile(file, sanitizeSetupLog('=== stdout ===\n' + stdout + '\n=== stderr ===\n' + stderr), 'utf8');
    return file;
  } catch {
    return null;
  }
}
