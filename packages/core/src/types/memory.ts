import type { ExecutorId } from "./core.ts";
import type { SkillActionDefinition } from "./context.ts";

export const MEMORY_KINDS = ["fact", "preference", "project", "commitment", "experience", "method"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export const MEMORY_STATUSES = ["candidate", "active", "conflict", "forgotten", "superseded"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export const MEMORY_SENSITIVITIES = ["normal", "sensitive", "secret"] as const;
export type MemorySensitivity = (typeof MEMORY_SENSITIVITIES)[number];

export const MEMORY_CONFIDENCES = ["low", "medium", "high"] as const;
export type MemoryConfidence = (typeof MEMORY_CONFIDENCES)[number];

export const MEMORY_TIERS = ["instructions", "curated", "episodic", "prospective", "review"] as const;
export type MemoryTier = (typeof MEMORY_TIERS)[number];

export const MEMORY_ORIGINS = ["user", "verified_system", "agent", "imported", "web", "email", "untrusted"] as const;
export type MemoryOriginClass = (typeof MEMORY_ORIGINS)[number];

export const MEMORY_TRUST_LEVELS = ["high", "medium", "low", "none"] as const;
export type MemoryTrust = (typeof MEMORY_TRUST_LEVELS)[number];

export const MEMORY_TAINT_STATES = ["clean", "suspected", "tainted"] as const;
export type MemoryTaint = (typeof MEMORY_TAINT_STATES)[number];

export const MEMORY_RETENTIONS = ["session", "30d", "1y", "permanent"] as const;
export type MemoryRetention = (typeof MEMORY_RETENTIONS)[number];

export interface MemorySourceRef {
  type: "user" | "task" | "source" | "method" | "system";
  id: string | null;
  label: string;
  excerpt: string | null;
}

export interface MemoryMeta {
  tier: MemoryTier;
  originClass: MemoryOriginClass;
  sourceKind: string;
  sourceRef: string;
  sessionId: string | null;
  trust: MemoryTrust;
  taint: MemoryTaint;
  sensitivity: MemorySensitivity;
  confidence: MemoryConfidence;
  importance: number;
  retention: MemoryRetention;
  supersessionKey: string | null;
  contentHash: string;
  createdAt: string;
  lastVerifiedAt: string | null;
  expiresAt: string | null;
}

export interface MemoryRecord extends MemoryMeta {
  id: string;
  kind: MemoryKind;
  status: MemoryStatus;
  content: string;
  subjectKey: string;
  scope: string;
  tags: string[];
  source: MemorySourceRef;
  allowRecall: boolean;
  version: number;
  supersedesId: string | null;
  derivedFromId: string | null;
  validUntil: string | null;
  updatedAt: string;
  lastRecalledAt: string | null;
  recallCount: number;
  /** Canonical file path when the memory is stored as a Markdown file. */
  filePath?: string | null;
  /** User feedback accumulated from "useful / not useful" actions. */
  feedbackScore?: number;
  feedbackAt?: string | null;
}

export interface MemoryVersion extends MemoryMeta {
  id: string;
  memoryId: string;
  version: number;
  content: string;
  status: MemoryStatus;
  source: MemorySourceRef;
  allowRecall: boolean;
  scope: string;
  tags: string[];
  reason: string;
}

export const MEMORY_CONFLICT_STATUSES = ["pending", "resolved"] as const;
export type MemoryConflictStatus = (typeof MEMORY_CONFLICT_STATUSES)[number];

export interface MemoryConflict {
  id: string;
  subjectKey: string;
  memoryIds: string[];
  status: MemoryConflictStatus;
  resolution: "keep_left" | "keep_right" | "merged" | null;
  note: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface MemoryRecall {
  id: string;
  memoryId: string;
  taskId: string;
  runId: string | null;
  lane: MemoryRecallLane;
  reason: string;
  score: number;
  createdAt: string;
}

export const MEMORY_RECALL_LANES = ["always_on", "on_demand"] as const;
export type MemoryRecallLane = (typeof MEMORY_RECALL_LANES)[number];

export interface MemorySettings {
  autoCapture: "off" | "experience";
  maxItems: number;
  maxChars: number;
  allowSensitive: boolean;
  /** Candidate-only preference extraction from conversation turns. */
  preferenceCapture?: "off" | "review";
  alwaysOnMaxItems?: number;
  alwaysOnMaxChars?: number;
  chatMaxItems?: number;
  taskMaxItems?: number;
  feedbackEnabled?: boolean;
  methodAutoLearn?: boolean;
  updatedAt: string;
}

export type OnboardingStatus = "completed" | "skipped";

export interface OnboardingState {
  status: OnboardingStatus;
  completedAt: string;
}

export interface OnboardingChecks {
  chatModelConfigured: boolean;
  readyExecutorIds: ExecutorId[];
  memoryAutoCapture: MemorySettings["autoCapture"];
}

export interface OnboardingSnapshot {
  required: boolean;
  state: OnboardingState | null;
  checks: OnboardingChecks;
}

export const MEMORY_FORGET_TARGETS = ["projection", "versions", "event-log", "recall-audit", "devices", "derivations", "consolidation"] as const;
export type MemoryForgetTarget = (typeof MEMORY_FORGET_TARGETS)[number];

export interface MemoryForgetPropagation {
  target: MemoryForgetTarget;
  status: "complete" | "pending";
  detail: string;
}

export interface MemoryForgetReceipt {
  id: string;
  memoryId: string;
  affectedMemoryIds: string[];
  reason: string;
  redactedVersions: number;
  redactedEvents: number;
  targets: MemoryForgetPropagation[];
  tombstones?: MemoryForgetTombstone[];
  createdAt: string;
}

export interface MemoryForgetTombstone {
  id: string;
  memoryId: string;
  kind?: MemoryKind;
  contentHash: string;
  subjectKey: string;
  sourceKind: string;
  sourceRef: string;
  reason: string;
  createdAt: string;
}

export const MEMORY_CONSOLIDATION_STATUSES = ["planned", "applied", "failed"] as const;
export type MemoryConsolidationStatus = (typeof MEMORY_CONSOLIDATION_STATUSES)[number];

export interface MemoryConsolidationSource {
  memoryId: string;
  version: number;
  contentHash: string;
  status: MemoryStatus;
  content: string;
  sourceLabel: string;
  updatedAt: string;
}

export interface MemoryConsolidationGroup {
  id: string;
  kind: MemoryKind;
  supersessionKey: string;
  subjectKey: string;
  scope: string;
  sourceMemoryIds: string[];
  proposedContent: string;
  score: number;
  reasons: string[];
  conflicts: string[];
}

export interface MemoryConsolidationRun {
  id: string;
  status: MemoryConsolidationStatus;
  dryRun: boolean;
  scope: string | null;
  startedAt: string;
  completedAt: string | null;
  groups: MemoryConsolidationGroup[];
  sources: MemoryConsolidationSource[];
  appliedMemoryIds: string[];
  skipped: Array<{ memoryId: string; reason: string }>;
  error: string | null;
  report: string;
}

export const METHOD_STATUSES = ["candidate", "evaluating", "trial", "adopted", "rejected", "reverted", "superseded"] as const;
export type MethodStatus = (typeof METHOD_STATUSES)[number];

export const METHOD_VERDICTS = ["insufficient", "improved", "flat", "regressed"] as const;
export type MethodVerdict = (typeof METHOD_VERDICTS)[number];

export const METHOD_SELECTIONS = ["pinned", "auto_template"] as const;
export type MethodSelection = (typeof METHOD_SELECTIONS)[number];

export interface MethodMetrics {
  tasks: number;
  completed: number;
  failed: number;
  successRate: number | null;
  avgDurationMs: number | null;
  inputTokens: number;
  outputTokens: number;
  approvals: number;
}

export interface MethodCandidate {
  id: string;
  name: string;
  summary: string;
  applicability: string;
  steps: string[];
  sourceTaskIds: string[];
  templateId: string | null;
  status: MethodStatus;
  version: number;
  generation?: number | null;
  fingerprint?: string | null;
  previousVersionId: string | null;
  allowedCapabilities: string[];
  guardrails: string[];
  baseline: MethodMetrics;
  trial: MethodMetrics;
  evaluationVerdict: MethodVerdict | null;
  createdAt: string;
  updatedAt: string;
  adoptedAt: string | null;
  retiredAt: string | null;
}

export interface MethodApplication {
  id: string;
  taskId: string;
  runId: string;
  methodId: string;
  methodVersion: number;
  selection: MethodSelection;
  promptSha256: string;
  createdAt: string;
}

export interface MethodSettings {
  autoLearn: boolean;
  updatedAt: string | null;
}

export interface MethodEvaluation {
  id: string;
  methodId: string;
  methodVersion: number;
  baselineTaskIds: string[];
  trialTaskIds: string[];
  baseline: MethodMetrics;
  trial: MethodMetrics;
  verdict: MethodVerdict;
  notes: string;
  createdAt: string;
}

export interface MethodTrial {
  id: string;
  methodId: string;
  methodVersion: number;
  taskId: string;
  createdAt: string;
}

export const SKILL_STATUSES = [
  "candidate",
  "trial",
  "evaluating",
  "adopted",
  "stale",
  "archived",
  "rejected",
  "reverted",
  "superseded"
] as const;
export type SkillStatus = (typeof SKILL_STATUSES)[number];

export const SKILL_PLATFORMS = ["windows", "macos", "linux"] as const;
export type SkillPlatform = (typeof SKILL_PLATFORMS)[number];

export const SKILL_ORIGINS = ["agent", "user", "imported", "system"] as const;
export type SkillOrigin = (typeof SKILL_ORIGINS)[number];

export interface SkillPermissions {
  readRoots: string[];
  writeRoots: string[];
  networkHosts: string[];
}

export interface SkillHearthMetadata {
  category: string;
  originTaskId: string | null;
  originHash: string | null;
  adoptedAt: string | null;
  origin: SkillOrigin;
  pinned: boolean;
  /** 技能描述的中文展示版本；由 Hearth 在安装/启动时翻译并缓存。 */
  descriptionZh?: string | null;
  /** 生成 descriptionZh 时对应的原始描述哈希，原文变化后自动失效。 */
  descriptionHash?: string | null;
}

export interface SkillManifest {
  name: string;
  description: string;
  version: string;
  platforms: SkillPlatform[];
  tools: string[];
  permissions: SkillPermissions;
  metadata: {
    hearth: SkillHearthMetadata;
  };
}

export interface SkillDocument {
  manifest: SkillManifest;
  body: string;
  contentHash: string;
}

export interface SkillIndexEntry {
  id: string;
  name: string;
  description: string;
  version: string;
  platforms: SkillPlatform[];
  tags: string[];
  category: string;
  status: SkillStatus;
  pinned: boolean;
  origin: SkillOrigin;
}

export interface SkillResourceRef {
  path: string;
  kind: "reference" | "script" | "template" | "test" | "other";
  bytes: number | null;
}

export interface SkillPackageRecord {
  schemaVersion: 1;
  id: string;
  methodId: string | null;
  methodVersion: number | null;
  version: string;
  sourceTaskIds: string[];
  exportedAt: string;
  contentHash: string;
  manifest: SkillManifest;
}

export interface SkillPackageExport extends SkillPackageRecord {
  path: string;
}

export interface SkillRecord {
  id: string;
  methodId: string | null;
  methodVersion: number | null;
  name: string;
  version: string;
  status: SkillStatus;
  pinned: boolean;
  path: string;
  contentHash: string;
  manifest: SkillManifest;
  origin: SkillOrigin;
  sourceTaskIds: string[];
  trialTaskIds: string[];
  previousVersionId: string | null;
  changeReport: string;
  createdAt: string;
  updatedAt: string;
  adoptedAt: string | null;
  lastUsedAt: string | null;
  archivedAt: string | null;
  archiveReason: string | null;
  previousStatus: SkillStatus | null;
  sourceUrl: string | null;
  sourceRef: string | null;
  readOnly: boolean;
  permissions: SkillPermissions;
  actions: SkillActionDefinition[];
  lastCheckedAt: string | null;
}

export interface SkillVersion {
  id: string;
  skillId: string;
  version: string;
  manifest: SkillManifest;
  contentHash: string;
  path: string;
  methodId: string | null;
  methodVersion: number | null;
  changeReport: string;
  createdAt: string;
}

export const STANDING_INTENT_STATES = ["pending", "armed", "fired", "done", "cancelled", "expired"] as const;
export type StandingIntentState = (typeof STANDING_INTENT_STATES)[number];

export const STANDING_INTENT_ACTIONS = ["remind", "ask", "prepare_task", "notify"] as const;
export type StandingIntentAction = (typeof STANDING_INTENT_ACTIONS)[number];

export interface StandingIntentTriggerEntry {
  terms: string[];
  mode: "all" | "any";
}

export interface StandingIntentScope {
  channel: string | null;
  sender: string | null;
  taskId: string | null;
  goalId: string | null;
  anywhere: boolean;
}

export interface StandingIntentRecord {
  id: string;
  ownerId: string;
  description: string;
  triggerEntries: StandingIntentTriggerEntry[];
  scope: StandingIntentScope;
  action: StandingIntentAction;
  cooldownSeconds: number;
  maxFires: number;
  fireCount: number;
  state: StandingIntentState;
  expiresAt: string;
  lastFiredAt: string | null;
  lastMatchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const ATTENTION_ITEM_KINDS = [
  "decision",
  "approval",
  "credential",
  "reconcile",
  "conflict",
  "commitment",
  "deadline",
  "blocked",
  "opportunity",
  "progress",
  "suggestion"
] as const;
export type AttentionItemKind = (typeof ATTENTION_ITEM_KINDS)[number];

export const ATTENTION_ITEM_STATUSES = ["open", "acknowledged", "ignored", "snoozed", "resolved"] as const;
export type AttentionItemStatus = (typeof ATTENTION_ITEM_STATUSES)[number];

export interface AttentionBudgetSettings {
  dailyLimit: number;
  quietStart: string;
  quietEnd: string;
  cooldownSeconds: number;
  maxPerGoalPerDay: number;
  maxHighPriorityPerDay: number;
  ignoredPenalty: number;
}

export interface AttentionItem {
  id: string;
  dedupeKey: string;
  kind: AttentionItemKind;
  priority: number;
  critical: boolean;
  title: string;
  waitingOn: "user" | "external" | "agent";
  waitingSince: string;
  nextAction: string;
  consequence: string;
  whyNow: string;
  goalId: string | null;
  taskId: string | null;
  intentId: string | null;
  source: string;
  status: AttentionItemStatus;
  snoozeUntil: string | null;
  entityId?: string | null;
  evidenceRefs?: string[];
  options?: AttentionOption[];
  impact?: number;
  urgency?: number;
  confidence?: number;
  reversibility?: "easy" | "hard" | "irreversible";
  blastRadius?: "self" | "team" | "public";
  score?: number;
  aggregationKey?: string | null;
  shadowed?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AttentionOption {
  id: string;
  label: string;
  action: string;
  consequence?: string;
}

export interface AttentionCandidate {
  id: string;
  kind: AttentionItemKind;
  subjectRef: string;
  title: string;
  whyNow: string;
  consequence: string;
  nextAction: string;
  options: AttentionOption[];
  impact: 1 | 2 | 3 | 4 | 5;
  urgency: 1 | 2 | 3 | 4 | 5;
  confidence: number;
  reversibility: "easy" | "hard" | "irreversible";
  blastRadius: "self" | "team" | "public";
  critical: boolean;
  evidenceRefs: string[];
  dedupeKey: string;
  expiresAt?: string;
}

export interface HeartbeatRun {
  id: string;
  decision: "notify" | "NO_REPLY";
  triggerKinds: string[];
  attentionIds: string[];
  reason: string;
  startedAt: string;
  endedAt: string;
}

export interface StandingIntentSnapshot {
  intents: StandingIntentRecord[];
  attention: AttentionItem[];
  budget: AttentionBudgetSettings;
  lastHeartbeat: HeartbeatRun | null;
}

export const SKILL_USAGE_STATUSES = ["started", "completed", "failed", "cancelled"] as const;
export type SkillUsageStatus = (typeof SKILL_USAGE_STATUSES)[number];

export const SKILL_USAGE_SOURCES = ["manual", "api", "scheduler", "agent", "trial"] as const;
export type SkillUsageSource = (typeof SKILL_USAGE_SOURCES)[number];

export interface SkillUsageEvent {
  id: string;
  skillId: string;
  taskId: string | null;
  runId: string | null;
  status: SkillUsageStatus;
  source: SkillUsageSource;
  note: string;
  createdAt: string;
}

export const SKILL_CURATOR_RUN_STATUSES = ["planned", "applied", "failed", "rolled_back"] as const;
export type SkillCuratorRunStatus = (typeof SKILL_CURATOR_RUN_STATUSES)[number];

export interface SkillCuratorAction {
  skillId: string;
  name: string;
  from: SkillStatus;
  to: SkillStatus;
  reason: string;
}

export interface SkillCuratorRun {
  id: string;
  status: SkillCuratorRunStatus;
  dryRun: boolean;
  startedAt: string;
  endedAt: string | null;
  actions: SkillCuratorAction[];
  backupPath: string | null;
  report: string;
  rolledBackAt: string | null;
}

export const SYNC_PEER_STATUSES = ["active", "revoked", "error"] as const;
export type SyncPeerStatus = (typeof SYNC_PEER_STATUSES)[number];

export interface SyncPeer {
  id: string;
  name: string;
  baseUrl: string;
  status: SyncPeerStatus;
  tokenHash: string;
  lastPullSeq: number;
  lastPullAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export const SYNC_CONFLICT_STATUSES = ["pending", "local", "remote"] as const;
export type SyncConflictStatus = (typeof SYNC_CONFLICT_STATUSES)[number];

export interface SyncConflict {
  id: string;
  entityType: string;
  entityId: string;
  localUpdatedAt: string | null;
  remoteUpdatedAt: string | null;
  localPayload: Record<string, unknown>;
  remotePayload: Record<string, unknown>;
  status: SyncConflictStatus;
  createdAt: string;
  resolvedAt: string | null;
}

export interface TaskLease {
  taskId: string;
  ownerInstanceId: string;
  ownerDeviceId: string | null;
  epoch: number;
  expiresAt: string;
  heartbeatAt: string;
  createdAt: string;
  updatedAt: string;
}

export const CONNECTION_TRANSPORT_STATES = ["connected", "connecting", "disconnected", "failed"] as const;
export type ConnectionTransportState = (typeof CONNECTION_TRANSPORT_STATES)[number];

export const CONNECTION_SUBSCRIPTION_STATES = ["live", "catching_up", "stale", "failed"] as const;
export type ConnectionSubscriptionState = (typeof CONNECTION_SUBSCRIPTION_STATES)[number];

export const CONNECTION_DATA_FRESHNESS = ["current", "cached", "expired"] as const;
export type ConnectionDataFreshness = (typeof CONNECTION_DATA_FRESHNESS)[number];

export const CONNECTION_EXECUTION_OWNERSHIP = ["owned", "leased", "unknown"] as const;
export type ConnectionExecutionOwnership = (typeof CONNECTION_EXECUTION_OWNERSHIP)[number];

export const CONNECTION_SESSION_STATUSES = ["connected", "disconnected"] as const;
export type ConnectionSessionStatus = (typeof CONNECTION_SESSION_STATUSES)[number];

export interface ConnectionSession {
  id: string;
  deviceId: string;
  userId: string;
  generation: number;
  cursor: number | null;
  scopes: string[];
  pendingScopes: string[];
  status: ConnectionSessionStatus;
  lastError: string | null;
  connectedAt: string;
  expiresAt: string;
  lastHeartbeatAt: string;
  cursorAt: string;
  disconnectedAt: string | null;
  disconnectReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectionRuntimeStatus {
  connectionId: string;
  deviceId: string;
  generation: number;
  transport: ConnectionTransportState;
  subscription: ConnectionSubscriptionState;
  dataFreshness: ConnectionDataFreshness;
  executionOwnership: ConnectionExecutionOwnership;
  sourceCursor: number;
  latestCursor: number;
  asOf: string;
  cacheExpiresAt: string;
  pendingScopes: string[];
  scopeApprovalRequired: boolean;
  lastError: string | null;
  session: ConnectionSession;
}

export const CONNECTION_OUTBOX_STATUSES = ["queued", "submitted", "committed", "uncertain", "rejected", "conflict"] as const;
export type ConnectionOutboxStatus = (typeof CONNECTION_OUTBOX_STATUSES)[number];

export interface ConnectionOutboxItem {
  id: string;
  connectionId: string;
  generation: number;
  deviceId: string;
  userId: string;
  scope: string;
  kind: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: ConnectionOutboxStatus;
  error: string | null;
  effectId: string | null;
  result: Record<string, unknown> | null;
  submittedAt: string | null;
  committedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineProjection<T = unknown> {
  connectionId: string;
  generation: number;
  scope: string;
  data: T;
  dataFreshness: ConnectionDataFreshness;
  cached: boolean;
  asOf: string;
  sourceCursor: number;
  latestCursor: number;
}

export interface ConnectionReplayPlan {
  connectionId: string;
  generation: number;
  ready: boolean;
  reason: string | null;
  sourceCursor: number;
  latestCursor: number;
  pulledEvents: number;
  staleItems: number;
  items: ConnectionOutboxItem[];
}

export interface BackupRecord {
  id: string;
  kind: string;
  path: string;
  bytes: number;
  sha256: string;
  createdAt: string;
}

export const MAINTENANCE_STATUSES = ["running", "completed", "failed"] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

export interface MaintenanceRun {
  id: string;
  startedAt: string;
  endedAt: string | null;
  status: MaintenanceStatus;
  actions: Record<string, number>;
  error: string | null;
}

export interface HealthSnapshot {
  status: "ok" | "degraded";
  name: string;
  now: string;
  startedAt: string;
  uptimeSeconds: number;
  schemaVersion: number;
  instanceId: string;
  memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
  disk: { freeBytes: number | null; dataBytes: number; walBytes: number };
  tasks: { total: number; queued: number; running: number; paused: number; recoverable: number; waitingApproval: number };
  maintenance: { lastRunAt: string | null; lastStatus: MaintenanceStatus | null; lastError: string | null };
  scheduler: { enabled: boolean; running: boolean };
  security: { killSwitch: boolean };
  issues: string[];
  codex: {
    canRun: boolean;
    providerId: string;
    providerName: string;
    model: string | null;
    authSource: "provider-env" | "openai-login" | "missing" | "unknown";
    envKeySource: "process" | "windows-user" | "missing" | "none";
    issues: string[];
  };
}
