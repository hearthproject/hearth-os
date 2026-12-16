import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest, type HearthPluginManifestV1, type PluginChangePlanV1, type PluginDiagnosticV1 } from "@hearth/plugin-api";
import type { TaskPermissions, TaskRecord } from "@hearth/core";
import { BuildApprovalRequiredError, PLUGIN_PROFILE_FILENAME, PluginHost, emptyPluginGenerationRequest, isHostRenderableUi } from "./plugin-host.ts";
import {
  FIRST_PARTY_DOMAIN_PLUGIN_IDS,
  FIRST_PARTY_HOOKS_PLUGIN_ID,
  FIRST_PARTY_MODELS_PLUGIN_ID,
  FIRST_PARTY_PROMPTS_PLUGIN_ID,
  NATIVE_SYSTEM_PROMPT_ID,
  firstPartyExecutorPluginIds
} from "./plugin-first-party-runtime.ts";
import { nativeSystemPromptSectionsFor } from "./native-executor.ts";
import { composePluginPromptContributions } from "./plugin-tools.ts";

const roots: Array<{ root: string; store: HearthStore; host?: PluginHost }> = [];

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

afterEach(async () => {
  for (const item of roots.splice(0).reverse()) {
    await item.host?.close();
    item.store.close();
    rmSync(item.root, { recursive: true, force: true });
  }
});

function packageFixture(
  directory: string,
  options: {
    id: string;
    version?: string;
    buildCommand?: string;
  }
): string {
  mkdirSync(directory, { recursive: true });
  const version = options.version ?? "1.0.0";
  const manifest = createEmptyManifest(options.id, options.id);
  manifest.version = version;
  if (options.buildCommand) {
    manifest.build.requiresBuild = true;
    manifest.build.scripts = ["build"];
    manifest.permissions.buildScripts = ["build"];
  }
  writeFileSync(join(directory, "package.json"), `${JSON.stringify({
    name: options.id.replaceAll(".", "-"),
    version,
    type: "module",
    scripts: options.buildCommand ? { build: options.buildCommand } : {}
  }, null, 2)}\n`, "utf8");
  writeFileSync(join(directory, "hearth.plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(join(directory, "index.js"), "export function activate() {}\n", "utf8");
  return directory;
}
async function setup(): Promise<{ host: PluginHost; store: HearthStore; root: string }> {
  const root = mkdtempSync(join(tmpdir(), "hearth-plugin-host-"));
  const store = new HearthStore(join(root, "hearth.sqlite"));
  const host = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
  await host.initialize();
  roots.push({ root, store, host });
  return { host, store, root };
}

describe("profile patch overlays", () => {
  it("loads profile patch files between bundles and user overlays with whole-config replacement", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-patches-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const host = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
    roots.push({ root, store, host });
    const pluginDir = join(root, "plugins");
    const patchDir = join(pluginDir, "patches");
    mkdirSync(patchDir, { recursive: true });
    const manifest = createEmptyManifest("test.patch-target", "Patch Target");
    manifest.version = "1.0.0";
    manifest.description = "Profile patch fixture";
    manifest.configSchema = { type: "object", additionalProperties: true };
    writeFileSync(join(patchDir, "profile.json"), `${JSON.stringify({
      source: "test-profile-patch",
      operations: [{ op: "replace", id: "test.patch-target", config: { origin: "profile", whole: true } }]
    }, null, 2)}\n`, "utf8");
    writeFileSync(join(pluginDir, PLUGIN_PROFILE_FILENAME), `${JSON.stringify({
      profile: {
        schemaVersion: 1,
        name: "patch-fixture",
        orderedBundles: ["test-bundle"],
        entries: [{
          id: "test.patch-target",
          pluginId: manifest.id,
          version: manifest.version,
          enabled: true,
          required: false,
          source: manifest.source,
          config: { origin: "profile-entry", whole: true },
          patchOrigin: null
        }],
        patchFiles: ["patches/profile.json"],
        activationPolicy: { timeoutMs: 30_000, packageTimeoutMs: 600_000, optionalFailure: "continue", drainGraceMs: 60_000 }
      },
      manifests: [manifest],
      bundles: [{
        id: "test-bundle",
        name: "Test Bundle",
        version: "1.0.0",
        source: manifest.source,
        listedByDefault: true,
        platforms: ["any"],
        optional: false,
        patches: [{ source: "test-bundle", operations: [{ op: "replace", id: "test.patch-target", config: { origin: "bundle", whole: true } }] }]
      }],
      overlays: [{ layer: "user-patch", source: "test-user-patch", operations: [{ op: "replace", id: "test.patch-target", config: { origin: "user", whole: true } }] }]
    }, null, 2)}\n`, "utf8");

    await host.initialize();

    const entry = host.generation?.entries.find((item) => item.pluginId === manifest.id);
    expect(entry?.config).toEqual({ origin: "user", whole: true });
    expect(host.generation?.sources.map((source) => source.layer)).toEqual(expect.arrayContaining([
      "base-bundle",
      "profile-patch",
      "user-patch"
    ]));
    expect(host.generation?.sources.find((source) => source.layer === "profile-patch")?.source).toBe("test-profile-patch");
  });

  it("rejects profile patch paths outside the plugins directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-patch-escape-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const host = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
    roots.push({ root, store, host });
    writeFileSync(join(root, "outside.json"), JSON.stringify({ operations: [] }), "utf8");
    writeFileSync(join(root, "plugins", PLUGIN_PROFILE_FILENAME), `${JSON.stringify({
      profile: {
        schemaVersion: 1,
        name: "escape",
        orderedBundles: [],
        entries: [],
        patchFiles: ["../outside.json"],
        activationPolicy: { timeoutMs: 30_000, packageTimeoutMs: 600_000, optionalFailure: "continue", drainGraceMs: 60_000 }
      },
      manifests: [],
      bundles: []
    }, null, 2)}\n`, "utf8");

    await expect(host.initialize()).rejects.toMatchObject({ code: "PROFILE_PATCH_OUTSIDE_ROOT" });
  });

  it("rebuilds the generation when first-party manifests changed since the last run", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-refresh-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const first = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
    await first.initialize();
    const legacyRequest = structuredClone(first.currentRequest);
    const legacyManifest = legacyRequest.manifests.find((item) => item.id === "hearth.builtin-tools");
    if (!legacyManifest) throw new Error("missing builtin manifest");
    legacyManifest.name = "Legacy Builtin Name";
    const applied = await first.apply({
      request: legacyRequest,
      originalRequest: "写入旧版 manifest 名称",
      clientRequestId: "legacy-manifest-name",
      expectedGenerationId: first.generationId ?? "",
      actor: { kind: "system", id: "test" },
      approvedBuilds: []
    });
    expect(applied.generation?.entries.find((entry) => entry.pluginId === "hearth.builtin-tools")?.manifest.name)
      .toBe("Legacy Builtin Name");
    await first.close();

    const restarted = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
    roots.push({ root, store, host: restarted });
    await restarted.initialize();
    expect(restarted.generation?.entries.find((entry) => entry.pluginId === "hearth.builtin-tools")?.manifest.name)
      .toBe("内置工具");
    expect(restarted.currentRequest.manifests.find((item) => item.id === "hearth.builtin-tools")?.name).toBe("内置工具");
  });

  it("restores bundle order and patch origins from a database-only generation", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-provenance-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const manifest = createEmptyManifest("test.provenance", "Provenance");
    manifest.version = "1.0.0";
    manifest.description = "Provenance fixture";
    manifest.configSchema = { type: "object", additionalProperties: true };
    const pluginDir = join(root, "plugins");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(join(pluginDir, PLUGIN_PROFILE_FILENAME), `${JSON.stringify({
      profile: {
        schemaVersion: 1,
        name: "provenance",
        orderedBundles: ["test-bundle"],
        entries: [{
          id: manifest.id,
          pluginId: manifest.id,
          version: manifest.version,
          enabled: true,
          required: false,
          source: manifest.source,
          config: { origin: "profile-entry" },
          patchOrigin: null
        }],
        patchFiles: [],
        activationPolicy: { timeoutMs: 30_000, packageTimeoutMs: 600_000, optionalFailure: "continue", drainGraceMs: 60_000 }
      },
      manifests: [manifest],
      bundles: [{
        id: "test-bundle",
        name: "Test Bundle",
        version: "1.0.0",
        source: manifest.source,
        listedByDefault: true,
        platforms: ["any"],
        optional: false,
        patches: [{ source: "test-bundle", operations: [{ op: "replace", id: manifest.id, config: { origin: "bundle" } }] }]
      }],
      overlays: [{ layer: "user-patch", source: "test-user-patch", operations: [{ op: "replace", id: manifest.id, config: { origin: "user" } }] }]
    }, null, 2)}\n`, "utf8");

    const first = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
    await first.initialize();
    expect(first.generation?.orderedBundles).toContain("test-bundle");
    expect(first.generation?.entries.find((entry) => entry.pluginId === manifest.id)?.patchOrigin).toBe("test-user-patch");
    await first.close();

    rmSync(join(pluginDir, PLUGIN_PROFILE_FILENAME), { force: true });
    const restored = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
    roots.push({ root, store, host: restored });
    await restored.initialize();

    expect(restored.currentRequest.profile.orderedBundles).toEqual(["test-bundle"]);
    expect(restored.currentRequest.profile.entries.find((entry) => entry.pluginId === manifest.id)?.patchOrigin).toBe("test-user-patch");
    expect(restored.generation?.sources.map((source) => source.layer)).toEqual(expect.arrayContaining(["base-bundle", "user-patch"]));
  });
});

describe("first-party generation providers", () => {
  it("mounts legacy executors, model descriptors and the native prompt composer", async () => {
    const { host } = await setup();
    const capability = host.capabilitiesFor();
    expect(new Set(capability.executors.map((item) => item.id))).toEqual(new Set(["native", "codex", "deepseek-harness"]));
    expect(capability.models.map((item) => item.id)).toEqual([
      "hearth.model.openai-chat",
      "hearth.model.openai-responses",
      "hearth.model.anthropic-messages",
      "hearth.model.gemini"
    ]);
    expect(capability.prompts.some((item) => item.id === NATIVE_SYSTEM_PROMPT_ID)).toBe(true);
    const entryIds = new Set(host.generation?.entries.map((entry) => entry.pluginId) ?? []);
    for (const pluginId of [...firstPartyExecutorPluginIds(), FIRST_PARTY_MODELS_PLUGIN_ID, FIRST_PARTY_PROMPTS_PLUGIN_ID, ...Object.values(FIRST_PARTY_DOMAIN_PLUGIN_IDS)]) {
      expect(entryIds.has(pluginId)).toBe(true);
    }
  });

  it("exposes browser, library and job capabilities through the domain service bus", async () => {
    const { host } = await setup();
    const providerIds = host.capabilitiesFor().providers.map((provider) => provider.definitionId);
    expect(providerIds).toEqual(expect.arrayContaining(["hearth.browser", "hearth.library", "hearth.jobs"]));
    const browserEntry = host.generation?.entries.find((entry) => entry.pluginId === "hearth.domain.browser");
    expect(browserEntry?.manifest.services.requires.map((item) => item.serviceId)).toContain("hearth.browser");
    const libraryEntry = host.generation?.entries.find((entry) => entry.pluginId === "hearth.domain.library");
    expect(libraryEntry?.manifest.services.requires.map((item) => item.serviceId)).toContain("hearth.library");
    // Fixture hosts wire no browser/library/job sources, so providers stay present but degraded.
    const libraryProvider = host.capabilitiesFor().providers.find((provider) => provider.definitionId === "hearth.library");
    expect(libraryProvider?.health?.status).toBe("degraded");
  });

  it("refuses to disable the domain service bus", async () => {
    const { host } = await setup();
    const generationId = host.generationId;
    await expect(host.disable("hearth.domain-services", {
      clientRequestId: "disable-domain-services",
      expectedGenerationId: generationId ?? ""
    })).rejects.toMatchObject({ code: "SERVICE_BUS_PROTECTED" });
    expect(host.generationId).toBe(generationId);
  });

  it("reproduces the native system prompt through the first-party provider", async () => {
    const { host } = await setup();
    const task = {
      id: "prompt-task",
      title: "插件提示词兼容",
      goal: "生成清晰的结果说明",
      status: "queued",
      taskKind: "general",
      templateId: null,
      createdAt: "2026-12-11T00:00:00.000Z",
      updatedAt: "2026-12-11T00:00:00.000Z",
      deadline: null,
      inputs: [],
      networkHosts: [],
      outputDir: join(process.cwd(), "out"),
      currentRunId: null,
      nextAction: null,
      error: null,
      permissions: {
        readRoots: [process.cwd()],
        writeRoots: [join(process.cwd(), "out")],
        networkHosts: [],
        tools: ["finish_task"],
        approvalMode: "workspace",
        networkMode: "deny",
        fullAccess: false
      }
    } as unknown as TaskRecord;
    const permissions = task.permissions as TaskPermissions;
    const builtin = nativeSystemPromptSectionsFor({
      task,
      expectedOutputs: ["result.md"],
      availableTools: ["finish_task"],
      workspaceRoot: process.cwd(),
      outDir: join(process.cwd(), "out"),
      permissions,
      mode: "build",
      isSubagent: false
    }).map((item) => item.content).join("\n\n");
    const [section] = await composePluginPromptContributions({
      host,
      taskId: task.id,
      conversationId: null,
      workspaceRoot: process.cwd(),
      scope: "task",
      values: {
        taskJson: JSON.stringify(task),
        permissionsJson: JSON.stringify(permissions),
        expectedOutputsJson: JSON.stringify(["result.md"]),
        availableToolsJson: JSON.stringify(["finish_task"]),
        workspaceRoot: process.cwd(),
        outDir: join(process.cwd(), "out"),
        mode: "build",
        isSubagent: "false"
      }
    });
    expect(section?.id).toBe(NATIVE_SYSTEM_PROMPT_ID);
    expect(section?.content).toBe(builtin);
  });

  it("pins workspace hook compatibility to the task generation", async () => {
    const { host } = await setup();
    const pinnedGenerationId = host.generationId;
    expect(pinnedGenerationId).toBeTruthy();
    expect(await host.isPluginActive(FIRST_PARTY_HOOKS_PLUGIN_ID, pinnedGenerationId)).toBe(true);
    const release = host.retainGeneration(pinnedGenerationId!);
    try {
      const result = await host.disable(FIRST_PARTY_HOOKS_PLUGIN_ID, {
        clientRequestId: "disable-hooks-compat",
        expectedGenerationId: pinnedGenerationId!
      });
      expect(result.operation.application).toBe("applied");
      expect(host.generationId).not.toBe(pinnedGenerationId);
      expect(await host.isPluginActive(FIRST_PARTY_HOOKS_PLUGIN_ID, pinnedGenerationId)).toBe(true);
      expect(await host.isPluginActive(FIRST_PARTY_HOOKS_PLUGIN_ID)).toBe(false);
    } finally {
      release();
    }
  });
  it("pins domain capability visibility to the task generation", async () => {
    const { host } = await setup();
    const pinnedGenerationId = host.generationId;
    expect(pinnedGenerationId).toBeTruthy();
    const browserPluginId = FIRST_PARTY_DOMAIN_PLUGIN_IDS.browser;
    expect(await host.isPluginActive(browserPluginId, pinnedGenerationId)).toBe(true);
    const release = host.retainGeneration(pinnedGenerationId!);
    try {
      const result = await host.disable(browserPluginId, {
        clientRequestId: "disable-browser-domain",
        expectedGenerationId: pinnedGenerationId!
      });
      expect(result.operation.application).toBe("applied");
      expect(await host.isPluginActive(browserPluginId, pinnedGenerationId)).toBe(true);
      expect(await host.isPluginActive(browserPluginId)).toBe(false);
    } finally {
      release();
    }
  });

  it("removes a disabled executor from new generations while pinned generations keep it", async () => {
    const { host } = await setup();
    const pinnedGenerationId = host.generationId;
    expect(pinnedGenerationId).toBeTruthy();
    const release = host.retainGeneration(pinnedGenerationId!);
    try {
      const result = await host.disable("hearth.executor.codex", {
        clientRequestId: "disable-first-party-codex",
        expectedGenerationId: pinnedGenerationId!
      });
      expect(result.operation.application).toBe("applied");
      expect(host.generationId).not.toBe(pinnedGenerationId);
      expect(host.capabilitiesFor(pinnedGenerationId).executors.map((item) => item.id)).toContain("codex");
      expect(host.capabilitiesFor().executors.map((item) => item.id)).not.toContain("codex");
    } finally {
      release();
    }
  });
});

describe("PluginHost generated plans", () => {
  it("requires explicit generated-code approval, installs a worker atomically and exposes its UI contribution", async () => {
    const { host, root } = await setup();
    const source = `export function activate(context) {\n  context.ui.register({\n    id: "generated-card",\n    slot: "chat.message.cards",\n    priority: 5,\n    title: "Generated worker",\n    icon: "sparkles",\n    visibleWhen: null,\n    renderer: "empty-state",\n    component: null,\n    props: { message: "worker active" },\n    actions: [],\n    permission: null\n  });\n}\n`;
    const manifest = createEmptyManifest("test.generated-worker", "Generated Worker");
    manifest.platform.nodeRange = ">=22.23.2";
    manifest.pluginType = "worker";
    manifest.entry = "index.js";
    manifest.riskLevel = "high";
    const plan: PluginChangePlanV1 = {
      schemaVersion: 1,
      planId: "generated-worker-plan",
      originalGoal: "Create a generated worker UI contribution",
      baseGenerationId: host.generationId ?? "",
      targetProfile: host.currentRequest.profile.name,
      manifest,
      patches: [],
      workflow: null,
      trigger: null,
      ui: [{
        id: "generated-card",
        slot: "chat.message.cards",
        priority: 5,
        title: "Generated worker",
        icon: "sparkles",
        visibleWhen: null,
        renderer: "empty-state",
        component: null,
        props: { message: "worker active" },
        actions: [],
        permission: null
      }],
      codeFiles: [{ path: "index.js", content: source, sha256: sha256(source) }],
      dependencies: [],
      permissions: structuredClone(manifest.permissions),
      secretReferences: [],
      verification: ["real UI probe", "generated worker import"],
      expectedSideEffects: ["new local plugin package"],
      rollbackPoint: { generationId: host.generationId ?? "", packageSnapshot: null, lockfileSnapshot: null },
      riskLevel: "high",
      requiresApproval: true,
      approvalReasons: ["CODE_GENERATION", "BUILD_SCRIPT"],
      createdAt: "2026-12-11T00:00:00.000Z"
    };
    const validation = host.validatePlan(plan);
    expect(validation.ok).toBe(true);
    expect(validation.pendingBuilds).toContain("test.generated-worker@0.0.0:generated:build");
    expect(validation.approvalReasons).toEqual(expect.arrayContaining(["CODE_GENERATION", "BUILD_SCRIPT"]));
    await host.savePlan(plan);

    await expect(host.applyPlan(plan, {
      clientRequestId: "generated-worker-no-approval",
      expectedGenerationId: host.generationId ?? "",
      actor: { kind: "user", id: "test" }
    })).rejects.toBeInstanceOf(BuildApprovalRequiredError);

    const applied = await host.applyPlan(plan, {
      clientRequestId: "generated-worker-approved",
      expectedGenerationId: host.generationId ?? "",
      approvedBuilds: ["test.generated-worker@0.0.0:generated:build"],
      actor: { kind: "user", id: "test" }
    });
    expect(applied.operation.application).toBe("applied");
    expect(applied.generation?.generationId).toBe(host.generationId);
    const capability = host.capabilitiesFor();
    expect(capability.uiEntries.find((item) => item.pluginId === "test.generated-worker" && item.contribution.id === "generated-card")).toBeTruthy();
    expect(applied.operation.packageResult?.installedPath).toContain(join(root, "plugins", "installed"));
  });
});
describe("PluginHost package installs", () => {
  it("persists package start, commits a verified local package and replays the same operation idempotently", async () => {
    const { host, root } = await setup();
    const source = packageFixture(join(root, "fixtures", "success"), { id: "test.package-success" });
    const started: string[] = [];
    const unsubscribe = host.onOperation((event) => {
      if (event.type === "plugin.operation.started") started.push(event.operation.operationId);
    });
    const first = await host.install({
      kind: "local",
      locator: source,
      clientRequestId: "install-package-success",
      expectedGenerationId: host.generationId ?? "",
      actor: { kind: "user", id: "test" }
    });
    unsubscribe();

    expect(first.operation.application).toBe("applied");
    expect(first.operation.stage).toBe("package-committed");
    expect(started).toContain(first.operation.operationId);
    const installedPath = first.operation.packageResult?.installedPath;
    expect(installedPath).toBeTruthy();
    if (!installedPath) throw new Error("missing installed path");
    expect(existsSync(installedPath)).toBe(true);
    expect(existsSync(join(root, "plugins", "install-pending.json"))).toBe(false);
    expect(host.currentRequest.profile.entries.some((entry) => entry.pluginId === "test.package-success")).toBe(true);

    const replay = await host.install({
      kind: "local",
      locator: source,
      clientRequestId: "install-package-success",
      expectedGenerationId: host.generationId ?? "",
      actor: { kind: "user", id: "test" }
    });
    expect(replay.operation.operationId).toBe(first.operation.operationId);
    expect(replay.generation?.generationId).toBe(first.generation?.generationId);
  }, 30_000);

  it("blocks unapproved builds and rolls a failed build back without changing the active generation", async () => {
    const { host, root } = await setup();
    const unapprovedSource = packageFixture(join(root, "fixtures", "unapproved"), {
      id: "test.package-unapproved",
      buildCommand: "node -e \"process.exit(0)\""
    });
    const beforeUnapproved = host.generationId;
    await expect(host.install({
      kind: "local",
      locator: unapprovedSource,
      clientRequestId: "install-package-unapproved",
      expectedGenerationId: beforeUnapproved ?? "",
      actor: { kind: "user", id: "test" }
    })).rejects.toMatchObject({ code: "BUILD_NOT_APPROVED" });
    expect(host.generationId).toBe(beforeUnapproved);
    expect(host.currentRequest.profile.entries.some((entry) => entry.pluginId === "test.package-unapproved")).toBe(false);
    expect(existsSync(join(root, "plugins", "install-pending.json"))).toBe(false);

    const failedSource = packageFixture(join(root, "fixtures", "failed"), {
      id: "test.package-failed",
      buildCommand: "node -e \"process.exit(7)\""
    });
    const beforeFailed = host.generationId;
    await expect(host.install({
      kind: "local",
      locator: failedSource,
      clientRequestId: "install-package-failed",
      expectedGenerationId: beforeFailed ?? "",
      approvedBuilds: ["test.package-failed@1.0.0:build"],
      actor: { kind: "user", id: "test" }
    })).rejects.toMatchObject({ code: "PACKAGE_COMMAND_FAILED" });
    expect(host.generationId).toBe(beforeFailed);
    expect(host.currentRequest.profile.entries.some((entry) => entry.pluginId === "test.package-failed")).toBe(false);
    expect(existsSync(join(root, "plugins", "installed", "test.package-failed@1.0.0"))).toBe(false);
    expect(existsSync(join(root, "plugins", "install-pending.json"))).toBe(false);
    const operations = await host.operationsList(20);
    expect(operations.some((operation) => operation.clientRequestId === "package:install-package-failed" && operation.application === "failed")).toBe(true);
  }, 30_000);
});
describe("PluginHost package recovery", () => {
  it("marks an interrupted package operation unknown and blocks the same install request", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-recovery-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    let host: PluginHost | null = null;
    try {
      host = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
      const operation = await host.manager.beginOperation({
        request: emptyPluginGenerationRequest(),
        originalRequest: "interrupted package install",
        clientRequestId: "package:recover-me",
        expectedGenerationId: null,
        actor: { kind: "user", id: "test" }
      }, "package-install");
      const pluginRoot = join(root, "plugins");
      mkdirSync(join(pluginRoot, "staging", operation.operationId), { recursive: true });
      writeFileSync(join(pluginRoot, "install-pending.json"), JSON.stringify({
        schemaVersion: 1,
        state: "prepared",
        operationId: operation.operationId,
        target: join(pluginRoot, "installed", "missing@1.0.0"),
        staging: join(pluginRoot, "staging", operation.operationId),
        backup: null,
        candidate: null,
        startedAt: "2026-12-11T00:00:00.000Z"
      }));

      await host.initialize();
      const recovered = await host.operation(operation.operationId);
      expect(recovered).toMatchObject({
        phase: "unknown",
        stage: "package-recovery",
        error: { code: "PACKAGE_OPERATION_UNKNOWN" }
      });
      await expect(host.install({
        kind: "local",
        locator: join(root, "missing-source"),
        clientRequestId: "recover-me",
        expectedGenerationId: host.generationId ?? ""
      })).rejects.toMatchObject({ code: "PACKAGE_OPERATION_UNKNOWN" });
    } finally {
      await host?.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("plugin host UI renderer policy", () => {
  const base = {
    id: "ui",
    slot: "diagnostics.sections" as const,
    priority: 0,
    title: "UI",
    icon: null,
    visibleWhen: null,
    component: null,
    props: {},
    actions: [],
    permission: null
  };

  it("accepts host renderers and only named trusted local components", () => {
    expect(isHostRenderableUi({ ...base, renderer: "table", component: null })).toBe(true);
    expect(isHostRenderableUi({ ...base, renderer: "trusted-local-component", component: "status-summary" })).toBe(true);
    expect(isHostRenderableUi({ ...base, renderer: "trusted-local-component", component: "remote-script-panel" })).toBe(false);
  });

  it("rejects unknown slots before the web host sees them", () => {
    expect(isHostRenderableUi({ ...base, slot: "remote.script" as never, renderer: "empty-state", component: null })).toBe(false);
  });
});

describe("first-party component registry", () => {
  const card = {
    id: "registry-card",
    slot: "chat.message.cards" as const,
    priority: 1,
    title: "Registry card",
    icon: null,
    visibleWhen: null,
    renderer: "empty-state" as const,
    component: null,
    props: {},
    actions: [],
    permission: null
  };

  function hostManifest(id: string): HearthPluginManifestV1 {
    const manifest = createEmptyManifest(id, id);
    manifest.version = "1.0.0";
    manifest.platform.nodeRange = ">=22.23.2";
    manifest.pluginType = "host";
    manifest.permissions.hostCode = true;
    manifest.riskLevel = "high";
    manifest.contributions.ui = [card];
    return manifest;
  }

  function plan(host: PluginHost, manifest: HearthPluginManifestV1, extra: Partial<PluginChangePlanV1> = {}): PluginChangePlanV1 {
    return {
      schemaVersion: 1,
      planId: `${manifest.id}-plan`,
      originalGoal: `mount ${manifest.id}`,
      baseGenerationId: host.generationId ?? "",
      targetProfile: host.currentRequest.profile.name,
      manifest,
      patches: [],
      workflow: null,
      trigger: null,
      ui: [],
      codeFiles: [],
      dependencies: [],
      permissions: structuredClone(manifest.permissions),
      secretReferences: [],
      verification: ["component resolution"],
      expectedSideEffects: [],
      rollbackPoint: { generationId: host.generationId ?? "", packageSnapshot: null, lockfileSnapshot: null },
      riskLevel: "high",
      requiresApproval: false,
      approvalReasons: [],
      createdAt: "2026-12-15T00:00:00.000Z",
      ...extra
    };
  }

  it("mounts a host plugin through an injected registry factory", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-registry-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const host = new PluginHost({
      store,
      dataDir: root,
      hearthVersion: "0.9.1",
      firstPartyComponents: [
        ["test.registry-host", () => (context) => {
          context.ui.register(card);
        }]
      ]
    });
    roots.push({ root, store, host });
    await host.initialize();

    const applied = await host.applyPlan(plan(host, hostManifest("test.registry-host")), {
      clientRequestId: "registry-host",
      expectedGenerationId: host.generationId ?? "",
      actor: { kind: "user", id: "test" }
    });

    expect(applied.operation.application).toBe("applied");
    expect(host.capabilitiesFor().uiEntries.some((entry) => entry.pluginId === "test.registry-host")).toBe(true);
  });

  it("rejects a host plugin without a resolver and records a diagnostic", async () => {
    const { host } = await setup();
    const diagnostics: PluginDiagnosticV1[] = [];
    host.onDiagnostic((diagnostic) => diagnostics.push(diagnostic));

    const applied = await host.applyPlan(plan(host, hostManifest("test.unresolved-host")), {
      clientRequestId: "unresolved-host",
      expectedGenerationId: host.generationId ?? "",
      actor: { kind: "user", id: "test" }
    });

    expect(applied.generation).toBeNull();
    expect(applied.operation.application).toBe("failed");
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toContain("PLUGIN_COMPONENT_UNRESOLVED");
  });

  it("probes a declarative cron trigger with the automation-shaped config", async () => {
    const { host } = await setup();
    const manifest = createEmptyManifest("test.probe-trigger", "Probe Trigger");
    manifest.version = "1.0.0";
    manifest.platform.nodeRange = ">=22.23.2";
    manifest.pluginType = "declarative";
    manifest.configSchema = { type: "object", additionalProperties: true };

    const applied = await host.applyPlan(plan(host, manifest, {
      trigger: { id: "nightly", kind: "cron", displayName: "Nightly", cron: "0 9 * * *" }
    }), {
      clientRequestId: "probe-trigger",
      expectedGenerationId: host.generationId ?? "",
      actor: { kind: "user", id: "test" }
    });

    expect(applied.operation.application).toBe("applied");
    const probe = await host.probe("test.probe-trigger");
    expect(probe.checks.find((check) => check.id === "trigger:nightly")?.status).toBe("passed");
  });
});
