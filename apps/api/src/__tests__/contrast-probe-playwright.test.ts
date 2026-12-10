/**
 * t36：通道矩阵真实执行器（本地 fixture + 真 chromium，不连外网）。
 *
 * 断言的是「真实驱动能产出可信矩阵」这件事，而不是聚合逻辑（那部分已在 automation 单测）：
 * 1) role 通道 3/3 通过（真实键盘 Enter 打到业务请求 + DOM 变化）；
 * 2) dispatch 通道记录了 netRequests 但**没改变 DOM** → 判失败（合成事件通道的对照价值就在这里）；
 * 3) verdict=channel（有通过通道 + 有失败通道）；
 * 4) 浏览器不可用 → ContrastProbeUnavailableError（调用方转 501），不产出任何矩阵；
 * 5) PW_CONTRAST_PROBE=off → container 不接执行器（这里直接验装配函数）。
 */

import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_CONTRAST_CELLS, runChannelProbe } from '@pw-auto/automation';

import {
  ContrastProbeUnavailableError,
  buildContrastProbePlan,
  createEnvContrastProbe,
  createPlaywrightContrastProbe,
  isContrastProbeFactory,
  type ContrastProbePlan,
} from '../services/contrast-probe-playwright.ts';

/**
 * fixture 页：只有**原生 keydown(Enter)** 会触发检索并渲染结果；
 * 合成 keyup(Enter)（dispatch 通道）只会打一个建议接口，**故意不更新 DOM**。
 * 这样矩阵能同时验证两件事：dispatch 的 netRequests 被记录、且它确实没产生可观测 DOM 副作用。
 */
const FIXTURE_HTML = [
  '<!doctype html><html><head><meta charset="utf-8" /><title>contrast fixture</title></head><body>',
  '<input id="q" aria-label="检索" />',
  '<div id="out">空</div>',
  '<script>',
  "  var q = document.getElementById('q');",
  "  var out = document.getElementById('out');",
  "  q.addEventListener('keydown', function (event) {",
  "    if (event.key !== 'Enter') return;",
  "    fetch('/api/search').then(function (r) { return r.json(); }).then(function (data) {",
  "      out.textContent = '结果 ' + data.hits;",
  '    });',
  '  });',
  "  q.addEventListener('keyup', function (event) {",
  "    if (event.key !== 'Enter') return;",
  "    fetch('/api/suggest');",
  '  });',
  '</script>',
  '</body></html>',
].join('\n');

let server: Server | null = null;
let baseUrl = '';

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = request.url ?? '/';
    if (url.startsWith('/api/search')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ hits: 3 }));
      return;
    }
    if (url.startsWith('/api/suggest')) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ suggestions: 1 }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(FIXTURE_HTML);
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fixture 服务监听失败');
  baseUrl = 'http://127.0.0.1:' + String(address.port);
}, 30_000);

afterAll(async () => {
  if (server !== null) await new Promise<void>((resolve) => server?.close(() => resolve()));
});

function plan(): ContrastProbePlan {
  return {
    url: baseUrl + '/',
    target: { by: 'css', selector: '#q' },
    value: '发票',
    networkPattern: baseUrl + '/api/**',
  };
}

describe('t36 真实探针：四通道驱动 + 聚合判定', () => {
  it('role 3/3 通过、dispatch 记录到 netRequests 但判失败、verdict=channel', async () => {
    const matrix = await runChannelProbe({
      runId: 'run_probe',
      caseId: 'case_probe',
      repeat: 3,
      cells: DEFAULT_CONTRAST_CELLS,
      execute: createPlaywrightContrastProbe()(plan()),
    });

    const cellOf = (channel: string): { pass: number; fail: number; netRequests: number } => {
      const found = matrix.cells.find((cell) => cell.channel === channel);
      if (found === undefined) throw new Error('矩阵缺少通道：' + channel);
      return found;
    };

    // 1) role：真实键盘 Enter → 业务请求 + DOM 渲染 → 全通过
    expect(cellOf('role')).toMatchObject({ pass: 3, fail: 0 });
    expect(cellOf('role').netRequests).toBeGreaterThanOrEqual(3);
    // 2) dispatch：合成 keyup 打出了请求（netRequests > 0），但 DOM 没变 → 判失败
    expect(cellOf('dispatch').netRequests).toBeGreaterThan(0);
    expect(cellOf('dispatch')).toMatchObject({ pass: 0, fail: 3 });
    // 3) 其余两条真通道也通过
    expect(cellOf('coord')).toMatchObject({ pass: 3, fail: 0 });
    expect(cellOf('networkWait')).toMatchObject({ pass: 3, fail: 0 });
    // 4) 判定：有全通过通道（role/coord/networkWait）与全失败通道（dispatch）→ channel
    expect(matrix.verdict).toBe('channel');
    expect(matrix.repeat).toBe(3);
  }, 120_000);

  it('浏览器不可用 → ContrastProbeUnavailableError（绝不返回假矩阵）', async () => {
    const factory = createPlaywrightContrastProbe({
      launch: async () => {
        throw new Error('没有可用的 chromium（测试注入）');
      },
    });
    const executor = factory(plan());
    await expect(executor({ channel: 'role', input: 'fill' }, 1)).rejects.toBeInstanceOf(ContrastProbeUnavailableError);
  });

  it('单格执行异常只计该格失败：不中断矩阵、不抛错', async () => {
    // target 指向不存在的元素 → 每格动作都超时失败，但矩阵照常产出（noContrast：全失败无可对照通道）
    const matrix = await runChannelProbe({
      runId: 'run_missing',
      caseId: 'case_missing',
      repeat: 1,
      cells: [{ channel: 'role', input: 'fill' }],
      execute: createPlaywrightContrastProbe()({
        ...plan(),
        target: { by: 'css', selector: '#not-exist' },
        actionTimeoutMs: 300,
      }),
    });
    expect(matrix.cells).toHaveLength(1);
    expect(matrix.cells[0]).toMatchObject({ channel: 'role', pass: 0, fail: 1 });
    expect(matrix.verdict).toBe('noContrast');
    expect(matrix.cells[0]?.notes?.[0] ?? '').toContain('执行失败');
  }, 120_000);
});

describe('t36 装配与计划构造', () => {
  it('PW_CONTRAST_PROBE=off 关闭执行器；未设置时接入真工厂（懒启动，构造期不起浏览器）', () => {
    const previous = process.env.PW_CONTRAST_PROBE;
    try {
      delete process.env.PW_CONTRAST_PROBE;
      const enabled = createEnvContrastProbe();
      expect(enabled).toBeDefined();
      expect(isContrastProbeFactory(enabled)).toBe(true);

      process.env.PW_CONTRAST_PROBE = 'off';
      expect(createEnvContrastProbe()).toBeUndefined();
      process.env.PW_CONTRAST_PROBE = 'false';
      expect(createEnvContrastProbe()).toBeUndefined();
      process.env.PW_CONTRAST_PROBE = '0';
      expect(createEnvContrastProbe()).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.PW_CONTRAST_PROBE;
      else process.env.PW_CONTRAST_PROBE = previous;
    }
  });

  it('buildContrastProbePlan：取首个可静态求值的 goto + 首个 target + expectNetworkSideEffect.pattern', () => {
    const planOfSnapshot = buildContrastProbePlan({
      steps: [
        { id: 's1', action: 'goto', url: '{{baseUrl}}/list' },
        { id: 's2', action: 'goto', url: 'http://127.0.0.1:4174/list' },
        { id: 's3', action: 'fill', target: { by: 'testId', testId: 'q' }, value: '发票' },
        { id: 's4', action: 'expectNetworkSideEffect', pattern: '**/api/search*', withinMs: 3000 },
      ],
    });
    expect(planOfSnapshot).toMatchObject({
      url: 'http://127.0.0.1:4174/list',
      target: { by: 'testId', testId: 'q' },
      value: '发票',
      networkPattern: '**/api/search*',
    });
    // 没有 target → 不猜（null）：探针不跑半成品矩阵
    expect(buildContrastProbePlan({ steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/list' }] })).toBeNull();
    expect(buildContrastProbePlan(null)).toBeNull();
  });
});
