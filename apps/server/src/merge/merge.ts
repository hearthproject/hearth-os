import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

type MergeStatus =
  | "merged"
  | "conflict"
  | "acceptance_failed"
  | "dirty_worktree"
  | "dirty_target"
  | "nothing_to_merge"
  | "failed";

interface AcceptanceResult {
  command: string;
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface MergeFileChange {
  status: string;
  path: string;
}

export interface MergeReceipt {
  id: string;
  taskId: string | null;
  branch: string;
  baseSha: string;
  worktreeHead: string;
  targetBranch: string;
  targetHeadBefore: string;
  status: MergeStatus;
  strategy: "merge" | "cherry-pick";
  diffStat: string;
  files: MergeFileChange[];
  acceptance: AcceptanceResult[];
  conflictedFiles: string[];
  mergeCommit: string | null;
  rolledBack: boolean;
  message: string;
  createdAt: string;
  receiptPath: string | null;
}

export interface MergeWorktreeOptions {
  projectPath: string;
  worktreePath: string;
  branch: string;
  baseSha: string;
  targetBranch: string;
  taskId?: string | null;
  acceptance?: readonly string[];
  strategy?: "merge" | "cherry-pick";
  receiptDir?: string | null;
  timeoutMs?: number;
}

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: number | null;
}

function git(cwd: string, args: readonly string[], timeoutMs = 30_000): GitResult {
  const result = spawnSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true
  });
  return {
    ok: result.status === 0,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    status: result.status
  };
}

function requiredGit(cwd: string, args: readonly string[], timeoutMs = 30_000): string {
  const result = git(cwd, args, timeoutMs);
  if (!result.ok) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function canonicalPath(path: string): string {
  let absolute = resolve(path);
  try {
    absolute = realpathSync.native(absolute);
  } catch {
    // Missing path: keep the resolved string so the caller reports not-a-repo.
  }
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

function isRepoRoot(path: string): boolean {
  if (!existsSync(path)) return false;
  const result = git(path, ["rev-parse", "--show-toplevel"]);
  if (!result.ok) return false;
  const root = result.stdout.trim();
  if (!root) return false;
  // Git prints forward slashes and, on Windows, the long form of 8.3 paths
  // (C:/Users/RUNNER~1/... becomes C:/Users/runneradmin/...). Compare real
  // paths case-insensitively there instead of by raw string.
  return canonicalPath(root) === canonicalPath(path);
}

function parseChanges(raw: string): MergeFileChange[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [status = "", ...rest] = line.split("\t");
      return { status, path: rest.join("\t") };
    })
    .filter((change) => change.status.length > 0 && change.path.length > 0);
}

function conflicts(cwd: string): string[] {
  return requiredGit(cwd, ["diff", "--name-only", "--diff-filter=U"])
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function runCommand(command: string, cwd: string, timeoutMs: number): AcceptanceResult {
  const started = Date.now();
  // Acceptance commands are shell strings (quotes, pipes, env expansion). They
  // must go through a shell on every platform; shell:false would exec the whole
  // string as a single binary and fail on POSIX CI.
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true
  });
  return {
    command,
    ok: result.status === 0,
    exitCode: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    durationMs: Date.now() - started
  };
}

export function worktreeDiff(worktreePath: string, baseSha: string): {
  diffStat: string;
  files: MergeFileChange[];
  head: string;
} {
  if (!isRepoRoot(worktreePath)) throw new Error("WORKTREE_NOT_GIT");
  const head = requiredGit(worktreePath, ["rev-parse", "HEAD"]);
  const diffStat = requiredGit(worktreePath, ["diff", "--shortstat", `${baseSha}...HEAD`]);
  const files = parseChanges(requiredGit(worktreePath, ["diff", "--name-status", `${baseSha}...HEAD`]));
  return { diffStat, files, head };
}

function baseReceipt(options: MergeWorktreeOptions, values: Partial<MergeReceipt> & {
  status: MergeStatus;
  message: string;
  worktreeHead: string;
  targetHeadBefore: string;
  diffStat: string;
  files: MergeFileChange[];
}): MergeReceipt {
  return {
    id: randomUUID(),
    taskId: options.taskId ?? null,
    branch: options.branch,
    baseSha: options.baseSha,
    worktreeHead: values.worktreeHead,
    targetBranch: options.targetBranch,
    targetHeadBefore: values.targetHeadBefore,
    status: values.status,
    strategy: options.strategy ?? "merge",
    diffStat: values.diffStat,
    files: values.files,
    acceptance: values.acceptance ?? [],
    conflictedFiles: values.conflictedFiles ?? [],
    mergeCommit: values.mergeCommit ?? null,
    rolledBack: false,
    message: values.message,
    createdAt: new Date().toISOString(),
    receiptPath: null
  };
}

function writeMergeReceipt(receipt: MergeReceipt, receiptDir: string): string {
  mkdirSync(receiptDir, { recursive: true });
  const path = join(receiptDir, `${receipt.id}.json`);
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  return path;
}

/**
 * Merges one writer branch into a clean target checkout after acceptance.
 * A conflict never leaves the target dirty: the merge/cherry-pick is aborted and
 * the target HEAD is checked to equal the pre-merge commit before returning.
 */
export function mergeWorktree(options: MergeWorktreeOptions): MergeReceipt {
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!isRepoRoot(options.projectPath)) throw new Error("PROJECT_NOT_GIT");
  if (!isRepoRoot(options.worktreePath)) throw new Error("WORKTREE_NOT_GIT");
  const targetHeadBefore = requiredGit(options.projectPath, ["rev-parse", "HEAD"]);
  const worktreeHead = requiredGit(options.worktreePath, ["rev-parse", "HEAD"]);
  const { diffStat, files } = worktreeDiff(options.worktreePath, options.baseSha);
  const common = { worktreeHead, targetHeadBefore, diffStat, files };

  const worktreeDirty = requiredGit(options.worktreePath, ["status", "--porcelain"]);
  if (worktreeDirty.length > 0) {
    return baseReceipt(options, {
      ...common,
      status: "dirty_worktree",
      message: "工作树有未提交改动，拒绝合并"
    });
  }
  const targetDirty = requiredGit(options.projectPath, ["status", "--porcelain"]);
  if (targetDirty.length > 0) {
    return baseReceipt(options, {
      ...common,
      status: "dirty_target",
      message: "目标工作区有未提交改动，拒绝合并"
    });
  }
  if (files.length === 0) {
    return baseReceipt(options, {
      ...common,
      status: "nothing_to_merge",
      message: "分支相对基线没有改动"
    });
  }

  const acceptance = (options.acceptance ?? []).map((command) =>
    runCommand(command, options.worktreePath, timeoutMs)
  );
  const failedAcceptance = acceptance.find((result) => !result.ok);
  if (failedAcceptance) {
    return baseReceipt(options, {
      ...common,
      status: "acceptance_failed",
      acceptance,
      message: `验收失败：${failedAcceptance.command}`
    });
  }

  const currentBranch = requiredGit(options.projectPath, ["branch", "--show-current"]);
  if (currentBranch !== options.targetBranch) {
    return baseReceipt(options, {
      ...common,
      status: "failed",
      acceptance,
      message: `目标分支必须是 ${options.targetBranch}，当前是 ${currentBranch || "(detached)"}`
    });
  }

  const strategy = options.strategy ?? "merge";
  const mergeArgs = strategy === "cherry-pick"
    ? ["-c", "core.editor=true", "cherry-pick", worktreeHead]
    : ["-c", "core.editor=true", "merge", "--no-ff", "--no-edit", options.branch];
  const merge = git(options.projectPath, mergeArgs, timeoutMs);
  if (!merge.ok) {
    const conflicted = conflicts(options.projectPath);
    const abort = strategy === "cherry-pick"
      ? git(options.projectPath, ["cherry-pick", "--abort"])
      : git(options.projectPath, ["merge", "--abort"]);
    const headAfterAbort = requiredGit(options.projectPath, ["rev-parse", "HEAD"]);
    const clean = requiredGit(options.projectPath, ["status", "--porcelain"]).length === 0;
    const safelyAborted = abort.ok && headAfterAbort === targetHeadBefore && clean;
    return baseReceipt(options, {
      ...common,
      status: conflicted.length > 0 ? "conflict" : "failed",
      acceptance,
      conflictedFiles: conflicted,
      message: safelyAborted
        ? `合并冲突已回退（${conflicted.length} 个文件）`
        : `合并失败，且回退未完全成功：${merge.stderr.trim() || merge.stdout.trim()}`
    });
  }

  const mergeCommit = requiredGit(options.projectPath, ["rev-parse", "HEAD"]);
  return baseReceipt(options, {
    ...common,
    status: "merged",
    acceptance,
    mergeCommit,
    message: `已合并 ${options.branch}`
  });
}

/** Rolls back a successful merge only when the target still points at that merge commit. */
export function rollbackMerge(projectPath: string, receipt: MergeReceipt): MergeReceipt {
  if (receipt.status !== "merged" || !receipt.mergeCommit) {
    throw new Error("MERGE_NOT_ROLLBACKABLE");
  }
  const head = requiredGit(projectPath, ["rev-parse", "HEAD"]);
  if (head !== receipt.mergeCommit) throw new Error("MERGE_DRIFT");
  requiredGit(projectPath, ["reset", "--hard", receipt.targetHeadBefore]);
  return { ...receipt, status: "failed", rolledBack: true, message: "合并已回滚到合并前提交" };
}

/** Saves a receipt next to other task artifacts; returns a new receipt with its path. */
export function persistReceipt(receipt: MergeReceipt, receiptDir: string): MergeReceipt {
  const receiptPath = writeMergeReceipt(receipt, receiptDir);
  return { ...receipt, receiptPath };
}
