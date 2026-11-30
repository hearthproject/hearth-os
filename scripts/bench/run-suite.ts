import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

interface SuiteTask {
  id: string;
  workspace: string;
  prompt: string;
  testCommand?: string;
  testTimeoutSeconds?: number;
  copy?: boolean;
}

type AgentStatus = "completed" | "failed" | "cancelled" | "budget_exceeded" | "error";
type FailureCategory = "none" | "agent_error" | "timeout" | "test_failure" | "budget_exceeded" | "infra";

interface SuiteResult {
  id: string;
  agentStatus: AgentStatus;
  testExitCode: number | null;
  passed: boolean;
  durationMs: number;
  attempts: number;
  failureCategory: FailureCategory;
  startedAt: string;
  finishedAt: string;
  patchFile?: string;
  artifacts?: string[];
  usage?: Record<string, unknown>;
  error?: string;
}

interface AgentOutput {
  status?: AgentStatus;
  usage?: Record<string, unknown>;
  outputs?: unknown;
}

function arg(name: string, fallback: string): string;
function arg(name: string, fallback?: string): string | undefined;
function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function required(name: string, fallback?: string): string {
  const value = arg(name, fallback);
  if (!value) throw new Error(`Missing --${name}`);
  return value;
}

function assertRealRunAllowed(): void {
  const provenance = arg("provenance", "model_run");
  if (provenance === "synthetic_fixture") return;
  if (process.env.HEARTH_ALLOW_REAL_BENCH !== "1") {
    throw new Error(
      "Real benchmark runs are disabled. Use `npm run bench:fixture` for synthetic evidence, " +
        "or set HEARTH_ALLOW_REAL_BENCH=1 and pass --max-usd/--max-tasks explicitly."
    );
  }
  const maxTasks = Number(arg("max-tasks", "0"));
  const maxUsd = Number(arg("max-usd", "0"));
  if (!Number.isInteger(maxTasks) || maxTasks <= 0) throw new Error("Real runs require an explicit positive --max-tasks.");
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) throw new Error("Real runs require an explicit positive --max-usd.");
}

async function main(): Promise<void> {
  assertRealRunAllowed();
  const suiteStarted = Date.now();
  const startedAt = new Date(suiteStarted).toISOString();
  const suitePath = resolve(required("suite"));
  const reportPath = resolve(required("report", "public-benchmark.json"));
  const outRoot = resolve(required("out", join(tmpdir(), "hearth-public-bench")));
  const maxTasks = Math.max(1, Number(arg("max-tasks", "0")) || Number.MAX_SAFE_INTEGER);
  const maxUsd = Math.max(0, Number(arg("max-usd", "0")) || 0);
  const workers = Math.max(1, Number(arg("workers", "1")) || 1);
  const retries = Math.max(0, Number(arg("retries", "0")) || 0);
  const quotaMs = Math.max(0, Number(arg("quota-minutes", "0")) || 0) * 60_000;
  const keep = arg("keep") === "true";
  const resume = flag("resume");
  const tasks = readFileSync(suitePath, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as SuiteTask);
  mkdirSync(outRoot, { recursive: true });

  const previous = resume ? readPreviousResults(reportPath) : [];
  const done = new Map(previous.map((item) => [item.id, item]));
  const pending = tasks.slice(0, maxTasks).filter((task) => !done.get(task.id)?.passed);
  const results: SuiteResult[] = [...done.values()];
  const skipped = { count: 0 };

  let cursor = 0;
  let spentUsd = 0;
  const runWorker = async (): Promise<void> => {
    while (cursor < pending.length) {
      if (quotaMs > 0 && Date.now() - suiteStarted > quotaMs) {
        skipped.count = pending.length - cursor;
        cursor = pending.length;
        return;
      }
      if (maxUsd > 0 && spentUsd >= maxUsd) {
        skipped.count = pending.length - cursor;
        cursor = pending.length;
        return;
      }
      const task = pending[cursor++];
      if (!task) return;
      const result = await runTask(task, outRoot, keep, retries);
      spentUsd += Number(result.usage?.costUsd ?? result.usage?.cost ?? 0) || 0;
      results.push(result);
      done.set(task.id, result);
      writeReport(reportPath, buildReport({ suitePath, startedAt, results, workers, skipped: skipped.count, maxUsd, spentUsd }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, pending.length)) }, () => runWorker()));

  const report = buildReport({ suitePath, startedAt, results, workers, skipped: skipped.count, maxUsd, spentUsd });
  writeReport(reportPath, report);
  console.log(JSON.stringify({ report: reportPath, passed: report.totals.passed, total: report.totals.total, skipped: report.totals.skipped }, null, 2));
}

function buildReport(input: {
  suitePath: string;
  startedAt: string;
  results: SuiteResult[];
  workers: number;
  skipped: number;
  maxUsd: number;
  spentUsd: number;
}): Record<string, unknown> {
  const finishedAt = new Date().toISOString();
  const durations = input.results.map((item) => item.durationMs).sort((a, b) => a - b);
  const passed = input.results.filter((item) => item.passed).length;
  const failureCounts: Record<string, number> = {};
  for (const item of input.results) {
    if (item.failureCategory !== "none") failureCounts[item.failureCategory] = (failureCounts[item.failureCategory] ?? 0) + 1;
  }
  return {
    schemaVersion: "hearth-bench-suite-report/1",
    suite: input.suitePath,
    provenance: arg("provenance", "model_run"),
    model: arg("model"),
    sandbox: arg("sandbox", "docker"),
    workers: input.workers,
    startedAt: input.startedAt,
    finishedAt,
    quotaMinutes: Number(arg("quota-minutes", "0")) || 0,
    budget: {
      maxUsd: input.maxUsd,
      spentUsd: Math.round(input.spentUsd * 1_000_000) / 1_000_000
    },
    totals: {
      passed,
      total: input.results.length,
      skipped: input.skipped,
      passRate: input.results.length ? Number((passed / input.results.length).toFixed(4)) : null,
      p50DurationMs: percentile(durations, 0.5),
      p95DurationMs: percentile(durations, 0.95)
    },
    failureCounts,
    results: input.results
  };
}

function writeReport(path: string, report: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

function readPreviousResults(reportPath: string): SuiteResult[] {
  if (!existsSync(reportPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(reportPath, "utf8")) as { results?: SuiteResult[] };
    return Array.isArray(parsed.results) ? parsed.results : [];
  } catch {
    return [];
  }
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? null;
}

async function runTask(task: SuiteTask, outRoot: string, keep: boolean, retries: number): Promise<SuiteResult> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  let workspace = resolve(task.workspace);
  let cleanup: string | null = null;
  if (task.copy !== false) {
    const copyRoot = mkdtempSync(join(tmpdir(), "hearth-bench-task-"));
    workspace = join(copyRoot, task.id.replace(/[^A-Za-z0-9._-]/g, "-"));
    cpSync(resolve(task.workspace), workspace, { recursive: true });
    cleanup = copyRoot;
  }
  const taskOut = join(outRoot, task.id.replace(/[^A-Za-z0-9._-]/g, "-"));
  mkdirSync(taskOut, { recursive: true });

  let attempts = 0;
  let agent: ProcessResult = { stdout: "", stderr: "", status: null, error: "not started", timedOut: false };
  let agentStatus: AgentStatus = "error";
  let parsed: AgentOutput | null = null;
  while (attempts <= retries) {
    attempts++;
    agent = await runProcess(process.execPath, [
      tsxEntry(),
      join(import.meta.dirname, "run-agent.ts"),
      "--workspace", workspace,
      "--goal", task.prompt,
      "--out", taskOut,
      "--base-url", required("base-url", process.env.OPENAI_BASE_URL)!,
      "--model", required("model")!,
      "--api-key", required("api-key", process.env.HEARTH_MODEL_API_KEY ?? process.env.OPENAI_API_KEY)!,
      "--protocol", arg("protocol", "openai-chat")!,
      "--context-window", arg("context-window", "128000")!,
      "--benchmark",
      "--sandbox", arg("sandbox", "docker")!,
      "--json-out", join(taskOut, "agent.json"),
      "--max-duration", arg("task-max-duration-seconds", "1800")!,
      "--max-tokens", arg("task-max-tokens", "240000")!
    ], { timeoutMs: Number(arg("agent-timeout-ms", "3600000")), maxBuffer: 32 * 1024 * 1024 });
    parsed = parseAgentOutput(agent.stdout);
    if (parsed?.status) agentStatus = parsed.status;
    if (agentStatus === "completed" || agentStatus === "failed" || agentStatus === "budget_exceeded" || agentStatus === "cancelled") break;
  }

  const test = task.testCommand
    ? await runProcess(task.testCommand, [], {
        shell: true,
        cwd: workspace,
        timeoutMs: (task.testTimeoutSeconds ?? 600) * 1_000,
        maxBuffer: 16 * 1024 * 1024
      })
    : null;
  const diff = task.copy !== false ? gitDiff(workspace) : "";
  const patchFile = diff ? join(taskOut, "patch.diff") : undefined;
  if (patchFile) writeFileSync(patchFile, diff, "utf8");
  const artifacts = listArtifacts(taskOut);
  const error = agent.error ?? (test && test.status !== 0 ? (test.stderr || test.stdout || "").slice(0, 4_000) : undefined);
  const passed = agentStatus === "completed" && (test?.status ?? 0) === 0;
  const failureCategory = classifyFailure({ agentStatus, testStatus: test?.status ?? null, timedOut: agent.timedOut, error });
  if (cleanup && !keep) rmSync(cleanup, { recursive: true, force: true });
  return {
    id: task.id,
    agentStatus,
    testExitCode: test?.status ?? null,
    passed,
    durationMs: Date.now() - started,
    attempts,
    failureCategory,
    startedAt,
    finishedAt: new Date().toISOString(),
    ...(patchFile ? { patchFile } : {}),
    ...(artifacts.length ? { artifacts } : {}),
    ...(parsed?.usage ? { usage: parsed.usage } : {}),
    ...(error ? { error } : {})
  };
}

function classifyFailure(input: { agentStatus: AgentStatus; testStatus: number | null; timedOut: boolean; error?: string }): FailureCategory {
  if (input.agentStatus === "completed" && (input.testStatus ?? 0) === 0) return "none";
  if (input.agentStatus === "budget_exceeded") return "budget_exceeded";
  if (input.timedOut || input.error?.toLowerCase().includes("timeout")) return "timeout";
  if (input.agentStatus === "completed") return "test_failure";
  if (input.agentStatus === "error") return input.error ? "infra" : "agent_error";
  return "agent_error";
}

function listArtifacts(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && !entry.name.endsWith("agent.json")) found.push(relative(dir, full));
    }
  };
  try {
    walk(dir);
  } catch {
    return [];
  }
  return found.slice(0, 200);
}

interface ProcessResult {
  stdout: string;
  stderr: string;
  status: number | null;
  error?: string;
  timedOut: boolean;
}

function runProcess(command: string, args: string[], options: { cwd?: string; timeoutMs?: number; maxBuffer?: number; shell?: boolean }): Promise<ProcessResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: options.shell ?? false,
      windowsHide: true,
      env: process.env
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const maxBuffer = options.maxBuffer ?? 16 * 1024 * 1024;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs ?? 3_600_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < maxBuffer) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < maxBuffer) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, status: null, error: error.message, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ stdout, stderr, status: code, ...(timedOut ? { error: "timeout", timedOut: true } : { timedOut: false }) });
    });
  });
}

function tsxEntry(): string {
  return resolve(import.meta.dirname, "..", "..", "node_modules", "tsx", "dist", "cli.mjs");
}

function parseAgentOutput(stdout: string): AgentOutput | null {
  const start = stdout.indexOf("{");
  if (start < 0) return null;
  try {
    return JSON.parse(stdout.slice(start)) as AgentOutput;
  } catch {
    return null;
  }
}

function gitDiff(workspace: string): string {
  if (!existsSync(join(workspace, ".git"))) return "";
  const result = spawnSync("git", ["-C", workspace, "diff", "--binary"], { encoding: "utf8", timeout: 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : "";
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
