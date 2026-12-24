import type { Pool } from "pg";
import { helpEvent } from "../help/owner.ts";
import { readStatus, type Status } from "./places.ts";

/**
 * When the owner's message box is told (ADR-0058, alert kind backup_failed):
 * the last backup failed, none for 26 hours, no good drill for 35 days, the
 * second copy failed, or a key file changed since the envelope was sealed.
 * Each subject is raised once, however often this runs.
 */
export const LATE_HOURS = 26;
export const DRILL_DAYS = 35;
/** The monthly reminder, before it is late. */
export const DRILL_DUE_DAYS = 30;
const stamp = (iso: string | undefined) => (iso ? iso.replace(/[^0-9]/g, "").slice(0, 14) : "never");

export function dueAlerts(s: Status | null, now: Date): Array<{ subject: string; why: string }> {
  if (!s) return [{ subject: `no-status-${stamp(now.toISOString()).slice(0, 8)}`, why: "no backup has been made to the backup folder" }];
  const out: Array<{ subject: string; why: string }> = [];
  const age = (iso: string) => (now.getTime() - Date.parse(iso)) / 3_600_000;
  if (s.lastError) out.push({ subject: `failed-${stamp(s.lastError.at)}`, why: "the last backup failed" });
  if (age(s.lastGood?.at ?? s.configuredAt) > LATE_HOURS) out.push({ subject: `late-${stamp(s.lastGood?.at)}`, why: `no backup for ${LATE_HOURS} hours` });
  if (s.drill && !s.drill.ok) out.push({ subject: `drill-failed-${stamp(s.drill.at)}`, why: "the last practised restore failed" });
  const sinceDrill = age(s.lastGoodDrill?.at ?? s.configuredAt);
  if (sinceDrill > DRILL_DAYS * 24) out.push({ subject: `drill-late-${stamp(s.lastGoodDrill?.at)}`, why: `no good practised restore for ${DRILL_DAYS} days` });
  else if (sinceDrill > DRILL_DUE_DAYS * 24) out.push({ subject: `drill-due-${stamp(s.lastGoodDrill?.at)}`, why: "the monthly practised restore is due (pnpm backup:drill)" });
  if (s.copy && !s.copy.ok) out.push({ subject: `copy-${stamp(s.copy.at)}`, why: "the second copy failed" });
  if (s.keysChanged) out.push({ subject: `keys-${s.keysChanged.mark}`, why: "a key file changed: make a new keys envelope" });
  return out;
}

export async function watchBackups(pool: Pool, operator: string, dir: string, now = new Date()): Promise<string[]> {
  // A folder that cannot be read (a disk that is gone) is the same as no backup.
  const due = dueAlerts(await readStatus(dir).catch(() => null), now);
  for (const d of due) await helpEvent(pool, operator, "backup_failed", null, d.subject);
  return due.map((d) => d.why);
}
