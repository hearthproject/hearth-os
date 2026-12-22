import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import {
  createEmptyManifest,
  type HearthPluginManifestV1,
  type PluginGenerationRequestV1,
  type TriggerContributionV1,
  type WorkflowContributionV1,
  type WorkflowStepV1
} from "@hearth/plugin-api";
import { PluginAutomationError, PluginAutomationService } from "./plugin-automations.ts";
import { PluginHost, defaultPluginProfile } from "./plugin-host.ts";
import { HearthService } from "./service.ts";
import { ensureKernelServices } from "./plugin-kernel-services.ts";
import { PluginTaskService } from "./plugin-task-service.ts";
import { TaskWorktreeService } from "./worktrees.ts";

const roots: Array<{ root: string; store: HearthStore; host: PluginHost; automations: PluginAutomationService }> = [];

afterEach(async () => {
  for (const item of roots.splice(0).reverse()) {
    await item.automations.stop();
    await item.host.close();
    item.store.close();
    rmSync(item.root, { recursive: true, force: true });
  }
});

function workflowStep(id: string, kind: WorkflowStepV1["kind"], config: WorkflowStepV1["config"]): WorkflowStepV1 {
  return {
    id,
    kind,
    config,
    dependsOn: [],
    timeoutMs: 10_000,
    retries: 0,
    concurrencyKey: null,
    idempotencyKey: null,
    missedRun: "run-once"
  };
}

function automationManifest(): HearthPluginManifestV1 {
  const manifest = createEmptyManifest("test.automation", "Automation test");
  manifest.platform.nodeRange = ">=22.23.2";
  const manual: Omit<TriggerContributionV1, "dryRun"> = {
    id: "manual-run",
    kind: "manual",
    displayName: "Manual run",
    configSchema: { type: "object", additionalProperties: true }
  };
  const webhook: Omit<TriggerContributionV1, "dryRun"> = {
    id: "webhook-run",
    kind: "webhook",
    displayName: "Webhook run",
    configSchema: { type: "object", additionalProperties: true }
  };
  const workflow: Omit<WorkflowContributionV1, "run"> = {
    id: "agent-workflow",
    displayName: "Agent workflow",
    steps: [workflowStep("agent-step", "agent", { prompt: "verify generation pinning", executorId: "native" })],
    inputSchema: { type: "object", additionalProperties: true },
    outputSchema: { type: "object", additionalProperties: true }
  };
  manifest.services.requires.push({ serviceId: "hearth.tasks", versionRange: "^1.0.0", optional: false });
  manifest.configSchema = {
    type: "object",
    properties: { automation: { type: "object" } },
    additionalProperties: true
  };
  manifest.contributions.triggers.push(manual, webhook);
  manifest.contributions.workflows.push(workflow);
  return manifest;
}

function request(manifest: HearthPluginManifestV1, base?: PluginGenerationRequestV1): PluginGenerationRequestV1 {
  const generated = base
    ? structuredClone(base)
    : { profile: defaultPluginProfile(), manifests: [], bundles: [] };
  generated.manifests.push(manifest);
  generated.profile.entries.push({
    id: manifest.id,
    pluginId: manifest.id,
    version: manifest.version,
    enabled: true,
    required: true,
    source: manifest.source,
    config: {
      automation: {
        projectId: "automation-project",
        triggers: [
          { id: "manual-run", workflowId: "agent-workflow", enabled: true },
          { id: "webhook-run", workflowId: "agent-workflow", enabled: true }
        ]
      }
    },
    patchOrigin: null
  });
  return generated;
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "hearth-plugin-automation-"));
  const store = new HearthStore(join(root, "hearth.sqlite"));
  const service = new HearthService(store);
  const repository = join(root, "repository");
  mkdirSync(repository, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repository, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repository });
  execFileSync("git", ["config", "user.name", "Hearth Test"], { cwd: repository });
  writeFileSync(join(repository, "README.md"), "# automation fixture\n", "utf-8");
  execFileSync("git", ["add", "README.md"], { cwd: repository });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repository, stdio: "ignore" });
  store.upsertLocalProject({
    id: "automation-project",
    name: "Automation fixture",
    path: repository,
    defaultBranch: "main",
    createdAt: "2026-12-11T00:00:00.000Z",
    updatedAt: "2026-12-11T00:00:00.000Z"
  });
  let tasks: PluginTaskService | null = null;
  const host = new PluginHost({
    store,
    dataDir: root,

    hearthVersion: "0.9.1",
    now: () => new Date("2026-12-11T00:00:00.000Z"),
    kernelServices: { service, tasks: () => tasks }
  });
  await host.initialize();
  tasks = new PluginTaskService({
    host,
    service,
    worktrees: new TaskWorktreeService(store, { workspaceRoot: join(root, "workspaces") }),
    schedulerAvailable: () => false,
    runtime: { kick: () => undefined, cancel: () => undefined }
  });
  const automationRequest = request(automationManifest(), ensureKernelServices(host.currentRequest));
  await host.changeRequest({
    request: automationRequest,
    originalRequest: "install automation fixture",
    clientRequestId: "install-automation-fixture",
    expectedGenerationId: host.generationId ?? "",
    actor: { kind: "user", id: "test" }
  });
  const automations = new PluginAutomationService({
    host,
    service,
    tasks: () => tasks,
    now: () => new Date("2026-12-11T00:00:00.000Z")
  });
  await automations.syncActiveGeneration();
  roots.push({ root, store, host, automations });
  return { host, store, service, automations };
}

describe("plugin automations", () => {
  it("persists manual triggers and reuses a client request id for one workflow run", async () => {
    const { automations } = await setup();
    const first = automations.fireManual("test.automation", "manual-run", { source: "test" }, "manual-request-1");
    const replay = automations.fireManual("test.automation", "manual-run", { source: "test" }, "manual-request-1");

    expect(replay.id).toBe(first.id);
    await automations.waitForIdle();
    expect(automations.getWorkflowRun(first.id)?.status).toBe("completed");
    expect(automations.listWorkflowRuns().filter((run) => run.idempotencyKey === "manual-request-1")).toHaveLength(1);
  });

  it("pins agent steps to the generation that accepted the trigger", async () => {
    const { host, service, automations } = await setup();
    const generationId = host.generationId!;
    const run = automations.fireManual("test.automation", "manual-run", {}, "manual-generation-pin");
    await automations.waitForIdle();

    const settled = automations.getWorkflowRun(run.id);
    expect(settled?.status).toBe("completed");
    expect(settled?.taskId).toBeTruthy();
    expect(service.requireTask(settled!.taskId!).generationId).toBe(generationId);
  });

  it("idempotently accepts webhook deliveries", async () => {
    const { automations } = await setup();
    const first = automations.fireWebhook("test.automation", "webhook-run", { event: 1 }, "delivery-1");
    const replay = automations.fireWebhook("test.automation", "webhook-run", { event: 2 }, "delivery-1");
    await automations.waitForIdle();

    expect(replay.id).toBe(first.id);
    expect(automations.getWorkflowRun(first.id)?.status).toBe("completed");
  });

  it("immediately disables new deliveries after the plugin leaves the active generation", async () => {
    const { host, automations } = await setup();
    await host.disable("test.automation", {
      clientRequestId: "disable-automation",
      expectedGenerationId: host.generationId ?? ""
    });
    await automations.syncActiveGeneration();

    expect(automations.listTriggers("test.automation").every((trigger) => !trigger.enabled)).toBe(true);
    expect(() => automations.fireManual("test.automation", "manual-run"))
      .toThrowError(expect.objectContaining<Partial<PluginAutomationError>>({ code: "TRIGGER_DISABLED" }));
  });
});
