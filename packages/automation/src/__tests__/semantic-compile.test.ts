import { describe, expect, it } from 'vitest';

import { buildAuthSetupSpec, compileCaseSnapshot } from '../index.ts';
import type { CaseSnapshot, CaseStep, SemanticSnapshot } from '../index.ts';

function snapshot(overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_1',
    name: '语义用例',
    mode: 'steps',
    steps: [],
    code: null,
    ...overrides,
  };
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
  ] satisfies CaseStep[],
};

describe('compiler/semantic · 多步骤组合内联', () => {
  it('semantic 步骤 → 父 box+params 步骤包住内部原子 test.step', async () => {
    const result = await compileCaseSnapshot(
      snapshot({
        semantics: [loginSemantic],
        rows: [{ rowIndex: 0, data: { 用户名: 'zhangsan', 密码: 'secret' } }],
        steps: [
          {
            id: 's1',
            action: 'semantic',
            semanticId: 'sem_login',
            args: { username: '{{用户名}}', password: '{{密码}}' },
          } satisfies CaseStep,
        ],
      }),
    );
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    // 报告口径不变：stepsCount 仍是顶层步骤数，itemKeys 仍是 caseId[#row]
    expect(result.stepsCount).toBe(1);
    expect(result.itemKeys).toEqual(['case_1#row:0']);
    const source = result.specSource ?? '';
    expect(source).toContain('await test.step("业务语义 登录", async () => {');
    expect(source).toContain(
      '}, { box: true, params: { semanticId: "sem_login", semanticName: "登录", semanticVersion: 3, args: { "password": "{{密码}}", "username": "{{用户名}}" } } });',
    );
    // 调用点参数（含列）编译；语义内部只用形参
    expect(source).toContain('const arg_username = String(row["用户名"]);');
    expect(source).toContain('const arg_password = String(row["密码"]);');
    expect(source).toContain('const arg_submitText = "登录";');
    expect(source).toContain('.fill(arg_username)');
    expect(source).toContain('.fill(arg_password)');
    expect(source).toContain('page.getByRole("button", { name: arg_submitText })');
    expect(source).not.toContain('row["username"]');
    // 内部原子步骤依旧是官方 test.step（可被报告还原为嵌套结构）
    expect(source).toContain('await test.step("步骤 2/4：填写", async () => {');
    expect(source).toContain('await test.step("步骤 4/4：断言可见", async () => {');
  });

  it('语义内部只认形参：引用数据集列在语义内报 INVALID_STEP（列只在调用点绑定）', async () => {
    const misuse: SemanticSnapshot = {
      id: 'sem_col',
      name: '误用列',
      version: 1,
      params: [{ name: 'username' }],
      steps: [{ id: 'in_1', action: 'fill', target: { by: 'placeholder', text: '用户名' }, value: '{{用户名}}' }],
    };
    const result = await compileCaseSnapshot(
      snapshot({
        semantics: [misuse],
        rows: [{ rowIndex: 0, data: { 用户名: 'zhangsan' } }],
        steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_col', args: { username: '{{用户名}}' } }],
      }),
    );
    expect(result.ok).toBe(false);
    const error = result.errors.find((item) => item.code === 'INVALID_STEP');
    expect(error?.path).toBe('steps[0].steps[0].value');
    expect(error?.message).toContain('未声明');
  });

  it('optional（required:false）但无 defaultValue：调用点省略同样报 SEMANTIC_PARAM_MISSING（统一口径）', async () => {
    const optionalNoDefault: SemanticSnapshot = {
      id: 'sem_opt',
      name: '可选无默认',
      version: 1,
      params: [{ name: 'note', required: false }],
      steps: [{ id: 'in_1', action: 'goto', url: 'http://127.0.0.1:4174/' }],
    };
    const omitted = await compileCaseSnapshot(
      snapshot({
        semantics: [optionalNoDefault],
        steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_opt' }],
      }),
    );
    expect(omitted.ok).toBe(false);
    const error = omitted.errors.find((item) => item.code === 'SEMANTIC_PARAM_MISSING');
    expect(error?.path).toBe('steps[0].args.note');
    expect(error?.message).toContain('note');
    // required:false 只影响文案（不带「必填」），不影响「必须有实参或 defaultValue」的口径
    expect(error?.message).not.toContain('必填');

    // 显式传空串则合法（参数值本身允许为空字符串）
    const supplied = await compileCaseSnapshot(
      snapshot({
        semantics: [optionalNoDefault],
        steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_opt', args: { note: '' } }],
      }),
    );
    expect(supplied.errors).toEqual([]);
    expect(supplied.ok).toBe(true);
    expect(supplied.specSource ?? '').toContain('const arg_note = "";');
  });

  it('缺必填（无 defaultValue）参数 → SEMANTIC_PARAM_MISSING；未声明键 → warning', async () => {
    const missing = await compileCaseSnapshot(
      snapshot({
        semantics: [loginSemantic],
        steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_login', args: { password: 'p' } }],
      }),
    );
    expect(missing.ok).toBe(false);
    const error = missing.errors.find((item) => item.code === 'SEMANTIC_PARAM_MISSING');
    expect(error?.path).toBe('steps[0].args.username');
    expect(error?.message).toContain('username');

    const extra = await compileCaseSnapshot(
      snapshot({
        semantics: [loginSemantic],
        steps: [
          {
            id: 's1',
            action: 'semantic',
            semanticId: 'sem_login',
            args: { username: 'u', password: 'p', nickname: 'n' },
          },
        ],
      }),
    );
    expect(extra.ok).toBe(true);
    expect(extra.warnings.map((warning) => warning.code)).toContain('SEMANTIC_ARG_UNDECLARED');
    expect(extra.specSource ?? '').not.toContain('arg_nickname');
  });

  it('环 → SEMANTIC_CYCLE', async () => {
    const cycleA: SemanticSnapshot = {
      id: 'sem_a',
      name: 'A',
      version: 1,
      params: [],
      steps: [{ id: 'a_1', action: 'semantic', semanticId: 'sem_b' }],
    };
    const cycleB: SemanticSnapshot = {
      id: 'sem_b',
      name: 'B',
      version: 1,
      params: [],
      steps: [{ id: 'b_1', action: 'semantic', semanticId: 'sem_a' }],
    };
    const result = await compileCaseSnapshot(
      snapshot({ semantics: [cycleA, cycleB], steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_a' }] }),
    );
    expect(result.ok).toBe(false);
    expect(result.errors.map((item) => item.code)).toContain('SEMANTIC_CYCLE');
  });

  it('嵌套深度 > 3 → SEMANTIC_DEPTH_EXCEEDED（正好 3 层可用）', async () => {
    const make = (id: string, next: string | null): SemanticSnapshot => ({
      id,
      name: id,
      version: 1,
      params: [],
      steps:
        next === null
          ? [{ id: `${id}_leaf`, action: 'screenshot' }]
          : [{ id: `${id}_next`, action: 'semantic', semanticId: next }],
    });
    const four = [make('sem_1', 'sem_2'), make('sem_2', 'sem_3'), make('sem_3', 'sem_4'), make('sem_4', null)];
    const tooDeep = await compileCaseSnapshot(
      snapshot({ semantics: four, steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_1' }] }),
    );
    expect(tooDeep.ok).toBe(false);
    expect(tooDeep.errors.map((item) => item.code)).toContain('SEMANTIC_DEPTH_EXCEEDED');

    const three = [make('sem_1', 'sem_2'), make('sem_2', 'sem_3'), make('sem_3', null)];
    const okDepth = await compileCaseSnapshot(
      snapshot({ semantics: three, steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_1' }] }),
    );
    expect(okDepth.ok).toBe(true);
    expect((okDepth.specSource ?? '').match(/box: true/g) ?? []).toHaveLength(3);
  });

  it('展开后原子步骤 > 500 → SEMANTIC_EXPANSION_LIMIT（恰好 500 仍可编译）', async () => {
    const big: SemanticSnapshot = {
      id: 'sem_big',
      name: '大语义',
      version: 1,
      params: [],
      steps: Array.from({ length: 50 }, (_, index) => ({ id: `in_${index}`, action: 'screenshot' })),
    };
    const calls = (count: number): CaseStep[] =>
      Array.from({ length: count }, (_, index) => ({ id: `s${index}`, action: 'semantic', semanticId: 'sem_big' }));

    const overflow = await compileCaseSnapshot(snapshot({ semantics: [big], steps: calls(11) }));
    expect(overflow.ok).toBe(false);
    expect(overflow.errors.map((item) => item.code)).toContain('SEMANTIC_EXPANSION_LIMIT');

    const exact = await compileCaseSnapshot(snapshot({ semantics: [big], steps: calls(10) }));
    expect(exact.ok).toBe(true);
    expect(exact.errors).toEqual([]);
  });

  it('语义内截图追加 semanticId + 调用序号；同用例多次调用不冲突；顶层命名不变', async () => {
    const shot: SemanticSnapshot = {
      id: 'sem_shot',
      name: '截图语义',
      version: 1,
      params: [],
      steps: [
        { id: 'shot_1', action: 'screenshot' },
        { id: 'shot_2', action: 'screenshot', fullPage: true },
      ],
    };
    const twice = await compileCaseSnapshot(
      snapshot({
        semantics: [shot],
        steps: [
          { id: 's1', action: 'semantic', semanticId: 'sem_shot' },
          { id: 's2', action: 'semantic', semanticId: 'sem_shot' },
        ],
      }),
    );
    expect(twice.ok).toBe(true);
    const source = twice.specSource ?? '';
    expect(source).toContain('"screenshot-1-shot_1-sem1-sem_shot.png"');
    expect(source).toContain('"screenshot-1-shot_1-sem2-sem_shot.png"');
    expect(source).toContain('"screenshot-2-shot_2-sem1-sem_shot.png"');

    const plain = await compileCaseSnapshot(snapshot({ steps: [{ id: 's1', action: 'screenshot' }] }));
    expect(plain.specSource).toContain('"screenshot-1-s1.png"');
  });

  it('未引用语义时与无语义场景逐字节一致（itemKeys/标题/rows 零回归）', async () => {
    const base = snapshot({
      rows: [{ rowIndex: 0, data: { a: '1' } }],
      steps: [
        { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' },
        { id: 's2', action: 'expectVisible', target: { by: 'testId', testId: 'hi' } },
      ],
    });
    const without = await compileCaseSnapshot(base);
    const withSemantics = await compileCaseSnapshot({ ...base, semantics: [loginSemantic] });
    expect(withSemantics.specSource).toBe(without.specSource);
    expect(withSemantics.itemKeys).toEqual(without.itemKeys);
    expect(withSemantics.stepsCount).toBe(without.stepsCount);
  });

  it('authSetup 路径下语义步骤同样内联（setup 文件 + storageState）', async () => {
    const creds = snapshot({
      semantics: [loginSemantic],
      rows: [{ rowIndex: 0, data: { 用户名: 'u', 密码: 'p' } }],
      steps: [
        {
          id: 's1',
          action: 'semantic',
          semanticId: 'sem_login',
          args: { username: '{{用户名}}', password: '{{密码}}' },
        },
      ],
    });
    const compiled = await compileCaseSnapshot(creds, { authSetup: { statePath: '/tmp/state.json' } });
    expect(compiled.ok).toBe(true);
    const source = compiled.specSource ?? '';
    expect(source).toContain("import { test, test as setup, expect } from '@playwright/test';");
    expect(source).toContain('setup.describe(');
    expect(source).toContain('await test.step("业务语义 登录", async () => {');
    expect(source).toContain('context.storageState({ path: "/tmp/state.json" });');

    const built = await buildAuthSetupSpec(creds, { statePath: '/tmp/state.json' });
    expect(built.ok).toBe(true);
    expect(built.source ?? '').toContain('业务语义 登录');
    expect(built.source ?? '').toContain('const arg_username = String(row["用户名"]);');
  });

  it('语义引用语义：形参逐层透传，输出确定', async () => {
    const inner: SemanticSnapshot = {
      id: 'sem_inner',
      name: '内部',
      version: 1,
      params: [{ name: 'v' }],
      steps: [{ id: 'i_1', action: 'fill', target: { by: 'testId', testId: 't' }, value: '{{v}}' }],
    };
    const outer: SemanticSnapshot = {
      id: 'sem_outer',
      name: '外部',
      version: 2,
      params: [{ name: 'o' }],
      steps: [{ id: 'o_1', action: 'semantic', semanticId: 'sem_inner', args: { v: '{{o}}' } }],
    };
    const input = snapshot({
      semantics: [inner, outer],
      rows: [{ rowIndex: 0, data: { 值: 'hello' } }],
      steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_outer', args: { o: '{{值}}' } }],
    });
    const result = await compileCaseSnapshot(input);
    expect(result.ok).toBe(true);
    const source = result.specSource ?? '';
    expect(source).toContain('const arg_o = String(row["值"]);');
    expect(source).toContain('const arg_v = arg_o;');
    expect(source).toContain('.fill(arg_v)');
    expect(source).toContain('await test.step("业务语义 内部", async () => {');

    const again = await compileCaseSnapshot(input);
    expect(again.specSource).toBe(result.specSource);
  });

  it('引用不存在的语义 / 旧快照缺闭包 → SEMANTIC_NOT_FOUND', async () => {
    const unknown = await compileCaseSnapshot(
      snapshot({ semantics: [loginSemantic], steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_unknown' }] }),
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.errors[0]?.code).toBe('SEMANTIC_NOT_FOUND');

    const legacy = await compileCaseSnapshot(snapshot({ steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_login' }] }));
    expect(legacy.ok).toBe(false);
    expect(legacy.errors[0]?.code).toBe('SEMANTIC_NOT_FOUND');
  });

  it('semanticId 缺失 / 草稿态空步骤 → INVALID_STEP', async () => {
    const noId = await compileCaseSnapshot(snapshot({ semantics: [loginSemantic], steps: [{ id: 's1', action: 'semantic' }] }));
    expect(noId.ok).toBe(false);
    expect(noId.errors[0]?.code).toBe('INVALID_STEP');
    expect(noId.errors[0]?.path).toBe('steps[0].semanticId');

    const draft: SemanticSnapshot = { id: 'sem_draft', name: '草稿', version: 1, params: [], steps: [] };
    const empty = await compileCaseSnapshot(
      snapshot({ semantics: [draft], steps: [{ id: 's1', action: 'semantic', semanticId: 'sem_draft' }] }),
    );
    expect(empty.ok).toBe(false);
    expect(empty.errors[0]?.code).toBe('INVALID_STEP');
    expect(empty.errors[0]?.message).toContain('没有任何步骤');
  });
});
