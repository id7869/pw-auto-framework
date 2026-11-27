import { describe, expect, it } from 'vitest';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiProvider } from '../../api/context.tsx';
import { Api } from '../../api/endpoints.ts';
import { ApiClient } from '../../api/http.ts';
import type { NlGeneration, NlSource } from '../../api/types.ts';
import { NlTargetEditor, deriveNlTargetState, resolveNlTargetAdapter } from './NlTargetEditor.tsx';

function nlSource(status: NlSource['status'], sourceHash = 'aaaaaaaaaaaaaaaa'): NlSource {
  return {
    text: '打开首页',
    status,
    sourceHash,
    origin: null,
    generatorVersion: null,
    warnings: [],
    lines: [],
    updatedAt: '2026-11-27T02:00:00.000Z',
  };
}

function generation(status: NlGeneration['status'], sourceHash = 'aaaaaaaaaaaaaaaa'): NlGeneration {
  return {
    id: 'gen_1',
    targetKind: 'semantic',
    targetId: 'sem_1',
    generator: 'agent',
    status,
    sourceHash,
    origin: null,
    generatorVersion: null,
    leaseId: null,
    leaseExpiresAt: null,
    leaseAttempts: 0,
    fallback: false,
    caseName: '登录并进入首页',
    nlText: '打开首页',
    datasetColumns: [],
    steps: null,
    code: null,
    warnings: [],
    error: null,
    submittedAt: null,
    acceptedAt: null,
    rejectedAt: null,
    failedAt: null,
    createdAt: '2026-11-27T02:00:00.000Z',
    updatedAt: '2026-11-27T02:00:00.000Z',
  };
}

const api = new Api(
  new ApiClient({
    fetchImpl: (async () =>
      new Response(JSON.stringify({ data: { items: [], nextCursor: null, hasMore: false } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch,
    getRetries: 0,
    sleep: async () => undefined,
  }),
);

function render(node: ReactElement): string {
  return renderToStaticMarkup(<ApiProvider api={api}>{node}</ApiProvider>);
}

describe('components/nl/NlTargetEditor：状态切换（纯函数）', () => {
  it('空文本不可保存/生成，且有阻塞原因', () => {
    expect(deriveNlTargetState({ text: '', savedText: '', source: null, generation: null, busy: false, saving: false })).toMatchObject({
      dirty: false,
      empty: true,
      canSave: false,
      canGenerate: false,
      generateBlockReason: '请先填写业务句子',
    });
  });

  it('有文本且无活跃任务时可保存与生成', () => {
    const state = deriveNlTargetState({
      text: '打开首页',
      savedText: '打开首页',
      source: nlSource('draft'),
      generation: null,
      busy: false,
      saving: false,
    });
    expect(state).toMatchObject({ dirty: false, canSave: true, canGenerate: true, generateBlockReason: null });
  });

  it('文本改动 → dirty；保存中 → 两个动作都不可用', () => {
    expect(
      deriveNlTargetState({
        text: '打开首页\n点击登录',
        savedText: '打开首页',
        source: nlSource('draft'),
        generation: null,
        busy: false,
        saving: false,
      }).dirty,
    ).toBe(true);
    const saving = deriveNlTargetState({
      text: '打开首页',
      savedText: '打开首页',
      source: nlSource('draft'),
      generation: null,
      busy: false,
      saving: true,
    });
    expect(saving.canSave).toBe(false);
    expect(saving.canGenerate).toBe(false);
  });

  it('排队/生成中的任务阻止重复生成', () => {
    const queued = deriveNlTargetState({
      text: '打开首页',
      savedText: '打开首页',
      source: nlSource('draft'),
      generation: generation('queued'),
      busy: false,
      saving: false,
    });
    expect(queued.activeGeneration).toBe(true);
    expect(queued.canGenerate).toBe(false);
    expect(queued.generateBlockReason).toContain('活跃生成任务');

    const ready = deriveNlTargetState({
      text: '打开首页',
      savedText: '打开首页',
      source: nlSource('draft'),
      generation: generation('ready'),
      busy: false,
      saving: false,
    });
    expect(ready.activeGeneration).toBe(false);
    expect(ready.canGenerate).toBe(true);
  });

  it('生成结果与当前文本哈希不一致 → stale；无 NL 源也视为过期', () => {
    expect(
      deriveNlTargetState({
        text: '打开首页',
        savedText: '打开首页',
        source: nlSource('stale', 'bbbbbbbbbbbbbbbb'),
        generation: generation('ready'),
        busy: false,
        saving: false,
      }).stale,
    ).toBe(true);
    expect(
      deriveNlTargetState({
        text: '打开首页',
        savedText: '打开首页',
        source: null,
        generation: generation('ready'),
        busy: false,
        saving: false,
      }).stale,
    ).toBe(true);
    expect(
      deriveNlTargetState({
        text: '打开首页',
        savedText: '打开首页',
        source: nlSource('generated'),
        generation: generation('ready'),
        busy: false,
        saving: false,
      }).stale,
    ).toBe(false);
  });
});

describe('components/nl/NlTargetEditor：目标类型适配', () => {
  it('semantic 目标走 /semantics/{id}/nl 端点', async () => {
    const calls: string[] = [];
    const client = new ApiClient({
      fetchImpl: (async (url: RequestInfo | URL) => {
        calls.push(String(url));
        return new Response(JSON.stringify({ data: { text: 'x' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
      getRetries: 0,
      sleep: async () => undefined,
    });
    const adapter = resolveNlTargetAdapter(new Api(client), 'semantic');
    await adapter.putNl('sem_1', '打开首页');
    await adapter.listGenerations('sem_1');
    await adapter.acceptGeneration('sem_1', 'gen_1', false);
    expect(calls[0]).toBe('/api/v1/semantics/sem_1/nl');
    expect(calls[1]).toContain('/api/v1/semantics/sem_1/nl/generations');
    expect(calls[2]).toContain('/api/v1/semantics/sem_1/nl/generations/gen_1/accept');
  });

  it('case 目标走 /cases/{id}/nl 端点', async () => {
    const calls: string[] = [];
    const client = new ApiClient({
      fetchImpl: (async (url: RequestInfo | URL) => {
        calls.push(String(url));
        return new Response(JSON.stringify({ data: { case: {}, generation: {} } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
      getRetries: 0,
      sleep: async () => undefined,
    });
    const adapter = resolveNlTargetAdapter(new Api(client), 'case');
    await adapter.putNl('case_1', '打开首页');
    await adapter.acceptGeneration('case_1', 'gen_1', false);
    expect(calls[0]).toBe('/api/v1/cases/case_1/nl');
    expect(calls[1]).toContain('/api/v1/cases/case_1/nl/generations/gen_1/accept');
  });
});

describe('components/nl/NlTargetEditor（SSR 渲染）', () => {
  it('未保存目标：提示先保存，空文本时保存按钮禁用', () => {
    const output = render(<NlTargetEditor targetKind="semantic" targetId={null} />);
    expect(output).toContain('业务句子（自然语言）');
    expect(output).toContain('保存业务句子');
    expect(output).toContain('这是 NL 草稿');
    expect(output).toContain('还没有生成任务');
    expect(output).toContain('disabled');
  });

  it('标题/描述/变量插入区可按目标类型覆盖', () => {
    const output = render(
      <NlTargetEditor
        targetKind="semantic"
        targetId={null}
        title="业务句子（草稿）"
        description="一行一句描述业务意图"
        columns={['username']}
        columnsLabel="插入参数"
      />,
    );
    expect(output).toContain('业务句子（草稿）');
    expect(output).toContain('一行一句描述业务意图');
    expect(output).toContain('插入参数');
    expect(output).toContain('{{username}}');
  });
});
