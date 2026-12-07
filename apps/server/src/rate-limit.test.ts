import { describe, expect, it } from "vitest";
import { ConcurrencyGate, rateLimitFromEnv, TokenBucket } from "./rate-limit.ts";

describe("TokenBucket", () => {
  it("allows the burst, rejects the next request, then refills at rps", () => {
    let clock = 0;
    const bucket = new TokenBucket(10, 5, () => clock);
    const results = Array.from({ length: 6 }, () => bucket.take());
    expect(results.slice(0, 5).every((r) => r.ok)).toBe(true);
    expect(results[5]).toMatchObject({ ok: false, retryAfterSec: 1 });
    clock += 100;
    expect(bucket.take()).toEqual({ ok: true });
  });
});

describe("ConcurrencyGate", () => {
  it("admits up to max in-flight requests and frees a slot on release", () => {
    const gate = new ConcurrencyGate(2);
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.tryAcquire()).toBe(false);
    gate.release();
    expect(gate.tryAcquire()).toBe(true);
    expect(gate.inFlight).toBe(2);
  });
});

describe("rateLimitFromEnv", () => {
  it("is enabled by default with conservative limits", () => {
    expect(rateLimitFromEnv({})).toEqual({ rps: 50, burst: 100, maxConcurrent: 64 });
  });

  it("allows disabling each limit with 0 and falls back on invalid values", () => {
    expect(rateLimitFromEnv({ HEARTH_RATE_LIMIT_RPS: "0", HEARTH_MAX_CONCURRENT_REQUESTS: "0" })).toMatchObject({ rps: 0, maxConcurrent: 0 });
    expect(rateLimitFromEnv({ HEARTH_RATE_LIMIT_RPS: "-1", HEARTH_RATE_LIMIT_BURST: "0" })).toEqual({ rps: 50, burst: 100, maxConcurrent: 64 });
  });
});
