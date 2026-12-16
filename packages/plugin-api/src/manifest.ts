import type {
  HearthPluginApiVersion,
  JsonObject,
  JsonSchema,
  KernelCapability,
  PluginContributionDescriptorsV1,
  PluginRiskLevel,
  PluginType,
  ServiceDependencyV1,
  ServiceProvisionDeclarationV1
} from "./contracts.ts";
import { PLUGIN_TYPES } from "./contracts.ts";

export interface PluginPlatformV1 {
  os: Array<"win32" | "darwin" | "linux" | "any">;
  arch: Array<"x64" | "arm64" | "any">;
  nodeRange: string;
}

export interface PluginSourceV1 {
  kind: "npm" | "git" | "tarball" | "local" | "builtin";
  locator: string;
  integrity: string | null;
  resolvedSha256: string | null;
  commit: string | null;
  lockfile: string | null;
}

export interface PluginPermissionsV1 {
  filesystem: {
    read: string[];
    write: string[];
  };
  networkHosts: string[];
  secrets: string[];
  processes: boolean;
  buildScripts: string[];
  hostCode: boolean;
  crossVersionOverride: {
    pluginVersion: string;
    hearthVersion: string;
  } | null;
}

export interface PluginBuildDeclarationV1 {
  scripts: string[];
  output: string | null;
  requiresBuild: boolean;
}

export interface HearthPluginManifestV1 {
  apiVersion: HearthPluginApiVersion;
  id: string;
  name: string;
  version: string;
  description: string;
  hearthCompatibility: string;
  platform: PluginPlatformV1;
  source: PluginSourceV1;
  pluginType: PluginType;
  entry: string | null;
  services: {
    requires: ServiceDependencyV1[];
    optional: ServiceDependencyV1[];
    provides: ServiceProvisionDeclarationV1[];
  };
  configSchema: JsonSchema;
  permissions: PluginPermissionsV1;
  contributions: PluginContributionDescriptorsV1;
  stateNamespace: string | null;
  unloadSemantics: "reversible" | "worker-restart" | "restart-required";
  restartRequired: boolean;
  riskLevel: PluginRiskLevel;
  build: PluginBuildDeclarationV1;
}

export interface HearthPluginPackageJsonV1 {
  hearth?: {
    bundle?: {
      patchFiles: string[];
      listedByDefault: boolean;
      platforms: string[];
    };
    manifest: string;
  };
}

export interface HearthBundleV1 {
  id: string;
  name: string;
  version: string;
  source: PluginSourceV1;
  patches: HearthBundlePatchV1[];
  listedByDefault: boolean;
  platforms: string[];
  optional: boolean;
}

export interface HearthProfileV1 {
  schemaVersion: 1;
  name: string;
  orderedBundles: string[];
  entries: PluginEntryV1[];
  patchFiles: string[];
  activationPolicy: {
    timeoutMs: number;
    packageTimeoutMs: number;
    optionalFailure: "continue" | "reject";
    drainGraceMs: number;
  };
}

export interface PluginEntryV1 {
  id: string;
  pluginId: string;
  version: string;
  enabled: boolean;
  required: boolean;
  source: PluginSourceV1;
  config: JsonObject;
  patchOrigin: string | null;
}

export const PATCH_OPERATIONS = ["insert", "replace", "disable", "remove"] as const;
export type PatchOperationKind = (typeof PATCH_OPERATIONS)[number];

export interface InsertPluginPatchOperationV1 {
  op: "insert";
  id: string;
  pluginId: string;
  version: string;
  source: PluginSourceV1;
  required: boolean;
  enabled: boolean;
  config: JsonObject;
}

export interface ReplacePluginPatchOperationV1 {
  op: "replace";
  id: string;
  config: JsonObject;
}

export interface DisablePluginPatchOperationV1 {
  op: "disable";
  id: string;
}

export interface RemovePluginPatchOperationV1 {
  op: "remove";
  id: string;
}

export type PluginPatchOperationV1 =
  | InsertPluginPatchOperationV1
  | ReplacePluginPatchOperationV1
  | DisablePluginPatchOperationV1
  | RemovePluginPatchOperationV1;

export interface HearthBundlePatchV1 {
  source: string;
  operations: PluginPatchOperationV1[];
}

export interface PatchSourceLayerV1 {
  layer: "builtin-profile" | "base-bundle" | "enabled-bundle" | "profile-patch" | "user-patch" | "startup-overlay";
  source: string;
  order: number;
}

export interface ManifestValidationResultV1 {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

const PLUGIN_ID_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;
const ENTRY_ID_PATTERN = /^[a-z0-9](?:[a-z0-9._/-]{0,126}[a-z0-9])?$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const RANGE_PATTERN = /^(?:\^|~|>=|<=|=)?\s*\d+(?:\.\d+){0,2}(?:\s+-\s+\d+(?:\.\d+){0,2})?$/;

export function isValidPluginId(value: unknown): value is string {
  return typeof value === "string" && PLUGIN_ID_PATTERN.test(value);
}

export function isValidPluginEntryId(value: unknown): value is string {
  return typeof value === "string" && ENTRY_ID_PATTERN.test(value);
}

export function validatePluginManifestV1(manifest: HearthPluginManifestV1): ManifestValidationResultV1 {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (manifest.apiVersion !== "hearth.plugin/v1") errors.push("INVALID_API_VERSION");
  if (!isValidPluginId(manifest.id)) errors.push("INVALID_PLUGIN_ID");
  if (!VERSION_PATTERN.test(manifest.version)) errors.push("INVALID_PLUGIN_VERSION");
  if (!manifest.name.trim()) errors.push("MISSING_PLUGIN_NAME");
  if (!RANGE_PATTERN.test(manifest.hearthCompatibility)) errors.push("INVALID_HEARTH_COMPATIBILITY");
  if (!(PLUGIN_TYPES as readonly string[]).includes(manifest.pluginType)) errors.push("INVALID_PLUGIN_TYPE");
  if (manifest.pluginType === "host" && !manifest.permissions.hostCode) errors.push("HOST_PLUGIN_PERMISSION_REQUIRED");
  if (manifest.pluginType === "worker" && !manifest.entry) errors.push("WORKER_ENTRY_REQUIRED");
  if (manifest.unloadSemantics === "restart-required" && !manifest.restartRequired) {
    errors.push("RESTART_SEMANTICS_CONFLICT");
  }
  if (manifest.stateNamespace !== null && !isValidPluginId(manifest.stateNamespace)) {
    errors.push("INVALID_STATE_NAMESPACE");
  }
  const provided = new Set<string>();
  for (const service of manifest.services.provides) {
    const key = service.definitionId;
    if (provided.has(key)) errors.push(`DUPLICATE_SERVICE_PROVISION:${service.definitionId}`);
    provided.add(key);
  }
  const contributionIds = collectContributionIds(manifest.contributions);
  for (const id of contributionIds) {
    if (!id.trim()) errors.push("EMPTY_CONTRIBUTION_ID");
  }
  if (manifest.permissions.buildScripts.length > 0) warnings.push("BUILD_SCRIPT_APPROVAL_REQUIRED");
  if (manifest.permissions.hostCode) warnings.push("HOST_CODE_APPROVAL_REQUIRED");
  if (manifest.permissions.networkHosts.length > 0) warnings.push("NETWORK_APPROVAL_REQUIRED");
  return { ok: errors.length === 0, errors, warnings };
}

function collectContributionIds(contributions: PluginContributionDescriptorsV1): string[] {
  return [
    ...contributions.tools.map((item) => item.name),
    ...contributions.runTools.map((item) => item.id),
    ...contributions.modes.map((item) => item.id),
    ...contributions.models.map((item) => item.id),
    ...contributions.executors.map((item) => item.id),
    ...contributions.prompts.map((item) => item.id),
    ...contributions.routes.map((item) => item.id),
    ...contributions.ui.map((item) => item.id),
    ...contributions.triggers.map((item) => item.id),
    ...contributions.workflows.map((item) => item.id)
  ];
}

export function createEmptyManifest(id: string, name = id): HearthPluginManifestV1 {
  return {
    apiVersion: "hearth.plugin/v1",
    id,
    name,
    version: "0.0.0",
    description: "",
    hearthCompatibility: ">=0.9.1",
    platform: { os: ["any"], arch: ["any"], nodeRange: ">=22.23.2 <23" },
    source: {
      kind: "builtin",
      locator: id,
      integrity: null,
      resolvedSha256: null,
      commit: null,
      lockfile: null
    },
    pluginType: "declarative",
    entry: null,
    services: { requires: [], optional: [], provides: [] },
    configSchema: { type: "object", additionalProperties: false },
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
      workflows: []
    },
    stateNamespace: null,
    unloadSemantics: "reversible",
    restartRequired: false,
    riskLevel: "low",
    build: { scripts: [], output: null, requiresBuild: false }
  };
}

export function kernelCapabilitiesForManifest(): KernelCapability[] {
  return [];
}
