import { TaskOverviewService } from "../task-overview.ts";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyReply } from "fastify";
import type { EventEnvelope, ExecutorHealth, ExecutorId, ExecutorView, TaskRecord } from "@hearth/core";
import { APPROVAL_MODES, APPROVAL_STATUSES, AUTONOMY_LEVELS, DELEGATION_WORKSPACE_POLICIES, DEVICE_CAPABILITY_KINDS, EFFECT_STATUSES, EXECUTOR_IDS, MCP_TRANSPORTS, MEMORY_CONFIDENCES, MEMORY_KINDS, MEMORY_ORIGINS, MEMORY_RETENTIONS, MEMORY_SENSITIVITIES, MEMORY_TAINT_STATES, MEMORY_TIERS, MEMORY_TRUST_LEVELS, RECONCILE_STATUSES, RUN_STATUSES, SANDBOX_MODES, SOURCE_KINDS, TRIGGER_KINDS, resolveTaskPermissions } from "@hearth/core";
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
import { SandboxError, SandboxService } from "../sandbox.ts";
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
import { createTaskSchema, createProjectSchema, updateProjectSchema, mcpEnvSchema, mcpHeadersSchema, createMcpServerSchema, updateMcpServerSchema, mcpRegistryQuerySchema, installRegistryMcpSchema, callMcpToolSchema, confirmTaskProposalSchema, retryTaskSchema, resumeTaskSchema, taskFollowUpSchema, taskFollowUpPatchSchema, taskConfirmWaitingSchema, taskTodosSchema, rewindTaskSchema, contextQuerySchema, confirmHandoffSchema, delegationPermissionsSchema, createDelegationSchema, verifyDelegationSchema, cancelDelegationSchema, contextSettingsPatchSchema, modelProtocolEnum, createModelProfileSchema, updateModelProfileSchema, chatProfileSchema, executorModelBindingSchema, memorySourceSchema, createMemorySchema, correctMemorySchema, memorySettingsSchema, memorySensitiveSchema, memoryRecallSchema, memoryCaptureSchema, memoryConsolidationSchema, memoryForgetSourceSchema, memoryConflictResolveSchema, memoryFeedbackSchema, memoryTierSchema, memorySupersedeSchema, memoryProposalSchema, memoryPreviewSchema, memoryMethodDecisionSchema, taskOrganizationSchema, deleteTaskSchema, trashQuerySchema, trashSelectionSchema, killSwitchSchema, optionalExecutorText, executorSettingsSchema, scheduleSchema, schedulePatchSchema, createBackupSchema, restoreBackupSchema, restoreStoredBackupSchema, onboardingCompleteSchema, imWechatSettingsSchema, suggestionActionSchema, suggestionSnoozeSchema, decideApprovalSchema, browserTakeoverSchema, browserConnectSchema, createSourceSchema, readSourceSchema, pairingStartSchema, capabilityApprovalSchema, createDesktopSessionSchema, desktopObservationRequestSchema, desktopActionSchema, commandResultSchema, observationSchema, sourceItemQuerySchema, listQuerySchema, runQuerySchema, approvalQuerySchema, effectQuerySchema, reconcileQuerySchema, reconcileResolveSchema, reconcileTaskSchema, seqParam, eventQuerySchema, taskEventQuerySchema, DEFAULT_LIST_LIMIT, DEFAULT_EVENT_LIMIT } from "./schemas.ts";
import { LOOPBACK_HOSTS, sendDelegationFailure, parseAfterSeq, pageOptions, invalidQuery, sendReconcileError, sendSourceError, sendScheduleError, definedObject, sendMemoryError, sendProjectError, sendWorktreeError, sendDesktopError, sendModelRegistryError, sendMcpServerError, bearerToken, headerValue, isLoopbackOrigin, isPathInside, dedupeTrashSelection, findStoredAttachment, removeManagedTaskPaths, readStoragePruneReport } from "./helpers.ts";

export async function registerRoutesB(app: FastifyInstance, ctx: RouteContext): Promise<void> {
  const { options, ownsStore, store, backgroundTasks, serverStartedAt, service, observability, metrics, tenants, workers, logger, nativeRun, worktrees, taskGit, context, ontology, mentions, contextBroker, ontologyWriter, secretBox, sources, effectExecutor, memory, library, mcpRegistry, mcpServers, skills, libraryMcp, projects, dossiers, workstyle, supervision, security, leases, sandbox, delegations, backups, reconcile, approvals, backgroundTools, desktop, modelSettingsPath, executorSettingsPath, executorSettingsStore, modelRegistry, webSearch, settingsMigrations, modelSettingsForExecutor, selectedExecutorId, selectedExecutorModel, conversationContext, codexProfile, codexEnv, attachmentRoot, im, executorHealth, verifyModelBinding, harnessBinding, onboarding, goals, plans, evidenceDataDir, evidenceStore, pricing, evalRepoPath, evidence, replayService, scheduler, schedules, maintenance, health, diagnostics, systemStatus, restore, sendBackupFailure, taskOverviews } = ctx;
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

  app.get("/api/memory/storage", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return memory.storageInfo();
  });

  app.post("/api/memory/reindex", async (_request, reply) => {
    try {
      const result = memory.reindex();
      return { ...result, storage: memory.storageInfo() };
    } catch (error) {
      return sendMemoryError(reply, error);
    }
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

  app.get("/api/memory/methods", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    return { methods: memory.listMethods() };
  });

  app.post<{ Params: { id: string } }>("/api/memory/:id/method-decision", async (request, reply) => {
    const parsed = memoryMethodDecisionSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_METHOD_DECISION", message: "方法决策参数不正确" });
    try {
      return memory.decideMethod(request.params.id, parsed.data.decision);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post("/api/memory/propose", async (request, reply) => {
    const parsed = memoryProposalSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_PROPOSAL", message: "记忆候选参数不正确" });
    try {
      return reply.code(201).send(memory.propose(definedObject(parsed.data) as Parameters<MemoryService["propose"]>[0]));
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.get("/api/memory/preview", async (request, reply) => {
    const parsed = memoryPreviewSchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_PREVIEW", message: "注入预览参数不正确" });
    try {
      return memory.preview(definedObject(parsed.data) as Parameters<MemoryService["preview"]>[0]);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/memory/:id/feedback", async (request, reply) => {
    const parsed = memoryFeedbackSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_FEEDBACK", message: "记忆反馈参数不正确" });
    try {
      return memory.feedback(request.params.id, parsed.data.useful, parsed.data.note);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/memory/:id/tier", async (request, reply) => {
    const parsed = memoryTierSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_TIER", message: "记忆层级参数不正确" });
    try {
      return memory.setTier(request.params.id, parsed.data.tier, parsed.data);
    } catch (error) {
      return sendMemoryError(reply, error);
    }
  });

  app.post<{ Params: { id: string } }>("/api/memory/:id/supersede", async (request, reply) => {
    const parsed = memorySupersedeSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "INVALID_MEMORY_SUPERSEDE", message: "记忆替代参数不正确" });
    try {
      return reply.code(201).send(memory.supersede(request.params.id, definedObject(parsed.data)));
    } catch (error) {
      return sendMemoryError(reply, error);
    }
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
      const { options, record, text } = backups.readEnvelope(request.params.id);
      reply.header("cache-control", "no-store");
      reply.header("content-type", "application/vnd.hearth.backup+json; charset=utf-8");
      reply.header("content-disposition", `attachment; filename="hearth-backup-${record.createdAt.slice(0, 10)}.hearth-backup"`);
      return reply.send(Buffer.from(text, "utf8"));
    } catch (error) {
      return sendBackupFailure(reply, error);
    }
  });

}


