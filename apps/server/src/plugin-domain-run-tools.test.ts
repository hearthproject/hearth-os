import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import type { McpServerView } from "@hearth/core";
import type { RunToolFactoryContextV1 } from "@hearth/plugin-api";
import type { GoalService } from "./goals.ts";
import type { BackgroundToolService } from "./background-tools.ts";
import type { McpToolProvider } from "./mcp-tools.ts";
import type { DomainToolSources } from "./plugin-domain-tools.ts";
import { PluginHost } from "./plugin-host.ts";
import { createRunToolAgentTools } from "./plugin-domain-run-tools.ts";
import { HearthService } from "./service.ts";
import { registerPluginRunScope, setPluginRunScopeSubagents } from "./plugin-run-scope.ts";
import type { SubagentTaskManager } from "./subagent-manager.ts";

const roots: Array<{ root: string; store: HearthStore; host: PluginHost }> = [];

afterEach(async () => {
  for (const item of roots.splice(0).reverse()) {
    await item.host.close();
    item.store.close();
    rmSync(item.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function mcpProvider(): McpToolProvider {
  const server = {
    id: "srv",
    name: "Fixture MCP",
    enabled: true,
    status: "ready",
    tools: [{ name: "echo", description: "Echo input", inputSchema: { type: "object" } }],
    error: null,
    lastProbeAt: null
  } as unknown as McpServerView;
  return {
    list: () => [server],
    callTool: async () => ({ content: "pong", isError: false })
  };
}

function sources(input: { service: HearthService; mcpServers?: DomainToolSources["mcpServers"] }): DomainToolSources {
  return {
    service: input.service,
    ontology: {} as DomainToolSources["ontology"],
    memory: {} as DomainToolSources["memory"],
    goals: {} as GoalService,
    mcpServers: input.mcpServers ?? null,
    background: {} as BackgroundToolService,
    library: null,
    skills: null,
    webSearch: null,
    browserSessions: null,
    browserEvidence: null,
    browserRecipesDir: "recipes",
    expandRefTool: () => ({
      definition: { name: "expand_ref", description: "fixture", parameters: { type: "object" } },
      async execute() {
        return { content: "fixture" };
      }
    }),
    emitEvent: () => undefined
  };
}

async function setup(options: { mcp?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "hearth-run-tools-"));
  const store = new HearthStore(join(root, "hearth.sqlite"));
  const service = new HearthService(store);
  const host = new PluginHost({
    store,
    dataDir: root,
    hearthVersion: "0.9.1",
    domainSources: sources({ service, mcpServers: options.mcp ? mcpProvider() : null })
  });
  roots.push({ root, store, host });
  await host.initialize();
  return { host, store, service, root };
}

function context(input: {
  runId: string;
  taskId: string;
  goalId?: string | null;
  mcpServerIds?: string[];
  agentMode?: "single" | "team";
}): RunToolFactoryContextV1 {
  return {
    generationId: "gen-fixture",
    runId: input.runId,
    taskId: input.taskId,
    task: {},
    outDir: join(tmpdir(), "hearth-run-tools-out"),
    goalId: input.goalId ?? null,
    mode: "build",
    executorId: "native",
    agentMode: input.agentMode ?? "team",
    mcpServerIds: input.mcpServerIds ?? [],
    signal: AbortSignal.timeout(5_000)
  };
}

describe("run-scoped domain tools", () => {
  it("declares goals, mcp and jobs factories in the generation", async () => {
    const { host } = await setup();
    const declared = host.generation?.contributions.runTools.map((item) => item.id) ?? [];
    expect(declared).toEqual(expect.arrayContaining(["goals", "mcp", "jobs"]));
    const runtime = host.capabilitiesFor().runToolEntries.map((entry) => entry.contribution.id);
    expect(runtime).toEqual(expect.arrayContaining(["goals", "mcp", "jobs"]));
  });

  it("materializes goal tools only when the run has a goal", async () => {
    const { host, service } = await setup();
    const task = service.createTask({ title: "goal task", goal: "finish the goal", goalId: "goal_1" });
    registerPluginRunScope({
      runId: "run-goals",
      taskId: task.id,
      generationId: host.generationId,
      task,
      outDir: join(tmpdir(), "hearth-run-tools-out"),
      goalId: "goal_1"
    });

    const withGoal = await createRunToolAgentTools(host, host.generationId, context({
      runId: "run-goals",
      taskId: task.id,
      goalId: "goal_1"
    }));
    expect(withGoal.map((tool) => tool.definition.name)).toEqual(expect.arrayContaining(["get_goal", "update_goal"]));

    const withoutGoal = await createRunToolAgentTools(host, host.generationId, context({
      runId: "run-goals",
      taskId: task.id
    }));
    expect(withoutGoal.map((tool) => tool.definition.name)).not.toContain("get_goal");
  });

  it("respects the task's MCP server selection", async () => {
    const { host, service } = await setup({ mcp: true });
    const task = service.createTask({ title: "mcp task", goal: "call the tool" });
    registerPluginRunScope({
      runId: "run-mcp",
      taskId: task.id,
      generationId: host.generationId,
      task,
      outDir: join(tmpdir(), "hearth-run-tools-out"),
      mcpServerIds: ["srv"]
    });

    const selected = await createRunToolAgentTools(host, host.generationId, context({
      runId: "run-mcp",
      taskId: task.id,
      mcpServerIds: ["srv"]
    }));
    expect(selected.map((tool) => tool.definition.name)).toContain("mcp__srv__echo");

    const unselected = await createRunToolAgentTools(host, host.generationId, context({
      runId: "run-mcp",
      taskId: task.id
    }));
    expect(unselected.map((tool) => tool.definition.name)).not.toContain("mcp__srv__echo");
  });

  it("exposes delegation tools only for team runs with a prepared manager", async () => {
    const { host, service } = await setup();
    const task = service.createTask({ title: "team task", goal: "delegate work" });
    registerPluginRunScope({
      runId: "run-team",
      taskId: task.id,
      generationId: host.generationId,
      task,
      outDir: join(tmpdir(), "hearth-run-tools-out")
    });
    const delegateTool = {
      definition: { name: "agent", description: "delegate", parameters: { type: "object" } },
      async execute() {
        return { content: "delegated" };
      }
    } as const;
    const statusTool = {
      definition: { name: "agent_status", description: "status", parameters: { type: "object" } },
      async execute() {
        return { content: "status" };
      }
    } as const;
    setPluginRunScopeSubagents("run-team", {
      manager: {} as SubagentTaskManager,
      lifecycleTools: () => [statusTool],
      delegationTool: () => delegateTool
    });

    const teamTools = await createRunToolAgentTools(host, host.generationId, context({
      runId: "run-team",
      taskId: task.id,
      agentMode: "team"
    }));
    expect(teamTools.map((tool) => tool.definition.name)).toEqual(expect.arrayContaining(["agent", "agent_status"]));

    const singleTools = await createRunToolAgentTools(host, host.generationId, context({
      runId: "run-team",
      taskId: task.id,
      agentMode: "single"
    }));
    expect(singleTools.map((tool) => tool.definition.name)).not.toContain("agent");
  });

  it("reports a failing factory without dropping the other domains", async () => {
    const failing = mcpProvider();
    failing.list = () => {
      throw new Error("mcp registry unavailable");
    };
    const root = mkdtempSync(join(tmpdir(), "hearth-run-tools-fail-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const service = new HearthService(store);
    const host = new PluginHost({
      store,
      dataDir: root,
      hearthVersion: "0.9.1",
      domainSources: sources({ service, mcpServers: failing })
    });
    roots.push({ root, store, host });
    await host.initialize();
    const task = service.createTask({ title: "goal task", goal: "keep going", goalId: "goal_2" });
    registerPluginRunScope({
      runId: "run-fail",
      taskId: task.id,
      generationId: host.generationId,
      task,
      outDir: join(tmpdir(), "hearth-run-tools-out"),
      goalId: "goal_2"
    });

    const errors: string[] = [];
    const tools = await createRunToolAgentTools(host, host.generationId, context({
      runId: "run-fail",
      taskId: task.id,
      goalId: "goal_2",
      mcpServerIds: ["srv"]
    }), (error) => errors.push(`${error.domain}:${error.message}`));

    expect(errors.some((entry) => entry.startsWith("mcp:"))).toBe(true);
    expect(tools.map((tool) => tool.definition.name)).toEqual(expect.arrayContaining(["get_goal", "job_list"]));
  });
});
