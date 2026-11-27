/**
 * 业务语义（v5）纯逻辑工具：表单校验、参数摘要、删除冲突文案与草稿态判定。
 * 不依赖 DOM/React，便于 vitest 直接单测；边界与 packages/contracts/src/semantic.ts 同口径。
 */
import type { ApiErrorInfo } from '../api/http.ts';
import type { Semantic, SemanticListItem, SemanticParam } from '../api/types.ts';
import type { FieldError } from './validation.ts';
import { SEMANTIC_ARG_KEY_PATTERN } from './steps.ts';

/** 业务语义硬上限（与 packages/contracts/src/semantic.ts 的 SEMANTIC_LIMITS 对齐） */
export const SEMANTIC_LIMITS = {
  maxSteps: 50,
  maxParams: 20,
  maxDepth: 3,
  maxExpandedSteps: 500,
  maxNameChars: 60,
  maxDescriptionChars: 2000,
  maxParamDescriptionChars: 500,
  maxArgValueChars: 8192,
} as const;

export interface SemanticFormValues {
  name: string;
  description: string;
  /** 参数声明（草稿态可为空，accept 后由服务端派生） */
  params: SemanticParam[];
}

/** 名称/描述/参数声明的本地校验（步骤与 NL 的二选一由服务端草稿态规则兜底） */
export function validateSemanticForm(values: SemanticFormValues): FieldError[] {
  const errors: FieldError[] = [];
  const name = values.name.trim();
  if (name === '') {
    errors.push({ path: 'name', message: '请填写业务语义名称' });
  } else if (name.length > SEMANTIC_LIMITS.maxNameChars) {
    errors.push({ path: 'name', message: `名称不能超过 ${String(SEMANTIC_LIMITS.maxNameChars)} 个字符` });
  }
  if (values.description.length > SEMANTIC_LIMITS.maxDescriptionChars) {
    errors.push({
      path: 'description',
      message: `描述不能超过 ${String(SEMANTIC_LIMITS.maxDescriptionChars)} 个字符`,
    });
  }
  if (values.params.length > SEMANTIC_LIMITS.maxParams) {
    errors.push({ path: 'params', message: `参数最多 ${String(SEMANTIC_LIMITS.maxParams)} 个` });
  }
  const seen = new Set<string>();
  values.params.forEach((param, index) => {
    errors.push(...validateSemanticParam(param, index, seen));
    if (!seen.has(param.name)) seen.add(param.name);
  });
  return errors;
}

/** 单个参数声明校验（参数名是编译后的对象键/参数名，必须是安全标识符） */
export function validateSemanticParam(param: SemanticParam, index: number, seen?: Set<string>): FieldError[] {
  const errors: FieldError[] = [];
  const path = `params[${String(index)}]`;
  const name = param.name.trim();
  if (name === '') {
    errors.push({ path: `${path}.name`, message: `第 ${String(index + 1)} 个参数的参数名不能为空` });
  } else if (!SEMANTIC_ARG_KEY_PATTERN.test(name)) {
    errors.push({
      path: `${path}.name`,
      message: `参数名「${name}」不合法（只允许字母/数字/下划线，且不能以数字开头）`,
    });
  } else if (seen?.has(name)) {
    errors.push({ path: `${path}.name`, message: `参数名「${name}」重复` });
  }
  const description = param.description ?? '';
  if (description.length > SEMANTIC_LIMITS.maxParamDescriptionChars) {
    errors.push({
      path: `${path}.description`,
      message: `参数说明不能超过 ${String(SEMANTIC_LIMITS.maxParamDescriptionChars)} 个字符`,
    });
  }
  const defaultValue = param.defaultValue ?? '';
  if (defaultValue.length > SEMANTIC_LIMITS.maxArgValueChars) {
    errors.push({
      path: `${path}.defaultValue`,
      message: `默认值不能超过 ${String(SEMANTIC_LIMITS.maxArgValueChars)} 个字符`,
    });
  }
  return errors;
}

/** 参数摘要（列表/选择器展示）：name（必填）、name?、name=默认值 */
export function summarizeSemanticParams(params: readonly SemanticParam[], emptyText = '无参数'): string {
  if (params.length === 0) return emptyText;
  return params
    .map((param) => {
      const suffix = param.required === true ? '（必填）' : '';
      const fallback =
        param.defaultValue !== undefined && param.defaultValue !== '' ? `=${param.defaultValue}` : '';
      return `${param.name}${fallback}${suffix}`;
    })
    .join('，');
}

/** 语义的 NL 状态徽标文案（无 NL = 未维护语言意图） */
export function semanticNlBadge(item: Pick<SemanticListItem, 'hasNl' | 'nl'>): {
  label: string;
  tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
} {
  const status = item.nl?.status;
  if (!item.hasNl || !status) return { label: '无 NL', tone: 'neutral' };
  switch (status) {
    case 'draft':
      return { label: 'NL 草稿', tone: 'neutral' };
    case 'generating':
      return { label: 'NL 生成中', tone: 'info' };
    case 'generated':
      return { label: 'NL 可运行', tone: 'success' };
    case 'stale':
      return { label: 'NL 已过期', tone: 'warning' };
    default:
      return { label: 'NL 无效', tone: 'danger' };
  }
}

/** 语义是否处于草稿态（steps 为空但保留了 NL 意图） */
export function isSemanticDraft(item: Pick<Semantic, 'steps'> | Pick<SemanticListItem, 'stepsCount'>): boolean {
  if ('steps' in item) return item.steps.length === 0;
  return item.stepsCount === 0;
}

/**
 * 删除被引用（409 SEMANTIC_IN_USE）的中文提示：错误 message + details 里的引用用例逐条列出。
 * 后端 details.path 形如 `cases[case_1]`，message 形如「用例「X」引用了该语义（步骤：st_1, st_2）」。
 */
export function semanticDeleteConflictLines(error: ApiErrorInfo): string[] {
  if (error.code !== 'SEMANTIC_IN_USE') {
    return [error.message];
  }
  const lines = [error.message];
  for (const detail of error.details ?? []) {
    lines.push(detail.message);
  }
  return lines;
}

/** 引用信息（active/deleted）→ 表格行数据 */
export function semanticUsageRows(
  usage: { active: readonly { caseId: string; caseName: string; stepIds: readonly string[] }[]; deleted: readonly { caseId: string; caseName: string; stepIds: readonly string[] }[] } | null | undefined,
): { caseId: string; caseName: string; stepIds: string; deleted: boolean }[] {
  if (!usage) return [];
  const rows: { caseId: string; caseName: string; stepIds: string; deleted: boolean }[] = [];
  for (const reference of usage.active) {
    rows.push({ caseId: reference.caseId, caseName: reference.caseName, stepIds: reference.stepIds.join(', '), deleted: false });
  }
  for (const reference of usage.deleted) {
    rows.push({ caseId: reference.caseId, caseName: reference.caseName, stepIds: reference.stepIds.join(', '), deleted: true });
  }
  return rows;
}

/** 语义选项（步骤编辑器的选择器）：名称 + 步数 + 是否草稿 */
export function semanticOptions(
  items: readonly SemanticListItem[],
): { value: string; label: string }[] {
  return items.map((item) => ({
    value: item.id,
    label: `${item.name}（${String(item.stepsCount)} 步${item.paramsCount > 0 ? ` / ${String(item.paramsCount)} 参数` : ''}）`,
  }));
}
