/**
 * 一次运行的状态与上下文：RunState / RunContext 的类型定义，以及从 options 装配它们的工厂函数。
 * 这一层不依赖其它 runtime-* 模块，是拆分后的最底层。
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { RunUsage } from "@hearth/core";
import { createAgentState } from "./harness/file-state.ts";
import { ToolCatalog, toolCallDefinition, toolSearchDefinition } from "./harness/tool-catalog.ts";
import { HookRunner } from "./harness/hooks.ts";
import { type AgentFailure } from "./errors.ts";
import { resolveRetryPolicy } from "./retry-policy.ts";
import { RunJournal } from "./journal.ts";
import { hashJson } from "./operations/digest.ts";
import type { AgentUsage, AgentMessage, AgentRunResult, AgentRuntimeOptions, AgentTool, AgentToolDefinition, AgentToolResult, AgentToolState, RuntimeEvent } from "./types.ts";
import { zeroUsage, DEFAULT_TOOL_RETRY_POLICY, cloneMessages, stableJson } from "./runtime/helpers.ts";

/**
 * 一次运行中会变化的全部状态。
 * 不可变选项（model、tools、budget、hooks 等）仍然从 options 读，这里只放随执行推进而改写的字段。
 * 所有阶段函数都通过显式的 (state, context) 读写它，不再依赖闭包里的散装可变变量。
 */
export interface RunState {
  /** 会话消息：system/assistant/tool/user 按原顺序排列，压缩时整体替换。 */
  messages: AgentMessage[];
  /** 累计用量：模型调用、压缩摘要、工具结果都会加到这里。 */
  usage: RunUsage;
  /** 已开始的轮数；每进入一轮模型调用 +1，也是预算与 checkpoint 的判断依据。 */
  turns: number;
  /** 已尝试的工具调用次数（含被拒绝和批处理内的调用）。 */
  toolCalls: number;
  /** 已写入的 checkpoint 序号，每次持久化 +1。 */
  checkpointSeq: number;
  /** 上一次 turn 级 checkpoint 时的 turns，用于 everyTurns 节流。 */
  lastTurnSnapshot: number;
  /** 上一次 tool 级 checkpoint 时的 toolCalls，用于 everyToolCalls 节流。 */
  lastToolSnapshot: number;
  /** 当前总结：finish_task / ask_user / 压缩摘要都会更新它，最终写进 checkpoint 与 run.end。 */
  summary: string | null;
  /** 连续「模型没有返回可执行内容」的轮数，达到 3 次失败收尾。 */
  emptyTurns: number;
  /** 连续「只用文本声称完成但没调用 finish_task」的次数，超过 1 次失败收尾。 */
  missingFinishTurns: number;
  /** 持久目标自动续跑的轮数，只用于 goal.round 事件的计数。 */
  goalContinuations: number;
  /** 模型输出因长度上限被截断的连续次数，超过 3 次失败收尾。 */
  truncatedContinuations: number;
  /** 交付物自检（validateFinish）已拒绝收尾的次数。 */
  finishRejections: number;
  /** Stop hook 已拒绝收尾的次数，达到 2 次后不再被 hook 拦住。 */
  stopRejections: number;
  /** 连续「工具签名 + 结果」完全相同的次数，用于识别空转。 */
  sameProgressCount: number;
  /** 上一次工具调用的进度哈希：签名 + 是否报错 + 结果内容哈希。 */
  lastProgressHash: string | null;
  /** 连续出现工具失败的轮数（同一轮只累加一次），熔断器依据。 */
  consecutiveToolFailures: number;
  /** 本轮是否已经记过一次失败，避免一轮内多次失败重复累加。 */
  failureCountedThisTurn: boolean;
  /** 最近 10 条工具失败，熔断时拼进错误摘要。 */
  recentToolFailures: Array<{ name: string; code: string | null; message: string }>;
  /** 是否已经发过「预算即将耗尽」提醒，每次运行只发一次。 */
  budgetReminderSent: boolean;
  /** 已发生的上下文压缩次数（含强制压缩）。 */
  compactions: number;
  /** 自动压缩暂停到的轮次，0 表示未暂停。 */
  autoCompactPausedUntil: number;
  /** 摘要连续失败 3 次后彻底关闭自动压缩，只在上下文超限时强制压缩。 */
  autoCompactDisabled: boolean;
  /** 上下文摘要连续失败次数。 */
  summaryFailures: number;
  /** 最近几次压缩所在的轮次，用于识别「3 轮内压缩 3 次」的抖动。 */
  compactionTurns: number[];
  /** 被权限边界拒绝过的路径 -> 次数，同一路径连续两次即停止。 */
  deniedPaths: Map<string, number>;
  /** finish_task 连续返回同一条错误时的计数，达到 3 次触发收尾熔断。 */
  repeatedFinishFailure: { message: string; count: number } | null;
  /** 已登记的后台 job / subagent id，避免重复 job.registered。 */
  registeredJobs: Set<string>;
  /** 上下文占用峰值序列，作为 metrics 返回。 */
  contextPeaks: number[];
  /** 上一次模型请求的用量，用于判断 context 数据来源。 */
  lastRequestUsage: AgentUsage | null;
  /** 上一次模型请求的用量锚点，压缩时用来估算真实占用。 */
  lastContextAnchor: { inputTokens: number; outputTokens: number; messageCount: number } | null;
  /** 最近一次上下文快照的来源：provider 实测或本地估算。 */
  lastContextSource: "provider" | "estimate";
  /** 上一次回注给模型的结构化计划文本，避免重复注入。 */
  lastInjectedPlan: string | null;
  /** 上一次回注的 todos 快照 key，变化时才发 todos.updated。 */
  lastTodosKey: string;
  /** 是否已判定为停滞，用于把取消错误分类成 STALLED。 */
  stalled: boolean;
  /** 最近一次事件/活动时间，停滞检测依据。 */
  lastActivity: number;
  /** 停滞检测定时器。 */
  stallTimer: ReturnType<typeof setInterval> | null;
  /** 当前 journal 写入器；初始化失败后为 null，降级到 checkpoint。 */
  journal: RunJournal | null;
  /** journal 已写入的最大序号，checkpoint 会记录它以便回放。 */
  journalSeq: number;
  /** journal 是否已关闭，避免重复 close。 */
  journalClosed: boolean;
  /** checkpoint 持久化失败且策略为 stop 时记录的致命失败。 */
  fatalCheckpointFailure: AgentFailure | null;
  /** harness 工具状态：文件进度、todo、plan、readFiles、输出引用等。 */
  agentState: AgentToolState;
}

/**
 * 一次运行中不变的东西：原始选项、过滤后的工具目录、事件出口、预算上限和摘要哈希。
 * 阶段函数通过它读取配置和共享句柄，不往这里写运行期状态。
 */
export interface RunContext {
  /** 调用方传入的原始选项。 */
  readonly options: AgentRuntimeOptions;
  /** 通过工具权限过滤后的工具列表。 */
  readonly tools: AgentTool[];
  /** 工具目录：直连 / 延迟（tool_search）策略都从这里解析。 */
  readonly catalog: ToolCatalog;
  /** 生命周期 hook 执行器。 */
  readonly hookRunner: HookRunner;
  /** 延迟模式下由运行时直接执行的工具搜索入口。 */
  readonly toolSearchTool: AgentTool;
  /** 当前请求给模型的工具定义（直连工具 + 合成工具）。 */
  readonly currentDefinitions: () => AgentToolDefinition[];
  /** 系统提示哈希，写进 checkpoint 与 prompt.snapshot。 */
  readonly systemPromptHash: string;
  /** 工具定义哈希，用于检测恢复后工具集是否变化。 */
  readonly toolsDigest: string;
  /** 运行开始时间，用于时长预算与重试窗口。 */
  readonly startedAt: number;
  /** 合并了外部取消信号的运行级 signal。 */
  readonly signal: AbortSignal;
  /** 解析后的模型重试策略。 */
  readonly retryPolicy: ReturnType<typeof resolveRetryPolicy>;
  /** 解析后的工具重试策略。 */
  readonly toolRetryPolicy: typeof DEFAULT_TOOL_RETRY_POLICY;
  /** 连续工具失败熔断阈值。 */
  readonly circuitBreakerThreshold: number;
  /** 显式预算上限，null 表示该维度不限制。 */
  readonly turnLimit: number | null;
  readonly toolCallLimit: number | null;
  readonly tokenLimit: number | null;
  readonly durationLimit: number | null;
  /** 工具执行标记文件路径，用于崩溃恢复。 */
  readonly executingPath: string;
  /** 持久目标根目录。 */
  readonly goalRoot: string;
  readonly operationRunId: string;
  readonly operationTaskId: string;
  readonly operationPermissionsDigest: string;
  /** 模型 id，写进事件与 metrics。 */
  readonly modelId: string | null;
  /** 运行级取消句柄：停滞检测等内部原因需要主动中止时调用。 */
  readonly abortRun: () => void;
  /** 统一事件出口：刷新活动时间后转给调用方。 */
  readonly emit: (event: RuntimeEvent) => void;
}

/** 一轮为什么继续：仅用于诊断，不影响任何事件或判定。 */
export type TurnContinueReason = "tool-calls" | "truncated" | "truncated-tool-calls" | "goal-round" | "missing-finish" | "empty-turn";

/** 一轮的走向：继续下一轮，或带着最终结果结束整次运行。 */
export type TurnOutcome = { continue: true; reason: TurnContinueReason } | { continue: false; result: AgentRunResult };

/**
 * 把一次运行的选项展开成显式状态：消息、用量、计数、去重集合、定时器与 journal 句柄都在这里初始化。
 * 只有随执行变化的字段才放进 RunState，不可变选项仍然从 options 读。
 */
export function createRunState(options: AgentRuntimeOptions): RunState {
  const agentState = options.state ?? options.resume?.state ?? createAgentState(options.workspaceRoot);
  const s: RunState = {
    messages: options.resume
      ? cloneMessages(options.resume.messages)
      : [
          { role: "system", content: options.systemPrompt },
          {
            role: "user",
            content: options.goal,
            ...(options.initialUserParts && options.initialUserParts.length > 0 ? { parts: options.initialUserParts } : {}),
          },
        ],
    usage: options.resume ? { ...options.resume.usage } : zeroUsage(),
    turns: options.resume?.turns ?? 0,
    toolCalls: options.resume?.toolCalls ?? 0,
    checkpointSeq: 0,
    lastTurnSnapshot: Number.NEGATIVE_INFINITY,
    lastToolSnapshot: Number.NEGATIVE_INFINITY,
    summary: null,
    emptyTurns: 0,
    missingFinishTurns: 0,
    goalContinuations: 0,
    truncatedContinuations: 0,
    finishRejections: 0,
    stopRejections: 0,
    sameProgressCount: 0,
    lastProgressHash: null,
    consecutiveToolFailures: 0,
    failureCountedThisTurn: false,
    recentToolFailures: [],
    budgetReminderSent: false,
    compactions: 0,
    autoCompactPausedUntil: 0,
    autoCompactDisabled: false,
    summaryFailures: 0,
    compactionTurns: [],
    deniedPaths: new Map(),
    repeatedFinishFailure: null,
    registeredJobs: new Set(),
    contextPeaks: [],
    lastRequestUsage: null,
    lastContextAnchor: null,
    lastContextSource: "estimate",
    lastInjectedPlan: null,
    lastTodosKey: "",
    stalled: false,
    lastActivity: Date.now(),
    stallTimer: null,
    journal: null,
    journalSeq: 0,
    journalClosed: false,
    fatalCheckpointFailure: null,
    agentState,
  };

  return s;
}

/**
 * 装配一次运行的不变上下文：过滤后的工具、工具目录、hook 执行器、事件出口、预算上限与摘要哈希。
 * 上下文只读，运行期的变化一律写回 RunState。
 */
export function createRunContext(options: AgentRuntimeOptions, s: RunState): RunContext {
  const allowed = new Set(options.permissions.tools);
  const tools = options.tools.filter((tool) => allowed.has(tool.definition.name));
  const systemPromptHash = digestText(options.systemPrompt);
  const toolsDigest = digestText(
    stableJson(
      tools.map((tool) => ({
        name: tool.definition.name,
        description: tool.definition.description,
        parameters: tool.definition.parameters,
      })),
    ),
  );
  const startedAt = Date.now();
  const retryPolicy = resolveRetryPolicy({
    ...(options.retryDelayMs !== undefined ? { baseDelayMs: options.retryDelayMs } : {}),
    ...(options.retryPolicy ?? {}),
  });
  const toolRetryInput = options.toolRetryPolicy ?? {};
  const maxRetries = toolRetryInput.maxRetries ?? DEFAULT_TOOL_RETRY_POLICY.maxRetries;
  const baseDelayMs = toolRetryInput.baseDelayMs ?? DEFAULT_TOOL_RETRY_POLICY.baseDelayMs;
  const maxDelayMs = toolRetryInput.maxDelayMs ?? DEFAULT_TOOL_RETRY_POLICY.maxDelayMs;
  const jitter = toolRetryInput.jitter ?? DEFAULT_TOOL_RETRY_POLICY.jitter;
  const toolRetryPolicy = {
    maxRetries: Number.isFinite(maxRetries) ? Math.max(0, Math.min(20, Math.floor(maxRetries))) : DEFAULT_TOOL_RETRY_POLICY.maxRetries,
    baseDelayMs: Number.isFinite(baseDelayMs) ? Math.max(0, Math.min(10_000, Math.floor(baseDelayMs))) : DEFAULT_TOOL_RETRY_POLICY.baseDelayMs,
    maxDelayMs: Number.isFinite(maxDelayMs) ? Math.max(1_000, Math.min(600_000, Math.floor(maxDelayMs))) : DEFAULT_TOOL_RETRY_POLICY.maxDelayMs,
    jitter: Math.max(0, Math.min(1, Number.isFinite(jitter) ? jitter : DEFAULT_TOOL_RETRY_POLICY.jitter)),
    retryableCodes: Array.isArray(toolRetryInput.retryableCodes) && toolRetryInput.retryableCodes.length > 0 ? [...toolRetryInput.retryableCodes] : [...DEFAULT_TOOL_RETRY_POLICY.retryableCodes],
  };
  const circuitBreakerInput = options.toolCircuitBreaker?.threshold ?? options.toolCircuitBreaker?.maxConsecutiveFailures ?? 5;
  const circuitBreakerThreshold = Math.max(1, Math.min(50, Number.isFinite(circuitBreakerInput) ? Math.floor(circuitBreakerInput) : 5));
  const runController = new AbortController();
  const externalSignal = options.signal;
  if (externalSignal) {
    if (externalSignal.aborted) runController.abort();
    else externalSignal.addEventListener("abort", () => runController.abort(), { once: true });
  }
  const signal = runController.signal;
  const modelId = options.modelId ?? null;
  const catalog = new ToolCatalog(tools, {
    ...(options.maxDirectTools !== undefined ? { maxDirectTools: options.maxDirectTools } : {}),
    ...(options.directTools ? { directTools: options.directTools } : {}),
    ...(options.deferRemaining !== undefined ? { deferRemaining: options.deferRemaining } : {}),
    ...(s.agentState.exposedTools ? { exposed: s.agentState.exposedTools } : {}),
  });
  const hookRunner = new HookRunner(options.hooks ?? [], {
    workspaceRoot: options.workspaceRoot,
    ...(options.hookTimeoutMs !== undefined ? { timeoutMs: options.hookTimeoutMs } : {}),
  });
  const emit = (event: RuntimeEvent): void => {
    s.lastActivity = Date.now();
    options.onEvent?.(event);
  };
  const hiddenToolCount = tools.filter((tool) => !catalog.isDirect(tool.definition.name)).length;
  const toolSearchTool: AgentTool = {
    definition: toolSearchDefinition(hiddenToolCount),
    async execute(input): Promise<AgentToolResult> {
      const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) throw new Error("请提供 search query");
      const limit = Math.max(1, Math.min(10, Number(args.limit) || 5));
      const matches = catalog.search(query, limit);
      emit({
        type: "tool.selection",
        query,
        selected: matches.map((match) => match.name),
        reasons: matches.map((match) => `${match.name}:${match.reason}`),
        hiddenCandidates: hiddenToolCount,
      });
      if (matches.length === 0) {
        const names = catalog
          .definitions()
          .map((definition) => definition.name)
          .slice(0, 40)
          .join(", ");
        return { content: `没有匹配的工具。当前可直连：${names}`, isError: false };
      }
      catalog.expose(matches.map((match) => match.name));
      s.agentState.exposedTools = catalog.exposed();
      return {
        content: JSON.stringify({ query, results: matches.map(({ name, description, parameters }) => ({ name, description, parameters })) }, null, 2),
        metadata: { exposedTools: matches.map((match) => match.name) },
      };
    },
  };
  const toolCallTool: AgentTool = {
    definition: toolCallDefinition(),
    async execute(): Promise<AgentToolResult> {
      throw new Error("tool_call must be dispatched by the runtime, not executed directly");
    },
  };
  const syntheticTools = catalog.deferred ? [toolSearchTool, toolCallTool] : [];
  const currentDefinitions = (): AgentToolDefinition[] => {
    const definitions = catalog.definitions();
    return syntheticTools.length > 0 ? [...definitions, ...syntheticTools.map((tool) => tool.definition)] : definitions;
  };
  const turnLimit = limitOf(options.budget.maxTurns);
  const toolCallLimit = limitOf(options.budget.maxToolCalls);
  const tokenLimit = limitOf(options.budget.maxTokens);
  const durationLimit = limitOf(options.budget.maxDurationMs);
  const executingPath = join(options.outDir, ".hearth", "executing.json");
  const ctx: RunContext = {
    options,
    tools,
    catalog,
    hookRunner,
    toolSearchTool,
    currentDefinitions,
    systemPromptHash,
    toolsDigest,
    startedAt,
    signal,
    retryPolicy,
    toolRetryPolicy,
    circuitBreakerThreshold,
    turnLimit,
    toolCallLimit,
    tokenLimit,
    durationLimit,
    executingPath,
    goalRoot: options.goalRoot ?? options.workspaceRoot,
    operationRunId: options.runId ?? "unknown",
    operationTaskId: options.taskId ?? "unknown",
    operationPermissionsDigest: hashJson(options.permissions),
    modelId,
    abortRun: () => runController.abort(),
    emit,
  };

  return ctx;
}

/** 取 SHA-256 前 16 位，用作系统提示与工具定义的内容哈希。 */
export function digestText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

// Explicit budgets are enforced; an omitted dimension means no limit for
// that dimension. Product profiles supply their own bounded defaults.
function limitOf(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}
