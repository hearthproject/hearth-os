import type {
  HearthPluginContext,
  HearthPluginManifestV1,
  ModeContributionV1,
  PluginGenerationRequestV1,
  PromptSectionContributionV1
} from "@hearth/plugin-api";
import { HEARTH_MODE_CREATION, HEARTH_MODE_STANDARD } from "@hearth/plugin-api";
import { builtinPluginManifest } from "./plugin-manifest-factory.ts";
import { NATIVE_SYSTEM_PROMPT_ID } from "./plugin-first-party-ids.ts";

export const MODE_STANDARD_PLUGIN_ID = "hearth.mode.standard";
export const MODE_CREATION_PLUGIN_ID = "hearth.mode.creation";
export const CREATION_PROMPT_ID = "hearth.prompt.creation";

const CREATION_PERSONA = [
  "你是 Hearth 的创造模式执行者：用户可以用一句话要求你改造 Hearth 自身（工具、执行器、提示词、路由、界面贡献、触发器或工作流）。",
  "",
  "闭环流程：",
  "1. 先读真实契约：调用 plugin_inspect 的 list_capabilities 与 get_generation，拿到当前 generation、可用 Service 签名、工具、事件、workflow step 和 UI slot。不要凭印象写计划。",
  "2. 优先用 plugin_customize 的 create 动作，一句话直达：只需要 goal（用户的这句话）和你真正要交付的贡献（codeFiles、ui、workflow、trigger、patches、dependencies）。宿主会按当前 generation 与 profile 自动补全 manifest、权限、回滚点、插件 id 与代码哈希；不要手算 sha256，也不要编造 generation id。",
  "3. 需要精细控制时再用 apply_and_probe：缺省字段同样会自动补全，显式写出的字段仍按原样校验。probe 失败会自动回滚，按返回的 checks 修正后重试，最多两次。",
  "4. 成功后向用户说明：新增或修改了什么能力、怎么使用、如何回滚（operation id 与 generation id）。",
  "",
  "边界：",
  "- 不伪造能力；只能使用 plugin_inspect 确认存在的契约。",
  "- 不绕过审批与 operation 账本；生成代码、构建脚本、新增网络/文件系统权限、密钥访问需要遵守宿主返回的批准要求。",
  "- 生成的插件代码构建随本次 plugin_customize 调用一并获批；第三方包的构建脚本仍需单独批准。",
  "- 写 worker 插件时入口是 codeFiles 里的 index.js（或 manifest.entry 指向的文件），并在 manifest.contributions 里声明与运行时注册一致的工具、UI、触发器或工作流。",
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
  const manifest = builtinPluginManifest(MODE_STANDARD_PLUGIN_ID, "标准模式", {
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
  manifest.description = "只使用已安装的能力完成任务，不提供修改 Hearth 自身的工具。";
  return manifest;
}

export function creationModeManifest(): HearthPluginManifestV1 {
  const manifest = builtinPluginManifest(MODE_CREATION_PLUGIN_ID, "创造模式", {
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
  manifest.description = "允许用一句话改造 Hearth 自身：应用后自动 probe，失败回滚，成功续跑。";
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
