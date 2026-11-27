/**
 * 结构化用例 → 官方 Playwright Test 规格的确定性编译器。
 *
 * 产物形态（docs/architecture.md §5.3）：
 * - `test.describe(<caseName>)` + 每行一个 `test(<title> + " [row:N]")` + 每个步骤一个 `test.step`；
 * - 只使用官方 API：test / expect / test.step / page.getByRole|getByTestId|getByLabel|getByPlaceholder|
 *   getByText|getByAltText|getByTitle / page.locator / page.keyboard / page.screenshot / page.setViewportSize；
 * - 静态字符串一律 JSON.stringify；变量 `{{列名}}` 编译为 `String(row["列名"])`；
 * - itemKey 规则：`${caseId}#row:${rowIndex}`（有数据集）或 `${caseId}`（无数据集）。
 */

import type {
  CaseDataRow,
  CaseStep,
  CaseSnapshot,
  CompileIssue,
  CompileResult,
  CompileWarning,
  DataCell,
  SemanticSnapshot,
  WaitState,
} from '../types.ts';
import { STEP_ACTIONS, WAIT_STATES } from '../types.ts';
import { SEMANTIC_ARG_KEY_PATTERN, SEMANTIC_LIMITS } from '@pw-auto/contracts';
import { compileCodeMode } from './codeMode.ts';
import {
  compileMatcher,
  compileTargetExpression,
  compileValueExpression,
  describeTarget,
  isRecord,
  jsonLiteral,
  normalizeDataCell,
  pushIssue,
  type ExpressionCompileContext,
} from './expressions.ts';

const MAX_STEPS = 200;
const MAX_STEP_ID_LENGTH = 64;
const MAX_ROWS = 500;
const MAX_COLUMNS = 50;
const MAX_CELL_STRING = 8192;
const MAX_COLUMN_NAME = 60;
const MAX_VALUE_LENGTH = 8192;
const MAX_URL_LENGTH = 4096;
const MAX_SEMANTIC_ID_LENGTH = 160;

/** 语义内部作用域可见的数据集列：空集（列只允许在调用点 args 里绑定） */
const NO_COLUMNS: ReadonlySet<string> = new Set<string>();

export const RESERVED_COLUMN_NAMES: readonly string[] = ['__rowIndex'];

export interface NormalizedRows {
  rows: CaseDataRow[];
  columns: string[];
  issues: CompileIssue[];
}

function issue(code: string, message: string, path?: string, stepId?: string, detail?: unknown): CompileIssue {
  return {
    code,
    message,
    ...(path === undefined ? {} : { path }),
    ...(stepId === undefined ? {} : { stepId }),
    ...(detail === undefined ? {} : { detail }),
  };
}

/** 校验并规范化数据行（排序、列并集、单元格类型/长度）。 */
export function normalizeDatasetRows(snapshot: CaseSnapshot): NormalizedRows {
  const issues: CompileIssue[] = [];
  const rawRows = snapshot.rows;
  const rawColumns = snapshot.columns;
  const rowsIn = rawRows === undefined || rawRows === null ? [] : rawRows;
  if (!Array.isArray(rowsIn)) {
    return { rows: [], columns: [], issues: [issue('INVALID_DATASET', 'rows 必须是数组', 'rows')] };
  }
  if (rowsIn.length > MAX_ROWS) {
    issues.push(issue('ROW_LIMIT_EXCEEDED', `数据行数 ${rowsIn.length} 超过上限 ${MAX_ROWS}`, 'rows'));
  }
  if (rawColumns !== undefined && rawColumns !== null && !Array.isArray(rawColumns)) {
    issues.push(issue('INVALID_DATASET', 'columns 必须是字符串数组', 'columns'));
  } else if (Array.isArray(rawColumns) && rawColumns.length > MAX_COLUMNS) {
    issues.push(issue('INVALID_DATASET', `列数 ${rawColumns.length} 超过上限 ${MAX_COLUMNS}`, 'columns'));
  }

  const columnNames = new Set<string>();
  if (Array.isArray(rawColumns)) {
    for (const [index, column] of rawColumns.entries()) {
      if (typeof column !== 'string' || column.trim() === '') {
        issues.push(issue('INVALID_DATASET', `第 ${index + 1} 个列名必须是非空字符串`, `columns[${index}]`));
        continue;
      }
      validateColumnName(column, `columns[${index}]`, issues);
      columnNames.add(column);
    }
  }

  const rows: CaseDataRow[] = [];
  const seenRowIndexes = new Set<number>();
  for (const [index, rawRow] of rowsIn.entries()) {
    const path = `rows[${index}]`;
    if (!isRecord(rawRow)) {
      issues.push(issue('INVALID_DATASET', '数据行必须是对象', path));
      continue;
    }
    const rowIndex = rawRow['rowIndex'];
    if (typeof rowIndex !== 'number' || !Number.isInteger(rowIndex) || rowIndex < 0) {
      issues.push(issue('INVALID_DATASET', 'rowIndex 必须是 ≥0 的整数', `${path}.rowIndex`));
      continue;
    }
    if (seenRowIndexes.has(rowIndex)) {
      issues.push(issue('INVALID_DATASET', `rowIndex 重复：${rowIndex}`, `${path}.rowIndex`));
      continue;
    }
    seenRowIndexes.add(rowIndex);
    const rawData = rawRow['data'];
    if (!isRecord(rawData)) {
      issues.push(issue('INVALID_DATASET', 'data 必须是对象', `${path}.data`));
      continue;
    }
    const data: Record<string, DataCell> = {};
    for (const [key, cell] of Object.entries(rawData)) {
      validateColumnName(key, `${path}.data["${key}"]`, issues);
      const normalized = normalizeDataCell(cell);
      if (normalized === undefined) {
        issues.push(issue('INVALID_DATASET', `单元格值只允许 string/number/boolean/null（列「${key}」）`, `${path}.data["${key}"]`));
        continue;
      }
      if (typeof normalized === 'string' && normalized.length > MAX_CELL_STRING) {
        issues.push(
          issue('ROW_TOO_LARGE', `单元格「${key}」长度 ${normalized.length} 超过上限 ${MAX_CELL_STRING}`, `${path}.data["${key}"]`),
        );
        continue;
      }
      data[key] = normalized;
      columnNames.add(key);
    }
    rows.push({ rowIndex, data });
  }

  const columns = [...columnNames].sort((a, b) => a.localeCompare(b));
  if (columns.length > MAX_COLUMNS) {
    issues.push(issue('INVALID_DATASET', `列数 ${columns.length} 超过上限 ${MAX_COLUMNS}`, 'columns'));
  }
  rows.sort((a, b) => a.rowIndex - b.rowIndex);
  return { rows, columns, issues };
}

function validateColumnName(name: string, path: string, issues: CompileIssue[]): void {
  if (name.length > MAX_COLUMN_NAME) {
    issues.push(issue('INVALID_DATASET', `列名长度不能超过 ${MAX_COLUMN_NAME}：${name}`, path));
  }
  if (name.includes('{{') || name.includes('}}')) {
    issues.push(issue('INVALID_DATASET', `列名不能包含 {{ 或 }}：${name}`, path));
  }
  if (RESERVED_COLUMN_NAMES.includes(name)) {
    issues.push(issue('INVALID_DATASET', `列名「${name}」为编译保留名，请改名`, path));
  }
}

/**
 * 规范化 run 快照里的业务语义闭包（v5）。
 * 缺省/空数组 = 旧快照（此时 semantic 步骤在编译期报 SEMANTIC_NOT_FOUND）。
 */
function normalizeSemantics(snapshot: CaseSnapshot, issues: CompileIssue[]): Map<string, SemanticSnapshot> {
  const semantics = new Map<string, SemanticSnapshot>();
  const raw = snapshot.semantics;
  if (raw === undefined || raw === null) return semantics;
  if (!Array.isArray(raw)) {
    issues.push(issue('VALIDATION_FAILED', 'caseSnapshot.semantics 必须是数组', 'semantics'));
    return semantics;
  }
  for (const [index, entry] of raw.entries()) {
    const path = `semantics[${index}]`;
    if (!isRecord(entry)) {
      issues.push(issue('VALIDATION_FAILED', '业务语义快照必须是对象', path));
      continue;
    }
    const id = typeof entry['id'] === 'string' ? entry['id'] : '';
    if (id === '' || id.length > MAX_SEMANTIC_ID_LENGTH) {
      issues.push(issue('VALIDATION_FAILED', `业务语义 id 必须是 1..${MAX_SEMANTIC_ID_LENGTH} 字符`, `${path}.id`));
      continue;
    }
    if (semantics.has(id)) {
      issues.push(issue('VALIDATION_FAILED', `业务语义 id 重复：${id}`, `${path}.id`));
      continue;
    }
    const steps = entry['steps'];
    if (!Array.isArray(steps)) {
      issues.push(issue('VALIDATION_FAILED', `业务语义「${id}」的 steps 必须是数组`, `${path}.steps`));
      continue;
    }
    const name = typeof entry['name'] === 'string' && entry['name'] !== '' ? entry['name'] : id;
    const version =
      typeof entry['version'] === 'number' && Number.isInteger(entry['version']) ? entry['version'] : 1;
    const params = Array.isArray(entry['params']) ? (entry['params'] as SemanticSnapshot['params']) : [];
    semantics.set(id, { id, name, version, ...(params === undefined ? {} : { params }), steps });
  }
  return semantics;
}

/** 安全的 spec 文件名片段（caseId 来自后端，仍做防穿越处理）。 */
export function sanitizeCaseId(caseId: string): string {
  const cleaned = caseId.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^\.+/, '_').slice(0, 80);
  return cleaned === '' ? 'case' : cleaned;
}

export function buildSpecFileName(caseId: string): string {
  return `${sanitizeCaseId(caseId)}.spec.ts`;
}

function formatTimeoutOption(timeoutMs: number | undefined): string {
  return timeoutMs !== undefined && timeoutMs > 0 ? `{ timeout: ${timeoutMs} }` : '';
}

function actionLabel(action: string): string {
  switch (action) {
    case 'goto':
      return '打开页面';
    case 'click':
      return '点击';
    case 'dblclick':
      return '双击';
    case 'fill':
      return '填写';
    case 'press':
      return '按键';
    case 'select':
      return '选择';
    case 'check':
      return '勾选';
    case 'uncheck':
      return '取消勾选';
    case 'hover':
      return '悬停';
    case 'waitFor':
      return '等待';
    case 'expectVisible':
      return '断言可见';
    case 'expectText':
      return '断言文本';
    case 'expectValue':
      return '断言输入值';
    case 'expectURL':
      return '断言地址';
    case 'expectTitle':
      return '断言标题';
    case 'screenshot':
      return '截图';
    case 'setViewport':
      return '设置视口';
    case 'semantic':
      return '业务语义';
    default:
      return action;
  }
}

interface StepCompileResult {
  lines: string[];
  ok: boolean;
  issues: CompileIssue[];
  warnings: CompileWarning[];
}

/** 业务语义展开状态（顶层共享；递归时只替换 stack）。 */
interface SemanticResolver {
  semantics: ReadonlyMap<string, SemanticSnapshot>;
  /** 当前递归栈（语义 id，从外到内） */
  stack: readonly string[];
  /** 全局语义调用序号（1 基；决定截图去重标记） */
  calls: { count: number };
  /** 已展开的原子步骤数（500 上限） */
  expanded: { count: number };
  /** 是否已报过 SEMANTIC_EXPANSION_LIMIT（共享引用，避免刷屏） */
  limitHit: { value: boolean };
}

/** 单步编译的作用域环境。 */
interface StepEnvironment {
  /** 当前作用域可见的数据集列（语义内部为空集） */
  columns: ReadonlySet<string>;
  /** 语义形参绑定（name → JS 表达式）；提供时数据集列不可见 */
  params?: ReadonlyMap<string, string>;
  /** 语义闭包与展开状态（顶层始终提供；空闭包时 semantic 步骤报 SEMANTIC_NOT_FOUND） */
  semantic: SemanticResolver;
  /** 是否处于语义内部（用于统计展开后的原子步骤数） */
  insideSemantic?: boolean;
  /** 截图文件名去重标记（如 sem1-sem_login） */
  screenshotTag?: string;
  /** 步骤路径前缀（语义内部为 steps[i].steps[j]） */
  pathPrefix?: string;
}

function compileStep(raw: unknown, index: number, total: number, env: StepEnvironment): StepCompileResult {
  const issues: CompileIssue[] = [];
  const warnings: CompileWarning[] = [];
  const step = raw as Partial<CaseStep>;
  const stepId = typeof step.id === 'string' ? step.id : undefined;
  const ctx: ExpressionCompileContext = {
    columns: env.columns,
    ...(env.params === undefined ? {} : { params: env.params }),
    warnings,
    issues,
    stepId,
    pathPrefix: env.pathPrefix ?? `steps[${index}]`,
  };

  if (!isRecord(step)) {
    return { ok: false, lines: [], issues: [issue('INVALID_STEP', '步骤必须是对象', `steps[${index}]`)], warnings: [] };
  }
  if (typeof step.id !== 'string' || step.id === '' || step.id.length > MAX_STEP_ID_LENGTH) {
    pushIssue(ctx, 'INVALID_STEP', `步骤 id 必须是 1..${MAX_STEP_ID_LENGTH} 字符`, 'id');
  }
  const action = step.action;
  if (typeof action !== 'string' || !(STEP_ACTIONS as readonly string[]).includes(action)) {
    pushIssue(ctx, 'INVALID_STEP', `未知的步骤动作：${String(action)}`, 'action');
    return { ok: false, lines: [], issues, warnings };
  }
  if (action === 'semantic') {
    // 业务语义：不按普通动作发射，而是展开为父 box+params 步骤包住内部原子步骤
    return compileSemanticStep(step, env, { ctx, issues, warnings, ...(stepId === undefined ? {} : { stepId }) });
  }

  const labelExpr =
    typeof step.label === 'string' && step.label.trim() !== ''
      ? compileValueExpression(step.label, ctx, 'label').expr
      : jsonLiteral(`步骤 ${index + 1}/${total}：${actionLabel(action)}`);

  const timeoutMs = step.timeoutMs;
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 120_000)
  ) {
    pushIssue(ctx, 'INVALID_STEP', 'timeoutMs 必须是 0..120000 的整数', 'timeoutMs');
  }
  const validTimeout = typeof timeoutMs === 'number' ? timeoutMs : undefined;
  const timeoutOption = formatTimeoutOption(validTimeout);

  const target = (): string | null => compileTargetExpression(step.target, ctx);

  const requireValue = (field: 'value' | 'url' | 'key', maxLength: number): string | null => {
    const value = step[field];
    if (typeof value !== 'string' || value === '') {
      pushIssue(ctx, 'INVALID_STEP', `${action} 缺少必填的 ${field}`, field);
      return null;
    }
    if (value.length > maxLength) {
      pushIssue(ctx, 'INVALID_STEP', `${field} 长度超过 ${maxLength}`, field);
      return null;
    }
    return value;
  };

  const lines: string[] = [];
  switch (action) {
    case 'goto': {
      const url = requireValue('url', MAX_URL_LENGTH);
      if (url !== null) {
        const trimmed = url.trimStart();
        if (trimmed.startsWith('{{')) {
          // 动态 origin：编译期无法静态校验协议，交由官方 page.goto 在运行时拒绝非 http/https。
          ctx.warnings.push({
            code: 'DYNAMIC_ORIGIN',
            message: 'goto.url 以变量开头：编译期跳过协议静态校验，运行时由官方 page.goto 拒绝非 http/https',
            ...(stepId === undefined ? {} : { stepId }),
          });
        } else {
          // 去掉占位符后判断静态 scheme；http(s) 之外的 scheme（file:/ftp:/javascript: 等）一律拒绝。
          const staticPrefix = trimmed.replace(/\{\{.*?\}\}/g, '');
          const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(staticPrefix)?.[1] ?? null;
          if (scheme === null) {
            pushIssue(
              ctx,
              'INVALID_STEP',
              'goto.url 必须是 http:// 或 https:// 绝对地址，或以 {{变量}} 开头的动态 origin',
              'url',
            );
          } else if (!/^(http|https)$/i.test(scheme)) {
            pushIssue(ctx, 'INVALID_STEP', `goto.url 只允许 http/https 协议（检测到 ${scheme}:）`, 'url');
          }
        }
        const expr = compileValueExpression(url, ctx, 'url');
        lines.push(`await page.goto(${expr.expr}${timeoutOption === '' ? '' : `, ${timeoutOption}`});`);
      }
      break;
    }
    case 'click':
    case 'dblclick':
    case 'hover':
    case 'check':
    case 'uncheck': {
      const locator = target();
      if (locator !== null) {
        const method = action;
        lines.push(`await ${locator}.${method}(${timeoutOption});`);
      }
      break;
    }
    case 'fill': {
      const locator = target();
      const value = requireValue('value', MAX_VALUE_LENGTH);
      if (locator !== null && value !== null) {
        const expr = compileValueExpression(value, ctx, 'value');
        lines.push(
          `await ${locator}.fill(${expr.expr}${timeoutOption === '' ? '' : `, ${timeoutOption}`});`,
        );
      }
      break;
    }
    case 'select': {
      const locator = target();
      const value = requireValue('value', MAX_VALUE_LENGTH);
      if (locator !== null && value !== null) {
        const expr = compileValueExpression(value, ctx, 'value');
        lines.push(
          `await ${locator}.selectOption(${expr.expr}${timeoutOption === '' ? '' : `, ${timeoutOption}`});`,
        );
      }
      break;
    }
    case 'press': {
      const key = requireValue('key', 64);
      if (key !== null) {
        const keyExpr = compileValueExpression(key, ctx, 'key');
        if (step.target === undefined || step.target === null) {
          lines.push(`await page.keyboard.press(${keyExpr.expr});`);
        } else {
          const locator = target();
          if (locator !== null) {
            lines.push(
              `await ${locator}.press(${keyExpr.expr}${timeoutOption === '' ? '' : `, ${timeoutOption}`});`,
            );
          }
        }
      }
      break;
    }
    case 'waitFor': {
      const state: WaitState =
        step.state === undefined || step.state === null
          ? 'visible'
          : (WAIT_STATES as readonly string[]).includes(step.state)
            ? (step.state as WaitState)
            : 'visible';
      if (step.state !== undefined && !(WAIT_STATES as readonly string[]).includes(String(step.state))) {
        pushIssue(ctx, 'INVALID_STEP', `state 必须是 ${WAIT_STATES.join('|')} 之一`, 'state');
      }
      if (step.target === undefined || step.target === null) {
        // 合同允许 target 可选；无 target 时按官方页面级等待 API page.waitForLoadState 实现。
        // hidden/detached 是元素状态，没有等价页面级语义，必须提供 target。
        if (state === 'hidden' || state === 'detached') {
          pushIssue(
            ctx,
            'INVALID_STEP',
            'waitFor 无 target 仅支持页面加载等待（state=visible|attached）；hidden/detached 需要 target',
            'target',
          );
          break;
        }
        const loadState = state === 'attached' ? 'domcontentloaded' : 'load';
        ctx.warnings.push({
          code: 'WAIT_FOR_LOAD_STATE',
          message: `waitFor 无 target：按官方 page.waitForLoadState('${loadState}') 实现（state=${state} 用于选择加载状态）`,
          ...(stepId === undefined ? {} : { stepId }),
        });
        const waitOptions = validTimeout !== undefined ? `, { timeout: ${validTimeout} }` : '';
        lines.push(`await page.waitForLoadState(${jsonLiteral(loadState)}${waitOptions});`);
        break;
      }
      const locator = target();
      if (locator !== null) {
        const options: string[] = [`state: ${jsonLiteral(state)}`];
        if (validTimeout !== undefined) options.push(`timeout: ${validTimeout}`);
        lines.push(`await ${locator}.waitFor({ ${options.join(', ')} });`);
      }
      break;
    }
    case 'expectVisible': {
      const locator = target();
      if (locator !== null) {
        lines.push(`await expect(${locator}).toBeVisible(${timeoutOption});`);
      }
      break;
    }
    case 'expectText':
    case 'expectValue': {
      const locator = target();
      const value = requireValue('value', MAX_VALUE_LENGTH);
      if (locator !== null && value !== null) {
        const matcher = compileMatcher(value, action === 'expectText' ? 'text' : 'value', step.exact, ctx, 'value');
        if (matcher !== null) {
          lines.push(`await expect(${locator}).${matcher.method}(${matcher.expr}${timeoutOption === '' ? '' : `, ${timeoutOption}`});`);
        }
      }
      break;
    }
    case 'expectURL': {
      const rawUrl = typeof step.url === 'string' && step.url !== '' ? step.url : step.value;
      if (typeof rawUrl !== 'string' || rawUrl === '') {
        pushIssue(ctx, 'INVALID_STEP', 'expectURL 需要 url 或 value（glob）', 'url');
        break;
      }
      if (rawUrl.length > MAX_URL_LENGTH) {
        pushIssue(ctx, 'INVALID_STEP', `url 长度超过 ${MAX_URL_LENGTH}`, 'url');
        break;
      }
      const matcher = compileMatcher(rawUrl, 'url', step.exact, ctx, typeof step.url === 'string' && step.url !== '' ? 'url' : 'value');
      if (matcher !== null) {
        lines.push(`await expect(page).${matcher.method}(${matcher.expr}${timeoutOption === '' ? '' : `, ${timeoutOption}`});`);
      }
      break;
    }
    case 'expectTitle': {
      const value = requireValue('value', MAX_VALUE_LENGTH);
      if (value !== null) {
        const matcher = compileMatcher(value, 'title', step.exact, ctx, 'value');
        if (matcher !== null) {
          lines.push(`await expect(page).${matcher.method}(${matcher.expr}${timeoutOption === '' ? '' : `, ${timeoutOption}`});`);
        }
      }
      break;
    }
    case 'screenshot': {
      const safeStep = (stepId ?? `step-${index + 1}`).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40) || `step-${index + 1}`;
      // v5：语义内部截图追加 semanticId + 调用序号，避免同一语义多次调用（以及用例级 index）撞名
      const baseName = `screenshot-${index + 1}-${safeStep}`;
      const fileName = env.screenshotTag === undefined ? `${baseName}.png` : `${baseName}-${env.screenshotTag}.png`;
      const options: string[] = [`path: test.info().outputPath(${jsonLiteral(fileName)})`];
      if (step.fullPage === true) options.push('fullPage: true');
      if (validTimeout !== undefined) options.push(`timeout: ${validTimeout}`);
      lines.push(`await page.screenshot({ ${options.join(', ')} });`);
      break;
    }
    case 'setViewport': {
      const width = step.width;
      const height = step.height;
      const validDimension = (value: unknown): value is number =>
        typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 4096;
      if (!validDimension(width) || !validDimension(height)) {
        pushIssue(ctx, 'INVALID_STEP', 'setViewport 需要 width/height（100..4096 的整数）', 'width');
        break;
      }
      lines.push(`await page.setViewportSize({ width: ${width}, height: ${height} });`);
      break;
    }
    default:
      pushIssue(ctx, 'INVALID_STEP', `未知的步骤动作：${String(action)}`, 'action');
  }

  const ok = issues.length === 0 && lines.length > 0;
  // v5：语义展开后的原子步骤计入 500 上限（顶层步骤不计）
  if (env.insideSemantic === true && lines.length > 0) {
    env.semantic.expanded.count += 1;
    if (env.semantic.expanded.count > SEMANTIC_LIMITS.maxExpandedSteps && !env.semantic.limitHit.value) {
      env.semantic.limitHit.value = true;
      pushIssue(ctx, 'SEMANTIC_EXPANSION_LIMIT', `业务语义展开后的步骤数超过上限 ${SEMANTIC_LIMITS.maxExpandedSteps}`, undefined, {
        limit: SEMANTIC_LIMITS.maxExpandedSteps,
      });
    }
  }
  const stepLines = [
    `await test.step(${labelExpr}, async () => {`,
    ...lines.map((line) => `  ${line}`),
    '});',
  ];
  return { ok, lines: stepLines, issues, warnings };
}

interface SemanticSite {
  ctx: ExpressionCompileContext;
  issues: CompileIssue[];
  warnings: CompileWarning[];
  stepId?: string;
}

/**
 * 业务语义步骤 → 父 test.step(box+params) 包住内部原子 test.step。
 *
 * 规则（方案 §5.3/§5.4/§5.5）：
 * - 语义内部 {{x}} 一律是形参；数据集列只能在调用点 args 里绑定（列只出现在调用点）；
 * - 必填 = args 未传且无 defaultValue → SEMANTIC_PARAM_MISSING；args 未声明的键只告警并忽略；
 * - 环 → SEMANTIC_CYCLE；深度 > 3 → SEMANTIC_DEPTH_EXCEEDED；展开后原子步骤 > 500 → SEMANTIC_EXPANSION_LIMIT；
 * - 父步骤 options 带 box+params（semanticId/semanticName/semanticVersion/args），便于报告与证据追溯。
 */
function compileSemanticStep(step: Partial<CaseStep>, env: StepEnvironment, site: SemanticSite): StepCompileResult {
  const { ctx, issues, warnings, stepId } = site;
  const resolver = env.semantic;
  const failed = (): StepCompileResult => ({ ok: false, lines: [], issues, warnings });

  const semanticId = typeof step.semanticId === 'string' ? step.semanticId : '';
  if (semanticId === '' || semanticId.length > MAX_SEMANTIC_ID_LENGTH) {
    pushIssue(ctx, 'INVALID_STEP', `semantic 步骤的 semanticId 必须是 1..${MAX_SEMANTIC_ID_LENGTH} 字符`, 'semanticId');
    return failed();
  }
  const semantic = resolver.semantics.get(semanticId);
  if (semantic === undefined) {
    pushIssue(ctx, 'SEMANTIC_NOT_FOUND', `引用的业务语义不存在或未随快照固化：${semanticId}`, 'semanticId', { semanticId });
    return failed();
  }
  const chain = [...resolver.stack, semanticId];
  if (resolver.stack.includes(semanticId)) {
    pushIssue(ctx, 'SEMANTIC_CYCLE', `业务语义存在循环引用：${chain.join(' → ')}`, 'semanticId', { chain });
    return failed();
  }
  if (chain.length > SEMANTIC_LIMITS.maxDepth) {
    pushIssue(
      ctx,
      'SEMANTIC_DEPTH_EXCEEDED',
      `业务语义嵌套深度 ${chain.length} 超过上限 ${SEMANTIC_LIMITS.maxDepth}：${chain.join(' → ')}`,
      'semanticId',
      { chain, maxDepth: SEMANTIC_LIMITS.maxDepth },
    );
    return failed();
  }
  // 已触发过展开上限：不再继续展开（避免级联报错）
  if (resolver.limitHit.value) return failed();

  // ---- args 校验（类型/长度非法即 INVALID_STEP，不静默丢弃） ----
  const args: Record<string, string> = {};
  const rawArgs = step.args;
  if (rawArgs !== undefined && rawArgs !== null) {
    if (!isRecord(rawArgs)) {
      pushIssue(ctx, 'INVALID_STEP', 'semantic 步骤的 args 必须是对象', 'args');
      return failed();
    }
    for (const [key, value] of Object.entries(rawArgs)) {
      if (typeof value !== 'string') {
        pushIssue(ctx, 'INVALID_STEP', `semantic 步骤 args["${key}"] 必须是字符串`, `args.${key}`);
        continue;
      }
      if (value.length > MAX_VALUE_LENGTH) {
        pushIssue(ctx, 'INVALID_STEP', `semantic 步骤 args["${key}"] 长度超过 ${MAX_VALUE_LENGTH}`, `args.${key}`);
        continue;
      }
      args[key] = value;
    }
  }

  // ---- 形参声明（与 contracts semanticParamSchema 对齐；非法名同样按 INVALID_STEP 报） ----
  const declared = new Map<string, { required: boolean; defaultValue?: string }>();
  const rawParams = Array.isArray(semantic.params) ? semantic.params : [];
  for (const [paramIndex, rawParam] of rawParams.entries()) {
    if (!isRecord(rawParam)) {
      pushIssue(ctx, 'INVALID_STEP', `业务语义「${semantic.name}」第 ${paramIndex + 1} 个参数声明必须是对象`, 'semanticId');
      continue;
    }
    const name = typeof rawParam['name'] === 'string' ? rawParam['name'] : '';
    if (!SEMANTIC_ARG_KEY_PATTERN.test(name)) {
      pushIssue(
        ctx,
        'INVALID_STEP',
        `业务语义「${semantic.name}」存在非法参数名：${name === '' ? '（空）' : name}（只允许字母/数字/下划线，且不能以数字开头）`,
        'semanticId',
      );
      continue;
    }
    const defaultValue = typeof rawParam['defaultValue'] === 'string' ? rawParam['defaultValue'] : undefined;
    declared.set(name, {
      required: rawParam['required'] === true,
      ...(defaultValue === undefined ? {} : { defaultValue }),
    });
  }

  // ---- 调用点传入但未声明的键：只告警（不参与绑定） ----
  for (const key of Object.keys(args).sort((a, b) => a.localeCompare(b))) {
    if (!declared.has(key)) {
      warnings.push({
        code: 'SEMANTIC_ARG_UNDECLARED',
        message: `调用业务语义「${semantic.name}」时传入了未声明的参数「${key}」，已忽略`,
        ...(stepId === undefined ? {} : { stepId }),
      });
    }
  }

  // ---- 参数绑定：args（在调用方上下文编译，可含 {{列}}）→ 形参 → defaultValue ----
  const paramExprs = new Map<string, string>();
  const constLines: string[] = [];
  for (const [name, declaration] of declared) {
    const supplied = args[name];
    if (supplied !== undefined) {
      const compiled = compileValueExpression(supplied, ctx, `args.${name}`);
      paramExprs.set(name, `arg_${name}`);
      constLines.push(`const arg_${name} = ${compiled.expr};`);
    } else if (declaration.defaultValue !== undefined) {
      paramExprs.set(name, `arg_${name}`);
      constLines.push(`const arg_${name} = ${jsonLiteral(declaration.defaultValue)};`);
    } else {
      pushIssue(
        ctx,
        'SEMANTIC_PARAM_MISSING',
        `业务语义「${semantic.name}」缺少${declaration.required ? '必填' : ''}参数「${name}」（args 未传且无 defaultValue）`,
        `args.${name}`,
        { semanticId, param: name },
      );
    }
  }

  // ---- 递归展开内部步骤 ----
  resolver.calls.count += 1;
  const screenshotTag = `sem${resolver.calls.count}-${sanitizeCaseId(semanticId)}`;
  const innerResolver: SemanticResolver = { ...resolver, stack: chain };
  const innerSteps = semantic.steps;
  if (innerSteps.length === 0) {
    pushIssue(ctx, 'INVALID_STEP', `业务语义「${semantic.name}」没有任何步骤（草稿态不可被引用）`, 'semanticId', { semanticId });
    return failed();
  }
  const innerLines: string[] = [];
  for (const [innerIndex, rawInner] of innerSteps.entries()) {
    if (resolver.expanded.count >= SEMANTIC_LIMITS.maxExpandedSteps) {
      if (!resolver.limitHit.value) {
        resolver.limitHit.value = true;
        pushIssue(ctx, 'SEMANTIC_EXPANSION_LIMIT', `业务语义展开后的步骤数超过上限 ${SEMANTIC_LIMITS.maxExpandedSteps}`, 'semanticId', {
          limit: SEMANTIC_LIMITS.maxExpandedSteps,
        });
      }
      break;
    }
    const innerEnv: StepEnvironment = {
      columns: NO_COLUMNS,
      params: paramExprs,
      semantic: innerResolver,
      insideSemantic: true,
      screenshotTag,
      pathPrefix: `${ctx.pathPrefix}.steps[${innerIndex}]`,
    };
    const innerResult = compileStep(rawInner, innerIndex, innerSteps.length, innerEnv);
    innerLines.push(...innerResult.lines);
    issues.push(...innerResult.issues);
    warnings.push(...innerResult.warnings);
  }

  // ---- 发射父步骤（box + params 便于报告/证据追溯） ----
  const semanticName = semantic.name === '' ? semanticId : semantic.name;
  const labelExpr =
    typeof step.label === 'string' && step.label.trim() !== ''
      ? compileValueExpression(step.label, ctx, 'label').expr
      : jsonLiteral(`业务语义 ${semanticName}`);
  const argKeys = Object.keys(args).sort((a, b) => a.localeCompare(b));
  const argsLiteral =
    argKeys.length === 0
      ? '{}'
      : `{ ${argKeys.map((key) => `${jsonLiteral(key)}: ${jsonLiteral(args[key] as string)}`).join(', ')} }`;
  const versionLiteral = Number.isInteger(semantic.version) ? String(semantic.version) : 'null';
  const paramsLiteral = `{ semanticId: ${jsonLiteral(semanticId)}, semanticName: ${jsonLiteral(semanticName)}, semanticVersion: ${versionLiteral}, args: ${argsLiteral} }`;
  const lines = [
    `await test.step(${labelExpr}, async () => {`,
    ...constLines.map((line) => `  ${line}`),
    ...innerLines.map((line) => `  ${line}`),
    `}, { box: true, params: ${paramsLiteral} });`,
  ];
  return { ok: issues.length === 0 && innerLines.length > 0, lines, issues, warnings };
}

export interface CompileSpecOptions {
  /**
   * v4：编译为登录态 setup 文件（test → setup），并在用例末尾写入 storageState。
   * 不提供时输出与既有逐字节一致（零回归）。
   */
  authSetup?: { statePath: string; indexedDB?: boolean };
}

/** 把结构化步骤编译为可执行的规格文本；返回完整 CompileResult。 */
export async function compileCaseSnapshot(
  snapshot: CaseSnapshot,
  options: CompileSpecOptions = {},
): Promise<CompileResult> {
  const issues: CompileIssue[] = [];
  const warnings: CompileWarning[] = [];

  if (!isRecord(snapshot)) {
    return failResult(0, 0, [], [issue('VALIDATION_FAILED', 'caseSnapshot 必须是对象')]);
  }
  const caseId = typeof snapshot.caseId === 'string' && snapshot.caseId.trim() !== '' ? snapshot.caseId : null;
  if (caseId === null) issues.push(issue('VALIDATION_FAILED', 'caseSnapshot.caseId 不能为空', 'caseId'));
  const caseName = typeof snapshot.name === 'string' && snapshot.name.trim() !== '' ? snapshot.name : null;
  if (caseName === null) issues.push(issue('VALIDATION_FAILED', 'caseSnapshot.name 不能为空', 'name'));
  const mode = snapshot.mode === 'steps' || snapshot.mode === 'code' ? snapshot.mode : null;
  if (mode === null) issues.push(issue('VALIDATION_FAILED', 'caseSnapshot.mode 必须是 steps 或 code', 'mode'));
  if (caseName !== null && caseName.length > 200) {
    issues.push(issue('VALIDATION_FAILED', 'caseSnapshot.name 长度不能超过 200', 'name'));
  }

  const semantics = normalizeSemantics(snapshot, issues);
  const resolver: SemanticResolver = {
    semantics,
    stack: [],
    calls: { count: 0 },
    expanded: { count: 0 },
    limitHit: { value: false },
  };

  const dataset = normalizeDatasetRows(snapshot);
  issues.push(...dataset.issues);
  const rows = dataset.rows;
  const columns = new Set(dataset.columns);
  const datasetRequested =
    (Array.isArray(snapshot.columns) && snapshot.columns.length > 0) ||
    (typeof snapshot.datasetId === 'string' && snapshot.datasetId !== '');
  if (datasetRequested && rows.length === 0) {
    issues.push(issue('EMPTY_DATASET', '数据集已绑定但没有启用行（EMPTY_DATASET）', 'rows'));
  }

  if (issues.length > 0 || caseId === null || caseName === null || mode === null) {
    return failResult(0, rows.length, warnings, issues);
  }

  if (mode === 'code') {
    if (options.authSetup !== undefined) {
      return failResult(0, rows.length, warnings, [
        issue('VALIDATION_FAILED', '登录配方用例必须是 steps 模式（code 模式无法注入保存登录态）', 'mode'),
      ]);
    }
    const codeResult = await compileCodeMode({
      caseId,
      name: caseName,
      code: typeof snapshot.code === 'string' ? snapshot.code : null,
      rowsCount: rows.length,
    });
    warnings.push(...codeResult.warnings);
    if (!codeResult.ok) {
      return {
        ok: false,
        stepsCount: 0,
        rowsCount: rows.length,
        warnings,
        errors: codeResult.issues,
        specSource: null,
        specFileName: null,
        itemKeys: [],
      };
    }
    return {
      ok: true,
      stepsCount: 0,
      rowsCount: rows.length,
      warnings,
      errors: [],
      specSource: codeResult.specSource,
      specFileName: buildSpecFileName(caseId),
      itemKeys: [caseId],
    };
  }

  const rawSteps = Array.isArray(snapshot.steps) ? snapshot.steps : null;
  if (rawSteps === null) {
    return failResult(0, rows.length, warnings, [issue('INVALID_STEP', 'mode=steps 时 steps 必须是数组', 'steps')]);
  }
  if (rawSteps.length > MAX_STEPS) {
    issues.push(issue('INVALID_STEP', `步骤数 ${rawSteps.length} 超过上限 ${MAX_STEPS}`, 'steps'));
  }

  const compiledSteps: string[] = [];
  const stepEnv: StepEnvironment = { columns, semantic: resolver };
  for (const [index, rawStep] of rawSteps.entries()) {
    const result = compileStep(rawStep, index, rawSteps.length, stepEnv);
    issues.push(...result.issues);
    warnings.push(...result.warnings);
    compiledSteps.push(...result.lines);
  }
  if (issues.length > 0) {
    return failResult(rawSteps.length, rows.length, warnings, issues);
  }

  const rowsLiteral = rows.length === 0
    ? [{ __rowIndex: -1 }]
    : rows.map((row) => {
        const data: Record<string, DataCell> = {};
        for (const key of Object.keys(row.data).sort((a, b) => a.localeCompare(b))) {
          data[key] = row.data[key] as DataCell;
        }
        return { __rowIndex: row.rowIndex, ...data };
      });

  const itemKeys = rows.length === 0 ? [caseId] : rows.map((row) => `${caseId}#row:${row.rowIndex}`);
  const titleExpr = `${jsonLiteral(caseName)} + (row.__rowIndex >= 0 ? \` [row:\${row.__rowIndex}]\` : '')`;

  const authSetup = options.authSetup;
  // setup 文件里 test 与 setup 都保留：compileStep 发射的是 test.step(...)，外层用 setup.describe/setup(...)
  const testObject = authSetup === undefined ? 'test' : 'setup';
  const lines: string[] = [];
  lines.push(`// generated by pw-auto-framework; case=${jsonLiteral(caseId)}; do not edit`);
  lines.push(
    authSetup === undefined
      ? "import { test, expect } from '@playwright/test';"
      : "import { test, test as setup, expect } from '@playwright/test';",
  );
  lines.push('');
  lines.push(`const rows = ${JSON.stringify(rowsLiteral, null, 2)};`);
  lines.push('');
  lines.push(`${testObject}.describe(${jsonLiteral(caseName)}, () => {`);
  lines.push('  rows.forEach((row) => {');
  lines.push(`    ${testObject}(${titleExpr}, async ({ page${authSetup === undefined ? '' : ', context'} }) => {`);
  for (const line of compiledSteps) lines.push(`      ${line}`);
  if (authSetup !== undefined) {
    const saveOptions = [`path: ${jsonLiteral(authSetup.statePath)}`];
    if (authSetup.indexedDB === true) saveOptions.push('indexedDB: true');
    lines.push(`      await ${testObject}.step('保存登录态', async () => {`);
    lines.push(`        await context.storageState({ ${saveOptions.join(', ')} });`);
    lines.push('      });');
  }
  lines.push('    });');
  lines.push('  });');
  lines.push('});');
  lines.push('');

  return {
    ok: true,
    stepsCount: rawSteps.length,
    rowsCount: rows.length,
    warnings,
    errors: [],
    specSource: lines.join('\n'),
    specFileName: buildSpecFileName(caseId),
    itemKeys,
  };
}

export function failResult(
  stepsCount: number,
  rowsCount: number,
  warnings: CompileWarning[],
  errors: CompileIssue[],
): CompileResult {
  return {
    ok: false,
    stepsCount,
    rowsCount,
    warnings,
    errors,
    specSource: null,
    specFileName: null,
    itemKeys: [],
  };
}

/** 供 runner 计算标题/行号映射（含无数据集场景）。 */
export function itemKeyFor(caseId: string, rowIndex: number | null): string {
  return rowIndex === null ? caseId : `${caseId}#row:${rowIndex}`;
}