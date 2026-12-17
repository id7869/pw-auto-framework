import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { Step } from '@pw-auto/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../config.ts';
import { closeDatabase, openDatabase } from '../db/database.ts';
import { MIGRATIONS } from '../db/migrations.ts';
import { AppError } from '../errors.ts';
import { getCaseById, insertCase, updateCase } from '../repositories/cases.ts';
import { normalizeCaseConfig } from '../services/cases.ts';
import { call, cleanupDir, dataOf, makeTempDir, startApiIn, type TestApi } from './helpers.ts';

/**
 * v2 用例级原生配置（cases.config_json）与选择器告警码透传的验收测试。
 *
 * 覆盖：
 * 1) 既有 .data 库（v5 结构）启动后自动迁移到最新版本（v7），老用例 GET 的 config 缺省 {} 且 steps 不变；
 * 2) 仓储层读写 config（insert/update/null 清空）；
 * 3) normalizeCaseConfig：契约校验（use/projects 默认即可用；未知键/越界枚举 422）；
 * 4) HTTP 写入面：默认环境 POST/PATCH 带 config.use + config.projects 成功并原样读回，
 *    且 PW_ENABLE_UNTRUSTED_CONFIG 不再影响 case.config；
 * 5) validate 告警码透传真实 code（xpath → XPATH_SELECTOR，css → CSS_SELECTOR）。
 */

const dirs: string[] = [];
const apis: TestApi[] = [];

afterEach(async () => {
  for (const api of apis.splice(0)) await api.close();
  for (const dir of dirs.splice(0)) cleanupDir(dir);
});

const LEGACY_STEPS: Step[] = [
  { id: 'st_seed_1', action: 'goto', url: 'https://example.test/' },
  { id: 'st_seed_2', action: 'click', target: { by: 'css', selector: '#submit' } },
];

/** 构造 v5 结构的老库（没有 cases.config_json），并写入一条老用例 */
function seedLegacyDatabase(dataDir: string): void {
  const db = new DatabaseSync(join(dataDir, 'pw-auto.db'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of MIGRATIONS) {
      if (migration.version > 5) continue;
      for (const statement of migration.statements) db.exec(statement);
      db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(
        migration.version,
        new Date().toISOString(),
      );
    }
    const columns = (db.prepare("PRAGMA table_info('cases')").all() as unknown as { name: string }[]).map((row) => row.name);
    if (columns.includes('config_json')) throw new Error('种子库不应已经包含 config_json 列');
    db.prepare(
      "INSERT INTO cases(id, name, description, mode, steps_json, code_text, tags_json, status, version, created_at, updated_at, deleted_at) VALUES ('case_legacy_1', '升级前的用例', 'v5 写入', 'steps', ?, NULL, '[]', 'active', 3, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL)",
    ).run(JSON.stringify(LEGACY_STEPS));
  } finally {
    db.close();
  }
}

/**
 * 默认环境启动（**不设置** PW_ENABLE_UNTRUSTED_CONFIG，与生产默认一致）；按需覆盖配置项。
 */
async function open(config: Partial<AppConfig> = {}): Promise<TestApi> {
  const dataDir = makeTempDir();
  dirs.push(dataDir);
  const api = await startApiIn(dataDir, { engine: null, playwrightCliPath: '', config });
  apis.push(api);
  return api;
}

describe('用例级原生配置（v6）', () => {
  it('既有 .data 库：启动自动迁移到最新版本，老用例 config 缺省 {} 且 steps/version 原样', async () => {
    const dataDir = makeTempDir();
    dirs.push(dataDir);
    seedLegacyDatabase(dataDir);

    const api = await startApiIn(dataDir, { engine: null, playwrightCliPath: '' });
    apis.push(api);

    const response = await call<{ data: { config: unknown; steps: unknown[]; version: number; name: string } }>(
      api.baseUrl,
      'GET',
      '/api/v1/cases/case_legacy_1',
    );
    expect(response.status).toBe(200);
    const body = dataOf(response);
    expect(body.config).toEqual({});
    expect(body.steps).toEqual(LEGACY_STEPS);
    expect(body.version).toBe(3);
    expect(body.name).toBe('升级前的用例');

    // 迁移已落版本表（1..11，含 P1 的 Fact Base / 用例 P1 列 / flaky 索引 / 分片汇总列），且列确实存在
    const db = new DatabaseSync(join(dataDir, 'pw-auto.db'));
    try {
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version ASC').all() as unknown as {
        version: number;
      }[]).map((row) => Number(row.version));
      expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
      const columns = (db.prepare("PRAGMA table_info('cases')").all() as unknown as { name: string }[]).map((row) => row.name);
      expect(columns).toContain('config_json');
    } finally {
      db.close();
    }
  });

  it('仓储读写：config 落 config_json，缺省 {}、null 清回 {}', () => {
    const dataDir = makeTempDir();
    dirs.push(dataDir);
    const db = openDatabase(dataDir);
    try {
      const created = insertCase(db, {
        name: '配置用例',
        description: '',
        mode: 'steps',
        steps: LEGACY_STEPS,
        code: null,
        tags: [],
        config: { timeoutMs: 30000, retries: 2 },
      });
      expect(created.config).toEqual({ timeoutMs: 30000, retries: 2 });
      expect(getCaseById(db, created.id)?.config).toEqual({ timeoutMs: 30000, retries: 2 });

      const patched = updateCase(db, created.id, created.version, { config: { tags: ['smoke'], serial: true } });
      expect(patched.config).toEqual({ tags: ['smoke'], serial: true });
      expect(patched.version).toBe(created.version + 1);
      // PATCH 不带 config 时保持原值；带 null 时清回 {}
      expect(updateCase(db, created.id, patched.version, { name: '改名' }).config).toEqual({ tags: ['smoke'], serial: true });
      const cleared = updateCase(db, created.id, patched.version + 1, { config: null });
      expect(cleared.config).toEqual({});

      const plain = insertCase(db, { name: '无配置用例', description: '', mode: 'steps', steps: LEGACY_STEPS, code: null, tags: [] });
      expect(plain.config).toEqual({});
      expect(plain.steps).toEqual(LEGACY_STEPS);
    } finally {
      closeDatabase(db);
    }
  });

  it('normalizeCaseConfig：契约校验（use/projects 默认即可用），未知键/越界枚举 422', () => {
    expect(normalizeCaseConfig(undefined)).toBeNull();
    expect(normalizeCaseConfig(null)).toBeNull();
    expect(normalizeCaseConfig({})).toBeNull();
    expect(normalizeCaseConfig({ timeoutMs: 5000, testStatus: 'skip' })).toEqual({
      timeoutMs: 5000,
      testStatus: 'skip',
    });

    // 未声明的键 / 超范围值 / 越界枚举 → VALIDATION_FAILED（422 族），不静默丢弃
    expect(() => normalizeCaseConfig({ nope: 1 })).toThrow(AppError);
    expect(() => normalizeCaseConfig({ timeoutMs: 10 })).toThrow(AppError);
    expect(() => normalizeCaseConfig({ testStatus: 'ignored' })).toThrow(AppError);

    // use / projects 是普通官方测试配置：默认（无 PW_ENABLE_UNTRUSTED_CONFIG）即接受
    expect(normalizeCaseConfig({ use: { locale: 'zh-CN', baseURL: 'https://a.test/' } })).toEqual({
      use: { locale: 'zh-CN', baseURL: 'https://a.test/' },
    });
    expect(normalizeCaseConfig({ projects: ['chromium'] })).toEqual({ projects: ['chromium'] });
    // use 的键仍在契约白名单内：未知键照旧拒绝
    expect(() => normalizeCaseConfig({ use: { nope: 'x' } })).toThrow(AppError);
  });

  it('validate 告警码透传：xpath → XPATH_SELECTOR，css → CSS_SELECTOR（不再硬编码）', async () => {
    const api = await open();

    const xpathCreated = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: 'xpath 用例',
      steps: [{ id: 'st_xpath_1', action: 'click', target: { by: 'xpath', selector: '//button[@id="go"]' } }],
    });
    expect(xpathCreated.status).toBe(201);
    const xpathValidate = await call<{ data: { warnings: { code: string; message: string }[] } }>(
      api.baseUrl,
      'POST',
      '/api/v1/cases/' + dataOf(xpathCreated).id + '/validate',
      {},
    );
    expect(xpathValidate.status).toBe(200);
    const xpathCodes = xpathValidate.body.data.warnings.map((warning) => warning.code);
    expect(xpathCodes).toContain('XPATH_SELECTOR');
    expect(xpathCodes).not.toContain('CSS_SELECTOR');
    expect(xpathValidate.body.data.warnings.find((warning) => warning.code === 'XPATH_SELECTOR')?.message).toContain('xpath');

    const cssCreated = await call<{ data: { id: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: 'css 用例',
      steps: [{ id: 'st_css_1', action: 'click', target: { by: 'css', selector: '#submit' } }],
    });
    expect(cssCreated.status).toBe(201);
    const cssValidate = await call<{ data: { warnings: { code: string; message: string }[] } }>(
      api.baseUrl,
      'POST',
      '/api/v1/cases/' + dataOf(cssCreated).id + '/validate',
      {},
    );
    expect(cssValidate.status).toBe(200);
    const cssCodes = cssValidate.body.data.warnings.map((warning) => warning.code);
    expect(cssCodes).toContain('CSS_SELECTOR');
    expect(cssCodes).not.toContain('XPATH_SELECTOR');
  });

  it('HTTP 写入面：默认环境 POST/PATCH 带 config.use + config.projects 成功并原样读回', async () => {
    // 关键：这里**不设置** PW_ENABLE_UNTRUSTED_CONFIG（默认关闭），use/projects 仍必须可用
    const api = await open();
    const config = {
      use: { baseURL: 'https://app.example.test/', locale: 'zh-CN', colorScheme: 'dark' },
      projects: ['chromium'],
      timeoutMs: 45000,
    };

    const created = await call<{ data: { id: string; config: unknown; version: number } }>(
      api.baseUrl,
      'POST',
      '/api/v1/cases',
      { name: '带运行配置的用例', steps: LEGACY_STEPS, config },
    );
    expect(created.status).toBe(201);
    const caseId = dataOf(created).id;
    expect(dataOf(created).config).toEqual(config);

    const afterCreate = await call<{ data: { config: unknown } }>(api.baseUrl, 'GET', '/api/v1/cases/' + caseId);
    expect(dataOf(afterCreate).config).toEqual(config);

    // PATCH：同样带 use + projects（+ If-Match 版本号）→ 200 且读回一致
    const patchConfig = {
      use: { locale: 'en-US', timezoneId: 'Asia/Tokyo' },
      projects: ['chromium', 'firefox'],
      retries: 2,
    };
    const patched = await call<{ data: { config: unknown; version: number } }>(
      api.baseUrl,
      'PATCH',
      '/api/v1/cases/' + caseId,
      { config: patchConfig },
      { headers: { 'if-match': String(dataOf(created).version) } },
    );
    expect(patched.status).toBe(200);
    expect(dataOf(patched).config).toEqual(patchConfig);

    const afterPatch = await call<{ data: { config: unknown } }>(api.baseUrl, 'GET', '/api/v1/cases/' + caseId);
    expect(dataOf(afterPatch).config).toEqual(patchConfig);
  });

  it('HTTP 写入面：未知 config 键与越界枚举仍 422 VALIDATION_FAILED', async () => {
    const api = await open();

    const unknownKey = await call<{ error: { code: string; message: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '未知配置键',
      steps: LEGACY_STEPS,
      config: { nope: 1 },
    });
    expect(unknownKey.status).toBe(422);
    expect(unknownKey.body.error.code).toBe('VALIDATION_FAILED');

    const badEnum = await call<{ error: { code: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '越界枚举',
      steps: LEGACY_STEPS,
      config: { testStatus: 'ignored' },
    });
    expect(badEnum.status).toBe(422);
    expect(badEnum.body.error.code).toBe('VALIDATION_FAILED');

    // use 内的键也不放宽：白名单外的键同样 422
    const badUseKey = await call<{ error: { code: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: 'use 未知键',
      steps: LEGACY_STEPS,
      config: { use: { nope: 'x' } },
    });
    expect(badUseKey.status).toBe(422);
    expect(badUseKey.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('PW_ENABLE_UNTRUSTED_CONFIG 不再影响 case.config（打开后同样可用，白名单同样不放宽）', async () => {
    const api = await open({ enableUntrustedConfig: true });

    const config = { use: { locale: 'zh-CN' }, projects: ['chromium'], serial: true };
    const created = await call<{ data: { config: unknown } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '开关打开时的用例',
      steps: LEGACY_STEPS,
      config,
    });
    expect(created.status).toBe(201);
    expect(dataOf(created).config).toEqual(config);

    const invalid = await call<{ error: { code: string } }>(api.baseUrl, 'POST', '/api/v1/cases', {
      name: '开关打开也不放宽',
      steps: LEGACY_STEPS,
      config: { nope: 1 },
    });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe('VALIDATION_FAILED');
  });
});
