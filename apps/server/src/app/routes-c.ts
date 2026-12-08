import { TaskOverviewService } from "../task-overview.ts";
import { maxQueuedTasksFromEnv } from "../scheduler-limits.ts";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import fastifyStatic from "@fastify/static";
import Fastify, { LogController, type FastifyReply } from "fastify";
import type { EventEnvelope, ExecutorHealth, ExecutorId, ExecutorView, TaskRecord } from "@hearth/core";
import { APPROVAL_MODES, APPROVAL_STATUSES, AUTONOMY_LEVELS, DELEGATION_WORKSPACE_POLICIES, DEVICE_CAPABILITY_KINDS, EFFECT_STATUSES, EXECUTOR_IDS, MCP_TRANSPORTS, MEMORY_CONFIDENCES, MEMORY_KINDS, MEMORY_ORIGINS, MEMORY_RETENTIONS, MEMORY_SENSITIVITIES, MEMORY_TAINT_STATES, MEMORY_TIERS, MEMORY_TRUST_LEVELS, RECONCILE_STATUSES, RUN_STATUSES, SOURCE_KINDS, TRIGGER_KINDS, resolveTaskPermissions } from "@hearth/core";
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

import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./routes-context.ts";
import { createTaskSchema, createProjectSchema, updateProjectSchema, mcpEnvSchema, mcpHeadersSchema, createMcpServerSchema, updateMcpServerSchema, mcpRegistryQuerySchema, installRegistryMcpSchema, callMcpToolSchema, confirmTaskProposalSchema, retryTaskSchema, resumeTaskSchema, taskFollowUpSchema, taskFollowUpPatchSchema, taskConfirmWaitingSchema, taskTodosSchema, rewindTaskSchema, contextQuerySchema, confirmHandoffSchema, delegationPermissionsSchema, createDelegationSchema, verifyDelegationSchema, cancelDelegationSchema, contextSettingsPatchSchema, modelProtocolEnum, createModelProfileSchema, updateModelProfileSchema, chatProfileSchema, executorModelBindingSchema, memorySourceSchema, createMemorySchema, correctMemorySchema, memorySettingsSchema, memorySensitiveSchema, memoryRecallSchema, memoryCaptureSchema, memoryConsolidationSchema, memoryForgetSourceSchema, memoryConflictResolveSchema, taskOrganizationSchema, deleteTaskSchema, trashQuerySchema, trashSelectionSchema, killSwitchSchema, optionalExecutorText, executorSettingsSchema, scheduleSchema, schedulePatchSchema, createBackupSchema, restoreBackupSchema, restoreStoredBackupSchema, onboardingCompleteSchema, imWechatSettingsSchema, suggestionActionSchema, suggestionSnoozeSchema, decideApprovalSchema, browserTakeoverSchema, browserConnectSchema, createSourceSchema, readSourceSchema, pairingStartSchema, capabilityApprovalSchema, createDesktopSessionSchema, desktopObservationRequestSchema, desktopActionSchema, commandResultSchema, observationSchema, sourceItemQuerySchema, listQuerySchema, runQuerySchema, approvalQuerySchema, effectQuerySchema, reconcileQuerySchema, reconcileResolveSchema, reconcileTaskSchema, seqParam, eventQuerySchema, taskEventQuerySchema, DEFAULT_LIST_LIMIT, DEFAULT_EVENT_LIMIT } from "./schemas.ts";
import { LOOPBACK_HOSTS, sendDelegationFailure, parseAfterSeq, pageOptions, invalidQuery, sendReconcileError, sendSourceError, sendScheduleError, definedObject, sendMemoryError, sendProjectError, sendWorktreeError, sendDesktopError, sendModelRegistryError, sendMcpServerError, bearerToken, headerValue, isLoopbackOrigin, isPathInside, dedupeTrashSelection, findStoredAttachment, removeManagedTaskPaths, readStoragePruneReport } from "./helpers.ts";

export async function registerRoutesC(app: FastifyInstance, ctx: RouteContext): Promise<void> {
  const { options, ownsStore, store, backgroundTasks, serverStartedAt, service, observability, metrics, tenants, workers, logger, nativeRun, worktrees, taskGit, context, ontology, mentions, contextBroker, ontologyWriter, secretBox, sources, effectExecutor, memory, library, mcpRegistry, mcpServers, skills, libraryMcp, projects, dossiers, workstyle, supervision, security, leases, delegations, backups, reconcile, approvals, backgroundTools, desktop, modelSettingsPath, executorSettingsPath, executorSettingsStore, modelRegistry, webSearch, settingsMigrations, modelSettingsForExecutor, selectedExecutorId, selectedExecutorModel, conversationContext, codexProfile, codexEnv, attachmentRoot, im, executorHealth, verifyModelBinding, harnessBinding, onboarding, goals, plans, evidenceDataDir, evidenceStore, pricing, evalRepoPath, evidence, replayService, scheduler, schedules, maintenance, health, diagnostics, systemStatus, restore, sendBackupFailure, taskOverviews } = ctx;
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
    if (parsed.data.verification !== undefined) {
      input.verification = parsed.data.verification as NonNullable<CreateTaskInput["verification"]>;
    }
    if (parsed.data.permissions !== undefined) input.permissions = parsed.data.permissions;
    if (parsed.data.projectId !== undefined) input.projectId = parsed.data.projectId;
    if (parsed.data.mcpServerIds !== undefined) input.mcpServerIds = parsed.data.mcpServerIds;
    if (parsed.data.harnessVariantId !== undefined) input.harnessVariantId = parsed.data.harnessVariantId;

    const queueLimit = maxQueuedTasksFromEnv();
    if (queueLimit > 0 && store.listTasks().filter((item: { status: string }) => item.status === "queued").length >= queueLimit) {
      return reply.code(503).header("retry-after", "10").send({
        error: "TASK_QUEUE_FULL",
        message: `排队任务已达到上限 ${queueLimit}，请稍后再试`
      });
    }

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
      artifacts: store.listAllArtifacts().map((artifact: any) => ({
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
    const run = store.listRuns(task.id).find((item: any) => item.id === parsed.data.runId);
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

  if (process.env.HEARTH_ENABLE_TEST_FAILURES === "1") {
    app.get("/api/observability/test/500", async (_request, reply) => {
      return reply.code(500).send({ error: "OBSERVABILITY_TEST_FAILURE", message: "intentional test failure" });
    });
  }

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

}


