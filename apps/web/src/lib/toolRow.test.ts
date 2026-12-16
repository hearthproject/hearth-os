import { describe, expect, it } from "vitest";
import { categorizeTool, clipOneLine, summarizeTool, toolArgsLine } from "./toolRow.ts";

describe("categorizeTool", () => {
  it("recognises the executor dialects", () => {
    expect(categorizeTool("Grep")).toBe("search");
    expect(categorizeTool("search_text")).toBe("search");
    expect(categorizeTool("read_file")).toBe("read");
    expect(categorizeTool("Read")).toBe("read");
    expect(categorizeTool("write_document")).toBe("write");
    expect(categorizeTool("apply_patch")).toBe("edit");
    expect(categorizeTool("shell")).toBe("command");
    expect(categorizeTool("Bash")).toBe("command");
    expect(categorizeTool("WebFetch")).toBe("web");
    expect(categorizeTool("browser_screenshot")).toBe("browser");
    expect(categorizeTool(undefined)).toBe("other");
  });
});

describe("summarizeTool", () => {
  it("turns a DSH grep call into verb + pattern + path", () => {
    const summary = summarizeTool({
      name: "Grep",
      args: '{"output_mode":"content","pattern":"sl-color-accent","path":"D:\\\\notes\\\\site"}'
    });
    expect(summary).toEqual({
      category: "search",
      verb: "已查找文件内容",
      target: "sl-color-accent",
      targetKind: "query",
      path: "D:\\notes\\site"
    });
  });

  it("keeps a shell command as the target", () => {
    const summary = summarizeTool({ name: "shell", args: '{"command":"npm run build"}' });
    expect(summary.verb).toBe("已执行命令");
    expect(summary.target).toBe("npm run build");
    expect(summary.targetKind).toBe("command");
  });

  it("falls back to the file field for writes", () => {
    const summary = summarizeTool({ name: "write_file", file: "result.md", args: '{"content":"# 结果"}' });
    expect(summary.verb).toBe("已写入文件");
    expect(summary.target).toBe("result.md");
  });

  it("survives truncated JSON arguments", () => {
    const summary = summarizeTool({ name: "Grep", args: '{"pattern":"abc","path":"D:\\\\very-long-di' });
    expect(summary.verb).toBe("已查找文件内容");
    expect(summary.target).toBeUndefined();
  });

  it("names unknown MCP tools instead of hiding them", () => {
    const summary = summarizeTool({ name: "github/create_issue", args: "{}" });
    expect(summary.verb).toBe("已调用 github/create_issue");
    expect(summary.target).toBeUndefined();
  });

  it("uses a plain path argument as the target", () => {
    const summary = summarizeTool({ name: "read_file", args: '{"path":"apps/web/src/App.tsx"}' });
    expect(summary.verb).toBe("已读取文件");
    expect(summary.target).toBe("apps/web/src/App.tsx");
    expect(summary.targetKind).toBe("path");
  });
});

describe("toolArgsLine", () => {
  it("renders one line with the tool name and raw arguments", () => {
    expect(toolArgsLine({ name: "Grep", args: '{"pattern":"a|b"}' })).toBe('Grep {"pattern":"a|b"}');
    expect(toolArgsLine({ name: "shell" })).toBe("shell");
    expect(toolArgsLine({})).toBeNull();
  });

  it("clips the arguments to a single readable line", () => {
    const line = toolArgsLine({ name: "shell", command: `npm test ${"x".repeat(700)}` });
    expect(line?.startsWith("shell npm test")).toBe(true);
    expect(line?.endsWith("…")).toBe(true);
  });
});

describe("clipOneLine", () => {
  it("collapses whitespace before clipping", () => {
    expect(clipOneLine("a\n b\tc", 10)).toBe("a b c");
    expect(clipOneLine("abcdef", 3)).toBe("abc…");
  });
});
