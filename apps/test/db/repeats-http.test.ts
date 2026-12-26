import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls, files } from "../../../test/db/workspace-helpers.ts";

/** Repeated work over HTTP (ADR-0087): the card where it shows, the plan, the press. Made-up data only. */
const PW = "a long test password";
const Q = "Which <b>customers</b> have not paid?";
let db: TestDb, pool: pg.Pool, site: WorkspaceServer, base: string, dir: string;
let api: ReturnType<typeof calls>;
type Person = { cookie: string; csrf: string; id: string; token: string };
let boss: Person, meera: Person, sam: Person;

async function enter(email: string): Promise<Person> {
  const token = `raw-${email}-${"x".repeat(30)}`;
  const [u] = await api.lookup("acme", email);
  await api.member("ws_session_create", u!.user_id, u!.password_hash, tokenHash(token), "c".repeat(43));
  return { cookie: `wfw_session=${token}`, csrf: "c".repeat(43), id: u!.user_id!, token: tokenHash(token) };
}
const get = async (who: Person, path: string) => {
  const r = await fetch(base + path, { headers: { cookie: who.cookie }, redirect: "manual" });
  return { status: r.status, text: await r.text() };
};
const post = async (who: Person, path: string, fields: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method: "POST", redirect: "manual", headers: { cookie: who.cookie }, body: new URLSearchParams({ _csrf: who.csrf, ...fields }) });
  return { status: r.status, text: await r.text(), to: r.headers.get("location") };
};

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
  pool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-repeats-"));
  createKeyFile(join(dir, "master.key"));
  site = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key") });
  base = `http://127.0.0.1:${await site.listen(0, "127.0.0.1")}`;
  const hash = await hashPassword(PW);
  await api.owner("ws_owner_create_company", "owner", "acme", "Acme");
  await api.owner("ws_owner_invite_admin", "owner", "acme", "boss@acme.test", "Boss", tokenHash("boss"));
  await api.member("ws_invite_accept", tokenHash("boss"), hash);
  boss = await enter("boss@acme.test");
  for (const [name, departments] of [["meera", ["finance"]], ["sam", ["finance"]]] as const) {
    await api.member("ws_invite_user", boss.token, `${name}@acme.test`, name, departments, false, tokenHash(name));
    await api.member("ws_invite_accept", tokenHash(name), hash);
  }
  meera = await enter("meera@acme.test");
  sam = await enter("sam@acme.test");
  const file = await files(api).add(meera.token, "finance", "payments.xlsx");
  await db.pool.query(`UPDATE wf.ws_files SET added_at = clock_timestamp() - interval '30 days' WHERE id = $1`, [file]);
  for (const days of [21, 14, 7, 1]) {
    const ask = (await api.member("ws_ask_role", meera.token, "finance", Q)) as string;
    await db.pool.query(`UPDATE wf.ws_asks SET state = 'done', created_at = clock_timestamp() - $2 * interval '1 day' WHERE id = $1`, [ask, days]);
    await db.pool.query(`UPDATE wf.ws_jobs SET state = 'done' WHERE ask_id = $1`, [ask]);
    const e = (await db.pool.query(`INSERT INTO wf.ws_errands (company, maker, ref, department, state) VALUES ('acme', 'ask', $1, 'finance', 'delivered') RETURNING id`, [`${ask}/0`])).rows[0].id;
    await db.pool.query(
      `INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at, status, opened_at)
       VALUES ('acme', 'finance', $1, false, 'list', 'Not paid', 'Five.', 's', 'n', '[{"label": "payments.xlsx"}]', '[]', 'a', 'entry', now(), 'accepted', now())`, [e]);
  }
});
afterAll(async () => {
  await site?.close();
  await pool?.end();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("the card", () => {
  let id: string;
  it("is on the desk, What's new and the department's page, for the person who repeats and nobody else", async () => {
    for (const path of ["/", "/news", "/d/finance", "/repeats"]) {
      const { status, text } = await get(meera, path);
      expect([path, status, text.includes("You asked for this 4 times.")]).toEqual([path, 200, true]);
      expect(text).toContain("Which &lt;b&gt;customers&lt;/b&gt; have not paid?");
      expect(text).not.toMatch(/automat|workflow|AI-powered/i);
    }
    expect((await get(meera, "/news")).text).toContain(">Open Repeated work<");
    for (const who of [boss, sam]) for (const path of ["/", "/news", "/d/finance", "/repeats"]) expect((await get(who, path)).text).not.toContain("You asked for this");
    id = /href="\/repeats\/([0-9a-f-]{36})"/.exec((await get(meera, "/")).text)![1]!;
    for (const who of [boss, sam]) {
      expect((await get(who, `/repeats/${id}`)).status).toBe(404);
      for (const what of ["take", "never", "stop", "now"]) expect([what, [404, 409].includes((await post(who, `/repeats/${id}/${what}`)).status)]).toEqual([what, true]);
    }
    const admins = (await get(boss, "/repeats")).text;
    expect(admins).toContain("Numbers only: not who repeats what.");
    expect(admins).not.toMatch(/meera|customers/i);
  });

  it("asks the three questions, shows the whole plan, and takes over only when they allow", async () => {
    let page = (await get(meera, `/repeats/${id}`)).text;
    expect(page).toContain("Three questions first");
    for (const part of ["The job", "Starts", "Takes in", "Steps", "Gives back", "Who says yes", "How it is checked", "If it is wrong", "When it stops", "Still missing"]) expect(page).toContain(`<dt>${part}</dt>`);
    expect(page).toContain("Missing</span>");
    expect(page).not.toContain("Let the agent take it over");
    expect((await post(meera, `/repeats/${id}/take`)).status).toBe(409);
    await post(meera, `/repeats/${id}/answer`, { needed: "yes", quick: "no", cheap: "unsure" });
    page = (await get(meera, `/repeats/${id}`)).text;
    expect(page).toContain("By hand a few more times first");
    expect(page).not.toContain("Let the agent take it over");
    await post(meera, `/repeats/${id}/answer`, { needed: "yes", quick: "yes", cheap: "yes" });
    page = (await get(meera, `/repeats/${id}`)).text;
    expect(page).toContain("Let the agent take it over");
    expect(page).toMatch(/It uses your company(&#39;|')s AI key, about \d+ times a month|about once a month|only when you press/);
    expect(page).toContain("people in Finance see it");
    expect((await post(meera, `/repeats/${id}/take`)).to).toBe(`/repeats/${id}`);
    expect((await get(meera, `/repeats/${id}`)).text).toContain("has taken this over");
  });

  it("is a standing job on the department's page, with \"Do it now\" and \"Stop\", and a line in Changes", async () => {
    const own = (await get(meera, "/d/finance")).text;
    expect(own).toContain("Jobs the agent has taken over");
    expect(own).toContain("Do it now");
    const colleague = (await get(sam, "/d/finance")).text;
    expect(colleague).toContain("Jobs the agent has taken over");
    expect(colleague).not.toContain(`/repeats/${id}/stop`);
    expect((await post(sam, `/repeats/${id}/stop`)).status).toBe(403);
    expect((await get(boss, "/changes")).text).toContain("Let an agent take a regular job over");
    expect((await post(meera, `/repeats/${id}/now`)).status).toBe(303);
    expect((await get(meera, "/d/finance")).text).toContain("Working on it now");
    expect((await post(boss, `/repeats/${id}/stop`)).status).toBe(303);
    expect((await get(meera, "/repeats")).text).toContain("An admin stopped it.");
  });

  it("can be switched off by the person and by an admin, and needs the form's own token", async () => {
    expect((await post(meera, "/repeats/off")).status).toBe(303);
    expect((await get(meera, "/repeats")).text).toContain("You switched these suggestions off.");
    expect((await post(meera, "/repeats/on")).status).toBe(303);
    expect((await post(meera, "/repeats/company/off")).status).toBe(403);
    expect((await post(boss, "/repeats/company/off")).status).toBe(303);
    expect((await get(meera, "/repeats")).text).toContain("A company admin switched these suggestions off for everyone.");
    expect((await post(meera, "/repeats/on", { _csrf: "x" })).status).toBe(403);
  });
});
