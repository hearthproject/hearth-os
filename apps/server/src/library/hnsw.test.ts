import { describe, expect, it } from "vitest";
import { HnswIndex } from "./hnsw.ts";

function vector(seed: number, dimensions = 16): number[] {
  return Array.from({ length: dimensions }, (_, index) => Math.sin(seed * 7.13 + index * 1.7) + Math.cos(seed * 2.31 - index * 0.9));
}

describe("HNSW index", () => {
  const dimensions = 16;
  const vectors = new Map<string, number[]>();
  const index = new HnswIndex(dimensions, { m: 8, efConstruction: 32, efSearch: 48 });
  for (let id = 0; id < 250; id += 1) {
    const value = vector(id, dimensions);
    vectors.set(`n-${id}`, value);
    index.add(`n-${id}`, value);
  }

  it("builds a graph and finds the exact vector", () => {
    expect(index.size).toBe(250);
    const query = vectors.get("n-73")!;
    const hits = index.search(query, 1);
    expect(hits[0]?.id).toBe("n-73");
    expect(hits[0]?.score).toBeCloseTo(1, 5);
  });

  it("returns k unique neighbours", () => {
    const hits = index.search(vector(5, dimensions), 8);
    expect(hits).toHaveLength(8);
    expect(new Set(hits.map((hit) => hit.id)).size).toBe(8);
    for (let i = 1; i < hits.length; i += 1) expect(hits[i]!.score).toBeLessThanOrEqual(hits[i - 1]!.score);
  });

  it("round-trips the persisted graph and rehydrates vectors", () => {
    const serialized = index.serialize();
    const loaded = HnswIndex.load(serialized, vectors);
    expect(loaded.size).toBe(250);
    const hits = loaded.search(vectors.get("n-42")!, 1);
    expect(hits[0]?.id).toBe("n-42");
  });

  it("drops nodes whose vectors disappeared", () => {
    const serialized = index.serialize();
    const partial = new Map([...vectors].filter(([id]) => id !== "n-42"));
    const loaded = HnswIndex.load(serialized, partial);
    expect(loaded.size).toBe(249);
    expect(loaded.search(vectors.get("n-42")!, 1)[0]?.id).not.toBe("n-42");
  });

  it("rejects dimension mismatches", () => {
    expect(() => index.search([1, 2, 3], 1)).toThrow(/dimensions/);
    expect(() => index.add("bad", [1, 2])).toThrow(/dimensions/);
  });

  it("answers a 10k chunk query within the offline fixture budget", () => {
    const dimensions = 8;
    const tenK = new HnswIndex(dimensions, { m: 8, efConstruction: 16, efSearch: 24 });
    const started = performance.now();
    for (let id = 0; id < 10_000; id += 1) tenK.add(`chunk-${id}`, vector(id, dimensions));
    const buildMs = performance.now() - started;
    expect(tenK.size).toBe(10_000);
    const query = vector(4_242, dimensions);
    const hits = tenK.search(query, 5);
    const totalMs = performance.now() - started;
    expect(hits[0]?.id).toBe("chunk-4242");
    expect(hits).toHaveLength(5);
    expect(buildMs).toBeLessThan(10_000);
    expect(totalMs).toBeLessThan(12_000);
  });

  it("persists and reloads a 10k graph", () => {
    const dimensions = 8;
    const tenK = new HnswIndex(dimensions, { m: 8, efConstruction: 16, efSearch: 24 });
    const vectors = new Map<string, number[]>();
    for (let id = 0; id < 10_000; id += 1) {
      const value = vector(id, dimensions);
      vectors.set(`chunk-${id}`, value);
      tenK.add(`chunk-${id}`, value);
    }
    const serialized = tenK.serialize();
    const loaded = HnswIndex.load(serialized, vectors);
    expect(loaded.size).toBe(10_000);
    expect(loaded.search(vector(7_777, dimensions), 1)[0]?.id).toBe("chunk-7777");
  });
});
