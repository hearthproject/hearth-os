import { Context as CordisContext, Service } from "cordis";
import {
  isHearthServiceId,
  isJsonValue,
  pluginDiagnostic,
  validateWorkflowDefinition,
  type HearthDisposable,
  type HearthEffectSetup,
  type HearthPluginContext,
  type HearthPluginHandleV1,
  type HearthPluginManifestV1,
  type HearthServiceInterceptorV1,
  type JsonObject,
  type JsonValue,
  type PluginDiagnosticV1,
  type PluginLoggerV1,
  type PluginSecretStoreV1,
  type PluginState,
  type PluginStateStoreV1,
  type ProviderHealthV1,
  type RuntimeContributionSnapshotV1,
  type RuntimePluginComponentV1,
  type RuntimeToolContributionV1,
  type ServiceDefinitionV1,
  type ServiceProviderContributionV1,
  type ServiceProviderRecordV1,
  type SubscriptionOptionsV1,
  type ToolDescriptorV1,
  type ModelContributionV1,
  type ModeContributionV1,
  type ExecutorContributionV1,
  type PromptSectionContributionV1,
  type RouteContributionV1,
  type RunToolContributionV1,
  type TriggerContributionV1,
  type WorkflowContributionV1,
  type UiContributionV1,
  validatePluginManifestV1
} from "@hearth/plugin-api";

export interface PluginRuntimeOptions {
  logger?: PluginLoggerV1;
  stateStore?: PluginStateStoreV1;
  secretStore?: PluginSecretStoreV1 | ((pluginId: string) => PluginSecretStoreV1);
  now?: () => Date;
  activationTimeoutMs?: number;
  /** Upper bound for a single plugin teardown before the host reports a diagnostic. */
  disposeTimeoutMs?: number;
}

/** Interceptor chain inherited by a plugin subtree, keyed by Hearth service ID. */
export type ServiceInterceptorsV1 = Map<string, HearthServiceInterceptorV1>;

/** Private service bindings owned by one isolated Hearth scope. */
export type ServiceBindingsV1 = Map<string, unknown>;

export interface PluginScopeV1 {
  key: string;
  bindings: ServiceBindingsV1;
}

export interface RuntimeDiagnosticEventV1 {
  diagnostic: PluginDiagnosticV1;
}

export interface RuntimeGenerationChangedEventV1 {
  generationId: string;
  plugins: string[];
}

export class PluginRuntimeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: JsonObject = {}
  ) {
    super(message);
    this.name = "PluginRuntimeError";
  }
}

export class ServiceProviderConflictError extends PluginRuntimeError {
  constructor(serviceId: string, providerId: string) {
    super("SERVICE_PROVIDER_CONFLICT", `服务 ${serviceId} 已有 Provider，不能再注册 ${providerId}`, { serviceId, providerId });
    this.name = "ServiceProviderConflictError";
  }
}

export class MemoryPluginStateStore implements PluginStateStoreV1 {
  private readonly values = new Map<string, JsonValue>();

  async get<T extends JsonValue>(key: string, fallback: T): Promise<T> {
    const value = this.values.get(key);
    return value === undefined ? fallback : value as T;
  }

  async set(key: string, value: JsonValue): Promise<void> {
    if (!isJsonValue(value)) throw new TypeError("插件状态必须是 JSON 值");
    this.values.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }

  async keys(): Promise<string[]> {
    return [...this.values.keys()].sort();
  }
}

export class EmptyPluginSecretStore implements PluginSecretStoreV1 {
  async has(_name: string): Promise<boolean> {
    return false;
  }

  async get(_name: string): Promise<string | null> {
    return null;
  }
}

class ContributionCollection<T> {
  private readonly values = new Map<string, { pluginId: string; value: T; priority: number }>();

  add(pluginId: string, key: string, value: T, priority = 0): HearthDisposable {
    if (this.values.has(key)) {
      throw new PluginRuntimeError("DUPLICATE_CONTRIBUTION", `贡献点 ${key} 已被注册`);
    }
    const record = { pluginId, value, priority };
    this.values.set(key, record);
    return () => {
      if (this.values.get(key) === record) this.values.delete(key);
    };
  }

  snapshot(): T[] {
    return this.entries().map((entry) => entry.value);
  }

  entries(): Array<{ pluginId: string; value: T; priority: number }> {
    return [...this.values.values()]
      .sort((left, right) => right.priority - left.priority || left.pluginId.localeCompare(right.pluginId))
      .map((record) => ({ ...record }));
  }
}

function safeServiceName(serviceId: string): string {
  return `hearth_${serviceId.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

let scopeSequence = 0;

export enum HearthFiberState {
  Pending = 0,
  Loading = 1,
  Active = 2,
  Failed = 3,
  Disposed = 4,
  Unloading = 5,
  Updating = 6
}

function stateFromFiber(state: number): PluginState {
  switch (state) {
    case HearthFiberState.Pending:
      return "pending";
    case HearthFiberState.Loading:
      return "loading";
    case HearthFiberState.Active:
      return "active";
    case HearthFiberState.Updating:
      return "updating";
    case HearthFiberState.Failed:
      return "failed";
    case HearthFiberState.Unloading:
      return "unloading";
    case HearthFiberState.Disposed:
      return "disposed";
    default:
      return "pending";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultLogger(pluginId: string): PluginLoggerV1 {
  const prefix = `[plugin:${pluginId}]`;
  return {
    debug: (message, details) => console.debug(prefix, message, details ?? ""),
    info: (message, details) => console.info(prefix, message, details ?? ""),
    warn: (message, details) => console.warn(prefix, message, details ?? ""),
    error: (message, details) => console.error(prefix, message, details ?? "")
  };
}

export class HearthPluginRuntime {
  readonly root: CordisContext;
  private readonly logger: PluginLoggerV1;
  private readonly stateStore: PluginStateStoreV1;
  private readonly secretStore: PluginSecretStoreV1 | ((pluginId: string) => PluginSecretStoreV1);
  private readonly now: () => Date;
  private readonly activationTimeoutMs: number;
  private readonly disposeTimeoutMs: number;
  private readonly diagnosticsByPlugin = new Map<string, PluginDiagnosticV1[]>();
  private readonly diagnosticListeners = new Set<(event: RuntimeDiagnosticEventV1) => void>();
  private readonly definitions = new Map<string, ServiceDefinitionV1>();
  private readonly providers = new Map<string, ServiceProviderRecordV1>();
  private readonly providerScopes = new Map<string, string>();
  private readonly tools = new ContributionCollection<RuntimeToolContributionV1>();
  private readonly runTools = new ContributionCollection<RunToolContributionV1>();
  private readonly modes = new ContributionCollection<ModeContributionV1>();
  private readonly models = new ContributionCollection<ModelContributionV1>();
  private readonly executors = new ContributionCollection<ExecutorContributionV1>();
  private readonly prompts = new ContributionCollection<PromptSectionContributionV1>();
  private readonly routes = new ContributionCollection<RouteContributionV1>();
  private readonly triggers = new ContributionCollection<TriggerContributionV1>();
  private readonly workflows = new ContributionCollection<WorkflowContributionV1>();
  private readonly ui = new ContributionCollection<UiContributionV1>();

  constructor(options: PluginRuntimeOptions = {}) {
    this.root = new CordisContext();
    this.logger = options.logger ?? defaultLogger("runtime");
    this.stateStore = options.stateStore ?? new MemoryPluginStateStore();
    this.secretStore = options.secretStore ?? new EmptyPluginSecretStore();
    this.now = options.now ?? (() => new Date());
    this.activationTimeoutMs = Math.max(1, options.activationTimeoutMs ?? 30_000);
    this.disposeTimeoutMs = Math.max(1, options.disposeTimeoutMs ?? 15_000);
  }

  onDiagnostic(listener: (event: RuntimeDiagnosticEventV1) => void): () => void {
    this.diagnosticListeners.add(listener);
    return () => this.diagnosticListeners.delete(listener);
  }

  diagnostics(pluginId?: string): PluginDiagnosticV1[] {
    if (pluginId) return [...(this.diagnosticsByPlugin.get(pluginId) ?? [])];
    return [...this.diagnosticsByPlugin.values()].flat();
  }

  serviceDefinition(serviceId: string): ServiceDefinitionV1 | undefined {
    return this.definitions.get(serviceId);
  }

  serviceDefinitions(): ServiceDefinitionV1[] {
    return [...this.definitions.values()];
  }

  serviceProviders(): ServiceProviderRecordV1[] {
    return [...this.providers.values()];
  }

  resolveService<T = unknown>(serviceId: string): T {
    const value = (this.root as unknown as Record<string, { value?: T } | undefined>)[safeServiceName(serviceId)];
    if (!value) throw new PluginRuntimeError("SERVICE_UNAVAILABLE", `服务不可用：${serviceId}`, { serviceId });
    return value.value as T;
  }

  tool(name: string): RuntimeToolContributionV1 | undefined {
    return this.tools.snapshot().find((item) => item.descriptor.name === name);
  }

  toolsSnapshot(): RuntimeToolContributionV1[] {
    return this.tools.snapshot();
  }

  toolEntriesSnapshot(): Array<{ pluginId: string; contribution: RuntimeToolContributionV1 }> {
    return this.tools.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  runToolEntriesSnapshot(): Array<{ pluginId: string; contribution: RunToolContributionV1 }> {
    return this.runTools.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  modeEntriesSnapshot(): Array<{ pluginId: string; contribution: ModeContributionV1 }> {
    return this.modes.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  modelsSnapshot(): ModelContributionV1[] {
    return this.models.snapshot();
  }

  modelEntriesSnapshot(): Array<{ pluginId: string; contribution: ModelContributionV1 }> {
    return this.models.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  executorsSnapshot(): ExecutorContributionV1[] {
    return this.executors.snapshot();
  }

  executorEntriesSnapshot(): Array<{ pluginId: string; contribution: ExecutorContributionV1 }> {
    return this.executors.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  promptsSnapshot(): PromptSectionContributionV1[] {
    return this.prompts.snapshot();
  }

  route(id: string): RouteContributionV1 | undefined {
    return this.routes.snapshot().find((item) => item.id === id);
  }

  uiSnapshot(): UiContributionV1[] {
    return this.ui.snapshot();
  }

  routesSnapshot(): RouteContributionV1[] {
    return this.routes.snapshot();
  }

  routeEntriesSnapshot(): Array<{ pluginId: string; contribution: RouteContributionV1 }> {
    return this.routes.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  triggersSnapshot(): TriggerContributionV1[] {
    return this.triggers.snapshot();
  }

  triggerEntriesSnapshot(): Array<{ pluginId: string; contribution: TriggerContributionV1 }> {
    return this.triggers.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  workflowsSnapshot(): WorkflowContributionV1[] {
    return this.workflows.snapshot();
  }

  workflowEntriesSnapshot(): Array<{ pluginId: string; contribution: WorkflowContributionV1 }> {
    return this.workflows.entries().map(({ pluginId, value }) => ({ pluginId, contribution: value }));
  }

  contributions(): RuntimeContributionSnapshotV1 {
    return {
      tools: this.tools.snapshot().map((item) => item.descriptor),
      runTools: this.runTools.snapshot().map(({ id, description }) => ({ id, description })),
      modes: this.modes.snapshot().map(({ id, displayName, description, selfModification, riskLevel }) => ({
        id, displayName, description, selfModification, riskLevel
      })),
      models: this.models.snapshot().map(({ probe: _probe, ...descriptor }) => descriptor),
      executors: this.executors.snapshot().map(({ probe: _probe, execute: _execute, resume: _resume, canRun: _canRun, ...descriptor }) => descriptor),
      prompts: this.prompts.snapshot().map(({ compose: _compose, ...descriptor }) => descriptor),
      routes: this.routes.snapshot().map(({ handler: _handler, probe: _probe, ...descriptor }) => descriptor),
      ui: this.ui.snapshot(),
      triggers: this.triggers.snapshot().map(({ dryRun: _dryRun, ...descriptor }) => descriptor),
      workflows: this.workflows.snapshot().map(({ run: _run, ...descriptor }) => descriptor),
      providers: this.serviceProviders()
    };
  }

  mount(
    manifest: HearthPluginManifestV1,
    component: RuntimePluginComponentV1,
    config: JsonObject = {},
    options: {
      generationId?: string;
      interceptors?: ServiceInterceptorsV1;
      scope?: PluginScopeV1;
    } = {}
  ): HearthPluginHandleV1 {
    const generationId = options.generationId ?? manifest.source.locator;
    const interceptors = options.interceptors ?? new Map();
    const scope = options.scope ?? { key: "root", bindings: new Map() };
    const validation = validatePluginManifestV1(manifest);
    if (!validation.ok) {
      for (const code of validation.errors) {
        this.report(pluginDiagnostic({
          code,
          severity: "error",
          pluginId: manifest.id,
          generationId,
          stage: "manifest",
          message: `插件 manifest 校验失败：${code}`,
          nextStep: "修正 manifest 后重新生成插件计划"
        }));
      }
      throw new PluginRuntimeError("INVALID_PLUGIN_MANIFEST", validation.errors.join(", "), { errors: validation.errors });
    }

    const diagnostics: PluginDiagnosticV1[] = [];
    this.diagnosticsByPlugin.set(manifest.id, diagnostics);
    const requiredServices = manifest.services.requires.filter((item) => !item.optional).map((item) => safeServiceName(item.serviceId));
    const abortController = new AbortController();
    let fiber: ReturnType<CordisContext["use"]> | null = null;
    let statusListenerDispose: (() => void) | null = null;
    let disposed = false;

    let componentCompletion: Promise<void> | null = null;
    const pluginComponent = (ctx: CordisContext): any => {
      const projected = this.createPluginContext(ctx, manifest, config, diagnostics, abortController.signal, generationId, interceptors, scope);
      const result = component(projected, config);
      componentCompletion = Promise.resolve(result).then(() => undefined);
      return result;
    };
    (pluginComponent as unknown as { inject: string[] }).inject = requiredServices;

    const states: PluginState[] = [];
    const ready = new Promise<void>((resolve, reject) => {
      try {
        fiber = this.root.use(pluginComponent);
        states.push(stateFromFiber(fiber.state));
        statusListenerDispose = ctxStatusListener(this.root, fiber, manifest.id, diagnostics, states);
        const timeout = AbortSignal.timeout(this.activationTimeoutMs);
        const guard = new Promise<never>((_resolve, timeoutReject) => {
          timeout.addEventListener("abort", () => timeoutReject(new PluginRuntimeError(
            "ACTIVATION_TIMEOUT",
            `插件 ${manifest.id} 在 ${this.activationTimeoutMs}ms 内未完成激活`,
            { pluginId: manifest.id }
          )), { once: true });
        });
        void Promise.race([Promise.all([fiber.then(() => undefined), componentCompletion ?? Promise.resolve()]), guard]).then(() => resolve(), (error) => {
          const diagnostic = pluginDiagnostic({
            code: error instanceof PluginRuntimeError ? error.code : "PLUGIN_ACTIVATION_FAILED",
            severity: "error",
            pluginId: manifest.id,
            generationId,
            stage: "activation",
            message: errorMessage(error),
            nextStep: "调用 plugin_inspect.get_plugin，修复依赖或配置后重试"
          });
          diagnostics.push(diagnostic);
          this.report(diagnostic);
          reject(error);
        });
      } catch (error) {
        reject(error);
      }
    });
    ready.catch(() => undefined);

    const handle: HearthPluginHandleV1 = {
      pluginId: manifest.id,
      generationId,
      get state() {
        const current = fiber;
        return current ? stateFromFiber(current.state) : "pending";
      },
      get states() {
        const current = fiber;
        if (!current) return [...states];
        const live = stateFromFiber(current.state);
        return states.at(-1) === live ? [...states] : [...states, live];
      },
      get diagnostics() {
        return [...diagnostics];
      },
      ready,
      dispose: async () => {
        if (disposed) return;
        disposed = true;
        abortController.abort();
        const target = fiber;
        if (!target) {
          statusListenerDispose?.();
          return;
        }
        let timer: ReturnType<typeof setTimeout> | null = null;
        const timeout = new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), this.disposeTimeoutMs);
          timer.unref?.();
        });
        try {
          const outcome = await Promise.race([target.dispose().then(() => "disposed" as const), timeout]);
          if (outcome === "timeout") {
            const diagnostic = pluginDiagnostic({
              code: "PLUGIN_DISPOSE_TIMEOUT",
              severity: "error",
              pluginId: manifest.id,
              generationId,
              stage: "dispose",
              message: `插件 ${manifest.id} 在 ${this.disposeTimeoutMs}ms 内未完成清理`,
              nextStep: "检查插件 effect 是否等待未完成的 Promise；宿主已停止等待并继续关闭其余插件"
            });
            diagnostics.push(diagnostic);
            this.report(diagnostic);
          }
        } catch (error) {
          const diagnostic = pluginDiagnostic({
            code: "PLUGIN_DISPOSE_FAILED",
            severity: "error",
            pluginId: manifest.id,
            generationId,
            stage: "dispose",
            message: errorMessage(error),
            nextStep: "查看插件清理错误；宿主已聚合全部清理失败并继续卸载其余插件"
          });
          diagnostics.push(diagnostic);
          this.report(diagnostic);
        } finally {
          if (timer) clearTimeout(timer);
          statusListenerDispose?.();
          statusListenerDispose = null;
        }
      }
    };
    return handle;
  }

  async dispose(): Promise<void> {
    await this.root.fiber.dispose();
  }

  private createPluginContext(
    ctx: CordisContext,
    manifest: HearthPluginManifestV1,
    config: JsonObject,
    diagnostics: PluginDiagnosticV1[],
    signal: AbortSignal,
    generationId: string,
    interceptors: ServiceInterceptorsV1,
    scope: PluginScopeV1
  ): HearthPluginContext {
    const context: HearthPluginContext = {
      pluginId: manifest.id,
      generationId,
      config: Object.freeze({ ...config }),
      signal,
      effect: (setup: HearthEffectSetup, label) => (ctx.fiber as any).effect(async () => {
        const dispose = await setup();
        if (typeof dispose !== "function") return;
        return async () => {
          try {
            await dispose();
          } catch (error) {
            const diagnostic = pluginDiagnostic({
              code: "PLUGIN_DISPOSE_FAILED",
              severity: "error",
              pluginId: manifest.id,
              generationId,
              stage: "dispose",
              message: `插件 ${manifest.id} 的 effect ${label ?? "anonymous"} 清理失败：${errorMessage(error)}`,
              details: { label: label ?? null },
              nextStep: "修复清理逻辑；宿主已继续释放同一插件的其余 effect"
            });
            diagnostics.push(diagnostic);
            this.report(diagnostic);
          }
        };
      }, label) as HearthDisposable,
      on: (event, listener, options?: SubscriptionOptionsV1) =>
        (ctx as any).on(event, listener, options) as HearthDisposable,
      emit: (event, ...args) => (ctx as any).emit(event, ...args),
      parallel: async (event, ...args) => (ctx as any).parallel(event, ...args),
      serial: async <T = unknown>(event: string, ...args: unknown[]) =>
        (ctx as any).serial(event, ...args) as Promise<T | undefined>,
      bail: <T = unknown>(event: string, ...args: unknown[]) => (ctx as any).bail(event, ...args) as T | undefined,
      waterfall: <T>(event: string, ...args: unknown[]) => (ctx as any).waterfall(event, ...args) as T,
      inject: <T = unknown>(serviceId: string) => {
        const interceptor = interceptors.get(serviceId);
        const wrap = (value: T): T => interceptor ? interceptor.intercept(value, { pluginId: manifest.id, generationId }) as T : value;
        if (scope.bindings.has(serviceId)) return wrap(scope.bindings.get(serviceId) as T);
        const binding = ctx[safeServiceName(serviceId) as keyof CordisContext] as unknown as { value?: T } | undefined;
        if (!binding) throw new PluginRuntimeError("SERVICE_UNAVAILABLE", `插件依赖的服务不可用：${serviceId}`, { serviceId });
        return wrap(binding.value as T);
      },
      provide: <T = unknown>(provider: ServiceProviderContributionV1<T>) => this.provide(ctx, manifest, provider, generationId, scope),
      isolate: (serviceId: string) => {
        if (!isHearthServiceId(serviceId)) {
          throw new PluginRuntimeError("SERVICE_NOT_ISOLATABLE", `SERVICE_NOT_ISOLATABLE: 只能隔离声明过的 Hearth 服务：${serviceId}`, { serviceId });
        }
        scopeSequence += 1;
        const bindings = new Map(scope.bindings);
        bindings.delete(serviceId);
        return this.createPluginContext(ctx, manifest, config, diagnostics, signal, generationId, interceptors, {
          key: `${scope.key}/${serviceId}#${scopeSequence}`,
          bindings
        });
      },
      intercept: <T = unknown>(serviceId: string, interceptor: HearthServiceInterceptorV1<T>) => {
        if (!isHearthServiceId(serviceId)) {
          throw new PluginRuntimeError("SERVICE_NOT_INTERCEPTABLE", `SERVICE_NOT_INTERCEPTABLE: 只能拦截声明过的 Hearth 服务：${serviceId}`, { serviceId });
        }
        if (!interceptor || typeof interceptor.intercept !== "function") {
          throw new PluginRuntimeError("INVALID_INTERCEPTOR", "INVALID_INTERCEPTOR: 拦截器必须提供 intercept(implementation, scope) 方法", { serviceId });
        }
        const next = new Map(interceptors);
        next.set(serviceId, interceptor as HearthServiceInterceptorV1);
        return this.createPluginContext(ctx, manifest, config, diagnostics, signal, generationId, next, scope);
      },
      use: (plugin, childConfig = {}) => {
        const suffix = (plugin.name || "child")
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, "-")
          .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "") || "child";
        const id = `${manifest.id}.${suffix}`;
        const childManifest = {
          ...manifest,
          id,
          name: plugin.name || id,
          entry: null,
          services: {
            requires: [],
            optional: [],
            provides: []
          },
          contributions: {
            tools: [],
            runTools: [],
            modes: [],
            models: [],
            executors: [],
            prompts: [],
            routes: [],
            ui: [],
            triggers: [],
            workflows: []
          }
        } satisfies HearthPluginManifestV1;
        return this.mount(childManifest, plugin, childConfig, { generationId, interceptors, scope });
      },
      state: this.namespacedState(manifest.stateNamespace ?? manifest.id),
      secrets: (() => {
        const store = typeof this.secretStore === "function" ? this.secretStore(manifest.id) : this.secretStore;
        return {
          has: async (name) => manifest.permissions.secrets.includes(name) && await store.has(name),
          get: async (name) => manifest.permissions.secrets.includes(name) ? store.get(name) : null
        };
      })(),
      diagnostics: {
        report: (diagnostic) => {
          const item = pluginDiagnostic({ ...diagnostic, pluginId: manifest.id, generationId });
          diagnostics.push(item);
          this.report(item);
        }
      },
      logger: this.logger,
      tools: {
        register: (contribution) => this.registerContribution(ctx, `tool:${contribution.descriptor.name}`, () => this.tools.add(manifest.id, contribution.descriptor.name, contribution), manifest.id, generationId)
      },
      runTools: {
        register: (contribution) => this.registerContribution(ctx, `run-tool:${contribution.id}`, () => this.runTools.add(manifest.id, contribution.id, contribution), manifest.id, generationId)
      },
      modes: {
        register: (contribution) => this.registerContribution(ctx, `mode:${contribution.id}`, () => this.modes.add(manifest.id, contribution.id, contribution), manifest.id, generationId)
      },
      models: {
        register: (contribution) => this.registerContribution(ctx, `model:${contribution.id}`, () => this.models.add(manifest.id, contribution.id, contribution), manifest.id, generationId)
      },
      executors: {
        register: (contribution) => this.registerContribution(ctx, `executor:${contribution.id}`, () => this.executors.add(manifest.id, contribution.id, contribution), manifest.id, generationId)
      },
      prompts: {
        register: (contribution) => this.registerContribution(ctx, `prompt:${contribution.id}`, () => this.prompts.add(manifest.id, contribution.id, contribution, contribution.priority), manifest.id, generationId)
      },
      routes: {
        register: (contribution) => this.registerContribution(ctx, `route:${contribution.id}`, () => this.routes.add(manifest.id, contribution.id, contribution), manifest.id, generationId)
      },
      triggers: {
        register: (contribution) => this.registerContribution(ctx, `trigger:${contribution.id}`, () => this.triggers.add(manifest.id, contribution.id, contribution), manifest.id, generationId)
      },
      workflows: {
        register: (contribution) => {
          const issues = validateWorkflowDefinition(contribution);
          if (issues.length > 0) {
            throw new PluginRuntimeError(
              "WORKFLOW_DEFINITION_INVALID",
              `工作流 ${contribution.id} 定义无效：${issues.map((issue) => issue.code).join(", ")}`,
              { workflowId: contribution.id, issues: issues.map((issue) => issue.code), messages: issues.map((issue) => issue.message) }
            );
          }
          return this.registerContribution(ctx, `workflow:${contribution.id}`, () => this.workflows.add(manifest.id, contribution.id, contribution), manifest.id, generationId);
        }
      },
      ui: {
        register: (contribution) => this.registerContribution(ctx, `ui:${contribution.id}`, () => this.ui.add(manifest.id, contribution.id, contribution, contribution.priority), manifest.id, generationId)
      }
    };
    return context;
  }

  private namespacedState(namespace: string): PluginStateStoreV1 {
    return {
      get: <T extends JsonValue>(key: string, fallback: T) => this.stateStore.get(`${namespace}:${key}`, fallback),
      set: (key, value) => this.stateStore.set(`${namespace}:${key}`, value),
      delete: (key) => this.stateStore.delete(`${namespace}:${key}`),
      keys: async () => (await this.stateStore.keys()).filter((key) => key.startsWith(`${namespace}:`)).map((key) => key.slice(namespace.length + 1))
    };
  }

  private provide<T>(ctx: CordisContext, manifest: HearthPluginManifestV1, provider: ServiceProviderContributionV1<T>, generationId: string, scope: PluginScopeV1): void {
    const definition = provider.definition;
    this.definitions.set(definition.id, definition);
    const existing = [...this.providers.entries()].find(([recordKey, item]) => (
      item.definitionId === definition.id && (this.providerScopes.get(recordKey) ?? "root") === scope.key
    ));
    if (existing) throw new ServiceProviderConflictError(definition.id, provider.providerId);
    if (scope.key !== "root") {
      if (scope.bindings.has(definition.id)) throw new ServiceProviderConflictError(definition.id, provider.providerId);
      this.provideScoped(ctx, manifest, provider, generationId, scope);
      return;
    }
    const serviceName = safeServiceName(definition.id);
    class BindingsService extends Service {
      readonly value: T;
      constructor(context: CordisContext) {
        super(context, serviceName);
        this.value = provider.implementation;
      }
    }
    const record: ServiceProviderRecordV1 = {
      providerId: provider.providerId,
      pluginId: manifest.id,
      generationId,
      definitionId: definition.id,
      version: provider.definition.version,
      priority: provider.priority,
      health: null
    };
    const recordKey = `${manifest.id}:${provider.providerId}`;
    this.providers.set(recordKey, record);
    this.providerScopes.set(recordKey, scope.key);
    ctx.fiber.effect(() => {
      const fiber = ctx.use(BindingsService);
      this.trackProviderHealth(record, provider);
      return async () => {
        this.providers.delete(recordKey);
        this.providerScopes.delete(recordKey);
        await fiber.dispose();
      };
    }, `provide:${definition.id}`);
  }

  private provideScoped<T>(ctx: CordisContext, manifest: HearthPluginManifestV1, provider: ServiceProviderContributionV1<T>, generationId: string, scope: PluginScopeV1): void {
    const definition = provider.definition;
    const record: ServiceProviderRecordV1 = {
      providerId: provider.providerId,
      pluginId: manifest.id,
      generationId,
      definitionId: definition.id,
      version: definition.version,
      priority: provider.priority,
      health: null
    };
    const recordKey = `${manifest.id}:${scope.key}:${provider.providerId}`;
    scope.bindings.set(definition.id, provider.implementation);
    this.providers.set(recordKey, record);
    this.providerScopes.set(recordKey, scope.key);
    ctx.fiber.effect(() => () => {
      scope.bindings.delete(definition.id);
      this.providers.delete(recordKey);
      this.providerScopes.delete(recordKey);
    }, `provide:${definition.id}`);
    this.trackProviderHealth(record, provider);
  }

  private trackProviderHealth<T>(record: ServiceProviderRecordV1, provider: ServiceProviderContributionV1<T>): void {
    if (provider.healthCheck) {
      try {
        void Promise.resolve(provider.healthCheck()).then((health) => {
          record.health = health;
        }, (error: unknown) => {
          record.health = {
            status: "unhealthy",
            checkedAt: this.now().toISOString(),
            latencyMs: null,
            message: errorMessage(error)
          };
        });
      } catch (error) {
        record.health = {
          status: "unhealthy",
          checkedAt: this.now().toISOString(),
          latencyMs: null,
          message: errorMessage(error)
        };
      }
      return;
    }
    record.health = { status: "healthy", checkedAt: this.now().toISOString(), latencyMs: 0, message: null };
  }

  private registerContribution<T>(
    ctx: CordisContext,
    label: string,
    register: () => HearthDisposable,
    pluginId: string,
    generationId: string
  ): HearthDisposable {
    try {
      // Cordis owns the contribution lifetime. A plugin cannot leave stale
      // tools, prompts, routes or UI behind after its fiber is disposed.
      return (ctx.fiber as any).effect(register, label) as HearthDisposable;
    } catch (error) {
      const diagnostic = pluginDiagnostic({
        code: error instanceof PluginRuntimeError ? error.code : "CONTRIBUTION_REGISTRATION_FAILED",
        severity: "error",
        pluginId,
        generationId,
        stage: "registration",
        message: errorMessage(error),
        details: { key: label },
        nextStep: "检查是否存在重复贡献点或移除冲突插件"
      });
      this.report(diagnostic);
      throw error;
    }
  }

  private report(diagnostic: PluginDiagnosticV1): void {
    for (const listener of this.diagnosticListeners) listener({ diagnostic });
  }
}

function ctxStatusListener(
  root: CordisContext,
  fiber: ReturnType<CordisContext["use"]>,
  pluginId: string,
  diagnostics: PluginDiagnosticV1[],
  states: PluginState[]
): () => void {
  const dispose = (root.on as any)("internal/status", (current: typeof fiber, oldState: HearthFiberState) => {
    if (current !== fiber) return;
    const next = stateFromFiber(current.state);
    if (states.at(-1) !== next) states.push(next);
    if (Number(current.state) === HearthFiberState.Failed && oldState !== HearthFiberState.Failed) {
      diagnostics.push(pluginDiagnostic({
        code: "PLUGIN_FIBER_FAILED",
        severity: "error",
        pluginId,
        generationId: null,
        stage: "fiber",
        message: `插件 ${pluginId} 的 Fiber 进入失败状态`,
        nextStep: "查看插件操作日志并修复激活错误"
      }));
    }
  }, { global: true });
  return () => dispose();
}
