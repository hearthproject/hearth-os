import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveSandboxPolicy, type SandboxPolicy } from "@hearth/agent-runtime";
import { DockerSandboxProvider } from "./docker-sandbox.ts";

const roots: string[] = [];

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "hearth-conformance-"));
  roots.push(root);
  return root;
}

function selection(root: string, input: { mode?: "read-only" | "workspace-write" | "danger-full-access"; networkMode?: SandboxPolicy["networkMode"]; hosts?: string[] } = {}) {
  return resolveSandboxPolicy({
    permissions: {
      readRoots: [root],
      writeRoots: [root],
      networkHosts: input.hosts ?? [],
      networkMode: input.networkMode ?? "deny",
      sandboxMode: input.mode ?? "workspace-write"
    },
    workspaceRoot: root,
    outDir: join(root, "out"),
    sessionId: "conformance"
  });
}

function docker() {
  return new DockerSandboxProvider({ probe: false });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sandbox conformance matrix", () => {
  it("1. denies network by default", async () => {
    const root = workspace();
    const policy = selection(root).policy!;
    const confined = await docker().confine({ argv: ["sh", "-lc", "true"], cwd: root, policy });
    expect(policy.networkMode).toBe("deny");
    expect(confined.argv[confined.argv.indexOf("--network") + 1]).toBe("none");
    expect(confined.networkEnforcement).toBe("full");
  });

  it("2. supports a read-only workspace without writable mounts", async () => {
    const root = workspace();
    const policy = selection(root, { mode: "read-only" }).policy!;
    const confined = await docker().confine({ argv: ["sh", "-lc", "true"], cwd: root, policy });
    expect(confined.argv).toContain("--read-only");
    expect(confined.argv.some((arg) => arg.includes("dst=/workspace") && arg.includes("readonly"))).toBe(true);
  });

  it("3. mounts the workspace and temp root explicitly", async () => {
    const root = workspace();
    const policy = selection(root).policy!;
    const confined = await docker().confine({ argv: ["pwd"], cwd: root, policy });
    expect(confined.argv.some((arg) => arg.includes(`src=${root}`) && arg.includes("dst=/workspace"))).toBe(true);
    expect(confined.argv.some((arg) => arg.includes("dst=/hearth/tmp"))).toBe(true);
    expect(confined.cwd).toBe(root);
  });

  it("4. drops every capability and forbids privilege escalation", async () => {
    const root = workspace();
    const policy = selection(root).policy!;
    const confined = await docker().confine({ argv: ["sh", "-lc", "true"], cwd: root, policy });
    expect(confined.argv).toContain("--cap-drop");
    expect(confined.argv).toContain("ALL");
    expect(confined.argv).toContain("no-new-privileges");
    expect(confined.argv).toContain("--pids-limit");
  });

  it("5. rejects a cwd outside the workspace", async () => {
    const root = workspace();
    const outside = workspace();
    const policy = selection(root).policy!;
    await expect(docker().confine({ argv: ["pwd"], cwd: outside, policy })).rejects.toThrow(/cwd/);
  });

  it("6. fails closed when an allowlist has no egress proxy", async () => {
    const root = workspace();
    const policy = selection(root, { networkMode: "allowlist", hosts: ["example.com"] }).policy!;
    await expect(docker().confine({ argv: ["curl", "https://example.com"], cwd: root, policy })).rejects.toThrow(/egress proxy/);
  });

  it("7. enforces an allowlist through the loopback proxy", async () => {
    const root = workspace();
    const policy = selection(root, { networkMode: "allowlist", hosts: ["example.com"] }).policy!;
    const withProxy = { ...policy, env: { ...policy.env, HTTPS_PROXY: "http://127.0.0.1:9000" } };
    const confined = await docker().confine({ argv: ["curl", "https://example.com"], cwd: root, policy: withProxy });
    expect(confined.argv[confined.argv.indexOf("--network") + 1]).toBe("bridge");
    expect(confined.networkEnforcement).toBe("proxy-partial");
    expect(confined.argv).toContain("HTTPS_PROXY=http://127.0.0.1:9000");
  });

  it("8. treats danger as an explicit no-policy mode instead of silently widening", () => {
    const root = workspace();
    const selected = selection(root, { mode: "danger-full-access" });
    expect(selected.policy).toBeNull();
    expect(selected.warnings.join(" ")).toContain("danger-full-access");
  });
});
