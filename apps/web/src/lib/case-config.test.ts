import { describe, expect, it } from 'vitest';
import type { CaseFormValues } from './validation.ts';
import {
  buildCaseConfig,
  caseConfigToForm,
  emptyCaseConfigForm,
  toCaseInput,
  toCasePatchInput,
  validateCaseConfigForm,
  validateCaseForm,
} from './validation.ts';

function formWith(config: Partial<ReturnType<typeof emptyCaseConfigForm>>): CaseFormValues {
  return {
    name: '运行配置用例',
    description: '',
    mode: 'steps',
    steps: [{ id: 'st_1', action: 'click', target: { by: 'testId', testId: 'hello' } }],
    code: '',
    tagsText: '',
    status: 'active',
    config: { ...emptyCaseConfigForm(), ...config },
  };
}

describe('lib/validation：运行配置（v2）', () => {
  it('全空 = 不覆盖（config 为 null，校验无错误）', () => {
    expect(buildCaseConfig(formWith({}))).toBeNull();
    expect(validateCaseConfigForm(emptyCaseConfigForm())).toEqual([]);
    expect(toCaseInput(formWith({})).config).toBeNull();
    expect(toCasePatchInput(formWith({})).config).toBeNull();
  });

  it('完整配置生成合同形态（use / expect / projects / tags / annotations / serial）', () => {
    const config = buildCaseConfig(
      formWith({
        useText: '{"locale":"zh-CN","viewport":{"width":1}}',
        projectsText: 'chromium, firefox',
        timeoutMs: 120000,
        retries: 2,
        tagsText: '@smoke, @p0',
        testStatus: 'slow',
        serial: true,
        annotationsText: 'issue: JIRA-123\nslow',
        expectTimeoutMs: 5000,
        threshold: 0.01,
        maxDiffPixels: 20,
        maxDiffPixelRatio: 0.002,
      }),
    );
    // viewport 的对象取值不合法 → use 整体回落到空（由校验提示）
    expect(config).not.toBeNull();
    expect(config?.projects).toEqual(['chromium', 'firefox']);
    expect(config?.timeoutMs).toBe(120000);
    expect(config?.retries).toBe(2);
    expect(config?.tags).toEqual(['@smoke', '@p0']);
    expect(config?.testStatus).toBe('slow');
    expect(config?.serial).toBe(true);
    expect(config?.annotations).toEqual([{ type: 'issue', description: 'JIRA-123' }, { type: 'slow' }]);
    expect(config?.expect).toEqual({
      timeoutMs: 5000,
      toHaveScreenshot: { threshold: 0.01, maxDiffPixels: 20, maxDiffPixelRatio: 0.002 },
    });
    expect(config?.use).toBeUndefined();
  });

  it('use 合法时按白名单写入；非法 JSON / 未知键给出中文提示', () => {
    const ok = buildCaseConfig(formWith({ useText: '{"locale":"zh-CN","permissions":["geolocation"]}' }));
    expect(ok?.use).toEqual({ locale: 'zh-CN', permissions: ['geolocation'] });

    expect(validateCaseConfigForm(emptyCaseConfigForm()).length).toBe(0);
    const badJson = validateCaseConfigForm({ ...emptyCaseConfigForm(), useText: '{oops' });
    expect(badJson[0]?.path).toBe('config.use');
    expect(badJson[0]?.message).toContain('合法 JSON');

    const unknownKey = validateCaseConfigForm({ ...emptyCaseConfigForm(), useText: '{"token":"x"}' });
    expect(unknownKey[0]?.message).toContain('白名单');
  });

  it('数值边界：超时 / 重试 / 断言阈值', () => {
    const errors = validateCaseConfigForm({
      ...emptyCaseConfigForm(),
      timeoutMs: 10,
      retries: 9,
      expectTimeoutMs: 10,
      threshold: 2,
      maxDiffPixels: -1,
      maxDiffPixelRatio: 2,
    });
    const paths = errors.map((error) => error.path);
    expect(paths).toContain('config.timeoutMs');
    expect(paths).toContain('config.retries');
    expect(paths).toContain('config.expect.timeoutMs');
    expect(paths).toContain('config.expect.threshold');
    expect(paths).toContain('config.expect.maxDiffPixels');
    expect(paths).toContain('config.expect.maxDiffPixelRatio');
  });

  it('配置错误会随用例表单校验一起上报', () => {
    const errors = validateCaseForm(formWith({ retries: 9 }));
    expect(errors.some((error) => error.path === 'config.retries')).toBe(true);
  });

  it('caseConfigToForm 能还原已保存的配置（含 use JSON 文本）', () => {
    const form = caseConfigToForm({
      use: { locale: 'zh-CN' },
      projects: ['chromium'],
      timeoutMs: 60000,
      retries: 1,
      tags: ['@smoke'],
      testStatus: 'fixme',
      serial: true,
      annotations: [{ type: 'issue', description: 'A-1' }],
      expect: { timeoutMs: 3000, toHaveScreenshot: { threshold: 0.02 } },
    });
    expect(form.projectsText).toBe('chromium');
    expect(form.testStatus).toBe('fixme');
    expect(form.serial).toBe(true);
    expect(form.annotationsText).toBe('issue: A-1');
    expect(form.expectTimeoutMs).toBe(3000);
    expect(JSON.parse(form.useText)).toEqual({ locale: 'zh-CN' });
    expect(caseConfigToForm(null).useText).toBe('');
  });
});
