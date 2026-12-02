#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evalRoot = resolve(repoRoot, "../hearth-eval");
const logPath = join(repoRoot, "reports", "demo", "eight-minute-last-run.md");
const results = [];

function run(step, cwd, command, args) {
  const started = Date.now();
  console.log(`\n[${step}] ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: process.platform === "win32", windowsHide: true });
  const durationMs = Date.now() - started;
  const ok = result.status === 0;
  results.push({ step, command: `${command} ${args.join(" ")}`, ok, durationMs });
  if (!ok) {
    console.error(`\n[demo] step failed: ${step}`);
    finish(false);
    process.exit(result.status ?? 1);
  }
}

function finish(ok) {
  const total = results.reduce((sum, item) => sum + item.durationMs, 0);
  const lines = [
    "# 八分钟离线演示最近一次运行",
    "",
    `生成时间：${new Date().toISOString()}`,
    `结果：${ok ? "PASS" : "FAIL"}`,
    `总耗时：${(total / 1000).toFixed(1)}s`,
    "",
    "| 步骤 | 命令 | 结果 | 耗时 |",
    "| --- | --- | --- | --- |",
    ...results.map((item) => `| ${item.step} | \`${item.command}\` | ${item.ok ? "pass" : "fail"} | ${(item.durationMs / 1000).toFixed(1)}s |`),
    "",
    "本演示使用基准夹具、一次真实 SIGKILL 恢复和确定性崩溃注入，不调用模型，也不产生基准分数。",
    ""
  ];
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(logPath, lines.join("\n"), "utf8");
  console.log(`\n[demo] log -> ${logPath}`);
}

run("1 fixture bench", repoRoot, "npm", ["run", "bench:fixture"]);
run("2 crash/recovery matrix", repoRoot, "npm", ["run", "test:longrun"]);
run("3 ledger + cassette", repoRoot, "npx", ["vitest", "run", "packages/agent-runtime/src/operations/runtime-operations.test.ts", "packages/agent-runtime/src/harness/cassette.test.ts"]);
run("4 real kill -9 recovery", repoRoot, "npm", ["run", "demo:crash"]);
run("5 eval catalog", evalRoot, "npx", ["tsx", "packages/eval-cli/src/index.ts", "validate", "--repo", ".", "--json"]);

if (process.env.HEARTH_DEMO_DOCKER === "1") {
  run("6 docker sandbox", repoRoot, "npx", ["vitest", "run", "apps/server/src/sandbox/docker-integration.test.ts"]);
} else {
  console.log("\n[6 docker sandbox] skipped (set HEARTH_DEMO_DOCKER=1 to run)");
}

finish(true);
