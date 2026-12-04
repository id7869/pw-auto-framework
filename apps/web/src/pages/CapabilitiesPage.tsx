/**
 * 能力对齐页（v2）：官方对齐度量 / MCP 工具目录 / CLI 命令与漂移。
 *
 * 纪律：
 * - 数据全部来自只读端点（/api/v1/parity、/api/v1/mcp/tools、/api/v1/cli/commands）；
 * - 页面只做展示与计数，不重新分类官方成员、不推断"已对齐"；
 * - 缺口（未归类 / 过期映射 / 漂移）原样呈现，不做美化。
 */
import { useApi } from '../api/context.tsx';
import type {
  CliCommands,
  McpToolCatalogue,
  ParityCounts,
  ParityKind,
  ParityReport,
} from '../api/types.ts';
import { useApiResource } from '../hooks/use-api-resource.ts';
import type { Tone } from '../lib/labels.ts';
import {
  Badge,
  Card,
  ErrorState,
  KeyValueList,
  LoadingState,
  Notice,
  PageHeader,
  PlainText,
  ReloadButton,
  TableWrap,
} from '../components/ui.tsx';

const KIND_LABELS: Readonly<Record<ParityKind, string>> = {
  step: '结构化步骤',
  target: '目标定位',
  runOption: '运行选项',
  caseConfig: '用例级配置',
  mcp: 'MCP 工具面',
  cli: 'CLI 命令面',
  'code-only': '仅代码模式',
  'policy-excluded': '明确不做',
};

const KIND_ORDER: readonly ParityKind[] = [
  'step',
  'target',
  'runOption',
  'caseConfig',
  'mcp',
  'cli',
  'code-only',
  'policy-excluded',
];

/** 对齐结论（纯函数，便于单测）：只根据报告字段给结论，不猜测 */
export function parityStatus(report: ParityReport): { tone: Tone; title: string; detail: string } {
  if (report.unclassified.length > 0 || report.staleEntries.length > 0) {
    return {
      tone: 'danger',
      title: '对齐存在缺口',
      detail:
        '未归类官方成员 ' + String(report.unclassified.length) + ' 项；过期映射 ' + String(report.staleEntries.length) + ' 项',
    };
  }
  if (!report.versionMatches) {
    return {
      tone: 'warning',
      title: '官方版本漂移',
      detail: '清单版本 ' + report.officialVersion + ' 与框架冻结版本 ' + report.expectedVersion + ' 不一致',
    };
  }
  if (report.coverage < 100) {
    return { tone: 'warning', title: '覆盖率未到 100%', detail: '当前覆盖率 ' + String(report.coverage) + '%' };
  }
  return { tone: 'success', title: '官方成员全部已归类', detail: '覆盖率 100%，未归类 0 项，过期映射 0 项' };
}

/** 按承载种类计数（顺序固定，0 也展示） */
export function parityByKindRows(counts: ParityCounts): { kind: ParityKind; label: string; count: number }[] {
  return KIND_ORDER.map((kind) => ({ kind, label: KIND_LABELS[kind], count: counts.byKind[kind] ?? 0 }));
}

/** MCP 来源文案（catalogue = 契约目录；discovered = 会话实测） */
export function mcpSourceLabel(catalogue: McpToolCatalogue): string {
  return catalogue.source === 'discovered'
    ? '会话实测（discovered）：至少一个活动会话回传了官方 tools/list'
    : '契约目录（catalogue）：尚未有活动会话回传官方 tools/list';
}

/** CLI 来源 / 漂移文案 */
export function cliSourceLabel(cli: CliCommands): string {
  return cli.source === 'discovered'
    ? '官方帮助实测（discovered）'
    : '契约目录（catalogue）：未开启或将官方命令探测关闭';
}

export function driftLines(cli: CliCommands): string[] {
  const drift = cli.drift;
  if (drift === undefined) {
    return ['未提供漂移信息（该后端未开启 CLI 发现）'];
  }
  const discoveredCount = drift.counts.discovered === null ? '未探测' : String(drift.counts.discovered) + ' 条';
  const lines: string[] = [];
  lines.push('可比对：' + (drift.comparable ? '是' : '否') + '（契约 ' + String(drift.counts.catalogue) + ' 条 / 实测 ' + discoveredCount + '）');
  lines.push(
    drift.missingFromOfficial.length === 0
      ? '官方已下线的契约命令：无'
      : '官方已下线的契约命令：' + drift.missingFromOfficial.join('、'),
  );
  lines.push(
    drift.unknownInOfficial.length === 0
      ? '契约未纳管的官方命令：无'
      : '契约未纳管的官方命令：' + drift.unknownInOfficial.join('、'),
  );
  lines.push(drift.note);
  return lines;
}

export function CapabilitiesPage() {
  const api = useApi();
  const parity = useApiResource<ParityReport>(() => api.parity(), []);
  const catalogue = useApiResource<McpToolCatalogue>(() => api.mcpTools(), []);
  const cli = useApiResource<CliCommands>(() => api.cliCommands(), []);

  return (
    <div className="page">
      <PageHeader
        title="能力对齐"
        description="官方 @playwright/test 的每个公开成员，要么有结构化承载（步骤 / 定位 / 配置），要么明确登记为「仅代码模式」或「明确不做」。"
        actions={
          <ReloadButton
            onClick={() => {
              parity.reload();
              catalogue.reload();
              cli.reload();
            }}
            label="刷新对齐状态"
          />
        }
      />

      <Card
        title="官方版本与覆盖率"
        description="覆盖率 100% 且未归类 0 项 = 官方公开成员全部已归类（门禁口径）。"
      >
        {parity.loading && parity.data === null ? <LoadingState label="正在读取官方对齐报告…" /> : null}
        {parity.error ? <ErrorState error={parity.error} title="对齐报告读取失败" onRetry={parity.reload} /> : null}
        {parity.data ? <ParityOverview report={parity.data} /> : null}
      </Card>

      {parity.data ? (
        <Card title="承载计数" description="按承载种类计数，另附四面（library / test / mcp / cli）与结构化动作数。">
          <KeyValueList
            items={[
              { label: '官方公开成员总数', value: String(parity.data.counts.officialMembers) },
              { label: '库面成员', value: String(parity.data.counts.libraryMembers) },
              { label: '测试面成员', value: String(parity.data.counts.testMembers) },
              { label: '只能经 MCP 承载', value: String(parity.data.counts.mcpMembers) },
              { label: '只能经 CLI 承载', value: String(parity.data.counts.cliMembers) },
              { label: '结构化动作数', value: String(parity.data.counts.actions) },
              { label: '目标定位族数', value: String(parity.data.counts.targetOps) },
              { label: '官方配置键数', value: String(parity.data.counts.configKeys) },
            ]}
          />
          <TableWrap label="按承载种类计数">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">承载种类</th>
                  <th scope="col">成员数</th>
                </tr>
              </thead>
              <tbody>
                {parityByKindRows(parity.data.counts).map((row) => (
                  <tr key={row.kind}>
                    <td>
                      {row.label} <span className="muted mono">{row.kind}</span>
                    </td>
                    <td>{row.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Card>
      ) : null}

      {parity.data ? (
        <Card
          title="明确不做（policy-excluded）"
          description="每条都必须带中文原因；这里列出官方成员与不做原因，便于逐条复核。"
        >
          <ExclusionsList exclusions={parity.data.exclusions} />
        </Card>
      ) : null}

      <Card title="MCP 工具目录" description="官方 playwright mcp 的工具白名单与 unsafe 段；unsafe 段默认关闭。">
        {catalogue.loading && catalogue.data === null ? <LoadingState label="正在读取 MCP 工具目录…" /> : null}
        {catalogue.error ? <ErrorState error={catalogue.error} title="MCP 工具目录读取失败" onRetry={catalogue.reload} /> : null}
        {catalogue.data ? (
          <>
            <p className="muted">{mcpSourceLabel(catalogue.data)}</p>
            <KeyValueList
              items={[
                { label: '官方版本', value: catalogue.data.officialVersion },
                { label: '默认放行工具', value: String(catalogue.data.catalogue.whitelist.length) + ' 个' },
                { label: 'unsafe 工具', value: String(catalogue.data.catalogue.unsafe.length) + ' 个' },
                { label: 'unsafe 是否开启', value: catalogue.data.unsafe.enabled ? '已开启' : '关闭' },
                { label: '默认能力组', value: catalogue.data.caps.defaults.join('、') },
                { label: '能力组上限（并发会话）', value: String(catalogue.data.caps.maxSessions) },
                { label: '活动会话', value: String(catalogue.data.activeSessions) },
              ]}
            />
            <p className="field-hint">{catalogue.data.unsafe.note}</p>
            <p className="field-label">允许的工具</p>
            <p className="mono break-all">{catalogue.data.catalogue.whitelist.join('、')}</p>
            <p className="field-label">unsafe 工具（需 PW_ENABLE_UNSAFE_TOOLS=1 且每次调用 confirm）</p>
            <p className="mono break-all">{catalogue.data.catalogue.unsafe.join('、')}</p>
            {catalogue.data.discovered ? (
              <p className="muted">
                会话实测到 {String(catalogue.data.discovered.tools.length)} 个工具（{String(catalogue.data.discovered.sessions.length)} 个会话）
              </p>
            ) : (
              <p className="muted">当前没有活动会话回传官方 tools/list，故只展示契约目录。</p>
            )}
          </>
        ) : null}
      </Card>

      <Card title="CLI 命令目录与漂移" description="官方 playwright cli 的 allow / needsConfirm / deny 三类命令，以及契约与实测的差异。">
        {cli.loading && cli.data === null ? <LoadingState label="正在读取 CLI 命令目录…" /> : null}
        {cli.error ? <ErrorState error={cli.error} title="CLI 命令目录读取失败" onRetry={cli.reload} /> : null}
        {cli.data ? (
          <>
            <p className="muted">来源：{cliSourceLabel(cli.data)}</p>
            <KeyValueList
              items={[
                { label: '允许执行', value: String(cli.data.allow.length) + ' 条' },
                { label: '需要确认', value: String(cli.data.needsConfirm.length) + ' 条' },
                { label: '拒绝执行', value: String(cli.data.deny.length) + ' 条' },
              ]}
            />
            <p className="field-label">允许执行</p>
            <p className="mono break-all">{cli.data.allow.join('、')}</p>
            <p className="field-label">需要确认</p>
            <p className="mono break-all">{cli.data.needsConfirm.join('、')}</p>
            <p className="field-label">拒绝执行</p>
            <p className="mono break-all">{cli.data.deny.join('、')}</p>
            <p className="field-label">契约与官方实测的差异</p>
            <ul className="tight-list">
              {driftLines(cli.data).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        ) : null}
      </Card>
    </div>
  );
}

/** 「明确不做」列表（导出供单测直接渲染） */
export function ExclusionsList({ exclusions }: { exclusions: ParityReport['exclusions'] }) {
  if (exclusions.length === 0) {
    return <p className="muted">没有登记为「明确不做」的官方成员。</p>;
  }
  return (
    <ul className="tight-list">
      {exclusions.map((exclusion) => (
        <li key={exclusion.class + '.' + exclusion.member}>
          <code className="mono">
            {exclusion.class}.{exclusion.member}
          </code>
          ：<PlainText text={exclusion.reason} />
        </li>
      ))}
    </ul>
  );
}

/** 对齐概览（导出供单测直接渲染：SSR 下页面主体只呈现加载态） */
export function ParityOverview({ report }: { report: ParityReport }) {
  const status = parityStatus(report);
  return (
    <>
      <Notice tone={status.tone} title={status.title}>
        {status.detail}
      </Notice>
      <KeyValueList
        items={[
          { label: '覆盖率', value: <Badge tone={report.coverage >= 100 ? 'success' : 'warning'}>{String(report.coverage) + '%'}</Badge> },
          { label: '官方版本（清单）', value: report.officialVersion },
          { label: '框架冻结版本', value: report.expectedVersion },
          { label: '版本一致', value: report.versionMatches ? '是' : '否' },
          { label: '运行期探测版本', value: report.runtime.detectedVersion + '（' + (report.runtime.source === 'cli' ? '官方 CLI 探测' : '回退常量') + '）' },
          { label: '清单指纹', value: <span className="mono break-all">{report.fingerprint}</span> },
          { label: '官方类型入口', value: <span className="mono break-all">{report.typesEntry}</span> },
          { label: '未归类', value: String(report.unclassified.length) },
          { label: '过期映射', value: String(report.staleEntries.length) },
          { label: '明确不做', value: String(report.exclusions.length) },
        ]}
      />
      {report.unclassified.length > 0 ? (
        <Notice tone="danger" title="未归类官方成员（门禁必须为空）">
          <ul className="tight-list">
            {report.unclassified.map((member) => (
              <li key={member.class + '.' + member.member}>
                <code className="mono">
                  {member.class}.{member.member}
                </code>
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {report.staleEntries.length > 0 ? (
        <Notice tone="warning" title="映射表里官方已没有的成员（需清理）">
          <ul className="tight-list">
            {report.staleEntries.map((member) => (
              <li key={member.class + '.' + member.member}>
                <code className="mono">
                  {member.class}.{member.member}
                </code>
              </li>
            ))}
          </ul>
        </Notice>
      ) : null}
    </>
  );
}
