import type { JsonValue } from "./contracts.ts";

export type CapabilityKindV1 =
  | "tools"
  | "models"
  | "executors"
  | "prompts"
  | "triggers"
  | "workflows"
  | "routes"
  | "ui"
  | "services";

export const CAPABILITY_KINDS_V1: readonly CapabilityKindV1[] = [
  "tools",
  "models",
  "executors",
  "prompts",
  "triggers",
  "workflows",
  "routes",
  "ui",
  "services"
];

export interface CapabilitySnapshotV1 {
  schemaVersion: 1;
  source: "static" | "generation";
  generationId: string | null;
  capturedAt: string;
  entries: Record<CapabilityKindV1, string[]>;
}

export interface CapabilitySnapshotDiffV1 {
  schemaVersion: 1;
  equal: boolean;
  missingFromGeneration: Record<CapabilityKindV1, string[]>;
  extraInGeneration: Record<CapabilityKindV1, string[]>;
}

export function emptyCapabilityEntries(): Record<CapabilityKindV1, string[]> {
  const entries = {} as Record<CapabilityKindV1, string[]>;
  for (const kind of CAPABILITY_KINDS_V1) entries[kind] = [];
  return entries;
}

export function normalizeCapabilityEntries(
  entries: Partial<Record<CapabilityKindV1, readonly string[]>>
): Record<CapabilityKindV1, string[]> {
  const normalized = emptyCapabilityEntries();
  for (const kind of CAPABILITY_KINDS_V1) {
    normalized[kind] = [...new Set(entries[kind] ?? [])].sort();
  }
  return normalized;
}

/**
 * Compare the statically assembled capability set with the pinned generation.
 *
 * The static side is the pre-plugin assembly (builtin tools, fixed executors,
 * hardcoded prompts). The generation side must be a superset: anything the
 * static path could do must remain reachable after "everything is a plugin".
 */
export function diffCapabilitySnapshots(
  before: CapabilitySnapshotV1,
  after: CapabilitySnapshotV1
): CapabilitySnapshotDiffV1 {
  const missing = emptyCapabilityEntries();
  const extra = emptyCapabilityEntries();
  for (const kind of CAPABILITY_KINDS_V1) {
    const previous = new Set(before.entries[kind]);
    const next = new Set(after.entries[kind]);
    missing[kind] = [...previous].filter((item) => !next.has(item)).sort();
    extra[kind] = [...next].filter((item) => !previous.has(item)).sort();
  }
  return {
    schemaVersion: 1,
    equal: CAPABILITY_KINDS_V1.every((kind) => missing[kind].length === 0 && extra[kind].length === 0),
    missingFromGeneration: missing,
    extraInGeneration: extra
  };
}

export function capabilitySnapshotToJson(snapshot: CapabilitySnapshotV1): JsonValue {
  return snapshot as unknown as JsonValue;
}
