import type { EventEnvelope, RunRecord, TaskRecord } from "@hearth/core";
import type { NewEvent } from "../database.ts";

/**
 * Target repository contracts for the store split. `MetaRepository` is already
 * extracted; task/run/evidence implementations move behind these interfaces in
 * follow-up commits while `HearthStore` keeps a compatibility facade.
 */
export interface TaskRepository {
  getTask(id: string, options?: { includeDeleted?: boolean }): TaskRecord | null;
  listTasks(options?: { includeDeleted?: boolean }): TaskRecord[];
  appendEvent(event: NewEvent): EventEnvelope;
  listEvents(afterSeq?: number, taskId?: string): EventEnvelope[];
}

export interface RunRepository {
  getRun(id: string): RunRecord | null;
  listRuns(taskId: string): RunRecord[];
}

export type RepositoryContract = TaskRepository | RunRepository;
