import { describe, expect, it } from 'vitest';

import {
  compileCaseSnapshot,
  EVIDENCE_FIXTURE_BLOCK_LINES,
  EVIDENCE_FIXTURE_PREAMBLE_LINES,
  type CaseSnapshot,
} from '../index.ts';

function snapshot(overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_1',
    name: '演示用例',
    mode: 'steps',
    steps: [{ id: 's1', action: 'goto', url: 'http://127.0.0.1:1/' }],
    code: null,
    tags: [],
    ...overrides,
  };
}

describe('compiler · v3 serial（test.describe.configure({mode:\'serial\'})）', () => {
  it('顶层 case.serial=true → 编译产物含 test.describe.configure({ mode: \'serial\' })', async () => {
    const result = await compileCaseSnapshot(snapshot({ serial: true }));
    expect(result.ok).toBe(true);
    expect(result.specSource).toContain("  test.describe.configure({ mode: 'serial' });");
  });

  it('config.serial=true 与顶层 serial 逻辑或：任一为 true 即串行（等价 resolveCaseSerial）', async () => {
    const viaConfig = await compileCaseSnapshot(snapshot({ config: { serial: true } }));
    const viaTop = await compileCaseSnapshot(snapshot({ serial: true, config: { serial: false } }));
    for (const result of [viaConfig, viaTop]) {
      expect(result.ok).toBe(true);
      expect(result.specSource).toContain("test.describe.configure({ mode: 'serial' })");
    }
  });

  it('缺省（无 serial/config）不发射 configure —— 与 v2 输出逐字节一致', async () => {
    const result = await compileCaseSnapshot(snapshot());
    expect(result.ok).toBe(true);
    expect(result.specSource).not.toContain('describe.configure');
  });

  it('serial 与 retries/timeout 合并到同一 configure，键顺序固定', async () => {
    const result = await compileCaseSnapshot(snapshot({ serial: true, config: { retries: 2, timeoutMs: 9000 } }));
    expect(result.specSource).toContain("  test.describe.configure({ mode: 'serial', retries: 2, timeout: 9000 });");
  });

  it('serial 非布尔 → VALIDATION_FAILED（不静默忽略）', async () => {
    const result = await compileCaseSnapshot(snapshot({ serial: 'yes' as unknown as boolean }));
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('VALIDATION_FAILED');
    expect(result.errors[0]?.path).toBe('serial');
  });
});

describe('compiler · v3 证据包 fixture 注入', () => {
  it('启用证据包 → 内联 test.extend + { auto: true } + fs/path 导入', async () => {
    const result = await compileCaseSnapshot(snapshot(), { evidence: true });
    expect(result.ok).toBe(true);
    const source = result.specSource as string;
    expect(source).toContain("import { test as pwAutoBaseTest, expect } from '@playwright/test';");
    expect(source).toContain("import fs from 'node:fs';");
    expect(source).toContain("import path from 'node:path';");
    expect(source).toContain('const test = pwAutoBaseTest.extend({');
    expect(source).toContain('{ auto: true },');
    // 仍然是 test.describe/test(...)：扩展后的对象沿用 test 名字，用例代码零改动
    expect(source).toContain('test.describe("演示用例"');
    // 证据采集三类 + 成功用例早退
    expect(source).toContain("page.locator('body').ariaSnapshot()");
    expect(source).toContain('if (testInfo.status === testInfo.expectedStatus) return;');
    expect(source).toContain("'evidence-aria'",);
    expect(source).toContain("'evidence-console'");
    expect(source).toContain("'evidence-network'");
    expect(source).toContain('testInfo.attach(entry[0]');
  });

  it('缺省不注入（黄金快照零回归）', async () => {
    const result = await compileCaseSnapshot(snapshot());
    expect(result.specSource).not.toContain('pwAutoBaseTest');
    expect(result.specSource).not.toContain("import fs from 'node:fs';");
    expect(result.specSource).toContain("import { test, expect } from '@playwright/test';");
  });

  it('code 模式不注入（用户自带规格）', async () => {
    const result = await compileCaseSnapshot(
      snapshot({ mode: 'code', code: "import { test } from '@playwright/test'; test('x', async () => {});", steps: [] }),
      { evidence: true },
    );
    expect(result.ok).toBe(true);
    expect(result.specSource).not.toContain('pwAutoBaseTest');
  });

  it('登录态 setup 文件不注入（预登录产物）', async () => {
    const result = await compileCaseSnapshot(snapshot(), {
      authSetup: { statePath: '/tmp/state.json' },
      evidence: true,
    });
    expect(result.ok).toBe(true);
    expect(result.specSource).not.toContain('pwAutoBaseTest');
    expect(result.specSource).toContain("import { test, test as setup, expect } from '@playwright/test';");
  });

  it('同一快照两次编译逐字节一致（确定性）', async () => {
    const first = await compileCaseSnapshot(snapshot({ serial: true }), { evidence: true });
    const second = await compileCaseSnapshot(snapshot({ serial: true }), { evidence: true });
    expect(first.specSource).toBe(second.specSource);
  });
});

describe('compiler · v3 证据包 preamble 行号映射（A20-9 行号对齐）', () => {
  it('specLineOffset：注入证据包 = preamble 行数，缺省 = 0', async () => {
    const withEvidence = await compileCaseSnapshot(snapshot(), { evidence: true });
    const withoutEvidence = await compileCaseSnapshot(snapshot());
    expect(withEvidence.specLineOffset).toBe(EVIDENCE_FIXTURE_PREAMBLE_LINES);
    expect(withoutEvidence.specLineOffset).toBe(0);
    // preamble = fixture 块行数 + import 增量(+2) + 块后空行(+1)
    expect(EVIDENCE_FIXTURE_PREAMBLE_LINES).toBe(EVIDENCE_FIXTURE_BLOCK_LINES + 3);
  });

  it('实测行差与 specLineOffset 完全一致（preview 行号 + 偏移 = 运行期行号）', async () => {
    const marker = "  test.describe.configure({ mode: 'serial' });";
    const withEvidence = await compileCaseSnapshot(snapshot({ serial: true }), { evidence: true });
    const withoutEvidence = await compileCaseSnapshot(snapshot({ serial: true }));
    const previewLine = (withoutEvidence.specSource as string)
      .split('\n')
      .findIndex((line) => line.includes(marker)) + 1;
    const runtimeLine = (withEvidence.specSource as string)
      .split('\n')
      .findIndex((line) => line.includes(marker)) + 1;
    expect(previewLine).toBeGreaterThan(0);
    expect(runtimeLine).toBeGreaterThan(0);
    expect(runtimeLine - previewLine).toBe(withEvidence.specLineOffset);
    expect(runtimeLine - previewLine).toBe(EVIDENCE_FIXTURE_PREAMBLE_LINES);
  });

  it('code 模式与登录态 setup 文件 specLineOffset 恒为 0（不注入 fixture）', async () => {
    const codeMode = await compileCaseSnapshot(
      snapshot({ mode: 'code', code: "test('x', async () => {});", steps: [] }),
      { evidence: true },
    );
    expect(codeMode.ok).toBe(true);
    expect(codeMode.specLineOffset).toBe(0);

    const setup = await compileCaseSnapshot(snapshot(), { authSetup: { statePath: '/tmp/state.json' }, evidence: true });
    expect(setup.ok).toBe(true);
    expect(setup.specLineOffset).toBe(0);
  });

  it('编译失败时 specLineOffset = 0（无产物）', async () => {
    const failed = await compileCaseSnapshot(snapshot({ serial: 'yes' as unknown as boolean }), { evidence: true });
    expect(failed.ok).toBe(false);
    expect(failed.specLineOffset).toBe(0);
  });
});
