import { TaskOverviewService } from "../task-overview.ts";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyReply } from "fastify";
import type { EventEnvelope, ExecutorHealth, ExecutorId, ExecutorView, TaskRecord } from "@hearth/core";
import { APPROVAL_MODES, APPROVAL_STATUSES, AUTONOMY_LEVELS, DELEGATION_WORKSPACE_POLICIES, DEVICE_CAPABILITY_KINDS, EFFECT_STATUSES, isExecutorId, MCP_TRANSPORTS, MEMORY_CONFIDENCES, MEMORY_KINDS, MEMORY_ORIGINS, MEMORY_RETENTIONS, MEMORY_SENSITIVITIES, MEMORY_TAINT_STATES, MEMORY_TIERS, MEMORY_TRUST_LEVELS, RECONCILE_STATUSES, RUN_STATUSES, SOURCE_KINDS, TRIGGER_KINDS } from "@hearth/core";
import { HearthStore, type PageOptions } from "@hearth/eventlog";
import { installBackgroundTaskRegistry } from "../background-tasks.ts";
import { loadCodexProfile, runCodex } from "@hearth/codex-executor";
import { z } from "zod";
import { ARTIFACT_DIR, ATTACHMENT_DIR, BACKUP_DIR, CODEX_HOME_DIR, CONTEXT_BLOB_DIR, DATA_DIR, DB_PATH, DEVICE_FRAME_DIR, DOSSIER_DIR, DSH_HOME_DIR, EXECUTOR_HOME_DIR, EXECUTOR_SETTINGS_PATH, HANDOFF_DIR, LIBRARY_MODEL_DIR, MASTER_KEY_PATH, MODEL_SETTINGS_PATH, REPO_ROOT, SKILL_DIR, SOURCE_CONTENT_DIR, SUPERVISION_PATH, WEB_DIST, WORKSPACE_DIR, WORKSTYLE_PATH } from "../config.ts";
import { registerChatRoutes } from "../chat-routes.ts";
import { EvidenceStore } from "../evidence/store.ts";
import { PricingRegistry } from "../evidence/pricing.ts";
import { EvidenceService } from "../evidence/service.ts";
import { ReplayService } from "../evidence/replay.ts";
import { registerEvidenceRoutes } from "../evidence/routes.ts";
import { registerEvalApi } from "../evidence/eval-api.ts";
import { BASELINE_VARIANT, variantById } from "../evidence/variant.ts";
import { ReconcileError, ReconcileService } from "../reconcile.ts";
import { ExecutorSettingsStore } from "../executor-settings.ts";
import { clearExecutorHealthCache, executorHealth as readExecutorHealth, executorRuntimeSettings, probeExecutor } from "../executor-runtime.ts";
import { findCodexBinary, installDshTeamRuntime, installExecutorRuntime, type ExecutorInstallProgress } from "../executor-installer.ts";
import { clearTeamCapabilityCache, teamCapabilityFor } from "../team-capability.ts";
import { applyExecutorModelReadiness } from "../executor-readiness.ts";
import { EXECUTORS } from "../executors.ts";
import { ScheduleError, ScheduleService } from "../schedules.ts";
import { chatModelConfigured, viewModelSettings } from "../model-settings.ts";
import { completeChat } from "../model-client.ts";
import { GoalService } from "../goals.ts";
import { PlanService } from "../plans.ts";
import { registerPlanRoutes } from "../plan-routes.ts";
import { registerGoalRoutes } from "../goal-routes.ts";
import { ModelRegistry, ModelRegistryError } from "../model-registry.ts";
import { migrateLegacySettings } from "../settings-migration.ts";
import { ApprovalError, ApprovalManager, type EffectExecutor, type PendingToolApproval, type ToolApprovalDecision } from "../approvals.ts";
import { BackupError, BackupService } from "../backups.ts";
import { DelegationError, DelegationService, type CreateDelegationInput } from "../delegation.ts";
import { executeEffect } from "../effects.ts";
import { HearthScheduler, RecoveryReconcileRequiredError, resolveToolAction } from "../scheduler.ts";
import { runNativeTask, type NativeRunOptions, type NativeRunResult } from "../native-executor.ts";
import { ObservabilityService } from "../observability/tracing.ts";
import { MetricsRegistry } from "../observability/metrics.ts";
import { StructuredLogger } from "../observability/logger.ts";
import { TenantError, TenantRegistry, type TenantScope } from "../tenants/quota.ts";
import { WorkerRegistry } from "../workers/registry.ts";
import { readSystemContext, renderSystemContextMarkdown } from "../system-context-registry.ts";
import type { HostKernel } from "../host-kernel.ts";
import { GitViewError, TaskGitService } from "../task-git.ts";
import { TaskLeaseService } from "../leases.ts";
import { attachVerification, readTaskTurns, rewindTaskTurn, TaskRewindError } from "../task-history.ts";
import { SecurityError, SecurityService } from "../security.ts";
import { ContextService } from "../context.ts";
import { ConversationContextService } from "../conversation-context.ts";
import { ContextBroker } from "../context-broker.ts";
import { MentionResolver } from "../mentions.ts";
import { OntologyService } from "../ontology.ts";
import { OntologyWriter } from "../ontology-writer.ts";
import type { ContextIndex } from "../context-index.ts";
import { contextMetrics, contextMetricsPrometheus } from "../context-metrics.ts";
import { HearthService, TaskInputSelectionError, TaskNotFoundError, TaskProposalNotFoundError, type CreateTaskInput } from "../service.ts";
import { HealthService } from "../health.ts";
import { MaintenanceError, MaintenanceService } from "../maintenance.ts";
import { DiagnosticsService } from "../diagnostics.ts";
import { SourceRegistry, SourceRegistryError } from "../sources.ts";
import { OnboardingService } from "../onboarding.ts";
import { ImBridgeError, ImBridgeService } from "../im-bridge.ts";
import { DesktopError, DesktopService } from "../desktop.ts";
import { MemoryError, MemoryService } from "../memory.ts";
import { ProjectError, ProjectService } from "../projects.ts";
import { DossierError, DossierStore } from "../dossier.ts";
import { computeDogfood } from "../dogfood.ts";
import { SupervisionService } from "../supervision.ts";
import { verifyFirstTask } from "../onboarding-verify.ts";
import { WorkstyleError, WorkstyleStore } from "../workstyle.ts";
import { TaskWorktreeService, WorktreeError } from "../worktrees.ts";
import { mergeWorktree, persistReceipt, worktreeDiff } from "../merge/merge.ts";
import { BackgroundToolError, BackgroundToolService } from "../background-tools.ts";
import { WebSearchError, WebSearchService } from "../web-search.ts";
import { isBackgroundToolReadOnly, requiresToolApproval, toolApprovalSummary } from "../tool-policy.ts";
import { createBuiltinTools } from "@hearth/agent-runtime";
import { SecretBox } from "../secrets.ts";
import { LibraryService } from "../library/service.ts";
import { registerLibraryRoutes } from "../library/routes.ts";
import { registerApprovalGrantRoutes } from "../approval-grant-routes.ts";
import { SkillService } from "../skills/service.ts";
import { registerSkillRoutes } from "../skills/routes.ts";
import { LocalEmbeddingProvider, type EmbeddingProvider } from "../library/embedding.ts";
import { createModelSummaryGenerator, type LibrarySummaryGenerator } from "../library/summary.ts";
import { libraryMcpLaunch } from "../library/mcp-runtime.ts";
import { McpServerError, McpServerService } from "../mcp-servers.ts";
import { McpRegistryClient, McpRegistryError } from "../mcp-registry.ts";


const executorIdSchema = z.string().trim().min(1).max(128).refine(isExecutorId, { message: "执行器 ID 格式不正确" });

export const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  goal: z.string().trim().min(1).max(4000).optional(),
  textInput: z.string().max(100_000).optional(),
  sourceItemIds: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  executorId: executorIdSchema.optional(),
  taskKind: z.enum(["delivery", "workspace", "general"]).optional(),
  expectedOutputs: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  verification: z.unknown().optional(),
  projectId: z.string().trim().min(1).max(120).optional(),
  mcpServerIds: z.array(z.string().trim().min(1).max(120)).max(8).optional(),
  harnessVariantId: z.string().trim().min(1).max(80).optional(),
  permissions: z.object({
    readRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
    writeRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
    networkHosts: z.array(z.string().trim().min(1).max(255)).max(20),
    networkMode: z.enum(["deny", "allowlist", "open"]).optional(),
    tools: z.array(z.string().trim().min(1).max(80)).max(40),
    profile: z.enum(["read-only", "workspace", "trusted", "danger"]).optional(),
    fullAccess: z.boolean().optional(),
    approvalMode: z.enum(APPROVAL_MODES).optional()
  }).optional()
}).strict();

export const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  path: z.string().trim().min(1).max(2000),
  defaultBranch: z.string().trim().min(1).max(255).optional()
}).strict();

export const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  defaultBranch: z.string().trim().min(1).max(255).optional()
}).strict();

export const mcpEnvSchema = z.record(z.string(), z.string().max(4_000));
export const mcpHeadersSchema = z.record(z.string(), z.string().max(8_000));
export const createMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  transport: z.enum(MCP_TRANSPORTS).optional(),
  command: z.string().trim().max(1_000).optional(),
  args: z.array(z.string().max(4_000)).max(64).optional(),
  url: z.string().trim().max(2_048).nullable().optional(),
  env: mcpEnvSchema.optional(),
  headers: mcpHeadersSchema.optional(),
  enabled: z.boolean().optional()
}).strict();
export const updateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  transport: z.enum(MCP_TRANSPORTS).optional(),
  command: z.string().trim().max(1_000).optional(),
  args: z.array(z.string().max(4_000)).max(64).optional(),
  url: z.string().trim().max(2_048).nullable().optional(),
  env: mcpEnvSchema.optional(),
  headers: mcpHeadersSchema.optional(),
  enabled: z.boolean().optional()
}).strict();
export const mcpRegistryQuerySchema = z.object({
  q: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(30).default(20)
}).strict();
export const installRegistryMcpSchema = z.object({
  serverName: z.string().trim().min(1).max(200),
  env: mcpEnvSchema.optional(),
  headers: mcpHeadersSchema.optional(),
  enabled: z.boolean().optional()
}).strict();
export const callMcpToolSchema = z.object({
  arguments: z.record(z.string(), z.unknown()).optional()
}).strict();

export const confirmTaskProposalSchema = z.object({
  projectId: z.string().trim().min(1).max(120).optional()
}).strict();


export const retryTaskSchema = z.object({
  message: z.string().trim().max(20_000).optional()
}).strict();

export const resumeTaskSchema = z.object({
  resume: z.object({
    taskId: z.string().trim().min(1).max(100),
    runId: z.string().trim().min(1).max(100),
    checkpointSeq: z.number().int().min(1),
    checkpointKind: z.string().trim().min(1).max(40)
  }).strict(),
  acknowledge: z.boolean().optional(),
  note: z.string().trim().max(2000).optional()
}).strict();

export const taskFollowUpSchema = z.object({
  content: z.string().trim().min(1).max(20_000),
  mode: z.enum(["queue", "steer"]).default("queue")
}).strict();

export const taskFollowUpPatchSchema = z.object({
  content: z.string().trim().min(1).max(20_000)
}).strict();

export const taskConfirmWaitingSchema = z.object({
  note: z.string().trim().max(20_000).optional()
}).strict();

export const taskTodosSchema = z.object({
  todos: z.array(z.object({
    id: z.string().min(1).max(120),
    content: z.string().trim().min(1).max(2_000),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"])
  })).min(1).max(30)
}).strict();

export const rewindTaskSchema = z.object({
  runId: z.string().trim().min(1).max(120),
  turn: z.number().int().min(1).max(10_000),
  force: z.boolean().optional()
}).strict();

export const contextQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  before: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional()
}).strict();

export const confirmHandoffSchema = z.object({
  executorId: executorIdSchema
}).strict();

export const delegationPermissionsSchema = z.object({
  readRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
  writeRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
  networkHosts: z.array(z.string().trim().min(1).max(255)).max(20),
  networkMode: z.enum(["deny", "allowlist", "open"]).optional(),
  tools: z.array(z.string().trim().min(1).max(80)).max(40),
  profile: z.enum(["read-only", "workspace", "trusted", "danger"]).optional(),
  fullAccess: z.boolean().optional(),
  approvalMode: z.enum(APPROVAL_MODES).optional()
}).strict();

export const createDelegationSchema = z.object({
  goalSlice: z.string().trim().min(1).max(4000),
  targetExecutor: executorIdSchema,
  contextPackRef: z.string().trim().min(1).max(1000),
  contextPack: z.record(z.string(), z.unknown()).optional(),
  workspacePolicy: z.enum(DELEGATION_WORKSPACE_POLICIES).optional(),
  toolPolicy: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
  networkPolicy: z.array(z.string().trim().min(1).max(255)).max(20).optional(),
  budget: z.object({
    tokens: z.number().int().positive().optional(),
    wallClockMs: z.number().int().positive().optional(),
    maxSteps: z.number().int().positive().optional()
  }).strict().optional(),
  deadline: z.string().datetime().nullable().optional(),
  resultSchemaRef: z.string().trim().min(1).max(1000).nullable().optional(),
  idempotencyKey: z.string().trim().min(1).max(200),
  requestedPermissions: delegationPermissionsSchema.optional(),
  createChildTask: z.boolean().optional()
}).strict();

export const verifyDelegationSchema = z.object({
  verdict: z.enum(["accepted", "rejected"]),
  summary: z.string().trim().min(1).max(4000),
  evidenceRefs: z.array(z.string().trim().min(1).max(1000)).min(1).max(50),
  checkedAt: z.string().datetime().optional()
}).strict();

export const cancelDelegationSchema = z.object({
  reason: z.string().trim().min(1).max(1000).default("用户取消")
}).strict();

export const contextSettingsPatchSchema = z.object({
  mode: z.enum(["off", "shadow", "on"]).optional(),
  maxHandoffs: z.number().int().min(0).max(5).optional(),
  maxSameExecutorRetries: z.number().int().min(0).max(10).optional(),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  maxInlineBytes: z.number().int().min(1024).max(1_000_000).optional(),
  projectionTokenBudget: z.number().int().min(1000).max(200_000).optional(),
  summarizeAfterTokens: z.number().int().min(1000).max(500_000).optional(),
  conversationContextEnabled: z.boolean().optional(),
  conversationContextBudgetTokens: z.number().int().min(1000).max(200_000).optional(),
  conversationKeepTokens: z.number().int().min(1000).max(200_000).optional(),
  conversationSummaryMaxTokens: z.number().int().min(256).max(32_768).optional(),
  conversationAutoCompact: z.boolean().optional(),
  conversationCompactRatio: z.number().min(0.5).max(0.95).optional(),
  autoHandoffRisk: z.enum(["low", "none"]).optional(),
  allowCodexNetwork: z.boolean().optional()
}).strict();

export const modelProtocolEnum = z.enum(["openai-chat", "openai-responses", "anthropic-messages", "gemini"]);

export const createModelProfileSchema = z.object({
  name: z.string().trim().min(1).max(120),
  providerId: z.string().trim().max(60).optional(),
  providerName: z.string().trim().max(80).optional(),
  protocol: modelProtocolEnum.optional(),
  baseUrl: z.string().trim().min(1).max(500),
  model: z.string().trim().min(1).max(200),
  contextWindowTokens: z.number().int().min(4096).max(10_000_000).optional(),
  maxOutputTokens: z.number().int().min(256).max(1_000_000).optional(),
  apiKey: z.string().max(500).optional()
}).strict();

export const updateModelProfileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  providerId: z.string().trim().max(60).optional(),
  providerName: z.string().trim().max(80).optional(),
  protocol: modelProtocolEnum.optional(),
  baseUrl: z.string().trim().max(500).optional(),
  model: z.string().trim().max(200).optional(),
  contextWindowTokens: z.number().int().min(4096).max(10_000_000).optional(),
  maxOutputTokens: z.number().int().min(256).max(1_000_000).optional(),
  apiKey: z.string().max(500).optional()
}).strict();

export const chatProfileSchema = z.object({
  profileId: z.string().trim().min(1).max(100).nullable()
}).strict();

export const executorModelBindingSchema = z.object({
  profileId: z.string().trim().min(1).max(100).nullable().optional(),
  protocolOverride: modelProtocolEnum.nullable().optional(),
  modelOverride: z.string().trim().max(200).nullable().optional()
}).strict();

export const memorySourceSchema = z.object({
  type: z.enum(["user", "task", "source", "method", "system"]),
  id: z.string().trim().max(100).nullable(),
  label: z.string().trim().min(1).max(200),
  excerpt: z.string().max(2000).nullable()
}).strict();

export const createMemorySchema = z.object({
  kind: z.enum(MEMORY_KINDS),
  content: z.string().trim().min(1).max(8000),
  subjectKey: z.string().trim().min(1).max(200),
  scope: z.string().trim().min(1).max(120).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  source: memorySourceSchema,
  confidence: z.enum(MEMORY_CONFIDENCES).optional(),
  sensitivity: z.enum(MEMORY_SENSITIVITIES).optional(),
  allowRecall: z.boolean().optional(),
  validUntil: z.string().datetime().nullable().optional(),
  derivedFromId: z.string().trim().max(100).nullable().optional(),
  tier: z.enum(MEMORY_TIERS).optional(),
  originClass: z.enum(MEMORY_ORIGINS).optional(),
  sourceKind: z.string().trim().min(1).max(100).optional(),
  sourceRef: z.string().trim().max(1000).optional(),
  sessionId: z.string().trim().max(100).nullable().optional(),
  trust: z.enum(MEMORY_TRUST_LEVELS).optional(),
  taint: z.enum(MEMORY_TAINT_STATES).optional(),
  importance: z.number().min(0).max(1).optional(),
  retention: z.enum(MEMORY_RETENTIONS).optional(),
  supersessionKey: z.string().trim().max(200).nullable().optional(),
  lastVerifiedAt: z.string().datetime().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional()
}).strict();

export const correctMemorySchema = z.object({
  content: z.string().trim().min(1).max(8000).optional(),
  scope: z.string().trim().min(1).max(120).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  confidence: z.enum(MEMORY_CONFIDENCES).optional(),
  sensitivity: z.enum(MEMORY_SENSITIVITIES).optional(),
  allowRecall: z.boolean().optional(),
  validUntil: z.string().datetime().nullable().optional(),
  reason: z.string().trim().min(1).max(500)
}).strict();

export const memorySettingsSchema = z.object({
  autoCapture: z.enum(["off", "experience"]).optional(),
  maxItems: z.number().int().min(1).max(50).optional(),
  maxChars: z.number().int().min(200).max(100000).optional(),
  allowSensitive: z.boolean().optional(),
  preferenceCapture: z.enum(["off", "review"]).optional(),
  alwaysOnMaxItems: z.number().int().min(1).max(10).optional(),
  alwaysOnMaxChars: z.number().int().min(200).max(10000).optional(),
  chatMaxItems: z.number().int().min(1).max(20).optional(),
  taskMaxItems: z.number().int().min(1).max(20).optional(),
  feedbackEnabled: z.boolean().optional(),
  methodAutoLearn: z.boolean().optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

export const memoryFeedbackSchema = z.object({
  useful: z.boolean(),
  note: z.string().trim().max(500).optional()
}).strict();

export const memoryTierSchema = z.object({
  tier: z.enum(MEMORY_TIERS),
  importance: z.number().min(0).max(1).optional(),
  retention: z.enum(MEMORY_RETENTIONS).optional(),
  allowRecall: z.boolean().optional()
}).strict();

export const memorySupersedeSchema = z.object({
  content: z.string().trim().min(1).max(8000),
  reason: z.string().trim().min(1).max(500),
  scope: z.string().trim().min(1).max(120).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional()
}).strict();

export const memoryProposalSchema = z.object({
  kind: z.enum(["preference", "fact", "project", "commitment"]),
  content: z.string().trim().min(1).max(8000),
  subjectKey: z.string().trim().min(1).max(200),
  scope: z.string().trim().min(1).max(120).optional(),
  evidence: z.string().trim().min(1).max(2000),
  sensitivity: z.enum(MEMORY_SENSITIVITIES).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional()
}).strict();

export const memorySensitiveSchema = z.object({
  sensitivity: z.enum(MEMORY_SENSITIVITIES),
  allowRecall: z.boolean().optional()
}).strict();

export const memoryRecallSchema = z.object({
  taskId: z.string().trim().min(1).max(100),
  runId: z.string().trim().max(100).optional(),
  text: z.string().max(20000).optional(),
  scope: z.string().trim().min(1).max(120).optional(),
  scopes: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  maxItems: z.number().int().min(1).max(50).optional(),
  maxChars: z.number().int().min(200).max(100000).optional()
}).strict();

export const memoryCaptureSchema = z.object({ taskId: z.string().trim().min(1).max(100) }).strict();

export const memoryMethodDecisionSchema = z.object({
  decision: z.enum(["trial", "adopt", "revert"])
}).strict();

export const memoryPreviewSchema = z.object({
  text: z.string().trim().min(1).max(20000),
  scope: z.string().trim().min(1).max(120).optional(),
  scopes: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  maxItems: z.number().int().min(1).max(50).optional(),
  maxChars: z.number().int().min(200).max(100000).optional()
}).strict();

export const memoryConsolidationSchema = z.object({
  scope: z.string().trim().min(1).max(120).optional(),
  apply: z.boolean().optional(),
  minClusterSize: z.number().int().min(2).max(20).optional(),
  maxGroups: z.number().int().min(1).max(50).optional()
}).strict();

export const memoryForgetSourceSchema = z.object({
  sourceId: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(500).optional(),
  dryRun: z.boolean().optional()
}).strict();

export const memoryConflictResolveSchema = z.object({
  resolution: z.enum(["keep_left", "keep_right", "merged"]),
  note: z.string().max(1000).optional(),
  content: z.string().trim().min(1).max(8000).optional()
}).strict();

export const taskOrganizationSchema = z.object({
  pinned: z.boolean().optional(),
  archived: z.boolean().optional()
}).strict();

export const deleteTaskSchema = z.object({
  cancelRunning: z.boolean().optional()
}).strict();

export const trashQuerySchema = z.object({
  kind: z.enum(["all", "conversation", "task"]).optional(),
  olderThanDays: z.coerce.number().int().refine((value) => [7, 15, 30].includes(value), {
    message: "olderThanDays 只能是 7、15 或 30"
  }).optional()
}).strict();

export const trashSelectionSchema = z.object({
  items: z.array(z.object({
    kind: z.enum(["conversation", "task"]),
    id: z.string().trim().min(1).max(120)
  }).strict()).min(1).max(200)
}).strict();

export const killSwitchSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().max(500).optional()
}).strict();

export const optionalExecutorText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().min(1).max(max).optional()
  );

export const executorSettingsSchema = z.object({
  defaultApprovalMode: z.enum(["necessary", "workspace", "full"]).optional(),
  preferredExecutorId: executorIdSchema.nullable().optional(),
  followUpMode: z.enum(["queue", "steer"]).optional(),
  reasoningEffort: z.enum(["off", "minimal", "low", "medium", "high", "max"]).optional(),
  executors: z.record(executorIdSchema, z.object({
    command: optionalExecutorText(1000),
    executablePath: optionalExecutorText(2000),
    installMode: z.enum(["managed", "existing", "detected"]).optional(),
    authMode: z.enum(["local", "pat", "env"]).optional(),
    version: z.string().max(200).nullable().optional()
  }).strict()).optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

export const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
  cron: z.string().trim().min(1).max(2_000).optional(),
  timezone: z.string().trim().min(1).max(80).optional(),
  executorId: executorIdSchema.optional(),
  approvalMode: z.enum(["necessary", "workspace", "full"]).optional(),
  taskKind: z.enum(["delivery", "workspace", "general"]).optional(),
  enabled: z.boolean().optional(),
  catchUpPolicy: z.enum(["skip", "run_once", "run_all_bounded"]).optional(),
  catchUpMaxRuns: z.number().int().min(1).max(20).optional(),
  priority: z.number().int().min(0).max(100).optional(),
  deleteAfterRun: z.boolean().optional()
}).strict();

export const schedulePatchSchema = scheduleSchema.partial().strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

export const createBackupSchema = z.object({
  passphrase: z.string().min(12).max(500)
}).strict();

export const restoreBackupSchema = z.object({
  passphrase: z.string().min(12).max(500),
  envelope: z.string().min(1)
}).strict();

export const restoreStoredBackupSchema = z.object({
  passphrase: z.string().min(12).max(500)
}).strict();

export const onboardingCompleteSchema = z.object({
  skipped: z.boolean().optional()
}).strict();

export const imWechatSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  token: z.string().max(500).optional(),
  baseUrl: z.string().trim().max(200).optional(),
  conversationId: z.string().trim().min(1).max(80).nullable().optional(),
  projectId: z.string().trim().min(1).max(80).nullable().optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

export const suggestionActionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  goal: z.string().trim().min(1).max(4000).optional(),
  textInput: z.string().max(100_000).optional()
}).strict();

export const suggestionSnoozeSchema = z.object({
  minutes: z.number().int().min(5).max(10080).optional()
}).strict();

export const decideApprovalSchema = z.object({
  decision: z.enum(["approve", "reject", "approve_always"]),
  parameterHash: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();

export const browserTakeoverSchema = z.object({
  kind: z.enum(["login", "captcha", "payment_confirmation", "complex_interaction", "other"]).optional(),
  reason: z.string().trim().min(1).max(2_000).optional()
}).strict();

export const browserConnectSchema = z.object({
  token: z.string().trim().max(20_000).optional(),
  profileDirName: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9 _.-]+$/).optional()
}).strict();

export const createSourceSchema = z.object({
  kind: z.enum(SOURCE_KINDS),
  displayName: z.string().trim().min(1).max(120).optional(),
  rootPath: z.string().trim().min(1).max(4096).optional(),
  allowedHosts: z.array(z.string().trim().min(1).max(253)).max(50).optional(),
  account: z.string().trim().min(1).max(200).optional()
}).strict();

export const readSourceSchema = z.object({
  url: z.string().trim().min(1).max(2_048).optional()
}).strict();


export const pairingStartSchema = z.object({
  name: z.string().trim().min(1).max(120),
  version: z.string().trim().min(1).max(40),
  deviceToken: z.string().min(32).max(256),
  apps: z.array(z.string().trim().min(1).max(120)).min(1).max(30),
  capabilities: z.array(z.enum(DEVICE_CAPABILITY_KINDS)).min(1).max(DEVICE_CAPABILITY_KINDS.length)
}).strict();

export const capabilityApprovalSchema = z.object({
  apps: z.array(z.string().trim().min(1).max(120)).min(1).max(30)
}).strict();

export const createDesktopSessionSchema = z.object({
  deviceId: z.string().trim().min(1).max(80),
  targetApp: z.string().trim().min(1).max(120).optional()
}).strict();

export const desktopObservationRequestSchema = z.object({
  targetApp: z.string().trim().min(1).max(120).optional()
}).strict();

export const desktopActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), frameId: z.string().trim().min(1).max(80), x: z.number(), y: z.number() }).strict(),
  z.object({ kind: z.literal("type"), frameId: z.string().trim().min(1).max(80), text: z.string().min(1).max(1000) }).strict(),
  z.object({ kind: z.literal("press"), frameId: z.string().trim().min(1).max(80), keys: z.string().min(1).max(40) }).strict(),
  z.object({ kind: z.literal("focus"), frameId: z.string().trim().min(1).max(80), app: z.string().trim().min(1).max(120), windowTitle: z.string().trim().max(200).optional() }).strict(),
  z.object({ kind: z.literal("uia.invoke"), frameId: z.string().trim().min(1).max(80), elementName: z.string().trim().min(1).max(200), controlType: z.string().trim().max(40).optional() }).strict(),
  z.object({ kind: z.literal("uia.setvalue"), frameId: z.string().trim().min(1).max(80), elementName: z.string().trim().min(1).max(200), value: z.string().max(500), controlType: z.string().trim().max(40).optional() }).strict()
]);

export const commandResultSchema = z.object({
  status: z.enum(["succeeded", "failed"]),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.string().max(1000).optional()
}).strict();

export const observationSchema = z.object({
  sessionId: z.string().trim().min(1).max(80),
  commandId: z.string().trim().min(1).max(80).optional(),
  jpegBase64: z.string().min(1).max(5_500_000),
  width: z.number().int().min(1).max(10_000),
  height: z.number().int().min(1).max(10_000),
  activeApp: z.string().trim().min(1).max(120),
  windowTitle: z.string().trim().max(300),
  targetApp: z.string().trim().min(1).max(120).optional()
}).strict();

export const sourceItemQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional()
}).strict();

export const listQuerySchema = z.object({
  taskId: z.string().trim().min(1).max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  brief: z.enum(["0", "1"]).optional()
}).strict();

export const runQuerySchema = listQuerySchema.extend({ status: z.enum(RUN_STATUSES).optional() }).strict();
export const approvalQuerySchema = listQuerySchema.extend({ status: z.enum(APPROVAL_STATUSES).optional() }).strict();
export const effectQuerySchema = listQuerySchema.extend({ status: z.enum(EFFECT_STATUSES).optional() }).strict();
export const reconcileQuerySchema = z.object({ status: z.enum(RECONCILE_STATUSES).optional() }).strict();
export const reconcileResolveSchema = z.object({
  resolution: z.enum(["committed", "absent", "abandoned"]),
  note: z.string().trim().min(1).max(2000)
}).strict();
export const reconcileTaskSchema = z.object({ note: z.string().trim().max(2000).optional() }).strict();

export const seqParam = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const eventQuerySchema = z.object({
  after: seqParam.optional(),
  before: seqParam.optional(),
  taskId: z.string().trim().min(1).max(80).optional(),
  type: z.string().trim().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional()
}).strict();

export const taskEventQuerySchema = eventQuerySchema.omit({ taskId: true });

export const DEFAULT_LIST_LIMIT = 50;
export const DEFAULT_EVENT_LIMIT = 100;

