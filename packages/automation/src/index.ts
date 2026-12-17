/**
 * @pw-auto/automation 公共出口。
 *
 * apps/api 只从这里导入执行引擎与官方能力适配器；本包是唯一允许 spawn 子进程 / 触碰 Playwright 的层。
 */

export * from './types.ts';
export * from './errors.ts';
export * from './engine.ts';
export * from './playwrightCli.ts';
export * from './capabilities.ts';

export { compileCaseSnapshot, collectSemanticChain, normalizeDatasetRows, resolveSerialChain, sanitizeCaseId, buildSpecFileName, itemKeyFor, type CompileSpecOptions } from './compiler/specCompiler.ts';
export { compileValueExpression, compileTargetExpression, compileMatcher, globToRegExpSource, escapeRegExpSource } from './compiler/expressions.ts';
export {
  applyStrictMode,
  compileLeaf,
  compileLeafRelative,
  compileTarget,
  type CompiledTarget,
  type LocatorReceiver,
} from './compiler/locator.ts';
export { ACTION_EMITTERS, STEP_FIXTURES, type EmitInput, type Emitter } from './compiler/actionEmitters.ts';
export { buildPlaywrightConfig, buildAuthSetupConfig, mapBrowserSelection, shouldEmitBlobReport, PLAYWRIGHT_PROJECT_NAME, AUTH_SETUP_PROJECT_NAME, type AuthSetupConfigInput } from './runner/config.ts';
export { resolvePlaywrightApi, PLAYWRIGHT_API_ENTRY_CANDIDATES, type PlaywrightApi, type PlaywrightApiBrowser, type PlaywrightApiChromium, type PlaywrightApiContext, type PlaywrightApiPage, type ResolvedPlaywrightApi } from './playwrightCli.ts';
export {
  AUTH_SETUP_BLOCKED_MESSAGE,
  baseNameOf,
  checkStorageStateFile,
  extractStorageStateFileName,
  isStorageStateReadError,
  redactAbsolutePaths,
  requireStorageStateFile,
  sanitizeStorageStateFailures,
  storageStateReadErrorMessage,
  storageStateUnavailableMessage,
  type StorageStateCheck,
  type StorageStateShape,
} from './auth/storageState.ts';
export { sanitizeSetupLog, writeSetupLog } from './auth/setupLog.ts';
export {
  captureCapability,
  captureStorageStateFromCdp,
  clampIndexedDB,
  collectSessionStorageFromContext,
  isLoginUrl,
  registerSessionSeedInitScripts,
  verifyStorageState,
  type CaptureCapability,
  type CaptureFromCdpOptions,
  type CaptureFromCdpResult,
  type SessionSeedInitContext,
  type SessionStoragePageLike,
  type VerifyStorageStateOptions,
  type VerifyStorageStateResult,
} from './auth/capture.ts';
// v5：sessionStorage 侧路种子（sidecar）读写/校验/上限/路径派生
export {
  SESSION_SEED_FORMAT,
  SESSION_SEED_LIMITS,
  SESSION_SEED_SUFFIX,
  buildSessionSeedFromOrigins,
  emptySessionSeed,
  normalizeSeedOrigin,
  readSessionSeed,
  readSessionSeedSync,
  removeSessionSeed,
  sessionSeedMetaOf,
  sessionSeedOriginsInDomains,
  sessionSeedPathFor,
  writeSessionSeed,
  writeSessionSeedSync,
  type SessionSeedCheck,
  type SessionSeedItem,
  type SessionSeedOrigin,
  type SessionSeedSource,
  type SessionStorageSeed,
} from './auth/sessionSeed.ts';
export {
  AUTH_SETUP_FILE_NAME,
  buildAuthSetupSpec,
  isAuthSetupFileName,
  type AuthSetupSpecResult,
  type BuildAuthSetupSpecOptions,
} from './auth/setupSpec.ts';
export { parseJsonReport, parseRowIndexFromTitle, normalizeErrorMessage, hashErrorMessage, truncateUtf8 } from './runner/jsonReport.ts';
export { indexRunArtifacts, toPosixRelative, pathKey } from './runner/artifacts.ts';
export { buildTestCliArgs, selectionCliArgs, type TestCliArgsInput } from './runner/cliArgs.ts';
export {
  MERGED_REPORT_DIR_NAME,
  buildMergeReportsArgs,
  mergeBlobReports,
  mergeShardBlobDirs,
  resolveBlobDirs,
  scanBlobDirs,
  shouldMergeReports,
  stageBlobZips,
  type BlobScan,
  type MergeReportsInput,
  type MergeReportsResult,
  type MergeReportsRunner,
  type MergeShardBlobDirsDeps,
  type MergeShardBlobDirsResult,
} from './runner/mergeReports.ts';
export {
  EVIDENCE_ATTACHMENT_NAMES,
  EVIDENCE_ATTACHMENT_PREFIX,
  EVIDENCE_BUNDLE_DIR_NAME,
  EVIDENCE_BUNDLE_FILE_NAME,
  EVIDENCE_FILE_NAMES,
  EVIDENCE_FIXTURE_BLOCK_LINES,
  EVIDENCE_FIXTURE_MEMBER_LINES,
  EVIDENCE_FIXTURE_PREAMBLE_LINES,
  EVIDENCE_FIXTURE_PREFIX_LINES,
  buildEvidenceFixtureMemberLines,
  buildEvidenceFixtureLines,
  buildEvidenceFixturePrefixLines,
} from './compiler/evidenceFixture.ts';
export {
  SESSION_SEED_FIXTURE_BLOCK_LINES,
  SESSION_SEED_FIXTURE_COMMENT,
  SESSION_SEED_FIXTURE_MEMBER_LINES,
  SESSION_SEED_FIXTURE_NAME,
  SESSION_SEED_FIXTURE_PREAMBLE_HEADER_LINES,
  SESSION_SEED_FIXTURE_PREAMBLE_LINES,
  SETUP_SESSION_COLLECTION_LINES,
  buildSessionSeedFixtureLines,
  buildSessionSeedFixtureMemberLines,
  buildSessionSeedFixturePreambleLines,
  buildSetupSessionStorageCollectionLines,
  fixturePreambleLines,
} from './compiler/sessionSeedFixture.ts';
export {
  collectEvidenceFiles,
  crc32,
  createStoredZip,
  packageEvidenceBundles,
  sanitizeEvidenceItemKey,
  type EvidenceBundle,
  type EvidenceFile,
  type PackageEvidenceOptions,
  type PackageEvidenceResult,
  type ZipEntryInput,
} from './runner/evidence.ts';
export { PlaywrightTestRunner, readEnvironmentFingerprint, type PlaywrightTestRunnerOptions } from './runner/testRunner.ts';
// P1-2（plan §5 N2）：通道矩阵探针（执行器注入；聚合与判定是纯函数）
export {
  DEFAULT_CONTRAST_CELLS,
  aggregateContrast,
  decideContrastVerdict,
  runChannelProbe,
  type ChannelProbeInput,
  type ContrastAttempt,
  type ContrastCellSpec,
  type ContrastProbeExecutor,
} from './runner/channelProbe.ts';
export { interpretPlaywrightVersionProbe, rowIndexesFromItemKeys, type PlaywrightVersionProbe, type PlaywrightVersionProbeInput } from './runner/testRunner.ts';
export { ProcessRegistry, isProcessAlive, killProcessTree, runProcess, type ProcessRunOptions, type ProcessRunResult, type ProcessRegistration } from './process/process-tree.ts';

export { McpAdapter, createMcpAdapter, MCP_PROTOCOL_VERSION, type McpAdapterOptions, type McpCallOptions, type McpCallResult, type McpCreateSessionInput, type McpSessionInfo, type McpSessionStatus } from './mcp/client.ts';
export {
  MCP_DEFAULT_CAPS,
  MCP_DEFAULT_ALLOWED_TOOLS,
  MCP_UNSAFE_TOOLS,
  MCP_DENIED_TOOL_NAMES,
  MCP_CATALOGUE_TOOLS,
  MCP_CATALOGUE_TOOL_NAMES,
  MCP_CATALOGUE_CAPS,
  MCP_CATALOGUE_FINGERPRINT,
  MCP_CATALOGUE_SERVER,
  MCP_CATALOGUE_SOURCE,
  MCP_CATALOGUE_PROTOCOL_VERSION,
  classifyMcpToolAccess,
  isUnsafeMcpTool,
  isDeniedMcpTool,
  isDefaultAllowedMcpTool,
  isCatalogueMcpTool,
  type McpToolAccessDecision,
  type McpCatalogueTool,
} from './mcp/whitelist.ts';

export { CliAdapter, createCliAdapter, type CliAdapterOptions, type CliExecRequest, type CliExecResult, type CliExecArtifact } from './cli/client.ts';
export {
  CLI_ALLOWED_COMMANDS,
  CLI_CONFIRM_COMMANDS,
  CLI_DENIED_COMMANDS,
  CLI_SNAPSHOT_COMMANDS,
  CLI_GLOBAL_OPTIONS,
  buildCliCatalogue,
  describeCliCommands,
  discoverCliCommands,
  getCliCommandCatalogue,
  isAllowedCliCommand,
  isDeniedCliCommand,
  needsConfirmCliCommand,
  parseCliHelpCommands,
  resetCliCommandCatalogue,
  setCliCommandCatalogue,
  snapshotCliCatalogue,
  type CliCommand,
  type CliCommandCatalogue,
} from './cli/whitelist.ts';

export { AgentsAdapter, createAgentsAdapter, AGENT_LOOPS, AGENT_LOOP_DESCRIPTIONS, AGENT_LOOP_FILES, listAgentLoops, type AgentLoop, type AgentScaffoldFile, type AgentScaffoldInput, type AgentScaffoldResult, type AgentPromptsInput, type AgentWorkspaceEntry, type AgentWorkspaceInput, type AgentsAdapterOptions } from './agents/scaffold.ts';
export { FRAMEWORK_PROMPT_TEMPLATES, AGENT_PROMPT_KEYS, getFrameworkPromptTemplates, type AgentPromptKey, type AgentPromptTemplate } from './agents/prompts.ts';
