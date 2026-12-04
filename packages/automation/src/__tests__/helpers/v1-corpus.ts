/**
 * v1 语料（回归黄金样本）：覆盖 v1 时代的全部 18 个动作、8 族定位器、数据集、业务语义、
 * 登录态 setup 模式与 code 模式。这些快照编译出的 spec 文本必须与**改动前逐字节一致**
 * （见 __tests__/compiler-golden.test.ts 与 golden/v1-spec.golden.json）。
 *
 * 维护纪律：只允许**追加**新语料；已提交的语料不得修改（改了就等于放弃那部分零回归保护）。
 */

import type { CaseSnapshot, CaseStep, SemanticSnapshot } from '../../types.ts';

export interface CorpusEntry {
  name: string;
  snapshot: CaseSnapshot;
  /** 登录态 setup 模式的编译选项 */
  authSetup?: { statePath: string; indexedDB?: boolean };
}

function steps(list: CaseStep[]): CaseStep[] {
  return list;
}

const loginSemantic: SemanticSnapshot = {
  id: 'sem_login',
  name: '登录',
  version: 3,
  params: [
    { name: 'username', required: true },
    { name: 'password', required: true },
    { name: 'submitText', defaultValue: '登录' },
  ],
  steps: [
    { id: 'in_1', action: 'goto', url: 'http://127.0.0.1:4174/login' },
    { id: 'in_2', action: 'fill', target: { by: 'placeholder', text: '用户名' }, value: '{{username}}' },
    { id: 'in_3', action: 'fill', target: { by: 'placeholder', text: '密码' }, value: '{{password}}' },
    { id: 'in_4', action: 'expectVisible', target: { by: 'role', role: 'button', name: '{{submitText}}' } },
  ],
};

export const V1_CORPUS: readonly CorpusEntry[] = [
  {
    name: '01-base',
    snapshot: {
      caseId: 'case_base',
      name: '基础两步骤',
      mode: 'steps',
      code: null,
      tags: [],
      steps: steps([
        { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' },
        { id: 's2', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '演示站' } },
        { id: 's3', action: 'expectTitle', value: '演示站' },
        { id: 's4', action: 'expectURL', url: 'http://127.0.0.1:4174/**', exact: false },
      ]),
    },
  },
  {
    name: '02-targets',
    snapshot: {
      caseId: 'case_targets',
      name: '八族定位器',
      mode: 'steps',
      code: null,
      tags: [],
      steps: steps([
        { id: 's1', action: 'click', target: { by: 'role', role: 'button', name: '提交', exact: true } },
        { id: 's2', action: 'click', target: { by: 'role', role: 'heading', name: '演示站', level: 1 } },
        { id: 's3', action: 'click', target: { by: 'testId', testId: 'hello' } },
        { id: 's4', action: 'click', target: { by: 'label', text: '姓名' } },
        { id: 's5', action: 'click', target: { by: 'placeholder', text: '姓名' } },
        { id: 's6', action: 'click', target: { by: 'text', text: '提交', exact: true } },
        { id: 's7', action: 'click', target: { by: 'alt', text: '图片说明' } },
        { id: 's8', action: 'click', target: { by: 'title', text: '提示' } },
        { id: 's9', action: 'click', target: { by: 'css', selector: '#submit' } },
        { id: 's10', action: 'dblclick', target: { by: 'testId', testId: 'row' } },
        { id: 's11', action: 'check', target: { by: 'label', text: '同意' } },
        { id: 's12', action: 'uncheck', target: { by: 'label', text: '同意' } },
        { id: 's13', action: 'hover', target: { by: 'text', text: '更多' } },
        { id: 's14', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好', exact: false },
        { id: 's15', action: 'expectValue', target: { by: 'placeholder', text: '姓名' }, value: '张三', exact: false },
      ]),
    },
  },
  {
    name: '03-actions',
    snapshot: {
      caseId: 'case_actions',
      name: '动作全集（无数据集）',
      mode: 'steps',
      code: null,
      tags: [],
      steps: steps([
        { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/echo?name=张三' },
        { id: 's2', action: 'fill', target: { by: 'placeholder', text: '姓名' }, value: '张三' },
        { id: 's3', action: 'press', key: 'Enter' },
        { id: 's4', action: 'press', key: 'Tab', target: { by: 'placeholder', text: '姓名' } },
        { id: 's5', action: 'select', target: { by: 'label', text: '城市' }, value: '北京' },
        { id: 's6', action: 'waitFor' },
        { id: 's7', action: 'waitFor', state: 'attached' },
        { id: 's8', action: 'waitFor', target: { by: 'testId', testId: 'hello' }, state: 'visible' },
        { id: 's9', action: 'screenshot', fullPage: true },
        { id: 's10', action: 'setViewport', width: 1280, height: 720 },
      ]),
    },
  },
  {
    name: '04-timeouts',
    snapshot: {
      caseId: 'case_timeouts',
      name: '超时与等待',
      mode: 'steps',
      code: null,
      tags: [],
      steps: steps([
        { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/', timeoutMs: 15000 },
        { id: 's2', action: 'click', target: { by: 'testId', testId: 'hello' }, timeoutMs: 3000 },
        { id: 's3', action: 'fill', target: { by: 'placeholder', text: '姓名' }, value: '李四', timeoutMs: 5000 },
        { id: 's4', action: 'waitFor', target: { by: 'testId', testId: 'hello' }, state: 'hidden', timeoutMs: 2000 },
        { id: 's5', action: 'expectVisible', target: { by: 'testId', testId: 'hello' }, timeoutMs: 4000 },
        { id: 's6', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好', timeoutMs: 4000 },
        { id: 's7', action: 'screenshot', timeoutMs: 9000 },
      ]),
    },
  },
  {
    name: '05-dataset',
    snapshot: {
      caseId: 'case_dataset',
      name: '数据驱动',
      mode: 'steps',
      code: null,
      tags: ['回归'],
      columns: ['名字', 'base'],
      rows: [
        { rowIndex: 2, data: { 名字: '王五', base: 'http://127.0.0.1:4174' } },
        { rowIndex: 0, data: { 名字: '张三', base: 'http://127.0.0.1:4174' } },
      ],
      steps: steps([
        { id: 's1', action: 'goto', url: '{{base}}/echo?name={{名字}}' },
        { id: 's2', action: 'fill', target: { by: 'placeholder', text: '姓名' }, value: '前缀-{{名字}}' },
        { id: 's3', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，{{名字}}' },
      ]),
    },
  },
  {
    name: '06-semantic',
    snapshot: {
      caseId: 'case_semantic',
      name: '业务语义内联',
      mode: 'steps',
      code: null,
      tags: [],
      semantics: [loginSemantic],
      rows: [{ rowIndex: 0, data: { 用户名: 'zhangsan', 密码: 'secret' } }],
      steps: steps([
        {
          id: 's1',
          action: 'semantic',
          semanticId: 'sem_login',
          args: { username: '{{用户名}}', password: '{{密码}}' },
        },
        { id: 's2', action: 'screenshot' },
      ]),
    },
  },
  {
    name: '07-auth-setup',
    snapshot: {
      caseId: 'case_auth',
      name: '登录态采集',
      mode: 'steps',
      code: null,
      tags: [],
      steps: steps([
        { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/login' },
        { id: 's2', action: 'fill', target: { by: 'placeholder', text: '用户名' }, value: 'admin' },
        { id: 's3', action: 'click', target: { by: 'role', role: 'button', name: '登录' } },
      ]),
    },
    authSetup: { statePath: '/tmp/pw-auto/state.json', indexedDB: true },
  },
  {
    name: '08-code-mode',
    snapshot: {
      caseId: 'case_code',
      name: '原始代码模式',
      mode: 'code',
      code: [
        "import { test, expect } from '@playwright/test';",
        '',
        "test('原生用例', async ({ page }) => {",
        "  await page.goto('http://127.0.0.1:4174/');",
        "  await expect(page).toHaveTitle('演示站');",
        '});',
        '',
      ].join('\n'),
      tags: [],
      steps: [],
    },
  },
  {
    // v1 语义锁定：screenshot 即使带 target 也是**整页截图**（target 不参与发射，也不产生定位告警）。
    // 元素截图是独立动作 elementScreenshot（contracts 已收录；发射见 actionEmitters.elementScreenshotEmitter）。
    name: '09-screenshot-target',
    snapshot: {
      caseId: 'case_screenshot_target',
      name: '截图带目标（v1 语义：仍整页）',
      mode: 'steps',
      code: null,
      tags: [],
      steps: steps([
        { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' },
        { id: 's2', action: 'screenshot', target: { by: 'testId', testId: 'hello' }, fullPage: true, timeoutMs: 5000 },
        { id: 's3', action: 'screenshot', target: { by: 'css', selector: '#submit' } },
        { id: 's4', action: 'screenshot', target: { by: 'role', role: 'button', name: '提交' }, timeoutMs: 3000 },
      ]),
    },
  },
];
