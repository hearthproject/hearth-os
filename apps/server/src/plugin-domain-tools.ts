import type { TaskRecord } from "@hearth/core";
import type { AgentTool } from "@hearth/agent-runtime";
import type {
  HearthPluginContext,
  RunSurfaceV1,
  RuntimeToolContributionV1,
  ToolResultV1
} from "@hearth/plugin-api";
import { BROWSER_ENABLED } from "./config.ts";
import { wantsPublicWebResearch } from "./task-intent.ts";
import { createPersonalReadTools } from "./personal-tools.ts";
import { createMemoryProposalTools } from "./memory-tools.ts";
import { createLibraryTools } from "./library/tools.ts";
import { createSkillTools } from "./skill-tools.ts";
import { createBrowserTools } from "./browser-tools.ts";
import type { HearthService } from "./service.ts";
import type { OntologyService } from "./ontology.ts";
import type { MemoryService } from "./memory.ts";
import type { GoalService } from "./goals.ts";
import type { McpToolProvider } from "./mcp-tools.ts";
import type { BackgroundToolService } from "./background-tools.ts";
import type { LibraryService } from "./library/service.ts";
import type { SkillService } from "./skills/service.ts";
import type { WebSearchService } from "./web-search.ts";
import type { BrowserSessionManager } from "./browser-session.ts";
import type { BrowserEvidenceStore } from "./browser-evidence.ts";
import type { PluginRunScopeV1 } from "./plugin-run-scope.ts";
import { pluginRunScopeFor } from "./plugin-run-scope.ts";
import {
  agentContextFromCall,
  jsonToolDescriptor,
  pluginResultFromAgent,
  toolDescriptorFor,
  type ToolContributionMarker
} from "./plugin-tool-bridge.ts";

/**
 * Domains whose contributed tools are fully described by host singletons and
 * only need run data at execution time.
 *
 * Jobs, subagents and MCP selection stay run-scoped: their tool sets depend on
 * per-run limits and the task's selected servers, so they are materialized per
 * run instead of once per generation.
 */
export const GENERATION_TOOL_DOMAINS = [
  "personal",
  "memory",
  "context",
  "webSearch",
  "browser",
  "library",
  "skills"
] as const;

export type GenerationToolDomain = (typeof GENERATION_TOOL_DOMAINS)[number];

export interface DomainToolSources {
  service: HearthService;
  ontology: OntologyService;
  memory: MemoryService;
  goals: GoalService | null;
  mcpServers: McpToolProvider | null;
  background: BackgroundToolService | null;
  library: LibraryService | null;
  skills: SkillService | null;
  webSearch: WebSearchService | null;
  browserSessions: BrowserSessionManager | null;
  browserEvidence: BrowserEvidenceStore | null;
  browserRecipesDir: string;
  expandRefTool(packId: string): AgentTool;
  emitEvent(type: string, payload: Record<string, unknown>, context: { taskId: string; runId: string | null }): void;
}

const RUN_SCOPED_DOMAINS = new Set<GenerationToolDomain>(["memory", "context", "browser"]);

/** A task stand-in used only to enumerate tool definitions at mount time. */
const ENUMERATION_TASK = null as unknown as TaskRecord;

const EMPTY_SCOPE: PluginRunScopeV1 = {
  runId: "",
  taskId: "",
  generationId: null,
  task: ENUMERATION_TASK,
  outDir: "",
  goalId: null,
  contextPackId: null,
  mcpServerIds: [],
  allowWebResearch: false,
  subagents: null,
  registeredAt: 0
};

const scopeCache = new WeakMap<PluginRunScopeV1, Map<GenerationToolDomain, AgentTool[]>>();
const staticCache = new Map<GenerationToolDomain, AgentTool[]>();

function buildDomainTools(domain: GenerationToolDomain, sources: DomainToolSources, scope: PluginRunScopeV1): AgentTool[] {
  switch (domain) {
    case "personal":
      return createPersonalReadTools({ service: sources.service, ontology: sources.ontology });
    case "memory":
      return createMemoryProposalTools({ memory: sources.memory, taskId: scope.taskId, runId: scope.runId });
    case "context":
      return [sources.expandRefTool(scope.contextPackId ?? "")];
    case "webSearch":
      return sources.webSearch ? [sources.webSearch.tool()] : [];
    case "browser":
      if (!sources.browserSessions || !sources.browserEvidence) return [];
      return createBrowserTools({
        taskId: scope.taskId,
        runId: scope.runId || null,
        sessions: sources.browserSessions,
        evidence: sources.browserEvidence,
        recipesDir: sources.browserRecipesDir,
        onEvent: (type, payload) => sources.emitEvent(type, payload, {
          taskId: scope.taskId,
          runId: scope.runId || null
        })
      });
    case "library":
      return sources.library ? createLibraryTools(sources.library) : [];
    case "skills":
      return sources.skills
        ? createSkillTools({ skills: sources.skills, taskId: scope.taskId || null, runId: scope.runId || null })
        : [];
    default:
      return [];
  }
}

/** Tool definitions for one domain, independent of any run. */
export function domainTools(domain: GenerationToolDomain, sources: DomainToolSources): AgentTool[] {
  const cached = staticCache.get(domain);
  if (cached) return cached;
  const tools = buildDomainTools(domain, sources, EMPTY_SCOPE);
  staticCache.set(domain, tools);
  return tools;
}

function toolsForScope(domain: GenerationToolDomain, sources: DomainToolSources, scope: PluginRunScopeV1 | null): AgentTool[] {
  if (!scope) return domainTools(domain, sources);
  let perScope = scopeCache.get(scope);
  if (!perScope) {
    perScope = new Map();
    scopeCache.set(scope, perScope);
  }
  const cached = perScope.get(domain);
  if (cached) return cached;
  const tools = buildDomainTools(domain, sources, scope);
  perScope.set(domain, tools);
  return tools;
}

function webSearchEnabled(sources: DomainToolSources, surface: RunSurfaceV1): boolean {
  if (!sources.webSearch || !sources.webSearch.view().enabled) return false;
  return wantsPublicWebResearch(`${surface.taskTitle}\n${surface.taskGoal}`) || surface.networkHosts.includes("*");
}

function markerFor(domain: GenerationToolDomain, sources: DomainToolSources): ToolContributionMarker {
  const marker: ToolContributionMarker = {};
  if (RUN_SCOPED_DOMAINS.has(domain)) marker.requiresRunScope = true;
  if (domain === "context") marker.enabled = (surface) => surface.contextPackId !== null;
  if (domain === "browser") marker.enabled = () => BROWSER_ENABLED;
  if (domain === "webSearch") marker.enabled = (surface) => webSearchEnabled(sources, surface);
  return marker;
}

function contributionFor(
  domain: GenerationToolDomain,
  sources: DomainToolSources,
  tool: AgentTool
): RuntimeToolContributionV1 {
  const marker = markerFor(domain, sources);
  return {
    descriptor: toolDescriptorFor(tool, marker),
    async execute(input, context): Promise<ToolResultV1> {
      const scope = pluginRunScopeFor({ runId: context.runId, taskId: context.taskId });
      if (marker.requiresRunScope && !scope) {
        return {
          content: `工具 ${tool.definition.name} 需要运行期上下文（任务、目标、上下文包或浏览器会话），当前调用没有 run scope。`,
          isError: true,
          error: { code: "RUN_SCOPE_MISSING", detail: { tool: tool.definition.name, domain } }
        };
      }
      const resolved = toolsForScope(domain, sources, scope).find((candidate) => candidate.definition.name === tool.definition.name);
      if (!resolved) {
        return {
          content: `工具 ${tool.definition.name} 在当前运行期不可用。`,
          isError: true,
          error: { code: "TOOL_UNAVAILABLE", detail: { tool: tool.definition.name, domain } }
        };
      }
      try {
        return pluginResultFromAgent(await resolved.execute(input, agentContextFromCall(context)));
      } catch (error) {
        return {
          content: error instanceof Error ? error.message : String(error),
          isError: true,
          error: { code: "TOOL_EXECUTION_FAILED", detail: { tool: tool.definition.name, domain } }
        };
      }
    },
    async probe() {
      return { ok: true, message: `${tool.definition.name} 绑定到 ${domain} 域工具工厂` };
    }
  };
}

/** Register every generation-scoped tool of one domain. */
export function createDomainToolsComponent(domain: GenerationToolDomain, sources: DomainToolSources) {
  return (context: HearthPluginContext): void => {
    const resolved = resolveInjectedSources(domain, sources, context);
    for (const tool of domainTools(domain, resolved)) context.tools.register(contributionFor(domain, resolved, tool));
  };
}

/**
 * Replace host-singleton fields with the domain service implementation.
 *
 * The service is the seam: a profile can swap the provider without changing the
 * tool factories. Missing sources keep the domain inactive instead of binding a
 * placeholder service.
 */
function resolveInjectedSources(
  domain: GenerationToolDomain,
  sources: DomainToolSources,
  context: HearthPluginContext
): DomainToolSources {
  if (domain === "library" && sources.library) {
    return { ...sources, library: context.inject<LibraryService>("hearth.library") };
  }
  if (domain === "browser" && sources.browserSessions && sources.browserEvidence) {
    const browser = context.inject<{
      sessions: BrowserSessionManager | null;
      evidence: BrowserEvidenceStore | null;
    }>("hearth.browser");
    return {
      ...sources,
      browserSessions: browser.sessions ?? sources.browserSessions,
      browserEvidence: browser.evidence ?? sources.browserEvidence
    };
  }
  return sources;
}

/** JSON-only descriptors for the generation manifest (no runtime hooks). */
export function domainToolDescriptors(domain: GenerationToolDomain, sources: DomainToolSources) {
  return domainTools(domain, sources).map((tool) => jsonToolDescriptor(toolDescriptorFor(tool)));
}
