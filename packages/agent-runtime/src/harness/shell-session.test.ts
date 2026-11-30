import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { killWindowsProcessTree, runShellSession } from "./shell-session.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hearth-shell-abort-"));
  tempDirs.push(dir);
  return dir;
}

describe("runShellSession abort", () => {
  it("kills the process tree when the runtime signal aborts", async () => {
    const root = tempDir();
    const marker = join(root, "late.txt");
    const controller = new AbortController();
    const command = `node -e "setTimeout(()=>require('fs').writeFileSync(process.argv[1],'late'),4000)" "${marker}"`;
    setTimeout(() => controller.abort(), 300);
    const result = await runShellSession({
      command,
      cwd: root,
      outDir: root,
      timeoutMs: 5_000,
      unsafeNoSandbox: true,
      signal: controller.signal
    });
    expect(result.aborted).toBe(true);
    expect(result.running).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    expect(() => rmSync(marker, { force: false })).toThrow();
  });
});

describe("killWindowsProcessTree portability", () => {
  it.skipIf(process.platform === "win32")("terminates a POSIX child instead of spawning missing Windows binaries", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    killWindowsProcessTree(child.pid!);
    try {
      await Promise.race([
        closed,
        new Promise((_, reject) => setTimeout(() => reject(new Error("child survived SIGKILL fallback")), 3_000))
      ]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  });
});
