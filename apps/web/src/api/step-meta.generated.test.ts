/**
 * 生成物一致性门禁（step-meta.generated.ts）：
 * 1. 生成物内容必须与 contracts 的元数据逐字段一致（不靠人工比对）；
 * 2. 生成器 --check 必须判定「一致」；
 * 3. 手工改生成文件必须被 --check 判为不一致（用临时副本证明门禁有效）。
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ACTION_GROUPS as CONTRACT_GROUPS,
  ACTION_META as CONTRACT_ACTION_META,
  GENERIC_FIELD_RULES as CONTRACT_GENERIC_RULES,
  PIPELINE_MAX_DEPTH as CONTRACT_MAX_DEPTH,
  PIPELINE_MAX_OPS as CONTRACT_MAX_OPS,
  ROLE_STATE_FLAGS as CONTRACT_ROLE_FLAGS,
  STEP_ACTIONS as CONTRACT_STEP_ACTIONS,
  STEP_ACTIONS_V1 as CONTRACT_STEP_ACTIONS_V1,
  STEP_FIELD_NAMES as CONTRACT_STEP_FIELDS,
  STRICT_MODES as CONTRACT_STRICT_MODES,
  TARGET_BY as CONTRACT_TARGET_BY,
  TARGET_BY_V1 as CONTRACT_TARGET_BY_V1,
  TARGET_OPS as CONTRACT_TARGET_OPS,
} from '@pw-auto/contracts';
import * as generated from './step-meta.generated.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..', '..');
const GENERATOR = join(REPO_ROOT, 'scripts', 'gen-web-step-meta.mjs');
const GENERATED_FILE = join(HERE, 'step-meta.generated.ts');

interface LooseRule {
  name: string;
  required?: boolean;
  enumValues?: readonly string[];
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  format?: string;
  keyPattern?: unknown;
  note?: string;
}

function normalizeRule(rule: LooseRule): Record<string, unknown> {
  const out: Record<string, unknown> = { name: rule.name };
  if (rule.required !== undefined) out.required = rule.required;
  if (rule.enumValues !== undefined) out.enumValues = [...rule.enumValues];
  if (rule.minLength !== undefined) out.minLength = rule.minLength;
  if (rule.maxLength !== undefined) out.maxLength = rule.maxLength;
  if (rule.min !== undefined) out.min = rule.min;
  if (rule.max !== undefined) out.max = rule.max;
  if (rule.format !== undefined) out.format = rule.format;
  if (typeof rule.keyPattern === 'string') out.keyPattern = rule.keyPattern;
  else if (rule.keyPattern instanceof RegExp) out.keyPattern = rule.keyPattern.source;
  if (rule.note !== undefined) out.note = rule.note;
  return out;
}

describe('api/step-meta.generated：与 contracts 一致', () => {
  it('动作清单 / 分组 / strictMode / 字段名 / 定位族与 contracts 完全一致', () => {
    expect([...generated.STEP_ACTIONS]).toEqual([...CONTRACT_STEP_ACTIONS]);
    expect([...generated.STEP_ACTIONS_V1]).toEqual([...CONTRACT_STEP_ACTIONS_V1]);
    expect([...generated.ACTION_GROUPS]).toEqual([...CONTRACT_GROUPS]);
    expect([...generated.STRICT_MODES]).toEqual([...CONTRACT_STRICT_MODES]);
    expect([...generated.STEP_FIELD_NAMES]).toEqual([...CONTRACT_STEP_FIELDS]);
    expect([...generated.TARGET_BY]).toEqual([...CONTRACT_TARGET_BY]);
    expect([...generated.TARGET_BY_V1]).toEqual([...CONTRACT_TARGET_BY_V1]);
    expect([...generated.TARGET_OPS]).toEqual([...CONTRACT_TARGET_OPS]);
    expect([...generated.ROLE_STATE_FLAGS]).toEqual([...CONTRACT_ROLE_FLAGS]);
    expect(generated.PIPELINE_MAX_OPS).toBe(CONTRACT_MAX_OPS);
    expect(generated.PIPELINE_MAX_DEPTH).toBe(CONTRACT_MAX_DEPTH);
    // v1 的 18 个动作必须仍是前缀（旧用例/旧快照依赖）
    expect(generated.STEP_ACTIONS.slice(0, generated.STEP_ACTIONS_V1.length)).toEqual([...generated.STEP_ACTIONS_V1]);
  });

  it('每个动作的 label/group/target/targetKind/official/soft/字段规则逐条一致', () => {
    for (const action of CONTRACT_STEP_ACTIONS) {
      const contract = CONTRACT_ACTION_META[action];
      const view = generated.ACTION_META[action];
      expect(view, action).toBeDefined();
      expect(view.action).toBe(action);
      expect(view.label).toBe(contract.label);
      expect(view.group).toBe(contract.group);
      expect(view.target).toBe(contract.target);
      expect(view.targetKind).toBe(contract.targetKind);
      expect(view.official).toBe(contract.official);
      expect(view.soft === true).toBe(contract.soft === true);
      expect(view.fields.map(normalizeRule)).toEqual(contract.fields.map(normalizeRule));
      expect(
        view.requireAny === undefined ? null : view.requireAny.map((group) => [...group]),
      ).toEqual(contract.requireAny === undefined ? null : contract.requireAny.map((group) => [...group]));
    }
  });

  it('通用字段规则与指纹格式', () => {
    expect(generated.GENERIC_FIELD_RULES.map(normalizeRule)).toEqual(CONTRACT_GENERIC_RULES.map(normalizeRule));
    expect(generated.STEP_META_FINGERPRINT).toMatch(/^sha256:[0-9a-f]{64}$/u);
  });

  it('生成文件头部声明「生成物，请勿手工修改」', () => {
    expect(readFileSync(GENERATED_FILE, 'utf8')).toContain('请勿手工修改');
  });
});

describe('scripts/gen-web-step-meta.mjs：--check 门禁', () => {
  it('仓库里的生成文件与重新生成结果一致（--check 退出码 0）', () => {
    const stdout = execFileSync(process.execPath, [GENERATOR, '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(stdout).toContain('一致');
  });

  it('手工改生成文件会被判为不一致（退出码 1）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pw-step-meta-'));
    const tampered = join(dir, 'step-meta.generated.ts');
    const original = readFileSync(GENERATED_FILE, 'utf8');
    const changed = original.replace('label: "点击"', 'label: "点击（被手改）"');
    expect(changed).not.toBe(original);
    writeFileSync(tampered, changed, 'utf8');
    let stderr = '';
    let exitCode = 0;
    try {
      execFileSync(process.execPath, [GENERATOR, '--check', '--file', tampered], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (error) {
      const failure = error as { status?: number; stderr?: string | Buffer };
      exitCode = typeof failure.status === 'number' ? failure.status : 1;
      stderr = failure.stderr === undefined ? '' : String(failure.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(exitCode).toBe(1);
    expect(stderr).toContain('不一致');
  });
});
