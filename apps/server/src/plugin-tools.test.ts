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
  const validatePlan = vi.fn((candidate: PluginChangePlanV1) => ({
    ok: true,
    diagnostics: [],
    pendingBuilds: candidate.codeFiles.length > 0
      ? [`${candidate.manifest?.id}@${candidate.manifest?.version}:generated:build`]
      : [],
    approvalReasons: candidate.codeFiles.length > 0 ? ["CODE_GENERATION", "BUILD_SCRIPT"] : [],
    riskLevel: "high" as const,
    diff: {}
  }));
  const host = {
    generationId: "gen-1",
    currentRequest: { profile: { name: "default" } },
    plans: { get: async () => plan },
    applyPlan,
    validatePlan,
    probe,
    rollback,
    canSelfModify: () => true,
    notifySelfModification
  } as unknown as PluginHost;
  return { host, applyPlan, validatePlan, probe, rollback, notifySelfModification };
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

  it("creates a plugin from one sentence and approves only the generated build", async () => {
    const { host, applyPlan } = fakeHost(true);
    const tool = createPluginCustomizerTool(host, "gen-1");
    const result = await tool.execute({
      action: "create",
      goal: "加一个 echo 工具",
      codeFiles: [{ path: "index.js", content: "export function activate() {}\n" }]
    }, context);

    expect(result.isError).toBe(false);
    const [createdPlan, options] = applyPlan.mock.calls[0] as unknown as [
      PluginChangePlanV1,
      { approvedBuilds: string[] }
    ];
    expect(createdPlan.originalGoal).toBe("加一个 echo 工具");
    expect(createdPlan.baseGenerationId).toBe("gen-1");
    expect(createdPlan.targetProfile).toBe("default");
    expect(createdPlan.manifest?.pluginType).toBe("worker");
    expect(createdPlan.manifest?.entry).toBe("index.js");
    expect(createdPlan.codeFiles[0]?.sha256).toBeUndefined();
    expect(options.approvedBuilds).toEqual([`${createdPlan.manifest?.id}@0.1.0:generated:build`]);
    const payload = JSON.parse(result.content as string);
    expect(payload.ok).toBe(true);
    expect(payload.planId).toBe(createdPlan.planId);
  });

  it("returns validation diagnostics for generated code without applying", async () => {
    const { host, applyPlan, validatePlan } = fakeHost(true);
    validatePlan.mockReturnValueOnce({
      ok: false,
      diagnostics: [{ code: "CODE_ENTRY_MISSING", severity: "error", message: "缺少入口" }],
      pendingBuilds: [],
      approvalReasons: [],
      riskLevel: "high",
      diff: {}
    } as never);
    const tool = createPluginCustomizerTool(host, "gen-1");
    const result = await tool.execute({
      action: "create",
      goal: "加一个坏掉的工具",
      codeFiles: [{ path: "index.js", content: "export function activate() {}\n" }]
    }, context);

    expect(result.isError).toBe(true);
    expect(applyPlan).not.toHaveBeenCalled();
    const payload = JSON.parse(result.content as string);
    expect(payload.stage).toBe("validate");
    expect(payload.diagnostics[0].code).toBe("CODE_ENTRY_MISSING");
  });
});
