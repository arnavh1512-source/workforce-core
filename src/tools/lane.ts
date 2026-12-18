import type { TaskServices } from "./types.ts";

/**
 * Add-on A (ADR-0028): the single-owner lane for irreversible actions, one per
 * client. Only one holder at a time; a holder that goes silent past its lease
 * is replaced (the fence goes up), so the lane can never stay stuck.
 */
export const LANE_SCOPE = "lane_irreversible";
export const LANE_KEY = "lane";
type Lane = NonNullable<TaskServices["lane"]>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Backed by wf.ownerships: works across processes. */
export function databaseLane(
  q: {
    ownClaim(scope: string, project: string, key: string, owner: string, ttlSeconds: number): Promise<string | null>;
    ownRelease(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean>;
    ownRenew(scope: string, project: string, key: string, owner: string, fence: string, ttlSeconds: number): Promise<boolean>;
  },
  project: string,
  owner: string,
  opts: { pollMs?: number; killed?: () => boolean } = {},
): Lane {
  return {
    async acquire(ttlMs, waitMs) {
      const until = Date.now() + waitMs;
      for (;;) {
        if (opts.killed?.()) return null;
        const f = await q.ownClaim(LANE_SCOPE, project, LANE_KEY, owner, Math.ceil(ttlMs / 1000));
        if (f !== null) return { fence: f };
        if (Date.now() >= until) return null;
        await sleep(opts.pollMs ?? 25);
      }
    },
    async renew(fence, ttlMs) {
      if (opts.killed?.()) return false; // a crashed holder renews nothing
      return q.ownRenew(LANE_SCOPE, project, LANE_KEY, owner, fence, Math.ceil(ttlMs / 1000));
    },
    async release(fence) {
      if (opts.killed?.()) return; // a crashed holder releases nothing; its lease runs out
      await q.ownRelease(LANE_SCOPE, project, LANE_KEY, owner, fence);
    },
  };
}

/** In memory, for unit tests: the same rules within one process. */
export class MemoryLanes {
  private readonly held = new Map<string, { fence: number; until: number }>();
  private fences = new Map<string, number>();
  maxConcurrent = 0;
  private active = 0;
  /** Lanes are per project. */
  for(project: string): Lane {
    return {
      acquire: async (ttlMs, waitMs) => {
        const until = Date.now() + waitMs;
        for (;;) {
          const h = this.held.get(project);
          if (!h || h.until <= Date.now()) {
            if (h) this.active--; // an expired holder was replaced without releasing
            const fence = (this.fences.get(project) ?? 0) + 1;
            this.fences.set(project, fence);
            this.held.set(project, { fence, until: Date.now() + ttlMs });
            this.active++;
            this.maxConcurrent = Math.max(this.maxConcurrent, this.active);
            return { fence: String(fence) };
          }
          if (Date.now() >= until) return null;
          await sleep(5);
        }
      },
      renew: async (fence, ttlMs) => {
        const h = this.held.get(project);
        if (!h || String(h.fence) !== fence || h.until <= Date.now()) return false;
        h.until = Date.now() + ttlMs;
        return true;
      },
      release: async (fence) => {
        const h = this.held.get(project);
        if (h && String(h.fence) === fence) {
          this.held.delete(project);
          this.active--;
        }
      },
    };
  }
}
