import { describe, expect, it } from "vitest";
import type { TaskPermissions } from "./types.ts";
import { effectivePermissionProfile, resolveTaskPermissions } from "./permissions.ts";

const base = { defaultRoot: "/tmp/task", networkHosts: [] };

function request(patch: Partial<TaskPermissions>): TaskPermissions {
  return { readRoots: [], writeRoots: [], networkHosts: [], tools: [], ...patch };
}

describe("权限档位解析", () => {
  it("未指定档位时默认使用工作区权限", () => {
    const result = resolveTaskPermissions(base);
    expect(result.profile).toBe("workspace");
    expect(result.approvalMode).toBe("workspace");
    expect(result.networkMode).toBe("deny");
    expect(result.fullAccess).toBe(false);
    expect(result.readRoots).toEqual(["/tmp/task"]);
    expect(result.writeRoots).toEqual(["/tmp/task"]);
  });

  it("只读档位清空写根目录并关闭网络", () => {
    const result = resolveTaskPermissions({
      ...base,
      requested: request({ readRoots: ["/data/docs"], writeRoots: ["/data/out"], profile: "read-only" })
    });
    expect(result.profile).toBe("read-only");
    expect(result.fullAccess).toBe(false);
    expect(result.writeRoots).toEqual([]);
    expect(result.readRoots).toEqual(["/data/docs"]);
    expect(result.networkMode).toBe("deny");
    expect(result.approvalMode).toBe("necessary");
  });

  it("工作区档位把读写收在给定 roots 内", () => {
    const result = resolveTaskPermissions({
      ...base,
      requested: request({
        readRoots: ["/data/src"],
        writeRoots: ["/data/src", "/data/out"],
        tools: ["read_file", "write_file"],
        profile: "workspace"
      })
    });
    expect(result.profile).toBe("workspace");
    expect(result.fullAccess).toBe(false);
    expect(result.writeRoots).toEqual(["/data/src", "/data/out"]);
    expect(result.networkMode).toBe("deny");
    expect(result.approvalMode).toBe("workspace");
  });

  it("工作区档位在给了网络主机时退成 allowlist", () => {
    const result = resolveTaskPermissions({
      defaultRoot: "/tmp/task",
      networkHosts: ["example.com"],
      requested: request({ profile: "workspace" })
    });
    expect(result.networkMode).toBe("allowlist");
    expect(result.networkHosts).toEqual(["example.com"]);
  });

  it("trusted 档位整盘可写，但网络只走 allowlist", () => {
    const result = resolveTaskPermissions({
      defaultRoot: "/tmp/task",
      networkHosts: ["example.com"],
      requested: request({ profile: "trusted" })
    });
    expect(result.fullAccess).toBe(true);
    expect(result.profile).toBe("trusted");
    expect(result.networkMode).toBe("allowlist");
  });

  it("danger 档位默认开放网络并拥有整盘能力", () => {
    const result = resolveTaskPermissions({
      defaultRoot: "/tmp/task",
      networkHosts: [],
      requested: request({ profile: "danger" })
    });
    expect(result.profile).toBe("danger");
    expect(result.fullAccess).toBe(true);
    expect(result.networkMode).toBe("open");
    expect(result.approvalMode).toBe("full");
  });

  it("审批模式不再提升权限档位", () => {
    const workspace = resolveTaskPermissions({ ...base, requested: request({ approvalMode: "workspace" }) });
    expect(workspace.profile).toBe("workspace");
    expect(workspace.fullAccess).toBe(false);
    expect(workspace.approvalMode).toBe("workspace");

    const guarded = resolveTaskPermissions({ ...base, requested: request({ approvalMode: "necessary" }) });
    expect(guarded.profile).toBe("workspace");
    expect(guarded.approvalMode).toBe("necessary");

    const full = resolveTaskPermissions({ ...base, requested: request({ approvalMode: "full" }) });
    expect(full.profile).toBe("workspace");
    expect(full.fullAccess).toBe(false);
    expect(full.networkMode).toBe("deny");
    expect(full.approvalMode).toBe("full");
  });

  it("低权限档位不能通过 fullAccess 越级", () => {
    for (const profile of ["read-only", "workspace"] as const) {
      const result = resolveTaskPermissions({
        ...base,
        requested: request({ profile, fullAccess: true, networkMode: "open" })
      });
      expect(result.profile).toBe(profile);
      expect(result.fullAccess).toBe(false);
      expect(result.networkMode).toBe("deny");
    }
  });

  it("trusted 与 danger 的能力由档位决定，而不是输入布尔值", () => {
    for (const profile of ["trusted", "danger"] as const) {
      const result = resolveTaskPermissions({
        ...base,
        requested: request({ profile, fullAccess: false, networkMode: "open" })
      });
      expect(result.fullAccess).toBe(true);
      expect(result.networkMode).toBe(profile === "danger" ? "open" : "deny");
    }
  });

  it("只把带旧完全权限标志的无档位快照解释为 danger", () => {
    expect(effectivePermissionProfile(request({ approvalMode: "full" }))).toBe("workspace");
    expect(effectivePermissionProfile(request({ approvalMode: "full", fullAccess: true }))).toBe("danger");
    expect(effectivePermissionProfile(request({ profile: "workspace", approvalMode: "full", fullAccess: true }))).toBe("workspace");
    expect(effectivePermissionProfile(undefined)).toBe("workspace");
  });

  it("子任务的 roots 不再被丢弃", () => {
    const result = resolveTaskPermissions({
      ...base,
      requested: request({ readRoots: ["/parent/a"], writeRoots: ["/parent/b"], profile: "workspace" })
    });
    expect(result.readRoots).toEqual(["/parent/a"]);
    expect(result.writeRoots).toEqual(["/parent/b"]);
  });
});
