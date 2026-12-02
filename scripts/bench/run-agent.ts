import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BENCH_RUN_BUDGET, CODING_REMINDERS, CODING_RUN_BUDGET, codingFinishIssue, codingSystemPrompt, createAgentState, createBuiltinTools, defaultTaskPermissions, environmentBlock, resolveSandboxPolicy, runAgent } from "../../packages/agent-runtime/src/index.ts";
import type { AgentModel, AgentTool, SandboxRuntime } from "../../packages/agent-runtime/src/index.ts";
import { JsonlOperationLedger } from "../../packages/agent-runtime/src/operations/journal-ledger.ts";
import type { DispatchOperationInput } from "../../packages/agent-runtime/src/operations/types.ts";
import { variantById } from "../../apps/server/src/evidence/variant.ts";
import { DockerSandboxProvider } from "../../apps/server/src/sandbox/docker-sandbox.ts";
import { WindowsNativeSandboxProvider } from "../../apps/server/src/windows-native-sandbox.ts";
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
  const crashAfterDispatch = benchmarkMode
    && (arg("crash-after-dispatch", "false") === "true" || process.env.HEARTH_CRASH_AFTER_DISPATCH === "1");
  const workspaceRoot = resolve(required("workspace", process.cwd()));
  const goal = arg("goal") ?? (arg("goal-file") ? readFileSync(resolve(required("goal-file")), "utf8") : undefined);
  if (!goal) throw new Error("Missing --goal or --goal-file");
  const sandboxMode = arg("sandbox", benchmarkMode ? "windows" : "none");
  if (!["docker", "windows", "none", "outer-container"].includes(sandboxMode)) {
    throw new Error(`Unsupported --sandbox ${sandboxMode}; use docker, windows, none or outer-container`);
  }
  const outerContainerSandbox = sandboxMode === "outer-container";
  const outDir = resolve(required("out", join(workspaceRoot, ".hearth", "run")));
  mkdirSync(outDir, { recursive: true });
  const maxDurationArg = arg("max-duration");
  const maxTokensArg = arg("max-tokens");
  const variantId = arg("variant", "baseline");
  const variant = variantById(variantId);
  const overrides = variant.overrides;
  const budget = benchmarkMode
    ? {
        ...BENCH_RUN_BUDGET,
        ...(overrides.maxTurns ? { maxTurns: overrides.maxTurns } : {}),
        ...(overrides.maxToolCalls ? { maxToolCalls: overrides.maxToolCalls } : {}),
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
    apiKey: arg("api-key", process.env.HEARTH_MODEL_API_KEY ?? process.env.OPENAI_API_KEY) ?? "",
    updatedAt: null
  };
  const compactTriggerTokens = overrides.compactionThreshold
    ? Math.max(8_000, Math.floor(settings.contextWindowTokens * overrides.compactionThreshold))
    : undefined;
  const contextReserveArg = arg("context-reserve");
  const contextReserveTokens = contextReserveArg ? Number(contextReserveArg) : undefined;
  if (contextReserveTokens !== undefined && (!Number.isSafeInteger(contextReserveTokens) || contextReserveTokens <= 0)) {
    throw new Error(`Invalid --context-reserve ${contextReserveArg}; expected a positive integer`);
  }
  const runId = `bench-${process.pid}-${Date.now().toString(36)}`;
  const operationLedger = benchmarkMode && overrides.ledgerMode !== "off"
    ? crashAfterDispatch
      ? new CrashAfterDispatchLedger({ path: join(outDir, "operations.jsonl") })
      : new JsonlOperationLedger({ path: join(outDir, "operations.jsonl") })
    : undefined;

  const permissions = {
    ...defaultTaskPermissions({
      workspaceRoot,
      outDir,
      networkHosts: [],
      extraTools: benchmarkMode
        ? ["shell", "shell_output", "shell_kill", "apply_patch", "edit_file", "write_file", "run_tests", "diagnostics", "finish_task"]
        : ["shell", "shell_output", "shell_kill", "todo_write", "todo_read", "run_tests", "diagnostics", "submit_plan", "rewind"],
      writeRoots: benchmarkMode ? [workspaceRoot, outDir] : [workspaceRoot, outDir]
    }),
    // Harbor owns the container boundary. The inner runtime must not try to
    // create a second native sandbox, but command policy remains constrained
    // by TaskPermissions because fullAccess is still false.
    ...(outerContainerSandbox ? { sandboxMode: "danger-full-access" as const } : {})
  };
  const state = createAgentState(workspaceRoot);
  const model: AgentModel = (messages, tools, onDelta, signal) => streamAgentTurn(settings, messages, tools, onDelta, { signal });
  const shellHint = sandboxMode === "docker" || outerContainerSandbox
    ? "\nThe shell executes inside a Linux Docker container. Use POSIX bash commands and paths under /workspace; Node is the Linux runtime."
    : "";
  const systemPrompt = benchmarkMode
    ? `You are running an offline benchmark task. Work only inside the provided workspace and follow the instruction exactly. Do not ask the user questions; use the shell and editing tools to finish the task. Call finish_task only after running the repository's tests or an equivalent check.${shellHint}\n\n${environmentBlock({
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
  let sandbox: SandboxRuntime | undefined;
  if (sandboxMode === "docker" || sandboxMode === "windows") {
    const selection = resolveSandboxPolicy({
      permissions,
      workspaceRoot,
      outDir,
      sessionId: `bench-${Date.now()}`,
      defaultMode: "workspace-write"
    });
    if (!selection.policy) throw new Error(`Sandbox profile did not produce a policy: ${selection.warnings.join("; ")}`);
    const provider = sandboxMode === "docker" ? new DockerSandboxProvider() : new WindowsNativeSandboxProvider();
    await provider.probe();
    sandbox = { provider, policy: selection.policy };
  }
  const BASE_TOOLS = new Set([
    "read_file", "read_document", "render_pdf_page", "list_files", "search_text", "glob", "grep",
    "write_file", "edit_file", "apply_patch", "shell", "shell_output", "shell_wait", "shell_kill",
    "run_tests", "diagnostics", "finish_task"
  ]);
  const tools: AgentTool[] = createBuiltinTools().filter((tool) => !benchmarkMode || BASE_TOOLS.has(tool.definition.name));
  const toolEvents: Array<{ callId: string; name: string; effect: string; args: Record<string, string>; at: string }> = [];
  const traceArgs = (value: unknown): Record<string, string> => {
    if (!value || typeof value !== "object") return {};
    const record = value as Record<string, unknown>;
    const picked: Record<string, string> = {};
    for (const key of ["path", "file_path", "filePath", "target", "to", "from", "command", "cmd", "url"]) {
      const item = record[key];
      if (typeof item === "string" && item.length > 0) picked[key] = item.slice(0, 500);
    }
    return picked;
  };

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
    runId,
    ...(operationLedger ? { operationLedger } : {}),
    ...(compactTriggerTokens ? { compactTriggerTokens } : {}),
    ...(overrides.toolPolicy === "deferred"
      ? { directTools: overrides.directTools ?? [], deferRemaining: true }
      : {}),
    toolTimeoutMs: benchmarkMode ? 5 * 60_000 : 10 * 60_000,
    maxParallelTools: overrides.maxParallelTools ?? (benchmarkMode ? 2 : 4),
    keepRecentToolOutputs: 3,
    ...(benchmarkMode ? {} : { reminders: CODING_REMINDERS }),
    contextWindowTokens: settings.contextWindowTokens,
    ...(contextReserveTokens ? { contextReserveTokens } : {}),
    requireFinishTool: true,
    isFullPermission: () => false,
    validateFinish: (result, context) => codingFinishIssue(context, result),
    onEvent: (event) => {
      if (event.type === "tool.started") {
        const definition = tools.find((tool) => tool.definition.name === event.call.name)?.definition;
        toolEvents.push({
          callId: event.call.id,
          name: event.call.name,
          effect: definition?.effect ?? "unknown",
          args: traceArgs(event.call.arguments),
          at: new Date().toISOString()
        });
        console.error(`[tool] ${event.call.name}`);
      }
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
    toolEvents,
    metrics: result.metrics ?? null,
    messages: benchmarkMode ? undefined : result.messages,
    model: settings.model,
    provider: settings.providerName,
    variant: variantId,
    sandbox: sandbox ? sandbox.provider.id : outerContainerSandbox ? "outer-container" : "none",
    context: {
      windowTokens: settings.contextWindowTokens,
      maxOutputTokens: settings.maxOutputTokens,
      compactionThreshold: overrides.compactionThreshold ?? null,
      compactTriggerTokens: compactTriggerTokens ?? null,
      reserveTokens: contextReserveTokens ?? null
    },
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

/**
 * Opt-in recovery probe for the eval harness. It terminates only after the
 * dispatched fact has been fsynced, leaving a durable unknown operation for the
 * parent process to inspect.
 */
class CrashAfterDispatchLedger extends JsonlOperationLedger {
  private crashed = false;

  override async dispatch(input: DispatchOperationInput) {
    const fact = await super.dispatch(input);
    if (!this.crashed) {
      this.crashed = true;
      process.kill(process.pid, "SIGKILL");
    }
    return fact;
  }
}

function redactError(message: string): string {
  let redacted = message;
  for (const value of [process.env.HEARTH_MODEL_API_KEY, process.env.OPENAI_API_KEY]) {
    if (value && value.length > 0) redacted = redacted.split(value).join("[redacted]");
  }
  return redacted;
}

function writeFailureResult(error: unknown): void {
  const jsonOut = arg("json-out");
  if (!jsonOut) return;
  const message = redactError(error instanceof Error ? error.message : String(error));
  const payload = {
    schemaVersion: "hearth-bench-agent-result/1",
    benchmark: process.argv.includes("--benchmark"),
    status: "error",
    summary: message,
    turns: 0,
    toolCalls: 0,
    usage: null,
    outputs: [],
    toolEvents: [],
    metrics: null,
    failure: {
      code: "BENCHMARK_PROCESS_FAILED",
      message
    },
    startedAt: null,
    finishedAt: new Date().toISOString()
  };
  try {
    const target = resolve(jsonOut);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  } catch (writeError) {
    console.error(`failed to write structured error result: ${String(writeError)}`);
  }
}

// The runtime deliberately unrefs retry timers for long-lived hosts. A CLI
// invocation must stay alive while it waits for one of those timers.
const keepAlive = setInterval(() => undefined, 1_000);
main()
  .catch((error) => {
    const message = redactError(error instanceof Error ? error.message : String(error));
    console.error(message);
    writeFailureResult(error);
    process.exitCode = 2;
  })
  .finally(() => clearInterval(keepAlive));
