import type { AgentMessage } from "./types.ts";

/**
 * One token estimator for the whole runtime.
 *
 * Before Wave 7 the runtime mixed `chars / 4` (Latin) and `length / 3`
 * heuristics, which under-counted Chinese by roughly 3x. The estimator below
 * counts CJK characters as one token each and sizes the remaining text at four
 * characters per token, which keeps the old numbers for pure ASCII prompts
 * while making Chinese budgets honest.
 */

export interface TextTokenEstimate {
  tokens: number;
  cjkCharacters: number;
  otherCharacters: number;
}

const CJK = /[\u2e80-\u2eff\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/u;

export function estimateTextTokens(text: string): TextTokenEstimate {
  let cjkCharacters = 0;
  let otherCharacters = 0;
  for (const char of text) {
    if (CJK.test(char)) cjkCharacters += 1;
    else otherCharacters += 1;
  }
  return {
    tokens: Math.ceil(cjkCharacters + otherCharacters / 4),
    cjkCharacters,
    otherCharacters
  };
}

/** Token estimate for a whole conversation, including tool-call payloads. */
export function estimateAgentMessageTokens(messages: AgentMessage[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateTextTokens(message.content ?? "").tokens;
    const parts = "parts" in message && Array.isArray(message.parts) ? message.parts : [];
    for (const part of parts) {
      if (part.type === "text") total += estimateTextTokens(part.text).tokens;
      else if (part.type === "image") total += part.tokens ?? 1_024;
    }
    if ("toolCalls" in message && Array.isArray(message.toolCalls)) {
      total += estimateTextTokens(JSON.stringify(message.toolCalls)).tokens;
    }
  }
  return total;
}

/**
 * Providers report real input tokens after the fact. Keep the estimate aligned
 * to that anchor instead of drifting: the next budget check uses the provider
 * ratio until a new estimate becomes cheaper than the drift threshold.
 */
export interface TokenAnchor {
  estimatedTokens: number;
  providerInputTokens: number;
  providerOutputTokens: number;
  driftRatio: number;
  sampledAt: string;
}

export function createTokenAnchor(input: {
  estimatedTokens: number;
  providerInputTokens: number;
  providerOutputTokens?: number;
  sampledAt?: string;
}): TokenAnchor | null {
  if (!Number.isFinite(input.estimatedTokens) || input.estimatedTokens <= 0) return null;
  if (!Number.isFinite(input.providerInputTokens) || input.providerInputTokens <= 0) return null;
  const ratio = input.providerInputTokens / input.estimatedTokens;
  return {
    estimatedTokens: input.estimatedTokens,
    providerInputTokens: input.providerInputTokens,
    providerOutputTokens: input.providerOutputTokens ?? 0,
    driftRatio: Number(ratio.toFixed(3)),
    sampledAt: input.sampledAt ?? new Date().toISOString()
  };
}

/**
 * Apply the provider anchor to a fresh estimate. Returns the anchored token
 * count plus whether the anchor was used.
 */
export function anchorTokenEstimate(estimate: number, anchor: TokenAnchor | null): { tokens: number; anchored: boolean } {
  if (!anchor) return { tokens: estimate, anchored: false };
  if (anchor.driftRatio <= 0) return { tokens: estimate, anchored: false };
  return { tokens: Math.max(estimate, Math.round(estimate * anchor.driftRatio)), anchored: true };
}

/** Whether the estimate has drifted far enough to require a new anchor sample. */
export function tokenAnchorNeedsRefresh(estimate: number, anchor: TokenAnchor | null, threshold = 0.15): boolean {
  if (!anchor || anchor.estimatedTokens <= 0) return true;
  const drift = Math.abs(estimate - anchor.estimatedTokens) / Math.max(1, anchor.estimatedTokens);
  return drift >= threshold;
}
