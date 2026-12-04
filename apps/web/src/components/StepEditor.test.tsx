import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SemanticListItem, Step } from '../api/types.ts';
import { StepEditor } from './StepEditor.tsx';
import { STEP_ACTION_META, validateSteps } from '../lib/steps.ts';

const steps: Step[] = [
  { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/' },
  { id: 'st_2', action: 'expectVisible', target: { by: 'role', role: 'heading', name: '演示站' } },
  { id: 'st_3', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化' },
];

/** SSR 输出把引号转义成实体，这里还原成可读文本再断言 */
function textOf(html: string): string {
  return html.replace(/&quot;/gu, '"').replace(/&#x27;/gu, "'").replace(/&amp;/gu, '&');
}

describe('components/StepEditor（SSR 渲染）', () => {
  it('渲染三个步骤的动作、目标与值', () => {
    const output = renderToStaticMarkup(<StepEditor steps={steps} errors={[]} onChange={() => undefined} />);
    // 步骤标题用动作元数据的中文名（单一来源：contracts → step-meta.generated.ts）
    expect(output).toContain('第 1 步 · ' + STEP_ACTION_META.goto.label);
    expect(output).toContain('第 2 步 · ' + STEP_ACTION_META.expectVisible.label);
    expect(output).toContain('第 3 步 · ' + STEP_ACTION_META.expectText.label);
    expect(output).toContain('页面地址');
    expect(output).toContain('http://127.0.0.1:4174/');
    expect(output).toContain('定位方式');
    expect(output).toContain('heading');
    expect(output).toContain('演示站');
    expect(output).toContain('你好，自动化');
    expect(output).toContain('添加步骤');
    expect(output).toContain('上移');
    expect(output).toContain('下移');
    expect(output).toContain('删除');
  });

  it('空步骤给出引导文案', () => {
    const output = renderToStaticMarkup(<StepEditor steps={[]} errors={[]} onChange={() => undefined} />);
    expect(output).toContain('还没有步骤');
  });

  it('步骤校验错误就地展示（含第 N 步定位）', () => {
    const invalid: Step[] = [
      { id: 'st_1', action: 'fill', target: { by: 'testId', testId: 'hello' } },
      { id: 'st_2', action: 'goto', url: 'ftp://x' },
    ];
    const errors = validateSteps(invalid);
    const output = renderToStaticMarkup(<StepEditor steps={invalid} errors={errors} onChange={() => undefined} />);
    expect(output).toContain('该步骤需要修正');
    expect(output).toContain('第 1 步：请填写值');
    expect(output).toContain('第 2 步：页面地址必须以 http:// 或 https:// 开头');
  });

  it('必填目标缺失时提示补充，并展示动作说明', () => {
    const output = renderToStaticMarkup(
      <StepEditor steps={[{ id: 'st_1', action: 'click' }]} errors={[]} onChange={() => undefined} />,
    );
    expect(output).toContain('添加目标定位器（必填）');
    expect(output).toContain('官方 ' + STEP_ACTION_META.click.official);
  });

  it('v2：元数据渲染动作专属字段（右键 / 上传 / 请求）', () => {
    const v2Steps: Step[] = [
      { id: 'st_1', action: 'rightclick', target: { by: 'testId', testId: 'menu' } },
      { id: 'st_2', action: 'setInputFiles', target: { by: 'testId', testId: 'upload' }, files: ['a.pdf'] },
      { id: 'st_3', action: 'apiRequest', method: 'POST', url: 'https://example.com/api' },
    ];
    const output = textOf(renderToStaticMarkup(<StepEditor steps={v2Steps} errors={[]} onChange={() => undefined} />));
    expect(output).toContain("官方 locator.click({ button: 'right' })");
    expect(output).toContain('上传文件路径');
    expect(output).toContain('a.pdf');
    expect(output).toContain('请求头');
    expect(output).toContain('多个匹配时（strictMode，可选）');
  });

  it('v2：pipeline 目标由定位器构建器渲染并给出官方 API 预览', () => {
    const pipelineSteps: Step[] = [
      {
        id: 'st_1',
        action: 'click',
        target: {
          by: 'pipeline',
          root: { by: 'role', role: 'listitem' },
          ops: [
            { op: 'filter', hasText: '删除' },
            { op: 'child', target: { by: 'css', selector: '.row' } },
          ],
        },
      },
    ];
    const output = textOf(renderToStaticMarkup(<StepEditor steps={pipelineSteps} errors={[]} onChange={() => undefined} />));
    expect(output).toContain('目标定位器');
    expect(output).toContain('算子 1 · 过滤（filter）');
    expect(output).toContain('page.getByRole("listitem")');
  });

  it('禁用态下按钮与输入不可用', () => {
    const output = renderToStaticMarkup(<StepEditor steps={steps} errors={[]} onChange={() => undefined} disabled />);
    expect(output).toContain('disabled');
    expect(output).toContain('disabled=""');
  });
});

const semantics: SemanticListItem[] = [
  {
    id: 'sem_1',
    name: '登录并进入首页',
    description: '打开登录页、填写用户名、点击登录',
    params: [
      { name: 'username', required: true, description: '登录用户名' },
      { name: 'welcome', defaultValue: '你好' },
    ],
    version: 1,
    createdAt: '2026-11-27T02:00:00.000Z',
    updatedAt: '2026-11-27T02:00:00.000Z',
    deletedAt: null,
    stepsCount: 4,
    paramsCount: 2,
    hasNl: true,
  },
];

describe('components/StepEditor：业务语义行（v5）', () => {
  it('选择器 + 仅按已声明参数渲染入参 + 步数预览', () => {
    const semanticSteps: Step[] = [
      { id: 'st_1', action: 'semantic', semanticId: 'sem_1', args: { username: '{{名字}}' } },
    ];
    const output = renderToStaticMarkup(
      <StepEditor steps={semanticSteps} errors={[]} semantics={semantics} onChange={() => undefined} />,
    );
    expect(output).toContain('第 1 步 · 业务语义');
    expect(output).toContain('引用的业务语义');
    expect(output).toContain('登录并进入首页（4 步 / 2 参数）');
    // 只渲染已声明的两个参数，不渲染任意参数名
    expect(output).toContain('参数 username（必填）');
    expect(output).toContain('参数 welcome');
    expect(output).toContain('{{名字}}');
    expect(output).toContain('编译后展开 4 步');
    expect(output).not.toContain('参数 phone');
    // semantic 步骤没有 target 定位器
    expect(output).not.toContain('目标定位器');
  });

  it('缺少必填实参与多余实参给出提示', () => {
    const semanticSteps: Step[] = [
      { id: 'st_1', action: 'semantic', semanticId: 'sem_1', args: { extra: 'x' } },
    ];
    const output = renderToStaticMarkup(
      <StepEditor steps={semanticSteps} errors={[]} semantics={semantics} onChange={() => undefined} />,
    );
    expect(output).toContain('缺少必填实参：username');
    expect(output).toContain('存在未声明的实参：extra');
  });

  it('未选择语义时提示必填；没有可引用语义时给出业务语义页入口', () => {
    const output = renderToStaticMarkup(
      <StepEditor steps={[{ id: 'st_1', action: 'semantic' }]} errors={[]} semantics={[]} onChange={() => undefined} />,
    );
    expect(output).toContain('请选择业务语义');
    expect(output).toContain('还没有可引用的业务语义');
    expect(output).toContain('#/semantics');
  });

  it('引用已失效（不在列表中）时给出提示', () => {
    const output = renderToStaticMarkup(
      <StepEditor
        steps={[{ id: 'st_1', action: 'semantic', semanticId: 'sem_missing' }]}
        errors={[]}
        semantics={semantics}
        onChange={() => undefined}
      />,
    );
    expect(output).toContain('引用的业务语义不在列表中');
    expect(output).toContain('sem_missing');
  });
});
