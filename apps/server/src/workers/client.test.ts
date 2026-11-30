import { describe, expect, it } from "vitest";
import { HttpWorkerClient } from "./client.ts";

function response(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? {} : { "content-type": "application/json" }
  });
}

describe("HttpWorkerClient", () => {
  it("registers and heartbeats with a bearer token", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const client = new HttpWorkerClient({
      baseUrl: "https://worker.example/",
      token: "secret",
      fetchImpl: (async (url, init) => {
        calls.push({ url: String(url), init });
        return response({ worker: { id: "worker-1", endpoint: String(url) } });
      }) as typeof fetch
    });

    const worker = await client.register({ capacity: 2 });
    expect(worker.id).toBe("worker-1");
    const first = calls[0];
    if (!first) throw new Error("register did not issue a request");
    expect(first.url).toBe("https://worker.example/api/workers");
    if (!first.init) throw new Error("register request is missing init");
    expect((first.init.headers as Record<string, string>).authorization).toBe("Bearer secret");
    expect(JSON.parse(String(first.init.body))).toEqual({ capacity: 2 });

    await client.heartbeat("worker-1");
    expect(calls[1]?.url).toBe("https://worker.example/api/workers/worker-1/heartbeat");
  });

  it("returns null when no lease is available", async () => {
    const client = new HttpWorkerClient({
      baseUrl: "https://worker.example",
      fetchImpl: (async () => response(null, 204)) as typeof fetch
    });
    await expect(client.lease()).resolves.toBeNull();
  });

  it("completes a lease with its fencing token", async () => {
    let body: unknown;
    const client = new HttpWorkerClient({
      baseUrl: "https://worker.example",
      fetchImpl: (async (_url, init) => {
        body = JSON.parse(String(init?.body));
        return response({ job: { id: "job-1", status: "completed" } });
      }) as typeof fetch
    });
    const job = await client.complete({
      jobId: "job-1",
      workerId: "worker-1",
      fencingToken: 7,
      leasedAt: "2026-11-30T00:00:00.000Z",
      expiresAt: "2026-11-30T00:01:00.000Z",
      attempts: 1
    });
    expect(job).toMatchObject({ id: "job-1", status: "completed" });
    expect(body).toEqual({ fencingToken: 7 });
  });

  it("surfaces server error messages", async () => {
    const client = new HttpWorkerClient({
      baseUrl: "https://worker.example",
      fetchImpl: (async () => response({ error: "STALE_LEASE", message: "fencing token 不匹配" }, 409)) as typeof fetch
    });
    await expect(client.complete({
      jobId: "job-1",
      workerId: "worker-1",
      fencingToken: 1,
      leasedAt: "2026-11-30T00:00:00.000Z",
      expiresAt: "2026-11-30T00:01:00.000Z",
      attempts: 1
    })).rejects.toThrow("STALE_LEASE: fencing token 不匹配");
  });
});
