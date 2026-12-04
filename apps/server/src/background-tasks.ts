import type { HearthStore } from "@hearth/eventlog";
import {
  type BackgroundTaskRecord,
  type BackgroundTaskRegistry,
  type BackgroundTaskStatus
} from "@hearth/agent-runtime";

/**
 * SQLite-backed registry for shell processes. Lives on the same HearthStore
 * connection as every other write, so there is still one SQLite writer.
 */
export class SqliteBackgroundTaskRegistry implements BackgroundTaskRegistry {
  constructor(private readonly store: HearthStore) {}

  start(record: BackgroundTaskRecord): void {
    this.store.db.prepare(
      `INSERT INTO background_processes
       (session_id, task_id, run_id, pid, start_time, command, output_path, pty, status, exit_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'running', NULL, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         pid = excluded.pid, start_time = excluded.start_time, command = excluded.command,
         output_path = excluded.output_path, pty = 0, status = 'running',
         exit_code = NULL, updated_at = excluded.updated_at`
    ).run(
      record.sessionId,
      record.taskId,
      record.runId,
      record.pid,
      record.startTime,
      record.command,
      record.outputPath,
      record.createdAt,
      record.updatedAt
    );
  }

  finish(sessionId: string, exitCode: number | null, status: Exclude<BackgroundTaskStatus, "running">): void {
    this.store.db.prepare(
      `UPDATE background_processes SET status = ?, exit_code = ?, updated_at = ? WHERE session_id = ? AND status = 'running'`
    ).run(status, exitCode, new Date().toISOString(), sessionId);
  }

  get(sessionId: string): BackgroundTaskRecord | null {
    const row = this.store.db.prepare("SELECT * FROM background_processes WHERE session_id = ?").get(sessionId) as Record<string, unknown> | undefined;
    return row ? rowToRecord(row) : null;
  }

  list(status?: BackgroundTaskStatus): BackgroundTaskRecord[] {
    const rows = status
      ? this.store.db.prepare("SELECT * FROM background_processes WHERE status = ? ORDER BY created_at").all(status)
      : this.store.db.prepare("SELECT * FROM background_processes ORDER BY created_at").all();
    return (rows as Record<string, unknown>[]).map(rowToRecord);
  }

  /**
   * Called before the host becomes ready. A session from a previous host
   * cannot be adopted by a new runtime, so mark it lost. We intentionally do
   * not signal the recorded PID: without a creation-time check the id may
   * already belong to an unrelated process.
   */
  recoverLost(): number {
    let recovered = 0;
    for (const record of this.list("running")) {
      this.finish(record.sessionId, null, "lost");
      recovered += 1;
    }
    return recovered;
  }
}

let installedRegistry: SqliteBackgroundTaskRegistry | null = null;

export function installBackgroundTaskRegistry(store: HearthStore): SqliteBackgroundTaskRegistry {
  const registry = new SqliteBackgroundTaskRegistry(store);
  installedRegistry = registry;
  return registry;
}

export function getBackgroundTaskRegistry(): SqliteBackgroundTaskRegistry | null {
  return installedRegistry;
}

export function resetBackgroundTaskRegistry(): void {
  installedRegistry = null;
}

function rowToRecord(row: Record<string, unknown>): BackgroundTaskRecord {
  return {
    sessionId: String(row.session_id),
    taskId: typeof row.task_id === "string" ? row.task_id : null,
    runId: typeof row.run_id === "string" ? row.run_id : null,
    pid: typeof row.pid === "number" ? row.pid : null,
    startTime: typeof row.start_time === "string" ? row.start_time : null,
    command: String(row.command),
    outputPath: String(row.output_path),
    status: String(row.status) as BackgroundTaskStatus,
    exitCode: typeof row.exit_code === "number" ? row.exit_code : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}
