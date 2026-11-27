import { describe, expect, it } from 'vitest';
import type { NlSource, SemanticListItem, SemanticParam } from '../api/types.ts';
import {
  SEMANTIC_LIMITS,
  isSemanticDraft,
  semanticDeleteConflictLines,
  semanticNlBadge,
  semanticOptions,
  semanticUsageRows,
  summarizeSemanticParams,
  validateSemanticForm,
  validateSemanticParam,
} from './semantics.ts';

function nlSource(status: NlSource['status']): NlSource {
  return {
    text: '打开首页\n点击「登录」',
    status,
    sourceHash: 'abcdef0123456789',
    origin: null,
    generatorVersion: null,
    warnings: [],
    lines: [],
    updatedAt: '2026-11-27T02:00:00.000Z',
  };
}

function listItem(overrides: Partial<SemanticListItem> = {}): SemanticListItem {
  const base: SemanticListItem = {
    id: 'sem_1',
    name: '登录并进入首页',
    description: '',
    params: [],
    version: 1,
    createdAt: '2026-11-27T02:00:00.000Z',
    updatedAt: '2026-11-27T02:00:00.000Z',
    deletedAt: null,
    stepsCount: 3,
    paramsCount: 0,
    hasNl: false,
  };
  return { ...base, ...overrides };
}

describe('lib/semantics：表单与参数校验', () => {
  it('名称必填且有长度上限', () => {
    expect(validateSemanticForm({ name: '  ', description: '', params: [] })).toEqual([
      { path: 'name', message: '请填写业务语义名称' },
    ]);
    const tooLong = validateSemanticForm({
      name: 'x'.repeat(SEMANTIC_LIMITS.maxNameChars + 1),
      description: '',
      params: [],
    });
    expect(tooLong[0]?.message).toContain(String(SEMANTIC_LIMITS.maxNameChars));
    expect(validateSemanticForm({ name: '登录', description: '', params: [] })).toEqual([]);
  });

  it('参数名必须是安全标识符、不重复、数量受限', () => {
    const dup = validateSemanticForm({
      name: '登录',
      description: '',
      params: [
        { name: 'username', required: true },
        { name: 'username' },
      ],
    });
    expect(dup.some((error) => error.path === 'params[1].name' && error.message.includes('重复'))).toBe(true);

    const invalid = validateSemanticParam({ name: '1bad' }, 0);
    expect(invalid[0]?.path).toBe('params[0].name');
    expect(invalid[0]?.message).toContain('不合法');

    const tooMany = validateSemanticForm({
      name: '登录',
      description: '',
      params: Array.from({ length: SEMANTIC_LIMITS.maxParams + 1 }, (_, index) => ({
        name: `p${String(index)}`,
      })),
    });
    expect(tooMany.some((error) => error.path === 'params')).toBe(true);
  });

  it('参数说明与默认值有上限', () => {
    const errors = validateSemanticParam(
      {
        name: 'username',
        description: 'x'.repeat(SEMANTIC_LIMITS.maxParamDescriptionChars + 1),
        defaultValue: 'y'.repeat(SEMANTIC_LIMITS.maxArgValueChars + 1),
      },
      0,
    );
    expect(errors.map((error) => error.path)).toEqual(['params[0].description', 'params[0].defaultValue']);
  });

  it('参数摘要标注必填与默认值', () => {
    const params: SemanticParam[] = [
      { name: 'username', required: true },
      { name: 'welcome', defaultValue: '你好' },
    ];
    expect(summarizeSemanticParams(params)).toBe('username（必填），welcome=你好');
    expect(summarizeSemanticParams([])).toBe('无参数');
    expect(summarizeSemanticParams([], '不传参')).toBe('不传参');
  });
});

describe('lib/semantics：列表与状态', () => {
  it('NL 状态徽标覆盖 5 态与无 NL', () => {
    expect(semanticNlBadge(listItem()).label).toBe('无 NL');
    expect(semanticNlBadge(listItem({ hasNl: true, nl: nlSource('draft') }))).toMatchObject({
      label: 'NL 草稿',
      tone: 'neutral',
    });
    expect(semanticNlBadge(listItem({ hasNl: true, nl: nlSource('generating') })).tone).toBe('info');
    expect(semanticNlBadge(listItem({ hasNl: true, nl: nlSource('generated') })).tone).toBe('success');
    expect(semanticNlBadge(listItem({ hasNl: true, nl: nlSource('stale') })).label).toBe('NL 已过期');
    expect(semanticNlBadge(listItem({ hasNl: true, nl: nlSource('invalid') })).tone).toBe('danger');
  });

  it('草稿态判定：没有步骤', () => {
    expect(isSemanticDraft(listItem({ stepsCount: 0 }))).toBe(true);
    expect(isSemanticDraft(listItem({ stepsCount: 2 }))).toBe(false);
    expect(isSemanticDraft({ steps: [] })).toBe(true);
  });

  it('语义选项展示步数与参数数', () => {
    expect(semanticOptions([listItem({ stepsCount: 3, paramsCount: 2 })])).toEqual([
      { value: 'sem_1', label: '登录并进入首页（3 步 / 2 参数）' },
    ]);
    expect(semanticOptions([listItem({ stepsCount: 0 })])[0]?.label).toBe('登录并进入首页（0 步）');
  });
});

describe('lib/semantics：删除冲突与引用用量', () => {
  it('409 SEMANTIC_IN_USE 逐条列出引用用例', () => {
    const lines = semanticDeleteConflictLines({
      code: 'SEMANTIC_IN_USE',
      message: '业务语义仍被 2 个用例引用，无法删除：登录用例、下单用例',
      httpStatus: 409,
      details: [
        { path: 'cases[case_1]', message: '用例「登录用例」引用了该语义（步骤：st_1, st_2）' },
        { path: 'cases[case_2]', message: '用例「下单用例」引用了该语义（步骤：st_9）' },
      ],
    });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('无法删除');
    expect(lines[1]).toContain('登录用例');
    expect(lines[2]).toContain('下单用例');
  });

  it('其它错误只回显 message', () => {
    expect(semanticDeleteConflictLines({ code: 'NOT_FOUND', message: '业务语义不存在或已删除' })).toEqual([
      '业务语义不存在或已删除',
    ]);
  });

  it('引用用量合并活跃与历史引用', () => {
    expect(semanticUsageRows(null)).toEqual([]);
    const rows = semanticUsageRows({
      active: [{ caseId: 'case_1', caseName: '登录用例', stepIds: ['st_1', 'st_2'] }],
      deleted: [{ caseId: 'case_2', caseName: '旧用例', stepIds: ['st_5'] }],
    });
    expect(rows).toEqual([
      { caseId: 'case_1', caseName: '登录用例', stepIds: 'st_1, st_2', deleted: false },
      { caseId: 'case_2', caseName: '旧用例', stepIds: 'st_5', deleted: true },
    ]);
  });
});
