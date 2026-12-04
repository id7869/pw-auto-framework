import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Target } from '../api/types.ts';
import { LocatorBuilder } from './LocatorBuilder.tsx';

/** SSR 输出把引号转义成实体，这里还原成可读文本再断言 */
function textOf(html: string): string {
  return html.replace(/&quot;/gu, '"').replace(/&#x27;/gu, "'").replace(/&amp;/gu, '&');
}

const pipeline: Target = {
  by: 'pipeline',
  root: { by: 'role', role: 'listitem' },
  ops: [
    { op: 'filter', hasText: '删除' },
    { op: 'child', target: { by: 'css', selector: '.row' } },
  ],
};

describe('components/LocatorBuilder（SSR 渲染）', () => {
  it('渲染根定位族 + 算子链 + 官方 API 预览', () => {
    const html = renderToStaticMarkup(<LocatorBuilder target={pipeline} onChange={() => undefined} idPrefix="p" />);
    const text = textOf(html);
    expect(text).toContain('定位方式');
    expect(text).toContain('复合定位（推荐）');
    expect(text).toContain('基准定位器（pipeline 的 root）');
    expect(text).toContain('算子 1 · 过滤（filter）');
    expect(text).toContain('算子 2 · 子元素（locator）');
    expect(text).toContain('追加算子');
    expect(text).toContain('当前目标：');
    expect(text).toContain('page.getByRole("listitem").filter({ hasText: "删除" }).locator(".row")');
    expect(text).toContain('产出：元素（Locator）');
  });

  it('v1 定位族：角色状态筛选与官方预览', () => {
    const html = renderToStaticMarkup(
      <LocatorBuilder
        target={{ by: 'role', role: 'button', name: '保存', exact: true, checked: true }}
        onChange={() => undefined}
        idPrefix="p"
      />,
    );
    const text = textOf(html);
    expect(text).toContain('可访问名称（可选）');
    expect(text).toContain('已勾选（checked）');
    expect(text).toContain('page.getByRole("button", { name: "保存", exact: true, checked: true })');
  });

  it('filter 未填条件时给出「添加定位器」入口', () => {
    const html = renderToStaticMarkup(
      <LocatorBuilder
        target={{ by: 'pipeline', root: { by: 'testId', testId: 'card' }, ops: [{ op: 'filter' }] }}
        onChange={() => undefined}
        idPrefix="p"
      />,
    );
    const text = textOf(html);
    expect(text).toContain('包含子元素（has）：子定位器');
    expect(text).toContain('添加定位器');
    expect(text).toContain('page.getByTestId("card").filter({  })');
  });

  it('为空管道给出「至少需要 1 个算子」提示与预览', () => {
    const html = renderToStaticMarkup(
      <LocatorBuilder
        target={{ by: 'pipeline', root: { by: 'testId', testId: 'card' }, ops: [] }}
        onChange={() => undefined}
        idPrefix="p"
      />,
    );
    expect(textOf(html)).toContain('还没有算子');
    expect(textOf(html)).toContain('page.getByTestId("card")');
  });

  it('iframe 目标渲染 name/url/index 与预览', () => {
    const html = renderToStaticMarkup(
      <LocatorBuilder target={{ by: 'frame', name: 'pay' }} onChange={() => undefined} idPrefix="p" />,
    );
    const text = textOf(html);
    expect(text).toContain('iframe name（可选）');
    expect(text).toContain('page.frameLocator("iframe[name=\\"pay\\"]")');
    expect(text).toContain('产出：iframe（FrameLocator）');
  });
});
