import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, isAbsolute, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import type { HearthStore } from "@hearth/eventlog";
import {
  pluginDiagnostic,
  type HearthGenerationV1,
  type HearthProfileV1,
  type JsonObject,
  type PluginChangePlanV1,
  type PluginGenerationRequestV1,
  type PluginOperationV1,
  type PluginDiagnosticV1,
  type PluginPatchOperationV1,
  type ServiceProviderRecordV1
} from "@hearth/plugin-api";
import {
  PluginManager,
  SqlitePluginAuditRepository,
  SqlitePluginChangePlanRepository,
  SqlitePluginGenerationRepository,
  SqlitePluginOperationRepository,
  buildGeneration,
  diffGenerations,
  type ApplyPluginRequestV1,
  type ApplyPluginResultV1,
  type PluginOperationEventV1
} from "@hearth/plugin-manager";
import type { HearthPluginRuntime } from "@hearth/plugin-runtime";
import { syncExecutorContributions } from "./executors.ts";
import {
  PluginPackageInstaller,
  type InterruptedPackageRecovery,
  type PluginPackageInstallInput,
  type PluginPackageInstallResult
} from "./plugin-installer.ts";
import { SecretBox } from "./secrets.ts";
import { preparePluginPlan } from "./plugin-plan.ts";
import { DOMAIN_SERVICES_PLUGIN_ID, KERNEL_SERVICES_PLUGIN_ID, ensureKernelServices, type KernelServiceSources } from "./plugin-kernel-services.ts";
import { recordShutdownDiagnostic } from "./shutdown.ts";
import { ensureBuiltinToolsPlugin } from "./plugin-builtin-tools.ts";
import { ensureFirstPartyRuntimePlugins } from "./plugin-first-party-runtime.ts";
import { ensureModePlugins } from "./plugin-modes.ts";
import {
  disposeMounted,
  emptyCapabilityView,
  capabilityView,
  mountGeneration,
  type GenerationMountDependencies,
  type MountedGeneration,
  type PluginCapabilityView
} from "./plugin-host-mount.ts";
import { probePlugin, type PluginProbeResult } from "./plugin-host-probe.ts";
import {
  BuildApprovalRequiredError,
  PlanValidationError,
  PluginHostError,
  StaleGenerationError
} from "./plugin-host-errors.ts";
import {
  createDefaultFirstPartyComponentRegistry,
  type FirstPartyComponentOverrides,
  type FirstPartyComponentRegistry
} from "./plugin-first-party-components.ts";
import type { DomainToolSources } from "./plugin-domain-tools.ts";

export {
  BuildApprovalRequiredError,
  PlanValidationError,
  PluginHostError,
  StaleGenerationError
} from "./plugin-host-errors.ts";
export { isHostRenderableUi, type PluginCapabilityView } from "./plugin-host-mount.ts";

declare module "fastify" {
  interface FastifyInstance {
    pluginHost: PluginHost;
  }
}

export const PLUGIN_PROFILE_FILENAME = "plugin-profile.json";

export interface PluginHostOptions {
  store: HearthStore;
  dataDir: string;
  hearthVersion?: string;
  executorSettingsPath?: string;
  kernelServices?: KernelServiceSources;
  /** Host services that back the generation-pinned domain tools. */
  domainSources?: DomainToolSources;
  /** Extra first-party component resolvers; a later entry wins over a built-in one. */
  firstPartyComponents?: FirstPartyComponentOverrides;
  now?: () => Date;
  secretBox?: SecretBox;
}

/** Facts reported after a creation-mode change activated a new generation. */
export interface PluginSelfModificationInput {
  taskId: string | null;
  runId: string | null;
  pluginId: string | null;
  operationId: string;
  previousGenerationId: string | null;
  generationId: string;
  originalRequest: string;
}

export interface PluginHostHooks {
  /** Called after an agent-driven change committed a newer generation. */
  onSelfModificationApplied?(input: PluginSelfModificationInput): void;
}

/** Automatic self-modifications allowed per task before the agent must ask. */
export const MAX_SELF_MODIFICATIONS_PER_TASK = 3;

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
      orderedBundles: [...(generation.orderedBundles ?? [])],
      entries: generation.entries.map((entry) => ({
        id: entry.id,
        pluginId: entry.pluginId,
        version: entry.version,
        enabled: entry.enabled,
        required: entry.required,
        source: entry.source,
        config: entry.config,
        patchOrigin: entry.patchOrigin ?? null
      }))
    },
    manifests: generation.entries.map((entry) => entry.manifest),
    bundles: []
  };
}

function atomicJsonWrite(path: string, value: unknown): void {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  // Windows can transiently lock the target (antivirus, another process
  // rewriting the same profile in tests); retry briefly instead of failing.
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      renameSync(temporary, path);
      return;
    } catch (error) {
      lastError = error;
      const deadline = Date.now() + 25;
      while (Date.now() < deadline) {
        // brief spin: the rename is synchronous, so a timer cannot help here
      }
    }
  }
  throw lastError;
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

export class PluginHost {
  readonly store: HearthStore;
  readonly dataDir: string;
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
  private hooks: PluginHostHooks = {};
  private readonly selfModificationCounts = new Map<string, number>();
  private unsubscribes: Array<() => void> = [];
  private request: PluginGenerationRequestV1 = emptyPluginGenerationRequest();
  private initialized = false;
  private readonly now: () => Date;
  private readonly hearthVersion: string;
  private readonly profilePath: string;
  private readonly executorSettingsPath: string;
  private readonly kernelServices: KernelServiceSources;
  private domainSources: DomainToolSources | undefined;
  private readonly firstPartyOverrides: FirstPartyComponentOverrides | undefined;
  private firstPartyComponents: FirstPartyComponentRegistry;
  private readonly secretBox: SecretBox;

  constructor(options: PluginHostOptions) {
    this.store = options.store;
    this.dataDir = options.dataDir;
    this.now = options.now ?? (() => new Date());
    this.hearthVersion = options.hearthVersion ?? "0.9.1";
    this.executorSettingsPath = options.executorSettingsPath ?? join(options.dataDir, "executor-settings.json");
    this.kernelServices = options.kernelServices ?? {};
    this.domainSources = options.domainSources;
    this.firstPartyOverrides = options.firstPartyComponents;
    this.firstPartyComponents = this.buildFirstPartyComponents();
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

  private buildFirstPartyComponents(): FirstPartyComponentRegistry {
    return createDefaultFirstPartyComponentRegistry({
      kernelServices: this.kernelServices,
      ...(this.domainSources ? { domainSources: this.domainSources } : {}),
      ...(this.firstPartyOverrides ? { overrides: this.firstPartyOverrides } : {})
    });
  }

  /**
   * Attach the services that back generation-pinned domain tools.
   *
   * The runtime app builds those services after the plugin host exists (the
   * scheduler owns browser sessions), so the host accepts them once, before
   * initialization, and rebuilds the first-party component table.
   */
  attachDomainSources(sources: DomainToolSources): void {
    if (this.initialized) throw new Error("PluginHost 已初始化，不能再替换领域工具源");
    this.domainSources = sources;
    this.firstPartyComponents = this.buildFirstPartyComponents();
  }

  /** Attach host callbacks used by creation-mode continuity. */
  attachHooks(hooks: PluginHostHooks): void {
    this.hooks = { ...this.hooks, ...hooks };
  }

  /** True while the task may still change the profile without asking again. */
  canSelfModify(taskId: string | null | undefined): boolean {
    if (!taskId) return true;
    return (this.selfModificationCounts.get(taskId) ?? 0) < MAX_SELF_MODIFICATIONS_PER_TASK;
  }

  /** Record a committed agent-driven change and hand it to the host hooks. */
  notifySelfModification(input: PluginSelfModificationInput): void {
    if (input.taskId) {
      this.selfModificationCounts.set(input.taskId, (this.selfModificationCounts.get(input.taskId) ?? 0) + 1);
    }
    this.audit.record({
      operationId: input.operationId,
      eventType: "plugin.self.modified",
      pluginId: input.pluginId,
      payload: { ...input }
    });
    this.hooks.onSelfModificationApplied?.(input);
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
    this.request = ensureKernelServices(ensureBuiltinToolsPlugin(ensureModePlugins(ensureFirstPartyRuntimePlugins(
      this.hydrateRequestPatchFiles(loadedRequest),
      this.domainSources
    ))));
    const hasKernelServices = this.manager.generation?.entries.some((entry) => (entry.pluginId === KERNEL_SERVICES_PLUGIN_ID || entry.pluginId === DOMAIN_SERVICES_PLUGIN_ID) && entry.enabled && entry.activation !== "rejected");
    const requested = buildGeneration(this.request, { hearthVersion: this.hearthVersion, now: this.now });
    // First-party manifests (names, descriptions, contributions) move with the
    // binary. When they differ from the persisted generation, rebuild it so an
    // upgrade takes effect on the next start instead of reusing stale metadata.
    const contentChanged = Boolean(
      requested.generation
      && this.manager.generation
      && requested.generation.contentHash !== this.manager.generation.contentHash
    );
    if (!this.manager.generation || !hasKernelServices || contentChanged) {
      const applied = await this.manager.apply({
        request: this.request,
        originalRequest: "初始化插件 profile",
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
        this.runtimes.set(generationId, await mountGeneration(this.mountContext(), pinned));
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
      if (this.pending && this.pending !== previousPending) await disposeMounted(this.pending);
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
      originalRequest: input.originalRequest ?? `安装 ${input.kind} 插件：${input.locator}`,
      clientRequestId: packageRequestId,
      expectedGenerationId: input.expectedGenerationId,
      ...(input.actor ? { actor: input.actor } : {})
    }, "package-install");
    let installed: PluginPackageInstallResult | null = null;
    const installSnapshot = await this.packages.snapshotInstalled(`install-${input.clientRequestId}`);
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
        originalRequest: input.originalRequest ?? `安装 ${input.kind} 插件：${input.locator}`,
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
        packageResult: {
          ...installed.packageResult,
          packageSnapshot: installSnapshot.path,
          lockfileSnapshot: installSnapshot.lockfiles[0]?.sha256 ?? null
        },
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
    return this.changeRequest({ request, originalRequest: `配置插件 ${pluginId}`, ...input });
  }

  async enable(pluginId: string, input: { clientRequestId: string; expectedGenerationId: string }): Promise<ApplyPluginResultV1> {
    const request = structuredClone(this.request);
    const entry = request.profile.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
    if (!entry) throw new Error(`插件 ${pluginId} 不在当前 profile`);
    entry.enabled = true;
    return this.changeRequest({ request, originalRequest: `启用插件 ${pluginId}`, ...input });
  }

  async disable(pluginId: string, input: { clientRequestId: string; expectedGenerationId: string }): Promise<ApplyPluginResultV1> {
    if (pluginId === KERNEL_SERVICES_PLUGIN_ID || pluginId === DOMAIN_SERVICES_PLUGIN_ID) {
      throw new PluginHostError("SERVICE_BUS_PROTECTED", "内核与领域能力总线不能由插件管理器停用", { pluginId });
    }
    const request = structuredClone(this.request);
    const entry = request.profile.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
    if (!entry) throw new Error(`插件 ${pluginId} 不在当前 profile`);
    entry.enabled = false;
    return this.changeRequest({ request, originalRequest: `停用插件 ${pluginId}`, ...input });
  }

  async remove(pluginId: string, input: { clientRequestId: string; expectedGenerationId: string }): Promise<ApplyPluginResultV1> {
    if (pluginId === KERNEL_SERVICES_PLUGIN_ID || pluginId === DOMAIN_SERVICES_PLUGIN_ID) throw new PluginHostError("KERNEL_SERVICES_PROTECTED", "内核与领域能力总线不能由插件管理器移除", { pluginId });
    const request = structuredClone(this.request);
    const before = request.profile.entries.length;
    request.profile.entries = request.profile.entries.filter((item) => item.pluginId !== pluginId && item.id !== pluginId);
    if (request.profile.entries.length === before) throw new Error(`插件 ${pluginId} 不在当前 profile`);
    request.manifests = request.manifests.filter((item) => item.id !== pluginId);
    return this.changeRequest({ request, originalRequest: `移除插件 ${pluginId}`, ...input });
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
    let packageSnapshotPath: string | null = null;
    let lockfileSnapshot: string | null = null;
    try {
      let request = prepared.request;
      if (prepared.generatedFiles.length > 0) {
        if (!prepared.manifest) throw new PlanValidationError([
          ...prepared.diagnostics,
          this.planDiagnostic("CODE_MANIFEST_MISSING", "生成代码计划缺少 manifest", plan)
        ]);
        const snapshot = await this.packages.snapshotInstalled(`plan-${plan.planId}`);
        packageSnapshotPath = snapshot.path;
        lockfileSnapshot = snapshot.lockfiles[0]?.sha256 ?? null;
        plan.rollbackPoint = {
          ...plan.rollbackPoint,
          packageSnapshot: packageSnapshotPath,
          lockfileSnapshot
        };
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
        packageResult: {
          ...generatedPackage.packageResult,
          packageSnapshot: packageSnapshotPath,
          lockfileSnapshot
        },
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

  async probe(pluginId: string): Promise<PluginProbeResult> {
    this.assertInitialized();
    return probePlugin(this, pluginId);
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
    const source = await this.operation(operationId);
    try {
      const result = await this.manager.rollback(operationId, clientRequestId);
      if (result.generation) await this.commitStagedGeneration(result.generation);
      const snapshotPath = source?.packageResult?.packageSnapshot ?? null;
      if (!snapshotPath || !result.operation.rollback) return result;
      let restored: { restoredLockfile: boolean; entries: number } | null = null;
      let failure: string | null = null;
      try {
        restored = await this.packages.restoreInstalled(snapshotPath);
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      const rollback = {
        ...result.operation.rollback,
        restoredLockfile: restored?.restoredLockfile ?? false,
        message: restored
          ? `已恢复旧 generation、插件包与 lockfile 快照（${restored.entries} 个文件）`
          : `已恢复旧 generation，但插件包快照恢复失败：${failure ?? "未知原因"}`
      };
      const patched: PluginOperationV1 = {
        ...result.operation,
        rollback,
        warnings: failure
          ? [...result.operation.warnings, pluginDiagnostic({
              code: "PACKAGE_SNAPSHOT_RESTORE_FAILED",
              severity: "warning",
              pluginId: source?.target.id ?? null,
              generationId: result.operation.newGenerationId,
              stage: "rollback",
              message: failure,
              details: { snapshotPath },
              repairAction: null,
              nextStep: "手动核对 plugins/installed 目录与 lockfile；必要时重新安装插件"
            })]
          : result.operation.warnings
      };
      await this.manager.saveOperation(patched, true);
      return { ...result, operation: patched };
    } finally {
      // A failed rollback can leave the restaged candidate behind; release it
      // instead of leaking a mounted runtime until the next generation switch.
      if (this.pending) await disposeMounted(this.pending);
      this.pending = null;
    }
  }

  inspect() {
    return this.manager.inspect();
  }

  capabilitiesFor(generationId: string | null = this.generationId): PluginCapabilityView {
    if (!generationId) return emptyCapabilityView("");
    const mounted = this.runtimes.get(generationId);
    if (mounted) return capabilityView(mounted);
    const generation = this.generation?.generationId === generationId ? this.generation : null;
    return emptyCapabilityView(generationId, generation);
  }

  onOperation(listener: (event: PluginOperationEventV1) => void): () => void {
    this.operationListeners.add(listener);
    return () => this.operationListeners.delete(listener);
  }

  onDiagnostic(listener: (diagnostic: PluginDiagnosticV1) => void): () => void {
    this.runtimeDiagnosticListeners.add(listener);
    return () => this.runtimeDiagnosticListeners.delete(listener);
  }

  /** Record a shutdown-phase diagnostic so the UI can explain an incomplete teardown. */
  recordShutdownDiagnostic(event: { code: string; phase: string; message: string }): void {
    recordShutdownDiagnostic({ generationId: this.generationId ?? "", audit: { record: (input) => this.audit.record(input) }, listeners: this.runtimeDiagnosticListeners }, event);
  }

  async close(): Promise<void> {
    for (const unsubscribe of this.unsubscribes.splice(0)) unsubscribe();
    const unique = [...new Set([...this.runtimes.values(), ...(this.pending ? [this.pending] : [])])];
    for (const mounted of unique.reverse()) await disposeMounted(mounted);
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
    if (this.pending) await disposeMounted(this.pending);
    this.pending = await mountGeneration(this.mountContext(), generation, signal);
  }

  private async replaceActiveGeneration(generation: HearthGenerationV1): Promise<void> {
    const staged = this.pending ?? await mountGeneration(this.mountContext(), generation);
    await this.commitStagedGeneration(generation, staged);
  }

  private async commitStagedGeneration(generation: HearthGenerationV1, staged = this.pending): Promise<void> {
    if (!staged || staged.generation.generationId !== generation.generationId) {
      if (staged) await disposeMounted(staged);
      staged = await mountGeneration(this.mountContext(), generation);
    }
    const previous = this.active;
    this.active = staged;
    this.pending = null;
    this.runtimes.set(generation.generationId, staged);
    syncExecutorContributions(generation);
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
      await disposeMounted(mounted);
      this.runtimes.delete(generationId);
    }
  }

  private mountContext(): GenerationMountDependencies {
    return {
      host: this,
      dataDir: this.dataDir,
      activationTimeoutMs: this.request.profile.activationPolicy.timeoutMs,
      store: this.store,
      secretBox: this.secretBox,
      now: this.now,
      audit: this.audit,
      components: this.firstPartyComponents,
      forwardDiagnostic: (diagnostic) => { for (const listener of this.runtimeDiagnosticListeners) listener(diagnostic); }
    };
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
