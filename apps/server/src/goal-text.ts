import type { GoalContract } from "@hearth/core";

export function sanitizeBudget(budget: {
  maxTurns?: number | undefined;
  maxToolCalls?: number | undefined;
  maxTokens?: number | undefined;
  maxDurationMs?: number | undefined;
  maxHumanMinutes?: number | undefined;
}): GoalContract["budget"] {
  const result: GoalContract["budget"] = {};
  const apply = (key: "maxTurns" | "maxToolCalls" | "maxTokens" | "maxDurationMs" | "maxHumanMinutes", value: number | undefined): void => {
    if (value !== undefined && Number.isFinite(value) && value >= 0) {
      result[key] = Math.trunc(value);
    }
  };
  apply("maxTurns", budget.maxTurns);
  apply("maxToolCalls", budget.maxToolCalls);
  apply("maxTokens", budget.maxTokens);
  apply("maxDurationMs", budget.maxDurationMs);
  apply("maxHumanMinutes", budget.maxHumanMinutes);
  return result;
}

export function titleFromObjective(objective: string): string {
  const firstLine = objective.split("\n")[0]?.trim() ?? "";
  return (firstLine.length > 24 ? `${firstLine.slice(0, 24)}…` : firstLine) || "持久目标";
}

export function normalizeNote(value: string | undefined, fallback: string): string {
  return clipText(value?.trim() || fallback, 1200);
}

export function clipText(value: string, max: number): string {
  const text = value.replace(/\r\n/g, "\n").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}
