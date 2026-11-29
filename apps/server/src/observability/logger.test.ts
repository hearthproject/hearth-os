import { describe, expect, it } from "vitest";
import { StructuredLogger, redact } from "./logger.ts";

describe("structured logs", () => {
  it("writes one JSON object per line with trace id and english fields", () => {
    const lines: string[] = [];
    const logger = new StructuredLogger({
      sink: (line) => lines.push(line),
      clock: () => new Date("2026-11-29T00:00:00.000Z"),
      traceId: () => "trace-1"
    });
    logger.info("task.started", { taskId: "t1", durationMs: 12, ok: true });

    const record = JSON.parse(lines[0]!);
    expect(record).toMatchObject({
      time: "2026-11-29T00:00:00.000Z",
      level: "info",
      event: "task.started",
      traceId: "trace-1",
      fields: { taskId: "t1", durationMs: 12, ok: true }
    });
  });

  it("redacts secrets by key and by value shape", () => {
    const redacted = redact({
      authorization: "Bearer abc",
      apiKey: "visible",
      nested: { password: "p", token: "t" },
      safe: "sk-1234567890abcdef",
      list: ["ghp_12345678901234567890"],
      error: new Error("failed with Bearer secret")
    }) as Record<string, unknown>;
    expect(redacted.authorization).toBe("[redacted]");
    expect(redacted.apiKey).toBe("[redacted]");
    expect(redacted.safe).toBe("[redacted]");
    expect(redacted.list).toEqual(["[redacted]"]);
    expect((redacted.error as { message: string }).message).toBe("[redacted]");
    expect((redacted.nested as Record<string, unknown>).password).toBe("[redacted]");
  });

  it("supports bound child fields", () => {
    const lines: string[] = [];
    const logger = new StructuredLogger({ sink: (line) => lines.push(line) }).child({ tenant: "local" });
    logger.error("run.failed", new Error("boom"), { runId: "r1" });
    const record = JSON.parse(lines[0]!);
    expect(record.fields.tenant).toBe("local");
    expect(record.fields.message).toBe("boom");
  });
});
