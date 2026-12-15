import { mcpStatus } from "./mappers-sync.ts";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  AppMeta,
  ApprovalRecord,
  ApprovalStatus,
  ArtifactRecord,
  AttentionFeedbackRecord,
  AttentionItem,
  BackgroundToolJob,
  BackupRecord,
  ChannelCursor,
  ChannelDeliveryRecord,
  ChatMessageRecord,
  ConversationRecord,
  ConversationSettings,
  ConversationSettingsPatch,
  ContextItem,
  ContextItemPage,
  ContextPack,
  ContextPackItem,
  ConnectionOutboxItem,
  ConnectionSession,
  ContextSettings,
  ConversationCompactionRecord,
  ConversationContextState,
  DesktopCommandRecord,
  DesktopFrameRecord,
  DesktopSessionRecord,
  DelegationJob,
  DecisionRecord,
  CommitmentRecord,
  DevicePairingRequest,
  DeviceRecord,
  EffectRecord,
  EffectStatus,
  EventEnvelope,
  ExecutorModelBinding,
  GoalContract,
  GoalCompletionReport,
  GoalRoundRecord,
  HandoffRecord,
  EntityAliasRecord,
  EntityRecord,
  EntityStateRecord,
  IntakeDecisionRecord,
  MemoryConflict,
  MemoryConsolidationRun,
  MemoryForgetReceipt,
  MemoryForgetTombstone,
  MemoryRecall,
  MemoryRecord,
  MemoryEntityLink,
  MemorySettings,
  MemoryVersion,
  MethodApplication,
  MethodCandidate,
  MethodEvaluation,
  MethodTrial,
  MaintenanceRun,
  LocalProject,
  PlanRecord,
  McpServerConfig,
  McpServerStatus,
  McpToolDescriptor,
  ModelProfileRecord,
  ProactiveSettings,
  ProactiveSuggestion,
  HeartbeatRun,
  ReconcileItem,
  ReconcileStatus,
  RelationRecord,
  RunCheckpointRecord,
  RunRecord,
  RunStatus,
  RunUsage,
  ScheduleRecord,
  ScheduleRunRecord,
  ScheduleRunStatus,
  SettingsMigrationRecord,
  SkillCuratorRun,
  SkillRecord,
  SkillUsageEvent,
  SkillVersion,
  StandingIntentRecord,
  SourceConnection,
  SourceItem,
  SyncConflict,
  SyncPeer,
  TaskLease,
  TaskContextState,
  TaskFollowUpRecord,
  TaskProposalRecord,
  TaskRecord,
  TaskWorktree,
  TaskEdge,
  TaskStatus,
  TrashKind,
  TrashItem,
  MentionRecord,
  PreparedActionRecord,
  ThreadSubscriptionRecord,
  WatchdogEvent
} from "@hearth/core";
import {
  APPROVAL_STATUSES,
  DEFAULT_CONTEXT_SETTINGS,
  EFFECT_STATUSES,
  RUN_STATUSES,
  TASK_STATUSES,
  defaultConversationSettings,
  mergeConversationSettings
} from "@hearth/core";

import type {
  DbRow,
  McpServerRecord,
  NewEvent,
  PageOptions,
  RunAggregate,
  NewRunOperation,
  RunOperationResource,
  RunOperationRecord,
  SettleRunOperationInput,
  SettleRunOperationCleanupInput
} from "./types.ts";
export function inferWaitingKind(row: DbRow): { waitingKind?: NonNullable<TaskRecord["waitingKind"]> } {
  if (String(row.status) !== "waiting_input") return {};
  const stored = row.waiting_kind == null ? null : String(row.waiting_kind);
  if (stored === "plan_approval" || stored === "needs_input") {
    return { waitingKind: stored };
  }
  const summary = row.result_summary == null ? "" : String(row.result_summary);
  if (/^计划已生成[，,].*请确认后继续/.test(summary)) {
    return { waitingKind: "plan_approval" };
  }
  return {};
}

export function rowToTask(row: DbRow): TaskRecord {
  const networkHosts: string[] = JSON.parse(String(row.network_hosts_json));
  const permissions = normalizeTaskPermissions(row.permissions_json);
  return {
    id: String(row.id),
    goalId: row.goal_id == null ? null : String(row.goal_id),
    externalRef: row.external_ref == null ? null : String(row.external_ref),
    requestHash: row.request_hash == null ? null : String(row.request_hash),
    templateId: row.template_id == null ? null : String(row.template_id),
    title: String(row.title), goal: String(row.goal), status: String(row.status) as TaskRecord["status"],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    deadline: row.deadline == null ? null : String(row.deadline),
    inputs: JSON.parse(String(row.inputs_json)),
    networkHosts, outputDir: String(row.output_dir),
    currentRunId: row.current_run_id == null ? null : String(row.current_run_id),
    nextAction: row.next_action == null ? null : String(row.next_action),
    error: row.error_json == null ? null : JSON.parse(String(row.error_json)),
    resultSummary: row.result_summary == null ? null : String(row.result_summary),
    ...(inferWaitingKind(row)),
    conversationId: row.conversation_id == null ? null : String(row.conversation_id),
    executorId: (row.executor_id == null ? "codex" : String(row.executor_id)) as NonNullable<TaskRecord["executorId"]>,
    generationId: row.generation_id == null ? null : String(row.generation_id),
    capabilityMode: row.capability_mode == null ? "standard" : String(row.capability_mode),
    taskKind: (row.task_kind == null ? "general" : String(row.task_kind)) as NonNullable<TaskRecord["taskKind"]>,
    expectedOutputs: row.expected_outputs_json == null ? [] : JSON.parse(String(row.expected_outputs_json)),
    verification: row.verification_json == null ? null : JSON.parse(String(row.verification_json)),
    ...(permissions ? { permissions } : {}),
    mode: (row.mode == null ? "build" : String(row.mode)) as NonNullable<TaskRecord["mode"]>,
    planId: row.plan_id == null ? null : String(row.plan_id),
    pendingInput: row.pending_input == null ? null : String(row.pending_input),
    methodId: row.method_id == null ? null : String(row.method_id),
    methodVersion: row.method_version == null ? null : Number(row.method_version),
    projectId: row.project_id == null ? null : String(row.project_id),
    mcpServerIds: stringArray(row.mcp_server_ids_json),
    pinnedAt: row.pinned_at == null ? null : String(row.pinned_at),
    archivedAt: row.archived_at == null ? null : String(row.archived_at),
    budgetOverride: row.budget_override_json == null ? null : JSON.parse(String(row.budget_override_json)),
    harnessVariantId: row.harness_variant_id == null ? null : String(row.harness_variant_id),
    ...(row.execution_mode == null ? {} : { executionMode: String(row.execution_mode) as NonNullable<TaskRecord["executionMode"]> }),
    deletedAt: row.deleted_at == null ? null : String(row.deleted_at),
    trashBatchId: row.trash_batch_id == null ? null : String(row.trash_batch_id)
  };
}

export function rowToPlan(row: DbRow): PlanRecord {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    projectId: row.project_id == null ? null : String(row.project_id),
    title: String(row.title),
    objective: String(row.objective),
    stage: String(row.stage) as PlanRecord["stage"],
    planningTaskId: row.planning_task_id == null ? null : String(row.planning_task_id),
    executionTaskId: row.execution_task_id == null ? null : String(row.execution_task_id),
    ...(row.planning_executor_id == null ? {} : { planningExecutorId: String(row.planning_executor_id) as NonNullable<PlanRecord["planningExecutorId"]> }),
    planMarkdown: row.plan_markdown == null ? null : String(row.plan_markdown),
    planPath: row.plan_path == null ? null : String(row.plan_path),
    planSha256: row.plan_sha256 == null ? null : String(row.plan_sha256),
    planningAttempt: row.planning_attempt == null ? 0 : Number(row.planning_attempt),
    planningRunId: row.planning_run_id == null ? null : String(row.planning_run_id),
    ...(row.execution_json == null ? {} : { execution: JSON.parse(String(row.execution_json)) }),
    revision: row.revision == null ? 0 : Number(row.revision),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    approvedAt: row.approved_at == null ? null : String(row.approved_at),
    completedAt: row.completed_at == null ? null : String(row.completed_at),
    error: row.error == null ? null : String(row.error)
  };
}

export function rowToGoal(row: DbRow): GoalContract {
  return {
    goalId: String(row.id),
    title: String(row.title),
    objective: String(row.objective),
    originalObjective: row.original_objective == null ? String(row.objective) : String(row.original_objective),
    constraints: JSON.parse(String(row.constraints_json)),
    forbiddenActions: JSON.parse(String(row.forbidden_actions_json)),
    authoritySources: JSON.parse(String(row.authority_sources_json)),
    successCriteria: JSON.parse(String(row.success_criteria_json)),
    evidenceRequirements: JSON.parse(String(row.evidence_requirements_json)),
    budget: JSON.parse(String(row.budget_json)),
    ...(row.deadline == null ? {} : { deadline: String(row.deadline) }),
    stopConditions: JSON.parse(String(row.stop_conditions_json)),
    reviewPolicy: String(row.review_policy) as GoalContract["reviewPolicy"],
    currentState: String(row.current_state) as GoalContract["currentState"],
    ...(row.next_handoff == null ? {} : { nextHandoff: String(row.next_handoff) }),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    ...(row.project_id == null ? {} : { projectId: String(row.project_id) }),
    ...(row.conversation_id == null ? {} : { conversationId: String(row.conversation_id) }),
    ...(row.task_id == null ? {} : { taskId: String(row.task_id) }),
    ...(row.armed == null ? {} : { armed: Number(row.armed) === 1 }),
    ...(row.round_count == null ? {} : { roundCount: Number(row.round_count) }),
    ...(row.max_rounds == null ? {} : { maxRounds: Number(row.max_rounds) }),
    ...(row.no_progress_count == null ? {} : { noProgressCount: Number(row.no_progress_count) }),
    ...(row.last_progress_digest == null ? {} : { lastProgressDigest: String(row.last_progress_digest) }),
    ...(row.next_wake_at == null ? {} : { nextWakeAt: String(row.next_wake_at) }),
    ...(row.stop_reason == null ? {} : { stopReason: String(row.stop_reason) as NonNullable<GoalContract["stopReason"]> }),
    ...(row.revision == null ? {} : { revision: Number(row.revision) }),
    ...(row.contract_revision == null ? {} : { contractRevision: Number(row.contract_revision) }),
    ...(row.execution_revision == null ? {} : { executionRevision: Number(row.execution_revision) }),
    ...(row.amendments_json == null ? {} : { amendments: JSON.parse(String(row.amendments_json)) }),
    ...(row.execution_json == null ? {} : { execution: JSON.parse(String(row.execution_json)) }),
    ...(row.pause_reference_json == null ? {} : { pauseReference: JSON.parse(String(row.pause_reference_json)) }),
    ...(row.commands_approved_at == null ? {} : { commandsApprovedAt: String(row.commands_approved_at) })
  };
}

export function rowToGoalRound(row: DbRow): GoalRoundRecord {
  return {
    id: String(row.id),
    goalId: String(row.goal_id),
    taskId: String(row.task_id),
    index: Number(row.round_index),
    runIds: JSON.parse(String(row.run_ids_json)),
    status: String(row.status) as GoalRoundRecord["status"],
    startedAt: String(row.started_at),
    endedAt: row.ended_at == null ? null : String(row.ended_at),
    summary: row.summary == null ? null : String(row.summary),
    intent: row.intent_json == null ? null : JSON.parse(String(row.intent_json)),
    artifactRefs: JSON.parse(String(row.artifact_refs_json)),
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)),
    usage: row.usage_json == null ? null : JSON.parse(String(row.usage_json)),
    progressDigest: row.progress_digest == null ? null : String(row.progress_digest),
    verifier: row.verifier_json == null ? null : JSON.parse(String(row.verifier_json)),
    workspaceRoot: row.workspace_root == null ? null : String(row.workspace_root),
    outDir: row.out_dir == null ? null : String(row.out_dir),
    executionFence: row.execution_fence_json == null ? null : JSON.parse(String(row.execution_fence_json))
  };
}

export function rowToGoalCompletionReport(row: DbRow): GoalCompletionReport {
  return {
    goalId: String(row.goal_id),
    taskId: String(row.task_id),
    verdict: String(row.verdict) as GoalCompletionReport["verdict"],
    summary: String(row.summary),
    criteria: JSON.parse(String(row.criteria_json)),
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)),
    missingEvidence: JSON.parse(String(row.missing_evidence_json)),
    forbiddenActions: JSON.parse(String(row.forbidden_actions_json)),
    checkedAt: String(row.checked_at)
  };
}

export function rowToConversation(row: DbRow): ConversationRecord {
  return {
    id: String(row.id), title: String(row.title),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    settings: row.settings_json == null
      ? defaultConversationSettings()
      : mergeConversationSettings(defaultConversationSettings(), JSON.parse(String(row.settings_json))),
    projectId: row.project_id == null ? null : String(row.project_id),
    deletedAt: row.deleted_at == null ? null : String(row.deleted_at),
    trashBatchId: row.trash_batch_id == null ? null : String(row.trash_batch_id)
  };
}

export function rowToSchedule(row: DbRow): ScheduleRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    prompt: String(row.prompt),
    cron: String(row.cron),
    timezone: String(row.timezone),
    enabled: Number(row.enabled) === 1,
    conversationId: String(row.conversation_id),
    executorId: String(row.executor_id) as ScheduleRecord["executorId"],
    approvalMode: String(row.approval_mode) as ScheduleRecord["approvalMode"],
    taskKind: String(row.task_kind) as ScheduleRecord["taskKind"],
    nextRunAt: row.next_run_at == null ? null : String(row.next_run_at),
    lastRunAt: row.last_run_at == null ? null : String(row.last_run_at),
    lastTaskId: row.last_task_id == null ? null : String(row.last_task_id),
    lastStatus: row.last_status == null ? null : String(row.last_status) as ScheduleRunStatus,
    catchUpPolicy: String(row.catch_up_policy ?? "run_once") as ScheduleRecord["catchUpPolicy"],
    catchUpMaxRuns: row.catch_up_max_runs == null ? 3 : Number(row.catch_up_max_runs),
    priority: row.priority == null ? 5 : Number(row.priority),
    failureCount: row.failure_count == null ? 0 : Number(row.failure_count),
    cooldownUntil: row.cooldown_until == null ? null : String(row.cooldown_until),
    deleteAfterRun: Number(row.delete_after_run ?? 0) === 1,
    pausedReason: row.paused_reason == null ? null : String(row.paused_reason),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToScheduleRun(row: DbRow): ScheduleRunRecord {
  return {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    scheduledFor: String(row.scheduled_for),
    taskId: row.task_id == null ? null : String(row.task_id),
    effectId: row.effect_id == null ? null : String(row.effect_id),
    idempotencyKey: row.idempotency_key == null ? null : String(row.idempotency_key),
    attempt: row.attempt == null ? 1 : Number(row.attempt),
    failureClass: row.failure_class == null ? null : String(row.failure_class) as ScheduleRunRecord["failureClass"],
    receipt: row.receipt_json == null ? null : JSON.parse(String(row.receipt_json)),
    status: String(row.status) as ScheduleRunStatus,
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToChatMessage(row: DbRow): ChatMessageRecord {
  return {
    id: String(row.id), conversationId: String(row.conversation_id),
    role: String(row.role) as ChatMessageRecord["role"], content: String(row.content),
    taskId: row.task_id == null ? null : String(row.task_id),
    attachments: JSON.parse(String(row.attachments_json)), createdAt: String(row.created_at),
    kind: row.kind === "task_status" ? "task_status" : "text",
    taskStatus: row.task_status == null ? null : String(row.task_status) as Exclude<ChatMessageRecord["taskStatus"], undefined>
  };
}

export function rowToConversationContextState(row: DbRow): ConversationContextState {
  return {
    conversationId: String(row.conversation_id),
    version: Number(row.version),
    summary: String(row.summary),
    summaryData: row.summary_json == null ? null : JSON.parse(String(row.summary_json)),
    firstKeptMessageId: row.first_kept_message_id == null ? null : String(row.first_kept_message_id),
    lastSummarizedAt: row.last_summarized_at == null ? null : String(row.last_summarized_at),
    tokensBefore: Number(row.tokens_before),
    tokensAfter: Number(row.tokens_after),
    lastUsage: row.last_usage_json == null ? null : JSON.parse(String(row.last_usage_json)),
    updatedAt: String(row.updated_at)
  };
}

export function rowToConversationCompaction(row: DbRow): ConversationCompactionRecord {
  return {
    id: String(row.id),
    conversationId: String(row.conversation_id),
    trigger: String(row.trigger) as ConversationCompactionRecord["trigger"],
    status: String(row.status) as ConversationCompactionRecord["status"],
    summary: row.summary == null ? null : String(row.summary),
    coveredMessageIds: JSON.parse(String(row.covered_json)) as string[],
    firstKeptMessageId: row.first_kept_message_id == null ? null : String(row.first_kept_message_id),
    tokensBefore: Number(row.tokens_before),
    tokensAfter: row.tokens_after == null ? null : Number(row.tokens_after),
    model: row.model == null ? null : String(row.model),
    usage: row.usage_json == null ? null : JSON.parse(String(row.usage_json)),
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at),
    completedAt: row.completed_at == null ? null : String(row.completed_at)
  };
}

export function rowToRun(row: DbRow): RunRecord {
  return {
    id: String(row.id), taskId: String(row.task_id), attempt: Number(row.attempt),
    status: String(row.status) as RunRecord["status"],
    threadId: row.thread_id == null ? null : String(row.thread_id),
    workspace: String(row.workspace),
    startedAt: row.started_at == null ? null : String(row.started_at),
    endedAt: row.ended_at == null ? null : String(row.ended_at),
    failure: row.failure_json == null ? null : JSON.parse(String(row.failure_json)),
    usage: row.usage_json == null ? null : JSON.parse(String(row.usage_json)),
    leaseEpoch: row.lease_epoch == null ? null : Number(row.lease_epoch),
    createdAt: String(row.created_at),
    executorId: (row.executor_id == null ? "codex" : String(row.executor_id)) as NonNullable<RunRecord["executorId"]>,
    checkpointSeq: row.checkpoint_seq == null ? 0 : Number(row.checkpoint_seq),
    ...(row.budget_json == null ? {} : { budget: JSON.parse(String(row.budget_json)) as NonNullable<RunRecord["budget"]> }),
    parentRunId: row.parent_run_id == null ? null : String(row.parent_run_id),
    handoffId: row.handoff_id == null ? null : String(row.handoff_id)
  };
}

export function rowToTaskProposal(row: DbRow): TaskProposalRecord {
  return {
    id: String(row.id), conversationId: String(row.conversation_id),
    title: String(row.title), goal: String(row.goal),
    executorId: String(row.executor_id) as TaskProposalRecord["executorId"],
    taskKind: String(row.task_kind) as TaskProposalRecord["taskKind"],
    expectedOutputs: JSON.parse(String(row.expected_outputs_json)),
    permissions: JSON.parse(String(row.permissions_json)),
    inputs: row.inputs_json == null ? [] : JSON.parse(String(row.inputs_json)),
    reason: String(row.reason), status: String(row.status) as TaskProposalRecord["status"],
    expiresAt: String(row.expires_at), createdAt: String(row.created_at),
    decidedAt: row.decided_at == null ? null : String(row.decided_at)
  };
}

export function rowToTaskFollowUp(row: DbRow): TaskFollowUpRecord {
  return {
    id: String(row.id), taskId: String(row.task_id),
    conversationId: row.conversation_id == null ? null : String(row.conversation_id),
    content: String(row.content), mode: String(row.mode) as TaskFollowUpRecord["mode"],
    status: String(row.status) as TaskFollowUpRecord["status"],
    origin: row.origin == null ? "user" : String(row.origin) as NonNullable<TaskFollowUpRecord["origin"]>,
    appliedRunId: row.applied_run_id == null ? null : String(row.applied_run_id),
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  };
}

export function rowToRunCheckpoint(row: DbRow): RunCheckpointRecord {
  return {
    id: String(row.id), runId: String(row.run_id), taskId: String(row.task_id),
    seq: Number(row.seq), kind: String(row.kind), path: String(row.path),
    sha256: String(row.sha256),
    usage: row.usage_json == null ? null : JSON.parse(String(row.usage_json)),
    createdAt: String(row.created_at),
    ...(row.event_seq == null ? {} : { eventSeq: Number(row.event_seq) }),
    ...(row.proof_json == null ? {} : { proof: JSON.parse(String(row.proof_json)) })
  };
}

export function rowToRunOperation(row: DbRow): RunOperationRecord {
  let receipt: unknown = null;
  if (row.receipt_json != null) {
    try {
      receipt = JSON.parse(String(row.receipt_json));
    } catch {
      receipt = String(row.receipt_json);
    }
  }
  let resources: RunOperationResource[] = [];
  if (row.resources_json != null) {
    try {
      const parsed = JSON.parse(String(row.resources_json));
      if (Array.isArray(parsed)) resources = parsed as RunOperationResource[];
    } catch {
      resources = [];
    }
  }
  const cleanupState = String(row.cleanup_state ?? "none");
  return {
    operationId: String(row.operation_id),
    runId: String(row.run_id),
    taskId: String(row.task_id),
    toolCallId: String(row.tool_call_id),
    toolName: String(row.tool_name),
    argsHash: String(row.args_hash),
    effect: String(row.effect),
    phase: String(row.phase),
    attempt: Number(row.attempt),
    beforeDigest: row.before_digest == null ? null : String(row.before_digest),
    workspaceDigest: row.workspace_digest == null ? null : String(row.workspace_digest),
    permissionsDigest: row.permissions_digest == null ? null : String(row.permissions_digest),
    startedAt: String(row.started_at),
    dispatchedAt: row.dispatched_at == null ? null : String(row.dispatched_at),
    settledAt: row.settled_at == null ? null : String(row.settled_at),
    resultDigest: row.result_digest == null ? null : String(row.result_digest),
    outputRef: row.output_ref == null ? null : String(row.output_ref),
    errorCode: row.error_code == null ? null : String(row.error_code),
    effectRef: row.effect_ref == null ? null : String(row.effect_ref),
    receipt,
    cleanupState: cleanupState === "pending" || cleanupState === "confirmed" || cleanupState === "failed"
      ? cleanupState
      : "none",
    cleanupAttempts: Number(row.cleanup_attempts ?? 0),
    resources,
    cleanupError: row.cleanup_error == null ? null : String(row.cleanup_error),
    cleanupAt: row.cleanup_at == null ? null : String(row.cleanup_at),
    updatedAt: String(row.updated_at)
  };
}

export function operationError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function rowToContextItem(row: DbRow): ContextItem {
  return {
    seq: Number(row.seq),
    id: String(row.id),
    conversationId: row.conversation_id == null ? null : String(row.conversation_id),
    taskId: String(row.task_id),
    runId: row.run_id == null ? null : String(row.run_id),
    executorId: row.executor_id == null ? null : String(row.executor_id) as ContextItem["executorId"],
    kind: String(row.kind) as ContextItem["kind"],
    role: String(row.role) as ContextItem["role"],
    content: String(row.content),
    contentRef: row.content_ref == null ? null : String(row.content_ref),
    sha256: row.sha256 == null ? null : String(row.sha256),
    tokens: Number(row.tokens),
    sensitivity: String(row.sensitivity) as ContextItem["sensitivity"],
    provenance: JSON.parse(String(row.provenance_json)),
    parentId: row.parent_id == null ? null : String(row.parent_id),
    executorEventId: row.executor_event_id == null ? null : String(row.executor_event_id),
    createdAt: String(row.created_at)
  };
}

export function rowToTaskContextState(row: DbRow): TaskContextState {
  return {
    taskId: String(row.task_id),
    summary: String(row.summary),
    plan: JSON.parse(String(row.plan_json)),
    completed: JSON.parse(String(row.completed_json)),
    failed: JSON.parse(String(row.failed_json)),
    artifacts: JSON.parse(String(row.artifacts_json)),
    openQuestions: JSON.parse(String(row.open_questions_json)),
    lastFailure: row.last_failure_json == null ? null : JSON.parse(String(row.last_failure_json)),
    handoffCount: Number(row.handoff_count),
    summarySeq: Number(row.summary_seq),
    updatedAt: String(row.updated_at)
  };
}

export function rowToHandoff(row: DbRow): HandoffRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    fromRunId: String(row.from_run_id),
    toRunId: row.to_run_id == null ? null : String(row.to_run_id),
    fromExecutor: String(row.from_executor) as HandoffRecord["fromExecutor"],
    toExecutor: String(row.to_executor) as HandoffRecord["toExecutor"],
    generation: Number(row.generation ?? 0),
    sourceCursor: Number(row.source_cursor ?? 0),
    status: String(row.status) as HandoffRecord["status"],
    reasonCode: String(row.reason_code) as HandoffRecord["reasonCode"],
    diagnosis: row.diagnosis_json == null ? null : JSON.parse(String(row.diagnosis_json)),
    packet: row.packet_json == null ? null : JSON.parse(String(row.packet_json)),
    verification: row.verification_json == null ? null : JSON.parse(String(row.verification_json)),
    artifactRef: row.artifact_ref == null ? null : String(row.artifact_ref),
    contextWatermarkSeq: Number(row.context_watermark_seq),
    initiatedBy: String(row.initiated_by) as HandoffRecord["initiatedBy"],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToDelegationJob(row: DbRow): DelegationJob {
  return {
    id: String(row.id),
    parentTaskId: String(row.parent_task_id),
    parentRunId: row.parent_run_id == null ? null : String(row.parent_run_id),
    childTaskId: row.child_task_id == null ? null : String(row.child_task_id),
    childRunId: row.child_run_id == null ? null : String(row.child_run_id),
    goalSlice: String(row.goal_slice),
    targetExecutor: String(row.target_executor) as DelegationJob["targetExecutor"],
    contextPackRef: String(row.context_pack_ref),
    contextPack: JSON.parse(String(row.context_pack_json)),
    workspacePolicy: String(row.workspace_policy) as DelegationJob["workspacePolicy"],
    permissions: JSON.parse(String(row.permissions_json)),
    toolPolicy: JSON.parse(String(row.tool_policy_json)),
    networkPolicy: JSON.parse(String(row.network_policy_json)),
    budget: JSON.parse(String(row.budget_json)),
    deadline: row.deadline == null ? null : String(row.deadline),
    resultSchemaRef: row.result_schema_ref == null ? null : String(row.result_schema_ref),
    status: String(row.status) as DelegationJob["status"],
    depth: Number(row.depth),
    idempotencyKey: String(row.idempotency_key),
    lease: row.lease_owner == null || row.lease_expires_at == null
      ? null
      : { owner: String(row.lease_owner), expiresAt: String(row.lease_expires_at) },
    attempt: Number(row.attempt),
    result: row.result_json == null ? null : JSON.parse(String(row.result_json)),
    verification: row.verification_json == null ? null : JSON.parse(String(row.verification_json)),
    failure: row.failure_json == null ? null : JSON.parse(String(row.failure_json)),
    cancelReason: row.cancel_reason == null ? null : String(row.cancel_reason),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToChannelDelivery(row: DbRow): ChannelDeliveryRecord {
  return {
    id: String(row.id),
    channel: String(row.channel),
    externalId: String(row.external_id),
    threadKey: String(row.thread_key),
    direction: String(row.direction) as ChannelDeliveryRecord["direction"],
    idempotencyKey: String(row.idempotency_key),
    generation: Number(row.generation),
    status: String(row.status) as ChannelDeliveryRecord["status"],
    payload: JSON.parse(String(row.payload_json)),
    attemptCount: Number(row.attempt_count),
    lastError: row.last_error == null ? null : String(row.last_error),
    lastAttemptAt: row.last_attempt_at == null ? null : String(row.last_attempt_at),
    processedAt: row.processed_at == null ? null : String(row.processed_at),
    effectId: row.effect_id == null ? null : String(row.effect_id),
    receipt: row.receipt_json == null ? null : JSON.parse(String(row.receipt_json)),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToChannelCursor(row: DbRow): ChannelCursor {
  return {
    channel: String(row.channel),
    threadKey: String(row.thread_key),
    generation: Number(row.generation),
    cursor: Number(row.cursor),
    updatedAt: String(row.updated_at)
  };
}

export function normalizeTaskPermissions(raw: unknown): TaskRecord["permissions"] {
  if (raw == null) return undefined;
  const parsed = JSON.parse(String(raw)) as NonNullable<TaskRecord["permissions"]>;
  const hasRoots = parsed.readRoots.length > 0 || parsed.writeRoots.length > 0;
  const hasFullAccessSnapshot = parsed.fullAccess === true
    || parsed.approvalMode === "full";
  // A profile or an explicit network/approval choice is a real permission
  // snapshot even when every root list is empty. Dropping it would silently
  // downgrade a danger task to the workspace default on reload.
  const hasPolicySnapshot = parsed.profile !== undefined
    || parsed.networkMode !== undefined
    || parsed.approvalMode !== undefined;
  if (!hasRoots && parsed.tools.length === 0 && !hasFullAccessSnapshot && !hasPolicySnapshot) return undefined;
  return parsed;
}

export function rowToApproval(row: DbRow): ApprovalRecord {
  return {
    id: String(row.id), taskId: String(row.task_id), runId: String(row.run_id),
    kind: String(row.kind), summary: String(row.summary),
    target: JSON.parse(String(row.target_json)), preview: JSON.parse(String(row.preview_json)),
    parameterHash: String(row.parameter_hash), status: String(row.status) as ApprovalRecord["status"],
    expiresAt: String(row.expires_at),
    decidedAt: row.decided_at == null ? null : String(row.decided_at),
    effectId: row.effect_id == null ? null : String(row.effect_id), createdAt: String(row.created_at),
    goalId: row.goal_id == null ? null : String(row.goal_id),
    actionDigest: row.action_digest == null ? null : String(row.action_digest),
    permissionMode: row.permission_mode == null ? null : String(row.permission_mode) as NonNullable<ApprovalRecord["permissionMode"]>,
    context: row.context == null ? "interactive" : String(row.context) as NonNullable<ApprovalRecord["context"]>,
    maxUses: row.max_uses == null ? 1 : Number(row.max_uses),
    usedCount: row.used_count == null ? 0 : Number(row.used_count),
    approvedBy: row.approved_by == null ? null : String(row.approved_by) as NonNullable<ApprovalRecord["approvedBy"]>,
    issuedAt: row.issued_at == null ? String(row.created_at) : String(row.issued_at),
    revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
    action: row.action_json == null ? null : JSON.parse(String(row.action_json)) as Record<string, unknown>,
    rejectionCount: row.rejection_count == null ? 0 : Number(row.rejection_count)
  };
}

export function rowToEffect(row: DbRow): EffectRecord {
  return {
    id: String(row.id), taskId: String(row.task_id), approvalId: String(row.approval_id),
    kind: String(row.kind), idempotencyKey: String(row.idempotency_key),
    status: String(row.status) as EffectRecord["status"],
    target: JSON.parse(String(row.target_json)),
    receipt: row.receipt_json == null ? null : JSON.parse(String(row.receipt_json)),
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    goalId: row.goal_id == null ? null : String(row.goal_id),
    effectType: row.effect_type == null ? String(row.kind) : String(row.effect_type),
    replayPolicy: row.replay_policy == null ? "never_replay" : String(row.replay_policy) as NonNullable<EffectRecord["replayPolicy"]>,
    actionDigest: row.action_digest == null ? null : String(row.action_digest),
    resolvedActionDigest: row.resolved_action_digest == null ? null : String(row.resolved_action_digest),
    attemptCount: row.attempt_count == null ? 0 : Number(row.attempt_count),
    maxAttempts: row.max_attempts == null ? 1 : Number(row.max_attempts),
    leaseOwner: row.lease_owner == null ? null : String(row.lease_owner),
    leaseExpiresAt: row.lease_expires_at == null ? null : String(row.lease_expires_at),
    availableAt: row.available_at == null ? String(row.created_at) : String(row.available_at),
    provider: row.provider == null ? null : String(row.provider),
    providerRef: row.provider_ref == null ? null : String(row.provider_ref),
    reconcileRef: row.reconcile_ref == null ? null : String(row.reconcile_ref),
    reconciledAt: row.reconciled_at == null ? null : String(row.reconciled_at),
    targetKey: row.target_key == null ? null : String(row.target_key),
    suspendReason: row.suspend_reason == null ? null : String(row.suspend_reason)
  };
}

export function rowToReconcileItem(row: DbRow): ReconcileItem {
  return {
    id: String(row.id),
    effectId: String(row.effect_id),
    taskId: String(row.task_id),
    goalId: row.goal_id == null ? null : String(row.goal_id),
    targetKey: row.target_key == null ? null : String(row.target_key),
    summary: String(row.summary),
    status: String(row.status) as ReconcileItem["status"],
    reason: String(row.reason),
    attempted: JSON.parse(String(row.attempted_json)),
    risk: String(row.risk) as ReconcileItem["risk"],
    suggestedActions: JSON.parse(String(row.suggested_actions_json)),
    provider: row.provider == null ? null : String(row.provider),
    checkCount: Number(row.check_count),
    resolutionNote: row.resolution_note == null ? null : String(row.resolution_note),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at)
  };
}

export function rowToArtifact(row: DbRow): ArtifactRecord {
  return {
    id: String(row.id), taskId: String(row.task_id), runId: String(row.run_id),
    relativePath: String(row.relative_path), absolutePath: String(row.absolute_path),
    mimeType: String(row.mime_type), sha256: String(row.sha256), bytes: Number(row.bytes),
    createdAt: String(row.created_at)
  };
}

export function rowToSource(row: DbRow): SourceConnection {
  return {
    id: String(row.id), kind: String(row.kind) as SourceConnection["kind"],
    provider: String(row.provider), displayName: String(row.display_name),
    account: row.account == null ? null : String(row.account),
    rootPath: row.root_path == null ? null : String(row.root_path),
    allowedHosts: JSON.parse(String(row.allowed_hosts_json)),
    status: String(row.status) as SourceConnection["status"], readOnly: true,
    itemCount: Number(row.item_count),
    lastReadAt: row.last_read_at == null ? null : String(row.last_read_at),
    lastError: row.last_error_json == null ? null : JSON.parse(String(row.last_error_json)),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  };
}

export function rowToSourceItem(row: DbRow): SourceItem {
  return {
    id: String(row.id), sourceId: String(row.source_id), itemKey: String(row.item_key),
    label: String(row.label), locator: String(row.locator),
    contentPath: row.content_path == null ? null : String(row.content_path),
    contentHash: row.content_hash == null ? null : String(row.content_hash),
    bytes: Number(row.bytes), title: row.title == null ? null : String(row.title),
    status: String(row.status) as SourceItem["status"],
    coverage: JSON.parse(String(row.coverage_json)),
    duplicateOf: row.duplicate_of == null ? null : String(row.duplicate_of),
    error: row.error_json == null ? null : JSON.parse(String(row.error_json)),
    fetchedAt: String(row.fetched_at)
  };
}

export function rowToDevice(row: DbRow): DeviceRecord {
  return {
    id: String(row.id),
    pairingRequestId: String(row.pairing_request_id),
    name: String(row.name),
    platform: String(row.platform) as DeviceRecord["platform"],
    version: String(row.version),
    status: String(row.status) as DeviceRecord["status"],
    tokenHash: String(row.token_hash),
    capabilities: JSON.parse(String(row.capabilities_json)),
    lastSeenAt: row.last_seen_at == null ? null : String(row.last_seen_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToPairingRequest(row: DbRow): DevicePairingRequest {
  return {
    id: String(row.id),
    code: String(row.code),
    secretHash: String(row.secret_hash),
    deviceTokenHash: String(row.device_token_hash),
    name: String(row.name),
    platform: String(row.platform) as DevicePairingRequest["platform"],
    version: String(row.version),
    requestedApps: JSON.parse(String(row.requested_apps_json)),
    requestedCapabilities: JSON.parse(String(row.requested_capabilities_json)),
    status: String(row.status) as DevicePairingRequest["status"],
    deviceId: row.device_id == null ? null : String(row.device_id),
    expiresAt: String(row.expires_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToDesktopSession(row: DbRow): DesktopSessionRecord {
  return {
    id: String(row.id), deviceId: String(row.device_id),
    status: String(row.status) as DesktopSessionRecord["status"],
    controlEpoch: Number(row.control_epoch),
    currentFrameId: row.current_frame_id == null ? null : String(row.current_frame_id),
    lastError: row.last_error == null ? null : String(row.last_error),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    terminatedAt: row.terminated_at == null ? null : String(row.terminated_at)
  };
}

export function rowToDesktopFrame(row: DbRow): DesktopFrameRecord {
  return {
    id: String(row.id), deviceId: String(row.device_id), sessionId: String(row.session_id),
    mimeType: String(row.mime_type) as DesktopFrameRecord["mimeType"],
    width: Number(row.width), height: Number(row.height), sha256: String(row.sha256),
    bytes: Number(row.bytes), storagePath: String(row.storage_path),
    activeApp: String(row.active_app), windowTitle: String(row.window_title),
    capturedAt: String(row.captured_at), expiresAt: String(row.expires_at)
  };
}

export function rowToDesktopCommand(row: DbRow): DesktopCommandRecord {
  return {
    id: String(row.id), deviceId: String(row.device_id), sessionId: String(row.session_id),
    kind: String(row.kind) as DesktopCommandRecord["kind"],
    status: String(row.status) as DesktopCommandRecord["status"],
    frameId: row.frame_id == null ? null : String(row.frame_id),
    controlEpoch: Number(row.control_epoch), payload: JSON.parse(String(row.payload_json)),
    result: row.result_json == null ? null : JSON.parse(String(row.result_json)),
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    completedAt: row.completed_at == null ? null : String(row.completed_at)
  };
}

export function durationMs(startedAt: unknown, endedAt: unknown): number | null {
  if (typeof startedAt !== "string" || typeof endedAt !== "string") return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

export function zeroCounts<K extends string>(keys: readonly K[]): Record<K, number> {
  const counts = {} as Record<K, number>;
  for (const key of keys) counts[key] = 0;
  return counts;
}

export function bump<K extends string>(counts: Record<K, number>, key: string, by: number): void {
  if (Object.hasOwn(counts, key)) counts[key as K] += by;
}

export function ensureColumn(db: DatabaseSync, table: string, column: string, type: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as DbRow[];
  if (columns.some((row) => String(row.name) === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}


export function rowToProactiveSettings(row: DbRow): ProactiveSettings {
  return {
    enabled: Number(row.enabled) === 1,
    mode: String(row.mode) as ProactiveSettings["mode"],
    dailyLimit: Number(row.daily_limit),
    quietStart: String(row.quiet_start),
    quietEnd: String(row.quiet_end),
    cooldownMinutes: Number(row.cooldown_minutes),
    aggregateWindowMinutes: Number(row.aggregate_window_minutes),
    pausedUntil: row.paused_until == null ? null : String(row.paused_until),
    triggers: JSON.parse(String(row.triggers_json)),
    updatedAt: String(row.updated_at)
  };
}

export function upsertProactiveSettings(db: DatabaseSync, settings: ProactiveSettings): void {
  db.prepare(
    `INSERT INTO proactive_settings (id, enabled, mode, daily_limit, quiet_start, quiet_end, cooldown_minutes, aggregate_window_minutes, paused_until, triggers_json, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled, mode=excluded.mode, daily_limit=excluded.daily_limit,
       quiet_start=excluded.quiet_start, quiet_end=excluded.quiet_end, cooldown_minutes=excluded.cooldown_minutes,
       aggregate_window_minutes=excluded.aggregate_window_minutes, paused_until=excluded.paused_until,
       triggers_json=excluded.triggers_json, updated_at=excluded.updated_at`
  ).run(
    settings.enabled ? 1 : 0, settings.mode, settings.dailyLimit, settings.quietStart, settings.quietEnd,
    settings.cooldownMinutes, settings.aggregateWindowMinutes, settings.pausedUntil,
    JSON.stringify(settings.triggers), settings.updatedAt
  );
}

export function rowToSuggestion(row: DbRow): ProactiveSuggestion {
  return {
    id: String(row.id),
    triggerKind: String(row.trigger_kind) as ProactiveSuggestion["triggerKind"],
    dedupeKey: String(row.dedupe_key),
    title: String(row.title),
    whyNow: String(row.why_now),
    suggestedAction: String(row.suggested_action),
    expectedImpact: String(row.expected_impact),
    estimatedCost: String(row.estimated_cost),
    riskLevel: String(row.risk_level) as ProactiveSuggestion["riskLevel"],
    requiresApproval: Number(row.requires_approval) === 1,
    autonomy: String(row.autonomy) as ProactiveSuggestion["autonomy"],
    status: String(row.status) as ProactiveSuggestion["status"],
    priority: Number(row.priority),
    source: JSON.parse(String(row.source_json)),
    evidence: JSON.parse(String(row.evidence_json)),
    occurrenceCount: Number(row.occurrence_count),
    firstSeenAt: String(row.first_seen_at),
    lastSeenAt: String(row.last_seen_at),
    notifiedAt: row.notified_at == null ? null : String(row.notified_at),
    snoozeUntil: row.snooze_until == null ? null : String(row.snooze_until),
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
    taskId: row.task_id == null ? null : String(row.task_id),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function upsertSuggestion(db: DatabaseSync, suggestion: ProactiveSuggestion): void {
  db.prepare(
    `INSERT INTO suggestions (id, trigger_kind, dedupe_key, title, why_now, suggested_action, expected_impact,
       estimated_cost, risk_level, requires_approval, autonomy, status, priority, source_json, evidence_json,
       occurrence_count, first_seen_at, last_seen_at, notified_at, snooze_until, expires_at, task_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET trigger_kind=excluded.trigger_kind, dedupe_key=excluded.dedupe_key,
       title=excluded.title, why_now=excluded.why_now, suggested_action=excluded.suggested_action,
       expected_impact=excluded.expected_impact, estimated_cost=excluded.estimated_cost, risk_level=excluded.risk_level,
       requires_approval=excluded.requires_approval, autonomy=excluded.autonomy, status=excluded.status,
       priority=excluded.priority, source_json=excluded.source_json, evidence_json=excluded.evidence_json,
       occurrence_count=excluded.occurrence_count, first_seen_at=excluded.first_seen_at, last_seen_at=excluded.last_seen_at,
       notified_at=excluded.notified_at, snooze_until=excluded.snooze_until, expires_at=excluded.expires_at,
       task_id=excluded.task_id, updated_at=excluded.updated_at`
  ).run(
    suggestion.id, suggestion.triggerKind, suggestion.dedupeKey, suggestion.title, suggestion.whyNow,
    suggestion.suggestedAction, suggestion.expectedImpact, suggestion.estimatedCost, suggestion.riskLevel,
    suggestion.requiresApproval ? 1 : 0, suggestion.autonomy, suggestion.status, suggestion.priority,
    JSON.stringify(suggestion.source), JSON.stringify(suggestion.evidence), suggestion.occurrenceCount,
    suggestion.firstSeenAt, suggestion.lastSeenAt, suggestion.notifiedAt, suggestion.snoozeUntil,
    suggestion.expiresAt, suggestion.taskId, suggestion.createdAt, suggestion.updatedAt
  );
}

export function insertSuggestionEventRow(db: DatabaseSync, payload: Record<string, unknown>): void {
  db.prepare(
    "INSERT INTO suggestion_events (id, suggestion_id, action, payload_json, created_at) VALUES (?, ?, ?, ?, ?)"
  ).run(
    String(payload.id), String(payload.suggestionId), String(payload.action),
    JSON.stringify(payload), String(payload.createdAt)
  );
}

export function rowToMemorySettings(row: DbRow): MemorySettings {
  return {
    autoCapture: String(row.auto_capture) as MemorySettings["autoCapture"],
    maxItems: Number(row.max_items),
    maxChars: Number(row.max_chars),
    allowSensitive: Number(row.allow_sensitive) === 1,
    preferenceCapture: (String(row.preference_capture ?? "review") === "off" ? "off" : "review") as "off" | "review",
    alwaysOnMaxItems: Number(row.always_on_max_items ?? 3),
    alwaysOnMaxChars: Number(row.always_on_max_chars ?? 1200),
    chatMaxItems: Number(row.chat_max_items ?? 4),
    taskMaxItems: Number(row.task_max_items ?? 6),
    feedbackEnabled: Number(row.feedback_enabled ?? 1) === 1,
    methodAutoLearn: Number(row.method_auto_learn ?? 0) === 1,
    updatedAt: String(row.updated_at)
  };
}

export function upsertMemorySettings(db: DatabaseSync, settings: MemorySettings): void {
  db.prepare(
    "INSERT INTO memory_settings (id, auto_capture, max_items, max_chars, allow_sensitive, preference_capture, always_on_max_items, always_on_max_chars, chat_max_items, task_max_items, feedback_enabled, method_auto_learn, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET auto_capture=excluded.auto_capture, max_items=excluded.max_items, max_chars=excluded.max_chars, allow_sensitive=excluded.allow_sensitive, preference_capture=excluded.preference_capture, always_on_max_items=excluded.always_on_max_items, always_on_max_chars=excluded.always_on_max_chars, chat_max_items=excluded.chat_max_items, task_max_items=excluded.task_max_items, feedback_enabled=excluded.feedback_enabled, method_auto_learn=excluded.method_auto_learn, updated_at=excluded.updated_at"
  ).run(
    settings.autoCapture, settings.maxItems, settings.maxChars, settings.allowSensitive ? 1 : 0,
    settings.preferenceCapture ?? "review",
    settings.alwaysOnMaxItems ?? 3,
    settings.alwaysOnMaxChars ?? 1200,
    settings.chatMaxItems ?? 4,
    settings.taskMaxItems ?? 6,
    settings.feedbackEnabled === false ? 0 : 1,
    settings.methodAutoLearn === true ? 1 : 0,
    settings.updatedAt
  );
}

export function rowToMemory(row: DbRow): MemoryRecord {
  const content = String(row.content);
  const source = JSON.parse(String(row.source_json)) as MemoryRecord["source"];
  return {
    id: String(row.id),
    kind: String(row.kind) as MemoryRecord["kind"],
    status: String(row.status) as MemoryRecord["status"],
    content,
    subjectKey: String(row.subject_key),
    scope: String(row.scope),
    tags: JSON.parse(String(row.tags_json)),
    source,
    confidence: String(row.confidence) as MemoryRecord["confidence"],
    sensitivity: String(row.sensitivity) as MemoryRecord["sensitivity"],
    tier: String(row.tier ?? "episodic") as MemoryRecord["tier"],
    originClass: String(row.origin_class ?? "agent") as MemoryRecord["originClass"],
    sourceKind: String(row.source_kind ?? source.type),
    sourceRef: String(row.source_ref ?? source.id ?? source.label),
    sessionId: row.session_id == null ? null : String(row.session_id),
    trust: String(row.trust ?? "medium") as MemoryRecord["trust"],
    taint: String(row.taint ?? "clean") as MemoryRecord["taint"],
    importance: Number(row.importance ?? 0.5),
    retention: String(row.retention ?? "30d") as MemoryRecord["retention"],
    supersessionKey: row.supersession_key == null ? null : String(row.supersession_key),
    contentHash: String(row.content_hash ?? "") || memoryContentHash(content),
    lastVerifiedAt: row.last_verified_at == null ? null : String(row.last_verified_at),
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
    allowRecall: Number(row.allow_recall) === 1,
    version: Number(row.version),
    supersedesId: row.supersedes_id == null ? null : String(row.supersedes_id),
    derivedFromId: row.derived_from_id == null ? null : String(row.derived_from_id),
    validUntil: row.valid_until == null ? null : String(row.valid_until),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    lastRecalledAt: row.last_recalled_at == null ? null : String(row.last_recalled_at),
    recallCount: Number(row.recall_count),
    filePath: row.file_path == null ? null : String(row.file_path),
    feedbackScore: Number(row.feedback_score ?? 0),
    feedbackAt: row.feedback_at == null ? null : String(row.feedback_at)
  };
}

export function upsertMemory(db: DatabaseSync, memory: MemoryRecord): void {
  db.prepare(
    `INSERT INTO memories (id, kind, status, content, subject_key, scope, tags_json, source_json, confidence, sensitivity, allow_recall, version, supersedes_id, derived_from_id, valid_until, created_at, updated_at, last_recalled_at, recall_count, tier, origin_class, source_kind, source_ref, session_id, trust, taint, importance, retention, supersession_key, content_hash, last_verified_at, expires_at, file_path, feedback_score, feedback_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, status=excluded.status, content=excluded.content,
       subject_key=excluded.subject_key, scope=excluded.scope, tags_json=excluded.tags_json, source_json=excluded.source_json,
       confidence=excluded.confidence, sensitivity=excluded.sensitivity, allow_recall=excluded.allow_recall,
       version=excluded.version, supersedes_id=excluded.supersedes_id, derived_from_id=excluded.derived_from_id,
       valid_until=excluded.valid_until, updated_at=excluded.updated_at, last_recalled_at=excluded.last_recalled_at,
       recall_count=excluded.recall_count, tier=excluded.tier, origin_class=excluded.origin_class,
       source_kind=excluded.source_kind, source_ref=excluded.source_ref, session_id=excluded.session_id,
       trust=excluded.trust, taint=excluded.taint, importance=excluded.importance, retention=excluded.retention,
       supersession_key=excluded.supersession_key, content_hash=excluded.content_hash,
       last_verified_at=excluded.last_verified_at, expires_at=excluded.expires_at, file_path=excluded.file_path,
       feedback_score=excluded.feedback_score, feedback_at=excluded.feedback_at`
  ).run(
    memory.id, memory.kind, memory.status, memory.content, memory.subjectKey, memory.scope,
    JSON.stringify(memory.tags), JSON.stringify(memory.source), memory.confidence, memory.sensitivity,
    memory.allowRecall ? 1 : 0, memory.version, memory.supersedesId, memory.derivedFromId,
    memory.validUntil, memory.createdAt, memory.updatedAt, memory.lastRecalledAt, memory.recallCount,
    memory.tier, memory.originClass, memory.sourceKind, memory.sourceRef, memory.sessionId,
    memory.trust, memory.taint, memory.importance, memory.retention, memory.supersessionKey,
    memory.contentHash, memory.lastVerifiedAt, memory.expiresAt, memory.filePath ?? null,
    memory.feedbackScore ?? 0, memory.feedbackAt ?? null
  );
}

export function rowToMemoryVersion(row: DbRow): MemoryVersion {
  const content = String(row.content);
  const source = JSON.parse(String(row.source_json)) as MemoryVersion["source"];
  return {
    id: String(row.id),
    memoryId: String(row.memory_id),
    version: Number(row.version),
    content,
    status: String(row.status) as MemoryVersion["status"],
    source,
    confidence: String(row.confidence) as MemoryVersion["confidence"],
    sensitivity: String(row.sensitivity) as MemoryVersion["sensitivity"],
    tier: String(row.tier ?? "episodic") as MemoryVersion["tier"],
    originClass: String(row.origin_class ?? "agent") as MemoryVersion["originClass"],
    sourceKind: String(row.source_kind ?? source.type),
    sourceRef: String(row.source_ref ?? source.id ?? source.label),
    sessionId: row.session_id == null ? null : String(row.session_id),
    trust: String(row.trust ?? "medium") as MemoryVersion["trust"],
    taint: String(row.taint ?? "clean") as MemoryVersion["taint"],
    importance: Number(row.importance ?? 0.5),
    retention: String(row.retention ?? "30d") as MemoryVersion["retention"],
    supersessionKey: row.supersession_key == null ? null : String(row.supersession_key),
    contentHash: String(row.content_hash ?? "") || memoryContentHash(content),
    lastVerifiedAt: row.last_verified_at == null ? null : String(row.last_verified_at),
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
    allowRecall: Number(row.allow_recall) === 1,
    scope: String(row.scope),
    tags: JSON.parse(String(row.tags_json)),
    reason: String(row.reason),
    createdAt: String(row.created_at)
  };
}

export function insertMemoryVersionRow(db: DatabaseSync, version: MemoryVersion): void {
  db.prepare(
    "INSERT INTO memory_versions (id, memory_id, version, content, status, source_json, confidence, sensitivity, allow_recall, scope, tags_json, reason, created_at, tier, origin_class, source_kind, source_ref, session_id, trust, taint, importance, retention, supersession_key, content_hash, last_verified_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    version.id, version.memoryId, version.version, version.content, version.status,
    JSON.stringify(version.source), version.confidence, version.sensitivity, version.allowRecall ? 1 : 0,
    version.scope, JSON.stringify(version.tags), version.reason, version.createdAt,
    version.tier, version.originClass, version.sourceKind, version.sourceRef, version.sessionId,
    version.trust, version.taint, version.importance, version.retention, version.supersessionKey,
    version.contentHash, version.lastVerifiedAt, version.expiresAt
  );
}

export function memoryContentHash(content: string): string {
  return "sha256:" + createHash("sha256").update(content).digest("hex");
}

export function rowToMemoryConflict(row: DbRow): MemoryConflict {
  return {
    id: String(row.id),
    subjectKey: String(row.subject_key),
    memoryIds: JSON.parse(String(row.memory_ids_json)),
    status: String(row.status) as MemoryConflict["status"],
    resolution: row.resolution == null ? null : String(row.resolution) as MemoryConflict["resolution"],
    note: String(row.note),
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at)
  };
}

export function upsertMemoryConflict(db: DatabaseSync, conflict: MemoryConflict): void {
  db.prepare(
    "INSERT INTO memory_conflicts (id, subject_key, memory_ids_json, status, resolution, note, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET subject_key=excluded.subject_key, memory_ids_json=excluded.memory_ids_json, status=excluded.status, resolution=excluded.resolution, note=excluded.note, resolved_at=excluded.resolved_at"
  ).run(conflict.id, conflict.subjectKey, JSON.stringify(conflict.memoryIds), conflict.status, conflict.resolution, conflict.note, conflict.createdAt, conflict.resolvedAt);
}

export function rowToMemoryRecall(row: DbRow): MemoryRecall {
  return {
    id: String(row.id),
    memoryId: String(row.memory_id),
    taskId: String(row.task_id),
    runId: row.run_id == null ? null : String(row.run_id),
    lane: String(row.lane ?? "on_demand") as MemoryRecall["lane"],
    reason: String(row.reason),
    score: Number(row.score),
    createdAt: String(row.created_at)
  };
}

export function insertMemoryRecallRow(db: DatabaseSync, recall: MemoryRecall): void {
  db.prepare(
    "INSERT INTO memory_recalls (id, memory_id, task_id, run_id, lane, reason, score, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(recall.id, recall.memoryId, recall.taskId, recall.runId, recall.lane, recall.reason, recall.score, recall.createdAt);
}

export function rowToMemoryForgetReceipt(row: DbRow): MemoryForgetReceipt {
  return {
    id: String(row.id),
    memoryId: String(row.memory_id),
    affectedMemoryIds: JSON.parse(String(row.affected_memory_ids_json)),
    reason: String(row.reason),
    redactedVersions: Number(row.redacted_versions),
    redactedEvents: Number(row.redacted_events),
    targets: JSON.parse(String(row.targets_json)),
    createdAt: String(row.created_at)
  };
}

export function insertMemoryForgetReceiptRow(db: DatabaseSync, receipt: MemoryForgetReceipt): void {
  db.prepare(
    "INSERT INTO memory_forget_receipts (id, memory_id, affected_memory_ids_json, reason, redacted_versions, redacted_events, targets_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    receipt.id, receipt.memoryId, JSON.stringify(receipt.affectedMemoryIds), receipt.reason,
    receipt.redactedVersions, receipt.redactedEvents, JSON.stringify(receipt.targets), receipt.createdAt
  );
}

export function rowToMemoryForgetTombstone(row: DbRow): MemoryForgetTombstone {
  return {
    id: String(row.id),
    memoryId: String(row.memory_id),
    contentHash: String(row.content_hash),
    subjectKey: String(row.subject_key),
    sourceKind: String(row.source_kind),
    sourceRef: String(row.source_ref),
    reason: String(row.reason),
    createdAt: String(row.created_at)
  };
}

export function insertMemoryForgetTombstoneRow(db: DatabaseSync, tombstone: MemoryForgetTombstone): void {
  db.prepare(
    "INSERT OR IGNORE INTO memory_forget_tombstones (id, memory_id, content_hash, subject_key, source_kind, source_ref, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    tombstone.id, tombstone.memoryId, tombstone.contentHash, tombstone.subjectKey,
    tombstone.sourceKind, tombstone.sourceRef, tombstone.reason, tombstone.createdAt
  );
}

export function rowToMemoryConsolidationRun(row: DbRow): MemoryConsolidationRun {
  return {
    id: String(row.id),
    status: String(row.status) as MemoryConsolidationRun["status"],
    dryRun: Number(row.dry_run) === 1,
    scope: row.scope == null ? null : String(row.scope),
    groups: JSON.parse(String(row.groups_json)),
    sources: JSON.parse(String(row.sources_json)),
    appliedMemoryIds: JSON.parse(String(row.applied_memory_ids_json)),
    skipped: JSON.parse(String(row.skipped_json)),
    error: row.error == null ? null : String(row.error),
    report: String(row.report),
    startedAt: String(row.started_at),
    completedAt: row.completed_at == null ? null : String(row.completed_at)
  };
}

export function upsertMemoryConsolidationRun(db: DatabaseSync, run: MemoryConsolidationRun): void {
  db.prepare(
    `INSERT INTO memory_consolidation_runs (id, status, dry_run, scope, groups_json, sources_json, applied_memory_ids_json, skipped_json, error, report, started_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, dry_run=excluded.dry_run, scope=excluded.scope,
       groups_json=excluded.groups_json, sources_json=excluded.sources_json,
       applied_memory_ids_json=excluded.applied_memory_ids_json, skipped_json=excluded.skipped_json,
       error=excluded.error, report=excluded.report, completed_at=excluded.completed_at`
  ).run(
    run.id, run.status, run.dryRun ? 1 : 0, run.scope, JSON.stringify(run.groups),
    JSON.stringify(run.sources), JSON.stringify(run.appliedMemoryIds), JSON.stringify(run.skipped),
    run.error, run.report, run.startedAt, run.completedAt
  );
}

export function payloadReferencesMemory(value: unknown, memoryId: string): boolean {
  if (Array.isArray(value)) return value.some((item) => payloadReferencesMemory(item, memoryId));
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (record.id === memoryId || record.memoryId === memoryId) return true;
  if (Array.isArray(record.memoryIds) && record.memoryIds.includes(memoryId)) return true;
  return Object.values(record).some((item) => payloadReferencesMemory(item, memoryId));
}

export function scrubMemoryEventPayload(
  type: string,
  value: unknown,
  memoryId: string,
  tombstone: { content: string; subjectKey: string; scope: string }
): unknown {
  if (Array.isArray(value)) return value.map((item) => scrubMemoryEventPayload(type, item, memoryId, tombstone));
  if (!value || typeof value !== "object") return value;
  const next = { ...(value as Record<string, unknown>) };
  if (next.id === memoryId || next.memoryId === memoryId) {
    if ("content" in next) next.content = tombstone.content;
    if ("subjectKey" in next) next.subjectKey = tombstone.subjectKey;
    if ("scope" in next) next.scope = tombstone.scope;
    if ("tags" in next) next.tags = [];
    if ("allowRecall" in next) next.allowRecall = false;
    if ("validUntil" in next) next.validUntil = null;
    if ("source" in next) {
      const source = next.source && typeof next.source === "object" ? next.source as Record<string, unknown> : {};
      next.source = { type: typeof source.type === "string" ? source.type : "system", id: null, label: "[已遗忘]", excerpt: null };
    }
    if (type === "memory.recalled" && "reason" in next) next.reason = "[记忆已遗忘]";
  }
  if (Array.isArray(next.memoryIds) && next.memoryIds.includes(memoryId)) {
    if ("subjectKey" in next) next.subjectKey = tombstone.subjectKey;
    if ("note" in next) next.note = "包含已遗忘记忆，正文已脱敏。";
  }
  if (Array.isArray(next.sourceMemoryIds) && next.sourceMemoryIds.includes(memoryId)) {
    if ("proposedContent" in next) next.proposedContent = "[包含已遗忘记忆，正文已脱敏]";
    if ("conflicts" in next) next.conflicts = ["[包含已遗忘记忆]"];
    if ("report" in next) next.report = "[包含已遗忘记忆，报告已脱敏]";
  }
  for (const [key, item] of Object.entries(next)) {
    next[key] = scrubMemoryEventPayload(type, item, memoryId, tombstone);
  }
  return next;
}

export function rowToMethodCandidate(row: DbRow): MethodCandidate {
  return {
    id: String(row.id),
    name: String(row.name),
    summary: String(row.summary),
    applicability: String(row.applicability),
    steps: JSON.parse(String(row.steps_json)),
    sourceTaskIds: JSON.parse(String(row.source_task_ids_json)),
    templateId: row.template_id == null ? null : String(row.template_id),
    status: String(row.status) as MethodCandidate["status"],
    version: Number(row.version),
    generation: row.generation == null ? null : Number(row.generation),
    fingerprint: row.fingerprint == null ? null : String(row.fingerprint),
    previousVersionId: row.previous_version_id == null ? null : String(row.previous_version_id),
    allowedCapabilities: JSON.parse(String(row.allowed_capabilities_json)),
    guardrails: JSON.parse(String(row.guardrails_json)),
    baseline: JSON.parse(String(row.baseline_json)),
    trial: JSON.parse(String(row.trial_json)),
    evaluationVerdict: row.evaluation_verdict == null ? null : String(row.evaluation_verdict) as MethodCandidate["evaluationVerdict"],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    adoptedAt: row.adopted_at == null ? null : String(row.adopted_at),
    retiredAt: row.retired_at == null ? null : String(row.retired_at)
  };
}

export function upsertMethodCandidate(db: DatabaseSync, method: MethodCandidate): void {
  db.prepare(
    "INSERT INTO method_candidates (id, name, summary, applicability, steps_json, source_task_ids_json, template_id, status, version, generation, fingerprint, previous_version_id, allowed_capabilities_json, guardrails_json, baseline_json, trial_json, evaluation_verdict, created_at, updated_at, adopted_at, retired_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, summary=excluded.summary, applicability=excluded.applicability, steps_json=excluded.steps_json, source_task_ids_json=excluded.source_task_ids_json, template_id=excluded.template_id, status=excluded.status, version=excluded.version, generation=excluded.generation, fingerprint=excluded.fingerprint, previous_version_id=excluded.previous_version_id, allowed_capabilities_json=excluded.allowed_capabilities_json, guardrails_json=excluded.guardrails_json, baseline_json=excluded.baseline_json, trial_json=excluded.trial_json, evaluation_verdict=excluded.evaluation_verdict, updated_at=excluded.updated_at, adopted_at=excluded.adopted_at, retired_at=excluded.retired_at"
  ).run(
    method.id, method.name, method.summary, method.applicability, JSON.stringify(method.steps), JSON.stringify(method.sourceTaskIds),
    method.templateId, method.status, method.version, method.generation ?? null, method.fingerprint ?? null, method.previousVersionId, JSON.stringify(method.allowedCapabilities),
    JSON.stringify(method.guardrails), JSON.stringify(method.baseline), JSON.stringify(method.trial), method.evaluationVerdict,
    method.createdAt, method.updatedAt, method.adoptedAt, method.retiredAt
  );
}

export function rowToMethodEvaluation(row: DbRow): MethodEvaluation {
  return {
    id: String(row.id),
    methodId: String(row.method_id),
    methodVersion: Number(row.method_version),
    baselineTaskIds: JSON.parse(String(row.baseline_task_ids_json)),
    trialTaskIds: JSON.parse(String(row.trial_task_ids_json)),
    baseline: JSON.parse(String(row.baseline_json)),
    trial: JSON.parse(String(row.trial_json)),
    verdict: String(row.verdict) as MethodEvaluation["verdict"],
    notes: String(row.notes),
    createdAt: String(row.created_at)
  };
}

export function insertMethodEvaluationRow(db: DatabaseSync, evaluation: MethodEvaluation): void {
  db.prepare(
    "INSERT INTO method_evaluations (id, method_id, method_version, baseline_task_ids_json, trial_task_ids_json, baseline_json, trial_json, verdict, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    evaluation.id, evaluation.methodId, evaluation.methodVersion, JSON.stringify(evaluation.baselineTaskIds),
    JSON.stringify(evaluation.trialTaskIds), JSON.stringify(evaluation.baseline), JSON.stringify(evaluation.trial),
    evaluation.verdict, evaluation.notes, evaluation.createdAt
  );
}

export function rowToMethodTrial(row: DbRow): MethodTrial {
  return {
    id: String(row.id),
    methodId: String(row.method_id),
    methodVersion: Number(row.method_version),
    taskId: String(row.task_id),
    createdAt: String(row.created_at)
  };
}

export function insertMethodTrialRow(db: DatabaseSync, trial: MethodTrial): void {
  db.prepare(
    "INSERT INTO method_trials (id, method_id, method_version, task_id, created_at) VALUES (?, ?, ?, ?, ?)"
  ).run(trial.id, trial.methodId, trial.methodVersion, trial.taskId, trial.createdAt);
}

export function rowToMethodApplication(row: DbRow): MethodApplication {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    runId: String(row.run_id),
    methodId: String(row.method_id),
    methodVersion: Number(row.method_version),
    selection: String(row.selection) as MethodApplication["selection"],
    promptSha256: String(row.prompt_sha256),
    createdAt: String(row.created_at)
  };
}

export function rowToLocalProject(row: DbRow): LocalProject {
  return {
    id: String(row.id),
    name: String(row.name),
    path: String(row.path),
    defaultBranch: String(row.default_branch),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToMcpServer(row: DbRow): McpServerRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    transport: row.transport === "streamable-http" ? "streamable-http" : "stdio",
    command: String(row.command),
    args: stringArray(row.args_json),
    url: row.url == null ? null : String(row.url),
    envKeys: stringArray(row.env_keys_json),
    headerKeys: stringArray(row.header_keys_json),
    authMode: row.auth_mode === "headers" ? "headers" : "none",
    registryServerId: row.registry_server_id == null ? null : String(row.registry_server_id),
    registryName: row.registry_name == null ? null : String(row.registry_name),
    packageName: row.package_name == null ? null : String(row.package_name),
    packageVersion: row.package_version == null ? null : String(row.package_version),
    runtime: row.runtime == null ? null : String(row.runtime),
    manifest: jsonObject(row.manifest_json),
    enabled: Number(row.enabled) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    status: mcpStatus(row.status),
    tools: toolDescriptors(row.tools_json),
    error: row.error == null ? null : String(row.error),
    lastProbeAt: row.last_probe_at == null ? null : String(row.last_probe_at),
    envCipher: row.env_cipher == null ? null : String(row.env_cipher),
    headersCipher: row.headers_cipher == null ? null : String(row.headers_cipher)
  };
}

export function jsonObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value ?? "{}")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

export function stringArray(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? "[]")) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export function toolDescriptors(value: unknown): McpToolDescriptor[] {
  try {
    const parsed = JSON.parse(String(value ?? "[]")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is McpToolDescriptor => {
      if (!entry || typeof entry !== "object") return false;
      const record = entry as Record<string, unknown>;
      return typeof record.name === "string"
        && typeof record.description === "string"
        && Boolean(record.inputSchema && typeof record.inputSchema === "object");
    });
  } catch {
    return [];
  }
}

