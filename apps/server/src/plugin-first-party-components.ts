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
  firstPartyExecutorPluginIds,
  isGenerationToolDomain
} from "./plugin-first-party-runtime.ts";
import {
  GENERATION_TOOL_DOMAINS,
  createDomainToolsComponent,
  type DomainToolSources
} from "./plugin-domain-tools.ts";
import { RUN_TOOL_DOMAINS, createDomainRunToolsComponent, isRunToolDomain } from "./plugin-domain-run-tools.ts";
import { MODE_CREATION_PLUGIN_ID, MODE_STANDARD_PLUGIN_ID, createModeComponent } from "./plugin-modes.ts";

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
  domainSources?: DomainToolSources;
  overrides?: FirstPartyComponentOverrides;
}): FirstPartyComponentRegistry {
  const { kernelServices, domainSources, overrides } = input;
  const serviceSources: KernelServiceSources = {
    ...kernelServices,
    ...(kernelServices.browser ? {} : {
      browser: () => (domainSources?.browserSessions && domainSources.browserEvidence
        ? { sessions: domainSources.browserSessions, evidence: domainSources.browserEvidence }
        : null)
    }),
    ...(kernelServices.library ? {} : { library: () => domainSources?.library ?? null }),
    ...(kernelServices.jobs ? {} : { jobs: () => domainSources?.background ?? null })
  };
  const factories: Array<readonly [string, FirstPartyComponentFactory]> = [
    [BUILTIN_TOOLS_PLUGIN_ID, () => createBuiltinToolsComponent()],
    [KERNEL_SERVICES_PLUGIN_ID, ({ host, runtime }) => createKernelServicesComponent({ host, runtime, sources: serviceSources })],
    [DOMAIN_SERVICES_PLUGIN_ID, ({ host, runtime }) => createDomainServicesComponent({ host, runtime, sources: serviceSources })],
    [MODE_STANDARD_PLUGIN_ID, () => createModeComponent(MODE_STANDARD_PLUGIN_ID)],
    [MODE_CREATION_PLUGIN_ID, () => createModeComponent(MODE_CREATION_PLUGIN_ID)]
  ];
  for (const domain of GENERATION_TOOL_DOMAINS) {
    factories.push([
      FIRST_PARTY_DOMAIN_PLUGIN_IDS[domain],
      domainSources
        ? () => createDomainToolsComponent(domain, domainSources)
        : () => (context) => {
            context.diagnostics.report({
              code: "DOMAIN_SOURCES_UNAVAILABLE",
              severity: "warning",
              stage: "activation",
              message: `领域 ${domain} 未接入宿主工具源，本次 generation 不提供其工具`,
              details: { domain },
              repairAction: null,
              nextStep: "在 PluginHostOptions.domainSources 注入领域服务"
            });
          }
    ]);
  }
  for (const domain of RUN_TOOL_DOMAINS) {
    factories.push([
      FIRST_PARTY_DOMAIN_PLUGIN_IDS[domain],
      domainSources
        ? () => createDomainRunToolsComponent(domain, domainSources)
        : () => (context) => {
            context.diagnostics.report({
              code: "DOMAIN_SOURCES_UNAVAILABLE",
              severity: "warning",
              stage: "activation",
              message: `领域 ${domain} 未接入宿主工具源，本次 generation 不提供其运行期工具`,
              details: { domain },
              repairAction: null,
              nextStep: "在 PluginHostOptions.domainSources 注入领域服务"
            });
          }
    ]);
  }
  const runtimePluginIds = [
    FIRST_PARTY_MODELS_PLUGIN_ID,
    FIRST_PARTY_PROMPTS_PLUGIN_ID,
    FIRST_PARTY_HOOKS_PLUGIN_ID,
    ...firstPartyExecutorPluginIds(),
    ...(Object.keys(FIRST_PARTY_DOMAIN_PLUGIN_IDS) as Array<keyof typeof FIRST_PARTY_DOMAIN_PLUGIN_IDS>)
      .filter((domain) => !isGenerationToolDomain(domain) && !isRunToolDomain(domain))
      .map((domain) => FIRST_PARTY_DOMAIN_PLUGIN_IDS[domain])
  ];
  for (const pluginId of runtimePluginIds) {
    factories.push([pluginId, ({ entry }) => createFirstPartyRuntimeComponent(entry.pluginId)]);
  }
  if (overrides) for (const entry of overrides) factories.push(entry);
  return createFirstPartyComponentRegistry(factories);
}
