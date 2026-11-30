// SWE-bench adapter. It loads instances, materializes a writable repository
// snapshot, applies the model patch, runs the official verifier command with a
// timeout, and rolls the snapshot back. It never downloads the real dataset or
// runs a real model; fixture tests exercise the git and verifier bridge.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface SwebenchInstance {
  instance_id: string;
  repo: string;
  base_commit: string;
  problem_statement: string;
  patch?: string;
  test_patch?: string;
  FAIL_TO_PASS?: string[];
  PASS_TO_PASS?: string[];
  testCommand?: string;
  testTimeoutSeconds?: number;
}

export interface VerifierResult {
  exitCode: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

export function loadInstances(path: string): SwebenchInstance[] {
  return readFileSync(resolve(path), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as SwebenchInstance)
    .filter((instance) => instance.instance_id && instance.repo);
}

export function snapshotRepository(source: string, target: string): void {
  if (!existsSync(join(source, ".git"))) throw new Error(`Not a git repository: ${source}`);
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
}

function git(repoDir: string, args: string[], timeoutMs = 120_000): VerifierResult {
  const result = spawnSync("git", ["-C", repoDir, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024
  });
  return {
    exitCode: result.status,
    timedOut: Boolean(result.error && result.signal === "SIGTERM"),
    stdout: (result.stdout ?? "").slice(0, 8_000),
    stderr: (result.stderr ?? "").slice(0, 8_000)
  };
}

export function applyPatch(repoDir: string, patch: string): VerifierResult {
  if (!patch.trim()) return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
  const patchFile = join(repoDir, ".hearth", "swebench.patch");
  mkdirSync(dirname(patchFile), { recursive: true });
  writeFileSync(patchFile, patch, "utf8");
  const check = git(repoDir, ["apply", "--check", patchFile]);
  if (check.exitCode !== 0) return check;
  return git(repoDir, ["apply", patchFile]);
}

export function rollbackPatch(repoDir: string, patch: string): VerifierResult {
  if (!patch.trim()) return { exitCode: 0, timedOut: false, stdout: "", stderr: "" };
  git(repoDir, ["reset", "--hard", "HEAD"]);
  return git(repoDir, ["clean", "-fd"]);
}

export function verifierCommand(instance: SwebenchInstance): { command: string; timeoutSeconds: number } {
  return {
    command: instance.testCommand ?? "python -m pytest -q",
    timeoutSeconds: instance.testTimeoutSeconds ?? 600
  };
}

export function runVerifier(repoDir: string, instance: SwebenchInstance): VerifierResult {
  const spec = verifierCommand(instance);
  const result = spawnSync(spec.command, {
    cwd: repoDir,
    shell: true,
    encoding: "utf8",
    timeout: spec.timeoutSeconds * 1_000,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024
  });
  return {
    exitCode: result.status,
    timedOut: Boolean(result.error && result.signal === "SIGTERM"),
    stdout: (result.stdout ?? "").slice(-16_000),
    stderr: (result.stderr ?? "").slice(-8_000)
  };
}

interface Runner {
  (instance: SwebenchInstance, repoDir: string): Promise<{ patch: string; status: string; durationMs: number; error?: string }>;
}

export async function runInstance(input: {
  instance: SwebenchInstance;
  repoSource: string;
  snapshotRoot: string;
  runner?: Runner;
}): Promise<Record<string, unknown>> {
  const instanceDir = join(input.snapshotRoot, input.instance.instance_id.replace(/[^A-Za-z0-9._-]/g, "-"));
  const started = Date.now();
  snapshotRepository(input.repoSource, instanceDir);
  const model = input.runner
    ? await input.runner(input.instance, instanceDir)
    : { patch: "", status: "skipped", durationMs: 0, error: "no runner supplied" };
  const applied = applyPatch(instanceDir, model.patch);
  const verifier = applied.exitCode === 0 ? runVerifier(instanceDir, input.instance) : null;
  const passed = Boolean(verifier && verifier.exitCode === 0 && !verifier.timedOut);
  const patchFile = model.patch ? join(input.snapshotRoot, "_patches", `${input.instance.instance_id.replace(/[^A-Za-z0-9._-]/g, "-")}.patch`) : undefined;
  if (patchFile) {
    mkdirSync(dirname(patchFile), { recursive: true });
    writeFileSync(patchFile, model.patch, "utf8");
  }
  const result = {
    instanceId: input.instance.instance_id,
    repo: input.instance.repo,
    baseCommit: input.instance.base_commit,
    modelStatus: model.status,
    patchApplied: applied.exitCode === 0,
    verifierExitCode: verifier?.exitCode ?? null,
    verifierTimedOut: verifier?.timedOut ?? false,
    passed,
    durationMs: Date.now() - started,
    ...(patchFile ? { patchFile } : {}),
    ...(model.error ? { error: model.error } : {}),
    ...(applied.exitCode !== 0 ? { patchError: applied.stderr } : {}),
    ...(verifier ? { verifierStdout: verifier.stdout, verifierStderr: verifier.stderr } : {})
  };
  rollbackPatch(instanceDir, model.patch);
  return result;
}

export async function main(): Promise<void> {
  const dataset = resolve(arg("dataset") ?? "");
  const repoSource = resolve(required("repo-dir"));
  const outDir = resolve(required("out"));
  const maxTasks = Math.max(1, Number(arg("max-tasks", "0")) || Number.MAX_SAFE_INTEGER);
  const instances = loadInstances(dataset).slice(0, maxTasks);
  const dryRun = process.argv.includes("--dry-run");
  mkdirSync(outDir, { recursive: true });
  const results: unknown[] = [];
  for (const instance of instances) {
    if (dryRun) {
      const spec = verifierCommand(instance);
      results.push({ instanceId: instance.instance_id, repo: instance.repo, verifier: spec.command, timeoutSeconds: spec.timeoutSeconds });
      continue;
    }
    results.push(await runInstance({ instance, repoSource, snapshotRoot: join(outDir, "snapshots") }));
  }
  const payload = {
    schemaVersion: "hearth-swebench-run/1",
    provenance: process.argv.includes("--dry-run") ? "dry_run" : "fixture",
    dataset,
    repoSource,
    total: results.length,
    results
  };
  writeFileSync(join(outDir, "swebench.json"), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({ out: join(outDir, "swebench.json"), total: results.length }, null, 2));
}

function arg(name: string, fallback: string): string;
function arg(name: string, fallback?: string): string | undefined;
function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

function required(name: string, fallback?: string): string {
  const value = arg(name, fallback);
  if (!value) throw new Error(`Missing --${name}`);
  return value;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
