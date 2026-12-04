import { getCliCommandCatalogue } from '@pw-auto/automation';
import { afterEach, describe, expect, it } from 'vitest';
import { call, cleanupDir, makeTempDir, startApiIn, type TestApi } from './helpers.ts';

/**
 * t12：CLI 命令面由 automation 动态目录驱动（同源）。
 * 本文件**不注入** surfaces → 使用真实 automation 适配面（CliAdapter.ensureCommandCatalogue）。
 */

const dirs: string[] = [];
const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

interface CommandsPayload {
  allow: string[];
  needsConfirm: string[];
  deny: string[];
  source: 'catalogue' | 'discovered';
  groups?: Record<string, string[]>;
  discovered: { ok: boolean; enabled: boolean; commands: string[] | null; error: { code: string } | null };
  drift: {
    comparable: boolean;
    missingFromOfficial: string[];
    unknownInOfficial: string[];
    contractsSnapshotOnly?: string[];
    counts: { catalogue: number; discovered: number | null };
    note: string;
  };
}

async function open(): Promise<TestApi> {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const api = await startApiIn(dataDir, { engine: null, playwrightCliPath: '' });
  apis.push(api);
  return api;
}

describe('CLI 命令面：automation 动态目录同源（t12）', () => {
  it('allow 含 attach/route/unroute 等新纳管命令；三组与 automation 目录逐项一致；drift.unknownInOfficial=0', async () => {
    const api = await open();
    const response = await call<{ data: CommandsPayload }>(api.baseUrl, 'GET', '/api/v1/cli/commands');
    expect(response.status).toBe(200);
    const data = response.body.data;

    expect(data.source).toBe('discovered');
    expect(data.discovered.ok).toBe(true);
    for (const command of ['route', 'route-list', 'unroute', 'show', 'step-over', 'resume']) {
      expect(data.allow, command).toContain(command);
    }
    // t16 口径裁定：attach / detach 属特权命令 → needsConfirm；config-print 恒 deny
    expect(data.needsConfirm).toEqual(['run-code', 'eval', 'attach', 'detach']);
    expect(data.deny).toEqual(['install', 'install-browser', 'install-deps', 'uninstall', 'config-print']);
    for (const command of ['attach', 'detach']) {
      expect(data.allow, command).not.toContain(command);
    }
    expect(Object.keys(data.groups ?? {}).length).toBeGreaterThan(3);

    // 同源：本进程 automation 缓存目录与 HTTP 返回逐项一致
    const automation = getCliCommandCatalogue();
    expect(automation.source).toBe('discovered');
    expect(data.allow).toEqual([...automation.allow]);
    expect(data.needsConfirm).toEqual([...automation.needsConfirm]);
    expect(data.deny).toEqual([...automation.deny]);

    // drift：目录即官方实测集合 → 未纳管恒为 0；契约离线快照差集单独列出（附解释）
    expect(data.drift.comparable).toBe(true);
    expect(data.drift.unknownInOfficial).toEqual([]);
    // contracts 离线快照只做文档比对：t16 角色口径收敛后差集可以为空（config-print 已并入 deny），
    // 这里不断言“一定要有差集”，只要求字段存在且每条都能说明来源
    expect(Array.isArray(data.drift.contractsSnapshotOnly)).toBe(true);
    for (const command of data.drift.contractsSnapshotOnly ?? []) {
      expect(typeof command).toBe('string');
    }
    expect(data.drift.note).toContain('discoverCliCommands');
  }, 120_000);

  it('exec 判定同源：install 被拒、run-code 无 confirm 被拒、attach 需本机浏览器开关', async () => {
    const api = await open();
    const commands = await call<{ data: CommandsPayload }>(api.baseUrl, 'GET', '/api/v1/cli/commands');
    expect(commands.body.data.source).toBe('discovered');

    const install = await call<{ error: { code: string } }>(api.baseUrl, 'POST', '/api/v1/cli/exec', {
      argv: ['install'],
    });
    expect(install.status).toBe(403);
    expect(install.body.error.code).toBe('CAPABILITY_DISABLED');

    const runCode = await call<{ error: { code: string } }>(api.baseUrl, 'POST', '/api/v1/cli/exec', {
      argv: ['run-code', 'async () => 1'],
    });
    expect(runCode.status).toBe(403);
    expect(runCode.body.error.code).toBe('CAPABILITY_DISABLED');

    // attach 是 needsConfirm（特权命令），本机浏览器总开关的判定更靠前 → 先报 PW_AUTH_ALLOW_LOCAL_BROWSER
    const attach = await call<{ error: { code: string; message: string } }>(api.baseUrl, 'POST', '/api/v1/cli/exec', {
      argv: ['attach'],
    });
    expect(attach.status).toBe(403);
    expect(attach.body.error.code).toBe('CAPABILITY_DISABLED');
    expect(attach.body.error.message).toContain('PW_AUTH_ALLOW_LOCAL_BROWSER');
  }, 120_000);
});
