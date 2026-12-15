import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { HearthStore } from "@hearth/eventlog";
import {
  HOST_RENDERERS,
  UI_SLOTS,
  isTrustedLocalComponent,
  pluginDiagnostic,
  type HearthGenerationV1,
  type HearthPluginHandleV1,
  type JsonObject,
  type ModeContributionV1,
  type PluginDiagnosticV1,
  type PromptSectionContributionV1,
  type RouteContributionV1,
  type RunToolContributionV1,
  type RuntimePluginComponentV1,
  type ServiceProviderRecordV1,
  type TriggerContributionV1,
  type UiContributionV1,
  type WorkflowContributionV1
} from "@hearth/plugin-api";
import { HearthPluginRuntime } from "@hearth/plugin-runtime";
import {
  SqlitePluginStateStore,
  type SqlitePluginAuditRepository
} from "@hearth/plugin-manager";
import { SqlitePluginSecretStore } from "./plugin-secrets.ts";
import type { SecretBox } from "./secrets.ts";
import type { PluginHost } from "./plugin-host.ts";
import { PluginHostError } from "./plugin-host-errors.ts";
import { createWorkerPluginComponent } from "./plugin-worker-runtime.ts";
import type { FirstPartyComponentRegistry } from "./plugin-first-party-components.ts";

export interface MountedGeneration {
  generation: HearthGenerationV1;
  runtime: HearthPluginRuntime;
  handles: HearthPluginHandleV1[];
  unsubscribes: Array<() => void>;
}

export interface PluginCapabilityView {
  generationId: string;
  tools: ReturnType<HearthPluginRuntime["toolsSnapshot"]>;
  toolEntries: ReturnType<HearthPluginRuntime["toolEntriesSnapshot"]>;
  runToolEntries: Array<{ pluginId: string; contribution: RunToolContributionV1 }>;
  modeEntries: Array<{ pluginId: string; contribution: ModeContributionV1 }>;
  models: ReturnType<HearthPluginRuntime["modelsSnapshot"]>;
  modelEntries: ReturnType<HearthPluginRuntime["modelEntriesSnapshot"]>;
  executors: ReturnType<HearthPluginRuntime["executorsSnapshot"]>;
  executorEntries: ReturnType<HearthPluginRuntime["executorEntriesSnapshot"]>;
  prompts: PromptSectionContributionV1[];
  routes: RouteContributionV1[];
  routeEntries: ReturnType<HearthPluginRuntime["routeEntriesSnapshot"]>;
  triggers: TriggerContributionV1[];
  triggerEntries: ReturnType<HearthPluginRuntime["triggerEntriesSnapshot"]>;
  workflows: WorkflowContributionV1[];
  workflowEntries: ReturnType<HearthPluginRuntime["workflowEntriesSnapshot"]>;
  ui: UiContributionV1[];
  uiEntries: Array<{ pluginId: string; contribution: UiContributionV1 }>;
  providers: ServiceProviderRecordV1[];
}

export interface GenerationMountDependencies {
  host: PluginHost;
  dataDir: string;
  activationTimeoutMs: number;
  store: HearthStore;
  secretBox: SecretBox;
  now: () => Date;
  audit: Pick<SqlitePluginAuditRepository, "record">;
  components: FirstPartyComponentRegistry;
  forwardDiagnostic(diagnostic: PluginDiagnosticV1): void;
}

export function isHostRenderableUi(ui: UiContributionV1): boolean {
  if (!(UI_SLOTS as readonly string[]).includes(ui.slot)) return false;
  if (HOST_RENDERERS.includes(ui.renderer as never)) return true;
  return ui.renderer === "trusted-local-component" && isTrustedLocalComponent(ui.component);
}

export function sortGenerationEntries(generation: HearthGenerationV1) {
  const byId = new Map(generation.entries.map((entry) => [entry.id, entry]));
  const ordered: typeof generation.entries = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) return;
    visiting.add(id);
    const entry = byId.get(id);
    if (entry) {
      const node = generation.dependencyGraph.find((item) => item.entryId === id);
      for (const dependency of node?.dependsOn ?? []) visit(dependency);
      ordered.push(entry);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const entry of generation.entries) visit(entry.id);
  return ordered;
}

function contributionDiagnostic(pluginId: string, generationId: string, message: string): PluginDiagnosticV1 {
  return {
    code: "DECLARATIVE_EXECUTABLE_REQUIRED",
    severity: "warning",
    pluginId,
    generationId,
    stage: "activation",
    message,
    details: {},
    repairAction: null,
    nextStep: "为该贡献提供 host 或 worker 入口，或在 manifest 中只声明数据型 UI/route contribution"
  };
}

function pluginEntryPath(entry: HearthGenerationV1["entries"][number], dataDir: string): string {
  if (!entry.manifest.entry) throw new Error(`插件 ${entry.pluginId} 未声明入口`);
  const locator = entry.source.locator;
  const root = isAbsolute(locator) ? locator : resolve(dataDir, "plugins", locator);
  return isAbsolute(entry.manifest.entry) ? entry.manifest.entry : resolve(root, entry.manifest.entry);
}

async function importPluginComponent(entry: HearthGenerationV1["entries"][number], dataDir: string): Promise<RuntimePluginComponentV1> {
  const entryPath = pluginEntryPath(entry, dataDir);
  const module = await import(`${pathToFileURL(entryPath).href}?generation=${encodeURIComponent(entry.id)}`) as Record<string, unknown>;
  const component = module.activate ?? module.default ?? module.hearthPlugin;
  if (typeof component !== "function") throw new Error(`插件入口 ${entryPath} 没有导出 activate/default 函数`);
  return component as RuntimePluginComponentV1;
}

function declarativeComponent(entry: HearthGenerationV1["entries"][number]): RuntimePluginComponentV1 {
  return (context) => {
    for (const ui of entry.manifest.contributions.ui) context.ui.register(ui);
    for (const trigger of entry.manifest.contributions.triggers) {
      context.triggers.register({
        ...trigger,
        async dryRun(config) {
          const cron = typeof config.cron === "string" ? config.cron : null;
          const nextRuns = cron ? [new Date(Date.now() + 60_000).toISOString()] : [];
          return { valid: Boolean(cron || trigger.kind !== "cron"), nextRuns, diagnostics: [] };
        }
      });
    }
    for (const workflow of entry.manifest.contributions.workflows) {
      context.workflows.register({
        ...workflow,
        async run() {
          return { delegatedToKernel: true };
        }
      });
    }
    for (const route of entry.manifest.contributions.routes) {
      const configured = entry.config.routes && typeof entry.config.routes === "object"
        ? (entry.config.routes as JsonObject)[route.id]
        : undefined;
      context.routes.register({
        ...route,
        async handler() {
          if (configured && typeof configured === "object" && !Array.isArray(configured)) {
            return configured as { status?: number; headers?: Record<string, string>; body?: unknown };
          }
          return { status: 501, body: { error: "DECLARATIVE_ROUTE_UNAVAILABLE", message: "route 需要 host 或 worker 实现" } };
        }
      });
    }
    if (entry.manifest.contributions.tools.length || entry.manifest.contributions.executors.length) {
      context.diagnostics.report(contributionDiagnostic(
        entry.pluginId,
        context.generationId,
        "声明式插件包含执行型贡献，已保留元数据但未注册不可信的空实现"
      ));
    }
  };
}

async function resolvePluginComponent(
  deps: GenerationMountDependencies,
  entry: HearthGenerationV1["entries"][number],
  runtime: HearthPluginRuntime,
  generation: HearthGenerationV1
): Promise<RuntimePluginComponentV1> {
  const firstParty = deps.components.resolve({ host: deps.host, runtime, entry });
  if (firstParty) return firstParty;
  if (entry.manifest.pluginType === "declarative") return declarativeComponent(entry);
  if (entry.manifest.pluginType === "worker") {
    return createWorkerPluginComponent({
      pluginId: entry.pluginId,
      generationId: generation.generationId,
      entryPath: pluginEntryPath(entry, deps.dataDir),
      config: entry.config,
      activationTimeoutMs: deps.activationTimeoutMs,
      logger: {
        debug: (message, details) => console.debug(`[plugin-worker:${entry.pluginId}]`, message, details ?? ""),
        info: (message, details) => console.info(`[plugin-worker:${entry.pluginId}]`, message, details ?? ""),
        warn: (message, details) => console.warn(`[plugin-worker:${entry.pluginId}]`, message, details ?? ""),
        error: (message, details) => console.error(`[plugin-worker:${entry.pluginId}]`, message, details ?? "")
      }
    });
  }
  if (entry.manifest.pluginType === "host") {
    const diagnostic = pluginDiagnostic({
      code: "PLUGIN_COMPONENT_UNRESOLVED",
      severity: "error",
      pluginId: entry.pluginId,
      generationId: generation.generationId,
      stage: "activation",
      message: `宿主型插件 ${entry.pluginId} 没有注册组件解析器`,
      details: { pluginId: entry.pluginId, pluginType: entry.manifest.pluginType },
      repairAction: null,
      nextStep: "为该插件注册 firstPartyComponents 解析器，或改用 declarative/worker 入口"
    });
    deps.forwardDiagnostic(diagnostic);
    throw new PluginHostError("PLUGIN_COMPONENT_UNRESOLVED", diagnostic.message, { pluginId: entry.pluginId });
  }
  if (entry.manifest.entry) return importPluginComponent(entry, deps.dataDir);
  const diagnostic = pluginDiagnostic({
    code: "PLUGIN_ENTRY_REQUIRED",
    severity: "error",
    pluginId: entry.pluginId,
    generationId: generation.generationId,
    stage: "activation",
    message: `插件 ${entry.pluginId} 缺少可执行入口`,
    details: { pluginId: entry.pluginId, pluginType: entry.manifest.pluginType },
    repairAction: null,
    nextStep: "在 manifest 中声明 entry，或把插件类型改为 declarative"
  });
  deps.forwardDiagnostic(diagnostic);
  throw new PluginHostError("PLUGIN_ENTRY_REQUIRED", diagnostic.message, { pluginId: entry.pluginId });
}

export async function mountGeneration(
  deps: GenerationMountDependencies,
  generation: HearthGenerationV1,
  signal = new AbortController().signal
): Promise<MountedGeneration> {
  const runtime = new HearthPluginRuntime({
    activationTimeoutMs: deps.activationTimeoutMs,
    stateStore: new SqlitePluginStateStore(deps.store, generation.generationId, deps.now),
    secretStore: (pluginId) => new SqlitePluginSecretStore(deps.store, deps.secretBox, pluginId, generation.generationId, deps.now),
    logger: {
      debug: (message, details) => console.debug(`[plugin:${generation.generationId}]`, message, details ?? ""),
      info: (message, details) => console.info(`[plugin:${generation.generationId}]`, message, details ?? ""),
      warn: (message, details) => console.warn(`[plugin:${generation.generationId}]`, message, details ?? ""),
      error: (message, details) => console.error(`[plugin:${generation.generationId}]`, message, details ?? "")
    }
  });
  const unsubscribes: Array<() => void> = [];
  unsubscribes.push(runtime.onDiagnostic((event) => deps.forwardDiagnostic(event.diagnostic)));
  const handles: HearthPluginHandleV1[] = [];
  try {
    for (const entry of sortGenerationEntries(generation)) {
      if (signal.aborted) throw new Error("插件 generation 激活已取消");
      if (!entry.enabled || entry.activation === "rejected" || entry.activation === "degraded") continue;
      const component = await resolvePluginComponent(deps, entry, runtime, generation);
      const handle = runtime.mount(entry.manifest, component, entry.config, { generationId: generation.generationId });
      handles.push(handle);
      try {
        await handle.ready;
      } catch (error) {
        if (entry.required) throw error;
        deps.audit.record({
          eventType: "plugin.optional.activation-failed",
          pluginId: entry.pluginId,
          payload: { generationId: generation.generationId, message: error instanceof Error ? error.message : String(error) }
        });
      }
    }
    return { generation, runtime, handles, unsubscribes };
  } catch (error) {
    for (const handle of handles.reverse()) await handle.dispose().catch(() => undefined);
    for (const off of unsubscribes.splice(0)) off();
    await runtime.dispose().catch(() => undefined);
    throw error;
  }
}

export async function disposeMounted(mounted: MountedGeneration): Promise<void> {
  for (const handle of [...mounted.handles].reverse()) await handle.dispose().catch(() => undefined);
  for (const off of mounted.unsubscribes.splice(0)) off();
  await mounted.runtime.dispose().catch(() => undefined);
}

export function capabilityView(mounted: MountedGeneration): PluginCapabilityView {
  const { generation, runtime } = mounted;
  const ui = runtime.uiSnapshot();
  const uiEntries = ui.map((contribution) => {
    const owner = generation.entries.find((entry) => entry.manifest.contributions.ui.some((descriptor) => (
      descriptor.id === contribution.id && descriptor.slot === contribution.slot
    )));
    return { pluginId: owner?.pluginId ?? "unknown", contribution };
  });
  return {
    generationId: generation.generationId,
    tools: runtime.toolsSnapshot(),
    toolEntries: runtime.toolEntriesSnapshot(),
    runToolEntries: runtime.runToolEntriesSnapshot(),
    modeEntries: runtime.modeEntriesSnapshot(),
    models: runtime.modelsSnapshot(),
    modelEntries: runtime.modelEntriesSnapshot(),
    executors: runtime.executorsSnapshot(),
    executorEntries: runtime.executorEntriesSnapshot(),
    prompts: runtime.promptsSnapshot(),
    routes: runtime.routesSnapshot(),
    routeEntries: runtime.routeEntriesSnapshot(),
    triggers: runtime.triggersSnapshot(),
    triggerEntries: runtime.triggerEntriesSnapshot(),
    workflows: runtime.workflowsSnapshot(),
    workflowEntries: runtime.workflowEntriesSnapshot(),
    ui,
    uiEntries,
    providers: runtime.serviceProviders()
  };
}

/** Empty view used when a generation is unknown or not yet mounted. */
export function emptyCapabilityView(
  generationId: string,
  generation: HearthGenerationV1 | null = null
): PluginCapabilityView {
  const ui = generation?.contributions.ui ?? [];
  return {
    generationId,
    tools: [],
    toolEntries: [],
    runToolEntries: [],
    modeEntries: [],
    models: [],
    modelEntries: [],
    executors: [],
    executorEntries: [],
    prompts: [],
    routes: [],
    routeEntries: [],
    triggers: [],
    triggerEntries: [],
    workflows: [],
    workflowEntries: [],
    ui,
    uiEntries: ui.map((contribution) => ({ pluginId: "unknown", contribution })),
    providers: generation?.providers ?? []
  };
}
