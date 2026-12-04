/**
 * 结构化步骤编辑器（v2）：分组动作下拉 + 元数据渲染字段 + 定位器构建器。
 *
 * 纪律：
 * - 动作/字段清单来自 api/step-meta.generated.ts（contracts 生成），不在组件里手写动作表；
 * - 只编辑结构化 Step（合同 §2.2），编译与执行由官方 runner 承担；
 * - 保持可访问性：每个控件都有 label，移动/删除按钮带 aria-label。
 */
import { useState } from 'react';
import type { SemanticListItem, SemanticParam, Step, StepAction, Target } from '../api/types.ts';
import type { WebStepFieldName } from '../api/step-meta.generated.ts';
import {
  COMMON_ROLES,
  SEMANTIC_ARG_HINT,
  STEP_ACTION_GROUPS_VIEW,
  STEP_ACTION_META,
  STEP_ACTION_OPTIONS,
  WAIT_STATE_OPTIONS,
  changeStepAction,
  createStep,
  defaultTarget,
  fieldLabel,
  missingRequiredSemanticArgs,
  moveStep,
  removeStep,
  syncSemanticArgs,
  undeclaredSemanticArgs,
  updateStepAt,
} from '../lib/steps.ts';
import { semanticOptions, summarizeSemanticParams } from '../lib/semantics.ts';
import { buildHref } from '../lib/hash-router.ts';
import type { FieldError } from '../lib/validation.ts';
import { CheckboxField, Field, NumberField, PlainText, SelectField, TextField } from './ui.tsx';
import { LocatorBuilder } from './LocatorBuilder.tsx';

const COMMON_KEYS = ['Enter', 'Tab', 'Escape', 'Space', 'Backspace', 'ArrowUp', 'ArrowDown', 'Control+A', 'Control+C', 'Shift+Tab'];

const STRICT_MODE_OPTIONS: { value: string; label: string }[] = [
  { value: 'strict', label: '严格（strict：多个匹配即失败，默认）' },
  { value: 'first', label: '取第一个（first）' },
  { value: 'last', label: '取最后一个（last）' },
];

const CHOICE_OPTIONS: Readonly<Record<string, { value: string; label: string }[]>> = {
  button: [
    { value: 'left', label: '左键（left）' },
    { value: 'right', label: '右键（right）' },
    { value: 'middle', label: '中键（middle）' },
  ],
  method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((value) => ({ value, label: value })),
  routeAction: [
    { value: 'fulfill', label: '返回自定义响应（fulfill）' },
    { value: 'abort', label: '中断请求（abort）' },
    { value: 'continue', label: '继续放行（continue）' },
    { value: 'fallback', label: '交给后续拦截器（fallback）' },
  ],
  loadState: [
    { value: 'load', label: 'load（页面加载完成）' },
    { value: 'domcontentloaded', label: 'domcontentloaded' },
    { value: 'networkidle', label: 'networkidle（网络空闲）' },
  ],
  colorScheme: [
    { value: 'light', label: '浅色（light）' },
    { value: 'dark', label: '深色（dark）' },
    { value: 'no-preference', label: '不指定（no-preference）' },
  ],
  reducedMotion: [
    { value: 'reduce', label: '减弱（reduce）' },
    { value: 'no-preference', label: '不指定（no-preference）' },
  ],
  forcedColors: [
    { value: 'active', label: '启用（active）' },
    { value: 'none', label: '关闭（none）' },
  ],
  media: [
    { value: 'screen', label: '屏幕（screen）' },
    { value: 'print', label: '打印（print）' },
  ],
  dialogAction: [
    { value: 'accept', label: '确认（accept）' },
    { value: 'dismiss', label: '取消（dismiss）' },
  ],
  state: WAIT_STATE_OPTIONS.map((item) => ({ value: item.value, label: item.label })),
};

/** 字段级 UI 文案（未列出的字段用 fieldLabel + 通用编辑控件） */
const FIELD_HINTS: Readonly<Partial<Record<WebStepFieldName, string>>> = {
  value: '支持 {{列名}} 变量；服务端会按数据行替换',
  url: '官方要求 http/https 绝对地址；可插入 {{列名}} 变量',
  key: '官方键名，例如 Enter、Tab、Control+A',
  strictMode: '多个元素匹配时的处理方式：严格（默认）/ 取首个 / 取最后一个',
  soft: '软断言失败只记录，不中断用例（官方 test.soft）',
  button: '官方 locator.click({ button })',
  clickCount: '官方 locator.click({ clickCount })：1~3',
  delayMs: '官方 pressSequentially({ delay })：0~5000 毫秒',
  files: '每行一个文件路径；支持 {{列名}} 变量（1~10 个）',
  headers: '每行一个 key: value；值支持 {{列名}} 变量',
  body: '请求体原文（≤65536 字符）',
  expectedStatus: '可选：断言响应状态码（100~599）',
  routeBody: '返回给页面的响应体（≤65536 字符）',
  eventInit: 'JSON 字符串形式的事件初始化参数（可选）',
  attachName: '产物名称（testInfo.attach 的第一个参数）',
  path: '受控工作目录内的相对路径',
  savePath: '下载文件保存路径（缺省保存到运行产物目录）',
  targetTo: '拖拽终点（第二个定位器）',
};

export interface StepEditorProps {
  steps: Step[];
  onChange: (steps: Step[]) => void;
  errors: readonly FieldError[];
  disabled?: boolean;
  /** 可引用的业务语义（列表项自带 params 声明，用于按已声明参数渲染入参框） */
  semantics?: readonly SemanticListItem[];
  /** 语义列表加载中（仅影响选择器提示） */
  semanticsLoading?: boolean;
}

export function StepEditor({ steps, onChange, errors, disabled, semantics = [], semanticsLoading }: StepEditorProps) {
  const [newAction, setNewAction] = useState<StepAction>('click');

  const addStep = (): void => {
    onChange([...steps, createStep(newAction, steps)]);
  };

  return (
    <div className="step-editor">
      <datalist id="pw-step-roles">
        {COMMON_ROLES.map((role) => (
          <option key={role} value={role} />
        ))}
      </datalist>
      <datalist id="pw-step-keys">
        {COMMON_KEYS.map((key) => (
          <option key={key} value={key} />
        ))}
      </datalist>

      {steps.length === 0 ? (
        <p className="muted step-empty">还没有步骤。请在下方选择动作并添加第一个步骤。</p>
      ) : null}

      {steps.map((step, index) => (
        <StepCard
          key={step.id}
          step={step}
          index={index}
          total={steps.length}
          errors={errors}
          disabled={disabled}
          semantics={semantics}
          semanticsLoading={semanticsLoading}
          onChange={(next) => onChange(updateStepAt(steps, index, next))}
          onMove={(direction) => onChange(moveStep(steps, index, direction))}
          onRemove={() => onChange(removeStep(steps, index))}
        />
      ))}

      <div className="add-step">
        <Field id="pw-add-step-action" label="添加步骤" hint="每个步骤会编译成官方 test.step + 官方 Playwright API 调用">
          <div className="add-step-row">
            <select
              id="pw-add-step-action"
              className="input"
              value={newAction}
              disabled={disabled}
              onChange={(event) => setNewAction(event.target.value as StepAction)}
            >
              {STEP_ACTION_GROUPS_VIEW.map((group) => (
                <optgroup key={group.group} label={group.group}>
                  {group.items.map((option) => (
                    <option key={option.action} value={option.action}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button type="button" className="button" onClick={addStep} disabled={disabled || steps.length >= 200}>
              添加步骤
            </button>
          </div>
        </Field>
        <p className="muted">{STEP_ACTION_META[newAction].hint}</p>
      </div>
    </div>
  );
}

function StepCard({
  step,
  index,
  total,
  errors,
  disabled,
  semantics,
  semanticsLoading,
  onChange,
  onMove,
  onRemove,
}: {
  step: Step;
  index: number;
  total: number;
  errors: readonly FieldError[];
  disabled?: boolean;
  semantics: readonly SemanticListItem[];
  semanticsLoading?: boolean;
  onChange: (patch: Partial<Step>) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}) {
  const meta = STEP_ACTION_META[step.action];
  const stepErrors = errors.filter(
    (error) => error.path === 'steps[' + String(index) + ']' || error.path.startsWith('steps[' + String(index) + '].'),
  );
  const errorAt = (field: string): string | undefined =>
    stepErrors.find(
      (error) =>
        error.path === 'steps[' + String(index) + '].' + field ||
        error.path.startsWith('steps[' + String(index) + '].' + field + '.'),
    )?.message;

  const idPrefix = 'step-' + String(index);
  // expectURL 的 url / value 合并成一个「期望 URL」输入，避免同一语义出现两个框
  const fields = meta.fields.filter(
    (rule) =>
      rule.name !== 'label' &&
      rule.name !== 'timeoutMs' &&
      rule.name !== 'args' &&
      !(step.action === 'expectURL' && rule.name === 'value'),
  );

  return (
    <article className="step-card" aria-labelledby={idPrefix + '-title'}>
      <header className="step-card-head">
        <h3 id={idPrefix + '-title'}>
          第 {index + 1} 步 · {meta.label}
          <span className="badge badge-neutral step-group-badge">{meta.group}</span>
        </h3>
        <div className="step-actions">
          <button
            type="button"
            className="button button-small"
            disabled={disabled || index === 0}
            onClick={() => onMove(-1)}
            aria-label={'上移第 ' + String(index + 1) + ' 步'}
          >
            上移
          </button>
          <button
            type="button"
            className="button button-small"
            disabled={disabled || index === total - 1}
            onClick={() => onMove(1)}
            aria-label={'下移第 ' + String(index + 1) + ' 步'}
          >
            下移
          </button>
          <button
            type="button"
            className="button button-small button-danger"
            disabled={disabled}
            onClick={onRemove}
            aria-label={'删除第 ' + String(index + 1) + ' 步'}
          >
            删除
          </button>
        </div>
      </header>

      <div className="step-grid">
        <SelectField
          id={idPrefix + '-action'}
          label="动作"
          value={step.action}
          options={STEP_ACTION_OPTIONS.map((option) => ({ value: option.action, label: option.group + ' · ' + option.label }))}
          onChange={(value) => onChange(changeStepAction(step, value as StepAction))}
          disabled={disabled}
          required
        />
        <TextField
          id={idPrefix + '-label'}
          label="步骤标题（可选）"
          value={step.label ?? ''}
          onChange={(value) => onChange({ label: value })}
          placeholder={'缺省：' + meta.label}
          hint="写入官方 test.step 的标题，便于失败定位"
          disabled={disabled}
          maxLength={200}
        />
      </div>

      <p className="muted step-hint">{meta.hint}</p>

      {meta.semantic ? (
        <SemanticStepEditor
          step={step}
          index={index}
          semantics={semantics}
          semanticsLoading={semanticsLoading}
          errorAt={errorAt}
          disabled={disabled}
          onChange={onChange}
        />
      ) : null}

      {meta.target === 'required' || meta.target === 'optional' ? (
        step.target ? (
          <div className="target-editor">
            <LocatorBuilder
              target={step.target}
              onChange={(target) => onChange({ target })}
              idPrefix={idPrefix + '-target'}
              errorAt={errorAt}
              path={'steps[' + String(index) + '].target'}
              disabled={disabled}
              allowPage={meta.targetKind !== 'locator'}
            />
            {meta.target === 'optional' ? (
              <button
                type="button"
                className="button button-plain button-small"
                disabled={disabled}
                onClick={() => onChange({ target: undefined })}
              >
                移除目标（改为页面级操作）
              </button>
            ) : null}
          </div>
        ) : (
          <button
            type="button"
            className="button button-plain button-small"
            disabled={disabled}
            onClick={() => onChange({ target: meta.targetKind === 'page' ? { by: 'page' } : defaultTarget() })}
          >
            添加目标定位器（{meta.target === 'required' ? '必填' : '可选'}）
          </button>
        )
      ) : null}

      {step.action === 'expectURL' ? (
        <CheckboxField
          id={idPrefix + '-exact'}
          label="精确匹配（exact）"
          checked={step.exact === true}
          onChange={(value) => onChange({ exact: value })}
          hint="glob 匹配时通常应关闭精确匹配"
          disabled={disabled}
        />
      ) : null}

      {step.action === 'expectURL' ? (
        <TextField
          id={idPrefix + '-url'}
          label="期望 URL 或 glob 模式"
          value={step.url ?? step.value ?? ''}
          onChange={(value) => onChange({ url: value, value: undefined })}
          placeholder="http://127.0.0.1:4174/ 或 **/login**"
          hint="官方 expect(page).toHaveURL；glob 匹配时请取消精确匹配"
          error={errorAt('url')}
          required
          disabled={disabled}
        />
      ) : null}

      {fields.map((rule) => (
        <StepFieldEditor
          key={rule.name}
          step={step}
          action={step.action}
          name={rule.name}
          idPrefix={idPrefix}
          errorAt={errorAt}
          disabled={disabled}
          onChange={onChange}
        />
      ))}

      {step.strictMode !== undefined || step.target !== undefined ? (
        <SelectField
          id={idPrefix + '-strict-mode'}
          label="多个匹配时（strictMode，可选）"
          value={step.strictMode ?? 'strict'}
          options={STRICT_MODE_OPTIONS}
          onChange={(value) =>
            onChange(value === 'strict' ? { strictMode: undefined } : { strictMode: value as Step['strictMode'] })
          }
          hint={FIELD_HINTS.strictMode}
          error={errorAt('strictMode')}
          disabled={disabled}
        />
      ) : null}

      <NumberField
        id={idPrefix + '-timeout'}
        label="步骤超时（毫秒，可选）"
        value={step.timeoutMs ?? ''}
        onChange={(value) => onChange({ timeoutMs: value === '' ? undefined : value })}
        min={0}
        max={120000}
        hint="0 表示使用官方默认；范围 0~120000"
        error={errorAt('timeoutMs')}
        disabled={disabled}
      />

      {stepErrors.length > 0 ? (
        <div className="form-errors" role="alert">
          <p className="form-errors-title">该步骤需要修正</p>
          <ul>
            {stepErrors.map((error) => (
              <li key={error.path + ':' + error.message}>
                <PlainText text={error.message} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
  );
}

/** 单字段渲染：由字段名决定控件类型（动作清单与必填性全部来自元数据） */
function StepFieldEditor({
  step,
  action,
  name,
  idPrefix,
  errorAt,
  disabled,
  onChange,
}: {
  step: Step;
  action: StepAction;
  name: WebStepFieldName;
  idPrefix: string;
  errorAt: (field: string) => string | undefined;
  disabled?: boolean;
  onChange: (patch: Partial<Step>) => void;
}) {
  const id = idPrefix + '-' + name;
  const hint = FIELD_HINTS[name];
  const patch = (value: unknown): void => onChange({ [name]: value } as Partial<Step>);

  if (name === 'value' && action !== 'expectURL') {
    const multiline = action === 'attach';
    return (
      <TextField
        id={id}
        label={multiline ? '内联文本内容' : '值'}
        value={step.value ?? ''}
        onChange={(value) => patch(value)}
        placeholder="支持 {{列名}} 变量"
        hint={hint}
        error={errorAt('value')}
        required={STEP_ACTION_META[action].value === 'required'}
        multiline={multiline}
        monospace={multiline}
        disabled={disabled}
      />
    );
  }

  if (name === 'url') {
    return (
      <TextField
        id={id}
        label={action === 'goto' ? '页面地址' : 'URL'}
        value={step.url ?? ''}
        onChange={(value) => patch(value)}
        placeholder="https://example.com 或 http://127.0.0.1:4174/?name={{名字}}"
        hint={hint}
        error={errorAt('url')}
        required={action === 'goto' || action === 'apiRequest' || action === 'route' || action === 'waitForURL'}
        disabled={disabled}
      />
    );
  }

  if (name === 'key') {
    return (
      <TextField
        id={id}
        label="键名"
        value={step.key ?? ''}
        onChange={(value) => patch(value)}
        placeholder="Enter"
        hint={hint}
        error={errorAt('key')}
        required
        disabled={disabled}
        listId="pw-step-keys"
      />
    );
  }

  if (name === 'files') {
    return (
      <TextField
        id={id}
        label="上传文件路径"
        value={(step.files ?? []).join('\n')}
        onChange={(value) => patch(value.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== ''))}
        placeholder={'fixtures/a.pdf\nfixtures/{{文件名}}'}
        hint={hint}
        error={errorAt('files')}
        required
        multiline
        monospace
        disabled={disabled}
      />
    );
  }

  if (name === 'headers') {
    return (
      <TextField
        id={id}
        label="请求头"
        value={Object.entries(step.headers ?? {})
          .map(([key, value]) => key + ': ' + value)
          .join('\n')}
        onChange={(text) => {
          const headers: Record<string, string> = {};
          for (const line of text.split(/\r?\n/u)) {
            const index = line.indexOf(':');
            if (index <= 0) continue;
            const key = line.slice(0, index).trim();
            if (key === '') continue;
            headers[key] = line.slice(index + 1).trim();
          }
          patch(headers);
        }}
        placeholder="Authorization: Bearer {{token}}"
        hint={hint}
        multiline
        monospace
        disabled={disabled}
      />
    );
  }

  if (name === 'targetTo') {
    return (
      <div className="nested-target">
        <p className="field-label">拖拽终点定位器</p>
        {step.targetTo === undefined ? (
          <button type="button" className="button button-plain button-small" disabled={disabled} onClick={() => patch(defaultTarget())}>
            添加拖拽终点
          </button>
        ) : (
          <>
            <LocatorBuilder
              target={step.targetTo}
              onChange={(target) => patch(target)}
              idPrefix={idPrefix + '-target-to'}
              errorAt={errorAt}
              path={'targetTo'}
              disabled={disabled}
              compact
              allowPage={false}
            />
            <button type="button" className="button button-plain button-small" disabled={disabled} onClick={() => patch(undefined)}>
              移除拖拽终点
            </button>
          </>
        )}
      </div>
    );
  }

  if (name === 'fullPage' || name === 'soft' || name === 'offline') {
    const checked = name === 'offline' ? step.offline === true : name === 'soft' ? step.soft === true : step.fullPage === true;
    const label = name === 'fullPage' ? '整页（fullPage）' : name === 'soft' ? '软断言（soft）' : '离线（offline）';
    return (
      <CheckboxField
        id={id}
        label={label}
        checked={checked}
        onChange={(value) => patch(value)}
        hint={hint}
        disabled={disabled}
      />
    );
  }

  if (name === 'exact') {
    return (
      <CheckboxField
        id={id}
        label="精确匹配（exact）"
        checked={step.exact === true}
        onChange={(value) => patch(value)}
        hint={action === 'expectURL' ? 'glob 匹配时通常应关闭精确匹配' : '默认包含匹配；勾选后要求完全相等'}
        disabled={disabled}
      />
    );
  }

  if (name === 'width' || name === 'height' || name === 'clickCount' || name === 'delayMs' || name === 'expectedStatus' || name === 'count' || name === 'routeStatus' || name === 'tabIndex' || name === 'x' || name === 'y') {
    const bounds: Record<string, { min: number; max: number }> = {
      width: { min: 100, max: 4096 },
      height: { min: 100, max: 4096 },
      clickCount: { min: 1, max: 3 },
      delayMs: { min: 0, max: 5000 },
      expectedStatus: { min: 100, max: 599 },
      count: { min: 0, max: 10000 },
      routeStatus: { min: 100, max: 599 },
      tabIndex: { min: 0, max: 20 },
      x: { min: -10000, max: 10000 },
      y: { min: -10000, max: 10000 },
    };
    const bound = bounds[name] ?? { min: 0, max: 10000 };
    const current = (step as unknown as Record<string, unknown>)[name];
    return (
      <NumberField
        id={id}
        label={name === 'width' ? '视口宽度' : name === 'height' ? '视口高度' : fieldLabel(name)}
        value={typeof current === 'number' ? current : ''}
        onChange={(value) => patch(value === '' ? undefined : value)}
        min={bound.min}
        max={bound.max}
        hint={hint}
        error={errorAt(name)}
        disabled={disabled}
      />
    );
  }

  if (CHOICE_OPTIONS[name] !== undefined) {
    const current = (step as unknown as Record<string, unknown>)[name];
    return (
      <SelectField
        id={id}
        label={name === 'state' ? '等待状态' : fieldLabel(name)}
        value={typeof current === 'string' ? current : ''}
        options={CHOICE_OPTIONS[name] ?? []}
        onChange={(value) => patch(value === '' ? undefined : value)}
        emptyLabel={name === 'button' ? '缺省（左键）' : '不设置'}
        hint={hint}
        error={errorAt(name)}
        disabled={disabled}
      />
    );
  }

  if (name === 'body' || name === 'routeBody' || name === 'eventInit') {
    const current = (step as unknown as Record<string, unknown>)[name];
    return (
      <TextField
        id={id}
        label={fieldLabel(name)}
        value={typeof current === 'string' ? current : ''}
        onChange={(value) => patch(value === '' ? undefined : value)}
        hint={hint}
        error={errorAt(name)}
        multiline
        monospace
        disabled={disabled}
      />
    );
  }

  // 其余字符串字段（routeContentType / eventType / savePath / path / attachName / contentType / name / sems…）
  const raw = (step as unknown as Record<string, unknown>)[name];
  const label = name === 'name' ? (action === 'expectAttribute' ? '属性名' : action === 'expectCSS' ? 'CSS 属性名' : '名称') : fieldLabel(name);
  return (
    <TextField
      id={id}
      label={label}
      value={typeof raw === 'string' ? raw : ''}
      onChange={(value) => patch(value === '' ? undefined : value)}
      hint={hint}
      error={errorAt(name)}
      disabled={disabled}
    />
  );
}

/** 「业务语义」行：语义选择器 + 仅按已声明参数渲染的入参 + 步数预览 */
function SemanticStepEditor({
  step,
  index,
  semantics,
  semanticsLoading,
  errorAt,
  disabled,
  onChange,
}: {
  step: Step;
  index: number;
  semantics: readonly SemanticListItem[];
  semanticsLoading?: boolean;
  errorAt: (field: string) => string | undefined;
  disabled?: boolean;
  onChange: (patch: Partial<Step>) => void;
}) {
  const prefix = 'step-' + String(index) + '-';
  const selected = semantics.find((item) => item.id === step.semanticId) ?? null;
  const params: readonly SemanticParam[] = selected?.params ?? [];
  const args = step.args ?? {};
  const missingRequired = missingRequiredSemanticArgs(step, params);
  const undeclared = undeclaredSemanticArgs(step, params);

  const selectSemantic = (semanticId: string): void => {
    const target = semantics.find((item) => item.id === semanticId) ?? null;
    // 切换语义时按键对齐实参：保留同名已填值，丢弃未声明键（编译期会告警）
    onChange(syncSemanticArgs({ ...step, semanticId }, target?.params ?? []));
  };

  const updateArg = (name: string, value: string): void => {
    onChange({ args: { ...args, [name]: value } });
  };

  return (
    <div className="target-box semantic-box">
      <div className="target-head">
        <span className="target-title">业务语义</span>
        {selected ? (
          <span className="badge badge-info">{selected.stepsCount} 步</span>
        ) : (
          <span className="badge badge-warning">未选择</span>
        )}
      </div>
      <div className="step-grid">
        <SelectField
          id={prefix + 'semantic-id'}
          label="引用的业务语义"
          value={step.semanticId ?? ''}
          options={semanticOptions(semantics)}
          onChange={selectSemantic}
          emptyLabel={semanticsLoading ? '正在加载业务语义…' : '请选择业务语义'}
          hint="语义在编译期展开为嵌套 test.step；运行详情可展开查看内部子步骤"
          error={errorAt('semanticId')}
          required
          disabled={disabled || semanticsLoading}
        />
      </div>

      {semantics.length === 0 && !semanticsLoading ? (
        <p className="muted">
          还没有可引用的业务语义；可先到 <a href={buildHref('/semantics')}>业务语义页</a> 创建（可只写自然语言）。
        </p>
      ) : null}

      {step.semanticId && !selected ? (
        <p className="field-warning">
          引用的业务语义不在列表中（可能已删除）：<code className="mono">{step.semanticId}</code>；请重新选择。
        </p>
      ) : null}

      {selected ? (
        <>
          <p className="muted">
            参数声明：{summarizeSemanticParams(params)} · 编译后展开 {selected.stepsCount} 步
            {selected.stepsCount === 0 ? '（该语义仍是草稿：没有步骤）' : ''}
          </p>
          {params.length > 0 ? (
            <div className="step-grid">
              {params.map((param) => (
                <TextField
                  key={param.name}
                  id={prefix + 'semantic-arg-' + param.name}
                  label={'参数 ' + param.name + (param.required === true ? '（必填）' : '')}
                  value={args[param.name] ?? ''}
                  onChange={(value) => updateArg(param.name, value)}
                  placeholder={param.defaultValue ?? '支持 {{列名}} 变量或固定文本'}
                  hint={[param.description, SEMANTIC_ARG_HINT, param.defaultValue ? '默认值：' + param.defaultValue : '']
                    .filter((part) => part !== undefined && part !== '')
                    .join(' · ')}
                  error={errorAt('args.' + param.name)}
                  required={param.required === true}
                  disabled={disabled}
                />
              ))}
            </div>
          ) : (
            <p className="muted">该语义没有声明参数；调用点不需要提供实参。</p>
          )}
          {missingRequired.length > 0 ? (
            <p className="field-warning">缺少必填实参：{missingRequired.join('、')}（保存会被后端以 INVALID_STEP 拒绝）</p>
          ) : null}
          {undeclared.length > 0 ? (
            <p className="field-warning">存在未声明的实参：{undeclared.join('、')}（编译期会产生告警，建议删除）</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
