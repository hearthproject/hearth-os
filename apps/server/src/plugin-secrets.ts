import type { PluginSecretStoreV1 } from "@hearth/plugin-api";
import type { HearthStore } from "@hearth/eventlog";
import { SecretBox } from "./secrets.ts";

interface SecretRow {
  ciphertext: string;
}

export interface WritablePluginSecretStoreV1 extends PluginSecretStoreV1 {
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  names(): Promise<string[]>;
}

/**
 * Host-owned secret storage for one plugin namespace.
 *
 * Values are encrypted before they reach SQLite and are never included in
 * diagnostic payloads. The runtime creates one instance per activated plugin.
 */
export class SqlitePluginSecretStore implements WritablePluginSecretStoreV1 {
  constructor(
    private readonly store: HearthStore,
    private readonly secretBox: SecretBox,
    private readonly namespace: string,
    private readonly generationId: string | null = null,
    private readonly now: () => Date = () => new Date()
  ) {
    if (!namespace.trim()) throw new Error("Plugin secret namespace must not be empty");
  }

  async has(name: string): Promise<boolean> {
    const row = this.store.db.prepare(
      "SELECT 1 AS present FROM plugin_secrets WHERE namespace = ? AND key = ?"
    ).get(this.namespace, secretName(name)) as { present: number } | undefined;
    return row?.present === 1;
  }

  async get(name: string): Promise<string | null> {
    const row = this.store.db.prepare(
      "SELECT ciphertext FROM plugin_secrets WHERE namespace = ? AND key = ?"
    ).get(this.namespace, secretName(name)) as SecretRow | undefined;
    return row ? this.secretBox.decrypt(row.ciphertext) : null;
  }

  async set(name: string, value: string): Promise<void> {
    const key = secretName(name);
    if (typeof value !== "string" || value.length === 0) throw new Error("Plugin secret value must not be empty");
    this.store.db.prepare(`
      INSERT INTO plugin_secrets (namespace, key, ciphertext, generation_id, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(namespace, key) DO UPDATE SET
        ciphertext = excluded.ciphertext,
        generation_id = excluded.generation_id,
        updated_at = excluded.updated_at
    `).run(this.namespace, key, this.secretBox.encrypt(value), this.generationId, this.now().toISOString());
  }

  async delete(name: string): Promise<void> {
    this.store.db.prepare("DELETE FROM plugin_secrets WHERE namespace = ? AND key = ?")
      .run(this.namespace, secretName(name));
  }

  async names(): Promise<string[]> {
    const rows = this.store.db.prepare(
      "SELECT key FROM plugin_secrets WHERE namespace = ? ORDER BY key"
    ).all(this.namespace) as Array<{ key: string }>;
    return rows.map((row) => row.key);
  }
}

function secretName(value: string): string {
  const name = value.trim();
  if (!name || name.length > 200 || !/^[A-Za-z0-9._:@/-]+$/.test(name)) {
    throw new Error("Plugin secret name contains unsupported characters");
  }
  return name;
}
