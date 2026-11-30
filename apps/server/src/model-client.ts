import type { ModelProtocol, ReasoningCapability, RunUsage } from "@hearth/core";
import { applyAnthropicCacheBreakpoints, applyOpenAiPromptCache, promptPrefixHash } from "@hearth/agent-runtime";
import type { ModelSettings } from "./model-settings.ts";
import { reasoningCapabilityFor } from "./reasoning-capability.ts";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export class ModelClientError extends Error {
  readonly code: string;
  readonly status: number | null;
  readonly retryAfterMs: number | null;

  constructor(code: string, message: string, status: number | null = null, retryAfterMs: number | null = null) {
    super(message);
    this.name = "ModelClientError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface CompleteOptions {
  maxTokens?: number;
  responseFormat?: { type: "json_object" };
  reasoningEffort?: "off" | "minimal" | "low" | "medium" | "high" | "max";
  temperature?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface CompleteResult {
  content: string;
  usage: (Pick<RunUsage, "inputTokens" | "outputTokens"> & Partial<RunUsage>) | null;
  diagnostics?: {
    requestId: string | null;
    finishReason: string | null;
    reasoningCharacters: number;
  };
}

type StreamDeltaKind = "content" | "reasoning";
export type StreamDeltaHandler = (text: string, kind: StreamDeltaKind) => void;

const MODEL_RETRY_ATTEMPTS = 5;
const MODEL_RETRY_BASE_DELAY_MS = 400;
const RETRYABLE_HTTP_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_PROVIDER_ERROR = /workspace_billing_scope_unavailable|database_unavailable|context deadline exceeded|deadline exceeded|rate.?limit|too many requests|overloaded|temporarily unavailable|service unavailable|bad gateway|gateway timeout|upstream|econnreset|econnrefused|eai_again|etimedout|socket hang up|fetch failed|network error|connection reset/i;

export async function completeChat(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: CompleteOptions = {}
): Promise<CompleteResult> {
  assertConfigured(settings);
  return withModelRetry(() => completeChatOnce(settings, messages, options), options.signal);
}

async function completeChatOnce(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: CompleteOptions
): Promise<CompleteResult> {
  switch (protocolOf(settings)) {
    case "openai-responses":
      return completeOpenAiResponses(settings, messages, options);
    case "anthropic-messages":
      return completeAnthropic(settings, messages, options);
    case "gemini":
      return completeGemini(settings, messages, options);
    default:
      return completeOpenAiChat(settings, messages, options);
  }
}

export async function streamChat(
  settings: ModelSettings,
  messages: ChatMessage[],
  onDelta: StreamDeltaHandler,
  options: CompleteOptions = {}
): Promise<CompleteResult> {
  assertConfigured(settings);
  let emitted = false;
  return withModelRetry(() => streamChatOnce(settings, messages, (text, kind) => {
    emitted = true;
    onDelta(text, kind);
  }, options), options.signal, () => !emitted);
}

async function streamChatOnce(
  settings: ModelSettings,
  messages: ChatMessage[],
  onDelta: StreamDeltaHandler,
  options: CompleteOptions
): Promise<CompleteResult> {
  switch (protocolOf(settings)) {
    case "openai-responses":
      return streamOpenAiResponses(settings, messages, onDelta, options);
    case "anthropic-messages":
      return streamAnthropic(settings, messages, onDelta, options);
    case "gemini":
      return streamGemini(settings, messages, onDelta, options);
    default:
      return streamOpenAiChat(settings, messages, onDelta, options);
  }
}

export async function withModelRetry<T>(
  attempt: () => Promise<T>,
  signal: AbortSignal | undefined,
  allowRetry: () => boolean = () => true
): Promise<T> {
  for (let index = 0; index < MODEL_RETRY_ATTEMPTS; index += 1) {
    try {
      return await attempt();
    } catch (error) {
      const canRetry = index + 1 < MODEL_RETRY_ATTEMPTS
        && !signal?.aborted
        && allowRetry()
        && isRetryableModelError(error);
      if (!canRetry) throw error;
      const baseDelay = error instanceof ModelClientError && error.retryAfterMs !== null
        ? error.retryAfterMs
        : MODEL_RETRY_BASE_DELAY_MS * 2 ** index;
      const jittered = baseDelay * (0.75 + Math.random() * 0.5);
      await retryDelay(jittered, signal);
    }
  }
  throw new ModelClientError("MODEL_REQUEST_FAILED", "模型请求重试失败");
}

function isRetryableModelError(error: unknown): boolean {
  if (error instanceof ModelClientError) {
    if (error.code === "MODEL_NOT_CONFIGURED") return false;
    if (RETRYABLE_PROVIDER_ERROR.test(`${error.code} ${error.message}`)) return true;
    if (error.status === 400 || error.status === 401 || error.status === 403 || error.status === 404) return false;
    return error.status !== null && RETRYABLE_HTTP_STATUS.has(error.status);
  }
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") return false;
    const cause = (error as Error & { cause?: { code?: unknown } }).cause;
    return RETRYABLE_PROVIDER_ERROR.test(`${error.name} ${error.message} ${String(cause?.code ?? "")}`);
  }
  return false;
}

function retryDelay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function listModels(settings: ModelSettings, timeoutMs = 30_000): Promise<string[]> {
  assertConnection(settings);
  switch (protocolOf(settings)) {
    case "anthropic-messages":
      return listAnthropicModels(settings, timeoutMs);
    case "gemini":
      return listGeminiModels(settings, timeoutMs);
    default:
      return listOpenAiModels(settings, timeoutMs);
  }
}

export function assertConfigured(settings: ModelSettings): void {
  assertConnection(settings);
  if (!settings.model) throw new ModelClientError("MODEL_NOT_CONFIGURED", "还没有填写模型名称");
}

function isLocalModelEndpoint(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    if (hostname === "localhost" || hostname === "::1" || hostname.endsWith(".local")) return true;
    if (/^127\.\d+\.\d+\.\d+$/.test(hostname)) return true;
    if (/^10\.\d+\.\d+\.\d+$/.test(hostname)) return true;
    if (/^192\.168\.\d+\.\d+$/.test(hostname)) return true;
    const m = hostname.match(/^172\.(\d+)\.\d+\.\d+$/);
    if (m) { const n = Number(m[1]); if (n >= 16 && n <= 31) return true; }
    if (hostname.startsWith("fe80:") || hostname.startsWith("fc") || hostname.startsWith("fd")) return true;
  } catch { /* ignore */ }
  return false;
}

function assertConnection(settings: ModelSettings): void {
  if (!settings.baseUrl) throw new ModelClientError("MODEL_NOT_CONFIGURED", "还没有填写模型服务地址");
  if (!settings.apiKey && !isLocalModelEndpoint(settings.baseUrl)) {
    throw new ModelClientError("MODEL_NOT_CONFIGURED", "还没有填写 API Key");
  }
}

export function protocolOf(settings: ModelSettings): ModelProtocol {
  return settings.protocol ?? "openai-chat";
}

async function completeOpenAiChat(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(openAiChatUrl(settings.baseUrl), {
    method: "POST",
    headers: bearerHeaders(settings),
    body: JSON.stringify({
      model: settings.model,
      messages,
      stream: false,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 1_200,
      ...(options.responseFormat ? { response_format: options.responseFormat } : {}),
      ...openAiChatReasoningFields(settings.baseUrl, options.reasoningEffort, settings.model)
    }),
    signal: withTimeout(options.signal, options.timeoutMs ?? 60_000)
  });
  const payload = await readJson(response);
  if (!response.ok) throw apiError(response.status, payload, response.headers.get("retry-after"));
  const content = String(payload?.choices?.[0]?.message?.content ?? "");
  const choice = payload?.choices?.[0];
  const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
  return {
    content,
    usage: readUsage(payload?.usage),
    diagnostics: {
      requestId: typeof payload?.request_id === "string" ? payload.request_id : typeof payload?.id === "string" ? payload.id : null,
      finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
      reasoningCharacters: typeof reasoning === "string" ? reasoning.length : 0
    }
  };
}

async function streamOpenAiChat(
  settings: ModelSettings,
  messages: ChatMessage[],
  onDelta: StreamDeltaHandler,
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(openAiChatUrl(settings.baseUrl), {
    method: "POST",
    headers: bearerHeaders(settings),
    body: JSON.stringify({
      model: settings.model,
      messages,
      stream: true,
      ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
      temperature: options.temperature ?? 0.5,
      ...openAiChatReasoningFields(settings.baseUrl, options.reasoningEffort, settings.model)
    }),
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));
  if (!response.body) throw new ModelClientError("EMPTY_RESPONSE", "模型服务没有返回内容");
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const payload = await readJsonFromText(await response.text());
    const content = String(payload?.choices?.[0]?.message?.content ?? "");
    if (!content) throw apiError(response.status, payload, response.headers.get("retry-after"));
    onDelta(content, "content");
    return { content, usage: readUsage(payload?.usage) };
  }

  let content = "";
  let usage: CompleteResult["usage"] = null;
  await readSse(response, (_event, payload) => {
    const choice = payload?.choices?.[0];
    const reasoning = typeof choice?.delta?.reasoning_content === "string"
      ? choice.delta.reasoning_content
      : typeof choice?.delta?.reasoning === "string"
        ? choice.delta.reasoning
        : "";
    if (reasoning) onDelta(reasoning, "reasoning");
    const delta = typeof choice?.delta?.content === "string"
      ? choice.delta.content
      : typeof choice?.message?.content === "string"
        ? choice.message.content
        : "";
    if (delta) {
      content += delta;
      onDelta(delta, "content");
    }
    const chunkUsage = readUsage(payload?.usage);
    if (chunkUsage) usage = chunkUsage;
  });
  if (!content.trim()) throw new ModelClientError("EMPTY_RESPONSE", "模型没有返回文字内容");
  return { content, usage };
}

async function completeOpenAiResponses(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(openAiResponsesUrl(settings.baseUrl), {
    method: "POST",
    headers: bearerHeaders(settings),
    body: JSON.stringify(applyOpenAiPromptCache({
      ...responsesBody(messages),
      model: settings.model,
      stream: false,
      temperature: options.temperature ?? 0.2,
      max_output_tokens: options.maxTokens ?? 1_200,
      ...responsesReasoningFields(options.reasoningEffort)
    }, promptPrefixHash(messages.map((message) => ({ role: message.role, content: message.content }))), settings.baseUrl)),
    signal: withTimeout(options.signal, options.timeoutMs ?? 60_000)
  });
  const payload = await readJson(response);
  if (!response.ok) throw apiError(response.status, payload, response.headers.get("retry-after"));
  return { content: responsesText(payload), usage: readUsage(payload?.usage) };
}

async function streamOpenAiResponses(
  settings: ModelSettings,
  messages: ChatMessage[],
  onDelta: StreamDeltaHandler,
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(openAiResponsesUrl(settings.baseUrl), {
    method: "POST",
    headers: bearerHeaders(settings),
    body: JSON.stringify(applyOpenAiPromptCache({
      ...responsesBody(messages),
      model: settings.model,
      stream: true,
      ...responsesReasoningFields(options.reasoningEffort)
    }, promptPrefixHash(messages.map((message) => ({ role: message.role, content: message.content }))), settings.baseUrl)),
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));

  let content = "";
  let usage: CompleteResult["usage"] = null;
  await readSse(response, (event, payload) => {
    const type = typeof payload?.type === "string" ? payload.type : event;
    if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
      const delta = typeof payload?.delta === "string" ? payload.delta : "";
      if (delta) onDelta(delta, "reasoning");
    } else if (type === "response.output_text.delta" || type === "response.refusal.delta") {
      const delta = typeof payload?.delta === "string" ? payload.delta : "";
      if (delta) {
        content += delta;
        onDelta(delta, "content");
      }
    } else if (type === "response.completed" || type === "response.done") {
      usage = readUsage(payload?.response?.usage ?? payload?.usage) ?? usage;
    } else if (type === "error") {
      throw new ModelClientError("MODEL_REQUEST_FAILED", String(payload?.message ?? payload?.error?.message ?? "模型服务返回错误"));
    }
  });
  if (!content.trim()) throw new ModelClientError("EMPTY_RESPONSE", "模型没有返回文字内容");
  return { content, usage };
}

async function completeAnthropic(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(anthropicUrl(settings.baseUrl), {
    method: "POST",
    headers: anthropicHeaders(settings),
    body: JSON.stringify({
      model: settings.model,
      max_tokens: options.maxTokens ?? 1_200,
      temperature: options.temperature ?? 0.2,
      ...applyAnthropicCacheBreakpoints(anthropicPayload(messages)),
      stream: false
    }),
    signal: withTimeout(options.signal, options.timeoutMs ?? 60_000)
  });
  const payload = await readJson(response);
  if (!response.ok) throw apiError(response.status, payload, response.headers.get("retry-after"));
  return { content: anthropicText(payload), usage: readAnthropicUsage(payload?.usage) };
}

async function streamAnthropic(
  settings: ModelSettings,
  messages: ChatMessage[],
  onDelta: StreamDeltaHandler,
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(anthropicUrl(settings.baseUrl), {
    method: "POST",
    headers: anthropicHeaders(settings),
    body: JSON.stringify({ model: settings.model, max_tokens: options.maxTokens ?? 4_096, ...applyAnthropicCacheBreakpoints(anthropicPayload(messages)), stream: true }),
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));

  let content = "";
  let usage: CompleteResult["usage"] = null;
  let rawUsage: Record<string, unknown> = {};
  await readSse(response, (event, payload) => {
    const type = typeof payload?.type === "string" ? payload.type : event;
    if (type === "content_block_delta") {
      const thinking = typeof payload?.delta?.thinking === "string" ? payload.delta.thinking : "";
      if (thinking) {
        onDelta(thinking, "reasoning");
        return;
      }
      const delta = typeof payload?.delta?.text === "string" ? payload.delta.text : "";
      if (delta) {
        content += delta;
        onDelta(delta, "content");
      }
    } else if (type === "message_start") {
      rawUsage = { ...rawUsage, ...payload?.message?.usage };
      usage = readAnthropicUsage(rawUsage);
    } else if (type === "message_delta") {
      rawUsage = { ...rawUsage, ...payload?.usage };
      usage = readAnthropicUsage(rawUsage);
    } else if (type === "error") {
      throw new ModelClientError("MODEL_REQUEST_FAILED", String(payload?.error?.message ?? "模型服务返回错误"));
    }
  });
  if (!content.trim()) throw new ModelClientError("EMPTY_RESPONSE", "模型没有返回文字内容");
  return { content, usage };
}

async function completeGemini(
  settings: ModelSettings,
  messages: ChatMessage[],
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(geminiUrl(settings, false), {
    method: "POST",
    headers: geminiHeaders(settings),
    body: JSON.stringify(geminiBody(messages, options)),
    signal: withTimeout(options.signal, options.timeoutMs ?? 60_000)
  });
  const payload = await readJson(response);
  if (!response.ok) throw apiError(response.status, payload, response.headers.get("retry-after"));
  return { content: geminiText(payload), usage: readGeminiUsage(payload?.usageMetadata) };
}

async function streamGemini(
  settings: ModelSettings,
  messages: ChatMessage[],
  onDelta: StreamDeltaHandler,
  options: CompleteOptions
): Promise<CompleteResult> {
  const response = await fetch(geminiUrl(settings, true), {
    method: "POST",
    headers: geminiHeaders(settings),
    body: JSON.stringify(geminiBody(messages, options)),
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));

  let content = "";
  let usage: CompleteResult["usage"] = null;
  await readSse(response, (_event, payload) => {
    const { text, reasoning } = geminiStreamParts(payload);
    if (reasoning) onDelta(reasoning, "reasoning");
    if (text) {
      content += text;
      onDelta(text, "content");
    }
    const chunkUsage = readGeminiUsage(payload?.usageMetadata);
    if (chunkUsage) usage = chunkUsage;
  });
  if (!content.trim()) throw new ModelClientError("EMPTY_RESPONSE", "模型没有返回文字内容");
  return { content, usage };
}

async function listOpenAiModels(settings: ModelSettings, timeoutMs: number): Promise<string[]> {
  const base = settings.baseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/, "").replace(/\/responses$/, "");
  const response = await fetch(`${base}/models`, {
    headers: bearerHeaders(settings),
    signal: withTimeout(undefined, timeoutMs)
  });
  const payload = await readJson(response);
  if (!response.ok) throw apiError(response.status, payload, response.headers.get("retry-after"));
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : [];
  return normalizeModelIds(list);
}

async function listAnthropicModels(settings: ModelSettings, timeoutMs: number): Promise<string[]> {
  const base = settings.baseUrl.replace(/\/+$/, "").replace(/\/messages$/, "");
  const response = await fetch(`${base}/models?limit=1000`, {
    headers: anthropicHeaders(settings),
    signal: withTimeout(undefined, timeoutMs)
  });
  const payload = await readJson(response);
  if (!response.ok) throw apiError(response.status, payload, response.headers.get("retry-after"));
  const list = Array.isArray(payload?.data) ? payload.data : [];
  return normalizeModelIds(list);
}

async function listGeminiModels(settings: ModelSettings, timeoutMs: number): Promise<string[]> {
  const base = geminiBase(settings.baseUrl);
  const response = await fetch(`${base}/models?pageSize=1000`, {
    headers: geminiHeaders(settings),
    signal: withTimeout(undefined, timeoutMs)
  });
  const payload = await readJson(response);
  if (!response.ok) throw apiError(response.status, payload, response.headers.get("retry-after"));
  const list = Array.isArray(payload?.models) ? payload.models : [];
  return list
    .filter((item: unknown) => {
      if (!item || typeof item !== "object") return false;
      const methods = (item as { supportedGenerationMethods?: unknown }).supportedGenerationMethods;
      return !Array.isArray(methods) || methods.includes("generateContent");
    })
    .map((item: unknown) => {
      if (!item || typeof item !== "object") return "";
      const name = String((item as { name?: unknown }).name ?? "");
      return name.startsWith("models/") ? name.slice("models/".length) : name;
    })
    .filter((id: string) => id.length > 0)
    .sort((a: string, b: string) => a.localeCompare(b));
}

function responsesBody(messages: ChatMessage[]): Record<string, unknown> {
  const system = messages.filter((item) => item.role === "system").map((item) => item.content).join("\n\n");
  const input = messages
    .filter((item) => item.role !== "system")
    .map((item) => ({ role: item.role, content: item.content }));
  return {
    input,
    ...(system ? { instructions: system } : {})
  };
}

function anthropicPayload(messages: ChatMessage[]): Record<string, unknown> {
  const system = messages.filter((item) => item.role === "system").map((item) => item.content).join("\n\n");
  const rest = messages
    .filter((item) => item.role !== "system")
    .map((item) => ({ role: item.role, content: item.content }));
  return {
    ...(system ? { system } : {}),
    messages: rest
  };
}

function geminiBody(messages: ChatMessage[], options: CompleteOptions): Record<string, unknown> {
  const system = messages.filter((item) => item.role === "system").map((item) => item.content).join("\n\n");
  const contents = messages
    .filter((item) => item.role !== "system")
    .map((item) => ({ role: item.role === "assistant" ? "model" : "user", parts: [{ text: item.content }] }));
  return {
    contents,
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    generationConfig: {
      temperature: options.temperature ?? 0.5,
      ...(options.maxTokens ? { maxOutputTokens: options.maxTokens } : {})
    }
  };
}

export function openAiChatReasoningFields(
  baseUrl: string,
  effort: CompleteOptions["reasoningEffort"],
  model?: string
): Record<string, unknown> {
  if (!effort) return {};
  const capability = reasoningCapabilityFor(model ?? "", baseUrl, "openai-chat");
  return reasoningFieldsFor(capability, effort);
}

/**
 * Build OpenAI-compatible request fields from a capability descriptor.
 * The same descriptor is served to the UI, so what the picker shows matches
 * what is actually sent for every model family.
 */
export function reasoningFieldsFor(
  capability: Pick<ReasoningCapability, "family" | "canDisable" | "supportsEffort" | "nativeValues">,
  effort: NonNullable<CompleteOptions["reasoningEffort"]>
): Record<string, unknown> {
  const glm = capability.family === "glm";
  const deepseek = capability.family === "deepseek";

  if (effort === "off") {
    if (glm && !capability.canDisable) return { thinking: { type: "enabled" }, reasoning_effort: "low" };
    if (glm || deepseek) return { thinking: { type: "disabled" } };
    return {};
  }

  // Models with a nativeValues table use it verbatim (legacy GLM-5.2);
  // forced-thinking GLM has no table and collapses UI levels into low/high/max.
  const mapped = capability.nativeValues?.[effort]
    ?? (glm && capability.supportsEffort ? mapForcedGlmLevel(effort) : effort);

  if (glm) {
    return {
      thinking: { type: "enabled" },
      ...(capability.supportsEffort ? { reasoning_effort: mapped } : {})
    };
  }
  return { reasoning_effort: mapped };
}

function mapForcedGlmLevel(effort: NonNullable<CompleteOptions["reasoningEffort"]>): string {
  return effort === "minimal" || effort === "low" ? "low"
    : effort === "medium" || effort === "high" ? "high"
    : "max";
}

export function responsesReasoningFields(effort: CompleteOptions["reasoningEffort"]): Record<string, unknown> {
  return effort && effort !== "off" ? { reasoning: { effort } } : {};
}

export function openAiChatUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
}

export function openAiResponsesUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith("/responses") ? base : `${base}/responses`;
}

export function anthropicUrl(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith("/messages") ? base : `${base}/messages`;
}

function geminiBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/\/models$/, "");
}

export function geminiUrl(settings: ModelSettings, stream: boolean): string {
  const suffix = stream ? "streamGenerateContent?alt=sse" : "generateContent";
  return `${geminiBase(settings.baseUrl)}/models/${encodeURIComponent(settings.model)}:${suffix}`;
}

export function bearerHeaders(settings: ModelSettings): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "Hearth/0.1"
  };
  if (settings.apiKey) headers.authorization = `Bearer ${settings.apiKey}`;
  return headers;
}

export function anthropicHeaders(settings: ModelSettings): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    "user-agent": "Hearth/0.1"
  };
  if (settings.apiKey) headers["x-api-key"] = settings.apiKey;
  return headers;
}

export function geminiHeaders(settings: ModelSettings): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "user-agent": "Hearth/0.1"
  };
  if (settings.apiKey) headers["x-goog-api-key"] = settings.apiKey;
  return headers;
}

export function withTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function readSse(response: Response, onEvent: (event: string, payload: any) => void): Promise<void> {
  if (!response.body) throw new ModelClientError("EMPTY_RESPONSE", "模型服务没有返回内容");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let match = buffer.match(/\r?\n\r?\n/);
    while (match && match.index !== undefined) {
      const block = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      if (data.length > 0) {
        const raw = data.join("\n");
        if (raw === "[DONE]") return;
        const payload = safeJson(raw);
        if (payload) onEvent(event, payload);
      }
      match = buffer.match(/\r?\n\r?\n/);
    }
  }
}

function responsesText(payload: Record<string, any> | null): string {
  if (!payload) return "";
  if (typeof payload.output_text === "string" && payload.output_text.trim()) return payload.output_text;
  const output = Array.isArray(payload.output) ? payload.output : [];
  return output
    .flatMap((item: any) => Array.isArray(item?.content) ? item.content : [])
    .filter((part: any) => part?.type === "output_text" && typeof part.text === "string")
    .map((part: any) => part.text)
    .join("");
}

function anthropicText(payload: Record<string, any> | null): string {
  const content = Array.isArray(payload?.content) ? payload.content : [];
  return content
    .filter((part: any) => part?.type === "text" && typeof part.text === "string")
    .map((part: any) => part.text)
    .join("");
}

function geminiText(payload: Record<string, any> | null): string {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts.map((part: any) => typeof part?.text === "string" ? part.text : "").join("");
}

function geminiStreamParts(payload: Record<string, any> | null): { text: string; reasoning: string } {
  const parts = payload?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return { text: "", reasoning: "" };
  const text: string[] = [];
  const reasoning: string[] = [];
  for (const part of parts) {
    if (typeof part?.text !== "string") continue;
    if (part.thought === true) reasoning.push(part.text);
    else text.push(part.text);
  }
  return { text: text.join(""), reasoning: reasoning.join("") };
}

function normalizeModelIds(list: any[]): string[] {
  return list
    .map((item: unknown) => {
      if (typeof item === "string") return item;
      if (item && typeof item === "object" && "id" in item) return String((item as { id: unknown }).id);
      return "";
    })
    .filter((id: string) => id.length > 0)
    .sort((a: string, b: string) => a.localeCompare(b));
}

export async function readJson(response: Response): Promise<Record<string, any> | null> {
  try {
    return await readJsonFromText(await response.text());
  } catch {
    return null;
  }
}

function readJsonFromText(text: string): Record<string, any> | null {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return null;
  }
}

export function safeJson(text: string): Record<string, any> | null {
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return null;
  }
}

export function apiError(status: number, payload: Record<string, any> | null, retryAfter: string | null = null): ModelClientError {
  const detail = payload?.error?.message ?? payload?.error?.error?.message ?? payload?.message ?? payload?.error;
  const message = typeof detail === "string" && detail.trim()
    ? detail
    : `模型服务返回了 ${status}`;
  return new ModelClientError("MODEL_REQUEST_FAILED", message, status, parseRetryAfterMs(retryAfter));
}

export function parseRetryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1_000));
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

// input/output are totals; cache and reasoning fields are breakdowns, not additions.
function tokenCount(value: unknown): number {
  const count = Number(value ?? 0);
  return Number.isFinite(count) ? Math.max(0, count) : 0;
}

export function readUsage(usage: any): CompleteResult["usage"] {
  if (!usage || typeof usage !== "object") return null;
  const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.input_tokens_details?.cached_tokens;
  const reasoning = usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens;
  return {
    inputTokens: tokenCount(usage.prompt_tokens ?? usage.input_tokens),
    outputTokens: tokenCount(usage.completion_tokens ?? usage.output_tokens),
    ...(cached != null ? { cachedInputTokens: tokenCount(cached) } : {}),
    ...(reasoning != null ? { reasoningOutputTokens: tokenCount(reasoning) } : {})
  };
}

export function readAnthropicUsage(usage: any): CompleteResult["usage"] {
  if (!usage || typeof usage !== "object") return null;
  const cached = tokenCount(usage.cache_read_input_tokens);
  const written = tokenCount(usage.cache_creation_input_tokens);
  return {
    inputTokens: tokenCount(usage.input_tokens) + cached + written,
    outputTokens: tokenCount(usage.output_tokens),
    ...(usage.cache_read_input_tokens != null ? { cachedInputTokens: cached } : {}),
    ...(usage.cache_creation_input_tokens != null ? { cacheWriteInputTokens: written } : {})
  };
}

export function readGeminiUsage(usage: any): CompleteResult["usage"] {
  if (!usage || typeof usage !== "object") return null;
  const reasoning = tokenCount(usage.thoughtsTokenCount);
  return {
    inputTokens: tokenCount(usage.promptTokenCount) + tokenCount(usage.toolUsePromptTokenCount),
    outputTokens: tokenCount(usage.candidatesTokenCount) + reasoning,
    ...(usage.cachedContentTokenCount != null ? { cachedInputTokens: tokenCount(usage.cachedContentTokenCount) } : {}),
    ...(usage.thoughtsTokenCount != null ? { reasoningOutputTokens: reasoning } : {})
  };
}
