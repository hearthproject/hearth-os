import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join, relative, sep } from "node:path";

export interface PackageSnapshotFileV1 {
  path: string;
  sha256: string;
}

export interface PackageSnapshotV1 {
  schemaVersion: 1;
  id: string;
  createdAt: string;
  /** Snapshot directory relative to the plugins root. */
  path: string;
  /** Files copied from the installed tree. */
  entries: number;
  /** Lockfiles captured by the snapshot, with their digests. */
  lockfiles: PackageSnapshotFileV1[];
}

export interface RestoredPackageSnapshotV1 {
  restoredLockfile: boolean;
  entries: number;
}

const LOCKFILE_NAMES = new Set(["package-lock.json", "npm-shrinkwrap.json"]);
const MAX_SNAPSHOTS = 10;

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function walkFiles(directory: string, files: string[] = []): string[] {
  if (!existsSync(directory)) return files;
  for (const entry of readdirSync(directory)) {
    const absolute = join(directory, entry);
    const info = statSync(absolute);
    if (info.isDirectory()) walkFiles(absolute, files);
    else files.push(absolute);
  }
  return files;
}

/**
 * Snapshot the installed plugin tree before an operation mutates it.
 *
 * The installer's own backup only survives until `commit()`; a rollback issued
 * after a committed generation needs this durable copy to restore package files
 * and lockfiles together with the old generation.
 */
export function createPackageSnapshot(input: {
  root: string;
  installedRoot: string;
  now: () => Date;
  label?: string;
}): PackageSnapshotV1 {
  const createdAt = input.now().toISOString();
  const id = `${createdAt.replaceAll(/[^0-9A-Za-z]/g, "")}-${randomUUID().slice(0, 8)}`;
  const relativePath = join("snapshots", input.label ? `${sanitizeLabel(input.label)}-${id}` : id);
  const snapshotRoot = join(input.root, relativePath);
  mkdirSync(snapshotRoot, { recursive: true });
  const snapshotInstalled = join(snapshotRoot, "installed");
  let entries = 0;
  if (existsSync(input.installedRoot)) {
    cpSync(input.installedRoot, snapshotInstalled, { recursive: true, force: true });
    entries = walkFiles(snapshotInstalled).length;
  } else {
    mkdirSync(snapshotInstalled, { recursive: true });
  }
  const lockfiles = walkFiles(snapshotInstalled)
    .filter((path) => LOCKFILE_NAMES.has(path.split(sep).at(-1) ?? ""))
    .map((path) => ({ path: relative(snapshotInstalled, path), sha256: sha256File(path) }));
  const snapshot: PackageSnapshotV1 = {
    schemaVersion: 1,
    id,
    createdAt,
    path: relativePath,
    entries,
    lockfiles
  };
  writeFileSync(join(snapshotRoot, "snapshot.json"), `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  prunePackageSnapshots(input.root);
  return snapshot;
}

/** Restore the installed tree from a snapshot; the caller owns the installer lock. */
export function restorePackageSnapshot(input: {
  root: string;
  installedRoot: string;
  snapshot: PackageSnapshotV1;
}): RestoredPackageSnapshotV1 {
  const snapshotRoot = join(input.root, input.snapshot.path);
  const snapshotInstalled = join(snapshotRoot, "installed");
  if (!existsSync(snapshotInstalled)) {
    throw new Error(`插件包快照 ${input.snapshot.id} 不完整或已被清理`);
  }
  if (existsSync(input.installedRoot)) rmSync(input.installedRoot, { recursive: true, force: true });
  cpSync(snapshotInstalled, input.installedRoot, { recursive: true, force: true });
  return {
    restoredLockfile: input.snapshot.lockfiles.length > 0,
    entries: input.snapshot.entries
  };
}

export function readPackageSnapshot(root: string, snapshotPath: string): PackageSnapshotV1 | null {
  const manifestPath = join(root, snapshotPath, "snapshot.json");
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8")) as PackageSnapshotV1;
  } catch {
    return null;
  }
}

/** Keep only the newest snapshots so rollback history cannot grow forever. */
export function prunePackageSnapshots(root: string, keep = MAX_SNAPSHOTS): void {
  const snapshotsRoot = join(root, "snapshots");
  if (!existsSync(snapshotsRoot)) return;
  const directories = readdirSync(snapshotsRoot)
    .map((entry) => ({ entry, path: join(snapshotsRoot, entry) }))
    .filter((item) => statSync(item.path).isDirectory())
    .sort((left, right) => statSync(right.path).mtimeMs - statSync(left.path).mtimeMs);
  for (const stale of directories.slice(keep)) {
    rmSync(stale.path, { recursive: true, force: true });
  }
}

function sanitizeLabel(value: string): string {
  return value.replaceAll(/[^0-9A-Za-z._-]/g, "_").slice(0, 60);
}
