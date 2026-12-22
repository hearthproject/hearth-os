import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createEmptyManifest,
  type HearthPluginManifestV1,
  type PluginChangePlanV1,
  type PluginGenerationRequestV1,
  type WorkflowStepV1
} from "@hearth/plugin-api";
import { creationPlan, normalizePluginPlan, preparePluginPlan, type PlanTarget } from "./plugin-plan.ts";

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function profile(name = "default"): PluginGenerationRequestV1 {
  return {
    profile: {
      schemaVersion: 1,
      name,
      orderedBundles: [],
      entries: [],
      patchFiles: [],
      activationPolicy: {
        timeoutMs: 30_000,
        packageTimeoutMs: 600_000,
        optionalFailure: "continue",
        drainGraceMs: 60_000
      }
    },
    manifests: [],
    bundles: []
  };
}

function workflowStep(id: string, kind: WorkflowStepV1["kind"] = "transform"): WorkflowStepV1 {
  return {
    id,
    kind,
    config: kind === "notify" ? { title: "每周摘要", message: "完成" } : { value: "ok" },
    dependsOn: [],
    timeoutMs: 30_000,
    retries: 0,
    concurrencyKey: null,
    idempotencyKey: null,
    missedRun: "run-once"
  };
}

function plan(overrides: Partial<PluginChangePlanV1> = {}): PluginChangePlanV1 {
  const manifest = createEmptyManifest("test.plan-plugin", "Plan plugin");
  return {
    schemaVersion: 1,
    planId: "plan-1",
    originalGoal: "每周一搜索并生成摘要",
    baseGenerationId: "generation-1",
    targetProfile: "default",
    manifest,
    patches: [],
    workflow: null,
    trigger: null,
    ui: [],
    codeFiles: [],
    dependencies: [],
    permissions: structuredClone(manifest.permissions),
    secretReferences: [],
    verification: ["workflow dry-run"],
    expectedSideEffects: [],
    rollbackPoint: { generationId: "generation-1", packageSnapshot: null, lockfileSnapshot: null },
    riskLevel: "low",
    requiresApproval: false,
    approvalReasons: [],
    createdAt: "2026-12-11T00:00:00.000Z",
    ...overrides
  };
}

function changedManifest(overrides: {
  permissions?: Partial<HearthPluginManifestV1["permissions"]>;
  pluginType?: HearthPluginManifestV1["pluginType"];
  entry?: string | null;
} = {}): HearthPluginManifestV1 {
  const manifest = createEmptyManifest("test.plan-plugin", "Plan plugin");
  manifest.platform.nodeRange = ">=22.23.2";
  manifest.pluginType = overrides.pluginType ?? manifest.pluginType;
  manifest.entry = overrides.entry ?? manifest.entry;
  manifest.permissions = { ...manifest.permissions, ...(overrides.permissions ?? {}) };
  return manifest;
}

describe("preparePluginPlan", () => {
  it("materializes workflow, cron trigger and declarative UI without executable code", () => {
    const prepared = preparePluginPlan({
      plan: plan({
        manifest: null,
        workflow: {
          id: "weekly-summary",
          steps: [workflowStep("notify", "notify")]
        },
        trigger: {
          id: "weekly-cron",
          kind: "cron",
          workflowId: "weekly-summary",
          cron: "0 9 * * 1",
          timezone: "Asia/Shanghai",
          enabled: true
        },
        ui: [{
          id: "weekly-card",
          slot: "chat.message.cards",
          priority: 10,
          title: "每周摘要",
          icon: "calendar",
          visibleWhen: null,
          renderer: "workflow",
          component: null,
          props: { steps: [{ id: "notify", title: "生成摘要" }] },
          actions: [],
          permission: null
        }]
      }),
      currentRequest: profile()
    });

    expect(prepared.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(prepared.manifest?.pluginType).toBe("declarative");
    expect(prepared.manifest?.contributions.workflows.map((item) => item.id)).toEqual(["weekly-summary"]);
    expect(prepared.manifest?.contributions.triggers[0]).toMatchObject({ id: "weekly-cron", kind: "cron" });
    expect(prepared.manifest?.contributions.ui[0]?.slot).toBe("chat.message.cards");
    const entry = prepared.request.profile.entries.find((item) => item.pluginId === prepared.manifest?.id);
    expect(entry?.config.automation).toMatchObject({
      triggers: [{ id: "weekly-cron", workflowId: "weekly-summary", enabled: true }]
    });
    expect(prepared.pendingBuilds).toEqual([]);
  });

  it("rejects a plan for another profile", () => {
    const prepared = preparePluginPlan({ plan: plan({ targetProfile: "work" }), currentRequest: profile() });
    expect(prepared.diagnostics.map((item) => item.code)).toContain("PROFILE_TARGET_MISMATCH");
  });

  it("blocks hidden permission escalation and undeclared secrets", () => {
    const hiddenManifest = changedManifest();
    const hidden = preparePluginPlan({
      plan: plan({
        manifest: hiddenManifest,
        permissions: {
          ...hiddenManifest.permissions,
          networkHosts: ["api.example.com"],
          secrets: ["SEARCH_TOKEN"]
        },
        secretReferences: ["SEARCH_TOKEN"]
      }),
      currentRequest: profile()
    });
    expect(hidden.diagnostics.map((item) => item.code)).toContain("PLAN_PERMISSION_ESCALATION");

    const declaredManifest = changedManifest({
      permissions: {
        ...hiddenManifest.permissions,
        networkHosts: ["api.example.com"],
        secrets: ["SEARCH_TOKEN"]
      }
    });
    const undeclared = preparePluginPlan({
      plan: plan({
        manifest: declaredManifest,
        permissions: structuredClone(declaredManifest.permissions),
        secretReferences: ["SEARCH_TOKEN", "OTHER_TOKEN"]
      }),
      currentRequest: profile()
    });
    expect(undeclared.diagnostics.map((item) => item.code)).toContain("PLAN_SECRET_UNDECLARED");
    expect(undeclared.approvalReasons).toEqual(expect.arrayContaining(["NETWORK_ACCESS", "SECRET_ACCESS"]));
  });

  it("rejects unsafe, duplicate and tampered code files", () => {
    const manifest = changedManifest({ pluginType: "worker", entry: "index.js" });
    const prepared = preparePluginPlan({
      plan: plan({
        manifest,
        permissions: structuredClone(manifest.permissions),
        codeFiles: [
          { path: "../escape.js", content: "export {}", sha256: sha256("export {}") },
          { path: "index.js", content: "export function activate() {}", sha256: sha256("export function activate() {}") },
          { path: "index.js", content: "export function activate() {}", sha256: sha256("export function activate() {}") },
          { path: "tampered.js", content: "actual", sha256: sha256("expected") }
        ]
      }),
      currentRequest: profile()
    });
    expect(prepared.diagnostics.map((item) => item.code)).toEqual(expect.arrayContaining([
      "CODE_PATH_ESCAPE",
      "CODE_PATH_DUPLICATE",
      "CODE_FILE_HASH_MISMATCH"
    ]));
    expect(prepared.generatedFiles.map((file) => file.path)).toEqual(["index.js"]);
    expect(prepared.pendingBuilds).toEqual(["test.plan-plugin@0.0.0:generated:build"]);
    expect(prepared.approvalReasons).toContain("BUILD_SCRIPT");
  });

  it("detects duplicate workflow steps and dependency cycles", () => {
    const cycleA = { ...workflowStep("a"), dependsOn: ["b"] };
    const cycleB = { ...workflowStep("b"), dependsOn: ["a"] };
    const prepared = preparePluginPlan({
      plan: plan({
        manifest: null,
        workflow: { id: "cycle", steps: [cycleA, cycleB, { ...cycleA }] }
      }),
      currentRequest: profile()
    });
    expect(prepared.diagnostics.map((item) => item.code)).toEqual(expect.arrayContaining([
      "WORKFLOW_STEP_DUPLICATE",
      "WORKFLOW_DEPENDENCY_CYCLE"
    ]));
  });
});

const target: PlanTarget = { generationId: "generation-1", profileName: "default", now: "2026-12-22T00:00:00.000Z" };

describe("one-sentence creation plans", () => {
  it("builds a worker plan from a goal and one code file, then prepares it without extra fields", () => {
    const plan = creationPlan({
      goal: "加一个 echo 工具",
      codeFiles: [{ path: "index.js", content: "export function activate() {}\n" }]
    }, target);

    expect(plan.originalGoal).toBe("加一个 echo 工具");
    expect(plan.baseGenerationId).toBe("generation-1");
    expect(plan.targetProfile).toBe("default");
    expect(plan.rollbackPoint.generationId).toBe("generation-1");
    expect(plan.manifest?.pluginType).toBe("worker");
    expect(plan.manifest?.entry).toBe("index.js");
    expect(plan.manifest?.version).toBe("0.1.0");
    expect(plan.manifest?.source.kind).toBe("local");
    expect(plan.permissions).toEqual(plan.manifest?.permissions);
    expect(plan.codeFiles[0]?.sha256).toBeUndefined();

    const prepared = preparePluginPlan({ plan, currentRequest: profile() });
    expect(prepared.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(prepared.manifest?.id).toBe(plan.manifest?.id);
    expect(prepared.generatedFiles).toEqual([{
      path: "index.js",
      content: "export function activate() {}\n",
      sha256: sha256("export function activate() {}\n")
    }]);
    expect(prepared.pendingBuilds).toEqual([`${plan.manifest?.id}@0.1.0:generated:build`]);
  });

  it("fills omitted fields of a partial plan while keeping explicit permissions verifiable", () => {
    const partial = {
      originalGoal: "加一张卡片",
      ui: [{
        id: "card",
        slot: "chat.message.cards",
        priority: 5,
        title: "卡片",
        icon: null,
        visibleWhen: null,
        renderer: "empty-state",
        component: null,
        props: { message: "hi" },
        actions: [],
        permission: null
      }]
    } as unknown as Partial<PluginChangePlanV1>;
    const normalized = normalizePluginPlan(partial, target);
    expect(normalized.filled).toEqual(expect.arrayContaining(["baseGenerationId", "targetProfile", "rollbackPoint"]));
    expect(normalized.plan.baseGenerationId).toBe("generation-1");
    expect(normalized.plan.targetProfile).toBe("default");
    expect(normalized.plan.codeFiles).toEqual([]);
    expect(normalized.plan.riskLevel).toBe("medium");

    const prepared = preparePluginPlan({ plan: normalized.plan, currentRequest: profile() });
    expect(prepared.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(prepared.manifest?.pluginType).toBe("declarative");
    expect(prepared.manifest?.contributions.ui[0]?.id).toBe("card");
  });

  it("still rejects a tampered hash while accepting an omitted one", () => {
    const plan = creationPlan({
      goal: "两个文件",
      codeFiles: [
        { path: "index.js", content: "export function activate() {}\n" },
        { path: "extra.js", content: "export const value = 1;\n", sha256: sha256("something else") }
      ]
    }, target);
    const prepared = preparePluginPlan({ plan, currentRequest: profile() });
    expect(prepared.diagnostics.map((item) => item.code)).toContain("CODE_FILE_HASH_MISMATCH");
    expect(prepared.generatedFiles.map((file) => file.path)).toEqual(["index.js"]);
  });
});
