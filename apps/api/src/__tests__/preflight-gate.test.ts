/**
 * P1-3 预检门禁端到端（HTTP，plan §5 N6 / §7）：enforce 红灯 422 且不产生 run；warn/off 放行但留痕可回读。
 *
 * 红灯怎么造：预检检查根优先取 RunServiceConfig.repoRoot，其次是 PW_PREFLIGHT_REPO_ROOT
 * （装配层不在本任务改动范围内，这一档就是给 CI/单测把预检指到「另一个目录」用的）。
 * 这里指向一个缺 package.json 的临时目录 —— 正好是案例 A 的「必需文件缺失」。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type TestApi } from './helpers.ts';
import { createFakeEngine } from './fake-engine.ts';

interface ErrorBody {
  error: { code: string; message: string; details?: { path: string; message: string }[] };
}

const dirs: string[] = [];
let api: TestApi | null = null;

function tempRepo(files: Record<string, string>, dirsToMake: string[] = [], gitInit = false): string {
  const root = mkdtempSync(join(tmpdir(), 'pw-preflight-gate-'));
  dirs.push(root);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  for (const name of dirsToMake) mkdirSync(join(root, name), { recursive: true });
  // 健康仓库必须是 git 工作树：否则「忽略检查未执行」会让 repo 腿只能 warn（t14 的防静默绕行）
  if (gitInit) execFileSync('git', ['-C', root, 'init'], { stdio: 'ignore' });
  return root;
}

const HEALTHY_REPO_FILES: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'demo', private: true }),
  'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  'pnpm-lock.yaml': 'lockfileVersion: 9\n',
};

beforeEach(() => {
  // 每个用例自己设置检查根；未设置时 preflightRepoRoot() 会回落到真实仓库（绿灯）
  delete process.env['PW_PREFLIGHT_REPO_ROOT'];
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
    name: '检索客户',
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

describe('预检门禁（HTTP）', () => {
  it('enforce + 红灯 → 422 PREFLIGHT_FAILED，且不产生 run 记录', async () => {
    // 缺 package.json 的目录 = 案例 A 的「必需文件缺失」
    process.env['PW_PREFLIGHT_REPO_ROOT'] = tempRepo({ 'pnpm-workspace.yaml': 'packages:\n' });
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(api);

    const response = await call<ErrorBody>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect(response.status).toBe(422);
    expect(errorCodeOf(response)).toBe('PREFLIGHT_FAILED');
    const details = response.body.error.details ?? [];
    expect(details.some((item) => item.path === 'preflight.repo')).toBe(true);
    expect(details.find((item) => item.path === 'preflight.repo')?.message).toContain('package.json');

    // 不消耗 run 名额、不留「假运行」：列表为空
    const runs = await call<{ data: { items: unknown[] } }>(api.baseUrl, 'GET', '/api/v1/runs');
    expect(runs.body.data.items).toEqual([]);
  });

  it("preflight='warn' + 红灯 → 放行 202，run.preflight 可回读违规明细", async () => {
    process.env['PW_PREFLIGHT_REPO_ROOT'] = tempRepo({ 'pnpm-workspace.yaml': 'packages:\n' });
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { preflight: { mode: 'warn' } },
    });
    expect(created.status).toBe(202);

    const run = await waitTerminal(api, dataOf(created).id);
    expect(run.preflight).toBeDefined();
    expect(run.preflight.mode).toBe('warn');
    expect(run.preflight.verdict).toBe('fail');
    expect(run.preflight.repo.status).toBe('fail');
    expect(run.preflight.fixHints.some((hint: { leg: string }) => hint.leg === 'repo')).toBe(true);
    expect(run.diagnostics.warnings.join('\n')).toContain('预检(warn) 存在红灯');
    // 落库载体不外露：只以 run.preflight 一处出现
    expect(run.diagnostics.preflight).toBeUndefined();
  });

  it("preflight='off' + 红灯 → 放行 202，但结论仍然照跑照存（override 留痕）", async () => {
    process.env['PW_PREFLIGHT_REPO_ROOT'] = tempRepo({ 'pnpm-workspace.yaml': 'packages:\n' });
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
      options: { preflight: { mode: 'off' } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(api, dataOf(created).id);
    expect(run.preflight.mode).toBe('off');
    expect(run.preflight.verdict).toBe('fail');
    expect(run.diagnostics.warnings.join('\n')).toContain('预检(off) 存在红灯');
  });

  it('健康仓库 + enforce → 通过，run.preflight 落 pass（浏览器矩阵未探测只 warn）', async () => {
    process.env['PW_PREFLIGHT_REPO_ROOT'] = tempRepo(HEALTHY_REPO_FILES, ['node_modules'], true);
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(api);

    const created = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/runs', {
      target: { kind: 'case', caseId },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(api, dataOf(created).id);
    expect(run.preflight.verdict).toBe('pass');
    expect(run.preflight.repo.status).toBe('pass');
    expect(run.preflight.deps.status).toBe('pass');
    expect(run.preflight.browser.status).toBe('warn');
    expect(run.preflight.auth.status).toBe('skipped');
    expect(run.preflight.dataset.status).toBe('skip');
    expect(run.diagnostics.warnings.join('\n')).not.toContain('预检(warn) 存在红灯');
  });
});
