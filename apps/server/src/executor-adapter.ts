import type {
  AgentCheckpoint,
  AgentFailure,
  AgentMessage,
  AgentResumeState,
  AgentTool,
  AgentToolAuthorization,
  AgentToolAuthorizationRequest,
  JournalSink,
  OperationLedger,
  RuntimeEvent
} from "@hearth/agent-runtime";
import type {
  BudgetExhaustion,
  ContextSettings,
  PermissionProfile,
  ExecutorId,
  ExecutorSettings,
  RunBudget,
  RunRecord,
  RunUsage,
  TaskProgressDetail,
  TaskRecord,
  TeamOutcome
} from "@hearth/core";
import { defaultApprovalForProfile, networkModeForProfile } from "@hearth/core";
import type { CodexRunOptions, CodexRunResult } from "@hearth/codex-executor";
import { runDeepSeekHarness, type DeepSeekHarnessRunOptions, type DeepSeekHarnessRunResult, type DshApprovalOutcome, type DshApprovalRequest, type DshContextEvent, type DshTeamMemberEvent } from "@hearth/deepseek-executor";
import { executorHome } from "./executor-runtime.ts";
import type { ModelSettings } from "./model-settings.ts";
import type { AgentModeResolution } from "./agent-mode.ts";
import { nativePermissionsFor, withExtraToolPermissions, type NativeRunOptions, type NativeRunResult } from "./native-executor.ts";
import type { EffectiveHarnessConfig } from "./evidence/variant.ts";
import type { ExecutorAvailabilityContextV1, ExecutorContributionV1, ExecutorRunContextV1, ToolDescriptorV1 } from "@hearth/plugin-api";
import type { DegradationDirective } from "./evidence/cost.ts";
import type { PreparedWorkspace } from "./workspace.ts";
import { wantsScreenshot } from "./task-intent.ts";

export type CodexRunner = (options: CodexRunOptions) => Promise<CodexRunResult>;
export type NativeRunner = (options: NativeRunOptions) => Promise<NativeRunResult>;
export type DshRunner = (options: DeepSeekHarnessRunOptions) => Promise<DeepSeekHarnessRunResult>;
export type CodexContextItem = Parameters<NonNullable<CodexRunOptions["onContextItem"]>>[0];

export interface ExecutionOutcome {
  status: "completed" | "waiting_input" | "failed" | "cancelled" | "budget_exceeded";
  finalResponse: string;
  usage: RunUsage | null;
  turns?: number;
  toolCalls?: number;
  threadId: string | null;
  label: string;
  question: string | null;
  planPath?: string | null;
  planMarkdown?: string | null;
  planSubmitted?: boolean;
  waitingKind?: "plan_approval" | "needs_input";
  resume?: AgentResumeState;
  failure?: AgentFailure;
  budgetExhaustion?: Pick<BudgetExhaustion, "dimension" | "limit">;
  /** Team facts the adapter itself can prove (config applied, member events). */
  team?: TeamOutcome;
}

export interface ExecutorAttemptContext {
  task: TaskRecord;
  run: RunRecord;
  prepared: PreparedWorkspace;
  budget: RunBudget;
  /** Task-level harness variant and overrides selected for this run. */
  harness?: EffectiveHarnessConfig | undefined;
  /** Active budget degradation directive; absent/`none` means normal operation. */
  degradation?: DegradationDirective | undefined;
  signal: AbortSignal;
  permissionProfile: PermissionProfile;
  operationLedger?: OperationLedger;
  runtimeJournal?: JournalSink;
  /** Whether the task-pinned generation enables legacy workspace hooks. */
  workspaceHooksEnabled?: boolean;
  isFullPermission?: (() => boolean) | undefined;
  contextSettings: ContextSettings;
  nativeSettings: ModelSettings | null;
  dshSettings: ModelSettings | null;
  executorSettings: ExecutorSettings;
  expectedOutputs: string[];
  mode?: "build" | "plan";
  maxParallelTools?: number;
  activeThreadId?: string;
  extraNativeTools?: AgentTool[];
  nativePromptSections?: string[];
  pluginSystemPrompt?: string;
  skipBuiltinGoalTools?: boolean;
  finishGuards?: Array<() => string | null>;
  mcpServers?: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>;
  steering?: (() => AgentMessage[]) | undefined;
  /** Resolved Team decision for this attempt; absent means legacy single behavior. */
  team?: AgentModeResolution;
  /** External-executor member events (Codex never emits them today). */
  onTeamMember?: (event: DshTeamMemberEvent) => void;
  onProgress: (event: { kind: string; message: string; detail?: TaskProgressDetail }) => void;
  onNativeContextEvent: (event: RuntimeEvent) => void;
  onNativeCheckpoint: (checkpoint: AgentCheckpoint) => void | Promise<void>;
  onAuthorizeTool?: (request: AgentToolAuthorizationRequest) => Promise<AgentToolAuthorization>;
  onDshApprovalRequest?: (request: DshApprovalRequest) => Promise<DshApprovalOutcome>;
  onDshContextItem: (event: DshContextEvent) => void;
  onCodexContextItem: (item: CodexContextItem) => void;
  onCodexThreadStarted: (threadId: string) => void;
  /** Runtime cassette plane (record/replay) for the native executor. */
  cassette?: {
    mode: "record" | "strict_replay" | "live_on_divergence";
    recorder?: import("@hearth/agent-runtime").ExchangeRecorder;
    source?: import("@hearth/agent-runtime").CassetteSource;
    onDivergence?: (info: { category: string; fingerprint: string; detail: Record<string, unknown> }) => void;
  };
  /** Tools exposed to a plugin executor through the host gateway. */
  nativeTools?: AgentTool[];
  onInvokeNativeTool?: (call: { name: string; arguments: unknown; callId?: string }) => Promise<unknown>;
  onModelRequest?: (info: {
    requestFingerprint: string;
    messageCount: number;
    toolCount: number;
    turn: number;
    request: unknown;
  }) => void;
}

export interface ExecutorInvocation extends ExecutorAttemptContext {
  prompt: string;
  resume?: AgentResumeState;
  resumePrompt?: string;
}

export interface ExecutorAvailabilityInput {
  task: TaskRecord;
  prepared: PreparedWorkspace | null;
  settings: ContextSettings;
  executorSettings: ExecutorSettings;
  modelSettings?: ModelSettings | null;
}

export interface ExecutorAvailability {
  ok: boolean;
  reason?: string;
}



function teamOutcome(
  input: ExecutorInvocation,
  options: {
    configApplied: boolean;
    members?: number;
    eventsReceived?: boolean;
    usage?: "full" | "total-only" | "none";
  }
): TeamOutcome | undefined {
  const team = input.team;
  if (!team) return undefined;
  return {
    requested: team.requested,
    effective: team.effective,
    executorId: team.executorId,
    owner: team.owner,
    guarantee: team.guarantee,
    capability: team.capability,
    visibility: team.visibility,
    configApplied: options.configApplied,
    degraded: team.degraded,
    observed: {
      members: options.members ?? 0,
      eventsReceived: options.eventsReceived ?? false,
      source: team.owner
    },
    usage: options.usage ?? "none",
    ...(team.reason ? { reason: team.reason } : {})
  };
}

//用统一接口约定“怎么调用执行器”
export interface ExecutorAdapter {
  id: ExecutorId;
  supportsResume: boolean;
  canRun(input: ExecutorAvailabilityInput): ExecutorAvailability;
  execute(input: ExecutorInvocation): Promise<ExecutionOutcome>;
  resume?(input: ExecutorInvocation & { resume: AgentResumeState }): Promise<ExecutionOutcome>;
}

export class NativeExecutorAdapter implements ExecutorAdapter {
  readonly id = "native" as const;
  readonly supportsResume = true;

  constructor(private readonly runner: NativeRunner) {}

  canRun(_input: ExecutorAvailabilityInput): ExecutorAvailability {
    return { ok: true };
  }

  async execute(input: ExecutorInvocation): Promise<ExecutionOutcome> {
    if (!input.nativeSettings) throw new Error("原生执行器缺少模型设置");
    const resumable = input.resume
      ? {
          ...input.resume,
          messages: input.resumePrompt
            ? [...input.resume.messages, { role: "user" as const, content: input.resumePrompt }]
            : input.resume.messages
        }
      : undefined;
    const permissions = withExtraToolPermissions(nativePermissionsFor(input.task, input.prepared), input.extraNativeTools ?? []);
    const outcome = await this.runner({
      task: input.task,
      prepared: input.prepared,
      settings: input.nativeSettings,
      prompt: input.prompt,
      permissions,
      budget: input.budget,
      signal: input.signal,
      runId: input.run.id,
      taskId: input.task.id,
      ...(input.operationLedger ? { operationLedger: input.operationLedger } : {}),
      ...(input.runtimeJournal ? { journalSink: input.runtimeJournal } : {}),
      ...(input.workspaceHooksEnabled !== undefined ? { workspaceHooksEnabled: input.workspaceHooksEnabled } : {}),
      goalRoot: input.prepared.root,
      checkpointPolicy: { everyTurns: 5, everyToolCalls: 20, maxSnapshots: 40 },
      ...(resumable ? { resume: resumable } : {}),
      ...(input.extraNativeTools?.length ? { extraTools: input.extraNativeTools } : {}),
      ...(input.nativePromptSections?.length ? { pluginPromptSections: input.nativePromptSections } : {}),
      ...(input.pluginSystemPrompt !== undefined ? { pluginSystemPrompt: input.pluginSystemPrompt } : {}),
      ...(input.skipBuiltinGoalTools ? { skipBuiltinGoalTools: true } : {}),
      ...(input.harness ? { harness: input.harness } : {}),
      ...(input.degradation && input.degradation.step !== "none" ? { degradation: input.degradation } : {}),
      ...(input.finishGuards?.length ? { finishGuards: input.finishGuards } : {}),
      ...(input.steering ? { steering: input.steering } : {}),
      expectedOutputs: input.expectedOutputs,
      ...(input.mode ? { mode: input.mode } : {}),
      ...(input.maxParallelTools ? { maxParallelTools: input.maxParallelTools } : {}),
      onProgress: input.onProgress,
      onContextEvent: input.onNativeContextEvent,
      onCheckpoint: input.onNativeCheckpoint,
      ...(input.onAuthorizeTool ? { onAuthorizeTool: input.onAuthorizeTool } : {}),
      ...(input.isFullPermission ? { isFullPermission: input.isFullPermission } : {}),
      ...(input.cassette ? { cassette: input.cassette } : {}),
      ...(input.onModelRequest ? { onModelRequest: input.onModelRequest } : {})
    });
    const team = teamOutcome(input, { configApplied: true, usage: "full" });
    return {
      status: outcome.status,
      finalResponse: outcome.finalResponse,
      usage: outcome.usage,
      turns: outcome.turns,
      toolCalls: outcome.toolCalls,
      threadId: null,
      label: `native / ${input.nativeSettings.model}`,
      question: outcome.question,
      ...(outcome.planPath ? { planPath: outcome.planPath } : {}),
      ...(outcome.waitingKind ? { waitingKind: outcome.waitingKind } : {}),
      ...(input.mode === "plan" && outcome.planSubmitted && (outcome.question || outcome.finalResponse)
        ? { planMarkdown: outcome.finalResponse || outcome.question, planSubmitted: true }
        : {}),
      ...(outcome.failure ? { failure: outcome.failure } : {}),
      ...(outcome.budgetExhaustion ? { budgetExhaustion: outcome.budgetExhaustion } : {}),
      ...(team ? { team } : {}),
      ...(outcome.messages
        ? { resume: { messages: outcome.messages, usage: outcome.usage, turns: outcome.turns, toolCalls: outcome.toolCalls } }
        : {})
    };
  }

  resume(input: ExecutorInvocation & { resume: AgentResumeState }): Promise<ExecutionOutcome> {
    return this.execute(input);
  }
}

export class CodexExecutorAdapter implements ExecutorAdapter {
  readonly id = "codex" as const;
  readonly supportsResume = true;

  constructor(private readonly runner: CodexRunner) {}

  canRun(input: ExecutorAvailabilityInput): ExecutorAvailability {
    if (wantsScreenshot(`${input.task.title}\n${input.task.goal}`) || input.task.permissions?.tools.includes("capture_screen")) {
      return { ok: false, reason: "Codex 不支持桌面截图任务" };
    }
    return { ok: true };
  }

  async execute(input: ExecutorInvocation): Promise<ExecutionOutcome> {
    const planMode = input.mode === "plan";
    const resumeThreadId = planMode ? undefined : input.activeThreadId;
    const permissionProfile = input.permissionProfile;
    const multiAgent = input.team
      ? {
          enabled: input.team.effective === "team",
          maxThreads: 4,
          maxDepth: 1
        }
      : undefined;
    const result = await this.runner({
      workingDirectory: input.prepared.root,
      outDir: input.prepared.outDir,
      prompt: input.prompt,
      signal: input.signal,
      networkAccessEnabled: planMode ? false : executorNetworkAllowed(input, permissionProfile),
      sandboxMode: planMode ? "read-only" : sandboxModeForProfile(permissionProfile),
      approvalPolicy: "never",
      ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}),
      ...(multiAgent ? { multiAgent } : {}),
      ...(resumeThreadId ? { threadId: resumeThreadId } : {}),
      onEvent: (event) => input.onProgress({
        kind: event.type,
        message: event.message,
        ...(event.detail ? { detail: event.detail } : {})
      }),
      onContextItem: input.onCodexContextItem,
      onThreadStarted: input.onCodexThreadStarted
    });
    if (result.threadId && result.threadId !== input.activeThreadId) input.onCodexThreadStarted(result.threadId);
    // Codex exposes no member events, so "total-only" is a fact, not a guess.
    const team = teamOutcome(input, { configApplied: Boolean(multiAgent), usage: "total-only" });
    return {
      status: "completed",
      finalResponse: result.finalResponse,
      usage: result.usage,
      threadId: result.threadId,
      label: result.profileLabel,
      question: null,
      ...(team ? { team } : {}),
      ...(planMode ? { planMarkdown: result.finalResponse, planSubmitted: true } : {})
    };
  }

  resume(input: ExecutorInvocation & { resume: AgentResumeState }): Promise<ExecutionOutcome> {
    return this.execute(input);
  }
}

export class DeepSeekHarnessExecutorAdapter implements ExecutorAdapter {
  readonly id = "deepseek-harness" as const;
  readonly supportsResume = true;

  constructor(
    private readonly runner: DshRunner,
    private readonly settingsPath: string
  ) {}

  canRun(input: ExecutorAvailabilityInput): ExecutorAvailability {
    if (wantsScreenshot(`${input.task.title}\n${input.task.goal}`) || input.task.permissions?.tools.includes("capture_screen")) {
      return { ok: false, reason: "DeepSeek Harness 不支持桌面截图任务" };
    }
    const settings = input.modelSettings;
    if (!settings) return { ok: false, reason: "DeepSeek Harness 还没有绑定模型，请到设置中选择模型档案" };
    if (!settings.baseUrl || !settings.model || !settings.apiKey) {
      return { ok: false, reason: "DeepSeek Harness 的模型档案缺少服务地址、模型名或 API Key" };
    }
    if (settings.protocol === "gemini") {
      return { ok: false, reason: "DeepSeek Harness 不支持 Gemini 协议" };
    }
    return { ok: true };
  }

  async execute(input: ExecutorInvocation): Promise<ExecutionOutcome> {
    const settings = input.dshSettings;
    if (!settings) throw new Error("DeepSeek Harness 还没有绑定模型，请到设置中选择模型档案");
    if (settings.protocol === "gemini") throw new Error("DeepSeek Harness 不支持 Gemini 协议");
    const planMode = input.mode === "plan";
    const permissionProfile = input.permissionProfile;
    const approvalMode = input.task.permissions?.approvalMode ?? defaultApprovalForProfile(permissionProfile);
    const agentTeam = input.team
      ? { enabled: input.team.effective === "team", maxMembers: 8, maxTasks: 256 }
      : undefined;
    const members = new Set<string>();
    const result = await this.runner({
      settings: {
        protocol: settings.protocol,
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: settings.apiKey,
        ...(settings.contextWindowTokens !== undefined ? { contextWindowTokens: settings.contextWindowTokens } : {}),
        ...(settings.maxOutputTokens !== undefined ? { maxOutputTokens: settings.maxOutputTokens } : {})
      },
      dshHome: executorHome(this.settingsPath, "deepseek-harness"),
      workingDirectory: input.prepared.root,
      outDir: input.prepared.outDir,
      prompt: input.prompt,
      mode: approvalMode === "full" ? "full" : "necessary",
      planMode,
      permissionMode: planMode ? "read-only" : sandboxModeForProfile(permissionProfile),
      ...(input.budget.maxTurns !== undefined ? { maxTurns: input.budget.maxTurns } : {}),
      ...(input.budget.maxDurationMs !== undefined
        ? { runBudgetSeconds: Math.max(1, Math.ceil(input.budget.maxDurationMs / 1000)) }
        : {}),
      ...(!planMode && input.activeThreadId ? { resumeSessionId: input.activeThreadId } : {}),
      signal: input.signal,
      ...(agentTeam ? { agentTeam } : {}),
      ...(input.onTeamMember
        ? {
            onTeamMember: (event: DshTeamMemberEvent) => {
              members.add(event.memberId);
              input.onTeamMember?.(event);
            }
          }
        : {}),
      onProgress: (event) => input.onProgress({
        kind: event.type,
        message: event.message,
        ...(event.detail ? { detail: event.detail as TaskProgressDetail } : {})
      }),
      onContextItem: input.onDshContextItem,
      ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}),
      ...(input.onDshApprovalRequest ? { onApprovalRequest: input.onDshApprovalRequest } : {})
    });
    const question = result.question?.trim() || null;
    const planMarkdown = planMode ? result.planMarkdown?.trim() || null : null;
    const team = teamOutcome(input, {
      configApplied: Boolean(agentTeam),
      members: members.size,
      eventsReceived: members.size > 0,
      usage: "total-only"
    });
    return {
      status: planMarkdown || !question ? "completed" : "waiting_input",
      finalResponse: result.finalResponse,
      usage: result.usage,
      threadId: result.sessionId,
      label: `deepseek-harness / ${result.sessionId}`,
      question,
      ...(team ? { team } : {}),
      ...(planMarkdown ? { planMarkdown, planSubmitted: true } : {})
    };
  }

  resume(input: ExecutorInvocation & { resume: AgentResumeState }): Promise<ExecutionOutcome> {
    return this.execute(input);
  }
}

function sandboxModeForProfile(profile: PermissionProfile): "read-only" | "workspace-write" | "danger-full-access" {
  if (profile === "read-only") return "read-only";
  if (profile === "workspace") return "workspace-write";
  return "danger-full-access";
}

function executorNetworkAllowed(input: ExecutorInvocation, profile: PermissionProfile): boolean {
  const taskNetworkHosts = input.task.networkHosts ?? [];
  const mode = networkModeForProfile(
    profile,
    input.task.permissions?.networkMode,
    taskNetworkHosts.length > 0
  );
  if (mode === "open") return true;
  return mode === "allowlist"
    && taskNetworkHosts.length > 0
    && input.contextSettings.allowCodexNetwork !== false;
}


export type ExecutorContributionResolver = (
  executorId: string,
  generationId: string | null
) => ExecutorContributionV1 | undefined;

export type PinnedExecutorContributionResolver = (
  executorId: string,
  generationId: string | null
) => ExecutorContributionV1 | undefined;

/**
 * Keeps a first-party legacy adapter callable while making visibility depend on
 * the task's immutable generation. The static adapter still owns callbacks and
 * runtime services; the Provider record owns enablement and pinning.
 */
export class GenerationBoundExecutorAdapter implements ExecutorAdapter {
  constructor(
    private readonly delegate: ExecutorAdapter,
    private readonly resolveContribution: PinnedExecutorContributionResolver
  ) {}

  get id(): ExecutorId {
    return this.delegate.id;
  }

  get supportsResume(): boolean {
    return this.delegate.supportsResume;
  }

  canRun(input: ExecutorAvailabilityInput): ExecutorAvailability {
    const contribution = this.resolveContribution(this.id, input.task.generationId ?? null);
    if (!contribution) return { ok: false, reason: "执行器不在任务固定的 generation 中" };
    return this.delegate.canRun(input);
  }

  execute(input: ExecutorInvocation): Promise<ExecutionOutcome> {
    return this.delegate.execute(input);
  }

  resume(input: ExecutorInvocation & { resume: AgentResumeState }): Promise<ExecutionOutcome> {
    return this.delegate.resume ? this.delegate.resume(input) : this.delegate.execute(input);
  }
}

export class PluginExecutorAdapter implements ExecutorAdapter {
  readonly supportsResume = true;

  constructor(
    readonly id: ExecutorId,
    private readonly resolveContribution: ExecutorContributionResolver
  ) {}

  canRun(input: ExecutorAvailabilityInput): ExecutorAvailability {
    const contribution = this.resolveContribution(this.id, input.task.generationId ?? null);
    if (!contribution) return { ok: false, reason: "执行器插件未在当前 generation 中激活" };
    if (!contribution.execute) return { ok: false, reason: "执行器插件未提供 execute 适配器" };
    if (!contribution.canRun) return { ok: true };
    const context: ExecutorAvailabilityContextV1 = {
      generationId: input.task.generationId ?? "",
      taskId: input.task.id,
      taskTitle: input.task.title,
      taskGoal: input.task.goal,
      taskKind: input.task.taskKind ?? "general",
      mode: input.task.mode ?? "build",
      protocols: input.modelSettings?.protocol ? [input.modelSettings.protocol] : []
    };
    const result = contribution.canRun(context);
    return result instanceof Promise ? { ok: false, reason: "执行器可用性检查必须是同步的" } : result;
  }

  execute(input: ExecutorInvocation): Promise<ExecutionOutcome> {
    return this.run(input);
  }

  resume(input: ExecutorInvocation & { resume: AgentResumeState }): Promise<ExecutionOutcome> {
    return this.run(input);
  }

  private async run(input: ExecutorInvocation): Promise<ExecutionOutcome> {
    const contribution = this.resolveContribution(this.id, input.task.generationId ?? null);
    if (!contribution) throw new Error(`执行器插件未在当前 generation 中激活：${this.id}`);
    if (!input.nativeTools || !input.onInvokeNativeTool) {
      throw new Error(`执行器插件 ${this.id} 缺少宿主工具网关`);
    }
    const permissions = withExtraToolPermissions(nativePermissionsFor(input.task, input.prepared), input.nativeTools);
    const toolNames = new Set(permissions.tools);
    const tools = input.nativeTools.filter((tool) => toolNames.has(tool.definition.name));
    const context: ExecutorRunContextV1 = {
      generationId: input.task.generationId ?? "",
      taskId: input.task.id,
      runId: input.run.id,
      title: input.task.title,
      goal: input.task.goal,
      taskKind: input.task.taskKind ?? "general",
      mode: input.mode ?? input.task.mode ?? "build",
      workspaceRoot: input.prepared.root,
      outDir: input.prepared.outDir,
      prompt: input.prompt,
      resumePrompt: input.resumePrompt ?? null,
      resume: input.resume ?? null,
      budget: input.budget as unknown as ExecutorRunContextV1["budget"],
      permissions: {
        readRoots: [...permissions.readRoots],
        writeRoots: [...permissions.writeRoots],
        networkHosts: [...(permissions.networkHosts ?? [])],
        tools: [...permissions.tools]
      },
      tools: tools.map((tool) => ({ definition: pluginToolDescriptor(tool) })),
      promptSections: [
        ...(input.pluginSystemPrompt ? [input.pluginSystemPrompt] : []),
        ...(input.nativePromptSections ?? [])
      ],
      signal: input.signal,
      callTool: async (call) => {
        const result = await input.onInvokeNativeTool!(call);
        return result && typeof result === "object" && "content" in result
          ? result as ExecutorRunContextV1["callTool"] extends (value: unknown) => Promise<infer T> ? T : never
          : {
              content: `工具 ${call.name} 返回了无效结果`,
              isError: true,
              error: { code: "INVALID_TOOL_RESULT" }
            };
      },
      onProgress: (event) => input.onProgress({
        kind: event.kind,
        message: event.message,
        ...(event.detail ? { detail: event.detail as TaskProgressDetail } : {})
      })
    };
    const result = input.resume && contribution.resume
      ? await contribution.resume({ ...context, resume: input.resume })
      : contribution.execute
        ? await contribution.execute(context)
        : null;
    if (!result) throw new Error(`执行器插件未提供运行适配器：${this.id}`);
    return {
      status: result.status,
      finalResponse: result.finalResponse,
      usage: result.usage as unknown as RunUsage | null,
      ...(result.turns === undefined ? {} : { turns: result.turns }),
      ...(result.toolCalls === undefined ? {} : { toolCalls: result.toolCalls }),
      threadId: result.threadId ?? null,
      label: result.label ?? `${contribution.displayName} / ${this.id}`,
      question: result.question ?? null,
      ...(result.planPath ? { planPath: result.planPath } : {}),
      ...(result.planMarkdown ? { planMarkdown: result.planMarkdown } : {}),
      ...(result.planSubmitted === undefined ? {} : { planSubmitted: result.planSubmitted }),
      ...(result.waitingKind ? { waitingKind: result.waitingKind } : {}),
      ...(result.resume === undefined ? {} : { resume: result.resume as AgentResumeState }),
      ...(result.failure ? { failure: result.failure as unknown as AgentFailure } : {}),
      ...(result.budgetExhaustion ? { budgetExhaustion: result.budgetExhaustion as unknown as Pick<BudgetExhaustion, "dimension" | "limit"> } : {}),
      ...(result.team ? { team: result.team as unknown as TeamOutcome } : {})
    };
  }
}

function pluginToolDescriptor(tool: AgentTool): ToolDescriptorV1 {
  const effect = tool.definition.effect;
  return {
    name: tool.definition.name,
    description: tool.definition.description,
    parameters: tool.definition.parameters,
    effect: effect === "read"
      ? "read"
      : effect === "local_write"
        ? "write"
        : effect === "external_write"
          ? "external-side-effect"
          : effect === "destructive"
            ? "process"
            : "none",
    idempotency: tool.definition.idempotency === "idempotent"
      ? "supported"
      : tool.definition.idempotency === "at-most-once"
        ? "required"
        : tool.definition.idempotency === "non-idempotent"
          ? "not-supported"
          : "none",
    resources: (tool.definition.resources ?? []).map(String),
    approval: tool.definition.approval === "always" ? "always" : tool.definition.approval === "on-write" ? "policy" : "never",
    timeoutMs: tool.definition.timeoutMs ?? 120_000,
    audited: tool.definition.audited === true
  };
}
export function createExecutorAdapters(input: {
  native: NativeRunner;
  codex: CodexRunner;
  deepseek?: DshRunner;
  settingsPath: string;
}): Readonly<Partial<Record<ExecutorId, ExecutorAdapter>>> {
  const deepseek = input.deepseek ?? runDeepSeekHarness;
  return {
    native: new NativeExecutorAdapter(input.native),
    codex: new CodexExecutorAdapter(input.codex),
    "deepseek-harness": new DeepSeekHarnessExecutorAdapter(deepseek, input.settingsPath)
  };
}
