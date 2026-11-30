import type { ExecutorId, RunBudget, RunUsage, TaskError, TaskPermissions, TaskStatus } from "./core.ts";
import type { SkillRecord } from "./memory.ts";

export const CONTEXT_ITEM_KINDS = [
  "user_message",
  "task_input",
  "assistant_message",
  "tool_call",
  "tool_result",
  "artifact",
  "checkpoint",
  "failure",
  "diagnosis",
  "handoff",
  "decision",
  "summary",
  "memory_recall",
  "library_recall",
  "method",
  "usage",
  "notice"
] as const;
export type ContextItemKind = (typeof CONTEXT_ITEM_KINDS)[number];

export const CONTEXT_ITEM_ROLES = ["system", "user", "assistant", "tool"] as const;
export type ContextItemRole = (typeof CONTEXT_ITEM_ROLES)[number];

export const CONTEXT_SENSITIVITIES = ["normal", "sensitive", "secret"] as const;
export type ContextSensitivity = (typeof CONTEXT_SENSITIVITIES)[number];

export interface ContextItem {
  seq: number;
  id: string;
  conversationId: string | null;
  taskId: string;
  runId: string | null;
  executorId: ExecutorId | null;
  kind: ContextItemKind;
  role: ContextItemRole;
  content: string;
  contentRef: string | null;
  sha256: string | null;
  tokens: number;
  sensitivity: ContextSensitivity;
  provenance: Record<string, unknown>;
  parentId: string | null;
  executorEventId: string | null;
  createdAt: string;
}

export interface ContextStep {
  text: string;
  contextItemId: string | null;
}

export interface ContextArtifactRef {
  artifactId: string;
  path: string;
  sha256: string;
  bytes: number;
  mimeType: string;
}

export interface TaskContextState {
  taskId: string;
  summary: string;
  plan: string[];
  completed: ContextStep[];
  failed: ContextStep[];
  artifacts: ContextArtifactRef[];
  openQuestions: string[];
  lastFailure: TaskError | null;
  handoffCount: number;
  summarySeq: number;
  updatedAt: string;
}

export const FAILURE_CAUSES = [
  "runtime_fault",
  "transient",
  "capability_gap",
  "contract_failure",
  "permission",
  "input_missing",
  "budget",
  "effect_uncertain",
  "interrupted",
  "unknown"
] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];

export const FAILURE_ACTIONS = ["retry_same", "handoff", "ask_user", "fail"] as const;
export type FailureAction = (typeof FAILURE_ACTIONS)[number];

export const FAILURE_CLASSES = [
  "user_cancelled",
  "policy_denied",
  "validation_failed",
  "effect_unknown",
  "timeout",
  "capacity",
  "rate_limit",
  "transport",
  "auth",
  "budget_exhausted",
  "internal"
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export type FailureDisposition =
  | { type: "retry"; afterMs: number; attempt: number }
  | { type: "wait"; until: string; reason: string }
  | { type: "repair"; target: string; reason: string }
  | { type: "reconcile"; effectId: string }
  | { type: "ask_user"; question: string; options: string[] }
  | { type: "handoff"; note: string }
  | { type: "stop"; reason: string };

export interface FailureDiagnosis {
  id: string;
  taskId: string;
  runId: string;
  cause: FailureCause;
  confidence: number;
  summary: string;
  evidenceItemIds: string[];
  recommendedAction: FailureAction;
  targetExecutor: ExecutorId | null;
  doNotRepeat: string[];
  source: "rules" | "model";
  createdAt: string;
}

export interface HandoffArtifactRef {
  path: string;
  sha256: string;
  bytes: number;
  mimeType: string;
}

export interface HandoffPacket {
  handoffId: string;
  taskId: string;
  fromRunId: string;
  fromExecutor: ExecutorId;
  toExecutor: ExecutorId;
  generation: number;
  sourceCursor: number;
  createdAt: string;
  goal: string;
  acceptance: string[];
  permissions: TaskPermissions;
  remainingBudget: RunBudget;
  summary: string;
  completed: ContextStep[];
  failed: ContextStep[];
  artifacts: HandoffArtifactRef[];
  doNotRepeat: string[];
  openQuestions: string[];
  nextAction: string;
  omittedHistory: string[];
  redaction: HandoffRedaction;
  verification: HandoffVerification;
  libraryRefs?: string[];
}

export interface HandoffRedaction {
  policy: "host-redaction-v1";
  redactedFields: string[];
}

export interface HandoffVerification {
  action: string;
  expected: string[];
  status: "pending" | "passed" | "failed";
  checkedAt?: string | null;
  evidenceRefs?: string[];
}

export const HANDOFF_STATUSES = ["pending_user", "prepared", "running", "completed", "failed", "cancelled"] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

export interface HandoffRecord {
  id: string;
  taskId: string;
  fromRunId: string;
  toRunId: string | null;
  fromExecutor: ExecutorId;
  toExecutor: ExecutorId;
  generation: number;
  sourceCursor: number;
  status: HandoffStatus;
  reasonCode: FailureCause;
  diagnosis: FailureDiagnosis | null;
  packet: HandoffPacket | null;
  verification: HandoffVerification | null;
  artifactRef: string | null;
  contextWatermarkSeq: number;
  initiatedBy: "auto" | "user";
  createdAt: string;
  updatedAt: string;
}

export const DELEGATION_JOB_STATUSES = [
  "queued",
  "leased",
  "running",
  "awaiting_verification",
  "succeeded",
  "failed",
  "cancelled",
  "orphaned"
] as const;
export type DelegationJobStatus = (typeof DELEGATION_JOB_STATUSES)[number];

export const DELEGATION_WORKSPACE_POLICIES = ["read-only", "isolated-write", "shared-read"] as const;
export type DelegationWorkspacePolicy = (typeof DELEGATION_WORKSPACE_POLICIES)[number];

export interface DelegationBudget {
  tokens?: number;
  wallClockMs?: number;
  maxSteps?: number;
}

export interface DelegationFailure {
  code: string;
  message: string;
  retryable: boolean;
  occurredAt: string;
}

export interface DelegationResult {
  summary: string;
  evidenceRefs: string[];
  artifacts: string[];
  unresolved: string[];
  status: "completed" | "failed";
  producedAt: string;
}

export interface DelegationVerification {
  parentTaskId: string;
  verdict: "accepted" | "rejected";
  summary: string;
  evidenceRefs: string[];
  checkedAt: string;
}

export interface DelegationJob {
  id: string;
  parentTaskId: string;
  parentRunId: string | null;
  childTaskId: string | null;
  childRunId: string | null;
  goalSlice: string;
  targetExecutor: ExecutorId;
  contextPackRef: string;
  contextPack: Record<string, unknown>;
  workspacePolicy: DelegationWorkspacePolicy;
  permissions: TaskPermissions;
  toolPolicy: string[];
  networkPolicy: string[];
  budget: DelegationBudget;
  deadline: string | null;
  resultSchemaRef: string | null;
  status: DelegationJobStatus;
  depth: number;
  idempotencyKey: string;
  lease: { owner: string; expiresAt: string } | null;
  attempt: number;
  result: DelegationResult | null;
  verification: DelegationVerification | null;
  failure: DelegationFailure | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export const CHANNEL_DIRECTIONS = ["inbound", "outbound"] as const;
export type ChannelDirection = (typeof CHANNEL_DIRECTIONS)[number];

export const CHANNEL_DELIVERY_STATUSES = [
  "received",
  "processing",
  "processed",
  "duplicate",
  "retrying",
  "failed",
  "uncertain"
] as const;
export type ChannelDeliveryStatus = (typeof CHANNEL_DELIVERY_STATUSES)[number];

export interface ChannelDeliveryRecord {
  id: string;
  channel: string;
  externalId: string;
  threadKey: string;
  direction: ChannelDirection;
  idempotencyKey: string;
  generation: number;
  status: ChannelDeliveryStatus;
  payload: Record<string, unknown>;
  attemptCount: number;
  lastError: string | null;
  lastAttemptAt: string | null;
  processedAt: string | null;
  effectId: string | null;
  receipt: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelCursor {
  channel: string;
  threadKey: string;
  generation: number;
  cursor: number;
  updatedAt: string;
}

export const CONTEXT_MODES = ["off", "shadow", "on"] as const;
export type ContextMode = (typeof CONTEXT_MODES)[number];

export interface ContextSettings {
  mode: ContextMode;
  maxHandoffs: number;
  maxSameExecutorRetries: number;
  retentionDays: number;
  maxInlineBytes: number;
  projectionTokenBudget: number;
  summarizeAfterTokens: number;
  conversationContextEnabled: boolean;
  conversationContextBudgetTokens: number;
  conversationKeepTokens: number;
  conversationSummaryMaxTokens: number;
  conversationAutoCompact: boolean;
  conversationCompactRatio: number;
  autoHandoffRisk: "low" | "none";
  allowCodexNetwork: boolean;
  updatedAt: string | null;
}

export interface ContextSettingsPatch {
  mode?: ContextMode | undefined;
  maxHandoffs?: number | undefined;
  maxSameExecutorRetries?: number | undefined;
  retentionDays?: number | undefined;
  maxInlineBytes?: number | undefined;
  projectionTokenBudget?: number | undefined;
  summarizeAfterTokens?: number | undefined;
  conversationContextEnabled?: boolean | undefined;
  conversationContextBudgetTokens?: number | undefined;
  conversationKeepTokens?: number | undefined;
  conversationSummaryMaxTokens?: number | undefined;
  conversationAutoCompact?: boolean | undefined;
  conversationCompactRatio?: number | undefined;
  autoHandoffRisk?: "low" | "none" | undefined;
  allowCodexNetwork?: boolean | undefined;
}

export const DEFAULT_CONTEXT_SETTINGS: ContextSettings = {
  mode: "on",
  maxHandoffs: 2,
  maxSameExecutorRetries: 5,
  retentionDays: 30,
  maxInlineBytes: 16_384,
  projectionTokenBudget: 12_000,
  summarizeAfterTokens: 8_000,
  conversationContextEnabled: true,
  // 0 means "derive from the active model window". The legacy 12K/8K/4K
  // values are intentionally no longer used: a 1M model must be allowed to
  // grow to 800K before compaction, while a 256K model compacts at 204.8K.
  conversationContextBudgetTokens: 0,
  conversationKeepTokens: 0,
  conversationSummaryMaxTokens: 0,
  conversationAutoCompact: true,
  conversationCompactRatio: 0.8,
  autoHandoffRisk: "low",
  allowCodexNetwork: false,
  updatedAt: null
};

export interface ConversationFact {
  key: string;
  value: string;
  source: string;
  asOf: string;
  superseded?: boolean;
}

export interface ConversationDecision {
  decision: string;
  rationale: string;
  source: string;
}

export interface ConversationCompletedTask {
  taskId: string;
  title: string;
  status: TaskStatus;
  executor: ExecutorId | null;
  outcome: string;
  artifacts: string[];
}

export interface ConversationContextSummary {
  goal: string;
  constraints: string[];
  facts: ConversationFact[];
  decisions: ConversationDecision[];
  completed: ConversationCompletedTask[];
  blockers: string[];
  nextSteps: string[];
  openQuestions: string[];
}

export type ContextUsageSource = "measured" | "estimated" | "pending";
export type ContextUsageScope = "chat" | "task" | "executor";

/**
 * The last real (provider-reported) or explicit estimate of the prompt sent to
 * the active model. Persisted per conversation so the UI does not fall back to
 * a partial visible-message count after a reload.
 */
export interface ContextUsageSnapshot {
  inputTokens: number;
  outputTokens: number;
  contextWindowTokens: number;
  model: string;
  reasoningEffort?: string;
  source: ContextUsageSource;
  scope: ContextUsageScope;
  breakdown: Record<string, number>;
  measuredAt: string;
}

export interface ConversationContextState {
  conversationId: string;
  version: number;
  summary: string;
  summaryData: ConversationContextSummary | null;
  firstKeptMessageId: string | null;
  lastSummarizedAt: string | null;
  tokensBefore: number;
  tokensAfter: number;
  lastUsage?: ContextUsageSnapshot | null;
  updatedAt: string;
}

export type ConversationCompactionTrigger = "auto" | "manual" | "overflow";
export type ConversationCompactionStatus = "running" | "completed" | "failed";

export interface ConversationCompactionRecord {
  id: string;
  conversationId: string;
  trigger: ConversationCompactionTrigger;
  status: ConversationCompactionStatus;
  summary: string | null;
  coveredMessageIds: string[];
  firstKeptMessageId: string | null;
  tokensBefore: number;
  tokensAfter: number | null;
  model: string | null;
  usage: RunUsage | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ContextItemPage {
  items: ContextItem[];
  total: number;
  nextBefore: number | null;
}

export interface ContextSnapshot {
  settings: ContextSettings;
  state: TaskContextState | null;
  handoffs: HandoffRecord[];
  items: ContextItemPage;
}

export interface ContextDeleteReceipt {
  taskId: string;
  deletedItems: number;
  deletedBlobs: number;
  deletedHandoffs: number;
  createdAt: string;
}

// Library //////////////////////////////////////////////////////////////////

export const LIBRARY_NODE_KINDS = [
  "root",
  "memory",
  "task",
  "source",
  "artifact",
  "file",
  "folder",
  "skill",
  "mcp",
  "project"
] as const;
export type LibraryNodeKind = (typeof LIBRARY_NODE_KINDS)[number];

export const LIBRARY_NODE_STATUSES = ["ready", "indexing", "stale", "error", "trashed", "blocked"] as const;
export type LibraryNodeStatus = (typeof LIBRARY_NODE_STATUSES)[number];

export interface LibraryNode {
  id: string;
  ref: string;
  kind: LibraryNodeKind;
  refId: string;
  parentId: string | null;
  path: string;
  title: string;
  projectId: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  contentHash: string | null;
  status: LibraryNodeStatus;
  sensitivity: ContextSensitivity;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

export interface LibraryTreeNode extends LibraryNode {
  childCount: number;
  summary: string | null;
  children?: LibraryTreeNode[];
}

export interface LibrarySearchHit {
  node: LibraryNode;
  score: number;
  snippet: string;
  matchedBy: "like" | "fts" | "vector" | "hybrid";
}

export interface LibrarySearchResult {
  query: string;
  hits: LibrarySearchHit[];
  total: number;
  semanticUsed: boolean;
  tookMs: number;
}

export interface LibraryRoot {
  id: string;
  path: string;
  kind: "file" | "folder";
  projectId: string | null;
  recursive: boolean;
  includeGlobs: string[];
  excludeGlobs: string[];
  lastScanAt: string | null;
  status: "ready" | "scanning" | "error";
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LibraryTrashEntry {
  id: string;
  nodeId: string;
  ref: string;
  kind: LibraryNodeKind;
  title: string;
  path: string;
  snapshot: Record<string, unknown> | null;
  deletedAt: string;
  expiresAt: string;
  restoredAt: string | null;
}

export interface LibrarySettings {
  semanticEnabled: boolean;
  modelId: string;
  modelVersion: string;
  dailySummaryTokens: number;
  summaryTokensUsedToday: number;
  maxFileBytes: number;
  maxChunksPerNode: number;
  includeGlobs: string[];
  excludeGlobs: string[];
  updatedAt: string | null;
}

export interface LibrarySettingsPatch {
  semanticEnabled?: boolean | undefined;
  modelId?: string | undefined;
  modelVersion?: string | undefined;
  dailySummaryTokens?: number | undefined;
  maxFileBytes?: number | undefined;
  maxChunksPerNode?: number | undefined;
  includeGlobs?: string[] | undefined;
  excludeGlobs?: string[] | undefined;
}

export interface LibraryStatus {
  nodeCount: number;
  itemCount: number;
  chunkCount: number;
  indexedCount: number;
  pendingJobs: number;
  semanticReady: boolean;
  semanticEnabled: boolean;
  modelId: string;
  modelState: "missing" | "downloading" | "ready" | "error";
  modelDownloadProgress: number | null;
  lastIndexAt: string | null;
  summaryTokensUsedToday: number;
}

export interface LibraryNodeInput {
  path: string;
  kind: "file" | "folder";
  projectId?: string | null;
  recursive?: boolean;
  includeGlobs?: string[];
  excludeGlobs?: string[];
}

// Skill ////////////////////////////////////////////////////////////////////

export interface SkillActionPermission {
  network: boolean;
  readRoots: string[];
  writeRoots: string[];
  env: string[];
  timeoutMs: number;
}

export interface SkillActionDefinition {
  name: string;
  description: string;
  runtime: "python" | "node" | "shell";
  command: string[];
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown> | null;
  permissions: SkillActionPermission;
}

export interface HearthSkillManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  description: string;
  entry: string | null;
  runtime: "python" | "node" | "shell" | null;
  actions: SkillActionDefinition[];
  dependencies: {
    python: string[];
    node: string[];
  };
}

export interface SkillInstallSource {
  kind: "github" | "local";
  url: string | null;
  path: string | null;
  ref: string | null;
}

export interface SkillView extends SkillRecord {
  readOnly: boolean;
  sourceUrl: string | null;
  sourceRef: string | null;
  actions: SkillActionDefinition[];
  /** 中文描述；旧数据或翻译失败时为 null，前端回退到 manifest.description。 */
  descriptionZh: string | null;
}

export interface SkillRunInput {
  skillId: string;
  action: string;
  input: Record<string, unknown>;
  taskId: string | null;
  runId: string | null;
}

export interface SkillRunResult {
  skillId: string;
  action: string;
  status: "completed" | "failed";
  exitCode: number | null;
  stdout: string;
  stderr: string;
  structured: unknown | null;
  durationMs: number;
}

// Approval /////////////////////////////////////////////////////////////////

export const ACTION_CLASSES = [
  "local_read",
  "local_write",
  "local_delete",
  "local_exec",
  "browser_read",
  "desktop",
  "host_read",
  "external_read",
  "external_write",
  "skill_install",
  "skill_update",
  "unknown"
] as const;
export type ActionClass = (typeof ACTION_CLASSES)[number];

export interface ActionClassification {
  actionClass: ActionClass;
  service: string;
  action: string;
  summary: string;
  requiresApproval: boolean;
}

export interface ApprovalGrant {
  id: string;
  service: string;
  action: string;
  scope: Record<string, unknown>;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}
