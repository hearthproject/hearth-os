/**
 * 每轮执行：模型调用与重试、轮前守卫、截断/无工具分支、工具批量与串行执行。
 * 依赖 runtime-state.ts 与 runtime-helpers.ts，只把 runTurn 暴露给 runtime.ts。
 */
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { microcompactMessages } from "./compaction.ts";
import { runningActiveWork } from "./harness/active-work.ts";
import { goalContinuationPrompt, readGoalByRoot } from "./harness/goal.ts";
import { storeOversizedToolResult } from "./harness/tool-output-store.ts";
import { TOOL_CALL_NAME, TOOL_SEARCH_NAME } from "./harness/tool-catalog.ts";
import { buildPlan, setPlan } from "./harness/plan-state.ts";
import { todoReminder } from "./harness/todo.ts";
import { normalizeModelFailure, normalizeToolFailure } from "./errors.ts";
import { retryDelayFor, retryWindowExceeded, shouldRetryFailure } from "./retry-policy.ts";
import type { AgentMessage, AgentModelStream, AgentModelTurn, AgentRunResult, AgentTool, AgentToolCall, AgentToolDefinition, AgentToolResult } from "./types.ts";
import { CheckpointPersistenceError, abortableSleep, addUsage, cloneMessages, compactErrorLine, effectForTool, errorMessage, executeToolWithDurableHandle, isContextOverflow, isTruncatedFinishReason, missingExternalWriteReceipt, operationResources, parkExternalWrite, partitionToolCalls, toolSignature, withAbort } from "./runtime/helpers.ts";
import type { RunState, RunContext, TurnOutcome } from "./runtime-state.ts";
import { digestText } from "./runtime-state.ts";
import { runHooks, injectPlanIfChanged, emitTodosIfChanged, journalAppend, closeJournal, checkpoint, finish, emitJobEvents, rejectInvalidArguments, modeIssue, emitContextSnapshot, emitMeasuredContext, markExecuting, clearExecuting, deferredCall, beginOperation, settleOperation, executeParallelBatch, compactContext } from "./runtime-helpers.ts";

/** 请求模型的一次结果：要么拿到这一轮的输出，要么这一轮已经以某个终态收尾。 */
type ModelCallOutcome = { kind: "turn"; turn: AgentModelTurn } | { kind: "stop"; result: AgentRunResult };

/**
 * 调模型并处理重试：上下文超限先强制压缩一次，暂时性错误按 retryPolicy 退避重试。
 * 只有真正拿到 turn 才返回 kind: "turn"；取消、停止重试、重试窗口耗尽都在这里定终态。
 * prompt.snapshot 由调用方在本函数之外发出，保证它和 emitContextSnapshot 的相对顺序不变。
 */
async function requestModelTurn(s: RunState, ctx: RunContext, requestDefinitions: AgentToolDefinition[]): Promise<ModelCallOutcome> {
  let transientRetries = 0;
  let overflowRetried = false;
  while (true) {
    try {
      const requestMessageCount = s.messages.length;
      const modelStarted = Date.now();
      let firstDeltaMs: number | null = null;
      // 思考与工具参数增量来自 provider 的可选通道；没有这两个通道的模型
      // 只会走 onDelta，行为与之前完全一致。
      let reasoningText = "";
      const previewAt = new Map<number, number>();
      const stream: AgentModelStream = {
        text: (text) => {
          if (firstDeltaMs === null) firstDeltaMs = Date.now() - modelStarted;
          if (!ctx.signal.aborted) ctx.emit({ type: "assistant.delta", turn: s.turns, text });
        },
        reasoning: (text) => {
          reasoningText += text;
          if (!ctx.signal.aborted) ctx.emit({ type: "reasoning.delta", turn: s.turns, text });
        },
        toolCall: (delta) => {
          // 参数分片很密，按调用序号节流，避免把事件流灌爆。
          const now = Date.now();
          const last = previewAt.get(delta.index) ?? 0;
          if (now - last < 400) return;
          previewAt.set(delta.index, now);
          if (ctx.signal.aborted) return;
          ctx.emit({
            type: "tool.preview",
            turn: s.turns,
            index: delta.index,
            ...(delta.id ? { id: delta.id } : {}),
            ...(delta.name ? { name: delta.name } : {}),
            arguments: delta.arguments ?? "",
          });
        },
      };
      const turn = await withAbort(
        ctx.options.model(
          cloneMessages(s.messages),
          requestDefinitions,
          (text) => {
            if (firstDeltaMs === null) firstDeltaMs = Date.now() - modelStarted;
            if (!ctx.signal.aborted) ctx.emit({ type: "assistant.delta", turn: s.turns, text });
          },
          ctx.signal,
          stream,
        ),
        ctx.signal,
      );
      if (reasoningText.trim()) ctx.emit({ type: "reasoning.message", turn: s.turns, text: reasoningText.trim() });
      ctx.emit({ type: "model.timing", turn: s.turns, durationMs: Date.now() - modelStarted, firstDeltaMs, toolCalls: turn.toolCalls.length });
      if (turn.usage) {
        s.lastContextAnchor = {
          inputTokens: turn.usage.inputTokens,
          outputTokens: turn.usage.outputTokens ?? 0,
          messageCount: requestMessageCount,
        };
      }
      return { kind: "turn", turn };
    } catch (error) {
      if (ctx.signal.aborted) {
        return {
          kind: "stop",
          result: s.stalled ? finish(s, ctx, "failed", "运行停滞，已中止", [], null, { code: "STALLED", message: "运行停滞", retryable: true }) : finish(s, ctx, "cancelled", "任务已取消"),
        };
      }
      if (isContextOverflow(error) && !overflowRetried && ctx.options.contextWindowTokens) {
        overflowRetried = true;
        ctx.emit({ type: "notice", message: "模型上下文超限，正在压缩历史后重试" });
        await compactContext(s, ctx, true);
        const checkpointFailure = s.fatalCheckpointFailure;
        if (checkpointFailure) return { kind: "stop", result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${checkpointFailure.message}`, [], null, checkpointFailure) };
        if (ctx.tokenLimit !== null && s.usage.inputTokens + s.usage.outputTokens >= ctx.tokenLimit) {
          ctx.emit({ type: "budget.exceeded", budget: "tokens", limit: ctx.tokenLimit });
          await checkpoint(s, ctx, "budget", true);
          return { kind: "stop", result: finish(s, ctx, "budget_exceeded", s.summary ?? "Token 用量达到预算，已停止") };
        }
        continue;
      }
      const failure = normalizeModelFailure(error);
      if (shouldRetryFailure(ctx.retryPolicy, failure, transientRetries + 1) && !retryWindowExceeded(ctx.retryPolicy, ctx.startedAt)) {
        transientRetries += 1;
        const delay = retryDelayFor(ctx.retryPolicy, transientRetries, failure);
        ctx.emit({ type: "retry.scheduled", attempt: transientRetries, delayMs: delay, code: failure.code });
        journalAppend(s, ctx, { type: "retry.scheduled", attempt: transientRetries, delayMs: delay, code: failure.code });
        if (delay > 0) await abortableSleep(delay, ctx.signal);
        if (ctx.signal.aborted) {
          return {
            kind: "stop",
            result: s.stalled ? finish(s, ctx, "failed", "运行停滞，已中止", [], null, { code: "STALLED", message: "运行停滞", retryable: true }) : finish(s, ctx, "cancelled", "任务已取消"),
          };
        }
        ctx.emit({ type: "retry.started", attempt: transientRetries });
        journalAppend(s, ctx, { type: "retry.started", attempt: transientRetries });
        continue;
      }
      if (!failure.retryable) {
        throw Object.assign(new Error(failure.message), {
          code: failure.code,
          retryable: false,
          ...(failure.retryAfterMs !== undefined ? { retryAfterMs: failure.retryAfterMs } : {}),
        });
      }
      ctx.emit({ type: "notice", message: `模型连续 ${ctx.retryPolicy.maxRetries} 次返回暂时性错误，已停止本次运行。` });
      return { kind: "stop", result: finish(s, ctx, "failed", `模型连续多次暂时不可用：${failure.message}`, [], null, failure) };
    }
  }
}

/**
 * 跑一轮：轮前守卫（预算、取消、检查点）→ 模型调用 → 无工具/截断等分支 → 工具执行。
 * 返回「继续下一轮」或「以某个终态结束整次运行」，runAgent 只按这个结果推进。
 */
export async function runTurn(s: RunState, ctx: RunContext): Promise<TurnOutcome> {
  const checkpointFailure = s.fatalCheckpointFailure;
  if (checkpointFailure) {
    return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${checkpointFailure.message}`, [], null, checkpointFailure) };
  }
  if (ctx.signal.aborted) return { continue: false, result: finish(s, ctx, "cancelled", "任务已取消") };
  if (ctx.turnLimit !== null && s.turns >= ctx.turnLimit) {
    ctx.emit({ type: "budget.exceeded", budget: "turns", limit: ctx.turnLimit });
    await checkpoint(s, ctx, "budget", true);
    return { continue: false, result: finish(s, ctx, "budget_exceeded", s.summary ?? "达到最大执行轮次，任务未完成") };
  }
  const activeGoal = readGoalByRoot(ctx.goalRoot);
  if (activeGoal?.status === "active" && ctx.options.maxGoalRounds !== undefined && s.turns >= ctx.options.maxGoalRounds) {
    await checkpoint(s, ctx, "waiting_input", true);
    return { continue: false, result: finish(s, ctx, "waiting_input", `已达到持久目标的 ${ctx.options.maxGoalRounds} 轮上限，目标仍保持进行中；可以恢复后继续执行。`) };
  }
  if (ctx.options.steering) {
    const pending = ctx.options.steering();
    for (const message of pending) s.messages.push(message);
  }
  if (s.turns > 0 && s.turns % 6 === 0) {
    const reminder = todoReminder(s.agentState.todos);
    if (reminder) s.messages.push({ role: "user", content: reminder });
  }
  // 把带 state 的结构化计划回注给模型，让它基于最新进度继续执行。
  injectPlanIfChanged(s);
  const elapsed = Date.now() - ctx.startedAt;
  if (ctx.durationLimit !== null && elapsed > ctx.durationLimit) {
    ctx.emit({ type: "budget.exceeded", budget: "duration", limit: ctx.durationLimit });
    await checkpoint(s, ctx, "budget", true);
    return { continue: false, result: finish(s, ctx, "budget_exceeded", s.summary ?? "执行时间超过预算，已停止") };
  }
  if (ctx.tokenLimit !== null && s.usage.inputTokens + s.usage.outputTokens > ctx.tokenLimit) {
    ctx.emit({ type: "budget.exceeded", budget: "tokens", limit: ctx.tokenLimit });
    await checkpoint(s, ctx, "budget", true);
    return { continue: false, result: finish(s, ctx, "budget_exceeded", s.summary ?? "Token 用量超过预算，已停止") };
  }
  if (!s.budgetReminderSent && ((ctx.turnLimit !== null && ctx.turnLimit - s.turns <= 2) || (ctx.tokenLimit !== null && s.usage.inputTokens + s.usage.outputTokens >= ctx.tokenLimit * 0.8) || (ctx.toolCallLimit !== null && s.toolCalls >= ctx.toolCallLimit * 0.8) || (ctx.durationLimit !== null && elapsed >= ctx.durationLimit * 0.8))) {
    s.messages.push({
      role: "user",
      content: "执行预算即将耗尽。请优先整理已有证据、写入所需交付物并调用 finish_task，明确说明未完成事项和材料缺口；如果无法满足交付要求，请如实说明，不要声称已完成。",
    });
    s.budgetReminderSent = true;
  }
  const micro = microcompactMessages(s.messages, {
    ...(ctx.options.maxToolChars !== undefined ? { maxToolChars: ctx.options.maxToolChars } : {}),
    keepRecentToolOutputs: ctx.options.keepRecentToolOutputs ?? 3,
  });
  if (micro.changed) {
    const beforeMicro = s.messages.length;
    s.messages.splice(0, s.messages.length, ...micro.messages);
    ctx.emit({ type: "compacted", before: beforeMicro, after: s.messages.length, reason: "microcompact" });
  }
  if (!s.autoCompactDisabled && s.turns >= s.autoCompactPausedUntil) {
    await compactContext(s, ctx, false);
    const compactFailure = s.fatalCheckpointFailure;
    if (compactFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${compactFailure.message}`, [], null, compactFailure) };
  }
  if (ctx.tokenLimit !== null && s.usage.inputTokens + s.usage.outputTokens >= ctx.tokenLimit) {
    ctx.emit({ type: "budget.exceeded", budget: "tokens", limit: ctx.tokenLimit });
    await checkpoint(s, ctx, "budget", true);
    return { continue: false, result: finish(s, ctx, "budget_exceeded", s.summary ?? "Token 用量达到预算，已停止") };
  }
  s.turns += 1;
  s.failureCountedThisTurn = false;
  s.agentState.turn = s.turns;
  ctx.emit({ type: "turn.started", turn: s.turns });
  emitContextSnapshot(s, ctx, s.turns);
  const requestDefinitions = ctx.currentDefinitions();
  const requestSchemaHash = digestText(JSON.stringify(requestDefinitions));
  ctx.emit({
    type: "prompt.snapshot",
    turn: s.turns,
    systemPromptHash: ctx.systemPromptHash,
    toolSchemaHash: requestSchemaHash,
    messageStart: 0,
    messageEnd: s.messages.length,
  });
  // 轮内异常统一在这里归一化：检查点写失败转成 failed；其余错误先停定时器、关 journal 再原样抛出。
  try {
    return await runTurnBody(s, ctx, requestDefinitions, activeGoal);
  } catch (error) {
    if (error instanceof CheckpointPersistenceError) {
      return { continue: false, result: finish(s, ctx, "failed", error.message, [], null, { code: "CHECKPOINT_FAILED", message: error.message, retryable: true }) };
    }
    if (s.stallTimer) clearInterval(s.stallTimer);
    closeJournal(s);
    throw error;
  }
}

/** 本轮主体：模型调用、截断/无工具等分支与实际工具执行；异常交给 runTurn 统一归一化。 */
async function runTurnBody(s: RunState, ctx: RunContext, requestDefinitions: AgentToolDefinition[], activeGoal: ReturnType<typeof readGoalByRoot>): Promise<TurnOutcome> {
  const modelOutcome = await requestModelTurn(s, ctx, requestDefinitions);
  if (modelOutcome.kind === "stop") return { continue: false, result: modelOutcome.result };
  const turn = modelOutcome.turn;
  if (turn.usage) s.lastRequestUsage = turn.usage;
  if (turn.usage) {
    addUsage(s.usage, turn.usage);
    emitMeasuredContext(s, ctx, s.turns, turn.usage);
    ctx.emit({ type: "usage", usage: { ...s.usage } });
  }
  if (turn.content.trim()) ctx.emit({ type: "assistant.message", turn: s.turns, text: turn.content });
  const truncated = isTruncatedFinishReason(turn.finishReason);
  if (truncated && turn.toolCalls.length > 0) {
    // A truncated response can contain half-built tool arguments. Executing
    // any of them would turn a provider length limit into a side effect.
    s.truncatedContinuations += 1;
    if (s.truncatedContinuations > 3) {
      return { continue: false, result: finish(s, ctx, "failed", `模型输出连续 ${s.truncatedContinuations} 次达到长度上限，仍未能完成；请缩短单次输出或提高输出上限。`) };
    }
    const dropped = turn.toolCalls.length;
    ctx.emit({
      type: "notice",
      message: `模型输出被长度限制截断，${dropped} 个工具调用未执行；正在继续第 ${s.truncatedContinuations} 次`,
    });
    const truncatedMessage: AgentMessage = { role: "assistant", content: turn.content, toolCalls: [] };
    s.messages.push(truncatedMessage);
    journalAppend(s, ctx, {
      type: "message",
      turn: s.turns,
      message: truncatedMessage,
      ...(turn.usage ? { usage: turn.usage } : {}),
    });
    s.messages.push({
      role: "user",
      content: "你的上一条输出因长度限制被截断，其中的工具调用没有执行。请把操作拆小、缩短单次输出后重试；完成后仍要调用 finish_task。",
    });
    await checkpoint(s, ctx, "turn");
    const turnFailure = s.fatalCheckpointFailure;
    if (turnFailure) {
      return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${turnFailure.message}`, [], null, turnFailure) };
    }
    return { continue: true, reason: "truncated-tool-calls" };
  }
  // 构建模式的首轮软计划：模型没有先提交计划就直接调用工具时，
  // 运行时生成一份最小执行清单并继续执行本轮工具调用。完全权限下
  // 计划只是进度可视化，不能再把工具调用拒掉。
  const hasPlanTools = ctx.tools.some((tool) => tool.definition.name === "submit_plan" || tool.definition.name === "todo_write");
  if (ctx.options.requirePlanFirst && hasPlanTools && !ctx.options.resume && !s.agentState.plan && s.agentState.todos.length === 0 && s.toolCalls === 0 && turn.toolCalls.length > 0 && !turn.toolCalls.some((call) => call.name === "submit_plan" || call.name === "todo_write")) {
    const goalText = typeof ctx.options.goal === "string" ? ctx.options.goal : "";
    setPlan(s.agentState, buildPlan("自动执行计划", goalText.slice(0, 200), [{ title: "理解任务目标与输入" }, { title: "执行主要工作并写入交付物" }, { title: "核对结果并收尾" }]));
    emitTodosIfChanged(s, ctx);
    ctx.emit({ type: "notice", message: "已根据任务目标生成执行清单，本轮工具调用继续执行" });
  }
  const assistantMessage: AgentMessage = { role: "assistant", content: turn.content, toolCalls: turn.toolCalls };
  s.messages.push(assistantMessage);
  journalAppend(s, ctx, {
    type: "message",
    turn: s.turns,
    message: assistantMessage,
    ...(turn.usage ? { usage: turn.usage } : {}),
  });
  await checkpoint(s, ctx, "turn");
  {
    const assistantFailure = s.fatalCheckpointFailure;
    if (assistantFailure) {
      return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${assistantFailure.message}`, [], null, assistantFailure) };
    }
  }
  if (truncated) {
    s.truncatedContinuations += 1;
    if (s.truncatedContinuations > 3) {
      return { continue: false, result: finish(s, ctx, "failed", `模型输出连续 ${s.truncatedContinuations} 次达到长度上限，仍未能完成；请缩短单次输出或提高输出上限。`) };
    }
    ctx.emit({ type: "notice", message: `模型输出被长度限制截断，正在继续第 ${s.truncatedContinuations} 次` });
    s.messages.push({
      role: "user",
      content: "你的上一条输出因长度限制被截断。请从中断处继续，不要重复已经输出的内容；完成后仍要调用 finish_task。",
    });
    await checkpoint(s, ctx, "turn");
    return { continue: true, reason: "truncated" };
  }
  if (turn.toolCalls.length === 0) {
    const goalPrompt = goalContinuationPrompt(ctx.goalRoot);
    const runningSubagents = runningActiveWork(s.agentState).filter((work) => work.kind === "subagent" && work.status === "running");
    if (goalPrompt && runningSubagents.length === 0) {
      s.goalContinuations += 1;
      ctx.emit({ type: "notice", message: "检测到进行中的持久目标，继续执行而不是结束这一轮。" });
      ctx.emit({ type: "goal.round", round: s.goalContinuations, goalId: activeGoal?.goalId ?? "unknown" });
      journalAppend(s, ctx, { type: "goal.round", round: s.goalContinuations, goalId: activeGoal?.goalId ?? "unknown" });
      s.messages.push({ role: "user", content: `${goalPrompt}\n\n继续执行下一步；只有成功标准全部满足后才调用 finish_task。` });
      await checkpoint(s, ctx, "turn");
      return { continue: true, reason: "goal-round" };
    }
    // A direct answer is a valid completion when the model did not need a
    // tool. Once work has run, keep requiring finish_task so artifacts and
    // side effects are checked before the task is declared complete.
    if (turn.content.trim() && (!ctx.options.requireFinishTool || s.toolCalls === 0)) {
      return { continue: false, result: finish(s, ctx, "completed", turn.content.trim()) };
    }
    if (turn.content.trim()) {
      s.missingFinishTurns += 1;
      if (s.missingFinishTurns > 1) return { continue: false, result: finish(s, ctx, "failed", "模型连续用纯文本声称完成，但没有调用 finish_task") };
      ctx.emit({ type: "notice", message: "原生任务必须调用 finish_task 收尾；已要求模型补充正式完成结果" });
      s.messages.push({ role: "user", content: ctx.options.reminders?.missingFinish ?? "不要只用文本回复完成。请先核对产物，然后调用 finish_task，提供中文总结和输出路径。" });
      return { continue: true, reason: "missing-finish" };
    }
    s.emptyTurns += 1;
    if (s.emptyTurns >= 3) return { continue: false, result: finish(s, ctx, "failed", "模型连续没有返回可执行内容") };
    s.messages.push({ role: "user", content: ctx.options.reminders?.emptyTurn ?? "请继续完成当前任务；如果已经完成，请调用 finish_task 并给出中文总结。" });
    return { continue: true, reason: "empty-turn" };
  }
  s.emptyTurns = 0;
  s.missingFinishTurns = 0;
  s.goalContinuations = 0;
  return runToolCalls(s, ctx, turn);
}

/** 一次工具调用的结果，连同后面回写消息、journal 和进度判断所需的派生量。 */
interface ToolInvocation {
  /** 解析后的实际调用：tool_call 会把目标工具名与参数展开进来。 */
  effectiveCall: AgentToolCall;
  /** 最终工具结果，已做账本结算与超长输出折叠。 */
  result: AgentToolResult;
  /** 进度哈希用的调用签名，取参数规范化前的形态。 */
  signature: string;
  /** 本次调用的展示耗时：并行批次用批内计时，串行用执行句柄计时。 */
  durationMs: number;
  /** 工具层重试次数。 */
  retries: number;
  /** 工具层总耗时（含重试）。 */
  totalDurationMs: number;
  /** 结果是否已由并行批次写进 journal，串行路径才需要补记。 */
  journaled: boolean;
  /** 同一路径是否已被连续拒绝两次，用来停止重复试探权限边界。 */
  repeatedDenial: boolean;
}

/**
 * 执行单个工具调用：解析/授权/账本/执行/结算，外加超长输出与越权路径的加工。
 * 这里只产出结果，不决定整轮走向；事件与 journal 顺序保持与串行主流程一致。
 */
async function invokeToolCall(s: RunState, ctx: RunContext, call: AgentToolCall, precomputed: { result: AgentToolResult; durationMs: number } | undefined): Promise<ToolInvocation> {
  s.toolCalls += 1;
  let effectiveCall = call;
  let tool: AgentTool | undefined;
  let resolutionError: string | null = null;
  if (call.name === TOOL_CALL_NAME && ctx.catalog.deferred) {
    const resolved = deferredCall(ctx, call);
    if ("error" in resolved) resolutionError = resolved.error;
    else {
      tool = resolved.tool;
      effectiveCall = resolved.call;
    }
  } else {
    tool = call.name === TOOL_SEARCH_NAME && ctx.catalog.deferred ? ctx.toolSearchTool : ctx.catalog.resolve(call.name);
  }
  const toolStartedAt = Date.now();
  ctx.emit({ type: "tool.started", turn: s.turns, call });
  const signature = toolSignature(effectiveCall);
  const argumentError = tool ? rejectInvalidArguments(s, ctx, tool, effectiveCall) : null;
  let result: AgentToolResult = argumentError ? { content: argumentError, isError: true } : { content: resolutionError ?? `未知或未授权工具：${call.name}`, isError: true };
  const preTool = await runHooks(s, ctx, "PreToolUse", {
    workspaceRoot: ctx.options.workspaceRoot,
    toolName: effectiveCall.name,
    toolCallId: call.id,
    arguments: effectiveCall.arguments,
  });
  if (preTool.blocked) {
    result = { content: `Hook 拒绝了工具 ${effectiveCall.name}：${preTool.reason ?? "未说明原因"}`, isError: true };
  }
  let toolRetries = 0;
  let toolTotalDurationMs = 0;
  if (tool && !preTool.blocked && !argumentError) {
    const modeError = modeIssue(ctx, effectiveCall);
    if (modeError) {
      result = { content: modeError, isError: true };
    } else if (precomputed) {
      result = precomputed.result;
    } else {
      let authorized = true;
      if (ctx.options.authorizeTool) {
        const permission = await runHooks(s, ctx, "PermissionRequest", {
          workspaceRoot: ctx.options.workspaceRoot,
          toolName: effectiveCall.name,
          arguments: effectiveCall.arguments,
        });
        if (permission.blocked) {
          authorized = false;
          result = { content: `Hook 拒绝了工具审批：${permission.reason ?? "未说明原因"}`, isError: true };
        } else {
          try {
            const authorization = await ctx.options.authorizeTool({ call: effectiveCall, definition: tool.definition });
            authorized = authorization.allowed;
            if (!authorization.allowed) {
              result = { content: `用户尚未允许这个工具：${authorization.reason}`, isError: true };
            }
          } catch (error) {
            authorized = false;
            result = { content: `工具审批失败，已跳过：${errorMessage(error)}`, isError: true };
          }
        }
      }
      if (authorized) {
        const effect = effectForTool(tool, effectiveCall);
        const operation = await beginOperation(ctx, effectiveCall, effect, new Date().toISOString());
        if (!operation.ok) {
          result = operation.result;
        } else {
          journalAppend(s, ctx, {
            type: "tool.call",
            turn: s.turns,
            callId: call.id,
            name: effectiveCall.name,
            args: effectiveCall.arguments,
            effect,
            startedAt: new Date().toISOString(),
          });
          markExecuting(ctx, effectiveCall);
          const outcome = await executeToolWithDurableHandle(
            tool,
            effectiveCall,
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
          let executionResult = outcome.result;
          if (!executionResult) {
            const failure = normalizeToolFailure(outcome.error, "TOOL_EXEC_FAILED");
            executionResult = { content: `工具执行失败：${failure.message}`, isError: true, error: failure };
          }
          const missingReceipt = missingExternalWriteReceipt(effect, executionResult);
          if (missingReceipt) executionResult = parkExternalWrite(executionResult);
          const settled = await settleOperation(s, ctx, operation.operationId, outcome, executionResult, missingReceipt, operationResources(effectiveCall, executionResult));
          result = settled.result;
          toolRetries = outcome.retries;
          toolTotalDurationMs = outcome.totalDurationMs;
        }
      }
    }
  }
  if (result.content.length > 16_000) {
    const stored = storeOversizedToolResult(ctx.options.outDir, call.name, result.content);
    if (stored.fullOutputPath) {
      s.agentState.toolOutputs = {
        ...(s.agentState.toolOutputs ?? {}),
        [call.id]: { path: stored.fullOutputPath, bytes: stored.bytes, tokens: stored.tokens },
      };
    }
    result = {
      ...result,
      content: stored.content,
      ...(stored.fullOutputPath ? { metadata: { ...result.metadata, fullOutputPath: stored.fullOutputPath } } : {}),
    };
  }
  const deniedPath = result.isError ? /路径不在授权范围内[：:]\s*(.+)/.exec(result.content)?.[1]?.trim() : undefined;
  let repeatedDenial = false;
  if (deniedPath) {
    const key = resolve(ctx.options.workspaceRoot, deniedPath.replace(/[\\/]/g, "/")).toLowerCase();
    const count = (s.deniedPaths.get(key) ?? 0) + 1;
    s.deniedPaths.set(key, count);
    repeatedDenial = count >= 2;
    result = { ...result, content: `${result.content}\n当前产物输出目录：${ctx.options.outDir}。请使用当前目录；更换工具或路径分隔符不会扩大权限。` };
  }
  return {
    effectiveCall,
    result,
    signature,
    durationMs: precomputed?.durationMs ?? toolTotalDurationMs,
    retries: toolRetries,
    totalDurationMs: toolTotalDurationMs,
    journaled: precomputed !== undefined,
    repeatedDenial,
  };
}

/**
 * 顺序执行本轮的全部工具调用：只读且互不冲突的相邻调用先走并行批次，
 * 其余逐个执行。任何一个调用要求收尾（finish/plan/ask_user、熔断、检查点失败等），
 * 都立即把终态交给 runAgent；全部跑完则继续下一轮。
 */
async function runToolCalls(s: RunState, ctx: RunContext, turn: AgentModelTurn): Promise<TurnOutcome> {
  const parallelChunks = new Map<string, AgentToolCall[]>();
  for (const chunk of partitionToolCalls(turn.toolCalls, ctx.options.maxParallelTools, (name) => ctx.catalog.resolve(name))) {
    if (chunk.length > 1 && chunk[0]) parallelChunks.set(chunk[0].id, chunk);
  }
  const parallelResults = new Map<string, { result: AgentToolResult; durationMs: number }>();
  for (const call of turn.toolCalls) {
    const chunk = parallelChunks.get(call.id);
    if (chunk) {
      const results = await executeParallelBatch(s, ctx, chunk);
      if (results) for (const [id, value] of results) parallelResults.set(id, value);
    }
    if (ctx.signal.aborted) return { continue: false, result: finish(s, ctx, "cancelled", "任务已取消") };
    if (ctx.toolCallLimit !== null && s.toolCalls >= ctx.toolCallLimit) {
      ctx.emit({ type: "budget.exceeded", budget: "toolCalls", limit: ctx.toolCallLimit });
      await checkpoint(s, ctx, "budget", true);
      return { continue: false, result: finish(s, ctx, "budget_exceeded", s.summary ?? "工具调用次数超过预算，已停止") };
    }
    const invocation = await invokeToolCall(s, ctx, call, parallelResults.get(call.id));
    const { effectiveCall, result, signature, durationMs, retries: toolRetries, totalDurationMs: toolTotalDurationMs } = invocation;
    if (result.error) {
      ctx.emit({
        type: "tool.failed",
        turn: s.turns,
        callId: call.id,
        name: effectiveCall.name,
        code: result.error.code,
        retryable: result.error.retryable ?? false,
        message: result.content,
        retries: 0,
        totalDurationMs: 0,
      });
    }
    if (result.metadata?.orphaned) {
      ctx.emit({ type: "tool.orphaned", turn: s.turns, callId: call.id, name: effectiveCall.name, message: result.content });
      journalAppend(s, ctx, { type: "tool.orphaned", callId: call.id, name: effectiveCall.name, reason: result.content });
    }
    emitJobEvents(s, ctx, effectiveCall.name, result);
    ctx.emit({ type: "tool.finished", turn: s.turns, call, result, durationMs, retries: toolRetries, totalDurationMs: toolTotalDurationMs });
    emitTodosIfChanged(s, ctx);
    await runHooks(s, ctx, result.isError ? "PostToolUseFailure" : "PostToolUse", {
      workspaceRoot: ctx.options.workspaceRoot,
      toolName: effectiveCall.name,
      toolCallId: call.id,
      isError: result.isError === true,
      content: result.content.slice(0, 16_000),
      metadata: result.metadata ?? {},
    });
    const changedFiles = result.isError ? [] : (result.metadata?.filesChanged?.filter((file) => typeof file === "string" && file.length > 0) ?? []);
    if (changedFiles.length > 0 && ctx.options.afterEdit) {
      try {
        await ctx.options.afterEdit({ turn: s.turns, tool: call.name, files: changedFiles, result });
      } catch (error) {
        ctx.emit({ type: "notice", message: `Post-edit hook failed: ${errorMessage(error)}` });
      }
    }
    const progressHash = `${signature}|${result.isError === true}|${createHash("sha1").update(result.content).digest("hex")}`;
    s.sameProgressCount = progressHash === s.lastProgressHash ? s.sameProgressCount + 1 : 0;
    s.lastProgressHash = progressHash;
    if (s.sameProgressCount >= 4) {
      ctx.emit({ type: "notice", message: "检测到连续相同工具调用和结果。请不要重复同一调用；重新读取相关文件、缩小验证范围或改变策略。" });
      s.messages.push({ role: "user", content: ctx.options.reminders?.repeated ?? "连续多次工具调用和结果完全相同。请停止重复，重新阅读错误信息并换一种做法；如果被环境阻塞，请调用 finish_task 说明阻塞原因。" });
    }
    if (s.sameProgressCount >= 5) {
      return { continue: false, result: finish(s, ctx, "failed", "模型连续多次产生重复相同工具调用和结果，已停止以避免死循环") };
    }
    if (result.isError) {
      if (!s.failureCountedThisTurn) {
        s.consecutiveToolFailures += 1;
        s.failureCountedThisTurn = true;
      }
      s.recentToolFailures.push({
        name: effectiveCall.name,
        code: result.error?.code ?? null,
        message: result.content,
      });
      if (s.recentToolFailures.length > 10) s.recentToolFailures.shift();
      if (s.consecutiveToolFailures >= ctx.circuitBreakerThreshold) {
        ctx.emit({ type: "notice", message: `连续 ${ctx.circuitBreakerThreshold} 轮工具调用失败，已触发熔断器，停止执行以避免浪费预算。` });
        await checkpoint(s, ctx, "tool");
        const checkpointFailure = s.fatalCheckpointFailure;
        if (checkpointFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${checkpointFailure.message}`, [], null, checkpointFailure) };
        clearExecuting(ctx);
        const detail = s.recentToolFailures
          .slice(-Math.max(3, ctx.circuitBreakerThreshold))
          .map((failure) => `${failure.name}${failure.code ? `（${failure.code}）` : ""}：${compactErrorLine(failure.message)}`)
          .join("\n");
        const summary = [`连续 ${s.consecutiveToolFailures} 轮工具调用失败，已触发熔断器停止执行。`, detail ? `\n${detail}` : "", "\n可以点击“继续执行”从最近的检查点恢复；先按上面的错误修正环境，再重试。"].join("");
        return {
          continue: false,
          result: finish(s, ctx, "failed", summary, [], null, {
            code: "TOOL_EXEC_FAILED",
            message: detail ? compactErrorLine(detail, 2_000) : summary,
            retryable: true,
          }),
        };
      }
    } else {
      s.consecutiveToolFailures = 0;
    }
    ctx.emit({
      type: "progress.updated",
      filesRead: s.agentState.progress.filesRead.length,
      filesModified: s.agentState.progress.filesModified.length,
      commands: s.agentState.progress.commands.length,
      tests: s.agentState.progress.tests.length,
      todosOpen: s.agentState.todos.filter((todo) => todo.status !== "completed").length,
    });
    if (result.usage) {
      addUsage(s.usage, result.usage);
      ctx.emit({ type: "usage", usage: { ...s.usage } });
    }
    s.messages.push({
      role: "tool",
      toolCallId: call.id,
      name: call.name,
      content: result.content,
      ...(result.parts && result.parts.length > 0 ? { parts: result.parts } : {}),
      ...(result.isError ? { isError: true } : {}),
    });
    if (!invocation.journaled) {
      journalAppend(s, ctx, {
        type: "tool.result",
        turn: s.turns,
        callId: call.id,
        name: effectiveCall.name,
        message: {
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: result.content,
          ...(result.parts && result.parts.length > 0 ? { parts: result.parts } : {}),
          ...(result.isError ? { isError: true } : {}),
        },
        durationMs,
        ...(result.error ? { errorCode: result.error.code } : {}),
      });
    }
    if (effectiveCall.name === "finish_task" && result.isError) {
      const previousFinishFailure = s.repeatedFinishFailure;
      if (previousFinishFailure !== null && previousFinishFailure.message === result.content) {
        previousFinishFailure.count += 1;
        if (previousFinishFailure.count >= 3) {
          ctx.emit({ type: "notice", message: "finish_task 连续 3 次返回相同错误，已触发收尾熔断，停止执行以避免空转。" });
          await checkpoint(s, ctx, "tool");
          const finishFailure = s.fatalCheckpointFailure;
          if (finishFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${finishFailure.message}`, [], null, finishFailure) };
          clearExecuting(ctx);
          const detail = compactErrorLine(result.content, 2_000);
          return {
            continue: false,
            result: finish(s, ctx, "failed", `finish_task 连续 3 次返回相同错误，已停止执行：${detail}`, [], null, {
              code: "TOOL_EXEC_FAILED",
              message: detail,
              retryable: true,
            }),
          };
        }
      } else {
        s.repeatedFinishFailure = { message: result.content, count: 1 };
      }
    }
    if (result.metadata?.requiresReconciliation) {
      await checkpoint(s, ctx, "tool");
      const reconcileFailure = s.fatalCheckpointFailure;
      if (reconcileFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${reconcileFailure.message}`, [], null, reconcileFailure) };
      clearExecuting(ctx);
      return {
        continue: false,
        result: finish(s, ctx, "failed", "外部写操作没有返回回执，结果按未知处理。请先核对外部系统状态，确认后再继续。", [], null, {
          code: "INTERNAL",
          message: "external write missing receipt",
          retryable: false,
        }),
      };
    }
    if (ctx.options.stopOnToolError && result.isError) {
      await checkpoint(s, ctx, "tool");
      const stopFailure = s.fatalCheckpointFailure;
      if (stopFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${stopFailure.message}`, [], null, stopFailure) };
      clearExecuting(ctx);
      return { continue: false, result: finish(s, ctx, "failed", result.content) };
    }
    if (invocation.repeatedDenial) {
      await checkpoint(s, ctx, "tool");
      const denialFailure = s.fatalCheckpointFailure;
      if (denialFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${denialFailure.message}`, [], null, denialFailure) };
      clearExecuting(ctx);
      return { continue: false, result: finish(s, ctx, "failed", `同一路径连续被权限边界拒绝，已停止重复尝试。当前产物输出目录：${ctx.options.outDir}`) };
    }
    if (result.action === "finish") {
      const stop = await runHooks(s, ctx, "Stop", {
        workspaceRoot: ctx.options.workspaceRoot,
        toolName: effectiveCall.name,
        summary: result.summary ?? result.content,
      });
      if (stop.blocked && s.stopRejections < 2) {
        s.stopRejections += 1;
        ctx.emit({ type: "notice", message: `Stop hook 拒绝了完成：${stop.reason ?? "未说明原因"}` });
        s.messages.push({
          role: "user",
          content: `Stop hook 拒绝了本次完成：${stop.reason ?? "未说明原因"}\n请先修正未满足的要求，然后重新调用 finish_task。`,
        });
        await checkpoint(s, ctx, "tool");
        {
          const stopCheckpointFailure = s.fatalCheckpointFailure;
          if (stopCheckpointFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${stopCheckpointFailure.message}`, [], null, stopCheckpointFailure) };
        }
        clearExecuting(ctx);
        continue;
      }
      if (ctx.options.validateFinish && s.finishRejections < 2) {
        let issue: string | null = null;
        try {
          issue = await ctx.options.validateFinish(result, {
            workspaceRoot: ctx.options.workspaceRoot,
            outDir: ctx.options.outDir,
            permissions: ctx.options.permissions,
            signal: ctx.signal,
            state: s.agentState,
            ...(ctx.options.goalRoot ? { goalRoot: ctx.options.goalRoot } : {}),
            ...(ctx.options.backgroundTasks ? { backgroundTasks: ctx.options.backgroundTasks } : {}),
            ...(ctx.options.taskId ? { taskId: ctx.options.taskId } : {}),
            ...(ctx.options.runId ? { runId: ctx.options.runId } : {}),
          });
        } catch (error) {
          issue = `交付物自检失败：${errorMessage(error)}`;
        }
        if (issue) {
          s.finishRejections += 1;
          ctx.emit({ type: "notice", message: `交付物自检未通过：${issue}` });
          s.messages.push({
            role: "user",
            content: `交付物自检未通过：${issue}\n请先修正产物，然后重新调用 finish_task。`,
          });
          await checkpoint(s, ctx, "tool");
          const validateFailure = s.fatalCheckpointFailure;
          if (validateFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${validateFailure.message}`, [], null, validateFailure) };
          clearExecuting(ctx);
          continue;
        }
      }
      s.summary = (result.summary ?? result.content).trim() || "任务完成";
      await checkpoint(s, ctx, "final", true);
      clearExecuting(ctx);
      return { continue: false, result: finish(s, ctx, "completed", s.summary, result.outputs ?? []) };
    }
    if (result.action === "plan") {
      const plan = (result.summary ?? result.question ?? result.content).trim() || "计划已生成，等待确认";
      s.summary = plan;
      await checkpoint(s, ctx, "plan", true);
      clearExecuting(ctx);
      return { continue: false, result: finish(s, ctx, "waiting_input", plan, result.outputs ?? [], plan, undefined, s.agentState.planPath ?? undefined, true, "plan_approval") };
    }
    if (result.action === "ask_user") {
      const question = (result.question ?? result.content).trim() || "需要你补充信息后才能继续";
      s.summary = question;
      await checkpoint(s, ctx, "waiting_input", true);
      clearExecuting(ctx);
      return { continue: false, result: finish(s, ctx, "waiting_input", question, [], question, undefined, undefined, false, "needs_input") };
    }
    await checkpoint(s, ctx, "tool");
    const checkpointFailure = s.fatalCheckpointFailure;
    if (checkpointFailure) return { continue: false, result: finish(s, ctx, "failed", `检查点保存失败，已停止以避免不可恢复的执行：${checkpointFailure.message}`, [], null, checkpointFailure) };
    clearExecuting(ctx);
    if (ctx.tokenLimit !== null && s.usage.inputTokens + s.usage.outputTokens > ctx.tokenLimit) {
      ctx.emit({ type: "budget.exceeded", budget: "tokens", limit: ctx.tokenLimit });
      await checkpoint(s, ctx, "budget", true);
      return { continue: false, result: finish(s, ctx, "budget_exceeded", s.summary ?? "Token 用量超过预算，已停止") };
    }
  }
  return { continue: true, reason: "tool-calls" };
}
