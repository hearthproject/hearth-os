import { createHash } from "node:crypto";

/**
 * A small, deterministic HNSW index.
 *
 * The library used to scan every embedded chunk with a cosine loop on each
 * query (`listChunksWithEmbedding` + sort). That is fine for a few hundred
 * chunks and quadratic once a project has 10k+. This implementation keeps the
 * graph in memory, persists only the link structure, and rehydrates vectors
 * from SQLite on boot, so a restart does not rescan the whole table.
 *
 * The level assignment is derived from the node id instead of Math.random(),
 * which makes tests reproducible while keeping the level distribution
 * exponential (the property HNSW relies on).
 */

export interface HnswOptions {
  /** Max neighbours per node per level. Default 16. */
  m?: number;
  /** Candidate breadth during insertion. Default 64. */
  efConstruction?: number;
  /** Candidate breadth during search. Default 64. */
  efSearch?: number;
  maxLevel?: number;
}

export interface SerializedHnsw {
  version: 1;
  dimensions: number;
  m: number;
  efConstruction: number;
  efSearch: number;
  entry: string | null;
  nodes: Array<{ id: string; level: number; links: string[][] }>;
}

interface HnswNode {
  id: string;
  level: number;
  vector: number[];
  links: string[][];
}

export class HnswIndex {
  readonly dimensions: number;
  readonly m: number;
  readonly efConstruction: number;
  readonly efSearch: number;
  private readonly maxLevel: number;
  private readonly nodes = new Map<string, HnswNode>();
  private entry: string | null = null;

  constructor(dimensions: number, options: HnswOptions = {}) {
    if (!Number.isInteger(dimensions) || dimensions <= 0) throw new Error("HNSW dimensions must be positive");
    this.dimensions = dimensions;
    this.m = Math.max(2, options.m ?? 16);
    this.efConstruction = Math.max(4, options.efConstruction ?? 64);
    this.efSearch = Math.max(2, options.efSearch ?? 64);
    this.maxLevel = Math.max(1, options.maxLevel ?? 12);
  }

  get size(): number {
    return this.nodes.size;
  }

  get entryId(): string | null {
    return this.entry;
  }

  add(id: string, vector: number[]): void {
    if (vector.length !== this.dimensions) {
      throw new Error(`HNSW expects ${this.dimensions} dimensions, got ${vector.length}`);
    }
    if (this.nodes.has(id)) return;
    const level = this.levelFor(id);
    const node: HnswNode = { id, level, vector, links: Array.from({ length: level + 1 }, () => []) };
    this.nodes.set(id, node);
    if (!this.entry) {
      this.entry = id;
      return;
    }

    let entryIds = [this.entry];
    const entryLevel = this.nodes.get(this.entry)?.level ?? 0;
    for (let from = entryLevel; from > level; from -= 1) {
      entryIds = this.searchLayer(vector, entryIds, 1, from);
    }

    for (let layer = Math.min(level, entryLevel); layer >= 0; layer -= 1) {
      const candidates = this.searchLayer(vector, entryIds, this.efConstruction, layer);
      const neighbors = candidates
        .filter((candidate) => candidate !== id)
        .slice(0, this.m);
      node.links[layer] = neighbors;
      for (const neighborId of neighbors) {
        const neighbor = this.nodes.get(neighborId);
        if (!neighbor) continue;
        const links = neighbor.links[layer];
        if (!links) continue;
        if (!links.includes(id)) links.push(id);
        if (links.length > this.m) {
          const sorted = links
            .map((other) => ({ id: other, distance: this.distance(neighbor.vector, this.nodes.get(other)?.vector ?? []) }))
            .sort((left, right) => left.distance - right.distance)
            .slice(0, this.m)
            .map((item) => item.id);
          neighbor.links[layer] = sorted;
        }
      }
      entryIds = candidates.slice(0, 1);
      if (entryIds.length === 0) entryIds = [this.entry];
    }

    if (level > entryLevel) this.entry = id;
  }

  search(query: number[], k: number, efSearch = this.efSearch): Array<{ id: string; score: number }> {
    if (query.length !== this.dimensions) throw new Error(`HNSW expects ${this.dimensions} dimensions, got ${query.length}`);
    if (!this.entry || k <= 0) return [];
    let entryIds = [this.entry];
    const entryLevel = this.nodes.get(this.entry)?.level ?? 0;
    for (let level = entryLevel; level > 0; level -= 1) {
      entryIds = this.searchLayer(query, entryIds, 1, level);
    }
    const candidates = this.searchLayer(query, entryIds, Math.max(efSearch, k), 0);
    const seen = new Set<string>();
    const hits: Array<{ id: string; score: number }> = [];
    for (const id of candidates) {
      if (seen.has(id)) continue;
      seen.add(id);
      const node = this.nodes.get(id);
      if (!node) continue;
      hits.push({ id, score: 1 - this.distance(query, node.vector) });
      if (hits.length >= k) break;
    }
    return hits;
  }

  serialize(): SerializedHnsw {
    return {
      version: 1,
      dimensions: this.dimensions,
      m: this.m,
      efConstruction: this.efConstruction,
      efSearch: this.efSearch,
      entry: this.entry,
      nodes: [...this.nodes.values()].map((node) => ({ id: node.id, level: node.level, links: node.links }))
    };
  }

  /**
   * Load a persisted graph and hydrate vectors by id. Nodes whose vector is
   * missing (chunk deleted or re-indexed under another id) are dropped; the
   * caller rebuilds when the drop ratio is material.
   */
  static load(data: SerializedHnsw, vectors: Map<string, number[]>): HnswIndex {
    const index = new HnswIndex(data.dimensions, {
      m: data.m,
      efConstruction: data.efConstruction,
      efSearch: data.efSearch
    });
    index.entry = null;
    for (const node of data.nodes) {
      const vector = vectors.get(node.id);
      if (!vector || vector.length !== data.dimensions) continue;
      index.nodes.set(node.id, {
        id: node.id,
        level: Math.max(0, node.level),
        vector,
        links: Array.isArray(node.links) ? node.links.map((links) => (Array.isArray(links) ? links.filter((id) => typeof id === "string") : [])) : []
      });
    }
    if (data.entry && index.nodes.has(data.entry)) index.entry = data.entry;
    else {
      let best: HnswNode | null = null;
      for (const node of index.nodes.values()) if (!best || node.level > best.level) best = node;
      index.entry = best?.id ?? null;
    }
    return index;
  }

  private levelFor(id: string): number {
    const digest = createHash("sha256").update(id).digest();
    const value = digest.readUInt32BE(0) / 0xffffffff;
    const level = Math.floor(-Math.log(Math.max(value, 1e-12)) / Math.log(this.m));
    return Math.min(this.maxLevel, Math.max(0, level));
  }

  private distance(left: number[], right: number[]): number {
    let dot = 0;
    let leftNorm = 0;
    let rightNorm = 0;
    for (let index = 0; index < left.length; index += 1) {
      const a = left[index] ?? 0;
      const b = right[index] ?? 0;
      dot += a * b;
      leftNorm += a * a;
      rightNorm += b * b;
    }
    if (leftNorm === 0 || rightNorm === 0) return 1;
    return 1 - dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
  }

  private searchLayer(query: number[], entryIds: string[], ef: number, layer: number): string[] {
    const visited = new Set<string>();
    const candidates: Array<{ id: string; distance: number }> = [];
    const results: Array<{ id: string; distance: number }> = [];
    for (const id of entryIds) {
      const node = this.nodes.get(id);
      if (!node) continue;
      visited.add(id);
      const item = { id, distance: this.distance(query, node.vector) };
      candidates.push(item);
      results.push(item);
    }
    while (candidates.length > 0) {
      candidates.sort((left, right) => left.distance - right.distance);
      const closest = candidates.shift()!;
      results.sort((left, right) => left.distance - right.distance);
      const worst = results[results.length - 1];
      if (results.length >= ef && worst && closest.distance > worst.distance) break;
      const node = this.nodes.get(closest.id);
      if (!node) continue;
      const links = node.links[layer] ?? [];
      for (const neighborId of links) {
        if (visited.has(neighborId)) continue;
        visited.add(neighborId);
        const neighbor = this.nodes.get(neighborId);
        if (!neighbor) continue;
        const distance = this.distance(query, neighbor.vector);
        results.push({ id: neighborId, distance });
        candidates.push({ id: neighborId, distance });
        if (results.length > ef * 2) {
          results.sort((left, right) => left.distance - right.distance);
          results.length = ef * 2;
        }
      }
    }
    results.sort((left, right) => left.distance - right.distance);
    return results.slice(0, Math.max(ef, 1)).map((item) => item.id);
  }
}
