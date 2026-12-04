/**
 * 前端表单校验（与 docs/api-contract.md 的边界一致；后端仍会二次校验）。
 * 只校验「用户可见输入」；不重算运行状态、不重写差异分类（架构 §6 禁止）。
 */
import type {
  BaselineCreator,
  BaselineScope,
  BrowserName,
  CaseInput,
  CaseMode,
  CaseStatus,
  DatasetCreateInput,
  DatasetSource,
  CaseConfig,
  CaseConfigUseValue,
  RunOptions,
  ScreenshotMode,
  Step,
  TraceMode,
  VideoMode,
} from '../api/types.ts';
import { CASE_CONFIG_USE_KEYS } from '../api/types.ts';
import { isValidColumnName } from '../api/endpoints.ts';
import { normalizeSteps, validateSteps } from './steps.ts';

export interface FieldError {
  path: string;
  message: string;
}

export interface CaseFormValues {
  name: string;
  description: string;
  mode: CaseMode;
  steps: Step[];
  code: string;
  tagsText: string;
  status: CaseStatus;
  /** v4：所属被测系统（空串/缺省 = 未归属，按首个 goto 域名推断） */
  systemId?: string;
  /** v4：登录态模式（none = 明确不使用登录态；缺省 = inherit） */
  authMode?: 'inherit' | 'none';
  /** v2：用例级运行配置（缺省 = 不覆盖官方配置） */
  config?: CaseConfigFormValues;
}

// ── v2：用例级运行配置（官方 test.use / configure 的表单投影）─────────────

/**
 * 运行配置的表单形态：全部以「文本 + 数字」编辑，提交前归一成 CaseConfig。
 * 空文本 / 空数字 = 不设置该键（对应合同的可选字段）。
 */
export interface CaseConfigFormValues {
  /** use 白名单键的 JSON 对象文本，例如 {"locale":"zh-CN"} */
  useText: string;
  /** 参与的项目名（逗号分隔，≤8） */
  projectsText: string;
  /** 用例级超时（官方 timeout，100~3600000） */
  timeoutMs: number | '';
  /** 用例级重试（0~5） */
  retries: number | '';
  /** 官方 tags（逗号分隔，≤10，每个 ≤30 字符） */
  tagsText: string;
  /** 官方 test.skip / fixme / fail / slow */
  testStatus: '' | 'skip' | 'fixme' | 'fail' | 'slow';
  /** test.describe.configure({ mode: 'serial' }) */
  serial: boolean;
  /** annotations：每行一个 type 或 type: description（≤10） */
  annotationsText: string;
  /** expect.timeoutMs（100~120000） */
  expectTimeoutMs: number | '';
  /** expect.toHaveScreenshot.threshold（0~1） */
  threshold: number | '';
  /** expect.toHaveScreenshot.maxDiffPixels（0~100000） */
  maxDiffPixels: number | '';
  /** expect.toHaveScreenshot.maxDiffPixelRatio（0~1） */
  maxDiffPixelRatio: number | '';
}

export function emptyCaseConfigForm(): CaseConfigFormValues {
  return {
    useText: '',
    projectsText: '',
    timeoutMs: '',
    retries: '',
    tagsText: '',
    testStatus: '',
    serial: false,
    annotationsText: '',
    expectTimeoutMs: '',
    threshold: '',
    maxDiffPixels: '',
    maxDiffPixelRatio: '',
  };
}

/** 已有用例的 config → 表单（缺省 = 全空） */
export function caseConfigToForm(config: CaseConfig | null | undefined): CaseConfigFormValues {
  const base = emptyCaseConfigForm();
  if (!config) return base;
  const use = config.use ?? {};
  const annotations = config.annotations ?? [];
  const shot = config.expect?.toHaveScreenshot;
  return {
    useText: Object.keys(use).length === 0 ? '' : JSON.stringify(use, null, 2),
    projectsText: (config.projects ?? []).join(', '),
    timeoutMs: config.timeoutMs ?? '',
    retries: config.retries ?? '',
    tagsText: (config.tags ?? []).join(', '),
    testStatus: config.testStatus ?? '',
    serial: config.serial === true,
    annotationsText: annotations.map((item) => (item.description ? item.type + ': ' + item.description : item.type)).join('\n'),
    expectTimeoutMs: config.expect?.timeoutMs ?? '',
    threshold: shot?.threshold ?? '',
    maxDiffPixels: shot?.maxDiffPixels ?? '',
    maxDiffPixelRatio: shot?.maxDiffPixelRatio ?? '',
  };
}

const CASE_CONFIG_TEST_STATUSES: readonly string[] = ['skip', 'fixme', 'fail', 'slow'];

/** use 文本解析（JSON 对象；键必须在白名单内，值只能是标量或字符串数组） */
export function parseCaseConfigUse(text: string): { ok: true; value: Record<string, CaseConfigUseValue> } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: {} };
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, message: 'use 必须是合法 JSON 对象，例如 {"locale":"zh-CN"}' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, message: 'use 必须是 JSON 对象（键 → 值）' };
  }
  const value: Record<string, CaseConfigUseValue> = {};
  for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
    if (!(CASE_CONFIG_USE_KEYS as readonly string[]).includes(key)) {
      return { ok: false, message: 'use 的键「' + key + '」不在白名单内（允许：' + CASE_CONFIG_USE_KEYS.join(' / ') + '）' };
    }
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      value[key] = raw;
      continue;
    }
    if (Array.isArray(raw) && raw.every((item) => typeof item === 'string' && item.length <= 512) && raw.length <= 16) {
      value[key] = raw as string[];
      continue;
    }
    return { ok: false, message: 'use 的键「' + key + '」的取值只支持字符串 / 数字 / 布尔 / 字符串数组' };
  }
  return { ok: true, value };
}

function isNumberInRange(value: number | '', min: number, max: number): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

/** 运行配置校验（错误路径以 config 前缀，便于就地提示） */
export function validateCaseConfigForm(values: CaseConfigFormValues): FieldError[] {
  const errors: FieldError[] = [];
  const parsedUse = parseCaseConfigUse(values.useText);
  if (!parsedUse.ok) errors.push({ path: 'config.use', message: parsedUse.message });

  const projects = parseTagsInput(values.projectsText);
  if (projects.length > 8) errors.push({ path: 'config.projects', message: '参与项目最多 8 个' });
  for (const project of projects) {
    if (project.length > 64) errors.push({ path: 'config.projects', message: '项目名「' + project + '」超过 64 个字符' });
  }

  if (values.timeoutMs !== '' && !isNumberInRange(values.timeoutMs, 100, 3600000)) {
    errors.push({ path: 'config.timeoutMs', message: '用例级超时需为 100~3600000 毫秒' });
  }
  if (values.retries !== '' && !isNumberInRange(values.retries, 0, 5)) {
    errors.push({ path: 'config.retries', message: '用例级重试需为 0~5 的整数' });
  }

  const tags = parseTagsInput(values.tagsText);
  if (tags.length > 10) errors.push({ path: 'config.tags', message: '官方 tags 最多 10 个' });
  for (const tag of tags) {
    if (tag.length > MAX_TAG_LENGTH) errors.push({ path: 'config.tags', message: '标签「' + tag + '」超过 ' + String(MAX_TAG_LENGTH) + ' 个字符' });
  }

  if (values.testStatus !== '' && !CASE_CONFIG_TEST_STATUSES.includes(values.testStatus)) {
    errors.push({ path: 'config.testStatus', message: '用例状态只允许 skip / fixme / fail / slow' });
  }

  const annotations = parseAnnotationLines(values.annotationsText);
  if (annotations.length > 10) errors.push({ path: 'config.annotations', message: '注解最多 10 条' });
  for (const annotation of annotations) {
    if (annotation.type.length > 64) errors.push({ path: 'config.annotations', message: '注解 type 不能超过 64 个字符' });
    if ((annotation.description ?? '').length > 500) {
      errors.push({ path: 'config.annotations', message: '注解描述不能超过 500 个字符' });
    }
  }

  if (values.expectTimeoutMs !== '' && !isNumberInRange(values.expectTimeoutMs, 100, 120000)) {
    errors.push({ path: 'config.expect.timeoutMs', message: '断言超时需为 100~120000 毫秒' });
  }
  if (values.threshold !== '' && !(typeof values.threshold === 'number' && values.threshold >= 0 && values.threshold <= 1)) {
    errors.push({ path: 'config.expect.threshold', message: '截图阈值需为 0~1 之间的小数' });
  }
  if (values.maxDiffPixels !== '' && !isNumberInRange(values.maxDiffPixels, 0, 100000)) {
    errors.push({ path: 'config.expect.maxDiffPixels', message: '允许差异像素需为 0~100000 的整数' });
  }
  if (values.maxDiffPixelRatio !== '' && !(typeof values.maxDiffPixelRatio === 'number' && values.maxDiffPixelRatio >= 0 && values.maxDiffPixelRatio <= 1)) {
    errors.push({ path: 'config.expect.maxDiffPixelRatio', message: '允许差异比例需为 0~1 之间的小数' });
  }

  return errors;
}

/** annotations 文本 → 合同形态（每行 type 或 type: description） */
function parseAnnotationLines(text: string): { type: string; description?: string }[] {
  const items: { type: string; description?: string }[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === '') continue;
    const index = line.indexOf(':');
    if (index <= 0) {
      items.push({ type: line });
      continue;
    }
    const type = line.slice(0, index).trim();
    const description = line.slice(index + 1).trim();
    if (type === '') continue;
    items.push(description === '' ? { type } : { type, description });
  }
  return items;
}

/**
 * 表单 → 合同 config（全部为空时返回 null：表示不覆盖任何官方配置）。
 * 纪律：只输出已填写的键（合同 schema 是 strict，空对象会变成无意义的 config）。
 */
export function buildCaseConfig(values: CaseFormValues): CaseConfig | null {
  const form = values.config ?? emptyCaseConfigForm();
  const config: CaseConfig = {};

  const parsedUse = parseCaseConfigUse(form.useText);
  if (parsedUse.ok && Object.keys(parsedUse.value).length > 0) config.use = parsedUse.value;

  const projects = parseTagsInput(form.projectsText);
  if (projects.length > 0) config.projects = projects;

  if (form.timeoutMs !== '') config.timeoutMs = form.timeoutMs;
  if (form.retries !== '') config.retries = form.retries;

  const tags = parseTagsInput(form.tagsText);
  if (tags.length > 0) config.tags = tags;
  if (form.testStatus !== '') config.testStatus = form.testStatus;
  if (form.serial) config.serial = true;

  const annotations = parseAnnotationLines(form.annotationsText);
  if (annotations.length > 0) config.annotations = annotations;

  const expectConfig: CaseConfig['expect'] = {};
  if (form.expectTimeoutMs !== '') expectConfig.timeoutMs = form.expectTimeoutMs;
  const shot: NonNullable<NonNullable<CaseConfig['expect']>['toHaveScreenshot']> = {};
  if (form.threshold !== '') shot.threshold = form.threshold;
  if (form.maxDiffPixels !== '') shot.maxDiffPixels = form.maxDiffPixels;
  if (form.maxDiffPixelRatio !== '') shot.maxDiffPixelRatio = form.maxDiffPixelRatio;
  if (Object.keys(shot).length > 0) expectConfig.toHaveScreenshot = shot;
  if (Object.keys(expectConfig).length > 0) config.expect = expectConfig;

  return Object.keys(config).length === 0 ? null : config;
}


export interface DatasetRowDraft {
  enabled: boolean;
  /** 单元格按文本编辑；提交时统一作为字符串值 */
  values: Record<string, string>;
}

export interface DatasetFormValues {
  name: string;
  source: DatasetSource;
  columns: string[];
  rows: DatasetRowDraft[];
}

export interface SuiteFormValues {
  name: string;
  description: string;
  caseIds: string[];
}

export interface BaselineFormValues {
  scope: BaselineScope;
  scopeId: string;
  runId: string;
  name: string;
  note: string;
  createdBy: BaselineCreator;
}

export interface ComparisonFormValues {
  baselineId: string;
  runId: string;
}

export const MAX_CASE_NAME = 200;
export const MAX_CASE_DESCRIPTION = 2000;
export const MAX_CASE_TAGS = 20;
export const MAX_TAG_LENGTH = 30;
export const MAX_CODE_LENGTH = 200000;
export const MAX_DATASET_ROWS = 500;
export const MAX_DATASET_COLUMNS = 50;
export const MAX_CELL_LENGTH = 8192;

export function parseTagsInput(text: string): string[] {
  const parts = text
    .split(/[,，、\n\r]+/u)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const unique: string[] = [];
  for (const part of parts) {
    if (!unique.includes(part)) unique.push(part);
  }
  return unique;
}

export function formatTagsInput(tags: readonly string[]): string {
  return tags.join(', ');
}

/** 用例表单校验，覆盖合同 §2.1/§2.2 的边界 */
export function validateCaseForm(values: CaseFormValues): FieldError[] {
  const errors: FieldError[] = [];
  const name = values.name.trim();
  if (name === '') {
    errors.push({ path: 'name', message: '请填写用例名称' });
  } else if (name.length > MAX_CASE_NAME) {
    errors.push({ path: 'name', message: `用例名称不能超过 ${String(MAX_CASE_NAME)} 个字符` });
  }

  if (values.description.length > MAX_CASE_DESCRIPTION) {
    errors.push({ path: 'description', message: `描述不能超过 ${String(MAX_CASE_DESCRIPTION)} 个字符` });
  }

  const tags = parseTagsInput(values.tagsText);
  if (tags.length > MAX_CASE_TAGS) {
    errors.push({ path: 'tags', message: `标签最多 ${String(MAX_CASE_TAGS)} 个` });
  } else {
    for (const tag of tags) {
      if (tag.length > MAX_TAG_LENGTH) {
        errors.push({ path: 'tags', message: `标签「${tag}」超过 ${String(MAX_TAG_LENGTH)} 个字符` });
      }
    }
  }

  if (values.mode === 'code') {
    if (values.code.trim() === '') {
      errors.push({ path: 'code', message: '原始代码模式下必须填写 Playwright Test 代码' });
    } else if (values.code.length > MAX_CODE_LENGTH) {
      errors.push({ path: 'code', message: `代码不能超过 ${String(MAX_CODE_LENGTH)} 个字符` });
    }
  } else {
    errors.push(...validateSteps(values.steps));
  }

  // v2：运行配置（空表单 = 不覆盖，不产生错误）
  errors.push(...validateCaseConfigForm(values.config ?? emptyCaseConfigForm()));

  return errors;
}

export function toCaseInput(values: CaseFormValues): CaseInput {
  const mode = values.mode;
  const input: CaseInput = {
    name: values.name.trim(),
    description: values.description.trim(),
    mode,
    tags: parseTagsInput(values.tagsText),
  };
  if (mode === 'steps') {
    input.steps = normalizeSteps(values.steps);
    input.code = null;
  } else {
    input.code = values.code;
    input.steps = [];
  }
  // v4：登录态归属（空串/缺省 → null，表示未归属/按域名推断）
  const systemId = (values.systemId ?? '').trim();
  input.systemId = systemId === '' ? null : systemId;
  input.authMode = values.authMode ?? 'inherit';
  // v2：用例级运行配置（null = 清空/不覆盖，缺省语义见合同 §2.1）
  input.config = buildCaseConfig(values);
  return input;
}

/** PATCH 才允许携带 status（api-contract §2.4 的创建请求不含 status） */
export function toCasePatchInput(values: CaseFormValues): CaseInput {
  return { ...toCaseInput(values), status: values.status };
}

/** 数据集表单校验：列名合法、行数/单元格上限、行与列一致 */
export function validateDatasetForm(values: DatasetFormValues): FieldError[] {
  const errors: FieldError[] = [];
  if (values.name.trim() === '') {
    errors.push({ path: 'name', message: '请填写数据集名称' });
  } else if (values.name.trim().length > MAX_CASE_NAME) {
    errors.push({ path: 'name', message: `数据集名称不能超过 ${String(MAX_CASE_NAME)} 个字符` });
  }

  const columns = values.columns.map((column) => column.trim());
  if (columns.length === 0) {
    errors.push({ path: 'columns', message: '请至少添加一个数据列' });
  }
  if (columns.length > MAX_DATASET_COLUMNS) {
    errors.push({ path: 'columns', message: `数据列不能超过 ${String(MAX_DATASET_COLUMNS)} 个` });
  }
  const seen = new Set<string>();
  columns.forEach((column, index) => {
    if (column === '') {
      errors.push({ path: `columns[${String(index)}]`, message: `第 ${String(index + 1)} 列的列名不能为空` });
      return;
    }
    if (!isValidColumnName(column)) {
      errors.push({
        path: `columns[${String(index)}]`,
        message: `列名「${column}」不合法（1~60 字符，且不能包含 {{ 或 }}）`,
      });
    }
    if (seen.has(column)) {
      errors.push({ path: `columns[${String(index)}]`, message: `列名「${column}」重复` });
    }
    seen.add(column);
  });

  if (values.rows.length === 0) {
    errors.push({ path: 'rows', message: '请至少添加一行数据（无行的数据集无法执行）' });
  } else if (values.rows.length > MAX_DATASET_ROWS) {
    errors.push({ path: 'rows', message: `数据行不能超过 ${String(MAX_DATASET_ROWS)} 行` });
  }

  values.rows.forEach((row, rowIndex) => {
    columns.forEach((column) => {
      if (column === '') return;
      const value = row.values[column];
      const text = value ?? '';
      if (text.length > MAX_CELL_LENGTH) {
        errors.push({
          path: `rows[${String(rowIndex)}].${column}`,
          message: `第 ${String(rowIndex + 1)} 行的「${column}」超过 ${String(MAX_CELL_LENGTH)} 字符`,
        });
      }
    });
    if (Object.keys(row.values).length !== columns.length) {
      errors.push({
        path: `rows[${String(rowIndex)}]`,
        message: `第 ${String(rowIndex + 1)} 行的单元格数量与列数不一致`,
      });
    }
  });

  return errors;
}

export function toDatasetInput(values: DatasetFormValues, source: DatasetSource): DatasetCreateInput {
  const columns = values.columns.map((column) => column.trim());
  return {
    name: values.name.trim(),
    source,
    rows: values.rows.map((row) => {
      const data: Record<string, string> = {};
      for (const column of columns) {
        if (column === '') continue;
        data[column] = row.values[column] ?? '';
      }
      return { data, enabled: row.enabled };
    }),
  };
}

export function validateSuiteForm(values: SuiteFormValues): FieldError[] {
  const errors: FieldError[] = [];
  if (values.name.trim() === '') {
    errors.push({ path: 'name', message: '请填写套件名称' });
  } else if (values.name.trim().length > MAX_CASE_NAME) {
    errors.push({ path: 'name', message: `套件名称不能超过 ${String(MAX_CASE_NAME)} 个字符` });
  }
  if (values.description.length > MAX_CASE_DESCRIPTION) {
    errors.push({ path: 'description', message: `描述不能超过 ${String(MAX_CASE_DESCRIPTION)} 个字符` });
  }
  if (values.caseIds.length === 0) {
    errors.push({ path: 'caseIds', message: '请至少选择一个测试用例' });
  } else if (values.caseIds.length > 100) {
    errors.push({ path: 'caseIds', message: '套件最多包含 100 个用例' });
  }
  const seen = new Set<string>();
  for (const caseId of values.caseIds) {
    if (seen.has(caseId)) {
      errors.push({ path: 'caseIds', message: '同一个用例不能在套件中重复出现' });
      break;
    }
    seen.add(caseId);
  }
  return errors;
}

export const DEFAULT_RUN_OPTIONS: RunOptions = {
  retries: 0,
  workers: 1,
  timeoutMs: 60000,
  trace: 'retain-on-failure',
  screenshot: 'only-on-failure',
  video: 'off',
  headed: false,
  browser: 'chromium',
  failOnFlaky: false,
  allowStaleNl: false,
};

export const TRACE_OPTIONS: { value: TraceMode; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'retain-on-failure', label: '失败时保留（推荐）' },
  { value: 'on', label: '总是保留' },
];

export const SCREENSHOT_OPTIONS: { value: ScreenshotMode; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'only-on-failure', label: '仅失败时截图（推荐）' },
  { value: 'on', label: '总是截图' },
];

export const VIDEO_OPTIONS: { value: VideoMode; label: string }[] = [
  { value: 'off', label: '关闭' },
  { value: 'retain-on-failure', label: '失败时保留' },
  { value: 'on', label: '总是录制' },
];

export const BROWSER_OPTIONS: { value: BrowserName; label: string }[] = [
  { value: 'chromium', label: 'Chromium（官方自带，推荐）' },
  { value: 'chrome', label: 'Chrome（系统通道）' },
  { value: 'msedge', label: 'Edge（系统通道）' },
  { value: 'firefox', label: 'Firefox（需安装）' },
  { value: 'webkit', label: 'WebKit（需安装）' },
];

/** 运行选项校验（边界见 api-contract §5.3 / 附录 A.4） */
export function validateRunOptions(options: RunOptions, reason = ''): FieldError[] {
  const errors: FieldError[] = [];
  if (!Number.isInteger(options.retries) || options.retries < 0 || options.retries > 5) {
    errors.push({ path: 'options.retries', message: '重试次数需为 0~5 的整数' });
  }
  if (!Number.isInteger(options.workers) || options.workers < 1 || options.workers > 4) {
    errors.push({ path: 'options.workers', message: '并行数需为 1~4 的整数' });
  }
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1000 || options.timeoutMs > 3600000) {
    errors.push({ path: 'options.timeoutMs', message: '超时需为 1000~3600000 毫秒' });
  }
  if (!TRACE_OPTIONS.some((item) => item.value === options.trace)) {
    errors.push({ path: 'options.trace', message: 'trace 取值不合法' });
  }
  if (!SCREENSHOT_OPTIONS.some((item) => item.value === options.screenshot)) {
    errors.push({ path: 'options.screenshot', message: '截图取值不合法' });
  }
  if (!VIDEO_OPTIONS.some((item) => item.value === options.video)) {
    errors.push({ path: 'options.video', message: '录屏取值不合法' });
  }
  if (!BROWSER_OPTIONS.some((item) => item.value === options.browser)) {
    errors.push({ path: 'options.browser', message: '浏览器取值不合法' });
  }
  if (reason.length > 200) {
    errors.push({ path: 'reason', message: '运行备注不能超过 200 个字符' });
  }
  return errors;
}

export function validateBaselineForm(values: BaselineFormValues): FieldError[] {
  const errors: FieldError[] = [];
  if (values.scope !== 'case' && values.scope !== 'suite') {
    errors.push({ path: 'scope', message: '请选择基线归属（用例/套件）' });
  }
  if (values.scopeId.trim() === '') {
    errors.push({ path: 'scopeId', message: '请填写归属对象 ID（caseId 或 suiteId）' });
  }
  if (values.runId.trim() === '') {
    errors.push({ path: 'runId', message: '请填写作为基线的运行 ID' });
  }
  if (values.name.trim() === '') {
    errors.push({ path: 'name', message: '请填写基线名称' });
  } else if (values.name.trim().length > 200) {
    errors.push({ path: 'name', message: '基线名称不能超过 200 个字符' });
  }
  if (values.note.length > 2000) {
    errors.push({ path: 'note', message: '备注不能超过 2000 个字符' });
  }
  return errors;
}

export function validateComparisonForm(values: ComparisonFormValues): FieldError[] {
  const errors: FieldError[] = [];
  if (values.baselineId.trim() === '') errors.push({ path: 'baselineId', message: '请选择回归基线' });
  if (values.runId.trim() === '') errors.push({ path: 'runId', message: '请填写目标运行 ID' });
  return errors;
}

/** 从字段错误列表中取某个前缀的全部消息（用于表单就地提示） */
export function errorsFor(errors: readonly FieldError[], path: string): FieldError[] {
  return errors.filter((error) => error.path === path || error.path.startsWith(`${path}.`) || error.path.startsWith(`${path}[`));
}

export function firstError(errors: readonly FieldError[]): FieldError | null {
  return errors[0] ?? null;
}

/** 后端错误 details[] → 表单字段错误（api-contract §0.2） */
export function toFieldErrors(details: { path: string; message: string }[] | undefined): FieldError[] {
  if (!details) return [];
  return details.map((detail) => ({ path: detail.path, message: detail.message }));
}
