import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest, type PluginChangePlanV1 } from "@hearth/plugin-api";
import { describe, expect, it } from "vitest";
import { buildServer } from "./app.ts";

describe("plugin extension route request lifecycle", () => {
  it("keeps dispatching after a request body has closed", async () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-plugin-extension-route-"));
    const store = new HearthStore(join(root, "hearth.sqlite"));
    const app = await buildServer({ store, dataDir: root, serveWeb: false, startScheduler: false });
    try {
      const source = `export function activate(context) {
  context.routes.register({
    id: "slow",
    method: "GET",
    path: "/slow",
    permissions: [],
    async handler() {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { status: 200, headers: {}, body: { ok: true } };
    }
  });
}
`;
      const manifest = createEmptyManifest("test.extension-route", "Extension Route");
      manifest.platform.nodeRange = ">=22.23.2";
      manifest.pluginType = "worker";
      manifest.entry = "index.js";
      manifest.riskLevel = "high";
      manifest.contributions.routes = [{ id: "slow", method: "GET", path: "/slow", permissions: [] }];
      const plan: PluginChangePlanV1 = {
        schemaVersion: 1,
        planId: "extension-route-plan",
        originalGoal: "Verify extension routes survive request stream close",
        baseGenerationId: app.pluginHost.generationId ?? "",
        targetProfile: app.pluginHost.currentRequest.profile.name,
        manifest,
        patches: [],
        workflow: null,
        trigger: null,
        ui: [],
        codeFiles: [{ path: "index.js", content: source, sha256: createHash("sha256").update(source).digest("hex") }],
        dependencies: [],
        permissions: structuredClone(manifest.permissions),
        secretReferences: [],
        verification: ["call a slow extension route"],
        expectedSideEffects: ["new local plugin package"],
        rollbackPoint: {
          generationId: app.pluginHost.generationId ?? "",
          packageSnapshot: null,
          lockfileSnapshot: null
        },
        riskLevel: "high",
        requiresApproval: true,
        approvalReasons: ["CODE_GENERATION"],
        createdAt: "2026-12-11T00:00:00.000Z"
      };
      const validation = app.pluginHost.validatePlan(plan);
      expect(validation.ok).toBe(true);
      await app.pluginHost.savePlan(plan);
      await app.pluginHost.applyPlan(plan, {
        clientRequestId: "extension-route-apply",
        expectedGenerationId: app.pluginHost.generationId ?? "",
        approvedBuilds: validation.pendingBuilds,
        actor: { kind: "user", id: "test" }
      });
      await app.listen({ port: 0, host: "127.0.0.1" });
      const address = app.server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ext/test.extension-route/slow`);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ ok: true });
    } finally {
      await app.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
