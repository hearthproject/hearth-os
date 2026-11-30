#!/usr/bin/env node
/**
 * Child half of the real kill -9 demo. It commits T1 (dispatched), performs the
 * side effect, then hangs inside the tool so the parent can terminate the
 * process while the outcome is still unknown.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { JsonlOperationLedger } from "../../packages/agent-runtime/src/operations/journal-ledger.ts";
import { runAgent } from "../../packages/agent-runtime/src/runtime.ts";
import { createFakeModel, fakeToolCall } from "../../packages/agent-runtime/src/test-support/fake-model.ts";
import type { AgentTool } from "../../packages/agent-runtime/src/types.ts";

const root = process.argv[2];
if (!root) throw new Error("missing workspace root");

const effectPath = join(root, "effect.txt");
const markerPath = join(root, "dispatched.marker");
const ledger = new JsonlOperationLedger({ path: join(root, "operations.jsonl") });

const tool: AgentTool = {
  definition: {
    name: "dangerous_write",
    description: "Write the effect once, then hang before returning a result.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    effect: "local_write"
  },
  execute: async () => {
    writeFileSync(effectPath, "one\n", "utf8");
    writeFileSync(markerPath, "dispatched\n", "utf8");
    // Keep the event loop alive so the parent can kill a live process.
    await new Promise((resolve) => setTimeout(resolve, 3_600_000));
    return { content: "unreachable" };
  }
};

const model = createFakeModel([
  { toolCalls: [fakeToolCall("dangerous_write", {}, "call-1")] },
  { content: "done", finishReason: "stop" }
]);

await runAgent({
  model: model.model,
  tools: [tool],
  goal: "write exactly once",
  systemPrompt: "crash demo",
  workspaceRoot: root,
  outDir: join(root, "out"),
  permissions: { tools: ["dangerous_write"], readRoots: [root], writeRoots: [root], networkHosts: [], fullAccess: true },
  budget: { maxTurns: 4, maxToolCalls: 4, maxDurationMs: 60_000 },
  runId: "demo-crash",
  taskId: "demo-crash",
  operationLedger: ledger,
  requireFinishTool: false,
  stopOnToolError: false
});
