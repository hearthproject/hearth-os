import { describe, expect, it, afterEach } from "vitest";
import { ObservabilityService } from "./tracing.ts";

let service: ObservabilityService | null = null;

afterEach(async () => {
  await service?.shutdown();
  service = null;
});

describe("observability traces", () => {
  it("builds a task/run/turn/model/tool span tree and injects a traceId", async () => {
    service = new ObservabilityService("hearth-test");
    await service.withSpan("task", { "hearth.task_id": "t1" }, async (taskSpan) => {
      const traceId = service!.currentTraceId();
      expect(traceId).toBe(taskSpan.spanContext().traceId);
      await service!.withSpan("run", { "hearth.run_id": "r1" }, async () => {
        await service!.withSpan("turn", { "hearth.turn": 1 }, async () => {
          await service!.withSpan("model", { "gen_ai.model": "fake" }, async () => undefined);
          await service!.withSpan("tool", { "hearth.tool": "read_file" }, async () => undefined);
        });
      });
    });

    const list = service.listTraces({ limit: 10 });
    expect(list.total).toBe(1);
    const root = list.traces[0]!;
    expect(root.name).toBe("task");
    expect(root.children[0]?.name).toBe("run");
    expect(root.children[0]?.children[0]?.name).toBe("turn");
    expect(root.children[0]?.children[0]?.children.map((node) => node.name)).toEqual(["model", "tool"]);
    expect(root.attributes["hearth.task_id"]).toBe("t1");

    const summary = service.summary();
    expect(summary.spans).toBe(5);
    expect(summary.errorRate).toBe(0);
    expect(summary.recent[0]?.traceId).toBe(root.traceId);
    expect(summary.recent[0]?.spanCount).toBe(5);
  });

  it("records failures and filters by span name", async () => {
    service = new ObservabilityService("hearth-test");
    await expect(service.withSpan("task", {}, async () => {
      await service!.withSpan("tool", { "hearth.tool": "shell" }, async () => {
        throw new Error("boom");
      });
    })).rejects.toThrow("boom");

    const summary = service.summary();
    expect(summary.errorSpans).toBe(2);
    expect(summary.errorRate).toBe(100);
    const tools = service.listTraces({ name: "tool" });
    expect(tools.total).toBe(1);
    expect(tools.traces[0]?.status).toBe("error");
  });
});
