import { describe, expect, it } from "vitest";
import {
  PLUGIN_TYPES,
  createEmptyManifest,
  isValidPluginId,
  validatePluginManifestV1,
  type HearthPluginManifestV1
} from "./index.ts";

function manifest(overrides: Partial<HearthPluginManifestV1> = {}): HearthPluginManifestV1 {
  return { ...createEmptyManifest("example.plugin", "Example"), ...overrides };
}

describe("plugin API manifest contracts", () => {
  it("accepts an empty declarative manifest", () => {
    expect(validatePluginManifestV1(manifest())).toEqual({ ok: true, errors: [], warnings: [] });
    expect(isValidPluginId("example.plugin")).toBe(true);
    expect(isValidPluginId("../escape")).toBe(false);
  });

  it("rejects unsafe host and worker declarations", () => {
    const host = validatePluginManifestV1(manifest({ pluginType: "host" }));
    expect(host.ok).toBe(false);
    expect(host.errors).toContain("HOST_PLUGIN_PERMISSION_REQUIRED");

    const worker = validatePluginManifestV1(manifest({ pluginType: "worker" }));
    expect(worker.ok).toBe(false);
    expect(worker.errors).toContain("WORKER_ENTRY_REQUIRED");
  });

  it("only accepts implemented plugin types", () => {
    expect(PLUGIN_TYPES).toEqual(["declarative", "worker", "host"]);
    for (const removed of ["mcp", "ui"]) {
      const result = validatePluginManifestV1(manifest({ pluginType: removed as never }));
      expect(result.ok).toBe(false);
      expect(result.errors).toContain("INVALID_PLUGIN_TYPE");
    }
  });

  it("reports duplicate provision declarations and approval warnings", () => {
    const value = manifest({
      permissions: {
        ...createEmptyManifest("ignored").permissions,
        hostCode: true,
        buildScripts: ["build"],
        networkHosts: ["example.com"]
      },
      services: {
        requires: [],
        optional: [],
        provides: [
          { definitionId: "hearth.tools", version: "1.0.0", priority: 0 },
          { definitionId: "hearth.tools", version: "2.0.0", priority: 0 }
        ]
      }
    });
    const result = validatePluginManifestV1(value);
    expect(result.errors).toContain("DUPLICATE_SERVICE_PROVISION:hearth.tools");
    expect(result.warnings).toEqual(expect.arrayContaining([
      "BUILD_SCRIPT_APPROVAL_REQUIRED",
      "HOST_CODE_APPROVAL_REQUIRED",
      "NETWORK_APPROVAL_REQUIRED"
    ]));
  });
});
