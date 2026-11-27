/**
 * 业务语义管理页（v5，最终方案 §5.13）：
 * - 列表：步数 / 参数数 / 被引用数 / NL 状态徽标；
 * - 新建：可只写自然语言（草稿态），命名后保存即创建；
 * - 编辑：基本信息 + 参数声明 + 结构化步骤 + 业务句子（通用 NlTargetEditor）+ 试编译；
 * - 删除：被用例引用时后端返回 409 SEMANTIC_IN_USE，页面逐条列出引用用例。
 *
 * 纪律：展开（内联）在编译期完成；本页只做资源维护与门禁提示，不伪造编译结果。
 */
import { useEffect, useMemo, useState } from 'react';
import { useApi } from '../api/context.tsx';
import type { ApiErrorInfo } from '../api/http.ts';
import type {
  NlSpecPreview,
  PageResult,
  Semantic,
  SemanticListItem,
  SemanticParam,
  SemanticUsage,
} from '../api/types.ts';
import { useApiResource } from '../hooks/use-api-resource.ts';
import { navigate, useRoute } from '../hooks/use-route.ts';
import type { Tone } from '../lib/labels.ts';
import { formatDateTime } from '../lib/format.ts';
import { hrefForCase, hrefForSemantics } from '../lib/hash-router.ts';
import { validateSteps } from '../lib/steps.ts';
import type { FieldError } from '../lib/validation.ts';
import {
  isSemanticDraft,
  semanticDeleteConflictLines,
  semanticNlBadge,
  semanticUsageRows,
  summarizeSemanticParams,
  validateSemanticForm,
} from '../lib/semantics.ts';
import { NlTargetEditor } from '../components/nl/NlTargetEditor.tsx';
import { StepEditor } from '../components/StepEditor.tsx';
import {
  Badge,
  Card,
  CheckboxField,
  CodeText,
  ConfirmButton,
  EmptyState,
  ErrorState,
  FormErrors,
  LoadingState,
  Notice,
  PageHeader,
  TableWrap,
  TextField,
} from '../components/ui.tsx';

const EMPTY_LIST: PageResult<SemanticListItem> = { items: [], nextCursor: null, hasMore: false };

interface NoticeState {
  tone: Tone;
  title: string;
  text: string;
}

interface DetailForm {
  name: string;
  description: string;
  params: SemanticParam[];
  steps: Semantic['steps'];
  version: number | null;
}

function emptyForm(): DetailForm {
  return { name: '', description: '', params: [], steps: [], version: null };
}

function formFromDetail(detail: Semantic): DetailForm {
  return {
    name: detail.name,
    description: detail.description ?? '',
    params: (detail.params ?? []).map((param) => ({ ...param })),
    steps: detail.steps ?? [],
    version: detail.version,
  };
}

/**
 * 删除失败提示（409 SEMANTIC_IN_USE）：错误 message + details 里的引用用例逐条列出。
 * 单独导出便于 SSR 单测直接验证 409 文案。
 */
export function SemanticDeleteErrorNotice({ error }: { error: ApiErrorInfo }) {
  const statusSuffix = error.httpStatus === undefined ? '' : ` · HTTP ${String(error.httpStatus)}`;
  return (
    <Notice tone="danger" title={`删除失败（${error.code}${statusSuffix}）`}>
      <ul className="tight-list">
        {semanticDeleteConflictLines(error).map((line, index) => (
          <li key={`${String(index)}:${line}`}>{line}</li>
        ))}
      </ul>
      {error.code === 'SEMANTIC_IN_USE' ? (
        <p className="muted">请先在下列引用的用例里移除该语义步骤，再删除。</p>
      ) : null}
    </Notice>
  );
}

export function SemanticsPage() {
  const api = useApi();
  const route = useRoute();

  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const list = useApiResource<PageResult<SemanticListItem>>(
    () =>
      api.listSemantics({
        limit: 50,
        order: 'desc',
        ...(query === '' ? {} : { q: query }),
      }),
    [query],
  );
  const items = list.data?.items ?? EMPTY_LIST.items;

  const [selectedId, setSelectedId] = useState<string | null>(() => route.query['semanticId'] ?? null);
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createDescription, setCreateDescription] = useState('');
  const [usage, setUsage] = useState<Record<string, SemanticUsage>>({});
  const [form, setForm] = useState<DetailForm>(emptyForm);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [formError, setFormError] = useState<ApiErrorInfo | null>(null);
  const [deleteError, setDeleteError] = useState<ApiErrorInfo | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<NlSpecPreview | null>(null);
  const [previewError, setPreviewError] = useState<ApiErrorInfo | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const detail = useApiResource<Semantic | null>(
    () => (selectedId ? api.getSemantic(selectedId) : Promise.resolve({ ok: true as const, data: null })),
    [selectedId],
  );

  // 列表加载后逐个取引用用量（服务端计算；语义是人工维护资源，量级很小）
  useEffect(() => {
    let alive = true;
    for (const item of items) {
      if (usage[item.id] !== undefined) continue;
      void api.semanticUsage(item.id).then((result) => {
        if (!alive || !result.ok) return;
        setUsage((prev) => ({ ...prev, [item.id]: result.data }));
      });
    }
    return () => {
      alive = false;
    };
  }, [api, items, usage]);

  // 服务端版本变化时重置表单（同一版本的重载不覆盖用户在编辑的内容）
  useEffect(() => {
    const loaded = detail.data;
    if (!loaded || loaded.id !== selectedId) return;
    if (form.version === loaded.version) return;
    setForm(formFromDetail(loaded));
    setErrors([]);
    setFormError(null);
    setDeleteError(null);
    setPreview(null);
    setPreviewError(null);
  }, [detail.data, selectedId, form.version]);

  const selectedUsage = selectedId ? usage[selectedId] : undefined;
  const usageRows = semanticUsageRows(selectedUsage);
  const stepErrors = useMemo(() => validateSteps(form.steps), [form.steps]);
  const draft = isSemanticDraft({ steps: form.steps });

  const openSemantic = (semanticId: string): void => {
    setCreating(false);
    setSelectedId(semanticId);
    setNotice(null);
    setForm(emptyForm());
    navigate('/semantics', { semanticId });
  };

  const closeSemantic = (): void => {
    setSelectedId(null);
    setForm(emptyForm());
    setNotice(null);
    navigate('/semantics');
  };

  const refreshAll = (): void => {
    list.reload();
    detail.reload();
  };

  const saveDetail = async (): Promise<void> => {
    if (!selectedId) return;
    setFormError(null);
    setNotice(null);
    setDeleteError(null);
    const clientErrors = [...validateSemanticForm({ ...form, params: form.params }), ...stepErrors];
    setErrors(clientErrors);
    if (clientErrors.length > 0) {
      setNotice({ tone: 'danger', title: '表单校验未通过', text: '请修正下面标注的问题后再保存。' });
      return;
    }
    setSaving(true);
    const result = await api.patchSemantic(selectedId, form.version ?? 1, {
      name: form.name.trim(),
      description: form.description.trim(),
      steps: form.steps,
      params: form.params,
    });
    setSaving(false);
    if (!result.ok) {
      setFormError(result.error);
      return;
    }
    setForm(formFromDetail(result.data));
    setNotice({ tone: 'success', title: '保存成功', text: `已保存（版本 ${String(result.data.version)}）。` });
    refreshAll();
  };

  const deleteSemantic = async (): Promise<void> => {
    if (!selectedId) return;
    setDeleteError(null);
    setNotice(null);
    const result = await api.deleteSemantic(selectedId);
    if (!result.ok) {
      setDeleteError(result.error);
      return;
    }
    setNotice({ tone: 'success', title: '已删除业务语义', text: '该语义已软删除；历史运行快照不受影响。' });
    setSelectedId(null);
    setForm(emptyForm());
    refreshAll();
    navigate('/semantics');
  };

  const runPreview = async (): Promise<void> => {
    if (!selectedId) return;
    setPreviewing(true);
    setPreviewError(null);
    setPreview(null);
    const result = await api.previewSemantic(selectedId);
    setPreviewing(false);
    if (result.ok) setPreview(result.data);
    else setPreviewError(result.error);
  };

  const createWithNl = async (text: string): Promise<{ targetId: string | null; nlSaved?: boolean } | null> => {
    setFormError(null);
    setNotice(null);
    const clientErrors = validateSemanticForm({ name: createName, description: createDescription, params: [] });
    setErrors(clientErrors);
    if (clientErrors.length > 0) return null;
    const result = await api.createSemantic({
      name: createName.trim(),
      description: createDescription.trim(),
      steps: [],
      params: [],
      nl: { text },
    });
    if (!result.ok) {
      setFormError(result.error);
      return null;
    }
    list.reload();
    setNotice({
      tone: 'success',
      title: '草稿已创建',
      text: `业务语义「${result.data.name}」已保存为草稿（只有自然语言）。可在这里继续创建生成任务，或到下方列表点「编辑」维护步骤与参数。`,
    });
    return { targetId: result.data.id, nlSaved: true };
  };

  const updateParam = (index: number, patch: Partial<SemanticParam>): void => {
    setForm((prev) => ({
      ...prev,
      params: prev.params.map((param, current) => (current === index ? { ...param, ...patch } : param)),
    }));
  };

  const removeParam = (index: number): void => {
    setForm((prev) => ({ ...prev, params: prev.params.filter((_, current) => current !== index) }));
  };

  const addParam = (): void => {
    setForm((prev) => ({ ...prev, params: [...prev.params, { name: '', description: '', required: false }] }));
  };

  const listError = list.error;
  const selectedLoaded = selectedId !== null && detail.data !== null && detail.data.id === selectedId;

  return (
    <div className="page">
      <PageHeader
        title="业务语义"
        description="把「一组业务步骤」维护成可复用的语义：可在用例里当一步引用，编译期展开为嵌套 test.step。支持只用自然语言维护意图。"
        actions={
          <>
            <TextField
              id="semantic-search"
              label="搜索"
              value={search}
              onChange={setSearch}
              placeholder="按名称搜索"
            />
            <button type="button" className="button" onClick={() => setQuery(search.trim())}>
              搜索
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => {
                setCreating((prev) => !prev);
                setSelectedId(null);
                setNotice(null);
              }}
            >
              {creating ? '取消新建' : '新建业务语义'}
            </button>
            <button type="button" className="button" onClick={refreshAll}>
              刷新
            </button>
          </>
        }
      />

      {notice ? (
        <Notice tone={notice.tone} title={notice.title}>
          {notice.text}
        </Notice>
      ) : null}

      {creating ? (
        <Card
          title="新建业务语义（可只写自然语言）"
          description="填写名称与业务句子即可保存为草稿；生成并接受后自动写入 steps 与参数声明。"
        >
          <FormErrors errors={errors} />
          {formError ? (
            <Notice tone="danger" title={`创建失败（${formError.code}）`}>
              {formError.message}
              {formError.details && formError.details.length > 0 ? (
                <ul className="error-details">
                  {formError.details.map((detail) => (
                    <li key={`${detail.path}:${detail.message}`}>
                      <code>{detail.path}</code>：{detail.message}
                    </li>
                  ))}
                </ul>
              ) : null}
            </Notice>
          ) : null}
          <div className="form-grid">
            <TextField
              id="semantic-create-name"
              label="语义名称"
              value={createName}
              onChange={setCreateName}
              required
              maxLength={60}
              placeholder="例如：登录并进入首页"
              error={errors.find((error) => error.path === 'name')?.message}
            />
            <TextField
              id="semantic-create-description"
              label="描述（可选）"
              value={createDescription}
              onChange={setCreateDescription}
              maxLength={2000}
            />
          </div>
          <NlTargetEditor
            targetKind="semantic"
            targetId={null}
            title="业务句子（草稿）"
            description="一行一句描述这组步骤在业务上做什么；保存后创建语义草稿。"
            columns={[]}
            columnsLabel="插入参数"
            ensureTarget={(text) => createWithNl(text)}
            onSaved={() => {
              list.reload();
            }}
            onAccepted={() => {
              list.reload();
            }}
          />
        </Card>
      ) : null}

      <Card
        title="语义列表"
        description="步数与参数数来自服务端；被引用数按未软删用例统计。"
        actions={<span className="muted">共 {items.length} 项</span>}
      >
        {list.loading ? (
          <LoadingState label="正在加载业务语义…" />
        ) : listError ? (
          <ErrorState error={listError} title="业务语义加载失败" onRetry={list.reload} />
        ) : items.length === 0 ? (
          <EmptyState
            title="还没有业务语义"
            description="点击右上角「新建业务语义」，可以只写自然语言先保存草稿。"
            action={
              <button type="button" className="button button-primary" onClick={() => setCreating(true)}>
                新建业务语义
              </button>
            }
          />
        ) : (
          <TableWrap label="业务语义列表">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">名称</th>
                  <th scope="col">步数</th>
                  <th scope="col">参数</th>
                  <th scope="col">被引用</th>
                  <th scope="col">NL 状态</th>
                  <th scope="col">更新时间</th>
                  <th scope="col">操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const nlBadge = semanticNlBadge(item);
                  const itemUsage = usage[item.id];
                  return (
                    <tr key={item.id} className={selectedId === item.id ? 'is-open' : undefined}>
                      <td>
                        <span className="semantic-name">{item.name}</span>
                        <div className="muted mono break-all">{item.id}</div>
                        {item.description ? <div className="muted">{item.description}</div> : null}
                      </td>
                      <td>
                        {item.stepsCount === 0 ? (
                          <Badge tone="warning">草稿（0 步）</Badge>
                        ) : (
                          `${String(item.stepsCount)} 步`
                        )}
                      </td>
                      <td>{item.paramsCount === 0 ? '—' : `${String(item.paramsCount)} 个`}</td>
                      <td>
                        {itemUsage
                          ? `${String(itemUsage.active.length)} 个用例 / ${String(itemUsage.activeStepReferences)} 处引用`
                          : '—'}
                      </td>
                      <td>
                        <Badge tone={nlBadge.tone}>{nlBadge.label}</Badge>
                      </td>
                      <td>{formatDateTime(item.updatedAt)}</td>
                      <td>
                        <span className="row-actions">
                          <button type="button" className="button button-small" onClick={() => openSemantic(item.id)}>
                            编辑
                          </button>
                          <a className="button button-small button-plain" href={hrefForSemantics(item.id)}>
                            固定链接
                          </a>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Card>

      {selectedId !== null ? (
        detail.loading && !selectedLoaded ? (
          <LoadingState label="正在加载业务语义详情…" />
        ) : detail.error ? (
          <ErrorState error={detail.error} title="业务语义详情加载失败" onRetry={detail.reload} />
        ) : selectedLoaded && detail.data ? (
          <>
            <Card
              title={`编辑语义 · ${detail.data.name}`}
              description="名称/描述/参数声明/步骤会一起保存（PATCH 使用 If-Match 乐观锁）。"
              actions={
                <div className="row-actions">
                  <button type="button" className="button button-small" onClick={closeSemantic}>
                    收起
                  </button>
                  <button type="button" className="button button-small" onClick={runPreview} disabled={previewing}>
                    {previewing ? '试编译中…' : '试编译'}
                  </button>
                  <button
                    type="button"
                    className="button button-small button-primary"
                    onClick={() => void saveDetail()}
                    disabled={saving}
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                  <ConfirmButton
                    label="删除"
                    question="确认删除该业务语义？被用例引用时会拒绝删除。"
                    onConfirm={deleteSemantic}
                    disabled={saving}
                  />
                </div>
              }
            >
              <FormErrors errors={errors} />
              {formError ? (
                <Notice tone="danger" title={`保存失败（${formError.code}）`}>
                  {formError.message}
                  {formError.details && formError.details.length > 0 ? (
                    <ul className="error-details">
                      {formError.details.map((detail) => (
                        <li key={`${detail.path}:${detail.message}`}>
                          <code>{detail.path}</code>：{detail.message}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </Notice>
              ) : null}
              {deleteError ? <SemanticDeleteErrorNotice error={deleteError} /> : null}
              {draft ? (
                <Notice tone="warning" title="当前是草稿（没有步骤）">
                  草稿不能被用例引用：请用业务句子生成并接受 steps，或手工添加至少 1 个步骤。
                </Notice>
              ) : null}

              <div className="form-grid">
                <TextField
                  id="semantic-name"
                  label="语义名称"
                  value={form.name}
                  onChange={(value) => setForm((prev) => ({ ...prev, name: value }))}
                  required
                  maxLength={60}
                  error={errors.find((error) => error.path === 'name')?.message}
                  disabled={saving}
                />
                <TextField
                  id="semantic-description"
                  label="描述（可选）"
                  value={form.description}
                  onChange={(value) => setForm((prev) => ({ ...prev, description: value }))}
                  maxLength={2000}
                  disabled={saving}
                />
              </div>
              <p className="muted">
                版本 {form.version ?? '—'} · 创建于 {formatDateTime(detail.data.createdAt)} · 更新于{' '}
                {formatDateTime(detail.data.updatedAt)} · 参数声明：{summarizeSemanticParams(form.params)}
              </p>
            </Card>

            <Card
              title="参数声明"
              description="参数名会成为编译后的对象键（只允许字母/数字/下划线）。接受 NL 生成结果时服务端会按步骤里的 {{变量}} 自动派生。"
              actions={
                <button type="button" className="button button-small" onClick={addParam} disabled={saving}>
                  添加参数
                </button>
              }
            >
              {form.params.length === 0 ? (
                <p className="muted">还没有参数声明。</p>
              ) : (
                <TableWrap label="参数声明">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">参数名</th>
                        <th scope="col">说明</th>
                        <th scope="col">必填</th>
                        <th scope="col">默认值</th>
                        <th scope="col">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {form.params.map((param, index) => (
                        <tr key={`${param.name}:${String(index)}`}>
                          <td>
                            <TextField
                              id={`semantic-param-${String(index)}-name`}
                              label={`参数 ${String(index + 1)}`}
                              value={param.name}
                              onChange={(value) => updateParam(index, { name: value })}
                              required
                              maxLength={64}
                              disabled={saving}
                            />
                          </td>
                          <td>
                            <TextField
                              id={`semantic-param-${String(index)}-description`}
                              label="说明"
                              value={param.description ?? ''}
                              onChange={(value) => updateParam(index, { description: value })}
                              maxLength={500}
                              disabled={saving}
                            />
                          </td>
                          <td>
                            <CheckboxField
                              id={`semantic-param-${String(index)}-required`}
                              label="必填"
                              checked={param.required === true}
                              onChange={(checked) => updateParam(index, { required: checked })}
                              disabled={saving}
                            />
                          </td>
                          <td>
                            <TextField
                              id={`semantic-param-${String(index)}-default`}
                              label="默认值"
                              value={param.defaultValue ?? ''}
                              onChange={(value) => updateParam(index, { defaultValue: value })}
                              disabled={saving}
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              className="button button-small button-danger"
                              onClick={() => removeParam(index)}
                              disabled={saving}
                            >
                              删除
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </Card>

            <Card
              title="步骤组合"
              description="这些步骤就是复用单元；编译期会展开为嵌套 test.step（可继续引用其它语义，最多 3 层）。"
              actions={<span className="muted">共 {form.steps.length} 步（上限 50）</span>}
            >
              <StepEditor
                steps={form.steps}
                errors={errors}
                disabled={saving}
                semantics={items}
                semanticsLoading={list.loading}
                onChange={(steps) => setForm((prev) => ({ ...prev, steps }))}
              />
            </Card>

            <NlTargetEditor
              targetKind="semantic"
              targetId={selectedId}
              initialText={detail.data.nl?.text ?? ''}
              columns={form.params.map((param) => param.name)}
              columnsLabel="插入参数"
              description="用业务句子维护这组步骤的意图；生成任务由外部 coding agent 完成，接受后写回 steps 与参数声明。"
              ensureTarget={async () => ({ targetId: selectedId })}
              onSaved={() => detail.reload()}
              onAccepted={() => {
                detail.reload();
                list.reload();
              }}
            />

            <Card
              title="引用与删除"
              description="删除前会扫描未软删用例的 steps；仍被引用时返回 409 SEMANTIC_IN_USE。"
              actions={
                <ConfirmButton
                  label="删除该语义"
                  question="确认删除该业务语义？被用例引用时会拒绝删除。"
                  onConfirm={deleteSemantic}
                  disabled={saving}
                />
              }
            >
              {deleteError ? <SemanticDeleteErrorNotice error={deleteError} /> : null}
              {usageRows.length === 0 ? (
                <p className="muted">还没有用例引用该语义。</p>
              ) : (
                <TableWrap label="语义引用列表">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">用例</th>
                        <th scope="col">步骤</th>
                        <th scope="col">状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {usageRows.map((row) => (
                        <tr key={`${row.caseId}:${row.deleted ? 'deleted' : 'active'}`}>
                          <td>
                            <a href={hrefForCase(row.caseId)}>{row.caseName}</a>
                            <div className="muted mono break-all">{row.caseId}</div>
                          </td>
                          <td className="mono">{row.stepIds}</td>
                          <td>{row.deleted ? '历史（用例已删除）' : '活跃（阻止删除）'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
              <p className="muted">
                引用用量接口：<code>GET /api/v1/semantics/{selectedId}/usage</code>
              </p>
            </Card>

            <Card
              title="试编译（只读）"
              description="POST /semantics/{id}/preview：用探针用例编译语义闭包，不改库、不落盘。"
              actions={
                <button type="button" className="button button-small" onClick={runPreview} disabled={previewing}>
                  {previewing ? '试编译中…' : '重新试编译'}
                </button>
              }
            >
              {previewError ? (
                <ErrorState error={previewError} title="试编译失败" onRetry={() => void runPreview()} />
              ) : preview ? (
                <>
                  <p className="muted">
                    步骤数：{preview.stepsCount} · 数据行数：{preview.rowsCount}
                  </p>
                  {preview.warnings.length > 0 ? (
                    <Notice tone="warning" title="编译告警">
                      <ul className="tight-list">
                        {preview.warnings.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    </Notice>
                  ) : (
                    <p className="muted">没有告警。</p>
                  )}
                  <CodeText>{preview.text}</CodeText>
                </>
              ) : (
                <EmptyState
                  title="尚未试编译"
                  description="点击「试编译」验证该语义（含嵌套引用）能否展开为官方 Playwright 步骤。"
                />
              )}
            </Card>
          </>
        ) : null
      ) : null}
    </div>
  );
}
