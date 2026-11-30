import type { AgentTool, AgentToolDefinition, AgentToolEffect, AgentToolIdempotency, AgentToolResource } from "./types.ts";

/**
 * Static, auditable metadata for every builtin tool.
 *
 * The runtime already had an optional `effect` field, but nothing forced a tool
 * author to declare whether the call is safe to replay, which resources it
 * touches, or whether it needs an approval. Wave 7 makes those fields explicit
 * and linted so the operation ledger and the egress policy can reason about a
 * tool without guessing from its name.
 */
export interface ToolMetadata {
  effect: AgentToolEffect;
  idempotency: AgentToolIdempotency;
  resources: AgentToolResource[];
  approval: "never" | "on-write" | "always";
  audited: boolean;
  /** Short reason used by the security inspector and docs. */
  note: string;
}

const read = (resources: AgentToolResource[], note: string): ToolMetadata => ({
  effect: "read",
  idempotency: "idempotent",
  resources,
  approval: "never",
  audited: false,
  note
});

const write = (resources: AgentToolResource[], note: string): ToolMetadata => ({
  effect: "local_write",
  idempotency: "non-idempotent",
  resources,
  approval: "on-write",
  audited: true,
  note
});

export const TOOL_METADATA: Record<string, ToolMetadata> = {
  read_file: read(["filesystem"], "reads a bounded slice of one file"),
  read_desktop_file: read(["filesystem", "desktop"], "reads a file through the desktop helper"),
  read_tool_output: read(["filesystem"], "reads a spilled tool output"),
  read_document: read(["filesystem"], "extracts text from a document"),
  render_pdf_page: read(["filesystem"], "renders one PDF page as an image"),
  list_files: read(["filesystem"], "lists a directory"),
  search_text: read(["filesystem"], "literal text search"),
  glob: read(["filesystem"], "path glob search"),
  grep: read(["filesystem"], "regex search"),
  workflow: read(["filesystem"], "bounded read-only multi-step workflow"),
  write_file: write(["filesystem"], "creates or overwrites a file"),
  edit_file: write(["filesystem"], "applies an exact edit to a file"),
  apply_patch: write(["filesystem"], "applies a unified patch"),
  write_spreadsheet: write(["filesystem"], "writes an xlsx workbook"),
  write_document: write(["filesystem"], "writes a docx/text document"),
  shell: {
    effect: "unknown",
    idempotency: "non-idempotent",
    resources: ["process", "filesystem"],
    approval: "on-write",
    audited: true,
    note: "effect depends on the command; classified by effectForArgs"
  },
  shell_input: {
    effect: "local_write",
    idempotency: "non-idempotent",
    resources: ["process"],
    approval: "on-write",
    audited: true,
    note: "writes stdin to a live shell"
  },
  shell_output: read(["process"], "reads buffered shell output"),
  shell_wait: read(["process"], "waits for a shell job"),
  shell_resize: {
    effect: "local_write",
    idempotency: "non-idempotent",
    resources: ["process"],
    approval: "on-write",
    audited: false,
    note: "resizes a terminal"
  },
  shell_kill: {
    effect: "destructive",
    idempotency: "non-idempotent",
    resources: ["process"],
    approval: "always",
    audited: true,
    note: "kills a process tree"
  },
  todo_write: {
    effect: "local_write",
    idempotency: "idempotent",
    resources: ["task"],
    approval: "never",
    audited: true,
    note: "replaces the task todo list"
  },
  todo_read: read(["task"], "reads the task todo list"),
  run_tests: {
    effect: "local_write",
    idempotency: "non-idempotent",
    resources: ["process", "filesystem"],
    approval: "on-write",
    audited: true,
    note: "runs a test command in the workspace"
  },
  diagnostics: read(["filesystem", "process"], "collects compiler diagnostics"),
  submit_plan: {
    effect: "local_write",
    idempotency: "idempotent",
    resources: ["task"],
    approval: "never",
    audited: true,
    note: "submits the plan for approval"
  },
  rewind: {
    effect: "destructive",
    idempotency: "non-idempotent",
    resources: ["filesystem"],
    approval: "always",
    audited: true,
    note: "restores a file snapshot"
  },
  rewind_turn: {
    effect: "destructive",
    idempotency: "non-idempotent",
    resources: ["filesystem"],
    approval: "always",
    audited: true,
    note: "restores the workspace to an earlier turn"
  },
  capture_screen: read(["screen"], "captures the primary screen"),
  fetch_url: read(["network"], "fetches one URL with SSRF guards"),
  ask_user: {
    effect: "read",
    idempotency: "at-most-once",
    resources: ["user"],
    approval: "never",
    audited: true,
    note: "blocks on a user answer; replaying twice would double-ask"
  },
  finish_task: {
    effect: "local_write",
    idempotency: "idempotent",
    resources: ["task"],
    approval: "never",
    audited: true,
    note: "marks the task complete with a verdict"
  },
  memory_read: read(["memory"], "reads a repository memory entry"),
  memory_write: write(["memory"], "writes a repository memory entry"),
  memory_search: read(["memory"], "searches repository memory"),
  get_goal: read(["task"], "reads the goal contract"),
  create_goal: write(["task"], "creates a goal contract"),
  update_goal: write(["task"], "updates goal state or rounds")
};

/**
 * Metadata for a definition. Unknown tools (MCP servers, sub-agents, tests)
 * fall back to a conservative record instead of being treated as read-only.
 */
export function metadataForTool(definition: AgentToolDefinition): ToolMetadata {
  const declared = TOOL_METADATA[definition.name];
  if (declared) {
    return definition.effect && definition.effect !== declared.effect
      ? { ...declared, effect: definition.effect, note: `${declared.note}; definition overrides effect=${definition.effect}` }
      : declared;
  }
  return {
    effect: definition.effect ?? "unknown",
    idempotency: "non-idempotent",
    resources: ["process"],
    approval: definition.effect === "read" ? "never" : "on-write",
    audited: definition.effect !== "read",
    note: "external tool: no declared metadata"
  };
}

/** Merge the registry into tool definitions so the fields travel with the tool. */
export function applyToolMetadata(tools: AgentTool[]): AgentTool[] {
  return tools.map((tool) => {
    const metadata = metadataForTool(tool.definition);
    return {
      ...tool,
      definition: {
        ...tool.definition,
        effect: tool.definition.effect ?? metadata.effect,
        idempotency: tool.definition.idempotency ?? metadata.idempotency,
        resources: tool.definition.resources ?? metadata.resources,
        approval: tool.definition.approval ?? metadata.approval,
        audited: tool.definition.audited ?? metadata.audited
      }
    };
  });
}

export interface ToolMetadataIssue {
  tool: string;
  issue: string;
}

/**
 * Fail-closed schema lint. A builtin tool must declare a known effect, an
 * idempotency class, at least one resource, and an approval policy. Mutating
 * tools may not claim idempotency.
 */
export function lintToolMetadata(tools: AgentTool[]): ToolMetadataIssue[] {
  const issues: ToolMetadataIssue[] = [];
  for (const tool of tools) {
    const definition = tool.definition;
    if (!TOOL_METADATA[definition.name]) {
      issues.push({ tool: definition.name, issue: "missing explicit metadata entry" });
      continue;
    }
    const metadata = TOOL_METADATA[definition.name]!;
    if (!["read", "local_write", "external_write", "destructive", "unknown"].includes(metadata.effect)) {
      issues.push({ tool: definition.name, issue: `invalid effect ${metadata.effect}` });
    }
    if (metadata.resources.length === 0) {
      issues.push({ tool: definition.name, issue: "resources must not be empty" });
    }
    if (definition.idempotency && definition.idempotency !== metadata.idempotency) {
      issues.push({ tool: definition.name, issue: `definition idempotency=${definition.idempotency} contradicts registry=${metadata.idempotency}` });
    }
    if (
      metadata.effect !== "read"
      && metadata.effect !== "unknown"
      && metadata.idempotency === "idempotent"
      && metadata.resources.some((resource) => resource === "filesystem" || resource === "process" || resource === "network")
    ) {
      issues.push({ tool: definition.name, issue: "mutating external-state tool cannot be marked idempotent" });
    }
    if (metadata.effect === "destructive" && !metadata.audited) {
      issues.push({ tool: definition.name, issue: "destructive tool must be audited" });
    }
    if (metadata.resources.includes("network") && metadata.effect === "read" && metadata.approval === "always") {
      issues.push({ tool: definition.name, issue: "read-only network tool should not require unconditional approval" });
    }
  }
  return issues;
}

/** Effect used when a tool definition has no static effect and no dynamic override. */
export function effectFromMetadata(name: string): AgentToolEffect {
  return TOOL_METADATA[name]?.effect ?? "unknown";
}
