import { describe, expect, it } from "vitest";
import {
  PERMISSION_PROFILE_DEFAULTS,
  approvalModeForProfile,
  networkModeForProfile,
  permissionProfileForTask,
  resolveTaskPermissions,
  sandboxModeForProfile
} from "./permissions.ts";

const base = { defaultRoot: "/tmp/task", networkHosts: [] };

describe("permission profiles", () => {
  it("defaults new tasks to workspace, not full access", () => {
    const result = resolveTaskPermissions(base);
    expect(result.profile).toBe("workspace");
    expect(result.sandboxMode).toBe("workspace-write");
    expect(result.approvalMode).toBe("workspace");
    expect(result.networkMode).toBe("deny");
    expect(result.fullAccess).toBe(false);
  });

  it("treats a legacy task without a profile as workspace", () => {
    expect(permissionProfileForTask({ tools: [], readRoots: [], writeRoots: [], networkHosts: [] })).toBe("workspace");
    expect(permissionProfileForTask(undefined)).toBe("workspace");
  });

  it("only an explicit danger profile grants full access", () => {
    expect(PERMISSION_PROFILE_DEFAULTS.danger.fullAccess).toBe(true);
    expect(resolveTaskPermissions({ ...base, requested: { tools: [], readRoots: [], writeRoots: [], networkHosts: [], profile: "danger" } }).fullAccess).toBe(true);
    expect(resolveTaskPermissions({ ...base, requested: { tools: [], readRoots: [], writeRoots: [], networkHosts: [], profile: "workspace" } }).fullAccess).toBe(false);
  });

  it("never lets a safe profile request a danger sandbox or full approvals", () => {
    const result = resolveTaskPermissions({
      ...base,
      requested: {
        tools: [],
        readRoots: [],
        writeRoots: [],
        networkHosts: [],
        profile: "read-only",
        sandboxMode: "danger-full-access",
        approvalMode: "full"
      }
    });
    expect(result.sandboxMode).toBe("read-only");
    expect(result.approvalMode).toBe("necessary");
    expect(result.fullAccess).toBe(false);
  });

  it("does not widen a workspace profile to open network", () => {
    const result = resolveTaskPermissions({
      ...base,
      requested: { tools: [], readRoots: [], writeRoots: [], networkHosts: [], profile: "workspace", networkMode: "open" }
    });
    expect(result.networkMode).toBe("deny");
  });

  it("uses allowlist when hosts are supplied and the profile allows network", () => {
    const result = resolveTaskPermissions({
      ...base,
      networkHosts: ["example.com"],
      requested: { tools: [], readRoots: [], writeRoots: [], networkHosts: ["example.com"], profile: "trusted" }
    });
    expect(result.networkMode).toBe("allowlist");
    expect(result.networkHosts).toEqual(["example.com"]);
  });

  it("exposes profile defaults through the lookup helpers", () => {
    expect(approvalModeForProfile("trusted")).toBe("workspace");
    expect(sandboxModeForProfile("trusted")).toBe("workspace-write");
    expect(networkModeForProfile("trusted")).toBe("allowlist");
    expect(sandboxModeForProfile("read-only")).toBe("read-only");
  });
});
