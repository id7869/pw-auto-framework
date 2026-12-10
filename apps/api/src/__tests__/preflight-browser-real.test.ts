/**
 * t38：direct 档「真直连」的真实 chromium 验证。
 *
 * 为什么必须有一条**真浏览器**用例：t29 的 preflight-browser-probe.test.ts 全部注入假探针，
 * 「direct 档传 proxy:{server:'direct://'} 会让 page.goto 报 net::ERR_PROXY_CONNECTION_FAILED」
 * 这类真实浏览器行为，假探针永远测不出来（t34 就是这样漏过去的）。
 * 这里起本地 http fixture + 真 chromium，只验一件事：direct 档能真连上。
 */

import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createPreflightBrowserProbe,
  type BrowserProbeOutcome,
  type BrowserChannelProbe,
  type PreflightProbeCell,
} from '../services/preflight.ts';

let server: Server | null = null;
let origin = '';

beforeAll(async () => {
  server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body>preflight fixture</body></html>');
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('fixture 服务监听失败');
  origin = 'http://127.0.0.1:' + String(address.port) + '/';
}, 30_000);

afterAll(async () => {
  if (server !== null) await new Promise<void>((resolve) => server?.close(() => resolve()));
});

/** 生产探针是「首次返回 unavailable + 后台刷新」的实现，这里轮询直到拿到缓存结论 */
async function probeUntilSettled(
  probe: BrowserChannelProbe,
  cell: PreflightProbeCell,
  timeoutMs = 30_000,
): Promise<BrowserProbeOutcome> {
  const deadline = Date.now() + timeoutMs;
  let last: BrowserProbeOutcome | null = null;
  while (Date.now() < deadline) {
    last = probe(cell, { targetOrigin: origin, proxyMode: 'direct' });
    if (last.probed === true) return last;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (last === null) throw new Error('探针没有返回任何结论');
  return last;
}

describe('t38 真实浏览器：direct 档必须真直连本地 origin', () => {
  it('chromium/headless/direct → probed=true 且 ok=true（不再 ERR_PROXY_CONNECTION_FAILED）', async () => {
    const probe = createPreflightBrowserProbe({ enabled: true });
    const cell: PreflightProbeCell = { binary: 'chromium', mode: 'headless', proxy: 'direct' };
    const outcome = await probeUntilSettled(probe, cell);
    expect(outcome.probed, JSON.stringify(outcome)).toBe(true);
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(String(outcome.detail)).toContain('direct 档可达');
    expect(String(outcome.detail)).not.toContain('ERR_PROXY_CONNECTION_FAILED');
  }, 90_000);
});
