import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Case } from '../../api/types.ts';
import { StepReadOnlyTable } from './StepReadOnlyTable.tsx';

const caseItem: Case = {
  id: 'case_1',
  name: '登录用例',
  description: '',
  mode: 'steps',
  steps: [
    { id: 'st_1', action: 'click', target: { by: 'testId', testId: 'login' } },
    { id: 'st_2', action: 'semantic', semanticId: 'sem_1', label: '登录并进入首页', args: { username: '{{名字}}' } },
  ],
  tags: [],
  status: 'active',
  version: 2,
  createdAt: '2026-11-27T02:00:00.000Z',
  updatedAt: '2026-11-27T02:00:00.000Z',
  deletedAt: null,
};

describe('components/nl/StepReadOnlyTable（v5 语义步骤）', () => {
  it('语义步骤显示语义 id 与实参，而不是「未设置目标」', () => {
    const output = renderToStaticMarkup(<StepReadOnlyTable caseItem={caseItem} />);
    expect(output).toContain('业务语义');
    expect(output).toContain('业务语义 sem_1');
    expect(output).toContain('username={{名字}}');
    expect(output).toContain('登录并进入首页');
    expect(output).not.toContain('未设置目标');
  });
});
