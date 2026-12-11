import { describe, expect, it } from "vitest";
import { buildGenerationCapabilitySnapshot, buildStaticCapabilitySnapshot, compareShadow, shadowPolicy } from "./plugin-shadow.ts";

describe("plugin shadow comparator", () => {
  it("defaults to quiet and only escalates on an explicit strict policy", () => {
    expect(shadowPolicy({})).toBe("quiet");
    expect(shadowPolicy({ HEARTH_PLUGIN_SHADOW_POLICY: "strict" })).toBe("strict");
    expect(shadowPolicy({ HEARTH_PLUGIN_SHADOW_POLICY: "wat" })).toBe("quiet");
  });

  it("flags a capability that exists statically but is missing from the generation", () => {
    const staticSnapshot = buildStaticCapabilitySnapshot(new Date("2026-01-01T00:00:00.000Z"));
    const generation = buildGenerationCapabilitySnapshot({
      generationId: "gen_1",
      tools: staticSnapshot.entries.tools.filter((name) => name !== "read_file"),
      executors: staticSnapshot.entries.executors,
      prompts: staticSnapshot.entries.prompts
    });
    const comparison = compareShadow({ generation, policy: "strict" });
    expect(comparison.ok).toBe(false);
    expect(comparison.diff.missingFromGeneration.tools).toEqual(["read_file"]);
    expect(comparison.diff.missingFromGeneration.executors).toEqual([]);
  });

  it("reports equality when the generation covers the static assembly", () => {
    const staticSnapshot = buildStaticCapabilitySnapshot();
    const generation = buildGenerationCapabilitySnapshot({
      generationId: "gen_2",
      tools: staticSnapshot.entries.tools,
      executors: staticSnapshot.entries.executors,
      prompts: staticSnapshot.entries.prompts
    });
    const comparison = compareShadow({ generation, policy: "strict" });
    expect(comparison.ok).toBe(true);
    expect(comparison.diff.equal).toBe(true);
  });

  it("keeps extra generation capabilities visible without failing strict mode", () => {
    const staticSnapshot = buildStaticCapabilitySnapshot();
    const generation = buildGenerationCapabilitySnapshot({
      generationId: "gen_3",
      tools: [...staticSnapshot.entries.tools, "plugin_only_tool"],
      executors: staticSnapshot.entries.executors,
      prompts: staticSnapshot.entries.prompts
    });
    const comparison = compareShadow({ generation, policy: "strict" });
    expect(comparison.ok).toBe(true);
    expect(comparison.diff.extraInGeneration.tools).toEqual(["plugin_only_tool"]);
  });
});
