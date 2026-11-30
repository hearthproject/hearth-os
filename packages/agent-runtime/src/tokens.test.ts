import { describe, expect, it } from "vitest";
import {
  anchorTokenEstimate,
  createTokenAnchor,
  estimateAgentMessageTokens,
  estimateTextTokens,
  tokenAnchorNeedsRefresh
} from "./tokens.ts";
import type { AgentMessage } from "./types.ts";

describe("token estimates", () => {
  it("keeps the old ASCII ratio and counts CJK as one token per character", () => {
    expect(estimateTextTokens("hello world").tokens).toBe(3);
    expect(estimateTextTokens("你好").tokens).toBe(2);
    expect(estimateTextTokens("你好 world").tokens).toBe(2 + 2);
    expect(estimateTextTokens("").tokens).toBe(0);
  });

  it("counts text, images and tool calls in a message list", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "你好" },
      { role: "assistant", content: "", parts: [{ type: "image", mediaType: "image/png", tokens: 512 }] } as AgentMessage,
      { role: "assistant", content: "", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "a".repeat(40) } }] } as AgentMessage
    ];
    expect(estimateAgentMessageTokens(messages)).toBeGreaterThanOrEqual(2 + 512);
  });

  it("anchors budgets on provider usage and detects drift", () => {
    const anchor = createTokenAnchor({ estimatedTokens: 100, providerInputTokens: 130, providerOutputTokens: 20 });
    expect(anchor?.driftRatio).toBe(1.3);
    expect(anchorTokenEstimate(100, anchor)).toEqual({ tokens: 130, anchored: true });
    expect(anchorTokenEstimate(100, null)).toEqual({ tokens: 100, anchored: false });
    expect(tokenAnchorNeedsRefresh(100, anchor)).toBe(false);
    expect(tokenAnchorNeedsRefresh(160, anchor)).toBe(true);
    expect(createTokenAnchor({ estimatedTokens: 0, providerInputTokens: 10 })).toBeNull();
  });
});
