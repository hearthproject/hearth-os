import { createBuiltinTools, type AgentTool } from "@hearth/agent-runtime";
import type { JsonObject, PluginGenerationRequestV1, RuntimeToolContributionV1, ToolCallContextV1, ToolDescriptorV1, ToolResultV1, HearthPluginContext } from "@hearth/plugin-api";
import { builtinPluginManifest } from "./plugin-tools.ts";

export const BUILTIN_TOOLS_PLUGIN_ID = "hearth.builtin-tools";

export function ensureBuiltinToolsPlugin(request: PluginGenerationRequestV1): PluginGenerationRequestV1 {
  const next = structuredClone(request);
  const manifest = builtinToolsManifest();
  const manifestIndex = next.manifests.findIndex((item) => item.id === BUILTIN_TOOLS_PLUGIN_ID);
  if (manifestIndex >= 0) next.manifests[manifestIndex] = manifest;
  else next.manifests.push(manifest);
  if (!next.profile.entries.some((entry) => entry.pluginId === BUILTIN_TOOLS_PLUGIN_ID)) {
    next.profile.entries.unshift({
      id: BUILTIN_TOOLS_PLUGIN_ID,
      pluginId: BUILTIN_TOOLS_PLUGIN_ID,
      version: manifest.version,
      enabled: true,
      required: true,
      source: manifest.source,
      config: {},
      patchOrigin: "kernel"
    });
  }
  return next;
}

export function builtinToolsManifest() {
  const tools = createBuiltinTools().map((tool) => descriptorFor(tool, false));
  const manifest = builtinPluginManifest(BUILTIN_TOOLS_PLUGIN_ID, "Hearth Builtin Tools", { tools });
  manifest.pluginType = "host";
  manifest.entry = null;
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "critical";
  manifest.description = "First-party tool providers exposed through the generation-pinned capability registry.";
  return manifest;
}

export function createBuiltinToolsComponent() {
  return (context: HearthPluginContext): void => {
    for (const tool of createBuiltinTools()) {
      const contribution: RuntimeToolContributionV1 = {
        descriptor: descriptorFor(tool),
        async execute(input, callContext) {
          const result = await tool.execute(input, toAgentContext(callContext));
          return toToolResult(result);
        },
        async probe() {
          return { ok: true, message: `${tool.definition.name} is bound to the host tool executor` };
        }
      };
      context.tools.register(contribution);
    }
  };
}

function descriptorFor(tool: AgentTool, includeRuntimeHooks = true): ToolDescriptorV1 {
  const effect = tool.definition.effect;
  return {
    name: tool.definition.name,
    description: tool.definition.description,
    parameters: tool.definition.parameters,
    effect: agentEffectForPlugin(effect),
    ...(includeRuntimeHooks && tool.definition.effectForArgs
      ? { effectForArgs: (argumentsValue: unknown) => agentEffectForPlugin(tool.definition.effectForArgs!(argumentsValue)) }
      : {}),
    idempotency: tool.definition.idempotency === "idempotent"
      ? "supported"
      : tool.definition.idempotency === "at-most-once"
        ? "required"
        : tool.definition.idempotency === "non-idempotent"
          ? "not-supported"
          : "none",
    resources: (tool.definition.resources ?? []).map(String),
    approval: tool.definition.approval === "always" ? "always" : tool.definition.approval === "on-write" ? "policy" : "never",
    timeoutMs: tool.definition.timeoutMs ?? 120_000,
    audited: tool.definition.audited === true
  };
}

function agentEffectForPlugin(effect: AgentTool["definition"]["effect"]): import("@hearth/plugin-api").PluginEffectKind {
  return effect === "read"
    ? "read"
    : effect === "local_write"
      ? "write"
      : effect === "external_write"
        ? "external-side-effect"
        : effect === "destructive"
          ? "process"
          : "none";
}

function toAgentContext(context: ToolCallContextV1) {
  return {
    workspaceRoot: context.workspaceRoot,
    outDir: context.outDir,
    permissions: {
      readRoots: [...context.permissions.readRoots],
      writeRoots: [...context.permissions.writeRoots],
      networkHosts: [...context.permissions.networkHosts],
      tools: [...context.permissions.tools],
      networkMode: context.permissions.networkMode as import("@hearth/core").TaskNetworkMode,
      approvalMode: context.permissions.approvalMode as import("@hearth/core").ApprovalMode,
      fullAccess: context.permissions.fullAccess
    },
    signal: context.signal,
    ...(context.taskId ? { taskId: context.taskId } : {}),
    ...(context.runId ? { runId: context.runId } : {}),
    ...(context.goalRoot ? { goalRoot: context.goalRoot } : {}),
    fullAccess: context.fullAccess,
    mode: context.mode
  };
}

function toToolResult(result: Awaited<ReturnType<AgentTool["execute"]>>): ToolResultV1 {
  return {
    content: result.content,
    ...(result.isError === undefined ? {} : { isError: result.isError }),
    ...(result.metadata ? { metadata: jsonObject(result.metadata) } : {}),
    ...(result.error ? { error: { code: result.error.code, ...(result.error.detail ? { detail: jsonObject(result.error.detail) } : {}) } } : {})
  };
}

function jsonObject(value: unknown): JsonObject {
  try {
    const parsed = JSON.parse(JSON.stringify(value)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as JsonObject : {};
  } catch {
    return {};
  }
}
