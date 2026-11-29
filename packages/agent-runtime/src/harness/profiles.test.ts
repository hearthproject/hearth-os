import { describe, expect, it } from "vitest";
import { BENCH_RUN_BUDGET, withBudgetDefaults } from "./profiles.ts";
import { environmentBlock } from "./environment.ts";

describe("benchmark profile", () => {
  it("carries finite turn, tool, token and duration ceilings", () => {
    expect(BENCH_RUN_BUDGET.maxTurns).toBeGreaterThan(0);
    expect(BENCH_RUN_BUDGET.maxToolCalls).toBeGreaterThan(0);
    expect(BENCH_RUN_BUDGET.maxTokens).toBeGreaterThan(0);
    expect(BENCH_RUN_BUDGET.maxDurationMs).toBeGreaterThan(0);
  });

  it("merges caller overrides without dropping benchmark defaults", () => {
    const budget = withBudgetDefaults({ maxTurns: 4 }, BENCH_RUN_BUDGET);
    expect(budget.maxTurns).toBe(4);
    expect(budget.maxTokens).toBe(BENCH_RUN_BUDGET.maxTokens);
  });

  it("describes a Linux bash container instead of the host shell", () => {
    const block = environmentBlock({
      cwd: "/workspace",
      outDir: "/workspace/.hearth/run",
      profile: "coding",
      mode: "build",
      benchmark: true
    });
    expect(block).toContain("platform: linux");
    expect(block).toContain("shell: bash");
    expect(block).toContain("container: docker");
    expect(block).not.toContain("git_head:");
  });
});
