import type {
  ContributionProbeContextV1,
  ContributionProbeResultV1,
  JsonObject,
  JsonSchema,
  RunSurfaceV1,
  WorkflowContributionV1
} from "@hearth/plugin-api";
import type { PluginHost } from "./plugin-host.ts";
import { isHostRenderableUi } from "./plugin-host-mount.ts";

export interface PluginProbeCheck {
  id: string;
  status: string;
  message: string;
  elapsedMs?: number;
}

export interface PluginProbeResult {
  pluginId: string;
  ok: boolean;
  checks: PluginProbeCheck[];
}

/** Conservative surface used to evaluate a tool's own `enabled` predicate. */
const PROBE_SURFACE: RunSurfaceV1 = {
  taskId: null,
  taskKind: "",
  taskTitle: "",
  taskGoal: "",
  goalId: null,
  contextPackId: null,
  mcpServerIds: [],
  networkHosts: [],
  mode: "build",
  executorId: null
};

function minimalProbeInput(schema: JsonSchema | undefined): unknown {
  if (!schema || typeof schema !== "object") return {};
  const record = schema as Record<string, unknown>;
  if ("const" in record) return record.const;
  if (Array.isArray(record.enum) && record.enum.length > 0) return record.enum[0];
  if ("default" in record) return record.default;
  if (Array.isArray(record.examples) && record.examples.length > 0) return record.examples[0];
  if (Array.isArray(record.oneOf) && record.oneOf.length > 0) return minimalProbeInput(record.oneOf[0] as JsonSchema);
  if (Array.isArray(record.anyOf) && record.anyOf.length > 0) return minimalProbeInput(record.anyOf[0] as JsonSchema);
  const type = Array.isArray(record.type) ? record.type[0] : record.type;
  if (type === "object" || record.properties) {
    const properties = record.properties && typeof record.properties === "object" && !Array.isArray(record.properties)
      ? record.properties as Record<string, JsonSchema>
      : {};
    return Object.fromEntries(Object.entries(properties).slice(0, 32).map(([key, value]) => [key, minimalProbeInput(value)]));
  }
  if (type === "array") return [];
  if (type === "number" || type === "integer") return 0;
  if (type === "boolean") return false;
  return "";
}

function triggerProbeConfig(config: JsonObject, triggerId: string): JsonObject {
  const automation = config.automation && typeof config.automation === "object" && !Array.isArray(config.automation)
    ? config.automation as JsonObject
    : {};
  const candidates = [
    ...(Array.isArray(automation.triggers) ? automation.triggers : []),
    automation.trigger,
    config.trigger
  ];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const item = candidate as JsonObject;
    if ((typeof item.id === "string" ? item.id : triggerId) === triggerId) return structuredClone(item);
  }
  return {};
}

function workflowProbeDiagnostic(steps: WorkflowContributionV1["steps"]): string | null {
  const ids = new Set<string>();
  for (const step of steps) {
    if (!step.id || ids.has(step.id)) return `workflow step ID 重复或为空：${step.id}`;
    ids.add(step.id);
  }
  for (const step of steps) {
    const missing = step.dependsOn.find((dependency) => !ids.has(dependency));
    if (missing) return `workflow step ${step.id} 依赖不存在的 ${missing}`;
  }
  const graph = new Map(steps.map((step) => [step.id, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    for (const dependency of graph.get(id)?.dependsOn ?? []) {
      if (!visit(dependency)) return false;
    }
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  for (const step of steps) if (!visit(step.id)) return `workflow 依赖形成循环：${step.id}`;
  return null;
}

/**
 * Run a plugin's real contribution probes against the active generation.
 *
 * Kept outside the host class so creation-mode flows and tests can call it
 * without pulling the whole host implementation into the call site.
 */
export async function probePlugin(host: PluginHost, pluginId: string): Promise<PluginProbeResult> {
  const generation = host.generation;
  const entry = generation?.entries.find((item) => item.pluginId === pluginId || item.id === pluginId);
  if (!generation || !entry) return { pluginId, ok: false, checks: [{ id: "plugin", status: "failed", message: "插件不存在" }] };
  const capability = host.capabilitiesFor(generation.generationId);
  const checks: PluginProbeCheck[] = [];
  const probeContext = (signal: AbortSignal): ContributionProbeContextV1 => ({
    generationId: generation.generationId,
    pluginId: entry.pluginId,
    config: entry.config,
    signal,
    dryRun: true
  });
  const run = async (
    id: string,
    timeoutMs: number,
    callback: (context: ContributionProbeContextV1) => Promise<ContributionProbeResultV1 | void>
  ): Promise<void> => {
    const started = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("probe timeout")), Math.max(250, Math.min(120_000, timeoutMs)));
    try {
      const result = await Promise.race([
        callback(probeContext(controller.signal)),
        new Promise<never>((_resolve, reject) => controller.signal.addEventListener("abort", () => reject(new Error("probe timeout")), { once: true }))
      ]);
      checks.push({
        id,
        status: result?.ok === false ? "failed" : "passed",
        message: result?.message ?? "probe 已完成",
        elapsedMs: Math.round(performance.now() - started)
      });
    } catch (error) {
      checks.push({
        id,
        status: "failed",
        message: error instanceof Error ? error.message : String(error),
        elapsedMs: Math.round(performance.now() - started)
      });
    } finally {
      clearTimeout(timer);
    }
  };

  for (const provider of capability.providers.filter((item) => item.pluginId === entry.pluginId)) {
    const health = provider.health;
    checks.push({
      id: `service:${provider.definitionId}`,
      status: health?.status === "healthy" ? "passed" : "failed",
      message: health?.message ?? health?.status ?? "provider 未完成健康检查",
      ...(health?.latencyMs === null || health?.latencyMs === undefined ? {} : { elapsedMs: health.latencyMs })
    });
  }

  for (const declared of entry.manifest.contributions.tools) {
    const runtimeTool = capability.toolEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.descriptor.name === declared.name);
    if (!runtimeTool) {
      checks.push({ id: `tool:${declared.name}`, status: "failed", message: "manifest 声明了工具，但运行时没有可用实现" });
      continue;
    }
    if (runtimeTool.contribution.descriptor.requiresRunScope) {
      checks.push({
        id: `tool:${declared.name}`,
        status: "skipped",
        message: "工具依赖运行期上下文（任务、目标、上下文包或浏览器会话），probe 不执行真实调用"
      });
      continue;
    }
    if (runtimeTool.contribution.descriptor.enabled && !runtimeTool.contribution.descriptor.enabled(PROBE_SURFACE)) {
      checks.push({
        id: `tool:${declared.name}`,
        status: "skipped",
        message: "工具在当前宿主设置下未启用，probe 跳过"
      });
      continue;
    }
    if (runtimeTool.contribution.probe) {
      await run(`tool:${declared.name}`, declared.timeoutMs, (context) => runtimeTool.contribution.probe!(context));
      continue;
    }
    if (declared.effect === "read" || declared.effect === "none") {
      await run(`tool:${declared.name}`, declared.timeoutMs, async (context) => {
        const result = await runtimeTool.contribution.execute(minimalProbeInput(declared.parameters), {
          taskId: null,
          runId: null,
          generationId: generation.generationId,
          signal: context.signal,
          workspaceRoot: entry.manifest.permissions.filesystem.read[0] ?? process.cwd(),
          outDir: process.cwd(),
          goalRoot: null,
          fullAccess: false,
          mode: "build",
          permissions: {
            readRoots: entry.manifest.permissions.filesystem.read,
            writeRoots: [],
            networkHosts: [],
            tools: [declared.name],
            approvalMode: "workspace",
            networkMode: "deny",
            fullAccess: false
          }
        });
        return { ok: !result.isError, message: result.isError ? (result.error?.code ?? "工具 probe 返回错误") : "工具已真实调用" };
      });
    } else {
      checks.push({
        id: `tool:${declared.name}`,
        status: "skipped",
        message: "写入型工具需要插件专用 probe 实现或显式授权，未执行副作用"
      });
    }
  }

  for (const declared of entry.manifest.contributions.models) {
    const runtimeModel = capability.modelEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
    if (!runtimeModel) {
      checks.push({ id: `model:${declared.id}`, status: "failed", message: "manifest 声明了模型 Provider，但运行时没有实现" });
    } else if (!runtimeModel.contribution.probe) {
      checks.push({ id: `model:${declared.id}`, status: "failed", message: "模型 Provider 未提供最小请求 probe" });
    } else {
      await run(`model:${declared.id}`, 30_000, (context) => runtimeModel.contribution.probe!(context));
    }
  }

  for (const declared of entry.manifest.contributions.executors) {
    const runtimeExecutor = capability.executorEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
    if (!runtimeExecutor) {
      checks.push({ id: `executor:${declared.id}`, status: "failed", message: "manifest 声明了执行器，但运行时没有实现" });
    } else if (!runtimeExecutor.contribution.probe) {
      checks.push({ id: `executor:${declared.id}`, status: "failed", message: "执行器未提供启动 probe" });
    } else {
      await run(`executor:${declared.id}`, 30_000, (context) => runtimeExecutor.contribution.probe!(context));
    }
  }

  for (const prompt of capability.prompts.filter((item) => entry.manifest.contributions.prompts.some((declared) => declared.id === item.id))) {
    await run(`prompt:${prompt.id}`, 5_000, async () => {
      const content = await prompt.compose({
        generationId: generation.generationId,
        taskId: null,
        conversationId: null,
        workspaceRoot: null,
        values: {}
      });
      return { ok: typeof content === "string", message: content ? "prompt composer 返回内容" : "prompt composer 返回空内容" };
    });
  }

  for (const route of entry.manifest.contributions.routes) {
    const runtimeRoute = capability.routeEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === route.id);
    if (!runtimeRoute) {
      checks.push({ id: `route:${route.id}`, status: "failed", message: "manifest 声明了路由，但运行时没有处理器" });
    } else if (runtimeRoute.contribution.probe) {
      await run(`route:${route.id}`, 5_000, (context) => runtimeRoute.contribution.probe!(context));
    } else {
      checks.push({ id: `route:${route.id}`, status: "skipped", message: "路由未提供无副作用 probe，未发送真实外部请求" });
    }
  }

  for (const declared of entry.manifest.contributions.triggers) {
    const runtimeTrigger = capability.triggerEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
    if (!runtimeTrigger) {
      checks.push({ id: `trigger:${declared.id}`, status: "failed", message: "manifest 声明了触发器，但运行时没有 dryRun 实现" });
      continue;
    }
    await run(`trigger:${declared.id}`, 5_000, async () => {
      const result = await runtimeTrigger.contribution.dryRun(triggerProbeConfig(entry.config, declared.id));
      return {
        ok: result.valid && result.diagnostics.every((item) => item.severity !== "error" && item.severity !== "fatal"),
        message: result.valid ? `trigger dryRun 通过，下次运行 ${result.nextRuns[0] ?? "由事件决定"}` : "trigger dryRun 未通过"
      };
    });
  }

  for (const declared of entry.manifest.contributions.workflows) {
    const runtimeWorkflow = capability.workflowEntries.find((item) => item.pluginId === entry.pluginId && item.contribution.id === declared.id);
    if (!runtimeWorkflow) {
      checks.push({ id: `workflow:${declared.id}`, status: "failed", message: "manifest 声明了 workflow，但运行时没有执行入口" });
      continue;
    }
    const problem = workflowProbeDiagnostic(runtimeWorkflow.contribution.steps);
    if (problem) {
      checks.push({ id: `workflow:${declared.id}`, status: "failed", message: problem });
      continue;
    }
    await run(`workflow:${declared.id}`, 10_000, async (context) => {
      const input = minimalProbeInput(declared.inputSchema) as JsonObject;
      await runtimeWorkflow.contribution.run(input, { generationId: context.generationId, signal: context.signal, dryRun: true });
      return { ok: true, message: "workflow dry-run 已通过" };
    });
  }

  for (const ui of entry.manifest.contributions.ui) {
    const runtimeUi = capability.ui.find((item) => item.id === ui.id);
    if (runtimeUi && isHostRenderableUi(ui)) {
      checks.push({ id: `ui:${ui.id}`, status: "passed", message: `宿主可解释 ${ui.slot}/${ui.renderer}` });
    } else {
      checks.push({ id: `ui:${ui.id}`, status: "failed", message: runtimeUi ? "UI slot 或 renderer 不在宿主白名单" : "UI contribution 未注册" });
    }
  }

  if (checks.length === 0) checks.push({ id: "metadata", status: "passed", message: "声明式贡献已加载" });
  host.audit.record({
    eventType: "plugin.probe.completed",
    pluginId: entry.pluginId,
    payload: { generationId: generation.generationId, ok: !checks.some((check) => check.status === "failed"), checks }
  });
  return { pluginId, ok: checks.every((check) => check.status !== "failed"), checks };
}
