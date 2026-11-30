import { describe, expect, it } from "vitest";
import { applyAnthropicCacheBreakpoints, applyOpenAiPromptCache, promptPrefixHash } from "./prompt-cache.ts";

describe("prompt cache", () => {
  it("produces a stable prefix hash and changes when the prefix changes", () => {
    const a = promptPrefixHash(["sys", { role: "user", content: "hi" }]);
    const b = promptPrefixHash(["sys", { role: "user", content: "hi" }]);
    const c = promptPrefixHash(["sys", { role: "user", content: "hello" }]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toHaveLength(32);
  });

  it("marks the last Anthropic message as an ephemeral cache breakpoint", () => {
    const body = {
      system: "sys",
      messages: [
        { role: "user", content: "one" },
        { role: "assistant", content: "two" },
        { role: "user", content: "three" }
      ]
    };
    const cached = applyAnthropicCacheBreakpoints(body) as typeof body;
    expect(cached.system).toBe("sys");
    expect(cached.messages[0]?.content).toBe("one");
    expect(cached.messages[2]?.content).toEqual([
      { type: "text", text: "three", cache_control: { type: "ephemeral" } }
    ]);
    expect(body.messages[2]?.content).toBe("three");
  });

  it("adds a prompt cache key only for the official OpenAI host", () => {
    const body = { model: "m" };
    expect(applyOpenAiPromptCache(body, "abc", "https://api.openai.com/v1")).toMatchObject({ prompt_cache_key: "abc" });
    expect(applyOpenAiPromptCache(body, "abc", "https://gateway.example.com/v1")).toEqual(body);
  });
});
