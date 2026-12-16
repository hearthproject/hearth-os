import type { PluginListEntryV1 } from "@hearth/plugin-api";

export type PluginGroupId = "modes" | "core" | "executor" | "domain" | "local";

export const PLUGIN_GROUP_ORDER: readonly PluginGroupId[] = ["core", "executor", "domain", "local"];

export const PLUGIN_GROUP_LABEL: Record<PluginGroupId, string> = {
  modes: "能力模式",
  core: "基础能力",
  executor: "执行器",
  domain: "领域能力",
  local: "已安装插件"
};

export const PLUGIN_GROUP_HINT: Record<PluginGroupId, string> = {
  modes: "决定工具面、提示词面与是否允许改造自身。",
  core: "内核与第一方基础能力，随 generation 固定。",
  executor: "可选执行后端，任务固定启动时的执行器。",
  domain: "领域工具，禁用后新任务不再获得该能力。",
  local: "通过安装或创造模式加入的插件。"
};

export function pluginGroup(pluginId: string): PluginGroupId {
  if (pluginId.startsWith("hearth.mode.")) return "modes";
  if (pluginId.startsWith("hearth.executor.")) return "executor";
  if (pluginId.startsWith("hearth.domain.")) return "domain";
  if (pluginId.startsWith("hearth.")) return "core";
  return "local";
}

export interface PluginGroupView<T> {
  id: PluginGroupId;
  label: string;
  hint: string;
  plugins: T[];
}

/** Group plugins for display; mode plugins render in the mode section instead. */
export function groupPlugins<T extends { id: string }>(plugins: readonly T[]): PluginGroupView<T>[] {
  const buckets = new Map<PluginGroupId, T[]>();
  for (const plugin of plugins) {
    const group = pluginGroup(plugin.id);
    if (group === "modes") continue;
    const bucket = buckets.get(group) ?? [];
    bucket.push(plugin);
    buckets.set(group, bucket);
  }
  return PLUGIN_GROUP_ORDER
    .filter((id) => (buckets.get(id)?.length ?? 0) > 0)
    .map((id) => ({
      id,
      label: PLUGIN_GROUP_LABEL[id],
      hint: PLUGIN_GROUP_HINT[id],
      plugins: buckets.get(id) ?? []
    }));
}

export const PLUGIN_TYPE_LABEL: Record<PluginListEntryV1["type"], string> = {
  declarative: "声明式",
  worker: "隔离进程",
  host: "宿主插件",
  mcp: "MCP",
  ui: "界面"
};

export const PLUGIN_RISK_LABEL: Record<PluginListEntryV1["riskLevel"], string> = {
  low: "低",
  medium: "中",
  high: "高",
  critical: "关键"
};

export const PLUGIN_SOURCE_LABEL: Record<string, string> = {
  builtin: "内置",
  npm: "npm",
  git: "Git",
  tarball: "压缩包",
  local: "本地"
};

export const PLUGIN_ACTIVATION_LABEL: Record<string, string> = {
  active: "已激活",
  degraded: "降级",
  rejected: "已拒绝",
  "restart-required": "需重启"
};

export const PLUGIN_STATE_LABEL: Record<string, string> = {
  pending: "等待激活",
  loading: "加载中",
  active: "运行中",
  updating: "更新中",
  failed: "失败",
  unloading: "卸载中",
  disposed: "已停止"
};

export const TRIGGER_KIND_LABEL: Record<string, string> = {
  cron: "定时",
  event: "事件",
  webhook: "Webhook",
  "file-change": "文件变化",
  manual: "手动"
};

export const WORKFLOW_RUN_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消"
};

export const OPERATION_APPLICATION_LABEL: Record<string, string> = {
  applied: "已应用",
  "restart-required": "需重启",
  overridden: "被覆盖",
  failed: "失败",
  cancelled: "已取消"
};

export const OPERATION_PHASE_LABEL: Record<string, string> = {
  started: "进行中",
  settled: "已结束",
  unknown: "状态未知"
};

export const OPERATION_STAGE_LABEL: Record<string, string> = {
  plan: "计划",
  apply: "应用",
  config: "配置",
  activation: "激活",
  verification: "验证",
  dispose: "卸载",
  rollback: "回滚",
  "package-install": "安装插件包",
  "package-committed": "插件包已提交",
  "package-rollback": "插件包已回滚",
  "package-recovery": "插件包恢复",
  "startup": "启动初始化"
};

export const PLUGIN_TARGET_KIND_LABEL: Record<string, string> = {
  plugin: "插件",
  profile: "profile",
  bundle: "插件包集合",
  generation: "generation",
  workflow: "工作流"
};

export const DIAGNOSTIC_SEVERITY_LABEL: Record<string, string> = {
  info: "提示",
  warning: "警告",
  error: "错误",
  fatal: "严重"
};

/** Translate a value through a label map; unknown values keep their raw text. */
export function labelOf(map: Record<string, string>, value: string | null | undefined, fallback = "—"): string {
  if (!value) return fallback;
  return map[value] ?? value;
}

/** Split a capability list into the first `limit` items plus the remainder. */
export function splitCapabilities(list: readonly string[], limit = 8): { shown: string[]; hidden: number } {
  return { shown: list.slice(0, limit), hidden: Math.max(0, list.length - limit) };
}

/** Turn `tool:read_file` / `prompt:hearth.prompt.native-system` into readable labels. */
export function capabilityLabel(value: string): string {
  const separator = value.indexOf(":");
  if (separator <= 0) return value;
  const kind = value.slice(0, separator);
  const name = value.slice(separator + 1);
  if (kind === "prompt") return name === "hearth.prompt.native-system" ? "原生系统提示词" : `提示词 ${name}`;
  if (kind === "executor") return `执行器 ${name}`;
  if (kind === "route") return `接口 ${name}`;
  if (kind === "ui") return `界面 ${name}`;
  if (kind === "trigger") return `触发 ${name}`;
  if (kind === "workflow") return `工作流 ${name}`;
  return name;
}

/**
 * Humanize stored operation descriptions.
 *
 * Older installs recorded English verbs; keep them readable without rewriting
 * the audit ledger.
 */
export function operationRequestLabel(value: string | null | undefined): string {
  if (!value) return "插件操作";
  if (value === "Initialize Hearth plugin profile") return "初始化插件 profile";
  if (value.startsWith("install ")) return `安装插件：${value.slice("install ".length)}`;
  if (value.startsWith("configure ")) return `配置插件：${value.slice("configure ".length)}`;
  if (value.startsWith("enable ")) return `启用插件：${value.slice("enable ".length)}`;
  if (value.startsWith("disable ")) return `停用插件：${value.slice("disable ".length)}`;
  if (value.startsWith("remove ")) return `移除插件：${value.slice("remove ".length)}`;
  if (value.startsWith("rollback ")) return `回滚操作：${value.slice("rollback ".length)}`;
  return value;
}
