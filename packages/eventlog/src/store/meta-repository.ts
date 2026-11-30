import type { DatabaseSync } from "node:sqlite";

/**
 * Narrow repository for `app_meta`. Extracted from HearthStore so the store
 * facade can delegate instead of owning every concern. Keeping this interface
 * small is deliberate: other repositories follow the same shape.
 */
export class MetaRepository {
  constructor(private readonly db: DatabaseSync) {}

  get(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM app_meta WHERE key = ?").get(key) as { value?: unknown } | undefined;
    return row ? String(row.value) : null;
  }

  set(key: string, value: string, updatedAt = new Date().toISOString()): void {
    this.db.prepare(
      "INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"
    ).run(key, value, updatedAt);
  }
}
