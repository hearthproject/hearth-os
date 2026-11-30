import { createHash } from "node:crypto";

/**
 * Prompt cache breakpoints.
 *
 * Both Anthropic and OpenAI cache an exact token prefix. Hearth rebuilds the
 * system prompt and tool list every turn, so without a stable prefix hash a
 * cached prefix silently misses. The hash below covers the immutable parts
 * (system text + tool schema names) and the breakpoint functions mark the
 * longest stable prefix the provider is allowed to cache.
 */

export function promptPrefixHash(parts: Array<string | { role: string; content: string }>): string {
  const canonical = parts
    .map((part) => typeof part === "string" ? part : `${part.role}\u0000${part.content}`)
    .join("\u0001");
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

export interface CacheableBody {
  system?: unknown;
  messages?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/**
 * Mark the last user message as the cache breakpoint. Anthropic accepts up to
 * four `cache_control` blocks; one per request is enough for a task turn.
 */
export function applyAnthropicCacheBreakpoints(body: CacheableBody): CacheableBody {
  const messages = Array.isArray(body.messages) ? body.messages.map((message) => ({ ...message })) : [];
  if (messages.length === 0) return body;
  const last = messages[messages.length - 1]!;
  const content = last.content;
  if (typeof content === "string") {
    last.content = [{ type: "text", text: content, cache_control: { type: "ephemeral" } }];
  } else if (Array.isArray(content) && content.length > 0) {
    const blocks = content.map((block) => (block && typeof block === "object" ? { ...block as Record<string, unknown> } : block));
    const tail = blocks[blocks.length - 1];
    if (tail && typeof tail === "object") {
      (tail as Record<string, unknown>).cache_control = { type: "ephemeral" };
    }
    last.content = blocks;
  }
  return { ...body, messages };
}

/**
 * OpenAI Responses accepts `prompt_cache_key`; the Chat Completions endpoint
 * only honours automatic caching, and third-party gateways may reject unknown
 * fields, so the key is only attached for the official host.
 */
export function applyOpenAiPromptCache(body: Record<string, unknown>, hash: string, baseUrl: string): Record<string, unknown> {
  if (!baseUrl.includes("api.openai.com")) return body;
  return { ...body, prompt_cache_key: hash };
}
