import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEmptyManifest } from "@hearth/plugin-api";
import { PluginPackageError, PluginPackageInstaller, runProcess, treeSha256 } from "./plugin-installer.ts";

const roots: string[] = [];

function root(): string {
  const value = mkdtempSync(join(tmpdir(), "hearth-installer-"));
  roots.push(value);
  return value;
}

function fixture(directory: string, version = "1.0.0"): string {
  mkdirSync(directory, { recursive: true });
  const manifest = createEmptyManifest("sample.plugin", "Sample Plugin");
  manifest.version = version;
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify({ name: "sample-plugin", version, type: "module" }, null, 2)}\n`
  );
  writeFileSync(join(directory, "hearth.plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(directory, "index.js"), `export function activate() {}\n`);
  return directory;
}

function writeDirectories(paths: string[]): void {
  for (const path of paths) mkdirSync(path, { recursive: true });
}

afterEach(() => {
  for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("PluginPackageInstaller recovery", () => {
  it("records a candidate hash, commits atomically and links a reserved operation id", async () => {
    const base = root();
    const source = fixture(join(base, "source"));
    const installer = new PluginPackageInstaller(join(base, "plugins"), () => new Date("2026-12-11T00:00:00.000Z"));
    const installed = await installer.install({ kind: "local", locator: source, reservedOperationId: "pop_install" });
    expect(installed.installOperationId).toBe("pop_install");
    const markerPath = join(base, "plugins", "install-pending.json");
    const marker = JSON.parse(readFileSync(markerPath, "utf8")) as Record<string, unknown>;
    expect(marker).toMatchObject({ operationId: "pop_install", state: "candidate-ready" });
    expect((marker.candidate as Record<string, unknown>).sha256).toBe(treeSha256(installed.installedPath));
    await installer.commit(installed.installOperationId);
    expect(existsSync(markerPath)).toBe(false);
    expect(existsSync(installed.installedPath)).toBe(true);
  });

  it("rejects commit when the candidate tree or manifest changed", async () => {
    const base = root();
    const source = fixture(join(base, "source"));
    const installer = new PluginPackageInstaller(join(base, "plugins"));
    const installed = await installer.install({ kind: "local", locator: source });
    writeFileSync(join(installed.installedPath, "index.js"), "tampered\n");
    await expect(installer.commit(installed.installOperationId)).rejects.toMatchObject({
      code: "PACKAGE_RECOVERY_VERIFICATION_FAILED"
    });
    expect(existsSync(join(base, "plugins", "install-pending.json"))).toBe(true);
  });

  it("restores the previous package directory and reports a verified candidate as unknown", async () => {
    const base = root();
    const pluginRoot = join(base, "plugins");
    const installer = new PluginPackageInstaller(pluginRoot);
    const target = join(pluginRoot, "installed", "sample.plugin@1.0.0");
    const backup = join(pluginRoot, "installed", ".backup-pop_crash");
    const staging = join(pluginRoot, "staging", "pop_crash");
    fixture(target);
    const candidate = JSON.parse(readFileSync(join(target, "hearth.plugin.json"), "utf8")) as Record<string, unknown>;
    const sha256 = treeSha256(target);
    mkdirSync(backup, { recursive: true });
    writeFileSync(join(backup, "old.txt"), "old package\n");
    writeDirectories([staging]);
    writeFileSync(
      join(pluginRoot, "install-pending.json"),
      JSON.stringify({
        schemaVersion: 1,
        state: "candidate-ready",
        operationId: "pop_crash",
        target,
        staging,
        backup,
        candidate: { sha256, manifestId: candidate.id, manifestVersion: candidate.version },
        startedAt: "2026-12-11T00:00:00.000Z"
      })
    );

    const recovery = await installer.recoverInterrupted();
    expect(recovery).toMatchObject({
      recovered: true,
      operationId: "pop_crash",
      action: "rolled-back",
      markerValid: true,
      candidateVerified: true
    });
    expect(readFileSync(join(target, "old.txt"), "utf8")).toBe("old package\n");
    expect(existsSync(backup)).toBe(false);
    expect(existsSync(staging)).toBe(false);
    expect(existsSync(join(pluginRoot, "install-pending.json"))).toBe(false);
  });

  it("removes a half-installed target when no previous package existed", async () => {
    const base = root();
    const pluginRoot = join(base, "plugins");
    const installer = new PluginPackageInstaller(pluginRoot);
    const target = join(pluginRoot, "installed", "sample.plugin@1.0.0");
    fixture(target);
    writeFileSync(
      join(pluginRoot, "install-pending.json"),
      JSON.stringify({
        schemaVersion: 1,
        state: "prepared",
        operationId: "pop_new",
        target,
        staging: join(pluginRoot, "staging", "pop_new"),
        backup: null,
        candidate: null,
        startedAt: "2026-12-11T00:00:00.000Z"
      })
    );
    const recovery = await installer.recoverInterrupted();
    expect(recovery).toMatchObject({ recovered: true, action: "removed-candidate", operationId: "pop_new" });
    expect(existsSync(target)).toBe(false);
  });

  it("quarantines a corrupt marker and preserves a diagnostic action", async () => {
    const base = root();
    const pluginRoot = join(base, "plugins");
    const installer = new PluginPackageInstaller(pluginRoot, () => new Date("2026-12-11T01:02:03.000Z"));
    writeFileSync(join(pluginRoot, "install-pending.json"), "{not-json");
    const recovery = await installer.recoverInterrupted();
    expect(recovery).toMatchObject({
      recovered: false,
      operationId: null,
      action: "invalid-marker",
      markerValid: false
    });
    expect(readdirSync(pluginRoot).some((entry) => entry.startsWith("install-pending.json.corrupt-"))).toBe(true);
  });

  it("does not recover while another live process holds the package lock", async () => {
    const base = root();
    const pluginRoot = join(base, "plugins");
    const installer = new PluginPackageInstaller(pluginRoot);
    writeFileSync(join(pluginRoot, "install-pending.json"), "{}");
    writeFileSync(join(pluginRoot, "install.lock"), JSON.stringify({ pid: process.pid }));
    await expect(installer.recoverInterrupted()).rejects.toBeInstanceOf(PluginPackageError);
  });
});
describe("PluginPackageInstaller process cancellation", () => {
  it.skipIf(process.platform !== "win32")(
    "terminates the command's descendant process tree",
    async () => {
      const base = root();
      const childScript = join(base, "child.mjs");
      const grandchildScript = join(base, "grandchild.mjs");
      const pidPath = join(base, "grandchild.pid");
      writeFileSync(
        childScript,
        [
          'import { spawn } from "node:child_process";',
          'import { writeFileSync } from "node:fs";',
          'import { dirname, join } from "node:path";',
          'import { fileURLToPath } from "node:url";',
          "const directory = dirname(fileURLToPath(import.meta.url));",
          'const grandchild = spawn(process.execPath, [join(directory, "grandchild.mjs")], { detached: false, stdio: "ignore", windowsHide: true });',
          'writeFileSync(join(directory, "grandchild.pid"), String(grandchild.pid ?? ""));',
          "setInterval(() => {}, 1_000);",
          ""
        ].join("\n")
      );
      writeFileSync(grandchildScript, "setInterval(() => {}, 1_000);\n");
      const controller = new AbortController();
      const command = runProcess(process.execPath, [childScript], controller.signal);
      await waitFor(() => existsSync(pidPath), 5_000);
      const grandchildPid = Number(readFileSync(pidPath, "utf8"));
      expect(grandchildPid).toBeGreaterThan(0);
      expect(processIsAlive(grandchildPid)).toBe(true);
      controller.abort();
      await expect(command).rejects.toMatchObject({ code: "OPERATION_CANCELLED" });
      await waitFor(() => !processIsAlive(grandchildPid), 5_000);
      expect(processIsAlive(grandchildPid)).toBe(false);
    },
    15_000
  );
});

describe("PluginPackageInstaller failure matrix", () => {
  function emptyPackage(directory: string): string {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "package.json"), `${JSON.stringify({ name: "broken", version: "1.0.0" }, null, 2)}\n`);
    return directory;
  }

  function assertClean(pluginRoot: string): void {
    expect(existsSync(join(pluginRoot, "install-pending.json"))).toBe(false);
    expect(readdirSync(join(pluginRoot, "staging"))).toHaveLength(0);
  }

  it("rejects a package without a manifest file", async () => {
    const base = root();
    const installer = new PluginPackageInstaller(join(base, "plugins"));
    await expect(installer.install({ kind: "local", locator: emptyPackage(join(base, "source")) }))
      .rejects.toMatchObject({ code: "PLUGIN_MANIFEST_NOT_FOUND" });
    assertClean(join(base, "plugins"));
  });

  it("rejects an invalid manifest and reports the validation errors", async () => {
    const base = root();
    const source = emptyPackage(join(base, "source"));
    const manifest = createEmptyManifest("sample.plugin", "Sample");
    manifest.id = "Invalid ID";
    writeFileSync(join(source, "hearth.plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const installer = new PluginPackageInstaller(join(base, "plugins"));
    await expect(installer.install({ kind: "local", locator: source })).rejects.toMatchObject({
      code: "INVALID_PLUGIN_MANIFEST"
    });
    assertClean(join(base, "plugins"));
  });

  it("requires explicit approval before running declared build scripts", async () => {
    const base = root();
    const source = fixture(join(base, "source"));
    const manifest = JSON.parse(readFileSync(join(source, "hearth.plugin.json"), "utf8")) as Record<string, unknown>;
    manifest.build = { scripts: ["build"], output: null, requiresBuild: true };
    manifest.permissions = {
      ...(manifest.permissions as Record<string, unknown>),
      buildScripts: ["build"]
    };
    writeFileSync(join(source, "hearth.plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(join(source, "package.json"), `${JSON.stringify({
      name: "sample-plugin",
      version: "1.0.0",
      type: "module",
      scripts: { build: `${JSON.stringify(process.execPath)} -e "process.exit(0)"` }
    }, null, 2)}\n`);
    const installer = new PluginPackageInstaller(join(base, "plugins"));
    await expect(installer.install({ kind: "local", locator: source })).rejects.toMatchObject({
      code: "BUILD_NOT_APPROVED",
      details: { pendingBuilds: ["sample.plugin@1.0.0:build"] }
    });
    assertClean(join(base, "plugins"));
  });

  it("rejects a missing local package source", async () => {
    const base = root();
    const installer = new PluginPackageInstaller(join(base, "plugins"));
    await expect(installer.install({ kind: "local", locator: join(base, "missing") }))
      .rejects.toMatchObject({ code: "PACKAGE_NOT_FOUND" });
    assertClean(join(base, "plugins"));
  });

  it("cleans up when a Git source cannot be cloned", async () => {
    const base = root();
    const installer = new PluginPackageInstaller(join(base, "plugins"));
    await expect(installer.install({
      kind: "git",
      locator: join(base, "missing-repository")
    })).rejects.toMatchObject({ code: "PACKAGE_COMMAND_FAILED" });
    assertClean(join(base, "plugins"));
  }, 30_000);

  it("cleans up when a tarball source is missing", async () => {
    const base = root();
    const installer = new PluginPackageInstaller(join(base, "plugins"));
    await expect(installer.install({
      kind: "tarball",
      locator: join(base, "missing-package.tgz")
    })).rejects.toMatchObject({ code: "PACKAGE_COMMAND_FAILED" });
    assertClean(join(base, "plugins"));
  }, 30_000);
});

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error(`condition was not met within ${timeoutMs}ms`);
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
