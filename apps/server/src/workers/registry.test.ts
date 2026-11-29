import { describe, expect, it } from "vitest";
import { WorkerRegistry, drainWorker } from "./registry.ts";

describe("worker registry", () => {
  it("leases jobs to the least loaded worker and drains them end to end", async () => {
    const registry = new WorkerRegistry({ leaseDurationMs: 60_000 });
    const a = registry.register({ endpoint: "inproc://a", capacity: 3 });
    const b = registry.register({ endpoint: "inproc://b", capacity: 2 });
    for (let index = 0; index < 100; index += 1) registry.enqueue(`task-${index}`, { index });

    const handled: string[] = [];
    const handler = async (job: { taskId: string }) => {
      handled.push(job.taskId);
      await Promise.resolve();
    };
    await Promise.all([
      drainWorker(registry, a.id, handler, { concurrency: 2 }),
      drainWorker(registry, b.id, handler, { concurrency: 2 })
    ]);

    expect(handled).toHaveLength(100);
    expect(new Set(handled).size).toBe(100);
    expect(registry.stats()).toMatchObject({ queued: 0, leased: 0, completed: 100, deadLetters: 0 });
    expect(registry.listWorkers().every((worker) => worker.leases === 0)).toBe(true);
  });

  it("uses fencing tokens to reject stale completions after a lease expires", () => {
    let now = new Date("2026-11-29T00:00:00.000Z");
    const registry = new WorkerRegistry({ clock: () => now, leaseDurationMs: 10_000 });
    const worker = registry.register({ endpoint: "inproc://a" });
    const job = registry.enqueue("task-1");
    const first = registry.lease(worker.id);
    expect(first?.jobId).toBe(job.id);
    expect(registry.lease(worker.id)).toBeNull();

    now = new Date(now.getTime() + 12_000);
    expect(registry.reapExpired()).toBe(1);
    expect(registry.job(job.id)?.status).toBe("queued");
    const second = registry.lease(worker.id);
    expect(second?.fencingToken).toBeGreaterThan(first!.fencingToken);

    expect(() => registry.complete(first!)).toThrow("STALE_LEASE");
    registry.complete(second!);
    expect(registry.job(job.id)?.status).toBe("completed");
  });

  it("moves repeated failures to the dead-letter queue", () => {
    const registry = new WorkerRegistry({ maxAttempts: 2 });
    const worker = registry.register({ endpoint: "inproc://a" });
    const job = registry.enqueue("task-1", {}, 2);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const lease = registry.lease(worker.id);
      expect(lease).not.toBeNull();
      registry.fail(lease!, new Error(`failure-${attempt}`));
    }
    expect(registry.job(job.id)?.status).toBe("dead_letter");
    expect(registry.deadLetterQueue()[0]).toMatchObject({ taskId: "task-1", attempts: 2, error: "failure-1" });
    expect(registry.stats().deadLetters).toBe(1);
  });
});
