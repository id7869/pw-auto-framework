/**
 * 用例编辑器的「v2 载荷」一致性测试：
 * 用 UI 的校验 + 归一化函数生成 PATCH/POST 载荷，再用 contracts 的请求 schema 解析，
 * 证明「pipeline（filter+child）+ rightclick + setInputFiles + 运行配置」在 UI 上可编辑、可保存。
 *
 * 说明：真正的 HTTP 往返由 apps/api 的接口测试覆盖（PATCH If-Match + config），
 * 这里锁定的是**前端生成的载荷形态**——它变形就会在这里失败。
 */
import { describe, expect, it } from 'vitest';
import { createCaseRequestSchema, patchCaseRequestSchema } from '@pw-auto/contracts';
import type { Step, Target } from '../api/types.ts';
import type { CaseFormValues } from '../lib/validation.ts';
import { emptyCaseConfigForm, toCaseInput, toCasePatchInput, validateCaseForm } from '../lib/validation.ts';

const pipelineTarget: Target = {
  by: 'pipeline',
  root: { by: 'role', role: 'listitem' },
  ops: [
    { op: 'filter', hasText: '删除' },
    { op: 'child', target: { by: 'css', selector: '.row' } },
  ],
};

function v2Form(): CaseFormValues {
  const steps: Step[] = [
    { id: 'st_1', action: 'goto', url: 'http://127.0.0.1:4174/' },
    { id: 'st_2', action: 'rightclick', target: { by: 'testId', testId: 'menu' }, button: 'right' },
    {
      id: 'st_3',
      action: 'setInputFiles',
      target: { by: 'label', text: '上传文件' },
      files: ['fixtures/a.pdf', 'fixtures/b.pdf'],
    },
    { id: 'st_4', action: 'click', target: pipelineTarget, strictMode: 'first' },
  ];
  return {
    name: 'v2 组合用例',
    description: '',
    mode: 'steps',
    steps,
    code: '',
    tagsText: '@v2',
    status: 'active',
    config: {
      ...emptyCaseConfigForm(),
      projectsText: 'chromium',
      serial: true,
      tagsText: '@smoke',
      expectTimeoutMs: 5000,
    },
  };
}

describe('用例编辑器：UI 载荷通过服务端合同校验', () => {
  it('pipeline(filter+child) + rightclick + setInputFiles 属于合法 PATCH 载荷', () => {
    const form = v2Form();
    expect(validateCaseForm(form)).toEqual([]);

    const payload = toCasePatchInput(form);
    const parsed = patchCaseRequestSchema.parse(payload);
    expect(parsed.steps).toHaveLength(4);

    const rightclick = parsed.steps?.[1];
    expect(rightclick?.action).toBe('rightclick');
    // rightclick 不接受 button 字段（合同只为 click 定义），归一化必须丢掉它
    expect(rightclick?.button).toBeUndefined();

    const upload = parsed.steps?.[2];
    expect(upload?.files).toEqual(['fixtures/a.pdf', 'fixtures/b.pdf']);

    const click = parsed.steps?.[3];
    expect(click?.target).toMatchObject({
      by: 'pipeline',
      root: { by: 'role', role: 'listitem' },
      ops: [{ op: 'filter', hasText: '删除' }, { op: 'child', target: { by: 'css', selector: '.row' } }],
    });
    expect(click?.strictMode).toBe('first');

    expect(parsed.config).toMatchObject({ serial: true, projects: ['chromium'], tags: ['@smoke'] });
    expect(parsed.config?.expect).toEqual({ timeoutMs: 5000 });
  });

  it('同一份内容也能作为创建载荷（POST）', () => {
    const payload = toCaseInput(v2Form());
    const parsed = createCaseRequestSchema.parse(payload);
    expect(parsed.steps).toHaveLength(4);
    expect(parsed.config?.serial).toBe(true);
  });

  it('运行配置清空时提交 null（PATCH 语义：显式清空）', () => {
    const form = { ...v2Form(), config: emptyCaseConfigForm() };
    expect(toCasePatchInput(form).config).toBeNull();
    expect(patchCaseRequestSchema.parse(toCasePatchInput(form)).config).toBeNull();
  });
});
