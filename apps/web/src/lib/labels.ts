/**
 * 中文标签与文案映射（单一来源）：状态、结果、回归差异、产物类型、错误码。
 * 取值枚举严格来自 docs/api-contract.md 与 packages/contracts。
 */
import type {
  AttributionDimension,
  AttributionSignal,
  BaselineChangeKind,
  ConclusionKind,
  ContrastInput,
  ContrastVerdict,
  DiagnosisCategory,
  EscalationChannel,
  EscalationResult,
  UpdateSnapshotMode,
} from '@pw-auto/contracts';
import type {
  AgentEntry,
  ArtifactKind,
  BaselineCreator,
  BaselineScope,
  CaseMode,
  ComparisonChange,
  DatasetSource,
  FailureCategory,
  ItemOutcomeValue,
  NlGenerationStatus,
  NlStatus,
  NlWarningCode,
  RunStatus,
  AuthStrategy,
  AuthStatusValue,
  AuthProfileSource,
  AuthResolution,
  Selection,
  SelectionMode,
} from '../api/types.ts';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger' | 'accent';

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  passed: '通过',
  failed: '失败',
  cancelled: '已取消',
  error: '错误',
};

export const RUN_STATUS_TONES: Record<RunStatus, Tone> = {
  queued: 'neutral',
  running: 'info',
  passed: 'success',
  failed: 'danger',
  cancelled: 'warning',
  error: 'danger',
};

export const OUTCOME_LABELS: Record<ItemOutcomeValue, string> = {
  expected: '通过',
  unexpected: '失败',
  flaky: '偶发失败（重试通过）',
  skipped: '跳过',
  missing: '缺失',
  unknown: '未知',
};

export const OUTCOME_TONES: Record<ItemOutcomeValue, Tone> = {
  expected: 'success',
  unexpected: 'danger',
  flaky: 'warning',
  skipped: 'neutral',
  missing: 'warning',
  unknown: 'neutral',
};

export const COMPARISON_CHANGE_LABELS: Record<ComparisonChange, string> = {
  newly_failed: '新增失败',
  newly_passed: '由失败转通过',
  still_failed: '仍失败',
  still_passed: '仍通过',
  flaky: '偶发失败',
  became_flaky: '变为偶发失败',
  skipped: '跳过',
  new_item: '新增结果项',
  missing_item: '缺失结果项',
  unknown: '无法判定',
};

export const COMPARISON_CHANGE_TONES: Record<ComparisonChange, Tone> = {
  newly_failed: 'danger',
  newly_passed: 'success',
  still_failed: 'danger',
  still_passed: 'success',
  flaky: 'warning',
  became_flaky: 'warning',
  skipped: 'neutral',
  new_item: 'info',
  missing_item: 'warning',
  unknown: 'neutral',
};

export const VERDICT_LABELS: Record<string, string> = {
  regression: '回归（出现新增失败）',
  improvement: '改善（出现由失败转通过）',
  unchanged: '无变化',
  mixed: '混合（存在偶发失败）',
};

export const VERDICT_TONES: Record<string, Tone> = {
  regression: 'danger',
  improvement: 'success',
  unchanged: 'neutral',
  mixed: 'warning',
};

export const ARTIFACT_KIND_LABELS: Record<ArtifactKind, string> = {
  trace: 'Trace（官方追踪）',
  screenshot: '截图',
  video: '录屏',
  'json-report': '官方 JSON 报告',
  stdout: '标准输出日志',
  stderr: '标准错误日志',
  spec: '编译生成的规格文件',
  snapshot: '页面快照',
  console: '浏览器控制台日志',
  // v3 增量（与 contracts ARTIFACT_KINDS 对齐）
  'evidence-bundle': '失败证据包（evidence.zip）',
  'merged-html-report': '分片合并 HTML 报告',
  'aria-failure': '失败现场 aria 快照',
  other: '其它产物',
};

export const BASELINE_SCOPE_LABELS: Record<BaselineScope, string> = {
  case: '用例',
  suite: '套件',
};

export const BASELINE_CREATOR_LABELS: Record<BaselineCreator, string> = {
  user: '用户',
  agent: 'Agent',
  system: '系统',
};

export const CASE_MODE_LABELS: Record<CaseMode, string> = {
  steps: '结构化步骤',
  code: '原始 Test 代码',
};

export const DATASET_SOURCE_LABELS: Record<DatasetSource, string> = {
  manual: '手工录入',
  json: 'JSON 导入',
  csv: 'CSV 导入',
};

export const ATTEMPT_STATUS_LABELS: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  timedOut: '超时',
  skipped: '跳过',
  interrupted: '中断',
};

/** 合同 §10 的固定错误码 → 中文解释（错误信封自带 message 时优先展示 message） */
export const ERROR_CODE_LABELS: Record<string, string> = {
  INVALID_JSON: '请求体不是合法 JSON',
  INVALID_PATH: '路径参数非法',
  PATH_FORBIDDEN: '路径越出受控目录',
  CAPABILITY_DISABLED: '能力未启用或命令不在白名单',
  NOT_FOUND: '资源不存在或已删除',
  METHOD_NOT_ALLOWED: '接口不支持该请求方法',
  PAYLOAD_TOO_LARGE: '请求体超过 1 MiB 上限',
  UNSUPPORTED_MEDIA_TYPE: '请求内容类型不受支持',
  VERSION_CONFLICT: '版本冲突：该资源已被其他窗口修改',
  IDEMPOTENCY_CONFLICT: '幂等键冲突：同键请求体不同',
  BASELINE_SCOPE_MISMATCH: '仅通过的运行可设为基线',
  COMPARISON_SCOPE_MISMATCH: '基线与目标运行的归属不一致',
  SESSION_NOT_READY: 'MCP 会话尚未就绪',
  CONFIRM_REQUIRED: '该操作需要二次确认',
  VALIDATION_FAILED: '提交内容未通过校验',
  INVALID_STEP: '步骤配置不合法',
  UNKNOWN_COLUMN: '步骤引用了不存在的数据列',
  INVALID_DATASET: '数据集结构不合法',
  EMPTY_DATASET: '数据集所有行均已禁用，无法运行',
  ROW_LIMIT_EXCEEDED: '数据行超过 500 行上限',
  ROW_TOO_LARGE: '单元格内容超过 8192 字符',
  UNKNOWN_CASE: '套件引用了不存在的用例',
  RUN_NOT_TERMINAL: '运行结束后才能进行对比',
  TOO_MANY_RUNS: '排队运行过多，请稍后再试',
  TOO_MANY_MCP_SESSIONS: 'MCP 会话数超过上限（2）',
  NOT_IMPLEMENTED: '该能力尚未实现',
  SUBPROCESS_ERROR: '官方子进程启动或握手失败',
  ENGINE_ERROR: '执行引擎内部错误',
  TOOL_TIMEOUT: 'MCP 工具调用超时',
  RUN_TIMEOUT: '运行级超时',
  RUN_INTERRUPTED: '后端重启导致运行中断',
  INTERNAL_ERROR: '未分类的服务器内部错误',
  NETWORK_ERROR: '无法连接后端服务',
  TIMEOUT: '请求超时',
  CANCELLED: '请求已取消',
  INVALID_RESPONSE: '后端返回了非 JSON 响应',
  UNKNOWN_ERROR: '未知错误',
  NL_NOT_GENERATED: 'NL 尚未生成并接受，不能校验或运行',
  NL_GENERATION_CONFLICT: '该用例已有活跃的 NL 生成任务',
  NL_RULE_FALLBACK_DISABLED: '规则兜底解析未启用',
  NL_SUBMIT_INVALID: '生成结果未通过服务端校验',
  NL_STALE: 'NL 文本已修改，生成结果已过期',
  HARNESS_NOT_SUPPORTED: '仅支持 claude/codex/deepseek 三个 harness 入口',
  // v5：业务语义（错误码只追加不改名，见 packages/contracts/src/common.ts）
  SEMANTIC_NOT_FOUND: '业务语义不存在或已删除',
  SEMANTIC_CYCLE: '业务语义引用成环（编译期无法展开）',
  SEMANTIC_DEPTH_EXCEEDED: '业务语义嵌套层数超过上限（3 层）',
  SEMANTIC_PARAM_MISSING: '调用点缺少业务语义声明的必填参数',
  SEMANTIC_EXPANSION_LIMIT: '业务语义展开后的步骤数超过上限（500 步）',
  SEMANTIC_IN_USE: '业务语义仍被用例引用，无法删除',
};

export function errorCodeLabel(code: string): string {
  return ERROR_CODE_LABELS[code] ?? code;
}

/** 回归结论来源声明（api-contract §6.2 要求回显 verdictBasis=computed） */
export const VERDICT_BASIS_NOTE = '结论依据：胶水层计算（基于官方 JSON 报告逐项结果归一化，非官方输出）';

/** 运行汇总的通过率说明（PRD R4.3 要求标注为胶水层计算） */
export const PASS_RATE_NOTE = '行级通过率由框架按 enabled 行数与官方结果统计，属胶水层计算';

export function agentLoopLabel(loop: string): string {
  const labels: Record<string, string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    copilot: 'GitHub Copilot（VS Code）',
    opencode: 'OpenCode',
    vscode: 'VS Code',
    'vscode-legacy': 'VS Code（legacy）',
  };
  return labels[loop] ?? loop;
}

/** 失败原因分类（PRD R3.5；由后端胶水层推断，UI 必须标注"推断"） */
export const FAILURE_CATEGORY_LABELS: Record<FailureCategory, string> = {
  locator_not_found: '元素未找到',
  timeout: '超时',
  assertion_mismatch: '断言不匹配',
  navigation_error: '导航错误',
  network_error: '网络错误',
  data_error: '数据问题',
  environment_error: '环境问题',
  unknown: '无法归因',
};

/** 兼容旧命名（历史调用点）；新代码优先用 FAILURE_CATEGORY_LABELS */
export const ATTRIBUTION_CATEGORY_LABELS = FAILURE_CATEGORY_LABELS;

export function failureCategoryLabel(category: string | null | undefined): string {
  if (!category) return '无失败分类';
  return FAILURE_CATEGORY_LABELS[category as FailureCategory] ?? category;
}

export const ATTRIBUTION_CONFIDENCE_LABELS: Record<string, string> = {
  low: '低置信度',
  medium: '中等置信度',
  high: '高置信度',
};

export const ATTRIBUTION_DISCLAIMER = '失败归因由框架按规则推断，非官方结论；请结合 trace / 截图 / 官方错误定位自行确认。';

// ── P0-1：归因两维（plan §5 N1）────────────────────────────────────────────
// 词表在 packages/contracts（只允许追加），这里只做中文映射与口径说明。
// 铁律：没有证据时维度是 unknown、信号必须是空，前端不得替后端「猜」一个维度。
/** 缺失字段（旧运行 / 未采集）的统一降级文案：不得显示成 0、100% 或「无问题」 */
export const NOT_COLLECTED = '未采集';

/** 归因维度中文名（6 类） */
export const ATTRIBUTION_DIMENSION_LABELS: Record<AttributionDimension, string> = {
  channel: '通道',
  timing: '时序',
  data: '数据',
  environment: '环境',
  product: '产品',
  unknown: '未知',
};

export const ATTRIBUTION_DIMENSION_TONES: Record<AttributionDimension, Tone> = {
  channel: 'warning',
  timing: 'warning',
  data: 'info',
  environment: 'info',
  product: 'danger',
  unknown: 'neutral',
};

/** 每个维度的判定口径（原样展示，避免把规则推断读成官方结论） */
export const ATTRIBUTION_DIMENSION_HINTS: Record<AttributionDimension, string> = {
  channel: '判定口径：自动化手段本身（role / dispatch / 坐标 / 网络等待）的差异，需要通道矩阵对照。',
  timing: '判定口径：就绪条件不足导致同一断言时好时坏（多次结果不一致）。',
  data: '判定口径：测试数据本身不满足前提；须有 N5 证据门要求的单变量对照。',
  environment: '判定口径：代理 / 浏览器二进制 / 网络等运行环境差异。',
  product: '判定口径：被测系统缺陷；须同时具备 E1 跨通道对照与 E2 产品侧可观测。',
  unknown: '证据不足：规则未命中任何可自证特征，因此不给维度、不发射信号。',
};

/** 归因信号中文名（6 个，顺序即 contracts 的稳定顺序） */
export const ATTRIBUTION_SIGNAL_LABELS: Record<AttributionSignal, string> = {
  NO_SIDE_EFFECT_INPUT: '输入无副作用',
  EVENT_NOT_APPLIED: '事件未生效',
  LOCATOR_CHANNEL_MISMATCH: '定位通道不匹配',
  TIMING_NOT_READY: '时序未就绪',
  PROXY_INTERCEPTED: '代理拦截',
  CHANNEL_BINARY_MISMATCH: '浏览器通道/二进制不一致',
};

/** 信号含义（逐条可复核，便于用户自己判断规则是否适用） */
export const ATTRIBUTION_SIGNAL_HINTS: Record<AttributionSignal, string> = {
  NO_SIDE_EFFECT_INPUT: '断言/超时失败，且失败前没有相关网络请求（输入没产生副作用）。',
  EVENT_NOT_APPLIED: 'click/dispatch 返回成功，但目标状态没变（事件没真正生效）。',
  LOCATOR_CHANNEL_MISMATCH: '通道矩阵里 role 失败而坐标通道成功。',
  TIMING_NOT_READY: '同一断言多次结果不一致（时序未就绪）。',
  PROXY_INTERCEPTED: '直连可达、浏览器失败，且经过系统代理。',
  CHANNEL_BINARY_MISMATCH: '直连可达、浏览器失败，且浏览器二进制/通道与预期不一致。',
};

/** 归因整体声明（两维是「规则推断」，永远不是官方结论） */
export const ATTRIBUTION_TWO_DIM_NOTE =
  '归因两维 = 维度（一条主维度）+ 信号（命中证据）。由框架按确定性规则产出，非官方结论；维度为「未知」时表示证据不足，不会硬猜。';

// ── P0-3：证据门（plan §5 N5）──────────────────────────────────────────────
/** 结论词表中文名（6 类） */
export const CONCLUSION_KIND_LABELS: Record<ConclusionKind, string> = {
  automationChannel: '自动化通道问题',
  productDefect: '被测系统缺陷',
  testData: '测试数据问题',
  environment: '环境问题',
  unstable: '不稳定（偶发）',
  unknown: '不给结论（未知）',
};

/** 每类结论必须满足的证据组合（与后端规则表一一对应，便于用户自查为什么被拒） */
export const CONCLUSION_KIND_HINTS: Record<ConclusionKind, string> = {
  automationChannel: '要求：E1 跨通道对照里存在「可通过」的对照通道。',
  productDefect: '要求：E1 全通道失败矩阵 + E2 产品侧可观测产物，且不得声明 stable=false。',
  testData: '要求：E3 单变量对照（只换数据即变），并提供通道矩阵引用。',
  environment: '要求：E4 回归基线对照（基线环境通过、当前环境失败）。',
  unstable: '要求：E3 单变量对照，或显式 stable=false 加 3 次记录。',
  unknown: '不需要特定证据，但同样不得给出可复现次数不足 3 的结论。',
};

export const EVIDENCE_GATE_VERDICT_LABELS: Record<'pass' | 'fail', string> = {
  pass: '证据充分（结论成立）',
  fail: '证据不足（结论被判无效）',
};

export const EVIDENCE_GATE_VERDICT_TONES: Record<'pass' | 'fail', Tone> = {
  pass: 'success',
  fail: 'danger',
};

export const EVIDENCE_GATE_MODE_LABELS: Record<'enforce' | 'warn', string> = {
  enforce: '强制拦截（enforce）',
  warn: '仅告警（warn）',
};

/** 证据门口径（必须与面板一起展示：人工对照不算证据） */
export const EVIDENCE_GATE_NOTE =
  '证据门口径：只有 E1–E4 四类机器证据作数，人工对照一律不算证据；任意结论都要求可复现 ≥3 次。';

// ── P0-0：对齐双指标口径（plan §5 N0：禁止裸报 100%）───────────────────────
export const PARITY_CLASSIFICATION_NOTE =
  '归类率口径：已归类官方成员 / 官方成员总数；只保证「每个成员有唯一归属」，与能不能用 steps 编出来无关。';

export const PARITY_DECLARABLE_NOTE =
  '可声明化覆盖率口径：equivalence=exact 且可编译的结构化承载成员 / 可声明化成员（step / target / runOption / caseConfig）；partial、tool-only、code-only 一律不计入分子。';

export const PARITY_METRIC_UNCOLLECTED_NOTE = '旧后端未返回该指标（未采集）：不要用另一条指标代替它下结论。';

// ── P2：度量看板（plan §9 验收指标）+ 升级轨迹 / 通道矩阵 ────────────────────
// 每个数字都必须带口径（分子 / 分母 / 时间窗），分母为 0 一律展示「未采集」而不是 0%。
/** 升级通道中文名（顺序即阶梯 R0→R3；词表来自 contracts ESCALATION_CHANNELS） */
export const ESCALATION_CHANNEL_LABELS: Record<EscalationChannel, string> = {
  role: 'R0 声明式通道（role）',
  dispatch: 'R1 合成事件通道（dispatch）',
  coord: 'R2 坐标通道（coord）',
  networkWait: 'R3 网络等待通道（networkWait）',
};

/** 通道短名（表格列头用，避免每行重复 R0/R1 前缀） */
export const ESCALATION_CHANNEL_SHORT_LABELS: Record<EscalationChannel, string> = {
  role: 'role（R0）',
  dispatch: 'dispatch（R1）',
  coord: 'coord（R2）',
  networkWait: 'networkWait（R3）',
};

/** 单轮升级结果（Run.escalations[].result） */
export const ESCALATION_RESULT_LABELS: Record<EscalationResult, string> = {
  pending: '已排期',
  failed: '该轮失败',
  passed: '该轮通过',
  blocked: '外部阻塞（不产出结论）',
};

export const ESCALATION_RESULT_TONES: Record<EscalationResult, Tone> = {
  pending: 'info',
  failed: 'danger',
  passed: 'success',
  blocked: 'warning',
};

/** 输入方式（矩阵单元格的 input 维） */
export const CONTRAST_INPUT_LABELS: Record<ContrastInput, string> = {
  fill: '一次填充（fill）',
  type: '逐字输入（type）',
};

/** 矩阵结论的一句话解释（中文标签本身在 contracts 的 CONTRAST_VERDICT_LABELS） */
export const CONTRAST_VERDICT_HINTS: Record<ContrastVerdict, string> = {
  channel: '存在「全通过」通道与「全失败」通道 → 问题在自动化通道，不是产品缺陷。',
  unstable: '没有完整对照，但同一格内时好时坏 → 时序不稳定。',
  noContrast: '各通道结果一致（全通过或全失败）→ 矩阵不给出通道结论。',
};

export const CONTRAST_VERDICT_TONES: Record<ContrastVerdict, Tone> = {
  channel: 'warning',
  unstable: 'warning',
  noContrast: 'neutral',
};

/** 看板四个指标的口径（必须随数字一起展示，禁止只给一个百分比） */
/**
 * 自动闭环率的口径（B2）：数字来自后端只读端点，前端不做窗口聚合。
 * 旧版本这里是「前端按 run 级公式算、却写与后端 SQL 同源」的假声明 —— run 级公式与后端
 * 用例链路口径并不相同（分母不同、窗口 ≠ 全库），已删除；现在文案只描述端点返回的事实。
 */
export const METRIC_AUTO_CLOSE_NOTE =
  '口径（来自后端只读端点 GET /api/v1/metrics，用例链路、全库）：分子 = closedCases（坏过、升级过、失败之后又跑通过的用例数）；分母 = failedCases（至少失败过一次的用例数）。它与「最近 N 次运行」的窗口无关。';

export const METRIC_MISJUDGE_NOTE =
  '口径：分子 = 申报 productDefect 且被证据门判为「证据不足」的运行；分母 = 申报 productDefect 的运行。目标 0%（每一次误判都应被门禁拦下）。';

export const METRIC_LOOP_NOTE =
  '口径：分子 = 同层连续失败达到门禁上限（≥3 次）的运行；分母 = 带升级轨迹（escalations 非空）的运行；分布按每条运行「同一通道连续失败」的峰值统计。门禁要求同层连续失败 ≤2，第 3 次必须升级通道。';

export const METRIC_MATRIX_REUSE_NOTE =
  '口径：分子 = 失败用例运行中已带 contrastMatrix 的数量（矩阵常驻，可直接回放，不用重跑探针）；分母 = 失败用例运行数。';

export const METRIC_WINDOW_NOTE =
  '统计窗口只约束下面三类指标（误判率 / 同层循环 / 矩阵复用率）：按 requestedAt 倒序取最近 N 次运行，窗口内不足 N 次时按实际条数统计。**窗口 ≠ 全库**，也不是后端 SQL 的统计结果。';

/** 两类口径的标注（页面必须分别打出来，避免把窗口数字当成全库结论） */
export const METRIC_SCOPE_LABELS = {
  /** 自动闭环率：后端只读端点、全库、按用例链路 */
  caseChain: '用例链路（全库，GET /api/v1/metrics）',
  /** 其余三类：前端窗口聚合 */
  window: '最近 N 次运行（窗口，不是全库）',
} as const;

/** 端点不可用 / 尚未升级时的说明：显示「未采集」，不回退本地公式，也不显示 0% */
export const METRIC_ENDPOINT_UNAVAILABLE_NOTE =
  '自动闭环率只读后端端点 GET /api/v1/metrics：端点不可用时显示「未采集」，不回退到本地 run 级公式，也不把缺数据当成 0%。';

/** 指标目标（与 plan §9 一致；矩阵复用率在方案里没有硬指标，写「越高越好」） */
export const METRIC_TARGETS = {
  autoClose: '目标 ≥80%',
  misjudge: '目标 0%',
  loop: '每层连续失败 ≤2 次',
  matrixReuse: '越高越好（矩阵可回放即不必重跑）',
} as const;

// ── v3：失败诊断（plan §4.2 失败分类器 v2）─────────────────────────────────
/** 诊断类别中文名（取值枚举来自 contracts 的 DIAGNOSIS_CATEGORIES，共 7 类 + UNKNOWN 兜底） */
export const DIAGNOSIS_CATEGORY_LABELS: Record<DiagnosisCategory, string> = {
  STRICT_MODE_VIOLATION: '严格模式冲突（命中多个元素）',
  ACTIONABILITY_INTERCEPTED: '元素不可操作（被遮挡/未稳定）',
  TIMEOUT_WAIT: '等待超时',
  NET_ERROR: '网络/接口错误',
  ASSERTION_MISMATCH: '断言不匹配',
  NAVIGATION: '导航或页面跳转错误',
  AUTH: '登录态失效',
  UNKNOWN: '无法归因',
};

export const DIAGNOSIS_CATEGORY_TONES: Record<DiagnosisCategory, Tone> = {
  STRICT_MODE_VIOLATION: 'warning',
  ACTIONABILITY_INTERCEPTED: 'warning',
  TIMEOUT_WAIT: 'warning',
  NET_ERROR: 'danger',
  ASSERTION_MISMATCH: 'danger',
  NAVIGATION: 'info',
  AUTH: 'danger',
  UNKNOWN: 'neutral',
};

/** 每类的判定口径（展示在后端返回的证据片段之前，避免用户误以为是官方结论） */
export const DIAGNOSIS_CATEGORY_HINTS: Record<DiagnosisCategory, string> = {
  STRICT_MODE_VIOLATION: '规则命中：官方 strict 模式解析到多个元素（strict mode violation）。',
  ACTIONABILITY_INTERCEPTED: '规则命中：元素存在但不可操作（可见性/稳定性/被遮挡/未启用）。',
  TIMEOUT_WAIT: '规则命中：官方 timeout / 等待条件超时，未命中更具体特征。',
  // F1（t10 评审）：必须与后端规则一致 —— 只匹配 net:: + 典型 socket 错误码 + 502/503/504，401/403 归 AUTH
  NET_ERROR:
    '规则命中：网络层失败（net::ERR_*、ECONNREFUSED/ECONNRESET/ETIMEDOUT/ENOTFOUND/EPIPE、socket hang up、502/503/504 响应）；401/403 归入「登录态失效」。',
  ASSERTION_MISMATCH: '规则命中：断言结果与期望不一致（expect(...) 的 toHave*/toBe* 失败）。',
  NAVIGATION: '规则命中：导航失败（页面未加载、跨域跳转、目标页面不可达）。',
  AUTH: '规则命中：登录态失效（401/403、被重定向到登录页）。',
  UNKNOWN: '规则未命中任何特征：保留 UNKNOWN 而不是硬塞进某一类，请结合原始错误判断。',
};

// ── v3：基线变更（plan §4.4 updateSnapshots 门禁）──────────────────────────
export const BASELINE_CHANGE_LABELS: Record<BaselineChangeKind, string> = {
  added: '新增快照',
  updated: '变更快照',
  removed: '删除快照',
};

export const BASELINE_CHANGE_TONES: Record<BaselineChangeKind, Tone> = {
  added: 'info',
  updated: 'warning',
  removed: 'danger',
};

export const UPDATE_SNAPSHOT_MODE_LABELS: Record<UpdateSnapshotMode, string> = {
  none: '不更新（none）',
  missing: '仅补齐缺失（missing）',
  all: '全部覆盖（all）',
};

// ── NL-first（§12）与三 harness（§13）────────────────────────────────────
export const NL_STATUS_LABELS: Record<NlStatus, string> = {
  draft: '草稿（尚未生成）',
  generating: '生成中',
  generated: '已生成（可运行）',
  stale: '文本已修改（需重新生成）',
  invalid: '生成结果无效',
};

export const NL_STATUS_TONES: Record<NlStatus, Tone> = {
  draft: 'neutral',
  generating: 'info',
  generated: 'success',
  stale: 'warning',
  invalid: 'danger',
};

export const NL_GENERATION_STATUS_LABELS: Record<NlGenerationStatus, string> = {
  queued: '排队中（等待外部 agent）',
  running: '生成中',
  ready: '待验收',
  accepted: '已接受',
  rejected: '已拒绝',
  failed: '失败',
  cancelled: '已取消',
};

export const NL_GENERATION_STATUS_TONES: Record<NlGenerationStatus, Tone> = {
  queued: 'neutral',
  running: 'info',
  ready: 'success',
  accepted: 'success',
  rejected: 'warning',
  failed: 'danger',
  cancelled: 'neutral',
};

export const NL_WARNING_CODE_LABELS: Record<NlWarningCode, string> = {
  NL_LINE_UNMAPPED: '该行未能映射为步骤',
  NL_TARGET_AMBIGUOUS: '目标定位不唯一',
  NL_UNSUPPORTED_ACTION: '不支持的动作',
  NL_NO_ASSERTION: '缺少断言',
};

export const NL_LINE_KIND_LABELS: Record<string, string> = {
  blank: '空行',
  comment: '注释',
  instruction: '指令',
  step: '步骤',
  unmapped: '未映射',
};

export const AGENT_ENTRY_LABELS: Record<AgentEntry, string> = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  deepseek: 'DeepSeek Harness',
};

export function agentEntryLabel(entry: string): string {
  return AGENT_ENTRY_LABELS[entry as AgentEntry] ?? entry;
}

export const HARNESS_SCOPE_LABELS: Record<string, string> = {
  project: '项目级',
  user: '用户级',
  shared: '共享级',
};

/** NL 生成按钮下方的固定说明（不内置模型；生成由外部 coding agent/skill 完成） */
export const NL_EXTERNAL_AGENT_NOTE =
  '生成由外部 coding agent（Claude Code / Codex / DeepSeek Harness）按 skills/pw-auto-test 执行；本框架不内置模型、不伪造生成结果。';

/** 将未知值兜底为中文标签 */
export function labelOf(map: Record<string, string>, key: string | null | undefined): string {
  if (!key) return '—';
  return map[key] ?? key;
}

// ── v4：登录态标签（策略 / 状态 / 档案来源）────────────────────────────

export const AUTH_STRATEGY_LABELS: Record<AuthStrategy, string> = {
  'local-browser': '本机浏览器（自动刷新）',
  setup: '真登录（setup 预登录）',
  none: '不使用登录态',
};

export const AUTH_STRATEGY_TONES: Record<AuthStrategy, Tone> = {
  'local-browser': 'info',
  setup: 'accent',
  none: 'neutral',
};

export const AUTH_STATUS_LABELS: Record<AuthStatusValue, string> = {
  ready: '可连',
  expiring: '即将过期',
  expired: '已过期',
  missing: '未配置',
  disabled: '已关闭',
  unknown: '未知',
};

export const AUTH_STATUS_TONES: Record<AuthStatusValue, Tone> = {
  ready: 'success',
  expiring: 'warning',
  expired: 'danger',
  missing: 'neutral',
  disabled: 'neutral',
  unknown: 'neutral',
};

export const AUTH_SOURCE_LABELS: Record<AuthProfileSource, string> = {
  upload: '手工上传',
  cdp: '本机浏览器抓取（CDP）',
  cli: '官方 CLI state-save',
  mcp: 'MCP（暂未启用）',
};

export const AUTH_RESOLUTION_LABELS: Record<AuthResolution, string> = {
  default: '系统默认策略',
  case: '用例显式指定',
  run: '运行级显式指定',
  suite: '套件成员各自解析',
  'local-refresh': '本机浏览器刷新',
  setup: '真登录（setup 预登录）',
  none: '不注入',
};

export const AUTH_RESOLUTION_TONES: Record<AuthResolution, Tone> = {
  default: 'info',
  case: 'accent',
  run: 'accent',
  suite: 'info',
  'local-refresh': 'warning',
  setup: 'accent',
  none: 'neutral',
};

/** 登录态来源徽标（运行详情用）：真登录 / 存档 / 本机刷新 / 无 */
export function authSourceBadgeLabel(input: { strategy: AuthStrategy; hasProfile: boolean }): {
  label: string;
  tone: Tone;
} {
  if (input.strategy === 'none') return { label: '无登录态', tone: 'neutral' };
  if (input.strategy === 'setup') return { label: '真登录（setup）', tone: 'accent' };
  return input.hasProfile
    ? { label: '存档注入', tone: 'info' }
    : { label: '本机刷新（未绑定）', tone: 'warning' };
}

// ── P1：择跑（plan §4.5）与 flaky 台账（plan §4.8）──────────────────────────
/** 择跑模式的中文名；all 也要有名字，界面上不能出现「空白的择跑」 */
export const SELECTION_MODE_LABELS: Record<SelectionMode, string> = {
  all: '全量执行',
  lastFailed: '只跑上次失败项',
  // 真实语义（t27）：api 侧按用例名 + tags 预筛，且不再把 selection 透传给官方 --grep；
  // 所以这里不能写「按标题筛选」——引擎侧并没有再过滤一次。
  grep: '按用例名与标签在框架侧预筛',
  // 真实语义（t27）：比较用例执行相关快照指纹与上一次终态运行的差异（框架级，不依赖 git）；
  // 措辞不能暗示「文件级选择」——那会让人以为是 git 路径过滤，而框架根本不读 git。
  changed: '只跑用例快照有变化的用例',
};

export const SELECTION_MODE_TONES: Record<SelectionMode, Tone> = {
  all: 'neutral',
  lastFailed: 'warning',
  grep: 'info',
  changed: 'info',
};

/**
 * 择跑范围的单行文案（运行列表、运行详情、运行参数面板共用，口径必须一致）。
 * 缺省/全量 → 中性「全量执行」；子集 → 模式名 + 真正的筛选参数（只有 grep 有可回显的表达式）。
 * 注意：这里只做展示映射，判据仍以后端记录的 options.selection 为准。
 */
export function selectionLabel(selection: Selection | null | undefined): string {
  if (selection === null || selection === undefined || selection.mode === 'all') {
    return `${SELECTION_MODE_LABELS.all}（未指定子集）`;
  }
  const base = SELECTION_MODE_LABELS[selection.mode];
  if (selection.mode === 'grep' && selection.grep !== undefined && selection.grep !== '') {
    return `${base}：${selection.grep}`;
  }
  // changed 不再回显 since：契约里 since 仍在（历史留档兼容），但 api 对 changed+since 直接 422
  // —— 框架级快照语义不使用 git 基线，回显它会让用户误以为按 git 对比（t27 S1 / t12 F3）。
  return base;
}
