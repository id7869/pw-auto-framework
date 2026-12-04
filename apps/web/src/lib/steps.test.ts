import { describe, expect, it } from 'vitest';
import { ACTION_GROUPS, STEP_ACTIONS, STEP_ACTIONS_V1, TARGET_OPS } from '../api/types.ts';
import type { Step } from '../api/types.ts';
import {
  SEMANTIC_ARG_KEY_PATTERN,
  STEP_ACTION_META,
  changeStepAction,
  createStep,
  defaultTarget,
  emptyTargetFor,
  missingRequiredSemanticArgs,
  moveStep,
  normalizeStep,
  normalizeSteps,
  normalizeTarget,
  removeStep,
  summarizeStep,
  summarizeTarget,
  syncSemanticArgs,
  undeclaredSemanticArgs,
  validateStep,
  validateSteps,
} from './steps.ts';

describe('lib/steps：动作元数据（生成物驱动）', () => {
  it('v1 18 个动作是前缀，全量动作都有元数据', () => {
    expect(STEP_ACTIONS.slice(0, STEP_ACTIONS_V1.length)).toEqual([...STEP_ACTIONS_V1]);
    // v2 增量个数随契约增长（t14 追加 elementScreenshot 后为 55）：只断言「有增量且无重复」，不写死数字
    expect(STEP_ACTIONS.length).toBeGreaterThan(STEP_ACTIONS_V1.length);
    expect(new Set(STEP_ACTIONS).size).toBe(STEP_ACTIONS.length);
    for (const action of STEP_ACTIONS) {
      const meta = STEP_ACTION_META[action];
      expect(meta.action).toBe(action);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.hint).toContain(meta.official);
      expect(ACTION_GROUPS).toContain(meta.group);
    }
  });

  it('22 条断言动作都支持 soft，v1 动作的官方签名保持可读', () => {
    const assertions = STEP_ACTIONS.filter((action) => STEP_ACTION_META[action].group === '断言');
    expect(assertions).toHaveLength(22);
    for (const action of assertions) expect(STEP_ACTION_META[action].soft).toBe(true);
    expect(STEP_ACTION_META.click.official).toBe('locator.click(options?)');
    expect(STEP_ACTION_META.rightclick.official).toContain("button: 'right'");
    expect(STEP_ACTION_META.setInputFiles.official).toBe('locator.setInputFiles(files)');
    expect(TARGET_OPS).toContain('frame');
  });

  it('新建步骤按元数据填充默认值', () => {
    expect(createStep('goto', [])).toMatchObject({ id: 'st_1', action: 'goto', url: '' });
    expect(createStep('press', [])).toMatchObject({ key: 'Enter', target: defaultTarget() });
    expect(createStep('waitFor', [])).toMatchObject({ state: 'visible' });
    expect(createStep('screenshot', [])).toMatchObject({ fullPage: false });
    expect(createStep('setViewport', [])).toMatchObject({ width: 1280, height: 720 });
    expect(createStep('expectText', [])).toMatchObject({ target: defaultTarget(), value: '' });
    expect(createStep('expectURL', [])).toMatchObject({ url: '', exact: false });
    // v2：新动作同样有合理默认值
    expect(createStep('rightclick', [])).toMatchObject({ action: 'rightclick', target: defaultTarget() });
    expect(createStep('setInputFiles', [])).toMatchObject({ action: 'setInputFiles', files: [], target: defaultTarget() });
    expect(createStep('apiRequest', [])).toMatchObject({ action: 'apiRequest', method: 'GET', url: '' });
    expect(createStep('route', [])).toMatchObject({ routeAction: 'fulfill' });
    expect(createStep('dialogHandle', [])).toMatchObject({ dialogAction: 'accept' });
  });

  it('步骤 ID 递增且稳定', () => {
    const first = createStep('click', []);
    const steps = [first];
    const second = createStep('click', steps);
    expect(first.id).toBe('st_1');
    expect(second.id).toBe('st_2');
    const third = createStep('click', [first, { ...second, id: 'st_7' }]);
    expect(third.id).toBe('st_8');
  });

  it('切换动作只保留新动作适用字段', () => {
    const step = { id: 'st_1', action: 'goto' as const, url: 'https://example.com', timeoutMs: 5000 };
    const next = changeStepAction(step, 'click');
    expect(next.action).toBe('click');
    expect(next.url).toBeUndefined();
    expect(next.target).toEqual(defaultTarget());
    expect(next.timeoutMs).toBe(5000);
  });

  it('切换动作：进入语义保留引用与实参，切走时丢弃', () => {
    const entered = changeStepAction({ id: 'st_1', action: 'click', target: defaultTarget() }, 'semantic');
    expect(entered.semanticId).toBe('');
    expect(entered.args).toEqual({});
    expect(entered.target).toBeUndefined();

    const withArgs = { ...entered, semanticId: 'sem_1', args: { username: '{{名字}}' } };
    const back = changeStepAction(withArgs, 'click');
    expect(back.semanticId).toBeUndefined();
    expect(back.args).toBeUndefined();
    expect(changeStepAction(withArgs, 'semantic').args).toEqual({ username: '{{名字}}' });
  });
});

describe('lib/steps：排序与删除', () => {
  const steps = [createStep('click', []), createStep('fill', []), createStep('expectVisible', [])];

  it('上移/下移', () => {
    const down = moveStep(steps, 0, 1);
    expect(down[0]?.action).toBe('fill');
    expect(down[1]?.action).toBe('click');
    expect(moveStep(steps, 0, -1).map((step) => step.action)).toEqual(steps.map((step) => step.action));
    expect(moveStep(steps, 2, 1)[2]?.action).toBe('expectVisible');
  });

  it('删除指定索引', () => {
    expect(removeStep(steps, 1).map((step) => step.action)).toEqual(['click', 'expectVisible']);
    expect(removeStep(steps, 9)).toHaveLength(3);
  });
});

describe('lib/steps：逐步骤校验（元数据驱动，api-contract §2.2）', () => {
  it('click 缺少目标', () => {
    const errors = validateStep({ id: 'st_1', action: 'click' }, 0);
    expect(errors[0]?.path).toBe('steps[0].target');
    expect(errors[0]?.message).toBe('第 1 步：缺少目标定位器');
  });

  it('fill 缺少值与目标', () => {
    const errors = validateStep({ id: 'st_1', action: 'fill', target: { by: 'testId', testId: '' } }, 1);
    expect(errors.some((error) => error.path === 'steps[1].target.testId')).toBe(true);
    expect(errors.some((error) => error.path === 'steps[1].value')).toBe(true);
  });

  it('goto 必须是 http/https，但允许 {{列}} 变量', () => {
    expect(validateStep({ id: 's', action: 'goto', url: 'ftp://x' }, 0)[0]?.message).toContain('http');
    expect(validateStep({ id: 's', action: 'goto', url: 'http://127.0.0.1:4174/' }, 0)).toEqual([]);
    expect(validateStep({ id: 's', action: 'goto', url: 'http://127.0.0.1:4174/?name={{名字}}' }, 0)).toEqual([]);
    expect(validateStep({ id: 's', action: 'goto', url: '' }, 0)[0]?.path).toBe('steps[0].url');
  });

  it('press 缺少键名', () => {
    expect(validateStep({ id: 's', action: 'press' }, 0)[0]?.path).toBe('steps[0].key');
  });

  it('setViewport 宽高范围 100~4096', () => {
    expect(validateStep({ id: 's', action: 'setViewport', width: 99, height: 720 }, 0)).toHaveLength(1);
    expect(validateStep({ id: 's', action: 'setViewport', width: 1280, height: 5000 }, 0)).toHaveLength(1);
    expect(validateStep({ id: 's', action: 'setViewport', width: 1280, height: 720 }, 0)).toEqual([]);
  });

  it('timeoutMs 范围 0~120000', () => {
    const valid = { by: 'testId' as const, testId: 'hello' };
    expect(validateStep({ id: 's', action: 'click', target: valid, timeoutMs: 200000 }, 0)[0]?.message).toContain('120000');
    expect(validateStep({ id: 's', action: 'click', target: valid, timeoutMs: 0 }, 0)).toEqual([]);
  });

  it('expectURL 可用 value 而不是 url；requireAny 给出中文提示', () => {
    expect(validateStep({ id: 's', action: 'expectURL', value: '**/login' }, 0)).toEqual([]);
    expect(validateStep({ id: 's', action: 'expectURL' }, 0)[0]).toMatchObject({
      path: 'steps[0].url',
      message: '第 1 步：请填写期望 URL 或匹配模式',
    });
  });

  it('v2：setInputFiles 至少一个文件、dragTo 需要终点、apiRequest 需要地址', () => {
    const fileErrors = validateStep(
      { id: 's', action: 'setInputFiles', target: { by: 'testId', testId: 'upload' }, files: [] },
      0,
    );
    expect(fileErrors.some((error) => error.path === 'steps[0].files')).toBe(true);
    expect(
      validateStep({ id: 's', action: 'setInputFiles', target: { by: 'testId', testId: 'upload' }, files: ['a.pdf'] }, 0),
    ).toEqual([]);

    const drag = validateStep({ id: 's', action: 'dragTo', target: { by: 'testId', testId: 'a' } }, 0);
    expect(drag.some((error) => error.message.includes('拖拽终点'))).toBe(true);

    const api = validateStep({ id: 's', action: 'apiRequest', method: 'GET' }, 0);
    expect(api.some((error) => error.path === 'steps[0].url')).toBe(true);
  });

  it('v2：pipeline 结构问题就地提示（空管道 / frame 之后禁用算子）', () => {
    const empty = validateStep(
      { id: 's', action: 'click', target: { by: 'pipeline', root: { by: 'testId', testId: 'x' }, ops: [] } },
      0,
    );
    expect(empty.some((error) => error.path === 'steps[0].target.ops' && error.message.includes('至少'))).toBe(true);

    const afterFrame = validateStep(
      {
        id: 's',
        action: 'click',
        target: {
          by: 'pipeline',
          root: { by: 'testId', testId: 'x' },
          ops: [{ op: 'frame', target: { by: 'css', selector: 'iframe' } }, { op: 'nth', index: 0 }],
        },
      },
      0,
    );
    expect(afterFrame.some((error) => error.message.includes('进入 iframe 后不能再用'))).toBe(true);

    const ok = validateStep(
      {
        id: 's',
        action: 'click',
        target: {
          by: 'pipeline',
          root: { by: 'role', role: 'listitem' },
          ops: [{ op: 'filter', hasText: '删除' }, { op: 'child', target: { by: 'css', selector: '.row' } }],
        },
      },
      0,
    );
    expect(ok).toEqual([]);
  });

  it('v1 动作拒绝 by:page 目标', () => {
    const errors = validateStep({ id: 's', action: 'click', target: { by: 'page' } }, 0);
    expect(errors[0]?.message).toBe('第 1 步：该动作的目标必须是元素定位器（不能是页面）');
  });

  it('重复步骤 ID 与超过 200 步被拒绝', () => {
    const duplicate = [createStep('click', []), createStep('click', [])];
    duplicate[1] = { ...duplicate[1]!, id: duplicate[0]!.id };
    const errors = validateSteps(duplicate);
    expect(errors.some((error) => error.path === 'steps[1].id')).toBe(true);

    const tooMany = Array.from({ length: 201 }, (_, index) => ({
      id: 'st_' + String(index + 1),
      action: 'click' as const,
      target: defaultTarget(),
    }));
    expect(validateSteps(tooMany).some((error) => error.path === 'steps')).toBe(true);
  });
});

describe('lib/steps：摘要与合同归一化', () => {
  it('目标摘要（v1 八族 + v2 新族）', () => {
    expect(summarizeTarget(undefined)).toBe('未设置目标');
    expect(summarizeTarget({ by: 'role', role: 'heading', name: '演示站' })).toContain('heading');
    expect(summarizeTarget({ by: 'testId', testId: 'hello' })).toContain('hello');
    expect(summarizeTarget({ by: 'css', selector: '#btn' })).toContain('#btn');
    expect(summarizeTarget({ by: 'label', text: '用户名' })).toContain('用户名');
    expect(summarizeTarget({ by: 'xpath', selector: '//div' })).toContain('XPath');
    expect(summarizeTarget({ by: 'page' })).toBe('页面');
    expect(summarizeTarget({ by: 'frame', name: 'pay' })).toContain('iframe');
    expect(
      summarizeTarget({
        by: 'pipeline',
        root: { by: 'role', role: 'listitem' },
        ops: [{ op: 'filter', hasText: '删除' }, { op: 'child', target: { by: 'css', selector: '.row' } }],
      }),
    ).toContain('过滤(含「删除」)');
  });

  it('步骤摘要包含关键参数', () => {
    expect(summarizeStep({ id: 's', action: 'goto', url: 'http://x' })).toContain('http://x');
    expect(summarizeStep({ id: 's', action: 'press', key: 'Enter' })).toContain('Enter');
    expect(summarizeStep({ id: 's', action: 'setViewport', width: 800, height: 600 })).toContain('800×600');
    expect(summarizeStep({ id: 's', action: 'setInputFiles', target: defaultTarget(), files: ['a', 'b'] })).toContain('2 个文件');
  });

  it('归一化剔除无关字段（Target additionalProperties:false）', () => {
    const role = normalizeStep({
      id: 'st_1',
      action: 'expectVisible',
      target: { by: 'role', role: 'heading', name: '', text: '脏数据', selector: '#x', exact: false, level: 2 },
    } as unknown as Step);
    expect(role.target).toEqual({ by: 'role', role: 'heading', level: 2 });

    const text = normalizeStep({
      id: 'st_2',
      action: 'click',
      target: { by: 'label', text: '用户名', selector: '#x', exact: true },
    } as unknown as Step);
    expect(text.target).toEqual({ by: 'label', text: '用户名', exact: true });
  });

  it('空定位器不会写进合同（避免 422）', () => {
    const normalized = normalizeStep({ id: 'st_1', action: 'expectVisible', target: { by: 'testId', testId: '   ' } });
    expect(normalized.target).toBeUndefined();
  });

  it('expectURL 的 value 归一化为 url，且只在该动作保留 exact', () => {
    const normalized = normalizeStep({
      id: 'st_1',
      action: 'expectURL',
      value: '**/login',
      exact: true,
      target: defaultTarget(),
    });
    expect(normalized.url).toBe('**/login');
    expect(normalized.value).toBeUndefined();
    expect(normalized.target).toBeUndefined();
    expect(normalized.exact).toBe(true);

    const valueStep = normalizeStep({
      id: 'st_2',
      action: 'expectValue',
      target: { by: 'testId', testId: 'x' },
      value: 'v',
      exact: true,
    });
    expect(valueStep.exact).toBeUndefined();
  });

  it('pipeline 归一化：去空白、丢空条件、递归处理子目标', () => {
    const normalized = normalizeTarget({
      by: 'pipeline',
      root: { by: 'role', role: ' listitem ', name: '' },
      ops: [
        { op: 'filter', hasText: ' 删除 ', hasNotText: '', has: { by: 'text', text: ' 订单 ' } },
        { op: 'child', target: { by: 'css', selector: ' .row ' } },
      ],
    });
    expect(normalized).toEqual({
      by: 'pipeline',
      root: { by: 'role', role: 'listitem' },
      ops: [
        { op: 'filter', hasText: ' 删除 ', has: { by: 'text', text: '订单' } },
        { op: 'child', target: { by: 'css', selector: '.row' } },
      ],
    });
  });

  it('v2 字段归一化：files/headers/targetTo 只保留有效内容', () => {
    const normalized = normalizeStep({
      id: 'st_1',
      action: 'setInputFiles',
      target: { by: 'testId', testId: 'upload' },
      files: [' a.pdf ', '  '],
    });
    expect(normalized.files).toEqual(['a.pdf']);

    const api = normalizeStep({
      id: 'st_2',
      action: 'apiRequest',
      method: 'POST',
      url: 'https://example.com/api',
      headers: { ' Content-Type ': 'application/json', '': 'drop' },
      body: '{}',
    });
    expect(api.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(api.body).toBe('{}');

    const drag = normalizeStep({
      id: 'st_3',
      action: 'dragTo',
      target: { by: 'testId', testId: 'a' },
      targetTo: { by: 'css', selector: ' .drop ' },
    });
    expect(drag.targetTo).toEqual({ by: 'css', selector: '.drop' });
  });

  it('emptyTargetFor 生成干净的定位器（含 v2 族）', () => {
    expect(emptyTargetFor('role')).toEqual({ by: 'role', role: '' });
    expect(emptyTargetFor('css')).toEqual({ by: 'css', selector: '' });
    expect(emptyTargetFor('text')).toEqual({ by: 'text', text: '' });
    expect(emptyTargetFor('xpath')).toEqual({ by: 'xpath', selector: '' });
    expect(emptyTargetFor('page')).toEqual({ by: 'page' });
    expect(emptyTargetFor('frame')).toEqual({ by: 'frame' });
    expect(emptyTargetFor('pipeline')).toEqual({ by: 'pipeline', root: defaultTarget(), ops: [] });
    expect(normalizeSteps([{ id: 's', action: 'goto', url: 'http://x' }])[0]?.url).toBe('http://x');
  });
});

describe('lib/steps：业务语义（v5 复用）', () => {
  const params = [
    { name: 'username', required: true },
    { name: 'welcome', required: false, defaultValue: '你好' },
  ];

  it('语义动作有「复用」分组元数据与默认值', () => {
    const meta = STEP_ACTION_META.semantic;
    expect(meta.group).toBe('复用');
    expect(meta.semantic).toBe(true);
    expect(meta.label).toBe('业务语义');
    expect(createStep('semantic', [])).toMatchObject({ id: 'st_1', action: 'semantic', semanticId: '', args: {} });
  });

  it('semanticId 必填；args 键必须是安全标识符', () => {
    expect(validateStep({ id: 's', action: 'semantic' }, 0)[0]).toMatchObject({
      path: 'steps[0].semanticId',
      message: '第 1 步：请选择被引用的业务语义',
    });
    expect(validateStep({ id: 's', action: 'semantic', semanticId: 'sem_1' }, 0)).toEqual([]);
    const bad = validateStep({ id: 's', action: 'semantic', semanticId: 'sem_1', args: { '1bad': 'x' } }, 2);
    expect(bad).toHaveLength(1);
    expect(bad[0]?.path).toBe('steps[2].args.1bad');
    expect(SEMANTIC_ARG_KEY_PATTERN.test('user_name2')).toBe(true);
    expect(SEMANTIC_ARG_KEY_PATTERN.test('2user')).toBe(false);
    expect(SEMANTIC_ARG_KEY_PATTERN.test('user-name')).toBe(false);
  });

  it('摘要展示语义名与实参（缺名时回落到 id）', () => {
    const step = { id: 's', action: 'semantic' as const, semanticId: 'sem_1', args: { username: '{{名字}}' } };
    expect(summarizeStep(step, '登录并进入首页')).toContain('登录并进入首页');
    expect(summarizeStep(step, '登录并进入首页')).toContain('username={{名字}}');
    expect(summarizeStep(step)).toContain('sem_1');
    expect(summarizeStep({ id: 's', action: 'semantic' })).toContain('未选择语义');
  });

  it('按声明参数对齐实参：保留已填、补默认、丢弃未声明', () => {
    const step = { id: 's', action: 'semantic' as const, semanticId: 'sem_1', args: { username: 'u', extra: 'x' } };
    expect(syncSemanticArgs(step, params).args).toEqual({ username: 'u', welcome: '你好' });
    expect(missingRequiredSemanticArgs({ ...step, args: { welcome: 'y' } }, params)).toEqual(['username']);
    expect(missingRequiredSemanticArgs({ ...step, args: { username: ' ' } }, params)).toEqual(['username']);
    expect(undeclaredSemanticArgs(step, params)).toEqual(['extra']);
    expect(syncSemanticArgs(step, []).args).toEqual({});
  });

  it('归一化保留 semanticId/args，空值不写入合同字段', () => {
    const normalized = normalizeStep({
      id: 's',
      action: 'semantic',
      semanticId: ' sem_1 ',
      args: { username: 'u', ' ': 'drop' },
      target: defaultTarget(),
      value: 'ignored',
    });
    expect(normalized).toEqual({ id: 's', action: 'semantic', semanticId: 'sem_1', args: { username: 'u' } });

    const empty = normalizeStep({ id: 's', action: 'semantic', semanticId: '  ', args: {} });
    expect(empty).toEqual({ id: 's', action: 'semantic' });
  });
});
