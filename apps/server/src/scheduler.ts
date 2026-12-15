import { isTextDraftTask, DRAFT_INSTRUCTION } from "./draft-intent.ts";
import { createHash, randomUUID } from "node:crypto";
import { EXECUTION_PROFILES } from "@hearth/core";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type {
  AgentCheckpoint,
  AgentFailure,
  AgentMessage,
  AgentResumeState,
  AgentToolAuthorization,
  AgentToolAuthorizationRequest,
  RuntimeEvent,
  SubagentType
} from "@hearth/agent-runtime";
import { deserializeAgentState, inspectJournal, journalPathFor, killWindowsProcessTree, resolveDesktopFilePath, CODING_RUN_BUDGET } from "@hearth/agent-runtime";
import { checkpointSnapshotFromEvent, RUNTIME_CHECKPOINT_EVENT, runtimeJournalEvents, SqliteRuntimeJournal } from "./sqlite-runtime-journal.ts";
import type { ApprovalMode, BudgetDimension, BudgetExhaustion, ContextItem, ContextSettings, ContextUsageSnapshot, DelegationJob, DelegationResult, ExecutorId, ExecutorSettings, FailureCause, FailureDiagnosis, HandoffPacket, HandoffRecord, RunBudget, RunCheckpointProof, RunCheckpointRecord, RunRecord, TaskError, TaskFollowUpRecord, TaskLease, TaskPauseResult, TaskProgressDetail, TaskRecord, TaskResumeReference, TeamOutcome } from "@hearth/core";
import { runCodex } from "@hearth/codex-executor";
import type { DshApprovalOutcome, DshApprovalRequest, DshContextEvent } from "@hearth/deepseek-executor";
import type { ApprovalRequest, ApprovalManager, PendingToolApproval, ToolApprovalDecision } from "./approvals.ts";
import type { HostKernel } from "./host-kernel.ts";
import { actionDigest, decideActionPolicy, resolveAction, type ActionFileTarget, type ActionProposal, type PermissionMode, type ResolvedAction } from "./action-resolver.ts";
import { createFileArtifact, missingExpectedOutputs, publishArtifacts } from "./artifacts.ts";
import { diffWorkspace, formatChangeManifest, snapshotWorkspace, type WorkspaceSnapshot } from "./change-manifest.ts";
import { BROWSER_ENABLED, BROWSER_EVIDENCE_DIR, BROWSER_EXTENSION_TOKEN_PATH, BROWSER_MCP_OUTPUT_DIR, BROWSER_PROFILE_DIR, BROWSER_RECIPE_DIR, BROWSER_STATE_PATH, CONTEXT_BLOB_DIR, DOSSIER_DIR, EXECUTOR_SETTINGS_PATH, GIT_CACHE_DIR, MASTER_KEY_PATH, MODEL_SETTINGS_PATH, REPO_ROOT, SOURCE_CONTENT_DIR, WORKSPACE_DIR } from "./config.ts";
import { DossierStore } from "./dossier.ts";
import { rememberSystemContext } from "./system-context-registry.ts";
import { TenantError, TenantRegistry } from "./tenants/quota.ts";
import { BrowserEvidenceStore } from "./browser-evidence.ts";
import { BrowserService } from "./browser-service.ts";
import { BrowserSessionManager, redactBrowserUrl, type BrowserTakeoverKind } from "./browser-session.ts";
import { SecretBox } from "./secrets.ts";
import { createBrowserTools } from "./browser-tools.ts";
import { browserToolSecrets, redactBrowserToolArguments, redactKnownSecrets, sanitizeNativeCheckpoint } from "./browser-redaction.ts";
import { ContextService, estimateTokens } from "./context.ts";
import { DelegationError, DelegationService } from "./delegation.ts";
import type { BackgroundToolService } from "./background-tools.ts";
import type { ConversationContextService } from "./conversation-context.ts";
import { diagnoseFailure } from "./context-diagnosis.ts";
import { classifyFailure, decideFailure, evaluateHandoff, isExecutorFailureCause, type FailureDecision } from "./context-policy.ts";
import { ContextProjector } from "./context-projector.ts";
import { maybeModelSummary } from "./context-summary.ts";
import { HandoffService } from "./handoff.ts";
import { loadExecutorSettings } from "./executor-settings.ts";
import { executorHealth as readExecutorHealth } from "./executor-runtime.ts";
import { sanitizeProgressDetail } from "./progress-detail.ts";
import { buildRunEvidence, type AgentModeEvidence, type RunEvidenceOperation } from "./run-evidence.ts";
import { EXECUTOR_FALLBACK_ORDER, executorName, resolveExecutorId } from "./executors.ts";
import { extractProposedComment, inspectRepository, readPrPreview, validatePullRequestPreview } from "./github.ts";
import { canBlindRetry, classifyFailureClass, decideDisposition } from "./failure-policy.ts";
import type { CommandRunner } from "./github.ts";
import { MemoryService, projectMemoryScope } from "./memory.ts";
import { DEFAULT_LEASE_HEARTBEAT_MS, LeaseError, TaskLeaseService } from "./leases.ts";
import { SecurityError } from "./security.ts";
import { toolApprovalSummary } from "./tool-policy.ts";
import { classifyTool } from "./action-policy.ts";
import { createMcpTools, parseMcpToolName } from "./mcp-tools.ts";
import type { McpServerService } from "./mcp-servers.ts";
import { DEFAULT_RUN_BUDGET, nativePermissionsFor, runNativeTask } from "./native-executor.ts";
import type { EvidenceService } from "./evidence/service.ts";
import type { EffectLevel, PolicyAction } from "./evidence/policy.ts";
import type { PricingRegistry } from "./evidence/pricing.ts";
import type { DegradationDirective } from "./evidence/cost.ts";
import type { EffectiveHarnessConfig } from "./evidence/variant.ts";
import { ContextBroker } from "./context-broker.ts";
import type { LibraryService } from "./library/service.ts";
import { createLibraryTools } from "./library/tools.ts";
import type { LibraryMcpLaunch } from "./library/mcp-runtime.ts";
import { mcpBridgeLaunch } from "./mcp-bridge-runtime.ts";
import { OntologyService } from "./ontology.ts";
import { createPersonalReadTools } from "./personal-tools.ts";
import { createAgentTool, createSubagentResumeHandler, createSubagentTool, MAX_SUBAGENTS, MAX_TOTAL_SUBAGENTS, type SubagentFinishedInfo } from "./subagents.ts";
import { agentModePrompt, resolveAgentMode, TEAM_AGENT_TYPES, TEAM_RECEIPT_SCHEMA, type AgentModeResolution } from "./agent-mode.ts";
import { teamCapabilityFor } from "./team-capability.ts";
import { createAgentLifecycleTools, SubagentTaskManager } from "./subagent-manager.ts";
import { createJobTools } from "./job-tools.ts";
import { OntologyWriter } from "./ontology-writer.ts";
import { chatModelConfigured, loadModelSettings, type ModelSettings } from "./model-settings.ts";
import { prepareTaskRuntime, type RuntimePreparation } from "./runtime.ts";
import type { HearthService } from "./service.ts";
import { createControlGoalTools } from "./goal-tools.ts";
import type { GoalService } from "./goals.ts";
import { buildPlanningPrompt, type PlanService } from "./plans.ts";
import { buildDeliveryRepairPrompt, buildTaskPrompt, prepareWorkspace, UnsupportedInputError, type PreparedWorkspace } from "./workspace.ts";
import { wantsDirectFileRead, wantsPublicWebResearch, wantsScreenshot } from "./task-intent.ts";
import type { WebSearchService } from "./web-search.ts";
import type { SkillService } from "./skills/service.ts";
import { createSkillTools } from "./skill-tools.ts";
import { SqliteOperationLedger } from "./sqlite-operation-ledger.ts";
import { TaskWorktreeService } from "./worktrees.ts";
import { getBackgroundTaskRegistry } from "./background-tasks.ts";
import { evaluateRunRecovery, runChainFor, stableDigest, type RecoveryDecision, type RecoveryReason, type RecoveryView } from "./run-recovery.ts";

import { createExecutorAdapters, GenerationBoundExecutorAdapter, PluginExecutorAdapter, type CodexContextItem, type CodexRunner, type DshRunner, type ExecutionOutcome, type ExecutorAdapter, type ExecutorAttemptContext, type NativeRunner } from "./executor-adapter.ts";
export type { CodexRunner, NativeRunner } from "./executor-adapter.ts";
export type ExecutorHealthProvider = (executorId: ExecutorId, settings: ExecutorSettings) => { canRun: boolean; issues: string[] };

interface AttemptResult {
  status: "completed" | "waiting_input" | "waiting_approval" | "waiting_budget" | "paused" | "failed" | "cancelled";
  run: RunRecord;
  executorId: ExecutorId;
  outDir: string;
  error: unknown;
  failure: TaskError | null;
  aborted: boolean;
  leaseLost: boolean;
  cancelled: boolean;
  steered?: boolean;
  queuedFollowUp?: boolean;
}

export interface ResumeOptions {
  /** The user explicitly checked the interrupted workspace/state. */
  acknowledge?: boolean;
  note?: string;
}

export interface RecoveryStatusView {
  kind: "resume" | "reconcile" | "manual";
  autoResume: boolean;
  reasons: RecoveryReason[];
  runId: string;
  checkpointSeq: number | null;
}

export class RecoveryReconcileRequiredError extends Error {
  readonly code = "RECOVERY_NEEDS_RECONCILE";
  readonly reasons: RecoveryReason[];

  constructor(reasons: RecoveryReason[]) {
    const first = reasons.find((reason) => reason.severity === "blocking") ?? reasons[0];
    super(first?.message ?? "运行状态需要人工核对后才能继续");
    this.name = "RecoveryReconcileRequiredError";
    this.reasons = reasons;
  }
}

export interface SchedulerOptions {
  host?: HostKernel;
  service: HearthService;
  repoRoot?: string;
  workspaceRoot?: string;
  artifactBase?: string;
  attachmentRoot?: string;
  codexRunner?: CodexRunner;
  nativeRunner?: NativeRunner;
  deepseekRunner?: DshRunner;
  executorHealth?: ExecutorHealthProvider;
  executorSettingsPath?: string;
  executorSettings?: ExecutorSettings;
  executorSettingsProvider?: (() => ExecutorSettings) | undefined;
  modelSettingsPath?: string;
  modelSettingsForExecutor?: ((executorId: ExecutorId) => ModelSettings | null) | undefined;
  runBudget?: RunBudget;
  approvals?: ApprovalManager;
  pricing?: PricingRegistry;
  leases?: TaskLeaseService;
  delegations?: DelegationService;
  backgroundTools?: BackgroundToolService;
  webSearch?: WebSearchService;
  mcpServers?: McpServerService;
  worktrees?: TaskWorktreeService;
  /** Optional tenant quota ledger. When present scheduler runs acquire/release it. */
  tenants?: TenantRegistry;
  leaseHeartbeatMs?: number;
  githubRun?: CommandRunner | undefined;
  githubCacheRoot?: string | undefined;
  sourceContentRoot?: string | undefined;
  runtimePreparer?: typeof prepareTaskRuntime | undefined;
  context?: ContextService | undefined;
  conversationContext?: ConversationContextService | undefined;
  contextBlobRoot?: string | undefined;
  contextBroker?: ContextBroker | undefined;
  library?: LibraryService | undefined;
  libraryMcp?: LibraryMcpLaunch | undefined;
  skills?: SkillService | undefined;
  ontologyWriter?: OntologyWriter | undefined;
  goals?: GoalService | undefined;
  plans?: PlanService | undefined;
  /** Evidence plane; absent disables cassette recording and manifests. */
  evidence?: EvidenceService | undefined;
  pluginHost?: PluginHost | undefined;
  deferStartup?: boolean | undefined;
}


function throwExecutionFailure(message: string, failure: AgentFailure | undefined): never {
  const error = new Error(message) as Error & { agentFailure?: AgentFailure };
  if (failure) error.agentFailure = failure;
  throw error;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
import { hashStable, stableJson, pruneRunCheckpointFiles, digestWorkspace, policyPermissionMode, applyDegradationBudget, dshApprovalMetadata, effectForActionClass, policyActionForTool, policyActionFromResolved, dshToolApprovalSummary, approvalArguments, errorCode, resolveToolAction, patchFileTargets, errorMessage, expectedOutputsForTask, isTerminalStatus, clipText, safeStringify, budgetDimensionLabel, formatBudgetValue, inheritPreviousOutput } from "./scheduler/helpers.ts";
import { loop as loop_loop, executorSettings as loop_executorSettings, scheduleAvailable as loop_scheduleAvailable, markExecutorUnavailable as loop_markExecutorUnavailable, waitForWake as loop_waitForWake, wake as loop_wake, assertCompleted as loop_assertCompleted, restoreResumeState as loop_restoreResumeState, readCheckpointBody as loop_readCheckpointBody, persistNativeCheckpoint as loop_persistNativeCheckpoint, workspaceDigestFor as loop_workspaceDigestFor, usageWithMetrics as loop_usageWithMetrics, startLeaseHeartbeat as loop_startLeaseHeartbeat, assertLease as loop_assertLease, releaseLease as loop_releaseLease, buildApproval as loop_buildApproval, githubNetworkAction as loop_githubNetworkAction, deliveryIssues as loop_deliveryIssues, failRun as loop_failRun, publishProgress as loop_publishProgress, settlePendingCleanups as loop_settlePendingCleanups, writeRunEvidence as loop_writeRunEvidence, agentModeEvidenceForRun as loop_agentModeEvidenceForRun, appendTeamOutcome as loop_appendTeamOutcome } from "./scheduler/loop.ts";
import { runTask as runTask_runTask } from "./scheduler/run-task.ts";
import { runAttempt as runAttempt_runAttempt, authorizeNativeTool as runAttempt_authorizeNativeTool, authorizeDshTool as runAttempt_authorizeDshTool } from "./scheduler/run-attempt.ts";
import { finishWaitingInput as runtimeEvents_finishWaitingInput, finishBudgetExhausted as runtimeEvents_finishBudgetExhausted, inferBudgetDimension as runtimeEvents_inferBudgetDimension, budgetLimitKey as runtimeEvents_budgetLimitKey, markRunFailed as runtimeEvents_markRunFailed, taskErrorFor as runtimeEvents_taskErrorFor, decideNextAction as runtimeEvents_decideNextAction, diagnoseFailure as runtimeEvents_diagnoseFailure, captureDshContextEvent as runtimeEvents_captureDshContextEvent, recordRunInput as runtimeEvents_recordRunInput, capture as runtimeEvents_capture, rememberTaskContextUsage as runtimeEvents_rememberTaskContextUsage, rememberBrowserSecrets as runtimeEvents_rememberBrowserSecrets, captureNativeEvent as runtimeEvents_captureNativeEvent, recordWatchdog as runtimeEvents_recordWatchdog, captureCodexItem as runtimeEvents_captureCodexItem, latestRun as runtimeEvents_latestRun, takeNextFollowUp as runtimeEvents_takeNextFollowUp, hasPendingFollowUp as runtimeEvents_hasPendingFollowUp, taskRoot as runtimeEvents_taskRoot, outDirForRun as runtimeEvents_outDirForRun, remainingBudget as runtimeEvents_remainingBudget, effectiveBudget as runtimeEvents_effectiveBudget, usageForRuns as runtimeEvents_usageForRuns, selectHandoffTarget as runtimeEvents_selectHandoffTarget, executorEnabledForTask as runtimeEvents_executorEnabledForTask, nextActionForCause as runtimeEvents_nextActionForCause, inheritedPackId as runtimeEvents_inheritedPackId, buildHandoffPrompt as runtimeEvents_buildHandoffPrompt, expandRefTool as runtimeEvents_expandRefTool, writeHandoffFile as runtimeEvents_writeHandoffFile, appendHandoffNotice as runtimeEvents_appendHandoffNotice, refreshProjectDossier as runtimeEvents_refreshProjectDossier, refreshTaskSummary as runtimeEvents_refreshTaskSummary } from "./scheduler/runtime-events.ts";
import type { SchedulerHost } from "./scheduler/host.ts";
import type { PluginHost } from "./plugin-host.ts";

import { enqueueGoalFollowUp as remaining_enqueueGoalFollowUp, enqueuePlanFollowUp as remaining_enqueuePlanFollowUp, takeTodoEdit as remaining_takeTodoEdit, acknowledgeInterruptedOperations as remaining_acknowledgeInterruptedOperations, closeCancelledBrowser as remaining_closeCancelledBrowser, resumeReference as remaining_resumeReference, resolvePauseWaiter as remaining_resolvePauseWaiter, cancelDelegationJobs as remaining_cancelDelegationJobs, requeueLegacyGates as remaining_requeueLegacyGates, buildRecoveryView as remaining_buildRecoveryView, decideRecovery as remaining_decideRecovery, recordRecoveryDecision as remaining_recordRecoveryDecision, reconcileTaskCleanup as remaining_reconcileTaskCleanup, autoResumeDecision as remaining_autoResumeDecision, recoverInterruptedTasks as remaining_recoverInterruptedTasks, resumeWaitingApprovalLeases as remaining_resumeWaitingApprovalLeases, inPlaceWorkspace as remaining_inPlaceWorkspace, recordInPlaceChanges as remaining_recordInPlaceChanges, finalizeDelegation as remaining_finalizeDelegation } from "./scheduler/remaining.ts";
export class HearthScheduler {
  private readonly service: HearthService;
  private readonly tenants: TenantRegistry | undefined;
  private readonly repoRoot: string;
  private readonly workspaceRoot: string;
  private readonly artifactBase: string;
  private readonly attachmentRoot: string | undefined;
  private readonly codexRunner: CodexRunner;
  private readonly nativeRunner: NativeRunner;
  private readonly deepseekRunner: DshRunner | undefined;
  readonly adapters: Readonly<Partial<Record<ExecutorId, ExecutorAdapter>>>;
  private readonly executorHealth: ExecutorHealthProvider;
  private readonly executorSettingsPath: string;
  private readonly staticExecutorSettings: ExecutorSettings | null;
  private readonly executorSettingsProvider: (() => ExecutorSettings) | null;
  private readonly modelSettingsPath: string;
  private readonly modelSettingsForExecutor: (executorId: ExecutorId) => ModelSettings | null;
  private readonly runBudget: RunBudget;
  private readonly approvals: ApprovalManager | undefined;
  readonly pricing: PricingRegistry | undefined;
  private readonly githubRun: CommandRunner | undefined;
  private readonly githubCacheRoot: string;
  private readonly sourceContentRoot: string;
  private readonly runtimePreparer: typeof prepareTaskRuntime;
  private readonly memory: MemoryService;
  private readonly context: ContextService;
  private readonly conversationContext: ConversationContextService | undefined;
  private readonly contextBroker: ContextBroker | undefined;
  private readonly library: LibraryService | undefined;
  private readonly libraryMcp: LibraryMcpLaunch | undefined;
  private readonly evidence: EvidenceService | undefined;
  readonly pluginHost: PluginHost | undefined;
  private readonly skills: SkillService | undefined;
  private readonly ontology: OntologyService;
  private readonly ontologyWriter: OntologyWriter;
  private readonly goals: GoalService | undefined;
  private readonly plans: PlanService | undefined;
  private readonly projector: ContextProjector;
  private readonly handoffs: HandoffService;
  private readonly summaryTasks = new Set<Promise<void>>();
  private readonly summaryControllers = new Map<string, AbortController>();
  private readonly leases: TaskLeaseService;
  private readonly delegations: DelegationService;
  private readonly backgroundTools: BackgroundToolService | undefined;
  private readonly webSearch: WebSearchService | undefined;
  private readonly mcpServers: McpServerService | undefined;
  private readonly browserService: BrowserService;
  private readonly browserSessions: BrowserSessionManager;
  private readonly browserEvidence: BrowserEvidenceStore;
  private readonly worktrees: TaskWorktreeService;
  private readonly operationLedger: SqliteOperationLedger;
  private readonly leaseHeartbeatMs: number;
  private readonly deferStartup: boolean;
  private readonly host: HostKernel | undefined;
  private readonly leaseHeartbeats = new Map<string, { epoch: number; timer: ReturnType<typeof setInterval> }>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly steering = new Map<string, string>();
  /** 用户编辑执行清单后，等待下一轮注入给模型的消息（一次性消费）。 */
  private readonly todoEdits = new Map<string, AgentMessage>();
  private readonly cancelled = new Set<string>();
  private readonly pauseRequested = new Set<string>();
  private readonly pauseWaiters = new Map<string, (result: TaskPauseResult) => void>();
  private readonly activeByExecutor = new Map<ExecutorId, Set<string>>();
  private readonly browserSecretsByRun = new Map<string, Set<string>>();
  private readonly runPromises = new Set<Promise<void>>();
  private unsubscribe: (() => void) | null = null;
  private loopPromise: Promise<void> | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private wakeResolver: (() => void) | null = null;
  private wakePending = false;
  private stopped = true;
  private lastWorkspaceDigest: { runId: string; at: number; digest: string } | null = null;
  private stopping = false;
  constructor(options: SchedulerOptions) {
    this.service = options.service;
    this.tenants = options.tenants;
    this.repoRoot = options.repoRoot ?? REPO_ROOT;
    this.workspaceRoot = options.workspaceRoot ?? WORKSPACE_DIR;
    this.artifactBase = options.artifactBase ?? REPO_ROOT;
    this.attachmentRoot = options.attachmentRoot;
    this.operationLedger = new SqliteOperationLedger(this.service.store);
    this.codexRunner = options.codexRunner ?? runCodex;
    this.nativeRunner = options.nativeRunner ?? runNativeTask;
    this.deepseekRunner = options.deepseekRunner;
    this.executorSettingsPath = options.executorSettingsPath ?? EXECUTOR_SETTINGS_PATH;
    this.staticExecutorSettings = options.executorSettings ?? null;
    this.executorSettingsProvider = options.executorSettingsProvider ?? null;
    const staticAdapters = createExecutorAdapters({
      codex: this.codexRunner,
      native: this.nativeRunner,
      ...(this.deepseekRunner ? { deepseek: this.deepseekRunner } : {}),
      settingsPath: this.executorSettingsPath
    });
    const pluginHost = options.pluginHost;
    this.adapters = pluginHost?.mode === "plugin"
      ? new Proxy({} as Readonly<Partial<Record<ExecutorId, ExecutorAdapter>>>, {
          get: (_target, property) => {
            if (typeof property !== "string") return undefined;
            const staticAdapter = (staticAdapters as Readonly<Record<string, ExecutorAdapter | undefined>>)[property];
            if (staticAdapter) {
              return new GenerationBoundExecutorAdapter(staticAdapter, (executorId, generationId) =>
                pluginHost.executorContribution(executorId, generationId)
              );
            }
            if (!pluginHost.hasExecutorContribution(property)) return undefined;
            return new PluginExecutorAdapter(property, (executorId, generationId) =>
              pluginHost.executorContribution(executorId, generationId)
            );
          }
        })
      : staticAdapters;
    this.executorHealth = options.executorHealth
      ?? ((executorId, settings) => readExecutorHealth(executorId, settings, this.executorSettingsPath));
    this.modelSettingsPath = options.modelSettingsPath ?? MODEL_SETTINGS_PATH;
    this.modelSettingsForExecutor = options.modelSettingsForExecutor
      ?? ((executorId) => executorId === "native"
        ? loadModelSettings(this.modelSettingsPath)
        : null);
    this.runBudget = options.runBudget ?? DEFAULT_RUN_BUDGET;
    this.approvals = options.approvals;
    this.pricing = options.pricing;
    this.githubRun = options.githubRun;
    this.githubCacheRoot = options.githubCacheRoot ?? GIT_CACHE_DIR;
    this.sourceContentRoot = options.sourceContentRoot ?? SOURCE_CONTENT_DIR;
    this.runtimePreparer = options.runtimePreparer ?? prepareTaskRuntime;
    this.memory = new MemoryService(this.service);
    this.context = options.context ?? new ContextService(this.service, options.contextBlobRoot ?? CONTEXT_BLOB_DIR);
    this.conversationContext = options.conversationContext;
    this.contextBroker = options.contextBroker;
    this.library = options.library;
    this.libraryMcp = options.libraryMcp;
    this.evidence = options.evidence;
    this.pluginHost = options.pluginHost;
    this.skills = options.skills;
    this.ontology = new OntologyService(this.service);
    this.ontologyWriter = options.ontologyWriter ?? new OntologyWriter(this.service, this.ontology);
    this.goals = options.goals;
    this.plans = options.plans;
    this.projector = new ContextProjector(this.service, this.context, options.contextBroker);
    this.handoffs = new HandoffService(this.service, this.context);
    this.service.setContextSink((message) => {
      if (this.context.settings().mode !== "off") this.context.recordChatMessage(message);
    });
    this.leases = options.leases ?? new TaskLeaseService(this.service);
    this.backgroundTools = options.backgroundTools;
    this.webSearch = options.webSearch;
    this.mcpServers = options.mcpServers;
    this.browserService = new BrowserService({ profileDir: BROWSER_PROFILE_DIR });
    this.browserSessions = new BrowserSessionManager(this.browserService, {
      statePath: BROWSER_STATE_PATH,
      extensionTokenPath: BROWSER_EXTENSION_TOKEN_PATH,
      extensionOutputDir: BROWSER_MCP_OUTPUT_DIR,
      secretBox: SecretBox.fromKeyFile(MASTER_KEY_PATH)
    });
    this.webSearch?.setBrowserFallback({
      search: async (query, maxResults, signal) => {
        if (signal?.aborted) throw new Error("搜索已取消");
        const ephemeralTaskId = `web-search-${randomUUID()}`;
        try {
          const { tab } = await this.browserSessions.activePage(ephemeralTaskId, { allowObservation: true });
          const url = new URL("https://www.bing.com/search");
          url.searchParams.set("q", query);
          await tab.page.goto(url.href, 45_000);
          if (signal?.aborted) throw new Error("搜索已取消");
          const raw = await tab.page.execute(`async (page) => {
            for (const frame of page.frames()) {
              const items = await frame.evaluate((limit) => {
                const nodes = Array.from(document.querySelectorAll('#b_results li.b_algo h2 a, .b_algo h2 a')) as HTMLAnchorElement[];
                return nodes.slice(0, limit).map((anchor) => {
                  const container = anchor.closest('li, .b_algo');
                  return {
                    title: (anchor.textContent || '').replace(/\\s+/g, ' ').trim(),
                    url: anchor.href,
                    snippet: (container?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 600)
                  };
                });
              }, ${Math.max(1, maxResults)}).catch(() => []);
              if (items.length > 0) return items;
            }
            return [];
          }`);
          return Array.isArray(raw)
            ? raw.flatMap((item) => {
                if (!item || typeof item !== "object") return [];
                const value = item as Record<string, unknown>;
                return typeof value.url === "string"
                  ? [{ title: String(value.title ?? ""), url: value.url, snippet: String(value.snippet ?? "") }]
                  : [];
              })
            : [];
        } finally {
          await this.browserSessions.close(ephemeralTaskId).catch(() => undefined);
        }
      }
    });
    this.browserEvidence = new BrowserEvidenceStore(BROWSER_EVIDENCE_DIR);
    this.worktrees = options.worktrees ?? new TaskWorktreeService(this.service.store, { workspaceRoot: this.workspaceRoot });
    this.delegations = options.delegations ?? new DelegationService({
      service: this.service
    });
    this.leaseHeartbeatMs = Math.max(50, options.leaseHeartbeatMs ?? DEFAULT_LEASE_HEARTBEAT_MS);
    this.deferStartup = options.deferStartup ?? false;
    this.host = options.host;
  }

  get running(): boolean {
    return !this.stopped;
  }

  /**
   * Browser services for generation-pinned domain tools.
   *
   * The scheduler owns these instances because takeover and evidence APIs share
   * them; the plugin host receives them once before its first generation build.
   */
  get browserToolSources(): { sessions: BrowserSessionManager; evidence: BrowserEvidenceStore } {
    return { sessions: this.browserSessions, evidence: this.browserEvidence };
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.stopping = false;
    this.wakePending = false;
    this.unsubscribe = this.service.bus.subscribe((event) => {
      if (event.type === "task.created" || event.type === "task.updated") this.wake();
      if (event.type === "task.updated" && event.taskId && isTerminalStatus(this.service.store.getTask(event.taskId)?.status)) {
        this.releaseLease(event.taskId);
      }
    });
    // Let the HTTP listener come up before the scheduler performs its first
    // full task scan. Large databases otherwise make /api/health miss the
    // desktop startup window even though the process is healthy.
    const boot = () => {
      this.startupTimer = null;
      if (this.stopped) return;
      this.host?.recovering();
      try {
        this.host?.advance("operations");
        this.host?.advance("runs");
        this.delegations.recoverOrphans();
        this.host?.advance("tasks");
        this.requeueLegacyGates();
        this.recoverInterruptedTasks();
        this.host?.advance("background");
        this.resumeWaitingApprovalLeases();
        this.host?.ready();
      } catch (error) {
        this.host?.fail(error);
        console.error("Hearth 恢复阶段失败：", error instanceof Error ? error.message : String(error));
        return;
      }
      this.loopPromise = this.loop();
    };
    if (this.deferStartup) {
      this.startupTimer = setTimeout(boot, 150);
    } else {
      boot();
    }
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.stopping = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    for (const controller of this.controllers.values()) controller.abort();
    for (const [taskId, heartbeat] of this.leaseHeartbeats) {
      clearInterval(heartbeat.timer);
      this.leases.release(taskId, heartbeat.epoch);
    }
    this.leaseHeartbeats.clear();
    this.wake();
    await this.loopPromise;
    await Promise.allSettled(Array.from(this.runPromises));
    for (const controller of this.summaryControllers.values()) controller.abort();
    await Promise.allSettled(Array.from(this.summaryTasks));
    await this.browserSessions.stop();
    await this.browserSessions.releaseAll();
    await this.browserService.close();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  kick(): void {
    this.wake();
  }

  async browserStatus(taskId: string): Promise<{
    running: boolean;
    backend: string | null;
    profileDir: string;
    pages: number;
    tabs: Array<{ id: string; url: string; title: string; active: boolean }>;
    controlState: string;
    controlEpoch: number;
    takeoverKind: BrowserTakeoverKind | null;
    takeoverReason: string | null;
    requiresFreshObservation: boolean;
    lastSnapshotDigest: string | null;
    lastObservedAt: string | null;
    unavailableReason: string | null;
    extension: { extensionId: string; installUrl: string; paired: boolean };
  }> {
    const status = await this.browserService.status();
    const session = this.browserSessions.describe(taskId);
    return {
      running: status.running,
      backend: session?.backend ?? status.backend,
      profileDir: status.profileDir,
      pages: session?.tabs.length ?? status.pages,
      tabs: session?.tabs ?? [],
      controlState: session?.controlState ?? "closed",
      controlEpoch: session?.controlEpoch ?? 0,
      takeoverKind: session?.takeoverKind ?? null,
      takeoverReason: session?.takeoverReason ?? null,
      requiresFreshObservation: session?.requiresFreshObservation ?? false,
      lastSnapshotDigest: session?.lastSnapshotDigest ?? null,
      lastObservedAt: session?.lastObservedAt ?? null,
      unavailableReason: session?.unavailableReason ?? null,
      extension: this.browserSessions.extensionStatus()
    };
  }
  async takeoverBrowser(taskId: string, kind: BrowserTakeoverKind = "other", reason = "用户主动接管浏览器"): Promise<{ session: ReturnType<BrowserSessionManager["describe"]>; task: TaskRecord }> {
    const task = this.service.requireTask(taskId);
    if (!this.browserSessions.has(taskId)) throw new Error("当前任务没有打开的浏览器");
    await this.browserSessions.session(taskId);
    if (task.status === "running") await this.pause(taskId);
    const session = this.browserSessions.beginUserTakeover(taskId, kind, reason);
    return { session, task: this.service.requireTask(taskId) };
  }

  async releaseBrowser(taskId: string): Promise<{ session: ReturnType<BrowserSessionManager["describe"]>; task: TaskRecord; snapshot: { digest: string; content: string; url: string } | null }> {
    const released = await this.browserSessions.releaseToAgent(taskId);
    let task = this.service.requireTask(taskId);
    const instruction = "用户已完成浏览器接管。页面、标签页、登录状态或前端状态可能已经变化，请先调用 browser_read 重新观察当前页面，再继续执行原任务。";
    if (task.status === "paused") {
      const queued = this.service.store.listTaskFollowUps(taskId, "queued");
      if (!queued.some((item) => item.content === instruction)) this.service.createTaskFollowUp(taskId, instruction, "queue");
      const reference = this.resumeReference(task);
      if (reference) task = this.resumePaused(taskId, reference);
    } else if (task.status === "waiting_input" || task.status === "recoverable" || task.status === "failed") {
      const queued = this.service.store.listTaskFollowUps(taskId, "queued");
      if (!queued.some((item) => item.content === instruction)) this.addFollowUp(taskId, instruction, "queue");
      task = this.service.requireTask(taskId);
    }
    return { session: this.browserSessions.describe(taskId), task, snapshot: released.snapshot };
  }

  async connectBrowser(taskId: string, token?: string, profileDirName?: string): Promise<ReturnType<BrowserSessionManager["describe"]>> {
    const task = this.service.requireTask(taskId);
    if (task.status === "running") await this.pause(taskId);
    return this.browserSessions.connectExtensionToken(taskId, token, profileDirName);
  }

  async closeBrowser(taskId: string): Promise<void> {
    const task = this.service.requireTask(taskId);
    if (task.status === "running") await this.pause(taskId);
    await this.browserSessions.release(taskId);
  }

  browserEvidencePath(taskId: string, name: string): string | null {
    return this.browserEvidence.filePath(taskId, name);
  }

  async browserScreenshot(taskId: string): Promise<Buffer | null> {
    const tab = this.browserSessions.activeTab(taskId);
    if (!tab) return null;
    try {
      const screenshot = await tab.page.screenshot({ fullPage: false });
      return Buffer.isBuffer(screenshot) ? screenshot : null;
    } catch {
      return null;
    }
  }

  browserEvidenceList(taskId: string) {
    return this.browserEvidence.list(taskId);
  }

  requeueGoalTask(taskId: string, prompt: string, options: { allowCompleted?: boolean } = {}): TaskRecord {
    const task = this.service.requireTask(taskId);
    const text = prompt.trim();
    if (!text) throw new Error("目标轮次提示不能为空");
    if (text.length > 20_000) throw new Error("目标轮次提示不能超过 20000 个字符");
    if (task.status === "cancelled") throw new Error("任务已取消，不能继续目标");
    if (task.status === "running" || task.status === "queued") return task;
    if (task.status === "waiting_approval" || task.status === "waiting_input" || task.status === "paused" || task.status === "waiting_budget") {
      throw new Error(`任务当前状态为 ${task.status}，需要先处理当前等待项`);
    }
    if (task.status === "completed" && !options.allowCompleted) {
      throw new Error("任务已经完成，不能直接开启新目标轮次");
    }
    this.enqueueGoalFollowUp(taskId, text);
    const updated = this.service.updateTask(taskId, {
      status: "queued",
      nextAction: "目标模式：准备开始下一轮",
      error: null,
      pendingInput: null
    }, task.currentRunId ?? undefined);
    this.wake();
    return updated;
  }

  async replanGoalTask(
    taskId: string,
    prompt: string,
    beforeWake?: (task: TaskRecord) => void
  ): Promise<TaskRecord> {
    let task = this.service.requireTask(taskId);
    if (task.status === "cancelled") throw new Error("任务已取消，不能重新规划目标");
    if (task.status === "running") {
      const paused = await this.pause(taskId);
      task = paused.task;
    }
    if (task.status === "waiting_approval") {
      this.approvals?.expireForTask(taskId);
    }
    this.cancelled.delete(taskId);
    this.steering.delete(taskId);
    // Persist the replanned contract after the old run settles and before the
    // scheduler can start the next round.
    beforeWake?.(task);
    this.enqueueGoalFollowUp(taskId, prompt);
    task = this.service.updateTask(taskId, {
      status: "queued",
      currentRunId: task.currentRunId,
      nextAction: "目标重新规划中，准备开始新一轮",
      error: null,
      pendingInput: null
    }, task.currentRunId ?? undefined);
    this.wake();
    return task;
  }

  private enqueueGoalFollowUp(...args: any[]): any {
    return (remaining_enqueueGoalFollowUp as any)(this, ...args);
  }

  requeuePlanTask(taskId: string, prompt: string, options: { allowCompleted?: boolean } = {}): TaskRecord {
    const task = this.service.requireTask(taskId);
    const text = prompt.trim();
    if (!text) throw new Error("计划补充不能为空");
    if (task.status === "cancelled") throw new Error("任务已取消，不能继续计划");
    this.enqueuePlanFollowUp(taskId, text);
    if (task.status === "running" || task.status === "queued") {
      this.wake();
      return task;
    }
    if (task.status === "completed" && !options.allowCompleted) {
      throw new Error("任务已经完成，不能直接继续计划");
    }
    const updated = this.service.updateTask(taskId, {
      status: "queued",
      nextAction: "计划模式：准备继续规划",
      error: null,
      pendingInput: null
    }, task.currentRunId ?? undefined);
    this.wake();
    return updated;
  }

  private enqueuePlanFollowUp(...args: any[]): any {
    return (remaining_enqueuePlanFollowUp as any)(this, ...args);
  }

  addFollowUp(taskId: string, content: string, mode: "queue" | "steer"): TaskFollowUpRecord {
    const task = this.service.requireTask(taskId);
    const text = content.trim();
    if (!text) throw new Error("补充内容不能为空");
    if (text.length > 20_000) throw new Error("补充内容不能超过 20000 个字符");
    if (task.status === "completed" || task.status === "cancelled") {
      throw new Error("任务已经结束，不能再追加指令");
    }
    if (task.mode === "build" && task.planId && (task.status === "failed" || task.status === "recoverable")) {
      throw new Error("该计划执行任务已经失败，请使用计划栏的重试操作重新执行");
    }
    if (mode === "steer") {
      if (task.status !== "running" || !this.controllers.has(taskId)) {
        throw new Error("只有正在运行的任务可以中止当前轮并立即补充");
      }
      if (this.service.store.listTaskFollowUps(taskId, "steering").length > 0) {
        throw new Error("已有一条补充信息正在应用中");
      }
      const followUp = this.service.createTaskFollowUp(taskId, text, "steer");
      this.steering.set(taskId, followUp.id);
      this.service.updateTask(taskId, {
        nextAction: "正在中止当前轮，准备应用补充信息"
      }, task.currentRunId ?? undefined);
      this.controllers.get(taskId)?.abort();
      return followUp;
    }
    if (this.service.store.listHandoffs(taskId).some((handoff) => handoff.status === "pending_user")
      && task.status !== "running" && task.status !== "queued") {
      throw new Error("有等待确认的接管，请先确认接管或取消任务");
    }
    const followUp = this.service.createTaskFollowUp(taskId, text, "queue");
    if (task.status === "waiting_input" || task.status === "recoverable" || task.status === "failed") {
      this.service.updateTask(taskId, {
        status: "queued", nextAction: "收到补充信息，等待继续", error: null
      }, task.currentRunId ?? undefined);
      this.wake();
    }
    return followUp;
  }

  /**
   * 计划确认暂停后直接继续：用户没有补充信息也要能推进。写入一条明确的
   * 确认消息作为下一轮输入，并从 plan 检查点恢复；不经过 ask_user 的问答路径。
   */
  confirmWaitingInput(taskId: string, note?: string): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (task.status !== "waiting_input") {
      throw new Error(`当前状态不能确认继续：${task.status}`);
    }
    if (task.waitingKind !== "plan_approval") {
      throw new Error("这次暂停需要你补充具体信息后才能继续");
    }
    const text = note?.trim()
      ? `用户已确认计划并补充：\n${note.trim()}`
      : "用户已确认计划，请按当前计划开始执行，不要重新规划或再次等待确认。";
    if (text.length > 20_000) throw new Error("补充内容不能超过 20000 个字符");
    this.steering.delete(taskId);
    this.service.createTaskFollowUp(taskId, text, "queue");
    this.service.updateTask(taskId, {
      status: "queued", nextAction: "计划已确认，准备继续执行", error: null, pendingInput: null
    }, task.currentRunId ?? undefined);
    this.wake();
    return this.service.requireTask(taskId);
  }

  /**
   * 用户在前端编辑执行清单：立即投影成 task.progress 让 UI 同步，并把
   * 结构化指令交给 steering，下一轮由模型调用 todo_write 落到权威 state。
   */
  applyTodoEdits(
    taskId: string,
    todos: Array<{ id: string; content: string; status: string }>
  ): { todos: Array<{ id: string; content: string; status: string }> } {
    const task = this.service.requireTask(taskId);
    if (task.status === "completed" || task.status === "cancelled" || task.status === "failed") {
      throw new Error("任务已经结束，不能再修改清单");
    }
    const ids = new Set(todos.map((todo) => todo.id));
    if (ids.size !== todos.length) throw new Error("步骤 id 不能重复");
    if (todos.filter((todo) => todo.status === "in_progress").length > 1) {
      throw new Error("只能有一个进行中的步骤");
    }
    const next = todos.map((todo) => ({ id: todo.id, content: todo.content.trim(), status: todo.status }));
    const lines = next.map((todo, index) => `${index + 1}. [${todo.status}] ${todo.content}`).join("\n");
    this.todoEdits.set(taskId, {
      role: "user",
      content: [
        "<user_edited_plan>",
        "用户已经手动修改了执行清单。这是最新的权威清单，请立即调用 todo_write 用下面的完整清单整体替换当前 todos（保持 id、content、status 一致），不要丢弃或重新规划用户新增/删除的步骤。",
        lines,
        "</user_edited_plan>"
      ].join("\n")
    });
    this.publishProgress(
      taskId,
      task.currentRunId ?? "",
      "todos",
      "清单已被用户更新",
      { todos: next }
    );
    this.wake();
    return { todos: next };
  }

  /** 取走一次性的清单编辑指令，避免重复注入。 */
  private takeTodoEdit(...args: any[]): any {
    return (remaining_takeTodoEdit as any)(this, ...args);
  }

  updateFollowUp(taskId: string, followUpId: string, content: string): TaskFollowUpRecord {
    const followUp = this.service.store.getTaskFollowUp(followUpId);
    if (!followUp || followUp.taskId !== taskId) throw new Error("补充信息不存在");
    if (followUp.status !== "queued") throw new Error("只有排队中的补充信息可以编辑");
    const text = content.trim();
    if (!text) throw new Error("补充内容不能为空");
    if (text.length > 20_000) throw new Error("补充内容不能超过 20000 个字符");
    return this.service.updateTaskFollowUp(followUpId, { content: text });
  }

  cancelFollowUp(taskId: string, followUpId: string): TaskFollowUpRecord {
    const followUp = this.service.store.getTaskFollowUp(followUpId);
    if (!followUp || followUp.taskId !== taskId) throw new Error("补充信息不存在");
    if (followUp.status !== "queued") throw new Error("只有排队中的补充信息可以删除");
    return this.service.updateTaskFollowUp(followUpId, { status: "cancelled" });
  }

  resumeFollowUp(taskId: string): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (!["waiting_input", "recoverable", "failed"].includes(task.status)) return task;
    if (this.service.store.listTaskFollowUps(taskId, "queued").length === 0) return task;
    if (this.service.store.listHandoffs(taskId).some((handoff) => handoff.status === "pending_user")) {
      throw new Error("有等待确认的接管，请先确认接管或取消任务");
    }
    const updated = this.service.updateTask(taskId, {
      status: "queued", nextAction: "收到补充信息，等待继续", error: null
    }, task.currentRunId ?? undefined);
    this.wake();
    return updated;
  }

  get contextService(): ContextService {
    return this.context;
  }

  confirmHandoff(taskId: string, executorId: ExecutorId): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (task.status !== "waiting_input") throw new Error(`当前状态不能确认接管：${task.status}`);
    const handoff = [...this.service.store.listHandoffs(taskId)].reverse().find((item) => item.status === "pending_user");
    if (!handoff) throw new Error("没有等待确认的接管");
    if (handoff.toExecutor !== executorId) throw new Error(`当前等待确认的目标执行器是 ${handoff.toExecutor}`);
    const settings = this.executorSettings();
    const health = this.executorHealth(executorId, settings);
    if (!health.canRun) throw new Error(`目标执行器当前不可用：${health.issues.join("；") || "未检测到可用配置"}`);
    if (!this.executorEnabledForTask(task, executorId)) throw new Error("当前对话已关闭该执行器");
    const adapter = this.adapters[executorId];
    if (!adapter) throw new Error("执行器插件未提供运行适配器：" + executorId);
    const adapterCheck = adapter.canRun({
      task,
      prepared: null,
      settings: this.context.settings(),
      executorSettings: settings,
      modelSettings: this.modelSettingsForExecutor(executorId)
    });
    if (!adapterCheck.ok) throw new Error(adapterCheck.reason ?? "目标执行器不能执行这个任务");
    this.context.updateHandoff(handoff.id, { status: "prepared" });
    const updated = this.service.updateTask(taskId, {
      executorId, status: "queued", nextAction: `${executorId} 等待接管`, error: null
    }, task.currentRunId ?? undefined);
    this.wake();
    return updated;
  }

  async pause(taskId: string): Promise<TaskPauseResult> {
    const task = this.service.requireTask(taskId);
    if (task.status === "paused") {
      return { task, resume: this.resumeReference(task) };
    }
    if (task.status !== "running") {
      throw new Error(`当前状态不能暂停：${task.status}`);
    }
    if (this.pauseRequested.has(taskId)) {
      throw new Error("任务正在暂停，请稍候");
    }
    const controller = this.controllers.get(taskId);
    if (!controller) throw new Error("当前运行没有可中断的执行器");

    this.pauseRequested.add(taskId);
    this.service.updateTask(taskId, {
      nextAction: "正在保存检查点并暂停"
    }, task.currentRunId ?? undefined);
    const result = new Promise<TaskPauseResult>((resolve) => {
      this.pauseWaiters.set(taskId, resolve);
    });
    controller.abort();
    return result;
  }

  resumePaused(taskId: string, reference: TaskResumeReference, options: ResumeOptions = {}): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (task.status !== "paused" && task.status !== "recoverable" && task.status !== "failed") {
      throw new Error(`当前状态不能继续：${task.status}`);
    }
    if (reference.taskId !== taskId || reference.runId !== task.currentRunId) {
      throw new Error("恢复令牌与当前任务不匹配");
    }
    const checkpoint = this.service.store.latestRunCheckpoint(reference.runId);
    if (
      !checkpoint ||
      checkpoint.seq !== reference.checkpointSeq ||
      checkpoint.kind !== reference.checkpointKind ||
      checkpoint.kind === "final"
    ) {
      throw new Error("恢复检查点已失效，请重新检查任务状态");
    }
    const permissionsDigest = task.permissions ? hashStable(task.permissions) : null;
    if (
      checkpoint.proof?.permissionsDigest &&
      permissionsDigest &&
      checkpoint.proof.permissionsDigest !== permissionsDigest
    ) {
      throw new Error("任务权限已变化，不能从旧检查点自动继续");
    }
    const unresolvedEffects = this.service.store.listEffects(taskId)
      .filter((effect) => ["prepared", "admitted", "executing", "uncertain"].includes(effect.status));
    if (unresolvedEffects.length > 0) {
      throw new RecoveryReconcileRequiredError([
        {
          code: "EFFECT_UNRESOLVED",
          message: `存在结果不确定的外部动作（${unresolvedEffects.length} 个），请先在审批/对账中确认`,
          severity: "blocking"
        }
      ]);
    }
    const run = this.service.store.getRun(reference.runId);
    if (!run) throw new Error("上一轮运行记录已不存在");
    const decision = this.decideRecovery(task, run);
    if (decision.kind === "manual") {
      throw new RecoveryReconcileRequiredError(decision.reasons);
    }
    if (decision.kind === "reconcile" && !options.acknowledge) {
      throw new RecoveryReconcileRequiredError(decision.reasons);
    }
    if (options.acknowledge) {
      // The user has looked at the workspace and explicitly takes over the
      // recovery decision. Record it on the ledger instead of silently
      // replaying a possibly executed command.
      this.acknowledgeInterruptedOperations(taskId, reference.runId, options.note ?? "");
    }
    const updated = this.service.updateTask(taskId, {
      status: "queued",
      nextAction: "准备从最近检查点继续",
      error: null
    }, task.currentRunId ?? undefined);
    this.wake();
    return updated;
  }

  private acknowledgeInterruptedOperations(...args: any[]): any {
    return (remaining_acknowledgeInterruptedOperations as any)(this, ...args);
  }

  cancel(taskId: string): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (task.status === "completed") return task;
    if (task.status === "cancelled") {
      this.controllers.get(taskId)?.abort();
      this.closeCancelledBrowser(taskId);
      this.releaseLease(taskId);
      this.goals?.onTaskCancelled(task);
      return task;
    }
    this.cancelled.add(taskId);
    this.pauseRequested.delete(taskId);
    this.controllers.get(taskId)?.abort();
    this.cancelDelegationJobs(taskId);
    this.steering.delete(taskId);
    for (const followUp of this.service.store.listTaskFollowUps(taskId)) {
      if (followUp.status === "queued" || followUp.status === "steering") {
        this.service.updateTaskFollowUp(followUp.id, { status: "cancelled", error: "任务已取消" });
      }
    }
    this.controllers.get(taskId)?.abort();
    this.approvals?.expireForTask(taskId);
    const cancelledTask = this.service.updateTask(taskId, {
      status: "cancelled",
      currentRunId: task.currentRunId,
      nextAction: null,
      error: null
    }, task.currentRunId ?? undefined);
    this.resolvePauseWaiter(taskId, { task: cancelledTask, resume: null });
    this.closeCancelledBrowser(taskId);
    if (task.currentRunId) this.writeRunEvidence(taskId, task.currentRunId);
    this.goals?.onTaskCancelled(task);
    this.releaseLease(taskId);
    return this.service.requireTask(taskId);
  }

  private closeCancelledBrowser(...args: any[]): any {
    return (remaining_closeCancelledBrowser as any)(this, ...args);
  }

  private resumeReference(...args: any[]): any {
    return (remaining_resumeReference as any)(this, ...args);
  }

  private resolvePauseWaiter(...args: any[]): any {
    return (remaining_resolvePauseWaiter as any)(this, ...args);
  }

  private cancelDelegationJobs(...args: any[]): any {
    return (remaining_cancelDelegationJobs as any)(this, ...args);
  }

  retry(taskId: string, input?: string): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (this.service.store.listHandoffs(taskId).some((handoff) => handoff.status === "pending_user")) {
      throw new Error("有等待确认的接管，请先确认接管或取消任务");
    }
    if (task.status !== "recoverable" && task.status !== "failed" && task.status !== "waiting_input") {
      throw new Error(`当前状态不能重试：${task.status}`);
    }
    const pendingInput = input?.trim() ?? "";
    const updated = this.service.updateTask(taskId, {
      status: "queued",
      nextAction: "等待执行",
      error: null,
      ...(pendingInput ? { pendingInput } : {})
    }, task.currentRunId ?? undefined);
    this.wake();
    return updated;
  }

  private requeueLegacyGates(...args: any[]): any {
    return (remaining_requeueLegacyGates as any)(this, ...args);
  }

  extendBudget(taskId: string, executionMode?: "standard" | "deep"): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (task.status !== "waiting_budget") {
      throw new Error(`当前状态不能扩展预算：${task.status}`);
    }
    const current = this.effectiveBudget(task);
    const order = { quick: 0, standard: 1, deep: 2 };
    if (executionMode && order[executionMode] <= order[task.executionMode ?? "standard"]) throw new Error("请选择更高的执行模式");
    const target = executionMode ? EXECUTION_PROFILES[executionMode].budget : null;
    const widen = (value: number | undefined, targetValue: number | undefined): number | undefined => {
      if (target) return targetValue === undefined ? value : Math.max(value ?? 0, targetValue);
      return value === undefined ? undefined : value * 2;
    };
    const budgetOverride: RunBudget = {
      maxTurns: widen(current.maxTurns, target?.maxTurns),
      maxToolCalls: widen(current.maxToolCalls, target?.maxToolCalls),
      maxTokens: widen(current.maxTokens, target?.maxTokens),
      maxDurationMs: widen(current.maxDurationMs, target?.maxDurationMs)
    };
    const used = this.usageForRuns(this.service.store.listRuns(taskId));
    if (executionMode && (
      (budgetOverride.maxTokens !== undefined && used.tokens >= budgetOverride.maxTokens) ||
      (budgetOverride.maxTurns !== undefined && used.turns >= budgetOverride.maxTurns) ||
      (budgetOverride.maxToolCalls !== undefined && used.toolCalls >= budgetOverride.maxToolCalls) ||
      (budgetOverride.maxDurationMs !== undefined && used.durationMs >= budgetOverride.maxDurationMs)
    )) throw new Error("目标模式额度已耗尽，请使用预算翻倍继续");
    const updated = this.service.updateTask(taskId, {
      ...(executionMode ? { executionMode } : {}),
      budgetOverride,
      status: "queued",
      nextAction: executionMode ? `已升级为${EXECUTION_PROFILES[executionMode].label}模式，准备继续` : "预算已扩展一倍（模式不变），准备从检查点继续",
      error: null
    }, task.currentRunId ?? undefined);
    const event = this.service.store.appendEvent({
      type: "task.budget.extended",
      taskId,
      runId: task.currentRunId ?? null,
      payload: { budgetOverride, previousBudget: current, executionMode: executionMode ?? task.executionMode, at: new Date().toISOString() }
    });
    this.service.bus.publish(event);
    this.wake();
    return updated;
  }

  private buildRecoveryView(...args: any[]): any {
    return (remaining_buildRecoveryView as any)(this, ...args);
  }

  private decideRecovery(...args: any[]): any {
    return (remaining_decideRecovery as any)(this, ...args);
  }

  /** Read-only diagnosis for the task page: why a failed run cannot continue yet. */
  recoveryStatus(taskId: string): RecoveryStatusView | null {
    const task = this.service.store.getTask(taskId);
    if (!task || !task.currentRunId) return null;
    if (!["paused", "recoverable", "failed", "running"].includes(task.status)) return null;
    const run = this.service.store.getRun(task.currentRunId);
    if (!run) return null;
    const checkpoint = this.service.store.latestRunCheckpoint(run.id);
    const decision = this.decideRecovery(task, run);
    return {
      kind: decision.kind,
      autoResume: decision.autoResume,
      reasons: decision.reasons,
      runId: run.id,
      checkpointSeq: checkpoint?.seq ?? null
    };
  }

  private recordRecoveryDecision(...args: any[]): any {
    return (remaining_recordRecoveryDecision as any)(this, ...args);
  }

  /**
   * Mark pending physical resources as confirmed when they are provably gone.
   * Never kills a live background job here: a dev server may intentionally
   * outlive the attempt that started it.
   */
  private reconcileTaskCleanup(...args: any[]): any {
    return (remaining_reconcileTaskCleanup as any)(this, ...args);
  }

  private autoResumeDecision(...args: any[]): any {
    return (remaining_autoResumeDecision as any)(this, ...args);
  }

  private recoverInterruptedTasks(...args: any[]): any {
    return (remaining_recoverInterruptedTasks as any)(this, ...args);
  }

  private resumeWaitingApprovalLeases(...args: any[]): any {
    return (remaining_resumeWaitingApprovalLeases as any)(this, ...args);
  }

  private async loop(...args: any[]): Promise<any> {
    return (loop_loop as any)(this, ...args);
  }

  private executorSettings(...args: any[]): any {
    return (loop_executorSettings as any)(this, ...args);
  }

  private scheduleAvailable(...args: any[]): any {
    return (loop_scheduleAvailable as any)(this, ...args);
  }

  private markExecutorUnavailable(...args: any[]): any {
    return (loop_markExecutorUnavailable as any)(this, ...args);
  }

  private async waitForWake(...args: any[]): Promise<any> {
    return (loop_waitForWake as any)(this, ...args);
  }

  private wake(...args: any[]): any {
    return (loop_wake as any)(this, ...args);
  }

  private assertCompleted(...args: any[]): any {
    return (loop_assertCompleted as any)(this, ...args);
  }

  private restoreResumeState(...args: any[]): any {
    return (loop_restoreResumeState as any)(this, ...args);
  }

  private readCheckpointBody(...args: any[]): any {
    return (loop_readCheckpointBody as any)(this, ...args);
  }

  private persistNativeCheckpoint(...args: any[]): any {
    return (loop_persistNativeCheckpoint as any)(this, ...args);
  }

  private workspaceDigestFor(...args: any[]): any {
    return (loop_workspaceDigestFor as any)(this, ...args);
  }

  private usageWithMetrics(...args: any[]): any {
    return (loop_usageWithMetrics as any)(this, ...args);
  }

  private startLeaseHeartbeat(...args: any[]): any {
    return (loop_startLeaseHeartbeat as any)(this, ...args);
  }

  private assertLease(...args: any[]): any {
    return (loop_assertLease as any)(this, ...args);
  }

  private releaseLease(...args: any[]): any {
    return (loop_releaseLease as any)(this, ...args);
  }

  private async deliveryIssues(...args: any[]): Promise<any> {
    return (loop_deliveryIssues as any)(this, ...args);
  }

  async buildApproval(...args: any[]): Promise<any> {
    return (loop_buildApproval as any)(this, ...args);
  }

  githubNetworkAction(...args: any[]): any {
    return (loop_githubNetworkAction as any)(this, ...args);
  }

  private async failRun(...args: any[]): Promise<any> {
    return (loop_failRun as any)(this, ...args);
  }

  private publishProgress(...args: any[]): any {
    return (loop_publishProgress as any)(this, ...args);
  }

  private settlePendingCleanups(...args: any[]): any {
    return (loop_settlePendingCleanups as any)(this, ...args);
  }

  private writeRunEvidence(...args: any[]): any {
    return (loop_writeRunEvidence as any)(this, ...args);
  }

  private agentModeEvidenceForRun(...args: any[]): any {
    return (loop_agentModeEvidenceForRun as any)(this, ...args);
  }

  private appendTeamOutcome(...args: any[]): any {
    return (loop_appendTeamOutcome as any)(this, ...args);
  }
  private async runTask(...args: any[]): Promise<any> {
    return (runTask_runTask as any)(this, ...args);
  }
  private inPlaceWorkspace(...args: any[]): any {
    return (remaining_inPlaceWorkspace as any)(this, ...args);
  }

  private recordInPlaceChanges(...args: any[]): any {
    return (remaining_recordInPlaceChanges as any)(this, ...args);
  }

  private finalizeDelegation(...args: any[]): any {
    return (remaining_finalizeDelegation as any)(this, ...args);
  }

  private async runAttempt(...args: any[]): Promise<any> {
    return (runAttempt_runAttempt as any)(this, ...args);
  }

  private async authorizeNativeTool(...args: any[]): Promise<any> {
    return (runAttempt_authorizeNativeTool as any)(this, ...args);
  }

  private async authorizeDshTool(...args: any[]): Promise<any> {
    return (runAttempt_authorizeDshTool as any)(this, ...args);
  }

  private finishWaitingInput(...args: any[]): any {
    return (runtimeEvents_finishWaitingInput as any)(this, ...args);
  }

  private finishBudgetExhausted(...args: any[]): any {
    return (runtimeEvents_finishBudgetExhausted as any)(this, ...args);
  }

  private inferBudgetDimension(...args: any[]): any {
    return (runtimeEvents_inferBudgetDimension as any)(this, ...args);
  }

  private budgetLimitKey(...args: any[]): any {
    return (runtimeEvents_budgetLimitKey as any)(this, ...args);
  }

  private markRunFailed(...args: any[]): any {
    return (runtimeEvents_markRunFailed as any)(this, ...args);
  }

  private taskErrorFor(...args: any[]): any {
    return (runtimeEvents_taskErrorFor as any)(this, ...args);
  }

  private decideNextAction(...args: any[]): any {
    return (runtimeEvents_decideNextAction as any)(this, ...args);
  }

  private async diagnoseFailure(...args: any[]): Promise<any> {
    return (runtimeEvents_diagnoseFailure as any)(this, ...args);
  }

  private captureDshContextEvent(...args: any[]): any {
    return (runtimeEvents_captureDshContextEvent as any)(this, ...args);
  }

  private recordRunInput(...args: any[]): any {
    return (runtimeEvents_recordRunInput as any)(this, ...args);
  }

  private capture(...args: any[]): any {
    return (runtimeEvents_capture as any)(this, ...args);
  }

  private rememberTaskContextUsage(...args: any[]): any {
    return (runtimeEvents_rememberTaskContextUsage as any)(this, ...args);
  }

  private rememberBrowserSecrets(...args: any[]): any {
    return (runtimeEvents_rememberBrowserSecrets as any)(this, ...args);
  }

  private captureNativeEvent(...args: any[]): any {
    return (runtimeEvents_captureNativeEvent as any)(this, ...args);
  }

  private recordWatchdog(...args: any[]): any {
    return (runtimeEvents_recordWatchdog as any)(this, ...args);
  }

  private captureCodexItem(...args: any[]): any {
    return (runtimeEvents_captureCodexItem as any)(this, ...args);
  }

  private latestRun(...args: any[]): any {
    return (runtimeEvents_latestRun as any)(this, ...args);
  }

  private takeNextFollowUp(...args: any[]): any {
    return (runtimeEvents_takeNextFollowUp as any)(this, ...args);
  }

  private hasPendingFollowUp(...args: any[]): any {
    return (runtimeEvents_hasPendingFollowUp as any)(this, ...args);
  }

  private taskRoot(...args: any[]): any {
    return (runtimeEvents_taskRoot as any)(this, ...args);
  }

  private outDirForRun(...args: any[]): any {
    return (runtimeEvents_outDirForRun as any)(this, ...args);
  }

  private remainingBudget(...args: any[]): any {
    return (runtimeEvents_remainingBudget as any)(this, ...args);
  }

  private effectiveBudget(...args: any[]): any {
    return (runtimeEvents_effectiveBudget as any)(this, ...args);
  }

  private usageForRuns(...args: any[]): any {
    return (runtimeEvents_usageForRuns as any)(this, ...args);
  }

  private selectHandoffTarget(...args: any[]): any {
    return (runtimeEvents_selectHandoffTarget as any)(this, ...args);
  }

  private executorEnabledForTask(...args: any[]): any {
    return (runtimeEvents_executorEnabledForTask as any)(this, ...args);
  }

  private nextActionForCause(...args: any[]): any {
    return (runtimeEvents_nextActionForCause as any)(this, ...args);
  }

  private inheritedPackId(...args: any[]): any {
    return (runtimeEvents_inheritedPackId as any)(this, ...args);
  }

  private buildHandoffPrompt(...args: any[]): any {
    return (runtimeEvents_buildHandoffPrompt as any)(this, ...args);
  }

  private expandRefTool(...args: any[]): any {
    return (runtimeEvents_expandRefTool as any)(this, ...args);
  }

  private writeHandoffFile(...args: any[]): any {
    return (runtimeEvents_writeHandoffFile as any)(this, ...args);
  }

  private appendHandoffNotice(...args: any[]): any {
    return (runtimeEvents_appendHandoffNotice as any)(this, ...args);
  }

  private refreshProjectDossier(...args: any[]): any {
    return (runtimeEvents_refreshProjectDossier as any)(this, ...args);
  }

  private refreshTaskSummary(...args: any[]): any {
    return (runtimeEvents_refreshTaskSummary as any)(this, ...args);
  }
}
export * from "./scheduler/helpers.ts";
