import type { ApprovalMode, ExecutorId, RunUsage, TaskInput, TaskKind, TaskNetworkMode, TaskPermissions } from "./core.ts";
import type { FailureClass } from "./context.ts";

export const TASK_PROPOSAL_STATUSES = ["pending", "confirmed", "rejected", "expired"] as const;
export type TaskProposalStatus = (typeof TASK_PROPOSAL_STATUSES)[number];

export interface TaskProposalRecord {
  id: string;
  conversationId: string;
  title: string;
  goal: string;
  executorId: ExecutorId;
  taskKind: TaskKind;
  expectedOutputs: string[];
  permissions: TaskPermissions;
  inputs: TaskInput[];
  reason: string;
  status: TaskProposalStatus;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
}

export type ScheduleRunStatus = "queued" | "running" | "completed" | "failed" | "skipped" | "cancelled";

export const SCHEDULE_CATCH_UP_POLICIES = ["skip", "run_once", "run_all_bounded"] as const;
export type ScheduleCatchUpPolicy = (typeof SCHEDULE_CATCH_UP_POLICIES)[number];

export interface ScheduleRecord {
  id: string;
  name: string;
  prompt: string;
  cron: string;
  timezone: string;
  enabled: boolean;
  conversationId: string;
  executorId: ExecutorId;
  approvalMode: ApprovalMode;
  taskKind: TaskKind;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastTaskId: string | null;
  lastStatus: ScheduleRunStatus | null;
  catchUpPolicy: ScheduleCatchUpPolicy;
  catchUpMaxRuns: number;
  priority: number;
  failureCount: number;
  cooldownUntil: string | null;
  deleteAfterRun: boolean;
  pausedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleRunRecord {
  id: string;
  scheduleId: string;
  scheduledFor: string;
  taskId: string | null;
  effectId: string | null;
  idempotencyKey: string | null;
  attempt: number;
  failureClass: FailureClass | null;
  receipt: Record<string, unknown> | null;
  status: ScheduleRunStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunCheckpointRecord {
  id: string;
  runId: string;
  taskId: string;
  seq: number;
  kind: string;
  path: string;
  sha256: string;
  usage: RunUsage | null;
  /** Event-log sequence of the durable checkpoint snapshot. */
  eventSeq?: number;
  createdAt: string;
  proof?: RunCheckpointProof;
}

export interface RunCheckpointProof {
  attemptId: string;
  identity: {
    executorId: string;
    runtimeVersion: string;
    modelId?: string;
  };
  phasePrefix: string[];
  hostResult?: unknown;
  validation?: {
    status: "passed" | "failed" | "not_required";
    evidenceRefs: string[];
  };
  effectReceipts: string[];
  preparedIntents: string[];
  permissionsDigest?: string;
  networkMode?: TaskNetworkMode;
  workspaceDigest?: string;
  journalSeq?: number;
  journalPath?: string;
  createdAt: string;
}

export type GitFileStatus = "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflicted";

export interface GitFileChange {
  path: string;
  oldPath?: string | null;
  status: GitFileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
  staged: boolean;
  unstaged: boolean;
}

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authoredAt: string;
}

export interface GitCheckSummary {
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
}

export interface GitPullRequestView {
  number: number;
  url: string;
  title: string;
  state: string;
  draft: boolean;
  mergeable: string | null;
  reviewDecision: string | null;
  headSha: string | null;
  updatedAt: string | null;
  checks: GitCheckSummary[];
}

export interface GitRepositoryView {
  available: boolean;
  reason: string | null;
  repo: string | null;
  branch: string | null;
  base: string | null;
  baseSha: string | null;
  headSha: string | null;
  filesScope: GitDiffScope;
  clean: boolean;
  statusText: string;
  commitsAhead: number;
  additions: number;
  deletions: number;
  files: GitFileChange[];
  branchAdditions: number;
  branchDeletions: number;
  branchFiles: GitFileChange[];
  commits: GitCommitSummary[];
  pullRequest: GitPullRequestView | null;
  pullRequestError: string | null;
}

export type GitDiffScope = "working" | "branch";

export interface GitDiffView {
  scope: GitDiffScope;
  path: string | null;
  patch: string;
  truncated: boolean;
}

export interface GitFileView {
  path: string;
  exists: boolean;
  fromHead: boolean;
  binary: boolean;
  truncated: boolean;
  bytes: number;
  content: string;
}

export const APPROVAL_STATUSES = ["pending", "approved", "rejected", "consumed", "expired", "revoked"] as const;

export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const APPROVAL_CONTEXTS = ["interactive", "scheduled", "webhook", "remote", "delegated"] as const;
export type ApprovalContext = (typeof APPROVAL_CONTEXTS)[number];

export const PERMISSION_MODES = ["read-only", "guarded", "workspace", "full"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const APPROVAL_DECIDERS = ["user", "policy", "auto_review"] as const;
export type ApprovalDecider = (typeof APPROVAL_DECIDERS)[number];

export interface ApprovalRecord {
  id: string;
  taskId: string;
  runId: string;
  kind: string;
  summary: string;
  target: Record<string, unknown>;
  preview: Record<string, unknown>;
  parameterHash: string;
  status: ApprovalStatus;
  expiresAt: string;
  decidedAt: string | null;
  effectId: string | null;
  createdAt: string;
  goalId?: string | null;
  actionDigest?: string | null;
  permissionMode?: PermissionMode | null;
  context?: ApprovalContext | null;
  maxUses?: number;
  usedCount?: number;
  approvedBy?: ApprovalDecider | null;
  issuedAt?: string;
  revokedAt?: string | null;
  action?: Record<string, unknown> | null;
  rejectionCount?: number;
}

export const EFFECT_STATUSES = [
  "pending",
  "prepared",
  "admitted",
  "executing",
  "committed",
  "succeeded",
  "failed",
  "uncertain",
  "reconciled_committed",
  "reconciled_absent",
  "abandoned"
] as const;

export type EffectStatus = (typeof EFFECT_STATUSES)[number];

export const EFFECT_REPLAY_POLICIES = ["replay_safe", "process_bound", "never_replay"] as const;
export type EffectReplayPolicy = (typeof EFFECT_REPLAY_POLICIES)[number];

export interface EffectRecord {
  id: string;
  taskId: string;
  approvalId: string;
  kind: string;
  idempotencyKey: string;
  status: EffectStatus;
  target: Record<string, unknown>;
  receipt: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  goalId?: string | null;
  effectType?: string;
  replayPolicy?: EffectReplayPolicy;
  actionDigest?: string | null;
  resolvedActionDigest?: string | null;
  attemptCount?: number;
  maxAttempts?: number;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  availableAt?: string;
  provider?: string | null;
  providerRef?: string | null;
  reconcileRef?: string | null;
  reconciledAt?: string | null;
  targetKey?: string | null;
  suspendReason?: string | null;
}

export const RECONCILE_STATUSES = ["open", "checking", "needs_human", "resolved_committed", "resolved_absent", "conflicting", "abandoned"] as const;
export type ReconcileStatus = (typeof RECONCILE_STATUSES)[number];

export const RECONCILE_ACTIONS = ["recheck", "mark_committed", "mark_absent", "abandon", "create_task"] as const;
export type ReconcileAction = (typeof RECONCILE_ACTIONS)[number];

export interface ReconcileItem {
  id: string;
  effectId: string;
  taskId: string;
  goalId: string | null;
  targetKey: string | null;
  summary: string;
  status: ReconcileStatus;
  reason: string;
  attempted: string[];
  risk: "low" | "medium" | "high" | "critical";
  suggestedActions: ReconcileAction[];
  provider: string | null;
  checkCount: number;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

export interface ArtifactRecord {
  id: string;
  taskId: string;
  runId: string;
  relativePath: string;
  absolutePath: string;
  mimeType: string;
  sha256: string;
  bytes: number;
  createdAt: string;
}

export const SOURCE_KINDS = ["file", "knowledge", "web", "email", "calendar"] as const;

export type SourceKind = (typeof SOURCE_KINDS)[number];

export const SOURCE_STATUSES = ["connected", "reading", "needs_user", "error", "disconnected"] as const;

export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const SOURCE_ITEM_STATUSES = ["ready", "failed", "cleared"] as const;

export type SourceItemStatus = (typeof SOURCE_ITEM_STATUSES)[number];

export interface SourceError {
  code: string;
  message: string;
  at: string;
}

export interface SourceCoverage {
  complete: boolean;
  pages: number | null;
  paragraphs: number | null;
  sheets: string[];
  gaps: string[];
}

export interface SourceConnection {
  id: string;
  kind: SourceKind;
  provider: string;
  displayName: string;
  account: string | null;
  rootPath: string | null;
  allowedHosts: string[];
  status: SourceStatus;
  readOnly: true;
  itemCount: number;
  lastReadAt: string | null;
  lastError: SourceError | null;
  createdAt: string;
  updatedAt: string;
}

export interface SourceItem {
  id: string;
  sourceId: string;
  itemKey: string;
  label: string;
  locator: string;
  contentPath: string | null;
  contentHash: string | null;
  bytes: number;
  title: string | null;
  status: SourceItemStatus;
  coverage: SourceCoverage;
  duplicateOf: string | null;
  error: SourceError | null;
  fetchedAt: string;
}

export interface TaskSourceRef {
  sourceId: string;
  sourceKind: SourceKind;
  sourceName: string;
  itemId: string;
  itemKey: string;
  title: string | null;
  locator: string;
  fetchedAt: string;
  contentHash: string | null;
  coverage: SourceCoverage;
}

export const DEVICE_CAPABILITY_KINDS = ["observe", "desktop.control", "ui.automation"] as const;

export type DeviceCapabilityKind = (typeof DEVICE_CAPABILITY_KINDS)[number];

export const DEVICE_CAPABILITY_STATUSES = ["pending", "approved", "revoked"] as const;

export type DeviceCapabilityStatus = (typeof DEVICE_CAPABILITY_STATUSES)[number];

export interface DeviceCapability {
  kind: DeviceCapabilityKind;
  status: DeviceCapabilityStatus;
  apps: string[];
  requestedAt: string;
  approvedAt: string | null;
  revokedAt: string | null;
}

export const DEVICE_STATUSES = ["offline", "online", "revoked"] as const;

export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export interface DeviceRecord {
  id: string;
  pairingRequestId: string;
  name: string;
  platform: "windows";
  version: string;
  status: DeviceStatus;
  tokenHash: string;
  capabilities: DeviceCapability[];
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const PAIRING_REQUEST_STATUSES = ["pending", "approved", "rejected", "expired", "redeemed"] as const;

export type PairingRequestStatus = (typeof PAIRING_REQUEST_STATUSES)[number];

export interface DevicePairingRequest {
  id: string;
  code: string;
  secretHash: string;
  deviceTokenHash: string;
  name: string;
  platform: "windows";
  version: string;
  requestedApps: string[];
  requestedCapabilities: DeviceCapabilityKind[];
  status: PairingRequestStatus;
  deviceId: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export const DESKTOP_SESSION_STATUSES = ["active", "paused", "taken_over", "terminated"] as const;

export type DesktopSessionStatus = (typeof DESKTOP_SESSION_STATUSES)[number];

export interface DesktopSessionRecord {
  id: string;
  deviceId: string;
  status: DesktopSessionStatus;
  controlEpoch: number;
  currentFrameId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  terminatedAt: string | null;
}

export interface DesktopFrameRecord {
  id: string;
  deviceId: string;
  sessionId: string;
  mimeType: "image/jpeg";
  width: number;
  height: number;
  sha256: string;
  bytes: number;
  storagePath: string;
  activeApp: string;
  windowTitle: string;
  capturedAt: string;
  expiresAt: string;
}

export const DESKTOP_COMMAND_STATUSES = ["queued", "claimed", "succeeded", "failed", "cancelled", "expired"] as const;

export type DesktopCommandStatus = (typeof DESKTOP_COMMAND_STATUSES)[number];

export const DESKTOP_COMMAND_KINDS = ["observe", "click", "type", "press", "focus", "uia.invoke", "uia.setvalue"] as const;

export type DesktopCommandKind = (typeof DESKTOP_COMMAND_KINDS)[number];

export interface DesktopCommandRecord {
  id: string;
  deviceId: string;
  sessionId: string;
  kind: DesktopCommandKind;
  status: DesktopCommandStatus;
  frameId: string | null;
  controlEpoch: number;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface EventEnvelope<T = unknown> {
  seq: number;
  id: string;
  type: string;
  taskId: string | null;
  runId: string | null;
  payload: T;
  originInstanceId: string | null;
  originSeq: number | null;
  createdAt: string;
}


export interface AppMeta {
  instanceId: string;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
}

export const TRIGGER_KINDS = [
  "task.deadline",
  "task.failed",
  "effect.uncertain",
  "approval.pending",
  "source.new_items",
  "system.health",
  "email.new_message",
  "calendar.upcoming"
] as const;

export type TriggerKind = (typeof TRIGGER_KINDS)[number];

export const AUTONOMY_LEVELS = ["A0", "A1", "A2"] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const SUGGESTION_STATUSES = ["new", "accepted", "ignored", "snoozed", "converted", "expired"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export const SUGGESTION_RISK_LEVELS = ["low", "medium", "high"] as const;
export type SuggestionRisk = (typeof SUGGESTION_RISK_LEVELS)[number];

export const PROACTIVE_MODES = ["off", "suggest", "prepare", "auto"] as const;
export type ProactiveMode = (typeof PROACTIVE_MODES)[number];

export interface SuggestionSourceRef {
  kind: "task" | "source" | "effect" | "approval" | "system" | "email" | "calendar";
  id: string | null;
  label: string;
  detail: string | null;
}

export interface ProactiveSuggestion {
  id: string;
  triggerKind: TriggerKind;
  dedupeKey: string;
  title: string;
  whyNow: string;
  suggestedAction: string;
  expectedImpact: string;
  estimatedCost: string;
  riskLevel: SuggestionRisk;
  requiresApproval: boolean;
  autonomy: AutonomyLevel;
  status: SuggestionStatus;
  priority: number;
  source: SuggestionSourceRef;
  evidence: Record<string, unknown>;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  notifiedAt: string | null;
  snoozeUntil: string | null;
  expiresAt: string | null;
  taskId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TriggerPolicy {
  enabled: boolean;
  autonomy: AutonomyLevel;
}

export interface ProactiveSettings {
  enabled: boolean;
  mode: ProactiveMode;
  dailyLimit: number;
  quietStart: string;
  quietEnd: string;
  cooldownMinutes: number;
  aggregateWindowMinutes: number;
  pausedUntil: string | null;
  triggers: Record<TriggerKind, TriggerPolicy>;
  updatedAt: string;
}

export interface ProactiveBudget {
  usedToday: number;
  limit: number;
  quiet: boolean;
  paused: boolean;
  nextAllowedAt: string | null;
}

export interface ProactiveMetrics {
  delivered: number;
  accepted: number;
  ignored: number;
  converted: number;
  acceptanceRate: number | null;
  interruptionsPerTask: number | null;
}

export interface ProactiveSnapshot {
  settings: ProactiveSettings;
  suggestions: ProactiveSuggestion[];
  budget: ProactiveBudget;
  metrics: ProactiveMetrics;
}
