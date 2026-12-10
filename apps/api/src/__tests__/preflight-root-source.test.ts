/**
 * P0-5 补口（t14）单测：检查根来源留痕 + 「没查过 ≠ 查过没问题」。
 *
 * 两条要关闭的静默通道：
 *  A) 检查根优先级 config > env > auto：前两档生效时扫的是**另一个目录**，预检仍可能报 pass；
 *     现在结果里必须带 rootSource/rootPath，非 auto 还要多一条中文 fixHint 并写审计。
 *  B) git 不可用 / 非工作树 / 超时时 ignoredSrc 记 [] 且该腿判 pass，等于「没查过」被当成「查过没问题」；
 *     现在该腿只能 warn，fixHint 写明「忽略检查未执行」与原因。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { preflightSchema } from '@pw-auto/contracts';
import {
  PREFLIGHT_ROOT_ENV,
  resolvePreflightRoot,
  runPreflight,
  type PreflightTraceEvent,
} from '../services/preflight.ts';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pw-preflight-root-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响断言
    }
  }
});

/** 健康仓库（必需文件 + 锁文件 + node_modules + git 工作树） */
function healthyRepo(): string {
  const root = tempDir();
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', private: true }));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  mkdirSync(join(root, 'node_modules'));
  execFileSync('git', ['-C', root, 'init'], { stdio: 'ignore' });
  return root;
}

describe('检查根三档来源（rootSource / rootPath）', () => {
  it('config 档：显式配置生效 → rootSource=config，带中文 fixHint 且写审计', () => {
    const root = healthyRepo();
    const events: PreflightTraceEvent[] = [];
    const result = runPreflight({ configuredRoot: root, mode: 'enforce', audit: (event) => events.push(event) });

    expect(result.rootSource).toBe('config');
    expect(result.rootPath).toBe(root);
    expect(result.fixHints.some((hint) => hint.message.includes('显式配置'))).toBe(true);
    // 非 auto 必写审计（谁把检查根指到了另一个目录）
    expect(events).toHaveLength(1);
    expect(events[0]?.rootSource).toBe('config');
    expect(events[0]?.rootPath).toBe(root);
    expect(preflightSchema.safeParse(result).success).toBe(true);
  });

  it('env 档：环境变量生效 → rootSource=env，fixHint 点名变量名且写审计', () => {
    const root = healthyRepo();
    const events: PreflightTraceEvent[] = [];
    const result = runPreflight({
      configuredRoot: null,
      env: { [PREFLIGHT_ROOT_ENV]: root } as NodeJS.ProcessEnv,
      mode: 'enforce',
      audit: (event) => events.push(event),
    });

    expect(result.rootSource).toBe('env');
    expect(result.rootPath).toBe(root);
    expect(result.fixHints.some((hint) => hint.message.includes(PREFLIGHT_ROOT_ENV))).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]?.rootSource).toBe('env');
  });

  it('auto 档：三档都没给 → rootSource=auto，不告警、不写审计', () => {
    const root = healthyRepo();
    const events: PreflightTraceEvent[] = [];
    const result = runPreflight({
      configuredRoot: null,
      env: {} as NodeJS.ProcessEnv,
      autoRoot: () => root,
      mode: 'enforce',
      audit: (event) => events.push(event),
    });

    expect(result.rootSource).toBe('auto');
    expect(result.rootPath).toBe(root);
    expect(result.fixHints.some((hint) => hint.message.includes('检查根来源') || hint.message.includes('显式配置'))).toBe(
      false,
    );
    expect(events).toHaveLength(0);
    expect(result.verdict).toBe('pass');
  });

  it('解析优先级：config > env > auto（三档都能生效，但必须能看出是哪一档）', () => {
    expect(resolvePreflightRoot({ configuredRoot: '/cfg', env: { [PREFLIGHT_ROOT_ENV]: '/env' }, autoRoot: () => '/auto' })).toEqual({ rootPath: '/cfg', rootSource: 'config' });
    expect(resolvePreflightRoot({ configuredRoot: null, env: { [PREFLIGHT_ROOT_ENV]: '/env' }, autoRoot: () => '/auto' })).toEqual({ rootPath: '/env', rootSource: 'env' });
    expect(resolvePreflightRoot({ configuredRoot: null, env: {} as NodeJS.ProcessEnv, autoRoot: () => '/auto' })).toEqual({ rootPath: '/auto', rootSource: 'auto' });
  });

  it('非 auto 档不改变红灯规则：仓库健康时 verdict 仍 pass（只多一条 warn 级提示）', () => {
    const viaEnv = runPreflight({
      configuredRoot: null,
      env: { [PREFLIGHT_ROOT_ENV]: healthyRepo() } as NodeJS.ProcessEnv,
      mode: 'enforce',
    });
    expect(viaEnv.verdict).toBe('pass');
    expect(viaEnv.repo.status).toBe('pass');
  });
});

describe('git 结论不可得时不得静默 pass', () => {
  it('非 git 工作树：repo 腿 warn + fixHint 写明未执行原因，且结果仍带 rootSource', () => {
    // 只有必需文件、没有 git：ignored-src 根本没查过
    const root = tempDir();
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n');
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export {};\n');

    const result = runPreflight({ mode: 'enforce', configuredRoot: null, env: {} as NodeJS.ProcessEnv, autoRoot: () => root });

    expect(result.rootSource).toBe('auto');
    expect(result.rootPath).toBe(root);
    // 核心断言：不得是 pass
    expect(result.repo.status).not.toBe('pass');
    expect(result.repo.status).toBe('warn');
    expect(result.repo.ignoredChecked).toBe(false);
    expect(result.repo.ignoredSrc).toEqual([]);
    expect(result.repo.ignoredSkippedReason).toContain('git');
    expect(result.fixHints.some((hint) => hint.message.includes('忽略检查未执行'))).toBe(true);
    expect(preflightSchema.safeParse(result).success).toBe(true);
  });

  it('检查根根本不存在：同样 warn 而不是 pass（并说明路径不存在）', () => {
    const missing = join(tempDir(), 'not-created');
    const result = runPreflight({ mode: 'warn', autoRoot: () => missing, configuredRoot: null, env: {} as NodeJS.ProcessEnv });
    expect(result.rootPath).toBe(missing);
    expect(result.repo.status).not.toBe('pass');
    expect(result.repo.ignoredChecked).toBe(false);
  });
});
