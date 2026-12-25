import type { Pool } from "pg";
import { html, untrusted, type Safe, postForm } from "../console/html.ts";
import { table } from "../workspace/ui.ts";
import type { DomainPages, DomainRoute, PageContext } from "../console/pages.ts";
import { isStoppedError } from "../core/stop.ts";
import { rupees, toPaise } from "../feedback/console.ts";
import { approve, draftQuote, editQuote, makeAgent, overview, sendQuote, setPrices, undoPrices, unwaive, waive, type OwnerRequest, type Overview, type PriceList, type Quote, type Size } from "./owner.ts";
import { ACTIONS, HOW_OFTEN, OUTSIDE, TYPES, type AgentType, type HowOften } from "./spec.ts";
import { UUID_PATTERN } from "../console/body.ts";

/**
 * The owner's Agent Maker pages in the operator console (ADR-0052). There is no
 * button that marks anything paid: payments come from the sync alone. Giving one
 * free is "waive", with a reason, and is logged.
 */
const WHY: Record<string, [number, string]> = {
  WF151: [404, "Not found."],
  WF190: [409, "That company's agents are stopped. Building and practising wait until they are started again."],
  WF153: [400, "Check the form: amounts are rupees such as 1500 or 1500.50; every text is needed; a waiver needs a reason of 10 to 500 characters; extra work is one per line as name = amount."],
  WF157: [409, "Cannot undo: it has changed since, or was already delivered. Nothing was changed."],
  WF158: [409, "Nothing would change."],
  WF210: [409, "Not possible as the request stands. A paid quote stays, and a cancelled request is closed."],
  WF212: [409, "That quote is not open for this. Reload the page."],
  WF213: [409, "Not paid. Nothing was built or approved. Only a payment from the sync, or a waiver, opens this."],
  WF214: [409, "Refused: the definition went beyond the rights the company confirmed."],
  WF215: [409, "Refused: the definition is outside the fixed limits."],
  WF216: [409, "The checks have not passed."],
  WF217: [409, "Set the price list first."],
  WF218: [409, "Not possible for this agent now."],
};
const SIZES: Size[] = ["simple", "connected", "complex"];
const field = (f: Map<string, string[]>, k: string) => (f.get(k)?.[0] ?? "").trim();
/** A department's name as people read it; the request holds only its short code. */
const NAMES: Record<string, string> = { hr: "HR", it: "IT", legal: "Legal/Compliance" };
export const departmentName = (slug: string) => NAMES[slug] ?? slug.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const bad = () => Object.assign(new Error("not well formed"), { code: "WF153" });
const paise = (s: string) => {
  const p = toPaise(s);
  if (Number.isNaN(p)) throw bad();
  return p;
};
/** One per line: name = amount in rupees. */
const extras = (s: string) => s.split(/\r?\n/).filter((l) => l.trim()).map((l) => {
  const at = l.lastIndexOf("=");
  if (at < 1) throw bad();
  return { name: l.slice(0, at).trim(), paise: paise(l.slice(at + 1)) };
});
const plain = (n: number | undefined) => (n === undefined ? "" : rupees(n).slice(1));
const extraLines = (x: Array<{ name: string; paise: number }>) => x.map((e) => `${e.name} = ${plain(e.paise)}`).join("\n");
const form = (c: PageContext, action: string, inner: Safe) => postForm(c.csrf, `/maker/${action}`, inner);

async function listPage(pool: Pool, c: PageContext, notice?: Safe, status = 200): Promise<void> {
  const o = await overview(pool);
  const p = o.priceList?.data;
  c.page("Agent Maker", html`${notice ?? ""}<p>Companies ask for an agent; it is quoted, paid and only then made. No payment provider is connected.</p>
    <h2>Requests</h2>${table(["Date", "Company", "Agent", "Where it stands"], o.requests.map((r) => [r.date, r.company, html`<a href="/maker/r/${r.id}">${r.name}</a>`, r.stage]))}
    <h2>Monthly fees of agents switched on</h2>${table(["Company", "Agents", "A month"], o.fees.map((f) => [f.company, f.agents, rupees(f.monthlyPaise)]))}
    <h2>Price list</h2>${o.priceList ? html`<p>Set by ${o.priceList.by}. Standard quotes (simple and connected) ${o.priceList.autoSend ? "go out by themselves" : "wait for you"}.</p>` : html`<p class="warn">No price list yet: no quote can be made.</p>`}
    ${form(c, "prices", html`${SIZES.map((s) => html`<fieldset><legend>${s}</legend>
        <label>Setup fee, ₹ <input type="text" name="setup_${s}" required value="${plain(p?.setup[s])}"></label>
        <label>Monthly fee, ₹ <input type="text" name="monthly_${s}" required value="${plain(p?.monthly[s])}"></label>
        <label>Delivery time, in words <input type="text" name="delivery_${s}" required maxlength="200" value="${p?.delivery[s] ?? ""}"></label></fieldset>`)}
      <label>What is included <textarea name="included" rows="3" maxlength="2000" required>${p?.included ?? ""}</textarea></label>
      <label>What is not included <textarea name="notIncluded" rows="3" maxlength="2000" required>${p?.notIncluded ?? ""}</textarea></label>
      <label>Extra work items, one per line as name = ₹ <textarea name="extras" rows="3">${p ? extraLines(p.extras) : ""}</textarea></label>
      <label>A quote is valid for (days) <input type="number" name="validDays" min="1" max="90" required value="${p?.validDays ?? 14}"></label>
      <label><input type="checkbox" name="autoSend" value="yes" ${o.priceList?.autoSend ? html`checked` : ""}> Send standard sizes (simple, connected) without asking me</label>
      <button>Save price list</button>`)}
    ${o.priceList ? form(c, `prices/${o.priceList.id}/undo`, html`<button>Undo the last price list change</button>`) : ""}`, status);
}

function quoteBlock(c: PageContext, r: OwnerRequest, q: Quote, o: Overview): Safe {
  const head = html`<h3>Quote ${q.version}: ${q.state}${q.paid ? (q.waived ? ", waived" : ", paid") : ""}</h3>
    <p>${q.size} · due ${rupees(q.duePaise)} · then ${rupees(q.monthlyPaise)} a month · AI cost about $${q.aiUsdMonth ?? 0} a month on their key (estimate) · reference <code>${q.reference}</code>${q.validUntil ? ` · valid until ${q.validUntil}` : ""}</p>`;
  if (q.state === "draft") {
    return html`${head}${form(c, `quotes/${q.id}/edit`, html`<input type="hidden" name="request" value="${r.id}">
        <label>Setup fee, ₹ <input type="text" name="setup" required value="${plain(q.setupPaise)}"></label>
        <label>Monthly fee, ₹ <input type="text" name="monthly" required value="${plain(q.monthlyPaise)}"></label>
        <label>Extra work, one per line as name = ₹ <textarea name="extras" rows="3">${extraLines(q.extras)}</textarea></label>
        ${o.priceList?.data.extras.length ? html`<p>Your items: ${o.priceList.data.extras.map((e) => `${e.name} = ${plain(e.paise)}`).join("; ")}</p>` : ""}
        <label>Included <textarea name="included" rows="3" required>${q.included}</textarea></label>
        <label>Not included <textarea name="notIncluded" rows="3" required>${q.notIncluded}</textarea></label>
        <label>Delivery <input type="text" name="delivery" required value="${q.delivery}"></label>
        <label>Valid for (days) <input type="number" name="validDays" min="1" max="90" required value="${q.validDays}"></label><button>Save quote</button>`)}
      ${form(c, `quotes/${q.id}/send`, html`<input type="hidden" name="request" value="${r.id}"><button>Send this quote to the company</button>`)}`;
  }
  return html`${head}${q.state === "accepted" && !q.paid
    ? form(c, `quotes/${q.id}/waive`, html`<input type="hidden" name="request" value="${r.id}"><label>Give it free. Reason <input type="text" name="reason" required minlength="10" maxlength="500"></label><button>Waive the setup fee</button>`) : ""}
    ${q.state === "accepted" && q.waived && !r.agent?.switchedOn ? form(c, `quotes/${q.id}/unwaive`, html`<input type="hidden" name="request" value="${r.id}"><button>Withdraw the waiver</button>`) : ""}`;
}

async function requestPage(pool: Pool, c: PageContext, id: string, notice?: Safe, status = 200): Promise<void> {
  const o = await overview(pool);
  const r = o.requests.find((x) => x.id === id);
  if (!r) return c.page("No such request", html`<p class="warn">No such request.</p>`, 404);
  const s = r.spec;
  const paid = r.quotes.some((q) => q.paid);
  const may = [...r.rights.readFiles.map((d) => `read the files of ${departmentName(d)}`), ...Object.entries(ACTIONS).filter(([k]) => r.rights[k as keyof typeof ACTIONS]).map(([, v]) => v)];
  c.page(`${r.name} (${r.company})`, html`${notice ?? ""}<p><a href="/maker">All requests</a> · ${r.stage}</p>
    ${table(["Question", "Their answer"], [
      ["Purpose", untrusted(s.purpose)], ["Kind of work", TYPES[s.type as AgentType]], ["Starts when", untrusted(s.trigger)], ["Steps", untrusted(s.steps)],
      ["Never", untrusted(s.never)], ["Judged by", untrusted(s.judged)], ["How often", HOW_OFTEN[s.howOften as HowOften] ?? "not said"], ["Departments", r.departments.map(departmentName).join(", ")], ["May", may.join("; ") || "nothing beyond what is typed to it"],
      ["Separate work asked for", r.outside.map((x) => OUTSIDE[x as keyof typeof OUTSIDE]).join(", ") || "none"], ["Note about it", untrusted(s.outsideNote)],
    ])}
    <h2>Examples</h2>${table(["Comes in", "Wanted"], (s.examples ?? []).map((e) => [untrusted(e.input), untrusted(e.wanted)]))}
    <h2>Quotes</h2>${r.quotes.map((q) => quoteBlock(c, r, q, o))}
    ${!r.agent && !paid ? form(c, `r/${r.id}/quote`, html`<button>${r.quotes.length ? "Make a new version of the quote" : "Draft the quote"}</button>`) : ""}
    <h2>Making it</h2>${paid && r.agent?.state !== "removed" ? form(c, `r/${r.id}/build`, html`<button>${r.agent ? "Make a new version" : "Make the agent"} and run the checks</button>`) : html`<p class="empty">${r.agent?.state === "removed" ? "It was removed." : "Nothing is made until it is paid."}</p>`}
    ${(r.agent?.versions ?? []).map((v) => html`<h3>Version ${v.version}: ${v.approved ? "approved" : v.passed ? "checks passed" : "checks not passed"}</h3>
      <p>Written from a ${v.writtenBy}. Model tier: ${v.definition.tier}. May: ${v.definition.permissions.join(", ") || "nothing"}. Proposes: ${v.definition.proposes.join(", ")}. Cost cap per run: $${v.definition.limits.maxCostUsd}.</p>
      <pre>${v.definition.instructions}</pre>
      ${table(["Check", "Result"], (v.checks?.results ?? []).map((x) => [x.name, x.ok ? "passed" : `FAILED: ${x.detail}`]))}
      <p>${v.checks?.note ?? ""}</p>
      ${table(["Comes in", "Wanted", "Practice gave"], (v.checks?.examples ?? []).map((e) => [untrusted(e.input), untrusted(e.wanted), e.got.map((g) => `${g.kind}: ${g.text}`).join(" ")]))}
      ${v.passed && !v.approved && paid ? form(c, `agents/${r.agent!.id}/approve`, html`<input type="hidden" name="request" value="${r.id}"><input type="hidden" name="version" value="${v.version}"><button>I reviewed it: approve version ${v.version}</button>`) : ""}`)}`, status);
}

export function makerPages(pool: Pool): DomainPages {
  const UUID = `(${UUID_PATTERN})`;
  /** One change; a refusal from the database is shown on the page it came from. */
  const post = (path: string, action: string, back: (c: PageContext, f: Map<string, string[]>) => string | null, work: (c: PageContext, f: Map<string, string[]>) => Promise<unknown>): DomainRoute => ({
    method: "POST",
    path: new RegExp(`^\\/maker\\/${path}$`),
    handler: async (c) => {
      const f = await c.form();
      if (!f) return;
      const found = back(c, f);
      const id = found && new RegExp(`^${UUID}$`).test(found) ? found : null;
      try {
        await work(c, f);
      } catch (err) {
        const why = isStoppedError(err) ? WHY.WF190 : WHY[(err as { code?: string }).code ?? ""];
        if (!why) throw err;
        const note = html`<p class="warn">${why[1]}</p>`;
        return id ? requestPage(pool, c, id, note, why[0]) : listPage(pool, c, note, why[0]);
      }
      // Ids only: no reasons or company text in the audit log.
      await c.audit(action, c.params[0] ?? "-", {});
      c.redirect(id ? `/maker/r/${id}` : "/maker");
    },
  });
  const here = (c: PageContext) => c.params[0]!;
  const from = (_: PageContext, f: Map<string, string[]>) => field(f, "request");
  return {
    domain: "maker",
    nav: [["/maker", "Agent requests"]],
    // The stages where the next step is the owner's: a quote, building or approving.
    needsMe: async () => [{ label: "Agent requests to quote, build or approve", count: (await overview(pool)).requests.filter((r) => ["waiting for a quote", "being made", "being checked"].includes(r.stage)).length, href: "/maker" }],
    routes: [
      { method: "GET", path: /^\/maker$/, handler: (c) => listPage(pool, c) },
      { method: "GET", path: new RegExp(`^\\/maker\\/r\\/${UUID}$`), handler: (c) => requestPage(pool, c, c.params[0]!) },
      post("prices", "maker_prices", () => null, (c, f) => {
        const by = <T>(k: string, get: (v: string) => T) => Object.fromEntries(SIZES.map((s) => [s, get(field(f, `${k}_${s}`))])) as Record<Size, T>;
        const data: PriceList = { setup: by("setup", paise), monthly: by("monthly", paise), delivery: by("delivery", (v) => v), included: field(f, "included"),
          notIncluded: field(f, "notIncluded"), validDays: Number(field(f, "validDays")), extras: extras(field(f, "extras")) };
        return setPrices(pool, c.operator, data, field(f, "autoSend") === "yes");
      }),
      post("prices/(\\d{1,15})/undo", "maker_prices_undo", () => null, (c) => undoPrices(pool, c.operator, Number(c.params[0]))),
      post(`r/${UUID}/quote`, "maker_quote_draft", here, (c) => draftQuote(pool, c.operator, c.params[0]!)),
      post(`r/${UUID}/build`, "maker_build", here, (c) => makeAgent(pool, c.operator, c.params[0]!)),
      post(`quotes/${UUID}/edit`, "maker_quote_edit", from, (c, f) => editQuote(pool, c.operator, c.params[0]!, {
        setupPaise: paise(field(f, "setup")), monthlyPaise: paise(field(f, "monthly")), extras: extras(field(f, "extras")), included: field(f, "included"),
        notIncluded: field(f, "notIncluded"), delivery: field(f, "delivery"), validDays: /^\d{1,2}$/.test(field(f, "validDays")) ? Number(field(f, "validDays")) : 0 })),
      post(`quotes/${UUID}/send`, "maker_quote_send", from, (c) => sendQuote(pool, c.operator, c.params[0]!)),
      post(`quotes/${UUID}/waive`, "maker_waive", from, (c, f) => waive(pool, c.operator, c.params[0]!, field(f, "reason"))),
      post(`quotes/${UUID}/unwaive`, "maker_unwaive", from, (c) => unwaive(pool, c.operator, c.params[0]!)),
      post(`agents/${UUID}/approve`, "maker_approve", from, (c, f) => approve(pool, c.operator, c.params[0]!, /^\d{1,6}$/.test(field(f, "version")) ? Number(field(f, "version")) : 0)),
    ],
  };
}
