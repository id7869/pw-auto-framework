import { afterEach, describe, expect, it } from 'vitest';
import type { SurfaceBundle } from '@pw-auto/contracts';
import { parseCliHelpCommands } from '../services/cli.ts';
import { call, cleanupDir, makeTempDir, startApiIn, type TestApi } from './helpers.ts';

/**
 * v2 CLI 发现接口（GET /api/v1/cli/commands 的 source / discovered / drift）。
 *
 * 纪律：
 * - allow/needsConfirm/deny 形状与 v1 完全一致；
 * - 未开启 PW_CLI_DISCOVERY（默认）→ source=catalogue 且不 spawn；
 * - 开启后首次调用探测一次并进程内缓存（不重复 spawn）；探测失败回退契约目录并给出原因。
 */

const dirs: string[] = [];
const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

const unavailableSurfaces: SurfaceBundle = {
  agents: null,
  mcp: null,
  cli: null,
  reasons: { cli: '测试：官方 CLI 适配面不可用' },
};

const HELP_TEXT = [
  'Usage: playwright cli <command> [args]',
  '',
  'Commands:',
  '  open            Open a browser page',
  '  click <ref>     Click an element',
  '  goto <url>      Navigate to a url',
  '  brand-new-cmd   A brand new official command',
  '',
  'Options:',
  '  -h, --help      Show this help',
].join('\n');

function fakeCliSurface(counter: { calls: number; argv: string[] }): SurfaceBundle {
  return {
    agents: null,
    mcp: null,
    reasons: {},
    cli: {
      async exec(input) {
        counter.calls += 1;
        counter.argv = [...input.argv];
        return {
          exitCode: 0,
          stdout: HELP_TEXT,
          stderr: '',
          json: null,
          parsed: null,
          durationMs: 1,
          artifacts: [],
        };
      },
    },
  };
}

interface CommandsPayload {
  allow: string[];
  needsConfirm: string[];
  deny: string[];
  source: 'catalogue' | 'discovered';
  discovered: {
    enabled: boolean;
    attempted: boolean;
    ok: boolean;
    commands: string[] | null;
    error: { code: string; message: string } | null;
  };
  drift: {
    comparable: boolean;
    missingFromOfficial: string[];
    unknownInOfficial: string[];
    counts: { catalogue: number; discovered: number | null };
    note: string;
  };
}

async function open(options: { surfaces?: SurfaceBundle; cliDiscovery?: boolean } = {}): Promise<TestApi> {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const api = await startApiIn(dataDir, {
    engine: null,
    playwrightCliPath: '',
    ...(options.surfaces === undefined ? {} : { surfaces: options.surfaces }),
    config: { cliDiscovery: options.cliDiscovery === true },
  });
  apis.push(api);
  return api;
}

describe('CLI 命令目录与官方发现（v2）', () => {
  it('parseCliHelpCommands：忽略 Usage/段标题/选项行，保留命令顺序', () => {
    expect(parseCliHelpCommands(HELP_TEXT)).toEqual(['open', 'click', 'goto', 'brand-new-cmd']);
    // 选项行与空行不产生命令
    expect(parseCliHelpCommands('Options:\n  -h, --help   Show help\n')).toEqual([]);
  });

  it('默认（PW_CLI_DISCOVERY 关闭）：allow/needsConfirm/deny 形状不变，source=catalogue 且不探测', async () => {
    const api = await open({ surfaces: unavailableSurfaces });
    const response = await call<{ data: CommandsPayload }>(api.baseUrl, 'GET', '/api/v1/cli/commands');
    expect(response.status).toBe(200);
    const data = response.body.data;

    expect(data.allow).toContain('goto');
    expect(data.needsConfirm).toContain('attach');
    expect(data.deny).toContain('install');
    expect(data.source).toBe('catalogue');
    expect(data.discovered.enabled).toBe(false);
    expect(data.discovered.attempted).toBe(false);
    expect(data.discovered.commands).toBeNull();
    expect(data.drift.comparable).toBe(false);
    expect(data.drift.counts.catalogue).toBe(data.allow.length + data.needsConfirm.length + data.deny.length);
    expect(data.drift.counts.discovered).toBeNull();
    expect(data.drift.note).toContain('PW_CLI_DISCOVERY');
  });

  it('开启 + 适配面可用：source=discovered，drift 双向差异，且只探测一次（进程内缓存）', async () => {
    const counter = { calls: 0, argv: [] as string[] };
    const api = await open({ surfaces: fakeCliSurface(counter), cliDiscovery: true });

    const first = await call<{ data: CommandsPayload }>(api.baseUrl, 'GET', '/api/v1/cli/commands');
    expect(first.status).toBe(200);
    const data = first.body.data;
    expect(data.source).toBe('discovered');
    expect(data.discovered.enabled).toBe(true);
    expect(data.discovered.attempted).toBe(true);
    expect(data.discovered.ok).toBe(true);
    expect(data.discovered.commands).toEqual(['open', 'click', 'goto', 'brand-new-cmd']);
    expect(counter.argv).toEqual(['--help']);

    expect(data.drift.comparable).toBe(true);
    expect(data.drift.counts.discovered).toBe(4);
    expect(data.drift.unknownInOfficial).toEqual(['brand-new-cmd']);
    expect(data.drift.missingFromOfficial).toContain('pdf');
    expect(data.drift.missingFromOfficial).not.toContain('open');
    // 形状不变：三组命令仍然完整返回
    expect(data.allow.length).toBeGreaterThan(0);
    expect(data.deny).toContain('install');

    const second = await call<{ data: CommandsPayload }>(api.baseUrl, 'GET', '/api/v1/cli/commands');
    expect(second.body.data.source).toBe('discovered');
    // 缓存：两次请求只 spawn 一次
    expect(counter.calls).toBe(1);
  });

  it('开启但适配面不可用：回退契约目录并显式给出原因（不伪装 discovered）', async () => {
    const api = await open({ surfaces: unavailableSurfaces, cliDiscovery: true });
    const response = await call<{ data: CommandsPayload }>(api.baseUrl, 'GET', '/api/v1/cli/commands');
    const data = response.body.data;
    expect(data.source).toBe('catalogue');
    expect(data.discovered.enabled).toBe(true);
    expect(data.discovered.attempted).toBe(true);
    expect(data.discovered.ok).toBe(false);
    expect(data.discovered.error?.code).toBe('NOT_IMPLEMENTED');
    expect(data.drift.comparable).toBe(false);
    expect(data.drift.note).toContain('回退契约目录');
  });
});
