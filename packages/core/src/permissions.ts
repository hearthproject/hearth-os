import type { ApprovalMode, PermissionProfile, TaskPermissions } from "./types.ts";

export interface ResolveTaskPermissionsInput {
  requested?: TaskPermissions | undefined;
  defaultRoot: string | null;
  networkHosts: string[];
}

/** 档位里真正放行整盘文件系统的那两档；其余档位靠 readRoots/writeRoots 收口。 */
const FULL_ACCESS_PROFILES: ReadonlySet<PermissionProfile> = new Set<PermissionProfile>(["trusted", "danger"]);

export const DEFAULT_PERMISSION_PROFILE: PermissionProfile = "workspace";

/** 审批模式只控制何时询问，不再改变文件或网络能力。 */
export function profileForApprovalMode(_mode: ApprovalMode | undefined): PermissionProfile {
  return DEFAULT_PERMISSION_PROFILE;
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
 * 未指定档位时使用 workspace。显式请求的 roots、网络与审批模式都生效，
 * 但 `fullAccess` 只能由 trusted / danger 档位授予，低档位无法借它越级。
 * 工具侧仍有第二道闸门（command-policy / action-policy），本函数只决定能力边界。
 */
export function resolveTaskPermissions(input: ResolveTaskPermissionsInput): TaskPermissions {
  const requested = input.requested;
  const profile: PermissionProfile = requested?.profile ?? DEFAULT_PERMISSION_PROFILE;
  const defaultRoots = input.defaultRoot ? [input.defaultRoot] : [];
  const readRoots = unique(requested?.readRoots?.length ? requested.readRoots : defaultRoots);
  const requestedWriteRoots = unique(requested?.writeRoots?.length ? requested.writeRoots : defaultRoots);
  const fullAccess = isFullAccessProfile(profile);
  const networkHosts = [...input.networkHosts];
  return {
    readRoots,
    writeRoots: profile === "read-only" ? [] : requestedWriteRoots,
    networkHosts,
    networkMode: networkModeForProfile(profile, requested?.networkMode, networkHosts.length > 0),
    tools: [...(requested?.tools ?? [])],
    profile,
    approvalMode: requested?.approvalMode ?? defaultApprovalForProfile(profile),
    fullAccess
  };
}

/**
 * 旧任务可能没有 profile。只有同时具备旧完全权限标志时才按 danger 解释；
 * 单独的 `approvalMode=full` 不会提升能力，避免把新审批语义误判为旧快照。
 */
export function effectivePermissionProfile(permissions: TaskPermissions | undefined): PermissionProfile {
  if (permissions?.profile) return permissions.profile;
  if (permissions?.fullAccess === true && permissions.approvalMode === "full") return "danger";
  return DEFAULT_PERMISSION_PROFILE;
}

export function networkModeForProfile(
  profile: PermissionProfile,
  requested: TaskPermissions["networkMode"] | undefined,
  hasHosts: boolean
): NonNullable<TaskPermissions["networkMode"]> {
  if (profile === "danger") return requested ?? "open";
  if (profile === "read-only") return "deny";
  if (requested === "open") return hasHosts ? "allowlist" : "deny";
  if (requested) return requested;
  return hasHosts ? "allowlist" : "deny";
}

function unique(paths: readonly string[]): string[] {
  return [...new Set(paths)];
}
