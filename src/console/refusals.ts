/**
 * Refused logins need no sign-in, so anyone who can reach a console could grow
 * its append-only audit log without limit (ADR-0045). The first refusal of a
 * kind from an address is written at once; later ones in the same window are
 * counted and written as one "<action>_summary" row when it ends. The counts
 * are held in memory: a crash loses them, never the first row.
 */
export type RefusalWrite = (action: string, address: string, detail: Record<string, unknown>) => Promise<void>;

type Window = { action: string; address: string; from: number; to: number; count: number; matched: number | null; addresses: Set<string> | null; timer: NodeJS.Timeout };

/** Beyond this many addresses in one window, the rest of a kind share one window, so the rows stay bounded. */
export const MAX_ADDRESSES = 200;
const SAMPLE = 20;
export const OTHERS = "(other addresses)";

export class RefusalLog {
  private readonly open = new Map<string, Window>();
  private readonly write: RefusalWrite;
  private readonly o: { windowMs: number; maxAddresses: number; now: () => number };
  constructor(write: RefusalWrite, o: Partial<{ windowMs: number; maxAddresses: number; now: () => number }> = {}) {
    this.write = write;
    this.o = { windowMs: 15 * 60_000, maxAddresses: MAX_ADDRESSES, now: Date.now, ...o };
  }

  /** usernameMatched: whether a refused login named the right account; counted in the summary. */
  async record(action: string, address: string, usernameMatched?: boolean): Promise<void> {
    const now = this.o.now();
    let key = `${action}\n${address}`;
    let shared = false;
    if (!this.open.has(key) && this.open.size >= this.o.maxAddresses) {
      key = `${action}\n${OTHERS}`;
      shared = true;
    }
    let w = this.open.get(key);
    let ended: Promise<void> | undefined;
    if (w && now - w.from >= this.o.windowMs) {
      ended = this.end(key);
      w = undefined;
    }
    if (w) {
      w.count++;
      w.to = now;
      if (usernameMatched !== undefined) w.matched = (w.matched ?? 0) + (usernameMatched ? 1 : 0);
      if (w.addresses && w.addresses.size < SAMPLE) w.addresses.add(address);
      await ended;
      return;
    }
    // Opened before anything is awaited, so attempts sent together are counted, not each written.
    this.start(key, { action, address: shared ? OTHERS : address, from: now, to: now, count: 0, matched: usernameMatched === undefined ? null : 0, addresses: shared ? new Set() : null });
    await ended;
    await this.write(action, address, usernameMatched === undefined ? {} : { usernameMatched });
  }

  /** Write every open summary now; a console does this as it closes. */
  async flush(): Promise<void> {
    await Promise.all([...this.open.keys()].map((k) => this.end(k)));
  }

  private start(key: string, w: Omit<Window, "timer">): void {
    const timer = setTimeout(() => void this.end(key), this.o.windowMs);
    timer.unref();
    this.open.set(key, { ...w, timer });
  }

  private async end(key: string): Promise<void> {
    const w = this.open.get(key);
    if (!w) return;
    this.open.delete(key);
    clearTimeout(w.timer);
    if (w.count === 0) return;
    try {
      await this.write(`${w.action}_summary`, w.address, {
        count: w.count, from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString(),
        ...(w.matched === null ? {} : { usernameMatched: w.matched }),
        ...(w.addresses ? { addresses: [...w.addresses] } : {}),
      });
    } catch (err) {
      // Kept for the next window rather than lost.
      const next = this.open.get(key);
      if (next) next.count += w.count;
      else this.start(key, w);
      console.error(`could not write the summary of refused logins: ${(err as Error).message}`);
    }
  }
}
