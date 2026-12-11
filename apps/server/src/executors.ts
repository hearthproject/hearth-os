import { EXECUTOR_IDS, type ExecutorId, type ModelProtocol, type TaskRecord } from "@hearth/core";
import type { HearthGenerationV1 } from "@hearth/plugin-api";
import type { ExecutionCapability } from "./chat.ts";

export interface ExecutorDescriptor {
  id: ExecutorId;
  name: string;
  description: string;
  capabilities: string[];
  provider?: string;
  experimental?: boolean;
  supportsResume?: boolean;
  modelProtocols?: ModelProtocol[];
  generationId?: string;
}

export const EXECUTORS: ExecutorDescriptor[] = [
  {
    id: "native",
    name: "Hearth 原生执行器",
    description: "使用当前配置的模型和任务授权工具直接完成工作；工作区或仓库任务会自动启用编码 profile，支持仓库分析、编辑、测试、计划和验证闭环。",
    capabilities: ["文件", "搜索", "网页", "通用交付", "代码", "仓库", "测试", "计划"]
  },
  {
    id: "codex",
    name: "Codex 执行器",
    description: "在隔离仓库中改代码、运行测试和构建，适合工程任务。",
    capabilities: ["代码", "仓库", "测试", "GitHub"]
  },
  {
    id: "deepseek-harness",
    name: "DeepSeek Harness",
    description: "通过官方 SDK/JSON-RPC 驱动完整 DeepSeek Harness 运行时，支持原生工具、会话恢复和完整事件流。",
    capabilities: ["代码", "仓库", "测试", "工具", "会话恢复", "GitHub"],
    provider: "DeepSeek",
    supportsResume: true
  }
];

let generationExecutors: ExecutorDescriptor[] = [];

/**
 * Replace the executor contributions from the active immutable generation.
 * Legacy descriptors remain available as a permanent compatibility surface.
 */
export function syncExecutorContributions(generation: HearthGenerationV1 | null): void {
  if (!generation) {
    generationExecutors = [];
    return;
  }
  generationExecutors = generation.contributions.executors
    .filter((contribution) => !EXECUTOR_IDS.includes(contribution.id as never))
    .map((contribution) => {
      const entry = generation.entries.find((candidate) => candidate.pluginId === contribution.id)
        ?? generation.entries.find((candidate) => candidate.manifest.contributions.executors.some((item) => item.id === contribution.id));
      const declaredProtocols = contribution.protocols ?? [];
      const modelProtocols = declaredProtocols.filter((protocol): protocol is ModelProtocol => (
        protocol === "openai-chat"
        || protocol === "openai-responses"
        || protocol === "anthropic-messages"
        || protocol === "gemini"
      ));
      return {
        id: contribution.id,
        name: contribution.displayName,
        description: contribution.description,
        capabilities: contribution.capabilities,
        supportsResume: contribution.supportsResume,
        generationId: generation.generationId,
        ...(entry ? { provider: entry.manifest.name } : {}),
        ...(modelProtocols.length ? { modelProtocols } : {})
      };
    });
}

export function listExecutors(): ExecutorDescriptor[] {
  return [...EXECUTORS, ...generationExecutors];
}

export function isRegisteredExecutorId(id: unknown): id is ExecutorId {
  return typeof id === "string" && listExecutors().some((executor) => executor.id === id);
}

export function executorFallbackOrder(): ExecutorId[] {
  const dynamic = generationExecutors.map((executor) => executor.id).filter((id) => !EXECUTOR_FALLBACK_ORDER.includes(id));
  return [...EXECUTOR_FALLBACK_ORDER, ...dynamic];
}

export function resolveExecutorId(task: TaskRecord): ExecutorId {
  return task.executorId ?? "native";
}

export function executorName(id: ExecutorId): string {
  return listExecutors().find((executor) => executor.id === id)?.name ?? id;
}

export function executorModelProtocols(id: ExecutorId): ModelProtocol[] | null {
  return listExecutors().find((executor) => executor.id === id)?.modelProtocols ?? null;
}

const CAPABILITY_SUPPORT: Record<ExecutionCapability, ExecutorId[]> = {
  github: ["native", "codex", "deepseek-harness"],
  "desktop-capture": ["native"]
};

export const EXECUTOR_FALLBACK_ORDER: ExecutorId[] = [
  "deepseek-harness",
  "codex",
  "native"
];

function executorSupportsCapability(id: ExecutorId, capability?: ExecutionCapability): boolean {
  if (!capability) return true;
  const declared = listExecutors().find((executor) => executor.id === id)?.capabilities ?? [];
  return CAPABILITY_SUPPORT[capability].includes(id) || declared.includes(capability);
}

function capabilityLabel(capability: ExecutionCapability): string {
  return capability === "github" ? "GitHub 仓库任务" : "桌面截图任务";
}

export function resolveExecutorFromEnabled(
  preferred: ExecutorId,
  enabled: Record<ExecutorId, boolean>,
  available: Record<ExecutorId, boolean> = defaultExecutorAvailability(),
  capability?: ExecutionCapability,
  fallbackOrder: ExecutorId[] = executorFallbackOrder()
): { executorId: ExecutorId | null; reroutedFrom: ExecutorId | null; reason: string | null } {
  if (enabled[preferred] && available[preferred] && executorSupportsCapability(preferred, capability)) {
    return { executorId: preferred, reroutedFrom: null, reason: null };
  }
  for (const candidate of fallbackOrder) {
    if (candidate === preferred) continue;
    if (enabled[candidate] && available[candidate] && executorSupportsCapability(candidate, capability)) {
      return {
        executorId: candidate,
        reroutedFrom: preferred,
        reason: enabled[preferred] && available[preferred]
          ? `${executorName(preferred)}不支持这项任务所需的能力`
          : enabled[preferred]
            ? `${executorName(preferred)}当前不可用`
            : `${executorName(preferred)}已关闭`
      };
    }
  }
  return {
    executorId: null,
    reroutedFrom: null,
    reason: capability ? `${capabilityLabel(capability)}没有已启用的执行器可用` : null
  };
}

export function resolveExecutorLocked(
  preferred: ExecutorId,
  enabled: Record<ExecutorId, boolean>,
  available: Record<ExecutorId, boolean> = defaultExecutorAvailability(),
  capability?: ExecutionCapability
): { executorId: ExecutorId | null; reroutedFrom: null; reason: string | null } {
  if (!enabled[preferred]) {
    return { executorId: null, reroutedFrom: null, reason: "它已关闭" };
  }
  if (!available[preferred]) {
    return { executorId: null, reroutedFrom: null, reason: "它当前不可用" };
  }
  if (!executorSupportsCapability(preferred, capability)) {
    return { executorId: null, reroutedFrom: null, reason: "它不支持这项任务所需的能力" };
  }
  return { executorId: preferred, reroutedFrom: null, reason: null };
}

function defaultExecutorAvailability(): Record<ExecutorId, boolean> {
  const available = {} as Record<ExecutorId, boolean>;
  for (const executor of listExecutors()) available[executor.id] = executor.id === "native";
  return available;
}

