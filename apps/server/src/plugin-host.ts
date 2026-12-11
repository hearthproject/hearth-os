import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import type { HearthStore } from "@hearth/eventlog";
import {
  HOST_RENDERERS,
  UI_SLOTS,
  pluginDiagnostic,
  isTrustedLocalComponent,
  type ContributionProbeContextV1,
  type ContributionProbeResultV1,
  type HearthGenerationV1,
  type HearthPluginManifestV1,
  type HearthProfileV1,
  type JsonObject,
  type JsonSchema,
  type PluginChangePlanV1,
  type PluginGenerationRequestV1,
  type PluginOperationV1,
  type PluginDiagnosticV1,
  type PluginPatchOperationV1,
  type PromptSectionContributionV1,
  type RouteContributionV1,
  type RuntimePluginComponentV1,
  type ServiceProviderRecordV1,
  type UiContributionV1,
  type WorkflowContributionV1,
  type TriggerContributionV1
} from "@hearth/plugin-api";
import {
  PluginManager,
  SqlitePluginAuditRepository,
  SqlitePluginChangePlanRepository,
  SqlitePluginGenerationRepository,
  SqlitePluginOperationRepository,
  SqlitePluginStateStore,
  buildGeneration,
  diffGenerations,
  type ApplyPluginRequestV1,
  type ApplyPluginResultV1,
  type PluginOperationRepository,
  type PluginOperationEventV1
} from "@hearth/plugin-manager";
import { HearthPluginRuntime } from "@hearth/plugin-runtime";
import { syncExecutorContributions } from "./executors.ts";
import {
  PluginPackageInstaller,
  type InterruptedPackageRecovery,
  type PluginPackageInstallInput,
  type PluginPackageInstallResult
} from "./plugin-installer.ts";
import { SqlitePluginSecretStore } from "./plugin-secrets.ts";
import { SecretBox } from "./secrets.ts";
import { preparePluginPlan, type PreparedPluginPlan } from "./plugin-plan.ts";
import { DOMAIN_SERVICES_PLUGIN_ID, KERNEL_SERVICES_PLUGIN_ID, createDomainServicesComponent, createKernelServicesComponent, ensureKernelServices, type KernelServiceSources } from "./plugin-kernel-services.ts";
import { buildGenerationCapabilitySnapshot, compareShadow, type ShadowComparisonV1 } from "./plugin-shadow.ts";
import { BUILTIN_TOOLS_PLUGIN_ID, createBuiltinToolsComponent, ensureBuiltinToolsPlugin } from "./plugin-builtin-tools.ts";
import {
  FIRST_PARTY_HOOKS_PLUGIN_ID,
  FIRST_PARTY_MODELS_PLUGIN_ID,
  FIRST_PARTY_PROMPTS_PLUGIN_ID,
  createFirstPartyRuntimeComponent,
  ensureFirstPartyRuntimePlugins,
  executorIdForFirstPartyPlugin,
  firstPartyDomainForPlugin
} from "./plugin-first-party-runtime.ts";
import { createWorkerPluginComponent } from "./plugin-worker-runtime.ts";

declare module "fastify" {
  interface FastifyInstance {
    pluginHost: PluginHost;
  }
}

export const PLUGIN_RUNTIME_MODES = ["legacy", "shadow", "plugin"] as const;
export type PluginRuntimeMode = (typeof PLUGIN_RUNTIME_MODES)[number];

export const PLUGIN_PROFILE_FILENAME = "plugin-profile.json";

export interface PluginHostOptions {
  store: HearthStore;
  dataDir: string;
  hearthVersion?: string;
  mode?: PluginRuntimeMode;
  executorSettingsPath?: string;
  kernelServices?: KernelServiceSources;
  now?: () => Date;
  secretBox?: SecretBox;
}

export interface PluginCapabilityView {
  generationId: string;
  tools: ReturnType<HearthPluginRuntime["toolsSnapshot"]>;
  toolEntries: ReturnType<HearthPluginRuntime["toolEntriesSnapshot"]>;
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

interface MountedGeneration {
  generation: HearthGenerationV1;
  runtime: HearthPluginRuntime;
  handles: Awaited<ReturnType<HearthPluginRuntime["mount"]>[]>;
}

export function isHostRenderableUi(ui: UiContributionV1): boolean {
  if (!(UI_SLOTS as readonly string[]).includes(ui.slot)) return false;
  if (HOST_RENDERERS.includes(ui.renderer as never)) return true;
  return ui.renderer === "trusted-local-component" && isTrustedLocalComponent(ui.component);
}

export function pluginRuntimeMode(value = process.env.HEARTH_PLUGIN_RUNTIME): PluginRuntimeMode {
  if ((PLUGIN_RUNTIME_MODES as readonly string[]).includes(value ?? "")) return value as PluginRuntimeMode;
  return "plugin";
}

export function defaultPluginProfile(name = "default"): HearthProfileV1 {
  return {
    schemaVersion: 1,
    name,
    orderedBundles: [],
    entries: [],
    patchFiles: [],
    activationPolicy: {
      timeoutMs: 30_000,
      packageTimeoutMs: 600_000,
      optionalFailure: "continue",
      drainGraceMs: 60_000
    }
  };
}

export function emptyPluginGenerationRequest(profile = defaultPluginProfile()): PluginGenerationRequestV1 {
  return { profile, manifests: [], bundles: [] };
}

function requestFromGeneration(generation: HearthGenerationV1 | null): PluginGenerationRequestV1 {
  if (!generation) return emptyPluginGenerationRequest();
  return {
    profile: {
      ...defaultPluginProfile(generation.profileName),
      entries: generation.entries.map((entry) => ({
        id: entry.id,
        pluginId: entry.pluginId,
        version: entry.version,
        enabled: entry.enabled,
        required: entry.required,
        source: entry.source,
        config: entry.config,
        patchOrigin: null
      }))
    },
    manifests: generation.entries.map((entry) => entry.manifest),
    bundles: []
  };
}

function atomicJsonWrite(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

function jsonRequest(path: string): PluginGenerationRequestV1 | null {
  try {
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as PluginGenerationRequestV1;
    if (parsed?.profile?.schemaVersion !== 1 || !Array.isArray(parsed.manifests) || !Array.isArray(parsed.bundles)) return null;
    return parsed;
  } catch {
    return null;
  }
}


function profilePatchOperations(value: unknown): { source: string | null; operations: PluginPatchOperationV1[] } | null {
  if (Array.isArray(value)) return { source: null, operations: value as PluginPatchOperationV1[] };
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.operations)) return null;
  return {
    source: typeof record.source === "string" && record.source.trim() ? record.source.trim() : null,
    operations: record.operations as PluginPatchOperationV1[]
  };
}

function validPatchOperation(value: unknown): value is PluginPatchOperationV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const operation = value as Record<string, unknown>;
  if (typeof operation.id !== "string" || !operation.id.trim()) return false;
  if (operation.op === "replace") {
    return Boolean(operation.config) && typeof operation.config === "object" && !Array.isArray(operation.config);
  }
  if (operation.op === "disable" || operation.op === "remove") return true;
  if (operation.op !== "insert") return false;
  return typeof operation.pluginId === "string" && operation.pluginId.trim().length > 0
    && typeof operation.version === "string" && operation.version.trim().length > 0
    && typeof operation.required === "boolean"
    && typeof operation.enabled === "boolean"
    && Boolean(operation.config) && typeof operation.config === "object" && !Array.isArray(operation.config)
    && Boolean(operation.source) && typeof operation.source === "object" && !Array.isArray(operation.source);
}

function isPathWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function sortGenerationEntries(generation: HearthGenerationV1) {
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

function minimalProbeInput(schema: JsonSchema | undefined): unknown {
  if (!schema || typeof schema !== "object") return {};
  const record = schema as Record<string, unknown>;
  if ("const" in record) return record.const;
  if (Array.isArray(record.enum) && record.enum.length > 0) return record.enum[0];
  if ("default" in record) return record.default;
  if (Array.isArray(record.examples) && record.examples.length > 0) return record.examples[0];
  if (Array.isArray(record.oneOf) && record.oneOf.length > 0) return minimalProbeInput(record.oneOf[0] as JsonSchema);
  if (Array.isArray(record.anyOf) && record.anyOf.length > 0) return minimalProbeInput(record.anyOf[0] as JsonSchema);
  const type = Array.isArray(record.type) ? record.type[0] : record.type;
  if (type === "object" || record.properties) {
    const properties = record.properties && typeof record.properties === "object" && !Array.isArray(record.properties)
      ? record.properties as Record<string, JsonSchema>
      : {};
    return Object.fromEntries(Object.entries(properties).slice(0, 32).map(([key, value]) => [key, minimalProbeInput(value)]));
  }
  if (type === "array") return [];
  if (type === "number" || type === "integer") return 0;
  if (type === "boolean") return false;
  return "";
}

function triggerProbeConfig(config: JsonObject, triggerId: string): JsonObject {
  const automation = config.automation && typeof config.automation === "object" && !Array.isArray(config.automation)
    ? config.automation as JsonObject
    : {};
  const candidates = [
    ...(Array.isArray(automation.triggers) ? automation.triggers : []),
    automation.trigger,
    config.trigger
  ];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const item = candidate as JsonObject;
    if ((typeof item.id === "string" ? item.id : triggerId) === triggerId) return structuredClone(item);
  }
  return {};
}

function workflowProbeDiagnostic(steps: WorkflowContributionV1["steps"]): string | null {
  const ids = new Set<string>();
  for (const step of steps) {
    if (!step.id || ids.has(step.id)) return `workflow step ID 重复或为空：${step.id}`;
    ids.add(step.id);
  }
  for (const step of steps) {
    const missing = step.dependsOn.find((dependency) => !ids.has(dependency));
    if (missing) return `workflow step ${step.id} 依赖不存在的 ${missing}`;
  }
  const graph = new Map(steps.map((step) => [step.id, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    for (const dependency of graph.get(id)?.dependsOn ?? []) {
      if (!visit(dependency)) return false;
    }
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  for (const step of steps) if (!visit(step.id)) return `workflow 依赖形成循环：${step.id}`;
  return null;
}

export class PluginHost {
  readonly store: HearthStore;
  readonly dataDir: string;
  readonly mode: PluginRuntimeMode;
  readonly operations: SqlitePluginOperationRepository;
  readonly generations: SqlitePluginGenerationRepository;
  readonly plans: SqlitePluginChangePlanRepository;
  readonly audit: SqlitePluginAuditRepository;
  readonly manager: PluginManager;
  readonly packages: PluginPackageInstaller;
  private active: MountedGeneration | null = null;
  private pending: MountedGeneration | null = null;
  private runtimes = new Map<string, MountedGeneration>();
  private generationReferences = new Map<string, number>();
  private operationListeners = new Set<(event: PluginOperationEventV1) => void>();
  private runtimeDiagnosticListeners = new Set<(diagnostic: PluginDiagnosticV1) => void>();
  private unsubscribes: Array<() => void> = [];
  private request: PluginGenerationRequestV1 = emptyPluginGenerationRequest();
  private initialized = false;
  private readonly now: () => Date;
  private readonly hearthVersion: string;
  private readonly profilePath: string;
  private readonly executorSettingsPath: string;
  private readonly kernelServices: KernelServiceSources;
  private readonly secretBox: SecretBox;

  constructor(options: PluginHostOptions) {
    this.store = options.store;
    this.dataDir = options.dataDir;
    this.mode = options.mode ?? pluginRuntimeMode();
    this.now = options.now ?? (() => new Date());
    this.hearthVersion = options.hearthVersion ?? "0.9.1";
    this.executorSettingsPath = options.executorSettingsPath ?? join(options.dataDir, "executor-settings.json");
    this.kernelServices = options.kernelServices ?? {};
    this.secretBox = options.secretBox ?? SecretBox.fromKeyFile(join(options.dataDir, "plugins", "plugin-master.key"));
    const pluginDir = join(options.dataDir, "plugins");
    this.profilePath = join(pluginDir, PLUGIN_PROFILE_FILENAME);
    mkdirSync(pluginDir, { recursive: true });
    this.operations = new SqlitePluginOperationRepository(options.store);
    this.generations = new SqlitePluginGenerationRepository(options.store);
    this.plans = new SqlitePluginChangePlanRepository(options.store);
    this.audit = new SqlitePluginAuditRepository(options.store, this.now);
    this.packages = new PluginPackageInstaller(pluginDir, this.now);
    this.manager = new PluginManager({
      operationRepository: this.operations,
      generationRepository: this.generations,
      now: this.now,
      verifyProvider: async (provider, signal) => this.verifyProvider(provider, signal),
      activateGeneration: async (generation, signal) => this.stageGeneration(generation, signal)
    });
  }

  get generation(): HearthGenerationV1 | null {
    return this.manager.generation;
  }

  get generationId(): string | null {
    return this.manager.generation?.generationId ?? null;
  }

  async isPluginActive(pluginId: string, generationId: string | null = this.generationId): Promise<boolean> {
    if (!generationId) return false;
    const generation = this.generation?.generationId === generationId
      ? this.generation
      : await this.generations.get(generationId);
    const entry = generation?.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
    return Boolean(entry?.enabled && entry.activation === "active");
  }
  hasExecutorContribution(executorId: string): boolean {
    if (this.active?.runtime.executorEntriesSnapshot().some((entry) => entry.contribution.id === executorId)) return true;
    for (const mounted of this.runtimes.values()) {
      if (mounted.runtime.executorEntriesSnapshot().some((entry) => entry.contribution.id === executorId)) return true;
    }
    return false;
  }

  executorContribution(executorId: string, generationId: string | null = null): import("@hearth/plugin-api").ExecutorContributionV1 | undefined {
    const mounted = generationId ? this.runtimes.get(generationId) : this.active;
    return mounted?.runtime.executorEntriesSnapshot()
      .find((entry) => entry.contribution.id === executorId)?.contribution;
  }
  get runtime(): HearthPluginRuntime | null {
    return this.active?.runtime ?? null;
  }

  runtimeForGeneration(generationId: string | null = this.generationId): HearthPluginRuntime | null {
    if (!generationId) return null;
    return this.runtimes.get(generationId)?.runtime
      ?? (this.active?.generation.generationId === generationId ? this.active.runtime : null);
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    this.unsubscribes.push(this.manager.subscribe((event) => {
      for (const listener of this.operationListeners) listener(event);
    }));
    const packageRecovery = await this.packages.recoverInterrupted();
    await this.manager.restore();
    await this.recordPackageRecovery(packageRecovery);
    const loadedRequest = jsonRequest(this.profilePath) ?? requestFromGeneration(this.manager.generation);
    this.request = ensureKernelServices(ensureBuiltinToolsPlugin(ensureFirstPartyRuntimePlugins(
      this.hydrateRequestPatchFiles(loadedRequest)
    )));
    const hasKernelServices = this.manager.generation?.entries.some((entry) => (entry.pluginId === KERNEL_SERVICES_PLUGIN_ID || entry.pluginId === DOMAIN_SERVICES_PLUGIN_ID) && entry.enabled && entry.activation !== "rejected");
    if (!this.manager.generation || !hasKernelServices) {
      const applied = await this.manager.apply({
        request: this.request,
        originalRequest: "Initialize Hearth plugin profile",
        clientRequestId: `startup:${randomUUID()}`,
        expectedGenerationId: this.manager.generation?.generationId ?? null,
        actor: { kind: "system", id: "hearth-host" },
        approvedBuilds: []
      });
      if (!applied.generation) throw new Error(applied.operation.error?.message ?? "初始插件 generation 创建失败");
    }
    const generation = this.manager.generation;
    if (!generation) throw new Error("插件 generation 初始化失败");
    await this.replaceActiveGeneration(generation);
    const pinnedIds = new Set(this.store.listTasks()
      .filter((task) => !["completed", "failed", "cancelled", "trash"].includes(task.status))
      .map((task) => task.generationId)
      .filter((id): id is string => Boolean(id) && id !== generation.generationId));
    for (const generationId of pinnedIds) {
      const pinned = await this.generations.get(generationId);
      if (!pinned || this.runtimes.has(generationId)) continue;
      try {
        this.runtimes.set(generationId, await this.mountGeneration(pinned));
      } catch (error) {
        this.audit.record({
          eventType: "plugin.generation.restore-failed",
          payload: { generationId, message: error instanceof Error ? error.message : String(error) }
        });
      }
    }
    atomicJsonWrite(this.profilePath, this.request);
  }

  async plan(input: Omit<ApplyPluginRequestV1, "approvedBuilds">): Promise<{ operation: PluginOperationV1; generation: HearthGenerationV1 | null }> {
    this.assertInitialized();
    const result = await this.manager.plan({ ...input, request: this.hydrateRequestPatchFiles(input.request) });
    this.audit.record({
      operationId: result.operation.operationId,
      eventType: "plugin.plan.settled",
      payload: { application: result.operation.application, generationId: result.generation?.generationId ?? null }
    });
    return { operation: result.operation, generation: result.generation };
  }

  async apply(input: ApplyPluginRequestV1): Promise<ApplyPluginResultV1> {
    this.assertInitialized();
    const hydrated = { ...input, request: this.hydrateRequestPatchFiles(input.request) };
    const previousPending = this.pending;
    this.pending = null;
    try {
      const result = await this.manager.apply(hydrated);
      if (result.generation) {
        await this.commitStagedGeneration(result.generation);
        this.request = structuredClone(hydrated.request);
        atomicJsonWrite(this.profilePath, this.request);
        this.audit.record({
          operationId: result.operation.operationId,
          eventType: "plugin.generation.applied",
          payload: { generationId: result.generation.generationId, contentHash: result.generation.contentHash }
        });
      }
      return result;
    } finally {
      if (this.pending && this.pending !== previousPending) await this.disposeMounted(this.pending);
      this.pending = null;
    }
  }

  async install(input: PluginPackageInstallInput & {
    clientRequestId: string;
    expectedGenerationId: string;
    originalRequest?: string;
    actor?: ApplyPluginRequestV1["actor"];
  }): Promise<ApplyPluginResultV1> {
    this.assertInitialized();
    const replay = await this.operations.findByClientRequestId?.(input.clientRequestId);
    if (replay) {
      const replayGeneration = replay.newGenerationId
        ? this.manager.generations().find((item) => item.generationId === replay.newGenerationId) ?? null
        : null;
      return { operation: replay, generation: replayGeneration };
    }
    const packageRequestId = `package:${input.clientRequestId}`;
    const packageReplay = await this.operations.findByClientRequestId?.(packageRequestId);
    if (packageReplay) {
      const generation = packageReplay.newGenerationId
        ? this.manager.generations().find((item) => item.generationId === packageReplay.newGenerationId) ?? null
        : null;
      if (packageReplay.phase === "unknown") {
        throw new PluginHostError(
          "PACKAGE_OPERATION_UNKNOWN",
          "同一安装请求在崩溃恢复后处于 unknown，请先检查目录哈希、manifest 和旧 generation",
          { operationId: packageReplay.operationId }
        );
      }
      if (packageReplay.phase === "started") {
        throw new PluginHostError("PACKAGE_OPERATION_IN_PROGRESS", "同一安装请求仍在执行", {
          operationId: packageReplay.operationId
        });
      }
      return { operation: packageReplay, generation };
    }
    if (input.expectedGenerationId !== (this.generationId ?? "")) {
      throw new StaleGenerationError(input.expectedGenerationId, this.generationId);
    }
    const packageOperation = await this.manager.beginOperation({
      request: structuredClone(this.request),
      originalRequest: input.originalRequest ?? `install ${input.kind}:${input.locator}`,
      clientRequestId: packageRequestId,
      expectedGenerationId: input.expectedGenerationId,
      ...(input.actor ? { actor: input.actor } : {})
    }, "package-install");
    let installed: PluginPackageInstallResult | null = null;
    try {
      installed = await this.packages.install({
        ...input,
        reservedOperationId: packageOperation.operationId
      });
      const request = structuredClone(this.request);
      request.manifests = [
        ...request.manifests.filter((manifest) => manifest.id !== installed!.manifest.id),
        installed.manifest
      ];
      const existing = request.profile.entries.find((entry) => entry.pluginId === installed!.manifest.id);
      const entry = {
        id: existing?.id ?? installed.manifest.id,
        pluginId: installed.manifest.id,
        version: installed.manifest.version,
        enabled: existing?.enabled ?? true,
        required: existing?.required ?? installed.manifest.riskLevel === "critical",
        source: installed.source,
        config: existing?.config ?? {},
        patchOrigin: `package:${installed.installOperationId}`
      };
      request.profile.entries = existing
        ? request.profile.entries.map((item) => item.id === existing.id ? entry : item)
        : [...request.profile.entries, entry];
      const result = await this.changeRequest({
        request,
        originalRequest: input.originalRequest ?? `install ${input.kind}:${input.locator}`,
        clientRequestId: `generation:${input.clientRequestId}`,
        expectedGenerationId: input.expectedGenerationId,
        ...(input.actor ? { actor: input.actor } : {}),
        ...(input.approvedBuilds ? { approvedBuilds: input.approvedBuilds } : {})
      });
      const operation: PluginOperationV1 = {
        ...result.operation,
        operationId: packageOperation.operationId,
        clientRequestId: input.clientRequestId,
        originalRequest: packageOperation.originalRequest,
        actor: packageOperation.actor,
        expectedGenerationId: packageOperation.expectedGenerationId,
        createdAt: packageOperation.createdAt,
        stage: result.operation.application === "applied" ? "package-committed" : "package-rollback",
        packageResult: installed.packageResult,
        pendingBuilds: installed.pendingBuilds,
        approvedBuilds: [...(input.approvedBuilds ?? [])],
        version: installed.manifest.version
      };
      if (result.generation && operation.application === "applied") {
        await this.packages.commit(installed.installOperationId);
      } else {
        await this.packages.rollback(installed.installOperationId);
      }
      await this.manager.saveOperation(operation, true);
      this.audit.record({
        operationId: operation.operationId,
        eventType: "plugin.package.installed",
        pluginId: installed.manifest.id,
        payload: {
          installOperationId: installed.installOperationId,
          version: installed.manifest.version,
          application: operation.application
        }
      });
      return { ...result, operation };
    } catch (error) {
      if (installed) await this.packages.rollback(installed.installOperationId).catch(() => undefined);
      const code = error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : "PACKAGE_INSTALL_FAILED";
      const message = error instanceof Error ? error.message : String(error);
      packageOperation.phase = "settled";
      packageOperation.application = code === "OPERATION_CANCELLED" ? "cancelled" : "failed";
      packageOperation.stage = "package-install";
      packageOperation.error = pluginDiagnostic({
        code,
        severity: "error",
        pluginId: null,
        generationId: this.generationId,
        stage: "package-install",
        message,
        details: error && typeof error === "object" && "details" in error && error.details && typeof error.details === "object"
          ? error.details as JsonObject
          : {},
        repairAction: null,
        nextStep: "检查 package source、构建批准、目录权限和 operation 审计后重试"
      });
      packageOperation.warnings.push(packageOperation.error);
      packageOperation.settledAt = this.now().toISOString();
      packageOperation.updatedAt = packageOperation.settledAt;
      await this.manager.saveOperation(packageOperation, true);
      throw error;
    }
  }

  async changeRequest(input: {
    request: PluginGenerationRequestV1;
    originalRequest: string;
    clientRequestId: string;
    expectedGenerationId: string;
    actor?: ApplyPluginRequestV1["actor"];
    approvedBuilds?: string[];
  }): Promise<ApplyPluginResultV1> {
    const request = this.hydrateRequestPatchFiles(input.request);
    await this.validateRequestAgainstGeneration(request, input.expectedGenerationId);
    return this.apply({
      request,
      originalRequest: input.originalRequest,
      clientRequestId: input.clientRequestId,
      expectedGenerationId: input.expectedGenerationId,
      ...(input.actor ? { actor: input.actor } : {}),
      ...(input.approvedBuilds ? { approvedBuilds: input.approvedBuilds } : {})
    });
  }

  async updateConfig(
    pluginId: string,
    config: JsonObject,
    input: { clientRequestId: string; expectedGenerationId: string }
  ): Promise<ApplyPluginResultV1> {
    const request = structuredClone(this.request);
    const entry = request.profile.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
    if (!entry) throw new PluginHostError("PLUGIN_NOT_FOUND", `插件 ${pluginId} 不在当前 profile`, { pluginId });
    entry.config = structuredClone(config);
    return this.changeRequest({ request, originalRequest: `configure ${pluginId}`, ...input });
  }

  async enable(pluginId: string, input: { clientRequestId: string; expectedGenerationId: string }): Promise<ApplyPluginResultV1> {
    const request = structuredClone(this.request);
    const entry = request.profile.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
    if (!entry) throw new Error(`插件 ${pluginId} 不在当前 profile`);
    entry.enabled = true;
    return this.changeRequest({ request, originalRequest: `enable ${pluginId}`, ...input });
  }

  async disable(pluginId: string, input: { clientRequestId: string; expectedGenerationId: string }): Promise<ApplyPluginResultV1> {
    const request = structuredClone(this.request);
    const entry = request.profile.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
    if (!entry) throw new Error(`插件 ${pluginId} 不在当前 profile`);
    entry.enabled = false;
    return this.changeRequest({ request, originalRequest: `disable ${pluginId}`, ...input });
  }

  async remove(pluginId: string, input: { clientRequestId: string; expectedGenerationId: string }): Promise<ApplyPluginResultV1> {
    if (pluginId === KERNEL_SERVICES_PLUGIN_ID || pluginId === DOMAIN_SERVICES_PLUGIN_ID) throw new PluginHostError("KERNEL_SERVICES_PROTECTED", "内核与领域能力总线不能由插件管理器移除", { pluginId });
    const request = structuredClone(this.request);
    const before = request.profile.entries.length;
    request.profile.entries = request.profile.entries.filter((item) => item.pluginId !== pluginId && item.id !== pluginId);
    if (request.profile.entries.length === before) throw new Error(`插件 ${pluginId} 不在当前 profile`);
    request.manifests = request.manifests.filter((item) => item.id !== pluginId);
    return this.changeRequest({ request, originalRequest: `remove ${pluginId}`, ...input });
  }

  async savePlan(plan: PluginChangePlanV1): Promise<void> {
    await this.plans.save(plan, "pending");
    this.audit.record({ eventType: "plugin.plan.created", pluginId: plan.manifest?.id ?? null, payload: { planId: plan.planId } });
  }

  async applyPlan(plan: PluginChangePlanV1, input: {
    clientRequestId: string;
    expectedGenerationId: string;
    approvedBuilds?: string[];
    actor?: ApplyPluginRequestV1["actor"];
  }): Promise<ApplyPluginResultV1> {
    const replay = await this.operations.findByClientRequestId?.(input.clientRequestId);
    if (replay) {
      const generation = replay.newGenerationId
        ? this.manager.generations().find((item) => item.generationId === replay.newGenerationId) ?? null
        : null;
      return { operation: replay, generation };
    }
    const prepared = preparePluginPlan({ plan, currentRequest: this.request });
    const validation = this.validatePlan(plan, prepared);
    if (!validation.ok) throw new PlanValidationError(validation.diagnostics);
    this.assertBuildApprovals(validation.pendingBuilds, input.approvedBuilds ?? []);
    await this.plans.setStatus(plan.planId, "applying");
    let generatedPackage: PluginPackageInstallResult | null = null;
    try {
      let request = prepared.request;
      if (prepared.generatedFiles.length > 0) {
        if (!prepared.manifest) throw new PlanValidationError([
          ...prepared.diagnostics,
          this.planDiagnostic("CODE_MANIFEST_MISSING", "生成代码计划缺少 manifest", plan)
        ]);
        generatedPackage = await this.packages.installGenerated({
          manifest: prepared.manifest,
          files: prepared.generatedFiles,
          dependencies: plan.dependencies,
          approvedBuilds: input.approvedBuilds ?? []
        });
        request = structuredClone(request);
        request.manifests = request.manifests.map((manifest) => manifest.id === generatedPackage!.manifest.id ? generatedPackage!.manifest : manifest);
        request.profile.entries = request.profile.entries.map((entry) => entry.pluginId === generatedPackage!.manifest.id
          ? { ...entry, version: generatedPackage!.manifest.version, source: generatedPackage!.source }
          : entry);
      }
      const result = await this.changeRequest({
        request,
        originalRequest: plan.originalGoal,
        clientRequestId: input.clientRequestId,
        expectedGenerationId: input.expectedGenerationId,
        actor: input.actor ?? { kind: "agent", id: "customizer" },
        approvedBuilds: input.approvedBuilds ?? []
      });
      const operation: PluginOperationV1 = generatedPackage ? {
        ...result.operation,
        packageResult: generatedPackage.packageResult,
        pendingBuilds: validation.pendingBuilds,
        approvedBuilds: [...(input.approvedBuilds ?? [])],
        version: generatedPackage.manifest.version
      } : result.operation;
      if (generatedPackage) await this.operations.save(operation);
      if (generatedPackage) {
        if (result.generation && operation.application === "applied") await this.packages.commit(generatedPackage.installOperationId);
        else await this.packages.rollback(generatedPackage.installOperationId);
      }
      await this.plans.setStatus(plan.planId, operation.application ?? operation.phase);
      this.audit.record({
        operationId: operation.operationId,
        eventType: "plugin.plan.applied",
        pluginId: prepared.manifest?.id ?? null,
        payload: {
          planId: plan.planId,
          application: operation.application,
          packageOperationId: generatedPackage?.installOperationId ?? null
        }
      });
      return { ...result, operation };
    } catch (error) {
      if (generatedPackage) await this.packages.rollback(generatedPackage.installOperationId).catch(() => undefined);
      await this.plans.setStatus(plan.planId, "failed");
      throw error;
    }
  }

  validatePlan(plan: PluginChangePlanV1, prepared = preparePluginPlan({ plan, currentRequest: this.request })) {
    const request = this.hydrateRequestPatchFiles(prepared.request);
    const built = buildGeneration(request, { hearthVersion: this.hearthVersion, now: this.now });
    const diagnostics: PluginDiagnosticV1[] = [
      ...prepared.diagnostics,
      ...built.diagnostics
    ];
    if (plan.baseGenerationId !== (this.generationId ?? "")) {
      diagnostics.push(this.planDiagnostic("STALE_GENERATION", "计划 baseGeneration 已过期", plan, {
        expected: plan.baseGenerationId,
        actual: this.generationId
      }));
    }
    const riskRank = { low: 0, medium: 1, high: 2, critical: 3 } as const;
    const riskLevel = [plan.riskLevel, ...(prepared.manifest ? [prepared.manifest.riskLevel] : [])]
      .reduce((maximum, value) => riskRank[value] > riskRank[maximum] ? value : maximum, "low" as typeof plan.riskLevel);
    const approvalReasons = [...new Set([
      ...prepared.approvalReasons,
      ...(plan.codeFiles.length ? ["CODE_GENERATION"] : []),
      ...(prepared.manifest?.permissions.networkHosts.length ? ["NETWORK_ACCESS"] : []),
      ...(prepared.manifest?.permissions.filesystem.write.length ? ["FILESYSTEM_WRITE"] : []),
      ...(prepared.manifest?.permissions.secrets.length ? ["SECRET_ACCESS"] : []),
      ...(prepared.manifest?.permissions.crossVersionOverride ? ["VERSION_OVERRIDE"] : [])
    ])];
    const ok = diagnostics.every((item) => item.severity === "info" || item.severity === "warning") && built.generation !== null;
    return {
      ok,
      diagnostics,
      pendingBuilds: prepared.pendingBuilds,
      approvalReasons,
      riskLevel,
      diff: built.generation
        ? diffGenerations(this.generation, built.generation)
        : {
            fromGenerationId: this.generationId,
            toGenerationId: null,
            addedEntries: [],
            removedEntries: [],
            changedEntries: [],
            addedCapabilities: [],
            removedCapabilities: [],
            diagnostics
          }
    };
  }

  private planDiagnostic(code: string, message: string, plan: PluginChangePlanV1, details: JsonObject = {}): PluginDiagnosticV1 {
    return {
      code,
      severity: "error",
      pluginId: plan.manifest?.id ?? null,
      generationId: plan.baseGenerationId || null,
      stage: "plan",
      message,
      details,
      repairAction: null,
      nextStep: "调用 plugin_inspect.validate_plan，修正后使用最新 generation 重新生成计划"
    };
  }

  async probe(pluginId: string): Promise<{ pluginId: string; ok: boolean; checks: Array<{ id: string; status: string; message: string; elapsedMs?: number }> }> {
    this.assertInitialized();
    const generation = this.generation;
    const entry = generation?.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
    if (!generation || !entry) return { pluginId, ok: false, checks: [{ id: "plugin", status: "failed", message: "插件不存在" }] };
    const capability = this.capabilitiesFor(generation.generationId);
    const checks: Array<{ id: string; status: string; message: string; elapsedMs?: number }> = [];
    const probeContext = (signal: AbortSignal): ContributionProbeContextV1 => ({
      generationId: generation.generationId,
      pluginId: entry.pluginId,
      config: entry.config,
      signal,
      dryRun: true
    });
    const run = async (
      id: string,
      timeoutMs: number,
      callback: (context: ContributionProbeContextV1) => Promise<ContributionProbeResultV1 | void>
    ): Promise<void> => {
      const started = performance.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error("probe timeout")), Math.max(250, Math.min(120_000, timeoutMs)));
      try {
        const result = await Promise.race([
          callback(probeContext(controller.signal)),
          new Promise<never>((_resolve, reject) => controller.signal.addEventListener("abort", () => reject(new Error("probe timeout")), { once: true }))
        ]);
        checks.push({
          id,
          status: result?.ok === false ? "failed" : "passed",
          message: result?.message ?? "probe 已完成",
          elapsedMs: Math.round(performance.now() - started)
        });
      } catch (error) {
        checks.push({
          id,
          status: "failed",
          message: error instanceof Error ? error.message : String(error),
          elapsedMs: Math.round(performance.now() - started)
        });
      } finally {
        clearTimeout(timer);
      }
    };

    for (const provider of capability.providers.filter((item) => item.pluginId === entry.pluginId)) {
      const health = provider.health;
      checks.push({
        id: `service:${provider.definitionId}`,
        status: health?.status === "healthy" ? "passed" : "failed",
        message: health?.message ?? health?.status ?? "provider 未完成健康检查",
        ...(health?.latencyMs === null || health?.latencyMs === undefined ? {} : { elapsedMs: health.latencyMs })
      });
    }

    for (const declared of entry.manifest.contributions.tools) {
      const runtimeTool = capability.toolEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.descriptor.name === declared.name);
      if (!runtimeTool) {
        checks.push({ id: `tool:${declared.name}`, status: "failed", message: "manifest 声明了工具，但运行时没有可用实现" });
        continue;
      }
      if (runtimeTool.contribution.probe) {
        await run(`tool:${declared.name}`, declared.timeoutMs, (context) => runtimeTool.contribution.probe!(context));
        continue;
      }
      if (declared.effect === "read" || declared.effect === "none") {
        await run(`tool:${declared.name}`, declared.timeoutMs, async (context) => {
          const result = await runtimeTool.contribution.execute(minimalProbeInput(declared.parameters), {
            taskId: null,
            runId: null,
            generationId: generation.generationId,
            signal: context.signal,
            workspaceRoot: entry.manifest.permissions.filesystem.read[0] ?? process.cwd(),
            outDir: process.cwd(),
            goalRoot: null,
            fullAccess: false,
            mode: "build",
            permissions: {
              readRoots: entry.manifest.permissions.filesystem.read,
              writeRoots: [],
              networkHosts: [],
              tools: [declared.name],
              approvalMode: "workspace",
              networkMode: "deny",
              fullAccess: false
            }
          });
          return { ok: !result.isError, message: result.isError ? (result.error?.code ?? "工具 probe 返回错误") : "工具已真实调用" };
        });
      } else {
        checks.push({
          id: `tool:${declared.name}`,
          status: "skipped",
          message: "写入型工具需要插件专用 probe 实现或显式授权，未执行副作用"
        });
      }
    }

    for (const declared of entry.manifest.contributions.models) {
      const runtimeModel = capability.modelEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
      if (!runtimeModel) {
        checks.push({ id: `model:${declared.id}`, status: "failed", message: "manifest 声明了模型 Provider，但运行时没有实现" });
      } else if (!runtimeModel.contribution.probe) {
        checks.push({ id: `model:${declared.id}`, status: "failed", message: "模型 Provider 未提供最小请求 probe" });
      } else {
        await run(`model:${declared.id}`, 30_000, (context) => runtimeModel.contribution.probe!(context));
      }
    }

    for (const declared of entry.manifest.contributions.executors) {
      const runtimeExecutor = capability.executorEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
      if (!runtimeExecutor) {
        checks.push({ id: `executor:${declared.id}`, status: "failed", message: "manifest 声明了执行器，但运行时没有实现" });
      } else if (!runtimeExecutor.contribution.probe) {
        checks.push({ id: `executor:${declared.id}`, status: "failed", message: "执行器未提供启动 probe" });
      } else {
        await run(`executor:${declared.id}`, 30_000, (context) => runtimeExecutor.contribution.probe!(context));
      }
    }

    for (const prompt of capability.prompts.filter((item) => entry.manifest.contributions.prompts.some((declared) => declared.id === item.id))) {
      await run(`prompt:${prompt.id}`, 5_000, async (context) => {
        const content = await prompt.compose({
          generationId: generation.generationId,
          taskId: null,
          conversationId: null,
          workspaceRoot: null,
          values: {}
        });
        return { ok: typeof content === "string", message: content ? "prompt composer 返回内容" : "prompt composer 返回空内容" };
      });
    }

    for (const route of entry.manifest.contributions.routes) {
      const runtimeRoute = capability.routeEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === route.id);
      if (!runtimeRoute) {
        checks.push({ id: `route:${route.id}`, status: "failed", message: "manifest 声明了路由，但运行时没有处理器" });
      } else if (runtimeRoute.contribution.probe) {
        await run(`route:${route.id}`, 5_000, (context) => runtimeRoute.contribution.probe!(context));
      } else {
        checks.push({ id: `route:${route.id}`, status: "skipped", message: "路由未提供无副作用 probe，未发送真实外部请求" });
      }
    }

    for (const declared of entry.manifest.contributions.triggers) {
      const runtimeTrigger = capability.triggerEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
      if (!runtimeTrigger) {
        checks.push({ id: `trigger:${declared.id}`, status: "failed", message: "manifest 声明了触发器，但运行时没有 dryRun 实现" });
        continue;
      }
      await run(`trigger:${declared.id}`, 5_000, async (context) => {
        const result = await runtimeTrigger.contribution.dryRun(triggerProbeConfig(entry.config, declared.id));
        return {
          ok: result.valid && result.diagnostics.every((item) => item.severity !== "error" && item.severity !== "fatal"),
          message: result.valid ? `trigger dryRun 通过，下次运行 ${result.nextRuns[0] ?? "由事件决定"}` : "trigger dryRun 未通过",
        };
      });
    }

    for (const declared of entry.manifest.contributions.workflows) {
      const runtimeWorkflow = capability.workflowEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
      if (!runtimeWorkflow) {
        checks.push({ id: `workflow:${declared.id}`, status: "failed", message: "manifest 声明了 workflow，但运行时没有执行入口" });
        continue;
      }
      const problem = workflowProbeDiagnostic(runtimeWorkflow.contribution.steps);
      if (problem) {
        checks.push({ id: `workflow:${declared.id}`, status: "failed", message: problem });
        continue;
      }
      await run(`workflow:${declared.id}`, 10_000, async (context) => {
        await runtimeWorkflow.contribution.run({}, { generationId: context.generationId, signal: context.signal, dryRun: true });
        return { ok: true, message: "workflow dry-run 已通过" };
      });
    }

    for (const ui of entry.manifest.contributions.ui) {
      const runtimeUi = capability.ui.find((item) => item.id === ui.id);
      if (runtimeUi && isHostRenderableUi(ui)) {
        checks.push({ id: `ui:${ui.id}`, status: "passed", message: `宿主可解释 ${ui.slot}/${ui.renderer}` });
      } else {
        checks.push({ id: `ui:${ui.id}`, status: "failed", message: runtimeUi ? "UI slot 或 renderer 不在宿主白名单" : "UI contribution 未注册" });
      }
    }

    if (checks.length === 0) checks.push({ id: "metadata", status: "passed", message: "声明式贡献已加载" });
    this.audit.record({
      eventType: "plugin.probe.completed",
      pluginId: entry.pluginId,
      payload: { generationId: generation.generationId, ok: !checks.some((check) => check.status === "failed"), checks }
    });
    return { pluginId, ok: checks.every((check) => check.status !== "failed"), checks };
  }

  get currentRequest(): PluginGenerationRequestV1 {
    return structuredClone(this.request);
  }

  async operation(operationId: string): Promise<PluginOperationV1 | null> {
    return this.manager.operation(operationId);
  }

  async operationsList(limit = 100): Promise<PluginOperationV1[]> {
    return this.manager.operations(limit);
  }

  async cancel(operationId: string): Promise<PluginOperationV1 | null> {
    return this.manager.cancel(operationId);
  }

  async rollback(operationId: string, clientRequestId: string): Promise<ApplyPluginResultV1> {
    const result = await this.manager.rollback(operationId, clientRequestId);
    if (result.generation) await this.commitStagedGeneration(result.generation);
    return result;
  }

  inspect() {
    return this.manager.inspect();
  }

  capabilitiesFor(generationId: string | null = this.generationId): PluginCapabilityView {
    if (!generationId) return { generationId: "", tools: [], toolEntries: [], models: [], modelEntries: [], executors: [], executorEntries: [], prompts: [], routes: [], routeEntries: [], triggers: [], triggerEntries: [], workflows: [], workflowEntries: [], ui: [], uiEntries: [], providers: [] };
    const mounted = this.runtimes.get(generationId);
    if (mounted) return this.capabilityView(mounted);
    const generation = this.generation?.generationId === generationId ? this.generation : null;
    return {
      generationId,
      tools: [],
      toolEntries: [],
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
      ui: generation?.contributions.ui ?? [],
      uiEntries: (generation?.contributions.ui ?? []).map((contribution) => ({ pluginId: "unknown", contribution })),
      providers: generation?.providers ?? []
    };
  }

  onOperation(listener: (event: PluginOperationEventV1) => void): () => void {
    this.operationListeners.add(listener);
    return () => this.operationListeners.delete(listener);
  }

  /**
   * Compare the statically assembled capability set with the active generation.
   * In `strict` mode a missing capability blocks the legacy retirement path.
   */
  shadowReport(generationId: string | null = this.generationId): ShadowComparisonV1 {
    return this.shadowForCapability(this.capabilitiesFor(generationId), generationId ?? "");
  }

  private shadowForMounted(mounted: MountedGeneration): ShadowComparisonV1 {
    return this.shadowForCapability(this.capabilityView(mounted), mounted.generation.generationId);
  }

  private shadowForCapability(capability: PluginCapabilityView, generationId: string): ShadowComparisonV1 {
    const snapshot = buildGenerationCapabilitySnapshot({
      generationId,
      tools: capability.tools.map((item) => item.descriptor.name),
      executors: capability.executors.map((item) => String(item.id)),
      prompts: capability.prompts.map((item) => item.id),
      routes: capability.routes.map((item) => `${item.method} ${item.path}`),
      ui: capability.ui.map((item) => item.id),
      triggers: capability.triggers.map((item) => item.id),
      workflows: capability.workflows.map((item) => item.id),
      services: capability.providers.map((item) => `${item.definitionId}:${item.providerId}`)
    });
    return compareShadow({ generation: snapshot });
  }

  onDiagnostic(listener: (diagnostic: PluginDiagnosticV1) => void): () => void {
    this.runtimeDiagnosticListeners.add(listener);
    return () => this.runtimeDiagnosticListeners.delete(listener);
  }

  /** Record a shutdown-phase diagnostic so the UI can explain an incomplete teardown. */
  recordShutdownDiagnostic(event: { code: string; phase: string; message: string }): void {
    const diagnostic = pluginDiagnostic({
      code: event.code,
      severity: "error",
      pluginId: null,
      generationId: this.generationId,
      stage: "shutdown",
      message: event.message,
      details: { phase: event.phase },
      repairAction: null,
      nextStep: "查看关闭阶段日志；未完成的工作会在下次启动时按恢复流程对账"
    });
    this.audit.record({
      eventType: "plugin.shutdown.diagnostic",
      pluginId: null,
      payload: { code: event.code, phase: event.phase, message: event.message }
    });
    for (const listener of this.runtimeDiagnosticListeners) listener(diagnostic);
  }

  async close(): Promise<void> {
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
    const unique = [...new Set([...this.runtimes.values(), ...(this.pending ? [this.pending] : [])])];
    for (const mounted of unique.reverse()) await this.disposeMounted(mounted);
    this.runtimes.clear();
    this.active = null;
    this.pending = null;
  }

  private async recordPackageRecovery(recovery: InterruptedPackageRecovery): Promise<void> {
    if (!recovery.recovered && recovery.action === "none") return;
    this.audit.record({
      operationId: recovery.operationId,
      eventType: "plugin.package.recovered",
      payload: {
        action: recovery.action,
        markerValid: recovery.markerValid,
        target: recovery.target,
        candidateSha256: recovery.candidateSha256,
        candidateVerified: recovery.candidateVerified,
        message: recovery.message
      }
    });
    if (!recovery.operationId) return;
    const diagnostic = pluginDiagnostic({
      code: recovery.markerValid ? "PACKAGE_OPERATION_UNKNOWN" : "PACKAGE_RECOVERY_MARKER_INVALID",
      severity: "error",
      pluginId: null,
      generationId: this.generationId,
      stage: "package-recovery",
      message: recovery.message,
      details: {
        action: recovery.action,
        target: recovery.target,
        candidateSha256: recovery.candidateSha256,
        candidateVerified: recovery.candidateVerified
      },
      repairAction: null,
      nextStep: "核对插件目录、manifest、安装 marker 和上一 generation；确认后再用新的 clientRequestId 重试"
    });
    const operation = await this.manager.markOperationUnknown(recovery.operationId, diagnostic);
    if (!operation) {
      this.audit.record({
        operationId: recovery.operationId,
        eventType: "plugin.package.recovery-orphan",
        payload: { message: recovery.message }
      });
    }
  }

  private hydrateRequestPatchFiles(request: PluginGenerationRequestV1): PluginGenerationRequestV1 {
    const next = structuredClone(request);
    const existingOverlays = next.overlays ?? [];
    const userLayers = existingOverlays.filter((overlay) => overlay.layer === "user-patch" || overlay.layer === "startup-overlay");
    if (!next.profile.patchFiles?.length) {
      next.overlays = existingOverlays;
      return next;
    }
    const pluginRoot = resolve(this.dataDir, "plugins");
    const realPluginRoot = existsSync(pluginRoot) ? realpathSync.native(pluginRoot) : pluginRoot;
    const profilePatches = next.profile.patchFiles.map((file, index) => {
      if (typeof file !== "string" || !file.trim()) {
        throw new PluginHostError("PROFILE_PATCH_INVALID", "profile patchFiles 包含空路径", { file });
      }
      if (isAbsolute(file)) {
        throw new PluginHostError("PROFILE_PATCH_OUTSIDE_ROOT", "profile patch 必须使用 plugins 目录内相对路径", { file });
      }
      const target = resolve(pluginRoot, file);
      if (!isPathWithin(pluginRoot, target)) {
        throw new PluginHostError("PROFILE_PATCH_OUTSIDE_ROOT", "profile patch 路径越出 plugins 目录", { file, target });
      }
      if (!existsSync(target)) {
        throw new PluginHostError("PROFILE_PATCH_INVALID", "profile patch 文件不存在", { file, target });
      }
      const realTarget = realpathSync.native(target);
      if (!isPathWithin(realPluginRoot, realTarget)) {
        throw new PluginHostError("PROFILE_PATCH_OUTSIDE_ROOT", "profile patch 符号链接越出 plugins 目录", { file, target: realTarget });
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(realTarget, "utf8"));
      } catch (error) {
        throw new PluginHostError("PROFILE_PATCH_INVALID", "profile patch 不是有效 JSON", {
          file,
          target: realTarget,
          message: error instanceof Error ? error.message : String(error)
        });
      }
      const patch = profilePatchOperations(parsed);
      if (!patch || patch.operations.some((operation) => !validPatchOperation(operation))) {
        throw new PluginHostError("PROFILE_PATCH_INVALID", "profile patch schema 无效", { file, target: realTarget });
      }
      return {
        layer: "profile-patch" as const,
        source: patch.source ?? `profile-patch:${file}`,
        operations: patch.operations,
        order: index
      };
    });
    next.overlays = [
      ...profilePatches.map(({ layer, source, operations }) => ({ layer, source, operations })),
      ...userLayers
    ];
    return next;
  }

  private assertInitialized(): void {
    if (!this.initialized) throw new Error("PluginHost 尚未初始化");
  }

  private async stageGeneration(generation: HearthGenerationV1, signal: AbortSignal): Promise<void> {
    if (this.pending) await this.disposeMounted(this.pending);
    const staged = await this.mountGeneration(generation, signal);
    const shadow = this.shadowForMounted(staged);
    if (shadow.policy === "strict" && !shadow.ok) {
      await this.disposeMounted(staged);
      const missing = Object.entries(shadow.diff.missingFromGeneration)
        .filter(([, items]) => items.length > 0)
        .map(([kind, items]) => `${kind}: ${items.join(", ")}`)
        .join("; ");
      const diagnostic = pluginDiagnostic({
        code: "PLUGIN_SHADOW_MISMATCH",
        severity: "error",
        pluginId: null,
        generationId: generation.generationId,
        stage: "verification",
        message: `静态装配中的能力在 generation 中缺失：${missing}`,
        details: { missing: shadow.diff.missingFromGeneration },
        nextStep: "补齐缺失的第一方贡献，或把 HEARTH_PLUGIN_SHADOW_POLICY 切回 quiet 后观察差异"
      });
      for (const listener of this.runtimeDiagnosticListeners) listener(diagnostic);
      throw new PluginHostError("PLUGIN_SHADOW_MISMATCH", diagnostic.message, { generationId: generation.generationId });
    }
    this.pending = staged;
  }

  private async replaceActiveGeneration(generation: HearthGenerationV1): Promise<void> {
    const staged = this.pending ?? await this.mountGeneration(generation);
    await this.commitStagedGeneration(generation, staged);
  }

  private async commitStagedGeneration(generation: HearthGenerationV1, staged = this.pending): Promise<void> {
    if (!staged || staged.generation.generationId !== generation.generationId) {
      if (staged) await this.disposeMounted(staged);
      staged = await this.mountGeneration(generation);
    }
    const previous = this.active;
    this.active = staged;
    this.pending = null;
    this.runtimes.set(generation.generationId, staged);
    if (this.mode === "plugin") syncExecutorContributions(generation);
    // A mounted generation is an immutable execution snapshot. It remains
    // available while any task still pins it and is collected only after all
    // such tasks reach a terminal state.
    if (previous && previous !== staged) await this.pruneGenerations();
  }

  retainGeneration(generationId: string): () => void {
    this.generationReferences.set(generationId, (this.generationReferences.get(generationId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const remaining = Math.max(0, (this.generationReferences.get(generationId) ?? 1) - 1);
      if (remaining === 0) this.generationReferences.delete(generationId);
      else this.generationReferences.set(generationId, remaining);
    };
  }

  async pruneGenerations(): Promise<void> {
    const retained = new Set(this.store.listTasks()
      .filter((task) => !["completed", "failed", "cancelled", "trash"].includes(task.status))
      .map((task) => task.generationId)
      .filter((id): id is string => Boolean(id)));
    if (this.generationId) retained.add(this.generationId);
    for (const generationId of this.generationReferences.keys()) retained.add(generationId);
    for (const [generationId, mounted] of [...this.runtimes]) {
      if (retained.has(generationId)) continue;
      await this.disposeMounted(mounted);
      this.runtimes.delete(generationId);
    }
  }

  private capabilityView(mounted: MountedGeneration): PluginCapabilityView {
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

  private async mountGeneration(generation: HearthGenerationV1, signal = new AbortController().signal): Promise<MountedGeneration> {
    const runtime = new HearthPluginRuntime({
      activationTimeoutMs: this.request.profile.activationPolicy.timeoutMs,
      stateStore: new SqlitePluginStateStore(this.store, generation.generationId, this.now),
      secretStore: (pluginId) => new SqlitePluginSecretStore(this.store, this.secretBox, pluginId, generation.generationId, this.now),
      logger: {
        debug: (message, details) => console.debug(`[plugin:${generation.generationId}]`, message, details ?? ""),
        info: (message, details) => console.info(`[plugin:${generation.generationId}]`, message, details ?? ""),
        warn: (message, details) => console.warn(`[plugin:${generation.generationId}]`, message, details ?? ""),
        error: (message, details) => console.error(`[plugin:${generation.generationId}]`, message, details ?? "")
      }
    });
    this.unsubscribes.push(runtime.onDiagnostic((event) => {
      for (const listener of this.runtimeDiagnosticListeners) listener(event.diagnostic);
    }));
    const handles: Awaited<ReturnType<HearthPluginRuntime["mount"]>>[] = [];
    try {
      for (const entry of sortGenerationEntries(generation)) {        if (signal.aborted) throw new Error("插件 generation 激活已取消");
        if (!entry.enabled || entry.activation === "rejected" || entry.activation === "degraded") continue;
        const component = entry.pluginId === BUILTIN_TOOLS_PLUGIN_ID
          ? createBuiltinToolsComponent()
          : entry.pluginId === KERNEL_SERVICES_PLUGIN_ID
          ? createKernelServicesComponent({ host: this, runtime, sources: this.kernelServices })
          : entry.pluginId === DOMAIN_SERVICES_PLUGIN_ID
          ? createDomainServicesComponent({ host: this, runtime, sources: this.kernelServices })
          : executorIdForFirstPartyPlugin(entry.pluginId)
            || entry.pluginId === FIRST_PARTY_MODELS_PLUGIN_ID
            || entry.pluginId === FIRST_PARTY_PROMPTS_PLUGIN_ID
          || entry.pluginId === FIRST_PARTY_HOOKS_PLUGIN_ID
          || firstPartyDomainForPlugin(entry.pluginId)
            ? createFirstPartyRuntimeComponent(entry.pluginId)
            : entry.manifest.pluginType === "declarative"
              ? declarativeComponent(entry)
              : entry.manifest.pluginType === "worker"
                ? createWorkerPluginComponent({
                    pluginId: entry.pluginId,
                    generationId: generation.generationId,
                    entryPath: pluginEntryPath(entry, this.dataDir),
                    config: entry.config,
                    activationTimeoutMs: this.request.profile.activationPolicy.timeoutMs,
                    logger: {
                      debug: (message, details) => console.debug(`[plugin-worker:${entry.pluginId}]`, message, details ?? ""),
                      info: (message, details) => console.info(`[plugin-worker:${entry.pluginId}]`, message, details ?? ""),
                      warn: (message, details) => console.warn(`[plugin-worker:${entry.pluginId}]`, message, details ?? ""),
                      error: (message, details) => console.error(`[plugin-worker:${entry.pluginId}]`, message, details ?? "")
                    }
                  })
                : await importPluginComponent(entry, this.dataDir);
        const handle = runtime.mount(entry.manifest, component, entry.config, { generationId: generation.generationId });
        handles.push(handle);
        try {
          await handle.ready;
        } catch (error) {
          if (entry.required) throw error;
          this.audit.record({ eventType: "plugin.optional.activation-failed", pluginId: entry.pluginId, payload: { generationId: generation.generationId, message: error instanceof Error ? error.message : String(error) } });
        }
      }
      return { generation, runtime, handles };
    } catch (error) {
      for (const handle of handles.reverse()) await handle.dispose().catch(() => undefined);
      await runtime.dispose().catch(() => undefined);
      throw error;
    }
  }

  private async disposeMounted(mounted: MountedGeneration): Promise<void> {
    for (const handle of [...mounted.handles].reverse()) await handle.dispose().catch(() => undefined);
    await mounted.runtime.dispose().catch(() => undefined);
  }

  private async verifyProvider(provider: ServiceProviderRecordV1, signal: AbortSignal): Promise<{ id: string; status: "passed" | "failed" | "skipped"; elapsedMs: number; message: string }> {
    if (signal.aborted) return { id: `provider:${provider.definitionId}`, status: "failed", elapsedMs: 0, message: "probe 已取消" };
    const health = provider.health;
    return {
      id: `provider:${provider.definitionId}`,
      status: health?.status === "unhealthy" ? "failed" : "passed",
      elapsedMs: health?.latencyMs ?? 0,
      message: health?.message ?? health?.status ?? "provider metadata verified"
    };
  }

  private assertBuildApprovals(pending: string[], approved: string[]): void {
    const missing = pending.filter((item) => !approved.includes(item));
    if (missing.length) throw new BuildApprovalRequiredError(missing);
  }

  private async validateRequestAgainstGeneration(request: PluginGenerationRequestV1, expectedGenerationId: string): Promise<void> {
    const built = buildGeneration(this.hydrateRequestPatchFiles(request), { hearthVersion: this.hearthVersion, now: this.now });
    if (!built.generation) throw new PlanValidationError(built.diagnostics);
    const kernelEntry = built.generation.entries.find((entry) => entry.pluginId === KERNEL_SERVICES_PLUGIN_ID);
    if (!kernelEntry?.enabled || kernelEntry.activation === "rejected") {
      throw new PluginHostError("KERNEL_SERVICES_PROTECTED", "generation 必须包含已激活的 Hearth 内核能力总线");
    }
    if (expectedGenerationId !== (this.generationId ?? "")) throw new StaleGenerationError(expectedGenerationId, this.generationId);
  }
}

export class PluginHostError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = "PluginHostError";
  }
}

export class StaleGenerationError extends PluginHostError {
  constructor(readonly expected: string, readonly actual: string | null) {
    super("STALE_GENERATION", "插件计划基于过期 generation", { expected, actual });
  }
}

export class BuildApprovalRequiredError extends PluginHostError {
  constructor(readonly pendingBuilds: string[]) {
    super("BUILD_NOT_APPROVED", "插件构建脚本需要显式批准", { pendingBuilds });
  }
}

export class PlanValidationError extends PluginHostError {
  constructor(readonly diagnostics: PluginDiagnosticV1[]) {
    super("INVALID_PLAN", diagnostics.find((item) => item.severity === "error" || item.severity === "fatal")?.message ?? "插件计划校验失败", { diagnostics });
  }
}
