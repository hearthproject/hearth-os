import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest } from "@hearth/plugin-api";
import { PluginHost } from "./plugin-host.ts";
import {
  createPackageSnapshot,
  prunePackageSnapshots,
  readPackageSnapshot,
  restorePackageSnapshot
} from "./plugin-package-snapshot.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "hearth-package-snapshot-"));
  roots.push(root);
  return root;
}

function packageFixture(directory: string, id: string, version: string, marker: string, lock?: string): string {
  mkdirSync(directory, { recursive: true });
  const manifest = createEmptyManifest(id, id);
  manifest.version = version;
  manifest.platform.nodeRange = ">=22.23.2";
  writeFileSync(join(directory, "package.json"), `${JSON.stringify({
    name: id.replaceAll(".", "-"),
    version,
    type: "module"
  }, null, 2)}\n`, "utf8");
  writeFileSync(join(directory, "hearth.plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(join(directory, "index.js"), `export function activate() {}\n// ${marker}\n`, "utf8");
  if (lock) writeFileSync(join(directory, "package-lock.json"), lock, "utf8");
  return directory;
}

describe("package snapshots", () => {
  it("captures and restores the installed tree with lockfiles", () => {
    const root = tempRoot();
    const installedRoot = join(root, "installed");
    mkdirSync(join(installedRoot, "pkg@1.0.0"), { recursive: true });
    writeFileSync(join(installedRoot, "pkg@1.0.0", "index.js"), "v1\n", "utf8");
    writeFileSync(join(installedRoot, "pkg@1.0.0", "package-lock.json"), '{"lockfileVersion":3}\n', "utf8");

    const snapshot = createPackageSnapshot({ root, installedRoot, now: () => new Date("2026-12-16T00:00:00.000Z") });
    expect(snapshot.entries).toBe(2);
    expect(snapshot.lockfiles).toHaveLength(1);

    rmSync(join(installedRoot, "pkg@1.0.0"), { recursive: true, force: true });
    mkdirSync(join(installedRoot, "pkg@1.0.1"), { recursive: true });
    writeFileSync(join(installedRoot, "pkg@1.0.1", "index.js"), "v2\n", "utf8");

    const restored = restorePackageSnapshot({ root, installedRoot, snapshot });
    expect(restored.restoredLockfile).toBe(true);
    expect(readFileSync(join(installedRoot, "pkg@1.0.0", "index.js"), "utf8")).toBe("v1\n");
    expect(existsSync(join(installedRoot, "pkg@1.0.1"))).toBe(false);
    expect(readFileSync(join(installedRoot, "pkg@1.0.0", "package-lock.json"), "utf8")).toContain("lockfileVersion");
    expect(readPackageSnapshot(root, snapshot.path)?.id).toBe(snapshot.id);
  });

  it("prunes old snapshots", () => {
    const root = tempRoot();
    const installedRoot = join(root, "installed");
    mkdirSync(installedRoot, { recursive: true });
    for (let index = 0; index < 3; index += 1) {
      createPackageSnapshot({ root, installedRoot, now: () => new Date(`2026-12-16T00:00:0${index}.000Z`) });
    }
    prunePackageSnapshots(root, 1);
    expect(readdirSync(join(root, "snapshots"))).toHaveLength(1);
  });
});

describe("rollback restores package files and lockfiles", () => {
  it("restores the previous installed package after a committed upgrade", async () => {
    const root = tempRoot();
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const host = new PluginHost({ store, dataDir: root, hearthVersion: "0.9.1" });
    try {
      await host.initialize();
      const first = await host.install({
        kind: "local",
        locator: packageFixture(join(root, "fixtures", "v1"), "test.rollback-pkg", "1.0.0", "v1", '{"lockfileVersion":3,"v":1}\n'),
        clientRequestId: "rollback-install-v1",
        expectedGenerationId: host.generationId ?? "",
        actor: { kind: "user", id: "test" }
      });
      expect(first.operation.application).toBe("applied");
      const installedRoot = join(root, "plugins", "installed");
      const v1Dir = join(installedRoot, "test.rollback-pkg@1.0.0");
      expect(readFileSync(join(v1Dir, "index.js"), "utf8")).toContain("v1");

      const second = await host.install({
        kind: "local",
        locator: packageFixture(join(root, "fixtures", "v2"), "test.rollback-pkg", "1.0.1", "v2", '{"lockfileVersion":3,"v":2}\n'),
        clientRequestId: "rollback-install-v2",
        expectedGenerationId: host.generationId ?? "",
        actor: { kind: "user", id: "test" }
      });
      expect(second.operation.application).toBe("applied");
      const v2Dir = join(installedRoot, "test.rollback-pkg@1.0.1");
      expect(readFileSync(join(v2Dir, "index.js"), "utf8")).toContain("v2");
      expect(second.operation.packageResult?.packageSnapshot).toBeTruthy();

      const rolledBack = await host.rollback(second.operation.operationId, "rollback-request-1");
      expect(rolledBack.operation.application).toBe("applied");
      expect(rolledBack.operation.rollback?.restoredLockfile).toBe(true);
      expect(existsSync(v2Dir)).toBe(false);
      expect(readFileSync(join(v1Dir, "index.js"), "utf8")).toContain("v1");
      expect(readFileSync(join(v1Dir, "package-lock.json"), "utf8")).toContain('"v":1');
    } finally {
      await host.close();
      store.close();
    }
  }, 30_000);
});
