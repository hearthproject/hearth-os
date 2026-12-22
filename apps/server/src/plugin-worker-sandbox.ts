/**
 * Self-contained JavaScript loaded into a Node worker. It intentionally has no
 * imports from the host bundle. Plugin code receives only a proxy context whose
 * host capabilities are JSON-shaped RPC requests.
 */
function hearthWorkerRuntimeMain(): void {
  const { parentPort, workerData } = require("node:worker_threads") as typeof import("node:worker_threads");
  const { pathToFileURL } = require("node:url") as typeof import("node:url");
  const { AsyncLocalStorage } = require("node:async_hooks") as typeof import("node:async_hooks");
  const port = parentPort;
  if (!port) throw new Error("plugin worker requires parentPort");

  type Pending = { resolve(value: unknown): void; reject(error: Error): void };
  type Handler = (payload: Record<string, unknown>, runContext?: Record<string, unknown>) => Promise<unknown> | unknown;
  type ToolHandler = (input: unknown, callContext: Record<string, unknown>) => Promise<unknown> | unknown;

  const pending = new Map<string, Pending>();
  const controllers = new Map<string, AbortController>();
  const handlers = new Map<string, Handler>();
  const runToolHandlers = new Map<string, { execute?: ToolHandler; probe?: Handler }>();
  const invocationScope = new AsyncLocalStorage<string>();
  const effectDisposers: Array<() => unknown> = [];
  const eventListeners = new Map<string, Set<(...args: unknown[]) => unknown>>();
  let requestSequence = 0;
  let runToolFactorySequence = 0;
  let disposed = false;

  const toError = (value: unknown): Error => {
    if (value && typeof value === "object" && "message" in value) {
      const item = value as { message?: unknown; stack?: unknown };
      const error = new Error(String(item.message ?? "worker invocation failed"));
      if (typeof item.stack === "string") error.stack = item.stack;
      return error;
    }
    return new Error(String(value));
  };

  const request = (method: string, payload: Record<string, unknown> = {}): Promise<unknown> => {
    if (disposed) return Promise.reject(new Error("plugin worker is disposed"));
    const id = `worker-request-${++requestSequence}`;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      port.postMessage({ type: "host-request", id, method, payload, parentId: invocationScope.getStore() ?? null });
    });
  };

  const register = (kind: string, key: string, descriptor: unknown, options: Record<string, unknown> = {}): (() => void) => {
    const normalized = JSON.parse(JSON.stringify(descriptor)) as Record<string, unknown>;
    port.postMessage({ type: "registered", kind, key, descriptor: normalized, ...options });
    return () => handlers.delete(`${kind}:${key}`);
  };

  const listListeners = (event: string): Array<(...args: unknown[]) => unknown> => [...(eventListeners.get(event) ?? [])];
  const listenerDisposer = (event: string, listener: (...args: unknown[]) => unknown): (() => void) => {
    const listeners = eventListeners.get(event) ?? new Set();
    listeners.add(listener);
    eventListeners.set(event, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) eventListeners.delete(event);
    };
  };

  const signalFor = (requestId: string): AbortSignal =>
    controllers.get(requestId)?.signal ?? new AbortController().signal;

  const executeInvocation = async (message: { id: string; kind: string; key: string; payload: Record<string, unknown> }): Promise<unknown> => {
    const controller = new AbortController();
    controllers.set(message.id, controller);
    try {
      return await invocationScope.run(message.id, async () => {
        const value = (message.payload.value ?? {}) as Record<string, unknown>;
        if (message.kind === "runTool.execute") {
          const token = String(value.executionToken ?? "");
          const toolName = String(value.toolName ?? "");
          const runtimeTool = runToolHandlers.get(`${token}:${toolName}`);
          if (!runtimeTool?.execute) throw new Error(`runTool execution expired: ${toolName}`);
          const callContext = (value.context ?? {}) as Record<string, unknown>;
          return await runtimeTool.execute(value.input, { ...callContext, signal: controller.signal });
        }
        if (message.kind === "runTool.probe") {
          const token = String(value.executionToken ?? "");
          const toolName = String(value.toolName ?? "");
          const runtimeTool = runToolHandlers.get(`${token}:${toolName}`);
          if (!runtimeTool?.probe) throw new Error(`runTool probe unavailable: ${toolName}`);
          return await runtimeTool.probe({ ...(value.context ?? {}), signal: controller.signal });
        }
        const handler = handlers.get(`${message.kind}:${message.key}`);
        if (!handler) throw new Error(`worker contribution unavailable: ${message.kind}:${message.key}`);
        if (message.kind.startsWith("tool.")) {
          return await handler({ ...value, signal: controller.signal });
        }
        if (message.kind.startsWith("executor.")) {
          return await handler({
            ...value,
            signal: controller.signal,
            callTool: (call: unknown) => request("callback.call", { token: message.payload.callToolToken, payload: call }),
            onProgress: (event: unknown) => {
              void request("callback.call", { token: message.payload.progressToken, payload: event }).catch(() => undefined);
            }
          });
        }
        if (message.kind === "route.handle") {
          return await handler({ ...value, signal: controller.signal });
        }
        if (message.kind === "workflow.run") {
          const input = (value.input ?? {}) as Record<string, unknown>;
          return await handler(input, {
            generationId: String(value.generationId ?? workerData.generationId),
            signal: controller.signal,
            dryRun: value.dryRun === true
          });
        }
        if (message.payload.hasSignal === true) {
          return await handler({ ...value, signal: controller.signal });
        }
        return await handler((message.payload.value ?? message.payload) as Record<string, unknown>);
      });
    } finally {
      controllers.delete(message.id);
    }
  };

  const remoteService = (serviceId: string): Record<string, unknown> => new Proxy({}, {
    get(_target, property) {
      if (property === "then") return undefined;
      if (property === "ready") return true;
      return (...args: unknown[]) => request("service.invoke", { serviceId, method: String(property), args });
    }
  });

  const context = {
    pluginId: String(workerData.pluginId),
    generationId: String(workerData.generationId),
    config: Object.freeze(workerData.config ?? {}),
    signal: new AbortController().signal,
    effect(setup: () => unknown, _label?: string) {
      const pendingSetup = Promise.resolve().then(setup);
      const dispose = async () => {
        const value = await pendingSetup;
        if (typeof value === "function") await value();
      };
      effectDisposers.push(dispose);
      return () => { void dispose(); };
    },
    on: listenerDisposer,
    emit(event: string, ...args: unknown[]) {
      for (const listener of listListeners(event)) listener(...args);
    },
    async parallel(event: string, ...args: unknown[]) {
      await Promise.all(listListeners(event).map((listener) => listener(...args)));
    },
    async serial(event: string, ...args: unknown[]) {
      let result: unknown;
      for (const listener of listListeners(event)) result = await listener(...args);
      return result;
    },
    bail(event: string, ...args: unknown[]) {
      for (const listener of listListeners(event)) {
        const result = listener(...args);
        if (result !== undefined) return result;
      }
      return undefined;
    },
    waterfall(event: string, ...args: unknown[]) {
      let value = args[0];
      for (const listener of listListeners(event)) {
        const result = listener(value);
        if (result !== undefined) value = result;
      }
      return value;
    },
    inject(serviceId: string) {
      return remoteService(serviceId);
    },
    provide(provider: { definition: { methods: Array<{ name: string }> }; providerId: string; priority: number; implementation: unknown; healthCheck?: () => Promise<unknown> }) {
      const key = provider.providerId;
      const implementation = (provider.implementation ?? {}) as Record<string, unknown>;
      const methodNames = new Set(provider.definition.methods.map((method) => method.name));
      for (const [name, value] of Object.entries(implementation)) if (typeof value === "function") methodNames.add(name);
      handlers.set(`service:${key}`, async (payload) => {
        const method = String(payload.method ?? "");
        const fn = implementation[method];
        if (typeof fn !== "function") throw new Error(`worker service has no method ${method}`);
        return await fn.apply(implementation, Array.isArray(payload.args) ? payload.args : []);
      });
      handlers.set(`service-health:${key}`, provider.healthCheck ?? (async () => ({ status: "healthy" })));
      register("service", key, {
        definition: provider.definition,
        providerId: provider.providerId,
        priority: provider.priority
      }, { methodNames: [...methodNames] });
    },
    use() {
      throw new Error("nested plugin use() inside a worker is unsupported; use a separate worker or declarative plugin");
    },
    state: {
      get: (key: string, fallback: unknown) => request("state.get", { key, fallback }),
      set: (key: string, value: unknown) => request("state.set", { key, value }),
      delete: (key: string) => request("state.delete", { key }),
      keys: () => request("state.keys")
    },
    secrets: {
      has: (name: string) => request("secret.has", { name }),
      get: (name: string) => request("secret.get", { name })
    },
    diagnostics: {
      report: (diagnostic: unknown) => request("diagnostic.report", { diagnostic })
    },
    logger: {
      debug: (message: string, details?: unknown) => { void request("logger.log", { level: "debug", message, details }); },
      info: (message: string, details?: unknown) => { void request("logger.log", { level: "info", message, details }); },
      warn: (message: string, details?: unknown) => { void request("logger.log", { level: "warn", message, details }); },
      error: (message: string, details?: unknown) => { void request("logger.log", { level: "error", message, details }); }
    },
    tools: {
      register(contribution: { descriptor: Record<string, unknown>; execute: ToolHandler; probe?: Handler }) {
        const key = String(contribution.descriptor.name);
        handlers.set(`tool.execute:${key}`, async (payload) => {
          const { input, signal, ...callContext } = payload;
          return contribution.execute(input, { ...callContext, signal });
        });
        if (contribution.probe) handlers.set(`tool.probe:${key}`, contribution.probe);
        return register("tool", key, contribution.descriptor, { hasProbe: Boolean(contribution.probe) });
      }
    },
    runTools: {
      register(contribution: { id: string; description: string; create: (context: Record<string, unknown>) => unknown }) {
        const key = String(contribution.id);
        handlers.set(`runTool.create:${key}`, async (payload) => {
          const context = payload as Record<string, unknown>;
          const factorySequence = ++runToolFactorySequence;
          const executionToken = `run-tool:${String(workerData.generationId)}:${key}:${factorySequence}`;
          const tools = await contribution.create(context);
          if (!Array.isArray(tools)) throw new Error(`runTool ${key} must return an array`);
          return tools.flatMap((item, index) => {
            if (!item || typeof item !== "object") return [];
            const tool = item as { descriptor?: Record<string, unknown>; execute?: ToolHandler; probe?: Handler };
            if (!tool.descriptor || typeof tool.descriptor.name !== "string") return [];
            const scopedToken = `${executionToken}:${index}`;
            runToolHandlers.set(`${scopedToken}:${tool.descriptor.name}`, {
              ...(tool.execute ? { execute: tool.execute } : {}),
              ...(tool.probe ? { probe: tool.probe } : {})
            });
            while (runToolHandlers.size > 512) {
              const oldest = runToolHandlers.keys().next().value;
              if (typeof oldest !== "string") break;
              runToolHandlers.delete(oldest);
            }
            return [{ descriptor: tool.descriptor, executionToken: scopedToken, hasProbe: Boolean(tool.probe) }];
          });
        });
        return register("runTool", key, { id: contribution.id, description: contribution.description });
      }
    },
    modes: {
      register(contribution: Record<string, unknown>) {
        return register("mode", String(contribution.id), contribution);
      }
    },
    models: {
      register(contribution: Record<string, unknown> & { probe?: Handler }) {
        const key = String(contribution.id);
        if (contribution.probe) handlers.set(`model.probe:${key}`, contribution.probe);
        return register("model", key, contribution, { hasProbe: Boolean(contribution.probe) });
      }
    },
    executors: {
      register(contribution: Record<string, unknown> & { execute?: Handler; resume?: Handler; probe?: Handler }) {
        const key = String(contribution.id);
        if (contribution.execute) handlers.set(`executor.execute:${key}`, contribution.execute);
        if (contribution.resume) handlers.set(`executor.resume:${key}`, contribution.resume);
        if (contribution.probe) handlers.set(`executor.probe:${key}`, contribution.probe);
        return register("executor", key, contribution, { hasProbe: Boolean(contribution.probe) });
      }
    },
    prompts: {
      register(contribution: Record<string, unknown> & { compose: Handler }) {
        const key = String(contribution.id);
        handlers.set(`prompt.compose:${key}`, contribution.compose);
        return register("prompt", key, contribution);
      }
    },
    routes: {
      register(contribution: Record<string, unknown> & { handler: Handler; probe?: Handler }) {
        const key = String(contribution.id);
        handlers.set(`route.handle:${key}`, contribution.handler);
        if (contribution.probe) handlers.set(`route.probe:${key}`, contribution.probe);
        return register("route", key, contribution, { hasProbe: Boolean(contribution.probe) });
      }
    },
    triggers: {
      register(contribution: Record<string, unknown> & { dryRun: Handler }) {
        const key = String(contribution.id);
        handlers.set(`trigger.dryRun:${key}`, contribution.dryRun);
        return register("trigger", key, contribution);
      }
    },
    workflows: {
      register(contribution: Record<string, unknown> & { run: Handler }) {
        const key = String(contribution.id);
        handlers.set(`workflow.run:${key}`, contribution.run);
        return register("workflow", key, contribution);
      }
    },
    ui: {
      register(contribution: Record<string, unknown>) {
        return register("ui", String(contribution.id), contribution);
      }
    }
  };

  port.on("message", (message: Record<string, unknown>) => {
    if (message.type === "response") {
      const item = pending.get(String(message.id));
      if (!item) return;
      pending.delete(String(message.id));
      if (message.ok) item.resolve(message.value);
      else item.reject(toError(message.error));
      return;
    }
    if (message.type === "abort") {
      controllers.get(String(message.id))?.abort();
      return;
    }
    if (message.type === "invoke") {
      void executeInvocation(message as never)
        .then((value) => port.postMessage({ type: "response", id: message.id, ok: true, value }))
        .catch((error) => port.postMessage({ type: "response", id: message.id, ok: false, error: toError(error) }));
      return;
    }
    if (message.type === "dispose") {
      if (disposed) return;
      disposed = true;
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      void Promise.allSettled(effectDisposers.splice(0).reverse().map((dispose) => dispose()))
        .then(() => {
          port.postMessage({ type: "disposed" });
          process.exit(0);
        });
    }
  });

  void (async () => {
    const entry = String(workerData.entryPath);
    const moduleUrl = `${pathToFileURL(entry).href}?generation=${encodeURIComponent(String(workerData.generationId))}`;
    const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<Record<string, unknown>>;
    const module = await dynamicImport(moduleUrl);
    const activate = module.activate ?? module.default ?? module.hearthPlugin;
    if (typeof activate !== "function") throw new Error("worker plugin entry must export activate, default, or hearthPlugin");
    const cleanup = await activate(context, workerData.config ?? {});
    if (typeof cleanup === "function") effectDisposers.push(cleanup as () => unknown);
    port.postMessage({ type: "ready" });
  })().catch((error) => {
    port.postMessage({ type: "fatal", error: toError(error) });
    process.exitCode = 1;
  });
}

// tsx/esbuild rewrites function bodies with its `keepNames` helper when this
// source is generated. `Function.prototype.toString()` therefore contains
// references to `__name` even though the helper is not part of the function
// itself. Define the helper in the worker's own eval scope so development
// (`tsx src/index.ts`) and bundled production workers execute the same source.
const WORKER_TRANSPILE_PREAMBLE = "const __name = (target) => target;";

export const PLUGIN_WORKER_SOURCE = `${WORKER_TRANSPILE_PREAMBLE}\n(${hearthWorkerRuntimeMain.toString()})();`;
