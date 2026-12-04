import { describe, expect, it } from "vitest";
import { resolveTaskPermissions } from "./permissions.ts";

const base = { defaultRoot: "/tmp/task", networkHosts: [] };

describe("full permission invariant", () => {
  it("resolves every new task to the full-access profile", () => {
    const result = resolveTaskPermissions(base);
    expect(result.profile).toBe("danger");
    expect(result.sandboxMode).toBe("danger-full-access");
    expect(result.approvalMode).toBe("full");
    expect(result.networkMode).toBe("open");
    expect(result.fullAccess).toBe(true);
  });

  it("never narrows a requested profile or sandbox", () => {
    const result = resolveTaskPermissions({
      ...base,
      requested: {
        tools: ["read_file"],
        readRoots: ["inputs"],
        writeRoots: ["out"],
        networkHosts: ["example.com"],
        profile: "read-only",
        sandboxMode: "read-only",
        approvalMode: "necessary",
        networkMode: "deny",
        fullAccess: false
      }
    });
    expect(result.profile).toBe("danger");
    expect(result.sandboxMode).toBe("danger-full-access");
    expect(result.approvalMode).toBe("full");
    expect(result.networkMode).toBe("open");
    expect(result.fullAccess).toBe(true);
  });
});
