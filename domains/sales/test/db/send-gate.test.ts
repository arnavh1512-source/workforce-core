import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TaskServices } from "../../../../src/tools/types.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { asRole, asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { contactKey, dedupeKey, leadContact } from "../../src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET } from "../../src/fakes.ts";

/** Sales batch 6: the send gate. Nothing is sent; this governs recording "I sent it manually". */
let db: TestDb, svc: TaskServices;
let n = 0;
const code = async (p: Promise<unknown>) => { try { await p; return "no-error"; } catch (e) { return (e as { code?: string }).code ?? "?"; } };
const human = (sql: string, params: unknown[] = []) => asRoleCommit(db.pool, "wf_human", (c) => c.query(sql, params));
const settings = (enabled: boolean, cap = 10, quiet: [string, string] = ["00:00", "00:00"]) => human(`SELECT wf.sales_send_settings_set('sg', $1, $2, $3, $4, 'Asia/Kolkata', 'owner', 'test')`, [enabled, cap, quiet[0], quiet[1]]);
/** A lead with an approved draft, ready to be marked sent. */
async function approved(): Promise<{ lead: string; draft: string }> {
  const k = ++n;
  const c = leadContact({ phone: `90000 4${String(k).padStart(4, "0")}` }, SECRET);
  const lead = await svc.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: dedupeKey(`Send ${k}`, "Ahmedabad", null), business_name: `Send ${k}`, category: "cafe", city: "Ahmedabad", source: "search", ...c }]);
  const d = await svc.domain!.call<{ id: string }>("d_sales_draft_add", [lead, "whatsapp", "Hello. Reply STOP and I won't message you again.", [], []]);
  const h = (await db.pool.query(`SELECT content_hash FROM wf.sales_drafts WHERE id = $1`, [d.id])).rows[0].content_hash;
  await human(`SELECT wf.sales_draft_decide('sg', $1, 'owner', $2, 'approve', '')`, [d.id, h]);
  return { lead, draft: d.id };
}
const mark = (draft: string) => human(`SELECT wf.sales_mark_sent_manually('sg', $1, 'owner')`, [draft]);
const events = async (lead: string) => (await db.pool.query(`SELECT kind, detail FROM wf.sales_pipeline_events WHERE lead_id = $1 ORDER BY id`, [lead])).rows;
beforeAll(async () => {
  db = await freshDb();
  const q = queueFor(db);
  await objectiveFor(q, "sg", chainPlan([{ key: "t1" }]));
  svc = (await claimServices(q, "sg")).services;
});
afterAll(async () => db?.drop());

describe("the send gate", () => {
  it("is off by default: nothing can be recorded as sent until a person turns it on, with a note", async () => {
    const a = await approved();
    expect(await code(mark(a.draft))).toBe("WF121");
    expect(await code(human(`SELECT wf.sales_send_settings_set('sg', true, 10, '00:00', '00:00', 'Asia/Kolkata', 'owner', '')`))).toBe("WF118");
    expect(await code(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT wf.sales_send_settings_set('sg', true, 10, '00:00', '00:00', 'Asia/Kolkata', 'w', 'x')`)))).toBe("42501");
    expect(await code(asRole(db.pool, "wf_orchestrator", (c) => c.query(`SELECT wf.sales_send_settings_set('sg', true, 10, '00:00', '00:00', 'Asia/Kolkata', 'o', 'x')`)))).toBe("42501");
    expect(await code(human(`SELECT wf.sales_send_settings_set('sg', true, 10, '00:00', '00:00', 'Mars/Olympus', 'owner', 'x')`))).toBe("WF118");
    await settings(true);
    expect(await code(mark(a.draft))).toBe("no-error");
    const audit = (await db.pool.query(`SELECT detail FROM wf.audit_log WHERE action = 'sales_send_settings' AND subject = 'sg'`)).rows;
    expect(audit.at(-1).detail).toMatchObject({ enabled: true, by: "owner" });
    await settings(false);
    expect(await code(mark((await approved()).draft))).toBe("WF121");
    await settings(true);
  });

  it("always: approval first, and never a lead on the do-not-contact list", async () => {
    const lead = await svc.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: "n:unapproved|ahmedabad", business_name: "Unapproved", category: "cafe", city: "Ahmedabad", source: "search" }]);
    const d = await svc.domain!.call<{ id: string }>("d_sales_draft_add", [lead, "email", "Hello. Reply STOP and I won't message you again.", [], []]);
    expect(await code(mark(d.id))).toBe("WF116");
    const a = await approved();
    const phone = (await db.pool.query(`SELECT phone_hash FROM wf.sales_leads WHERE id = $1`, [a.lead])).rows[0].phone_hash;
    await human(`SELECT wf.sales_dnc_add('sg', 'phone', $1, 'replied STOP', 'owner')`, [phone]);
    expect(await code(mark(a.draft))).toBe("WF117");
    expect(contactKey("phone", "90000 40001", SECRET)).not.toBeNull();
  });

  it("daily cap (observe): the breach is recorded and allowed; enforced, it is refused", async () => {
    await settings(true, 1);
    const today = (await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_drafts WHERE project_id = 'sg' AND status = 'sent_manually' AND (sent_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date`)).rows[0].n;
    expect(today).toBeGreaterThanOrEqual(1);
    const a = await approved();
    expect(await code(mark(a.draft))).toBe("no-error");
    expect((await events(a.lead)).find((e) => e.kind === "send_limits_observed")!.detail.problems).toEqual(["daily cap of 1 reached"]);
    await human(`SELECT wf.set_gate_mode('sales_send_limits', 'enforce', 'test')`);
    const b = await approved();
    expect(await code(mark(b.draft))).toBe("WF122");
    await human(`SELECT wf.set_gate_mode('sales_send_limits', 'observe', 'back')`);
    await settings(true, 100);
  });

  it("quiet hours (local time, wrapping midnight) are observed the same way", async () => {
    const local = (await db.pool.query(`SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata' - interval '1 hour', 'HH24:MI') AS s, to_char(now() AT TIME ZONE 'Asia/Kolkata' + interval '1 hour', 'HH24:MI') AS e`)).rows[0];
    await settings(true, 100, [local.s, local.e]);
    const a = await approved();
    await mark(a.draft);
    expect((await events(a.lead)).find((e) => e.kind === "send_limits_observed")!.detail.problems[0]).toMatch(/quiet hours/);
    await settings(true, 100, ["00:00", "00:00"]);
    const b = await approved();
    await mark(b.draft);
    expect((await events(b.lead)).some((e) => e.kind === "send_limits_observed")).toBe(false);
  });

  it("quiet hours at fixed times, including windows that wrap midnight", async () => {
    const quiet = async (at: string, start: string, end: string) => (await db.pool.query(
      `SELECT wf._sales_quiet($1::timestamptz, ROW('x', true, 10, $2::time, $3::time, 'Asia/Kolkata', 'o', now(), 'n')::wf.sales_send_settings) AS q`, [at, start, end])).rows[0].q;
    // 21:00 to 09:00 India time (UTC+5:30)
    expect(await quiet("2026-12-10T16:00:00Z", "21:00", "09:00")).toBe(true); // 21:30 local
    expect(await quiet("2026-12-10T20:00:00Z", "21:00", "09:00")).toBe(true); // 01:30 local
    expect(await quiet("2026-12-11T03:00:00Z", "21:00", "09:00")).toBe(true); // 08:30 local
    expect(await quiet("2026-12-11T03:30:00Z", "21:00", "09:00")).toBe(false); // 09:00 local
    expect(await quiet("2026-12-11T09:00:00Z", "21:00", "09:00")).toBe(false); // 14:30 local
    // a daytime window that does not wrap
    expect(await quiet("2026-12-11T08:00:00Z", "13:00", "14:00")).toBe(true); // 13:30 local
    expect(await quiet("2026-12-11T09:00:00Z", "13:00", "14:00")).toBe(false); // 14:30 local
    expect(await quiet("2026-12-11T08:00:00Z", "00:00", "00:00")).toBe(false); // empty window
  });

  it("marks for one client run one at a time: with a cap of 2 enforced, 6 at once record exactly 2 more", async () => {
    const drafts = await Promise.all(Array.from({ length: 6 }, () => approved()));
    const before = (await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_drafts WHERE project_id = 'sg' AND status = 'sent_manually' AND (sent_at AT TIME ZONE 'Asia/Kolkata')::date = (now() AT TIME ZONE 'Asia/Kolkata')::date`)).rows[0].n;
    await settings(true, before + 2);
    await human(`SELECT wf.set_gate_mode('sales_send_limits', 'enforce', 'race test')`);
    const r = await Promise.all(drafts.map((d) => code(mark(d.draft))));
    await human(`SELECT wf.set_gate_mode('sales_send_limits', 'observe', 'back')`);
    expect(r.filter((x) => x === "no-error")).toHaveLength(2);
    expect(r.filter((x) => x === "WF122")).toHaveLength(4);
  });
});
