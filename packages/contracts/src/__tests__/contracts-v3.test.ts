/**
 * contracts v3 单测（阶段一 P0 契约扩展）：
 * expect 扩展、updateSnapshots / snapshotPathTemplate、validate.resolveCheck + diagnostics、
 * case.serial / locatorPolicy / structureBaseline、RunItem.diagnosis、Run.shards + mergedPartial、
 * artifacts 新增 kind。
 *
 * 三条纪律逐项验证：
 * 1. 新增字段全部可选：v2 请求一个字不改也照样通过（缺省 = v2 行为）；
 * 2. 对象仍是 .strict()：未知键必须被拒（放宽 = 配置悄悄穿透）；
 * 3. 边界值钉死：比例 0..1、像素 / 超时 / 深度等上下界两侧各测一次。
 */

import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_CONTENT_TYPES,
  ARTIFACT_KINDS,
  CASE_LOCATOR_POLICY_DEFAULTS,
  DIAGNOSIS_CATEGORIES,
  RUN_OPTIONS_V2_DEFAULTS,
  RUN_OPTIONS_V3_DEFAULTS,
  RUN_VALIDATE_DEFAULTS,
  SCREENSHOT_ANIMATIONS,
  SCREENSHOT_CARETS,
  SCREENSHOT_SCALES,
  UPDATE_SNAPSHOT_MODES,
  VALIDATE_DIAGNOSTIC_KINDS,
  artifactSchema,
  caseConfigSchema,
  caseSchema,
  createCaseRequestSchema,
  patchCaseRequestSchema,
  resolveCaseLocatorPolicy,
  resolveCaseSerial,
  runItemSchema,
  runOptionsSchema,
  runSchema,
  validateCaseResponseSchema,
  validateDiagnosticSchema,
} from '../index.ts';

const BASE_CASE = {
  id: 'case_1',
  name: '示例用例',
  description: '',
  mode: 'steps',
  steps: [],
  code: null,
  tags: [],
  status: 'active',
  version: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
};

const BASE_RUN_ITEM = {
  itemKey: 'case_1',
  caseId: 'case_1',
  rowIndex: null,
  title: '示例用例',
  projectName: 'pw-auto',
  outcome: 'unexpected',
  durationMs: 12,
  attempts: [],
};

const BASE_RUN = {
  id: 'run_1',
  kind: 'case',
  caseId: 'case_1',
  suiteId: null,
  datasetId: null,
  options: {},
  status: 'failed',
  queuePosition: null,
  requestedAt: '2026-01-01T00:00:00.000Z',
  startedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: '2026-01-01T00:00:01.000Z',
  cancelRequestedAt: null,
  exitCode: 1,
  stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0, durationMs: 1000 },
  itemsCount: 1,
  artifactsCount: 0,
  environment: { node: 'v24.0.0', playwright: '1.65.0', browser: 'chromium', os: 'win32', timezone: 'UTC' },
  error: null,
  diagnostics: { playwrightCliPath: 'playwright', command: [], specPath: null, reportPath: null, workspaceDir: '/tmp/pw', warnings: [] },
  idempotencyKey: null,
};

describe('contracts v3：expect 配置扩展（plan §4.4）', () => {
  it('完整容差配置通过（runOptions 与 case.config 共用同一 schema）', () => {
    const expectConfig = {
      timeoutMs: 5000,
      toHaveScreenshot: {
        maxDiffPixels: 10,
        maxDiffPixelRatio: 0.01,
        threshold: 0.2,
        animations: 'disabled',
        caret: 'hide',
        scale: 'css',
        stylePath: 'tests/style.css',
      },
      toMatchAriaSnapshot: { timeoutMs: 3000 },
    };
    const options = runOptionsSchema.parse({ expect: expectConfig });
    expect(options.expect?.toHaveScreenshot).toEqual(expectConfig.toHaveScreenshot);
    expect(options.expect?.toMatchAriaSnapshot?.timeoutMs).toBe(3000);

    const caseConfig = caseConfigSchema.parse({ expect: expectConfig });
    expect(caseConfig.expect?.toHaveScreenshot).toEqual(expectConfig.toHaveScreenshot);
  });

  it('未知键被拒（expect / toHaveScreenshot / toMatchAriaSnapshot 三层都是 strict）', () => {
    expect(runOptionsSchema.safeParse({ expect: { unknownKey: 1 } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { mask: [] } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toMatchAriaSnapshot: { maxDiffPixels: 1 } } }).success).toBe(false);
    expect(caseConfigSchema.safeParse({ expect: { toHaveScreenshot: { unknownKey: 1 } } }).success).toBe(false);
  });

  it('比例类边界：0 与 1 通过，越界两侧被拒', () => {
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixelRatio: 0 } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixelRatio: 1 } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixelRatio: -0.01 } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixelRatio: 1.01 } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { threshold: 0 } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { threshold: 1 } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { threshold: 1.5 } } }).success).toBe(false);
  });

  it('像素 / 超时边界：0 通过，负数与非整数被拒，上限外被拒', () => {
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixels: 0 } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixels: -1 } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixels: 1.5 } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixels: 100001 } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { maxDiffPixels: 100000 } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toMatchAriaSnapshot: { timeoutMs: 0 } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toMatchAriaSnapshot: { timeoutMs: -1 } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toMatchAriaSnapshot: { timeoutMs: 120001 } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { timeoutMs: 100 } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { timeoutMs: 99 } }).success).toBe(false);
  });

  it('枚举与字符串约束：animations / caret / scale 只允许官方取值，stylePath 不许空串', () => {
    expect([...SCREENSHOT_ANIMATIONS]).toEqual(['disabled', 'allow']);
    expect([...SCREENSHOT_CARETS]).toEqual(['hide', 'initial']);
    expect([...SCREENSHOT_SCALES]).toEqual(['css', 'device']);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { animations: 'allow' } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { animations: 'auto' } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { caret: 'show' } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { scale: 'device' } } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { scale: 'dpr' } } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ expect: { toHaveScreenshot: { stylePath: '' } } }).success).toBe(false);
  });

  it('v2 的「只有 timeoutMs」写法仍然合法（向后兼容）', () => {
    const parsed = caseConfigSchema.parse({ expect: { timeoutMs: 3000 } });
    expect(parsed.expect).toEqual({ timeoutMs: 3000 });
  });
});

describe('contracts v3：基线更新与快照路径（plan §4.4）', () => {
  it('缺省即 v2 行为：不更新基线、不覆盖快照路径', () => {
    const options = runOptionsSchema.parse({});
    expect(options.updateSnapshots).toBeUndefined();
    expect(options.snapshotPathTemplate).toBeUndefined();
    expect(options.validate).toBeUndefined();
    expect(RUN_OPTIONS_V3_DEFAULTS.updateSnapshots).toBe('none');
    expect(RUN_OPTIONS_V3_DEFAULTS.snapshotPathTemplate).toBeNull();
    expect(RUN_OPTIONS_V3_DEFAULTS.validate.resolveCheck).toBe(true);
  });

  it('updateSnapshots 只允许 none/missing/all', () => {
    expect([...UPDATE_SNAPSHOT_MODES]).toEqual(['none', 'missing', 'all']);
    for (const mode of UPDATE_SNAPSHOT_MODES) {
      expect(runOptionsSchema.safeParse({ updateSnapshots: mode }).success).toBe(true);
    }
    expect(runOptionsSchema.safeParse({ updateSnapshots: 'always' }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ updateSnapshots: 'NONE' }).success).toBe(false);
  });

  it('snapshotPathTemplate 接受非空模板，拒绝空串', () => {
    const options = runOptionsSchema.parse({ snapshotPathTemplate: 'snapshots/{projectName}/{testFilePath}/{arg}{ext}' });
    expect(options.snapshotPathTemplate).toContain('{arg}');
    expect(runOptionsSchema.safeParse({ snapshotPathTemplate: '' }).success).toBe(false);
  });
});

describe('contracts v3：validate 定位预检（plan §4.1）', () => {
  it('VALIDATE_DIAGNOSTIC_KINDS 与计划一致，resolveCheck 缺省 true 由常量收敛', () => {
    expect([...VALIDATE_DIAGNOSTIC_KINDS]).toEqual(['AMBIGUOUS_TARGET', 'TARGET_NOT_FOUND', 'UNREACHED']);
    expect(RUN_VALIDATE_DEFAULTS).toEqual({ resolveCheck: true, locatorLint: 'warn', diagnostics: [] });
  });

  it('runOptions.validate 接受开关与诊断；resolveCheck 非布尔被拒', () => {
    const diagnostic = {
      stepIndex: 2,
      stepOrigin: 7,
      kind: 'AMBIGUOUS_TARGET',
      candidates: [
        { locator: 'getByText("保存成功")', count: 5, ref: 'e12' },
        { locator: 'getByRole("alert")', count: 1 },
      ],
      suggestion: '用 filter({ hasText }) 或 nth 收敛到唯一 toast',
    };
    const options = runOptionsSchema.parse({ validate: { resolveCheck: false, diagnostics: [diagnostic] } });
    expect(options.validate?.resolveCheck).toBe(false);
    expect(options.validate?.diagnostics?.[0]?.candidates?.length).toBe(2);
    expect(runOptionsSchema.safeParse({ validate: { resolveCheck: 'yes' } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ validate: { unknownKey: true } }).success).toBe(false);
  });

  it('诊断形状是 strict 的：kind / stepIndex 越界、候选未知键都被拒', () => {
    expect(validateDiagnosticSchema.safeParse({ stepIndex: 0, stepOrigin: null, kind: 'UNREACHED' }).success).toBe(true);
    expect(validateDiagnosticSchema.safeParse({ stepIndex: 0, stepOrigin: 1, kind: 'TARGET_NOT_FOUND' }).success).toBe(true);
    expect(validateDiagnosticSchema.safeParse({ stepIndex: 0, stepOrigin: 1, kind: 'MISSING_TARGET' }).success).toBe(false);
    expect(validateDiagnosticSchema.safeParse({ stepIndex: 201, stepOrigin: 1, kind: 'UNREACHED' }).success).toBe(false);
    expect(validateDiagnosticSchema.safeParse({ stepIndex: 0, stepOrigin: 0, kind: 'UNREACHED' }).success).toBe(false);
    expect(
      validateDiagnosticSchema.safeParse({
        stepIndex: 0,
        stepOrigin: 1,
        kind: 'AMBIGUOUS_TARGET',
        candidates: [{ locator: 'x', count: 2, unknownKey: 1 }],
      }).success,
    ).toBe(false);
  });

  it('用例校验响应接受 diagnostics，且旧响应（不含该键）仍然合法', () => {
    expect(
      validateCaseResponseSchema.safeParse({
        ok: false,
        compiledSpecPath: null,
        stepsCount: 3,
        rowsCount: 0,
        warnings: [],
        diagnostics: [{ stepIndex: 1, stepOrigin: 2, kind: 'AMBIGUOUS_TARGET', suggestion: '收窄定位' }],
      }).success,
    ).toBe(true);
    expect(
      validateCaseResponseSchema.safeParse({
        ok: true,
        compiledSpecPath: 'spec.ts',
        stepsCount: 3,
        rowsCount: 1,
        warnings: [],
      }).success,
    ).toBe(true);
  });
});

describe('contracts v3：case.serial / locatorPolicy / structureBaseline（plan §4.7 / §4.9 / §4.14）', () => {
  it('三个新字段全部可选：旧用例（不含它们）原样通过且读回 undefined', () => {
    const parsed = caseSchema.parse(BASE_CASE);
    expect(parsed.serial).toBeUndefined();
    expect(parsed.locatorPolicy).toBeUndefined();
    expect(parsed.structureBaseline).toBeUndefined();
  });

  it('接受串行 / 定位策略 / 结构基线，且未知键被拒', () => {
    const parsed = caseSchema.parse({
      ...BASE_CASE,
      serial: true,
      locatorPolicy: { maxNthChain: 1, forbidBareText: true, preferTestId: true, maxCssDepth: 3 },
      structureBaseline: true,
    });
    expect(parsed.serial).toBe(true);
    expect(parsed.locatorPolicy?.maxNthChain).toBe(1);
    expect(parsed.structureBaseline).toBe(true);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { unknownKey: 1 } }).success).toBe(false);
    expect(caseSchema.safeParse({ ...BASE_CASE, structureBaseline: 'yes' }).success).toBe(false);
  });

  it('定位策略边界：maxNthChain 0..8、maxCssDepth 1..16', () => {
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxNthChain: 0 } }).success).toBe(true);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxNthChain: 8 } }).success).toBe(true);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxNthChain: 9 } }).success).toBe(false);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxNthChain: -1 } }).success).toBe(false);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxCssDepth: 1 } }).success).toBe(true);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxCssDepth: 16 } }).success).toBe(true);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxCssDepth: 0 } }).success).toBe(false);
    expect(caseSchema.safeParse({ ...BASE_CASE, locatorPolicy: { maxCssDepth: 17 } }).success).toBe(false);
  });

  it('serial 的解析口径只有一处：顶层与 config.serial 逻辑或', () => {
    expect(resolveCaseSerial({})).toBe(false);
    expect(resolveCaseSerial({ serial: false })).toBe(false);
    expect(resolveCaseSerial({ serial: true })).toBe(true);
    expect(resolveCaseSerial({ config: { serial: true } })).toBe(true);
    expect(resolveCaseSerial({ serial: false, config: { serial: true } })).toBe(true);
    expect(resolveCaseSerial({ config: null })).toBe(false);
  });

  it('定位策略缺省值单点收敛（CASE_LOCATOR_POLICY_DEFAULTS）', () => {
    expect(CASE_LOCATOR_POLICY_DEFAULTS).toEqual({
      maxNthChain: 2,
      forbidBareText: false,
      preferTestId: true,
      maxCssDepth: 4,
    });
    expect(resolveCaseLocatorPolicy(null)).toEqual({ ...CASE_LOCATOR_POLICY_DEFAULTS });
    expect(resolveCaseLocatorPolicy({ maxNthChain: 0, forbidBareText: true, preferTestId: false, maxCssDepth: 6 })).toEqual({
      maxNthChain: 0,
      forbidBareText: true,
      preferTestId: false,
      maxCssDepth: 6,
    });
  });

  it('写入面（POST / PATCH）同样接受新字段，strict 未放宽', () => {
    const created = createCaseRequestSchema.parse({ name: '串行用例', serial: true, structureBaseline: true, locatorPolicy: { preferTestId: true } });
    expect(created.serial).toBe(true);
    expect(created.locatorPolicy).toEqual({ preferTestId: true });
    const patched = patchCaseRequestSchema.parse({ config: { serial: true } });
    expect(patched.config).toEqual({ serial: true });
    expect(patchCaseRequestSchema.safeParse({ locatorPolicy: null }).success).toBe(true);
    expect(patchCaseRequestSchema.safeParse({ unknownField: 1 }).success).toBe(false);
    expect(createCaseRequestSchema.safeParse({ name: 'x', locatorPolicy: { unknownKey: 1 } }).success).toBe(false);
  });
});

describe('contracts v3：RunItem.diagnosis（plan §4.2）', () => {
  it('分类词表覆盖计划 7 类并有 UNKNOWN 兜底', () => {
    expect([...DIAGNOSIS_CATEGORIES]).toEqual([
      'STRICT_MODE_VIOLATION',
      'ACTIONABILITY_INTERCEPTED',
      'TIMEOUT_WAIT',
      'NET_ERROR',
      'ASSERTION_MISMATCH',
      'NAVIGATION',
      'AUTH',
      'UNKNOWN',
    ]);
  });

  it('接受合法诊断；缺 evidence / recommendations 或类别非法都被拒', () => {
    const parsed = runItemSchema.parse({
      ...BASE_RUN_ITEM,
      diagnosis: {
        category: 'STRICT_MODE_VIOLATION',
        evidence: ['strict mode violation: getByText("保存成功") resolved to 5 elements'],
        recommendations: ['用 role=alert 精确定位，或用 filter({ hasText }) 收敛'],
      },
    });
    expect(parsed.diagnosis?.category).toBe('STRICT_MODE_VIOLATION');
    expect(parsed.diagnosis?.evidence.length).toBe(1);
    expect(
      runItemSchema.safeParse({ ...BASE_RUN_ITEM, diagnosis: { category: 'SOMETHING_ELSE', evidence: [], recommendations: [] } }).success,
    ).toBe(false);
    expect(runItemSchema.safeParse({ ...BASE_RUN_ITEM, diagnosis: { category: 'AUTH', recommendations: [] } }).success).toBe(false);
    expect(
      runItemSchema.safeParse({ ...BASE_RUN_ITEM, diagnosis: { category: 'AUTH', evidence: [], recommendations: [], extra: 1 } }).success,
    ).toBe(false);
  });

  it('通过项不落 diagnosis：缺省即旧行为', () => {
    const parsed = runItemSchema.parse({ ...BASE_RUN_ITEM, outcome: 'expected' });
    expect(parsed.diagnosis).toBeUndefined();
  });
});

describe('contracts v3：Run.shards / mergedPartial（plan §4.6）', () => {
  it('缺省即 v2：未分片时两个字段都不出现', () => {
    const parsed = runSchema.parse(BASE_RUN);
    expect(parsed.shards).toBeUndefined();
    expect(parsed.mergedPartial).toBeUndefined();
  });

  it('接受分片明细；分片状态非法或未知键被拒', () => {
    const parsed = runSchema.parse({
      ...BASE_RUN,
      shards: [
        { current: 1, total: 4, blobPath: 'report/blob-1.zip', status: 'passed' },
        { current: 2, total: 4, blobPath: null, status: 'running' },
      ],
      mergedPartial: true,
    });
    expect(parsed.shards?.length).toBe(2);
    expect(parsed.shards?.[1]?.blobPath).toBeNull();
    expect(parsed.mergedPartial).toBe(true);
    expect(
      runSchema.safeParse({ ...BASE_RUN, shards: [{ current: 1, total: 4, blobPath: null, status: 'unknown' }] }).success,
    ).toBe(false);
    expect(
      runSchema.safeParse({ ...BASE_RUN, shards: [{ current: 0, total: 4, blobPath: null, status: 'passed' }] }).success,
    ).toBe(false);
    expect(
      runSchema.safeParse({ ...BASE_RUN, shards: [{ current: 1, total: 4, blobPath: null, status: 'passed', extra: 1 }] }).success,
    ).toBe(false);
  });
});

describe('contracts v3：artifacts 新增 kind（plan §4.3 / §4.6）', () => {
  it('新增 evidence-bundle / merged-html-report / aria-failure，且都属于合法 kind', () => {
    expect(ARTIFACT_KINDS).toContain('evidence-bundle');
    expect(ARTIFACT_KINDS).toContain('merged-html-report');
    expect(ARTIFACT_KINDS).toContain('aria-failure');
    const parsed = artifactSchema.parse({
      id: 'art_1',
      runId: 'run_1',
      itemKey: 'case_1',
      kind: 'evidence-bundle',
      fileName: 'evidence.zip',
      sizeBytes: 1024,
      sha256: 'a'.repeat(64),
      contentType: 'application/zip',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(parsed.kind).toBe('evidence-bundle');
  });

  it('kind → Content-Type 映射与 kind 列表一一对应（新增 kind 不许漏映射）', () => {
    expect(Object.keys(ARTIFACT_CONTENT_TYPES).sort()).toEqual([...ARTIFACT_KINDS].sort());
    expect(ARTIFACT_CONTENT_TYPES['evidence-bundle']).toBe('application/zip');
    expect(ARTIFACT_CONTENT_TYPES['merged-html-report']).toBe('text/html');
    expect(ARTIFACT_CONTENT_TYPES['aria-failure']).toBe('text/yaml');
  });
});

describe('contracts v3：零回归（v2 请求原样通过）', () => {
  it('完整 v2 运行选项不含任何 v3 键也能通过，且 strict 未放宽', () => {
    const v2Options = {
      retries: 1,
      workers: 2,
      timeoutMs: 30000,
      trace: 'on',
      screenshot: 'on',
      video: 'on',
      headed: true,
      browser: 'firefox',
      failOnFlaky: true,
      allowStaleNl: true,
      shard: { current: 1, total: 2 },
      repeatEach: 1,
      maxFailures: 5,
      forbidOnly: true,
      globalTimeout: 1000,
      use: { baseURL: 'http://127.0.0.1:4174/' },
      projects: [{ name: 'pw-auto' }],
      expect: { timeoutMs: 5000 },
    };
    const parsed = runOptionsSchema.parse(v2Options);
    expect(parsed.updateSnapshots).toBeUndefined();
    expect(parsed.snapshotPathTemplate).toBeUndefined();
    expect(parsed.validate).toBeUndefined();
    expect(RUN_OPTIONS_V2_DEFAULTS.repeatEach).toBe(1);

    // strict 仍在：新增字段之外的未知键照旧被拒（P1 §4.5 落契约后 selection 已是合法可选键）
    expect(runOptionsSchema.safeParse({ ...v2Options, selection: { mode: 'all' } }).success).toBe(true);
    expect(runOptionsSchema.safeParse({ ...v2Options, selectionX: { mode: 'all' } }).success).toBe(false);
    expect(runOptionsSchema.safeParse({ updateSnapshotsX: 'none' }).success).toBe(false);
  });
});
