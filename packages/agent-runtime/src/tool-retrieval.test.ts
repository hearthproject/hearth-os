import { describe, expect, it } from "vitest";
import { retrieveTools, selectToolNames } from "./tool-retrieval.ts";

const tools = [
  { name: "read_file", description: "Read a file from the workspace", tags: ["file", "read"] },
  { name: "write_file", description: "Write a file in the workspace", tags: ["file", "write"] },
  { name: "shell", description: "Run a shell command", tags: ["command", "process"] },
  { name: "capture_screen", description: "Capture the primary screen as an image", tags: ["screen", "image"] }
];

describe("tool retrieval", () => {
  it("ranks the exact tool for a direct request", () => {
    const hits = retrieveTools("capture a screenshot of the screen", tools);
    expect(hits[0]?.name).toBe("capture_screen");
    expect(["lexical", "verb", "hybrid", "vector"]).toContain(hits[0]?.reason);
  });

  it("prefers an exact tool name mention", () => {
    const hits = retrieveTools("use read_file on config.json", tools);
    expect(hits[0]?.name).toBe("read_file");
    expect(hits[0]?.reason).toBe("exact_name");
  });

  it("respects the limit and threshold", () => {
    expect(retrieveTools("file", tools, { limit: 1 })).toHaveLength(1);
    expect(retrieveTools("quantum chromodynamics", tools)).toEqual([]);
  });

  it("fuses a supplied embedding", () => {
    const embedding = [1, 0, 0];
    const hits = retrieveTools("unrelated words", [
      { name: "alpha", description: "nothing", embedding: [1, 0, 0] },
      { name: "beta", description: "nothing", embedding: [0, 1, 0] }
    ], { queryEmbedding: embedding, threshold: 0 });
    expect(hits[0]?.name).toBe("alpha");
    expect(hits[0]?.reason).toBe("vector");
  });

  it("keeps always-on tools and dedupes", () => {
    expect(selectToolNames(["read_file"], [{ name: "read_file", score: 1, reason: "lexical" }, { name: "shell", score: 1, reason: "verb" }]))
      .toEqual(["read_file", "shell"]);
  });
});
