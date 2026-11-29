import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { applyPatch, loadInstances, runInstance, rollbackPatch, verifierCommand } from "../../../scripts/bench/swebench.ts";

function git(repo: string, args: string[]): void {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`${args.join(" ")} failed: ${result.stderr}`);
}

function fixtureRepo(): { repo: string; patch: string } {
  const root = mkdtempSync(join(tmpdir(), "hearth-swebench-"));
  git(root, ["init"]);
  git(root, ["config", "user.email", "bench@example.com"]);
  git(root, ["config", "user.name", "Bench"]);
  writeFileSync(join(root, "sum.js"), "module.exports = (a, b) => a - b;\n", "utf8");
  git(root, ["add", "sum.js"]);
  git(root, ["commit", "-m", "initial"]);
  const patch = [
    "diff --git a/sum.js b/sum.js",
    "index 1111111..2222222 100644",
    "--- a/sum.js",
    "+++ b/sum.js",
    "@@ -1 +1 @@",
    "-module.exports = (a, b) => a - b;",
    "+module.exports = (a, b) => a + b;",
    ""
  ].join("\n");
  return { repo: root, patch };
}

describe("swebench adapter", () => {
  it("loads JSONL instances and picks the verifier command", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-swebench-jsonl-"));
    const path = join(root, "instances.jsonl");
    writeFileSync(path, JSON.stringify({ instance_id: "fixture-1", repo: "local", base_commit: "deadbeef", problem_statement: "fix", testCommand: "node test.js" }) + "\n", "utf8");
    const instances = loadInstances(path);
    expect(instances).toHaveLength(1);
    expect(verifierCommand(instances[0]!).command).toBe("node test.js");
  });

  it("applies and rolls back a model patch", () => {
    const { repo, patch } = fixtureRepo();
    const applied = applyPatch(repo, patch);
    expect(applied.exitCode).toBe(0);
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a + b");
    const rolled = rollbackPatch(repo, patch);
    expect(rolled.exitCode).toBe(0);
    expect(readFileSync(join(repo, "sum.js"), "utf8")).toContain("a - b");
  });

  it("runs a fixture instance through patch, verifier and rollback", async () => {
    const { repo } = fixtureRepo();
    const out = mkdtempSync(join(tmpdir(), "hearth-swebench-run-"));
    const result = await runInstance({
      instance: {
        instance_id: "fixture-pass",
        repo: "local",
        base_commit: "HEAD",
        problem_statement: "make sum add",
        testCommand: "node -e \"if(require('./sum.js')(2,3)!==5)process.exit(1)\""
      },
      repoSource: repo,
      snapshotRoot: out,
      runner: async () => ({
        status: "completed",
        durationMs: 1,
        patch: "diff --git a/sum.js b/sum.js\n--- a/sum.js\n+++ b/sum.js\n@@ -1 +1 @@\n-module.exports = (a, b) => a - b;\n+module.exports = (a, b) => a + b;\n"
      })
    });
    expect(result.patchApplied).toBe(true);
    expect(result.verifierExitCode).toBe(0);
    expect(result.passed).toBe(true);
    expect(readFileSync(join(out, "fixture-pass", "sum.js"), "utf8")).toContain("a - b");
  });
});
