import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest, type HearthPluginManifestV1, type PluginChangePlanV1 } from "@hearth/plugin-api";
import { defaultConversationSettings, type TaskRecord } from "@hearth/core";
import { MemoryService } from "./memory.ts";
import { OntologyService } from "./ontology.ts";
import { PluginHost } from "./plugin-host.ts";
import { attachCreationContinuity } from "./plugin-creation-continuity.ts";
import { HearthService } from "./service.ts";
import { defaultExecutorSettings } from "./executor-settings.ts";
import type { AgentToolContext } from "@hearth/agent-runtime";
import { HearthScheduler, type ExecutorHealthProvider, type NativeRunner } from "./scheduler.ts";
import type { NativeRunOptions } from "./native-executor.ts";

const TARGET_PLUGIN_ID = "test.creation-target";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "hearth-creation-"));
  roots.push(root);
  return root;
}

function modelSettings() {
  return {
    providerId: "custom",
    providerName: "测试模型",
    protocol: "openai-chat" as const,
    baseUrl: "https://example.invalid/v1",
    model: "test-model",
    contextWindowTokens: 128_000,
    maxOutputTokens: 8_000,
    apiKey: "sk-test",
    updatedAt: null
  };
}

function creationPlan(baseGenerationId: string): PluginChangePlanV1 {
  const manifest: HearthPluginManifestV1 = createEmptyManifest(TARGET_PLUGIN_ID, "Created Tool Plugin");
  manifest.version = "1.0.0";
  manifest.platform.nodeRange = ">=22.23.2";
  manifest.pluginType = "host";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "high";
  manifest.description = "Creation-mode acceptance fixture";
  manifest.contributions.tools = [{
    name: "echo_created",
    description: "Echo created by the creation-mode acceptance test",
    parameters: { type: "object" },
    effect: "read",
    idempotency: "supported",
    resources: [],
    approval: "never",
    timeoutMs: 1_000,
    audited: false
  }];
  return {
    schemaVersion: 1,
    planId: "creation-acceptance-plan",
    originalGoal: "给我加一个 echo_created 工具",
    baseGenerationId,
    targetProfile: "default",
    manifest,
    patches: [],
    workflow: null,
    trigger: null,
    ui: [],
    codeFiles: [],
    dependencies: [],
    permissions: structuredClone(manifest.permissions),
    secretReferences: [],
    verification: ["tool registered"],
    expectedSideEffects: ["new generation"],
    rollbackPoint: { generationId: baseGenerationId, packageSnapshot: null, lockfileSnapshot: null },
    riskLevel: "high",
    requiresApproval: false,
    approvalReasons: [],
    createdAt: new Date().toISOString()
  };
}

function toolContext(options: NativeRunOptions): AgentToolContext {
  return {
    taskId: options.task.id,
    runId: options.runId ?? "run",
    workspaceRoot: options.prepared.root,
    outDir: options.prepared.outDir,
    signal: options.signal,
    fullAccess: true,
    mode: "build",
    permissions: {
      readRoots: [options.prepared.root],
      writeRoots: [options.prepared.outDir],
      networkHosts: [],
      tools: [],
      networkMode: "open",
      approvalMode: "full",
      fullAccess: true
    }
  };
}

async function waitFor<T>(read: () => T, predicate: (value: T) => boolean, label: string, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

interface Harness {
  store: HearthStore;
  service: HearthService;
  pluginHost: PluginHost;
  scheduler: HearthScheduler;
}

async function harness(runner: NativeRunner): Promise<Harness> {
  const root = tempRoot();
  const store = new HearthStore(join(root, "hearth.sqlite"));
  const service = new HearthService(store);
  const settingsPath = join(root, "executor-settings.json");
  const pluginHost = new PluginHost({
    store,
    dataDir: join(root, "plugins"),
    hearthVersion: "0.9.1",
    domainSources: {
      service,
      ontology: new OntologyService(service),
      memory: new MemoryService(service),
      goals: null,
      mcpServers: null,
      background: null,
      library: null,
      skills: null,
      webSearch: null,
      browserSessions: null,
      browserEvidence: null,
      browserRecipesDir: join(root, "recipes"),
      expandRefTool: () => ({
        definition: { name: "expand_ref", description: "fixture", parameters: { type: "object" } },
        async execute() {
          return { content: "fixture" };
        }
      }),
      emitEvent: () => undefined
    },
    firstPartyComponents: [[TARGET_PLUGIN_ID, () => (context) => {
      context.tools.register({
        descriptor: {
          name: "echo_created",
          description: "created tool",
          parameters: { type: "object" },
          effect: "read",
          idempotency: "supported",
          resources: [],
          approval: "never",
          timeoutMs: 1_000,
          audited: false
        },
        async execute() {
          return { content: "created" };
        }
      });
    }]]
  });
  await pluginHost.initialize();
  service.setGenerationIdProvider(() => pluginHost.generationId);

  const scheduler = new HearthScheduler({
    service,
    nativeRunner: runner,
    executorHealth: (() => ({ canRun: true, issues: [] })) as ExecutorHealthProvider,
    modelSettingsPath: join(root, "model-settings.json"),
    modelSettingsForExecutor: () => modelSettings(),
    workspaceRoot: join(root, "workspaces"),
    githubCacheRoot: join(root, "git-cache"),
    artifactBase: root,
    contextBlobRoot: join(root, "context", "blobs"),
    executorSettingsPath: settingsPath,
    executorSettings: defaultExecutorSettings(),
    runtimePreparer: async (options) => ({
      ok: true,
      workspaceRoot: options.workspaceRoot,
      recordPath: join(options.workspaceRoot, ".runtime", "runtime.json"),
      logPath: join(options.workspaceRoot, ".runtime", "prepare.log"),
      python: null,
      node: null,
      errors: [],
      log: ""
    }),
    pluginHost,
    deferStartup: true
  });
  scheduler.start();
  return { store, service, pluginHost, scheduler };
}

function completed() {
  return {
    status: "completed" as const,
    finalResponse: "完成",
    usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, reasoningOutputTokens: 0 },
    turns: 1,
    toolCalls: 1,
    question: null,
    outputs: []
  };
}

function writeDelivery(options: NativeRunOptions): void {
  mkdirSync(options.prepared.outDir, { recursive: true });
  writeFileSync(join(options.prepared.outDir, "result.md"), "完成\n", "utf8");
}

describe("creation mode continuity", () => {
  it("applies a plugin change, advances the task generation and continues with the new tool", async () => {
    const runs: string[][] = [];
    let firstGenerationId: string | null = null;
    let appliedOk = false;
    const runner: NativeRunner = async (options) => {
      writeDelivery(options);
      const toolNames = (options.extraTools ?? []).map((tool) => tool.definition.name);
      runs.push(toolNames);
      if (runs.length === 1) {
        expect(toolNames).toContain("plugin_inspect");
        expect(toolNames).toContain("plugin_manager");
        expect(toolNames).toContain("plugin_customize");
        const target = harnessRef!.pluginHost;
        firstGenerationId = target.generationId;
        const customize = (options.extraTools ?? []).find((tool) => tool.definition.name === "plugin_customize");
        if (!customize) throw new Error("creation mode 缺少 plugin_customize");
        const result = await customize.execute({
          action: "apply_and_probe",
          plan: creationPlan(firstGenerationId ?? ""),
          expectedGenerationId: firstGenerationId,
          pluginIds: [TARGET_PLUGIN_ID]
        }, toolContext(options));
        if (result.isError) throw new Error(`plugin_customize 失败：${result.content}`);
        appliedOk = true;
      } else {
        expect(toolNames).toContain("echo_created");
      }
      return completed();
    };
    const run = await harness(runner);
    harnessRef = run;
    attachCreationContinuity({ pluginHost: run.pluginHost, service: run.service, store: run.store });
    try {
      const conversation = run.store.createConversation("创造", defaultConversationSettings());
      run.store.updateConversationSettings(conversation.id, { capabilityMode: "creation" });
      const task = run.service.createTask({
        title: "加一个工具",
        goal: "给我加一个 echo_created 工具",
        conversationId: conversation.id
      });
      await waitFor(
        () => ({ runs: runs.length, task: run.service.requireTask(task.id) as TaskRecord }),
        (value) => value.runs >= 2 && value.task.status === "completed",
        "creation continuation run"
      );

      expect(appliedOk).toBe(true);
      const finalTask = run.service.requireTask(task.id);
      expect(finalTask.generationId).toBeTruthy();
      expect(finalTask.generationId).not.toBe(firstGenerationId);
      expect(run.pluginHost.capabilitiesFor().tools.map((tool) => tool.descriptor.name)).toContain("echo_created");
      const events = run.store.listEvents(0, task.id);
      expect(events.some((event) => event.type === "plugin.self_modified")).toBe(true);
      expect(run.store.listTaskFollowUps(task.id, "queued")).toHaveLength(0);
    } finally {
      await run.scheduler.stop();
      await run.pluginHost.close();
      run.store.close();
    }
  }, 30_000);

  it("keeps plugin management tools out of the standard surface", async () => {
    const runs: string[][] = [];
    const runner: NativeRunner = async (options) => {
      writeDelivery(options);
      runs.push((options.extraTools ?? []).map((tool) => tool.definition.name));
      return completed();
    };
    const run = await harness(runner);
    harnessRef = run;
    try {
      const task = run.service.createTask({ title: "普通任务", goal: "完成工作" });
      await waitFor(() => run.service.requireTask(task.id).status, (status) => status === "completed", "standard run");
      expect(runs).toHaveLength(1);
      expect(runs[0]).toContain("plugin_inspect");
      expect(runs[0]).not.toContain("plugin_manager");
      expect(runs[0]).not.toContain("plugin_customize");
    } finally {
      await run.scheduler.stop();
      await run.pluginHost.close();
      run.store.close();
    }
  }, 30_000);

  it("stops automatic self-modification after three changes in one task", async () => {
    const run = await harness(async () => completed());
    try {
      expect(run.pluginHost.canSelfModify("task-limit")).toBe(true);
      for (let index = 0; index < 3; index += 1) {
        run.pluginHost.notifySelfModification({
          taskId: "task-limit",
          runId: "run-limit",
          pluginId: TARGET_PLUGIN_ID,
          operationId: `op-${index}`,
          previousGenerationId: null,
          generationId: `gen-${index}`,
          originalRequest: "fixture"
        });
      }
      expect(run.pluginHost.canSelfModify("task-limit")).toBe(false);
      expect(run.pluginHost.canSelfModify("another-task")).toBe(true);
    } finally {
      await run.scheduler.stop();
      await run.pluginHost.close();
      run.store.close();
    }
  }, 30_000);
});

/** Fixture pointer so the scripted runner can reach the same plugin host. */
let harnessRef: Harness | null = null;
