#!/usr/bin/env node
/**
 * pw-auto-test · 本地用例集目录同步（scan / apply / init）。
 *
 * 约定与行为逐条对应 references/workspace-layout.md：
 * - 目录：<root>/_meta.json、<root>/cases/**\/*.spec.md、<root>/semantics/*.semantic.md、<root>/datasets/*.csv；
 * - 基线：<root>/.pw-sync.json（本工具唯一写入的同步状态；无 BOM，UTF-8 + 2 空格缩进）；
 * - 六态：added / updated / unchanged / conflict / deleted / invalid（判据见布局文档第 4 节）；
 * - 冲突策略：--on-conflict=skip|overwrite|new（默认 skip，安全优先）；
 * - 生成任务：--generate=none|semantic-first|all（默认 none；只对本次 added/updated 建任务）；
 * - 根目录白名单：仅桌面与临时目录（%USERPROFILE%\Desktop、%TEMP%，含 TMP/tmpdir 别名）之下；
 * - 限额：单文件 <= 200 KiB、受管文件 <= 500、用例名 <= 200、语义名 <= 60、参数 <= 20。
 *
 * 纪律：
 * - 零依赖（只用 Node 内置 + ./api.mjs）；
 * - scan 只读（不写 _meta.json/.pw-sync.json、不改远端）；--offline 时不再校验远端；
 * - apply 才写库/写 manifest；--dry-run 时两者都不写；
 * - 语义参数契约只由 accept 从步骤派生：本工具只写语义的名称/描述/NL 文本，不直接改 params。
 *
 * 用法：
 *   node workspace.mjs init  --root=<dir> [--api-base=URL] [--force]
 *   node workspace.mjs scan  --root=<dir> [--offline] [--json]
 *   node workspace.mjs apply --root=<dir> [--on-conflict=skip|overwrite|new]
 *                            [--generate=none|semantic-first|all] [--prune] [--dry-run] [--json]
 *
 * 退出码：0 成功/仅计划；1 有冲突或失败项；2 参数、白名单、_meta.json/manifest 结构错误。
 */

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { ApiError, PwAutoApi } from './api.mjs';

/** 旧格式标记：只有 schemaVersion、没有 format 的 _meta.json（向后兼容，仍可 scan/apply） */
const SCHEMA_VERSION = 1;
/** 新格式标识（D7：_meta.json 带 format，目录名可配） */
const FORMAT_ID = 'pw-auto-workspace/1';
const META_NAME = '_meta.json';
const MANIFEST_NAME = '.pw-sync.json';
const MAX_FILE_BYTES = 200 * 1024;
const MAX_FILES = 500;
const MAX_CASE_NAME = 200;
const MAX_SEMANTIC_NAME = 60;
const MAX_SEMANTIC_PARAMS = 20;
const MAX_CASE_DEPTH = 4;
const PARAM_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const STATES = ['added', 'updated', 'unchanged', 'conflict', 'deleted', 'invalid'];
const CASE_KEYS = new Set(['name', 'description', 'tags', 'dataset', 'semantics', 'systemId', 'enabled']);
const SEMANTIC_KEYS = new Set(['name', 'description', 'params']);
/** 默认目录名（中文；D7：可在 _meta.dirs 覆盖，英文旧目录名始终作为别名接受） */
const DEFAULT_DIRS = { cases: '用例', semantics: '语义', datasets: '数据集' };
/** 每个 kind 接受的目录别名（配置名优先，其次中英文两种写法） */
const DIR_ALIASES = {
  cases: ['用例', 'cases'],
  semantics: ['语义', 'semantics'],
  datasets: ['数据集', 'datasets'],
};
const DIR_KEYS = ['cases', 'semantics', 'datasets'];

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

// ── 小工具 ────────────────────────────────────────────────────────────────────

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function hash16(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

function toPosix(path) {
  return path.split(sep).join('/');
}

function splitList(raw) {
  if (raw === undefined) return [];
  return raw
    .split(/[,，]/u)
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function parseEnabled(raw) {
  if (raw === undefined || raw === '') return true;
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  return null;
}

function unique(list) {
  return [...new Set(list)];
}

// ── front-matter 与 CSV 解析 ──────────────────────────────────────────────────

/**
 * 解析极简 front-matter（只支持 key: value 单行；不引入 YAML 依赖）。
 * 未知字段一律报错：静默忽略是拼写错误的温床。
 */
function parseFrontMatter(text, allowedKeys) {
  const errors = [];
  const meta = {};
  const normalized = stripBom(text).replace(/\r\n/gu, '\n');
  const lines = normalized.split('\n');
  if (lines[0] === undefined || lines[0].trim() !== '---') {
    return { meta, body: normalized.trim(), errors: ['缺少 front-matter 起始行（---）'] };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { meta, body: normalized.trim(), errors: ['front-matter 缺少结束行（---）'] };
  }
  for (let i = 1; i < end; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const index = line.indexOf(':');
    if (index <= 0) {
      errors.push('front-matter 第 ' + (i + 1) + ' 行不是 key: value：' + trimmed);
      continue;
    }
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (!allowedKeys.has(key)) {
      errors.push('未知 front-matter 字段「' + key + '」（可用：' + [...allowedKeys].join(' / ') + '）');
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(meta, key)) {
      errors.push('front-matter 字段重复：' + key);
      continue;
    }
    meta[key] = value;
  }
  return { meta, body: lines.slice(end + 1).join('\n').trim(), errors };
}

/** 极简 CSV：首行列名；支持双引号包裹与 "" 转义；不支持 front-matter。 */
function parseCsv(text) {
  const errors = [];
  const src = stripBom(text).replace(/\r\n/gu, '\n').replace(/\r/gu, '\n');
  const records = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      records.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (inQuotes) errors.push('CSV 存在未闭合的双引号');
  if (field !== '' || row.length > 0) {
    row.push(field);
    records.push(row);
  }
  while (records.length > 0 && records[records.length - 1].every((cell) => cell.trim() === '')) records.pop();
  if (records.length === 0) return { columns: [], rows: [], errors: ['CSV 为空（首行必须是列名）'] };
  const columns = records[0].map((cell) => cell.trim());
  if (columns.some((column) => column === '')) errors.push('CSV 表头存在空列名');
  if (columns.length > 50) errors.push('CSV 列数超过 50（实际 ' + columns.length + '）');
  const duplicates = columns.filter((column, index) => columns.indexOf(column) !== index);
  if (duplicates.length > 0) errors.push('CSV 表头重复：' + unique(duplicates).join('、'));
  if (columns.some((column) => column.includes('{{') || column.includes('}}'))) {
    errors.push('CSV 列名不能包含 {{ 或 }}');
  }
  const rows = [];
  for (let i = 1; i < records.length; i += 1) {
    const cells = records[i];
    if (cells.every((cell) => cell.trim() === '')) continue;
    if (cells.length !== columns.length) {
      errors.push('CSV 第 ' + (i + 1) + ' 行有 ' + cells.length + ' 列（表头 ' + columns.length + ' 列）');
      continue;
    }
    const data = {};
    for (let c = 0; c < columns.length; c += 1) {
      const value = cells[c];
      if (value.length > 8192) errors.push('CSV 第 ' + (i + 1) + ' 行「' + columns[c] + '」超过 8192 字符');
      data[columns[c]] = value;
    }
    rows.push({ data });
  }
  if (rows.length > 500) errors.push('CSV 数据行超过 500（实际 ' + rows.length + '）');
  return { columns, rows, errors };
}

// ── 路径与根目录白名单 ────────────────────────────────────────────────────────

function compareKey(path) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

async function allowedRoots() {
  const candidates = [join(homedir(), 'Desktop'), tmpdir()];
  for (const name of ['TEMP', 'TMP']) {
    const value = process.env[name];
    if (typeof value === 'string' && value.trim() !== '') candidates.push(value);
  }
  const resolved = [];
  for (const candidate of candidates) {
    try {
      resolved.push(await realpath(resolve(candidate)));
    } catch {
      resolved.push(resolve(candidate));
    }
  }
  return unique(resolved);
}

/**
 * 解析根目录并执行白名单校验。
 * 仅允许桌面与临时目录（含 TMP/tmpdir 别名）之下的子目录：本工具的读写范围由此收敛。
 */
async function resolveRoot(input, options = {}) {
  if (input === null || input === undefined || String(input).trim() === '') {
    throw new UsageError('缺少 --root=<目录>（或用环境变量 PW_CASE_ROOT）；不支持缺省当前目录。');
  }
  let absolute = resolve(String(input));
  if (!existsSync(absolute)) {
    if (!options.create) throw new UsageError('根目录不存在：' + absolute);
    await mkdir(absolute, { recursive: true });
  }
  const info = await stat(absolute);
  if (!info.isDirectory()) throw new UsageError('根路径不是目录：' + absolute);
  absolute = await realpath(absolute);
  const allowed = await allowedRoots();
  const key = compareKey(absolute);
  const ok = allowed.some((root) => {
    const rootKey = compareKey(root);
    return key === rootKey || key.startsWith(rootKey.endsWith(sep) ? rootKey : rootKey + sep);
  });
  if (!ok) {
    throw new UsageError(
      '根目录不在白名单内：' + absolute +
        '\n白名单：' + allowed.join('、') +
        '\n请把用例集放在桌面（%USERPROFILE%\\Desktop）或临时目录（%TEMP%）之下。',
    );
  }
  return absolute;
}

function assertInside(root, absolute, label) {
  const rel = relative(root, absolute);
  if (rel === '' || rel.startsWith('..') || rel.includes(':')) {
    throw new UsageError(label + ' 越出根目录：' + absolute);
  }
  return toPosix(rel);
}

// ── 资源读取 ──────────────────────────────────────────────────────────────────

async function readJsonFile(path, label) {
  const raw = await readFile(path, 'utf8');
  const hadBom = raw.charCodeAt(0) === 0xfeff;
  let parsed;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch (error) {
    throw new UsageError(label + ' 不是合法 JSON：' + (error instanceof Error ? error.message : String(error)));
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UsageError(label + ' 必须是 JSON 对象');
  }
  return { parsed, hadBom };
}

/** 目录名合法性：单层相对目录名（不允许分隔符、盘符、..、隐藏目录） */
function assertDirName(name, label) {
  if (typeof name !== 'string') throw new UsageError(label + ' 必须是字符串');
  const value = name.trim();
  if (value === '') throw new UsageError(label + ' 不能为空');
  if (value === '.' || value === '..') throw new UsageError(label + ' 不能是 ' + value);
  if (value.startsWith('.')) throw new UsageError(label + ' 不能以 . 开头（会被当作隐藏目录跳过）：' + value);
  if (value.includes('/') || value.includes('\\') || value.includes(':')) {
    throw new UsageError(label + ' 必须是单层目录名（不含路径分隔符/盘符）：' + value);
  }
  if (value.length > 64) throw new UsageError(label + ' 超过 64 字符：' + value);
  return value;
}

/** 目录候选（配置名 → 中英文别名 → 默认名，去重）：实际存在的候选目录都会被扫描 */
function dirCandidates(dirs, kind) {
  return unique([dirs[kind], ...DIR_ALIASES[kind], DEFAULT_DIRS[kind]]);
}

/** _meta.dirs 解析（缺省 = 中文默认目录；未知键/重名/非法名一律 exit 2） */
function readDirsMeta(raw) {
  if (raw === undefined || raw === null) return { ...DEFAULT_DIRS };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new UsageError(META_NAME + '.dirs 必须是对象（例如 {"cases":"用例","semantics":"语义","datasets":"数据集"}）');
  }
  for (const key of Object.keys(raw)) {
    if (!DIR_KEYS.includes(key)) {
      throw new UsageError(META_NAME + '.dirs 含未知键「' + key + '」（可用：' + DIR_KEYS.join(' / ') + '）');
    }
  }
  const dirs = { ...DEFAULT_DIRS };
  for (const kind of DIR_KEYS) {
    if (raw[kind] !== undefined) dirs[kind] = assertDirName(raw[kind], META_NAME + '.dirs.' + kind);
  }
  const names = DIR_KEYS.map((kind) => dirs[kind]);
  if (new Set(names).size !== names.length) {
    throw new UsageError(META_NAME + '.dirs 的三个目录名不能重复（当前：' + names.join(' / ') + '）');
  }
  return dirs;
}

async function readMeta(root) {
  const path = join(root, META_NAME);
  if (!existsSync(path)) throw new UsageError('缺少 ' + META_NAME + '（先运行 node workspace.mjs init --root=<目录>）');
  const { parsed } = await readJsonFile(path, META_NAME);
  // 两种格式：新 format='pw-auto-workspace/1'；旧 schemaVersion:1（仅缺 format 时按旧格式解析）
  const format = typeof parsed.format === 'string' ? parsed.format.trim() : null;
  if (format !== null) {
    if (format !== FORMAT_ID) {
      throw new UsageError(META_NAME + '.format 必须是 ' + FORMAT_ID + '（当前：' + format + '）');
    }
  } else if (parsed.schemaVersion !== SCHEMA_VERSION) {
    throw new UsageError(
      META_NAME + ' 缺少 format（新格式应为 "' + FORMAT_ID + '"）或 schemaVersion:' + SCHEMA_VERSION + '（旧格式）',
    );
  }
  if (typeof parsed.name !== 'string' || parsed.name.trim() === '') {
    throw new UsageError(META_NAME + ' 缺少非空 name');
  }
  const systemIdRaw = parsed.systemId === undefined || parsed.systemId === null ? '' : String(parsed.systemId).trim();
  if (systemIdRaw.length > 160) throw new UsageError(META_NAME + '.systemId 超过 160 字符');
  // baseUrl 是新格式字段；旧格式用 apiBase（两者都接受，baseUrl 优先）
  const baseUrlRaw = parsed.baseUrl === undefined || parsed.baseUrl === null ? parsed.apiBase : parsed.baseUrl;
  let apiBase = null;
  if (baseUrlRaw !== undefined && baseUrlRaw !== null && String(baseUrlRaw).trim() !== '') {
    apiBase = String(baseUrlRaw).trim();
    if (!/^https?:\/\//iu.test(apiBase)) {
      throw new UsageError(META_NAME + '.baseUrl/apiBase 必须是 http(s) URL（当前：' + apiBase + '）');
    }
  }
  const defaultTags = Array.isArray(parsed.defaultTags) ? parsed.defaultTags.filter((tag) => typeof tag === 'string') : [];
  return {
    format: format === null ? 'schemaVersion:' + SCHEMA_VERSION + '（旧格式）' : format,
    name: parsed.name.trim(),
    description: typeof parsed.description === 'string' ? parsed.description : '',
    apiBase,
    systemId: systemIdRaw === '' ? null : systemIdRaw,
    defaultTags,
    dirs: readDirsMeta(parsed.dirs),
  };
}

async function readManifest(root) {
  const path = join(root, MANIFEST_NAME);
  if (!existsSync(path)) {
    return { manifest: { schemaVersion: SCHEMA_VERSION, root, files: {} }, exists: false, hadBom: false };
  }
  const { parsed, hadBom } = await readJsonFile(path, MANIFEST_NAME);
  if (parsed.schemaVersion !== SCHEMA_VERSION) {
    throw new UsageError(MANIFEST_NAME + '.schemaVersion 必须是 ' + SCHEMA_VERSION + '（当前：' + String(parsed.schemaVersion) + '）');
  }
  if (parsed.files === null || typeof parsed.files !== 'object' || Array.isArray(parsed.files)) {
    throw new UsageError(MANIFEST_NAME + '.files 必须是对象');
  }
  return { manifest: { ...parsed, files: { ...parsed.files } }, exists: true, hadBom };
}

/**
 * 收集受管文件：按 _meta.dirs 配置名 + 中英文别名 + 默认中文名逐目录扫描。
 * 返回 [{ kind, absolute, dirName, relPath, relInKind }]；目录不存在直接跳过。
 */
async function collectManagedFiles(root, dirs) {
  const found = [];
  for (const kind of DIR_KEYS) {
    for (const dirName of dirCandidates(dirs, kind)) {
      const dir = join(root, dirName);
      if (!existsSync(dir)) continue;
      const info = await stat(dir).catch(() => null);
      if (info === null || !info.isDirectory()) continue;
      await walkKindDir(root, dir, dirName, kind, found);
    }
  }
  return found;
}

async function walkKindDir(root, dir, dirName, kind, found) {
  const walk = async (current, depth) => {
    if (kind === 'cases' && depth > MAX_CASE_DEPTH) return;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const absolute = join(current, entry.name);
      if (entry.isDirectory()) {
        if (kind !== 'cases') continue; // 语义/数据集目录只扫单层
        await walk(absolute, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      found.push({
        kind,
        absolute,
        dirName,
        relPath: assertInside(root, absolute, '受管文件'),
        relInKind: toPosix(relative(join(root, dirName), absolute)),
      });
    }
  };
  await walk(dir, 0);
}

/** 文件名是否属于该 kind（与目录名无关，因此中文目录/英文别名同规则） */
function managedKindOf(kind, relInKind) {
  const lower = relInKind.toLowerCase();
  if (kind === 'cases') return lower.endsWith('.spec.md');
  if (kind === 'semantics') return lower.endsWith('.semantic.md') && !relInKind.includes('/');
  return lower.endsWith('.csv') && !relInKind.includes('/');
}

function fileStem(relPath) {
  return basename(relPath).replace(/\.spec\.md$/i, '').replace(/\.semantic\.md$/i, '').replace(/\.csv$/i, '');
}

function buildCaseEntry(relPath, text) {
  const errors = [];
  const parsed = parseFrontMatter(text, CASE_KEYS);
  const meta = parsed.meta;
  const body = parsed.body;
  errors.push(...parsed.errors);
  const name = (meta.name === undefined ? fileStem(relPath) : meta.name).trim();
  if (name === '') errors.push('用例 name 不能为空（front-matter 与文件名都为空）');
  if (name.length > MAX_CASE_NAME) errors.push('用例 name 超过 ' + MAX_CASE_NAME + ' 字符');
  const description = meta.description === undefined ? '' : meta.description;
  if (description.length > 2000) errors.push('用例 description 超过 2000 字符');
  const tags = splitList(meta.tags);
  if (tags.length > 20) errors.push('用例 tags 超过 20 个');
  if (tags.some((tag) => tag.length > 30)) errors.push('单个 tag 超过 30 字符');
  const enabled = parseEnabled(meta.enabled);
  if (enabled === null) errors.push('enabled 只接受 true/false');
  let datasetRel = null;
  if (meta.dataset !== undefined && meta.dataset !== '') {
    // 目录名可配（中文默认/英文别名），这里只校验「相对路径 + .csv」，具体归属在 buildPlan 解析
    datasetRel = meta.dataset.replace(/^\.\//u, '').split('\\').join('/');
    if (datasetRel === '' || datasetRel.startsWith('/') || /^[A-Za-z]:/u.test(datasetRel)) {
      errors.push('dataset 必须是相对路径（当前：' + datasetRel + '）');
      datasetRel = null;
    } else if (datasetRel.split('/').includes('..')) {
      errors.push('dataset 不允许包含 ..（越出根目录）：' + datasetRel);
      datasetRel = null;
    } else if (!datasetRel.toLowerCase().endsWith('.csv')) {
      errors.push('dataset 必须指向 .csv（当前：' + datasetRel + '）');
      datasetRel = null;
    }
  }
  const semanticsRefs = splitList(meta.semantics);
  const systemId = meta.systemId === undefined || meta.systemId === '' ? null : meta.systemId;
  if (body === '') errors.push('NL 正文为空（front-matter 之后必须有用例文本）');
  return {
    kind: 'case',
    path: relPath,
    name,
    description,
    tags,
    semanticsRefs,
    datasetRel,
    systemId,
    enabled: enabled !== false,
    nlText: body,
    localHash: hash16(text),
    errors,
  };
}

function buildSemanticEntry(relPath, text) {
  const errors = [];
  const parsed = parseFrontMatter(text, SEMANTIC_KEYS);
  const meta = parsed.meta;
  const body = parsed.body;
  errors.push(...parsed.errors);
  const name = (meta.name === undefined ? fileStem(relPath) : meta.name).trim();
  if (name === '') errors.push('语义 name 不能为空（front-matter 与文件名都为空）');
  if (name.length > MAX_SEMANTIC_NAME) errors.push('语义 name 超过 ' + MAX_SEMANTIC_NAME + ' 字符');
  const description = meta.description === undefined ? '' : meta.description;
  if (description.length > 2000) errors.push('语义 description 超过 2000 字符');
  const params = [];
  for (const item of splitList(meta.params)) {
    const index = item.indexOf('=');
    const paramName = (index === -1 ? item : item.slice(0, index)).trim();
    const defaultValue = index === -1 ? undefined : item.slice(index + 1).trim();
    if (!PARAM_KEY_PATTERN.test(paramName)) {
      errors.push('参数名不合法：' + paramName + '（只允许字母/数字/下划线，且不能以数字开头）');
      continue;
    }
    if (params.some((param) => param.name === paramName)) {
      errors.push('参数重复声明：' + paramName);
      continue;
    }
    if (defaultValue !== undefined && defaultValue.length > 8192) errors.push('参数默认值超过 8192 字符：' + paramName);
    const param = { name: paramName, description: '', required: defaultValue === undefined };
    if (defaultValue !== undefined) param.defaultValue = defaultValue;
    params.push(param);
  }
  if (params.length > MAX_SEMANTIC_PARAMS) errors.push('参数超过 ' + MAX_SEMANTIC_PARAMS + ' 个');
  if (body === '') errors.push('NL 正文为空（front-matter 之后必须有用例文本）');
  return {
    kind: 'semantic',
    path: relPath,
    name,
    description,
    params,
    nlText: body,
    localHash: hash16(text),
    errors,
  };
}

function buildDatasetEntry(relPath, text) {
  const parsed = parseCsv(text);
  return {
    kind: 'dataset',
    path: relPath,
    name: fileStem(relPath),
    columns: parsed.columns,
    rows: parsed.rows,
    localHash: hash16(text),
    errors: parsed.errors,
  };
}

/** 读取并解析全部受管文件；返回 entries（未做 diff）。 */
async function readEntries(root, meta) {
  const files = await collectManagedFiles(root, meta.dirs);
  const collections = { cases: [], semantics: [], datasets: [], errors: [], ignored: [] };
  if (files.length > MAX_FILES) {
    throw new UsageError('受管文件超过 ' + MAX_FILES + ' 个（实际 ' + files.length + '）；请拆分用例集或用例目录。');
  }
  for (const file of files) {
    if (!managedKindOf(file.kind, file.relInKind)) {
      collections.ignored.push(file.relPath);
      continue;
    }
    const info = await stat(file.absolute);
    if (info.size > MAX_FILE_BYTES) {
      collections.errors.push('单文件超过 200 KiB（' + info.size + ' 字节）：' + file.relPath);
      continue;
    }
    const text = await readFile(file.absolute, 'utf8');
    if (file.kind === 'cases') collections.cases.push(buildCaseEntry(file.relPath, text));
    else if (file.kind === 'semantics') collections.semantics.push(buildSemanticEntry(file.relPath, text));
    else collections.datasets.push(buildDatasetEntry(file.relPath, text));
  }
  return collections;
}

// ── 六态 diff ────────────────────────────────────────────────────────────────

function stateOf(plan, state) {
  return plan.filter((item) => item.state === state);
}

/** 远端读取（--offline 时返回 undefined，表示「未校验」）。 */
async function remoteOf(client, kind, id) {
  if (client === null || id === undefined) return undefined;
  try {
    if (kind === 'case') return await client.getCase(id);
    if (kind === 'semantic') return await client.getSemantic(id);
    return undefined;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

async function diffEntry(entry, baseline, client) {
  const base = { kind: entry.kind, path: entry.path, name: entry.name === undefined ? '' : entry.name, localHash: entry.localHash };
  if (baseline === undefined) return { ...base, state: 'added' };
  if (baseline.kind !== entry.kind) {
    return { ...base, state: 'invalid', reason: 'manifest 记录的类型是 ' + String(baseline.kind) + '，与文件类型不一致' };
  }
  const remote = await remoteOf(client, entry.kind, baseline.id);
  const supportsVersion = entry.kind === 'case' || entry.kind === 'semantic';
  if (baseline.localHash === entry.localHash) {
    if (remote === undefined) return { ...base, state: 'unchanged', id: baseline.id };
    if (remote === null) return { ...base, state: 'conflict', id: baseline.id, reason: 'remote-missing：远端对象已不存在' };
    if (supportsVersion && remote.version !== baseline.remoteVersion) {
      return { ...base, state: 'conflict', id: baseline.id, reason: 'remote-drift：远端已更新而本地未改' };
    }
    return { ...base, state: 'unchanged', id: baseline.id, remoteVersion: remote.version };
  }
  if (remote === undefined) return { ...base, state: 'updated', id: baseline.id };
  if (remote === null) return { ...base, state: 'conflict', id: baseline.id, reason: 'remote-missing：远端对象已不存在' };
  if (supportsVersion && remote.version !== baseline.remoteVersion) {
    return { ...base, state: 'conflict', id: baseline.id, reason: 'both-changed：本地与远端都改了' };
  }
  return { ...base, state: 'updated', id: baseline.id, remoteVersion: remote.version };
}

/**
 * 计算六态计划。判据（布局文档第 4 节为权威）：
 * - 本地有、manifest 无 → added；文件校验失败 → invalid
 * - 本地 hash = 基线 localHash → unchanged；否则 updated
 * - 在线且远端 version 不等于基线 remoteVersion：本地也变 → conflict(both-changed)；本地未变 → conflict(remote-drift)
 * - manifest 有、本地无 → deleted
 */
/** 解析用例 front-matter 的 dataset 引用：支持配置目录/中英文别名/唯一裸文件名 */
function resolveDatasetRef(datasets, ref) {
  const normalized = ref.replace(/^\.\//u, '').split('\\').join('/');
  const exact = datasets.find((dataset) => dataset.path === normalized);
  if (exact !== undefined) return exact.path;
  const segments = normalized.split('/');
  const base = segments[segments.length - 1];
  if (segments.length > 1) {
    for (const alias of DIR_ALIASES.datasets) {
      const matched = datasets.find((dataset) => dataset.path === alias + '/' + base);
      if (matched !== undefined) return matched.path;
    }
    return null;
  }
  // 只写文件名：唯一匹配才接受（避免多数据集歧义）
  const byName = datasets.filter((dataset) => dataset.path.slice(dataset.path.lastIndexOf('/') + 1) === base);
  return byName.length === 1 ? byName[0].path : null;
}

async function buildPlan(root, manifest, collections, client) {
  const plan = [];
  const byPath = new Map();
  const push = (item) => {
    plan.push(item);
    byPath.set(item.path, item);
  };
  const invalidEntry = (entry, reason) => ({
    state: 'invalid',
    kind: entry.kind,
    path: entry.path,
    name: entry.name === undefined ? '' : entry.name,
    reason,
  });

  // dataset 引用解析（目录名可配：中文默认目录/英文别名/唯一裸文件名都接受）
  const unresolvedDatasetRefs = new Map();
  for (const entry of collections.cases) {
    if (entry.datasetRel === null || entry.datasetRel === undefined || entry.errors.length > 0) continue;
    const resolved = resolveDatasetRef(collections.datasets, entry.datasetRel);
    if (resolved === null) unresolvedDatasetRefs.set(entry.path, entry.datasetRel);
    else entry.datasetRel = resolved;
  }

  for (const entry of collections.cases) {
    if (entry.errors.length > 0) {
      push(invalidEntry(entry, entry.errors.join('；')));
      continue;
    }
    if (!entry.enabled) {
      push({ state: 'unchanged', kind: 'case', path: entry.path, name: entry.name, note: 'disabled（enabled:false，跳过同步）' });
      continue;
    }
    push(await diffEntry(entry, manifest.files[entry.path], client));
  }
  for (const entry of collections.semantics) {
    if (entry.errors.length > 0) {
      push(invalidEntry(entry, entry.errors.join('；')));
      continue;
    }
    push(await diffEntry(entry, manifest.files[entry.path], client));
  }
  for (const entry of collections.datasets) {
    if (entry.errors.length > 0) {
      push(invalidEntry(entry, entry.errors.join('；')));
      continue;
    }
    push(await diffEntry(entry, manifest.files[entry.path], client));
  }
  for (const error of collections.errors) push({ state: 'invalid', kind: 'file', path: '', name: '', reason: error });

  for (const entry of Object.entries(manifest.files)) {
    const manifestPath = entry[0];
    const baseline = entry[1];
    if (byPath.has(manifestPath)) continue;
    plan.push({
      state: 'deleted',
      kind: baseline.kind === undefined ? 'case' : baseline.kind,
      path: manifestPath,
      name: baseline.name === undefined ? manifestPath : baseline.name,
      id: baseline.id,
      reason: '本地文件已删除（默认只报告；--prune 才删除远端）',
    });
  }

  // 数据集必须且只能被一个用例引用（API 的数据集归属用例）
  const datasetRefs = new Map();
  for (const entry of collections.cases) {
    if (entry.datasetRel === null || entry.errors.length > 0) continue;
    const owners = datasetRefs.get(entry.datasetRel);
    datasetRefs.set(entry.datasetRel, owners === undefined ? [entry.path] : [...owners, entry.path]);
  }
  for (const entry of collections.datasets) {
    const owners = datasetRefs.get(entry.path);
    const item = byPath.get(entry.path);
    if (item === undefined) continue;
    if (owners === undefined || owners.length === 0) {
      item.state = 'invalid';
      item.reason = '数据集没有被任何用例引用（在用例 front-matter 写 dataset: ' + entry.path + '）';
      continue;
    }
    if (owners.length > 1) {
      item.state = 'invalid';
      item.reason = '数据集被多个用例引用：' + owners.join('、') + '（API 数据集归属单个用例）';
      continue;
    }
    item.ownerPath = owners[0];
  }

  // 用例引用了不存在的 dataset 文件（或裸文件名无法唯一匹配）
  for (const entry of collections.cases) {
    if (entry.errors.length > 0) continue;
    const missingRef = unresolvedDatasetRefs.get(entry.path);
    if (missingRef === undefined) continue;
    const item = byPath.get(entry.path);
    if (item !== undefined) {
      item.state = 'invalid';
      item.reason = 'dataset 指向的文件不存在或无法唯一解析：' + missingRef;
    }
  }

  const summary = {};
  for (const state of STATES) summary[state] = stateOf(plan, state).length;
  return { plan, summary };
}

// ── apply ────────────────────────────────────────────────────────────────────

function nowIso() {
  return new Date().toISOString();
}

function manifestEntry(entry, id, remote) {
  const base = { kind: entry.kind, id, name: entry.name === undefined ? '' : entry.name, localHash: entry.localHash, syncedAt: nowIso() };
  if (entry.kind === 'case' || entry.kind === 'semantic') base.remoteVersion = remote === undefined || remote === null ? null : remote.version;
  if (entry.kind === 'dataset') {
    base.caseId = entry.caseId;
    base.rowsCount = entry.rows.length;
  }
  return base;
}

function tagsFor(meta, entry) {
  const extra = entry.tags === undefined ? [] : entry.tags;
  return unique([...(meta.defaultTags === undefined ? [] : meta.defaultTags), ...extra]).slice(0, 20);
}

async function createCase(client, meta, entry, nameOverride) {
  const payload = {
    name: nameOverride === undefined ? entry.name : nameOverride,
    description: entry.description,
    mode: 'steps',
    steps: [],
    tags: tagsFor(meta, entry),
    nl: { text: entry.nlText },
  };
  // 用例级 systemId 优先；缺省回落到 _meta.systemId（新格式字段）
  const systemId = entry.systemId !== null && entry.systemId !== undefined ? entry.systemId : meta.systemId;
  if (systemId !== null && systemId !== undefined) payload.systemId = systemId;
  return client.createCase(payload);
}

async function updateCase(client, meta, entry, baseline) {
  const current = await client.getCase(baseline.id);
  const patch = {};
  if (entry.name !== current.name) patch.name = entry.name;
  if (entry.description !== current.description) patch.description = entry.description;
  if (JSON.stringify(tagsFor(meta, entry)) !== JSON.stringify(current.tags)) patch.tags = tagsFor(meta, entry);
  if (Object.keys(patch).length > 0) await client.patchCase(baseline.id, patch, current.version);
  await client.putNl(baseline.id, entry.nlText);
  return client.getCase(baseline.id);
}

async function createSemantic(client, entry, nameOverride) {
  return client.createSemantic({
    name: nameOverride === undefined ? entry.name : nameOverride,
    description: entry.description,
    steps: [],
    params: entry.params,
    nl: { text: entry.nlText },
  });
}

/**
 * 语义更新只改「名称/描述 + NL 文本」。
 * 参数契约由 accept 从生成步骤派生，本工具不直接写 params（避免绕过影响面门禁）。
 */
async function updateSemantic(client, entry, baseline) {
  const current = await client.getSemantic(baseline.id);
  const patch = {};
  if (entry.name !== current.name) patch.name = entry.name;
  if (entry.description !== current.description) patch.description = entry.description;
  if (Object.keys(patch).length > 0) await client.patchSemantic(baseline.id, patch, current.version);
  await client.putSemanticNl(baseline.id, entry.nlText);
  return client.getSemantic(baseline.id);
}

async function upsertDataset(client, entry, baseline) {
  if (baseline !== undefined && typeof baseline.id === 'string') {
    await client.replaceDatasetRows(baseline.id, entry.rows);
    return { id: baseline.id, rowsCount: entry.rows.length };
  }
  const created = await client.createDataset(entry.caseId, { name: entry.name, source: 'csv', rows: entry.rows });
  return { id: created.id, rowsCount: created.rowsCount === undefined ? entry.rows.length : created.rowsCount };
}

async function queueGeneration(client, kind, id, report) {
  try {
    const generation =
      kind === 'case'
        ? await client.createGeneration(id, { generator: 'agent', hints: { source: 'workspace.mjs' } })
        : await client.createSemanticGeneration(id, { generator: 'agent', hints: { source: 'workspace.mjs' } });
    report.generations.push({ kind, id, generationId: generation.id, status: generation.status });
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      report.warnings.push({ kind, id, code: error.code, message: error.message });
      return;
    }
    throw error;
  }
}

/** 语义是否可被引用（与 API 门禁同口径：无步骤 = draft；nl 处于 draft/generating/invalid = 不可用） */
function semanticReady(listItem) {
  if (typeof listItem.stepsCount === 'number' && listItem.stepsCount === 0) return false;
  const status = listItem.nl === null || listItem.nl === undefined ? undefined : listItem.nl.status;
  return status !== 'draft' && status !== 'generating' && status !== 'invalid';
}

async function resolveSemantic(client, name) {
  const page = await client.listSemantics({ q: name, limit: 100 });
  const items = page === null || page === undefined || !Array.isArray(page.items) ? [] : page.items;
  return items.find((item) => item.name === name) || null;
}

async function applyPlan(context, plan) {
  const root = context.root;
  const meta = context.meta;
  const manifest = context.manifest;
  const client = context.client;
  const options = context.options;
  const report = {
    command: 'apply',
    root,
    apiBase: options.apiBase,
    dryRun: false,
    onConflict: options.onConflict,
    generate: options.generate,
    prune: options.prune,
    meta: { name: meta.name, format: meta.format, systemId: meta.systemId, dirs: meta.dirs },
    states: {},
    actions: [],
    conflicts: [],
    failures: [],
    warnings: [],
    generations: [],
    manifestPath: join(root, MANIFEST_NAME),
  };
  const entries = context.collections;
  const nextFiles = { ...manifest.files };
  const entryByPath = new Map();
  const caseIdByPath = new Map();
  for (const entry of entries.cases) entryByPath.set(entry.path, entry);
  for (const entry of entries.semantics) entryByPath.set(entry.path, entry);
  for (const entry of entries.datasets) entryByPath.set(entry.path, entry);

  const writeCase = async (item, mode) => {
    const entry = entryByPath.get(item.path);
    if (entry === undefined) throw new Error('内部错误：缺少本地条目 ' + item.path);
    const baseline = manifest.files[item.path];
    if (mode === 'create' || baseline === undefined) {
      const created = await createCase(client, meta, entry);
      nextFiles[item.path] = manifestEntry(entry, created.id, created);
      report.actions.push({ state: 'added', kind: 'case', path: item.path, id: created.id });
      return created;
    }
    if (mode === 'copy') {
      const created = await createCase(client, meta, entry, entry.name + '（本地副本）');
      nextFiles[item.path] = manifestEntry(entry, created.id, created);
      report.actions.push({ state: 'conflict', kind: 'case', path: item.path, id: created.id, policy: 'new' });
      return created;
    }
    const updated = await updateCase(client, meta, entry, baseline);
    nextFiles[item.path] = manifestEntry(entry, baseline.id, updated);
    report.actions.push({ state: 'updated', kind: 'case', path: item.path, id: baseline.id });
    return updated;
  };

  const writeSemantic = async (item, mode) => {
    const entry = entryByPath.get(item.path);
    if (entry === undefined) throw new Error('内部错误：缺少本地条目 ' + item.path);
    const baseline = manifest.files[item.path];
    if (mode === 'create' || baseline === undefined) {
      const created = await createSemantic(client, entry);
      nextFiles[item.path] = manifestEntry(entry, created.id, created);
      report.actions.push({ state: 'added', kind: 'semantic', path: item.path, id: created.id });
      return created;
    }
    if (mode === 'copy') {
      const created = await createSemantic(client, entry, entry.name + '（本地副本）');
      nextFiles[item.path] = manifestEntry(entry, created.id, created);
      report.actions.push({ state: 'conflict', kind: 'semantic', path: item.path, id: created.id, policy: 'new' });
      return created;
    }
    const updated = await updateSemantic(client, entry, baseline);
    nextFiles[item.path] = manifestEntry(entry, baseline.id, updated);
    report.actions.push({ state: 'updated', kind: 'semantic', path: item.path, id: baseline.id });
    return updated;
  };

  // 1) 语义先写（语义是生成任务的第一优先级；与 --generate 的顺序一致）
  for (const item of plan.filter((entry) => entry.kind === 'semantic')) {
    if (item.state === 'invalid') {
      report.failures.push({ path: item.path, reason: item.reason });
      continue;
    }
    if (item.state === 'unchanged') continue;
    if (item.state === 'deleted') {
      if (!options.prune) {
        report.conflicts.push({ path: item.path, kind: 'semantic', reason: 'deleted-without-prune', id: item.id });
        continue;
      }
      await client.deleteSemantic(item.id);
      delete nextFiles[item.path];
      report.actions.push({ state: 'deleted', kind: 'semantic', path: item.path, id: item.id });
      continue;
    }
    if (item.state === 'conflict') {
      if (options.onConflict === 'skip') {
        report.conflicts.push({ path: item.path, kind: 'semantic', reason: item.reason, id: item.id });
        continue;
      }
      await writeSemantic(item, options.onConflict === 'new' ? 'copy' : 'update');
      continue;
    }
    await writeSemantic(item, item.state === 'added' ? 'create' : 'update');
  }

  // 2) 用例（含数据集 upsert）
  for (const item of plan.filter((entry) => entry.kind === 'case')) {
    if (item.state === 'invalid') {
      report.failures.push({ path: item.path, reason: item.reason });
      continue;
    }
    if (item.state === 'unchanged') continue;
    if (item.state === 'deleted') {
      if (!options.prune) {
        report.conflicts.push({ path: item.path, kind: 'case', reason: 'deleted-without-prune', id: item.id });
        continue;
      }
      await client.deleteCase(item.id);
      delete nextFiles[item.path];
      report.actions.push({ state: 'deleted', kind: 'case', path: item.path, id: item.id });
      continue;
    }
    if (item.state === 'conflict' && options.onConflict === 'skip') {
      report.conflicts.push({ path: item.path, kind: 'case', reason: item.reason, id: item.id });
      continue;
    }
    const mode =
      item.state === 'added'
        ? 'create'
        : item.state === 'conflict'
          ? options.onConflict === 'new'
            ? 'copy'
            : 'update'
          : 'update';
    const remote = await writeCase(item, mode);
    caseIdByPath.set(item.path, remote.id);
  }

  // 2.5) 数据集独立同步：只改 CSV 也要生效（不必同时改用例文件）
  const itemByPath = new Map(plan.map((item) => [item.path, item]));
  for (const entry of entries.cases) {
    if (entry.datasetRel === null || entry.datasetRel === undefined) continue;
    const caseItem = itemByPath.get(entry.path);
    if (caseItem === undefined) continue;
    if (caseItem.state === 'invalid' || caseItem.state === 'deleted') continue;
    if (caseItem.state === 'conflict' && options.onConflict === 'skip') continue;
    const dataset = entryByPath.get(entry.datasetRel);
    if (dataset === undefined) continue;
    const datasetItem = itemByPath.get(dataset.path);
    if (datasetItem === undefined || datasetItem.state === 'deleted' || datasetItem.state === 'invalid') continue;
    const caseId = caseIdByPath.get(entry.path) ?? (nextFiles[entry.path] === undefined ? undefined : nextFiles[entry.path].id);
    if (typeof caseId !== 'string') continue;
    dataset.caseId = caseId;
    const datasetBaseline = manifest.files[dataset.path];
    // 数据集归属单个用例：新建/复制用例时必须给新用例建数据集（不能改旧用例的数据集）。
    const rebindDataset = datasetBaseline === undefined || datasetBaseline.caseId !== caseId;
    if (!rebindDataset && datasetBaseline.localHash === dataset.localHash) continue;
    const result = await upsertDataset(client, dataset, rebindDataset ? undefined : datasetBaseline);
    nextFiles[dataset.path] = manifestEntry(dataset, result.id, { version: datasetBaseline === undefined ? null : datasetBaseline.remoteVersion });
    report.actions.push({ state: rebindDataset ? 'added' : 'updated', kind: 'dataset', path: dataset.path, id: result.id });
  }

  for (const item of plan.filter((entry) => entry.state === 'invalid' && entry.kind === 'dataset')) {
    report.failures.push({ path: item.path, reason: item.reason });
  }

  // 3) 生成任务（只对本次 added/updated；semantic-first 先校验语义可用性）
  if (options.generate !== 'none') {
    if (options.generate === 'semantic-first') {
      for (const item of plan.filter((entry) => entry.kind === 'semantic' && (entry.state === 'added' || entry.state === 'updated'))) {
        const id = nextFiles[item.path] === undefined ? undefined : nextFiles[item.path].id;
        if (typeof id === 'string') await queueGeneration(client, 'semantic', id, report);
      }
    }
    for (const item of plan.filter((entry) => entry.kind === 'case' && (entry.state === 'added' || entry.state === 'updated'))) {
      const id = nextFiles[item.path] === undefined ? undefined : nextFiles[item.path].id;
      if (typeof id !== 'string') continue;
      const entry = entryByPath.get(item.path);
      if (options.generate === 'semantic-first' && entry !== undefined && entry.semanticsRefs.length > 0) {
        const blockers = [];
        for (const name of entry.semanticsRefs) {
          const found = await resolveSemantic(client, name);
          if (found === null) blockers.push(name + '（不存在）');
          else if (!semanticReady(found)) blockers.push(name + '（未 accept）');
        }
        if (blockers.length > 0) {
          report.warnings.push({ path: item.path, code: 'SEMANTIC_NOT_READY', message: '跳过生成任务：' + blockers.join('、') });
          continue;
        }
      }
      await queueGeneration(client, 'case', id, report);
    }
  }

  // 4) 数据集删除（仅 --prune）
  for (const item of plan.filter((entry) => entry.kind === 'dataset' && entry.state === 'deleted')) {
    if (!options.prune) {
      report.conflicts.push({ path: item.path, kind: 'dataset', reason: 'deleted-without-prune', id: item.id });
      continue;
    }
    await client.deleteDataset(item.id);
    delete nextFiles[item.path];
    report.actions.push({ state: 'deleted', kind: 'dataset', path: item.path, id: item.id });
  }

  report.states = {};
  for (const state of STATES) report.states[state] = plan.filter((entry) => entry.state === state).length;

  const next = { schemaVersion: SCHEMA_VERSION, root, apiBase: options.apiBase, updatedAt: nowIso(), files: nextFiles };
  // JSON.stringify 不会产生 BOM；刻意不手工拼字符串（避免 BOM 与换行漂移）。
  await writeFile(join(root, MANIFEST_NAME), JSON.stringify(next, null, 2) + '\n', 'utf8');
  return report;
}

// ── init ────────────────────────────────────────────────────────────────────

async function runInit(options) {
  const root = await resolveRoot(options.root, { create: true });
  const metaPath = join(root, META_NAME);
  if (existsSync(metaPath) && !options.force) {
    throw new UsageError(META_NAME + ' 已存在：' + metaPath + '（确需重建请加 --force）');
  }
  const dirs = { ...DEFAULT_DIRS };
  for (const kind of DIR_KEYS) await mkdir(join(root, dirs[kind]), { recursive: true });
  const now = nowIso();
  const meta = {
    format: FORMAT_ID,
    name: basename(root),
    description: '本地用例集（workspace.mjs 维护；约定见 references/workspace-layout.md）',
    baseUrl: options.apiBase === null ? 'http://127.0.0.1:8787' : options.apiBase,
    dirs,
    defaultTags: ['@workspace'],
    createdAt: now,
    updatedAt: now,
  };
  // 无 BOM：JSON.stringify + 换行，UTF-8 写盘（Windows 记事本默认也不写 BOM）。
  await writeFile(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
  return {
    command: 'init',
    root,
    metaPath,
    apiBase: options.apiBase,
    format: FORMAT_ID,
    dirs,
    created: [dirs.cases, dirs.semantics, dirs.datasets],
  };
}

// ── 参数与输出 ──────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const options = {
    command: null,
    root: process.env.PW_CASE_ROOT === undefined ? null : process.env.PW_CASE_ROOT,
    // null = 未显式指定：优先环境变量，其次 _meta.apiBase，最后默认 8787（见 main）
    apiBase: process.env.PW_API_BASE === undefined ? null : process.env.PW_API_BASE,
    onConflict: 'skip',
    generate: 'none',
    prune: false,
    dryRun: false,
    offline: false,
    force: false,
    json: false,
  };
  const positional = [];
  for (const arg of argv) {
    if (arg === '--json') options.json = true;
    else if (arg === '--prune') options.prune = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--offline') options.offline = true;
    else if (arg === '--force') options.force = true;
    else if (arg.startsWith('--root=')) options.root = arg.slice('--root='.length);
    else if (arg.startsWith('--api-base=')) options.apiBase = arg.slice('--api-base='.length);
    else if (arg.startsWith('--on-conflict=')) options.onConflict = arg.slice('--on-conflict='.length);
    else if (arg.startsWith('--generate=')) options.generate = arg.slice('--generate='.length);
    else if (arg === '--help' || arg === '-h') {
      console.log(helpText());
      process.exit(0);
    } else if (arg.startsWith('--')) {
      throw new UsageError('未知参数：' + arg);
    } else positional.push(arg);
  }
  if (positional.length > 0) options.command = positional[0];
  if (options.command !== 'init' && options.command !== 'scan' && options.command !== 'apply') {
    throw new UsageError('子命令只支持 init|scan|apply（收到：' + String(options.command) + '）');
  }
  if (options.onConflict !== 'skip' && options.onConflict !== 'overwrite' && options.onConflict !== 'new') {
    throw new UsageError('--on-conflict 只支持 skip|overwrite|new（收到：' + options.onConflict + '）');
  }
  if (options.generate !== 'none' && options.generate !== 'semantic-first' && options.generate !== 'all') {
    throw new UsageError('--generate 只支持 none|semantic-first|all（收到：' + options.generate + '）');
  }
  return options;
}

function helpText() {
  return [
    '用法：node workspace.mjs <init|scan|apply> --root=<目录> [选项]',
    '',
    '  init   创建 _meta.json（format=' + FORMAT_ID + '）与默认中文目录 用例/ 语义/ 数据集/（--force 可重建 _meta.json）',
    '  scan   只读：输出六态计划（added/updated/unchanged/conflict/deleted/invalid）',
    '  apply  同步到框架 API（默认冲突 skip；--dry-run 只看计划）',
    '',
    '选项：',
    '  --root=<目录>            用例集根目录（必须在桌面或临时目录之下）',
    '  --api-base=<URL>         框架地址（默认 $PW_API_BASE 或 _meta.baseUrl 或 http://127.0.0.1:8787）',
    '                          目录名在 _meta.json 的 dirs 配置（默认中文，英文别名始终接受）',
    '  --offline                scan 不校验远端（conflict 只看本地基线）',
    '  --on-conflict=skip|overwrite|new   冲突策略（默认 skip）',
    '  --generate=none|semantic-first|all 本次新增/更新后是否建 NL 生成任务（默认 none）',
    '  --prune                  删除「本地已删除」对应的远端对象（默认只报告）',
    '  --dry-run                不写远端、不写 .pw-sync.json',
    '  --json                   机器可读输出',
  ].join('\n');
}

function printScan(report) {
  console.log('pw-auto-test workspace · scan · root=' + report.root);
  if (report.offline) console.log('（--offline：未校验远端，conflict 仅按本地基线判断）');
  if (report.meta !== undefined) {
    const dirs = report.meta.dirs;
    console.log('格式：' + report.meta.format + '；目录：用例=' + dirs.cases + '/ 语义=' + dirs.semantics + '/ 数据集=' + dirs.datasets + '/');
  }
  console.log('状态\t类型\t路径\t名称 / 原因');
  for (const item of report.plan) {
    const detail = item.reason === undefined ? (item.note === undefined ? item.name : item.note) : item.reason;
    console.log(item.state + '\t' + item.kind + '\t' + item.path + '\t' + detail);
  }
  const s = report.states;
  console.log('汇总：added=' + s.added + ' updated=' + s.updated + ' unchanged=' + s.unchanged + ' conflict=' + s.conflict + ' deleted=' + s.deleted + ' invalid=' + s.invalid);
  if (report.ignored.length > 0) console.log('忽略（不符合命名约定）：' + report.ignored.join('、'));
}

function printApply(report) {
  console.log('pw-auto-test workspace · apply · root=' + report.root + (report.dryRun ? '（--dry-run：未写远端/未写 manifest）' : ''));
  if (report.meta !== undefined) {
    const dirs = report.meta.dirs;
    console.log('格式：' + report.meta.format + '；目录：用例=' + dirs.cases + '/ 语义=' + dirs.semantics + '/ 数据集=' + dirs.datasets + '/');
  }
  for (const action of report.actions) {
    console.log('✓ ' + action.state + '\t' + action.kind + '\t' + action.path + (action.id === undefined ? '' : '\t' + action.id));
  }
  for (const conflict of report.conflicts) {
    console.log('! conflict\t' + conflict.kind + '\t' + conflict.path + '\t' + (conflict.reason === undefined ? '' : conflict.reason));
  }
  for (const failure of report.failures) console.log('✗ failed\t' + failure.path + '\t' + failure.reason);
  for (const generation of report.generations) {
    console.log('· generation\t' + generation.kind + '\t' + generation.id + '\t' + generation.generationId + '\t' + generation.status);
  }
  for (const warning of report.warnings) {
    console.log('· warning\t' + (warning.path === undefined ? warning.id : warning.path) + '\t' + (warning.code === undefined ? '' : warning.code) + ' ' + warning.message);
  }
  const s = report.states;
  console.log(
    '汇总：added=' + s.added + ' updated=' + s.updated + ' unchanged=' + s.unchanged + ' conflict=' + s.conflict +
      ' deleted=' + s.deleted + ' invalid=' + s.invalid + '；写入 ' + report.actions.length + ' 项，冲突 ' + report.conflicts.length + '，失败 ' + report.failures.length,
  );
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(helpText());
    process.exitCode = 2;
    return;
  }

  try {
    if (options.command === 'init') {
      const report = await runInit(options);
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log('已初始化：' + report.root);
        for (const dir of report.created) console.log('  ' + dir + '/');
        console.log('  ' + META_NAME + '（无 BOM）');
      }
      return;
    }

    const root = await resolveRoot(options.root);
    const meta = await readMeta(root);
    options.apiBase = options.apiBase === null ? (meta.apiBase === null ? 'http://127.0.0.1:8787' : meta.apiBase) : options.apiBase;
    const loaded = await readManifest(root);
    if (loaded.hadBom) console.error('提示：' + MANIFEST_NAME + ' 带 BOM（旧文件）；下次 apply 会写成无 BOM。');
    const collections = await readEntries(root, meta);

    if (options.command === 'scan') {
      const client = options.offline ? null : new PwAutoApi({ baseUrl: options.apiBase, timeoutMs: 20_000 });
      const result = await buildPlan(root, loaded.manifest, collections, client);
      const report = {
        command: 'scan',
        root,
        apiBase: options.apiBase,
        offline: options.offline,
        meta: { name: meta.name, format: meta.format, systemId: meta.systemId, dirs: meta.dirs },
        states: result.summary,
        plan: result.plan,
        ignored: collections.ignored,
      };
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else printScan(report);
      return;
    }

    const client = new PwAutoApi({ baseUrl: options.apiBase, timeoutMs: 20_000 });
    const result = await buildPlan(root, loaded.manifest, collections, client);
    if (options.dryRun) {
      const report = {
        command: 'apply',
        root,
        apiBase: options.apiBase,
        dryRun: true,
        onConflict: options.onConflict,
        generate: options.generate,
        prune: options.prune,
        meta: { name: meta.name, format: meta.format, systemId: meta.systemId, dirs: meta.dirs },
        states: result.summary,
        actions: result.plan
          .filter((item) => item.state !== 'unchanged')
          .map((item) => ({
            state: item.state,
            kind: item.kind,
            path: item.path,
            policy: item.state === 'conflict' ? options.onConflict : undefined,
          })),
        conflicts: [],
        failures: [],
        warnings: [],
        generations: [],
      };
      if (options.json) console.log(JSON.stringify(report, null, 2));
      else printApply(report);
      return;
    }

    const report = await applyPlan({ root, meta, manifest: loaded.manifest, client, options, collections }, result.plan);
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else printApply(report);
    if (report.conflicts.length > 0 || report.failures.length > 0) process.exitCode = 1;
  } catch (error) {
    if (error instanceof UsageError) {
      console.error('参数/结构错误：' + error.message);
      process.exitCode = 2;
      return;
    }
    if (error instanceof ApiError) {
      console.error('API 调用失败：HTTP ' + error.status + ' ' + error.code + ' — ' + error.message);
      if (error.status === 0) console.error('（提示：scan 可加 --offline 跳过远端校验；apply 需要框架 API 可达。）');
      process.exitCode = 1;
      return;
    }
    console.error('未预期错误：' + (error instanceof Error ? String(error.stack === undefined ? error.message : error.stack) : String(error)));
    process.exitCode = 1;
  }
}

await main();
