import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { buildServer } from "./app.ts";
import { maxConcurrentRunsFromEnv, maxQueuedTasksFromEnv } from "./scheduler-limits.ts";

let app: Awaited<ReturnType<typeof buildServer>> | null = null;
const saved = { ...process.env };

afterEach(async () => {
  await app?.close();
  app = null;
  process.env = { ...saved };
});

describe("scheduler limits", () => {
  it("defaults to 3 concurrent runs and 50 queued tasks, and validates overrides", () => {
    expect(maxConcurrentRunsFromEnv({})).toBe(3);
    expect(maxQueuedTasksFromEnv({})).toBe(50);
    expect(maxConcurrentRunsFromEnv({ HEARTH_MAX_CONCURRENT_RUNS: "0" })).toBe(3);
    expect(maxQueuedTasksFromEnv({ HEARTH_MAX_QUEUED_TASKS: "0" })).toBe(0);
  });
});

describe("task queue limit", () => {
  it("rejects new tasks with 503 once the queue is full", async () => {
    process.env.HEARTH_MAX_QUEUED_TASKS = "2";
    const store = new HearthStore(":memory:");
    app = await buildServer({ store, serveWeb: false, startScheduler: false, rateLimit: { rps: 0, burst: 1, maxConcurrent: 0 } });

    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/api/tasks",
        payload: { title: `任务${i}`, goal: "写报告", textInput: String(i), executorId: "codex" }
      });
      statuses.push(res.statusCode);
      if (res.statusCode === 503) expect(res.json()).toMatchObject({ error: "TASK_QUEUE_FULL" });
    }
    expect(statuses).toEqual([201, 201, 503]);
    store.close();
  });
});
