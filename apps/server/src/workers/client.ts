import type { WorkerJob, WorkerLease, WorkerRecord } from "./registry.ts";

export interface HttpWorkerClientOptions {
  baseUrl: string;
  token?: string;
  fetchImpl?: typeof fetch;
}

type LeaseResponse = { lease: WorkerLease; job: WorkerJob };

/**
 * Wave 5 / OS-606: HTTP worker client for the `/api/workers` surface.
 *
 * The registry already exposes register/heartbeat/lease/complete/fail over
 * HTTP; this client is the missing outbound half so a process on another
 * machine can participate without importing server internals.
 */
export class HttpWorkerClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpWorkerClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async register(input: { capacity?: number } = {}): Promise<WorkerRecord> {
    const body = await this.request<{ worker: WorkerRecord }>("POST", "/api/workers", {
      ...(input.capacity === undefined ? {} : { capacity: input.capacity })
    });
    return body.worker;
  }

  async heartbeat(workerId: string): Promise<WorkerRecord> {
    const body = await this.request<{ worker: WorkerRecord }>("POST", `/api/workers/${encodeURIComponent(workerId)}/heartbeat`);
    return body.worker;
  }

  async lease(workerId?: string): Promise<LeaseResponse | null> {
    const response = await this.send("POST", "/api/workers/leases", workerId ? { workerId } : {});
    if (response.status === 204) return null;
    if (!response.ok) throw await this.failure(response);
    return await response.json() as LeaseResponse;
  }

  async complete(lease: WorkerLease): Promise<WorkerJob> {
    const body = await this.request<{ job: WorkerJob }>(
      "POST",
      `/api/workers/leases/${encodeURIComponent(lease.jobId)}/complete`,
      { fencingToken: lease.fencingToken }
    );
    return body.job;
  }

  async fail(lease: WorkerLease, error: unknown): Promise<WorkerJob> {
    const body = await this.request<{ job: WorkerJob }>(
      "POST",
      `/api/workers/leases/${encodeURIComponent(lease.jobId)}/complete`,
      { fencingToken: lease.fencingToken, error: error instanceof Error ? error.message : String(error) }
    );
    return body.job;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.send(method, path, body);
    if (!response.ok) throw await this.failure(response);
    return await response.json() as T;
  }

  private send(method: string, path: string, body?: unknown): Promise<Response> {
    return this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {})
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  }

  private async failure(response: Response): Promise<Error> {
    let message = `worker request failed: ${response.status}`;
    try {
      const body = await response.json() as { error?: string; message?: string };
      if (body.message) message = `${body.error ?? "WORKER_ERROR"}: ${body.message}`;
    } catch {
      // Keep the status-only message when the body is not JSON.
    }
    return new Error(message);
  }
}
