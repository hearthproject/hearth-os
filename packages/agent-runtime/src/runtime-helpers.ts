/**
 * 一次运行的状态型 helper：事件、journal、checkpoint、收尾、压缩与工具编排的共用函数。
 * 只依赖 runtime-state.ts，不依赖 runtime-turn.ts。
 */
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compactAgentMessages, compactAgentMessagesWithSummary, estimateMessageTokens } from "./compaction.ts";
import { progressSummary } from "./harness/file-state.ts";
import { serializeAgentState } from "./harness/checkpoint-state.ts";
import { formatToolArgumentIssues, validateToolArguments } from "./harness/tool-schema.ts";
import { coerceToolArguments } from "./tool-arguments.ts";
import { type HookEvent, type HookRunResult } from "./harness/hooks.ts";
import { planModeAllowsCommand, planModeAllowsTool } from "./harness/plan.ts";
import { renderPlanContext } from "./harness/plan-state.ts";
import { buildPostCompactContext } from "./harness/post-compact.ts";
import { normalizeToolFailure, type AgentFailure } from "./errors.ts";
import { RunJournal } from "./journal.ts";
import { digestBeforeEffect, hashJson, resultDigest as digestToolResult } from "./operations/digest.ts";
import { type ToolExecutionOutcome } from "./operations/execution.ts";
import { operationIdFor } from "./operations/types.ts";
import type { OperationResourceRef } from "./operations/types.ts";
import type { AgentCheckpoint, AgentRunResult, AgentRunStatus, AgentTool, AgentToolCall, AgentToolEffect, AgentToolResult } from "./types.ts";
import { TERMINAL_JOB_STATUSES, addUsage, attachOperationMetadata, cloneMessages, effectForTool, errorMessage, executeToolWithDurableHandle, isConcurrencySafe, missingExternalWriteReceipt, operationFailureResult, operationResources, operationStopResult, parkExternalWrite } from "./runtime/helpers.ts";
import type { RunState, RunContext } from "./runtime-state.ts";

/** 执行生命周期 hook；hook 回注的上下文直接追加到消息历史，失败降级为 notice。 */
export async function runHooks(s: RunState, ctx: RunContext, event: HookEvent, payload: Record<string, unknown>): Promise<HookRunResult> {
  if (ctx.hookRunner.size === 0) return { blocked: false, reason: null, contexts: [], failures: [], executed: 0 };
  const result = await ctx.hookRunner.run(event, payload);
  for (const context of result.contexts) s.messages.push({ role: "user", content: `<hook_context event="${event}">\n${context}\n</hook_context>` });
  for (const failure of result.failures) ctx.emit({ type: "notice", message: `Hook 执行失败：${failure}` });
  return result;
}

/** 把带 state 的结构化计划回注给模型，只在文本变化时注入一次。 */
export function injectPlanIfChanged(s: RunState): void {
  const rendered = renderPlanContext(s.agentState.plan);
  if (!rendered || rendered === s.lastInjectedPlan) return;
  s.lastInjectedPlan = rendered;
  s.messages.push({ role: "user", content: rendered });
}

/** todos 变化时才广播，避免每轮重复发同样的事件。 */
export function emitTodosIfChanged(s: RunState, ctx: RunContext): void {
  const key = JSON.stringify(s.agentState.todos);
  if (key === s.lastTodosKey) return;
  s.lastTodosKey = key;
  ctx.emit({ type: "todos.updated", turn: s.turns, todos: s.agentState.todos.map((todo) => ({ ...todo })) });
}

/** 追加一条 journal 记录；journal 关闭或写入失败时只发事件，不中断运行。 */
export function journalAppend(s: RunState, ctx: RunContext, event: Parameters<RunJournal["append"]>[0]): number {
  if (!s.journal) return 0;
  try {
    const next = s.journal.append(event);
    s.journalSeq = next;
    return next;
  } catch (error) {
    ctx.emit({ type: "journal.failed", message: errorMessage(error) });
    return 0;
  }
}

export function closeJournal(s: RunState): void {
  if (!s.journal || s.journalClosed) return;
  s.journalClosed = true;
  try {
    s.journal.close();
  } catch {
    // journal close is best effort
  }
}

/** 持久化检查点；失败时按 checkpointFailurePolicy 记为致命失败（stop）或只提示（warn）。 */
export async function checkpoint(s: RunState, ctx: RunContext, kind: AgentCheckpoint["kind"], force = false): Promise<void> {
  const everyTurns = Math.max(1, ctx.options.checkpointPolicy?.everyTurns ?? (s.journal ? 5 : 1));
  const everyToolCalls = Math.max(1, ctx.options.checkpointPolicy?.everyToolCalls ?? (s.journal ? 20 : 1));
  if (!force && kind === "turn" && s.turns - s.lastTurnSnapshot < everyTurns) return;
  if (!force && kind === "tool" && s.toolCalls - s.lastToolSnapshot < everyToolCalls) return;
  s.checkpointSeq += 1;
  const snapshotJournalSeq = s.journalSeq;
  const checkpoint: AgentCheckpoint = {
    seq: s.checkpointSeq,
    kind,
    messages: cloneMessages(s.messages),
    usage: { ...s.usage },
    turns: s.turns,
    toolCalls: s.toolCalls,
    summary: s.summary,
    state: serializeAgentState(s.agentState),
    mode: ctx.options.mode ?? s.agentState.mode ?? "build",
    promptHash: ctx.systemPromptHash,
    toolsDigest: ctx.toolsDigest,
    ...(snapshotJournalSeq > 0 ? { journalSeq: snapshotJournalSeq } : {}),
  };
  try {
    await ctx.options.onCheckpoint?.(checkpoint);
    s.lastTurnSnapshot = s.turns;
    s.lastToolSnapshot = s.toolCalls;
    journalAppend(s, ctx, { type: "checkpoint", checkpointSeq: s.checkpointSeq, checkpointKind: kind, journalSeq: snapshotJournalSeq });
    ctx.emit({ type: "checkpoint.created", seq: s.checkpointSeq, kind, ...(snapshotJournalSeq > 0 ? { journalSeq: snapshotJournalSeq } : {}) });
  } catch (error) {
    const message = errorMessage(error);
    ctx.emit({ type: "checkpoint.failed", seq: s.checkpointSeq, kind, message });
    const policy = ctx.options.checkpointFailurePolicy ?? (s.journal ? "warn" : "stop");
    if (policy === "stop") {
      s.fatalCheckpointFailure = {
        code: "CHECKPOINT_FAILED",
        message,
        retryable: true,
      };
    }
  }
}

/** 收尾：停掉停滞定时器、写 run.end、关闭 journal，并组装最终结果。 */
export function finish(s: RunState, ctx: RunContext, status: AgentRunStatus, resultSummary: string, outputs: string[] = [], question: string | null = null, failure?: AgentFailure, planPath?: string, planSubmitted = false, waitingKind?: AgentRunResult["waitingKind"]): AgentRunResult {
  if (s.stallTimer) {
    clearInterval(s.stallTimer);
    s.stallTimer = null;
  }
  const effectiveFailure = failure ?? s.fatalCheckpointFailure ?? undefined;
  const effectiveStatus: AgentRunStatus = s.fatalCheckpointFailure && status === "completed" ? "failed" : status;
  const effectiveSummary = s.fatalCheckpointFailure && status === "completed" ? `检查点保存失败，已停止以避免不可恢复的执行：${s.fatalCheckpointFailure.message}` : resultSummary;
  journalAppend(s, ctx, {
    type: "run.end",
    status: effectiveStatus,
    summary: effectiveSummary,
    usage: { ...s.usage },
    turns: s.turns,
    toolCalls: s.toolCalls,
  });
  closeJournal(s);
  return {
    status: effectiveStatus,
    summary: effectiveSummary,
    messages: cloneMessages(s.messages),
    usage: { ...s.usage },
    turns: s.turns,
    toolCalls: s.toolCalls,
    outputs,
    question,
    ...(planPath ? { planPath } : {}),
    ...(planSubmitted || s.agentState.plan ? { planSubmitted: true } : {}),
    ...(waitingKind ? { waitingKind } : {}),
    ...(effectiveFailure ? { failure: effectiveFailure } : {}),
    metrics: {
      contextPeaks: [...s.contextPeaks],
      contextSource: s.lastContextSource,
      compactions: s.compactions,
      modelId: ctx.modelId,
    },
  };
}

/** 把带 job 元数据的工具结果转成 job.registered / job.settled 事件与 journal 记录。 */
export function emitJobEvents(s: RunState, ctx: RunContext, toolName: string, result: AgentToolResult): void {
  const meta = result.metadata;
  const kind = meta?.jobKind ?? (toolName.startsWith("agent") ? "subagent" : meta?.background || toolName.startsWith("shell") ? "shell" : null);
  const jobId = meta?.jobId ?? meta?.agentId ?? meta?.sessionId;
  if (!kind || !jobId) return;
  const status = meta?.jobStatus ?? meta?.agentStatus ?? (meta?.exitCode === undefined || meta?.exitCode === null ? "running" : meta.exitCode === 0 ? "settled" : "failed");
  if (!s.registeredJobs.has(jobId)) {
    s.registeredJobs.add(jobId);
    ctx.emit({ type: "job.registered", jobId, kind, status: "running" });
    journalAppend(s, ctx, { type: "job.registered", jobId, kind, status: "running" });
  }
  if (TERMINAL_JOB_STATUSES.has(status)) {
    ctx.emit({ type: "job.settled", jobId, kind, status });
    journalAppend(s, ctx, { type: "job.settled", jobId, kind, status });
  }
}

/** 按工具 schema 校验参数；返回可直接回给模型的错误文案，校验通过返回 null。 */
export function rejectInvalidArguments(s: RunState, ctx: RunContext, tool: AgentTool, call: AgentToolCall): string | null {
  const coerced = coerceToolArguments(tool.definition.parameters, call.arguments);
  if (coerced.changed) call.arguments = coerced.value;
  if (coerced.issues.length > 0) {
    ctx.emit({ type: "tool.rejected", turn: s.turns, callId: call.id, name: call.name, issues: coerced.issues.map((message) => ({ path: "$", message })) });
    return `工具 ${call.name} 的参数类型不匹配：${coerced.issues.join("；")}。请修正后重试。`;
  }
  const issues = validateToolArguments(tool.definition.parameters, call.arguments);
  if (issues.length === 0) return null;
  ctx.emit({ type: "tool.rejected", turn: s.turns, callId: call.id, name: call.name, issues });
  return `工具 ${call.name} 的参数不合法：${formatToolArgumentIssues(issues)}。请按工具定义修正参数后重试。`;
}

/** plan mode 下的工具与命令白名单检查。 */
export function modeIssue(ctx: RunContext, call: AgentToolCall): string | null {
  if (ctx.options.mode !== "plan") return null;
  if (!planModeAllowsTool(call.name)) {
    return `plan mode 不允许调用工具 ${call.name}。当前阶段只能读取和调查；请调用 submit_plan 提交方案。用户开始执行后才能修改。`;
  }
  if (call.name === "shell") {
    const args = call.arguments && typeof call.arguments === "object" ? (call.arguments as Record<string, unknown>) : {};
    const command = typeof args.command === "string" ? args.command.trim() : "";
    if (!command || !planModeAllowsCommand(command)) {
      return `plan mode 只允许只读命令：${command || "（空命令）"}。请使用 git status/diff/log、rg、ls 等只读命令，或提交计划。`;
    }
  }
  return null;
}

/** 上下文体积统计，供 context.snapshot / context.usage 事件使用。 */
export function contextChars(s: RunState, ctx: RunContext): { toolCount: number; systemChars: number; toolResultChars: number; historyChars: number; toolSchemaChars: number } {
  const definitions = ctx.currentDefinitions();
  return {
    toolCount: definitions.length,
    systemChars: s.messages.filter((message) => message.role === "system").reduce((sum, message) => sum + message.content.length, 0),
    toolResultChars: s.messages.filter((message) => message.role === "tool").reduce((sum, message) => sum + message.content.length, 0),
    historyChars: s.messages.filter((message) => message.role !== "system" && message.role !== "tool").reduce((sum, message) => sum + message.content.length, 0),
    toolSchemaChars: JSON.stringify(definitions).length,
  };
}

/** 每轮开始时发一次上下文快照，并记录峰值。 */
export function emitContextSnapshot(s: RunState, ctx: RunContext, turn: number): void {
  const chars = contextChars(s, ctx);
  const providerInputTokens = s.lastRequestUsage?.inputTokens && s.lastRequestUsage.inputTokens > 0 ? s.lastRequestUsage.inputTokens : null;
  const source: "provider" | "estimate" = providerInputTokens !== null ? "provider" : "estimate";
  const estimatedTokens = estimateMessageTokens(s.messages) + Math.ceil(chars.toolSchemaChars / 4);
  s.lastContextSource = source;
  s.contextPeaks.push(estimatedTokens);
  ctx.emit({
    type: "context.snapshot",
    turn,
    modelId: ctx.modelId,
    messageCount: s.messages.length,
    toolCount: chars.toolCount,
    systemChars: chars.systemChars,
    toolSchemaChars: chars.toolSchemaChars,
    historyChars: chars.historyChars,
    toolResultChars: chars.toolResultChars,
    estimatedTokens,
    providerInputTokens,
    providerOutputTokens: s.lastRequestUsage?.outputTokens ?? null,
    source,
  });
}

/** 模型用量回来后再发一次实测上下文，和快照使用同一套体积统计。 */
export function emitMeasuredContext(s: RunState, ctx: RunContext, turn: number, usage: { inputTokens: number; outputTokens?: number | undefined; cachedInputTokens?: number | undefined }): void {
  const chars = contextChars(s, ctx);
  ctx.emit({
    type: "context.usage",
    turn,
    modelId: ctx.modelId,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens ?? 0,
    cachedInputTokens: usage.cachedInputTokens ?? 0,
    systemChars: chars.systemChars,
    toolSchemaChars: chars.toolSchemaChars,
    historyChars: chars.historyChars,
    toolResultChars: chars.toolResultChars,
    estimatedTokens: estimateMessageTokens(s.messages) + Math.ceil(chars.toolSchemaChars / 4),
  });
}

/** 工具执行前落一份标记文件，崩溃恢复时据此判断可能有半完成的副作用。 */
export function markExecuting(ctx: RunContext, call: AgentToolCall): void {
  try {
    mkdirSync(join(ctx.options.outDir, ".hearth"), { recursive: true });
    const temp = `${ctx.executingPath}.tmp`;
    writeFileSync(temp, JSON.stringify({ tool: call.name, callId: call.id, startedAt: new Date().toISOString() }), "utf8");
    renameSync(temp, ctx.executingPath);
  } catch (error) {
    ctx.emit({ type: "notice", message: `无法写入工具执行标记，自动恢复会保持保守：${errorMessage(error)}` });
  }
}

export function clearExecuting(ctx: RunContext): void {
  try {
    rmSync(ctx.executingPath, { force: true });
  } catch {
    // The marker is best-effort; a stale marker only makes recovery more conservative.
  }
}

/** 延迟模式下的 tool_call 展开：把 name/arguments 解析成真实工具调用。 */
export function deferredCall(ctx: RunContext, call: AgentToolCall): { tool: AgentTool; call: AgentToolCall } | { error: string } {
  const args = call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments) ? (call.arguments as Record<string, unknown>) : {};
  const name = typeof args.name === "string" ? args.name.trim() : "";
  if (!name) return { error: "tool_call 需要提供 name" };
  const tool = ctx.catalog.resolve(name);
  if (!tool) return { error: `工具 ${name} 尚未发现或未授权；请先调用 tool_search。` };
  const targetArgs = args.arguments && typeof args.arguments === "object" && !Array.isArray(args.arguments) ? (args.arguments as Record<string, unknown>) : {};
  return {
    tool,
    call: { id: call.id, name: tool.definition.name, arguments: targetArgs, rawArguments: JSON.stringify(targetArgs) },
  };
}

export type OperationBegin = { ok: true; operationId: string | null } | { ok: false; operationId: string; result: AgentToolResult };

/** 在操作账本里登记并 dispatch；重复/已结算的调用在这里就被拦下。 */
export async function beginOperation(ctx: RunContext, call: AgentToolCall, effect: AgentToolEffect, startedAt: string): Promise<OperationBegin> {
  const ledger = ctx.options.operationLedger;
  if (!ledger) return { ok: true, operationId: null };
  const operationId = operationIdFor(ctx.operationRunId, call.id);
  try {
    const fact = await ledger.prepare({
      operationId,
      runId: ctx.operationRunId,
      taskId: ctx.operationTaskId,
      toolCallId: call.id,
      toolName: call.name,
      argsHash: hashJson({ name: call.name, arguments: call.arguments }),
      effect,
      beforeDigest: digestBeforeEffect(effect, call.arguments, ctx.options.workspaceRoot),
      permissionsDigest: ctx.operationPermissionsDigest,
      startedAt,
    });
    if (fact.phase === "dispatched") {
      return { ok: false, operationId, result: operationStopResult(operationId, call, "dispatched") };
    }
    if (fact.phase === "settled" || fact.phase === "unknown") {
      return { ok: false, operationId, result: operationStopResult(operationId, call, fact.phase) };
    }
    await ledger.dispatch({ operationId });
    return { ok: true, operationId };
  } catch (error) {
    return {
      ok: false,
      operationId,
      result: operationFailureResult(operationId, call, error),
    };
  }
}

/** 结算操作账本；结算失败时把结果降级成 unknown，宁可让宿主核对也不谎报成功。 */
export async function settleOperation(s: RunState, ctx: RunContext, operationId: string | null, outcome: ToolExecutionOutcome, result: AgentToolResult, forceUnknown = false, resources: OperationResourceRef[] = []): Promise<{ phase: "settled" | "unknown"; result: AgentToolResult }> {
  const ledger = ctx.options.operationLedger;
  if (!ledger || !operationId) {
    return { phase: forceUnknown || outcome.status !== "completed" ? "unknown" : "settled", result };
  }
  const phase: "settled" | "unknown" = forceUnknown || outcome.status !== "completed" ? "unknown" : "settled";
  const errorCode = result.error?.code ?? (outcome.error instanceof Error ? "TOOL_EXEC_FAILED" : null);
  try {
    await ledger.settle({
      operationId,
      phase,
      resultDigest: digestToolResult(result),
      outputRef: result.metadata?.fullOutputPath ?? null,
      errorCode,
      effectRef: result.metadata?.effectRef ?? null,
      receipt: result.metadata?.receipt ?? null,
      ...(resources.length > 0 ? { resources } : {}),
    });
    return { phase, result: attachOperationMetadata(result, operationId, phase) };
  } catch (error) {
    ctx.emit({ type: "notice", message: `操作账本结算失败，结果按未知处理：${errorMessage(error)}` });
    return {
      phase: "unknown",
      result: attachOperationMetadata(result, operationId, "unknown", true),
    };
  }
}

/**
 * 并发的只读工具批次；返回 null 表示这一批不能并行，调用方回到串行路径。
 * 批内每个调用都单独走参数校验、审批、账本和执行，最后按 callId 回填结果。
 */
export async function executeParallelBatch(s: RunState, ctx: RunContext, calls: AgentToolCall[]): Promise<Map<string, { result: AgentToolResult; durationMs: number }> | null> {
  const limit = ctx.options.maxParallelTools ?? 1;
  if (limit < 2 || calls.length < 2 || calls.length > limit) return null;
  const entries = calls.map((call) => ({ call, tool: ctx.catalog.resolve(call.name) }));
  if (!entries.every((entry) => isConcurrencySafe(entry.tool, entry.call))) return null;
  if ((ctx.toolCallLimit !== null && s.toolCalls + calls.length > ctx.toolCallLimit) || ctx.signal.aborted) return null;
  ctx.emit({ type: "tool.batch.started", turn: s.turns, calls, parallel: true });
  const started = Date.now();
  const results = new Map<string, { result: AgentToolResult; durationMs: number }>();
  const runnable: Array<{ call: AgentToolCall; tool: AgentTool }> = [];
  for (const entry of entries) {
    if (!entry.tool) continue;
    const invalid = rejectInvalidArguments(s, ctx, entry.tool, entry.call);
    if (invalid) {
      results.set(entry.call.id, { result: { content: invalid, isError: true }, durationMs: 0 });
      continue;
    }
    const modeError = modeIssue(ctx, entry.call);
    if (modeError) {
      results.set(entry.call.id, { result: { content: modeError, isError: true }, durationMs: 0 });
      continue;
    }
    let authorized = true;
    if (ctx.options.authorizeTool) {
      try {
        const authorization = await ctx.options.authorizeTool({ call: entry.call, definition: entry.tool.definition });
        authorized = authorization.allowed;
        if (!authorization.allowed) {
          results.set(entry.call.id, { result: { content: `用户尚未允许这个工具：${"reason" in authorization ? authorization.reason : "未授权"}`, isError: true }, durationMs: 0 });
        }
      } catch (error) {
        authorized = false;
        results.set(entry.call.id, { result: { content: `工具审批失败，已跳过：${errorMessage(error)}`, isError: true }, durationMs: 0 });
      }
    }
    if (authorized) runnable.push({ call: entry.call, tool: entry.tool });
  }
  await Promise.all(
    runnable.map(async ({ call, tool }) => {
      const entryStarted = Date.now();
      const effect = effectForTool(tool, call);
      const operation = await beginOperation(ctx, call, effect, new Date(entryStarted).toISOString());
      if (!operation.ok) {
        ctx.emit({
          type: "tool.failed",
          turn: s.turns,
          callId: call.id,
          name: call.name,
          code: "INTERNAL",
          retryable: false,
          message: operation.result.content,
        });
        results.set(call.id, { result: operation.result, durationMs: Date.now() - entryStarted });
        return;
      }
      journalAppend(s, ctx, {
        type: "tool.call",
        turn: s.turns,
        callId: call.id,
        name: call.name,
        args: call.arguments,
        effect,
        startedAt: new Date().toISOString(),
      });
      const outcome = await executeToolWithDurableHandle(
        tool,
        call,
        {
          workspaceRoot: ctx.options.workspaceRoot,
          outDir: ctx.options.outDir,
          permissions: ctx.options.permissions,
          signal: ctx.signal,
          state: s.agentState,
          ...(ctx.options.goalRoot ? { goalRoot: ctx.options.goalRoot } : {}),
          ...(ctx.options.backgroundTasks ? { backgroundTasks: ctx.options.backgroundTasks } : {}),
          ...(ctx.options.taskId ? { taskId: ctx.options.taskId } : {}),
          ...(ctx.options.runId ? { runId: ctx.options.runId } : {}),
          fullAccess: ctx.options.isFullPermission?.() === true,
          mode: ctx.options.mode ?? "build",
          ...(ctx.options.verifyGoalCompletion ? { verifyGoalCompletion: ctx.options.verifyGoalCompletion } : {}),
        },
        ctx.options.toolTimeoutMs ?? 120_000,
        ctx.signal,
        ctx.toolRetryPolicy,
        !ctx.options.operationLedger,
      );
      let result = outcome.result;
      if (!result) {
        const failure = normalizeToolFailure(outcome.error, "TOOL_EXEC_FAILED");
        result = { content: `工具执行失败：${failure.message}`, isError: true, error: failure };
      }
      const missingReceipt = missingExternalWriteReceipt(effect, result);
      if (missingReceipt) result = parkExternalWrite(result);
      const settled = await settleOperation(s, ctx, operation.operationId, outcome, result, missingReceipt, operationResources(call, result));
      result = settled.result;
      journalAppend(s, ctx, {
        type: "tool.result",
        turn: s.turns,
        callId: call.id,
        name: call.name,
        message: {
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: result.content,
          ...(result.parts && result.parts.length > 0 ? { parts: result.parts } : {}),
          ...(result.isError ? { isError: true } : {}),
        },
        durationMs: outcome.totalDurationMs,
        ...(result.error ? { errorCode: result.error.code } : {}),
      });
      results.set(call.id, { result, durationMs: outcome.totalDurationMs });
    }),
  );
  ctx.emit({ type: "tool.batch.finished", turn: s.turns, calls, parallel: true, durationMs: Date.now() - started });
  return results;
}

/**
 * 压缩上下文：先跑 PreCompact hook，再按是否配置了窗口走摘要压缩或纯截断。
 * 返回是否真的压缩了（false 表示无需压缩或 hook 拒绝），并负责更新压缩相关的统计与暂停策略。
 */
export async function compactContext(s: RunState, ctx: RunContext, force: boolean): Promise<boolean> {
  const preCompact = await runHooks(s, ctx, "PreCompact", { workspaceRoot: ctx.options.workspaceRoot, force, messageCount: s.messages.length });
  if (preCompact.blocked) {
    ctx.emit({ type: "notice", message: `PreCompact hook 拒绝了压缩：${preCompact.reason ?? "未说明原因"}` });
    if (!force) return false;
  }
  if (s.journal) await checkpoint(s, ctx, "compaction", true);
  journalAppend(s, ctx, { type: "compaction", phase: "start", before: s.messages.length, reason: force ? "reactive" : "auto" });
  const restoredContext = buildPostCompactContext(s.agentState, { mode: ctx.options.mode ?? s.agentState.mode ?? "build" });
  const compacted = ctx.options.contextWindowTokens
    ? await compactAgentMessagesWithSummary(
        s.messages,
        {
          contextWindowTokens: force ? 1 : ctx.options.contextWindowTokens,
          reserveTokens: force ? 0 : (ctx.options.contextReserveTokens ?? Math.max(16_000, Math.floor(ctx.options.contextWindowTokens * 0.15))),
          ...(ctx.options.maxOutputTokens !== undefined ? { maxOutputTokens: ctx.options.maxOutputTokens } : {}),
          ...(!force && ctx.options.compactTriggerTokens ? { triggerTokens: ctx.options.compactTriggerTokens } : {}),
          ...(s.lastContextAnchor ? { usageAnchor: s.lastContextAnchor } : {}),
          ...(ctx.options.recentContextTokens !== undefined ? { recentTokens: ctx.options.recentContextTokens } : {}),
          keepRecentToolOutputs: ctx.options.keepRecentToolOutputs ?? 3,
          ...(s.agentState.toolOutputs ? { toolOutputs: s.agentState.toolOutputs } : {}),
          stateSummary: progressSummary(s.agentState.progress),
          ...(ctx.options.projectInstructions ? { projectInstructions: ctx.options.projectInstructions } : {}),
          restoredContext,
          signal: ctx.signal,
        },
        ctx.options.summarizeContext
          ? async (omitted, signal) => {
              const result = await ctx.options.summarizeContext!(omitted, signal);
              if (result && typeof result === "object") {
                if (result.usage) {
                  addUsage(s.usage, result.usage);
                  ctx.emit({ type: "usage", usage: { ...s.usage } });
                }
                return result.summary;
              }
              return result;
            }
          : undefined,
      )
    : compactAgentMessages(s.messages, {
        keepRecentToolOutputs: ctx.options.keepRecentToolOutputs ?? 3,
        ...(s.agentState.toolOutputs ? { toolOutputs: s.agentState.toolOutputs } : {}),
        stateSummary: progressSummary(s.agentState.progress),
        ...(ctx.options.projectInstructions ? { projectInstructions: ctx.options.projectInstructions } : {}),
        restoredContext,
      });
  // Output trimming applies even when history summarization is unnecessary.
  s.messages.splice(0, s.messages.length, ...compacted.messages);
  if (!compacted.compacted) {
    journalAppend(s, ctx, { type: "compaction", phase: "end", before: compacted.before, after: compacted.after, compacted: false });
    return false;
  }
  // The summary replaces the raw tool output, so a later read must return the
  // actual file body instead of deduplicating against a stale range.
  for (const read of s.agentState.readFiles.values()) delete read.ranges;
  s.compactions += 1;
  ctx.emit({ type: "compacted", before: compacted.before, after: compacted.after, reason: force ? "reactive" : "auto" });
  if (compacted.summaryFailed) {
    s.summaryFailures += 1;
    if (s.summaryFailures >= 3 && !s.autoCompactDisabled) {
      s.autoCompactDisabled = true;
      ctx.emit({ type: "notice", message: "上下文摘要连续失败 3 次，已关闭自动压缩；仍会在模型上下文超限时做一次强制压缩。" });
    }
  } else if (compacted.summarized) {
    s.summaryFailures = 0;
  }
  s.compactionTurns.push(s.turns);
  while (s.compactionTurns.length > 0 && s.turns - s.compactionTurns[0]! > 3) s.compactionTurns.shift();
  if (s.compactionTurns.length >= 3) {
    s.autoCompactPausedUntil = s.turns + 5;
    s.compactionTurns.length = 0;
    ctx.emit({ type: "notice", message: "3 轮内压缩 3 次，自动压缩暂停 5 轮以避免抖动；原始工具输出仍会被折叠。" });
  }
  ctx.emit({
    type: "context.watermark",
    estimatedTokens: Number("beforeTokens" in compacted ? compacted.beforeTokens : 0),
    usedTokens: s.usage.inputTokens + s.usage.outputTokens,
    compactions: s.compactions,
    source: s.lastContextSource,
  });
  if ("summary" in compacted && typeof compacted.summary === "string") s.summary = compacted.summary;
  journalAppend(s, ctx, {
    type: "compaction",
    phase: "end",
    before: compacted.before,
    after: compacted.after,
    compacted: true,
    summaryFailed: compacted.summaryFailed === true,
  });
  await checkpoint(s, ctx, "compaction", true);
  await runHooks(s, ctx, "PostCompact", { workspaceRoot: ctx.options.workspaceRoot, force, messageCount: s.messages.length, compactions: s.compactions });
  return true;
}
