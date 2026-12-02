#!/usr/bin/env node
/**
 * Real process-kill demo: the child commits T1, writes the side effect, then is
 * SIGKILLed before T2. The parent marks the dispatched operation unknown, reruns
 * the same tool call, and proves the effect was not repeated.
 *
 * This is deliberately a real kill, not a deterministic hook: deterministic
 * crash injection lives in the long-run matrix and cannot prove kernel timing.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JsonlOperationLedger } from "../../packages/agent-runtime/src/operations/journal-ledger.ts";
import { runAgent } from "../../packages/agent-runtime/src/runtime.ts";
import { createFakeModel, fakeToolCall } from "../../packages/agent-runtime/src/test-support/fake-model.ts";
import type { AgentTool } from "../../packages/agent-runtime/src/types.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tsxCli = join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
const childScript = join(repoRoot, "scripts", "demo", "crash-child.ts");
const reportPath = join(repoRoot, "reports", "demo", "crash-recovery-last-run.md");
const root = mkdtempSync(join(tmpdir(), "hearth-kill9-"));
const effectPath = join(root, "effect.txt");
const markerPath = join(root, "dispatched.marker");

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
const record = (name: string, ok: boolean, detail: string): void => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForMarker(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(markerPath)) return true;
    await sleep(50);
  }
  return false;
}

function hashFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function finish(ok: boolean, extra: Record<string, unknown>): void {
  const lines = [
    "# 真实强制终止后的恢复最近一次运行",
    "",
    `生成时间：${new Date().toISOString()}`,
    `结果：${ok ? "PASS" : "FAIL"}`,
    `工作区：\`${root}\``,
    "",
    `- 终止信号：${String(extra.signal ?? "SIGKILL")}`,
    `- 子进程退出码：${String(extra.exitCode ?? "null")}`,
    `- 账本原阶段：${String(extra.beforePhase ?? "?")}`,
    `- 账本变更后阶段：${String(extra.afterPhase ?? "?")}`,
    `- 重跑是否执行工具：${String(extra.rerunExecutions ?? "?")}`,
    `- 副作用文件 sha256 是否不变：${String(extra.hashUnchanged ?? "?")}`,
    "",
    "| 检查项 | 结果 | 详情 |",
    "| --- | --- | --- |",
    ...checks.map((check) => `| ${check.name} | ${check.ok ? "PASS" : "FAIL"} | ${check.detail.replace(/\|/g, "\\|")} |`),
    "",
    "子进程是真实 Node 进程，并由 SIGKILL 终止；重跑经过真实运行时防重放保护。",
    ""
  ];
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, lines.join("\n"), "utf8");
  console.log(`\n[crash] report -> ${reportPath}`);
  if (!ok) process.exitCode = 1;
}

async function main(): Promise<void> {
  if (!existsSync(tsxCli)) throw new Error(`tsx CLI missing: ${tsxCli}`);
  console.log(`[crash] workspace ${root}`);
  const child = spawn(process.execPath, [tsxCli, childScript, root], { cwd: repoRoot, stdio: "inherit", windowsHide: true });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  });

  const marked = await waitForMarker(20_000);
  record("child reached T1 and wrote the effect", marked, marked ? "dispatched.marker observed" : "timed out waiting for dispatched.marker");
  if (!marked) {
    child.kill("SIGKILL");
    await exited;
    finish(false, {});
    return;
  }

  const effectHash = hashFile(effectPath);
  child.kill("SIGKILL");
  const exit = await exited;
  record("process was killed before T2", exit.code !== 0, `exit=${String(exit.code)} signal=${String(exit.signal)}`);

  const ledgerPath = join(root, "operations.jsonl");
  const ledger = new JsonlOperationLedger({ path: ledgerPath });
  const before = await ledger.get("demo-crash:call-1");
  record("ledger survived the kill", Boolean(before), before ? `phase=${before.phase}` : "operation missing");
  record("outcome is not settled after the kill", before?.phase === "dispatched", `phase=${before?.phase ?? "null"}`);

  await ledger.settle({ operationId: "demo-crash:call-1", phase: "unknown", errorCode: "PROCESS_CRASH" });
  const after = await ledger.get("demo-crash:call-1");
  record("dispatched operation is marked unknown", after?.phase === "unknown", `phase=${after?.phase ?? "null"}`);

  let rerunExecutions = 0;
  const replayTool: AgentTool = {
    definition: {
      name: "dangerous_write",
      description: "Must never run during replay.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      effect: "local_write"
    },
    execute: async () => {
      rerunExecutions += 1;
      writeFileSync(effectPath, "duplicate\n", "utf8");
      return { content: "duplicate" };
    }
  };
  const model = createFakeModel([
    { toolCalls: [fakeToolCall("dangerous_write", {}, "call-1")] },
    { content: "done", finishReason: "stop" }
  ]);
  await runAgent({
    model: model.model,
    tools: [replayTool],
    goal: "replay after crash",
    systemPrompt: "kill demo",
    workspaceRoot: root,
    outDir: join(root, "replay-out"),
    permissions: { tools: ["dangerous_write"], readRoots: [root], writeRoots: [root], networkHosts: [], fullAccess: true },
    budget: { maxTurns: 4, maxToolCalls: 4, maxDurationMs: 30_000 },
    runId: "demo-crash",
    taskId: "demo-crash",
    operationLedger: ledger,
    requireFinishTool: false,
    stopOnToolError: false
  });
  record("rerun did not execute the tool", rerunExecutions === 0, `executions=${rerunExecutions}`);

  const afterHash = hashFile(effectPath);
  const hashUnchanged = afterHash === effectHash;
  record("effect was not duplicated", hashUnchanged, `sha256 ${afterHash.slice(0, 12)}...`);

  const extra = {
    signal: exit.signal,
    exitCode: exit.code,
    beforePhase: before?.phase,
    afterPhase: after?.phase,
    rerunExecutions,
    hashUnchanged
  };
  finish(checks.every((check) => check.ok), extra);
  rmSync(root, { recursive: true, force: true });
}

await main();
