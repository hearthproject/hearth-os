import { TaskOverviewService } from "./task-overview.ts";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyReply } from "fastify";
import type { EventEnvelope, ExecutorHealth, ExecutorId, ExecutorView, TaskRecord } from "@hearth/core";
import { APPROVAL_MODES, APPROVAL_STATUSES, AUTONOMY_LEVELS, DELEGATION_WORKSPACE_POLICIES, DEVICE_CAPABILITY_KINDS, EFFECT_STATUSES, EXECUTOR_IDS, MCP_TRANSPORTS, MEMORY_CONFIDENCES, MEMORY_KINDS, MEMORY_ORIGINS, MEMORY_RETENTIONS, MEMORY_SENSITIVITIES, MEMORY_TAINT_STATES, MEMORY_TIERS, MEMORY_TRUST_LEVELS, PERMISSION_PROFILE_DEFAULTS, PERMISSION_PROFILES, RECONCILE_STATUSES, RUN_STATUSES, SANDBOX_MODES, SOURCE_KINDS, TRIGGER_KINDS, permissionProfileForTask, resolveTaskPermissions } from "@hearth/core";
import { HearthStore, type PageOptions } from "@hearth/eventlog";
import { installBackgroundTaskRegistry } from "./background-tasks.ts";
import { loadCodexProfile, runCodex } from "@hearth/codex-executor";
import { z } from "zod";
import { ARTIFACT_DIR, ATTACHMENT_DIR, BACKUP_DIR, CODEX_HOME_DIR, CONTEXT_BLOB_DIR, DATA_DIR, DB_PATH, DEVICE_FRAME_DIR, DOSSIER_DIR, DSH_HOME_DIR, EXECUTOR_HOME_DIR, EXECUTOR_SETTINGS_PATH, HANDOFF_DIR, LIBRARY_MODEL_DIR, MASTER_KEY_PATH, MODEL_SETTINGS_PATH, REPO_ROOT, SKILL_DIR, SOURCE_CONTENT_DIR, SUPERVISION_PATH, WEB_DIST, WORKSPACE_DIR, WORKSTYLE_PATH } from "./config.ts";
import { registerChatRoutes } from "./chat-routes.ts";
import { EvidenceStore } from "./evidence/store.ts";
import { PricingRegistry } from "./evidence/pricing.ts";
import { EvidenceService } from "./evidence/service.ts";
import { ReplayService } from "./evidence/replay.ts";
import { registerEvidenceRoutes } from "./evidence/routes.ts";
import { registerEvalApi } from "./evidence/eval-api.ts";
import { BASELINE_VARIANT, variantById } from "./evidence/variant.ts";
import { ReconcileError, ReconcileService } from "./reconcile.ts";
import { ExecutorSettingsStore } from "./executor-settings.ts";
import { clearExecutorHealthCache, executorHealth as readExecutorHealth, executorRuntimeSettings, probeExecutor } from "./executor-runtime.ts";
import { findCodexBinary, installDshTeamRuntime, installExecutorRuntime, type ExecutorInstallProgress } from "./executor-installer.ts";
import { clearTeamCapabilityCache, teamCapabilityFor } from "./team-capability.ts";
import { applyExecutorModelReadiness } from "./executor-readiness.ts";
import { EXECUTORS } from "./executors.ts";
import { ScheduleError, ScheduleService } from "./schedules.ts";
import { chatModelConfigured, viewModelSettings } from "./model-settings.ts";
import { completeChat } from "./model-client.ts";
import { GoalService } from "./goals.ts";
import { PlanService } from "./plans.ts";
import { registerPlanRoutes } from "./plan-routes.ts";
import { registerGoalRoutes } from "./goal-routes.ts";
import { ModelRegistry, ModelRegistryError } from "./model-registry.ts";
import { migrateLegacySettings } from "./settings-migration.ts";
import { ApprovalError, ApprovalManager, type EffectExecutor, type PendingToolApproval, type ToolApprovalDecision } from "./approvals.ts";
import { BackupError, BackupService } from "./backups.ts";
import { DelegationError, DelegationService, type CreateDelegationInput } from "./delegation.ts";
import { executeEffect } from "./effects.ts";
import { HearthScheduler, RecoveryReconcileRequiredError, resolveToolAction } from "./scheduler.ts";
import { runNativeTask, type NativeRunOptions, type NativeRunResult } from "./native-executor.ts";
import { ObservabilityService } from "./observability/tracing.ts";
import { MetricsRegistry } from "./observability/metrics.ts";
import { StructuredLogger } from "./observability/logger.ts";
import { TenantError, TenantRegistry, type TenantScope } from "./tenants/quota.ts";
import { WorkerRegistry } from "./workers/registry.ts";
import { readSystemContext, renderSystemContextMarkdown } from "./system-context-registry.ts";
import type { HostKernel } from "./host-kernel.ts";
import { GitViewError, TaskGitService } from "./task-git.ts";
import { TaskLeaseService } from "./leases.ts";
import { attachVerification, readTaskTurns, rewindTaskTurn, TaskRewindError } from "./task-history.ts";
import { SandboxError, SandboxService } from "./sandbox.ts";
import { SecurityError, SecurityService } from "./security.ts";
import { ContextService } from "./context.ts";
import { ConversationContextService } from "./conversation-context.ts";
import { ContextBroker } from "./context-broker.ts";
import { MentionResolver } from "./mentions.ts";
import { OntologyService } from "./ontology.ts";
import { OntologyWriter } from "./ontology-writer.ts";
import type { ContextIndex } from "./context-index.ts";
import { contextMetrics, contextMetricsPrometheus } from "./context-metrics.ts";
import { HearthService, TaskInputSelectionError, TaskNotFoundError, TaskProposalNotFoundError, type CreateTaskInput } from "./service.ts";
import { HealthService } from "./health.ts";
import { MaintenanceError, MaintenanceService } from "./maintenance.ts";
import { DiagnosticsService } from "./diagnostics.ts";
import { SourceRegistry, SourceRegistryError } from "./sources.ts";
import { OnboardingService } from "./onboarding.ts";
import { ImBridgeError, ImBridgeService } from "./im-bridge.ts";
import { DesktopError, DesktopService } from "./desktop.ts";
import { MemoryError, MemoryService } from "./memory.ts";
import { ProjectError, ProjectService } from "./projects.ts";
import { DossierError, DossierStore } from "./dossier.ts";
import { computeDogfood } from "./dogfood.ts";
import { SupervisionService } from "./supervision.ts";
import { verifyFirstTask } from "./onboarding-verify.ts";
import { WorkstyleError, WorkstyleStore } from "./workstyle.ts";
import { TaskWorktreeService, WorktreeError } from "./worktrees.ts";
import { mergeWorktree, persistReceipt, worktreeDiff } from "./merge/merge.ts";
import { BackgroundToolError, BackgroundToolService } from "./background-tools.ts";
import { WebSearchError, WebSearchService } from "./web-search.ts";
import { isBackgroundToolReadOnly, requiresToolApproval, toolApprovalSummary } from "./tool-policy.ts";
import { createBuiltinTools } from "@hearth/agent-runtime";
import { SecretBox } from "./secrets.ts";
import { LibraryService } from "./library/service.ts";
import { registerLibraryRoutes } from "./library/routes.ts";
import { registerApprovalGrantRoutes } from "./approval-grant-routes.ts";
import { SkillService } from "./skills/service.ts";
import { registerSkillRoutes } from "./skills/routes.ts";
import { LocalEmbeddingProvider, type EmbeddingProvider } from "./library/embedding.ts";
import { createModelSummaryGenerator, type LibrarySummaryGenerator } from "./library/summary.ts";
import { libraryMcpLaunch } from "./library/mcp-runtime.ts";
import { McpServerError, McpServerService } from "./mcp-servers.ts";
import { McpRegistryClient, McpRegistryError } from "./mcp-registry.ts";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function awaitToolDecision(
  pending: PendingToolApproval,
  signal: AbortSignal,
  approvals: ApprovalManager,
  toolName: string
): Promise<ToolApprovalDecision> {
  if (signal.aborted) {
    approvals.cancelToolApproval(pending.approval.id, "任务已取消");
    return Promise.resolve({ allowed: false, reason: "任务已取消" });
  }
  return new Promise<ToolApprovalDecision>((resolve) => {
    let settled = false;
    const finish = (decision: ToolApprovalDecision): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(decision);
    };
    const onAbort = (): void => {
      approvals.cancelToolApproval(pending.approval.id, "任务已取消");
      finish({ allowed: false, reason: "任务已取消" });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void pending.decision.then((decision) => finish({
      ...decision,
      reason: decision.reason || `后台工具 ${toolName} 审批结束`
    })).catch((error: unknown) => finish({
      allowed: false,
      reason: error instanceof Error ? error.message : String(error)
    }));
  });
}

const createTaskSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  goal: z.string().trim().min(1).max(4000).optional(),
  textInput: z.string().max(100_000).optional(),
  sourceItemIds: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  executorId: z.enum(EXECUTOR_IDS).optional(),
  taskKind: z.enum(["delivery", "workspace", "general"]).optional(),
  expectedOutputs: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  projectId: z.string().trim().min(1).max(120).optional(),
  mcpServerIds: z.array(z.string().trim().min(1).max(120)).max(8).optional(),
  harnessVariantId: z.string().trim().min(1).max(80).optional(),
  permissions: z.object({
    readRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
    writeRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
    networkHosts: z.array(z.string().trim().min(1).max(255)).max(20),
    networkMode: z.enum(["deny", "allowlist", "open"]).optional(),
    tools: z.array(z.string().trim().min(1).max(80)).max(40),
    sandboxMode: z.enum(SANDBOX_MODES).optional(),
    profile: z.enum(PERMISSION_PROFILES).optional(),
    fullAccess: z.boolean().optional(),
    approvalMode: z.enum(APPROVAL_MODES).optional()
  }).optional()
}).strict();

const createProjectSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  path: z.string().trim().min(1).max(2000),
  defaultBranch: z.string().trim().min(1).max(255).optional()
}).strict();

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  defaultBranch: z.string().trim().min(1).max(255).optional()
}).strict();

const mcpEnvSchema = z.record(z.string(), z.string().max(4_000));
const mcpHeadersSchema = z.record(z.string(), z.string().max(8_000));
const createMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  transport: z.enum(MCP_TRANSPORTS).optional(),
  command: z.string().trim().max(1_000).optional(),
  args: z.array(z.string().max(4_000)).max(64).optional(),
  url: z.string().trim().max(2_048).nullable().optional(),
  env: mcpEnvSchema.optional(),
  headers: mcpHeadersSchema.optional(),
  enabled: z.boolean().optional()
}).strict();
const updateMcpServerSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  transport: z.enum(MCP_TRANSPORTS).optional(),
  command: z.string().trim().max(1_000).optional(),
  args: z.array(z.string().max(4_000)).max(64).optional(),
  url: z.string().trim().max(2_048).nullable().optional(),
  env: mcpEnvSchema.optional(),
  headers: mcpHeadersSchema.optional(),
  enabled: z.boolean().optional()
}).strict();
const mcpRegistryQuerySchema = z.object({
  q: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(30).default(20)
}).strict();
const installRegistryMcpSchema = z.object({
  serverName: z.string().trim().min(1).max(200),
  env: mcpEnvSchema.optional(),
  headers: mcpHeadersSchema.optional(),
  enabled: z.boolean().optional()
}).strict();
const callMcpToolSchema = z.object({
  arguments: z.record(z.string(), z.unknown()).optional()
}).strict();

const confirmTaskProposalSchema = z.object({
  projectId: z.string().trim().min(1).max(120).optional()
}).strict();


const retryTaskSchema = z.object({
  message: z.string().trim().max(20_000).optional()
}).strict();

const resumeTaskSchema = z.object({
  resume: z.object({
    taskId: z.string().trim().min(1).max(100),
    runId: z.string().trim().min(1).max(100),
    checkpointSeq: z.number().int().min(1),
    checkpointKind: z.string().trim().min(1).max(40)
  }).strict(),
  acknowledge: z.boolean().optional(),
  note: z.string().trim().max(2000).optional()
}).strict();

const taskFollowUpSchema = z.object({
  content: z.string().trim().min(1).max(20_000),
  mode: z.enum(["queue", "steer"]).default("queue")
}).strict();

const taskFollowUpPatchSchema = z.object({
  content: z.string().trim().min(1).max(20_000)
}).strict();

const taskConfirmWaitingSchema = z.object({
  note: z.string().trim().max(20_000).optional()
}).strict();

const taskTodosSchema = z.object({
  todos: z.array(z.object({
    id: z.string().min(1).max(120),
    content: z.string().trim().min(1).max(2_000),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"])
  })).min(1).max(30)
}).strict();

const rewindTaskSchema = z.object({
  runId: z.string().trim().min(1).max(120),
  turn: z.number().int().min(1).max(10_000),
  force: z.boolean().optional()
}).strict();

const contextQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  before: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional()
}).strict();

const confirmHandoffSchema = z.object({
  executorId: z.enum(EXECUTOR_IDS)
}).strict();

const delegationPermissionsSchema = z.object({
  readRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
  writeRoots: z.array(z.string().trim().min(1).max(1000)).max(20),
  networkHosts: z.array(z.string().trim().min(1).max(255)).max(20),
  networkMode: z.enum(["deny", "allowlist", "open"]).optional(),
  tools: z.array(z.string().trim().min(1).max(80)).max(40),
  sandboxMode: z.enum(SANDBOX_MODES).optional(),
  profile: z.enum(PERMISSION_PROFILES).optional(),
  fullAccess: z.boolean().optional(),
  approvalMode: z.enum(APPROVAL_MODES).optional()
}).strict();

const elevateTaskSchema = z.object({
  profile: z.enum(["workspace", "trusted", "danger"]),
  confirmation: z.string().trim().min(1).max(120),
  reason: z.string().trim().max(500).optional(),
  acknowledgeDanger: z.boolean().optional(),
  networkHosts: z.array(z.string().trim().min(1).max(255)).max(20).optional()
}).strict();

const createDelegationSchema = z.object({
  goalSlice: z.string().trim().min(1).max(4000),
  targetExecutor: z.enum(EXECUTOR_IDS),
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

const verifyDelegationSchema = z.object({
  verdict: z.enum(["accepted", "rejected"]),
  summary: z.string().trim().min(1).max(4000),
  evidenceRefs: z.array(z.string().trim().min(1).max(1000)).min(1).max(50),
  checkedAt: z.string().datetime().optional()
}).strict();

const cancelDelegationSchema = z.object({
  reason: z.string().trim().min(1).max(1000).default("用户取消")
}).strict();

const contextSettingsPatchSchema = z.object({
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

const modelProtocolEnum = z.enum(["openai-chat", "openai-responses", "anthropic-messages", "gemini"]);

const createModelProfileSchema = z.object({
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

const updateModelProfileSchema = z.object({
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

const chatProfileSchema = z.object({
  profileId: z.string().trim().min(1).max(100).nullable()
}).strict();

const executorModelBindingSchema = z.object({
  profileId: z.string().trim().min(1).max(100).nullable().optional(),
  protocolOverride: modelProtocolEnum.nullable().optional(),
  modelOverride: z.string().trim().max(200).nullable().optional()
}).strict();

const memorySourceSchema = z.object({
  type: z.enum(["user", "task", "source", "method", "system"]),
  id: z.string().trim().max(100).nullable(),
  label: z.string().trim().min(1).max(200),
  excerpt: z.string().max(2000).nullable()
}).strict();

const createMemorySchema = z.object({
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

const correctMemorySchema = z.object({
  content: z.string().trim().min(1).max(8000).optional(),
  scope: z.string().trim().min(1).max(120).optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  confidence: z.enum(MEMORY_CONFIDENCES).optional(),
  sensitivity: z.enum(MEMORY_SENSITIVITIES).optional(),
  allowRecall: z.boolean().optional(),
  validUntil: z.string().datetime().nullable().optional(),
  reason: z.string().trim().min(1).max(500)
}).strict();

const memorySettingsSchema = z.object({
  autoCapture: z.enum(["off", "experience"]).optional(),
  maxItems: z.number().int().min(1).max(50).optional(),
  maxChars: z.number().int().min(200).max(100000).optional(),
  allowSensitive: z.boolean().optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

const memorySensitiveSchema = z.object({
  sensitivity: z.enum(MEMORY_SENSITIVITIES),
  allowRecall: z.boolean().optional()
}).strict();

const memoryRecallSchema = z.object({
  taskId: z.string().trim().min(1).max(100),
  runId: z.string().trim().max(100).optional(),
  text: z.string().max(20000).optional(),
  scope: z.string().trim().min(1).max(120).optional(),
  scopes: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
  maxItems: z.number().int().min(1).max(50).optional(),
  maxChars: z.number().int().min(200).max(100000).optional()
}).strict();

const memoryCaptureSchema = z.object({ taskId: z.string().trim().min(1).max(100) }).strict();

const memoryConsolidationSchema = z.object({
  scope: z.string().trim().min(1).max(120).optional(),
  apply: z.boolean().optional(),
  minClusterSize: z.number().int().min(2).max(20).optional(),
  maxGroups: z.number().int().min(1).max(50).optional()
}).strict();

const memoryForgetSourceSchema = z.object({
  sourceId: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(500).optional(),
  dryRun: z.boolean().optional()
}).strict();

const memoryConflictResolveSchema = z.object({
  resolution: z.enum(["keep_left", "keep_right", "merged"]),
  note: z.string().max(1000).optional(),
  content: z.string().trim().min(1).max(8000).optional()
}).strict();

const taskOrganizationSchema = z.object({
  pinned: z.boolean().optional(),
  archived: z.boolean().optional()
}).strict();

const deleteTaskSchema = z.object({
  cancelRunning: z.boolean().optional()
}).strict();

const trashQuerySchema = z.object({
  kind: z.enum(["all", "conversation", "task"]).optional(),
  olderThanDays: z.coerce.number().int().refine((value) => [7, 15, 30].includes(value), {
    message: "olderThanDays 只能是 7、15 或 30"
  }).optional()
}).strict();

const trashSelectionSchema = z.object({
  items: z.array(z.object({
    kind: z.enum(["conversation", "task"]),
    id: z.string().trim().min(1).max(120)
  }).strict()).min(1).max(200)
}).strict();

const killSwitchSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().max(500).optional()
}).strict();

const optionalExecutorText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().min(1).max(max).optional()
  );

const executorSettingsSchema = z.object({
  defaultApprovalMode: z.enum(["necessary", "workspace", "full"]).optional(),
  preferredExecutorId: z.enum(EXECUTOR_IDS).nullable().optional(),
  followUpMode: z.enum(["queue", "steer"]).optional(),
  reasoningEffort: z.enum(["off", "minimal", "low", "medium", "high", "max"]).optional(),
  executors: z.partialRecord(z.enum(EXECUTOR_IDS), z.object({
    command: optionalExecutorText(1000),
    executablePath: optionalExecutorText(2000),
    installMode: z.enum(["managed", "existing", "detected"]).optional(),
    authMode: z.enum(["local", "pat", "env"]).optional(),
    version: z.string().max(200).nullable().optional()
  }).strict()).optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
  cron: z.string().trim().min(1).max(200),
  timezone: z.string().trim().min(1).max(80).optional(),
  executorId: z.enum(EXECUTOR_IDS).optional(),
  approvalMode: z.enum(["necessary", "workspace", "full"]).optional(),
  taskKind: z.enum(["delivery", "workspace", "general"]).optional(),
  enabled: z.boolean().optional(),
  catchUpPolicy: z.enum(["skip", "run_once", "run_all_bounded"]).optional(),
  catchUpMaxRuns: z.number().int().min(1).max(20).optional(),
  priority: z.number().int().min(0).max(100).optional(),
  deleteAfterRun: z.boolean().optional()
}).strict();

const schedulePatchSchema = scheduleSchema.partial().strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

const createBackupSchema = z.object({
  passphrase: z.string().min(12).max(500)
}).strict();

const restoreBackupSchema = z.object({
  passphrase: z.string().min(12).max(500),
  envelope: z.string().min(1)
}).strict();

const restoreStoredBackupSchema = z.object({
  passphrase: z.string().min(12).max(500)
}).strict();

const onboardingCompleteSchema = z.object({
  skipped: z.boolean().optional()
}).strict();

const imWechatSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  token: z.string().max(500).optional(),
  baseUrl: z.string().trim().max(200).optional(),
  conversationId: z.string().trim().min(1).max(80).nullable().optional(),
  projectId: z.string().trim().min(1).max(80).nullable().optional()
}).strict().refine((value) => Object.keys(value).length > 0, { message: "至少需要修改一个设置" });

const suggestionActionSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  goal: z.string().trim().min(1).max(4000).optional(),
  textInput: z.string().max(100_000).optional()
}).strict();

const suggestionSnoozeSchema = z.object({
  minutes: z.number().int().min(5).max(10080).optional()
}).strict();

const decideApprovalSchema = z.object({
  decision: z.enum(["approve", "reject", "approve_always"]),
  parameterHash: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();

const browserTakeoverSchema = z.object({
  kind: z.enum(["login", "captcha", "payment_confirmation", "complex_interaction", "other"]).optional(),
  reason: z.string().trim().min(1).max(2_000).optional()
}).strict();

const browserConnectSchema = z.object({
  token: z.string().trim().max(20_000).optional(),
  profileDirName: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9 _.-]+$/).optional()
}).strict();

const createSourceSchema = z.object({
  kind: z.enum(SOURCE_KINDS),
  displayName: z.string().trim().min(1).max(120).optional(),
  rootPath: z.string().trim().min(1).max(4096).optional(),
  allowedHosts: z.array(z.string().trim().min(1).max(253)).max(50).optional(),
  account: z.string().trim().min(1).max(200).optional()
}).strict();

const readSourceSchema = z.object({
  url: z.string().trim().min(1).max(2_048).optional()
}).strict();


const pairingStartSchema = z.object({
  name: z.string().trim().min(1).max(120),
  version: z.string().trim().min(1).max(40),
  deviceToken: z.string().min(32).max(256),
  apps: z.array(z.string().trim().min(1).max(120)).min(1).max(30),
  capabilities: z.array(z.enum(DEVICE_CAPABILITY_KINDS)).min(1).max(DEVICE_CAPABILITY_KINDS.length)
}).strict();

const capabilityApprovalSchema = z.object({
  apps: z.array(z.string().trim().min(1).max(120)).min(1).max(30)
}).strict();

const createDesktopSessionSchema = z.object({
  deviceId: z.string().trim().min(1).max(80),
  targetApp: z.string().trim().min(1).max(120).optional()
}).strict();

const desktopObservationRequestSchema = z.object({
  targetApp: z.string().trim().min(1).max(120).optional()
}).strict();

const desktopActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), frameId: z.string().trim().min(1).max(80), x: z.number(), y: z.number() }).strict(),
  z.object({ kind: z.literal("type"), frameId: z.string().trim().min(1).max(80), text: z.string().min(1).max(1000) }).strict(),
  z.object({ kind: z.literal("press"), frameId: z.string().trim().min(1).max(80), keys: z.string().min(1).max(40) }).strict(),
  z.object({ kind: z.literal("focus"), frameId: z.string().trim().min(1).max(80), app: z.string().trim().min(1).max(120), windowTitle: z.string().trim().max(200).optional() }).strict(),
  z.object({ kind: z.literal("uia.invoke"), frameId: z.string().trim().min(1).max(80), elementName: z.string().trim().min(1).max(200), controlType: z.string().trim().max(40).optional() }).strict(),
  z.object({ kind: z.literal("uia.setvalue"), frameId: z.string().trim().min(1).max(80), elementName: z.string().trim().min(1).max(200), value: z.string().max(500), controlType: z.string().trim().max(40).optional() }).strict()
]);

const commandResultSchema = z.object({
  status: z.enum(["succeeded", "failed"]),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.string().max(1000).optional()
}).strict();

const observationSchema = z.object({
  sessionId: z.string().trim().min(1).max(80),
  commandId: z.string().trim().min(1).max(80).optional(),
  jpegBase64: z.string().min(1).max(5_500_000),
  width: z.number().int().min(1).max(10_000),
  height: z.number().int().min(1).max(10_000),
  activeApp: z.string().trim().min(1).max(120),
  windowTitle: z.string().trim().max(300),
  targetApp: z.string().trim().min(1).max(120).optional()
}).strict();

const sourceItemQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional()
}).strict();

const listQuerySchema = z.object({
  taskId: z.string().trim().min(1).max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  brief: z.enum(["0", "1"]).optional()
}).strict();

const runQuerySchema = listQuerySchema.extend({ status: z.enum(RUN_STATUSES).optional() }).strict();
const approvalQuerySchema = listQuerySchema.extend({ status: z.enum(APPROVAL_STATUSES).optional() }).strict();
const effectQuerySchema = listQuerySchema.extend({ status: z.enum(EFFECT_STATUSES).optional() }).strict();
const reconcileQuerySchema = z.object({ status: z.enum(RECONCILE_STATUSES).optional() }).strict();
const reconcileResolveSchema = z.object({
  resolution: z.enum(["committed", "absent", "abandoned"]),
  note: z.string().trim().min(1).max(2000)
}).strict();
const reconcileTaskSchema = z.object({ note: z.string().trim().max(2000).optional() }).strict();

const seqParam = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const eventQuerySchema = z.object({
  after: seqParam.optional(),
  before: seqParam.optional(),
  taskId: z.string().trim().min(1).max(80).optional(),
  type: z.string().trim().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional()
}).strict();

const taskEventQuerySchema = eventQuerySchema.omit({ taskId: true });

const DEFAULT_LIST_LIMIT = 50;
const DEFAULT_EVENT_LIMIT = 100;

export interface BuildServerOptions {
  store?: HearthStore;
  hostKernel?: HostKernel;
  logger?: boolean;
  serveWeb?: boolean;
  startScheduler?: boolean;
  startMaintenance?: boolean;
  effectExecutor?: EffectExecutor;
  sourceContentRoot?: string;
  deviceFrameRoot?: string;
  backupRoot?: string;
  masterKeyPath?: string;
  dataDir?: string;
  dbPath?: string;
  secretBox?: SecretBox;
  modelSettingsPath?: string;  attachmentRoot?: string;
  executorSettingsPath?: string;
  contextBlobRoot?: string;
  contextIndex?: ContextIndex;
  libraryEmbeddingProvider?: EmbeddingProvider | null;
  librarySummaryGenerator?: LibrarySummaryGenerator | null;
  handoffRoot?: string;
  skillRoot?: string;
  nativeRunner?: (options: NativeRunOptions) => Promise<NativeRunResult>;
  observability?: ObservabilityService;
  metricsRegistry?: MetricsRegistry;
  tenantRegistry?: TenantRegistry;
  workerRegistry?: WorkerRegistry;
}

function taskSecurityView(task: TaskRecord, events: EventEnvelope[]) {
  const profile = permissionProfileForTask(task.permissions);
  const permissions = task.permissions ?? resolveTaskPermissions({ defaultRoot: null, networkHosts: task.networkHosts });
  const defaults = PERMISSION_PROFILE_DEFAULTS[profile];
  const effectiveNetwork = permissions.networkMode === "allowlist" && permissions.networkHosts.length === 0
    ? "deny"
    : permissions.networkMode ?? defaults.networkMode;
  const rank = PERMISSION_PROFILES.indexOf(profile);
  const audit = events
    .filter((event) => event.type.startsWith("sandbox.") || event.type === "task.permissions.elevated")
    .map((event) => ({ seq: event.seq, type: event.type, payload: event.payload, createdAt: event.createdAt }));
  return {
    taskId: task.id,
    status: task.status,
    profile: {
      id: profile,
      description: defaults.description,
      rank,
      approvalMode: permissions.approvalMode ?? defaults.approvalMode,
      sandboxMode: permissions.sandboxMode ?? defaults.sandboxMode,
      networkMode: effectiveNetwork,
      networkHosts: [...permissions.networkHosts],
      fullAccess: permissions.fullAccess === true
    },
    capabilities: {
      canWriteWorkspace: (permissions.sandboxMode ?? defaults.sandboxMode) !== "read-only",
      shell: permissions.tools.length === 0
        ? task.taskKind === "workspace"
        : permissions.tools.includes("shell"),
      network: effectiveNetwork,
      requiresApprovalForSideEffects: (permissions.approvalMode ?? defaults.approvalMode) !== "full"
    },
    elevation: {
      allowed: task.status !== "running" && rank < PERMISSION_PROFILES.length - 1,
      blockedReason: task.status === "running" ? "任务运行中不能修改权限" : null,
      candidates: PERMISSION_PROFILES.filter((candidate) => PERMISSION_PROFILES.indexOf(candidate) > rank)
    },
    audit
  };
}

export async function buildServer(options: BuildServerOptions = {}) {
  const ownsStore = !options.store;
  const store = options.store ?? new HearthStore(DB_PATH);
  const backgroundTasks = installBackgroundTaskRegistry(store);
  backgroundTasks.recoverLost();
  const serverStartedAt = new Date().toISOString();
  const service = new HearthService(store);
  const observability = options.observability ?? new ObservabilityService();
  const metrics = options.metricsRegistry ?? new MetricsRegistry();
  const tenants = options.tenantRegistry ?? new TenantRegistry();
  const workers = options.workerRegistry ?? new WorkerRegistry();
  const logger = new StructuredLogger({ traceId: () => observability.currentTraceId() });
  const nativeRun = options.nativeRunner ?? runNativeTask;
  const worktrees = new TaskWorktreeService(store, { workspaceRoot: WORKSPACE_DIR });
  const taskGit = new TaskGitService({
    workspaceRoot: WORKSPACE_DIR,
    worktreeFor: (taskId) => store.getTaskWorktree(taskId)
  });
  const context = new ContextService(service, options.contextBlobRoot ?? CONTEXT_BLOB_DIR);
  if (options.contextIndex) context.setIndex(options.contextIndex);
  const ontology = new OntologyService(service);
  const mentions = new MentionResolver(service, ontology);
  const contextBroker = new ContextBroker(service, context, ontology);
  const ontologyWriter = new OntologyWriter(service, ontology);
  service.setContextSink((message) => {
    if (context.settings().mode !== "off") context.recordChatMessage(message);
  });

  const secretBox = options.secretBox ?? SecretBox.fromKeyFile(options.masterKeyPath ?? MASTER_KEY_PATH);
  const sources = new SourceRegistry(service, {
    contentRoot: options.sourceContentRoot ?? SOURCE_CONTENT_DIR,
    onItemReady: (item) => {
      ontologyWriter.captureSourceItem(item);
    }
  });
  const effectExecutor = options.effectExecutor ?? ((effect) => executeEffect(effect, {
    getArtifact: (id) => store.getArtifact(id)
  }));
  const memory = new MemoryService(service);
  const library = new LibraryService(store, {
    memory,
    handoffRoot: options.handoffRoot ?? HANDOFF_DIR,
    ...(options.libraryEmbeddingProvider === null
      ? {}
      : { embeddingProvider: options.libraryEmbeddingProvider ?? new LocalEmbeddingProvider({ cacheDir: LIBRARY_MODEL_DIR }) })
  });
  const mcpRegistry = new McpRegistryClient();
  const mcpServers = new McpServerService({ store, secretBox, registry: mcpRegistry, library });
  const skills = new SkillService({ store, root: options.skillRoot ?? SKILL_DIR, library });
  const libraryMcp = libraryMcpLaunch();
  service.bus.subscribe((event) => {
    if (
      event.type.startsWith("memory.")
      || event.type.startsWith("task.")
      || event.type === "source.item.updated"
      || event.type === "artifact.published"
      || event.type.startsWith("skill.")
    ) {
      library.markDirty();
    }
  });
  const projects = new ProjectService(store);
  const dossiers = new DossierStore(DOSSIER_DIR);
  const workstyle = new WorkstyleStore(WORKSTYLE_PATH);
  const supervision = new SupervisionService(SUPERVISION_PATH);
  const security = new SecurityService(service);
  const leases = new TaskLeaseService(service);
  const sandbox = new SandboxService();
  const delegations = new DelegationService({ service, sandbox });
  const backups = new BackupService({
    service,
    backupRoot: options.backupRoot ?? BACKUP_DIR,
    masterKeyPath: options.masterKeyPath ?? MASTER_KEY_PATH
  });
  const reconcile = new ReconcileService(service);
  const approvals = new ApprovalManager(service, effectExecutor, {
    guard: (taskId) => {
      security.assertActionsAllowed();
      leases.assertOwnedIfLeased(taskId);
      delegations.assertEffectAllowed(taskId);
    },
    onUncertain: (effect, reason) => {
      reconcile.enqueue(effect, reason);
    },
    onDecided: (approval) => ontologyWriter.captureApprovalDecision(approval)
  });
  approvals.recoverInterruptedEffects();
  reconcile.scanUncertain();
  const backgroundTools = new BackgroundToolService(service, {
    runner: async (job, signal) => {
      const task = service.requireTask(job.taskId);
      const tool = createBuiltinTools().find((candidate) => candidate.definition.name === job.toolName);
      if (!tool) throw new Error(`后台工具不支持：${job.toolName}`);
      const permissions = task.permissions ?? {
        readRoots: [task.outputDir],
        writeRoots: [],
        networkHosts: task.networkHosts,
        tools: ["read_file", "list_files", "search_text"]
      };
      if (!permissions.tools.includes(job.toolName)) throw new Error(`任务未授权工具：${job.toolName}`);
      const result = await tool.execute(job.args, {
        workspaceRoot: task.outputDir, outDir: task.outputDir, permissions, signal
      });
      return { output: result.content, exitCode: result.isError ? 1 : 0 };
    },
    authorize: async ({ job, signal }) => {
      if (isBackgroundToolReadOnly(job.toolName) && !requiresToolApproval(job.toolName)) return;
      const task = service.requireTask(job.taskId);
      if (!job.runId) {
        throw new BackgroundToolError("BACKGROUND_TOOL_RUN_REQUIRED", "后台敏感工具必须绑定运行中的 run", 409);
      }
      const run = store.getRun(job.runId);
      if (!run || run.taskId !== task.id || run.status !== "running") {
        throw new BackgroundToolError("BACKGROUND_TOOL_RUN_NOT_ACTIVE", "后台敏感工具只能由当前运行中的任务发起", 409);
      }
      const summary = toolApprovalSummary(job.toolName, job.args);
      let action;
      try {
        action = resolveToolAction({
          toolName: job.toolName,
          argumentsValue: job.args,
          summary,
          workspaceRoot: task.outputDir,
          permissionMode: service.permissionModeForTask(task),
          context: "interactive"
        });
      } catch (error) {
        throw new BackgroundToolError(
          "BACKGROUND_TOOL_ACTION_UNRESOLVED",
          `后台敏感工具无法绑定为可审批动作：${error instanceof Error ? error.message : String(error)}`,
          403
        );
      }
      if (!action) {
        throw new BackgroundToolError("BACKGROUND_TOOL_ACTION_UNRESOLVED", `后台敏感工具 ${job.toolName} 无法解析为可绑定动作`, 403);
      }
      const pending = await approvals.requestTool({
        taskId: task.id,
        runId: run.id,
        toolName: job.toolName,
        summary,
        target: { tool: job.toolName, arguments: job.args },
        preview: { arguments: job.args },
        action
      });
      const decision = await awaitToolDecision(pending, signal, approvals, job.toolName);
      if (!decision.allowed) {
        throw new BackgroundToolError("BACKGROUND_TOOL_APPROVAL_DENIED", decision.reason, 403);
      }
    }
  });
  const desktop = new DesktopService(service, options.deviceFrameRoot ?? DEVICE_FRAME_DIR, security);
  const modelSettingsPath = options.modelSettingsPath ?? MODEL_SETTINGS_PATH;
  const executorSettingsPath = options.executorSettingsPath ?? EXECUTOR_SETTINGS_PATH;
  const executorSettingsStore = new ExecutorSettingsStore(store, executorSettingsPath);
  const modelRegistry = new ModelRegistry({
    store,
    secretBox,
    codexHome: CODEX_HOME_DIR
  });
  const webSearch = new WebSearchService({ store, secretBox });
  const settingsMigrations = migrateLegacySettings({
    store,
    registry: modelRegistry,
    executorSettings: executorSettingsStore,
    modelSettingsPath,
    executorSettingsPath,
    backupRoot: options.backupRoot ?? BACKUP_DIR
  });
  const modelSettingsForExecutor = (executorId: ExecutorId) => {
    const settings = modelRegistry.settingsForExecutorOrChat(executorId);
    if (!settings) return null;
    return { ...settings, reasoningEffort: executorSettingsStore.load().reasoningEffort ?? "max" as const };
  };
  const selectedExecutorId = (): ExecutorId => executorSettingsStore.load().preferredExecutorId ?? "native";
  const selectedExecutorModel = () => modelSettingsForExecutor(selectedExecutorId());
  skills.setDescriptionTranslator(async (description) => {
    const settings = modelSettingsForExecutor("native");
    if (!settings || !chatModelConfigured(settings)) return null;
    const response = await completeChat(settings, [
      {
        role: "system",
        content: "你是技术文档译者。把技能描述翻译成简体中文，只输出译文，不要解释、不要加引号。保留产品名、库名、命令和英文缩写。不要进行额外推理。"
      },
      { role: "user", content: description }
    ], { temperature: 0, maxTokens: 600, reasoningEffort: "minimal", timeoutMs: 30_000 });
    const text = response.content.trim().replace(/^["“]|["”]$/g, "").trim();
    return /[\u3400-\u9fff]/.test(text) ? text : null;
  });
  void skills.backfillChineseDescriptions();
  const conversationContext = new ConversationContextService({
    service,
    context,
    modelSettings: () => modelSettingsForExecutor("native"),
    modelSettingsForExecutor
  });
  if (options.librarySummaryGenerator !== null) {
    library.setSummaryGenerator(
      options.librarySummaryGenerator ?? createModelSummaryGenerator(() => modelSettingsForExecutor("native"))
    );
  }
  const codexProfile = () => {
    const binding = modelRegistry.bindingViews().find((item) => item.executorId === "codex");
    if (binding?.profileId && !binding.available) {
      return {
        ...loadCodexProfile(),
        canRun: false,
        issues: [`Codex 的 Hearth 模型绑定不可用：${binding.issue ?? "请重新选择模型档案"}`]
      };
    }
    return modelRegistry.codexProfile() ?? loadCodexProfile();
  };
  const codexEnv = () => modelRegistry.codexEnv();
  const attachmentRoot = options.attachmentRoot ?? ATTACHMENT_DIR;
  const im = new ImBridgeService({
    store,
    secretBox,
    baseUrl: () => "",
    attachmentRoot
  });
  const executorHealth = (executorId: ExecutorId): ExecutorHealth => {
    const health = readExecutorHealth(executorId, executorSettingsStore.load(), executorSettingsPath);
    const binding = modelRegistry.bindingViews().find((item) => item.executorId === executorId);
    return applyExecutorModelReadiness(
      executorId,
      health,
      modelRegistry.settingsForExecutorOrChat(executorId),
      binding?.profileId
        ? { explicit: true, available: binding.available, issue: binding.issue }
        : null,
      executorId === "codex" ? codexProfile() : null
    );
  };
  // DeepSeek Harness 必须以一次真实请求通过才算可用；一键绑定后立即验证，
  // 避免出现“已绑定但执行器不可用”的半成品状态。
  const verifyModelBinding = async (executorId: ExecutorId) => {
    if (executorId !== "deepseek-harness") return null;
    const settings = executorSettingsStore.load();
    const binding = modelRegistry.bindingViews().find((item) => item.executorId === executorId);
    return await probeExecutor(executorId, settings, executorSettingsPath, 60_000, {
      modelSettings: modelRegistry.settingsForExecutorOrChat(executorId),
      binding: binding?.profileId ? { explicit: true, available: binding.available, issue: binding.issue } : null
    });
  };
  // 已绑定但尚未验证的 DeepSeek Harness 在启动后自动跑一次真实测试，修复历史“绑定成功但仍不可用”的状态。
  const harnessBinding = modelRegistry.bindingViews().find((item) => item.executorId === "deepseek-harness");
  if (harnessBinding?.profileId && harnessBinding.available && executorHealth("deepseek-harness").state === "unverified") {
    void verifyModelBinding("deepseek-harness").catch(() => undefined);
  }
  const onboarding = new OnboardingService({
    store,
    isExecutorModelConfigured: () => {
      const settings = selectedExecutorModel();
      return Boolean(settings && chatModelConfigured(settings));
    },
    readyExecutorIds: () => EXECUTORS.map((executor) => executor.id).filter((id) => executorHealth(id).canRun),
    memoryAutoCapture: () => memory.settings().autoCapture
  });
  const goals = new GoalService({
    service,
    executorHealth,
    review: async (prompt) => {
      const settings = modelSettingsForExecutor("native");
      if (!settings || !chatModelConfigured(settings)) return null;
      const response = await completeChat(settings, [{ role: "user", content: prompt }], {
        temperature: 0,
        maxTokens: 1_200,
        timeoutMs: 120_000
      });
      return response.content;
    }
  });
  const plans = new PlanService({
    service,
    planRoot: join(options.dataDir ?? DATA_DIR, "plans")
  });
  const evidenceDataDir = options.dataDir ?? DATA_DIR;
  const evidenceStore = new EvidenceStore(join(evidenceDataDir, "evidence.sqlite"));
  const pricing = new PricingRegistry({
    dataDir: evidenceDataDir,
    envPath: process.env.HEARTH_PRICING_FILE ?? null
  });
  const evalRepoPath = process.env.HEARTH_EVAL_REPO
    ?? (existsSync(join(REPO_ROOT, "..", "hearth-eval")) ? join(REPO_ROOT, "..", "hearth-eval") : null);
  const evidence = new EvidenceService({
    store: evidenceStore,
    service,
    pricing,
    dataDir: evidenceDataDir,
    repoPaths: [REPO_ROOT],
    evalRepoPath,
    variant: variantById(process.env.HEARTH_HARNESS_VARIANT ?? BASELINE_VARIANT.id),
    modelForExecutor: (executorId) => modelSettingsForExecutor((executorId ?? "native") as "native" | "codex" | "deepseek-harness")
  });
  const replayService = new ReplayService(service, evidenceStore, {
    dataDir: evidenceDataDir,
    workspaceRoot: WORKSPACE_DIR,
    settingsForNative: () => modelSettingsForExecutor("native")
  });
  const scheduler = options.startScheduler
    ? new HearthScheduler({
        service,
        tenants,
        ...(options.hostKernel ? { host: options.hostKernel } : {}),
        approvals,
        goals,
        plans,
        context,
        conversationContext,
        contextBroker,
        leases,
        delegations,
        backgroundTools,
        webSearch,
        mcpServers,
        worktrees,
        library,
        libraryMcp,
        skills,
        attachmentRoot,
        evidence,
        executorSettingsPath,
        executorSettingsProvider: () => executorSettingsStore.load(),
        executorHealth,
        modelSettingsPath,
        modelSettingsForExecutor,
        deferStartup: true,
        nativeRunner: (runOptions) => observability.withSpan(
          "task",
          { "hearth.task_id": runOptions.task.id },
          async (taskSpan) => observability.withSpan(
            "run",
            { "hearth.run_id": runOptions.runId ?? "unknown", "hearth.task_id": runOptions.task.id },
            async (runSpan) => {
              let turnSpan: ReturnType<ObservabilityService["startSpan"]> | null = null;
              try {
                const result = await nativeRun({
                  ...runOptions,
                  onContextEvent: (event) => {
                    if (event.type === "turn.started") {
                      if (turnSpan) observability.endSpan(turnSpan);
                      turnSpan = observability.startSpan("turn", { "hearth.turn": event.turn }, runSpan);
                    } else if (event.type === "model.timing") {
                      const span = observability.startSpan(
                        "model",
                        { "hearth.turn": event.turn, "hearth.duration_ms": event.durationMs, "hearth.tool_calls": event.toolCalls },
                        turnSpan ?? runSpan
                      );
                      observability.endSpan(span);
                      metrics.record("hearth_model_duration_ms", event.durationMs);
                    } else if (event.type === "tool.finished") {
                      const span = observability.startSpan(
                        "tool",
                        { "hearth.tool": event.call.name, "hearth.turn": event.turn, "hearth.duration_ms": event.durationMs },
                        turnSpan ?? runSpan
                      );
                      observability.endSpan(span, event.result.isError ? new Error("tool failed") : undefined);
                      metrics.record("hearth_tool_duration_ms", event.durationMs, { tool: event.call.name });
                    }
                    runOptions.onContextEvent?.(event);
                  }
                });
                const usage = result.usage;
                const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
                if (tokens > 0) metrics.record("hearth_model_tokens", tokens);
                return result;
              } finally {
                if (turnSpan) observability.endSpan(turnSpan);
                metrics.record("hearth_queue_duration_ms", 0);
                taskSpan.setAttribute("hearth.task_status", "completed");
              }
            }
          )
        ),
        codexRunner: (runOptions) => {
          const settings = executorSettingsStore.load();
          const codexPath = findCodexBinary(executorSettingsPath, executorRuntimeSettings(settings, "codex").executablePath);
          return runCodex({
            ...runOptions,
            profile: codexProfile(),
            env: codexEnv(),
            ...(codexPath ? { codexPathOverride: codexPath } : {})
          });
        },
        ...(options.sourceContentRoot ? { sourceContentRoot: options.sourceContentRoot } : {})
      })
    : null;
  if (scheduler) {
    goals.attachScheduler({
      pause: (taskId) => scheduler.pause(taskId),
      resumePaused: (taskId, reference) => scheduler.resumePaused(taskId, reference),
      cancel: (taskId) => scheduler.cancel(taskId),
      replanGoalTask: (taskId, prompt, beforeWake) => scheduler.replanGoalTask(taskId, prompt, beforeWake),
      requeueGoalTask: (taskId, prompt, options) => scheduler.requeueGoalTask(taskId, prompt, options),
      kick: () => scheduler.kick()
    });
    plans.attachScheduler({
      requeuePlanTask: (taskId, prompt, options) => scheduler.requeuePlanTask(taskId, prompt, options),
      cancel: (taskId) => scheduler.cancel(taskId),
      addFollowUp: (taskId, content, mode) => service.createTaskFollowUp(taskId, content, mode, "plan"),
      kick: () => scheduler.kick()
    });
  }
  const schedules = new ScheduleService({ service, executorAvailable: executorHealth });
  const maintenance = new MaintenanceService({
    service,
    approvals,
    context,
    backupRoot: options.backupRoot ?? BACKUP_DIR,
    deviceFrameRoot: options.deviceFrameRoot ?? DEVICE_FRAME_DIR
  });
  const health = new HealthService({
    service,
    startedAt: serverStartedAt,
    dataDir: options.dataDir ?? DATA_DIR,
    dbPath: options.dbPath ?? DB_PATH,
    schedulerEnabled: Boolean(scheduler),
    schedulerRunning: () => scheduler?.running ?? false,
    executorSettingsPath,
    executorSettingsProvider: () => executorSettingsStore.load(),
    codexProfile
  });
  const diagnostics = new DiagnosticsService({ service, health, maintenance, webDist: WEB_DIST });
  if (options.startMaintenance ?? options.startScheduler) {
    maintenance.start();
  }
  const desktopMode = process.env.HEARTH_DESKTOP === "1";
  const app = Fastify({
    // Desktop builds still get diagnostic logs, but per-request info lines are
    // piped to the rotating file logger and cost real I/O on every call.
    logger: options.logger ? { level: process.env.HEARTH_LOG_LEVEL ?? "info" } : false,
    ...(desktopMode
      ? { logController: new LogController({ disableRequestLogging: true }) }
      : {}),
    bodyLimit: 8_000_000
  });
  if (desktopMode) {
    const desktopCsp = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' http://ipc.localhost ipc:",
      "media-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join("; ");
    app.addHook("onSend", async (_request, reply, payload) => {
      const contentType = String(reply.getHeader("content-type") ?? "");
      if (!contentType || /text\/html|application\/xhtml\+xml/i.test(contentType)) {
        reply.header("Content-Security-Policy", desktopCsp);
      }
      return payload;
    });
  }
  app.get("/api/ready", async (_request, reply) => {
    const host = options.hostKernel?.snapshot();
    if (!host) return { ok: true, name: "Hearth" };
    if (host.phase !== "ready") {
      return reply.code(503).send({
        ok: false,
        name: "Hearth",
        phase: host.phase,
        step: host.step,
        error: host.error
      });
    }
    return { ok: true, name: "Hearth", phase: host.phase, step: host.step };
  });
  app.post("/api/desktop/shutdown", async (request, reply) => {
    if (!LOOPBACK_HOSTS.has(request.hostname)) {
      return reply.code(403).send({ error: "LOCAL_ONLY", message: "Hearth 仅接受本机访问" });
    }
    reply.code(202).send({ ok: true });
    setTimeout(() => {
      void app.close().catch(() => undefined);
    }, 150);
  });
  app.decorate("im", im);

  schedules.start();
  await registerChatRoutes(app, {
    service,
    modelSettingsPath,
    attachmentRoot,
    executorSettingsPath,
    executorSettingsStore,
    registry: modelRegistry,
    codexProfile,
    codexEnv,
    modelSettingsForExecutor,
    executorHealth,
    approvals,
    goals,
    plans,
    conversationContext,
    cancelTask: scheduler ? (taskId: string) => scheduler.cancel(taskId) : undefined,
    memory,
    library,
    skills,
    mcpServers,
    personal: { ontology, mentions, broker: contextBroker, writer: ontologyWriter }
  });
  registerLibraryRoutes(app, library);
  registerSkillRoutes(app, skills, library);
  registerGoalRoutes(app, { service, goals, plans });
  registerPlanRoutes(app, { plans, goals });
  registerApprovalGrantRoutes(app, approvals.grants);
  registerEvidenceRoutes(app, {
    service,
    evidence,
    store: evidenceStore,
    replay: replayService,
    dataDir: evidenceDataDir
  });
  registerEvalApi(app, {
    service,
    store: evidenceStore,
    evidence,
    modelSettingsForExecutor,
    repoRoot: REPO_ROOT
  });
  app.addHook("onClose", async () => {
    evidence.dispose();
    evidenceStore.close();
  });
  library.start();
  app.addHook("onClose", async () => {
    library.stop();
    await im.stop();
    maintenance.stop();
    schedules.stop();
    options.hostKernel?.beginDrain();
    await scheduler?.stop();
    options.hostKernel?.stop();
    if (ownsStore) store.close();
  });

  app.addHook("onRequest", async (request, reply) => {
    if (!LOOPBACK_HOSTS.has(request.hostname)) {
      return reply.code(403).send({ error: "LOCAL_ONLY", message: "Hearth 仅接受本机访问" });
    }
    const desktopShellNavigation =
      request.method === "GET" &&
      request.url.split("?")[0] === "/" &&
      LOOPBACK_HOSTS.has(request.hostname);
    if (request.headers["sec-fetch-site"] === "cross-site" && !desktopShellNavigation) {
      return reply.code(403).send({ error: "CROSS_SITE_BLOCKED", message: "已阻止跨站请求" });
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && request.headers.origin) {
      if (!isLoopbackOrigin(request.headers.origin)) {
        return reply.code(403).send({ error: "ORIGIN_BLOCKED", message: "请求来源不是本机页面" });
      }
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    const host = options.hostKernel;
    if (!host || host.canAcceptWrites()) return;
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return;
    const path = request.url.split("?")[0] ?? "";
    if (!path.startsWith("/api/task") && !path.startsWith("/api/chat")) return;
    return reply.code(503).send({
      error: "HOST_NOT_READY",
      message: "Hearth 正在恢复上次运行，暂时不接受新任务",
      phase: host.snapshot().phase
    });
  });

  app.get("/api/health", async () => {
    const snapshot = health.snapshot();
    const profile = codexProfile();
    const loaded = selectedExecutorModel();
    const modelSettings = loaded
      ? { ...loaded, reasoningEffort: executorSettingsStore.load().reasoningEffort ?? "max" as const }
      : null;
    return {
      ...snapshot,
      host: options.hostKernel?.snapshot() ?? null,
      chatModel: {
        configured: Boolean(modelSettings && chatModelConfigured(modelSettings)),
        settings: modelSettings ? viewModelSettings(modelSettings) : null,
        executorId: selectedExecutorId()
      },
      codex: {
        ...snapshot.codex,
        configPath: profile.configPath,
        codexHome: profile.codexHome,
        baseUrl: profile.baseUrl,
        wireApi: profile.wireApi,
        envKey: profile.envKey,
        envKeyPresent: profile.envKeyPresent
      }
    };
  });

  app.get("/api/onboarding", async () => onboarding.snapshot());

  app.post("/api/onboarding/complete", async (request, reply) => {
    const parsed = onboardingCompleteSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_ONBOARDING", message: "首次运行设置参数不正确" });
    return onboarding.complete(parsed.data);
  });

  app.post("/api/onboarding/reset", async () => onboarding.reset());

  app.post("/api/onboarding/verify", async (_request, reply) => {
    if (!onboarding.snapshot().checks.chatModelConfigured) {
      return reply.code(409).send({ error: "CHAT_MODEL_MISSING", message: "先配置执行器模型，再跑首次示例。" });
    }
    const settings = selectedExecutorModel();
    if (!settings) {
      return reply.code(409).send({ error: "CHAT_MODEL_MISSING", message: "当前执行器缺少可用模型，再跑首次示例。" });
    }
    const verification = await verifyFirstTask(settings);
    if (verification.ok) onboarding.complete();
    return { verification, onboarding: onboarding.snapshot() };
  });

  app.get("/api/supervision", async () => supervision.tick(store.listTasks()));

  app.get<{ Querystring: { days?: string; projectId?: string } }>("/api/dogfood", async (request, reply) => {
    const days = Number(request.query.days ?? "7");
    if (!Number.isFinite(days) || days < 1 || days > 90) {
      return reply.code(400).send({ error: "INVALID_DOGFOOD_WINDOW", message: "统计窗口需要在 1 到 90 天之间。" });
    }
    return computeDogfood(store, { days, projectId: request.query.projectId ?? null });
  });

  app.post<{ Params: { id: string } }>("/api/supervision/:id", async (request, reply) => {
    const parsed = z.object({
      action: z.enum(["read", "dismiss", "snooze"]),
      hours: z.number().min(1).max(168).optional()
    }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_SUPERVISION_ACTION", message: "通知操作不正确" });
    return supervision.mark(request.params.id, parsed.data.action, parsed.data.hours);
  });

  const supervisionTimer = setInterval(() => {
    try {
      supervision.tick(store.listTasks());
    } catch {
      // Supervision never blocks the server.
    }
  }, 60_000);
  supervisionTimer.unref?.();
  app.addHook("onClose", async () => clearInterval(supervisionTimer));

  app.get("/api/integrations/im", async () => im.view());

  app.put("/api/integrations/im/wechat", async (request, reply) => {
    const parsed = imWechatSettingsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_IM_SETTINGS", message: "微信连接配置不正确" });
    try {
      im.saveWechat(parsed.data);
      await im.restartWechat();
      return im.view();
    } catch (error) {
      if (error instanceof ImBridgeError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      }
      return reply.code(500).send({ error: "IM_SETTINGS_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post("/api/integrations/im/wechat/qrcode", async (_request, reply) => {
    try {
      return await im.startWechatQr();
    } catch (error) {
      if (error instanceof ImBridgeError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      }
      return reply.code(502).send({ error: "WECHAT_QR_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Querystring: { qrcode?: string } }>("/api/integrations/im/wechat/qrcode/status", async (request, reply) => {
    const qrcode = request.query.qrcode?.trim();
    if (!qrcode) return reply.code(400).send({ error: "QRCODE_REQUIRED", message: "缺少二维码参数" });
    return await im.pollWechatQr(qrcode);
  });

  app.post("/api/integrations/im/wechat/reconnect", async () => {
    await im.restartWechat();
    return im.view();
  });

  app.get("/api/model-registry", async () => {
    const chat = modelRegistry.chatSettings();
    return {
      ...modelRegistry.view(),
      presets: modelRegistry.presets(),
      chatConfigured: Boolean(chat && chatModelConfigured(chat))
    };
  });

  app.get("/api/web-search/settings", async () => webSearch.view());

  app.get("/api/mcp/registry/search", async (request, reply) => {
    const parsed = mcpRegistryQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MCP_REGISTRY_QUERY", message: "MCP 搜索格式不正确" });
    try {
      return await mcpRegistry.search(parsed.data.q, { limit: parsed.data.limit });
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.post("/api/mcp/registry/install", async (request, reply) => {
    const parsed = installRegistryMcpSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MCP_INSTALL", message: "MCP 安装参数格式不正确" });
    try {
      return reply.code(201).send({ server: await mcpServers.installRegistry(parsed.data) });
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.get("/api/mcp/servers", async () => ({ servers: mcpServers.list() }));

  app.post("/api/mcp/servers", async (request, reply) => {
    const parsed = createMcpServerSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MCP_SERVER", message: "MCP 服务器配置格式不正确" });
    try {
      return reply.code(201).send({ server: await mcpServers.create(parsed.data) });
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/mcp/servers/:id", async (request, reply) => {
    try {
      return { server: mcpServers.get(request.params.id) };
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/mcp/servers/:id", async (request, reply) => {
    const parsed = updateMcpServerSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MCP_SERVER", message: "MCP 服务器配置格式不正确" });
    try {
      return { server: await mcpServers.update(request.params.id, parsed.data) };
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/mcp/servers/:id", async (request, reply) => {
    try {
      mcpServers.delete(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/mcp/servers/:id/probe", async (request, reply) => {
    try {
      return { server: await mcpServers.probe(request.params.id) };
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.post<{ Params: { id: string; tool: string } }>("/api/mcp/servers/:id/tools/:tool/call", async (request, reply) => {
    const parsed = callMcpToolSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MCP_TOOL_CALL", message: "MCP 工具参数格式不正确" });
    try {
      return {
        result: await mcpServers.callTool(request.params.id, request.params.tool, parsed.data.arguments ?? {})
      };
    } catch (error) {
      return sendMcpServerError(reply, error);
    }
  });

  app.get("/api/projects", async () => ({ projects: projects.list() }));

  app.get<{ Querystring: { path?: string } }>("/api/projects/folders", async (request, reply) => {
    try {
      return { folders: projects.listFolders(request.query.path) };
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.post("/api/projects", async (request, reply) => {
    const parsed = createProjectSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PROJECT", message: "项目设置格式不正确" });
    try {
      return reply.code(201).send({ project: projects.create(parsed.data) });
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/projects/:id", async (request, reply) => {
    try {
      return { project: projects.get(request.params.id) };
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/projects/:id", async (request, reply) => {
    const parsed = updateProjectSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_PROJECT", message: "项目设置格式不正确" });
    try {
      return { project: projects.update(request.params.id, parsed.data) };
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/projects/:id", async (request, reply) => {
    try {
      projects.delete(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/projects/:id/dossier", async (request, reply) => {
    try {
      projects.get(request.params.id);
      return { dossier: dossiers.read(request.params.id) };
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/projects/:id/dossier/compile", async (request, reply) => {
    try {
      const project = projects.get(request.params.id);
      const tasks = store.listTasks().filter((task) => task.projectId === project.id);
      return { dossier: dossiers.compile({ projectId: project.id, projectName: project.name, projectPath: project.path, tasks }) };
    } catch (error) {
      if (error instanceof DossierError) {
        return reply.code(400).send({ error: error.code, message: error.message });
      }
      return sendProjectError(reply, error);
    }
  });

  app.get("/api/profile/workstyle", async () => ({ workstyle: workstyle.read() }));

  app.put("/api/profile/workstyle", async (request, reply) => {
    const parsed = z.object({ content: z.string().min(1).max(20_000) }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_WORKSTYLE", message: "工作方式内容不正确" });
    try {
      return { workstyle: workstyle.write(parsed.data.content) };
    } catch (error) {
      if (error instanceof WorkstyleError) {
        return reply.code(400).send({ error: error.code, message: error.message });
      }
      throw error;
    }
  });

  app.post("/api/profile/workstyle/reset", async () => ({ workstyle: workstyle.reset() }));

  app.patch("/api/web-search/settings", async (request, reply) => {
    const parsed = z.object({
      enabled: z.boolean().optional(),
      provider: z.enum(["auto", "tavily", "searxng"]).optional(),
      apiKey: z.string().max(500).optional(),
      searxngUrl: z.string().max(500).optional()
    }).strict().safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_WEB_SEARCH_SETTINGS", message: "搜索设置格式不正确" });
    try {
      return webSearch.update(parsed.data);
    } catch (error) {
      if (error instanceof WebSearchError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
  });

  app.get("/api/settings/storage", async () => ({
    dataDir: options.dataDir ?? DATA_DIR,
    schemaVersion: store.getAppMeta().schemaVersion,
    paths: {
      database: options.dbPath ?? DB_PATH,
      executors: EXECUTOR_HOME_DIR,
      codexHome: CODEX_HOME_DIR,
      deepseekHarnessHome: DSH_HOME_DIR,
      contextBlobs: options.contextBlobRoot ?? CONTEXT_BLOB_DIR,
      backups: options.backupRoot ?? BACKUP_DIR,
      attachments: attachmentRoot
    },
    legacy: {
      modelSettings: modelSettingsPath,
      executorSettings: executorSettingsPath
    },
    migrations: store.listSettingsMigrations(),
    startupMigrations: settingsMigrations,
    lastPrune: readStoragePruneReport()
  }));

  app.post("/api/model-profiles", async (request, reply) => {
    const parsed = createModelProfileSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MODEL_PROFILE", message: "模型档案格式不正确" });
    try {
      const profile = modelRegistry.createProfile(parsed.data);
      clearExecutorHealthCache();
      return reply.code(201).send({ profile });
    } catch (error) {
      return sendModelRegistryError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/model-profiles/:id", async (request, reply) => {
    const parsed = updateModelProfileSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MODEL_PROFILE", message: "模型档案格式不正确" });
    try {
      const profile = modelRegistry.updateProfile(request.params.id, parsed.data);
      clearExecutorHealthCache();
      return { profile };
    } catch (error) {
      return sendModelRegistryError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/model-profiles/:id", async (request, reply) => {
    try {
      modelRegistry.deleteProfile(request.params.id);
      clearExecutorHealthCache();
      return reply.code(204).send();
    } catch (error) {
      return sendModelRegistryError(reply, error);
    }
  });

  app.put("/api/model-registry/chat-profile", async (request, reply) => {
    const parsed = chatProfileSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_CHAT_PROFILE", message: "默认模型档案格式不正确" });
    try {
      modelRegistry.setChatProfile(parsed.data.profileId);
      clearExecutorHealthCache();
      const chat = modelRegistry.chatSettings();
      return { registry: modelRegistry.view(), chatConfigured: Boolean(chat && chatModelConfigured(chat)) };
    } catch (error) {
      return sendModelRegistryError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>("/api/executors/:id/model-binding", async (request, reply) => {
    const id = request.params.id;
    if (!(EXECUTOR_IDS as readonly string[]).includes(id)) {
      return reply.code(404).send({ error: "EXECUTOR_NOT_FOUND", message: "执行器不存在" });
    }
    const parsed = executorModelBindingSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MODEL_BINDING", message: "执行器模型绑定格式不正确" });
    try {
      const binding = modelRegistry.saveBinding(id as ExecutorId, parsed.data);
      clearExecutorHealthCache(id as ExecutorId);
      return { binding, probe: null, health: executorHealth(id as ExecutorId) };
    } catch (error) {
      return sendModelRegistryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/executors/:id/model-binding/auto", async (request, reply) => {
    const id = request.params.id;
    if (!(EXECUTOR_IDS as readonly string[]).includes(id)) {
      return reply.code(404).send({ error: "EXECUTOR_NOT_FOUND", message: "执行器不存在" });
    }
    try {
      const binding = modelRegistry.autoBind(id as ExecutorId);
      clearExecutorHealthCache(id as ExecutorId);
      const probe = await verifyModelBinding(id as ExecutorId);
      return { binding, probe, health: executorHealth(id as ExecutorId) };
    } catch (error) {
      return sendModelRegistryError(reply, error);
    }
  });

  async function bootstrapExecutorRuntime(
    executorId: ExecutorId,
    onProgress?: (progress: ExecutorInstallProgress) => void
  ) {
    const install = await installExecutorRuntime(executorId, executorSettingsPath, onProgress);
    onProgress?.({ phase: "bind", message: "正在为执行器绑定当前模型" });
    let binding: ReturnType<ModelRegistry["autoBind"]> | null = null;
    let bindingError: string | null = null;
    try {
      binding = modelRegistry.autoBind(executorId);
    } catch (error) {
      bindingError = error instanceof Error ? error.message : "模型绑定失败";
    }
    clearExecutorHealthCache(executorId);
    clearTeamCapabilityCache(executorId);
    onProgress?.({
      phase: "probe",
      message: bindingError ? "正在检查执行器安装状态" : "正在运行真实可用性测试"
    });
    const settings = executorSettingsStore.load();
    const currentBinding = modelRegistry.bindingViews().find((item) => item.executorId === executorId);
    const probe = await probeExecutor(executorId, settings, executorSettingsPath, 60_000, {
      modelSettings: modelRegistry.settingsForExecutorOrChat(executorId),
      binding: currentBinding?.profileId
        ? { explicit: true, available: currentBinding.available, issue: currentBinding.issue }
        : null,
      codexProfile: executorId === "codex" ? codexProfile() : null,
      codexEnv: executorId === "codex" ? codexEnv() : {}
    });
    return {
      install,
      binding,
      bindingError,
      probe,
      health: executorHealth(executorId)
    };
  }

  app.post<{ Params: { id: string } }>("/api/executors/:id/bootstrap", async (request, reply) => {
    const id = request.params.id;
    if (!(EXECUTOR_IDS as readonly string[]).includes(id)) {
      return reply.code(404).send({ error: "EXECUTOR_NOT_FOUND", message: "执行器不存在" });
    }
    try {
      return await bootstrapExecutorRuntime(id as ExecutorId);
    } catch (error) {
      return reply.code(500).send({
        error: "EXECUTOR_INSTALL_FAILED",
        message: error instanceof Error ? error.message : "执行器下载或安装失败"
      });
    }
  });

  app.post<{ Params: { id: string } }>("/api/executors/:id/bootstrap/stream", async (request, reply) => {
    const id = request.params.id;
    if (!(EXECUTOR_IDS as readonly string[]).includes(id)) {
      return reply.code(404).send({ error: "EXECUTOR_NOT_FOUND", message: "执行器不存在" });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    });
    reply.raw.flushHeaders();

    let closed = false;
    const send = (event: unknown) => {
      if (closed || reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(`${JSON.stringify(event)}\n`);
    };
    const cleanup = () => {
      closed = true;
    };
    reply.raw.on("close", cleanup);
    reply.raw.on("error", cleanup);

    try {
      send({ type: "progress", phase: "install", message: "正在检查本机安装状态", percent: 0 });
      const result = await bootstrapExecutorRuntime(id as ExecutorId, (progress) => {
        send({ type: "progress", ...progress });
      });
      send({ type: "complete", result });
    } catch (error) {
      send({
        type: "error",
        code: "EXECUTOR_BOOTSTRAP_FAILED",
        message: error instanceof Error ? error.message : "执行器下载或安装失败"
      });
    } finally {
      if (!closed && !reply.raw.writableEnded) reply.raw.end();
    }
    return reply;
  });

  app.post<{ Params: { id: string } }>("/api/executors/:id/team-runtime", async (request, reply) => {
    const id = request.params.id;
    if (id !== "deepseek-harness") {
      return reply.code(404).send({ error: "TEAM_RUNTIME_UNSUPPORTED", message: "当前执行器不需要单独安装团队运行时" });
    }
    try {
      const result = await installDshTeamRuntime(executorSettingsPath);
      clearTeamCapabilityCache("deepseek-harness");
      clearExecutorHealthCache("deepseek-harness");
      const runtime = executorRuntimeSettings(executorSettingsStore.load(), "deepseek-harness");
      return {
        result,
        capability: teamCapabilityFor("deepseek-harness", executorSettingsPath, runtime)
      };
    } catch (error) {
      return reply.code(500).send({
        error: "TEAM_RUNTIME_INSTALL_FAILED",
        message: error instanceof Error ? error.message : "团队运行时安装失败"
      });
    }
  });

  app.get("/api/executor-settings", async () => {
    const settings = executorSettingsStore.view();
    return { settings };
  });

  app.put("/api/executor-settings", async (request, reply) => {
    const parsed = executorSettingsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_EXECUTOR_SETTINGS", message: "执行器设置格式不正确" });
    const settings = executorSettingsStore.save(parsed.data);
    for (const id of Object.keys(parsed.data.executors ?? {}) as ExecutorId[]) {
      clearExecutorHealthCache(id);
      clearTeamCapabilityCache(id);
    }
    return { settings };
  });

  app.get("/api/executors", async () => {
    const settings = executorSettingsStore.load();
    const modelBindings = modelRegistry.bindingViews();
    const executors: ExecutorView[] = EXECUTORS.map((descriptor) => {
      const model = modelSettingsForExecutor(descriptor.id);
      const runtime = executorRuntimeSettings(settings, descriptor.id);
      return {
        ...descriptor,
        runtime,
        health: executorHealth(descriptor.id),
        modelBinding: modelBindings.find((binding) => binding.executorId === descriptor.id),
        effectiveModel: model ? viewModelSettings(model) : null,
        teamCapability: teamCapabilityFor(descriptor.id, executorSettingsPath, runtime)
      };
    });
    return {
      executors,
      preferredExecutorId: settings.preferredExecutorId,
      updatedAt: executorSettingsStore.view().updatedAt
    };
  });

  app.post<{ Params: { id: string } }>("/api/executors/:id/probe", async (request, reply) => {
    const id = request.params.id;
    if (!(EXECUTOR_IDS as readonly string[]).includes(id)) {
      return reply.code(404).send({ error: "EXECUTOR_NOT_FOUND", message: "执行器不存在" });
    }
    const settings = executorSettingsStore.load();
    const executorId = id as ExecutorId;
    const binding = modelRegistry.bindingViews().find((item) => item.executorId === executorId);
    const result = await probeExecutor(executorId, settings, executorSettingsPath, 60_000, {
      modelSettings: modelRegistry.settingsForExecutorOrChat(executorId),
      binding: binding?.profileId ? { explicit: true, available: binding.available, issue: binding.issue } : null,
      codexProfile: codexProfile(),
      codexEnv: codexEnv()
    });
    return { ...result, health: executorHealth(executorId) };
  });

  app.get("/api/schedules", async () => ({ schedules: schedules.list() }));

  app.post("/api/schedules", async (request, reply) => {
    const parsed = scheduleSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_SCHEDULE", message: "定时任务参数不正确" });
    try {
      return reply.code(201).send(schedules.create(parsed.data));
    } catch (error) {
      return sendScheduleError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/schedules/:id", async (request, reply) => {
    const parsed = schedulePatchSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_SCHEDULE", message: "定时任务参数不正确" });
    try {
      return schedules.update(request.params.id, parsed.data);
    } catch (error) {
      return sendScheduleError(reply, error);
    }
  });

  app.delete<{ Params: { id: string } }>("/api/schedules/:id", async (request, reply) => {
    try {
      schedules.remove(request.params.id);
      return reply.code(204).send();
    } catch (error) {
      return sendScheduleError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/schedules/:id/run", async (request, reply) => {
    try {
      return schedules.runNow(request.params.id);
    } catch (error) {
      return sendScheduleError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/schedules/:id/runs", async (request, reply) => {
    try {
      return { runs: schedules.listRuns(request.params.id) };
    } catch (error) {
      return sendScheduleError(reply, error);
    }
  });

  app.get("/api/maintenance", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return maintenance.snapshot();
  });

  app.post("/api/maintenance/run", async (_request, reply) => {
    try {
      return maintenance.run();
    } catch (error) {
      if (error instanceof MaintenanceError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message, run: error.run });
      }
      return reply.code(500).send({ error: "MAINTENANCE_FAILED", message: "维护任务失败" });
    }
  });

  app.get("/api/diagnostics", async (_request, reply) => {
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header("cache-control", "no-store");
    reply.header("content-type", "application/json; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="hearth-diagnostics-${stamp}.json"`);
    return diagnostics.snapshot();
  });

  const systemStatus = () => {
    const tasks = service.listTasks();
    return {
      running: scheduler?.running ?? false,
      schedulerEnabled: Boolean(scheduler),
      queued: tasks.filter((task) => task.status === "queued").length,
      runningTasks: tasks.filter((task) => task.status === "running").length,
      waitingApproval: tasks.filter((task) => task.status === "waiting_approval").length,
      killSwitch: security.state().killSwitch
    };
  };

  app.get("/api/security", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return security.snapshot();
  });

  app.post("/api/security/kill-switch", async (request, reply) => {
    const parsed = killSwitchSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_KILL_SWITCH", message: "全局停止参数不正确" });
    const state = security.setKillSwitch(parsed.data.enabled, parsed.data.reason);
    if (state.killSwitch) {
      await scheduler?.stop();
      desktop.freezeAll("全局停止已启用");
      for (const task of service.store.listTasks()) {
        if (task.status !== "waiting_approval") continue;
        approvals.expireForTask(task.id);
        service.updateTask(task.id, {
          status: "recoverable",
          currentRunId: task.currentRunId,
          nextAction: "全局停止已启用，审批已取消",
          error: {
            kind: "kill_switch",
            message: "全局停止已启用，外部动作被拒绝",
            recoverable: true,
            guidance: "确认安全后关闭全局停止，再重新执行任务"
          }
        }, task.currentRunId ?? undefined);
      }
    }
    return security.snapshot();
  });

  app.get("/api/system", async () => systemStatus());

  app.post("/api/system/stop", async (_request, reply) => {
    if (!scheduler) {
      return reply.code(409).send({ error: "SCHEDULER_DISABLED", message: "执行器未启用，无需停止" });
    }
    await scheduler.stop();
    return systemStatus();
  });

  app.post("/api/system/start", async (_request, reply) => {
    if (!scheduler) {
      return reply.code(409).send({ error: "SCHEDULER_DISABLED", message: "执行器未启用" });
    }
    if (security.state().killSwitch) {
      return reply.code(423).send({ error: "KILL_SWITCH_ACTIVE", message: "全局停止启用期间不能恢复执行器" });
    }
    scheduler.start();
    return systemStatus();
  });

  app.get("/api/memory", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const snapshot = memory.snapshot();
    return snapshot;
  });

  app.patch("/api/memory/settings", async (request, reply) => {
    const parsed = memorySettingsSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_SETTINGS", message: "记忆设置参数不正确" });
    try {
      return memory.updateSettings(definedObject(parsed.data) as Parameters<MemoryService["updateSettings"]>[0]);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post("/api/memory", async (request, reply) => {
    const parsed = createMemorySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY", message: "记忆参数不正确" });
    try {
      return reply.code(201).send(memory.create(definedObject(parsed.data) as unknown as Parameters<MemoryService["create"]>[0]));
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post("/api/memory/recall", async (request, reply) => {
    const parsed = memoryRecallSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_RECALL", message: "记忆召回参数不正确" });
    try {
      return memory.recall(definedObject(parsed.data) as unknown as Parameters<MemoryService["recall"]>[0]);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post("/api/memory/capture", async (request, reply) => {
    const parsed = memoryCaptureSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_CAPTURE", message: "经历捕获参数不正确" });
    try {
      return { memory: memory.captureExperience(parsed.data.taskId) };
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post("/api/memory/consolidate", async (request, reply) => {
    const parsed = memoryConsolidationSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_CONSOLIDATION", message: "记忆巩固参数不正确" });
    try {
      return memory.consolidate(parsed.data);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post("/api/memory/forget-source", async (request, reply) => {
    const parsed = memoryForgetSourceSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_FORGET_SOURCE", message: "来源遗忘参数不正确" });
    try {
      return memory.forgetSource(parsed.data);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.get("/api/memory/export", async (_request, reply) => {
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header("content-type", "application/json; charset=utf-8");
    reply.header("content-disposition", "attachment; filename=\"hearth-memories-" + stamp + ".json\"");
    return memory.exportData();
  });

  app.get<{ Params: { id: string } }>("/api/memory/:id/explain", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      return memory.explain(request.params.id);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/memory/:id/forget-preview", async (request, reply) => {
    reply.header("cache-control", "no-store");
    try {
      return memory.previewForget(request.params.id);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>("/api/memory/:id", async (request, reply) => {
    const parsed = correctMemorySchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_CORRECTION", message: "记忆纠正参数不正确" });
    try {
      return memory.correct(request.params.id, definedObject(parsed.data) as unknown as Parameters<MemoryService["correct"]>[1]);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/memory/:id/confirm", async (request, reply) => {
    try {
      return memory.confirm(request.params.id);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/memory/:id/forget", async (request, reply) => {
    try {
      return memory.forget(request.params.id);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/memory/:id/sensitive", async (request, reply) => {
    const parsed = memorySensitiveSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_SENSITIVITY", message: "敏感度参数不正确" });
    try {
      return memory.markSensitive(request.params.id, parsed.data.sensitivity, parsed.data.allowRecall);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/memory/conflicts/:id/resolve", async (request, reply) => {
    const parsed = memoryConflictResolveSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_CONFLICT", message: "冲突解决参数不正确" });
    try {
      return memory.resolveConflict(request.params.id, parsed.data.resolution, parsed.data.note, parsed.data.content);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.get("/api/sources", async () => ({ sources: sources.list() }));

  app.post("/api/sources", async (request, reply) => {
    const parsed = createSourceSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_SOURCE", message: "来源参数不正确" });
    try {
      return reply.code(201).send(sources.create(parsed.data));
    } catch (error) {
      return sendSourceError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/sources/:id/items", async (request, reply) => {
    try {
      return { items: sources.items(request.params.id) };
    } catch (error) {
      return sendSourceError(reply, error);
    }
  });

  app.get<{ Params: { id: string; itemId: string } }>("/api/sources/:id/items/:itemId/content", async (request, reply) => {
    try {
      const item = sources.getItem(request.params.itemId);
      if (item.sourceId !== request.params.id) {
        return reply.code(404).send({ error: "SOURCE_ITEM_NOT_FOUND", message: "来源条目不存在" });
      }
      reply.header("content-type", "text/plain; charset=utf-8");
      return sources.readItemContent(item.id);
    } catch (error) {
      return sendSourceError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/sources/:id/read", async (request, reply) => {
    const parsed = readSourceSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_READ_REQUEST", message: "读取参数不正确" });
    try {
      return await sources.read(request.params.id, parsed.data);
    } catch (error) {
      return sendSourceError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/sources/:id/disconnect", async (request, reply) => {
    try {
      return sources.disconnect(request.params.id);
    } catch (error) {
      return sendSourceError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/sources/:id/reconnect", async (request, reply) => {
    try {
      return sources.reconnect(request.params.id);
    } catch (error) {
      return sendSourceError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/sources/:id/clear", async (request, reply) => {
    try {
      return sources.clear(request.params.id);
    } catch (error) {
      return sendSourceError(reply, error);
    }
  });

  app.get<{ Querystring: Record<string, string> }>("/api/source-items", async (request, reply) => {
    const parsed = sourceItemQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    reply.header("cache-control", "no-store");
    return { items: store.listReadySourceItems(parsed.data.limit ?? 100) };
  });

  app.get("/api/desktop", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return desktop.dashboard();
  });

  app.get<{ Params: { id: string } }>("/api/desktop/sessions/:id", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      return desktop.sessionView(request.params.id);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post("/api/desktop/sessions", async (request, reply) => {
    const parsed = createDesktopSessionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_SESSION", message: "创建设备会话的参数不正确" });
    try {
      return reply.code(201).send(desktop.createSession(parsed.data.deviceId, parsed.data.targetApp));
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/desktop/sessions/:id/observe", async (request, reply) => {
    const parsed = desktopObservationRequestSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_OBSERVATION_REQUEST", message: "观察请求的参数不正确" });
    try {
      return reply.code(202).send(desktop.requestObservation(request.params.id, parsed.data.targetApp));
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  for (const action of ["pause", "resume", "takeover", "release", "terminate"] as const) {
    app.post<{ Params: { id: string } }>(`/api/desktop/sessions/:id/${action}`, async (request, reply) => {
      try {
        if (action === "pause") return desktop.pauseSession(request.params.id);
        if (action === "resume") return desktop.resumeSession(request.params.id);
        if (action === "takeover") return desktop.takeOverSession(request.params.id);
        if (action === "release") return desktop.releaseSession(request.params.id);
        return desktop.terminateSession(request.params.id);
      } catch (error) {
        return sendDesktopError(reply, error);
      }
    });
  }

  app.post<{ Params: { id: string } }>("/api/desktop/sessions/:id/actions", async (request, reply) => {
    const parsed = desktopActionSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_DESKTOP_ACTION", message: "桌面动作不在低风险白名单内" });
    }
    try {
      return reply.code(202).send(desktop.enqueueAction(request.params.id, parsed.data));
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post("/api/device-pairings", async (request, reply) => {
    const parsed = pairingStartSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_PAIRING", message: "配对请求参数不正确" });
    }
    try {
      return reply.code(201).send(desktop.createPairingRequest(parsed.data));
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/device-pairings/:id", async (request, reply) => {
    const secret = headerValue(request.headers["x-pairing-secret"]);
    try {
      reply.header("cache-control", "no-store");
      return desktop.getPairingStatus(request.params.id, secret);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/devices/pairing-requests/:id/approve", async (request, reply) => {
    try {
      return desktop.approvePairing(request.params.id);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/devices/pairing-requests/:id/reject", async (request, reply) => {
    try {
      return desktop.rejectPairing(request.params.id);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string; kind: string } }>("/api/devices/:id/capabilities/:kind/approve", async (request, reply) => {
    const kind = z.enum(DEVICE_CAPABILITY_KINDS).safeParse(request.params.kind);
    const parsed = capabilityApprovalSchema.safeParse(request.body ?? {});
    if (!kind.success || !parsed.success) {
      return reply.code(400).send({ error: "INVALID_CAPABILITY_APPROVAL", message: "能力审批参数不正确" });
    }
    try {
      return desktop.approveCapability(request.params.id, kind.data, parsed.data.apps);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string; kind: string } }>("/api/devices/:id/capabilities/:kind/revoke", async (request, reply) => {
    const kind = z.enum(DEVICE_CAPABILITY_KINDS).safeParse(request.params.kind);
    if (!kind.success) return reply.code(400).send({ error: "INVALID_CAPABILITY", message: "设备能力类型不正确" });
    try {
      return desktop.revokeCapability(request.params.id, kind.data);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/devices/:id/revoke", async (request, reply) => {
    try {
      return desktop.revokeDevice(request.params.id);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/devices/:id/rotate-token", async (request, reply) => {
    try {
      return desktop.rotateDeviceToken(request.params.id);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.get<{ Params: { deviceId: string; frameId: string } }>("/api/devices/:deviceId/frames/:frameId", async (request, reply) => {
    try {
      const stored = desktop.readFrame(request.params.deviceId, request.params.frameId);
      reply.header("cache-control", "no-store, max-age=0");
      reply.header("content-type", stored.frame.mimeType);
      return reply.send(readFileSync(stored.absolutePath));
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post("/api/device/heartbeat", async (request, reply) => {
    try {
      const device = desktop.authenticateDevice(bearerToken(request.headers.authorization));
      reply.header("cache-control", "no-store");
      return desktop.deviceState(device.id);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.get("/api/device/state", async (request, reply) => {
    try {
      const device = desktop.authenticateDevice(bearerToken(request.headers.authorization));
      reply.header("cache-control", "no-store");
      return desktop.deviceState(device.id);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.get("/api/device/commands/next", async (request, reply) => {
    try {
      const device = desktop.authenticateDevice(bearerToken(request.headers.authorization));
      reply.header("cache-control", "no-store");
      return { command: desktop.nextCommand(device) };
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/device/commands/:id/result", async (request, reply) => {
    const parsed = commandResultSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_COMMAND_RESULT", message: "桌面命令结果格式不正确" });
    try {
      const device = desktop.authenticateDevice(bearerToken(request.headers.authorization));
      return desktop.completeCommand(device, request.params.id, parsed.data);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.post("/api/device/observations", async (request, reply) => {
    const parsed = observationSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_OBSERVATION", message: "桌面观察参数格式不正确" });
    try {
      const device = desktop.authenticateDevice(bearerToken(request.headers.authorization));
      return desktop.uploadObservation(device, parsed.data);
    } catch (error) {
      return sendDesktopError(reply, error);
    }
  });

  app.get("/api/export", async (_request, reply) => {
    const stamp = new Date().toISOString().slice(0, 10);
    reply.header("content-type", "application/json; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="hearth-export-${stamp}.json"`);
    return service.exportSnapshot();
  });

  app.get("/api/backups", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return backups.snapshot();
  });

  app.post("/api/backups", async (request, reply) => {
    const parsed = createBackupSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_BACKUP", message: "备份口令至少需要 12 个字符" });
    }
    try {
      return reply.code(201).send(backups.create(parsed.data.passphrase));
    } catch (error) {
      return sendBackupFailure(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/backups/:id/download", async (request, reply) => {
    try {
      const { record, text } = backups.readEnvelope(request.params.id);
      reply.header("cache-control", "no-store");
      reply.header("content-type", "application/vnd.hearth.backup+json; charset=utf-8");
      reply.header("content-disposition", `attachment; filename="hearth-backup-${record.createdAt.slice(0, 10)}.hearth-backup"`);
      return reply.send(Buffer.from(text, "utf8"));
    } catch (error) {
      return sendBackupFailure(reply, error);
    }
  });

  const restore = async (operation: () => ReturnType<BackupService["restoreRecord"]>) => {
    const schedulerWasRunning = scheduler?.running ?? false;
    if (schedulerWasRunning) await scheduler?.stop();
    try {
      const result = operation();
      security.record(
        "backup.restored",
        null,
        null,
        `已从 schema ${result.schemaVersion} 加密归档恢复；来源实例 ${result.sourceInstanceId}`
      );
      return { ...result, schedulerStopped: schedulerWasRunning };
    } catch (error) {
      if (schedulerWasRunning && !security.state().killSwitch) {
        scheduler?.start();
        goals.start();
      }
      throw error;
    }
  };

  app.post<{ Params: { id: string } }>("/api/backups/:id/restore", async (request, reply) => {
    const parsed = restoreStoredBackupSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_BACKUP_RESTORE", message: "恢复口令至少需要 12 个字符" });
    }
    try {
      return await restore(() => backups.restoreRecord(request.params.id, parsed.data.passphrase));
    } catch (error) {
      return sendBackupFailure(reply, error);
    }
  });

  app.post("/api/backups/restore", { bodyLimit: 512 * 1024 * 1024 }, async (request, reply) => {
    const parsed = restoreBackupSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_BACKUP_RESTORE", message: "需要备份文件和至少 12 个字符的恢复口令" });
    }
    try {
      return await restore(() => backups.restoreUploadedEnvelope(parsed.data.envelope, parsed.data.passphrase));
    } catch (error) {
      return sendBackupFailure(reply, error);
    }
  });

  app.get("/api/backup", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return reply.code(410).send({
      error: "ENCRYPTED_BACKUP_REQUIRED",
      message: "明文数据库下载已停用。请使用设置中的加密备份功能。"
    });
  });

  const sendBackupFailure = (reply: FastifyReply, error: unknown) => {
    if (error instanceof BackupError) {
      return reply.code(error.statusCode).send({ error: error.code, message: error.message });
    }
    return reply.code(500).send({ error: "BACKUP_FAILED", message: "备份操作失败，请检查服务端日志" });
  };

  app.post("/api/tasks", async (request, reply) => {
    const parsed = createTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_INPUT",
        message: "任务参数不完整或格式不正确",
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message
        }))
      });
    }

    const input: CreateTaskInput = {};
    if (parsed.data.title !== undefined) input.title = parsed.data.title;
    if (parsed.data.goal !== undefined) input.goal = parsed.data.goal;
    if (parsed.data.textInput !== undefined) input.textInput = parsed.data.textInput;
    if (parsed.data.sourceItemIds !== undefined) input.sourceItemIds = parsed.data.sourceItemIds;
    if (parsed.data.executorId !== undefined) input.executorId = parsed.data.executorId;
    if (parsed.data.taskKind !== undefined) input.taskKind = parsed.data.taskKind;
    if (parsed.data.expectedOutputs !== undefined) input.expectedOutputs = parsed.data.expectedOutputs;
    if (parsed.data.permissions !== undefined) input.permissions = parsed.data.permissions;
    if (parsed.data.projectId !== undefined) input.projectId = parsed.data.projectId;
    if (parsed.data.mcpServerIds !== undefined) input.mcpServerIds = parsed.data.mcpServerIds;
    if (parsed.data.harnessVariantId !== undefined) input.harnessVariantId = parsed.data.harnessVariantId;

    try {
      const task = service.createTask(input);
      return reply.code(201).send(task);
    } catch (error) {
      if (error instanceof TaskInputSelectionError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      }
      throw error;
    }
  });

  app.patch<{ Params: { id: string } }>("/api/tasks/:id/organization", async (request, reply) => {
    const parsed = taskOrganizationSchema.safeParse(request.body ?? {});
    if (!parsed.success || (parsed.data.pinned === undefined && parsed.data.archived === undefined)) {
      return reply.code(400).send({ error: "INVALID_TASK_ORGANIZATION", message: "需要指定置顶或归档状态" });
    }
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    return service.setTaskOrganization(request.params.id, {
      ...(parsed.data.pinned === undefined ? {} : { pinned: parsed.data.pinned }),
      ...(parsed.data.archived === undefined ? {} : { archived: parsed.data.archived })
    });
  });

  app.get("/api/tasks", async () => ({ tasks: service.listTaskItems() }));

  app.get<{ Querystring: Record<string, string> }>("/api/trash", async (request, reply) => {
    const parsed = trashQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_TRASH_QUERY", message: "回收站筛选参数不正确" });
    const items = store.listTrash(parsed.data.kind ?? "all", parsed.data.olderThanDays ?? null);
    return { items, total: items.length };
  });

  app.post<{ Body: unknown }>("/api/trash/restore", async (request, reply) => {
    const parsed = trashSelectionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_TRASH_SELECTION", message: "请选择要恢复的对话或任务" });
    const selection = dedupeTrashSelection(parsed.data.items);
    for (const item of selection) {
      const record = item.kind === "conversation"
        ? store.getConversation(item.id, { includeDeleted: true })
        : store.getTask(item.id, { includeDeleted: true });
      if (!record || !record.deletedAt) {
        return reply.code(409).send({ error: "TRASH_ITEM_NOT_FOUND", message: "回收站中没有找到所选项目" });
      }
    }
    const restoredTaskIds = new Set<string>();
    const restoredConversationIds: string[] = [];
    for (const item of selection.filter((entry) => entry.kind === "conversation")) {
      const restored = store.restoreConversation(item.id);
      if (!restored) continue;
      restoredConversationIds.push(item.id);
      for (const taskId of restored.taskIds) restoredTaskIds.add(taskId);
    }
    for (const item of selection.filter((entry) => entry.kind === "task")) {
      if (restoredTaskIds.has(item.id)) continue;
      const restored = store.restoreTask(item.id);
      if (restored) restoredTaskIds.add(item.id);
    }
    return {
      restoredConversations: restoredConversationIds,
      restoredTasks: [...restoredTaskIds]
    };
  });

  app.post<{ Body: unknown }>("/api/trash/purge", async (request, reply) => {
    const parsed = trashSelectionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_TRASH_SELECTION", message: "请选择要彻底删除的对话或任务" });
    const selection = dedupeTrashSelection(parsed.data.items);
    for (const item of selection) {
      const record = item.kind === "conversation"
        ? store.getConversation(item.id, { includeDeleted: true })
        : store.getTask(item.id, { includeDeleted: true });
      if (!record || !record.deletedAt) {
        return reply.code(409).send({ error: "TRASH_ITEM_NOT_FOUND", message: "回收站中没有找到所选项目" });
      }
    }

    const conversationIds = selection.filter((item) => item.kind === "conversation").map((item) => item.id);
    const taskIds = new Set(selection.filter((item) => item.kind === "task").map((item) => item.id));
    const taskRecords = new Map<string, NonNullable<ReturnType<typeof store.getTask>>>();
    for (const conversationId of conversationIds) {
      for (const task of store.listTasks({ includeDeleted: true })) {
        if (task.conversationId === conversationId) {
          taskIds.add(task.id);
          taskRecords.set(task.id, task);
        }
      }
    }
    for (const taskId of taskIds) {
      const task = store.getTask(taskId, { includeDeleted: true });
      if (task) taskRecords.set(taskId, task);
    }

    const attachmentIds = new Set<string>();
    for (const conversationId of conversationIds) {
      for (const message of store.listChatMessages(conversationId)) {
        for (const attachment of message.attachments) attachmentIds.add(attachment.id);
      }
    }
    for (const taskId of taskIds) {
      for (const message of store.listChatMessagesByTaskId(taskId)) {
        for (const attachment of message.attachments) attachmentIds.add(attachment.id);
      }
    }

    const purgedTaskIds = new Set<string>();
    let purgedConversations = 0;
    for (const conversationId of conversationIds) {
      const purged = store.purgeConversation(conversationId);
      purgedConversations += 1;
      for (const taskId of purged) purgedTaskIds.add(taskId);
    }
    for (const taskId of taskIds) {
      if (store.purgeTask(taskId)) purgedTaskIds.add(taskId);
    }
    for (const task of taskRecords.values()) removeManagedTaskPaths(task, options.dataDir ?? DATA_DIR);

    const inUse = new Set(store.listAttachmentIdsInUse());
    let removedAttachments = 0;
    for (const attachmentId of attachmentIds) {
      if (inUse.has(attachmentId)) continue;
      const path = findStoredAttachment(attachmentRoot, attachmentId);
      if (!path) continue;
      rmSync(path, { force: true });
      removedAttachments += 1;
    }
    return {
      purgedConversations,
      purgedTasks: purgedTaskIds.size,
      removedAttachments
    };
  });

  app.get("/api/artifacts", async () => {
    const titles = service.taskTitles();
    return {
      artifacts: store.listAllArtifacts().map((artifact) => ({
        id: artifact.id,
        taskId: artifact.taskId,
        runId: artifact.runId,
        relativePath: artifact.relativePath,
        mimeType: artifact.mimeType,
        sha256: artifact.sha256,
        bytes: artifact.bytes,
        createdAt: artifact.createdAt,
        taskTitle: titles.get(artifact.taskId) ?? "未命名任务"
      }))
    };
  });

  app.get<{ Querystring: Record<string, string> }>("/api/runs", async (request, reply) => {
    const parsed = runQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    reply.header("cache-control", "no-store");
    return service.listRunItems(pageOptions(parsed.data));
  });

  app.get<{ Querystring: Record<string, string> }>("/api/approvals", async (request, reply) => {
    const parsed = approvalQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    reply.header("cache-control", "no-store");
    return service.listApprovalItems({ ...pageOptions(parsed.data), brief: parsed.data.brief === "1" });
  });

  app.get<{ Querystring: Record<string, string> }>("/api/effects", async (request, reply) => {
    const parsed = effectQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    reply.header("cache-control", "no-store");
    return service.listEffectItems(pageOptions(parsed.data));
  });

  app.get<{ Querystring: Record<string, string> }>("/api/reconcile", async (request, reply) => {
    const parsed = reconcileQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    reply.header("cache-control", "no-store");
    const items = reconcile.list(parsed.data.status);
    return { items, total: items.length };
  });

  app.post<{ Params: { id: string } }>("/api/reconcile/:id/check", async (request, reply) => {
    try {
      reply.header("cache-control", "no-store");
      return await reconcile.check(request.params.id);
    } catch (error) {
      return sendReconcileError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/reconcile/:id/resolve", async (request, reply) => {
    const parsed = reconcileResolveSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_RECONCILE_RESOLUTION", message: "请选择已提交、未执行或放弃，并填写核对说明。" });
    }
    try {
      return reconcile.resolveManually(request.params.id, parsed.data.resolution, parsed.data.note);
    } catch (error) {
      return sendReconcileError(reply, error);
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/reconcile/:id/task", async (request, reply) => {
    const parsed = reconcileTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_RECONCILE_TASK", message: "人工任务说明过长或格式不正确。" });
    }
    try {
      return reply.code(201).send(reconcile.createTask(request.params.id, parsed.data.note ?? ""));
    } catch (error) {
      return sendReconcileError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/tasks/:id/events", async (request, reply) => {
    const parsed = taskEventQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    reply.header("cache-control", "no-store");
    return service.eventWindow({
      limit: parsed.data.limit ?? DEFAULT_EVENT_LIMIT,
      afterSeq: parsed.data.after,
      beforeSeq: parsed.data.before,
      taskId: request.params.id,
      type: parsed.data.type
    });
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/turns", async (request, reply) => {
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    const runs = store.listRuns(request.params.id);
    const view = readTaskTurns(request.params.id, runs, WORKSPACE_DIR);
    const items = store.listContextItems(request.params.id, { limit: 1000 }).items.reverse();
    reply.header("cache-control", "no-store");
    return attachVerification(view, items);
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/rewind", async (request, reply) => {
    const task = store.getTask(request.params.id);
    if (!task) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    const parsed = rewindTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_REWIND", message: "回退参数不正确" });
    }
    const run = store.listRuns(task.id).find((item) => item.id === parsed.data.runId);
    if (!run) {
      return reply.code(404).send({ error: "RUN_NOT_FOUND", message: "运行不存在" });
    }
    try {
      const report = rewindTaskTurn({
        taskId: task.id,
        run,
        turn: parsed.data.turn,
        force: parsed.data.force === true,
        workspaceRoot: WORKSPACE_DIR
      });
      const event = store.appendEvent({
        type: "task.turn.rewound",
        taskId: task.id,
        runId: run.id,
        payload: report
      });
      service.bus.publish(event);
      const view = attachVerification(
        readTaskTurns(task.id, store.listRuns(task.id), WORKSPACE_DIR),
        store.listContextItems(task.id, { limit: 1000 }).items.reverse()
      );
      const turn = view.turns.find((item) => item.runId === run.id && item.turn === parsed.data.turn) ?? null;
      return { report, turn };
    } catch (error) {
      if (error instanceof TaskRewindError) {
        return reply.code(error.code === "TURN_NOT_FOUND" ? 404 : 409).send({ error: error.code, message: error.message });
      }
      throw error;
    }
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/browser", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    reply.header("cache-control", "no-store");
    return scheduler.browserStatus(request.params.id);
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/browser/takeover", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    const parsed = browserTakeoverSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_BROWSER_TAKEOVER", message: "接管参数不正确" });
    try {
      const result = await scheduler.takeoverBrowser(
        request.params.id,
        parsed.data.kind ?? "other",
        parsed.data.reason ?? "用户主动接管浏览器"
      );
      return { ...result, browser: await scheduler.browserStatus(request.params.id) };
    } catch (error) {
      return reply.code(409).send({ error: "BROWSER_TAKEOVER_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/browser/release", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    try {
      const result = await scheduler.releaseBrowser(request.params.id);
      return { ...result, browser: await scheduler.browserStatus(request.params.id) };
    } catch (error) {
      return reply.code(409).send({ error: "BROWSER_RELEASE_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/browser/connect", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    const parsed = browserConnectSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_BROWSER_CONNECT", message: "扩展连接参数不正确" });
    try {
      const session = await scheduler.connectBrowser(request.params.id, parsed.data.token, parsed.data.profileDirName);
      return { session, browser: await scheduler.browserStatus(request.params.id) };
    } catch (error) {
      return reply.code(409).send({ error: "BROWSER_CONNECT_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/browser/pause", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    const parsed = browserTakeoverSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_BROWSER_TAKEOVER", message: "接管参数不正确" });
    const result = await scheduler.takeoverBrowser(request.params.id, parsed.data.kind ?? "other", parsed.data.reason);
    return { ...result, browser: await scheduler.browserStatus(request.params.id) };
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/browser/resume", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    const result = await scheduler.releaseBrowser(request.params.id);
    return { ...result, browser: await scheduler.browserStatus(request.params.id) };
  });
  app.post<{ Params: { id: string } }>("/api/tasks/:id/browser/close", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    await scheduler.closeBrowser(request.params.id);
    return { closed: true };
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/browser/screenshot", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    const screenshot = await scheduler.browserScreenshot(request.params.id);
    if (!screenshot) return reply.code(404).send({ error: "BROWSER_NOT_OPEN", message: "当前任务没有打开的浏览器页面" });
    reply.header("cache-control", "no-store");
    reply.type("image/png");
    return screenshot;
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/browser/evidence", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    return { evidence: scheduler.browserEvidenceList(request.params.id) };
  });

  app.get<{ Params: { id: string; name: string } }>("/api/tasks/:id/browser/evidence/:name", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFFLINE", message: "调度器未启动" });
    const path = scheduler.browserEvidencePath(request.params.id, request.params.name);
    if (!path) return reply.code(404).send({ error: "EVIDENCE_NOT_FOUND", message: "证据不存在或已过期" });
    reply.header("cache-control", "private, max-age=3600");
    reply.type(path.endsWith(".png") ? "image/png" : "application/json");
    return readFileSync(path);
  });

  app.get<{ Querystring: Record<string, string> }>("/api/events/history", async (request, reply) => {
    const parsed = eventQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    reply.header("cache-control", "no-store");
    return service.eventWindow({
      limit: parsed.data.limit ?? DEFAULT_EVENT_LIMIT,
      afterSeq: parsed.data.after,
      beforeSeq: parsed.data.before,
      taskId: parsed.data.taskId,
      type: parsed.data.type
    });
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>("/api/tasks/:id/context", async (request, reply) => {
    const parsed = contextQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return invalidQuery(reply);
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    reply.header("cache-control", "no-store");
    return context.snapshot(request.params.id, {
      limit: parsed.data.limit ?? 50,
      beforeSeq: parsed.data.before ?? null
    });
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/delegations", async (request, reply) => {
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    reply.header("cache-control", "no-store");
    return { delegations: delegations.list(request.params.id) };
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/delegations", async (request, reply) => {
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    const parsed = createDelegationSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_DELEGATION",
        message: "委派参数不正确",
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
      });
    }
    try {
      const input: CreateDelegationInput = {
        parentTaskId: request.params.id,
        goalSlice: parsed.data.goalSlice,
        targetExecutor: parsed.data.targetExecutor,
        contextPackRef: parsed.data.contextPackRef,
        idempotencyKey: parsed.data.idempotencyKey
      };
      if (parsed.data.contextPack !== undefined) input.contextPack = parsed.data.contextPack;
      if (parsed.data.workspacePolicy !== undefined) input.workspacePolicy = parsed.data.workspacePolicy;
      if (parsed.data.toolPolicy !== undefined) input.toolPolicy = parsed.data.toolPolicy;
      if (parsed.data.networkPolicy !== undefined) input.networkPolicy = parsed.data.networkPolicy;
      if (parsed.data.budget !== undefined) {
        input.budget = {
          ...(parsed.data.budget.tokens !== undefined ? { tokens: parsed.data.budget.tokens } : {}),
          ...(parsed.data.budget.wallClockMs !== undefined ? { wallClockMs: parsed.data.budget.wallClockMs } : {}),
          ...(parsed.data.budget.maxSteps !== undefined ? { maxSteps: parsed.data.budget.maxSteps } : {})
        };
      }
      if (parsed.data.deadline !== undefined) input.deadline = parsed.data.deadline;
      if (parsed.data.resultSchemaRef !== undefined) input.resultSchemaRef = parsed.data.resultSchemaRef;
      if (parsed.data.requestedPermissions !== undefined) input.requestedPermissions = parsed.data.requestedPermissions;
      if (parsed.data.createChildTask !== undefined) input.createChildTask = parsed.data.createChildTask;
      return reply.code(201).send(delegations.create(input));
    } catch (error) {
      return sendDelegationFailure(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/delegations/:id", async (request, reply) => {
    const job = store.getDelegationJob(request.params.id);
    if (!job) return reply.code(404).send({ error: "DELEGATION_NOT_FOUND", message: "委派不存在" });
    reply.header("cache-control", "no-store");
    return job;
  });

  app.post<{ Params: { id: string } }>("/api/delegations/:id/verify", async (request, reply) => {
    const job = store.getDelegationJob(request.params.id);
    if (!job) return reply.code(404).send({ error: "DELEGATION_NOT_FOUND", message: "委派不存在" });
    const parsed = verifyDelegationSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_DELEGATION_VERIFICATION", message: "验收参数不正确" });
    }
    try {
      return delegations.verify(job.id, {
        parentTaskId: job.parentTaskId,
        verdict: parsed.data.verdict,
        summary: parsed.data.summary,
        evidenceRefs: parsed.data.evidenceRefs,
        checkedAt: parsed.data.checkedAt ?? new Date().toISOString()
      });
    } catch (error) {
      return sendDelegationFailure(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/delegations/:id/cancel", async (request, reply) => {
    const job = store.getDelegationJob(request.params.id);
    if (!job) return reply.code(404).send({ error: "DELEGATION_NOT_FOUND", message: "委派不存在" });
    const parsed = cancelDelegationSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_DELEGATION_CANCEL", message: "取消原因不正确" });
    }
    try {
      const cancelled = delegations.cancel(job.id, parsed.data.reason);
      if (scheduler && cancelled.childTaskId) scheduler.cancel(cancelled.childTaskId);
      return cancelled;
    } catch (error) {
      return sendDelegationFailure(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/delegations/:id/retry", async (request, reply) => {
    const job = store.getDelegationJob(request.params.id);
    if (!job) return reply.code(404).send({ error: "DELEGATION_NOT_FOUND", message: "委派不存在" });
    try {
      return delegations.retry(job.id);
    } catch (error) {
      return sendDelegationFailure(reply, error);
    }
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/handoffs", async (request, reply) => {
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    reply.header("cache-control", "no-store");
    return {
      state: context.getState(request.params.id),
      handoffs: context.listHandoffs(request.params.id)
    };
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/handoff", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    const parsed = confirmHandoffSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", message: "请指定要接管的目标执行器" });
    }
    try {
      const task = scheduler.confirmHandoff(request.params.id, parsed.data.executorId);
      const handoff = [...context.listHandoffs(request.params.id)].reverse().find((item) => item.status === "prepared") ?? null;
      return { task, handoff };
    } catch (error) {
      return reply.code(409).send({ error: "HANDOFF_NOT_ALLOWED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/context/settings", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return { settings: context.settings() };
  });

  app.get("/api/context/metrics", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return contextMetrics(service);
  });

  app.get("/api/context/metrics/prometheus", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    reply.type("text/plain; version=0.0.4; charset=utf-8");
    return contextMetricsPrometheus(contextMetrics(service));
  });

  app.get<{ Querystring: { limit?: string; offset?: string; name?: string; since?: string } }>("/api/observability/traces", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "observability:read");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    const limit = Number.parseInt(request.query.limit ?? "50", 10);
    const offset = Number.parseInt(request.query.offset ?? "0", 10);
    return observability.listTraces({
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
      ...(request.query.name ? { name: request.query.name } : {}),
      ...(request.query.since ? { since: request.query.since } : {})
    });
  });

  app.get("/api/observability/summary", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "observability:read");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    return { summary: observability.summary(), metrics: metrics.snapshot(), workers: workers.stats(), tenants: tenants.listTenants() };
  });

  app.get("/api/metrics/prometheus", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "observability:read");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    reply.header("cache-control", "no-store");
    reply.type("text/plain; version=0.0.4; charset=utf-8");
    return `${contextMetricsPrometheus(contextMetrics(service))}${metrics.render()}`;
  });

  app.get("/api/workers", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "observability:read");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    return { workers: workers.listWorkers(), jobs: workers.listJobs(), stats: workers.stats(), deadLetters: workers.deadLetterQueue() };
  });

  app.post<{ Body: { endpoint?: string; capacity?: number } }>("/api/workers", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "workers:write");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    const endpoint = request.body?.endpoint?.trim();
    if (!endpoint) return reply.code(400).send({ error: "ENDPOINT_REQUIRED", message: "worker endpoint 不能为空" });
    const worker = workers.register({ endpoint, ...(request.body?.capacity === undefined ? {} : { capacity: request.body.capacity }) });
    logger.info("worker.registered", { workerId: worker.id, endpoint, capacity: worker.capacity });
    return reply.code(201).send({ worker });
  });

  app.post<{ Params: { id: string } }>("/api/workers/:id/heartbeat", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "workers:write");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    try {
      return { worker: workers.heartbeat(request.params.id) };
    } catch (error) {
      return reply.code(404).send({ error: "WORKER_NOT_FOUND", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Body: { taskId?: string; payload?: Record<string, unknown> } }>("/api/workers/jobs", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "workers:write");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    const taskId = request.body?.taskId?.trim();
    if (!taskId) return reply.code(400).send({ error: "TASK_ID_REQUIRED", message: "taskId 不能为空" });
    return reply.code(201).send({ job: workers.enqueue(taskId, request.body?.payload ?? {}) });
  });

  app.post<{ Body: { workerId?: string } }>("/api/workers/leases", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "workers:write");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    const lease = workers.lease(request.body?.workerId);
    if (!lease) return reply.code(204).send();
    return { lease, job: workers.job(lease.jobId) };
  });

  app.post<{ Params: { jobId: string }; Body: { fencingToken?: number; error?: string } }>("/api/workers/leases/:jobId/complete", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "workers:write");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    const lease = workers.leaseFor(request.params.jobId);
    if (!lease) return reply.code(404).send({ error: "LEASE_NOT_FOUND", message: "租约不存在" });
    if (request.body?.fencingToken !== lease.fencingToken) return reply.code(409).send({ error: "STALE_LEASE", message: "fencing token 不匹配" });
    try {
      if (request.body?.error) {
        const job = workers.fail(lease, new Error(request.body.error));
        return { job };
      }
      workers.complete(lease);
      return { job: workers.job(request.params.jobId) };
    } catch (error) {
      return reply.code(409).send({ error: "STALE_LEASE", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get("/api/tenant/me", async (request, reply) => {
    try {
      const tenant = tenants.authorize(request.headers.authorization, "observability:read");
      return { tenant, usage: tenants.usageFor(tenant.tenantId) };
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
  });

  app.post<{ Body: { tenantId?: string; scopes?: TenantScope[] } }>("/api/tenant/tokens", async (request, reply) => {
    try {
      tenants.authorize(request.headers.authorization, "admin");
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
    const tenantId = request.body?.tenantId?.trim();
    const scopes = request.body?.scopes?.filter((scope): scope is TenantScope => ["observability:read", "workers:write", "runs:write", "admin"].includes(scope));
    if (!tenantId || !scopes?.length) return reply.code(400).send({ error: "TOKEN_INPUT_INVALID", message: "需要 tenantId 和 scopes" });
    try {
      return reply.code(201).send(tenants.issueToken(tenantId, scopes));
    } catch (error) {
      if (error instanceof TenantError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      throw error;
    }
  });

  app.patch("/api/context/settings", async (request, reply) => {
    const parsed = contextSettingsPatchSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", message: "上下文设置格式不正确" });
    }
    try {
      return { settings: context.updateSettings(parsed.data) };
    } catch (error) {
      return reply.code(400).send({ error: "INVALID_CONTEXT_SETTINGS", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete<{ Params: { id: string } }>("/api/tasks/:id/context", async (request, reply) => {
    if (!store.getTask(request.params.id)) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    }
    try {
      return context.deleteTaskContext(request.params.id);
    } catch (error) {
      return reply.code(409).send({ error: "CONTEXT_DELETE_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  const taskOverviews = new TaskOverviewService(store, (task) => modelSettingsForExecutor(task.executorId ?? "native"));
  app.post<{ Params: { id: string } }>("/api/tasks/:id/overview", async (request, reply) => {
    const task = store.getTask(request.params.id);
    if (!task) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    try { return await taskOverviews.get(task); }
    catch { return reply.code(503).send({ error: "TASK_OVERVIEW_UNAVAILABLE", message: "摘要暂不可用，请检查当前执行器的模型绑定后重试" }); }
  });

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>("/api/tasks/:id/system-context", async (request, reply) => {
    const record = readSystemContext(request.params.id);
    if (!record) {
      return reply.code(404).send({ error: "SYSTEM_CONTEXT_UNAVAILABLE", message: "暂无本轮系统上下文记录；任务下一次运行后会生成。" });
    }
    reply.header("cache-control", "no-store");
    if (request.query.format === "markdown") {
      reply.header("content-type", "text/markdown; charset=utf-8");
      return reply.send(renderSystemContextMarkdown(record));
    }
    return record;
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/security", async (request, reply) => {
    const task = store.getTask(request.params.id);
    if (!task) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    return taskSecurityView(task, store.listEvents(0, task.id));
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/elevate", async (request, reply) => {
    const task = store.getTask(request.params.id);
    if (!task) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    const parsed = elevateTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_ELEVATION", message: "提升参数不正确" });
    const target = parsed.data.profile;
    const current = permissionProfileForTask(task.permissions);
    if (PERMISSION_PROFILES.indexOf(target) <= PERMISSION_PROFILES.indexOf(current)) {
      return reply.code(409).send({ error: "NOT_AN_ELEVATION", message: "只能提升到更高的权限档位" });
    }
    if (task.status === "running") {
      return reply.code(409).send({ error: "TASK_RUNNING", message: "任务运行中不能修改权限；请先暂停或取消" });
    }
    if (parsed.data.confirmation !== task.id) {
      return reply.code(400).send({ error: "CONFIRMATION_MISMATCH", message: "确认文本必须与任务 ID 完全一致" });
    }
    if (target === "danger" && parsed.data.acknowledgeDanger !== true) {
      return reply.code(400).send({ error: "DANGER_NOT_ACKNOWLEDGED", message: "提升到 danger 必须显式确认完全权限风险" });
    }
    const networkHosts = parsed.data.networkHosts ?? task.networkHosts;
    if (target === "trusted" && networkHosts.length === 0) {
      return reply.code(400).send({ error: "TRUSTED_NEEDS_HOSTS", message: "trusted 档位至少需要一个网络白名单域名，否则请使用 workspace" });
    }
    const base = task.permissions ?? resolveTaskPermissions({
      defaultRoot: null,
      networkHosts: task.networkHosts
    });
    const next = resolveTaskPermissions({
      requested: {
        ...base,
        profile: target,
        sandboxMode: undefined,
        approvalMode: undefined,
        networkMode: undefined,
        fullAccess: target === "danger",
        networkHosts
      },
      defaultRoot: base.readRoots[0] ?? null,
      networkHosts
    });
    const previous = {
      profile: current,
      approvalMode: base.approvalMode,
      sandboxMode: base.sandboxMode,
      networkMode: base.networkMode,
      fullAccess: base.fullAccess
    };
    service.updateTask(task.id, { permissions: next });
    const event = store.appendEvent({
      type: "task.permissions.elevated",
      taskId: task.id,
      payload: {
        from: previous,
        to: {
          profile: next.profile,
          approvalMode: next.approvalMode,
          sandboxMode: next.sandboxMode,
          networkMode: next.networkMode,
          fullAccess: next.fullAccess
        },
        reason: parsed.data.reason ?? "",
        approvedBy: "operator",
        approvedAt: new Date().toISOString()
      }
    });
    const updated = store.getTask(task.id);
    if (!updated) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    return reply.code(200).send({ ...taskSecurityView(updated, store.listEvents(0, updated.id)), elevationEvent: event });
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id", async (request, reply) => {
    const view = service.view(request.params.id);
    if (!view) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    return {
      ...view,
      recovery: scheduler?.recoveryStatus(request.params.id) ?? null
    };
  });

  app.delete<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id", async (request, reply) => {
    const task = store.getTask(request.params.id);
    if (!task) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    const parsed = deleteTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_DELETE_REQUEST", message: "删除参数不正确" });
    if (task.status === "running" && !parsed.data.cancelRunning) {
      return reply.code(409).send({
        error: "TASK_RUNNING",
        message: "任务正在运行，请确认取消后再移入回收站",
        runningTaskIds: [task.id]
      });
    }
    if (task.status === "running" && parsed.data.cancelRunning) {
      if (scheduler) scheduler.cancel(task.id);
      else service.updateTask(task.id, {
        status: "cancelled", currentRunId: task.currentRunId, nextAction: null, error: null
      }, task.currentRunId ?? undefined);
    }
    if (scheduler) await scheduler.closeBrowser(task.id);
    store.softDeleteTask(task.id);
    return reply.code(204).send();
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/follow-ups", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    return { followUps: store.listTaskFollowUps(request.params.id) };
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/git", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    try {
      return await taskGit.view(request.params.id);
    } catch (error) {
      if (error instanceof GitViewError) return reply.code(error.statusCode).send({ error: "GIT_VIEW_FAILED", message: error.message });
      return reply.code(500).send({ error: "GIT_VIEW_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/worktree", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    return { worktree: worktrees.view(request.params.id) };
  });

  app.get<{ Params: { id: string } }>("/api/tasks/:id/merge/preview", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    const view = worktrees.view(request.params.id);
    if (!view) return reply.code(404).send({ error: "WORKTREE_NOT_FOUND", message: "任务没有 Worktree" });
    if (!view.available) return reply.code(409).send({ error: "WORKTREE_UNAVAILABLE", message: view.error ?? "Worktree 不可用" });
    try {
      const diff = worktreeDiff(view.path, view.baseSha);
      return { worktree: view, ...diff };
    } catch (error) {
      return reply.code(409).send({ error: "MERGE_PREVIEW_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: { acceptance?: string[]; targetBranch?: string; strategy?: "merge" | "cherry-pick" } }>("/api/tasks/:id/merge", async (request, reply) => {
    const task = store.getTask(request.params.id);
    if (!task) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    const view = worktrees.view(request.params.id);
    if (!view) return reply.code(404).send({ error: "WORKTREE_NOT_FOUND", message: "任务没有 Worktree" });
    if (!view.available) return reply.code(409).send({ error: "WORKTREE_UNAVAILABLE", message: view.error ?? "Worktree 不可用" });
    const project = store.getLocalProject(view.projectId);
    if (!project) return reply.code(404).send({ error: "PROJECT_NOT_FOUND", message: "项目不存在" });
    const acceptance = Array.isArray(request.body?.acceptance)
      ? request.body.acceptance.filter((command): command is string => typeof command === "string" && command.trim().length > 0).slice(0, 8)
      : [];
    if (acceptance.some((command) => command.length > 500)) {
      return reply.code(400).send({ error: "ACCEPTANCE_TOO_LONG", message: "验收命令过长" });
    }
    try {
      const receipt = persistReceipt(mergeWorktree({
        projectPath: project.path,
        worktreePath: view.path,
        branch: view.branch,
        baseSha: view.baseSha,
        targetBranch: request.body?.targetBranch || project.defaultBranch,
        taskId: task.id,
        acceptance,
        ...(request.body?.strategy === "cherry-pick" ? { strategy: "cherry-pick" } : {}),
        receiptDir: join(WORKSPACE_DIR, "merge-receipts")
      }), join(WORKSPACE_DIR, "merge-receipts"));
      logger.info("team.merge", { taskId: task.id, status: receipt.status, mergeCommit: receipt.mergeCommit });
      return reply.code(200).send(receipt);
    } catch (error) {
      return reply.code(409).send({ error: "MERGE_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete<{ Params: { id: string } }>("/api/tasks/:id/worktree", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    try {
      return worktrees.cleanup(request.params.id);
    } catch (error) {
      return sendWorktreeError(reply, error);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { scope?: string; path?: string } }>("/api/tasks/:id/git/diff", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    const scope = request.query.scope === "branch" ? "branch" : request.query.scope === "working" || !request.query.scope ? "working" : null;
    if (!scope) return reply.code(400).send({ error: "INVALID_SCOPE", message: "diff 范围只能是 working 或 branch" });
    try {
      return await taskGit.diff(request.params.id, scope, request.query.path ?? null);
    } catch (error) {
      if (error instanceof GitViewError) return reply.code(error.statusCode).send({ error: "GIT_DIFF_FAILED", message: error.message });
      return reply.code(500).send({ error: "GIT_DIFF_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string; fromHead?: string } }>("/api/tasks/:id/git/file", async (request, reply) => {
    if (!store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!request.query.path) return reply.code(400).send({ error: "PATH_REQUIRED", message: "需要提供文件路径" });
    try {
      return await taskGit.file(request.params.id, request.query.path, request.query.fromHead === "true");
    } catch (error) {
      if (error instanceof GitViewError) return reply.code(error.statusCode).send({ error: "GIT_FILE_FAILED", message: error.message });
      return reply.code(500).send({ error: "GIT_FILE_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/follow-ups", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    const parsed = taskFollowUpSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_INPUT", message: "补充信息格式不正确" });
    try {
      return scheduler.addFollowUp(request.params.id, parsed.data.content, parsed.data.mode);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(message.includes("不存在") ? 404 : 409).send({ error: "FOLLOW_UP_REJECTED", message });
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/confirm-waiting", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    const parsed = taskConfirmWaitingSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_INPUT", message: "确认内容格式不正确" });
    try {
      return scheduler.confirmWaitingInput(request.params.id, parsed.data.note);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(message.includes("不存在") ? 404 : 409).send({ error: "CONFIRM_REJECTED", message });
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/todos", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    const parsed = taskTodosSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_INPUT", message: "清单格式不正确" });
    try {
      return scheduler.applyTodoEdits(request.params.id, parsed.data.todos);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return reply.code(message.includes("不存在") ? 404 : 409).send({ error: "TODOS_REJECTED", message });
    }
  });

  app.patch<{ Params: { id: string; followUpId: string }; Body: unknown }>("/api/tasks/:id/follow-ups/:followUpId", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    const parsed = taskFollowUpPatchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_INPUT", message: "补充信息格式不正确" });
    try {
      return scheduler.updateFollowUp(request.params.id, request.params.followUpId, parsed.data.content);
    } catch (error) {
      return reply.code(409).send({ error: "FOLLOW_UP_NOT_EDITABLE", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.delete<{ Params: { id: string; followUpId: string } }>("/api/tasks/:id/follow-ups/:followUpId", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    try {
      return scheduler.cancelFollowUp(request.params.id, request.params.followUpId);
    } catch (error) {
      return reply.code(409).send({ error: "FOLLOW_UP_NOT_DELETABLE", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: { message?: string } | undefined }>("/api/tasks/:id/retry", async (request, reply) => {
    if (!service.store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    const parsed = retryTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_INPUT", message: "补充说明格式不正确" });
    try {
      return scheduler.retry(request.params.id, parsed.data.message);
    } catch (error) {
      if (error instanceof TaskNotFoundError) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: error.message });
      return reply.code(409).send({ error: "RETRY_NOT_ALLOWED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: unknown }>("/api/tasks/:id/budget/extend", async (request, reply) => {
    if (!service.store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    try {
      const parsed = z.object({ executionMode: z.enum(["standard", "deep"]).optional() }).strict().safeParse(request.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: "INVALID_BUDGET_REQUEST", message: "预算操作参数不正确" });
      return scheduler.extendBudget(request.params.id, parsed.data.executionMode);
    } catch (error) {
      if (error instanceof TaskNotFoundError) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: error.message });
      return reply.code(409).send({ error: "BUDGET_EXTEND_NOT_ALLOWED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/cancel", async (request, reply) => {
    if (!service.store.getTask(request.params.id)) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    try {
      const task = scheduler.cancel(request.params.id);
      return task;
    } catch (error) {
      return reply.code(404).send({ error: "TASK_NOT_FOUND", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/pause", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    try {
      return await scheduler.pause(request.params.id);
    } catch (error) {
      return reply.code(409).send({ error: "PAUSE_NOT_ALLOWED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/tasks/:id/resume", async (request, reply) => {
    if (!scheduler) return reply.code(503).send({ error: "SCHEDULER_OFF", message: "执行器未启动" });
    const parsed = resumeTaskSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_RESUME_REFERENCE", message: "继续任务需要有效的检查点引用" });
    }
    try {
      return scheduler.resumePaused(request.params.id, parsed.data.resume, {
        ...(parsed.data.acknowledge !== undefined ? { acknowledge: parsed.data.acknowledge } : {}),
        ...(parsed.data.note !== undefined ? { note: parsed.data.note } : {})
      });
    } catch (error) {
      if (error instanceof RecoveryReconcileRequiredError) {
        return reply.code(409).send({
          error: error.code,
          message: error.message,
          reasons: error.reasons
        });
      }
      return reply.code(409).send({ error: "RESUME_NOT_ALLOWED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Querystring: { conversationId?: string } }>("/api/task-proposals", async (request) => ({
    proposals: service.store.listTaskProposals(request.query.conversationId)
  }));

  app.post<{ Params: { id: string } }>("/api/task-proposals/:id/confirm", async (request, reply) => {
    const parsed = confirmTaskProposalSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_PROPOSAL_CONFIRMATION", message: "任务确认参数不正确" });
    }
    try {
      const available = {} as Record<ExecutorId, boolean>;
      for (const id of EXECUTOR_IDS) available[id] = executorHealth(id).canRun;
      const result = service.confirmTaskProposal(request.params.id, available, parsed.data);
      scheduler?.kick();
      return result;
    } catch (error) {
      if (error instanceof TaskProposalNotFoundError) return reply.code(404).send({ error: "PROPOSAL_NOT_FOUND", message: error.message });
      return reply.code(409).send({ error: "PROPOSAL_NOT_CONFIRMABLE", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/task-proposals/:id/reject", async (request, reply) => {
    try {
      return service.rejectTaskProposal(request.params.id);
    } catch (error) {
      if (error instanceof TaskProposalNotFoundError) return reply.code(404).send({ error: "PROPOSAL_NOT_FOUND", message: error.message });
      return reply.code(409).send({ error: "PROPOSAL_NOT_REJECTABLE", message: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string } }>("/api/approvals/:id/decide", async (request, reply) => {
    const parsed = decideApprovalSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_DECISION", message: "需要明确批准或拒绝，并提交当前审批参数哈希" });
    }
    try {
      const result = await approvals.decide(request.params.id, parsed.data.decision, parsed.data.parameterHash);
      if (result.effect?.status === "succeeded" && result.task.status === "recoverable"
        && store.listTaskFollowUps(result.task.id, "queued").length > 0) {
        try {
          scheduler?.resumeFollowUp(result.task.id);
        } catch {
          // The user can resume the queued follow-up from the task page.
        }
      }
      return result;
    } catch (error) {
      if (error instanceof ApprovalError) {
        const status = error.code === "APPROVAL_NOT_FOUND" ? 404 : error.code === "APPROVAL_EXPIRED" ? 410 : 409;
        return reply.code(status).send({ error: error.code, message: error.message });
      }
      if (error instanceof SecurityError) {
        return reply.code(error.statusCode).send({ error: error.code, message: error.message });
      }
      return reply.code(500).send({ error: "APPROVAL_FAILED", message: error instanceof Error ? error.message : String(error) });
    }
  });

  // 工具结果图片预览：只允许读取任务输出目录内的图片，路径不能越界。
  app.get<{ Params: { id: string }; Querystring: { path?: string } }>("/api/tasks/:id/tool-image", async (request, reply) => {
    const task = store.getTask(request.params.id);
    if (!task) return reply.code(404).send({ error: "TASK_NOT_FOUND", message: "任务不存在" });
    const requested = typeof request.query.path === "string" ? request.query.path.trim() : "";
    if (!requested) return reply.code(400).send({ error: "IMAGE_PATH_REQUIRED", message: "缺少图片路径" });
    const outputRoot = resolve(task.outputDir);
    const target = resolve(outputRoot, requested);
    const mimeTypes: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
    const mimeType = mimeTypes[extname(target).toLowerCase()];
    if (!mimeType) return reply.code(415).send({ error: "IMAGE_TYPE_UNSUPPORTED", message: "仅支持预览图片文件" });
    if (!isPathInside(outputRoot, target) || !existsSync(target)) {
      return reply.code(404).send({ error: "IMAGE_NOT_FOUND", message: "图片不存在或不在任务输出目录内" });
    }
    reply.header("content-type", mimeType);
    reply.header("cache-control", "private, max-age=300");
    reply.header("x-content-type-options", "nosniff");
    return reply.send(readFileSync(target));
  });

  app.get<{ Params: { id: string; artifactId: string } }>("/api/tasks/:id/artifacts/:artifactId", async (request, reply) => {
    const artifact = store.getArtifact(request.params.artifactId);
    if (!artifact || artifact.taskId !== request.params.id) {
      return reply.code(404).send({ error: "ARTIFACT_NOT_FOUND", message: "产物不存在" });
    }
    if (!isPathInside(REPO_ROOT, artifact.absolutePath) || !existsSync(artifact.absolutePath)) {
      return reply.code(410).send({ error: "ARTIFACT_UNAVAILABLE", message: "产物文件已不可用" });
    }
    reply.header("content-type", artifact.mimeType);
    reply.header("content-disposition", `inline; filename*=UTF-8''${encodeURIComponent(basename(artifact.absolutePath))}`);
    return reply.send(readFileSync(artifact.absolutePath));
  });

  // 另存到：把任务产物复制到用户选择的本地目录（桌面/任意位置）。
  // 执行器写入仍被限制在任务工作区，这是用户主动导出文件的正规通道。
  app.post<{ Params: { id: string; artifactId: string }; Body: { destination?: string } }>(
    "/api/tasks/:id/artifacts/:artifactId/export",
    async (request, reply) => {
      const artifact = store.getArtifact(request.params.artifactId);
      if (!artifact || artifact.taskId !== request.params.id) {
        return reply.code(404).send({ error: "ARTIFACT_NOT_FOUND", message: "产物不存在" });
      }
      if (!isPathInside(REPO_ROOT, artifact.absolutePath) || !existsSync(artifact.absolutePath)) {
        return reply.code(410).send({ error: "ARTIFACT_UNAVAILABLE", message: "产物文件已不可用" });
      }
      const destination = typeof request.body?.destination === "string" ? request.body.destination.trim() : "";
      if (!destination) {
        return reply.code(400).send({ error: "EXPORT_DESTINATION_REQUIRED", message: "请选择保存位置" });
      }
      const targetDir = resolve(destination);
      if (!isAbsolute(targetDir)) {
        return reply.code(400).send({ error: "EXPORT_DESTINATION_INVALID", message: "保存位置必须是绝对路径" });
      }
      const serverDir = dirname(fileURLToPath(import.meta.url));
      if (isPathInside(serverDir, targetDir)) {
        return reply.code(400).send({ error: "EXPORT_DESTINATION_INVALID", message: "不能保存到应用运行目录" });
      }
      mkdirSync(targetDir, { recursive: true });
      const target = join(targetDir, basename(artifact.absolutePath));
      copyFileSync(artifact.absolutePath, target);
      return { path: target, bytes: artifact.bytes };
    }
  );

  app.get<{ Querystring: { after?: string; taskId?: string } }>("/api/events", async (request, reply) => {
    // 默认只推送连接之后的新事件，避免每次打开应用都把全部历史重放一遍（旧库已有十几万条事件）。
    // 需要补历史时显式传 after；浏览器断线重连会自动带上 Last-Event-ID，同样从断点续传。
    const headerCursor = request.headers["last-event-id"];
    const lastEventId = Array.isArray(headerCursor) ? headerCursor[0] : headerCursor;
    const afterSeq = request.query.after !== undefined
      ? parseAfterSeq(request.query.after)
      : lastEventId
        ? parseAfterSeq(lastEventId) ?? store.latestEventSeq()
        : store.latestEventSeq();
    if (afterSeq === null) {
      return reply.code(400).send({ error: "INVALID_CURSOR", message: "after 必须是非负整数" });
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no"
    });
    reply.raw.flushHeaders();

    let closed = false;
    let ready = false;
    let lastSeq = afterSeq;
    const buffered: EventEnvelope[] = [];
    const taskId = request.query.taskId;

    const writeEvent = (event: EventEnvelope) => {
      if (closed || (taskId && event.taskId !== taskId)) return;
      if (!ready) {
        buffered.push(event);
        return;
      }
      if (event.seq <= lastSeq) return;
      lastSeq = event.seq;
      reply.raw.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    const unsubscribe = service.bus.subscribe(writeEvent);
    for (const event of store.listEvents(afterSeq, taskId)) writeEvent(event);
    ready = true;
    for (const event of buffered.splice(0)) writeEvent(event);

    const heartbeat = setInterval(() => {
      if (!closed) reply.raw.write(": heartbeat\n\n");
    }, 15_000);

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
    };
    reply.raw.on("close", cleanup);
    reply.raw.on("error", cleanup);
    request.raw.socket.on("close", cleanup);
    return reply;
  });

  const hasWeb = options.serveWeb !== false && existsSync(join(WEB_DIST, "index.html"));
  if (hasWeb) await app.register(fastifyStatic, { root: WEB_DIST });

  if (options.startScheduler) {
    if (!security.state().killSwitch && scheduler) {
      goals.recoverOnBoot();
      plans.recoverOnBoot();
      scheduler.start();
      goals.start();
    } else {
      options.hostKernel?.ready();
    }
  }

  app.setNotFoundHandler((request, reply) => {
    if (hasWeb && request.method === "GET" && !request.url.startsWith("/api/")) {
      return reply.sendFile("index.html");
    }
    return reply.code(404).send({ error: "NOT_FOUND", message: "没有找到这个页面" });
  });

  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    reply.code(500).send({ error: "INTERNAL_ERROR", message: "Hearth 处理请求时遇到问题" });
  });

  return app;
}

function sendDelegationFailure(reply: FastifyReply, error: unknown) {
  if (error instanceof DelegationError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  if (error instanceof SandboxError) {
    return reply.code(error.statusCode).send({
      error: error.code,
      message: error.message,
      failureClass: error.failureClass
    });
  }
  throw error;
}

function parseAfterSeq(value: string | undefined): number | null {
  if (value === undefined || value === "") return 0;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function pageOptions(query: {
  taskId?: string | undefined;
  status?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}): PageOptions {
  const options: PageOptions = { limit: query.limit ?? DEFAULT_LIST_LIMIT, offset: query.offset ?? 0 };
  if (query.taskId !== undefined) options.taskId = query.taskId;
  if (query.status !== undefined) options.status = query.status;
  return options;
}

function invalidQuery(reply: FastifyReply) {
  return reply.code(400).send({ error: "INVALID_QUERY", message: "分页参数不正确" });
}

function sendReconcileError(reply: FastifyReply, error: unknown) {
  if (error instanceof ReconcileError) {
    return reply.code(error.code === "RECONCILE_NOT_FOUND" ? 404 : 409).send({ error: error.code, message: error.message });
  }
  throw error;
}

function sendSourceError(reply: FastifyReply, error: unknown) {
  if (error instanceof SourceRegistryError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

function sendScheduleError(reply: FastifyReply, error: unknown) {
  if (error instanceof ScheduleError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

function definedObject(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function sendMemoryError(reply: FastifyReply, error: unknown) {
  if (error instanceof MemoryError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

function sendProjectError(reply: FastifyReply, error: unknown) {
  if (error instanceof ProjectError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

function sendWorktreeError(reply: FastifyReply, error: unknown) {
  if (error instanceof WorktreeError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

function sendDesktopError(reply: FastifyReply, error: unknown) {
  if (error instanceof DesktopError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

function sendModelRegistryError(reply: FastifyReply, error: unknown) {
  if (error instanceof ModelRegistryError) {
    return reply.code(error.code === "MODEL_PROFILE_NOT_FOUND" ? 404 : 400).send({ error: error.code, message: error.message });
  }
  throw error;
}

function sendMcpServerError(reply: FastifyReply, error: unknown) {
  if (error instanceof McpServerError || error instanceof McpRegistryError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

function bearerToken(value: string | string[] | undefined): string {
  const header = headerValue(value);
  if (!header.startsWith("Bearer ")) throw new DesktopError("DEVICE_UNAUTHORIZED", "缺少设备令牌", 401);
  return header.slice(7).trim();
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function isPathInside(root: string, candidate: string): boolean {
  const normalizedRoot = root.replace(/[\\/]+$/, "");
  return candidate === normalizedRoot || candidate.startsWith(`${normalizedRoot}\\`) || candidate.startsWith(`${normalizedRoot}/`);
}

type TrashSelectionItem = { kind: "conversation" | "task"; id: string };

function dedupeTrashSelection(items: TrashSelectionItem[]): TrashSelectionItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function findStoredAttachment(root: string, id: string): string | null {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  try {
    for (const name of readdirSync(root)) {
      if (name.startsWith(`${id}.`)) return join(root, name);
    }
  } catch {
    return null;
  }
  return null;
}

function removeManagedTaskPaths(task: TaskRecord, dataDir: string): void {
  const workspaceTaskRoot = join(dataDir, "workspaces", "tasks", task.id);
  const managedArtifactRoots = new Set([
    resolve(dataDir, "artifacts", task.id),
    resolve(ARTIFACT_DIR, task.id)
  ]);
  const outputRoot = resolve(REPO_ROOT, task.outputDir);
  rmSync(workspaceTaskRoot, { recursive: true, force: true });
  for (const root of managedArtifactRoots) {
    rmSync(root, { recursive: true, force: true });
  }
  if (managedArtifactRoots.has(outputRoot)) rmSync(outputRoot, { recursive: true, force: true });
}

function readStoragePruneReport(): unknown {
  const path = join(DATA_DIR, "storage-prune.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}
