import { describe, expect, it } from 'vitest';

import { AUTH_SETUP_BLOCKED_MESSAGE, parseJsonReport } from '../index.ts';
import type { JsonReport, JsonReportTestResult } from '../runner/jsonReport.ts';

const WORKSPACE = '/ws';
const resolveAttachmentRelPath = (): string | undefined => undefined;

interface TestSpecOptions {
  projectName: string;
  status: string;
  expectedStatus?: string;
  results?: JsonReportTestResult[];
  specOk?: boolean;
  title?: string;
}

function reportWith(tests: TestSpecOptions[], stats: Record<string, unknown> = {}): JsonReport {
  return {
    config: {},
    stats: {
      startTime: '2026-11-26T04:00:00.000Z',
      duration: 1000,
      expected: 0,
      unexpected: 1,
      flaky: 0,
      skipped: 1,
      ...stats,
    },
    errors: [],
    suites: [
      {
        title: 'case_1.spec.ts',
        specs: tests.map((test) => ({
          title: test.title ?? '用例',
          ok: test.specOk ?? true,
          tests: [
            {
              projectName: test.projectName,
              status: test.status,
              ...(test.expectedStatus === undefined ? {} : { expectedStatus: test.expectedStatus }),
              results: test.results ?? [],
            },
          ],
        })),
      },
    ],
  };
}

function parse(report: JsonReport) {
  return parseJsonReport(report, {
    caseId: 'case_1',
    workspaceDir: WORKSPACE,
    resolveAttachmentRelPath,
    expectedRowIndexes: [0],
    expectedItemKeys: ['case_1#row:0'],
  });
}

describe('runner/jsonReport · v4 报告口径（R1）', () => {
  it('setup 项目的 test 不计入 items/stats', () => {
    const parsed = parse(
      reportWith([
        { projectName: 'setup', status: 'unexpected', title: 'setup login', results: [{ retry: 0, status: 'failed', duration: 5, startTime: '2026-11-26T04:00:01.000Z', error: { message: 'Error: spike: setup failed' } }] },
        {
          projectName: 'pw-auto',
          status: 'expected',
          title: '业务用例 [row:0]',
          results: [{ retry: 0, status: 'passed', duration: 10, startTime: '2026-11-26T04:00:02.000Z' }],
        },
      ]),
    );
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.projectName).toBe('pw-auto');
    expect(parsed.items[0]?.outcome).toBe('expected');
    // stats 由 items 重算：setup 的那条 unexpected 不应出现
    expect(parsed.stats).toEqual({ expected: 1, unexpected: 0, flaky: 0, skipped: 0, durationMs: 1000 });
    expect(parsed.authBlockedItemKeys).toEqual([]);
  });

  it('『依赖失败跳过』→ 归因 AUTH_SETUP_FAILED，不得算作 skipped 通过', () => {
    const parsed = parse(
      reportWith([
        {
          projectName: 'pw-auto',
          status: 'skipped',
          expectedStatus: 'passed',
          results: [],
          specOk: true,
          title: '业务用例 [row:0]',
        },
      ]),
    );
    expect(parsed.authBlockedItemKeys).toEqual(['case_1#row:0']);
    const item = parsed.items[0];
    expect(item?.outcome).toBe('unexpected');
    expect(item?.attempts).toHaveLength(1);
    expect(item?.attempts[0]?.status).toBe('failed');
    expect(item?.attempts[0]?.error?.message).toBe(AUTH_SETUP_BLOCKED_MESSAGE);
    expect(item?.attempts[0]?.errorHash).toMatch(/^[0-9a-f]{64}$/);
    // 官方给的是 skipped:1，但重算后必须体现为 unexpected:1
    expect(parsed.stats).toEqual({ expected: 0, unexpected: 1, flaky: 0, skipped: 0, durationMs: 1000 });
  });

  it('真实 skip（有 results 或 expectedStatus=skipped）不误判为依赖失败', () => {
    const withResults = parse(
      reportWith([
        {
          projectName: 'pw-auto',
          status: 'skipped',
          expectedStatus: 'passed',
          specOk: true,
          results: [{ retry: 0, status: 'skipped', duration: 1, startTime: '2026-11-26T04:00:01.000Z' }],
          title: '运行时跳过 [row:0]',
        },
      ]),
    );
    expect(withResults.authBlockedItemKeys).toEqual([]);
    expect(withResults.items[0]?.outcome).toBe('skipped');
    expect(withResults.stats.skipped).toBe(1);

    const declaredSkip = parse(
      reportWith([
        {
          projectName: 'pw-auto',
          status: 'skipped',
          expectedStatus: 'skipped',
          specOk: true,
          results: [],
          title: '声明式跳过 [row:0]',
        },
      ]),
    );
    expect(declaredSkip.authBlockedItemKeys).toEqual([]);
    expect(declaredSkip.items[0]?.outcome).toBe('skipped');
  });

  it('spec.ok=false 的 skipped 不当作依赖失败（官方已明确失败）', () => {
    const parsed = parse(
      reportWith([
        {
          projectName: 'pw-auto',
          status: 'skipped',
          expectedStatus: 'passed',
          specOk: false,
          results: [],
          title: '异常跳过 [row:0]',
        },
      ]),
    );
    expect(parsed.authBlockedItemKeys).toEqual([]);
    expect(parsed.items[0]?.outcome).toBe('skipped');
  });
});
