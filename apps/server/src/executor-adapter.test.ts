import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ContextSettings, ExecutorSettings, RunBudget, TaskRecord } from "@hearth/core";
import type { CodexRunOptions } from "@hearth/codex-executor";
import type { AgentTool } from "@hearth/agent-runtime";
import type { ExecutorContributionV1 } from "@hearth/plugin-api";
import type { DeepSeekHarnessRunOptions } from "@hearth/deepseek-executor";
import { CodexExecutorAdapter, DeepSeekHarnessExecutorAdapter, GenerationBoundExecutorAdapter, NativeExecutorAdapter, PluginExecutorAdapter } from "./executor-adapter.ts";
import type { ExecutorInvocation } from "./executor-adapter.ts";
import type { PreparedWorkspace } from "./workspace.ts";
import { defaultExecutorSettings } from "./executor-settings.ts";
import { nativePermissionsFor } from "./native-executor.ts";

const roots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "hearth-adapter-"));
  roots.push(root);
  return root;
}

function invocation(settings: ExecutorSettings, root: string, progress: string[] = []): ExecutorInvocation {
  return {
    task: {
      id: "task-1",
      title: "Build the thing",
      goal: "Write result.md",
      inputs: [],
      permissions: { tools: [] }
    } as unknown as TaskRecord,
    run: {} as unknown as ExecutorInvocation["run"],
    prepared: { root } as PreparedWorkspace,
    budget: { maxTurns: 7, maxDurationMs: 90_000 } as RunBudget,
    signal: new AbortController().signal,
    permissionProfile: "workspace",
    contextSettings: {} as ContextSettings,
    nativeSettings: null,
    dshSettings: null,
    executorSettings: settings,
    prompt: "do the work",
    expectedOutputs: ["result.md"],
    activeThreadId: "thread-previous",
    onProgress: (event) => progress.push(event.kind),
    onNativeContextEvent: () => undefined,
    onNativeCheckpoint: () => undefined,
    onDshContextItem: () => undefined,
    onCodexContextItem: () => undefined,
    onCodexThreadStarted: () => undefined
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

describe("executor adapters", () => {
  it("allows native to attempt GitHub repository work", () => {
    const root = tempRoot();
    const adapter = new NativeExecutorAdapter(async () => {
      throw new Error("should not run");
    });
    const availability = adapter.canRun({
      task: {
        ...invocation(defaultExecutorSettings(), root).task,
        title: "审核 GitHub PR",
        goal: "列出需要 rebase 的 PR"
      },
      prepared: null,
      settings: {} as ContextSettings,
      executorSettings: defaultExecutorSettings()
    });
    expect(availability.ok).toBe(true);
  });

  it("grants native GitHub tasks shell access and GitHub network hosts", () => {
    const root = tempRoot();
    const task = {
      ...invocation(defaultExecutorSettings(), root).task,
      title: "审核 GitHub PR",
      goal: "列出需要 rebase 的 PR",
      taskKind: "workspace",
      networkHosts: ["github.com", "api.github.com"],
      permissions: {
        readRoots: [root],
        writeRoots: [root],
        networkHosts: ["github.com", "api.github.com"],
        tools: ["read_file", "finish_task"]
      }
    } as TaskRecord;
    const permissions = nativePermissionsFor(task, { root, outDir: join(root, "out") } as PreparedWorkspace);
    expect(permissions.tools).toContain("shell");
    expect(permissions.networkHosts).toEqual(expect.arrayContaining(["github.com", "api.github.com"]));
  });

  it("falls back to builtin tools when the task carries an empty tool list", () => {
    const root = tempRoot();
    const task = {
      ...invocation(defaultExecutorSettings(), root).task,
      taskKind: "general",
      networkHosts: [],
      permissions: { readRoots: [root], writeRoots: [root], networkHosts: [], tools: [] }
    } as TaskRecord;
    const permissions = nativePermissionsFor(task, { root, outDir: join(root, "out") } as PreparedWorkspace);
    expect(permissions.tools).toContain("read_file");
    expect(permissions.tools).toContain("write_file");
    expect(permissions.tools).toContain("finish_task");
    expect(permissions.tools).toContain("ask_user");
    expect(permissions.tools).toContain("read_desktop_file");
  });

  it("keeps ask_user available when full permission is enabled", async () => {
    const root = tempRoot();
    let observedTools: string[] = [];
    const adapter = new NativeExecutorAdapter(async (options) => {
      observedTools = [...(options.permissions?.tools ?? [])];
      return {
        status: "completed",
        finalResponse: "done",
        usage: { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
        turns: 1,
        toolCalls: 0,
        question: null,
        outputs: []
      };
    });
    await adapter.execute({
      ...invocation(defaultExecutorSettings(), root),
      task: {
        ...invocation(defaultExecutorSettings(), root).task,
        networkHosts: []
      },
      permissionProfile: "workspace",
      nativeSettings: { protocol: "openai-chat" } as ExecutorInvocation["nativeSettings"]
    });
    expect(observedTools).toContain("ask_user");
  });

  it("keeps an explicit tool restriction instead of adding builtin tools", () => {
    const root = tempRoot();
    const task = {
      ...invocation(defaultExecutorSettings(), root).task,
      taskKind: "general",
      networkHosts: [],
      permissions: { readRoots: [root], writeRoots: [root], networkHosts: [], tools: ["shell"] }
    } as TaskRecord;
    const permissions = nativePermissionsFor(task, { root, outDir: join(root, "out") } as PreparedWorkspace);
    expect(permissions.tools).toContain("shell");
    expect(permissions.tools).not.toContain("read_file");
    expect(permissions.tools).not.toContain("finish_task");
  });

  it("runs Codex planning in a fresh read-only sandbox and returns plan markdown", async () => {
    const root = tempRoot();
    const captured: { value: CodexRunOptions | null } = { value: null };
    const adapter = new CodexExecutorAdapter(async (options) => {
      captured.value = options;
      return { threadId: "plan-thread", finalResponse: "## 调查结论\n\n- read only", usage: null, profileLabel: "codex-plan" };
    });
    const outcome = await adapter.execute({
      ...invocation(defaultExecutorSettings(), root),
      mode: "plan",
      prompt: "inspect only",
      contextSettings: { allowCodexNetwork: true } as ContextSettings
    });
    expect(captured.value).toMatchObject({
      sandboxMode: "read-only",
      approvalPolicy: "never",
      networkAccessEnabled: false
    });
    expect(captured.value?.threadId).toBeUndefined();
    expect(outcome.planMarkdown).toContain("调查结论");
  });

  it.each([
    ["read-only", "read-only", false],
    ["workspace", "workspace-write", false],
    ["trusted", "danger-full-access", false],
    ["danger", "danger-full-access", true]
  ] as const)("maps the %s profile to Codex sandbox %s", async (profile, sandboxMode, networkAccessEnabled) => {
    const root = tempRoot();
    const captured: { value: CodexRunOptions | null } = { value: null };
    const adapter = new CodexExecutorAdapter(async (options) => {
      captured.value = options;
      return { threadId: "build-thread", finalResponse: "done", usage: null, profileLabel: "codex" };
    });
    await adapter.execute({
      ...invocation(defaultExecutorSettings(), root),
      permissionProfile: profile,
      task: {
        ...invocation(defaultExecutorSettings(), root).task,
        networkHosts: [],
        permissions: { readRoots: [], writeRoots: [], networkHosts: [], tools: [], profile }
      }
    });
    expect(captured.value).toMatchObject({ sandboxMode, networkAccessEnabled });
  });

  it("keeps native plan clarification separate from a submitted plan", async () => {
    const root = tempRoot();
    let submitted = false;
    const adapter = new NativeExecutorAdapter(async () => ({
      status: "waiting_input",
      finalResponse: submitted ? "## 调查结论\n\n- complete" : "Which branch should I inspect?",
      usage: { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      turns: 1,
      toolCalls: 0,
      question: submitted ? "## 调查结论\n\n- complete" : "Which branch should I inspect?",
      ...(submitted ? { planSubmitted: true } : {}),
      outputs: []
    }));
    const base = {
      ...invocation(defaultExecutorSettings(), root),
      task: {
        ...invocation(defaultExecutorSettings(), root).task,
        networkHosts: []
      },
      mode: "plan" as const,
      nativeSettings: { protocol: "openai-chat" } as ExecutorInvocation["nativeSettings"]
    };

    const clarification = await adapter.execute(base);
    expect(clarification.status).toBe("waiting_input");
    expect(clarification.planMarkdown).toBeUndefined();
    expect(clarification.planSubmitted).toBeUndefined();

    submitted = true;
    const plan = await adapter.execute(base);
    expect(plan.planSubmitted).toBe(true);
    expect(plan.planMarkdown).toContain("调查结论");
  });

  it("runs DSH planning with read-only permissions, no session resume, and captured plan markdown", async () => {
    const root = tempRoot();
    const captured: { value: DeepSeekHarnessRunOptions | null } = { value: null };
    const adapter = new DeepSeekHarnessExecutorAdapter(async (options) => {
      captured.value = options;
      return {
        finalResponse: "",
        planMarkdown: "## 执行步骤\n\n1. inspect",
        sessionId: "dsh-plan-session",
        usage: null,
        finishReason: "completed"
      };
    }, root);
    const outcome = await adapter.execute({
      ...invocation(defaultExecutorSettings(), root),
      mode: "plan",
      prompt: "inspect only",
      dshSettings: {
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:1",
        model: "test-model",
        apiKey: "test-key"
      } as ExecutorInvocation["dshSettings"]
    });
    expect(captured.value).toMatchObject({
      planMode: true,
      permissionMode: "read-only",
      mode: "necessary"
    });
    expect(captured.value?.resumeSessionId).toBeUndefined();
    expect(outcome.planSubmitted).toBe(true);
    expect(outcome.planMarkdown).toContain("执行步骤");
  });

  it.each([
    ["read-only", "read-only"],
    ["workspace", "workspace-write"],
    ["trusted", "danger-full-access"],
    ["danger", "danger-full-access"]
  ] as const)("maps the %s profile to DeepSeek Harness permission %s", async (profile, permissionMode) => {
    const root = tempRoot();
    const captured: { value: DeepSeekHarnessRunOptions | null } = { value: null };
    const adapter = new DeepSeekHarnessExecutorAdapter(async (options) => {
      captured.value = options;
      return { finalResponse: "done", planMarkdown: null, sessionId: "dsh-build", usage: null, finishReason: "completed" };
    }, root);
    await adapter.execute({
      ...invocation(defaultExecutorSettings(), root),
      permissionProfile: profile,
      task: {
        ...invocation(defaultExecutorSettings(), root).task,
        networkHosts: [],
        permissions: { readRoots: [], writeRoots: [], networkHosts: [], tools: [], profile }
      },
      dshSettings: {
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:1",
        model: "test-model",
        apiKey: "test-key"
      } as ExecutorInvocation["dshSettings"]
    });
    expect(captured.value).toMatchObject({ permissionMode });
  });

  it("surfaces a DSH clarification as waiting input instead of a plan or success", async () => {
    const root = tempRoot();
    const adapter = new DeepSeekHarnessExecutorAdapter(async () => ({
      finalResponse: "",
      planMarkdown: null,
      question: "Which branch should I inspect?",
      sessionId: "dsh-question-session",
      usage: null,
      finishReason: "user-question"
    }), root);
    const outcome = await adapter.execute({
      ...invocation(defaultExecutorSettings(), root),
      mode: "plan",
      prompt: "inspect only",
      dshSettings: {
        protocol: "openai-chat",
        baseUrl: "http://127.0.0.1:1",
        model: "test-model",
        apiKey: "test-key"
      } as ExecutorInvocation["dshSettings"]
    });
    expect(outcome.status).toBe("waiting_input");
    expect(outcome.question).toBe("Which branch should I inspect?");
    expect(outcome.planMarkdown).toBeUndefined();
    expect(outcome.planSubmitted).toBeUndefined();
  });

  it("executes a dynamic plugin executor through the host tool gateway", async () => {
    const root = tempRoot();
    const calls: Array<{ name: string; arguments: unknown; callId?: string }> = [];
    const tool: AgentTool = {
      definition: {
        name: "echo",
        description: "Echoes a value",
        parameters: { type: "object" },
        effect: "read"
      },
      execute: async () => ({ content: "unused" })
    };
    const contribution: ExecutorContributionV1 = {
      id: "community-executor",
      displayName: "Community Executor",
      description: "test",
      supportsResume: true,
      capabilities: ["通用交付"],
      health: null,
      async execute(context) {
        const result = await context.callTool({ name: "echo", arguments: { value: 42 }, callId: "call-1" });
        context.onProgress({ kind: "test.progress", message: result.content });
        return {
          status: "completed",
          finalResponse: result.content,
          usage: { inputTokens: 1, outputTokens: 1 },
          turns: 1,
          toolCalls: 1,
          question: null
        };
      }
    };
    const adapter = new PluginExecutorAdapter("community-executor", (id, generationId) =>
      id === contribution.id && generationId === "generation-1" ? contribution : undefined
    );
    const progress: string[] = [];
    const input = {
      ...invocation(defaultExecutorSettings(), root, progress),
      task: {
        ...invocation(defaultExecutorSettings(), root).task,
        generationId: "generation-1",
        taskKind: "general" as const,
        networkHosts: [],
        permissions: { readRoots: [root], writeRoots: [root], networkHosts: [], tools: ["echo"] }
      },
      prepared: { root, outDir: join(root, "out") } as PreparedWorkspace,
      nativeTools: [tool],
      onInvokeNativeTool: async (call: { name: string; arguments: unknown; callId?: string }) => {
        calls.push(call);
        return { content: "hello from gateway" };
      }
    };
    const outcome = await adapter.execute(input);
    expect(outcome).toMatchObject({
      status: "completed",
      finalResponse: "hello from gateway",
      label: "Community Executor / community-executor",
      turns: 1,
      toolCalls: 1
    });
    expect(calls).toEqual([{ name: "echo", arguments: { value: 42 }, callId: "call-1" }]);
    expect(progress).toContain("test.progress");
  });

  it("gates a legacy executor bridge on the task's pinned generation", () => {
    const root = tempRoot();
    const contribution: ExecutorContributionV1 = {
      id: "native",
      displayName: "Native",
      description: "generation-bound bridge",
      supportsResume: true,
      capabilities: ["通用交付"],
      health: null
    };
    const adapter = new GenerationBoundExecutorAdapter(
      new NativeExecutorAdapter(async () => {
        throw new Error("availability test must not execute");
      }),
      (executorId, generationId) => executorId === "native" && generationId === "generation-1" ? contribution : undefined
    );
    const baseTask = invocation(defaultExecutorSettings(), root).task;
    const availability = (generationId: string) => adapter.canRun({
      task: { ...baseTask, generationId },
      prepared: null,
      settings: {} as ContextSettings,
      executorSettings: defaultExecutorSettings()
    });
    expect(availability("missing-generation")).toEqual({
      ok: false,
      reason: "执行器不在任务固定的 generation 中"
    });
    expect(availability("generation-1").ok).toBe(true);
  });

  it("rejects a dynamic executor when its pinned generation is unavailable", () => {
    const root = tempRoot();
    const adapter = new PluginExecutorAdapter("community-executor", () => undefined);
    const availability = adapter.canRun({
      task: {
        ...invocation(defaultExecutorSettings(), root).task,
        generationId: "missing-generation"
      },
      prepared: null,
      settings: {} as ContextSettings,
      executorSettings: defaultExecutorSettings()
    });
    expect(availability).toEqual({
      ok: false,
      reason: "执行器插件未在当前 generation 中激活"
    });
  });
});
