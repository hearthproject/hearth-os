import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest, type PluginChangePlanV1 } from "@hearth/plugin-api";
import { PluginHost } from "./plugin-host.ts";
import { dispatchPluginRoute } from "./plugin-routes.ts";

const roots: Array<{ root: string; store: HearthStore; host?: PluginHost }> = [];

afterEach(async () => {
  for (const item of roots.splice(0).reverse()) {
    await item.host?.close();
    item.store.close();
    rmSync(item.root, { recursive: true, force: true });
  }
});

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("plugin extension route dispatch", () => {
  it("uses the active generation and keeps retained pinned routes callable through enable, disable and remove", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-routes-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const host = new PluginHost({ store, dataDir: root, mode: "plugin", hearthVersion: "0.9.1" });
    roots.push({ root, store, host });
    await host.initialize();

    const source = `export function activate(context) {\n  context.routes.register({\n    id: "echo",\n    method: "GET",\n    path: "/echo",\n    permissions: [],\n    async handler(request) {\n      return { status: 201, headers: { "x-echo": "yes" }, body: { query: request.query.value, generation: context.generationId } };\n    }\n  });\n}\n`;
    const manifest = createEmptyManifest("test.route-worker", "Route Worker");
    manifest.platform.nodeRange = ">=22.23.2";
    manifest.pluginType = "worker";
    manifest.entry = "index.js";
    manifest.riskLevel = "high";
    manifest.contributions.routes = [{ id: "echo", method: "GET", path: "/echo", permissions: [] }];
    const plan: PluginChangePlanV1 = {
      schemaVersion: 1,
      planId: "route-worker-plan",
      originalGoal: "Expose a worker extension route",
      baseGenerationId: host.generationId ?? "",
      targetProfile: host.currentRequest.profile.name,
      manifest,
      patches: [],
      workflow: null,
      trigger: null,
      ui: [],
      codeFiles: [{ path: "index.js", content: source, sha256: sha256(source) }],
      dependencies: [],
      permissions: structuredClone(manifest.permissions),
      secretReferences: [],
      verification: ["call extension route"],
      expectedSideEffects: ["new local plugin package"],
      rollbackPoint: { generationId: host.generationId ?? "", packageSnapshot: null, lockfileSnapshot: null },
      riskLevel: "high",
      requiresApproval: true,
      approvalReasons: ["CODE_GENERATION", "BUILD_SCRIPT"],
      createdAt: "2026-12-11T00:00:00.000Z"
    };
    const validation = host.validatePlan(plan);
    expect(validation.ok).toBe(true);
    await host.savePlan(plan);
    const applied = await host.applyPlan(plan, {
      clientRequestId: "route-worker-apply",
      expectedGenerationId: host.generationId ?? "",
      approvedBuilds: validation.pendingBuilds,
      actor: { kind: "user", id: "test" }
    });
    expect(applied.operation.application).toBe("applied");
    const routeGenerationId = host.generationId!;
    const release = host.retainGeneration(routeGenerationId);
    try {
      const active = await dispatchPluginRoute(host, {
        pluginId: "test.route-worker",
        method: "GET",
        path: "/echo",
        query: { value: "active" }
      });
      expect(active).toMatchObject({ status: 201, headers: { "x-echo": "yes" }, body: { query: "active", generation: routeGenerationId } });

      const disabled = await host.disable("test.route-worker", {
        clientRequestId: "route-worker-disable",
        expectedGenerationId: routeGenerationId
      });
      expect(disabled.operation.application).toBe("applied");
      expect(await dispatchPluginRoute(host, { pluginId: "test.route-worker", method: "GET", path: "/echo" })).toBeNull();
      expect(await dispatchPluginRoute(host, {
        pluginId: "test.route-worker",
        method: "GET",
        path: "/echo",
        query: { value: "pinned" },
        generationId: routeGenerationId
      })).toMatchObject({ status: 201, body: { query: "pinned", generation: routeGenerationId } });

      const enabled = await host.enable("test.route-worker", {
        clientRequestId: "route-worker-enable",
        expectedGenerationId: host.generationId!
      });
      expect(enabled.operation.application).toBe("applied");
      expect(await dispatchPluginRoute(host, { pluginId: "test.route-worker", method: "GET", path: "/echo" })).toMatchObject({ status: 201 });

      const removed = await host.remove("test.route-worker", {
        clientRequestId: "route-worker-remove",
        expectedGenerationId: host.generationId!
      });
      expect(removed.operation.application).toBe("applied");
      expect(await dispatchPluginRoute(host, { pluginId: "test.route-worker", method: "GET", path: "/echo" })).toBeNull();
    } finally {
      release();
    }
  }, 30_000);
});

describe("worker plugin lifecycle", () => {
  it("executes worker tool contributions through the host RPC bridge", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-worker-tool-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const host = new PluginHost({ store, dataDir: root, mode: "plugin", hearthVersion: "0.9.1" });
    roots.push({ root, store, host });
    await host.initialize();

    const descriptor = {
      name: "worker_echo",
      description: "Echo a value from an isolated worker",
      parameters: { type: "object", additionalProperties: false, properties: { value: { type: "string" } }, required: ["value"] },
      effect: "read" as const,
      idempotency: "supported" as const,
      resources: [],
      approval: "never" as const,
      timeoutMs: 5_000,
      audited: true
    };
    const source = `export function activate(context) {
  context.tools.register({
    descriptor: ${JSON.stringify(descriptor)},
    async execute(input, callContext) {
      return { content: input.value + "@" + callContext.generationId, metadata: { worker: true } };
    }
  });
}
`;
    const manifest = createEmptyManifest("test.worker-tool", "Worker Tool");
    manifest.platform.nodeRange = ">=22.23.2";
    manifest.pluginType = "worker";
    manifest.entry = "index.js";
    manifest.riskLevel = "high";
    manifest.contributions.tools = [descriptor];
    const plan: PluginChangePlanV1 = {
      schemaVersion: 1,
      planId: "worker-tool-plan",
      originalGoal: "Expose an isolated worker tool",
      baseGenerationId: host.generationId ?? "",
      targetProfile: host.currentRequest.profile.name,
      manifest,
      patches: [],
      workflow: null,
      trigger: null,
      ui: [],
      codeFiles: [{ path: "index.js", content: source, sha256: sha256(source) }],
      dependencies: [],
      permissions: structuredClone(manifest.permissions),
      secretReferences: [],
      verification: ["call worker tool"],
      expectedSideEffects: ["new local plugin package"],
      rollbackPoint: { generationId: host.generationId ?? "", packageSnapshot: null, lockfileSnapshot: null },
      riskLevel: "high",
      requiresApproval: true,
      approvalReasons: ["CODE_GENERATION"],
      createdAt: "2026-12-11T00:00:00.000Z"
    };
    const validation = host.validatePlan(plan);
    expect(validation.ok).toBe(true);
    await host.savePlan(plan);
    await host.applyPlan(plan, {
      clientRequestId: "worker-tool-apply",
      expectedGenerationId: host.generationId ?? "",
      approvedBuilds: validation.pendingBuilds,
      actor: { kind: "user", id: "test" }
    });
    const generationId = host.generationId!;
    const contribution = host.capabilitiesFor(generationId).toolEntries.find(({ pluginId }) => pluginId === "test.worker-tool")?.contribution;
    expect(contribution).toBeTruthy();
    const result = await contribution!.execute(
      { value: "hello" },
      { generationId, signal: new AbortController().signal } as never
    );
    expect(result).toEqual({ content: `hello@${generationId}`, metadata: { worker: true } });
  }, 30_000);

  it("revokes crashed worker contributions without terminating the host generation", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-worker-crash-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const host = new PluginHost({ store, dataDir: root, mode: "plugin", hearthVersion: "0.9.1" });
    roots.push({ root, store, host });
    await host.initialize();

    const source = `export function activate(context) {
  context.routes.register({
    id: "crash",
    method: "GET",
    path: "/crash",
    permissions: [],
    async handler() { process.exit(17); }
  });
}
`;
    const manifest = createEmptyManifest("test.worker-crash", "Worker Crash");
    manifest.platform.nodeRange = ">=22.23.2";
    manifest.pluginType = "worker";
    manifest.entry = "index.js";
    manifest.riskLevel = "high";
    manifest.contributions.routes = [{ id: "crash", method: "GET", path: "/crash", permissions: [] }];
    const plan: PluginChangePlanV1 = {
      schemaVersion: 1,
      planId: "worker-crash-plan",
      originalGoal: "Verify worker crash isolation",
      baseGenerationId: host.generationId ?? "",
      targetProfile: host.currentRequest.profile.name,
      manifest,
      patches: [],
      workflow: null,
      trigger: null,
      ui: [],
      codeFiles: [{ path: "index.js", content: source, sha256: sha256(source) }],
      dependencies: [],
      permissions: structuredClone(manifest.permissions),
      secretReferences: [],
      verification: ["crash worker and inspect host"],
      expectedSideEffects: ["worker exits"],
      rollbackPoint: { generationId: host.generationId ?? "", packageSnapshot: null, lockfileSnapshot: null },
      riskLevel: "high",
      requiresApproval: true,
      approvalReasons: ["CODE_GENERATION"],
      createdAt: "2026-12-11T00:00:00.000Z"
    };
    const validation = host.validatePlan(plan);
    expect(validation.ok).toBe(true);
    await host.savePlan(plan);
    await host.applyPlan(plan, {
      clientRequestId: "worker-crash-apply",
      expectedGenerationId: host.generationId ?? "",
      approvedBuilds: validation.pendingBuilds,
      actor: { kind: "user", id: "test" }
    });
    const generationId = host.generationId!;
    await expect(dispatchPluginRoute(host, {
      pluginId: "test.worker-crash",
      method: "GET",
      path: "/crash"
    })).rejects.toThrow(/worker 插件 .* 异常退出|worker 插件 .* 已卸载/);
    expect(host.generationId).toBe(generationId);
    await expect.poll(
      () => host.capabilitiesFor().routeEntries.some(({ pluginId }) => pluginId === "test.worker-crash"),
      { timeout: 5_000 }
    ).toBe(false);
    expect(await dispatchPluginRoute(host, {
      pluginId: "test.worker-crash",
      method: "GET",
      path: "/crash"
    })).toBeNull();
  }, 30_000);
});