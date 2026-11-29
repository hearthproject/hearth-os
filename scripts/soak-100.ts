import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { WorkerRegistry, drainWorker, type WorkerJob } from "../apps/server/src/workers/registry.ts";

const sessions = Number.parseInt(process.env.HEARTH_SOAK_SESSIONS ?? "100", 10);
const workers = Number.parseInt(process.env.HEARTH_SOAK_WORKERS ?? "4", 10);
const concurrency = Number.parseInt(process.env.HEARTH_SOAK_CONCURRENCY ?? "5", 10);
const output = resolve(process.argv[2] ?? "bench/reports/soak-100.json");

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0;
}

const registry = new WorkerRegistry({ leaseDurationMs: 60_000, maxAttempts: 2 });
const startedAt = Date.now();
const queuedAt = new Map<string, number>();
const durations: number[] = [];
let modelCalls = 0;
let toolCalls = 0;

for (let index = 0; index < sessions; index += 1) {
  const job = registry.enqueue(`soak-${index}`, { fakeModel: true, fakeTools: true }, 2);
  queuedAt.set(job.id, Date.now());
}

for (let index = 0; index < workers; index += 1) {
  registry.register({ endpoint: `inproc://soak-${index}`, capacity: concurrency });
}

const workerIds = registry.listWorkers().map((worker) => worker.id);
const handler = async (job: WorkerJob): Promise<void> => {
  const queued = queuedAt.get(job.id) ?? Date.now();
  modelCalls += 1;
  toolCalls += 3;
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 2 + (job.taskId.length % 5)));
  durations.push(Date.now() - queued);
};

await Promise.all(workerIds.map((workerId) => drainWorker(registry, workerId, handler, { concurrency })));
const elapsedMs = Date.now() - startedAt;
const stats = registry.stats();
const heapUsedMb = Math.round((process.memoryUsage().heapUsed / 1024 / 1024) * 10) / 10;

const report = {
  version: 1,
  generatedAt: new Date().toISOString(),
  scenario: {
    sessions,
    workers,
    concurrencyPerWorker: concurrency,
    model: "fake",
    tools: "fake",
    realModelCalls: 0
  },
  result: {
    completed: stats.completed,
    deadLetters: stats.deadLetters,
    queued: stats.queued,
    leased: stats.leased,
    elapsedMs,
    throughputPerSecond: Math.round((stats.completed / Math.max(1, elapsedMs)) * 1000 * 10) / 10,
    queueP50Ms: Math.round(percentile(durations, 50)),
    queueP95Ms: Math.round(percentile(durations, 95)),
    heapUsedMb,
    modelCalls,
    toolCalls
  },
  limits: [
    "Fake model and fake tools only; this does not measure provider latency or real sandbox cost.",
    "Single process; worker registry is in-memory and does not exercise HTTP transport."
  ]
};

mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
process.stdout.write(`${JSON.stringify(report)}\n`);
