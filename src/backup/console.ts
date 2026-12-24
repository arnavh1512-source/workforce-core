import { html, table, type Safe } from "../console/html.ts";
import type { DomainPages } from "../console/pages.ts";
import type { Pool } from "pg";
import { readStatus, type Status } from "./places.ts";
import { dueAlerts, watchBackups } from "./watch.ts";

/** The owner's Backups page (ADR-0058): last backup, last drill, where, size, next. Nothing else. */
const when = (iso: string | undefined) => (iso ? `${iso.slice(0, 16).replace("T", " ")} UTC` : "never");
const size = (bytes: number) => (bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

export function backupsBody(dir: string | undefined, s: Status | null, now = new Date()): Safe {
  if (!dir) return html`<p class="warn">Backups are not set up. See docs/when-it-breaks.md.</p>`;
  const why = dueAlerts(s, now).map((d) => d.why);
  const next = s?.nextAt ?? (s?.lastGood ? new Date(Date.parse(s.lastGood.at) + 24 * 3_600_000).toISOString() : undefined);
  return html`${why.length ? html`<p class="warn">Needs you: ${why.join("; ")}.</p>` : ""}
    ${table(["", ""], [
      ["Last backup", s?.lastGood ? when(s.lastGood.at) : "never"],
      ["Last practised restore", s?.drill ? `${when(s.drill.at)}, ${s.drill.ok ? "passed" : "FAILED"} in ${Math.ceil(s.drill.seconds)} s. ${s.drill.note}` : "never (run pnpm backup:drill)"],
      ["Where", `${dir}${s?.copy ? `, and a copy in ${s.copy.place}` : ""}`],
      ["Size", s?.lastGood ? size(s.lastGood.bytes) : "-"],
      ["Next backup", next ? when(next) : "as soon as the timer or your scheduler runs"],
    ])}`;
}

export function backupPages(pool: Pool, o: { dir?: string } = {}): DomainPages {
  const dir = o.dir;
  return {
    domain: "backups",
    nav: [["/backups", "Backups"]],
    routes: [{
      method: "GET",
      path: /^\/backups$/,
      handler: async (c) => {
        if (dir) await watchBackups(pool, c.operator, dir);
        c.page("Backups", backupsBody(dir, dir ? await readStatus(dir).catch(() => null) : null));
      },
    }],
  };
}
