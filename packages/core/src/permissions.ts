import type { ApprovalMode, PermissionProfile, SandboxMode, TaskNetworkMode, TaskPermissions } from "./types.ts";

export interface PermissionProfileDefaults {
  sandboxMode: SandboxMode;
  approvalMode: ApprovalMode;
  networkMode: TaskNetworkMode;
  fullAccess: boolean;
  description: string;
}

export const PERMISSION_PROFILE_DEFAULTS: Record<PermissionProfile, PermissionProfileDefaults> = {
  "read-only": {
    sandboxMode: "read-only",
    approvalMode: "necessary",
    networkMode: "deny",
    fullAccess: false,
    description: "只读工作区，任何写入/命令/网络都需要审批"
  },
  workspace: {
    sandboxMode: "workspace-write",
    approvalMode: "workspace",
    networkMode: "deny",
    fullAccess: false,
    description: "可读写工作区，外部副作用与网络需要审批"
  },
  trusted: {
    sandboxMode: "workspace-write",
    approvalMode: "workspace",
    networkMode: "allowlist",
    fullAccess: false,
    description: "可读写工作区，网络仅限显式 host allowlist"
  },
  danger: {
    sandboxMode: "danger-full-access",
    approvalMode: "full",
    networkMode: "open",
    fullAccess: true,
    description: "完全权限，必须由用户显式审批并留审计"
  }
};

export interface ResolveTaskPermissionsInput {
  requested?: TaskPermissions | undefined;
  defaultRoot: string | null;
  networkHosts: string[];
}

/**
 * Resolve the effective task permission profile. The default is always
 * `workspace`; a missing profile on a legacy task never means full access.
 */
export function resolveTaskPermissions(input: ResolveTaskPermissionsInput): TaskPermissions {
  const requested = input.requested;
  const inferredProfile: PermissionProfile = requested?.profile
    ?? (requested?.fullAccess === true ? "danger" : "workspace");
  const defaults = PERMISSION_PROFILE_DEFAULTS[inferredProfile];
  const requestedHosts = requested?.networkHosts ?? input.networkHosts;
  const explicitMode = requested?.networkMode;
  const networkMode = inferredProfile === "danger"
    ? "open"
    : explicitMode && explicitMode !== "open"
      ? explicitMode
      : requestedHosts.length > 0 && inferredProfile !== "read-only"
        ? "allowlist"
        : defaults.networkMode;
  const rootsDefault = input.defaultRoot ? [input.defaultRoot] : [];
  const requestedSandbox = requested?.sandboxMode;
  const sandboxMode = inferredProfile === "danger"
    ? "danger-full-access"
    : requestedSandbox && requestedSandbox !== "danger-full-access"
      ? requestedSandbox
      : defaults.sandboxMode;
  const requestedApproval = requested?.approvalMode;
  return {
    readRoots: requested?.readRoots?.length ? [...requested.readRoots] : rootsDefault,
    writeRoots: requested?.writeRoots?.length ? [...requested.writeRoots] : rootsDefault,
    networkHosts: [...requestedHosts],
    networkMode,
    tools: [...(requested?.tools ?? [])],
    profile: inferredProfile,
    sandboxMode,
    approvalMode: inferredProfile === "danger" ? "full" : requestedApproval && requestedApproval !== "full" ? requestedApproval : defaults.approvalMode,
    fullAccess: inferredProfile === "danger"
  };
}

/** Stored legacy tasks without a profile are workspace tasks, not full-access tasks. */
export function permissionProfileForTask(permissions: TaskPermissions | undefined): PermissionProfile {
  return permissions?.profile ?? "workspace";
}

export function approvalModeForProfile(profile: PermissionProfile): ApprovalMode {
  return PERMISSION_PROFILE_DEFAULTS[profile].approvalMode;
}

export function sandboxModeForProfile(profile: PermissionProfile): SandboxMode {
  return PERMISSION_PROFILE_DEFAULTS[profile].sandboxMode;
}

export function networkModeForProfile(profile: PermissionProfile): TaskNetworkMode {
  return PERMISSION_PROFILE_DEFAULTS[profile].networkMode;
}
