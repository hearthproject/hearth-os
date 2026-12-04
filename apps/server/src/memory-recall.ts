/**
 * Hybrid memory recall primitives.
 *
 * The lexical lane is exact term overlap. The second lane is a deterministic
 * character n-gram vector used as a fuzzy/lexical fallback; it is not a neural
 * embedding and must not be described as semantic. When a real embedding
 * provider is ready, MemoryService replaces this fallback with bge cosine
 * similarity, then fuses the lanes with reciprocal rank fusion (k=60).
 * Tier-aware exponential decay keeps an old episodic note from outranking a
 * fresh correction.
 */

interface MemoryLike {
  id: string;
  content: string;
  tier?: string;
  importance?: number;
  updatedAt?: string;
  lastRecalledAt?: string | null;
  recallCount?: number;
}

const DIMENSIONS = 256;

function codePointHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Hashed character n-gram vector. Deterministic and cheap; this is a fuzzy
 * lexical signal, not a semantic embedding.
 */
export function localTextVector(text: string, dimensions = DIMENSIONS): number[] {
  const normalized = text.toLowerCase().replace(/\s+/g, " ").trim();
  const vector = new Array<number>(dimensions).fill(0);
  if (!normalized) return vector;
  const chars = [...normalized];
  for (let index = 0; index < chars.length; index += 1) {
    const uni = chars[index]!;
    const bi = uni + (chars[index + 1] ?? "");
    const tri = bi + (chars[index + 2] ?? "");
    for (const feature of [uni, bi, tri]) {
      if (!feature) continue;
      const hash = codePointHash(feature);
      const slot = hash % dimensions;
      const sign = (hash & 0x80000000) === 0 ? 1 : -1;
      vector[slot] = (vector[slot] ?? 0) + sign;
    }
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  if (norm > 0) {
    const scale = 1 / Math.sqrt(norm);
    for (let index = 0; index < vector.length; index += 1) vector[index] = vector[index]! * scale;
  }
  return vector;
}

export function vectorCosine(left: number[], right: number[]): number {
  if (left.length !== right.length) return 0;
  let dot = 0;
  for (let index = 0; index < left.length; index += 1) dot += (left[index] ?? 0) * (right[index] ?? 0);
  return dot;
}

export interface RankedLane {
  lane: string;
  ids: string[];
}

export interface FusedRank {
  id: string;
  score: number;
  lanes: string[];
}

/**
 * Reciprocal rank fusion: score = sum(1 / (k + rank)). Rank starts at 1.
 * Duplicated ids across lanes accumulate, which is the point of RRF.
 */
export function reciprocalRankFusion(lanes: RankedLane[], k = 60): Map<string, FusedRank> {
  const fused = new Map<string, FusedRank>();
  for (const lane of lanes) {
    lane.ids.forEach((id, index) => {
      const score = 1 / (k + index + 1);
      const previous = fused.get(id);
      if (previous) {
        previous.score += score;
        if (!previous.lanes.includes(lane.lane)) previous.lanes.push(lane.lane);
      } else {
        fused.set(id, { id, score, lanes: [lane.lane] });
      }
    });
  }
  return fused;
}

import { memoryDecayFactor } from "@hearth/core";

export { memoryDecayFactor };

/** Compact provenance tuple shown by the memory inspector. */
export function memoryProvenanceView(memory: {
  originClass?: string;
  sourceKind?: string;
  sourceRef?: string | null;
  trust?: string;
  taint?: string;
  confidence?: string;
  lastVerifiedAt?: string | null;
  supersedesId?: string | null;
}): {
  origin: string;
  source: string;
  trust: string;
  taint: string;
  confidence: string;
  verifiedAt: string | null;
  supersedesId: string | null;
} {
  return {
    origin: memory.originClass ?? "unknown",
    source: memory.sourceKind ? `${memory.sourceKind}${memory.sourceRef ? `:${memory.sourceRef}` : ""}` : "unknown",
    trust: memory.trust ?? "unknown",
    taint: memory.taint ?? "unknown",
    confidence: memory.confidence ?? "unknown",
    verifiedAt: memory.lastVerifiedAt ?? null,
    supersedesId: memory.supersedesId ?? null
  };
}

/**
 * Conflict detector used when a new memory is about to be written: the same
 * supersession key with different content is a conflict, not a duplicate.
 */
export function detectMemoryConflict(
  incoming: { id?: string; content: string; supersessionKey?: string | null; subjectKey?: string | null },
  existing: Array<{ id: string; content: string; supersessionKey?: string | null; subjectKey?: string | null }>
): { conflict: boolean; supersedesId: string | null; reason: string } {
  const key = incoming.supersessionKey ?? incoming.subjectKey ?? null;
  if (!key) return { conflict: false, supersedesId: null, reason: "no supersession key" };
  const sameKey = existing.filter((memory) => (memory.supersessionKey ?? memory.subjectKey ?? null) === key);
  if (sameKey.length === 0) return { conflict: false, supersedesId: null, reason: "no prior memory for key" };
  const incomingVector = localTextVector(incoming.content);
  const similar = sameKey
    .map((memory) => ({ memory, similarity: vectorCosine(incomingVector, localTextVector(memory.content)) }))
    .sort((left, right) => right.similarity - left.similarity)[0]!;
  if (similar.similarity >= 0.92) {
    return { conflict: false, supersedesId: null, reason: `duplicate (${similar.similarity.toFixed(2)})` };
  }
  return {
    conflict: true,
    supersedesId: similar.memory.id,
    reason: `same key, different content (${similar.similarity.toFixed(2)})`
  };
}
