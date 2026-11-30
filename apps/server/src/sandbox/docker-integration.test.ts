import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DockerSandboxProvider } from "./docker-sandbox.ts";
import { resolveSandboxPolicy } from "@hearth/agent-runtime";

// Opt-in real-container conformance. CI without Docker stays green.
const enabled = process.env.HEARTH_TEST_DOCKER === "1";
const describeDocker = describe.skipIf(!enabled);

describeDocker("DockerSandboxProvider real container", () => {
  const root = mkdtempSync(join(tmpdir(), "hearth-docker-it-"));
  const workspace = join(root, "workspace");
  const outDir = join(root, "out");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("runs a command with a writable workspace and read-only rootfs", async () => {
    const selection = resolveSandboxPolicy({
      permissions: {
        readRoots: [workspace],
        writeRoots: [workspace, outDir],
        networkHosts: [],
        networkMode: "deny",
        sandboxMode: "workspace-write"
      },
      workspaceRoot: workspace,
      outDir,
      sessionId: "docker-it",
      baseEnv: process.env
    });
    expect(selection.policy).not.toBeNull();
    const provider = new DockerSandboxProvider({ probe: true });
    await provider.probe();
    const confined = await provider.confine({
      argv: [
        "sh",
        "-c",
        "printf 'workspace' > /workspace/probe.txt; (printf 'rootfs' > /etc/hearth-probe 2>/dev/null) || echo read-only"
      ],
      cwd: workspace,
      policy: selection.policy!
    });
    const result = spawnSync(confined.argv[0]!, confined.argv.slice(1), {
      cwd: confined.cwd,
      env: confined.env,
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true
    });
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(workspace, "probe.txt")), `${confined.argv.join(" ")}\n${JSON.stringify(selection.policy)}\n${result.stdout}\n${result.stderr}`).toBe(true);
    expect(readFileSync(join(workspace, "probe.txt"), "utf8")).toBe("workspace");
    expect(result.stdout).toContain("read-only");
  }, 180_000);

  it("denies outbound network by default", async () => {
    const selection = resolveSandboxPolicy({
      permissions: {
        readRoots: [workspace],
        writeRoots: [workspace],
        networkHosts: [],
        networkMode: "deny",
        sandboxMode: "workspace-write"
      },
      workspaceRoot: workspace,
      outDir,
      sessionId: "docker-net",
      baseEnv: process.env
    });
    const provider = new DockerSandboxProvider({ probe: true });
    const confined = await provider.confine({
      argv: [
        "node",
        "-e",
        "fetch('https://example.com', { signal: AbortSignal.timeout(3000) }).then(() => console.log('OPEN')).catch(() => console.log('DENIED'))"
      ],
      cwd: workspace,
      policy: selection.policy!
    });
    const result = spawnSync(confined.argv[0]!, confined.argv.slice(1), {
      cwd: confined.cwd,
      env: confined.env,
      encoding: "utf8",
      timeout: 120_000,
      windowsHide: true
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("DENIED");
  }, 180_000);
});
