import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import type { AgentTool } from "@hearth/agent-runtime";
import type { HearthService } from "./service.ts";
import type { OntologyService } from "./ontology.ts";
import type { MemoryService } from "./memory.ts";
import type { LibraryService } from "./library/service.ts";
import type { SkillService } from "./skills/service.ts";
import type { WebSearchService } from "./web-search.ts";
import type { BrowserSessionManager } from "./browser-session.ts";
import type { BrowserEvidenceStore } from "./browser-evidence.ts";
import {
  GENERATION_TOOL_DOMAINS,
  domainToolDescriptors,
  domainTools,
  type DomainToolSources
} from "./plugin-domain-tools.ts";
import { PluginHost } from "./plugin-host.ts";
import { pluginRunScopeCount, pluginRunScopeFor, registerPluginRunScope, releasePluginRunScopesForTask } from "./plugin-run-scope.ts";

const roots: Array<{ root: string; store: HearthStore; host?: PluginHost }> = [];

afterEach(async () => {
  for (const item of roots.splice(0).reverse()) {
    await item.host?.close();
    item.store.close();
    rmSync(item.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function stubTool(name: string): AgentTool {
  return {
    definition: { name, description: `${name} stub`, parameters: { type: "object" } },
    async execute() {
      return { content: `${name} ok` };
    }
  };
}

function sources(): DomainToolSources {
  return {
    service: {} as HearthService,
    ontology: {} as OntologyService,
    memory: {} as MemoryService,
    goals: null,
    mcpServers: null,
    background: null,
    library: {} as LibraryService,
    skills: {} as SkillService,
    webSearch: {
      view: () => ({ enabled: false }),
      tool: () => stubTool("web_search")
    } as unknown as WebSearchService,
    browserSessions: {} as BrowserSessionManager,
    browserEvidence: {} as BrowserEvidenceStore,
    browserRecipesDir: "recipes",
    expandRefTool: (packId) => stubTool(`expand_ref:${packId}`),
    emitEvent: () => undefined
  };
}

async function setup(withSources = true) {
  const root = mkdtempSync(join(tmpdir(), "hearth-domain-tools-"));
  const store = new HearthStore(join(root, "hearth.sqlite"));
  const host = new PluginHost({
    store,
    dataDir: root,
    mode: "plugin",
    hearthVersion: "0.9.1",
    ...(withSources ? { domainSources: sources() } : {})
  });
  roots.push({ root, store, host });
  await host.initialize();
  return { host, root };
}

describe("generation domain tools", () => {
  it("enumerates JSON-safe descriptors for every generation domain", () => {
    const toolSources = sources();
    for (const domain of GENERATION_TOOL_DOMAINS) {
      const tools = domainTools(domain, toolSources);
      expect(tools.length).toBeGreaterThan(0);
      const descriptors = domainToolDescriptors(domain, toolSources);
      expect(descriptors.length).toBe(tools.length);
      for (const descriptor of descriptors) {
        expect(typeof descriptor.name).toBe("string");
        expect("enabled" in descriptor).toBe(false);
        expect("effectForArgs" in descriptor).toBe(false);
        expect("requiresRunScope" in descriptor).toBe(false);
      }
      expect(() => JSON.stringify(descriptors)).not.toThrow();
    }
  });

  it("registers domain tools through the pinned generation and removes them when the plugin is disabled", async () => {
    const { host } = await setup();
    const toolNames = () => host.capabilitiesFor().tools.map((tool) => tool.descriptor.name);
    expect(toolNames()).toEqual(expect.arrayContaining(["library_search", "load_skill", "get_entity", "propose_memory"]));

    const pinned = host.generationId;
    expect(pinned).toBeTruthy();
    const disabled = await host.disable("hearth.domain.library", {
      clientRequestId: "disable-library-domain",
      expectedGenerationId: pinned!
    });
    expect(disabled.operation.application).toBe("applied");
    expect(toolNames()).not.toContain("library_search");
    expect(toolNames()).toContain("load_skill");
  });

  it("reports RUN_SCOPE_MISSING when a scoped domain tool runs without a run scope", async () => {
    const { host } = await setup();
    const entry = host.capabilitiesFor().toolEntries.find((item) => item.contribution.descriptor.name === "propose_memory");
    expect(entry).toBeTruthy();
    const result = await entry!.contribution.execute({}, {
      taskId: null,
      runId: null,
      generationId: host.generationId ?? "",
      signal: AbortSignal.timeout(1_000),
      workspaceRoot: process.cwd(),
      outDir: process.cwd(),
      goalRoot: null,
      fullAccess: false,
      mode: "build",
      permissions: {
        readRoots: [],
        writeRoots: [],
        networkHosts: [],
        tools: [],
        approvalMode: "full",
        networkMode: "deny",
        fullAccess: false
      }
    });
    expect(result.isError).toBe(true);
    expect(result.error?.code).toBe("RUN_SCOPE_MISSING");
  });

  it("keeps manifest declarations empty when the host wires no domain services", async () => {
    const { host } = await setup(false);
    const names = host.capabilitiesFor().tools.map((tool) => tool.descriptor.name);
    expect(names).toEqual(expect.not.arrayContaining(["library_search", "propose_memory", "load_skill", "get_entity"]));
    const manifests = host.currentRequest.manifests.filter((manifest) => manifest.id.startsWith("hearth.domain."));
    expect(manifests.length).toBeGreaterThan(0);
    for (const manifest of manifests) expect(manifest.contributions.tools).toHaveLength(0);
  });
});

describe("plugin run scope", () => {
  const task = {
    id: "task-scope",
    title: "scope",
    goal: "scope goal",
    status: "running"
  } as never;

  it("resolves by run id and falls back to the latest run of the task", () => {
    const before = pluginRunScopeCount();
    const release = registerPluginRunScope({
      runId: "run-scope-1",
      taskId: "task-scope",
      generationId: "gen-1",
      task,
      outDir: "/tmp/out",
      contextPackId: "pack-1"
    });
    expect(pluginRunScopeFor({ runId: "run-scope-1" })?.contextPackId).toBe("pack-1");
    expect(pluginRunScopeFor({ taskId: "task-scope" })?.runId).toBe("run-scope-1");
    expect(pluginRunScopeCount()).toBe(before + 1);
    releasePluginRunScopesForTask("task-scope");
    expect(pluginRunScopeFor({ runId: "run-scope-1" })).toBeNull();
    expect(pluginRunScopeFor({ taskId: "task-scope" })).toBeNull();
    release();
  });
});
