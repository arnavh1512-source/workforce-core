import type { Pool, PoolClient } from "pg";
import { humanAct, humanRead } from "../console/db.ts";
import { openAttachment } from "./attachment.ts";
import { said, summary, SEVERITIES, SAY, type Severity } from "./agent.ts";
import type { OwnerPager } from "./pager.ts";

/** The owner's side of the Help Agent (ADR-0053): everything goes through wf.ws_owner_help_* as wf_human. */
export type HelpMessage = { id: number; author: "person" | "owner"; text: string | null; at: string; read: boolean };
export type HelpThread = {
  id: string; company: string; companyName: string; severity: Severity; state: "open" | "closed"; area: string; symptom: string;
  topic: string | null; asks: string[]; context: Record<string, string>; date: string; sentAt: string; closedBy: string | null;
  waiting: boolean; companies: number; problem: { id: number; title: string; status: string; resolved: boolean } | null;
  file: { kind: string; size: number; deleted: boolean } | null; messages: HelpMessage[];
};
export type Alert = { id: number; kind: string; company: string | null; firstAt: string; lastAt: string; closed: boolean; count: number; subjects: string[] };
export type HelpBox = {
  threads: HelpThread[]; urgent: number; waiting: number; alerts: Alert[];
  problems: Array<{ id: number; title: string; status: string; area: string; symptom: string; companies: number }>;
  outage: { id: number; text: string; since: string } | null;
  events: Array<{ id: number; type: "helpMessage" | "helpAnswered"; company: string; thread: string; severity: Severity; at: string }>;
};

export const ALERTS: Record<string, string> = {
  site_errors: "Errors on the company site",
  agent_errors: "Agent jobs failing",
  agent_stopped: "An agent process seems to have stopped",
  spend_cap: "A monthly AI spending cap was reached",
  backup_failed: "Backups need you (see the Backups page)",
  stop_pressed: "The stop button was pressed",
  payment_small: "A payment for a quote is too small",
  payment_refunded: "A payment for a quote was refunded",
  payment_not_synced: "A payment for a quote was not recorded by the payment sync",
};

/** Drafts the owner may start from. Never sent by themselves. */
export const TEMPLATES: Record<string, { label: string; text: string }> = {
  looking: { label: "I am looking at it", text: "Thank you for telling me. I am looking into it." },
  more: { label: "Ask what happened", text: "Could you tell me what you did just before it happened? Please do not send passwords, keys or full account or card numbers." },
  fixed: { label: "It is fixed", text: "This should be fixed now. Please try again, and reply here if it still happens." },
};

/** How a conversation's company-side agent answers, in words, for the owner. */
export function tried(t: HelpThread): string[] {
  const out = said(t).map((s) => (s.topic ? `Answered from the Guide: ${s.topic.title}` : `Asked: ${s.text}`));
  if (t.topic) out.push(`They pressed "${SAY.notHelped}".`);
  if (t.problem) out.push(`Told them about the known problem: ${t.problem.title}`);
  return out;
}
export const summaryOf = (t: HelpThread) => summary(t.severity, t.area, t.symptom, t.messages.find((m) => m.author === "person")?.text ?? "");
export const severityName = (s: string) => SEVERITIES[s as Severity] ?? s;

const call = async <T>(c: PoolClient, fn: string, args: unknown[]): Promise<T> =>
  (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as T;
const act = <T>(pool: Pool, fn: string, args: unknown[]) => humanAct(pool, (c) => call<T>(c, fn, args));

export const helpBox = (pool: Pool) => humanRead(pool, (c) => call<HelpBox>(c, "ws_owner_help_box", []));
export const helpThread = (pool: Pool, operator: string, thread: string) => act<HelpThread>(pool, "ws_owner_help_thread", [operator, thread]);
export const helpReply = (pool: Pool, operator: string, thread: string, text: string) => act<string>(pool, "ws_owner_help_reply", [operator, thread, text]).then(Number);
export const helpTakeBack = (pool: Pool, operator: string, message: number) => act<string>(pool, "ws_owner_help_take_back", [operator, message]);
export const helpState = (pool: Pool, operator: string, thread: string, open: boolean) => act<void>(pool, "ws_owner_help_state", [operator, thread, open]);
export const helpKnown = (pool: Pool, operator: string, thread: string, title: string, status: string) => act<string>(pool, "ws_owner_help_known", [operator, thread, title, status]).then(Number);
export const helpUnknown = (pool: Pool, operator: string, problem: number) => act<void>(pool, "ws_owner_help_unknown", [operator, problem]);
export const helpOutage = (pool: Pool, operator: string, text: string) => act<void>(pool, "ws_owner_help_outage", [operator, text]);
export const alertState = (pool: Pool, operator: string, alert: number, open: boolean) => act<void>(pool, "ws_owner_help_alert_state", [operator, alert, open]);
export const helpEvent = (pool: Pool, operator: string, kind: "backup_failed" | "stop_pressed", company: string | null, subject: string) =>
  act<void>(pool, "ws_owner_help_event", [operator, kind, company, subject]);

/** The attachment in the clear. The database writes it into the company's Changes first. */
export async function helpAttachment(pool: Pool, operator: string, thread: string, keyFile: string): Promise<{ name: string; data: Buffer }> {
  const f = await humanAct(pool, async (c) =>
    (await c.query<{ company: string; id: string; kind: string; key_version: number; nonce: Buffer; content: Buffer }>(`SELECT * FROM wf.ws_owner_help_file($1, $2)`, [operator, thread])).rows[0]!);
  return { name: `help-${thread.slice(0, 8)}.${f.kind}`, data: openAttachment(keyFile, f) };
}

/** Notices stopped agents, failures and caps, deletes old attachments, and hands urgent ones to the pager if there is one. */
export async function sweepHelp(pool: Pool, operator: string, pager: OwnerPager | null = null): Promise<number> {
  const deleted = await act<number>(pool, "ws_owner_help_sweep", [operator]);
  if (pager) for (const p of await act<Array<{ thread: string; company: string }>>(pool, "ws_owner_help_pages", [operator])) await pager.urgent(p);
  return deleted;
}

/** The part of the owner's dashboard data (docs/owner-dashboard.md). */
export function helpFeed(b: HelpBox) {
  const openAlerts = b.alerts.filter((a) => !a.closed);
  return {
    // What the screen crawler shows: a number and nothing else.
    counts: { urgent: b.urgent, waiting: b.waiting + openAlerts.length, conversations: b.waiting, alerts: openAlerts.length },
    notifications: b.threads.filter((t) => t.waiting && t.severity === "blocked").map((t) => ({ thread: t.id, company: t.company, at: t.sentAt, summary: summaryOf(t) })),
    conversations: b.threads.map((t) => ({
      id: t.id, company: t.company, companyName: t.companyName, severity: t.severity, state: t.state, waiting: t.waiting,
      summary: summaryOf(t), tried: tried(t), companiesAffected: t.companies, attachment: t.file, context: t.context,
      messages: t.messages.map((m) => ({ id: m.id, from: m.author, text: m.text, at: m.at, read: m.read })),
    })),
    alerts: b.alerts,
    knownProblems: b.problems,
    outage: b.outage,
    events: b.events,
  };
}
