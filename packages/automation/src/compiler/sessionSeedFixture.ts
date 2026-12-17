/**
 * v5：框架自带的「sessionStorage 侧路种子 fixture」——由 specCompiler 内联进生成的业务规格文件。
 *
 * 设计要点（docs/SESSION_STORAGE_AUTH_CONTRACT.md §4.2 / 设计 §4.4）：
 * - `test.extend + { auto: true }` 注入，业务 steps 零改动；
 * - spec 里**只出现 sidecar 绝对路径**，token/值只在运行时 `fs.readFileSync` 读出（spec 会被产物索引）；
 * - 对每个 origin 调一次 `context.addInitScript(...)`：脚本内首行 `if (location.origin !== target) return;`
 *   做 origin 守卫（不把 token 写进第三方 origin / iframe），`sessionStorage.setItem` 包在 try/catch 里；
 * - 种子不可读 / 不是合法 JSON：`console.warn('AUTH_SESSION_SEED_INVALID：…')` 后继续 `await use()`，
 *   不让用例因基础设施抖动而假失败（契约 §9-D8）；
 * - 与证据包 fixture **合并为同一次** `pwAutoBaseTest.extend({...})`（两个 auto fixture 分开 extend 会互相覆盖）。
 *
 * 为什么内联而不是 import 框架模块：与 evidenceFixture 同理——生成规格在 <workspace>/specs 下，
 * 工作区可能在仓库外，只保证能解析 @playwright/test。
 */

import { SESSION_SEED_LIMITS } from '@pw-auto/contracts';
import { jsonLiteral } from './expressions.ts';
import { EVIDENCE_FIXTURE_BLOCK_LINES } from './evidenceFixture.ts';

/** 注入的 fixture 名（与 spec 顶部发射的成员键一致） */
export const SESSION_SEED_FIXTURE_NAME = '_pwAutoAuthSeed';

/** 成员块前的一行说明（框架生成） */
export const SESSION_SEED_FIXTURE_COMMENT =
  '// v5 sessionStorage 侧路种子（框架生成，auto: true）：spec 只写路径，运行时读文件后按 origin 注入。';

/** 成员块模板（`__SEED_FILE_NAME__` 由 sidecar 文件名 JSON 字面量替换：C10 禁止文案/日志出现绝对路径） */
const MEMBER_TEMPLATE_SOURCE: readonly string[] = [
  '  _pwAutoAuthSeed: [',
  '    async ({ context }, use) => {',
  '      let seed = null;',
  '      try {',
  '        seed = JSON.parse(fs.readFileSync(_pwAutoAuthSeedPath, \'utf8\'));',
  '      } catch (error) {',
  // t4-F7：与契约 C10 一致——console.warn 只出现文件名（编译期取 basename），绝不出现绝对路径
  // （Playwright stdout/日志会进运行产物；_pwAutoAuthSeedPath 仅用于 fs.readFileSync）。
  "        console.warn('AUTH_SESSION_SEED_INVALID：侧路种子不可读或不是合法 JSON（' + __SEED_FILE_NAME__ + '）；按无种子继续');",
  '      }',
  '      const origins = seed !== null && Array.isArray(seed.origins) ? seed.origins : [];',
  '      for (const origin of origins) {',
  "        if (origin === null || typeof origin !== 'object') continue;",
  '        const items = Array.isArray(origin.items) ? origin.items : [];',
  '        await context.addInitScript(({ target, entries }) => {',
  '          try {',
  '            if (location.origin !== target) return;',
  '            for (const entry of entries) sessionStorage.setItem(entry.name, entry.value);',
  '          } catch {}',
  '        }, { target: String(origin.origin), entries: items });',
  '      }',
  '      await use();',
  '    },',
  '    { auto: true },',
  '  ],',
];

/** 成员块行数（不含 extend 包装 / 路径常量） */
export const SESSION_SEED_FIXTURE_MEMBER_LINES = MEMBER_TEMPLATE_SOURCE.length;

/** 成员块（`_pwAutoAuthSeed: [ ... { auto: true } ],`），由 specCompiler 塞进同一次 extend */
export function buildSessionSeedFixtureMemberLines(input: { sessionStoragePath: string }): string[] {
  // 路径只作为常量定义一次（见 preamble）；成员块里最多出现文件名（warning 文案），不出现绝对路径。
  const seedFileName = jsonLiteral(seedFileNameOf(input.sessionStoragePath));
  return MEMBER_TEMPLATE_SOURCE.map((line) => line.split('__SEED_FILE_NAME__').join(seedFileName));
}

/** 取文件名（兼容 / 与 \\ 分隔；仅取基名——绝不把目录带进生成代码文案） */
function seedFileNameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const last = normalized.slice(normalized.lastIndexOf('/') + 1);
  return last === '' ? filePath : last;
}

/** 前缀块：`const _pwAutoAuthSeedPath = "<sidecar 绝对路径>";` + 说明注释 */
export function buildSessionSeedFixturePreambleLines(input: { sessionStoragePath: string }): string[] {
  return ['const _pwAutoAuthSeedPath = ' + jsonLiteral(input.sessionStoragePath) + ';', SESSION_SEED_FIXTURE_COMMENT];
}

/** 前缀块行数 */
export const SESSION_SEED_FIXTURE_PREAMBLE_HEADER_LINES = 2;

/**
 * 独立的 seed fixture 整块（前缀 + `const test = pwAutoBaseTest.extend({` + 成员块 + `});`）。
 * 仅用于单独注入场景与单测；与证据包同时存在时由 specCompiler 合并到同一次 extend。
 */
export function buildSessionSeedFixtureLines(input: { sessionStoragePath: string }): string[] {
  return [
    ...buildSessionSeedFixturePreambleLines(input),
    'const test = pwAutoBaseTest.extend({',
    ...buildSessionSeedFixtureMemberLines(input),
    '});',
  ];
}

/** 独立 seed fixture 整块行数（`buildSessionSeedFixtureLines` 的长度） */
export const SESSION_SEED_FIXTURE_BLOCK_LINES = SESSION_SEED_FIXTURE_PREAMBLE_HEADER_LINES + 2 + SESSION_SEED_FIXTURE_MEMBER_LINES;

/**
 * 仅 seed（无证据包）时相对「无 fixture 规格」多出的行数：
 * import 1 → 2 行（+1）+ 整块 + 块后空行（+1）。
 */
export const SESSION_SEED_FIXTURE_PREAMBLE_LINES = SESSION_SEED_FIXTURE_BLOCK_LINES + 2;

/**
 * 业务 spec 顶部 fixture preamble 相对「无 fixture 规格」多出的行数（`specLineOffset` 的唯一来源）。
 *
 * 四种组合：
 * - 无 / 无 → 0
 * - 仅证据 → import 1→3（+2）+ 证据块 + 空行（+1）= EVIDENCE_FIXTURE_PREAMBLE_LINES
 * - 仅种子 → import 1→2（+1）+ 种子块 + 空行（+1）= SESSION_SEED_FIXTURE_PREAMBLE_LINES
 * - 两者 → import 1→3（+2）+ 证据前缀 + 种子前缀 + **一次** extend（成员块两份）+ 空行（+1）
 *          = EVIDENCE_FIXTURE_BLOCK_LINES + SESSION_SEED_FIXTURE_BLOCK_LINES + 1
 *          （两个整块各含一次 extend 包装：开/闭两行只保留一份 → 减去 2；再加 import +2 与空行 +1）
 */
export function fixturePreambleLines(input: { evidence: boolean; seed: boolean }): number {
  if (!input.evidence && !input.seed) return 0;
  if (input.evidence && !input.seed) return EVIDENCE_FIXTURE_BLOCK_LINES + 3;
  if (!input.evidence && input.seed) return SESSION_SEED_FIXTURE_PREAMBLE_LINES;
  return EVIDENCE_FIXTURE_BLOCK_LINES + SESSION_SEED_FIXTURE_BLOCK_LINES + 1;
}

/**
 * setup 采集段（框架生成的代码，紧跟「保存登录态」step 之后、同一 test 体内）。
 *
 * 规则（契约 §2.5）：
 * - 只采 `context.pages()` 里当前仍打开、非 about:blank、协议为 http/https 的 page；
 * - `allowedDomains`（= system.domains）非空时按 host 过滤：条目带端口要求精确相等，不带端口允许 strip 端口后相等
 *   （与 contracts 的 matchesSystemDomain 同口径；IPv6 字面量不在覆盖内，需显式 systemId）；
 * - 同一 origin 只取首个 items 非空的 page；items 为空不贡献 origin；读取抛错 try/catch 跳过；
 * - 全空也落盘 `origins: []`（区分「采集过但为空」与「没采集过」）；文件 0600、source 恒 'setup'。
 * - **写读一致（t11，ETMS 真实验收暴露的 blocker）**：落盘前按 `SESSION_SEED_LIMITS` 裁剪——
 *   超长 name/value 的 item 丢弃并计数、每 origin items 截到 200、origins 截到 50、
 *   序列化后总字节超 1 MiB 时从尾部逐项/逐 origin 回退（二分找每条 origin 最多可保留的 items 数）。
 *   这样采集段写出的文件**一定**能被 `readSessionSeed` 读回；丢弃计数经 `console.warn` 输出（只含文件名）。
 *
 * 返回的行**不含**最外层缩进（调用方按 test 体内的 6 空格缩进 push）。
 */
export function buildSetupSessionStorageCollectionLines(input: {
  sessionStoragePath: string;
  allowedDomains?: readonly string[];
}): string[] {
  const allowedHosts = (input.allowedDomains ?? [])
    .map((domain) => domain.trim().toLowerCase())
    .filter((domain) => domain !== '');
  const pathLiteral = jsonLiteral(input.sessionStoragePath);
  const seedFileNameLiteral = jsonLiteral(seedFileNameOf(input.sessionStoragePath));
  const limitsLiteral = JSON.stringify({
    maxBytes: SESSION_SEED_LIMITS.maxBytes,
    maxOrigins: SESSION_SEED_LIMITS.maxOrigins,
    maxItemsPerOrigin: SESSION_SEED_LIMITS.maxItemsPerOrigin,
    maxNameLength: SESSION_SEED_LIMITS.maxNameLength,
    maxValueLength: SESSION_SEED_LIMITS.maxValueLength,
  });
  return [
    "await setup.step('采集 sessionStorage 侧路种子', async () => {",
    '  const allowedHosts = ' + JSON.stringify(allowedHosts) + ';',
    '  const seedLimits = ' + limitsLiteral + ';',
    '  const collected = [];',
    '  let droppedItems = 0;',
    '  let droppedOrigins = 0;',
    '  for (const page of context.pages()) {',
    '    if (page.isClosed()) continue;',
    '    const url = page.url();',
    "    if (url === '' || url === 'about:blank') continue;",
    "    let origin = '';",
    "    let host = '';",
    '    try {',
    '      const parsed = new URL(url);',
    "      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;",
    '      origin = parsed.origin;',
    '      host = parsed.host.toLowerCase();',
    '    } catch { continue; }',
    '    const hostAllowed = allowedHosts.length === 0 || allowedHosts.some((target) =>',
    "      target === host || (!target.includes(':') && target === host.replace(/:\\d+$/, '')));",
    '    if (!hostAllowed) continue;',
    '    if (collected.some((entry) => entry.origin === origin)) continue;',
    '    try {',
    '      const items = await page.sessionStorage.items();',
    '      const kept = [];',
    '      for (const item of items) {',
    "        const nameOk = typeof item.name === 'string' && item.name.length > 0 && item.name.length <= seedLimits.maxNameLength;",
    "        const valueOk = typeof item.value === 'string' && item.value.length <= seedLimits.maxValueLength;",
    '        if (!nameOk || !valueOk || kept.length >= seedLimits.maxItemsPerOrigin) { droppedItems += 1; continue; }',
    '        kept.push({ name: item.name, value: item.value });',
    '      }',
    '      if (kept.length === 0) continue;',
    '      collected.push({ origin, items: kept });',
    '    } catch {}',
    '  }',
    '  collected.sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0));',
    '  if (collected.length > seedLimits.maxOrigins) {',
    '    droppedOrigins += collected.length - seedLimits.maxOrigins;',
    '    collected.length = seedLimits.maxOrigins;',
    '  }',
    '  const seed = {',
    "    format: 'pw-auto-session-storage/1',",
    '    capturedAt: new Date().toISOString(),',
    "    source: 'setup',",
    '    origins: [],',
    '  };',
    "  const seedText = () => JSON.stringify(seed, null, 2) + '\\n';",
    "  const seedBytes = () => Buffer.byteLength(seedText(), 'utf8');",
    '  for (const entry of collected) {',
    '    seed.origins.push(entry);',
    '    if (seedBytes() <= seedLimits.maxBytes) continue;',
    '    const allItems = entry.items;',
    '    let low = 0;',
    '    let high = allItems.length;',
    '    while (low < high) {',
    '      const mid = Math.ceil((low + high) / 2);',
    '      entry.items = allItems.slice(0, mid);',
    '      if (seedBytes() <= seedLimits.maxBytes) low = mid; else high = mid - 1;',
    '    }',
    '    entry.items = allItems.slice(0, low);',
    '    droppedItems += allItems.length - low;',
    '    if (low === 0) { seed.origins.pop(); droppedOrigins += 1; }',
    '  }',
    '  if (droppedItems > 0 || droppedOrigins > 0) {',
    "    console.warn('sessionStorage 侧路种子采集：已按上限裁剪（丢弃超限 items ' + droppedItems + ' 项、origins ' + droppedOrigins + ' 个；文件：' + " +
      seedFileNameLiteral +
      " + '）');",
    '  }',
    '  fs.writeFileSync(' + pathLiteral + ", seedText(), { encoding: 'utf8', mode: 0o600 });",
    '});',
  ];
}

/** setup 采集段的行数（常量，供单测/审阅核对） */
export const SETUP_SESSION_COLLECTION_LINES = buildSetupSessionStorageCollectionLines({ sessionStoragePath: '/x' }).length;
