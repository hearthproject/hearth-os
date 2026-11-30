import type { DatabaseSync } from "node:sqlite";

/** One ordered migration. `down` is optional because DDL rollback is not
 * always safe; callers that need rollback must provide it explicitly. */
export interface Migration {
  id: string;
  up: (db: DatabaseSync) => void;
  down?: (db: DatabaseSync) => void;
}

export interface MigrationHooks {
  getMeta: (key: string) => string | null;
  setMeta: (key: string, value: string) => void;
}

function appliedKey(id: string): string {
  return `migration.applied.${id}`;
}

/** Run pending migrations in order, recording each one in `app_meta`. */
export function runMigrations(db: DatabaseSync, migrations: Migration[], hooks: MigrationHooks): string[] {
  const applied: string[] = [];
  for (const migration of migrations) {
    if (hooks.getMeta(appliedKey(migration.id)) === "1") continue;
    db.exec("BEGIN");
    try {
      migration.up(db);
      hooks.setMeta(appliedKey(migration.id), "1");
      db.exec("COMMIT");
      applied.push(migration.id);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return applied;
}

/** Roll back the newest migration that has a `down` implementation. */
export function rollbackLast(db: DatabaseSync, migrations: Migration[], hooks: MigrationHooks): string | null {
  for (const migration of [...migrations].reverse()) {
    if (hooks.getMeta(appliedKey(migration.id)) !== "1") continue;
    if (!migration.down) return null;
    db.exec("BEGIN");
    try {
      migration.down(db);
      hooks.setMeta(appliedKey(migration.id), "0");
      db.exec("COMMIT");
      return migration.id;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return null;
}
