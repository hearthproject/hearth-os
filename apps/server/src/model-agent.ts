import type { ModelProtocol } from "@hearth/core";
import { appendFileSync, readFileSync } from "node:fs";
import {
  ModelClientError,
  anthropicHeaders,
  anthropicUrl,
  apiError,
  assertConfigured,
  bearerHeaders,
  geminiHeaders,
  geminiUrl,
  openAiChatReasoningFields,
  openAiChatUrl,
  openAiResponsesUrl,
  protocolOf,
  responsesReasoningFields,
  readAnthropicUsage,
  readGeminiUsage,
  readJson,
  readSse,
  readUsage,
  safeJson,
  withTimeout,
  type CompleteOptions,
  type CompleteResult
} from "./model-client.ts";
import type { ModelSettings } from "./model-settings.ts";

export interface AgentToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface AgentToolCall {
  id: string;
  name: string;
  arguments: unknown;
  rawArguments: string;
}

type AgentContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: string; path?: string; data?: string; alt?: string }
  | { type: "file"; mediaType: string; path: string; name?: string };

export type AgentMessage =
  | { role: "system" | "user"; content: string; parts?: AgentContentPart[] }
  | { role: "assistant"; content: string; toolCalls: AgentToolCall[]; parts?: AgentContentPart[] }
  | { role: "tool"; toolCallId: string; name: string; content: string; parts?: AgentContentPart[]; isError?: boolean };

export interface AgentTurnResult {
  content: string;
  toolCalls: AgentToolCall[];
  usage: CompleteResult["usage"];
  finishReason: string | null;
}

export interface AgentTurnOptions extends CompleteOptions {
  toolChoice?: "auto" | "none";
  /** 推理模型的思考增量；不支持思考的协议不会调用。 */
  onReasoning?: (text: string) => void;
  /** 工具调用参数增量：id/name 先到，arguments 分片累加。 */
  onToolCallDelta?: (delta: { index: number; id?: string; name?: string; arguments?: string }) => void;
}


//把不同模型协议转换成统一的文本和工具调用
export async function streamAgentTurn(
  settings: ModelSettings,
  messages: AgentMessage[],
  tools: AgentToolDefinition[],
  onDelta: (text: string) => void,
  options: AgentTurnOptions = {}
): Promise<AgentTurnResult> {
  assertConfigured(settings);
  switch (protocolOf(settings)) {
    case "openai-responses":
      return streamResponsesTurn(settings, messages, tools, onDelta, options);
    case "anthropic-messages":
      return streamAnthropicTurn(settings, messages, tools, onDelta, options);
    case "gemini":
      return streamGeminiTurn(settings, messages, tools, onDelta, options);
    default:
      return streamOpenAiChatTurn(settings, messages, tools, onDelta, options);
  }
}

async function streamOpenAiChatTurn(
  settings: ModelSettings,
  messages: AgentMessage[],
  tools: AgentToolDefinition[],
  onDelta: (text: string) => void,
  options: AgentTurnOptions
): Promise<AgentTurnResult> {
  const requestBody = JSON.stringify({
    model: settings.model,
    messages: openAiAgentMessages(messages),
    ...(tools.length > 0 ? { tools: tools.map(openAiTool), tool_choice: options.toolChoice ?? "auto" } : {}),
    stream: true,
    temperature: options.temperature ?? 0.2,
    ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
    ...openAiChatReasoningFields(settings.baseUrl, options.reasoningEffort, settings.model)
  });
  if (process.env.HEARTH_MODEL_DEBUG_PATH) {
    appendFileSync(process.env.HEARTH_MODEL_DEBUG_PATH, `${JSON.stringify({ at: new Date().toISOString(), protocol: "openai-chat", url: openAiChatUrl(settings.baseUrl), body: requestBody })}\n`, "utf8");
  }
  const response = await fetch(openAiChatUrl(settings.baseUrl), {
    method: "POST",
    headers: bearerHeaders(settings),
    body: requestBody,
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));
  if (!response.body) throw new ModelClientError("EMPTY_RESPONSE", "模型服务没有返回内容");

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const payload = await readJson(response);
    return openAiChatPayloadResult(payload, onDelta);
  }

  let content = "";
  let finishReason: string | null = null;
  let usage: CompleteResult["usage"] = null;
  const partialTools = new Map<number, { id: string; name: string; raw: string }>();
  await readSse(response, (_event, payload) => {
    const choice = payload?.choices?.[0];
    const delta = choice?.delta?.content;
    if (typeof delta === "string" && delta) {
      content += delta;
      onDelta(delta);
    }
    // DeepSeek / Qwen / OpenRouter 这类 OpenAI 兼容协议把思考放在 reasoning_content
    // 或 reasoning 字段里；有就直接透出，没有就什么都不做。
    const reasoning = typeof choice?.delta?.reasoning_content === "string"
      ? choice.delta.reasoning_content
      : typeof choice?.delta?.reasoning === "string"
        ? choice.delta.reasoning
        : "";
    if (reasoning) options.onReasoning?.(reasoning);
    const calls = Array.isArray(choice?.delta?.tool_calls) ? choice.delta.tool_calls : [];
    for (const [fallbackIndex, call] of calls.entries()) {
      const index = Number.isInteger(call?.index) ? Number(call.index) : fallbackIndex;
      const current = partialTools.get(index) ?? { id: "", name: "", raw: "" };
      if (typeof call?.id === "string" && call.id) current.id = call.id;
      if (typeof call?.function?.name === "string" && call.function.name) current.name = call.function.name;
      if (typeof call?.function?.arguments === "string") current.raw += call.function.arguments;
      partialTools.set(index, current);
      options.onToolCallDelta?.({
        index,
        ...(current.id ? { id: current.id } : {}),
        ...(current.name ? { name: current.name } : {}),
        arguments: current.raw
      });
    }
    const legacyCall = choice?.delta?.function_call;
    if (legacyCall) {
      const current = partialTools.get(0) ?? { id: "call_0", name: "", raw: "" };
      if (typeof legacyCall.name === "string" && legacyCall.name) current.name = legacyCall.name;
      if (typeof legacyCall.arguments === "string") current.raw += legacyCall.arguments;
      partialTools.set(0, current);
      options.onToolCallDelta?.({
        index: 0,
        ...(current.name ? { name: current.name } : {}),
        arguments: current.raw
      });
    }
    if (typeof choice?.finish_reason === "string") finishReason = choice.finish_reason;
    usage = readUsage(payload?.usage) ?? usage;
  });
  return {
    content,
    toolCalls: finalizeToolCalls(partialTools),
    usage,
    finishReason
  };
}

function openAiChatPayloadResult(payload: Record<string, any> | null, onDelta: (text: string) => void): AgentTurnResult {
  const choice = payload?.choices?.[0];
  const content = typeof choice?.message?.content === "string" ? choice.message.content : "";
  if (content) onDelta(content);
  const calls = Array.isArray(choice?.message?.tool_calls) ? choice.message.tool_calls : [];
  return {
    content,
    toolCalls: calls.map((call: any, index: number) => toToolCall(call?.id, call?.function?.name, call?.function?.arguments, index)),
    usage: readUsage(payload?.usage),
    finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null
  };
}

function imagePayload(part: AgentContentPart): { mediaType: string; data: string } | null {
  if (part.type !== "image") return null;
  const data = part.data ?? (part.path ? readFileSync(part.path).toString("base64") : "");
  if (!data) return null;
  return { mediaType: part.mediaType || "image/png", data };
}

function textParts(message: { content: string; parts?: AgentContentPart[] }): string {
  const extra = (message.parts ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
  return [message.content, extra].filter(Boolean).join("\n");
}

function openAiUserContent(message: { content: string; parts?: AgentContentPart[] }): unknown {
  const images = (message.parts ?? []).flatMap((part) => {
    const image = imagePayload(part);
    return image ? [{ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.data}` } }] : [];
  });
  if (images.length === 0) return textParts(message);
  return [{ type: "text", text: textParts(message) }, ...images];
}

function openAiAgentMessages(messages: AgentMessage[]): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      result.push({ role: "tool", tool_call_id: message.toolCallId, content: textParts(message) });
      const images = (message.parts ?? []).flatMap((part) => {
        const image = imagePayload(part);
        return image ? [{ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.data}` } }] : [];
      });
      if (images.length > 0) result.push({ role: "user", content: [{ type: "text", text: `工具 ${message.name} 返回了图像证据` }, ...images] });
      continue;
    }
    if (message.role === "assistant") {
      result.push({
        role: "assistant",
        content: textParts(message) || null,
        ...(message.toolCalls.length > 0 ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: call.rawArguments || "{}" }
          }))
        } : {})
      });
      continue;
    }
    result.push({ role: message.role, content: openAiUserContent(message) });
  }
  return result;
}

function openAiTool(tool: AgentToolDefinition): Record<string, unknown> {
  return {
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters }
  };
}

async function streamResponsesTurn(
  settings: ModelSettings,
  messages: AgentMessage[],
  tools: AgentToolDefinition[],
  onDelta: (text: string) => void,
  options: AgentTurnOptions
): Promise<AgentTurnResult> {
  const { instructions, input } = responsesAgentInput(messages);
  const response = await fetch(openAiResponsesUrl(settings.baseUrl), {
    method: "POST",
    headers: bearerHeaders(settings),
    body: JSON.stringify({
      model: settings.model,
      input,
      ...(instructions ? { instructions } : {}),
      ...(tools.length > 0 ? {
        tools: tools.map((tool) => ({
          type: "function",
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters
        })),
        tool_choice: options.toolChoice ?? "auto"
      } : {}),
      stream: true,
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options.maxTokens ? { max_output_tokens: options.maxTokens } : {}),
      ...responsesReasoningFields(options.reasoningEffort)
    }),
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));

  let content = "";
  let usage: CompleteResult["usage"] = null;
  let finishReason: string | null = null;
  const partial = new Map<string, { index: number; id: string; name: string; raw: string }>();
  await readSse(response, (event, payload) => {
    const type = typeof payload?.type === "string" ? payload.type : event;
    if (type === "response.output_text.delta" || type === "response.refusal.delta") {
      const delta = typeof payload?.delta === "string" ? payload.delta : "";
      if (delta) {
        content += delta;
        onDelta(delta);
      }
    } else if (type === "response.output_item.added" && payload?.item?.type === "function_call") {
      const key = String(payload.item.id ?? payload.output_index ?? partial.size);
      partial.set(key, {
        index: Number(payload.output_index ?? partial.size),
        id: String(payload.item.call_id ?? payload.item.id ?? key),
        name: String(payload.item.name ?? ""),
        raw: String(payload.item.arguments ?? "")
      });
    } else if (type === "response.function_call_arguments.delta") {
      const key = String(payload?.item_id ?? payload?.output_index ?? 0);
      const current = partial.get(key) ?? { index: Number(payload?.output_index ?? 0), id: key, name: "", raw: "" };
      current.raw += String(payload?.delta ?? "");
      partial.set(key, current);
      options.onToolCallDelta?.({
        index: current.index,
        ...(current.id ? { id: current.id } : {}),
        ...(current.name ? { name: current.name } : {}),
        arguments: current.raw
      });
    } else if (type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") {
      const delta = typeof payload?.delta === "string" ? payload.delta : "";
      if (delta) options.onReasoning?.(delta);
    } else if (type === "response.output_item.done" && payload?.item?.type === "function_call") {
      const key = String(payload.item.id ?? payload.output_index ?? 0);
      const current = partial.get(key) ?? { index: Number(payload.output_index ?? 0), id: key, name: "", raw: "" };
      current.id = String(payload.item.call_id ?? current.id);
      current.name = String(payload.item.name ?? current.name);
      current.raw = String(payload.item.arguments ?? current.raw);
      partial.set(key, current);
    } else if (type === "response.completed" || type === "response.done") {
      usage = readUsage(payload?.response?.usage ?? payload?.usage) ?? usage;
      finishReason = String(payload?.response?.status ?? "completed");
    } else if (type === "error") {
      throw new ModelClientError("MODEL_REQUEST_FAILED", String(payload?.message ?? payload?.error?.message ?? "模型服务返回错误"));
    }
  });
  return {
    content,
    toolCalls: finalizeToolCalls(partial),
    usage,
    finishReason
  };
}

function responsesAgentInput(messages: AgentMessage[]): { instructions: string; input: Record<string, unknown>[] } {
  const instructions = messages.filter((item) => item.role === "system").map((item) => item.content).join("\n\n");
  const input: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "tool") {
      const images = (message.parts ?? []).flatMap((part) => {
        const image = imagePayload(part);
        return image ? [{ type: "input_image", image_url: `data:${image.mediaType};base64,${image.data}` }] : [];
      });
      input.push({
        type: "function_call_output",
        call_id: message.toolCallId,
        output: images.length > 0
          ? [{ type: "input_text", text: textParts(message) }, ...images]
          : textParts(message)
      });
      continue;
    }
    if (message.role === "assistant") {
      const text = textParts(message);
      if (text) input.push({ role: "assistant", content: text });
      for (const call of message.toolCalls) {
        input.push({ type: "function_call", call_id: call.id, name: call.name, arguments: call.rawArguments || "{}" });
      }
      continue;
    }
    const images = (message.parts ?? []).flatMap((part) => {
      const image = imagePayload(part);
      return image ? [{ type: "input_image", image_url: `data:${image.mediaType};base64,${image.data}` }] : [];
    });
    input.push({
      role: "user",
      content: images.length > 0
        ? [{ type: "input_text", text: textParts(message) }, ...images]
        : textParts(message)
    });
  }
  return { instructions, input };
}

async function streamAnthropicTurn(
  settings: ModelSettings,
  messages: AgentMessage[],
  tools: AgentToolDefinition[],
  onDelta: (text: string) => void,
  options: AgentTurnOptions
): Promise<AgentTurnResult> {
  const { system, messages: anthropicMessages } = anthropicAgentPayload(messages);
  const response = await fetch(anthropicUrl(settings.baseUrl), {
    method: "POST",
    headers: anthropicHeaders(settings),
    body: JSON.stringify({
      model: settings.model,
      max_tokens: options.maxTokens ?? 4_096,
      ...(system ? { system } : {}),
      messages: anthropicMessages,
      ...(tools.length > 0 ? {
        tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters })),
        tool_choice: { type: options.toolChoice === "none" ? "none" : "auto" }
      } : {}),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      stream: true
    }),
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));

  let content = "";
  let usage: CompleteResult["usage"] = null;
  let rawUsage: Record<string, unknown> = {};
  let finishReason: string | null = null;
  const partial = new Map<number, { id: string; name: string; raw: string }>();
  await readSse(response, (event, payload) => {
    const type = typeof payload?.type === "string" ? payload.type : event;
    if (type === "message_start") {
      rawUsage = { ...rawUsage, ...payload?.message?.usage };
      usage = readAnthropicUsage(rawUsage);
    } else if (type === "content_block_start" && payload?.content_block?.type === "tool_use") {
      partial.set(Number(payload.index ?? partial.size), {
        id: String(payload.content_block.id ?? `tool_${payload.index ?? partial.size}`),
        name: String(payload.content_block.name ?? ""),
        raw: ""
      });
    } else if (type === "content_block_delta") {
      const text = typeof payload?.delta?.text === "string" ? payload.delta.text : "";
      if (text) {
        content += text;
        onDelta(text);
      }
      if (payload?.delta?.type === "thinking_delta" && typeof payload?.delta?.thinking === "string" && payload.delta.thinking) {
        options.onReasoning?.(payload.delta.thinking);
      }
      if (typeof payload?.delta?.partial_json === "string") {
        const index = Number(payload.index ?? 0);
        const current = partial.get(index) ?? { id: `tool_${index}`, name: "", raw: "" };
        current.raw += payload.delta.partial_json;
        partial.set(index, current);
        options.onToolCallDelta?.({
          index,
          ...(current.id ? { id: current.id } : {}),
          ...(current.name ? { name: current.name } : {}),
          arguments: current.raw
        });
      }
    } else if (type === "message_delta") {
      rawUsage = { ...rawUsage, ...payload?.usage };
      usage = readAnthropicUsage(rawUsage);
      finishReason = payload?.delta?.stop_reason == null ? finishReason : String(payload.delta.stop_reason);
    } else if (type === "error") {
      throw new ModelClientError("MODEL_REQUEST_FAILED", String(payload?.error?.message ?? "模型服务返回错误"));
    }
  });
  return {
    content,
    toolCalls: finalizeToolCalls(partial),
    usage,
    finishReason
  };
}

function anthropicContentBlocks(message: { content: string; parts?: AgentContentPart[] }): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [{ type: "text", text: textParts(message) }];
  for (const part of message.parts ?? []) {
    const image = imagePayload(part);
    if (image) blocks.push({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } });
  }
  return blocks;
}

function anthropicAgentPayload(messages: AgentMessage[]): { system: string; messages: Record<string, unknown>[] } {
  const system = messages.filter((item) => item.role === "system").map((item) => textParts(item)).join("\n\n");
  const result: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "tool") {
      appendAnthropicMessage(result, "user", [{
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: anthropicContentBlocks(message),
        ...(message.isError ? { is_error: true } : {})
      }]);
      continue;
    }
    if (message.role === "assistant") {
      const blocks: Record<string, unknown>[] = [];
      const text = textParts(message);
      if (text) blocks.push({ type: "text", text });
      for (const call of message.toolCalls) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments ?? {} });
      }
      if (blocks.length > 0) appendAnthropicMessage(result, "assistant", blocks);
      continue;
    }
    appendAnthropicMessage(result, "user", anthropicContentBlocks(message));
  }
  return { system, messages: result };
}

function appendAnthropicMessage(messages: Record<string, unknown>[], role: "user" | "assistant", blocks: Record<string, unknown>[]): void {
  const last = messages.at(-1);
  if (last?.role === role && Array.isArray(last.content)) {
    (last.content as Record<string, unknown>[]).push(...blocks);
    return;
  }
  messages.push({ role, content: blocks });
}

async function streamGeminiTurn(
  settings: ModelSettings,
  messages: AgentMessage[],
  tools: AgentToolDefinition[],
  onDelta: (text: string) => void,
  options: AgentTurnOptions
): Promise<AgentTurnResult> {
  const body = geminiAgentBody(messages, tools, options);
  const response = await fetch(geminiUrl(settings, true), {
    method: "POST",
    headers: geminiHeaders(settings),
    body: JSON.stringify(body),
    signal: withTimeout(options.signal, options.timeoutMs ?? 180_000)
  });
  if (!response.ok) throw apiError(response.status, await readJson(response), response.headers.get("retry-after"));

  let content = "";
  let usage: CompleteResult["usage"] = null;
  let finishReason: string | null = null;
  const calls: AgentToolCall[] = [];
  await readSse(response, (_event, payload) => {
    const candidate = payload?.candidates?.[0];
    for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) {
      if (typeof part?.text === "string" && part.text) {
        content += part.text;
        onDelta(part.text);
      }
      if (part?.functionCall) {
        calls.push(toToolCall(
          `gemini_${calls.length}`,
          String(part.functionCall.name ?? ""),
          JSON.stringify(part.functionCall.args ?? {}),
          calls.length
        ));
      }
    }
    usage = readGeminiUsage(payload?.usageMetadata) ?? usage;
    if (typeof candidate?.finishReason === "string") finishReason = candidate.finishReason;
  });
  return { content, toolCalls: dedupeToolCalls(calls), usage, finishReason };
}

function geminiParts(message: { content: string; parts?: AgentContentPart[] }): Record<string, unknown>[] {
  const parts: Record<string, unknown>[] = [{ text: textParts(message) }];
  for (const part of message.parts ?? []) {
    const image = imagePayload(part);
    if (image) parts.push({ inlineData: { mimeType: image.mediaType, data: image.data } });
  }
  return parts;
}

function geminiAgentBody(messages: AgentMessage[], tools: AgentToolDefinition[], options: AgentTurnOptions): Record<string, unknown> {
  const system = messages.filter((item) => item.role === "system").map((item) => textParts(item)).join("\n\n");
  const contents: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "tool") {
      appendGeminiContent(contents, "user", [{
        functionResponse: {
          name: message.name,
          response: { result: textParts(message), ...(message.isError ? { isError: true } : {}) }
        }
      }]);
      const images = geminiParts(message).filter((part) => "inlineData" in part);
      if (images.length > 0) appendGeminiContent(contents, "user", [{ text: `工具 ${message.name} 返回了图像证据` }, ...images]);
      continue;
    }
    if (message.role === "assistant") {
      const parts: Record<string, unknown>[] = [];
      if (message.content) parts.push({ text: message.content });
      for (const call of message.toolCalls) {
        parts.push({ functionCall: { name: call.name, args: call.arguments ?? {} } });
      }
      if (parts.length > 0) appendGeminiContent(contents, "model", parts);
      continue;
    }
    appendGeminiContent(contents, "user", geminiParts(message));
  }
  return {
    contents,
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    ...(tools.length > 0 ? {
      tools: [{ functionDeclarations: tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) }]
    } : {}),
    generationConfig: {
      temperature: options.temperature ?? 0.2,
      ...(options.maxTokens ? { maxOutputTokens: options.maxTokens } : {})
    }
  };
}

function appendGeminiContent(contents: Record<string, unknown>[], role: "user" | "model", parts: Record<string, unknown>[]): void {
  const last = contents.at(-1);
  if (last?.role === role && Array.isArray(last.parts)) {
    (last.parts as Record<string, unknown>[]).push(...parts);
    return;
  }
  contents.push({ role, parts });
}

function finalizeToolCalls(partial: Map<number | string, { id: string; name: string; raw: string }>): AgentToolCall[] {
  return Array.from(partial.entries())
    .sort(([left], [right]) => String(left).localeCompare(String(right), undefined, { numeric: true }))
    .filter(([, call]) => call.name)
    .map(([key, call], index) => toToolCall(call.id || `call_${key}`, call.name, call.raw, index));
}

function toToolCall(id: unknown, name: unknown, raw: unknown, index = 0): AgentToolCall {
  const rawArguments = typeof raw === "string" ? raw : JSON.stringify(raw ?? {});
  return {
    id: typeof id === "string" && id ? id : `tool_${index}`,
    name: typeof name === "string" ? name : "",
    arguments: parseArguments(rawArguments),
    rawArguments
  };
}

function parseArguments(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { __invalidJson: raw };
  }
}

function dedupeToolCalls(calls: AgentToolCall[]): AgentToolCall[] {
  const seen = new Set<string>();
  return calls.filter((call) => {
    const key = `${call.name}:${call.rawArguments}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function supportsToolCalling(protocol: ModelProtocol): boolean {
  return protocol === "openai-chat" || protocol === "openai-responses" || protocol === "anthropic-messages" || protocol === "gemini";
}
