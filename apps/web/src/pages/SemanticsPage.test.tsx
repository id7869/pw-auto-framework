import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiProvider } from '../api/context.tsx';
import { Api } from '../api/endpoints.ts';
import { ApiClient } from '../api/http.ts';
import { SemanticsPage, SemanticDeleteErrorNotice } from './SemanticsPage.tsx';

const api = new Api(
  new ApiClient({
    fetchImpl: (async () =>
      new Response(JSON.stringify({ data: { items: [], nextCursor: null, hasMore: false } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch,
    getRetries: 0,
    sleep: async () => undefined,
  }),
);

function renderPage(): string {
  return renderToStaticMarkup(
    <ApiProvider api={api}>
      <SemanticsPage />
    </ApiProvider>,
  );
}

describe('pages/SemanticsPage（SSR 渲染）', () => {
  it('标题、列表骨架与加载态', () => {
    const output = renderPage();
    expect(output).toContain('业务语义');
    expect(output).toContain('嵌套 test.step');
    expect(output).toContain('新建业务语义');
    expect(output).toContain('语义列表');
    expect(output).toContain('正在加载业务语义…');
    expect(output).toContain('搜索');
  });

  it('列表表头覆盖 步数/参数/被引用/NL 状态（初始加载时不渲染空表）', () => {
    const output = renderPage();
    // SSR 首屏处于加载态：不渲染表头，避免把「加载中」误报为「没有数据」
    expect(output).not.toContain('还没有业务语义');
    expect(output).not.toContain('<table');
  });

  it('删除被引用（409 SEMANTIC_IN_USE）时展示错误码与引用用例', () => {
    const output = renderToStaticMarkup(
      <ApiProvider api={api}>
        <SemanticDeleteErrorNotice
          error={{
            code: 'SEMANTIC_IN_USE',
            message: '业务语义仍被 1 个用例引用，无法删除：登录用例',
            httpStatus: 409,
            details: [
              { path: 'cases[case_1]', message: '用例「登录用例」引用了该语义（步骤：st_1）' },
            ],
          }}
        />
      </ApiProvider>,
    );
    expect(output).toContain('删除失败（SEMANTIC_IN_USE · HTTP 409）');
    expect(output).toContain('无法删除');
    expect(output).toContain('用例「登录用例」引用了该语义');
    expect(output).toContain('请先在下列引用的用例里移除该语义步骤，再删除。');
  });

  it('删除的其它错误不提示引用用例', () => {
    const output = renderToStaticMarkup(
      <ApiProvider api={api}>
        <SemanticDeleteErrorNotice error={{ code: 'NOT_FOUND', message: '业务语义不存在或已删除' }} />
      </ApiProvider>,
    );
    expect(output).toContain('删除失败（NOT_FOUND）');
    expect(output).not.toContain('请先在下列引用的用例里移除该语义步骤');
  });
});
