import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TaskServices } from "../../../../src/tools/types.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { auditSite } from "../../src/audit.ts";
import { dedupeKey, leadContact } from "../../src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET } from "../../src/fakes.ts";
import { storeDraft } from "../../src/drafts.ts";
import { fakeWeb } from "../../src/fakes.ts";
import { loadOffer } from "../../src/offer.ts";
import { recordAudit } from "../../src/record.ts";
import { fetchLeadSite } from "../../src/tools.ts";

/** Sales batch 4: drafts are checked and stored by code; the checks' gates are observe until a person promotes them. */
const NOW = new Date("2026-12-10T10:00:00Z");
const offer = loadOffer();
let db: TestDb, svc: TaskServices, lead: string;
const code = async (p: Promise<unknown>) => { try { await p; return "no-error"; } catch (e) { return (e as { code?: string }).code ?? "?"; } };
const human = (sql: string, params: unknown[] = []) => asRoleCommit(db.pool, "wf_human", (c) => c.query(sql, params));
const GOOD = {
  channel: "email",
  body: "Hello Smile Dental Care team,\n\nI saw that your patients can only book by phone. I build a simple online booking page that works on phones, for ₹15,000.\n\nIf it's not relevant, just say so and I won't contact you again.",
  claims: [{ text: "booking by phone only", basis: { check: "online_booking" } }, { text: "booking page", basis: { offer: "booking-page" } }],
};
const URGENT = { ...GOOD, body: GOOD.body.replace("for ₹15,000.", "for ₹15,000. Offer ends Friday, act now.") };
const decide = async (draftId: string) => {
  const h = (await db.pool.query(`SELECT content_hash FROM wf.sales_drafts WHERE id = $1`, [draftId])).rows[0].content_hash;
  return human(`SELECT wf.sales_draft_decide('sales-d', $1, 'owner', $2, 'approve', 'ok')`, [draftId, h]);
};
beforeAll(async () => {
  db = await freshDb();
  const q = queueFor(db);
  await objectiveFor(q, "sales-d", chainPlan([{ key: "t1" }]));
  svc = (await claimServices(q, "sales-d")).services;
  const c = leadContact({ phone: "90000 10001", website: "https://smiledental-ahd.in" }, SECRET);
  lead = await svc.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: dedupeKey("Smile Dental Care", "Ahmedabad", c.domain), business_name: "Smile Dental Care", category: "dental_clinic", city: "Ahmedabad", source: "search", ...c }]);
  await recordAudit(svc.domain!, lead, auditSite(await fetchLeadSite(fakeWeb(() => NOW).fetcher, "smiledental-ahd.in", "a"), NOW));
});
afterAll(async () => db?.drop());

describe("drafts and their gates", () => {
  it("all four gates exist and start in observe mode", async () => {
    const g = (await db.pool.query(`SELECT id, mode FROM wf.gates WHERE id LIKE 'sales_%' ORDER BY id`)).rows;
    expect(g).toEqual(["sales_claims_supported", "sales_has_opt_out_line", "sales_no_fake_personalisation", "sales_no_fake_urgency", "sales_send_limits"].map((id) => ({ id, mode: "observe" })));
  });

  it("a draft is stored with its check results, untrusted; a bad shape is refused", async () => {
    const r = await storeDraft(svc.domain!, lead, GOOD, offer);
    expect(r).toMatchObject({ version: 1, checks: expect.arrayContaining([{ check: "sales.claims_supported", ok: true, problems: [] }]) });
    const row = (await db.pool.query(`SELECT trust, checks, status FROM wf.sales_drafts WHERE id = $1`, [(r as { id: string }).id])).rows[0];
    expect(row).toMatchObject({ trust: "untrusted", status: "draft" });
    expect(row.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(await storeDraft(svc.domain!, lead, { channel: "sms", body: "x", claims: [] }, offer)).toMatchObject({ refused: expect.stringMatching(/not a draft/) });
  });

  it("observe: a draft that failed a check can be approved, and the failure is recorded; enforce: approval is refused", async () => {
    const r1 = (await storeDraft(svc.domain!, lead, URGENT, offer)) as { id: string; checks: Array<{ check: string; ok: boolean }> };
    expect(r1.checks.find((c) => c.check === "sales.no_fake_urgency")!.ok).toBe(false);
    await decide(r1.id);
    const ev = (await db.pool.query(`SELECT detail FROM wf.sales_pipeline_events WHERE lead_id = $1 AND kind = 'checks_observed'`, [lead])).rows;
    expect(ev.at(-1).detail.failed).toEqual(["sales.no_fake_urgency"]);
    await human(`SELECT wf.set_gate_mode('sales_no_fake_urgency', 'enforce', 'owner reviewed the check')`);
    const r2 = (await storeDraft(svc.domain!, lead, URGENT, offer)) as { id: string };
    expect(await code(decide(r2.id))).toBe("WF119");
    // A passing draft is still approved while the gate is enforced.
    const r3 = (await storeDraft(svc.domain!, lead, GOOD, offer)) as { id: string };
    expect(await code(decide(r3.id))).toBe("no-error");
    await human(`SELECT wf.set_gate_mode('sales_no_fake_urgency', 'observe', 'back to observe for the other tests')`);
  });

  it("a lead on the do-not-contact list gets a plain refusal, and nothing is stored", async () => {
    const c = leadContact({ phone: "90000 10011", website: "https://chaitime-cafe.in" }, SECRET);
    const id = await svc.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: dedupeKey("Stop Cafe", "Ahmedabad", c.domain), business_name: "Stop Cafe", category: "cafe", city: "Ahmedabad", source: "search", ...c }]);
    await human(`SELECT wf.sales_dnc_add('sales-d', 'domain', 'chaitime-cafe.in', 'asked to stop', 'owner')`);
    expect(await storeDraft(svc.domain!, id, GOOD, offer)).toEqual({ refused: "this lead is on the do-not-contact list" });
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_drafts WHERE lead_id = $1`, [id])).rows[0].n).toBe(0);
  });

  it("a failed check with no gate counts as enforced (fail closed)", async () => {
    const d = await svc.domain!.call<{ id: string }>("d_sales_draft_add", [lead, "email", "Hello. Reply STOP and I won't message you again.", [], [{ check: "sales.unknown_check", ok: false, problems: ["x"] }]]);
    expect(await code(decide(d.id))).toBe("WF119");
  });
});
