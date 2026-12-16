import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createBuiltinTools } from "@hearth/agent-runtime";
import { buildServer } from "./app.ts";
import { NATIVE_SYSTEM_PROMPT_ID } from "./plugin-first-party-runtime.ts";
import { SecretBox } from "./secrets.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/**
 * Frozen capability baseline.
 *
 * Before the runtime was fully generation-driven, these capabilities came from
 * static assembly. The generation must keep every one of them reachable; this
 * test replaces the retired static/shadow comparator with a regression guard.
 */
const BASELINE_EXECUTORS = ["native", "codex", "deepseek-harness"];
const BASELINE_DOMAIN_TOOLS = [
  "get_entity",
  "get_entity_state",
  "get_relations",
  "get_decision",
  "list_commitments",
  "propose_memory",
  "library_search",
  "library_read",
  "library_summary",
  "library_tree",
  "load_skill",
  "read_skill_resource",
  "search_skills",
  "install_skill",
  "expand_ref",
  "browser_open",
  "web_search"
];
const BASELINE_RUN_TOOLS = ["goals", "mcp", "jobs", "subagents"];

describe("generation capability parity", () => {
  it("keeps every previously statically assembled capability reachable from the pinned generation", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-parity-"));
    roots.push(root);
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const app = await buildServer({
      store,
      serveWeb: false,
      startScheduler: false,
      startMaintenance: false,
      dataDir: join(root, "data"),
      secretBox: new SecretBox(Buffer.alloc(32, 7)),
      libraryEmbeddingProvider: null,
      librarySummaryGenerator: null
    });
    try {
      const capability = app.pluginHost.capabilitiesFor();
      const toolNames = new Set(capability.tools.map((tool) => tool.descriptor.name));

      for (const tool of createBuiltinTools()) {
        expect(toolNames.has(tool.definition.name), `builtin tool ${tool.definition.name}`).toBe(true);
      }
      // The browser domain only registers tools when the browser is enabled.
      const expectedDomainTools = BASELINE_DOMAIN_TOOLS.filter((name) => name !== "browser_open");
      for (const name of expectedDomainTools) expect(toolNames.has(name), `domain tool ${name}`).toBe(true);

      expect(new Set(capability.executors.map((executor) => executor.id))).toEqual(new Set(BASELINE_EXECUTORS));
      expect(capability.prompts.some((prompt) => prompt.id === NATIVE_SYSTEM_PROMPT_ID)).toBe(true);
      expect(new Set(capability.runToolEntries.map((entry) => entry.contribution.id))).toEqual(new Set(BASELINE_RUN_TOOLS));
      expect(app.pluginHost.generation?.activation).not.toBe("rejected");
    } finally {
      await app.close();
      store.close();
    }
  }, 30_000);
});
