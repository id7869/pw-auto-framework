/**
 * 通用 NL 目标编辑器（v5）：用例与业务语义共用同一套业务句子编辑 + 生成任务闭环。
 *
 * 单一实现纪律（captain 2026-11-27）：语义 NL 面板必须复用本组件，禁止复制第二套。
 * - 目标类型差异（case / semantic）只在内部适配层 resolveNlTargetAdapter 分支，
 *   路由与服务端行为完全同构（GET/PUT /{target}/nl、POST/GET …/nl/generations、accept|reject|cancel）。
 * - 本组件只渲染服务端返回的 NL/生成结果；不内置模型、不伪造状态（与 NlCaseEditor 原纪律一致）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useApi } from '../../api/context.tsx';
import type { Api } from '../../api/endpoints.ts';
import type { ApiErrorInfo, ApiResult } from '../../api/http.ts';
import type { NlGeneration, NlSource, PageResult } from '../../api/types.ts';
import {
  NL_EXTERNAL_AGENT_NOTE,
  NL_LINE_KIND_LABELS,
  NL_STATUS_LABELS,
  NL_STATUS_TONES,
} from '../../lib/labels.ts';
import type { Tone } from '../../lib/labels.ts';
import { isGenerationActive, isGenerationStale } from '../../lib/nl.ts';
import { Badge, Card, EmptyState, Notice, PlainText } from '../ui.tsx';
import { NlTextEditor } from './NlTextEditor.tsx';
import { NlGenerationPanel } from './NlGenerationPanel.tsx';

export type NlTargetKind = 'case' | 'semantic';

/** 父级保存自身资源后的落点：targetId 用于后续 PUT；nlSaved=true 表示 NL 已随创建请求写入 */
export interface NlTargetSavePlan {
  targetId: string | null;
  nlSaved?: boolean;
}

export interface NlTargetEditorProps {
  targetKind: NlTargetKind;
  /** 目标 id；null = 目标尚未创建（此时必须提供 ensureTarget） */
  targetId: string | null;
  /** 首次展示的文本（通常来自资源本身的 nl.text） */
  initialText?: string;
  /** 可插入的变量名（用例 = 数据集列；语义 = 已声明参数名） */
  columns?: string[];
  /** 变量插入区标题（默认「插入数据集列」） */
  columnsLabel?: string;
  disabled?: boolean;
  title?: string;
  description?: string;
  /** 保存前：父级先保存自身资源；返回 null 表示中止（例如已跳转） */
  ensureTarget?: (text: string) => Promise<NlTargetSavePlan | null>;
  onSaved?: (payload: { targetId: string; source: NlSource | null }) => void;
  onAccepted?: (payload: { generation: NlGeneration; source: NlSource | null }) => void;
  /** 标题栏右侧额外按钮（例如「带数据集校验」「运行」） */
  extraActions?: ReactNode;
  /** 业务句子卡片底部插槽（例如用例的数据集选择器） */
  children?: ReactNode;
  /** 生成按钮文案（默认为「生成步骤（agent）」） */
  generateLabel?: string;
  /**
   * 父级页头「保存」按钮复用同一保存逻辑（v5 集成修复）。
   * 用例新建时页头保存必须一并写入业务句子，否则会创建出「没有 NL 文本」的用例，
   * 编辑页随即退回结构化编辑器（业务句子丢失）。
   */
  registerSave?: (save: (() => Promise<void>) | null) => void;
}

/** 目标类型 → 端点适配（唯一的 case/semantic 分支点） */
export interface NlTargetAdapter {
  getNl: (id: string) => Promise<ApiResult<NlSource>>;
  putNl: (id: string, text: string) => Promise<ApiResult<NlSource>>;
  listGenerations: (id: string) => Promise<ApiResult<PageResult<NlGeneration>>>;
  createGeneration: (id: string, force: boolean) => Promise<ApiResult<NlGeneration>>;
  getGeneration: (id: string, generationId: string) => Promise<ApiResult<NlGeneration>>;
  acceptGeneration: (
    id: string,
    generationId: string,
    force: boolean,
  ) => Promise<ApiResult<NlGeneration>>;
  rejectGeneration: (id: string, generationId: string, reason: string) => Promise<ApiResult<NlGeneration>>;
  cancelGeneration: (id: string, generationId: string) => Promise<ApiResult<NlGeneration>>;
}

export function resolveNlTargetAdapter(api: Api, targetKind: NlTargetKind): NlTargetAdapter {
  if (targetKind === 'semantic') {
    return {
      getNl: (id) => api.getSemanticNl(id),
      putNl: (id, text) => api.putSemanticNl(id, text),
      listGenerations: (id) => api.listSemanticNlGenerations(id, { limit: 10 }),
      createGeneration: (id, force) => api.createSemanticNlGeneration(id, { generator: 'agent', force }),
      getGeneration: (id, generationId) => api.getSemanticNlGeneration(id, generationId),
      acceptGeneration: async (id, generationId, force) => {
        const result = await api.acceptSemanticNlGeneration(id, generationId, { force });
        return result.ok ? { ok: true, data: result.data.generation } : result;
      },
      rejectGeneration: (id, generationId, reason) => api.rejectSemanticNlGeneration(id, generationId, reason),
      cancelGeneration: (id, generationId) => api.cancelSemanticNlGeneration(id, generationId),
    };
  }
  return {
    getNl: (id) => api.getCaseNl(id),
    putNl: (id, text) => api.putCaseNl(id, text),
    listGenerations: (id) => api.listNlGenerations(id, { limit: 10 }),
    createGeneration: (id, force) => api.createNlGeneration(id, { generator: 'agent', force }),
    getGeneration: (id, generationId) => api.getNlGeneration(id, generationId),
    acceptGeneration: async (id, generationId, force) => {
      const result = await api.acceptNlGeneration(id, generationId, { force, code: false });
      return result.ok ? { ok: true, data: result.data.generation } : result;
    },
    rejectGeneration: (id, generationId, reason) => api.rejectNlGeneration(id, generationId, reason),
    cancelGeneration: (id, generationId) => api.cancelNlGeneration(id, generationId),
  };
}

export interface NlTargetStateInput {
  text: string;
  savedText: string;
  source: NlSource | null;
  generation: NlGeneration | null;
  busy: boolean;
  saving: boolean;
}

export interface NlTargetState {
  /** 文本有未保存修改 */
  dirty: boolean;
  empty: boolean;
  /** 生成结果相对当前文本已过期 */
  stale: boolean;
  /** 存在排队/生成中的任务（前端轮询） */
  activeGeneration: boolean;
  canSave: boolean;
  canGenerate: boolean;
  generateBlockReason: string | null;
}

/** 纯函数：编辑器按钮可用性与状态切换（供单测直接断言） */
export function deriveNlTargetState(input: NlTargetStateInput): NlTargetState {
  const dirty = input.text !== input.savedText;
  const empty = input.text.trim() === '';
  const activeGeneration = input.generation !== null && isGenerationActive(input.generation.status);
  const stale = isGenerationStale(input.generation, input.source);
  const disabled = input.busy || input.saving;
  let generateBlockReason: string | null = null;
  if (disabled) generateBlockReason = '正在处理上一个操作';
  else if (activeGeneration) generateBlockReason = '已有活跃生成任务（排队/生成中）';
  else if (empty) generateBlockReason = '请先填写业务句子';
  return {
    dirty,
    empty,
    stale,
    activeGeneration,
    canSave: !disabled && !empty,
    canGenerate: generateBlockReason === null,
    generateBlockReason,
  };
}

const EMPTY_GENERATIONS: PageResult<NlGeneration> = { items: [], nextCursor: null, hasMore: false };

interface NoticeState {
  tone: Tone;
  title: string;
  text: string;
}

export function NlTargetEditor({
  targetKind,
  targetId,
  initialText = '',
  columns = [],
  columnsLabel,
  disabled,
  title,
  description,
  ensureTarget,
  onSaved,
  onAccepted,
  extraActions,
  children,
  generateLabel = '生成步骤（agent）',
  registerSave,
}: NlTargetEditorProps) {
  const api = useApi();
  const adapter = useMemo(() => resolveNlTargetAdapter(api, targetKind), [api, targetKind]);

  const [text, setText] = useState(initialText);
  const [savedText, setSavedText] = useState(initialText);
  /** ensureTarget 创建出的目标 id：同一组件实例后续保存/生成都用它，避免重复创建资源 */
  const [resolvedTargetId, setResolvedTargetId] = useState<string | null>(null);
  const [source, setSource] = useState<NlSource | null>(null);
  const [sourceLoaded, setSourceLoaded] = useState(targetId === null);
  const [sourceError, setSourceError] = useState<ApiErrorInfo | null>(null);
  const [generation, setGeneration] = useState<NlGeneration | null>(null);
  const [saving, setSaving] = useState(false);
  const [genBusy, setGenBusy] = useState(false);
  const [genError, setGenError] = useState<ApiErrorInfo | null>(null);
  const [saveError, setSaveError] = useState<ApiErrorInfo | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [acceptForce, setAcceptForce] = useState(false);

  const state = deriveNlTargetState({ text, savedText, source, generation, busy: genBusy, saving });
  const busy = saving || genBusy;
  /** 当前生效的目标 id：父级传入的 targetId 优先；否则用本实例创建出来的 id */
  const activeTargetId = targetId ?? resolvedTargetId;

  const refreshSource = async (): Promise<NlSource | null> => {
    if (activeTargetId === null) return null;
    const result = await adapter.getNl(activeTargetId);
    if (result.ok) {
      setSource(result.data);
      return result.data;
    }
    if (result.error.code !== 'NOT_FOUND') setSourceError(result.error);
    return null;
  };


  // 目标切换 / 首次加载：读 NL 与最近一次活跃或待验收任务
  useEffect(() => {
    setText(initialText);
    setSavedText(initialText);
    setSource(null);
    setSourceError(null);
    setGeneration(null);
    setGenError(null);
    setAcceptForce(false);
    setSourceLoaded(targetId === null);
    if (targetId === null) return;
    let alive = true;
    void adapter.getNl(targetId).then((result) => {
      if (!alive) return;
      if (result.ok) {
        setSource(result.data);
        setText(result.data.text);
        setSavedText(result.data.text);
      } else if (result.error.code !== 'NOT_FOUND') {
        // 404 = 还没有 NL 文本（草稿态），不算错误
        setSourceError(result.error);
      }
      setSourceLoaded(true);
    });
    void adapter.listGenerations(targetId).then((result) => {
      if (!alive || !result.ok) return;
      const latest = result.data.items.find(
        (item) => item.status === 'queued' || item.status === 'running' || item.status === 'ready',
      );
      if (latest) setGeneration(latest);
    });
    return () => {
      alive = false;
    };
    // initialText 只在目标切换时作为初值；后续由服务端读回为准
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, targetId]);

  // 轮询（queued/running）：失败退避，不伪造状态
  useEffect(() => {
    if (activeTargetId === null || generation === null) return;
    if (!isGenerationActive(generation.status)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async (): Promise<void> => {
      if (cancelled) return;
      const result = await adapter.getGeneration(activeTargetId, generation.id);
      if (cancelled) return;
      if (result.ok) {
        setGeneration(result.data);
        if (isGenerationActive(result.data.status)) {
          timer = setTimeout(() => void tick(), 2000);
        } else {
          void refreshSource();
        }
      } else {
        setGenError(result.error);
        timer = setTimeout(() => void tick(), 5000);
      }
    };
    timer = setTimeout(() => void tick(), 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // refreshSource 只依赖 targetId/adapter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adapter, activeTargetId, generation?.id, generation?.status]);

  /** 先让父级保存目标资源，再按需 PUT NL；返回可用于生成任务的 id */
  const ensureSaved = async (): Promise<{ targetId: string; source: NlSource | null } | null> => {
    setSaveError(null);
    setNotice(null);
    if (state.empty) {
      setSaveError({ code: 'VALIDATION_FAILED', message: '业务句子不能为空，请至少写一句业务描述' });
      return null;
    }
    setSaving(true);
    let id = activeTargetId;
    let nlSaved = false;
    // 目标已解析（父级传入或本实例创建过）时不再调用 ensureTarget，避免重复创建资源
    if (ensureTarget && id === null) {
      const plan = await ensureTarget(text);
      if (!plan) {
        setSaving(false);
        return null;
      }
      if (plan.targetId !== null) {
        id = plan.targetId;
        setResolvedTargetId(plan.targetId);
      }
      nlSaved = plan.nlSaved === true;
    }
    if (id === null) {
      setSaving(false);
      setSaveError({
        code: 'VALIDATION_FAILED',
        message: '请先保存目标资源（例如填写名称并保存）后再保存业务句子',
      });
      return null;
    }
    let nextSource = source;
    if (!nlSaved) {
      const result = await adapter.putNl(id, text);
      if (!result.ok) {
        setSaving(false);
        setSaveError(result.error);
        return null;
      }
      nextSource = result.data;
      setSource(result.data);
    }
    setSavedText(text);
    setSaving(false);
    onSaved?.({ targetId: id, source: nextSource });
    return { targetId: id, source: nextSource };
  };

  const handleSave = async (): Promise<void> => {
    const saved = await ensureSaved();
    if (!saved) return;
    setNotice({ tone: 'success', title: '保存成功', text: '业务句子已保存；生成并接受后才会成为可执行的 steps。' });
  };

  // 父级页头「保存」：注册一个始终调用最新 handleSave 的稳定闭包（依赖里不放 handleSave，避免每次渲染重注册）
  const saveHandlerRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    saveHandlerRef.current = handleSave;
  });
  useEffect(() => {
    if (registerSave === undefined) return;
    registerSave(() => saveHandlerRef.current());
    return () => {
      registerSave(null);
    };
  }, [registerSave]);

  const createGeneration = async (targetIdValue: string, force: boolean): Promise<void> => {
    setGenError(null);
    setGenBusy(true);
    const result = await adapter.createGeneration(targetIdValue, force);
    setGenBusy(false);
    if (result.ok) {
      setGeneration(result.data);
      setNotice({
        tone: 'info',
        title: '生成任务已创建',
        text: '等待外部 coding agent 领取并提交生成结果；本框架不内置模型，页面会自动轮询状态。',
      });
      await refreshSource();
    } else {
      setGenError(result.error);
    }
  };

  const handleGenerate = async (): Promise<void> => {
    if (activeTargetId === null && !ensureTarget) {
      setNotice({ tone: 'warning', title: '尚未保存', text: '请先保存目标资源与业务句子，再创建生成任务。' });
      return;
    }
    if (state.activeGeneration) {
      setNotice({ tone: 'warning', title: '已有活跃生成任务', text: '请等待当前任务完成或先取消。' });
      return;
    }
    // 文本有改动或目标尚未落库时先保存（生成任务必须绑定已保存的文本哈希）
    if (activeTargetId === null || state.dirty) {
      const saved = await ensureSaved();
      if (!saved) return;
      await createGeneration(saved.targetId, false);
      return;
    }
    await createGeneration(activeTargetId, false);
  };

  const handleRegenerate = async (): Promise<void> => {
    if (activeTargetId === null) return;
    await createGeneration(activeTargetId, true);
  };

  const handleAccept = async (): Promise<void> => {
    if (activeTargetId === null || generation === null) return;
    setGenError(null);
    setGenBusy(true);
    const result = await adapter.acceptGeneration(activeTargetId, generation.id, state.stale && acceptForce);
    setGenBusy(false);
    if (result.ok) {
      setGeneration(result.data);
      setAcceptForce(false);
      const nextSource = await refreshSource();
      onAccepted?.({ generation: result.data, source: nextSource });
      setNotice({
        tone: 'success',
        title: '已接受生成结果',
        text: '执行真相是本次写入的 steps；可切换到步骤视图检查。',
      });
    } else {
      setGenError(result.error);
    }
  };

  const handleReject = async (): Promise<void> => {
    if (activeTargetId === null || generation === null) return;
    if (rejectReason.trim() === '') {
      setGenError({ code: 'VALIDATION_FAILED', message: '请填写拒绝原因' });
      return;
    }
    setGenBusy(true);
    setGenError(null);
    const result = await adapter.rejectGeneration(activeTargetId, generation.id, rejectReason.trim());
    setGenBusy(false);
    if (result.ok) {
      setGeneration(result.data);
      setRejectReason('');
      setNotice({ tone: 'info', title: '已拒绝生成结果', text: '可修改业务句子后重新生成。' });
    } else {
      setGenError(result.error);
    }
  };

  const handleCancel = async (): Promise<void> => {
    if (activeTargetId === null || generation === null) return;
    setGenBusy(true);
    const result = await adapter.cancelGeneration(activeTargetId, generation.id);
    setGenBusy(false);
    if (result.ok) {
      setGeneration(result.data);
      setNotice({ tone: 'info', title: '已取消生成任务', text: '可以修改文本后重新生成。' });
    } else {
      setGenError(result.error);
    }
  };

  const statusNote =
    targetKind === 'semantic'
      ? '业务语义的 NL 用于维护「这组步骤在业务上做什么」；接受生成结果会写回 steps 与参数声明。'
      : '生成并接受后才会写入可执行 steps；本框架不内置模型，生成由外部 coding agent 完成。';

  return (
    <>
      <Card
        title={title ?? '业务句子（自然语言）'}
        description={description ?? '一行一句；以 # 开头为注释；可用 {{变量}} 引用数据集列。'}
        actions={
          <div className="row-actions">
            <button
              type="button"
              className="button button-small"
              onClick={() => void handleSave()}
              disabled={disabled || !state.canSave}
              title={state.empty ? '请先填写业务句子' : undefined}
            >
              {saving ? '保存中…' : '保存业务句子'}
            </button>
            <button
              type="button"
              className="button button-small button-primary"
              onClick={() => void handleGenerate()}
              disabled={disabled || !state.canGenerate}
              title={state.generateBlockReason ?? undefined}
            >
              {generateLabel}
            </button>
            {extraActions}
          </div>
        }
      >
        {state.dirty ? <p className="field-warning">业务句子有未保存修改；请先保存再生成。</p> : null}
        {source ? (
          <div className="nl-status-row">
            <Badge tone={NL_STATUS_TONES[source.status]}>{NL_STATUS_LABELS[source.status]}</Badge>
            {source.origin ? <span className="muted">来源：{source.origin}</span> : null}
            {source.generatorVersion ? <span className="muted mono">生成器：{source.generatorVersion}</span> : null}
            {source.lines.length > 0 ? <span className="muted">NL 行数：{source.lines.length}</span> : null}
            {source.status === 'stale' ? (
              <span className="field-warning">文本已修改：重新生成并接受后才能继续运行</span>
            ) : null}
          </div>
        ) : sourceLoaded ? (
          <Notice tone="info" title="这是 NL 草稿">
            填写业务句子并保存后创建生成任务；生成并接受后才会写入可执行 steps。
          </Notice>
        ) : null}
        {sourceError ? (
          <Notice tone="danger" title={`业务句子加载失败（${sourceError.code}）`}>
            <PlainText text={sourceError.message} />
          </Notice>
        ) : null}
        {saveError ? (
          <Notice tone="danger" title={`保存失败（${saveError.code}）`}>
            <PlainText text={saveError.message} />
            {saveError.details && saveError.details.length > 0 ? (
              <ul className="error-details">
                {saveError.details.map((detail) => (
                  <li key={`${detail.path}:${detail.message}`}>
                    <code>{detail.path}</code>：<PlainText text={detail.message} />
                  </li>
                ))}
              </ul>
            ) : null}
          </Notice>
        ) : null}
        {notice ? (
          <Notice tone={notice.tone} title={notice.title}>
            {notice.text}
          </Notice>
        ) : null}

        <NlTextEditor
          value={text}
          onChange={(value) => {
            setText(value);
            setGenError(null);
          }}
          disabled={disabled || busy || source?.status === 'generating'}
          columns={columns}
          {...(columnsLabel === undefined ? {} : { columnsLabel })}
        />
        <p className="muted">{statusNote}</p>

        {source && source.lines.length > 0 ? (
          <details className="nl-server-lines">
            <summary>服务端 NL 行解析（{source.lines.length} 行；只读）</summary>
            <ul className="tight-list">
              {source.lines.map((line) => (
                <li key={line.line}>
                  <span className="mono">第 {line.line} 行</span>{' '}
                  <Badge tone="neutral">{NL_LINE_KIND_LABELS[line.kind] ?? line.kind}</Badge>{' '}
                  {line.stepId ? <span className="mono muted">→ {line.stepId}</span> : null}{' '}
                  <PlainText text={line.text} />
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {children}
      </Card>

      {generation ? (
        <NlGenerationPanel
          generation={generation}
          nlSource={source}
          busy={genBusy || saving}
          error={genError}
          rejectReason={rejectReason}
          acceptForce={acceptForce}
          onRejectReasonChange={setRejectReason}
          onAcceptForceChange={setAcceptForce}
          onAccept={() => void handleAccept()}
          onReject={() => void handleReject()}
          onCancel={() => void handleCancel()}
          onRegenerate={() => void handleRegenerate()}
        />
      ) : (
        <Card
          title="生成任务"
          description="保存业务句子后点击生成按钮创建任务；任务由外部 skill 领取生成。"
        >
          <p className="muted">{NL_EXTERNAL_AGENT_NOTE}</p>
          <EmptyState title="还没有生成任务" description="先保存业务句子，再生成步骤并在这里验收。" />
        </Card>
      )}
    </>
  );
}
