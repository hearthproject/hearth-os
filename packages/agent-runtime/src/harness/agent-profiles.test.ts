import { describe, expect, it } from "vitest";
import { AGENT_PROFILES } from "./agent-profiles.ts";
import { CODING_RUN_BUDGET, GENERAL_RUN_BUDGET } from "./profiles.ts";

describe("run budgets", () => {
  it("gives every agent profile a concrete ceiling", () => {
    for (const profile of Object.values(AGENT_PROFILES)) {
      expect(profile.budget.maxTurns).toBeGreaterThan(0);
      expect(profile.budget.maxToolCalls).toBeGreaterThan(0);
      expect(profile.budget.maxTokens).toBeGreaterThan(0);
      expect(profile.budget.maxDurationMs).toBeGreaterThan(0);
    }
  });

  it("keeps the general and coding defaults bounded", () => {
    expect(GENERAL_RUN_BUDGET).toMatchObject({
      maxTurns: 200,
      maxToolCalls: 300,
      maxTokens: 3_000_000,
      maxDurationMs: 14_400_000
    });
    expect(CODING_RUN_BUDGET.maxTurns).toBeGreaterThan(GENERAL_RUN_BUDGET.maxTurns!);
    expect(CODING_RUN_BUDGET.maxToolCalls).toBeGreaterThan(GENERAL_RUN_BUDGET.maxToolCalls!);
  });
});
