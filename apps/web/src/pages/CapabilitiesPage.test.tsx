import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiProvider } from '../api/context.tsx';
import { Api } from '../api/endpoints.ts';
import { ApiClient } from '../api/http.ts';
import type { CliCommands, McpToolCatalogue, ParityReport } from '../api/types.ts';
import {
  CapabilitiesPage,
  ExclusionsList,
  ParityOverview,
  cliSourceLabel,
  driftLines,
  mcpSourceLabel,
  parityByKindRows,
  parityStatus,
} from './CapabilitiesPage.tsx';

const parity: ParityReport = {
  officialVersion: '1.65.0',
  expectedVersion: '1.65.0',
  versionMatches: true,
  coverage: 100,
  unclassified: [],
  staleEntries: [],
  exclusions: [{ class: 'Page', member: 'pause', reason: 'pause 会挂起会话等待人工恢复，框架禁止使用' }],
  counts: {
    officialMembers: 900,
    libraryMembers: 800,
    testMembers: 100,
    mcpMembers: 14,
    cliMembers: 2,
    byKind: {
      step: 72,
      target: 12,
      runOption: 20,
      caseConfig: 12,
      mcp: 14,
      cli: 2,
      'code-only': 780,
      'policy-excluded': 1,
    },
    actions: 72,
    targetOps: 8,
    configKeys: 85,
  },
  fingerprint: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  typesEntry: 'node_modules/@playwright/test/index.d.ts',
  runtime: { detectedVersion: '1.65.0', source: 'cli' },
};

const catalogue: McpToolCatalogue = {
  source: 'catalogue',
  officialVersion: '1.65.0',
  catalogue: { whitelist: ['browser_navigate', 'browser_click'], unsafe: ['browser_run_code'] },
  discovered: null,
  caps: { available: ['testing', 'storage', 'network', 'vision'], defaults: ['testing', 'storage', 'network'], maxSessions: 4, visionRequiresUnsafe: true },
  unsafe: { enabled: false, names: ['browser_run_code'], note: 'unsafe 段默认关闭：需 PW_ENABLE_UNSAFE_TOOLS=1' },
  activeSessions: 0,
};

const cli: CliCommands = {
  allow: ['open', 'goto', 'screenshot'],
  needsConfirm: ['run-code', 'attach'],
  deny: ['install'],
  source: 'catalogue',
  discovered: { ok: false, enabled: false, attempted: false, commands: null, error: null },
  drift: {
    comparable: true,
    missingFromOfficial: [],
    unknownInOfficial: ['brand-new-command'],
    counts: { catalogue: 6, discovered: 3 },
    note: '未开启官方 CLI 探测：来源为契约目录',
  },
};

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

const api = new Api(
  new ApiClient({
    fetchImpl: (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/api/v1/parity')) return jsonResponse(parity);
      if (url.includes('/api/v1/mcp/tools')) return jsonResponse(catalogue);
      if (url.includes('/api/v1/cli/commands')) return jsonResponse(cli);
      return jsonResponse({ items: [], nextCursor: null, hasMore: false });
    }) as typeof fetch,
    getRetries: 0,
    sleep: async () => undefined,
  }),
);

describe('pages/CapabilitiesPage：纯函数口径', () => {
  it('对齐结论：缺口 / 漂移 / 覆盖率 / 全绿', () => {
    expect(parityStatus(parity).tone).toBe('success');
    expect(parityStatus(parity).detail).toContain('覆盖率 100%');
    expect(parityStatus({ ...parity, versionMatches: false }).title).toBe('官方版本漂移');
    expect(parityStatus({ ...parity, coverage: 99 }).title).toBe('覆盖率未到 100%');
    expect(
      parityStatus({ ...parity, unclassified: [{ class: 'Locator', member: 'newThing' }] }).title,
    ).toBe('对齐存在缺口');
    expect(
      parityStatus({
        ...parity,
        staleEntries: [{ class: 'Locator', member: 'oldThing' }],
      }).tone,
    ).toBe('danger');
  });

  it('按承载种类计数固定顺序且缺省补 0', () => {
    const rows = parityByKindRows({ ...parity.counts, byKind: { step: 72 } as ParityReport['counts']['byKind'] });
    expect(rows).toHaveLength(8);
    expect(rows[0]).toMatchObject({ kind: 'step', count: 72 });
    expect(rows[1]).toMatchObject({ kind: 'target', count: 0 });
    expect(rows[7]).toMatchObject({ kind: 'policy-excluded', count: 0 });
  });

  it('MCP / CLI 来源与漂移文案不夸大', () => {
    expect(mcpSourceLabel(catalogue)).toContain('契约目录');
    expect(mcpSourceLabel({ ...catalogue, source: 'discovered' })).toContain('会话实测');
    expect(cliSourceLabel(cli)).toContain('契约目录');
    const lines = driftLines(cli);
    expect(lines[0]).toContain('契约 6 条');
    expect(lines[0]).toContain('实测 3 条');
    expect(lines.some((line) => line.includes('brand-new-command'))).toBe(true);
    expect(driftLines({ allow: [], needsConfirm: [], deny: [] })[0]).toContain('未提供漂移信息');
  });
});

describe('pages/CapabilitiesPage：SSR 渲染', () => {
  it('页面骨架：标题、三块内容与加载态', () => {
    const html = renderToStaticMarkup(
      <ApiProvider api={api}>
        <CapabilitiesPage />
      </ApiProvider>,
    );
    expect(html).toContain('能力对齐');
    expect(html).toContain('官方版本与覆盖率');
    expect(html).toContain('MCP 工具目录');
    expect(html).toContain('CLI 命令目录与漂移');
    expect(html).toContain('正在读取官方对齐报告…');
    expect(html).toContain('正在读取 MCP 工具目录…');
    expect(html).toContain('正在读取 CLI 命令目录…');
    expect(html).toContain('刷新对齐状态');
  });

  it('对齐概览：覆盖率、指纹、明确不做的中文原因', () => {
    const html = renderToStaticMarkup(<ParityOverview report={parity} />);
    expect(html).toContain('官方成员全部已归类');
    expect(html).toContain('100%');
    expect(html).toContain(parity.fingerprint);
    expect(html).toContain('官方 CLI 探测');
  });

  it('明确不做列表：中文原因原样展示', () => {
    const html = renderToStaticMarkup(<ExclusionsList exclusions={parity.exclusions} />);
    expect(html).toContain('Page.pause');
    expect(html).toContain('pause 会挂起会话等待人工恢复，框架禁止使用');
    expect(renderToStaticMarkup(<ExclusionsList exclusions={[]} />)).toContain('没有登记为');
  });
});
