/**
 * P1-3 预检服务单测（plan §5 N6）：五条腿逐条覆盖「通过 / 失败」，浏览器矩阵用**注入的假探针**，
 * 因此无浏览器环境下这些用例也必然绿。
 *
 * 真实事故对照（方案 §4）：
 *   A 仓库装配：.gitignore 裸规则把 packages/automation/src/agents 吞掉 → ignoredSrc 非空 → fail；
 *   B 环境通道：system 代理那格探测失败、direct 那格成功 → browser 腿 fail（靠注入探针模拟）。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { preflightSchema } from '@pw-auto/contracts';
import {
  PREFLIGHT_DEFAULT_BROWSER_CELLS,
  listIgnoredSourceFiles,
  runPreflight,
  type BrowserChannelProbe,
} from '../services/preflight.ts';

const dirs: string[] = [];

function tempDir(prefix = 'pw-preflight-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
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

/** 造一个「看起来正常」的仓库：必需文件 + 锁文件 + node_modules */
function healthyRepo(): string {
  const root = tempDir();
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', private: true }));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  mkdirSync(join(root, 'node_modules'));
  // 真正的 git 工作树：预检的「忽略检查」只有在工作树里才算真的查过（没查过只能 warn）
  execFileSync('git', ['-C', root, 'init'], { stdio: 'ignore' });
  return root;
}

describe('repo 腿：必需文件与 ignored-src（案例 A）', () => {
  it('必需文件齐、没有源码被 ignore → pass', () => {
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce' });
    expect(result.repo.status).toBe('pass');
    expect(result.repo.missingFiles).toEqual([]);
    expect(result.repo.ignoredSrc).toEqual([]);
    expect(result.verdict).toBe('pass');
  });

  it('必需文件缺失 → fail，并给出可执行修复指引', () => {
    const root = tempDir();
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n');
    const result = runPreflight({ repoRoot: root, mode: 'enforce', requiredFiles: ['package.json', 'pnpm-workspace.yaml'] });
    expect(result.repo.status).toBe('fail');
    expect(result.repo.missingFiles).toEqual(['package.json']);
    expect(result.verdict).toBe('fail');
    expect(result.fixHints.some((hint) => hint.leg === 'repo' && hint.message.includes('package.json'))).toBe(true);
    expect(preflightSchema.safeParse(result).success).toBe(true);
  });

  it('.gitignore 裸规则吞掉源码 → ignoredSrc 非空 → fail（案例 A 复现）', () => {
    const root = healthyRepo();
    execFileSync('git', ['-C', root, 'init'], { stdio: 'ignore' });
    writeFileSync(join(root, '.gitignore'), 'agents/\n');
    mkdirSync(join(root, 'packages', 'automation', 'src', 'agents'), { recursive: true });
    writeFileSync(join(root, 'packages', 'automation', 'src', 'agents', 'index.ts'), 'export const a = 1;\n');

    const ignored = listIgnoredSourceFiles(root);
    // git --directory 会把「整个被忽略的源码目录」折叠成一条（带尾斜杠），这正是案例 A 的形态
    expect(ignored.some((entry) => entry.startsWith('packages/automation/src/agents'))).toBe(true);

    const result = runPreflight({ repoRoot: root, mode: 'enforce' });
    expect(result.repo.status).toBe('fail');
    expect(result.repo.ignoredSrc.length).toBeGreaterThan(0);
    expect(result.fixHints.some((hint) => hint.message.includes('.gitignore'))).toBe(true);
  });

  it('产物目录里的被 ignore 文件不算源码（node_modules / 数据目录一律排除）', () => {
    const root = healthyRepo();
    execFileSync('git', ['-C', root, 'init'], { stdio: 'ignore' });
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n.data/\n');
    mkdirSync(join(root, 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
    mkdirSync(join(root, '.data', 'runs', 'r1'), { recursive: true });
    writeFileSync(join(root, '.data', 'runs', 'r1', 'spec.ts'), 'export {};\n');
    expect(listIgnoredSourceFiles(root)).toEqual([]);
  });

  it('不是 git 工作树时不做臆断，但也**不得静默 pass**：repo 腿判 warn 并写明「忽略检查未执行」', () => {
    // 只放必需文件，不做 git init：ignored-src 这一项根本没查过
    const root = tempDir();
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n');
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    mkdirSync(join(root, 'node_modules'));
    expect(listIgnoredSourceFiles(root)).toEqual([]);

    const result = runPreflight({ repoRoot: root, mode: 'enforce' });
    expect(result.repo.status).toBe('warn');
    expect(result.repo.ignoredChecked).toBe(false);
    expect(result.repo.ignoredSkippedReason).toBeTruthy();
    expect(result.fixHints.some((hint) => hint.message.includes('忽略检查未执行'))).toBe(true);
    // warn 不放宽既有红灯规则：本腿没有硬红灯，verdict 仍按其余腿判
    expect(result.verdict).toBe('pass');
  });
});

describe('deps 腿：装没装 + 锁文件', () => {
  it('node_modules + 锁文件 → pass', () => {
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce' });
    expect(result.deps).toEqual({ installed: true, lockfile: 'frozen', status: 'pass' });
  });

  it('没有 node_modules → fail（提示 pnpm install）', () => {
    const root = tempDir();
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n');
    const result = runPreflight({ repoRoot: root, mode: 'enforce' });
    expect(result.deps.installed).toBe(false);
    expect(result.deps.status).toBe('fail');
    expect(result.fixHints.some((hint) => hint.leg === 'deps' && hint.message.includes('pnpm install'))).toBe(true);
  });

  it('装了依赖但没有锁文件 → warn（能跑但版本不可复现）', () => {
    const root = tempDir();
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n');
    mkdirSync(join(root, 'node_modules'));
    const result = runPreflight({ repoRoot: root, mode: 'enforce' });
    expect(result.deps).toMatchObject({ installed: true, lockfile: 'missing', status: 'warn' });
    // warn 不影响 verdict
    expect(result.verdict).toBe('pass');
  });
});

describe('auth 腿', () => {
  it('null → skip（交给既有 AuthService，不双口径）', () => {
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', auth: null });
    expect(result.auth).toEqual({ systemId: null, status: 'skipped', leg: 'skip' });
  });

  it('ready → pass；expired/missing → fail', () => {
    const ready = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', auth: { systemId: 'sys_1', status: 'ready' } });
    expect(ready.auth).toEqual({ systemId: 'sys_1', status: 'ready', leg: 'pass' });

    const expired = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', auth: { systemId: 'sys_1', status: 'expired' } });
    expect(expired.auth.leg).toBe('fail');
    expect(expired.verdict).toBe('fail');
    expect(expired.fixHints.some((hint) => hint.leg === 'auth' && hint.message.includes('过期'))).toBe(true);

    const missing = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', auth: { systemId: 'sys_1', status: 'missing' } });
    expect(missing.auth.leg).toBe('fail');
    expect(missing.fixHints.some((hint) => hint.message.includes('authMode=none'))).toBe(true);
  });
});

describe('dataset 腿', () => {
  it('null → skip', () => {
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', dataset: null });
    expect(result.dataset).toEqual({ columnsOk: true, status: 'skip' });
  });

  it('columnsOk=true → pass；false → fail 并带出缺的列', () => {
    const ok = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', dataset: { columnsOk: true } });
    expect(ok.dataset).toEqual({ columnsOk: true, status: 'pass' });

    const bad = runPreflight({
      repoRoot: healthyRepo(),
      mode: 'enforce',
      dataset: { columnsOk: false, missingColumns: ['name', 'phone'] },
    });
    expect(bad.dataset.status).toBe('fail');
    expect(bad.dataset.missingColumns).toEqual(['name', 'phone']);
    expect(bad.fixHints.some((hint) => hint.leg === 'dataset' && hint.message.includes('name'))).toBe(true);
  });
});

describe('browser 腿：探针可注入（案例 B）', () => {
  it('默认不探测 → warn（不是红灯），verdict 仍 pass', () => {
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce' });
    expect(result.browser.status).toBe('warn');
    expect(result.browser.matrix).toHaveLength(PREFLIGHT_DEFAULT_BROWSER_CELLS.length);
    expect(result.browser.matrix.every((cell) => cell.probed === false)).toBe(true);
    expect(result.verdict).toBe('pass');
  });

  it('注入假探针：system 代理不可达、direct 可达 → browser 腿 fail（案例 B 的拦截）', () => {
    const probe: BrowserChannelProbe = (cell) =>
      cell.proxy === 'system' ? { ok: false, detail: 'ERR_CONNECTION_CLOSED' } : { ok: true };
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', browserProbe: probe });
    expect(result.browser.status).toBe('fail');
    expect(result.verdict).toBe('fail');
    expect(result.browser.matrix.find((cell) => cell.proxy === 'system')?.ok).toBe(false);
    expect(result.browser.matrix.find((cell) => cell.proxy === 'direct')?.ok).toBe(true);
    expect(result.fixHints.some((hint) => hint.leg === 'browser' && hint.message.includes('direct'))).toBe(true);
  });

  it('探针全部可达 → browser 腿 pass', () => {
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'enforce', browserProbe: () => ({ ok: true }) });
    expect(result.browser.status).toBe('pass');
    expect(result.verdict).toBe('pass');
  });

  it('探针报「未探测」（probed=false）即使 ok=false 也只算 warn', () => {
    const result = runPreflight({
      repoRoot: healthyRepo(),
      mode: 'enforce',
      browserProbe: () => ({ ok: false, probed: false }),
    });
    expect(result.browser.status).toBe('warn');
    expect(result.verdict).toBe('pass');
  });
});

describe('汇总口径', () => {
  it('任一腿 fail → verdict fail；fixHints 覆盖所有红灯腿', () => {
    const result = runPreflight({
      repoRoot: tempDir(),
      mode: 'enforce',
      requiredFiles: ['package.json'],
      auth: { systemId: 'sys_1', status: 'missing' },
      dataset: { columnsOk: false, missingColumns: ['x'] },
    });
    expect(result.verdict).toBe('fail');
    const legs = new Set(result.fixHints.map((hint) => hint.leg));
    expect(legs.has('repo')).toBe(true);
    expect(legs.has('deps')).toBe(true);
    expect(legs.has('auth')).toBe(true);
    expect(legs.has('dataset')).toBe(true);
  });

  it('结果可被契约 schema 校验，且 checkedAt 可注入（确定性）', () => {
    const now = () => '2026-01-01T00:00:00.000Z';
    const result = runPreflight({ repoRoot: healthyRepo(), mode: 'warn', now });
    expect(result.mode).toBe('warn');
    expect(result.checkedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(preflightSchema.safeParse(result).success).toBe(true);
  });
});
