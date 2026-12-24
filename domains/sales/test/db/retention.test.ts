import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileSchema } from "../../../../src/agents/schema.ts";
import { loadMigrations, migrateDown, migrateUp } from "../../../../src/db/migrate.ts";
import { MemoryEventSink, ToolGateway } from "../../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { asRole, asRoleCommit, freshDb, MIGRATIONS, pgCode, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { contactKey, contactSecret, dedupeKey, leadContact } from "../../src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET, fakeWeb } from "../../src/fakes.ts";
import { salesReadTools } from "../../src/tools.ts";

/** Sales retention (ADR-0040): periods a person chose, preview, run, one lead on request. Synthetic data only. */
let db: TestDb;
let asOf: string; // one hour ago, so a run at this moment is never in the future
const human = (sql: string, params: unknown[] = []) => asRoleCommit(db.pool, "wf_human", (c) => c.query(sql, params));
const one = async (sql: string, params: unknown[] = []) => (await db.pool.query(sql, params)).rows[0];
const periods = (p: string, noReply: number | null, replied: number | null) => human(`SELECT wf.sales_retention_set($1, $2, $3, 'owner', 'chosen in a test')`, [p, noReply, replied]);
type Preview = { configured: boolean; as_of: string; fingerprint: string; no_reply_leads: number; replied_leads: number; in_use_skipped: number; counts: Record<string, number> };
const preview = async (p: string, at: string = asOf): Promise<Preview> => (await human(`SELECT wf.sales_retention_preview($1, $2) AS r`, [p, at])).rows[0].r;
const run = async (p: string, v: { as_of: string; fingerprint: string }, reason = "monthly clean-up") => (await human(`SELECT wf.sales_retention_run($1, $2, $3, 'owner', $4) AS r`, [p, v.as_of, v.fingerprint, reason])).rows[0].r;
const erasePreview = async (p: string, id: string) => (await human(`SELECT wf.sales_lead_erase_preview($1, $2) AS r`, [p, id])).rows[0].r;
const erase = async (p: string, id: string, fp: string, reason = "they asked us to") => (await human(`SELECT wf.sales_lead_erase($1, $2, $3, 'owner', $4) AS r`, [p, id, fp, reason])).rows[0].r;

let phoneN = 0;
type Seed = { days?: number; extraMicros?: number; replied?: boolean; stopped?: boolean; sentAt?: string; phone?: string; website?: string };
/** A lead with one fact, one draft and its history, last touched `days` days (plus some microseconds) before asOf. */
async function seed(project: string, name: string, o: Seed = {}): Promise<string> {
  const phone = o.phone ?? `90000 5${String(++phoneN).padStart(4, "0")}`;
  const c = leadContact({ phone, email: `hello@${name.toLowerCase().replace(/\W/g, "")}.example`, website: o.website ?? null }, SECRET);
  const at = `($1::timestamptz - make_interval(hours => 24 * ${o.days ?? 0}) - interval '${o.extraMicros ?? 0} microseconds')`;
  const id = (await db.pool.query(
    `INSERT INTO wf.sales_leads (created_at, project_id, dedupe_key, business_name, category, city, domain, phone_hash, phone_last4, email_hash, email_domain, source, status, trust)
     VALUES (${at} - interval '1 hour', $2, $3, $4, 'cafe', 'Ahmedabad', $5, $6, $7, $8, $9, 'import', $10, 'untrusted') RETURNING id`,
    [asOf, project, dedupeKey(name, "Ahmedabad", c.domain), name, c.domain, c.phone_hash, c.phone_last4, c.email_hash, c.email_domain, o.stopped ? "do_not_contact" : o.replied ? "replied" : "drafted"])).rows[0].id;
  await db.pool.query(`INSERT INTO wf.sales_lead_facts (lead_id, project_id, kind, value, source_url, fetched_at, trust) VALUES ($1, $2, 'about', $3, 'https://x.example/', '2026-01-01', 'untrusted')`, [id, project, `${name} opens at 9`]);
  await db.pool.query(`INSERT INTO wf.sales_drafts (lead_id, project_id, version, channel, body, content_hash, trust, status, sent_by, sent_at) VALUES ($1, $2, 1, 'email', $3, 'h', 'untrusted', $4, $5, $6)`,
    [id, project, `Hello ${name}`, o.sentAt ? "sent_manually" : "draft", o.sentAt ? "owner" : null, o.sentAt ?? null]);
  if (o.stopped) await db.pool.query(`INSERT INTO wf.sales_do_not_contact (project_id, kind, value_norm, reason, added_by, at) VALUES ($2, 'phone', $3, 'said stop', 'owner', ${at})`, [asOf, project, c.phone_hash]);
  await db.pool.query(`INSERT INTO wf.sales_pipeline_events (at, project_id, lead_id, kind, actor) VALUES (${at}, $2, $3, $4, 'test')`, [asOf, project, id, o.stopped ? "do_not_contact" : o.replied ? "replied" : "drafted"]);
  return id;
}
const TABLES = ["sales_leads", "sales_lead_facts", "sales_drafts", "sales_pipeline_events", "sales_do_not_contact", "sales_sent_records", "sales_deletions", "project_documents"];
const everything = async (p: string) => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await one(`SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS h FROM wf.${t} x WHERE project_id = $1`, [p]))])));
const exists = async (id: string) => (await one(`SELECT count(*)::int AS n FROM wf.sales_leads WHERE id = $1`, [id])).n === 1;

const registry = new ToolRegistry();
for (const t of salesReadTools(fakeWeb(() => new Date("2026-12-10T10:00:00Z")))) registry.register(t);
/** The client's store as a worker sees it, and the real import tool over it. */
async function clientOf(project: string): Promise<{ svc: TaskServices; importCsv: (key: string, csv: string) => Promise<string[]> }> {
  const q = queueFor(db);
  await objectiveFor(q, project, chainPlan([{ key: "t1" }]));
  const svc = (await claimServices(q, project, `w-${project}`)).services;
  return {
    svc,
    importCsv: async (key, csv) => {
      await svc.documents!.put("sales_import", key, 0, { fileName: "leads.csv", text: csv, mapping: ["name", "city", "phone", "website"] });
      const s = new ToolGateway(registry, new MemoryEventSink()).openSession(
        { agentId: "researcher", projectId: project, objectiveId: "o", taskId: "t", grantedPermissions: new Set(["leads:write"]), quarantined: false },
        ["import_leads_csv"], compileSchema({ type: "object", additionalProperties: false, properties: {} }, "t"), { services: svc });
      const r = (await s.invoke("import_leads_csv", { key })) as { status: string; data: { leads: Array<{ leadId: string }> } };
      expect(r.status).toBe("ok");
      return r.data.leads.map((l) => l.leadId);
    },
  };
}
beforeAll(async () => {
  db = await freshDb();
  asOf = (await one(`SELECT (clock_timestamp() - interval '1 hour')::text AS t`)).t;
});
afterAll(async () => db?.drop());

describe("Sales retention", () => {
  it("no period chosen: the preview says so, a run is refused, nothing is deleted", async () => {
    await seed("ret-unset", "Old Cafe", { days: 3000 });
    const before = await everything("ret-unset");
    expect(await preview("ret-unset")).toEqual({ configured: false });
    expect(await pgCode(run("ret-unset", { as_of: asOf, fingerprint: "x" }))).toBe("WF140");
    await periods("ret-unset", null, null);
    expect(await preview("ret-unset")).toEqual({ configured: false });
    expect(await pgCode(run("ret-unset", { as_of: asOf, fingerprint: "x" }))).toBe("WF140");
    expect(await everything("ret-unset")).toEqual(before);
    expect(await pgCode(periods("ret-unset", 0, null))).toBe("23514");
  });

  it("only a person can use it: worker, orchestrator and any other role are refused, and nobody reaches the inner functions", async () => {
    const id = await seed("ret-roles", "Roles Cafe", { days: 90 });
    await periods("ret-roles", 30, 30);
    const v = await preview("ret-roles");
    const calls: Array<[string, unknown[]]> = [
      [`SELECT wf.sales_retention_set('ret-roles', 1, 1, 'w', 'x')`, []],
      [`SELECT wf.sales_retention_preview('ret-roles', now())`, []],
      [`SELECT wf.sales_retention_run('ret-roles', $1, $2, 'w', 'x')`, [v.as_of, v.fingerprint]],
      [`SELECT wf.sales_lead_erase_preview('ret-roles', $1)`, [id]],
      [`SELECT wf.sales_lead_erase('ret-roles', $1, $2, 'w', 'x')`, [id, "f"]],
    ];
    const roles = (await db.pool.query(`SELECT rolname FROM pg_roles WHERE rolname LIKE 'wf\\_%' AND rolname IN ('wf_worker', 'wf_orchestrator', 'wf_verifier')`)).rows.map((r) => r.rolname as string);
    expect(roles).toEqual(expect.arrayContaining(["wf_worker", "wf_orchestrator"]));
    for (const role of roles) for (const [sql, params] of calls) expect(await pgCode(asRole(db.pool, role, (c) => c.query(sql, params)))).toBe("42501");
    for (const role of [...roles, "wf_human"]) {
      expect(await pgCode(asRole(db.pool, role, (c) => c.query(`SELECT wf._sales_erase('ret-roles', ARRAY[$1::uuid], NULL, 'x', false)`, [id])))).toBe("42501");
      expect(await pgCode(asRole(db.pool, role, (c) => c.query(`INSERT INTO wf.sales_erase_pass VALUES (pg_current_xact_id(), 'ret-roles')`)))).toBe("42501");
      expect(await pgCode(asRole(db.pool, role, (c) => c.query(`DELETE FROM wf.sales_lead_facts`)))).toBe("42501");
    }
    // Exactly these new functions are granted, and only to wf_human (or the owner).
    const granted = (await db.pool.query(
      `SELECT p.proname, a.grantee::regrole::text AS who FROM pg_proc p, aclexplode(p.proacl) a WHERE p.pronamespace = 'wf'::regnamespace AND a.grantee <> p.proowner
          AND (p.proname ~ 'sales_(retention|lead_erase)' OR p.proname ~ '^_sales_(eras|due|lists|in_use|business|who)' OR p.proname = 'project_documents_guard') ORDER BY 1`)).rows;
    expect(granted).toEqual(["sales_lead_erase", "sales_lead_erase_preview", "sales_retention_preview", "sales_retention_run", "sales_retention_set"].map((f) => ({ proname: f, who: "wf_human" })));
    expect(await exists(id)).toBe(true);
  });

  it("the preview deletes nothing; the run deletes exactly what it showed; another client is untouched", async () => {
    await seed("ret-a", "Quiet Cafe", { days: 40, sentAt: "2026-01-05T06:00:00Z" });
    await seed("ret-a", "Talking Cafe", { days: 40, replied: true });
    const kept = await seed("ret-a", "Fresh Cafe", { days: 5 });
    await seed("ret-b", "Quiet Cafe", { days: 400 });
    await periods("ret-a", 30, 60);
    await periods("ret-b", 30, 60);
    const before = await everything("ret-a"), otherBefore = await everything("ret-b");
    const v = await preview("ret-a");
    expect(v).toMatchObject({ configured: true, no_reply_leads: 1, replied_leads: 0, counts: { leads: 1, facts: 1, drafts: 1, events: 1, uploaded_lists: 0, send_records_kept: 1 } });
    expect(await everything("ret-a")).toEqual(before);
    const got = await run("ret-a", v);
    expect(got).toEqual({ ...v.counts, do_not_contact_added: 0 });
    const after = await everything("ret-a");
    for (const [t, k] of [["sales_leads", "leads"], ["sales_lead_facts", "facts"], ["sales_drafts", "drafts"], ["sales_pipeline_events", "events"]] as const) expect(after[t]!.n).toBe(before[t]!.n - v.counts[k]!);
    expect(await everything("ret-b")).toEqual(otherBefore);
    expect(await exists(kept)).toBe(true);
    // The log: who, why, when, how many, and nothing about the lead.
    const log = (await db.pool.query(`SELECT * FROM wf.sales_deletions WHERE project_id = 'ret-a'`)).rows;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: "retention", operator: "owner", reason: "monthly clean-up", no_reply_days: 30, replied_days: 60, counts: { leads: 1 } });
    expect(JSON.stringify(log)).not.toMatch(/Quiet|quietcafe|Ahmedabad/i);
    const sent = (await db.pool.query(`SELECT * FROM wf.sales_sent_records WHERE project_id = 'ret-a'`)).rows;
    expect(Object.keys(sent[0]).sort()).toEqual(["channel", "id", "project_id", "sent_at", "sent_by"]);
    expect(new Date(sent[0].sent_at).toISOString()).toBe("2026-01-05T06:00:00.000Z");
    for (const t of ["sales_deletions", "sales_sent_records"]) for (const sql of [`UPDATE wf.${t} SET project_id = 'x'`, `DELETE FROM wf.${t}`]) expect(await pgCode(db.pool.query(sql))).toBe("WF115");
    expect((await preview("ret-a")).counts.leads).toBe(0);
  });

  it("the limit is exact: a lead exactly at its period stays, one microsecond older goes; each kind has its own period", async () => {
    const at = await seed("ret-edge", "Edge At", { days: 30 });
    const past = await seed("ret-edge", "Edge Past", { days: 30, extraMicros: 1 });
    const rAt = await seed("ret-edge", "Reply At", { days: 90, replied: true });
    const rPast = await seed("ret-edge", "Reply Past", { days: 90, extraMicros: 1, replied: true });
    await periods("ret-edge", 30, null); // replied leads: no period, never deleted
    await run("ret-edge", await preview("ret-edge"));
    expect(await Promise.all([at, past, rAt, rPast].map(exists))).toEqual([true, false, true, true]);
    await periods("ret-edge", null, 90); // and the other way round
    const old = await seed("ret-edge", "Very Old", { days: 3000 });
    await run("ret-edge", await preview("ret-edge"));
    expect(await Promise.all([at, old, rAt, rPast].map(exists))).toEqual([true, true, true, false]);
  });

  it("a run is refused without who and why, from the future, or when anything changed since the preview", async () => {
    const id = await seed("ret-chg", "Change Cafe", { days: 31 });
    const { svc } = await clientOf("ret-chg");
    await periods("ret-chg", 30, 90);
    const v = await preview("ret-chg");
    expect(await pgCode(run("ret-chg", v, "  "))).toBe("WF118");
    expect(await pgCode(human(`SELECT wf.sales_retention_run('ret-chg', $1, $2, '', 'why')`, [v.as_of, v.fingerprint]))).toBe("WF118");
    const future = (await one(`SELECT (now() + interval '100 days')::text AS t`)).t;
    expect(await pgCode(run("ret-chg", await preview("ret-chg", future)))).toBe("WF118");
    expect(await pgCode(run("ret-chg", { ...v, fingerprint: "0".repeat(64) }))).toBe("WF141");
    await svc.domain!.call("d_sales_fact_add", [id, "hours", "10-7", "https://x.example/", "2026-12-10T10:00:00Z"]);
    expect(await pgCode(run("ret-chg", v))).toBe("WF141"); // one more fact than the person saw
    const v2 = await preview("ret-chg");
    await human(`SELECT wf.sales_lead_outcome('ret-chg', $1, 'owner', 'replied', '')`, [id]);
    expect(await pgCode(run("ret-chg", v2))).toBe("WF141"); // they replied meanwhile
    expect(await exists(id)).toBe(true);
    expect((await one(`SELECT count(*)::int AS n FROM wf.sales_deletions WHERE project_id = 'ret-chg'`)).n).toBe(0);
  });

  it("a reply recorded while the run waits for the lead's lock stops the deletion", async () => {
    const id = await seed("ret-race", "Race Cafe", { days: 31 });
    await periods("ret-race", 30, 90);
    const v = await preview("ret-race");
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT wf.sales_lead_outcome('ret-race', $1, 'owner', 'replied', '')`, [id]);
      const running = pgCode(run("ret-race", v));
      await expect.poll(async () => (await one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).n).toBeGreaterThan(0);
      await c.query("COMMIT");
      expect(await running).toBe("WF141");
    } finally {
      c.release();
    }
    expect(await exists(id)).toBe(true);
  });

  it("a lead the pipeline takes while the run waits is not deleted", async () => {
    const id = await seed("ret-take", "Taken Cafe", { days: 31 });
    await periods("ret-take", 30, 30);
    const v = await preview("ret-take");
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT 1 FROM wf.sales_leads WHERE id = $1 FOR UPDATE`, [id]);
      const running = pgCode(run("ret-take", v));
      await expect.poll(async () => (await one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).n).toBeGreaterThan(0);
      await queueFor(db).ownClaim("sales_lead", "ret-take", id, "w", 60);
      await c.query("COMMIT");
      expect(await running).toBe("WF141");
    } finally {
      c.release();
    }
    expect(await exists(id)).toBe(true);
  });

  it("a lead the pipeline is working on is skipped and counted", async () => {
    const id = await seed("ret-busy", "Busy Cafe", { days: 31 });
    await periods("ret-busy", 30, 30);
    const q = queueFor(db);
    const fence = await q.ownClaim("sales_lead", "ret-busy", id, "w", 60);
    const v = await preview("ret-busy");
    expect(v).toMatchObject({ in_use_skipped: 1, counts: { leads: 0 } });
    await run("ret-busy", v);
    expect(await exists(id)).toBe(true);
    const e = await erasePreview("ret-busy", id);
    expect(e.in_use).toBe(true);
    expect(await pgCode(erase("ret-busy", id, e.fingerprint))).toBe("WF142");
    await q.ownRelease("sales_lead", "ret-busy", id, "w", fence!);
    expect((await preview("ret-busy")).counts.leads).toBe(1);
  });

  it("a failure midway leaves everything as it was, and the guards on", async () => {
    await seed("ret-mid", "Mid Cafe", { days: 31, stopped: true, sentAt: "2026-01-05T06:00:00Z" });
    await periods("ret-mid", 30, 30);
    const v = await preview("ret-mid");
    const before = await everything("ret-mid");
    await db.pool.query(`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom' USING ERRCODE = 'XX999'; END $$`);
    await db.pool.query(`CREATE TRIGGER boom BEFORE DELETE ON wf.sales_leads FOR EACH ROW EXECUTE FUNCTION public.boom()`); // the last delete of the run
    expect(await pgCode(run("ret-mid", v))).toBe("XX999");
    await db.pool.query(`DROP FUNCTION public.boom() CASCADE`);
    expect(await everything("ret-mid")).toEqual(before);
    expect((await one(`SELECT count(*)::int AS n FROM wf.sales_erase_pass`)).n).toBe(0);
    expect(await pgCode(db.pool.query(`DELETE FROM wf.sales_lead_facts WHERE project_id = 'ret-mid'`))).toBe("WF115");
    expect((await run("ret-mid", v)).leads).toBe(1);
  });

  it("the guards hold for the table owner before, during and after a run, in its own transaction and in another session", async () => {
    const old = await seed("ret-guard", "Guard Old", { days: 31 });
    await seed("ret-guard", "Guard New", { days: 1 });
    await seed("ret-guard2", "Guard Other", { days: 1 });
    await periods("ret-guard", 30, 30);
    const v = await preview("ret-guard");
    const attempts = ["ret-guard", "ret-guard2"].flatMap((p) => [
      `DELETE FROM wf.sales_lead_facts WHERE project_id = '${p}'`, `UPDATE wf.sales_lead_facts SET value = 'x' WHERE project_id = '${p}'`,
      `DELETE FROM wf.sales_pipeline_events WHERE project_id = '${p}'`, `UPDATE wf.sales_pipeline_events SET kind = 'x' WHERE project_id = '${p}'`,
      `DELETE FROM wf.sales_drafts WHERE project_id = '${p}'`,
    ]);
    const held = async (q: (sql: string) => Promise<unknown>) => { for (const a of attempts) expect([a, await pgCode(q(a))]).toEqual([a, "WF115"]); };
    await held((s) => db.pool.query(s));
    const c = await db.pool.connect();
    const inTx = async (s: string) => { // a refused statement must not end the open transaction
      await c.query("SAVEPOINT s");
      try { await c.query(s); await c.query("RELEASE s"); } catch (e) { await c.query("ROLLBACK TO s"); throw e; }
    };
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE wf_human");
      await c.query(`SELECT wf.sales_retention_run('ret-guard', $1, $2, 'owner', 'guard test')`, [v.as_of, v.fingerprint]);
      await c.query("RESET ROLE"); // now the owner, in the very transaction that just deleted
      await held(inTx);
      await held((s) => db.pool.query(`${s} AND lead_id <> '${old}'`)); // another session, while the run is not yet committed (the deleted lead's own rows would only wait)
      // Even with a pass written by hand, a delete outside the function is refused.
      await c.query(`INSERT INTO wf.sales_erase_pass VALUES (pg_current_xact_id(), 'ret-guard'), (pg_current_xact_id(), 'ret-guard2')`);
      await held(inTx);
      await c.query(`DELETE FROM wf.sales_erase_pass`);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    await held((s) => db.pool.query(s));
  });

  it("while the deletion itself runs, only deletes for its own client pass: no update, no other client", async () => {
    await seed("ret-in", "Inside Old", { days: 31 });
    await seed("ret-in", "Inside New", { days: 1 });
    await seed("ret-in2", "Inside Other", { days: 31 });
    await periods("ret-in", 30, 30);
    const v = await preview("ret-in");
    for (const sneaky of [
      `DELETE FROM wf.sales_lead_facts WHERE project_id = 'ret-in2'`, `DELETE FROM wf.sales_drafts WHERE project_id = 'ret-in2'`, `UPDATE wf.sales_lead_facts SET value = 'x' WHERE project_id = 'ret-in'`,
      `DELETE FROM wf.sales_do_not_contact WHERE project_id = 'ret-in'`, `DELETE FROM wf.sales_deletions`,
    ]) {
      await db.pool.query(`INSERT INTO wf.sales_do_not_contact VALUES ('ret-in', 'domain', 'stop.example', 'said stop', 'owner') ON CONFLICT DO NOTHING`);
      await db.pool.query(`CREATE FUNCTION public.sneak() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN ${sneaky}; RETURN OLD; END $f$`);
      await db.pool.query(`CREATE TRIGGER a_sneak BEFORE DELETE ON wf.sales_leads FOR EACH ROW EXECUTE FUNCTION public.sneak()`);
      expect([sneaky, await pgCode(run("ret-in", v))]).toEqual([sneaky, "WF115"]);
      await db.pool.query(`DROP FUNCTION public.sneak() CASCADE`);
    }
    expect((await run("ret-in", v)).leads).toBe(1);
  });

  it("a lead that said no stays a no after deletion: the real import brings it back only as blocked", async () => {
    const { svc, importCsv } = await clientOf("ret-dnc");
    const phone = "90000 77001";
    const id = await seed("ret-dnc", "Never Again Cafe", { days: 31, stopped: true, phone, website: "https://neveragain.example" });
    const quiet = await seed("ret-dnc", "Just Quiet Cafe", { days: 31, website: "https://justquiet.example" });
    await periods("ret-dnc", 30, 30);
    const hashes = (await one(`SELECT phone_hash, email_hash FROM wf.sales_leads WHERE id = $1`, [id]));
    const got = await run("ret-dnc", await preview("ret-dnc"));
    expect(got).toMatchObject({ leads: 2, do_not_contact_added: 2 }); // email and identity; the phone was there
    expect(await Promise.all([id, quiet].map(exists))).toEqual([false, false]);
    const list = (await db.pool.query(`SELECT kind, value_norm FROM wf.sales_do_not_contact WHERE project_id = 'ret-dnc' ORDER BY kind`)).rows;
    expect(list).toEqual([{ kind: "business", value_norm: expect.stringMatching(/^[0-9a-f]{64}$/) }, { kind: "email", value_norm: hashes.email_hash }, { kind: "phone", value_norm: hashes.phone_hash }]);
    const back = await importCsv("again", [
      "Name,City,Phone,Website",
      `Never Again Cafe,Ahmedabad,${phone},https://neveragain.example`, // the same row
      `Renamed Cafe,Ahmedabad,+91 ${phone},`, // another name, the same number
      `Never Again Two,Ahmedabad,90000 77009,www.neveragain.example`, // another name and number, the same website (merged into row 1)
      `Just Quiet Cafe,Ahmedabad,90000 77002,https://justquiet.example`, // never said no: may be contacted again
    ].join("\n"));
    expect(await Promise.all(back.map((l) => svc.domain!.call("d_sales_blocked", [l])))).toEqual([true, true, true, false]);
    expect(await pgCode(svc.domain!.call("d_sales_draft_add", [back[0], "email", "Hi", [], []]).catch((e) => { throw Object.assign(new Error(), { code: e.sqlState ?? e.code }); }))).toBe("WF117");
    // The list itself cannot be shortened.
    expect(await pgCode(db.pool.query(`DELETE FROM wf.sales_do_not_contact WHERE project_id = 'ret-dnc'`))).toBe("WF115");
  });

  it("a deleted no is still blocked by its keyed phone hash alone; the list is matched only with the same key", async () => {
    const { svc, importCsv } = await clientOf("ret-key");
    const [id] = await importCsv("first", "Name,City,Phone,Website\nKeyed Cafe,Ahmedabad,90000 66001,https://keyed.example");
    await erase("ret-key", id!, (await erasePreview("ret-key", id!)).fingerprint);
    const kept = (await db.pool.query(`SELECT value_norm FROM wf.sales_do_not_contact WHERE project_id = 'ret-key' AND kind = 'phone'`)).rows;
    expect(kept).toEqual([{ value_norm: contactKey("phone", "90000 66001", SECRET)!.value }]);
    expect(kept[0]!.value_norm).not.toBe(createHash("sha256").update("phone:+919000066001").digest("hex"));
    // Another name, another writing of the number, no website: only the phone hash can stop this one.
    const back = await importCsv("second", "Name,City,Phone,Website\nOther Name,Surat,+91-90000-66001,");
    expect(await svc.domain!.call("d_sales_blocked", back)).toBe(true);
    // Another key gives another hash, which the kept entry does not match: why the key must never be lost or changed.
    const another = contactSecret(createHash("sha256").update("another test key").digest("hex"));
    expect(contactKey("phone", "90000 66001", another)!.value).not.toBe(kept[0]!.value_norm);
  });

  it("a request deletes one lead only, keeps it a no by its website alone, and marks others with the same number", async () => {
    const { svc, importCsv } = await clientOf("ret-req");
    const id = (await importCsv("first", "Name,City,Phone,Website\nAsked Cafe,Ahmedabad,90000 88001,https://asked.example"))[0]!;
    const twin = await seed("ret-req", "Same Owner Cafe", { phone: "90000 88001" });
    const other = await seed("ret-req", "Unrelated Cafe");
    const foreign = await seed("ret-req2", "Asked Cafe", { phone: "90000 88001" });
    const v = await erasePreview("ret-req", id);
    expect(v).toMatchObject({ in_use: false, other_leads: [twin], counts: { leads: 1, uploaded_lists: 1 } });
    expect(await pgCode(erase("ret-req2", id, v.fingerprint))).toBe("WF120");
    expect(await pgCode(human(`SELECT wf.sales_lead_erase_preview('ret-req2', $1)`, [id]))).toBe("WF120");
    expect(await pgCode(erase("ret-req", id, "0".repeat(64)))).toBe("WF141");
    expect(await pgCode(erase("ret-req", id, v.fingerprint, " "))).toBe("WF118");
    expect(await pgCode(erase("ret-req", id, v.fingerprint, "the asked CAFE owner rang"))).toBe("WF143");
    expect(await exists(id)).toBe(true);
    const foreignBefore = await everything("ret-req2");
    await erase("ret-req", id, v.fingerprint);
    expect(await Promise.all([id, twin, other, foreign].map(exists))).toEqual([false, true, true, true]);
    expect(await everything("ret-req2")).toEqual(foreignBefore);
    expect((await one(`SELECT status FROM wf.sales_leads WHERE id = $1`, [twin])).status).toBe("do_not_contact");
    expect((await one(`SELECT status FROM wf.sales_leads WHERE id = $1`, [other])).status).toBe("drafted");
    expect((await one(`SELECT kind, operator, reason FROM wf.sales_deletions WHERE project_id = 'ret-req'`))).toEqual({ kind: "request", operator: "owner", reason: "they asked us to" });
    // Nothing readable about the lead is left in the client's Sales tables, the uploaded lists or the audit log.
    for (const t of [...TABLES, "sales_retention_settings"]) expect((await one(`SELECT coalesce(string_agg(x::text, ' '), '') AS s FROM wf.${t} x WHERE project_id = 'ret-req'`)).s).not.toMatch(/Asked|asked\.example|88001/);
    expect((await one(`SELECT coalesce(string_agg(x::text, ' '), '') AS s FROM wf.audit_log x`)).s).not.toMatch(/Asked Cafe|asked\.example|88001/);
    // Imported again with a new number: still a no, by its identity hash.
    const back = await importCsv("second", "Name,City,Phone,Website\nAsked Cafe,Ahmedabad,90000 88999,https://asked.example");
    expect(await svc.domain!.call("d_sales_blocked", back)).toBe(true);
  });

  it("uploaded lists go by the shorter period; newer lists and every other document stay", async () => {
    const put = (key: string, kind: string, days: number) => db.pool.query(
      `INSERT INTO wf.project_documents (project_id, kind, key, version, content, checksum, trust, worker, created_by, created_at) VALUES ('ret-docs', $1, $2, 1, '{"text":"90000 12345"}', 'c', 'untrusted', 'operator', 'test', $3::timestamptz - make_interval(hours => 24 * $4::int))`, [kind, key, asOf, days]);
    await put("old", "sales_import", 31);
    await put("new", "sales_import", 29);
    await put("old", "import", 400);
    await periods("ret-docs", 30, 90);
    const v = await preview("ret-docs");
    expect(v.counts).toMatchObject({ leads: 0, uploaded_lists: 1 });
    await run("ret-docs", v);
    expect((await db.pool.query(`SELECT kind, key FROM wf.project_documents WHERE project_id = 'ret-docs' ORDER BY kind`)).rows).toEqual([{ kind: "import", key: "old" }, { kind: "sales_import", key: "new" }]);
    for (const sql of [`DELETE FROM wf.project_documents WHERE project_id = 'ret-docs' AND kind = 'sales_import'`, `UPDATE wf.project_documents SET key = 'x' WHERE project_id = 'ret-docs'`, `DELETE FROM wf.project_documents WHERE kind = 'import'`]) {
      expect(await pgCode(db.pool.query(sql))).toBe("WF010");
    }
  });

  it("a deleted lead's send still counts toward the daily cap", async () => {
    const sent = await seed("ret-cap", "Sent Today", { sentAt: (await one(`SELECT clock_timestamp()::text AS t`)).t });
    const next = await seed("ret-cap", "Next One");
    await db.pool.query(`UPDATE wf.sales_drafts SET status = 'approved' WHERE lead_id = $1`, [next]);
    await human(`SELECT wf.sales_send_settings_set('ret-cap', true, 1, '00:00', '00:00', 'Asia/Kolkata', 'owner', 'test')`);
    await erase("ret-cap", sent, (await erasePreview("ret-cap", sent)).fingerprint);
    await human(`SELECT wf.sales_mark_sent_manually('ret-cap', (SELECT id FROM wf.sales_drafts WHERE lead_id = $1), 'owner')`, [next]);
    const e = await one(`SELECT detail FROM wf.sales_pipeline_events WHERE lead_id = $1 AND kind = 'send_limits_observed'`, [next]);
    expect(e.detail.problems).toEqual(["daily cap of 1 reached"]);
  });

  it("changing the periods is recorded with who and why", async () => {
    expect(await pgCode(human(`SELECT wf.sales_retention_set('ret-set', 30, 60, 'owner', '')`))).toBe("WF118");
    await periods("ret-set", 180, 365);
    const a = await one(`SELECT detail FROM wf.audit_log WHERE action = 'sales_retention_settings' AND subject = 'ret-set'`);
    expect(a.detail).toEqual({ no_reply_days: 180, replied_days: 365, by: "owner", note: "chosen in a test" });
  });
});

describe("migration 0034, down and up again", () => {
  it("rolls back with do-not-contact entries kept and the old guards on; applied again, the entries still block", async () => {
    const d = await freshDb();
    const main = db;
    db = d; // the helpers above work on this database for this test
    try {
      const id = await seed("ret-mig", "Mig Cafe", { days: 31, website: "https://mig.example" });
      await periods("ret-mig", 30, 30);
      await erase("ret-mig", id, (await erasePreview("ret-mig", id)).fingerprint);
      const versions = (await loadMigrations(MIGRATIONS)).map((m) => m.version);
      const steps = versions.length - versions.indexOf(31);
      const dnc = `SELECT kind, value_norm FROM wf.sales_do_not_contact WHERE project_id = 'ret-mig' ORDER BY kind`;
      const before = (await d.pool.query(dnc)).rows;
      expect(before.map((r) => r.kind)).toEqual(["business", "email", "phone"]);
      await migrateDown(d.pool, MIGRATIONS, steps);
      expect((await d.pool.query(dnc)).rows).toEqual(before);
      expect((await one(`SELECT to_regclass('wf.sales_deletions') AS t, to_regproc('wf.sales_retention_run') AS f`))).toEqual({ t: null, f: null });
      const back = await seed("ret-mig", "Mig Cafe", { days: 31, website: "https://mig.example" });
      expect(await pgCode(d.pool.query(`DELETE FROM wf.sales_lead_facts`))).toBe("WF115");
      expect(await pgCode(d.pool.query(`DELETE FROM wf.sales_drafts`))).toBe("WF115");
      await migrateUp(d.pool, MIGRATIONS);
      expect((await one(`SELECT wf._sales_blocked(l) AS b FROM wf.sales_leads l WHERE id = $1`, [back])).b).toBe(true);
      await periods("ret-mig", 30, 30);
      expect((await run("ret-mig", await preview("ret-mig"))).leads).toBe(1);
    } finally {
      db = main;
      await d.drop();
    }
  });
});
