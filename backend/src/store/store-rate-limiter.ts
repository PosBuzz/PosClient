/**
 * Fixed-window counters for the public store routes (PLAN 9). In memory: the API is one process (like the other
 * throttles). Expired windows are dropped once a window, so the map only ever holds the callers of the last minute.
 */
export class StoreRateLimiter {
  private readonly windows = new Map<
    string,
    { count: number; endsAt: number }
  >();
  private nextSweep = 0;

  constructor(private readonly windowMs = 60_000) {}

  /** Counts one call; over the limit it answers how many seconds are left in the window */
  hit(
    key: string,
    limit: number,
    now: number = Date.now(),
  ): { allowed: true } | { allowed: false; retryAfter: number } {
    this.sweep(now);
    let window = this.windows.get(key);
    if (!window || window.endsAt <= now) {
      window = { count: 0, endsAt: now + this.windowMs };
      this.windows.set(key, window);
    }
    if (window.count >= limit) {
      return {
        allowed: false,
        retryAfter: Math.ceil((window.endsAt - now) / 1000),
      };
    }
    window.count += 1;
    return { allowed: true };
  }

  get size(): number {
    return this.windows.size;
  }

  private sweep(now: number) {
    if (now < this.nextSweep) return;
    this.nextSweep = now + this.windowMs;
    for (const [key, window] of this.windows) {
      if (window.endsAt <= now) this.windows.delete(key);
    }
  }
}
