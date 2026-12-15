import type { HearthGenerationV1, RuntimePluginComponentV1 } from "@hearth/plugin-api";
import type { HearthPluginRuntime } from "@hearth/plugin-runtime";
import type { PluginHost } from "./plugin-host.ts";
import { BUILTIN_TOOLS_PLUGIN_ID, createBuiltinToolsComponent } from "./plugin-builtin-tools.ts";
import {
  DOMAIN_SERVICES_PLUGIN_ID,
  KERNEL_SERVICES_PLUGIN_ID,
  createDomainServicesComponent,
  createKernelServicesComponent,
  type KernelServiceSources
} from "./plugin-kernel-services.ts";
import {
  FIRST_PARTY_DOMAIN_PLUGIN_IDS,
  FIRST_PARTY_HOOKS_PLUGIN_ID,
  FIRST_PARTY_MODELS_PLUGIN_ID,
  FIRST_PARTY_PROMPTS_PLUGIN_ID,
  createFirstPartyRuntimeComponent,
  firstPartyExecutorPluginIds
} from "./plugin-first-party-runtime.ts";

export type GenerationEntryView = HearthGenerationV1["entries"][number];

export interface FirstPartyComponentContext {
  host: PluginHost;
  runtime: HearthPluginRuntime;
  entry: GenerationEntryView;
}

export type FirstPartyComponentFactory = (context: FirstPartyComponentContext) => RuntimePluginComponentV1;

export type FirstPartyComponentOverrides = Iterable<readonly [string, FirstPartyComponentFactory]>;

/**
 * Maps a generation entry's plugin id to the host-side component that activates
 * it. The host itself stays plugin-agnostic: it only asks this table, then falls
 * back to the generic declarative/worker entry points.
 */
export interface FirstPartyComponentRegistry {
  resolve(context: FirstPartyComponentContext): RuntimePluginComponentV1 | null;
}

export function createFirstPartyComponentRegistry(
  factories: Iterable<readonly [string, FirstPartyComponentFactory]> = []
): FirstPartyComponentRegistry {
  const table = new Map<string, FirstPartyComponentFactory>(factories);
  return {
    resolve(context) {
      const factory = table.get(context.entry.pluginId);
      return factory ? factory(context) : null;
    }
  };
}

/**
 * The first-party component table.
 *
 * Every built-in capability is a normal generation entry; this table is the only
 * place that knows which host module implements a built-in plugin id.
 *
 * `overrides` is appended last so an entry can replace a built-in resolver
 * without losing the rest of the table (tests and embedders use this).
 */
export function createDefaultFirstPartyComponentRegistry(input: {
  kernelServices: KernelServiceSources;
  overrides?: FirstPartyComponentOverrides;
}): FirstPartyComponentRegistry {
  const { kernelServices, overrides } = input;
  const factories: Array<readonly [string, FirstPartyComponentFactory]> = [
    [BUILTIN_TOOLS_PLUGIN_ID, () => createBuiltinToolsComponent()],
    [KERNEL_SERVICES_PLUGIN_ID, ({ host, runtime }) => createKernelServicesComponent({ host, runtime, sources: kernelServices })],
    [DOMAIN_SERVICES_PLUGIN_ID, ({ host, runtime }) => createDomainServicesComponent({ host, runtime, sources: kernelServices })]
  ];
  const runtimePluginIds = [
    FIRST_PARTY_MODELS_PLUGIN_ID,
    FIRST_PARTY_PROMPTS_PLUGIN_ID,
    FIRST_PARTY_HOOKS_PLUGIN_ID,
    ...firstPartyExecutorPluginIds(),
    ...Object.values(FIRST_PARTY_DOMAIN_PLUGIN_IDS)
  ];
  for (const pluginId of runtimePluginIds) {
    factories.push([pluginId, ({ entry }) => createFirstPartyRuntimeComponent(entry.pluginId)]);
  }
  if (overrides) for (const entry of overrides) factories.push(entry);
  return createFirstPartyComponentRegistry(factories);
}
