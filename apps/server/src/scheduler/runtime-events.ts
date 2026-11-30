import { isTextDraftTask, DRAFT_INSTRUCTION } from "../draft-intent.ts";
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
import { checkpointSnapshotFromEvent, RUNTIME_CHECKPOINT_EVENT, runtimeJournalEvents, SqliteRuntimeJournal } from "../sqlite-runtime-journal.ts";
import type { ApprovalMode, BudgetDimension, BudgetExhaustion, ContextItem, ContextSettings, ContextUsageSnapshot, DelegationJob, DelegationResult, ExecutorId, ExecutorSettings, FailureCause, FailureDiagnosis, HandoffPacket, HandoffRecord, RunBudget, RunCheckpointProof, RunCheckpointRecord, RunRecord, TaskError, TaskFollowUpRecord, TaskLease, TaskPauseResult, TaskProgressDetail, TaskRecord, TaskResumeReference, TeamOutcome } from "@hearth/core";
import { runCodex } from "@hearth/codex-executor";
import type { DshApprovalOutcome, DshApprovalRequest, DshContextEvent } from "@hearth/deepseek-executor";
import type { ApprovalRequest, ApprovalManager, PendingToolApproval, ToolApprovalDecision } from "../approvals.ts";
import type { HostKernel } from "../host-kernel.ts";
import { actionDigest, decideActionPolicy, resolveAction, type ActionFileTarget, type ActionProposal, type PermissionMode, type ResolvedAction } from "../action-resolver.ts";
import { createFileArtifact, missingExpectedOutputs, publishArtifacts } from "../artifacts.ts";
import { diffWorkspace, formatChangeManifest, snapshotWorkspace, type WorkspaceSnapshot } from "../change-manifest.ts";
import { BROWSER_ENABLED, BROWSER_EVIDENCE_DIR, BROWSER_EXTENSION_TOKEN_PATH, BROWSER_MCP_OUTPUT_DIR, BROWSER_PROFILE_DIR, BROWSER_RECIPE_DIR, BROWSER_STATE_PATH, CONTEXT_BLOB_DIR, DOSSIER_DIR, EXECUTOR_SETTINGS_PATH, GIT_CACHE_DIR, MASTER_KEY_PATH, MODEL_SETTINGS_PATH, REPO_ROOT, SOURCE_CONTENT_DIR, WORKSPACE_DIR } from "../config.ts";
import { DossierStore } from "../dossier.ts";
import { rememberSystemContext } from "../system-context-registry.ts";
import { TenantError, TenantRegistry } from "../tenants/quota.ts";
import { BrowserEvidenceStore } from "../browser-evidence.ts";
import { BrowserService } from "../browser-service.ts";
import { BrowserSessionManager, redactBrowserUrl, type BrowserTakeoverKind } from "../browser-session.ts";
import { SecretBox } from "../secrets.ts";
import { createBrowserTools } from "../browser-tools.ts";
import { browserToolSecrets, redactBrowserToolArguments, redactKnownSecrets, sanitizeNativeCheckpoint } from "../browser-redaction.ts";
import { ContextService, estimateTokens } from "../context.ts";
import { DelegationError, DelegationService } from "../delegation.ts";
import type { BackgroundToolService } from "../background-tools.ts";
import type { ConversationContextService } from "../conversation-context.ts";
import { diagnoseFailure as diagnoseFailureModel } from "../context-diagnosis.ts";
import { classifyFailure, decideFailure, evaluateHandoff, isExecutorFailureCause, type FailureDecision } from "../context-policy.ts";
import { ContextProjector } from "../context-projector.ts";
import { maybeModelSummary } from "../context-summary.ts";
import { HandoffService } from "../handoff.ts";
import { loadExecutorSettings } from "../executor-settings.ts";
import { executorHealth as readExecutorHealth } from "../executor-runtime.ts";
import { sanitizeProgressDetail } from "../progress-detail.ts";
import { buildRunEvidence, type AgentModeEvidence, type RunEvidenceOperation } from "../run-evidence.ts";
import { EXECUTOR_FALLBACK_ORDER, executorName, resolveExecutorId } from "../executors.ts";
import { extractProposedComment, inspectRepository, readPrPreview, validatePullRequestPreview } from "../github.ts";
import { canBlindRetry, classifyFailureClass, decideDisposition } from "../failure-policy.ts";
import type { CommandRunner } from "../github.ts";
import { MemoryService, projectMemoryScope } from "../memory.ts";
import { DEFAULT_LEASE_HEARTBEAT_MS, LeaseError, TaskLeaseService } from "../leases.ts";
import { SandboxService } from "../sandbox.ts";
import { toolApprovalSummary } from "../tool-policy.ts";
import { classifyTool } from "../action-policy.ts";
import { createMcpTools, parseMcpToolName } from "../mcp-tools.ts";
import type { McpServerService } from "../mcp-servers.ts";
import { DEFAULT_RUN_BUDGET, nativePermissionsFor, runNativeTask } from "../native-executor.ts";
import type { EvidenceService } from "../evidence/service.ts";
import type { EffectLevel, PolicyAction } from "../evidence/policy.ts";
import type { DegradationDirective } from "../evidence/cost.ts";
import type { EffectiveHarnessConfig } from "../evidence/variant.ts";
import { ContextBroker } from "../context-broker.ts";
import type { LibraryService } from "../library/service.ts";
import { createLibraryTools } from "../library/tools.ts";
import type { LibraryMcpLaunch } from "../library/mcp-runtime.ts";
import { mcpBridgeLaunch } from "../mcp-bridge-runtime.ts";
import { OntologyService } from "../ontology.ts";
import { createPersonalReadTools } from "../personal-tools.ts";
import { createAgentTool, createSubagentResumeHandler, createSubagentTool, MAX_SUBAGENTS, MAX_TOTAL_SUBAGENTS, type SubagentFinishedInfo } from "../subagents.ts";
import { agentModePrompt, resolveAgentMode, TEAM_AGENT_TYPES, TEAM_RECEIPT_SCHEMA, type AgentModeResolution } from "../agent-mode.ts";
import { teamCapabilityFor } from "../team-capability.ts";
import { createAgentLifecycleTools, SubagentTaskManager } from "../subagent-manager.ts";
import { createJobTools } from "../job-tools.ts";
import { OntologyWriter } from "../ontology-writer.ts";
import { chatModelConfigured, loadModelSettings, type ModelSettings } from "../model-settings.ts";
import { prepareTaskRuntime, type RuntimePreparation } from "../runtime.ts";
import type { HearthService } from "../service.ts";
import { createControlGoalTools } from "../goal-tools.ts";
import type { GoalService } from "../goals.ts";
import { buildPlanningPrompt, type PlanService } from "../plans.ts";
import { buildDeliveryRepairPrompt, buildTaskPrompt, prepareWorkspace, UnsupportedInputError, type PreparedWorkspace, type TaskApprovalKind } from "../workspace.ts";
import { wantsDirectFileRead, wantsPublicWebResearch, wantsScreenshot } from "../task-intent.ts";
import type { WebSearchService } from "../web-search.ts";
import type { SkillService } from "../skills/service.ts";
import { createSkillTools } from "../skill-tools.ts";
import { SqliteOperationLedger } from "../sqlite-operation-ledger.ts";
import { TaskWorktreeService } from "../worktrees.ts";
import { getBackgroundTaskRegistry } from "../background-tasks.ts";
import { evaluateRunRecovery, runChainFor, stableDigest, type RecoveryDecision, type RecoveryReason, type RecoveryView } from "../run-recovery.ts";

import { createExecutorAdapters, type CodexContextItem, type CodexRunner, type DshRunner, type ExecutionOutcome, type ExecutorAdapter, type ExecutorAttemptContext, type NativeRunner } from "../executor-adapter.ts";
export type { CodexRunner, NativeRunner } from "../executor-adapter.ts";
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
import { hashStable, stableJson, pruneRunCheckpointFiles, digestWorkspace, policyPermissionMode, applyDegradationBudget, dshApprovalMetadata, effectForActionClass, policyActionForTool, policyActionFromResolved, dshToolApprovalSummary, approvalArguments, errorCode, resolveToolAction, patchFileTargets, errorMessage, expectedOutputsForTask, isTerminalStatus, clipText, safeStringify, budgetDimensionLabel, formatBudgetValue, inheritPreviousOutput } from "./helpers.ts";
import type { SchedulerHost } from "./host.ts";

export function finishWaitingInput(host: SchedulerHost, taskId: string, run: RunRecord, result: ExecutionOutcome): AttemptResult {
    const usage = host.usageWithMetrics(result.usage, result.turns, result.toolCalls);
    host.service.updateRun(run.id, taskId, { status: "waiting_input", endedAt: new Date().toISOString(), usage, failure: null });
    const waitingKind = result.waitingKind ?? "needs_input";
    const task = host.service.updateTask(taskId, {
      status: "waiting_input", currentRunId: run.id,
      nextAction: waitingKind === "plan_approval" ? "等待你确认计划后继续" : "等待你补充信息",
      error: null, resultSummary: result.question ?? result.finalResponse,
      waitingKind
    }, run.id);
    host.goals?.onTaskGated(task, "needs_input");
    if (host.plans && task.planId && task.mode === "plan" && result.planSubmitted) {
      const planMarkdown = result.planMarkdown?.trim() || result.finalResponse.trim();
      try {
        host.plans.onPlanningTaskReady(taskId, planMarkdown, result.planPath ?? null, {
          runId: run.id
        });
      } catch (error) {
        host.capture({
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
    host.refreshTaskSummary(taskId);
    return { status: "waiting_input", run: { ...run, status: "waiting_input", usage }, executorId: run.executorId ?? "codex", outDir: host.outDirForRun(taskId, run), error: null, failure: null, aborted: false, leaseLost: false, cancelled: false };
}

export function finishBudgetExhausted(host: SchedulerHost, taskId: string, run: RunRecord, result: ExecutionOutcome, budget: RunBudget): AttemptResult {
    const task = host.service.requireTask(taskId);
    const usage = host.usageWithMetrics(result.usage, result.turns, result.toolCalls);
    const effective = host.effectiveBudget(task);
    const dimension = result.budgetExhaustion?.dimension ?? host.inferBudgetDimension(result, budget);
    const previousRuns = host.service.store.listRuns(taskId).filter((candidate: any) => candidate.id !== run.id);
    const previous = host.usageForRuns(previousRuns);
    const runValues = {
      turns: Math.max(0, result.turns ?? usage?.turns ?? 0),
      toolCalls: Math.max(0, result.toolCalls ?? usage?.toolCalls ?? 0),
      tokens: (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0),
      duration: run.startedAt ? Math.max(0, Date.now() - Date.parse(run.startedAt)) : 0
    };
    const exhaustion: BudgetExhaustion = {
      dimension,
      used: (dimension === "duration" ? previous.durationMs : previous[dimension as keyof typeof previous]) + runValues[dimension as keyof typeof runValues],
      limit: effective[host.budgetLimitKey(dimension)] ?? 0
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
    host.service.updateRun(run.id, taskId, { status: "failed", endedAt: new Date().toISOString(), usage, failure });
    const waitingTask = host.service.updateTask(taskId, {
      status: "waiting_budget",
      currentRunId: run.id,
      nextAction: "预算已触顶，等待扩展",
      error: failure,
      resultSummary: result.finalResponse.trim() || message
    }, run.id);
    host.goals?.onTaskInterrupted(waitingTask, "budget", message);
    host.publishProgress(taskId, run.id, "budget", message, {
      eventType: "budget.exhausted",
      status: "waiting_budget",
      text: `${exhaustion.used}/${exhaustion.limit}`,
      ...(run.executorId ? { executorId: run.executorId } : {})
    });
    const event = host.service.store.appendEvent({
      type: "task.budget.exhausted",
      taskId,
      runId: run.id,
      payload: { ...exhaustion, effectiveBudget: effective, at: new Date().toISOString() }
    });
    host.service.bus.publish(event);
    host.refreshTaskSummary(taskId, { lastFailure: failure });
    return {
      status: "waiting_budget",
      run: { ...run, status: "failed", usage, failure },
      executorId: run.executorId ?? "codex",
      outDir: host.outDirForRun(taskId, run),
      error: null,
      failure,
      aborted: false,
      leaseLost: false,
      cancelled: false
    };
}

export function inferBudgetDimension(host: SchedulerHost, result: ExecutionOutcome, budget: RunBudget): BudgetDimension {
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

export function budgetLimitKey(host: SchedulerHost, dimension: BudgetDimension): keyof RunBudget {
    if (dimension === "turns") return "maxTurns";
    if (dimension === "toolCalls") return "maxToolCalls";
    if (dimension === "tokens") return "maxTokens";
    return "maxDurationMs";
}

export function markRunFailed(host: SchedulerHost, taskId: string, runId: string, error: unknown, aborted: boolean, leaseEpoch: number): { failure: TaskError | null; cancelled: boolean; leaseLost: boolean } {
    const endedAt = new Date().toISOString();
    const task = host.service.store.getTask(taskId);
    if (!task) return { failure: null, cancelled: false, leaseLost: false };
    try {
      host.leases.assertHeld(taskId, leaseEpoch);
    } catch {
      host.service.updateRun(runId, taskId, {
        status: "failed", endedAt,
        failure: { kind: "lease_fenced", message: "任务已被其他实例接管，这次执行的结果已丢弃", recoverable: false, guidance: "以当前任务所有者记录的状态为准" }
      });
      return { failure: null, cancelled: false, leaseLost: true };
    }
    const userCancelled = host.cancelled.has(taskId) || task.status === "cancelled";
    if (userCancelled) {
      host.service.updateRun(runId, taskId, { status: "cancelled", endedAt });
      return { failure: null, cancelled: true, leaseLost: false };
    }
    const failure = host.taskErrorFor(error, aborted);
    // Always leave a diagnostic line: a stopped run must never be silent in the
    // host log, even when the UI already renders the same reason.
    console.error(
      `[scheduler] task failed task=${taskId} run=${runId} kind=${failure.kind}` +
      `${failure.code ? ` code=${failure.code}` : ""}: ${failure.message}`,
      error instanceof Error ? error.stack ?? error.message : error
    );
    host.service.updateRun(runId, taskId, { status: "failed", endedAt, failure });
    const currentTask = host.service.store.getTask(taskId);
    if (currentTask) {
      try {
        host.context.recordFailure(currentTask, runId, currentTask.executorId ?? "codex", error);
      } catch {
        // Failure capture is best effort.
      }
    }
    return { failure, cancelled: false, leaseLost: false };
}

export function taskErrorFor(host: SchedulerHost, error: unknown, aborted: boolean): TaskError {
    const message = error instanceof Error ? error.message : String(error);
    const agentFailure = error instanceof Error ? (error as Error & { agentFailure?: AgentFailure }).agentFailure : undefined;
    if (aborted && host.stopping) {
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

export function decideNextAction(host: SchedulerHost, input: {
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
        reason: input.diagnosis.summary || host.nextActionForCause(input.effectiveCause)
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
    const settings = host.executorSettings();
    const health = host.executorHealth(targetExecutor, settings);
    const targetEnabled = host.executorEnabledForTask(input.task, targetExecutor);
    const adapterCheck = host.adapters[targetExecutor].canRun({
      task: input.task,
      prepared: null,
      settings: input.settings,
      executorSettings: settings,
      modelSettings: host.modelSettingsForExecutor(targetExecutor)
    });
    const evaluation = evaluateHandoff({
      service: host.service, task: input.task, targetExecutor,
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

export async function diagnoseFailure(host: SchedulerHost, taskId: string, task: TaskRecord, run: RunRecord, error: unknown, cause: FailureCause, targetExecutor: ExecutorId | null): Promise<FailureDiagnosis> {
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
      const items = [...host.context.listItems(taskId, { limit: 50 }).items].reverse();
      contextTokens = estimateTokens(items.map((item) => item.content).join("\n"));
      const modelSettings = host.modelSettingsForExecutor(task.executorId ?? "native");
      const modelDiagnosis = modelSettings
        ? await diagnoseFailureModel({ settings: modelSettings, task, run, error, cause, items })
        : null;
      if (modelDiagnosis) diagnosis = modelDiagnosis;
    }
    try {
      host.context.recordDiagnosis(diagnosis, {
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

export function captureDshContextEvent(host: SchedulerHost, task: TaskRecord, run: RunRecord, event: DshContextEvent): void {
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
    host.capture({
      ...base,
      kind,
      role: event.role,
      content: event.content,
      provenance: { source: "deepseek-harness", eventType: event.type, seq: event.seq },
      executorEventId: event.executorEventId
    });
    if (event.usage) {
      host.capture({
        ...base,
        kind: "usage",
        role: "system",
        content: JSON.stringify(event.usage),
        provenance: { source: "deepseek-harness", eventType: event.type, usage: event.usage },
        executorEventId: `${event.executorEventId}:usage`
      });
      host.rememberTaskContextUsage(task, "deepseek-harness", event.usage.inputTokens, event.usage.outputTokens ?? 0, {
        executor: event.usage.inputTokens
      });
    }
}

export function recordRunInput(host: SchedulerHost, task: TaskRecord, run: RunRecord, pendingInput: string): void {
    const inputs = task.inputs.map((item) => `${item.kind}: ${item.label}`).join("\n") || "无额外输入";
    host.capture({
      taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: run.executorId ?? null,
      kind: "task_input", role: "user",
      content: [`目标：${task.goal}`, `输入：\n${inputs}`, `期望产物：${(task.expectedOutputs ?? expectedOutputsForTask(task)).join("、")}`].join("\n\n"),
      provenance: { source: "scheduler", attempt: run.attempt }, executorEventId: `task-input:${run.id}`
    });
    if (pendingInput.trim()) {
      host.capture({
        taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: run.executorId ?? null,
        kind: "user_message", role: "user", content: pendingInput,
        provenance: { source: "user-pending-input" }, executorEventId: `user-input:${run.id}`
      });
    }
}

export function capture(host: SchedulerHost, input: Parameters<ContextService["record"]>[0]): void {
    try {
      if (host.context.settings().mode !== "off") host.context.record(input);
    } catch {
      // Context capture must never break task execution.
    }
}

export function rememberTaskContextUsage(host: SchedulerHost, task: TaskRecord,
    executorId: ExecutorId,
    inputTokens: number,
    outputTokens: number,
    breakdown: Record<string, number>): void {
    if (!task.conversationId || inputTokens <= 0) return;
    try {
      const settings = host.modelSettingsForExecutor(executorId);
      host.conversationContext?.rememberUsage(task.conversationId, {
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

export function rememberBrowserSecrets(host: SchedulerHost, runId: string, toolName: string, args: unknown): void {
    const secrets = browserToolSecrets(toolName, args);
    if (secrets.length === 0) return;
    const known = host.browserSecretsByRun.get(runId) ?? new Set<string>();
    for (const secret of secrets) known.add(secret);
    host.browserSecretsByRun.set(runId, known);
}

export function captureNativeEvent(host: SchedulerHost, task: TaskRecord, run: RunRecord, event: RuntimeEvent): void {
    const base = { taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: "native" as const, role: "system" as const };
    if (event.type === "prompt.snapshot") {
      // Prompt/tool hashes must reach the evidence plane, not just the UI.
      try {
        const envelope = host.service.store.appendEvent({
          type: "runtime.prompt.snapshot",
          taskId: task.id,
          runId: run.id,
          payload: {
            ...event,
            registryVersion: "native-v1",
            finalPromptHash: event.systemPromptHash,
            toolCount: null,
            toolPolicy: "full",
            contextPolicyVersion: `context-${host.context.settings().mode}`,
            compactionThreshold: host.context.settings().conversationCompactRatio ?? null
          }
        });
        host.service.bus.publish(envelope);
      } catch {
        // Evidence capture never fails a run.
      }
      host.capture({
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
      host.capture({ ...base, kind: "usage", content: JSON.stringify({
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cachedInputTokens: event.cachedInputTokens,
        estimatedTokens: event.estimatedTokens
      }), provenance: { source: "native", turn: event.turn, measured: true }, executorEventId: `native:${event.turn}:usage` });
      host.rememberTaskContextUsage(task, "native", event.inputTokens, event.outputTokens, breakdown);
      return;
    }
    if (event.type === "assistant.message") {
      const content = redactKnownSecrets(event.text, host.browserSecretsByRun.get(run.id) ?? []);
      host.capture({ ...base, kind: "assistant_message", role: "assistant", content, provenance: { source: "native", turn: event.turn }, executorEventId: `native:${event.turn}:assistant` });
      return;
    }
    if (event.type === "todos.updated") {
      host.publishProgress(task.id, run.id, "todos", "待办已更新", {
        todos: event.todos.map((todo) => ({ id: todo.id, content: todo.content, status: todo.status }))
      });
      return;
    }
    if (event.type === "tool.started") {
      host.rememberBrowserSecrets(run.id, event.call.name, event.call.arguments);
      const visibleArguments = redactBrowserToolArguments(event.call.name, event.call.arguments);
      host.capture({ ...base, kind: "tool_call", content: `${event.call.name}\n${safeStringify(visibleArguments)}`, provenance: { source: "native", turn: event.turn, toolCallId: event.call.id, tool: event.call.name }, executorEventId: `native:tool:${event.call.id}:started` });
      return;
    }
    if (event.type === "tool.finished") {
      host.rememberBrowserSecrets(run.id, event.call.name, event.call.arguments);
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
      const secrets = host.browserSecretsByRun.get(run.id) ?? [];
      const visibleResult = redactKnownSecrets(event.result.content, secrets);
      host.capture({ ...base, kind: "tool_result", role: "tool", content: visibleResult, provenance, executorEventId: `native:tool:${event.call.id}:finished` });
      return;
    }
    if (event.type === "job.registered" || event.type === "job.settled") {
      const persisted = host.service.store.appendEvent({
        type: event.type,
        taskId: task.id,
        runId: run.id,
        payload: { jobId: event.jobId, kind: event.kind, status: event.status, at: new Date().toISOString() }
      });
      host.service.bus.publish(persisted);
      host.capture({ ...base, kind: "notice", content: `${event.type === "job.registered" ? "Job 已登记" : "Job 已收口"}：${event.kind} ${event.jobId} (${event.status})`, provenance: { source: "native", jobId: event.jobId, jobKind: event.kind }, executorEventId: `native:${event.type}:${event.jobId}:${event.status}` });
      return;
    }
    if (event.type === "tool.orphaned") {
      host.recordWatchdog(task, run, "tool_orphaned", `${event.name} 在超时后仍未响应中止，可能仍在后台执行`, "warn");
      host.capture({ ...base, kind: "notice", content: `工具孤儿：${event.name} ${event.message}`, provenance: { source: "native", toolCallId: event.callId, tool: event.name }, executorEventId: `native:tool-orphaned:${event.callId}` });
      return;
    }
    if (event.type === "retry.scheduled") {
      host.capture({ ...base, kind: "notice", content: `模型暂时不可用（${event.code}），第 ${event.attempt} 次重试将在 ${Math.ceil(event.delayMs / 1000)} 秒后开始`, provenance: { source: "native", attempt: event.attempt, delayMs: event.delayMs, code: event.code }, executorEventId: `native:retry:${event.attempt}:scheduled` });
      return;
    }
    if (event.type === "retry.started") {
      host.capture({ ...base, kind: "notice", content: `第 ${event.attempt} 次模型重试开始`, provenance: { source: "native", attempt: event.attempt }, executorEventId: `native:retry:${event.attempt}:started` });
      return;
    }
    if (event.type === "stall.warned") {
      host.recordWatchdog(task, run, "run_stalled_warning", `主运行已 ${Math.round(event.idleMs / 60000)} 分钟没有进展`, "warn");
      host.capture({ ...base, kind: "notice", content: `主运行可能停滞：${Math.round(event.idleMs / 60000)} 分钟无进展`, provenance: { source: "native", idleMs: event.idleMs }, executorEventId: `native:stall:warned:${event.idleMs}` });
      return;
    }
    if (event.type === "stall.detected") {
      host.recordWatchdog(task, run, "run_stalled", `主运行已 ${Math.round(event.idleMs / 60000)} 分钟没有进展，已中止`, "pause");
      host.capture({ ...base, kind: "notice", content: `主运行停滞，已中止：${Math.round(event.idleMs / 60000)} 分钟无进展`, provenance: { source: "native", idleMs: event.idleMs }, executorEventId: `native:stall:detected:${event.idleMs}` });
      return;
    }
    if (event.type === "journal.failed") {
      host.capture({ ...base, kind: "notice", content: `运行日志写入失败：${event.message}`, provenance: { source: "native" }, executorEventId: "native:journal-failed" });
      return;
    }
    if (event.type === "checkpoint.created") {
      host.capture({ ...base, kind: "checkpoint", content: `${event.kind} checkpoint #${event.seq}`, provenance: { source: "native", seq: event.seq, checkpointKind: event.kind }, executorEventId: `native:checkpoint:${event.seq}:${event.kind}` });
      return;
    }
    if (event.type === "checkpoint.failed") {
      host.capture({ ...base, kind: "notice", content: `检查点保存失败：${event.message}`, provenance: { source: "native", seq: event.seq }, executorEventId: `native:checkpoint-failed:${event.seq}` });
      return;
    }
    if (event.type === "budget.exceeded") {
      host.capture({ ...base, kind: "notice", content: `达到预算上限：${event.budget} (${event.limit})`, provenance: { source: "native", budget: event.budget, limit: event.limit }, executorEventId: `native:budget:${event.budget}:${event.limit}` });
      return;
    }
    if (event.type === "compacted") {
      host.capture({ ...base, kind: "notice", content: `上下文压缩：${event.before} → ${event.after}`, provenance: { source: "native", before: event.before, after: event.after }, executorEventId: `native:compacted:${event.before}:${event.after}` });
      return;
    }
    if (event.type === "notice") {
      host.capture({ ...base, kind: "notice", content: event.message, provenance: { source: "native" }, executorEventId: `native:notice:${createHash("sha256").update(event.message).digest("hex").slice(0, 16)}` });
    }
}

export function recordWatchdog(host: SchedulerHost, task: TaskRecord, run: RunRecord, reason: string, detail: string, action: "warn" | "pause" | "cancel" | "handoff"): void {
    try {
      host.service.store.recordWatchdogEvent({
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

export function captureCodexItem(host: SchedulerHost, task: TaskRecord, run: RunRecord, item: CodexContextItem): void {
    if (item.type === "reasoning") return;
    const base = { taskId: task.id, conversationId: task.conversationId ?? null, runId: run.id, executorId: "codex" as const };
    if (item.type === "agent_message") {
      host.capture({ ...base, kind: "assistant_message", role: "assistant", content: item.text, provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "command_execution") {
      host.capture({ ...base, kind: "tool_call", role: "assistant", content: item.command, provenance: { source: "codex", itemType: item.type, status: item.status, exitCode: item.exit_code ?? null }, executorEventId: `codex:${item.id}:command` });
      if (item.aggregated_output.trim()) {
        host.capture({ ...base, kind: "tool_result", role: "tool", content: item.aggregated_output, provenance: { source: "codex", itemType: item.type, command: item.command, status: item.status, exitCode: item.exit_code ?? null }, executorEventId: `codex:${item.id}:output` });
      }
      return;
    }
    if (item.type === "file_change") {
      host.capture({ ...base, kind: "tool_result", role: "tool", content: item.changes.map((change) => `${change.kind}: ${change.path}`).join("\n"), provenance: { source: "codex", itemType: item.type, status: item.status, paths: item.changes }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "mcp_tool_call") {
      host.capture({ ...base, kind: "tool_call", role: "assistant", content: `${item.server}/${item.tool}\n${safeStringify(item.arguments)}`, provenance: { source: "codex", itemType: item.type, status: item.status }, executorEventId: `codex:${item.id}:call` });
      const output = item.error?.message ?? (item.result ? safeStringify(item.result.structured_content ?? item.result) : "");
      if (output) {
        host.capture({ ...base, kind: "tool_result", role: "tool", content: output, provenance: { source: "codex", itemType: item.type, status: item.status }, executorEventId: `codex:${item.id}:result` });
      }
      return;
    }
    if (item.type === "web_search") {
      host.capture({ ...base, kind: "tool_call", role: "assistant", content: item.query, provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "todo_list") {
      host.capture({ ...base, kind: "decision", role: "assistant", content: item.items.map((todo) => `${todo.completed ? "[x]" : "[ ]"} ${todo.text}`).join("\n"), provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
      return;
    }
    if (item.type === "error") {
      host.capture({ ...base, kind: "notice", role: "system", content: item.message, provenance: { source: "codex", itemType: item.type }, executorEventId: `codex:${item.id}` });
    }
}

export function latestRun(host: SchedulerHost, taskId: string, preferredId: string | null): RunRecord | null {
    const runs = host.service.store.listRuns(taskId);
    if (preferredId) {
      const preferred = runs.find((run: any) => run.id === preferredId);
      if (preferred) return preferred;
    }
    return runs.at(-1) ?? null;
}

export function takeNextFollowUp(host: SchedulerHost, taskId: string): TaskFollowUpRecord | null {
    const steering = host.service.store.listTaskFollowUps(taskId, "steering")[0];
    if (steering) return steering;
    return host.service.store.listTaskFollowUps(taskId, "queued")[0] ?? null;
}

export function hasPendingFollowUp(host: SchedulerHost, taskId: string): boolean {
    return host.service.store.listTaskFollowUps(taskId, "steering").length > 0
      || host.service.store.listTaskFollowUps(taskId, "queued").length > 0;
}

export function taskRoot(host: SchedulerHost, taskId: string): string {
    return join(host.workspaceRoot, "tasks", taskId);
}

export function outDirForRun(host: SchedulerHost, taskId: string, run: RunRecord): string {
    const root = host.taskRoot(taskId);
    return run.workspace === root ? join(root, "out", run.id) : join(run.workspace, "out");
}

export function remainingBudget(host: SchedulerHost, taskId: string): RunBudget {
    const task = host.service.requireTask(taskId);
    const openRound = task.goalId ? host.goals?.openRoundForTask(task) ?? null : null;
    const runs = task.goalId
      ? (openRound ? host.service.store.listRuns(taskId).filter((run: any) => openRound.runIds.includes(run.id)) : [])
      : host.service.store.listRuns(taskId);
    const used = host.usageForRuns(runs);
    const effective = host.effectiveBudget(task);
    const left = (limit: number | undefined, consumed: number): number | undefined =>
      limit === undefined ? undefined : Math.max(0, limit - consumed);
    return {
      maxTurns: left(effective.maxTurns, used.turns),
      maxToolCalls: left(effective.maxToolCalls, used.toolCalls),
      maxTokens: left(effective.maxTokens, used.tokens),
      maxDurationMs: left(effective.maxDurationMs, used.durationMs)
    };
}

export function effectiveBudget(host: SchedulerHost, _task: TaskRecord): RunBudget {
    // Product invariant: tasks and goals have no turn/token/time/call ceiling.
    // Legacy budgetOverride values stay in the database for auditability but
    // are intentionally ignored.
    return {};
}

export function usageForRuns(host: SchedulerHost, runs: RunRecord[]): { tokens: number; turns: number; toolCalls: number; durationMs: number } {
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

export function selectHandoffTarget(host: SchedulerHost, input: {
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
    const lockedExecutorId = host.service.conversationSettings(input.task.conversationId)?.preferredExecutorId ?? null;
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
    const executorSettings = host.executorSettings();
    for (const candidate of EXECUTOR_FALLBACK_ORDER) {
      if (input.attemptedExecutors.has(candidate)) continue;
      if (!host.executorEnabledForTask(input.task, candidate)) continue;
      const health = host.executorHealth(candidate, executorSettings);
      if (!health.canRun) continue;
      const adapterCheck = host.adapters[candidate].canRun({
        task: input.task,
        prepared: null,
        settings: input.settings,
        executorSettings,
        modelSettings: host.modelSettingsForExecutor(candidate)
      });
      if (!adapterCheck.ok) continue;
      const evaluation = evaluateHandoff({
        service: host.service,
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

export function executorEnabledForTask(host: SchedulerHost, task: TaskRecord, executorId: ExecutorId): boolean {
    const settings = host.service.conversationSettings(task.conversationId);
    return !settings || settings.executorEnabled[executorId] !== false;
}

export function nextActionForCause(host: SchedulerHost, cause: FailureCause): string {
    if (cause === "effect_uncertain") return "外部动作状态不确定，请先对账后再重试";
    if (cause === "interrupted") return "执行中断，可以重试";
    if (cause === "input_missing") return "缺少必要输入，补充后重试";
    if (cause === "permission") return "等待你授权后重试";
    if (cause === "budget") return "达到执行预算，等待你调整";
    return "执行未完成，可以重试";
}

export function inheritedPackId(host: SchedulerHost, taskId: string): string | null {
    const job = host.service.store.getDelegationJobByChildTask(taskId);
    if (job?.contextPackRef?.startsWith("ctxpack:")) return job.contextPackRef;
    const parentTaskId = host.service.store.listTaskEdges({ childTaskId: taskId })[0]?.parentTaskId;
    if (!parentTaskId) return null;
    return host.service.store.listContextPacks({ scopeKind: "task", scopeId: parentTaskId, limit: 1 })[0]?.id ?? null;
}

export function buildHandoffPrompt(host: SchedulerHost, task: TaskRecord, prepared: PreparedWorkspace, expectedOutputs: string[], packet: HandoffPacket, permissionNote: string, memoryContext: string): { prompt: string; packId: string | null } {
    const projected = host.projector.project({
      taskId: task.id,
      fromRunId: packet.fromRunId,
      fromExecutor: packet.fromExecutor,
      toExecutor: packet.toExecutor,
      remainingBudget: packet.remainingBudget,
      diagnosisSummary: packet.summary,
      outDir: prepared.outDir,
      purpose: "handoff",
      maxTokens: host.context.settings().projectionTokenBudget,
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

export function expandRefTool(host: SchedulerHost, packId: string): import("@hearth/agent-runtime").AgentTool {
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
        return { content: host.contextBroker?.expandRef(ref, packId) ?? "上下文服务不可用。" };
      }
    };
}

export function writeHandoffFile(host: SchedulerHost, task: TaskRecord,
    run: RunRecord,
    taskRoot: string,
    previousOutDir: string,
    handoffId: string,
    packet: HandoffPacket): ReturnType<typeof createFileArtifact> {
    const markdown = host.projector.renderHandoffMarkdown(packet);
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
    host.service.publishArtifact(artifact);
    return artifact;
}

export function appendHandoffNotice(host: SchedulerHost, taskId: string, handoff: HandoffRecord, started = true): void {
    const task = host.service.store.getTask(taskId);
    if (!task?.conversationId) return;
    const summary = handoff.packet?.summary ?? handoff.diagnosis?.summary ?? handoff.reasonCode;
    const artifacts = handoff.packet?.artifacts.map((artifact) => artifact.path).slice(0, 5).join("、") || "无";
    const content = started
      ? `执行器已从 ${handoff.fromExecutor} 切换到 ${handoff.toExecutor} 继续。\n\n原因：${summary}\n已交接产物：${artifacts}`
      : `是否切换到 ${executorName(handoff.toExecutor)} 继续？`;
    try {
      host.service.appendChatMessage({
        id: randomUUID(), conversationId: task.conversationId, role: "assistant", content, taskId,
        attachments: [], createdAt: new Date().toISOString(), kind: "task_status", taskStatus: task.status
      });
    } catch {
      // Chat notice is best effort.
    }
}

export function refreshProjectDossier(host: SchedulerHost, taskId: string): void {
    const task = host.service.store.getTask(taskId);
    if (!task?.projectId) return;
    const project = host.service.store.getLocalProject(task.projectId);
    if (!project) return;
    try {
      new DossierStore(DOSSIER_DIR).compile({
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        tasks: host.service.store.listTasks().filter((item: any) => item.projectId === project.id)
      });
    } catch {
      // Dossier refresh is best effort and must never change the task outcome.
    }
}

export function refreshTaskSummary(host: SchedulerHost, taskId: string, options: { lastFailure?: TaskError | null; handoffCount?: number } = {}): void {
    host.context.refreshSummary(taskId, options);
    const task = host.service.store.getTask(taskId);
    const state = host.context.getState(taskId);
    if (!task || !state) return;
    const modelSettings = host.modelSettingsForExecutor(task.executorId ?? "native");
    if (!modelSettings) return;
    const controller = new AbortController();
    host.summaryControllers.set(taskId, controller);
    let promise: Promise<void> = Promise.resolve();
    promise = maybeModelSummary({
      context: host.context,
      task,
      state,
      settings: modelSettings,
      signal: controller.signal
    }).then(() => undefined).catch(() => undefined).finally(() => {
      host.summaryTasks.delete(promise);
      if (host.summaryControllers.get(taskId) === controller) host.summaryControllers.delete(taskId);
    });
    host.summaryTasks.add(promise);
}


