import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";
import type {
  ContributionProbeContextV1,
  ExecutorContributionV1,
  ExecutorRunContextV1,
  HearthDisposable,
  HearthPluginContext,
  JsonObject,
  PluginDiagnosticV1,
  PluginLoggerV1,
  RuntimePluginComponentV1,
  ServiceDefinitionV1,
  ToolCallContextV1,
  ToolResultV1
} from "@hearth/plugin-api";
import { PLUGIN_WORKER_SOURCE } from "./plugin-worker-sandbox.ts";

type WorkerRegistrationKind = "service" | "tool" | "runTool" | "mode" | "model" | "executor" | "prompt" | "route" | "trigger" | "workflow" | "ui";

interface WorkerRegistration {
  type: "registered";
  kind: WorkerRegistrationKind;
  key: string;
  descriptor: Record<string, unknown>;
  hasProbe?: boolean;
  methodNames?: string[];
}

interface WorkerRuntimeToolDescriptor {
  descriptor: Record<string, unknown>;
  executionToken: string;
  hasProbe?: boolean;
}

interface WorkerInbound {
  type: "registered" | "ready" | "fatal" | "disposed" | "response";
  id?: string;
  ok?: boolean;
  value?: unknown;
  error?: { message: string; stack?: string | null };
  kind?: WorkerRegistrationKind;
  key?: string;
  descriptor?: Record<string, unknown>;
  hasProbe?: boolean;
  methodNames?: string[];
  parentId?: string;
}

interface PendingCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
  signal: AbortSignal | undefined;
  abort(): void;
  timer: ReturnType<typeof setTimeout>;
}

export interface WorkerPluginBridgeOptions {
  pluginId: string;
  generationId: string;
  entryPath: string;
  config: JsonObject;
  activationTimeoutMs: number;
  logger: PluginLoggerV1;
  context: HearthPluginContext;
}

function serializeError(error: unknown): { message: string; stack?: string | null } {
  return error instanceof Error
    ? { message: error.message, stack: error.stack ?? null }
    : { message: String(error), stack: null };
}

function deserializeError(error: { message: string; stack?: string | null } | undefined): Error {
  const value = new Error(error?.message ?? "插件 worker 调用失败");
  if (error?.stack) value.stack = error.stack;
  return value;
}

function contextValue<T extends { signal: AbortSignal }>(context: T): Omit<T, "signal"> {
  const { signal: _signal, ...value } = context;
  return value;
}

function executorPayload(context: ExecutorRunContextV1): Record<string, unknown> {
  const { signal: _signal, callTool: _callTool, onProgress: _onProgress, ...value } = context;
  return { value, hasSignal: true, callToolToken: null, progressToken: null };
}

class WorkerPluginBridge {
  private readonly worker: Worker;
  private readonly pending = new Map<string, PendingCall>();
  private readonly callbacks = new Map<string, (value: unknown) => unknown>();
  private readonly registrations: WorkerRegistration[] = [];
  private readonly contributionDisposers: HearthDisposable[] = [];
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private readonly ready: Promise<void>;
  private disposed = false;
  private fatal: Error | null = null;

  constructor(private readonly options: WorkerPluginBridgeOptions) {
    this.worker = new Worker(PLUGIN_WORKER_SOURCE, {
      eval: true,
      workerData: {
        pluginId: options.pluginId,
        generationId: options.generationId,
        entryPath: options.entryPath,
        config: options.config
      },
      resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64 },
      stdout: false,
      stderr: false
    });
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    const timeout = setTimeout(() => {
      this.rejectReady?.(new Error(`worker 插件 ${options.pluginId} 在 ${options.activationTimeoutMs}ms 内未完成激活`));
    }, Math.max(1, options.activationTimeoutMs));
    void this.ready.finally(() => clearTimeout(timeout)).catch(() => undefined);
    this.worker.on("message", (message: WorkerInbound) => this.onMessage(message));
    this.worker.on("error", (error) => this.onFatal(error));
    this.worker.on("exit", (code) => {
      if (!this.disposed) this.onFatal(new Error(`worker 插件 ${options.pluginId} 异常退出，exit code ${code}`));
    });
  }

  async start(): Promise<void> {
    await this.ready;
  }

  async register(context: HearthPluginContext): Promise<void> {
    for (const registration of this.registrations) {
      switch (registration.kind) {
        case "service": this.registerService(context, registration); break;
        case "tool": this.registerTool(context, registration); break;
        case "runTool": this.registerRunTool(context, registration); break;
        case "mode": this.track(context.modes.register(registration.descriptor as never)); break;
        case "model": this.registerModel(context, registration); break;
        case "executor": this.registerExecutor(context, registration); break;
        case "prompt": this.registerPrompt(context, registration); break;
        case "route": this.registerRoute(context, registration); break;
        case "trigger": this.registerTrigger(context, registration); break;
        case "workflow": this.registerWorkflow(context, registration); break;
        case "ui": this.track(context.ui.register(registration.descriptor as never)); break;
      }
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.signal?.removeEventListener("abort", call.abort);
      call.reject(new Error(`worker 插件 ${this.options.pluginId} 已卸载`));
    }
    this.pending.clear();
    for (const dispose of this.contributionDisposers.splice(0).reverse()) {
      await Promise.resolve(dispose()).catch((error) => this.options.logger.warn("worker contribution cleanup failed", serializeError(error)));
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        void this.worker.terminate();
        resolve();
      }, 2_000);
      const listener = (message: WorkerInbound) => {
        if (message.type !== "disposed") return;
        clearTimeout(timer);
        this.worker.off("message", listener);
        resolve();
      };
      this.worker.on("message", listener);
      this.worker.postMessage({ type: "dispose" });
    });
    await this.worker.terminate().catch(() => undefined);
  }

  private track(disposable: HearthDisposable): void {
    if (this.fatal) {
      void disposable();
      throw this.fatal;
    }
    this.contributionDisposers.push(disposable);
  }

  private invoke(kind: string, key: string, payload: Record<string, unknown>, signal: AbortSignal | undefined, timeoutMs = 120_000): Promise<unknown> {
    if (this.fatal) return Promise.reject(this.fatal);
    if (this.disposed) return Promise.reject(new Error(`worker 插件 ${this.options.pluginId} 已卸载`));
    if (signal?.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("worker 调用已取消"));
    const id = `worker-call-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.worker.postMessage({ type: "abort", id });
        this.finish(id, signal?.reason instanceof Error ? signal.reason : new Error("worker 调用已取消"));
      };
      const timer = setTimeout(() => {
        this.worker.postMessage({ type: "abort", id });
        this.finish(id, new Error(`worker 调用超时：${kind}:${key}`));
      }, Math.max(1, timeoutMs));
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, { resolve, reject, signal, abort, timer });
      this.worker.postMessage({ type: "invoke", id, kind, key, payload });
    });
  }

  private onMessage(message: WorkerInbound): void {
    if (message.type === "registered") {
      this.registrations.push(message as WorkerRegistration);
      return;
    }
    if (message.type === "ready") {
      this.resolveReady?.();
      this.resolveReady = null;
      this.rejectReady = null;
      return;
    }
    if (message.type === "fatal") {
      this.onFatal(deserializeError(message.error));
      return;
    }
    if (message.type === "response" && message.id) {
      if (message.ok) this.finish(message.id, undefined, message.value);
      else this.finish(message.id, deserializeError(message.error));
      return;
    }
    const request = message as unknown as { type: "host-request"; id: string; method: string; payload?: Record<string, unknown>; parentId?: string };
    if (request.type !== "host-request") return;
    const parentSignal = request.parentId ? this.pending.get(request.parentId)?.signal : undefined;
    void this.handleHostRequest(request.method, request.payload ?? {}, parentSignal)
      .then((value) => this.worker.postMessage({ type: "response", id: request.id, ok: true, value }))
      .catch((error) => this.worker.postMessage({ type: "response", id: request.id, ok: false, error: serializeError(error) }));
  }

  private onFatal(error: Error): void {
    if (this.fatal || this.disposed) return;
    this.fatal = error;
    this.rejectReady?.(error);
    this.rejectReady = null;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.signal?.removeEventListener("abort", call.abort);
      call.reject(error);
    }
    this.pending.clear();
    for (const dispose of this.contributionDisposers.splice(0).reverse()) void dispose();
    this.options.context.diagnostics.report({
      code: "WORKER_CRASHED",
      severity: "error",
      stage: "worker",
      message: error.message,
      details: { pluginId: this.options.pluginId, generationId: this.options.generationId },
      repairAction: null,
      nextStep: "检查 worker 日志与插件操作记录；修复后用新的 clientRequestId 重新应用 generation"
    });
  }

  private finish(id: string, error?: Error, value?: unknown): void {
    const call = this.pending.get(id);
    if (!call) return;
    this.pending.delete(id);
    clearTimeout(call.timer);
    call.signal?.removeEventListener("abort", call.abort);
    if (error) call.reject(error);
    else call.resolve(value);
  }

  private async handleHostRequest(method: string, payload: Record<string, unknown>, parentSignal?: AbortSignal): Promise<unknown> {
    switch (method) {
      case "state.get": return this.options.context.state.get(String(payload.key), payload.fallback as never);
      case "state.set": return this.options.context.state.set(String(payload.key), payload.value as never);
      case "state.delete": return this.options.context.state.delete(String(payload.key));
      case "state.keys": return this.options.context.state.keys();
      case "secret.has": return this.options.context.secrets.has(String(payload.name));
      case "secret.get": return this.options.context.secrets.get(String(payload.name));
      case "diagnostic.report":
        this.options.context.diagnostics.report(payload.diagnostic as Omit<PluginDiagnosticV1, "pluginId" | "generationId">);
        return null;
      case "logger.log": {
        const level = payload.level === "debug" || payload.level === "warn" || payload.level === "error" ? payload.level : "info";
        this.options.logger[level](String(payload.message), payload.details as JsonObject | undefined);
        return null;
      }
      case "service.invoke": {
        const serviceId = String(payload.serviceId);
        const methodName = String(payload.method);
        const service = this.options.context.inject<Record<string, unknown>>(serviceId);
        const methodValue = service[methodName];
        if (typeof methodValue !== "function") throw new Error(`service ${serviceId} has no method ${methodName}`);
        if (serviceId === "hearth.tasks") {
          const taskMethods = new Set(["listProjects", "listExecutors", "create", "list", "get", "followUp", "cancel"]);
          if (!taskMethods.has(methodName)) throw new Error(`hearth.tasks has no method ${methodName}`);
          const supplied = Array.isArray(payload.args) ? payload.args : [];
          const input = supplied.length > 0 ? supplied[0] : undefined;
          return await (methodValue as (input: unknown, context: { caller: { pluginId: string; generationId: string }; signal?: AbortSignal }) => Promise<unknown>).call(service, input, {
            caller: {
              pluginId: this.options.pluginId,
              generationId: this.options.generationId
            },
            ...(parentSignal ? { signal: parentSignal } : {})
          });
        }
        return await methodValue.apply(service, Array.isArray(payload.args) ? payload.args : []);
      }
      case "callback.call": {
        const callback = this.callbacks.get(String(payload.token));
        if (!callback) throw new Error("worker callback expired");
        return await callback(payload.payload);
      }
      default: throw new Error(`unsupported worker host request: ${method}`);
    }
  }

  private registerTool(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as never;
    const tool = descriptor as { name: string; timeoutMs?: number };
    this.track(context.tools.register({
      descriptor,
      execute: async (input, callContext: ToolCallContextV1) => await this.invoke(
        "tool.execute", registration.key,
        { value: { ...contextValue(callContext), input }, hasSignal: true },
        callContext.signal, tool.timeoutMs ?? 120_000
      ) as ToolResultV1,
      ...(registration.hasProbe ? {
        probe: async (probeContext: ContributionProbeContextV1) => await this.invoke(
          "tool.probe", registration.key,
          { value: contextValue(probeContext), hasSignal: true },
          probeContext.signal
        ) as never
      } : {})
    }));
  }

  private registerRunTool(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as { id: string; description: string };
    this.track(context.runTools.register({
      id: registration.key,
      description: descriptor.description,
      create: async (factoryContext) => {
        const created = await this.invoke(
          "runTool.create",
          registration.key,
          { value: contextValue(factoryContext), hasSignal: true },
          factoryContext.signal
        );
        if (!Array.isArray(created)) throw new Error(`runTool ${registration.key} 未返回工具数组`);
        return (created as WorkerRuntimeToolDescriptor[]).map((item) => {
          const descriptor = item.descriptor as { name: string; timeoutMs?: number };
          if (typeof descriptor?.name !== "string" || !descriptor.name) {
            throw new Error(`runTool ${registration.key} 返回了无效工具描述`);
          }
          return {
            descriptor: item.descriptor as never,
            execute: async (input, callContext: ToolCallContextV1) => await this.invoke(
              "runTool.execute",
              registration.key,
              {
                value: {
                  executionToken: item.executionToken,
                  toolName: descriptor.name,
                  input,
                  context: contextValue(callContext)
                },
                hasSignal: true
              },
              callContext.signal,
              descriptor.timeoutMs ?? 120_000
            ) as ToolResultV1,
            ...(item.hasProbe ? {
              probe: async (probeContext: ContributionProbeContextV1) => await this.invoke(
                "runTool.probe",
                registration.key,
                {
                  value: {
                    executionToken: item.executionToken,
                    toolName: descriptor.name,
                    context: contextValue(probeContext)
                  },
                  hasSignal: true
                },
                probeContext.signal
              ) as never
            } : {})
          };
        });
      }
    }));
  }

  private registerModel(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as { id: string; provider: string; model: string; protocols: string[]; capabilities: string[] };
    this.track(context.models.register({
      ...descriptor,
      ...(registration.hasProbe ? {
        probe: async (probeContext: ContributionProbeContextV1) => await this.invoke(
          "model.probe", registration.key,
          { value: contextValue(probeContext), hasSignal: true },
          probeContext.signal
        ) as never
      } : {})
    }));
  }

  private registerExecutor(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as Partial<ExecutorContributionV1>;
    const run = async (kind: "executor.execute" | "executor.resume", runContext: ExecutorRunContextV1) => {
      const callToolToken = this.addCallback(async (value) => await runContext.callTool(value as never));
      const progressToken = this.addCallback((value) => runContext.onProgress(value as never));
      try {
        const payload = executorPayload(runContext);
        payload.callToolToken = callToolToken;
        payload.progressToken = progressToken;
        return await this.invoke(kind, registration.key, payload, runContext.signal) as never;
      } finally {
        this.callbacks.delete(callToolToken);
        this.callbacks.delete(progressToken);
      }
    };
    this.track(context.executors.register({
      id: registration.key,
      displayName: descriptor.displayName ?? registration.key,
      description: descriptor.description ?? "worker executor",
      supportsResume: descriptor.supportsResume ?? false,
      capabilities: descriptor.capabilities ?? [],
      ...(descriptor.protocols ? { protocols: descriptor.protocols } : {}),
      health: descriptor.health ?? null,
      execute: (runContext) => run("executor.execute", runContext),
      ...(descriptor.supportsResume ? { resume: (runContext) => run("executor.resume", runContext) } : {}),
      ...(registration.hasProbe ? {
        probe: async (probeContext) => await this.invoke(
          "executor.probe", registration.key,
          { value: contextValue(probeContext), hasSignal: true },
          probeContext.signal
        ) as never
      } : {})
    }));
  }

  private registerPrompt(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as { id: string; title: string; priority: number; scope: "global" | "chat" | "task" | "plan" | "goal"; characterBudget: number; dependsOn: string[] };
    this.track(context.prompts.register({
      ...descriptor,
      compose: async (input) => await this.invoke("prompt.compose", registration.key, { value: input }, undefined) as string
    }));
  }

  private registerRoute(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as { id: string; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; permissions: string[] };
    this.track(context.routes.register({
      ...descriptor,
      handler: async (request) => await this.invoke(
        "route.handle", registration.key,
        { value: contextValue(request), hasSignal: true },
        request.signal
      ) as never,
      ...(registration.hasProbe ? {
        probe: async (probeContext) => await this.invoke(
          "route.probe", registration.key,
          { value: contextValue(probeContext), hasSignal: true },
          probeContext.signal
        ) as never
      } : {})
    }));
  }

  private registerTrigger(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as { id: string; kind: "cron" | "event" | "webhook" | "file-change" | "manual"; displayName: string; configSchema: never };
    this.track(context.triggers.register({
      ...descriptor,
      dryRun: async (config) => await this.invoke("trigger.dryRun", registration.key, { value: config }, undefined) as never
    }));
  }

  private registerWorkflow(context: HearthPluginContext, registration: WorkerRegistration): void {
    const descriptor = registration.descriptor as { id: string; displayName: string; steps: never[]; inputSchema: never; outputSchema: never };
    this.track(context.workflows.register({
      ...descriptor,
      run: async (input, runContext) => await this.invoke(
        "workflow.run", registration.key,
        { value: { input, ...contextValue(runContext) }, hasSignal: true },
        runContext.signal
      ) as JsonObject
    }));
  }

  private registerService(context: HearthPluginContext, registration: WorkerRegistration): void {
    const definition = registration.descriptor.definition as ServiceDefinitionV1;
    const implementation = new Proxy({}, {
      get: (_target, property) => {
        if (property === "then") return undefined;
        return async (...args: unknown[]) => await this.invoke("service.invoke", registration.key, { value: { method: String(property), args } }, undefined);
      }
    }) as Record<string, unknown>;
    this.track(context.effect(() => {
      context.provide<Record<string, unknown>>({
        definition,
        providerId: registration.key,
        priority: Number(registration.descriptor.priority ?? 0),
        implementation,
        healthCheck: async () => await this.invoke("service-health", registration.key, {}, undefined) as never
      });
    }, `worker-service:${registration.key}`));
  }

  private addCallback(callback: (value: unknown) => unknown): string {
    const token = `callback:${randomUUID()}`;
    this.callbacks.set(token, callback);
    return token;
  }
}

export function createWorkerPluginComponent(input: Omit<WorkerPluginBridgeOptions, "context">): RuntimePluginComponentV1 {
  return async (context): Promise<HearthDisposable> => {
    const bridge = new WorkerPluginBridge({ ...input, context });
    try {
      await bridge.start();
      await bridge.register(context);
    } catch (error) {
      await bridge.dispose();
      throw error;
    }
    return () => bridge.dispose();
  };
}
