import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AutomationExecutionEngine, createEngine, type CaseSnapshot, type EngineRunOptions } from '../index.ts';
import { removeDirWithRetry } from './helpers/fs-cleanup.ts';
import { startFixtureServer, type FixtureServer } from './helpers/fixture-server.ts';

const UPLOAD_FILE = fileURLToPath(new URL('./helpers/v1-corpus.ts', import.meta.url));

interface Harness {
  server: FixtureServer;
  engine: AutomationExecutionEngine;
  workspaces: string[];
  workspace: () => string;
}

function baseOptions(overrides: EngineRunOptions = {}): EngineRunOptions {
  return {
    timeoutMs: 600_000,
    caseTimeoutMs: 60_000,
    retries: 0,
    workers: 1,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    headed: false,
    browser: 'chromium',
    failOnFlaky: false,
    ...overrides,
  };
}

function snapshotFor(steps: unknown[], overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_conformance',
    name: 'v2 一致性用例',
    mode: 'steps',
    steps,
    code: null,
    tags: [],
    ...overrides,
  };
}

describe('conformance · 真实 headless chromium 跑通 v2 动作', () => {
  let harness: Harness;

  beforeAll(async () => {
    const server = await startFixtureServer();
    const engine = createEngine() as AutomationExecutionEngine;
    const workspaces: string[] = [];
    harness = {
      server,
      engine,
      workspaces,
      workspace: () => {
        const dir = mkdtempSync(join(tmpdir(), 'pw-auto-conformance-'));
        workspaces.push(dir);
        return dir;
      },
    };
  });

  afterEach(async () => {
    for (const dir of harness.workspaces.splice(0)) {
      await removeDirWithRetry(dir);
    }
  });

  afterAll(async () => {
    await harness.engine.shutdown();
    await harness.server.close();
  });

  async function run(steps: unknown[], overrides: Partial<CaseSnapshot> = {}, options: EngineRunOptions = {}) {
    const baseUrl = 'http://127.0.0.1:' + harness.server.port;
    const caseSnapshot = snapshotFor(steps, { ...overrides, columns: ['base'], rows: [{ rowIndex: 0, data: { base: baseUrl } }] });
    const result = await harness.engine.run(
      {
        runId: 'run_' + randomUUID(),
        workspaceDir: harness.workspace(),
        dataRoot: tmpdir(),
        caseSnapshot,
        options: baseOptions(options),
      },
      { onPhase: () => {}, signal: new AbortController().signal, logger: () => {} },
    );
    return result;
  }

  function expectPassed(result: Awaited<ReturnType<typeof run>>): void {
    if (result.status !== 'passed') {
      const message = result.error?.message ?? result.diagnostics.warnings.join(' | ');
      const firstItem = result.items[0];
      throw new Error(
        '一致性用例未通过：status=' + result.status + ' exit=' + String(result.exitCode) + ' ' + message + ' item=' + JSON.stringify(firstItem ?? null),
      );
    }
  }

  it('右击 + 自定义菜单（rightclick）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/menu' },
      { id: 's2', action: 'rightclick', target: { by: 'testId', testId: 'target' } },
      { id: 's3', action: 'expectText', target: { by: 'testId', testId: 'menu' }, value: '菜单已打开' },
    ]);
    expectPassed(result);
    expect(result.stats.expected).toBe(1);
  }, 180_000);

  it('文件上传（setInputFiles 真实文件）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/upload' },
      { id: 's2', action: 'setInputFiles', target: { by: 'css', selector: 'input[type=file]' }, files: [UPLOAD_FILE] },
      { id: 's3', action: 'expectText', target: { by: 'testId', testId: 'result' }, value: 'v1-corpus.ts' },
    ]);
    expectPassed(result);
  }, 180_000);

  it('拖拽（dragTo 双定位器 + 真实 drop 事件）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/drag' },
      { id: 's2', action: 'dragTo', target: { by: 'testId', testId: 'src' }, targetTo: { by: 'testId', testId: 'dst' } },
      { id: 's3', action: 'expectText', target: { by: 'testId', testId: 'result' }, value: 'dropped' },
    ]);
    expectPassed(result);
  }, 180_000);

  it('网络拦截（route fulfill 生效）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/api' },
      {
        id: 's2',
        action: 'route',
        url: '**/api/mock',
        routeAction: 'fulfill',
        routeStatus: 200,
        routeBody: '{"mock":"stubbed"}',
        routeContentType: 'application/json',
      },
      { id: 's3', action: 'click', target: { by: 'testId', testId: 'fetch' } },
      { id: 's4', action: 'expectText', target: { by: 'testId', testId: 'out' }, value: '{"mock":"stubbed"}' },
      { id: 's5', action: 'unroute', url: '**/api/mock' },
    ]);
    expectPassed(result);
  }, 180_000);

  it('对话框（dialogHandle 一次性处理器，accept 带文本）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/dialog' },
      { id: 's2', action: 'dialogHandle', dialogAction: 'accept' },
      { id: 's3', action: 'click', target: { by: 'testId', testId: 'alert' } },
      { id: 's4', action: 'dialogHandle', dialogAction: 'accept', value: '输入值' },
      { id: 's5', action: 'click', target: { by: 'testId', testId: 'prompt' } },
      { id: 's6', action: 'expectText', target: { by: 'testId', testId: 'result' }, value: '输入值' },
    ]);
    expectPassed(result);
  }, 180_000);

  it('新标签页（newPage + switchPage + closePage）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/newtab' },
      { id: 's2', action: 'newPage' },
      { id: 's3', action: 'switchPage', tabIndex: 1 },
      { id: 's4', action: 'goto', url: '{{base}}/states' },
      { id: 's5', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '状态页' } },
      { id: 's6', action: 'closePage' },
      { id: 's7', action: 'switchPage', tabIndex: 0 },
      { id: 's8', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '新标签页' } },
    ]);
    expectPassed(result);
  }, 180_000);

  it('下载（waitForDownload + saveAs 到 testInfo.outputPath）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/download' },
      { id: 's2', action: 'waitForDownload', target: { by: 'testId', testId: 'dl' }, savePath: 'a.bin' },
      { id: 's3', action: 'expectVisible', target: { by: 'testId', testId: 'dl' } },
    ]);
    expectPassed(result);
  }, 180_000);

  it('存储（storageSave → cookiesClear → storageLoad 往返）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/cookie' },
      { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'cookie' }, value: 'auto=1' },
      { id: 's3', action: 'storageSave', path: 'state.json' },
      { id: 's4', action: 'cookiesClear' },
      { id: 's5', action: 'goto', url: '{{base}}/cookie-view' },
      { id: 's6', action: 'expectText', target: { by: 'testId', testId: 'cookie' }, value: '空' },
      { id: 's7', action: 'storageLoad', path: 'state.json' },
      { id: 's8', action: 'goto', url: '{{base}}/cookie-view' },
      { id: 's9', action: 'expectText', target: { by: 'testId', testId: 'cookie' }, value: 'auto=1' },
    ]);
    expectPassed(result);
  }, 180_000);

  it('iframe（pipeline 的 frame 根 + child 子定位器）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/iframe' },
      {
        id: 's2',
        action: 'click',
        target: {
          by: 'pipeline',
          root: { by: 'frame', name: 'inner' },
          ops: [{ op: 'child', target: { by: 'role', role: 'button', name: '内层按钮' } }],
        },
      },
      {
        id: 's3',
        action: 'expectText',
        target: {
          by: 'pipeline',
          root: { by: 'frame', name: 'inner' },
          ops: [{ op: 'child', target: { by: 'testId', testId: 'inner-result' } }],
        },
        value: 'clicked',
      },
    ]);
    expectPassed(result);
  }, 180_000);

  it('filter({hasText}) + role 状态断言', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/states' },
      {
        id: 's2',
        action: 'click',
        target: { by: 'pipeline', root: { by: 'css', selector: '.card' }, ops: [{ op: 'filter', hasText: '乙' }] },
      },
      { id: 's3', action: 'expectText', target: { by: 'testId', testId: 'out' }, value: '乙' },
      { id: 's4', action: 'expectUnchecked', target: { by: 'role', role: 'checkbox', name: '同意' } },
      { id: 's5', action: 'expectDisabled', target: { by: 'role', role: 'button', name: '禁用按钮' } },
    ]);
    expectPassed(result);
  }, 180_000);

  it('soft 断言失败不中断后续步骤（run=failed，但后续步骤仍执行成功）', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/states' },
      { id: 's2', action: 'expectVisible', target: { by: 'testId', testId: 'missing' }, soft: true },
      { id: 's3', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '状态页' } },
    ]);
    expect(result.status).toBe('failed');
    expect(result.stats.unexpected).toBe(1);
    const attempt = result.items[0]?.attempts[0];
    expect(attempt?.steps.length).toBeGreaterThanOrEqual(3);
    expect(attempt?.steps[1]?.error).not.toBeNull();
    expect(attempt?.steps[2]?.error).toBeNull();
  }, 180_000);

  it('apiRequest（request fixture）+ expectResponse', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/api' },
      { id: 's2', action: 'apiRequest', method: 'GET', url: '{{base}}/api/mock', expectedStatus: 200 },
      { id: 's3', action: 'click', target: { by: 'testId', testId: 'fetch-slow' } },
      { id: 's4', action: 'expectResponse', url: '**/api/slow', expectedStatus: 200 },
      { id: 's5', action: 'expectText', target: { by: 'testId', testId: 'out' }, value: '{"slow":true}' },
    ]);
    expectPassed(result);
  }, 180_000);

  it('取证（ariaSnapshot + attach + pdf）与 emulateMedia/expectCSS', async () => {
    const result = await run([
      { id: 's1', action: 'goto', url: '{{base}}/states' },
      { id: 's2', action: 'emulateMedia', colorScheme: 'dark' },
      { id: 's3', action: 'expectCSS', target: { by: 'css', selector: 'body' }, name: 'color', value: 'rgb(255, 255, 255)' },
      { id: 's4', action: 'ariaSnapshot', name: 'aria.yml' },
      { id: 's5', action: 'attach', attachName: 'note.txt', value: 'ok', contentType: 'text/plain' },
      { id: 's6', action: 'pdf', path: 'page.pdf' },
    ]);
    expectPassed(result);
    const attachmentNames = new Set(
      (result.items[0]?.attempts[0]?.attachments ?? []).map((attachment) => attachment.name),
    );
    expect(attachmentNames.has('note.txt')).toBe(true);
    expect(attachmentNames.has('aria.yml')).toBe(true);
  }, 180_000);
});
