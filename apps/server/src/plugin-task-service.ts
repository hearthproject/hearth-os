import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import type {
  ExecutorId,
  LocalProject,
  TaskPermissions,
  TaskRecord,
  TaskVerificationSpec
} from "@hearth/core";
import { effectivePermissionProfile, resolveTaskPermissions } from "@hearth/core";
import type { HearthPluginManifestV1, JsonObject, PluginTaskCreateResultV1, PluginTaskDetailV1, PluginTaskProjectSummaryV1, PluginTaskSummaryV1, PluginTaskWorktreeSummaryV1 } from "@hearth/plugin-api";
import type { HearthService } from "./service.ts";
import type { PluginHost } from "./plugin-host.ts";
import type { TaskWorktreeService } from "./worktrees.ts";
import { listExecutors } from "./executors.ts";

export type PluginTaskServiceCode =
  | "TASK_SERVICE_UNDECLARED"
  | "TASK_SERVICE_CALLER_INVALID"
  | "TASK_REQUEST_INVALID"
  | "TASK_PERMISSION_REJECTED"
  | "TASK_PROJECT_REQUIRED"
  | "TASK_PROJECT_NOT_GIT"
  | "TASK_EXECUTOR_NOT_FOUND"
  | "TASK_OWNERSHIP_DENIED"
  | "TASK_IDEMPOTENCY_CONFLICT";

export class PluginTaskServiceError extends Error {
  constructor(
    readonly code: PluginTaskServiceCode,
    message: string,
    readonly details: JsonObject = {}
  ) {
    super(message);
    this.name = "PluginTaskServiceError";
  }
}

export interface PluginTaskCaller {
  pluginId: string;
  generationId: string;
}

export interface PluginTaskInvocationContext {
  caller?: PluginTaskCaller;
  signal?: AbortSignal;
}

export interface PluginTaskServiceRuntime {
  kick(): void;
  cancel(taskId: string): void;
}

interface PluginTaskServiceOptions {
  host: PluginHost;
  service: HearthService;
  worktrees: TaskWorktreeService;
  runtime: PluginTaskServiceRuntime;
  schedulerAvailable?: () => boolean;
}

const RESERVED_INPUT_KEYS = new Set([
  "pluginId",
  "caller",
  "generationId",
  "fullAccess",
  "permissions",
  "danger",
  "trusted"
]);

function objectInput(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function requiredString(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new PluginTaskServiceError("TASK_REQUEST_INVALID", `${name} 必须是非空字符串`, { field: name });
  }
  const normalized = value.trim();
  if (normalized.length > max) {
    throw new PluginTaskServiceError("TASK_REQUEST_INVALID", `${name} 超过 ${max} 个字符`, { field: name, max });
  }
  return normalized;
}

function requestId(value: unknown): string {
  const id = requiredString(value, "clientRequestId", 160);
  if (!/^[A-Za-z0-9._:-]+$/.test(id)) {
    throw new PluginTaskServiceError("TASK_REQUEST_INVALID", "clientRequestId 只能包含字母、数字、点、下划线、冒号和连字符", { field: "clientRequestId" });
  }
  return id;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stableJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function hash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function jsonObject(value: unknown): JsonObject {
  return JSON.parse(JSON.stringify(value ?? {})) as JsonObject;
}

function jsonArray(value: unknown): JsonObject[] {
  const parsed = JSON.parse(JSON.stringify(value ?? [])) as unknown;
  return Array.isArray(parsed) ? parsed as JsonObject[] : [];
}

function explicitProfile(value: unknown): "read-only" | "workspace" {
  if (value === undefined || value === null || value === "") return "workspace";
  if (value === "read-only" || value === "workspace") return value;
  throw new PluginTaskServiceError(
    "TASK_PERMISSION_REJECTED",
    "插件任务只能申请 read-only 或 workspace 权限",
    { requestedProfile: typeof value === "string" ? value : null }
  );
}

function networkHosts(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new PluginTaskServiceError("TASK_REQUEST_INVALID", "networkHosts 必须是字符串数组", { field: "networkHosts" });
  }
  if (value.length > 32) {
    throw new PluginTaskServiceError("TASK_REQUEST_INVALID", "networkHosts 最多允许 32 项", { max: 32 });
  }
  const hosts = value.map((item) => requiredString(item, "networkHosts[]", 253).toLowerCase());
  for (const host of hosts) {
    if (host === "*" || /^[a-z][a-z0-9+.-]*:\/\//i.test(host) || /[\/\\\s]/.test(host)) {
      throw new PluginTaskServiceError("TASK_PERMISSION_REJECTED", `不允许的网络主机：${host}`, { host });
    }
  }
  return [...new Set(hosts)];
}

function expectedOutputs(value: unknown): string[] {
  if (value === undefined) return ["result.md"];
  if (!Array.isArray(value) || value.length === 0 || value.length > 20 || value.some((item) => typeof item !== "string" || !item.trim())) {
    throw new PluginTaskServiceError("TASK_REQUEST_INVALID", "expectedOutputs 必须是 1 到 20 个非空路径", { field: "expectedOutputs" });
  }
  return [...new Set(value.map((item) => String(item).trim().replaceAll("\\", "/")))];
}

function projectSummary(project: LocalProject): PluginTaskProjectSummaryV1 {
  const available = existsSync(project.path) && statSync(project.path).isDirectory();
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    kind: project.defaultBranch ? "git" : "folder",
    defaultBranch: project.defaultBranch,
    available
  };
}

export class PluginTaskService {
  private readonly host: PluginHost;
  private readonly service: HearthService;
  private readonly worktrees: TaskWorktreeService;
  private readonly runtime: PluginTaskServiceRuntime;
  private readonly schedulerAvailable: () => boolean;

  constructor(options: PluginTaskServiceOptions) {
    this.host = options.host;
    this.service = options.service;
    this.worktrees = options.worktrees;
    this.runtime = options.runtime;
    this.schedulerAvailable = options.schedulerAvailable ?? (() => true);
    this.service.store.db.prepare(`CREATE TABLE IF NOT EXISTS plugin_task_request_keys (
      plugin_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      client_request_id TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      record_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (plugin_id, operation, client_request_id)
    )`).run();
  }

  async listProjects(input?: unknown, invocation?: PluginTaskInvocationContext): Promise<PluginTaskProjectSummaryV1[]> {
    this.caller(invocation);
    const args = objectInput(input);
    const availableOnly = args.availableOnly === true;
    return this.service.store.listLocalProjects()
      .map(projectSummary)
      .filter((project) => !availableOnly || project.available);
  }

  async listExecutors(_input?: unknown, invocation?: PluginTaskInvocationContext) {
    this.caller(invocation);
    return listExecutors().map((executor) => ({
      id: executor.id,
      name: executor.name,
      description: executor.description,
      capabilities: executor.capabilities,
      supportsResume: executor.supportsResume === true
    }));
  }

  async create(input: unknown, invocation?: PluginTaskInvocationContext): Promise<PluginTaskCreateResultV1> {
    const caller = this.caller(invocation);
    const args = objectInput(input);
    for (const key of RESERVED_INPUT_KEYS) {
      if (key in args) {
        throw new PluginTaskServiceError("TASK_PERMISSION_REJECTED", `插件任务请求不能包含保留字段 ${key}`, { field: key });
      }
    }
    const clientRequestId = requestId(args.clientRequestId);
    const projectId = requiredString(args.projectId, "projectId", 200);
    const title = requiredString(args.title, "title", 160);
    const goal = requiredString(args.goal, "goal", 50_000);
    const requestedProfile = explicitProfile(args.requestedProfile);
    const hosts = networkHosts(args.networkHosts);
    const outputs = expectedOutputs(args.expectedOutputs);
    const project = this.service.store.getLocalProject(projectId);
    if (!project) {
      throw new PluginTaskServiceError("TASK_PROJECT_REQUIRED", "projectId 必须指向已登记的本地项目", { projectId });
    }
    if (!project.defaultBranch) {
      throw new PluginTaskServiceError("TASK_PROJECT_NOT_GIT", "插件维护任务要求项目是带默认分支的 Git 仓库", { projectId });
    }
    const executorId = args.executorId === undefined ? "native" : requiredString(args.executorId, "executorId", 120);
    if (!listExecutors().some((executor) => executor.id === executorId)) {
      throw new PluginTaskServiceError("TASK_EXECUTOR_NOT_FOUND", `执行器不存在：${executorId}`, { executorId });
    }
    const capabilityMode = args.capabilityMode === undefined ? "standard" : requiredString(args.capabilityMode, "capabilityMode", 160);
    if (!this.host.capabilitiesFor(caller.generationId).modeEntries.some((entry) => entry.contribution.id === capabilityMode)) {
      throw new PluginTaskServiceError("TASK_REQUEST_INVALID", `能力模式不存在：${capabilityMode}`, { capabilityMode });
    }
    const externalRef = `plugin:${caller.pluginId}:${clientRequestId}`;
    const canonical = { clientRequestId, projectId, title, goal, executorId, capabilityMode, expectedOutputs: outputs, verification: args.verification ?? null, networkHosts: hosts, requestedProfile };
    const requestHash = hash(canonical);
    const existing = this.service.store.getTaskByExternalRef(externalRef);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new PluginTaskServiceError("TASK_IDEMPOTENCY_CONFLICT", "相同 clientRequestId 对应了不同请求", { clientRequestId, taskId: existing.id });
      }
      return { task: this.summary(existing), replayed: true, scheduled: this.schedulerAvailable() };
    }
    const requestedPermissions: TaskPermissions = {
      readRoots: [project.path],
      writeRoots: requestedProfile === "read-only" ? [] : [project.path],
      networkHosts: hosts,
      networkMode: hosts.length > 0 ? "allowlist" : "deny",
      tools: [],
      approvalMode: "workspace",
      profile: requestedProfile
    };
    const permissions = resolveTaskPermissions({ requested: requestedPermissions, defaultRoot: project.path, networkHosts: hosts });
    if (effectivePermissionProfile(permissions) !== requestedProfile || permissions.fullAccess === true) {
      throw new PluginTaskServiceError("TASK_PERMISSION_REJECTED", "宿主拒绝了插件任务权限档位", { requestedProfile });
    }
    const task = this.service.createTask({
      title,
      goal,
      textInput: goal,
      projectId: project.id,
      executorId: executorId as ExecutorId,
      capabilityMode,
      taskKind: "workspace",
      generationId: caller.generationId,
      externalRef,
      requestHash,
      expectedOutputs: outputs,
      permissions,
      networkHosts: hosts,
      autoNetworkHosts: false,
      ...(args.verification && typeof args.verification === "object" ? { verification: args.verification as unknown as TaskVerificationSpec } : {})
    });
    let scheduled = false;
    try {
      this.worktrees.ensure(task);
      this.runtime.kick();
      scheduled = this.schedulerAvailable();
    } catch (error) {
      this.service.updateTask(task.id, {
        status: "cancelled",
        nextAction: "Worktree 创建失败",
        error: {
          kind: "worktree_creation_failed",
          message: error instanceof Error ? error.message : String(error),
          recoverable: true,
          guidance: "检查项目路径和 Git 状态，修复后使用新的 clientRequestId 重试",
          code: "WORKTREE_CREATE_FAILED"
        }
      });
      throw error;
    }
    return { task: this.summary(this.service.requireTask(task.id)), replayed: false, scheduled };
  }

  async list(input?: unknown, invocation?: PluginTaskInvocationContext): Promise<PluginTaskSummaryV1[]> {
    const caller = this.caller(invocation);
    const args = objectInput(input);
    const statuses = Array.isArray(args.status) ? args.status.filter((item): item is string => typeof item === "string") : [];
    const limitRaw = Number(args.limit ?? 100);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.floor(limitRaw))) : 100;
    return this.service.store.listTasks()
      .filter((task) => this.owned(task, caller.pluginId))
      .filter((task) => statuses.length === 0 || statuses.includes(task.status))
      .slice(0, limit)
      .map((task) => this.summary(task));
  }

  async get(input: unknown, invocation?: PluginTaskInvocationContext): Promise<PluginTaskDetailV1> {
    const caller = this.caller(invocation);
    const taskId = requiredString(objectInput(input).taskId, "taskId", 200);
    const task = this.ownedTask(taskId, caller.pluginId);
    const view = this.service.view(task.id);
    if (!view) throw new PluginTaskServiceError("TASK_OWNERSHIP_DENIED", "任务不可见", { taskId });
    return {
      ...this.summary(task),
      runs: jsonArray(view.runs),
      approvals: jsonArray(view.approvals),
      artifacts: jsonArray(view.artifacts),
      effects: jsonArray(view.effects),
      followUps: jsonArray(view.followUps),
      checkpoints: jsonArray(view.checkpoints)
    };
  }

  async followUp(input: unknown, invocation?: PluginTaskInvocationContext): Promise<PluginTaskSummaryV1> {
    const caller = this.caller(invocation);
    const args = objectInput(input);
    const taskId = requiredString(args.taskId, "taskId", 200);
    const message = requiredString(args.message, "message", 50_000);
    const clientRequestId = requestId(args.clientRequestId);
    const task = this.ownedTask(taskId, caller.pluginId);
    const requestHash = hash({ operation: "followUp", taskId, message });
    const replay = this.replay(caller.pluginId, "followUp", clientRequestId, requestHash);
    if (replay) return this.summary(this.service.requireTask(replay));
    this.service.createTaskFollowUp(task.id, message, task.status === "running" ? "steer" : "queue", "plugin");
    this.remember(caller.pluginId, "followUp", clientRequestId, requestHash, task.id);
    this.runtime.kick();
    return this.summary(this.service.requireTask(task.id));
  }

  async cancel(input: unknown, invocation?: PluginTaskInvocationContext): Promise<PluginTaskSummaryV1> {
    const caller = this.caller(invocation);
    const args = objectInput(input);
    const taskId = requiredString(args.taskId, "taskId", 200);
    const clientRequestId = requestId(args.clientRequestId);
    const reason = args.reason === undefined ? "" : requiredString(args.reason, "reason", 2_000);
    const task = this.ownedTask(taskId, caller.pluginId);
    const requestHash = hash({ operation: "cancel", taskId, reason });
    const replay = this.replay(caller.pluginId, "cancel", clientRequestId, requestHash);
    if (replay) return this.summary(this.service.requireTask(replay));
    this.runtime.cancel(task.id);
    this.remember(caller.pluginId, "cancel", clientRequestId, requestHash, task.id);
    return this.summary(this.service.requireTask(task.id));
  }

  private caller(invocation: PluginTaskInvocationContext | undefined): PluginTaskCaller {
    const caller = invocation?.caller;
    if (!caller?.pluginId || !caller.generationId) {
      throw new PluginTaskServiceError("TASK_SERVICE_CALLER_INVALID", "hearth.tasks 调用缺少宿主绑定的插件身份");
    }
    const generation = this.host.manager.generations().find((item) => item.generationId === caller.generationId);
    const entry = generation?.entries.find((item) => item.pluginId === caller.pluginId);
    if (!entry || !entry.enabled || !["active", "degraded"].includes(entry.activation)) {
      throw new PluginTaskServiceError("TASK_SERVICE_CALLER_INVALID", "插件 generation 不是可调用任务的激活状态", { pluginId: caller.pluginId, generationId: caller.generationId });
    }
    const manifest: HearthPluginManifestV1 = entry.manifest;
    const declared = [...manifest.services.requires, ...manifest.services.optional]
      .some((service) => service.serviceId === "hearth.tasks");
    if (!declared) {
      throw new PluginTaskServiceError("TASK_SERVICE_UNDECLARED", "插件 manifest 未声明 hearth.tasks 服务依赖", { pluginId: caller.pluginId });
    }
    return caller;
  }

  private owned(task: TaskRecord, pluginId: string): boolean {
    return Boolean(task.externalRef?.startsWith(`plugin:${pluginId}:`));
  }

  private ownedTask(taskId: string, pluginId: string): TaskRecord {
    const task = this.service.requireTask(taskId);
    if (!this.owned(task, pluginId)) {
      throw new PluginTaskServiceError("TASK_OWNERSHIP_DENIED", "插件只能访问自己创建的任务", { taskId });
    }
    return task;
  }

  private summary(task: TaskRecord): PluginTaskSummaryV1 {
    const project = task.projectId ? this.service.store.getLocalProject(task.projectId) : null;
    if (!project) throw new PluginTaskServiceError("TASK_PROJECT_REQUIRED", "插件任务缺少项目", { taskId: task.id });
    const view = this.worktrees.view(task.id);
    const worktree: PluginTaskWorktreeSummaryV1 | null = view ? {
      path: view.path,
      branch: view.branch,
      baseBranch: view.baseBranch,
      baseSha: view.baseSha,
      available: view.available,
      dirty: view.dirty,
      error: view.error
    } : null;
    const profile = effectivePermissionProfile(task.permissions);
    return {
      id: task.id,
      title: task.title,
      goal: task.goal,
      status: task.status,
      projectId: project.id,
      executorId: task.executorId ?? "native",
      capabilityMode: task.capabilityMode ?? "standard",
      profile: profile === "read-only" ? "read-only" : "workspace",
      approvalMode: task.permissions?.approvalMode ?? "workspace",
      networkMode: task.permissions?.networkMode ?? "deny",
      networkHosts: task.permissions?.networkHosts ?? [],
      expectedOutputs: task.expectedOutputs ?? [],
      currentRunId: task.currentRunId,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      nextAction: task.nextAction,
      error: task.error ? jsonObject(task.error) : null,
      worktree
    };
  }

  private replay(pluginId: string, operation: string, clientRequestId: string, requestHash: string): string | null {
    const row = this.service.store.db.prepare("SELECT request_hash, record_id FROM plugin_task_request_keys WHERE plugin_id = ? AND operation = ? AND client_request_id = ?")
      .get(pluginId, operation, clientRequestId) as { request_hash: string; record_id: string } | undefined;
    if (!row) return null;
    if (row.request_hash !== requestHash) {
      throw new PluginTaskServiceError("TASK_IDEMPOTENCY_CONFLICT", "相同 clientRequestId 对应了不同操作请求", { operation, clientRequestId });
    }
    return row.record_id;
  }

  private remember(pluginId: string, operation: string, clientRequestId: string, requestHash: string, recordId: string): void {
    this.service.store.db.prepare(`INSERT INTO plugin_task_request_keys
      (plugin_id, operation, client_request_id, request_hash, record_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(plugin_id, operation, client_request_id) DO NOTHING`)
      .run(pluginId, operation, clientRequestId, requestHash, recordId, new Date().toISOString());
  }
}
