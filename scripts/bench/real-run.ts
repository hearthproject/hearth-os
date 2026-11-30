#!/usr/bin/env node
/**
 * Guarded entry point for real benchmark runs.
 *
 * The plan requires every real dataset run to be explicit, budgeted and
 * opt-in. This wrapper refuses to start unless:
 *   - HEARTH_ALLOW_REAL_BENCH=1
 *   - --suite, --model, --pricing, --max-usd and --max-tasks are supplied
 *
 * It never runs from CI. The synthetic fixture path (`npm run bench:fixture`)
 * is the default evidence path and does not call this script.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function fail(message: string): never {
  process.stderr.write(`[bench:real-run] ${message}\n`);
  process.exit(1);
}

const allow = process.env.HEARTH_ALLOW_REAL_BENCH === "1";
if (!allow) {
  fail(
    "Real benchmark runs are disabled. Set HEARTH_ALLOW_REAL_BENCH=1 explicitly; " +
      "CI never sets this variable. Use `npm run bench:fixture` for the synthetic evidence path."
  );
}

const suitePath = arg("suite");
const model = arg("model");
const pricing = arg("pricing");
const maxUsd = arg("max-usd");
const maxTasks = arg("max-tasks");
for (const [name, value] of Object.entries({ suite: suitePath, model, pricing, "max-usd": maxUsd, "max-tasks": maxTasks })) {
  if (!value) fail(`Missing --${name}. Real runs must be explicit about dataset, model, pricing and budget.`);
}

const absoluteSuite = resolve(suitePath!);
if (!existsSync(absoluteSuite)) fail(`Suite file not found: ${absoluteSuite}`);

const taskCount = readFileSync(absoluteSuite, "utf8").split(/\r?\n/).filter(Boolean).length;
const budget = Number(maxUsd);
if (!Number.isFinite(budget) || budget <= 0) fail("--max-usd must be a positive number.");
const limit = Number(maxTasks);
if (!Number.isInteger(limit) || limit <= 0) fail("--max-tasks must be a positive integer.");
if (limit > taskCount) fail(`--max-tasks ${limit} exceeds the suite size ${taskCount}.`);

const script = resolve(dirname(fileURLToPath(import.meta.url)), "run-suite.ts");
const tsxCli = resolve(dirname(fileURLToPath(import.meta.url)), "../../node_modules/tsx/dist/cli.mjs");
process.stdout.write(
  `[bench:real-run] suite=${absoluteSuite} tasks=${taskCount} run=${limit} ` +
    `model=${model} pricing=${pricing} maxUsd=${budget}\n`
);
process.stdout.write("[bench:real-run] Ctrl+C stops the suite; the report keeps completed trials.\n");

const passthrough = process.argv.slice(2);
if (!passthrough.includes("--provenance")) passthrough.push("--provenance", "real_run");
const result = spawnSync(process.execPath, [tsxCli, script, ...passthrough], { stdio: "inherit" });
process.exit(result.status ?? 1);
