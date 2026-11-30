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
import { diagnoseFailure } from "../context-diagnosis.ts";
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

export function enqueueGoalFollowUp(host: SchedulerHost, taskId: string, prompt: string): TaskFollowUpRecord {
    for (const existing of host.service.store.listTaskFollowUps(taskId, "queued")) {
      if (existing.origin === "goal") {
        host.service.updateTaskFollowUp(existing.id, { status: "cancelled" });
      }
    }
    return host.service.createTaskFollowUp(taskId, prompt.trim(), "queue", "goal");
}

export function enqueuePlanFollowUp(host: SchedulerHost, taskId: string, prompt: string): TaskFollowUpRecord {
    for (const existing of host.service.store.listTaskFollowUps(taskId, "queued")) {
      if (existing.origin === "plan") {
        host.service.updateTaskFollowUp(existing.id, { status: "cancelled" });
      }
    }
    return host.service.createTaskFollowUp(taskId, prompt.trim(), "queue", "plan");
}

export function takeTodoEdit(host: SchedulerHost, taskId: string): AgentMessage[] {
    const message = host.todoEdits.get(taskId);
    if (!message) return [];
    host.todoEdits.delete(taskId);
    return [message];
}

export function acknowledgeInterruptedOperations(host: SchedulerHost, taskId: string, runId: string, note: string): number {
    const runs = host.service.store.listRuns(taskId);
    const chain = runChainFor(runs, runId);
    let settled = 0;
    for (const item of chain) {
      for (const operation of host.service.store.listRunOperations(item.id)) {
        if (operation.phase !== "dispatched") continue;
        try {
          host.service.store.settleRunOperation({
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
      const event = host.service.store.appendEvent({
        type: "task.progress",
        taskId,
        runId,
        payload: {
          kind: "recovery",
          message: `用户已核对 ${settled} 个中断操作，继续执行`,
          detail: { executorId: "native", status: "completed", text: note, at: new Date().toISOString() }
        }
      });
      host.service.bus.publish(event);
    }
    return settled;
}

export function closeCancelledBrowser(host: SchedulerHost, taskId: string): void {
    void host.browserSessions.close(taskId).catch((error: any) => {
      console.warn("[browser] cancelled browser session could not be closed:", error instanceof Error ? error.message : String(error));
    });
}

export function resumeReference(host: SchedulerHost, task: TaskRecord): TaskResumeReference | null {
    if (!task.currentRunId) return null;
    const checkpoint = host.service.store.latestRunCheckpoint(task.currentRunId);
    if (!checkpoint || checkpoint.kind === "final") return null;
    return {
      taskId: task.id,
      runId: checkpoint.runId,
      checkpointSeq: checkpoint.seq,
      checkpointKind: checkpoint.kind
    };
}

export function resolvePauseWaiter(host: SchedulerHost, taskId: string, result: TaskPauseResult): void {
    const resolve = host.pauseWaiters.get(taskId);
    if (!resolve) return;
    host.pauseWaiters.delete(taskId);
    resolve(result);
}

export function cancelDelegationJobs(host: SchedulerHost, taskId: string): void {
    const jobs = [...host.service.store.listDelegationJobs(taskId)];
    const childJob = host.service.store.getDelegationJobByChildTask(taskId);
    if (childJob) jobs.push(childJob);
    const seen = new Set<string>();
    for (const job of jobs) {
      if (seen.has(job.id) || job.status === "succeeded") continue;
      seen.add(job.id);
      try {
        host.delegations.cancel(job.id, "任务已取消");
        if (job.childTaskId) {
          host.cancelled.add(job.childTaskId);
          host.controllers.get(job.childTaskId)?.abort();
          host.approvals?.expireForTask(job.childTaskId);
        }
      } catch {
        // Cancellation is best effort; the parent task cancellation still fences new effects.
      }
    }
}

export function requeueLegacyGates(host: SchedulerHost): void {
    const gated = host.service.store.listTasks().filter((task: any) =>
      task.status === "waiting_approval" ||
      (task.status === "waiting_budget" && task.error?.kind !== "budget_exceeded")
    );
    for (const task of gated) {
      host.service.updateTask(task.id, {
        status: "queued",
        budgetOverride: null,
        nextAction: "旧的预算/审批限制已移除，自动继续",
        error: null
      }, task.currentRunId ?? undefined);
    }
    const legacyFailures = host.service.store.listTasks().filter((task: any) =>
      (task.status === "recoverable" || task.status === "failed") &&
      (
        task.error?.budgetExhaustion !== undefined ||
        task.error?.message.includes("预算") === true ||
        task.error?.message.includes("Unknown event type:") === true ||
        task.error?.message.includes("未知事件类型") === true
      )
    );
    for (const task of legacyFailures) {
      host.service.updateTask(task.id, {
        status: "queued",
        nextAction: "已移除旧的预算与 Job 事件限制，自动继续",
        error: null
      }, task.currentRunId ?? undefined);
    }
    if (gated.length > 0 || legacyFailures.length > 0) host.wake();
}

export function buildRecoveryView(host: SchedulerHost, task: TaskRecord, run: RunRecord): RecoveryView {
    const runs = host.service.store.listRuns(task.id);
    const chain = runChainFor(runs, run.id);
    const checkpoint = host.service.store.latestRunCheckpoint(run.id);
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
      operations: chain.flatMap((item) => host.service.store.listRunOperations(item.id)),
      effects: host.service.store.listEffects(task.id),
      checkpoint,
      checkpointReadable: checkpoint ? host.readCheckpointBody(run.id, checkpoint) !== null : false,
      interruptedCount: runs.filter((item: any) => item.failure?.kind === "interrupted").length
    };
}

export function decideRecovery(host: SchedulerHost, task: TaskRecord, run: RunRecord): RecoveryDecision {
    return evaluateRunRecovery(host.buildRecoveryView(task, run));
}

export function recordRecoveryDecision(host: SchedulerHost, task: TaskRecord, run: RunRecord, decision: RecoveryDecision, phase: string): void {
    const blocking = decision.reasons.filter((reason) => reason.severity === "blocking");
    host.capture({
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

export function reconcileTaskCleanup(host: SchedulerHost, taskId: string): void {
    const registry = getBackgroundTaskRegistry();
    for (const operation of host.service.store.listCleanupPendingRunOperations(taskId)) {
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
        host.service.store.settleRunOperationCleanup({
          operationId: operation.operationId,
          state: failure ? "failed" : "confirmed",
          error: failure
        });
      } catch {
        // Cleanup reconciliation is advisory; an already-settled row is fine.
      }
    }
}

export function autoResumeDecision(host: SchedulerHost, task: TaskRecord, run: RunRecord): RecoveryDecision | null {
    const decision = host.decideRecovery(task, run);
    host.recordRecoveryDecision(task, run, decision, "auto_resume_check");
    return decision.kind === "resume" ? null : decision;
}

export function recoverInterruptedTasks(host: SchedulerHost): void {
    const now = new Date().toISOString();
    for (const task of host.service.store.listTasks()) {
      if (task.status !== "running") continue;
      host.reconcileTaskCleanup(task.id);
      const runningRuns = host.service.store.listRuns(task.id).filter((run: any) => run.status === "running");
      let autoRun: RunRecord | null = null;
      let blockedDecision: RecoveryDecision | null = null;
      for (const run of runningRuns) {
        if (!autoRun) {
          const decision = host.autoResumeDecision(task, run);
          if (!decision) autoRun = run;
          else if (!blockedDecision) blockedDecision = decision;
        }
      }
      // Plan execution never resumes itself after a host restart: the user must
      // confirm the persisted plan again before a fresh build task starts.
      if (task.planId && task.mode === "build") autoRun = null;
      for (const run of runningRuns) {
        const auto = autoRun?.id === run.id;
        host.service.updateRun(run.id, task.id, {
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
        host.service.updateTask(task.id, {
          status: "recoverable",
          currentRunId: task.currentRunId,
          nextAction: "服务重启后自动恢复",
          error: null
        }, task.currentRunId ?? undefined);
        host.service.updateTask(task.id, {
          status: "queued",
          nextAction: "服务重启后自动恢复",
          error: null
        }, task.currentRunId ?? undefined);
        host.capture({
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
        for (const followUp of host.service.store.listTaskFollowUps(task.id, "steering")) {
          host.service.updateTaskFollowUp(followUp.id, { status: "cancelled", error: "服务重启中断了这一轮补充" });
        }
        host.wake();
        continue;
      }
      const blocking = (blockedDecision?.reasons ?? []).filter((reason) => reason.severity === "blocking");
      const blockedManual = blockedDecision?.kind === "manual";
      const detail = blocking.map((reason) => ({
        code: reason.code,
        message: reason.message,
        severity: reason.severity
      }));
      host.service.updateTask(task.id, {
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
      for (const followUp of host.service.store.listTaskFollowUps(task.id, "steering")) {
        host.service.updateTaskFollowUp(followUp.id, { status: "cancelled", error: "服务重启中断了这一轮补充" });
      }
    }
}

export function resumeWaitingApprovalLeases(host: SchedulerHost): void {
    for (const task of host.service.store.listTasks()) {
      if (task.status !== "waiting_approval") continue;
      if (!host.service.store.listApprovals(task.id).some((approval: any) => approval.status === "pending")) continue;
      try {
        const lease = host.leases.acquire(task.id);
        host.startLeaseHeartbeat(task.id, lease.epoch, () => host.wake());
      } catch {
        // Another active owner keeps the fence; approval will be refused by the guard.
      }
    }
}

export function inPlaceWorkspace(host: SchedulerHost, task: TaskRecord): string | null {
    const project = task.projectId ? host.service.store.getLocalProject(task.projectId) : null;
    if (project) return project.defaultBranch ? null : project.path;
    return task.inputs.find((input) => input.kind === "workspace")?.value ?? null;
}

export function recordInPlaceChanges(host: SchedulerHost, task: TaskRecord, root: string, before: WorkspaceSnapshot): void {
    try {
      const changes = diffWorkspace(before, snapshotWorkspace(root));
      if (changes.length === 0) return;
      const current = host.service.store.getTask(task.id);
      if (!current?.conversationId) return;
      host.service.store.createChatMessage({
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

export function finalizeDelegation(host: SchedulerHost, taskId: string, jobId: string | null, owner: string | null): void {
    if (!jobId || !owner) return;
    try {
      const job = host.service.store.getDelegationJob(jobId);
      if (!job || !["leased", "running"].includes(job.status) || job.lease?.owner !== owner) return;
      const task = host.service.store.getTask(taskId);
      if (!task) {
        host.delegations.fail(jobId, "子任务记录丢失", false);
        return;
      }
      if (task.status === "completed") {
        const artifacts = host.service.store.listArtifacts(taskId);
        const evidenceRefs = artifacts.map((artifact: any) => `artifact:${artifact.id}`);
        if (evidenceRefs.length === 0) evidenceRefs.push(`run:${task.currentRunId ?? task.id}`);
        const result: DelegationResult = {
          summary: task.resultSummary?.trim() || "子任务已完成",
          evidenceRefs,
          artifacts: artifacts.map((artifact: any) => artifact.relativePath),
          unresolved: [],
          status: "completed",
          producedAt: new Date().toISOString()
        };
        host.delegations.complete(jobId, result);
        return;
      }
      if (task.status === "cancelled") {
        host.delegations.cancel(jobId, "子任务已取消");
        return;
      }
      if (task.status === "waiting_input" || task.status === "waiting_approval" || task.status === "waiting_budget") {
        host.delegations.requeue(jobId, owner);
        return;
      }
      const message = task.error?.message ?? task.nextAction ?? `子任务以 ${task.status} 结束`;
      host.delegations.fail(jobId, message, task.error?.recoverable !== false);
    } catch (error) {
      console.error("[scheduler] delegation finalization failed:", error);
    }
}

