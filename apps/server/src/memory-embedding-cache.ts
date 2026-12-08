import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MemoryRecord } from "@hearth/core";
import type { EmbeddingProvider } from "./library/embedding.ts";
import { memoryContentHash } from "./memory-helpers.ts";
import type { SemanticRecallContext } from "./memory-types.ts";

/**
 * Sidecar vector cache for semantic memory recall. It lives beside the Markdown
 * memory files and is rebuilt from them whenever it is missing or corrupt.
 */
export class MemoryEmbeddingCache {
  private readonly vectors = new Map<string, { hash: string; vector: Float32Array }>();
  private loaded = false;

  constructor(
    private readonly root: string,
    private readonly provider: EmbeddingProvider | null,
    private readonly listActive: (limit: number) => MemoryRecord[]
  ) {}

  async warm(): Promise<void> {
    const provider = this.provider;
    if (!provider || provider.state === "ready" || provider.state === "downloading") return;
    const hasMemories = this.listActive(1).length > 0;
    if (!hasMemories) return;
    await provider.load().catch(() => undefined);
  }

  async semanticContext(queryText: string): Promise<SemanticRecallContext | null> {
    const provider = this.provider;
    if (!provider || provider.state !== "ready") return null;
    try {
      const memories = this.listActive(1000);
      if (memories.length === 0) return null;
      const vectors = await this.ensureVectors(provider, memories);
      const [queryVector] = await provider.embed([queryText]);
      if (!queryVector) return null;
      return { modelId: provider.modelId, queryVector, vectors };
    } catch {
      return null;
    }
  }

  private cachePath(): string {
    return join(this.root, "embedding-cache.json");
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const path = this.cachePath();
      if (!existsSync(path)) return;
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, { hash?: string; vector?: number[] }>;
      for (const [id, entry] of Object.entries(parsed)) {
        if (!entry.hash || !Array.isArray(entry.vector)) continue;
        this.vectors.set(id, { hash: entry.hash, vector: Float32Array.from(entry.vector) });
      }
    } catch {
      // A corrupt sidecar cache is rebuilt from the canonical Markdown files.
      this.vectors.clear();
    }
  }

  private save(): void {
    try {
      const path = this.cachePath();
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${randomUUID()}.tmp`;
      const plain: Record<string, { hash: string; vector: number[] }> = {};
      for (const [id, entry] of this.vectors) plain[id] = { hash: entry.hash, vector: [...entry.vector] };
      writeFileSync(tmp, JSON.stringify(plain));
      renameSync(tmp, path);
    } catch {
      // The cache is an optimisation; failing to persist it must not fail recall.
    }
  }

  private async ensureVectors(
    provider: EmbeddingProvider,
    memories: MemoryRecord[]
  ): Promise<Map<string, Float32Array>> {
    this.load();
    const missing: MemoryRecord[] = [];
    for (const memory of memories) {
      const hash = memory.contentHash || memoryContentHash(memory.content);
      const cached = this.vectors.get(memory.id);
      if (cached && cached.hash === hash) continue;
      missing.push(memory);
    }
    for (let offset = 0; offset < missing.length; offset += 16) {
      const batch = missing.slice(offset, offset + 16);
      const vectors = await provider.embed(batch.map((memory) => memory.content));
      for (const [index, memory] of batch.entries()) {
        const vector = vectors[index];
        if (!vector) continue;
        this.vectors.set(memory.id, {
          hash: memory.contentHash || memoryContentHash(memory.content),
          vector
        });
      }
    }
    if (missing.length > 0) this.save();
    const map = new Map<string, Float32Array>();
    for (const memory of memories) {
      const cached = this.vectors.get(memory.id);
      if (cached) map.set(memory.id, cached.vector);
    }
    return map;
  }
}
