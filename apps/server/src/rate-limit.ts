export interface RateLimitOptions {
  rps: number;
  burst: number;
  maxConcurrent: number;
}

export type RateLimitResult = { ok: true } | { ok: false; retryAfterSec: number };

export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly rps: number,
    private readonly burst: number,
    private readonly now: () => number = () => performance.now()
  ) {
    this.tokens = burst;
    this.last = now();
  }

  take(): RateLimitResult {
    const at = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((at - this.last) / 1000) * this.rps);
    this.last = at;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((1 - this.tokens) / this.rps)) };
  }
}

export class ConcurrencyGate {
  private active = 0;

  constructor(private readonly max: number) {}

  tryAcquire(): boolean {
    if (this.active >= this.max) return false;
    this.active += 1;
    return true;
  }

  release(): void {
    if (this.active > 0) this.active -= 1;
  }

  get inFlight(): number {
    return this.active;
  }
}

export function rateLimitFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimitOptions {
  const rps = Number(env.HEARTH_RATE_LIMIT_RPS ?? 50);
  const burst = Number(env.HEARTH_RATE_LIMIT_BURST ?? 100);
  const maxConcurrent = Number(env.HEARTH_MAX_CONCURRENT_REQUESTS ?? 64);
  return {
    rps: Number.isFinite(rps) && rps >= 0 ? rps : 50,
    burst: Number.isInteger(burst) && burst >= 1 ? burst : 100,
    maxConcurrent: Number.isInteger(maxConcurrent) && maxConcurrent >= 0 ? maxConcurrent : 64
  };
}
