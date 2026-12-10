/**
 * P2 控件能力档案（t32 / plan §10）：矩阵沉淀进 Fact Base 扩展表。
 *
 * 覆盖：探针后自动写回、按 systemId+指纹读回、同一控件多次观测**累计**策略、
 * 人工条目不被覆盖、迁移只追加（v15 新表）、无档案空态。
 */

import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { ContrastProbeExecutor } from '@pw-auto/automation';
import { migrate } from '../db/database.ts';
import { getControlProfile, recordControlProfile } from '../repositories/facts.ts';
import { channelsFromMatrix, controlFingerprintOf, suggestChannelOf } from '../services/facts.ts';
import { call, cleanupDir, dataOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      // 已关闭时忽略
    }
  }
});

function openDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  dbs.push(db);
  migrate(db);
  return db;
}

describe('纯函数：指纹 / 通道汇总 / 建议通道', () => {
  it('指纹只看定位方式与值（键排序，与对象字面量顺序无关）', () => {
    const a = controlFingerprintOf([{ target: { by: 'role', role: 'button', name: '登录' } }]);
    const b = controlFingerprintOf([{ target: { name: '登录', role: 'button', by: 'role' } }]);
    expect(a?.fingerprint).toBe(b?.fingerprint);
    expect(a?.fingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(a?.locatorText).toContain('role=button');
  });

  it('没有 target 的用例不产指纹（不编键）', () => {
    expect(controlFingerprintOf([{}])).toBeNull();
  });

  it('矩阵按通道汇总（同通道多输入方式相加），建议通道只认「全通且通过最多」', () => {
    const channels = channelsFromMatrix({
      runId: 'run_1',
      cells: [
        { channel: 'role', pass: 0, fail: 3 },
        { channel: 'coord', pass: 2, fail: 1 },
        { channel: 'dispatch', pass: 3, fail: 0 },
      ],
    });
    expect(channels.role).toEqual({ pass: 0, fail: 3, sourceRunId: 'run_1' });
    expect(suggestChannelOf(channels)).toBe('dispatch');
    expect(suggestChannelOf({ role: { pass: 1, fail: 1 } })).toBeNull();
  });
});

describe('仓储：写回 / 读回 / 累计 / 不覆盖人工条目', () => {
  it('首次写回 → 读回；再次观测 → 累计并更新 lastObservedAt/sourceRunId，revision 递增', () => {
    const db = openDb();
    const first = recordControlProfile(db, {
      systemId: 'sys_1',
      fingerprint: 'fp_1',
      locatorText: 'role=button&name=登录',
      channels: { role: { pass: 0, fail: 3, sourceRunId: 'run_1' } },
      suggestChannel: null,
      observedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(first.skippedManual).toBe(false);
    expect(first.profile.channels.role).toMatchObject({ pass: 0, fail: 3, sourceRunId: 'run_1' });

    const second = recordControlProfile(db, {
      systemId: 'sys_1',
      fingerprint: 'fp_1',
      locatorText: 'role=button&name=登录',
      channels: { coord: { pass: 3, fail: 0, sourceRunId: 'run_2' } },
      suggestChannel: 'coord',
      observedAt: '2026-01-02T00:00:00.000Z',
    });
    const read = getControlProfile(db, 'sys_1', 'fp_1');
    expect(read?.observations).toBe(2);
    expect(read?.revision).toBe(2);
    expect(read?.channels.role).toMatchObject({ pass: 0, fail: 3 }); // 旧通道保留
    expect(read?.channels.coord).toMatchObject({ pass: 3, fail: 0, sourceRunId: 'run_2' });
    expect(read?.suggestChannel).toBe('coord');
    expect(second.profile.updatedAt).toBe('2026-01-02T00:00:00.000Z');
  });

  it('人工条目（source=manual）永远不被矩阵回写覆盖', () => {
    const db = openDb();
    db.prepare(
      `INSERT INTO control_profiles(system_id, fingerprint, locator_text, channels_json, suggest_channel, source, observations, first_seen_at, updated_at, revision)
       VALUES ('sys_1','fp_manual','role=button&name=人工', '{}', 'role', 'manual', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 1)`,
    ).run();

    const result = recordControlProfile(db, {
      systemId: 'sys_1',
      fingerprint: 'fp_manual',
      locatorText: 'role=button&name=矩阵',
      channels: { coord: { pass: 3, fail: 0, sourceRunId: 'run_9' } },
      suggestChannel: 'coord',
      observedAt: '2026-02-01T00:00:00.000Z',
    });
    expect(result.skippedManual).toBe(true);
    const read = getControlProfile(db, 'sys_1', 'fp_manual');
    expect(read?.source).toBe('manual');
    expect(read?.suggestChannel).toBe('role');
    expect(read?.channels.coord).toBeUndefined();
  });

  it('迁移只追加：v15 新建 control_profiles，既有 facts 表结构不变', () => {
    const db = openDb();
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as unknown as { name: string }[])
      .map((row) => row.name);
    expect(tables).toContain('control_profiles');
    expect(tables).toContain('facts');
    const columns = (db.prepare("PRAGMA table_info('control_profiles')").all() as unknown as { name: string }[]).map(
      (row) => row.name,
    );
    expect(columns).toEqual(
      expect.arrayContaining(['system_id', 'fingerprint', 'channels_json', 'suggest_channel', 'source', 'observations']),
    );
  });
});

describe('HTTP：探针后自动写回 + 查询', () => {
  let api: TestApi | null = null;
  afterEach(async () => {
    if (api) {
      await api.close();
      cleanupDir(api.dataDir);
      api = null;
    }
  });

  it('probe → 自动归档 → GET control-profile 读回建议通道；无档案时给空态', async () => {
    // 假探针：coord 全过、role 全败（案例 C 的对照）
    const probe: ContrastProbeExecutor = (spec) => (spec.channel === 'role' ? { ok: false, netRequests: 0 } : { ok: true, netRequests: 1 });
    api = await startApi({ engine: createFakeEngine(), contrastProbe: probe });
    const client = api;

    const system = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/systems', {
      name: '档案系统',
      baseUrl: 'http://127.0.0.1:4174',
    });
    const systemId = dataOf(system).id;
    const caseResponse = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '档案用例',
      mode: 'steps',
      systemId,
      steps: [
        { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' },
        { id: 'st_2', action: 'click', target: { by: 'role', role: 'button', name: '检索' } },
      ],
    });
    const caseId = dataOf(caseResponse).id;
    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    const runId = dataOf(created).id;
    await waitFor(
      () => call<{ data: Record<string, any> }>(client.baseUrl, 'GET', `/api/v1/runs/${runId}`),
      (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
      8000,
    );

    // 探针前：空态
    const before = await call<{ data: { available: boolean; reason: string } }>(api.baseUrl, 'GET', `/api/v1/runs/${runId}/control-profile`);
    expect(before.status).toBe(200);
    expect(before.body.data.available).toBe(false);
    expect(before.body.data.reason).toContain('还没有能力档案');

    // 跑探针（会顺带写回档案）
    const probed = await call<{ data: { matrix: { runId: string } } }>(api.baseUrl, 'POST', `/api/v1/runs/${runId}/probe`, {});
    expect(probed.status).toBe(202);

    const after = await call<{ data: { available: boolean; profile: Record<string, any>; fingerprint: string } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${runId}/control-profile`,
    );
    expect(after.status).toBe(200);
    expect(after.body.data.available).toBe(true);
    expect(after.body.data.fingerprint).toMatch(/^[a-f0-9]{16}$/);
    expect(after.body.data.profile.suggestChannel).toBe('dispatch'); // 首个全通通道（阶梯靠前）
    expect(after.body.data.profile.channels.role).toMatchObject({ pass: 0, fail: 3 });
    expect(after.body.data.profile.channels.coord).toMatchObject({ pass: 3, fail: 0, sourceRunId: runId });
  });
});
