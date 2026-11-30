#!/usr/bin/env node
/**
 * Repo policy gate (Wave 8):
 *  1. No source file may exceed 1500 lines unless it is in the debt allowlist.
 *  2. An allowlisted file may not grow past its recorded baseline.
 *  3. Packages may not import from apps/ (dependency direction).
 *
 * The allowlist is debt, not permission: splitting a file should lower its
 * baseline in the same commit.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const MAX_LINES = 1500;

// Recorded 2026-11-30. Lower these as files are split; never raise silently.
const DEBT = new Map([
  ["packages/eventlog/src/database.ts", 6248],
  ["apps/server/src/scheduler.ts", 4861],
  ["apps/server/src/app.ts", 4020],
  ["apps/web/src/pages/ChatPage.tsx", 3297],
  ["packages/core/src/types.ts", 3217],
  ["apps/server/src/native-executor.ts", 2098],
  ["packages/agent-runtime/src/tools.ts", 2018],
  ["packages/agent-runtime/src/runtime.ts", 1927],
  ["apps/server/src/goals.ts", 1509]
]);

function walk(directory, files = []) {
  for (const entry of readdirSync(directory)) {
    if (entry === "node_modules" || entry === "dist" || entry === ".git") continue;
    const absolute = join(directory, entry);
    const info = statSync(absolute);
    if (info.isDirectory()) walk(absolute, files);
    else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) files.push(absolute);
  }
  return files;
}

const files = [...walk(join(ROOT, "apps")), ...walk(join(ROOT, "packages"))];
const failures = [];
let largest = { path: null, lines: 0 };

for (const file of files) {
  const path = relative(ROOT, file).replaceAll("\\", "/");
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n").length;
  if (lines > largest.lines) largest = { path, lines };
  const baseline = DEBT.get(path);
  if (baseline !== undefined) {
    if (lines > baseline) failures.push(`${path}: ${lines} lines exceeds debt baseline ${baseline}; split instead of growing`);
  } else if (lines > MAX_LINES) {
    failures.push(`${path}: ${lines} lines exceeds ${MAX_LINES}; add a split, not an allowlist entry`);
  }
  if (path.startsWith("packages/")) {
    const illegal = text.match(/from\s+["'][^"']*apps\/[^"']*["']/);
    if (illegal) failures.push(`${path}: package imports app code (${illegal[0]})`);
  }
}

for (const [path] of DEBT) {
  if (!files.some((file) => relative(ROOT, file).replaceAll("\\", "/") === path)) {
    failures.push(`${path}: debt entry is stale (file removed or renamed); drop it from the allowlist`);
  }
}

process.stdout.write(JSON.stringify({
  ok: failures.length === 0,
  files: files.length,
  largest,
  debtFiles: DEBT.size,
  maxLines: MAX_LINES,
  failures
}, null, 2) + "\n");
if (failures.length > 0) process.exitCode = 1;
