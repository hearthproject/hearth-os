import { exec as execCallback, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import picomatch from "picomatch";
import { RE2JS } from "re2js";
import type { TaskNetworkMode, TaskPermissions } from "@hearth/core";
import type { DocumentBlockInput, SpreadsheetSheetInput } from "../documents.ts";
import type { AgentTool, AgentToolContext, AgentToolResult } from "../types.ts";
import { imagePartFromBuffer, imagePartFromFile } from "../image-parts.ts";
import { fetchWebSnapshot } from "../web-fetch.ts";
import { applyEdit, findEditMatch, normalizeFile, restoreFile } from "../harness/edit-match.ts";
import { omissionPlaceholderError } from "../harness/omission.ts";
import { createMemoryTools } from "../harness/memory.ts";
import { createGoalTools } from "../harness/goal.ts";
import { searchFiles } from "../harness/search.ts";
import { fileReadState, hashContent, rangesCover, recordCommand, recordFileModified, recordFileRead, requireReadBeforeWrite } from "../harness/file-state.ts";
import { recordCreatedFile, recordSnapshotAfterMutation, rewindTool, rewindTurnTool, snapshotBeforeMutation } from "../harness/snapshots.ts";
import { killShellSession, resizeShellSession, runShellSession, shellOutput, shellSessionInfo, startShellSession, waitShellSession, writeShellInput } from "../harness/shell-session.ts";
import { truncateToolOutput, writeFullToolOutput } from "../harness/tool-output.ts";
import { classifyShellCommand, commandPolicyIssue } from "../harness/command-policy.ts";
import { todoReadTool, todoWriteTool } from "../harness/todo.ts";
import { submitPlanTool } from "../harness/plan.ts";
import { diagnosticsTool, runTestsTool } from "../harness/verification.ts";
import { finishActiveWork, runningActiveWork, startActiveWork } from "../harness/active-work.ts";
import { applyToolMetadata } from "../tool-metadata.ts";


export const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_LIST_ENTRIES = 500;
export const MAX_SEARCH_RESULTS = 100;
export const MAX_GLOB_RESULTS = 500;
export const MAX_GREP_PATTERN_LENGTH = 500;
export const MAX_SCAN_MS = 10_000;
export const MAX_SHELL_OUTPUT_CHARS = 8_000;
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;
export const MAX_DOCUMENT_OUTPUT_CHARS = 200_000;
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "coverage", ".next", ".cache", ".turbo"]);


export function resolveSafe(candidate: string, base: string, roots: string[], fullAccess = false): string {
  const target = isAbsolute(candidate) ? resolve(candidate) : resolve(base, candidate);
  if (fullAccess) return target;
  for (const root of roots) {
    const resolvedRoot = resolve(root);
    if (target === resolvedRoot || target.startsWith(resolvedRoot + sep)) return target;
  }
  throw new Error(`路径不在授权范围内：${candidate}`);
}

export function assertReadable(target: string, roots: string[], fullAccess = false): void {
  if (fullAccess) return;
  if (!roots.length) throw new Error("没有读取权限");
  const root = roots.find((item) => target === resolve(item) || target.startsWith(resolve(item) + sep));
  if (!root) throw new Error(`路径不在读取范围内：${target}`);
  const realRoot = canonicalPath(root);
  const realTarget = canonicalPath(target);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) throw new Error(`路径通过符号链接越界：${target}`);
}

export function assertWritable(target: string, roots: string[], fullAccess = false): void {
  if (fullAccess) return;
  if (!roots.length) throw new Error("没有写入权限");
  const root = roots.find((item) => target === resolve(item) || target.startsWith(resolve(item) + sep));
  if (!root) throw new Error(`路径不在写入范围内：${target}`);
  const realRoot = canonicalPath(root);
  const realTarget = canonicalPath(target);
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) throw new Error(`路径通过符号链接越界：${target}`);
}

export function canonicalPath(path: string): string {
  let probe = resolve(path);
  const tail: string[] = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    tail.unshift(basename(probe));
    probe = parent;
  }
  const real = existsSync(probe) ? realpathSync(probe) : probe;
  return resolve(real, ...tail);
}

export function shellEffectForArgs(input: unknown): "read" | "local_write" | "external_write" | "destructive" | "unknown" {
  let command = "";
  try {
    const args = objectArgs(input);
    command = typeof args.command === "string" ? args.command.trim() : "";
  } catch {
    return "unknown";
  }
  if (!command) return "unknown";
  const kind = classifyShellCommand(command).kind;
  if (kind === "read-only") return "read";
  if (kind === "destructive") return "destructive";
  if (externalShellSideEffect(command)) return "external_write";
  if (kind === "mutating") return "local_write";
  return "unknown";
}

/**
 * `classifyShellCommand` knows local mutation but not remote ownership. These
 * patterns are the conservative subset that can change state outside the
 * workspace and therefore must be reconciled rather than replayed.
 */
function externalShellSideEffect(command: string): boolean {
  if (/\bgit\s+push\b/i.test(command) && !/\s--dry-run\b/i.test(command)) return true;
  if (/\bgh\b/i.test(command)) return true;
  if (/\b(npm\s+publish|pnpm\s+publish|yarn\s+publish|docker\s+push|scp)\b/i.test(command)) return true;
  if (/\bcurl\b.*(-X\s*(POST|PUT|PATCH|DELETE)|--data|--upload-file|-d\s|-F\s)/i.test(command)) return true;
  if (/\b(invoke-restmethod|irm)\b.*-method\s*(post|put|patch|delete)/i.test(command)) return true;
  return false;
}

export function objectArgs(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("工具参数必须是对象");
  return input as Record<string, unknown>;
}

export function stringArg(args: Record<string, unknown>, key: string, allowEmpty = false): string {
  const value = args[key];
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) throw new Error(`缺少参数：${key}`);
  return value;
}

export function optionalStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function intArg(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = Number(args[key]);
  return Number.isFinite(value) ? Math.trunc(value) : fallback;
}

export function stringArrayArg(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return values.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

export function spreadsheetSheetsArg(value: unknown): SpreadsheetSheetInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("sheets 必须是非空数组");
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`第 ${index + 1} 个工作表参数无效`);
    const sheet = entry as Record<string, unknown>;
    const name = stringArg(sheet, "name");
    if (!Array.isArray(sheet.rows)) throw new Error(`工作表 ${name} 缺少 rows 数组`);
    const rows = sheet.rows.map((row, rowIndex) => {
      if (!Array.isArray(row)) throw new Error(`工作表 ${name} 第 ${rowIndex + 1} 行必须是数组`);
      return row.map((cell, columnIndex) => {
        if (cell === null || typeof cell === "string" || typeof cell === "number" || typeof cell === "boolean") return cell;
        throw new Error(`工作表 ${name} 第 ${rowIndex + 1} 行第 ${columnIndex + 1} 列类型不受支持`);
      });
    });
    return { name, rows };
  });
}

export function documentBlocksArg(value: unknown): DocumentBlockInput[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("blocks 必须是非空数组");
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`第 ${index + 1} 个文档段落参数无效`);
    const block = entry as Record<string, unknown>;
    const type = stringArg(block, "type");
    if (type !== "heading" && type !== "paragraph" && type !== "bullet" && type !== "numbered") throw new Error(`不支持的文档段落类型：${type}`);
    return {
      type,
      text: stringArg(block, "text", true),
      ...(block.level === undefined ? {} : { level: intArg(block, "level", 1) })
    };
  });
}

export function toGlobMatcher(pattern: string): (candidate: string) => boolean {
  if (pattern.length > MAX_GREP_PATTERN_LENGTH) throw new Error(`glob 模式过长，最多 ${MAX_GREP_PATTERN_LENGTH} 个字符`);
  return picomatch(pattern.replace(/\\/g, "/"), { dot: false, nocase: process.platform === "win32" });
}

export function walkFiles(root: string, deadline: number, visit: (file: string) => boolean): void {
  const ensureTime = () => {
    if (Date.now() > deadline) throw new Error(`文件扫描超过 ${MAX_SCAN_MS / 1_000} 秒预算，请缩小搜索范围`);
  };
  ensureTime();
  const rootStat = lstatSync(root);
  if (rootStat.isFile()) {
    visit(root);
    return;
  }
  if (!rootStat.isDirectory()) throw new Error(`不是普通文件或目录：${root}`);
  const visitDirectory = (directory: string): boolean => {
    ensureTime();
    let children;
    try {
      children = readdirSync(directory, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const child of children) {
      ensureTime();
      if (child.name.startsWith(".") || SKIP_DIRS.has(child.name)) continue;
      const absolute = resolve(directory, child.name);
      if (child.isDirectory()) {
        if (!visitDirectory(absolute)) return false;
      } else if (child.isFile() && !visit(absolute)) {
        return false;
      }
    }
    return true;
  };
  visitDirectory(root);
}

function grepFile(file: string, root: string, regex: RE2JS, maxResults: number, results: string[]): void {
  if (!isTextExtension(extname(file).toLowerCase())) return;
  try {
    if (statSync(file).size > MAX_READ_BYTES) return;
    const content = readFileSync(file, "utf8");
    if (content.includes("\u0000")) return;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length && results.length < maxResults; index += 1) {
      const line = lines[index] ?? "";
      if (regex.matcher(line).find()) {
        results.push(`${relative(root, file).replace(/\\/g, "/")}:${index + 1}: ${line.trim().slice(0, 240)}`);
      }
    }
  } catch {
    // Ignore unreadable files during search.
  }
}

export function walk(root: string, directory: string, depth: number, entries: string[]): void {
  if (entries.length >= MAX_LIST_ENTRIES) return;
  let children;
  try {
    children = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const child of children) {
    if (entries.length >= MAX_LIST_ENTRIES) return;
    if (child.name.startsWith(".") || SKIP_DIRS.has(child.name)) continue;
    const absolute = resolve(directory, child.name);
    const rel = relative(root, absolute).replace(/\\/g, "/");
    if (child.isDirectory()) {
      entries.push(`${rel}/`);
      if (depth > 1) walk(root, absolute, depth - 1, entries);
    } else if (child.isFile()) {
      entries.push(rel);
    }
  }
}

export function search(directory: string, query: string, maxResults: number, results: string[]): void {
  if (results.length >= maxResults) return;
  if (existsSync(directory) && lstatSync(directory).isFile()) {
    searchFile(directory, directory, query, maxResults, results);
    return;
  }
  let children;
  try {
    children = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const child of children) {
    if (results.length >= maxResults) return;
    if (child.name.startsWith(".") || SKIP_DIRS.has(child.name)) continue;
    const absolute = resolve(directory, child.name);
    if (child.isDirectory()) search(absolute, query, maxResults, results);
    else if (child.isFile()) searchFile(absolute, directory, query, maxResults, results);
  }
}

function searchFile(file: string, root: string, query: string, maxResults: number, results: string[]): void {
  const extension = extname(file).toLowerCase();
  if (!isTextExtension(extension)) return;
  try {
    if (statSync(file).size > MAX_READ_BYTES) return;
    const content = readFileSync(file, "utf8");
    if (content.includes("\u0000")) return;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length && results.length < maxResults; index += 1) {
      const line = lines[index] ?? "";
      if (line.toLowerCase().includes(query)) {
        results.push(`${relative(root, file).replace(/\\/g, "/")}:${index + 1}: ${line.trim().slice(0, 240)}`);
      }
    }
  } catch {
    // Ignore unreadable files during search.
  }
}

function isTextExtension(extension: string): boolean {
  return extension === "" || [".md", ".txt", ".json", ".jsonl", ".csv", ".tsv", ".ts", ".tsx", ".js", ".jsx", ".css", ".html", ".xml", ".yml", ".yaml", ".toml", ".ini", ".log", ".py", ".sh", ".ps1", ".sql"].includes(extension);
}

export function parsePatch(patch: string): Array<
  | { type: "update"; path: string; hunks: string[][]; moveTo?: string }
  | { type: "add"; path: string; content: string }
  | { type: "delete"; path: string }
> {
  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  const operations: Array<
    | { type: "update"; path: string; hunks: string[][]; moveTo?: string }
    | { type: "add"; path: string; content: string }
    | { type: "delete"; path: string }
  > = [];
  let current: { type: "update"; path: string; hunks: string[][]; moveTo?: string } | { type: "add"; path: string; lines: string[] } | { type: "delete"; path: string } | null = null;
  for (const line of lines) {
    if (line.startsWith("*** Update File: ")) {
      current = { type: "update", path: line.slice("*** Update File: ".length).trim(), hunks: [] };
      operations.push(current);
      continue;
    }
    if (line.startsWith("*** Add File: ")) {
      current = { type: "add", path: line.slice("*** Add File: ".length).trim(), lines: [] };
      operations.push({ type: "add", path: current.path, content: "" });
      continue;
    }
    if (line.startsWith("*** Delete File: ")) {
      current = { type: "delete", path: line.slice("*** Delete File: ".length).trim() };
      operations.push(current);
      continue;
    }
    if (line.startsWith("*** Move to: ") && current?.type === "update") {
      current.moveTo = line.slice("*** Move to: ".length).trim();
      continue;
    }
    if (line === "*** End Patch" || line === "*** Begin Patch") continue;
    if (!current) continue;
    if (current.type === "update") {
      if (line.startsWith("@@")) {
        current.hunks.push([]);
      } else if (current.hunks.length > 0 && /^[+\- ]/.test(line)) {
        current.hunks.at(-1)?.push(line);
      }
    } else if (current.type === "add") {
      const target = operations.find((operation) => operation.type === "add" && operation.path === current?.path);
      if (target?.type === "add" && line.startsWith("+")) target.content += `${line.slice(1)}\n`;
    }
  }
  return operations;
}

export function applyHunk(content: string, hunk: string[]): string {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  for (const line of hunk) {
    const marker = line.charAt(0);
    const rest = line.slice(1);
    if (marker !== "+") oldLines.push(rest);
    if (marker !== "-") newLines.push(rest);
  }
  const oldText = oldLines.join("\n");
  const newText = newLines.join("\n");
  const hadCrlf = content.includes("\r\n");
  const normalized = content.replace(/\r\n/g, "\n");
  if (!oldText.trim()) {
    const appended = `${normalized}${newText}`;
    return hadCrlf ? appended.replace(/\n/g, "\r\n") : appended;
  }
  const placeholderIssue = omissionPlaceholderError(oldText, "补丁片段");
  if (placeholderIssue) throw new Error(placeholderIssue);
  const match = findEditMatch(normalized, oldText);
  if (!("start" in match)) throw new Error(`补丁片段未匹配：${match.error}`);
  const result = applyEdit(normalized, match, newText);
  return hadCrlf ? result.replace(/\n/g, "\r\n") : result;
}

export function captureWindowsScreen(target: string, signal: AbortSignal): Promise<void> {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen",
    "$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height",
    "$graphics = [System.Drawing.Graphics]::FromImage($bitmap)",
    "$graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bounds.Size)",
    `$bitmap.Save('${target.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "$graphics.Dispose()",
    "$bitmap.Dispose()"
  ].join("; ");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolvePromise, reject) => {
    execCallback(
      `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
      { timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true, signal },
      (error, stdout, stderr) => {
        if (error) {
          const detail = [stderr, stdout, error.message].filter(Boolean).join("\n").trim();
          reject(new Error(`桌面截图失败：${detail.slice(-2_000)}`));
          return;
        }
        resolvePromise();
      }
    );
  });
}

export function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "string") result[key] = item;
  }
  return Object.keys(result).length ? result : undefined;
}

export function isTestCommand(command: string): boolean {
  return /(^|\s)(npm|pnpm|yarn|bun)\s+(run\s+)?test\b|\b(pytest|vitest|jest|go test|cargo test|mvn test|gradlew test|rspec|phpunit|dotnet test|ctest)\b/i.test(command);
}

export function assertSafeCommand(command: string, networkAllowed: boolean): void {
  const normalized = command.toLowerCase();
  if (/rm\s+-rf\s+[\/~]|format\s+[a-z]:|shutdown|reboot|stop-computer/.test(normalized)) {
    throw new Error("命令被安全策略拒绝");
  }
  if (!networkAllowed && /(\bgh\b|(?:^|\s)git\s+(?:clone|fetch|pull|push|ls-remote)|curl|wget|invoke-webrequest|ssh|scp|ftp)\b/.test(normalized)) {
    throw new Error("任务没有网络权限，不能运行联网命令");
  }
}

function runCommand(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  workspaceRoot: string
): Promise<{ content: string; isError: boolean }> {
  return new Promise((resolvePromise) => {
    const logDirectory = join(workspaceRoot, ".hearth", "shell");
    mkdirSync(logDirectory, { recursive: true });
    const logPath = join(logDirectory, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}.log`);
    const log = createWriteStream(logPath, { flags: "a", encoding: "utf8" });
    log.on("error", () => undefined);
    log.write(`$ ${command}\n# cwd: ${cwd}\n# started: ${new Date().toISOString()}\n\n`);
    const logLabel = relative(workspaceRoot, logPath).replace(/\\/g, "/");
    let tail = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let spawnError: Error | null = null;
    const capture = (chunk: Buffer | string): void => {
      const text = chunk.toString();
      log.write(text);
      tail = `${tail}${text}`.slice(-MAX_SHELL_OUTPUT_CHARS * 2);
    };
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);
    const onAbort = (): void => {
      aborted = true;
      killProcessTree(child.pid);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => {
      spawnError = error;
    });
    child.on("close", (code, closeSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      const footer = `\n\n# exited: ${new Date().toISOString()}\n# code: ${code ?? "null"} signal: ${closeSignal ?? "none"} timeout: ${timedOut} aborted: ${aborted}\n`;
      const complete = (content: string, isError: boolean): void => {
        log.end(footer, () => resolvePromise({ content, isError }));
      };
      const detail = tail.trim();
      const logNotice = `完整日志：${logLabel}`;
      if (timedOut) {
        complete(`命令失败：执行超过 ${timeoutMs}ms，进程树已终止。\n${detail ? `${detail.slice(-4_000)}\n` : ""}${logNotice}`, true);
        return;
      }
      if (aborted) {
        complete(`命令失败：任务已取消，进程树已终止。\n${logNotice}`, true);
        return;
      }
      if (spawnError) {
        complete(`命令失败：${spawnError.message}\n${logNotice}`, true);
        return;
      }
      if (code !== 0) {
        complete(`命令失败：退出码 ${code ?? "unknown"}${closeSignal ? `，信号 ${closeSignal}` : ""}\n${detail ? `${detail.slice(-4_000)}\n` : ""}${logNotice}`, true);
        return;
      }
      complete(`${detail ? detail.slice(-MAX_SHELL_OUTPUT_CHARS) : "（命令没有输出）"}\n${logNotice}`, false);
    });
  });
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process may already have exited.
    }
  }
}

export function hostAllowed(hostname: string, allowed: string[]): boolean {
  const host = hostname.toLowerCase();
  if (allowed.includes("*")) return true;
  return allowed.some((item) => {
    const allowedHost = item.toLowerCase();
    return host === allowedHost || (allowedHost.startsWith("*.") && host.endsWith(allowedHost.slice(1)));
  });
}

export function countOccurrences(content: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = content.indexOf(needle);
  while (index >= 0) {
    count += 1;
    index = content.indexOf(needle, index + needle.length);
  }
  return count;
}

export function writeFileAtomic(target: string, content: string | Uint8Array): void {
  mkdirSync(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, "utf8");
    renameSync(temporary, target);
  } catch (error) {
    if (existsSync(temporary)) unlinkSync(temporary);
    throw error;
  }
}

export function commitFileChanges(changes: Array<{ target: string; content: string | null; previous: string | null }>): void {
  const staged = new Map<string, string>();
  let committing = false;
  try {
    for (const change of changes) {
      if (change.content === null) continue;
      mkdirSync(dirname(change.target), { recursive: true });
      const temporary = `${change.target}.${randomUUID()}.tmp`;
      writeFileSync(temporary, change.content, "utf8");
      staged.set(change.target, temporary);
    }
    committing = true;
    for (const change of changes) {
      if (change.content === null) {
        unlinkSync(change.target);
      } else {
        renameSync(staged.get(change.target)!, change.target);
        staged.delete(change.target);
      }
    }
  } catch (error) {
    if (committing) {
      for (const change of [...changes].reverse()) {
        try {
          if (change.previous === null) {
            if (existsSync(change.target)) unlinkSync(change.target);
          } else {
            writeFileAtomic(change.target, change.previous);
          }
        } catch {
          // Keep the original failure and best-effort rollback.
        }
      }
    }
    throw error;
  } finally {
    for (const temporary of staged.values()) {
      try {
        if (existsSync(temporary)) unlinkSync(temporary);
      } catch {
        // Ignore temporary cleanup failures.
      }
    }
  }
}

export function previewDiff(path: string, before: string, after: string): string {
  if (before === after) return "";
  const oldLines = before === "" ? [] : before.replace(/\r\n/g, "\n").split("\n");
  const newLines = after === "" ? [] : after.replace(/\r\n/g, "\n").split("\n");
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) suffix += 1;
  const removed = oldLines.slice(prefix, oldLines.length - suffix);
  const added = newLines.slice(prefix, newLines.length - suffix);
  const start = prefix + 1;
  const lines = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${start},${removed.length} +${start},${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`)
  ];
  const text = lines.join("\n");
  return text.length > 4_000 ? `${text.slice(0, 4_000)}\n... 差异已截断` : text;
}

