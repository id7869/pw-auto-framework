/**
 * 定位器构建器（v2）：根定位族 + pipeline 算子链，实时预览官方 API 文本。
 *
 * 能力边界：
 * - 只编辑结构化 Target（contracts 的 targetSchema 形状），不生成代码、不执行；
 * - 预览文本与 packages/automation 的编译口径一致（见 lib/locator-preview.ts）；
 * - 结构约束（算子上限 / 嵌套层数 / frame 之后不得再 nth|first|last|and|or）就地提示，
 *   最终仍以服务端校验为准。
 */
import { useState } from 'react';
import type {
  FilterOp,
  FrameTarget,
  PipelineOp,
  PipelineTarget,
  Target,
  TargetOp,
} from '../api/types.ts';
import { PIPELINE_MAX_DEPTH, ROLE_STATE_FLAGS, TARGET_OPS } from '../api/types.ts';
import {
  COMMON_ROLES,
  TARGET_BY_OPTIONS,
  TARGET_OP_OPTIONS,
  emptyTargetFor,
  summarizeTarget,
} from '../lib/steps.ts';
import { emptyOp, previewLocator, previewTargetKind, TARGET_OP_LABELS } from '../lib/locator-preview.ts';
import { CheckboxField, Field, NumberField, SelectField, TextField } from './ui.tsx';

const TEXT_LABELS: Readonly<Record<string, string>> = {
  label: '表单标签文本',
  placeholder: '占位提示文本',
  text: '可见文本',
  alt: '图片替代文本',
  title: 'title 文本',
};

export interface LocatorBuilderProps {
  target: Target;
  onChange: (target: Target) => void;
  /** 控件 id 前缀（每步不同，保证可访问性与测试定位） */
  idPrefix: string;
  /** 错误查找（path 为表单内绝对路径） */
  errorAt?: (path: string) => string | undefined;
  /** 错误路径前缀，例如 steps[0].target */
  path?: string;
  disabled?: boolean;
  /** 紧凑模式：用于 and/or/child/filter 里嵌套的目标 */
  compact?: boolean;
  /** 是否隐藏标题行 */
  hideHeader?: boolean;
  /** 是否允许选择「页面」目标（页面级动作才允许；pipeline 根不允许） */
  allowPage?: boolean;
  /** 嵌套深度（1 起；用于阻止无限嵌套） */
  depth?: number;
}

export function LocatorBuilder({
  target,
  onChange,
  idPrefix,
  errorAt,
  path,
  disabled,
  compact,
  hideHeader,
  allowPage = true,
  depth = 1,
}: LocatorBuilderProps) {
  const prefix = path === undefined ? '' : path + '.';
  const errorFor = (suffix: string): string | undefined => errorAt?.(prefix + suffix);

  const changeBy = (by: string): void => {
    onChange(emptyTargetFor(by as Target['by']));
  };

  const byOptions = TARGET_BY_OPTIONS.filter((option) => allowPage || option.by !== 'page').map((option) => ({
    value: option.by,
    label: option.label,
  }));

  return (
    <div className={'locator-box' + (compact ? ' locator-box-compact' : '')}>
      {hideHeader ? null : (
        <div className="target-head">
          <span className="target-title">目标定位器</span>
          <span className="badge badge-neutral">{describeBy(target.by)}</span>
        </div>
      )}

      <div className="step-grid">
        <SelectField
          id={idPrefix + '-by'}
          label="定位方式"
          value={target.by}
          options={byOptions}
          onChange={changeBy}
          hint={TARGET_BY_OPTIONS.find((option) => option.by === target.by)?.hint}
          error={errorFor('by')}
          disabled={disabled}
        />
      </div>

      <TargetFields
        target={target}
        onChange={onChange}
        idPrefix={idPrefix}
        errorFor={errorFor}
        disabled={disabled}
        allowPage={allowPage}
        depth={depth}
      />

      <p className="muted target-summary">当前目标：{summarizeTarget(target)}</p>
      <LocatorPreview target={target} />
    </div>
  );
}

function describeBy(by: Target['by']): string {
  const option = TARGET_BY_OPTIONS.find((item) => item.by === by);
  return option?.label ?? by;
}

/** 官方 API 文本预览 + 产出类型 + 结构问题 */
function LocatorPreview({ target }: { target: Target }) {
  const expression = previewLocator(target);
  const kind = previewTargetKind(target);
  const kindLabel = kind === 'page' ? '页面' : kind === 'frameLocator' ? 'iframe（FrameLocator）' : '元素（Locator）';
  return (
    <div className="locator-preview-box">
      <p className="field-label">官方 API 预览（编译以 automation 为准）</p>
      <code className="code-inline break-all locator-preview" data-testid="locator-preview">
        {expression}
      </code>
      <p className="muted">
        产出：{kindLabel} · 含 {'{{列}}'} 变量时运行期按数据行替换
      </p>
    </div>
  );
}

function TargetFields({
  target,
  onChange,
  idPrefix,
  errorFor,
  disabled,
  allowPage,
  depth,
}: {
  target: Target;
  onChange: (target: Target) => void;
  idPrefix: string;
  errorFor: (suffix: string) => string | undefined;
  disabled?: boolean;
  allowPage: boolean;
  depth: number;
}) {
  switch (target.by) {
    case 'role':
      return (
        <>
          <div className="step-grid">
            <TextField
              id={idPrefix + '-role'}
              label="角色"
              value={target.role}
              onChange={(value) => onChange({ ...target, role: value })}
              placeholder="button / heading / textbox"
              hint="官方 getByRole 的角色名"
              error={errorFor('role')}
              required
              disabled={disabled}
              listId="pw-step-roles"
            />
            <TextField
              id={idPrefix + '-name'}
              label="可访问名称（可选）"
              value={target.name ?? ''}
              onChange={(value) => onChange({ ...target, name: value })}
              placeholder="保存"
              hint="对应官方 getByRole(role, { name })"
              error={errorFor('name')}
              disabled={disabled}
            />
            <CheckboxField
              id={idPrefix + '-exact'}
              label="名称精确匹配（exact）"
              checked={target.exact === true}
              onChange={(checked) => onChange(checked ? { ...target, exact: true } : omitKey(target, 'exact'))}
              disabled={disabled}
            />
            <NumberField
              id={idPrefix + '-level'}
              label="标题级别（可选，1~6）"
              value={target.level ?? ''}
              onChange={(value) => onChange(value === '' ? omitKey(target, 'level') : { ...target, level: value })}
              min={1}
              max={6}
              hint="仅 heading 角色常用"
              error={errorFor('level')}
              disabled={disabled}
            />
          </div>
          <div className="step-grid">
            {ROLE_STATE_FLAGS.map((flag) => (
              <CheckboxField
                key={flag}
                id={idPrefix + '-state-' + flag}
                label={ROLE_STATE_LABELS[flag] ?? flag}
                checked={target[flag] === true}
                onChange={(checked) => onChange(checked ? { ...target, [flag]: true } : omitKey(target, flag))}
                disabled={disabled}
              />
            ))}
          </div>
        </>
      );
    case 'testId':
      return (
        <TextField
          id={idPrefix + '-testid'}
          label="测试 ID（data-testid）"
          value={target.testId}
          onChange={(value) => onChange({ ...target, testId: value })}
          placeholder="hello"
          hint="官方 getByTestId；需要页面提供 data-testid"
          error={errorFor('testId')}
          required
          disabled={disabled}
        />
      );
    case 'label':
    case 'placeholder':
    case 'text':
    case 'alt':
    case 'title':
      return (
        <div className="step-grid">
          <TextField
            id={idPrefix + '-text'}
            label={TEXT_LABELS[target.by] ?? '定位文本'}
            value={target.text}
            onChange={(value) => onChange({ ...target, text: value })}
            hint="按官方定位器语义匹配页面文本"
            error={errorFor('text')}
            required
            disabled={disabled}
          />
          <CheckboxField
            id={idPrefix + '-exact'}
            label="文本精确匹配（exact）"
            checked={target.exact === true}
            onChange={(checked) => onChange(checked ? { ...target, exact: true } : omitKey(target, 'exact'))}
            disabled={disabled}
          />
        </div>
      );
    case 'css':
      return (
        <>
          <TextField
            id={idPrefix + '-selector'}
            label="CSS 选择器"
            value={target.selector}
            onChange={(value) => onChange({ ...target, selector: value })}
            placeholder="#submit, .btn-primary"
            error={errorFor('selector')}
            required
            disabled={disabled}
          />
          <p className="field-warning">不推荐：CSS 选择器在页面改版后容易失效，优先使用角色 / 标签 / 测试 ID。</p>
        </>
      );
    case 'xpath':
      return (
        <>
          <TextField
            id={idPrefix + '-selector'}
            label="XPath 选择器"
            value={target.selector}
            onChange={(value) => onChange({ ...target, selector: value })}
            placeholder="//button[@id='submit']"
            hint={'官方 locator("xpath=…")；不需要自己写 xpath= 前缀'}
            error={errorFor('selector')}
            required
            disabled={disabled}
          />
          <p className="field-warning">不推荐：XPath 依赖 DOM 结构，编译期会产生 XPATH_SELECTOR 告警。</p>
        </>
      );
    case 'page':
      return <p className="muted">页面级目标：该动作作用在当前页面（page），不需要元素定位。</p>;
    case 'frame':
      return (
        <FrameFields
          target={target}
          onChange={onChange}
          idPrefix={idPrefix}
          errorFor={errorFor}
          disabled={disabled}
          depth={depth}
        />
      );
    case 'pipeline':
      return (
        <PipelineFields
          target={target}
          onChange={onChange}
          idPrefix={idPrefix}
          errorFor={errorFor}
          disabled={disabled}
          allowPage={allowPage}
          depth={depth}
        />
      );
    default:
      return null;
  }
}

const ROLE_STATE_LABELS: Readonly<Record<string, string>> = {
  checked: '已勾选（checked）',
  disabled: '禁用（disabled）',
  expanded: '展开（expanded）',
  includeHidden: '包含隐藏（includeHidden）',
  pressed: '按下（pressed）',
  selected: '选中（selected）',
};

/** 去掉某个可选键（避免把 undefined / false 写进 strict schema） */
function omitKey<T extends object>(value: T, key: keyof T & string): T {
  const next = { ...value } as Record<string, unknown>;
  delete next[key];
  return next as T;
}

function FrameFields({
  target,
  onChange,
  idPrefix,
  errorFor,
  disabled,
  depth,
}: {
  target: FrameTarget;
  onChange: (target: Target) => void;
  idPrefix: string;
  errorFor: (suffix: string) => string | undefined;
  disabled?: boolean;
  depth: number;
}) {
  return (
    <>
      <div className="step-grid">
        <TextField
          id={idPrefix + '-frame-name'}
          label="iframe name（可选）"
          value={target.name ?? ''}
          onChange={(value) => onChange(value === '' ? omitKey(target, 'name') : { ...target, name: value })}
          placeholder="payment-frame"
          hint='官方 locator("iframe[name=…]")'
          error={errorFor('name')}
          disabled={disabled}
        />
        <TextField
          id={idPrefix + '-frame-url'}
          label="iframe URL 片段（可选）"
          value={target.url ?? ''}
          onChange={(value) => onChange(value === '' ? omitKey(target, 'url') : { ...target, url: value })}
          placeholder="/pay/"
          hint='官方 locator("iframe[src*=…]")'
          error={errorFor('url')}
          disabled={disabled}
        />
        <NumberField
          id={idPrefix + '-frame-index'}
          label="第几个 iframe（可选，0 起）"
          value={target.index ?? ''}
          onChange={(value) => onChange(value === '' ? omitKey(target, 'index') : { ...target, index: value })}
          min={0}
          max={64}
          error={errorFor('index')}
          disabled={disabled}
        />
      </div>
      <p className="muted">三项都为空时官方取第一个 iframe（page.frameLocator('iframe')）。</p>
      {depth >= PIPELINE_MAX_DEPTH ? (
        <p className="field-warning">嵌套层数已达上限（{PIPELINE_MAX_DEPTH} 层），如需更复杂的 iframe 组合请改用 code 模式。</p>
      ) : (
        <NestedTarget
          label="用定位器描述 iframe 元素本身（优先于 name/url/index）"
          value={target.target}
          onChange={(next) => onChange(next === undefined ? omitKey(target, 'target') : { ...target, target: next })}
          idPrefix={idPrefix + '-frame-target'}
          errorAt={errorFor}
          disabled={disabled}
          depth={depth + 1}
        />
      )}
    </>
  );
}

function PipelineFields({
  target,
  onChange,
  idPrefix,
  errorFor,
  disabled,
  allowPage,
  depth,
}: {
  target: PipelineTarget;
  onChange: (target: Target) => void;
  idPrefix: string;
  errorFor: (suffix: string) => string | undefined;
  disabled?: boolean;
  allowPage: boolean;
  depth: number;
}) {
  const [newOp, setNewOp] = useState<TargetOp>('filter');

  const updateOps = (ops: PipelineOp[]): void => onChange({ ...target, ops });

  const moveOp = (index: number, direction: -1 | 1): void => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= target.ops.length) return;
    const next = [...target.ops];
    const current = next[index];
    const other = next[targetIndex];
    if (current === undefined || other === undefined) return;
    next[index] = other;
    next[targetIndex] = current;
    updateOps(next);
  };

  return (
    <div className="pipeline-box">
      <p className="field-label">基准定位器（pipeline 的 root）</p>
      <LocatorBuilder
        target={target.root}
        onChange={(root) => onChange({ ...target, root })}
        idPrefix={idPrefix + '-root'}
        errorAt={(suffix) => errorFor('root.' + suffix)}
        path={undefined}
        disabled={disabled}
        compact
        hideHeader
        allowPage={false}
        depth={depth}
      />

      <p className="field-label">算子链（按顺序编译为官方链式调用）</p>
      {target.ops.length === 0 ? <p className="muted">还没有算子；至少需要 1 个（例如 filter / nth / child）。</p> : null}
      {target.ops.map((op, index) => (
        <OpRow
          key={index}
          op={op}
          index={index}
          total={target.ops.length}
          idPrefix={idPrefix + '-op' + String(index)}
          errorFor={(suffix) => errorFor('ops[' + String(index) + '].' + suffix)}
          disabled={disabled}
          depth={depth + 1}
          onChange={(next) => updateOps(target.ops.map((item, current) => (current === index ? next : item)))}
          onMove={(direction) => moveOp(index, direction)}
          onRemove={() => updateOps(target.ops.filter((_, current) => current !== index))}
        />
      ))}

      <div className="add-step-row">
        <SelectField
          id={idPrefix + '-new-op'}
          label="追加算子"
          value={newOp}
          options={TARGET_OP_OPTIONS.map((option) => ({ value: option.op, label: option.label }))}
          onChange={(value) => setNewOp(value as TargetOp)}
          disabled={disabled || target.ops.length >= 8}
          hint="官方 Link：nth / first / last / filter / and / or / 子定位器 / frameLocator"
        />
        <button
          type="button"
          className="button"
          disabled={disabled || target.ops.length >= 8}
          onClick={() => updateOps([...target.ops, emptyOp(newOp)])}
        >
          追加算子
        </button>
      </div>
    </div>
  );
}

function OpRow({
  op,
  index,
  total,
  idPrefix,
  errorFor,
  disabled,
  depth,
  onChange,
  onMove,
  onRemove,
}: {
  op: PipelineOp;
  index: number;
  total: number;
  idPrefix: string;
  errorFor: (suffix: string) => string | undefined;
  disabled?: boolean;
  depth: number;
  onChange: (op: PipelineOp) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}) {
  const label = TARGET_OP_LABELS[op.op] ?? op.op;
  const changeOpType = (next: string): void => {
    if (next === op.op) return;
    onChange(emptyOp(next as TargetOp));
  };

  return (
    <article className="op-row" aria-labelledby={idPrefix + '-title'}>
      <header className="op-row-head">
        <h4 id={idPrefix + '-title'}>
          算子 {index + 1} · {label}
        </h4>
        <div className="step-actions">
          <button
            type="button"
            className="button button-small"
            disabled={disabled || index === 0}
            onClick={() => onMove(-1)}
            aria-label={'上移第 ' + String(index + 1) + ' 个算子'}
          >
            上移
          </button>
          <button
            type="button"
            className="button button-small"
            disabled={disabled || index === total - 1}
            onClick={() => onMove(1)}
            aria-label={'下移第 ' + String(index + 1) + ' 个算子'}
          >
            下移
          </button>
          <button
            type="button"
            className="button button-small button-danger"
            disabled={disabled}
            onClick={onRemove}
            aria-label={'删除第 ' + String(index + 1) + ' 个算子'}
          >
            删除
          </button>
        </div>
      </header>

      <div className="step-grid">
        <SelectField
          id={idPrefix + '-type'}
          label="算子"
          value={op.op}
          options={TARGET_OPS.map((item) => ({ value: item, label: TARGET_OP_LABELS[item] }))}
          onChange={changeOpType}
          hint="官方 Link：.nth() / .first() / .last() / .filter() / .and() / .or() / 相对定位 / .frameLocator()"
          disabled={disabled}
        />
        {op.op === 'nth' ? (
          <NumberField
            id={idPrefix + '-index'}
            label="第 n 个（0 起）"
            value={op.index}
            onChange={(value) => onChange({ op: 'nth', index: value === '' ? 0 : value })}
            min={0}
            max={9999}
            error={errorFor('index')}
            required
            disabled={disabled}
          />
        ) : null}
      </div>

      {op.op === 'filter' ? (
        <FilterFields
          op={op}
          idPrefix={idPrefix}
          errorFor={errorFor}
          disabled={disabled}
          depth={depth}
          onChange={onChange}
        />
      ) : null}

      {op.op === 'and' || op.op === 'or' || op.op === 'child' || op.op === 'frame' ? (
        depth > PIPELINE_MAX_DEPTH - 1 ? (
          <p className="field-warning">嵌套层数已达上限（{PIPELINE_MAX_DEPTH} 层），请拆分步骤或改用 code 模式。</p>
        ) : (
          <LocatorBuilder
            target={op.target}
            onChange={(next) => onChange({ op: op.op, target: next })}
            idPrefix={idPrefix + '-target'}
            errorAt={(suffix) => errorFor('target.' + suffix)}
            disabled={disabled}
            compact
            hideHeader
            allowPage={false}
            depth={depth}
          />
        )
      ) : null}
    </article>
  );
}

function FilterFields({
  op,
  idPrefix,
  errorFor,
  disabled,
  depth,
  onChange,
}: {
  op: FilterOp;
  idPrefix: string;
  errorFor: (suffix: string) => string | undefined;
  disabled?: boolean;
  depth: number;
  onChange: (op: PipelineOp) => void;
}) {
  const patch = (changes: Partial<FilterOp>): void => {
    const next: FilterOp = { ...op, ...changes };
    if (next.hasText === undefined || next.hasText === '') delete next.hasText;
    if (next.hasNotText === undefined || next.hasNotText === '') delete next.hasNotText;
    if (next.has === undefined) delete next.has;
    if (next.hasNot === undefined) delete next.hasNot;
    if (next.visible !== true) delete next.visible;
    onChange(next);
  };

  return (
    <>
      <div className="step-grid">
        <TextField
          id={idPrefix + '-has-text'}
          label="包含文本（hasText）"
          value={op.hasText ?? ''}
          onChange={(value) => patch({ hasText: value })}
          placeholder="删除"
          hint="官方 locator.filter({ hasText })；支持 {{列}} 变量"
          disabled={disabled}
        />
        <TextField
          id={idPrefix + '-has-not-text'}
          label="排除文本（hasNotText）"
          value={op.hasNotText ?? ''}
          onChange={(value) => patch({ hasNotText: value })}
          placeholder="草稿"
          hint="官方 locator.filter({ hasNotText })"
          disabled={disabled}
        />
        <CheckboxField
          id={idPrefix + '-visible'}
          label="仅可见（visible）"
          checked={op.visible === true}
          onChange={(checked) => patch({ visible: checked ? true : undefined })}
          disabled={disabled}
        />
      </div>

      {depth > PIPELINE_MAX_DEPTH - 1 ? (
        <p className="field-warning">嵌套层数已达上限（{PIPELINE_MAX_DEPTH} 层），请拆分步骤或改用 code 模式。</p>
      ) : (
        <>
          <NestedTarget
            label="包含子元素（has）：子定位器"
            value={op.has}
            onChange={(next) => patch({ has: next })}
            idPrefix={idPrefix + '-has'}
            errorAt={errorFor}
            disabled={disabled}
            depth={depth}
          />
          <NestedTarget
            label="排除子元素（hasNot）：子定位器"
            value={op.hasNot}
            onChange={(next) => patch({ hasNot: next })}
            idPrefix={idPrefix + '-has-not'}
            errorAt={errorFor}
            disabled={disabled}
            depth={depth}
          />
        </>
      )}
    </>
  );
}

/** 可选的嵌套定位器（has / hasNot / frame.target / 拖拽终点） */
export function NestedTarget({
  label,
  value,
  onChange,
  idPrefix,
  errorAt,
  disabled,
  depth,
}: {
  label: string;
  value: Target | undefined;
  onChange: (target: Target | undefined) => void;
  idPrefix: string;
  errorAt?: (suffix: string) => string | undefined;
  disabled?: boolean;
  depth: number;
}) {
  return (
    <div className="nested-target">
      <div className="step-actions">
        <span className="field-label">{label}</span>
        {value === undefined ? (
          <button
            type="button"
            className="button button-plain button-small"
            disabled={disabled}
            onClick={() => onChange(emptyTargetFor('testId'))}
          >
            添加定位器
          </button>
        ) : (
          <button
            type="button"
            className="button button-plain button-small"
            disabled={disabled}
            onClick={() => onChange(undefined)}
          >
            移除
          </button>
        )}
      </div>
      {value === undefined ? null : (
        <LocatorBuilder
          target={value}
          onChange={onChange}
          idPrefix={idPrefix}
          errorAt={errorAt}
          disabled={disabled}
          compact
          hideHeader
          allowPage={false}
          depth={depth + 1}
        />
      )}
    </div>
  );
}
