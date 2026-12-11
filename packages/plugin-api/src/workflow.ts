import type { JsonValue, WorkflowContributionV1, WorkflowStepV1 } from "./contracts.ts";

export type WorkflowDefinitionIssueCode =
  | "WORKFLOW_DUPLICATE_STEP"
  | "WORKFLOW_UNKNOWN_DEPENDENCY"
  | "WORKFLOW_CYCLE"
  | "WORKFLOW_MISSED_RUN_UNSUPPORTED"
  | "WORKFLOW_CONCURRENCY_CONFLICT"
  | "WORKFLOW_RUN_ON_INVALID";

export interface WorkflowDefinitionIssueV1 {
  code: WorkflowDefinitionIssueCode;
  stepId: string | null;
  message: string;
}

const TRIGGER_KINDS = ["cron", "event", "webhook", "file-change", "manual"] as const;

/**
 * Validate a workflow before it is registered on a generation.
 *
 * `catch-up` is intentionally rejected: replaying every missed window can
 * stampede external effects, so a workflow may only skip or run once.
 */
export function validateWorkflowDefinition(
  workflow: Pick<WorkflowContributionV1, "id" | "steps"> & { runOn?: readonly string[] }
): WorkflowDefinitionIssueV1[] {
  const issues: WorkflowDefinitionIssueV1[] = [];
  const seen = new Set<string>();
  for (const step of workflow.steps) {
    if (seen.has(step.id)) {
      issues.push({ code: "WORKFLOW_DUPLICATE_STEP", stepId: step.id, message: `工作流 ${workflow.id} 存在重复步骤 ${step.id}` });
    }
    seen.add(step.id);
  }
  for (const step of workflow.steps) {
    for (const dependency of step.dependsOn) {
      if (!seen.has(dependency)) {
        issues.push({
          code: "WORKFLOW_UNKNOWN_DEPENDENCY",
          stepId: step.id,
          message: `步骤 ${step.id} 依赖不存在的步骤 ${dependency}`
        });
      }
    }
    if (!["skip", "run-once"].includes(step.missedRun)) {
      issues.push({
        code: "WORKFLOW_MISSED_RUN_UNSUPPORTED",
        stepId: step.id,
        message: `步骤 ${step.id} 的 missedRun=${String(step.missedRun)} 不受支持，只允许 skip 或 run-once`
      });
    }
  }
  if (hasCycle(workflow.steps)) {
    issues.push({ code: "WORKFLOW_CYCLE", stepId: null, message: `工作流 ${workflow.id} 的 dependsOn 存在循环` });
  }
  for (const [key, steps] of groupByConcurrencyKey(workflow.steps)) {
    if (steps.length < 2) continue;
    const ids = new Set(steps.map((step) => step.id));
    for (const step of steps) {
      if (!step.dependsOn.some((dependency) => ids.has(dependency))) {
        issues.push({
          code: "WORKFLOW_CONCURRENCY_CONFLICT",
          stepId: step.id,
          message: `并发键 ${key} 下的步骤 ${step.id} 必须通过 dependsOn 串成一条链`
        });
      }
    }
  }
  for (const kind of workflow.runOn ?? []) {
    if (!TRIGGER_KINDS.includes(kind as (typeof TRIGGER_KINDS)[number])) {
      issues.push({ code: "WORKFLOW_RUN_ON_INVALID", stepId: null, message: `runOn 包含未知触发器类型 ${kind}` });
    }
  }
  return issues;
}

/** Deterministic topological order; throws when the graph is cyclic. */
export function topologicalWorkflowSteps(steps: readonly WorkflowStepV1[]): WorkflowStepV1[] {
  const remaining = new Map(steps.map((step) => [step.id, step]));
  const done = new Set<string>();
  const ordered: WorkflowStepV1[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((step) => step.dependsOn.every((dependency) => done.has(dependency)));
    if (ready.length === 0) throw new Error("workflow 存在循环或缺失依赖");
    for (const step of ready) {
      ordered.push(step);
      done.add(step.id);
      remaining.delete(step.id);
    }
  }
  return ordered;
}

/** Steps sharing a concurrency key, in declaration order. */
export function groupByConcurrencyKey(steps: readonly WorkflowStepV1[]): Map<string, WorkflowStepV1[]> {
  const groups = new Map<string, WorkflowStepV1[]>();
  for (const step of steps) {
    if (!step.concurrencyKey) continue;
    const group = groups.get(step.concurrencyKey) ?? [];
    group.push(step);
    groups.set(step.concurrencyKey, group);
  }
  return groups;
}

/** Serialize async work per key without leaking the lock map. */
export class WorkflowKeyedLockV1 {
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.tails.set(key, previous.then(() => current));
    await previous.catch(() => undefined);
    try {
      return await work();
    } finally {
      release();
      if (this.tails.get(key) === current) this.tails.delete(key);
    }
  }
}

function hasCycle(steps: readonly WorkflowStepV1[]): boolean {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byId = new Map(steps.map((step) => [step.id, step]));
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    const step = byId.get(id);
    if (!step) return false;
    visiting.add(id);
    for (const dependency of step.dependsOn) {
      if (visit(dependency)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };
  return steps.some((step) => visit(step.id));
}

export function isWorkflowValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(isWorkflowValue);
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).every(isWorkflowValue);
  return false;
}
