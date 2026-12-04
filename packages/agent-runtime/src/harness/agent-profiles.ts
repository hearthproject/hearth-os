import type { RunBudget } from "@hearth/core";
import type { HarnessMode } from "../types.ts";

export type SubagentType = "explore" | "plan" | "review" | "implement" | "general-purpose";

export interface AgentProfile {
  type: SubagentType;
  description: string;
  tools: string[];
  mode: HarnessMode;
  isolation: "readonly" | "worktree";
  budget: RunBudget;
  outputContract: string;
}

const READ_TOOLS = [
  "read_file",
  "read_document",
  "render_pdf_page",
  "list_files",
  "search_text",
  "glob",
  "grep",
  "todo_read",
  "shell",
  "shell_output",
  "shell_wait",
  "memory_read",
  "memory_search",
  "finish_task"
];

const EXPLORE_TOOLS = [...READ_TOOLS];
const PLAN_TOOLS = [...READ_TOOLS, "todo_write"];
const REVIEW_TOOLS = [...READ_TOOLS];

export const AGENT_PROFILES: Record<SubagentType, AgentProfile> = {
  explore: {
    type: "explore",
    description: "Locate files, symbols and call chains quickly. Read-only; return evidence with file:line.",
    tools: EXPLORE_TOOLS,
    mode: "plan",
    isolation: "readonly",
    budget: { maxTurns: 40, maxToolCalls: 60, maxTokens: 160_000, maxDurationMs: 20 * 60_000 },
    outputContract: "Return a compact file list, key line numbers, conclusions and open questions. Do not edit."
  },
  plan: {
    type: "plan",
    description: "Analyze architecture and produce an implementation plan with risks. Read-only.",
    tools: PLAN_TOOLS,
    mode: "plan",
    isolation: "readonly",
    budget: { maxTurns: 60, maxToolCalls: 100, maxTokens: 300_000, maxDurationMs: 30 * 60_000 },
    outputContract: "Return ordered steps, 3-5 key files and concrete risks. Do not edit."
  },
  review: {
    type: "review",
    description: "Review the current diff for bugs, security and test gaps. Read-only.",
    tools: REVIEW_TOOLS,
    mode: "plan",
    isolation: "readonly",
    budget: { maxTurns: 50, maxToolCalls: 80, maxTokens: 240_000, maxDurationMs: 25 * 60_000 },
    outputContract: "Return findings sorted by severity, each with file:line and a suggested fix. Do not edit."
  },
  implement: {
    type: "implement",
    description: "Implement an isolated task in a worktree, run tests and commit. Never merge or push.",
    tools: [],
    mode: "build",
    isolation: "worktree",
    budget: { maxTurns: 120, maxToolCalls: 240, maxTokens: 800_000, maxDurationMs: 60 * 60_000 },
    outputContract: "Return a summary, changed files, test results and the commit SHA. Do not merge or push."
  },
  "general-purpose": {
    type: "general-purpose",
    description: "Implement an isolated task in a worktree, run tests and commit.",
    tools: [],
    mode: "build",
    isolation: "worktree",
    budget: { maxTurns: 100, maxToolCalls: 200, maxTokens: 600_000, maxDurationMs: 50 * 60_000 },
    outputContract: "Return a summary, changed files, test results and the commit SHA. Do not merge or push."
  }
};

export function agentProfile(type: string): AgentProfile | null {
  return type in AGENT_PROFILES ? AGENT_PROFILES[type as SubagentType] : null;
}

export function subagentTypes(): SubagentType[] {
  return Object.keys(AGENT_PROFILES) as SubagentType[];
}
