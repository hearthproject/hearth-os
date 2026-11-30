import { describe, expect, it } from "vitest";
import { waitForWake, wake } from "./scheduler/loop.ts";

describe("scheduler wake", () => {
  it("does not lose a wake that arrives before waitForWake", async () => {
    const host: any = { stopped: false, wakeResolver: null, wakePending: false };
    wake(host);
    const started = Date.now();
    await waitForWake(host);
    expect(Date.now() - started).toBeLessThan(100);
    expect(host.wakePending).toBe(false);
  });

  it("resolves a waiting loop when wake arrives", async () => {
    const host: any = { stopped: false, wakeResolver: null, wakePending: false };
    const waiting = waitForWake(host);
    wake(host);
    await expect(waiting).resolves.toBeUndefined();
  });
});
