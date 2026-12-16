import type { AgentTool } from "@hearth/agent-runtime";
import type {
  HearthPluginContext,
  RunToolContributionV1,
  RunToolDescriptorV1,
  RunToolFactoryContextV1,
  RuntimeToolContributionV1
} from "@hearth/plugin-api";
import type { PluginHost } from "./plugin-host.ts";
import type { DomainToolSources } from "./plugin-domain-tools.ts";
import { pluginRunScopeFor } from "./plugin-run-scope.ts";
import { agentToolForContribution, runtimeToolContributionFor } from "./plugin-tool-bridge.ts";
import { createControlGoalTools } from "./goal-tools.ts";
import { createMcpTools } from "./mcp-tools.ts";
import { createJobTools } from "./job-tools.ts";

/**
 * Domains whose tool set is decided by the run instead of the generation.
 *
 * Goal tools need the task's goal, MCP tools need the task's selected servers,
 * and job tools need the run's delegation manager. Everything else is a plain
 * generation contribution (see plugin-domain-tools.ts).
 */
export const RUN_TOOL_DOMAINS = ["goals", "mcp", "jobs", "subagents"] as const;

export type RunToolDomain = (typeof RUN_TOOL_DOMAINS)[number];

export function isRunToolDomain(domain: string): domain is RunToolDomain {
  return (RUN_TOOL_DOMAINS as readonly string[]).includes(domain);
}

const DESCRIPTIONS: Record<RunToolDomain, string> = {
  goals: "按任务目标提供 get_goal / update_goal 控制工具",
  mcp: "按任务选择的 MCP 服务器提供 mcp__* 工具",
  jobs: "按运行期后台任务与子 Agent 管理器提供 job_* 工具",
  subagents: "团队模式下提供委派工具与成员生命周期工具"
};

export function domainRunToolDescriptor(domain: RunToolDomain): RunToolDescriptorV1 {
  return { id: domain, description: DESCRIPTIONS[domain] };
}

function createGoalContributions(sources: DomainToolSources, input: RunToolFactoryContextV1): RuntimeToolContributionV1[] {
  if (!sources.goals || !input.goalId) return [];
  const task = sources.service.store.getTask(input.taskId);
  if (!task) return [];
  return createControlGoalTools({
    goals: sources.goals,
    goalId: input.goalId,
    task,
    outDir: input.outDir
  }).map((tool) => runtimeToolContributionFor(tool));
}

function createMcpContributions(sources: DomainToolSources, input: RunToolFactoryContextV1): RuntimeToolContributionV1[] {
  if (!sources.mcpServers) return [];
  return createMcpTools(sources.mcpServers, input.mcpServerIds).map((tool) => runtimeToolContributionFor(tool));
}

function createJobContributions(sources: DomainToolSources, input: RunToolFactoryContextV1): RuntimeToolContributionV1[] {
  const scope = pluginRunScopeFor({ runId: input.runId, taskId: input.taskId });
  const subagents = scope?.subagents?.manager ?? null;
  if (!sources.background && !subagents) return [];
  return createJobTools({
    owner: { taskId: input.taskId, runId: input.runId },
    background: sources.background,
    subagents
  }).map((tool) => runtimeToolContributionFor(tool));
}

function createSubagentContributions(input: RunToolFactoryContextV1): RuntimeToolContributionV1[] {
  if (input.agentMode !== "team") return [];
  const scope = pluginRunScopeFor({ runId: input.runId, taskId: input.taskId });
  const subagents = scope?.subagents ?? null;
  if (!subagents) return [];
  const tools = [...subagents.lifecycleTools()];
  const delegation = subagents.delegationTool();
  if (delegation) tools.push(delegation);
  return tools.map((tool) => runtimeToolContributionFor(tool));
}

function runToolContribution(domain: RunToolDomain, sources: DomainToolSources): RunToolContributionV1 {
  return {
    id: domain,
    description: DESCRIPTIONS[domain],
    create: (input) => contributionsForDomain(domain, sources, input)
  };
}

const DOMAIN_PLUGIN_IDS: Record<RunToolDomain, string> = {
  goals: "hearth.domain.goals",
  mcp: "hearth.domain.mcp",
  jobs: "hearth.domain.jobs",
  subagents: "hearth.domain.subagents"
};

function contributionsForDomain(
  domain: RunToolDomain,
  sources: DomainToolSources,
  input: RunToolFactoryContextV1
): RuntimeToolContributionV1[] {
  if (domain === "goals") return createGoalContributions(sources, input);
  if (domain === "mcp") return createMcpContributions(sources, input);
  if (domain === "subagents") return createSubagentContributions(input);
  return createJobContributions(sources, input);
}

/**
 * Host-less embedders (scheduler-only tests) run the same domain factories
 * without a plugin host. Production always goes through the generation-pinned
 * `runTools` contributions.
 */
export function createHostlessRunToolAgentTools(
  sources: DomainToolSources,
  input: RunToolFactoryContextV1,
  onError?: (error: RunToolError) => void
): AgentTool[] {
  const tools: AgentTool[] = [];
  for (const domain of RUN_TOOL_DOMAINS) {
    try {
      for (const contribution of contributionsForDomain(domain, sources, input)) {
        tools.push(agentToolForContribution(DOMAIN_PLUGIN_IDS[domain], contribution, input.generationId));
      }
    } catch (error) {
      onError?.({ domain, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return tools;
}

/** Register the run-scoped tool factory for one domain. */
export function createDomainRunToolsComponent(domain: RunToolDomain, sources: DomainToolSources) {
  return (context: HearthPluginContext): void => {
    context.runTools.register(runToolContribution(domain, sources));
  };
}

export interface RunToolError {
  domain: string;
  message: string;
}

/**
 * Materialize the pinned generation's run-scoped tools for one run.
 *
 * A failing factory is reported through `onError` and does not abort the run;
 * the remaining domains still contribute their tools.
 */
export async function createRunToolAgentTools(
  host: PluginHost | null | undefined,
  generationId: string | null,
  input: RunToolFactoryContextV1,
  onError?: (error: RunToolError) => void
): Promise<AgentTool[]> {
  if (!host) return [];
  const entries = host.capabilitiesFor(generationId).runToolEntries;
  const tools: AgentTool[] = [];
  for (const { pluginId, contribution } of entries) {
    try {
      const created = await contribution.create(input);
      for (const item of created) tools.push(agentToolForContribution(pluginId, item, generationId ?? contribution.id));
    } catch (error) {
      onError?.({
        domain: contribution.id,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return tools;
}
