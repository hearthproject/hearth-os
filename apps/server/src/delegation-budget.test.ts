import { describe, expect, it } from "vitest";
import { evaluateDelegationBudget } from "./delegation-budget.ts";

const usage = {
  inputTokens: 800,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 400,
  reasoningOutputTokens: 0
};

describe("delegation budget", () => {
  it("marks a token overrun as partial", () => {
    const receipt = evaluateDelegationBudget({
      budget: { maxTokens: 1000 },
      usage,
      durationMs: 1000
    });
    expect(receipt.partial).toBe(true);
    expect(receipt.overruns).toEqual([{ dimension: "tokens", used: 1200, limit: 1000 }]);
  });

  it("marks duration and USD overruns", () => {
    const receipt = evaluateDelegationBudget({
      budget: { maxDurationMs: 500, maxUsd: 0.1 },
      usage,
      durationMs: 900,
      costUsd: 0.12
    });
    expect(receipt.overruns.map((item) => item.dimension)).toEqual(["duration", "usd"]);
  });

  it("reports an unpriced USD cap instead of silently passing it", () => {
    const receipt = evaluateDelegationBudget({
      budget: { maxUsd: 1 },
      usage,
      durationMs: 10,
      costUsd: null
    });
    expect(receipt.partial).toBe(false);
    expect(receipt.unpriced).toBe(true);
  });
});
