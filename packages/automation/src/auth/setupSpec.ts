/**
 * 登录配方（一个用例）→ 官方 setup 文件源码（auth.setup.ts）。
 *
 * 纪律：
 * - 复用 compiler/specCompiler 的步骤发射（单一事实来源），不在此复制 Playwright 代码生成；
 * - 登录配方必须单次执行（steps 模式）；**允许绑定数据集，但必须恰好 1 行 enabled**（0 行或多行 → 拒绝，
 *   否则 setup 会跑 N 次，P0 §4.2 的 N 次登录问题）；1 行时 {{列}} 用该行渲染，凭据不落字面量。
 * - 存档写入用官方 context.storageState({path,indexedDB})，indexedDB 由抓取通道能力夹紧。
 */

import { compileCaseSnapshot } from '../compiler/specCompiler.ts';
import type { CaseSnapshot } from '../types.ts';

export const AUTH_SETUP_FILE_NAME = 'auth.setup.ts';

export interface BuildAuthSetupSpecOptions {
  /** 存档输出绝对路径（写进 auth.setup.ts） */
  statePath: string;
  /** 是否同时保存 IndexedDB（cdp 抓取可 true；state 模式下无意义，默认 false） */
  indexedDB?: boolean;
  /** v5：sessionStorage 侧路种子（sidecar）输出绝对路径；缺省 = 不采集（输出与今天逐字节一致） */
  sessionStoragePath?: string;
  /** v5：采集白名单（= system.domains 的 host 模式）；缺省/空 = 不过滤 */
  allowedDomains?: string[];
}

export interface AuthSetupSpecResult {
  ok: boolean;
  source: string | null;
  error: string | null;
}

export function isAuthSetupFileName(fileName: string): boolean {
  return fileName === AUTH_SETUP_FILE_NAME;
}

/** 登录配方 → auth.setup.ts 源码（失败时 error 为中文原因） */
export async function buildAuthSetupSpec(
  snapshot: CaseSnapshot,
  options: BuildAuthSetupSpecOptions,
): Promise<AuthSetupSpecResult> {
  if (snapshot.mode === 'code') {
    return { ok: false, source: null, error: '登录配方用例必须是 steps 模式（code 模式无法注入保存登录态）' };
  }
  const rows = Array.isArray(snapshot.rows) ? snapshot.rows : [];
  // v4 R6a（裁决 a）：允许一行数据集承载凭据；0 行或多行都会让 setup 重复登录或无法渲染变量
  if (rows.length > 1) {
    return { ok: false, source: null, error: '登录配方需恰好一行凭据：当前数据集有 ' + String(rows.length) + ' 行' };
  }
  if (options.statePath.trim() === '') {
    return { ok: false, source: null, error: '存档输出路径不能为空' };
  }
  const compiled = await compileCaseSnapshot(snapshot, {
    authSetup: {
      statePath: options.statePath,
      indexedDB: options.indexedDB === true,
      ...(options.sessionStoragePath === undefined ? {} : { sessionStoragePath: options.sessionStoragePath }),
      ...(options.allowedDomains === undefined ? {} : { allowedDomains: options.allowedDomains }),
    },
  });
  if (!compiled.ok || compiled.specSource === null) {
    return { ok: false, source: null, error: compiled.errors[0]?.message ?? '登录配方编译失败' };
  }
  return { ok: true, source: compiled.specSource, error: null };
}
