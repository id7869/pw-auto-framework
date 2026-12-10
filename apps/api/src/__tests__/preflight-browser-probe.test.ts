/**
 * P1-3 余项（t29）：预检 browser 腿真探针接线 + proxyMode。
 *
 * 三条验收场景：探针 fail → 腿 fail → 422 且不建 run；探针 unavailable → 只 warn 放行；
 * proxyMode=direct → fixHint 明确指向「绕代理」。真探针全程注入 fake，不启动浏览器。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';
import type { BrowserChannelProbe } from '../services/preflight.ts';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const dirs: string[] = [];
let api: TestApi | null = null;

/** 健康仓库（必需文件 + 锁文件 + node_modules + git 工作树）：让 repo/deps 腿保持绿，隔离 browser 腿 */
function healthyRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'pw-preflight-browser-'));
  dirs.push(root);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'demo', private: true }));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
  mkdirSync(join(root, 'node_modules'));
  execFileSync('git', ['-C', root, 'init'], { stdio: 'ignore' });
  return root;
}

beforeEach(() => {
  process.env['PW_PREFLIGHT_REPO_ROOT'] = healthyRepo();
});

afterEach(async () => {
  delete process.env['PW_PREFLIGHT_REPO_ROOT'];
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响断言
    }
  }
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

async function createCase(client: TestApi): Promise<string> {
  const response = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
    name: '通道环境用例',
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function waitTerminal(client: TestApi, runId: string): Promise<Record<string, any>> {
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return response.body.data;
}

describe('预检 browser 腿真探针（t29）', () => {
  it('注入探针 fail（通道连不上）→ browser 腿 fail → 422 且不建 run', async () => {
    const probe: BrowserChannelProbe = (cell) => ({
      ok: false,
      probed: true,
      detail: `${cell.proxy} 档连不上：ERR_CONNECTION_CLOSED`,
    });
    api = await startApi({ engine: createFakeEngine(), preflightBrowserProbe: probe });
    const caseId = await createCase(api);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    expect(response.status).toBe(422);
    expect(errorCodeOf(response)).toBe('PREFLIGHT_FAILED');
    const details = response.body.error.details ?? [];
    expect(details.some((item) => item.path === 'preflight.browser')).toBe(true);
    // 案例 B 的修复指引必须提到 direct 对照
    expect(details.find((item) => item.path === 'preflight.browser')?.message).toContain('direct');

    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toEqual([]);
  });

  it('注入探针 unavailable（没装浏览器）→ 只 warn、放行，不误判失败', async () => {
    const probe: BrowserChannelProbe = () => ({
      ok: false,
      probed: false,
      unavailable: true,
      detail: '浏览器不可用：Executable doesn\'t exist',
    });
    api = await startApi({ engine: createFakeEngine(), preflightBrowserProbe: probe });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect(created.status).toBe(202);

    const run = await waitTerminal(api, dataOf(created).id);
    expect(run.preflight.verdict).toBe('pass'); // 探测不可用不产生红灯
    expect(run.preflight.browser.status).toBe('warn');
    expect(run.preflight.browser.matrix.every((cell: { probed: boolean }) => cell.probed === false)).toBe(true);
    expect(run.preflight.fixHints.some((hint: { leg: string }) => hint.leg === 'browser')).toBe(true);
  });

  it('proxyMode=direct：只探 direct 档，fixHint 明确提示「绕代理」', async () => {
    const probed: string[] = [];
    const probe: BrowserChannelProbe = (cell) => {
      probed.push(cell.proxy);
      return cell.proxy === 'direct' ? { ok: true, probed: true } : { ok: false, probed: true, detail: '系统代理不可达' };
    };
    api = await startApi({ engine: createFakeEngine(), preflightBrowserProbe: probe });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { preflight: { proxyMode: 'direct' } },
    });
    expect(created.status).toBe(202);

    const run = await waitTerminal(api, dataOf(created).id);
    // 探测参数被 proxyMode 消费：只探 direct 档
    expect(probed.every((entry) => entry === 'direct')).toBe(true);
    expect(run.preflight.browser.matrix.map((cell: { proxy: string }) => cell.proxy)).toEqual(['direct']);
    expect(run.preflight.browser.status).toBe('pass');
    // fixHint 必须点明「绕代理」并给出下一步
    const hints = run.preflight.fixHints.map((hint: { message: string }) => hint.message).join('\n');
    expect(hints).toContain('proxyMode=direct');
    expect(hints).toContain('绕过系统代理');
  });
});
