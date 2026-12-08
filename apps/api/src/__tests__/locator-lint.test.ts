/**
 * 定位策略 lint（plan §4.14）：三档严重度（off/warn/error）+ 与 resolve-check 诊断共存不覆盖。
 *
 * 两层验证：
 * - 纯函数层：规则口径（nth 链长 / CSS 深度 / preferTestId / forbidBareText）与「文件:行」位置；
 * - HTTP 层：validate.locatorLint 三档在真实 run 链路里的行为（warn 不阻断、error 阻断、off 静默）。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { describeTarget, type Step, type Target } from '@pw-auto/contracts';
import { cssDepthOf, lintLocatorSteps, nthChainLengthOf } from '../services/locator-lint.ts';
import { type ResolveProbe } from '../services/resolve-check.ts';
import { createFakeEngine } from './fake-engine.ts';
import { call, cleanupDir, dataOf, errorCodeOf, startApi, waitFor, type ApiResponse, type TestApi } from './helpers.ts';

let api: TestApi | null = null;

afterEach(async () => {
  if (api) {
    await api.close();
    cleanupDir(api.dataDir);
    api = null;
  }
});

/** 3 级 nth/first/last 的 pipeline：超过缺省上限 2（且基准是 testId，不触发 preferTestId） */
const NTH_CHAIN_TARGET: Target = {
  by: 'pipeline',
  root: { by: 'testId', testId: 'row' },
  ops: [{ op: 'nth', index: 0 }, { op: 'first' }, { op: 'last' }],
};

/** 深度 5 的 CSS（超过缺省上限 4）+ 结构选择器（preferTestId 命中） */
const DEEP_CSS_TARGET: Target = { by: 'css', selector: '#app > div > ul > li > a' };

const GOTO_STEP = { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/list' };
const CLICK_FRAGILE = { id: 'st_2', action: 'click', target: NTH_CHAIN_TARGET };

type ErrorBody = { error: { code: string; message: string; details?: { path: string; message: string }[] } };
/** 建 run 的响应：成功有 data、失败有 error（测试里按场景取用，不做联合类型收窄） */
type RunBody = { data: Record<string, any>; error: ErrorBody['error'] };

/** 命中数按 describeTarget 文本配置；未配置的定位器一律视为唯一（count=1） */
function fakeProbe(counts: Record<string, number>, options: { reachable?: boolean } = {}): ResolveProbe {
  return {
    kind: 'fake',
    isAvailable: () => true,
    open: async () => options.reachable !== false,
    count: async (target: Target) => ({ count: counts[describeTarget(target)] ?? 1 }),
    close: async () => {},
  };
}

async function createCase(steps: unknown[], name = '定位 lint 用例'): Promise<string> {
  const response = await call<{ data: { id: string } }>(api!.baseUrl, 'POST', '/api/v1/cases', {
    name,
    mode: 'steps',
    steps,
  });
  expect(response.status).toBe(201);
  return dataOf(response).id;
}

async function createRun(body: unknown): Promise<ApiResponse<RunBody>> {
  return call<RunBody>(api!.baseUrl, 'POST', '/api/v1/runs', body);
}

async function waitTerminal(runId: string): Promise<Record<string, any>> {
  const response = await waitFor(
    () => call<{ data: Record<string, any> }>(api!.baseUrl, 'GET', `/api/v1/runs/${runId}`),
    (result) => ['passed', 'failed', 'cancelled', 'error'].includes(result.body.data.status),
    8000,
  );
  return response.body.data;
}

describe('lintLocatorSteps（纯函数口径）', () => {
  it('nth 链超限：actual/limit 与「文件:行」位置（NL 行号优先）', () => {
    const steps = [CLICK_FRAGILE] as unknown as Step[];
    // stepOrigin 的契约形状是 { [stepId]: { nlLine } }（contracts 的 stepOriginSchema）
    const findings = lintLocatorSteps(steps, null, { caseId: 'c1', stepOrigin: { st_2: { nlLine: 12 } } });
    const chain = findings.find((finding) => finding.rule === 'maxNthChain');
    expect(chain).toBeDefined();
    expect(chain!.actual).toBe(3);
    expect(chain!.limit).toBe(2);
    expect(chain!.code).toBe('LOCATOR_LINT_NTH_CHAIN');
    expect(chain!.location).toBe('c1:12');
    expect(chain!.suggestion).toContain('c1:12');
  });

  it('没有 NL 行号时退回 steps 下标（不猜行号）', () => {
    const findings = lintLocatorSteps([CLICK_FRAGILE] as unknown as Step[], null, { caseId: 'c1' });
    expect(findings.find((finding) => finding.rule === 'maxNthChain')!.location).toBe('c1:steps[0]');
  });

  it('CSS 深度只数顶层组合器（:has() / [attr] 里的内容不计）', () => {
    expect(cssDepthOf('#app > div > ul > li > a')).toBe(5);
    expect(cssDepthOf('div span')).toBe(2);
    expect(cssDepthOf('div:has(a b) span')).toBe(2);
    expect(cssDepthOf('[data-x="a b"]')).toBe(1);
    expect(nthChainLengthOf(NTH_CHAIN_TARGET)).toBe(3);
    expect(nthChainLengthOf({ by: 'testId', testId: 'x' })).toBe(0);
  });

  it('preferTestId 缺省开（css 告警）、forbidBareText 缺省关（显式开启才告警）', () => {
    const cssFindings = lintLocatorSteps([{ id: 'st_1', action: 'click', target: DEEP_CSS_TARGET }] as unknown as Step[], null);
    expect(cssFindings.map((finding) => finding.rule).sort()).toEqual(['maxCssDepth', 'preferTestId']);

    const textStep = [{ id: 'st_1', action: 'click', target: { by: 'text', text: '保存' } }] as unknown as Step[];
    expect(lintLocatorSteps(textStep, null).map((finding) => finding.rule)).not.toContain('forbidBareText');
    expect(lintLocatorSteps(textStep, { forbidBareText: true }).map((finding) => finding.rule)).toContain('forbidBareText');
  });

  it('case.locatorPolicy 能放宽/收紧阈值（maxNthChain=4、preferTestId=false）', () => {
    const steps = [CLICK_FRAGILE] as unknown as Step[];
    expect(lintLocatorSteps(steps, { maxNthChain: 4 }).find((finding) => finding.rule === 'maxNthChain')).toBeUndefined();
    const cssSteps = [{ id: 'st_1', action: 'click', target: DEEP_CSS_TARGET }] as unknown as Step[];
    const relaxed = lintLocatorSteps(cssSteps, { preferTestId: false, maxCssDepth: 8 });
    expect(relaxed).toHaveLength(0);
  });
});

describe('run 期 lint 三档严重度', () => {
  it('off：不产诊断、不阻断', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase([GOTO_STEP, CLICK_FRAGILE]);

    const created = await createRun({ target: { kind: 'case', caseId }, options: { validate: { locatorLint: 'off', resolveCheck: false } } });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);
    expect(run.status).toBe('passed');
    expect((run.diagnostics.warnings as string[]).join('\n')).not.toContain('LOCATOR_LINT');
  });

  it('warn（缺省）：产 warning 但不阻断', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase([GOTO_STEP, CLICK_FRAGILE]);

    const created = await createRun({ target: { kind: 'case', caseId }, options: { validate: { resolveCheck: false } } });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);
    expect(run.status).toBe('passed');
    const warnings = (run.diagnostics.warnings as string[]).join('\n');
    expect(warnings).toContain('LOCATOR_LINT_NTH_CHAIN');
    expect(warnings).toContain('不阻断');
  });

  it('error：422 阻断运行，并给出可执行的「文件:行」建议', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine });
    const caseId = await createCase([GOTO_STEP, CLICK_FRAGILE]);

    const rejected = await createRun({
      target: { kind: 'case', caseId },
      options: { validate: { locatorLint: 'error', resolveCheck: false } },
    });
    expect(rejected.status).toBe(422);
    const body = rejected.body as ErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details?.[0]?.path).toBe('steps[1]');
    const detail = body.error.details?.[0]?.message ?? '';
    expect(detail).toContain('LOCATOR_LINT_NTH_CHAIN');
    expect(detail).toContain('建议');
    expect(detail).toContain('steps[1]');
    // 阻断发生在建工作区之前：引擎一次都没被调用
    expect(engine.calls).toHaveLength(0);
  });
});

describe('lint 文案与明细数量一致（t27 / S3）', () => {
  /** 21 个脆弱步骤（每个 pipeline 连 3 级 nth）→ 21 条 finding，正好越过 20 条明细上限 */
  const manySteps = Array.from({ length: 21 }, (_, index) => ({
    id: `st_${index + 1}`,
    action: 'click',
    target: NTH_CHAIN_TARGET,
  }));

  it('warn：文案写明「仅列前 20 条，共 21 处」，明细恰好 20 条', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(manySteps);
    const created = await createRun({
      target: { kind: 'case', caseId },
      options: { validate: { resolveCheck: false } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);
    expect(run.status).toBe('passed');

    const warnings = run.diagnostics.warnings as string[];
    const header = warnings.find((line) => line.includes('定位策略 lint'))!;
    expect(header).toContain('产出 21 条建议');
    expect(header).toContain('明细仅列前 20 条，共 21 处');
    // 明细条数 = 20（与文案声明一致）
    const detailLines = warnings.filter((line) => line.includes('LOCATOR_LINT_NTH_CHAIN'));
    expect(detailLines).toHaveLength(20);
  });

  it('error：文案同样写明截断，且 details 恰好 20 条', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase(manySteps);
    const rejected = await createRun({
      target: { kind: 'case', caseId },
      options: { validate: { locatorLint: 'error', resolveCheck: false } },
    });
    expect(rejected.status).toBe(422);
    const body = rejected.body as ErrorBody;
    expect(body.error.message).toContain('拦下 21 处脆弱定位器');
    expect(body.error.message).toContain('明细仅列前 20 条，共 21 处');
    expect(body.error.details).toHaveLength(20);
  });

  it('不足 20 条时不出现截断说明（文案不误报）', async () => {
    api = await startApi({ engine: createFakeEngine() });
    const caseId = await createCase([{ id: 'st_1', action: 'click', target: NTH_CHAIN_TARGET }]);
    const created = await createRun({
      target: { kind: 'case', caseId },
      options: { validate: { resolveCheck: false } },
    });
    const run = await waitTerminal(created.body.data!.id as string);
    const header = (run.diagnostics.warnings as string[]).find((line) => line.includes('定位策略 lint'))!;
    expect(header).toContain('产出 1 条建议');
    expect(header).not.toContain('明细仅列前');
  });
});

describe('lint 与 resolve-check 诊断共存（互不覆盖）', () => {
  const AMBIGUOUS_TARGET: Target = { by: 'text', text: '保存成功' };
  const AMBIGUOUS_KEY = describeTarget(AMBIGUOUS_TARGET);
  const ambiguousStep = { id: 'st_2', action: 'expectVisible', target: AMBIGUOUS_TARGET };

  it('validate 响应里 diagnostics（resolve-check）与 warnings（lint）同时存在', async () => {
    api = await startApi({ engine: createFakeEngine(), resolveProbe: fakeProbe({ [AMBIGUOUS_KEY]: 5 }) });
    const caseId = await createCase([GOTO_STEP, ambiguousStep, { id: 'st_3', action: 'click', target: NTH_CHAIN_TARGET }]);

    const validated = await call<{ data: Record<string, any> }>(api.baseUrl, 'POST', `/api/v1/cases/${caseId}/validate`, {});
    expect(validated.status).toBe(200);
    const diagnostics = validated.body.data.diagnostics as Record<string, any>[];
    const warnings = validated.body.data.warnings as { code: string; message: string }[];

    // resolve-check 的诊断没有被 lint 顶掉
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.kind).toBe('AMBIGUOUS_TARGET');
    expect(diagnostics[0]!.stepIndex).toBe(1);
    // lint 的告警也在（各用各的 code）
    expect(warnings.map((warning) => warning.code)).toContain('LOCATOR_LINT_NTH_CHAIN');
  });

  it('run 期两套门禁互不影响：resolveCheck=false 时 lint 仍生效；locatorLint=off 时 resolve 门禁仍拦截', async () => {
    const engine = createFakeEngine();
    api = await startApi({ engine, resolveProbe: fakeProbe({ [AMBIGUOUS_KEY]: 5 }) });
    const caseId = await createCase([GOTO_STEP, ambiguousStep, { id: 'st_3', action: 'click', target: NTH_CHAIN_TARGET }]);
    // run 期的 resolve 门禁消费的是 **validate 期落库** 的诊断（不在建单时再起浏览器），
    // 所以先真跑一次 validate，才有 ④ 要断言的那份诊断
    const validated = await call<{ data: Record<string, any> }>(api.baseUrl, 'POST', `/api/v1/cases/${caseId}/validate`, {});
    expect(validated.status).toBe(200);
    expect((validated.body.data.diagnostics as unknown[]).length).toBe(1);

    // ① 关掉 resolve-check：lint（warn）仍留痕，且 options.validate.diagnostics 为空
    const created = await createRun({
      target: { kind: 'case', caseId },
      options: { validate: { resolveCheck: false } },
    });
    expect(created.status).toBe(202);
    const run = await waitTerminal(created.body.data!.id as string);
    expect(run.status).toBe('passed');
    expect((run.diagnostics.warnings as string[]).join('\n')).toContain('LOCATOR_LINT_NTH_CHAIN');
    expect(run.options.validate.diagnostics).toEqual([]);

    // ② 关掉 lint：resolve-check 门禁照旧拦截（lint=off 不等于把预检也关了）
    const blocked = await createRun({
      target: { kind: 'case', caseId },
      options: { validate: { locatorLint: 'off' } },
    });
    expect(blocked.status).toBe(422);
    const body = blocked.body as ErrorBody;
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(body.error.details?.[0]?.message).toContain('AMBIGUOUS_TARGET');
  });
});
