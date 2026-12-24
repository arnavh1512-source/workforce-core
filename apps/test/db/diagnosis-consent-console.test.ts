import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { diagnosisPages } from "../../../domains/diagnosis/src/console/pages.ts";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { domainPages } from "../../pages.ts";

/** ADR-0041 in the console: consent, retention and erasure. Synthetic data only. */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../../domains/shopify-bi/clients/demo.json"), "utf8"));
const PHONE = "9876543210", HOSTILE = "<script>alert('c')</script>";
const TERMS = { action: "record", agreedBy: `Asha, owner ${PHONE}`, evidence: `signed letter ${HOSTILE}`, storing: "yes", ai: "no", providerDays: "0", recordsMonths: "1", reportsMonths: "240" };
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, base: string, n = 0;

beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-consent-console-"));
  const clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "con-a", name: "A" });
  await writeFile(join(dir, "con-a.json"), JSON.stringify(clients.get("con-a")));
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(db.pool, { clients: () => ["con-a", "con-b", "con-c", "con-d", "con-e"] }) });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const login = async () => { const c = new ConsoleClient(base); expect(await c.login("owner", PW)).toBe(303); return c; };
const post = async (c: ConsoleClient, path: string, fields: Record<string, string>) => { await c.get(path); return c.post(path, fields); };
const one = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows[0];
const count = async (t: string, p: string) => (await one(`SELECT count(*)::int AS n FROM wf.diag_${t} WHERE project_id = $1`, [p])).n as number;
const audited = async (action: string, p: string) => (await db.pool.query(`SELECT detail FROM wf.audit_log WHERE action = $1 AND subject = $2`, [`console:${action}`, p])).rows;
const csv = () => ({ name: `t${++n}.csv`, type: "text/csv", data: `Date,Narration,Amount\n05/11/2026,Row ${n},10.00` });
const upload = async (c: ConsoleClient, client: string) => {
  const page = await c.get(`/diagnosis/upload/${client}`);
  const r = await c.upload(`/diagnosis/upload/${client}`, { tool: "read_bank_statement", dateOrder: "dmy" }, csv());
  return { page: page.text, token: /action="\/diagnosis\/confirm\/([0-9a-f]{32})"/.exec(r.text)?.[1] ?? "" };
};
async function oldFile(p: string, name = "old.csv", rows = 2): Promise<number[]> {
  const s = (await one(`INSERT INTO wf.diag_sources (project_id, tool, file_name, sha256, bytes, rows_read, imported_by, imported_at) VALUES ($1, 'read_bank_statement', $2, $3, 1, 1, 'test', '2015-01-01') RETURNING id`, [p, name, String(++n).padStart(64, "0")])).id;
  return (await db.pool.query(`INSERT INTO wf.diag_records (project_id, source_id, row_no, type, data) SELECT $1, $2, g, 'review', '{"text":"zebra"}' FROM generate_series(1, $3::int) g RETURNING id`, [p, s, rows])).rows.map((r) => Number(r.id));
}
const hidden = (text: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(text)![1]!;

describe("Diagnosis consent and deletion in the console", () => {
  it("both pages need a login and a known client; both forms need the CSRF token; a page load changes nothing", async () => {
    const out = new ConsoleClient(base);
    for (const p of ["/diagnosis/consent/con-a", "/diagnosis/deletion/con-a"]) {
      expect((await out.get(p)).headers.get("location")).toBe("/login");
      expect((await out.post(p, TERMS, { csrf: "x" })).status).toBe(401);
    }
    const c = await login();
    for (const [p, f] of [["/diagnosis/consent/con-a", TERMS], ["/diagnosis/deletion/con-a", { action: "erase", reason: "x", typed: "con-a" }]] as const) {
      expect((await c.get(p)).status).toBe(200);
      expect((await c.post(p, f, { csrf: "bad" })).status).toBe(403);
      expect((await c.get(p.replace("con-a", "nobody"))).status).toBe(404);
      expect((await c.post(p.replace("con-a", "nobody"), f)).status).toBe(404);
    }
    expect([await count("consents", "con-a"), await count("deletions", "con-a")]).toEqual([0, 0]);
  });

  it("without consent the client and upload pages warn; recording it needs every choice; the text is masked and escaped; withdrawing deletes nothing", async () => {
    const c = await login(), at = "/diagnosis/consent/con-b";
    await oldFile("con-b");
    for (const p of ["/diagnosis?client=con-b", "/diagnosis/upload/con-b"]) expect((await c.get(p)).text, p).toContain("No consent covers storing");
    for (const f of ["storing", "ai", "providerDays", "recordsMonths", "reportsMonths", "agreedBy", "evidence"]) expect((await post(c, at, { ...TERMS, [f]: "" })).status, f).toBe(400);
    for (const bad of [{ recordsMonths: "0" }, { recordsMonths: "1.5" }, { providerDays: "-1" }, { storing: "maybe" }, { action: "delete" }, { evidence: "x".repeat(301) }]) expect((await post(c, at, { ...TERMS, ...bad })).status, JSON.stringify(bad)).toBe(400);
    expect((await post(c, at, { ...TERMS, action: "withdraw" })).status).toBe(409);
    expect(await count("consents", "con-b")).toBe(0);

    const ok = await post(c, at, TERMS);
    expect([ok.status, ok.headers.get("location")]).toEqual([303, at]);
    expect((await one(`SELECT agreed_by, covers_ai, keep_records_months AS m, recorded_by FROM wf.diag_consents WHERE project_id = 'con-b'`))).toEqual({ agreed_by: "Asha, owner XXXXXX3210", covers_ai: false, m: 1, recorded_by: "owner" });
    const page = (await c.get(at)).text;
    expect(page).toContain("signed letter");
    expect(page).not.toContain("<script");
    expect(page).not.toContain(PHONE);
    expect(page).toContain("claude-opus-5-6: needs 30 days");
    expect(page).toContain("Withdrawing deletes nothing");
    expect((await c.get("/diagnosis/consent/con-a")).text).not.toContain("Asha"); // another client's is never shown
    for (const p of ["/diagnosis?client=con-b", "/diagnosis/upload/con-b"]) expect((await c.get(p)).text, p).not.toContain("No consent covers storing");

    expect((await post(c, at, { action: "withdraw", agreedBy: "Asha", evidence: "phone" })).status).toBe(303);
    expect((await c.get("/diagnosis?client=con-b")).text).toContain("consent was withdrawn on");
    expect(await count("records", "con-b")).toBe(2);
    const log = [...(await audited("diagnosis_consent_record", "con-b")), ...(await audited("diagnosis_consent_withdraw", "con-b"))];
    expect(log).toHaveLength(2);
    expect(JSON.stringify(log)).not.toContain("Asha");
  });

  it("observe stores and says so in the audit log; enforce refuses the same button until consent is recorded", async () => {
    const c = await login();
    const first = await upload(c, "con-c");
    expect(first.page).toContain("noted in the audit log");
    expect((await c.post(`/diagnosis/confirm/${first.token}`, { client: "con-c" })).status).toBe(303);
    expect((await audited("diagnosis_import", "con-c"))[0].detail.consentProblems).toBe(1);
    const mode = (m: string) => asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.set_gate_mode('diagnosis_consent_recorded', $1, 'test')`, [m]));
    await mode("enforce");
    try {
      const p = await upload(c, "con-c");
      expect(p.page).toContain("Files cannot be stored until it is recorded");
      const no = await c.post(`/diagnosis/confirm/${p.token}`, { client: "con-c" });
      expect(no.status).toBe(409);
      expect(no.text).toContain("Nothing was stored: consent: no consent is recorded");
      expect(await count("sources", "con-c")).toBe(1);
      expect(await audited("diagnosis_import_refused", "con-c")).toHaveLength(1);
      await post(c, "/diagnosis/consent/con-c", TERMS);
      expect((await c.post(`/diagnosis/confirm/${p.token}`, { client: "con-c" })).status).toBe(303);
      expect(await count("sources", "con-c")).toBe(2);
    } finally {
      await mode("observe");
    }
  });

  it("retention: the page shows what is due, deletes that with a reason, and the evidence says when the records went", async () => {
    const c = await login(), at = "/diagnosis/deletion/con-d", id = randomUUID(), run = randomUUID(), other = randomUUID();
    const old = await oldFile("con-d", "old.csv", 3);
    await oldFile("con-a", "secret-a.csv");
    const fresh = Number((await one(`WITH s AS (INSERT INTO wf.diag_sources (project_id, tool, file_name, sha256, bytes, rows_read, imported_by) VALUES ('con-d', 'read_bank_statement', 'new.csv', repeat('f', 64), 1, 1, 'test') RETURNING id) INSERT INTO wf.diag_records (project_id, source_id, row_no, type, data) SELECT 'con-d', id, 7, 'review', '{"text":"fresh"}' FROM s RETURNING id`)).id);
    const fig = (key: string, recordIds: number[]) => ({ key, label: key, value: 25_000_000, unit: "paise", recordIds });
    for (const [rid, figs] of [[id, [fig("all_old", old), fig("mixed", [...old, fresh])]], [other, [fig("ghost", [999_999])]]] as const) await db.pool.query(`INSERT INTO wf.diag_results (id, project_id, run_id, tool, content) VALUES ($1, 'con-d', $2, 'compute_cash_runway', $3)`, [rid, run, JSON.stringify({ figures: figs })]);
    expect((await c.get(at)).text).toContain("No retention periods have been recorded");
    await post(c, "/diagnosis/consent/con-d", TERMS);
    const page = (await c.get(at)).text;
    expect(page).toContain("Records are kept 1 months after import");
    expect(page).toContain("Delete what is due: 1 sources, 3 records");
    expect(page).toContain("database backups");
    const form = { action: "retention", asOf: hidden(page, "asOf"), mark: hidden(page, "mark"), reason: `period over ${PHONE}` };
    expect((await c.post(at, { ...form, reason: "" })).status).toBe(400);
    expect((await c.post(at, { ...form, asOf: "yesterday" })).status).toBe(400);
    const stale = await c.post(at, { ...form, mark: "0".repeat(32) });
    expect([stale.status, stale.text.includes("Nothing was deleted: what is due has changed")]).toEqual([409, true]);
    expect(await count("records", "con-d")).toBe(4);
    expect((await c.post(at, form)).status).toBe(303);
    expect([await count("sources", "con-d"), await count("records", "con-d"), await count("records", "con-a")]).toEqual([1, 1, 2]);
    expect(await audited("diagnosis_delete_retention", "con-d")).toHaveLength(1);
    const after = (await c.get(at)).text;
    expect(after).toContain("Nothing is due");
    expect(after).toContain("retention period");
    expect(after).not.toContain(PHONE);

    const today = (await one(`SELECT to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d FROM wf.diag_deletions WHERE project_id = 'con-d'`)).d;
    const gone = await c.get(`/diagnosis/evidence/con-d/${id}?key=all_old`);
    expect(gone.status).toBe(200);
    expect(gone.text).toContain("₹2,50,000.00"); // the stored figure stays
    expect(gone.text).toContain(`Source records deleted under the retention period on ${today}: 3 of 3`);
    expect(gone.text).not.toContain("not among this client");
    expect(gone.text).not.toContain("zebra");
    const mixed = (await c.get(`/diagnosis/evidence/con-d/${id}?key=mixed`)).text;
    expect(mixed).toContain("3 of 4");
    expect(mixed).toContain("fresh");
    // A record that was never this client's is still called that, not "deleted".
    const ghost = (await c.get(`/diagnosis/evidence/con-d/${other}?key=ghost`)).text;
    expect(ghost).toContain("not among this company");
    expect(ghost).not.toContain("deleted under");
  });

  it("a report made without covering consent says so", async () => {
    const c = await login();
    const make = async (consent: string[]) => (await one(`INSERT INTO wf.diag_reports (project_id, run_id, kind, version, content, trust) SELECT 'con-a', gen_random_uuid(), 'one_off', COALESCE(max(version), 0) + 1, $1, 'untrusted' FROM wf.diag_reports WHERE project_id = 'con-a' RETURNING id`, [JSON.stringify({ intake: { consent } })])).id;
    const p = (await c.get(`/diagnosis/reports/${await make(["no consent is recorded for this client"])}`)).text;
    expect(p).toContain("This run was not covered by the company's consent");
    expect(p).toContain("no consent is recorded for this client");
    expect((await c.get(`/diagnosis/reports/${await make([])}`)).text).not.toContain("was not covered");
  });

  it("erasing needs the id typed again, removes the client's rows and its waiting uploads, and leaves the log and other clients", async () => {
    const c = await login(), at = "/diagnosis/deletion/con-e";
    await oldFile("con-e"); await oldFile("con-a");
    const others = await count("records", "con-a");
    const mine = await upload(c, "con-e"), theirs = await upload(c, "con-a");
    const wrong = await post(c, at, { action: "erase", reason: "asked", typed: "con-a" });
    expect([wrong.status, await count("records", "con-e")]).toEqual([409, 2]);
    expect((await post(c, at, { action: "erase", reason: "asked", typed: "con-e" })).status).toBe(303);
    expect([await count("sources", "con-e"), await count("records", "con-e"), await count("records", "con-a")]).toEqual([0, 0, others]);
    expect((await c.post(`/diagnosis/confirm/${mine.token}`, { client: "con-e" })).status).toBe(410);
    expect((await c.post(`/diagnosis/confirm/${theirs.token}`, { client: "con-a" })).status).toBe(303);
    const page = (await c.get(at)).text;
    expect(page).toContain("Nothing is stored for this company");
    expect(page).toContain("whole company");
    expect((await c.get("/diagnosis/deletion/con-a")).text).not.toContain("asked"); // another client's log is never shown
    expect(await audited("diagnosis_delete_erase", "con-e")).toHaveLength(1);
    // Without a client list, an erased client's log and a client with only reports left can still be opened.
    const p = diagnosisPages(db.pool).routes.find((r) => r.method === "GET" && r.path.test("/diagnosis"))!;
    let text = "";
    await p.handler({ url: new URL("http://x/diagnosis?client=con-e"), params: [], operator: "owner", csrf: "x", page: (_t, body) => void (text = body.value), redirect: () => {}, json: () => {}, form: async () => null, multipart: async () => null, audit: async () => {} });
    expect(text).toContain("/diagnosis/deletion/con-e");
  });
});
