/**
 * 定位预检结果缓存（t13）。
 *
 * 键 = (systemId + 目标 URL + steps 指纹)：三者任一变化都必须重新探测 ——
 * 换系统/换页面/改步骤后沿用旧结论，正是「拿过期证据拦运行」的老问题。
 *
 * 只缓存「真的测到了」的结果（outcome.probed > 0）：把一次浏览器起不来缓存 10 分钟，
 * 等于把环境故障固化成「预检通过」。TTL 缺省 10 分钟（plan §4.1 的时延预算）。
 */

import type { ValidateDiagnostic } from '@pw-auto/contracts';
import { sha256Hex } from '../utils.ts';

export const RESOLVE_CACHE_TTL_MS = 10 * 60 * 1000;
export const RESOLVE_CACHE_MAX_ENTRIES = 200;

export interface ResolveCacheKeyInput {
  /** 用例归属的被测系统（null = 未归属） */
  systemId: string | null;
  /** 目标页面 URL（首个 goto；null = 用例没有 goto） */
  url: string | null;
  /** steps 指纹（步骤一改即失效） */
  stepsHash: string;
}

/** 与 ResolveCheckOutcome 同形（probed 恒 > 0，否则不会被缓存） */
export interface CachedResolveResult {
  diagnostics: ValidateDiagnostic[];
  warnings: { code: string; message: string }[];
  probed: number;
}

interface Entry {
  value: CachedResolveResult;
  expiresAt: number;
}

export interface ResolveCheckCacheOptions {
  /** 存活时间（毫秒）；0 = 立即过期（等价关闭缓存，用于测试/压测） */
  ttlMs?: number;
  /** 时钟注入（单测可用假时钟，避免 sleep） */
  now?: () => number;
  /** 条目上限（超出淘汰最早写入的，防内存无界） */
  maxEntries?: number;
}

export class ResolveCheckCache {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly entries = new Map<string, Entry>();

  constructor(options: ResolveCheckCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? RESOLVE_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.maxEntries = options.maxEntries ?? RESOLVE_CACHE_MAX_ENTRIES;
  }

  keyOf(input: ResolveCacheKeyInput): string {
    return sha256Hex(JSON.stringify([input.systemId ?? '', input.url ?? '', input.stepsHash]));
  }

  /** 命中返回深拷贝（调用方改不动缓存里的对象）；过期即删并返回 null */
  get(key: string): CachedResolveResult | null {
    const entry = this.entries.get(key);
    if (entry === undefined) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    return JSON.parse(JSON.stringify(entry.value)) as CachedResolveResult;
  }

  set(key: string, value: CachedResolveResult): void {
    if (this.ttlMs <= 0) return;
    this.entries.delete(key);
    this.entries.set(key, { value: JSON.parse(JSON.stringify(value)) as CachedResolveResult, expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      this.entries.delete(oldest.value);
    }
  }

  size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}
