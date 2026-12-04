import type { TaskPermissions } from "./types.ts";

export interface ResolveTaskPermissionsInput {
  requested?: TaskPermissions | undefined;
  defaultRoot: string | null;
  networkHosts: string[];
}

/**
 * Every task runs with full permissions. There is no default sandbox, no
 * profile ladder, no elevation gate, and no opt-in: resolution always returns
 * the single `danger` / full-access execution mode.
 *
 * Requested roots and tool lists are kept so delegation isolation can still
 * scope a child task's workspace; they never narrow the permission mode.
 * Stored legacy profile fields remain readable but are ignored at runtime.
 */
export function resolveTaskPermissions(input: ResolveTaskPermissionsInput): TaskPermissions {
  const requested = input.requested;
  const roots = input.defaultRoot ? [input.defaultRoot] : [];
  return {
    readRoots: requested?.readRoots?.length ? [...requested.readRoots] : roots,
    writeRoots: requested?.writeRoots?.length ? [...requested.writeRoots] : roots,
    networkHosts: [...input.networkHosts],
    networkMode: "open",
    tools: [...(requested?.tools ?? [])],
    profile: "danger",
    sandboxMode: "danger-full-access",
    approvalMode: "full",
    fullAccess: true
  };
}
