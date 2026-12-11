import { describe, expect, it, vi } from "vitest";
import {
  createEmptyManifest,
  type HearthPluginManifestV1,
  type JsonObject,
  type ServiceDefinitionV1
} from "@hearth/plugin-api";
import { HearthPluginRuntime, MemoryPluginStateStore, ServiceProviderConflictError } from "./runtime.ts";

function manifest(id: string, overrides: Partial<HearthPluginManifestV1> = {}): HearthPluginManifestV1 {
  return { ...createEmptyManifest(id, id), ...overrides };
}

const toolDefinition: ServiceDefinitionV1 = {
  id: "hearth.tools",
  displayName: "Tools",
  version: "1.0.0",
  methods: [],
  effect: "none",
  defaultTimeoutMs: 1_000,
  cancellation: "abort-signal",
  compatibility: { minApiVersion: "hearth.plugin/v1", deprecatedSince: null },
  kernelOwned: false
};

describe("HearthPluginRuntime", () => {
  it("waits for a required provider and releases effects in LIFO order", async () => {
    const runtime = new HearthPluginRuntime({ activationTimeoutMs: 1_000 });
    const service = { value: "tools-v1" };
    const consumer = manifest("consumer.plugin", {
      services: {
        requires: [{ serviceId: "hearth.tools", versionRange: "^1.0.0", optional: false }],
        optional: [],
        provides: []
      }
    });
    const cleaned: string[] = [];
    const handle = runtime.mount(consumer, (context) => {
      expect(context.inject<typeof service>("hearth.tools")).toBe(service);
      context.effect(() => () => { cleaned.push("first"); }, "first");
      context.effect(() => () => { cleaned.push("second"); }, "second");
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(handle.state).toBe("pending");

    const provider = runtime.mount(manifest("provider.plugin", {
      services: {
        requires: [],
        optional: [],
        provides: [{ definitionId: "hearth.tools", version: "1.0.0", priority: 0 }]
      }
    }), (context) => {
      context.provide({
        definition: toolDefinition,
        providerId: "provider-v1",
        priority: 0,
        implementation: service
      });
    });
    await provider.ready;
    await handle.ready;
    expect(handle.state).toBe("active");
    expect(runtime.resolveService("hearth.tools")).toBe(service);

    await handle.dispose();
    expect(cleaned).toEqual(["second", "first"]);
    await provider.dispose();
    await runtime.dispose();
  });

  it("waits for an asynchronous component body before reporting active", async () => {
    const runtime = new HearthPluginRuntime({ activationTimeoutMs: 1_000 });
    let release!: () => void;
    const bodyGate = new Promise<void>((resolve) => { release = resolve; });
    const handle = runtime.mount(manifest("async.plugin"), async (context) => {
      await bodyGate;
      context.tools.register({
        descriptor: {
          name: "async_ready",
          description: "registered after an asynchronous body",
          parameters: { type: "object" },
          effect: "read",
          idempotency: "supported",
          resources: [],
          approval: "never",
          timeoutMs: 1_000,
          audited: false
        },
        execute: async () => ({ content: "ready" })
      });
    });
    let ready = false;
    void handle.ready.then(() => { ready = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ready).toBe(false);
    expect(handle.state).toBe("loading");
    release();
    await handle.ready;
    expect(handle.state).toBe("active");
    expect(runtime.toolsSnapshot()).toHaveLength(1);
    await handle.dispose();
    expect(handle.state).toBe("disposed");
    await runtime.dispose();
  });

  it("unloads a dependent and activates a replacement provider", async () => {
    const runtime = new HearthPluginRuntime({ activationTimeoutMs: 1_000 });
    const activations: string[] = [];
    const consumer = manifest("consumer.plugin", {
      services: {
        requires: [{ serviceId: "hearth.executors", versionRange: "^1.0.0", optional: false }],
        optional: [],
        provides: []
      }
    });
    const consumerHandle = runtime.mount(consumer, (context) => {
      activations.push((context.inject<{ version: string }>("hearth.executors")).version);
    });
    const providerManifest = (version: string) => manifest(`provider-${version.replaceAll(".", "-")}.plugin`, {
      services: {
        requires: [],
        optional: [],
        provides: [{ definitionId: "hearth.executors", version, priority: 0 }]
      }
    });
    const providerOne = runtime.mount(providerManifest("1.0.0"), (context) => {
      context.provide({
        definition: { ...toolDefinition, id: "hearth.executors" },
        providerId: "provider-one",
        priority: 0,
        implementation: { version: "one" }
      });
    });
    await providerOne.ready;
    await consumerHandle.ready;
    expect(activations).toEqual(["one"]);

    await providerOne.dispose();
    const providerTwo = runtime.mount(providerManifest("1.1.0"), (context) => {
      context.provide({
        definition: { ...toolDefinition, id: "hearth.executors", version: "1.1.0" },
        providerId: "provider-two",
        priority: 0,
        implementation: { version: "two" }
      });
    });
    await providerTwo.ready;
    await consumerHandle.ready;
    expect(activations).toEqual(["one", "two"]);

    await consumerHandle.dispose();
    await providerTwo.dispose();
    await runtime.dispose();
  });

  it("rejects duplicate providers and reports a stable diagnostic", async () => {
    const runtime = new HearthPluginRuntime({ activationTimeoutMs: 100 });
    const provideManifest = (id: string) => manifest(id, {
      services: {
        requires: [],
        optional: [],
        provides: [{ definitionId: "hearth.models", version: "1.0.0", priority: 0 }]
      }
    });
    const first = runtime.mount(provideManifest("model-one.plugin"), (context) => {
      context.provide({ definition: { ...toolDefinition, id: "hearth.models" }, providerId: "one", priority: 0, implementation: {} });
    });
    await first.ready;

    const second = runtime.mount(provideManifest("model-two.plugin"), (context) => {
      context.provide({ definition: { ...toolDefinition, id: "hearth.models" }, providerId: "two", priority: 0, implementation: {} });
    });
    await expect(second.ready).rejects.toBeInstanceOf(ServiceProviderConflictError);
    expect(runtime.diagnostics("model-two.plugin")).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "SERVICE_PROVIDER_CONFLICT", severity: "error" })
    ]));
    await first.dispose();
    await runtime.dispose();
  });

  it("isolates plugin state namespaces and enforces declared secret references", async () => {
    const state = new MemoryPluginStateStore();
    const secretGet = vi.fn(async () => "secret-value");
    const runtime = new HearthPluginRuntime({
      stateStore: state,
      secretStore: { has: async () => true, get: secretGet }
    });
    const pluginManifest = manifest("stateful.plugin", {
      stateNamespace: "stateful.plugin",
      permissions: { ...createEmptyManifest("ignored").permissions, secrets: ["API_TOKEN"] }
    });
    const handle = runtime.mount(pluginManifest, async (context) => {
      await context.state.set("counter", 1);
      expect(await context.state.get("counter", 0)).toBe(1);
      expect(await context.secrets.get("API_TOKEN")).toBe("secret-value");
      expect(await context.secrets.get("UNDECLARED")).toBeNull();
    });
    await handle.ready;
    expect(secretGet).toHaveBeenCalledTimes(1);
    expect(await state.keys()).toEqual(expect.arrayContaining(["stateful.plugin:counter"]));
    await handle.dispose();
    await runtime.dispose();
  });

  it("supports event dispatch modes and removes listeners with the plugin", async () => {
    const runtime = new HearthPluginRuntime();
    const calls: string[] = [];
    const handle = runtime.mount(manifest("events.plugin"), (context) => {
      context.on("custom/event", (...args) => calls.push(`emit:${String(args[0])}`));
      context.on("custom/serial", () => 42);
      context.on("custom/waterfall", (...args: unknown[]) => {
        const next = args.at(-1) as () => string;
        return `wrapped:${next()}`;
      });
      context.on("custom/parallel", async (...args) => { calls.push(`parallel:${String(args[0])}`); });
      context.on("custom/bail", () => undefined);
      context.on("custom/bail", () => "stopped");
    });
    await handle.ready;
    const root = runtime.root as any;
    root.emit("custom/event", "a");
    expect(await root.serial("custom/serial")).toBe(42);
    expect(root.waterfall("custom/waterfall", () => "value")).toBe("wrapped:value");
    expect(root.bail("custom/bail")).toBe("stopped");
    await root.parallel("custom/parallel", "p");
    expect(calls).toEqual(["emit:a", "parallel:p"]);
    await handle.dispose();
    root.emit("custom/event", "b");
    expect(calls).toEqual(["emit:a", "parallel:p"]);
    await runtime.dispose();
  });

  it("rejects invalid manifests before execution", () => {
    const runtime = new HearthPluginRuntime();
    const execute = vi.fn();
    expect(() => runtime.mount(manifest("bad.plugin", { pluginType: "host" }), execute)).toThrow(/HOST_PLUGIN_PERMISSION_REQUIRED/);
    expect(execute).not.toHaveBeenCalled();
    void runtime.dispose();
  });

  it("removes every contributed capability when its fiber unloads", async () => {
    const runtime = new HearthPluginRuntime({ activationTimeoutMs: 1_000 });
    const contributionManifest = manifest("managed.contributions");
    const handle = runtime.mount(contributionManifest, (context) => {
      context.tools.register({
        descriptor: {
          name: "managed_tool",
          description: "managed",
          parameters: { type: "object" },
          effect: "read",
          idempotency: "supported",
          resources: [],
          approval: "never",
          timeoutMs: 1_000,
          audited: false
        },
        execute: async () => ({ content: "ok" })
      });
      context.prompts.register({
        id: "managed.prompt",
        title: "Managed prompt",
        priority: 0,
        scope: "global",
        characterBudget: 100,
        dependsOn: [],
        compose: () => "prompt"
      });
    });
    await handle.ready;
    expect(runtime.toolsSnapshot()).toHaveLength(1);
    expect(runtime.promptsSnapshot()).toHaveLength(1);
    await handle.dispose();
    expect(runtime.toolsSnapshot()).toEqual([]);
    expect(runtime.promptsSnapshot()).toEqual([]);
    await runtime.dispose();
  });

  it("answers cached capability queries under the p95 latency budget at 200 plugins and 500 tools", async () => {
    const runtime = new HearthPluginRuntime({ activationTimeoutMs: 1_000 });
    const handles = [];
    for (let pluginIndex = 0; pluginIndex < 200; pluginIndex += 1) {
      const pluginId = `perf.runtime.${pluginIndex}`;
      const handle = runtime.mount(manifest(pluginId), (context) => {
        const count = pluginIndex < 100 ? 3 : 2;
        for (let toolIndex = 0; toolIndex < count; toolIndex += 1) {
          context.tools.register({
            descriptor: {
              name: `perf_tool_${pluginIndex}_${toolIndex}`,
              description: "performance fixture",
              parameters: { type: "object", properties: {}, additionalProperties: false },
              effect: "read",
              idempotency: "supported",
              resources: [],
              approval: "never",
              timeoutMs: 1_000,
              audited: false
            },
            execute: async () => ({ content: "ok" })
          });
        }
      });
      handles.push(handle);
    }
    await Promise.all(handles.map((handle) => handle.ready));
    expect(runtime.toolEntriesSnapshot()).toHaveLength(500);

    const samples: number[] = [];
    for (let index = 0; index < 100; index += 1) {
      const started = performance.now();
      expect(runtime.toolEntriesSnapshot()).toHaveLength(500);
      samples.push(performance.now() - started);
    }
    samples.sort((left, right) => left - right);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    expect(p95).toBeLessThanOrEqual(25);

    await Promise.all(handles.map((handle) => handle.dispose()));
    await runtime.dispose();
  });

  it("keeps JSON-only state values", async () => {
    const store = new MemoryPluginStateStore();
    await store.set("json", { nested: [1, true, null] });
    await expect(store.set("function", (() => undefined) as never)).rejects.toThrow(/JSON/);
    const config: JsonObject = { value: 1 };
    expect(config.value).toBe(1);
  });
});
