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

import { CURRENT_SCHEMA_VERSION, SCHEMA } from "../schema.ts";
import { applyRuntimeSchema } from "../migrations/runtime.ts";
import { runMigrations } from "../migrations/runner.ts";
import { MetaRepository } from "./meta-repository.ts";
import type { DbRow, McpServerRecord, NewEvent, PageOptions, RunAggregate, NewRunOperation, RunOperationResource, RunOperationRecord, SettleRunOperationInput, SettleRunOperationCleanupInput } from "./types.ts";

import {
  bump, clearSource, durationMs, ensureColumn, inferWaitingKind, insertApproval, insertArtifact, insertEffect, insertGoalCompletionReport, insertMemoryForgetReceiptRow, insertMemoryForgetTombstoneRow, insertMemoryRecallRow, insertMemoryVersionRow, insertMethodEvaluationRow, insertMethodTrialRow, insertRun, insertRunCheckpoint, insertSkillUsageRow, insertSkillVersionRow, insertSuggestionEventRow, jsonObject, mcpStatus, memoryContentHash, normalizeOntologyText, normalizeTaskPermissions, operationError, parseSkillActions, parseSkillPermissions, payloadReferencesMemory, rowToApproval, rowToArtifact, rowToAttentionFeedback, rowToAttentionItem, rowToBackgroundToolJob, rowToBackupRecord, rowToChannelCursor, rowToChannelDelivery, rowToChatMessage, rowToCommitment, rowToConnectionOutboxItem, rowToConnectionSession, rowToContextItem, rowToContextPack, rowToContextPackItem, rowToConversation, rowToConversationCompaction, rowToConversationContextState, rowToDecision, rowToDelegationJob, rowToDesktopCommand, rowToDesktopFrame, rowToDesktopSession, rowToDevice, rowToEffect, rowToEntity, rowToEntityAlias, rowToEntityState, rowToEvent, rowToExecutorModelBinding, rowToGoal, rowToGoalCompletionReport, rowToGoalRound, rowToHandoff, rowToHeartbeatRun, rowToIntakeDecision, rowToLocalProject, rowToMaintenanceRun, rowToMcpServer, rowToMemory, rowToMemoryConflict, rowToMemoryConsolidationRun, rowToMemoryForgetReceipt, rowToMemoryForgetTombstone, rowToMemoryRecall, rowToMemorySettings, rowToMemoryVersion, rowToMention, rowToMethodApplication, rowToMethodCandidate, rowToMethodEvaluation, rowToMethodTrial, rowToModelProfile, rowToPairingRequest, rowToPlan, rowToPreparedAction, rowToProactiveSettings, rowToReconcileItem, rowToRelation, rowToRun, rowToRunCheckpoint, rowToRunOperation, rowToSchedule, rowToScheduleRun, rowToSettingsMigration, rowToSkill, rowToSkillCuratorRun, rowToSkillUsage, rowToSkillVersion, rowToSource, rowToSourceItem, rowToStandingIntent, rowToSuggestion, rowToSyncConflict, rowToSyncPeer, rowToTask, rowToTaskContextState, rowToTaskEdge, rowToTaskFollowUp, rowToTaskLease, rowToTaskProposal, rowToTaskWorktree, rowToThreadSubscription, rowToWatchdogEvent, scrubMemoryEventPayload, stringArray, toolDescriptors, updateApproval, updateEffect, updateRun, updateSource, updateTask, upsertAttentionItemRow, upsertBackgroundToolJobRow, upsertCommitmentRow, upsertConnectionOutboxItem, upsertConnectionSession, upsertContextPackRow, upsertDecisionRow, upsertDesktopCommand, upsertDesktopFrame, upsertDesktopSession, upsertDevice, upsertEntityAliasRow, upsertEntityRow, upsertEntityStateRow, upsertGoal, upsertGoalRoundRow, upsertHeartbeatRunRow, upsertMemory, upsertMemoryConflict, upsertMemoryConsolidationRun, upsertMemorySettings, upsertMentionRow, upsertMethodCandidate, upsertPairingRequest, upsertPlanRow, upsertPreparedActionRow, upsertProactiveSettings, upsertReconcileItem, upsertRelationRow, upsertSkillCuratorRunRow, upsertSkillRow, upsertSource, upsertSourceItem, upsertStandingIntentRow, upsertSuggestion, upsertSyncConflict, upsertSyncPeer, upsertTask, upsertTaskEdgeRow, upsertTaskFollowUp, upsertTaskLease, upsertTaskProposal, upsertThreadSubscriptionRow, upsertWatchdogEventRow, zeroCounts
} from "./mappers.ts";

export class HearthStoreBase {
  readonly db: DatabaseSync;
  readonly meta: MetaRepository;
  readonly instanceId: string;
  /** Absolute database path, or ":memory:" for an in-memory store. */
  readonly path: string;

  constructor(path: string) {
    this.path = path;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.meta = new MetaRepository(this.db);
    // `SCHEMA` is a few dozen CREATE TABLE/INDEX statements. Re-running it on
    // every boot costs parsing time and, on a fresh database, hundreds of
    // milliseconds of fsyncs. Build it only when the database is behind (or
    // new), and wrap that one-time build in a transaction.
    const schemaVersion = Number(
      (this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version ?? 0
    );
    if (schemaVersion < CURRENT_SCHEMA_VERSION) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(SCHEMA);
        this.db.exec("COMMIT");
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    }
    this.migrate();
    this.instanceId = this.ensureInstanceId();
  }

  getSkill(id: string): SkillRecord | null {
    const row = this.db.prepare("SELECT * FROM skills WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSkill(row) : null;
  }

  getLocalProject(id: string): LocalProject | null {
    const row = this.db.prepare("SELECT * FROM local_projects WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToLocalProject(row) : null;
  }

  listLocalProjects(): LocalProject[] {
    return (this.db.prepare("SELECT * FROM local_projects ORDER BY created_at ASC").all() as DbRow[])
      .map(rowToLocalProject);
  }

  upsertLocalProject(project: LocalProject): LocalProject {
    this.db.prepare(
      `INSERT INTO local_projects (id, name, path, default_branch, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, path=excluded.path,
         default_branch=excluded.default_branch, updated_at=excluded.updated_at`
    ).run(project.id, project.name, project.path, project.defaultBranch, project.createdAt, project.updatedAt);
    return project;
  }

  deleteLocalProject(id: string): void {
    this.db.prepare("UPDATE conversations SET project_id = NULL WHERE project_id = ?").run(id);
    this.db.prepare("DELETE FROM local_projects WHERE id = ?").run(id);
  }

  getMcpServer(id: string): McpServerRecord | null {
    const row = this.db.prepare("SELECT * FROM mcp_servers WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToMcpServer(row) : null;
  }

  listMcpServers(): McpServerRecord[] {
    return (this.db.prepare("SELECT * FROM mcp_servers ORDER BY created_at ASC").all() as DbRow[])
      .map(rowToMcpServer);
  }

  upsertMcpServer(
    server: McpServerConfig,
    secrets: { envCipher: string | null; headersCipher: string | null }
  ): McpServerRecord {
    this.db.prepare(
      `INSERT INTO mcp_servers (id, name, transport, command, args_json, url, env_keys_json, env_cipher,
         header_keys_json, headers_cipher, auth_mode, registry_server_id, registry_name, package_name,
         package_version, runtime, manifest_json, enabled, tools_json, status, error, last_probe_at,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'unchecked', NULL, NULL, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, transport=excluded.transport, command=excluded.command,
         args_json=excluded.args_json, url=excluded.url, env_keys_json=excluded.env_keys_json,
         env_cipher=excluded.env_cipher, header_keys_json=excluded.header_keys_json,
         headers_cipher=excluded.headers_cipher, auth_mode=excluded.auth_mode,
         registry_server_id=excluded.registry_server_id, registry_name=excluded.registry_name,
         package_name=excluded.package_name, package_version=excluded.package_version,
         runtime=excluded.runtime, manifest_json=excluded.manifest_json, enabled=excluded.enabled,
         updated_at=excluded.updated_at`
    ).run(
      server.id, server.name, server.transport, server.command, JSON.stringify(server.args), server.url,
      JSON.stringify(server.envKeys), secrets.envCipher, JSON.stringify(server.headerKeys), secrets.headersCipher,
      server.authMode, server.registryServerId, server.registryName, server.packageName,
      server.packageVersion, server.runtime, JSON.stringify(server.manifest), server.enabled ? 1 : 0,
      server.createdAt, server.updatedAt
    );
    const record = this.getMcpServer(server.id);
    if (!record) throw new Error("Failed to persist MCP server");
    return record;
  }

  updateMcpServerProbe(
    id: string,
    input: { status: McpServerStatus; tools: McpToolDescriptor[]; error: string | null; lastProbeAt: string | null }
  ): McpServerRecord {
    this.db.prepare(
      "UPDATE mcp_servers SET status = ?, tools_json = ?, error = ?, last_probe_at = ?, updated_at = COALESCE(?, updated_at) WHERE id = ?"
    ).run(input.status, JSON.stringify(input.tools), input.error, input.lastProbeAt, input.lastProbeAt, id);
    const record = this.getMcpServer(id);
    if (!record) throw new Error("MCP server disappeared during probe");
    return record;
  }

  deleteMcpServer(id: string): void {
    this.db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id);
  }

  getTaskWorktree(taskId: string): TaskWorktree | null {
    const row = this.db.prepare("SELECT * FROM task_worktrees WHERE task_id = ?").get(taskId) as DbRow | undefined;
    return row ? rowToTaskWorktree(row) : null;
  }

  listTaskWorktrees(projectId?: string): TaskWorktree[] {
    const rows = projectId
      ? this.db.prepare("SELECT * FROM task_worktrees WHERE project_id = ? ORDER BY created_at ASC").all(projectId) as DbRow[]
      : this.db.prepare("SELECT * FROM task_worktrees ORDER BY created_at ASC").all() as DbRow[];
    return rows.map(rowToTaskWorktree);
  }

  upsertTaskWorktree(worktree: TaskWorktree): TaskWorktree {
    this.db.prepare(
      `INSERT INTO task_worktrees (task_id, project_id, path, branch, base_branch, base_sha, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET project_id=excluded.project_id, path=excluded.path,
         branch=excluded.branch, base_branch=excluded.base_branch, base_sha=excluded.base_sha,
         updated_at=excluded.updated_at`
    ).run(
      worktree.taskId, worktree.projectId, worktree.path, worktree.branch,
      worktree.baseBranch, worktree.baseSha, worktree.createdAt, worktree.updatedAt
    );
    return worktree;
  }

  deleteTaskWorktree(taskId: string): void {
    this.db.prepare("DELETE FROM task_worktrees WHERE task_id = ?").run(taskId);
  }

  listSkills(status?: string): SkillRecord[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM skills WHERE status = ? ORDER BY pinned DESC, updated_at DESC").all(status) as DbRow[]
      : this.db.prepare("SELECT * FROM skills ORDER BY pinned DESC, updated_at DESC").all() as DbRow[];
    return rows.map(rowToSkill);
  }

  listSkillVersions(skillId?: string): SkillVersion[] {
    const rows = skillId
      ? this.db.prepare("SELECT * FROM skill_versions WHERE skill_id = ? ORDER BY created_at DESC").all(skillId) as DbRow[]
      : this.db.prepare("SELECT * FROM skill_versions ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToSkillVersion);
  }

  listSkillUsage(skillId?: string, limit = 100): SkillUsageEvent[] {
    const rows = skillId
      ? this.db.prepare("SELECT * FROM skill_usage_events WHERE skill_id = ? ORDER BY created_at DESC LIMIT ?").all(skillId, limit) as DbRow[]
      : this.db.prepare("SELECT * FROM skill_usage_events ORDER BY created_at DESC LIMIT ?").all(limit) as DbRow[];
    return rows.map(rowToSkillUsage);
  }

  getSkillCuratorRun(id: string): SkillCuratorRun | null {
    const row = this.db.prepare("SELECT * FROM skill_curator_runs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSkillCuratorRun(row) : null;
  }

  listSkillCuratorRuns(limit = 50): SkillCuratorRun[] {
    const rows = this.db.prepare("SELECT * FROM skill_curator_runs ORDER BY started_at DESC LIMIT ?").all(limit) as DbRow[];
    return rows.map(rowToSkillCuratorRun);
  }

  upsertSkillCuratorRun(run: SkillCuratorRun): SkillCuratorRun {
    upsertSkillCuratorRunRow(this.db, run);
    return run;
  }

  latestEventCreatedAt(): string | null {
    const row = this.db.prepare("SELECT created_at FROM events ORDER BY seq DESC LIMIT 1").get() as DbRow | undefined;
    return row ? String(row.created_at) : null;
  }

  getStandingIntent(id: string): StandingIntentRecord | null {
    const row = this.db.prepare("SELECT * FROM standing_intents WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToStandingIntent(row) : null;
  }

  listStandingIntents(state?: string): StandingIntentRecord[] {
    const rows = state
      ? this.db.prepare("SELECT * FROM standing_intents WHERE state = ? ORDER BY created_at DESC").all(state) as DbRow[]
      : this.db.prepare("SELECT * FROM standing_intents ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToStandingIntent);
  }

  upsertStandingIntent(intent: StandingIntentRecord): StandingIntentRecord {
    upsertStandingIntentRow(this.db, intent);
    return intent;
  }

  getAttentionItem(id: string): AttentionItem | null {
    const row = this.db.prepare("SELECT * FROM attention_items WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToAttentionItem(row) : null;
  }

  findOpenAttentionByDedupe(dedupeKey: string): AttentionItem | null {
    const row = this.db.prepare("SELECT * FROM attention_items WHERE dedupe_key = ? AND status IN ('open','snoozed')").get(dedupeKey) as DbRow | undefined;
    return row ? rowToAttentionItem(row) : null;
  }

  listAttentionItems(opts: { status?: string; limit?: number } = {}): AttentionItem[] {
    const rows = opts.status
      ? this.db.prepare("SELECT * FROM attention_items WHERE status = ? ORDER BY priority ASC, waiting_since ASC LIMIT ?").all(opts.status, opts.limit ?? 200) as DbRow[]
      : this.db.prepare("SELECT * FROM attention_items ORDER BY priority ASC, waiting_since ASC LIMIT ?").all(opts.limit ?? 200) as DbRow[];
    return rows.map(rowToAttentionItem);
  }

  upsertAttentionItem(item: AttentionItem): AttentionItem {
    upsertAttentionItemRow(this.db, item);
    return item;
  }

  insertHeartbeatRun(run: HeartbeatRun): HeartbeatRun {
    upsertHeartbeatRunRow(this.db, run);
    return run;
  }

  listHeartbeatRuns(limit = 50): HeartbeatRun[] {
    const rows = this.db.prepare("SELECT * FROM heartbeat_runs ORDER BY started_at DESC LIMIT ?").all(limit) as DbRow[];
    return rows.map(rowToHeartbeatRun);
  }

  latestHeartbeatRun(): HeartbeatRun | null {
    return this.listHeartbeatRuns(1)[0] ?? null;
  }

  getEntity(id: string): EntityRecord | null {
    const row = this.db.prepare("SELECT * FROM entities WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToEntity(row) : null;
  }

  listEntities(opts: { kind?: string; status?: string; limit?: number } = {}): EntityRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.kind) { filters.push("kind = ?"); params.push(opts.kind); }
    if (opts.status) { filters.push("status = ?"); params.push(opts.status); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM entities${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 500) as DbRow[];
    return rows.map(rowToEntity);
  }

  findEntitiesByName(name: string, kind?: string): EntityRecord[] {
    const normalized = normalizeOntologyText(name);
    const rows = kind
      ? this.db.prepare("SELECT * FROM entities WHERE kind = ? AND lower(canonical_name) = ? ORDER BY updated_at DESC").all(kind, normalized) as DbRow[]
      : this.db.prepare("SELECT * FROM entities WHERE lower(canonical_name) = ? ORDER BY updated_at DESC").all(normalized) as DbRow[];
    return rows.map(rowToEntity);
  }

  findEntitiesByAlias(normalized: string, kind?: string): EntityRecord[] {
    const rows = kind
      ? this.db.prepare(`SELECT e.* FROM entities e JOIN entity_aliases a ON a.entity_id = e.id
          WHERE a.normalized = ? AND e.kind = ? AND e.status = 'active' ORDER BY a.created_at DESC`).all(normalized, kind) as DbRow[]
      : this.db.prepare(`SELECT e.* FROM entities e JOIN entity_aliases a ON a.entity_id = e.id
          WHERE a.normalized = ? AND e.status = 'active' ORDER BY a.created_at DESC`).all(normalized) as DbRow[];
    return rows.map(rowToEntity);
  }

  upsertEntity(entity: EntityRecord): EntityRecord {
    upsertEntityRow(this.db, entity);
    return entity;
  }

  getEntityAlias(id: string): EntityAliasRecord | null {
    const row = this.db.prepare("SELECT * FROM entity_aliases WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToEntityAlias(row) : null;
  }

  listEntityAliases(entityId?: string): EntityAliasRecord[] {
    const rows = entityId
      ? this.db.prepare("SELECT * FROM entity_aliases WHERE entity_id = ? ORDER BY created_at").all(entityId) as DbRow[]
      : this.db.prepare("SELECT * FROM entity_aliases ORDER BY created_at").all() as DbRow[];
    return rows.map(rowToEntityAlias);
  }

  upsertEntityAlias(alias: EntityAliasRecord): EntityAliasRecord {
    upsertEntityAliasRow(this.db, alias);
    return alias;
  }

  listRelations(opts: { fromEntityId?: string; toEntityId?: string; predicate?: string; activeOnly?: boolean; limit?: number } = {}): RelationRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.fromEntityId) { filters.push("from_entity_id = ?"); params.push(opts.fromEntityId); }
    if (opts.toEntityId) { filters.push("to_entity_id = ?"); params.push(opts.toEntityId); }
    if (opts.predicate) { filters.push("predicate = ?"); params.push(opts.predicate); }
    if (opts.activeOnly) filters.push("valid_to IS NULL AND superseded_by IS NULL");
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM relations${where} ORDER BY recorded_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 500) as DbRow[];
    return rows.map(rowToRelation);
  }

  upsertRelation(relation: RelationRecord): RelationRecord {
    upsertRelationRow(this.db, relation);
    return relation;
  }

  getEntityState(id: string): EntityStateRecord | null {
    const row = this.db.prepare("SELECT * FROM entity_states WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToEntityState(row) : null;
  }

  listEntityStates(opts: { entityId?: string; key?: string; activeOnly?: boolean; limit?: number } = {}): EntityStateRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.entityId) { filters.push("entity_id = ?"); params.push(opts.entityId); }
    if (opts.key) { filters.push("key = ?"); params.push(opts.key); }
    if (opts.activeOnly) filters.push("valid_to IS NULL AND superseded_by IS NULL");
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM entity_states${where} ORDER BY valid_from DESC LIMIT ?`)
      .all(...params, opts.limit ?? 500) as DbRow[];
    return rows.map(rowToEntityState);
  }

  upsertEntityState(state: EntityStateRecord): EntityStateRecord {
    upsertEntityStateRow(this.db, state);
    return state;
  }

  getDecision(id: string): DecisionRecord | null {
    const row = this.db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToDecision(row) : null;
  }

  listDecisions(opts: { status?: string; goalId?: string; taskId?: string; subjectEntityId?: string; limit?: number } = {}): DecisionRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.status) { filters.push("status = ?"); params.push(opts.status); }
    if (opts.goalId) { filters.push("goal_id = ?"); params.push(opts.goalId); }
    if (opts.taskId) { filters.push("task_id = ?"); params.push(opts.taskId); }
    if (opts.subjectEntityId) { filters.push("subject_entity_id = ?"); params.push(opts.subjectEntityId); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM decisions${where} ORDER BY decided_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 200) as DbRow[];
    return rows.map(rowToDecision);
  }

  upsertDecision(decision: DecisionRecord): DecisionRecord {
    upsertDecisionRow(this.db, decision);
    return decision;
  }

  getCommitment(id: string): CommitmentRecord | null {
    const row = this.db.prepare("SELECT * FROM commitments WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToCommitment(row) : null;
  }

  listCommitments(opts: { status?: string; dueBefore?: string; goalId?: string; taskId?: string; limit?: number } = {}): CommitmentRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.status) { filters.push("status = ?"); params.push(opts.status); }
    if (opts.dueBefore) { filters.push("due_at IS NOT NULL AND due_at <= ?"); params.push(opts.dueBefore); }
    if (opts.goalId) { filters.push("goal_id = ?"); params.push(opts.goalId); }
    if (opts.taskId) { filters.push("task_id = ?"); params.push(opts.taskId); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM commitments${where} ORDER BY due_at IS NULL, due_at ASC LIMIT ?`)
      .all(...params, opts.limit ?? 200) as DbRow[];
    return rows.map(rowToCommitment);
  }

  upsertCommitment(commitment: CommitmentRecord): CommitmentRecord {
    upsertCommitmentRow(this.db, commitment);
    return commitment;
  }

  recordMention(mention: MentionRecord): MentionRecord {
    upsertMentionRow(this.db, mention);
    return mention;
  }

  listMentions(opts: { conversationId?: string; taskId?: string; normalized?: string; limit?: number } = {}): MentionRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.conversationId) { filters.push("conversation_id = ?"); params.push(opts.conversationId); }
    if (opts.taskId) { filters.push("task_id = ?"); params.push(opts.taskId); }
    if (opts.normalized) { filters.push("normalized = ?"); params.push(opts.normalized); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM mentions${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 500) as DbRow[];
    return rows.map(rowToMention);
  }

  saveContextPack(pack: ContextPack): ContextPack {
    upsertContextPackRow(this.db, pack);
    return pack;
  }

  getContextPack(id: string): ContextPack | null {
    const row = this.db.prepare("SELECT * FROM context_packs WHERE id = ?").get(id) as DbRow | undefined;
    if (!row) return null;
    return { ...rowToContextPack(row), items: this.listContextPackItems(id) };
  }

  findContextPackByHash(hash: string): ContextPack | null {
    const row = this.db.prepare("SELECT * FROM context_packs WHERE hash = ? ORDER BY created_at DESC LIMIT 1").get(hash) as DbRow | undefined;
    if (!row) return null;
    return { ...rowToContextPack(row), items: this.listContextPackItems(String(row.id)) };
  }

  listContextPacks(opts: { scopeKind?: string; scopeId?: string; limit?: number } = {}): ContextPack[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.scopeKind) { filters.push("scope_kind = ?"); params.push(opts.scopeKind); }
    if (opts.scopeId) { filters.push("scope_id = ?"); params.push(opts.scopeId); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM context_packs${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 100) as DbRow[];
    return rows.map((row) => ({ ...rowToContextPack(row), items: this.listContextPackItems(String(row.id)) }));
  }

  listContextPackItems(packId: string): ContextPackItem[] {
    const rows = this.db.prepare("SELECT * FROM context_pack_items WHERE pack_id = ? ORDER BY lane, score DESC").all(packId) as DbRow[];
    return rows.map(rowToContextPackItem);
  }

  invalidateContextPacksForEvidence(evidenceRef: string): number {
    const packs = this.db.prepare("SELECT DISTINCT pack_id FROM context_pack_items WHERE source_id = ?").all(evidenceRef) as DbRow[];
    for (const row of packs) {
      this.db.prepare("UPDATE context_packs SET hash = ?, omitted_json = ? WHERE id = ?")
        .run(`${String(row.pack_id)}:invalidated:${Date.now()}`, JSON.stringify([`证据 ${evidenceRef} 已遗忘`]), String(row.pack_id));
    }
    return packs.length;
  }

  linkMemoryEntity(link: MemoryEntityLink): MemoryEntityLink {
    this.db.prepare("INSERT OR IGNORE INTO memory_entities (memory_id, entity_id, relation) VALUES (?, ?, ?)")
      .run(link.memoryId, link.entityId, link.relation);
    return link;
  }

  listMemoryEntityLinks(opts: { memoryId?: string; entityId?: string } = {}): MemoryEntityLink[] {
    const rows = opts.memoryId
      ? this.db.prepare("SELECT * FROM memory_entities WHERE memory_id = ?").all(opts.memoryId) as DbRow[]
      : opts.entityId
        ? this.db.prepare("SELECT * FROM memory_entities WHERE entity_id = ?").all(opts.entityId) as DbRow[]
        : this.db.prepare("SELECT * FROM memory_entities").all() as DbRow[];
    return rows.map((row) => ({
      memoryId: String(row.memory_id),
      entityId: String(row.entity_id),
      relation: String(row.relation) as MemoryEntityLink["relation"]
    }));
  }

  upsertTaskEdge(edge: TaskEdge): TaskEdge {
    upsertTaskEdgeRow(this.db, edge);
    return edge;
  }

  listTaskEdges(opts: { parentTaskId?: string; childTaskId?: string } = {}): TaskEdge[] {
    const rows = opts.parentTaskId
      ? this.db.prepare("SELECT * FROM task_edges WHERE parent_task_id = ? ORDER BY created_at").all(opts.parentTaskId) as DbRow[]
      : opts.childTaskId
        ? this.db.prepare("SELECT * FROM task_edges WHERE child_task_id = ? ORDER BY created_at").all(opts.childTaskId) as DbRow[]
        : this.db.prepare("SELECT * FROM task_edges ORDER BY created_at").all() as DbRow[];
    return rows.map(rowToTaskEdge);
  }

  upsertPreparedAction(action: PreparedActionRecord): PreparedActionRecord {
    upsertPreparedActionRow(this.db, action);
    return action;
  }

  getPreparedAction(id: string): PreparedActionRecord | null {
    const row = this.db.prepare("SELECT * FROM prepared_actions WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToPreparedAction(row) : null;
  }

  listPreparedActions(opts: { taskId?: string; status?: string; limit?: number } = {}): PreparedActionRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.taskId) { filters.push("task_id = ?"); params.push(opts.taskId); }
    if (opts.status) { filters.push("status = ?"); params.push(opts.status); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM prepared_actions${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 100) as DbRow[];
    return rows.map(rowToPreparedAction);
  }

  upsertThreadSubscription(subscription: ThreadSubscriptionRecord): ThreadSubscriptionRecord {
    upsertThreadSubscriptionRow(this.db, subscription);
    return subscription;
  }

  listThreadSubscriptions(opts: { threadKey?: string; taskId?: string; status?: string } = {}): ThreadSubscriptionRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.threadKey) { filters.push("thread_key = ?"); params.push(opts.threadKey); }
    if (opts.taskId) { filters.push("task_id = ?"); params.push(opts.taskId); }
    if (opts.status) { filters.push("status = ?"); params.push(opts.status); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM thread_subscriptions${where} ORDER BY updated_at DESC`).all(...params) as DbRow[];
    return rows.map(rowToThreadSubscription);
  }

  getBackgroundToolJob(id: string): BackgroundToolJob | null {
    const row = this.db.prepare("SELECT * FROM background_tool_jobs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToBackgroundToolJob(row) : null;
  }

  listBackgroundToolJobs(opts: { taskId?: string; runId?: string; status?: string; limit?: number } = {}): BackgroundToolJob[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.taskId) { filters.push("task_id = ?"); params.push(opts.taskId); }
    if (opts.runId) { filters.push("run_id = ?"); params.push(opts.runId); }
    if (opts.status) { filters.push("status = ?"); params.push(opts.status); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM background_tool_jobs${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 200) as DbRow[];
    return rows.map(rowToBackgroundToolJob);
  }

  upsertBackgroundToolJob(job: BackgroundToolJob): BackgroundToolJob {
    upsertBackgroundToolJobRow(this.db, job);
    return job;
  }

  recordWatchdogEvent(event: WatchdogEvent): WatchdogEvent {
    upsertWatchdogEventRow(this.db, event);
    return event;
  }

  listWatchdogEvents(opts: { taskId?: string; limit?: number } = {}): WatchdogEvent[] {
    const rows = opts.taskId
      ? this.db.prepare("SELECT * FROM watchdog_events WHERE task_id = ? ORDER BY created_at DESC LIMIT ?").all(opts.taskId, opts.limit ?? 200) as DbRow[]
      : this.db.prepare("SELECT * FROM watchdog_events ORDER BY created_at DESC LIMIT ?").all(opts.limit ?? 200) as DbRow[];
    return rows.map(rowToWatchdogEvent);
  }

  recordAttentionFeedback(feedback: AttentionFeedbackRecord): AttentionFeedbackRecord {
    this.db.prepare(`INSERT INTO attention_feedback
      (id, attention_id, kind, action, time_of_day, channel, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET action=excluded.action, time_of_day=excluded.time_of_day, channel=excluded.channel`)
      .run(feedback.id, feedback.attentionId, feedback.kind, feedback.action, feedback.timeOfDay, feedback.channel, feedback.createdAt);
    return feedback;
  }

  listAttentionFeedback(opts: { attentionId?: string; kind?: string; since?: string; limit?: number } = {}): AttentionFeedbackRecord[] {
    const filters: string[] = [];
    const params: SQLInputValue[] = [];
    if (opts.attentionId) { filters.push("attention_id = ?"); params.push(opts.attentionId); }
    if (opts.kind) { filters.push("kind = ?"); params.push(opts.kind); }
    if (opts.since) { filters.push("created_at >= ?"); params.push(opts.since); }
    const where = filters.length > 0 ? ` WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT * FROM attention_feedback${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 500) as DbRow[];
    return rows.map(rowToAttentionFeedback);
  }

  recordIntakeDecision(decision: IntakeDecisionRecord): IntakeDecisionRecord {
    this.db.prepare(`INSERT INTO intake_decisions (id, source_ref, route, reason, confidence, created_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET route=excluded.route, reason=excluded.reason,
      confidence=excluded.confidence`).run(decision.id, decision.sourceRef, decision.route, decision.reason, decision.confidence, decision.createdAt);
    return decision;
  }

  listIntakeDecisions(limit = 200): IntakeDecisionRecord[] {
    return (this.db.prepare("SELECT * FROM intake_decisions ORDER BY created_at DESC LIMIT ?").all(limit) as DbRow[]).map(rowToIntakeDecision);
  }

  forgetOntologyEvidence(evidenceRef: string, now = new Date().toISOString()): {
    relations: number; states: number; decisions: number; commitments: number; mentions: number; packs: number; entities: number;
  } {
    const affected = this.db.prepare("SELECT DISTINCT entity_id, id FROM entity_states WHERE evidence_refs_json LIKE ?").all(`%${evidenceRef}%`) as DbRow[];
    const relations = Number(this.db.prepare("UPDATE relations SET valid_to = ?, superseded_by = 'forgotten' WHERE evidence_refs_json LIKE ? AND valid_to IS NULL").run(now, `%${evidenceRef}%`).changes);
    const states = Number(this.db.prepare("UPDATE entity_states SET valid_to = ?, superseded_by = 'forgotten', confidence = 'stale' WHERE evidence_refs_json LIKE ? AND valid_to IS NULL").run(now, `%${evidenceRef}%`).changes);
    const decisions = Number(this.db.prepare("UPDATE decisions SET status = 'revoked' WHERE evidence_refs_json LIKE ? AND status = 'active'").run(`%${evidenceRef}%`).changes);
    const commitments = Number(this.db.prepare("UPDATE commitments SET status = 'cancelled', confidence = 'stale', updated_at = ? WHERE evidence_refs_json LIKE ? AND status = 'open'").run(now, `%${evidenceRef}%`).changes);
    const mentions = Number(this.db.prepare("UPDATE mentions SET entity_id = NULL, resolution = 'unresolved', candidates_json = '[]', confidence = 0 WHERE id IN (SELECT m.id FROM mentions m WHERE m.entity_id IN (SELECT DISTINCT entity_id FROM entity_states WHERE superseded_by = 'forgotten'))").run().changes);
    const entities = Number(this.db.prepare("UPDATE entities SET status = 'deleted', updated_at = ? WHERE id IN (SELECT DISTINCT entity_id FROM entity_states WHERE evidence_refs_json LIKE ?)").run(now, `%${evidenceRef}%`).changes);
    let packs = this.invalidateContextPacksForEvidence(evidenceRef);
    for (const row of affected) {
      packs += this.invalidateContextPacksForEvidence(String(row.id));
      packs += this.invalidateContextPacksForEvidence(String(row.entity_id));
    }
    return { relations, states, decisions, commitments, mentions, packs, entities };
  }

  private migrate(): void {
    const hooks = {
      getMeta: (key: string): string | null => {
        // A downgraded fixture can keep the applied marker while dropping
        // columns (tests do this by resetting PRAGMA user_version). Treat the
        // migration as pending whenever the recorded schema version is behind.
        if (key.startsWith("migration.applied.")) {
          const version = Number((this.db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined)?.user_version ?? 0);
          if (version < CURRENT_SCHEMA_VERSION) return null;
        }
        return this.getMeta(key);
      },
      setMeta: (key: string, value: string): void => this.setMeta(key, value)
    };
    runMigrations(this.db, [{
      id: `runtime-schema-${CURRENT_SCHEMA_VERSION}`,
      up: (db) => applyRuntimeSchema(db, hooks.setMeta)
    }], hooks);
    // The runtime marker predates the file-backed memory columns. Ensure them
    // on every open so an existing database can switch storage without a full
    // schema-version bump.
    ensureColumn(this.db, "memories", "file_path", "TEXT");
    ensureColumn(this.db, "memories", "feedback_score", "REAL NOT NULL DEFAULT 0");
    ensureColumn(this.db, "memories", "feedback_at", "TEXT");
    ensureColumn(this.db, "memory_settings", "preference_capture", "TEXT NOT NULL DEFAULT 'review'");
    ensureColumn(this.db, "memory_settings", "always_on_max_items", "INTEGER NOT NULL DEFAULT 3");
    ensureColumn(this.db, "memory_settings", "always_on_max_chars", "INTEGER NOT NULL DEFAULT 1200");
    ensureColumn(this.db, "memory_settings", "chat_max_items", "INTEGER NOT NULL DEFAULT 4");
    ensureColumn(this.db, "memory_settings", "task_max_items", "INTEGER NOT NULL DEFAULT 6");
    ensureColumn(this.db, "memory_settings", "feedback_enabled", "INTEGER NOT NULL DEFAULT 1");
    ensureColumn(this.db, "memory_settings", "method_auto_learn", "INTEGER NOT NULL DEFAULT 0");
  }

  private ensureInstanceId(): string {
    const existing = this.getMeta("instanceId");
    if (existing) return existing;
    const id = randomUUID();
    const now = new Date().toISOString();
    this.setMeta("instanceId", id, now);
    this.setMeta("createdAt", now, now);
    return id;
  }

  getMeta(key: string): string | null {
    return this.meta.get(key);
  }

  setMeta(key: string, value: string, updatedAt = new Date().toISOString()): void {
    this.meta.set(key, value, updatedAt);
  }

  getAppSetting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as DbRow | undefined;
    return row ? String(row.value) : null;
  }

  setAppSetting(key: string, value: string, updatedAt = new Date().toISOString()): void {
    this.db.prepare(
      "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"
    ).run(key, value, updatedAt);
  }

  deleteAppSetting(key: string): void {
    this.db.prepare("DELETE FROM app_settings WHERE key = ?").run(key);
  }

  listModelProfiles(): ModelProfileRecord[] {
    return (this.db.prepare("SELECT * FROM model_profiles ORDER BY created_at ASC").all() as DbRow[]).map(rowToModelProfile);
  }

  getModelProfile(id: string): ModelProfileRecord | null {
    const row = this.db.prepare("SELECT * FROM model_profiles WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToModelProfile(row) : null;
  }

  upsertModelProfile(profile: ModelProfileRecord): ModelProfileRecord {
    this.db.prepare(
      `INSERT INTO model_profiles (id, name, provider_id, provider_name, protocol, base_url, model, context_window_tokens, max_output_tokens, api_key_cipher, is_local, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name=excluded.name, provider_id=excluded.provider_id, provider_name=excluded.provider_name,
         protocol=excluded.protocol, base_url=excluded.base_url, model=excluded.model,
         context_window_tokens=excluded.context_window_tokens, max_output_tokens=excluded.max_output_tokens,
         api_key_cipher=excluded.api_key_cipher, is_local=excluded.is_local, updated_at=excluded.updated_at`
    ).run(
      profile.id, profile.name, profile.providerId, profile.providerName, profile.protocol,
      profile.baseUrl, profile.model, profile.contextWindowTokens, profile.maxOutputTokens, profile.apiKeyCipher, profile.isLocal ? 1 : 0,
      profile.createdAt, profile.updatedAt
    );
    return profile;
  }

  deleteModelProfile(id: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("UPDATE executor_model_bindings SET profile_id = NULL, updated_at = ? WHERE profile_id = ?")
        .run(new Date().toISOString(), id);
      this.db.prepare("DELETE FROM model_profiles WHERE id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listExecutorModelBindings(): ExecutorModelBinding[] {
    return (this.db.prepare("SELECT * FROM executor_model_bindings ORDER BY executor_id ASC").all() as DbRow[])
      .map(rowToExecutorModelBinding);
  }

  getExecutorModelBinding(executorId: string): ExecutorModelBinding | null {
    const row = this.db.prepare("SELECT * FROM executor_model_bindings WHERE executor_id = ?").get(executorId) as DbRow | undefined;
    return row ? rowToExecutorModelBinding(row) : null;
  }

  setExecutorModelBinding(binding: ExecutorModelBinding): ExecutorModelBinding {
    const updatedAt = binding.updatedAt ?? new Date().toISOString();
    this.db.prepare(
      `INSERT INTO executor_model_bindings (executor_id, profile_id, protocol_override, model_override, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(executor_id) DO UPDATE SET profile_id=excluded.profile_id, protocol_override=excluded.protocol_override,
         model_override=excluded.model_override, updated_at=excluded.updated_at`
    ).run(binding.executorId, binding.profileId, binding.protocolOverride, binding.modelOverride, updatedAt);
    return { ...binding, updatedAt };
  }

  deleteExecutorModelBinding(executorId: string): void {
    this.db.prepare("DELETE FROM executor_model_bindings WHERE executor_id = ?").run(executorId);
  }

  getSettingsMigration(id: string): SettingsMigrationRecord | null {
    const row = this.db.prepare("SELECT * FROM settings_migrations WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSettingsMigration(row) : null;
  }

  listSettingsMigrations(): SettingsMigrationRecord[] {
    return (this.db.prepare("SELECT * FROM settings_migrations ORDER BY created_at ASC").all() as DbRow[])
      .map(rowToSettingsMigration);
  }

  upsertSettingsMigration(record: SettingsMigrationRecord): SettingsMigrationRecord {
    this.db.prepare(
      `INSERT INTO settings_migrations (id, source_path, backup_path, status, error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET source_path=excluded.source_path, backup_path=excluded.backup_path,
         status=excluded.status, error=excluded.error, updated_at=excluded.updated_at`
    ).run(
      record.id, record.sourcePath, record.backupPath, record.status, record.error,
      record.createdAt, record.updatedAt
    );
    return record;
  }

  getAppMeta(): AppMeta {
    const schemaVersion = Number(this.getMeta("schemaVersion") ?? 2);
    const createdAt = this.getMeta("createdAt") ?? new Date().toISOString();
    const updatedAt = this.getMeta("metaUpdatedAt") ?? createdAt;
    return { instanceId: this.instanceId, schemaVersion, createdAt, updatedAt };
  }

  close(): void {
    this.db.close();
  }

  appendEvent(event: NewEvent, origin?: { instanceId: string; seq: number | null }): EventEnvelope {
    return this.appendEvents([event], origin)[0]!;
  }

  appendEvents(events: NewEvent[], origin?: { instanceId: string; seq: number | null }): EventEnvelope[] {
    if (events.length === 0) return [];
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const envelopes: EventEnvelope[] = [];
      for (const event of events) {
        const createdAt = event.createdAt ?? new Date().toISOString();
        const id = event.id ?? randomUUID();
        const originInstanceId = origin?.instanceId ?? this.instanceId;
        const originSeq = origin?.seq ?? null;
        const result = this.db.prepare(
          "INSERT INTO events (id, type, task_id, run_id, payload_json, origin_instance_id, origin_seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        ).run(id, event.type, event.taskId ?? null, event.runId ?? null, JSON.stringify(event.payload), originInstanceId, originSeq, createdAt);
        const seq = Number(result.lastInsertRowid);
        if (originSeq === null) {
          this.db.prepare("UPDATE events SET origin_seq = ? WHERE seq = ?").run(seq, seq);
        }
        const envelope: EventEnvelope = {
          seq, id, type: event.type,
          taskId: event.taskId ?? null, runId: event.runId ?? null, payload: event.payload,
          originInstanceId, originSeq: originSeq ?? seq, createdAt
        };
        this.applyProjectionEvent(envelope);
        envelopes.push(envelope);
      }
      this.db.exec("COMMIT");
      return envelopes;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  listEvents(afterSeq = 0, taskId?: string): EventEnvelope[] {
    const statement = taskId
      ? this.db.prepare("SELECT * FROM events WHERE seq > ? AND task_id = ? ORDER BY seq ASC")
      : this.db.prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq ASC");
    const rows = (taskId ? statement.all(afterSeq, taskId) : statement.all(afterSeq)) as DbRow[];
    return rows.map(rowToEvent);
  }

  listEventsForRun(runId: string, afterSeq = 0): EventEnvelope[] {
    const rows = this.db.prepare(
      "SELECT * FROM events WHERE run_id = ? AND seq > ? ORDER BY seq ASC"
    ).all(runId, afterSeq) as DbRow[];
    return rows.map(rowToEvent);
  }

  getEventBySeq(seq: number): EventEnvelope | null {
    const row = this.db.prepare("SELECT * FROM events WHERE seq = ?").get(seq) as DbRow | undefined;
    return row ? rowToEvent(row) : null;
  }

  getEventById(id: string): EventEnvelope | null {
    const row = this.db.prepare("SELECT * FROM events WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToEvent(row) : null;
  }

  getSyncPeer(id: string): SyncPeer | null {
    const row = this.db.prepare("SELECT * FROM sync_peers WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSyncPeer(row) : null;
  }

  getSyncPeerByTokenHash(tokenHash: string): SyncPeer | null {
    const row = this.db.prepare("SELECT * FROM sync_peers WHERE token_hash = ?").get(tokenHash) as DbRow | undefined;
    return row ? rowToSyncPeer(row) : null;
  }

  getSyncPeerTokenCipher(id: string): string | null {
    const row = this.db.prepare("SELECT token_cipher FROM sync_peers WHERE id = ?").get(id) as DbRow | undefined;
    return row?.token_cipher == null ? null : String(row.token_cipher);
  }

  listSyncPeers(): SyncPeer[] {
    return (this.db.prepare("SELECT * FROM sync_peers ORDER BY created_at DESC").all() as DbRow[]).map(rowToSyncPeer);
  }

  getSyncConflict(id: string): SyncConflict | null {
    const row = this.db.prepare("SELECT * FROM sync_conflicts WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToSyncConflict(row) : null;
  }

  listSyncConflicts(status?: string): SyncConflict[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM sync_conflicts WHERE status = ? ORDER BY created_at DESC").all(status) as DbRow[]
      : this.db.prepare("SELECT * FROM sync_conflicts ORDER BY created_at DESC").all() as DbRow[];
    return rows.map(rowToSyncConflict);
  }

  getTaskLease(taskId: string): TaskLease | null {
    const row = this.db.prepare("SELECT * FROM task_leases WHERE task_id = ?").get(taskId) as DbRow | undefined;
    return row ? rowToTaskLease(row) : null;
  }

  listTaskLeases(): TaskLease[] {
    return (this.db.prepare("SELECT * FROM task_leases ORDER BY expires_at ASC").all() as DbRow[]).map(rowToTaskLease);
  }

  getConnectionSession(id: string): ConnectionSession | null {
    const row = this.db.prepare("SELECT * FROM connection_sessions WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToConnectionSession(row) : null;
  }

  getConnectionSessionByDevice(deviceId: string, userId: string): ConnectionSession | null {
    const row = this.db.prepare("SELECT * FROM connection_sessions WHERE device_id = ? AND user_id = ?").get(deviceId, userId) as DbRow | undefined;
    return row ? rowToConnectionSession(row) : null;
  }

  listConnectionSessions(): ConnectionSession[] {
    return (this.db.prepare("SELECT * FROM connection_sessions ORDER BY updated_at DESC").all() as DbRow[]).map(rowToConnectionSession);
  }

  getConnectionOutboxItem(id: string): ConnectionOutboxItem | null {
    const row = this.db.prepare("SELECT * FROM connection_outbox WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToConnectionOutboxItem(row) : null;
  }

  getConnectionOutboxByIdempotencyKey(connectionId: string, idempotencyKey: string): ConnectionOutboxItem | null {
    const row = this.db.prepare("SELECT * FROM connection_outbox WHERE connection_id = ? AND idempotency_key = ?").get(connectionId, idempotencyKey) as DbRow | undefined;
    return row ? rowToConnectionOutboxItem(row) : null;
  }

  listConnectionOutbox(connectionId: string, status?: string): ConnectionOutboxItem[] {
    const rows = status
      ? this.db.prepare("SELECT * FROM connection_outbox WHERE connection_id = ? AND status = ? ORDER BY created_at ASC").all(connectionId, status) as DbRow[]
      : this.db.prepare("SELECT * FROM connection_outbox WHERE connection_id = ? ORDER BY created_at ASC").all(connectionId) as DbRow[];
    return rows.map(rowToConnectionOutboxItem);
  }

  eventTimestampAtOrBefore(seq: number): string | null {
    const row = this.db.prepare("SELECT created_at FROM events WHERE seq <= ? ORDER BY seq DESC LIMIT 1").get(seq) as DbRow | undefined;
    return row?.created_at == null ? null : String(row.created_at);
  }

  getBackupRecord(id: string): BackupRecord | null {
    const row = this.db.prepare("SELECT * FROM backup_records WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToBackupRecord(row) : null;
  }

  listBackupRecords(): BackupRecord[] {
    return (this.db.prepare("SELECT * FROM backup_records ORDER BY created_at DESC").all() as DbRow[])
      .map(rowToBackupRecord);
  }

  addBackupRecord(record: BackupRecord): BackupRecord {
    this.db.prepare(
      "INSERT INTO backup_records (id, kind, path, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(record.id, record.kind, record.path, record.bytes, record.sha256, record.createdAt);
    return record;
  }

  createMaintenanceRun(run: MaintenanceRun): MaintenanceRun {
    this.db.prepare(
      "INSERT INTO maintenance_runs (id, started_at, ended_at, status, actions_json, error) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(run.id, run.startedAt, run.endedAt, run.status, JSON.stringify(run.actions), run.error);
    return run;
  }

  finishMaintenanceRun(run: MaintenanceRun): MaintenanceRun {
    this.db.prepare(
      "UPDATE maintenance_runs SET ended_at = ?, status = ?, actions_json = ?, error = ? WHERE id = ?"
    ).run(run.endedAt, run.status, JSON.stringify(run.actions), run.error, run.id);
    return run;
  }

  getMaintenanceRun(id: string): MaintenanceRun | null {
    const row = this.db.prepare("SELECT * FROM maintenance_runs WHERE id = ?").get(id) as DbRow | undefined;
    return row ? rowToMaintenanceRun(row) : null;
  }

  listMaintenanceRuns(limit = 20): MaintenanceRun[] {
    const bounded = Math.max(1, Math.min(200, Math.floor(limit)));
    return (this.db.prepare("SELECT * FROM maintenance_runs ORDER BY started_at DESC LIMIT ?").all(bounded) as DbRow[])
      .map(rowToMaintenanceRun);
  }

  latestMaintenanceRun(): MaintenanceRun | null {
    const row = this.db.prepare("SELECT * FROM maintenance_runs ORDER BY started_at DESC LIMIT 1").get() as DbRow | undefined;
    return row ? rowToMaintenanceRun(row) : null;
  }


  protected applyProjectionEvent(_event: EventEnvelope): void {
    // Projection is applied by the topmost repository once all domains are loaded.
  }

}
