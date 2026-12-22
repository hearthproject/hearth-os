import { TaskOverviewService } from "./task-overview.ts";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyReply } from "fastify";
import type { EventEnvelope, ExecutorHealth, ExecutorId, ExecutorView, TaskRecord } from "@hearth/core";
import { APPROVAL_MODES, APPROVAL_STATUSES, AUTONOMY_LEVELS, DELEGATION_WORKSPACE_POLICIES, DEVICE_CAPABILITY_KINDS, EFFECT_STATUSES, MCP_TRANSPORTS, MEMORY_CONFIDENCES, MEMORY_KINDS, MEMORY_ORIGINS, MEMORY_RETENTIONS, MEMORY_SENSITIVITIES, MEMORY_TAINT_STATES, MEMORY_TIERS, MEMORY_TRUST_LEVELS, RECONCILE_STATUSES, RUN_STATUSES, SOURCE_KINDS, TRIGGER_KINDS, resolveTaskPermissions } from "@hearth/core";
import { HearthStore, type PageOptions } from "@hearth/eventlog";
import { installBackgroundTaskRegistry } from "./background-tasks.ts";
import { loadCodexProfile, runCodex } from "@hearth/codex-executor";
import { z } from "zod";
import { ARTIFACT_DIR, ATTACHMENT_DIR, BACKUP_DIR, BROWSER_RECIPE_DIR, CODEX_HOME_DIR, CONTEXT_BLOB_DIR, DATA_DIR, DB_PATH, DEVICE_FRAME_DIR, DOSSIER_DIR, DSH_HOME_DIR, EXECUTOR_HOME_DIR, EXECUTOR_SETTINGS_PATH, HANDOFF_DIR, LIBRARY_MODEL_DIR, MASTER_KEY_PATH, MODEL_SETTINGS_PATH, REPO_ROOT, SKILL_DIR, SOURCE_CONTENT_DIR, SUPERVISION_PATH, WEB_DIST, WORKSPACE_DIR, WORKSTYLE_PATH } from "./config.ts";
import { expandRefTool } from "./scheduler/runtime-events.ts";
import type { DomainToolSources } from "./plugin-domain-tools.ts";
import { attachCreationContinuity } from "./plugin-creation-continuity.ts";
import { registerChatRoutes } from "./chat-routes.ts";
import { EvidenceStore } from "./evidence/store.ts";
import { PricingRegistry } from "./evidence/pricing.ts";
import { EvidenceService } from "./evidence/service.ts";
import { ReplayService } from "./evidence/replay.ts";
import { registerEvidenceRoutes } from "./evidence/routes.ts";
import { registerEvalApi } from "./evidence/eval-api.ts";
import { BASELINE_VARIANT, variantById } from "./evidence/variant.ts";
import { ReconcileError, ReconcileService } from "./reconcile.ts";
import { GitHubReconciler } from "./github-reconciler.ts";
import { ExecutorSettingsStore } from "./executor-settings.ts";
import { clearExecutorHealthCache, executorHealth as readExecutorHealth, executorRuntimeSettings, probeExecutor } from "./executor-runtime.ts";
import { findCodexBinary, installDshTeamRuntime, installExecutorRuntime, type ExecutorInstallProgress } from "./executor-installer.ts";
import { clearTeamCapabilityCache, teamCapabilityFor } from "./team-capability.ts";
import { applyExecutorModelReadiness } from "./executor-readiness.ts";
import { listExecutors } from "./executors.ts";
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
import { ShutdownCoordinator } from "./shutdown.ts";
import { runNativeTask, type NativeRunOptions, type NativeRunResult } from "./native-executor.ts";
import { ObservabilityService } from "./observability/tracing.ts";
import { MetricsRegistry } from "./observability/metrics.ts";
import { rateLimitFromEnv, type RateLimitOptions } from "./rate-limit.ts";
import { StructuredLogger } from "./observability/logger.ts";
import { TenantError, TenantRegistry, type TenantScope } from "./tenants/quota.ts";
import { WorkerRegistry } from "./workers/registry.ts";
import { readSystemContext, renderSystemContextMarkdown } from "./system-context-registry.ts";
import type { HostKernel } from "./host-kernel.ts";
import { GitViewError, TaskGitService } from "./task-git.ts";
import { TaskLeaseService } from "./leases.ts";
import { attachVerification, readTaskTurns, rewindTaskTurn, TaskRewindError } from "./task-history.ts";
import { HearthTempDirError } from "@hearth/agent-runtime";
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
import { agentToolForContribution } from "./plugin-tool-bridge.ts";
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

import { awaitToolDecision } from "./app/tool-decision.ts";
import { createTaskSchema, createProjectSchema, updateProjectSchema, mcpEnvSchema, mcpHeadersSchema, createMcpServerSchema, updateMcpServerSchema, mcpRegistryQuerySchema, installRegistryMcpSchema, callMcpToolSchema, confirmTaskProposalSchema, retryTaskSchema, resumeTaskSchema, taskFollowUpSchema, taskFollowUpPatchSchema, taskConfirmWaitingSchema, taskTodosSchema, rewindTaskSchema, contextQuerySchema, confirmHandoffSchema, delegationPermissionsSchema, createDelegationSchema, verifyDelegationSchema, cancelDelegationSchema, contextSettingsPatchSchema, modelProtocolEnum, createModelProfileSchema, updateModelProfileSchema, chatProfileSchema, executorModelBindingSchema, memorySourceSchema, createMemorySchema, correctMemorySchema, memorySettingsSchema, memorySensitiveSchema, memoryRecallSchema, memoryCaptureSchema, memoryConsolidationSchema, memoryForgetSourceSchema, memoryConflictResolveSchema, taskOrganizationSchema, deleteTaskSchema, trashQuerySchema, trashSelectionSchema, killSwitchSchema, optionalExecutorText, executorSettingsSchema, scheduleSchema, schedulePatchSchema, createBackupSchema, restoreBackupSchema, restoreStoredBackupSchema, onboardingCompleteSchema, imWechatSettingsSchema, suggestionActionSchema, suggestionSnoozeSchema, decideApprovalSchema, browserTakeoverSchema, browserConnectSchema, createSourceSchema, readSourceSchema, pairingStartSchema, capabilityApprovalSchema, createDesktopSessionSchema, desktopObservationRequestSchema, desktopActionSchema, commandResultSchema, observationSchema, sourceItemQuerySchema, listQuerySchema, runQuerySchema, approvalQuerySchema, effectQuerySchema, reconcileQuerySchema, reconcileResolveSchema, reconcileTaskSchema, seqParam, eventQuerySchema, taskEventQuerySchema, DEFAULT_LIST_LIMIT, DEFAULT_EVENT_LIMIT } from "./app/schemas.ts";
import { LOOPBACK_HOSTS, sendDelegationFailure, parseAfterSeq, pageOptions, invalidQuery, sendReconcileError, sendSourceError, sendScheduleError, definedObject, sendMemoryError, sendProjectError, sendWorktreeError, sendDesktopError, sendModelRegistryError, sendMcpServerError, bearerToken, headerValue, isLoopbackOrigin, isPathInside, dedupeTrashSelection, findStoredAttachment, removeManagedTaskPaths, readStoragePruneReport } from "./app/helpers.ts";
import { registerRoutesA } from "./app/routes-a.ts";
import { registerRoutesB } from "./app/routes-b.ts";
import { registerRoutesC } from "./app/routes-c.ts";
import { registerRoutesD } from "./app/routes-d.ts";
import { PluginHost } from "./plugin-host.ts";
import { PluginAutomationService } from "./plugin-automations.ts";
import { PluginTaskService } from "./plugin-task-service.ts";
import { registerPluginRoutes } from "./plugin-routes.ts";

export interface BuildServerOptions {
  store?: HearthStore;
  hostKernel?: HostKernel;
  logger?: boolean;
  serveWeb?: boolean;
  startScheduler?: boolean;
  startMaintenance?: boolean;
  /** Per-phase budget for the ordered shutdown pipeline. */
  shutdownTimeoutMs?: number;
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
  rateLimit?: RateLimitOptions;
}

export async function buildServer(options: BuildServerOptions = {}) {
  const ownsStore = !options.store;
  const store = options.store ?? new HearthStore(DB_PATH);
  const persistedTempDir = store.getAppSetting("runtime.tempDir")?.trim();
  if (persistedTempDir && !process.env.HEARTH_TEMP_DIR?.trim()) {
    process.env.HEARTH_TEMP_DIR = persistedTempDir;
  }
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
  const embeddingProvider = options.libraryEmbeddingProvider === null
    ? null
    : options.libraryEmbeddingProvider ?? new LocalEmbeddingProvider({ cacheDir: LIBRARY_MODEL_DIR });
  const memory = new MemoryService(service, () => new Date(), {
    ...(embeddingProvider ? { embeddingProvider } : {})
  });
  const library = new LibraryService(store, {
    memory,
    handoffRoot: options.handoffRoot ?? HANDOFF_DIR,
    ...(embeddingProvider ? { embeddingProvider } : {})
  });
  const mcpRegistry = new McpRegistryClient();
  const mcpServers = new McpServerService({ store, secretBox, registry: mcpRegistry, library });
  const skills = new SkillService({ store, root: options.skillRoot ?? SKILL_DIR, library });
  const libraryMcp = libraryMcpLaunch();
  service.bus.subscribe((event) => {
    if (event.type === "memory.created" || event.type === "memory.updated") {
      const payload = event.payload as { id?: unknown } | null;
      if (typeof payload?.id === "string") {
        library.syncMemoryChange(payload.id);
        return;
      }
    }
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
  const delegations = new DelegationService({ service });
  const backups = new BackupService({
    service,
    backupRoot: options.backupRoot ?? BACKUP_DIR,
    masterKeyPath: options.masterKeyPath ?? MASTER_KEY_PATH
  });
  const reconcile = new ReconcileService(service, {
    providers: { github: new GitHubReconciler() }
  });
  const approvals = new ApprovalManager(service, effectExecutor, {
    guard: (taskId) => {
      security.assertActionsAllowed();
      leases.assertOwnedIfLeased(taskId);
      delegations.assertEffectAllowed(taskId);
    },
    onUncertain: (effect, reason) => {
      const item = reconcile.enqueue(effect, reason);
      void reconcile.check(item.id).catch(() => undefined);
    },
    onDecided: (approval) => ontologyWriter.captureApprovalDecision(approval)
  });
  approvals.recoverInterruptedEffects();
  reconcile.scanUncertain();
  const backgroundTools = new BackgroundToolService(service, {
    runner: async (job, signal) => {
      const task = service.requireTask(job.taskId);
      const generationId = task.generationId ?? pluginHost.generationId ?? "";
      const entry = pluginHost.capabilitiesFor(task.generationId ?? null).toolEntries
        .find((candidate) => candidate.contribution.descriptor.name === job.toolName);
      if (!entry) throw new Error(`后台工具不支持：${job.toolName}`);
      const tool = agentToolForContribution(entry.pluginId, entry.contribution, generationId);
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
  let pluginTaskService: PluginTaskService | null = null;
  const pluginHost = new PluginHost({
    store,
    dataDir: options.dataDir ?? DATA_DIR,
    executorSettingsPath,
    secretBox,
    kernelServices: {
      service,
      context: contextBroker,
      memory,
      skills,
      mcp: mcpServers,
      tasks: () => pluginTaskService
    }
  });
  service.setGenerationIdProvider(() => pluginHost.generationId);
  const pluginAutomations = new PluginAutomationService({
    host: pluginHost,
    service,
    tasks: () => pluginTaskService
  });
  const unsubscribePluginOperations = pluginHost.onOperation((event) => {
    const envelope = store.appendEvent({
      type: event.type,
      taskId: event.type === "plugin.operation.started" || event.type === "plugin.operation.settled"
        ? event.operation.taskId
        : null,
      payload: event
    });
    service.bus.publish(envelope);
  });
  const unsubscribePluginDiagnostics = pluginHost.onDiagnostic((diagnostic) => {
    const envelope = store.appendEvent({ type: "plugin.diagnostic.updated", payload: diagnostic });
    service.bus.publish(envelope);
  });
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
    readyExecutorIds: () => listExecutors().map((executor) => executor.id).filter((id) => executorHealth(id).canRun),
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
    envPath: process.env.HEARTH_PRICING_FILE ?? null,
    fallbackPath: join(REPO_ROOT, "config", "pricing.json")
  });
  // Runtime never discovers the eval repository on its own. Set HEARTH_EVAL_REPO
  // explicitly when an evidence manifest should include eval-side git facts.
  const evalRepoPath = process.env.HEARTH_EVAL_REPO ?? null;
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
        pricing,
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
        pluginHost,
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
  pluginTaskService = new PluginTaskService({
    host: pluginHost,
    service,
    worktrees,
    schedulerAvailable: () => Boolean(scheduler),
    runtime: {
      kick: () => scheduler?.kick(),
      cancel: (taskId) => {
        if (scheduler) {
          scheduler.cancel(taskId);
          return;
        }
        const task = service.requireTask(taskId);
        if (task.status !== "cancelled" && task.status !== "completed") {
          service.updateTask(taskId, { status: "cancelled", currentRunId: task.currentRunId, nextAction: null, error: null });
        }
      }
    }
  });
  // The plugin host builds its first generation from the pinned domain tools, so
  // it is initialized only after every backing service (including the browser
  // sessions owned by the scheduler) exists.
  const browserToolSources = scheduler?.browserToolSources ?? null;
  const domainSources: DomainToolSources = {
    service,
    ontology,
    memory,
    goals,
    mcpServers,
    background: backgroundTools ?? null,
    library,
    skills,
    webSearch,
    browserSessions: browserToolSources?.sessions ?? null,
    browserEvidence: browserToolSources?.evidence ?? null,
    browserRecipesDir: BROWSER_RECIPE_DIR,
    expandRefTool: (packId) => expandRefTool({ contextBroker }, packId),
    emitEvent: (type, payload, context) => {
      const event = store.appendEvent({ type, taskId: context.taskId, runId: context.runId, payload });
      service.bus.publish(event);
    }
  };
  attachCreationContinuity({ pluginHost, service, store });
  pluginHost.attachDomainSources(domainSources);
  await pluginHost.initialize();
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

  const taskOverviews = new TaskOverviewService(store, (task) => modelSettingsForExecutor(task.executorId ?? "native"));

  const ctx = { options, ownsStore, store, backgroundTasks, serverStartedAt, service, observability, metrics, tenants, workers, logger, nativeRun, worktrees, taskGit, context, ontology, mentions, contextBroker, ontologyWriter, secretBox, sources, effectExecutor, memory, library, mcpRegistry, mcpServers, skills, libraryMcp, projects, dossiers, workstyle, supervision, security, leases, delegations, backups, reconcile, approvals, backgroundTools, desktop, modelSettingsPath, executorSettingsPath, executorSettingsStore, modelRegistry, webSearch, settingsMigrations, modelSettingsForExecutor, selectedExecutorId, selectedExecutorModel, conversationContext, codexProfile, codexEnv, attachmentRoot, im, executorHealth, verifyModelBinding, harnessBinding, onboarding, goals, plans, evidenceDataDir, evidenceStore, pricing, evalRepoPath, evidence, replayService, scheduler, schedules, maintenance, health, diagnostics, systemStatus, restore, sendBackupFailure, taskOverviews, pluginHost, pluginAutomations };
  await registerRoutesA(app, ctx);
  await registerRoutesB(app, ctx);
  await registerRoutesC(app, ctx);
  await registerRoutesD(app, ctx);
  await registerPluginRoutes(app, pluginHost, pluginAutomations);

  const hasWeb = options.serveWeb !== false && existsSync(join(WEB_DIST, "index.html"));
  if (hasWeb) await app.register(fastifyStatic, { root: WEB_DIST });

  if (options.startScheduler) {
    if (!security.state().killSwitch && scheduler) {
      goals.recoverOnBoot();
      plans.recoverOnBoot();
      scheduler.start();
      pluginAutomations.start();
      goals.start();
    } else {
      options.hostKernel?.ready();
    }
  }

  app.decorate("pluginHost", pluginHost);
  app.decorate("pluginAutomations", pluginAutomations);

  const shutdown = new ShutdownCoordinator({
    ...(options.shutdownTimeoutMs === undefined ? {} : { phaseTimeoutMs: options.shutdownTimeoutMs }),
    hooks: {
      freezeTriggers: () => pluginAutomations.stop(),
      drainTaskGenerations: () => scheduler?.stop() ?? Promise.resolve(),
      disposeGenerations: () => pluginHost.close(),
      closeResources: () => {
        if (ownsStore) store.close();
      }
    },
    onDiagnostic: (diagnostic) => {
      pluginHost.recordShutdownDiagnostic(diagnostic);
    }
  });
  app.decorate("shutdown", shutdown);

  app.addHook("onRequest", async (request, reply) => {
    if (shutdown.acceptsWork()) return;
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    if (!request.url.startsWith("/api/")) return;
    return reply.code(503).send({
      error: "SHUTTING_DOWN",
      message: "Hearth 正在关闭，新的工作已停止接收"
    });
  });

  app.addHook("onClose", async () => {
    unsubscribePluginOperations();
    unsubscribePluginDiagnostics();
    await shutdown.beginShutdown("server-close");
  });

  app.setNotFoundHandler((request, reply) => {
    if (hasWeb && request.method === "GET" && !request.url.startsWith("/api/")) {
      return reply.sendFile("index.html");
    }
    return reply.code(404).send({ error: "NOT_FOUND", message: "没有找到这个页面" });
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HearthTempDirError) {
      request.log.error({ err: error, tempDir: error.tempDir }, "hearth temp dir unavailable");
      return reply.code(503).send({
        error: "HEARTH_TEMP_DIR_UNAVAILABLE",
        message: error.message,
        tempDir: error.tempDir
      });
    }
    request.log.error(error);
    reply.code(500).send({ error: "INTERNAL_ERROR", message: "Hearth 处理请求时遇到问题" });
  });

  return app;
}
