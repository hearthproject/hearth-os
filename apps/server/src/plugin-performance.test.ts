import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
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

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface Sample {
  elapsedMs: number;
  toolCount: number;
  schemaBytes: number;
}

async function sample(): Promise<Sample> {
  const root = mkdtempSync(join(tmpdir(), "hearth-plugin-performance-"));
  roots.push(root);
  const store = new HearthStore(join(root, "hearth.sqlite"));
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
    const tools = createPluginAgentTools(app.pluginHost);
    const catalog = new ToolCatalog(tools, {
      directTools: TASK_PROFILES.general.directTools,
      deferRemaining: TASK_PROFILES.general.deferRemaining
    });
    const direct = catalog.definitions();
    const hiddenCount = tools.length - direct.length;
    const initialDefinitions = catalog.deferred
      ? [...direct, toolSearchDefinition(hiddenCount), toolCallDefinition()]
      : direct;
    return {
      elapsedMs,
      toolCount: tools.length,
      schemaBytes: Buffer.byteLength(JSON.stringify(initialDefinitions))
    };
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
  it("keeps generation startup and the initial tool schema within the measured limits", async () => {
    const samples: Sample[] = [];
    for (let index = 0; index < 3; index += 1) samples.push(await sample());
    const startup = median(samples.map((item) => item.elapsedMs));
    const schemaBytes = median(samples.map((item) => item.schemaBytes));

    // Budgets are deliberately loose: they catch a generation build that pulls
    // in unbounded work, not machine-to-machine variance.
    expect(startup).toBeLessThanOrEqual(8_000);
    expect(schemaBytes).toBeLessThanOrEqual(250_000);
    expect(median(samples.map((item) => item.toolCount))).toBeGreaterThanOrEqual(30);
  }, 30_000);
});
