import { describe, expect, it } from "vitest";
import {
  detectMemoryConflict,
  localTextVector,
  memoryDecayFactor,
  memoryProvenanceView,
  reciprocalRankFusion,
  vectorCosine
} from "./memory-recall.ts";

describe("memory hybrid recall", () => {
  it("builds a deterministic unit-length hashed n-gram vector", () => {
    const first = localTextVector("项目代号 Ember 十一月发布");
    const second = localTextVector("项目代号 Ember 十一月发布");
    expect(first).toEqual(second);
    const norm = Math.sqrt(first.reduce((sum, value) => sum + value * value, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it("scores word-order rewrites above unrelated text", () => {
    const query = localTextVector("十一月发布窗口");
    const related = vectorCosine(query, localTextVector("发布窗口定在十一月"));
    const unrelated = vectorCosine(query, localTextVector("数据库迁移脚本"));
    expect(related).toBeGreaterThan(unrelated);
    expect(related).toBeGreaterThan(0.2);
  });

  it("is a character fallback, not a semantic model: 截止日期 and 到期时间 stay far apart", () => {
    expect(vectorCosine(localTextVector("截止日期"), localTextVector("到期时间"))).toBeLessThan(0.32);
  });

  it("fuses two lanes with reciprocal rank fusion", () => {
    const fused = reciprocalRankFusion([
      { lane: "lexical", ids: ["a", "b"] },
      { lane: "dense", ids: ["b", "c"] }
    ]);
    expect(fused.get("b")!.lanes).toEqual(["lexical", "dense"]);
    expect(fused.get("b")!.score).toBeCloseTo(1 / 62 + 1 / 61, 10);
    expect(fused.get("a")!.score).toBeCloseTo(1 / 61, 10);
  });

  it("decays episodic memories faster than instructions", () => {
    const now = Date.parse("2026-11-30T00:00:00Z");
    const old = "2026-01-01T00:00:00Z";
    const fresh = "2026-11-28T00:00:00Z";
    const episodic = memoryDecayFactor({ id: "e", content: "", tier: "episodic", updatedAt: old }, now);
    const instruction = memoryDecayFactor({ id: "i", content: "", tier: "instructions", updatedAt: old }, now);
    expect(episodic).toBeLessThan(instruction);
    expect(instruction).toBeGreaterThanOrEqual(0.85);
    expect(memoryDecayFactor({ id: "f", content: "", tier: "episodic", updatedAt: fresh, recallCount: 3 }, now))
      .toBeGreaterThan(episodic);
  });

  it("distinguishes duplicates from conflicting corrections", () => {
    const existing = [{ id: "m1", content: "项目代号是 Ember", supersessionKey: "project.codename" }];
    expect(detectMemoryConflict(
      { content: "项目代号是 Ember", supersessionKey: "project.codename" },
      existing
    ).conflict).toBe(false);
    const conflict = detectMemoryConflict(
      { content: "项目代号改为 Ash", supersessionKey: "project.codename" },
      existing
    );
    expect(conflict.conflict).toBe(true);
    expect(conflict.supersedesId).toBe("m1");
  });

  it("exposes provenance for the inspector", () => {
    const view = memoryProvenanceView({
      originClass: "user",
      sourceKind: "manual",
      sourceRef: "chat-42",
      trust: "high",
      taint: "clean",
      confidence: "confirmed",
      lastVerifiedAt: "2026-11-29T00:00:00Z",
      supersedesId: "m0"
    });
    expect(view.source).toBe("manual:chat-42");
    expect(view.supersedesId).toBe("m0");
  });
});
