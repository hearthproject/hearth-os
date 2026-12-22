import { randomUUID } from "node:crypto";
import type {
  AgentTool,
  AgentToolContext,
  AgentToolResult
} from "@hearth/agent-runtime";
import type {
  CapabilityMode,
  HearthPluginManifestV1,
  ModeContributionV1,
  PluginChangePlanV1,
  PluginGenerationRequestV1,
  PromptSectionContributionV1,
  RunSurfaceV1
} from "@hearth/plugin-api";
import { diffGenerations } from "@hearth/plugin-manager";
import { StaleGenerationError, type PluginHost } from "./plugin-host.ts";
import { creationPlan, normalizePluginPlan, type CreationPlanInput } from "./plugin-plan.ts";
import { agentToolForContribution } from "./plugin-tool-bridge.ts";

const PLUGIN_INSPECT_ACTIONS = [
  "list_capabilities",
  "get_plugin",
  "get_service",
  "get_generation",
  "diff",
  "validate_plan"
] as const;

const PLUGIN_MANAGER_ACTIONS = [
  "list",
  "plan",
  "apply_plan",
  "install_bundle",
  "enable",
  "disable",
  "remove",
  "probe",
  "cancel",
  "rollback",
  "list_operations"
] as const;

const PLUGIN_HIGH_RISK_ACTIONS = new Set<string>([
  "apply_plan",
  "install_bundle",
  "enable",
  "disable",
  "remove",
  "rollback"
]);

export function isPluginHighRiskAction(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return PLUGIN_HIGH_RISK_ACTIONS.has(String((value as Record<string, unknown>).action ?? ""));
}

function objectInput(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function jsonResult(value: unknown, isError = false): AgentToolResult {
  return {
    content: JSON.stringify(value, null, 2),
    isError
  };
}

function failure(error: unknown): AgentToolResult {
  return jsonResult({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(error && typeof error === "object" && "code" in error ? { code: String((error as { code: unknown }).code) } : {}),
    ...(error && typeof error === "object" && "details" in error ? { details: (error as { details: unknown }).details } : {})
  }, true);
}

function clientRequestId(context: AgentToolContext, input: Record<string, unknown>): string {
  const requested = typeof input.clientRequestId === "string" ? input.clientRequestId.trim() : "";
  return requested || `plugin:${context.taskId ?? "unknown"}:${randomUUID()}`;
}

function expectedGenerationId(host: PluginHost, input: Record<string, unknown>, pinnedGenerationId: string | null): string {
  const requested = typeof input.expectedGenerationId === "string" ? input.expectedGenerationId.trim() : "";
  return requested || pinnedGenerationId || host.generationId || "";
}

function generationForTask(host: PluginHost, taskGenerationId: string | undefined | null): string | null {
  return taskGenerationId || host.generationId;
}

function generationById(host: PluginHost, generationId: string | null) {
  if (!generationId) return host.generation;
  if (generationId === host.generationId) return host.generation;
  return host.manager.generations().find((item) => item.generationId === generationId) ?? null;
}

function inspectSummary(host: PluginHost, generationId: string | null) {
  const capability = host.capabilitiesFor(generationId);
  const generation = generationById(host, generationId);
  return {
    generationId,
    profile: generation?.profileName ?? host.currentRequest.profile.name,
    activation: generation?.activation ?? null,
    entries: generation?.entries.map((entry) => ({
      id: entry.id,
      pluginId: entry.pluginId,
      version: entry.version,
      state: entry.state,
      activation: entry.activation,
      required: entry.required,
      enabled: entry.enabled,
      riskLevel: entry.manifest.riskLevel,
      type: entry.manifest.pluginType
    })) ?? [],
    tools: capability.tools.map((tool) => tool.descriptor),
    models: generation?.contributions.models ?? [],
    executors: generation?.contributions.executors ?? [],
    prompts: generation?.contributions.prompts ?? [],
    routes: capability.routes.map(({ handler: _handler, ...route }) => route),
    triggers: capability.triggers.map(({ dryRun: _dryRun, ...trigger }) => trigger),
    workflows: capability.workflows.map(({ run: _run, ...workflow }) => workflow),
    ui: capability.ui,
    providers: capability.providers,
    diagnostics: generation?.diagnostics ?? []
  };
}

function planFrom(input: unknown): PluginChangePlanV1 {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("缺少 PluginChangePlanV1");
  const plan = input as PluginChangePlanV1;
  if (plan.schemaVersion !== 1) throw new Error("插件计划 schemaVersion 必须为 1");
  return plan;
}

export function createPluginInspectTool(host: PluginHost, generationId: string | null): AgentTool {
  return {
    definition: {
      name: "plugin_inspect",
      description: "只读检查 Hearth 当前或任务固定 generation 的真实插件、服务、贡献点、诊断与 generation 差异。修改插件前必须先调用 list_capabilities 和 get_generation。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...PLUGIN_INSPECT_ACTIONS] },
          pluginId: { type: "string" },
          serviceId: { type: "string" },
          generationId: { type: "string" },
          toGenerationId: { type: "string" },
          plan: { type: "object" }
        },
        required: ["action"],
        additionalProperties: false
      },
      executionMode: "parallel",
      effect: "read",
      idempotency: "idempotent",
      resources: [],
      approval: "never",
      audited: true
    },
    async execute(input): Promise<AgentToolResult> {
      try {
        const args = objectInput(input);
        const action = String(args.action ?? "");
        switch (action) {
          case "list_capabilities": return jsonResult(inspectSummary(host, generationId));
          case "get_generation": {
            const id = typeof args.generationId === "string" ? args.generationId : generationId;
            return jsonResult(generationById(host, id));
          }
          case "get_plugin": {
            const pluginId = String(args.pluginId ?? "");
            const id = typeof args.generationId === "string" ? args.generationId : generationId;
            const entry = generationById(host, id)?.entries.find((item) => item.pluginId === pluginId || item.id === pluginId) ?? null;
            return jsonResult(entry);
          }
          case "get_service": {
            const serviceId = String(args.serviceId ?? "");
            const id = typeof args.generationId === "string" ? args.generationId : generationId;
            const definition = host.runtimeForGeneration(id)?.serviceDefinition(serviceId) ?? null;
            const providers = host.capabilitiesFor(id).providers.filter((item) => item.definitionId === serviceId);
            return jsonResult({ serviceId, definition, providers });
          }
          case "diff": {
            const fromId = typeof args.generationId === "string" ? args.generationId : generationId;
            const from = generationById(host, fromId) ?? host.generation;
            const toId = typeof args.toGenerationId === "string" ? args.toGenerationId : host.generationId;
            const to = generationById(host, toId) ?? host.generation;
            return jsonResult(from && to ? diffGenerations(from, to) : null);
          }
          case "validate_plan": {
            const plan = planFrom(args.plan);
            return jsonResult(host.validatePlan(plan));
          }
          default: throw new Error(`未知 plugin_inspect 动作：${action}`);
        }
      } catch (error) {
        return failure(error);
      }
    }
  };
}

export function createPluginManagerTool(host: PluginHost, generationId: string | null): AgentTool {
  return {
    definition: {
      name: "plugin_manager",
      description: "安装、启用、禁用、规划、应用、探测、取消和回滚 Hearth 插件。先调用 plugin_inspect 获取真实接口。高风险插件代码、构建脚本、权限与宿主代码会触发插件专用审批。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...PLUGIN_MANAGER_ACTIONS] },
          pluginId: { type: "string" },
          planId: { type: "string" },
          operationId: { type: "string" },
          clientRequestId: { type: "string" },
          expectedGenerationId: { type: "string" },
          plan: { type: "object" },
          request: { type: "object" },
          originalRequest: { type: "string" },
          source: { type: "object" },
          approvedBuilds: { type: "array", items: { type: "string" } }
        },
        required: ["action"],
        additionalProperties: false
      },
      executionMode: "sequential",
      effectForArgs: (value) => isPluginHighRiskAction(value) ? "external_write" : "read",
      idempotency: "non-idempotent",
      resources: ["task"],
      approval: "on-write",
      audited: true
    },
    async execute(input, context): Promise<AgentToolResult> {
      try {
        const args = objectInput(input);
        const action = String(args.action ?? "");
        const expected = expectedGenerationId(host, args, generationId);
        const actor = { kind: "agent" as const, id: "customizer" };
        const approvedBuilds = Array.isArray(args.approvedBuilds) ? args.approvedBuilds.filter((item): item is string => typeof item === "string") : [];
        switch (action) {
          case "list": return jsonResult(host.inspect());
          case "list_operations": return jsonResult({ operations: await host.operationsList(100) });
          case "plan": {
            if (args.plan) {
              const plan = planFrom(args.plan);
              const validation = host.validatePlan(plan);
              if (validation.ok) await host.savePlan(plan);
              return jsonResult({ plan, validation }, !validation.ok);
            }
            if (args.request) {
              const result = await host.plan({
                request: args.request as PluginGenerationRequestV1,
                originalRequest: String(args.originalRequest ?? "Agent plugin plan"),
                clientRequestId: clientRequestId(context, args),
                expectedGenerationId: expected || null,
                actor
              });
              return jsonResult(result, result.operation.application === "failed");
            }
            throw new Error("plan 动作需要 plan 或 request");
          }
          case "apply_plan": {
            const plan = args.plan ? planFrom(args.plan) : args.planId ? await host.plans.get(String(args.planId)) : null;
            if (!plan) throw new Error("apply_plan 需要有效 plan 或 planId");
            const result = await host.applyPlan(plan, {
              clientRequestId: clientRequestId(context, args),
              expectedGenerationId: expected,
              approvedBuilds,
              actor
            });
            return jsonResult(result, !result.generation);
          }
          case "install_bundle": {
            const source = objectInput(args.source);
            const result = await host.install({
              kind: String(source.kind ?? args.kind ?? "") as "npm" | "git" | "tarball" | "local",
              locator: String(source.locator ?? args.locator ?? ""),
              ...(typeof source.version === "string" ? { version: source.version } : {}),
              ...(typeof source.packageName === "string" ? { packageName: source.packageName } : {}),
              approvedBuilds,
              clientRequestId: clientRequestId(context, args),
              expectedGenerationId: expected,
              originalRequest: String(args.originalRequest ?? `Agent install ${String(source.locator ?? args.locator ?? "")}`),
              actor,
              signal: context.signal
            });
            return jsonResult(result, !result.generation);
          }
          case "enable":
          case "disable":
          case "remove": {
            const pluginId = String(args.pluginId ?? "");
            const id = typeof args.generationId === "string" ? args.generationId : generationId;
            if (!pluginId) throw new Error(`${action} 需要 pluginId`);
            const mutation = { clientRequestId: clientRequestId(context, args), expectedGenerationId: expected };
            const result = action === "enable" ? await host.enable(pluginId, mutation)
              : action === "disable" ? await host.disable(pluginId, mutation)
                : await host.remove(pluginId, mutation);
            return jsonResult(result, !result.generation);
          }
          case "probe": {
            if (expected !== (host.generationId ?? "")) throw new StaleGenerationError(expected, host.generationId);
            return jsonResult(await host.probe(String(args.pluginId ?? "")));
          }
          case "cancel": return jsonResult(await host.cancel(String(args.operationId ?? "")));
          case "rollback": return jsonResult(await host.rollback(String(args.operationId ?? ""), clientRequestId(context, args)));
          default: throw new Error(`未知 plugin_manager 动作：${action}`);
        }
      } catch (error) {
        return failure(error);
      }
    }
  };
}

function creationInputFromArgs(args: Record<string, unknown>): CreationPlanInput {
  const records = (value: unknown): Array<Record<string, unknown>> => Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item))
    : [];
  const strings = (value: unknown): string[] => Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
  const object = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const manifest = object(args.manifest);
  const workflow = object(args.workflow);
  const trigger = object(args.trigger);
  const permissions = object(args.permissions);
  return {
    goal: typeof args.goal === "string" ? args.goal : "",
    ...(typeof args.planId === "string" && args.planId ? { planId: args.planId } : {}),
    ...(typeof args.pluginId === "string" && args.pluginId ? { pluginId: args.pluginId } : {}),
    ...(typeof args.name === "string" && args.name ? { name: args.name } : {}),
    ...(typeof args.description === "string" && args.description ? { description: args.description } : {}),
    ...(manifest ? { manifest: manifest as Partial<HearthPluginManifestV1> } : {}),
    codeFiles: records(args.codeFiles).map((file) => ({
      path: typeof file.path === "string" ? file.path : "",
      content: typeof file.content === "string" ? file.content : "",
      ...(typeof file.sha256 === "string" && file.sha256 ? { sha256: file.sha256 } : {})
    })),
    ...(Array.isArray(args.ui) ? { ui: records(args.ui) as unknown as NonNullable<CreationPlanInput["ui"]> } : {}),
    ...(workflow ? { workflow: workflow as unknown as NonNullable<CreationPlanInput["workflow"]> } : {}),
    ...(trigger ? { trigger: trigger as unknown as NonNullable<CreationPlanInput["trigger"]> } : {}),
    ...(Array.isArray(args.patches) ? { patches: records(args.patches) as unknown as NonNullable<CreationPlanInput["patches"]> } : {}),
    ...(Array.isArray(args.dependencies) ? { dependencies: strings(args.dependencies) } : {}),
    ...(permissions ? { permissions: permissions as unknown as NonNullable<CreationPlanInput["permissions"]> } : {}),
    ...(Array.isArray(args.secretReferences) ? { secretReferences: strings(args.secretReferences) } : {}),
    ...(Array.isArray(args.verification) ? { verification: strings(args.verification) } : {})
  };
}

export function createPluginCustomizerTool(host: PluginHost, generationId: string | null): AgentTool {
  return {
    definition: {
      name: "plugin_customize",
      description: "创造模式的插件改造工具。action=create 用一句话创建能力：只需 goal，宿主自动补全 generation、profile、权限、回滚点与代码哈希，直接应用并真实 probe；action=apply_and_probe 提交完整或部分计划，同样自动补全缺省字段。probe 未通过自动回滚到应用前的 generation。生成的插件代码构建随本次调用一并获批，第三方包构建脚本仍需单独批准。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["apply_and_probe", "create"] },
          goal: { type: "string" },
          name: { type: "string" },
          description: { type: "string" },
          plan: { type: "object" },
          planId: { type: "string" },
          pluginId: { type: "string" },
          pluginIds: { type: "array", items: { type: "string" } },
          manifest: { type: "object" },
          codeFiles: { type: "array", items: { type: "object" } },
          ui: { type: "array", items: { type: "object" } },
          workflow: { type: "object" },
          trigger: { type: "object" },
          patches: { type: "array", items: { type: "object" } },
          dependencies: { type: "array", items: { type: "string" } },
          permissions: { type: "object" },
          secretReferences: { type: "array", items: { type: "string" } },
          verification: { type: "array", items: { type: "string" } },
          clientRequestId: { type: "string" },
          expectedGenerationId: { type: "string" },
          approvedBuilds: { type: "array", items: { type: "string" } }
        },
        required: ["action"],
        additionalProperties: false
      },
      executionMode: "sequential",
      effect: "external_write",
      idempotency: "non-idempotent",
      resources: ["task"],
      approval: "on-write",
      audited: true
    },
    async execute(input, context): Promise<AgentToolResult> {
      try {
        const args = objectInput(input);
        const action = String(args.action ?? "");
        if (action !== "apply_and_probe" && action !== "create") throw new Error(`未知 plugin_customize 动作：${action}`);
        const expected = expectedGenerationId(host, args, generationId);
        if (expected !== (host.generationId ?? "")) throw new StaleGenerationError(expected, host.generationId);
        if (!host.canSelfModify(context.taskId ?? null)) {
          return jsonResult({
            ok: false,
            error: "SELF_MODIFICATION_LIMIT",
            nextStep: "同一任务已自动应用 3 次插件变更；向用户说明现状并请求确认后再继续。"
          }, true);
        }
        const target = { generationId: expected, profileName: host.currentRequest.profile.name };
        const filled: string[] = [];
        let plan: PluginChangePlanV1;
        if (action === "create") {
          plan = creationPlan(creationInputFromArgs(args), target);
        } else {
          const raw = args.plan
            ? args.plan as Partial<PluginChangePlanV1>
            : args.planId
              ? await host.plans.get(String(args.planId)) as Partial<PluginChangePlanV1> | null
              : null;
          if (!raw) throw new Error("apply_and_probe 需要 plan 或 planId");
          const normalized = normalizePluginPlan(raw, target);
          plan = normalized.plan;
          filled.push(...normalized.filled);
        }
        const approvedBuilds = Array.isArray(args.approvedBuilds) ? args.approvedBuilds.filter((item): item is string => typeof item === "string") : [];
        if (plan.codeFiles.length > 0) {
          const validation = host.validatePlan(plan);
          if (!validation.ok) {
            return jsonResult({
              ok: false,
              stage: "validate",
              planId: plan.planId,
              filled,
              diagnostics: validation.diagnostics,
              pendingBuilds: validation.pendingBuilds,
              nextStep: "按 diagnostics 修正后重新提交；本次没有应用任何变更。"
            }, true);
          }
          // The generated package is built inside this call's staging directory; the write approval on
          // this tool call is the user's consent for it. Third-party build scripts still need their own
          // explicit approval.
          for (const build of validation.pendingBuilds) {
            if (build.endsWith(":generated:build") && !approvedBuilds.includes(build)) approvedBuilds.push(build);
          }
        }
        const requestId = clientRequestId(context, args);
        const actor = { kind: "agent" as const, id: "customizer" };
        const applied = await host.applyPlan(plan, {
          clientRequestId: requestId,
          expectedGenerationId: expected,
          approvedBuilds,
          actor
        });
        if (!applied.generation) {
          return jsonResult({
            ok: false,
            stage: "apply",
            planId: plan.planId,
            filled,
            operation: applied.operation,
            probes: [],
            rollback: null,
            nextStep: "读取 operation.error 与 diagnostics，修正计划后重新提交；本次未激活新 generation。"
          }, true);
        }
        const targets = Array.isArray(args.pluginIds)
          ? args.pluginIds.filter((item): item is string => typeof item === "string" && item.length > 0)
          : [plan.manifest?.id ?? (applied.operation.target.kind === "plugin" ? applied.operation.target.id : null)].filter((item): item is string => Boolean(item));
        const probes: Array<{ pluginId: string; ok: boolean; checks: unknown[]; error?: string }> = [];
        for (const pluginId of targets) {
          try {
            const probe = await host.probe(pluginId);
            probes.push({ pluginId, ok: probe.ok, checks: probe.checks });
          } catch (error) {
            probes.push({ pluginId, ok: false, checks: [], error: error instanceof Error ? error.message : String(error) });
          }
        }
        const failed = probes.filter((probe) => !probe.ok);
        if (failed.length === 0) {
          const continued = applied.generation.generationId !== expected;
          if (continued) {
            host.notifySelfModification({
              taskId: context.taskId ?? null,
              runId: context.runId ?? null,
              pluginId: plan.manifest?.id ?? targets[0] ?? null,
              operationId: applied.operation.operationId,
              previousGenerationId: expected || null,
              generationId: applied.generation.generationId,
              originalRequest: plan.originalGoal
            });
          }
          return jsonResult({
            ok: true,
            stage: "probe",
            planId: plan.planId,
            filled,
            generationId: applied.generation.generationId,
            operation: applied.operation,
            probes,
            rollback: null,
            ...(continued ? {
              continuation: true,
              nextStep: "新能力已在本轮结束后自动续跑中生效；如果你还需要更多上下文，先简要说明本轮改动，然后继续原目标。"
            } : {})
          });
        }
        const rollback = await host.rollback(applied.operation.operationId, `${requestId}:probe-rollback`);
        return jsonResult({
          ok: false,
          stage: "probe",
          planId: plan.planId,
          filled,
          generationId: applied.generation.generationId,
          operation: applied.operation,
          probes,
          rollback,
          nextStep: "probe 未通过，已回滚到应用前的 generation；根据 failed 插件的 checks 调整计划后重试，最多两次。"
        }, true);
      } catch (error) {
        return failure(error);
      }
    }
  };
}

/**
 * Build the agent tool surface for one run.
 *
 * `surface` describes the run (task kind, goal, selected MCP servers, web
 * research intent). Tools whose contributed definition is not available for
 * that surface are hidden instead of being offered and then failing.
 */
export function createPluginAgentTools(
  host: PluginHost,
  taskGenerationId?: string | null,
  surface?: RunSurfaceV1,
  modeId?: CapabilityMode | null
): AgentTool[] {
  const generationId = generationForTask(host, taskGenerationId);
  const capability = host.capabilitiesFor(generationId);
  const mode = resolveModeContribution(capability.modeEntries, modeId);
  const toolEntries = filterModeToolEntries(capability.toolEntries, mode);
  const managementTools = mode && !mode.selfModification
    ? []
    : [
        createPluginManagerTool(host, generationId),
        createPluginCustomizerTool(host, generationId)
      ];
  return [
    createPluginInspectTool(host, generationId),
    ...managementTools,
    ...toolEntries
      .filter(({ contribution }) => !surface || !contribution.descriptor.enabled || contribution.descriptor.enabled(surface))
      .map(({ pluginId, contribution }) => agentToolForContribution(pluginId, contribution, generationId ?? contribution.descriptor.name))
  ];
}

/** Resolve the selected mode contribution; unknown ids fall back to no policy. */
export function resolveModeContribution(
  entries: Array<{ pluginId: string; contribution: ModeContributionV1 }>,
  modeId: CapabilityMode | null | undefined
): ModeContributionV1 | null {
  if (!modeId) return null;
  return entries.find((entry) => entry.contribution.id === modeId)?.contribution ?? null;
}

/** Apply a mode's tool policy to the contributed tool surface. */
export function filterModeToolEntries<T extends { contribution: { descriptor: { name: string } } }>(
  entries: T[],
  mode: ModeContributionV1 | null
): T[] {
  if (!mode) return entries;
  const excluded = new Set(mode.toolPolicy.exclude);
  const included = mode.toolPolicy.include === null ? null : new Set(mode.toolPolicy.include);
  return entries.filter((entry) => {
    const name = entry.contribution.descriptor.name;
    if (excluded.has(name)) return false;
    return included === null || included.has(name);
  });
}

export interface ComposedPluginPromptSectionV1 {
  id: string;
  title: string;
  priority: number;
  content: string;
  formatted: string;
}

export async function composePluginPromptContributions(input: {
  host: PluginHost;
  taskGenerationId?: string | null;
  taskId: string | null;
  conversationId: string | null;
  workspaceRoot: string | null;
  scope: PromptSectionContributionV1["scope"];
  /** Mode whose prompt-section allowlist applies; omit for the full set. */
  modeId?: CapabilityMode | null;
  values?: Record<string, string>;
}): Promise<ComposedPluginPromptSectionV1[]> {
  const generationId = generationForTask(input.host, input.taskGenerationId);
  const capability = input.host.capabilitiesFor(generationId);
  const mode = resolveModeContribution(capability.modeEntries, input.modeId);
  const allowedByMode = mode?.promptSectionIds === null || mode?.promptSectionIds === undefined
    ? null
    : new Set(mode.promptSectionIds);
  const sections = capability.prompts
    .filter((section) => section.scope === input.scope || section.scope === "global")
    .filter((section) => !allowedByMode || allowedByMode.has(section.id));
  const completed = new Map<string, string>();
  const visiting = new Set<string>();
  const compose = async (section: PromptSectionContributionV1): Promise<string> => {
    const existing = completed.get(section.id);
    if (existing !== undefined) return existing;
    if (visiting.has(section.id)) throw new Error(`prompt section 循环依赖：${section.id}`);
    visiting.add(section.id);
    for (const dependency of section.dependsOn) {
      const provider = sections.find((item) => item.id === dependency);
      if (provider) await compose(provider);
    }
    const content = (await section.compose({
      generationId: generationId ?? "",
      taskId: input.taskId,
      conversationId: input.conversationId,
      workspaceRoot: input.workspaceRoot,
      values: input.values ?? {}
    })).slice(0, Math.max(0, section.characterBudget));
    visiting.delete(section.id);
    completed.set(section.id, content);
    return content;
  };
  const output: ComposedPluginPromptSectionV1[] = [];
  for (const section of sections.sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id))) {
    const content = (await compose(section)).trim();
    if (!content) continue;
    output.push({
      id: section.id,
      title: section.title,
      priority: section.priority,
      content,
      formatted: `## ${section.title}\n${content}`
    });
  }
  return output;
}
