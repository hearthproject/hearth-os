import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest, type HearthPluginManifestV1, type ModeContributionV1, type PluginChangePlanV1 } from "@hearth/plugin-api";
import { defaultConversationSettings } from "@hearth/core";
import { PluginHost } from "./plugin-host.ts";
import { HearthService } from "./service.ts";
import { CREATION_PROMPT_ID, MODE_CREATION_PLUGIN_ID, MODE_STANDARD_PLUGIN_ID } from "./plugin-modes.ts";
import { composePluginPromptContributions, createPluginAgentTools } from "./plugin-tools.ts";
import type { FirstPartyComponentOverrides } from "./plugin-first-party-components.ts";

const roots: Array<{ root: string; store: HearthStore; host: PluginHost }> = [];

afterEach(async () => {
  for (const item of roots.splice(0).reverse()) {
    await item.host.close();
    item.store.close();
    rmSync(item.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const PLUGIN_ID = "test.mode-plugin";

const mode = (input: Partial<ModeContributionV1> & Pick<ModeContributionV1, "id">): ModeContributionV1 => ({
  displayName: input.id,
  description: `${input.id} mode`,
  promptSectionIds: null,
  toolPolicy: { include: null, exclude: [] },
  selfModification: false,
  riskLevel: "low",
  ...input
});

function manifest(): HearthPluginManifestV1 {
  const value = createEmptyManifest(PLUGIN_ID, "Mode Fixture");
  value.version = "1.0.0";
  value.platform.nodeRange = ">=22.23.2";
  value.pluginType = "host";
  value.permissions.hostCode = true;
  value.configSchema = { type: "object", additionalProperties: true };
  value.contributions.tools = [
    {
      name: "alpha",
      description: "alpha tool",
      parameters: { type: "object" },
      effect: "read",
      idempotency: "supported",
      resources: [],
      approval: "never",
      timeoutMs: 1_000,
      audited: false
    },
    {
      name: "beta",
      description: "beta tool",
      parameters: { type: "object" },
      effect: "write",
      idempotency: "not-supported",
      resources: [],
      approval: "policy",
      timeoutMs: 1_000,
      audited: true
    }
  ];
  value.contributions.prompts = [
    { id: "prompt-alpha", title: "Alpha", priority: 10, scope: "global", characterBudget: 1_000, dependsOn: [] },
    { id: "prompt-beta", title: "Beta", priority: 5, scope: "global", characterBudget: 1_000, dependsOn: [] }
  ];
  value.contributions.modes = [
    { id: "fixture-standard", displayName: "标准夹具", description: "standard fixture", selfModification: false, riskLevel: "low" },
    { id: "fixture-creation", displayName: "创造夹具", description: "creation fixture", selfModification: true, riskLevel: "medium" }
  ];
  return value;
}

function componentOverrides(): FirstPartyComponentOverrides {
  return [[PLUGIN_ID, () => (context) => {
    context.modes.register(mode({ id: "fixture-standard", promptSectionIds: ["prompt-alpha"] }));
    context.modes.register(mode({
      id: "fixture-creation",
      selfModification: true,
      promptSectionIds: ["prompt-alpha", "prompt-beta"],
      toolPolicy: { include: ["alpha", "beta"], exclude: ["beta"] }
    }));
    for (const name of ["alpha", "beta"]) {
      context.tools.register({
        descriptor: {
          name,
          description: `${name} tool`,
          parameters: { type: "object" },
          effect: name === "alpha" ? "read" : "write",
          idempotency: "supported",
          resources: [],
          approval: "never",
          timeoutMs: 1_000,
          audited: false
        },
        async execute() {
          return { content: name };
        }
      });
    }
    context.prompts.register({
      id: "prompt-alpha",
      title: "Alpha",
      priority: 10,
      scope: "global",
      characterBudget: 1_000,
      dependsOn: [],
      compose: () => "alpha prompt"
    });
    context.prompts.register({
      id: "prompt-beta",
      title: "Beta",
      priority: 5,
      scope: "global",
      characterBudget: 1_000,
      dependsOn: [],
      compose: () => "beta prompt"
    });
  }]];
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "hearth-plugin-modes-"));
  const store = new HearthStore(join(root, "hearth.sqlite"));
  const host = new PluginHost({
    store,
    dataDir: root,
    hearthVersion: "0.9.1",
    firstPartyComponents: componentOverrides()
  });
  roots.push({ root, store, host });
  await host.initialize();

  const plan: PluginChangePlanV1 = {
    schemaVersion: 1,
    planId: "mode-fixture-plan",
    originalGoal: "install mode fixture",
    baseGenerationId: host.generationId ?? "",
    targetProfile: host.currentRequest.profile.name,
    manifest: manifest(),
    patches: [],
    workflow: null,
    trigger: null,
    ui: [],
    codeFiles: [],
    dependencies: [],
    permissions: structuredClone(manifest().permissions),
    secretReferences: [],
    verification: ["mode registration"],
    expectedSideEffects: [],
    rollbackPoint: { generationId: host.generationId ?? "", packageSnapshot: null, lockfileSnapshot: null },
    riskLevel: "high",
    requiresApproval: false,
    approvalReasons: [],
    createdAt: "2026-12-15T00:00:00.000Z"
  };
  const applied = await host.applyPlan(plan, {
    clientRequestId: "mode-fixture",
    expectedGenerationId: host.generationId ?? "",
    actor: { kind: "user", id: "test" }
  });
  expect(applied.operation.application).toBe("applied");
  return { host, store };
}

describe("mode contributions", () => {
  it("installs the standard and creation mode plugins by default", async () => {
    const { host } = await setup();
    const entries = host.capabilitiesFor().modeEntries;
    expect(entries.map((entry) => entry.contribution.id)).toEqual(expect.arrayContaining(["standard", "creation"]));
    expect(entries.find((entry) => entry.contribution.id === "creation")?.contribution.selfModification).toBe(true);
    expect(host.capabilitiesFor().prompts.some((prompt) => prompt.id === CREATION_PROMPT_ID)).toBe(true);
    const pluginIds = new Set(host.generation?.entries.map((entry) => entry.pluginId) ?? []);
    expect(pluginIds.has(MODE_STANDARD_PLUGIN_ID)).toBe(true);
    expect(pluginIds.has(MODE_CREATION_PLUGIN_ID)).toBe(true);
  });

  it("stores the conversation capability mode on new tasks", async () => {
    const { host, store } = await setup();
    const service = new HearthService(store);
    service.setGenerationIdProvider(() => host.generationId);
    const conversation = store.createConversation("mode", defaultConversationSettings());
    store.updateConversationSettings(conversation.id, { capabilityMode: "creation" });

    const created = service.createTask({ title: "创造", goal: "改造自己", conversationId: conversation.id });
    expect(created.capabilityMode).toBe("creation");
    const plain = service.createTask({ title: "普通", goal: "完成工作" });
    expect(plain.capabilityMode).toBe("standard");
    expect(service.updateTask(created.id, { capabilityMode: "standard" }).capabilityMode).toBe("standard");
  });

  it("exposes JSON-safe mode descriptors in the generation", async () => {
    const { host } = await setup();
    const declared = host.generation?.contributions.modes.map((item) => item.id) ?? [];
    expect(declared).toEqual(expect.arrayContaining(["fixture-standard", "fixture-creation"]));
    const runtime = host.capabilitiesFor().modeEntries.map((entry) => entry.contribution.id);
    expect(runtime).toEqual(expect.arrayContaining(["fixture-standard", "fixture-creation"]));
    expect(() => JSON.stringify(host.generation?.contributions.modes)).not.toThrow();
  });

  it("filters the tool surface and self-modification tools by mode", async () => {
    const { host } = await setup();
    const generationId = host.generationId;
    const names = (modeId: string | null) => createPluginAgentTools(host, generationId, undefined, modeId)
      .map((tool) => tool.definition.name);

    const standard = names("fixture-standard");
    expect(standard).toEqual(expect.arrayContaining(["alpha", "beta"]));
    expect(standard).toContain("plugin_inspect");
    expect(standard).not.toContain("plugin_manager");
    expect(standard).not.toContain("plugin_customize");

    const creation = names("fixture-creation");
    expect(creation).toContain("alpha");
    expect(creation).not.toContain("beta");
    expect(creation).toContain("plugin_manager");
    expect(creation).toContain("plugin_customize");

    // Unknown mode ids keep the unfiltered host surface.
    expect(names("does-not-exist")).toEqual(expect.arrayContaining(["alpha", "beta", "plugin_manager"]));
  });

  it("filters prompt sections by the mode allowlist", async () => {
    const { host } = await setup();
    const generationId = host.generationId;
    const compose = (modeId: string) => composePluginPromptContributions({
      host,
      taskGenerationId: generationId,
      taskId: null,
      conversationId: null,
      workspaceRoot: null,
      scope: "task",
      modeId
    });

    expect((await compose("fixture-standard")).map((section) => section.id)).toEqual(["prompt-alpha"]);
    expect((await compose("fixture-creation")).map((section) => section.id)).toEqual(expect.arrayContaining(["prompt-alpha", "prompt-beta"]));
  });
});
