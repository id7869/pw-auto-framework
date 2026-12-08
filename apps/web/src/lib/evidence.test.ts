import { describe, expect, it } from 'vitest';
import type { Artifact } from '../api/types.ts';
import {
  classifyEvidenceArtifact,
  countEvidenceParts,
  evidencePreviewActionLabel,
  fetchArtifactText,
  groupEvidenceArtifacts,
  isEvidencePreviewExpanded,
  isTextReadableArtifact,
} from './evidence.ts';

let seq = 0;
function artifact(overrides: Partial<Artifact> & { fileName: string; sha256?: string }): Artifact {
  seq += 1;
  return {
    id: overrides.id ?? `art_${String(seq)}`,
    runId: 'run_1',
    itemKey: overrides.itemKey === undefined ? 'case_1#row:1' : overrides.itemKey,
    kind: overrides.kind ?? 'other',
    fileName: overrides.fileName,
    sizeBytes: overrides.sizeBytes ?? 10,
    sha256: overrides.sha256 ?? 'a'.repeat(64),
    contentType: overrides.contentType ?? 'application/octet-stream',
    createdAt: overrides.createdAt ?? '2026-11-11T02:00:00.000Z',
  };
}

describe('lib/evidence：证据产物分类', () => {
  it('按 kind 与文件名识别证据包 / aria / console / network', () => {
    expect(classifyEvidenceArtifact(artifact({ fileName: 'evidence.zip', kind: 'evidence-bundle' }))).toBe('bundle');
    expect(classifyEvidenceArtifact(artifact({ fileName: 'aria.yml', kind: 'aria-failure' }))).toBe('aria');
    // 官方会把 testInfo.attach 的附件复制成 <附件名>-<hash>.<ext>
    expect(classifyEvidenceArtifact(artifact({ fileName: 'evidence-aria-3f9a.yml' }))).toBe('aria');
    expect(classifyEvidenceArtifact(artifact({ fileName: 'evidence-console-3f9a.txt' }))).toBe('console');
    expect(classifyEvidenceArtifact(artifact({ fileName: 'console.log', kind: 'console' }))).toBe('console');
    expect(classifyEvidenceArtifact(artifact({ fileName: 'evidence-network-3f9a.json' }))).toBe('network');
    expect(classifyEvidenceArtifact(artifact({ fileName: 'network.json', contentType: 'application/json' }))).toBe('network');
  });

  it('非证据产物返回 null（不误分类 trace / 截图 / 报告）', () => {
    expect(classifyEvidenceArtifact(artifact({ fileName: 'trace.zip', kind: 'trace' }))).toBeNull();
    expect(classifyEvidenceArtifact(artifact({ fileName: 'report.json', kind: 'json-report' }))).toBeNull();
    expect(classifyEvidenceArtifact(artifact({ fileName: 'shot.png', kind: 'screenshot' }))).toBeNull();
    expect(classifyEvidenceArtifact(artifact({ fileName: '' }))).toBeNull();
  });

  it('文本可读性：text/* 与文本扩展名可预览，ZIP/图片不可预览', () => {
    expect(isTextReadableArtifact(artifact({ fileName: 'aria.yml', contentType: 'application/yaml' }))).toBe(true);
    expect(isTextReadableArtifact(artifact({ fileName: 'console.txt' }))).toBe(true);
    expect(isTextReadableArtifact(artifact({ fileName: 'network.json', contentType: 'application/json' }))).toBe(true);
    expect(isTextReadableArtifact(artifact({ fileName: 'evidence.zip', contentType: 'application/zip' }))).toBe(false);
    expect(isTextReadableArtifact(artifact({ fileName: 'shot.png', contentType: 'image/png' }))).toBe(false);
  });
});

describe('lib/evidence：按结果项归组', () => {
  it('按 itemKey 归组并把证据包与三块证据分开，统计字节与块数', () => {
    const groups = groupEvidenceArtifacts([
      artifact({ fileName: 'evidence.zip', kind: 'evidence-bundle', sizeBytes: 100, sha256: 'b'.repeat(64) }),
      artifact({ fileName: 'aria.yml', kind: 'aria-failure', contentType: 'application/yaml', sizeBytes: 20, sha256: 'c'.repeat(64) }),
      artifact({ fileName: 'console.txt', sizeBytes: 5, sha256: 'd'.repeat(64) }),
      artifact({ itemKey: 'case_1#row:2', fileName: 'network.json', contentType: 'application/json', sizeBytes: 7, sha256: 'e'.repeat(64) }),
      artifact({ itemKey: null, fileName: 'evidence.zip', kind: 'evidence-bundle', sizeBytes: 30, sha256: 'f'.repeat(64) }),
      artifact({ fileName: 'trace.zip', kind: 'trace', sizeBytes: 999, sha256: '0'.repeat(64) }),
    ]);
    expect(groups.map((group) => group.itemKey)).toEqual(['case_1#row:1', 'case_1#row:2', null]);
    const first = groups[0]!;
    expect(first.bundles).toHaveLength(1);
    expect(first.parts.aria).toHaveLength(1);
    expect(first.parts.console).toHaveLength(1);
    expect(first.parts.network).toHaveLength(0);
    expect(first.totalBytes).toBe(125);
    expect(countEvidenceParts(first)).toBe(2);
    expect(countEvidenceParts(groups[1]!)).toBe(1);
    // 运行级证据（itemKey=null）排在最后
    expect(groups[2]!.bundles).toHaveLength(1);
  });

  it('同 sha256 的重复登记只保留一份（官方复制副本），并让结构化 kind 优先', () => {
    const groups = groupEvidenceArtifacts([
      artifact({ fileName: 'evidence-aria-zzz.yml', kind: 'snapshot', contentType: 'application/yaml', sizeBytes: 20, sha256: 'c'.repeat(64) }),
      artifact({ fileName: 'aria.yml', kind: 'aria-failure', contentType: 'application/yaml', sizeBytes: 20, sha256: 'c'.repeat(64) }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.parts.aria).toHaveLength(1);
    expect(groups[0]!.parts.aria[0]!.fileName).toBe('aria.yml');
  });

  it('没有任何证据产物时返回空数组（调用方据此给空态）', () => {
    expect(groupEvidenceArtifacts([])).toEqual([]);
    expect(groupEvidenceArtifacts([artifact({ fileName: 'trace.zip', kind: 'trace' })])).toEqual([]);
  });
});

describe('lib/evidence：文本读取', () => {
  it('成功读取并返回文本', async () => {
    const result = await fetchArtifactText('/content/1', {
      fetchImpl: (async () => new Response('aria: page\n', { status: 200 })) as typeof fetch,
    });
    expect(result).toEqual({ ok: true, text: 'aria: page\n', truncated: false, message: null });
  });

  it('超过 maxChars 时截断并标记', async () => {
    const result = await fetchArtifactText('/content/1', {
      maxChars: 4,
      fetchImpl: (async () => new Response('0123456789', { status: 200 })) as typeof fetch,
    });
    expect(result.ok).toBe(true);
    expect(result.text).toBe('0123');
    expect(result.truncated).toBe(true);
  });

  it('HTTP 非 2xx / 抛错时返回中文原因而不是抛异常', async () => {
    const notOk = await fetchArtifactText('/content/1', {
      fetchImpl: (async () => new Response('nope', { status: 404 })) as typeof fetch,
    });
    expect(notOk.ok).toBe(false);
    expect(notOk.message).toContain('HTTP 404');
    expect(notOk.message).toContain('重试');

    const thrown = await fetchArtifactText('/content/1', {
      fetchImpl: (async () => {
        throw new Error('网络中断');
      }) as typeof fetch,
    });
    expect(thrown.ok).toBe(false);
    expect(thrown.message).toContain('网络中断');
  });

  it('超时分支：假 fetch 挂起 + 注入短超时 → 中文超时提示且可重试（无真实等待）', async () => {
    const hangingFetch = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal === undefined || signal === null) return;
        signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      })) as unknown as typeof fetch;
    const result = await fetchArtifactText('/content/slow', { fetchImpl: hangingFetch, timeoutMs: 10 });
    expect(result.ok).toBe(false);
    expect(result.message).toContain('超时');
    expect(result.message).toContain('重试');
  });

  it('预览按钮文案：失败态可再点「重试」，成功态才可收起', () => {
    expect(evidencePreviewActionLabel('idle')).toBe('展开查看');
    expect(evidencePreviewActionLabel('loading')).toBe('读取中…');
    expect(evidencePreviewActionLabel('ready')).toBe('收起内容');
    expect(evidencePreviewActionLabel('error')).toBe('重试');
    expect(isEvidencePreviewExpanded('ready')).toBe(true);
    expect(isEvidencePreviewExpanded('error')).toBe(false);
    expect(isEvidencePreviewExpanded('idle')).toBe(false);
  });
});
