import { createBuiltinTools } from "@hearth/agent-runtime";
import {
  diffCapabilitySnapshots,
  normalizeCapabilityEntries,
  type CapabilitySnapshotDiffV1,
  type CapabilitySnapshotV1
} from "@hearth/plugin-api";
import { EXECUTORS } from "./executors.ts";
import { nativeSystemPromptContribution } from "./plugin-first-party-runtime.ts";

export type ShadowPolicy = "quiet" | "strict";

/**
 * `quiet` keeps the comparator observational. `strict` turns a missing static
 * capability into a hard generation error so the legacy path cannot be retired
 * while the generation still has a hole.
 */
export function shadowPolicy(env: NodeJS.ProcessEnv = process.env): ShadowPolicy {
  return env.HEARTH_PLUGIN_SHADOW_POLICY === "strict" ? "strict" : "quiet";
}

/** The capability set produced by the pre-plugin assembly. */
export function buildStaticCapabilitySnapshot(now = new Date()): CapabilitySnapshotV1 {
  return {
    schemaVersion: 1,
    source: "static",
    generationId: null,
    capturedAt: now.toISOString(),
    entries: normalizeCapabilityEntries({
      tools: createBuiltinTools().map((tool) => tool.definition.name),
      executors: EXECUTORS.map((executor) => executor.id),
      prompts: [nativeSystemPromptContribution().id]
    })
  };
}

export function buildGenerationCapabilitySnapshot(input: {
  generationId: string;
  tools: readonly string[];
  executors: readonly string[];
  prompts: readonly string[];
  routes?: readonly string[];
  ui?: readonly string[];
  triggers?: readonly string[];
  workflows?: readonly string[];
  services?: readonly string[];
  now?: Date;
}): CapabilitySnapshotV1 {
  return {
    schemaVersion: 1,
    source: "generation",
    generationId: input.generationId,
    capturedAt: (input.now ?? new Date()).toISOString(),
    entries: normalizeCapabilityEntries({
      tools: input.tools,
      executors: input.executors,
      prompts: input.prompts,
      ...(input.routes ? { routes: input.routes } : {}),
      ...(input.ui ? { ui: input.ui } : {}),
      ...(input.triggers ? { triggers: input.triggers } : {}),
      ...(input.workflows ? { workflows: input.workflows } : {}),
      ...(input.services ? { services: input.services } : {})
    })
  };
}

export interface ShadowComparisonV1 {
  policy: ShadowPolicy;
  static: CapabilitySnapshotV1;
  generation: CapabilitySnapshotV1;
  diff: CapabilitySnapshotDiffV1;
  ok: boolean;
}

export function compareShadow(input: {
  generation: CapabilitySnapshotV1;
  policy?: ShadowPolicy;
  now?: Date;
}): ShadowComparisonV1 {
  const policy = input.policy ?? shadowPolicy();
  const staticSnapshot = buildStaticCapabilitySnapshot(input.now);
  const diff = diffCapabilitySnapshots(staticSnapshot, input.generation);
  return {
    policy,
    static: staticSnapshot,
    generation: input.generation,
    diff,
    ok: policy === "strict" ? Object.values(diff.missingFromGeneration).every((items) => items.length === 0) : true
  };
}

/** Build and compare a generation snapshot from a live capability view. */
export function compareCapabilityView(
  capability: {
    tools: ReadonlyArray<{ descriptor: { name: string } }>;
    executors: ReadonlyArray<{ id: unknown }>;
    prompts: ReadonlyArray<{ id: string }>;
    routes: ReadonlyArray<{ method: string; path: string }>;
    ui: ReadonlyArray<{ id: string }>;
    triggers: ReadonlyArray<{ id: string }>;
    workflows: ReadonlyArray<{ id: string }>;
    providers: ReadonlyArray<{ definitionId: string; providerId: string }>;
  },
  generationId: string,
  options: { policy?: ShadowPolicy; now?: Date } = {}
): ShadowComparisonV1 {
  const generation = buildGenerationCapabilitySnapshot({
    generationId,
    tools: capability.tools.map((item) => item.descriptor.name),
    executors: capability.executors.map((item) => String(item.id)),
    prompts: capability.prompts.map((item) => item.id),
    routes: capability.routes.map((item) => `${item.method} ${item.path}`),
    ui: capability.ui.map((item) => item.id),
    triggers: capability.triggers.map((item) => item.id),
    workflows: capability.workflows.map((item) => item.id),
    services: capability.providers.map((item) => `${item.definitionId}:${item.providerId}`),
    ...(options.now ? { now: options.now } : {})
  });
  return compareShadow({ generation, ...(options.policy ? { policy: options.policy } : {}) });
}
