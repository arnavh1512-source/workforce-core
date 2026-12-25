import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ConfigError } from "../core/errors.ts";
import { PLAYBOOK_DEPARTMENTS } from "./playbooks.ts";

/**
 * Free, open-source tools an agent may suggest (ADR-0072). A short list that was checked, one
 * file per department: an agent suggests from it and from nowhere else, so it cannot name a
 * dead project, a wrong licence or one that does not exist. Nothing here is installed or run.
 */
export const PROJECTS_DIR = join(import.meta.dirname, "../../open-source");
/** Looked at again within half a year: licences change and projects are given up. */
export const CHECK_DAYS = 184;

/** What a company may do, in the words people see. `ask_first`: free, but with conditions a person should read. */
export const LICENCES: Readonly<Record<string, "free" | "ask_first">> = {
  MIT: "free", "Apache-2.0": "free", "BSD-2-Clause": "free", "BSD-3-Clause": "free", ISC: "free", "MPL-2.0": "free", "PostgreSQL": "free",
  "GPL-2.0": "free", "GPL-3.0": "free", "LGPL-3.0": "free", "AGPL-3.0": "free",
  // Free for a company's own use, but not an open-source licence, or parts of it are paid.
  "Elastic-2.0": "ask_first", "Sustainable-Use": "ask_first", "BUSL-1.1": "ask_first", mixed: "ask_first",
};
const Day = z.string().regex(/^20\d{2}-\d{2}-\d{2}$/);
const Https = z.string().regex(/^https:\/\/[a-z0-9.-]+(\/[^\s"'<>]*)?$/i);
const plain = (min: number, max: number) => z.string().min(min).max(max).regex(/^[^\n<>]*$/);
export const Project = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  name: plain(2, 40),
  /** The need it answers, as a shop owner would say it. */
  need: plain(10, 90),
  /** What it is, in plain words. No numbers, no praise. */
  what: plain(20, 220),
  repo: z.string().regex(/^https:\/\/(?:github\.com|codeberg\.org)\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  site: Https,
  licence: z.enum(Object.keys(LICENCES) as [string, ...string[]]),
  /** Who can set it up. easy: a person who is good with computers, following a guide. it_person: needs a server. developer: needs building work. */
  setup: z.enum(["easy", "it_person", "developer"]),
  /** The one thing to know before choosing it. */
  careful: plain(10, 220),
  checked: Day,
  /** Where the licence and "still maintained" were read. */
  sources: z.array(Https).min(2).max(5),
  /** Taken out of use without deleting it. */
  off: z.boolean().optional(),
});
export type Project = z.infer<typeof Project> & { department: string };

export function loadProjects(dir = PROJECTS_DIR): Project[] {
  const all: Project[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const department = file.slice(0, -5);
    if (!(PLAYBOOK_DEPARTMENTS as readonly string[]).includes(department)) throw new ConfigError(`open-source/${file}: no such department`);
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
    } catch {
      throw new ConfigError(`open-source/${file}: not JSON`);
    }
    const r = z.array(Project).min(1).max(6).safeParse(raw);
    if (!r.success) throw new ConfigError(`open-source/${file}: ${r.error.issues[0]!.path.join(".")} ${r.error.issues[0]!.message}`);
    for (const p of r.data) {
      if (all.some((x) => x.department === department && x.id === p.id)) throw new ConfigError(`open-source/${file}: ${p.id} is there twice`);
      all.push({ ...p, department });
    }
  }
  return all;
}
/** What may be suggested: not switched off. */
export const suggestable = (all: readonly Project[]): Project[] => all.filter((p) => !p.off);
/** Ids that were not looked at for too long; a test fails, so that a person looks again. */
export const stale = (all: readonly Project[], today: string): string[] => all.filter((p) => !p.off && Date.parse(today) - Date.parse(p.checked) > CHECK_DAYS * 86_400_000).map((p) => `${p.department}/${p.id}`);
