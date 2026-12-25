/**
 * Password attempts are counted BEFORE the password is checked, so requests
 * sent all at once cannot get past the limit, and the slow checks themselves
 * run only a few at a time.
 */
export class AttemptLimiter {
  private readonly seen = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly now: () => number;
  constructor(opts: { windowMs?: number; now?: () => number } = {}) {
    this.windowMs = opts.windowMs ?? 15 * 60_000;
    this.now = opts.now ?? Date.now;
  }
  private recent(key: string): number[] {
    const cut = this.now() - this.windowMs;
    return (this.seen.get(key) ?? []).filter((t) => t > cut);
  }
  /** Records one attempt under every key, unless any key is already at its limit (then nothing is recorded). */
  take(keys: ReadonlyArray<readonly [key: string, limit: number]>): boolean {
    if (keys.some(([k, limit]) => this.recent(k).length >= limit)) return false;
    if (this.seen.size > 10_000) for (const k of [...this.seen.keys()]) if (!this.recent(k).length) this.seen.delete(k);
    for (const [k] of keys) this.seen.set(k, [...this.recent(k), this.now()]);
    return true;
  }
  /** A success forgets this account's failures. */
  forget(key: string): void {
    this.seen.delete(key);
  }
  /** A success does not count against the address, but earlier failures from it stay. */
  giveBack(key: string): void {
    const xs = this.recent(key);
    xs.pop();
    this.seen.set(key, xs);
  }
}

/**
 * Wrong sign-ins for one person from everywhere together, in 15 minutes. Each place has its own, lower limit: if the
 * low one counted everywhere, anyone who knows an email could lock that person out. A 12-character password or a
 * backup code is still far out of reach at 100 tries.
 */
export const ACCOUNT_EVERYWHERE = 100;

/** Files that may be chosen at once for an Inbox. */
export const MAX_BATCH_FILES = 50;

/** Too many password checks are waiting. */
export class Busy extends Error {}

/** At most `size` jobs at once; a bounded line behind them. */
export class Gate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly size: number;
  private readonly line: number;
  constructor(size = 2, line = 100) {
    this.size = size;
    this.line = line;
  }
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.size) {
      if (this.waiting.length >= this.line) throw new Busy("too many sign-ins at once");
      await new Promise<void>((go) => this.waiting.push(go)); // the finishing job hands its place over
    } else this.running++;
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
