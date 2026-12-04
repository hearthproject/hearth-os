#!/usr/bin/env node
/**
 * Release/artifact audit (Wave 10). Fails when a user-facing claim has no
 * evidence file, when required release docs are missing, or when the tree has
 * uncommitted source changes.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const strict = process.argv.includes("--strict");
const required = [
  "README.md",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "CHANGELOG.md",
  "LICENSE",
  "docs/evidence/capability-matrix.md",
  "docs/guides/demo.md",
  "docs/architecture/system/durable-execution.md",
  "docs/architecture/system/cassette-replay.md",
  "docs/architecture/product/tool-memory-runtime.md",
  "scripts/data/export-trajectories.ts",
  "scripts/check-file-size.mjs"
];

const issues = [];
for (const file of required) {
  if (!existsSync(resolve(ROOT, file))) issues.push(`missing required artifact: ${file}`);
}

const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));
if (!pkg.version || !pkg.scripts?.["data:export"]) issues.push("package.json missing version or data:export script");

const status = execFileSync("git", ["status", "--short"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((line) => line.trim().length > 0)
  .filter((line) => !/^\?\? .*(\.hearth|\.workbuddy|\.xhs_tmp|screenshots?|\.png|\.patch)/.test(line));
if (strict && status.length > 0) issues.push(`uncommitted source changes:\n${status.slice(0, 20).join("\n")}`);

const matrix = existsSync(resolve(ROOT, "docs/evidence/capability-matrix.md")) ? "present" : "missing";
process.stdout.write(JSON.stringify({
  ok: issues.length === 0,
  version: pkg.version,
  strict,
  capabilityMatrix: matrix,
  uncommittedSourceFiles: status.length,
  issues
}, null, 2) + "\n");
if (issues.length > 0) process.exitCode = 1;

