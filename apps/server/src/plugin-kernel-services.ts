import {
  HEARTH_SERVICE_IDS,
  type ContributionProbeResultV1,
  type HearthPluginContext,
  type HearthPluginManifestV1,
  type HearthServiceId,
  type JsonObject,
  type JsonSchema,
  type KernelServiceImplementationV1,
  type ServiceDefinitionV1,
  createEmptyManifest
} from "@hearth/plugin-api";
import type { HearthPluginRuntime } from "@hearth/plugin-runtime";
import type { HearthService } from "./service.ts";
import type { LibraryService } from "./library/service.ts";
import type { BackgroundToolService } from "./background-tools.ts";
import type { BrowserSessionManager } from "./browser-session.ts";
import type { BrowserEvidenceStore } from "./browser-evidence.ts";
import type { PluginHost } from "./plugin-host.ts";
import type { PluginTaskInvocationContext, PluginTaskService } from "./plugin-task-service.ts";
import { builtinPluginManifest } from "./plugin-manifest-factory.ts";

export const KERNEL_SERVICES_PLUGIN_ID = "hearth.kernel-services";
export const DOMAIN_SERVICES_PLUGIN_ID = "hearth.domain-services";

/** Domain capabilities owned by first-party providers, not by the kernel. */
export const DOMAIN_SERVICE_IDS: readonly HearthServiceId[] = [
  "hearth.context",
  "hearth.memory",
  "hearth.skills",
  "hearth.mcp",
  "hearth.browser",
  "hearth.library",
  "hearth.jobs"
];

/** Kernel-owned service bus. Domain services are intentionally excluded. */
export const KERNEL_SERVICE_IDS: readonly HearthServiceId[] = HEARTH_SERVICE_IDS.filter(
  (id) => !DOMAIN_SERVICE_IDS.includes(id)
);

export interface KernelServiceSources {
  service?: HearthService;
  context?: unknown;
  memory?: unknown;
  skills?: unknown;
  mcp?: unknown;
  /** Lazily resolved because the scheduler owns browser sessions. */
  browser?: () => { sessions: BrowserSessionManager; evidence: BrowserEvidenceStore } | null;
  library?: () => LibraryService | null;
  jobs?: () => BackgroundToolService | null;
  tasks?: () => PluginTaskService | null;
}

const RESOURCE_SERVICE_IDS: readonly HearthServiceId[] = ["hearth.browser", "hearth.library", "hearth.jobs"];

function schema(properties: Record<string, unknown>, required: string[] = []): JsonSchema {
  return { type: "object", properties, required, additionalProperties: true };
}

function definition(id: HearthServiceId, kernelOwned = true): ServiceDefinitionV1 {
  return {
    id,
    displayName: id.replace("hearth.", "Hearth "),
    version: "1.0.0",
    methods: [
      { name: "list", signature: "list(input?) => Promise<unknown>", requestSchema: schema({}), resultSchema: schema({}) },
      { name: "get", signature: "get({ id | name }) => Promise<unknown>", requestSchema: schema({ id: { type: "string" }, name: { type: "string" } }), resultSchema: {} },
      { name: "invoke", signature: "invoke(input, { signal }) => Promise<unknown>", requestSchema: schema({}), resultSchema: {} }
    ],
    effect: id === "hearth.tools" || id === "hearth.workflows" ? "write" : "read",
    defaultTimeoutMs: 30_000,
    cancellation: "abort-signal",
    compatibility: { minApiVersion: "hearth.plugin/v1", deprecatedSince: null },
    kernelOwned
  };
}

function tasksDefinition(): ServiceDefinitionV1 {
  return {
    id: "hearth.tasks",
    displayName: "Hearth Tasks",
    version: "1.0.0",
    methods: [
      {
        name: "listProjects",
        signature: "listProjects({ availableOnly? }) => Promise<PluginTaskProjectSummaryV1[]>",
        requestSchema: schema({ availableOnly: { type: "boolean" } }),
        resultSchema: { type: "array" }
      },
      {
        name: "listExecutors",
        signature: "listExecutors() => Promise<PluginTaskExecutorSummaryV1[]>",
        requestSchema: { type: "object", properties: {}, additionalProperties: false },
        resultSchema: { type: "array" }
      },
      {
        name: "create",
        signature: "create(PluginTaskCreateInputV1) => Promise<PluginTaskCreateResultV1>",
        requestSchema: schema({
          clientRequestId: { type: "string" },
          projectId: { type: "string" },
          title: { type: "string" },
          goal: { type: "string" },
          requestedProfile: { enum: ["read-only", "workspace"] }
        }, ["clientRequestId", "projectId", "title", "goal"]),
        resultSchema: schema({})
      },
      {
        name: "list",
        signature: "list({ status?, limit? }) => Promise<PluginTaskSummaryV1[]>",
        requestSchema: schema({ status: { type: "array" }, limit: { type: "number" } }),
        resultSchema: { type: "array" }
      },
      {
        name: "get",
        signature: "get({ taskId }) => Promise<PluginTaskDetailV1>",
        requestSchema: schema({ taskId: { type: "string" } }, ["taskId"]),
        resultSchema: schema({})
      },
      {
        name: "followUp",
        signature: "followUp({ taskId, message, clientRequestId }) => Promise<PluginTaskSummaryV1>",
        requestSchema: schema({ taskId: { type: "string" }, message: { type: "string" }, clientRequestId: { type: "string" } }, ["taskId", "message", "clientRequestId"]),
        resultSchema: schema({})
      },
      {
        name: "cancel",
        signature: "cancel({ taskId, reason?, clientRequestId }) => Promise<PluginTaskSummaryV1>",
        requestSchema: schema({ taskId: { type: "string" }, reason: { type: "string" }, clientRequestId: { type: "string" } }, ["taskId", "clientRequestId"]),
        resultSchema: schema({})
      }
    ],
    effect: "write",
    defaultTimeoutMs: 120_000,
    cancellation: "abort-signal",
    compatibility: { minApiVersion: "hearth.plugin/v1", deprecatedSince: null },
    kernelOwned: true
  };
}

function taskServiceImplementation(sources: KernelServiceSources): KernelServiceImplementationV1 {
  const resolve = (): PluginTaskService => {
    const service = sources.tasks?.() ?? null;
    if (!service) throw new Error("hearth.tasks 服务尚未就绪");
    return service;
  };
  return {
    get ready() {
      return Boolean(sources.tasks?.());
    },
    async list(input: unknown, context?: PluginTaskInvocationContext) {
      return await resolve().list(input, context);
    },
    async get(input, context?: PluginTaskInvocationContext) {
      return await resolve().get(input, context);
    },
    async invoke(input: unknown, context?: PluginTaskInvocationContext) {
      const args = objectInput(input);
      const method = String(args.method ?? "");
      const invocation = context as PluginTaskInvocationContext | undefined;
      if (method === "listProjects") return await resolve().listProjects(args.input, invocation);
      if (method === "listExecutors") return await resolve().listExecutors(args.input, invocation);
      if (method === "create") return await resolve().create(args.input, invocation);
      if (method === "list") return await resolve().list(args.input, invocation);
      if (method === "get") return await resolve().get(args.input, invocation);
      if (method === "followUp") return await resolve().followUp(args.input, invocation);
      if (method === "cancel") return await resolve().cancel(args.input, invocation);
      throw new Error(`hearth.tasks 不支持方法 ${method}`);
    },
    async listProjects(input: unknown, context?: PluginTaskInvocationContext) {
      return await resolve().listProjects(input, context);
    },
    async listExecutors(input: unknown, context?: PluginTaskInvocationContext) {
      return await resolve().listExecutors(input, context);
    },
    async create(input: unknown, context?: PluginTaskInvocationContext) {
      return await resolve().create(input, context);
    },
    async followUp(input: unknown, context?: PluginTaskInvocationContext) {
      return await resolve().followUp(input, context);
    },
    async cancel(input: unknown, context?: PluginTaskInvocationContext) {
      return await resolve().cancel(input, context);
    }
  } as KernelServiceImplementationV1 & Record<string, unknown>;
}


export function ensureKernelServices(request: import("@hearth/plugin-api").PluginGenerationRequestV1): import("@hearth/plugin-api").PluginGenerationRequestV1 {
  const next = structuredClone(request);
  for (const manifest of [kernelServicesManifest(), domainServicesManifest()]) {
    const existingManifestIndex = next.manifests.findIndex((item) => item.id === manifest.id);
    if (existingManifestIndex >= 0) next.manifests[existingManifestIndex] = manifest;
    else next.manifests.push(manifest);
    const existingEntry = next.profile.entries.find((entry) => entry.pluginId === manifest.id);
    if (!existingEntry) {
      next.profile.entries.unshift({
        id: manifest.id,
        pluginId: manifest.id,
        version: manifest.version,
        enabled: true,
        required: true,
        source: manifest.source,
        config: {},
        patchOrigin: "kernel"
      });
    }
  }
  return next;
}

export function kernelServicesManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(KERNEL_SERVICES_PLUGIN_ID, "内核服务");
  manifest.pluginType = "host";
  manifest.description = "内核持有的类型化服务：工具、模型、执行器、提示词、触发器、路由与诊断；插件只能消费，不能替换。";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "critical";
  manifest.services.provides = KERNEL_SERVICE_IDS.map((id) => ({ definitionId: id, version: "1.0.0", priority: 1000 }));
  manifest.configSchema = { type: "object", additionalProperties: false };
  return manifest;
}

export function domainServicesManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(DOMAIN_SERVICES_PLUGIN_ID, "领域服务");
  manifest.pluginType = "host";
  manifest.description = "上下文、记忆、技能与 MCP 的第一方服务提供者；禁用后依赖它的插件进入等待。";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "critical";
  manifest.services.provides = DOMAIN_SERVICE_IDS.map((id) => ({ definitionId: id, version: "1.0.0", priority: 1000 }));
  manifest.configSchema = { type: "object", additionalProperties: false };
  return manifest;
}

function objectInput(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function sourceValue(source: unknown, method: string): ((input?: unknown) => Promise<unknown> | unknown) | null {
  if (!source || typeof source !== "object") return null;
  const value = (source as Record<string, unknown>)[method];
  return typeof value === "function" ? value.bind(source) as (input?: unknown) => Promise<unknown> | unknown : null;
}

async function callSource(source: unknown, methods: string[], input: unknown): Promise<unknown> {
  for (const method of methods) {
    const fn = sourceValue(source, method);
    if (fn) return await fn(input);
  }
  return null;
}

function sourceFor(id: HearthServiceId, sources: KernelServiceSources): unknown {
  if (id === "hearth.context") return sources.context;
  if (id === "hearth.memory") return sources.memory;
  if (id === "hearth.skills") return sources.skills;
  if (id === "hearth.mcp") return sources.mcp;
  return null;
}

function implementation(
  id: HearthServiceId,
  host: PluginHost,
  runtime: HearthPluginRuntime,
  sources: KernelServiceSources,
  generationId: string
): KernelServiceImplementationV1 {
  const list = async (): Promise<unknown> => {
    const capability = host.capabilitiesFor(generationId);
    if (id === "hearth.tools") return capability.tools.map((item) => item.descriptor);
    if (id === "hearth.models") return capability.models;
    if (id === "hearth.executors") return capability.executors;
    if (id === "hearth.prompts") return capability.prompts.map(({ compose: _compose, ...item }) => item);
    if (id === "hearth.triggers") return capability.triggers.map(({ dryRun: _dryRun, ...item }) => item);
    if (id === "hearth.workflows") return capability.workflows.map(({ run: _run, ...item }) => item);
    if (id === "hearth.routes") return capability.routes.map(({ handler: _handler, probe: _probe, ...item }) => item);
    if (id === "hearth.ui") return capability.ui;
    if (id === "hearth.diagnostics") return runtime.diagnostics();
    return callSource(sourceFor(id, sources), ["list", "all", "snapshot"], undefined);
  };
  const get = async (input: unknown): Promise<unknown> => {
    const args = objectInput(input);
    const requested = String(args.id ?? args.name ?? args.serviceId ?? "");
    const capability = host.capabilitiesFor(generationId);
    if (id === "hearth.tools") return capability.tools.find((item) => item.descriptor.name === requested)?.descriptor ?? null;
    if (id === "hearth.models") return capability.models.find((item) => item.id === requested) ?? null;
    if (id === "hearth.executors") return capability.executors.find((item) => item.id === requested) ?? null;
    if (id === "hearth.prompts") return capability.prompts.find((item) => item.id === requested) ?? null;
    if (id === "hearth.triggers") return capability.triggers.find((item) => item.id === requested) ?? null;
    if (id === "hearth.workflows") return capability.workflows.find((item) => item.id === requested) ?? null;
    if (id === "hearth.routes") return capability.routes.find((item) => item.id === requested) ?? null;
    if (id === "hearth.ui") return capability.ui.find((item) => item.id === requested) ?? null;
    if (id === "hearth.diagnostics") return runtime.diagnostics(requested || undefined);
    return callSource(sourceFor(id, sources), ["get", "read", "inspect"], input);
  };
  const invoke = async (input: unknown, context?: { signal?: AbortSignal }): Promise<unknown> => {
    const args = objectInput(input);
    const signal = context?.signal ?? AbortSignal.timeout(30_000);
    const capability = host.capabilitiesFor(generationId);
    if (id === "hearth.tools") {
      const name = String(args.name ?? args.tool ?? "");
      const contribution = capability.toolEntries.find((item) => item.contribution.descriptor.name === name)?.contribution;
      if (!contribution) throw new Error(`工具不可用：${name}`);
      return contribution.execute(args.arguments ?? args.input ?? {}, {
        taskId: typeof args.taskId === "string" ? args.taskId : null,
        runId: typeof args.runId === "string" ? args.runId : null,
        generationId: generationId,
        signal,
        workspaceRoot: process.cwd(),
        outDir: process.cwd(),
        goalRoot: null,
        fullAccess: false,
        mode: "build",
        permissions: {
          readRoots: [],
          writeRoots: [],
          networkHosts: [],
          tools: [name],
          approvalMode: "workspace",
          networkMode: "deny",
          fullAccess: false
        }
      });
    }
    if (id === "hearth.prompts") {
      const promptId = String(args.id ?? args.name ?? "");
      const prompt = capability.prompts.find((item) => item.id === promptId);
      if (!prompt) throw new Error(`prompt 不可用：${promptId}`);
      return prompt.compose({
        generationId: generationId,
        taskId: typeof args.taskId === "string" ? args.taskId : null,
        conversationId: typeof args.conversationId === "string" ? args.conversationId : null,
        workspaceRoot: typeof args.workspaceRoot === "string" ? args.workspaceRoot : null,
        values: objectInput(args.values) as Record<string, string>
      });
    }
    if (id === "hearth.triggers") {
      const triggerId = String(args.id ?? args.name ?? "");
      const trigger = capability.triggers.find((item) => item.id === triggerId);
      if (!trigger) throw new Error(`trigger 不可用：${triggerId}`);
      return trigger.dryRun(objectInput(args.config) as JsonObject);
    }
    if (id === "hearth.workflows") {
      const workflowId = String(args.id ?? args.name ?? "");
      const workflow = capability.workflows.find((item) => item.id === workflowId);
      if (!workflow) throw new Error(`workflow 不可用：${workflowId}`);
      return workflow.run(objectInput(args.input) as JsonObject, {
        generationId: generationId,
        signal,
        dryRun: args.dryRun !== false
      });
    }
    if (id === "hearth.routes") {
      const routeId = String(args.id ?? args.name ?? "");
      const route = capability.routes.find((item) => item.id === routeId);
      if (!route) throw new Error(`route 不可用：${routeId}`);
      if (args.dryRun !== false && route.probe) return route.probe({ generationId: generationId, pluginId: KERNEL_SERVICES_PLUGIN_ID, config: {}, signal, dryRun: true });
      return route.handler({
        method: route.method,
        path: typeof args.path === "string" ? args.path : route.path,
        query: Object.fromEntries(Object.entries(objectInput(args.query)).map(([key, value]) => [key, String(value)])),
        headers: Object.fromEntries(Object.entries(objectInput(args.headers)).map(([key, value]) => [key, String(value)])),
        body: args.body ?? null,
        signal
      });
    }
    return callSource(sourceFor(id, sources), ["invoke", "call", "search", "read", "inspect"], input);
  };
  return { ready: true, list, get, invoke };
}

export function createKernelServicesComponent(input: {
  host: PluginHost;
  runtime: HearthPluginRuntime;
  sources: KernelServiceSources;
}) {
  return (context: HearthPluginContext): void => {
    for (const id of KERNEL_SERVICE_IDS) {
      const serviceDefinition = id === "hearth.tasks" ? tasksDefinition() : definition(id);
      const serviceImplementation = id === "hearth.tasks"
        ? taskServiceImplementation(input.sources)
        : implementation(id, input.host, input.runtime, input.sources, context.generationId);
      context.provide<unknown>({
        definition: serviceDefinition,
        providerId: `kernel:${id}`,
        priority: 1000,
        implementation: serviceImplementation,
        async healthCheck() {
          const started = performance.now();
          return {
            status: serviceImplementation.ready === false ? "degraded" : "healthy",
            checkedAt: new Date().toISOString(),
            latencyMs: Math.round(performance.now() - started),
            message: `kernel service ${id} ready`
          };
        }
      });
    }
  };
}

export function createDomainServicesComponent(input: {
  host: PluginHost;
  runtime: HearthPluginRuntime;
  sources: KernelServiceSources;
}) {
  return (context: HearthPluginContext): void => {
    for (const id of DOMAIN_SERVICE_IDS) {
      if (RESOURCE_SERVICE_IDS.includes(id)) {
        const resolve = resourceServiceValue(id, input.sources);
        context.provide<unknown>({
          definition: definition(id, false),
          providerId: `domain:${id}`,
          priority: 1000,
          implementation: resolve.value,
          async healthCheck() {
            const started = performance.now();
            return {
              status: resolve.ready ? "healthy" : "degraded",
              checkedAt: new Date().toISOString(),
              latencyMs: Math.round(performance.now() - started),
              message: resolve.ready ? `domain service ${id} ready` : `domain service ${id} 未接入宿主来源`
            };
          }
        });
        continue;
      }
      context.provide<unknown>({
        definition: definition(id, false),
        providerId: `domain:${id}`,
        priority: 1000,
        implementation: implementation(id, input.host, input.runtime, input.sources, context.generationId),
        async healthCheck() {
          const started = performance.now();
          const value = implementation(id, input.host, input.runtime, input.sources, context.generationId);
          return {
            status: value.ready === false ? "degraded" : "healthy",
            checkedAt: new Date().toISOString(),
            latencyMs: Math.round(performance.now() - started),
            message: `domain service ${id} ready`
          };
        }
      });
    }
  };
}

/**
 * Browser, library and job capabilities are host singletons; expose them as
 * domain services so plugins depend on a service contract instead of the host
 * object graph. Missing sources stay degraded and expose empty values.
 */
function resourceServiceValue(
  id: HearthServiceId,
  sources: KernelServiceSources
): { ready: boolean; value: unknown } {
  if (id === "hearth.browser") {
    const browser = sources.browser?.() ?? null;
    return {
      ready: Boolean(browser?.sessions && browser.evidence),
      value: {
        get sessions() {
          return sources.browser?.()?.sessions ?? null;
        },
        get evidence() {
          return sources.browser?.()?.evidence ?? null;
        }
      }
    };
  }
  if (id === "hearth.library") {
    const library = sources.library?.() ?? null;
    return { ready: Boolean(library), value: library ?? {} };
  }
  const jobs = sources.jobs?.() ?? null;
  return { ready: Boolean(jobs), value: jobs ?? {} };
}
