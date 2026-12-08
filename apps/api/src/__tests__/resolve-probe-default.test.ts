/**
 * t13：定位预检「默认生效」端到端验证。
 *
 * 覆盖验收点：
 * 1) 不设任何 env → 走真实探针实现（kind=playwright-locator），validate 只启动 1 次浏览器；
 * 2) PW_RESOLVE_CHECK_BROWSER=0 → 不启动浏览器、诊断标 UNAVAILABLE（不阻断 run）；
 * 3) 浏览器启动失败 → 降级 UNAVAILABLE + 警告，不伪造 AMBIGUOUS/NOT_FOUND；
 * 4) 缓存命中（第二次 validate 启动次数不增加）+ TTL 过期后重新探测；
 * 5) 附加：steps 指纹变化会换缓存键（重新探测）；env 解析边界（拼错的值不会静默关掉预检）。
 *
 * 浏览器用「假启动器 + 假 Browser/Page」注入：验证的是真实探针代码路径
 * （createEnvResolveProbe → lazy launch → navigate → locator.count），只是不真起二进制。
 * 需要真浏览器的用例见文件末尾 skipIf 段（PW_RESOLVE_CHECK_REAL_BROWSER=1 才跑）。
 */

import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Browser, Locator, Page } from '@playwright/test';
import { createEnvResolveProbe, resolveProbeEnvEnabled } from '../services/resolve-probe-playwright.ts';
import { ResolveCheckCache } from '../services/resolve-cache.ts';
import { runResolveCheck, type ResolveProbe } from '../services/resolve-check.ts';
import { createFakeEngine } from './fake-engine.ts';
import { call, cleanupDir, startApi, type TestApi } from './helpers.ts';

let api: TestApi | null = null;
let savedEnv: string | undefined;

beforeEach(() => {
  savedEnv = process.env.PW_RESOLVE_CHECK_BROWSER;
  delete process.env.PW_RESOLVE_CHECK_BROWSER;
});

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
  if (savedEnv === undefined) delete process.env.PW_RESOLVE_CHECK_BROWSER;
  else process.env.PW_RESOLVE_CHECK_BROWSER = savedEnv;
});

/** 命中数按「族:文本」配置；未配置一律 1（唯一） */
type Counts = Record<string, number>;

function locatorOf(counts: Counts, key: string): Locator {
  return { count: async () => counts[key] ?? 1 } as unknown as Locator;
}

/** 假 Browser/Page：只实现探针真正会调用的方法（其余方法被调用即说明探针越界） */
function fakeBrowser(counts: Counts): Browser {
  const page = {
    goto: async () => null,
    getByRole: (role: string, options?: { name?: string }) =>
      locatorOf(counts, `role:${role}:${options?.name ?? ''}`),
    getByTestId: (id: string) => locatorOf(counts, `testId:${id}`),
    getByLabel: (text: string) => locatorOf(counts, `label:${text}`),
    getByPlaceholder: (text: string) => locatorOf(counts, `placeholder:${text}`),
    getByText: (text: string) => locatorOf(counts, `text:${text}`),
    getByAltText: (text: string) => locatorOf(counts, `alt:${text}`),
    getByTitle: (text: string) => locatorOf(counts, `title:${text}`),
    locator: (selector: string) => locatorOf(counts, `selector:${selector}`),
  } as unknown as Page;
  return {
    newContext: async () => ({ newPage: async () => page }),
    close: async () => {},
  } as unknown as Browser;
}

interface LaunchCounter {
  launches: number;
  fail: boolean;
}

function launcher(counter: LaunchCounter, counts: Counts): () => Promise<Browser> {
  return async () => {
    counter.launches += 1;
    if (counter.fail) throw new Error("browserType.launch: Executable doesn't exist at .../chrome.exe");
    return fakeBrowser(counts);
  };
}

async function createCase(steps: unknown[]): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name: '预检默认生效用例',
    mode: 'steps',
    steps,
  });
  expect(response.status).toBe(201);
  return response.body.data.id;
}

const GOTO = { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' };
const AMBIGUOUS = { id: 'st_2', action: 'expectVisible', target: { by: 'text', text: '保存成功' } };
const COUNTS: Counts = { 'text:保存成功': 5 };

async function validate(caseId: string): Promise<Record<string, any>> {
  const response = await call<{ data: Record<string, any> }>(api!.baseUrl, 'POST', `/api/v1/cases/${caseId}/validate`, {});
  expect(response.status).toBe(200);
  return response.body.data;
}

describe('定位预检默认生效（t13）', () => {
  it('默认配置（不设 env）：装配真实探针，validate 两次只启动 1 次浏览器（缓存命中）', async () => {
    // 生产装配点（无参数）必须给出真探针：t4 的缺口就是这里默认给了 UNAVAILABLE
    expect(resolveProbeEnvEnabled({})).toBe(true);
    expect(createEnvResolveProbe().kind).toBe('playwright-locator');

    const counter: LaunchCounter = { launches: 0, fail: false };
    const counts: Counts = { ...COUNTS };
    const probe = createEnvResolveProbe({ launch: launcher(counter, counts) });
    expect(probe.kind).toBe('playwright-locator');

    api = await startApi({ engine: createFakeEngine(), resolveProbe: probe });
    const caseId = await createCase([GOTO, AMBIGUOUS]);

    const first = await validate(caseId);
    expect(first.diagnostics?.[0]?.kind).toBe('AMBIGUOUS_TARGET');
    expect(counter.launches).toBe(1);

    const second = await validate(caseId);
    expect(second.diagnostics).toEqual(first.diagnostics);
    // 缓存命中：第二次连浏览器都不启
    expect(counter.launches).toBe(1);
  });

  it('PW_RESOLVE_CHECK_BROWSER=0：不启动浏览器，警告标 UNAVAILABLE，且 run 照常放行', async () => {
    process.env.PW_RESOLVE_CHECK_BROWSER = '0';
    const counter: LaunchCounter = { launches: 0, fail: false };
    const probe = createEnvResolveProbe({ launch: launcher(counter, COUNTS) });
    expect(probe.kind).toBe('unavailable');
    expect(resolveProbeEnvEnabled()).toBe(false);

    api = await startApi({ engine: createFakeEngine(), resolveProbe: probe });
    const caseId = await createCase([GOTO, AMBIGUOUS]);

    const result = await validate(caseId);
    expect(result.diagnostics).toBeUndefined();
    expect((result.warnings as { code: string }[]).map((item) => item.code)).toContain('RESOLVE_CHECK_UNAVAILABLE');
    expect(counter.launches).toBe(0);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect([200, 202]).toContain(created.status);
  });

  it('浏览器启动失败：降级 UNAVAILABLE + 警告，不伪造 AMBIGUOUS/NOT_FOUND，run 不阻断', async () => {
    const counter: LaunchCounter = { launches: 0, fail: true };
    const probe = createEnvResolveProbe({ launch: launcher(counter, COUNTS) });
    api = await startApi({ engine: createFakeEngine(), resolveProbe: probe });
    const caseId = await createCase([GOTO, AMBIGUOUS]);

    const result = await validate(caseId);
    expect(result.diagnostics).toBeUndefined();
    const warnings = result.warnings as { code: string; message: string }[];
    const unavailable = warnings.find((item) => item.code === 'RESOLVE_CHECK_UNAVAILABLE');
    expect(unavailable).toBeDefined();
    // 结构化警告里带真实原因（便于判断是缺浏览器还是启动器报错）
    expect(unavailable?.message).toContain('browserType.launch');
    expect(warnings.some((item) => item.code === 'RESOLVE_CHECK_PAGE_UNREACHABLE')).toBe(false);
    expect(counter.launches).toBe(1);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect([200, 202]).toContain(created.status);
  });

  it('TTL 过期后重新探测（注入时钟，不依赖真实时间）', async () => {
    const counter: LaunchCounter = { launches: 0, fail: false };
    const counts: Counts = { ...COUNTS };
    // F2（t9 评审）：原先用 ttlMs:25 + setTimeout(50) 来「等过期」。34 个测试文件并发时，
    // 真实 HTTP 往返本身就可能超过 25ms → 首次结果还没被读就过期，用例随机红。
    // 现在改为注入时钟：TTL 只认 now()，测试推进时钟即可，**一行 sleep 都不需要**。
    let nowMs = 1_000_000;
    api = await startApi({
      engine: createFakeEngine(),
      resolveProbe: createEnvResolveProbe({ launch: launcher(counter, counts) }),
      resolveCache: new ResolveCheckCache({ ttlMs: 60_000, now: () => nowMs }),
    });
    const caseId = await createCase([GOTO, AMBIGUOUS]);

    expect((await validate(caseId)).diagnostics?.[0]?.kind).toBe('AMBIGUOUS_TARGET');
    expect(counter.launches).toBe(1);

    // 时钟没动 = 仍在有效期内：页面 count 已改成 1，但仍按缓存给旧结论，且不再启动浏览器
    counts['text:保存成功'] = 1;
    expect((await validate(caseId)).diagnostics?.[0]?.kind).toBe('AMBIGUOUS_TARGET');
    expect(counter.launches).toBe(1);

    // 推进时钟越过 TTL（真实时间零等待）→ 必须重新探测，拿到新事实：无诊断
    nowMs += 60_001;
    expect((await validate(caseId)).diagnostics).toBeUndefined();
    expect(counter.launches).toBe(2);
  });

  it('F3：无法解析的目标（count=null）不计入 probed，也不写缓存（下次必须重新探测）', async () => {
    let countCalls = 0;
    const nullProbe: ResolveProbe = {
      kind: 'null-probe',
      isAvailable: () => true,
      open: async () => true,
      count: async () => {
        countCalls += 1;
        return null;
      },
      close: async () => {},
    };

    // 1) 单元层：probed 只统计「真的拿到 count」的步数（null = 无法静态解析，不算测到）
    const outcome = await runResolveCheck([GOTO as never, AMBIGUOUS as never], nullProbe);
    expect(outcome.probed).toBe(0);
    expect(countCalls).toBe(1);
    expect(outcome.diagnostics).toEqual([]);
    expect(outcome.warnings.map((item) => item.code)).toContain('RESOLVE_CHECK_PARTIAL');

    // 2) 集成层：probed=0 时不得写缓存 —— 两次 validate 都必须真的探测（无缓存可命中）
    countCalls = 0;
    api = await startApi({ engine: createFakeEngine(), resolveProbe: nullProbe });
    const caseId = await createCase([GOTO, AMBIGUOUS]);
    expect((await validate(caseId)).diagnostics).toBeUndefined();
    expect((await validate(caseId)).diagnostics).toBeUndefined();
    expect(countCalls).toBe(2);
  });

  it('steps 指纹变化 → 换缓存键（重新探测，不吃旧结论）', async () => {
    const counter: LaunchCounter = { launches: 0, fail: false };
    api = await startApi({
      engine: createFakeEngine(),
      resolveProbe: createEnvResolveProbe({ launch: launcher(counter, COUNTS) }),
    });
    const caseId = await createCase([GOTO, AMBIGUOUS]);
    expect((await validate(caseId)).diagnostics?.[0]?.kind).toBe('AMBIGUOUS_TARGET');
    expect(counter.launches).toBe(1);

    const current = await call<{ data: { version: number } }>(api.baseUrl, 'GET', `/api/v1/cases/${caseId}`);
    const patched = await call(
      api.baseUrl,
      'PATCH',
      `/api/v1/cases/${caseId}`,
      { steps: [GOTO, { id: 'st_3', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '首页' } }] },
      { headers: { 'if-match': String(current.body.data.version) } },
    );
    expect(patched.status).toBe(200);

    // 新步骤的定位器默认 count=1 → 无诊断；关键断言是「重新探测了」
    expect((await validate(caseId)).diagnostics).toBeUndefined();
    expect(counter.launches).toBe(2);
  });

  it('env 解析边界：0/false/off 关闭；拼错的值不会静默关掉预检', () => {
    for (const value of ['0', 'false', 'off', 'OFF', ' 0 ']) {
      expect(resolveProbeEnvEnabled({ PW_RESOLVE_CHECK_BROWSER: value } as NodeJS.ProcessEnv)).toBe(false);
    }
    for (const value of ['1', 'true', 'on', 'yes', 'enabled', '']) {
      expect(resolveProbeEnvEnabled({ PW_RESOLVE_CHECK_BROWSER: value } as NodeJS.ProcessEnv)).toBe(true);
    }
  });
});

/**
 * 真实浏览器路径（默认跳过）：PW_RESOLVE_CHECK_REAL_BROWSER=1 时跑，
 * 用本机 chromium 对一个最小页面求 count，证明「真探针」不只是类型上存在。
 */
const REAL_BROWSER = process.env.PW_RESOLVE_CHECK_REAL_BROWSER === '1';

describe.skipIf(!REAL_BROWSER)('真实 Chromium 探针（手动开关）', () => {
  it('navigate + count 走真实 locator API', async () => {
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><body><div>保存成功</div><div>保存成功</div><button>提交</button></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const probe = createEnvResolveProbe();
    try {
      const outcome = await runResolveCheck(
        [
          { id: 'st_1', action: 'goto', url: `http://127.0.0.1:${port}/` } as never,
          { id: 'st_2', action: 'expectVisible', target: { by: 'text', text: '保存成功' } } as never,
        ],
        probe,
      );
      expect(outcome.probed).toBe(1);
      expect(outcome.diagnostics[0]?.kind).toBe('AMBIGUOUS_TARGET');
      expect(outcome.diagnostics[0]?.candidates?.[0]?.count).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 60000);
});
