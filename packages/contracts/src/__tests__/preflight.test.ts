/**
 * P1-3 契约测试：预检结论 schema（plan §5 N6）+ PREFLIGHT_FAILED(422) + override 审计动作。
 *
 * 锁三件事：
 * 1) 错误码只追加、状态 422；override 审计动作只追加在末尾；
 * 2) preflightSchema 的形状与 strict（腿状态/浏览器/代理/verdict 都不可自由发挥）；
 * 3) Run.preflight 是可选增量（老数据零回归），落库载体在 diagnostics.preflight。
 */

import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  ERROR_CODES,
  ERROR_HTTP_STATUS,
  PREFLIGHT_AUTH_STATUSES,
  PREFLIGHT_BROWSER_MODES,
  PREFLIGHT_FAILED_MESSAGE,
  PREFLIGHT_LEG_STATUSES,
  PREFLIGHT_MODES,
  PREFLIGHT_OPTIONS_DEFAULTS,
  PREFLIGHT_PROXY_MODES,
  PREFLIGHT_VERDICTS,
  preflightSchema,
  resolvePreflightMode,
  runDiagnosticsSchema,
  runOptionsSchema,
  runSchema,
} from '../index.ts';

const PREFLIGHT = {
  mode: 'enforce' as const,
  repo: {
    requiredFiles: ['package.json', 'pnpm-workspace.yaml'],
    missingFiles: [],
    ignoredSrc: [],
    status: 'pass' as const,
  },
  deps: { installed: true, lockfile: 'frozen' as const, status: 'pass' as const },
  browser: {
    matrix: [{ binary: 'chromium' as const, mode: 'headless' as const, proxy: 'system' as const, ok: false, probed: false }],
    status: 'warn' as const,
  },
  auth: { systemId: null, status: 'skipped' as const, leg: 'skip' as const },
  dataset: { columnsOk: true, status: 'skip' as const },
  verdict: 'pass' as const,
  fixHints: [{ leg: 'browser' as const, message: '浏览器通道未探测' }],
  checkedAt: '2026-01-01T00:00:00.000Z',
};

const RUN = {
  id: 'run_0000000000000004',
  kind: 'case' as const,
  caseId: 'case_1',
  suiteId: null,
  datasetId: null,
  options: {},
  status: 'passed' as const,
  queuePosition: null,
  requestedAt: '2026-01-01T00:00:00.000Z',
  startedAt: null,
  finishedAt: '2026-01-01T00:00:01.000Z',
  cancelRequestedAt: null,
  exitCode: 0,
  stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0, durationMs: 12 },
  itemsCount: 1,
  artifactsCount: 0,
  environment: { node: 'v22.0.0', playwright: '1.65.0', browser: 'chromium', os: 'linux', timezone: 'UTC' },
  error: null,
  diagnostics: { playwrightCliPath: '', command: [], specPath: null, reportPath: null, workspaceDir: '/tmp', warnings: [] },
  idempotencyKey: null,
};

describe('错误码与审计动作只追加（plan §6.4 / §7）', () => {
  it('PREFLIGHT_FAILED 追加在末尾且状态 422', () => {
    // 锚点断言（强度不降反升）：从 SEMANTIC_IN_USE 到末尾的整段顺序都被锁住 ——
    // 插队、改名、删除、漏追加都会红；只看「末位 + 总数」反而会漏掉中间被挪动。
    const anchor = ERROR_CODES.indexOf('SEMANTIC_IN_USE');
    expect(anchor).toBeGreaterThan(-1);
    expect(ERROR_CODES.slice(anchor)).toEqual([
      'SEMANTIC_IN_USE',
      'SERIAL_CONFLICT',
      'NOT_A_GIT_WORKTREE',
      'EVIDENCE_GATE_UNMET',
      'HEAL_ESCALATION_REQUIRED',
      'CHANNEL_EXHAUSTED',
      'PREFLIGHT_FAILED',
      'PARITY_EQUIVALENCE_INVALID',
      'AUTH_SESSION_SEED_INVALID',
      'AUTH_SESSION_STORAGE_EMPTY',
      'AUTH_SESSION_ORIGIN_MISMATCH',
    ]);
    expect(ERROR_CODES).toHaveLength(66);
    expect(ERROR_HTTP_STATUS.PREFLIGHT_FAILED).toBe(422);
  });

  it('文案必须说清「没有创建运行，不是用例失败」', () => {
    expect(PREFLIGHT_FAILED_MESSAGE).toContain('未创建运行');
    expect(PREFLIGHT_FAILED_MESSAGE).toContain('不是用例失败');
  });

  it('预检相关的审计动作追加在末尾（override 留痕 + 检查根来源留痕）', () => {
    // 只允许末尾追加：T14 之后多了一条 run.preflight-root（检查根来自 config/env 时留痕）
    expect(AUDIT_ACTIONS.slice(-2)).toEqual(['run.preflight-override', 'run.preflight-root']);
    expect(AUDIT_ACTIONS[AUDIT_ACTIONS.length - 1]).toBe('run.preflight-root');
    expect(AUDIT_ACTIONS).toHaveLength(34);
  });
});

describe('preflightSchema（plan §5 N6 形状）', () => {
  it('五条腿 + verdict + fixHints 的完整结果通过校验', () => {
    const parsed = preflightSchema.parse(PREFLIGHT);
    expect(parsed.repo.status).toBe('pass');
    expect(parsed.browser.matrix[0]?.probed).toBe(false);
    expect(parsed.verdict).toBe('pass');
  });

  it('腿状态 / 浏览器 / 代理 / verdict 都是封闭词表', () => {
    expect([...PREFLIGHT_LEG_STATUSES]).toEqual(['pass', 'fail', 'warn', 'skip']);
    expect([...PREFLIGHT_VERDICTS]).toEqual(['pass', 'fail']);
    expect([...PREFLIGHT_BROWSER_MODES]).toEqual(['headless', 'headed']);
    expect([...PREFLIGHT_PROXY_MODES]).toEqual(['system', 'direct']);
    expect([...PREFLIGHT_AUTH_STATUSES]).toEqual(['ready', 'expired', 'missing', 'skipped']);
    expect(preflightSchema.safeParse({ ...PREFLIGHT, verdict: 'maybe' }).success).toBe(false);
    expect(preflightSchema.safeParse({ ...PREFLIGHT, repo: { ...PREFLIGHT.repo, status: 'broken' } }).success).toBe(false);
    expect(
      preflightSchema.safeParse({
        ...PREFLIGHT,
        browser: { matrix: [{ ...PREFLIGHT.browser.matrix[0], proxy: 'smart' }], status: 'warn' },
      }).success,
    ).toBe(false);
    expect(preflightSchema.safeParse({ ...PREFLIGHT, extra: 1 }).success).toBe(false);
  });

  it('fixHints 的腿名也是封闭词表（拼错即拒）', () => {
    expect(preflightSchema.safeParse({ ...PREFLIGHT, fixHints: [{ leg: 'network', message: 'x' }] }).success).toBe(
      false,
    );
  });
});

describe('runOptions.preflight 与 Run.preflight 是可选增量', () => {
  it('缺省档位 enforce（可被 runOptions 覆盖）', () => {
    expect(PREFLIGHT_OPTIONS_DEFAULTS.mode).toBe('enforce');
    expect(resolvePreflightMode(undefined)).toBe('enforce');
    expect([...PREFLIGHT_MODES]).toEqual(['off', 'warn', 'enforce']);
    expect(resolvePreflightMode({ mode: 'off' })).toBe('off');
    expect(runOptionsSchema.parse({ preflight: { mode: 'warn' } }).preflight?.mode).toBe('warn');
    expect(runOptionsSchema.parse({}).preflight).toBeUndefined();
  });

  it('老数据（没有 preflight）照常通过；带上预检结论也能通过', () => {
    expect(runSchema.safeParse(RUN).success).toBe(true);
    expect(runSchema.safeParse({ ...RUN, preflight: PREFLIGHT }).success).toBe(true);
  });

  it('落库载体在 diagnostics.preflight（对外由服务层投影成 run.preflight）', () => {
    const diagnostics = runDiagnosticsSchema.parse({ ...RUN.diagnostics, preflight: PREFLIGHT });
    expect(diagnostics.preflight?.verdict).toBe('pass');
  });
});
