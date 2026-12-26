import { csrfField, html, type Safe } from "../console/html.ts";
import { indiaDay } from "../core/india.ts";
import { dayWords, RULES, type CaseKind, type Fact, type Figures, type Source } from "../find-money/figures.ts";
import type { Role } from "../find-money/sources.ts";
import type { Me } from "./store.ts";
import { icon, table, tag, when } from "./ui.ts";

/** "Find my money" (ADR-0095). Names, bill numbers and complaints are people's text: always escaped. No scripts. */
export type Outcome = "promised" | "paid" | "disputed" | "credit_note" | "written_off" | "done" | "not_money";
export type Case = {
  id: string; kind: CaseKind; title: string; amount: number; peak: number; firstWeek: string; firstAmount: number; facts: Fact[]; reasons: Fact[]; next: string; departments: string[];
  seen: Array<{ week: string; amount: number }>; gone: string | null; who: { id: string; name: string; active: boolean } | null; due: string | null; outcome: Outcome | null; outcomeOn: string | null; note: string | null;
};
export type Week = { week: string; madeAt: string; figures: { [K in keyof Figures]: number | null }; sources: Source[]; asOf: Partial<Record<CaseKind, string>> };
export type FindPage = { weeks: Week[]; cases: Case[]; people: Array<{ id: string; name: string }> };
type LogLine = { id: number; at: string; by: string; after: { who?: string | null; name?: string | null; due?: string | null; outcome?: Outcome | null; outcome_on?: string | null; note?: string | null }; undoes: number | null; undoneBy: number | null; undo: boolean };
export type OneCase = { case: Case; asOf: string | null; people: FindPage["people"]; log: LogLine[] };

export const KINDS: Readonly<Record<CaseKind, { head: string; what: string }>> = {
  overdue: { head: "Late from customers", what: "Bills past their due date, less what the customer paid ahead." },
  idle: { head: "Stock that lies still", what: `Nothing of it has moved for more than ${RULES.idleDays} days. This is its value in your list, not a loss.` },
  twice: { head: "Bills entered twice", what: "The same supplier, bill number and amount stands more than once. Look at the bank before you ask for money back." },
  dearer: { head: "Bought dearer than before", what: `The last ${RULES.recentDays} days against the average rate before, from the same supplier. Only what is more than ${RULES.rise * 100}% above it.` },
  below_cost: { head: "Sold below cost", what: `Sales of the last ${RULES.recentDays} days for less than the cost in your register.` },
};
const ORDER = Object.keys(KINDS) as CaseKind[];
const OUTCOMES: Readonly<Record<Outcome, string>> = {
  promised: "They promised to pay", paid: "Paid", disputed: "They dispute it", credit_note: "Settled with a credit note", written_off: "Given up", done: "Dealt with", not_money: "Not right: do not count it",
};
const outcomesFor = (kind: CaseKind, admin: boolean): Outcome[] => [
  ...(kind === "overdue" ? (["promised", "paid", "disputed", "credit_note"] as const) : kind === "twice" ? (["promised", "paid", "disputed", "credit_note", "done"] as const) : (["done"] as const)),
  ...(admin ? (["written_off", "not_money"] as const) : [])];

/** What to add, and where it usually is in Tally. */
const LISTS: ReadonlyArray<{ role: Role; name: string; needs: string; where: string; gives: string }> = [
  { role: "outstanding", name: "Outstanding list", needs: "customer, bill, amount, due date", where: "In Tally: Display More Reports, Statements of Accounts, Outstandings, Receivables", gives: "who is late" },
  { role: "stock", name: "Stock list with ages", needs: "item, value, and the last movement or the age in days", where: "In Tally: Display More Reports, Statements of Inventory, Ageing Analysis", gives: "what lies still" },
  { role: "purchases", name: "Purchase register", needs: "date, supplier, bill number, amount; with item, quantity and rate also prices", where: "In Tally: Display More Reports, Account Books, Purchase Register", gives: "bills entered twice, dearer prices" },
  { role: "sales", name: "Sales register with cost", needs: "date, customer or item, value, cost", where: "From your sales or costing sheet", gives: "what is sold below cost" },
];
const WHY_LISTS = "Complaints, credit notes and the dispatch log are used too, when they are here: they often say why a customer does not pay.";
const ROLE: Readonly<Record<Role, string>> = { outstanding: "Outstanding list", stock: "Stock list", purchases: "Purchase register", sales: "Sales register", complaints: "Complaints: why somebody does not pay", credit_notes: "Credit notes: why", dispatch: "Dispatch log: why" };

export const rupees = (paise: number): string => `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
/** As these companies say it. */
export const short = (paise: number): string => { const n = paise / 100; return n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} crore` : n >= 1e5 ? `₹${(n / 1e5).toFixed(2)} lakh` : rupees(paise); };
const post = (me: Me, action: string, inner: Safe) => html`<form method="post" action="${action}">${csrfField(me.csrf)}${inner}</form>`;
const words = (s: string) => html`<bdi>${s}</bdi>`;
const sum = (list: readonly Case[], f: (c: Case) => number) => list.reduce((n, c) => n + f(c), 0);

/** Promised, the day is over, and the list is newer than that day: they did not pay. Before a newer list nobody can say. */
export const broken = (c: Case, asOf: string | null | undefined): boolean => c.outcome === "promised" && !c.gone && !!c.outcomeOn && !!asOf && c.outcomeOn < asOf;
/** Somebody said it is settled, and the newer list still has it. The day it was said is not known here, so it is a question and no reproach. */
const stillThere = (c: Case) => !c.gone && (c.outcome === "paid" || c.outcome === "credit_note");
const isOpen = (c: Case) => !c.gone && c.outcome !== "not_money" && c.outcome !== "written_off" && c.outcome !== "done";

function state(c: Case, asOf: string | null | undefined): Safe {
  if (c.gone) return html`<span class="state ok">Not on the list any more</span>`;
  if (broken(c, asOf)) return html`<span class="state bad">Promised for ${dayWords(c.outcomeOn!)}, not paid</span>`;
  if (c.outcome === "promised") return html`<span class="state wait">Promised for ${dayWords(c.outcomeOn!)}${c.outcomeOn! < indiaDay() ? ": add a newer list to see" : ""}</span>`;
  if (stillThere(c)) return html`<span class="state wait">${OUTCOMES[c.outcome!]}, and still on the list</span>`;
  if (c.outcome) return html`<span class="state">${OUTCOMES[c.outcome]}</span>`;
  return c.who?.active ? html`<span class="state">With ${words(c.who.name)}</span>` : html`<span class="state new">Nobody has it</span>`;
}
const row = (me: Me, c: Case, asOf: string | null | undefined): Safe => html`<li><div class="grow"><a class="name" href="/find-money/${c.id}">${words(c.title)}</a>
  <span class="meta">${c.reasons[0] ? html`<strong>May be why:</strong> ${words(c.reasons[0].text)}` : words(c.facts[0]?.text ?? "")}</span>
  <span class="meta">${c.who?.active ? html`<span>With ${words(c.who.name)}${c.due ? `, by ${dayWords(c.due)}` : ""}</span>` : ""}</span></div>
  <span class="side"><b class="num">${rupees(c.gone ? c.peak : c.amount)}</b>${state(c, asOf)}</span></li>`;

/** Broken promises first; then the largest that nobody has. Stock can wait longer than money that is owed or lost. */
export function toDo(cases: readonly Case[], asOf: Week["asOf"]): Case[] {
  const weight = (c: Case) => c.amount * (c.kind === "idle" ? 0.3 : 1);
  const bad = cases.filter((c) => broken(c, asOf[c.kind])).sort((a, b) => b.amount - a.amount);
  const free = cases.filter((c) => isOpen(c) && !c.outcome && !c.who?.active).sort((a, b) => weight(b) - weight(a));
  return [...bad, ...free].slice(0, 3);
}

/** An amount somebody marked as not right is in no figure, of this week or the first. */
export function counted(p: FindPage, w: Week, first: boolean): Record<"overdue" | "idle" | "paidMore", number | null> {
  const off = (kinds: CaseKind[]) => sum(p.cases.filter((c) => c.outcome === "not_money" && kinds.includes(c.kind) && (!first || c.firstWeek === w.week)), (c) => (first ? c.firstAmount : c.amount));
  const less = (n: number | null, kinds: CaseKind[]) => (n === null ? null : Math.max(0, n - off(kinds)));
  return { overdue: less(w.figures.overdue, ["overdue"]), idle: less(w.figures.idle, ["idle"]), paidMore: less(w.figures.paidMore, ["twice", "dearer", "below_cost"]) };
}

function figures(p: FindPage): Safe {
  const now = p.weeks.at(-1)!, start = p.weeks[0]!, a = counted(p, now, false), b = counted(p, start, true);
  const card = (head: string, n: number | null, was: number | null, below: string) => {
    const change = n !== null && was !== null && start.week !== now.week ? n - was : null;
    return html`<li class="panel"><h3>${head}</h3><p class="big num">${n === null ? "No list yet" : short(n)}</p>
      <p class="quiet-line">${n === null ? below : change === null ? html`First week. ${below}` : html`First week ${short(was!)}: <strong>${change === 0 ? "the same" : `${short(Math.abs(change))} ${change < 0 ? "less" : "more"}`}</strong>`}</p></li>`;
  };
  return html`<ul class="figures">${card("Late from customers", a.overdue, b.overdue, now.figures.owed === null ? "Add your outstanding list." : `Of ${short(now.figures.owed)} they owe in all.`)}
    ${card("Lying in stock that does not move", a.idle, b.idle, a.idle === null ? "Add your stock list with ages." : "Its value in your list, not a loss.")}
    ${card("Paid too much, or sold too low", a.paidMore, b.paidMore, a.paidMore === null ? "Add your purchase register." : "Bills entered twice, dearer prices, sales below cost.")}</ul>
    <p class="quiet-line">These are three different things, so they are not added together. Software adds them up from your lists; no AI is used and nothing is guessed.</p>`;
}

/** What the lists show and what people say, side by side, and never more than that. */
function cameOfIt(p: FindPage): Safe {
  const late = p.cases.filter((c) => c.kind === "overdue" && c.outcome !== "not_money" && c.peak > c.amount), down = (c: Case) => c.peak - c.amount;
  if (!late.length) return html``;
  const said = (o: Outcome | null) => sum(late.filter((c) => (o === null ? c.outcome !== "paid" && c.outcome !== "credit_note" && c.outcome !== "written_off" : c.outcome === o)), down);
  return html`<h2>What came of it</h2><p>Since the first week, <strong>${rupees(sum(late, down))}</strong> of late money is not on your list any more.</p>
    ${table(["Your people say", "Amount"], ([["It was paid", said("paid")], ["Settled with a credit note", said("credit_note")], ["Given up", said("written_off")], ["Nobody has said yet", said(null)]] as const).filter(([, n]) => n > 0).map(([l, n]) => [l, rupees(n)]))}
    <p class="quiet-line">This is what your lists show. It does not say that it was because of us.</p>`;
}

function lists(me: Me, w: Week | null, skipped: ReadonlyArray<{ id: string; name: string }>): Safe {
  const have = new Set(w?.sources.filter((s) => s.used).map((s) => s.role));
  const missing = LISTS.filter((l) => !have.has(l.role));
  const flip = (id: string, skip: boolean) => post(me, "/find-money/lists", html`<input type="hidden" name="file" value="${id}"><input type="hidden" name="skip" value="${skip ? "yes" : "no"}"><button class="quiet">${skip ? "Do not count this" : "Count it again"}</button>`);
  const known = w?.sources.filter((s) => s.role) ?? [];
  const age = (day: string) => Math.round((Date.parse(indiaDay()) - Date.parse(day)) / 86_400_000);
  return html`<h2 id="lists">Your lists</h2>
    ${known.length ? table(["Taken as", "File", "Of", "Rows", "", ""], known.map((s) => [ROLE[s.role!], html`<a href="/files/${s.id}">${words(s.name)}</a>`, dayWords(s.day),
        s.rows, !s.used ? "An older one: not used" : html`${s.problems ? html`<a class="warn" href="/files/${s.id}#check">Look at this first</a> ` : ""}${age(s.day) > 7 && (s.role === "outstanding" || s.role === "stock") ? `${age(s.day)} days old: add a new one` : ""}`, flip(s.id, true)])) : ""}
    ${missing.length ? html`<h3>${known.length ? "Still missing" : "Add these, as Excel or CSV"}</h3><ul class="list rows">${missing.map((l) => html`<li>${icon("plus")}<div class="grow"><span class="name">${l.name}</span><span class="meta">Shows ${l.gives}. Needs: ${l.needs}.</span><span class="meta">${l.where} (menus differ between versions).</span></div></li>`)}</ul>` : ""}
    <p class="quiet-line">${WHY_LISTS}</p>
    ${skipped.length ? html`<details class="more"><summary>Not counted, because an admin said so</summary><ul class="list rows">${skipped.map((s) => html`<li><span class="grow">${words(s.name)}</span>${flip(s.id, false)}</li>`)}</ul></details>` : ""}`;
}

const SHOWN = 10;
export function findPage(me: Me, p: FindPage, upload: Safe, skipped: ReadonlyArray<{ id: string; name: string }>, notice?: Safe): Safe {
  if (!me.isAdmin) {
    const mine = p.cases.filter((c) => !c.gone);
    return html`${notice ?? ""}<p>Cases a company admin gave you. Look into each, then say what came of it.</p>
      ${mine.length ? html`<ul class="list rows">${mine.map((c) => row(me, c, null))}</ul>` : html`<p class="empty">No case is waiting for you.</p>`}`;
  }
  const w = p.weeks.at(-1) ?? null;
  const nothing = !w || !w.sources.some((s) => s.used && LISTS.some((l) => l.role === s.role));
  if (nothing) {
    return html`${notice ?? ""}<p>Give us lists you already have. You see where your company's money is stuck or lost, in rupees, and who should do what about it. Then the same page every week.</p>
      ${upload}${lists(me, w, skipped)}`;
  }
  const first3 = toDo(p.cases, w.asOf);
  const group = (kind: CaseKind) => {
    const list = p.cases.filter((c) => c.kind === kind && !c.gone);
    if (!list.length) return "";
    const rows = (l: Case[]) => html`<ul class="list rows">${l.map((c) => row(me, c, w.asOf[kind]))}</ul>`;
    return html`<section id="${kind}"><h2>${KINDS[kind].head}</h2><p class="quiet-line">${KINDS[kind].what} From the list of ${dayWords(w.asOf[kind] ?? w.week)}.</p>${rows(list.slice(0, SHOWN))}
      ${list.length > SHOWN ? html`<details class="more"><summary>${list.length - SHOWN} more</summary>${rows(list.slice(SHOWN))}</details>` : ""}</section>`;
  };
  return html`${notice ?? ""}${figures(p)}
    ${first3.length ? html`<section class="panel"><h2>Do these first</h2><ol class="list rows first3">${first3.map((c) => html`<li><div class="grow"><a class="name" href="/find-money/${c.id}">${words(c.title)}</a><span class="meta">${broken(c, w.asOf[c.kind]) ? `The promise of ${dayWords(c.outcomeOn!)} was not kept. Call again.` : c.next}</span></div><b class="num">${rupees(c.amount)}</b></li>`)}</ol></section>` : ""}
    ${ORDER.map(group)}${cameOfIt(p)}
    <h2>Next week</h2><p>Add the new outstanding and stock lists here. The newest one counts, and every case goes on where it was.</p>${upload}${lists(me, w, skipped)}
    <p class="quiet-line">Made ${when(w.madeAt)}. Only company admins see this page. Somebody you give a case to sees that case.</p>`;
}

const evidence = (list: readonly Fact[]) => html`<ul class="list rows">${list.map((f) => html`<li><div class="grow">${words(f.text)}<span class="meta"><span>${words(f.file)}</span><span>${f.rows.length === 1 ? "row" : "rows"} ${f.rows.slice(0, 12).join(", ")}${f.rows.length > 12 ? ` and ${f.rows.length - 12} more` : ""}</span></span></div></li>`)}</ul>`;
function said(l: LogLine): Safe {
  const a = l.after;
  const parts = [
    ...("who" in a ? [a.name ? html`gave it to ${words(a.name)}${a.due ? `, by ${dayWords(a.due)}` : ""}` : html`took it back`] : []),
    ...("outcome" in a ? [a.outcome ? html`${OUTCOMES[a.outcome]}${a.outcome_on ? ` by ${dayWords(a.outcome_on)}` : ""}` : html`nothing said`] : []),
    ...(a.note ? [html`"${words(a.note)}"`] : [])];
  return html`${l.undoes ? "Undid it: " : ""}${parts.map((x, i) => html`${i ? ". " : ""}${x}`)}`;
}

export function casePage(me: Me, o: OneCase, notice?: Safe): Safe {
  const c = o.case, at = `/find-money/${c.id}`, today = indiaDay();
  const names = new Map(me.departments.map((d) => [d.slug, d.name]));
  return html`${notice ?? ""}<p class="row">${state(c, o.asOf)}${c.departments.filter((d) => names.has(d)).map((d) => tag(d, names.get(d)!))}</p>
    <p class="big num">${rupees(c.gone ? c.peak : c.amount)}</p><p class="quiet-line">${KINDS[c.kind].head}. ${KINDS[c.kind].what}</p>
    ${broken(c, o.asOf) ? html`<p class="warn">They promised to pay by ${dayWords(c.outcomeOn!)}. The list of ${dayWords(o.asOf!)} still has it.</p>` : ""}
    <h2>What was counted</h2>${evidence(c.facts)}
    ${c.reasons.length ? html`<h2>What your other lists say</h2>${evidence(c.reasons)}<p class="quiet-line">It may be the reason, or only happen beside it. Ask before you decide.</p>` : ""}
    ${c.gone ? "" : html`<h2>Next step</h2><p>${c.next}</p>`}
    ${me.isAdmin ? html`<h2>Who looks after it</h2>${post(me, `${at}/give`, html`<label>Person <select name="user"><option value="">Nobody</option>${o.people.map((u) => html`<option value="${u.id}" ${c.who?.id === u.id ? html`selected` : ""}>${u.name}</option>`)}</select></label>
      <label>By (you may leave this empty) <input type="date" name="due" min="${today}" value="${c.due && c.due >= today ? c.due : ""}"></label><button>Give it</button>
      <p class="quiet-line">They see this one case, with what the lists of other departments say about it. They do not see the rest of this page.</p>`)}` : ""}
    <h2>What came of it</h2>${post(me, `${at}/say`, html`<label>Say <select name="outcome" required><option value="">Choose</option>${outcomesFor(c.kind, me.isAdmin).map((x) => html`<option value="${x}" ${c.outcome === x ? html`selected` : ""}>${OUTCOMES[x]}</option>`)}</select></label>
      ${c.kind === "overdue" || c.kind === "twice" ? html`<label>If they promised, by which day <input type="date" name="on" min="${today}"></label>` : ""}
      <label>Note (you may leave this empty) <input type="text" name="note" maxlength="500"></label><button class="go">Save</button>`)}
    <h2>Week by week</h2>${table(["Week of", "Amount"], c.seen.map((s) => [dayWords(s.week), s.amount ? rupees(s.amount) : "Not on the list"]))}
    ${o.log.length ? html`<h2>History</h2>${table(["When", "Who", "What", ""], o.log.map((l) => [when(l.at), words(l.by), html`${said(l)}${l.undoneBy ? " (undone)" : ""}`, l.undo ? post(me, `/find-money/said/${l.id}/undo`, html`<button class="quiet">Undo</button>`) : ""]))}` : ""}
    <p><a href="/find-money">Back to Find my money</a></p>`;
}

export type FindHome = { figures: Week["figures"] | null; mine: number; broken: number };
/** On the desk: an admin's three figures, or the way to them; for others only that a case waits. */
export function findBox(me: Me, h: FindHome): Safe | "" {
  const mine = h.mine ? html`<p><a href="/find-money">${h.mine} case${h.mine === 1 ? "" : "s"} of Find my money ${h.mine === 1 ? "is" : "are"} with you</a></p>` : "";
  if (!me.isAdmin) return mine ? html`<section class="panel findbox">${mine}</section>` : "";
  const f = h.figures, has = f && (f.overdue !== null || f.idle !== null || f.paidMore !== null);
  return html`<section class="panel findbox"><h2>Find my money</h2>${has
    ? html`<p>${([["Late from customers", f.overdue], ["Lying in old stock", f.idle], ["Paid too much, or sold too low", f.paidMore]] as const).filter(([, n]) => n !== null).map(([l, n]) => html`<span class="pair">${l} <b class="num">${short(n!)}</b></span> `)}</p>
      ${h.broken ? html`<p class="warn">${h.broken} promise${h.broken === 1 ? " was" : "s were"} not kept.</p>` : ""}`
    : html`<p>See where your company's money is stuck or lost, from lists you already have.</p>`}${mine}<p class="links"><a class="btn go" href="/find-money">${has ? "Open this week's page" : "Start"}</a></p></section>`;
}
