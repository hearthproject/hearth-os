import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import type { BackgroundTaskRecord } from "@hearth/agent-runtime";
import { SqliteBackgroundTaskRegistry } from "./background-tasks.ts";

function record(overrides: Partial<BackgroundTaskRecord>): BackgroundTaskRecord {
  const now = new Date().toISOString();
  return {
    sessionId: "sh_test",
    taskId: "task-1",
    runId: "run-1",
    pid: null,
    startTime: now,
    command: "node -e \"setTimeout(() => {}, 30000)\"",
    outputPath: "C:\\temp\\sh_test.log",
    status: "running",
    exitCode: null,
    createdAt: now,
    updatedAt: now,
    ...overrides
  };
}

function withRegistry(fn: (registry: SqliteBackgroundTaskRegistry) => void): void {
  const root = mkdtempSync(join(tmpdir(), "hearth-background-test-"));
  const store = new HearthStore(join(root, "hearth.db"));
  try {
    fn(new SqliteBackgroundTaskRegistry(store));
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe("SqliteBackgroundTaskRegistry", () => {
  it("persists a running session and settles it", () => {
    withRegistry((registry) => {
      registry.start(record({ sessionId: "sh_one" }));
      expect(registry.get("sh_one")?.status).toBe("running");
      expect(registry.list("running")).toHaveLength(1);
      registry.finish("sh_one", 0, "exited");
      expect(registry.get("sh_one")?.status).toBe("exited");
      expect(registry.get("sh_one")?.exitCode).toBe(0);
      expect(registry.list("running")).toHaveLength(0);
    });
  });

  it("marks sessions from a previous host as lost without signalling the recorded PID", () => {
    withRegistry((registry) => {
      registry.start(record({ sessionId: "sh_dead", pid: 999_999 }));
      expect(registry.recoverLost()).toBe(1);
      expect(registry.get("sh_dead")?.status).toBe("lost");
    });
  });
});
