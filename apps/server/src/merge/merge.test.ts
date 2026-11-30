import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { mergeWorktree, rollbackMerge, worktreeDiff } from "./merge.ts";

const dirs: string[] = [];

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return (result.stdout ?? "").trim();
}

function repo(): { root: string; base: string } {
  const root = mkdtempSync(join(tmpdir(), "hearth-merge-"));
  dirs.push(root);
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.email", "merge@example.com"]);
  git(root, ["config", "user.name", "Merge Test"]);
  writeFileSync(join(root, "shared.txt"), "line one\nline two\n", "utf8");
  git(root, ["add", "."]);
  git(root, ["commit", "-m", "initial"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  return { root, base };
}

function writer(root: string, branch: string, file: string, content: string): string {
  git(root, ["branch", branch]);
  const path = mkdtempSync(join(tmpdir(), "hearth-writer-"));
  dirs.push(path);
  git(root, ["clone", "--branch", branch, root, path]);
  git(path, ["config", "user.email", `${branch}@example.com`]);
  git(path, ["config", "user.name", branch]);
  writeFileSync(join(path, file), content, "utf8");
  git(path, ["add", "."]);
  git(path, ["commit", "-m", `${branch} change`]);
  git(path, ["push", "origin", branch]);
  return path;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("merge pipeline", { timeout: 120_000 }, () => {
  it("merges two writers that touch different files and records a receipt", () => {
    const { root, base } = repo();
    const first = writer(root, "writer-a", "a.txt", "alpha\n");
    const second = writer(root, "writer-b", "b.txt", "beta\n");

    const one = mergeWorktree({
      projectPath: root,
      worktreePath: first,
      branch: "writer-a",
      baseSha: base,
      targetBranch: "main",
      acceptance: [`"${process.execPath}" -e 0`]
    });
    expect(one.status).toBe("merged");
    expect(one.diffStat).toContain("1 file");
    expect(one.acceptance[0]?.ok).toBe(true);

    const two = mergeWorktree({
      projectPath: root,
      worktreePath: second,
      branch: "writer-b",
      baseSha: base,
      targetBranch: "main"
    });
    expect(two.status).toBe("merged");
    expect(git(root, ["show", "HEAD:a.txt"])).toBe("alpha");
    expect(git(root, ["show", "HEAD:b.txt"] )).toBe("beta");
    expect(git(root, ["status", "--porcelain"]).length).toBe(0);
  });

  it("aborts a same-file conflict and leaves the target at the previous commit", () => {
    const { root, base } = repo();
    const first = writer(root, "writer-a", "shared.txt", "writer a\nline two\n");
    const second = writer(root, "writer-b", "shared.txt", "writer b\nline two\n");
    const firstMerge = mergeWorktree({
      projectPath: root,
      worktreePath: first,
      branch: "writer-a",
      baseSha: base,
      targetBranch: "main"
    });
    expect(firstMerge.status).toBe("merged");

    const conflict = mergeWorktree({
      projectPath: root,
      worktreePath: second,
      branch: "writer-b",
      baseSha: base,
      targetBranch: "main"
    });
    expect(conflict.status).toBe("conflict");
    expect(conflict.conflictedFiles).toEqual(["shared.txt"]);
    expect(git(root, ["rev-parse", "HEAD"])).toBe(firstMerge.mergeCommit);
    expect(git(root, ["status", "--porcelain"]).length).toBe(0);
  });

  it("refuses to merge when acceptance fails, and can roll back a good merge", () => {
    const { root, base } = repo();
    const failing = writer(root, "writer-a", "a.txt", "alpha\n");
    const failed = mergeWorktree({
      projectPath: root,
      worktreePath: failing,
      branch: "writer-a",
      baseSha: base,
      targetBranch: "main",
      acceptance: [`"${process.execPath}" -e "process.exit(1)"`]
    });
    expect(failed.status).toBe("acceptance_failed");
    expect(git(root, ["rev-parse", "HEAD"])).toBe(base);
    expect(git(root, ["status", "--porcelain"]).length).toBe(0);

    const good = mergeWorktree({
      projectPath: root,
      worktreePath: failing,
      branch: "writer-a",
      baseSha: base,
      targetBranch: "main"
    });
    expect(good.status).toBe("merged");
    const rolled = rollbackMerge(root, good);
    expect(rolled.rolledBack).toBe(true);
    expect(git(root, ["rev-parse", "HEAD"])).toBe(base);
  });

  it("reports the diff of a branch without changing the target", () => {
    const { root, base } = repo();
    const writerPath = writer(root, "writer-a", "a.txt", "alpha\n");
    const diff = worktreeDiff(writerPath, base);
    expect(diff.files.map((file) => file.path)).toEqual(["a.txt"]);
    expect(git(root, ["rev-parse", "HEAD"])).toBe(base);
  });

  it("merges two of three parallel writers and reports the conflict without losing its branch", () => {
    const { root, base } = repo();
    const a = writer(root, "writer-a", "shared.txt", "writer a\nline two\n");
    const b = writer(root, "writer-b", "b.txt", "beta\n");
    const c = writer(root, "writer-c", "shared.txt", "writer c\nline two\n");
    const receipts = [a, b, c].map((worktreePath, index) => mergeWorktree({
      projectPath: root,
      worktreePath,
      branch: `writer-${["a", "b", "c"][index]}`,
      baseSha: base,
      targetBranch: "main"
    }));
    const report = {
      attempted: receipts.length,
      merged: receipts.filter((receipt) => receipt.status === "merged").length,
      conflicts: receipts.filter((receipt) => receipt.status === "conflict").length,
      lostChanges: receipts.filter((receipt) => receipt.status !== "merged" && receipt.files.length > 0).length
    };
    expect(report).toEqual({ attempted: 3, merged: 2, conflicts: 1, lostChanges: 1 });
    expect(git(root, ["show", "HEAD:shared.txt"])).toBe("writer a\nline two");
    expect(git(root, ["show", "HEAD:b.txt"] )).toBe("beta");
    // The conflicted writer branch still holds its change, so nothing is silently lost.
    expect(git(root, ["show", "writer-c:shared.txt"]).split("\n")[0]).toBe("writer c");
    expect(git(root, ["status", "--porcelain"]).length).toBe(0);
  });
});
