import { describe, expect, it } from 'vitest';
import {
  collectStepVariables,
  extractVariables,
  splitStepIssues,
  stepSchema,
  validateStepColumns,
  validateSteps,
  type Step,
} from '../index.ts';

function step(partial: Partial<Step> & { id: string; action: Step['action'] }): Step {
  return stepSchema.parse(partial);
}

describe('contracts/step 变量提取', () => {
  it('提取 {{列名}} 并去重', () => {
    expect(extractVariables('{{a}}/{{ b }}/{{a}}')).toEqual(['a', 'b']);
    expect(extractVariables('无变量')).toEqual([]);
    expect(extractVariables(undefined)).toEqual([]);
  });

  it('收集步骤内所有字段的变量（v2 深度扫描整步 JSON，顺序按 JSON 键序）', () => {
    const value = step({
      id: 'st_1',
      action: 'fill',
      target: { by: 'label', text: '{{labelText}}' },
      value: '{{name}}',
    });
    // v2 起改为递归深扫描：按 step 对象的键序走，target 在 value 之前
    expect(collectStepVariables(value)).toEqual(['labelText', 'name']);
  });
});

describe('contracts/step 语义校验', () => {
  it('合法步骤不报错', () => {
    const issues = validateSteps([
      step({ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/' }),
      step({ id: 'st_2', action: 'click', target: { by: 'role', role: 'button', name: '提交' } }),
      step({ id: 'st_3', action: 'expectVisible', target: { by: 'text', text: '成功' } }),
    ]);
    expect(issues).toEqual([]);
  });

  it('goto 缺 url / 非 http(s) 协议 → INVALID_STEP', () => {
    const missing = validateSteps([step({ id: 'st_1', action: 'goto' })]);
    expect(missing.map((issue) => issue.code)).toEqual(['INVALID_STEP']);
    const fileUrl = validateSteps([step({ id: 'st_1', action: 'goto', url: 'file:///etc/passwd' })]);
    expect(fileUrl[0]?.message).toContain('http/https');
  });

  it('含变量的 URL 不做协议预判（运行时按行值校验）', () => {
    const issues = validateSteps([step({ id: 'st_1', action: 'goto', url: '{{baseUrl}}/list' })]);
    expect(issues.filter((issue) => issue.code === 'INVALID_STEP')).toEqual([]);
  });

  it('fill 缺 target 与 value 各报一条', () => {
    const issues = validateSteps([step({ id: 'st_1', action: 'fill' })]);
    expect(issues.map((issue) => issue.path)).toEqual(['steps[0].target', 'steps[0].value']);
  });

  it('press 只需 key，target 可选', () => {
    expect(validateSteps([step({ id: 'st_1', action: 'press', key: 'Enter' })]).filter((i) => i.code === 'INVALID_STEP')).toEqual([]);
    expect(validateSteps([step({ id: 'st_1', action: 'press' })])[0]?.code).toBe('INVALID_STEP');
  });

  it('setViewport 缺宽高 → INVALID_STEP', () => {
    const issues = validateSteps([step({ id: 'st_1', action: 'setViewport', width: 800 })]);
    expect(issues[0]?.code).toBe('INVALID_STEP');
  });

  it('css 兜底定位只产生 CSS_SELECTOR 警告', () => {
    const issues = validateSteps([step({ id: 'st_1', action: 'click', target: { by: 'css', selector: '#submit' } })]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('CSS_SELECTOR');
    const split = splitStepIssues(issues);
    expect(split.errors).toEqual([]);
    expect(split.warnings).toHaveLength(1);
  });

  it('重复步骤 id → INVALID_STEP', () => {
    const issues = validateSteps([
      step({ id: 'st_1', action: 'goto', url: 'http://127.0.0.1:1/' }),
      step({ id: 'st_1', action: 'screenshot' }),
    ]);
    expect(issues.some((issue) => issue.code === 'INVALID_STEP' && issue.path === 'steps[1].id')).toBe(true);
  });

  it('引用不存在的数据列 → UNKNOWN_COLUMN', () => {
    const issues = validateStepColumns(
      [step({ id: 'st_1', action: 'fill', target: { by: 'label', text: '名称' }, value: '{{name}}' })],
      ['title'],
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('UNKNOWN_COLUMN');
    expect(issues[0]?.message).toContain('name');
  });

  it('引用存在的数据列不报错', () => {
    const issues = validateStepColumns(
      [step({ id: 'st_1', action: 'fill', target: { by: 'label', text: '名称' }, value: '{{name}}' })],
      ['name'],
    );
    expect(issues).toEqual([]);
  });

  it('未知动作被 schema 拒绝（不虚构官方 API 之外的语义）', () => {
    expect(stepSchema.safeParse({ id: 'st_1', action: 'scroll' }).success).toBe(false);
  });
});

describe('contracts/step v2：元数据驱动校验', () => {
  it('v1 的 18 个动作在最小合法输入下全部通过（零回归）', () => {
    const minimal: Array<Record<string, unknown>> = [
      { action: 'goto', url: 'http://127.0.0.1:4174/' },
      { action: 'click', target: { by: 'role', role: 'button', name: '提交' } },
      { action: 'dblclick', target: { by: 'text', text: '行' } },
      { action: 'fill', target: { by: 'label', text: '名称' }, value: 'x' },
      { action: 'press', key: 'Enter' },
      { action: 'select', target: { by: 'label', text: '类型' }, value: 'a' },
      { action: 'check', target: { by: 'role', role: 'checkbox' } },
      { action: 'uncheck', target: { by: 'role', role: 'checkbox' } },
      { action: 'hover', target: { by: 'text', text: '菜单' } },
      { action: 'waitFor', target: { by: 'text', text: '加载完成' } },
      { action: 'expectVisible', target: { by: 'text', text: '成功' } },
      { action: 'expectText', target: { by: 'text', text: '标题' }, value: '标题' },
      { action: 'expectValue', target: { by: 'label', text: '名称' }, value: 'x' },
      { action: 'expectURL', url: 'http://127.0.0.1:4174/list' },
      { action: 'expectTitle', value: '列表' },
      { action: 'screenshot' },
      { action: 'setViewport', width: 800, height: 600 },
      { action: 'semantic', semanticId: 'sem_login' },
    ];
    const steps = minimal.map((partial, index) => stepSchema.parse({ id: 'v1_' + index, ...partial }));
    expect(validateSteps(steps).filter((issue) => issue.code === 'INVALID_STEP')).toEqual([]);
  });

  it('strictMode 只接受 strict/first/last', () => {
    expect(stepSchema.parse({ id: 's1', action: 'click', target: { by: 'text', text: 'a' }, strictMode: 'first' }).strictMode).toBe('first');
    expect(stepSchema.safeParse({ id: 's1', action: 'click', target: { by: 'text', text: 'a' }, strictMode: 'any' }).success).toBe(false);
  });

  it('新动作：缺必填字段 / 枚举非法 / 数值越界逐条报 INVALID_STEP（元数据驱动）', () => {
    const missingFiles = validateSteps([step({ id: 's1', action: 'setInputFiles', target: { by: 'role', role: 'button' } })]);
    expect(missingFiles[0]?.code).toBe('INVALID_STEP');
    expect(missingFiles[0]?.path).toBe('steps[0].files');
    expect(missingFiles[0]?.message).toContain('files');

    // method 枚举由 schema 拦；这里用存量脏数据验证「元数据也能给出可读结论」
    const legacyMethod = { id: 's1', action: 'apiRequest', method: 'TRACE', url: 'http://127.0.0.1:1/x' } as unknown as Step;
    const badMethod = validateSteps([legacyMethod]);
    expect(badMethod[0]?.code).toBe('INVALID_STEP');
    expect(badMethod[0]?.message).toContain('method');

    const missingTimeout = validateSteps([step({ id: 's1', action: 'waitForTimeout' })]);
    expect(missingTimeout[0]?.message).toContain('timeoutMs');

    const missingDrop = validateSteps([step({ id: 's1', action: 'dragTo', target: { by: 'text', text: '卡片' } })]);
    expect(missingDrop[0]?.message).toContain('targetTo');

    const missingUrl = validateSteps([step({ id: 's1', action: 'expectURL' })]);
    expect(missingUrl[0]?.path).toBe('steps[0].url');
    expect(missingUrl[0]?.message).toContain('url 或 value');

    // 历史脏数据（schema 已拦，但存量数据仍要给出可读结论）
    const legacyCount = { id: 's1', action: 'expectCount', target: { by: 'role', role: 'row' }, count: 99999 } as unknown as Step;
    const badCount = validateSteps([legacyCount]);
    expect(badCount[0]?.code).toBe('INVALID_STEP');
    expect(badCount[0]?.message).toContain('count');
  });

  it('新动作的合法输入不产生 INVALID_STEP', () => {
    const steps = [
      step({ id: 'n1', action: 'rightclick', target: { by: 'role', role: 'button', name: '附件' } }),
      step({ id: 'n2', action: 'setInputFiles', target: { by: 'css', selector: 'input[type=file]' }, files: ['/tmp/a.pdf'] }),
      step({ id: 'n3', action: 'dragTo', target: { by: 'text', text: '卡片 A' }, targetTo: { by: 'text', text: '列 B' } }),
      step({ id: 'n4', action: 'dispatchEvent', target: { by: 'role', role: 'button' }, eventType: 'click' }),
      step({ id: 'n5', action: 'route', url: '**/api/version', routeAction: 'fulfill', routeStatus: 200, routeBody: '{}' }),
      step({ id: 'n6', action: 'dialogHandle', dialogAction: 'accept' }),
      step({ id: 'n7', action: 'switchPage', tabIndex: 1 }),
      step({ id: 'n8', action: 'storageSave', path: '.auth/state.json' }),
      step({ id: 'n9', action: 'emulateMedia', colorScheme: 'dark' }),
      step({ id: 'n10', action: 'apiRequest', method: 'POST', url: 'http://127.0.0.1:1/api', expectedStatus: 201 }),
      step({ id: 'n11', action: 'expectResponse', expectedStatus: 200 }),
      step({ id: 'n12', action: 'waitForLoadState', loadState: 'networkidle' }),
      step({ id: 'n13', action: 'expectScreenshot', target: { by: 'role', role: 'table' }, name: 'list' }),
      step({ id: 'n14', action: 'expectVisible', target: { by: 'text', text: '成功' }, soft: true, strictMode: 'first' }),
    ];
    expect(validateSteps(steps).filter((issue) => issue.code === 'INVALID_STEP')).toEqual([]);
  });

  it('深扫描收集 pipeline / files / headers 里的变量', () => {
    const value = step({
      id: 's1',
      action: 'setInputFiles',
      target: {
        by: 'pipeline',
        root: { by: 'css', selector: '[data-row="{{row}}"]' },
        ops: [{ op: 'filter', hasText: '{{keyword}}' }, { op: 'first' }],
      },
      files: ['/tmp/{{fileName}}'],
    });
    expect(collectStepVariables(value)).toEqual(['row', 'keyword', 'fileName']);
  });
});

describe('contracts/step v2：elementScreenshot（元素截图）', () => {
  it('带 target 通过；缺 target → INVALID_STEP（与 screenshot 的 optional 语义区分）', () => {
    const ok = step({
      id: 'shot_1',
      action: 'elementScreenshot',
      target: { by: 'testId', testId: 'hero' },
      fullPage: true,
      timeoutMs: 5000,
    });
    expect(validateSteps([ok]).filter((issue) => issue.code === 'INVALID_STEP')).toEqual([]);

    const missing = validateSteps([step({ id: 'shot_2', action: 'elementScreenshot' })]);
    expect(missing[0]?.code).toBe('INVALID_STEP');
    expect(missing[0]?.path).toBe('steps[0].target');
    expect(missing[0]?.message).toContain('target');

    // 整页截图仍是 screenshot：target 可选，即便给了 css 也只产生选择器告警（不是 INVALID_STEP）
    const pageShot = validateSteps([step({ id: 'shot_3', action: 'screenshot', target: { by: 'css', selector: '#hero' } })]);
    expect(pageShot.filter((issue) => issue.code === 'INVALID_STEP')).toEqual([]);
    expect(pageShot.map((issue) => issue.code)).toContain('CSS_SELECTOR');
  });

  it('stepSchema 接受 elementScreenshot 且拒绝非法字段', () => {
    expect(stepSchema.safeParse({ id: 's1', action: 'elementScreenshot', target: { by: 'role', role: 'img' } }).success).toBe(true);
    expect(stepSchema.safeParse({ id: 's1', action: 'elementScreenshot', target: { by: 'role', role: 'img' }, unknownField: 1 }).success).toBe(false);
  });
});

