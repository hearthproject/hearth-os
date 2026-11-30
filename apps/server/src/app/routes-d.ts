import { taskSecurityView } from "./task-security.ts";
import { TaskOverviewService } from "../task-overview.ts";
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
import { createTaskSchema, createProjectSchema, updateProjectSchema, mcpEnvSchema, mcpHeadersSchema, createMcpServerSchema, updateMcpServerSchema, mcpRegistryQuerySchema, installRegistryMcpSchema, callMcpToolSchema, confirmTaskProposalSchema, retryTaskSchema, resumeTaskSchema, taskFollowUpSchema, taskFollowUpPatchSchema, taskConfirmWaitingSchema, taskTodosSchema, rewindTaskSchema, contextQuerySchema, confirmHandoffSchema, delegationPermissionsSchema, elevateTaskSchema, createDelegationSchema, verifyDelegationSchema, cancelDelegationSchema, contextSettingsPatchSchema, modelProtocolEnum, createModelProfileSchema, updateModelProfileSchema, chatProfileSchema, executorModelBindingSchema, memorySourceSchema, createMemorySchema, correctMemorySchema, memorySettingsSchema, memorySensitiveSchema, memoryRecallSchema, memoryCaptureSchema, memoryConsolidationSchema, memoryForgetSourceSchema, memoryConflictResolveSchema, taskOrganizationSchema, deleteTaskSchema, trashQuerySchema, trashSelectionSchema, killSwitchSchema, optionalExecutorText, executorSettingsSchema, scheduleSchema, schedulePatchSchema, createBackupSchema, restoreBackupSchema, restoreStoredBackupSchema, onboardingCompleteSchema, imWechatSettingsSchema, suggestionActionSchema, suggestionSnoozeSchema, decideApprovalSchema, browserTakeoverSchema, browserConnectSchema, createSourceSchema, readSourceSchema, pairingStartSchema, capabilityApprovalSchema, createDesktopSessionSchema, desktopObservationRequestSchema, desktopActionSchema, commandResultSchema, observationSchema, sourceItemQuerySchema, listQuerySchema, runQuerySchema, approvalQuerySchema, effectQuerySchema, reconcileQuerySchema, reconcileResolveSchema, reconcileTaskSchema, seqParam, eventQuerySchema, taskEventQuerySchema, DEFAULT_LIST_LIMIT, DEFAULT_EVENT_LIMIT } from "./schemas.ts";
import { LOOPBACK_HOSTS, sendDelegationFailure, parseAfterSeq, pageOptions, invalidQuery, sendReconcileError, sendSourceError, sendScheduleError, definedObject, sendMemoryError, sendProjectError, sendWorktreeError, sendDesktopError, sendModelRegistryError, sendMcpServerError, bearerToken, headerValue, isLoopbackOrigin, isPathInside, dedupeTrashSelection, findStoredAttachment, removeManagedTaskPaths, readStoragePruneReport } from "./helpers.ts";

export async function registerRoutesD(app: FastifyInstance, ctx: RouteContext): Promise<void> {
  const { options, ownsStore, store, backgroundTasks, serverStartedAt, service, observability, metrics, tenants, workers, logger, nativeRun, worktrees, taskGit, context, ontology, mentions, contextBroker, ontologyWriter, secretBox, sources, effectExecutor, memory, library, mcpRegistry, mcpServers, skills, libraryMcp, projects, dossiers, workstyle, supervision, security, leases, sandbox, delegations, backups, reconcile, approvals, backgroundTools, desktop, modelSettingsPath, executorSettingsPath, executorSettingsStore, modelRegistry, webSearch, settingsMigrations, modelSettingsForExecutor, selectedExecutorId, selectedExecutorModel, conversationContext, codexProfile, codexEnv, attachmentRoot, im, executorHealth, verifyModelBinding, harnessBinding, onboarding, goals, plans, evidenceDataDir, evidenceStore, pricing, evalRepoPath, evidence, replayService, scheduler, schedules, maintenance, health, diagnostics, systemStatus, restore, sendBackupFailure, taskOverviews } = ctx;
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

}



