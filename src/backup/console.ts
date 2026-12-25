import { html, when, type Safe } from "../console/html.ts";
import { table } from "../workspace/ui.ts";
import type { DomainPages } from "../console/pages.ts";
import { readStatus, type Status } from "./places.ts";
import { dueAlerts } from "./watch.ts";

/** The owner's Backups page (ADR-0058): last backup, last drill, where, size, next. Nothing else. */
const at = (iso: string | undefined) => (iso ? when(iso) : "never");
const size = (bytes: number) => (bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

export function backupsBody(dir: string | undefined, s: Status | null, now = new Date()): Safe {
  if (!dir) return html`<p class="warn">Backups are not set up. See docs/when-it-breaks.md.</p>`;
  const why = dueAlerts(s, now).map((d) => d.why);
  const next = s?.nextAt ?? (s?.lastGood ? new Date(Date.parse(s.lastGood.at) + 24 * 3_600_000).toISOString() : undefined);
  return html`${why.length ? html`<p class="warn">Needs you: ${why.join("; ")}.</p>` : ""}
    ${table(["", ""], [
      ["Last backup", at(s?.lastGood?.at)],
      ["Last practised restore", s?.drill ? `${at(s.drill.at)}, ${s.drill.ok ? "passed" : "FAILED"} in ${Math.ceil(s.drill.seconds)} s. ${s.drill.note}` : "never (run pnpm backup:drill)"],
      ["Where", `${dir}${s?.copy ? `, and a copy in ${s.copy.place}` : ""}`],
      ["Size", s?.lastGood ? size(s.lastGood.bytes) : "-"],
      ["Next backup", next ? at(next) : "as soon as the timer or your scheduler runs"],
    ])}`;
}

/** Read only: the console's own round (apps/console.ts) puts alerts in the message box. */
export function backupPages(o: { dir?: string } = {}): DomainPages {
  const dir = o.dir;
  return {
    domain: "backups",
    nav: [["/backups", "Backups"]],
    // A backup that failed, is late or was never practised (the same rules as the message box).
    needsMe: async () => (dir ? [{ label: "Backup problems", count: dueAlerts(await readStatus(dir).catch(() => null), new Date()).length, href: "/backups" }] : []),
    routes: [{
      method: "GET",
      path: /^\/backups$/,
      handler: async (c) => {
        c.page("Backups", backupsBody(dir, dir ? await readStatus(dir).catch(() => null) : null));
      },
    }],
  };
}
