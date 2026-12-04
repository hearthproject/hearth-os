import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HearthStore } from "@hearth/eventlog";
import { HearthService } from "./service.ts";
import { MemoryService } from "./memory.ts";
import { MemoryFileStore } from "./memory-file-store.ts";

const roots: string[] = [];
const stores: HearthStore[] = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "hearth-memory-files-"));
  roots.push(root);
  const dbPath = join(root, "hearth.sqlite");
  const store = new HearthStore(dbPath);
  stores.push(store);
  const service = new HearthService(store);
  const memory = new MemoryService(service);
  return { root, dbPath, store, service, memory };
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close();
    } catch {
      // Some tests close and replace the index themselves.
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("file-backed memory", () => {
  it("writes every memory to Markdown and rebuilds the index from files alone", () => {
    const { root, dbPath, store, memory } = fixture();
    const created = memory.create({
      kind: "preference",
      content: "回答直接一点，不要夸张。",
      subjectKey: "preference.tone",
      source: { type: "user", id: null, label: "用户", excerpt: null }
    });
    const active = memory.confirm(created.id);
    const file = active.filePath!;
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("回答直接一点");
    expect(readFileSync(file, "utf8")).toContain("kind: preference");

    // Delete the index database, keep only the Markdown directory.
    store.close();
    rmSync(dbPath, { force: true });
    const rebuiltStore = new HearthStore(dbPath);
    const files = new MemoryFileStore(join(root, "memory"));
    rebuiltStore.rebuildMemoryIndex(files.readSnapshot());
    expect(rebuiltStore.listMemories({ limit: 100 })).toHaveLength(1);
    expect(rebuiltStore.getMemory(active.id)?.content).toContain("回答直接一点");
    rebuiltStore.close();
  });

  it("treats a hand-edited file as a user correction and bumps the version", () => {
    const { memory, service } = fixture();
    const created = memory.create({
      kind: "preference",
      content: "喜欢简洁。",
      subjectKey: "preference.tone",
      source: { type: "user", id: null, label: "用户", excerpt: null }
    });
    const active = memory.confirm(created.id);
    const file = active.filePath!;
    writeFileSync(file, readFileSync(file, "utf8").replace("喜欢简洁。", "喜欢详细一点。"), "utf8");
    memory.reindex();
    const reloaded = service.store.getMemory(active.id);
    expect(reloaded?.content).toBe("喜欢详细一点。");
    expect(reloaded?.version).toBeGreaterThan(active.version);
    expect(reloaded?.source.label).toBe("用户手改");
    expect(service.store.listMemoryVersions(active.id).some((version) => version.version === reloaded?.version)).toBe(true);
  });

  it("treats a deleted file as a forget and writes a tombstone", () => {
    const { memory, service } = fixture();
    const created = memory.create({
      kind: "fact",
      content: "部署窗口是周五。",
      subjectKey: "project.deploy.window",
      source: { type: "user", id: null, label: "用户", excerpt: null }
    });
    const active = memory.confirm(created.id);
    rmSync(active.filePath!, { force: true });
    memory.reindex();
    const forgotten = service.store.getMemory(active.id);
    expect(forgotten?.status).toBe("forgotten");
    expect(service.store.listMemoryForgetTombstones().some((tombstone) => tombstone.memoryId === active.id)).toBe(true);
    memory.reindex();
    expect(service.store.getMemory(active.id)?.status).toBe("forgotten");
  });

  it("records method trial decisions in an append-only journal", () => {
    const { root, memory } = fixture();
    const method = memory.create({
      kind: "method",
      content: "发布前列出回滚步骤。",
      subjectKey: "method.release.rollback",
      tier: "review",
      allowRecall: false,
      source: { type: "system", id: null, label: "经验归纳", excerpt: null }
    });
    memory.decideMethod(method.id, "trial");
    const journal = join(root, "memory", "method-trials", `${method.id}.jsonl`);
    expect(existsSync(journal)).toBe(true);
    const lines = readFileSync(journal, "utf8").trim().split(/\r?\n/);
    const event = JSON.parse(lines[0] ?? "{}");
    expect(event.decision).toBe("trial");
    expect(event.toTier).toBe("prospective");
  });

  it("migrates an existing database into files once and is idempotent", () => {
    const root = mkdtempSync(join(tmpdir(), "hearth-memory-files-"));
    roots.push(root);
    const dbPath = join(root, "hearth.sqlite");
    const store = new HearthStore(dbPath);
    stores.push(store);
    const service = new HearthService(store);
    const seeded = service.store.appendEvent({
      type: "memory.created",
      payload: {
        id: "mem-migrate-1",
        kind: "project",
        status: "active",
        content: "迁移测试记忆。",
        subjectKey: "project.migrate",
        scope: "global",
        tags: [],
        source: { type: "user", id: null, label: "用户", excerpt: null },
        confidence: "high",
        sensitivity: "normal",
        tier: "episodic",
        originClass: "user",
        sourceKind: "manual",
        sourceRef: "seed",
        sessionId: null,
        trust: "high",
        taint: "clean",
        importance: 0.5,
        retention: "30d",
        supersessionKey: null,
        contentHash: "sha256:seed",
        createdAt: new Date().toISOString(),
        lastVerifiedAt: null,
        expiresAt: null,
        allowRecall: true,
        version: 1,
        supersedesId: null,
        derivedFromId: null,
        validUntil: null,
        updatedAt: new Date().toISOString(),
        lastRecalledAt: null,
        recallCount: 0
      }
    });
    expect(seeded.type).toBe("memory.created");
    // Re-open through the memory service; the constructor runs migration + reindex.
    const memory = new MemoryService(service);
    expect(memory.storageInfo().counts.memories).toBe(1);
    expect(new MemoryFileStore(join(root, "memory")).readSnapshot().memories).toHaveLength(1);
    expect(memory.storageInfo().migration?.source).toBe("database");
    const again = new MemoryService(service);
    expect(again.storageInfo().counts.memories).toBe(1);
    expect(again.storageInfo().migration?.source).toBe("database");
    expect(existsSync(join(root, "memory", "MIGRATION.json"))).toBe(true);
  });
});
