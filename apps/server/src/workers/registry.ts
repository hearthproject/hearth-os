import { randomUUID } from "node:crypto";

export interface WorkerRecord {
  id: string;
  endpoint: string;
  tenantId: string;
  capacity: number;
  status: "active" | "busy" | "offline";
  registeredAt: string;
  lastHeartbeatAt: string;
  leases: number;
}

export interface WorkerJob {
  id: string;
  taskId: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  status: "queued" | "leased" | "completed" | "dead_letter";
  createdAt: string;
  updatedAt: string;
  error: string | null;
}

export interface WorkerLease {
  jobId: string;
  workerId: string;
  fencingToken: number;
  leasedAt: string;
  expiresAt: string;
  attempts: number;
}

export interface DeadLetter {
  jobId: string;
  taskId: string;
  workerId: string | null;
  attempts: number;
  error: string;
  at: string;
}

export interface WorkerStats {
  workers: number;
  activeWorkers: number;
  queued: number;
  leased: number;
  completed: number;
  deadLetters: number;
  leases: number;
}

export interface WorkerRegistryOptions {
  clock?: () => Date;
  leaseDurationMs?: number;
  maxAttempts?: number;
}

export class WorkerRegistry {
  private readonly clock: () => Date;
  private readonly leaseDurationMs: number;
  private readonly maxAttempts: number;
  private readonly workers = new Map<string, WorkerRecord>();
  private readonly jobs = new Map<string, WorkerJob>();
  private readonly leases = new Map<string, WorkerLease>();
  private readonly deadLetters: DeadLetter[] = [];
  private fencingToken = 0;

  constructor(options: WorkerRegistryOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
    this.leaseDurationMs = options.leaseDurationMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 3;
  }

  register(input: { endpoint: string; tenantId?: string; capacity?: number }): WorkerRecord {
    const now = this.clock().toISOString();
    const worker: WorkerRecord = {
      id: `worker-${randomUUID().slice(0, 8)}`,
      endpoint: input.endpoint,
      tenantId: input.tenantId ?? "local",
      capacity: Math.max(1, Math.min(64, input.capacity ?? 1)),
      status: "active",
      registeredAt: now,
      lastHeartbeatAt: now,
      leases: 0
    };
    this.workers.set(worker.id, worker);
    return { ...worker };
  }

  heartbeat(workerId: string): WorkerRecord {
    const worker = this.requireWorker(workerId);
    worker.lastHeartbeatAt = this.clock().toISOString();
    worker.status = worker.leases >= worker.capacity ? "busy" : "active";
    return { ...worker };
  }

  offline(workerId: string): void {
    const worker = this.requireWorker(workerId);
    worker.status = "offline";
    for (const lease of [...this.leases.values()]) {
      if (lease.workerId === workerId) this.requeue(lease, "worker offline");
    }
  }

  enqueue(taskId: string, payload: Record<string, unknown> = {}, maxAttempts = this.maxAttempts): WorkerJob {
    const now = this.clock().toISOString();
    const job: WorkerJob = {
      id: `job-${randomUUID().slice(0, 8)}`,
      taskId,
      payload: { ...payload },
      attempts: 0,
      maxAttempts,
      status: "queued",
      createdAt: now,
      updatedAt: now,
      error: null
    };
    this.jobs.set(job.id, job);
    return { ...job };
  }

  /** Leases the oldest queued job from an eligible worker (least loaded first). */
  lease(workerId?: string): WorkerLease | null {
    const eligible = [...this.workers.values()]
      .filter((worker) => worker.status !== "offline" && worker.leases < worker.capacity && (!workerId || worker.id === workerId))
      .sort((left, right) => left.leases - right.leases);
    const worker = eligible[0];
    if (!worker) return null;
    const job = [...this.jobs.values()]
      .filter((item) => item.status === "queued")
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))[0];
    if (!job) return null;
    this.fencingToken += 1;
    const now = this.clock();
    const lease: WorkerLease = {
      jobId: job.id,
      workerId: worker.id,
      fencingToken: this.fencingToken,
      leasedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.leaseDurationMs).toISOString(),
      attempts: job.attempts + 1
    };
    job.status = "leased";
    job.attempts += 1;
    job.updatedAt = now.toISOString();
    job.error = null;
    worker.leases += 1;
    worker.status = worker.leases >= worker.capacity ? "busy" : "active";
    this.leases.set(job.id, lease);
    return { ...lease };
  }

  complete(lease: WorkerLease): void {
    const current = this.leases.get(lease.jobId);
    if (!current || current.fencingToken !== lease.fencingToken) throw new Error("STALE_LEASE");
    const job = this.requireJob(lease.jobId);
    job.status = "completed";
    job.updatedAt = this.clock().toISOString();
    this.release(current);
  }

  fail(lease: WorkerLease, error: unknown): WorkerJob {
    const current = this.leases.get(lease.jobId);
    if (!current || current.fencingToken !== lease.fencingToken) throw new Error("STALE_LEASE");
    const job = this.requireJob(lease.jobId);
    this.release(current);
    job.error = error instanceof Error ? error.message : String(error);
    job.updatedAt = this.clock().toISOString();
    if (job.attempts >= job.maxAttempts) {
      job.status = "dead_letter";
      this.deadLetters.push({
        jobId: job.id,
        taskId: job.taskId,
        workerId: lease.workerId,
        attempts: job.attempts,
        error: job.error,
        at: job.updatedAt
      });
    } else {
      job.status = "queued";
    }
    return { ...job };
  }

  /** Requeues leases whose worker stopped heartbeating past the lease duration. */
  reapExpired(): number {
    const now = this.clock().getTime();
    let reaped = 0;
    for (const lease of [...this.leases.values()]) {
      if (new Date(lease.expiresAt).getTime() <= now) {
        this.requeue(lease, "lease expired");
        reaped += 1;
      }
    }
    return reaped;
  }

  private requeue(lease: WorkerLease, reason: string): void {
    const job = this.jobs.get(lease.jobId);
    this.release(lease);
    if (!job || job.status !== "leased") return;
    job.error = reason;
    job.updatedAt = this.clock().toISOString();
    job.status = job.attempts >= job.maxAttempts ? "dead_letter" : "queued";
    if (job.status === "dead_letter") {
      this.deadLetters.push({
        jobId: job.id,
        taskId: job.taskId,
        workerId: lease.workerId,
        attempts: job.attempts,
        error: reason,
        at: job.updatedAt
      });
    }
  }

  private release(lease: WorkerLease): void {
    this.leases.delete(lease.jobId);
    const worker = this.workers.get(lease.workerId);
    if (worker) {
      worker.leases = Math.max(0, worker.leases - 1);
      worker.status = worker.status === "offline" ? "offline" : worker.leases >= worker.capacity ? "busy" : "active";
    }
  }

  private requireWorker(workerId: string): WorkerRecord {
    const worker = this.workers.get(workerId);
    if (!worker) throw new Error(`unknown worker: ${workerId}`);
    return worker;
  }

  private requireJob(jobId: string): WorkerJob {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(`unknown job: ${jobId}`);
    return job;
  }

  job(jobId: string): WorkerJob | null {
    const job = this.jobs.get(jobId);
    return job ? { ...job } : null;
  }

  leaseFor(jobId: string): WorkerLease | null {
    const lease = this.leases.get(jobId);
    return lease ? { ...lease } : null;
  }

  listWorkers(): WorkerRecord[] {
    return [...this.workers.values()].map((worker) => ({ ...worker }));
  }

  listJobs(): WorkerJob[] {
    return [...this.jobs.values()].map((job) => ({ ...job }));
  }

  deadLetterQueue(): DeadLetter[] {
    return this.deadLetters.map((item) => ({ ...item }));
  }

  stats(): WorkerStats {
    const jobs = [...this.jobs.values()];
    return {
      workers: this.workers.size,
      activeWorkers: [...this.workers.values()].filter((worker) => worker.status !== "offline").length,
      queued: jobs.filter((job) => job.status === "queued").length,
      leased: jobs.filter((job) => job.status === "leased").length,
      completed: jobs.filter((job) => job.status === "completed").length,
      deadLetters: jobs.filter((job) => job.status === "dead_letter").length,
      leases: this.leases.size
    };
  }
}

/** Simple in-process worker loop used by tests and the synthetic soak harness. */
export async function drainWorker(
  registry: WorkerRegistry,
  workerId: string,
  handler: (job: WorkerJob) => Promise<void>,
  options: { concurrency?: number } = {}
): Promise<number> {
  const concurrency = Math.max(1, options.concurrency ?? 1);
  let processed = 0;
  const run = async (): Promise<void> => {
    while (true) {
      const lease = registry.lease(workerId);
      if (!lease) return;
      const job = registry.job(lease.jobId);
      if (!job) return;
      try {
        await handler(job);
        registry.complete(lease);
      } catch (error) {
        registry.fail(lease, error);
      }
      processed += 1;
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => run()));
  return processed;
}
