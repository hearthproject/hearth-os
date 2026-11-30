import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RunUsage } from "@hearth/core";
import { compactAgentMessages, compactAgentMessagesWithSummary, estimateMessageTokens, microcompactMessages } from "../compaction.ts";
import { createAgentState, progressSummary } from "../harness/file-state.ts";
import { serializeAgentState } from "../harness/checkpoint-state.ts";
import { markLostActiveWork } from "../harness/active-work.ts";
import { runningActiveWork } from "../harness/active-work.ts";
import { goalContinuationPrompt, readGoalByRoot } from "../harness/goal.ts";
import { storeOversizedToolResult } from "../harness/tool-output-store.ts";
import { ToolCatalog, TOOL_CALL_NAME, TOOL_SEARCH_NAME, toolCallDefinition, toolSearchDefinition } from "../harness/tool-catalog.ts";
import { formatToolArgumentIssues, validateToolArguments } from "../harness/tool-schema.ts";
import { coerceToolArguments } from "../tool-arguments.ts";
import { effectFromMetadata } from "../tool-metadata.ts";
import { HookRunner, type HookEvent, type HookRunResult } from "../harness/hooks.ts";
import { planModeAllowsCommand, planModeAllowsTool } from "../harness/plan.ts";
import { buildPlan, renderPlanContext, setPlan } from "../harness/plan-state.ts";
import { buildPostCompactContext } from "../harness/post-compact.ts";
import { todoReminder } from "../harness/todo.ts";
import { normalizeModelFailure, normalizeToolFailure, type AgentFailure } from "../errors.ts";
import { resolveRetryPolicy, retryDelayFor, retryWindowExceeded, shouldRetryFailure } from "../retry-policy.ts";
import { RunJournal, replayJournalEvents, replayJournalMessages } from "../journal.ts";
import { digestBeforeEffect, hashJson, resultDigest as digestToolResult } from "../operations/digest.ts";
import { ToolExecutionHandle, type ToolExecutionOutcome } from "../operations/execution.ts";
import { operationIdFor } from "../operations/types.ts";
import type { OperationResourceRef } from "../operations/types.ts";
import type {
  AgentCheckpoint,
  AgentUsage,
  AgentMessage,
  AgentRunResult,
  AgentRunStatus,
  AgentRuntimeOptions,
  AgentTool,
  AgentToolCall,
  AgentToolContext,
  AgentToolDefinition,
  AgentToolEffect,
  AgentToolResult,
  RuntimeEvent
} from "../types.ts";


export function cloneMessages(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    if (message.role === "assistant") {
      return { role: "assistant", content: message.content, toolCalls: message.toolCalls.map((call) => ({ ...call })) };
    }
    return { ...message };
  });
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function compactErrorLine(text: string, max = 240): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

export async function withAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      reject(new Error("任务已取消"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export async function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    setTimeout(() => signal.removeEventListener("abort", onAbort), ms + 10).unref?.();
  });
}

export class CheckpointPersistenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckpointPersistenceError";
  }
}

export function addUsage(target: RunUsage, value: AgentUsage): void {
  target.inputTokens += (Number.isFinite(value.inputTokens) ? Math.max(0, value.inputTokens ?? 0) : 0);
  target.cachedInputTokens += (Number.isFinite(value.cachedInputTokens) ? Math.max(0, value.cachedInputTokens ?? 0) : 0);
  target.cacheWriteInputTokens += (Number.isFinite(value.cacheWriteInputTokens) ? Math.max(0, value.cacheWriteInputTokens ?? 0) : 0);
  target.outputTokens += (Number.isFinite(value.outputTokens) ? Math.max(0, value.outputTokens ?? 0) : 0);
  target.reasoningOutputTokens += (Number.isFinite(value.reasoningOutputTokens) ? Math.max(0, value.reasoningOutputTokens ?? 0) : 0);
}

export const COMPACT_BUFFER_TOKENS = 16_000;

// Maps a proactive compaction trigger onto the window that shouldCompactContext
// measures against, so compaction starts at triggerTokens instead of the full window.
export function triggerWindowTokens(windowTokens: number, triggerTokens: number | undefined, reserveTokens: number, maxOutputTokens: number | undefined): number {
  if (!triggerTokens || triggerTokens <= 0) return windowTokens;
  return Math.min(windowTokens, triggerTokens + Math.max(reserveTokens, maxOutputTokens ?? 0) + COMPACT_BUFFER_TOKENS);
}

export function operationResources(call: AgentToolCall, result: AgentToolResult): OperationResourceRef[] {
  const meta = result.metadata;
  if (!meta) return [];
  const resources: OperationResourceRef[] = [];
  // Only long-lived shell sessions own an OS process. A foreground command that
  // already exited needs no cleanup confirmation.
  const stillRunning = meta.exitCode === undefined || meta.exitCode === null;
  if (call.name === "shell" && meta.sessionId && (meta.background === true || stillRunning)) {
    resources.push({
      kind: "process",
      id: meta.sessionId,
      meta: { tool: "shell", background: meta.background === true }
    });
  }
  if (meta.agentId && meta.agentStatus === "running") {
    resources.push({ kind: "subagent", id: meta.agentId });
  }
  return resources;
}

export const READ_ONLY_TOOL_NAMES = new Set([
  "read_file", "list_files", "search_text", "glob", "grep", "read_document", "render_pdf_page", "fetch_url", "capture_screen", "stat_file", "read_tool_output"
]);

export const LOCAL_WRITE_TOOL_NAMES = new Set([
  "write_file", "write_spreadsheet", "write_document", "edit_file", "apply_patch", "delete_file", "remove_file", "delete_path"
]);

export const TERMINAL_JOB_STATUSES = new Set(["settled", "completed", "finished", "failed", "stopped", "cancelled", "lost"]);

export const TOOL_TIMEOUT_DEFAULTS: Record<string, number> = {
  shell: 300_000,
  shell_wait: 300_000,
  run_tests: 1_200_000,
  diagnostics: 900_000,
  workflow: 120_000,
  fetch_url: 60_000,
  capture_screen: 60_000,
  read_file: 30_000,
  read_document: 60_000,
  render_pdf_page: 60_000,
  read_tool_output: 30_000,
  list_files: 30_000,
  search_text: 30_000,
  glob: 30_000,
  grep: 30_000,
  write_file: 60_000,
  write_spreadsheet: 60_000,
  write_document: 60_000,
  edit_file: 60_000,
  apply_patch: 60_000,
  shell_output: 15_000,
  shell_kill: 15_000,
  ask_user: 0,
  finish_task: 0,
};

export function toolTimeoutFor(toolName: string, fallback: number): number {
  return TOOL_TIMEOUT_DEFAULTS[toolName] ?? fallback;
}

export const DEFAULT_TOOL_RETRY_POLICY: {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitter: number;
  retryableCodes: string[];
} = {
  maxRetries: 1,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
  jitter: 0.25,
  retryableCodes: ["TOOL_TIMEOUT", "TOOL_ORPHANED"]
};

export interface DurableToolOutcome extends ToolExecutionOutcome {
  retries: number;
  totalDurationMs: number;
}

/**
 * Durable execution and retries are deliberately mutually exclusive: once an
 * operation has been dispatched to the ledger, replaying it could duplicate a
 * side effect. Ledger-less callers keep the transient tool retry policy.
 */
export async function executeToolWithDurableHandle(
  tool: AgentTool,
  call: AgentToolCall,
  context: AgentToolContext,
  fallbackTimeoutMs: number,
  parentSignal: AbortSignal,
  policy: typeof DEFAULT_TOOL_RETRY_POLICY,
  allowRetry: boolean
): Promise<DurableToolOutcome> {
  const startedAt = Date.now();
  let retries = 0;
  while (true) {
    const handle = ToolExecutionHandle.start(tool, call, context, toolTimeoutFor(call.name, fallbackTimeoutMs), parentSignal);
    const outcome = await handle.wait();
    const totalDurationMs = Date.now() - startedAt;
    const canRetry = allowRetry
      && !parentSignal.aborted
      && retries < policy.maxRetries
      && outcome.status !== "completed";
    if (!canRetry) return { ...outcome, retries, totalDurationMs };
    const failure = normalizeToolFailure(outcome.error, "TOOL_EXEC_FAILED");
    if (!policy.retryableCodes.includes(failure.code) || !failure.retryable) {
      return { ...outcome, retries, totalDurationMs };
    }
    const delay = policy.baseDelayMs * 2 ** retries;
    const jittered = delay + delay * policy.jitter * (Math.random() * 2 - 1);
    const waitMs = Math.max(0, Math.min(policy.maxDelayMs, jittered));
    if (waitMs > 0) await abortableSleep(waitMs, parentSignal);
    if (parentSignal.aborted) return { ...outcome, retries, totalDurationMs: Date.now() - startedAt };
    retries += 1;
  }
}

export function operationStopResult(
  operationId: string,
  call: AgentToolCall,
  phase: "dispatched" | "settled" | "unknown"
): AgentToolResult {
  const reason = phase === "dispatched"
    ? "上一进程已经派发但未结算，结果可能已经发生"
    : `持久操作已经进入 ${phase} 状态`;
  return {
    content: `工具 ${call.name} 的持久操作 ${operationId} 不能在本进程自动重试：${reason}。请先核对工作区或外部状态，确认后再决定下一步。`,
    isError: true,
    error: { code: "INTERNAL", retryable: false },
    metadata: {
      operationId,
      operationPhase: phase,
      operationUnsettled: phase !== "settled"
    }
  };
}

export function operationFailureResult(
  operationId: string,
  call: AgentToolCall,
  error: unknown
): AgentToolResult {
  return {
    content: `工具 ${call.name} 的持久操作准备失败，已阻止执行：${errorMessage(error)}`,
    isError: true,
    error: { code: "INTERNAL", retryable: false },
    metadata: {
      operationId,
      operationPhase: "unknown",
      operationUnsettled: true
    }
  };
}

export function attachOperationMetadata(
  result: AgentToolResult,
  operationId: string,
  phase: "settled" | "unknown",
  unsettled = false
): AgentToolResult {
  return {
    ...result,
    metadata: {
      ...result.metadata,
      operationId,
      operationPhase: phase,
      ...(unsettled || phase === "unknown" ? { operationUnsettled: true } : {})
    }
  };
}

export function missingExternalWriteReceipt(effect: AgentToolEffect, result: AgentToolResult): boolean {
  return effect === "external_write"
    && result.isError !== true
    && (result.metadata?.receipt == null || result.metadata.receipt === "");
}

export function parkExternalWrite(result: AgentToolResult): AgentToolResult {
  return {
    ...result,
    content: `${result.content}\n\n[外部写操作没有返回回执，结果按未知处理。本 run 将停止；请先核对外部系统状态，确认后再继续。]`,
    isError: true,
    error: { code: "INTERNAL", retryable: false },
    metadata: {
      ...result.metadata,
      operationUnsettled: true,
      requiresReconciliation: true
    }
  };
}

export function toolSignature(call: AgentToolCall): string {
  return `${call.name}:${stableJson(call.arguments)}`;
}

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}

export function isTruncatedFinishReason(reason: string | null): boolean {
  if (!reason) return false;
  const value = reason.toLowerCase();
  return value === "length"
    || value === "max_tokens"
    || value === "max_output_tokens"
    || value === "incomplete"
    || value === "max_tokens_reached";
}

export function isContextOverflow(error: unknown): boolean {
  const record = error && typeof error === "object" ? error as Record<string, unknown> : {};
  const status = typeof record.status === "number" ? record.status : null;
  const message = errorMessage(error);
  return status === 413
    || /(context[_ ]length|context window|maximum context|too many tokens|prompt is too long|input is too long|token limit)/i.test(message);
}


export function effectForTool(tool: AgentTool | undefined, call: AgentToolCall): AgentToolEffect {
  if (!tool) return "unknown";
  try {
    const declared = tool.definition.effectForArgs?.(call.arguments) ?? tool.definition.effect;
    if (declared) return declared;
  } catch {
    return "unknown";
  }
  if (READ_ONLY_TOOL_NAMES.has(call.name)) return "read";
  if (LOCAL_WRITE_TOOL_NAMES.has(call.name)) return "local_write";
  return effectFromMetadata(call.name);
}

export function isConcurrencySafe(tool: AgentTool | undefined, call: AgentToolCall): boolean {
  if (!tool) return false;
  try {
    if (tool.definition.isConcurrencySafe) return tool.definition.isConcurrencySafe(call.arguments) === true;
  } catch {
    return false;
  }
  return tool.definition.executionMode === "parallel" && effectForTool(tool, call) === "read";
}

export function partitionToolCalls(calls: AgentToolCall[], maxParallelTools: number | undefined, resolve: (name: string) => AgentTool | undefined): AgentToolCall[][] {
  const chunks: AgentToolCall[][] = [];
  const parallelLimit = Math.max(1, maxParallelTools ?? 1);
  let parallelChunk: AgentToolCall[] = [];
  for (const call of calls) {
    if (isConcurrencySafe(resolve(call.name), call)) {
      parallelChunk.push(call);
      if (parallelChunk.length >= parallelLimit) {
        chunks.push(parallelChunk);
        parallelChunk = [];
      }
      continue;
    }
    if (parallelChunk.length > 0) {
      chunks.push(parallelChunk);
      parallelChunk = [];
    }
    chunks.push([call]);
  }
  if (parallelChunk.length > 0) chunks.push(parallelChunk);
  return chunks;
}

export function zeroUsage(): RunUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0
  };
}
