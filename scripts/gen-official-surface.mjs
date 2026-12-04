#!/usr/bin/env node
/**
 * 官方能力清单生成器（官方对齐门禁的唯一事实来源）。
 *
 * 职责：**只读**官方 @playwright/test 类型声明，用 TypeScript Compiler API 抽取公开成员，
 * 生成 packages/contracts/src/official-surface.generated.ts。生成文件供 packages/contracts
 * 的显式对齐表（parity.ts）逐条引用，使「未归类官方成员 = 0」成为可执行的 CI 判定。
 *
 * 用法：
 *   node scripts/gen-official-surface.mjs            # 生成（覆盖）清单文件
 *   node scripts/gen-official-surface.mjs --check    # 仅校验，不一致退出码 1 并打印差异摘要
 *   node scripts/gen-official-surface.mjs --print    # 打印紧凑清单（不落盘，便于人工核对）
 *
 * 纪律：
 * - 只读官方包：不写 node_modules、不改依赖版本、不新增第三方依赖（只用仓库已装的 typescript）；
 * - 输出确定：类名 / 成员名 / 配置键全部按字母序（code point 排序），成员种类固定 method | property；
 * - 生成文件带官方版本常量与指纹，版本漂移或成员增删都会被 --check 判为不一致。
 */

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const OUTPUT_FILE = path.join(REPO_ROOT, 'packages', 'contracts', 'src', 'official-surface.generated.ts');
const OUTPUT_DISPLAY = 'packages/contracts/src/official-surface.generated.ts';

/** 库面类 / 接口（合同钉死的抽取集合，任何一项缺失都视为官方面变化） */
const LIBRARY_CLASSES = [
  'APIRequestContext',
  'APIResponse',
  'Browser',
  'BrowserContext',
  'Dialog',
  'Download',
  'Frame',
  'FrameLocator',
  'Keyboard',
  'Locator',
  'LocatorAssertions',
  'Mouse',
  'Page',
  'PageAssertions',
];

/** 测试面接口（仅在解析到 @playwright/test 类型入口时可用） */
const TEST_CLASSES = ['TestArgs', 'TestType'];

/** 顶层配置接口（PlaywrightTestConfig 的顶层键） */
const CONFIG_INTERFACE = 'PlaywrightTestConfig';

const PROGRAM_OPTIONS = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  skipLibCheck: true,
  noEmit: true,
  allowJs: false,
};

const requireFromHere = createRequire(import.meta.url);

function readPackageVersion(packageJsonPath) {
  const raw = fs.readFileSync(packageJsonPath, 'utf8');
  const parsed = JSON.parse(raw);
  return typeof parsed.version === 'string' ? parsed.version : '0.0.0-unknown';
}

/**
 * 定位官方类型声明：优先 @playwright/test（生成 test 面类型），
 * 缺失时回退 playwright-core/types/types.d.ts（只有库面类型）。
 */
function resolveOfficialEntry() {
  const attempts = [];
  try {
    const packageJsonPath = requireFromHere.resolve('@playwright/test/package.json');
    const packageRoot = path.dirname(packageJsonPath);
    const entry = path.join(packageRoot, 'index.d.ts');
    if (fs.existsSync(entry)) {
      return {
        source: 'test-types',
        packageName: '@playwright/test',
        version: readPackageVersion(packageJsonPath),
        entry,
      };
    }
    attempts.push('@playwright/test 已解析但缺少 index.d.ts：' + entry);
  } catch (error) {
    attempts.push('@playwright/test 解析失败：' + (error instanceof Error ? error.message : String(error)));
  }

  try {
    const packageJsonPath = requireFromHere.resolve('playwright-core/package.json');
    const packageRoot = path.dirname(packageJsonPath);
    const entry = path.join(packageRoot, 'types', 'types.d.ts');
    if (fs.existsSync(entry)) {
      return {
        source: 'playwright-core-fallback',
        packageName: 'playwright-core',
        version: readPackageVersion(packageJsonPath),
        entry,
      };
    }
    attempts.push('playwright-core 已解析但缺少 types/types.d.ts：' + entry);
  } catch (error) {
    attempts.push('playwright-core 解析失败：' + (error instanceof Error ? error.message : String(error)));
  }

  throw new Error('无法定位官方类型声明（仓库必须安装 @playwright/test）：\n  - ' + attempts.join('\n  - '));
}

function toPosixRelative(absolutePath) {
  return path.relative(REPO_ROOT, absolutePath).split(path.sep).join('/');
}

function compareNames(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * 官方类型的解析口径（逐条显式，不做名字猜测）：
 * - export：模块导出符号（Page / Locator / TestType / PlaywrightTestConfig …）；
 * - module-local：官方把 *Assertions 声明成 `playwright/types/test.d.ts` 内**非导出** interface，
 *   例如 LocatorAssertions / PageAssertions，只能在程序内按同名声明查找；
 * - alias：官方没有同名导出时的显式回落（TestArgs -> PlaywrightTestArgs 测试夹具参数包）。
 */
const TYPE_NAME_ALIASES = {
  TestArgs: ['PlaywrightTestArgs'],
};

function resolveExportedSymbol(checker, exported, name) {
  const found = exported.get(name);
  if (!found) return null;
  return found.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(found) : found;
}

/** 在官方 d.ts 里按同名模块级声明查找（interface / class / type） */
function findModuleLocalSymbol(checker, program, name) {
  for (const sourceFile of program.getSourceFiles()) {
    if (!sourceFile.isDeclarationFile) continue;
    for (const statement of sourceFile.statements) {
      if (!ts.isInterfaceDeclaration(statement) && !ts.isClassDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) continue;
      if (statement.name === undefined || statement.name.text !== name) continue;
      const symbol = checker.getSymbolAtLocation(statement.name);
      if (symbol) return symbol;
    }
  }
  return null;
}

function resolveTypeSymbol(checker, exported, program, name) {
  const direct = resolveExportedSymbol(checker, exported, name);
  if (direct) return { symbol: direct, resolvedName: name, via: 'export' };
  for (const alias of TYPE_NAME_ALIASES[name] ?? []) {
    const aliased = resolveExportedSymbol(checker, exported, alias) ?? findModuleLocalSymbol(checker, program, alias);
    if (aliased) return { symbol: aliased, resolvedName: alias, via: 'alias' };
  }
  const local = findModuleLocalSymbol(checker, program, name);
  if (local) return { symbol: local, resolvedName: name, via: 'module-local' };
  return null;
}

/**
 * 成员名：普通成员取符号名；`Symbol.asyncDispose` 这类**计算属性名**在 TS 内部会变成
 * `__@asyncDispose@7`（后缀是符号 id，不稳定），这里按声明还原成 `[Symbol.asyncDispose]`，
 * 保证清单可复现。
 */
function readMemberName(property) {
  const raw = property.getName();
  if (!raw.startsWith('__@')) return raw;
  for (const declaration of property.declarations ?? []) {
    const nameNode = declaration.name;
    if (nameNode === undefined || !ts.isComputedPropertyName(nameNode)) continue;
    const expression = nameNode.expression;
    if (ts.isPropertyAccessExpression(expression)) return '[' + expression.getText() + ']';
    if (ts.isIdentifier(expression)) return '[Symbol.' + expression.text + ']';
  }
  return raw;
}

/** 读取解析出的接口/类的成员（name + kind），按字母序返回；取不到返回 null */
function readMembers(checker, resolution) {
  const declaredType = checker.getDeclaredTypeOfSymbol(resolution.symbol);
  if (!declaredType || !(declaredType.flags & ts.TypeFlags.Object)) return null;
  const members = checker.getPropertiesOfType(declaredType).map((property) => ({
    name: readMemberName(property),
    kind: property.flags & ts.SymbolFlags.Method ? 'method' : 'property',
  }));
  members.sort((a, b) => compareNames(a.name, b.name) || compareNames(a.kind, b.kind));
  return members;
}

/**
 * 建编译单元：把编译器的 currentDirectory 钉在仓库根。
 * 原因：TypeScript 默认按**进程 cwd** 解析自动 @types；不钉住的话，从仓库根跑和从
 * pw-auto-framework 目录跑会得到不同清单（@types/node 决定 Symbol.asyncDispose 与事件方法
 * 是否存在），门禁就会变成 flaky。
 */
function createOfficialProgram(entryPath) {
  const host = ts.createCompilerHost(PROGRAM_OPTIONS);
  host.getCurrentDirectory = () => REPO_ROOT;
  return ts.createProgram({ rootNames: [entryPath], options: PROGRAM_OPTIONS, host });
}

function extractSurface(resolved) {
  const program = createOfficialProgram(resolved.entry);
  const checker = program.getTypeChecker();
  const entrySourceFile = program.getSourceFile(resolved.entry);
  if (!entrySourceFile) throw new Error('TypeScript 未能加载官方类型入口：' + resolved.entry);
  const moduleSymbol = checker.getSymbolAtLocation(entrySourceFile);
  if (!moduleSymbol) throw new Error('官方类型入口不是模块（取不到模块符号）：' + resolved.entry);

  const exported = new Map();
  for (const symbol of checker.getExportsOfModule(moduleSymbol)) exported.set(symbol.getName(), symbol);

  const isTestSurface = resolved.source === 'test-types';
  const requiredClasses = isTestSurface ? LIBRARY_CLASSES.concat(TEST_CLASSES) : LIBRARY_CLASSES;
  const classes = {};
  const resolutions = {};
  const missing = [];
  for (const className of requiredClasses) {
    const typeResolution = resolveTypeSymbol(checker, exported, program, className);
    const members = typeResolution ? readMembers(checker, typeResolution) : null;
    if (!typeResolution || !members) {
      missing.push(className);
      continue;
    }
    classes[className] = members;
    resolutions[className] = { resolvedName: typeResolution.resolvedName, via: typeResolution.via };
  }
  if (missing.length > 0) {
    throw new Error(
      '官方类型入口缺少合同要求的类型：' + missing.join('、') + '\n  入口：' + toPosixRelative(resolved.entry) +
        '\n  提示：本仓库必须安装 @playwright/test（含 test 面类型），不要用 playwright-core 回退入口跑门禁。',
    );
  }

  const configResolution = resolveTypeSymbol(checker, exported, program, CONFIG_INTERFACE);
  const configMembers = configResolution ? readMembers(checker, configResolution) : null;
  if (isTestSurface && !configMembers) {
    throw new Error('官方类型入口缺少 ' + CONFIG_INTERFACE + '：' + toPosixRelative(resolved.entry));
  }

  const configKeys = (configMembers ?? []).map((member) => ({ name: member.name, kind: member.kind }));

  const classNameList = Object.keys(classes).sort(compareNames);
  const surface = {
    source: resolved.source,
    packageName: resolved.packageName,
    version: resolved.version,
    entry: toPosixRelative(resolved.entry),
    classes: classNameList.map((name) => ({ name, resolution: resolutions[name], members: classes[name] })),
    configKeys,
  };
  surface.fingerprint = computeFingerprint(surface);
  return surface;
}

function computeFingerprint(surface) {
  const canonical = {
    source: surface.source,
    packageName: surface.packageName,
    version: surface.version,
    classes: surface.classes.map((entry) => [
      entry.name,
      entry.resolution.resolvedName,
      entry.members.map((member) => [member.name, member.kind]),
    ]),
    configKeys: surface.configKeys.map((key) => [key.name, key.kind]),
  };
  return 'sha256:' + createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

function quote(value) {
  return "'" + String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
}

function renderSurface(surface) {
  const lines = [];
  lines.push('/**');
  lines.push(' * 本文件由 scripts/gen-official-surface.mjs 自动生成，请勿手改。');
  lines.push(' *');
  lines.push(' * 重新生成：node scripts/gen-official-surface.mjs');
  lines.push(' * 一致性校验：node scripts/gen-official-surface.mjs --check（CI 门禁，不一致退出码 1）');
  lines.push(' *');
  lines.push(' * 数据来源：只读官方包类型声明（' + surface.packageName + '@' + surface.version + '），');
  lines.push(' * 入口：' + surface.entry);
  lines.push(' * 抽取口径：TypeScript Compiler API 读取声明成员（含继承来的公开成员），');
  lines.push(' * 成员种类固定 method | property；类名、成员名、配置键全部按字母序。');
  lines.push(' */');
  lines.push('');
  lines.push('/** 清单来源：test-types = @playwright/test 类型入口；playwright-core-fallback = 降级入口（无 test 面） */');
  lines.push('export const OFFICIAL_SURFACE_SOURCE = ' + quote(surface.source) + ' as const;');
  lines.push('');
  lines.push('/** 生成时解析到的官方包名 */');
  lines.push('export const OFFICIAL_PACKAGE_NAME = ' + quote(surface.packageName) + ' as const;');
  lines.push('');
  lines.push('/** 生成时解析到的官方包版本（版本漂移由官方对齐门禁判定） */');
  lines.push('export const OFFICIAL_PACKAGE_VERSION = ' + quote(surface.version) + ' as const;');
  lines.push('');
  lines.push('/** 官方类型声明入口（相对仓库根的 POSIX 路径） */');
  lines.push('export const OFFICIAL_TYPES_ENTRY = ' + quote(surface.entry) + ' as const;');
  lines.push('');
  lines.push('/** 清单指纹：sha256(类名 + 成员名/种类 + 配置键的规范化 JSON)，用于快速判断漂移 */');
  lines.push('export const OFFICIAL_SURFACE_FINGERPRINT = ' + quote(surface.fingerprint) + ' as const;');
  lines.push('');
  lines.push('/** 官方成员种类：method = 方法，property = 属性/访问器 */');
  lines.push("export type OfficialMemberKind = 'method' | 'property';");
  lines.push('');
  lines.push('/** 单个官方成员（名字与种类均直接来自官方 .d.ts） */');
  lines.push('export interface OfficialMemberSurface {');
  lines.push('  readonly name: string;');
  lines.push('  readonly kind: OfficialMemberKind;');
  lines.push('}');
  lines.push('');
  lines.push('/** 被抽取的官方类/接口清单（字母序；对齐门禁按此枚举） */');
  lines.push('export const OFFICIAL_SURFACE_CLASSES = [');
  for (const entry of surface.classes) lines.push('  ' + quote(entry.name) + ',');
  lines.push('] as const;');
  lines.push('');
  lines.push('/** 官方类名联合类型 */');
  lines.push('export type OfficialSurfaceClassName = (typeof OFFICIAL_SURFACE_CLASSES)[number];');
  lines.push('');
  lines.push('/**');
  lines.push(' * 官方类 -> 公开成员（成员按名字字母序，便于逐条 diff）。');
  lines.push(' * 刻意用 as const 保留**字面量名字**：parity.ts 的对齐表据此在**编译期**校验完整性');
  lines.push(' * （少一条映射 = 类型错误），运行期再由 computeParity() 复核。');
  lines.push(' */');
  lines.push('export const OFFICIAL_CLASS_MEMBERS = {');
  for (const entry of surface.classes) {
    lines.push('  ' + entry.name + ': [');
    for (const member of entry.members) {
      lines.push('    { name: ' + quote(member.name) + ', kind: ' + quote(member.kind) + ' },');
    }
    lines.push('  ],');
  }
  lines.push('} as const;');
  lines.push('');
  lines.push('/** 合同类名 -> 官方实际声明（via：export = 模块导出；module-local = 官方非导出 interface；alias = 显式回落） */');
  lines.push('export const OFFICIAL_TYPE_RESOLUTION: Readonly<');
  lines.push('  Record<OfficialSurfaceClassName, { readonly resolvedName: string; readonly via: \'export\' | \'module-local\' | \'alias\' }>');
  lines.push('> = {');
  for (const entry of surface.classes) {
    lines.push(
      '  ' + entry.name + ': { resolvedName: ' + quote(entry.resolution.resolvedName) + ', via: ' + quote(entry.resolution.via) + ' },',
    );
  }
  lines.push('};');
  lines.push('');
  lines.push('/** ' + CONFIG_INTERFACE + ' 的顶层键（字母序；值为官方配置键名） */');
  lines.push('export const OFFICIAL_CONFIG_KEYS = [');
  for (const key of surface.configKeys) lines.push('  ' + quote(key.name) + ',');
  lines.push('] as const;');
  lines.push('');
  lines.push('/** 官方配置键联合类型 */');
  lines.push('export type OfficialConfigKey = (typeof OFFICIAL_CONFIG_KEYS)[number];');
  lines.push('');
  return lines.join('\n');
}

const UNSUPPORTED = Symbol('unsupported-literal');

function readLiteral(node) {
  if (ts.isAsExpression(node)) return readLiteral(node.expression);
  if (ts.isParenthesizedExpression(node)) return readLiteral(node.expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(node)) {
    const items = [];
    for (const element of node.elements) {
      const value = readLiteral(element);
      if (value === UNSUPPORTED) return UNSUPPORTED;
      items.push(value);
    }
    return items;
  }
  if (ts.isObjectLiteralExpression(node)) {
    const record = {};
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) return UNSUPPORTED;
      const nameNode = property.name;
      const key = ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) ? nameNode.text : null;
      if (key === null) return UNSUPPORTED;
      const value = readLiteral(property.initializer);
      if (value === UNSUPPORTED) return UNSUPPORTED;
      record[key] = value;
    }
    return record;
  }
  return UNSUPPORTED;
}

/** 从已落盘的生成文件里读回常量字面量（用 TS AST 解析，不执行任何代码） */
function readGeneratedSurface(text) {
  const sourceFile = ts.createSourceFile('official-surface.generated.ts', text, ts.ScriptTarget.ES2023, true, ts.ScriptKind.TS);
  const values = new Map();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;
      const value = readLiteral(declaration.initializer);
      if (value !== UNSUPPORTED) values.set(declaration.name.text, value);
    }
  }
  return {
    source: values.get('OFFICIAL_SURFACE_SOURCE'),
    packageName: values.get('OFFICIAL_PACKAGE_NAME'),
    version: values.get('OFFICIAL_PACKAGE_VERSION'),
    entry: values.get('OFFICIAL_TYPES_ENTRY'),
    fingerprint: values.get('OFFICIAL_SURFACE_FINGERPRINT'),
    classes: values.get('OFFICIAL_CLASS_MEMBERS'),
    configKeys: values.get('OFFICIAL_CONFIG_KEYS'),
  };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 预期清单的规范化形状（与 readGeneratedSurface 的读回形状对齐） */
function toCanonicalSurface(surface) {
  const classes = {};
  for (const entry of surface.classes) {
    classes[entry.name] = entry.members.map((member) => ({ name: member.name, kind: member.kind }));
  }
  return {
    source: surface.source,
    packageName: surface.packageName,
    version: surface.version,
    entry: surface.entry,
    fingerprint: surface.fingerprint,
    classes,
    configKeys: surface.configKeys.map((key) => key.name),
  };
}

function memberKeys(members) {
  if (!Array.isArray(members)) return [];
  return members.map((member) => (isRecord(member) ? member.name + ':' + member.kind : String(member)));
}

/** 打印差异摘要（人类可读，中文）；返回差异行 */
function printDiff(expected, actual, limit) {
  const lines = [];
  const scalarFields = [
    ['source', '清单来源'],
    ['packageName', '官方包名'],
    ['version', '官方版本'],
    ['entry', '类型入口'],
    ['fingerprint', '清单指纹'],
  ];
  for (const [field, label] of scalarFields) {
    if (expected[field] !== actual[field]) {
      lines.push('  ' + label + '：' + String(actual[field]) + ' -> ' + String(expected[field]));
    }
  }

  const expectedClasses = isRecord(expected.classes) ? expected.classes : {};
  const actualClasses = isRecord(actual.classes) ? actual.classes : {};
  const allClassNames = Array.from(new Set(Object.keys(expectedClasses).concat(Object.keys(actualClasses)))).sort(compareNames);
  for (const className of allClassNames) {
    const expectedMembers = memberKeys(expectedClasses[className]);
    const actualMembers = memberKeys(actualClasses[className]);
    if (!(className in actualClasses)) {
      lines.push('  新增类：' + className + '（' + expectedMembers.length + ' 个成员）');
      continue;
    }
    if (!(className in expectedClasses)) {
      lines.push('  删除类：' + className + '（原有 ' + actualMembers.length + ' 个成员）');
      continue;
    }
    const added = expectedMembers.filter((member) => !actualMembers.includes(member)).slice(0, limit);
    const removed = actualMembers.filter((member) => !expectedMembers.includes(member)).slice(0, limit);
    if (added.length > 0) lines.push('  ' + className + ' 新增成员：' + added.join(', '));
    if (removed.length > 0) lines.push('  ' + className + ' 删除成员：' + removed.join(', '));
  }

  const expectedKeys = Array.isArray(expected.configKeys) ? expected.configKeys : [];
  const actualKeys = Array.isArray(actual.configKeys) ? actual.configKeys : [];
  const addedKeys = expectedKeys.filter((key) => !actualKeys.includes(key)).slice(0, limit);
  const removedKeys = actualKeys.filter((key) => !expectedKeys.includes(key)).slice(0, limit);
  if (addedKeys.length > 0) lines.push('  配置键新增：' + addedKeys.join(', '));
  if (removedKeys.length > 0) lines.push('  配置键删除：' + removedKeys.join(', '));

  if (lines.length === 0) lines.push('  未发现结构性差异（仅文本/格式漂移）');
  return lines;
}

function printCompact(surface) {
  const lines = [];
  lines.push('官方包：' + surface.packageName + '@' + surface.version + '（' + surface.source + '）');
  lines.push('类型入口：' + surface.entry);
  lines.push('清单指纹：' + surface.fingerprint);
  for (const entry of surface.classes) {
    lines.push(entry.name + '(' + entry.members.length + '): ' + entry.members.map((member) => member.name + ':' + member.kind).join(', '));
  }
  lines.push(CONFIG_INTERFACE + '(' + surface.configKeys.length + '): ' + surface.configKeys.map((key) => key.name).join(', '));
  process.stdout.write(lines.join('\n') + '\n');
}

function main(argv) {
  const unknownFlags = argv.filter((arg) => arg !== '--check' && arg !== '--print' && arg !== '--help' && arg !== '-h');
  if (unknownFlags.length > 0) {
    process.stderr.write('[gen-official-surface] 未知参数：' + unknownFlags.join(' ') + '\n');
    process.stderr.write('  用法：node scripts/gen-official-surface.mjs [--check | --print]\n');
    return 2;
  }
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write('用法：node scripts/gen-official-surface.mjs [--check | --print]\n');
    return 0;
  }

  const surface = extractSurface(resolveOfficialEntry());
  const rendered = renderSurface(surface);
  const memberCount = surface.classes.reduce((total, entry) => total + entry.members.length, 0);

  if (argv.includes('--print')) {
    printCompact(surface);
    return 0;
  }

  if (argv.includes('--check')) {
    if (!fs.existsSync(OUTPUT_FILE)) {
      process.stderr.write('[gen-official-surface] 生成文件缺失：' + OUTPUT_DISPLAY + '\n');
      process.stderr.write('  修复：node scripts/gen-official-surface.mjs\n');
      return 1;
    }
    const current = fs.readFileSync(OUTPUT_FILE, 'utf8');
    if (current === rendered) {
      process.stdout.write(
        '[gen-official-surface] 一致：' + OUTPUT_DISPLAY + '（' + surface.packageName + '@' + surface.version +
          '，' + surface.classes.length + ' 类 / ' + memberCount + ' 成员 / ' + surface.configKeys.length + ' 配置键）\n',
      );
      return 0;
    }
    const actual = readGeneratedSurface(current);
    process.stderr.write('[gen-official-surface] 生成文件已过期：' + OUTPUT_DISPLAY + '\n');
    for (const line of printDiff(toCanonicalSurface(surface), actual, 20)) process.stderr.write(line + '\n');
    process.stderr.write('  修复：node scripts/gen-official-surface.mjs（并复核 packages/contracts/src/parity.ts 的显式映射）\n');
    return 1;
  }

  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, rendered, 'utf8');
  process.stdout.write(
    '[gen-official-surface] 已生成：' + OUTPUT_DISPLAY + '（' + surface.packageName + '@' + surface.version +
      '，' + surface.classes.length + ' 类 / ' + memberCount + ' 成员 / ' + surface.configKeys.length + ' 配置键）\n',
  );
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  process.stderr.write('[gen-official-surface] 失败：' + (error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
}
