export const DEFAULT_MAX_CONCURRENT_RUNS = 3;
export const DEFAULT_MAX_QUEUED_TASKS = 50;

export function maxConcurrentRunsFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.HEARTH_MAX_CONCURRENT_RUNS ?? DEFAULT_MAX_CONCURRENT_RUNS);
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_MAX_CONCURRENT_RUNS;
}

export function maxQueuedTasksFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.HEARTH_MAX_QUEUED_TASKS ?? DEFAULT_MAX_QUEUED_TASKS);
  return Number.isInteger(value) && value >= 0 ? value : DEFAULT_MAX_QUEUED_TASKS;
}
