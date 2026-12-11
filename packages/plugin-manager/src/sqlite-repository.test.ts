import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import {
  createEmptyManifest,
  type HearthPluginManifestV1,
  type HearthProfileV1,
  type PluginChangePlanV1,
  type PluginEntryV1,
  type PluginGenerationRequestV1,
  type PluginOperationV1
} from "@hearth/plugin-api";
import { buildGeneration } from "./generation.ts";
import { PluginManager } from "./manager.ts";
import {
  SqlitePluginAuditRepository,
  SqlitePluginChangePlanRepository,
  SqlitePluginGenerationRepository,
  SqlitePluginOperationRepository,
  SqlitePluginStateStore
} from "./sqlite-repository.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "hearth-plugin-store-"));
  directories.push(directory);
  return join(directory, "hearth.sqlite");
}

function profile(): HearthProfileV1 {
  return {
    schemaVersion: 1,
    name: "persistent",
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

function manifest(): HearthPluginManifestV1 {
  return {
    ...createEmptyManifest("persistent.plugin"),
    version: "1.0.0",
    platform: { os: ["any"], arch: ["any"], nodeRange: ">=0.0.0" },
    configSchema: { type: "object", properties: { label: { type: "string" } }, additionalProperties: false }
  };
}

function entry(config: Record<string, string> = {}): PluginEntryV1 {
  return {
    id: "persistent.plugin",
    pluginId: "persistent.plugin",
    version: "1.0.0",
    enabled: true,
    required: true,
    source: manifest().source,
    config,
    patchOrigin: null
  };
}

function generationRequest(config: Record<string, string> = {}): PluginGenerationRequestV1 {
  return {
    profile: { ...profile(), entries: [entry(config)] },
    manifests: [manifest()],
    bundles: []
  };
}

function operation(): PluginOperationV1 {
  return {
    schemaVersion: 1,
    operationId: "pop_test",
    clientRequestId: "client-test",
    originalRequest: "test",
    actor: { kind: "user", id: "local" },
    taskId: null,
    phase: "settled",
    application: "applied",
    stage: "apply",
    target: { kind: "profile", id: "persistent", version: null },
    expectedGenerationId: null,
    oldGenerationId: null,
    newGenerationId: null,
    changed: [],
    restartReason: null,
    error: null,
    warnings: [],
    packageResult: null,
    bundle: null,
    version: null,
    pendingBuilds: [],
    approvedBuilds: [],
    registries: [],
    verification: null,
    rollback: null,
    diff: null,
    logPath: null,
    createdAt: "2026-12-11T00:00:00.000Z",
    settledAt: "2026-12-11T00:00:01.000Z",
    updatedAt: "2026-12-11T00:00:01.000Z"
  };
}

function plan(): PluginChangePlanV1 {
  return {
    schemaVersion: 1,
    planId: "plan_test",
    originalGoal: "test",
    baseGenerationId: "gen_base",
    targetProfile: "persistent",
    manifest: null,
    patches: [],
    workflow: null,
    trigger: null,
    ui: [],
    codeFiles: [],
    dependencies: [],
    permissions: createEmptyManifest("test.plugin").permissions,
    secretReferences: [],
    verification: [],
    expectedSideEffects: [],
    rollbackPoint: { generationId: "gen_base", packageSnapshot: null, lockfileSnapshot: null },
    riskLevel: "low",
    requiresApproval: false,
    approvalReasons: [],
    createdAt: "2026-12-11T00:00:00.000Z"
  };
}

describe("SQLite plugin repositories", () => {
  it("persists operations idempotency and generations across reopen", async () => {
    const path = databasePath();
    const store = new HearthStore(path);
    const operations = new SqlitePluginOperationRepository(store);
    const generations = new SqlitePluginGenerationRepository(store);
    const savedOperation = operation();
    await operations.save(savedOperation);
    expect(await operations.findByClientRequestId("client-test")).toEqual(savedOperation);

    const built = buildGeneration({ profile: profile(), manifests: [], bundles: [] }, {
      now: () => new Date("2026-12-11T00:00:00.000Z")
    });
    expect(built.generation).not.toBeNull();
    await generations.save(built.generation!);
    await generations.setCurrent(built.generation!.generationId);
    store.close();

    const reopened = new HearthStore(path);
    const reopenedOperations = new SqlitePluginOperationRepository(reopened);
    const reopenedGenerations = new SqlitePluginGenerationRepository(reopened);
    expect((await reopenedOperations.get("pop_test"))?.clientRequestId).toBe("client-test");
    expect((await reopenedGenerations.current())?.generationId).toBe(built.generation?.generationId);
    expect(await reopenedGenerations.list()).toHaveLength(1);
    reopened.close();
  });

  it("isolates plugin state and records generation ownership", async () => {
    const store = new HearthStore(":memory:");
    const clock = () => new Date("2026-12-11T00:00:00.000Z");
    const first = new SqlitePluginStateStore(store, "gen_one", clock);
    const second = new SqlitePluginStateStore(store, "gen_two", clock);
    await first.set("alpha.plugin:counter", 1);
    await second.set("beta.plugin:counter", 2);
    expect(await first.get("alpha.plugin:counter", 0)).toBe(1);
    expect(await second.get("alpha.plugin:counter", 0)).toBe(1);
    expect(await first.keys()).toEqual(["alpha.plugin:counter", "beta.plugin:counter"]);
    const row = store.db.prepare("SELECT generation_id FROM plugin_state WHERE namespace = ? AND key = ?")
      .get("alpha.plugin", "counter") as { generation_id?: string } | undefined;
    expect(row?.generation_id).toBe("gen_one");
    await first.delete("alpha.plugin:counter");
    expect(await first.get("alpha.plugin:counter", null)).toBeNull();
    store.close();
  });

  it("persists change plans and appends plugin audit records", async () => {
    const store = new HearthStore(":memory:");
    const plans = new SqlitePluginChangePlanRepository(store);
    const audit = new SqlitePluginAuditRepository(store, () => new Date("2026-12-11T00:00:00.000Z"));
    const change = plan();
    await plans.save(change);
    await plans.setStatus(change.planId, "applied");
    expect(await plans.get(change.planId)).toEqual(change);
    const record = audit.record({
      operationId: "pop_test",
      eventType: "plugin.plan.applied",
      pluginId: "test.plugin",
      payload: { planId: change.planId }
    });
    expect(audit.list("pop_test")).toEqual([record]);
    store.close();
  });

  it("restores current generation history and rollback across manager restarts", async () => {
    const path = databasePath();
    let tick = 0;
    const now = () => new Date(Date.parse("2026-12-11T00:00:00.000Z") + tick++ * 1_000);

    const firstStore = new HearthStore(path);
    const firstManager = new PluginManager({
      operationRepository: new SqlitePluginOperationRepository(firstStore),
      generationRepository: new SqlitePluginGenerationRepository(firstStore),
      now
    });
    const first = await firstManager.apply({
      request: generationRequest({ label: "first" }),
      originalRequest: "first generation",
      clientRequestId: "generation-first",
      expectedGenerationId: null
    });
    const firstId = first.generation!.generationId;
    const second = await firstManager.apply({
      request: generationRequest({ label: "second" }),
      originalRequest: "second generation",
      clientRequestId: "generation-second",
      expectedGenerationId: firstId
    });
    const secondId = second.generation!.generationId;
    firstStore.close();

    const secondStore = new HearthStore(path);
    const secondOperations = new SqlitePluginOperationRepository(secondStore);
    const secondManager = new PluginManager({
      operationRepository: secondOperations,
      generationRepository: new SqlitePluginGenerationRepository(secondStore),
      now
    });
    await secondManager.restore();
    expect(secondManager.generation?.generationId).toBe(secondId);
    expect(secondManager.generations().map((item) => item.generationId)).toEqual([firstId, secondId]);
    expect(await secondOperations.findByClientRequestId("generation-first")).toMatchObject({
      newGenerationId: firstId,
      phase: "settled",
      application: "applied"
    });

    const rollback = await secondManager.rollback(second.operation.operationId, "generation-rollback");
    expect(rollback.generation?.generationId).toBe(firstId);
    expect(rollback.operation.rollback).toMatchObject({ attempted: true, ok: true, restoredGenerationId: firstId });
    secondStore.close();

    const thirdStore = new HearthStore(path);
    const thirdManager = new PluginManager({
      operationRepository: new SqlitePluginOperationRepository(thirdStore),
      generationRepository: new SqlitePluginGenerationRepository(thirdStore),
      now
    });
    await thirdManager.restore();
    expect(thirdManager.generation?.generationId).toBe(firstId);
    expect(thirdManager.generations().map((item) => item.generationId)).toEqual([secondId, firstId]);
    const replay = await thirdManager.apply({
      request: generationRequest({ label: "second" }),
      originalRequest: "second generation",
      clientRequestId: "generation-second",
      expectedGenerationId: firstId
    });
    expect(replay.operation.operationId).toBe(second.operation.operationId);
    expect(replay.generation?.generationId).toBe(secondId);
    thirdStore.close();
  });
});
