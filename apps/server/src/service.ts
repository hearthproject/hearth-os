import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { PermissionMode } from "./action-resolver.ts";
import { resolveTaskPermissions } from "@hearth/core";
import type {
  ApprovalListItem,
  ApprovalMode,
  ApprovalRecord,
  ApprovalView,
  ArtifactRecord,
  ChatMessageRecord,
  ConversationSettings,
  DesktopCommandRecord,
  DesktopFrameRecord,
  DesktopSessionRecord,
  DevicePairingRequest,
  DeviceRecord,
  EffectListItem,
  EffectRecord,
  EventWindow,
  ExecutorId,
  ReconcileItem,
  RunListItem,
  RunBudget,
  RunCheckpointRecord,
  RunRecord,
  TaskDeliverable,
  TaskFollowUpRecord,
  TaskInput,
  TaskKind,
  TaskListItem,
  TaskPermissions,
  TaskResumeReference,
  TaskProposalRecord,
  TaskRecord,
  TaskStatus,
  TaskVerificationSpec
} from "@hearth/core";
import { assertTransition, defaultConversationSettings, effectivePermissionProfile, TASK_STATUS_LABELS, TASK_STATUSES } from "@hearth/core";
import { HearthStore, type PageOptions } from "@hearth/eventlog";
import { resolveRepoPath } from "./config.ts";
import { EventBus } from "./events.ts";
import { executorName, listExecutors, resolveExecutorFromEnabled, resolveExecutorLocked } from "./executors.ts";
import { buildTaskResultAnswer, buildTaskStatusMessage, selectPrimaryAnswerArtifact, summaryLooksLikePointer, TASK_ANSWER_FILE_BYTES_LIMIT } from "./task-status-messages.ts";
import { GITHUB_NETWORK_HOSTS, wantsGithubAccess, wantsPublicWebResearch } from "./task-intent.ts";
import { approvalView } from "./approval-display.ts";
import { validateVerificationSpec } from "./evidence/verification.ts";

export interface CreateTaskInput {
  executionMode?: TaskRecord["executionMode"];
  externalRef?: string;
  requestHash?: string;
  title?: string;
  goal?: string;
  goalId?: string;
  planId?: string;
  mode?: TaskRecord["mode"];
  textInput?: string;
  sourceItemIds?: string[];
  fileInputs?: { label: string; path: string }[];
  inputs?: TaskInput[];
  url?: string;
  networkHosts?: string[];
  /** Host callers may disable text-based network inference and supply an exact allowlist. */
  autoNetworkHosts?: boolean;
  conversationId?: string;
  executorId?: ExecutorId;
  /** Defaults to the host generation active when the task is created. */
  generationId?: string | null;
  /** Plugin capability mode; defaults to the conversation setting or `standard`. */
  capabilityMode?: string;
  taskKind?: TaskKind;
  expectedOutputs?: string[];
  /** Optional acceptance spec. Invalid specs are rejected before a task is created. */
  verification?: TaskVerificationSpec;
  permissions?: TaskPermissions;
  outputDir?: string;
  methodId?: string;
  methodVersion?: number;
  projectId?: string;
  workspacePath?: string;
  mcpServerIds?: string[];
  /** Task-level harness variant; validated by the scheduler/evidence plane at run start. */
  harnessVariantId?: string | null;
}

export class TaskInputSelectionError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "TaskInputSelectionError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class TaskNotFoundError extends Error {
  readonly taskId: string;

  constructor(taskId: string) {
    super(`任务不存在：${taskId}`);
    this.name = "TaskNotFoundError";
    this.taskId = taskId;
  }
}

export class TaskProposalNotFoundError extends Error {
  constructor(proposalId: string) {
    super(`任务提案不存在：${proposalId}`);
    this.name = "TaskProposalNotFoundError";
  }
}

export interface TaskView {
  task: TaskRecord;
  runs: ReturnType<HearthStore["listRuns"]>;
  approvals: ApprovalView[];
  resume: TaskResumeReference | null;
  artifacts: ReturnType<HearthStore["listArtifacts"]>;
  effects: ReturnType<HearthStore["listEffects"]>;
  followUps: TaskFollowUpRecord[];
  checkpoints: RunCheckpointRecord[];
  events: ReturnType<HearthStore["listEvents"]>;
  eventTotal: number;
}

export interface EventWindowQuery {
  limit: number;
  afterSeq?: number | undefined;
  beforeSeq?: number | undefined;
  taskId?: string | undefined;
  type?: string | undefined;
}

export interface ExportSnapshot {
  format: "hearth-export";
  version: 1;
  exportedAt: string;
  tasks: TaskRecord[];
  runs: RunRecord[];
  approvals: ApprovalRecord[];
  artifacts: ArtifactRecord[];
  effects: EffectRecord[];
  followUps: TaskFollowUpRecord[];
  events: ReturnType<HearthStore["listEvents"]>;
}

const VIEW_EVENT_TAIL = 200;

export class HearthService {
  readonly store: HearthStore;
  readonly bus = new EventBus();
  private contextSink: ((message: ChatMessageRecord) => void) | null = null;
  private generationIdProvider: (() => string | null) | null = null;

  constructor(store: HearthStore) {
    this.store = store;
  }

  setContextSink(sink: ((message: ChatMessageRecord) => void) | null): void {
    this.contextSink = sink;
  }

  setGenerationIdProvider(provider: (() => string | null) | null): void {
    this.generationIdProvider = provider;
  }

  createTask(input: CreateTaskInput): TaskRecord {
    const now = new Date().toISOString();
    const project = input.projectId ? this.store.getLocalProject(input.projectId) : null;
    if (input.projectId && !project) {
      throw new TaskInputSelectionError("PROJECT_NOT_FOUND", "选择的本地项目不存在", 404);
    }
    const id = `CUSTOM-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
    const inputs: TaskInput[] = [];
    if (input.inputs) inputs.push(...input.inputs);
    if (project && inputs.some((item) => item.kind === "github")) {
      throw new TaskInputSelectionError("PROJECT_GITHUB_CONFLICT", "本地项目任务不能同时包含 GitHub 仓库输入", 409);
    }
    const sourceItemIds = [...new Set(input.sourceItemIds ?? [])];
    if (sourceItemIds.length > 20) {
      throw new TaskInputSelectionError("TOO_MANY_SOURCE_ITEMS", "一次最多附加 20 个来源条目", 400);
    }
    for (const itemId of sourceItemIds) {
      const item = this.store.getSourceItem(itemId);
      if (!item) throw new TaskInputSelectionError("SOURCE_ITEM_NOT_FOUND", "选择的来源条目不存在", 404);
      const source = this.store.getSource(item.sourceId);
      if (!source) throw new TaskInputSelectionError("SOURCE_NOT_FOUND", "来源条目所属来源不存在", 404);
      if (source.status === "disconnected") {
        throw new TaskInputSelectionError("SOURCE_DISCONNECTED", `来源“${source.displayName}”已断开，不能新建任务`, 409);
      }
      if (item.status !== "ready" || !item.contentPath || !item.contentHash) {
        throw new TaskInputSelectionError("SOURCE_ITEM_NOT_READY", `来源条目“${item.label}”不可用，请重新读取来源`, 409);
      }
      inputs.push({
        kind: "source",
        label: `${source.displayName} · ${item.title || item.label}`,
        value: item.id,
        sha256: item.contentHash,
        source: {
          sourceId: source.id,
          sourceKind: source.kind,
          sourceName: source.displayName,
          itemId: item.id,
          itemKey: item.itemKey,
          title: item.title,
          locator: item.locator,
          fetchedAt: item.fetchedAt,
          contentHash: item.contentHash,
          coverage: item.coverage
        }
      });
    }
    for (const file of input.fileInputs ?? []) {
      inputs.push({ kind: "file", label: file.label, value: file.path });
    }
    let networkHosts = input.networkHosts ?? [];
    if (input.autoNetworkHosts !== false && wantsGithubAccess([input.title, input.goal, input.textInput].filter(Boolean).join("\n"))) {
      networkHosts = [...new Set([...networkHosts, ...GITHUB_NETWORK_HOSTS])];
    }
    if (input.autoNetworkHosts !== false && wantsPublicWebResearch([input.title, input.goal, input.textInput].filter(Boolean).join("\n"))) {
      networkHosts = [...new Set([...networkHosts, "*"])];
    }
    if (input.url) {
      inputs.push({ kind: "url", label: "网页", value: input.url });
      try {
        const host = new URL(input.url).hostname;
        if (host) networkHosts = [...new Set([...networkHosts, host])];
      } catch {
        throw new TaskInputSelectionError("INVALID_URL", "网址格式不正确", 400);
      }
    }
    if (input.textInput) inputs.push({ kind: "text", label: "用户请求", value: input.textInput });
    const workspacePath = input.workspacePath ? resolve(input.workspacePath) : null;
    if (workspacePath) {
      if (!existsSync(workspacePath) || !statSync(workspacePath).isDirectory()) {
        throw new TaskInputSelectionError("WORKSPACE_NOT_FOUND", "指定的工作目录不存在", 404);
      }
      inputs.push({ kind: "workspace", label: "工作目录", value: realpathSync.native(workspacePath) });
    }
    const executorId = input.executorId ?? "native";
    const taskKind = input.taskKind ?? (project || workspacePath ? "workspace" : "general");
    const mcpServerIds = this.validateMcpServerIds(input.mcpServerIds);
    const expectedOutputs = input.expectedOutputs ?? [];
    for (const output of expectedOutputs) {
      const clean = output.replace(/\\/g, "/").replace(/[\\/]+$/, "");
      if (
        isAbsolute(output)
        || /^[a-zA-Z]:/.test(output)
        || clean.split("/").some((segment) => segment === "..")
        || clean.length === 0
        || clean === "."
      ) {
        throw new TaskInputSelectionError(
          "INVALID_EXPECTED_OUTPUT",
          `期望产物必须是任务目录内的相对路径：${output}`,
          400
        );
      }
    }
    let verification: TaskVerificationSpec | null = null;
    if (input.verification) {
      const checked = validateVerificationSpec(input.verification);
      if (!checked.ok) {
        throw new TaskInputSelectionError(
          "INVALID_VERIFICATION",
          `验收规格不合法：${checked.errors.join("；")}`,
          400
        );
      }
      verification = checked.spec as unknown as TaskVerificationSpec;
    }
    const defaultRoot = workspacePath ?? (project ? resolve(project.path) : null);
    const permissions = resolveTaskPermissions({
      requested: input.permissions,
      defaultRoot,
      networkHosts
    });
    const task: TaskRecord = {
      id,
      ...(input.executionMode ? { executionMode: input.executionMode } : {}),
      goalId: input.goalId ?? null,
      planId: input.planId ?? null,
      mode: input.mode ?? "build",
      ...(input.externalRef ? { externalRef: input.externalRef, requestHash: input.requestHash ?? null } : {}),
      templateId: null,
      title: input.title?.trim() || "未命名任务",
      goal: input.goal?.trim() || input.textInput?.trim() || "完成用户描述的任务",
      status: "queued",
      createdAt: now,
      updatedAt: now,
      deadline: null,
      inputs,
      networkHosts,
      outputDir: input.outputDir ?? `.hearth/artifacts/${id}`,
      currentRunId: null,
      nextAction: "等待执行",
      error: null,
      resultSummary: null,
      conversationId: input.conversationId ?? null,
      executorId,
      generationId: input.generationId === undefined ? this.generationIdProvider?.() ?? null : input.generationId,
      capabilityMode: input.capabilityMode
        ?? this.store.getConversation(input.conversationId ?? "")?.settings?.capabilityMode
        ?? "standard",
      taskKind,
      expectedOutputs,
      ...(verification ? { verification } : {}),
      ...(permissions ? { permissions } : {}),
      methodId: input.methodId ?? null,
      methodVersion: input.methodVersion ?? null,
      ...(input.harnessVariantId ? { harnessVariantId: input.harnessVariantId } : {}),
      ...(mcpServerIds.length > 0 ? { mcpServerIds } : {}),
      ...(project ? { projectId: project.id } : {})
    };
    const event = this.store.appendEvent({ type: "task.created", taskId: id, payload: task });
    this.bus.publish(event);
    return task;
  }

  listTasks(): TaskRecord[] {
    return this.store.listTasks();
  }

  exportSnapshot(): ExportSnapshot {
    const tasks = this.store.listTasks();
    return {
      format: "hearth-export",
      version: 1,
      exportedAt: new Date().toISOString(),
      tasks,
      runs: tasks.flatMap((task) => this.store.listRuns(task.id)),
      approvals: tasks.flatMap((task) => this.store.listApprovals(task.id)),
      artifacts: this.store.listAllArtifacts(),
      effects: this.store.listAllEffects(),
      followUps: tasks.flatMap((task) => this.store.listTaskFollowUps(task.id)),
      events: this.store.listEvents(0)
    };
  }

  view(taskId: string): TaskView | null {
    const task = this.store.getTask(taskId);
    if (!task) return null;
    const events = this.store.listEvents(0, taskId);
    const runs = this.store.listRuns(taskId);
    // A restart or an interrupted run leaves the task recoverable. Keep the
    // checkpoint exposed so the UI can offer the same "continue" button Codex
    // shows after the app restarts, instead of forcing a fresh retry.
    const resumableStatus = task.status === "paused" || task.status === "recoverable" || task.status === "failed";
    const checkpoint = resumableStatus && task.currentRunId
      ? this.store.latestRunCheckpoint(task.currentRunId)
      : null;
    const resumableCheckpoint = checkpoint?.kind === "final" ? null : checkpoint;
    return {
      task,
      runs,
      approvals: this.store.listApprovals(taskId).map(approvalView),
      resume: resumableCheckpoint ? {
        taskId,
        runId: resumableCheckpoint.runId,
        checkpointSeq: resumableCheckpoint.seq,
        checkpointKind: resumableCheckpoint.kind
      } : null,
      artifacts: this.store.listArtifacts(taskId),
      effects: this.store.listEffects(taskId),
      followUps: this.store.listTaskFollowUps(taskId),
      checkpoints: runs.flatMap((run) => this.store.listRunCheckpoints(run.id)),
      events: events.slice(-VIEW_EVENT_TAIL),
      eventTotal: events.length
    };
  }

  listTaskItems(): TaskListItem[] {
    const runAggregates = this.store.runAggregatesByTask();
    const artifactCounts = this.store.artifactCountsByTask();
    const effectAggregates = this.store.effectAggregatesByTask();
    const pendingApprovals = this.store.pendingApprovalByTask();
    return this.store.listTasks().map((task) => {
      const runs = runAggregates.get(task.id);
      return {
        ...task,
        summary: {
          runs: runs?.runs ?? 0,
          lastDurationMs: runs?.lastDurationMs ?? null,
          lastUsage: runs?.lastUsage ?? null,
          artifacts: artifactCounts.get(task.id) ?? 0,
          phase: taskPhase(task),
          deliverables: visibleDeliverables(this.store.listArtifacts(task.id), task.expectedOutputs),
          effects: effectAggregates.get(task.id) ?? { total: 0, uncertain: 0 },
          approvalId: pendingApprovals.get(task.id) ?? null
        }
      };
    });
  }

  listRunItems(opts: PageOptions): { runs: RunListItem[]; total: number } {
    const titles = this.taskTitles();
    const page = this.store.listRunsPage(opts);
    return {
      runs: page.runs.map((run) => ({ ...run, taskTitle: titles.get(run.taskId) ?? "未命名任务" })),
      total: page.total
    };
  }

  listApprovalItems(opts: PageOptions & { brief?: boolean }): { approvals: ApprovalListItem[]; total: number } {
    const titles = this.taskTitles();
    const page = this.store.listApprovalsPage(opts);
    return {
      approvals: page.approvals.map((approval) => {
        let projected = approval;
        if (opts.brief) {
          projected = {
            ...approval,
            target: omitKey(approval.target, "body"),
            preview: omitKey(approval.preview, "body")
          };
        }
        return {
          ...approvalView(projected),
          ...(opts.brief ? { display: null } : {}),
          taskTitle: titles.get(approval.taskId) ?? "未命名任务"
        };
      }),
      total: page.total
    };
  }

  listEffectItems(opts: PageOptions): { effects: EffectListItem[]; total: number } {
    const titles = this.taskTitles();
    const page = this.store.listEffectsPage(opts);
    return {
      effects: page.effects.map((effect) => ({ ...effect, taskTitle: titles.get(effect.taskId) ?? "未命名任务" })),
      total: page.total
    };
  }

  eventWindow(query: EventWindowQuery): EventWindow {
    const events = this.store.listEventsWindow(query);
    const first = events.at(0);
    const last = events.at(-1);
    const full = events.length === query.limit;
    const forward = query.afterSeq !== undefined && query.beforeSeq === undefined;
    return {
      events,
      total: this.store.countEvents(query.taskId, query.type),
      nextAfter: forward && full && last ? last.seq : null,
      nextBefore: !forward && full && first ? first.seq : null
    };
  }


  taskTitles(): Map<string, string> {
    return new Map(this.store.listTasks().map((task) => [task.id, task.title]));
  }

  updateTask(taskId: string, patch: Partial<Pick<TaskRecord, "status" | "title" | "goal" | "goalId" | "planId" | "mode" | "currentRunId" | "nextAction" | "error" | "resultSummary" | "waitingKind" | "conversationId" | "executorId" | "taskKind" | "expectedOutputs" | "permissions" | "pendingInput" | "methodId" | "methodVersion" | "projectId" | "networkHosts" | "inputs" | "outputDir" | "pinnedAt" | "archivedAt" | "budgetOverride" | "executionMode" | "mcpServerIds" | "generationId" | "capabilityMode">>, runId?: string): TaskRecord {
    const task = this.requireTask(taskId);
    if (patch.status && patch.status !== task.status) assertTransition(task.status, patch.status);
    const previousStatus = task.status;
    const statusChanged = Boolean(patch.status && patch.status !== previousStatus);
    const event = this.store.appendEvent({
      type: "task.updated",
      taskId,
      runId: runId ?? task.currentRunId,
      payload: { ...patch, updatedAt: new Date().toISOString() }
    });
    this.bus.publish(event);
    const updated = this.requireTask(taskId);
    if (statusChanged) this.appendTaskStatusMessage(updated, previousStatus);
    return updated;
  }

  setTaskMcpServerIds(taskId: string, serverIds: string[]): TaskRecord {
    this.requireTask(taskId);
    return this.updateTask(taskId, { mcpServerIds: this.validateMcpServerIds(serverIds) });
  }

  setTaskOrganization(taskId: string, patch: { pinned?: boolean; archived?: boolean }): TaskRecord {
    const task = this.requireTask(taskId);
    const now = new Date().toISOString();
    return this.updateTask(taskId, {
      ...(patch.pinned === undefined ? {} : { pinnedAt: patch.pinned ? task.pinnedAt ?? now : null }),
      ...(patch.archived === undefined ? {} : { archivedAt: patch.archived ? task.archivedAt ?? now : null })
    });
  }

  conversationSettings(conversationId: string | null | undefined): ConversationSettings | null {
    if (!conversationId) return null;
    return this.store.getConversation(conversationId)?.settings ?? null;
  }

  approvalModeForTask(task: TaskRecord): ApprovalMode {
    // 任务上冻结的审批模式优先；老任务没有该字段时回落到发起会话的设置。
    const frozen = task.permissions?.approvalMode;
    if (frozen) return frozen;
    return this.conversationSettings(task.conversationId)?.approvalMode ?? "workspace";
  }

  /**
   * 动作策略看到的权限档位。文件系统档位优先于审批模式：只读档位即便审批全开
   * 也不能写；审批模式只决定「要不要问」，档位决定「能不能做」。
   */
  permissionModeForTask(task: TaskRecord): PermissionMode {
    switch (effectivePermissionProfile(task.permissions)) {
      case "read-only":
        return "read-only";
      case "workspace":
        return "workspace";
      case "trusted":
      case "danger":
        return "full";
      default:
        break;
    }
    const mode = this.approvalModeForTask(task);
    return mode === "necessary" ? "guarded" : mode;
  }

  appendChatMessage(message: ChatMessageRecord): ChatMessageRecord {
    const stored = this.store.createChatMessage(message);
    const event = this.store.appendEvent({
      type: "chat.message.created",
      taskId: message.taskId,
      payload: { message: stored, conversationId: message.conversationId }
    });
    this.bus.publish(event);
    try {
      this.contextSink?.(stored);
    } catch {
      // Context capture is best effort and never blocks chat delivery.
    }
    return stored;
  }

  private upsertTaskStatusChatMessage(message: ChatMessageRecord): ChatMessageRecord {
    const { message: stored, created } = this.store.upsertTaskStatusMessage(message);
    const event = this.store.appendEvent({
      type: created ? "chat.message.created" : "chat.message.updated",
      taskId: message.taskId,
      payload: { message: stored, conversationId: message.conversationId }
    });
    this.bus.publish(event);
    try {
      this.contextSink?.(stored);
    } catch {
      // Context capture is best effort and never blocks chat delivery.
    }
    return stored;
  }

  private validateMcpServerIds(input: string[] | undefined): string[] {
    const serverIds = [...new Set(input ?? [])];
    if (serverIds.length > 8) {
      throw new TaskInputSelectionError("TOO_MANY_MCP_SERVERS", "一次任务最多选择 8 个 MCP 服务器", 400);
    }
    for (const serverId of serverIds) {
      const server = this.store.getMcpServer(serverId);
      if (!server) throw new TaskInputSelectionError("MCP_SERVER_NOT_FOUND", "选择的 MCP 服务器不存在", 404);
      if (!server.enabled) throw new TaskInputSelectionError("MCP_SERVER_DISABLED", `MCP 服务器“${server.name}”已停用`, 409);
      if (server.status !== "ready") {
        throw new TaskInputSelectionError("MCP_SERVER_NOT_READY", `MCP 服务器“${server.name}”尚未连接成功，请先重新探测`, 409);
      }
    }
    return serverIds;
  }

  private appendTaskStatusMessage(task: TaskRecord, previousStatus: TaskStatus): void {
    if (!task.conversationId) return;
    const conversation = this.store.getConversation(task.conversationId);
    if (!conversation) return;
    const approval = task.status === "waiting_approval"
      ? this.store.listApprovals(task.id).find((item) => item.status === "pending")
      : null;
    const runs = this.store.listRuns(task.id);
    const attempt = task.status === "queued" ? runs.length + 1 : Math.max(runs.length, 1);
    const content = buildTaskStatusMessage({
      task,
      previousStatus,
      approvalMode: conversation.settings.approvalMode,
      approvalSummary: approval?.summary ?? task.nextAction,
      attempt
    });
    this.upsertTaskStatusChatMessage({
      id: randomUUID(),
      conversationId: task.conversationId ?? null,
      role: "assistant",
      content,
      taskId: task.id,
      attachments: [],
      createdAt: new Date().toISOString(),
      kind: "task_status",
      taskStatus: task.status
    });
    if (task.status === "completed") {
      const hasGoalFinalAnswer = Boolean(
        task.goalId
        && task.conversationId
        && this.store.listChatMessages(task.conversationId)
          .some((message) => message.id === `goal-final-${task.goalId}`)
      );
      if (!hasGoalFinalAnswer) {
        const artifacts = this.store.listArtifacts(task.id);
        const answerBody = this.taskAnswerBody(task, artifacts);
        this.appendChatMessage({
          id: randomUUID(),
          conversationId: task.conversationId ?? null,
          role: "assistant",
          content: buildTaskResultAnswer(
            { task, artifacts, ...(answerBody ? { answerBody } : {}) },
            { includeFiles: false }
          ),
          taskId: task.id,
          attachments: [],
          createdAt: new Date().toISOString(),
          kind: "text",
          taskStatus: "completed"
        });
      }
    }
  }

  /**
   * Read the primary result document so the final chat answer can contain the
   * actual conclusion instead of a pointer to result.md. Large or binary
   * artifacts are left to the sidebar.
   */
  private taskAnswerBody(task: TaskRecord, artifacts: ArtifactRecord[]): string {
    try {
      const primary = selectPrimaryAnswerArtifact(task, artifacts, {
        allowAnyText: summaryLooksLikePointer(task.resultSummary)
      });
      if (!primary?.absolutePath) return "";
      if (primary.bytes > TASK_ANSWER_FILE_BYTES_LIMIT) return "";
      const text = readFileSync(primary.absolutePath, "utf8").trim();
      if (!text || text.includes("\u0000")) return "";
      return text;
    } catch {
      return "";
    }
  }

  createRun(run: RunRecord): RunRecord {
    this.store.appendEvent({ type: "run.created", taskId: run.taskId, runId: run.id, payload: run });
    return run;
  }

  updateRun(runId: string, taskId: string, patch: Partial<Pick<RunRecord, "status" | "threadId" | "startedAt" | "endedAt" | "failure" | "usage" | "executorId" | "checkpointSeq" | "budget">>): void {
    const event = this.store.appendEvent({
      type: "run.updated",
      taskId,
      runId,
      payload: patch
    });
    this.bus.publish(event);
  }

  createRunCheckpoint(checkpoint: RunCheckpointRecord): RunCheckpointRecord {
    const event = this.store.appendEvent({
      type: "run.checkpoint.created",
      taskId: checkpoint.taskId,
      runId: checkpoint.runId,
      payload: checkpoint
    });
    this.bus.publish(event);
    return checkpoint;
  }

  listRunCheckpoints(runId: string): RunCheckpointRecord[] {
    return this.store.listRunCheckpoints(runId);
  }

  latestRunCheckpoint(runId: string): RunCheckpointRecord | null {
    return this.store.latestRunCheckpoint(runId);
  }

  createTaskProposal(input: {
    conversationId: string;
    title: string;
    goal: string;
    executorId: ExecutorId;
    taskKind: TaskKind;
    expectedOutputs: string[];
    permissions: TaskPermissions;
    inputs?: TaskInput[];
    reason: string;
    ttlMs?: number;
  }): TaskProposalRecord {
    const now = new Date();
    const proposal: TaskProposalRecord = {
      id: `PROP-${randomUUID()}`,
      conversationId: input.conversationId,
      title: input.title,
      goal: input.goal,
      executorId: input.executorId,
      taskKind: input.taskKind,
      expectedOutputs: input.expectedOutputs,
      permissions: input.permissions,
      inputs: input.inputs ?? [],
      reason: input.reason,
      status: "pending",
      expiresAt: new Date(now.getTime() + (input.ttlMs ?? 15 * 60_000)).toISOString(),
      createdAt: now.toISOString(),
      decidedAt: null
    };
    const event = this.store.appendEvent({ type: "task.proposal.created", payload: proposal });
    this.bus.publish(event);
    return proposal;
  }

  updateTaskProposal(id: string, patch: Partial<Pick<TaskProposalRecord, "status" | "decidedAt">>): TaskProposalRecord {
    const updated = this.store.updateTaskProposal(id, patch);
    if (!updated) throw new TaskProposalNotFoundError(id);
    const event = this.store.appendEvent({ type: "task.proposal.updated", payload: updated });
    this.bus.publish(event);
    return updated;
  }

  createTaskFollowUp(
    taskId: string,
    content: string,
    mode: TaskFollowUpRecord["mode"],
    origin: TaskFollowUpRecord["origin"] = "user"
  ): TaskFollowUpRecord {
    const task = this.requireTask(taskId);
    const now = new Date().toISOString();
    const record: TaskFollowUpRecord = {
      id: randomUUID(),
      taskId,
      conversationId: task.conversationId ?? null,
      content,
      mode,
      status: mode === "steer" ? "steering" : "queued",
      origin,
      appliedRunId: null,
      error: null,
      createdAt: now,
      updatedAt: now
    };
    const event = this.store.appendEvent({ type: "task.follow-up.created", taskId, payload: record });
    this.bus.publish(event);
    if (task.conversationId && origin !== "goal") {
      this.appendChatMessage({
        id: randomUUID(),
        conversationId: task.conversationId,
        role: "user",
        content,
        taskId,
        attachments: [],
        createdAt: now
      });
    }
    return record;
  }

  updateTaskFollowUp(
    id: string,
    patch: Partial<Pick<TaskFollowUpRecord, "content" | "status" | "appliedRunId" | "error">>
  ): TaskFollowUpRecord {
    const updated = this.store.updateTaskFollowUp(id, {
      ...patch,
      updatedAt: new Date().toISOString()
    });
    if (!updated) throw new Error(`Task follow-up not found: ${id}`);
    const event = this.store.appendEvent({
      type: "task.follow-up.updated",
      taskId: updated.taskId,
      runId: updated.appliedRunId,
      payload: updated
    });
    this.bus.publish(event);
    return updated;
  }

  confirmTaskProposal(
    id: string,
    available: Record<ExecutorId, boolean> = defaultExecutorAvailability(),
    options: { projectId?: string | null | undefined } = {}
  ): { proposal: TaskProposalRecord; task: TaskRecord } {
    const proposal = this.requireProposal(id);
    if (proposal.status !== "pending") throw new Error(`提案状态不能确认：${proposal.status}`);
    if (Date.parse(proposal.expiresAt) <= Date.now()) {
      this.updateTaskProposal(id, { status: "expired", decidedAt: new Date().toISOString() });
      throw new Error("提案已过期，请重新发起");
    }
    const conversationSettings = this.conversationSettings(proposal.conversationId);
    const enabled = conversationSettings?.executorEnabled ?? defaultConversationSettings().executorEnabled;
    const lockedExecutorId = conversationSettings?.preferredExecutorId ?? null;
    const resolution = lockedExecutorId
      ? resolveExecutorLocked(lockedExecutorId, enabled, available)
      : resolveExecutorFromEnabled(proposal.executorId, enabled, available);
    if (!resolution.executorId) {
      if (lockedExecutorId) {
        throw new Error(`已锁定 ${executorName(lockedExecutorId)}，但${resolution.reason ?? "当前无法执行"}。请检查执行器设置，或取消锁定后重试`);
      }
      throw new Error("所有执行器都已关闭，请先在对话输入框上方启用一个执行器，再确认任务");
    }
    const executorId: ExecutorId = resolution.executorId;
    const reroutedFrom = resolution.reroutedFrom;
    const projectId = options.projectId?.trim()
      || this.store.getConversation(proposal.conversationId)?.projectId
      || null;
    const task = this.createTask({
      title: proposal.title,
      goal: proposal.goal,
      conversationId: proposal.conversationId,
      executorId,
      taskKind: projectId ? "workspace" : proposal.taskKind,
      expectedOutputs: proposal.expectedOutputs,
      permissions: proposal.permissions,
      inputs: proposal.inputs,
      networkHosts: proposal.permissions.networkHosts,
      ...(projectId ? { projectId } : {})
    });
    const updated = this.updateTaskProposal(id, { status: "confirmed", decidedAt: new Date().toISOString() });
    this.appendChatMessage({
      id: randomUUID(),
      conversationId: proposal.conversationId,
      role: "assistant",
      content: `任务「${task.title}」已确认并排队。\n\n执行器：${executorName(executorId)}${reroutedFrom
        ? `\n\n${resolution.reason ?? "原执行器不可用"}，已自动改由 ${executorName(executorId)} 接管。`
        : ""}`,
      taskId: task.id,
      attachments: [],
      createdAt: new Date().toISOString(),
      kind: "task_status",
      taskStatus: "queued"
    });
    return { proposal: updated, task };
  }

  rejectTaskProposal(id: string): TaskProposalRecord {
    const proposal = this.requireProposal(id);
    if (proposal.status !== "pending") throw new Error(`提案状态不能拒绝：${proposal.status}`);
    return this.updateTaskProposal(id, { status: "rejected", decidedAt: new Date().toISOString() });
  }

  requireProposal(id: string): TaskProposalRecord {
    const proposal = this.store.getTaskProposal(id);
    if (!proposal) throw new TaskProposalNotFoundError(id);
    return proposal;
  }

  publishArtifact(artifact: ArtifactRecord): ArtifactRecord {
    const event = this.store.appendEvent({
      type: "artifact.published",
      taskId: artifact.taskId,
      runId: artifact.runId,
      payload: artifact
    });
    this.bus.publish(event);
    return artifact;
  }

  createApproval(approval: ApprovalRecord): ApprovalRecord {
    const event = this.store.appendEvent({
      type: "approval.created",
      taskId: approval.taskId,
      runId: approval.runId,
      payload: approval
    });
    this.bus.publish(event);
    return approval;
  }

  updateApproval(
    approvalId: string,
    patch: Partial<Pick<ApprovalRecord,
      "status" | "decidedAt" | "effectId" | "goalId" | "actionDigest" | "permissionMode" |
      "context" | "maxUses" | "usedCount" | "approvedBy" | "issuedAt" | "revokedAt" |
      "action" | "rejectionCount">>
  ): ApprovalRecord {
    const current = this.store.getApproval(approvalId);
    if (!current) throw new Error(`Approval not found: ${approvalId}`);
    const event = this.store.appendEvent({
      type: "approval.updated",
      taskId: current.taskId,
      runId: current.runId,
      payload: { id: approvalId, ...patch }
    });
    this.bus.publish(event);
    const updated = this.store.getApproval(approvalId);
    if (!updated) throw new Error(`Approval projection missing: ${approvalId}`);
    return updated;
  }

  createEffect(effect: EffectRecord): EffectRecord {
    const event = this.store.appendEvent({
      type: "effect.created",
      taskId: effect.taskId,
      payload: effect
    });
    this.bus.publish(event);
    return effect;
  }

  updateEffect(
    effectId: string,
    patch: Partial<Pick<EffectRecord,
      "status" | "receipt" | "error" | "updatedAt" | "goalId" | "effectType" |
      "replayPolicy" | "actionDigest" | "resolvedActionDigest" | "attemptCount" |
      "maxAttempts" | "leaseOwner" | "leaseExpiresAt" | "availableAt" | "provider" |
      "providerRef" | "reconcileRef" | "reconciledAt" | "targetKey" | "suspendReason">>
  ): EffectRecord {
    const current = this.store.getEffect(effectId);
    if (!current) throw new Error(`Effect not found: ${effectId}`);
    const event = this.store.appendEvent({
      type: "effect.updated",
      taskId: current.taskId,
      payload: { id: effectId, ...patch }
    });
    this.bus.publish(event);
    const updated = this.store.getEffect(effectId);
    if (!updated) throw new Error(`Effect projection missing: ${effectId}`);
    return updated;
  }

  createReconcileItem(item: ReconcileItem): ReconcileItem {
    const event = this.store.appendEvent({
      type: "reconcile.opened",
      taskId: item.taskId,
      payload: item
    });
    this.bus.publish(event);
    return item;
  }

  updateReconcileItem(
    itemId: string,
    patch: Partial<Pick<ReconcileItem,
      "status" | "reason" | "attempted" | "suggestedActions" | "checkCount" |
      "resolutionNote" | "updatedAt" | "resolvedAt">>
  ): ReconcileItem {
    const current = this.store.getReconcileItem(itemId);
    if (!current) throw new Error(`Reconcile item not found: ${itemId}`);
    const next: ReconcileItem = { ...current, ...patch };
    const type = patch.status === "resolved_committed" || patch.status === "resolved_absent" || patch.status === "abandoned"
      ? "reconcile.resolved"
      : "reconcile.updated";
    const event = this.store.appendEvent({
      type,
      taskId: current.taskId,
      payload: next
    });
    this.bus.publish(event);
    const updated = this.store.getReconcileItem(itemId);
    if (!updated) throw new Error(`Reconcile projection missing: ${itemId}`);
    return updated;
  }

  createPairingRequest(request: DevicePairingRequest): DevicePairingRequest {
    const event = this.store.appendEvent({ type: "device.pairing-requested", payload: request });
    this.bus.publish(event);
    return request;
  }

  updatePairingRequest(request: DevicePairingRequest): DevicePairingRequest {
    const event = this.store.appendEvent({ type: "device.pairing-updated", payload: request });
    this.bus.publish(event);
    return request;
  }

  createDevice(device: DeviceRecord): DeviceRecord {
    const event = this.store.appendEvent({ type: "device.paired", payload: device });
    this.bus.publish(event);
    return device;
  }

  updateDevice(device: DeviceRecord): DeviceRecord {
    const event = this.store.appendEvent({ type: "device.updated", payload: device });
    this.bus.publish(event);
    return device;
  }

  createDesktopSession(session: DesktopSessionRecord): DesktopSessionRecord {
    const event = this.store.appendEvent({ type: "desktop.session.created", payload: session });
    this.bus.publish(event);
    return session;
  }

  updateDesktopSession(session: DesktopSessionRecord): DesktopSessionRecord {
    const event = this.store.appendEvent({ type: "desktop.session.updated", payload: session });
    this.bus.publish(event);
    return session;
  }

  updateDesktopFrame(frame: DesktopFrameRecord): DesktopFrameRecord {
    const event = this.store.appendEvent({ type: "desktop.frame.updated", payload: frame });
    this.bus.publish(event);
    return frame;
  }

  createDesktopCommand(command: DesktopCommandRecord): DesktopCommandRecord {
    const event = this.store.appendEvent({ type: "desktop.command.created", payload: command });
    this.bus.publish(event);
    return command;
  }

  updateDesktopCommand(command: DesktopCommandRecord): DesktopCommandRecord {
    const event = this.store.appendEvent({ type: "desktop.command.updated", payload: command });
    this.bus.publish(event);
    return command;
  }

  requireTask(taskId: string): TaskRecord {
    const task = this.store.getTask(taskId);
    if (!task) throw new TaskNotFoundError(taskId);
    return task;
  }

  validateInputFiles(task: TaskRecord): void {
    for (const input of task.inputs) {
      if (input.kind === "file" && !existsSync(resolveRepoPath(input.value))) {
        throw new Error(`Missing input file: ${input.value}`);
      }
    }
  }

  allowedNetworkHosts(task: TaskRecord): string[] {
    return [...task.networkHosts];
  }

  statusLabel(status: TaskStatus): string {
    return TASK_STATUS_LABELS[status];
  }
}

function taskPhase(task: TaskRecord): string {
  if (task.status === "running") return task.nextAction || "正在执行";
  return TASK_STATUS_LABELS[task.status];
}

export function visibleDeliverables(artifacts: ArtifactRecord[], expectedOutputs?: string[]): TaskDeliverable[] {
  return artifacts
    .filter((artifact) => {
      const path = artifact.relativePath.replace(/\\/g, "/");
      if (path === "run-manifest.json" || path === "pr-preview.json") return false;
      if (path.startsWith("inputs/") || path.startsWith("runtime/") || path.startsWith(".hearth/")) return false;
      if (path.toLowerCase().endsWith(".json") && !isExpectedPath(path, expectedOutputs)) return false;
      return true;
    })
    .map((artifact) => ({
      id: artifact.id,
      name: artifact.relativePath.split("/").pop() ?? artifact.relativePath,
      relativePath: artifact.relativePath,
      mimeType: artifact.mimeType,
      bytes: artifact.bytes
    }));
}

function defaultExecutorAvailability(): Record<ExecutorId, boolean> {
  const available = {} as Record<ExecutorId, boolean>;
  for (const executor of listExecutors()) {
    available[executor.id] = executor.id === "native" || executor.id === "codex";
  }
  return available;
}

function isExpectedPath(path: string, expectedOutputs: string[] | undefined): boolean {
  if (!expectedOutputs) return true;
  return expectedOutputs.some((expected) => {
    const normalized = expected.replace(/\\/g, "/").replace(/\/+$/, "");
    return path === normalized || path.startsWith(`${normalized}/`);
  });
}

function omitKey(record: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key));
}
