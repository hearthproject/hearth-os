import { describe, expect, it, vi } from "vitest";
import type { AgentToolContext } from "@hearth/agent-runtime";
import type { PluginChangePlanV1 } from "@hearth/plugin-api";
import type { PluginHost } from "./plugin-host.ts";
import { createPluginCustomizerTool } from "./plugin-tools.ts";

const plan = {
  schemaVersion: 1,
  planId: "plan-customize",
  baseGenerationId: "gen-1",
  manifest: { id: "demo.plugin" }
} as unknown as PluginChangePlanV1;

const operation = { operationId: "op-1", target: { kind: "plugin", id: "demo.plugin" } };
const context = { taskId: "task-1" } as AgentToolContext;

function fakeHost(probeOk: boolean) {
  const applyPlan = vi.fn(async () => ({
    operation: operation as never,
    generation: { generationId: "gen-2" } as never
  }));
  const probe = vi.fn(async () => ({ pluginId: "demo.plugin", ok: probeOk, checks: [{ id: "load", status: probeOk ? "passed" : "failed", message: "" }] }));
  const rollback = vi.fn(async () => ({ operation: operation as never, generation: null }));
  const notifySelfModification = vi.fn();
  const host = {
    generationId: "gen-1",
    plans: { get: async () => plan },
    applyPlan,
    probe,
    rollback,
    canSelfModify: () => true,
    notifySelfModification
  } as unknown as PluginHost;
  return { host, applyPlan, probe, rollback, notifySelfModification };
}

describe("plugin_customize", () => {
  it("applies the plan and keeps the generation when probes pass", async () => {
    const { host, applyPlan, probe, rollback, notifySelfModification } = fakeHost(true);
    const tool = createPluginCustomizerTool(host, "gen-1");
    const result = await tool.execute({ action: "apply_and_probe", plan, clientRequestId: "req-1" }, context);
    expect(result.isError).toBe(false);
    expect(applyPlan).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith("demo.plugin");
    expect(rollback).not.toHaveBeenCalled();
    const payload = JSON.parse(result.content as string);
    expect(payload.ok).toBe(true);
    expect(payload.generationId).toBe("gen-2");
    expect(notifySelfModification).toHaveBeenCalledWith(expect.objectContaining({
      taskId: "task-1",
      generationId: "gen-2",
      previousGenerationId: "gen-1"
    }));
  });

  it("rolls back the applied operation when a probe fails", async () => {
    const { host, rollback } = fakeHost(false);
    const tool = createPluginCustomizerTool(host, "gen-1");
    const result = await tool.execute({ action: "apply_and_probe", plan, clientRequestId: "req-2" }, context);
    expect(result.isError).toBe(true);
    expect(rollback).toHaveBeenCalledWith("op-1", "req-2:probe-rollback");
    const payload = JSON.parse(result.content as string);
    expect(payload.ok).toBe(false);
    expect(payload.stage).toBe("probe");
    expect(payload.nextStep).toContain("回滚");
  });

  it("rejects a stale expected generation before applying", async () => {
    const { host, applyPlan } = fakeHost(true);
    const tool = createPluginCustomizerTool(host, "gen-1");
    const result = await tool.execute({ action: "apply_and_probe", plan, expectedGenerationId: "gen-old" }, context);
    expect(result.isError).toBe(true);
    expect(applyPlan).not.toHaveBeenCalled();
  });
});
