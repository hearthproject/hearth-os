import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskRecord } from "@hearth/core";
import { buildTaskVerificationSpec, verifyTaskDelivery } from "./delivery-verification.ts";

const roots: string[] = [];
function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "hearth-accept-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "CUSTOM-test",
    title: "test",
    goal: "test",
    status: "running",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    inputs: [],
    networkHosts: [],
    outputDir: ".hearth/artifacts/test",
    currentRunId: null,
    executorId: "native",
    taskKind: "general",
    expectedOutputs: [],
    ...overrides
  } as TaskRecord;
}

describe("task delivery acceptance", () => {
  it("derives structural checks for declared outputs", () => {
    const root = tempRoot();
    writeFileSync(join(root, "orders.csv"), "order_id,amount\nA001,10\n");
    const spec = buildTaskVerificationSpec(task({ expectedOutputs: ["orders.csv"] }), ["orders.csv"], root);
    expect(spec).not.toBeNull();
    expect(spec!.units.map((unit) => unit.type)).toEqual(["artifact", "csv"]);
    expect((spec!.units[1] as { unique?: string[] }).unique).toEqual(["order_id"]);
  });

  it("fails duplicate ids in a CSV that would previously complete", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "orders.csv"), "order_id,amount\nA001,10\nA001,20\n");
    const result = await verifyTaskDelivery(task({ expectedOutputs: ["orders.csv"] }), root, ["orders.csv"], []);
    expect(result.result?.verdict).toBe("fail");
    expect(result.issues.join("")).toContain("重复值");
  });

  it("fails whitespace-only markdown", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "result.md"), "   \n\n");
    const result = await verifyTaskDelivery(task({ expectedOutputs: ["result.md"] }), root, ["result.md"], []);
    expect(result.result?.verdict).toBe("fail");
  });

  it("honours an explicit verification spec", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "payload.json"), JSON.stringify({ title: "x" }));
    const declared = {
      schemaVersion: 1 as const,
      id: "declared",
      mode: "production" as const,
      units: [{ id: "keys", type: "json", path: "payload.json", requiredKeys: ["title", "body"] }],
      aggregate: { mode: "all" as const }
    };
    const result = await verifyTaskDelivery(
      task({ expectedOutputs: ["payload.json"], verification: declared }),
      root,
      ["payload.json"],
      []
    );
    expect(result.result?.verdict).toBe("fail");
    expect(result.issues.join("")).toContain("缺少字段");
  });

  it("allows a clean delivery", async () => {
    const root = tempRoot();
    writeFileSync(join(root, "result.md"), "# done\n");
    const result = await verifyTaskDelivery(task({ expectedOutputs: ["result.md"] }), root, ["result.md"], []);
    expect(result.result?.verdict).toBe("pass");
    expect(result.issues).toEqual([]);
  });
});
