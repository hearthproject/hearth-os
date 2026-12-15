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
export function upsertTask(db: DatabaseSync, task: TaskRecord): void {
  db.prepare(
    `INSERT INTO tasks (id, external_ref, request_hash, template_id, title, goal, status, created_at, updated_at, deadline, inputs_json, network_hosts_json, output_dir, current_run_id, next_action, error_json, result_summary, waiting_kind, conversation_id, executor_id, generation_id, capability_mode, task_kind, expected_outputs_json, verification_json, permissions_json, pending_input, method_id, method_version, project_id, pinned_at, archived_at, goal_id, budget_override_json, harness_variant_id, deleted_at, trash_batch_id, execution_mode, mode, plan_id, mcp_server_ids_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       external_ref=excluded.external_ref, request_hash=excluded.request_hash,
       template_id=excluded.template_id, title=excluded.title, goal=excluded.goal, status=excluded.status,
       updated_at=excluded.updated_at, deadline=excluded.deadline, inputs_json=excluded.inputs_json,
       network_hosts_json=excluded.network_hosts_json, output_dir=excluded.output_dir,
       current_run_id=excluded.current_run_id, next_action=excluded.next_action, error_json=excluded.error_json,
       result_summary=excluded.result_summary, waiting_kind=excluded.waiting_kind,
       conversation_id=excluded.conversation_id,
       executor_id=excluded.executor_id, generation_id=excluded.generation_id, capability_mode=excluded.capability_mode, task_kind=excluded.task_kind,
       expected_outputs_json=excluded.expected_outputs_json, verification_json=excluded.verification_json, permissions_json=excluded.permissions_json,
       pending_input=excluded.pending_input, method_id=excluded.method_id, method_version=excluded.method_version,
       project_id=excluded.project_id,
        pinned_at=excluded.pinned_at, archived_at=excluded.archived_at, goal_id=excluded.goal_id,
        budget_override_json=excluded.budget_override_json, harness_variant_id=excluded.harness_variant_id, deleted_at=excluded.deleted_at,
        trash_batch_id=excluded.trash_batch_id, execution_mode=excluded.execution_mode,
        mode=excluded.mode, plan_id=excluded.plan_id, mcp_server_ids_json=excluded.mcp_server_ids_json`
  ).run(
    task.id, task.externalRef ?? null, task.requestHash ?? null,
    task.templateId, task.title, task.goal, task.status, task.createdAt, task.updatedAt,
    task.deadline, JSON.stringify(task.inputs), JSON.stringify(task.networkHosts), task.outputDir,
    task.currentRunId, task.nextAction, task.error ? JSON.stringify(task.error) : null,
    task.resultSummary ?? null, task.waitingKind ?? null, task.conversationId ?? null,
    task.executorId ?? "codex", task.generationId ?? null, task.capabilityMode ?? "standard", task.taskKind ?? "general",
    JSON.stringify(task.expectedOutputs ?? []),
    task.verification ? JSON.stringify(task.verification) : null,
    task.permissions ? JSON.stringify(task.permissions) : null,
    task.pendingInput ?? null,
    task.methodId ?? null, task.methodVersion ?? null, task.projectId ?? null,
    task.pinnedAt ?? null, task.archivedAt ?? null, task.goalId ?? null,
    task.budgetOverride ? JSON.stringify(task.budgetOverride) : null,
    task.harnessVariantId ?? null,
    task.deletedAt ?? null, task.trashBatchId ?? null, task.executionMode ?? null,
    task.mode ?? "build", task.planId ?? null, JSON.stringify(task.mcpServerIds ?? [])
  );
}

export function upsertGoal(db: DatabaseSync, goal: GoalContract): void {
  db.prepare(
    `INSERT INTO goals (id, title, objective, original_objective, constraints_json, forbidden_actions_json, authority_sources_json, success_criteria_json, evidence_requirements_json, budget_json, deadline, stop_conditions_json, review_policy, current_state, next_handoff, created_at, updated_at,
      project_id, conversation_id, task_id, armed, round_count, max_rounds, no_progress_count, last_progress_digest, next_wake_at, stop_reason, revision, contract_revision, execution_revision, amendments_json, execution_json, pause_reference_json, commands_approved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title=excluded.title, objective=excluded.objective, original_objective=excluded.original_objective,
       constraints_json=excluded.constraints_json,
       forbidden_actions_json=excluded.forbidden_actions_json, authority_sources_json=excluded.authority_sources_json,
       success_criteria_json=excluded.success_criteria_json, evidence_requirements_json=excluded.evidence_requirements_json,
       budget_json=excluded.budget_json, deadline=excluded.deadline, stop_conditions_json=excluded.stop_conditions_json,
       review_policy=excluded.review_policy, current_state=excluded.current_state, next_handoff=excluded.next_handoff,
       updated_at=excluded.updated_at, project_id=excluded.project_id, conversation_id=excluded.conversation_id,
       task_id=excluded.task_id, armed=excluded.armed, round_count=excluded.round_count, max_rounds=excluded.max_rounds,
       no_progress_count=excluded.no_progress_count, last_progress_digest=excluded.last_progress_digest,
       next_wake_at=excluded.next_wake_at, stop_reason=excluded.stop_reason, revision=excluded.revision,
       contract_revision=excluded.contract_revision, execution_revision=excluded.execution_revision,
       amendments_json=excluded.amendments_json,
       execution_json=excluded.execution_json, pause_reference_json=excluded.pause_reference_json,
       commands_approved_at=excluded.commands_approved_at`
  ).run(
    goal.goalId, goal.title, goal.objective, goal.originalObjective ?? goal.objective, JSON.stringify(goal.constraints),
    JSON.stringify(goal.forbiddenActions), JSON.stringify(goal.authoritySources),
    JSON.stringify(goal.successCriteria), JSON.stringify(goal.evidenceRequirements),
    JSON.stringify(goal.budget), goal.deadline ?? null, JSON.stringify(goal.stopConditions),
    goal.reviewPolicy, goal.currentState, goal.nextHandoff ?? null, goal.createdAt, goal.updatedAt,
    goal.projectId ?? null, goal.conversationId ?? null, goal.taskId ?? null,
    goal.armed ? 1 : 0, goal.roundCount ?? 0, goal.maxRounds ?? 24,
    goal.noProgressCount ?? 0, goal.lastProgressDigest ?? null, goal.nextWakeAt ?? null,
    goal.stopReason ?? null, goal.revision ?? 0,
    goal.contractRevision ?? 0, goal.executionRevision ?? 0, JSON.stringify(goal.amendments ?? []),
    goal.execution ? JSON.stringify(goal.execution) : null,
    goal.pauseReference ? JSON.stringify(goal.pauseReference) : null,
    goal.commandsApprovedAt ?? null
  );
}

export function upsertPlanRow(db: DatabaseSync, plan: PlanRecord): void {
  db.prepare(
    `INSERT INTO plans (id, conversation_id, project_id, title, objective, stage, planning_task_id, execution_task_id, planning_executor_id, plan_markdown, plan_path, plan_sha256, planning_attempt, planning_run_id, revision, execution_json, created_at, updated_at, approved_at, completed_at, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       conversation_id=excluded.conversation_id, project_id=excluded.project_id,
       title=excluded.title, objective=excluded.objective, stage=excluded.stage,
       planning_task_id=excluded.planning_task_id, execution_task_id=excluded.execution_task_id,
       planning_executor_id=excluded.planning_executor_id,
       plan_markdown=excluded.plan_markdown, plan_path=excluded.plan_path,
       plan_sha256=excluded.plan_sha256, planning_attempt=excluded.planning_attempt,
       planning_run_id=excluded.planning_run_id,
       revision=excluded.revision, updated_at=excluded.updated_at,
       execution_json=excluded.execution_json,
       approved_at=excluded.approved_at, completed_at=excluded.completed_at, error=excluded.error`
  ).run(
    plan.id, plan.conversationId, plan.projectId ?? null, plan.title, plan.objective, plan.stage,
    plan.planningTaskId ?? null, plan.executionTaskId ?? null, plan.planningExecutorId ?? null,
    plan.planMarkdown ?? null, plan.planPath ?? null, plan.planSha256 ?? null,
    plan.planningAttempt ?? 0, plan.planningRunId ?? null, plan.revision ?? 0,
    plan.execution ? JSON.stringify(plan.execution) : null,
    plan.createdAt, plan.updatedAt, plan.approvedAt ?? null, plan.completedAt ?? null, plan.error ?? null
  );
}

export function upsertGoalRoundRow(db: DatabaseSync, round: GoalRoundRecord): void {
  db.prepare(
    `INSERT INTO goal_rounds (id, goal_id, task_id, round_index, run_ids_json, status, started_at, ended_at, summary, intent_json, artifact_refs_json, evidence_refs_json, usage_json, progress_digest, verifier_json, workspace_root, out_dir, execution_fence_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(goal_id, round_index) DO UPDATE SET
       id=excluded.id, task_id=excluded.task_id, run_ids_json=excluded.run_ids_json, status=excluded.status,
       ended_at=excluded.ended_at, summary=excluded.summary, intent_json=excluded.intent_json,
       artifact_refs_json=excluded.artifact_refs_json, evidence_refs_json=excluded.evidence_refs_json,
       usage_json=excluded.usage_json, progress_digest=excluded.progress_digest, verifier_json=excluded.verifier_json,
       workspace_root=excluded.workspace_root, out_dir=excluded.out_dir,
       execution_fence_json=excluded.execution_fence_json`
  ).run(
    round.id, round.goalId, round.taskId, round.index, JSON.stringify(round.runIds), round.status,
    round.startedAt, round.endedAt, round.summary ?? null,
    round.intent ? JSON.stringify(round.intent) : null,
    JSON.stringify(round.artifactRefs), JSON.stringify(round.evidenceRefs),
    round.usage ? JSON.stringify(round.usage) : null,
    round.progressDigest ?? null,
    round.verifier ? JSON.stringify(round.verifier) : null,
    round.workspaceRoot, round.outDir,
    round.executionFence ? JSON.stringify(round.executionFence) : null
  );
}

export function insertGoalCompletionReport(db: DatabaseSync, report: GoalCompletionReport): void {
  db.prepare(
    `INSERT INTO goal_completion_reports (goal_id, task_id, verdict, summary, criteria_json, evidence_refs_json, missing_evidence_json, forbidden_actions_json, checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(goal_id, task_id, checked_at) DO UPDATE SET
       verdict=excluded.verdict, summary=excluded.summary, criteria_json=excluded.criteria_json,
       evidence_refs_json=excluded.evidence_refs_json, missing_evidence_json=excluded.missing_evidence_json,
       forbidden_actions_json=excluded.forbidden_actions_json`
  ).run(
    report.goalId, report.taskId, report.verdict, report.summary,
    JSON.stringify(report.criteria), JSON.stringify(report.evidenceRefs),
    JSON.stringify(report.missingEvidence), JSON.stringify(report.forbiddenActions), report.checkedAt
  );
}

export function updateTask(db: DatabaseSync, taskId: string | null, patch: Record<string, unknown>): void {
  if (!taskId) throw new Error("task.updated requires taskId");
  const columns: Record<string, string> = {
    title: "title", goal: "goal", status: "status", updatedAt: "updated_at",
    deadline: "deadline", currentRunId: "current_run_id", nextAction: "next_action",
    resultSummary: "result_summary", waitingKind: "waiting_kind", conversationId: "conversation_id",
    pendingInput: "pending_input", executorId: "executor_id", generationId: "generation_id", capabilityMode: "capability_mode", taskKind: "task_kind", executionMode: "execution_mode",
    projectId: "project_id", outputDir: "output_dir",
    methodId: "method_id", methodVersion: "method_version",
    harnessVariantId: "harness_variant_id",
    pinnedAt: "pinned_at", archivedAt: "archived_at", goalId: "goal_id",
    deletedAt: "deleted_at", trashBatchId: "trash_batch_id"
  };
  for (const [key, column] of Object.entries(columns)) {
    if (key in patch) db.prepare(`UPDATE tasks SET ${column} = ? WHERE id = ?`).run((patch[key] as SQLInputValue) ?? null, taskId);
  }
  if ("error" in patch) {
    const error = patch.error as TaskRecord["error"];
    db.prepare("UPDATE tasks SET error_json = ? WHERE id = ?").run(error ? JSON.stringify(error) : null, taskId);
  }
  if ("expectedOutputs" in patch) {
    db.prepare("UPDATE tasks SET expected_outputs_json = ? WHERE id = ?")
      .run(JSON.stringify(patch.expectedOutputs ?? []), taskId);
  }
  if ("verification" in patch) {
    db.prepare("UPDATE tasks SET verification_json = ? WHERE id = ?")
      .run(patch.verification ? JSON.stringify(patch.verification) : null, taskId);
  }
  if ("inputs" in patch) {
    db.prepare("UPDATE tasks SET inputs_json = ? WHERE id = ?")
      .run(JSON.stringify(patch.inputs ?? []), taskId);
  }
  if ("networkHosts" in patch) {
    db.prepare("UPDATE tasks SET network_hosts_json = ? WHERE id = ?")
      .run(JSON.stringify(patch.networkHosts ?? []), taskId);
  }
  if ("mcpServerIds" in patch) {
    db.prepare("UPDATE tasks SET mcp_server_ids_json = ? WHERE id = ?")
      .run(JSON.stringify(patch.mcpServerIds ?? []), taskId);
  }
  if ("permissions" in patch) {
    db.prepare("UPDATE tasks SET permissions_json = ? WHERE id = ?")
      .run(patch.permissions ? JSON.stringify(patch.permissions) : null, taskId);
  }
  if ("budgetOverride" in patch) {
    db.prepare("UPDATE tasks SET budget_override_json = ? WHERE id = ?")
      .run(patch.budgetOverride ? JSON.stringify(patch.budgetOverride) : null, taskId);
  }
}

export function insertRun(db: DatabaseSync, run: RunRecord): void {
  db.prepare(
    `INSERT INTO runs (id, task_id, attempt, status, thread_id, workspace, started_at, ended_at, failure_json, usage_json, lease_epoch, created_at, executor_id, checkpoint_seq, budget_json, parent_run_id, handoff_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    run.id, run.taskId, run.attempt, run.status, run.threadId, run.workspace,
    run.startedAt, run.endedAt, run.failure ? JSON.stringify(run.failure) : null,
    run.usage ? JSON.stringify(run.usage) : null, run.leaseEpoch, run.createdAt,
    run.executorId ?? "codex", run.checkpointSeq ?? 0,
    run.budget ? JSON.stringify(run.budget) : null,
    run.parentRunId ?? null,
    run.handoffId ?? null
  );
}

export function updateRun(db: DatabaseSync, runId: string | null, patch: Record<string, unknown>): void {
  if (!runId) throw new Error("run.updated requires runId");
  const columns: Record<string, string> = {
    status: "status", threadId: "thread_id", startedAt: "started_at", endedAt: "ended_at",
    executorId: "executor_id", checkpointSeq: "checkpoint_seq",
    parentRunId: "parent_run_id", handoffId: "handoff_id"
  };
  for (const [key, column] of Object.entries(columns)) {
    if (key in patch) db.prepare(`UPDATE runs SET ${column} = ? WHERE id = ?`).run((patch[key] as SQLInputValue) ?? null, runId);
  }
  if ("failure" in patch) {
    const failure = patch.failure as RunRecord["failure"];
    db.prepare("UPDATE runs SET failure_json = ? WHERE id = ?").run(failure ? JSON.stringify(failure) : null, runId);
  }
  if ("usage" in patch) {
    const usage = patch.usage as RunRecord["usage"];
    db.prepare("UPDATE runs SET usage_json = ? WHERE id = ?").run(usage ? JSON.stringify(usage) : null, runId);
  }
  if ("budget" in patch) {
    const budget = patch.budget as RunRecord["budget"];
    db.prepare("UPDATE runs SET budget_json = ? WHERE id = ?").run(budget ? JSON.stringify(budget) : null, runId);
  }
}

export function upsertTaskProposal(db: DatabaseSync, proposal: TaskProposalRecord): void {
  db.prepare(
    `INSERT INTO task_proposals (id, conversation_id, title, goal, executor_id, task_kind, expected_outputs_json, permissions_json, inputs_json, reason, status, expires_at, created_at, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, decided_at=excluded.decided_at`
  ).run(
    proposal.id, proposal.conversationId, proposal.title, proposal.goal, proposal.executorId,
    proposal.taskKind, JSON.stringify(proposal.expectedOutputs), JSON.stringify(proposal.permissions),
    JSON.stringify(proposal.inputs),
    proposal.reason, proposal.status, proposal.expiresAt, proposal.createdAt, proposal.decidedAt
  );
}

export function upsertTaskFollowUp(db: DatabaseSync, followUp: TaskFollowUpRecord): void {
  db.prepare(
    `INSERT INTO task_follow_ups (id, task_id, conversation_id, content, mode, status, origin, applied_run_id, error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       content=excluded.content, mode=excluded.mode, status=excluded.status, origin=excluded.origin,
       applied_run_id=excluded.applied_run_id, error=excluded.error, updated_at=excluded.updated_at`
  ).run(
    followUp.id, followUp.taskId, followUp.conversationId, followUp.content, followUp.mode,
    followUp.status, followUp.origin ?? "user", followUp.appliedRunId, followUp.error,
    followUp.createdAt, followUp.updatedAt
  );
}

export function insertRunCheckpoint(db: DatabaseSync, checkpoint: RunCheckpointRecord): void {
  db.prepare(
    `INSERT INTO run_checkpoints (id, run_id, task_id, seq, kind, path, sha256, usage_json, created_at, proof_json, event_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id, seq) DO UPDATE SET kind=excluded.kind, path=excluded.path, sha256=excluded.sha256, usage_json=excluded.usage_json, proof_json=excluded.proof_json, event_seq=excluded.event_seq`
  ).run(
    checkpoint.id, checkpoint.runId, checkpoint.taskId, checkpoint.seq, checkpoint.kind,
    checkpoint.path, checkpoint.sha256, checkpoint.usage ? JSON.stringify(checkpoint.usage) : null,
    checkpoint.createdAt, checkpoint.proof ? JSON.stringify(checkpoint.proof) : null,
    checkpoint.eventSeq ?? null
  );
}

export function insertApproval(db: DatabaseSync, approval: ApprovalRecord): void {
  db.prepare(
    `INSERT INTO approvals (id, task_id, run_id, kind, summary, target_json, preview_json, parameter_hash, status, expires_at, decided_at, effect_id, created_at,
       goal_id, action_digest, permission_mode, context, max_uses, used_count, approved_by, issued_at, revoked_at, action_json, rejection_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    approval.id, approval.taskId, approval.runId, approval.kind, approval.summary,
    JSON.stringify(approval.target), JSON.stringify(approval.preview), approval.parameterHash,
    approval.status, approval.expiresAt, approval.decidedAt, approval.effectId, approval.createdAt,
    approval.goalId ?? null, approval.actionDigest ?? null, approval.permissionMode ?? null,
    approval.context ?? null, approval.maxUses ?? 1, approval.usedCount ?? 0,
    approval.approvedBy ?? null, approval.issuedAt ?? approval.createdAt, approval.revokedAt ?? null,
    approval.action ? JSON.stringify(approval.action) : null, approval.rejectionCount ?? 0
  );
}

export function updateApproval(db: DatabaseSync, patch: Record<string, unknown>): void {
  const id = String(patch.id);
  const columns: Record<string, string> = {
    status: "status",
    decidedAt: "decided_at",
    effectId: "effect_id",
    goalId: "goal_id",
    actionDigest: "action_digest",
    permissionMode: "permission_mode",
    context: "context",
    maxUses: "max_uses",
    usedCount: "used_count",
    approvedBy: "approved_by",
    issuedAt: "issued_at",
    revokedAt: "revoked_at",
    rejectionCount: "rejection_count"
  };
  for (const [key, column] of Object.entries(columns)) {
    if (key in patch) db.prepare(`UPDATE approvals SET ${column} = ? WHERE id = ?`).run((patch[key] as SQLInputValue) ?? null, id);
  }
  if ("action" in patch) {
    const action = patch.action as ApprovalRecord["action"];
    db.prepare("UPDATE approvals SET action_json = ? WHERE id = ?").run(action ? JSON.stringify(action) : null, id);
  }
}

export function insertEffect(db: DatabaseSync, effect: EffectRecord): void {
  db.prepare(
    `INSERT INTO effects (id, task_id, approval_id, kind, idempotency_key, status, target_json, receipt_json, error, created_at, updated_at,
       goal_id, effect_type, replay_policy, action_digest, resolved_action_digest, attempt_count, max_attempts,
       lease_owner, lease_expires_at, available_at, provider, provider_ref, reconcile_ref, reconciled_at, target_key, suspend_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    effect.id, effect.taskId, effect.approvalId, effect.kind, effect.idempotencyKey,
    effect.status, JSON.stringify(effect.target), effect.receipt ? JSON.stringify(effect.receipt) : null,
    effect.error, effect.createdAt, effect.updatedAt,
    effect.goalId ?? null, effect.effectType ?? effect.kind, effect.replayPolicy ?? "never_replay",
    effect.actionDigest ?? null, effect.resolvedActionDigest ?? null,
    effect.attemptCount ?? 0, effect.maxAttempts ?? 1,
    effect.leaseOwner ?? null, effect.leaseExpiresAt ?? null,
    effect.availableAt ?? effect.createdAt, effect.provider ?? null, effect.providerRef ?? null,
    effect.reconcileRef ?? null, effect.reconciledAt ?? null, effect.targetKey ?? null,
    effect.suspendReason ?? null
  );
}

export function updateEffect(db: DatabaseSync, patch: Record<string, unknown>): void {
  const id = String(patch.id);
  const columns: Record<string, string> = {
    status: "status",
    error: "error",
    updatedAt: "updated_at",
    goalId: "goal_id",
    effectType: "effect_type",
    replayPolicy: "replay_policy",
    actionDigest: "action_digest",
    resolvedActionDigest: "resolved_action_digest",
    attemptCount: "attempt_count",
    maxAttempts: "max_attempts",
    leaseOwner: "lease_owner",
    leaseExpiresAt: "lease_expires_at",
    availableAt: "available_at",
    provider: "provider",
    providerRef: "provider_ref",
    reconcileRef: "reconcile_ref",
    reconciledAt: "reconciled_at",
    targetKey: "target_key",
    suspendReason: "suspend_reason"
  };
  for (const [key, column] of Object.entries(columns)) {
    if (key in patch) db.prepare(`UPDATE effects SET ${column} = ? WHERE id = ?`).run((patch[key] as SQLInputValue) ?? null, id);
  }
  if ("receipt" in patch) {
    const receipt = patch.receipt as EffectRecord["receipt"];
    db.prepare("UPDATE effects SET receipt_json = ? WHERE id = ?").run(receipt ? JSON.stringify(receipt) : null, id);
  }
}

export function upsertReconcileItem(db: DatabaseSync, item: ReconcileItem): void {
  db.prepare(
    `INSERT INTO reconcile_queue (id, effect_id, task_id, goal_id, target_key, summary, status, reason,
       attempted_json, risk, suggested_actions_json, provider, check_count, resolution_note, created_at, updated_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status=excluded.status, reason=excluded.reason, attempted_json=excluded.attempted_json,
       risk=excluded.risk, suggested_actions_json=excluded.suggested_actions_json,
       provider=excluded.provider, check_count=excluded.check_count,
       resolution_note=excluded.resolution_note, updated_at=excluded.updated_at,
       resolved_at=excluded.resolved_at`
  ).run(
    item.id, item.effectId, item.taskId, item.goalId, item.targetKey, item.summary,
    item.status, item.reason, JSON.stringify(item.attempted), item.risk,
    JSON.stringify(item.suggestedActions), item.provider, item.checkCount,
    item.resolutionNote, item.createdAt, item.updatedAt, item.resolvedAt
  );
}

export function insertArtifact(db: DatabaseSync, artifact: ArtifactRecord): void {
  db.prepare(
    `INSERT OR REPLACE INTO artifacts (id, task_id, run_id, relative_path, absolute_path, mime_type, sha256, bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    artifact.id, artifact.taskId, artifact.runId, artifact.relativePath, artifact.absolutePath,
    artifact.mimeType, artifact.sha256, artifact.bytes, artifact.createdAt
  );
}

export function upsertSource(db: DatabaseSync, source: SourceConnection): void {
  db.prepare(
    `INSERT INTO sources (id, kind, provider, display_name, account, root_path, allowed_hosts_json, status, read_only, item_count, last_read_at, last_error_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       kind=excluded.kind, provider=excluded.provider, display_name=excluded.display_name,
       account=excluded.account, root_path=excluded.root_path, allowed_hosts_json=excluded.allowed_hosts_json,
       status=excluded.status, read_only=excluded.read_only, item_count=excluded.item_count,
       last_read_at=excluded.last_read_at, last_error_json=excluded.last_error_json, updated_at=excluded.updated_at`
  ).run(
    source.id, source.kind, source.provider, source.displayName, source.account, source.rootPath,
    JSON.stringify(source.allowedHosts), source.status, source.readOnly ? 1 : 0, source.itemCount,
    source.lastReadAt, source.lastError ? JSON.stringify(source.lastError) : null,
    source.createdAt, source.updatedAt
  );
}

export function updateSource(db: DatabaseSync, patch: Record<string, unknown>): void {
  const id = String(patch.id);
  const columns: Record<string, string> = {
    displayName: "display_name", account: "account", provider: "provider", rootPath: "root_path", status: "status",
    itemCount: "item_count", lastReadAt: "last_read_at", updatedAt: "updated_at"
  };
  for (const [key, column] of Object.entries(columns)) {
    if (key in patch) db.prepare(`UPDATE sources SET ${column} = ? WHERE id = ?`).run((patch[key] as SQLInputValue) ?? null, id);
  }
  if ("allowedHosts" in patch) {
    db.prepare("UPDATE sources SET allowed_hosts_json = ? WHERE id = ?").run(JSON.stringify(patch.allowedHosts ?? []), id);
  }
  if ("lastError" in patch) {
    const error = patch.lastError as SourceConnection["lastError"];
    db.prepare("UPDATE sources SET last_error_json = ? WHERE id = ?").run(error ? JSON.stringify(error) : null, id);
  }
}

export function upsertSourceItem(db: DatabaseSync, item: SourceItem): void {
  db.prepare(
    `INSERT INTO source_items (id, source_id, item_key, label, locator, content_path, content_hash, bytes, title, status, coverage_json, duplicate_of, error_json, fetched_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, item_key) DO UPDATE SET
       label=excluded.label, locator=excluded.locator, content_path=excluded.content_path,
       content_hash=excluded.content_hash, bytes=excluded.bytes, title=excluded.title,
       status=excluded.status, coverage_json=excluded.coverage_json,
       duplicate_of=excluded.duplicate_of, error_json=excluded.error_json, fetched_at=excluded.fetched_at`
  ).run(
    item.id, item.sourceId, item.itemKey, item.label, item.locator, item.contentPath,
    item.contentHash, item.bytes, item.title, item.status, JSON.stringify(item.coverage),
    item.duplicateOf, item.error ? JSON.stringify(item.error) : null, item.fetchedAt
  );
}

export function clearSource(db: DatabaseSync, sourceId: string): void {
  db.prepare("DELETE FROM source_items WHERE source_id = ?").run(sourceId);
}

export function upsertDevice(db: DatabaseSync, device: DeviceRecord): void {
  db.prepare(
    `INSERT INTO devices (id, pairing_request_id, name, platform, version, status, token_hash, capabilities_json, last_seen_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name=excluded.name, platform=excluded.platform, version=excluded.version,
       status=excluded.status, token_hash=excluded.token_hash, capabilities_json=excluded.capabilities_json,
       last_seen_at=excluded.last_seen_at, updated_at=excluded.updated_at`
  ).run(
    device.id, device.pairingRequestId, device.name, device.platform, device.version,
    device.status, device.tokenHash, JSON.stringify(device.capabilities), device.lastSeenAt,
    device.createdAt, device.updatedAt
  );
}

export function upsertPairingRequest(db: DatabaseSync, request: DevicePairingRequest): void {
  db.prepare(
    `INSERT INTO pairing_requests (id, code, secret_hash, device_token_hash, name, platform, version, requested_apps_json, requested_capabilities_json, status, device_id, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status=excluded.status, device_id=excluded.device_id, updated_at=excluded.updated_at`
  ).run(
    request.id, request.code, request.secretHash, request.deviceTokenHash, request.name,
    request.platform, request.version, JSON.stringify(request.requestedApps),
    JSON.stringify(request.requestedCapabilities), request.status, request.deviceId,
    request.expiresAt, request.createdAt, request.updatedAt
  );
}

export function upsertDesktopSession(db: DatabaseSync, session: DesktopSessionRecord): void {
  db.prepare(
    `INSERT INTO desktop_sessions (id, device_id, status, control_epoch, current_frame_id, last_error, created_at, updated_at, terminated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status=excluded.status, control_epoch=excluded.control_epoch,
       current_frame_id=excluded.current_frame_id, last_error=excluded.last_error,
       updated_at=excluded.updated_at, terminated_at=excluded.terminated_at`
  ).run(
    session.id, session.deviceId, session.status, session.controlEpoch,
    session.currentFrameId, session.lastError, session.createdAt, session.updatedAt,
    session.terminatedAt
  );
}

export function upsertDesktopFrame(db: DatabaseSync, frame: DesktopFrameRecord): void {
  db.prepare(
    `INSERT INTO desktop_frames (id, device_id, session_id, mime_type, width, height, sha256, bytes, storage_path, active_app, window_title, captured_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET expires_at=excluded.expires_at`
  ).run(
    frame.id, frame.deviceId, frame.sessionId, frame.mimeType, frame.width, frame.height,
    frame.sha256, frame.bytes, frame.storagePath, frame.activeApp, frame.windowTitle,
    frame.capturedAt, frame.expiresAt
  );
}

export function upsertDesktopCommand(db: DatabaseSync, command: DesktopCommandRecord): void {
  db.prepare(
    `INSERT INTO desktop_commands (id, device_id, session_id, kind, status, frame_id, control_epoch, payload_json, result_json, error, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       status=excluded.status, result_json=excluded.result_json, error=excluded.error,
       updated_at=excluded.updated_at, completed_at=excluded.completed_at`
  ).run(
    command.id, command.deviceId, command.sessionId, command.kind, command.status,
    command.frameId, command.controlEpoch, JSON.stringify(command.payload),
    command.result ? JSON.stringify(command.result) : null, command.error,
    command.createdAt, command.updatedAt, command.completedAt
  );
}

export function rowToEvent(row: DbRow): EventEnvelope {
  return {
    seq: Number(row.seq), id: String(row.id), type: String(row.type),
    taskId: row.task_id == null ? null : String(row.task_id),
    runId: row.run_id == null ? null : String(row.run_id),
    payload: JSON.parse(String(row.payload_json)),
    originInstanceId: row.origin_instance_id == null ? null : String(row.origin_instance_id),
    originSeq: row.origin_seq == null ? null : Number(row.origin_seq),
    createdAt: String(row.created_at)
  };
}

export function rowToSkill(row: DbRow): SkillRecord {
  return {
    id: String(row.id),
    methodId: row.method_id == null ? null : String(row.method_id),
    methodVersion: row.method_version == null ? null : Number(row.method_version),
    name: String(row.name),
    version: String(row.version),
    status: String(row.status) as SkillRecord["status"],
    pinned: Number(row.pinned) === 1,
    path: String(row.path),
    contentHash: String(row.content_hash),
    manifest: JSON.parse(String(row.manifest_json)),
    origin: String(row.origin) as SkillRecord["origin"],
    sourceTaskIds: JSON.parse(String(row.source_task_ids_json)),
    trialTaskIds: JSON.parse(String(row.trial_task_ids_json ?? "[]")),
    previousVersionId: row.previous_version_id == null ? null : String(row.previous_version_id),
    changeReport: String(row.change_report),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    adoptedAt: row.adopted_at == null ? null : String(row.adopted_at),
    lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at),
    archivedAt: row.archived_at == null ? null : String(row.archived_at),
    archiveReason: row.archive_reason == null ? null : String(row.archive_reason),
    previousStatus: row.previous_status == null ? null : String(row.previous_status) as SkillRecord["previousStatus"],
    sourceUrl: row.source_url == null ? null : String(row.source_url),
    sourceRef: row.source_ref == null ? null : String(row.source_ref),
    readOnly: Number(row.read_only ?? 0) === 1,
    permissions: parseSkillPermissions(row.permissions_json),
    actions: parseSkillActions(row.actions_json),
    lastCheckedAt: row.last_checked_at == null ? null : String(row.last_checked_at)
  };
}

export function upsertSkillRow(db: DatabaseSync, skill: SkillRecord): void {
  db.prepare(
    `INSERT INTO skills
     (id, method_id, method_version, name, version, status, pinned, path, content_hash, manifest_json, origin,
      source_task_ids_json, trial_task_ids_json, previous_version_id, change_report, created_at, updated_at, adopted_at,
      last_used_at, archived_at, archive_reason, previous_status, source_url, source_ref, read_only,
      permissions_json, actions_json, last_checked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET method_id=excluded.method_id, method_version=excluded.method_version, name=excluded.name,
      version=excluded.version, status=excluded.status, pinned=excluded.pinned, path=excluded.path,
      content_hash=excluded.content_hash, manifest_json=excluded.manifest_json, origin=excluded.origin,
      source_task_ids_json=excluded.source_task_ids_json, trial_task_ids_json=excluded.trial_task_ids_json,
      previous_version_id=excluded.previous_version_id,
      change_report=excluded.change_report, updated_at=excluded.updated_at, adopted_at=excluded.adopted_at,
      last_used_at=excluded.last_used_at, archived_at=excluded.archived_at,
      archive_reason=excluded.archive_reason, previous_status=excluded.previous_status,
      source_url=excluded.source_url, source_ref=excluded.source_ref, read_only=excluded.read_only,
      permissions_json=excluded.permissions_json, actions_json=excluded.actions_json,
      last_checked_at=excluded.last_checked_at`
  ).run(
    skill.id, skill.methodId, skill.methodVersion, skill.name, skill.version, skill.status, skill.pinned ? 1 : 0,
    skill.path, skill.contentHash, JSON.stringify(skill.manifest), skill.origin,
    JSON.stringify(skill.sourceTaskIds), JSON.stringify(skill.trialTaskIds), skill.previousVersionId, skill.changeReport,
    skill.createdAt, skill.updatedAt, skill.adoptedAt, skill.lastUsedAt, skill.archivedAt,
    skill.archiveReason, skill.previousStatus, skill.sourceUrl, skill.sourceRef, skill.readOnly ? 1 : 0,
    JSON.stringify(skill.permissions), JSON.stringify(skill.actions), skill.lastCheckedAt
  );
}

export function parseSkillPermissions(value: unknown): SkillRecord["permissions"] {
  if (typeof value !== "string" || !value.trim()) return { readRoots: [], writeRoots: [], networkHosts: [] };
  try {
    const parsed = JSON.parse(value) as Partial<SkillRecord["permissions"]>;
    return {
      readRoots: Array.isArray(parsed.readRoots) ? parsed.readRoots.filter((item): item is string => typeof item === "string") : [],
      writeRoots: Array.isArray(parsed.writeRoots) ? parsed.writeRoots.filter((item): item is string => typeof item === "string") : [],
      networkHosts: Array.isArray(parsed.networkHosts) ? parsed.networkHosts.filter((item): item is string => typeof item === "string") : []
    };
  } catch {
    return { readRoots: [], writeRoots: [], networkHosts: [] };
  }
}

export function parseSkillActions(value: unknown): SkillRecord["actions"] {
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed as SkillRecord["actions"] : [];
  } catch {
    return [];
  }
}

export function rowToSkillVersion(row: DbRow): SkillVersion {
  return {
    id: String(row.id),
    skillId: String(row.skill_id),
    version: String(row.version),
    manifest: JSON.parse(String(row.manifest_json)),
    contentHash: String(row.content_hash),
    path: String(row.path),
    methodId: row.method_id == null ? null : String(row.method_id),
    methodVersion: row.method_version == null ? null : Number(row.method_version),
    changeReport: String(row.change_report),
    createdAt: String(row.created_at)
  };
}

export function insertSkillVersionRow(db: DatabaseSync, version: SkillVersion): void {
  db.prepare(
    `INSERT INTO skill_versions
     (id, skill_id, version, manifest_json, content_hash, path, method_id, method_version, change_report, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET manifest_json=excluded.manifest_json,
      content_hash=excluded.content_hash, path=excluded.path, change_report=excluded.change_report`
  ).run(
    version.id, version.skillId, version.version, JSON.stringify(version.manifest),
    version.contentHash, version.path, version.methodId, version.methodVersion,
    version.changeReport, version.createdAt
  );
}

export function rowToSkillUsage(row: DbRow): SkillUsageEvent {
  return {
    id: String(row.id),
    skillId: String(row.skill_id),
    taskId: row.task_id == null ? null : String(row.task_id),
    runId: row.run_id == null ? null : String(row.run_id),
    status: String(row.status) as SkillUsageEvent["status"],
    source: String(row.source) as SkillUsageEvent["source"],
    note: String(row.note),
    createdAt: String(row.created_at)
  };
}

export function insertSkillUsageRow(db: DatabaseSync, usage: SkillUsageEvent): void {
  db.prepare(
    `INSERT INTO skill_usage_events (id, skill_id, task_id, run_id, status, source, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, source=excluded.source, note=excluded.note`
  ).run(usage.id, usage.skillId, usage.taskId, usage.runId, usage.status, usage.source, usage.note, usage.createdAt);
}

export function rowToSkillCuratorRun(row: DbRow): SkillCuratorRun {
  return {
    id: String(row.id),
    status: String(row.status) as SkillCuratorRun["status"],
    dryRun: Number(row.dry_run) === 1,
    startedAt: String(row.started_at),
    endedAt: row.ended_at == null ? null : String(row.ended_at),
    actions: JSON.parse(String(row.actions_json)),
    backupPath: row.backup_path == null ? null : String(row.backup_path),
    report: String(row.report),
    rolledBackAt: row.rolled_back_at == null ? null : String(row.rolled_back_at)
  };
}

export function upsertSkillCuratorRunRow(db: DatabaseSync, run: SkillCuratorRun): void {
  db.prepare(
    `INSERT INTO skill_curator_runs (id, status, dry_run, started_at, ended_at, actions_json, backup_path, report, rolled_back_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status=excluded.status, dry_run=excluded.dry_run, ended_at=excluded.ended_at,
       actions_json=excluded.actions_json, backup_path=excluded.backup_path, report=excluded.report,
       rolled_back_at=excluded.rolled_back_at`
  ).run(
    run.id, run.status, run.dryRun ? 1 : 0, run.startedAt, run.endedAt,
    JSON.stringify(run.actions), run.backupPath, run.report, run.rolledBackAt
  );
}

export function rowToStandingIntent(row: DbRow): StandingIntentRecord {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    description: String(row.description),
    triggerEntries: JSON.parse(String(row.trigger_entries_json)) as StandingIntentRecord["triggerEntries"],
    scope: JSON.parse(String(row.scope_json)) as StandingIntentRecord["scope"],
    action: String(row.action) as StandingIntentRecord["action"],
    cooldownSeconds: Number(row.cooldown_seconds),
    maxFires: Number(row.max_fires),
    fireCount: Number(row.fire_count),
    state: String(row.state) as StandingIntentRecord["state"],
    expiresAt: String(row.expires_at),
    lastFiredAt: row.last_fired_at == null ? null : String(row.last_fired_at),
    lastMatchedAt: row.last_matched_at == null ? null : String(row.last_matched_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function upsertStandingIntentRow(db: DatabaseSync, intent: StandingIntentRecord): void {
  db.prepare(
    `INSERT INTO standing_intents
     (id, owner_id, description, trigger_entries_json, scope_json, action, cooldown_seconds,
      max_fires, fire_count, state, expires_at, last_fired_at, last_matched_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET owner_id=excluded.owner_id, description=excluded.description,
       trigger_entries_json=excluded.trigger_entries_json, scope_json=excluded.scope_json,
       action=excluded.action, cooldown_seconds=excluded.cooldown_seconds, max_fires=excluded.max_fires,
       fire_count=excluded.fire_count, state=excluded.state, expires_at=excluded.expires_at,
       last_fired_at=excluded.last_fired_at, last_matched_at=excluded.last_matched_at,
       updated_at=excluded.updated_at`
  ).run(
    intent.id, intent.ownerId, intent.description, JSON.stringify(intent.triggerEntries),
    JSON.stringify(intent.scope), intent.action, intent.cooldownSeconds, intent.maxFires,
    intent.fireCount, intent.state, intent.expiresAt, intent.lastFiredAt, intent.lastMatchedAt,
    intent.createdAt, intent.updatedAt
  );
}

export function normalizeOntologyText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function rowToEntity(row: DbRow): EntityRecord {
  return {
    id: String(row.id), kind: String(row.kind) as EntityRecord["kind"],
    canonicalName: String(row.canonical_name), status: String(row.status) as EntityRecord["status"],
    sensitivity: String(row.sensitivity) as EntityRecord["sensitivity"],
    confidence: String(row.confidence) as EntityRecord["confidence"],
    mergedInto: row.merged_into == null ? null : String(row.merged_into),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  };
}

export function upsertEntityRow(db: DatabaseSync, entity: EntityRecord): void {
  db.prepare(`INSERT INTO entities
    (id, kind, canonical_name, status, sensitivity, confidence, merged_into, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, canonical_name=excluded.canonical_name,
      status=excluded.status, sensitivity=excluded.sensitivity, confidence=excluded.confidence,
      merged_into=excluded.merged_into, updated_at=excluded.updated_at`)
    .run(entity.id, entity.kind, entity.canonicalName, entity.status, entity.sensitivity,
      entity.confidence, entity.mergedInto, entity.createdAt, entity.updatedAt);
}

export function rowToEntityAlias(row: DbRow): EntityAliasRecord {
  return {
    id: String(row.id), entityId: String(row.entity_id), alias: String(row.alias),
    normalized: String(row.normalized), sourceKind: String(row.source_kind),
    confidence: String(row.confidence) as EntityAliasRecord["confidence"], createdAt: String(row.created_at)
  };
}

export function upsertEntityAliasRow(db: DatabaseSync, alias: EntityAliasRecord): void {
  db.prepare(`INSERT INTO entity_aliases
    (id, entity_id, alias, normalized, source_kind, confidence, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(entity_id, normalized) DO UPDATE SET alias=excluded.alias,
      source_kind=excluded.source_kind, confidence=excluded.confidence`)
    .run(alias.id, alias.entityId, alias.alias, alias.normalized, alias.sourceKind, alias.confidence, alias.createdAt);
}

export function rowToRelation(row: DbRow): RelationRecord {
  return {
    id: String(row.id), fromEntityId: String(row.from_entity_id), predicate: String(row.predicate),
    toEntityId: String(row.to_entity_id), confidence: String(row.confidence) as RelationRecord["confidence"],
    validFrom: row.valid_from == null ? null : String(row.valid_from),
    validTo: row.valid_to == null ? null : String(row.valid_to), recordedAt: String(row.recorded_at),
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)) as string[],
    supersededBy: row.superseded_by == null ? null : String(row.superseded_by)
  };
}

export function upsertRelationRow(db: DatabaseSync, relation: RelationRecord): void {
  db.prepare(`INSERT INTO relations
    (id, from_entity_id, predicate, to_entity_id, confidence, valid_from, valid_to, recorded_at, evidence_refs_json, superseded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET confidence=excluded.confidence, valid_from=excluded.valid_from,
      valid_to=excluded.valid_to, evidence_refs_json=excluded.evidence_refs_json, superseded_by=excluded.superseded_by`)
    .run(relation.id, relation.fromEntityId, relation.predicate, relation.toEntityId, relation.confidence,
      relation.validFrom, relation.validTo, relation.recordedAt, JSON.stringify(relation.evidenceRefs), relation.supersededBy);
}

export function rowToEntityState(row: DbRow): EntityStateRecord {
  return {
    id: String(row.id), entityId: String(row.entity_id), key: String(row.key),
    value: JSON.parse(String(row.value_json)) as unknown,
    confidence: String(row.confidence) as EntityStateRecord["confidence"],
    validFrom: String(row.valid_from), validTo: row.valid_to == null ? null : String(row.valid_to),
    recordedAt: String(row.recorded_at), sourceRef: row.source_ref == null ? null : String(row.source_ref),
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)) as string[],
    supersededBy: row.superseded_by == null ? null : String(row.superseded_by)
  };
}

export function upsertEntityStateRow(db: DatabaseSync, state: EntityStateRecord): void {
  db.prepare(`INSERT INTO entity_states
    (id, entity_id, key, value_json, confidence, valid_from, valid_to, recorded_at, source_ref, evidence_refs_json, superseded_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json, confidence=excluded.confidence,
      valid_from=excluded.valid_from, valid_to=excluded.valid_to, source_ref=excluded.source_ref,
      evidence_refs_json=excluded.evidence_refs_json, superseded_by=excluded.superseded_by`)
    .run(state.id, state.entityId, state.key, JSON.stringify(state.value), state.confidence,
      state.validFrom, state.validTo, state.recordedAt, state.sourceRef, JSON.stringify(state.evidenceRefs), state.supersededBy);
}

export function rowToDecision(row: DbRow): DecisionRecord {
  return {
    id: String(row.id), subjectEntityId: row.subject_entity_id == null ? null : String(row.subject_entity_id),
    goalId: row.goal_id == null ? null : String(row.goal_id), taskId: row.task_id == null ? null : String(row.task_id),
    title: String(row.title), decision: String(row.decision), rationale: row.rationale == null ? null : String(row.rationale),
    alternatives: JSON.parse(String(row.alternatives_json)) as string[],
    decidedBy: String(row.decided_by) as DecisionRecord["decidedBy"], decidedAt: String(row.decided_at),
    status: String(row.status) as DecisionRecord["status"],
    supersededBy: row.superseded_by == null ? null : String(row.superseded_by),
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)) as string[]
  };
}

export function upsertDecisionRow(db: DatabaseSync, decision: DecisionRecord): void {
  db.prepare(`INSERT INTO decisions
    (id, subject_entity_id, goal_id, task_id, title, decision, rationale, alternatives_json, decided_by, decided_at, status, superseded_by, evidence_refs_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET subject_entity_id=excluded.subject_entity_id, goal_id=excluded.goal_id,
      task_id=excluded.task_id, title=excluded.title, decision=excluded.decision, rationale=excluded.rationale,
      alternatives_json=excluded.alternatives_json, status=excluded.status, superseded_by=excluded.superseded_by,
      evidence_refs_json=excluded.evidence_refs_json`)
    .run(decision.id, decision.subjectEntityId, decision.goalId, decision.taskId, decision.title, decision.decision,
      decision.rationale, JSON.stringify(decision.alternatives), decision.decidedBy, decision.decidedAt,
      decision.status, decision.supersededBy, JSON.stringify(decision.evidenceRefs));
}

export function rowToCommitment(row: DbRow): CommitmentRecord {
  return {
    id: String(row.id), entityId: row.entity_id == null ? null : String(row.entity_id),
    counterpartyEntityId: row.counterparty_entity_id == null ? null : String(row.counterparty_entity_id),
    goalId: row.goal_id == null ? null : String(row.goal_id), taskId: row.task_id == null ? null : String(row.task_id),
    description: String(row.description), dueAt: row.due_at == null ? null : String(row.due_at),
    status: String(row.status) as CommitmentRecord["status"], confidence: String(row.confidence) as CommitmentRecord["confidence"],
    sourceRef: row.source_ref == null ? null : String(row.source_ref),
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)) as string[],
    fulfilledAt: row.fulfilled_at == null ? null : String(row.fulfilled_at),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  };
}

export function upsertCommitmentRow(db: DatabaseSync, commitment: CommitmentRecord): void {
  db.prepare(`INSERT INTO commitments
    (id, entity_id, counterparty_entity_id, goal_id, task_id, description, due_at, status, confidence,
     source_ref, evidence_refs_json, fulfilled_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET entity_id=excluded.entity_id, counterparty_entity_id=excluded.counterparty_entity_id,
      goal_id=excluded.goal_id, task_id=excluded.task_id, description=excluded.description, due_at=excluded.due_at,
      status=excluded.status, confidence=excluded.confidence, source_ref=excluded.source_ref,
      evidence_refs_json=excluded.evidence_refs_json, fulfilled_at=excluded.fulfilled_at, updated_at=excluded.updated_at`)
    .run(commitment.id, commitment.entityId, commitment.counterpartyEntityId, commitment.goalId, commitment.taskId,
      commitment.description, commitment.dueAt, commitment.status, commitment.confidence, commitment.sourceRef,
      JSON.stringify(commitment.evidenceRefs), commitment.fulfilledAt, commitment.createdAt, commitment.updatedAt);
}

export function rowToMention(row: DbRow): MentionRecord {
  return {
    id: String(row.id), surface: String(row.surface), normalized: String(row.normalized),
    entityId: row.entity_id == null ? null : String(row.entity_id),
    conversationId: row.conversation_id == null ? null : String(row.conversation_id),
    taskId: row.task_id == null ? null : String(row.task_id), messageId: row.message_id == null ? null : String(row.message_id),
    resolution: String(row.resolution) as MentionRecord["resolution"],
    candidates: JSON.parse(String(row.candidates_json)) as MentionRecord["candidates"],
    confidence: Number(row.confidence), createdAt: String(row.created_at)
  };
}

export function upsertMentionRow(db: DatabaseSync, mention: MentionRecord): void {
  db.prepare(`INSERT INTO mentions
    (id, surface, normalized, entity_id, conversation_id, task_id, message_id, resolution, candidates_json, confidence, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET entity_id=excluded.entity_id, resolution=excluded.resolution,
      candidates_json=excluded.candidates_json, confidence=excluded.confidence`)
    .run(mention.id, mention.surface, mention.normalized, mention.entityId, mention.conversationId,
      mention.taskId, mention.messageId, mention.resolution, JSON.stringify(mention.candidates), mention.confidence, mention.createdAt);
}

export function rowToContextPack(row: DbRow): Omit<ContextPack, "items"> {
  return {
    id: String(row.id), scopeKind: String(row.scope_kind) as ContextPack["scopeKind"],
    scopeId: String(row.scope_id), goalId: row.goal_id == null ? null : String(row.goal_id),
    taskId: row.task_id == null ? null : String(row.task_id),
    conversationId: row.conversation_id == null ? null : String(row.conversation_id),
    hash: String(row.hash), budgetTokens: Number(row.budget_tokens), usedTokens: Number(row.used_tokens),
    omitted: JSON.parse(String(row.omitted_json)) as string[],
    parentPackId: row.parent_pack_id == null ? null : String(row.parent_pack_id),
    createdAt: String(row.created_at)
  };
}

export function rowToContextPackItem(row: DbRow): ContextPackItem {
  return {
    packId: String(row.pack_id), ref: String(row.ref), lane: String(row.lane) as ContextPackItem["lane"],
    sourceKind: String(row.source_kind), sourceId: String(row.source_id), title: String(row.title),
    summary: String(row.summary), confidence: String(row.confidence) as ContextPackItem["confidence"],
    source: String(row.source), validUntil: row.valid_until == null ? null : String(row.valid_until),
    reason: String(row.reason), score: Number(row.score), tokens: Number(row.tokens),
    expandable: Number(row.expandable) === 1
  };
}

export function upsertContextPackRow(db: DatabaseSync, pack: ContextPack): void {
  db.prepare(`INSERT INTO context_packs
    (id, scope_kind, scope_id, goal_id, task_id, conversation_id, hash, budget_tokens, used_tokens, omitted_json, parent_pack_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET hash=excluded.hash, budget_tokens=excluded.budget_tokens,
      used_tokens=excluded.used_tokens, omitted_json=excluded.omitted_json`)
    .run(pack.id, pack.scopeKind, pack.scopeId, pack.goalId, pack.taskId, pack.conversationId,
      pack.hash, pack.budgetTokens, pack.usedTokens, JSON.stringify(pack.omitted), pack.parentPackId, pack.createdAt);
  db.prepare("DELETE FROM context_pack_items WHERE pack_id = ?").run(pack.id);
  const insert = db.prepare(`INSERT INTO context_pack_items
    (pack_id, ref, lane, source_kind, source_id, title, summary, confidence, source, valid_until, reason, score, tokens, expandable)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const item of pack.items) {
    insert.run(item.packId, item.ref, item.lane, item.sourceKind, item.sourceId, item.title, item.summary,
      item.confidence, item.source, item.validUntil, item.reason, item.score, item.tokens, item.expandable ? 1 : 0);
  }
}

export function rowToTaskEdge(row: DbRow): TaskEdge {
  return {
    parentTaskId: String(row.parent_task_id), childTaskId: String(row.child_task_id),
    kind: String(row.kind) as TaskEdge["kind"], joinPolicy: String(row.join_policy) as TaskEdge["joinPolicy"],
    requiredCount: Number(row.required_count), createdAt: String(row.created_at)
  };
}

export function upsertTaskEdgeRow(db: DatabaseSync, edge: TaskEdge): void {
  db.prepare(`INSERT INTO task_edges
    (parent_task_id, child_task_id, kind, join_policy, required_count, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(parent_task_id, child_task_id) DO UPDATE SET kind=excluded.kind,
      join_policy=excluded.join_policy, required_count=excluded.required_count`)
    .run(edge.parentTaskId, edge.childTaskId, edge.kind, edge.joinPolicy, edge.requiredCount, edge.createdAt);
}

export function rowToPreparedAction(row: DbRow): PreparedActionRecord {
  return {
    id: String(row.id), taskId: row.task_id == null ? null : String(row.task_id),
    goalId: row.goal_id == null ? null : String(row.goal_id), kind: String(row.kind) as PreparedActionRecord["kind"],
    actionDigest: String(row.action_digest), preview: JSON.parse(String(row.preview_json)) as Record<string, unknown>,
    status: String(row.status) as PreparedActionRecord["status"],
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)) as string[],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  };
}

export function upsertPreparedActionRow(db: DatabaseSync, action: PreparedActionRecord): void {
  db.prepare(`INSERT INTO prepared_actions
    (id, task_id, goal_id, kind, action_digest, preview_json, status, expires_at, evidence_refs_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET preview_json=excluded.preview_json, status=excluded.status,
      expires_at=excluded.expires_at, evidence_refs_json=excluded.evidence_refs_json, updated_at=excluded.updated_at`)
    .run(action.id, action.taskId, action.goalId, action.kind, action.actionDigest, JSON.stringify(action.preview),
      action.status, action.expiresAt, JSON.stringify(action.evidenceRefs), action.createdAt, action.updatedAt);
}

export function rowToThreadSubscription(row: DbRow): ThreadSubscriptionRecord {
  return {
    id: String(row.id), threadKey: String(row.thread_key), taskId: String(row.task_id),
    runId: row.run_id == null ? null : String(row.run_id), cursor: row.cursor == null ? null : String(row.cursor),
    filter: JSON.parse(String(row.filter_json)) as Record<string, unknown>,
    status: String(row.status) as ThreadSubscriptionRecord["status"],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at)
  };
}

export function upsertThreadSubscriptionRow(db: DatabaseSync, subscription: ThreadSubscriptionRecord): void {
  db.prepare(`INSERT INTO thread_subscriptions
    (id, thread_key, task_id, run_id, cursor, filter_json, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(thread_key, task_id) DO UPDATE SET run_id=excluded.run_id, cursor=excluded.cursor,
      filter_json=excluded.filter_json, status=excluded.status, updated_at=excluded.updated_at`)
    .run(subscription.id, subscription.threadKey, subscription.taskId, subscription.runId, subscription.cursor,
      JSON.stringify(subscription.filter), subscription.status, subscription.createdAt, subscription.updatedAt);
}

export function rowToBackgroundToolJob(row: DbRow): BackgroundToolJob {
  return {
    id: String(row.id), taskId: String(row.task_id), runId: row.run_id == null ? null : String(row.run_id),
    toolName: String(row.tool_name), args: JSON.parse(String(row.args_json)) as Record<string, unknown>,
    status: String(row.status) as BackgroundToolJob["status"], output: String(row.output),
    outputRef: row.output_ref == null ? null : String(row.output_ref),
    exitCode: row.exit_code == null ? null : Number(row.exit_code), stopReason: row.stop_reason == null ? null : String(row.stop_reason),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at), finishedAt: row.finished_at == null ? null : String(row.finished_at)
  };
}

export function upsertBackgroundToolJobRow(db: DatabaseSync, job: BackgroundToolJob): void {
  db.prepare(`INSERT INTO background_tool_jobs
    (id, task_id, run_id, tool_name, args_json, status, output, output_ref, exit_code, stop_reason, created_at, updated_at, finished_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status, output=excluded.output, output_ref=excluded.output_ref,
      exit_code=excluded.exit_code, stop_reason=excluded.stop_reason, updated_at=excluded.updated_at, finished_at=excluded.finished_at`)
    .run(job.id, job.taskId, job.runId, job.toolName, JSON.stringify(job.args), job.status, job.output,
      job.outputRef, job.exitCode, job.stopReason, job.createdAt, job.updatedAt, job.finishedAt);
}

export function rowToWatchdogEvent(row: DbRow): WatchdogEvent {
  return {
    id: String(row.id), taskId: row.task_id == null ? null : String(row.task_id),
    runId: row.run_id == null ? null : String(row.run_id), reason: String(row.reason), detail: String(row.detail),
    action: String(row.action) as WatchdogEvent["action"],
    evidenceRefs: JSON.parse(String(row.evidence_refs_json)) as string[], createdAt: String(row.created_at)
  };
}

export function upsertWatchdogEventRow(db: DatabaseSync, event: WatchdogEvent): void {
  db.prepare(`INSERT INTO watchdog_events (id, task_id, run_id, reason, detail, action, evidence_refs_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET detail=excluded.detail, action=excluded.action`)
    .run(event.id, event.taskId, event.runId, event.reason, event.detail, event.action, JSON.stringify(event.evidenceRefs), event.createdAt);
}

export function rowToAttentionFeedback(row: DbRow): AttentionFeedbackRecord {
  return {
    id: String(row.id), attentionId: String(row.attention_id), kind: String(row.kind),
    action: String(row.action) as AttentionFeedbackRecord["action"], timeOfDay: String(row.time_of_day),
    channel: String(row.channel), createdAt: String(row.created_at)
  };
}

export function rowToIntakeDecision(row: DbRow): IntakeDecisionRecord {
  return {
    id: String(row.id), sourceRef: String(row.source_ref), route: String(row.route) as IntakeDecisionRecord["route"],
    reason: String(row.reason), confidence: Number(row.confidence), createdAt: String(row.created_at)
  };
}

export function rowToAttentionItem(row: DbRow): AttentionItem {
  return {
    id: String(row.id),
    dedupeKey: String(row.dedupe_key),
    kind: String(row.kind) as AttentionItem["kind"],
    priority: Number(row.priority),
    critical: Number(row.critical) === 1,
    title: String(row.title),
    waitingOn: String(row.waiting_on) as AttentionItem["waitingOn"],
    waitingSince: String(row.waiting_since),
    nextAction: String(row.next_action),
    consequence: String(row.consequence),
    whyNow: String(row.why_now),
    goalId: row.goal_id == null ? null : String(row.goal_id),
    taskId: row.task_id == null ? null : String(row.task_id),
    intentId: row.intent_id == null ? null : String(row.intent_id),
    source: String(row.source),
    status: String(row.status) as AttentionItem["status"],
    snoozeUntil: row.snooze_until == null ? null : String(row.snooze_until),
    entityId: row.entity_id == null ? null : String(row.entity_id),
    evidenceRefs: row.evidence_refs_json == null ? [] : JSON.parse(String(row.evidence_refs_json)) as string[],
    options: row.options_json == null ? [] : JSON.parse(String(row.options_json)) as NonNullable<AttentionItem["options"]>,
    ...(row.impact == null ? {} : { impact: Number(row.impact) }),
    ...(row.urgency == null ? {} : { urgency: Number(row.urgency) }),
    ...(row.confidence == null ? {} : { confidence: Number(row.confidence) }),
    ...(row.reversibility == null ? {} : { reversibility: String(row.reversibility) as NonNullable<AttentionItem["reversibility"]> }),
    ...(row.blast_radius == null ? {} : { blastRadius: String(row.blast_radius) as NonNullable<AttentionItem["blastRadius"]> }),
    ...(row.score == null ? {} : { score: Number(row.score) }),
    aggregationKey: row.aggregation_key == null ? null : String(row.aggregation_key),
    shadowed: Number(row.shadowed ?? 0) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function upsertAttentionItemRow(db: DatabaseSync, item: AttentionItem): void {
  db.prepare(
    `INSERT INTO attention_items
     (id, dedupe_key, kind, priority, critical, title, waiting_on, waiting_since, next_action,
      consequence, why_now, goal_id, task_id, intent_id, source, status, snooze_until,
      entity_id, evidence_refs_json, options_json, impact, urgency, confidence, reversibility,
      blast_radius, score, aggregation_key, shadowed, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET dedupe_key=excluded.dedupe_key, kind=excluded.kind,
       priority=excluded.priority, critical=excluded.critical, title=excluded.title,
       waiting_on=excluded.waiting_on, waiting_since=excluded.waiting_since,
       next_action=excluded.next_action, consequence=excluded.consequence, why_now=excluded.why_now,
       goal_id=excluded.goal_id, task_id=excluded.task_id, intent_id=excluded.intent_id,
       source=excluded.source, status=excluded.status, snooze_until=excluded.snooze_until,
       entity_id=excluded.entity_id, evidence_refs_json=excluded.evidence_refs_json,
       options_json=excluded.options_json, impact=excluded.impact, urgency=excluded.urgency,
       confidence=excluded.confidence, reversibility=excluded.reversibility,
       blast_radius=excluded.blast_radius, score=excluded.score,
       aggregation_key=excluded.aggregation_key, shadowed=excluded.shadowed,
       updated_at=excluded.updated_at`
  ).run(
    item.id, item.dedupeKey, item.kind, item.priority, item.critical ? 1 : 0, item.title,
    item.waitingOn, item.waitingSince, item.nextAction, item.consequence, item.whyNow,
    item.goalId, item.taskId, item.intentId, item.source, item.status, item.snoozeUntil,
    item.entityId ?? null, JSON.stringify(item.evidenceRefs ?? []), JSON.stringify(item.options ?? []),
    item.impact ?? null, item.urgency ?? null, item.confidence ?? null, item.reversibility ?? null,
    item.blastRadius ?? null, item.score ?? null, item.aggregationKey ?? null, item.shadowed ? 1 : 0,
    item.createdAt, item.updatedAt
  );
}

export function rowToHeartbeatRun(row: DbRow): HeartbeatRun {
  return {
    id: String(row.id),
    decision: String(row.decision) as HeartbeatRun["decision"],
    triggerKinds: JSON.parse(String(row.trigger_kinds_json)) as string[],
    attentionIds: JSON.parse(String(row.attention_ids_json)) as string[],
    reason: String(row.reason),
    startedAt: String(row.started_at),
    endedAt: String(row.ended_at)
  };
}

export function upsertHeartbeatRunRow(db: DatabaseSync, run: HeartbeatRun): void {
  db.prepare(
    `INSERT INTO heartbeat_runs
     (id, decision, trigger_kinds_json, attention_ids_json, reason, started_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET decision=excluded.decision,
       trigger_kinds_json=excluded.trigger_kinds_json, attention_ids_json=excluded.attention_ids_json,
       reason=excluded.reason, ended_at=excluded.ended_at`
  ).run(
    run.id, run.decision, JSON.stringify(run.triggerKinds), JSON.stringify(run.attentionIds),
    run.reason, run.startedAt, run.endedAt
  );
}

/**
 * Old waiting_input rows were written before waiting_kind existed. Infer the
 * reason from the persisted prompt so a restart does not strand them behind
 * the "must type something" UI even though they are really plan approvals.
 */
