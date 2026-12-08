/**
 * 失败分类器 v2 单测（plan §4.2）。
 *
 * 覆盖：
 * 1) 七类规则各有「真实错误串」样例（来自官方 @playwright/test 的实际报错文本形态）；
 * 2) 规则都没命中 → UNKNOWN 兜底（不猜、不硬塞）；
 * 3) 优先级：具体特征先于泛化的 TIMEOUT_WAIT；
 * 4) 输出结构符合契约（category 在词表内、evidence/recommendations 非空且长度受限、通过项不发射）。
 */

import { describe, expect, it } from 'vitest';
import { DIAGNOSIS_CATEGORIES, type RunItem } from '@pw-auto/contracts';
import { DIAGNOSIS_RULES, buildDiagnosis, classifyFailureText, diagnoseRunItem, isDiagnosisCategory } from '../diagnosis.ts';

/** 每类一条真实形态的错误串（不许编造特征：能被规则命中即说明样例与规则同源可测） */
const SAMPLES: { category: string; message: string }[] = [
  {
    category: 'STRICT_MODE_VIOLATION',
    message:
      "locator.click: Error: strict mode violation: getByText('保存成功') resolved to 5 elements:\n" +
      '    1) <div class="toast">保存成功</div> aka getByText(\'保存成功\').first()\n' +
      "    2) <div class=\"toast\">保存成功</div> aka getByText('保存成功').nth(1)",
  },
  {
    category: 'ACTIONABILITY_INTERCEPTED',
    message:
      "locator.click: Element is not visible\n\nCall log:\n  - waiting for getByRole('button', { name: '提交' })\n" +
      '  - locator resolved to <button>提交</button>\n  - element is not visible',
  },
  {
    category: 'TIMEOUT_WAIT',
    message:
      "locator.waitFor: Timeout 30000ms exceeded.\nCall log:\n  - waiting for locator('tbody tr') to be visible",
  },
  {
    category: 'NET_ERROR',
    message:
      "apiRequestContext.get: net::ERR_CONNECTION_REFUSED\n  - Request URL: http://127.0.0.1:8080/api/v1/orders\n  - status: 0",
  },
  {
    category: 'ASSERTION_MISMATCH',
    message:
      'Error: expect(received).toHaveText(expected)\n\nExpected string: "共 3 条"\nReceived string: "共 0 条"\n' +
      'Call log:\n  - expect.toHaveText with timeout 5000ms',
  },
  {
    category: 'NAVIGATION',
    message: 'Error: Execution context was destroyed, most likely because of a navigation',
  },
  {
    category: 'AUTH',
    message: 'apiRequestContext.get: GET /api/v1/me 401 Unauthorized\n  - response body: {"error":"登录态已失效"}',
  },
];

describe('失败分类器 v2：七类 + 兜底', () => {
  for (const sample of SAMPLES) {
    it(`${sample.category}：真实错误串可被确定性命中`, () => {
      const diagnosis = buildDiagnosis(sample.message);
      expect(diagnosis.category).toBe(sample.category);
      expect(diagnosis.evidence.length).toBeGreaterThan(0);
      expect(diagnosis.evidence.length).toBeLessThanOrEqual(50);
      for (const item of diagnosis.evidence) expect(item.length).toBeLessThanOrEqual(2000);
      expect(diagnosis.recommendations.length).toBeGreaterThan(0);
      expect(diagnosis.recommendations.length).toBeLessThanOrEqual(20);
      expect(isDiagnosisCategory(diagnosis.category)).toBe(true);
      // 词表来源唯一：类别必须来自 contracts 的 DIAGNOSIS_CATEGORIES
      expect(DIAGNOSIS_CATEGORIES).toContain(diagnosis.category);
    });
  }

  it('规则都没命中 → UNKNOWN（不许硬塞），并给出「交人工」建议', () => {
    const diagnosis = buildDiagnosis('Something totally unexpected happened near line 42');
    expect(diagnosis.category).toBe('UNKNOWN');
    expect(diagnosis.recommendations.join(' ')).toContain('规则未命中');
  });

  it('优先级：断言差异附带的 timeout 文案不得盖过 ASSERTION_MISMATCH', () => {
    const text =
      'Error: expect(received).toHaveText(expected)\n\nExpected string: "共 3 条"\nReceived string: "共 0 条"\n' +
      'Timed out 5000ms waiting for expect(locator).toHaveText(expected)';
    expect(classifyFailureText(text).category).toBe('ASSERTION_MISMATCH');
  });

  it('优先级：strict mode violation 不被 resolved N elements 之外的泛化串抢走，且命中片段进 evidence', () => {
    const result = classifyFailureText(SAMPLES[0]!.message);
    expect(result.category).toBe('STRICT_MODE_VIOLATION');
    expect(result.matched.join(' ')).toMatch(/strict mode violation|resolved to 5 elements/i);
  });

  it('规则表覆盖契约词表里的全部确定类别（UNKNOWN 是兜底，不需要规则）', () => {
    const covered = new Set(DIAGNOSIS_RULES.map((rule) => rule.category));
    for (const category of DIAGNOSIS_CATEGORIES) {
      if (category === 'UNKNOWN') continue;
      expect(covered.has(category as (typeof DIAGNOSIS_CATEGORIES)[number])).toBe(true);
    }
  });
});

describe('逐项诊断（RunItem.diagnosis）', () => {
  function itemOf(outcome: RunItem['outcome'], status: 'passed' | 'failed', message: string): RunItem {
    return {
      itemKey: 'case_1',
      caseId: 'case_1',
      rowIndex: null,
      title: '示例用例',
      projectName: null,
      outcome,
      durationMs: 12,
      attempts: [
        {
          attempt: 0,
          status,
          durationMs: 12,
          startTime: '2026-01-01T00:00:00.000Z',
          error: status === 'failed' ? { message } : null,
          errorHash: status === 'failed' ? 'deadbeef' : '',
          steps: [],
          attachments: [],
          stdout: '',
          stderr: '',
          truncated: false,
        },
      ],
    };
  }

  it('失败项产出 diagnosis（结构符合契约）', () => {
    const diagnosis = diagnoseRunItem(itemOf('unexpected', 'failed', SAMPLES[0]!.message));
    expect(diagnosis).toBeDefined();
    expect(diagnosis?.category).toBe('STRICT_MODE_VIOLATION');
    expect(Object.keys(diagnosis ?? {}).sort()).toEqual(['category', 'evidence', 'recommendations']);
  });

  it('通过项不发射 diagnosis（缺省 = 旧读取方零影响）', () => {
    expect(diagnoseRunItem(itemOf('expected', 'passed', 'irrelevant'))).toBeUndefined();
  });
});
