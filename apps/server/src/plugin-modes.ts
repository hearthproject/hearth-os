import type {
  HearthPluginContext,
  HearthPluginManifestV1,
  ModeContributionV1,
  PluginGenerationRequestV1,
  PromptSectionContributionV1
} from "@hearth/plugin-api";
import { HEARTH_MODE_CREATION, HEARTH_MODE_STANDARD } from "@hearth/plugin-api";
import { builtinPluginManifest } from "./plugin-tools.ts";
import { NATIVE_SYSTEM_PROMPT_ID } from "./plugin-first-party-runtime.ts";

export const MODE_STANDARD_PLUGIN_ID = "hearth.mode.standard";
export const MODE_CREATION_PLUGIN_ID = "hearth.mode.creation";
export const CREATION_PROMPT_ID = "hearth.prompt.creation";

const CREATION_PERSONA = [
  "你是 Hearth 的创造模式执行者：用户可以用一句话要求你改造 Hearth 自身（工具、执行器、提示词、路由、界面贡献、触发器或工作流）。",
  "",
  "闭环流程：",
  "1. 先读真实契约：调用 plugin_inspect 的 list_capabilities 与 get_generation，拿到当前 generation、可用 Service 签名、工具、事件、workflow step 和 UI slot。不要凭印象写计划。",
  "2. 生成 PluginChangePlanV1：manifest、patch、workflow、trigger、UI、代码文件、依赖、权限、secret、验证步骤与回滚点都要写全。",
  "3. 用 plugin_customize.apply_and_probe 一次完成“应用→真实 probe”。probe 失败会自动回滚，按返回的 checks 修正后重试，最多两次。",
  "4. 成功后向用户说明：新增或修改了什么能力、怎么使用、如何回滚（operation id 与 generation id）。",
  "",
  "边界：",
  "- 不伪造能力；只能使用 plugin_inspect 确认存在的契约。",
  "- 不绕过审批与 operation 账本；生成代码、构建脚本、新增网络/文件系统权限、密钥访问需要遵守宿主返回的批准要求。",
  "- 低风险声明式变更（新增提示词、UI 贡献、trigger、workflow）可以直接应用；涉及宿主代码或进程内模块替换时必须如实声明 restart-required。",
  "- 同一任务自动应用最多 3 次；超出后停下来向用户说明现状并请求确认。",
  "- 既有任务继续固定旧 generation；不要声称能热替换正在运行的执行器模块。"
].join("\n");

function creationPromptContribution(): PromptSectionContributionV1 {
  return {
    id: CREATION_PROMPT_ID,
    title: "创造模式",
    priority: 900,
    scope: "global",
    characterBudget: 6_000,
    dependsOn: [],
    compose: () => CREATION_PERSONA
  };
}

const STANDARD_MODE: ModeContributionV1 = {
  id: HEARTH_MODE_STANDARD,
  displayName: "标准模式",
  description: "使用已安装的能力完成任务，不允许修改 Hearth 自身的插件 profile。",
  promptSectionIds: null,
  toolPolicy: { include: null, exclude: [] },
  selfModification: false,
  riskLevel: "low"
};

const CREATION_MODE: ModeContributionV1 = {
  id: HEARTH_MODE_CREATION,
  displayName: "创造模式",
  description: "可以用一句话改造 Hearth 自身：发现契约、生成计划、应用并 probe，失败自动回滚。",
  promptSectionIds: [NATIVE_SYSTEM_PROMPT_ID, CREATION_PROMPT_ID],
  toolPolicy: { include: null, exclude: [] },
  selfModification: true,
  riskLevel: "high"
};

export function standardModeManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(MODE_STANDARD_PLUGIN_ID, "Hearth Standard Mode", {
    modes: [{
      id: STANDARD_MODE.id,
      displayName: STANDARD_MODE.displayName,
      description: STANDARD_MODE.description,
      selfModification: STANDARD_MODE.selfModification,
      riskLevel: STANDARD_MODE.riskLevel
    }]
  });
  manifest.pluginType = "host";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "low";
  manifest.description = "Default capability mode: every installed capability, no self-modification tools.";
  return manifest;
}

export function creationModeManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(MODE_CREATION_PLUGIN_ID, "Hearth Creation Mode", {
    modes: [{
      id: CREATION_MODE.id,
      displayName: CREATION_MODE.displayName,
      description: CREATION_MODE.description,
      selfModification: CREATION_MODE.selfModification,
      riskLevel: CREATION_MODE.riskLevel
    }],
    prompts: [{
      id: CREATION_PROMPT_ID,
      title: "创造模式",
      priority: 900,
      scope: "global",
      characterBudget: 6_000,
      dependsOn: []
    }]
  });
  manifest.pluginType = "host";
  manifest.permissions.hostCode = true;
  manifest.riskLevel = "high";
  manifest.description = "Creation mode: the agent may change this Hearth profile through the audited plugin pipeline.";
  return manifest;
}

function ensureEntry(request: PluginGenerationRequestV1, manifest: HearthPluginManifestV1): void {
  const index = request.manifests.findIndex((item) => item.id === manifest.id);
  if (index >= 0) request.manifests[index] = manifest;
  else request.manifests.push(manifest);
  if (request.profile.entries.some((entry) => entry.pluginId === manifest.id)) return;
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

/** Add the standard and creation mode plugins to a generation request. */
export function ensureModePlugins(request: PluginGenerationRequestV1): PluginGenerationRequestV1 {
  const next = structuredClone(request);
  ensureEntry(next, standardModeManifest());
  ensureEntry(next, creationModeManifest());
  return next;
}

/** Runtime component for one mode plugin. */
export function createModeComponent(pluginId: string) {
  return (context: HearthPluginContext): void => {
    if (pluginId === MODE_CREATION_PLUGIN_ID) {
      context.modes.register(CREATION_MODE);
      context.prompts.register(creationPromptContribution());
      return;
    }
    context.modes.register(STANDARD_MODE);
  };
}
