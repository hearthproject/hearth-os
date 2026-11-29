// Synthetic benchmark harness.
//
// This does not call a model. Each task ships a scripted model that emits the
// same tool calls an agent would emit, so the full runtime, tools, test
// command and report path can be exercised offline. The report is explicitly
// marked `synthetic_fixture`; it must never be presented as a model score.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CODING_RUN_BUDGET,
  createAgentState,
  createBuiltinTools,
  defaultTaskPermissions,
  runAgent
} from "../../packages/agent-runtime/src/index.ts";
import type { AgentModel, AgentMessage, AgentToolCall, AgentToolDefinition } from "../../packages/agent-runtime/src/types.ts";

type Step =
  | { call: string; arguments: Record<string, unknown> }
  | { finish: string };

interface FixtureTask {
  id: string;
  prompt: string;
  steps: Step[];
  testCommand: string;
  testTimeoutMs?: number;
  expected: "pass" | "fail" | "timeout";
}

const ROOT = resolve(import.meta.dirname, "..", "..");
const FIXTURES = join(ROOT, "bench", "fixtures", "terminal-mini");
const TASKS: FixtureTask[] = [
  {
    id: "pass",
    prompt: "Verify the sum implementation and leave the repository green.",
    testCommand: "node test.js",
    expected: "pass",
    steps: [{ call: "shell", arguments: { command: "node test.js" } }, { finish: "sum 已验证通过" }]
  },
  {
    id: "fail",
    prompt: "Verify the sum implementation and leave the repository green.",
    testCommand: "node test.js",
    expected: "fail",
    steps: [{ call: "shell", arguments: { command: "node test.js" } }, { finish: "测试失败但按脚本结束" }]
  },
  {
    id: "timeout",
    prompt: "Run a long command and report the outcome.",
    testCommand: "node -e \"setTimeout(()=>process.exit(1), 3000)\"",
    testTimeoutMs: 1_000,
    expected: "timeout",
    steps: [{ call: "shell", arguments: { command: "node -e \"setTimeout(()=>{}, 3000)\"" } }, { finish: "长命令被截断" }]
  }
];

function arg(name: string, fallback: string): string;
function arg(name: string, fallback?: string): string | undefined;
function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function callId(step: number): string {
  return `fixture-call-${step + 1}`;
}

function scriptedModel(steps: Step[]): AgentModel {
  return async (
    messages: AgentMessage[],
    _tools: AgentToolDefinition[],
    _onDelta: (text: string) => void
  ) => {
    const turn = messages.filter((message) => message.role === "assistant").length;
    const step = steps[Math.min(turn, steps.length - 1)];
    if (!step) throw new Error("fixture script is empty");
    if ("finish" in step) {
      return {
        content: "",
        toolCalls: [{ id: callId(turn), name: "finish_task", arguments: { summary: step.finish }, rawArguments: JSON.stringify({ summary: step.finish }) }],
        usage: { inputTokens: 0, outputTokens: 0 },
        finishReason: "tool_calls"
      };
    }
    const rawArguments = JSON.stringify(step.arguments);
    return {
      content: "",
      toolCalls: [{ id: callId(turn), name: step.call, arguments: step.arguments, rawArguments } satisfies AgentToolCall],
      usage: { inputTokens: 0, outputTokens: 0 },
      finishReason: "tool_calls"
    };
  };
}

interface FixtureResult {
  id: string;
  expected: "pass" | "fail" | "timeout";
  agentStatus: string;
  testExitCode: number | null;
  passed: boolean;
  durationMs: number;
  failureKind: "none" | "test_failure" | "test_timeout" | "tool_timeout" | "agent_error";
  matchedExpected: boolean;
  error?: string;
}

function wilson95(passed: number, scored: number): { lower: number; upper: number } | null {
  if (scored === 0) return null;
  const p = passed / scored;
  const z = 1.96;
  const denominator = 1 + z * z / scored;
  const center = (p + z * z / (2 * scored)) / denominator;
  const half = z * Math.sqrt(p * (1 - p) / scored + z * z / (4 * scored * scored)) / denominator;
  return { lower: Math.max(0, center - half), upper: Math.min(1, center + half) };
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? null;
}

async function runFixture(task: FixtureTask, keep: boolean): Promise<FixtureResult> {
  const root = mkdtempSync(join(tmpdir(), `hearth-bench-${task.id}-`));
  const workspaceRoot = join(root, "workspace");
  cpSync(join(FIXTURES, task.id), workspaceRoot, { recursive: true });
  const outDir = join(root, "out");
  mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const permissions = defaultTaskPermissions({
    workspaceRoot,
    outDir,
    networkHosts: [],
    extraTools: ["shell", "shell_output", "shell_kill", "todo_write", "todo_read", "submit_plan"],
    writeRoots: [workspaceRoot, outDir]
  });
  let toolTimeout = false;
  const result = await runAgent({
    model: scriptedModel(task.steps),
    tools: createBuiltinTools(),
    goal: task.prompt,
    systemPrompt: `You are a benchmark fixture agent. Workspace: ${workspaceRoot}`,
    budget: { ...CODING_RUN_BUDGET, maxTurns: 8 },
    permissions,
    workspaceRoot,
    outDir,
    state: createAgentState(workspaceRoot),
    profile: "coding",
    mode: "build",
    toolTimeoutMs: 1_500,
    maxParallelTools: 1,
    requireFinishTool: true,
    isFullPermission: () => false,
    onEvent: (event) => {
      if (event.type === "tool.finished" && /timed out|timeout|ETIMEDOUT/i.test(`${event.result.content} ${event.result.error?.message ?? ""}`)) toolTimeout = true;
    }
  });
  const test = spawnSync(task.testCommand, { cwd: workspaceRoot, encoding: "utf8", shell: true, timeout: task.testTimeoutMs ?? 20_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  const passed = result.status === "completed" && test.status === 0;
  const testTimedOut = test.status === null && Boolean(test.error);
  const failureKind: FixtureResult["failureKind"] = passed
    ? "none"
    : testTimedOut
      ? "test_timeout"
      : toolTimeout
        ? "tool_timeout"
        : test.status !== 0
          ? "test_failure"
          : "agent_error";
  const matchedExpected = task.expected === "pass"
    ? passed
    : task.expected === "fail"
      ? failureKind === "test_failure"
      : failureKind === "test_timeout" || failureKind === "tool_timeout";
  const record: FixtureResult = {
    id: task.id,
    expected: task.expected,
    agentStatus: result.status,
    testExitCode: test.status,
    passed,
    durationMs: Date.now() - started,
    failureKind,
    matchedExpected,
    ...(test.stderr ? { error: test.stderr.slice(0, 2_000) } : {})
  };
  if (!keep) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // A timed-out verifier child can still hold the directory on Windows.
      // Leave it for the OS temp cleaner instead of failing the benchmark.
    }
  }
  return record;
}

async function main(): Promise<void> {
  const reportPath = resolve(arg("report", join(ROOT, "bench", "reports", "terminal-mini.json")));
  const keep = arg("keep") === "true";
  mkdirSync(join(reportPath, ".."), { recursive: true });
  const results: FixtureResult[] = [];
  for (const task of TASKS) {
    process.stderr.write(`[bench] ${task.id}\n`);
    results.push(await runFixture(task, keep));
  }
  const passed = results.filter((result) => result.passed).length;
  const scored = results.length;
  const durations = results.map((result) => result.durationMs);
  const report = {
    provenance: "synthetic_fixture" as const,
    model: "scripted:terminal-mini",
    generatedAt: new Date().toISOString(),
    tasks: results,
    summary: {
      scored,
      passed,
      fixturesMatched: results.filter((result) => result.matchedExpected).length,
      passRate: scored === 0 ? null : Math.round(passed / scored * 10_000) / 100,
      wilson95: wilson95(passed, scored),
      p50DurationMs: percentile(durations, 0.5),
      p95DurationMs: percentile(durations, 0.95),
      costUsd: 0,
      failures: results.filter((result) => !result.passed).map((result) => ({ id: result.id, kind: result.failureKind, matchedExpected: result.matchedExpected }))
    }
  };
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ report: reportPath, passed, scored, fixturesMatched: report.summary.fixturesMatched, failures: report.summary.failures }, null, 2));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
