import { describe, expect, it, vi } from "vitest";
import { HearthPluginRuntime } from "@hearth/plugin-runtime";
import type { PluginCapabilityView, PluginHost } from "./plugin-host.ts";
import type { PluginTaskInvocationContext, PluginTaskService } from "./plugin-task-service.ts";
import {
  DOMAIN_SERVICE_IDS,
  createDomainServicesComponent,
  createKernelServicesComponent,
  domainServicesManifest,
  kernelServicesManifest
} from "./plugin-kernel-services.ts";

function capability(generationId: string): PluginCapabilityView {
  return {
    generationId,
    tools: [],
    toolEntries: [],
    models: [],
    modelEntries: [],
    executors: [{ id: generationId === "gen_old" ? "old-executor" : "new-executor" }],
    executorEntries: [],
    prompts: [],
    routes: [],
    routeEntries: [],
    triggers: [],
    triggerEntries: [],
    workflows: [],
    workflowEntries: [],
    ui: [],
    uiEntries: [],
    providers: []
  } as unknown as PluginCapabilityView;
}

describe("kernel service generation pinning", () => {
  it("serves the generation that activated the facade after the active pointer moves", async () => {
    const runtime = new HearthPluginRuntime();
    const capabilitiesFor = vi.fn((generationId?: string | null) => capability(generationId ?? "gen_new"));
    const host = { capabilitiesFor } as unknown as PluginHost;
    const handle = runtime.mount(
      kernelServicesManifest(),
      createKernelServicesComponent({ host, runtime, sources: {} }),
      {},
      { generationId: "gen_old" }
    );
    try {
      await handle.ready;
      const service = runtime.resolveService<{ list(): Promise<unknown[]> }>("hearth.executors");
      await expect(service.list()).resolves.toEqual([{ id: "old-executor" }]);
      expect(capabilitiesFor).toHaveBeenCalledWith("gen_old");
      expect(capabilitiesFor.mock.calls.every(([generationId]) => generationId === "gen_old")).toBe(true);
    } finally {
      await handle.dispose();
      await runtime.dispose();
    }
  });

  it("forwards task list and detail calls with the host-bound caller context", async () => {
    const runtime = new HearthPluginRuntime();
    const host = { capabilitiesFor: () => capability("gen_tasks") } as unknown as PluginHost;
    const list = vi.fn(async () => []);
    const get = vi.fn(async () => ({ id: "task-1" }));
    const tasks = {
      list,
      get,
      listProjects: vi.fn(),
      listExecutors: vi.fn(),
      create: vi.fn(),
      followUp: vi.fn(),
      cancel: vi.fn()
    } as unknown as PluginTaskService;
    const handle = runtime.mount(
      kernelServicesManifest(),
      createKernelServicesComponent({ host, runtime, sources: { tasks: () => tasks } })
    );
    try {
      await handle.ready;
      const service = runtime.resolveService<{
        list(input: unknown, context: PluginTaskInvocationContext): Promise<unknown>;
        get(input: unknown, context: PluginTaskInvocationContext): Promise<unknown>;
      }>("hearth.tasks");
      const context = { caller: { pluginId: "test.maintainer", generationId: "gen_tasks" } };
      await service.list({ limit: 20 }, context);
      await service.get({ taskId: "task-1" }, context);
      expect(list).toHaveBeenCalledWith({ limit: 20 }, context);
      expect(get).toHaveBeenCalledWith({ taskId: "task-1" }, context);
    } finally {
      await handle.dispose();
      await runtime.dispose();
    }
  });

  it("keeps domain capabilities out of the kernel service bus", async () => {
    const runtime = new HearthPluginRuntime();
    const host = { capabilitiesFor: () => capability("gen_kernel") } as unknown as PluginHost;
    const kernelManifest = kernelServicesManifest();
    expect(kernelManifest.services.provides.map((item) => item.definitionId)).not.toEqual(
      expect.arrayContaining([...DOMAIN_SERVICE_IDS])
    );
    const kernel = runtime.mount(kernelManifest, createKernelServicesComponent({ host, runtime, sources: {} }));
    try {
      await kernel.ready;
      expect(() => runtime.resolveService("hearth.memory")).toThrow(/服务不可用/);
    } finally {
      await kernel.dispose();
    }

    const domainManifest = domainServicesManifest();
    const domain = runtime.mount(domainManifest, createDomainServicesComponent({ host, runtime, sources: {} }));
    try {
      await domain.ready;
      const provided = runtime.serviceProviders().map((provider) => provider.definitionId);
      expect(provided).toEqual(expect.arrayContaining([...DOMAIN_SERVICE_IDS]));
      const definition = runtime.serviceDefinitions().find((item) => item.id === "hearth.memory");
      expect(definition?.kernelOwned).toBe(false);
    } finally {
      await domain.dispose();
      await runtime.dispose();
    }
  });
});