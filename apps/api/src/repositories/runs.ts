/**
 * 运行仓储：运行记录 + 逐项结果 + 产物索引。
 * 契约视图：docs/api-contract.md §5、§11（统计列以子查询实时计算，避免计数漂移）。
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  EMPTY_RUN_STATS,
  attributionSchema,
  contrastMatrixSchema,
  type Artifact,
  type ArtifactListQuery,
  type Page,
  type Run,
  type RunError,
  type RunItem,
  type RunItemListQuery,
  type RunListQuery,
  type RunStats,
  type RunStatus,
  type EnvironmentFingerprint,
  type RunDiagnostics,
  type RunOptions,
  type RunShard,
  type RunAuthCase,
  type RunAttribution,
  type RunEscalation,
} from '@pw-auto/contracts';
import { paginate } from '../db/paginate.ts';
import { all, get, run, type SqlValue } from '../db/sql.ts';
import { AppError } from '../errors.ts';
import type { RunSnapshot } from '../snapshot.ts';
import { jsonText, safeJsonParse } from '../utils.ts';
import { diagnoseRunItem } from '../diagnosis.ts';

interface RunRow {
  id: string;
  kind: string;
  case_id: string | null;
  suite_id: string | null;
  dataset_id: string | null;
  options_json: string;
  case_snapshot_json: string;
  status: string;
  queue_position: number | null;
  requested_at: string;
  started_at: string | null;
  finished_at: string | null;
  cancel_requested_at: string | null;
  exit_code: number | null;
  stats_json: string;
  environment_json: string;
  error_json: string | null;
  diagnostics_json: string;
  idempotency_key: string | null;
  workspace_dir: string;
  /** P1（迁移 v11）：分片状态快照 JSON（NULL = 非分片 run / 未收口） */
  shards_json: string | null;
  /** P1（迁移 v11）：分片合并不完整标注（NULL = 未标注；1 = partial） */
  merged_partial: number | null;
  /** P0-2（迁移 v12）：运行级归因 JSON（NULL = 无归因，历史运行天然如此） */
  attribution_json: string | null;
  /** P0-4（迁移 v13）：升级轨迹 JSON（NULL = 没升级过） */
  escalations_json: string | null;
  /** P1-2（迁移 v14）：通道矩阵 JSON（NULL = 还没跑过探针） */
  contrast_matrix_json: string | null;
  /** v5（迁移 v16）：本次运行是否真的把 sessionStorage sidecar 交给了引擎（NULL = 未记录） */
  session_storage_injected?: number | null;
  items_count?: number;
  artifacts_count?: number;
}

interface RunItemRow {
  run_id: string;
  item_key: string;
  case_id: string;
  row_index: number | null;
  title: string;
  project_name: string | null;
  outcome: string;
  duration_ms: number;
  attempts_json: string;
  /** P0-2（迁移 v12）：逐项归因 JSON（NULL = 无归因，历史运行天然如此） */
  attribution_json: string | null;
}

interface ArtifactRow {
  id: string;
  run_id: string;
  item_key: string | null;
  kind: string;
  rel_path: string;
  file_name: string;
  size_bytes: number;
  sha256: string;
  content_type: string;
  created_at: string;
}

const DEFAULT_DIAGNOSTICS: RunDiagnostics = {
  playwrightCliPath: '',
  command: [],
  specPath: null,
  reportPath: null,
  workspaceDir: '',
  warnings: [],
};

const DEFAULT_ENVIRONMENT: EnvironmentFingerprint = {
  node: process.versions.node,
  playwright: 'unknown',
  browser: 'unknown',
  os: process.platform,
  timezone: 'unknown',
};

/**
 * v4：从运行快照还原逐用例登录态解析结果。
 * 只回元数据（策略/档案名/savedAt/expiresAt/resolution），**不含** cookie、文件内容与任何路径。
 */
function authFieldsOf(snapshotJson: string, sessionStorageInjected: boolean | null = null): Pick<Run, 'auth' | 'authCases'> {
  const snapshot = safeJsonParse<{ authPlan?: RunAuthCase[] } | null>(snapshotJson, null);
  const plans = Array.isArray(snapshot?.authPlan) ? snapshot.authPlan : [];
  if (plans.length === 0) return {};
  // v5：sessionStorageInjected 只在**真的给了结论**（0/1）时发射到每个 plan；NULL = 未记录（旧行/未涉及登录态的 run）
  const withFlag = (plan: RunAuthCase['plan']): RunAuthCase['plan'] =>
    sessionStorageInjected === null ? plan : { ...plan, sessionStorageInjected };
  const authCases: RunAuthCase[] = plans.map((item) => ({
    caseId: item.caseId,
    systemId: item.systemId,
    ...(item.authMode === undefined ? {} : { authMode: item.authMode }),
    plan: withFlag(item.plan),
  }));
  const first = JSON.stringify(authCases[0]?.plan ?? null);
  const uniform = authCases.every((item) => JSON.stringify(item.plan) === first);
  return { authCases, auth: uniform ? (authCases[0]?.plan ?? null) : null };
}

/**
 * v4 R3：Healer 门禁——只有业务失败才允许 heal；任何 AUTH_* 归因（登录态问题）一律 false。
 * 外部 healer 工具链必须消费该字段：false 时拒绝自动修复，先修登录态。
 */
function healableOf(status: RunStatus, error: RunError | null): Pick<Run, 'healable'> {
  // 非 AUTH_* 的失败（断言失败 / 引擎级错误）都允许 heal；登录态归因一律禁止。
  const authBlocked = error !== null && error.code.startsWith('AUTH_');
  return { healable: (status === 'failed' || status === 'error') && !authBlocked };
}

/**
 * 分片状态快照解析：NULL / 空数组都视为「没有分片视图」（返回 null），
 * 避免给非分片 run 凭空发射 shards: []。
 */
function shardsOf(row: RunRow): RunShard[] | null {
  if (row.shards_json === null || row.shards_json === '') return null;
  const parsed = safeJsonParse<RunShard[]>(row.shards_json, []);
  return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
}

/**
 * 归因列的读取口径（P0-2 / 迁移 v12）。
 * - NULL / 空串 → 无归因：历史运行本来就没有这份数据，是事实而不是错误；
 * - JSON 形状不合契约（手改库 / 降级写入）→ 同样按「无归因」处理且**不抛**：
 *   GET run / GET run items 不能因为一个附加字段就让整条记录读不出来。
 */
function attributionOf(json: string | null): RunAttribution | null {
  if (json === null || json === '') return null;
  const parsed = attributionSchema.safeParse(safeJsonParse<unknown>(json, null));
  return parsed.success ? parsed.data : null;
}

/** 有归因才发射该字段（缺省 = 无归因，旧读取方完全不受影响） */
function attributionField(json: string | null): Pick<Run, 'attribution'> | Pick<RunItem, 'attribution'> {
  const attribution = attributionOf(json);
  return attribution === null ? {} : { attribution };
}

/**
 * 升级轨迹解析（P0-4 / 迁移 v13）：NULL / 空数组都视为「没升级过」（返回 null），
 * 避免给普通运行凭空发射 escalations: []。
 */
function escalationsOf(row: RunRow): RunEscalation[] | null {
  if (row.escalations_json === null || row.escalations_json === '') return null;
  const parsed = safeJsonParse<RunEscalation[]>(row.escalations_json, []);
  return Array.isArray(parsed) && parsed.length > 0 ? parsed : null;
}

/** 通道矩阵解析（P1-2 / 迁移 v14）：NULL 或形状不合契约都按「没有矩阵」处理，读接口不抛错 */
function contrastMatrixOf(row: RunRow): Run['contrastMatrix'] {
  if (row.contrast_matrix_json === null || row.contrast_matrix_json === '') return undefined;
  const parsed = contrastMatrixSchema.safeParse(safeJsonParse<unknown>(row.contrast_matrix_json, null));
  return parsed.success ? parsed.data : undefined;
}

function mapRun(row: RunRow): Run {
  const escalations = escalationsOf(row);
  const contrastMatrix = contrastMatrixOf(row);
  return {
    id: row.id,
    kind: row.kind as Run['kind'],
    caseId: row.case_id,
    suiteId: row.suite_id,
    datasetId: row.dataset_id,
    options: safeJsonParse<RunOptions>(row.options_json, {
      retries: 0,
      workers: 1,
      timeoutMs: 60000,
      trace: 'retain-on-failure',
      screenshot: 'only-on-failure',
      video: 'off',
      headed: false,
      browser: 'chromium',
      failOnFlaky: false,
      allowStaleNl: false,
    }),
    status: row.status as RunStatus,
    queuePosition: row.queue_position === null ? null : Number(row.queue_position),
    requestedAt: row.requested_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    cancelRequestedAt: row.cancel_requested_at,
    exitCode: row.exit_code === null ? null : Number(row.exit_code),
    stats: safeJsonParse<RunStats>(row.stats_json, EMPTY_RUN_STATS),
    itemsCount: Number(row.items_count ?? 0),
    artifactsCount: Number(row.artifacts_count ?? 0),
    environment: safeJsonParse<EnvironmentFingerprint>(row.environment_json, DEFAULT_ENVIRONMENT),
    error: safeJsonParse<RunError | null>(row.error_json, null),
    diagnostics: { ...DEFAULT_DIAGNOSTICS, ...safeJsonParse<RunDiagnostics>(row.diagnostics_json, DEFAULT_DIAGNOSTICS) },
    idempotencyKey: row.idempotency_key,
    // P1（plan §4.6）：分片视图只在「真的记过」时回显（非分片 run 的响应对齐 P0）
    ...(shardsOf(row) === null ? {} : { shards: shardsOf(row) as RunShard[] }),
    ...(row.merged_partial === null ? {} : { mergedPartial: Number(row.merged_partial) === 1 }),
    // P0-2（plan §6.3）：运行级归因（迁移 v12 之前的老行没有这一列的值 → 不发射该字段）
    ...attributionField(row.attribution_json),
    // P0-4（plan §6.3）：升级轨迹只在真的记过时回显（非升级 run 的响应对齐 P0）
    ...(escalations === null ? {} : { escalations }),
    // P1-2（plan §5 N2）：通道矩阵常驻回读（没跑过探针就不发射该字段）
    ...(contrastMatrix === undefined ? {} : { contrastMatrix }),
    ...authFieldsOf(
      row.case_snapshot_json,
      row.session_storage_injected === null || row.session_storage_injected === undefined
        ? null
        : Number(row.session_storage_injected) === 1,
    ),
    ...healableOf(row.status as RunStatus, safeJsonParse<RunError | null>(row.error_json, null)),
  };
}

function mapRunItem(row: RunItemRow): RunItem {
  const item: RunItem = {
    itemKey: row.item_key,
    caseId: row.case_id,
    rowIndex: row.row_index === null ? null : Number(row.row_index),
    title: row.title,
    projectName: row.project_name,
    outcome: row.outcome as RunItem['outcome'],
    durationMs: Number(row.duration_ms),
    attempts: safeJsonParse<RunItem['attempts']>(row.attempts_json, []),
  };
  // v3（plan §4.2）：失败分类器 v2 —— 读取时按确定性规则派生 diagnosis（通过项不发射该字段）。
  // 为什么读取时派生而不是写库：历史运行也能立刻获得分类，且规则升级后口径自动一致。
  const diagnosis = diagnoseRunItem(item);
  const withDiagnosis: RunItem = diagnosis === undefined ? item : { ...item, diagnosis };
  // P0-2（plan §6.3）：逐项归因随 run_item 持久化后原样回读；老行（NULL）不发射该字段
  return { ...withDiagnosis, ...attributionField(row.attribution_json) };
}

function mapArtifact(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    runId: row.run_id,
    itemKey: row.item_key,
    kind: row.kind as Artifact['kind'],
    fileName: row.file_name,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    contentType: row.content_type,
    createdAt: row.created_at,
  };
}

const RUN_SELECT =
  'SELECT runs.*, (SELECT COUNT(*) FROM run_items WHERE run_id = runs.id) AS items_count, (SELECT COUNT(*) FROM artifacts WHERE run_id = runs.id) AS artifacts_count';

export interface StoredRun {
  run: Run;
  snapshot: RunSnapshot;
  workspaceDir: string;
  idempotencyKey: string | null;
}

export function insertRun(
  db: DatabaseSync,
  input: { run: Run; snapshot: RunSnapshot; workspaceDir: string; idempotencyKey: string | null },
): void {
  const record = input.run;
  run(
    db,
    `INSERT INTO runs(id, kind, case_id, suite_id, dataset_id, options_json, case_snapshot_json, status, queue_position,
       requested_at, started_at, finished_at, cancel_requested_at, exit_code, stats_json, environment_json, error_json,
       diagnostics_json, idempotency_key, workspace_dir, attribution_json, escalations_json, contrast_matrix_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.kind,
      record.caseId,
      record.suiteId,
      record.datasetId,
      jsonText(record.options),
      jsonText(input.snapshot),
      record.status,
      record.queuePosition,
      record.requestedAt,
      record.startedAt,
      record.finishedAt,
      record.cancelRequestedAt,
      record.exitCode,
      jsonText(record.stats),
      jsonText(record.environment),
      record.error === null ? null : jsonText(record.error),
      jsonText(record.diagnostics),
      input.idempotencyKey,
      input.workspaceDir,
      // 建 run 时通常还没有归因（要等跑完才有）；这里照样接住，避免调用方传了被静默丢弃
      record.attribution === undefined ? null : jsonText(record.attribution),
      record.escalations === undefined ? null : jsonText(record.escalations),
      record.contrastMatrix === undefined ? null : jsonText(record.contrastMatrix),
    ],
  );
}

export function getRunById(db: DatabaseSync, id: string): Run | null {
  const row = get<RunRow>(db, `${RUN_SELECT} FROM runs WHERE runs.id = ?`, [id]);
  return row ? mapRun(row) : null;
}

export function getStoredRun(db: DatabaseSync, id: string): StoredRun | null {
  const row = get<RunRow>(db, `${RUN_SELECT} FROM runs WHERE runs.id = ?`, [id]);
  if (!row) return null;
  return {
    run: mapRun(row),
    snapshot: safeJsonParse<RunSnapshot>(row.case_snapshot_json, { kind: 'case', case: null, suite: null }),
    workspaceDir: row.workspace_dir,
    idempotencyKey: row.idempotency_key,
  };
}

/**
 * 近日标最近一次**已结束**运行（plan §4.5 的 lastFailed 数据源）。
 *
 * 为什么不读官方 last-run 缓存文件：那份缓存以「运行目录」为键，换机器/换工作区即失效，
 * 而本框架的 run_item 结果就在自己的库里，跨重启、跨工作区都还在 —— 择跑必须建在自持数据上。
 *
 * 口径：只认终态（passed/failed/cancelled/error）；按 finished_at 倒序（终态必有 finished_at）。
 */
export function findLatestTerminalRunForTarget(
  db: DatabaseSync,
  target: { kind: 'case'; caseId: string } | { kind: 'suite'; suiteId: string },
): Run | null {
  const column = target.kind === 'case' ? 'runs.case_id' : 'runs.suite_id';
  const value = target.kind === 'case' ? target.caseId : target.suiteId;
  const row = get<RunRow>(
    db,
    `${RUN_SELECT} FROM runs WHERE runs.kind = ? AND ${column} = ? AND runs.status IN ('passed', 'failed', 'cancelled', 'error')
       ORDER BY runs.finished_at DESC, runs.requested_at DESC, runs.id DESC LIMIT 1`,
    [target.kind, value],
  );
  return row ? mapRun(row) : null;
}

export function listRuns(db: DatabaseSync, query: RunListQuery): Page<Run> {
  const where: string[] = [];
  const params: SqlValue[] = [];
  if (query.status) {
    where.push('runs.status = ?');
    params.push(query.status);
  }
  if (query.caseId) {
    where.push('runs.case_id = ?');
    params.push(query.caseId);
  }
  if (query.suiteId) {
    where.push('runs.suite_id = ?');
    params.push(query.suiteId);
  }
  return paginate<Run>({
    db,
    select: RUN_SELECT,
    from: 'FROM runs',
    where,
    params,
    orderBy: 'requested_at',
    idColumn: 'id',
    order: query.order,
    cursor: query.cursor,
    limit: query.limit,
    map: (row) => mapRun(row as unknown as RunRow),
  });
}

/**
 * P0-4：整表写入某次运行的升级轨迹（调用方负责 append 语义）。
 * 为什么单独一个写函数而不是塞进 finishRun：升级请求发生在运行**结束之后**（失败才升级），
 * 那时终态已经落库，再改终态字段会让「完成态不可变」这条纪律破口，所以只动这一列。
 */
export function setRunEscalations(db: DatabaseSync, id: string, escalations: readonly RunEscalation[]): void {
  run(db, 'UPDATE runs SET escalations_json = ? WHERE id = ?', [jsonText([...escalations]), id]);
}

/**
 * P1-2：写入/覆盖该运行的通道矩阵（常驻）。
 * 只动这一列：矩阵是运行**结束后**由探针产出的附加证据，改别的列会破「终态不可变」。
 */
export function setRunContrastMatrix(db: DatabaseSync, id: string, matrix: Run['contrastMatrix']): void {
  run(db, 'UPDATE runs SET contrast_matrix_json = ? WHERE id = ?', [
    matrix === undefined ? null : jsonText(matrix),
    id,
  ]);
}

export function markRunRunning(db: DatabaseSync, id: string, startedAt: string): void {
  run(db, `UPDATE runs SET status = 'running', started_at = ?, queue_position = NULL WHERE id = ?`, [startedAt, id]);
}

export function setQueuePosition(db: DatabaseSync, id: string, position: number | null): void {
  run(db, 'UPDATE runs SET queue_position = ? WHERE id = ?', [position, id]);
}

export function setCancelRequested(db: DatabaseSync, id: string, at: string): void {
  run(db, 'UPDATE runs SET cancel_requested_at = COALESCE(cancel_requested_at, ?) WHERE id = ?', [at, id]);
}

export interface RunProgressPatch {
  stats?: RunStats;
  environment?: EnvironmentFingerprint;
  diagnostics?: RunDiagnostics;
  /** v5：运行中已能确定是否注入了 sidecar（不传 = 不改该列） */
  sessionStorageInjected?: boolean;
}

export function saveRunProgress(db: DatabaseSync, id: string, patch: RunProgressPatch): void {
  const fields: string[] = [];
  const params: SqlValue[] = [];
  if (patch.stats) {
    fields.push('stats_json = ?');
    params.push(jsonText(patch.stats));
  }
  if (patch.environment) {
    fields.push('environment_json = ?');
    params.push(jsonText(patch.environment));
  }
  if (patch.diagnostics) {
    fields.push('diagnostics_json = ?');
    params.push(jsonText(patch.diagnostics));
  }
  if (patch.sessionStorageInjected !== undefined) {
    fields.push('session_storage_injected = ?');
    params.push(patch.sessionStorageInjected ? 1 : 0);
  }
  if (fields.length === 0) return;
  params.push(id);
  run(db, `UPDATE runs SET ${fields.join(', ')} WHERE id = ?`, params);
}

export interface RunFinishPatch {
  status: RunStatus;
  finishedAt: string;
  exitCode: number | null;
  stats: RunStats;
  error: RunError | null;
  environment?: EnvironmentFingerprint;
  diagnostics: RunDiagnostics;
  /** P1（plan §4.6）：分片状态快照（不传 = 保持既有值/不写） */
  shards?: RunShard[];
  /** P1（plan §4.6）：分片合并不完整标注（不传 = 保持既有值） */
  mergedPartial?: boolean;
  /** P0-2（plan §6.3）：运行级归因（不传 = 保持既有值/NULL） */
  attribution?: RunAttribution;
  /** v5：本次运行是否真的把 sessionStorage sidecar 交给了引擎（不传 = 保持既有值/NULL） */
  sessionStorageInjected?: boolean;
}

export function finishRun(db: DatabaseSync, id: string, patch: RunFinishPatch): void {
  run(
    db,
    `UPDATE runs SET status = ?, finished_at = ?, exit_code = ?, stats_json = ?, error_json = ?, environment_json = COALESCE(?, environment_json),
       diagnostics_json = ?, shards_json = COALESCE(?, shards_json), merged_partial = COALESCE(?, merged_partial),
       attribution_json = COALESCE(?, attribution_json), session_storage_injected = COALESCE(?, session_storage_injected),
       queue_position = NULL WHERE id = ?`,
    [
      patch.status,
      patch.finishedAt,
      patch.exitCode,
      jsonText(patch.stats),
      patch.error === null ? null : jsonText(patch.error),
      patch.environment ? jsonText(patch.environment) : null,
      jsonText(patch.diagnostics),
      patch.shards === undefined ? null : jsonText(patch.shards),
      patch.mergedPartial === undefined ? null : (patch.mergedPartial ? 1 : 0),
      patch.attribution === undefined ? null : jsonText(patch.attribution),
      patch.sessionStorageInjected === undefined ? null : (patch.sessionStorageInjected ? 1 : 0),
      id,
    ],
  );
}

/**
 * 同一次分片运行的其它分片（plan §4.6）。
 *
 * 相关键只能靠 options.shard：契约里没有「分片批 id」，而 target + shard.total 是唯一稳定可判的组合
 * （同一目标下 total 相同的分片才可能属于同一批）。用 json_extract 在 SQL 侧过滤，避免把历史 run 全捞回来。
 *
 * 顺序：requested_at ASC —— 同一 current 若被重跑过，后面的覆盖前面（去重见服务层）。
 */
export function listShardBatchRuns(
  db: DatabaseSync,
  target: { kind: 'case'; caseId: string } | { kind: 'suite'; suiteId: string },
  total: number,
  excludeId: string,
): Run[] {
  const column = target.kind === 'case' ? 'case_id' : 'suite_id';
  const value = target.kind === 'case' ? target.caseId : target.suiteId;
  return all<RunRow>(
    db,
    `${RUN_SELECT} FROM runs
     WHERE runs.kind = ? AND runs.${column} = ? AND runs.id != ?
       AND json_extract(runs.options_json, '$.shard.total') = ?
     ORDER BY runs.requested_at ASC, runs.id ASC LIMIT 64`,
    [target.kind, value, excludeId, total],
  ).map(mapRun);
}

/** 某 run 的 blob 产物路径（分片合并输入的证据；没有则空数组） */
export function listBlobArtifactPaths(db: DatabaseSync, runId: string): string[] {
  return all<{ rel_path: string }>(
    db,
    "SELECT rel_path FROM artifacts WHERE run_id = ? AND rel_path LIKE '%blob-report/%' AND lower(rel_path) LIKE '%.zip' ORDER BY rel_path ASC",
    [runId],
  ).map((row) => row.rel_path);
}

export function listQueuedRuns(db: DatabaseSync): { id: string; requestedAt: string }[] {
  return all<{ id: string; requested_at: string }>(
    db,
    `SELECT id, requested_at FROM runs WHERE status = 'queued' ORDER BY requested_at ASC, id ASC`,
  ).map((row) => ({ id: row.id, requestedAt: row.requested_at }));
}

export function countRunsInStatuses(db: DatabaseSync, statuses: readonly RunStatus[]): number {
  if (statuses.length === 0) return 0;
  const placeholders = statuses.map(() => '?').join(',');
  const row = get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM runs WHERE status IN (${placeholders})`, [...statuses]);
  return Number(row?.n ?? 0);
}

export function listNonTerminalRunIds(db: DatabaseSync): string[] {
  return all<{ id: string }>(db, `SELECT id FROM runs WHERE status IN ('queued','running') ORDER BY requested_at ASC`).map(
    (row) => row.id,
  );
}

/** 后端重启：非终态运行一律置 error（RUN_INTERRUPTED，api-contract §0.5） */
export function markInterruptedRuns(db: DatabaseSync, at: string): string[] {
  const ids = listNonTerminalRunIds(db);
  for (const id of ids) {
    const row = get<RunRow>(db, 'SELECT * FROM runs WHERE id = ?', [id]);
    if (!row) continue;
    const record = mapRun(row);
    finishRun(db, id, {
      status: 'error',
      finishedAt: at,
      exitCode: record.exitCode,
      stats: record.stats,
      error: { code: 'RUN_INTERRUPTED', message: '后端重启导致运行中断（未产出完整结果）' },
      diagnostics: { ...record.diagnostics, warnings: [...record.diagnostics.warnings, 'RUN_INTERRUPTED'] },
    });
  }
  return ids;
}

export function insertRunItems(db: DatabaseSync, runId: string, items: readonly RunItem[]): void {
  for (const item of items) {
    run(
      db,
      `INSERT OR REPLACE INTO run_items(run_id, item_key, case_id, row_index, title, project_name, outcome, duration_ms, attempts_json, attribution_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        runId,
        item.itemKey,
        item.caseId,
        item.rowIndex,
        item.title,
        item.projectName,
        item.outcome,
        item.durationMs,
        jsonText(item.attempts),
        // P0-2（plan §6.3）：逐项归因（无归因 → NULL，与「通过项不落字段」一致）
        item.attribution === undefined ? null : jsonText(item.attribution),
      ],
    );
  }
}

export function listRunItems(db: DatabaseSync, runId: string, query: RunItemListQuery): Page<RunItem> {
  const where: string[] = ['run_id = ?'];
  const params: SqlValue[] = [runId];
  if (query.status) {
    where.push('outcome = ?');
    params.push(query.status);
  }
  if (query.rowIndex !== undefined) {
    where.push('row_index = ?');
    params.push(query.rowIndex);
  }
  return paginate<RunItem>({
    db,
    select: 'SELECT *',
    from: 'FROM run_items',
    where,
    params,
    orderBy: 'item_key',
    idColumn: 'item_key',
    order: query.order,
    cursor: query.cursor,
    limit: query.limit,
    map: (row) => mapRunItem(row as unknown as RunItemRow),
  });
}

export function getRunItemByKey(db: DatabaseSync, runId: string, itemKey: string): RunItem | null {
  const row = get<RunItemRow>(db, 'SELECT * FROM run_items WHERE run_id = ? AND item_key = ?', [runId, itemKey]);
  return row ? mapRunItem(row) : null;
}

export function listAllRunItems(db: DatabaseSync, runId: string): RunItem[] {
  return all<RunItemRow>(db, 'SELECT * FROM run_items WHERE run_id = ? ORDER BY item_key ASC', [runId]).map(mapRunItem);
}

export interface ArtifactInsert {
  id: string;
  itemKey: string | null;
  kind: Artifact['kind'];
  relPath: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  contentType: string;
  createdAt: string;
}

export function insertArtifacts(db: DatabaseSync, runId: string, artifacts: readonly ArtifactInsert[]): void {
  for (const artifact of artifacts) {
    run(
      db,
      `INSERT OR REPLACE INTO artifacts(id, run_id, item_key, kind, rel_path, file_name, size_bytes, sha256, content_type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        artifact.id,
        runId,
        artifact.itemKey,
        artifact.kind,
        artifact.relPath,
        artifact.fileName,
        artifact.sizeBytes,
        artifact.sha256,
        artifact.contentType,
        artifact.createdAt,
      ],
    );
  }
}

export function listArtifacts(db: DatabaseSync, runId: string, query: ArtifactListQuery): Page<Artifact> {
  const where: string[] = ['run_id = ?'];
  const params: SqlValue[] = [runId];
  if (query.kind) {
    where.push('kind = ?');
    params.push(query.kind);
  }
  return paginate<Artifact>({
    db,
    select: 'SELECT *',
    from: 'FROM artifacts',
    where,
    params,
    orderBy: 'created_at',
    idColumn: 'id',
    order: query.order,
    cursor: query.cursor,
    limit: query.limit,
    map: (row) => mapArtifact(row as unknown as ArtifactRow),
  });
}

export function getStoredArtifact(
  db: DatabaseSync,
  runId: string,
  artifactId: string,
): { artifact: Artifact; relPath: string } | null {
  const row = get<ArtifactRow>(db, 'SELECT * FROM artifacts WHERE run_id = ? AND id = ?', [runId, artifactId]);
  if (!row) return null;
  return { artifact: mapArtifact(row), relPath: row.rel_path };
}

/** 逐项产物的 kind 集合（回归对比的「产物差异」输入） */
export function artifactKindsByItem(db: DatabaseSync, runId: string): Map<string, Set<string>> {
  const rows = all<{ item_key: string; kind: string }>(
    db,
    'SELECT item_key, kind FROM artifacts WHERE run_id = ? AND item_key IS NOT NULL',
    [runId],
  );
  const map = new Map<string, Set<string>>();
  for (const row of rows) {
    const set = map.get(row.item_key) ?? new Set<string>();
    set.add(row.kind);
    map.set(row.item_key, set);
  }
  return map;
}

/**
 * 保留策略：超出 PW_KEEP_RUNS 的最旧终态运行（跳过基线引用的运行）。
 *
 * P1-2 追加：通道矩阵是**常驻证据**（tags 含 probe），带矩阵的运行不参与清理 ——
 * 它是 N1 归因 LOCATOR_CHANNEL_MISMATCH 与证据门 E1 的回放依据，删了就没法复核「当时到底是哪条通道过的」。
 */
export function listRunIdsForRetention(db: DatabaseSync, keep: number): string[] {
  const rows = all<{ id: string }>(
    db,
    `SELECT runs.id FROM runs
     WHERE runs.status IN ('passed','failed','cancelled','error')
       AND runs.id NOT IN (SELECT run_id FROM baselines)
       AND runs.contrast_matrix_json IS NULL
     ORDER BY runs.requested_at DESC, runs.id DESC`,
  );
  return rows.slice(Math.max(0, keep)).map((row) => row.id);
}

export function deleteRunCascade(db: DatabaseSync, runId: string): void {
  run(db, 'DELETE FROM comparison_items WHERE comparison_id IN (SELECT id FROM comparisons WHERE run_id = ?)', [runId]);
  run(db, 'DELETE FROM comparisons WHERE run_id = ?', [runId]);
  run(db, 'DELETE FROM run_items WHERE run_id = ?', [runId]);
  run(db, 'DELETE FROM artifacts WHERE run_id = ?', [runId]);
  run(db, 'DELETE FROM runs WHERE id = ?', [runId]);
}

export function assertRunExists(db: DatabaseSync, id: string): Run {
  const found = getRunById(db, id);
  if (!found) throw new AppError('NOT_FOUND', `运行不存在：${id}`);
  return found;
}
