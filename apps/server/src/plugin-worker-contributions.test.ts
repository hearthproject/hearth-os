import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  HearthPluginContext,
  ModeContributionV1,
  RouteContributionV1,
  RunToolContributionV1,
  WorkflowContributionV1
} from "@hearth/plugin-api";
import { createWorkerPluginComponent } from "./plugin-worker-runtime.ts";
import { PLUGIN_WORKER_SOURCE } from "./plugin-worker-sandbox.ts";

const roots: string[] = [];
const disposers: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose();
  for (const root of roots.splice(0).reverse()) rmSync(root, { recursive: true, force: true });
});

function workerEntry(source: string): string {
  const root = mkdtempSync(join(tmpdir(), "hearth-worker-contributions-"));
  roots.push(root);
  const entryPath = join(root, "index.js");
  writeFileSync(entryPath, source, "utf8");
  return entryPath;
}

function fakeContext(
  input: {
    tasks?: Record<string, unknown>;
    routes?: RouteContributionV1[];
    modes?: ModeContributionV1[];
    runTools?: RunToolContributionV1[];
    workflows?: WorkflowContributionV1[];
  } = {}
): HearthPluginContext {
  const noop = () => () => undefined;
  return {
    pluginId: "test.maintainer",
    generationId: "generation-test",
    config: {},
    signal: new AbortController().signal,
    effect: (setup: () => unknown) => {
      void Promise.resolve().then(setup);
      return () => undefined;
    },
    on: noop,
    emit: vi.fn(),
    parallel: vi.fn(async () => undefined),
    serial: vi.fn(async () => undefined),
    bail: vi.fn(),
    waterfall: vi.fn(),
    inject: (serviceId: string) => (serviceId === "hearth.tasks" ? (input.tasks ?? {}) : {}),
    provide: vi.fn(),
    isolate: () => fakeContext(input),
    intercept: () => fakeContext(input),
    use: vi.fn(),
    state: {
      get: vi.fn(async (_key, fallback) => fallback),
      set: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      keys: vi.fn(async () => [])
    },
    secrets: { has: vi.fn(async () => false), get: vi.fn(async () => null) },
    diagnostics: { report: vi.fn() },
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    tools: { register: () => () => undefined },
    runTools: {
      register: (contribution: RunToolContributionV1) => {
        input.runTools?.push(contribution);
        return () => undefined;
      }
    },
    modes: {
      register: (contribution: ModeContributionV1) => {
        input.modes?.push(contribution);
        return () => undefined;
      }
    },
    models: { register: () => () => undefined },
    executors: { register: () => () => undefined },
    prompts: { register: () => () => undefined },
    routes: {
      register: (contribution: RouteContributionV1) => {
        input.routes?.push(contribution);
        return () => undefined;
      }
    },
    triggers: { register: () => () => undefined },
    workflows: {
      register: (contribution: WorkflowContributionV1) => {
        input.workflows?.push(contribution);
        return () => undefined;
      }
    },
    ui: { register: () => () => undefined }
  } as unknown as HearthPluginContext;
}

async function mount(source: string, context: HearthPluginContext): Promise<void> {
  const component = createWorkerPluginComponent({
    pluginId: "test.maintainer",
    generationId: "generation-test",
    entryPath: workerEntry(source),
    config: {},
    activationTimeoutMs: 10_000,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  });
  const dispose = await component(context, {});
  if (typeof dispose === "function") disposers.push(dispose);
}

describe("worker plugin native contributions", () => {
  it("includes the esbuild keepNames helper in the generated worker source", () => {
    expect(PLUGIN_WORKER_SOURCE).toContain("const __name = (target) => target;");
  });

  it("invokes workflow handlers with input and a separate run context", async () => {
    const workflows: WorkflowContributionV1[] = [];
    await mount(
      `
export function activate(context) {
  context.workflows.register({
    id: "maintainer.probe-run",
    displayName: "Probe workflow",
    steps: [],
    inputSchema: { type: "object", properties: {} },
    outputSchema: { type: "object", required: ["ok"] },
    async run(input, runContext) {
      return { ok: input.ok === true && runContext.dryRun === true, generationId: runContext.generationId };
    }
  });
}
`,
      fakeContext({ workflows })
    );

    await expect(workflows[0]!.run(
      { ok: true },
      { generationId: "generation-test", signal: new AbortController().signal, dryRun: true }
    )).resolves.toEqual({ ok: true, generationId: "generation-test" });
  }, 20_000);

  it("registers a mode and executes a run-scoped tool with the run context", async () => {
    const routes: RouteContributionV1[] = [];
    const modes: ModeContributionV1[] = [];
    const runTools: RunToolContributionV1[] = [];
    await mount(
      `
export function activate(context) {
  context.modes.register({
    id: "maintainer.build",
    displayName: "Maintainer Build",
    description: "Maintenance mode",
    promptSectionIds: ["maintainer.policy"],
    toolPolicy: { include: null, exclude: [] },
    selfModification: false,
    riskLevel: "high"
  });
  context.runTools.register({
    id: "maintainer.run-tools",
    description: "Maintainer run tools",
    create(run) {
      return [{
        descriptor: {
          name: "maintainer_context_probe",
          description: "Read run identity",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          effect: "read",
          idempotency: "supported",
          resources: [],
          approval: "never",
          timeoutMs: 5000,
          audited: false,
          requiresRunScope: true
        },
        async execute() {
          return { content: run.taskId + "@" + run.mode };
        },
        async probe() {
          return { ok: true, message: "run tool probe" };
        }
      }];
    }
  });
}
`,
      fakeContext({ routes, modes, runTools })
    );

    expect(modes.map((item) => item.id)).toEqual(["maintainer.build"]);
    expect(runTools.map((item) => item.id)).toEqual(["maintainer.run-tools"]);
    const signal = new AbortController().signal;
    const created = await runTools[0]!.create({
      generationId: "generation-test",
      runId: "run-1",
      taskId: "task-1",
      task: { id: "task-1" },
      outDir: "D:/out",
      goalId: null,
      mode: "build" as const,
      executorId: "native",
      agentMode: "single" as const,
      mcpServerIds: [],
      signal
    });
    expect(created).toHaveLength(1);
    const result = await created[0]!.execute(
      {},
      {
        taskId: "task-1",
        runId: "run-1",
        generationId: "generation-test",
        signal,
        workspaceRoot: "D:/worktree",
        outDir: "D:/out",
        goalRoot: null,
        fullAccess: false,
        mode: "build" as const,
        permissions: {
          readRoots: ["D:/worktree"],
          writeRoots: ["D:/worktree"],
          networkHosts: [],
          tools: ["maintainer_context_probe"],
          approvalMode: "workspace",
          networkMode: "deny",
          fullAccess: false
        }
      }
    );
    expect(result).toEqual({ content: "task-1@build" });
    const probe = await created[0]!.probe!({
      generationId: "generation-test",
      pluginId: "test.maintainer",
      config: {},
      signal,
      dryRun: true
    });
    expect(probe).toEqual({ ok: true, message: "run tool probe" });
  }, 20_000);

  it("keeps run-tool handlers isolated across concurrent factory calls", async () => {
    const runTools: RunToolContributionV1[] = [];
    await mount(
      `
export function activate(context) {
  context.runTools.register({
    id: "maintainer.concurrent-tools",
    description: "Concurrent maintainer tools",
    create(run) {
      return [{
        descriptor: {
          name: "maintainer_run_identity",
          description: "Read run identity",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          effect: "read",
          idempotency: "supported",
          resources: [],
          approval: "never",
          timeoutMs: 5000,
          audited: false,
          requiresRunScope: true
        },
        async execute() {
          return { content: run.taskId };
        }
      }];
    }
  });
}
`,
      fakeContext({ runTools })
    );

    const signal = new AbortController().signal;
    const factory = runTools[0]!.create;
    const base = {
      generationId: "generation-test",
      runId: "run-1",
      task: { id: "task-1" },
      outDir: "D:/out",
      goalId: null,
      mode: "build" as const,
      executorId: "native",
      agentMode: "single" as const,
      mcpServerIds: [],
      signal
    };
    const first = await factory({ ...base, taskId: "task-1" });
    const second = await factory({ ...base, runId: "run-2", taskId: "task-2" });
    const callContext = {
      taskId: "task-1",
      runId: "run-1",
      generationId: "generation-test",
      signal,
      workspaceRoot: "D:/worktree",
      outDir: "D:/out",
      goalRoot: null,
      fullAccess: false,
      mode: "build" as const,
      permissions: {
        readRoots: ["D:/worktree"],
        writeRoots: ["D:/worktree"],
        networkHosts: [],
        tools: ["maintainer_run_identity"],
        approvalMode: "workspace",
        networkMode: "deny",
        fullAccess: false
      }
    };
    await expect(first[0]!.execute({}, callContext)).resolves.toEqual({ content: "task-1" });
    await expect(second[0]!.execute({}, { ...callContext, taskId: "task-2", runId: "run-2" }))
      .resolves.toEqual({ content: "task-2" });
  }, 20_000);

  it("overrides forged task callers and propagates the route AbortSignal", async () => {
    const routes: RouteContributionV1[] = [];
    const controller = new AbortController();
    const create = vi.fn(
      async (
        _input: unknown,
        invocation: { caller?: { pluginId: string; generationId: string }; signal?: AbortSignal }
      ) => {
        expect(invocation.caller).toEqual({ pluginId: "test.maintainer", generationId: "generation-test" });
        expect(invocation.signal).toBe(controller.signal);
        return { task: { id: "task-1" }, replayed: false, scheduled: true };
      }
    );
    await mount(
      `
export function activate(context) {
  context.routes.register({
    id: "create-task",
    method: "POST",
    path: "/tasks",
    permissions: [],
    async handler() {
      const tasks = context.inject("hearth.tasks");
      const result = await tasks.create({
        clientRequestId: "request-1",
        projectId: "project-1",
        title: "Repair",
        goal: "Repair the failure",
        caller: { pluginId: "forged.plugin", generationId: "forged-generation" }
      });
      return { body: result };
    }
  });
}
`,
      fakeContext({ routes, tasks: { create } })
    );

    const result = await routes[0]!.handler({
      method: "POST",
      path: "/tasks",
      query: {},
      headers: {},
      body: null,
      signal: controller.signal
    });
    expect(result.body).toEqual({ task: { id: "task-1" }, replayed: false, scheduled: true });
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      caller: { pluginId: "forged.plugin", generationId: "forged-generation" }
    });
  }, 20_000);
});
