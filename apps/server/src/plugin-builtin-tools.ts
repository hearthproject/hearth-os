import { createBuiltinTools } from "@hearth/agent-runtime";
import type {
  HearthPluginContext,
  PluginGenerationRequestV1,
  RuntimeToolContributionV1
} from "@hearth/plugin-api";
import { jsonToolDescriptor, runtimeToolContributionFor, toolDescriptorFor } from "./plugin-tool-bridge.ts";
import { builtinPluginManifest } from "./plugin-tools.ts";

export const BUILTIN_TOOLS_PLUGIN_ID = "hearth.builtin-tools";

export function ensureBuiltinToolsPlugin(request: PluginGenerationRequestV1): PluginGenerationRequestV1 {
  const next = structuredClone(request);
  const manifest = builtinToolsManifest();
  const manifestIndex = next.manifests.findIndex((item) => item.id === BUILTIN_TOOLS_PLUGIN_ID);
  if (manifestIndex >= 0) next.manifests[manifestIndex] = manifest;
  else next.manifests.push(manifest);
  if (!next.profile.entries.some((entry) => entry.pluginId === BUILTIN_TOOLS_PLUGIN_ID)) {
    next.profile.entries.unshift({
      id: BUILTIN_TOOLS_PLUGIN_ID,
      pluginId: BUILTIN_TOOLS_PLUGIN_ID,
      version: manifest.version,
      enabled: true,
      required: true,
      source: manifest.source,
      config: {},
      patchOrigin: "kernel"
    });
  }
  return next;
}

export function builtinToolsManifest() {
  const tools = createBuiltinTools().map((tool) => jsonToolDescriptor(toolDescriptorFor(tool)));
  const manifest = builtinPluginManifest(BUILTIN_TOOLS_PLUGIN_ID, "Hearth Builtin Tools", { tools });
  manifest.pluginType = "host";
  manifest.entry = null;
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "critical";
  manifest.description = "First-party tool providers exposed through the generation-pinned capability registry.";
  return manifest;
}

export function createBuiltinToolsComponent() {
  return (context: HearthPluginContext): void => {
    for (const tool of createBuiltinTools()) {
      const contribution: RuntimeToolContributionV1 = runtimeToolContributionFor(tool);
      context.tools.register(contribution);
    }
  };
}
