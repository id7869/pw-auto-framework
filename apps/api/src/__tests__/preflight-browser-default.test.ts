/**
 * t37：预检 browser 腿缺省启用（opt-out）。
 *
 * 三条路径都要有单测：
 * 1) 缺省（无 env）→ 走真实探针：首次 unavailable（warn）→ 缓存命中后真探测 fail → browser 腿 fail → 422；
 * 2) 显式 PW_PREFLIGHT_BROWSER=off → 关闭（unavailable + 原因，只 warn）；
 * 3) 探测不可用（没装浏览器/探测异常）→ unavailable → warn，不误杀。
 *
 * 测试环境守卫：isBrowserProbeEnabled 在 NODE_ENV=test 下缺省关闭（否则每次建 run 都会后台拉 chromium），
 * 因此这里用 enabled:true + 注入 refresh 验证「缺省启用」的真实语义，不启动浏览器。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PREFLIGHT_BROWSER_ENV,
  createPreflightBrowserProbe,
  isBrowserProbeEnabled,
  runPreflight,
} from '../services/preflight.ts';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const dirs: string[] = [];
let api: TestApi | null = null;

function healthyRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'pw-preflight-default-'));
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
  delete process.env['PW_PREFLIGHT_BROWSER'];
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

describe('开关语义：缺省启用 / 显式 off / 测试守卫', () => {
  it('缺省（无 env）= 启用；显式 off/0/false 才关闭；显式 on 覆盖测试守卫', () => {
    expect(isBrowserProbeEnabled({})).toBe(true);
    expect(isBrowserProbeEnabled({ [PREFLIGHT_BROWSER_ENV]: 'off' })).toBe(false);
    expect(isBrowserProbeEnabled({ [PREFLIGHT_BROWSER_ENV]: '0' })).toBe(false);
    expect(isBrowserProbeEnabled({ [PREFLIGHT_BROWSER_ENV]: 'false' })).toBe(false);
    expect(isBrowserProbeEnabled({ [PREFLIGHT_BROWSER_ENV]: 'on' })).toBe(true);
    // 测试环境守卫：NODE_ENV=test 且没显式写开关 → 关闭（不起真浏览器）
    expect(isBrowserProbeEnabled({ NODE_ENV: 'test' })).toBe(false);
    expect(isBrowserProbeEnabled({ NODE_ENV: 'test', [PREFLIGHT_BROWSER_ENV]: 'on' })).toBe(true);
  });

  it('显式关闭的探针返回 unavailable（只 warn），原因点名开关变量', () => {
    const probe = createPreflightBrowserProbe({ enabled: false });
    const outcome = probe({ binary: 'chromium', mode: 'headless', proxy: 'system' }, { proxyMode: 'system', targetOrigin: 'http://127.0.0.1:4174' });
    expect(outcome.unavailable).toBe(true);
    expect(outcome.probed).toBe(false);
    expect(outcome.detail).toContain(PREFLIGHT_BROWSER_ENV);
  });

  it('缺省启用：首次 unavailable（首次探测进行中）→ 后台完成 → 下一次返回真结论', async () => {
    const probe = createPreflightBrowserProbe({
      enabled: true,
      refresh: async () => ({ ok: false, probed: true, detail: 'ERR_CONNECTION_CLOSED（system 档）' }),
    });
    const cell = { binary: 'chromium' as const, mode: 'headless' as const, proxy: 'system' as const };
    const context = { proxyMode: 'system' as const, targetOrigin: 'http://127.0.0.1:4174' };

    const first = probe(cell, context);
    expect(first.unavailable).toBe(true);
    expect(first.detail).toContain('首次探测进行中');

    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = probe(cell, context);
    expect(second.unavailable).toBeUndefined();
    expect(second.ok).toBe(false);
    expect(second.probed).toBe(true);
    expect(second.detail).toContain('ERR_CONNECTION_CLOSED');
  });

  it('探测不可用（起浏览器失败）→ unavailable，不误判 fail', async () => {
    const probe = createPreflightBrowserProbe({
      enabled: true,
      refresh: async () => ({ ok: false, probed: false, unavailable: true, detail: '浏览器不可用：Executable doesn\'t exist' }),
    });
    const cell = { binary: 'chromium' as const, mode: 'headless' as const, proxy: 'system' as const };
    const context = { proxyMode: 'system' as const, targetOrigin: 'http://127.0.0.1:4174' };
    probe(cell, context);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const outcome = probe(cell, context);
    expect(outcome.unavailable).toBe(true);
    // 直接跑一次预检：unavailable 只让 browser 腿 warn，verdict 不 fail
    const preflight = runPreflight({
      configuredRoot: null,
      autoRoot: () => process.env['PW_PREFLIGHT_REPO_ROOT'] as string,
      mode: 'enforce',
      dataDir: join(tmpdir(), 'pw-preflight-data'),
      browserProbe: () => ({ ok: false, probed: false, unavailable: true, detail: '浏览器不可用' }),
      targetOrigin: 'http://127.0.0.1:4174',
    });
    expect(preflight.browser.status).toBe('warn');
    expect(preflight.verdict).not.toBe('fail');
  });
});

describe('HTTP：缺省启用后真探测失败 → 422（不再恒 warn）', () => {
  it('首次建 run 得到 warn，缓存命中后同一环境 → 422 PREFLIGHT_FAILED 且不建 run', async () => {
    let calls = 0;
    const probe = createPreflightBrowserProbe({
      enabled: true,
      refresh: async () => {
        calls += 1;
        return { ok: false, probed: true, detail: 'ERR_CONNECTION_CLOSED（system 档）' };
      },
    });
    api = await startApi({ engine: createFakeEngine(), preflightBrowserProbe: probe });
    const client = api;
    const caseResponse = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/cases', {
      name: '缺省启用用例',
      mode: 'steps',
      steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' }],
    });
    const caseId = dataOf(caseResponse).id;

    // 第一次：首次探测进行中 → warn → 放行
    const first = await call<{ data: { id: string } }>(client.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    expect(first.status).toBe(202);
    const runId = dataOf(first).id;
    await waitFor(
      () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
      (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
      8000,
    );

    // 等后台探测落缓存
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBeGreaterThan(0);

    // 第二次：缓存命中真结论（fail）→ browser 腿 fail → 422
    const second = await call<ErrorBody>(client.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    expect(second.status).toBe(422);
    expect(errorCodeOf(second)).toBe('PREFLIGHT_FAILED');
    const detail = (second.body.error.details ?? []).find((item) => item.path === 'preflight.browser');
    expect(detail?.message).toContain('direct');
  });
});
