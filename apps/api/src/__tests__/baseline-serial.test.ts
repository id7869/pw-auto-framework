/**
 * v3 服务层门禁（plan §4.4 基线更新门禁 + §4.7 serial 零重试保护 + §4.2 诊断落盘）。
 *
 * 覆盖验收点：
 * 1) updateSnapshots 非 none 且未 confirm → 428 CONFIRM_REQUIRED，且不落库（无 run、无审计、无变更记录）；
 * 2) 带 confirm → 执行并写审计（run.baseline-update / run.baseline-change）+ 落 run_baseline_changes；
 * 3) serial 用例 + retries/workers/repeatEach 冲突 → 422（SERIAL_CONFLICT，码表由 contracts 收口）；
 * 4) 失败项 diagnosis 结构（GET /runs/{id}/items 读取即可见，七类词表内）。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { ERROR_CODES, runBaselineChangeListSchema, type ErrorCode } from '@pw-auto/contracts';
import { createFakeEngine } from './fake-engine.ts';
import { call, cleanupDir, dataOf, startApi, waitFor, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

/** contracts 是否已收录 SERIAL_CONFLICT（t12）；未收录时门禁退化为同状态的 VALIDATION_FAILED */
const SERIAL_CODE: ErrorCode = (ERROR_CODES as readonly string[]).includes('SERIAL_CONFLICT')
  ? 'SERIAL_CONFLICT'
  : 'VALIDATION_FAILED';

async function createCase(body: Record<string, unknown>): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name: '门禁用例',
    mode: 'steps',
    steps: [
      { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/login' },
      { id: 'st_2', action: 'expectVisible', target: { by: 'text', text: '欢迎' } },
    ],
    ...body,
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function waitTerminal(runId: string): Promise<Record<string, any>> {
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    6000,
  );
  return response.body.data;
}

function auditRows(action: string): Record<string, unknown>[] {
  return api!.app.services.db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY id ASC').all(action) as unknown as Record<
    string,
    unknown
  >[];
}

describe('快照基线更新门禁（updateSnapshots）', () => {
  it('未 confirm（含 confirm=false）→ 428 CONFIRM_REQUIRED，且不建 run、不写审计、不落基线变更', async () => {
    api = await startApi({ engine: createFakeEngine({ snapshotFiles: ['__screenshots__/login.png'] }) });
    const caseId = await createCase({});

    const rejected = await call<{ error: { code: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { updateSnapshots: 'all' },
    });
    expect(rejected.status).toBe(428);
    expect(rejected.body.error.code).toBe('CONFIRM_REQUIRED');

    // confirm:false 同样被拒（不是「有 confirm 就行」）
    const explicitFalse = await call<{ error: { code: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { updateSnapshots: 'missing' },
      confirm: false,
    });
    expect(explicitFalse.status).toBe(428);
    expect(explicitFalse.body.error.code).toBe('CONFIRM_REQUIRED');

    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toHaveLength(0);
    expect(auditRows('run.baseline-update')).toHaveLength(0);
    expect(auditRows('run.baseline-change')).toHaveLength(0);
  });

  it('带 confirm=true → 执行、写审计并落 baseline-change 记录（GET /baseline-changes 可读）', async () => {
    api = await startApi({
      engine: createFakeEngine({ snapshotFiles: ['__screenshots__/login.png', '__screenshots__/list.yml'] }),
    });
    const caseId = await createCase({});

    // 走 HTTP：confirm 已进 createRunRequestSchema（contracts 收口），验证「body.confirm → 门禁 → 审计 → 台账」全链路
    const confirmed = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { updateSnapshots: 'all' },
      confirm: true,
    });
    expect([200, 202]).toContain(confirmed.status);
    const run = await waitTerminal(confirmed.body.data.id);
    expect(run.status).toBe('passed');
    expect(run.options.updateSnapshots).toBe('all');

    const changes = await call<{ data: { items: Record<string, any>[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${confirmed.body.data.id}/baseline-changes`,
    );
    expect(changes.status).toBe(200);
    // F6（t7 评审）：契约校验必须跑在**真实响应**上（此前契约测试用手写 fixture，漂移发现不了）。
    // 这里 parse 失败（mode/change 枚举、sha256、createdAt 格式、未知字段…）会让本用例直接红。
    const parsedBaselineList = runBaselineChangeListSchema.parse(changes.body.data);
    expect(parsedBaselineList.runId).toBe(confirmed.body.data.id);
    const paths = parsedBaselineList.items.map((item) => item.path);
    expect(paths.some((path) => path.endsWith('__screenshots__/login.png'))).toBe(true);
    expect(paths.some((path) => path.endsWith('__screenshots__/list.yml'))).toBe(true);
    expect(parsedBaselineList.items.every((item) => item.mode === 'all')).toBe(true);
    expect(parsedBaselineList.items.every((item) => item.change === 'added')).toBe(true);

    const requested = auditRows('run.baseline-update');
    expect(requested).toHaveLength(1);
    expect(JSON.parse(String(requested[0]!['detail_json'])).phase).toBe('requested');
    const recorded = auditRows('run.baseline-change');
    expect(recorded).toHaveLength(1);
    expect(JSON.parse(String(recorded[0]!['detail_json'])).files).toBe(2);
  });

  it('F6 漂移守卫：DB 里被塞进契约外的 mode → 读取即拒绝透传（500，点名字段）', async () => {
    api = await startApi({ engine: createFakeEngine({ snapshotFiles: ['__screenshots__/login.png'] }) });
    const caseId = await createCase({});
    const created = api.app.services.runs.create(
      { target: { kind: 'case', caseId }, options: { updateSnapshots: 'missing' }, confirm: true } as never,
      null,
      'tester',
    );
    await waitTerminal(created.run.id);

    // 正常路径先确认契约 parse 通过（mode=missing）
    const before = await call<{ data: unknown }>(api.baseUrl, 'GET', `/api/v1/runs/${created.run.id}/baseline-changes`);
    expect(before.status).toBe(200);
    expect(runBaselineChangeListSchema.parse(before.body.data).items).toHaveLength(1);

    // 模拟「契约漂移/脏数据」：直接改库把 mode 写坏
    api.app.services.db
      .prepare("UPDATE run_baseline_changes SET mode = 'always' WHERE run_id = ?")
      .run(created.run.id);

    const drifted = await call<{ error: { code: string; message: string } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${created.run.id}/baseline-changes`,
    );
    // 不静默透传：直接失败并点名非法字段（否则前端会把脏值当合法枚举渲染）
    expect(drifted.status).toBe(500);
    expect(drifted.body.error.code).toBe('INTERNAL_ERROR');
    expect(drifted.body.error.message).toContain('mode');
    expect(drifted.body.error.message).toContain('always');
  });
});

describe('serial 用例零重试保护', () => {
  it('serial=true 会随用例回显并固化进运行：retries/workers/repeatEach 被强制为 0/1/1', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase({ serial: true });

    const fetched = await call<{ data: Record<string, any> }>(api.baseUrl, 'GET', `/api/v1/cases/${caseId}`);
    expect(fetched.body.data.serial).toBe(true);

    const created = await call<{ data: { id: string; options: Record<string, number>; diagnostics: { warnings: string[] } }; }>(
      api.baseUrl,
      'POST',
      '/api/v1/runs',
      { target: { kind: 'case', caseId } },
    );
    expect([200, 202]).toContain(created.status);
    expect(created.body.data.options.retries).toBe(0);
    expect(created.body.data.options.workers).toBe(1);
    expect(created.body.data.options.repeatEach).toBe(1);
    expect(created.body.data.diagnostics.warnings.join(' ')).toContain('serial 用例');
    await waitTerminal(created.body.data.id);
  });

  it('serial 用例 + 显式 retries>0 / workers>1 / repeatEach>1 → 422（三个冲突源全覆盖）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase({ serial: true });

    const conflicts: Record<string, unknown>[] = [{ retries: 1 }, { workers: 2 }, { repeatEach: 2 }];
    for (const options of conflicts) {
      const rejected = await call<{ error: { code: string; details?: { path: string }[] } }>(api.baseUrl, 'POST', '/api/v1/runs', {
        target: { kind: 'case', caseId },
        options,
      });
      expect(rejected.status).toBe(422);
      expect(rejected.body.error.code).toBe(SERIAL_CODE);
      expect(rejected.body.error.details?.[0]?.path).toMatch(/^options\./);
    }
    // 冲突全部被拒 → 一条 run 都没建
    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toHaveLength(0);
  });

  it('F1：serial 用例带用例级 config.retries>0 → 422（details 指名 case.config.retries），非 serial 不受影响', async () => {
    api = await startApi({ engine: createFakeEngine() });
    // 复现 t9 评审 F1 的绕过路径：serial 强制 run 级 0/1/1，但用例级 config.retries 会被
    // specCompiler 一起发射（mode:'serial' + retries），只查 run.options 就是「保证不成立」。
    const serialCaseId = await createCase({ serial: true, config: { retries: 2 } });

    const rejected = await call<{ error: { code: string; details?: { path: string; message: string }[] } }>(
      api.baseUrl,
      'POST',
      '/api/v1/runs',
      { target: { kind: 'case', caseId: serialCaseId } },
    );
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe(SERIAL_CODE);
    const paths = (rejected.body.error.details ?? []).map((item) => item.path);
    expect(paths.some((path) => path.endsWith('config.retries'))).toBe(true);

    // 非 serial 用例带同样的 config.retries 不受影响（保护只针对 serial，不是全局禁 retries）
    const plainCaseId = await createCase({ config: { retries: 2 } });
    const allowed = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId: plainCaseId },
    });
    expect([200, 202]).toContain(allowed.status);
    await waitTerminal(allowed.body.data.id);

    // 被拒的那条没有落 run：只应存在上面这条非 serial 运行
    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toHaveLength(1);
  });

  it('非 serial 用例不受影响（workers=2 正常放行）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase({});
    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { workers: 2 },
    });
    expect([200, 202]).toContain(created.status);
    await waitTerminal(created.body.data.id);
  });
});

describe('失败诊断写入 run item', () => {
  it('失败项带 diagnosis（类别来自契约词表，evidence/recommendations 非空）', async () => {
    api = await startApi({
      engine: createFakeEngine({
        state: {
          outcome: 'unexpected',
          failMessage: "locator.click: Error: strict mode violation: getByText('保存成功') resolved to 5 elements",
          exitCode: 1,
        },
      }),
    });
    const caseId = await createCase({});
    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', { target: { kind: 'case', caseId } });
    const run = await waitTerminal(created.body.data.id);
    expect(run.status).toBe('failed');

    const items = await call<{ data: { items: Record<string, any>[] } }>(
      api.baseUrl,
      'GET',
      `/api/v1/runs/${created.body.data.id}/items`,
    );
    const item = items.body.data.items[0]!;
    expect(item.diagnosis.category).toBe('STRICT_MODE_VIOLATION');
    expect((item.diagnosis.evidence as string[]).length).toBeGreaterThan(0);
    expect((item.diagnosis.recommendations as string[]).length).toBeGreaterThan(0);
  });
});
