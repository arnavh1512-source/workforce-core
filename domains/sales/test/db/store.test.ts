import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, asRoleCommit, freshDb, pgCode as rawCode, type TestDb } from "../../../../test/db/helpers.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import { contactKey, dedupeKey, leadContact } from "../../src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET } from "../../src/fakes.ts";

/** The SQL state, whether the error came straight from pg or through the queue's refusal wrapper. */
async function pgCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    const e = err as { sqlState?: string; code?: string };
    return e.sqlState ?? e.code ?? "no-code";
  }
  return "no-error";
}
void rawCode;

/** Sales batch 1 (ADR-0034): the store, its constraints, and client isolation. */
let db: TestDb;
let a: TaskServices, b: TaskServices;
beforeAll(async () => {
  db = await freshDb();
  const q = queueFor(db);
  for (const p of ["sales-a", "sales-b"]) await objectiveFor(q, p, chainPlan([{ key: "t1" }]));
  a = (await claimServices(q, "sales-a", "w-a")).services;
  b = (await claimServices(q, "sales-b", "w-b")).services;
});
afterAll(async () => db?.drop());

const call = <T = unknown>(s: TaskServices, fn: string, args: unknown[], opts?: { untrusted?: boolean }) => s.domain!.call<T>(fn, args, opts);
const lead = (name: string, extra: Record<string, unknown> = {}) => {
  const c = leadContact({ phone: "+91 98765 43210", email: `info@${name.toLowerCase().replace(/\W/g, "")}.in`, website: `https://www.${name.toLowerCase().replace(/\W/g, "")}.in/` }, SECRET);
  return { dedupe_key: dedupeKey(name, "Ahmedabad", c.domain), business_name: name, category: "dental_clinic", city: "Ahmedabad", source: "search", ...c, ...extra };
};
const FETCHED = "2026-12-10T10:00:00Z";
const human = <T>(fn: (c: import("pg").PoolClient) => Promise<T>) => asRoleCommit(db.pool, "wf_human", fn);

describe("sales store", () => {
  it("a lead is added once per client; contact details are stored only as hashes and the last 4 digits", async () => {
    const id1 = await call<string>(a, "d_sales_lead_add", [lead("Smile Dental")]);
    const id2 = await call<string>(a, "d_sales_lead_add", [lead("Smile Dental")]);
    expect(id1).toBe(id2);
    const row = (await db.pool.query(`SELECT * FROM wf.sales_leads WHERE id = $1`, [id1])).rows[0];
    expect(JSON.stringify(row)).not.toMatch(/9876543210|98765 43210|info@/);
    expect(row.phone_last4).toBe("3210");
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_pipeline_events WHERE lead_id = $1 AND kind = 'lead_added'`, [id1])).rows[0].n).toBe(1);
    // The same business for another client is another client's lead.
    expect(await call<string>(b, "d_sales_lead_add", [lead("Smile Dental")])).not.toBe(id1);
  });

  it("a fact needs a source URL and a fetch time (a constraint), and keeps the trust of what wrote it", async () => {
    const id = await call<string>(a, "d_sales_lead_add", [lead("Fact Clinic")]);
    expect(await pgCode(call(a, "d_sales_fact_add", [id, "hours", "10-7", null, FETCHED]))).toBe("23502");
    expect(await pgCode(call(a, "d_sales_fact_add", [id, "hours", "10-7", "https://x.in/", null]))).toBe("23502");
    expect(await pgCode(call(a, "d_sales_fact_add", [id, "hours", "10-7", "javascript:alert(1)", FETCHED]))).toBe("23514");
    expect(await pgCode(call(a, "d_sales_fact_add", [id, "hours", "10-7", "https://x.in/", "2099-01-01T00:00:00Z"]))).toBe("23514");
    await call(a, "d_sales_fact_add", [id, "hours", "10-7", "https://factclinic.in/contact", FETCHED], { untrusted: true });
    const got = await call<{ facts: Array<{ trust: string; sourceUrl: string }> }>(a, "d_sales_lead_get", [id]);
    expect(got.facts).toEqual([expect.objectContaining({ trust: "untrusted", sourceUrl: "https://factclinic.in/contact" })]);
  });

  it("client isolation: another client's lead does not exist for this task", async () => {
    const id = await call<string>(a, "d_sales_lead_add", [lead("Private Clinic")]);
    expect(await pgCode(call(b, "d_sales_lead_get", [id]))).toBe("WF120");
    expect(await pgCode(call(b, "d_sales_fact_add", [id, "x", "y", "https://a.in/", FETCHED]))).toBe("WF120");
    expect(await pgCode(call(b, "d_sales_draft_add", [id, "email", "hi", [], []]))).toBe("WF120");
    expect(await pgCode(call(b, "d_sales_event", [id, "note", {}]))).toBe("WF120");
    const list = await call<Array<{ id: string }>>(b, "d_sales_lead_list", [null]);
    expect(list.map((l) => l.id)).not.toContain(id);
    // Workers read only through the functions.
    expect(await pgCode(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT * FROM wf.sales_leads`)))).toBe("42501");
  });

  it("the engine calls only wf.d_* functions", async () => {
    await expect(call(a, "sales_dnc_add", ["sales-a", "domain", "x.in", "r", "me"])).rejects.toThrow(/not a domain function/);
    await expect(call(a, "d_x; DROP TABLE wf.tasks; --", [])).rejects.toThrow(/not a domain function/);
  });

  it("events, facts and do-not-contact entries are append-only", async () => {
    const id = await call<string>(a, "d_sales_lead_add", [lead("Append Clinic")]);
    await call(a, "d_sales_fact_add", [id, "hours", "9-5", "https://appendclinic.in/", FETCHED]);
    await human((c) => c.query(`SELECT wf.sales_dnc_add('sales-a', 'domain', 'blocked.example', 'asked to stop', 'owner')`));
    for (const sql of [
      `UPDATE wf.sales_lead_facts SET value = 'x' WHERE lead_id = '${id}'`,
      `DELETE FROM wf.sales_lead_facts WHERE lead_id = '${id}'`,
      `UPDATE wf.sales_pipeline_events SET kind = 'won' WHERE lead_id = '${id}'`,
      `DELETE FROM wf.sales_pipeline_events WHERE lead_id = '${id}'`,
      `DELETE FROM wf.sales_do_not_contact WHERE value_norm = 'blocked.example'`,
    ]) expect(await pgCode(db.pool.query(sql))).toBe("WF115");
  });

  it("a worker may record research progress but not approval, sending or outcomes", async () => {
    const id = await call<string>(a, "d_sales_lead_add", [lead("Progress Clinic")]);
    await call(a, "d_sales_event", [id, "researched", { facts: 1 }]);
    await call(a, "d_sales_event", [id, "audited", {}]);
    await call(a, "d_sales_event", [id, "researched", {}]); // never moves back
    expect((await db.pool.query(`SELECT status FROM wf.sales_leads WHERE id = $1`, [id])).rows[0].status).toBe("audited");
    for (const k of ["approved", "sent_manually", "won", "do_not_contact"]) expect(await pgCode(call(a, "d_sales_event", [id, k, {}]))).toBe("WF116");
    expect(await pgCode(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT wf.sales_mark_sent_manually('sales-a', gen_random_uuid(), 'w')`)))).toBe("42501");
  });

  it("drafts: text never changes; draft -> approved -> sent_manually by a person, bound to the content they saw", async () => {
    const id = await call<string>(a, "d_sales_lead_add", [lead("Draft Clinic")]);
    const d = await call<{ id: string; version: number }>(a, "d_sales_draft_add", [id, "email", "Hello Draft Clinic team.", [], []]);
    expect(d.version).toBe(1);
    expect(await pgCode(db.pool.query(`UPDATE wf.sales_drafts SET body = 'changed' WHERE id = $1`, [d.id]))).toBe("WF116");
    expect(await pgCode(db.pool.query(`UPDATE wf.sales_drafts SET status = 'sent_manually' WHERE id = $1`, [d.id]))).toBe("WF116");
    expect(await pgCode(db.pool.query(`DELETE FROM wf.sales_drafts WHERE id = $1`, [d.id]))).toBe("WF115");
    const hash = (await db.pool.query(`SELECT content_hash FROM wf.sales_drafts WHERE id = $1`, [d.id])).rows[0].content_hash;
    expect(await pgCode(human((c) => c.query(`SELECT wf.sales_mark_sent_manually('sales-a', $1, 'owner')`, [d.id])))).toBe("WF121"); // sending is off by default
    await human((c) => c.query(`SELECT wf.sales_send_settings_set('sales-a', true, 10, '00:00', '00:00', 'Asia/Kolkata', 'owner', 'store test')`));
    expect(await pgCode(human((c) => c.query(`SELECT wf.sales_mark_sent_manually('sales-a', $1, 'owner')`, [d.id])))).toBe("WF116"); // not approved yet
    expect(await pgCode(human((c) => c.query(`SELECT wf.sales_draft_decide('sales-a', $1, 'owner', 'wrong', 'approve', '')`, [d.id])))).toBe("WF118");
    expect(await pgCode(human((c) => c.query(`SELECT wf.sales_draft_decide('sales-b', $1, 'owner', $2, 'approve', '')`, [d.id, hash])))).toBe("WF120"); // another client's console view
    expect(await pgCode(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT wf.sales_draft_decide('sales-a', $1, 'w', $2, 'approve', '')`, [d.id, hash])))).toBe("42501");
    await human((c) => c.query(`SELECT wf.sales_draft_decide('sales-a', $1, 'owner', $2, 'approve', 'fine')`, [d.id, hash]));
    await human((c) => c.query(`SELECT wf.sales_mark_sent_manually('sales-a', $1, 'owner')`, [d.id]));
    const kinds = (await db.pool.query(`SELECT kind FROM wf.sales_pipeline_events WHERE lead_id = $1 ORDER BY id`, [id])).rows.map((r) => r.kind);
    expect(kinds).toEqual(["lead_added", "drafted", "draft_approved", "sent_manually"]);
    expect((await db.pool.query(`SELECT status FROM wf.sales_leads WHERE id = $1`, [id])).rows[0].status).toBe("sent_manually");
  });

  it("do-not-contact by phone, email or domain blocks drafting, approval and marking sent", async () => {
    const ids = await Promise.all(["DNC Phone", "DNC Mail", "DNC Domain"].map((n) => call<string>(a, "d_sales_lead_add", [lead(n)])));
    const drafts = await Promise.all(ids.map((id) => call<{ id: string }>(a, "d_sales_draft_add", [id, "whatsapp", "Hi there", [], []])));
    const phone = contactKey("phone", "098765-43210", SECRET)!; // the same number, written differently
    expect(phone.value).toBe(lead("x").phone_hash);
    const n = await human((c) => c.query(`SELECT wf.sales_dnc_add('sales-a', $1, $2, 'replied STOP', 'owner') AS n`, [phone.kind, phone.value]));
    expect(n.rows[0].n).toBeGreaterThanOrEqual(3); // every lead with that number
    for (const [i, id] of ids.entries()) {
      expect(await call(a, "d_sales_blocked", [id])).toBe(true);
      expect(await pgCode(call(a, "d_sales_draft_add", [id, "email", "again", [], []]))).toBe("WF117");
      const hash = (await db.pool.query(`SELECT content_hash FROM wf.sales_drafts WHERE id = $1`, [drafts[i]!.id])).rows[0].content_hash;
      expect(await pgCode(human((c) => c.query(`SELECT wf.sales_draft_decide('sales-a', $1, 'owner', $2, 'approve', '')`, [drafts[i]!.id, hash])))).toBe("WF117");
    }
    // Email and domain keys block too (a fresh client, so the phone entry does not interfere).
    const q = queueFor(db);
    await objectiveFor(q, "sales-c", chainPlan([{ key: "t1" }]));
    const c = (await claimServices(q, "sales-c", "w-c")).services;
    const byMail = await call<string>(c, "d_sales_lead_add", [lead("Mail Only", { phone_hash: null, phone_last4: null })]);
    const byDomain = await call<string>(c, "d_sales_lead_add", [lead("Domain Only", { phone_hash: null, phone_last4: null, email_hash: null, email_domain: null })]);
    const e = contactKey("email", "INFO@mailonly.in", SECRET)!;
    await human((x) => x.query(`SELECT wf.sales_dnc_add('sales-c', $1, $2, 'asked', 'owner')`, [e.kind, e.value]));
    await human((x) => x.query(`SELECT wf.sales_dnc_add('sales-c', 'domain', 'domainonly.in', 'asked', 'owner')`));
    expect(await call(c, "d_sales_blocked", [byMail])).toBe(true);
    expect(await call(c, "d_sales_blocked", [byDomain])).toBe(true);
    // Another client's list does not block this client's leads.
    expect(await call(b, "d_sales_blocked", [await call<string>(b, "d_sales_lead_add", [lead("Domain Only")])])).toBe(false);
  });
});
