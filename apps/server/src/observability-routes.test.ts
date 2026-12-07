import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { buildServer } from "./app.ts";
import { ObservabilityService } from "./observability/tracing.ts";
import { MetricsRegistry } from "./observability/metrics.ts";
import { TenantRegistry } from "./tenants/quota.ts";

let app: Awaited<ReturnType<typeof buildServer>> | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

describe("observability and worker HTTP routes", () => {
  it("serves paginated traces, summary and Prometheus metrics", async () => {
    const store = new HearthStore(":memory:");
    const observability = new ObservabilityService("route-test");
    const metrics = new MetricsRegistry();
    app = await buildServer({ store, serveWeb: false, observability, metricsRegistry: metrics });
    await observability.withSpan("task", { "hearth.task_id": "t1" }, async () => {
      await observability.withSpan("run", { "hearth.run_id": "r1" }, async () => undefined);
    });
    metrics.record("hearth_model_duration_ms", 220, { model: "fake" });
    metrics.increment("hearth_scheduler_failures_total", { reason: "runner" });

    const traces = await app.inject({ method: "GET", url: "/api/observability/traces?limit=2" });
    expect(traces.statusCode).toBe(200);
    expect(traces.json()).toMatchObject({ total: 1 });
    expect(traces.json().traces[0].name).toBe("task");

    const summary = await app.inject({ method: "GET", url: "/api/observability/summary" });
    expect(summary.json().summary).toMatchObject({ spans: 2, traces: 1 });
    expect(summary.json().workers).toMatchObject({ workers: 0 });

    const prometheus = await app.inject({ method: "GET", url: "/api/metrics/prometheus" });
    expect(prometheus.statusCode).toBe(200);
    expect(prometheus.headers["content-type"]).toContain("text/plain");
    expect(prometheus.body).toContain("# TYPE hearth_model_duration_ms histogram");
    expect(prometheus.body).toContain('hearth_scheduler_failures_total{reason="runner"} 1');
    expect(prometheus.body).toContain("# TYPE hearth_http_request_duration_ms histogram");
    expect(prometheus.body).toContain("hearth_http_requests_total");
    store.close();
  });

  it("requires a token scope for worker APIs and leases a job over HTTP", async () => {
    const store = new HearthStore(":memory:");
    const tenants = new TenantRegistry();
    tenants.createTenant({ id: "acme", quota: { maxConcurrency: 4 } });
    const token = tenants.issueToken("acme", ["workers:write"]);
    app = await buildServer({ store, serveWeb: false, tenantRegistry: tenants });

    const anonymous = await app.inject({ method: "GET", url: "/api/workers" });
    expect(anonymous.statusCode).toBe(200);

    const wrongScope = await app.inject({
      method: "GET",
      url: "/api/workers",
      headers: { authorization: `Bearer ${token.token}` }
    });
    expect(wrongScope.statusCode).toBe(403);

    const registered = await app.inject({
      method: "POST",
      url: "/api/workers",
      headers: { authorization: `Bearer ${token.token}` },
      payload: { endpoint: "inproc://worker", capacity: 2 }
    });
    expect(registered.statusCode).toBe(201);
    const workerId = registered.json().worker.id;

    const job = await app.inject({
      method: "POST",
      url: "/api/workers/jobs",
      headers: { authorization: `Bearer ${token.token}` },
      payload: { taskId: "task-http" }
    });
    expect(job.statusCode).toBe(201);

    const lease = await app.inject({
      method: "POST",
      url: "/api/workers/leases",
      headers: { authorization: `Bearer ${token.token}` },
      payload: { workerId }
    });
    expect(lease.statusCode).toBe(200);
    expect(lease.json().lease.jobId).toBe(job.json().job.id);

    const completed = await app.inject({
      method: "POST",
      url: `/api/workers/leases/${job.json().job.id}/complete`,
      headers: { authorization: `Bearer ${token.token}` },
      payload: { fencingToken: lease.json().lease.fencingToken }
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json().job.status).toBe("completed");

    const stats = await app.inject({
      method: "GET",
      url: "/api/workers"
    });
    expect(stats.json().stats).toMatchObject({ completed: 1, leased: 0 });
    store.close();
  });
});
