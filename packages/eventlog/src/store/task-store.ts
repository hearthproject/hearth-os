import { HearthStoreBase } from "./base-store.ts";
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

export class TaskStore extends HearthStoreBase {
  getTask(id: string, options: { includeDeleted?: boolean } = {}): TaskRecord | null {
    const row = this.db.prepare(
      options.includeDeleted
        ? "SELECT * FROM tasks WHERE id = ?"
        : "SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL"
    ).get(id) as DbRow | undefined;
    return row ? rowToTask(row) : null;
  }

  getTaskByExternalRef(externalRef: string, options: { includeDeleted?: boolean } = {}): TaskRecord | null {
    const row = this.db.prepare(
      options.includeDeleted
        ? "SELECT * FROM tasks WHERE external_ref = ?"
        : "SELECT * FROM tasks WHERE external_ref = ? AND deleted_at IS NULL"
    ).get(externalRef) as DbRow | undefined;
    return row ? rowToTask(row) : null;
  }

  listTasks(options: { includeDeleted?: boolean } = {}): TaskRecord[] {
    return (this.db.prepare(
      options.includeDeleted
        ? "SELECT * FROM tasks ORDER BY created_at DESC"
        : "SELECT * FROM tasks WHERE deleted_at IS NULL ORDER BY created_at DESC"
    ).all() as DbRow[]).map(rowToTask);
  }

  getGoal(goalId: string): GoalContract | null {
    const row = this.db.prepare("SELECT * FROM goals WHERE id = ?").get(goalId) as DbRow | undefined;
    return row ? rowToGoal(row) : null;
  }

  listGoals(options: { conversationId?: string | null; projectId?: string | null; includeTerminal?: boolean } = {}): GoalContract[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (options.conversationId) {
      clauses.push("conversation_id = ?");
      params.push(options.conversationId);
    }
    if (options.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    if (!options.includeTerminal) {
      clauses.push("current_state NOT IN ('done', 'failed', 'cancelled')");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return (this.db.prepare(`SELECT * FROM goals ${where} ORDER BY updated_at DESC`).all(...params) as DbRow[])
      .map(rowToGoal);
  }

  listTasksForGoal(goalId: string): TaskRecord[] {
    return (this.db.prepare("SELECT * FROM tasks WHERE goal_id = ? AND deleted_at IS NULL ORDER BY created_at ASC")
      .all(goalId) as DbRow[]).map(rowToTask);
  }

  getPlan(planId: string): PlanRecord | null {
    const row = this.db.prepare("SELECT * FROM plans WHERE id = ?").get(planId) as DbRow | undefined;
    return row ? rowToPlan(row) : null;
  }

  listPlans(options: { conversationId?: string | null; projectId?: string | null; includeTerminal?: boolean } = {}): PlanRecord[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (options.conversationId) {
      clauses.push("conversation_id = ?");
      params.push(options.conversationId);
    }
    if (options.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    if (!options.includeTerminal) {
      clauses.push("stage NOT IN ('completed', 'cancelled')");
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return (this.db.prepare(`SELECT * FROM plans ${where} ORDER BY updated_at DESC`).all(...params) as DbRow[])
      .map(rowToPlan);
  }

  listTasksForPlan(planId: string): TaskRecord[] {
    return (this.db.prepare("SELECT * FROM tasks WHERE plan_id = ? AND deleted_at IS NULL ORDER BY created_at ASC")
      .all(planId) as DbRow[]).map(rowToTask);
  }

  upsertPlan(plan: PlanRecord): PlanRecord {
    upsertPlanRow(this.db, plan);
    return plan;
  }

  getGoalRound(goalId: string, index: number): GoalRoundRecord | null {
    const row = this.db.prepare("SELECT * FROM goal_rounds WHERE goal_id = ? AND round_index = ?")
      .get(goalId, index) as DbRow | undefined;
    return row ? rowToGoalRound(row) : null;
  }

  latestGoalRound(goalId: string): GoalRoundRecord | null {
    const row = this.db.prepare("SELECT * FROM goal_rounds WHERE goal_id = ? ORDER BY round_index DESC LIMIT 1")
      .get(goalId) as DbRow | undefined;
    return row ? rowToGoalRound(row) : null;
  }

  listGoalRounds(goalId: string): GoalRoundRecord[] {
    return (this.db.prepare("SELECT * FROM goal_rounds WHERE goal_id = ? ORDER BY round_index ASC")
      .all(goalId) as DbRow[]).map(rowToGoalRound);
  }

  upsertGoalRound(round: GoalRoundRecord): GoalRoundRecord {
    upsertGoalRoundRow(this.db, round);
    return round;
  }

  latestGoalCompletionReport(goalId: string): GoalCompletionReport | null {
    const row = this.db.prepare("SELECT * FROM goal_completion_reports WHERE goal_id = ? ORDER BY checked_at DESC LIMIT 1")
      .get(goalId) as DbRow | undefined;
    return row ? rowToGoalCompletionReport(row) : null;
  }

  listGoalCompletionReports(goalId: string): GoalCompletionReport[] {
    return (this.db.prepare("SELECT * FROM goal_completion_reports WHERE goal_id = ? ORDER BY checked_at DESC")
      .all(goalId) as DbRow[]).map(rowToGoalCompletionReport);
  }

  createConversation(
    title: string,
    settings: ConversationSettings = defaultConversationSettings(),
    projectId: string | null = null
  ): ConversationRecord {
    const now = new Date().toISOString();
    const conversation: ConversationRecord = {
      id: randomUUID(), title: title.trim() || "新对话", createdAt: now, updatedAt: now,
      settings: mergeConversationSettings(defaultConversationSettings(), settings),
      projectId: projectId ?? null
    };
    this.db.prepare(
      "INSERT INTO conversations (id, title, created_at, updated_at, settings_json, project_id) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(
      conversation.id, conversation.title, conversation.createdAt, conversation.updatedAt,
      JSON.stringify(conversation.settings), conversation.projectId ?? null
    );
    return conversation;
  }

  listConversations(options: { includeDeleted?: boolean } = {}): ConversationRecord[] {
    // Anchor the sidebar to when a conversation started, not when its latest
    // message or title landed. Replying to an old conversation must not
    // reshuffle the list.
    const firstUserMessage = `(
      SELECT conversation_id, MIN(created_at) AS first_message_at
      FROM chat_messages
      WHERE role = 'user'
      GROUP BY conversation_id
    )`;
    return (this.db.prepare(
      options.includeDeleted
        ? `SELECT c.* FROM conversations c
           LEFT JOIN ${firstUserMessage} first ON first.conversation_id = c.id
           ORDER BY COALESCE(first.first_message_at, c.created_at) DESC, c.created_at DESC`
        : `SELECT c.* FROM conversations c
           LEFT JOIN ${firstUserMessage} first ON first.conversation_id = c.id
           WHERE c.deleted_at IS NULL
           ORDER BY COALESCE(first.first_message_at, c.created_at) DESC, c.created_at DESC`
    ).all() as DbRow[])
      .map(rowToConversation);
  }

  getConversation(id: string, options: { includeDeleted?: boolean } = {}): ConversationRecord | null {
    const row = this.db.prepare(
      options.includeDeleted
        ? "SELECT * FROM conversations WHERE id = ?"
        : "SELECT * FROM conversations WHERE id = ? AND deleted_at IS NULL"
    ).get(id) as DbRow | undefined;
    return row ? rowToConversation(row) : null;
  }

  renameConversation(id: string, title: string): ConversationRecord | null {
    const clean = title.trim().slice(0, 120);
    if (!clean) return this.getConversation(id);
    this.db.prepare("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?")
      .run(clean, new Date().toISOString(), id);
    return this.getConversation(id);
  }

  updateConversationSettings(id: string, patch: ConversationSettingsPatch): ConversationRecord | null {
    const current = this.getConversation(id);
    if (!current) return null;
    const settings = mergeConversationSettings(current.settings, patch);
    this.db.prepare("UPDATE conversations SET settings_json = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(settings), new Date().toISOString(), id);
    return this.getConversation(id);
  }

  deleteConversation(id: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM chat_messages WHERE conversation_id = ?").run(id);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  softDeleteConversation(id: string): { batchId: string; deletedAt: string; taskIds: string[] } | null {
    const conversation = this.getConversation(id);
    if (!conversation) return null;
    const batchId = randomUUID();
    const deletedAt = new Date().toISOString();
    const taskIds = (this.db.prepare(
      "SELECT id FROM tasks WHERE conversation_id = ? AND deleted_at IS NULL"
    ).all(id) as DbRow[]).map((row) => String(row.id));
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(
        "UPDATE conversations SET deleted_at = ?, trash_batch_id = ?, updated_at = ? WHERE id = ?"
      ).run(deletedAt, batchId, deletedAt, id);
      this.db.prepare(
        "UPDATE tasks SET deleted_at = ?, trash_batch_id = ?, updated_at = ? WHERE conversation_id = ? AND deleted_at IS NULL"
      ).run(deletedAt, batchId, deletedAt, id);
      this.db.exec("COMMIT");
      return { batchId, deletedAt, taskIds };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  softDeleteTask(id: string): { batchId: string; deletedAt: string } | null {
    const task = this.getTask(id);
    if (!task) return null;
    const batchId = randomUUID();
    const deletedAt = new Date().toISOString();
    this.db.prepare(
      "UPDATE tasks SET deleted_at = ?, trash_batch_id = ?, updated_at = ? WHERE id = ?"
    ).run(deletedAt, batchId, deletedAt, id);
    return { batchId, deletedAt };
  }

  restoreConversation(id: string): { conversation: ConversationRecord; taskIds: string[] } | null {
    const deleted = this.getConversation(id, { includeDeleted: true });
    if (!deleted || !deleted.deletedAt) return null;
    const restoredAt = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(
        "UPDATE conversations SET deleted_at = NULL, trash_batch_id = NULL, updated_at = ? WHERE id = ?"
      ).run(restoredAt, id);
      const taskIds = (this.db.prepare(
        "SELECT id FROM tasks WHERE conversation_id = ? AND deleted_at IS NOT NULL"
      ).all(id) as DbRow[]).map((row) => String(row.id));
      this.db.prepare(
        "UPDATE tasks SET deleted_at = NULL, trash_batch_id = NULL, updated_at = ? WHERE conversation_id = ? AND deleted_at IS NOT NULL"
      ).run(restoredAt, id);
      this.db.exec("COMMIT");
      return { conversation: this.getConversation(id)!, taskIds };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  restoreTask(id: string): { task: TaskRecord; conversationId: string | null } | null {
    const deleted = this.getTask(id, { includeDeleted: true });
    if (!deleted || !deleted.deletedAt) return null;
    const restoredAt = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(
        "UPDATE tasks SET deleted_at = NULL, trash_batch_id = NULL, updated_at = ? WHERE id = ?"
      ).run(restoredAt, id);
      if (deleted.conversationId) {
        this.db.prepare(
          "UPDATE conversations SET deleted_at = NULL, trash_batch_id = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL"
        ).run(restoredAt, deleted.conversationId);
      }
      this.db.exec("COMMIT");
      return { task: this.getTask(id)!, conversationId: deleted.conversationId ?? null };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listTrash(kind: TrashKind | "all" = "all", olderThanDays: number | null = null): TrashItem[] {
    const cutoff = olderThanDays === null
      ? null
      : new Date(Date.now() - Math.max(1, olderThanDays) * 24 * 60 * 60_000).toISOString();
    const items: TrashItem[] = [];
    if (kind === "all" || kind === "conversation") {
      for (const conversation of this.listConversations({ includeDeleted: true })) {
        if (!conversation.deletedAt) continue;
        if (cutoff && conversation.deletedAt >= cutoff) continue;
        items.push({
          kind: "conversation",
          id: conversation.id,
          title: conversation.title,
          deletedAt: conversation.deletedAt,
          trashBatchId: conversation.trashBatchId ?? null,
          status: null,
          conversationId: conversation.id
        });
      }
    }
    if (kind === "all" || kind === "task") {
      for (const task of this.listTasks({ includeDeleted: true })) {
        if (!task.deletedAt) continue;
        if (cutoff && task.deletedAt >= cutoff) continue;
        items.push({
          kind: "task",
          id: task.id,
          title: task.title,
          deletedAt: task.deletedAt,
          trashBatchId: task.trashBatchId ?? null,
          status: task.status,
          conversationId: task.conversationId ?? null
        });
      }
    }
    return items.sort((left, right) => right.deletedAt.localeCompare(left.deletedAt));
  }

  purgeTask(id: string): boolean {
    const task = this.getTask(id, { includeDeleted: true });
    if (!task || !task.deletedAt) return false;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.purgeTaskRecord(id);
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  purgeConversation(id: string): string[] {
    const conversation = this.getConversation(id, { includeDeleted: true });
    if (!conversation || !conversation.deletedAt) return [];
    const taskIds = (this.db.prepare("SELECT id FROM tasks WHERE conversation_id = ?").all(id) as DbRow[])
      .map((row) => String(row.id));
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const taskId of taskIds) this.purgeTaskRecord(taskId);
      this.deleteRowsByColumn("conversation_id", id);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
      this.db.exec("COMMIT");
      return taskIds;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listAllChatMessages(): ChatMessageRecord[] {
    return (this.db.prepare("SELECT * FROM chat_messages ORDER BY rowid ASC").all() as DbRow[])
      .map(rowToChatMessage);
  }

  listChatMessagesByTaskId(taskId: string): ChatMessageRecord[] {
    return (this.db.prepare("SELECT * FROM chat_messages WHERE task_id = ? ORDER BY rowid ASC").all(taskId) as DbRow[])
      .map(rowToChatMessage);
  }

  listAttachmentIdsInUse(): string[] {
    const ids = new Set<string>();
    for (const message of this.listAllChatMessages()) {
      for (const attachment of message.attachments) ids.add(attachment.id);
    }
    return [...ids];
  }

  private purgeTaskRecord(id: string): void {
    this.deleteRowsByColumn("task_id", id);
    this.db.prepare("DELETE FROM task_edges WHERE parent_task_id = ? OR child_task_id = ?").run(id, id);
    this.db.prepare("UPDATE scheduled_jobs SET last_task_id = NULL WHERE last_task_id = ?").run(id);
    this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
  }

  private deleteRowsByColumn(column: string, value: string): void {
    const tables = this.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    ).all() as DbRow[];
    for (const table of tables) {
      const name = String(table.name);
      const columns = this.db.prepare(`PRAGMA table_info("${name.replaceAll('"', '""')}")`).all() as DbRow[];
      if (!columns.some((item) => String(item.name) === column)) continue;
      this.db.prepare(`DELETE FROM "${name.replaceAll('"', '""')}" WHERE "${column}" = ?`).run(value);
    }
  }

  listChatMessages(conversationId: string): ChatMessageRecord[] {
    return (this.db.prepare(
      "SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY rowid ASC"
    ).all(conversationId) as DbRow[]).map(rowToChatMessage);
  }

  listChatMessagesAfter(conversationId: string, afterMessageId: string | null): ChatMessageRecord[] {
    if (!afterMessageId) return this.listChatMessages(conversationId);
    return (this.db.prepare(
      `SELECT * FROM chat_messages
       WHERE conversation_id = ? AND rowid > (
         SELECT rowid FROM chat_messages WHERE conversation_id = ? AND id = ?
       )
       ORDER BY rowid ASC`
    ).all(conversationId, conversationId, afterMessageId) as DbRow[]).map(rowToChatMessage);
  }

  listTasksByConversation(conversationId: string): TaskRecord[] {
    return (this.db.prepare(
      "SELECT * FROM tasks WHERE conversation_id = ? AND deleted_at IS NULL ORDER BY created_at ASC"
    ).all(conversationId) as DbRow[]).map(rowToTask);
  }

  getConversationContextState(conversationId: string): ConversationContextState | null {
    const row = this.db.prepare(
      "SELECT * FROM conversation_context_state WHERE conversation_id = ?"
    ).get(conversationId) as DbRow | undefined;
    return row ? rowToConversationContextState(row) : null;
  }

  saveConversationContextState(state: ConversationContextState): ConversationContextState {
    this.db.prepare(
      `INSERT INTO conversation_context_state
        (conversation_id, version, summary, summary_json, first_kept_message_id, last_summarized_at, tokens_before, tokens_after, last_usage_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(conversation_id) DO UPDATE SET
         version=excluded.version,
         summary=excluded.summary,
         summary_json=excluded.summary_json,
         first_kept_message_id=excluded.first_kept_message_id,
         last_summarized_at=excluded.last_summarized_at,
         tokens_before=excluded.tokens_before,
         tokens_after=excluded.tokens_after,
         last_usage_json=excluded.last_usage_json,
         updated_at=excluded.updated_at`
    ).run(
      state.conversationId, state.version, state.summary,
      state.summaryData ? JSON.stringify(state.summaryData) : null,
      state.firstKeptMessageId, state.lastSummarizedAt,
      state.tokensBefore, state.tokensAfter,
      state.lastUsage ? JSON.stringify(state.lastUsage) : null,
      state.updatedAt
    );
    return state;
  }

  appendConversationCompaction(record: ConversationCompactionRecord): ConversationCompactionRecord {
    this.db.prepare(
      `INSERT INTO conversation_compactions
        (id, conversation_id, trigger, status, summary, covered_json, first_kept_message_id, tokens_before, tokens_after, model, usage_json, error, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      record.id, record.conversationId, record.trigger, record.status,
      record.summary, JSON.stringify(record.coveredMessageIds),
      record.firstKeptMessageId, record.tokensBefore, record.tokensAfter,
      record.model, record.usage ? JSON.stringify(record.usage) : null,
      record.error, record.createdAt, record.completedAt
    );
    return record;
  }

  getConversationCompaction(id: string): ConversationCompactionRecord | null {
    const row = this.db.prepare(
      "SELECT * FROM conversation_compactions WHERE id = ?"
    ).get(id) as DbRow | undefined;
    return row ? rowToConversationCompaction(row) : null;
  }

  updateConversationCompaction(
    id: string,
    patch: Partial<Pick<ConversationCompactionRecord, "status" | "summary" | "firstKeptMessageId" | "tokensAfter" | "model" | "usage" | "error" | "completedAt">>
  ): ConversationCompactionRecord | null {
    const current = this.getConversationCompaction(id);
    if (!current) return null;
    const next: ConversationCompactionRecord = { ...current, ...patch };
    this.db.prepare(
      `UPDATE conversation_compactions SET
         status=?, summary=?, first_kept_message_id=?, tokens_after=?, model=?,
         usage_json=?, error=?, completed_at=?
       WHERE id=?`
    ).run(
      next.status, next.summary, next.firstKeptMessageId, next.tokensAfter,
      next.model, next.usage ? JSON.stringify(next.usage) : null, next.error, next.completedAt, id
    );
    return next;
  }

  listConversationCompactions(conversationId: string, limit = 50): ConversationCompactionRecord[] {
    return (this.db.prepare(
      "SELECT * FROM conversation_compactions WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?"
    ).all(conversationId, limit) as DbRow[]).map(rowToConversationCompaction);
  }

  createChatMessage(message: ChatMessageRecord): ChatMessageRecord {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(
        `INSERT INTO chat_messages (id, conversation_id, role, content, task_id, attachments_json, created_at, kind, task_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        message.id, message.conversationId, message.role, message.content,
        message.taskId, JSON.stringify(message.attachments), message.createdAt,
        message.kind ?? "text", message.taskStatus ?? null
      );
      this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
        .run(message.createdAt, message.conversationId);
      this.db.exec("COMMIT");
      return message;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  upsertTaskStatusMessage(message: ChatMessageRecord): { message: ChatMessageRecord; created: boolean } {
    if (message.kind !== "task_status" || !message.taskId) return { message: this.createChatMessage(message), created: true };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db.prepare(
        "SELECT * FROM chat_messages WHERE conversation_id = ? AND task_id = ? AND kind = 'task_status' ORDER BY rowid ASC LIMIT 1"
      ).get(message.conversationId, message.taskId) as DbRow | undefined;
      if (existing) {
        this.db.prepare(
          "UPDATE chat_messages SET content = ?, attachments_json = ?, created_at = ?, task_status = ? WHERE id = ?"
        ).run(message.content, JSON.stringify(message.attachments), message.createdAt, message.taskStatus ?? null, String(existing.id));
        this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(message.createdAt, message.conversationId);
        this.db.exec("COMMIT");
        return {
          message: {
            ...message,
            id: String(existing.id)
          },
          created: false
        };
      }
      this.db.prepare(
        `INSERT INTO chat_messages (id, conversation_id, role, content, task_id, attachments_json, created_at, kind, task_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        message.id, message.conversationId, message.role, message.content,
        message.taskId, JSON.stringify(message.attachments), message.createdAt,
        message.kind, message.taskStatus ?? null
      );
      this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(message.createdAt, message.conversationId);
      this.db.exec("COMMIT");
      return { message, created: true };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createSchedule(schedule: ScheduleRecord): ScheduleRecord {
    this.db.prepare(
      `INSERT INTO scheduled_jobs (id, name, prompt, cron, timezone, enabled, conversation_id, executor_id,
         approval_mode, task_kind, next_run_at, last_run_at, last_task_id, last_status,
         catch_up_policy, catch_up_max_runs, priority, failure_count, cooldown_until, delete_after_run,
         paused_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      schedule.id, schedule.name, schedule.prompt, schedule.cron, schedule.timezone,
      schedule.enabled ? 1 : 0, schedule.conversationId, schedule.executorId, schedule.approvalMode,
      schedule.taskKind, schedule.nextRunAt, schedule.lastRunAt, schedule.lastTaskId, schedule.lastStatus,
      schedule.catchUpPolicy, schedule.catchUpMaxRuns, schedule.priority, schedule.failureCount,
      schedule.cooldownUntil, schedule.deleteAfterRun ? 1 : 0, schedule.pausedReason,
      schedule.createdAt, schedule.updatedAt
    );
    return schedule;
  }

  listSchedules(): ScheduleRecord[] {
    return (this.db.prepare("SELECT * FROM scheduled_jobs ORDER BY created_at DESC").all() as DbRow[]).map(rowToSchedule);
  }

  getSchedule(id: string): ScheduleRecord | null {
    const row = this.db.prepare("SELECT * FROM scheduled_jobs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSchedule(row) : null;
  }

  updateSchedule(id: string, patch: Partial<Omit<ScheduleRecord, "id" | "createdAt">>): ScheduleRecord | null {
    const current = this.getSchedule(id);
    if (!current) return null;
    const next: ScheduleRecord = { ...current, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    this.db.prepare(
      `UPDATE scheduled_jobs SET name = ?, prompt = ?, cron = ?, timezone = ?, enabled = ?, conversation_id = ?,
         executor_id = ?, approval_mode = ?, task_kind = ?, next_run_at = ?, last_run_at = ?, last_task_id = ?,
         last_status = ?, catch_up_policy = ?, catch_up_max_runs = ?, priority = ?, failure_count = ?,
         cooldown_until = ?, delete_after_run = ?, paused_reason = ?, updated_at = ? WHERE id = ?`
    ).run(
      next.name, next.prompt, next.cron, next.timezone, next.enabled ? 1 : 0, next.conversationId,
      next.executorId, next.approvalMode, next.taskKind, next.nextRunAt, next.lastRunAt, next.lastTaskId,
      next.lastStatus, next.catchUpPolicy, next.catchUpMaxRuns, next.priority, next.failureCount,
      next.cooldownUntil, next.deleteAfterRun ? 1 : 0, next.pausedReason, next.updatedAt, id
    );
    return this.getSchedule(id);
  }

  deleteSchedule(id: string): boolean {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM scheduled_job_runs WHERE schedule_id = ?").run(id);
      const result = this.db.prepare("DELETE FROM scheduled_jobs WHERE id = ?").run(id);
      this.db.exec("COMMIT");
      return Number(result.changes) > 0;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  createScheduleRun(run: ScheduleRunRecord): ScheduleRunRecord | null {
    const existing = this.db.prepare(
      "SELECT * FROM scheduled_job_runs WHERE schedule_id = ? AND scheduled_for = ?"
    ).get(run.scheduleId, run.scheduledFor) as DbRow | undefined;
    if (existing) return null;
    this.db.prepare(
      `INSERT INTO scheduled_job_runs (id, schedule_id, scheduled_for, task_id, effect_id, idempotency_key,
         attempt, failure_class, receipt_json, status, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      run.id, run.scheduleId, run.scheduledFor, run.taskId, run.effectId, run.idempotencyKey,
      run.attempt, run.failureClass, run.receipt ? JSON.stringify(run.receipt) : null,
      run.status, run.error, run.createdAt, run.updatedAt
    );
    return run;
  }

  updateScheduleRun(
    id: string,
    patch: Partial<Pick<ScheduleRunRecord,
      "taskId" | "effectId" | "idempotencyKey" | "attempt" | "failureClass" | "receipt" | "status" | "error">>
  ): ScheduleRunRecord | null {
    const current = this.getScheduleRun(id);
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    this.db.prepare(
      `UPDATE scheduled_job_runs SET task_id = ?, effect_id = ?, idempotency_key = ?, attempt = ?,
         failure_class = ?, receipt_json = ?, status = ?, error = ?, updated_at = ? WHERE id = ?`
    ).run(
      next.taskId, next.effectId, next.idempotencyKey, next.attempt, next.failureClass,
      next.receipt ? JSON.stringify(next.receipt) : null, next.status, next.error, next.updatedAt, id
    );
    return next;
  }

  getScheduleRun(id: string): ScheduleRunRecord | null {
    const row = this.db.prepare("SELECT * FROM scheduled_job_runs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToScheduleRun(row) : null;
  }

  listScheduleRuns(scheduleId: string, limit = 50): ScheduleRunRecord[] {
    return (this.db.prepare(
      "SELECT * FROM scheduled_job_runs WHERE schedule_id = ? ORDER BY scheduled_for DESC LIMIT ?"
    ).all(scheduleId, limit) as DbRow[]).map(rowToScheduleRun);
  }

  listScheduleRunByTask(taskId: string): ScheduleRunRecord | null {
    const row = this.db.prepare("SELECT * FROM scheduled_job_runs WHERE task_id = ? LIMIT 1").get(taskId) as DbRow | undefined;
    return row ? rowToScheduleRun(row) : null;
  }

  getRun(id: string): RunRecord | null {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToRun(row) : null;
  }

  listRuns(taskId: string): RunRecord[] {
    return (this.db.prepare("SELECT * FROM runs WHERE task_id = ? ORDER BY created_at ASC").all(taskId) as DbRow[]).map(rowToRun);
  }

  getTaskProposal(id: string): TaskProposalRecord | null {
    const row = this.db.prepare("SELECT * FROM task_proposals WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToTaskProposal(row) : null;
  }

  listTaskProposals(conversationId?: string): TaskProposalRecord[] {
    const rows = conversationId
      ? this.db.prepare("SELECT * FROM task_proposals WHERE conversation_id = ? ORDER BY created_at DESC").all(conversationId)
      : this.db.prepare("SELECT * FROM task_proposals ORDER BY created_at DESC").all();
    return (rows as DbRow[]).map(rowToTaskProposal);
  }

  createTaskProposal(proposal: TaskProposalRecord): TaskProposalRecord {
    upsertTaskProposal(this.db, proposal);
    return proposal;
  }

  updateTaskProposal(id: string, patch: Partial<Pick<TaskProposalRecord, "status" | "decidedAt">>): TaskProposalRecord | null {
    const proposal = this.getTaskProposal(id);
    if (!proposal) return null;
    const next = { ...proposal, ...patch };
    upsertTaskProposal(this.db, next);
    return next;
  }

  getTaskFollowUp(id: string): TaskFollowUpRecord | null {
    const row = this.db.prepare("SELECT * FROM task_follow_ups WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToTaskFollowUp(row) : null;
  }

  listTaskFollowUps(taskId: string, status?: string): TaskFollowUpRecord[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM task_follow_ups WHERE task_id = ? AND status = ? ORDER BY created_at ASC").all(taskId, status)
      : this.db.prepare("SELECT * FROM task_follow_ups WHERE task_id = ? ORDER BY created_at ASC").all(taskId);
    return (rows as DbRow[]).map(rowToTaskFollowUp);
  }

  createTaskFollowUp(record: TaskFollowUpRecord): TaskFollowUpRecord {
    upsertTaskFollowUp(this.db, record);
    return record;
  }

  updateTaskFollowUp(id: string, patch: Partial<Pick<TaskFollowUpRecord, "content" | "status" | "appliedRunId" | "error" | "updatedAt">>): TaskFollowUpRecord | null {
    const current = this.getTaskFollowUp(id);
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
    upsertTaskFollowUp(this.db, next);
    return next;
  }

  createRunCheckpoint(checkpoint: RunCheckpointRecord): RunCheckpointRecord {
    insertRunCheckpoint(this.db, checkpoint);
    return checkpoint;
  }

  listRunCheckpoints(runId: string): RunCheckpointRecord[] {
    return (this.db.prepare("SELECT * FROM run_checkpoints WHERE run_id = ? ORDER BY seq ASC").all(runId) as DbRow[]).map(rowToRunCheckpoint);
  }

  latestRunCheckpoint(runId: string): RunCheckpointRecord | null {
    const row = this.db.prepare("SELECT * FROM run_checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1").get(runId) as DbRow | undefined;
    return row ? rowToRunCheckpoint(row) : null;
  }

  prepareRunOperation(input: NewRunOperation): RunOperationRecord {
    const existing = this.getRunOperation(input.operationId);
    if (existing) {
      if (existing.argsHash !== input.argsHash) {
        throw operationError("OPERATION_ARGS_MISMATCH", `operation ${input.operationId} was prepared with different arguments`);
      }
      return existing;
    }
    const now = input.startedAt ?? new Date().toISOString();
    try {
      this.db.prepare(
        `INSERT INTO run_operations
         (operation_id, run_id, task_id, tool_call_id, tool_name, args_hash, effect, phase,
          attempt, before_digest, workspace_digest, permissions_digest, started_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?, ?, ?, ?, ?)`
      ).run(
        input.operationId,
        input.runId,
        input.taskId,
        input.toolCallId,
        input.toolName,
        input.argsHash,
        input.effect,
        input.attempt ?? 1,
        input.beforeDigest ?? null,
        input.workspaceDigest ?? null,
        input.permissionsDigest ?? null,
        now,
        input.updatedAt ?? now
      );
    } catch (error) {
      const raced = this.getRunOperation(input.operationId);
      if (raced) {
        if (raced.argsHash !== input.argsHash) {
          throw operationError("OPERATION_ARGS_MISMATCH", `operation ${input.operationId} was prepared with different arguments`);
        }
        return raced;
      }
      throw error;
    }
    const created = this.getRunOperation(input.operationId);
    if (!created) throw new Error("run operation insert failed");
    return created;
  }

  dispatchRunOperation(operationId: string, dispatchedAt = new Date().toISOString()): RunOperationRecord {
    const existing = this.getRunOperation(operationId);
    if (!existing) throw operationError("OPERATION_NOT_PREPARED", `operation ${operationId} was not prepared`);
    const update = this.db.prepare(
      "UPDATE run_operations SET phase = 'dispatched', dispatched_at = ?, updated_at = ? WHERE operation_id = ? AND phase = 'prepared'"
    ).run(dispatchedAt, dispatchedAt, operationId);
    if (Number(update.changes) === 0) {
      const current = this.getRunOperation(operationId);
      if (current?.phase === "dispatched") {
        throw operationError("OPERATION_ALREADY_DISPATCHED", `operation ${operationId} is already dispatched`);
      }
      if (current?.phase === "settled" || current?.phase === "unknown") {
        throw operationError("OPERATION_ALREADY_SETTLED", `operation ${operationId} is already ${current.phase}`);
      }
      throw operationError("OPERATION_NOT_PREPARED", `operation ${operationId} was not prepared`);
    }
    return this.getRunOperation(operationId)!;
  }

  settleRunOperation(input: SettleRunOperationInput): RunOperationRecord {
    const existing = this.getRunOperation(input.operationId);
    if (!existing) throw operationError("OPERATION_NOT_PREPARED", `operation ${input.operationId} was not prepared`);
    if (existing.phase === "settled" || existing.phase === "unknown") {
      if (existing.phase === input.phase
        && existing.resultDigest === (input.resultDigest ?? null)
        && existing.errorCode === (input.errorCode ?? null)) {
        return existing;
      }
      throw operationError("OPERATION_SETTLE_MISMATCH", `operation ${input.operationId} is already ${existing.phase} with a different outcome`);
    }
    if (existing.phase === "prepared") {
      throw operationError("OPERATION_NOT_DISPATCHED", `operation ${input.operationId} cannot settle before dispatch`);
    }
    const now = input.settledAt ?? new Date().toISOString();
    const resources = input.resources ?? [];
    const update = this.db.prepare(
      `UPDATE run_operations
       SET phase = ?, settled_at = ?, result_digest = ?, output_ref = ?, error_code = ?,
           effect_ref = ?, receipt_json = ?, cleanup_state = ?, cleanup_attempts = ?,
           resources_json = ?, updated_at = ?
       WHERE operation_id = ? AND phase = 'dispatched'`
    ).run(
      input.phase,
      now,
      input.resultDigest ?? null,
      input.outputRef ?? null,
      input.errorCode ?? null,
      input.effectRef ?? null,
      input.receipt === undefined ? null : JSON.stringify(input.receipt),
      resources.length > 0 ? "pending" : "none",
      resources.length > 0 ? (existing.cleanupAttempts || 0) + 1 : 0,
      resources.length > 0 ? JSON.stringify(resources) : null,
      now,
      input.operationId
    );
    if (Number(update.changes) === 0) {
      throw operationError("OPERATION_NOT_DISPATCHED", `operation ${input.operationId} is not dispatched`);
    }
    return this.getRunOperation(input.operationId)!;
  }

  settleRunOperationCleanup(input: SettleRunOperationCleanupInput): RunOperationRecord {
    const existing = this.getRunOperation(input.operationId);
    if (!existing) throw operationError("OPERATION_NOT_PREPARED", `operation ${input.operationId} was not prepared`);
    if (existing.cleanupState === "confirmed" || existing.cleanupState === "failed") {
      if (existing.cleanupState === input.state) return existing;
      throw operationError(
        "OPERATION_CLEANUP_SETTLED",
        `operation ${input.operationId} cleanup is already ${existing.cleanupState}`
      );
    }
    const now = input.at ?? new Date().toISOString();
    const update = this.db.prepare(
      `UPDATE run_operations
       SET cleanup_state = ?, cleanup_attempts = cleanup_attempts + 1,
           cleanup_error = ?, cleanup_at = ?, updated_at = ?
       WHERE operation_id = ? AND cleanup_state IN ('none', 'pending')`
    ).run(input.state, input.error ?? null, now, now, input.operationId);
    if (Number(update.changes) === 0) {
      throw operationError(
        "OPERATION_CLEANUP_SETTLED",
        `operation ${input.operationId} cleanup is already settled`
      );
    }
    return this.getRunOperation(input.operationId)!;
  }

  getRunOperation(operationId: string): RunOperationRecord | null {
    const row = this.db.prepare("SELECT * FROM run_operations WHERE operation_id = ?").get(operationId) as DbRow | undefined;
    return row ? rowToRunOperation(row) : null;
  }

  listRunOperations(runId: string): RunOperationRecord[] {
    return (this.db.prepare("SELECT * FROM run_operations WHERE run_id = ? ORDER BY started_at ASC").all(runId) as DbRow[])
      .map(rowToRunOperation);
  }

  listUnsettledRunOperations(runId: string): RunOperationRecord[] {
    return (this.db.prepare(
      "SELECT * FROM run_operations WHERE run_id = ? AND phase != 'settled' ORDER BY started_at ASC"
    ).all(runId) as DbRow[]).map(rowToRunOperation);
  }

  listRunOperationsByTask(taskId: string): RunOperationRecord[] {
    return (this.db.prepare(
      "SELECT * FROM run_operations WHERE task_id = ? ORDER BY started_at ASC"
    ).all(taskId) as DbRow[]).map(rowToRunOperation);
  }

  listCleanupPendingRunOperations(taskId: string): RunOperationRecord[] {
    return (this.db.prepare(
      "SELECT * FROM run_operations WHERE task_id = ? AND cleanup_state = 'pending' ORDER BY started_at ASC"
    ).all(taskId) as DbRow[]).map(rowToRunOperation);
  }

  appendContextItem(item: ContextItem): ContextItem {
    if (item.executorEventId != null && item.runId != null) {
      const existing = this.db.prepare(
        "SELECT * FROM context_items WHERE run_id = ? AND executor_event_id = ?"
      ).get(item.runId, item.executorEventId) as DbRow | undefined;
      if (existing) return rowToContextItem(existing);
    }
    const result = this.db.prepare(
      `INSERT INTO context_items
       (id, conversation_id, task_id, run_id, executor_id, kind, role, content,
        content_ref, sha256, tokens, sensitivity, provenance_json, parent_id,
        executor_event_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      item.id,
      item.conversationId,
      item.taskId,
      item.runId,
      item.executorId,
      item.kind,
      item.role,
      item.content,
      item.contentRef,
      item.sha256,
      item.tokens,
      item.sensitivity,
      JSON.stringify(item.provenance),
      item.parentId,
      item.executorEventId,
      item.createdAt
    );
    const row = this.db.prepare("SELECT * FROM context_items WHERE seq = ?").get(Number(result.lastInsertRowid)) as DbRow | undefined;
    if (!row) throw new Error("context item insert failed");
    return rowToContextItem(row);
  }

  listContextItems(taskId: string, opts: { limit?: number; beforeSeq?: number | null } = {}): ContextItemPage {
    const limit = Math.max(1, Math.min(opts.limit ?? 100, 1000));
    const beforeSeq = opts.beforeSeq ?? null;
    const rows = (beforeSeq == null
      ? this.db.prepare("SELECT * FROM context_items WHERE task_id = ? ORDER BY seq DESC LIMIT ?").all(taskId, limit)
      : this.db.prepare("SELECT * FROM context_items WHERE task_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?").all(taskId, beforeSeq, limit)) as DbRow[];
    const items = rows.map(rowToContextItem);
    return {
      items,
      total: this.countContextItems(taskId),
      nextBefore: items.length === limit ? items[items.length - 1]?.seq ?? null : null
    };
  }

  countContextItems(taskId: string): number {
    const row = this.db.prepare("SELECT COUNT(*) AS total FROM context_items WHERE task_id = ?").get(taskId) as DbRow | undefined;
    return row ? Number(row.total) : 0;
  }

  listContextTaskActivity(): Array<{ taskId: string; latestCreatedAt: string }> {
    const rows = this.db.prepare(
      "SELECT task_id, MAX(created_at) AS latest_created_at FROM context_items GROUP BY task_id"
    ).all() as DbRow[];
    return rows.map((row) => ({ taskId: String(row.task_id), latestCreatedAt: String(row.latest_created_at) }));
  }

  getTaskContextState(taskId: string): TaskContextState | null {
    const row = this.db.prepare("SELECT * FROM task_context_state WHERE task_id = ?").get(taskId) as DbRow | undefined;
    return row ? rowToTaskContextState(row) : null;
  }

  upsertTaskContextState(state: TaskContextState): TaskContextState {
    this.db.prepare(
      `INSERT INTO task_context_state
       (task_id, summary, plan_json, completed_json, failed_json, artifacts_json,
        open_questions_json, last_failure_json, handoff_count, summary_seq, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         summary=excluded.summary,
         plan_json=excluded.plan_json,
         completed_json=excluded.completed_json,
         failed_json=excluded.failed_json,
         artifacts_json=excluded.artifacts_json,
         open_questions_json=excluded.open_questions_json,
         last_failure_json=excluded.last_failure_json,
         handoff_count=excluded.handoff_count,
         summary_seq=excluded.summary_seq,
         updated_at=excluded.updated_at`
    ).run(
      state.taskId,
      state.summary,
      JSON.stringify(state.plan),
      JSON.stringify(state.completed),
      JSON.stringify(state.failed),
      JSON.stringify(state.artifacts),
      JSON.stringify(state.openQuestions),
      state.lastFailure ? JSON.stringify(state.lastFailure) : null,
      state.handoffCount,
      state.summarySeq,
      state.updatedAt
    );
    return state;
  }

}


