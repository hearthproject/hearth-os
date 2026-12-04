/**
 * Tier-aware exponential decay for memory freshness.
 *
 * This is the single implementation used by server-side recall and by the web
 * inspector, so a memory's displayed freshness always matches the score that
 * recall actually applies. Decay moves toward a per-tier floor; explicit recall
 * slows it down because a memory that keeps proving useful stays warm.
 */

export const MEMORY_DECAY_HALF_LIFE_DAYS: Readonly<Record<string, number>> = {
  instructions: 730,
  curated: 365,
  prospective: 45,
  episodic: 30
};

export interface MemoryDecayInput {
  id?: string | undefined;
  content?: string | undefined;
  tier?: string | undefined;
  updatedAt?: string | undefined;
  lastRecalledAt?: string | null | undefined;
  recallCount?: number | undefined;
}

export function memoryDecayFactor(memory: MemoryDecayInput, now = Date.now()): number {
  const reference = memory.lastRecalledAt || memory.updatedAt;
  if (!reference) return 1;
  const ageDays = Math.max(0, now - Date.parse(reference)) / 86_400_000;
  const halfLife = MEMORY_DECAY_HALF_LIFE_DAYS[memory.tier ?? "episodic"] ?? 30;
  const floor = memory.tier === "instructions" ? 0.85 : memory.tier === "curated" ? 0.7 : 0.4;
  const recallBoost = Math.min(30, (memory.recallCount ?? 0) * 3);
  const effectiveAge = Math.max(0, ageDays - recallBoost);
  const decayed = Math.pow(0.5, effectiveAge / halfLife);
  return Number((floor + (1 - floor) * decayed).toFixed(4));
}
