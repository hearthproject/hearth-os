import { describe, expect, it } from "vitest";
import type { WorkflowStepV1 } from "./contracts.ts";
import { WorkflowKeyedLockV1, topologicalWorkflowSteps, validateWorkflowDefinition } from "./workflow.ts";

function step(id: string, overrides: Partial<WorkflowStepV1> = {}): WorkflowStepV1 {
  return {
    id,
    kind: "transform",
    config: {},
    dependsOn: [],
    timeoutMs: 1_000,
    retries: 0,
    concurrencyKey: null,
    idempotencyKey: null,
    missedRun: "run-once",
    ...overrides
  };
}

describe("workflow definition", () => {
  it("accepts a well-formed DAG", () => {
    const issues = validateWorkflowDefinition({
      id: "daily",
      steps: [step("a"), step("b", { dependsOn: ["a"] }), step("c", { dependsOn: ["b"], concurrencyKey: "db" })]
    });
    expect(issues).toEqual([]);
    expect(topologicalWorkflowSteps([step("b", { dependsOn: ["a"] }), step("a")]).map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("rejects cycles, unknown dependencies and duplicate ids", () => {
    const issues = validateWorkflowDefinition({
      id: "broken",
      steps: [step("a", { dependsOn: ["b"] }), step("b", { dependsOn: ["a"] }), step("c"), step("c")]
    });
    expect(issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "WORKFLOW_CYCLE",
      "WORKFLOW_DUPLICATE_STEP"
    ]));
    expect(() => topologicalWorkflowSteps([step("a", { dependsOn: ["b"] }), step("b", { dependsOn: ["a"] })])).toThrow(/循环/);
  });

  it("rejects catch-up and unserialized concurrency keys", () => {
    const issues = validateWorkflowDefinition({
      id: "risky",
      steps: [
        step("a", { missedRun: "catch-up" as never }),
        step("b", { concurrencyKey: "email" }),
        step("c", { concurrencyKey: "email" })
      ]
    });
    expect(issues.map((issue) => issue.code)).toEqual(expect.arrayContaining([
      "WORKFLOW_MISSED_RUN_UNSUPPORTED",
      "WORKFLOW_CONCURRENCY_CONFLICT"
    ]));
  });

  it("validates runOn trigger kinds", () => {
    const issues = validateWorkflowDefinition({ id: "bad", steps: [step("a")], runOn: ["cron", "telepathy"] });
    expect(issues).toContainEqual(expect.objectContaining({ code: "WORKFLOW_RUN_ON_INVALID" }));
  });
});

describe("WorkflowKeyedLockV1", () => {
  it("serializes work sharing a key but not across keys", async () => {
    const lock = new WorkflowKeyedLockV1();
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = lock.run("email", async () => {
      order.push("first:start");
      await gate;
      order.push("first:end");
    });
    const second = lock.run("email", async () => { order.push("second"); });
    const other = lock.run("sms", async () => { order.push("other"); });
    await other;
    expect(order).toEqual(["first:start", "other"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "other", "first:end", "second"]);
  });

  it("releases the key after a failure", async () => {
    const lock = new WorkflowKeyedLockV1();
    await expect(lock.run("k", async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(lock.run("k", async () => "ok")).resolves.toBe("ok");
  });
});
