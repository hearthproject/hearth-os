import type { HearthPluginManifestV1 } from "@hearth/plugin-api";

/**
 * Dependency-free manifest factory.
 *
 * Lives outside `plugin-tools.ts` so first-party manifests can be built without
 * pulling in the plugin host and creating an import cycle.
 */
export function builtinPluginManifest(
  id: string,
  name: string,
  contribution: Partial<HearthPluginManifestV1["contributions"]> = {}
): HearthPluginManifestV1 {
  return {
    apiVersion: "hearth.plugin/v1",
    id,
    name,
    version: "0.9.1",
    description: `${name} first-party Hearth capability`,
    hearthCompatibility: ">=0.9.1",
    platform: { os: ["any"], arch: ["any"], nodeRange: ">=22.23.2" },
    source: { kind: "builtin", locator: id, integrity: null, resolvedSha256: null, commit: null, lockfile: null },
    pluginType: "declarative",
    entry: null,
    services: { requires: [], optional: [], provides: [] },
    configSchema: { type: "object", additionalProperties: true },
    permissions: {
      filesystem: { read: [], write: [] },
      networkHosts: [],
      secrets: [],
      processes: false,
      buildScripts: [],
      hostCode: false,
      crossVersionOverride: null
    },
    contributions: {
      tools: [],
      runTools: [],
      modes: [],
      models: [],
      executors: [],
      prompts: [],
      routes: [],
      ui: [],
      triggers: [],
      workflows: [],
      ...contribution
    },
    stateNamespace: id,
    unloadSemantics: "reversible",
    restartRequired: false,
    riskLevel: "low",
    build: { scripts: [], output: null, requiresBuild: false }
  };
}
