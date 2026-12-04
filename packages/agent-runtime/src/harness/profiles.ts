import type { RunBudget, TaskRecord } from "@hearth/core";
import type { HarnessProfile } from "../types.ts";

// Default run ceilings. They are high enough for real work but still stop a
// looping agent; callers may widen or replace them per task.
export const CODING_RUN_BUDGET: RunBudget = {
  maxTurns: 300,
  maxToolCalls: 600,
  maxTokens: 6_000_000,
  maxDurationMs: 28_800_000
};

export const GENERAL_RUN_BUDGET: RunBudget = {
  maxTurns: 200,
  maxToolCalls: 300,
  maxTokens: 3_000_000,
  maxDurationMs: 14_400_000
};

/**
 * Benchmark runs get a hard wall-clock and token ceiling. The container image
 * and task quota are the outer boundary; these limits stop a looping agent from
 * burning an entire suite budget on one task.
 */
export const BENCH_RUN_BUDGET: RunBudget = {
  maxTurns: 60,
  maxToolCalls: 160,
  maxTokens: 240_000,
  maxDurationMs: 30 * 60_000
};

export function withBudgetDefaults(budget: RunBudget | undefined, defaults: RunBudget): RunBudget {
  return { ...defaults, ...(budget ?? {}) };
}

export function codingHarnessEnabled(): boolean {
  const value = process.env.HEARTH_CODING_HARNESS?.trim().toLowerCase();
  if (!value) return true;
  return !["0", "false", "off", "no"].includes(value);
}

export function resolveHarnessProfile(input: {
  taskKind?: TaskRecord["taskKind"];
  hasRepository?: boolean;
  codeIntent?: boolean;
  forced?: HarnessProfile;
}): HarnessProfile {
  if (input.forced) return input.forced;
  if (!codingHarnessEnabled()) return "general";
  if (input.taskKind === "workspace") return "coding";
  if (input.hasRepository) return "coding";
  if (input.codeIntent) return "coding";
  return "general";
}

export function budgetForProfile(profile: HarnessProfile, fallback: RunBudget): RunBudget {
  return profile === "coding" ? withBudgetDefaults(fallback, CODING_RUN_BUDGET) : fallback;
}
