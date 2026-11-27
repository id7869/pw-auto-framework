/**
 * v4 M8：setup 存档是**跨 run 共享**的（<dataDir>/auth-profiles/setup-<systemId>.json），
 * 且开跑前会先 rm 旧存档。两个 run 同时跑同一系统的 setup 会互相删文件/抢写。
 * 这里用**跨进程 lock 文件**串行化：'wx' 独占创建 + 超时 + finally 释放。
 *
 * 锁粒度：每个 systemId 一把锁（statePath 派生），进程内与跨进程都生效；
 * 不做跨机器分布式锁（本产品只承诺本机单实例）。
 */
import { closeSync, openSync, rmSync, statSync, writeSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError } from '../errors.ts';

export interface SetupLockOptions {
  /** 等锁总超时（毫秒），默认 120s；超时抛 AUTH_SETUP_FAILED */
  timeoutMs?: number;
  /** 重试间隔（毫秒），默认 50ms */
  intervalMs?: number;
}

export function setupLockPath(statePath: string): string {
  return statePath + '.lock';
}

/** 在 setup 锁内执行任务（成功/失败都释放锁文件） */
export async function withSetupLock<T>(
  statePath: string,
  task: () => Promise<T>,
  options: SetupLockOptions = {},
): Promise<T> {
  const lockPath = setupLockPath(statePath);
  // v4 M3：锁超时需 ≥ setup 自身超时（180s）的两倍余量，避免正常 setup 被误判为死锁
  const timeoutMs = options.timeoutMs ?? 300_000;
  const intervalMs = options.intervalMs ?? 50;
  const deadline = Date.now() + timeoutMs;
  let handle: number | null = null;
  while (handle === null) {
    try {
      handle = openSync(lockPath, 'wx');
      writeSync(handle, String(process.pid));
    } catch {
      // v4 M3：stale 检测——锁文件 mtime 超过 2×setup 超时视为残留（进程崩溃未释放），可直接抢占
      try {
        const age = Date.now() - statSync(lockPath).mtimeMs;
        if (age > Math.max(timeoutMs, 240_000) * 2) {
          rmSync(lockPath, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new AppError(
          'AUTH_SETUP_FAILED',
          '登录态预登录正被其他运行占用（setup 存档锁超时），请稍后重试或等当前运行结束',
        );
      }
      await delay(intervalMs);
    }
  }
  try {
    return await task();
  } finally {
    try {
      closeSync(handle);
    } catch {
      // 忽略
    }
    rmSync(lockPath, { force: true });
  }
}
