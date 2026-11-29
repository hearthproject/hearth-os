import type { RunBudget, RunUsage } from "@hearth/core";

export type BudgetDimension = "tokens" | "duration" | "usd";

export interface BudgetOverrun {
  dimension: BudgetDimension;
  used: number;
  limit: number;
}

export interface DelegationBudgetReceipt {
  budget: RunBudget;
  usage: RunUsage;
  durationMs: number;
  costUsd: number | null;
  overruns: BudgetOverrun[];
  partial: boolean;
  /** True when a USD cap exists but no price is available, so the cap cannot be enforced. */
  unpriced: boolean;
}

export function evaluateDelegationBudget(input: {
  budget: RunBudget;
  usage: RunUsage;
  durationMs: number;
  costUsd?: number | null | undefined;
}): DelegationBudgetReceipt {
  const { budget, usage, durationMs } = input;
  const costUsd = input.costUsd ?? null;
  const overruns: BudgetOverrun[] = [];
  const totalTokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  if (budget.maxTokens !== undefined && totalTokens > budget.maxTokens) {
    overruns.push({ dimension: "tokens", used: totalTokens, limit: budget.maxTokens });
  }
  if (budget.maxDurationMs !== undefined && durationMs > budget.maxDurationMs) {
    overruns.push({ dimension: "duration", used: durationMs, limit: budget.maxDurationMs });
  }
  if (budget.maxUsd !== undefined && costUsd !== null && costUsd > budget.maxUsd) {
    overruns.push({ dimension: "usd", used: costUsd, limit: budget.maxUsd });
  }
  return {
    budget,
    usage,
    durationMs,
    costUsd,
    overruns,
    partial: overruns.length > 0,
    unpriced: budget.maxUsd !== undefined && costUsd === null
  };
}
