import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { buildServer } from "./app.ts";

let app: Awaited<ReturnType<typeof buildServer>> | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

describe("HTTP rate limiting", () => {
  it("returns 429 with Retry-After once the burst is used up, and exempts the metrics endpoint", async () => {
    const store = new HearthStore(":memory:");
    app = await buildServer({ store, serveWeb: false, rateLimit: { rps: 1, burst: 2, maxConcurrent: 0 } });

    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await app.inject({ method: "GET", url: "/api/sources" });
      statuses.push(res.statusCode);
      if (res.statusCode === 429) {
        expect(res.headers["retry-after"]).toBeDefined();
        expect(res.json()).toMatchObject({ error: "RATE_LIMITED" });
      }
    }
    expect(statuses.slice(0, 2).every((s) => s !== 429)).toBe(true);
    expect(statuses[2]).toBe(429);

    const metrics = await app.inject({ method: "GET", url: "/api/metrics/prometheus" });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.body).toContain("hearth_http_rate_limited_total");
    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).not.toBe(429);
    store.close();
  });

  it("applies to non-API paths as well", async () => {
    const store = new HearthStore(":memory:");
    app = await buildServer({ store, serveWeb: false, rateLimit: { rps: 1, burst: 1, maxConcurrent: 0 } });
    await app.inject({ method: "GET", url: "/api/sources" });
    const res = await app.inject({ method: "GET", url: "/some-page" });
    expect(res.statusCode).toBe(429);
    store.close();
  });
});
