import { existsSync } from "node:fs";
import { join } from "node:path";
import type { ExecutorId, LegacyExecutorId, TaskPermissions, TaskRecord } from "@hearth/core";
import type {
  ExecutorContributionV1,
  HearthPluginContext,
  HearthPluginManifestV1,
  JsonObject,
  ModelContributionV1,
  PluginGenerationRequestV1,
  PromptSectionContributionV1,
  ProviderHealthV1
} from "@hearth/plugin-api";
import { builtinPluginManifest } from "./plugin-manifest-factory.ts";
import { NATIVE_SYSTEM_PROMPT_ID } from "./plugin-first-party-ids.ts";
import {
  GENERATION_TOOL_DOMAINS,
  domainToolDescriptors,
  type DomainToolSources,
  type GenerationToolDomain
} from "./plugin-domain-tools.ts";
import { isRunToolDomain, domainRunToolDescriptor } from "./plugin-domain-run-tools.ts";
import {
  nativeSystemPromptSectionsFor,
  type NativeSystemPromptBuildInput
} from "./native-executor.ts";

export const FIRST_PARTY_EXECUTOR_PLUGIN_IDS: Record<LegacyExecutorId, string> = {
  native: "hearth.executor.native",
  codex: "hearth.executor.codex",
  "deepseek-harness": "hearth.executor.deepseek-harness"
};

const LEGACY_EXECUTOR_IDS: readonly LegacyExecutorId[] = ["native", "codex", "deepseek-harness"];

export const FIRST_PARTY_DOMAIN_PLUGIN_IDS = {
  personal: "hearth.domain.personal",
  memory: "hearth.domain.memory",
  goals: "hearth.domain.goals",
  context: "hearth.domain.context",
  webSearch: "hearth.domain.web-search",
  browser: "hearth.domain.browser",
  library: "hearth.domain.library",
  skills: "hearth.domain.skills",
  mcp: "hearth.domain.mcp",
  jobs: "hearth.domain.jobs",
  subagents: "hearth.domain.subagents"
} as const;

export type FirstPartyDomain = keyof typeof FIRST_PARTY_DOMAIN_PLUGIN_IDS;

export const FIRST_PARTY_MODELS_PLUGIN_ID = "hearth.models";
export const FIRST_PARTY_PROMPTS_PLUGIN_ID = "hearth.prompts";
export const FIRST_PARTY_HOOKS_PLUGIN_ID = "hearth.hooks-compat";
export { NATIVE_SYSTEM_PROMPT_ID } from "./plugin-first-party-ids.ts";

/** True when the domain contributes its tools through the generation registry. */
export function isGenerationToolDomain(domain: FirstPartyDomain): domain is GenerationToolDomain {
  return (GENERATION_TOOL_DOMAINS as readonly string[]).includes(domain);
}


type ExecutorDescriptor = Pick<
  ExecutorContributionV1,
  "id" | "displayName" | "description" | "supportsResume" | "capabilities" | "protocols"
>;

const EXECUTOR_DESCRIPTORS: Record<LegacyExecutorId, ExecutorDescriptor> = {
  native: {
    id: "native",
    displayName: "Hearth 原生执行器",
    description: "使用当前模型和 generation 固定工具目录直接完成工作。",
    supportsResume: true,
    capabilities: ["文件", "搜索", "网页", "通用交付", "代码", "仓库", "测试", "计划", "github", "desktop-capture"],
    protocols: ["openai-chat", "openai-responses", "anthropic-messages", "gemini"]
  },
  codex: {
    id: "codex",
    displayName: "Codex 执行器",
    description: "在隔离工作区中修改代码、运行测试和构建。",
    supportsResume: true,
    capabilities: ["代码", "仓库", "测试", "github"],
    protocols: ["openai-responses"]
  },
  "deepseek-harness": {
    id: "deepseek-harness",
    displayName: "DeepSeek Harness",
    description: "通过官方运行时驱动 DeepSeek Harness 的本地执行、工具与会话。",
    supportsResume: true,
    capabilities: ["代码", "仓库", "测试", "工具", "会话恢复", "github"],
    protocols: ["openai-chat", "openai-responses", "anthropic-messages"]
  }
};

const MODEL_CONTRIBUTIONS: ModelContributionV1[] = [
  {
    id: "hearth.model.openai-chat",
    provider: "Hearth Model Registry",
    model: "configured-model",
    protocols: ["openai-chat"],
    capabilities: ["chat", "tool-calling", "streaming", "configured-at-runtime"]
  },
  {
    id: "hearth.model.openai-responses",
    provider: "Hearth Model Registry",
    model: "configured-model",
    protocols: ["openai-responses"],
    capabilities: ["chat", "tool-calling", "streaming", "configured-at-runtime"]
  },
  {
    id: "hearth.model.anthropic-messages",
    provider: "Hearth Model Registry",
    model: "configured-model",
    protocols: ["anthropic-messages"],
    capabilities: ["chat", "tool-calling", "streaming", "configured-at-runtime"]
  },
  {
    id: "hearth.model.gemini",
    provider: "Hearth Model Registry",
    model: "configured-model",
    protocols: ["gemini"],
    capabilities: ["chat", "tool-calling", "streaming", "configured-at-runtime"]
  }
];

export function firstPartyExecutorPluginIds(): string[] {
  return Object.values(FIRST_PARTY_EXECUTOR_PLUGIN_IDS);
}

export function executorIdForFirstPartyPlugin(pluginId: string): LegacyExecutorId | null {
  return LEGACY_EXECUTOR_IDS.find((executorId) => FIRST_PARTY_EXECUTOR_PLUGIN_IDS[executorId] === pluginId) ?? null;
}

export function firstPartyDomainForPlugin(pluginId: string): FirstPartyDomain | null {
  return (Object.keys(FIRST_PARTY_DOMAIN_PLUGIN_IDS) as FirstPartyDomain[])
    .find((domain) => FIRST_PARTY_DOMAIN_PLUGIN_IDS[domain] === pluginId) ?? null;
}

function executorManifest(executorId: LegacyExecutorId): HearthPluginManifestV1 {
  const descriptor = EXECUTOR_DESCRIPTORS[executorId];
  const manifest = builtinPluginManifest(
    FIRST_PARTY_EXECUTOR_PLUGIN_IDS[executorId],
    descriptor.displayName,
    { executors: [{ ...descriptor, health: null }] }
  );
  manifest.pluginType = "host";
  manifest.description = descriptor.description;
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "critical";
  manifest.services.requires = [{ serviceId: "hearth.executors", versionRange: ">=1.0.0", optional: false }];
  return manifest;
}

export function firstPartyModelsManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(
    FIRST_PARTY_MODELS_PLUGIN_ID,
    "托管模型",
    { models: MODEL_CONTRIBUTIONS }
  );
  manifest.pluginType = "host";
  manifest.description = "Hearth 托管模型档案的协议与能力描述。";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "critical";
  manifest.services.requires = [{ serviceId: "hearth.models", versionRange: ">=1.0.0", optional: false }];
  return manifest;
}

export function firstPartyHooksManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(
    FIRST_PARTY_HOOKS_PLUGIN_ID,
    "工作区钩子"
  );
  manifest.pluginType = "host";
  manifest.description = "兼容 .hearth/hooks.json 生命周期钩子；加载、信任与执行仍由内核负责。";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "high";
  return manifest;
}

export function firstPartyDomainManifest(domain: FirstPartyDomain, sources?: DomainToolSources): HearthPluginManifestV1 {
  const labels: Record<FirstPartyDomain, { name: string; description: string }> = {
    personal: { name: "个人上下文", description: "读取个人实体、关系、决定与承诺。" },
    memory: { name: "记忆", description: "提出记忆候选并复核已有记忆。" },
    goals: { name: "目标", description: "读取与更新当前目标。" },
    context: { name: "上下文包", description: "展开个人上下文包中的引用。" },
    webSearch: { name: "联网搜索", description: "搜索公开网页并读取正文。" },
    browser: { name: "浏览器", description: "打开网页、点击输入、截图取证与用户接管。" },
    library: { name: "资料库", description: "搜索、浏览与读取资料库。" },
    skills: { name: "技能", description: "发现、加载与安装技能。" },
    mcp: { name: "MCP", description: "发现并调用 MCP 服务器工具。" },
    jobs: { name: "后台任务", description: "查看、等待与停止后台任务。" },
    subagents: { name: "子 Agent", description: "团队模式下委派成员并跟踪回执。" }
  };
  const manifest = builtinPluginManifest(FIRST_PARTY_DOMAIN_PLUGIN_IDS[domain], labels[domain].name);
  manifest.pluginType = "host";
  manifest.description = labels[domain].description;
  const requiredService = domain === "browser"
    ? "hearth.browser"
    : domain === "library"
      ? "hearth.library"
      : domain === "jobs"
        ? "hearth.jobs"
        : null;
  if (requiredService) {
    manifest.services.requires = [{ serviceId: requiredService, versionRange: ">=1.0.0", optional: false }];
  }
  manifest.permissions.hostCode = true;
  manifest.riskLevel = domain === "browser" || domain === "subagents" ? "critical" : "high";
  manifest.configSchema = { type: "object", additionalProperties: false };
  if (sources && isGenerationToolDomain(domain)) {
    manifest.contributions.tools = domainToolDescriptors(domain, sources);
  }
  if (isRunToolDomain(domain)) manifest.contributions.runTools = [domainRunToolDescriptor(domain)];
  return manifest;
}

export function firstPartyPromptsManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(
    FIRST_PARTY_PROMPTS_PLUGIN_ID,
    "原生提示词",
    {
      prompts: [{
        id: NATIVE_SYSTEM_PROMPT_ID,
        title: "Native System Prompt",
        priority: 1_000,
        scope: "global",
        characterBudget: 120_000,
        dependsOn: []
      }]
    }
  );
  manifest.pluginType = "host";
  manifest.description = "从任务固定的 generation 组装原生系统提示词。";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "critical";
  manifest.services.requires = [{ serviceId: "hearth.prompts", versionRange: ">=1.0.0", optional: false }];
  return manifest;
}

function ensureHostEntry(
  request: PluginGenerationRequestV1,
  manifest: HearthPluginManifestV1
): PluginGenerationRequestV1 {
  const manifestIndex = request.manifests.findIndex((item) => item.id === manifest.id);
  if (manifestIndex >= 0) request.manifests[manifestIndex] = manifest;
  else request.manifests.push(manifest);
  if (!request.profile.entries.some((entry) => entry.pluginId === manifest.id)) {
    request.profile.entries.push({
      id: manifest.id,
      pluginId: manifest.id,
      version: manifest.version,
      enabled: true,
      required: true,
      source: manifest.source,
      config: {},
      patchOrigin: "first-party"
    });
  }
  return request;
}

export function ensureFirstPartyRuntimePlugins(
  request: PluginGenerationRequestV1,
  sources?: DomainToolSources
): PluginGenerationRequestV1 {
  const next = structuredClone(request);
  for (const executorId of LEGACY_EXECUTOR_IDS) ensureHostEntry(next, executorManifest(executorId));
  ensureHostEntry(next, firstPartyModelsManifest());
  ensureHostEntry(next, firstPartyPromptsManifest());
  ensureHostEntry(next, firstPartyHooksManifest());
  for (const domain of Object.keys(FIRST_PARTY_DOMAIN_PLUGIN_IDS) as FirstPartyDomain[]) {
    ensureHostEntry(next, firstPartyDomainManifest(domain, sources));
  }
  return next;
}

function healthyExecutorContribution(executorId: LegacyExecutorId): ExecutorContributionV1 {
  const health: ProviderHealthV1 = {
    status: "healthy",
    checkedAt: new Date().toISOString(),
    latencyMs: 0,
    message: "first-party adapter bridge is available"
  };
  const descriptor = EXECUTOR_DESCRIPTORS[executorId];
  return {
    ...descriptor,
    health,
    canRun(context) {
      if (!context.generationId) return { ok: false, reason: "任务缺少固定 generation" };
      return { ok: true };
    },
    async probe() {
      return { ok: true, message: `${executorId} 第一方兼容执行桥已绑定宿主` };
    }
  };
}

function objectInput(value: string): JsonObject {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as JsonObject : {};
  } catch {
    return {};
  }
}

function arrayValue(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function nativeSystemPromptContribution(): PromptSectionContributionV1 {
  return {
    id: NATIVE_SYSTEM_PROMPT_ID,
    title: "Native System Prompt",
    priority: 1_000,
    scope: "global",
    characterBudget: 120_000,
    dependsOn: [],
    compose(input) {
      const task = objectInput(input.values.taskJson ?? "") as unknown as TaskRecord;
      if (!task?.id || !task.goal) return "";
      const permissions = objectInput(input.values.permissionsJson ?? "") as unknown as TaskPermissions;
      const expectedOutputs = arrayValue(input.values.expectedOutputsJson ?? "").filter((item): item is string => typeof item === "string");
      const availableTools = arrayValue(input.values.availableToolsJson ?? "").filter((item): item is string => typeof item === "string");
      const buildInput: NativeSystemPromptBuildInput = {
        task,
        expectedOutputs,
        availableTools,
        workspaceRoot: input.workspaceRoot ?? input.values.workspaceRoot ?? process.cwd(),
        outDir: input.values.outDir ?? process.cwd(),
        permissions,
        mode: input.values.mode === "plan" ? "plan" : "build",
        isSubagent: input.values.isSubagent === "true",
        ...(input.values.projectPath ? { projectPath: input.values.projectPath } : {})
      };
      return nativeSystemPromptSectionsFor(buildInput).map((section) => section.content).join("\n\n");
    }
  };
}

export function createFirstPartyRuntimeComponent(pluginId: string) {
  return (context: HearthPluginContext): void => {
    const executorId = executorIdForFirstPartyPlugin(pluginId);
    if (executorId) {
      context.executors.register(healthyExecutorContribution(executorId));
      return;
    }
    const domain = firstPartyDomainForPlugin(pluginId);
    if (domain) {
      context.diagnostics.report({
        code: "DOMAIN_CAPABILITY_ACTIVE",
        severity: "info",
        stage: "activation",
        message: `First-party ${domain} capability is available to this generation`,
        details: { domain, generationId: context.generationId },
        repairAction: null,
        nextStep: null
      });
      return;
    }
    if (pluginId === FIRST_PARTY_HOOKS_PLUGIN_ID) {
      context.diagnostics.report({
        code: "HOOKS_COMPAT_ACTIVE",
        severity: "info",
        stage: "activation",
        message: "Workspace hooks compatibility provider is active for this generation",
        details: { path: ".hearth/hooks.json" },
        repairAction: null,
        nextStep: null
      });
      return;
    }
    if (pluginId === FIRST_PARTY_MODELS_PLUGIN_ID) {
      for (const contribution of MODEL_CONTRIBUTIONS) context.models.register(contribution);
      return;
    }
    if (pluginId === FIRST_PARTY_PROMPTS_PLUGIN_ID) {
      context.prompts.register(nativeSystemPromptContribution());
      return;
    }
    throw new Error(`未知第一方运行时插件：${pluginId}`);
  };
}
