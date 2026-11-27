/**
 * A20 业务语义（多步骤组合复用 + NL 维护 + 本地用例集目录）验收（v5）。
 *
 * 覆盖最终方案 §7 的 7 条成功标准：
 *  A20-1 用例引用语义并运行：items[].attempts[].steps[] 出现「语义父步骤 + 原子子步骤」；
 *  A20-2 修改语义后下次运行生效（调用点不变，展开步骤随版本变化）；
 *  A20-3 被引用语义删除 → 409 SEMANTIC_IN_USE；解绑后 → 204；
 *  A20-4 门禁：环 422 SEMANTIC_CYCLE / 缺参 422 SEMANTIC_PARAM_MISSING / 超深 422 SEMANTIC_DEPTH_EXCEEDED；
 *  A20-5 语义 NL 闭环：draft → 生成任务 → claim/submit → accept → 被用例引用；
 *  A20-6 语义 NL stale 仍可运行，validate 与运行诊断都带 warning（不静默）；
 *  A20-7 破坏性参数变更 accept 未 force → 409 NL_STALE（消息含影响用例数）；force 后参数契约更新。
 * 附加：A20-8 本地用例集目录同步（skills/.../workspace.mjs）在系统临时目录里跑通 init/scan/apply/幂等，
 *       并覆盖中文默认目录 / 英文别名 / 旧 schemaVersion:1 / _meta.baseUrl / dirs 配置；
 *       A20-9 语义内部断言失败：run=failed、父/子步骤 error 均在；官方报告不给 location，框架用生成 spec 的
 *       外层 test.step 行补位（=语义调用点，见 docs/SEMANTICS.md §8）。
 *
 * 纪律：
 * - 只调框架 HTTP API（反作弊条款 §4.3），不直接改库/改产物；
 * - 目录同步的根目录必须落在系统临时目录（跑完删除，绝不写进仓库）；
 * - 每个场景都把关键响应写入 docs/verification/evidence/a20-semantics/（验收证据，非临时产物）。
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  acceptSemanticNlGeneration,
  claimNlGeneration,
  createCase,
  createSemantic,
  deleteSemantic,
  errorCodeOf,
  getMeta,
  getSemantic,
  getSemanticNl,
  getSemanticUsage,
  getSpecPreview,
  http,
  listNlQueue,
  listRunItems,
  listSemantics,
  patchCase,
  patchSemantic,
  previewSemantic,
  putSemanticNl,
  startRun,
  submitNlGeneration,
  unwrap,
  validateCase,
  waitRun,
} from '../support/api.ts';
import { saveJson } from '../support/evidence.ts';
import { API_BASE, FIXTURE_BASE, REPO_ROOT } from '../support/env.ts';
import {
  acceptSemantic,
  completeQueuedSemanticGeneration,
  createSemanticGeneration,
  readSemanticNl,
} from '../support/nl-agent.ts';
import type {
  CaseStep,
  NlGeneration,
  NlSource,
  NlSpecPreview,
  Semantic,
  SemanticUsage,
  StepTrace,
} from '../support/types.ts';

const SCENARIO = 'a20-semantics';
const WS_SCRIPT = join(REPO_ROOT, 'skills', 'pw-auto-test', 'scripts', 'workspace.mjs');

function uniq(prefix: string): string {
  return `${prefix}-${String(Date.now())}-${String(Math.floor(Math.random() * 1000))}`;
}

/** 走行列表：打开 + 断言行数文案（内部只认形参 n；数据集列只允许出现在调用点 args） */
function rowsSteps(): CaseStep[] {
  return [
    { id: 'sg_1', action: 'goto', url: `${FIXTURE_BASE}/rows?n={{n}}`, label: '打开行列表' },
    {
      id: 'sg_2',
      action: 'expectText',
      target: { by: 'testId', testId: 'count' },
      value: '共 {{n}} 行',
      label: '断言行数文案',
    },
  ];
}

const SIMPLE_STEPS: CaseStep[] = [
  { id: 's1', action: 'goto', url: `${FIXTURE_BASE}/`, label: '打开演示站' },
  { id: 's2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，自动化', label: '问候语' },
];

/** 语义内部用形参 greeting（accept 时派生为必填参数） */
const GREETING_STEPS: CaseStep[] = [
  { id: 'g1', action: 'goto', url: `${FIXTURE_BASE}/`, label: '打开演示站' },
  { id: 'g2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '{{greeting}}', label: '问候语' },
];

const PARAM_A_STEPS: CaseStep[] = [
  { id: 'pa1', action: 'goto', url: `${FIXTURE_BASE}/?name={{a}}`, label: '打开演示站（带名字）' },
  { id: 'pa2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，{{a}}', label: '问候语' },
];

const PARAM_B_STEPS: CaseStep[] = [
  { id: 'pb1', action: 'goto', url: `${FIXTURE_BASE}/?name={{b}}`, label: '打开演示站（带名字）' },
  { id: 'pb2', action: 'expectText', target: { by: 'testId', testId: 'hello' }, value: '你好，{{b}}', label: '问候语' },
];

const NL_OPEN = '打开演示站\n页面上应该出现文本「你好，自动化」';

/** 官方 expect 失败消息带 ANSI 高亮（如 \u001b[7m），断言前先剥离（零依赖本地实现） */
function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function findStep(steps: StepTrace[], predicate: (step: StepTrace) => boolean): StepTrace | undefined {
  for (const step of steps) {
    if (predicate(step)) return step;
    const nested = findStep(step.steps ?? [], predicate);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

/** 语义父步骤 = 标题命中且带子步骤 */
function semanticParent(steps: StepTrace[], titlePart: string): StepTrace | undefined {
  return findStep(steps, (step) => step.title.includes(titlePart) && (step.steps?.length ?? 0) > 0);
}

async function runCaseAndWait(caseId: string): Promise<{ runId: string; run: Awaited<ReturnType<typeof waitRun>>; steps: StepTrace[] }> {
  const started = await startRun({ target: { kind: 'case', caseId } });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const runId = unwrap<{ id: string }>(started).id;
  const run = await waitRun(runId);
  const items = await listRunItems(runId);
  expect(items.items, JSON.stringify(items.items)).toHaveLength(1);
  return { runId, run, steps: items.items[0]?.attempts[0]?.steps ?? [] };
}

test.describe('A20 业务语义（多步骤组合复用 + NL 维护）', () => {
  test('A20-1 用例引用语义并运行：报告里出现语义父步骤 + 原子子步骤', async () => {
    // meta.capabilities.semantics 可读（strict 契约声明的三项硬上限）
    const meta = await getMeta();
    expect(meta.capabilities.semantics).toEqual(
      expect.objectContaining({ enabled: true, maxDepth: 3, maxExpandedSteps: 500 }),
    );

    const semantic = await createSemantic({
      name: uniq('A20-行数校验'),
      description: '打开行列表并断言总行数（内部只认形参 n）',
      params: [{ name: 'n', description: '行数（0..200）', required: true }],
      steps: rowsSteps(),
    });
    expect(semantic.id).toMatch(/^semantic_[0-9a-f]{32}$/);
    expect(semantic.version).toBe(1);
    expect(semantic.params.map((param) => param.name)).toEqual(['n']);

    // 试编译：只读不落盘，走官方 compile + 语义闭包
    const preview = unwrap<NlSpecPreview>(await previewSemantic(semantic.id));
    expect(preview.text).toContain('test.step(');
    expect(preview.text).toContain('box: true');
    expect(preview.text).toContain(semantic.name);

    // 用例只写一条 semantic 步骤（不复制内部步骤）
    const caseRecord = await createCase({
      name: uniq('A20-语义引用'),
      description: '只写一条 semantic 步骤，内部步骤由语义维护',
      steps: [{ id: 'c1', action: 'semantic', semanticId: semantic.id, args: { n: '3' }, label: '复用：行数校验' }],
    });
    expect(caseRecord.steps).toHaveLength(1);

    const validation = await validateCase(caseRecord.id);
    expect(validation.status).toBe(200);
    const validationBody = unwrap<{ ok: boolean; stepsCount: number; warnings: { code: string }[] }>(validation);
    expect(validationBody.ok).toBe(true);
    expect(validationBody.warnings.filter((warning) => warning.code.startsWith('SEMANTIC_'))).toEqual([]);

    // 编译产物：父 test.step(box+params) 包住两个原子 test.step
    const specPreview = unwrap<{ text: string }>(await getSpecPreview(caseRecord.id));
    expect(specPreview.text).toContain('复用：行数校验');
    expect(specPreview.text).toContain('box: true');
    expect(specPreview.text).toContain(`semanticId: "${semantic.id}"`);

    const { runId, run, steps } = await runCaseAndWait(caseRecord.id);
    expect(run.status).toBe('passed');
    expect(run.stats.expected).toBe(1);
    expect(run.stats.unexpected).toBe(0);

    // R7 核心断言：items[].attempts[].steps[] 必须同时有语义父步骤与原子子步骤
    const parent = semanticParent(steps, '复用：行数校验');
    expect(parent, JSON.stringify(steps, null, 2)).toBeDefined();
    expect(parent?.steps?.map((step) => step.title)).toEqual(['打开行列表', '断言行数文案']);
    expect(parent?.steps?.every((step) => step.error === null)).toBe(true);
    expect(parent?.error).toBeNull();

    saveJson(SCENARIO, 'reference-and-run.json', {
      semanticId: semantic.id,
      semanticName: semantic.name,
      caseId: caseRecord.id,
      run: { id: runId, status: run.status, stats: run.stats },
      reportSteps: steps,
      specPreview: specPreview.text,
      preview: { stepsCount: preview.stepsCount, rowsCount: preview.rowsCount },
    });
  });

  test('A20-2 修改语义后下次运行生效（调用点不变，展开步骤随版本变化）', async () => {
    const semantic = await createSemantic({
      name: uniq('A20-改语义'),
      params: [{ name: 'n', required: true }],
      steps: rowsSteps(),
    });
    const caseRecord = await createCase({
      name: uniq('A20-改语义-用例'),
      steps: [{ id: 'c1', action: 'semantic', semanticId: semantic.id, args: { n: '2' }, label: '复用：行数校验' }],
    });

    const first = await runCaseAndWait(caseRecord.id);
    expect(first.run.status).toBe('passed');
    const firstParent = semanticParent(first.steps, '复用：行数校验');
    expect(firstParent?.steps?.map((step) => step.title)).toEqual(['打开行列表', '断言行数文案']);

    // 只改语义（加一条断言），用例本身一个字节都不动
    const patched = unwrap<Semantic>(
      await patchSemantic(semantic.id, semantic.version, {
        steps: [
          ...rowsSteps(),
          { id: 'sg_3', action: 'expectVisible', target: { by: 'testId', testId: 'rows' }, label: '列表可见' },
        ],
      }),
    );
    expect(patched.version).toBe(semantic.version + 1);

    const second = await runCaseAndWait(caseRecord.id);
    expect(second.run.status).toBe('passed');
    const secondParent = semanticParent(second.steps, '复用：行数校验');
    expect(secondParent?.steps?.map((step) => step.title)).toEqual(['打开行列表', '断言行数文案', '列表可见']);

    // 编译产物里的语义版本号也随之更新（新运行使用新快照）
    const specPreview = unwrap<{ text: string }>(await getSpecPreview(caseRecord.id));
    expect(specPreview.text).toContain('semanticVersion: 2');

    saveJson(SCENARIO, 'update-eff-takes-effect.json', {
      semanticId: semantic.id,
      caseId: caseRecord.id,
      firstRun: { id: first.runId, status: first.run.status, parent: firstParent?.steps?.map((step) => step.title) },
      secondRun: { id: second.runId, status: second.run.status, parent: secondParent?.steps?.map((step) => step.title) },
      semanticVersion: patched.version,
    });
  });

  test('A20-3 被引用语义删除 409 SEMANTIC_IN_USE；解绑后 204', async () => {
    const semantic = await createSemantic({
      name: uniq('A20-删除'),
      steps: [{ id: 'sg_1', action: 'goto', url: `${FIXTURE_BASE}/`, label: '打开演示站' }],
    });
    const caseRecord = await createCase({
      name: uniq('A20-删除-用例'),
      steps: [{ id: 'c1', action: 'semantic', semanticId: semantic.id, label: '复用：打开演示站' }],
    });

    // 未解绑：409 + details 逐条列出引用用例
    const blocked = await deleteSemantic(semantic.id);
    expect(blocked.status).toBe(409);
    expect(errorCodeOf(blocked)).toBe('SEMANTIC_IN_USE');
    const envelope = blocked.body as { error: { message: string; details?: { path: string; message: string }[] } };
    expect(envelope.error.message).toContain(caseRecord.name);
    expect(envelope.error.message).toContain('无法删除');
    expect(envelope.error.details?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(envelope.error.details?.[0]?.path).toBe(`cases[${caseRecord.id}]`);

    const usage = unwrap<SemanticUsage>(await getSemanticUsage(semantic.id));
    expect(usage.active.map((item) => item.caseId)).toEqual([caseRecord.id]);
    expect(usage.activeStepReferences).toBe(1);

    // 解绑：把用例步骤清空（改用例，不改语义）
    const unbound = await patchCase(caseRecord.id, caseRecord.version, { steps: [] });
    expect(unbound.steps).toEqual([]);
    expect(unwrap<SemanticUsage>(await getSemanticUsage(semantic.id)).active).toEqual([]);

    const deleted = await deleteSemantic(semantic.id);
    expect(deleted.status).toBe(204);
    const gone = await getSemantic(semantic.id);
    expect(gone.status).toBe(404);
    expect(errorCodeOf(gone)).toBe('SEMANTIC_NOT_FOUND');

    // 列表里不再出现（软删过滤）
    const listed = await listSemantics(`?limit=100&q=${encodeURIComponent(semantic.name)}`);
    expect(listed.items.some((item) => item.id === semantic.id)).toBe(false);

    saveJson(SCENARIO, 'in-use-and-unbind.json', {
      semanticId: semantic.id,
      caseId: caseRecord.id,
      inUse: { status: blocked.status, body: blocked.body },
      usage,
      deletedStatus: deleted.status,
      afterDelete: gone.body,
    });
  });

  test('A20-4 门禁：环 422 SEMANTIC_CYCLE / 缺参 422 SEMANTIC_PARAM_MISSING / 超深 422 SEMANTIC_DEPTH_EXCEEDED', async () => {
    // 环：A 引用 B、B 引用 A。语义保存允许「编辑中的中间态」（草稿可存），
    // 但任何编译入口（preview / 用例引用 / validate / run）必须 422，绝不静默展开。
    const cycleA = await createSemantic({
      name: uniq('A20-环A'),
      steps: [{ id: 'a1', action: 'goto', url: `${FIXTURE_BASE}/`, label: '打开演示站' }],
    });
    const cycleB = await createSemantic({
      name: uniq('A20-环B'),
      steps: [{ id: 'b1', action: 'semantic', semanticId: cycleA.id, label: '复用：环A' }],
    });
    const cycleSaved = await patchSemantic(cycleA.id, cycleA.version, {
      steps: [{ id: 'a2', action: 'semantic', semanticId: cycleB.id, label: '复用：环B' }],
    });
    expect(cycleSaved.status).toBe(200);
    const cyclePreview = await previewSemantic(cycleA.id);
    expect(cyclePreview.status).toBe(422);
    expect(errorCodeOf(cyclePreview)).toBe('SEMANTIC_CYCLE');
    expect(JSON.stringify(cyclePreview.body)).toContain(cycleA.id);
    const cycleCase = await http('POST', '/api/v1/cases', {
      body: { name: uniq('A20-环-用例'), steps: [{ id: 'cc1', action: 'semantic', semanticId: cycleA.id }] },
    });
    expect(cycleCase.status).toBe(422);
    expect(errorCodeOf(cycleCase)).toBe('SEMANTIC_CYCLE');

    // 缺参：必填参数无默认值，调用点不传 → validate 与 run 都 422（保存允许，运行前拦）
    const needArg = await createSemantic({
      name: uniq('A20-缺参'),
      params: [{ name: 'path', required: true }],
      steps: [{ id: 'n1', action: 'expectVisible', target: { by: 'testId', testId: 'hello' }, label: '问候语可见' }],
    });
    const missingCase = await createCase({
      name: uniq('A20-缺参-用例'),
      steps: [{ id: 'm1', action: 'semantic', semanticId: needArg.id, label: '复用：缺参' }],
    });
    const missingValidate = await validateCase(missingCase.id);
    expect(missingValidate.status).toBe(422);
    expect(errorCodeOf(missingValidate)).toBe('SEMANTIC_PARAM_MISSING');
    expect(JSON.stringify(missingValidate.body)).toContain('path');
    const missingRun = await startRun({ target: { kind: 'case', caseId: missingCase.id } });
    expect(missingRun.status).toBe(422);
    expect(errorCodeOf(missingRun)).toBe('SEMANTIC_PARAM_MISSING');

    // 超深：P4 → P3 → P2 → P1 已超过 3 层 → 试编译与用例引用都必须 422
    const chain: Semantic[] = [];
    chain.push(
      await createSemantic({
        name: uniq('A20-链1'),
        steps: [{ id: 'p1', action: 'goto', url: `${FIXTURE_BASE}/`, label: '打开演示站' }],
      }),
    );
    for (let index = 2; index <= 4; index += 1) {
      const previous = chain[index - 2];
      expect(previous).toBeDefined();
      chain.push(
        await createSemantic({
          name: uniq(`A20-链${String(index)}`),
          steps: [{ id: `p${String(index)}`, action: 'semantic', semanticId: (previous as Semantic).id }],
        }),
      );
    }
    const deepest = chain[chain.length - 1] as Semantic;
    const deepPreview = await previewSemantic(deepest.id);
    expect(deepPreview.status).toBe(422);
    expect(errorCodeOf(deepPreview)).toBe('SEMANTIC_DEPTH_EXCEEDED');
    const deepCase = await http('POST', '/api/v1/cases', {
      body: { name: uniq('A20-链-用例'), steps: [{ id: 'dc1', action: 'semantic', semanticId: deepest.id }] },
    });
    expect(deepCase.status).toBe(422);
    expect(errorCodeOf(deepCase)).toBe('SEMANTIC_DEPTH_EXCEEDED');

    saveJson(SCENARIO, 'gates.json', {
      cycle: { saved: cycleSaved.status, preview: cyclePreview.body, case: cycleCase.body },
      missingParam: { validate: missingValidate.body, run: missingRun.body },
      depth: { preview: deepPreview.body, case: deepCase.body, chain: chain.map((item) => item.id) },
    });
  });

  test('A20-5 语义 NL 闭环：draft → 生成 → claim/submit → accept → 被引用可运行', async () => {
    const semantic = await createSemantic({ name: uniq('A20-语义NL'), nl: { text: NL_OPEN } });
    expect(semantic.steps).toHaveLength(0);
    expect(semantic.nl?.status).toBe('draft');

    // 草稿态不可被引用（保存门禁，避免「能存不能跑」）
    const blocked = await http('POST', '/api/v1/cases', {
      body: { name: uniq('A20-草稿引用'), steps: [{ id: 'd1', action: 'semantic', semanticId: semantic.id }] },
    });
    expect(blocked.status).toBe(422);
    expect(errorCodeOf(blocked)).toBe('NL_NOT_GENERATED');

    // 生成任务：queued → running → ready
    const generation = await createSemanticGeneration(semantic.id);
    expect(generation.status).toBe('queued');
    expect(generation.targetKind).toBe('semantic');
    expect(generation.targetId).toBe(semantic.id);
    expect(generation.caseId).toBeUndefined();

    // 共享队列按 targetKind 过滤：语义任务只在 semantic 队列里
    const semanticQueue = unwrap<{ items: NlGeneration[] }>(
      await listNlQueue('?limit=100&status=queued&targetKind=semantic'),
    ).items;
    expect(semanticQueue.some((item) => item.id === generation.id)).toBe(true);
    expect(semanticQueue.every((item) => item.targetKind === 'semantic')).toBe(true);
    const caseQueue = unwrap<{ items: NlGeneration[] }>(
      await listNlQueue('?limit=100&status=queued&targetKind=case'),
    ).items;
    expect(caseQueue.every((item) => item.id !== generation.id)).toBe(true);

    const claimed = unwrap<NlGeneration>(await claimNlGeneration(generation.id));
    expect(claimed.status).toBe('running');
    const submitted = unwrap<NlGeneration>(
      await submitNlGeneration(generation.id, {
        leaseId: claimed.leaseId ?? '',
        steps: GREETING_STEPS,
        generatorVersion: 'pw-e2e-agent/1.0.0',
      }),
    );
    expect(submitted.status).toBe('ready');
    expect(submitted.steps).toHaveLength(2);

    // accept：唯一写 steps/params 的路径（参数由步骤里的 {{变量}} 派生，required 显式 true）
    const accepted = unwrap<{ semantic: Semantic; generation: NlGeneration }>(
      await acceptSemanticNlGeneration(semantic.id, generation.id),
    );
    expect(accepted.generation.status).toBe('accepted');
    expect(accepted.semantic.steps).toHaveLength(2);
    expect(accepted.semantic.params.map((param) => param.name)).toEqual(['greeting']);
    expect(accepted.semantic.params[0]?.required).toBe(true);
    expect(accepted.semantic.nl?.status).toBe('generated');

    const nl = unwrap<NlSource>(await getSemanticNl(semantic.id));
    expect(nl.status).toBe('generated');
    expect(nl.origin).toBe('agent');

    const listed = await listSemantics(`?limit=100&q=${encodeURIComponent(semantic.name)}`);
    const listItem = listed.items.find((item) => item.id === semantic.id);
    expect(listItem?.stepsCount).toBe(2);
    expect(listItem?.paramsCount).toBe(1);
    expect(listItem?.hasNl).toBe(true);

    // 被引用可运行：调用点只传实参
    const caseRecord = await createCase({
      name: uniq('A20-语义NL-用例'),
      steps: [{ id: 'u1', action: 'semantic', semanticId: semantic.id, args: { greeting: '你好，自动化' } }],
    });
    expect(unwrap<{ ok: boolean }>(await validateCase(caseRecord.id)).ok).toBe(true);
    const { runId, run, steps } = await runCaseAndWait(caseRecord.id);
    expect(run.status).toBe('passed');
    const parent = semanticParent(steps, '业务语义');
    expect(parent?.steps?.map((step) => step.title)).toEqual(['打开演示站', '问候语']);

    saveJson(SCENARIO, 'nl-closure.json', {
      semanticId: semantic.id,
      generation: { id: generation.id, status: submitted.status },
      accepted: { version: accepted.semantic.version, params: accepted.semantic.params },
      nl: { status: nl.status, origin: nl.origin },
      caseId: caseRecord.id,
      run: { id: runId, status: run.status, stats: run.stats },
      reportSteps: steps,
    });
  });

  test('A20-6 语义 NL stale 仍可运行，validate 与运行诊断都带 warning', async () => {
    const semantic = await createSemantic({ name: uniq('A20-stale'), nl: { text: NL_OPEN } });
    await createSemanticGeneration(semantic.id);
    const ready = await completeQueuedSemanticGeneration(semantic.id, { steps: SIMPLE_STEPS });
    expect(ready.status).toBe('ready');
    const accepted = await acceptSemantic(semantic.id, ready.id);
    expect(accepted.params).toEqual([]);

    // 文本改过但未重新生成 → stale（语义仍持有上次 accept 的步骤）
    const put = await putSemanticNl(semantic.id, `${NL_OPEN}\n# 新增一句意图：稍后再断言列表`);
    expect(unwrap<NlSource>(put).status).toBe('stale');
    expect((await readSemanticNl(semantic.id)).status).toBe('stale');

    const caseRecord = await createCase({
      name: uniq('A20-stale-用例'),
      steps: [{ id: 'c1', action: 'semantic', semanticId: semantic.id, label: '复用：stale 语义' }],
    });

    const validationResult = await validateCase(caseRecord.id);
    expect(validationResult.status).toBe(200);
    const validation = unwrap<{ ok: boolean; warnings: { code: string; message: string }[] }>(validationResult);
    expect(validation.ok).toBe(true);
    const staleWarning = validation.warnings.find((warning) => warning.code === 'SEMANTIC_STALE');
    expect(staleWarning?.message).toContain(semantic.name);

    const { runId, run, steps } = await runCaseAndWait(caseRecord.id);
    expect(run.status).toBe('passed');
    expect(run.diagnostics.warnings.some((warning) => warning.includes('业务语义') && warning.includes('NL 文本已修改'))).toBe(
      true,
    );
    const parent = semanticParent(steps, '复用：stale 语义');
    expect(parent?.steps?.map((step) => step.title)).toEqual(['打开演示站', '问候语']);

    saveJson(SCENARIO, 'stale-warning.json', {
      semanticId: semantic.id,
      caseId: caseRecord.id,
      validateWarnings: validation.warnings,
      runWarnings: run.diagnostics.warnings,
      run: { id: runId, status: run.status, stats: run.stats },
      reportSteps: steps,
    });
  });

  test('A20-7 破坏性参数变更：accept 未 force → 409 NL_STALE；force 后参数契约更新', async () => {
    const semantic = await createSemantic({ name: uniq('A20-force'), nl: { text: NL_OPEN } });
    await createSemanticGeneration(semantic.id);
    const firstReady = await completeQueuedSemanticGeneration(semantic.id, { steps: PARAM_A_STEPS });
    const firstAccepted = unwrap<{ semantic: Semantic }>(
      await acceptSemanticNlGeneration(semantic.id, firstReady.id),
    );
    expect(firstAccepted.semantic.params.map((param) => param.name)).toEqual(['a']);

    const caseRecord = await createCase({
      name: uniq('A20-force-用例'),
      steps: [{ id: 'f1', action: 'semantic', semanticId: semantic.id, args: { a: '张三' }, label: '复用：带名字' }],
    });
    expect(unwrap<{ ok: boolean }>(await validateCase(caseRecord.id)).ok).toBe(true);
    const first = await runCaseAndWait(caseRecord.id);
    expect(first.run.status).toBe('passed');

    // 改写文本 → 重新生成：参数契约从 a 变成 b（破坏性变更，影响已引用用例）
    const put = await putSemanticNl(semantic.id, `${NL_OPEN}\n# 业务对象从 {{a}} 改为 {{b}}`);
    expect(unwrap<NlSource>(put).status).toBe('stale');
    await createSemanticGeneration(semantic.id);
    const secondReady = await completeQueuedSemanticGeneration(semantic.id, { steps: PARAM_B_STEPS });
    expect(secondReady.status).toBe('ready');

    const noForce = await acceptSemanticNlGeneration(semantic.id, secondReady.id);
    expect(noForce.status).toBe(409);
    expect(errorCodeOf(noForce)).toBe('NL_STALE');
    const envelope = noForce.body as { error: { message: string; details?: unknown[] } };
    expect(envelope.error.message).toContain('影响 1 个用例');
    expect(envelope.error.details?.length ?? 0).toBeGreaterThanOrEqual(1);

    const forced = unwrap<{ semantic: Semantic }>(
      await acceptSemanticNlGeneration(semantic.id, secondReady.id, { force: true }),
    );
    expect(forced.semantic.params.map((param) => param.name)).toEqual(['b']);
    expect(forced.semantic.version).toBeGreaterThan(firstAccepted.semantic.version);

    // 影响面真实存在：调用点仍传 a、缺 b → validate 直接 422
    const afterValidate = await validateCase(caseRecord.id);
    expect(afterValidate.status).toBe(422);
    expect(errorCodeOf(afterValidate)).toBe('SEMANTIC_PARAM_MISSING');

    saveJson(SCENARIO, 'param-contract-force.json', {
      semanticId: semantic.id,
      caseId: caseRecord.id,
      firstRun: { id: first.runId, status: first.run.status },
      paramsBefore: firstAccepted.semantic.params,
      noForce: { status: noForce.status, body: noForce.body },
      forced: { version: forced.semantic.version, params: forced.semantic.params },
      afterValidate: afterValidate.body,
    });
  });

  test('A20-8 本地用例集目录同步：系统临时目录里 init/scan/apply/幂等，跑完删除', async () => {
    // 根目录必须在系统临时目录（绝不放仓库）
    const root = mkdtempSync(join(tmpdir(), 'pw-a20-ws-'));
    expect(root.startsWith(REPO_ROOT)).toBe(false);
    try {
      const init = runWorkspace(['init', `--root=${root}`, `--api-base=${API_BASE}`, '--json']);
      expect(init.status, init.stderr).toBe(0);
      const initReport = parseWorkspaceJson(init.stdout);
      expect(initReport['command']).toBe('init');
      expect(existsSync(join(root, '_meta.json'))).toBe(true);
      // D7：init 写新格式（format + 中文默认目录），且目录被真的创建
      const metaRaw = JSON.parse(readFileSync(join(root, '_meta.json'), 'utf8')) as Record<string, unknown>;
      expect(metaRaw['format']).toBe('pw-auto-workspace/1');
      expect(metaRaw['dirs']).toEqual({ cases: '用例', semantics: '语义', datasets: '数据集' });
      expect(metaRaw['baseUrl']).toBe(API_BASE);
      for (const dir of ['用例', '语义', '数据集']) expect(existsSync(join(root, dir))).toBe(true);

      // 语义（草稿：只有 NL + 参数声明）、用例（引用语义名 + 中文数据集目录）、数据集
      mkdirSync(join(root, '语义'), { recursive: true });
      mkdirSync(join(root, '用例'), { recursive: true });
      mkdirSync(join(root, '数据集'), { recursive: true });
      writeFileSync(
        join(root, '语义', 'open-login.semantic.md'),
        [
          '---',
          'name: 打开登录页（A20 目录同步）',
          'description: 打开登录页并等待标题可见',
          'params: path',
          '---',
          '打开 {{path}}',
          '页面上应该看到标题「登录」',
          '',
        ].join('\n'),
        'utf8',
      );
      writeFileSync(
        join(root, '用例', 'login.spec.md'),
        [
          '---',
          'name: 登录后看到成功文案（A20 目录同步）',
          'description: 本地用例集目录冒烟',
          'tags: @workspace, @a20',
          'semantics: 打开登录页（A20 目录同步）',
          'dataset: 数据集/login.csv',
          '---',
          `打开 ${FIXTURE_BASE}/login`,
          '点击「登录」',
          '页面上应该出现文本「登录成功」',
          '',
        ].join('\n'),
        'utf8',
      );
      writeFileSync(join(root, '数据集', 'login.csv'), '路径\n/login\n', 'utf8');

      // scan：只读，中文目录下 added=3（用例 + 语义 + 数据集，dataset 按中文目录解析）
      const scan = runWorkspace(['scan', `--root=${root}`, '--offline', '--json']);
      expect(scan.status, scan.stderr).toBe(0);
      const scanReport = parseWorkspaceJson(scan.stdout);
      const scanStates = scanReport['states'] as Record<string, number>;
      expect(scanStates['added']).toBe(3);
      expect(scanStates['invalid']).toBe(0);
      const scanMeta = scanReport['meta'] as Record<string, unknown>;
      expect(scanMeta['format']).toBe('pw-auto-workspace/1');
      expect(scanMeta['dirs']).toEqual({ cases: '用例', semantics: '语义', datasets: '数据集' });
      expect((scanReport['plan'] as { path: string }[]).map((item) => item.path).sort()).toEqual([
        '数据集/login.csv',
        '用例/login.spec.md',
        '语义/open-login.semantic.md',
      ]);

      // apply：真正入库（语义 + 用例 + 数据集），写 manifest；不带 --api-base，验证 _meta.baseUrl 优先级
      const apply = runWorkspace(['apply', `--root=${root}`, '--json']);
      expect(apply.status, apply.stderr).toBe(0);
      const applyReport = parseWorkspaceJson(apply.stdout);
      expect(applyReport['command']).toBe('apply');
      const actions = applyReport['actions'] as { state: string; kind: string; path: string; id?: string }[];
      expect(actions.map((action) => action.kind).sort()).toEqual(['case', 'dataset', 'semantic']);
      expect((applyReport['failures'] as unknown[]).length).toBe(0);
      expect((applyReport['conflicts'] as unknown[]).length).toBe(0);

      const manifestPath = join(root, '.pw-sync.json');
      expect(existsSync(manifestPath)).toBe(true);
      const manifestRaw = readFileSync(manifestPath, 'utf8');
      expect(manifestRaw.charCodeAt(0)).not.toBe(0xfeff); // 无 BOM
      const manifest = JSON.parse(manifestRaw) as { files: Record<string, { kind: string; id: string }> };
      const files = Object.values(manifest.files);
      expect(files.map((entry) => entry.kind).sort()).toEqual(['case', 'dataset', 'semantic']);
      const prefixes: Record<string, string> = { case: 'case_', semantic: 'semantic_', dataset: 'ds_' };
      for (const entry of files) expect(entry.id.startsWith(prefixes[entry.kind] ?? '')).toBe(true);
      // manifest 键是实际相对路径（中文目录）
      expect(Object.keys(manifest.files).sort()).toEqual([
        '数据集/login.csv',
        '用例/login.spec.md',
        '语义/open-login.semantic.md',
      ]);

      // 幂等：第二次 apply 全部 unchanged，写入 0 项
      const again = runWorkspace(['apply', `--root=${root}`, '--json']);
      expect(again.status, again.stderr).toBe(0);
      const againReport = parseWorkspaceJson(again.stdout);
      expect((againReport['actions'] as unknown[]).length).toBe(0);
      const againStates = againReport['states'] as Record<string, number>;
      expect(againStates['unchanged']).toBe(3);
      expect(againStates['conflict']).toBe(0);

      // 英文别名目录：新格式未配置 dirs（默认中文），文件写在 cases/semantics → 仍被扫描
      const aliasRoot = mkdtempSync(join(tmpdir(), 'pw-a20-ws-alias-'));
      const legacyRoot = mkdtempSync(join(tmpdir(), 'pw-a20-ws-legacy-'));
      try {
        writeFileSync(
          join(aliasRoot, '_meta.json'),
          JSON.stringify({ format: 'pw-auto-workspace/1', name: 'alias-suite', systemId: 'sys_a20_alias', baseUrl: API_BASE }) +
            '\n',
          'utf8',
        );
        mkdirSync(join(aliasRoot, 'cases'), { recursive: true });
        mkdirSync(join(aliasRoot, 'semantics'), { recursive: true });
        writeFileSync(
          join(aliasRoot, 'semantics', 'alias.semantic.md'),
          ['---', 'name: 别名语义', '---', '打开页面', ''].join('\n'),
          'utf8',
        );
        writeFileSync(
          join(aliasRoot, 'cases', 'alias.spec.md'),
          ['---', 'name: 别名用例', 'semantics: 别名语义', '---', '打开页面', ''].join('\n'),
          'utf8',
        );
        const aliasScan = runWorkspace(['scan', `--root=${aliasRoot}`, '--offline', '--json']);
        expect(aliasScan.status, aliasScan.stderr).toBe(0);
        const aliasReport = parseWorkspaceJson(aliasScan.stdout);
        const aliasStates = aliasReport['states'] as Record<string, number>;
        expect(aliasStates['added']).toBe(2);
        // 新格式的 systemId/baseUrl 被读入（scan 回显；apply 时才用到 systemId 兜底）
        const aliasMeta = aliasReport['meta'] as Record<string, unknown>;
        expect(aliasMeta['systemId']).toBe('sys_a20_alias');
        expect(aliasMeta['format']).toBe('pw-auto-workspace/1');
        expect((aliasReport['plan'] as { path: string }[]).map((item) => item.path).sort()).toEqual([
          'cases/alias.spec.md',
          'semantics/alias.semantic.md',
        ]);

        // 旧格式（schemaVersion:1 + apiBase + 英文目录）继续可用，不做迁移
        writeFileSync(
          join(legacyRoot, '_meta.json'),
          JSON.stringify({ schemaVersion: 1, name: 'legacy-suite', apiBase: API_BASE }) + '\n',
          'utf8',
        );
        mkdirSync(join(legacyRoot, 'cases'), { recursive: true });
        mkdirSync(join(legacyRoot, 'semantics'), { recursive: true });
        writeFileSync(
          join(legacyRoot, 'semantics', 'legacy.semantic.md'),
          ['---', 'name: 旧语义', '---', '打开页面', ''].join('\n'),
          'utf8',
        );
        writeFileSync(
          join(legacyRoot, 'cases', 'legacy.spec.md'),
          ['---', 'name: 旧用例', '---', '打开页面', ''].join('\n'),
          'utf8',
        );
        const legacyScan = runWorkspace(['scan', `--root=${legacyRoot}`, '--offline', '--json']);
        expect(legacyScan.status, legacyScan.stderr).toBe(0);
        const legacyReport = parseWorkspaceJson(legacyScan.stdout);
        expect((legacyReport['meta'] as Record<string, unknown>)['format']).toBe('schemaVersion:1（旧格式）');
        expect((legacyReport['states'] as Record<string, number>)['added']).toBe(2);

        saveJson(SCENARIO, 'workspace-sync.json', {
          root: '<系统临时目录，已删除>',
          init: initReport,
          scan: { states: scanStates, plan: scanReport['plan'], meta: scanMeta },
          apply: { actions, states: applyReport['states'], manifestPath: '<temp>/.pw-sync.json' },
          secondApply: { actions: againReport['actions'], states: againStates },
          manifest: manifest.files,
          aliasDirs: { states: aliasStates, plan: aliasReport['plan'] },
          legacyFormat: { states: legacyReport['states'], meta: legacyReport['meta'] },
        });
      } finally {
        rmSync(aliasRoot, { recursive: true, force: true });
        rmSync(legacyRoot, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    expect(existsSync(root)).toBe(false);
  });

  test('A20-9 语义内部断言失败：run=failed、父/子步骤 error 均在；error.location 由外层 test.step 行补位（=语义调用点）', async () => {
    // 构造必然失败的语义：期望文案与 fixture 实际输出不一致（bug 就是「语义内部写错了」）
    const semantic = await createSemantic({
      name: uniq('A20-失败语义'),
      description: '内部断言注定失败，用于验证失败归因与 error.location',
      params: [{ name: 'n', required: true }],
      steps: [
        { id: 'sg_1', action: 'goto', url: `${FIXTURE_BASE}/rows?n={{n}}`, label: '打开行列表' },
        {
          id: 'sg_2',
          action: 'expectText',
          target: { by: 'testId', testId: 'count' },
          value: '共 {{n}} 行（注定失败）',
          label: '断言行数文案',
        },
      ],
    });
    const caseRecord = await createCase({
      name: uniq('A20-失败语义-用例'),
      steps: [
        { id: 'c1', action: 'semantic', semanticId: semantic.id, args: { n: '1' }, label: '复用：注定失败的语义' },
      ],
    });

    const started = await startRun({ target: { kind: 'case', caseId: caseRecord.id } });
    expect(started.status).toBe(202);
    const run = await waitRun(unwrap<{ id: string }>(started).id);
    expect(run.status).toBe('failed');
    expect(run.stats.unexpected).toBe(1);

    const items = await listRunItems(run.id);
    const item = items.items[0];
    expect(item?.outcome).toBe('unexpected');
    const attempt = item?.attempts[0];
    expect(attempt?.status).toBe('failed');
    const errorMessage = stripAnsi(attempt?.error?.message ?? '');
    expect(errorMessage).toContain('toHaveText');
    expect(errorMessage).toContain('共 1 行（注定失败）');
    // 官方 JSON 报告对 expect 断言失败不提供 location/stack（A20-9 实测：report.json 里两者都缺失）；
    // 框架的 glue 层用「外层 test.step 调用行」补位（行号取自本次真正执行的 spec 文件，不猜）：
    expect(attempt?.error?.location).toBeDefined();
    expect(stripAnsi(attempt?.error?.stack ?? '')).not.toContain('.spec.ts:');

    // 父步骤（语义调用）与失败子步骤都必须带 error：归因到「语义实现」而不是整条用例
    const parent = semanticParent(attempt?.steps ?? [], '复用：注定失败的语义');
    expect(parent, JSON.stringify(attempt?.steps ?? [], null, 2)).toBeDefined();
    expect(parent?.error).not.toBeNull();
    const child = parent?.steps?.find((step) => step.title.includes('断言行数文案'));
    expect(child?.error).not.toBeNull();

    // 归因口径（可验证的部分）：生成 spec 里确实存在「外层 semantic 调用行 + 内联原子断言行」，
    // 且外层调用行通过 box:true + params 记录了 semanticId/args；报告侧用父子步骤 error 定位到「语义实现」。
    const specPreview = unwrap<{ text: string }>(await getSpecPreview(caseRecord.id));
    const lines = specPreview.text.split('\n');
    const parentLine = lines.findIndex((line) => line.includes('复用：注定失败的语义')) + 1;
    const innerLine = lines.findIndex((line) => line.includes('注定失败') && line.includes('toHaveText')) + 1;
    const outerLine = lines.findIndex((line) => line.includes('box: true')) + 1;
    expect(parentLine).toBeGreaterThan(0);
    expect(innerLine).toBeGreaterThan(0);
    expect(outerLine).toBeGreaterThan(0);
    expect(parentLine).toBeLessThan(innerLine);
    expect(innerLine).toBeLessThan(outerLine);
    expect(lines[outerLine - 1]).toContain(`semanticId: "${semantic.id}"`);
    expect(lines[outerLine - 1]).toContain('args: { "n": "1" }');

    // errorLocation 指向语义调用点：外层 test.step(父步骤标题) 在生成 spec 中的行号
    expect(attempt?.error?.location?.file ?? '').toMatch(/\.spec\.ts$/);
    expect(attempt?.error?.location?.line).toBe(parentLine);
    expect(attempt?.error?.location?.line).not.toBe(innerLine);

    saveJson(SCENARIO, 'semantic-inner-failure.json', {
      semanticId: semantic.id,
      caseId: caseRecord.id,
      run: { id: run.id, status: run.status, stats: run.stats },
      itemOutcome: item?.outcome,
      attempt: {
        status: attempt?.status,
        error: errorMessage,
        location: attempt?.error?.location ?? null,
        locationAvailable: attempt?.error?.location !== undefined,
        locationDerivedFrom: 'enclosing test.step line in generated spec',
      },
      parent: { title: parent?.title, error: parent?.error, children: parent?.steps?.map((step) => ({ title: step.title, error: step.error })) },
      specLines: { innerLine, outerLine },
    });
  });
});

interface WorkspaceRun {
  status: number;
  stdout: string;
  stderr: string;
}

/** 以当前 node 运行 workspace.mjs（系统临时目录内的根，跑完由调用方删除） */
function runWorkspace(args: string[]): WorkspaceRun {
  const result = spawnSync(process.execPath, [WS_SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env },
    timeout: 120_000,
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function parseWorkspaceJson(stdout: string): Record<string, unknown> {
  const start = stdout.indexOf('{');
  if (start === -1) throw new Error('workspace.mjs 未输出 JSON：' + stdout.slice(0, 500));
  return JSON.parse(stdout.slice(start)) as Record<string, unknown>;
}
