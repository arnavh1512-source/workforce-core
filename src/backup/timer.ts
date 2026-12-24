import pg from "pg";
import { makeBackup } from "./make.ts";
import { targetFromEnv } from "./pg.ts";
import { backupDir, readStatus, secondPlace, updateStatus, type Env, type Status } from "./places.ts";
import { syncRemovals } from "./removals.ts";

/**
 * The simple timer (ADR-0058): a backup once a day, a failed one tried again
 * after an hour, and the list of removals brought up to date every round.
 */
export const EVERY_HOURS = 24;

export function backupDue(s: Status | null, now: Date): boolean {
  const hours = (iso: string) => (now.getTime() - Date.parse(iso)) / 3_600_000;
  if (s?.lastError && s.lastAttempt) return hours(s.lastAttempt) >= 1;
  return !s?.lastGood || hours(s.lastGood.at) >= EVERY_HOURS;
}

export async function timerRound(env: Env = process.env, now = new Date(), log: (line: string) => void = console.log): Promise<void> {
  const dir = backupDir(env);
  if (backupDue(await readStatus(dir).catch(() => null), now)) {
    const made = await makeBackup({ env, now });
    log(`backup made: ${made.label.file} (${made.label.bytes} bytes)`);
  } else {
    const c = new pg.Client(targetFromEnv(env));
    c.on("error", () => {});
    await c.connect();
    try {
      await syncRemovals(c, dir, secondPlace(env));
    } finally {
      await c.end();
    }
  }
  await updateStatus(dir, (s) => {
    s.nextAt = new Date(Date.parse(s.lastGood?.at ?? now.toISOString()) + EVERY_HOURS * 3_600_000).toISOString();
  }, now);
}
