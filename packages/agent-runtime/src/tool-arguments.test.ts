import { describe, expect, it } from "vitest";
import { coerceToolArguments, parseToolArguments, repairToolArgumentsJson } from "./tool-arguments.ts";

const schema = {
  type: "object",
  properties: {
    timeout: { type: "number" },
    retries: { type: "integer" },
    dry_run: { type: "boolean" },
    nested: { type: "object", properties: { count: { type: "integer" } } },
    tags: { type: "array", items: { type: "string" } },
    mode: { type: "string", enum: ["fast", "safe"] }
  }
};

describe("tool arguments", () => {
  it("coerces strings and nested values against the schema", () => {
    const result = coerceToolArguments(schema, {
      timeout: "30",
      retries: "3",
      dry_run: "true",
      nested: { count: "5" },
      tags: ["a", 3],
      mode: "FAST"
    });
    expect(result.changed).toBe(true);
    expect(result.value).toEqual({
      timeout: 30,
      retries: 3,
      dry_run: true,
      nested: { count: 5 },
      tags: ["a", "3"],
      mode: "fast"
    });
    expect(result.issues).toEqual([]);
  });

  it("rejects a non-integer string for an integer field", () => {
    const result = coerceToolArguments(schema, { retries: "2.5" });
    expect(result.changed).toBe(false);
    expect(result.issues[0]).toContain("integer");
  });

  it("repairs fences, trailing commas, single quotes and unquoted keys", () => {
    const fenced = '```json\n{"command": "ls -la",\n}\n```';
    expect(repairToolArgumentsJson(fenced)).toBe('{"command": "ls -la"}');
    const single = "{'command': 'ls -la'}";
    expect(JSON.parse(repairToolArgumentsJson(single))).toEqual({ command: "ls -la" });
    const unquoted = "{path: \"a.txt\", line: 3}";
    expect(JSON.parse(repairToolArgumentsJson(unquoted))).toEqual({ path: "a.txt", line: 3 });
  });

  it("parses and reports whether a repair was needed", () => {
    const raw = '```json\n{"timeout": "30",}\n```';
    const parsed = parseToolArguments(raw, schema);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toEqual({ timeout: 30 });
      expect(parsed.repaired).toBe(true);
    }
  });

  it("returns a structured failure for real garbage", () => {
    expect(parseToolArguments("{not json at all", schema).ok).toBe(false);
    expect(parseToolArguments("[1,2,3]", schema).ok).toBe(false);
  });
});
