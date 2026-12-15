import { createHash } from "node:crypto";
import { Ajv, type ErrorObject } from "ajv";
import {
  pluginDiagnostic,
  validatePluginManifestV1,
  type GenerationBuildResultV1,
  type GenerationDependencyNodeV1,
  type GenerationEntryV1,
  type HearthBundlePatchV1,
  type HearthBundleV1,
  type HearthGenerationV1,
  type HearthPluginManifestV1,
  type HearthProfileV1,
  type JsonObject,
  type PatchSourceLayerV1,
  type PluginDiagnosticV1,
  type PluginEntryV1,
  type PluginGenerationRequestV1,
  type PluginPatchOperationV1,
  type PluginSourceV1,
  type PluginActivationResult,
  type ServiceProviderRecordV1,
  type CompiledProfileV1
} from "@hearth/plugin-api";

export interface GenerationBuilderOptions {
  hearthVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  nodeVersion?: string;
  now?: () => Date;
  auditId?: () => string;
}

interface EntryBuildState {
  entry: PluginEntryV1;
  manifest: HearthPluginManifestV1 | null;
  activation: PluginActivationResult;
  diagnostics: PluginDiagnosticV1[];
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stableValue(item)])
    );
  }
  return value;
}

export function stableJson(value: unknown): string {
  return JSON.stringify(stableValue(value));
}

export function contentHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function compareVersion(left: string, right: string): number {
  const parse = (value: string) => value.split("-")[0]!.split(".").map((part) => Number(part) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < 3; index++) {
    const delta = (a[index] ?? 0) - (b[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return left.localeCompare(right);
}

export function satisfiesVersion(version: string, range: string): boolean {
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((part) => {
    if (part.startsWith("^")) {
      const base = part.slice(1);
      const baseParts = base.split(".").map((value) => Number(value) || 0);
      const upper = `${(baseParts[0] ?? 0) + 1}.0.0`;
      return compareVersion(version, base) >= 0 && compareVersion(version, upper) < 0;
    }
    if (part.startsWith("~")) {
      const base = part.slice(1);
      const baseParts = base.split(".").map((value) => Number(value) || 0);
      const upper = `${baseParts[0] ?? 0}.${(baseParts[1] ?? 0) + 1}.0`;
      return compareVersion(version, base) >= 0 && compareVersion(version, upper) < 0;
    }
    if (part.startsWith(">=")) return compareVersion(version, part.slice(2)) >= 0;
    if (part.startsWith("<=")) return compareVersion(version, part.slice(2)) <= 0;
    if (part.startsWith(">")) return compareVersion(version, part.slice(1)) > 0;
    if (part.startsWith("<")) return compareVersion(version, part.slice(1)) < 0;
    if (part.startsWith("=")) return compareVersion(version, part.slice(1)) === 0;
    return compareVersion(version, part) === 0;
  });
}

function pluginDiagnosticFor(
  code: string,
  message: string,
  input: {
    pluginId?: string | null;
    generationId?: string | null;
    stage: string;
    severity?: PluginDiagnosticV1["severity"];
    details?: JsonObject;
    nextStep?: string | null;
  }
): PluginDiagnosticV1 {
  return pluginDiagnostic({
    code,
    severity: input.severity ?? "error",
    pluginId: input.pluginId ?? null,
    generationId: input.generationId ?? null,
    stage: input.stage,
    message,
    details: input.details ?? {},
    repairAction: null,
    nextStep: input.nextStep ?? null
  });
}

function platformMatches(manifest: HearthPluginManifestV1, platform: NodeJS.Platform, arch: string, nodeVersion: string): boolean {
  const os = manifest.platform.os.includes("any") || manifest.platform.os.includes(platform as never);
  const cpu = manifest.platform.arch.includes("any") || manifest.platform.arch.includes(arch as never);
  return os && cpu && satisfiesVersion(nodeVersion, manifest.platform.nodeRange);
}

function applyPatch(
  entries: Map<string, PluginEntryV1>,
  patch: HearthBundlePatchV1,
  layer: PatchSourceLayerV1["layer"],
  order: number,
  sources: PatchSourceLayerV1[],
  diagnostics: PluginDiagnosticV1[]
): void {
  sources.push({ layer, source: patch.source, order });
  for (const operation of patch.operations) {
    switch (operation.op) {
      case "insert":
        if (entries.has(operation.id)) {
          diagnostics.push(pluginDiagnosticFor(
            "PATCH_INSERT_CONFLICT",
            `patch ${patch.source} 试图插入重复 entry ${operation.id}`,
            { pluginId: operation.pluginId, stage: "patch", nextStep: "修改 patch ID 或先删除旧 entry" }
          ));
          continue;
        }
        entries.set(operation.id, {
          id: operation.id,
          pluginId: operation.pluginId,
          version: operation.version,
          enabled: operation.enabled,
          required: operation.required,
          source: operation.source,
          config: { ...operation.config },
          patchOrigin: patch.source
        });
        break;
      case "replace": {
        const current = entries.get(operation.id);
        if (!current) {
          diagnostics.push(pluginDiagnosticFor(
            "PATCH_TARGET_NOT_FOUND",
            `patch ${patch.source} 找不到替换目标 ${operation.id}`,
            { stage: "patch", nextStep: "先调用 plugin_manager.plan 检查当前 profile" }
          ));
          continue;
        }
        entries.set(operation.id, { ...current, config: { ...operation.config }, patchOrigin: patch.source });
        break;
      }
      case "disable": {
        const current = entries.get(operation.id);
        if (!current) {
          diagnostics.push(pluginDiagnosticFor(
            "PATCH_TARGET_NOT_FOUND",
            `patch ${patch.source} 找不到禁用目标 ${operation.id}`,
            { stage: "patch", nextStep: "检查目标 entry ID" }
          ));
          continue;
        }
        entries.set(operation.id, { ...current, enabled: false, patchOrigin: patch.source });
        break;
      }
      case "remove":
        if (!entries.delete(operation.id)) {
          diagnostics.push(pluginDiagnosticFor(
            "PATCH_TARGET_NOT_FOUND",
            `patch ${patch.source} 找不到删除目标 ${operation.id}`,
            { stage: "patch", nextStep: "检查目标 entry ID" }
          ));
        }
        break;
    }
  }
}

export function compilePluginProfile(request: PluginGenerationRequestV1): CompiledProfileV1 {
  const entries = new Map<string, PluginEntryV1>();
  const sources: PatchSourceLayerV1[] = [];
  const diagnostics: PluginDiagnosticV1[] = [];
  for (const entry of request.profile.entries) {
    if (entries.has(entry.id)) {
      diagnostics.push(pluginDiagnosticFor(
        "DUPLICATE_ENTRY_ID",
        `profile 中包含重复 entry ID：${entry.id}`,
        { pluginId: entry.pluginId, stage: "profile", nextStep: "移除重复 entry 或使用 patch replace" }
      ));
      continue;
    }
    entries.set(entry.id, { ...entry, config: { ...entry.config } });
  }
  sources.push({ layer: "builtin-profile", source: request.profile.name, order: 0 });
  const bundleMap = new Map(request.bundles.map((bundle) => [bundle.id, bundle]));
  let order = 1;
  for (const bundleId of request.profile.orderedBundles) {
    const bundle = bundleMap.get(bundleId);
    if (!bundle) {
      diagnostics.push(pluginDiagnosticFor(
        "BUNDLE_NOT_FOUND",
        `找不到 bundle：${bundleId}`,
        { stage: "bundle", nextStep: "先安装或启用该 bundle" }
      ));
      continue;
    }
    for (const patch of bundle.patches) {
      applyPatch(entries, patch, order === 1 ? "base-bundle" : "enabled-bundle", order, sources, diagnostics);
      order++;
    }
  }
  for (const overlay of request.overlays ?? []) {
    applyPatch(
      entries,
      { source: overlay.source, operations: overlay.operations },
      overlay.layer,
      order++,
      sources,
      diagnostics
    );
  }
  return { profile: request.profile, entries: [...entries.values()].sort((a, b) => a.id.localeCompare(b.id)), sources, diagnostics };
}

function manifestMap(manifests: HearthPluginManifestV1[]): Map<string, HearthPluginManifestV1> {
  return new Map(manifests.map((manifest) => [manifest.id, manifest]));
}

function validateConfig(ajv: Ajv, manifest: HearthPluginManifestV1, config: JsonObject): string[] {
  try {
    const validator = ajv.compile(manifest.configSchema);
    if (validator(config)) return [];
    return (validator.errors ?? []).map((error: ErrorObject) => `${error.instancePath || "/"} ${error.message ?? "invalid"}`);
  } catch (error) {
    return [`config schema invalid: ${error instanceof Error ? error.message : String(error)}`];
  }
}

function buildDependencyGraph(states: EntryBuildState[], providerByService: Map<string, EntryBuildState[]>): GenerationDependencyNodeV1[] {
  const stateById = new Map(states.map((state) => [state.entry.id, state]));
  const dependents = new Map<string, string[]>();
  for (const state of states) {
    for (const dependency of [...state.manifest!.services.requires, ...state.manifest!.services.optional]) {
      for (const provider of providerByService.get(dependency.serviceId) ?? []) {
        const list = dependents.get(provider.entry.id) ?? [];
        list.push(state.entry.id);
        dependents.set(provider.entry.id, list);
      }
    }
  }
  return states.map((state) => ({
    entryId: state.entry.id,
    pluginId: state.entry.pluginId,
    requiredBy: [...(dependents.get(state.entry.id) ?? [])].sort(),
    dependsOn: [...state.manifest!.services.requires, ...state.manifest!.services.optional]
      .flatMap((dependency) => (providerByService.get(dependency.serviceId) ?? []).map((provider) => provider.entry.id))
      .filter((id) => stateById.has(id))
      .sort()
  }));
}

function detectCycles(graph: GenerationDependencyNodeV1[]): string[][] {
  const byId = new Map(graph.map((node) => [node.entryId, node]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const visit = (id: string) => {
    if (visiting.has(id)) {
      const index = stack.indexOf(id);
      if (index >= 0) cycles.push([...stack.slice(index), id]);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    stack.push(id);
    for (const dependency of byId.get(id)?.dependsOn ?? []) visit(dependency);
    stack.pop();
    visiting.delete(id);
    visited.add(id);
  };
  for (const node of graph) visit(node.entryId);
  return cycles;
}

export function buildGeneration(request: PluginGenerationRequestV1, options: GenerationBuilderOptions = {}): GenerationBuildResultV1 {
  const start = performance.now();
  const compiled = compilePluginProfile(request);
  const diagnostics = [...compiled.diagnostics];
  const manifests = manifestMap(request.manifests);
  const ajv = new Ajv({ allErrors: true, strict: false });
  const hearthVersion = options.hearthVersion ?? "0.9.1";
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const states: EntryBuildState[] = [];

  for (const entry of compiled.entries) {
    const manifest = manifests.get(entry.pluginId) ?? null;
    const entryDiagnostics: PluginDiagnosticV1[] = [];
    let activation: PluginActivationResult = entry.enabled ? "active" : "degraded";
    if (!manifest) {
      entryDiagnostics.push(pluginDiagnosticFor(
        "PLUGIN_NOT_FOUND",
        `找不到插件 ${entry.pluginId}@${entry.version}`,
        { pluginId: entry.pluginId, stage: "resolve", nextStep: "先安装对应插件或修正 profile entry" }
      ));
      activation = "rejected";
    } else {
      const validation = validatePluginManifestV1(manifest);
      for (const code of validation.errors) {
        entryDiagnostics.push(pluginDiagnosticFor(code, `manifest 校验失败：${code}`, {
          pluginId: entry.pluginId,
          stage: "manifest",
          nextStep: "修正 manifest 后重新生成计划"
        }));
      }
      if (manifest.version !== entry.version) {
        entryDiagnostics.push(pluginDiagnosticFor(
          "PLUGIN_VERSION_MISMATCH",
          `entry 需要 ${entry.pluginId}@${entry.version}，当前 manifest 为 ${manifest.version}`,
          { pluginId: entry.pluginId, stage: "version", nextStep: "选择兼容版本或更新 profile entry" }
        ));
      }
      if (!satisfiesVersion(hearthVersion, manifest.hearthCompatibility)) {
        entryDiagnostics.push(pluginDiagnosticFor(
          "HEARTH_VERSION_INCOMPATIBLE",
          `${manifest.id}@${manifest.version} 不兼容 Hearth ${hearthVersion}`,
          { pluginId: manifest.id, stage: "version", nextStep: "选择声明兼容当前 Hearth 版本的插件版本" }
        ));
      }
      if (!platformMatches(manifest, platform, arch, nodeVersion)) {
        entryDiagnostics.push(pluginDiagnosticFor(
          "PLUGIN_PLATFORM_INCOMPATIBLE",
          `${manifest.id}@${manifest.version} 不支持当前平台 ${platform}/${arch}/Node ${nodeVersion}`,
          { pluginId: manifest.id, stage: "platform", nextStep: "选择当前平台可用的插件版本" }
        ));
      }
      for (const error of validateConfig(ajv, manifest, entry.config)) {
        entryDiagnostics.push(pluginDiagnosticFor(
          "PLUGIN_CONFIG_INVALID",
          `${manifest.id} 配置无效：${error}`,
          { pluginId: manifest.id, stage: "config", nextStep: "修正插件配置后重新生成计划" }
        ));
      }
      if (entryDiagnostics.some((item) => item.severity === "error" || item.severity === "fatal")) activation = "rejected";
      if (!entry.enabled) activation = "degraded";
    }
    diagnostics.push(...entryDiagnostics);
    states.push({ entry, manifest, activation, diagnostics: entryDiagnostics });
  }

  const providerByService = new Map<string, EntryBuildState[]>();
  for (const state of states) {
    if (state.activation === "rejected" || !state.manifest) continue;
    for (const declaration of state.manifest.services.provides) {
      const list = providerByService.get(declaration.definitionId) ?? [];
      list.push(state);
      providerByService.set(declaration.definitionId, list);
    }
  }
  for (const [serviceId, providers] of providerByService) {
    if (providers.length <= 1) continue;
    diagnostics.push(pluginDiagnosticFor(
      "DUPLICATE_SERVICE_PROVIDER",
      `服务 ${serviceId} 同时由 ${providers.map((item) => item.entry.pluginId).join(", ")} 提供`,
      { stage: "provider", nextStep: "禁用重复 Provider 或使用明确的 patch replace" }
    ));
    for (const provider of providers) provider.activation = "rejected";
  }
  for (const state of states) {
    if (!state.manifest) continue;
    for (const dependency of state.manifest.services.requires) {
      if (!dependency.optional && (providerByService.get(dependency.serviceId)?.length ?? 0) === 0) {
        const diagnostic = pluginDiagnosticFor(
          "REQUIRED_SERVICE_MISSING",
          `${state.entry.pluginId} 需要服务 ${dependency.serviceId}@${dependency.versionRange}`,
          { pluginId: state.entry.pluginId, stage: "dependency", nextStep: "先启用提供该服务的插件" }
        );
        diagnostics.push(diagnostic);
        state.diagnostics.push(diagnostic);
        state.activation = "rejected";
      }
    }
  }

  const graph = buildDependencyGraph(states.filter((state) => state.manifest), providerByService);
  for (const cycle of detectCycles(graph)) {
    diagnostics.push(pluginDiagnosticFor(
      "DEPENDENCY_CYCLE",
      `插件依赖形成循环：${cycle.join(" -> ")}`,
      { stage: "dependency", details: { cycle }, nextStep: "移除其中一个硬依赖或拆分共享能力" }
    ));
    for (const id of new Set(cycle)) {
      const state = states.find((candidate) => candidate.entry.id === id);
      if (state) state.activation = "rejected";
    }
  }

  const requiredRejected = states.some((state) => state.entry.required && state.activation === "rejected");
  const activation: PluginActivationResult = requiredRejected
    ? "rejected"
    : diagnostics.some((item) => item.severity === "error" || item.severity === "fatal")
      ? "degraded"
      : states.some((state) => state.manifest?.restartRequired) ? "restart-required" : "active";

  if (activation === "rejected" || (requiredRejected && request.profile.activationPolicy.optionalFailure === "reject")) {
    return { generation: null, compiled, diagnostics, durationMs: performance.now() - start };
  }

  const generationEntries: GenerationEntryV1[] = states.map((state) => ({
    id: state.entry.id,
    pluginId: state.entry.pluginId,
    version: state.entry.version,
    enabled: state.entry.enabled,
    required: state.entry.required,
    state: state.activation === "rejected" ? "failed" : state.activation === "active" ? "pending" : "pending",
    activation: state.activation,
    source: state.entry.source,
    configHash: contentHash(state.entry.config),
    config: state.entry.config,
    patchOrigin: state.entry.patchOrigin,
    manifest: state.manifest ?? missingManifest(state.entry),
    diagnostics: state.diagnostics
  }));
  const providers: ServiceProviderRecordV1[] = [];
  for (const [serviceId, entries] of providerByService) {
    for (const state of entries) {
      if (!state.manifest || state.activation === "rejected") continue;
      const declaration = state.manifest.services.provides.find((item) => item.definitionId === serviceId);
      if (!declaration) continue;
      providers.push({
        providerId: `${state.entry.id}:${serviceId}`,
        pluginId: state.entry.pluginId,
        generationId: "",
        definitionId: serviceId,
        version: declaration.version,
        priority: declaration.priority,
        health: null
      });
    }
  }
  const contributions = {
    tools: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.tools ?? []),
    runTools: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.runTools ?? []),
    modes: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.modes ?? []),
    models: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.models ?? []),
    executors: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.executors ?? []),
    prompts: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.prompts ?? []),
    routes: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.routes ?? []),
    ui: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.ui ?? []),
    triggers: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.triggers ?? []),
    workflows: states.flatMap((state) => state.activation === "rejected" ? [] : state.manifest?.contributions.workflows ?? []),
    providers
  };
  const hash = contentHash({ profile: request.profile.name, entries: generationEntries, contributions });
  const generationId = `gen_${hash.slice(0, 20)}`;
  for (const provider of providers) provider.generationId = generationId;
  const created = (options.now ?? (() => new Date()))().toISOString();
  const generation: HearthGenerationV1 = {
    schemaVersion: 1,
    generationId,
    profileName: request.profile.name,
    contentHash: hash,
    sources: compiled.sources,
    orderedBundles: [...request.profile.orderedBundles],
    patchFiles: [...request.profile.patchFiles],
    entries: generationEntries,
    dependencyGraph: graph,
    providers,
    requiredEntries: generationEntries.filter((entry) => entry.required).map((entry) => entry.id),
    contributions,
    diagnostics,
    activation,
    createdAt: created,
    auditId: (options.auditId ?? (() => `audit_${hash.slice(0, 16)}`))()
  };
  return { generation, compiled, diagnostics, durationMs: performance.now() - start };
}

function missingManifest(entry: PluginEntryV1): HearthPluginManifestV1 {
  return {
    apiVersion: "hearth.plugin/v1",
    id: entry.pluginId,
    name: entry.pluginId,
    version: entry.version,
    description: "missing manifest",
    hearthCompatibility: ">=0.0.0",
    platform: { os: ["any"], arch: ["any"], nodeRange: ">=0.0.0" },
    source: entry.source,
    pluginType: "declarative",
    entry: null,
    services: { requires: [], optional: [], provides: [] },
    configSchema: { type: "object" },
    permissions: {
      filesystem: { read: [], write: [] },
      networkHosts: [],
      secrets: [],
      processes: false,
      buildScripts: [],
      hostCode: false,
      crossVersionOverride: null
    },
    contributions: { tools: [], runTools: [], modes: [], models: [], executors: [], prompts: [], routes: [], ui: [], triggers: [], workflows: [] },
    stateNamespace: null,
    unloadSemantics: "restart-required",
    restartRequired: true,
    riskLevel: "critical",
    build: { scripts: [], output: null, requiresBuild: false }
  };
}

export function diffGenerations(from: HearthGenerationV1 | null, to: HearthGenerationV1): import("@hearth/plugin-api").PluginGenerationDiffV1 {
  const before = new Map((from?.entries ?? []).map((entry) => [entry.id, entry]));
  const after = new Map(to.entries.map((entry) => [entry.id, entry]));
  const capabilities = (generation: HearthGenerationV1 | null) => new Set([
    ...(generation?.contributions.tools.map((item) => `tool:${item.name}`) ?? []),
    ...(generation?.contributions.models.map((item) => `model:${item.id}`) ?? []),
    ...(generation?.contributions.executors.map((item) => `executor:${item.id}`) ?? []),
    ...(generation?.contributions.prompts.map((item) => `prompt:${item.id}`) ?? []),
    ...(generation?.contributions.routes.map((item) => `route:${item.id}`) ?? []),
    ...(generation?.contributions.ui.map((item) => `ui:${item.id}`) ?? []),
    ...(generation?.contributions.triggers.map((item) => `trigger:${item.id}`) ?? []),
    ...(generation?.contributions.workflows.map((item) => `workflow:${item.id}`) ?? [])
  ]);
  const beforeCapabilities = capabilities(from);
  const afterCapabilities = capabilities(to);
  return {
    fromGenerationId: from?.generationId ?? null,
    toGenerationId: to.generationId,
    addedEntries: [...after.keys()].filter((id) => !before.has(id)).sort(),
    removedEntries: [...before.keys()].filter((id) => !after.has(id)).sort(),
    changedEntries: [...after.entries()].filter(([id, entry]) => {
      const previous = before.get(id);
      return previous && (previous.configHash !== entry.configHash || previous.version !== entry.version || previous.enabled !== entry.enabled);
    }).map(([id]) => id).sort(),
    addedCapabilities: [...afterCapabilities].filter((item) => !beforeCapabilities.has(item)).sort(),
    removedCapabilities: [...beforeCapabilities].filter((item) => !afterCapabilities.has(item)).sort(),
    diagnostics: to.diagnostics
  };
}
