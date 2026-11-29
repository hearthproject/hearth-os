import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { streamAgentTurn, type AgentMessage } from "./model-agent.ts";
import type { ModelSettings } from "./model-settings.ts";

function settings(protocol: ModelSettings["protocol"], baseUrl: string): ModelSettings {
  return {
    providerId: "custom",
    providerName: "Test",
    protocol,
    baseUrl,
    model: "test-model",
    contextWindowTokens: 128_000,
    maxOutputTokens: 8_000,
    apiKey: "test-key",
    updatedAt: null
  };
}

function sse(body: string): Response {
  return new Response(`data: ${body}\n\n`, { headers: { "content-type": "text/event-stream" } });
}

describe("multimodal request mapping", () => {
  it("reads an image path when building an Anthropic request", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-parts-"));
    const imagePath = join(root, "desktop.png");
    writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => sse(JSON.stringify({ type: "message_stop" })));
    vi.stubGlobal("fetch", fetchMock);
    const messages: AgentMessage[] = [{
      role: "user",
      content: "看截图",
      parts: [{ type: "image", mediaType: "image/png", path: imagePath }]
    }];
    await streamAgentTurn(settings("anthropic-messages", "http://model.test/v1"), messages, [], () => undefined, {});
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.messages[0].content).toContainEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64") }
    });
    vi.unstubAllGlobals();
  });
});
