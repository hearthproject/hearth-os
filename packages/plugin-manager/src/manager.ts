import { randomUUID } from "node:crypto";
import {
  pluginDiagnostic,
  type HearthGenerationV1,
  type HearthPluginManifestV1,
  type HearthProfileV1,
  type PluginChangePlanV1,
  type PluginDiagnosticV1,
  type PluginGenerationRequestV1,
  type PluginInspectViewV1,
  type PluginListEntryV1,
  type PluginOperationApplication,
  type PluginOperationPhase,
  type PluginOperationV1,
  type PluginPlanValidationV1,
  type PluginRiskLevel,
  type PluginVerificationCheckV1,
  type PluginVerificationResultV1,
  type ServiceProviderRecordV1
} from "@hearth/plugin-api";
import { buildGeneration, contentHash, diffGenerations } from "./generation.ts";
import type { PluginGenerationRepository } from "./sqlite-repository.ts";

export interface PluginOperationRepository {
  save(operation: PluginOperationV1): Promise<void>;
  get(operationId: string): Promise<PluginOperationV1 | null>;
  findByClientRequestId?(clientRequestId: string): Promise<PluginOperationV1 | null>;
  list(limit?: number): Promise<PluginOperationV1[]>;
}

export class MemoryPluginOperationRepository implements PluginOperationRepository {
  private readonly operations = new Map<string, PluginOperationV1>();

  async save(operation: PluginOperationV1): Promise<void> {
    this.operations.set(operation.operationId, structuredClone(operation));
  }

  async findByClientRequestId(clientRequestId: string): Promise<PluginOperationV1 | null> {
    const operation = [...this.operations.values()]
      .filter((item) => item.clientRequestId === clientRequestId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
    return operation ? structuredClone(operation) : null;
  }

  async get(operationId: string): Promise<PluginOperationV1 | null> {
    const operation = this.operations.get(operationId);
    return operation ? structuredClone(operation) : null;
  }

  async list(limit = 100): Promise<PluginOperationV1[]> {
    return [...this.operations.values()]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, Math.max(1, limit))
      .map((operation) => structuredClone(operation));
  }
}

export type PluginOperationEventV1 =
  | { type: "plugin.operation.started"; operation: PluginOperationV1 }
  | { type: "plugin.operation.settled"; operation: PluginOperationV1 }
  | { type: "plugin.generation.changed"; oldGenerationId: string | null; generation: HearthGenerationV1 }
  | { type: "plugin.diagnostic.updated"; diagnostic: PluginDiagnosticV1 };

export interface PluginManagerOptions {
  operationRepository?: PluginOperationRepository;
  generationRepository?: PluginGenerationRepository;
  actor?: { kind: "user" | "agent" | "system"; id: string };
  now?: () => Date;
  verifyProvider?: (provider: ServiceProviderRecordV1, signal: AbortSignal) => Promise<PluginVerificationCheckV1>;
  activateGeneration?: (generation: HearthGenerationV1, signal: AbortSignal) => Promise<void>;
}

export interface ApplyPluginRequestV1 {
  request: PluginGenerationRequestV1;
  originalRequest: string;
  clientRequestId: string;
  expectedGenerationId: string | null;
  actor?: { kind: "user" | "agent" | "system"; id: string };
  approvedBuilds?: string[];
}

export interface ApplyPluginResultV1 {
  operation: PluginOperationV1;
  generation: HearthGenerationV1 | null;
}

const OPERATION_NEXT_STEPS: Record<string, string> = {
  STALE_GENERATION: "重新调用 plugin_manager.plan，使用最新 generation ID",
  INVALID_PLAN: "调用 plugin_inspect.validate_plan 修正计划",
  REQUIRED_PLUGIN_FAILED: "修复 required 插件或先禁用对应 entry",
  PACKAGE_NOT_FOUND: "检查包名、版本和 registry 后重试",
  BUILD_NOT_APPROVED: "显示 pendingBuilds 并在插件专用审批卡中批准构建",
  VERIFICATION_FAILED: "查看失败 probe，使用 rollback 恢复旧 generation",
  OPERATION_CANCELLED: "重新发起操作",
  PACKAGE_OPERATION_UNKNOWN: "检查安装 marker 恢复结果、目录哈希与 manifest，确认旧 generation 后再发起新的安装",
  PACKAGE_RECOVERY_VERIFICATION_FAILED: "检查插件目录哈希、manifest 和备份目录；修复后重新安装或使用 rollback"
};

function nextStep(code: string): string {
  return OPERATION_NEXT_STEPS[code] ?? "调用 plugin_manager.list_operations 查看详细诊断后重试";
}

function diagnostic(
  code: string,
  message: string,
  input: {
    severity?: PluginDiagnosticV1["severity"];
    pluginId?: string | null;
    generationId?: string | null;
    stage?: string;
    details?: Record<string, unknown>;
  } = {}
): PluginDiagnosticV1 {
  return pluginDiagnostic({
    code,
    severity: input.severity ?? "error",
    pluginId: input.pluginId ?? null,
    generationId: input.generationId ?? null,
    stage: input.stage ?? "manager",
    message,
    details: (input.details ?? {}) as import("@hearth/plugin-api").JsonObject,
    repairAction: null,
    nextStep: nextStep(code)
  });
}

function riskRank(risk: PluginRiskLevel): number {
  return { low: 0, medium: 1, high: 2, critical: 3 }[risk];
}

function maximumRisk(values: PluginRiskLevel[]): PluginRiskLevel {
  return values.reduce<PluginRiskLevel>((maximum, value) => riskRank(value) > riskRank(maximum) ? value : maximum, "low");
}

export class PluginManager {
  private currentGeneration: HearthGenerationV1 | null = null;
  private readonly history: HearthGenerationV1[] = [];
  private readonly repository: PluginOperationRepository;
  private readonly generationRepository: PluginGenerationRepository | null;
  private readonly eventListeners = new Set<(event: PluginOperationEventV1) => void>();
  private readonly cancelled = new Set<string>();
  private readonly now: () => Date;
  private readonly verifyProvider: PluginManagerOptions["verifyProvider"];
  private readonly activateGeneration: PluginManagerOptions["activateGeneration"];

  constructor(options: PluginManagerOptions = {}) {
    this.repository = options.operationRepository ?? new MemoryPluginOperationRepository();
    this.generationRepository = options.generationRepository ?? null;
    this.now = options.now ?? (() => new Date());
    this.verifyProvider = options.verifyProvider;
    this.activateGeneration = options.activateGeneration;
  }

  get generation(): HearthGenerationV1 | null {
    return this.currentGeneration;
  }

  async restore(): Promise<void> {
    if (!this.generationRepository) return;
    const current = await this.generationRepository.current();
    const all = current ? await this.generationRepository.list(500) : [];
    this.currentGeneration = current;
    this.history.splice(0, this.history.length, ...all
      .filter((item) => item.generationId !== current?.generationId)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
  }

  generations(): HearthGenerationV1[] {
    return this.currentGeneration ? [...this.history, this.currentGeneration] : [...this.history];
  }

  subscribe(listener: (event: PluginOperationEventV1) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  inspect(): PluginInspectViewV1 {
    const generation = this.currentGeneration;
    const plugins: PluginListEntryV1[] = (generation?.entries ?? []).map((entry) => ({
      id: entry.pluginId,
      name: entry.manifest.name,
      version: entry.version,
      description: entry.manifest.description,
      type: entry.manifest.pluginType,
      state: entry.state,
      activation: entry.activation,
      riskLevel: entry.manifest.riskLevel,
      source: entry.source,
      capabilities: [
        ...entry.manifest.contributions.tools.map((item) => `tool:${item.name}`),
        ...entry.manifest.contributions.executors.map((item) => `executor:${item.id}`),
        ...entry.manifest.contributions.prompts.map((item) => `prompt:${item.id}`),
        ...entry.manifest.contributions.routes.map((item) => `route:${item.id}`),
        ...entry.manifest.contributions.ui.map((item) => `ui:${item.id}`)
      ],
      permissions: entry.manifest.permissions,
      generationId: generation?.generationId ?? "",
      diagnostics: entry.diagnostics
    }));
    return {
      generation: {
        generationId: generation?.generationId ?? "",
        profileName: generation?.profileName ?? "",
        contentHash: generation?.contentHash ?? "",
        activation: generation?.activation ?? "rejected",
        entryCount: generation?.entries.length ?? 0,
        activeEntryCount: generation?.entries.filter((entry) => entry.activation === "active").length ?? 0,
        providerCount: generation?.providers.length ?? 0,
        toolCount: generation?.contributions.tools.length ?? 0,
        routeCount: generation?.contributions.routes.length ?? 0,
        uiCount: generation?.contributions.ui.length ?? 0,
        diagnosticCount: generation?.diagnostics.length ?? 0,
        createdAt: generation?.createdAt ?? ""
      },
      plugins,
      services: [...new Set((generation?.providers ?? []).map((provider) => provider.definitionId))].map((id) => ({
        id,
        definition: { version: generation?.providers.find((provider) => provider.definitionId === id)?.version ?? "" },
        providers: generation?.providers.filter((provider) => provider.definitionId === id) ?? []
      })),
      contributions: generation?.contributions ?? {
        tools: [], runTools: [], modes: [], models: [], executors: [], prompts: [], routes: [], ui: [], triggers: [], workflows: [], providers: []
      },
      uiSlots: [...new Set((generation?.contributions.ui ?? []).map((item) => item.slot))],
      events: ["plugin.operation.started", "plugin.operation.settled", "plugin.generation.changed", "plugin.diagnostic.updated"],
      diagnostics: generation?.diagnostics ?? []
    };
  }

  async plan(input: Omit<ApplyPluginRequestV1, "approvedBuilds">): Promise<{ operation: PluginOperationV1; generation: HearthGenerationV1 | null; durationMs: number }> {
    const replay = await this.repository.findByClientRequestId?.(input.clientRequestId);
    if (replay) {
      const built = buildGeneration(input.request, { now: this.now });
      return { operation: replay, generation: built.generation, durationMs: built.durationMs };
    }
    if (input.expectedGenerationId !== (this.currentGeneration?.generationId ?? null)) {
      const operation = this.createOperation(input, "plan", null);
      const error = diagnostic("STALE_GENERATION", "计划基于过期 generation", {
        generationId: input.expectedGenerationId,
        details: { expected: input.expectedGenerationId, actual: this.currentGeneration?.generationId ?? null }
      });
      operation.phase = "settled";
      operation.application = "failed";
      operation.error = error;
      operation.warnings.push(error);
      operation.settledAt = this.now().toISOString();
      operation.updatedAt = operation.settledAt;
      await this.repository.save(operation);
      this.emit({ type: "plugin.operation.settled", operation });
      return { operation, generation: null, durationMs: 0 };
    }
    const operation = this.createOperation(input, "plan", input.request.profile.name);
    await this.repository.save(operation);
    this.emit({ type: "plugin.operation.started", operation });
    const built = buildGeneration(input.request, { now: this.now });
    operation.changed = built.diagnostics.length ? [`${built.diagnostics.length} diagnostics`] : [`${built.generation?.entries.length ?? 0} entries`];
    operation.phase = "settled";
    operation.application = built.generation ? "applied" : "failed";
    operation.error = built.diagnostics.find((item) => item.severity === "error" || item.severity === "fatal") ?? null;
    operation.warnings = built.diagnostics.filter((item) => item !== operation.error);
    operation.diff = built.generation ? diffGenerations(this.currentGeneration, built.generation) : null;
    operation.settledAt = this.now().toISOString();
    operation.updatedAt = operation.settledAt;
    await this.repository.save(operation);
    this.emit({ type: "plugin.operation.settled", operation });
    return { operation, generation: built.generation, durationMs: built.durationMs };
  }

  async beginOperation(
    input: Omit<ApplyPluginRequestV1, "approvedBuilds">,
    stage = "apply"
  ): Promise<PluginOperationV1> {
    const replay = await this.repository.findByClientRequestId?.(input.clientRequestId);
    if (replay) return replay;
    const operation = this.createOperation(input, stage, input.request.profile.name);
    await this.repository.save(operation);
    this.emit({ type: "plugin.operation.started", operation });
    return operation;
  }

  async saveOperation(operation: PluginOperationV1, emitSettled = false): Promise<void> {
    await this.repository.save(operation);
    if (emitSettled && (operation.phase === "settled" || operation.phase === "unknown")) {
      this.emit({ type: "plugin.operation.settled", operation });
    }
  }

  async markOperationUnknown(operationId: string, error: PluginDiagnosticV1): Promise<PluginOperationV1 | null> {
    const operation = await this.repository.get(operationId);
    if (!operation) return null;
    operation.phase = "unknown";
    operation.stage = "package-recovery";
    operation.error = error;
    if (!operation.warnings.some((item) => item.code === error.code)) operation.warnings.push(error);
    operation.settledAt = null;
    operation.updatedAt = this.now().toISOString();
    await this.repository.save(operation);
    this.emit({ type: "plugin.operation.settled", operation });
    return operation;
  }

  async apply(input: ApplyPluginRequestV1): Promise<ApplyPluginResultV1> {
    const replay = await this.repository.findByClientRequestId?.(input.clientRequestId);
    if (replay) {
      const generation = replay.newGenerationId
        ? this.generations().find((item) => item.generationId === replay.newGenerationId) ?? null
        : null;
      return { operation: replay, generation };
    }
    if (this.cancelled.has(input.clientRequestId)) {
      const operation = await this.failOperation(input, diagnostic("OPERATION_CANCELLED", "插件操作已取消"), "cancelled");
      return { operation, generation: null };
    }
    if (input.expectedGenerationId !== (this.currentGeneration?.generationId ?? null)) {
      const operation = await this.failOperation(
        input,
        diagnostic("STALE_GENERATION", "generation 已变化，拒绝覆盖更新状态", {
          generationId: input.expectedGenerationId,
          details: { expected: input.expectedGenerationId, actual: this.currentGeneration?.generationId ?? null }
        }),
        "failed"
      );
      return { operation, generation: null };
    }
    const operation = this.createOperation(input, "apply", input.request.profile.name);
    operation.approvedBuilds = [...(input.approvedBuilds ?? [])];
    operation.pendingBuilds = requestedBuildIds(input.request);
    const missingBuilds = operation.pendingBuilds.filter((item) => !operation.approvedBuilds.includes(item));
    if (missingBuilds.length > 0) {
      operation.phase = "settled";
      operation.application = "failed";
      operation.error = diagnostic("BUILD_NOT_APPROVED", "插件构建脚本需要显式批准", {
        stage: "build-approval",
        details: { pendingBuilds: missingBuilds }
      });
      operation.warnings.push(operation.error);
      operation.settledAt = this.now().toISOString();
      operation.updatedAt = operation.settledAt;
      await this.repository.save(operation);
      this.emit({ type: "plugin.operation.settled", operation });
      return { operation, generation: null };
    }
    await this.repository.save(operation);
    this.emit({ type: "plugin.operation.started", operation });
    const built = buildGeneration(input.request, { now: this.now });
    operation.diff = built.generation ? diffGenerations(this.currentGeneration, built.generation) : null;
    operation.changed = [
      ...(operation.diff?.addedEntries ?? []).map((id) => `+${id}`),
      ...(operation.diff?.removedEntries ?? []).map((id) => `-${id}`),
      ...(operation.diff?.changedEntries ?? []).map((id) => `~${id}`)
    ];
    if (!built.generation) {
      const error = built.diagnostics.find((item) => item.severity === "error" || item.severity === "fatal")
        ?? diagnostic("REQUIRED_PLUGIN_FAILED", "候选 generation 构建失败", { stage: "generation" });
      operation.phase = "settled";
      operation.application = "failed";
      operation.error = error;
      operation.warnings = built.diagnostics;
      operation.settledAt = this.now().toISOString();
      operation.updatedAt = operation.settledAt;
      await this.repository.save(operation);
      this.emit({ type: "plugin.operation.settled", operation });
      return { operation, generation: null };
    }
    if (built.generation.activation === "restart-required") {
      operation.phase = "settled";
      operation.application = "restart-required";
      operation.restartReason = "插件包含宿主代码或需要重启的 unload semantics";
      operation.newGenerationId = built.generation.generationId;
      if (this.generationRepository) await this.generationRepository.save(built.generation);
      operation.warnings = built.generation.diagnostics;
      operation.settledAt = this.now().toISOString();
      operation.updatedAt = operation.settledAt;
      await this.repository.save(operation);
      this.emit({ type: "plugin.operation.settled", operation });
      return { operation, generation: null };
    }
    const checks: PluginVerificationCheckV1[] = [];
    const abort = new AbortController();
    for (const provider of built.generation.providers) {
      if (!this.verifyProvider) {
        checks.push({ id: `provider:${provider.definitionId}`, status: "skipped", elapsedMs: 0, message: "没有配置 Provider probe" });
        continue;
      }
      const started = performance.now();
      try {
        const check = await this.verifyProvider(provider, abort.signal);
        checks.push({ ...check, elapsedMs: check.elapsedMs || performance.now() - started });
      } catch (error) {
        checks.push({
          id: `provider:${provider.definitionId}`,
          status: "failed",
          elapsedMs: performance.now() - started,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    }
    const verification: PluginVerificationResultV1 = {
      ok: !checks.some((check) => check.status === "failed"),
      checks,
      probedAt: this.now().toISOString()
    };
    operation.verification = verification;
    if (verification.ok && this.activateGeneration) {
      const activationStarted = performance.now();
      try {
        await this.activateGeneration(built.generation, abort.signal);
        checks.push({ id: "generation:activation", status: "passed", elapsedMs: performance.now() - activationStarted, message: "候选 generation 已激活" });
      } catch (error) {
        checks.push({
          id: "generation:activation",
          status: "failed",
          elapsedMs: performance.now() - activationStarted,
          message: error instanceof Error ? error.message : String(error)
        });
        verification.ok = false;
      }
      verification.probedAt = this.now().toISOString();
    }
    if (!verification.ok) {
      operation.phase = "settled";
      operation.application = "failed";
      operation.error = diagnostic("VERIFICATION_FAILED", "插件真实能力 probe 失败", {
        stage: "verification",
        details: { checks: checks.filter((check) => check.status === "failed") }
      });
      operation.warnings = built.generation.diagnostics;
      operation.settledAt = this.now().toISOString();
      operation.updatedAt = operation.settledAt;
      await this.repository.save(operation);
      this.emit({ type: "plugin.operation.settled", operation });
      return { operation, generation: null };
    }
    const oldGenerationId = this.currentGeneration?.generationId ?? null;
    if (this.currentGeneration) this.history.push(this.currentGeneration);
    if (this.generationRepository) {
      await this.generationRepository.save(built.generation);
      await this.generationRepository.setCurrent(built.generation.generationId);
    }
    this.currentGeneration = built.generation;
    operation.phase = "settled";
    operation.application = "applied";
    operation.oldGenerationId = oldGenerationId;
    operation.newGenerationId = built.generation.generationId;
    operation.warnings = built.generation.diagnostics;
    operation.settledAt = operation.newGenerationId ? this.now().toISOString() : null;
    operation.updatedAt = operation.settledAt ?? operation.createdAt;
    await this.repository.save(operation);
    this.emit({ type: "plugin.generation.changed", oldGenerationId, generation: built.generation });
    this.emit({ type: "plugin.operation.settled", operation });
    return { operation, generation: built.generation };
  }

  async cancel(operationId: string): Promise<PluginOperationV1 | null> {
    this.cancelled.add(operationId);
    const current = await this.repository.get(operationId);
    if (!current) return null;
    this.cancelled.add(current.clientRequestId);
    if (current.phase !== "settled") {
      current.phase = "settled";
      current.application = "cancelled";
      current.error = diagnostic("OPERATION_CANCELLED", "插件操作已取消");
      current.settledAt = this.now().toISOString();
      current.updatedAt = current.settledAt;
      await this.repository.save(current);
      this.emit({ type: "plugin.operation.settled", operation: current });
    }
    return current;
  }

  async rollback(operationId: string, clientRequestId: string): Promise<ApplyPluginResultV1> {
    const target = this.history.at(-1);
    const operation = this.createOperation({
      request: {
        profile: {
          schemaVersion: 1,
          name: "rollback",
          orderedBundles: [],
          entries: [],
          patchFiles: [],
          activationPolicy: { timeoutMs: 30_000, packageTimeoutMs: 600_000, optionalFailure: "continue", drainGraceMs: 60_000 }
        },
        manifests: [],
        bundles: []
      },
      originalRequest: `rollback ${operationId}`,
      clientRequestId,
      expectedGenerationId: this.currentGeneration?.generationId ?? null
    }, "rollback", target?.generationId ?? null);
    this.emit({ type: "plugin.operation.started", operation });
    if (!target) {
      operation.phase = "settled";
      operation.application = "failed";
      operation.error = diagnostic("ROLLBACK_UNAVAILABLE", "没有可恢复的旧 generation");
      operation.settledAt = this.now().toISOString();
      operation.updatedAt = operation.settledAt;
      operation.rollback = { attempted: true, ok: false, restoredGenerationId: null, restoredLockfile: false, message: "没有旧 generation" };
      await this.repository.save(operation);
      this.emit({ type: "plugin.operation.settled", operation });
      return { operation, generation: null };
    }
    if (this.activateGeneration) {
      const controller = new AbortController();
      try {
        await this.activateGeneration(target, controller.signal);
      } catch (error) {
        operation.phase = "settled";
        operation.application = "failed";
        operation.error = diagnostic("ACTIVATION_FAILED", error instanceof Error ? error.message : String(error), { stage: "rollback-activation" });
        operation.settledAt = this.now().toISOString();
        operation.updatedAt = operation.settledAt;
        await this.repository.save(operation);
        this.emit({ type: "plugin.operation.settled", operation });
        return { operation, generation: null };
      }
    }
    const previous = this.currentGeneration;
    this.currentGeneration = target;
    if (this.generationRepository) await this.generationRepository.setCurrent(target.generationId);
    this.history.pop();
    operation.phase = "settled";
    operation.application = "applied";
    operation.oldGenerationId = previous?.generationId ?? null;
    operation.newGenerationId = target.generationId;
    operation.rollback = { attempted: true, ok: true, restoredGenerationId: target.generationId, restoredLockfile: false, message: "已恢复旧 generation" };
    operation.settledAt = this.now().toISOString();
    operation.updatedAt = operation.settledAt;
    await this.repository.save(operation);
    this.emit({ type: "plugin.generation.changed", oldGenerationId: previous?.generationId ?? null, generation: target });
    this.emit({ type: "plugin.operation.settled", operation });
    return { operation, generation: target };
  }

  async operation(operationId: string): Promise<PluginOperationV1 | null> {
    return this.repository.get(operationId);
  }

  async operations(limit = 100): Promise<PluginOperationV1[]> {
    return this.repository.list(limit);
  }

  validatePlan(plan: PluginChangePlanV1, manifests: HearthPluginManifestV1[], currentProfile: HearthProfileV1, bundles: PluginGenerationRequestV1["bundles"]): PluginPlanValidationV1 {
    const diagnostics: PluginDiagnosticV1[] = [];
    if (plan.schemaVersion !== 1) diagnostics.push(diagnostic("INVALID_PLAN", "不支持的插件计划版本", { stage: "plan" }));
    if (plan.baseGenerationId !== (this.currentGeneration?.generationId ?? "")) {
      diagnostics.push(diagnostic("STALE_GENERATION", "计划 baseGeneration 已过期", {
        details: { expected: plan.baseGenerationId, actual: this.currentGeneration?.generationId ?? null }
      }));
    }
    if (plan.manifest) {
      const known = manifests.some((manifest) => manifest.id === plan.manifest?.id);
      if (!known) manifests = [...manifests, plan.manifest];
    }
    const entries = [...currentProfile.entries];
    if (plan.manifest) {
      entries.push({
        id: plan.manifest.id,
        pluginId: plan.manifest.id,
        version: plan.manifest.version,
        enabled: true,
        required: plan.riskLevel === "critical",
        source: plan.manifest.source,
        config: {},
        patchOrigin: `plan:${plan.planId}`
      });
    }
    const built = buildGeneration({
      profile: { ...currentProfile, entries },
      manifests,
      bundles,
      overlays: [{ layer: "user-patch", source: `plan:${plan.planId}`, operations: plan.patches }]
    });
    diagnostics.push(...built.diagnostics);
    const pendingBuilds = [...new Set([
      ...(plan.manifest?.permissions.buildScripts.map((script) => `${plan.manifest?.id}@${plan.manifest?.version}:${script}`) ?? []),
      ...(plan.codeFiles.length > 0 ? [`${plan.manifest?.id ?? plan.planId}@generated:build`] : [])
    ])];
    const approvalReasons = [
      ...(plan.manifest?.pluginType === "host" ? ["HOST_CODE"] : []),
      ...(plan.manifest?.permissions.networkHosts.length ? ["NETWORK_ACCESS"] : []),
      ...(plan.manifest?.permissions.filesystem.write.length ? ["FILESYSTEM_WRITE"] : []),
      ...(plan.manifest?.permissions.secrets.length ? ["SECRET_ACCESS"] : []),
      ...(pendingBuilds.length ? ["BUILD_SCRIPT"] : []),
      ...(plan.manifest?.permissions.crossVersionOverride ? ["VERSION_OVERRIDE"] : [])
    ];
    const riskLevel = maximumRisk([
      plan.riskLevel,
      ...(plan.manifest ? [plan.manifest.riskLevel] : []),
      approvalReasons.includes("HOST_CODE") ? "critical" : "low"
    ]);
    return {
      ok: diagnostics.every((item) => item.severity === "info" || item.severity === "warning") && built.generation !== null,
      diagnostics,
      pendingBuilds,
      approvalReasons,
      riskLevel,
      diff: built.generation
        ? diffGenerations(this.currentGeneration, built.generation)
        : {
            fromGenerationId: this.currentGeneration?.generationId ?? null,
            toGenerationId: null,
            addedEntries: [],
            removedEntries: [],
            changedEntries: [],
            addedCapabilities: [],
            removedCapabilities: [],
            diagnostics
          }
    };
  }

  private createOperation(input: Omit<ApplyPluginRequestV1, "approvedBuilds">, stage: string, targetId: string | null): PluginOperationV1 {
    const now = this.now().toISOString();
    return {
      schemaVersion: 1,
      operationId: `pop_${randomUUID()}`,
      clientRequestId: input.clientRequestId,
      originalRequest: input.originalRequest,
      actor: input.actor ?? { kind: "user", id: "local-user" },
      taskId: null,
      phase: "started" as PluginOperationPhase,
      application: null as PluginOperationApplication | null,
      stage,
      target: { kind: "profile", id: targetId ?? input.request.profile.name, version: null },
      expectedGenerationId: input.expectedGenerationId,
      oldGenerationId: this.currentGeneration?.generationId ?? null,
      newGenerationId: null,
      changed: [],
      restartReason: null,
      error: null,
      warnings: [],
      packageResult: null,
      bundle: null,
      version: null,
      pendingBuilds: [],
      approvedBuilds: [],
      registries: [],
      verification: null,
      rollback: null,
      diff: null,
      logPath: null,
      createdAt: now,
      settledAt: null,
      updatedAt: now
    };
  }

  private async failOperation(input: ApplyPluginRequestV1, error: PluginDiagnosticV1, application: PluginOperationApplication): Promise<PluginOperationV1> {
    const operation = this.createOperation(input, "apply", input.request.profile.name);
    operation.phase = "settled";
    operation.application = application;
    operation.error = error;
    operation.warnings.push(error);
    operation.settledAt = this.now().toISOString();
    operation.updatedAt = operation.settledAt;
    await this.repository.save(operation);
    this.emit({ type: "plugin.operation.settled", operation });
    return operation;
  }

  private emit(event: PluginOperationEventV1): void {
    for (const listener of this.eventListeners) listener(event);
  }
}

function requestedBuildIds(request: PluginGenerationRequestV1): string[] {
  const result = new Set<string>();
  for (const manifest of request.manifests) {
    const scripts = new Set([...manifest.build.scripts, ...manifest.permissions.buildScripts]);
    if (manifest.build.requiresBuild) scripts.add("build");
    for (const script of scripts) result.add(`${manifest.id}@${manifest.version}:${script}`);
  }
  return [...result].sort();
}

export function createPluginChangePlan(input: {
  originalGoal: string;
  baseGenerationId: string;
  targetProfile: string;
  manifest?: HearthPluginManifestV1 | null;
  riskLevel?: PluginRiskLevel;
  now?: () => Date;
}): PluginChangePlanV1 {
  const planId = `plan_${contentHash({ goal: input.originalGoal, base: input.baseGenerationId }).slice(0, 20)}`;
  return {
    schemaVersion: 1,
    planId,
    originalGoal: input.originalGoal,
    baseGenerationId: input.baseGenerationId,
    targetProfile: input.targetProfile,
    manifest: input.manifest ?? null,
    patches: [],
    workflow: null,
    trigger: null,
    ui: [],
    codeFiles: [],
    dependencies: [],
    permissions: input.manifest?.permissions ?? {
      filesystem: { read: [], write: [] }, networkHosts: [], secrets: [], processes: false, buildScripts: [], hostCode: false, crossVersionOverride: null
    },
    secretReferences: [],
    verification: [],
    expectedSideEffects: [],
    rollbackPoint: { generationId: input.baseGenerationId, packageSnapshot: null, lockfileSnapshot: null },
    riskLevel: input.riskLevel ?? input.manifest?.riskLevel ?? "low",
    requiresApproval: Boolean(input.manifest && riskRank(input.manifest.riskLevel) >= riskRank("high")),
    approvalReasons: input.manifest?.permissions.hostCode ? ["HOST_CODE"] : [],
    createdAt: (input.now ?? (() => new Date()))().toISOString()
  };
}
