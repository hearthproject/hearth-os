import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SandboxUnavailableError, SandboxUnsupportedPolicyError, resolveSandboxPolicy } from "@hearth/agent-runtime";
import { DockerSandboxProvider, type DockerCommandResult } from "./docker-sandbox.ts";

const roots: string[] = [];

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "hearth-docker-test-"));
  roots.push(root);
  return root;
}

function policy(root: string, options: { mode?: "read-only" | "workspace-write"; networkMode?: "deny" | "allowlist" } = {}) {
  const selection = resolveSandboxPolicy({
    permissions: {
      readRoots: [root],
      writeRoots: [root],
      networkHosts: options.networkMode === "allowlist" ? ["example.com"] : [],
      networkMode: options.networkMode ?? "deny",
      sandboxMode: options.mode ?? "workspace-write"
    },
    workspaceRoot: root,
    outDir: join(root, "out"),
    sessionId: "test-session"
  });
  if (!selection.policy) throw new Error("expected a confined policy");
  return selection.policy;
}

function runner(result: DockerCommandResult = { stdout: "ok", stderr: "", exitCode: 0 }) {
  const calls: string[][] = [];
  return {
    calls,
    run: async (argv: readonly string[]) => {
      calls.push([...argv]);
      return result;
    }
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("DockerSandboxProvider", () => {
  it("creates the bind-mount sources on a clean host", async () => {
    const root = workspace();
    const selected = policy(root, { mode: "workspace-write" });
    rmSync(selected.tempRoot, { recursive: true, force: true });
    expect(existsSync(selected.tempRoot)).toBe(false);
    const provider = new DockerSandboxProvider({ runner: runner().run, probe: false });
    await provider.confine({ argv: ["sh", "-lc", "true"], cwd: root, policy: selected });
    expect(existsSync(selected.tempRoot)).toBe(true);
    expect(existsSync(join(root, ".hearth", "sandbox", "cache"))).toBe(true);
  });

  it("builds an ephemeral, capability-free container argv", async () => {
    const root = workspace();
    const recorder = runner();
    const provider = new DockerSandboxProvider({ runner: recorder.run, probe: false });
    const confined = await provider.confine({ argv: ["sh", "-lc", "echo hi"], cwd: root, policy: policy(root, { mode: "read-only" }) });

    expect(confined.argv).toContain("run");
    expect(confined.argv).toContain("--rm");
    expect(confined.argv).toContain("--init");
    expect(confined.argv).toContain("--cap-drop");
    expect(confined.argv).toContain("ALL");
    expect(confined.argv).toContain("no-new-privileges");
    expect(confined.argv).toContain("--read-only");
    expect(confined.argv).toContain("--network");
    expect(confined.argv).toContain("none");
    expect(confined.argv.some((arg) => arg.includes("dst=/workspace"))).toBe(true);
    expect(confined.argv.slice(-3)).toEqual(["sh", "-lc", "echo hi"]);
    expect(confined.cwd).toBe(root);
    expect(confined.backend).toBe("docker");
    expect(confined.enforcement).toBe("full");
  });

  it("runs as the host user on POSIX so the bind-mounted workspace stays writable", async () => {
    if (typeof process.getuid !== "function" || typeof process.getgid !== "function") return;
    const root = workspace();
    const provider = new DockerSandboxProvider({ runner: runner().run, probe: false });
    const confined = await provider.confine({ argv: ["pwd"], cwd: root, policy: policy(root) });
    const index = confined.argv.indexOf("--user");
    expect(index).toBeGreaterThan(0);
    expect(confined.argv[index + 1]).toBe(`${process.getuid()}:${process.getgid()}`);
  });

  it("passes the host PATH so the docker CLI itself can spawn", async () => {
    const root = workspace();
    const provider = new DockerSandboxProvider({ runner: runner().run, probe: false });
    const confined = await provider.confine({ argv: ["pwd"], cwd: root, policy: policy(root) });
    expect(confined.env.PATH ?? confined.env.Path).toBeTruthy();
  });

  it("does not leak host paths into the container environment", async () => {
    const root = workspace();
    const provider = new DockerSandboxProvider({ runner: runner().run, probe: false });
    const base = policy(root);
    const confined = await provider.confine({
      argv: ["sh", "-c", "echo $PATH"],
      cwd: root,
      policy: { ...base, env: { ...base.env, PATH: "C:\\Windows\\System32", SystemRoot: "C:\\Windows", LANG: "C.UTF-8" } }
    });
    expect(confined.argv).toContain("PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
    expect(confined.argv).toContain("LANG=C.UTF-8");
    expect(confined.argv.join("\n")).not.toContain("C:\\Windows");
  });

  it("fails closed for an allowlist without an egress proxy", async () => {
    const root = workspace();
    const provider = new DockerSandboxProvider({ runner: runner().run, probe: false });
    await expect(
      provider.confine({ argv: ["curl", "https://example.com"], cwd: root, policy: policy(root, { networkMode: "allowlist" }) })
    ).rejects.toBeInstanceOf(SandboxUnsupportedPolicyError);
  });

  it("uses bridge networking and the injected proxy for an allowlist", async () => {
    const root = workspace();
    const provider = new DockerSandboxProvider({ runner: runner().run, probe: false });
    const confined = await provider.confine({
      argv: ["curl", "https://example.com"],
      cwd: root,
      policy: { ...policy(root, { networkMode: "allowlist" }), env: { HTTPS_PROXY: "http://127.0.0.1:9000" } }
    });
    expect(confined.argv).toContain("bridge");
    expect(confined.argv).toContain("HTTPS_PROXY=http://127.0.0.1:9000");
  });

  it("rejects a cwd outside the workspace", async () => {
    const root = workspace();
    const elsewhere = workspace();
    const provider = new DockerSandboxProvider({ runner: runner().run, probe: false });
    await expect(
      provider.confine({ argv: ["pwd"], cwd: elsewhere, policy: policy(root) })
    ).rejects.toBeInstanceOf(SandboxUnsupportedPolicyError);
  });

  it("turns a missing docker daemon into a hard failure", async () => {
    const root = workspace();
    const provider = new DockerSandboxProvider({
      runner: runner({ stdout: "", stderr: "Cannot connect to the Docker daemon", exitCode: 1 }).run
    });
    await expect(provider.probe()).rejects.toBeInstanceOf(SandboxUnavailableError);
  });

  it("does not pull a missing image", async () => {
    const root = workspace();
    const recorder = runner();
    const provider = new DockerSandboxProvider({ runner: recorder.run });
    recorder.calls.splice(0);
    const result = runner({ stdout: "", stderr: "No such image", exitCode: 1 });
    const failed = new DockerSandboxProvider({ runner: result.run });
    await expect(failed.probe()).rejects.toBeInstanceOf(SandboxUnavailableError);
    expect(result.calls.every((argv) => !argv.includes("pull"))).toBe(true);
    expect(provider).toBeTruthy();
  });
});
