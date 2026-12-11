import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { createEmptyManifest, type HearthPluginManifestV1 } from "@hearth/plugin-api";
import { HearthPluginRuntime } from "@hearth/plugin-runtime";
import { SqlitePluginSecretStore } from "./plugin-secrets.ts";
import { SecretBox } from "./secrets.ts";

function box(): SecretBox {
  return new SecretBox(randomBytes(32));
}

function manifest(id: string, secrets: string[] = []): HearthPluginManifestV1 {
  return {
    ...createEmptyManifest(id),
    pluginType: "host",
    entry: "./index.mjs",
    permissions: {
      ...createEmptyManifest(id).permissions,
      hostCode: true,
      secrets
    }
  };
}

describe("plugin secret store", () => {
  it("encrypts values and isolates plugin namespaces", async () => {
    const store = new HearthStore(":memory:");
    try {
      const secretBox = box();
      const alpha = new SqlitePluginSecretStore(store, secretBox, "alpha");
      const beta = new SqlitePluginSecretStore(store, secretBox, "beta");

      await alpha.set("provider/api-key", "alpha-secret-value");
      await beta.set("provider/api-key", "beta-secret-value");

      expect(await alpha.get("provider/api-key")).toBe("alpha-secret-value");
      expect(await beta.get("provider/api-key")).toBe("beta-secret-value");


      const row = store.db.prepare(
        "SELECT ciphertext FROM plugin_secrets WHERE namespace = ? AND key = ?"
      ).get("alpha", "provider/api-key") as { ciphertext: string };
      expect(row.ciphertext).toMatch(/^v1:/);
      expect(row.ciphertext).not.toContain("alpha-secret-value");
    } finally {
      store.close();
    }
  });

  it("only exposes manifest-declared secrets through the runtime context", async () => {
    const store = new HearthStore(":memory:");
    try {
      const secretBox = box();
      const configured = new SqlitePluginSecretStore(store, secretBox, "secret-plugin");
      await configured.set("allowed", "runtime-secret");
      await configured.set("undeclared", "must-not-be-visible");
      const factory = (pluginId: string) => new SqlitePluginSecretStore(store, secretBox, pluginId);
      const runtime = new HearthPluginRuntime({ secretStore: factory });
      const pluginManifest = manifest("secret-plugin", ["allowed"]);
      let allowed: string | null = null;
      let denied: string | null = null;

      const handle = runtime.mount(pluginManifest, async (context) => {
        allowed = await context.secrets.get("allowed");
        denied = await context.secrets.get("undeclared");
      }, {}, { generationId: "generation-secret" });
      await handle.ready;

      expect(allowed).toBe("runtime-secret");
      expect(denied).toBeNull();
    } finally {
      store.close();
    }
  });
});
