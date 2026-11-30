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

export async function loop(host: SchedulerHost): Promise<void> {
    while (!host.stopped) {
      try {
        const started = host.scheduleAvailable();
        if (started === 0) await host.waitForWake();
      } catch (error) {
        console.error("[scheduler] scheduling failed:", error);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
}

export function executorSettings(host: SchedulerHost): ExecutorSettings {
    return host.staticExecutorSettings ?? host.executorSettingsProvider?.() ?? loadExecutorSettings(host.executorSettingsPath);
}

export function scheduleAvailable(host: SchedulerHost): number {
    if (host.stopped) return 0;
    const settings = host.executorSettings();
    const queued = host.service.store.listTasks().filter((task: any) =>
      task.status === "queued"
      && !host.leases.isHeldByOther(task.id)
      && !host.activeByExecutor.get(resolveExecutorId(task))?.has(task.id)
    );
    queued.sort((left: any, right: any) => left.createdAt.localeCompare(right.createdAt));
    // A chat conversation is a single timeline: never run two of its tasks at
    // the same time, even when a different executor would otherwise allow it.
    const activeConversations = new Set<string>();
    for (const taskIds of host.activeByExecutor.values()) {
      for (const taskId of taskIds) {
        const conversationId = host.service.store.getTask(taskId)?.conversationId;
        if (conversationId) activeConversations.add(conversationId);
      }
    }
    let started = 0;
    const scheduledDelegationExecutors = new Set<ExecutorId>();
    for (const task of queued) {
      if (host.stopped) break;
      if (task.conversationId && activeConversations.has(task.conversationId)) continue;
      const executorId = resolveExecutorId(task);
      const delegationJob = host.service.store.getDelegationJobByChildTask(task.id);
      if (delegationJob) {
        if (delegationJob.status !== "queued") continue;
        if (scheduledDelegationExecutors.has(delegationJob.targetExecutor)) continue;
        const executorBusy = host.service.store.listActiveDelegationJobs().some((candidate: any) =>
          candidate.id !== delegationJob.id
          && candidate.targetExecutor === delegationJob.targetExecutor
          && ["leased", "running"].includes(candidate.status)
        );
        if (executorBusy) continue;
      }
      const active = host.activeByExecutor.get(executorId) ?? new Set<string>();
      const health = host.executorHealth(executorId, settings);
      const adapterCheck = host.adapters[executorId].canRun({
        task,
        prepared: null,
        settings: host.context.settings(),
        executorSettings: settings,
        modelSettings: host.modelSettingsForExecutor(executorId)
      });
      if (!health.canRun || !adapterCheck.ok) {
        host.markExecutorUnavailable(task, executorId, [
          ...health.issues,
          ...(adapterCheck.reason ? [adapterCheck.reason] : [])
        ]);
        continue;
      }
      if (delegationJob) scheduledDelegationExecutors.add(delegationJob.targetExecutor);
      active.add(task.id);
      host.activeByExecutor.set(executorId, active);
      if (task.conversationId) activeConversations.add(task.conversationId);
      const promise = host.runTask(task)
        .catch((error: any) => {
          console.error(`[scheduler] runTask failed task=${task.id}:`, error instanceof Error ? error.stack ?? error.message : String(error));
        })
        .finally(() => {
          active.delete(task.id);
          host.runPromises.delete(promise);
          host.wake();
        });
      host.runPromises.add(promise);
      started += 1;
    }
    return started;
}

export function markExecutorUnavailable(host: SchedulerHost, task: TaskRecord, executorId: ExecutorId, issues: string[]): void {
    const message = `${executorId} 执行器当前不可用：${issues.join("；") || "未检测到可用配置"}`;
    host.service.updateTask(task.id, {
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

export async function waitForWake(host: SchedulerHost): Promise<void> {
    if (host.stopped) return;
    await new Promise<void>((resolve) => {
      host.wakeResolver = resolve;
    });
}

export function wake(host: SchedulerHost): void {
    const resolve = host.wakeResolver;
    host.wakeResolver = null;
    resolve?.();
}

export function assertCompleted(host: SchedulerHost, result: ExecutionOutcome): void {
    if (result.status === "completed") return;
    if (result.status === "waiting_input") return;
    if (result.status === "cancelled") throw new Error("任务已取消");
    if (result.status === "budget_exceeded") {
      throwExecutionFailure(result.finalResponse.trim() || "达到执行预算，任务未完成。可以调整或重试。", result.failure);
    }
    throwExecutionFailure(result.finalResponse.trim() || "执行器没有完成当前任务", result.failure);
}

export function restoreResumeState(host: SchedulerHost, taskId: string, workspace: string, includeWaitingInput = false): AgentResumeState | undefined {
    const task = host.service.requireTask(taskId);
    const unresolved = host.service.store.listEffects(taskId)
      .filter((effect: any) => ["prepared", "admitted", "executing", "uncertain"].includes(effect.status));
    if (unresolved.length > 0) {
      throw new Error(`存在状态不确定的外部动作，必须先对账，不能从检查点自动恢复：${unresolved.map((effect: any) => effect.id).join("、")}`);
    }
    const permissionsDigest = task.permissions ? hashStable(task.permissions) : null;
    const runs = host.service.store.listRuns(taskId).filter((run: any) => run.status !== "running");
    for (let index = runs.length - 1; index >= 0; index -= 1) {
      const run = runs[index];
      if (!run) continue;
      const checkpoint = host.service.store.latestRunCheckpoint(run.id);
      if (!checkpoint || checkpoint.kind === "final") continue;
      if (checkpoint.kind === "waiting_input" && !includeWaitingInput) continue;
      if (checkpoint.proof?.permissionsDigest && checkpoint.proof.permissionsDigest !== permissionsDigest) continue;
      try {
        if (run.workspace !== workspace && existsSync(run.workspace)) {
          cpSync(run.workspace, workspace, { recursive: true, force: false });
        }
        const loaded = host.readCheckpointBody(run.id, checkpoint);
        if (!loaded) continue;
        const checkpointBody = loaded.body;
        if (!Array.isArray(checkpointBody.messages) || !checkpointBody.usage) continue;
        const restoredState = deserializeAgentState(checkpointBody.state);
        let journal: NonNullable<AgentResumeState["journal"]> | undefined;
        if (loaded.eventSeq !== undefined) {
          journal = {
            seq: loaded.eventSeq,
            events: runtimeJournalEvents(host.service.store, run.id, loaded.eventSeq)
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

export function readCheckpointBody(host: SchedulerHost, runId: string, checkpoint: RunCheckpointRecord): { body: AgentCheckpoint; eventSeq?: number } | null {
    const path = isAbsolute(checkpoint.path) ? checkpoint.path : join(host.workspaceRoot, checkpoint.path);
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
      const snapshot = checkpointSnapshotFromEvent(host.service.store.getEventBySeq(checkpoint.eventSeq));
      if (snapshot) return { body: snapshot, eventSeq: checkpoint.eventSeq };
    }
    for (const event of host.service.store.listEventsForRun(runId).filter((item: any) => item.type === RUNTIME_CHECKPOINT_EVENT).reverse()) {
      const snapshot = checkpointSnapshotFromEvent(event);
      if (snapshot?.seq === checkpoint.seq) return { body: snapshot, eventSeq: event.seq };
    }
    return null;
}

export function persistNativeCheckpoint(host: SchedulerHost, taskId: string, runId: string, workspace: string, checkpoint: AgentCheckpoint): void {
    const safeCheckpoint = sanitizeNativeCheckpoint(checkpoint, host.browserSecretsByRun.get(runId) ?? []);
    const directory = join(workspace, ".hearth", "checkpoints", runId);
    mkdirSync(directory, { recursive: true });
    const absolutePath = join(directory, `${String(safeCheckpoint.seq).padStart(4, "0")}-${safeCheckpoint.kind}.json`);
    const body = `${JSON.stringify(safeCheckpoint, null, 2)}\n`;
    const tempPath = `${absolutePath}.tmp`;
    writeFileSync(tempPath, body, "utf8");
    renameSync(tempPath, absolutePath);
    pruneRunCheckpointFiles(directory);
    const createdAt = new Date().toISOString();
    const snapshotEvent = host.service.store.appendEvent({
      type: RUNTIME_CHECKPOINT_EVENT,
      taskId,
      runId,
      payload: { checkpoint: safeCheckpoint },
      createdAt
    });
    const task = host.service.requireTask(taskId);
    const effects = host.service.store.listEffects(taskId);
    const workspaceDigest = host.workspaceDigestFor(runId, workspace, safeCheckpoint.kind);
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
        .filter((effect: any) => ["committed", "succeeded", "reconciled_committed"].includes(effect.status) && (effect.receipt || effect.providerRef))
        .map((effect: any) => effect.id),
      preparedIntents: effects
        .filter((effect: any) => ["prepared", "admitted", "executing", "uncertain"].includes(effect.status))
        .map((effect: any) => effect.id),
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
      path: relative(host.workspaceRoot, absolutePath).replace(/\\/g, "/"),
      sha256: createHash("sha256").update(body).digest("hex"),
      usage: checkpoint.usage,
      eventSeq: snapshotEvent.seq,
      createdAt,
      proof
    };
    host.service.createRunCheckpoint(record);
    host.service.updateRun(runId, taskId, {
      checkpointSeq: checkpoint.seq,
      usage: host.usageWithMetrics(checkpoint.usage, checkpoint.turns, checkpoint.toolCalls)
    });
    if (safeCheckpoint.kind === "final") host.browserSecretsByRun.delete(runId);
}

export function workspaceDigestFor(host: SchedulerHost, runId: string, workspace: string, kind: AgentCheckpoint["kind"]): string | undefined {
    if (!existsSync(workspace)) return undefined;
    const now = Date.now();
    const recent = host.lastWorkspaceDigest?.runId === runId && now - host.lastWorkspaceDigest.at < 30_000;
    if (kind === "tool" && recent) return undefined;
    const digest = digestWorkspace(workspace);
    host.lastWorkspaceDigest = { runId, at: now, digest };
    return digest;
}

export function usageWithMetrics(host: SchedulerHost, usage: RunRecord["usage"],
    turns?: number,
    toolCalls?: number): RunRecord["usage"] {
    if (!usage && turns === undefined && toolCalls === undefined) return null;
    return {
      ...(usage ?? { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }),
      ...(turns === undefined ? {} : { turns }),
      ...(toolCalls === undefined ? {} : { toolCalls })
    };
}

export function startLeaseHeartbeat(host: SchedulerHost, taskId: string, epoch: number, onLost: () => void, onHeartbeat?: () => void): void {
    const existing = host.leaseHeartbeats.get(taskId);
    if (existing) clearInterval(existing.timer);
    const timer = setInterval(() => {
      try {
        host.leases.heartbeat(taskId, epoch);
        onHeartbeat?.();
      } catch {
        onLost();
        host.releaseLease(taskId);
        host.wake();
      }
    }, host.leaseHeartbeatMs);
    timer.unref?.();
    host.leaseHeartbeats.set(taskId, { epoch, timer });
}

export function assertLease(host: SchedulerHost, taskId: string, epoch: number, leaseLost: boolean): void {
    if (leaseLost) throw new LeaseError("LEASE_FENCED", "任务租约已失去，执行结果已拒绝", 409);
    host.leases.assertHeld(taskId, epoch);
}

export function releaseLease(host: SchedulerHost, taskId: string): void {
    const heartbeat = host.leaseHeartbeats.get(taskId);
    if (!heartbeat) return;
    clearInterval(heartbeat.timer);
    host.leaseHeartbeats.delete(taskId);
    host.leases.release(taskId, heartbeat.epoch);
}

export async function buildApproval(host: SchedulerHost, task: TaskRecord,
    approvalKind: TaskApprovalKind,
    prepared: Awaited<ReturnType<typeof prepareWorkspace>>): Promise<Omit<ApprovalRequest, "taskId" | "runId">> {
    if (approvalKind === "github.publish-pr") {
      const repository = prepared.repository;
      if (!repository || !repository.issue) throw new Error("创建 PR 前缺少 GitHub 仓库或 Issue 上下文");
      const inspection = await inspectRepository(repository, host.githubRun);
      if (!inspection.clean) throw new Error(`仓库仍有未提交改动：\n${inspection.status}`);
      if (inspection.branch !== repository.branch) throw new Error(`提交所在分支不是 ${repository.branch}`);
      if (inspection.commits < 1) throw new Error("没有检测到本地提交，不能创建 PR");
      const preview = validatePullRequestPreview(
        readPrPreview(join(prepared.outDir, "pr-preview.json")),
        repository
      );
      const summary = `推送 ${repository.repo} 的分支 ${repository.branch} 并创建 PR`;
      const action = host.githubNetworkAction(task, prepared, summary, `github-pr:${repository.repo}#${repository.branch}@${inspection.headSha}:sha256:${actionDigest({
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
      const action = host.githubNetworkAction(task, prepared, summary, `github-comment:${repository.repo}#${repository.pull}@${repository.headSha}:sha256:${actionDigest({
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

export function githubNetworkAction(host: SchedulerHost, task: TaskRecord,
    prepared: Awaited<ReturnType<typeof prepareWorkspace>>,
    summary: string,
    targetRevision: string): ResolvedAction {
    return resolveAction({
      proposal: {
        kind: "network",
        summary,
        network: { host: "api.github.com", port: 443, method: "HTTPS" },
        targetRevision,
        risk: "high",
        sideEffectClass: "external_irreversible"
      },
      permissionMode: host.service.permissionModeForTask(task),
      context: "interactive",
      sessionRoot: prepared.root
    });
}

export async function deliveryIssues(host: SchedulerHost, task: TaskRecord,
    prepared: Awaited<ReturnType<typeof prepareWorkspace>>,
    expectedOutputs: string[]): Promise<string[]> {
    const issues = missingExpectedOutputs(prepared.outDir, expectedOutputs)
      .map((missing) => missing.startsWith("缺少期望产物：") ? missing : `缺少期望产物：${missing}`);
    if (approvalKindForTask(task) === "github.publish-pr" && prepared.repository) {
      const inspection = await inspectRepository(prepared.repository, host.githubRun);
      if (!inspection.clean) issues.push(`仓库仍有未提交改动：\n${inspection.status}`);
      if (inspection.branch !== prepared.repository.branch) {
        issues.push(`提交所在分支不是 ${prepared.repository.branch}`);
      }
      if (inspection.commits < 1) issues.push("没有检测到本地提交，实现任务必须先创建本地 commit");
    }
    return issues;
}

export async function failRun(host: SchedulerHost, taskId: string, runId: string, error: unknown, aborted: boolean, leaseEpoch: number): Promise<void> {
    const endedAt = new Date().toISOString();
    const task = host.service.store.getTask(taskId);
    if (!task) return;
    try {
      host.leases.assertHeld(taskId, leaseEpoch);
    } catch {
      host.service.updateRun(runId, taskId, {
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
    const userCancelled = host.cancelled.has(taskId) || task.status === "cancelled";
    const message = error instanceof Error ? error.message : String(error);

    if (userCancelled) {
      host.service.updateRun(runId, taskId, { status: "cancelled", endedAt });
      host.writeRunEvidence(taskId, runId);
      return;
    }

    const failure = aborted && host.stopping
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

    host.service.updateRun(runId, taskId, { status: "failed", endedAt, failure });
    if (task.status === "running" || task.status === "waiting_input" || task.status === "waiting_approval") {
      host.service.updateTask(taskId, {
        status: "recoverable",
        currentRunId: runId,
        nextAction: "执行中断，可以重试",
        error: failure
      }, runId);
    }
    host.writeRunEvidence(taskId, runId);
}

export function publishProgress(host: SchedulerHost, taskId: string, runId: string, kind: string, message: string, detail?: TaskProgressDetail): void {
    const secrets = host.browserSecretsByRun.get(runId) ?? [];
    const visibleMessage = redactKnownSecrets(message, secrets);
    const sanitized = sanitizeProgressDetail(detail, secrets);
    const event = host.service.store.appendEvent({
      type: "task.progress",
      taskId,
      runId,
      payload: { kind, message: visibleMessage, at: new Date().toISOString(), ...(sanitized ? { detail: sanitized } : {}) }
    });
    host.service.bus.publish(event);
}

export function settlePendingCleanups(host: SchedulerHost, runId: string): void {
    const registry = getBackgroundTaskRegistry();
    const operations = host.service.store.listRunOperations(runId).filter((operation: any) => operation.cleanupState === "pending");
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
        host.service.store.settleRunOperationCleanup({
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

export function writeRunEvidence(host: SchedulerHost, taskId: string, runId: string): void {
    try {
      host.settlePendingCleanups(runId);
      const task = host.service.requireTask(taskId);
      const runs = host.service.store.listRuns(taskId);
      const run = runs.find((candidate: any) => candidate.id === runId);
      if (!run) return;
      const outDir = host.outDirForRun(taskId, run);
      const operations: RunEvidenceOperation[] = host.service.store.listRunOperationsByTask(taskId).map((operation: any) => ({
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
        checkpoint: host.service.store.latestRunCheckpoint(runId),
        operations,
        artifacts: host.service.store.listArtifacts(taskId),
        recovery: host.service.store.listContextItems(taskId, { limit: 100 }).items,
        agentMode: host.agentModeEvidenceForRun(taskId, runId)
      });
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, "run-evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
    } catch {
      // Evidence is diagnostic; a write failure must never mask the real outcome.
    }
}

export function agentModeEvidenceForRun(host: SchedulerHost, taskId: string, runId: string): AgentModeEvidence | null {
    const events = host.service.store.listEvents(0, taskId)
      .filter((item: any) => item.runId === runId && item.type === "agent.mode");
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

export function appendTeamOutcome(host: SchedulerHost, taskId: string,
    runId: string,
    resolution: AgentModeResolution,
    outcome?: TeamOutcome): void {
    const members = host.service.store.listEvents(0, taskId)
      .filter((event: any) => event.runId === runId && event.type === "subagent.delegated").length;
    const event = host.service.store.appendEvent({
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
        subagentStall: host.executorSettings().subagentStall,
        at: new Date().toISOString()
      }
    });
    host.service.bus.publish(event);
}

