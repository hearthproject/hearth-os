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

export async function runTask(host: SchedulerHost, startingTask: TaskRecord): Promise<void> {
    const taskId = startingTask.id;
    let lease: TaskLease;
    try {
      lease = host.leases.acquire(taskId);
    } catch (error) {
      if (error instanceof LeaseError && error.code === "LEASE_HELD") return;
      throw error;
    }
    const leaseEpoch = lease.epoch;
    const tenantId = (startingTask as TaskRecord & { tenantId?: string }).tenantId ?? "local";
    const runCountBefore = host.service.store.listRuns(taskId).length;
    let tenantQuotaHeld = false;
    if (host.tenants) {
      try {
        host.tenants.acquire(tenantId);
        tenantQuotaHeld = true;
      } catch (error) {
        host.leases.release(taskId, leaseEpoch);
        if (!(error instanceof TenantError)) throw error;
        host.service.updateTask(taskId, {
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
    const delegationJob = host.service.store.getDelegationJobByChildTask(taskId);
    const delegationJobId = delegationJob?.id ?? null;
    const delegationOwner = delegationJob ? `scheduler:${host.leases.ownerId}` : null;
    let delegationHeartbeat: (() => void) | null = null;
    const controller = new AbortController();
    let leaseLost = false;
    host.startLeaseHeartbeat(taskId, leaseEpoch, () => {
      leaseLost = true;
      controller.abort();
    }, () => delegationHeartbeat?.());
    host.controllers.set(taskId, controller);
    try {
      if (delegationJobId && delegationOwner) {
        const currentJob = host.service.store.getDelegationJob(delegationJobId);
        if (!currentJob || currentJob.status === "cancelled") {
          if (host.service.store.getTask(taskId)?.status !== "cancelled") {
            host.service.updateTask(taskId, {
              status: "cancelled",
              nextAction: null,
              error: null
            });
          }
          return;
        }
        if (!["queued", "leased", "running"].includes(currentJob.status)) {
          host.service.updateTask(taskId, {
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
          host.delegations.lease(currentJob.id, delegationOwner);
          host.delegations.start(currentJob.id, delegationOwner);
        } catch (error) {
          if (error instanceof DelegationError && error.code === "DELEGATION_EXECUTOR_BUSY") {
            host.service.updateTask(taskId, { status: "queued", nextAction: "等待同一执行器完成当前委派" });
            return;
          }
          throw error;
        }
        delegationHeartbeat = () => {
          host.delegations.heartbeat(currentJob.id, delegationOwner);
        };
      }
      const initialTask = host.service.requireTask(taskId);
      // Automatic executor handoff is disabled. Cancel handoffs prepared by
      // older builds and only honor a handoff the user explicitly confirmed.
      const autoHandoffs = host.service.store.listHandoffs(taskId)
        .filter((item: any) => (item.status === "prepared" || item.status === "pending_user") && item.initiatedBy === "auto");
      for (const stale of autoHandoffs) {
        host.context.updateHandoff(stale.id, { status: "cancelled" });
      }
      const preparedHandoff = [...host.service.store.listHandoffs(taskId)]
        .reverse()
        .find((item) => item.status === "prepared" && item.initiatedBy !== "auto") ?? null;
      let handoff: HandoffRecord | null = preparedHandoff;
      let executorId: ExecutorId = handoff?.toExecutor ?? resolveExecutorId(initialTask);
      let pendingInput = initialTask.pendingInput?.trim() ?? "";
      let resumePrompt: string | null = pendingInput ? `用户补充信息：\n${pendingInput}` : null;
      let goalPrompt: string | null = null;
      const retriesByExecutor = new Map<ExecutorId, number>();
      let handoffsUsed = host.service.store.listHandoffs(taskId).filter((item: any) => item.status !== "cancelled").length;
      const attemptedExecutors = new Set<ExecutorId>(host.service.store.listRuns(taskId).map((run: any) => run.executorId ?? "codex"));
      attemptedExecutors.add(executorId);
      let previousRun = host.latestRun(taskId, handoff?.fromRunId ?? null);
      if (handoff) {
        host.context.updateHandoff(handoff.id, { status: "running" });
        host.appendHandoffNotice(taskId, handoff);
      }
      for (;;) {
        const task = host.service.requireTask(taskId);
        if (host.cancelled.has(taskId) || task.status === "cancelled") {
          if (handoff) host.context.updateHandoff(handoff.id, { status: "cancelled" });
          return;
        }
        let appliedFollowUp: TaskFollowUpRecord | null = null;
        if (!pendingInput) {
          appliedFollowUp = host.takeNextFollowUp(taskId);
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
            host.steering.delete(taskId);
          }
        }
        if (previousRun && executorId === "native" && previousRun.status === "failed") {
          const decision = host.decideRecovery(task, previousRun);
          if (decision.kind === "reconcile") {
            host.recordRecoveryDecision(task, previousRun, decision, "retry_gate");
            const blocking = decision.reasons.filter((item: any) => item.severity === "blocking");
            const reason = blocking[0]?.message ?? "运行状态需要人工确认";
            console.warn(
              `[scheduler] recovery gated task=${taskId} run=${previousRun.id}: ` +
              blocking.map((item: any) => `${item.code}(${item.message})`).join("; ")
            );
            const error: TaskError = {
              kind: "effect_unknown",
              message: reason,
              recoverable: true,
              guidance: "核对被中断的操作后点击“继续执行”；确认已经完成或没有执行后再继续",
              ...(blocking[0]?.code ? { code: blocking[0].code } : {}),
              details: blocking.map((item: any) => ({
                code: item.code,
                message: item.message,
                severity: item.severity
              }))
            };
            host.service.updateTask(taskId, {
              status: "recoverable",
              currentRunId: previousRun.id,
              nextAction: "等待核对后继续",
              error
            }, previousRun.id);
            host.refreshTaskSummary(taskId, { lastFailure: error });
            return;
          }
        }
        const usdBudget = host.evidence?.budgetDecision(task);
        if (usdBudget && !usdBudget.allowed) {
          const blocking = usdBudget.statuses.find((status: any) => status.decision === "block");
          host.service.updateTask(taskId, {
            status: "waiting_budget",
            nextAction: "USD 预算已用尽，等待追加预算",
            error: {
              kind: "budget_exceeded",
              message: blocking?.reason ?? usdBudget.reason,
              recoverable: true,
              guidance: "追加任务预算或调整 budgets.json 后点击“继续执行”"
            }
          }, previousRun?.id);
          host.refreshTaskSummary(taskId);
          return;
        }
        const degradeStatus = usdBudget?.statuses.find((status: any) => status.decision === "degrade" || status.decision === "soft");
        const attempt = host.service.store.listRuns(taskId).length + 1;
        const runId = randomUUID();
        const taskRoot = host.taskRoot(taskId);
        const outDir = join(taskRoot, "out", runId);
        mkdirSync(join(taskRoot, "out"), { recursive: true });
        const previousOutDir = previousRun ? host.outDirForRun(taskId, previousRun) : null;
        const previousCheckpoint = previousRun ? host.service.store.latestRunCheckpoint(previousRun.id) : null;
        let previousCheckpointBody: unknown;
        if (previousRun && previousCheckpoint) {
          try { previousCheckpointBody = host.readCheckpointBody(previousRun.id, previousCheckpoint)?.body; } catch { /* unreadable snapshots are not inherited */ }
        }
        if (previousOutDir && existsSync(previousOutDir)) inheritPreviousOutput(previousOutDir, outDir, previousCheckpointBody);
        const remainingBudget = host.remainingBudget(taskId);
        const now = new Date().toISOString();
        const run: RunRecord = {
          id: runId, taskId, attempt, status: "running", threadId: null, workspace: taskRoot,
          startedAt: now, endedAt: null, failure: null, usage: null, leaseEpoch, createdAt: now,
          executorId, checkpointSeq: 0, budget: remainingBudget,
          parentRunId: previousRun?.id ?? null, handoffId: handoff?.id ?? null
        };
        host.service.createRun(run);
        const harness = host.evidence?.effectiveConfigForTask(task);
        const variantSpec = host.evidence?.variantForTask(task);
        let attemptBudget = remainingBudget;
        if (variantSpec) {
          const caps: RunBudget = {
            ...(variantSpec.overrides.maxTurns !== undefined ? { maxTurns: variantSpec.overrides.maxTurns } : {}),
            ...(variantSpec.overrides.maxToolCalls !== undefined ? { maxToolCalls: variantSpec.overrides.maxToolCalls } : {})
          };
          if (Object.keys(caps).length > 0) attemptBudget = { ...attemptBudget, ...caps };
          if (harness) {
            const event = host.service.store.appendEvent({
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
            host.service.bus.publish(event);
          }
        }
        const degradationScope = `task:${taskId}`;
        if (degradeStatus && host.evidence) {
          const directive = host.evidence.escalateBudget(runId, degradeStatus.reason, { status: degradeStatus }, degradationScope);
          const event = host.service.store.appendEvent({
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
          host.service.bus.publish(event);
          if (directive.stop) {
            host.service.updateRun(runId, taskId, {
              status: "failed", endedAt: new Date().toISOString(),
              failure: {
                kind: "budget_exceeded", message: directive.reason, recoverable: true,
                guidance: "追加预算或降低任务范围后重试"
              }
            });
            host.service.updateTask(taskId, {
              status: "waiting_budget", currentRunId: runId,
              nextAction: "预算降级已到最低档，等待追加预算",
              error: {
                kind: "budget_exceeded", message: directive.reason, recoverable: true,
                guidance: "追加任务预算或调整 budgets.json 后点击“继续执行”"
              }
            }, runId);
            host.refreshTaskSummary(taskId);
            return;
          }
        }
        const activeDirective = host.evidence?.budgetDirective(runId, degradationScope) ?? null;
        if (activeDirective && activeDirective.step !== "none") {
          if (!degradeStatus) {
            const event = host.service.store.appendEvent({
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
            host.service.bus.publish(event);
          }
          attemptBudget = applyDegradationBudget(attemptBudget, activeDirective);
          run.budget = attemptBudget;
        }
        if (appliedFollowUp) {
          host.service.updateTaskFollowUp(appliedFollowUp.id, {
            status: "applied", appliedRunId: runId, error: null
          });
        }
        host.service.updateTask(taskId, {
          status: "running", currentRunId: runId,
          nextAction: handoff ? `${executorId} 接管执行中` : "正在执行",
          error: null, pendingInput: null
        }, runId);
        const manifestRoot = host.inPlaceWorkspace(task);
        const manifestBefore = manifestRoot ? snapshotWorkspace(manifestRoot) : null;
        const result = await host.runAttempt({ task, run, executorId, taskRoot, outDir, handoff, pendingInput, resumePrompt, previousRun, controller, budget: attemptBudget, goalPrompt });
        host.reconcileTaskCleanup(taskId);
        if (manifestRoot && manifestBefore) host.recordInPlaceChanges(task, manifestRoot, manifestBefore);
        if (result.status === "paused") {
          host.refreshTaskSummary(taskId);
          return;
        }
        if (result.status === "failed" || host.service.requireTask(taskId).status !== "completed") {
          host.assertLease(taskId, leaseEpoch, leaseLost);
        }
        if (result.steered) {
          if (handoff) {
            host.context.updateHandoff(handoff.id, { status: "cancelled", toRunId: result.run.id });
            handoff = null;
          }
          previousRun = result.run;
          pendingInput = "";
          resumePrompt = null;
          goalPrompt = null;
          host.refreshTaskSummary(taskId);
          continue;
        }
        if (result.status !== "failed") {
          if (handoff && result.status !== "cancelled" && result.status !== "waiting_input") host.context.updateHandoff(handoff.id, { status: "completed", toRunId: runId });
          host.refreshTaskSummary(taskId);
          if (result.status === "completed") host.refreshProjectDossier(taskId);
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
          if (handoff) host.context.updateHandoff(handoff.id, { status: result.cancelled ? "cancelled" : "failed", toRunId: runId });
          host.refreshTaskSummary(taskId, { lastFailure: result.failure });
          return;
        }
        previousRun = result.run;
        if (handoff) {
          host.context.updateHandoff(handoff.id, { status: "failed", toRunId: runId });
          handoff = null;
        }
        const failureTask = host.service.requireTask(taskId);
        const cause = classifyFailure({ service: host.service, task: failureTask, run: result.run, error: result.error, aborted: result.aborted, stopping: host.stopping });
        const uncertainEffect = host.service.store.listEffects(taskId)
          .find((effect: any) => effect.status === "uncertain" || effect.status === "executing");
        const failureClass = classifyFailureClass({
          message: result.failure?.message ?? (result.error instanceof Error ? result.error.message : String(result.error)),
          code: result.failure?.code ?? errorCode(result.error),
          aborted: result.aborted,
          stopping: host.stopping,
          effectUncertain: Boolean(uncertainEffect),
          validatorFailed: cause === "contract_failure",
          budgetExhausted: cause === "budget"
        });
        const settings = host.context.settings();
        const disposition = decideDisposition({
          failure: failureClass,
          attempt: (retriesByExecutor.get(executorId) ?? 0) + 1,
          maxAttempts: settings.maxSameExecutorRetries + 1,
          effectId: uncertainEffect?.id ?? null,
          retryAfterMs: result.failure?.retryAfterMs,
          repairTarget: (failureTask.expectedOutputs ?? []).join(", ") || "deliverable"
        });
        const target = host.selectHandoffTarget({ task: failureTask, cause, settings, attemptedExecutors, handoffsUsed, taskRoot });
        const diagnosis = await host.diagnoseFailure(taskId, failureTask, result.run, result.error, cause, target.targetExecutor);
        let decision = host.decideNextAction({
          task: failureTask,
          cause,
          effectiveCause: diagnosis.cause,
          target,
          diagnosis,
          settings,
          approvalMode: host.service.approvalModeForTask(failureTask),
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
        host.capture({
          taskId, conversationId: failureTask.conversationId ?? null, runId: result.run.id, executorId,
          kind: "decision", role: "system", content: `${decision.action}：${decision.reason}`,
          provenance: { source: "fallback-policy", decision, cause, failureClass, disposition, diagnosisId: diagnosis.id },
          executorEventId: `decision:${result.run.id}`
        });
        if (decision.action === "retry_same") {
          retriesByExecutor.set(executorId, (retriesByExecutor.get(executorId) ?? 0) + 1);
          const delayMs = disposition.type === "retry" ? disposition.afterMs : 0;
          if (delayMs > 0) {
            host.capture({
              taskId, conversationId: failureTask.conversationId ?? null, runId: result.run.id, executorId,
              kind: "notice", role: "system",
              content: `任务将在 ${Math.ceil(delayMs / 1000)} 秒后重试（${failureClass}，第 ${disposition.type === "retry" ? disposition.attempt : "?"} 次）`,
              provenance: { source: "fallback-policy", eventType: "task.retry.scheduled", failureClass, delayMs, disposition },
              executorEventId: `retry:${result.run.id}:scheduled`
            });
            await abortableSleep(delayMs, controller.signal);
            if (controller.signal.aborted) {
              host.refreshTaskSummary(taskId, { lastFailure: result.failure });
              return;
            }
            host.capture({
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
          host.service.updateTask(taskId, {
            status: "recoverable", currentRunId: result.run.id,
            nextAction: "shadow 模式仅记录诊断，不自动接管", error: shadowError
          }, result.run.id);
          host.refreshTaskSummary(taskId, { lastFailure: shadowError });
          host.goals?.onRunFailed(failureTask, shadowError.message);
          return;
        }
        if (decision.action === "handoff" && decision.targetExecutor) {
          const packet = host.projector.buildPacket({
            taskId, fromRunId: result.run.id, fromExecutor: executorId, toExecutor: decision.targetExecutor,
            remainingBudget: host.remainingBudget(taskId), diagnosisSummary: diagnosis.summary, outDir: result.outDir
          });
          const status = decision.autoAllowed ? "prepared" : "pending_user";
          const preparedHandoff = host.handoffs.prepare({
            taskId, fromRunId: result.run.id, fromExecutor: executorId, toExecutor: decision.targetExecutor,
            status, reasonCode: cause, diagnosis, packet,
            contextWatermarkSeq: host.context.getState(taskId)?.summarySeq ?? 0, initiatedBy: "auto"
          });
          const finalPacket: HandoffPacket = preparedHandoff.packet;
          const verification = host.handoffs.verify(finalPacket, { baseDir: result.outDir });
          const verifiedHandoff = host.handoffs.markVerification(preparedHandoff.handoff.id, verification)
            ?? preparedHandoff.handoff;
          const verifiedPacket = verifiedHandoff.packet ?? finalPacket;
          const handoffArtifact = host.writeHandoffFile(
            failureTask,
            result.run,
            taskRoot,
            result.outDir,
            verifiedHandoff.id,
            verifiedPacket
          );
          const currentHandoff: HandoffRecord = host.context.updateHandoff(verifiedHandoff.id, {
            artifactRef: handoffArtifact.id,
            ...(verification.status === "failed" ? { status: "failed" as const } : {})
          }) ?? verifiedHandoff;
          if (verification.status !== "passed") {
            host.appendHandoffNotice(taskId, currentHandoff, false);
            const failedChecks = verification.checks
              .filter((check: any) => !check.ok)
              .map((check: any) => `${check.name}: ${check.detail}`)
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
            host.service.updateTask(taskId, {
              status: "recoverable",
              currentRunId: result.run.id,
              nextAction: "交接验证失败，未切换执行器",
              error: handoffError,
              resultSummary: handoffError.message
            }, result.run.id);
            host.refreshTaskSummary(taskId, { lastFailure: handoffError });
            host.goals?.onRunFailed(failureTask, handoffError.message);
            return;
          }
          if (status === "prepared") {
            executorId = decision.targetExecutor;
            attemptedExecutors.add(decision.targetExecutor);
            handoffsUsed += 1;
            handoff = currentHandoff;
            resumePrompt = null;
            pendingInput = "";
            host.service.updateTask(taskId, { executorId: decision.targetExecutor, nextAction: `${decision.targetExecutor} 接管中` }, result.run.id);
            continue;
          }
          host.appendHandoffNotice(taskId, currentHandoff, false);
          const taskError: TaskError = {
            ...(result.failure ?? { kind: "execution_failed", message: decision.reason, recoverable: true, guidance: "确认后可以切换执行器继续" }),
            cause, diagnosisId: diagnosis.id, failureClass, disposition
          };
          host.service.updateTask(taskId, {
            status: "waiting_input", currentRunId: result.run.id,
            nextAction: `是否切换到 ${executorName(decision.targetExecutor)} 继续？`, error: taskError,
            resultSummary: decision.reason
          }, result.run.id);
          host.refreshTaskSummary(taskId, { lastFailure: taskError });
          host.goals?.onTaskGated(host.service.requireTask(taskId), "needs_input");
          return;
        }
        const taskError: TaskError = {
          ...(result.failure ?? { kind: "execution_failed", message: decision.reason, recoverable: true, guidance: "查看运行记录后重试" }),
          cause, diagnosisId: diagnosis.id, failureClass, disposition
        };
        const diagnosisSummary = diagnosis.source === "model" ? diagnosis.summary : decision.reason;
        if (result.failure?.kind === "input_unavailable") {
          host.service.updateTask(taskId, {
            status: "recoverable", currentRunId: result.run.id,
            nextAction: host.nextActionForCause(cause), error: taskError, resultSummary: diagnosisSummary
          }, result.run.id);
        } else if (cause === "permission" || cause === "budget" || cause === "input_missing" || cause === "effect_uncertain") {
          host.service.updateTask(taskId, {
            status: "waiting_input", currentRunId: result.run.id,
            nextAction: host.nextActionForCause(cause),
            error: taskError, resultSummary: diagnosisSummary
          }, result.run.id);
        } else {
          host.service.updateTask(taskId, {
            status: "recoverable", currentRunId: result.run.id,
            nextAction: decision.reason || host.nextActionForCause(cause), error: taskError,
            resultSummary: diagnosisSummary
          }, result.run.id);
        }
        host.refreshTaskSummary(taskId, { lastFailure: taskError });
        const stoppedTask = host.service.requireTask(taskId);
        if (stoppedTask.status === "waiting_input") {
          if (cause === "budget") host.goals?.onTaskInterrupted(stoppedTask, "budget", taskError.message);
          else host.goals?.onTaskGated(stoppedTask, "needs_input");
        } else {
          host.goals?.onRunFailed(stoppedTask, taskError.message);
        }
        return;
      }
    } finally {
      if (tenantQuotaHeld && host.tenants) {
        try {
          const addedRuns = host.service.store.listRuns(taskId).slice(runCountBefore);
          const added = host.usageForRuns(addedRuns);
          host.tenants.recordUsage(tenantId, { tokens: added.tokens });
        } catch {
          // Usage accounting must not change the task outcome; the audit entry
          // already records the acquire/release pair.
        } finally {
          host.tenants.release(tenantId);
        }
      }
      host.finalizeDelegation(taskId, delegationJobId, delegationOwner);
      host.controllers.delete(taskId);
      host.cancelled.delete(taskId);
      host.pauseRequested.delete(taskId);
      const pendingPause = host.pauseWaiters.get(taskId);
      if (pendingPause) {
        const currentTask = host.service.store.getTask(taskId);
        if (currentTask) {
          host.resolvePauseWaiter(taskId, {
            task: currentTask,
            resume: currentTask.status === "paused" ? host.resumeReference(currentTask) : null
          });
        }
      }
      if (host.service.store.getTask(taskId)?.status !== "waiting_approval") host.releaseLease(taskId);
      try {
        host.memory.captureExperience(taskId);
      } catch {
        // Experience capture is best effort and never changes the task outcome.
      }
      try {
        const finalTask = host.service.store.getTask(taskId);
        if (finalTask && ["completed", "failed", "recoverable", "cancelled"].includes(finalTask.status)) {
          host.ontologyWriter.captureTaskOutcome(taskId);
        }
      } catch {
        // Ontology writeback is best effort and never changes the task outcome.
      }
    }
}

