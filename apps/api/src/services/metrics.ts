/**
 * 只读度量服务（评审 B2）。
 *
 * 要解决的问题：AUTO_CLOSE_RATE_SQL 早就按「用例链路」口径写好了，但**只有单测在跑它** ——
 * 没有任何生产调用方，看板拿不到这个数，闭环率等于「算得对但没人看」。
 * 本模块把**同一份 SQL** 接到 GET /api/v1/metrics：口径只有一份，看板 / 报表 / 评审都读这里。
 *
 * 纪律：
 * - 只读：只有 SELECT，不写库、不建 run、不触发 probe/升级，无任何副作用；
 * - 不另写口径：SQL、除法与口径文案全部复用 escalation.ts 的导出
 *   （AUTO_CLOSE_RATE_SQL / autoCloseRate / AUTO_CLOSE_RATE_SEMANTICS），本文件不写第二份 SQL；
 * - 分母为 0 → rate=null（「还没有失败用例」不等于 0%），并带可直接展示的 note 说明。
 */

import type { DatabaseSync } from 'node:sqlite';
import { isoNow } from '../utils.ts';
import { AUTO_CLOSE_RATE_SEMANTICS, AUTO_CLOSE_RATE_SQL, autoCloseRate } from './escalation.ts';

/** 自动闭环率（按用例链路；rate 0..1，四位小数；分母 0 → null） */
export interface AutoCloseRateMetric {
  /** 分子：坏过、升级过、且失败之后又跑通过的用例数 */
  closedCases: number;
  /** 分母：至少失败过一次的用例数 */
  failedCases: number;
  /** closedCases / failedCases；分母为 0 → null（未采集，不编 0%） */
  rate: number | null;
  /** rate 的读法（为 null 时说明原因；有值时给百分比文案） */
  note: string | null;
}

/** GET /api/v1/metrics 的响应体（只读；看板/CI 可直接消费） */
export interface MetricsPayload {
  autoCloseRate: AutoCloseRateMetric;
  semantics: {
    /** 分子口径（复用 AUTO_CLOSE_RATE_SEMANTICS，不另写一份文案） */
    numerator: string;
    /** 分母口径 */
    denominator: string;
    /** 统计单位：用例链路（不是 run） */
    unit: 'case';
    /** 生产取数来源：证明这个数字由哪条 SQL 算出，防「另写一套口径」 */
    source: 'AUTO_CLOSE_RATE_SQL';
    /** rate 的精确定义（含分母 0 的处理） */
    rateDefinition: string;
  };
  /** 生成时间（UTC ISO 毫秒） */
  generatedAt: string;
}

/**
 * 生产取数：直接执行 AUTO_CLOSE_RATE_SQL（本文件不写第二份 SQL）。
 * 返回分子在前、分母在后，与 autoCloseRate() 的入参形状一致。
 */
export function readAutoCloseCounts(db: DatabaseSync): { closedCases: number; failedCases: number } {
  const row = db.prepare(AUTO_CLOSE_RATE_SQL).get() as unknown as
    | { closedCases?: number | bigint; failedCases?: number | bigint }
    | undefined;
  return {
    closedCases: Number(row?.closedCases ?? 0),
    failedCases: Number(row?.failedCases ?? 0),
  };
}

/** 组装度量响应（纯读；now 可注入便于单测固定时间） */
export function buildMetrics(db: DatabaseSync, now: () => string = isoNow): MetricsPayload {
  const counts = readAutoCloseCounts(db);
  const rate = autoCloseRate(counts);
  return {
    autoCloseRate: {
      ...counts,
      rate,
      note:
        rate === null
          ? '还没有失败用例（failedCases=0）：闭环率不成立，返回 null 而不是 0%'
          : `闭环率 ${Math.round(rate * 10000) / 100}%（${counts.closedCases}/${counts.failedCases} 个用例）`,
    },
    semantics: {
      numerator: AUTO_CLOSE_RATE_SEMANTICS.numerator,
      denominator: AUTO_CLOSE_RATE_SEMANTICS.denominator,
      unit: AUTO_CLOSE_RATE_SEMANTICS.unit,
      source: 'AUTO_CLOSE_RATE_SQL',
      rateDefinition:
        'rate = closedCases / failedCases（0..1，四位小数）；failedCases=0 → rate=null（未采集，不按 0% 展示）',
    },
    generatedAt: now(),
  };
}
