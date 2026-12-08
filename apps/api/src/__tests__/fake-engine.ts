/**
 * fake 执行引擎：只用于 apps/api 单测，不触碰 Playwright/浏览器/子进程。
 * 行为可控：正常返回、延迟、闸门（并发/取消测试）、挂起（超时测试）、抛错。
 *
 * 说明：类型按 `@pw-auto/automation` 当前公开接口（EngineRunResult 含 runId/diagnostics，
 * EngineRunItem 含 caseId，CompileResult 含 errors/specSource/specFileName/itemKeys）实现。
 */

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  CaseSnapshot,
  CompileResult,
  EngineRunArtifact,
  EngineRunItem,
  EngineRunRequest,
  EngineRunResult,
  ExecutionEngine,
} from '@pw-auto/automation';
import type { ItemOutcome } from '@pw-auto/contracts';

type EngineAttempt = EngineRunItem['attempts'][number];
type AttemptStatus = EngineAttempt['status'];

export interface FakeEngineState {
  outcome: ItemOutcome;
  failMessage: string;
  /** 失败时的官方 error.snippet（用于断言 attempt.error.snippet 透传） */
  failSnippet: string | null;
  exitCode: number;
  /** 覆盖 items（用于构造新增/消失项的回归场景） */
  itemKeys: string[] | null;
}

export interface FakeEngineConfig {
  delayMs?: number;
  gate?: boolean;
  hang?: boolean;
  rejectWith?: string;
  compile?: CompileResult;
  writeReport?: boolean;
  artifacts?: EngineRunArtifact[];
  /** 指定成员用例返回「引擎级 error」结果（模拟编译失败/无报告等），其余成员正常 */
  engineErrorByCase?: Record<string, { code: string; message: string }>;
  /** 指定成员用例直接抛错（模拟子进程/引擎异常） */
  caseRejectByCase?: Record<string, string>;
  /**
   * v3：在用例工作区落「快照基线文件」（相对路径，如 `__screenshots__/login.png`）。
   * 用于验证 updateSnapshots 门禁与 run_baseline_changes 台账，不引入真浏览器。
   * 支持 `{ path, content }` 形态：内容可控才能造出「覆盖已有基线且内容变化 → updated」场景。
   */
  snapshotFiles?: (string | { path: string; content?: string })[];
  /**
   * P1（plan §4.8）：失败尝试里的 test.step 轨迹（用于验证「按步骤聚合 flaky」）。
   * 只挂在失败那次尝试上（flaky = 先失败后通过，通过那次的步骤不是问题来源）。
   */
  failSteps?: { title: string; error?: string }[];
  /**
   * P1（plan §4.6）：模拟分片合并产物。只在分片 run（shard.total > 1）时生效，
   * 真的往工作区写 merged-report/index.html 并把它作为 artifact 返回（产物下载测试要用真实文件）。
   */
  mergedHtmlReport?: { partial?: boolean };
  state?: Partial<FakeEngineState>;
}

export interface FakeEngine extends ExecutionEngine {
  calls: EngineRunRequest[];
  /** 记录 compile 入参：用于断言「validate 是否把数据集列/行传给官方编译」（F2 回归） */
  compileCalls: { caseSnapshot: CaseSnapshot }[];
  cancelCalls: string[];
  state: FakeEngineState;
  /** 按 caseId 注入「引擎级 error」结果；可在用例创建之后写入（run 时读取） */
  engineErrors: Record<string, { code: string; message: string }>;
  /** 按 caseId 注入抛错；可在用例创建之后写入 */
  caseRejects: Record<string, string>;
  /**
   * t23：可变基线文件清单 —— 同一 api 实例里连续跑多次（造 added→updated→unchanged→removed）
   * 只需改这个数组，不必重启 api（台账在同一个 dataDir 的库里）。
   */
  snapshotFiles: (string | { path: string; content?: string })[];
  release(): void;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function hashOf(message: string | null): string {
  if (message === null || message.trim() === '') return '';
  return createHash('sha256').update(message).digest('hex');
}

function attemptOf(
  status: AttemptStatus,
  attempt: number,
  failMessage: string,
  failSnippet: string | null,
  failSteps: EngineAttempt['steps'] = [],
): EngineAttempt {
  const failed = status === 'failed' || status === 'timedOut';
  const error = failed
    ? {
        message: failMessage,
        ...(failSnippet === null ? {} : { snippet: failSnippet }),
        location: { file: 'fake.spec.ts', line: 10, column: 5 },
      }
    : null;
  return {
    attempt,
    status,
    durationMs: 8 + attempt,
    startTime: new Date().toISOString(),
    error,
    errorHash: hashOf(error?.message ?? null),
    // 步骤轨迹只出现在失败尝试上（通过尝试不携带“问题步骤”）
    steps: failed ? failSteps : [],
    attachments: [],
    stdout: '',
    stderr: '',
    truncated: false,
  };
}

function attemptsFor(
  outcome: ItemOutcome,
  failMessage: string,
  failSnippet: string | null,
  failSteps: EngineAttempt['steps'] = [],
): EngineAttempt[] {
  if (outcome === 'expected') return [attemptOf('passed', 0, failMessage, failSnippet)];
  if (outcome === 'skipped') return [attemptOf('skipped', 0, failMessage, failSnippet)];
  if (outcome === 'flaky') {
    return [
      attemptOf('failed', 0, failMessage, failSnippet, failSteps),
      attemptOf('passed', 1, failMessage, failSnippet),
    ];
  }
  if (outcome === 'unexpected') return [attemptOf('failed', 0, failMessage, failSnippet, failSteps)];
  if (outcome === 'missing') return [];
  return [attemptOf('interrupted', 0, failMessage, failSnippet)];
}

function buildItems(
  req: EngineRunRequest,
  state: FakeEngineState,
  failSteps: EngineAttempt['steps'] = [],
): EngineRunItem[] {
  const snapshot = req.caseSnapshot as CaseSnapshot & { rows?: { rowIndex: number; data: Record<string, unknown> }[] };
  const caseId = snapshot.caseId;
  const rows = snapshot.rows ?? [];
  const keys = state.itemKeys ?? (rows.length > 0 ? rows.map((row) => `${caseId}#row:${row.rowIndex}`) : [caseId]);
  return keys.map((itemKey, index) => {
    const rowIndex = itemKey.includes('#row:') ? Number(itemKey.split('#row:')[1]) : null;
    return {
      itemKey,
      caseId,
      title: `${snapshot.name}${rowIndex === null ? '' : ` [row:${rowIndex}]`}`,
      rowIndex,
      projectName: null,
      outcome: state.outcome,
      durationMs: 10 + index,
      attempts: attemptsFor(state.outcome, state.failMessage, state.failSnippet, failSteps),
    };
  });
}

function statsOf(items: EngineRunItem[]): EngineRunResult['stats'] {
  const stats = { expected: 0, unexpected: 0, flaky: 0, skipped: 0, durationMs: 0 };
  for (const item of items) {
    if (item.outcome === 'expected') stats.expected += 1;
    else if (item.outcome === 'unexpected') stats.unexpected += 1;
    else if (item.outcome === 'flaky') stats.flaky += 1;
    else stats.skipped += 1;
    stats.durationMs += item.durationMs;
  }
  return stats;
}

export function createFakeEngine(config: FakeEngineConfig = {}): FakeEngine {
  const calls: EngineRunRequest[] = [];
  const compileCalls: { caseSnapshot: CaseSnapshot }[] = [];
  const cancelCalls: string[] = [];
  const state: FakeEngineState = {
    outcome: 'expected',
    failMessage: '期望文本不匹配（fake 引擎）',
    failSnippet: null,
    exitCode: 0,
    itemKeys: null,
    ...config.state,
  };
  const pendingGates: (() => void)[] = [];
  // 失败步骤轨迹只构造一次（每次 run 复用同一份形状，避免结果不稳定）
  const fakeFailSteps: EngineAttempt['steps'] = (config.failSteps ?? []).map((step) => ({
    title: step.title,
    durationMs: 5,
    error: step.error ?? state.failMessage,
  }));
  let snapshotFiles: (string | { path: string; content?: string })[] = [...(config.snapshotFiles ?? [])];
  const engineErrors: Record<string, { code: string; message: string }> = { ...(config.engineErrorByCase ?? {}) };
  const caseRejects: Record<string, string> = { ...(config.caseRejectByCase ?? {}) };

  return {
    calls,
    compileCalls,
    cancelCalls,
    state,
    engineErrors,
    caseRejects,
    // 访问器形式：测试里直接赋值 engine.snapshotFiles 就能改下一次运行写什么
    get snapshotFiles() {
      return snapshotFiles;
    },
    set snapshotFiles(next: (string | { path: string; content?: string })[]) {
      snapshotFiles = next;
    },
    release(): void {
      for (const resolve of pendingGates.splice(0)) resolve();
    },
    async run(req, ctx): Promise<EngineRunResult> {
      calls.push(req);
      if (config.hang) {
        await sleep(60000, ctx.signal);
      }
      if (config.gate) {
        await new Promise<void>((resolve, reject) => {
          pendingGates.push(resolve);
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      }
      if (config.delayMs && config.delayMs > 0) await sleep(config.delayMs, ctx.signal);
      if (config.rejectWith !== undefined) throw new Error(config.rejectWith);

      const caseId = req.caseSnapshot.caseId;
      const caseReject = caseRejects[caseId];
      if (caseReject !== undefined) throw Object.assign(new Error(caseReject), { code: 'ENGINE_ERROR' });

      const forcedError = engineErrors[caseId];
      if (forcedError !== undefined) {
        return {
          runId: req.runId,
          status: 'error',
          exitCode: null,
          stats: { expected: 0, unexpected: 0, flaky: 0, skipped: 0, durationMs: 0 },
          items: [],
          artifacts: [],
          environment: {
            node: process.versions.node,
            playwright: '1.65.0',
            browser: 'chromium',
            os: `${process.platform}-${process.arch}`,
            timezone: 'Asia/Shanghai',
          },
          reportPath: '',
          error: {
            code: forcedError.code,
            message: forcedError.message,
            detail: { errors: [{ code: forcedError.code, message: forcedError.message }] },
          },
          diagnostics: {
            playwrightCliPath: 'fake/playwright-cli.js',
            command: [],
            specPath: null,
            reportPath: null,
            workspaceDir: req.workspaceDir,
            warnings: [forcedError.message],
            playwrightVersion: '1.65.0',
            browser: 'chromium',
            nodeVersion: process.versions.node,
            durationMs: 1,
          },
        };
      }

      // v3：模拟官方 --update-snapshots 写出的基线文件（真实路径与内容，供门禁/台账断言）
      for (const entry of snapshotFiles) {
        const relPath = typeof entry === 'string' ? entry : entry.path;
        const body = typeof entry === 'string' ? `fake-snapshot:${relPath}` : (entry.content ?? `fake-snapshot:${relPath}`);
        const absolute = join(req.workspaceDir, relPath);
        mkdirSync(dirname(absolute), { recursive: true });
        writeFileSync(absolute, body, 'utf8');
      }
      const items = buildItems(req, state, fakeFailSteps);
      const stats = statsOf(items);

      // P1（plan §4.6）：merged-report 的产出由测试显式打开（config.mergedHtmlReport）。
      // 注意：真实引擎只在**官方 shard 批模式**下合并（api 默认走 api 层切分、逐调用不传 shard，
      // 所以真实链路当前不会凭空产 merged-report）；这里用显式开关模拟「引擎产出了合并报告」，
      // 用来验证 api 侧的产物登记/下载链路。
      let mergedReportDir: string | null = null;
      const extraArtifacts: EngineRunArtifact[] = [];
      if (config.mergedHtmlReport !== undefined) {
        mergedReportDir = join(req.workspaceDir, 'merged-report');
        mkdirSync(mergedReportDir, { recursive: true });
        const html = '<html><body>merged report</body></html>';
        writeFileSync(join(mergedReportDir, 'index.html'), html, 'utf8');
        extraArtifacts.push({
          relPath: 'merged-report/index.html',
          kind: 'merged-html-report' as unknown as EngineRunArtifact['kind'],
          sizeBytes: Buffer.byteLength(html, 'utf8'),
          sha256: createHash('sha256').update(html).digest('hex'),
          contentType: 'text/html',
          fileName: 'index.html',
          itemKey: null,
          createdAt: new Date().toISOString(),
        });
      }
      const reportPath = join(req.workspaceDir, 'report.json');
      if (config.writeReport !== false) {
        writeFileSync(reportPath, JSON.stringify({ stats, items: items.map((item) => item.itemKey) }), 'utf8');
      }
      const status: EngineRunResult['status'] =
        state.outcome === 'unexpected' || state.outcome === 'flaky' ? 'failed' : 'passed';
      return {
        runId: req.runId,
        status,
        exitCode: state.exitCode,
        stats,
        items,
        artifacts: [...(config.artifacts ?? []), ...extraArtifacts],
        ...(mergedReportDir === null
          ? {}
          : {
              mergedHtmlReport: {
                dir: mergedReportDir,
                files: 1,
                partial: config.mergedHtmlReport?.partial === true,
              },
              ...(config.mergedHtmlReport?.partial === true ? { mergedPartial: true } : {}),
            }),
        environment: {
          node: process.versions.node,
          playwright: '1.65.0',
          browser: 'chromium',
          os: `${process.platform}-${process.arch}`,
          timezone: 'Asia/Shanghai',
        },
        reportPath,
        diagnostics: {
          playwrightCliPath: 'fake/playwright-cli.js',
          command: ['node', 'playwright', 'test', 'fake.spec.ts'],
          specPath: join(req.workspaceDir, 'specs', `${req.caseSnapshot.caseId}.spec.ts`),
          reportPath,
          workspaceDir: req.workspaceDir,
          warnings: [],
          playwrightVersion: '1.65.0',
          browser: 'chromium',
          nodeVersion: process.versions.node,
          durationMs: 12,
        },
      };
    },
    async cancel(runId: string): Promise<void> {
      cancelCalls.push(runId);
    },
    async compile(input): Promise<CompileResult> {
      compileCalls.push({ caseSnapshot: input.caseSnapshot });
      if (config.compile) return config.compile;
      const steps = Array.isArray(input.caseSnapshot.steps) ? input.caseSnapshot.steps.length : 0;
      const rows = Array.isArray(input.caseSnapshot.rows) ? input.caseSnapshot.rows.length : 0;
      return {
        ok: true,
        stepsCount: steps,
        rowsCount: rows,
        warnings: [],
        errors: [],
        specSource: '// fake spec',
        specFileName: `${input.caseSnapshot.caseId}.spec.ts`,
        itemKeys: [input.caseSnapshot.caseId],
      };
    },
  };
}