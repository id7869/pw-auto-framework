import { mkdtempSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { ARTIFACT_CONTENT_TYPES } from '@pw-auto/contracts';

import {
  buildEvidenceFixtureLines,
  collectEvidenceFiles,
  EVIDENCE_ATTACHMENT_NAMES,
  EVIDENCE_FILE_NAMES,
  crc32,
  createStoredZip,
  indexRunArtifacts,
  packageEvidenceBundles,
  sanitizeEvidenceItemKey,
  type EngineRunItem,
} from '../index.ts';
import { removeDirWithRetry } from './helpers/fs-cleanup.ts';
import { readStoredZip } from './helpers/zip-read.ts';

const workspaces: string[] = [];

function tempWorkspace(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'pw-auto-evidence-'));
  workspaces.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of workspaces.splice(0)) await removeDirWithRetry(dir);
});

interface ItemOptions {
  itemKey?: string;
  attachments?: { name: string; contentType: string; relPath?: string }[];
}

function runItem(options: ItemOptions = {}): EngineRunItem {
  const itemKey = options.itemKey ?? 'case_1';
  const attachments = (options.attachments ?? []).map((attachment) => ({
    name: attachment.name,
    contentType: attachment.contentType,
    artifactId: null,
    ...(attachment.relPath === undefined ? {} : { relPath: attachment.relPath }),
  }));
  return {
    itemKey,
    caseId: 'case_1',
    rowIndex: null,
    title: '演示用例',
    projectName: 'pw-auto',
    outcome: 'unexpected',
    durationMs: 12,
    attempts: [
      {
        attempt: 0,
        status: 'failed',
        durationMs: 12,
        startTime: '2026-01-01T00:00:00.000Z',
        error: null,
        errorHash: '',
        steps: [],
        attachments,
        stdout: '',
        stderr: '',
        truncated: false,
      },
    ],
  };
}

describe('evidence · ZIP 写入（仅存储、确定性）', () => {
  it('crc32 与已知值一致（空串 / hello）', () => {
    expect(crc32(Buffer.from(''))).toBe(0);
    expect(crc32(Buffer.from('hello'))).toBe(0x3610a686);
  });

  it('条目按名字排序、可被独立读取器解析且 CRC 复核通过（含 UTF-8 文件名）', () => {
    const zip = createStoredZip([
      { name: 'network.json', data: Buffer.from('{"entries":[]}\n', 'utf8') },
      { name: 'aria.yml', data: Buffer.from('- heading \"演示\"\n', 'utf8') },
    ]);
    const entries = readStoredZip(zip);
    expect(entries.map((entry) => entry.name)).toEqual(['aria.yml', 'network.json']);
    expect(entries.every((entry) => entry.crcOk)).toBe(true);
    expect(entries[0]?.data.toString('utf8')).toContain('演示');
  });

  it('同输入两次生成字节完全一致（固定时间戳、固定顺序）', () => {
    const entries = [
      { name: 'console.txt', data: Buffer.from('log\n', 'utf8') },
      { name: 'aria.yml', data: Buffer.from('x\n', 'utf8') },
    ];
    expect(createStoredZip(entries).equals(createStoredZip([...entries].reverse()))).toBe(true);
  });
});

describe('evidence · 附件收集与打包', () => {
  it('只收集 evidence-* 且带 relPath 的附件，按 itemKey 归组', () => {
    const workspace = tempWorkspace();
    const items = [
      runItem({
        attachments: [
          { name: 'evidence-aria', contentType: 'application/yaml', relPath: 'test-results/a/evidence/aria.yml' },
          { name: 'evidence-console', contentType: 'text/plain', relPath: 'test-results/a/evidence/console.txt' },
          { name: 'trace', contentType: 'application/zip', relPath: 'test-results/a/trace.zip' },
          { name: 'evidence-network', contentType: 'application/json' },
        ],
      }),
      runItem({ itemKey: 'case_2' }),
    ];
    const grouped = collectEvidenceFiles(items, workspace);
    expect([...grouped.keys()]).toEqual(['case_1']);
    expect(grouped.get('case_1')?.map((file) => file.name)).toEqual(['evidence-aria', 'evidence-console']);
    expect(grouped.get('case_1')?.[0]?.absolutePath).toBe(path.join(workspace, 'test-results/a/evidence/aria.yml'));
  });

  it('打包：evidence.zip 含 aria/console/network/manifest 四件，成功用例不产出证据包', async () => {
    const workspace = tempWorkspace();
    const evidenceDir = path.join(workspace, 'test-results/demo/evidence');
    await fs.mkdir(evidenceDir, { recursive: true });
    await fs.writeFile(path.join(evidenceDir, 'aria.yml'), '- heading "演示"\n', 'utf8');
    await fs.writeFile(path.join(evidenceDir, 'console.txt'), 'log: hello\n', 'utf8');
    await fs.writeFile(path.join(evidenceDir, 'network.json'), '{"entries":[]}\n', 'utf8');
    await fs.writeFile(path.join(evidenceDir, 'manifest.json'), '{"schemaVersion":1}\n', 'utf8');
    const attachment = (name: string, file: string, contentType: string) => ({
      name,
      contentType,
      relPath: path.relative(workspace, path.join(evidenceDir, file)).split(path.sep).join('/'),
    });
    const failing = runItem({
      attachments: [
        attachment('evidence-aria', 'aria.yml', 'application/yaml'),
        attachment('evidence-console', 'console.txt', 'text/plain'),
        attachment('evidence-network', 'network.json', 'application/json'),
        attachment('evidence-manifest', 'manifest.json', 'application/json'),
      ],
    });
    const passing = runItem({ itemKey: 'case_2' });

    const packaged = await packageEvidenceBundles({ workspaceDir: workspace, items: [failing, passing] });
    expect(packaged.warnings).toEqual([]);
    expect(packaged.bundles).toHaveLength(1);
    const bundle = packaged.bundles[0];
    expect(bundle?.itemKey).toBe('case_1');
    expect(bundle?.relPath).toBe('evidence/case_1/evidence.zip');
    expect(bundle?.entryNames).toEqual(['aria.yml', 'console.txt', 'manifest.json', 'network.json']);
    expect(bundle?.sha256).toMatch(/^[0-9a-f]{64}$/);
    const zip = await fs.readFile(bundle?.absolutePath as string);
    const entries = readStoredZip(zip);
    expect(entries.map((entry) => entry.name)).toEqual(['aria.yml', 'console.txt', 'manifest.json', 'network.json']);
    expect(entries.every((entry) => entry.crcOk)).toBe(true);
    expect(entries.find((entry) => entry.name === 'aria.yml')?.data.toString('utf8')).toContain('演示');

    // 同输入再跑一次：字节与 sha256 不变（可做基线对比）
    const again = await packageEvidenceBundles({ workspaceDir: workspace, items: [failing, passing] });
    expect(again.bundles[0]?.sha256).toBe(bundle?.sha256);
  });

  it('证据附件缺失只记 warning，不产出半成品包', async () => {
    const workspace = tempWorkspace();
    const packaged = await packageEvidenceBundles({
      workspaceDir: workspace,
      items: [runItem({ attachments: [{ name: 'evidence-aria', contentType: 'application/yaml', relPath: 'missing/aria.yml' }] })],
    });
    expect(packaged.bundles).toEqual([]);
    expect(packaged.warnings.join('\n')).toContain('读取证据附件失败');
  });

  it('itemKey 转目录片段：case_1#row:0 → case_1_row_0', () => {
    expect(sanitizeEvidenceItemKey('case_1#row:0')).toBe('case_1_row_0');
  });
});

describe('evidence · 产物分类（contracts ARTIFACT_KINDS v3）', () => {
  it('evidence.zip / aria.yml / merged-report / blob-report 各自归类', async () => {
    const workspace = tempWorkspace();
    const specsDir = path.join(workspace, 'specs');
    const logsDir = path.join(workspace, 'logs');
    const reportPath = path.join(workspace, 'report.json');
    await fs.mkdir(path.join(workspace, 'evidence/case_1'), { recursive: true });
    await fs.mkdir(path.join(workspace, 'test-results/demo/evidence'), { recursive: true });
    await fs.mkdir(path.join(workspace, 'merged-report'), { recursive: true });
    await fs.mkdir(path.join(workspace, 'blob-report'), { recursive: true });
    await fs.mkdir(specsDir, { recursive: true });
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(workspace, 'evidence/case_1/evidence.zip'), createStoredZip([{ name: 'aria.yml', data: Buffer.from('x\n') }]));
    await fs.writeFile(path.join(workspace, 'test-results/demo/evidence/aria.yml'), '- heading "演示"\n', 'utf8');
    await fs.writeFile(path.join(workspace, 'merged-report/index.html'), '<html></html>', 'utf8');
    await fs.writeFile(path.join(workspace, 'blob-report/report.zip'), createStoredZip([{ name: 'x.json', data: Buffer.from('{}') }]));
    await fs.writeFile(path.join(workspace, 'report.json'), '{}', 'utf8');
    await fs.writeFile(path.join(workspace, 'logs/stdout.log'), '', 'utf8');
    await fs.writeFile(path.join(workspace, 'logs/stderr.log'), '', 'utf8');
    await fs.writeFile(path.join(specsDir, 'case_1.spec.ts'), '// spec', 'utf8');

    const indexed = await indexRunArtifacts({
      workspaceDir: workspace,
      reportPath,
      stdoutLogPath: path.join(logsDir, 'stdout.log'),
      stderrLogPath: path.join(logsDir, 'stderr.log'),
      specsDir,
      attachmentItemKeys: new Map<string, string>(),
    });
    const byPath = new Map(indexed.artifacts.map((artifact) => [artifact.relPath, artifact]));
    // t8-F2：content-type 以 contracts ARTIFACT_CONTENT_TYPES 为唯一来源（不再钉死引擎侧分歧）
    expect(byPath.get('evidence/case_1/evidence.zip')?.kind).toBe('evidence-bundle');
    expect(byPath.get('evidence/case_1/evidence.zip')?.contentType).toBe(ARTIFACT_CONTENT_TYPES['evidence-bundle']);
    expect(byPath.get('test-results/demo/evidence/aria.yml')?.kind).toBe('aria-failure');
    expect(byPath.get('test-results/demo/evidence/aria.yml')?.contentType).toBe(ARTIFACT_CONTENT_TYPES['aria-failure']);
    expect(byPath.get('merged-report/index.html')?.kind).toBe('merged-html-report');
    expect(byPath.get('merged-report/index.html')?.contentType).toBe(ARTIFACT_CONTENT_TYPES['merged-html-report']);
    expect(byPath.get('blob-report/report.zip')?.contentType).toBe('application/zip');
    expect(byPath.get('report.json')?.kind).toBe('json-report');
    expect(byPath.get('report.json')?.contentType).toBe(ARTIFACT_CONTENT_TYPES['json-report']);
  });

  it('快照类产物的 content-type 同样取自 contracts（text/yaml，不是引擎自定的 application/yaml）', async () => {
    const workspace = tempWorkspace();
    const specsDir = path.join(workspace, 'specs');
    const logsDir = path.join(workspace, 'logs');
    await fs.mkdir(path.join(workspace, '.playwright-cli'), { recursive: true });
    await fs.mkdir(specsDir, { recursive: true });
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(workspace, '.playwright-cli/page-1.yml'), 'title: demo\n', 'utf8');
    await fs.writeFile(path.join(workspace, 'snapshot.yml'), 'title: plain\n', 'utf8');
    await fs.writeFile(path.join(workspace, 'report.json'), '{}', 'utf8');
    await fs.writeFile(path.join(logsDir, 'stdout.log'), 'out', 'utf8');
    await fs.writeFile(path.join(logsDir, 'stderr.log'), 'err', 'utf8');
    const indexed = await indexRunArtifacts({
      workspaceDir: workspace,
      reportPath: path.join(workspace, 'report.json'),
      stdoutLogPath: path.join(logsDir, 'stdout.log'),
      stderrLogPath: path.join(logsDir, 'stderr.log'),
      specsDir,
      attachmentItemKeys: new Map<string, string>(),
    });
    const byPath = new Map(indexed.artifacts.map((artifact) => [artifact.relPath, artifact]));
    expect(byPath.get('.playwright-cli/page-1.yml')?.kind).toBe('snapshot');
    expect(byPath.get('.playwright-cli/page-1.yml')?.contentType).toBe(ARTIFACT_CONTENT_TYPES['snapshot']);
    expect(byPath.get('snapshot.yml')?.contentType).toBe(ARTIFACT_CONTENT_TYPES['snapshot']);
    expect(ARTIFACT_CONTENT_TYPES['aria-failure']).toBe('text/yaml');
  });

  it('t8-F1：附件名/文件名由常量插值生成 —— 模板包含每个常量值，漏改常量会红', () => {
    const source = buildEvidenceFixtureLines({ caseId: 'case_1', caseName: '演示用例' }).join('\n');
    for (const value of Object.values(EVIDENCE_ATTACHMENT_NAMES)) {
      expect(source, `模板缺少附件名常量值：${value}`).toContain(`'${value}'`);
    }
    for (const value of Object.values(EVIDENCE_FILE_NAMES)) {
      expect(source, `模板缺少文件名常量值：${value}`).toContain(`'${value}'`);
    }
    // 更强的绑定：每个证据槽的「附件名 + 文件名」必须成对出现（避免只改一处）
    const slots = ['aria', 'console', 'network', 'manifest'] as const;
    for (const slot of slots) {
      expect(source).toContain(`'${EVIDENCE_ATTACHMENT_NAMES[slot]}', '${EVIDENCE_FILE_NAMES[slot]}'`);
    }
    // aria 的 contentType 也取自 contracts（单一来源）
    expect(source).toContain(`'${ARTIFACT_CONTENT_TYPES['aria-failure']}'`);
  });

  it('mergedReportDir 显式指定时按绝对目录识别 merged-html-report', async () => {
    const workspace = tempWorkspace();
    const specsDir = path.join(workspace, 'specs');
    const logsDir = path.join(workspace, 'logs');
    const mergedDir = path.join(workspace, 'custom-merged');
    await fs.mkdir(mergedDir, { recursive: true });
    await fs.mkdir(specsDir, { recursive: true });
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(mergedDir, 'index.html'), '<html></html>', 'utf8');
    await fs.writeFile(path.join(workspace, 'report.json'), '{}', 'utf8');
    await fs.writeFile(path.join(logsDir, 'stdout.log'), '', 'utf8');
    await fs.writeFile(path.join(logsDir, 'stderr.log'), '', 'utf8');
    const indexed = await indexRunArtifacts({
      workspaceDir: workspace,
      reportPath: path.join(workspace, 'report.json'),
      stdoutLogPath: path.join(logsDir, 'stdout.log'),
      stderrLogPath: path.join(logsDir, 'stderr.log'),
      specsDir,
      mergedReportDir: mergedDir,
      attachmentItemKeys: new Map<string, string>(),
    });
    expect(indexed.artifacts.find((artifact) => artifact.relPath === 'custom-merged/index.html')?.kind).toBe('merged-html-report');
  });
});
describe('evidence · 空证据占位与 0 字节兜底（A5-1：所有产物 >0 字节）', () => {
  it('三种证据都有非空兜底（console / aria / network），不再产出 0 字节文件', () => {
    const source = buildEvidenceFixtureLines({ caseId: 'case_1', caseName: '演示用例' }).join('\n');
    // console：空输出写显式占位
    expect(source).toContain("'(no console output)'");
    // aria：无访问树 / 抓取失败写占位
    expect(source).toContain("'# (empty aria snapshot)'");
    expect(source).toContain('aria.trim()');
    // network：空 entries 也是结构化 JSON（非空字节）
    expect(source).toContain('JSON.stringify({ entries: networkEntries }, null, 2)');
    expect(Buffer.byteLength(JSON.stringify({ entries: [] }, null, 2) + '\n')).toBeGreaterThan(0);
    // manifest 恒为结构化内容
    expect(source).toContain('JSON.stringify(manifest, null, 2)');
  });

  it('索引跳过 0 字节证据文件（evidence/ 原始证据 + attachments/evidence-* 附件），非证据空文件照旧登记', async () => {
    const workspace = tempWorkspace();
    const specsDir = path.join(workspace, 'specs');
    const logsDir = path.join(workspace, 'logs');
    await fs.mkdir(path.join(workspace, 'test-results/demo/evidence'), { recursive: true });
    await fs.mkdir(path.join(workspace, 'test-results/demo/attachments'), { recursive: true });
    await fs.mkdir(path.join(workspace, 'evidence/case_1'), { recursive: true });
    await fs.mkdir(specsDir, { recursive: true });
    await fs.mkdir(logsDir, { recursive: true });
    await fs.writeFile(path.join(workspace, 'test-results/demo/evidence/console.txt'), '', 'utf8');
    await fs.writeFile(path.join(workspace, 'test-results/demo/attachments/evidence-console-abc.txt'), '', 'utf8');
    await fs.writeFile(path.join(workspace, 'test-results/demo/attachments/evidence-aria-abc.yml'), '', 'utf8');
    await fs.writeFile(path.join(workspace, 'evidence/case_1/evidence.zip'), '');
    await fs.writeFile(path.join(workspace, 'logs/stdout.log'), '', 'utf8');
    await fs.writeFile(path.join(workspace, 'logs/stderr.log'), '', 'utf8');
    await fs.writeFile(path.join(workspace, 'report.json'), '{}', 'utf8');

    const indexed = await indexRunArtifacts({
      workspaceDir: workspace,
      reportPath: path.join(workspace, 'report.json'),
      stdoutLogPath: path.join(logsDir, 'stdout.log'),
      stderrLogPath: path.join(logsDir, 'stderr.log'),
      specsDir,
      attachmentItemKeys: new Map<string, string>(),
    });
    const paths = indexed.artifacts.map((artifact) => artifact.relPath);
    expect(paths).not.toContain('test-results/demo/evidence/console.txt');
    expect(paths).not.toContain('test-results/demo/attachments/evidence-console-abc.txt');
    expect(paths).not.toContain('test-results/demo/attachments/evidence-aria-abc.yml');
    expect(paths).not.toContain('evidence/case_1/evidence.zip');
    // 非证据的空文件行为不变（仍登记），只兜底证据文件
    expect(paths).toContain('logs/stdout.log');
    expect(indexed.artifacts.every((artifact) => artifact.sizeBytes > 0)).toBe(false);
    expect(indexed.warnings.filter((warning) => warning.includes('证据文件为空（0 字节）')).length).toBe(4);
  });
});

