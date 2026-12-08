/**
 * 失败证据包（v3）展示侧的纯函数：分类 / 归组 / 可读性判断 / 文本读取。
 *
 * 纪律：
 * - 只做本地计算；除了显式调用 fetchArtifactText 读一次文本，不发任何请求；
 * - 不解析 ZIP：证据包是二进制产物，交给下载（前端解压会引入额外依赖与安全面）；
 * - 分类先看 kind，再按文件名兜底（个别扩展名后端只能登记成 other/octet-stream）；
 * - 同一 sha256 的重复登记只保留一份（官方会把附件再复制一份到 outputDir）。
 */
import type { Artifact } from '../api/types.ts';

/** 证据包内固定包含的文件（与 packages/automation 的 evidenceFixture 一致） */
export const EVIDENCE_BUNDLE_ENTRY_NAMES = ['aria.yml', 'console.txt', 'network.json', 'manifest.json'] as const;

/** 证据类型：三块可展开预览的证据 + 打包后的 ZIP */
export type EvidencePartKey = 'aria' | 'console' | 'network';
export type EvidenceArtifactRole = EvidencePartKey | 'bundle';

export const EVIDENCE_PART_KEYS: readonly EvidencePartKey[] = ['aria', 'console', 'network'];

export const EVIDENCE_PART_LABELS: Record<EvidencePartKey, string> = {
  aria: '页面结构快照（aria）',
  console: '浏览器控制台（console）',
  network: '网络请求（network）',
};

export const EVIDENCE_PART_HINTS: Record<EvidencePartKey, string> = {
  aria: '失败瞬间的可访问性树快照（aria.yml）：不打开 trace 也能看清页面结构。',
  console: '浏览器 console 输出（console.txt）：message.type: text，最多 500 行。',
  network: '请求与响应状态（network.json）：只记 method / url / 资源类型 / 状态码，不含请求头与 cookie。',
};

/** 文本类扩展名（contentType 缺失时兜底判断能否在页面内预览） */
const TEXT_EXTENSIONS: readonly string[] = ['.txt', '.log', '.json', '.yml', '.yaml', '.md', '.csv', '.html'];

function baseName(fileName: string): string {
  const normalized = fileName.replace(/\\/gu, '/');
  const parts = normalized.split('/');
  return (parts[parts.length - 1] ?? normalized).trim().toLowerCase();
}

/**
 * 产物 → 证据角色；与证据无关的产物返回 null。
 * 注意：官方会把 testInfo.attach 的文件复制成 <附件名>-<hash><扩展名>，
 * 因此这里用「文件名里含 aria / console / network」而不是精确文件名匹配。
 */
export function classifyEvidenceArtifact(artifact: Artifact): EvidenceArtifactRole | null {
  if (artifact.kind === 'evidence-bundle') return 'bundle';
  if (artifact.kind === 'aria-failure') return 'aria';
  const name = baseName(artifact.fileName);
  if (name === '') return null;
  if (/(?:^|-)aria[^/]*\.ya?ml$/u.test(name)) return 'aria';
  if (/(?:^|-)console[^/]*\.(?:txt|log)$/u.test(name)) return 'console';
  if (/(?:^|-)network[^/]*\.json$/u.test(name)) return 'network';
  return null;
}

export interface EvidenceGroup {
  /** 结果项；null = 运行级产物（未能绑定到具体结果项） */
  itemKey: string | null;
  /** evidence.zip（每个结果项最多一个） */
  bundles: Artifact[];
  parts: Record<EvidencePartKey, Artifact[]>;
  totalBytes: number;
  latestCreatedAt: string | null;
}

function sortArtifacts(list: readonly Artifact[]): Artifact[] {
  return [...list].sort((left, right) => {
    const rank = (artifact: Artifact): number => (artifact.kind === 'aria-failure' ? 0 : 1);
    return rank(left) - rank(right) || left.fileName.localeCompare(right.fileName) || left.id.localeCompare(right.id);
  });
}

/** 同 sha256 只保留一份（先按「结构化 kind 优先 + 文件名」排序，保留最可读的那份） */
function dedupeFiles(list: readonly Artifact[]): Artifact[] {
  const seen = new Set<string>();
  const out: Artifact[] = [];
  for (const artifact of sortArtifacts(list)) {
    if (seen.has(artifact.sha256)) continue;
    seen.add(artifact.sha256);
    out.push(artifact);
  }
  return out;
}

/** 按结果项归组；没有任何证据产物时返回空数组（调用方据此给空态） */
export function groupEvidenceArtifacts(artifacts: readonly Artifact[]): EvidenceGroup[] {
  const groups = new Map<string, EvidenceGroup>();
  for (const artifact of artifacts) {
    const role = classifyEvidenceArtifact(artifact);
    if (role === null) continue;
    const key = artifact.itemKey === null ? '\u0000run' : artifact.itemKey;
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        itemKey: artifact.itemKey,
        bundles: [],
        parts: { aria: [], console: [], network: [] },
        totalBytes: 0,
        latestCreatedAt: null,
      };
      groups.set(key, group);
    }
    if (role === 'bundle') group.bundles.push(artifact);
    else group.parts[role].push(artifact);
  }

  const out: EvidenceGroup[] = [];
  for (const group of groups.values()) {
    const bundles = dedupeFiles(group.bundles);
    const parts: Record<EvidencePartKey, Artifact[]> = {
      aria: dedupeFiles(group.parts.aria),
      console: dedupeFiles(group.parts.console),
      network: dedupeFiles(group.parts.network),
    };
    const all = [...bundles, ...parts.aria, ...parts.console, ...parts.network];
    const totalBytes = all.reduce((sum, artifact) => sum + artifact.sizeBytes, 0);
    const latestCreatedAt = all.reduce<string | null>(
      (latest, artifact) => (latest === null || artifact.createdAt > latest ? artifact.createdAt : latest),
      null,
    );
    out.push({ itemKey: group.itemKey, bundles, parts, totalBytes, latestCreatedAt });
  }
  return out.sort((left, right) => {
    const leftKey = left.itemKey ?? '\u0000run';
    const rightKey = right.itemKey ?? '\u0000run';
    return leftKey.localeCompare(rightKey);
  });
}

/** 一个结果项采集到了几块证据（0..3） */
export function countEvidenceParts(group: EvidenceGroup): number {
  return EVIDENCE_PART_KEYS.filter((key) => group.parts[key].length > 0).length;
}

/** 能否在页面内以文本预览（二进制/图片只给下载） */
export function isTextReadableArtifact(artifact: Artifact): boolean {
  const contentType = artifact.contentType.toLowerCase();
  if (contentType.startsWith('text/')) return true;
  if (['json', 'yaml', 'xml', 'markdown'].some((token) => contentType.includes(token))) return true;
  const name = baseName(artifact.fileName);
  return TEXT_EXTENSIONS.some((extension) => name.endsWith(extension));
}

/** 预览区四态（按钮文案与「能否重试」都只看这一个状态值） */
export type EvidencePreviewStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * 预览按钮文案（F5 / t10 评审）：
 * 失败态必须能再点一次（显示「重试」），不能停在「收起内容」让用户以为只能刷新页面。
 */
export function evidencePreviewActionLabel(status: EvidencePreviewStatus): string {
  if (status === 'loading') return '读取中…';
  if (status === 'ready') return '收起内容';
  if (status === 'error') return '重试';
  return '展开查看';
}

/** 只有真正读到内容才算「已展开」；error 态一律视为未展开，从而可重试 */
export function isEvidencePreviewExpanded(status: EvidencePreviewStatus): boolean {
  return status === 'ready';
}

/** 产物文本读取超时（毫秒）：大证据文件也够用，超时给可重试提示而不是静默卡住 */
export const EVIDENCE_TEXT_TIMEOUT_MS = 15_000;

export interface EvidenceTextResult {
  ok: boolean;
  text: string;
  /** 超过 maxChars 被截断（完整内容请下载） */
  truncated: boolean;
  /** 失败原因（中文，可直接展示） */
  message: string | null;
}

/**
 * 读取产物文本内容（默认上限 20000 字符，避免把 4 MiB 的 json 塞进 DOM）。
 * 只在用户点「展开查看」时调用；失败返回中文原因而不是抛错。
 * F5（t10 评审）：默认 15 秒超时（AbortController），超时/失败文案都提示可重试。
 */
export async function fetchArtifactText(
  url: string,
  options: { maxChars?: number; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<EvidenceTextResult> {
  const maxChars = options.maxChars ?? 20_000;
  const timeoutMs = options.timeoutMs ?? EVIDENCE_TEXT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null);
  if (fetchImpl === null) {
    return { ok: false, text: '', truncated: false, message: '当前环境不支持读取产物内容，请下载后查看。' };
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer: ReturnType<typeof setTimeout> | null =
    controller === null ? null : setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: 'text/plain, application/json, application/yaml, */*' },
      ...(controller === null ? {} : { signal: controller.signal }),
    });
    if (!response.ok) {
      return {
        ok: false,
        text: '',
        truncated: false,
        message: `读取失败（HTTP ${String(response.status)}）：可点「重试」再读一次，或直接下载查看。`,
      };
    }
    const raw = await response.text();
    const truncated = raw.length > maxChars;
    return { ok: true, text: truncated ? raw.slice(0, maxChars) : raw, truncated, message: null };
  } catch (error) {
    if (controller !== null && controller.signal.aborted) {
      return {
        ok: false,
        text: '',
        truncated: false,
        message: `读取超时（${String(Math.round(timeoutMs / 1000))} 秒）：可点「重试」再读一次，或直接下载查看。`,
      };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, text: '', truncated: false, message: `读取失败：${reason}；可点「重试」再读一次，或直接下载查看。` };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
