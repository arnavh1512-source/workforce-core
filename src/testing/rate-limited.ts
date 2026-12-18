/**
 * TEST INFRASTRUCTURE. A fake outside resource with a rate limit, like a model
 * API or a website: its own token bucket; a call over the limit gets 429.
 */
export class FakeRateLimitedResource {
  private tokens: number;
  private last = Date.now();
  calls = 0;
  rejected429 = 0;
  readonly served: Array<{ agent: string; tag: string; at: number }> = [];
  private readonly capacity: number;
  private readonly refillPerSec: number;
  constructor(capacity: number, refillPerSec: number) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.tokens = capacity;
  }
  call(agent: string, tag: string): { status: 200 | 429 } {
    const t = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((t - this.last) / 1000) * this.refillPerSec);
    this.last = t;
    this.calls++;
    if (this.tokens < 1) {
      this.rejected429++;
      return { status: 429 };
    }
    this.tokens -= 1;
    this.served.push({ agent, tag, at: t });
    return { status: 200 };
  }
}
