import { TaskStore } from "./task-store.ts";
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

import type { DbRow, McpServerRecord, NewEvent, PageOptions, RunAggregate, NewRunOperation, RunOperationResource, RunOperationRecord, SettleRunOperationInput, SettleRunOperationCleanupInput } from "./types.ts";

import {
  bump, clearSource, durationMs, ensureColumn, inferWaitingKind, insertApproval, insertArtifact, insertEffect, insertGoalCompletionReport, insertMemoryForgetReceiptRow, insertMemoryForgetTombstoneRow, insertMemoryRecallRow, insertMemoryVersionRow, insertMethodEvaluationRow, insertMethodTrialRow, insertRun, insertRunCheckpoint, insertSkillUsageRow, insertSkillVersionRow, insertSuggestionEventRow, jsonObject, mcpStatus, memoryContentHash, normalizeOntologyText, normalizeTaskPermissions, operationError, parseSkillActions, parseSkillPermissions, payloadReferencesMemory, rowToApproval, rowToArtifact, rowToAttentionFeedback, rowToAttentionItem, rowToBackgroundToolJob, rowToBackupRecord, rowToChannelCursor, rowToChannelDelivery, rowToChatMessage, rowToCommitment, rowToConnectionOutboxItem, rowToConnectionSession, rowToContextItem, rowToContextPack, rowToContextPackItem, rowToConversation, rowToConversationCompaction, rowToConversationContextState, rowToDecision, rowToDelegationJob, rowToDesktopCommand, rowToDesktopFrame, rowToDesktopSession, rowToDevice, rowToEffect, rowToEntity, rowToEntityAlias, rowToEntityState, rowToEvent, rowToExecutorModelBinding, rowToGoal, rowToGoalCompletionReport, rowToGoalRound, rowToHandoff, rowToHeartbeatRun, rowToIntakeDecision, rowToLocalProject, rowToMaintenanceRun, rowToMcpServer, rowToMemory, rowToMemoryConflict, rowToMemoryConsolidationRun, rowToMemoryForgetReceipt, rowToMemoryForgetTombstone, rowToMemoryRecall, rowToMemorySettings, rowToMemoryVersion, rowToMention, rowToMethodApplication, rowToMethodCandidate, rowToMethodEvaluation, rowToMethodTrial, rowToModelProfile, rowToPairingRequest, rowToPlan, rowToPreparedAction, rowToProactiveSettings, rowToReconcileItem, rowToRelation, rowToRun, rowToRunCheckpoint, rowToRunOperation, rowToSchedule, rowToScheduleRun, rowToSettingsMigration, rowToSkill, rowToSkillCuratorRun, rowToSkillUsage, rowToSkillVersion, rowToSource, rowToSourceItem, rowToStandingIntent, rowToSuggestion, rowToSyncConflict, rowToSyncPeer, rowToTask, rowToTaskContextState, rowToTaskEdge, rowToTaskFollowUp, rowToTaskLease, rowToTaskProposal, rowToTaskWorktree, rowToThreadSubscription, rowToWatchdogEvent, scrubMemoryEventPayload, stringArray, toolDescriptors, updateApproval, updateEffect, updateRun, updateSource, updateTask, upsertAttentionItemRow, upsertBackgroundToolJobRow, upsertCommitmentRow, upsertConnectionOutboxItem, upsertConnectionSession, upsertContextPackRow, upsertDecisionRow, upsertDesktopCommand, upsertDesktopFrame, upsertDesktopSession, upsertDevice, upsertEntityAliasRow, upsertEntityRow, upsertEntityStateRow, upsertGoal, upsertGoalRoundRow, upsertHeartbeatRunRow, upsertMemory, upsertMemoryConflict, upsertMemoryConsolidationRun, upsertMemorySettings, upsertMentionRow, upsertMethodCandidate, upsertPairingRequest, upsertPlanRow, upsertPreparedActionRow, upsertProactiveSettings, upsertReconcileItem, upsertRelationRow, upsertSkillCuratorRunRow, upsertSkillRow, upsertSource, upsertSourceItem, upsertStandingIntentRow, upsertSuggestion, upsertSyncConflict, upsertSyncPeer, upsertTask, upsertTaskEdgeRow, upsertTaskFollowUp, upsertTaskLease, upsertTaskProposal, upsertThreadSubscriptionRow, upsertWatchdogEventRow, zeroCounts
} from "./mappers.ts";

export class ContextStore extends TaskStore {
  createHandoff(handoff: HandoffRecord): HandoffRecord {
    this.db.prepare(
      `INSERT INTO handoffs
       (id, task_id, from_run_id, to_run_id, from_executor, to_executor, generation,
        source_cursor, status, reason_code, diagnosis_json, packet_json, verification_json,
        artifact_ref, context_watermark_seq, initiated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      handoff.id,
      handoff.taskId,
      handoff.fromRunId,
      handoff.toRunId,
      handoff.fromExecutor,
      handoff.toExecutor,
      handoff.generation,
      handoff.sourceCursor,
      handoff.status,
      handoff.reasonCode,
      handoff.diagnosis ? JSON.stringify(handoff.diagnosis) : null,
      handoff.packet ? JSON.stringify(handoff.packet) : null,
      handoff.verification ? JSON.stringify(handoff.verification) : null,
      handoff.artifactRef,
      handoff.contextWatermarkSeq,
      handoff.initiatedBy,
      handoff.createdAt,
      handoff.updatedAt
    );
    return handoff;
  }

  updateHandoff(id: string, patch: Partial<Pick<HandoffRecord, "toRunId" | "status" | "diagnosis" | "packet" | "verification" | "artifactRef" | "updatedAt">>): HandoffRecord | null {
    const current = this.getHandoff(id);
    if (!current) return null;
    const next: HandoffRecord = { ...current, ...patch };
    this.db.prepare(
      `UPDATE handoffs SET to_run_id = ?, status = ?, diagnosis_json = ?, packet_json = ?,
       verification_json = ?, artifact_ref = ?, updated_at = ? WHERE id = ?`
    ).run(
      next.toRunId,
      next.status,
      next.diagnosis ? JSON.stringify(next.diagnosis) : null,
      next.packet ? JSON.stringify(next.packet) : null,
      next.verification ? JSON.stringify(next.verification) : null,
      next.artifactRef,
      next.updatedAt,
      id
    );
    return next;
  }

  getHandoff(id: string): HandoffRecord | null {
    const row = this.db.prepare("SELECT * FROM handoffs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToHandoff(row) : null;
  }

  listHandoffs(taskId: string): HandoffRecord[] {
    return (this.db.prepare("SELECT * FROM handoffs WHERE task_id = ? ORDER BY created_at ASC").all(taskId) as DbRow[]).map(rowToHandoff);
  }

  createDelegationJob(job: DelegationJob): DelegationJob {
    this.db.prepare(
      `INSERT INTO delegation_jobs
       (id, parent_task_id, parent_run_id, child_task_id, child_run_id, goal_slice,
        target_executor, context_pack_ref, context_pack_json, workspace_policy,
        permissions_json, tool_policy_json, network_policy_json, budget_json, deadline,
        result_schema_ref, status, depth, idempotency_key, lease_owner, lease_expires_at,
        attempt, result_json, verification_json, failure_json, cancel_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         parent_task_id = excluded.parent_task_id,
         parent_run_id = excluded.parent_run_id,
         child_task_id = excluded.child_task_id,
         child_run_id = excluded.child_run_id,
         goal_slice = excluded.goal_slice,
         target_executor = excluded.target_executor,
         context_pack_ref = excluded.context_pack_ref,
         context_pack_json = excluded.context_pack_json,
         workspace_policy = excluded.workspace_policy,
         permissions_json = excluded.permissions_json,
         tool_policy_json = excluded.tool_policy_json,
         network_policy_json = excluded.network_policy_json,
         budget_json = excluded.budget_json,
         deadline = excluded.deadline,
         result_schema_ref = excluded.result_schema_ref,
         status = excluded.status,
         depth = excluded.depth,
         idempotency_key = excluded.idempotency_key,
         lease_owner = excluded.lease_owner,
         lease_expires_at = excluded.lease_expires_at,
         attempt = excluded.attempt,
         result_json = excluded.result_json,
         verification_json = excluded.verification_json,
         failure_json = excluded.failure_json,
         cancel_reason = excluded.cancel_reason,
         updated_at = excluded.updated_at`
    ).run(
      job.id,
      job.parentTaskId,
      job.parentRunId,
      job.childTaskId,
      job.childRunId,
      job.goalSlice,
      job.targetExecutor,
      job.contextPackRef,
      JSON.stringify(job.contextPack),
      job.workspacePolicy,
      JSON.stringify(job.permissions),
      JSON.stringify(job.toolPolicy),
      JSON.stringify(job.networkPolicy),
      JSON.stringify(job.budget),
      job.deadline,
      job.resultSchemaRef,
      job.status,
      job.depth,
      job.idempotencyKey,
      job.lease?.owner ?? null,
      job.lease?.expiresAt ?? null,
      job.attempt,
      job.result ? JSON.stringify(job.result) : null,
      job.verification ? JSON.stringify(job.verification) : null,
      job.failure ? JSON.stringify(job.failure) : null,
      job.cancelReason,
      job.createdAt,
      job.updatedAt
    );
    return job;
  }

  updateDelegationJob(id: string, patch: Partial<Omit<DelegationJob, "id" | "createdAt">>): DelegationJob | null {
    const current = this.getDelegationJob(id);
    if (!current) return null;
    const next: DelegationJob = { ...current, ...patch, id: current.id, createdAt: current.createdAt };
    this.db.prepare(
      `UPDATE delegation_jobs SET parent_task_id = ?, parent_run_id = ?, child_task_id = ?,
       child_run_id = ?, goal_slice = ?, target_executor = ?, context_pack_ref = ?,
       context_pack_json = ?, workspace_policy = ?, permissions_json = ?, tool_policy_json = ?,
       network_policy_json = ?, budget_json = ?, deadline = ?, result_schema_ref = ?, status = ?,
       depth = ?, idempotency_key = ?, lease_owner = ?, lease_expires_at = ?, attempt = ?,
       result_json = ?, verification_json = ?, failure_json = ?, cancel_reason = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      next.parentTaskId,
      next.parentRunId,
      next.childTaskId,
      next.childRunId,
      next.goalSlice,
      next.targetExecutor,
      next.contextPackRef,
      JSON.stringify(next.contextPack),
      next.workspacePolicy,
      JSON.stringify(next.permissions),
      JSON.stringify(next.toolPolicy),
      JSON.stringify(next.networkPolicy),
      JSON.stringify(next.budget),
      next.deadline,
      next.resultSchemaRef,
      next.status,
      next.depth,
      next.idempotencyKey,
      next.lease?.owner ?? null,
      next.lease?.expiresAt ?? null,
      next.attempt,
      next.result ? JSON.stringify(next.result) : null,
      next.verification ? JSON.stringify(next.verification) : null,
      next.failure ? JSON.stringify(next.failure) : null,
      next.cancelReason,
      next.updatedAt,
      id
    );
    return next;
  }

  getDelegationJob(id: string): DelegationJob | null {
    const row = this.db.prepare("SELECT * FROM delegation_jobs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToDelegationJob(row) : null;
  }

  getDelegationJobByIdempotencyKey(idempotencyKey: string): DelegationJob | null {
    const row = this.db.prepare("SELECT * FROM delegation_jobs WHERE idempotency_key = ?").get(idempotencyKey) as DbRow | undefined;
    return row ? rowToDelegationJob(row) : null;
  }

  getDelegationJobByChildTask(childTaskId: string): DelegationJob | null {
    const row = this.db.prepare("SELECT * FROM delegation_jobs WHERE child_task_id = ?").get(childTaskId) as DbRow | undefined;
    return row ? rowToDelegationJob(row) : null;
  }

  listDelegationJobs(parentTaskId: string): DelegationJob[] {
    return (this.db.prepare("SELECT * FROM delegation_jobs WHERE parent_task_id = ? ORDER BY created_at ASC").all(parentTaskId) as DbRow[]).map(rowToDelegationJob);
  }

  listActiveDelegationJobs(): DelegationJob[] {
    return (this.db.prepare(
      "SELECT * FROM delegation_jobs WHERE status IN ('queued','leased','running','awaiting_verification') ORDER BY created_at ASC"
    ).all() as DbRow[]).map(rowToDelegationJob);
  }

  listDelegationJobsByStatus(status: string): DelegationJob[] {
    return (this.db.prepare("SELECT * FROM delegation_jobs WHERE status = ? ORDER BY created_at ASC").all(status) as DbRow[]).map(rowToDelegationJob);
  }

  getChannelDelivery(channel: string, externalId: string, direction: string): ChannelDeliveryRecord | null {
    const row = this.db.prepare(
      "SELECT * FROM channel_deliveries WHERE channel = ? AND external_id = ? AND direction = ?"
    ).get(channel, externalId, direction) as DbRow | undefined;
    return row ? rowToChannelDelivery(row) : null;
  }

  createChannelDelivery(delivery: ChannelDeliveryRecord): ChannelDeliveryRecord {
    this.db.prepare(
      `INSERT INTO channel_deliveries
       (id, channel, external_id, thread_key, direction, idempotency_key, generation, status,
        payload_json, attempt_count, last_error, last_attempt_at, processed_at, effect_id,
        receipt_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      delivery.id,
      delivery.channel,
      delivery.externalId,
      delivery.threadKey,
      delivery.direction,
      delivery.idempotencyKey,
      delivery.generation,
      delivery.status,
      JSON.stringify(delivery.payload),
      delivery.attemptCount,
      delivery.lastError,
      delivery.lastAttemptAt,
      delivery.processedAt,
      delivery.effectId,
      delivery.receipt ? JSON.stringify(delivery.receipt) : null,
      delivery.createdAt,
      delivery.updatedAt
    );
    return delivery;
  }

  updateChannelDelivery(id: string, patch: Partial<Omit<ChannelDeliveryRecord, "id" | "createdAt">>): ChannelDeliveryRecord | null {
    const current = this.getChannelDeliveryById(id);
    if (!current) return null;
    const next: ChannelDeliveryRecord = { ...current, ...patch, id: current.id, createdAt: current.createdAt };
    this.db.prepare(
      `UPDATE channel_deliveries SET channel = ?, external_id = ?, thread_key = ?, direction = ?,
       idempotency_key = ?, generation = ?, status = ?, payload_json = ?, attempt_count = ?,
       last_error = ?, last_attempt_at = ?, processed_at = ?, effect_id = ?, receipt_json = ?,
       updated_at = ? WHERE id = ?`
    ).run(
      next.channel,
      next.externalId,
      next.threadKey,
      next.direction,
      next.idempotencyKey,
      next.generation,
      next.status,
      JSON.stringify(next.payload),
      next.attemptCount,
      next.lastError,
      next.lastAttemptAt,
      next.processedAt,
      next.effectId,
      next.receipt ? JSON.stringify(next.receipt) : null,
      next.updatedAt,
      id
    );
    return next;
  }

  getChannelDeliveryById(id: string): ChannelDeliveryRecord | null {
    const row = this.db.prepare("SELECT * FROM channel_deliveries WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToChannelDelivery(row) : null;
  }

  listChannelDeliveries(channel: string, threadKey?: string): ChannelDeliveryRecord[] {
    const rows = threadKey
      ? this.db.prepare("SELECT * FROM channel_deliveries WHERE channel = ? AND thread_key = ? ORDER BY created_at ASC").all(channel, threadKey)
      : this.db.prepare("SELECT * FROM channel_deliveries WHERE channel = ? ORDER BY created_at ASC").all(channel);
    return (rows as DbRow[]).map(rowToChannelDelivery);
  }

  getChannelCursor(channel: string, threadKey: string): ChannelCursor | null {
    const row = this.db.prepare(
      "SELECT * FROM channel_cursors WHERE channel = ? AND thread_key = ?"
    ).get(channel, threadKey) as DbRow | undefined;
    return row ? rowToChannelCursor(row) : null;
  }

  setChannelCursor(cursor: ChannelCursor): ChannelCursor {
    this.db.prepare(
      `INSERT INTO channel_cursors (channel, thread_key, generation, cursor, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(channel, thread_key) DO UPDATE SET
         generation = excluded.generation, cursor = excluded.cursor, updated_at = excluded.updated_at`
    ).run(cursor.channel, cursor.threadKey, cursor.generation, cursor.cursor, cursor.updatedAt);
    return cursor;
  }

  getContextSettings(): ContextSettings {
    const row = this.db.prepare("SELECT * FROM context_settings WHERE id = 1").get() as DbRow | undefined;
    if (!row) return { ...DEFAULT_CONTEXT_SETTINGS };
    try {
      return { ...DEFAULT_CONTEXT_SETTINGS, ...JSON.parse(String(row.settings_json)), updatedAt: String(row.updated_at) };
    } catch {
      return { ...DEFAULT_CONTEXT_SETTINGS };
    }
  }

  setContextSettings(settings: ContextSettings): ContextSettings {
    const updatedAt = settings.updatedAt ?? new Date().toISOString();
    const next = { ...settings, updatedAt };
    this.db.prepare(
      "INSERT INTO context_settings (id, settings_json, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at"
    ).run(JSON.stringify(next), updatedAt);
    return next;
  }

  deleteTaskContext(taskId: string): { deletedItems: number; deletedHandoffs: number } {
    const result = this.db.prepare("DELETE FROM context_items WHERE task_id = ?").run(taskId);
    const handoffs = this.db.prepare("DELETE FROM handoffs WHERE task_id = ?").run(taskId);
    this.db.prepare("DELETE FROM task_context_state WHERE task_id = ?").run(taskId);
    return { deletedItems: Number(result.changes), deletedHandoffs: Number(handoffs.changes) };
  }

  listContextContentRefs(taskId: string): string[] {
    const rows = this.db.prepare("SELECT DISTINCT content_ref FROM context_items WHERE task_id = ? AND content_ref IS NOT NULL").all(taskId) as DbRow[];
    return rows.map((row) => String(row.content_ref));
  }

  countContextContentRef(contentRef: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS total FROM context_items WHERE content_ref = ?").get(contentRef) as DbRow | undefined;
    return row ? Number(row.total) : 0;
  }

}


