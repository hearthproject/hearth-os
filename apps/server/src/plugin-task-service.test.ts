import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest, type HearthPluginManifestV1 } from "@hearth/plugin-api";
import type { PluginHost } from "./plugin-host.ts";
import { HearthService } from "./service.ts";
import { PluginTaskService, PluginTaskServiceError } from "./plugin-task-service.ts";
import { TaskWorktreeService } from "./worktrees.ts";

interface Fixture {
  root: string;
  store: HearthStore;
  service: HearthService;
  tasks: PluginTaskService;
  projectId: string;
  repository: string;
}

const fixtures: Fixture[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0).reverse()) {
    fixture.store.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

function pluginManifest(pluginId: string): HearthPluginManifestV1 {
  const manifest = createEmptyManifest(pluginId, pluginId);
  manifest.pluginType = "worker";
  manifest.services.requires.push({ serviceId: "hearth.tasks", versionRange: "^1.0.0", optional: false });
  return manifest;
}

function setup(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "hearth-plugin-tasks-"));
  const repository = join(root, "repository");
  mkdirSync(repository, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repository, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repository });
  execFileSync("git", ["config", "user.name", "Hearth Test"], { cwd: repository });
  writeFileSync(join(repository, "README.md"), "# fixture\n", "utf-8");
  execFileSync("git", ["add", "README.md"], { cwd: repository });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repository, stdio: "ignore" });

  const store = new HearthStore(join(root, "hearth.sqlite"));
  const service = new HearthService(store);
  const first = pluginManifest("test.maintainer");
  const second = pluginManifest("other.maintainer");
  const generationId = "gen_tasks_test";
  const host = {
    capabilitiesFor: (requested: string) => ({
      generationId: requested,
      modeEntries: [{ contribution: { id: "standard" } }]
    }),
    manager: {
      generations: () => [{
        generationId,
        entries: [
          { pluginId: first.id, enabled: true, activation: "active", manifest: first },
          { pluginId: second.id, enabled: true, activation: "active", manifest: second }
        ]
      }]
    }
  } as unknown as PluginHost;
  const projectId = "project-maintainer";
  store.upsertLocalProject({
    id: projectId,
    name: "Maintainer fixture",
    path: repository,
    defaultBranch: "main",
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:00:00.000Z"
  });
  const tasks = new PluginTaskService({
    host,
    service,
    worktrees: new TaskWorktreeService(store, { workspaceRoot: join(root, "workspaces") }),
    schedulerAvailable: () => false,
    runtime: { kick: () => undefined, cancel: () => undefined }
  });
  const fixture = { root, store, service, tasks, projectId, repository };
  fixtures.push(fixture);
  return fixture;
}

function caller(pluginId = "test.maintainer", generationId = "gen_tasks_test") {
  return { caller: { pluginId, generationId } };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    clientRequestId: "request-1",
    projectId: "project-maintainer",
    title: "Fix maintenance failure",
    goal: "Reproduce and fix the failing maintenance check",
    requestedProfile: "workspace" as const,
    ...overrides
  };
}

describe("PluginTaskService", () => {
  it("defaults to workspace, keeps a project worktree, and never infers network from text", async () => {
    const fixture = setup();
    const result = await fixture.tasks.create(input({ networkHosts: undefined, goal: "Inspect https://github.com/JasonBuildAI/hearth-os then fix" }), caller());
    const task = fixture.service.requireTask(result.task.id);

    expect(task.permissions?.profile).toBe("workspace");
    expect(task.permissions?.approvalMode).toBe("workspace");
    expect(task.permissions?.fullAccess).toBe(false);
    expect(task.permissions?.writeRoots).toEqual([fixture.repository]);
    expect(task.permissions?.networkMode).toBe("deny");
    expect(task.permissions?.networkHosts).toEqual([]);
    expect(result.task.worktree?.branch).toBe(`hearth/${task.id}`);
    expect(fixture.store.getTaskWorktree(task.id)?.branch).toBe(`hearth/${task.id}`);
  });

  it("preserves read-only and applies an explicit workspace network allowlist", async () => {
    const fixture = setup();
    const readOnly = await fixture.tasks.create(input({
      clientRequestId: "request-read-only",
      requestedProfile: "read-only"
    }), caller());
    const readOnlyTask = fixture.service.requireTask(readOnly.task.id);
    expect(readOnlyTask.permissions?.profile).toBe("read-only");
    expect(readOnlyTask.permissions?.writeRoots).toEqual([]);
    expect(readOnlyTask.permissions?.networkMode).toBe("deny");

    const networked = await fixture.tasks.create(input({
      clientRequestId: "request-workspace-network",
      networkHosts: ["api.github.com"]
    }), caller());
    const networkedTask = fixture.service.requireTask(networked.task.id);
    expect(networkedTask.permissions?.profile).toBe("workspace");
    expect(networkedTask.permissions?.networkMode).toBe("allowlist");
    expect(networkedTask.permissions?.networkHosts).toEqual(["api.github.com"]);
  });

  it.each([
    ["trusted", { requestedProfile: "trusted" }],
    ["danger", { requestedProfile: "danger" }],
    ["fullAccess", { fullAccess: true }],
    ["permissions", { permissions: { fullAccess: true } }],
    ["pluginId", { pluginId: "other.maintainer" }],
    ["caller", { caller: { pluginId: "other.maintainer" } }]
  ])("rejects the reserved or elevated field %s", async (_label, overrides) => {
    const fixture = setup();
    await expect(fixture.tasks.create(input(overrides), caller()))
      .rejects.toMatchObject({ code: expect.stringMatching(/TASK_PERMISSION_REJECTED|TASK_REQUEST_INVALID/) });
  });

  it("requires a registered Git project", async () => {
    const fixture = setup();
    await expect(fixture.tasks.create(input({ projectId: "missing" }), caller()))
      .rejects.toMatchObject({ code: "TASK_PROJECT_REQUIRED" });
  });

  it("replays an identical request and rejects a different hash for the same key", async () => {
    const fixture = setup();
    const first = await fixture.tasks.create(input(), caller());
    const replay = await fixture.tasks.create(input(), caller());

    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.task.id).toBe(first.task.id);
    await expect(fixture.tasks.create(input({ title: "Different title" }), caller()))
      .rejects.toMatchObject({ code: "TASK_IDEMPOTENCY_CONFLICT" });
  });

  it("replays a follow-up by task id instead of treating the follow-up record as a task", async () => {
    const fixture = setup();
    const created = await fixture.tasks.create(input(), caller());
    const followUp = {
      taskId: created.task.id,
      message: "continue with the same evidence",
      clientRequestId: "follow-up-replay"
    };

    const first = await fixture.tasks.followUp(followUp, caller());
    const replay = await fixture.tasks.followUp(followUp, caller());

    expect(first.id).toBe(created.task.id);
    expect(replay.id).toBe(created.task.id);
  });

  it("limits reads, follow-ups, and cancellation to the creating plugin", async () => {
    const fixture = setup();
    const created = await fixture.tasks.create(input(), caller());

    await expect(fixture.tasks.get({ taskId: created.task.id }, caller("other.maintainer")))
      .rejects.toMatchObject({ code: "TASK_OWNERSHIP_DENIED" });
    await expect(fixture.tasks.followUp({
      taskId: created.task.id,
      message: "continue",
      clientRequestId: "follow-up-1"
    }, caller("other.maintainer"))).rejects.toMatchObject({ code: "TASK_OWNERSHIP_DENIED" });
    await expect(fixture.tasks.cancel({
      taskId: created.task.id,
      clientRequestId: "cancel-1"
    }, caller("other.maintainer"))).rejects.toMatchObject({ code: "TASK_OWNERSHIP_DENIED" });

    expect((await fixture.tasks.list({}, caller())).map((task) => task.id)).toContain(created.task.id);
    expect(await fixture.tasks.list({}, caller("other.maintainer"))).toEqual([]);
  });

  it("requires a trusted host caller and an explicit hearth.tasks dependency", async () => {
    const fixture = setup();
    await expect(fixture.tasks.create(input(), undefined))
      .rejects.toBeInstanceOf(PluginTaskServiceError);
    await expect(fixture.tasks.create(input(), caller("undeclared.plugin")))
      .rejects.toMatchObject({ code: "TASK_SERVICE_CALLER_INVALID" });
  });
});
