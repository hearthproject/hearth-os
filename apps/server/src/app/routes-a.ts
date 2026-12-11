import { TaskOverviewService } from "../task-overview.ts";
import { ConcurrencyGate, rateLimitFromEnv, TokenBucket } from "../rate-limit.ts";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyReply } from "fastify";
import type { EventEnvelope, ExecutorCatalogResponse, ExecutorHealth, ExecutorId, ExecutorModelBindingView, ExecutorView, LegacyExecutorId, TaskRecord } from "@hearth/core";
import { APPROVAL_MODES, APPROVAL_STATUSES, AUTONOMY_LEVELS, DELEGATION_WORKSPACE_POLICIES, DEVICE_CAPABILITY_KINDS, EFFECT_STATUSES, MCP_TRANSPORTS, MEMORY_CONFIDENCES, MEMORY_KINDS, MEMORY_ORIGINS, MEMORY_RETENTIONS, MEMORY_SENSITIVITIES, MEMORY_TAINT_STATES, MEMORY_TIERS, MEMORY_TRUST_LEVELS, RECONCILE_STATUSES, RUN_STATUSES, SOURCE_KINDS, TRIGGER_KINDS, resolveTaskPermissions } from "@hearth/core";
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
import { isRegisteredExecutorId, listExecutors } from "../executors.ts";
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
import { HearthTempDirError, hearthTempDir } from "@hearth/agent-runtime";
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

import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./routes-context.ts";
import { createTaskSchema, createProjectSchema, updateProjectSchema, mcpEnvSchema, mcpHeadersSchema, createMcpServerSchema, updateMcpServerSchema, mcpRegistryQuerySchema, installRegistryMcpSchema, callMcpToolSchema, confirmTaskProposalSchema, retryTaskSchema, resumeTaskSchema, taskFollowUpSchema, taskFollowUpPatchSchema, taskConfirmWaitingSchema, taskTodosSchema, rewindTaskSchema, contextQuerySchema, confirmHandoffSchema, delegationPermissionsSchema, createDelegationSchema, verifyDelegationSchema, cancelDelegationSchema, contextSettingsPatchSchema, modelProtocolEnum, createModelProfileSchema, updateModelProfileSchema, chatProfileSchema, executorModelBindingSchema, memorySourceSchema, createMemorySchema, correctMemorySchema, memorySettingsSchema, memorySensitiveSchema, memoryRecallSchema, memoryCaptureSchema, memoryConsolidationSchema, memoryForgetSourceSchema, memoryConflictResolveSchema, taskOrganizationSchema, deleteTaskSchema, trashQuerySchema, trashSelectionSchema, killSwitchSchema, optionalExecutorText, executorSettingsSchema, scheduleSchema, schedulePatchSchema, createBackupSchema, restoreBackupSchema, restoreStoredBackupSchema, onboardingCompleteSchema, imWechatSettingsSchema, suggestionActionSchema, suggestionSnoozeSchema, decideApprovalSchema, browserTakeoverSchema, browserConnectSchema, createSourceSchema, readSourceSchema, pairingStartSchema, capabilityApprovalSchema, createDesktopSessionSchema, desktopObservationRequestSchema, desktopActionSchema, commandResultSchema, observationSchema, sourceItemQuerySchema, listQuerySchema, runQuerySchema, approvalQuerySchema, effectQuerySchema, reconcileQuerySchema, reconcileResolveSchema, reconcileTaskSchema, seqParam, eventQuerySchema, taskEventQuerySchema, DEFAULT_LIST_LIMIT, DEFAULT_EVENT_LIMIT } from "./schemas.ts";
import { LOOPBACK_HOSTS, sendDelegationFailure, parseAfterSeq, pageOptions, invalidQuery, sendReconcileError, sendSourceError, sendScheduleError, definedObject, sendMemoryError, sendProjectError, sendWorktreeError, sendDesktopError, sendModelRegistryError, sendMcpServerError, bearerToken, headerValue, isLoopbackOrigin, isPathInside, dedupeTrashSelection, findStoredAttachment, removeManagedTaskPaths, readStoragePruneReport } from "./helpers.ts";

export async function registerRoutesA(app: FastifyInstance, ctx: RouteContext): Promise<void> {
  const { options, ownsStore, store, backgroundTasks, serverStartedAt, service, observability, metrics, tenants, workers, logger, nativeRun, worktrees, taskGit, context, ontology, mentions, contextBroker, ontologyWriter, secretBox, sources, effectExecutor, memory, library, mcpRegistry, mcpServers, skills, libraryMcp, projects, dossiers, workstyle, supervision, security, leases, delegations, backups, reconcile, approvals, backgroundTools, desktop, modelSettingsPath, executorSettingsPath, executorSettingsStore, modelRegistry, webSearch, settingsMigrations, modelSettingsForExecutor, selectedExecutorId, selectedExecutorModel, conversationContext, codexProfile, codexEnv, attachmentRoot, im, executorHealth, verifyModelBinding, harnessBinding, onboarding, goals, plans, evidenceDataDir, evidenceStore, pricing, evalRepoPath, evidence, replayService, scheduler, schedules, maintenance, health, diagnostics, systemStatus, restore, sendBackupFailure, taskOverviews, pluginHost } = ctx;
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

  const requestStartedAt = new WeakMap<object, number>();
  app.addHook("onRequest", async (request) => {
    requestStartedAt.set(request, performance.now());
  });

  app.addHook("onResponse", async (request, reply) => {
    const startedAt = requestStartedAt.get(request);
    if (startedAt === undefined) return;
    const durationMs = Math.max(0, performance.now() - startedAt);
    const statusCode = reply.statusCode;
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const route = request.routeOptions?.url ?? "__unmatched__";
    if (route === "/api/metrics/prometheus") return;
    const labels = { method: request.method, route, status_class: statusClass };
    metrics.record("hearth_http_request_duration_ms", durationMs, labels);
    metrics.increment("hearth_http_requests_total", labels);
    if (statusCode === 429) metrics.increment("hearth_http_rate_limited_total", labels);
    if (statusCode >= 400 && statusCode < 500) metrics.increment("hearth_http_4xx_total", labels);
    if (statusCode >= 500) metrics.increment("hearth_http_5xx_total", labels);
  });

  const limits = options.rateLimit ?? rateLimitFromEnv();
  const rateBucket = limits.rps > 0 ? new TokenBucket(limits.rps, limits.burst) : null;
  const gate = limits.maxConcurrent > 0 ? new ConcurrencyGate(limits.maxConcurrent) : null;
  const LIMIT_EXEMPT = new Set(["/api/health", "/api/ready", "/api/metrics/prometheus"]);
  const admitted = new WeakSet<object>();
  const release = (request: object) => {
    if (gate && admitted.delete(request)) gate.release();
  };
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (LIMIT_EXEMPT.has(path)) return;
    if (rateBucket) {
      const result = rateBucket.take();
      if (!result.ok) {
        reply.header("retry-after", String(result.retryAfterSec));
        return reply.code(429).send({ error: "RATE_LIMITED", message: "请求过于频繁，请稍后重试" });
      }
    }
    if (gate) {
      if (!gate.tryAcquire()) {
        reply.header("retry-after", "1");
        return reply.code(503).send({ error: "SERVER_BUSY", message: "Hearth 当前请求过多，请稍后重试" });
      }
      admitted.add(request);
    }
  });
  app.addHook("onResponse", async (request) => release(request));
  app.addHook("onRequestAbort", async (request) => release(request));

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
      const project = projects.get(request.params.id);
      return { dossier: dossiers.read(project.id, project.path) };
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/projects/:id/dossier/compile", async (request, reply) => {
    try {
      const project = projects.get(request.params.id);
      const tasks = store.listTasks().filter((task: any) => task.projectId === project.id);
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

  app.get<{ Params: { id: string } }>("/api/projects/:id/workstyle", async (request, reply) => {
    try {
      const project = projects.get(request.params.id);
      return { workstyle: workstyle.read(project.path) };
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>("/api/projects/:id/workstyle", async (request, reply) => {
    const parsed = z.object({ content: z.string().min(1).max(20_000) }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_WORKSTYLE", message: "工作方式内容不正确" });
    try {
      const project = projects.get(request.params.id);
      return { workstyle: workstyle.write(parsed.data.content, project.path) };
    } catch (error) {
      if (error instanceof WorkstyleError) {
        return reply.code(400).send({ error: error.code, message: error.message });
      }
      return sendProjectError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/projects/:id/workstyle/reset", async (request, reply) => {
    try {
      const project = projects.get(request.params.id);
      return { workstyle: workstyle.reset(project.path) };
    } catch (error) {
      return sendProjectError(reply, error);
    }
  });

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

  const TEMP_DIR_SETTING_KEY = "runtime.tempDir";
  const tempDirStatus = () => {
    const configured = store.getAppSetting(TEMP_DIR_SETTING_KEY) ?? process.env.HEARTH_TEMP_DIR?.trim() ?? null;
    const envConfigured = process.env.HEARTH_TEMP_DIR?.trim() ?? null;
    let effective = "";
    let unavailable: { path: string; message: string } | null = null;
    try {
      effective = hearthTempDir();
    } catch (error) {
      if (error instanceof HearthTempDirError) {
        effective = error.tempDir;
        unavailable = { path: error.tempDir, message: error.message };
      } else {
        throw error;
      }
    }
    return {
      configured,
      effective,
      source: store.getAppSetting(TEMP_DIR_SETTING_KEY) ? "setting" : envConfigured ? "env" : "default",
      unavailable
    };
  };

  app.get("/api/settings/storage", async () => ({
    dataDir: options.dataDir ?? DATA_DIR,
    schemaVersion: store.getAppMeta().schemaVersion,
    tempDir: tempDirStatus(),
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

  app.get("/api/settings/temp-dir", async () => tempDirStatus());

  app.put("/api/settings/temp-dir", async (request, reply) => {
    const body = request.body as { path?: unknown } | null;
    const raw = typeof body?.path === "string" ? body.path.trim() : "";
    if (!raw) {
      store.deleteAppSetting(TEMP_DIR_SETTING_KEY);
      delete process.env.HEARTH_TEMP_DIR;
      return tempDirStatus();
    }
    const resolved = resolve(raw);
    try {
      mkdirSync(resolved, { recursive: true });
      writeFileSync(join(resolved, ".hearth-tempdir-write-test"), "ok");
      rmSync(join(resolved, ".hearth-tempdir-write-test"), { force: true });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return reply.code(400).send({
        error: "HEARTH_TEMP_DIR_INVALID",
        message: `所选临时目录不可用：${reason}`,
        tempDir: resolved
      });
    }
    store.setAppSetting(TEMP_DIR_SETTING_KEY, resolved);
    process.env.HEARTH_TEMP_DIR = resolved;
    return tempDirStatus();
  });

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
      let applied: { executorId: ExecutorId; profileName: string; model: string } | null = null;
      let skipped: { executorId: ExecutorId; reason: string } | null = null;
      if (parsed.data.profileId) {
        const profile = modelRegistry.getProfile(parsed.data.profileId);
        const preferred = executorSettingsStore.load().preferredExecutorId ?? "native";
        const binding = modelRegistry.bindingViews().find((item: ExecutorModelBindingView) => item.executorId === preferred);
        if (profile && binding) {
          if (binding.allowedProtocols.includes(profile.protocol)) {
            modelRegistry.saveBinding(preferred, { profileId: profile.id, protocolOverride: null, modelOverride: null });
            applied = { executorId: preferred, profileName: profile.name, model: profile.model };
          } else {
            skipped = { executorId: preferred, reason: `不支持 ${profile.protocol} 协议` };
          }
        }
      }
      clearExecutorHealthCache();
      const chat = modelRegistry.chatSettings();
      return { registry: modelRegistry.view(), chatConfigured: Boolean(chat && chatModelConfigured(chat)), applied, skipped };
    } catch (error) {
      return sendModelRegistryError(reply, error);
    }
  });

  app.put<{ Params: { id: string } }>("/api/executors/:id/model-binding", async (request, reply) => {
    const id = request.params.id;
    if (!isRegisteredExecutorId(id)) {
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
    if (!isRegisteredExecutorId(id)) {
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
    const currentBinding = modelRegistry.bindingViews().find((item: any) => item.executorId === executorId);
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
    if (!isRegisteredExecutorId(id)) {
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
    if (!isRegisteredExecutorId(id)) {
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
    const executors: ExecutorView[] = listExecutors().map((descriptor) => {
      const model = modelSettingsForExecutor(descriptor.id);
      const runtime = executorRuntimeSettings(settings, descriptor.id);
      return {
        ...descriptor,
        runtime,
        health: executorHealth(descriptor.id),
        modelBinding: modelBindings.find((binding: any) => binding.executorId === descriptor.id),
        effectiveModel: model ? viewModelSettings(model) : null,
        teamCapability: teamCapabilityFor(descriptor.id, executorSettingsPath, runtime)
      };
    });
    const byId = Object.fromEntries(executors.map((executor) => [executor.id, executor])) as Record<ExecutorId, ExecutorView>;
    const legacyExecutorIds: LegacyExecutorId[] = ["native", "codex", "deepseek-harness"];
    const response: ExecutorCatalogResponse = {
      executors,
      executorCatalog: {
        schemaVersion: 1,
        generationId: pluginHost.generationId,
        entries: executors,
        byId
      },
      legacyExecutorIds,
      preferredExecutorId: settings.preferredExecutorId,
      updatedAt: executorSettingsStore.view().updatedAt
    };
    return response;
  });

  app.post<{ Params: { id: string } }>("/api/executors/:id/probe", async (request, reply) => {
    const id = request.params.id;
    if (!isRegisteredExecutorId(id)) {
      return reply.code(404).send({ error: "EXECUTOR_NOT_FOUND", message: "执行器不存在" });
    }
    const settings = executorSettingsStore.load();
    const executorId = id as ExecutorId;
    const binding = modelRegistry.bindingViews().find((item: any) => item.executorId === executorId);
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

}


