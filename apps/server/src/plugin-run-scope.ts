import type { TaskRecord } from "@hearth/core";
import type { AgentTool } from "@hearth/agent-runtime";
import type { SubagentTaskManager } from "./subagent-manager.ts";

/**
 * Delegation data prepared by the scheduler for one run.
 *
 * The scheduler owns manager construction (events, authorization, budget,
 * worktrees); the subagents plugin decides which tools are exposed.
 */
export interface PluginSubagentRunScopeV1 {
  manager: SubagentTaskManager;
  lifecycleTools(): AgentTool[];
  delegationTool(): AgentTool | null;
}

/**
 * Host data that only exists while one run is executing.
 *
 * Generation-pinned tool contributions are created once per generation, but
 * many first-party tools need the current task, goal, context pack or MCP
 * selection. The scheduler registers that data for the duration of the run and
 * the tool wrappers resolve it through the tool call context's run id.
 */
export interface PluginRunScopeV1 {
  runId: string;
  taskId: string;
  generationId: string | null;
  task: TaskRecord;
  outDir: string;
  goalId: string | null;
  contextPackId: string | null;
  mcpServerIds: string[];
  allowWebResearch: boolean;
  /** Per-run delegation manager, registered after the scheduler builds it. */
  subagents: PluginSubagentRunScopeV1 | null;
  registeredAt: number;
}

export interface PluginRunScopeInputV1 {
  runId: string;
  taskId: string;
  generationId: string | null;
  task: TaskRecord;
  outDir: string;
  goalId?: string | null;
  contextPackId?: string | null;
  mcpServerIds?: string[];
  allowWebResearch?: boolean;
}

const MAX_SCOPES = 256;
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

const scopes = new Map<string, PluginRunScopeV1>();
const latestByTask = new Map<string, string>();

function sweep(now: number): void {
  for (const [runId, scope] of scopes) {
    if (now - scope.registeredAt > MAX_AGE_MS) {
      scopes.delete(runId);
      if (latestByTask.get(scope.taskId) === runId) latestByTask.delete(scope.taskId);
    }
  }
  if (scopes.size <= MAX_SCOPES) return;
  const ordered = [...scopes.values()].sort((left, right) => left.registeredAt - right.registeredAt);
  for (const scope of ordered.slice(0, scopes.size - MAX_SCOPES)) {
    scopes.delete(scope.runId);
    if (latestByTask.get(scope.taskId) === scope.runId) latestByTask.delete(scope.taskId);
  }
}

/** Register the run-scoped host data; the returned disposer releases it. */
export function registerPluginRunScope(input: PluginRunScopeInputV1): () => void {
  const now = Date.now();
  sweep(now);
  const scope: PluginRunScopeV1 = {
    runId: input.runId,
    taskId: input.taskId,
    generationId: input.generationId,
    task: input.task,
    outDir: input.outDir,
    goalId: input.goalId ?? null,
    contextPackId: input.contextPackId ?? null,
    mcpServerIds: [...(input.mcpServerIds ?? [])],
    allowWebResearch: input.allowWebResearch === true,
    subagents: null,
    registeredAt: now
  };
  scopes.set(scope.runId, scope);
  latestByTask.set(scope.taskId, scope.runId);
  return () => releasePluginRunScope(scope.runId);
}

/** Attach the run's delegation scope so job and subagent tools can use it. */
export function setPluginRunScopeSubagents(runId: string, subagents: PluginSubagentRunScopeV1 | null): void {
  const scope = scopes.get(runId);
  if (scope) scope.subagents = subagents;
}

export function releasePluginRunScope(runId: string | null | undefined): void {
  if (!runId) return;
  const scope = scopes.get(runId);
  if (!scope) return;
  scopes.delete(runId);
  if (latestByTask.get(scope.taskId) === runId) latestByTask.delete(scope.taskId);
}

/** Release every scope of one task; the scheduler calls this when a run ends. */
export function releasePluginRunScopesForTask(taskId: string): void {
  for (const [runId, scope] of scopes) {
    if (scope.taskId === taskId) releasePluginRunScope(runId);
  }
  latestByTask.delete(taskId);
}

/**
 * Resolve the scope for a tool call.
 *
 * Falls back to the latest run of the task so kernel and workflow invocations
 * that only carry a task id still see the same host data.
 */
export function pluginRunScopeFor(input: {
  runId?: string | null;
  taskId?: string | null;
}): PluginRunScopeV1 | null {
  if (input.runId) {
    const direct = scopes.get(input.runId);
    if (direct) return direct;
  }
  if (!input.taskId) return null;
  const runId = latestByTask.get(input.taskId);
  return runId ? scopes.get(runId) ?? null : null;
}

/** Test-only view of the registry size. */
export function pluginRunScopeCount(): number {
  return scopes.size;
}
