import type { AgentTool, AgentToolContext, AgentToolEffect, AgentToolResource, AgentToolResult } from "@hearth/agent-runtime";
import type {
  JsonObject,
  PluginEffectKind,
  RunSurfaceV1,
  RuntimeToolContributionV1,
  ToolCallContextV1,
  ToolDescriptorV1,
  ToolResultV1
} from "@hearth/plugin-api";

/**
 * Bidirectional adapter between the agent runtime's `AgentTool` and the plugin
 * API's `RuntimeToolContributionV1`.
 *
 * Both first-party plugins and third-party tools go through this bridge so the
 * agent tool surface and the generation capability registry never describe the
 * same tool twice in different words.
 */
export interface ToolContributionMarker {
  /** Evaluated when a run's tool surface is built. */
  enabled?: ((surface: RunSurfaceV1) => boolean) | undefined;
  requiresRunScope?: boolean | undefined;
}

export function toolDescriptorFor(tool: AgentTool, marker: ToolContributionMarker = {}): ToolDescriptorV1 {
  const definition = tool.definition;
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    effect: agentEffectForPlugin(definition.effect),
    ...(definition.effectForArgs
      ? { effectForArgs: (argumentsValue: unknown) => agentEffectForPlugin(definition.effectForArgs!(argumentsValue)) }
      : {}),
    ...(marker.enabled ? { enabled: marker.enabled } : {}),
    ...(marker.requiresRunScope ? { requiresRunScope: true } : {}),
    idempotency: definition.idempotency === "idempotent"
      ? "supported"
      : definition.idempotency === "at-most-once"
        ? "required"
        : definition.idempotency === "non-idempotent"
          ? "not-supported"
          : "none",
    resources: (definition.resources ?? []).map(String),
    approval: definition.approval === "always" ? "always" : definition.approval === "on-write" ? "policy" : "never",
    timeoutMs: definition.timeoutMs ?? 120_000,
    audited: definition.audited === true
  };
}

export function runtimeToolContributionFor(
  tool: AgentTool,
  marker: ToolContributionMarker = {}
): RuntimeToolContributionV1 {
  return {
    descriptor: toolDescriptorFor(tool, marker),
    async execute(input, context) {
      const result = await tool.execute(input, agentContextFromCall(context));
      return pluginResultFromAgent(result);
    },
    async probe() {
      return { ok: true, message: `${tool.definition.name} 绑定到宿主工具执行器` };
    }
  };
}

export function agentEffectForPlugin(effect: AgentTool["definition"]["effect"]): PluginEffectKind {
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

/**
 * Strip runtime hooks so the descriptor can be hashed, persisted and cloned into
 * a generation manifest.
 */
export function jsonToolDescriptor(descriptor: ToolDescriptorV1): ToolDescriptorV1 {
  const { effectForArgs: _effectForArgs, enabled: _enabled, requiresRunScope: _requiresRunScope, ...json } = descriptor;
  return json;
}

function pluginEffectForAgent(effect: PluginEffectKind): AgentToolEffect {
  if (effect === "read" || effect === "none") return "read";
  if (effect === "write") return "local_write";
  if (effect === "external-side-effect") return "external_write";
  return "unknown";
}

const AGENT_RESOURCES = new Set([
  "filesystem",
  "network",
  "process",
  "browser",
  "screen",
  "desktop",
  "memory",
  "task",
  "user"
]);

function agentResources(descriptor: ToolDescriptorV1): AgentToolResource[] {
  const resources = new Set<AgentToolResource>();
  for (const resource of descriptor.resources) {
    if (AGENT_RESOURCES.has(resource)) resources.add(resource as AgentToolResource);
  }
  return [...resources];
}

/**
 * Wrap a plugin tool contribution for the agent runtime.
 *
 * The tool always executes through the contribution, so the host keeps the
 * ledger, timeout and approval behaviour of the pinned generation.
 */
export function agentToolForContribution(
  pluginId: string,
  contribution: RuntimeToolContributionV1,
  generationId: string
): AgentTool {
  const descriptor = contribution.descriptor;
  return {
    definition: {
      name: descriptor.name,
      description: `[${pluginId}] ${descriptor.description}`,
      parameters: descriptor.parameters,
      executionMode: descriptor.effect === "read" || descriptor.effect === "none" ? "parallel" : "sequential",
      timeoutMs: descriptor.timeoutMs,
      effect: pluginEffectForAgent(descriptor.effect),
      ...(descriptor.effectForArgs
        ? { effectForArgs: (argumentsValue: unknown) => pluginEffectForAgent(descriptor.effectForArgs!(argumentsValue)) }
        : {}),
      idempotency: descriptor.idempotency === "none" ? "non-idempotent"
        : descriptor.idempotency === "not-supported" ? "non-idempotent"
          : descriptor.idempotency === "required" ? "at-most-once" : "idempotent",
      resources: agentResources(descriptor),
      approval: descriptor.approval === "always" ? "always" : descriptor.approval === "policy" ? "on-write" : "never",
      audited: descriptor.audited
    },
    async execute(input, context): Promise<AgentToolResult> {
      try {
        const result = await contribution.execute(input, callContextFromAgent(context, generationId));
        return agentResultFromPlugin(result);
      } catch (error) {
        return {
          content: JSON.stringify({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            ...(error && typeof error === "object" && "code" in error ? { code: String((error as { code: unknown }).code) } : {})
          }),
          isError: true
        };
      }
    }
  };
}

/** Translate the plugin call context into an agent tool context. */
export function agentContextFromCall(context: ToolCallContextV1): AgentToolContext {
  return {
    workspaceRoot: context.workspaceRoot,
    outDir: context.outDir,
    permissions: {
      readRoots: [...context.permissions.readRoots],
      writeRoots: [...context.permissions.writeRoots],
      networkHosts: [...context.permissions.networkHosts],
      tools: [...context.permissions.tools],
      networkMode: context.permissions.networkMode as AgentToolContext["permissions"]["networkMode"],
      approvalMode: context.permissions.approvalMode as AgentToolContext["permissions"]["approvalMode"],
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

/** Translate an agent tool context into the plugin call context. */
export function callContextFromAgent(context: AgentToolContext, generationId: string): ToolCallContextV1 {
  const profile = context.permissions.profile;
  const fullAccess = profile === "trusted" || profile === "danger"
    ? true
    : profile
      ? false
      : context.permissions.fullAccess === true && context.permissions.approvalMode === "full";
  return {
    taskId: context.taskId ?? null,
    runId: context.runId ?? null,
    generationId,
    signal: context.signal,
    workspaceRoot: context.workspaceRoot,
    outDir: context.outDir,
    goalRoot: context.goalRoot ?? null,
    fullAccess,
    mode: context.mode ?? "build",
    permissions: {
      readRoots: context.permissions.readRoots,
      writeRoots: context.permissions.writeRoots,
      networkHosts: context.permissions.networkHosts,
      tools: context.permissions.tools,
      approvalMode: String(context.permissions.approvalMode ?? "workspace"),
      networkMode: String(context.permissions.networkMode ?? "deny"),
      fullAccess
    }
  };
}

export function pluginResultFromAgent(result: AgentToolResult): ToolResultV1 {
  return {
    content: result.content,
    ...(result.isError === undefined ? {} : { isError: result.isError }),
    ...(result.metadata ? { metadata: jsonObject(result.metadata) } : {}),
    ...(result.error ? { error: { code: result.error.code, ...(result.error.detail ? { detail: jsonObject(result.error.detail) } : {}) } } : {})
  };
}

export function agentResultFromPlugin(result: ToolResultV1): AgentToolResult {
  return {
    content: result.content,
    ...(result.isError ? { isError: true } : {}),
    ...(result.error ? { error: { code: result.error.code as never, ...(result.error.detail ? { detail: jsonObject(result.error.detail) } : {}) } } : {}),
    ...(result.metadata ? { metadata: jsonObject(result.metadata) as never } : {})
  };
}

export function jsonObject(value: unknown): JsonObject {
  try {
    const parsed = JSON.parse(JSON.stringify(value)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as JsonObject : {};
  } catch {
    return {};
  }
}
