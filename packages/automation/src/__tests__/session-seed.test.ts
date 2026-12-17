/**
 * v5：sessionStorage 侧路种子（sidecar）读写/校验/上限/路径派生单测。
 * 对应 docs/SESSION_STORAGE_AUTH_CONTRACT.md §6.2 `session-seed.test.ts`。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  SESSION_SEED_FORMAT,
  SESSION_SEED_LIMITS,
  SESSION_SEED_SUFFIX,
  buildSessionSeedFromOrigins,
  emptySessionSeed,
  normalizeSeedOrigin,
  readSessionSeed,
  readSessionSeedSync,
  removeSessionSeed,
  sessionSeedMetaOf,
  sessionSeedOriginsInDomains,
  sessionSeedPathFor,
  writeSessionSeed,
  writeSessionSeedSync,
} from '../index.ts';
import type { SessionStorageSeed } from '../index.ts';
import { removeDirWithRetry } from './helpers/fs-cleanup.ts';

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeDirWithRetry(dir);
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'pw-session-seed-'));
  dirs.push(dir);
  return dir;
}

function sampleSeed(overrides: Partial<SessionStorageSeed> = {}): SessionStorageSeed {
  return {
    format: SESSION_SEED_FORMAT,
    capturedAt: '2026-12-16T04:00:00.000Z',
    source: 'setup',
    origins: [{ origin: 'http://172.31.240.153:8012', items: [{ name: 'token', value: 'tok-1' }] }],
    ...overrides,
  };
}

describe('sessionSeedPathFor · 路径派生（契约 §2.1）', () => {
  it('四种输入按表格派生：.json（含大小写）/无后缀', () => {
    const base = path.resolve('/data');
    expect(sessionSeedPathFor(path.join(base, 'auth-profiles', 'setup-sys_abc.json'))).toBe(
      path.join(base, 'auth-profiles', 'setup-sys_abc.session.json'),
    );
    expect(sessionSeedPathFor(path.join(base, 'auth-profiles', 'authprof_x.json'))).toBe(
      path.join(base, 'auth-profiles', 'authprof_x.session.json'),
    );
    expect(sessionSeedPathFor(path.join(base, 'tmp', 'state.JSON'))).toBe(path.join(base, 'tmp', 'state.session.json'));
    expect(sessionSeedPathFor(path.join(base, 'tmp', 'state'))).toBe(path.join(base, 'tmp', 'state.session.json'));
    expect(sessionSeedPathFor(path.join(base, 'x', 'a.json.json'))).toBe(path.join(base, 'x', 'a.json.session.json'));
    expect(SESSION_SEED_SUFFIX).toBe('.session.json');
  });

  it('相对路径 → VALIDATION_FAILED（文案含“存档路径必须是绝对路径”）', () => {
    expect(() => sessionSeedPathFor('rel/state.json')).toThrowError(/存档路径必须是绝对路径/);
    let code = '';
    try {
      sessionSeedPathFor('rel/state.json');
    } catch (error) {
      code = (error as { code?: string }).code ?? '';
    }
    expect(code).toBe('VALIDATION_FAILED');
  });
});

describe('normalizeSeedOrigin', () => {
  it('可归一为 http/https 源；非法/非 http(s) 返回 null', () => {
    expect(normalizeSeedOrigin('http://A.example.com:8080/path?q=1')).toBe('http://a.example.com:8080');
    expect(normalizeSeedOrigin('https://a.example.com:443/')).toBe('https://a.example.com');
    expect(normalizeSeedOrigin('http://a.example.com:80')).toBe('http://a.example.com');
    expect(normalizeSeedOrigin('ftp://a.example.com')).toBeNull();
    expect(normalizeSeedOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeSeedOrigin('about:blank')).toBeNull();
    expect(normalizeSeedOrigin('')).toBeNull();
  });
});

describe('buildSessionSeedFromOrigins · 归一 / 去重 / 排序 / 裁剪', () => {
  it('按 origin 归一 + 字典序升序 + 同 origin 合并；items 保持枚举顺序', () => {
    const built = buildSessionSeedFromOrigins({
      source: 'cdp',
      capturedAt: '2026-12-16T04:00:00.000Z',
      origins: [
        { origin: 'http://b.example.com:80/x', items: [{ name: 'b1', value: '1' }] },
        { origin: 'http://a.example.com', items: [{ name: 'a1', value: '1' }, { name: 'a2', value: '2' }] },
        { origin: 'http://b.example.com', items: [{ name: 'b2', value: '2' }] },
        { origin: 'ftp://bad.example.com', items: [{ name: 'x', value: 'y' }] },
      ],
    });
    expect(built.seed.source).toBe('cdp');
    expect(built.seed.origins.map((entry) => entry.origin)).toEqual(['http://a.example.com', 'http://b.example.com']);
    expect(built.seed.origins[0]?.items.map((item) => item.name)).toEqual(['a1', 'a2']);
    expect(built.seed.origins[1]?.items.map((item) => item.name)).toEqual(['b1', 'b2']);
    expect(built.warnings.some((line) => line.startsWith('AUTH_SESSION_SEED_INVALID：'))).toBe(true);
  });

  it('origins 超过 50 条：只保留前 50 个并计 warning', () => {
    const origins = Array.from({ length: 60 }, (_, index) => ({
      origin: 'http://h' + String(index).padStart(2, '0') + '.example.com',
      items: [{ name: 'k', value: 'v' }],
    }));
    const built = buildSessionSeedFromOrigins({ source: 'setup', origins });
    expect(built.seed.origins).toHaveLength(SESSION_SEED_LIMITS.maxOrigins);
    expect(built.warnings.length).toBeGreaterThan(0);
    expect(built.warnings.join('\n')).toContain('AUTH_SESSION_SEED_INVALID');
  });

  it('单 origin items 超过 200：只保留前 200 条', () => {
    const items = Array.from({ length: 205 }, (_, index) => ({ name: 'k' + String(index), value: 'v' + String(index) }));
    const built = buildSessionSeedFromOrigins({ source: 'setup', origins: [{ origin: 'http://a.example.com', items }] });
    expect(built.seed.origins[0]?.items).toHaveLength(SESSION_SEED_LIMITS.maxItemsPerOrigin);
    expect(built.seed.origins[0]?.items[0]).toEqual({ name: 'k0', value: 'v0' });
    expect(built.warnings.join('\n')).toContain('AUTH_SESSION_SEED_INVALID');
  });

  it('name 超 256 / 空 name / value 超 65536 被丢弃并计 warning（warning 不回显值或 name）', () => {
    const secret = ['SECRET','VALUE','9c31'].join('-');
    const longName = 'n'.repeat(SESSION_SEED_LIMITS.maxNameLength + 1);
    const built = buildSessionSeedFromOrigins({
      source: 'upload',
      origins: [
        {
          origin: 'http://a.example.com',
          items: [
            { name: longName, value: secret },
            { name: 'ok', value: secret },
            { name: '', value: 'v' },
            { name: 'big', value: 'x'.repeat(SESSION_SEED_LIMITS.maxValueLength + 1) },
          ],
        },
      ],
    });
    expect(built.seed.origins[0]?.items).toEqual([{ name: 'ok', value: secret }]);
    const joined = built.warnings.join('\n');
    expect(joined).toContain('AUTH_SESSION_SEED_INVALID');
    expect(joined).not.toContain(secret);
    expect(joined).not.toContain(longName);
  });

  it('字节上限 1 MiB：超大输入被裁剪到上限内（不抛）', () => {
    // 每个 origin 5 项 × 8000 字符 ≈ 40 KiB；40 个 origin ≈ 1.6 MiB
    const origins = Array.from({ length: 40 }, (_, index) => ({
      origin: 'http://h' + String(index).padStart(2, '0') + '.example.com',
      items: Array.from({ length: 5 }, (_, itemIndex) => ({ name: 'k' + String(itemIndex), value: 'v'.repeat(8000) })),
    }));
    const built = buildSessionSeedFromOrigins({ source: 'setup', origins });
    expect(Buffer.byteLength(JSON.stringify(built.seed), 'utf8')).toBeLessThanOrEqual(SESSION_SEED_LIMITS.maxBytes);
    expect(built.seed.origins.length).toBeLessThan(40);
    expect(built.warnings.join('\n')).toContain('1 MiB');
  });

  it('emptySessionSeed 产出 origins: [] 的合法种子', () => {
    const seed = emptySessionSeed('setup', '2026-12-16T04:00:00.000Z');
    expect(seed.origins).toEqual([]);
    expect(seed.capturedAt).toBe('2026-12-16T04:00:00.000Z');
    expect(sessionSeedMetaOf(seed)).toEqual({ present: true, origins: [], capturedAt: '2026-12-16T04:00:00.000Z', itemCount: 0 });
  });
});

describe('readSessionSeed / writeSessionSeed / removeSessionSeed', () => {
  it('缺失 → reason=missing（不是 invalid），文案只含文件名不含目录', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'nested', 'setup-sys_x.session.json');
    const check = await readSessionSeed(file);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.reason).toBe('missing');
    expect(check.message).toContain('setup-sys_x.session.json');
    expect(check.message).not.toContain(dir);
  });

  it('非法 JSON / format 错 / 超限 → reason=invalid；文案不含目录、不含任何 value', async () => {
    const dir = tempDir();
    const secret = ['SECRET','VALUE','9c31'].join('-');
    const broken = path.join(dir, 'broken.session.json');
    writeFileSync(broken, '{not json ' + secret, 'utf8');
    const b = await readSessionSeed(broken);
    expect(b.ok).toBe(false);
    if (!b.ok) {
      expect(b.reason).toBe('invalid');
      expect(b.message).toContain('broken.session.json');
      expect(b.message).not.toContain(dir);
      expect(b.message).not.toContain(secret);
    }

    const wrongFormat = path.join(dir, 'format.session.json');
    writeFileSync(wrongFormat, JSON.stringify({ ...sampleSeed(), format: 'pw-auto-session-storage/9' }), 'utf8');
    const f = await readSessionSeed(wrongFormat);
    expect(f.ok).toBe(false);
    if (!f.ok) {
      expect(f.reason).toBe('invalid');
      expect(f.message).not.toContain('tok-1');
    }

    const tooBig = path.join(dir, 'big.session.json');
    writeFileSync(tooBig, JSON.stringify(sampleSeed({ origins: [{ origin: 'http://a.example.com', items: [{ name: 'token', value: 'x'.repeat(SESSION_SEED_LIMITS.maxValueLength) }] }] })) + ' '.repeat(SESSION_SEED_LIMITS.maxBytes), 'utf8');
    const big = await readSessionSeed(tooBig);
    expect(big.ok).toBe(false);
    if (!big.ok) {
      expect(big.reason).toBe('invalid');
      expect(big.message).toContain('1 MiB');
    }

    const notHttp = path.join(dir, 'origin.session.json');
    writeFileSync(notHttp, JSON.stringify(sampleSeed({ origins: [{ origin: 'ftp://a', items: [] }] })), 'utf8');
    const o = await readSessionSeed(notHttp);
    expect(o.ok).toBe(false);
    if (!o.ok) expect(o.reason).toBe('invalid');
  });

  it('writeSessionSeed：mkdir -p + 原子覆盖 + 0600（POSIX）+ 返回 bytes/origins；读回一致', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'deep', 'dir', 'setup-sys_1.session.json');
    const written = await writeSessionSeed({ path: file, seed: sampleSeed() });
    expect(written.path).toBe(file);
    expect(written.origins).toEqual(['http://172.31.240.153:8012']);
    expect(written.bytes).toBe(statSync(file).size);
    expect(written.bytes).toBeGreaterThan(0);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    const raw = readFileSync(file, 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    const check = await readSessionSeed(file);
    expect(check.ok).toBe(true);
    if (check.ok) {
      expect(check.seed).toEqual(sampleSeed());
      expect(check.sizeBytes).toBe(written.bytes);
    }
    // 覆盖写：同路径再写一份不同内容，读回应是新内容；目录里不留 tmp 文件
    const second = sampleSeed({ source: 'cdp', origins: [] });
    await writeSessionSeed({ path: file, seed: second });
    const reread = await readSessionSeed(file);
    expect(reread.ok).toBe(true);
    if (reread.ok) expect(reread.seed.source).toBe('cdp');
    const leftovers = (await import('node:fs')).readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp-'));
    expect(leftovers).toEqual([]);
  });

  it('writeSessionSeed 拒绝非法种子（AUTH_SESSION_SEED_INVALID），不落盘', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'bad.session.json');
    await expect(
      writeSessionSeed({ path: file, seed: { ...sampleSeed(), format: 'bad' as typeof SESSION_SEED_FORMAT } }),
    ).rejects.toMatchObject({ code: 'AUTH_SESSION_SEED_INVALID' });
    expect(existsSync(file)).toBe(false);
  });

  it('removeSessionSeed：删掉存在文件；文件不存在不抛', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'gone.session.json');
    writeFileSync(file, '{}', 'utf8');
    await removeSessionSeed(file);
    expect(existsSync(file)).toBe(false);
    await expect(removeSessionSeed(file)).resolves.toBeUndefined();
  });
});

describe('sessionSeedOriginsInDomains · 运行期域名交集（复用 matchesSystemDomain）', () => {
  const seed = sampleSeed({
    origins: [
      { origin: 'http://a.example.com:8080', items: [{ name: 'k', value: 'v' }] },
      { origin: 'https://a.example.com', items: [] },
      { origin: 'http://b.example.com:8080', items: [] },
      { origin: 'http://c.example.com:9090', items: [] },
    ],
  });

  it('不带端口条目允许 host 带任意端口命中；带端口条目要求精确相等', () => {
    expect(sessionSeedOriginsInDomains(seed, ['a.example.com'])).toEqual(['http://a.example.com:8080', 'https://a.example.com']);
    expect(sessionSeedOriginsInDomains(seed, ['b.example.com:8080'])).toEqual(['http://b.example.com:8080']);
    expect(sessionSeedOriginsInDomains(seed, ['b.example.com:9090'])).toEqual([]);
    expect(sessionSeedOriginsInDomains(seed, ['c.example.com:9090', 'a.example.com'])).toEqual([
      'http://a.example.com:8080',
      'https://a.example.com',
      'http://c.example.com:9090',
    ]);
  });

  it('空域名集合 → 无交集', () => {
    expect(sessionSeedOriginsInDomains(seed, [])).toEqual([]);
  });
});

/**
 * t4-F8：读失败必须区分「没采集过」（missing，上层静默）与「文件在但读不了」（invalid，必须告警）。
 * 此前 `catch {}` 把所有读错误都当 missing → EACCES/EISDIR 被静默吞掉，用户只看到「无种子」而无归因。
 */
describe('readSessionSeed 读错误归因（t4-F8）', () => {
  it('不存在 → reason=missing（文案「文件不存在」）', async () => {
    const dir = tempDir();
    const check = await readSessionSeed(path.join(dir, 'nope.session.json'));
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.reason).toBe('missing');
    expect(check.message).toContain('文件不存在');
  });

  it('路径是目录（EISDIR/EPERM）→ reason=invalid，带错误码且只含文件名', async () => {
    const dir = tempDir();
    const asDir = path.join(dir, 'dir.session.json');
    mkdirSync(asDir, { recursive: true });
    const check = await readSessionSeed(asDir);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    expect(check.reason).toBe('invalid');
    expect(check.message).toContain('读取失败');
    expect(check.message).toContain('dir.session.json');
    expect(check.message).not.toContain(dir);
  });

  it('同步版 readSessionSeedSync 与异步版同一口径（missing / invalid 一致）', async () => {
    const dir = tempDir();
    const missingPath = path.join(dir, 'gone.session.json');
    expect(readSessionSeedSync(missingPath)).toEqual(await readSessionSeed(missingPath));

    const broken = path.join(dir, 'broken.session.json');
    writeFileSync(broken, '{not json', 'utf8');
    const syncCheck = readSessionSeedSync(broken);
    const asyncCheck = await readSessionSeed(broken);
    expect(syncCheck.ok).toBe(false);
    expect(syncCheck).toEqual(asyncCheck);

    // 同步版同样继承 1 MiB 上限（api 的 status 视图依赖这一点）
    const huge = path.join(dir, 'huge.session.json');
    writeFileSync(huge, JSON.stringify({ format: SESSION_SEED_FORMAT, capturedAt: '2026-12-16T04:00:00.000Z', source: 'setup', origins: [] }) + ' '.repeat(1024 * 1024 + 16), 'utf8');
    const hugeCheck = readSessionSeedSync(huge);
    expect(hugeCheck.ok).toBe(false);
    if (!hugeCheck.ok) expect(hugeCheck.message).toContain('1 MiB');
  });

  it('writeSessionSeedSync 与异步版同语义（0600/原子/1 MiB 校验），并返回落盘文本', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'sync', 'setup-sys_9.session.json');
    const written = writeSessionSeedSync({ path: file, seed: sampleSeed() });
    expect(written.bytes).toBe(statSync(file).size);
    expect(written.origins).toEqual(['http://172.31.240.153:8012']);
    expect(written.text.endsWith('\n')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    const reread = await readSessionSeed(file);
    expect(reread.ok).toBe(true);
    if (reread.ok) expect(reread.seed).toEqual(sampleSeed());

    // 超限拒绝（与异步版同一个 prepareSessionSeed）
    const oversize = sampleSeed({
      origins: [{ origin: 'http://a.example.com', items: [{ name: 'token', value: 'v'.repeat(8192) }] }],
    });
    expect(() => writeSessionSeedSync({ path: file, seed: oversize })).not.toThrow();
    expect(() =>
      writeSessionSeedSync({ path: file, seed: { ...sampleSeed(), format: 'bad' as typeof SESSION_SEED_FORMAT } }),
    ).toThrowError(/侧路种子不可用/);
  });
});

/**
 * t11（ETMS 真实验收暴露）：
 * - 旧上限 maxValueLength=8192 会把真实站点（appUserInfo 13322 / routers 12925 字符）整份判 invalid；
 * - 新上限 65536（64 KiB）下：13KB/13.3KB 量级 value 的 write→read 往返必须 ok；
 * - 超 64KB 的 value 由 buildSessionSeedFromOrigins 丢弃并计数（warnings 可见），剩余种子仍可读。
 */
describe('t11：maxValueLength=65536 与 ETMS 量级往返', () => {
  const ETMS_ITEMS = [
    { name: 'token', value: 't'.repeat(216) },
    { name: 'shipCalWeightRound', value: 'w'.repeat(779) },
    { name: 'shipCalRangeName', value: 'r'.repeat(1089) },
    { name: 'shipCalContinueName', value: 'c'.repeat(587) },
    { name: 'shipCalMinOrMax', value: 'm'.repeat(547) },
    { name: 'appUserInfo', value: 'u'.repeat(13322) },
    { name: 'routers', value: 'o'.repeat(12925) },
    { name: 'shipCalType', value: 'y'.repeat(738) },
  ];

  it('上限常量：maxValueLength === 65536（64 KiB）；1 MiB / 50 / 200 不变', () => {
    expect(SESSION_SEED_LIMITS.maxValueLength).toBe(65536);
    expect(SESSION_SEED_LIMITS.maxBytes).toBe(1048576);
    expect(SESSION_SEED_LIMITS.maxOrigins).toBe(50);
    expect(SESSION_SEED_LIMITS.maxItemsPerOrigin).toBe(200);
    expect(SESSION_SEED_LIMITS.maxNameLength).toBe(256);
  });

  it('①ETMS 量级（13322 / 12925 字符）write→read 往返 ok=true，值与长度原样保留', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'setup-sys_etms.session.json');
    const seed = sampleSeed({ origins: [{ origin: 'http://172.31.240.153:8012', items: ETMS_ITEMS }] });
    const written = await writeSessionSeed({ path: file, seed });
    expect(written.origins).toEqual(['http://172.31.240.153:8012']);
    const check = await readSessionSeed(file);
    expect(check.ok, JSON.stringify(check)).toBe(true);
    if (!check.ok) return;
    expect(check.seed.origins[0]?.items).toEqual(ETMS_ITEMS);
    expect(check.seed.origins[0]?.items.find((item) => item.name === 'appUserInfo')?.value.length).toBe(13322);
    expect(check.seed.origins[0]?.items.find((item) => item.name === 'routers')?.value.length).toBe(12925);
    // 同步读（api status 用）同口径
    const syncCheck = readSessionSeedSync(file);
    expect(syncCheck.ok).toBe(true);

    // 恰好在 65536 的单个 value 也通过（边界）
    const boundary = path.join(dir, 'boundary.session.json');
    await writeSessionSeed({
      path: boundary,
      seed: sampleSeed({ origins: [{ origin: 'http://a.example.com', items: [{ name: 'big', value: 'v'.repeat(65536) }] }] }),
    });
    expect((await readSessionSeed(boundary)).ok).toBe(true);
  });

  it('②超 65536 的 value 被丢弃且计数可见（warnings），剩余种子 write→read 仍 ok', async () => {
    const built = buildSessionSeedFromOrigins({
      source: 'cdp',
      origins: [
        {
          origin: 'http://a.example.com',
          items: [
            { name: 'token', value: 'keep' },
            { name: 'over', value: 'x'.repeat(SESSION_SEED_LIMITS.maxValueLength + 1) },
          ],
        },
      ],
    });
    expect(built.seed.origins[0]?.items).toEqual([{ name: 'token', value: 'keep' }]);
    const warnings = built.warnings.join('\n');
    expect(warnings).toContain('AUTH_SESSION_SEED_INVALID');
    expect(warnings).toContain('有 1 个 sessionStorage 项超限或非法');
    expect(warnings).toContain('value ≤ 65536');
    // 不回显 value
    expect(warnings).not.toContain('xxxx');

    const dir = tempDir();
    const file = path.join(dir, 'after-drop.session.json');
    await writeSessionSeed({ path: file, seed: built.seed });
    const check = await readSessionSeed(file);
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.seed.origins[0]?.items).toEqual([{ name: 'token', value: 'keep' }]);
  });

  it('超限仅针对单个 value：8 项 ETMS 量级（合计 ~31KB 纯文本）仍可一次写入并读回（总量远小于 1 MiB）', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'etms-37k.session.json');
    const written = writeSessionSeedSync({
      path: file,
      seed: sampleSeed({ origins: [{ origin: 'http://172.31.240.153:8012', items: ETMS_ITEMS }] }),
    });
    expect(written.bytes).toBeGreaterThan(30000);
    expect(written.bytes).toBeLessThan(SESSION_SEED_LIMITS.maxBytes);
    expect(readSessionSeedSync(file).ok).toBe(true);
  });
});
