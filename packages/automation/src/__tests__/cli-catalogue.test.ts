import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCliCatalogue,
  CLI_CONFIRM_COMMANDS,
  CLI_DENIED_COMMANDS,
  discoverCliCommands,
  getCliCommandCatalogue,
  parseCliHelpCommands,
  resetCliCommandCatalogue,
  snapshotCliCatalogue,
} from '../index.ts';

/**
 * v2 CLI 命令目录（纯单测，不 spawn 官方进程）：
 * - 官方 --help 分组解析；
 * - denied / needsConfirm 分流；
 * - PW_CLI_DISCOVERY=0 走内置快照兜底（source=snapshot）。
 */
const HELP_SAMPLE = [
  'playwright-cli - run playwright mcp commands from terminal',
  '',
  'Core:',
  '  open [url]                  open the browser',
  '  attach [name]               attach to a running playwright browser',
  '  run-code [code]             run playwright code snippet',
  '  install                     initialize workspace',
  '',
  'Network:',
  '  route <pattern>             mock network requests matching a url pattern',
  '  route-list                  list all active network routes',
  '',
  'DevTools:',
  '  show                        show playwright dashboard',
  '  step-over                   step over the next call in the test',
  '',
  'Global options:',
  '  --help [command]            print help',
  '  --json                      output response as JSON',
].join('\n');

afterEach(() => {
  resetCliCommandCatalogue();
});

describe('cli/命令目录（v2）', () => {
  it('parseCliHelpCommands：按分组解析命令，忽略全局选项与说明行', () => {
    const parsed = parseCliHelpCommands(HELP_SAMPLE);
    expect(parsed.commands).toEqual(['open', 'attach', 'run-code', 'install', 'route', 'route-list', 'show', 'step-over']);
    expect(parsed.groups['Network']).toEqual(['route', 'route-list']);
    expect(parsed.groups['Global options']).toBeUndefined();
    expect(parsed.commands).not.toContain('--json');
  });

  it('buildCliCatalogue：deny 优先、confirm 分流、其余进 allow', () => {
    const catalogue = buildCliCatalogue({
      commands: ['open', 'attach', 'route', 'run-code', 'eval', 'install', 'install-browser'],
      source: 'discovered',
    });
    // t16 口径裁定：attach 属特权操作 → needsConfirm（不再因为是官方命令就进 allow）
    expect(catalogue.allow).toEqual(['open', 'route']);
    expect(catalogue.needsConfirm).toEqual(['run-code', 'eval', 'attach', 'detach']);
    expect(catalogue.deny).toEqual([...CLI_DENIED_COMMANDS]);
    expect(catalogue.deny).toEqual(['install', 'install-browser', 'install-deps', 'uninstall', 'config-print']);
    expect(catalogue.source).toBe('discovered');
    expect([...CLI_CONFIRM_COMMANDS]).toEqual(['run-code', 'eval', 'attach', 'detach']);
  });

  it('内置快照覆盖官方 help 的放行命令；attach/detach 走 needsConfirm、config-print 恒 deny', () => {
    const snapshot = snapshotCliCatalogue();
    expect(snapshot.source).toBe('snapshot');
    for (const command of [
      'route','route-list','unroute','resume','show','step-over',
      'recording-start','recording-stop','video-show-actions','webmcp-list','webmcp-call',
    ]) {
      expect(snapshot.allow).toContain(command);
    }
    // t16：attach / detach 是特权命令 → needsConfirm，绝不出现在 allow
    expect(snapshot.needsConfirm).toEqual(['run-code', 'eval', 'attach', 'detach']);
    for (const command of ['attach', 'detach']) {
      expect(snapshot.allow).not.toContain(command);
    }
    // t16：config-print 即使被发现到也恒 deny
    expect(snapshot.deny).toContain('config-print');
    for (const denied of ['install', 'install-browser', 'install-deps', 'uninstall']) {
      expect(snapshot.deny).toContain(denied);
      expect(snapshot.allow).not.toContain(denied);
    }
  });

  it('PW_CLI_DISCOVERY=0：discoverCliCommands 不 spawn，直接返回快照并写入缓存', async () => {
    const catalogue = await discoverCliCommands({ enabled: false });
    expect(catalogue.source).toBe('snapshot');
    expect(catalogue.needsConfirm).toContain('attach');
    expect(getCliCommandCatalogue().source).toBe('snapshot');
  });
});
