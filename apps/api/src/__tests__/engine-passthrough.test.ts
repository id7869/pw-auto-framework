/**
 * t14：run 选项 → engine options 全量透传（以「引擎收到的 options」为断言口径）。
 *
 * 背景（为什么必须有这些测试）：buildEngineOptions 曾是 v2 白名单，v3 契约扩了字段但接线没跟上，
 * 而 TypeScript 可选字段让漏接不报错 —— updateSnapshots 门禁放行后真实值到不了引擎，
 * 基线永远不会被更新、run_baseline_changes 恒为空（假门禁）。所以这里断言的不是 API 回显，
 * 而是 fake engine 里 calls[n].options 的真实内容。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { createFakeEngine, type FakeEngine } from './fake-engine.ts';
import { call, cleanupDir, startApi, waitFor, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

async function createCase(body: Record<string, unknown> = {}): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name: '透传用例',
    mode: 'steps',
    steps: [
      { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' },
      { id: 'st_2', action: 'expectVisible', target: { by: 'text', text: '欢迎' } },
    ],
    ...body,
  });
  expect(response.status).toBe(201);
  return response.body.data.id;
}

async function waitTerminal(runId: string): Promise<Record<string, any>> {
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    6000,
  );
  return response.body.data;
}

/** 最近一次引擎收到的 options（引擎在 run() 第一行就 push，终态后必然可见） */
function lastEngineOptions(engine: FakeEngine): Record<string, any> {
  const request = engine.calls.at(-1);
  expect(request).toBeDefined();
  return request!.options as unknown as Record<string, any>;
}

/**
 * v3 契约里「必须能到达引擎」的增量字段（键名与 EngineRunOptions 一致）。
 * 注意：**shard 不在列表里** —— t20 起官方 shard 不再透传（官方按测试文件分片，逐调用会选中 0 项，
 * 见 shards.test.ts）；分片改由 api 在成员层面切分，分片 run 只额外多一个 blobReport。
 */
const PASSTHROUGH_KEYS = [
  'repeatEach',
  'maxFailures',
  'forbidOnly',
  'globalTimeout',
  'use',
  'projects',
  'expect',
  'updateSnapshots',
  'snapshotPathTemplate',
] as const;

/** 只属于契约/服务层、绝不该泄进引擎的字段 */
const CONTRACT_ONLY_KEYS = ['validate', 'allowStaleNl', 'authProfileId', 'reason'] as const;

describe('run options → engine options 全量透传（t14）', () => {
  it('v2/v3 增量字段逐项到达引擎（updateSnapshots/expect/snapshotPathTemplate/repeatEach/maxFailures/forbidOnly/globalTimeout/use/projects；shard 不再透传）', async () => {
    const engine = createFakeEngine({ snapshotFiles: ['__screenshots__/login.png'] });
    api = await startApi({ engine });
    // 用 4 个成员的套件跑 shard 2/4：api 层切分后本分片恰好 1 个成员（index % 4 === 1）
    const caseIds = [await createCase(), await createCase(), await createCase(), await createCase()];
    const suite = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/suites', {
      name: '透传套件',
      caseIds,
    });
    expect(suite.status).toBe(201);
    const suiteId = suite.body.data.id;

    const requested = {
      // 428 门禁放行后的真实值：不到引擎就等于假门禁
      updateSnapshots: 'all',
      snapshotPathTemplate: '{testDir}/__snapshots__/{testFilePath}/{arg}{ext}',
      expect: {
        timeoutMs: 5000,
        toHaveScreenshot: {
          maxDiffPixels: 0,
          maxDiffPixelRatio: 0.01,
          threshold: 0.2,
          animations: 'disabled',
          caret: 'hide',
          scale: 'css',
        },
        toMatchAriaSnapshot: { timeoutMs: 4000 },
      },
      shard: { current: 2, total: 4 },
      repeatEach: 2,
      maxFailures: 3,
      forbidOnly: true,
      globalTimeout: 900000,
      use: { viewport: '1280x720', locale: 'zh-CN' },
      projects: [{ name: 'chromium-desktop' }],
    } as const;

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'suite', suiteId },
      options: requested,
      confirm: true,
    });
    expect([200, 202]).toContain(created.status);
    const run = await waitTerminal(created.body.data.id);
    expect(run.status).toBe('passed');

    const engineOptions = lastEngineOptions(engine);

    // 1) 基线更新策略（假门禁的根因）
    expect(engineOptions.updateSnapshots).toBe('all');
    // 2) 快照路径模板
    expect(engineOptions.snapshotPathTemplate).toBe('{testDir}/__snapshots__/{testFilePath}/{arg}{ext}');
    // 3) expect 容差（视觉 + 结构断言）
    expect(engineOptions.expect.toHaveScreenshot.maxDiffPixels).toBe(0);
    expect(engineOptions.expect.toHaveScreenshot.maxDiffPixelRatio).toBe(0.01);
    expect(engineOptions.expect.toHaveScreenshot.threshold).toBe(0.2);
    expect(engineOptions.expect.toHaveScreenshot.animations).toBe('disabled');
    expect(engineOptions.expect.toHaveScreenshot.caret).toBe('hide');
    expect(engineOptions.expect.toHaveScreenshot.scale).toBe('css');
    expect(engineOptions.expect.toMatchAriaSnapshot.timeoutMs).toBe(4000);
    expect(engineOptions.expect.timeoutMs).toBe(5000);
    // 4) v2 增量执行参数
    // t20（F2）：官方 shard 不再透传（逐调用会选中 0 项）；分片由 api 切成员，引擎只多收 blobReport
    expect('shard' in engineOptions).toBe(false);
    expect(engineOptions.blobReport).toBe(true);
    expect(engineOptions.repeatEach).toBe(2);
    expect(engineOptions.maxFailures).toBe(3);
    expect(engineOptions.forbidOnly).toBe(true);
    expect(engineOptions.globalTimeout).toBe(900000);
    expect(engineOptions.use).toEqual({ viewport: '1280x720', locale: 'zh-CN' });
    expect(engineOptions.projects).toEqual([{ name: 'chromium-desktop' }]);

    // 5) 契约/服务层字段绝不泄进引擎
    for (const key of CONTRACT_ONLY_KEYS) expect(key in engineOptions).toBe(false);

    // 6) 端到端闭环：updateSnapshots 真的到达引擎，同时基线变更也真的落了台账
    const changes = await call<{ data: { items: Record<string, any>[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${created.body.data.id}/baseline-changes`,
    );
    expect(changes.body.data.items.length).toBeGreaterThan(0);
    expect(changes.body.data.items[0]!.mode).toBe('all');
  });

  it('反例（v2 逐字节兼容）：未传的增量字段不得以 undefined 覆盖引擎缺省', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const caseId = await createCase();

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect([200, 202]).toContain(created.status);
    await waitTerminal(created.body.data.id);

    const engineOptions = lastEngineOptions(engine);
    // 只有 v1/v2 的 9 个基础字段（不多不少）
    expect(Object.keys(engineOptions).sort()).toEqual(
      ['browser', 'caseTimeoutMs', 'failOnFlaky', 'headed', 'retries', 'screenshot', 'timeoutMs', 'trace', 'video', 'workers'].sort(),
    );
    // 增量字段必须以「键不存在」的形式缺省（不是传了 undefined）
    for (const key of PASSTHROUGH_KEYS) expect(key in engineOptions).toBe(false);
    // t20：非分片 run 连 shard / blobReport 都不发射（产物清单与 P0 逐字节一致）
    expect('shard' in engineOptions).toBe(false);
    expect('blobReport' in engineOptions).toBe(false);
    // 基础字段仍然是 v2 的值
    expect(engineOptions.retries).toBe(0);
    expect(engineOptions.workers).toBe(1);
    expect(engineOptions.caseTimeoutMs).toBe(60000);
    expect(engineOptions.headed).toBe(false);
    expect(engineOptions.browser).toBe('chromium');
  });

  it('serial 场景：引擎收到的就是强制值（retries=0 / workers=1 / repeatEach=1），与 run.options 一致', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const caseId = await createCase({ serial: true });

    const created = await call<{ data: { id: string; options: Record<string, any> } }>(
      api.baseUrl,
      'POST',
      '/api/v1/runs',
      { target: { kind: 'case', caseId } },
    );
    expect([200, 202]).toContain(created.status);
    const run = await waitTerminal(created.body.data.id);
    expect(run.status).toBe('passed');

    const engineOptions = lastEngineOptions(engine);
    expect(engineOptions.retries).toBe(0);
    expect(engineOptions.workers).toBe(1);
    expect(engineOptions.repeatEach).toBe(1);
    // 口径一致：校验/落库（run.options）与引擎收到的值逐项相同，不允许「校验按强制值、引擎收原值」
    expect(engineOptions.retries).toBe(run.options.retries);
    expect(engineOptions.workers).toBe(run.options.workers);
    expect(engineOptions.repeatEach).toBe(run.options.repeatEach);
  });
});
