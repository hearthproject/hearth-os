/**
 * runAgent 入口：装配 RunState / RunContext → 启动 journal 与停滞检测 → 逐轮调用 runTurn → 收尾。
 * 轮内逻辑在 runtime-turn.ts，共用 helper 在 runtime-helpers.ts。
 */
import { existsSync } from "node:fs";
import { markLostActiveWork } from "./harness/active-work.ts";
import { RunJournal, replayJournalEvents, replayJournalMessages } from "./journal.ts";
import type { AgentUsage, AgentRunResult, AgentRuntimeOptions, AgentToolEffect } from "./types.ts";
import { addUsage, errorMessage } from "./runtime/helpers.ts";
import { createRunState, createRunContext } from "./runtime-state.ts";
import { runHooks, journalAppend, checkpoint, finish, clearExecuting } from "./runtime-helpers.ts";
import { runTurn } from "./runtime-turn.ts";

//整个agent的执行循环
export async function runAgent(options: AgentRuntimeOptions): Promise<AgentRunResult> {
  const s = createRunState(options);
  const ctx = createRunContext(options, s);
  let resumeUnsafeEffect: { toolName: string; callId: string; effect: AgentToolEffect } | null = null;
  if (options.journal) {
    try {
      s.journal = new RunJournal({
        ...(options.journal.path ? { path: options.journal.path } : {}),
        ...(options.journal.sink ? { sink: options.journal.sink } : {}),
        ...(options.journal.startSeq !== undefined ? { startSeq: options.journal.startSeq } : {}),
        fsync: options.journal.fsync !== false,
        ...(options.journal.rotateBytes !== undefined ? { rotateBytes: options.journal.rotateBytes } : {}),
      });
      journalAppend(s, ctx, {
        type: "run.start",
        runId: options.runId ?? "unknown",
        goal: options.goal,
        systemPromptHash: ctx.systemPromptHash,
        budget: options.budget,
      });
      if (options.resume?.journal) {
        const replay = options.resume.journal.events ? replayJournalEvents(s.messages, options.resume.journal.events, options.resume.journal.seq) : options.resume.journal.path ? replayJournalMessages(s.messages, options.resume.journal.path, options.resume.journal.seq) : null;
        if (!replay) throw new Error("resume journal has no events or path");
        s.messages.splice(0, s.messages.length, ...replay.messages);
        if (Object.keys(replay.addedUsage).length > 0) addUsage(s.usage, replay.addedUsage as AgentUsage);
        if (replay.inFlight) {
          const effect = replay.inFlight.effect as AgentToolEffect;
          // A crash in the middle of a tool call must never brick the task.
          // Tell the model the outcome is unknown and let it verify before
          // deciding whether to retry; the run continues either way.
          s.messages.push({
            role: "tool",
            toolCallId: replay.inFlight.callId,
            name: replay.inFlight.name,
            content: `工具 ${replay.inFlight.name} 在上一进程中断；结果未知，` + (effect === "read" ? "需要时请重试。" : "工作区或外部状态可能已部分改变，请先核对后再决定下一步。"),
            isError: true,
          });
          if (effect !== "read") {
            s.messages.push({
              role: "user",
              content: `<resume_reconciliation>\n工具 ${replay.inFlight.name}（${replay.inFlight.callId}）在上一进程中断，执行结果未知。不要假设成功或失败；先用只读方式核对当前状态，再决定是否重试或换一种做法，然后继续完成目标。\n</resume_reconciliation>`,
            });
          }
          // Business outcomes and physical cleanup differ, but an unverified
          // external/destructive/unknown effect is not something a new attempt
          // may silently replay. Stop and let the host reconcile.
          if (effect !== "read" && effect !== "local_write") {
            resumeUnsafeEffect = {
              toolName: replay.inFlight.name,
              callId: replay.inFlight.callId,
              effect,
            };
          }
        }
      }
    } catch (error) {
      s.journal = null;
      ctx.emit({ type: "journal.failed", message: `journal 初始化失败，降级到 checkpoint：${errorMessage(error)}` });
    }
  }
  const stallPolicy = {
    warnMs: Math.max(60_000, options.stallPolicy?.warnMs ?? 10 * 60_000),
    abortMs: Math.max(120_000, options.stallPolicy?.abortMs ?? 30 * 60_000),
  };
  let stallWarned = false;
  const stallTimer = setInterval(() => {
    const idleMs = Date.now() - s.lastActivity;
    if (!stallWarned && idleMs >= stallPolicy.warnMs) {
      stallWarned = true;
      ctx.emit({ type: "stall.warned", idleMs });
    }
    if (idleMs >= stallPolicy.abortMs && !s.stalled) {
      s.stalled = true;
      ctx.emit({ type: "stall.detected", idleMs });
      ctx.abortRun();
    }
  }, 15_000);
  stallTimer.unref?.();
  s.stallTimer = stallTimer;
  if (options.journal) await checkpoint(s, ctx, "turn", true);
  if (resumeUnsafeEffect) {
    return finish(s, ctx, "waiting_input", `上一轮 ${resumeUnsafeEffect.toolName}（${resumeUnsafeEffect.callId}）结果未知（${resumeUnsafeEffect.effect}），需要先核对工作区或外部状态再继续。`, [], "核对完成后继续");
  }
  const lostWork = options.resume ? markLostActiveWork(s.agentState) : [];
  if (lostWork.length > 0) {
    ctx.emit({
      type: "notice",
      message: `上一轮有 ${lostWork.length} 个后台工作没有确认结束，已标记为 lost；不要假设它们仍在运行，请先检查工作区或重新启动。`,
    });
  }
  if (options.resume?.promptHash && options.resume.promptHash !== ctx.systemPromptHash) {
    ctx.emit({ type: "notice", message: "系统提示或工具定义在恢复后已变化；检查点中的旧上下文可能不再适用，请谨慎继续。" });
  }
  if (options.resume?.toolsDigest && options.resume.toolsDigest !== ctx.toolsDigest) {
    ctx.emit({ type: "notice", message: "工具定义在恢复后已变化；上一轮的工具调用可能引用了已不存在的工具或参数，请谨慎继续。" });
  }
  if (ctx.hookRunner.size > 0) {
    const session = await runHooks(s, ctx, "SessionStart", { workspaceRoot: options.workspaceRoot, modelId: ctx.modelId, resumed: Boolean(options.resume) });
    if (session.blocked) return finish(s, ctx, "failed", session.reason ?? "SessionStart hook 拒绝了本次运行");
    const prompt = await runHooks(s, ctx, "UserPromptSubmit", { workspaceRoot: options.workspaceRoot, prompt: options.goal });
    if (prompt.blocked) return finish(s, ctx, "waiting_input", prompt.reason ?? "UserPromptSubmit hook 暂停了本次运行", [], prompt.reason);
  }
  if (existsSync(ctx.executingPath)) {
    ctx.emit({ type: "notice", message: "检测到上一轮工具执行未确认完成，工作区可能已有部分改动；请先核对再继续。" });
    clearExecuting(ctx);
  }
  // 初始化完成：每一轮的守卫、模型调用和工具执行都在 runTurn 里，这里只负责推进。
  while (true) {
    const outcome = await runTurn(s, ctx);
    if (!outcome.continue) return outcome.result;
  }
}

export { triggerWindowTokens, zeroUsage } from "./runtime/helpers.ts";
