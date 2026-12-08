import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LibraryTreeNode } from "@hearth/core";
import { HearthStore } from "@hearth/eventlog";
import { LocalEmbeddingProvider } from "./embedding.ts";
import { HnswIndex } from "./hnsw.ts";
import { LibraryService } from "./service.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function seedMemory(store: HearthStore, id: string, content: string, status = "active"): void {
  const now = "2026-11-20T00:00:00.000Z";
  store.db.prepare(
    `INSERT INTO memories
      (id, kind, status, content, subject_key, scope, tags_json, source_json, confidence, sensitivity,
       allow_recall, version, created_at, updated_at, recall_count, content_hash)
     VALUES (?, 'fact', ?, ?, '项目资料', 'global', '[]', ?, 'high', 'normal', 1, 1, ?, ?, 0, ?)`
  ).run(
    id,
    status,
    content,
    JSON.stringify({ type: "user", id: null, label: "用户", excerpt: null }),
    now,
    now,
    `hash-${id}`
  );
}

function flatten(nodes: LibraryTreeNode[]): LibraryTreeNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children ?? [])]);
}

function vectorProvider(): LocalEmbeddingProvider {
  return new LocalEmbeddingProvider({
    cacheDir: tmpdir(),
    modelId: "test/vector",
    loader: async () => async (texts: string[]) => ({
      tolist: () => texts.map((text) => {
        const vector = new Array<number>(512).fill(0);
        vector[/互联网|网络/.test(text) ? 0 : 1] = 1;
        return vector;
      })
    })
  });
}

function seedVectorMemory(store: HearthStore, id: string, content: string): void {
  seedMemory(store, id, content);
}

describe("LibraryService", () => {
  it("searches, previews and restores a trashed memory", async () => {
    const store = new HearthStore(":memory:");
    seedMemory(store, "mem-1", "统一文件树让三个执行器共享同一份项目上下文。");
    const library = new LibraryService(store);

    const result = await library.search("统一文件树");
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]!.node.ref).toBe("hearth://memory/mem-1");
    expect(library.getNodeDetails(result.hits[0]!.node.id).document?.content).toContain("三个执行器");

    const entry = library.removeNode(result.hits[0]!.node.id);
    expect(library.tree.getNode(result.hits[0]!.node.id)).toBeNull();
    expect((await library.search("统一文件树")).hits).toHaveLength(0);
    expect(library.listTrash().map((item) => item.id)).toContain(entry.id);

    await library.restoreTrash(entry.id);
    expect(library.tree.getNodeByRef("hearth://memory/mem-1")).not.toBeNull();
    expect((await library.search("统一文件树")).hits).toHaveLength(1);
    library.stop();
    store.close();
  });

  it("scans a local folder into the shared tree but hides credential files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hearth-library-root-"));
    tempDirs.push(dir);
    writeFileSync(join(dir, "项目地图.md"), "# 项目地图\n\n执行器共享技能和资料。\n", "utf8");
    writeFileSync(join(dir, ".env"), "OPENAI_API_KEY=sk-secret\n", "utf8");
    const store = new HearthStore(":memory:");
    const library = new LibraryService(store);
    embeddedRoot(library, dir);

    const tree = library.tree.buildTree(5);
    const nodes = flatten(tree);
    expect(nodes.some((node) => node.title === "项目地图.md")).toBe(true);
    expect(nodes.some((node) => node.title === ".env")).toBe(false);

    const result = await library.search("共享技能");
    expect(result.hits.some((hit) => hit.node.title === "项目地图.md")).toBe(true);
    library.stop();
    store.close();
  });

  it("generates a directory summary lazily and reuses it until the folder changes", async () => {
    const store = new HearthStore(":memory:");
    seedMemory(store, "mem-summary", "目录摘要只在需要时生成。");
    const library = new LibraryService(store);
    await library.reindex();
    const memoryRoot = library.tree.buildTree(1).find((node) => node.title === "记忆")!;

    const first = await library.summarizeNode(memoryRoot.id);
    expect(first.generated).toBe(true);
    expect(first.content).toContain("共有 1 项");
    expect(library.tree.buildTree(1).find((node) => node.id === memoryRoot.id)?.summary).toBe(first.content);

    const cached = await library.summarizeNode(memoryRoot.id);
    expect(cached.generated).toBe(false);

    seedMemory(store, "mem-summary-2", "新增一条待确认记忆后摘要会更新。", "candidate");
    library.markDirty();
    await library.reindex();
    const refreshed = await library.summarizeNode(memoryRoot.id);
    expect(refreshed.generated).toBe(true);
    expect(refreshed.content).toContain("共有 2 项");
    expect(refreshed.content).toContain("待确认");
    library.stop();
    store.close();
  });

  it("stores a handoff package under 资料/交接 and keeps it searchable", async () => {
    const handoffDir = mkdtempSync(join(tmpdir(), "hearth-library-handoff-"));
    tempDirs.push(handoffDir);
    const store = new HearthStore(":memory:");
    seedMemory(store, "mem-handoff", "交接要带上下一步。");
    const library = new LibraryService(store, { handoffRoot: handoffDir });
    await library.reindex();

    const result = await library.saveHandoff({
      title: "项目交接",
      markdown: "# Context 交接\n\n任务目标：把交接入口合并进资料库\n最近决定或结果：资料库页内完成交接\n下一步：把旧路由重定向到资料库",
      memories: [{ id: "mem-handoff", content: "交接要带上下一步。", updatedAt: "2026-11-20T00:00:00.000Z" }],
      zipBase64: Buffer.from("PK\u0003\u0004hearth").toString("base64"),
      archiveName: "hearth-context-2026-11-24.zip"
    });

    expect(result.node.kind).toBe("artifact");
    expect(result.node.path).toContain("资料/交接");
    expect(result.document?.content).toContain("任务目标");
    expect(existsSync(result.files.markdown)).toBe(true);
    expect(result.files.archive).not.toBeNull();

    const hits = await library.search("资料库页内完成交接");
    expect(hits.hits.some((hit) => hit.node.id === result.node.id)).toBe(true);
    library.stop();
    store.close();
  });

  it("answers later searches from the cached vector index without reading every embedding", async () => {
    const store = new HearthStore(":memory:");
    seedVectorMemory(store, "mem-net", "互联网断开时仍能找到资料。");
    seedVectorMemory(store, "mem-desk", "今天适合整理桌面。");
    const library = new LibraryService(store, { embeddingProvider: vectorProvider() });
    await library.reindex();
    await library.search("网络");

    const list = vi.spyOn(library.tree.repository, "listChunksWithEmbedding");
    const result = await library.search("没有网络时还能找到吗");
    expect(result.semanticUsed).toBe(true);
    expect(result.hits[0]?.node.ref).toBe("hearth://memory/mem-net");
    expect(list).not.toHaveBeenCalled();
    library.stop();
    store.close();
  });

  it("rebuilds a stale vector index once when it returns nothing, without a full scan", async () => {
    const store = new HearthStore(":memory:");
    seedVectorMemory(store, "mem-net", "互联网断开时仍能找到资料。");
    seedVectorMemory(store, "mem-desk", "今天适合整理桌面。");
    const library = new LibraryService(store, { embeddingProvider: vectorProvider() });
    await library.reindex();
    await library.search("网络");

    const list = vi.spyOn(library.tree.repository, "listChunksWithEmbedding");
    const stale = vi.spyOn(HnswIndex.prototype, "search").mockReturnValueOnce([]);
    const result = await library.search("没有网络时还能找到吗");
    expect(stale).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledTimes(1);
    expect(result.hits[0]?.node.ref).toBe("hearth://memory/mem-net");
    stale.mockRestore();
    library.stop();
    store.close();
  });

  it("adds new vectors to the live index instead of rebuilding it", async () => {
    const store = new HearthStore(":memory:");
    seedVectorMemory(store, "mem-net", "互联网断开时仍能找到资料。");
    seedVectorMemory(store, "mem-desk", "今天适合整理桌面。");
    const library = new LibraryService(store, { embeddingProvider: vectorProvider() });
    await library.reindex();
    await library.search("网络");
    const internal = library as unknown as { vectorIndex: HnswIndex | null };
    const before = internal.vectorIndex;
    const sizeBefore = before?.size ?? 0;

    seedVectorMemory(store, "mem-new", "新增的网络资料要被加入图里。");
    library.markDirty();
    await library.reindex();
    expect(internal.vectorIndex).toBe(before);
    expect(before?.size).toBe(sizeBefore + 1);
    const result = await library.search("没有网络");
    expect(result.hits.some((hit) => hit.node.ref === "hearth://memory/mem-new")).toBe(true);
    library.stop();
    store.close();
  });

  it("keeps the live index after a removal and does not return the removed item", async () => {
    const store = new HearthStore(":memory:");
    seedVectorMemory(store, "mem-net", "互联网断开时仍能找到资料。");
    seedVectorMemory(store, "mem-desk", "今天适合整理桌面。");
    const library = new LibraryService(store, { embeddingProvider: vectorProvider() });
    await library.reindex();
    await library.search("网络");
    const internal = library as unknown as { vectorIndex: HnswIndex | null };
    const before = internal.vectorIndex;

    library.removeNode(library.tree.getNodeByRef("hearth://memory/mem-net")!.id);
    await library.reindex();
    expect(internal.vectorIndex).toBe(before);
    const result = await library.search("没有网络");
    expect(result.hits.some((hit) => hit.node.ref === "hearth://memory/mem-net")).toBe(false);
    library.stop();
    store.close();
  });

  it("re-indexes only the changed memory without a full library scan", async () => {
    const store = new HearthStore(":memory:");
    seedVectorMemory(store, "mem-a", "互联网断开时仍能找到资料。");
    seedVectorMemory(store, "mem-b", "今天适合整理桌面。");
    const library = new LibraryService(store, { embeddingProvider: vectorProvider() });
    await library.reindex();

    const indexAll = vi.spyOn(library.indexer, "indexAll");
    const syncAll = vi.spyOn(library.tree, "syncAll");
    store.db.prepare("UPDATE memories SET content = ?, content_hash = ? WHERE id = ?").run("只剩天气的记录。", "hash-mem-a-2", "mem-a");
    library.syncMemoryChange("mem-a");
    await library.reindex();

    expect(indexAll).not.toHaveBeenCalled();
    expect(syncAll).not.toHaveBeenCalled();
    const result = await library.search("天气");
    expect(result.hits[0]?.node.ref).toBe("hearth://memory/mem-a");
    library.stop();
    store.close();
  });

  it("does not block search on a reindex after an edit", async () => {
    const store = new HearthStore(":memory:");
    const library = new LibraryService(store, { embeddingProvider: vectorProvider() });
    await library.reindex();
    await library.search("网络");

    library.markDirty();
    const reindex = vi.spyOn(library, "reindex");
    await library.search("网络");
    expect(reindex).not.toHaveBeenCalled();
    library.stop();
    store.close();
  });
});

function embeddedRoot(library: LibraryService, dir: string): void {
  library.tree.addRoot(dir);
}
