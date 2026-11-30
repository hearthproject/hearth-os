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
export function mcpStatus(value: unknown): McpServerStatus {
  return value === "ready" || value === "error" ? value : "unchecked";
}

export function rowToTaskWorktree(row: DbRow): TaskWorktree {
  return {
    taskId: String(row.task_id),
    projectId: String(row.project_id),
    path: String(row.path),
    branch: String(row.branch),
    baseBranch: String(row.base_branch),
    baseSha: String(row.base_sha),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToModelProfile(row: DbRow): ModelProfileRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    providerId: String(row.provider_id),
    providerName: String(row.provider_name),
    protocol: String(row.protocol) as ModelProfileRecord["protocol"],
    baseUrl: String(row.base_url),
    model: String(row.model),
    contextWindowTokens: Number(row.context_window_tokens ?? 128000),
    maxOutputTokens: Number(row.max_output_tokens ?? 8000),
    apiKeyCipher: row.api_key_cipher == null ? null : String(row.api_key_cipher),
    isLocal: Number(row.is_local) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToExecutorModelBinding(row: DbRow): ExecutorModelBinding {
  return {
    executorId: String(row.executor_id) as ExecutorModelBinding["executorId"],
    profileId: row.profile_id == null ? null : String(row.profile_id),
    protocolOverride: row.protocol_override == null ? null : String(row.protocol_override) as ExecutorModelBinding["protocolOverride"],
    modelOverride: row.model_override == null ? null : String(row.model_override),
    updatedAt: String(row.updated_at)
  };
}

export function rowToSettingsMigration(row: DbRow): SettingsMigrationRecord {
  return {
    id: String(row.id),
    sourcePath: String(row.source_path),
    backupPath: row.backup_path == null ? null : String(row.backup_path),
    status: String(row.status) as SettingsMigrationRecord["status"],
    error: row.error == null ? null : String(row.error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToSyncPeer(row: DbRow): SyncPeer {
  return {
    id: String(row.id),
    name: String(row.name),
    baseUrl: String(row.base_url),
    status: String(row.status) as SyncPeer["status"],
    tokenHash: String(row.token_hash),
    lastPullSeq: Number(row.last_pull_seq),
    lastPullAt: row.last_pull_at == null ? null : String(row.last_pull_at),
    lastError: row.last_error == null ? null : String(row.last_error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function upsertSyncPeer(db: DatabaseSync, peer: SyncPeer & { tokenCipher?: string | null; remoteInstanceId?: string | null }): void {
  db.prepare(
    "INSERT INTO sync_peers (id, name, base_url, status, token_hash, last_pull_seq, last_pull_at, last_error, token_cipher, remote_instance_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, base_url=excluded.base_url, status=excluded.status, token_hash=excluded.token_hash, last_pull_seq=excluded.last_pull_seq, last_pull_at=excluded.last_pull_at, last_error=excluded.last_error, token_cipher=COALESCE(excluded.token_cipher, sync_peers.token_cipher), remote_instance_id=COALESCE(excluded.remote_instance_id, sync_peers.remote_instance_id), updated_at=excluded.updated_at"
  ).run(
    peer.id, peer.name, peer.baseUrl, peer.status, peer.tokenHash, peer.lastPullSeq, peer.lastPullAt, peer.lastError,
    peer.tokenCipher ?? null, peer.remoteInstanceId ?? null, peer.createdAt, peer.updatedAt
  );
}

export function rowToSyncConflict(row: DbRow): SyncConflict {
  return {
    id: String(row.id),
    entityType: String(row.entity_type),
    entityId: String(row.entity_id),
    localUpdatedAt: row.local_updated_at == null ? null : String(row.local_updated_at),
    remoteUpdatedAt: row.remote_updated_at == null ? null : String(row.remote_updated_at),
    localPayload: JSON.parse(String(row.local_payload_json)),
    remotePayload: JSON.parse(String(row.remote_payload_json)),
    status: String(row.status) as SyncConflict["status"],
    createdAt: String(row.created_at),
    resolvedAt: row.resolved_at == null ? null : String(row.resolved_at)
  };
}

export function upsertSyncConflict(db: DatabaseSync, conflict: SyncConflict): void {
  db.prepare(
    "INSERT INTO sync_conflicts (id, entity_type, entity_id, local_updated_at, remote_updated_at, local_payload_json, remote_payload_json, status, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, resolved_at=excluded.resolved_at"
  ).run(
    conflict.id, conflict.entityType, conflict.entityId, conflict.localUpdatedAt, conflict.remoteUpdatedAt,
    JSON.stringify(conflict.localPayload), JSON.stringify(conflict.remotePayload), conflict.status, conflict.createdAt, conflict.resolvedAt
  );
}

export function rowToTaskLease(row: DbRow): TaskLease {
  return {
    taskId: String(row.task_id),
    ownerInstanceId: String(row.owner_instance_id),
    ownerDeviceId: row.owner_device_id == null ? null : String(row.owner_device_id),
    epoch: Number(row.epoch),
    expiresAt: String(row.expires_at),
    heartbeatAt: String(row.heartbeat_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function rowToConnectionSession(row: DbRow): ConnectionSession {
  return {
    id: String(row.id),
    deviceId: String(row.device_id),
    userId: String(row.user_id),
    generation: Number(row.generation),
    cursor: row.cursor == null ? null : Number(row.cursor),
    scopes: JSON.parse(String(row.scopes_json)),
    pendingScopes: row.pending_scopes_json == null ? [] : JSON.parse(String(row.pending_scopes_json)),
    status: String(row.status) as ConnectionSession["status"],
    lastError: row.last_error == null ? null : String(row.last_error),
    connectedAt: String(row.connected_at),
    expiresAt: String(row.expires_at),
    lastHeartbeatAt: String(row.last_heartbeat_at),
    cursorAt: String(row.cursor_at),
    disconnectedAt: row.disconnected_at == null ? null : String(row.disconnected_at),
    disconnectReason: row.disconnect_reason == null ? null : String(row.disconnect_reason),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function upsertConnectionSession(db: DatabaseSync, session: ConnectionSession): void {
  db.prepare(
    `INSERT INTO connection_sessions (id, device_id, user_id, generation, cursor, scopes_json, pending_scopes_json, status, last_error, connected_at, expires_at, last_heartbeat_at, cursor_at, disconnected_at, disconnect_reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       device_id=excluded.device_id, user_id=excluded.user_id, generation=excluded.generation,
       cursor=excluded.cursor, scopes_json=excluded.scopes_json, pending_scopes_json=excluded.pending_scopes_json,
       status=excluded.status, last_error=excluded.last_error, connected_at=excluded.connected_at,
       expires_at=excluded.expires_at, last_heartbeat_at=excluded.last_heartbeat_at, cursor_at=excluded.cursor_at,
       disconnected_at=excluded.disconnected_at, disconnect_reason=excluded.disconnect_reason, updated_at=excluded.updated_at`
  ).run(
    session.id, session.deviceId, session.userId, session.generation, session.cursor,
    JSON.stringify(session.scopes), JSON.stringify(session.pendingScopes), session.status, session.lastError,
    session.connectedAt, session.expiresAt, session.lastHeartbeatAt, session.cursorAt,
    session.disconnectedAt, session.disconnectReason, session.createdAt, session.updatedAt
  );
}

export function rowToConnectionOutboxItem(row: DbRow): ConnectionOutboxItem {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    generation: Number(row.generation),
    deviceId: String(row.device_id),
    userId: String(row.user_id),
    scope: String(row.scope),
    kind: String(row.kind),
    idempotencyKey: String(row.idempotency_key),
    payload: JSON.parse(String(row.payload_json)),
    status: String(row.status) as ConnectionOutboxItem["status"],
    error: row.error == null ? null : String(row.error),
    effectId: row.effect_id == null ? null : String(row.effect_id),
    result: row.result_json == null ? null : JSON.parse(String(row.result_json)),
    submittedAt: row.submitted_at == null ? null : String(row.submitted_at),
    committedAt: row.committed_at == null ? null : String(row.committed_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function upsertConnectionOutboxItem(db: DatabaseSync, item: ConnectionOutboxItem): void {
  db.prepare(
    `INSERT INTO connection_outbox (id, connection_id, generation, device_id, user_id, scope, kind, idempotency_key, payload_json, status, error, effect_id, result_json, submitted_at, committed_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       generation=excluded.generation, status=excluded.status, error=excluded.error, effect_id=excluded.effect_id,
       result_json=excluded.result_json, submitted_at=excluded.submitted_at, committed_at=excluded.committed_at,
       updated_at=excluded.updated_at`
  ).run(
    item.id, item.connectionId, item.generation, item.deviceId, item.userId, item.scope, item.kind,
    item.idempotencyKey, JSON.stringify(item.payload), item.status, item.error, item.effectId,
    item.result == null ? null : JSON.stringify(item.result), item.submittedAt, item.committedAt,
    item.createdAt, item.updatedAt
  );
}

export function rowToBackupRecord(row: DbRow): BackupRecord {
  return {
    id: String(row.id),
    kind: String(row.kind),
    path: String(row.path),
    bytes: Number(row.bytes),
    sha256: String(row.sha256),
    createdAt: String(row.created_at)
  };
}

export function rowToMaintenanceRun(row: DbRow): MaintenanceRun {
  return {
    id: String(row.id),
    startedAt: String(row.started_at),
    endedAt: row.ended_at == null ? null : String(row.ended_at),
    status: String(row.status) as MaintenanceRun["status"],
    actions: JSON.parse(String(row.actions_json)) as Record<string, number>,
    error: row.error == null ? null : String(row.error)
  };
}

export function upsertTaskLease(db: DatabaseSync, lease: TaskLease): void {
  db.prepare(
    "INSERT INTO task_leases (task_id, owner_instance_id, owner_device_id, epoch, expires_at, heartbeat_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET owner_instance_id=excluded.owner_instance_id, owner_device_id=excluded.owner_device_id, epoch=excluded.epoch, expires_at=excluded.expires_at, heartbeat_at=excluded.heartbeat_at, updated_at=excluded.updated_at"
  ).run(
    lease.taskId, lease.ownerInstanceId, lease.ownerDeviceId, lease.epoch, lease.expiresAt,
    lease.heartbeatAt, lease.createdAt, lease.updatedAt
  );
}

