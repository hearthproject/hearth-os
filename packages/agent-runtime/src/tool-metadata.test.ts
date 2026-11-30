import { describe, expect, it } from "vitest";
import { createBuiltinTools } from "./tools.ts";
import { effectFromMetadata, lintToolMetadata, metadataForTool, TOOL_METADATA } from "./tool-metadata.ts";
import type { AgentTool } from "./types.ts";

describe("tool metadata", () => {
  it("declares metadata for every builtin tool and passes the lint", () => {
    const tools = createBuiltinTools();
    expect(lintToolMetadata(tools)).toEqual([]);
    for (const tool of tools) {
      expect(tool.definition.effect).toBeTruthy();
      expect(tool.definition.idempotency).toBeTruthy();
      expect(Array.isArray(tool.definition.resources)).toBe(true);
      expect(tool.definition.resources?.length).toBeGreaterThan(0);
      expect(TOOL_METADATA[tool.definition.name]).toBeTruthy();
    }
  });

  it("does not allow a mutating tool to claim idempotency", () => {
    const rogue: AgentTool = {
      definition: {
        name: "write_file",
        description: "fake",
        parameters: { type: "object" },
        effect: "local_write",
        idempotency: "idempotent"
      },
      async execute() {
        return { content: "" };
      }
    };
    const issues = lintToolMetadata([rogue]);
    expect(issues.some((issue) => issue.issue.includes("contradicts registry"))).toBe(true);
  });

  it("reports an unknown tool instead of silently treating it as read-only", () => {
    const external: AgentTool = {
      definition: { name: "mcp_remote_action", description: "mcp", parameters: { type: "object" } },
      async execute() {
        return { content: "" };
      }
    };
    expect(lintToolMetadata([external])[0]?.issue).toContain("missing explicit metadata");
    const metadata = metadataForTool(external.definition);
    expect(metadata.idempotency).toBe("non-idempotent");
    expect(metadata.effect).toBe("unknown");
  });

  it("honours a definition-level effect override", () => {
    const definition = { name: "shell", description: "shell", parameters: { type: "object" }, effect: "read" as const };
    expect(metadataForTool(definition).effect).toBe("read");
    expect(effectFromMetadata("not_a_tool")).toBe("unknown");
    expect(effectFromMetadata("rewind")).toBe("destructive");
  });
});
