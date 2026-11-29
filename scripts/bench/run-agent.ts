import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BENCH_RUN_BUDGET, CODING_REMINDERS, CODING_RUN_BUDGET, codingFinishIssue, codingSystemPrompt, createAgentState, createBuiltinTools, defaultTaskPermissions, environmentBlock, resolveSandboxPolicy, runAgent } from "../../packages/agent-runtime/src/index.ts";
import type { AgentModel, AgentTool, SandboxRuntime } from "../../packages/agent-runtime/src/index.ts";
import { DockerSandboxProvider } from "../../apps/server/src/sandbox/docker-sandbox.ts";
import { streamAgentTurn } from "../../apps/server/src/model-agent.ts";
import type { ModelSettings } from "../../apps/server/src/model-settings.ts";
import type { ModelProtocol } from "../../packages/core/src/index.ts";

function arg(name: string, fallback: string): string;
function arg(name: string, fallback?: string): string | undefined;
function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function required(name: string, fallback?: string): string {
  const value = arg(name, process.env[`HEARTH_${name.toUpperCase().replace(/-/g, "_")}`] ?? fallback);
  if (!value) throw new Error(`Missing --${name} (or HEARTH_${name.toUpperCase().replace(/-/g, "_")})`);
  return value;
}

async function main(): Promise<void> {
  const startedAt = new Date().toISOString();
  const benchmarkMode = process.argv.includes("--benchmark");
  const workspaceRoot = resolve(required("workspace", process.cwd()));
  const goal = arg("goal") ?? (arg("goal-file") ? readFileSync(resolve(required("goal-file")), "utf8") : undefined);
  if (!goal) throw new Error("Missing --goal or --goal-file");
  const outDir = resolve(required("out", join(workspaceRoot, ".hearth", "run")));
  mkdirSync(outDir, { recursive: true });
  const maxDurationArg = arg("max-duration");
  const maxTokensArg = arg("max-tokens");
  const budget = benchmarkMode
    ? {
        ...BENCH_RUN_BUDGET,
        ...(maxDurationArg ? { maxDurationMs: Math.max(1_000, Math.round(Number(maxDurationArg) * 1_000)) } : {}),
        ...(maxTokensArg ? { maxTokens: Math.max(1_000, Math.round(Number(maxTokensArg))) } : {})
      }
    : CODING_RUN_BUDGET;

  const settings: ModelSettings = {
    providerId: "bench",
    providerName: "Benchmark",
    protocol: (arg("protocol", "openai-chat") as ModelProtocol),
    baseUrl: required("base-url", process.env.OPENAI_BASE_URL),
    model: required("model"),
    contextWindowTokens: Number(arg("context-window", "128000")),
    maxOutputTokens: Number(arg("max-output", "8000")),
    apiKey: required("api-key", process.env.HEARTH_MODEL_API_KEY ?? process.env.OPENAI_API_KEY),
    updatedAt: null
  };

  const permissions = defaultTaskPermissions({
    workspaceRoot,
    outDir,
    networkHosts: [],
    extraTools: benchmarkMode
      ? ["shell", "shell_output", "shell_kill", "apply_patch", "edit_file", "write_file", "run_tests", "diagnostics", "finish_task"]
      : ["shell", "shell_output", "shell_kill", "todo_write", "todo_read", "run_tests", "diagnostics", "submit_plan", "rewind"],
    writeRoots: benchmarkMode ? [workspaceRoot, outDir] : [workspaceRoot, outDir]
  });
  const state = createAgentState(workspaceRoot);
  const model: AgentModel = (messages, tools, onDelta, signal) => streamAgentTurn(settings, messages, tools, onDelta, { signal });
  const systemPrompt = benchmarkMode
    ? `You are running an offline benchmark task. Work only inside the provided workspace and follow the instruction exactly. Do not ask the user questions; use the shell and editing tools to finish the task. Call finish_task only after running the repository's tests or an equivalent check.\n\n${environmentBlock({
        cwd: workspaceRoot,
        outDir,
        profile: "coding",
        mode: "build",
        benchmark: true
      })}\n\n<instruction>\n${goal}\n</instruction>`
    : codingSystemPrompt({
        workspaceRoot,
        outDir,
        permissions,
        mode: "build",
        extraInstructions: [`Goal file/workspace: ${workspaceRoot}`, `Expected outputs: ${outDir}`]
      });
  const sandboxMode = arg("sandbox", benchmarkMode ? "docker" : "none");
  let sandbox: SandboxRuntime | undefined;
  if (sandboxMode && sandboxMode !== "none") {
    if (sandboxMode !== "docker") throw new Error(`Unsupported --sandbox ${sandboxMode}; use docker or none`);
    const selection = resolveSandboxPolicy({
      permissions,
      workspaceRoot,
      outDir,
      sessionId: `bench-${Date.now()}`,
      defaultMode: "workspace-write"
    });
    if (!selection.policy) throw new Error(`Sandbox profile did not produce a policy: ${selection.warnings.join("; ")}`);
    const provider = new DockerSandboxProvider();
    await provider.probe();
    sandbox = { provider, policy: selection.policy };
  }
  const BASE_TOOLS = new Set([
    "read_file", "read_document", "render_pdf_page", "list_files", "search_text", "glob", "grep",
    "write_file", "edit_file", "apply_patch", "shell", "shell_output", "shell_wait", "shell_kill",
    "run_tests", "diagnostics", "finish_task"
  ]);
  const tools: AgentTool[] = createBuiltinTools().filter((tool) => !benchmarkMode || BASE_TOOLS.has(tool.definition.name));

  const result = await runAgent({
    model,
    tools,
    goal,
    systemPrompt,
    budget,
    permissions,
    ...(sandbox ? { sandbox } : {}),
    workspaceRoot,
    outDir,
    state,
    profile: "coding",
    mode: "build",
    toolTimeoutMs: benchmarkMode ? 5 * 60_000 : 10 * 60_000,
    maxParallelTools: benchmarkMode ? 2 : 4,
    keepRecentToolOutputs: 3,
    ...(benchmarkMode ? {} : { reminders: CODING_REMINDERS }),
    contextWindowTokens: settings.contextWindowTokens,
    requireFinishTool: true,
    isFullPermission: () => false,
    validateFinish: (result, context) => codingFinishIssue(context, result),
    onEvent: (event) => {
      if (event.type === "tool.started") console.error(`[tool] ${event.call.name}`);
      if (event.type === "tool.finished") console.error(`[tool] ${event.call.name} ${event.result.isError ? "error" : "ok"} ${event.durationMs}ms`);
      if (event.type === "notice") console.error(`[notice] ${event.message}`);
    }
  });

  const payload = {
    schemaVersion: "hearth-bench-agent-result/1",
    benchmark: benchmarkMode,
    status: result.status,
    summary: result.summary,
    turns: result.turns,
    toolCalls: result.toolCalls,
    usage: result.usage,
    outputs: result.outputs,
    messages: benchmarkMode ? undefined : result.messages,
    model: settings.model,
    provider: settings.providerName,
    sandbox: sandbox ? sandbox.provider.id : "none",
    startedAt,
    finishedAt: new Date().toISOString()
  };
  const jsonOut = arg("json-out");
  if (jsonOut) {
    const target = resolve(jsonOut);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
  console.log(JSON.stringify(payload, null, 2));
  if (result.status !== "completed") process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
