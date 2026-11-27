/**
 * NL-first 用例编辑器（§12）：
 * - 业务视图：多行业务句子（行号/注释/{{列}}）+ 生成任务/验收，不出现任何动作下拉；
 *   业务句子与生成任务闭环由通用组件 components/nl/NlTargetEditor 承担（用例与业务语义共用同一实现，
 *   本页只负责「用例自身」的资源保存、数据集、校验与运行）。
 * - 步骤视图：接受后只读 steps（含 NL 行映射）；
 * - 代码视图：GET /cases/{id}/spec?preview=1 只读预览，不提供从代码反推 NL。
 *
 * 本组件只渲染服务端生成的 NL/步骤/告警；不内置模型、不伪造生成结果。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '../api/context.tsx';
import type { ApiErrorInfo } from '../api/http.ts';
import type {
  Case,
  CaseInput,
  CaseValidateResult,
  Dataset,
  NlSource,
  NlSpecPreview,
  PageResult,
  Step,
} from '../api/types.ts';
import { useApiResource } from '../hooks/use-api-resource.ts';
import { navigate } from '../hooks/use-route.ts';
import type { Tone } from '../lib/labels.ts';
import { NL_STATUS_LABELS } from '../lib/labels.ts';
import { formatDateTime } from '../lib/format.ts';
import { buildHref } from '../lib/hash-router.ts';
import { formatNlLines, nlLinesFromStepOrigin } from '../lib/nl.ts';
import { formatTagsInput, parseTagsInput, toFieldErrors, validateCaseForm } from '../lib/validation.ts';
import type { FieldError } from '../lib/validation.ts';
import { NlTargetEditor } from '../components/nl/NlTargetEditor.tsx';
import { StepReadOnlyTable } from '../components/nl/StepReadOnlyTable.tsx';
import { RunDialog } from '../components/RunDialog.tsx';
import {
  Badge,
  Card,
  CodeText,
  EmptyState,
  ErrorState,
  FormErrors,
  KeyValueList,
  LoadingState,
  Notice,
  PageHeader,
  SelectField,
  TagList,
  TextField,
} from '../components/ui.tsx';

const EMPTY_DATASETS: PageResult<Dataset> = { items: [], nextCursor: null, hasMore: false };

type ViewMode = 'business' | 'steps' | 'code';
type BasicsState = { name: string; description: string; tagsText: string; status: 'active' | 'archived' };
interface NoticeState {
  tone: Tone;
  title: string;
  text: string;
}

export function NlCaseEditor({ caseItem }: { caseItem: Case | null }) {
  const api = useApi();
  const caseId = caseItem?.id ?? null;

  const [caseData, setCaseData] = useState<Case | null>(caseItem);
  const [basics, setBasics] = useState<BasicsState>({
    name: caseItem?.name ?? '',
    description: caseItem?.description ?? '',
    tagsText: formatTagsInput(caseItem?.tags ?? []),
    status: caseItem?.status === 'archived' ? 'archived' : 'active',
  });
  const [version, setVersion] = useState<number | null>(caseItem?.version ?? null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(caseItem?.updatedAt ?? null);
  const [nlSource, setNlSource] = useState<NlSource | null>(caseItem?.nl ?? null);
  const [view, setView] = useState<ViewMode>('business');
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [formError, setFormError] = useState<ApiErrorInfo | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [saving, setSaving] = useState(false);
  const [datasetId, setDatasetId] = useState('');
  const [runOpen, setRunOpen] = useState(false);
  /** 通用 NL 编辑器注册的保存动作：新建用例时页头「保存」必须走它（连带写入业务句子） */
  const nlSaveRef = useRef<(() => Promise<void>) | null>(null);

  const [spec, setSpec] = useState<NlSpecPreview | null>(null);
  const [specLoading, setSpecLoading] = useState(false);
  const [specError, setSpecError] = useState<ApiErrorInfo | null>(null);

  const [validateResult, setValidateResult] = useState<CaseValidateResult | null>(null);
  const [validateError, setValidateError] = useState<ApiErrorInfo | null>(null);
  const [validating, setValidating] = useState(false);

  const datasets = useApiResource<PageResult<Dataset>>(
    () => (caseId ? api.listDatasets(caseId, { limit: 100 }) : Promise.resolve({ ok: true, data: EMPTY_DATASETS })),
    [caseId],
  );
  const datasetItems = datasets.data?.items ?? [];
  const selectedDataset = datasetItems.find((item) => item.id === datasetId) ?? null;
  const datasetColumns = selectedDataset?.columns ?? [];

  const setBasicsField = <K extends keyof BasicsState>(key: K, value: BasicsState[K]): void => {
    setBasics((prev) => ({ ...prev, [key]: value }));
  };

  const applyCase = useCallback((next: Case): void => {
    setCaseData(next);
    setVersion(next.version);
    setUpdatedAt(next.updatedAt);
    setNlSource(next.nl ?? null);
    setBasics({
      name: next.name,
      description: next.description ?? '',
      tagsText: formatTagsInput(next.tags ?? []),
      status: next.status === 'archived' ? 'archived' : 'active',
    });
  }, []);

  const refreshCase = useCallback(async (): Promise<void> => {
    if (!caseId) return;
    const result = await api.getCase(caseId);
    if (result.ok) applyCase(result.data);
  }, [api, applyCase, caseId]);

  const validateBasics = (): FieldError[] =>
    validateCaseForm({
      name: basics.name,
      description: basics.description,
      mode: 'steps',
      steps: [],
      code: '',
      tagsText: basics.tagsText,
      status: basics.status,
    });

  /**
   * 保存用例自身（名称/描述/标签/状态）；新建时可一并写入 NL 初值。
   * 返回用例 id（新建时也返回），供通用 NL 编辑器继续 PUT 文本 / 创建生成任务。
   */
  const saveCase = async (nlText?: string): Promise<string | null> => {
    setFormError(null);
    setNotice(null);
    const clientErrors = validateBasics();
    setErrors(clientErrors);
    if (clientErrors.length > 0) return null;
    const tags = parseTagsInput(basics.tagsText);
    setSaving(true);
    if (!caseId) {
      const input: CaseInput = {
        name: basics.name.trim(),
        description: basics.description.trim(),
        mode: 'steps',
        steps: [],
        code: null,
        tags,
        ...(nlText === undefined || nlText.trim() === '' ? {} : { nl: { text: nlText } }),
      };
      const result = await api.createCase(input);
      setSaving(false);
      if (!result.ok) {
        setFormError(result.error);
        const serverErrors = toFieldErrors(result.error.details);
        if (serverErrors.length > 0) setErrors(serverErrors);
        return null;
      }
      return result.data.id;
    }

    const patch: CaseInput = {
      name: basics.name.trim(),
      description: basics.description.trim(),
      tags,
      status: basics.status,
    };
    const result = await api.patchCase(caseId, version ?? caseData?.version ?? 1, patch);
    setSaving(false);
    if (!result.ok) {
      setFormError(result.error);
      const serverErrors = toFieldErrors(result.error.details);
      if (serverErrors.length > 0) setErrors(serverErrors);
      return null;
    }
    setVersion(result.data.version);
    setUpdatedAt(result.data.updatedAt);
    setNlSource(result.data.nl ?? nlSource);
    setNotice({ tone: 'success', title: '保存成功', text: '用例基本信息已保存。' });
    return caseId;
  };

  const handleSave = async (): Promise<void> => {
    const savedId = await saveCase();
    if (savedId && !caseId) {
      navigate(`/cases/${encodeURIComponent(savedId)}/edit`, { created: '1' });
    }
  };

  /**
   * 新建用例的页头「保存」：先做用例自身校验（空名称等中文错误必须立刻可见），
   * 通过后交给通用 NL 编辑器完成保存（连带写入业务句子，避免创建出没有 NL 的用例）。
   */
  const saveNewCaseWithNl = async (): Promise<void> => {
    setFormError(null);
    setNotice(null);
    const clientErrors = validateBasics();
    setErrors(clientErrors);
    if (clientErrors.length > 0) {
      setNotice({ tone: 'danger', title: '表单校验未通过', text: '请修正下面标注的问题后再保存。' });
      return;
    }
    if (nlSaveRef.current !== null) await nlSaveRef.current();
    else await handleSave();
  };

  const loadSpec = async (): Promise<void> => {
    if (!caseId) return;
    setSpecLoading(true);
    setSpecError(null);
    const result = await api.previewCaseSpec(caseId);
    setSpecLoading(false);
    if (result.ok) setSpec(result.data);
    else setSpecError(result.error);
  };

  useEffect(() => {
    if (view === 'code' && caseId && spec === null && !specLoading && specError === null) void loadSpec();
    // 只依赖视图/用例；spec 状态由手动刷新管理
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, caseId]);

  const handleValidate = async (): Promise<void> => {
    if (!caseId) {
      setNotice({ tone: 'warning', title: '尚未保存', text: '请先保存用例后再校验。' });
      return;
    }
    setValidating(true);
    setValidateError(null);
    setValidateResult(null);
    const result = await api.validateCase(caseId, datasetId === '' ? {} : { datasetId });
    setValidating(false);
    if (result.ok) setValidateResult(result.data);
    else setValidateError(result.error);
  };

  const runBlockReason = (() => {
    if (!caseId) return '请先保存用例';
    if (!nlSource) return '该用例没有 NL 源';
    if (nlSource.status === 'draft' || nlSource.status === 'generating' || nlSource.status === 'invalid') {
      return NL_STATUS_LABELS[nlSource.status];
    }
    return null;
  })();
  const steps: Step[] = caseData?.steps ?? [];
  const nlLines = nlLinesFromStepOrigin(caseData?.stepOrigin);

  return (
    <div className="page">
      <PageHeader
        title={caseId ? `编辑用例 · ${basics.name || caseId}` : '新建自然语言用例'}
        description="用业务句子描述测试；生成并接受后，执行真相是官方 Playwright steps。本框架不内置模型，生成由外部 coding agent/skill 完成。"
        actions={
          <>
            <a className="button" href={buildHref('/cases')}>
              返回列表
            </a>
            <button
              type="button"
              className="button"
              onClick={() => {
                // 新建：「保存」= 先校验用例基本信息，再保存基本信息 + 业务句子（否则会创建出没有 NL 的用例）
                if (caseId === null) void saveNewCaseWithNl();
                else void handleSave();
              }}
              disabled={saving}
            >
              {saving ? '保存中…' : '保存'}
            </button>
            <button type="button" className="button" onClick={() => void handleValidate()} disabled={validating || caseId === null}>
              {validating ? '校验中…' : '编译校验'}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => setRunOpen(true)}
              disabled={caseId === null || runBlockReason !== null}
              title={runBlockReason ?? undefined}
            >
              运行
            </button>
          </>
        }
      />

      {notice ? (
        <Notice tone={notice.tone} title={notice.title}>
          {notice.text}
        </Notice>
      ) : null}
      {formError ? (
        <Notice tone="danger" title={`保存失败（${formError.code}）`}>
          {formError.message}
          {formError.requestId ? `（请求 ID：${formError.requestId}）` : ''}
        </Notice>
      ) : null}
      <FormErrors errors={errors} />
      {validateError ? (
        <ErrorState error={validateError} title="编译校验失败" onRetry={() => void handleValidate()} />
      ) : null}
      {validateResult ? (
        <Notice tone={validateResult.ok ? 'success' : 'danger'} title={validateResult.ok ? '校验通过' : '校验未通过'}>
          <p>
            步骤数：{validateResult.stepsCount} · 数据行数：{validateResult.rowsCount}
          </p>
          {validateResult.warnings.length > 0 ? (
            <ul className="tight-list">
              {validateResult.warnings.map((warning) => (
                <li key={`${warning.code}:${warning.stepId ?? ''}:${warning.message}`}>
                  [{warning.code}] {warning.message}
                </li>
              ))}
            </ul>
          ) : null}
        </Notice>
      ) : null}

      <Card title="基本信息" description="名称必填；NL 文本只描述业务意图，不要求选择动作。">
        <div className="form-grid">
          <TextField
            id="nl-case-name"
            label="用例名称"
            value={basics.name}
            onChange={(value) => setBasicsField('name', value)}
            required
            maxLength={200}
            placeholder="例如：登录后看到欢迎语"
            error={errors.find((error) => error.path === 'name')?.message}
            disabled={saving}
          />
          <TextField
            id="nl-case-description"
            label="描述（可选）"
            value={basics.description}
            onChange={(value) => setBasicsField('description', value)}
            maxLength={2000}
            disabled={saving}
          />
          <TextField
            id="nl-case-tags"
            label="标签（可选）"
            value={basics.tagsText}
            onChange={(value) => setBasicsField('tagsText', value)}
            placeholder="@fast, 首页"
            hint="逗号分隔，最多 20 个"
            disabled={saving}
          />
          <SelectField
            id="nl-case-status"
            label="用例状态"
            value={basics.status}
            options={[
              { value: 'active', label: '启用（active）' },
              { value: 'archived', label: '归档（archived）' },
            ]}
            onChange={(value) => setBasicsField('status', value === 'archived' ? 'archived' : 'active')}
            disabled={saving}
          />
          <div className="field">
            <span className="field-label">标签预览</span>
            <TagList tags={parseTagsInput(basics.tagsText)} />
          </div>
        </div>
      </Card>

      <div className="view-tabs" role="tablist" aria-label="用例视图">
        {(
          [
            ['business', '业务（NL）'],
            ['steps', '步骤（只读）'],
            ['code', '代码（只读）'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={view === value}
            className={`button${view === value ? ' button-primary' : ''}`}
            onClick={() => setView(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'business' ? (
        <>
          <NlTargetEditor
            targetKind="case"
            targetId={caseId}
            initialText={caseItem?.nl?.text ?? ''}
            columns={datasetColumns}
            disabled={saving}
            description="一行一句；以 # 开头为注释；可用 {{列名}} 引用数据集列。生成由外部 agent 完成，本框架不内置模型。"
            extraActions={
              caseId ? (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => void handleValidate()}
                  disabled={validating}
                >
                  {validating ? '校验中…' : '带数据集校验'}
                </button>
              ) : null
            }
            registerSave={(save) => {
              nlSaveRef.current = save;
            }}
            ensureTarget={async (text) => {
              const savedId = await saveCase(text);
              if (!savedId) return null;
              if (!caseId) {
                // 新建：NL 已随 POST /cases 写入，跳转到编辑页（组件会随路由重建）
                navigate(`/cases/${encodeURIComponent(savedId)}/edit`, { created: '1' });
                return { targetId: savedId, nlSaved: true };
              }
              return { targetId: savedId };
            }}
            onSaved={() => {
              void refreshCase();
            }}
            onAccepted={() => {
              setSpec(null);
              setView('steps');
              // 接受后立即切到「步骤（只读）」；成功提示必须挂在页面级，否则会随业务视图卸载而丢失
              setNotice({
                tone: 'success',
                title: '已接受生成结果',
                text: '执行真相是本次写入的 steps；下方步骤视图已刷新。',
              });
              void refreshCase();
            }}
          >
            <div className="form-grid">
              <SelectField
                id="nl-dataset"
                label="数据集（可选）"
                value={datasetId}
                options={datasetItems.map((dataset) => ({
                  value: dataset.id,
                  label: `${dataset.name}（${String(dataset.rowsCount)} 行 / 启用 ${String(dataset.enabledRowsCount)}）`,
                }))}
                onChange={setDatasetId}
                emptyLabel="不使用数据集"
                hint="列名可插入 NL 文本；带数据集运行时一行生成一个独立 test（[row:N]）"
                disabled={saving || datasets.loading}
              />
              {datasets.error ? (
                <Notice tone="warning" title="数据集加载失败（仍可不用数据集）">
                  {datasets.error.message}
                </Notice>
              ) : null}
            </div>
            {selectedDataset ? (
              <div className="field">
                <span className="field-label">数据集列</span>
                <div className="nl-columns">
                  {selectedDataset.columns.length === 0 ? <span className="muted">该数据集没有列</span> : null}
                  {selectedDataset.columns.map((column) => (
                    <code className="tag mono" key={column}>
                      {`{{${column}}}`}
                    </code>
                  ))}
                </div>
                <p className="muted">
                  当前数据集：{selectedDataset.name} · {selectedDataset.rowsCount} 行（启用 {selectedDataset.enabledRowsCount}{' '}
                  行）。数据行编辑请到{' '}
                  <a href={buildHref('/datasets', { caseId: caseId ?? undefined, datasetId: selectedDataset.id })}>数据集页</a>。
                </p>
                {selectedDataset.enabledRowsCount === 0 ? (
                  <p className="field-warning">该数据集所有行均已禁用；带数据集运行会返回 422 EMPTY_DATASET。</p>
                ) : null}
              </div>
            ) : (
              <p className="muted">
                还没有数据集？可在 <a href={buildHref('/datasets', { caseId: caseId ?? undefined })}>数据集页</a> 为用例创建。
              </p>
            )}
            {caseId ? (
              <div className="row-actions">
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => setRunOpen(true)}
                  disabled={runBlockReason !== null}
                  title={runBlockReason ?? undefined}
                >
                  运行（可带数据集）
                </button>
              </div>
            ) : (
              <p className="muted">首次保存后才能生成/校验/运行。</p>
            )}
          </NlTargetEditor>
        </>
      ) : null}

      {view === 'steps' ? (
        <Card
          title="步骤（只读）"
          description="执行真相是服务端 steps；由 NL 生成结果 Accept 后写入。原始 NL 行号来自 stepOrigin。"
          actions={<span className="muted">共 {steps.length} 步 · NL 行：{formatNlLines(nlLines)}</span>}
        >
          {caseId === null ? (
            <EmptyState title="尚未保存" description="保存并接受生成结果后才能查看步骤。" />
          ) : (
            <StepReadOnlyTable caseItem={{ ...(caseData ?? ({} as Case)), steps, stepOrigin: caseData?.stepOrigin ?? null, nl: nlSource }} />
          )}
        </Card>
      ) : null}

      {view === 'code' ? (
        <Card
          title="代码（只读预览）"
          description="由官方 @playwright/test 编译生成；只读，用于审计/复现。不提供从代码反推 NL 的能力。"
          actions={
            <button type="button" className="button button-small" onClick={() => void loadSpec()} disabled={specLoading || caseId === null}>
              {specLoading ? '加载中…' : '刷新预览'}
            </button>
          }
        >
          {caseId === null ? (
            <EmptyState title="尚未保存" description="保存用例后可预览编译产物。" />
          ) : specLoading && spec === null ? (
            <LoadingState label="正在加载代码预览…" />
          ) : specError ? (
            <ErrorState error={specError} title="代码预览不可用" onRetry={() => void loadSpec()} />
          ) : spec ? (
            <>
              <p className="muted">
                步骤数：{spec.stepsCount} · 数据行数：{spec.rowsCount}
              </p>
              {spec.warnings.length > 0 ? (
                <Notice tone="warning" title="编译告警">
                  <ul className="tight-list">
                    {spec.warnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </Notice>
              ) : null}
              <CodeText>{spec.text}</CodeText>
              <p className="muted">代码只读；不会从代码反向生成 NL。修改 NL 后请重新生成并接受。</p>
            </>
          ) : (
            <EmptyState title="尚未加载预览" description="点击“刷新预览”读取 GET /cases/{id}/spec?preview=1。" />
          )}
        </Card>
      ) : null}

      <Card title="版本信息" description="保存 NL 会重置为草稿；已接受后再次修改会产生 stale。">
        <KeyValueList
          items={[
            { label: '用例 ID', value: <span className="mono break-all">{caseId ?? '未保存（保存后生成）'}</span> },
            { label: '当前版本', value: version === null ? '未保存' : String(version) },
            {
              label: 'NL 状态',
              value: nlSource ? (
                <Badge tone="neutral">{NL_STATUS_LABELS[nlSource.status]}</Badge>
              ) : (
                '无 NL'
              ),
            },
            { label: '来源哈希', value: <span className="mono">{nlSource?.sourceHash ?? '—'}</span> },
            { label: '最后更新', value: formatDateTime(updatedAt) },
            { label: 'stepOrigin 行', value: formatNlLines(nlLines) },
          ]}
        />
      </Card>

      {runOpen && caseId ? (
        <RunDialog
          target={{ kind: 'case', caseId, caseName: basics.name, datasetId: datasetId === '' ? undefined : datasetId }}
          onClose={() => setRunOpen(false)}
          onStarted={(run) => {
            setRunOpen(false);
            navigate(`/runs/${encodeURIComponent(run.id)}`);
          }}
        />
      ) : null}
    </div>
  );
}
