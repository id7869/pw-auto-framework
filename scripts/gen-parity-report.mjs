#!/usr/bin/env node
/**
 * 官方能力对齐报表生成器：docs/CAPABILITY_PARITY.md + skills/pw-auto-test/references/action-catalog.md。
 *
 * 为什么要有它：契约（packages/contracts）是唯一事实来源，但外部 agent 读的是文档。
 * 文档一旦手写就会漂移——所以这两份文档**全部由契约生成**，并用 --check 做 CI 门禁：
 * 契约新增动作/定位器/映射而文档没重生成 → 退出码 1。
 *
 * 用法：
 *   node scripts/gen-parity-report.mjs            生成（覆盖）两份文档
 *   node scripts/gen-parity-report.mjs --check    只校验，不一致退出码 1 并打印差异摘要
 *   node scripts/gen-parity-report.mjs --stdout   打到标准输出（不落盘）
 *
 * 纪律：只读契约、不触网、不新增依赖；输出确定（同一契约必生成同样字节）。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ACTION_GROUPS,
  ACTION_META,
  ASSERTION_ACTIONS,
  GENERIC_FIELD_RULES,
  STEP_ACTIONS,
  STEP_ACTIONS_V1,
} from '../packages/contracts/src/actions.ts';
import {
  PIPELINE_MAX_DEPTH,
  PIPELINE_MAX_OPS,
  ROLE_STATE_FLAGS,
  TARGET_BY,
  TARGET_OPS,
} from '../packages/contracts/src/target.ts';
import {
  EQUIVALENCE_KINDS,
  FALLBACK_CLASS_LABELS,
  OFFICIAL_PARITY,
  PARITY_KINDS,
  STRUCTURED_PARITY_KINDS,
  STEP_FAMILY_OFFICIAL_CARRIERS,
  computeParity,
  countParityByKind,
  findStepFamilyCarrier,
  isCarrierCompilable,
  lintParityNeighborhoods,
} from '../packages/contracts/src/parity.ts';
import {
  OFFICIAL_CLASS_MEMBERS,
  OFFICIAL_CONFIG_KEYS,
  OFFICIAL_PACKAGE_NAME,
  OFFICIAL_PACKAGE_VERSION,
  OFFICIAL_SURFACE_CLASSES,
} from '../packages/contracts/src/official-surface.generated.ts';

/** 反引号（避免在源码里直接写 \x60，保持脚本可读） */
const TICK = String.fromCharCode(96);
const FENCE = TICK.repeat(3);

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(SCRIPT_DIR);
const PARITY_DOC = join(REPO_ROOT, 'docs', 'CAPABILITY_PARITY.md');
const CATALOG_DOC = join(REPO_ROOT, 'skills', 'pw-auto-test', 'references', 'action-catalog.md');

const KIND_MEANING = {
  step: '结构化步骤（STEP_ACTIONS 有同名动作）',
  target: '定位器族 / 管道算子（TARGET_BY / TARGET_OPS）',
  runOption: '运行期配置（runOptionsSchema 或编译期透传的官方配置键）',
  caseConfig: '用例级配置（case.config）',
  mcp: '官方 MCP 工具面（白名单 / unsafe 名单）',
  cli: '官方 CLI 命令面',
  'code-only': '框架不提供声明式入口，只在 case.mode=code 的手写代码里出现',
  'policy-excluded': '明确排除（附中文原因）',
};

/** 打平 OFFICIAL_PARITY：类名（配置面用 PlaywrightTestConfig）+ 成员 + 记录 */
function flattenRows() {
  const rows = [];
  for (const className of OFFICIAL_SURFACE_CLASSES) {
    const table = OFFICIAL_PARITY[className] ?? {};
    for (const member of OFFICIAL_CLASS_MEMBERS[className]) {
      const entry = table[member.name];
      if (entry) rows.push({ className, member: member.name, entry });
    }
  }
  const configTable = OFFICIAL_PARITY.PlaywrightTestConfig ?? {};
  for (const key of OFFICIAL_CONFIG_KEYS) {
    const entry = configTable[key];
    if (entry) rows.push({ className: 'PlaywrightTestConfig', member: key, entry });
  }
  return rows;
}

const ROWS = flattenRows();
const REPORT = computeParity();
const BY_KIND = countParityByKind();
const NEIGHBORHOOD_VIOLATIONS = lintParityNeighborhoods();

/** 等价性分布：exact / partial / tool-only / none 各多少条（plan §5 N0） */
function equivalenceCounts() {
  const counts = Object.fromEntries(EQUIVALENCE_KINDS.map((kind) => [kind, 0]));
  for (const row of ROWS) counts[row.entry.equivalence] += 1;
  return counts;
}

/** 按官方类聚合成「每族」视图（成员数 / step / 其它结构化 / code-only / 工具面 / 缺口清单） */
function familyGroups() {
  const byClass = new Map();
  const push = (className, row) => {
    const list = byClass.get(className) ?? [];
    list.push(row);
    byClass.set(className, list);
  };
  for (const row of ROWS) push(row.className, row);
  const groups = [];
  for (const [className, rows] of byClass) {
    const stepRows = rows.filter((row) => row.entry.kind === 'step');
    const otherStructured = rows.filter((row) => row.entry.kind !== 'step' && STRUCTURED_PARITY_KINDS.includes(row.entry.kind));
    // 缺口 = 族内已有 step 承载时，仍退回 code-only / 工具面（mcp / cli）的成员
    const gaps = stepRows.length === 0 ? [] : rows.filter((row) => row.entry.kind === 'code-only' || row.entry.kind === 'mcp' || row.entry.kind === 'cli');
    groups.push({ className, rows, stepCount: stepRows.length, otherStructured, gaps });
  }
  return groups;
}

/** 备注列：code-only 显示「fallbackClass 中文标签：why」，policy-excluded 显示 reason，工具面显示 why */
function entryNote(entry) {
  if (entry.kind === 'policy-excluded') return cell(entry.reason);
  if (entry.kind === 'code-only') {
    return cell((FALLBACK_CLASS_LABELS[entry.fallbackClass] ?? entry.fallbackClass) + '：' + entry.why);
  }
  if (entry.kind === 'mcp' || entry.kind === 'cli') return cell(entry.why);
  return entry.why === undefined ? '' : cell(entry.why);
}

/** 缺口成员的一行摘要：成员名 + 承载类型 + fallbackClass 中文标签 / why */
function gapSummary(row) {
  const entry = row.entry;
  if (entry.kind === 'code-only') {
    return tick(row.member) + '（' + (FALLBACK_CLASS_LABELS[entry.fallbackClass] ?? entry.fallbackClass) + '）';
  }
  return tick(row.member) + '（' + entry.kind + '）';
}

/** step/target 值 -> 承载它的官方成员（Class.member） */
function carriersByValue(kind) {
  const map = new Map();
  for (const row of ROWS) {
    if (row.entry.kind !== kind) continue;
    const list = map.get(row.entry.value) ?? [];
    list.push(row.className + '.' + row.member);
    map.set(row.entry.value, list);
  }
  for (const list of map.values()) list.sort();
  return map;
}

function tick(value) {
  return TICK + value + TICK;
}

function cell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function table(headers, rows) {
  const lines = [];
  lines.push('| ' + headers.join(' | ') + ' |');
  lines.push('|' + headers.map(() => '---').join('|') + '|');
  for (const row of rows) lines.push('| ' + row.map(cell).join(' | ') + ' |');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// docs/CAPABILITY_PARITY.md
// ---------------------------------------------------------------------------

function renderParityDoc() {
  const lines = [];
  lines.push('# 官方能力对齐报表（CAPABILITY_PARITY）');
  lines.push('');
  lines.push('> 本文件由 ' + tick('scripts/gen-parity-report.mjs') + ' 自动生成，**请勿手改**。');
  lines.push('> 重新生成：' + tick('node scripts/gen-parity-report.mjs'));
  lines.push('> 一致性校验：' + tick('node scripts/gen-parity-report.mjs --check') + '（CI 门禁，不一致退出码 1）');
  lines.push('');
  lines.push('事实来源：' + tick('packages/contracts/src/official-surface.generated.ts') + '（官方类型清单）与 ' + tick('packages/contracts/src/parity.ts') + '（逐条显式映射）。');
  lines.push('');
  lines.push('## 1. 双指标（归类率 + 可声明化覆盖率）');
  lines.push('');
  lines.push(
    '口径纪律（plan §5 N0）：**禁止只报一个 100%**。归类只说「归给了谁」，等价性说「等价到什么程度」；' +
      '案例 E 就是靠单一归类率掩盖了「Mouse.click 归给 locator 右击、坐标点击不可声明」的失真，所以两个数必须并列。',
  );
  lines.push('');
  lines.push(
    table(
      ['指标', '分子 / 分母', '值', '目标'],
      [
        [
          '归类率',
          '已归类官方成员 ' + String(ROWS.length - REPORT.unclassified.length) + ' / 官方成员总数 ' + String(ROWS.length),
          REPORT.classificationRate.toFixed(2) + '%',
          '100%',
        ],
        [
          '可声明化覆盖率',
          'equivalence=exact 且可编译 ' +
            String(REPORT.declarable.exactDeclarableMembers) +
            ' / 可声明化成员 ' +
            String(REPORT.declarable.declarableMembers),
          REPORT.declarableCoverageRate.toFixed(2) + '%',
          '100%',
        ],
      ],
    ),
  );
  lines.push('');
  lines.push(
    table(
      ['其他口径', '值'],
      [
        ['官方包', OFFICIAL_PACKAGE_NAME + '@' + OFFICIAL_PACKAGE_VERSION],
        ['官方成员（含 PlaywrightTestConfig 键）', String(ROWS.length)],
        ['未归类', String(REPORT.unclassified.length)],
        ['陈旧映射', String(REPORT.staleEntries.length)],
        ['坏载体（承载值不在契约词表）', String(REPORT.declarable.brokenCarriers.length)],
        ['邻域 lint 违规（同族有 step 却缺 why）', String(NEIGHBORHOOD_VIOLATIONS.length)],
        ['明确排除（policy-excluded）', String(REPORT.exclusions.length)],
      ],
    ),
  );
  lines.push('');
  if (REPORT.declarable.brokenCarriers.length > 0) {
    lines.push('坏载体明细（映射指向了不存在的动作/定位族/配置键）：');
    lines.push('');
    for (const item of REPORT.declarable.brokenCarriers) lines.push('- ' + tick(item.class + '.' + item.member));
    lines.push('');
  }
  if (NEIGHBORHOOD_VIOLATIONS.length > 0) {
    lines.push('邻域 lint 违规明细（每条都必须补中文 why）：');
    lines.push('');
    for (const item of NEIGHBORHOOD_VIOLATIONS) lines.push('- ' + item.message);
    lines.push('');
  }
  lines.push('可声明化分母口径 = kind 属于 ' + STRUCTURED_PARITY_KINDS.map((kind) => tick(kind)).join(' / ') + ' 的官方成员；partial / tool-only / code-only 不计入分子。');
  lines.push('');
  lines.push('## 2. 按承载种类统计（含等价性分布）');
  lines.push('');
  const eqCounts = equivalenceCounts();
  lines.push(
    table(
      ['kind', '含义', '条数', '等价性'],
      PARITY_KINDS.map((kind) => {
        const kindRows = ROWS.filter((row) => row.entry.kind === kind);
        const eq = EQUIVALENCE_KINDS.filter((name) => kindRows.some((row) => row.entry.equivalence === name))
          .map((name) => tick(name))
          .join(' / ');
        return [tick(kind), KIND_MEANING[kind], String(BY_KIND[kind] ?? 0), eq === '' ? '—' : eq];
      }),
    ),
  );
  lines.push('');
  lines.push(
    '等价值分布：' + EQUIVALENCE_KINDS.map((name) => tick(name) + ' ' + String(eqCounts[name] ?? 0)).join('；') + '。',
  );
  lines.push('');
  lines.push('## 3. 每族缺口清单（邻域视检）');
  lines.push('');
  lines.push(
    '规则（plan §5 N0 邻域 lint）：**同一官方类内只要有 step 承载**，其余退回 code-only / 工具面（mcp、cli）的成员必须写中文 why，' +
      '否则视为静默降级 —— 族内已证明该能力面可结构化。缺口成员标注 fallbackClass（7 类不可声明化之一或「与 steps 语义无关」）。',
  );
  lines.push('');
  const groups = familyGroups();
  lines.push(
    table(
      ['官方类', '成员', 'step', '其它结构化', 'code-only', '工具面', '缺口成员（fallbackClass / 工具面）'],
      groups.map((group) => {
        const codeOnlyCount = group.rows.filter((row) => row.entry.kind === 'code-only').length;
        const toolCount = group.rows.filter((row) => row.entry.kind === 'mcp' || row.entry.kind === 'cli').length;
        const gapCell =
          group.stepCount === 0
            ? '—（族内无 step，不要求理由）'
            : group.gaps.length === 0
              ? '无'
              : group.gaps.map(gapSummary).join('<br>');
        return [
          group.className,
          String(group.rows.length),
          String(group.stepCount),
          String(group.otherStructured.length),
          String(codeOnlyCount),
          String(toolCount),
          gapCell,
        ];
      }),
    ),
  );
  lines.push('');
  lines.push('## 4. 动作 → 官方承载（' + STEP_ACTIONS.length + '）');
  lines.push('');
  const stepCarriers = carriersByValue('step');
  lines.push(
    table(
      ['动作', '分组', '官方 API', '承载的官方成员'],
      STEP_ACTIONS.map((action) => {
        const meta = ACTION_META[action];
        const carriers = stepCarriers.get(action) ?? [];
        const family = findStepFamilyCarrier(action);
        const carrierCell =
          carriers.length > 0
            ? carriers.map((item) => tick(item)).join('<br>')
            : family === null
              ? '—'
              : tick(family) + '（动作族共享）';
        return [tick(action), meta.group, tick(meta.official), carrierCell];
      }),
    ),
  );
  lines.push('');
  const familyEntries = Object.entries(STEP_FAMILY_OFFICIAL_CARRIERS);
  if (familyEntries.length > 0) {
    lines.push(
      '动作族共享（一条官方成员承载多个动作，官方清单里没有对应的独立类）：' +
        familyEntries
          .map(([carrier, actions]) => tick(carrier) + ' → ' + actions.map((action) => tick(action)).join('、'))
          .join('；') +
        '。',
    );
    lines.push('');
  }
  lines.push('## 5. 定位器族与管道算子（' + (TARGET_BY.length + TARGET_OPS.length) + '）');
  lines.push('');
  const targetCarriers = carriersByValue('target');
  const targetRows = [];
  for (const family of TARGET_BY) {
    const carriers = targetCarriers.get(family) ?? [];
    targetRows.push([
      tick(family),
      family === 'pipeline' ? '管道（root + ops）' : '定位族',
      carriers.length > 0 ? carriers.map((item) => tick(item)).join('<br>') : '—',
    ]);
  }
  for (const op of TARGET_OPS) {
    const carriers = targetCarriers.get(op) ?? [];
    targetRows.push([tick(op), '管道算子', carriers.length > 0 ? carriers.map((item) => tick(item)).join('<br>') : '—']);
  }
  lines.push(table(['值', '类别', '承载的官方成员'], targetRows));
  lines.push('');
  lines.push('管道上限：算子 ≤ ' + PIPELINE_MAX_OPS + '，嵌套 ≤ ' + PIPELINE_MAX_DEPTH + '；role 状态位：' + ROLE_STATE_FLAGS.join(' / ') + '。');
  lines.push('');
  lines.push('## 6. 官方成员明细');
  lines.push('');
  for (const className of OFFICIAL_SURFACE_CLASSES) {
    const members = OFFICIAL_CLASS_MEMBERS[className];
    lines.push('### ' + className + '（' + members.length + '）');
    lines.push('');
    lines.push(
      table(
        ['成员', '官方形态', 'kind', '等价性', '承载值', '备注'],
        members.map((member) => {
          const entry = OFFICIAL_PARITY[className][member.name];
          return [
            tick(member.name),
            member.kind,
            tick(entry.kind),
            tick(entry.equivalence) + (entry.equivalence === 'partial' ? '（' + cell(entry.why) + '）' : ''),
            entry.value === '' ? '—' : tick(entry.value),
            entryNote(entry),
          ];
        }),
      ),
    );
    lines.push('');
  }
  lines.push('### PlaywrightTestConfig（' + OFFICIAL_CONFIG_KEYS.length + '）');
  lines.push('');
  lines.push(
    table(
      ['配置键', 'kind', '等价性', '承载值', '备注'],
      OFFICIAL_CONFIG_KEYS.map((key) => {
        const entry = OFFICIAL_PARITY.PlaywrightTestConfig[key];
        return [tick(key), tick(entry.kind), tick(entry.equivalence), entry.value === '' ? '—' : tick(entry.value), entryNote(entry)];
      }),
    ),
  );
  lines.push('');
  lines.push('## 7. 明确排除（policy-excluded，' + REPORT.exclusions.length + '）');
  lines.push('');
  lines.push(
    table(
      ['类.成员', '原因'],
      REPORT.exclusions.map((item) => [tick(item.class + '.' + item.member), item.reason]),
    ),
  );
  lines.push('');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// skills/pw-auto-test/references/action-catalog.md
// ---------------------------------------------------------------------------

function sampleValue(rule) {
  if (rule.enumValues && rule.enumValues.length > 0) return rule.enumValues[0];
  const samples = {
    url: 'http://127.0.0.1:4174/list',
    value: '示例值',
    key: 'Enter',
    width: 1280,
    height: 720,
    timeoutMs: 5000,
    count: 1,
    expectedStatus: 200,
    routeStatus: 200,
    x: 0,
    y: 0,
    tabIndex: 0,
    semanticId: 'sem_login',
    name: '样式名',
    eventType: 'click',
    files: ['/tmp/a.pdf'],
    targetTo: { by: 'text', text: '目标位置' },
    path: 'output/artifact.json',
    savePath: 'output/download.zip',
    attachName: '证据',
    contentType: 'text/plain',
    method: 'GET',
    body: '{"hello":"world"}',
    headers: { 'x-trace': 'demo' },
    args: { account: '{{用户名}}' },
    routeBody: '{"stubbed":true}',
    routeContentType: 'application/json',
    eventInit: '{"bubbles":true}',
    offline: true,
    dialogAction: 'accept',
  };
  if (Object.hasOwn(samples, rule.name)) return samples[rule.name];
  if (rule.min !== undefined) return rule.min;
  return '示例';
}

function exampleStep(action) {
  const meta = ACTION_META[action];
  const step = { id: 's1', action };
  if (meta.target === 'required' || meta.target === 'optional') {
    step.target = meta.targetKind === 'page' ? { by: 'page' } : { by: 'role', role: 'button', name: '提交', exact: true };
  }
  for (const rule of meta.fields) {
    if (rule.required === true) step[rule.name] = sampleValue(rule);
  }
  if (action === 'expectURL') step.url = 'http://127.0.0.1:4174/list';
  if (action === 'apiRequest') step.url = 'http://127.0.0.1:4174/api/version';
  return step;
}

function renderConstraint(rule) {
  const parts = [];
  if (rule.enumValues) parts.push('枚举：' + rule.enumValues.join(' / '));
  if (rule.min !== undefined || rule.max !== undefined) parts.push('范围 ' + (rule.min ?? '-∞') + '..' + (rule.max ?? '+∞'));
  if (rule.minLength !== undefined || rule.maxLength !== undefined) parts.push('长度 ' + (rule.minLength ?? 0) + '..' + (rule.maxLength ?? '∞'));
  if (rule.format === 'absoluteUrl') parts.push('http/https 绝对地址（可含 {{列}} 变量）');
  if (rule.format === 'isoDateTime') parts.push('ISO-8601 时间（带 Z 或 ±HH:MM 偏移）');
  if (rule.keyPattern) parts.push('键名 ' + String(rule.keyPattern));
  if (rule.note) parts.push(rule.note);
  return parts.join('；') || '—';
}

function targetRequirement(meta) {
  const label = meta.target === 'required' ? '必填' : meta.target === 'optional' ? '可选' : '不需要';
  const kind = meta.targetKind === 'locator' ? '元素定位器' : meta.targetKind === 'page' ? '页面' : '元素或页面';
  return label + '（' + kind + '）';
}

function renderCatalogDoc() {
  const lines = [];
  lines.push('# 动作目录（action-catalog）');
  lines.push('');
  lines.push('> 本文件由 ' + tick('scripts/gen-parity-report.mjs') + ' 从 ' + tick('packages/contracts/src/actions.ts') + ' 生成，**请勿手改**。');
  lines.push('> 一致性校验：' + tick('node scripts/gen-parity-report.mjs --check') + '（契约改了没重生成 → CI 红）。');
  lines.push('> 官方包：' + tick(OFFICIAL_PACKAGE_NAME + '@' + OFFICIAL_PACKAGE_VERSION) + '；动作总数 ' + STEP_ACTIONS.length + '（v1 ' + STEP_ACTIONS_V1.length + ' + v2 增量 ' + (STEP_ACTIONS.length - STEP_ACTIONS_V1.length) + '）。');
  lines.push('');
  lines.push('## 0. 速记');
  lines.push('');
  lines.push('- 步骤最小 shape：' + tick('{"id":"s1","action":"click","target":{"by":"role","role":"button","name":"提交"}}'));
  lines.push('- 通用字段（所有动作都接受）：' + GENERIC_FIELD_RULES.map((rule) => tick(rule.name)).join('、') + '；' + tick('label') + ' 覆盖 test.step 标题，' + tick('timeoutMs') + ' 覆盖本步超时，' + tick('strictMode') + ' 取 ' + tick('strict|first|last') + '。');
  lines.push('- 目标：8 族 v1（role/testId/label/placeholder/text/alt/title/css）+ 4 族 v2（xpath/page/frame/pipeline）；pipeline 算子 ' + TARGET_OPS.map((op) => tick(op)).join('、') + '（最多 ' + PIPELINE_MAX_OPS + ' 个，嵌套 ≤ ' + PIPELINE_MAX_DEPTH + '）。');
  lines.push('- 断言动作（' + ASSERTION_ACTIONS.length + ' 条）一律支持 ' + tick('soft: true') + '（软失败：记失败但不中断用例）。');
  lines.push('');
  lines.push('## 1. 分组索引');
  lines.push('');
  lines.push('| 分组 | 动作 |');
  lines.push('|---|---|');
  for (const group of ACTION_GROUPS) {
    const actions = STEP_ACTIONS.filter((action) => ACTION_META[action].group === group);
    if (actions.length === 0) continue;
    lines.push('| ' + group + ' | ' + actions.map((action) => tick(action)).join('、') + ' |');
  }
  lines.push('');
  lines.push('## 2. 逐动作');
  lines.push('');
  for (const action of STEP_ACTIONS) {
    const meta = ACTION_META[action];
    const isV1 = STEP_ACTIONS_V1.includes(action);
    lines.push('### ' + tick(action) + ' · ' + meta.label);
    lines.push('');
    lines.push('- 分组：' + meta.group + '；' + (isV1 ? 'v1 动作' : 'v2 增量') + '；target：' + targetRequirement(meta) + '；soft：' + (meta.soft ? '支持' : '不支持'));
    lines.push('- 官方 API：' + tick(meta.official));
    if (meta.fields.length > 0) {
      lines.push('');
      lines.push('| 字段 | 必填 | 约束 |');
      lines.push('|---|---|---|');
      for (const rule of meta.fields) {
        lines.push('| ' + cell(tick(rule.name)) + ' | ' + (rule.required ? '是' : '否') + ' | ' + cell(renderConstraint(rule)) + ' |');
      }
    }
    if (meta.requireAny && meta.requireAny.length > 0) {
      lines.push('');
      lines.push('- 至少给一个：' + meta.requireAny.map((group) => group.map((name) => tick(name)).join(' 或 ')).join('；'));
    }
    lines.push('');
    lines.push(FENCE + 'jsonc');
    lines.push(JSON.stringify(exampleStep(action), null, 2));
    lines.push(FENCE);
    lines.push('');
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

function diffSummary(expected, actual) {
  const expectedLines = expected.split('\n');
  const actualLines = actual.split('\n');
  const max = Math.max(expectedLines.length, actualLines.length);
  for (let index = 0; index < max; index += 1) {
    if (expectedLines[index] !== actualLines[index]) {
      return (
        '  首个差异在第 ' + (index + 1) + ' 行：\n' +
        '    期望：' + String(expectedLines[index] ?? '<缺失>').slice(0, 120) + '\n' +
        '    实际：' + String(actualLines[index] ?? '<缺失>').slice(0, 120)
      );
    }
  }
  return '  未发现行级差异（仅末尾换行差异）';
}

function toPosix(value) {
  return value.split(String.fromCharCode(92)).join('/');
}

function checkOne(label, path, expected) {
  if (!existsSync(path)) {
    process.stderr.write('[gen-parity-report] 缺少生成物：' + label + '（' + toPosix(relative(REPO_ROOT, path)) + '）\n');
    return false;
  }
  const actual = readFileSync(path, 'utf8');
  if (actual === expected) return true;
  process.stderr.write('[gen-parity-report] 生成物已过期：' + label + '\n');
  process.stderr.write(diffSummary(expected, actual) + '\n');
  return false;
}

function main(argv) {
  const known = new Set(['--check', '--stdout', '--help', '-h']);
  const unknown = argv.filter((arg) => !known.has(arg));
  if (unknown.length > 0) {
    process.stderr.write('[gen-parity-report] 未知参数：' + unknown.join(' ') + '\n');
    process.stderr.write('  用法：node scripts/gen-parity-report.mjs [--check | --stdout]\n');
    return 2;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write('用法：node scripts/gen-parity-report.mjs [--check | --stdout]\n');
    return 0;
  }

  // 对齐门禁（plan §7）：坏载体 / 邻域违规 / 可声明化覆盖率 < 100% 一律不许出报表。
  if (REPORT.declarable.brokenCarriers.length > 0) {
    process.stderr.write(
      '[gen-parity-report] 对齐门禁失败：' +
        String(REPORT.declarable.brokenCarriers.length) +
        ' 条映射的承载值不在契约词表里（PARITY_EQUIVALENCE_INVALID）\n',
    );
    for (const item of REPORT.declarable.brokenCarriers) process.stderr.write('  - ' + item.class + '.' + item.member + '\n');
    return 1;
  }
  if (NEIGHBORHOOD_VIOLATIONS.length > 0) {
    process.stderr.write(
      '[gen-parity-report] 邻域 lint 失败：' + String(NEIGHBORHOOD_VIOLATIONS.length) + ' 条静默降级（PARITY_EQUIVALENCE_INVALID）\n',
    );
    for (const item of NEIGHBORHOOD_VIOLATIONS) process.stderr.write('  - ' + item.message + '\n');
    return 1;
  }
  if (REPORT.declarableCoverageRate < 100) {
    process.stderr.write(
      '[gen-parity-report] 可声明化覆盖率未达标：' +
        REPORT.declarableCoverageRate.toFixed(2) +
        '%（目标 100%；分子 ' +
        String(REPORT.declarable.exactDeclarableMembers) +
        ' / 分母 ' +
        String(REPORT.declarable.declarableMembers) +
        '）\n',
    );
    return 1;
  }

  const parityMarkdown = renderParityDoc();
  const catalogMarkdown = renderCatalogDoc();

  if (argv.includes('--stdout')) {
    process.stdout.write(parityMarkdown + '\n' + catalogMarkdown);
    return 0;
  }

  if (argv.includes('--check')) {
    const okParity = checkOne('docs/CAPABILITY_PARITY.md', PARITY_DOC, parityMarkdown);
    const okCatalog = checkOne('skills/pw-auto-test/references/action-catalog.md', CATALOG_DOC, catalogMarkdown);
    if (okParity && okCatalog) {
      process.stdout.write(
        '[gen-parity-report] 一致：2 份生成物（官方成员 ' +
          ROWS.length +
          ' 条 / 归类率 ' +
          REPORT.classificationRate.toFixed(2) +
          '% / 可声明化覆盖率 ' +
          REPORT.declarableCoverageRate.toFixed(2) +
          '% / 动作 ' +
          STEP_ACTIONS.length +
          ' 个）\n',
      );
      return 0;
    }
    process.stderr.write('  修复：node scripts/gen-parity-report.mjs（并确认 contracts 的映射已同步）\n');
    return 1;
  }

  mkdirSync(dirname(PARITY_DOC), { recursive: true });
  mkdirSync(dirname(CATALOG_DOC), { recursive: true });
  writeFileSync(PARITY_DOC, parityMarkdown, 'utf8');
  writeFileSync(CATALOG_DOC, catalogMarkdown, 'utf8');
  process.stdout.write(
    '[gen-parity-report] 已生成：docs/CAPABILITY_PARITY.md、skills/pw-auto-test/references/action-catalog.md（官方成员 ' +
      ROWS.length +
      ' 条 / 归类率 ' +
      REPORT.classificationRate.toFixed(2) +
      '% / 可声明化覆盖率 ' +
      REPORT.declarableCoverageRate.toFixed(2) +
      '% / 动作 ' +
      STEP_ACTIONS.length +
      ' 个）\n',
  );
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  process.stderr.write('[gen-parity-report] 失败：' + (error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
}
