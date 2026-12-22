import { createHash } from "node:crypto";
import { isAbsolute, posix } from "node:path";
import {
  UI_SLOTS,
  createEmptyManifest,
  isJsonValue,
  pluginDiagnostic,
  validatePluginManifestV1,
  type HearthPluginManifestV1,
  type JsonObject,
  type JsonValue,
  type PluginPatchOperationV1,
  type PluginChangePlanV1,
  type PluginDiagnosticV1,
  type PluginGenerationRequestV1,
  type PluginRiskLevel,
  type UiContributionV1,
  type WorkflowStepV1
} from "@hearth/plugin-api";
import { contentHash } from "@hearth/plugin-manager";

const MAX_CODE_FILES = 200;
const MAX_CODE_BYTES = 5 * 1024 * 1024;

export interface PreparedPluginPlan {
  plan: PluginChangePlanV1;
  request: PluginGenerationRequestV1;
  manifest: HearthPluginManifestV1 | null;
  generatedFiles: Array<{ path: string; content: string; sha256: string }>;
  diagnostics: PluginDiagnosticV1[];
  pendingBuilds: string[];
  approvalReasons: string[];
}

function diagnostic(
  code: string,
  message: string,
  input: {
    pluginId?: string | null;
    stage?: string;
    severity?: PluginDiagnosticV1["severity"];
    details?: JsonObject;
    nextStep?: string | null;
  } = {}
): PluginDiagnosticV1 {
  return pluginDiagnostic({
    code,
    severity: input.severity ?? "error",
    pluginId: input.pluginId ?? null,
    generationId: null,
    stage: input.stage ?? "plan",
    message,
    details: input.details ?? {},
    repairAction: null,
    nextStep: input.nextStep ?? "调用 plugin_inspect.validate_plan 修正计划后重试"
  });
}

function stableString(value: JsonValue | object): string {
  const visit = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.entries(item as Record<string, unknown>)
        .filter(([, child]) => child !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, visit(child)]));
    }
    return item;
  };
  return JSON.stringify(visit(value));
}

function generatedPluginId(planId: string): string {
  const suffix = contentHash(planId).slice(0, 20);
  return `hearth.plan.${suffix}`;
}

function isWorkflowStepKind(value: string): value is WorkflowStepV1["kind"] {
  return ["tool", "service", "agent", "condition", "transform", "delay", "notify"].includes(value);
}

function validateWorkflowSteps(steps: WorkflowStepV1[], pluginId: string | null, diagnostics: PluginDiagnosticV1[]): void {
  const ids = new Set<string>();
  for (const step of steps) {
    if (!step.id.trim() || ids.has(step.id)) {
      diagnostics.push(diagnostic("WORKFLOW_STEP_DUPLICATE", `工作流步骤 ID 重复或为空：${step.id}`, {
        pluginId,
        stage: "workflow",
        nextStep: "为每个 workflow step 设置唯一且非空的 id"
      }));
    }
    ids.add(step.id);
    if (!isWorkflowStepKind(step.kind)) {
      diagnostics.push(diagnostic("WORKFLOW_STEP_KIND_INVALID", `未知 workflow step 类型：${String(step.kind)}`, {
        pluginId,
        stage: "workflow",
        nextStep: "改用 tool/service/agent/condition/transform/delay/notify"
      }));
    }
  }
  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (!ids.has(dependency)) {
        diagnostics.push(diagnostic("WORKFLOW_DEPENDENCY_MISSING", `workflow step ${step.id} 依赖不存在的步骤 ${dependency}`, {
          pluginId,
          stage: "workflow",
          nextStep: "先声明被依赖的 workflow step"
        }));
      }
    }
  }
  const graph = new Map(steps.map((step) => [step.id, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): void => {
    if (visiting.has(id)) {
      diagnostics.push(diagnostic("WORKFLOW_DEPENDENCY_CYCLE", `workflow 依赖形成循环：${id}`, {
        pluginId,
        stage: "workflow",
        nextStep: "移除循环依赖后重新生成计划"
      }));
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of graph.get(id)?.dependsOn ?? []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  };
  for (const step of steps) visit(step.id);
}

function safeCodePath(value: string): string | null {
  if (!value || isAbsolute(value) || value.includes("\\") || /\0/.test(value)) return null;
  const normalized = posix.normalize(value);
  if (normalized === "." || normalized.startsWith("../") || normalized.includes("/../") || normalized.startsWith("/")) return null;
  if (normalized.split("/").some((part) => !part || part === "." || part === "..")) return null;
  return normalized;
}

function triggerKind(value: unknown): "cron" | "event" | "webhook" | "file-change" | "manual" {
  return ["cron", "event", "webhook", "file-change", "manual"].includes(String(value))
    ? String(value) as "cron" | "event" | "webhook" | "file-change" | "manual"
    : "manual";
}

function appendUnique<T extends { id: string }>(items: T[], additions: T[], code: string, pluginId: string, diagnostics: PluginDiagnosticV1[]): void {
  for (const item of additions) {
    if (items.some((existing) => existing.id === item.id)) {
      diagnostics.push(diagnostic(code, `贡献点 ${item.id} 已存在，计划必须声明替换而不是隐式覆盖`, {
        pluginId,
        stage: "contributions",
        nextStep: "修改新贡献 ID，或明确从旧 manifest 替换该贡献"
      }));
      continue;
    }
    items.push(item);
  }
}

function mergedManifest(plan: PluginChangePlanV1, diagnostics: PluginDiagnosticV1[]): HearthPluginManifestV1 | null {
  const needsManifest = Boolean(plan.manifest || plan.workflow || plan.trigger || plan.ui.length || plan.codeFiles.length);
  if (!needsManifest) return null;
  const synthetic = plan.manifest === null;
  const manifest = structuredClone(plan.manifest ?? createEmptyManifest(generatedPluginId(plan.planId), "Hearth generated plugin"));
  const declaredPermissions = structuredClone(manifest.permissions);
  if (synthetic) {
    manifest.description = plan.originalGoal;
    manifest.version = "0.1.0";
    manifest.pluginType = plan.codeFiles.length ? "worker" : "declarative";
    manifest.source = {
      kind: "local",
      locator: `generated:${plan.planId}`,
      integrity: null,
      resolvedSha256: null,
      commit: null,
      lockfile: null
    };
    if (plan.codeFiles.length) manifest.entry = plan.codeFiles.some((file) => file.path === "index.js") ? "index.js" : null;
    if (plan.codeFiles.length && !manifest.entry) {
      diagnostics.push(diagnostic("CODE_ENTRY_MISSING", "生成代码插件必须在 codeFiles 中提供 index.js 或 manifest.entry 指向的入口", {
        pluginId: manifest.id,
        stage: "code",
        nextStep: "提供可执行入口文件并把 manifest.entry 指向该文件"
      }));
    }
  }
  if (synthetic) manifest.permissions = structuredClone(plan.permissions);
  else if (stableString(declaredPermissions) !== stableString(plan.permissions)) {
    diagnostics.push(diagnostic("PLAN_PERMISSION_ESCALATION", "plan.permissions 与 manifest.permissions 不一致，禁止隐藏提权", {
      pluginId: manifest.id,
      stage: "permissions",
      nextStep: "让 plan.permissions 与 manifest.permissions 完全一致并重新提交审批"
    }));
  }
  manifest.riskLevel = plan.riskLevel;

  if (plan.workflow) {
    const contribution = {
      id: plan.workflow.id,
      displayName: plan.workflow.id,
      steps: structuredClone(plan.workflow.steps),
      inputSchema: { type: "object" },
      outputSchema: { type: "object" }
    };
    appendUnique(manifest.contributions.workflows, [contribution], "WORKFLOW_CONTRIBUTION_CONFLICT", manifest.id, diagnostics);
    validateWorkflowSteps(contribution.steps, manifest.id, diagnostics);
  }
  if (plan.trigger) {
    const requestedId = typeof plan.trigger.id === "string" && plan.trigger.id.trim()
      ? plan.trigger.id
      : `${plan.workflow?.id ?? "manual"}-trigger`;
    const contribution = {
      id: requestedId,
      kind: triggerKind(plan.trigger.kind),
      displayName: typeof plan.trigger.displayName === "string" ? plan.trigger.displayName : requestedId,
      configSchema: { type: "object" }
    };
    appendUnique(manifest.contributions.triggers, [contribution], "TRIGGER_CONTRIBUTION_CONFLICT", manifest.id, diagnostics);
  }
  appendUnique(manifest.contributions.ui, structuredClone(plan.ui), "UI_CONTRIBUTION_CONFLICT", manifest.id, diagnostics);

  for (const ui of plan.ui) {
    if (!(UI_SLOTS as readonly string[]).includes(ui.slot)) {
      diagnostics.push(diagnostic("UI_SLOT_UNKNOWN", `未知 UI slot：${ui.slot}`, {
        pluginId: manifest.id,
        stage: "ui",
        nextStep: `使用固定 UI_SLOTS 之一：${UI_SLOTS.join(", ")}`
      }));
    }
  }
  return manifest;
}

function generatedEntryConfig(plan: PluginChangePlanV1, existing: JsonObject | null): JsonObject {
  const config = structuredClone(existing ?? {});
  if (!plan.trigger) return config;
  const trigger = structuredClone(plan.trigger);
  if (!trigger.id) trigger.id = `${plan.workflow?.id ?? "manual"}-trigger`;
  if (!trigger.kind) trigger.kind = "manual";
  const candidates = Array.isArray((config.automation as JsonObject | undefined)?.triggers)
    ? ((config.automation as JsonObject).triggers as JsonValue[])
    : [];
  config.automation = {
    ...(config.automation && typeof config.automation === "object" && !Array.isArray(config.automation) ? config.automation : {}),
    triggers: [...candidates.filter((item) => !item || typeof item !== "object" || Array.isArray(item) || item.id !== trigger.id), trigger]
  } as JsonObject;
  return config;
}

export function preparePluginPlan(input: {
  plan: PluginChangePlanV1;
  currentRequest: PluginGenerationRequestV1;
}): PreparedPluginPlan {
  const plan = structuredClone(input.plan);
  const request = structuredClone(input.currentRequest);
  const diagnostics: PluginDiagnosticV1[] = [];
  const generatedFiles: Array<{ path: string; content: string; sha256: string }> = [];
  if (plan.schemaVersion !== 1) {
    diagnostics.push(diagnostic("INVALID_PLAN", "不支持的插件计划版本", { stage: "schema" }));
  }
  if (plan.targetProfile !== request.profile.name) {
    diagnostics.push(diagnostic("PROFILE_TARGET_MISMATCH", `计划目标 profile ${plan.targetProfile} 与当前 profile ${request.profile.name} 不一致`, {
      stage: "profile",
      details: { targetProfile: plan.targetProfile, currentProfile: request.profile.name },
      nextStep: "重新读取当前 generation，并让 targetProfile 与当前 profile 一致"
    }));
  }
  if (!plan.originalGoal.trim()) diagnostics.push(diagnostic("PLAN_GOAL_MISSING", "计划缺少 originalGoal", { stage: "plan" }));
  if (plan.codeFiles.length > MAX_CODE_FILES) {
    diagnostics.push(diagnostic("CODE_FILE_LIMIT", `codeFiles 最多 ${MAX_CODE_FILES} 个文件`, { stage: "code" }));
  }
  const seenPaths = new Set<string>();
  let totalBytes = 0;
  for (const file of plan.codeFiles) {
    const safe = safeCodePath(file.path);
    if (!safe) {
      diagnostics.push(diagnostic("CODE_PATH_ESCAPE", `代码文件路径不安全：${file.path}`, {
        stage: "code",
        nextStep: "codeFiles.path 必须是插件目录内的相对 POSIX 路径"
      }));
      continue;
    }
    if (seenPaths.has(safe)) {
      diagnostics.push(diagnostic("CODE_PATH_DUPLICATE", `代码文件路径重复：${safe}`, { stage: "code" }));
      continue;
    }
    seenPaths.add(safe);
    totalBytes += Buffer.byteLength(file.content, "utf8");
    const actual = createHash("sha256").update(file.content).digest("hex");
    const declared = typeof file.sha256 === "string" ? file.sha256.trim().toLowerCase() : "";
    if (declared && actual !== declared) {
      diagnostics.push(diagnostic("CODE_FILE_HASH_MISMATCH", `代码文件 ${safe} 的 sha256 不匹配`, {
        stage: "code",
        details: { expected: declared, actual }
      }));
      continue;
    }
    generatedFiles.push({ path: safe, content: file.content, sha256: actual });
  }
  if (totalBytes > MAX_CODE_BYTES) diagnostics.push(diagnostic("CODE_FILE_SIZE_LIMIT", `codeFiles 总大小超过 ${MAX_CODE_BYTES} bytes`, { stage: "code" }));

  const manifest = mergedManifest(plan, diagnostics);
  if (manifest) {
    const validation = validatePluginManifestV1(manifest);
    for (const code of validation.errors) {
      diagnostics.push(diagnostic(code, `生成的 manifest 校验失败：${code}`, { pluginId: manifest.id, stage: "manifest" }));
    }
    for (const secret of plan.secretReferences) {
      if (!manifest.permissions.secrets.includes(secret)) {
        diagnostics.push(diagnostic("PLAN_SECRET_UNDECLARED", `计划引用未声明的 secret：${secret}`, {
          pluginId: manifest.id,
          stage: "permissions",
          nextStep: "在 manifest.permissions.secrets 与 plan.permissions 中声明该 secret"
        }));
      }
    }
    if (plan.codeFiles.length && !["worker", "host", "ui"].includes(manifest.pluginType)) {
      diagnostics.push(diagnostic("CODE_PLUGIN_TYPE_INVALID", "包含 codeFiles 的插件必须声明为 worker、host 或 ui", {
        pluginId: manifest.id,
        stage: "code"
      }));
    }
    if (plan.codeFiles.length && manifest.entry && !seenPaths.has(manifest.entry.replaceAll("\\", "/"))) {
      diagnostics.push(diagnostic("CODE_ENTRY_MISSING", `manifest.entry 指向的文件不在 codeFiles 中：${manifest.entry}`, {
        pluginId: manifest.id,
        stage: "code"
      }));
    }
    const existingIndex = request.manifests.findIndex((item) => item.id === manifest.id);
    if (existingIndex >= 0) request.manifests[existingIndex] = manifest;
    else request.manifests.push(manifest);
    const existingEntry = request.profile.entries.find((entry) => entry.pluginId === manifest.id || entry.id === manifest.id);
    const config = generatedEntryConfig(plan, existingEntry?.config ?? null);
    if (!isJsonValue(config)) {
      diagnostics.push(diagnostic("PLAN_CONFIG_NOT_JSON", "生成的插件配置不是 JSON 值", { pluginId: manifest.id, stage: "config" }));
    }
    const entry = {
      id: existingEntry?.id ?? manifest.id,
      pluginId: manifest.id,
      version: manifest.version,
      enabled: existingEntry?.enabled ?? true,
      required: existingEntry?.required ?? plan.riskLevel === "critical",
      source: manifest.source,
      config,
      patchOrigin: `plan:${plan.planId}`
    };
    request.profile.entries = existingEntry
      ? request.profile.entries.map((item) => item.id === existingEntry.id ? entry : item)
      : [...request.profile.entries, entry];
    if (plan.patches.length) {
      request.overlays = [...(request.overlays ?? []), { layer: "user-patch", source: `plan:${plan.planId}`, operations: plan.patches }];
    }
  }

  const dependencies = new Set<string>();
  for (const dependency of plan.dependencies) {
    if (!dependency.trim() || dependency.length > 214 || /\s|[\0-\x1f]/.test(dependency) || dependency.startsWith("-")) {
      diagnostics.push(diagnostic("PLUGIN_DEPENDENCY_INVALID", `无效依赖声明：${dependency}`, {
        pluginId: manifest?.id ?? null,
        stage: "dependencies"
      }));
      continue;
    }
    dependencies.add(dependency);
  }
  if (manifest && plan.codeFiles.length) manifest.build = { ...manifest.build };

  const pendingBuilds = manifest
    ? [...new Set([...manifest.build.scripts, ...manifest.permissions.buildScripts, ...(manifest.build.requiresBuild ? ["build"] : [])])]
      .sort()
      .map((script) => `${manifest.id}@${manifest.version}:${script}`)
    : [];
  if (plan.codeFiles.length) pendingBuilds.push(`${manifest?.id ?? generatedPluginId(plan.planId)}@${manifest?.version ?? "generated"}:generated:build`);
  const approvalReasons = [
    ...(manifest?.pluginType === "host" || manifest?.permissions.hostCode ? ["HOST_CODE"] : []),
    ...(manifest?.permissions.networkHosts.length ? ["NETWORK_ACCESS"] : []),
    ...(manifest?.permissions.filesystem.write.length ? ["FILESYSTEM_WRITE"] : []),
    ...(manifest?.permissions.secrets.length ? ["SECRET_ACCESS"] : []),
    ...(pendingBuilds.length ? ["BUILD_SCRIPT"] : []),
    ...(manifest?.permissions.crossVersionOverride ? ["VERSION_OVERRIDE"] : [])
  ];
  return {
    plan,
    request,
    manifest,
    generatedFiles,
    diagnostics,
    pendingBuilds: [...new Set(pendingBuilds)],
    approvalReasons: [...new Set(approvalReasons)]
  };
}

const CREATION_DEFAULT_VERSION = "0.1.0";
/**
 * Node floor for agent-generated plugins. They run in the host process and only need the same Node
 * line Hearth already requires, so the narrow `createEmptyManifest` default must not reject them.
 */
const GENERATED_PLUGIN_NODE_RANGE = ">=22.13.0";

/** Where a creation plan is anchored: the generation it starts from and the profile it targets. */
export interface PlanTarget {
  generationId: string;
  profileName: string;
  now?: string;
}

type PermissionOverride = Partial<Omit<HearthPluginManifestV1["permissions"], "filesystem">> & {
  filesystem?: Partial<HearthPluginManifestV1["permissions"]["filesystem"]>;
};

/** The one-sentence creation request: a goal plus whichever contributions the agent can describe. */
export interface CreationPlanInput {
  goal: string;
  planId?: string;
  pluginId?: string;
  name?: string;
  description?: string;
  manifest?: Partial<HearthPluginManifestV1> | null;
  codeFiles?: Array<{ path: string; content: string; sha256?: string }>;
  ui?: UiContributionV1[];
  workflow?: { id: string; steps: WorkflowStepV1[] } | null;
  trigger?: JsonObject | null;
  patches?: PluginPatchOperationV1[];
  dependencies?: string[];
  permissions?: PermissionOverride;
  secretReferences?: string[];
  verification?: string[];
  expectedSideEffects?: string[];
  riskLevel?: PluginRiskLevel;
}

function permissionsWithDefaults(
  base: HearthPluginManifestV1["permissions"],
  override: PermissionOverride | undefined
): HearthPluginManifestV1["permissions"] {
  if (!override) return structuredClone(base);
  return {
    filesystem: { ...base.filesystem, ...(override.filesystem ?? {}) },
    networkHosts: override.networkHosts ?? base.networkHosts,
    secrets: override.secrets ?? base.secrets,
    processes: override.processes ?? base.processes,
    buildScripts: override.buildScripts ?? base.buildScripts,
    hostCode: override.hostCode ?? base.hostCode,
    crossVersionOverride: override.crossVersionOverride ?? base.crossVersionOverride
  };
}

function codePaths(codeFiles: Array<{ path: string }>): Set<string> {
  return new Set(codeFiles.map((file) => file.path.replaceAll("\\", "/")));
}

/**
 * Complete a possibly partial manifest from the creation request. The agent may send only a name and
 * a few permissions; everything else (id, version, source, type, entry, risk) gets a safe default.
 */
function manifestWithDefaults(input: {
  manifest?: Partial<HearthPluginManifestV1> | null | undefined;
  pluginId?: string | undefined;
  name?: string | undefined;
  description?: string | undefined;
  goal: string;
  planId: string;
  codeFiles: Array<{ path: string }>;
  permissions?: PermissionOverride | undefined;
  riskLevel?: PluginRiskLevel | undefined;
}): HearthPluginManifestV1 {
  const partial = input.manifest ?? {};
  const id = partial.id ?? input.pluginId ?? generatedPluginId(input.planId);
  const name = partial.name ?? input.name ?? (input.goal.slice(0, 48) || id);
  const base = createEmptyManifest(id, name);
  const paths = codePaths(input.codeFiles);
  const inferredType: HearthPluginManifestV1["pluginType"] = input.codeFiles.length ? "worker" : "declarative";
  const pluginType = partial.pluginType ?? inferredType;
  const entry = partial.entry ?? (input.codeFiles.length && paths.has("index.js") ? "index.js" : null);
  return {
    ...base,
    ...partial,
    id,
    name,
    version: partial.version ?? CREATION_DEFAULT_VERSION,
    description: partial.description || input.description || input.goal,
    pluginType,
    entry,
    source: partial.source ?? {
      kind: "local",
      locator: `generated:${input.planId}`,
      integrity: null,
      resolvedSha256: null,
      commit: null,
      lockfile: null
    },
    permissions: permissionsWithDefaults(base.permissions, input.permissions ?? partial.permissions),
    platform: partial.platform ?? { os: ["any"], arch: ["any"], nodeRange: GENERATED_PLUGIN_NODE_RANGE },
    riskLevel: input.riskLevel ?? partial.riskLevel ?? (input.codeFiles.length ? "high" : "medium"),
    build: partial.build ?? base.build,
    configSchema: partial.configSchema ?? base.configSchema,
    contributions: { ...base.contributions, ...(partial.contributions ?? {}) }
  };
}

function creationPlanId(goal: string, now: string): string {
  return `plan-${createHash("sha256").update(`${goal}\u0000${now}`).digest("hex").slice(0, 16)}`;
}

/**
 * Build a complete {@link PluginChangePlanV1} from a one-sentence request. Callers only supply the
 * goal and the contributions they actually mean; generation, profile, rollback point, permissions and
 * created-at are filled from the running host so the plan is valid on the first try.
 */
export function creationPlan(input: CreationPlanInput, target: PlanTarget): PluginChangePlanV1 {
  const goal = typeof input.goal === "string" ? input.goal.trim() : "";
  if (!goal) throw new Error("一句话创建插件需要 goal：用一句话说明要什么能力");
  const now = target.now ?? new Date().toISOString();
  const planId = typeof input.planId === "string" && input.planId.trim() ? input.planId.trim() : creationPlanId(goal, now);
  const codeFiles = (Array.isArray(input.codeFiles) ? input.codeFiles : [])
    .filter((file) => file && typeof file.path === "string" && typeof file.content === "string")
    .map((file) => ({ path: file.path, content: file.content, ...(typeof file.sha256 === "string" && file.sha256 ? { sha256: file.sha256 } : {}) }));
  const manifest = manifestWithDefaults({
    manifest: input.manifest ?? null,
    pluginId: input.pluginId,
    name: input.name,
    description: input.description,
    goal,
    planId,
    codeFiles,
    permissions: input.permissions,
    riskLevel: input.riskLevel
  });
  return {
    schemaVersion: 1,
    planId,
    originalGoal: goal,
    baseGenerationId: target.generationId,
    targetProfile: target.profileName,
    manifest,
    patches: input.patches ?? [],
    workflow: input.workflow ?? null,
    trigger: input.trigger ?? null,
    ui: input.ui ?? [],
    codeFiles,
    dependencies: input.dependencies ?? [],
    permissions: structuredClone(manifest.permissions),
    secretReferences: input.secretReferences ?? [],
    verification: input.verification ?? [],
    expectedSideEffects: input.expectedSideEffects ?? [],
    rollbackPoint: { generationId: target.generationId, packageSnapshot: null, lockfileSnapshot: null },
    riskLevel: input.riskLevel ?? manifest.riskLevel,
    requiresApproval: false,
    approvalReasons: [],
    createdAt: now
  };
}

function arrayOf<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

/**
 * Fill the fields a model commonly omits when it hands over a plan, without papering over real
 * conflicts: an explicit permission mismatch or stale generation still fails validation later.
 */
export function normalizePluginPlan(
  input: Partial<PluginChangePlanV1>,
  target: PlanTarget
): { plan: PluginChangePlanV1; filled: string[] } {
  const now = target.now ?? new Date().toISOString();
  const filled: string[] = [];
  const plan = structuredClone(input) as PluginChangePlanV1;
  const set = <K extends keyof PluginChangePlanV1>(key: K, value: PluginChangePlanV1[K] | undefined) => {
    if (plan[key] === undefined || plan[key] === null || (typeof plan[key] === "string" && plan[key].trim() === "")) {
      plan[key] = value as PluginChangePlanV1[K];
      filled.push(String(key));
    }
  };
  plan.schemaVersion = 1;
  plan.codeFiles = arrayOf<PluginChangePlanV1["codeFiles"][number]>(plan.codeFiles)
    .filter((file) => file && typeof file === "object" && typeof file.path === "string" && typeof file.content === "string");
  if (plan.manifest && typeof plan.manifest === "object") {
    plan.manifest = manifestWithDefaults({
      manifest: plan.manifest,
      pluginId: undefined,
      name: undefined,
      description: undefined,
      goal: typeof plan.originalGoal === "string" ? plan.originalGoal : "",
      planId: typeof plan.planId === "string" && plan.planId ? plan.planId : "plan-normalized",
      codeFiles: plan.codeFiles
    });
  } else {
    plan.manifest = null;
  }
  set("planId", creationPlanId(typeof plan.originalGoal === "string" ? plan.originalGoal : "plan", now));
  set("originalGoal", plan.manifest?.description || plan.manifest?.name || "一句话创建插件");
  set("baseGenerationId", target.generationId);
  set("targetProfile", target.profileName);
  set("createdAt", now);
  set("patches", []);
  set("workflow", null);
  set("trigger", null);
  set("ui", []);
  set("dependencies", []);
  set("secretReferences", []);
  set("verification", []);
  set("expectedSideEffects", []);
  set("permissions", plan.manifest ? structuredClone(plan.manifest.permissions) : permissionsWithDefaults(
    createEmptyManifest("hearth.normalized.plan").permissions,
    undefined
  ));
  set("rollbackPoint", {
    generationId: target.generationId,
    packageSnapshot: null,
    lockfileSnapshot: null
  });
  set("riskLevel", plan.manifest?.riskLevel ?? (plan.codeFiles.length ? "high" : "medium"));
  set("requiresApproval", false);
  set("approvalReasons", []);
  return { plan, filled };
}
