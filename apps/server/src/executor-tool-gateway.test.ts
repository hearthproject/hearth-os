import { describe, expect, it } from "vitest";
import type { AgentTool, OperationFact, OperationLedger } from "@hearth/agent-runtime";
import { executeExecutorTool } from "./executor-tool-gateway.ts";

function fact(input: Partial<OperationFact> = {}): OperationFact {
  const now = new Date().toISOString();
  return {
    operationId: "run-1:call-1",
    runId: "run-1",
    taskId: "task-1",
    toolCallId: "call-1",
    toolName: "test_tool",
    argsHash: "hash",
    effect: "read",
    phase: "prepared",
    attempt: 1,
    beforeDigest: null,
    workspaceDigest: null,
    permissionsDigest: null,
    startedAt: now,
    dispatchedAt: null,
    settledAt: null,
    resultDigest: null,
    outputRef: null,
    errorCode: null,
    effectRef: null,
    receipt: null,
    cleanupState: "none",
    cleanupAttempts: 0,
    resources: [],
    cleanupError: null,
    cleanupAt: null,
    updatedAt: now,
    ...input
  };
}

function ledger(sink: string[]): OperationLedger {
  return {
    async prepare(input) {
      sink.push("prepare");
      return fact({ operationId: input.operationId, effect: input.effect });
    },
    async dispatch(input) {
      sink.push("dispatch");
      return fact({ operationId: input.operationId, phase: "dispatched" });
    },
    async settle(input) {
      sink.push(`settle:${input.phase}`);
      return fact({ operationId: input.operationId, phase: input.phase });
    },
    async settleCleanup(input) {
      return fact({ operationId: input.operationId });
    },
    async get() {
      return null;
    },
    async listUnsettled() {
      return [];
    }
  };
}

function tool(result: Awaited<ReturnType<AgentTool["execute"]>>, effect: AgentTool["definition"]["effect"] = "read"): AgentTool {
  return {
    definition: {
      name: "test_tool",
      description: "test",
      parameters: { type: "object" },
      effect
    },
    execute: async () => result
  };
}

const context = {
  workspaceRoot: "D:/workspace",
  outDir: "D:/workspace/out",
  permissions: { readRoots: [], writeRoots: [], networkHosts: [], tools: ["test_tool"], approvalMode: "custom", networkMode: "deny" }
} as never;

describe("dynamic executor tool gateway", () => {
  it("writes prepare, dispatch and settled phases around a read tool", async () => {
    const phases: string[] = [];
    const result = await executeExecutorTool({
      tool: tool({ content: "ok" }),
      call: { id: "call-1", name: "test_tool", arguments: {}, rawArguments: "{}" },
      context,
      taskId: "task-1",
      runId: "run-1",
      signal: new AbortController().signal,
      ledger: ledger(phases)
    });
    expect(result.content).toBe("ok");
    expect(phases).toEqual(["prepare", "dispatch", "settle:settled"]);
    expect(result.metadata).toMatchObject({ operationId: "run-1:call-1", operationPhase: "settled" });
  });

  it("park external writes without a receipt as unknown", async () => {
    const phases: string[] = [];
    const result = await executeExecutorTool({
      tool: tool({ content: "created" }, "external_write"),
      call: { id: "call-1", name: "test_tool", arguments: {}, rawArguments: "{}" },
      context,
      taskId: "task-1",
      runId: "run-1",
      signal: new AbortController().signal,
      ledger: ledger(phases)
    });
    expect(result.isError).toBe(true);
    expect(result.metadata).toMatchObject({ operationPhase: "unknown", operationUnsettled: true });
    expect(phases.at(-1)).toBe("settle:unknown");
  });
});
