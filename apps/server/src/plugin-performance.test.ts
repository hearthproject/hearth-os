import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createBuiltinTools } from "@hearth/agent-runtime";
import {
  ToolCatalog,
  toolCallDefinition,
  toolSearchDefinition
} from "../../../packages/agent-runtime/src/harness/tool-catalog.ts";
import { TASK_PROFILES } from "../../../packages/agent-runtime/src/harness/task-profile.ts";
import { buildServer } from "./app.ts";
import { createPluginAgentTools } from "./plugin-tools.ts";
import { SecretBox } from "./secrets.ts";

const roots: string[] = [];
const originalRuntimeMode = process.env.HEARTH_PLUGIN_RUNTIME;

afterEach(() => {
  if (originalRuntimeMode === undefined) delete process.env.HEARTH_PLUGIN_RUNTIME;
  else process.env.HEARTH_PLUGIN_RUNTIME = originalRuntimeMode;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface Sample {
  mode: "legacy" | "plugin";
  elapsedMs: number;
  schemaBytes: number;
}

async function sample(mode: Sample["mode"]): Promise<Sample> {
  const root = mkdtempSync(join(tmpdir(), `hearth-plugin-performance-${mode}-`));
  roots.push(root);
  const store = new HearthStore(join(root, "hearth.sqlite"));
  process.env.HEARTH_PLUGIN_RUNTIME = mode;
  const started = performance.now();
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
    const elapsedMs = performance.now() - started;
    const tools = mode === "plugin" ? createPluginAgentTools(app.pluginHost) : createBuiltinTools();
    const catalog = new ToolCatalog(tools, {
      directTools: TASK_PROFILES.general.directTools,
      deferRemaining: TASK_PROFILES.general.deferRemaining
    });
    const direct = catalog.definitions();
    const hiddenCount = tools.length - direct.length;
    const initialDefinitions = catalog.deferred
      ? [...direct, toolSearchDefinition(hiddenCount), toolCallDefinition()]
      : direct;
    return { mode, elapsedMs, schemaBytes: Buffer.byteLength(JSON.stringify(initialDefinitions)) };
  } finally {
    await app.close();
    store.close();
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

describe("plugin runtime performance budget", () => {
  it("keeps default startup and initial tool schemas within the measured acceptance limits", async () => {
    const samples: Sample[] = [];
    for (const mode of ["legacy", "plugin", "plugin", "legacy"] as const) samples.push(await sample(mode));
    const legacyStartup = median(samples.filter((item) => item.mode === "legacy").map((item) => item.elapsedMs));
    const pluginStartup = median(samples.filter((item) => item.mode === "plugin").map((item) => item.elapsedMs));
    const legacySchema = median(samples.filter((item) => item.mode === "legacy").map((item) => item.schemaBytes));
    const pluginSchema = median(samples.filter((item) => item.mode === "plugin").map((item) => item.schemaBytes));
    expect(pluginStartup - legacyStartup).toBeLessThanOrEqual(Math.max(300, legacyStartup * 0.1));
    expect(pluginSchema).toBeLessThanOrEqual(legacySchema * 1.1);
  }, 30_000);
});
