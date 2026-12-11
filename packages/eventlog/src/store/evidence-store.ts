import { ContextStore } from "./context-store.ts";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { MemoryIndexSnapshot } from "./types.ts";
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

export class EvidenceStore extends ContextStore {
  getApproval(id: string): ApprovalRecord | null {
    const row = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToApproval(row) : null;
  }

  listApprovals(taskId: string): ApprovalRecord[] {
    return (this.db.prepare("SELECT * FROM approvals WHERE task_id = ? ORDER BY created_at ASC").all(taskId) as DbRow[]).map(rowToApproval);
  }

  createBrowserGrant(input: {
    taskId: string;
    domain: string;
    scope?: string;
    expiresAt?: string | null;
    maxUses?: number | null;
  }): string {
    const id = `BGR-${randomUUID()}`;
    const now = new Date().toISOString();
    this.db.prepare(
      "INSERT INTO browser_grants (id, task_id, domain, scope, created_at, expires_at, max_uses, used_count) VALUES (?, ?, ?, ?, ?, ?, ?, 0)"
    ).run(id, input.taskId, input.domain.toLowerCase(), input.scope ?? "open", now, input.expiresAt ?? null, input.maxUses ?? null);
    return id;
  }

  findActiveBrowserGrant(taskId: string, domain: string, scope = "open", now = new Date().toISOString()): string | null {
    const row = this.db.prepare(
      `SELECT id FROM browser_grants
       WHERE task_id = ? AND domain = ? AND scope = ? AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
         AND (max_uses IS NULL OR used_count < max_uses)
       ORDER BY created_at DESC LIMIT 1`
    ).get(taskId, domain.toLowerCase(), scope, now) as DbRow | undefined;
    return row ? String(row.id) : null;
  }

  consumeBrowserGrant(id: string): boolean {
    const result = this.db.prepare(
      "UPDATE browser_grants SET used_count = used_count + 1 WHERE id = ? AND revoked_at IS NULL AND (max_uses IS NULL OR used_count < max_uses)"
    ).run(id);
    return Number(result.changes) > 0;
  }

  revokeBrowserGrants(taskId: string, domain?: string): number {
    const now = new Date().toISOString();
    const result = domain
      ? this.db.prepare("UPDATE browser_grants SET revoked_at = ? WHERE task_id = ? AND domain = ? AND revoked_at IS NULL").run(now, taskId, domain.toLowerCase())
      : this.db.prepare("UPDATE browser_grants SET revoked_at = ? WHERE task_id = ? AND revoked_at IS NULL").run(now, taskId);
    return Number(result.changes);
  }

  listBrowserGrants(taskId: string): Array<{ id: string; domain: string; scope: string; expiresAt: string | null; maxUses: number | null; usedCount: number; revokedAt: string | null }> {
    return (this.db.prepare("SELECT * FROM browser_grants WHERE task_id = ? ORDER BY created_at DESC").all(taskId) as DbRow[]).map((row) => ({
      id: String(row.id),
      domain: String(row.domain),
      scope: String(row.scope),
      expiresAt: row.expires_at == null ? null : String(row.expires_at),
      maxUses: row.max_uses == null ? null : Number(row.max_uses),
      usedCount: Number(row.used_count),
      revokedAt: row.revoked_at == null ? null : String(row.revoked_at)
    }));
  }

  getEffect(id: string): EffectRecord | null {
    const row = this.db.prepare("SELECT * FROM effects WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToEffect(row) : null;
  }

  listEffects(taskId: string): EffectRecord[] {
    return (this.db.prepare("SELECT * FROM effects WHERE task_id = ? ORDER BY created_at ASC").all(taskId) as DbRow[]).map(rowToEffect);
  }

  listAllEffects(): EffectRecord[] {
    return (this.db.prepare("SELECT * FROM effects ORDER BY created_at ASC").all() as DbRow[]).map(rowToEffect);
  }

  getReconcileItem(id: string): ReconcileItem | null {
    const row = this.db.prepare("SELECT * FROM reconcile_queue WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToReconcileItem(row) : null;
  }

  getReconcileItemByEffect(effectId: string): ReconcileItem | null {
    const row = this.db.prepare("SELECT * FROM reconcile_queue WHERE effect_id = ?").get(effectId) as DbRow | undefined;
    return row ? rowToReconcileItem(row) : null;
  }

  listReconcileItems(status?: ReconcileStatus): ReconcileItem[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM reconcile_queue WHERE status = ? ORDER BY created_at ASC").all(status) as DbRow[]
      : this.db.prepare("SELECT * FROM reconcile_queue ORDER BY created_at ASC").all() as DbRow[];
    return rows.map(rowToReconcileItem);
  }

  getArtifact(id: string): ArtifactRecord | null {
    const row = this.db.prepare("SELECT * FROM artifacts WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToArtifact(row) : null;
  }

  listArtifacts(taskId: string): ArtifactRecord[] {
    return (this.db.prepare("SELECT * FROM artifacts WHERE task_id = ? ORDER BY created_at ASC").all(taskId) as DbRow[]).map(rowToArtifact);
  }

  listAllArtifacts(): ArtifactRecord[] {
    return (this.db.prepare("SELECT * FROM artifacts ORDER BY created_at DESC").all() as DbRow[]).map(rowToArtifact);
  }

  getSource(id: string): SourceConnection | null {
    const row = this.db.prepare("SELECT * FROM sources WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSource(row) : null;
  }

  listSources(): SourceConnection[] {
    return (this.db.prepare("SELECT * FROM sources ORDER BY created_at ASC").all() as DbRow[]).map(rowToSource);
  }

  getSourceItem(id: string): SourceItem | null {
    const row = this.db.prepare("SELECT * FROM source_items WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSourceItem(row) : null;
  }

  listSourceItems(sourceId: string): SourceItem[] {
    return (this.db.prepare("SELECT * FROM source_items WHERE source_id = ? ORDER BY label ASC").all(sourceId) as DbRow[]).map(rowToSourceItem);
  }

  listReadySourceItems(limit = 100): SourceItem[] {
    return (this.db.prepare(
      `SELECT item.* FROM source_items item
       JOIN sources source ON source.id = item.source_id
       WHERE item.status = 'ready' AND item.content_path IS NOT NULL AND source.status <> 'disconnected'
       ORDER BY item.fetched_at DESC, item.label ASC
       LIMIT ?`
    ).all(limit) as DbRow[]).map(rowToSourceItem);
  }

  findSourceItem(sourceId: string, itemKey: string): SourceItem | null {
    const row = this.db.prepare("SELECT * FROM source_items WHERE source_id = ? AND item_key = ?").get(sourceId, itemKey) as DbRow | undefined;
    return row ? rowToSourceItem(row) : null;
  }

  findSourceItemByHash(contentHash: string, sourceId?: string): SourceItem | null {
    const row = sourceId
      ? this.db.prepare("SELECT * FROM source_items WHERE content_hash = ? AND source_id = ? ORDER BY fetched_at ASC LIMIT 1").get(contentHash, sourceId) as DbRow | undefined
      : this.db.prepare("SELECT * FROM source_items WHERE content_hash = ? ORDER BY fetched_at ASC LIMIT 1").get(contentHash) as DbRow | undefined;
    return row ? rowToSourceItem(row) : null;
  }

  getProactiveSettings(): ProactiveSettings | null {
    const row = this.db.prepare("SELECT * FROM proactive_settings WHERE id = 1").get() as DbRow | undefined;
    return row ? rowToProactiveSettings(row) : null;
  }

  getSuggestion(id: string): ProactiveSuggestion | null {
    const row = this.db.prepare("SELECT * FROM suggestions WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSuggestion(row) : null;
  }

  findSuggestionByDedupeKey(dedupeKey: string): ProactiveSuggestion | null {
    const row = this.db.prepare("SELECT * FROM suggestions WHERE dedupe_key = ?").get(dedupeKey) as DbRow | undefined;
    return row ? rowToSuggestion(row) : null;
  }

  listSuggestions(opts: { status?: string; limit?: number } = {}): ProactiveSuggestion[] {
    const where = opts.status ? " WHERE status = ?" : "";
    const params: SQLInputValue[] = opts.status ? [opts.status] : [];
    const limit = opts.limit ?? 100;
    const rows = this.db.prepare(
      `SELECT * FROM suggestions${where} ORDER BY priority DESC, last_seen_at DESC LIMIT ?`
    ).all(...params, limit) as DbRow[];
    return rows.map(rowToSuggestion);
  }

  listSuggestionsNotifiedSince(iso: string): ProactiveSuggestion[] {
    const rows = this.db.prepare(
      "SELECT * FROM suggestions WHERE notified_at IS NOT NULL AND notified_at >= ? ORDER BY notified_at DESC"
    ).all(iso) as DbRow[];
    return rows.map(rowToSuggestion);
  }

  insertSuggestionEvent(event: {
    id: string;
    suggestionId: string;
    action: string;
    payload: unknown;
    createdAt: string;
  }): void {
    this.db.prepare(
      "INSERT INTO suggestion_events (id, suggestion_id, action, payload_json, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(event.id, event.suggestionId, event.action, JSON.stringify(event.payload), event.createdAt);
  }

  countSuggestionActionsSince(iso: string): { delivered: number; accepted: number; ignored: number; converted: number } {
    const rows = this.db.prepare(
      "SELECT action, COUNT(*) AS total FROM suggestion_events WHERE created_at >= ? GROUP BY action"
    ).all(iso) as DbRow[];
    const counts = { delivered: 0, accepted: 0, ignored: 0, converted: 0 };
    for (const row of rows) {
      const action = String(row.action);
      if (action in counts) counts[action as keyof typeof counts] = Number(row.total);
    }
    return counts;
  }

  getMemorySettings(): MemorySettings | null {
    const row = this.db.prepare("SELECT * FROM memory_settings WHERE id = 1").get() as DbRow | undefined;
    return row ? rowToMemorySettings(row) : null;
  }

  getMemory(id: string): MemoryRecord | null {
    const row = this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToMemory(row) : null;
  }

  listMemories(opts: { status?: string; kind?: string; limit?: number } = {}): MemoryRecord[] {
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.status) { clauses.push("status = ?"); params.push(opts.status); }
    if (opts.kind) { clauses.push("kind = ?"); params.push(opts.kind); }
    const where = clauses.length > 0 ? " WHERE " + clauses.join(" AND ") : "";
    const rows = this.db.prepare(
      "SELECT * FROM memories" + where + " ORDER BY updated_at DESC LIMIT ?"
    ).all(...params, opts.limit ?? 500) as DbRow[];
    return rows.map(rowToMemory);
  }

  findActiveMemoriesBySubject(subjectKey: string): MemoryRecord[] {
    const rows = this.db.prepare(
      "SELECT * FROM memories WHERE subject_key = ? AND status IN (\"active\", \"conflict\") ORDER BY updated_at DESC"
    ).all(subjectKey) as DbRow[];
    return rows.map(rowToMemory);
  }

  /**
   * Replace every memory index table from a file snapshot. This is intentionally
   * not event-sourced: the Markdown files are the source of truth and this is
   * only a rebuildable cache.
   */
  rebuildMemoryIndex(snapshot: MemoryIndexSnapshot): void {
    this.db.exec("BEGIN");
    try {
      for (const table of [
        "memories",
        "memory_versions",
        "memory_conflicts",
        "memory_recalls",
        "memory_settings",
        "memory_forget_receipts",
        "memory_forget_tombstones",
        "memory_consolidation_runs"
      ]) {
        this.db.exec(`DELETE FROM ${table}`);
      }
      for (const memory of snapshot.memories) upsertMemory(this.db, memory);
      for (const version of snapshot.versions) insertMemoryVersionRow(this.db, version);
      for (const conflict of snapshot.conflicts) upsertMemoryConflict(this.db, conflict);
      for (const recall of snapshot.recalls) insertMemoryRecallRow(this.db, recall);
      upsertMemorySettings(this.db, snapshot.settings);
      for (const receipt of snapshot.forgets) insertMemoryForgetReceiptRow(this.db, receipt);
      for (const tombstone of snapshot.tombstones) insertMemoryForgetTombstoneRow(this.db, tombstone);
      for (const run of snapshot.consolidations) upsertMemoryConsolidationRun(this.db, run);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listMemoryVersions(memoryId: string): MemoryVersion[] {
    const rows = this.db.prepare(
      "SELECT * FROM memory_versions WHERE memory_id = ? ORDER BY version DESC"
    ).all(memoryId) as DbRow[];
    return rows.map(rowToMemoryVersion);
  }

  getMemoryConflict(id: string): MemoryConflict | null {
    const row = this.db.prepare("SELECT * FROM memory_conflicts WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToMemoryConflict(row) : null;
  }

  listMemoryConflicts(status?: string): MemoryConflict[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM memory_conflicts WHERE status = ? ORDER BY created_at DESC").all(status) as DbRow[]
      : this.db.prepare("SELECT * FROM memory_conflicts ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToMemoryConflict);
  }

  listMemoryRecalls(memoryId?: string): MemoryRecall[] {
    const rows = memoryId
      ? this.db.prepare("SELECT * FROM memory_recalls WHERE memory_id = ? ORDER BY created_at DESC").all(memoryId) as DbRow[]
      : this.db.prepare("SELECT * FROM memory_recalls ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToMemoryRecall);
  }

  listMemoryForgetReceipts(memoryId?: string): MemoryForgetReceipt[] {
    const rows = memoryId
      ? this.db.prepare("SELECT * FROM memory_forget_receipts WHERE memory_id = ? ORDER BY created_at DESC").all(memoryId) as DbRow[]
      : this.db.prepare("SELECT * FROM memory_forget_receipts ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToMemoryForgetReceipt);
  }

  getMemoryConsolidationRun(id: string): MemoryConsolidationRun | null {
    const row = this.db.prepare("SELECT * FROM memory_consolidation_runs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToMemoryConsolidationRun(row) : null;
  }

  listMemoryConsolidationRuns(limit = 50): MemoryConsolidationRun[] {
    const rows = this.db.prepare(
      "SELECT * FROM memory_consolidation_runs ORDER BY started_at DESC LIMIT ?"
    ).all(limit) as DbRow[];
    return rows.map(rowToMemoryConsolidationRun);
  }

  getMemoryForgetTombstone(contentHash: string): MemoryForgetTombstone | null {
    const row = this.db.prepare(
      "SELECT * FROM memory_forget_tombstones WHERE content_hash = ? ORDER BY created_at DESC LIMIT 1"
    ).get(contentHash) as DbRow | undefined;
    return row ? rowToMemoryForgetTombstone(row) : null;
  }

  listMemoryForgetTombstones(memoryId?: string): MemoryForgetTombstone[] {
    const rows = memoryId
      ? this.db.prepare("SELECT * FROM memory_forget_tombstones WHERE memory_id = ? ORDER BY created_at DESC").all(memoryId) as DbRow[]
      : this.db.prepare("SELECT * FROM memory_forget_tombstones ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToMemoryForgetTombstone);
  }

  getMethodCandidate(id: string): MethodCandidate | null {
    const row = this.db.prepare("SELECT * FROM method_candidates WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToMethodCandidate(row) : null;
  }

  listMethodCandidates(status?: string): MethodCandidate[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM method_candidates WHERE status = ? ORDER BY updated_at DESC").all(status) as DbRow[]
      : this.db.prepare("SELECT * FROM method_candidates ORDER BY updated_at DESC").all() as DbRow[];
    return rows.map(rowToMethodCandidate);
  }

  listMethodEvaluations(methodId?: string): MethodEvaluation[] {
    const rows = methodId
      ? this.db.prepare("SELECT * FROM method_evaluations WHERE method_id = ? ORDER BY created_at DESC").all(methodId) as DbRow[]
      : this.db.prepare("SELECT * FROM method_evaluations ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToMethodEvaluation);
  }

  listMethodTrials(methodId?: string): MethodTrial[] {
    const rows = methodId
      ? this.db.prepare("SELECT * FROM method_trials WHERE method_id = ? ORDER BY created_at DESC").all(methodId) as DbRow[]
      : this.db.prepare("SELECT * FROM method_trials ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToMethodTrial);
  }

  insertMethodApplication(application: MethodApplication): MethodApplication {
    this.db.prepare(
      `INSERT INTO method_applications
       (id, task_id, run_id, method_id, method_version, selection, prompt_sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      application.id,
      application.taskId,
      application.runId,
      application.methodId,
      application.methodVersion,
      application.selection,
      application.promptSha256,
      application.createdAt
    );
    return application;
  }

  listMethodApplications(filter: { taskId?: string; methodId?: string; methodVersion?: number; limit?: number } = {}): MethodApplication[] {
    const where: string[] = [];
    const values: SQLInputValue[] = [];
    if (filter.taskId !== undefined) {
      where.push("task_id = ?");
      values.push(filter.taskId);
    }
    if (filter.methodId !== undefined) {
      where.push("method_id = ?");
      values.push(filter.methodId);
    }
    if (filter.methodVersion !== undefined) {
      where.push("method_version = ?");
      values.push(filter.methodVersion);
    }
    const limit = Math.max(1, Math.min(filter.limit ?? 500, 1000));
    const clause = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";
    const rows = this.db.prepare(
      `SELECT * FROM method_applications${clause} ORDER BY created_at DESC, id DESC LIMIT ?`
    ).all(...values, limit) as DbRow[];
    return rows.map(rowToMethodApplication);
  }

  scrubForgottenMemory(memoryId: string, tombstone: { content: string; subjectKey: string; scope: string }): { redactedVersions: number; redactedEvents: number } {
    const versionCount = Number(
      (this.db.prepare("SELECT COUNT(*) AS total FROM memory_versions WHERE memory_id = ?").get(memoryId) as DbRow).total
    );
    this.db.prepare(
      "UPDATE memory_versions SET content = ?, source_json = ?, tags_json = '[]', allow_recall = 0 WHERE memory_id = ?"
    ).run(tombstone.content, JSON.stringify({ type: "system", id: null, label: "[已遗忘]", excerpt: null }), memoryId);
    this.db.prepare(
      "UPDATE memory_conflicts SET subject_key = ? WHERE memory_ids_json LIKE ?"
    ).run(tombstone.subjectKey, "%" + memoryId + "%");
    this.db.prepare("UPDATE memory_recalls SET reason = '[记忆已遗忘]' WHERE memory_id = ?").run(memoryId);

    const rows = this.db.prepare("SELECT seq, type, payload_json FROM events WHERE type LIKE 'memory.%'").all() as DbRow[];
    let redactedEvents = 0;
    for (const row of rows) {
      let payload: unknown;
      try {
        payload = JSON.parse(String(row.payload_json));
      } catch {
        continue;
      }
      if (!payloadReferencesMemory(payload, memoryId)) continue;
      const scrubbed = scrubMemoryEventPayload(String(row.type), payload, memoryId, tombstone);
      this.db.prepare("UPDATE events SET payload_json = ? WHERE seq = ?").run(JSON.stringify(scrubbed), Number(row.seq));
      redactedEvents += 1;
    }
    return { redactedVersions: versionCount, redactedEvents };
  }

  scrubConsolidationRuns(memories: Array<{ memoryId: string; content: string }>): number {
    if (memories.length === 0) return 0;
    const byId = new Map(memories.map((memory) => [memory.memoryId, memory.content]));
    const rows = this.db.prepare("SELECT * FROM memory_consolidation_runs").all() as DbRow[];
    let redacted = 0;
    for (const row of rows) {
      const groups = JSON.parse(String(row.groups_json)) as Array<Record<string, unknown>>;
      const sources = JSON.parse(String(row.sources_json)) as Array<Record<string, unknown>>;
      let changed = false;
      for (const source of sources) {
        const memoryId = typeof source.memoryId === "string" ? source.memoryId : null;
        if (!memoryId || !byId.has(memoryId)) continue;
        source.content = "[已遗忘]";
        source.sourceLabel = "[已遗忘]";
        changed = true;
      }
      for (const group of groups) {
        const ids = Array.isArray(group.sourceMemoryIds) ? group.sourceMemoryIds : [];
        if (!ids.some((id) => typeof id === "string" && byId.has(id))) continue;
        group.proposedContent = "[包含已遗忘记忆，正文已脱敏]";
        if (Array.isArray(group.conflicts)) group.conflicts = ["[包含已遗忘记忆]"];
        changed = true;
      }
      if (!changed) continue;
      let report = String(row.report);
      for (const content of byId.values()) report = report.split(content).join("[已遗忘]");
      this.db.prepare(
        "UPDATE memory_consolidation_runs SET groups_json = ?, sources_json = ?, report = ? WHERE id = ?"
      ).run(JSON.stringify(groups), JSON.stringify(sources), report, String(row.id));
      redacted += 1;
    }
    return redacted;
  }

  getDevice(id: string): DeviceRecord | null {
    const row = this.db.prepare("SELECT * FROM devices WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToDevice(row) : null;
  }

  getDeviceByTokenHash(tokenHash: string): DeviceRecord | null {
    const row = this.db.prepare("SELECT * FROM devices WHERE token_hash = ?").get(tokenHash) as DbRow | undefined;
    return row ? rowToDevice(row) : null;
  }

  listDevices(): DeviceRecord[] {
    return (this.db.prepare("SELECT * FROM devices ORDER BY created_at DESC").all() as DbRow[]).map(rowToDevice);
  }

  getPairingRequest(id: string): DevicePairingRequest | null {
    const row = this.db.prepare("SELECT * FROM pairing_requests WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToPairingRequest(row) : null;
  }

  listPairingRequests(): DevicePairingRequest[] {
    return (this.db.prepare("SELECT * FROM pairing_requests ORDER BY created_at DESC").all() as DbRow[]).map(rowToPairingRequest);
  }

  getDesktopSession(id: string): DesktopSessionRecord | null {
    const row = this.db.prepare("SELECT * FROM desktop_sessions WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToDesktopSession(row) : null;
  }

  listDesktopSessions(deviceId?: string): DesktopSessionRecord[] {
    const rows = deviceId
      ? this.db.prepare("SELECT * FROM desktop_sessions WHERE device_id = ? ORDER BY created_at DESC").all(deviceId)
      : this.db.prepare("SELECT * FROM desktop_sessions ORDER BY created_at DESC").all();
    return (rows as DbRow[]).map(rowToDesktopSession);
  }

  getDesktopFrame(id: string): DesktopFrameRecord | null {
    const row = this.db.prepare("SELECT * FROM desktop_frames WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToDesktopFrame(row) : null;
  }

  listDesktopFrames(sessionId: string, limit = 20): DesktopFrameRecord[] {
    return (this.db.prepare("SELECT * FROM desktop_frames WHERE session_id = ? ORDER BY captured_at DESC LIMIT ?")
      .all(sessionId, limit) as DbRow[]).map(rowToDesktopFrame);
  }

  getDesktopCommand(id: string): DesktopCommandRecord | null {
    const row = this.db.prepare("SELECT * FROM desktop_commands WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToDesktopCommand(row) : null;
  }

  listDesktopCommands(sessionId: string, limit = 50): DesktopCommandRecord[] {
    return (this.db.prepare("SELECT * FROM desktop_commands WHERE session_id = ? ORDER BY created_at ASC LIMIT ?")
      .all(sessionId, limit) as DbRow[]).map(rowToDesktopCommand);
  }

  nextQueuedDesktopCommand(deviceId: string): DesktopCommandRecord | null {
    const row = this.db.prepare(
      "SELECT * FROM desktop_commands WHERE device_id = ? AND status = 'queued' ORDER BY created_at ASC LIMIT 1"
    ).get(deviceId) as DbRow | undefined;
    return row ? rowToDesktopCommand(row) : null;
  }

  listQueuedDesktopCommands(deviceId: string): DesktopCommandRecord[] {
    return (this.db.prepare(
      "SELECT * FROM desktop_commands WHERE device_id = ? AND status IN ('queued', 'claimed') ORDER BY created_at ASC"
    ).all(deviceId) as DbRow[]).map(rowToDesktopCommand);
  }


  listRunsPage(opts: PageOptions): { runs: RunRecord[]; total: number } {
    const { items, total } = this.page("runs", rowToRun, opts);
    return { runs: items, total };
  }

  listApprovalsPage(opts: PageOptions): { approvals: ApprovalRecord[]; total: number } {
    const { items, total } = this.page("approvals", rowToApproval, opts);
    return { approvals: items, total };
  }

  listEffectsPage(opts: PageOptions): { effects: EffectRecord[]; total: number } {
    const { items, total } = this.page("effects", rowToEffect, opts);
    return { effects: items, total };
  }

  listEventsWindow(opts: {
    limit: number;
    afterSeq?: number | undefined;
    beforeSeq?: number | undefined;
    taskId?: string | undefined;
    type?: string | undefined;
  }): EventEnvelope[] {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.afterSeq !== undefined) {
      where.push("seq > ?");
      params.push(opts.afterSeq);
    }
    if (opts.beforeSeq !== undefined) {
      where.push("seq < ?");
      params.push(opts.beforeSeq);
    }
    if (opts.taskId !== undefined) {
      where.push("task_id = ?");
      params.push(opts.taskId);
    }
    if (opts.type !== undefined) {
      where.push("type = ?");
      params.push(opts.type);
    }
    const clause = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";
    // An `after` cursor tails the log forward; every other window is the newest
    // matching slice, read backwards and flipped so callers always render ascending seq.
    const forward = opts.afterSeq !== undefined && opts.beforeSeq === undefined;
    const rows = this.db
      .prepare(`SELECT * FROM events${clause} ORDER BY seq ${forward ? "ASC" : "DESC"} LIMIT ?`)
      .all(...params, opts.limit) as DbRow[];
    const events = rows.map(rowToEvent);
    return forward ? events : events.reverse();
  }

  countEvents(taskId?: string, type?: string): number {
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    if (taskId !== undefined) {
      where.push("task_id = ?");
      params.push(taskId);
    }
    if (type !== undefined) {
      where.push("type = ?");
      params.push(type);
    }
    const clause = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";
    const row = this.db.prepare(`SELECT COUNT(*) AS total FROM events${clause}`).get(...params) as DbRow;
    return Number(row.total);
  }

  latestEventSeq(): number {
    const row = this.db.prepare("SELECT MAX(seq) AS latest FROM events").get() as DbRow;
    return Number(row.latest ?? 0);
  }

  latestDataEventSeq(): number {
    const row = this.db.prepare("SELECT MAX(seq) AS latest FROM events WHERE type NOT LIKE 'connection.%'").get() as DbRow;
    return Number(row.latest ?? 0);
  }

  countTasksByStatus(): Record<TaskStatus, number> {
    return this.countByStatus("tasks", TASK_STATUSES);
  }

  countRunsByStatus(): Record<RunStatus, number> {
    return this.countByStatus("runs", RUN_STATUSES);
  }

  countApprovalsByStatus(): Record<ApprovalStatus, number> {
    return this.countByStatus("approvals", APPROVAL_STATUSES);
  }

  countEffectsByStatus(): Record<EffectStatus, number> {
    return this.countByStatus("effects", EFFECT_STATUSES);
  }

  usageTotals(): RunUsage | null {
    const rows = this.db.prepare("SELECT usage_json FROM runs WHERE usage_json IS NOT NULL").all() as DbRow[];
    if (rows.length === 0) return null;
    const totals: RunUsage = {
      inputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0
    };
    for (const row of rows) {
      const usage = JSON.parse(String(row.usage_json)) as Partial<RunUsage>;
      for (const key of Object.keys(totals) as (keyof RunUsage)[]) {
        totals[key] += Number(usage[key] ?? 0);
      }
    }
    return totals;
  }

  runDurationTotals(): { ms: number; counted: number; uncounted: number } {
    const rows = this.db.prepare("SELECT started_at, ended_at FROM runs").all() as DbRow[];
    let ms = 0;
    let counted = 0;
    let uncounted = 0;
    for (const row of rows) {
      const duration = durationMs(row.started_at, row.ended_at);
      if (duration === null) uncounted += 1;
      else {
        ms += duration;
        counted += 1;
      }
    }
    return { ms, counted, uncounted };
  }

  artifactTotals(): { count: number; bytes: number } {
    const row = this.db.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(bytes), 0) AS bytes FROM artifacts").get() as DbRow;
    return { count: Number(row.total), bytes: Number(row.bytes) };
  }

  runAggregatesByTask(): Map<string, RunAggregate> {
    const rows = this.db.prepare("SELECT * FROM runs ORDER BY created_at ASC").all() as DbRow[];
    const aggregates = new Map<string, RunAggregate>();
    for (const row of rows) {
      const run = rowToRun(row);
      const current = aggregates.get(run.taskId) ?? { runs: 0, lastDurationMs: null, lastUsage: null };
      aggregates.set(run.taskId, {
        runs: current.runs + 1,
        lastDurationMs: durationMs(run.startedAt, run.endedAt),
        lastUsage: run.usage
      });
    }
    return aggregates;
  }

  artifactCountsByTask(): Map<string, number> {
    const rows = this.db.prepare("SELECT task_id, COUNT(*) AS total FROM artifacts GROUP BY task_id").all() as DbRow[];
    return new Map(rows.map((row) => [String(row.task_id), Number(row.total)]));
  }

  effectAggregatesByTask(): Map<string, { total: number; uncertain: number }> {
    const rows = this.db
      .prepare("SELECT task_id, COUNT(*) AS total, SUM(CASE WHEN status = 'uncertain' THEN 1 ELSE 0 END) AS uncertain FROM effects GROUP BY task_id")
      .all() as DbRow[];
    return new Map(rows.map((row) => [String(row.task_id), { total: Number(row.total), uncertain: Number(row.uncertain ?? 0) }]));
  }

  pendingApprovalByTask(): Map<string, string> {
    const rows = this.db.prepare("SELECT task_id, id FROM approvals WHERE status = 'pending' ORDER BY created_at ASC").all() as DbRow[];
    return new Map(rows.map((row) => [String(row.task_id), String(row.id)]));
  }

  rebuildProjections(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("DELETE FROM connection_outbox; DELETE FROM connection_sessions; DELETE FROM backup_records; DELETE FROM maintenance_runs; DELETE FROM task_leases; DELETE FROM sync_conflicts; DELETE FROM sync_peers; DELETE FROM heartbeat_runs; DELETE FROM attention_items; DELETE FROM standing_intents; DELETE FROM skill_curator_runs; DELETE FROM skill_usage_events; DELETE FROM skill_versions; DELETE FROM skills; DELETE FROM method_trials; DELETE FROM method_evaluations; DELETE FROM method_candidates; DELETE FROM memory_consolidation_runs; DELETE FROM memory_forget_tombstones; DELETE FROM memory_forget_receipts; DELETE FROM memory_recalls; DELETE FROM memory_conflicts; DELETE FROM memory_versions; DELETE FROM memories; DELETE FROM memory_settings; DELETE FROM suggestion_events; DELETE FROM suggestions; DELETE FROM proactive_settings; DELETE FROM desktop_commands; DELETE FROM desktop_frames; DELETE FROM desktop_sessions; DELETE FROM pairing_requests; DELETE FROM devices; DELETE FROM outbox_drafts; DELETE FROM source_items; DELETE FROM sources; DELETE FROM artifacts; DELETE FROM effects; DELETE FROM approvals; DELETE FROM runs; DELETE FROM tasks;");
      for (const event of this.listEvents()) this.applyProjectionEvent(event);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private page<T>(
    table: "runs" | "approvals" | "effects",
    map: (row: DbRow) => T,
    opts: PageOptions
  ): { items: T[]; total: number } {
    const where: string[] = [];
    const filters: SQLInputValue[] = [];
    if (opts.taskId !== undefined) {
      where.push("task_id = ?");
      filters.push(opts.taskId);
    }
    if (opts.status !== undefined) {
      where.push("status = ?");
      filters.push(opts.status);
    }
    const clause = where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "";
    const total = Number(
      (this.db.prepare(`SELECT COUNT(*) AS total FROM ${table}${clause}`).get(...filters) as DbRow).total
    );
    const rows = this.db
      .prepare(`SELECT * FROM ${table}${clause} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...filters, opts.limit, opts.offset) as DbRow[];
    return { items: rows.map(map), total };
  }

  private countByStatus<K extends string>(table: "tasks" | "runs" | "approvals" | "effects", keys: readonly K[]): Record<K, number> {
    const counts = zeroCounts(keys);
    const rows = this.db.prepare(`SELECT status, COUNT(*) AS total FROM ${table} GROUP BY status`).all() as DbRow[];
    for (const row of rows) bump(counts, String(row.status), Number(row.total));
    return counts;
  }

  protected override applyProjectionEvent(event: EventEnvelope): void {
    // Runtime facts are recovered from the event stream directly; they do not
    // mutate any projection table.
    if (event.type.startsWith("runtime.")) return;
    // Plugin lifecycle, automation and diagnostics are audited in the raw event log.
    if (event.type.startsWith("plugin.")) return;
    switch (event.type) {
      case "task.created": return upsertTask(this.db, event.payload as TaskRecord);
      case "task.updated": return updateTask(this.db, event.taskId, event.payload as Record<string, unknown>);
      case "eval.operator": return;
      case "goal.created":
      case "goal.updated": return upsertGoal(this.db, event.payload as GoalContract);
      case "goal.round.started":
      case "goal.round.settled": return upsertGoalRoundRow(this.db, event.payload as GoalRoundRecord);
      case "goal.completion.recorded": return insertGoalCompletionReport(this.db, event.payload as GoalCompletionReport);
      case "goal.result.rejected": return;
      case "plan.created":
      case "plan.updated": return upsertPlanRow(this.db, event.payload as PlanRecord);
      case "task.proposal.created":
      case "task.proposal.updated": return upsertTaskProposal(this.db, event.payload as TaskProposalRecord);
      case "task.follow-up.created":
      case "task.follow-up.updated": return upsertTaskFollowUp(this.db, event.payload as TaskFollowUpRecord);
      case "run.created": return insertRun(this.db, event.payload as RunRecord);
      case "run.updated": return updateRun(this.db, event.runId, event.payload as Record<string, unknown>);
      case "run.checkpoint.created": return insertRunCheckpoint(this.db, event.payload as RunCheckpointRecord);
      case "approval.created": return insertApproval(this.db, event.payload as ApprovalRecord);
      case "approval.updated": return updateApproval(this.db, event.payload as Record<string, unknown>);
      case "effect.created": return insertEffect(this.db, event.payload as EffectRecord);
      case "effect.updated": return updateEffect(this.db, event.payload as Record<string, unknown>);
      case "reconcile.opened":
      case "reconcile.updated":
      case "reconcile.resolved": return upsertReconcileItem(this.db, event.payload as ReconcileItem);
      case "artifact.published": return insertArtifact(this.db, event.payload as ArtifactRecord);
      case "source.created": return upsertSource(this.db, event.payload as SourceConnection);
      case "source.updated": return updateSource(this.db, event.payload as Record<string, unknown>);
      case "source.item.updated": return upsertSourceItem(this.db, event.payload as SourceItem);
      case "source.cleared": return clearSource(this.db, String((event.payload as Record<string, unknown>).sourceId));
      case "proactive.settings.updated": return upsertProactiveSettings(this.db, event.payload as ProactiveSettings);
      case "suggestion.created":
      case "suggestion.updated": return upsertSuggestion(this.db, event.payload as ProactiveSuggestion);
      case "suggestion.event": {
        const payload = event.payload as Record<string, unknown>;
        return insertSuggestionEventRow(this.db, payload);
      }
      case "memory.settings.updated": return upsertMemorySettings(this.db, event.payload as MemorySettings);
      case "memory.created":
      case "memory.updated": return upsertMemory(this.db, event.payload as MemoryRecord);
      case "memory.version.recorded": return insertMemoryVersionRow(this.db, event.payload as MemoryVersion);
      case "memory.recalled": return insertMemoryRecallRow(this.db, event.payload as MemoryRecall);
      case "memory.forgotten": {
        const receipt = event.payload as MemoryForgetReceipt;
        insertMemoryForgetReceiptRow(this.db, receipt);
        for (const tombstone of receipt.tombstones ?? []) insertMemoryForgetTombstoneRow(this.db, tombstone);
        return;
      }
      case "memory.consolidation.updated": return upsertMemoryConsolidationRun(this.db, event.payload as MemoryConsolidationRun);
      case "memory.conflict.created":
      case "memory.conflict.updated": return upsertMemoryConflict(this.db, event.payload as MemoryConflict);
      case "method.candidate.created":
      case "method.candidate.updated": return upsertMethodCandidate(this.db, event.payload as MethodCandidate);
      case "method.evaluation.recorded": return insertMethodEvaluationRow(this.db, event.payload as MethodEvaluation);
      case "method.trial.recorded": return insertMethodTrialRow(this.db, event.payload as MethodTrial);
      case "skill.updated": return upsertSkillRow(this.db, event.payload as SkillRecord);
      case "skill.deleted": {
        const payload = event.payload as { id?: unknown } | null;
        this.db.prepare("DELETE FROM skills WHERE id = ?").run(typeof payload?.id === "string" ? payload.id : "");
        return;
      }
      case "skill.version.recorded": return insertSkillVersionRow(this.db, event.payload as SkillVersion);
      case "skill.usage.recorded": return insertSkillUsageRow(this.db, event.payload as SkillUsageEvent);
      case "skill.curator.updated": return upsertSkillCuratorRunRow(this.db, event.payload as SkillCuratorRun);
      case "standing-intent.updated": return upsertStandingIntentRow(this.db, event.payload as StandingIntentRecord);
      case "attention.updated": return upsertAttentionItemRow(this.db, event.payload as AttentionItem);
      case "attention.feedback.recorded": {
        const feedback = event.payload as AttentionFeedbackRecord;
        this.db.prepare(`INSERT INTO attention_feedback
          (id, attention_id, kind, action, time_of_day, channel, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET action=excluded.action, time_of_day=excluded.time_of_day, channel=excluded.channel`)
          .run(feedback.id, feedback.attentionId, feedback.kind, feedback.action, feedback.timeOfDay, feedback.channel, feedback.createdAt);
        return;
      }
      case "heartbeat.recorded": return upsertHeartbeatRunRow(this.db, event.payload as HeartbeatRun);
      case "entity.created":
      case "entity.updated": return upsertEntityRow(this.db, event.payload as EntityRecord);
      case "entity.alias.upserted": return upsertEntityAliasRow(this.db, event.payload as EntityAliasRecord);
      case "relation.upserted": return upsertRelationRow(this.db, event.payload as RelationRecord);
      case "entity.state.upserted": return upsertEntityStateRow(this.db, event.payload as EntityStateRecord);
      case "decision.upserted": return upsertDecisionRow(this.db, event.payload as DecisionRecord);
      case "commitment.upserted": return upsertCommitmentRow(this.db, event.payload as CommitmentRecord);
      case "mention.recorded": return upsertMentionRow(this.db, event.payload as MentionRecord);
      case "context.pack.created": return upsertContextPackRow(this.db, event.payload as ContextPack);
      case "memory.entity.linked": {
        const link = event.payload as MemoryEntityLink;
        this.db.prepare("INSERT OR IGNORE INTO memory_entities (memory_id, entity_id, relation) VALUES (?, ?, ?)")
          .run(link.memoryId, link.entityId, link.relation);
        return;
      }
      case "task.edge.upserted": return upsertTaskEdgeRow(this.db, event.payload as TaskEdge);
      case "prepared-action.updated": return upsertPreparedActionRow(this.db, event.payload as PreparedActionRecord);
      case "thread-subscription.updated": return upsertThreadSubscriptionRow(this.db, event.payload as ThreadSubscriptionRecord);
      case "tool.job.updated": return upsertBackgroundToolJobRow(this.db, event.payload as BackgroundToolJob);
      case "watchdog.recorded": return upsertWatchdogEventRow(this.db, event.payload as WatchdogEvent);
      case "intake.recorded": {
        const decision = event.payload as IntakeDecisionRecord;
        this.db.prepare(`INSERT INTO intake_decisions (id, source_ref, route, reason, confidence, created_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET route=excluded.route, reason=excluded.reason,
          confidence=excluded.confidence`).run(decision.id, decision.sourceRef, decision.route, decision.reason, decision.confidence, decision.createdAt);
        return;
      }
      case "sync.peer.created":
      case "sync.peer.updated": return upsertSyncPeer(this.db, event.payload as SyncPeer & { tokenCipher?: string | null });
      case "sync.conflict.created":
      case "sync.conflict.updated": return upsertSyncConflict(this.db, event.payload as SyncConflict);
      case "task.lease.updated": return upsertTaskLease(this.db, event.payload as TaskLease);
      case "connection.updated": return upsertConnectionSession(this.db, event.payload as ConnectionSession);
      case "connection.outbox.updated": return upsertConnectionOutboxItem(this.db, event.payload as ConnectionOutboxItem);
      case "delegation.created":
      case "delegation.leased":
      case "delegation.started":
      case "delegation.result.submitted":
      case "delegation.verified":
      case "delegation.rejected":
      case "delegation.failed":
      case "delegation.cancelled":
      case "delegation.retried":
      case "delegation.requeued":
      case "delegation.orphaned": {
        this.createDelegationJob(event.payload as DelegationJob);
        return;
      }
      case "device.paired":
      case "device.updated": return upsertDevice(this.db, event.payload as DeviceRecord);
      case "device.pairing-requested":
      case "device.pairing-updated": return upsertPairingRequest(this.db, event.payload as DevicePairingRequest);
      case "desktop.session.created":
      case "desktop.session.updated": return upsertDesktopSession(this.db, event.payload as DesktopSessionRecord);
      case "desktop.frame.updated": return upsertDesktopFrame(this.db, event.payload as DesktopFrameRecord);
      case "desktop.command.created":
      case "desktop.command.updated": return upsertDesktopCommand(this.db, event.payload as DesktopCommandRecord);
      case "schedule.created":
      case "schedule.updated":
      case "schedule.run.created":
      case "schedule.run.updated":
      case "run.harness.applied":
      case "budget.degraded":
      case "policy.decision":
      case "job.registered":
      case "job.settled":
      case "task.progress":
      case "task.budget.exhausted":
      case "task.budget.extended":
      case "agent.mode":
      case "subagent.delegated":
      case "subagent.completed":
      case "subagent.blocked":
      case "subagent.failed":
      case "approval.expired":
      case "approval.auto_approved":
      case "approval.grant.created":
      case "approval.rejected":
      case "approval.policy_denied":
      case "approval.revalidation_failed":
      case "approval.escalation_required":
      case "chat.message.created":
      case "chat.message.updated":
      case "context.item.appended":
      case "context.summary.updated":
      case "context.settings.updated":
      case "context.task.deleted":
      case "conversation.context.compacted":
      case "execution.diagnosed":
      case "execution.handoff.prepared":
      case "execution.handoff.started":
      case "execution.handoff.completed":
      case "execution.handoff.failed":
      case "security.kill-switch.updated":
      case "security.audit":
      case "task.permissions.elevated": return;
      default: throw new Error(`Unknown event type: ${event.type}`);
    }
  }
}
