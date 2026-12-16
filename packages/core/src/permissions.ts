import type { ApprovalMode, PermissionProfile, TaskPermissions } from "./types.ts";

export interface ResolveTaskPermissionsInput {
  requested?: TaskPermissions | undefined;
  defaultRoot: string | null;
  networkHosts: string[];
}

/** 档位里真正放行整盘文件系统的那两档；其余档位靠 readRoots/writeRoots 收口。 */
const FULL_ACCESS_PROFILES: ReadonlySet<PermissionProfile> = new Set<PermissionProfile>(["trusted", "danger"]);

/** 没有显式档位时，用会话的审批模式推导：允许「完全」就意味着整盘可写。 */
export function profileForApprovalMode(mode: ApprovalMode | undefined): PermissionProfile {
  if (mode === "workspace" || mode === "necessary") return "workspace";
  return "danger";
}

export function isFullAccessProfile(profile: PermissionProfile): boolean {
  return FULL_ACCESS_PROFILES.has(profile);
}

/** 没有显式审批模式时各档位的默认值：只读不打扰，工作区只在越界时问，完全不再问。 */
export function defaultApprovalForProfile(profile: PermissionProfile): ApprovalMode {
  if (profile === "workspace") return "workspace";
  if (profile === "danger") return "full";
  return "necessary";
}

/**
 * 权限档位解析。四档落在三种实际能力上：
 *
 * - `read-only`：只能读 readRoots，writeRoots 为空，网络关闭；
 * - `workspace`：读写都收在 workspace（或调用方显式给的 roots）内，网络按 allowlist；
 * - `trusted` / `danger`：整盘可写（`fullAccess`），网络分别按 allowlist / open。
 *
 * 未指定档位时保持历史行为（danger），显式请求的档位、roots、网络与审批模式都生效。
 * 调用方传来的 `fullAccess` 不再被忽略：它只能在同一档位内把「整盘可写」打开。
 * 工具侧仍有第二道闸门（command-policy / action-policy），本函数只决定能力边界。
 */
export function resolveTaskPermissions(input: ResolveTaskPermissionsInput): TaskPermissions {
  const requested = input.requested;
  const profile: PermissionProfile = requested?.profile ?? profileForApprovalMode(requested?.approvalMode);
  const defaultRoots = input.defaultRoot ? [input.defaultRoot] : [];
  const readRoots = unique(requested?.readRoots?.length ? requested.readRoots : defaultRoots);
  const requestedWriteRoots = unique(requested?.writeRoots?.length ? requested.writeRoots : defaultRoots);
  const fullAccess = requested?.fullAccess === true ? true : isFullAccessProfile(profile);
  const networkHosts = [...input.networkHosts];
  return {
    readRoots,
    writeRoots: profile === "read-only" ? [] : requestedWriteRoots,
    networkHosts,
    networkMode: requested?.networkMode ?? defaultNetworkMode(profile, networkHosts.length > 0),
    tools: [...(requested?.tools ?? [])],
    profile,
    approvalMode: requested?.approvalMode ?? defaultApprovalForProfile(profile),
    fullAccess
  };
}

function defaultNetworkMode(profile: PermissionProfile, hasHosts: boolean): TaskPermissions["networkMode"] {
  if (profile === "danger") return "open";
  if (profile === "read-only") return "deny";
  return hasHosts ? "allowlist" : "deny";
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}
