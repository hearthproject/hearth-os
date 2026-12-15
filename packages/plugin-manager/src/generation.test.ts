import { describe, expect, it } from "vitest";
import {
  createEmptyManifest,
  type HearthBundleV1,
  type HearthPluginManifestV1,
  type HearthProfileV1,
  type PluginEntryV1,
  type PluginGenerationRequestV1
} from "@hearth/plugin-api";
import {
  MemoryPluginOperationRepository,
  PluginManager,
  buildGeneration,
  contentHash
} from "./index.ts";

function manifest(id: string, overrides: Partial<HearthPluginManifestV1> = {}): HearthPluginManifestV1 {
  return {
    ...createEmptyManifest(id, id),
    version: "1.0.0",
    platform: { os: ["any"], arch: ["any"], nodeRange: ">=0.0.0" },
    ...overrides,
    configSchema: overrides.configSchema ?? { type: "object", properties: { label: { type: "string" } } }
  };
}

function entry(pluginId: string, overrides: Partial<PluginEntryV1> = {}): PluginEntryV1 {
  return {
    id: pluginId,
    pluginId,
    version: "1.0.0",
    enabled: true,
    required: true,
    source: createEmptyManifest(pluginId).source,
    config: {},
    patchOrigin: null,
    ...overrides
  };
}

function profile(entries: PluginEntryV1[], orderedBundles: string[] = []): HearthProfileV1 {
  return {
    schemaVersion: 1,
    name: "test",
    orderedBundles,
    entries,
    patchFiles: [],
    activationPolicy: { timeoutMs: 30_000, packageTimeoutMs: 600_000, optionalFailure: "continue", drainGraceMs: 60_000 }
  };
}

function bundle(id: string, operations: HearthBundleV1["patches"][number]["operations"]): HearthBundleV1 {
  return {
    id,
    name: id,
    version: "1.0.0",
    source: createEmptyManifest(id).source,
    patches: [{ source: id, operations }],
    listedByDefault: true,
    platforms: ["any"],
    optional: false
  };
}

function request(input: Partial<PluginGenerationRequestV1> = {}): PluginGenerationRequestV1 {
  return {
    profile: profile([entry("plugin.one")]),
    manifests: [manifest("plugin.one")],
    bundles: [],
    ...input
  };
}

describe("plugin generation compiler", () => {
  it("applies bundles and overlays in order with whole-config replacement", () => {
    const built = buildGeneration(request({
      profile: profile([entry("plugin.one", { config: { label: "profile", retained: "old" } })], ["base", "feature"]),
      bundles: [
        bundle("base", [{ op: "replace", id: "plugin.one", config: { label: "base" } }]),
        bundle("feature", [{ op: "replace", id: "plugin.one", config: { label: "feature" } }])
      ],
      overlays: [{ layer: "user-patch", source: "user", operations: [
        { op: "replace", id: "plugin.one", config: { label: "user" } }
      ] }]
    }), {
      platform: "win32",
      arch: "x64",
      nodeVersion: "22.23.2",
      now: () => new Date("2026-12-11T00:00:00.000Z")
    });
    expect(built.generation?.activation).toBe("active");
    expect(built.generation?.entries[0]?.config).toEqual({ label: "user" });
    expect(built.generation?.sources.map((source) => source.layer)).toEqual([
      "builtin-profile", "base-bundle", "enabled-bundle", "user-patch"
    ]);
  });

  it("rejects required failures and keeps successful optional capabilities as degraded", () => {
    const rejected = buildGeneration(request({
      profile: profile([entry("missing.plugin")]),
      manifests: []
    }));
    expect(rejected.generation).toBeNull();
    expect(rejected.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "PLUGIN_NOT_FOUND", severity: "error" })
    ]));

    const degraded = buildGeneration(request({
      profile: profile([
        entry("plugin.one"),
        entry("missing.plugin", { required: false })
      ]),
      manifests: [manifest("plugin.one")]
    }));
    expect(degraded.generation?.activation).toBe("degraded");
    expect(degraded.generation?.entries.find((item) => item.id === "plugin.one")?.activation).toBe("active");
    expect(degraded.generation?.entries.find((item) => item.id === "missing.plugin")?.activation).toBe("rejected");
  });

  it("validates config with AJV before activation", () => {
    const built = buildGeneration(request({
      profile: profile([entry("plugin.one", { config: { label: 123 } })])
    }));
    expect(built.generation).toBeNull();
    expect(built.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "PLUGIN_CONFIG_INVALID" })
    ]));
  });

  it("detects duplicate providers and dependency cycles", () => {
    const first = manifest("first.plugin", {
      services: {
        requires: [{ serviceId: "cycle.second", versionRange: "1.0.0", optional: false }],
        optional: [],
        provides: [{ definitionId: "cycle.first", version: "1.0.0", priority: 0 }]
      }
    });
    const second = manifest("second.plugin", {
      services: {
        requires: [{ serviceId: "cycle.first", versionRange: "1.0.0", optional: false }],
        optional: [],
        provides: [{ definitionId: "cycle.second", version: "1.0.0", priority: 0 }]
      }
    });
    const cycle = buildGeneration(request({
      profile: profile([entry("first.plugin"), entry("second.plugin")]),
      manifests: [first, second]
    }));
    expect(cycle.generation).toBeNull();
    expect(cycle.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "DEPENDENCY_CYCLE" })
    ]));

    const duplicateOne = manifest("duplicate.one", {
      services: { requires: [], optional: [], provides: [{ definitionId: "shared", version: "1.0.0", priority: 0 }] }
    });
    const duplicateTwo = manifest("duplicate.two", {
      services: { requires: [], optional: [], provides: [{ definitionId: "shared", version: "1.0.0", priority: 0 }] }
    });
    const duplicate = buildGeneration(request({
      profile: profile([entry("duplicate.one"), entry("duplicate.two")]),
      manifests: [duplicateOne, duplicateTwo]
    }));
    expect(duplicate.generation).toBeNull();
    expect(duplicate.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "DUPLICATE_SERVICE_PROVIDER" })
    ]));
  });

  it("rejects platform mismatches before import", () => {
    const built = buildGeneration(request({
      manifests: [manifest("plugin.one", {
        platform: { os: ["darwin"], arch: ["arm64"], nodeRange: ">=22 <23" }
      })]
    }), { platform: "win32", arch: "x64", nodeVersion: "22.23.2" });
    expect(built.generation).toBeNull();
    expect(built.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "PLUGIN_PLATFORM_INCOMPATIBLE" })
    ]));
  });

  it("builds a 200-manifest, 500-contribution cold generation within the acceptance budget", () => {
    const manifests: HearthPluginManifestV1[] = [];
    const entries: PluginEntryV1[] = [];
    for (let index = 0; index < 200; index += 1) {
      const pluginId = `perf.plugin.${index}`;
      const tools = Array.from({ length: index < 100 ? 3 : 2 }, (_, toolIndex) => ({
        name: `perf_tool_${index}_${toolIndex}`,
        description: "performance fixture",
        parameters: { type: "object" as const, properties: {}, additionalProperties: false },
        effect: "read" as const,
        idempotency: "supported" as const,
        resources: [],
        approval: "never" as const,
        timeoutMs: 1_000,
        audited: false
      }));
      manifests.push(manifest(pluginId, { contributions: {
        ...createEmptyManifest(pluginId).contributions,
        tools
      } }));
      entries.push(entry(pluginId));
    }
    const started = performance.now();
    const built = buildGeneration(request({ profile: profile(entries), manifests }), {
      platform: "win32",
      arch: "x64",
      nodeVersion: "22.23.2",
      now: () => new Date("2026-12-11T00:00:00.000Z")
    });
    const elapsedMs = performance.now() - started;
    expect(built.generation?.activation).toBe("active");
    expect(built.generation?.entries).toHaveLength(200);
    expect(built.generation?.contributions.tools).toHaveLength(500);
    expect(elapsedMs).toBeLessThanOrEqual(2_000);
  });

  it("composes mode contributions and keeps bundle provenance in the snapshot", () => {
    const pluginId = "mode.plugin";
    const modeManifest = manifest(pluginId, {
      contributions: {
        ...createEmptyManifest(pluginId).contributions,
        modes: [{ id: "fixture-mode", displayName: "Fixture", description: "mode fixture", selfModification: false, riskLevel: "low" }]
      }
    });
    const built = buildGeneration(request({
      profile: profile([entry(pluginId)], ["bundle.one"]),
      manifests: [modeManifest],
      bundles: [bundle("bundle.one", [])]
    }), { platform: "win32", arch: "x64", nodeVersion: "22.23.2", now: () => new Date("2026-12-15T00:00:00.000Z") });

    expect(built.generation?.contributions.modes.map((mode) => mode.id)).toEqual(["fixture-mode"]);
    expect(built.generation?.orderedBundles).toEqual(["bundle.one"]);
    expect(built.generation?.patchFiles).toEqual([]);
    expect(built.generation?.entries[0]?.patchOrigin).toBeNull();
  });

  it("produces stable generation hashes independent of object key order", () => {
    const left = buildGeneration(request({
      profile: profile([entry("plugin.one", { config: { label: "a", nested: { left: 1, right: 2 } } })])
    }), { now: () => new Date("2026-12-11T00:00:00.000Z") });
    const right = buildGeneration(request({
      profile: profile([entry("plugin.one", { config: { nested: { right: 2, left: 1 }, label: "a" } })])
    }), { now: () => new Date("2026-12-11T01:00:00.000Z") });
    expect(left.generation?.generationId).toBe(right.generation?.generationId);
    expect(left.generation?.contentHash).toBe(right.generation?.contentHash);
    expect(contentHash({ b: 2, a: 1 })).toBe(contentHash({ a: 1, b: 2 }));
  });
});

describe("PluginManager", () => {
  it("publishes immutable generations, rejects stale updates, and rolls back", async () => {
    let tick = 0;
    const manager = new PluginManager({
      operationRepository: new MemoryPluginOperationRepository(),
      now: () => new Date(Date.parse("2026-12-11T00:00:00.000Z") + tick++ * 1_000)
    });
    const first = await manager.apply({
      request: request(),
      originalRequest: "install first",
      clientRequestId: "request-one",
      expectedGenerationId: null
    });
    expect(first.generation?.activation).toBe("active");
    const firstId = first.generation?.generationId;
    expect(manager.generation?.generationId).toBe(firstId);

    const stale = await manager.apply({
      request: request(),
      originalRequest: "stale",
      clientRequestId: "request-stale",
      expectedGenerationId: null
    });
    expect(stale.generation).toBeNull();
    expect(stale.operation.error?.code).toBe("STALE_GENERATION");

    const second = await manager.apply({
      request: request({
        profile: profile([entry("plugin.one", { config: { label: "new" } })])
      }),
      originalRequest: "update",
      clientRequestId: "request-two",
      expectedGenerationId: firstId ?? null
    });
    expect(second.generation?.generationId).not.toBe(firstId);
    const rolledBack = await manager.rollback(second.operation.operationId, "request-rollback");
    expect(rolledBack.generation?.generationId).toBe(firstId);
    expect(rolledBack.operation.rollback).toMatchObject({ attempted: true, ok: true });
  });

  it("returns the same operation for an idempotent client request", async () => {
    const manager = new PluginManager();
    const input = {
      request: request(),
      originalRequest: "idempotent",
      clientRequestId: "same-request",
      expectedGenerationId: null
    };
    const first = await manager.apply(input);
    const second = await manager.apply(input);
    expect(second.operation.operationId).toBe(first.operation.operationId);
    expect(manager.generations()).toHaveLength(1);
  });

  it("fails provider probes without publishing the candidate", async () => {
    const manager = new PluginManager({
      verifyProvider: async () => ({ id: "probe", status: "failed", elapsedMs: 1, message: "unavailable" })
    });
    const withProvider = request({
      manifests: [manifest("plugin.one", {
        services: { requires: [], optional: [], provides: [{ definitionId: "hearth.tools", version: "1.0.0", priority: 0 }] }
      })]
    });
    const result = await manager.apply({
      request: withProvider,
      originalRequest: "bad provider",
      clientRequestId: "probe-failure",
      expectedGenerationId: null
    });
    expect(result.operation.error?.code).toBe("VERIFICATION_FAILED");
    expect(manager.generation).toBeNull();
  });

  it("records plan diagnostics and a generation diff", async () => {
    const manager = new PluginManager();
    const planned = await manager.plan({
      request: request(),
      originalRequest: "plan",
      clientRequestId: "plan-one",
      expectedGenerationId: null
    });
    expect(planned.operation.application).toBe("applied");
    expect(planned.generation).not.toBeNull();
    expect(planned.operation.diff?.addedEntries).toEqual(["plugin.one"]);
    expect(manager.generation).toBeNull();
    expect(await manager.operations()).toHaveLength(1);
  });
});
