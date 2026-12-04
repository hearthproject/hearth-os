import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HearthStore } from "@hearth/eventlog";
import type { MemoryFileSnapshot, MemoryFileStore, MemoryMigrationMarker } from "./memory-file-store.ts";

function escapeSqlString(value: string): string {
  return value.replaceAll("'", "''");
}

export interface MemoryMigrationResult {
  migrated: boolean;
  marker: MemoryMigrationMarker;
  backupPath: string | null;
  counts: Record<string, number>;
}

function snapshotFromStore(store: HearthStore, settings: MemoryFileSnapshot["settings"]): MemoryFileSnapshot {
  const memories = store.listMemories({ limit: 10_000 });
  return {
    settings,
    memories,
    versions: memories.flatMap((memory) => store.listMemoryVersions(memory.id)),
    conflicts: store.listMemoryConflicts(),
    recalls: store.listMemoryRecalls(),
    forgets: store.listMemoryForgetReceipts(),
    tombstones: store.listMemoryForgetTombstones(),
    consolidations: store.listMemoryConsolidationRuns(10_000),
    manifest: { version: 1, updatedAt: new Date().toISOString(), entries: {} },
    quarantined: []
  };
}

function countSnapshot(snapshot: MemoryFileSnapshot): Record<string, number> {
  return {
    memories: snapshot.memories.length,
    versions: snapshot.versions.length,
    conflicts: snapshot.conflicts.length,
    recalls: snapshot.recalls.length,
    forgets: snapshot.forgets.length,
    tombstones: snapshot.tombstones.length,
    consolidations: snapshot.consolidations.length
  };
}

/**
 * Export the database memory tables into the Markdown files once, then mark the
 * directory as migrated. The database remains a rebuildable index.
 */
export function migrateMemoryToFiles(
  store: HearthStore,
  files: MemoryFileStore,
  options: { clock?: () => Date; force?: boolean } = {}
): MemoryMigrationResult {
  files.ensureLayout();
  const clock = options.clock ?? (() => new Date());
  const marker = files.readMarker();
  if (marker && !options.force) {
    return { migrated: false, marker, backupPath: null, counts: marker.counts };
  }

  const storedSettings = store.getMemorySettings() ?? files.readSettings();
  const snapshot = snapshotFromStore(store, storedSettings);
  const counts = countSnapshot(snapshot);

  if (snapshot.memories.length === 0) {
    const next: MemoryMigrationMarker = {
      version: 1,
      migratedAt: clock().toISOString(),
      source: "empty",
      counts
    };
    files.writeMarker(next);
    files.writeSettings(storedSettings);
    return { migrated: false, marker: next, backupPath: null, counts };
  }

  if (files.hasEntries() && !options.force) {
    // Files already exist. They win; never overwrite them from a stale database.
    const next: MemoryMigrationMarker = {
      version: 1,
      migratedAt: clock().toISOString(),
      source: "files",
      counts
    };
    files.writeMarker(next);
    return { migrated: false, marker: next, backupPath: null, counts };
  }

  let backupPath: string | null = null;
  if (store.path !== ":memory:" && existsSync(store.path)) {
    const backupDir = join(dirname(store.path), "backups");
    mkdirSync(backupDir, { recursive: true });
    backupPath = join(backupDir, `memory-before-files-${clock().toISOString().replace(/[:.]/g, "-")}.sqlite`);
    try {
      store.db.exec(`VACUUM INTO '${escapeSqlString(backupPath)}'`);
    } catch {
      backupPath = null;
    }
  }

  files.writeSettings(storedSettings);
  for (const memory of snapshot.memories) files.writeMemory(memory);
  for (const version of snapshot.versions) files.writeVersion(version);
  for (const conflict of snapshot.conflicts) files.writeConflict(conflict);
  for (const recall of snapshot.recalls) files.appendRecall(recall);
  for (const receipt of snapshot.forgets) files.writeForget(receipt);
  for (const tombstone of snapshot.tombstones) files.writeTombstone(tombstone);
  for (const run of snapshot.consolidations) files.writeConsolidation(run);
  files.writeManifest();

  // Verify that every current memory reached a file before switching authority.
  const written = files.readSnapshot();
  if (written.memories.length !== snapshot.memories.length) {
    throw new Error(`记忆文件迁移不完整：数据库 ${snapshot.memories.length} 条，文件 ${written.memories.length} 条`);
  }
  const expectedIds = new Set(snapshot.memories.map((memory) => memory.id));
  const writtenIds = new Set(written.memories.map((memory) => memory.id));
  if ([...expectedIds].some((id) => !writtenIds.has(id))) {
    throw new Error("记忆文件迁移不完整：文件中的记忆 ID 与数据库不一致");
  }

  const next: MemoryMigrationMarker = {
    version: 1,
    migratedAt: clock().toISOString(),
    source: "database",
    counts
  };
  files.writeMarker(next);
  const reportPath = join(files.root, "MIGRATION.json");
  writeFileSync(reportPath, JSON.stringify({ marker: next, backupPath, counts }, null, 2) + "\n", "utf8");
  return { migrated: true, marker: next, backupPath, counts };
}

/** Read the migration marker for diagnostics endpoints. */
export function readMemoryMigration(files: MemoryFileStore): MemoryMigrationMarker | null {
  return files.readMarker();
}

/** Restore a database snapshot to the canonical files (used by backup restore). */
export function exportDatabaseMemoryToFiles(store: HearthStore, files: MemoryFileStore): void {
  exportSnapshot(store, files);
}

function exportSnapshot(store: HearthStore, files: MemoryFileStore): void {
  const snapshot = snapshotFromStore(store, store.getMemorySettings() ?? files.readSettings());
  files.ensureLayout();
  files.writeSettings(snapshot.settings);
  for (const memory of snapshot.memories) files.writeMemory(memory);
  for (const version of snapshot.versions) files.writeVersion(version);
  for (const conflict of snapshot.conflicts) files.writeConflict(conflict);
  for (const recall of snapshot.recalls) files.appendRecall(recall);
  for (const receipt of snapshot.forgets) files.writeForget(receipt);
  for (const tombstone of snapshot.tombstones) files.writeTombstone(tombstone);
  for (const run of snapshot.consolidations) files.writeConsolidation(run);
  files.writeManifest();
}

/** Read the migration report if present, for the storage diagnostics route. */
export function readMigrationReport(files: MemoryFileStore): Record<string, unknown> | null {
  const path = join(files.root, "MIGRATION.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}
