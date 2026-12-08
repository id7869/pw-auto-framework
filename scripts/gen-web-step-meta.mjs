#!/usr/bin/env node
/**
 * 前端步骤元数据生成器（apps/web/src/api/step-meta.generated.ts 的唯一事实来源）。
 *
 * 职责：从 contracts 的动作表（packages/contracts/src/actions.ts）与定位器元数据
 * （packages/contracts/src/target.ts）抽出前端需要的**纯数据**，生成前端可直接引用的
 * step-meta.generated.ts：
 * - 动作清单 / 分组 / 字段规则 / 官方 API 签名 / 断言 soft 标记；
 * - 定位器族（TARGET_BY）/ 管道算子（TARGET_OPS）/ 结构上限；
 * - 数据指纹（sha256），一致性单测比对用。
 *
 * 为什么生成而不是手写：v1 的前端 lib/steps.ts 手抄了 18 条动作表，与 contracts 双份维护
 * 必然漂移（表里有、校验里没有）。生成物 + 指纹把漂移变成可执行门禁。
 *
 * 用法：
 *   node scripts/gen-web-step-meta.mjs                      # 生成（覆盖）
 *   node scripts/gen-web-step-meta.mjs --check              # 只校验，不一致退出码 1
 *   node scripts/gen-web-step-meta.mjs --check --file <f>   # 校验指定文件（单测用）
 *
 * 纪律：
 * - 只读 contracts，不写 packages/，不改依赖，不新增第三方依赖；
 * - 输出完全确定：动作顺序、字段顺序、键顺序都按 contracts 声明顺序渲染；
 * - 依赖 Node 24 的类型剥离（process.features.typescript）直接 import .ts 源码。
 */

import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const CONTRACTS_SRC = path.join(REPO_ROOT, 'packages', 'contracts', 'src');
const OUTPUT_FILE = path.join(REPO_ROOT, 'apps', 'web', 'src', 'api', 'step-meta.generated.ts');
const OUTPUT_DISPLAY = 'apps/web/src/api/step-meta.generated.ts';

/** 只吞掉 Node 类型剥离的 ExperimentalWarning，其余告警照常打印 */
function silenceTypeStrippingWarning() {
  const listeners = process.listeners('warning');
  process.removeAllListeners('warning');
  process.on('warning', (warning) => {
    const text = String(warning && warning.message ? warning.message : warning);
    if (warning && warning.name === 'ExperimentalWarning' && text.includes('Type Stripping')) return;
    for (const listener of listeners) listener(warning);
  });
}

function requireTypeStripping() {
  const feature = process.features && process.features.typescript;
  if (feature === false || feature === undefined) {
    throw new Error(
      '当前 Node 不支持 TypeScript 类型剥离（需要 >= 22.18 / 24.x）：process.features.typescript=' + String(feature),
    );
  }
}

/** 直接 import contracts 的 .ts 源码（由 Node 类型剥离执行；不落盘、不编译） */
async function importContractSource(fileName, moduleName) {
  const file = path.join(CONTRACTS_SRC, fileName);
  if (!fs.existsSync(file)) throw new Error('contracts 源文件缺失：' + file);
  try {
    return await import(pathToFileURL(file).href);
  } catch (error) {
    throw new Error(
      '无法加载 contracts 源（' + fileName + '）：' + (error instanceof Error ? error.message : String(error)),
    );
  }
}

/** 规整一条字段规则：只保留已声明的键，键顺序固定（保证输出确定性） */
function normalizeRule(rule) {
  const out = { name: rule.name };
  if (rule.required !== undefined) out.required = rule.required;
  if (rule.enumValues !== undefined) out.enumValues = [...rule.enumValues];
  if (rule.minLength !== undefined) out.minLength = rule.minLength;
  if (rule.maxLength !== undefined) out.maxLength = rule.maxLength;
  if (rule.min !== undefined) out.min = rule.min;
  if (rule.max !== undefined) out.max = rule.max;
  if (rule.format !== undefined) out.format = rule.format;
  if (rule.keyPattern instanceof RegExp) out.keyPattern = rule.keyPattern.source;
  if (rule.note !== undefined) out.note = rule.note;
  return out;
}

/** 读取 contracts 元数据并规整为纯数据（本函数是生成物内容的唯一决定者） */
async function loadContractMetadata() {
  const actions = await importContractSource('actions.ts', 'actions');
  const target = await importContractSource('target.ts', 'target');

  const stepActions = [...actions.STEP_ACTIONS];
  const actionMeta = {};
  for (const action of stepActions) {
    const meta = actions.ACTION_META[action];
    if (!meta) throw new Error('contracts 的 ACTION_META 缺少动作：' + action);
    if (meta.action !== action) throw new Error('ACTION_META 键与 action 字段不一致：' + action);
    const normalized = {
      action: meta.action,
      label: meta.label,
      group: meta.group,
      target: meta.target,
      targetKind: meta.targetKind,
      official: meta.official,
      soft: meta.soft === true,
      fields: meta.fields.map(normalizeRule),
      requireAny: (meta.requireAny === undefined ? null : meta.requireAny.map((group) => [...group])),
    };
    actionMeta[action] = normalized;
  }

  return {
    stepActionsV1: [...actions.STEP_ACTIONS_V1],
    stepActions,
    actionGroups: [...actions.ACTION_GROUPS],
    strictModes: [...actions.STRICT_MODES],
    stepFieldNames: [...actions.STEP_FIELD_NAMES],
    genericFieldRules: actions.GENERIC_FIELD_RULES.map(normalizeRule),
    actions: actionMeta,
    targetByV1: [...target.TARGET_BY_V1],
    targetBy: [...target.TARGET_BY],
    targetOps: [...target.TARGET_OPS],
    roleStateFlags: [...target.ROLE_STATE_FLAGS],
    pipelineMaxOps: target.PIPELINE_MAX_OPS,
    pipelineMaxDepth: target.PIPELINE_MAX_DEPTH,
  };
}

function fingerprintOf(metadata) {
  return 'sha256:' + createHash('sha256').update(JSON.stringify(metadata), 'utf8').digest('hex');
}

function quote(value) {
  return JSON.stringify(value);
}

function renderStringArray(name, values, comment) {
  const lines = [];
  if (comment) lines.push('/** ' + comment + ' */');
  lines.push('export const ' + name + ' = [');
  for (const value of values) lines.push('  ' + quote(value) + ',');
  lines.push('] as const;');
  return lines.join('\n');
}

function renderRuleInline(rule) {
  const parts = ['name: ' + quote(rule.name)];
  if (rule.required !== undefined) parts.push('required: ' + String(rule.required));
  if (rule.enumValues !== undefined) parts.push('enumValues: [' + rule.enumValues.map(quote).join(', ') + ']');
  if (rule.minLength !== undefined) parts.push('minLength: ' + String(rule.minLength));
  if (rule.maxLength !== undefined) parts.push('maxLength: ' + String(rule.maxLength));
  if (rule.min !== undefined) parts.push('min: ' + String(rule.min));
  if (rule.max !== undefined) parts.push('max: ' + String(rule.max));
  if (rule.format !== undefined) parts.push('format: ' + quote(rule.format));
  if (rule.keyPattern !== undefined) parts.push('keyPattern: ' + quote(rule.keyPattern));
  if (rule.note !== undefined) parts.push('note: ' + quote(rule.note));
  return '{ ' + parts.join(', ') + ' }';
}

function renderFieldRules(name, rules, comment) {
  const lines = [];
  if (comment) lines.push('/** ' + comment + ' */');
  lines.push('export const ' + name + ': readonly WebActionFieldRule[] = [');
  for (const rule of rules) lines.push('  ' + renderRuleInline(rule) + ',');
  lines.push('];');
  return lines.join('\n');
}

function renderActionMeta(metadata) {
  const lines = [];
  lines.push('export const ACTION_META: Readonly<Record<WebStepAction, WebActionMeta>> = {');
  let currentGroup = null;
  for (const action of metadata.stepActions) {
    const meta = metadata.actions[action];
    if (meta.group !== currentGroup) {
      currentGroup = meta.group;
      lines.push('  // ── ' + currentGroup + ' ' + '─'.repeat(Math.max(2, 28 - currentGroup.length * 2)));
    }
    lines.push('  ' + action + ': {');
    lines.push('    action: ' + quote(action) + ',');
    lines.push('    label: ' + quote(meta.label) + ',');
    lines.push('    group: ' + quote(meta.group) + ',');
    lines.push('    target: ' + quote(meta.target) + ',');
    lines.push('    targetKind: ' + quote(meta.targetKind) + ',');
    lines.push('    official: ' + quote(meta.official) + ',');
    if (meta.soft) lines.push('    soft: true,');
    if (meta.fields.length === 0) {
      lines.push('    fields: [],');
    } else {
      lines.push('    fields: [');
      for (const rule of meta.fields) lines.push('      ' + renderRuleInline(rule) + ',');
      lines.push('    ],');
    }
    if (meta.requireAny !== null) {
      lines.push('    requireAny: [');
      for (const group of meta.requireAny) lines.push('      [' + group.map(quote).join(', ') + '],');
      lines.push('    ],');
    }
    lines.push('  },');
  }
  lines.push('};');
  return lines.join('\n');
}

const HEADER = [
  '/**',
  ' * 前端步骤/定位器元数据（**生成物，请勿手工修改**）。',
  ' *',
  ' * 生成器：scripts/gen-web-step-meta.mjs（数据来源 packages/contracts/src/actions.ts + target.ts）。',
  ' * 重新生成：node scripts/gen-web-step-meta.mjs',
  ' * 一致性门禁：src/api/step-meta.generated.test.ts 会重跑生成器 --check 比对，手改必红。',
  ' */',
  '',
  'export const STEP_META_GENERATED_FROM = ' + quote('packages/contracts/src/actions.ts + target.ts') + ';',
  '',
].join('\n');

const TYPES = [
  '/** 动作 id（与 contracts 的 StepAction 同源） */',
  'export type WebStepAction = (typeof STEP_ACTIONS)[number];',
  '/** 动作分组 */',
  'export type WebActionGroup = (typeof ACTION_GROUPS)[number];',
  '/** 定位器族（v1 八族 + v2 的 xpath/page/frame/pipeline） */',
  'export type WebTargetBy = (typeof TARGET_BY)[number];',
  '/** 管道算子 */',
  'export type WebTargetOp = (typeof TARGET_OPS)[number];',
  '/** 步骤字段名 */',
  'export type WebStepFieldName = (typeof STEP_FIELD_NAMES)[number];',
  '/** strictMode 取值 */',
  'export type WebStrictMode = (typeof STRICT_MODES)[number];',
  '',
  '/** 一条字段约束（contracts ActionFieldRule 的纯数据投影） */',
  'export interface WebActionFieldRule {',
  '  readonly name: WebStepFieldName;',
  '  readonly required?: boolean;',
  '  readonly enumValues?: readonly string[];',
  '  readonly minLength?: number;',
  '  readonly maxLength?: number;',
  '  readonly min?: number;',
  '  readonly max?: number;',
  "  readonly format?: 'absoluteUrl' | 'isoDateTime';",
  '  /** 对象字段的键名模式（正则源码；semantic.args 用） */',
  '  readonly keyPattern?: string;',
  '  readonly note?: string;',
  '}',
  '',
  '/** 一条动作的完整元数据（UI 与前端校验共用） */',
  'export interface WebActionMeta {',
  '  readonly action: WebStepAction;',
  '  readonly label: string;',
  '  readonly group: WebActionGroup;',
  "  readonly target: 'required' | 'optional' | 'none';",
  "  readonly targetKind: 'locator' | 'page' | 'any';",
  '  /** 官方 API 签名（与 contracts 一致，UI 直接展示） */',
  '  readonly official: string;',
  '  /** 断言动作支持 soft（软断言） */',
  '  readonly soft?: boolean;',
  '  readonly fields: readonly WebActionFieldRule[];',
  '  /** 「至少给一个」的字段组 */',
  '  readonly requireAny?: readonly (readonly WebStepFieldName[])[];',
  '}',
  '',
].join('\n');

/** 生成 step-meta.generated.ts 的完整文本（纯函数：同一份 contracts → 同一份字节） */
export async function buildStepMetaSource() {
  silenceTypeStrippingWarning();
  requireTypeStripping();
  const metadata = await loadContractMetadata();
  const fingerprint = fingerprintOf(metadata);

  const blocks = [
    HEADER,
    '/** 元数据指纹（sha256）：contracts 动作/定位器元数据变化即变化 */',
    'export const STEP_META_FINGERPRINT = ' + quote(fingerprint) + ';',
    '',
    renderStringArray('STEP_ACTIONS_V1', metadata.stepActionsV1, 'v1 的 18 个动作（顺序冻结，是 STEP_ACTIONS 的前缀）'),
    '',
    renderStringArray('STEP_ACTIONS', metadata.stepActions, '全量动作（v1 18 个在前，其后为 v2 增量）'),
    '',
    renderStringArray('ACTION_GROUPS', metadata.actionGroups, '动作分组（与 contracts 一致）'),
    '',
    renderStringArray('STRICT_MODES', metadata.strictModes, 'strictMode 取值'),
    '',
    renderStringArray('STEP_FIELD_NAMES', metadata.stepFieldNames, '步骤可携带的字段名'),
    '',
    renderStringArray('TARGET_BY_V1', metadata.targetByV1, 'v1 的 8 个定位族'),
    '',
    renderStringArray('TARGET_BY', metadata.targetBy, '全量定位族（v1 八族在前）'),
    '',
    renderStringArray('TARGET_OPS', metadata.targetOps, 'pipeline 算子（与官方 Locator/FrameLocator 方法对应）'),
    '',
    renderStringArray('ROLE_STATE_FLAGS', metadata.roleStateFlags, 'role 定位的布尔状态筛选'),
    '',
    '/** 单个 pipeline 最多算子数 */',
    'export const PIPELINE_MAX_OPS = ' + String(metadata.pipelineMaxOps) + ';',
    '/** pipeline 最大嵌套层数 */',
    'export const PIPELINE_MAX_DEPTH = ' + String(metadata.pipelineMaxDepth) + ';',
    '',
    TYPES,
    renderFieldRules('GENERIC_FIELD_RULES', metadata.genericFieldRules, '所有动作都接受的通用字段'),
    '',
    renderActionMeta(metadata),
    '',
  ];
  return blocks.join('\n');
}

function parseArgs(argv) {
  const options = { check: false, file: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') {
      options.check = true;
      continue;
    }
    if (arg === '--file') {
      const next = argv[index + 1];
      if (!next) throw new Error('--file 需要一个路径参数');
      options.file = path.resolve(next);
      index += 1;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    throw new Error('未知参数：' + arg);
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write('用法：node scripts/gen-web-step-meta.mjs [--check] [--file <path>]\n');
    return 0;
  }
  return buildStepMetaSource().then((source) => {
    const target = options.file ?? OUTPUT_FILE;
    if (!options.check) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source, 'utf8');
      process.stdout.write('[gen-web-step-meta] 已生成：' + (options.file ? target : OUTPUT_DISPLAY) + '\n');
      return 0;
    }
    if (!fs.existsSync(target)) {
      process.stderr.write('[gen-web-step-meta] 生成文件缺失：' + target + '\n');
      process.stderr.write('  修复：node scripts/gen-web-step-meta.mjs\n');
      return 1;
    }
    const current = fs.readFileSync(target, 'utf8');
    if (current === source) {
      process.stdout.write('[gen-web-step-meta] 一致：' + (options.file ? target : OUTPUT_DISPLAY) + '\n');
      return 0;
    }
    process.stderr.write('[gen-web-step-meta] 生成文件与 contracts 元数据不一致：' + target + '\n');
    const currentLines = current.split('\n');
    const expectedLines = source.split('\n');
    for (let index = 0; index < Math.max(currentLines.length, expectedLines.length); index += 1) {
      if (currentLines[index] === expectedLines[index]) continue;
      process.stderr.write('  第一处差异在第 ' + String(index + 1) + ' 行：\n');
      process.stderr.write('    - 期望：' + String(expectedLines[index] ?? '').slice(0, 200) + '\n');
      process.stderr.write('    + 实际：' + String(currentLines[index] ?? '').slice(0, 200) + '\n');
      break;
    }
    process.stderr.write('  修复：node scripts/gen-web-step-meta.mjs（不要手工改生成文件）\n');
    return 1;
  });
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write('[gen-web-step-meta] 失败：' + (error instanceof Error ? error.message : String(error)) + '\n');
      process.exitCode = 1;
    },
  );
}
