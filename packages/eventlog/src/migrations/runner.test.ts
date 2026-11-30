import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { rollbackLast, runMigrations, type Migration } from "./runner.ts";

function memoryDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  return db;
}

function hooks(db: DatabaseSync) {
  return {
    getMeta: (key: string): string | null => {
      const row = db.prepare("SELECT value FROM app_meta WHERE key = ?").get(key) as { value?: string } | undefined;
      return row?.value ?? null;
    },
    setMeta: (key: string, value: string): void => {
      db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
    }
  };
}

describe("migration runner", () => {
  it("runs each migration once and records it", () => {
    const db = memoryDb();
    const calls: string[] = [];
    const migrations: Migration[] = [
      { id: "001", up: () => { calls.push("001"); } },
      { id: "002", up: () => { calls.push("002"); } }
    ];
    const first = runMigrations(db, migrations, hooks(db));
    expect(first).toEqual(["001", "002"]);
    expect(calls).toEqual(["001", "002"]);
    expect(runMigrations(db, migrations, hooks(db))).toEqual([]);
  });

  it("rolls back the newest reversible migration and can re-apply it", () => {
    const db = memoryDb();
    db.exec("CREATE TABLE t (id INTEGER)");
    const migrations: Migration[] = [
      { id: "001", up: () => db.exec("CREATE TABLE a (id INTEGER)"), down: () => db.exec("DROP TABLE a") },
      { id: "002", up: () => db.exec("CREATE TABLE b (id INTEGER)"), down: () => db.exec("DROP TABLE b") }
    ];
    runMigrations(db, migrations, hooks(db));
    expect(rollbackLast(db, migrations, hooks(db))).toBe("002");
    expect(rollbackLast(db, migrations, hooks(db))).toBe("001");
    expect(rollbackLast(db, migrations, hooks(db))).toBeNull();
    expect(runMigrations(db, migrations, hooks(db))).toEqual(["001", "002"]);
  });
});
