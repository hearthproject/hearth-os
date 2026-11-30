import { DEFAULT_LIST_LIMIT } from "./schemas.ts";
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


export const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function sendDelegationFailure(reply: FastifyReply, error: unknown) {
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

export function parseAfterSeq(value: string | undefined): number | null {
  if (value === undefined || value === "") return 0;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function pageOptions(query: {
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

export function invalidQuery(reply: FastifyReply) {
  return reply.code(400).send({ error: "INVALID_QUERY", message: "分页参数不正确" });
}

export function sendReconcileError(reply: FastifyReply, error: unknown) {
  if (error instanceof ReconcileError) {
    return reply.code(error.code === "RECONCILE_NOT_FOUND" ? 404 : 409).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function sendSourceError(reply: FastifyReply, error: unknown) {
  if (error instanceof SourceRegistryError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function sendScheduleError(reply: FastifyReply, error: unknown) {
  if (error instanceof ScheduleError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function definedObject(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

export function sendMemoryError(reply: FastifyReply, error: unknown) {
  if (error instanceof MemoryError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function sendProjectError(reply: FastifyReply, error: unknown) {
  if (error instanceof ProjectError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function sendWorktreeError(reply: FastifyReply, error: unknown) {
  if (error instanceof WorktreeError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function sendDesktopError(reply: FastifyReply, error: unknown) {
  if (error instanceof DesktopError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function sendModelRegistryError(reply: FastifyReply, error: unknown) {
  if (error instanceof ModelRegistryError) {
    return reply.code(error.code === "MODEL_PROFILE_NOT_FOUND" ? 404 : 400).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function sendMcpServerError(reply: FastifyReply, error: unknown) {
  if (error instanceof McpServerError || error instanceof McpRegistryError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  throw error;
}

export function bearerToken(value: string | string[] | undefined): string {
  const header = headerValue(value);
  if (!header.startsWith("Bearer ")) throw new DesktopError("DEVICE_UNAUTHORIZED", "缺少设备令牌", 401);
  return header.slice(7).trim();
}

export function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && LOOPBACK_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export function isPathInside(root: string, candidate: string): boolean {
  const normalizedRoot = root.replace(/[\\/]+$/, "");
  return candidate === normalizedRoot || candidate.startsWith(`${normalizedRoot}\\`) || candidate.startsWith(`${normalizedRoot}/`);
}

type TrashSelectionItem = { kind: "conversation" | "task"; id: string };

export function dedupeTrashSelection(items: TrashSelectionItem[]): TrashSelectionItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function findStoredAttachment(root: string, id: string): string | null {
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

export function removeManagedTaskPaths(task: TaskRecord, dataDir: string): void {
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

export function readStoragePruneReport(): unknown {
  const path = join(DATA_DIR, "storage-prune.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}



