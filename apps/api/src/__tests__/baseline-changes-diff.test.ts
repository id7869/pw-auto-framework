/**
 * t23：基线台账的真变更判定（added / updated / removed / 内容未变不落台账）。
 *
 * 背景：t9 F4 + t10 F2 —— 台账 change 恒为 'added'，baseline-gate.ts 的 diffSnapshotFiles 没有调用者，
 * 覆盖既有基线时无法区分「新增」与「变更」，「删除」永远不出现（§4.4 的「逐文件登记新增/变更/删除」失真）。
 *
 * 判定口径：用台账里「该用例上一次已知的基线清单」当作上一版（每次运行都是全新工作区，
 * 磁盘上没有历史文件可比），与本次工作区扫描结果做 diffSnapshotFiles。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { runBaselineChangeListSchema } from '@pw-auto/contracts';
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

async function createCase(name: string): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name,
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' }],
  });
  expect(response.status).toBe(201);
  return response.body.data.id;
}

async function runWith(caseId: string, options: Record<string, unknown>, confirm = true): Promise<string> {
  const created = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/runs', {
    target: { kind: 'case', caseId },
    options,
    confirm,
  });
  expect([200, 202]).toContain(created.status);
  const runId = created.body.data.id;
  const run = await waitFor(
    () => call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    6000,
  ).then((response) => response.body.data);
  expect(run.status).toBe('passed');
  return runId;
}

/** 读台账并**先过契约**（t19 的守卫不能被本改动破坏） */
async function changesOf(runId: string): Promise<{ change: string; path: string; sha256: string }[]> {
  const response = await call<{ data: unknown }>(api!.baseUrl, 'GET', `/api/v1/runs/${runId}/baseline-changes`);
  expect(response.status).toBe(200);
  return runBaselineChangeListSchema.parse(response.body.data).items;
}

const SNAP = '__screenshots__/login.png';

describe('基线台账真变更判定（t23）', () => {
  it('新增文件 → added；覆盖既有基线且内容变化 → updated；内容未变 → 不产生台账记录', async () => {
    const engine: FakeEngine = createFakeEngine();
    api = await startApi({ engine });
    const caseId = await createCase('基线三态');

    // 1) 首次生成：台账里没有上一版 → added
    engine.snapshotFiles = [{ path: SNAP, content: 'v1' }];
    const first = await runWith(caseId, { updateSnapshots: 'all' });
    const firstItems = await changesOf(first);
    expect(firstItems).toHaveLength(1);
    expect(firstItems[0]!.change).toBe('added');
    expect(firstItems[0]!.path.endsWith(SNAP)).toBe(true);

    // 2) 覆盖已有基线且内容变化 → updated（不是 added）
    engine.snapshotFiles = [{ path: SNAP, content: 'v2' }];
    const second = await runWith(caseId, { updateSnapshots: 'all' });
    const secondItems = await changesOf(second);
    expect(secondItems).toHaveLength(1);
    expect(secondItems[0]!.change).toBe('updated');
    expect(secondItems[0]!.sha256).not.toBe(firstItems[0]!.sha256);

    // 3) 内容未变 → diff 判为无变化，台账必须是 0 行（不再「每跑一次加一条 added」）
    engine.snapshotFiles = [{ path: SNAP, content: 'v2' }];
    const third = await runWith(caseId, { updateSnapshots: 'all' });
    expect(await changesOf(third)).toHaveLength(0);
  });

  it('removed：全量重写（all）且未分片、用例全通过时，历史基线不再出现 → removed', async () => {
    const engine: FakeEngine = createFakeEngine();
    api = await startApi({ engine });
    const caseId = await createCase('基线删除');

    engine.snapshotFiles = [{ path: SNAP, content: 'v1' }];
    const first = await runWith(caseId, { updateSnapshots: 'all' });
    expect((await changesOf(first))[0]!.change).toBe('added');

    // 断言/文件被删掉：本次 --update-snapshots=all 全量重写后该文件不存在 → removed
    engine.snapshotFiles = [];
    const second = await runWith(caseId, { updateSnapshots: 'all' });
    const items = await changesOf(second);
    expect(items).toHaveLength(1);
    expect(items[0]!.change).toBe('removed');
    expect(items[0]!.path.endsWith(SNAP)).toBe(true);

    // 台账闭环：removed 不作为「上一版」，再次出现时必须重新算 added（不是 unchanged）
    engine.snapshotFiles = [{ path: SNAP, content: 'v1' }];
    const third = await runWith(caseId, { updateSnapshots: 'all' });
    expect((await changesOf(third))[0]!.change).toBe('added');
  });

  it('removed 的保守边界：非 all 模式（missing）下「没生成」不等于「被删除」，不记 removed', async () => {
    const engine: FakeEngine = createFakeEngine();
    api = await startApi({ engine });
    const caseId = await createCase('基线 missing 不误报');

    engine.snapshotFiles = [{ path: SNAP, content: 'v1' }];
    const first = await runWith(caseId, { updateSnapshots: 'all' });
    expect((await changesOf(first))[0]!.change).toBe('added');

    // missing 语义：只在缺失时写；本次没写文件 ≠ 基线被删 → 台账必须为空（宁缺勿误报）
    engine.snapshotFiles = [];
    const second = await runWith(caseId, { updateSnapshots: 'missing' });
    expect(await changesOf(second)).toHaveLength(0);
  });
});
