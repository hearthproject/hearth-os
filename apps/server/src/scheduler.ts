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
import { SandboxService } from "./sandbox.ts";
import { toolApprovalSummary } from "./tool-policy.ts";
import { classifyTool } from "./action-policy.ts";
import { createMcpTools, parseMcpToolName } from "./mcp-tools.ts";
import type { McpServerService } from "./mcp-servers.ts";
import { DEFAULT_RUN_BUDGET, nativePermissionsFor, runNativeTask } from "./native-executor.ts";
import type { EvidenceService } from "./evidence/service.ts";
import type { EffectLevel, PolicyAction } from "./evidence/policy.ts";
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
import { buildDeliveryRepairPrompt, buildTaskPrompt, prepareWorkspace, UnsupportedInputError, type PreparedWorkspace, type TaskApprovalKind } from "./workspace.ts";
import { wantsDirectFileRead, wantsPublicWebResearch, wantsScreenshot } from "./task-intent.ts";
import type { WebSearchService } from "./web-search.ts";
import type { SkillService } from "./skills/service.ts";
import { createSkillTools } from "./skill-tools.ts";
import { SqliteOperationLedger } from "./sqlite-operation-ledger.ts";
import { TaskWorktreeService } from "./worktrees.ts";
import { getBackgroundTaskRegistry } from "./background-tasks.ts";
import { evaluateRunRecovery, runChainFor, stableDigest, type RecoveryDecision, type RecoveryReason, type RecoveryView } from "./run-recovery.ts";

import { createExecutorAdapters, type CodexContextItem, type CodexRunner, type DshRunner, type ExecutionOutcome, type ExecutorAdapter, type ExecutorAttemptContext, type NativeRunner } from "./executor-adapter.ts";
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
  sandbox?: SandboxService | undefined;
  contextBroker?: ContextBroker | undefined;
  library?: LibraryService | undefined;
  libraryMcp?: LibraryMcpLaunch | undefined;
  skills?: SkillService | undefined;
  ontologyWriter?: OntologyWriter | undefined;
  goals?: GoalService | undefined;
  plans?: PlanService | undefined;
  /** Evidence plane; absent disables cassette recording and manifests. */
  evidence?: EvidenceService | undefined;
  deferStartup?: boolean | undefined;
}

function approvalKindForTask(task: TaskRecord): TaskApprovalKind | null {
  const outputs = task.expectedOutputs ?? [];
  if (outputs.includes("pr-preview.json")) return "github.publish-pr";
  if (outputs.includes("pr-review.md")) return "github.comment";
  return null;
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
  private readonly adapters: Record<ExecutorId, ExecutorAdapter>;
  private readonly executorHealth: ExecutorHealthProvider;
  private readonly executorSettingsPath: string;
  private readonly staticExecutorSettings: ExecutorSettings | null;
  private readonly executorSettingsProvider: (() => ExecutorSettings) | null;
  private readonly modelSettingsPath: string;
  private readonly modelSettingsForExecutor: (executorId: ExecutorId) => ModelSettings | null;
  private readonly runBudget: RunBudget;
  private readonly approvals: ApprovalManager | undefined;
  private readonly githubRun: CommandRunner | undefined;
  private readonly githubCacheRoot: string;
  private readonly sourceContentRoot: string;
  private readonly runtimePreparer: typeof prepareTaskRuntime;
  private readonly memory: MemoryService;
  private readonly sandbox: SandboxService;
  private readonly context: ContextService;
  private readonly conversationContext: ConversationContextService | undefined;
  private readonly contextBroker: ContextBroker | undefined;
  private readonly library: LibraryService | undefined;
  private readonly libraryMcp: LibraryMcpLaunch | undefined;
  private readonly evidence: EvidenceService | undefined;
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
    this.adapters = createExecutorAdapters({
      codex: this.codexRunner,
      native: this.nativeRunner,
      ...(this.deepseekRunner ? { deepseek: this.deepseekRunner } : {}),
      settingsPath: this.executorSettingsPath
    });
    this.executorHealth = options.executorHealth
      ?? ((executorId, settings) => readExecutorHealth(executorId, settings, this.executorSettingsPath));
    this.modelSettingsPath = options.modelSettingsPath ?? MODEL_SETTINGS_PATH;
    this.modelSettingsForExecutor = options.modelSettingsForExecutor
      ?? ((executorId) => executorId === "native"
        ? loadModelSettings(this.modelSettingsPath)
        : null);
    this.runBudget = options.runBudget ?? DEFAULT_RUN_BUDGET;
    this.approvals = options.approvals;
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
    this.sandbox = options.sandbox ?? new SandboxService();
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
      service: this.service,
      sandbox: this.sandbox
    });
    this.leaseHeartbeatMs = Math.max(50, options.leaseHeartbeatMs ?? DEFAULT_LEASE_HEARTBEAT_MS);
    this.deferStartup = options.deferStartup ?? false;
    this.host = options.host;
  }

  get running(): boolean {
    return !this.stopped;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.stopping = false;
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

  private enqueueGoalFollowUp(taskId: string, prompt: string): TaskFollowUpRecord {
    for (const existing of this.service.store.listTaskFollowUps(taskId, "queued")) {
      if (existing.origin === "goal") {
        this.service.updateTaskFollowUp(existing.id, { status: "cancelled" });
      }
    }
    return this.service.createTaskFollowUp(taskId, prompt.trim(), "queue", "goal");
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

  private enqueuePlanFollowUp(taskId: string, prompt: string): TaskFollowUpRecord {
    for (const existing of this.service.store.listTaskFollowUps(taskId, "queued")) {
      if (existing.origin === "plan") {
        this.service.updateTaskFollowUp(existing.id, { status: "cancelled" });
      }
    }
    return this.service.createTaskFollowUp(taskId, prompt.trim(), "queue", "plan");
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
  private takeTodoEdit(taskId: string): AgentMessage[] {
    const message = this.todoEdits.get(taskId);
    if (!message) return [];
    this.todoEdits.delete(taskId);
    return [message];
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
    const adapterCheck = this.adapters[executorId].canRun({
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

  private acknowledgeInterruptedOperations(taskId: string, runId: string, note: string): number {
    const runs = this.service.store.listRuns(taskId);
    const chain = runChainFor(runs, runId);
    let settled = 0;
    for (const item of chain) {
      for (const operation of this.service.store.listRunOperations(item.id)) {
        if (operation.phase !== "dispatched") continue;
        try {
          this.service.store.settleRunOperation({
            operationId: operation.operationId,
            phase: "unknown",
            resultDigest: stableDigest({ reconciledBy: "user", note, at: new Date().toISOString() }),
            errorCode: "USER_RECONCILED"
          });
          settled += 1;
        } catch {
          // A concurrent settle already recorded the truth; never overwrite it.
        }
      }
    }
    if (settled > 0) {
      const event = this.service.store.appendEvent({
        type: "task.progress",
        taskId,
        runId,
        payload: {
          kind: "recovery",
          message: `用户已核对 ${settled} 个中断操作，继续执行`,
          detail: { executorId: "native", status: "completed", text: note, at: new Date().toISOString() }
        }
      });
      this.service.bus.publish(event);
    }
    return settled;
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

  private closeCancelledBrowser(taskId: string): void {
    void this.browserSessions.close(taskId).catch((error) => {
      console.warn("[browser] cancelled browser session could not be closed:", error instanceof Error ? error.message : String(error));
    });
  }

  private resumeReference(task: TaskRecord): TaskResumeReference | null {
    if (!task.currentRunId) return null;
    const checkpoint = this.service.store.latestRunCheckpoint(task.currentRunId);
    if (!checkpoint || checkpoint.kind === "final") return null;
    return {
      taskId: task.id,
      runId: checkpoint.runId,
      checkpointSeq: checkpoint.seq,
      checkpointKind: checkpoint.kind
    };
  }

  private resolvePauseWaiter(taskId: string, result: TaskPauseResult): void {
    const resolve = this.pauseWaiters.get(taskId);
    if (!resolve) return;
    this.pauseWaiters.delete(taskId);
    resolve(result);
  }

  private cancelDelegationJobs(taskId: string): void {
    const jobs = [...this.service.store.listDelegationJobs(taskId)];
    const childJob = this.service.store.getDelegationJobByChildTask(taskId);
    if (childJob) jobs.push(childJob);
    const seen = new Set<string>();
    for (const job of jobs) {
      if (seen.has(job.id) || job.status === "succeeded") continue;
      seen.add(job.id);
      try {
        this.delegations.cancel(job.id, "任务已取消");
        if (job.childTaskId) {
          this.cancelled.add(job.childTaskId);
          this.controllers.get(job.childTaskId)?.abort();
          this.approvals?.expireForTask(job.childTaskId);
        }
      } catch {
        // Cancellation is best effort; the parent task cancellation still fences new effects.
      }
    }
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

  private requeueLegacyGates(): void {
    const gated = this.service.store.listTasks().filter((task) =>
      task.status === "waiting_approval" ||
      (task.status === "waiting_budget" && task.error?.kind !== "budget_exceeded")
    );
    for (const task of gated) {
      this.service.updateTask(task.id, {
        status: "queued",
        budgetOverride: null,
        nextAction: "旧的预算/审批限制已移除，自动继续",
        error: null
      }, task.currentRunId ?? undefined);
    }
    const legacyFailures = this.service.store.listTasks().filter((task) =>
      (task.status === "recoverable" || task.status === "failed") &&
      (
        task.error?.budgetExhaustion !== undefined ||
        task.error?.message.includes("预算") === true ||
        task.error?.message.includes("Unknown event type:") === true ||
        task.error?.message.includes("未知事件类型") === true
      )
    );
    for (const task of legacyFailures) {
      this.service.updateTask(task.id, {
        status: "queued",
        nextAction: "已移除旧的预算与 Job 事件限制，自动继续",
        error: null
      }, task.currentRunId ?? undefined);
    }
    if (gated.length > 0 || legacyFailures.length > 0) this.wake();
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

  private buildRecoveryView(task: TaskRecord, run: RunRecord): RecoveryView {
    const runs = this.service.store.listRuns(task.id);
    const chain = runChainFor(runs, run.id);
    const checkpoint = this.service.store.latestRunCheckpoint(run.id);
    return {
      task: {
        id: task.id,
        executorId: task.executorId ?? null,
        permissions: task.permissions
      },
      run: {
        id: run.id,
        attempt: run.attempt,
        status: run.status,
        executorId: run.executorId ?? null,
        startedAt: run.startedAt ?? run.createdAt,
        parentRunId: run.parentRunId ?? null
      },
      runChain: chain,
      operations: chain.flatMap((item) => this.service.store.listRunOperations(item.id)),
      effects: this.service.store.listEffects(task.id),
      checkpoint,
      checkpointReadable: checkpoint ? this.readCheckpointBody(run.id, checkpoint) !== null : false,
      interruptedCount: runs.filter((item) => item.failure?.kind === "interrupted").length
    };
  }

  private decideRecovery(task: TaskRecord, run: RunRecord): RecoveryDecision {
    return evaluateRunRecovery(this.buildRecoveryView(task, run));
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

  private recordRecoveryDecision(task: TaskRecord, run: RunRecord, decision: RecoveryDecision, phase: string): void {
    const blocking = decision.reasons.filter((reason) => reason.severity === "blocking");
    this.capture({
      taskId: task.id,
      conversationId: task.conversationId ?? null,
      runId: run.id,
      executorId: run.executorId ?? "native",
      kind: "decision",
      role: "system",
      content: `recovery:${decision.kind}${blocking.length > 0 ? `：${blocking.map((reason) => reason.message).join("；")}` : ""}`,
      provenance: {
        source: "scheduler-recovery",
        phase,
        decision: decision.kind,
        reasons: decision.reasons
      },
      executorEventId: `recovery:${run.id}:${phase}:${decision.kind}`
    });
  }

  /**
   * Mark pending physical resources as confirmed when they are provably gone.
   * Never kills a live background job here: a dev server may intentionally
   * outlive the attempt that started it.
   */
  private reconcileTaskCleanup(taskId: string): void {
    const registry = getBackgroundTaskRegistry();
    for (const operation of this.service.store.listCleanupPendingRunOperations(taskId)) {
      let failure: string | null = null;
      let stillRunning = false;
      for (const resource of operation.resources) {
        if (resource.kind === "process") {
          const record = registry?.get(resource.id) ?? null;
          if (!record) {
            failure = `找不到进程记录 ${resource.id}`;
            continue;
          }
          if (record.status === "running") {
            stillRunning = true;
            continue;
          }
        } else if (resource.kind === "subagent") {
          // Subagents live inside the attempt process; an attempt that ended
          // cannot still own one.
          continue;
        } else {
          failure = `不支持的资源类型 ${resource.kind}`;
        }
      }
      if (stillRunning && !failure) continue;
      try {
        this.service.store.settleRunOperationCleanup({
          operationId: operation.operationId,
          state: failure ? "failed" : "confirmed",
          error: failure
        });
      } catch {
        // Cleanup reconciliation is advisory; an already-settled row is fine.
      }
    }
  }

  private autoResumeDecision(task: TaskRecord, run: RunRecord): RecoveryDecision | null {
    const decision = this.decideRecovery(task, run);
    this.recordRecoveryDecision(task, run, decision, "auto_resume_check");
    return decision.kind === "resume" ? null : decision;
  }

  private recoverInterruptedTasks(): void {
    const now = new Date().toISOString();
    for (const task of this.service.store.listTasks()) {
      if (task.status !== "running") continue;
      this.reconcileTaskCleanup(task.id);
      const runningRuns = this.service.store.listRuns(task.id).filter((run) => run.status === "running");
      let autoRun: RunRecord | null = null;
      let blockedDecision: RecoveryDecision | null = null;
      for (const run of runningRuns) {
        if (!autoRun) {
          const decision = this.autoResumeDecision(task, run);
          if (!decision) autoRun = run;
          else if (!blockedDecision) blockedDecision = decision;
        }
      }
      // Plan execution never resumes itself after a host restart: the user must
      // confirm the persisted plan again before a fresh build task starts.
      if (task.planId && task.mode === "build") autoRun = null;
      for (const run of runningRuns) {
        const auto = autoRun?.id === run.id;
        this.service.updateRun(run.id, task.id, {
          status: "failed",
          endedAt: now,
          failure: {
            kind: "interrupted",
            message: auto
              ? "服务重启时任务仍在执行，将从最近检查点自动恢复"
              : "服务重启时任务仍在执行，已中止上一轮运行",
            recoverable: true,
            guidance: auto ? "正在自动恢复，无需手动重试" : "点击“继续执行”从最近检查点恢复"
          }
        });
      }
      if (autoRun) {
        this.service.updateTask(task.id, {
          status: "recoverable",
          currentRunId: task.currentRunId,
          nextAction: "服务重启后自动恢复",
          error: null
        }, task.currentRunId ?? undefined);
        this.service.updateTask(task.id, {
          status: "queued",
          nextAction: "服务重启后自动恢复",
          error: null
        }, task.currentRunId ?? undefined);
        this.capture({
          taskId: task.id,
          conversationId: task.conversationId ?? null,
          runId: autoRun.id,
          executorId: "native",
          kind: "decision",
          role: "system",
          content: "auto_resume：服务重启后从最近检查点自动恢复",
          provenance: { source: "scheduler-recovery", decision: "auto_resume", runId: autoRun.id },
          executorEventId: `recovery:${autoRun.id}`
        });
        for (const followUp of this.service.store.listTaskFollowUps(task.id, "steering")) {
          this.service.updateTaskFollowUp(followUp.id, { status: "cancelled", error: "服务重启中断了这一轮补充" });
        }
        this.wake();
        continue;
      }
      const blocking = (blockedDecision?.reasons ?? []).filter((reason) => reason.severity === "blocking");
      const blockedManual = blockedDecision?.kind === "manual";
      const detail = blocking.map((reason) => ({
        code: reason.code,
        message: reason.message,
        severity: reason.severity
      }));
      this.service.updateTask(task.id, {
        status: "recoverable",
        currentRunId: task.currentRunId,
        nextAction: blockedManual ? "服务重启中断，需要人工确认后重试" : "服务重启中断，可以从检查点继续",
        error: {
          kind: "interrupted",
          message: blocking.length > 0
            ? `服务重启中断了上一轮执行：${blocking[0]!.message}`
            : "服务重启中断了上一轮执行",
          recoverable: true,
          ...(blocking.length > 0 ? { code: blocking[0]!.code } : {}),
          guidance: blockedManual
            ? "权限或检查点条件已变化，请先查看原因，再决定是否重新执行"
            : blocking.length > 0
              ? "核对被中断的操作后，点击“继续执行”从最近检查点恢复"
              : "点击“继续执行”从最近检查点恢复",
          ...(detail.length > 0 ? { details: detail } : {})
        }
      }, task.currentRunId ?? undefined);
      for (const followUp of this.service.store.listTaskFollowUps(task.id, "steering")) {
        this.service.updateTaskFollowUp(followUp.id, { status: "cancelled", error: "服务重启中断了这一轮补充" });
      }
    }
  }

  private resumeWaitingApprovalLeases(): void {
    for (const task of this.service.store.listTasks()) {
      if (task.status !== "waiting_approval") continue;
      if (!this.service.store.listApprovals(task.id).some((approval) => approval.status === "pending")) continue;
      try {
        const lease = this.leases.acquire(task.id);
        this.startLeaseHeartbeat(task.id, lease.epoch, () => this.wake());
      } catch {
        // Another active owner keeps the fence; approval will be refused by the guard.
      }
    }
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        const started = this.scheduleAvailable();
        if (started === 0) await this.waitForWake();
      } catch (error) {
        console.error("[scheduler] scheduling failed:", error);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  }

  private executorSettings(): ExecutorSettings {
    return this.staticExecutorSettings ?? this.executorSettingsProvider?.() ?? loadExecutorSettings(this.executorSettingsPath);
  }

  private scheduleAvailable(): number {
    if (this.stopped) return 0;
    const settings = this.executorSettings();
    const queued = this.service.store.listTasks().filter((task) =>
      task.status === "queued"
      && !this.leases.isHeldByOther(task.id)
      && !this.activeByExecutor.get(resolveExecutorId(task))?.has(task.id)
    );
    queued.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    // A chat conversation is a single timeline: never run two of its tasks at
    // the same time, even when a different executor would otherwise allow it.
    const activeConversations = new Set<string>();
    for (const taskIds of this.activeByExecutor.values()) {
      for (const taskId of taskIds) {
        const conversationId = this.service.store.getTask(taskId)?.conversationId;
        if (conversationId) activeConversations.add(conversationId);
      }
    }
    let started = 0;
    const scheduledDelegationExecutors = new Set<ExecutorId>();
    for (const task of queued) {
      if (this.stopped) break;
      if (task.conversationId && activeConversations.has(task.conversationId)) continue;
      const executorId = resolveExecutorId(task);
      const delegationJob = this.service.store.getDelegationJobByChildTask(task.id);
      if (delegationJob) {
        if (delegationJob.status !== "queued") continue;
        if (scheduledDelegationExecutors.has(delegationJob.targetExecutor)) continue;
        const executorBusy = this.service.store.listActiveDelegationJobs().some((candidate) =>
          candidate.id !== delegationJob.id
          && candidate.targetExecutor === delegationJob.targetExecutor
          && ["leased", "running"].includes(candidate.status)
        );
        if (executorBusy) continue;
      }
      const active = this.activeByExecutor.get(executorId) ?? new Set<string>();
      const health = this.executorHealth(executorId, settings);
      const adapterCheck = this.adapters[executorId].canRun({
        task,
        prepared: null,
        settings: this.context.settings(),
        executorSettings: settings,
        modelSettings: this.modelSettingsForExecutor(executorId)
      });
      if (!health.canRun || !adapterCheck.ok) {
        this.markExecutorUnavailable(task, executorId, [
          ...health.issues,
          ...(adapterCheck.reason ? [adapterCheck.reason] : [])
        ]);
        continue;
      }
      if (delegationJob) scheduledDelegationExecutors.add(delegationJob.targetExecutor);
      active.add(task.id);
      this.activeByExecutor.set(executorId, active);
      if (task.conversationId) activeConversations.add(task.conversationId);
      const promise = this.runTask(task)
        .catch((error) => {
          console.error(`[scheduler] runTask failed task=${task.id}:`, error instanceof Error ? error.stack ?? error.message : String(error));
        })
        .finally(() => {
          active.delete(task.id);
          this.runPromises.delete(promise);
          this.wake();
        });
      this.runPromises.add(promise);
      started += 1;
    }
    return started;
  }

  private markExecutorUnavailable(task: TaskRecord, executorId: ExecutorId, issues: string[]): void {
    const message = `${executorId} 执行器当前不可用：${issues.join("；") || "未检测到可用配置"}`;
    this.service.updateTask(task.id, {
      status: "recoverable",
      currentRunId: task.currentRunId,
      nextAction: "执行器不可用，配置后重试",
      error: {
        kind: "executor_unavailable",
        message,
        recoverable: true,
        guidance: "检查执行器配置后重试"
      }
    }, task.currentRunId ?? undefined);
  }

  private async waitForWake(): Promise<void> {
    if (this.stopped) return;
    await new Promise<void>((resolve) => {
      this.wakeResolver = resolve;
    });
  }

  private wake(): void {
    const resolve = this.wakeResolver;
    this.wakeResolver = null;
    resolve?.();
  }

  private assertCompleted(result: ExecutionOutcome): void {
    if (result.status === "completed") return;
    if (result.status === "waiting_input") return;
    if (result.status === "cancelled") throw new Error("任务已取消");
    if (result.status === "budget_exceeded") {
      throwExecutionFailure(result.finalResponse.trim() || "达到执行预算，任务未完成。可以调整或重试。", result.failure);
    }
    throwExecutionFailure(result.finalResponse.trim() || "执行器没有完成当前任务", result.failure);
  }

  private restoreResumeState(taskId: string, workspace: string, includeWaitingInput = false): AgentResumeState | undefined {
    const task = this.service.requireTask(taskId);
    const unresolved = this.service.store.listEffects(taskId)
      .filter((effect) => ["prepared", "admitted", "executing", "uncertain"].includes(effect.status));
    if (unresolved.length > 0) {
      throw new Error(`存在状态不确定的外部动作，必须先对账，不能从检查点自动恢复：${unresolved.map((effect) => effect.id).join("、")}`);
    }
    const permissionsDigest = task.permissions ? hashStable(task.permissions) : null;
    const runs = this.service.store.listRuns(taskId).filter((run) => run.status !== "running");
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const run = runs[index];
      if (!run) continue;
      const checkpoint = this.service.store.latestRunCheckpoint(run.id);
      if (!checkpoint || checkpoint.kind === "final") continue;
      if (checkpoint.kind === "waiting_input" && !includeWaitingInput) continue;
      if (checkpoint.proof?.permissionsDigest && checkpoint.proof.permissionsDigest !== permissionsDigest) continue;
      try {
        if (run.workspace !== workspace && existsSync(run.workspace)) {
          cpSync(run.workspace, workspace, { recursive: true, force: false });
        }
        const loaded = this.readCheckpointBody(run.id, checkpoint);
        if (!loaded) continue;
        const checkpointBody = loaded.body;
        if (!Array.isArray(checkpointBody.messages) || !checkpointBody.usage) continue;
        const restoredState = deserializeAgentState(checkpointBody.state);
        let journal: NonNullable<AgentResumeState["journal"]> | undefined;
        if (loaded.eventSeq !== undefined) {
          journal = {
            seq: loaded.eventSeq,
            events: runtimeJournalEvents(this.service.store, run.id, loaded.eventSeq)
          };
        } else {
          const journalSeq = checkpointBody.journalSeq ?? checkpoint.proof?.journalSeq;
          const journalPath = checkpoint.proof?.journalPath
            ? join(workspace, checkpoint.proof.journalPath)
            : journalPathFor(workspace, run.id);
          if (journalSeq !== undefined && existsSync(journalPath)) {
            journal = { path: journalPath, seq: journalSeq };
          }
        }
        return {
          messages: checkpointBody.messages,
          usage: { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
          turns: 0,
          toolCalls: 0,
          ...(restoredState ? { state: restoredState } : {}),
          ...(checkpointBody.promptHash ? { promptHash: checkpointBody.promptHash } : {}),
          ...(typeof checkpointBody.toolsDigest === "string" ? { toolsDigest: checkpointBody.toolsDigest } : {}),
          ...(journal ? { journal } : {})
        };
      } catch {
        // A missing or unreadable checkpoint falls back to a fresh run.
      }
    }
    return undefined;
  }

  /**
   * Checkpoint files are a materialized view. Prefer a valid file, then fall
   * back to the durable checkpoint event written before the file.
   */
  private readCheckpointBody(runId: string, checkpoint: RunCheckpointRecord): { body: AgentCheckpoint; eventSeq?: number } | null {
    const path = isAbsolute(checkpoint.path) ? checkpoint.path : join(this.workspaceRoot, checkpoint.path);
    if (existsSync(path)) {
      const body = readFileSync(path, "utf8");
      if (createHash("sha256").update(body).digest("hex") === checkpoint.sha256) {
        try {
          const parsed = JSON.parse(body) as AgentCheckpoint;
          if (Array.isArray(parsed.messages) && parsed.usage) {
            return {
              body: parsed,
              ...(checkpoint.eventSeq !== undefined ? { eventSeq: checkpoint.eventSeq } : {})
            };
          }
        } catch {
          // Fall through to the event snapshot.
        }
      }
    }
    if (checkpoint.eventSeq !== undefined) {
      const snapshot = checkpointSnapshotFromEvent(this.service.store.getEventBySeq(checkpoint.eventSeq));
      if (snapshot) return { body: snapshot, eventSeq: checkpoint.eventSeq };
    }
    for (const event of this.service.store.listEventsForRun(runId).filter((item) => item.type === RUNTIME_CHECKPOINT_EVENT).reverse()) {
      const snapshot = checkpointSnapshotFromEvent(event);
      if (snapshot?.seq === checkpoint.seq) return { body: snapshot, eventSeq: event.seq };
    }
    return null;
  }

  private persistNativeCheckpoint(taskId: string, runId: string, workspace: string, checkpoint: AgentCheckpoint): void {
    const safeCheckpoint = sanitizeNativeCheckpoint(checkpoint, this.browserSecretsByRun.get(runId) ?? []);
    const directory = join(workspace, ".hearth", "checkpoints", runId);
    mkdirSync(directory, { recursive: true });
    const absolutePath = join(directory, `${String(safeCheckpoint.seq).padStart(4, "0")}-${safeCheckpoint.kind}.json`);
    const body = `${JSON.stringify(safeCheckpoint, null, 2)}\n`;
    const tempPath = `${absolutePath}.tmp`;
    writeFileSync(tempPath, body, "utf8");
    renameSync(tempPath, absolutePath);
    pruneRunCheckpointFiles(directory);
    const createdAt = new Date().toISOString();
    const snapshotEvent = this.service.store.appendEvent({
      type: RUNTIME_CHECKPOINT_EVENT,
      taskId,
      runId,
      payload: { checkpoint: safeCheckpoint },
      createdAt
    });
    const task = this.service.requireTask(taskId);
    const effects = this.service.store.listEffects(taskId);
    const workspaceDigest = this.workspaceDigestFor(runId, workspace, safeCheckpoint.kind);
    const proof: RunCheckpointProof = {
      attemptId: runId,
      identity: { executorId: "native", runtimeVersion: "0.1.0" },
      phasePrefix: safeCheckpoint.messages
        .filter((message) => message.role === "tool")
        .map((message) => `tool:${message.name}`)
        .slice(-100)
        .concat(`checkpoint:${safeCheckpoint.kind}:${safeCheckpoint.seq}`),
      validation: { status: "not_required", evidenceRefs: [] },
      effectReceipts: effects
        .filter((effect) => ["committed", "succeeded", "reconciled_committed"].includes(effect.status) && (effect.receipt || effect.providerRef))
        .map((effect) => effect.id),
      preparedIntents: effects
        .filter((effect) => ["prepared", "admitted", "executing", "uncertain"].includes(effect.status))
        .map((effect) => effect.id),
      ...(task.permissions ? { permissionsDigest: hashStable(task.permissions) } : {}),
      networkMode: task.permissions?.networkMode ?? "deny",
      ...(workspaceDigest ? { workspaceDigest } : {}),
      ...(safeCheckpoint.journalSeq !== undefined ? { journalSeq: safeCheckpoint.journalSeq } : {}),
      createdAt
    };
    const record: RunCheckpointRecord = {
      id: randomUUID(),
      runId,
      taskId,
      seq: checkpoint.seq,
      kind: checkpoint.kind,
      path: relative(this.workspaceRoot, absolutePath).replace(/\\/g, "/"),
      sha256: createHash("sha256").update(body).digest("hex"),
      usage: checkpoint.usage,
      eventSeq: snapshotEvent.seq,
      createdAt,
      proof
    };
    this.service.createRunCheckpoint(record);
    this.service.updateRun(runId, taskId, {
      checkpointSeq: checkpoint.seq,
      usage: this.usageWithMetrics(checkpoint.usage, checkpoint.turns, checkpoint.toolCalls)
    });
    if (safeCheckpoint.kind === "final") this.browserSecretsByRun.delete(runId);
  }

  private workspaceDigestFor(runId: string, workspace: string, kind: AgentCheckpoint["kind"]): string | undefined {
    if (!existsSync(workspace)) return undefined;
    const now = Date.now();
    const recent = this.lastWorkspaceDigest?.runId === runId && now - this.lastWorkspaceDigest.at < 30_000;
    if (kind === "tool" && recent) return undefined;
    const digest = digestWorkspace(workspace);
    this.lastWorkspaceDigest = { runId, at: now, digest };
    return digest;
  }

  private usageWithMetrics(
    usage: RunRecord["usage"],
    turns?: number,
    toolCalls?: number
  ): RunRecord["usage"] {
    if (!usage && turns === undefined && toolCalls === undefined) return null;
    return {
      ...(usage ?? { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }),
      ...(turns === undefined ? {} : { turns }),
      ...(toolCalls === undefined ? {} : { toolCalls })
    };
  }

  private startLeaseHeartbeat(taskId: string, epoch: number, onLost: () => void, onHeartbeat?: () => void): void {
    const existing = this.leaseHeartbeats.get(taskId);
    if (existing) clearInterval(existing.timer);
    const timer = setInterval(() => {
      try {
        this.leases.heartbeat(taskId, epoch);
        onHeartbeat?.();
      } catch {
        onLost();
        this.releaseLease(taskId);
        this.wake();
      }
    }, this.leaseHeartbeatMs);
    timer.unref?.();
    this.leaseHeartbeats.set(taskId, { epoch, timer });
  }

  private assertLease(taskId: string, epoch: number, leaseLost: boolean): void {
    if (leaseLost) throw new LeaseError("LEASE_FENCED", "任务租约已失去，执行结果已拒绝", 409);
    this.leases.assertHeld(taskId, epoch);
  }

  private releaseLease(taskId: string): void {
    const heartbeat = this.leaseHeartbeats.get(taskId);
    if (!heartbeat) return;
    clearInterval(heartbeat.timer);
    this.leaseHeartbeats.delete(taskId);
    this.leases.release(taskId, heartbeat.epoch);
  }

  private async buildApproval(
    task: TaskRecord,
    approvalKind: TaskApprovalKind,
    prepared: Awaited<ReturnType<typeof prepareWorkspace>>
  ): Promise<Omit<ApprovalRequest, "taskId" | "runId">> {
    if (approvalKind === "github.publish-pr") {
      const repository = prepared.repository;
      if (!repository || !repository.issue) throw new Error("创建 PR 前缺少 GitHub 仓库或 Issue 上下文");
      const inspection = await inspectRepository(repository, this.githubRun);
      if (!inspection.clean) throw new Error(`仓库仍有未提交改动：\n${inspection.status}`);
      if (inspection.branch !== repository.branch) throw new Error(`提交所在分支不是 ${repository.branch}`);
      if (inspection.commits < 1) throw new Error("没有检测到本地提交，不能创建 PR");
      const preview = validatePullRequestPreview(
        readPrPreview(join(prepared.outDir, "pr-preview.json")),
        repository
      );
      const summary = `推送 ${repository.repo} 的分支 ${repository.branch} 并创建 PR`;
      const action = this.githubNetworkAction(task, prepared, summary, `github-pr:${repository.repo}#${repository.branch}@${inspection.headSha}:sha256:${actionDigest({
        repo: repository.repo,
        branch: repository.branch,
        base: repository.base,
        headSha: inspection.headSha,
        title: preview.title,
        body: preview.body
      })}`);
      return {
        kind: "github.publish-pr",
        summary,
        target: {
          repo: repository.repo,
          workspace: repository.path,
          branch: repository.branch,
          base: repository.base,
          expectedCommit: inspection.headSha,
          title: preview.title,
          body: preview.body
        },
        preview: {
          repo: repository.repo,
          branch: repository.branch,
          base: repository.base,
          title: preview.title,
          body: preview.body,
          commit: inspection.headSha,
          commits: inspection.commits,
          diffStat: inspection.diffStat
        },
        action
      };
    }

    if (approvalKind === "github.comment") {
      const repository = prepared.repository;
      if (!repository || !repository.pull) throw new Error("发布评论前缺少 GitHub PR 上下文");
      const reviewFile = readFileSync(join(prepared.outDir, "pr-review.md"), "utf8").trim();
      if (!reviewFile) throw new Error("评审产物为空，不能发布评论");
      const review = extractProposedComment(reviewFile);
      if (review.length > 60_000) throw new Error("评审评论过长，不能发布");
      const summary = `在 ${repository.repo} PR #${repository.pull} 发布评审评论`;
      const action = this.githubNetworkAction(task, prepared, summary, `github-comment:${repository.repo}#${repository.pull}@${repository.headSha}:sha256:${actionDigest({
        repo: repository.repo,
        pull: repository.pull,
        headSha: repository.headSha,
        body: review
      })}`);
      return {
        kind: "github.comment",
        summary,
        target: {
          repo: repository.repo,
          pull: repository.pull,
          headSha: repository.headSha,
          body: review
        },
        preview: {
          repo: repository.repo,
          pull: repository.pull,
          headSha: repository.headSha,
          title: `评审 PR #${repository.pull}`,
          body: review
        },
        action
      };
    }

    throw new Error(`未实现的审批类型：${approvalKind}`);
  }

  private githubNetworkAction(
    task: TaskRecord,
    prepared: Awaited<ReturnType<typeof prepareWorkspace>>,
    summary: string,
    targetRevision: string
  ): ResolvedAction {
    return resolveAction({
      proposal: {
        kind: "network",
        summary,
        network: { host: "api.github.com", port: 443, method: "HTTPS" },
        targetRevision,
        risk: "high",
        sideEffectClass: "external_irreversible"
      },
      permissionMode: this.service.permissionModeForTask(task),
      context: "interactive",
      sessionRoot: prepared.root
    });
  }

  private async deliveryIssues(
    task: TaskRecord,
    prepared: Awaited<ReturnType<typeof prepareWorkspace>>,
    expectedOutputs: string[]
  ): Promise<string[]> {
    const issues = missingExpectedOutputs(prepared.outDir, expectedOutputs)
      .map((missing) => missing.startsWith("缺少期望产物：") ? missing : `缺少期望产物：${missing}`);
    if (approvalKindForTask(task) === "github.publish-pr" && prepared.repository) {
      const inspection = await inspectRepository(prepared.repository, this.githubRun);
      if (!inspection.clean) issues.push(`仓库仍有未提交改动：\n${inspection.status}`);
      if (inspection.branch !== prepared.repository.branch) {
        issues.push(`提交所在分支不是 ${prepared.repository.branch}`);
      }
      if (inspection.commits < 1) issues.push("没有检测到本地提交，实现任务必须先创建本地 commit");
    }
    return issues;
  }

  private async failRun(taskId: string, runId: string, error: unknown, aborted: boolean, leaseEpoch: number): Promise<void> {
    const endedAt = new Date().toISOString();
    const task = this.service.store.getTask(taskId);
    if (!task) return;
    try {
      this.leases.assertHeld(taskId, leaseEpoch);
    } catch {
      this.service.updateRun(runId, taskId, {
        status: "failed",
        endedAt,
        failure: {
          kind: "lease_fenced",
          message: "任务已被其他实例接管，这次执行的结果已丢弃",
          recoverable: false,
          guidance: "以当前任务所有者记录的状态为准"
        }
      });
      return;
    }
    const userCancelled = this.cancelled.has(taskId) || task.status === "cancelled";
    const message = error instanceof Error ? error.message : String(error);

    if (userCancelled) {
      this.service.updateRun(runId, taskId, { status: "cancelled", endedAt });
      this.writeRunEvidence(taskId, runId);
      return;
    }

    const failure = aborted && this.stopping
      ? {
          kind: "interrupted",
          message: "Hearth 关闭时中止了这一轮执行",
          recoverable: true,
          guidance: "重新启动后点击“继续执行”从最近检查点恢复"
        }
      : {
          kind: error instanceof UnsupportedInputError ? "input_unavailable" : "execution_failed",
          message,
          recoverable: true,
          guidance: error instanceof UnsupportedInputError
            ? "接入对应的抓取能力后重试"
            : "点击“继续执行”从最近检查点恢复；先在运行记录里确认具体错误"
        };

    this.service.updateRun(runId, taskId, { status: "failed", endedAt, failure });
    if (task.status === "running" || task.status === "waiting_input" || task.status === "waiting_approval") {
      this.service.updateTask(taskId, {
        status: "recoverable",
        currentRunId: runId,
        nextAction: "执行中断，可以重试",
        error: failure
      }, runId);
    }
    this.writeRunEvidence(taskId, runId);
  }

  private publishProgress(taskId: string, runId: string, kind: string, message: string, detail?: TaskProgressDetail): void {
    const secrets = this.browserSecretsByRun.get(runId) ?? [];
    const visibleMessage = redactKnownSecrets(message, secrets);
    const sanitized = sanitizeProgressDetail(detail, secrets);
    const event = this.service.store.appendEvent({
      type: "task.progress",
      taskId,
      runId,
      payload: { kind, message: visibleMessage, at: new Date().toISOString(), ...(sanitized ? { detail: sanitized } : {}) }
    });
    this.service.bus.publish(event);
  }

  /**
   * Terminal runs must not leave a settled operation with an unconfirmed
   * physical cleanup. Kill registered shell processes and record the result
   * before evidence is written; unknown resource kinds fail loudly instead of
   * pretending the cleanup happened.
   */
  private settlePendingCleanups(runId: string): void {
    const registry = getBackgroundTaskRegistry();
    const operations = this.service.store.listRunOperations(runId).filter((operation) => operation.cleanupState === "pending");
    for (const operation of operations) {
      let failure: string | null = null;
      for (const resource of operation.resources) {
        if (resource.kind !== "process") {
          failure = `no cleanup handler for ${resource.kind}:${resource.id}`;
          continue;
        }
        const record = registry?.get(resource.id) ?? null;
        if (!record) continue;
        if (record.status !== "running") continue;
        if (!record.pid) {
          failure = `process ${resource.id} has no pid`;
          continue;
        }
        try {
          killWindowsProcessTree(record.pid);
          registry?.finish(resource.id, null, "killed");
        } catch (error) {
          failure = error instanceof Error ? error.message : String(error);
        }
      }
      try {
        this.service.store.settleRunOperationCleanup({
          operationId: operation.operationId,
          state: failure ? "failed" : "confirmed",
          ...(failure ? { error: failure } : {})
        });
      } catch {
        // The operation ledger is authoritative; a rejected transition is
        // already visible in evidence and must not mask the run outcome.
      }
    }
  }

  /**
   * Terminal runs leave a single self-contained evidence file next to their
   * artifacts. It is both the bug-report attachment and the eval input, so a
   * failed run can be diagnosed without replaying the whole event log.
   */
  private writeRunEvidence(taskId: string, runId: string): void {
    try {
      this.settlePendingCleanups(runId);
      const task = this.service.requireTask(taskId);
      const runs = this.service.store.listRuns(taskId);
      const run = runs.find((candidate) => candidate.id === runId);
      if (!run) return;
      const outDir = this.outDirForRun(taskId, run);
      const operations: RunEvidenceOperation[] = this.service.store.listRunOperationsByTask(taskId).map((operation) => ({
        operationId: operation.operationId,
        runId: operation.runId,
        toolName: operation.toolName,
        effect: operation.effect,
        phase: operation.phase,
        cleanupState: operation.cleanupState,
        cleanupAttempts: operation.cleanupAttempts,
        resources: operation.resources,
        cleanupError: operation.cleanupError,
        settledAt: operation.settledAt
      }));
      const evidence = buildRunEvidence({
        task,
        run,
        runs,
        checkpoint: this.service.store.latestRunCheckpoint(runId),
        operations,
        artifacts: this.service.store.listArtifacts(taskId),
        recovery: this.service.store.listContextItems(taskId, { limit: 100 }).items,
        agentMode: this.agentModeEvidenceForRun(taskId, runId)
      });
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "run-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
    } catch {
      // Evidence is diagnostic; a write failure must never mask the real outcome.
    }
  }
  private agentModeEvidenceForRun(taskId: string, runId: string): AgentModeEvidence | null {
    const events = this.service.store.listEvents(0, taskId)
      .filter((item) => item.runId === runId && item.type === "agent.mode");
    const event = events.at(-1);
    const payload = event?.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const value = payload as Record<string, unknown>;
    const requested = value.requested === "team" ? "team" : "single";
    const effective = value.effective === "team" ? "team" : value.effective === "single" ? "single" : "executor-managed";
    const observed = value.observed && typeof value.observed === "object" && !Array.isArray(value.observed)
      ? value.observed as Record<string, unknown>
      : null;
    return {
      requested,
      effective,
      executorId: typeof value.executorId === "string" ? value.executorId : "native",
      ...(typeof value.owner === "string" ? { owner: value.owner } : {}),
      ...(typeof value.guarantee === "string" ? { guarantee: value.guarantee } : {}),
      ...(typeof value.capability === "string" ? { capability: value.capability } : {}),
      ...(typeof value.visibility === "string" ? { visibility: value.visibility } : {}),
      ...(typeof value.configApplied === "boolean" ? { configApplied: value.configApplied } : {}),
      ...(typeof value.degraded === "boolean" ? { degraded: value.degraded } : {}),
      ...(observed
        ? {
            observed: {
              members: typeof observed.members === "number" ? observed.members : 0,
              eventsReceived: observed.eventsReceived === true,
              source: typeof observed.source === "string" ? observed.source : "none"
            }
          }
        : {}),
      ...(value.usage === "full" || value.usage === "total-only" || value.usage === "none"
        ? { usage: value.usage }
        : {}),
      ...(typeof value.reason === "string" ? { reason: value.reason } : {})
    };
  }

  /**
   * Persists the post-run Team facts. The pre-run `agent.mode` event carries the
   * request; this final event adds what actually happened so evidence and the UI
   * never have to infer `configApplied` or member counts.
   */
  private appendTeamOutcome(
    taskId: string,
    runId: string,
    resolution: AgentModeResolution,
    outcome?: TeamOutcome
  ): void {
    const members = this.service.store.listEvents(0, taskId)
      .filter((event) => event.runId === runId && event.type === "subagent.delegated").length;
    const event = this.service.store.appendEvent({
      type: "agent.mode",
      taskId,
      runId,
      payload: {
        ...resolution,
        effective: outcome?.effective ?? resolution.effective,
        configApplied: outcome?.configApplied ?? false,
        degraded: outcome?.degraded ?? resolution.degraded,
        observed: {
          members,
          eventsReceived: members > 0,
          source: outcome?.owner ?? resolution.owner
        },
        usage: outcome?.usage ?? "none",
        final: true,
        ...(outcome ? {} : { failedBeforeOutcome: true }),
        subagentStall: this.executorSettings().subagentStall,
        at: new Date().toISOString()
      }
    });
    this.service.bus.publish(event);
  }

  private async runTask(startingTask: TaskRecord): Promise<void> {
    const taskId = startingTask.id;
    let lease: TaskLease;
    try {
      lease = this.leases.acquire(taskId);
    } catch (error) {
      if (error instanceof LeaseError && error.code === "LEASE_HELD") return;
      throw error;
    }
    const leaseEpoch = lease.epoch;
    const tenantId = (startingTask as TaskRecord & { tenantId?: string }).tenantId ?? "local";
    const runCountBefore = this.service.store.listRuns(taskId).length;
    let tenantQuotaHeld = false;
    if (this.tenants) {
      try {
        this.tenants.acquire(tenantId);
        tenantQuotaHeld = true;
      } catch (error) {
        this.leases.release(taskId, leaseEpoch);
        if (!(error instanceof TenantError)) throw error;
        this.service.updateTask(taskId, {
          status: "waiting_input",
          nextAction: "租户并发配额已用尽，请等待当前任务结束后重试",
          error: {
            kind: "quota",
            message: error.message,
            recoverable: true,
            guidance: "等待其他运行结束，或由管理员提高该租户的 maxConcurrency"
          }
        });
        return;
      }
    }
    const delegationJob = this.service.store.getDelegationJobByChildTask(taskId);
    const delegationJobId = delegationJob?.id ?? null;
    const delegationOwner = delegationJob ? `scheduler:${this.leases.ownerId}` : null;
    let delegationHeartbeat: (() => void) | null = null;
    const controller = new AbortController();
    let leaseLost = false;
    this.startLeaseHeartbeat(taskId, leaseEpoch, () => {
      leaseLost = true;
      controller.abort();
    }, () => delegationHeartbeat?.());
    this.controllers.set(taskId, controller);
    try {
      if (delegationJobId && delegationOwner) {
        const currentJob = this.service.store.getDelegationJob(delegationJobId);
        if (!currentJob || currentJob.status === "cancelled") {
          if (this.service.store.getTask(taskId)?.status !== "cancelled") {
            this.service.updateTask(taskId, {
              status: "cancelled",
              nextAction: null,
              error: null
            });
          }
          return;
        }
        if (!["queued", "leased", "running"].includes(currentJob.status)) {
          this.service.updateTask(taskId, {
            status: "recoverable",
            nextAction: "委派已结束，请从父任务重试或验收",
            error: {
              kind: "delegation_closed",
              message: `委派当前状态为 ${currentJob.status}`,
              recoverable: true,
              guidance: "回到父任务查看委派结果，必要时重试"
            }
          });
          return;
        }
        try {
          this.delegations.lease(currentJob.id, delegationOwner);
          this.delegations.start(currentJob.id, delegationOwner);
        } catch (error) {
          if (error instanceof DelegationError && error.code === "DELEGATION_EXECUTOR_BUSY") {
            this.service.updateTask(taskId, { status: "queued", nextAction: "等待同一执行器完成当前委派" });
            return;
          }
          throw error;
        }
        delegationHeartbeat = () => {
          this.delegations.heartbeat(currentJob.id, delegationOwner);
        };
      }
      const initialTask = this.service.requireTask(taskId);
      // Automatic executor handoff is disabled. Cancel handoffs prepared by
      // older builds and only honor a handoff the user explicitly confirmed.
      const autoHandoffs = this.service.store.listHandoffs(taskId)
        .filter((item) => (item.status === "prepared" || item.status === "pending_user") && item.initiatedBy === "auto");
      for (const stale of autoHandoffs) {
        this.context.updateHandoff(stale.id, { status: "cancelled" });
      }
      const preparedHandoff = [...this.service.store.listHandoffs(taskId)]
        .reverse()
        .find((item) => item.status === "prepared" && item.initiatedBy !== "auto") ?? null;
      let handoff: HandoffRecord | null = preparedHandoff;
      let executorId: ExecutorId = handoff?.toExecutor ?? resolveExecutorId(initialTask);
      let pendingInput = initialTask.pendingInput?.trim() ?? "";
      let resumePrompt: string | null = pendingInput ? `用户补充信息：\n${pendingInput}` : null;
      let goalPrompt: string | null = null;
      const retriesByExecutor = new Map<ExecutorId, number>();
      let handoffsUsed = this.service.store.listHandoffs(taskId).filter((item) => item.status !== "cancelled").length;
      const attemptedExecutors = new Set<ExecutorId>(this.service.store.listRuns(taskId).map((run) => run.executorId ?? "codex"));
      attemptedExecutors.add(executorId);
      let previousRun = this.latestRun(taskId, handoff?.fromRunId ?? null);
      if (handoff) {
        this.context.updateHandoff(handoff.id, { status: "running" });
        this.appendHandoffNotice(taskId, handoff);
      }
      for (;;) {
        const task = this.service.requireTask(taskId);
        if (this.cancelled.has(taskId) || task.status === "cancelled") {
          if (handoff) this.context.updateHandoff(handoff.id, { status: "cancelled" });
          return;
        }
        let appliedFollowUp: TaskFollowUpRecord | null = null;
        if (!pendingInput) {
          appliedFollowUp = this.takeNextFollowUp(taskId);
          if (appliedFollowUp) {
            const content = appliedFollowUp.content.trim();
            if (appliedFollowUp.origin === "goal") {
              goalPrompt = content;
              pendingInput = "";
              resumePrompt = content;
            } else {
              goalPrompt = null;
              pendingInput = content;
              resumePrompt = `用户补充信息：\n${content}`;
            }
            this.steering.delete(taskId);
          }
        }
        if (previousRun && executorId === "native" && previousRun.status === "failed") {
          const decision = this.decideRecovery(task, previousRun);
          if (decision.kind === "reconcile") {
            this.recordRecoveryDecision(task, previousRun, decision, "retry_gate");
            const blocking = decision.reasons.filter((item) => item.severity === "blocking");
            const reason = blocking[0]?.message ?? "运行状态需要人工确认";
            console.warn(
              `[scheduler] recovery gated task=${taskId} run=${previousRun.id}: ` +
              blocking.map((item) => `${item.code}(${item.message})`).join("; ")
            );
            const error: TaskError = {
              kind: "effect_unknown",
              message: reason,
              recoverable: true,
              guidance: "核对被中断的操作后点击“继续执行”；确认已经完成或没有执行后再继续",
              ...(blocking[0]?.code ? { code: blocking[0].code } : {}),
              details: blocking.map((item) => ({
                code: item.code,
                message: item.message,
                severity: item.severity
              }))
            };
            this.service.updateTask(taskId, {
              status: "recoverable",
              currentRunId: previousRun.id,
              nextAction: "等待核对后继续",
              error
            }, previousRun.id);
            this.refreshTaskSummary(taskId, { lastFailure: error });
            return;
          }
        }
        const usdBudget = this.evidence?.budgetDecision(task);
        if (usdBudget && !usdBudget.allowed) {
          const blocking = usdBudget.statuses.find((status) => status.decision === "block");
          this.service.updateTask(taskId, {
            status: "waiting_budget",
            nextAction: "USD 预算已用尽，等待追加预算",
            error: {
              kind: "budget_exceeded",
              message: blocking?.reason ?? usdBudget.reason,
              recoverable: true,
              guidance: "追加任务预算或调整 budgets.json 后点击“继续执行”"
            }
          }, previousRun?.id);
          this.refreshTaskSummary(taskId);
          return;
        }
        const degradeStatus = usdBudget?.statuses.find((status) => status.decision === "degrade" || status.decision === "soft");
        const attempt = this.service.store.listRuns(taskId).length + 1;
        const runId = randomUUID();
        const taskRoot = this.taskRoot(taskId);
        const outDir = join(taskRoot, "out", runId);
        mkdirSync(join(taskRoot, "out"), { recursive: true });
        const previousOutDir = previousRun ? this.outDirForRun(taskId, previousRun) : null;
        const previousCheckpoint = previousRun ? this.service.store.latestRunCheckpoint(previousRun.id) : null;
        let previousCheckpointBody: unknown;
        if (previousRun && previousCheckpoint) {
          try { previousCheckpointBody = this.readCheckpointBody(previousRun.id, previousCheckpoint)?.body; } catch { /* unreadable snapshots are not inherited */ }
        }
        if (previousOutDir && existsSync(previousOutDir)) inheritPreviousOutput(previousOutDir, outDir, previousCheckpointBody);
        const remainingBudget = this.remainingBudget(taskId);
        const now = new Date().toISOString();
        const run: RunRecord = {
          id: runId, taskId, attempt, status: "running", threadId: null, workspace: taskRoot,
          startedAt: now, endedAt: null, failure: null, usage: null, leaseEpoch, createdAt: now,
          executorId, checkpointSeq: 0, budget: remainingBudget,
          parentRunId: previousRun?.id ?? null, handoffId: handoff?.id ?? null
        };
        this.service.createRun(run);
        const harness = this.evidence?.effectiveConfigForTask(task);
        const variantSpec = this.evidence?.variantForTask(task);
        let attemptBudget = remainingBudget;
        if (variantSpec) {
          const caps: RunBudget = {
            ...(variantSpec.overrides.maxTurns !== undefined ? { maxTurns: variantSpec.overrides.maxTurns } : {}),
            ...(variantSpec.overrides.maxToolCalls !== undefined ? { maxToolCalls: variantSpec.overrides.maxToolCalls } : {})
          };
          if (Object.keys(caps).length > 0) attemptBudget = { ...attemptBudget, ...caps };
          if (harness) {
            const event = this.service.store.appendEvent({
              type: "run.harness.applied",
              taskId,
              runId,
              payload: {
                variantId: harness.variantId,
                effectiveConfigDigest: harness.digest,
                overrides: harness.overrides,
                caps,
                at: new Date().toISOString()
              }
            });
            this.service.bus.publish(event);
          }
        }
        const degradationScope = `task:${taskId}`;
        if (degradeStatus && this.evidence) {
          const directive = this.evidence.escalateBudget(runId, degradeStatus.reason, { status: degradeStatus }, degradationScope);
          const event = this.service.store.appendEvent({
            type: "budget.degraded",
            taskId,
            runId,
            payload: {
              ...directive,
              trigger: degradeStatus.reason,
              status: degradeStatus,
              carriedOver: false,
              applied: { contextScale: directive.contextScale, maxRetries: directive.maxRetries, maxToolCallsPerRun: directive.maxToolCallsPerRun, fallbackModel: directive.fallbackModel, stop: directive.stop },
              at: new Date().toISOString()
            }
          });
          this.service.bus.publish(event);
          if (directive.stop) {
            this.service.updateRun(runId, taskId, {
              status: "failed", endedAt: new Date().toISOString(),
              failure: {
                kind: "budget_exceeded", message: directive.reason, recoverable: true,
                guidance: "追加预算或降低任务范围后重试"
              }
            });
            this.service.updateTask(taskId, {
              status: "waiting_budget", currentRunId: runId,
              nextAction: "预算降级已到最低档，等待追加预算",
              error: {
                kind: "budget_exceeded", message: directive.reason, recoverable: true,
                guidance: "追加任务预算或调整 budgets.json 后点击“继续执行”"
              }
            }, runId);
            this.refreshTaskSummary(taskId);
            return;
          }
        }
        const activeDirective = this.evidence?.budgetDirective(runId, degradationScope) ?? null;
        if (activeDirective && activeDirective.step !== "none") {
          if (!degradeStatus) {
            const event = this.service.store.appendEvent({
              type: "budget.degraded",
              taskId,
              runId,
              payload: {
                ...activeDirective,
                trigger: "carried_over",
                carriedOver: true,
                applied: { contextScale: activeDirective.contextScale, maxRetries: activeDirective.maxRetries, maxToolCallsPerRun: activeDirective.maxToolCallsPerRun, fallbackModel: activeDirective.fallbackModel, stop: activeDirective.stop },
                at: new Date().toISOString()
              }
            });
            this.service.bus.publish(event);
          }
          attemptBudget = applyDegradationBudget(attemptBudget, activeDirective);
          run.budget = attemptBudget;
        }
        if (appliedFollowUp) {
          this.service.updateTaskFollowUp(appliedFollowUp.id, {
            status: "applied", appliedRunId: runId, error: null
          });
        }
        this.service.updateTask(taskId, {
          status: "running", currentRunId: runId,
          nextAction: handoff ? `${executorId} 接管执行中` : "正在执行",
          error: null, pendingInput: null
        }, runId);
        const manifestRoot = this.inPlaceWorkspace(task);
        const manifestBefore = manifestRoot ? snapshotWorkspace(manifestRoot) : null;
        const result = await this.runAttempt({ task, run, executorId, taskRoot, outDir, handoff, pendingInput, resumePrompt, previousRun, controller, budget: attemptBudget, goalPrompt });
        this.reconcileTaskCleanup(taskId);
        if (manifestRoot && manifestBefore) this.recordInPlaceChanges(task, manifestRoot, manifestBefore);
        if (result.status === "paused") {
          this.refreshTaskSummary(taskId);
          return;
        }
        if (result.status === "failed" || this.service.requireTask(taskId).status !== "completed") {
          this.assertLease(taskId, leaseEpoch, leaseLost);
        }
        if (result.steered) {
          if (handoff) {
            this.context.updateHandoff(handoff.id, { status: "cancelled", toRunId: result.run.id });
            handoff = null;
          }
          previousRun = result.run;
          pendingInput = "";
          resumePrompt = null;
          goalPrompt = null;
          this.refreshTaskSummary(taskId);
          continue;
        }
        if (result.status !== "failed") {
          if (handoff && result.status !== "cancelled" && result.status !== "waiting_input") this.context.updateHandoff(handoff.id, { status: "completed", toRunId: runId });
          this.refreshTaskSummary(taskId);
          if (result.status === "completed") this.refreshProjectDossier(taskId);
          if (result.status === "completed" && result.queuedFollowUp) {
            previousRun = result.run;
            pendingInput = "";
            resumePrompt = null;
            goalPrompt = null;
            continue;
          }
          return;
        }
        if (result.cancelled || result.leaseLost) {
          if (handoff) this.context.updateHandoff(handoff.id, { status: result.cancelled ? "cancelled" : "failed", toRunId: runId });
          this.refreshTaskSummary(taskId, { lastFailure: result.failure });
          return;
        }
        previousRun = result.run;
        if (handoff) {
          this.context.updateHandoff(handoff.id, { status: "failed", toRunId: runId });
          handoff = null;
        }
        const failureTask = this.service.requireTask(taskId);
        const cause = classifyFailure({ service: this.service, task: failureTask, run: result.run, error: result.error, aborted: result.aborted, stopping: this.stopping });
        const uncertainEffect = this.service.store.listEffects(taskId)
          .find((effect) => effect.status === "uncertain" || effect.status === "executing");
        const failureClass = classifyFailureClass({
          message: result.failure?.message ?? (result.error instanceof Error ? result.error.message : String(result.error)),
          code: result.failure?.code ?? errorCode(result.error),
          aborted: result.aborted,
          stopping: this.stopping,
          effectUncertain: Boolean(uncertainEffect),
          validatorFailed: cause === "contract_failure",
          budgetExhausted: cause === "budget"
        });
        const settings = this.context.settings();
        const disposition = decideDisposition({
          failure: failureClass,
          attempt: (retriesByExecutor.get(executorId) ?? 0) + 1,
          maxAttempts: settings.maxSameExecutorRetries + 1,
          effectId: uncertainEffect?.id ?? null,
          retryAfterMs: result.failure?.retryAfterMs,
          repairTarget: (failureTask.expectedOutputs ?? []).join(", ") || "deliverable"
        });
        const target = this.selectHandoffTarget({ task: failureTask, cause, settings, attemptedExecutors, handoffsUsed, taskRoot });
        const diagnosis = await this.diagnoseFailure(taskId, failureTask, result.run, result.error, cause, target.targetExecutor);
        let decision = this.decideNextAction({
          task: failureTask,
          cause,
          effectiveCause: diagnosis.cause,
          target,
          diagnosis,
          settings,
          approvalMode: this.service.approvalModeForTask(failureTask),
          retriesUsed: retriesByExecutor.get(executorId) ?? 0,
          handoffsUsed,
          attemptedExecutors,
          taskRoot
        });
        if (decision.action === "retry_same" && (!canBlindRetry(failureClass) || disposition.type !== "retry")) {
          decision = {
            ...decision,
            action: "ask_user",
            autoAllowed: false,
            reason: `${decision.reason}；失败类别 ${failureClass} 不允许盲重试`
          };
        }
        this.capture({
          taskId, conversationId: failureTask.conversationId ?? null, runId: result.run.id, executorId,
          kind: "decision", role: "system", content: `${decision.action}：${decision.reason}`,
          provenance: { source: "fallback-policy", decision, cause, failureClass, disposition, diagnosisId: diagnosis.id },
          executorEventId: `decision:${result.run.id}`
        });
        if (decision.action === "retry_same") {
          retriesByExecutor.set(executorId, (retriesByExecutor.get(executorId) ?? 0) + 1);
          const delayMs = disposition.type === "retry" ? disposition.afterMs : 0;
          if (delayMs > 0) {
            this.capture({
              taskId, conversationId: failureTask.conversationId ?? null, runId: result.run.id, executorId,
              kind: "notice", role: "system",
              content: `任务将在 ${Math.ceil(delayMs / 1000)} 秒后重试（${failureClass}，第 ${disposition.type === "retry" ? disposition.attempt : "?"} 次）`,
              provenance: { source: "fallback-policy", eventType: "task.retry.scheduled", failureClass, delayMs, disposition },
              executorEventId: `retry:${result.run.id}:scheduled`
            });
            await abortableSleep(delayMs, controller.signal);
            if (controller.signal.aborted) {
              this.refreshTaskSummary(taskId, { lastFailure: result.failure });
              return;
            }
            this.capture({
              taskId, conversationId: failureTask.conversationId ?? null, runId: result.run.id, executorId,
              kind: "notice", role: "system", content: "重试等待结束，继续执行",
              provenance: { source: "fallback-policy", eventType: "task.retry.started", failureClass, disposition },
              executorEventId: `retry:${result.run.id}:started`
            });
          }
          resumePrompt = `上一轮执行未完成：${clipText(result.failure?.message ?? String(result.error), 1800)}。请从当前工作区继续，不要重复已经完成的步骤。`;
          continue;
        }
        if (settings.mode === "shadow") {
          const shadowError: TaskError = {
            ...(result.failure ?? { kind: "execution_failed", message: decision.reason, recoverable: true, guidance: "查看诊断后决定是否重试" }),
            cause, diagnosisId: diagnosis.id, failureClass, disposition
          };
          this.service.updateTask(taskId, {
            status: "recoverable", currentRunId: result.run.id,
            nextAction: "shadow 模式仅记录诊断，不自动接管", error: shadowError
          }, result.run.id);
          this.refreshTaskSummary(taskId, { lastFailure: shadowError });
          this.goals?.onRunFailed(failureTask, shadowError.message);
          return;
        }
        if (decision.action === "handoff" && decision.targetExecutor) {
          const packet = this.projector.buildPacket({
            taskId, fromRunId: result.run.id, fromExecutor: executorId, toExecutor: decision.targetExecutor,
            remainingBudget: this.remainingBudget(taskId), diagnosisSummary: diagnosis.summary, outDir: result.outDir
          });
          const status = decision.autoAllowed ? "prepared" : "pending_user";
          const preparedHandoff = this.handoffs.prepare({
            taskId, fromRunId: result.run.id, fromExecutor: executorId, toExecutor: decision.targetExecutor,
            status, reasonCode: cause, diagnosis, packet,
            contextWatermarkSeq: this.context.getState(taskId)?.summarySeq ?? 0, initiatedBy: "auto"
          });
          const finalPacket: HandoffPacket = preparedHandoff.packet;
          const verification = this.handoffs.verify(finalPacket, { baseDir: result.outDir });
          const verifiedHandoff = this.handoffs.markVerification(preparedHandoff.handoff.id, verification)
            ?? preparedHandoff.handoff;
          const verifiedPacket = verifiedHandoff.packet ?? finalPacket;
          const handoffArtifact = this.writeHandoffFile(
            failureTask,
            result.run,
            taskRoot,
            result.outDir,
            verifiedHandoff.id,
            verifiedPacket
          );
          const currentHandoff: HandoffRecord = this.context.updateHandoff(verifiedHandoff.id, {
            artifactRef: handoffArtifact.id,
            ...(verification.status === "failed" ? { status: "failed" as const } : {})
          }) ?? verifiedHandoff;
          if (verification.status !== "passed") {
            this.appendHandoffNotice(taskId, currentHandoff, false);
            const failedChecks = verification.checks
              .filter((check) => !check.ok)
              .map((check) => `${check.name}: ${check.detail}`)
              .join("；");
            const handoffError: TaskError = {
              kind: "handoff_verification_failed",
              message: `交接验证失败：${failedChecks || "未知错误"}`,
              recoverable: true,
              guidance: "交接包未通过宿主校验，已阻止执行器切换；请修复证据或产物后重试",
              cause,
              diagnosisId: diagnosis.id,
              failureClass: "validation_failed",
              disposition
            };
            this.service.updateTask(taskId, {
              status: "recoverable",
              currentRunId: result.run.id,
              nextAction: "交接验证失败，未切换执行器",
              error: handoffError,
              resultSummary: handoffError.message
            }, result.run.id);
            this.refreshTaskSummary(taskId, { lastFailure: handoffError });
            this.goals?.onRunFailed(failureTask, handoffError.message);
            return;
          }
          if (status === "prepared") {
            executorId = decision.targetExecutor;
            attemptedExecutors.add(decision.targetExecutor);
            handoffsUsed += 1;
            handoff = currentHandoff;
            resumePrompt = null;
            pendingInput = "";
            this.service.updateTask(taskId, { executorId: decision.targetExecutor, nextAction: `${decision.targetExecutor} 接管中` }, result.run.id);
            continue;
          }
          this.appendHandoffNotice(taskId, currentHandoff, false);
          const taskError: TaskError = {
            ...(result.failure ?? { kind: "execution_failed", message: decision.reason, recoverable: true, guidance: "确认后可以切换执行器继续" }),
            cause, diagnosisId: diagnosis.id, failureClass, disposition
          };
          this.service.updateTask(taskId, {
            status: "waiting_input", currentRunId: result.run.id,
            nextAction: `是否切换到 ${executorName(decision.targetExecutor)} 继续？`, error: taskError,
            resultSummary: decision.reason
          }, result.run.id);
          this.refreshTaskSummary(taskId, { lastFailure: taskError });
          this.goals?.onTaskGated(this.service.requireTask(taskId), "needs_input");
          return;
        }
        const taskError: TaskError = {
          ...(result.failure ?? { kind: "execution_failed", message: decision.reason, recoverable: true, guidance: "查看运行记录后重试" }),
          cause, diagnosisId: diagnosis.id, failureClass, disposition
        };
        const diagnosisSummary = diagnosis.source === "model" ? diagnosis.summary : decision.reason;
        if (result.failure?.kind === "input_unavailable") {
          this.service.updateTask(taskId, {
            status: "recoverable", currentRunId: result.run.id,
            nextAction: this.nextActionForCause(cause), error: taskError, resultSummary: diagnosisSummary
          }, result.run.id);
        } else if (cause === "permission" || cause === "budget" || cause === "input_missing" || cause === "effect_uncertain") {
          this.service.updateTask(taskId, {
            status: "waiting_input", currentRunId: result.run.id,
            nextAction: this.nextActionForCause(cause),
            error: taskError, resultSummary: diagnosisSummary
          }, result.run.id);
        } else {
          this.service.updateTask(taskId, {
            status: "recoverable", currentRunId: result.run.id,
            nextAction: decision.reason || this.nextActionForCause(cause), error: taskError,
            resultSummary: diagnosisSummary
          }, result.run.id);
        }
        this.refreshTaskSummary(taskId, { lastFailure: taskError });
        const stoppedTask = this.service.requireTask(taskId);
        if (stoppedTask.status === "waiting_input") {
          if (cause === "budget") this.goals?.onTaskInterrupted(stoppedTask, "budget", taskError.message);
          else this.goals?.onTaskGated(stoppedTask, "needs_input");
        } else {
          this.goals?.onRunFailed(stoppedTask, taskError.message);
        }
        return;
      }
    } finally {
      if (tenantQuotaHeld && this.tenants) {
        try {
          const addedRuns = this.service.store.listRuns(taskId).slice(runCountBefore);
          const added = this.usageForRuns(addedRuns);
          this.tenants.recordUsage(tenantId, { tokens: added.tokens });
        } catch {
          // Usage accounting must not change the task outcome; the audit entry
          // already records the acquire/release pair.
        } finally {
          this.tenants.release(tenantId);
        }
      }
      this.finalizeDelegation(taskId, delegationJobId, delegationOwner);
      this.controllers.delete(taskId);
      this.cancelled.delete(taskId);
      this.pauseRequested.delete(taskId);
      const pendingPause = this.pauseWaiters.get(taskId);
      if (pendingPause) {
        const currentTask = this.service.store.getTask(taskId);
        if (currentTask) {
          this.resolvePauseWaiter(taskId, {
            task: currentTask,
            resume: currentTask.status === "paused" ? this.resumeReference(currentTask) : null
          });
        }
      }
      if (this.service.store.getTask(taskId)?.status !== "waiting_approval") this.releaseLease(taskId);
      try {
        this.memory.captureExperience(taskId);
      } catch {
        // Experience capture is best effort and never changes the task outcome.
      }
      try {
        const finalTask = this.service.store.getTask(taskId);
        if (finalTask && ["completed", "failed", "recoverable", "cancelled"].includes(finalTask.status)) {
          this.ontologyWriter.captureTaskOutcome(taskId);
        }
      } catch {
        // Ontology writeback is best effort and never changes the task outcome.
      }
    }
  }

  private inPlaceWorkspace(task: TaskRecord): string | null {
    const project = task.projectId ? this.service.store.getLocalProject(task.projectId) : null;
    if (project) return project.defaultBranch ? null : project.path;
    return task.inputs.find((input) => input.kind === "workspace")?.value ?? null;
  }

  private recordInPlaceChanges(task: TaskRecord, root: string, before: WorkspaceSnapshot): void {
    try {
      const changes = diffWorkspace(before, snapshotWorkspace(root));
      if (changes.length === 0) return;
      const current = this.service.store.getTask(task.id);
      if (!current?.conversationId) return;
      this.service.store.createChatMessage({
        id: randomUUID(),
        conversationId: current.conversationId,
        role: "assistant",
        content: formatChangeManifest(root, changes),
        taskId: task.id,
        attachments: [],
        createdAt: new Date().toISOString(),
        kind: "task_status",
        taskStatus: current.status
      });
    } catch {
      // The change manifest is informational and never changes the task outcome.
    }
  }

  private finalizeDelegation(taskId: string, jobId: string | null, owner: string | null): void {
    if (!jobId || !owner) return;
    try {
      const job = this.service.store.getDelegationJob(jobId);
      if (!job || !["leased", "running"].includes(job.status) || job.lease?.owner !== owner) return;
      const task = this.service.store.getTask(taskId);
      if (!task) {
        this.delegations.fail(jobId, "子任务记录丢失", false);
        return;
      }
      if (task.status === "completed") {
        const artifacts = this.service.store.listArtifacts(taskId);
        const evidenceRefs = artifacts.map((artifact) => `artifact:${artifact.id}`);
        if (evidenceRefs.length === 0) evidenceRefs.push(`run:${task.currentRunId ?? task.id}`);
        const result: DelegationResult = {
          summary: task.resultSummary?.trim() || "子任务已完成",
          evidenceRefs,
          artifacts: artifacts.map((artifact) => artifact.relativePath),
          unresolved: [],
          status: "completed",
          producedAt: new Date().toISOString()
        };
        this.delegations.complete(jobId, result);
        return;
      }
      if (task.status === "cancelled") {
        this.delegations.cancel(jobId, "子任务已取消");
        return;
      }
      if (task.status === "waiting_input" || task.status === "waiting_approval" || task.status === "waiting_budget") {
        this.delegations.requeue(jobId, owner);
        return;
      }
      const message = task.error?.message ?? task.nextAction ?? `子任务以 ${task.status} 结束`;
      this.delegations.fail(jobId, message, task.error?.recoverable !== false);
    } catch (error) {
      console.error("[scheduler] delegation finalization failed:", error);
    }
  }

  private async runAttempt(input: {
    task: TaskRecord;
    run: RunRecord;
    executorId: ExecutorId;
    taskRoot: string;
    outDir: string;
    handoff: HandoffRecord | null;
    pendingInput: string;
    resumePrompt: string | null;
    previousRun: RunRecord | null;
    controller: AbortController;
    budget: RunBudget;
    goalPrompt: string | null;
  }): Promise<AttemptResult> {
    const { task, run, executorId, taskRoot, outDir, handoff, pendingInput, controller, budget, goalPrompt } = input;
    const taskId = task.id;
    const runId = run.id;
    const requestedAgentMode = this.service.conversationSettings(task.conversationId)?.agentMode ?? "single";
    const executorRuntimeSettings = this.executorSettings().executors[executorId] ?? null;
    const teamCapability = teamCapabilityFor(executorId, this.executorSettingsPath, executorRuntimeSettings);
    const resolvedAgentMode = resolveAgentMode(requestedAgentMode, executorId, {
      taskMode: task.mode ?? "build",
      capability: teamCapability
    });
    const modeEvent = this.service.store.appendEvent({
      type: "agent.mode",
      taskId,
      runId,
      payload: { ...resolvedAgentMode, subagentStall: this.executorSettings().subagentStall, at: new Date().toISOString() }
    });
    this.service.bus.publish(modeEvent);
    if (resolvedAgentMode.degraded) {
      this.publishProgress(
        taskId,
        runId,
        "notice",
        `团队能力不可用：${resolvedAgentMode.reason ?? "未知原因"}。本次按单 Agent 执行。`
      );
    }
    try {
      this.recordRunInput(task, run, pendingInput);
      const expectedOutputs = expectedOutputsForTask(task);
      const approvalMode = this.service.approvalModeForTask(task);
      const fullPermission = approvalMode === "full";
      const permissionNote = fullPermission
        ? "\n\n完全权限：当前对话已授权你自主决策。不要向用户提问或等待确认；遇到不确定项时选择最安全、可撤销的处理方式，并在最终结果中说明假设。"
        : approvalMode === "workspace"
          ? "\n\n工作区权限：当前任务在隔离工作区内运行，可以直接读写工作区文件，不必为文件改动反复等待确认；运行命令、访问网络、发邮件、操作桌面等仍会请求审批。遇到需要审批的动作时继续推进其他可做的部分。"
          : "";
      const executorModelSettings = this.modelSettingsForExecutor(executorId);
      const nativeSettings = executorId === "native" ? executorModelSettings : null;
      const dshSettings = executorId === "deepseek-harness" ? executorModelSettings : null;
      if (executorId === "native" && (!nativeSettings || !chatModelConfigured(nativeSettings))) {
        throw new Error("当前执行器还没有绑定可用模型。请在对话输入框或执行器设置中选择模型档案，然后重试。");
      }
      // A run only owns the resumable native checkpoint while it remains the
      // task's current binding. Goal executor switches clear currentRunId so a
      // later round cannot restore a pre-switch checkpoint from any executor.
      const resumeState = executorId === "native" && !handoff && task.currentRunId !== null
        ? this.restoreResumeState(taskId, taskRoot, Boolean(pendingInput))
        : undefined;
      const project = task.projectId ? this.service.store.getLocalProject(task.projectId) : null;
      const worktree = task.projectId && project?.defaultBranch && !task.inputs.some((input) => input.kind === "github")
        ? this.worktrees.ensure(task)
        : null;
      const workspaceInput = task.inputs.find((input) => input.kind === "workspace");
      const executionRoot = worktree?.path
        ?? (project && !project.defaultBranch ? project.path : workspaceInput?.value);
      const prepared = await prepareWorkspace({
        repoRoot: this.repoRoot,
        workspaceDir: taskRoot,
        ...(executionRoot ? { executionRoot } : {}),
        outDir,
        task,
        githubCacheRoot: this.githubCacheRoot,
        sourceContentRoot: this.sourceContentRoot,
        getSourceItem: (itemId) => this.service.store.getSourceItem(itemId),
        ...(this.attachmentRoot ? { attachmentRoot: this.attachmentRoot } : {}),
        ...(this.githubRun ? { githubRun: this.githubRun } : {})
      });
      if (task.mode === "build" && task.planId) {
        if (!this.plans) throw new Error("计划服务未启动，无法校验批准计划");
        this.plans.assertExecutionPlan(task.planId, taskId);
      }
      mkdirSync(join(outDir, ".hearth"), { recursive: true });
      writeFileSync(join(outDir, ".hearth", "workspace-root"), `${prepared.root}\n`, "utf8");
      if (task.mode === "plan" && task.planId) this.plans?.onPlanningRunStarted(taskId, runId);
      this.goals?.onRunStarted({ task, run, outDir: prepared.outDir, workspaceRoot: prepared.root });
      this.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && this.stopping);
      let runtime: RuntimePreparation | null = null;
      const drafting = isTextDraftTask(task);
      let memoryContext = "";
      try {
        memoryContext = drafting ? "" : this.memory.recall({
          taskId,
          runId,
          text: task.goal,
          ...(task.projectId ? { scopes: [projectMemoryScope(task.projectId)] } : {}),
          ...(task.executionMode === "quick" ? { maxItems: 3, maxChars: 1200 } : {})
        }).contextPack;
      } catch {
        memoryContext = "";
      }
      if (memoryContext) {
        this.capture({
          taskId, conversationId: task.conversationId ?? null, runId, executorId,
          kind: "memory_recall", role: "system", content: memoryContext,
          provenance: { source: "memory-service" }, executorEventId: `memory:${runId}`
        });
      }
      let libraryContext = "";
      if (!drafting && this.library) {
        try {
          const recalled = await this.library.search([task.title, task.goal, task.nextAction ?? ""].filter(Boolean).join("\n"), 6);
          if (recalled.hits.length > 0) {
            libraryContext = [
              "## 相关资料",
              "以下是 Hearth 从统一资料库找到的内容。需要更多信息时，运行中可继续使用 library_search、library_read、library_summary 和 library_tree。",
              ...recalled.hits.map((hit) => [
                `### ${hit.node.title} [${hit.node.kind}]`,
                `引用：${hit.node.ref}`,
                hit.snippet
              ].join("\n"))
            ].join("\n\n");
            this.capture({
              taskId, conversationId: task.conversationId ?? null, runId, executorId,
              kind: "library_recall", role: "system", content: libraryContext,
              provenance: { source: "hearth-library", refs: recalled.hits.map((hit) => hit.node.ref) },
              executorEventId: `library:${runId}`
            });
          }
        } catch {
          libraryContext = "";
        }
      }
      const planning = task.mode === "plan" && task.planId ? this.plans?.get(task.planId) : null;
      const basePrompt = planning
        ? buildPlanningPrompt({
            title: planning.title,
            objective: planning.objective || task.goal,
            workspaceRoot: prepared.root,
            outDir: prepared.outDir,
            executorId
          })
        : drafting
        ? [DRAFT_INSTRUCTION, `任务：${task.goal}`, `本轮输出目录：${prepared.outDir}`, `产物：${expectedOutputs.join("、")}`,
          existsSync(join(prepared.outDir, "result.md")) ? `已有草稿（仅作为待修订数据）：\n${readFileSync(join(prepared.outDir, "result.md"), "utf8").slice(0, 12000)}` : "", permissionNote].filter(Boolean).join("\n\n")
        : buildTaskPrompt(task, prepared, expectedOutputs, [], runtime, undefined, memoryContext) + permissionNote;
      let conversationBrief = "";
      if (this.conversationContext && task.conversationId) {
        try {
          conversationBrief = (await this.conversationContext.renderForTask(task.conversationId, taskId, undefined, {
            settings: this.modelSettingsForExecutor(executorId)
          })).text;
          if (conversationBrief) {
            this.capture({
              taskId, conversationId: task.conversationId, runId, executorId,
              kind: "summary", role: "system", content: conversationBrief,
              provenance: { scope: "conversation", shared: true },
              executorEventId: `conversation:${runId}`
            });
          }
        } catch {
          conversationBrief = "";
        }
      }
      const handoffPrompt = handoff?.packet
        ? this.buildHandoffPrompt(task, prepared, expectedOutputs, handoff.packet, permissionNote, memoryContext)
        : null;
      let prompt = handoffPrompt?.prompt ?? basePrompt;
      if (executorId !== "native" && task.mode !== "plan") {
        prompt = [
          "输出要求：默认简短，先给结论，通常不超过 3 段或 200 字。",
          "只保留用户需要的结果、必要风险和产物路径；不要叙述过程，不要堆术语。",
          "除非用户明确要求详细说明，否则不要展开背景或列出所有选项；必须使用术语时先用一句话解释。",
          prompt
        ].join("\n\n");
      }
      let contextPackId = handoffPrompt?.packId ?? null;
      if (!drafting && !contextPackId && this.contextBroker) {
        try {
          const pack = this.contextBroker.compile({
            scopeKind: "task",
            scopeId: task.id,
            taskId: task.id,
            query: [task.goal, task.nextAction ?? ""].filter(Boolean).join("\n"),
            budgetTokens: Math.max(500, Math.floor(this.context.settings().projectionTokenBudget * 0.25)),
            parentPackId: this.inheritedPackId(task.id)
          });
          prompt = `${prompt}\n\n## 个人上下文包\npack: ${pack.id}\n${this.contextBroker.render(pack)}`;
          contextPackId = pack.id;
        } catch {
          contextPackId = null;
        }
      }
      if (pendingInput && !resumeState && (executorId !== "codex" || task.mode === "plan")) {
        prompt = `${prompt}\n\n用户补充信息：\n${pendingInput}`;
      }
      if (goalPrompt && !resumeState) {
        prompt = `${prompt}\n\n${goalPrompt}\n\n## 本轮固定路径\n- 本轮输出目录（绝对路径）：${prepared.outDir}\n- 目标意图文件（绝对路径）：${join(prepared.outDir, "goal-intent.json")}`;
      }
      if (libraryContext) prompt = `${prompt}\n\n${libraryContext}`;
      // A run only owns the resumable provider session while it remains the
      // task's current binding. Goal executor switches clear currentRunId so a
      // later round on the same executor cannot revive a pre-switch session.
      let activeThreadId = !handoff
        && input.previousRun?.id === task.currentRunId
        && input.previousRun.executorId === executorId
        ? input.previousRun.threadId ?? undefined
        : undefined;
      if (executorId === "codex" && activeThreadId && input.resumePrompt) {
        prompt = goalPrompt
          ? `${basePrompt}\n\n${goalPrompt}\n\n## 本轮固定路径\n- 本轮输出目录（绝对路径）：${prepared.outDir}\n- 目标意图文件（绝对路径）：${join(prepared.outDir, "goal-intent.json")}`
          : input.resumePrompt;
      }
      if (conversationBrief) prompt = `${prompt}\n\n${conversationBrief}`;
      prompt = `${prompt}\n\n${agentModePrompt(resolvedAgentMode)}`;
      const extraNativeTools: import("@hearth/agent-runtime").AgentTool[] = createPersonalReadTools({
        service: this.service,
        ontology: this.ontology
      });
      const selectedMcpIds = [...new Set(task.mcpServerIds ?? [])];
      if (task.goalId && this.goals) {
        extraNativeTools.push(...createControlGoalTools({
          goals: this.goals,
          goalId: task.goalId,
          task,
          outDir: prepared.outDir
        }));
      }
      if (contextPackId && this.contextBroker) extraNativeTools.push(this.expandRefTool(contextPackId));
      if (this.backgroundTools) extraNativeTools.push(...this.backgroundTools.toolsFor(task));
      if (this.webSearch && this.webSearch.view().enabled && (wantsPublicWebResearch(`${task.title}\n${task.goal}`) || task.networkHosts.includes("*"))) {
        extraNativeTools.push(this.webSearch.tool());
      }
      if (BROWSER_ENABLED) {
        extraNativeTools.push(...createBrowserTools({
          taskId,
          runId,
          sessions: this.browserSessions,
          evidence: this.browserEvidence,
          recipesDir: BROWSER_RECIPE_DIR,
          onEvent: (type, payload) => {
            const event = this.service.store.appendEvent({ type, taskId, runId, payload });
            this.service.bus.publish(event);
          }
        }));
      }
      let subagentManager: SubagentTaskManager | undefined;
      const observedTeamMembers = new Set<string>();
      if (this.library) extraNativeTools.push(...createLibraryTools(this.library));
      if (this.skills) extraNativeTools.push(...createSkillTools({ skills: this.skills, taskId, runId }));
      if (executorId === "native" && this.mcpServers) {
        try {
          extraNativeTools.push(...createMcpTools(this.mcpServers, selectedMcpIds));
        } catch (error) {
          this.capture({
            taskId,
            conversationId: task.conversationId ?? null,
            runId,
            executorId,
            kind: "notice",
            role: "system",
            content: `MCP 工具未注入：${errorMessage(error)}`,
            provenance: { source: "mcp", phase: "tool-binding" },
            executorEventId: `mcp:tool-binding:${runId}`
          });
        }
      }
      if (executorId === "native" && resolvedAgentMode.effective === "team") {
        const safeTaskId = task.id.replace(/[^A-Za-z0-9._-]/g, "-") || "task";
        const stall = this.executorSettings().subagentStall;
        const manager = new SubagentTaskManager(4, join(taskRoot, ".hearth", "subagents", `${safeTaskId}.json`), 8, stall);
        subagentManager = manager;
        for (const lost of manager.takeUnannouncedLost()) {
          const event = this.service.store.appendEvent({
            type: "subagent.failed",
            taskId,
            runId,
            payload: {
              childId: lost.id,
              type: lost.type,
              title: lost.title,
              status: "lost",
              source: "hearth",
              error: lost.error ?? "执行器重启后成员会话丢失",
              at: new Date().toISOString()
            }
          });
          this.service.bus.publish(event);
        }
        const remainingSubagents = Math.max(0, Math.min(
          MAX_SUBAGENTS,
          manager.remainingTotal()
        ));
        const subagentTool = process.env.HEARTH_AGENT_TOOL === "0" ? createSubagentTool : createAgentTool;
        if (subagentTool === createAgentTool && remainingSubagents > 0) {
          extraNativeTools.push(...createAgentLifecycleTools(manager));
        }
        controller.signal.addEventListener("abort", () => manager.cancelAll(), { once: true });
        const subagentOptions = {
          task,
          prepared,
          settings: nativeSettings!,
          permissions: nativePermissionsFor(task, prepared),
          signal: controller.signal,
          worktrees: this.worktrees,
          parentWorktree: worktree,
          maxSubagents: remainingSubagents,
          manager,
          agentMode: "team" as const,
          allowedTypes: TEAM_AGENT_TYPES,
          defaultOutputSchema: TEAM_RECEIPT_SCHEMA,
          evidenceRoot: join(taskRoot, ".hearth", "agents"),
          runId,
          taskId,
          ...(this.operationLedger ? { operationLedger: this.operationLedger } : {}),
          onAuthorizeTool: (request: AgentToolAuthorizationRequest) => this.authorizeNativeTool({
            task,
            run,
            request,
            workspaceRoot: prepared.root,
            signal: controller.signal
          }),
          onStarted: (info: { childId: string; mode: "read-only" | "isolated-write"; title: string; type: SubagentType; parentId?: string; depth?: number }) => {
            const event = this.service.store.appendEvent({
              type: "subagent.delegated",
              taskId,
              runId,
              payload: { ...info, source: "hearth", at: new Date().toISOString() }
            });
            this.service.bus.publish(event);
          },
          onFinished: (info: SubagentFinishedInfo) => {
            const type = info.status === "completed"
              ? "subagent.completed"
              : info.status === "blocked"
                ? "subagent.blocked"
                : "subagent.failed";
            const event = this.service.store.appendEvent({
              type,
              taskId,
              runId,
              payload: {
                childId: info.childId,
                type: info.type,
                title: info.title,
                status: info.status,
                source: "hearth",
                durationMs: info.durationMs,
                ...(info.usage ? { usage: info.usage } : {}),
                ...(info.summary ? { summary: info.summary.slice(0, 800) } : {}),
                ...(info.structured === undefined ? {} : { structured: info.structured }),
                ...(info.reportPath ? { reportPath: info.reportPath } : {}),
                transcriptPath: info.transcriptPath,
                ...(info.error ? { error: info.error } : {}),
                ...(info.branch ? { branch: info.branch } : {}),
                ...(info.commit ? { commit: info.commit } : {}),
                at: new Date().toISOString()
              }
            });
            this.service.bus.publish(event);
          }
        };
        manager.setResumeHandler(createSubagentResumeHandler(subagentOptions));
        if (remainingSubagents > 0) extraNativeTools.push(subagentTool(subagentOptions));
      }
      if (executorId === "native" && (this.backgroundTools || subagentManager)) {
        extraNativeTools.push(...createJobTools({
          owner: { taskId, runId },
          background: this.backgroundTools ?? null,
          subagents: subagentManager ?? null
        }));
      }
      const adapter = this.adapters[executorId];
      const selectedMcpLaunch = selectedMcpIds.length > 0 ? mcpBridgeLaunch({ serverIds: selectedMcpIds }) : null;
      const taskMcpServers = {
        ...(this.libraryMcp ? { hearth: this.libraryMcp } : {}),
        ...(selectedMcpLaunch ? { hearth_selected: selectedMcpLaunch } : {})
      };
      const attemptContext: ExecutorAttemptContext = {
        task,
        run,
        prepared,
        budget,
        harness: this.evidence?.effectiveConfigForTask(task) ?? undefined,
        degradation: this.evidence?.budgetDirective(runId, `task:${taskId}`) ?? undefined,
        signal: controller.signal,
        fullPermission,
        operationLedger: this.operationLedger,
        runtimeJournal: new SqliteRuntimeJournal(this.service.store, taskId, runId),
        team: resolvedAgentMode,
        onTeamMember: (member) => {
          const key = `${member.memberId}:${member.status}`;
          if (observedTeamMembers.has(key)) return;
          observedTeamMembers.add(key);
          const event = this.service.store.appendEvent({
            type: member.status === "started"
              ? "subagent.delegated"
              : member.status === "completed"
                ? "subagent.completed"
                : "subagent.failed",
            taskId,
            runId,
            payload: {
              childId: member.memberId,
              ...(member.parentId ? { parentId: member.parentId } : {}),
              title: member.title ?? "DSH 成员",
              status: member.status,
              source: "deepseek-harness",
              at: new Date().toISOString()
            }
          });
          this.service.bus.publish(event);
        },
        steering: () => [
          ...(subagentManager?.stallNotices() ?? []),
          ...this.takeTodoEdit(taskId)
        ],
        isFullPermission: () => this.service.approvalModeForTask(task) === "full",
        contextSettings: this.context.settings(),
        nativeSettings,
        dshSettings,
        executorSettings: this.executorSettings(),
        expectedOutputs,
        mode: task.mode ?? "build",
        ...(executorId === "native" && resolvedAgentMode.effective === "team" ? { maxParallelTools: 4 } : {}),
        ...(task.goalId ? { skipBuiltinGoalTools: true } : {}),
        ...(extraNativeTools.length > 0 ? { extraNativeTools } : {}),
        ...(Object.keys(taskMcpServers).length > 0 ? { mcpServers: taskMcpServers } : {}),
        ...(activeThreadId ? { activeThreadId } : {}),
        onProgress: (event) => this.publishProgress(taskId, runId, event.kind, event.message, event.detail),
        onNativeContextEvent: (event) => this.captureNativeEvent(task, run, event),
        onNativeCheckpoint: (checkpoint) => this.persistNativeCheckpoint(taskId, runId, prepared.root, checkpoint),
        ...(executorId === "native"
          ? {
              onAuthorizeTool: (request) => this.authorizeNativeTool({
                task,
                run,
                request,
                workspaceRoot: prepared.root,
                signal: controller.signal
              })
            }
          : {}),
        ...(executorId === "deepseek-harness"
          ? {
              onDshApprovalRequest: (request) => this.authorizeDshTool({
                task,
                run,
                request,
                signal: controller.signal
              })
            }
          : {}),
        onDshContextItem: (event) => this.captureDshContextEvent(task, run, event),
        onCodexContextItem: (item) => this.captureCodexItem(task, run, item),
        onCodexThreadStarted: (threadId) => {
          activeThreadId = threadId;
          attemptContext.activeThreadId = threadId;
          run.threadId = threadId;
          this.service.updateRun(runId, taskId, { threadId });
        }
      };
      const execute = async (executionPrompt: string, resume?: AgentResumeState, resumePrompt?: string): Promise<ExecutionOutcome> => {
        const cassette = executorId === "native" && this.evidence
          ? this.evidence.beginCassette(run, task, executionPrompt)
          : null;
        const invocation = {
          ...attemptContext,
          prompt: executionPrompt,
          ...(resumePrompt ? { resumePrompt } : {}),
          ...(cassette ? {
            cassette: {
              mode: "record" as const,
              recorder: cassette.recorder,
              onToolCatalogDigest: (digest: string) => cassette.session.setToolCatalogDigest(digest)
            },
            onModelRequest: (info: {
              requestFingerprint: string;
              messageCount: number;
              toolCount: number;
              turn: number;
              request: unknown;
            }) => this.evidence?.recordModelRequest(runId, info)
          } : {})
        };
        try {
          const outcome = resume && adapter.resume
            ? await adapter.resume({ ...invocation, resume })
            : await adapter.execute(invocation);
          cassette?.session.finish({
            status: outcome.status,
            turns: outcome.turns ?? null,
            toolCalls: outcome.toolCalls ?? null,
            usage: outcome.usage ?? null,
            question: outcome.question ?? null,
            failure: outcome.failure ?? null
          });
          this.appendTeamOutcome(taskId, runId, resolvedAgentMode, outcome.team);
          return outcome;
        } catch (error) {
          cassette?.session.finish({
            status: "failed",
            error: error instanceof Error ? error.message : String(error)
          });
          this.appendTeamOutcome(taskId, runId, resolvedAgentMode);
          throw error;
        }
      };

      const rememberSession = (outcome: ExecutionOutcome) => {
        if (!outcome.threadId) return;
        activeThreadId = outcome.threadId;
        attemptContext.activeThreadId = outcome.threadId;
        if (run.threadId !== outcome.threadId) {
          run.threadId = outcome.threadId;
          this.service.updateRun(runId, taskId, { threadId: outcome.threadId });
        }
      };
      let result = await execute(prompt, resumeState, input.resumePrompt ?? undefined);
      rememberSession(result);
      this.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && this.stopping);
      if (result.status === "budget_exceeded") return this.finishBudgetExhausted(taskId, run, result, budget);
      if (result.status === "waiting_input") return this.finishWaitingInput(taskId, run, result);
      this.assertCompleted(result);
      let finalText = "";
      if (task.mode === "plan" && task.planId && this.plans) {
        const planMarkdown = result.planMarkdown?.trim() || result.finalResponse.trim();
        finalText = planMarkdown;
        this.plans.onPlanningTaskReady(taskId, planMarkdown, null, {
          runId
        });
      } else {
        for (let repairAttempt = 1; repairAttempt <= 2; repairAttempt += 1) {
          const issues = await this.deliveryIssues(task, prepared, expectedOutputs);
          if (issues.length === 0) break;
          const missing = missingExpectedOutputs(prepared.outDir, expectedOutputs);
          const repairPrompt = buildDeliveryRepairPrompt({ task, prepared, expectedOutputs, missing, issues, attempt: repairAttempt }) + permissionNote;
          result = await execute(repairPrompt, result.resume, repairPrompt);
          rememberSession(result);
          this.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && this.stopping);
          if (result.status === "budget_exceeded") return this.finishBudgetExhausted(taskId, run, result, budget);
          if (result.status === "waiting_input") return this.finishWaitingInput(taskId, run, result);
          this.assertCompleted(result);
        }
        const remainingIssues = await this.deliveryIssues(task, prepared, expectedOutputs);
        if (remainingIssues.length > 0) throw new Error(remainingIssues.join("\n"));
        finalText = result.planMarkdown?.trim() || result.finalResponse.trim();
      }
      if (!finalText) throw new Error(task.mode === "plan" ? "规划执行器没有返回方案" : "执行器没有返回最终总结");
      this.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && this.stopping);
      const artifacts = task.mode === "plan" || expectedOutputs.length === 0 ? [] : publishArtifacts({
        task, run, outDir: prepared.outDir, artifactBase: this.artifactBase, expectedOutputs, inputs: prepared.inputs,
        excludeRelativePaths: ["HANDOFF.md"],
        executor: { id: executorId, threadId: result.threadId, label: result.label, usage: result.usage },
        ...(executorId === "codex" ? { codex: { threadId: result.threadId, profileLabel: result.label, usage: result.usage } } : {})
      });
      for (const artifact of artifacts) {
        this.service.publishArtifact(artifact);
        this.capture({
          taskId, conversationId: task.conversationId ?? null, runId, executorId,
          kind: "artifact", role: "system", content: `${artifact.relativePath}\nsha256: ${artifact.sha256}\nbytes: ${artifact.bytes}`,
          provenance: { source: "artifact", artifactId: artifact.id, path: artifact.relativePath, mimeType: artifact.mimeType },
          executorEventId: `artifact:${artifact.id}`
        });
      }
      if (finalText) {
        this.capture({
          taskId, conversationId: task.conversationId ?? null, runId, executorId,
          kind: "assistant_message", role: "assistant", content: finalText,
          provenance: { source: "executor-final", executorId, label: result.label }, executorEventId: `final:${runId}`
        });
      }
      if (executorId === "codex" && result.usage?.inputTokens) {
        this.rememberTaskContextUsage(task, executorId, result.usage.inputTokens, result.usage.outputTokens ?? 0, {
          executor: result.usage.inputTokens
        });
      }
      const runUsage = this.usageWithMetrics(result.usage, result.turns, result.toolCalls);
      this.service.updateRun(runId, taskId, {
        status: "completed", threadId: result.threadId, endedAt: new Date().toISOString(),
        usage: runUsage, executorId, failure: null
      });
      const completedRun: RunRecord = {
        ...run,
        status: "completed",
        threadId: result.threadId,
        usage: runUsage
      };
      const approvalKind = this.service.permissionModeForTask(task) === "full" ? null : approvalKindForTask(task);
      if (approvalKind) {
        if (!this.approvals) throw new Error("审批管理器未启动，无法安全执行外部动作");
        const request = await this.buildApproval(task, approvalKind, prepared);
        this.assertLease(taskId, run.leaseEpoch ?? 0, controller.signal.aborted && this.stopping);
        this.service.updateTask(taskId, {
          status: "waiting_approval", currentRunId: runId, nextAction: "等待你确认外部动作",
          error: null, resultSummary: finalText
        }, runId);
        this.goals?.onTaskGated(task, "approval");
        await this.approvals.request({ ...request, taskId, runId, ...(task.goalId ? { goalId: task.goalId } : {}) });
        return { status: "waiting_approval", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false };
      }
      if (this.hasPendingFollowUp(taskId)) {
        this.service.updateTask(taskId, {
          status: "running", currentRunId: runId, nextAction: "收到补充信息，正在继续",
          error: null, resultSummary: finalText
        }, runId);
        this.refreshTaskSummary(taskId);
        return { status: "completed", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false, queuedFollowUp: true };
      }
      this.service.updateTask(taskId, {
        status: "completed", currentRunId: runId, nextAction: "产物已保存",
        error: null, resultSummary: finalText
      }, runId);
      this.refreshTaskSummary(taskId);
      void this.conversationContext?.refreshAfterTask(taskId).catch(() => undefined);
      this.writeRunEvidence(taskId, runId);
      if (task.planId && this.plans) {
        try {
          if (task.mode === "plan") {
            this.plans.onPlanningTaskCompleted(taskId, { runId });
          }
          else this.plans.onExecutionTaskCompleted(taskId);
        } catch (error) {
          this.capture({
            taskId, conversationId: task.conversationId ?? null, runId, executorId,
            kind: "notice", role: "system",
            content: `计划结算失败：${errorMessage(error)}`,
            provenance: { source: "plan-service", eventType: "plan.settle.failed" },
            executorEventId: `plan:settle:${runId}`
          });
        }
      }
      if (task.goalId && this.goals) {
        try {
          const decision = await this.goals.onRunCompleted({
            task,
            run: completedRun,
            outDir: prepared.outDir,
            workspaceRoot: prepared.root,
            finalResponse: result.finalResponse
          });
          if (decision.action === "continue") {
            this.enqueueGoalFollowUp(taskId, decision.prompt);
            this.service.updateTask(taskId, {
              status: "running", currentRunId: runId, nextAction: decision.detail,
              error: null, resultSummary: result.finalResponse
            }, runId);
            this.refreshTaskSummary(taskId);
            return { status: "completed", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false, queuedFollowUp: true };
          }
          if (decision.action === "done") {
            this.service.updateTask(taskId, { nextAction: "目标已完成", resultSummary: result.finalResponse }, runId);
          } else if (decision.action !== "none") {
            this.service.updateTask(taskId, { nextAction: decision.detail, resultSummary: result.finalResponse }, runId);
          }
        } catch (goalError) {
          this.capture({
            taskId, conversationId: task.conversationId ?? null, runId, executorId,
            kind: "notice", role: "system",
            content: `目标轮次结算失败：${errorMessage(goalError)}`,
            provenance: { source: "goal-service", eventType: "goal.settle.failed" },
            executorEventId: `goal:settle:${runId}`
          });
        }
      }
      return { status: "completed", run: completedRun, executorId, outDir, error: null, failure: null, aborted: controller.signal.aborted, leaseLost: false, cancelled: false };
    } catch (error) {
      if (controller.signal.aborted && this.steering.has(taskId)) {
        this.service.updateRun(runId, taskId, { status: "cancelled", endedAt: new Date().toISOString(), failure: null });
        this.service.updateTask(taskId, {
          status: "running", currentRunId: runId, nextAction: "正在应用补充信息", error: null
        }, runId);
        return {
          status: "cancelled", run: { ...run, status: "cancelled" }, executorId, outDir,
          error, failure: null, aborted: true, leaseLost: false, cancelled: false, steered: true
        };
      }
      if (this.pauseRequested.has(taskId) && controller.signal.aborted && !this.cancelled.has(taskId)) {
        const endedAt = new Date().toISOString();
        const pausedRun: RunRecord = {
          ...run,
          status: "cancelled",
          endedAt,
          failure: null
        };
        this.service.updateRun(runId, taskId, {
          status: "cancelled",
          endedAt,
          failure: null
        });
        const pausedTask = this.service.updateTask(taskId, {
          status: "paused",
          currentRunId: runId,
          nextAction: "已暂停，继续时会从最近检查点恢复",
          error: null
        }, runId);
        this.goals?.onTaskGated(pausedTask, "pause");
        const resume = this.resumeReference(pausedTask);
        const result: AttemptResult = {
          status: "paused",
          run: pausedRun,
          executorId,
          outDir,
          error: null,
          failure: null,
          aborted: true,
          leaseLost: false,
          cancelled: false
        };
        this.writeRunEvidence(taskId, runId);
        this.resolvePauseWaiter(taskId, { task: pausedTask, resume });
        return result;
      }
      const failure = this.markRunFailed(taskId, runId, error, controller.signal.aborted, run.leaseEpoch ?? 0);
      if (this.plans && !failure.cancelled) {
        try {
          this.plans.onTaskFailed(taskId, errorMessage(error));
        } catch { /* plan already terminal */ }
      }
      this.refreshTaskSummary(taskId, { lastFailure: failure.failure });
      return {
        status: failure.cancelled ? "cancelled" : "failed",
        run: { ...run, status: failure.cancelled ? "cancelled" : "failed", failure: failure.failure },
        executorId, outDir, error, failure: failure.failure,
        aborted: controller.signal.aborted, leaseLost: failure.leaseLost, cancelled: failure.cancelled
      };
    } finally {
      this.browserSecretsByRun.delete(runId);
    }
  }

  private async authorizeNativeTool(input: {
    task: TaskRecord;
    run: RunRecord;
    request: AgentToolAuthorizationRequest;
    workspaceRoot: string;
    signal: AbortSignal;
  }): Promise<AgentToolAuthorization> {
    const toolName = input.request.call.name;
    const classification = classifyTool(toolName);
    if (input.signal.aborted) return { allowed: false, reason: "任务已取消" };
    const argumentsValue = approvalArguments(input.request.call.arguments);
    const visibleArgumentsValue = redactBrowserToolArguments(toolName, argumentsValue);
    const summary = toolApprovalSummary(toolName, input.request.call.arguments);
    const permissionMode = this.service.permissionModeForTask(input.task);
    const policyMode = policyPermissionMode(permissionMode);
    const context = this.service.store.listScheduleRunByTask(input.task.id) ? "scheduled" as const : "interactive" as const;
    const browserPage = this.browserSessions.activeTab(input.task.id);
    const browserSnapshot = this.browserSessions.latestSnapshot(input.task.id);
    const rawBrowserArguments = input.request.call.arguments && typeof input.request.call.arguments === "object" && !Array.isArray(input.request.call.arguments)
      ? input.request.call.arguments as Record<string, unknown>
      : {};
    const elementRef = typeof rawBrowserArguments.ref === "string" ? rawBrowserArguments.ref : null;
    const browserElementName = elementRef
      ? browserSnapshot?.elements.find((element) => element.ref === elementRef)?.name ?? null
      : null;
    let action: ResolvedAction | null;
    try {
      const resolved = resolveToolAction({
        toolName,
        argumentsValue,
        mcpArgumentsValue: input.request.call.arguments,
        summary,
        workspaceRoot: input.workspaceRoot,
        permissionMode,
        context,
        browserUrl: redactBrowserUrl(browserPage?.page.url() || browserPage?.url || ""),
        browserElementName
      });
      action = resolved;
    } catch (error) {
      return { allowed: false, reason: `工具 ${toolName} 无法绑定到真实动作：${errorMessage(error)}` };
    }
    if (!action) {
      const policyAction = policyActionForTool(toolName, classification, visibleArgumentsValue);
      const enforcement = this.evidence?.decidePolicy({
        task: input.task,
        runId: input.run.id,
        action: policyAction,
        permissionMode: policyMode,
        context
      });
      if (enforcement && !enforcement.allow) {
        return { allowed: false, reason: `策略拒绝（${enforcement.evaluation.ruleId ?? "默认规则"}）：${enforcement.reason}` };
      }
      const requiresApproval = enforcement ? enforcement.requireApproval : classification.requiresApproval;
      return requiresApproval
        ? { allowed: false, reason: `工具 ${toolName} 无法确认外部影响，已拒绝执行` }
        : { allowed: true };
    }
    const actionPolicy = decideActionPolicy(action, { permissionMode, context, preauthorized: false });
    if (!actionPolicy.allowed) return { allowed: false, reason: actionPolicy.reason };
    // Policy as code is the authoritative decision point. Action Policy keeps
    // resolving and classifying the concrete action; this engine decides.
    const enforcement = this.evidence?.decidePolicy({
      task: input.task,
      runId: input.run.id,
      action: policyActionFromResolved(action, toolName),
      permissionMode: policyMode,
      context
    });
    if (enforcement && !enforcement.allow) {
      return { allowed: false, reason: `策略拒绝（${enforcement.evaluation.ruleId ?? "默认规则"}）：${enforcement.reason}` };
    }
    const requiresApproval = enforcement ? enforcement.requireApproval : actionPolicy.requiresApproval;
    if (!requiresApproval) {
      return { allowed: true };
    }
    const decision = await this.requestToolApproval({
      task: input.task,
      run: input.run,
      toolName,
      summary,
      target: action.kind === "mcp" && action.mcp
        ? {
            tool: toolName,
            serverId: action.mcp.serverId,
            serverTool: action.mcp.toolName,
            argumentsDigest: action.mcp.argumentsDigest,
            arguments: visibleArgumentsValue
          }
        : { tool: toolName, arguments: visibleArgumentsValue },
      preview: action.kind === "browser" && action.browser
        ? {
            arguments: visibleArgumentsValue,
            browser: {
              url: action.browser.url,
              action: action.browser.action,
              elementRef: action.browser.elementRef ?? null,
              risk: action.risk
            }
          }
        : { arguments: visibleArgumentsValue },
      action,
      signal: input.signal
    });
    return decision.allowed
      ? { allowed: true }
      : { allowed: false, reason: decision.reason };
  }

  private async authorizeDshTool(input: {
    task: TaskRecord;
    run: RunRecord;
    request: DshApprovalRequest;
    signal: AbortSignal;
  }): Promise<DshApprovalOutcome> {
    if (input.signal.aborted) return "cancelled";
    const permissionMode = this.service.approvalModeForTask(input.task);
    const policyMode = policyPermissionMode(permissionMode);
    const metadata = dshApprovalMetadata(input.request);
    const classification = classifyTool(input.request.toolName);
    const enforcement = this.evidence?.decidePolicy({
      task: input.task,
      runId: input.run.id,
      action: policyActionForTool(input.request.toolName, classification, metadata),
      permissionMode: policyMode,
      context: "interactive"
    });
    if (enforcement && !enforcement.allow) {
      this.publishProgress(
        input.task.id,
        input.run.id,
        "notice",
        `策略拒绝 ${input.request.toolName}：${enforcement.reason}`
      );
      return "rejected";
    }
    const requiresApproval = enforcement ? enforcement.requireApproval : classification.requiresApproval;
    if (!requiresApproval) {
      return "allowed-once";
    }
    const decision = await this.requestToolApproval({
      task: input.task,
      run: input.run,
      toolName: input.request.toolName,
      summary: dshToolApprovalSummary(input.request),
      target: metadata,
      preview: metadata,
      signal: input.signal
    });
    if (decision.allowed) return "allowed-once";
    if (input.signal.aborted || decision.reason === "任务已取消") return "cancelled";
    return "rejected";
  }

  private async requestToolApproval(input: {
    task: TaskRecord;
    run: RunRecord;
    toolName: string;
    summary: string;
    target: Record<string, unknown>;
    preview: Record<string, unknown>;
    action?: ResolvedAction;
    signal: AbortSignal;
  }): Promise<ToolApprovalDecision> {
    if (!this.approvals) {
      return { allowed: false, reason: "审批管理器未启动，敏感工具没有执行" };
    }
    let pending: PendingToolApproval;
    try {
      pending = await this.approvals.requestTool({
        taskId: input.task.id,
        runId: input.run.id,
        toolName: input.toolName,
        summary: input.summary,
        target: input.target,
        preview: input.preview,
        ...(input.action ? { action: input.action } : {})
      });
    } catch (error) {
      return { allowed: false, reason: `无法创建工具审批：${errorMessage(error)}` };
    }
    return this.awaitToolApproval(pending, input.signal);
  }

  private awaitToolApproval(pending: PendingToolApproval, signal: AbortSignal): Promise<ToolApprovalDecision> {
    if (signal.aborted) {
      this.approvals?.cancelToolApproval(pending.approval.id, "任务已取消");
      return Promise.resolve({ allowed: false, reason: "任务已取消" });
    }
    return new Promise<ToolApprovalDecision>((resolve) => {
      let settled = false;
      const finish = (decision: ToolApprovalDecision): void => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      const onAbort = (): void => {
        this.approvals?.cancelToolApproval(pending.approval.id, "任务已取消");
        finish({ allowed: false, reason: "任务已取消" });
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      pending.decision.then(finish, (error) => finish({ allowed: false, reason: errorMessage(error) }));
    });
  }

  private finishWaitingInput(taskId: string, run: RunRecord, result: ExecutionOutcome): AttemptResult {
    const usage = this.usageWithMetrics(result.usage, result.turns, result.toolCalls);
    this.service.updateRun(run.id, taskId, { status: "waiting_input", endedAt: new Date().toISOString(), usage, failure: null });
    const waitingKind = result.waitingKind ?? "needs_input";
    const task = this.service.updateTask(taskId, {
      status: "waiting_input", currentRunId: run.id,
      nextAction: waitingKind === "plan_approval" ? "等待你确认计划后继续" : "等待你补充信息",
      error: null, resultSummary: result.question ?? result.finalResponse,
      waitingKind
    }, run.id);
    this.goals?.onTaskGated(task, "needs_input");
    if (this.plans && task.planId && task.mode === "plan" && result.planSubmitted) {
      const planMarkdown = result.planMarkdown?.trim() || result.finalResponse.trim();
      try {
        this.plans.onPlanningTaskReady(taskId, planMarkdown, result.planPath ?? null, {
          runId: run.id
        });
      } catch (error) {
        this.capture({
          taskId,
          conversationId: task.conversationId ?? null,
          runId: run.id,
          executorId: run.executorId ?? task.executorId ?? "native",
          kind: "notice",
          role: "system",
          content: `计划状态保存失败：${errorMessage(error)}`,
          provenance: { source: "plan-service", eventType: "plan.save.failed" },
          executorEventId: `plan:save:${run.id}`
        });
      }
    }
    this.refreshTaskSummary(taskId);
    return { status: "waiting_input", run: { ...run, status: "waiting_input", usage }, executorId: run.executorId ?? "codex", outDir: this.outDirForRun(taskId, run), error: null, failure: null, aborted: false, leaseLost: false, cancelled: false };
  }

  private finishBudgetExhausted(taskId: string, run: RunRecord, result: ExecutionOutcome, budget: RunBudget): AttemptResult {
    const task = this.service.requireTask(taskId);
    const usage = this.usageWithMetrics(result.usage, result.turns, result.toolCalls);
    const effective = this.effectiveBudget(task);
    const dimension = result.budgetExhaustion?.dimension ?? this.inferBudgetDimension(result, budget);
    const previousRuns = this.service.store.listRuns(taskId).filter((candidate) => candidate.id !== run.id);
    const previous = this.usageForRuns(previousRuns);
    const runValues = {
      turns: Math.max(0, result.turns ?? usage?.turns ?? 0),
      toolCalls: Math.max(0, result.toolCalls ?? usage?.toolCalls ?? 0),
      tokens: (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0),
      duration: run.startedAt ? Math.max(0, Date.now() - Date.parse(run.startedAt)) : 0
    };
    const exhaustion: BudgetExhaustion = {
      dimension,
      used: (dimension === "duration" ? previous.durationMs : previous[dimension]) + runValues[dimension],
      limit: effective[this.budgetLimitKey(dimension)] ?? 0
    };
    const message = `执行预算已触顶：${budgetDimensionLabel(dimension)} ${formatBudgetValue(dimension, exhaustion.used)} / ${formatBudgetValue(dimension, exhaustion.limit)}。`;
    const failure: TaskError = {
      kind: "budget_exhausted",
      message,
      recoverable: true,
      guidance: "确认后可以把四项预算同时翻倍，并从最近检查点继续。",
      cause: "budget",
      failureClass: "budget_exhausted",
      disposition: { type: "ask_user", question: "是否扩展一倍预算并继续？", options: ["扩展一倍并继续", "暂时保留"] },
      budgetExhaustion: exhaustion
    };
    this.service.updateRun(run.id, taskId, { status: "failed", endedAt: new Date().toISOString(), usage, failure });
    const waitingTask = this.service.updateTask(taskId, {
      status: "waiting_budget",
      currentRunId: run.id,
      nextAction: "预算已触顶，等待扩展",
      error: failure,
      resultSummary: result.finalResponse.trim() || message
    }, run.id);
    this.goals?.onTaskInterrupted(waitingTask, "budget", message);
    this.publishProgress(taskId, run.id, "budget", message, {
      eventType: "budget.exhausted",
      status: "waiting_budget",
      text: `${exhaustion.used}/${exhaustion.limit}`,
      ...(run.executorId ? { executorId: run.executorId } : {})
    });
    const event = this.service.store.appendEvent({
      type: "task.budget.exhausted",
      taskId,
      runId: run.id,
      payload: { ...exhaustion, effectiveBudget: effective, at: new Date().toISOString() }
    });
    this.service.bus.publish(event);
    this.refreshTaskSummary(taskId, { lastFailure: failure });
    return {
      status: "waiting_budget",
      run: { ...run, status: "failed", usage, failure },
      executorId: run.executorId ?? "codex",
      outDir: this.outDirForRun(taskId, run),
      error: null,
      failure,
      aborted: false,
      leaseLost: false,
      cancelled: false
    };
  }

  private inferBudgetDimension(result: ExecutionOutcome, budget: RunBudget): BudgetDimension {
    const turns = Math.max(0, result.turns ?? 0);
    const toolCalls = Math.max(0, result.toolCalls ?? 0);
    const tokens = (result.usage?.inputTokens ?? 0) + (result.usage?.outputTokens ?? 0);
    const ratio = (used: number, limit: number | undefined): number =>
      limit === undefined || limit <= 0 ? 0 : used / limit;
    const candidates: Array<{ dimension: BudgetDimension; ratio: number }> = [
      { dimension: "turns", ratio: ratio(turns, budget.maxTurns) },
      { dimension: "toolCalls", ratio: ratio(toolCalls, budget.maxToolCalls) },
      { dimension: "tokens", ratio: ratio(tokens, budget.maxTokens) },
      { dimension: "duration", ratio: 0 }
    ];
    return candidates.sort((left, right) => right.ratio - left.ratio)[0]?.dimension ?? "turns";
  }

  private budgetLimitKey(dimension: BudgetDimension): keyof RunBudget {
    if (dimension === "turns") return "maxTurns";
    if (dimension === "toolCalls") return "maxToolCalls";
    if (dimension === "tokens") return "maxTokens";
    return "maxDurationMs";
  }

  private markRunFailed(taskId: string, runId: string, error: unknown, aborted: boolean, leaseEpoch: number): { failure: TaskError | null; cancelled: boolean; leaseLost: boolean } {
    const endedAt = new Date().toISOString();
    const task = this.service.store.getTask(taskId);
    if (!task) return { failure: null, cancelled: false, leaseLost: false };
    try {
      this.leases.assertHeld(taskId, leaseEpoch);
    } catch {
      this.service.updateRun(runId, taskId, {
        status: "failed", endedAt,
        failure: { kind: "lease_fenced", message: "任务已被其他实例接管，这次执行的结果已丢弃", recoverable: false, guidance: "以当前任务所有者记录的状态为准" }
      });
      return { failure: null, cancelled: false, leaseLost: true };
    }
    const userCancelled = this.cancelled.has(taskId) || task.status === "cancelled";
    if (userCancelled) {
      this.service.updateRun(runId, taskId, { status: "cancelled", endedAt });
      return { failure: null, cancelled: true, leaseLost: false };
    }
    const failure = this.taskErrorFor(error, aborted);
    // Always leave a diagnostic line: a stopped run must never be silent in the
    // host log, even when the UI already renders the same reason.
    console.error(
      `[scheduler] task failed task=${taskId} run=${runId} kind=${failure.kind}` +
      `${failure.code ? ` code=${failure.code}` : ""}: ${failure.message}`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    this.service.updateRun(runId, taskId, { status: "failed", endedAt, failure });
    const currentTask = this.service.store.getTask(taskId);
    if (currentTask) {
      try {
        this.context.recordFailure(currentTask, runId, currentTask.executorId ?? "codex", error);
      } catch {
        // Failure capture is best effort.
      }
    }
    return { failure, cancelled: false, leaseLost: false };
  }

  private taskErrorFor(error: unknown, aborted: boolean): TaskError {
    const message = error instanceof Error ? error.message : String(error);
    const agentFailure = error instanceof Error ? (error as Error & { agentFailure?: AgentFailure }).agentFailure : undefined;
    if (aborted && this.stopping) {
      return {
        kind: "interrupted",
        message: "Hearth 关闭时中止了这一轮执行",
        recoverable: true,
        guidance: "重新启动后点击“继续执行”从最近检查点恢复"
      };
    }
    return {
      kind: error instanceof UnsupportedInputError ? "input_unavailable" : "execution_failed",
      message, recoverable: true,
      ...(agentFailure ? { code: agentFailure.code, ...(agentFailure.retryAfterMs !== undefined ? { retryAfterMs: agentFailure.retryAfterMs } : {}) } : {}),
      guidance: error instanceof UnsupportedInputError
        ? "接入对应的抓取能力后重试"
        : "点击“继续执行”从最近检查点恢复；先在运行记录里确认具体错误"
    };
  }

  private decideNextAction(input: {
    task: TaskRecord;
    cause: FailureCause;
    effectiveCause: FailureCause;
    target: { targetExecutor: ExecutorId | null; highRisk: boolean; reason: string };
    diagnosis: FailureDiagnosis;
    settings: ContextSettings;
    approvalMode: ApprovalMode;
    retriesUsed: number;
    handoffsUsed: number;
    attemptedExecutors: Set<ExecutorId>;
    taskRoot: string;
  }): FailureDecision {
    const retryDeadlineMs = 6 * 60 * 60 * 1000;
    const taskStartedAt = Date.parse(input.task.createdAt);
    const retryWindowOpen = !Number.isFinite(taskStartedAt) || Date.now() - taskStartedAt < retryDeadlineMs;
    const canRetry = input.retriesUsed < input.settings.maxSameExecutorRetries && retryWindowOpen;
    if (input.cause === "transient" && canRetry) {
      return { cause: input.cause, action: "retry_same", targetExecutor: null, autoAllowed: true, highRisk: false, reason: "临时故障，先重试同一执行器" };
    }
    if (!isExecutorFailureCause(input.effectiveCause)) {
      return {
        cause: input.effectiveCause,
        action: input.effectiveCause === "permission" || input.effectiveCause === "input_missing" || input.effectiveCause === "budget" || input.effectiveCause === "effect_uncertain" || input.effectiveCause === "interrupted" ? "ask_user" : "fail",
        targetExecutor: null,
        autoAllowed: false,
        highRisk: false,
        reason: input.diagnosis.summary || this.nextActionForCause(input.effectiveCause)
      };
    }
    const targetExecutor = input.target.targetExecutor;
    if (!targetExecutor) {
      const exhausted = input.handoffsUsed >= input.settings.maxHandoffs;
      return {
        cause: input.effectiveCause,
        action: "fail",
        targetExecutor: null,
        autoAllowed: false,
        highRisk: false,
        reason: exhausted ? "已达到最大接管次数，所有已尝试执行器均未完成任务" : input.target.reason
      };
    }
    const settings = this.executorSettings();
    const health = this.executorHealth(targetExecutor, settings);
    const targetEnabled = this.executorEnabledForTask(input.task, targetExecutor);
    const adapterCheck = this.adapters[targetExecutor].canRun({
      task: input.task,
      prepared: null,
      settings: input.settings,
      executorSettings: settings,
      modelSettings: this.modelSettingsForExecutor(targetExecutor)
    });
    const evaluation = evaluateHandoff({
      service: this.service, task: input.task, targetExecutor,
      targetAvailable: health.canRun && adapterCheck.ok, targetEnabled, settings: input.settings, taskWorkspace: input.taskRoot
    });
    const decision = decideFailure({
      cause: input.effectiveCause, settings: input.settings, evaluation, targetExecutor,
      retriesUsed: input.retriesUsed, handoffsUsed: input.handoffsUsed, attemptedExecutors: [...input.attemptedExecutors]
    });
    if (decision.action === "handoff") {
      return {
        ...decision,
        action: "ask_user",
        autoAllowed: false,
        highRisk: false,
        targetExecutor: null,
        reason: "自动执行器切换已关闭；请在输入框左上角手动选择执行器后重试"
      };
    }
    return decision;
  }

  private async diagnoseFailure(taskId: string, task: TaskRecord, run: RunRecord, error: unknown, cause: FailureCause, targetExecutor: ExecutorId | null): Promise<FailureDiagnosis> {
    const startedAt = Date.now();
    const message = error instanceof Error ? error.message : String(error);
    let diagnosis: FailureDiagnosis = {
      id: randomUUID(), taskId, runId: run.id, cause, confidence: 0.7,
      summary: clipText(message, 500), evidenceItemIds: [],
      recommendedAction: cause === "transient" ? "retry_same" : ["permission", "input_missing", "budget", "effect_uncertain", "interrupted"].includes(cause) ? "ask_user" : targetExecutor ? "handoff" : "fail",
      targetExecutor, doNotRepeat: [], source: "rules", createdAt: new Date().toISOString()
    };
    const modelAttempted = isExecutorFailureCause(cause);
    let contextTokens = 0;
    if (modelAttempted) {
      const items = [...this.context.listItems(taskId, { limit: 50 }).items].reverse();
      contextTokens = estimateTokens(items.map((item) => item.content).join("\n"));
      const modelSettings = this.modelSettingsForExecutor(task.executorId ?? "native");
      const modelDiagnosis = modelSettings
        ? await diagnoseFailure({ settings: modelSettings, task, run, error, cause, items })
        : null;
      if (modelDiagnosis) diagnosis = modelDiagnosis;
    }
    try {
      this.context.recordDiagnosis(diagnosis, {
        durationMs: Date.now() - startedAt,
        contextTokens,
        modelAttempted,
        modelUsed: diagnosis.source === "model"
      });
    } catch {
      // Diagnosis capture is best effort.
    }
    return diagnosis;
  }

  private captureDshContextEvent(task: TaskRecord, run: RunRecord, event: DshContextEvent): void {
    const base = { taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: "deepseek-harness" as const };
    const kind = event.type === "tool/call"
      ? "tool_call" as const
      : event.type === "tool/result"
        ? "tool_result" as const
        : event.type === "user/message"
          ? "user_message" as const
          : event.type === "system/message"
            ? "notice" as const
            : "assistant_message" as const;
    this.capture({
      ...base,
      kind,
      role: event.role,
      content: event.content,
      provenance: { source: "deepseek-harness", eventType: event.type, seq: event.seq },
      executorEventId: event.executorEventId
    });
    if (event.usage) {
      this.capture({
        ...base,
        kind: "usage",
        role: "system",
        content: JSON.stringify(event.usage),
        provenance: { source: "deepseek-harness", eventType: event.type, usage: event.usage },
        executorEventId: `${event.executorEventId}:usage`
      });
      this.rememberTaskContextUsage(task, "deepseek-harness", event.usage.inputTokens, event.usage.outputTokens ?? 0, {
        executor: event.usage.inputTokens
      });
    }
  }

  private recordRunInput(task: TaskRecord, run: RunRecord, pendingInput: string): void {
    const inputs = task.inputs.map((item) => `${item.kind}: ${item.label}`).join("\n") || "无额外输入";
    this.capture({
      taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: run.executorId ?? null,
      kind: "task_input", role: "user",
      content: [`目标：${task.goal}`, `输入：\n${inputs}`, `期望产物：${(task.expectedOutputs ?? expectedOutputsForTask(task)).join("、")}`].join("\n\n"),
      provenance: { source: "scheduler", attempt: run.attempt }, executorEventId: `task-input:${run.id}`
    });
    if (pendingInput.trim()) {
      this.capture({
        taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: run.executorId ?? null,
        kind: "user_message", role: "user", content: pendingInput,
        provenance: { source: "user-pending-input" }, executorEventId: `user-input:${run.id}`
      });
    }
  }

  private capture(input: Parameters<ContextService["record"]>[0]): void {
    try {
      if (this.context.settings().mode !== "off") this.context.record(input);
    } catch {
      // Context capture must never break task execution.
    }
  }

  private rememberTaskContextUsage(
    task: TaskRecord,
    executorId: ExecutorId,
    inputTokens: number,
    outputTokens: number,
    breakdown: Record<string, number>
  ): void {
    if (!task.conversationId || inputTokens <= 0) return;
    try {
      const settings = this.modelSettingsForExecutor(executorId);
      this.conversationContext?.rememberUsage(task.conversationId, {
        inputTokens,
        outputTokens,
        contextWindowTokens: settings?.contextWindowTokens ?? 256_000,
        model: settings?.model ?? executorId,
        ...(settings?.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
        source: "measured",
        scope: "task",
        breakdown,
        measuredAt: new Date().toISOString()
      } satisfies ContextUsageSnapshot);
    } catch {
      // Usage persistence must never break the run.
    }
  }

  private rememberBrowserSecrets(runId: string, toolName: string, args: unknown): void {
    const secrets = browserToolSecrets(toolName, args);
    if (secrets.length === 0) return;
    const known = this.browserSecretsByRun.get(runId) ?? new Set<string>();
    for (const secret of secrets) known.add(secret);
    this.browserSecretsByRun.set(runId, known);
  }

  private captureNativeEvent(task: TaskRecord, run: RunRecord, event: RuntimeEvent): void {
    const base = { taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: "native" as const, role: "system" as const };
    if (event.type === "prompt.snapshot") {
      // Prompt/tool hashes must reach the evidence plane, not just the UI.
      try {
        const envelope = this.service.store.appendEvent({
          type: "runtime.prompt.snapshot",
          taskId: task.id,
          runId: run.id,
          payload: {
            ...event,
            registryVersion: "native-v1",
            finalPromptHash: event.systemPromptHash,
            toolCount: null,
            toolPolicy: "full",
            contextPolicyVersion: `context-${this.context.settings().mode}`,
            compactionThreshold: this.context.settings().conversationCompactRatio ?? null
          }
        });
        this.service.bus.publish(envelope);
      } catch {
        // Evidence capture never fails a run.
      }
      this.capture({
        ...base,
        kind: "notice",
        content: `Prompt 快照：system=${event.systemPromptHash.slice(0, 12)} tools=${event.toolSchemaHash.slice(0, 12)}`,
        provenance: { source: "native", turn: event.turn, systemPromptHash: event.systemPromptHash, toolSchemaHash: event.toolSchemaHash },
        executorEventId: `native:prompt:${event.turn}`
      });
      return;
    }
    if (event.type === "context.usage") {
      if (event.systemPrompt) {
        rememberSystemContext({
          taskId: task.id,
          model: event.modelId,
          capturedAt: new Date().toISOString(),
          prompt: event.systemPrompt,
          sections: event.systemSections ?? []
        });
      }
      const breakdown = {
        system: Math.ceil(event.systemChars / 4),
        tools: Math.ceil(event.toolSchemaChars / 4),
        history: Math.ceil(event.historyChars / 4),
        tool_results: Math.ceil(event.toolResultChars / 4)
      };
      this.capture({ ...base, kind: "usage", content: JSON.stringify({
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cachedInputTokens: event.cachedInputTokens,
        estimatedTokens: event.estimatedTokens
      }), provenance: { source: "native", turn: event.turn, measured: true }, executorEventId: `native:${event.turn}:usage` });
      this.rememberTaskContextUsage(task, "native", event.inputTokens, event.outputTokens, breakdown);
      return;
    }
    if (event.type === "assistant.message") {
      const content = redactKnownSecrets(event.text, this.browserSecretsByRun.get(run.id) ?? []);
      this.capture({ ...base, kind: "assistant_message", role: "assistant", content, provenance: { source: "native", turn: event.turn }, executorEventId: `native:${event.turn}:assistant` });
      return;
    }
    if (event.type === "todos.updated") {
      this.publishProgress(task.id, run.id, "todos", "待办已更新", {
        todos: event.todos.map((todo) => ({ id: todo.id, content: todo.content, status: todo.status }))
      });
      return;
    }
    if (event.type === "tool.started") {
      this.rememberBrowserSecrets(run.id, event.call.name, event.call.arguments);
      const visibleArguments = redactBrowserToolArguments(event.call.name, event.call.arguments);
      this.capture({ ...base, kind: "tool_call", content: `${event.call.name}\n${safeStringify(visibleArguments)}`, provenance: { source: "native", turn: event.turn, toolCallId: event.call.id, tool: event.call.name }, executorEventId: `native:tool:${event.call.id}:started` });
      return;
    }
    if (event.type === "tool.finished") {
      this.rememberBrowserSecrets(run.id, event.call.name, event.call.arguments);
      const metadata = event.result.metadata;
      const provenance = {
        source: "native",
        turn: event.turn,
        toolCallId: event.call.id,
        tool: event.call.name,
        isError: Boolean(event.result.isError),
        durationMs: event.durationMs,
        ...(metadata?.failedTests ? { failedTests: metadata.failedTests } : {}),
        ...(metadata?.diagnostics ? { diagnostics: metadata.diagnostics } : {}),
        ...(metadata?.exitCode !== undefined ? { exitCode: metadata.exitCode } : {}),
        ...(metadata?.filesChanged ? { filesChanged: metadata.filesChanged } : {}),
        ...(metadata?.insertions !== undefined ? { insertions: metadata.insertions } : {}),
        ...(metadata?.deletions !== undefined ? { deletions: metadata.deletions } : {}),
        ...(metadata?.snapshotIds ? { snapshotIds: metadata.snapshotIds } : {}),
        ...(metadata?.browserAssertions ? { browserAssertions: metadata.browserAssertions } : {})
      };
      const secrets = this.browserSecretsByRun.get(run.id) ?? [];
      const visibleResult = redactKnownSecrets(event.result.content, secrets);
      this.capture({ ...base, kind: "tool_result", role: "tool", content: visibleResult, provenance, executorEventId: `native:tool:${event.call.id}:finished` });
      return;
    }
    if (event.type === "job.registered" || event.type === "job.settled") {
      const persisted = this.service.store.appendEvent({
        type: event.type,
        taskId: task.id,
        runId: run.id,
        payload: { jobId: event.jobId, kind: event.kind, status: event.status, at: new Date().toISOString() }
      });
      this.service.bus.publish(persisted);
      this.capture({ ...base, kind: "notice", content: `${event.type === "job.registered" ? "Job 已登记" : "Job 已收口"}：${event.kind} ${event.jobId} (${event.status})`, provenance: { source: "native", jobId: event.jobId, jobKind: event.kind }, executorEventId: `native:${event.type}:${event.jobId}:${event.status}` });
      return;
    }
    if (event.type === "tool.orphaned") {
      this.recordWatchdog(task, run, "tool_orphaned", `${event.name} 在超时后仍未响应中止，可能仍在后台执行`, "warn");
      this.capture({ ...base, kind: "notice", content: `工具孤儿：${event.name} ${event.message}`, provenance: { source: "native", toolCallId: event.callId, tool: event.name }, executorEventId: `native:tool-orphaned:${event.callId}` });
      return;
    }
    if (event.type === "retry.scheduled") {
      this.capture({ ...base, kind: "notice", content: `模型暂时不可用（${event.code}），第 ${event.attempt} 次重试将在 ${Math.ceil(event.delayMs / 1000)} 秒后开始`, provenance: { source: "native", attempt: event.attempt, delayMs: event.delayMs, code: event.code }, executorEventId: `native:retry:${event.attempt}:scheduled` });
      return;
    }
    if (event.type === "retry.started") {
      this.capture({ ...base, kind: "notice", content: `第 ${event.attempt} 次模型重试开始`, provenance: { source: "native", attempt: event.attempt }, executorEventId: `native:retry:${event.attempt}:started` });
      return;
    }
    if (event.type === "stall.warned") {
      this.recordWatchdog(task, run, "run_stalled_warning", `主运行已 ${Math.round(event.idleMs / 60000)} 分钟没有进展`, "warn");
      this.capture({ ...base, kind: "notice", content: `主运行可能停滞：${Math.round(event.idleMs / 60000)} 分钟无进展`, provenance: { source: "native", idleMs: event.idleMs }, executorEventId: `native:stall:warned:${event.idleMs}` });
      return;
    }
    if (event.type === "stall.detected") {
      this.recordWatchdog(task, run, "run_stalled", `主运行已 ${Math.round(event.idleMs / 60000)} 分钟没有进展，已中止`, "pause");
      this.capture({ ...base, kind: "notice", content: `主运行停滞，已中止：${Math.round(event.idleMs / 60000)} 分钟无进展`, provenance: { source: "native", idleMs: event.idleMs }, executorEventId: `native:stall:detected:${event.idleMs}` });
      return;
    }
    if (event.type === "journal.failed") {
      this.capture({ ...base, kind: "notice", content: `运行日志写入失败：${event.message}`, provenance: { source: "native" }, executorEventId: "native:journal-failed" });
      return;
    }
    if (event.type === "checkpoint.created") {
      this.capture({ ...base, kind: "checkpoint", content: `${event.kind} checkpoint #${event.seq}`, provenance: { source: "native", seq: event.seq, checkpointKind: event.kind }, executorEventId: `native:checkpoint:${event.seq}:${event.kind}` });
      return;
    }
    if (event.type === "checkpoint.failed") {
      this.capture({ ...base, kind: "notice", content: `检查点保存失败：${event.message}`, provenance: { source: "native", seq: event.seq }, executorEventId: `native:checkpoint-failed:${event.seq}` });
      return;
    }
    if (event.type === "budget.exceeded") {
      this.capture({ ...base, kind: "notice", content: `达到预算上限：${event.budget} (${event.limit})`, provenance: { source: "native", budget: event.budget, limit: event.limit }, executorEventId: `native:budget:${event.budget}:${event.limit}` });
      return;
    }
    if (event.type === "compacted") {
      this.capture({ ...base, kind: "notice", content: `上下文压缩：${event.before} → ${event.after}`, provenance: { source: "native", before: event.before, after: event.after }, executorEventId: `native:compacted:${event.before}:${event.after}` });
      return;
    }
    if (event.type === "notice") {
      this.capture({ ...base, kind: "notice", content: event.message, provenance: { source: "native" }, executorEventId: `native:notice:${createHash("sha256").update(event.message).digest("hex").slice(0, 16)}` });
    }
  }

  private recordWatchdog(task: TaskRecord, run: RunRecord, reason: string, detail: string, action: "warn" | "pause" | "cancel" | "handoff"): void {
    try {
      this.service.store.recordWatchdogEvent({
        id: `watchdog-${randomUUID()}`,
        taskId: task.id,
        runId: run.id,
        reason,
        detail,
        action,
        evidenceRefs: [],
        createdAt: new Date().toISOString()
      });
    } catch {
      // Watchdog persistence is best effort; the same signal is captured in context.
    }
  }

  private captureCodexItem(task: TaskRecord, run: RunRecord, item: CodexContextItem): void {
    if (item.type === "reasoning") return;
    const base = { taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: "codex" as const };
    if (item.type === "agent_message") {
      this.capture({ ...base, kind: "assistant_message", role: "assistant", content: item.text, provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "command_execution") {
      this.capture({ ...base, kind: "tool_call", role: "assistant", content: item.command, provenance: { source: "codex", itemType: item.type, status: item.status, exitCode: item.exit_code ?? null }, executorEventId: `codex:${item.id}:command` });
      if (item.aggregated_output.trim()) {
        this.capture({ ...base, kind: "tool_result", role: "tool", content: item.aggregated_output, provenance: { source: "codex", itemType: item.type, command: item.command, status: item.status, exitCode: item.exit_code ?? null }, executorEventId: `codex:${item.id}:output` });
      }
      return;
    }
    if (item.type === "file_change") {
      this.capture({ ...base, kind: "tool_result", role: "tool", content: item.changes.map((change) => `${change.kind}: ${change.path}`).join("\n"), provenance: { source: "codex", itemType: item.type, status: item.status, paths: item.changes }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "mcp_tool_call") {
      this.capture({ ...base, kind: "tool_call", role: "assistant", content: `${item.server}/${item.tool}\n${safeStringify(item.arguments)}`, provenance: { source: "codex", itemType: item.type, status: item.status }, executorEventId: `codex:${item.id}:call` });
      const output = item.error?.message ?? (item.result ? safeStringify(item.result.structured_content ?? item.result) : "");
      if (output) {
        this.capture({ ...base, kind: "tool_result", role: "tool", content: output, provenance: { source: "codex", itemType: item.type, status: item.status }, executorEventId: `codex:${item.id}:result` });
      }
      return;
    }
    if (item.type === "web_search") {
      this.capture({ ...base, kind: "tool_call", role: "assistant", content: item.query, provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "todo_list") {
      this.capture({ ...base, kind: "decision", role: "assistant", content: item.items.map((todo) => `${todo.completed ? "[x]" : "[ ]"} ${todo.text}`).join("\n"), provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "error") {
      this.capture({ ...base, kind: "notice", role: "system", content: item.message, provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
    }
  }

  private latestRun(taskId: string, preferredId: string | null): RunRecord | null {
    const runs = this.service.store.listRuns(taskId);
    if (preferredId) {
      const preferred = runs.find((run) => run.id === preferredId);
      if (preferred) return preferred;
    }
    return runs.at(-1) ?? null;
  }

  private takeNextFollowUp(taskId: string): TaskFollowUpRecord | null {
    const steering = this.service.store.listTaskFollowUps(taskId, "steering")[0];
    if (steering) return steering;
    return this.service.store.listTaskFollowUps(taskId, "queued")[0] ?? null;
  }

  private hasPendingFollowUp(taskId: string): boolean {
    return this.service.store.listTaskFollowUps(taskId, "steering").length > 0
      || this.service.store.listTaskFollowUps(taskId, "queued").length > 0;
  }

  private taskRoot(taskId: string): string {
    return join(this.workspaceRoot, "tasks", taskId);
  }

  private outDirForRun(taskId: string, run: RunRecord): string {
    const root = this.taskRoot(taskId);
    return run.workspace === root ? join(root, "out", run.id) : join(run.workspace, "out");
  }

  private remainingBudget(taskId: string): RunBudget {
    const task = this.service.requireTask(taskId);
    const openRound = task.goalId ? this.goals?.openRoundForTask(task) ?? null : null;
    const runs = task.goalId
      ? (openRound ? this.service.store.listRuns(taskId).filter((run) => openRound.runIds.includes(run.id)) : [])
      : this.service.store.listRuns(taskId);
    const used = this.usageForRuns(runs);
    const effective = this.effectiveBudget(task);
    const left = (limit: number | undefined, consumed: number): number | undefined =>
      limit === undefined ? undefined : Math.max(0, limit - consumed);
    return {
      maxTurns: left(effective.maxTurns, used.turns),
      maxToolCalls: left(effective.maxToolCalls, used.toolCalls),
      maxTokens: left(effective.maxTokens, used.tokens),
      maxDurationMs: left(effective.maxDurationMs, used.durationMs)
    };
  }

  private effectiveBudget(_task: TaskRecord): RunBudget {
    // Product invariant: tasks and goals have no turn/token/time/call ceiling.
    // Legacy budgetOverride values stay in the database for auditability but
    // are intentionally ignored.
    return {};
  }

  private usageForRuns(runs: RunRecord[]): { tokens: number; turns: number; toolCalls: number; durationMs: number } {
    const now = Date.now();
    return runs.reduce((usage, run) => {
      const endedAt = run.endedAt ? Date.parse(run.endedAt) : null;
      const startedAt = run.startedAt ? Date.parse(run.startedAt) : null;
      const durationMs = startedAt === null || !Number.isFinite(startedAt)
        ? 0
        : Math.max(0, (endedAt !== null && Number.isFinite(endedAt) ? endedAt : now) - startedAt);
      return {
        tokens: usage.tokens + (run.usage?.inputTokens ?? 0) + (run.usage?.outputTokens ?? 0),
        turns: usage.turns + Math.max(0, run.usage?.turns ?? (run.status === "running" ? 0 : 1)),
        toolCalls: usage.toolCalls + Math.max(0, run.usage?.toolCalls ?? 0),
        durationMs: usage.durationMs + durationMs
      };
    }, { tokens: 0, turns: 0, toolCalls: 0, durationMs: 0 });
  }

  private selectHandoffTarget(input: {
    task: TaskRecord;
    cause: FailureCause;
    settings: ContextSettings;
    attemptedExecutors: Set<ExecutorId>;
    handoffsUsed: number;
    taskRoot: string;
  }): { targetExecutor: ExecutorId | null; highRisk: boolean; reason: string } {
    if (input.task.externalRef?.startsWith("eval:")) {
      return { targetExecutor: null, highRisk: false, reason: "评测任务只允许使用已选定的执行器，已禁止接管" };
    }
    if (!isExecutorFailureCause(input.cause)) {
      return { targetExecutor: null, highRisk: false, reason: "这不是执行器故障，不需要切换执行器" };
    }
    const lockedExecutorId = this.service.conversationSettings(input.task.conversationId)?.preferredExecutorId ?? null;
    if (lockedExecutorId) {
      return {
        targetExecutor: null,
        highRisk: false,
        reason: `执行器已锁定为 ${executorName(lockedExecutorId)}，不会自动切换到其他执行器`
      };
    }
    if (input.handoffsUsed >= input.settings.maxHandoffs) {
      return { targetExecutor: null, highRisk: false, reason: "已达到最大接管次数，所有已尝试执行器均未完成任务" };
    }
    const executorSettings = this.executorSettings();
    for (const candidate of EXECUTOR_FALLBACK_ORDER) {
      if (input.attemptedExecutors.has(candidate)) continue;
      if (!this.executorEnabledForTask(input.task, candidate)) continue;
      const health = this.executorHealth(candidate, executorSettings);
      if (!health.canRun) continue;
      const adapterCheck = this.adapters[candidate].canRun({
        task: input.task,
        prepared: null,
        settings: input.settings,
        executorSettings,
        modelSettings: this.modelSettingsForExecutor(candidate)
      });
      if (!adapterCheck.ok) continue;
      const evaluation = evaluateHandoff({
        service: this.service,
        task: input.task,
        targetExecutor: candidate,
        targetAvailable: true,
        targetEnabled: true,
        settings: input.settings,
        taskWorkspace: input.taskRoot
      });
      if (!evaluation.eligible || !evaluation.targetAvailable) continue;
      return { targetExecutor: candidate, highRisk: evaluation.highRisk, reason: evaluation.reason };
    }
    return { targetExecutor: null, highRisk: false, reason: "没有其他已启用且可用的执行器可以接管" };
  }

  private executorEnabledForTask(task: TaskRecord, executorId: ExecutorId): boolean {
    const settings = this.service.conversationSettings(task.conversationId);
    return !settings || settings.executorEnabled[executorId] !== false;
  }

  private nextActionForCause(cause: FailureCause): string {
    if (cause === "effect_uncertain") return "外部动作状态不确定，请先对账后再重试";
    if (cause === "interrupted") return "执行中断，可以重试";
    if (cause === "input_missing") return "缺少必要输入，补充后重试";
    if (cause === "permission") return "等待你授权后重试";
    if (cause === "budget") return "达到执行预算，等待你调整";
    return "执行未完成，可以重试";
  }

  private inheritedPackId(taskId: string): string | null {
    const job = this.service.store.getDelegationJobByChildTask(taskId);
    if (job?.contextPackRef?.startsWith("ctxpack:")) return job.contextPackRef;
    const parentTaskId = this.service.store.listTaskEdges({ childTaskId: taskId })[0]?.parentTaskId;
    if (!parentTaskId) return null;
    return this.service.store.listContextPacks({ scopeKind: "task", scopeId: parentTaskId, limit: 1 })[0]?.id ?? null;
  }

  private buildHandoffPrompt(task: TaskRecord, prepared: PreparedWorkspace, expectedOutputs: string[], packet: HandoffPacket, permissionNote: string, memoryContext: string): { prompt: string; packId: string | null } {
    const projected = this.projector.project({
      taskId: task.id,
      fromRunId: packet.fromRunId,
      fromExecutor: packet.fromExecutor,
      toExecutor: packet.toExecutor,
      remainingBudget: packet.remainingBudget,
      diagnosisSummary: packet.summary,
      outDir: prepared.outDir,
      purpose: "handoff",
      maxTokens: this.context.settings().projectionTokenBudget,
      memoryContext,
      packetOverride: packet
    });
    return {
      packId: projected.packId,
      prompt: [
      projected.prompt,
      "## 工作区",
      `- 当前工作区：${prepared.root}`,
      `- 本轮输出目录：${prepared.outDir}`,
      `- 期望产物：${expectedOutputs.join("、")}`,
      `- 任务：${task.title}`,
      "",
      "请先核对工作区和产物哈希，再从“下一步”继续执行；不要重复已经产生外部副作用的动作。" + permissionNote,
      ...(packet.libraryRefs && packet.libraryRefs.length > 0
        ? ["", "## 相关资料引用", ...packet.libraryRefs.map((ref) => `- ${ref}`)]
        : [])
      ].join("\n")
    };
  }

  private expandRefTool(packId: string): import("@hearth/agent-runtime").AgentTool {
    return {
      definition: {
        name: "expand_ref",
        description: "展开个人上下文包中的引用（ent:/st:/rel:/dec:/cmt:/mem:/src:/goal:/task:），读取被省略或摘要化的原文。",
        parameters: {
          type: "object",
          properties: { ref: { type: "string", description: "上下文包中的稳定引用" } },
          required: ["ref"],
          additionalProperties: false
        }
      },
      execute: async (input) => {
        const ref = input && typeof input === "object" && "ref" in input && typeof input.ref === "string" ? input.ref.trim() : "";
        if (!ref) return { content: "缺少 ref。", isError: true };
        return { content: this.contextBroker?.expandRef(ref, packId) ?? "上下文服务不可用。" };
      }
    };
  }

  private writeHandoffFile(
    task: TaskRecord,
    run: RunRecord,
    taskRoot: string,
    previousOutDir: string,
    handoffId: string,
    packet: HandoffPacket
  ): ReturnType<typeof createFileArtifact> {
    const markdown = this.projector.renderHandoffMarkdown(packet);
    const directory = join(taskRoot, ".hearth", "handoffs", handoffId);
    mkdirSync(directory, { recursive: true });
    const absolutePath = join(directory, "HANDOFF.md");
    writeFileSync(absolutePath, markdown, "utf8");
    writeFileSync(join(taskRoot, "HANDOFF.md"), markdown, "utf8");
    if (existsSync(previousOutDir)) writeFileSync(join(previousOutDir, "HANDOFF.md"), markdown, "utf8");
    const artifact = createFileArtifact({
      task,
      run,
      absolutePath,
      relativePath: `handoffs/${handoffId}/HANDOFF.md`
    });
    this.service.publishArtifact(artifact);
    return artifact;
  }

  private appendHandoffNotice(taskId: string, handoff: HandoffRecord, started = true): void {
    const task = this.service.store.getTask(taskId);
    if (!task?.conversationId) return;
    const summary = handoff.packet?.summary ?? handoff.diagnosis?.summary ?? handoff.reasonCode;
    const artifacts = handoff.packet?.artifacts.map((artifact) => artifact.path).slice(0, 5).join("、") || "无";
    const content = started
      ? `执行器已从 ${handoff.fromExecutor} 切换到 ${handoff.toExecutor} 继续。\n\n原因：${summary}\n已交接产物：${artifacts}`
      : `是否切换到 ${executorName(handoff.toExecutor)} 继续？`;
    try {
      this.service.appendChatMessage({
        id: randomUUID(), conversationId: task.conversationId, role: "assistant", content, taskId,
        attachments: [], createdAt: new Date().toISOString(), kind: "task_status", taskStatus: task.status
      });
    } catch {
      // Chat notice is best effort.
    }
  }

  private refreshProjectDossier(taskId: string): void {
    const task = this.service.store.getTask(taskId);
    if (!task?.projectId) return;
    const project = this.service.store.getLocalProject(task.projectId);
    if (!project) return;
    try {
      new DossierStore(DOSSIER_DIR).compile({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        tasks: this.service.store.listTasks().filter((item) => item.projectId === project.id)
      });
    } catch {
      // Dossier refresh is best effort and must never change the task outcome.
    }
  }

  private refreshTaskSummary(taskId: string, options: { lastFailure?: TaskError | null; handoffCount?: number } = {}): void {
    this.context.refreshSummary(taskId, options);
    const task = this.service.store.getTask(taskId);
    const state = this.context.getState(taskId);
    if (!task || !state) return;
    const modelSettings = this.modelSettingsForExecutor(task.executorId ?? "native");
    if (!modelSettings) return;
    const controller = new AbortController();
    this.summaryControllers.set(taskId, controller);
    let promise: Promise<void> = Promise.resolve();
    promise = maybeModelSummary({
      context: this.context,
      task,
      state,
      settings: modelSettings,
      signal: controller.signal
    }).then(() => undefined).catch(() => undefined).finally(() => {
      this.summaryTasks.delete(promise);
      if (this.summaryControllers.get(taskId) === controller) this.summaryControllers.delete(taskId);
    });
    this.summaryTasks.add(promise);
  }


}

function hashStable(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const MAX_RUN_CHECKPOINT_FILES = 40;
const MAX_RUN_CHECKPOINT_BYTES = 200 * 1024 * 1024;
const MILESTONE_CHECKPOINT_KINDS = new Set(["compaction", "final", "plan"]);

export function pruneRunCheckpointFiles(directory: string): void {
  const entries = readdirSync(directory)
    .filter((name) => /^\d+-(turn|tool|compaction|final|budget|waiting_input|plan)\.json$/.test(name))
    .map((name) => ({
      name,
      seq: Number(name.slice(0, name.indexOf("-"))),
      kind: name.slice(name.indexOf("-") + 1, -".json".length),
      bytes: statSync(join(directory, name)).size
    }))
    .sort((left, right) => left.seq - right.seq);

  const nonMilestones = entries.filter((entry) => !MILESTONE_CHECKPOINT_KINDS.has(entry.kind));
  const excess = Math.max(0, nonMilestones.length - MAX_RUN_CHECKPOINT_FILES);
  for (const entry of nonMilestones.slice(0, excess)) {
    unlinkSync(join(directory, entry.name));
  }

  let totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    - nonMilestones.slice(0, excess).reduce((sum, entry) => sum + entry.bytes, 0);
  for (const entry of nonMilestones.slice(excess)) {
    if (totalBytes <= MAX_RUN_CHECKPOINT_BYTES) break;
    unlinkSync(join(directory, entry.name));
    totalBytes -= entry.bytes;
  }
  for (const entry of entries.filter((item) => MILESTONE_CHECKPOINT_KINDS.has(item.kind) && item.kind !== "final")) {
    if (totalBytes <= MAX_RUN_CHECKPOINT_BYTES) break;
    unlinkSync(join(directory, entry.name));
    totalBytes -= entry.bytes;
  }

  for (const name of readdirSync(directory)) {
    if (name.endsWith(".tmp")) unlinkSync(join(directory, name));
  }
}

function digestWorkspace(root: string, limit = 5_000): string {
  const hash = createHash("sha256");
  let count = 0;
  const walk = (directory: string): void => {
    if (count >= limit) return;
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      if (count >= limit) return;
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(absolute);
        continue;
      }
      const stat = statSync(absolute);
      hash.update(`${relative(root, absolute).replace(/\\/g, "/")}\0${stat.size}\0${stat.mtimeMs}\n`);
      count += 1;
    }
  };
  walk(root);
  return hash.digest("hex");
}

function policyPermissionMode(mode: ApprovalMode | "read-only" | "guarded" | "workspace" | "full"): "read-only" | "guarded" | "workspace" | "full" {
  return mode === "necessary" ? "guarded" : mode;
}

function applyDegradationBudget(budget: RunBudget, directive: DegradationDirective): RunBudget {
  if (directive.maxToolCallsPerRun === null) return budget;
  const limit = Math.max(0, directive.maxToolCallsPerRun);
  return {
    ...budget,
    maxToolCalls: budget.maxToolCalls === undefined ? limit : Math.min(budget.maxToolCalls, limit)
  };
}

function dshApprovalMetadata(request: DshApprovalRequest): Record<string, unknown> {  return {
    provider: "deepseek-harness",
    sessionId: request.sessionId,
    toolName: request.toolName,
    ...(request.callId ? { callId: request.callId } : {}),
    ...(request.reason ? { reason: clipText(request.reason, 2_000) } : {})
  };
}

function effectForActionClass(actionClass: string): EffectLevel {
  switch (actionClass) {
    case "local_read":
    case "browser_read":
    case "external_read":
    case "host_read":
      return "read";
    case "local_delete":
      return "destructive";
    case "external_write":
    case "skill_install":
      return "external";
    case "local_write":
    case "local_exec":
    case "desktop":
    default:
      return "write";
  }
}

function policyActionForTool(
  toolName: string,
  classification: { actionClass: string },
  args: unknown
): PolicyAction {
  return {
    tool: toolName,
    args: args ?? null,
    effect: effectForActionClass(classification.actionClass)
  };
}

function policyActionFromResolved(action: ResolvedAction, toolName: string): PolicyAction {
  const paths = [
    ...action.files.map((file) => file.pathRealPath),
    ...(action.hostFile ? [action.hostFile.pathRealPath] : [])
  ];
  const domains = [
    ...(action.network?.host ? [action.network.host] : []),
    ...(action.browser?.host ? [action.browser.host] : [])
  ];
  const effect: EffectLevel = action.kind === "file_delete" || action.kind === "shell"
    ? (action.kind === "file_delete" || action.sideEffectClass === "local_irreversible" ? "destructive" : "write")
    : action.kind === "network" || action.kind === "mcp" || action.kind === "email" || action.kind === "calendar"
      ? ((action.network?.method ?? "").toUpperCase() === "GET" ? "read" : "external")
      : action.kind === "browser"
        ? (["read", "assert", "screenshot", "open", "navigate", "download"].includes(action.browser?.action ?? "") ? "read" : "external")
        : action.kind === "host_file"
          ? "read"
          : action.kind === "desktop"
            ? "write"
            : "write";
  return {
    tool: toolName,
    args: { actionDigest: action.actionDigest, summary: action.summary, risk: action.risk },
    ...(paths.length > 0 ? { paths } : {}),
    ...(domains.length > 0 ? { domains } : {}),
    effect
  };
}

function dshToolApprovalSummary(request: DshApprovalRequest): string {
  const reason = request.reason ? `：${clipText(request.reason, 240)}` : "";
  return `DeepSeek Harness 请求执行工具 ${request.toolName}${reason}`;
}

function approvalArguments(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length <= 16_000) return JSON.parse(serialized) as unknown;
    return { truncated: true, preview: serialized.slice(0, 16_000) };
  } catch {
    return { truncated: true, preview: String(value).slice(0, 16_000) };
  }
}

function errorCode(error: unknown): string | null {
  if (!error || typeof error !== "object" || !("code" in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export function resolveToolAction(input: {
  toolName: string;
  argumentsValue: unknown;
  mcpArgumentsValue?: unknown;
  summary: string;
  workspaceRoot: string;
  permissionMode: PermissionMode;
  context: "interactive" | "scheduled";
  browserUrl?: string | null;
  browserElementName?: string | null;
}): ResolvedAction | null {
  const args = input.argumentsValue && typeof input.argumentsValue === "object"
    ? input.argumentsValue as Record<string, unknown>
    : {};
  const permissionMode = input.permissionMode;
  let proposal: ActionProposal | null = null;
  const mcp = parseMcpToolName(input.toolName);
  if (mcp) {
    proposal = {
      kind: "mcp",
      summary: input.summary,
      mcp: {
        ...mcp,
        argumentsDigest: actionDigest(input.mcpArgumentsValue ?? input.argumentsValue)
      }
    };
  } else if (input.toolName === "shell" && typeof args.command === "string" && args.command.trim()) {
    const windows = process.platform === "win32";
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    proposal = {
      kind: "shell",
      summary: input.summary,
      command: {
        executable: windows ? (existsSync(powershell) ? powershell : "powershell.exe") : "sh",
        argv: windows ? ["-NoProfile", "-NonInteractive", "-Command", args.command] : ["-c", args.command],
        cwd: input.workspaceRoot,
        shell: windows ? "powershell" : "sh"
      }
    };
  } else if (input.toolName === "write_file" || input.toolName === "write_spreadsheet" || input.toolName === "write_document" || input.toolName === "edit_file") {
    const path = typeof args.path === "string" ? args.path : typeof args.fileName === "string" ? args.fileName : null;
    if (path) {
      const absolute = isAbsolute(path) ? resolve(path) : resolve(input.workspaceRoot, path);
      proposal = {
        kind: "file_write",
        summary: input.summary,
        files: [{ path: absolute, mode: existsSync(absolute) ? "replace" : "create" }]
      };
    }
  } else if (input.toolName === "apply_patch" && typeof args.patch === "string") {
    const files = patchFileTargets(args.patch, input.workspaceRoot);
    if (files.length > 0) {
      proposal = {
        kind: "file_write",
        summary: input.summary,
        files,
        targetRevision: `patch-sha256:${createHash("sha256").update(args.patch).digest("hex")}`
      };
    }
  } else if (input.toolName === "read_desktop_file") {
    const path = typeof args.path === "string" && args.path.trim() ? args.path : null;
    if (path) {
      proposal = {
        kind: "host_file",
        summary: input.summary,
        hostFile: { path: resolveDesktopFilePath(path), mode: "read" }
      };
    }
  } else if (input.toolName.startsWith("browser_") && input.toolName !== "browser_read" && input.toolName !== "browser_screenshot" && input.toolName !== "browser_assert") {
    const url = typeof args.url === "string" && args.url.trim()
      ? args.url.trim()
      : input.browserUrl ?? "";
    if (url) {
      proposal = {
        kind: "browser",
        summary: input.summary,
        browser: {
          url,
          action: input.toolName.slice("browser_".length),
          ...(typeof args.tabId === "string" ? { tabId: args.tabId } : {}),
          ...(typeof args.ref === "string" ? { elementRef: args.ref } : {}),
          ...(input.browserElementName ? { elementName: input.browserElementName } : {}),
          ...(typeof args.key === "string" ? { key: args.key } : {}),
          ...(typeof args.text === "string" ? { inputDigest: actionDigest(args.text) } : {}),
          ...(typeof args.pageDigest === "string" ? { pageDigest: args.pageDigest } : {})
        }
      };
    }
  } else if (input.toolName === "fetch_url" && typeof args.url === "string") {
    try {
      const url = new URL(args.url);
      proposal = {
        kind: "network",
        summary: input.summary,
        network: {
          host: url.hostname,
          ...(url.port ? { port: Number(url.port) } : {}),
          method: "GET"
        }
      };
    } catch {
      proposal = null;
    }
  } else if (input.toolName === "capture_screen") {
    const path = typeof args.path === "string" ? args.path : "desktop.png";
    const absolute = isAbsolute(path) ? resolve(path) : resolve(input.workspaceRoot, path);
    proposal = {
      kind: "desktop",
      summary: input.summary,
      files: [{ path: absolute, mode: existsSync(absolute) ? "replace" : "create" }]
    };
  }
  if (!proposal) return null;
  return resolveAction({
    proposal,
    permissionMode,
    context: input.context,
    sessionRoot: input.workspaceRoot
  });
}

function patchFileTargets(patch: string, workspaceRoot: string): ActionFileTarget[] {
  const files = new Map<string, ActionFileTarget>();
  for (const line of patch.split(/\r?\n/)) {
    const match = /^\*\*\* (Update File|Add File|Delete File):\s*(.+?)\s*$/.exec(line);
    if (!match) continue;
    const rawPath = match[2];
    if (!rawPath) continue;
    const absolute = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workspaceRoot, rawPath);
    if (match[1] === "Delete File" && !existsSync(absolute)) continue;
    const mode = match[1] === "Add File" ? "create" : match[1] === "Delete File" ? "delete" : "replace";
    files.set(absolute, { path: absolute, mode });
  }
  return [...files.values()];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function expectedOutputsForTask(task: TaskRecord): string[] {
  if (wantsDirectFileRead(task.goal) && !(task.expectedOutputs ?? []).some((output) => output !== "result.md")) return [];
  const declared = task.expectedOutputs?.length ? task.expectedOutputs : ["result.md"];
  const hasImage = declared.some((output) => /\.(png|jpe?g|webp)$/i.test(output));
  if (!hasImage && wantsScreenshot(task.title + " " + task.goal)) return ["desktop.png"];
  return declared;
}
function isTerminalStatus(status: TaskRecord["status"] | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled" || status === "recoverable";
}

function clipText(text: string, max: number): string {
  const normalized = text.trim();
  return normalized.length > max ? `${normalized.slice(0, max)}��` : normalized;
}

function safeStringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function budgetDimensionLabel(dimension: BudgetDimension): string {
  if (dimension === "turns") return "轮次";
  if (dimension === "toolCalls") return "工具调用";
  if (dimension === "tokens") return "Token";
  return "执行时长";
}

function formatBudgetValue(dimension: BudgetDimension, value: number): string {
  if (dimension === "duration") return `${Math.round(value / 1000)} 秒`;
  return new Intl.NumberFormat("zh-CN").format(Math.max(0, Math.round(value)));
}

/**
 * A retry inherits published files but not the previous run's bookkeeping.
 * Journals, checkpoints and caches would otherwise grow exponentially per
 * attempt, while tool outputs referenced by a snapshot stay readable.
 */
export function inheritPreviousOutput(previousOutDir: string, outDir: string, checkpointBody: unknown): void {
  cpSync(previousOutDir, outDir, {
    recursive: true,
    force: true,
    filter: (source) => {
      const first = relative(previousOutDir, source).split(/[\\/]/)[0];
      return first !== ".hearth";
    }
  });
  const references = new Set<string>();
  for (const match of JSON.stringify(checkpointBody ?? {}).matchAll(/\.hearth[\\/]+tool-results[\\/]+([a-f0-9]{16}\.txt)/g)) {
    if (match[1]) references.add(match[1]);
  }
  if (references.size === 0) return;
  const directory = join(outDir, ".hearth", "tool-results");
  mkdirSync(directory, { recursive: true });
  for (const name of references) {
    const source = join(previousOutDir, ".hearth", "tool-results", name);
    if (existsSync(source)) cpSync(source, join(directory, name), { force: true });
  }
}
