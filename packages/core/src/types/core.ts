import type { TaskSourceRef } from "./work.ts";
import type { FailureCause, FailureClass, FailureDisposition } from "./context.ts";

import type { ExecutionMode } from "../execution-mode.ts";

export const TASK_STATUSES = [
  "queued",
  "running",
  "waiting_input",
  "waiting_approval",
  "waiting_budget",
  "paused",
  "completed",
  "failed",
  "recoverable",
  "cancelled"
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/**
 * Executor IDs stored before the plugin architecture. These values are a
 * permanent compatibility contract and must never be removed or renamed.
 */
export const LEGACY_EXECUTOR_IDS = ["native", "codex", "deepseek-harness"] as const;
export type LegacyExecutorId = (typeof LEGACY_EXECUTOR_IDS)[number];

/** Backwards-compatible alias used by existing callers. */
export const EXECUTOR_IDS = LEGACY_EXECUTOR_IDS;
export type ExecutorId = string;

export const FIRST_CLASS_EXECUTOR_IDS = ["deepseek-harness", "codex", "native"] as const;
export type FirstClassExecutorId = (typeof FIRST_CLASS_EXECUTOR_IDS)[number];

const EXECUTOR_ID_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;

/** Plugin executor IDs use the same portable slug grammar as plugin IDs. */
export function isExecutorId(value: unknown): value is ExecutorId {
  return typeof value === "string" && EXECUTOR_ID_PATTERN.test(value);
}

export function isLegacyExecutorId(value: unknown): value is LegacyExecutorId {
  return typeof value === "string" && (LEGACY_EXECUTOR_IDS as readonly string[]).includes(value);
}

/** Adds missing legacy keys without discarding dynamically registered IDs. */
export function completeExecutorFlags(
  input: Partial<Record<ExecutorId, boolean | undefined>> | null | undefined,
  defaults: Partial<Record<ExecutorId, boolean | undefined>> = {}
): Record<ExecutorId, boolean> {
  const output: Record<ExecutorId, boolean> = {};
  for (const id of LEGACY_EXECUTOR_IDS) output[id] = input?.[id] ?? defaults[id] ?? false;
  for (const [id, enabled] of Object.entries(input ?? {})) {
    if (enabled !== undefined) output[id] = enabled;
  }
  for (const [id, enabled] of Object.entries(defaults)) {
    if (output[id] === undefined && enabled !== undefined) output[id] = enabled;
  }
  return output;
}

export const APPROVAL_MODES = ["necessary", "workspace", "full"] as const;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export type CollaborationMode = "build" | "plan";

export type AgentMode = "single" | "team";

/** Who owns team orchestration when Team mode is on. */
export type TeamOwner = "hearth" | "codex" | "deepseek-harness" | "none";

/** What Hearth can actually promise about Team mode for an executor. */
export type TeamGuarantee = "managed" | "native" | "advisory" | "unsupported";

/** How much of the executor's internal team Hearth can observe. */
export type TeamVisibility = "members" | "session-tree" | "aggregate" | "none";

export type TeamCapabilityState = "available" | "enforced" | "unavailable" | "probe_failed";

export interface ExecutorTeamLimits {
  maxConcurrent: number;
  maxTotal: number;
  maxDepth?: number;
}

/**
 * Executor-scoped Team capability. `state` is what the UI gates on; `team`
 * describes the assurance level so the UI never over-promises.
 */
export interface ExecutorTeamCapability {
  owner: TeamOwner;
  single: "enforced" | "prompt";
  team: TeamGuarantee;
  state: TeamCapabilityState;
  visibility: TeamVisibility;
  limits: ExecutorTeamLimits | null;
  reason?: string;
  repair?: "install-team-runtime" | "update-executor" | null;
}

export interface TeamObservation {
  members: number;
  eventsReceived: boolean;
  source: TeamOwner;
}

/** Team facts reported by the executor adapter for one run. */
export interface TeamOutcome {
  requested: AgentMode;
  effective: AgentMode;
  executorId: ExecutorId;
  owner: TeamOwner;
  guarantee: TeamGuarantee;
  capability: TeamCapabilityState;
  visibility: TeamVisibility;
  configApplied: boolean;
  degraded: boolean;
  observed: TeamObservation;
  usage: "full" | "total-only" | "none";
  reason?: string;
}

export interface ConversationSettings {
  executionMode?: ExecutionMode;
  executorEnabled: Record<ExecutorId, boolean>;
  approvalMode: ApprovalMode;
  /** 会话默认权限档位；缺省或未指定时使用工作区权限。 */
  permissionProfile?: PermissionProfile;
  preferredExecutorId: ExecutorId | null;
  collaborationMode?: CollaborationMode;
  agentMode?: AgentMode;
  /** Plugin capability mode id (standard / creation / third-party contribution). */
  capabilityMode?: string;
}

export interface ConversationSettingsPatch {
  executionMode?: ExecutionMode | undefined;
  executorEnabled?: Partial<Record<ExecutorId, boolean | undefined>> | undefined;
  approvalMode?: ApprovalMode | undefined;
  permissionProfile?: PermissionProfile | undefined;
  preferredExecutorId?: ExecutorId | null | undefined;
  collaborationMode?: CollaborationMode | undefined;
  agentMode?: AgentMode | undefined;
  capabilityMode?: string | undefined;
}

export function defaultConversationSettings(
  approvalMode: ApprovalMode = "workspace",
  enabled: Partial<Record<ExecutorId, boolean | undefined>> = { native: true, codex: true }
): ConversationSettings {
  const executorEnabled = completeExecutorFlags(enabled);
  return {
    executorEnabled,
    approvalMode,
    permissionProfile: "workspace",
    preferredExecutorId: "native",
    executionMode: "standard",
    collaborationMode: "build",
    agentMode: "single",
    capabilityMode: "standard"
  };
}

export function mergeConversationSettings(
  current: ConversationSettings | null | undefined,
  patch: ConversationSettingsPatch | null | undefined
): ConversationSettings {
  const base = current ?? defaultConversationSettings();
  const executorEnabled = completeExecutorFlags(patch?.executorEnabled, base.executorEnabled);
  const permissionProfile = patch?.permissionProfile ?? base.permissionProfile;
  return {
    executorEnabled,
    executionMode: patch?.executionMode ?? base.executionMode ?? "standard",
    // 审批模式与权限档位都是会话级开关：patch 能改，旧存档的档位也保留。
    // 档位只描述能力边界，动作策略在它之上再做一次闸门。
    approvalMode: patch?.approvalMode ?? base.approvalMode ?? "workspace",
    permissionProfile: permissionProfile ?? "workspace",
    preferredExecutorId: patch?.preferredExecutorId !== undefined
      ? patch.preferredExecutorId
      : base.preferredExecutorId ?? "native",
    collaborationMode: patch?.collaborationMode ?? base.collaborationMode ?? "build",
    agentMode: patch?.agentMode ?? base.agentMode ?? "single",
    capabilityMode: patch?.capabilityMode ?? base.capabilityMode ?? "standard"
  };
}

export interface ExecutorRuntimeSettings {
  command?: string | undefined;
  executablePath?: string | undefined;
  installMode?: "managed" | "existing" | "detected" | undefined;
  authMode?: "local" | "pat" | "env" | undefined;
  version?: string | null | undefined;
}

export interface ExecutorHealth {
  id: ExecutorId;
  canRun: boolean;
  command: string;
  version: string | null;
  issues: string[];
  experimental?: boolean | undefined;
  installState?: "available" | "missing" | "needs_repair" | "update_available" | "unsupported" | undefined;
  state?: ExecutorHealthState | undefined;
  verifiedAt?: string | null | undefined;
  lastProbe?: ExecutorProbeSummary | null | undefined;
}

export type ExecutorHealthState = "missing" | "unconfigured" | "unverified" | "ready" | "failed" | "quota_exceeded";

export interface ExecutorProbeSummary {
  ok: boolean;
  state: ExecutorHealthState;
  error: string | null;
  code: string | null;
  elapsedMs: number;
  checkedAt: string;
}

export interface ExecutorProbeResult {
  id: ExecutorId;
  ok: boolean;
  command: string;
  version: string | null;
  error: string | null;
  elapsedMs: number;
  health: ExecutorHealth;
}

export interface ExecutorView {
  id: ExecutorId;
  name: string;
  description: string;
  capabilities: string[];
  provider?: string | undefined;
  experimental?: boolean | undefined;
  supportsResume?: boolean | undefined;
  modelProtocols?: ModelProtocol[] | undefined;
  generationId?: string | undefined;
  runtime: ExecutorRuntimeSettings;
  health: ExecutorHealth;
  modelBinding?: ExecutorModelBindingView | undefined;
  effectiveModel: ModelSettingsView | null;
  /** Team capability for this executor; absent means single-only. */
  teamCapability?: ExecutorTeamCapability | undefined;
}

/** Dynamic executor listing. Legacy IDs stay present while plugin IDs are sparse. */
export interface ExecutorCatalogView {
  schemaVersion: 1;
  generationId: string | null;
  entries: ExecutorView[];
  byId: Record<ExecutorId, ExecutorView>;
}

export interface ExecutorCatalogResponse {
  executors: ExecutorView[];
  executorCatalog: ExecutorCatalogView;
  legacyExecutorIds: LegacyExecutorId[];
  preferredExecutorId: ExecutorId | null;
  updatedAt: string | null;
}

export type ReasoningEffort = "off" | "minimal" | "low" | "medium" | "high" | "max";

/** What a model/provider actually accepts for reasoning control, exposed so the UI can show valid options. */
export interface ReasoningCapability {
  /** Provider family detected from model name / endpoint. */
  family: "glm" | "deepseek" | "openai-compatible" | "openai" | "anthropic" | "gemini" | "unknown";
  /** UI effort levels the model can actually use, in display order. */
  levels: ReasoningEffort[];
  /** Recommended default level for this model. */
  defaultLevel: ReasoningEffort;
  /** Whether thinking can be switched off (otherwise off is degraded to the lightest level). */
  canDisable: boolean;
  /** Whether reasoning_effort values are sent at all (false = toggle-only models). */
  supportsEffort: boolean;
  /** Native value sent for each UI level; omitted when it equals the UI value. */
  nativeValues?: Partial<Record<ReasoningEffort, string>>;
  /** Human-readable explanation of the mapping, shown in the model picker. */
  note: string;
  /** How the capability was identified. */
  source: "catalog" | "endpoint" | "fallback";
}

export interface ReasoningCapabilityView extends ReasoningCapability {
  model: string;
  baseUrl: string;
  protocol: ModelProtocol;
}

export interface SubagentStallSettings {
  warnAfterMs: number;
  autoCancelAfterMs: number;
}

export interface ExecutorSettings {
  defaultApprovalMode: ApprovalMode;
  preferredExecutorId: ExecutorId | null;
  followUpMode: TaskFollowUpMode;
  reasoningEffort?: ReasoningEffort;
  subagentStall: SubagentStallSettings;
  executors: Partial<Record<ExecutorId, ExecutorRuntimeSettings>>;
}

export interface ExecutorSettingsPatch {
  defaultApprovalMode?: ApprovalMode | undefined;
  preferredExecutorId?: ExecutorId | null | undefined;
  followUpMode?: TaskFollowUpMode | undefined;
  reasoningEffort?: ReasoningEffort | undefined;
  subagentStall?: Partial<SubagentStallSettings> | undefined;
  executors?: Partial<Record<ExecutorId, ExecutorRuntimeSettings>> | undefined;
}

export interface ExecutorSettingsView extends ExecutorSettings {
  updatedAt: string | null;
}

export const TASK_KINDS = ["delivery", "workspace", "general"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export interface LocalProject {
  id: string;
  name: string;
  path: string;
  defaultBranch: string;
  createdAt: string;
  updatedAt: string;
}

export interface LocalProjectView extends LocalProject {
  kind: "git" | "folder";
  available: boolean;
  currentBranch: string | null;
  dirty: boolean;
  error: string | null;
}

export interface TaskWorktree {
  taskId: string;
  projectId: string;
  path: string;
  branch: string;
  baseBranch: string;
  baseSha: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskWorktreeView extends TaskWorktree {
  available: boolean;
  dirty: boolean;
  error: string | null;
}

export const MCP_SERVER_STATUSES = ["unchecked", "ready", "error"] as const;
export type McpServerStatus = (typeof MCP_SERVER_STATUSES)[number];

export const MCP_TRANSPORTS = ["stdio", "streamable-http"] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpTransport;
  command: string;
  args: string[];
  url: string | null;
  envKeys: string[];
  headerKeys: string[];
  authMode: "none" | "headers";
  registryServerId: string | null;
  registryName: string | null;
  packageName: string | null;
  packageVersion: string | null;
  runtime: string | null;
  manifest: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface McpServerView extends McpServerConfig {
  status: McpServerStatus;
  tools: McpToolDescriptor[];
  error: string | null;
  lastProbeAt: string | null;
}

export interface McpRegistryVariable {
  name: string;
  description: string;
  required: boolean;
  secret: boolean;
  placeholder: string | null;
  defaultValue: string | null;
}

export interface McpRegistryCandidate {
  serverName: string;
  title: string;
  description: string;
  version: string;
  transport: McpTransport;
  runtime: string;
  packageName: string | null;
  packageVersion: string | null;
  command: string;
  args: string[];
  url: string | null;
  requiredEnv: string[];
  requiredHeaders: string[];
  envVariables: McpRegistryVariable[];
  headerVariables: McpRegistryVariable[];
  homepage: string | null;
  repositoryUrl: string | null;
  installable: boolean;
  unsupportedReason: string | null;
}

export interface McpRegistrySearchView {
  query: string;
  candidates: McpRegistryCandidate[];
  total: number;
  registryUrl: string;
  fetchedAt: string;
}

export const RUN_STATUSES = [
  "queued",
  "running",
  "waiting_input",
  "waiting_approval",
  "completed",
  "failed",
  "cancelled"
] as const;

export type RunStatus = (typeof RUN_STATUSES)[number];

export interface TaskInput {
  kind: "file" | "url" | "github" | "text" | "source" | "workspace";
  label: string;
  value: string;
  sha256?: string;
  source?: TaskSourceRef;
}

export interface TaskErrorDetail {
  code: string;
  message: string;
  severity?: "blocking" | "advisory";
}

export interface TaskError {
  kind: string;
  message: string;
  recoverable: boolean;
  guidance: string;
  code?: string;
  retryAfterMs?: number;
  cause?: FailureCause;
  diagnosisId?: string;
  failureClass?: FailureClass;
  disposition?: FailureDisposition;
  budgetExhaustion?: BudgetExhaustion;
  /** Every concrete reason behind the failure, so the UI can explain what stopped the run. */
  details?: TaskErrorDetail[];
}

export type TaskNetworkMode = "deny" | "allowlist" | "open";

export const PERMISSION_PROFILES = ["read-only", "workspace", "trusted", "danger"] as const;
export type PermissionProfile = (typeof PERMISSION_PROFILES)[number];

export interface TaskPermissions {
  readRoots: string[];
  writeRoots: string[];
  networkHosts: string[];
  /** Hard switch for outbound network access. `open` never implies a working allowlist. */
  networkMode?: TaskNetworkMode | undefined;
  tools: string[];
  fullAccess?: boolean | undefined;
  approvalMode?: ApprovalMode | undefined;
  profile?: PermissionProfile | undefined;
}

export interface RunBudget {
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  maxTokens?: number | undefined;
  maxDurationMs?: number | undefined;
  /** Optional USD cap evaluated by delegation callers after a run returns usage. */
  maxUsd?: number | undefined;
}

export type BudgetDimension = "turns" | "toolCalls" | "tokens" | "duration";

export interface BudgetExhaustion {
  dimension: BudgetDimension;
  used: number;
  limit: number;
}

/**
 * Serialisable task acceptance spec. The server validates it with
 * evidence/verification.ts before use; core only owns the storage shape.
 */
export interface TaskVerificationSpec {
  schemaVersion: 1;
  id: string;
  title?: string;
  mode: "production" | "eval";
  units: Array<Record<string, unknown>>;
  aggregate: { mode: "all" | "any" | "threshold"; minPass?: number };
}

export interface TaskRecord {
  executionMode?: ExecutionMode;
  id: string;
  goalId?: string | null;
  planId?: string | null;
  mode?: CollaborationMode;
  externalRef?: string | null;
  requestHash?: string | null;
  templateId: string | null;
  title: string;
  goal: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  deadline: string | null;
  inputs: TaskInput[];
  networkHosts: string[];
  outputDir: string;
  currentRunId: string | null;
  nextAction: string | null;
  error: TaskError | null;
  resultSummary?: string | null;
  /** Why the task paused in waiting_input; plan approvals can continue without new text. */
  waitingKind?: "plan_approval" | "needs_input";
  conversationId?: string | null;
  executorId?: ExecutorId;
  /** Immutable plugin generation pinned when the task is created. */
  generationId?: string | null;
  /** Plugin capability mode selected for this task (standard / creation). */
  capabilityMode?: string;
  taskKind?: TaskKind;
  expectedOutputs?: string[];
  /** Optional acceptance spec run before the task is allowed to complete. */
  verification?: TaskVerificationSpec | null;
  permissions?: TaskPermissions;
  pendingInput?: string | null;
  methodId?: string | null;
  methodVersion?: number | null;
  projectId?: string | null;
  mcpServerIds?: string[];
  pinnedAt?: string | null;
  archivedAt?: string | null;
  budgetOverride?: RunBudget | null;
  /** Task-level harness variant selected at creation; overrides the process default. */
  harnessVariantId?: string | null;
  deletedAt?: string | null;
  trashBatchId?: string | null;
}

export const GOAL_STATES = ["draft", "active", "paused", "blocked", "awaiting_user", "validating", "done", "failed", "cancelled"] as const;
export type GoalState = (typeof GOAL_STATES)[number];

export const GOAL_STOP_REASONS = [
  "host_restart",
  "needs_input",
  "approval",
  "verifier",
  "round_limit",
  "deadline",
  "budget",
  "task_failed",
  "no_progress",
  "user_stop"
] as const;
export type GoalStopReason = (typeof GOAL_STOP_REASONS)[number];

export const GOAL_VALIDATORS = ["command", "file", "schema", "git", "manual", "llm_review"] as const;
export type GoalValidator = (typeof GOAL_VALIDATORS)[number];

export const GOAL_REVIEW_POLICIES = ["auto", "human_on_risk", "human_on_complete"] as const;
export type GoalReviewPolicy = (typeof GOAL_REVIEW_POLICIES)[number];

export interface GoalAuthoritySource {
  kind: "user" | "document" | "system";
  ref: string;
}

export interface GoalCriterion {
  id: string;
  description: string;
  validator: GoalValidator;
  check: string;
  required: boolean;
}

export interface GoalBudget {
  maxTurns?: number;
  maxToolCalls?: number;
  maxTokens?: number;
  maxDurationMs?: number;
  maxHumanMinutes?: number;
}

export interface GoalExecutionProfile {
  executorId: ExecutorId;
  taskKind: TaskKind;
  expectedOutputs: string[];
  projectId?: string | null;
  workspacePath?: string | null;
  networkHosts: string[];
  executionMode?: "quick" | "standard" | "deep";
}

export interface GoalContractSnapshot {
  title: string;
  objective: string;
  constraints: string[];
  forbiddenActions: string[];
  successCriteria: GoalCriterion[];
  evidenceRequirements: string[];
  budget: GoalBudget;
  deadline?: string;
  stopConditions: string[];
  reviewPolicy: GoalReviewPolicy;
}

/** User-authored contract changes are append-only and retain the complete before/after shape. */
export interface GoalContractAmendment {
  revision: number;
  at: string;
  source: "user";
  note: string;
  previous: GoalContractSnapshot;
  next: GoalContractSnapshot;
  commandsApprovalCleared: boolean;
}

export interface GoalContract {
  goalId: string;
  title: string;
  objective: string;
  /** The objective from goal creation. Contract amendments never overwrite it. */
  originalObjective?: string;
  constraints: string[];
  forbiddenActions: string[];
  authoritySources: GoalAuthoritySource[];
  successCriteria: GoalCriterion[];
  evidenceRequirements: string[];
  budget: GoalBudget;
  deadline?: string;
  stopConditions: string[];
  reviewPolicy: GoalReviewPolicy;
  currentState: GoalState;
  nextHandoff?: string;
  createdAt: string;
  updatedAt: string;
  /** Execution profile frozen at creation so every round runs the same way. */
  projectId?: string | null;
  conversationId?: string | null;
  /** Anchor task; all rounds are runs of this task. */
  taskId?: string | null;
  execution?: GoalExecutionProfile;
  /** Host-controlled auto-advance switch. Always false after a host restart. */
  armed?: boolean;
  roundCount?: number;
  maxRounds?: number;
  noProgressCount?: number;
  lastProgressDigest?: string | null;
  nextWakeAt?: string | null;
  stopReason?: GoalStopReason | null;
  /** Optimistic concurrency counter; every goal write increments it. */
  revision?: number;
  /** Contract-only version. Every explicit user amendment increments it. */
  contractRevision?: number;
  /** Execution-profile version. Every executor switch increments it. */
  executionRevision?: number;
  /** Append-only history of explicit user contract changes. */
  amendments?: GoalContractAmendment[];
  pauseReference?: { taskId: string; runId: string; checkpointSeq: number; checkpointKind: string } | null;
  /** Command criteria are frozen at creation and only run after explicit approval. */
  commandsApprovedAt?: string | null;
}

/** User-editable fields in a goal contract. Identity, history and runtime fields are immutable here. */
export interface GoalContractPatch {
  title?: string;
  objective?: string;
  constraints?: string[];
  forbiddenActions?: string[];
  successCriteria?: GoalCriterion[];
  evidenceRequirements?: string[];
  budget?: GoalBudget;
  deadline?: string | null;
  stopConditions?: string[];
  reviewPolicy?: GoalReviewPolicy;
}

export const PLAN_STAGES = ["planning", "awaiting_approval", "executing", "completed", "failed", "cancelled"] as const;
export type PlanStage = (typeof PLAN_STAGES)[number];

export const PLAN_ACTIONS = ["approve", "replan", "cancel", "retry"] as const;
export type PlanActionName = (typeof PLAN_ACTIONS)[number];

export interface PlanExecutionProfile {
  executorId: ExecutorId;
  taskKind: TaskKind;
  projectId?: string | null;
  workspacePath?: string | null;
  networkHosts: string[];
  expectedOutputs: string[];
  executionMode?: ExecutionMode;
}

export interface PlanRecord {
  id: string;
  conversationId: string;
  projectId: string | null;
  title: string;
  objective: string;
  stage: PlanStage;
  planningTaskId: string | null;
  executionTaskId: string | null;
  /** Executor that ran the read-only planning phase. Defaults to execution.executorId. */
  planningExecutorId?: ExecutorId | null;
  execution?: PlanExecutionProfile;
  planMarkdown: string | null;
  planPath: string | null;
  planSha256?: string | null;
  planningAttempt?: number;
  planningRunId?: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
  approvedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

export interface PlanView extends PlanRecord {}

export const GOAL_ROUND_STATUSES = ["running", "gated", "paused", "completed", "failed", "interrupted"] as const;
export type GoalRoundStatus = (typeof GOAL_ROUND_STATUSES)[number];

export const GOAL_ROUND_INTENT_STATUSES = ["progress", "complete", "blocked", "needs_input"] as const;
export type GoalRoundIntentStatus = (typeof GOAL_ROUND_INTENT_STATUSES)[number];

/** Evidence may remain a legacy string or carry durable source metadata. */
export type GoalEvidenceRef = string | {
  ref: string;
  kind?: "artifact" | "command" | "file" | "note" | "review" | "run" | "test";
  sha256?: string;
  runId?: string;
  observedAt?: string;
};

export interface GoalRoundIntent {
  status: GoalRoundIntentStatus;
  note: string;
  evidence: GoalEvidenceRef[];
  createdAt: string;
}

export interface GoalRoundUsage {
  tokens: number;
  turns: number;
  toolCalls: number;
  durationMs: number;
}

export interface GoalRoundRecord {
  id: string;
  goalId: string;
  taskId: string;
  index: number;
  runIds: string[];
  status: GoalRoundStatus;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  intent: GoalRoundIntent | null;
  artifactRefs: string[];
  evidenceRefs: GoalEvidenceRef[];
  usage: GoalRoundUsage | null;
  progressDigest: string | null;
  verifier: GoalCompletionReport | null;
  workspaceRoot: string | null;
  outDir: string | null;
  /** Immutable execution identity captured when the round begins. */
  executionFence?: GoalRoundExecutionFence | null;
}

export interface GoalRoundExecutionFence {
  taskId: string;
  runId: string;
  executorId: ExecutorId;
  goalRevision: number;
  contractRevision: number;
  executionRevision: number;
}

export const GOAL_ELIGIBILITY_REASONS = [
  "ok",
  "disarmed",
  "state_not_active",
  "round_open",
  "task_open",
  "round_limit",
  "budget",
  "deadline",
  "gate",
  "executor_unavailable",
  "backoff",
  "verifying"
] as const;
export type GoalEligibilityReason = (typeof GOAL_ELIGIBILITY_REASONS)[number];

export interface GoalEligibility {
  eligible: boolean;
  reason: GoalEligibilityReason;
  detail: string;
  nextWakeAt?: string | null;
}

export const GOAL_ACTIONS = ["start", "pause", "resume", "stop", "replan", "complete", "approve", "switch_executor", "amend_contract"] as const;
export type GoalAction = (typeof GOAL_ACTIONS)[number];

export interface GoalView {
  goal: GoalContract;
  rounds: GoalRoundRecord[];
  latestReport: GoalCompletionReport | null;
  task?: TaskRecord | null;
  eligibility?: GoalEligibility | null;
}

export interface GoalCriterionResult {
  criterionId: string;
  status: "passed" | "failed" | "not_run" | "not_required";
  evidenceRefs: string[];
  detail: string;
}

export interface GoalCompletionReport {
  goalId: string;
  taskId: string;
  verdict: "pass" | "fail" | "needs_human" | "blocked";
  summary: string;
  criteria: GoalCriterionResult[];
  evidenceRefs: string[];
  missingEvidence: string[];
  forbiddenActions: string[];
  checkedAt: string;
}

export const TASK_FOLLOW_UP_MODES = ["queue", "steer"] as const;
export type TaskFollowUpMode = (typeof TASK_FOLLOW_UP_MODES)[number];

export const TASK_FOLLOW_UP_STATUSES = ["queued", "steering", "applied", "cancelled"] as const;
export type TaskFollowUpStatus = (typeof TASK_FOLLOW_UP_STATUSES)[number];

export const TASK_FOLLOW_UP_ORIGINS = ["user", "goal", "plan", "plugin"] as const;
export type TaskFollowUpOrigin = (typeof TASK_FOLLOW_UP_ORIGINS)[number];

export interface TaskFollowUpRecord {
  id: string;
  taskId: string;
  conversationId: string | null;
  content: string;
  mode: TaskFollowUpMode;
  status: TaskFollowUpStatus;
  /** Goal-authored continuation prompts stay out of the user chat transcript. */
  origin?: TaskFollowUpOrigin;
  appliedRunId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatAttachment {
  id: string;
  name: string;
  mimeType: string;
  bytes: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  settings: ConversationSettings;
  projectId?: string | null;
  deletedAt?: string | null;
  trashBatchId?: string | null;
}

export type TrashKind = "conversation" | "task";

export interface TrashItem {
  kind: TrashKind;
  id: string;
  title: string;
  deletedAt: string;
  trashBatchId: string | null;
  status: TaskStatus | null;
  conversationId: string | null;
}

export type ChatMessageKind = "text" | "task_status";

export interface ChatMessageRecord {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  taskId: string | null;
  attachments: ChatAttachment[];
  createdAt: string;
  kind?: ChatMessageKind;
  taskStatus?: TaskStatus | null;
}

export interface TaskProgressDetail {
  executorId?: ExecutorId;
  todos?: Array<{ id: string; content: string; status: string }>;
  eventType?: string;
  itemType?: string;
  title?: string;
  command?: string;
  output?: string;
  input?: unknown;
  status?: string;
  exitCode?: number;
  durationMs?: number;
  text?: string;
  query?: string;
  paths?: string[];
  images?: Array<{ path: string; alt?: string }>;
  truncated?: boolean;
  errorCode?: string;
  retryable?: boolean;
  severity?: "blocking" | "advisory";
  /** Deferred tool catalog retrieval: the metric behind `tool_selection`. */
  selection?: {
    query: string;
    selected: string[];
    reasons: string[];
    hiddenCandidates: number;
  };
}

export type ModelProtocol = "openai-chat" | "openai-responses" | "anthropic-messages" | "gemini";

export interface ModelProviderPreset {
  id: string;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  models: string[];
  note: string;
}

export interface ModelSettingsView {
  providerId: string;
  providerName: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  reasoningEffort?: ReasoningEffort;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  updatedAt: string | null;
}

/** User-selectable legacy provider. Auto is the zero-configuration default. */
export type WebSearchProvider = "auto" | "tavily" | "searxng";

/** The source that actually fulfilled a search request. */
export type WebSearchSource = "tavily" | "searxng" | "relay" | "bing-rss" | "duckduckgo" | "browser";

export interface WebSearchSettingsView {
  enabled: boolean;
  provider: WebSearchProvider;
  searxngUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  updatedAt: string | null;
}

export interface WebSearchResult {
  rank: number;
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

export interface WebSearchResponse {
  query: string;
  provider: WebSearchSource;
  attemptedProviders: WebSearchSource[];
  results: WebSearchResult[];
  fetchedAt: string;
}

export interface ModelProfileRecord {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  apiKeyCipher: string | null;
  isLocal: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModelProfileView {
  id: string;
  name: string;
  providerId: string;
  providerName: string;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  isLocal: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ModelProfilePatch {
  name?: string | undefined;
  providerId?: string | undefined;
  providerName?: string | undefined;
  protocol?: ModelProtocol | undefined;
  baseUrl?: string | undefined;
  model?: string | undefined;
  contextWindowTokens?: number | undefined;
  maxOutputTokens?: number | undefined;
  apiKey?: string | undefined;
}

export interface ExecutorModelBinding {
  executorId: ExecutorId;
  profileId: string | null;
  protocolOverride: ModelProtocol | null;
  modelOverride: string | null;
  updatedAt: string | null;
}

export interface ExecutorModelBindingPatch {
  profileId?: string | null | undefined;
  protocolOverride?: ModelProtocol | null | undefined;
  modelOverride?: string | null | undefined;
}

export interface ExecutorModelBindingView extends ExecutorModelBinding {
  profile: ModelProfileView | null;
  effectiveProtocol: ModelProtocol | null;
  effectiveModel: string | null;
  allowedProtocols: ModelProtocol[];
  protocolLocked: boolean;
  available: boolean;
  issue: string | null;
}

export interface ModelRegistryView {
  chatProfileId: string | null;
  chatProfile: ModelProfileView | null;
  profiles: ModelProfileView[];
  bindings: ExecutorModelBindingView[];
  updatedAt: string | null;
}

export type SettingsMigrationStatus = "pending" | "completed" | "failed" | "skipped";

export interface SettingsMigrationRecord {
  id: string;
  sourcePath: string;
  backupPath: string | null;
  status: SettingsMigrationStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RunUsage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  turns?: number;
  toolCalls?: number;
}

export interface RunRecord {
  id: string;
  taskId: string;
  attempt: number;
  status: RunStatus;
  threadId: string | null;
  workspace: string;
  startedAt: string | null;
  endedAt: string | null;
  failure: TaskError | null;
  usage: RunUsage | null;
  leaseEpoch: number | null;
  createdAt: string;
  executorId?: ExecutorId;
  checkpointSeq?: number;
  budget?: RunBudget;
  parentRunId?: string | null;
  handoffId?: string | null;
}
