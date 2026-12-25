import type { Pool } from "pg";
import { csrfField, html, untrusted, type Safe, when } from "../console/html.ts";
import { table } from "../workspace/ui.ts";
import type { DomainPages, DomainRoute, PageContext } from "../console/pages.ts";
import { overview } from "../maker/owner.ts";
import { helpBox, sweepHelp } from "../help/owner.ts";
import { feed } from "./feed.ts";
import { checkFeedback, dashboard, decide, makeReview, ownerWorth, setPlan, undoDecision, undoPlan, type Dashboard, type Improvement, type SharingCompany } from "./owner.ts";
import { KINDS, TOPICS, type Kind, type Topic } from "./topics.ts";
import { combinedSentence, count, inr, monthsOfUse, monthsText, NOTE, offer, timeText, today, totals, worthCsv, worthFeed, type Sums } from "./worth.ts";

/**
 * The owner's pages in the operator console (ADR-0049), registered as ADR-0033
 * describes: the final review and its decisions, plans and payments, and the
 * JSON feed for the owner's dashboard. Also "Proof": what companies share of
 * what it was worth (ADR-0071). Plain pages; the design comes later.
 */
const WHY: Record<string, [number, string]> = {
  WF151: [404, "Not found."],
  WF153: [400, "Check the form: a decision needs a reason of 1 to 500 characters; amounts are rupees such as 1500 or 1500.50; a reference is 3 to 64 letters, digits, _ or -."],
  WF154: [409, "Another company already has that reference."],
  WF157: [409, "Cannot undo: it has changed since. Nothing was changed."],
  WF158: [409, "Nothing would change."],
  WF202: [409, "There is nothing new to review."],
  WF203: [409, "A newer review or decision replaced this one. Reload the page. Nothing was changed."],
};

const topic = (t: string) => TOPICS[t as Topic] ?? t;
const kind = (k: string) => KINDS[k as Kind] ?? k;
export const rupees = (paise: number) => `₹${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, "0")}`;
/** Rupees as typed, to paise, without floating point. NaN if it is not an amount. */
export const toPaise = (s: string): number => {
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : Number.NaN;
};
const field = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";
const amount = (f: Map<string, string[]>, k: string) => {
  const paise = toPaise(field(f, k));
  if (Number.isNaN(paise)) throw Object.assign(new Error("not an amount"), { code: "WF153" });
  return paise;
};

function improvement(c: PageContext, d: Dashboard, m: Improvement, rank: number): Safe {
  const n = m.counts;
  return html`<h3>${rank}. ${topic(m.topic)}: ${kind(m.kind)}</h3>
    <p>${n.companies} company(ies) · ${n.items} item(s), ${n.repeats} repeat(s) · average rating ${n.averageRating}, worst ${n.worstRating}${n.withdrawnSince ? ` · ${n.withdrawnSince} withdrawn since the review` : ""}</p>
    ${table(["Company", "Example"], m.quotes.map((q) => [d.companies.find((x) => x.id === q.company)?.name ?? q.company, untrusted(q.text)]))}
    <p><strong>Trainer:</strong> ${m.proposal?.summary ?? "-"} <br>How to know it worked: ${m.proposal?.measure ?? "-"}</p>
    ${m.decision
      ? html`<p class="ok">Decided: ${m.decision.decision.replace("_", " ")} by ${m.decision.by}: ${m.decision.reason}</p>
          <form class="inline" method="post" action="/owner/decisions/${m.decision.id}/undo">${csrfField(c.csrf)}<button>Undo</button></form>`
      : ""}
    <form method="post" action="/owner/improvements/${m.id}/decide">${csrfField(c.csrf)}
      <label>Reason <input type="text" name="reason" required maxlength="500"></label>
      <button name="decision" value="approve">Approve</button> <button name="decision" value="not_now">Not now</button> <button name="decision" value="ask">Ask</button></form>`;
}

async function reviewPage(pool: Pool, c: PageContext, notice?: Safe, status = 200): Promise<void> {
  const d = await dashboard(pool);
  const waiting = d.feedback.filter((f) => !f.check).length;
  c.page("Feedback review", html`${notice ?? ""}
    <p><a href="/owner/payments">Plans and payments</a> · <a href="/owner/dashboard.json">Dashboard data (JSON)</a></p>
    <p>Feedback from companies, masked. Approving records your decision and queues a lesson: no agent is changed by itself.</p>
    <p>${d.feedback.length} item(s), ${waiting} not checked yet. ${d.reviewDue ? "A weekly review is due." : ""}</p>
    <form class="inline" method="post" action="/owner/check">${csrfField(c.csrf)}<button>Check new feedback</button></form>
    <form class="inline" method="post" action="/owner/review">${csrfField(c.csrf)}<button>Make the final review now</button></form>
    <h2>Final review${d.review ? ` of ${d.review.date}` : ""}</h2>
    ${d.review?.improvements.length ? d.review.improvements.map((m, i) => improvement(c, d, m, i + 1)) : html`<p class="empty">No review yet.</p>`}
    <h2>Unclear (asked a follow-up question)</h2>
    ${table(["Date", "Company", "Why", "Text"], d.feedback.filter((f) => f.check?.result === "unclear").map((f) => [f.date, f.company, f.check!.reason, untrusted(f.text)]))}
    <h2>Decision log</h2>
    ${table(["When", "About", "Decision", "Reason", "By"], d.decisions.map((x) => [when(x.at), `${topic(x.topic)}: ${kind(x.kind)}`, x.decision?.replace("_", " ") ?? `undid decision ${x.undoes}`, x.reason ?? "", x.by]))}
    <h2>Lessons queued for training</h2>
    ${table(["Agent", "Teach", "State"], d.lessons.map((l) => [topic(l.agent), l.teach, l.status]))}`, status);
}

async function paymentsPage(pool: Pool, c: PageContext, notice?: Safe, status = 200): Promise<void> {
  const d = await dashboard(pool);
  const all = feed(d, c.csrf, await overview(pool)).payments;
  c.page("Plans and payments", html`${notice ?? ""}<p><a href="/owner">Back to the review</a></p>
    <p>No payment provider is connected: nothing here can charge, refund or send money.</p>
    ${table(["Company", "Monthly", "Received", "Refunded", "Net", "Failed", "Last paid"],
      all.companies.map((x) => [x.company, x.plan ? rupees(x.plan.monthlyPaise) : "no plan", rupees(x.receivedPaise), rupees(x.refundedPaise), rupees(x.netPaise), x.failed, x.lastPaid ?? "-"]))}
    <h2>Unmatched payments</h2><p>Their reference is no company's. Set a company's reference to match.</p>
    ${table(["Payment", "Date", "Amount", "Status", "Reference"], all.unmatched.map((u) => [u.id, u.date, rupees(u.amountPaise), u.status, u.reference ?? "none"]))}
    <h2>Plans</h2>
    ${d.companies.map((x) => {
      const p = d.plans.find((y) => y.company === x.id);
      const money = (n: number | undefined) => (n === undefined ? "" : rupees(n).slice(1));
      return html`<h3>${x.name} (${x.id})</h3><form method="post" action="/owner/plans/${x.id}">${csrfField(c.csrf)}
        <label>Base a month, ₹ <input type="text" name="base" required value="${money(p?.basePaise)}"></label>
        <label>Per department a month, ₹ <input type="text" name="perDepartment" required value="${money(p?.perDepartmentPaise)}"></label>
        <label>Department teams paid for <input type="number" name="departments" min="0" max="100" required value="${p?.departments ?? ""}"></label>
        <label>Payment reference <input type="text" name="reference" required maxlength="64" value="${p?.reference ?? ""}"></label><button>Save plan</button></form>`;
    })}
    <h2>Plan changes</h2>
    ${table(["No.", "Company", "When", "By", "Undo"], d.planChanges.map((x) => [x.id, x.company, when(x.at), x.by,
      x.undoneBy ? `Undone by change ${x.undoneBy}` : html`<form class="inline" method="post" action="/owner/plan-changes/${x.id}/undo">${csrfField(c.csrf)}<button>Undo</button></form>`]))}`, status);
}

const copyBox = (text: string) => html`<textarea readonly rows="3" cols="90" aria-label="Sentence to copy">${text}</textarea><p class="empty">${NOTE}</p>`;
const figures = (s: Sums) => [s.answers, s.said, timeText(s.minutes), inr(s.savedPaise), inr(s.earnedPaise)];
const FIGURES = ["Answers", "Answers somebody said something about", "Time saved", "Money saved", "Money brought in"];

function proof(x: SharingCompany, on: string): Safe {
  const o = offer(x, on);
  return html`<h2>${untrusted(x.name)}</h2>
    <p>${x.since ? `Using it since ${x.since}: ${monthsText(monthsOfUse(x.since, on))}.` : "No finished work yet."}</p>
    ${table(["Month", ...FIGURES], x.months.map((m) => [m.month, ...figures(m)]))}
    ${o.usable ? copyBox(o.text) : html`<p class="empty">${o.text}</p>`}
    <p>${x.mayName ? "You may name this company." : html`<strong class="warn">Do not name them.</strong>`}</p>
    ${x.quote ? html`<p>Their own words, not yours:</p><blockquote>${untrusted(x.quote)}</blockquote>${x.mayName ? "" : html`<p class="empty">Check that these words do not say who they are before you use them.</p>`}` : ""}`;
}

/** Reading only, so nothing is audited. */
async function proofPage(pool: Pool, c: PageContext): Promise<void> {
  const w = await ownerWorth(pool), on = today(), several = combinedSentence(w);
  const others = html`<p>${count(w.notShared, "company does", "companies do")} not share.</p>`;
  if (!w.companies.length) return c.page("Proof", html`<p class="empty">No company shares its numbers yet. They decide that themselves, on their page What it was worth.</p>${others}`);
  c.page("Proof", html`<p>What companies say it was worth to them. Only those that share are here.</p>
    <h2>All companies that share</h2>
    ${table(["Companies", ...FIGURES], [[w.companies.length, ...figures(totals(w))]])}
    ${others}
    ${several ? html`<h3>For several companies together</h3>${copyBox(several)}` : ""}
    <p><a href="/owner/worth.csv">Take the list with you</a></p>
    ${w.companies.map((x) => proof(x, on))}`);
}

export function ownerPages(pool: Pool): DomainPages {
  /** One change; a refusal from the database is shown on `back`, not as an error. */
  const post = (path: string, back: typeof reviewPage, to: string, action: string, work: (c: PageContext, f: Map<string, string[]>) => Promise<unknown>): DomainRoute => ({
    method: "POST",
    path: new RegExp(`^\\/owner\\/${path}$`),
    handler: async (c) => {
      const f = await c.form();
      if (!f) return;
      try {
        await work(c, f);
      } catch (err) {
        const why = WHY[(err as { code?: string }).code ?? ""];
        if (!why) throw err;
        return back(pool, c, html`<p class="warn">${why[1]}</p>`, why[0]);
      }
      // Ids only: no reasons or feedback text in the audit log.
      await c.audit(action, c.params[0] ?? "-", {});
      c.redirect(to);
    },
  });
  return {
    domain: "owner",
    nav: [["/owner", "Feedback"], ["/owner/worth", "Proof"]],
    needsMe: async () => [{ label: "New feedback", count: (await dashboard(pool)).feedback.filter((x) => !x.check).length, href: "/owner" }],
    routes: [
      { method: "GET", path: /^\/owner$/, handler: (c) => reviewPage(pool, c) },
      { method: "GET", path: /^\/owner\/payments$/, handler: (c) => paymentsPage(pool, c) },
      { method: "GET", path: /^\/owner\/dashboard\.json$/, handler: async (c) => { await sweepHelp(pool, c.operator); c.json(feed(await dashboard(pool), c.csrf, await overview(pool), await helpBox(pool), worthFeed(await ownerWorth(pool), today()))); } },
      { method: "GET", path: /^\/owner\/worth$/, handler: (c) => proofPage(pool, c) },
      { method: "GET", path: /^\/owner\/worth\.csv$/, handler: async (c) => c.download!(`what-it-was-worth-${today()}.csv`, worthCsv(await ownerWorth(pool), today())) },
      post("check", reviewPage, "/owner", "feedback_check", (c) => checkFeedback(pool, c.operator)),
      post("review", reviewPage, "/owner", "feedback_review", (c) => makeReview(pool, c.operator)),
      post("improvements/(\\d{1,15})/decide", reviewPage, "/owner", "feedback_decide", (c, f) => decide(pool, c.operator, Number(c.params[0]), field(f, "decision"), field(f, "reason"))),
      post("decisions/(\\d{1,15})/undo", reviewPage, "/owner", "feedback_decision_undo", (c) => undoDecision(pool, c.operator, Number(c.params[0]))),
      post("plans/([a-z][a-z0-9-]{1,40})", paymentsPage, "/owner/payments", "plan_set", (c, f) =>
        setPlan(pool, c.operator, c.params[0]!, amount(f, "base"), amount(f, "perDepartment"), /^\d{1,3}$/.test(field(f, "departments")) ? Number(field(f, "departments")) : -1, field(f, "reference"))),
      post("plan-changes/(\\d{1,15})/undo", paymentsPage, "/owner/payments", "plan_undo", (c) => undoPlan(pool, c.operator, Number(c.params[0]))),
    ],
  };
}
