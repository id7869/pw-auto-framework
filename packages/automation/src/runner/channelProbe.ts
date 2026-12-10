/**
 * 通道矩阵探针（P1-2 / plan §5 N2、§6.5）。
 *
 * 做什么：按「通道 × 输入方式 × repeat」跑同一控件的同一动作，把通过/失败次数与业务请求数
 * 聚合成 contrastMatrix —— 它回答的是「换个通道就能过，还是所有通道都不行」。
 *
 * 纪律：
 * - 执行器**必须注入**（ContrastProbeExecutor），本模块不启动浏览器、不碰 Playwright：
 *   单测用假执行器就能把聚合与判定跑全；真执行器由 C1 升级控制器（P1-4）接进来；
 * - 聚合与判定是纯函数（aggregateContrast / decideContrastVerdict），可单独断言；
 * - 矩阵是**常驻证据**：调用方负责把它落库并打上 tags（含 probe），保留策略会跳过它。
 */

import {
  CONTRAST_PROBE_REPEAT,
  CONTRAST_VERDICT_LABELS,
  type ContrastCell,
  type ContrastInput,
  type ContrastMatrix,
  type ContrastVerdict,
  type EscalationChannel,
} from '@pw-auto/contracts';

/** 矩阵的一格要测什么（通道 + 输入方式） */
export interface ContrastCellSpec {
  channel: EscalationChannel;
  input: ContrastInput;
}

/** 单次尝试的结果：是否通过 + 这次观测到的业务请求数 + 失败摘要 */
export interface ContrastAttempt {
  ok: boolean;
  netRequests: number;
  note?: string;
}

/** 探针执行器（可注入；同步或异步都支持）。attempt 从 1 开始。 */
export type ContrastProbeExecutor = (
  spec: ContrastCellSpec,
  attempt: number,
) => Promise<ContrastAttempt> | ContrastAttempt;

/**
 * 缺省矩阵：按 plan §5 N2 的对照意图选取 —— role/fill（声明式基线）、dispatch/fill（合成事件）、
 * coord/type（坐标 + 逐字输入）、networkWait/fill（网络就绪后再交互）。
 * 不做 4×2 全笛卡尔：探针要跑在真实页面上，格数越多越慢；这四格已能分出「通道 vs 产品」。
 */
export const DEFAULT_CONTRAST_CELLS: readonly ContrastCellSpec[] = [
  { channel: 'role', input: 'fill' },
  { channel: 'dispatch', input: 'fill' },
  { channel: 'coord', input: 'type' },
  { channel: 'networkWait', input: 'fill' },
];

export interface ChannelProbeInput {
  runId: string;
  caseId: string;
  /** 每格重复次数（缺省 3） */
  repeat?: number;
  cells?: readonly ContrastCellSpec[];
  execute: ContrastProbeExecutor;
  /** 时钟（可注入，便于单测固定 generatedAt） */
  now?: () => string;
}

/**
 * 判定口径（纯函数）：
 * 1) 存在「全通过」通道且存在「全失败」通道（且两者通道不同）→ channel（对照成立）；
 * 2) 否则只要有一格时好时坏 → unstable；
 * 3) 其余（全通过 / 全失败 / 无差异）→ noContrast（不下结论）。
 */
export function decideContrastVerdict(
  cells: readonly ContrastCell[],
  repeat: number,
): { verdict: ContrastVerdict; reasons: string[] } {
  const fullPass = cells.filter((cell) => cell.pass >= repeat && cell.fail === 0);
  const fullFail = cells.filter((cell) => cell.fail >= repeat && cell.pass === 0);
  const cellLabel = (cell: ContrastCell): string => `${cell.channel}/${cell.input}`;

  const contrast = fullPass.filter((passed) => fullFail.some((failed) => failed.channel !== passed.channel));
  if (contrast.length > 0) {
    const passedChannels = [...new Set(contrast.map((cell) => cell.channel))];
    const failedChannels = [...new Set(fullFail.filter((failed) => passedChannels.includes(failed.channel) ? false : true).map((cell) => cell.channel))];
    return {
      verdict: 'channel',
      reasons: [
        `对照成立：${contrast.map(cellLabel).join('、')} 全通过（${repeat}/${repeat}），${fullFail.map(cellLabel).join('、')} 全失败（0/${repeat}）`,
        `可通过通道：${passedChannels.join('、')}；失败通道：${failedChannels.join('、')} —— 同一控件换通道即可通过，问题在自动化通道而非产品`,
      ],
    };
  }

  const flaky = cells.filter((cell) => cell.pass > 0 && cell.fail > 0);
  if (flaky.length > 0) {
    return {
      verdict: 'unstable',
      reasons: [
        `同格结果不一致：${flaky.map((cell) => `${cellLabel(cell)} 通过 ${cell.pass} / 失败 ${cell.fail}`).join('；')}`,
        '没有出现「一档全过、另一档全败」的对照，先按时序不稳处理（可加大等待或用网络就绪通道复核）',
      ],
    };
  }

  const allPass = cells.every((cell) => cell.pass >= repeat);
  const allFail = cells.every((cell) => cell.pass === 0);
  return {
    verdict: 'noContrast',
    reasons: [
      allPass
        ? `全部通道均通过（${repeat}/${repeat}）：本控件没有通道差异，矩阵不产出通道结论`
        : allFail
          ? '全部通道均失败：没有可对照的「可通过通道」，不能据此判定是通道问题（需要产品侧证据或环境证据）'
          : '各通道结果没有形成「全过 vs 全败」的对照，矩阵不产出通道结论',
    ],
  };
}

/** 纯聚合：把每格的尝试结果压成 ContrastCell，再交给 decideContrastVerdict 判定 */
export function aggregateContrast(input: {
  runId: string;
  caseId: string;
  repeat: number;
  cells: readonly ContrastCellSpec[];
  attempts: readonly (readonly ContrastAttempt[])[];
  now?: () => string;
}): ContrastMatrix {
  const cells: ContrastCell[] = input.cells.map((spec, index) => {
    const attempts = input.attempts[index] ?? [];
    const pass = attempts.filter((attempt) => attempt.ok).length;
    const fail = attempts.length - pass;
    const netRequests = attempts.reduce((sum, attempt) => sum + Math.max(0, attempt.netRequests), 0);
    const notes = attempts
      .filter((attempt) => !attempt.ok && attempt.note !== undefined && attempt.note !== '')
      .map((attempt) => String(attempt.note).slice(0, 300))
      .slice(0, 20);
    return {
      channel: spec.channel,
      input: spec.input,
      pass,
      fail,
      netRequests,
      ...(notes.length === 0 ? {} : { notes }),
    };
  });
  const { verdict, reasons } = decideContrastVerdict(cells, input.repeat);
  return {
    runId: input.runId,
    caseId: input.caseId,
    generatedAt: (input.now ?? (() => new Date().toISOString()))(),
    repeat: input.repeat,
    cells,
    verdict,
    // 结论标签放第一条：前端/报表不用再自己映射
    reasons: [`结论：${CONTRAST_VERDICT_LABELS[verdict]}`, ...reasons],
    tags: ['probe', 'contrast-matrix'],
  };
}

/**
 * 跑一次通道矩阵（唯一入口）：按格 × repeat 调注入的执行器，再聚合判定。
 * 执行器抛错按「该次失败」计入（note 带错误消息），不中断整张矩阵 ——
 * 探针的目的是拿对照，不是把第一次异常放大成整轮失败。
 */
export async function runChannelProbe(input: ChannelProbeInput): Promise<ContrastMatrix> {
  const repeat = input.repeat ?? CONTRAST_PROBE_REPEAT;
  const cells = input.cells === undefined ? DEFAULT_CONTRAST_CELLS : input.cells;
  const attempts: ContrastAttempt[][] = [];
  for (const spec of cells) {
    const perCell: ContrastAttempt[] = [];
    for (let attempt = 1; attempt <= repeat; attempt += 1) {
      try {
        perCell.push(await input.execute(spec, attempt));
      } catch (error) {
        perCell.push({
          ok: false,
          netRequests: 0,
          note: error instanceof Error ? error.message : String(error),
        });
      }
    }
    attempts.push(perCell);
  }
  return aggregateContrast({
    runId: input.runId,
    caseId: input.caseId,
    repeat,
    cells,
    attempts,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
}
