import { describe, expect, it } from 'vitest';
import type { Target } from '../api/types.ts';
import { emptyOp, locatorIssues, previewLocator, previewTargetKind } from './locator-preview.ts';

describe('lib/locator-preview：官方 API 文本', () => {
  it('v1 八族逐族渲染', () => {
    expect(previewLocator({ by: 'role', role: 'button', name: '保存', exact: true })).toBe(
      'page.getByRole("button", { name: "保存", exact: true })',
    );
    expect(previewLocator({ by: 'role', role: 'heading', level: 2, checked: true })).toBe(
      'page.getByRole("heading", { level: 2, checked: true })',
    );
    expect(previewLocator({ by: 'testId', testId: 'hello' })).toBe('page.getByTestId("hello")');
    expect(previewLocator({ by: 'label', text: '用户名', exact: true })).toBe('page.getByLabel("用户名", { exact: true })');
    expect(previewLocator({ by: 'placeholder', text: '请输入' })).toBe('page.getByPlaceholder("请输入")');
    expect(previewLocator({ by: 'text', text: '欢迎' })).toBe('page.getByText("欢迎")');
    expect(previewLocator({ by: 'alt', text: '头像' })).toBe('page.getByAltText("头像")');
    expect(previewLocator({ by: 'title', text: '提示' })).toBe('page.getByTitle("提示")');
    expect(previewLocator({ by: 'css', selector: '#btn' })).toBe('page.locator("#btn")');
  });

  it('v2：xpath / page / frame', () => {
    expect(previewLocator({ by: 'xpath', selector: '//div[@id="x"]' })).toBe('page.locator("xpath=//div[@id=\\"x\\"]")');
    expect(previewLocator({ by: 'page' })).toBe('page');
    expect(previewLocator({ by: 'frame', name: 'pay' })).toBe('page.frameLocator("iframe[name=\\"pay\\"]")');
    expect(previewLocator({ by: 'frame', index: 2 })).toBe('page.locator("iframe").nth(2).contentFrame()');
    expect(previewLocator({ by: 'frame' })).toBe('page.frameLocator("iframe")');
    expect(
      previewLocator({ by: 'frame', target: { by: 'css', selector: 'iframe#pay' } }),
    ).toBe('page.locator("iframe#pay").contentFrame()');
  });

  it('pipeline：filter + child 生成官方链式表达', () => {
    const target: Target = {
      by: 'pipeline',
      root: { by: 'role', role: 'listitem' },
      ops: [{ op: 'filter', hasText: '删除' }, { op: 'child', target: { by: 'css', selector: '.row' } }],
    };
    expect(previewLocator(target)).toBe('page.getByRole("listitem").filter({ hasText: "删除" }).locator(".row")');
  });

  it('pipeline：nth / first / last / and / or / has / frame', () => {
    expect(
      previewLocator({ by: 'pipeline', root: { by: 'testId', testId: 'row' }, ops: [{ op: 'nth', index: 3 }] }),
    ).toBe('page.getByTestId("row").nth(3)');
    expect(
      previewLocator({ by: 'pipeline', root: { by: 'testId', testId: 'row' }, ops: [{ op: 'first' }, { op: 'last' }] }),
    ).toBe('page.getByTestId("row").first().last()');
    expect(
      previewLocator({
        by: 'pipeline',
        root: { by: 'role', role: 'listitem' },
        ops: [{ op: 'filter', has: { by: 'text', text: '订单' }, visible: true }],
      }),
    ).toBe('page.getByRole("listitem").filter({ visible: true, has: page.getByText("订单") })');
    expect(
      previewLocator({
        by: 'pipeline',
        root: { by: 'testId', testId: 'row' },
        ops: [{ op: 'and', target: { by: 'css', selector: '.active' } }],
      }),
    ).toBe('page.getByTestId("row").and(page.locator(".active"))');
    expect(
      previewLocator({
        by: 'pipeline',
        root: { by: 'testId', testId: 'card' },
        ops: [{ op: 'frame', target: { by: 'css', selector: 'iframe' } }],
      }),
    ).toBe('page.getByTestId("card").locator("iframe").contentFrame()');
  });

  it('产出类型与结构问题', () => {
    expect(previewTargetKind(undefined)).toBe('page');
    expect(previewTargetKind({ by: 'page' })).toBe('page');
    expect(previewTargetKind({ by: 'frame' })).toBe('frameLocator');
    expect(previewTargetKind({ by: 'testId', testId: 'x' })).toBe('locator');
    expect(
      previewTargetKind({
        by: 'pipeline',
        root: { by: 'testId', testId: 'x' },
        ops: [{ op: 'frame', target: { by: 'css', selector: 'iframe' } }],
      }),
    ).toBe('frameLocator');

    expect(locatorIssues({ by: 'pipeline', root: { by: 'testId', testId: 'x' }, ops: [] })).toContain(
      'pipeline 至少要有 1 个算子',
    );
    expect(locatorIssues({ by: 'pipeline', root: { by: 'page' }, ops: [{ op: 'first' }] })).toContain(
      'pipeline 的基准定位器不能是「页面」',
    );
    const afterFrame = locatorIssues({
      by: 'pipeline',
      root: { by: 'testId', testId: 'x' },
      ops: [{ op: 'frame', target: { by: 'css', selector: 'iframe' } }, { op: 'nth', index: 0 }],
    });
    expect(afterFrame.some((issue) => issue.includes('进入 iframe 后'))).toBe(true);
    expect(locatorIssues({ by: 'testId', testId: 'x' })).toEqual([]);
  });

  it('emptyOp 给出可直接编辑的默认算子', () => {
    expect(emptyOp('nth')).toEqual({ op: 'nth', index: 0 });
    expect(emptyOp('first')).toEqual({ op: 'first' });
    expect(emptyOp('filter')).toEqual({ op: 'filter', hasText: '' });
    expect(emptyOp('and')).toEqual({ op: 'and', target: { by: 'testId', testId: '' } });
    expect(emptyOp('frame')).toEqual({ op: 'frame', target: { by: 'testId', testId: '' } });
  });
});
