/**
 * 证据门（P0-3 / plan §5 N5、§6.4、§7「证据门禁」）。
 *
 * 要挡住的错误做法：拿一条「MCP 点击无效」的证据就对外说「产品缺陷」。
 * 这里的做法只有一句话 —— 把「下结论」变成可机器校验的申报：
 *   结论 × 证据类（E1–E4）× 可复现次数（≥3）。
 *
 * 纪律（与 diagnosis 同源）：
 * - 纯函数：输入只有「申报 + 运行最终状态」，输出 violations；不读库、不联网、不调 LLM，无 IO；
 * - 只有 E1–E4 四类**机器**证据作数：人工对照不是证据类（也进不来——EVIDENCE_KINDS 里就没有它）；
 * - 违规必须说清「缺什么」，因为这条错误的唯一出路是去补对应证据，而不是改断言。
 *
 * 两个判定时机（同一个纯函数，context 不同）：
 * 1) run 创建前：只看申报本身（结构规则）——enforce 缺省直接 422，不建工作区、不消耗排队名额；
 * 2) run finalize：再带上运行最终状态判一次 —— 抓「运行已经全绿/被取消，却声明了失败类结论」。
 *
 * t48（评审 B1）E1 的语义按结论区分，不再一刀切：
 * - **产品缺陷** 的 E1 = 跨通道对照**且全通道失败**（矩阵里没有任何通道 pass>0、verdict≠channel）；
 * - **通道问题** 的 E1 = 存在**可通过通道**的对照（verdict='channel'）；
 * - testData(E3) / environment(E4) / unstable **不要求**通道矩阵（E3 是「只改一个变量」的对照，与通道无关）。
 * 一句话：产品缺陷需要全通道失败，通道问题需要存在可通过通道 —— 两者方向相反，不能共用同一条判据。
 *
 * t54（第二轮评审）再补一条前置：**矩阵完整性**。方向判定之前必须确认矩阵真的是一份「全通道对照」——
 * cells 非空、覆盖定位通道集合（role/dispatch/coord，与 diagnosis.ts 的 ATTRIBUTION_MATRIX_CHANNELS 同源）、
 * repeat ≥ 3 且每格实测 ≥ 3 次（plan P3「三次一致」）；
 * 不完整 → EVIDENCE_MATRIX_INCOMPLETE，**不进入方向判定**（空矩阵/单通道/只跑 networkWait 都不是「全通道失败」）。
 */

import {
  CONTRAST_PROBE_REPEAT,
  ESCALATION_CHANNELS,
  EVIDENCE_ITEM_MIN_RUNS,
  EVIDENCE_KIND_LABELS,
  resolveEvidenceGateMode,
  type ConclusionKind,
  type EvidenceGate,
  type EvidenceGateClaim,
  type ContrastMatrix,
  type EvidenceGateViolation,
  type EvidenceKind,
  type RunStatus,
} from '@pw-auto/contracts';

/** 违规规则名（机器码；稳定、可断言，别当文案用） */
export const EVIDENCE_GATE_RULE_IDS = [
  'EVIDENCE_EMPTY',
  'REPRODUCIBLE_RUNS_BELOW_MIN',
  'PRODUCT_DEFECT_REQUIRES_E1_E2',
  'AUTOMATION_CHANNEL_REQUIRES_E1',
  'TEST_DATA_REQUIRES_E3',
  'ENVIRONMENT_REQUIRES_E4',
  'UNSTABLE_REQUIRES_E3_OR_STABLE_FALSE',
  'PRODUCT_DEFECT_CONTRADICTS_UNSTABLE',
  'CONTRAST_MATRIX_REF_REQUIRED',
  'CONCLUSION_CONTRADICTS_RUN_OUTCOME',
  // t43 / 评审 F3：矩阵**内容**校验（前 10 条结构规则只看申报自身，这几条看证据是否真的能解析）
  'EVIDENCE_MATRIX_REF_UNRESOLVED',
  'EVIDENCE_MATRIX_NO_PASSING_CHANNEL',
  // t48 / 评审 B1：E1 的方向按结论区分 —— 产品缺陷要「全通道失败」，通道问题要「存在可通过通道」。
  // 只追加机器码（既有码语义不变）；两个方向各有一条专属规则，报表与测试能分清是哪种方向错了。
  'EVIDENCE_MATRIX_HAS_PASSING_CHANNEL',
  // t54 / 评审（第二轮）：矩阵**完整性**不达标（空矩阵 / 只跑一两条通道 / 不到 3 次）时，
  // 「全通道失败」与「存在可通过通道」都无从谈起 —— 必须先判这一条，绝不放行方向判定。
  'EVIDENCE_MATRIX_INCOMPLETE',
] as const;
export type EvidenceGateRuleId = (typeof EVIDENCE_GATE_RULE_IDS)[number];

/**
 * 结论 → 必须的证据类（plan §5 N5 匹配表逐行落地）。
 * unstable 用规则而不是固定证据类表达（E3 **或** stable=false + 三次记录），所以这里是空数组。
 */
export const CONCLUSION_REQUIRED_EVIDENCE: Record<ConclusionKind, readonly EvidenceKind[]> = {
  productDefect: ['crossChannelContrast', 'productSideObservable'],
  automationChannel: ['crossChannelContrast'],
  testData: ['singleVariableControl'],
  environment: ['baselineDelta'],
  unstable: [],
  unknown: [],
};

/** 结论中文名（进提示；与 CONCLUSION_KINDS 一一对应） */
const CONCLUSION_LABELS: Record<ConclusionKind, string> = {
  automationChannel: '自动化通道问题',
  productDefect: '产品缺陷',
  testData: '测试数据问题',
  environment: '环境问题',
  unstable: '不稳定',
  unknown: '未知',
};

function violation(rule: EvidenceGateRuleId, message: string): EvidenceGateViolation {
  return { rule, message };
}

function kindsOf(claim: EvidenceGateClaim): EvidenceKind[] {
  return [...new Set(claim.evidence.map((item) => item.kind))];
}

function labels(kinds: readonly EvidenceKind[]): string {
  return kinds.map((kind) => EVIDENCE_KIND_LABELS[kind]).join(' + ');
}

/**
 * 结构规则（run 创建前 / finalize 都会跑）——只看申报自身，不依赖运行结果。
 * 顺序固定：先「有没有证据」，再「证据够不够次数」，最后「结论与证据类是否匹配」。
 */
export function evaluateEvidenceClaim(claim: EvidenceGateClaim): EvidenceGateViolation[] {
  const violations: EvidenceGateViolation[] = [];
  const kinds = kindsOf(claim);

  if (claim.evidence.length === 0) {
    violations.push(violation('EVIDENCE_EMPTY', '没有任何证据：结论必须由 E1–E4 机器证据支撑（人工对照不算证据）'));
  }

  for (const item of claim.evidence) {
    if (item.reproducibleRuns < EVIDENCE_ITEM_MIN_RUNS) {
      violations.push(
        violation(
          'REPRODUCIBLE_RUNS_BELOW_MIN',
          `${EVIDENCE_KIND_LABELS[item.kind]} 只复现 ${item.reproducibleRuns} 次，低于要求 ${EVIDENCE_ITEM_MIN_RUNS} 次：单次偶发不得定性`,
        ),
      );
    }
  }

  const missing = CONCLUSION_REQUIRED_EVIDENCE[claim.conclusion].filter((kind) => !kinds.includes(kind));
  if (missing.length > 0) {
    const rule: EvidenceGateRuleId =
      claim.conclusion === 'productDefect'
        ? 'PRODUCT_DEFECT_REQUIRES_E1_E2'
        : claim.conclusion === 'automationChannel'
          ? 'AUTOMATION_CHANNEL_REQUIRES_E1'
          : claim.conclusion === 'testData'
            ? 'TEST_DATA_REQUIRES_E3'
            : 'ENVIRONMENT_REQUIRES_E4';
    violations.push(
      violation(
        rule,
        `${CONCLUSION_LABELS[claim.conclusion]}结论缺少 ${labels(missing)}（现有：${kinds.length === 0 ? '无' : labels(kinds)}）`,
      ),
    );
  }

  if (claim.conclusion === 'unstable' && !kinds.includes('singleVariableControl') && claim.stable !== false) {
    violations.push(
      violation(
        'UNSTABLE_REQUIRES_E3_OR_STABLE_FALSE',
        `不稳定结论需要 ${EVIDENCE_KIND_LABELS.singleVariableControl}，或显式声明 stable=false（当前 stable=${String(claim.stable)}）`,
      ),
    );
  }

  if (claim.conclusion === 'productDefect' && claim.stable === false) {
    violations.push(
      violation(
        'PRODUCT_DEFECT_CONTRADICTS_UNSTABLE',
        '声明了 stable=false（偶发）却要定性产品缺陷：偶发失败先按不稳定处理，不得当产品缺陷',
      ),
    );
  }

  // t48（评审 B1）：只有 E1（跨通道对照）跟通道矩阵绑定；E3 是「只改一个变量」的对照，
  // 与通道矩阵不是同一件事，E4 / unstable 更不需要 —— 不得强制它们提供通道矩阵。
  const needsMatrix = kinds.includes('crossChannelContrast');
  if (needsMatrix && claim.contrastMatrixRef === undefined) {
    violations.push(
      violation(
        'CONTRAST_MATRIX_REF_REQUIRED',
        `使用了 ${EVIDENCE_KIND_LABELS.crossChannelContrast}（E1 跨通道对照），必须给出 contrastMatrixRef（矩阵在哪：matrix:<runId> 或 case:<caseId>）；E3/E4 不要求通道矩阵`,
      ),
    );
  }

  return violations;
}

/**
 * 矩阵引用解析目标（M1）：一个 ref 可能对应多条候选 —— 裸 id 先按 runId 找，找不到再按 caseId 找。
 */
export type MatrixRefTarget = { kind: 'run' | 'case'; value: string };

/**
 * 解析 contrastMatrixRef（纯字符串解析，不查库）：
 * - matrix:<runId> / run:<runId> → 该 run 名下的矩阵；
 * - case:<caseId>              → 该用例的矩阵（缺省取最近一份）；
 * - 裸 id                      → 先按 runId，再按 caseId（历史写法兼容）；
 * - 空串 / 含非法字符           → null（调用方判 EVIDENCE_MATRIX_REF_UNRESOLVED）。
 */
export function parseMatrixRef(ref: string): MatrixRefTarget[] | null {
  const trimmed = ref.trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('case:')) {
    const value = trimmed.slice('case:'.length);
    return value === '' ? null : [{ kind: 'case', value }];
  }
  if (trimmed.startsWith('matrix:')) {
    const value = trimmed.slice('matrix:'.length);
    return value === '' ? null : [{ kind: 'run', value }];
  }
  if (trimmed.startsWith('run:')) {
    const value = trimmed.slice('run:'.length);
    return value === '' ? null : [{ kind: 'run', value }];
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(trimmed)) return null;
  return [
    { kind: 'run', value: trimmed },
    { kind: 'case', value: trimmed },
  ];
}

/** 候选目标的中文写法（进提示，便于用户照抄） */
function describeMatrixTarget(target: MatrixRefTarget): string {
  return target.kind === 'run' ? `matrix:${target.value}` : `case:${target.value}`;
}

/**
 * 矩阵语境：由调用方注入**精确解析**（M1 / 评审）。
 *
 * 为什么是回调而不是「一份矩阵」：ref 里写着 runId/caseId，解析必须照 ref 去取；
 * 拿「最近 N 个 run 里的第一份矩阵」去校验任意 ref，会误拒更早的合法 ref，
 * 还会用 A 的矩阵去校验 B 的 ref（A/B 同用例时尤其隐蔽）。
 */
export interface ContrastMatrixContext {
  resolve: (target: MatrixRefTarget) => ContrastMatrix | null;
}

/** 单格的可读标签（进违规说明：哪个通道 / 输入方式能过） */
function cellLabelOf(cell: ContrastMatrix['cells'][number]): string {
  const total = cell.pass + cell.fail;
  return `${cell.channel}/${cell.input} 通过 ${cell.pass}/${total}`;
}

/**
 * 「全通道」要求的通道集合（t54 / 第二轮评审）。
 *
 * 与 `diagnosis.ts` 的 `ATTRIBUTION_MATRIX_CHANNELS` **同源**：定位通道 = role / dispatch / coord。
 * `networkWait` 是「先等业务请求就绪再交互」的等待通道，不是定位对照 —— 只跑它（或只跑它 + 别的）
 * 不能证明「全通道都失败」，所以这里从契约的 `ESCALATION_CHANNELS` 里显式排除它。
 * 探针缺省会跑四通道（含 networkWait），四通道矩阵照样满足本集合（多出来的格不影响判定）。
 */
export const MATRIX_REQUIRED_CHANNELS = ESCALATION_CHANNELS.filter((channel) => channel !== 'networkWait');
/** 每格判定所需的最少尝试次数（plan 原则 P3「三次一致」） */
export const MATRIX_MIN_ATTEMPTS = 3;

/**
 * 矩阵完整性判定（t54 / 第二轮评审）：方向再对，矩阵不完整也不能当证据。
 *
 * 四条不变量（缺一条就判 EVIDENCE_MATRIX_INCOMPLETE，**不进入方向判定**）：
 * 1) cells 非空（空矩阵不是「全通道失败」，是「没跑」）；
 * 2) 覆盖定位通道集合 `MATRIX_REQUIRED_CHANNELS`（role / dispatch / coord）——
 *    只跑一条通道、或只跑 networkWait，都说不了「全通道都失败」；
 * 3) `matrix.repeat >= 3`（plan 原则 P3「三次一致」：重复不够的失败不可定性）；
 * 4) 每格实际尝试次数 `pass + fail >= 3`（防止 repeat 字段写 3 但格子是空的/被裁剪）。
 *
 * 返回 null = 完整；返回字符串 = 缺什么（进违规 message，便于直接照着补测）。
 */
export function matrixCompletenessIssue(matrix: ContrastMatrix): string | null {
  if (matrix.cells.length === 0) {
    return '矩阵没有任何单元格（cells 为空）——空矩阵代表「没跑过」，不是「全通道失败」';
  }
  const covered = new Set(matrix.cells.map((cell) => cell.channel));
  const missing = MATRIX_REQUIRED_CHANNELS.filter((channel) => !covered.has(channel));
  if (missing.length > 0) {
    return `矩阵只覆盖了 ${[...covered].join('/')}，缺少定位通道 ${missing.join('/')}（要求集合：${MATRIX_REQUIRED_CHANNELS.join('/')}；networkWait 是等待通道，不算定位对照）——只跑这些说不了「全通道」`;
  }
  if (matrix.repeat < MATRIX_MIN_ATTEMPTS) {
    return `矩阵 repeat=${matrix.repeat} < ${MATRIX_MIN_ATTEMPTS}：plan 原则 P3 要求「三次一致」才算事实，重复不足的失败不能定性`;
  }
  const thin = matrix.cells.filter((cell) => cell.pass + cell.fail < MATRIX_MIN_ATTEMPTS);
  if (thin.length > 0) {
    return `矩阵有 ${thin.length} 格实际尝试次数 < ${MATRIX_MIN_ATTEMPTS}（${thin
      .map(cellLabelOf)
      .join('、')}）——repeat 写了也算不完整，必须真的跑满 3 次`;
  }
  return null;
}

/** 完整性不达标的统一违规（方向判定之前先过这一关） */
function incompleteViolation(matrix: ContrastMatrix, intent: string): EvidenceGateViolation[] | null {
  const issue = matrixCompletenessIssue(matrix);
  if (issue === null) return null;
  return [
    violation(
      'EVIDENCE_MATRIX_INCOMPLETE',
      `${issue}：矩阵不完整，不能作为「${intent}」的依据。补救办法：**另建一个 run** 再跑 POST /api/v1/runs/{新 runId}/probe（缺省四通道 + repeat=3）——同一个 run 的 probe 是**幂等回放**，不会覆盖旧矩阵`,
    ),
  ];
}

/**
 * probe 请求的完整性校验（t58 / 第四轮评审 R4-M2-PROBE-EMPTY-CELLS）。
 *
 * 与证据门**同一套判据**（MATRIX_REQUIRED_CHANNELS / MATRIX_MIN_ATTEMPTS），不写第二套：
 * probe 请求本身就能判出「这张矩阵注定不完整」，就不要先跑再让证据门拒 —— 提前 422。
 * 判据（与 matrixCompletenessIssue 对齐）：
 * 1) `cells` 显式给出时不能是空数组（不传 = 跑缺省四通道，合法）；
 * 2) `cells` 显式给出时必须覆盖定位通道 role / dispatch / coord；
 * 3) `repeat`（缺省 CONTRAST_PROBE_REPEAT=3）必须 ≥ MATRIX_MIN_ATTEMPTS —— 否则每格跑不满 3 次。
 *
 * 返回空数组 = 合法；返回的字符串每条都能直接进 422 的 details（中文、可执行）。
 */
export function probeRequestIssues(input: {
  repeat?: number | undefined;
  cells?: readonly { channel: string; input: string }[] | undefined;
}): string[] {
  const issues: string[] = [];
  const repeat = input.repeat ?? CONTRAST_PROBE_REPEAT;
  if (input.cells !== undefined) {
    if (input.cells.length === 0) {
      issues.push('cells 不能是空数组：不传 = 跑缺省四通道对照；要自定义就至少给出定位通道 role/dispatch/coord');
    } else {
      const covered = new Set(input.cells.map((cell) => cell.channel));
      const missing = MATRIX_REQUIRED_CHANNELS.filter((channel) => !covered.has(channel));
      if (missing.length > 0) {
        issues.push(
          `cells 缺少定位通道 ${missing.join('/')}（要求集合：${MATRIX_REQUIRED_CHANNELS.join('/')}；networkWait 是等待通道，不算定位对照）——只跑这些的矩阵当不了证据门 E1`,
        );
      }
    }
  }
  if (repeat < MATRIX_MIN_ATTEMPTS) {
    issues.push(
      `repeat=${repeat} < ${MATRIX_MIN_ATTEMPTS}：每格跑不满 ${MATRIX_MIN_ATTEMPTS} 次，矩阵不满足「三次一致」（plan 原则 P3）`,
    );
  }
  return issues;
}

/**
 * 方向一（productDefect）：E1 必须是「**全通道失败**」矩阵 —— 没有任何通道 pass>0，且 verdict≠channel。
 * 只要有通道能过，就说明问题在通道（automationChannel），不是产品缺陷。
 */
function judgeAllChannelsFailed(matrix: ContrastMatrix): EvidenceGateViolation[] {
  // t54：先判完整性 —— 空矩阵 / 单通道 / 次数不足都不能按「全通道失败」放行
  const incomplete = incompleteViolation(matrix, '全通道失败');
  if (incomplete !== null) return incomplete;
  const passing = matrix.cells.filter((cell) => cell.pass > 0);
  if (passing.length === 0 && matrix.verdict !== 'channel') return [];
  const detail =
    passing.length === 0
      ? `矩阵 verdict=${matrix.verdict}`
      : `矩阵 verdict=${matrix.verdict}，且存在可通过通道（${passing.map(cellLabelOf).join('、')}）`;
  return [
    violation(
      'EVIDENCE_MATRIX_HAS_PASSING_CHANNEL',
      `${detail}：产品缺陷需要「全通道失败」矩阵（所有通道 pass=0 且 verdict≠channel）——存在可通过通道说明问题在自动化通道，请改用 automationChannel 结论，或补一份真正的全通道失败矩阵`,
    ),
  ];
}

/**
 * 方向二（automationChannel）：E1 必须是「**存在可通过通道**」的对照（verdict=channel）。
 * 全通道失败不是通道问题 —— 那种矩阵是产品缺陷的材料（还得叠 E2），不是这一条。
 */
function judgePassingChannel(matrix: ContrastMatrix): EvidenceGateViolation[] {
  // t54：同上 —— 不完整的矩阵也不能证明「存在可通过通道」
  const incomplete = incompleteViolation(matrix, '存在可通过通道');
  if (incomplete !== null) return incomplete;
  if (matrix.verdict === 'channel') return [];
  return [
    violation(
      'EVIDENCE_MATRIX_NO_PASSING_CHANNEL',
      `矩阵 verdict=${matrix.verdict}（${matrix.reasons[0] ?? '无说明'}）：通道问题需要「存在可通过通道」的对照（某通道全过、另一通道全败）；没有可通过通道说明不是通道问题——产品缺陷才需要全通道失败矩阵`,
    ),
  ];
}

/**
 * 矩阵内容规则（t43 / 评审 F3；t48 / 评审 B1 修正方向）。
 *
 * 参数语义：
 * - context === undefined → **不评估**（调用方没给矩阵语境；纯申报单测与创建前门禁保持既有语义）；
 * - context 给定 → 按 ref **精确**解析出那一份矩阵；先判**完整性**（t54），再按结论类型判方向：
 *   - productDefect     → 全通道失败（judgeAllChannelsFailed）；
 *   - automationChannel → 存在可通过通道（judgePassingChannel）；
 *   - 其它声明了 E1 的结论只要求 ref 能解析到矩阵，不追加方向判定。
 *
 * 只有 E1（crossChannelContrast）与通道矩阵绑定；E3/E4/unstable 不评估矩阵（t48 / B1）。
 */
export function evaluateMatrixEvidence(
  claim: EvidenceGateClaim,
  context: ContrastMatrixContext | undefined,
): EvidenceGateViolation[] {
  if (context === undefined) return [];
  if (!kindsOf(claim).includes('crossChannelContrast')) return [];

  const ref = claim.contrastMatrixRef;
  // 缺 ref 已由结构规则判 CONTRAST_MATRIX_REF_REQUIRED，这里不重复报同一条
  if (ref === undefined) return [];

  const targets = parseMatrixRef(ref);
  if (targets === null) {
    return [
      violation(
        'EVIDENCE_MATRIX_REF_UNRESOLVED',
        `contrastMatrixRef="${ref}" 无法解析：请写成 matrix:<runId> 或 case:<caseId>，且必须指向真实产出过矩阵的运行`,
      ),
    ];
  }

  let matrix: ContrastMatrix | null = null;
  for (const target of targets) {
    const found = context.resolve(target);
    if (found !== null) {
      matrix = found;
      break;
    }
  }
  if (matrix === null) {
    return [
      violation(
        'EVIDENCE_MATRIX_REF_UNRESOLVED',
        `contrastMatrixRef="${ref}" 解析不到通道矩阵（${targets.map(describeMatrixTarget).join(' / ')} 都没有矩阵）：先跑 POST /api/v1/runs/{runId}/probe 生成矩阵（探针未接入时返回 501，那是「还没取证」，不是「全通道失败」）`,
      ),
    ];
  }

  if (claim.conclusion === 'productDefect') return judgeAllChannelsFailed(matrix);
  if (claim.conclusion === 'automationChannel') return judgePassingChannel(matrix);
  return [];
}

/** finalize 才追加的规则：结论不得与运行最终结果矛盾 */
export function evaluateConclusionAgainstRun(
  claim: EvidenceGateClaim,
  runStatus: RunStatus,
): EvidenceGateViolation[] {
  // unknown 等于「不下结论」，与运行结果不冲突
  if (claim.conclusion === 'unknown') return [];
  if (runStatus === 'passed') {
    return [
      violation(
        'CONCLUSION_CONTRADICTS_RUN_OUTCOME',
        `运行已全绿（passed），与「${CONCLUSION_LABELS[claim.conclusion]}」结论矛盾：失败类结论只能来自失败的运行`,
      ),
    ];
  }
  if (runStatus === 'cancelled') {
    return [
      violation(
        'CONCLUSION_CONTRADICTS_RUN_OUTCOME',
        '运行被取消（cancelled），没有跑完就不得下结论：请重跑后再申报',
      ),
    ];
  }
  return [];
}

/**
 * 证据门全量判定（唯一出口）：结构规则 +（可选）运行结果一致性。
 * verdict 与 violations 强绑定，契约 schema 会再校验一次，避免「拒绝了却说不出为什么」。
 */
/** 证据门语境：运行最终状态 + 矩阵语境（M1：精确解析优先，单份矩阵只作兼容入口） */
export interface EvidenceGateContext {
  runStatus?: RunStatus | null;
  /**
   * 矩阵内容语境（t43 / t48）：undefined = 不评估（保持既有语义）；
   * contrastMatrixOf = 按 ref 精确解析（生产路径）；contrastMatrix = 只认这一份（白盒/兼容）。
   */
  contrastMatrixOf?: ((target: MatrixRefTarget) => ContrastMatrix | null) | undefined;
  contrastMatrix?: ContrastMatrix | null;
}

/** 把两种矩阵语境归一成一个解析器（undefined = 不评估） */
function matrixContextOf(context: EvidenceGateContext): ContrastMatrixContext | undefined {
  if (context.contrastMatrixOf !== undefined) return { resolve: context.contrastMatrixOf };
  if (context.contrastMatrix === undefined) return undefined;
  const only = context.contrastMatrix;
  if (only === null) return { resolve: () => null };
  return {
    resolve: (target) =>
      (target.kind === 'run' ? target.value === only.runId : target.value === only.caseId) ? only : null,
  };
}

export function evaluateEvidenceGate(
  claim: EvidenceGateClaim,
  context: EvidenceGateContext = {},
): EvidenceGate {
  const violations = [...evaluateEvidenceClaim(claim)];
  violations.push(...evaluateMatrixEvidence(claim, matrixContextOf(context)));
  const runStatus = context.runStatus ?? null;
  if (runStatus !== null) violations.push(...evaluateConclusionAgainstRun(claim, runStatus));

  const capped = violations.slice(0, 20);
  return {
    conclusion: claim.conclusion,
    mode: resolveEvidenceGateMode(claim),
    verdict: capped.length === 0 ? 'pass' : 'fail',
    violations: capped,
    evidence: claim.evidence,
    ...(claim.contrastMatrixRef === undefined ? {} : { contrastMatrixRef: claim.contrastMatrixRef }),
    ...(claim.stable === undefined ? {} : { stable: claim.stable }),
  };
}
