import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateUp } from "../../src/db/migrate.ts";
import { DEPARTMENT_NAMES } from "../../src/workspace/owner-companies.ts";
import { asRole, freshDb, MIGRATIONS, pgCode, type TestDb } from "./helpers.ts";
import { calls, newHash } from "./workspace-helpers.ts";

/** Decisions 50 and 52, migration 0070: asking for access, and staying signed in on one's own device. Made-up data. */
let db: TestDb;
let api: ReturnType<typeof calls>;
type Who = { token: string; id: string; email: string; company: string };
let boss: Who, sam: Who, other: Who;

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const code = (p: Promise<unknown>) => pgCode(p);
const ask = (o: Partial<{ company: string; name: string; email: string; departments: string[] | null; message: string }> = {}) =>
  api.member("ws_access_ask", o.company ?? "Visitor Traders", o.name ?? "Vera Visitor", o.email ?? "vera@visitor.test", o.departments === undefined ? ["sales"] : o.departments, o.message ?? "Hello");
const requests = () => api.owner("ws_owner_access_list") as Promise<any[]>;
const clearRequests = () => rows(`DELETE FROM wf.ws_access_requests`);

/** A session as the site makes one at sign-in, then kept. */
async function kept(who: Who, device = "Firefox on Linux"): Promise<string> {
  const token = await api.signIn(who.company, who.email);
  expect(await api.member("ws_session_keep", token, device)).toBe(true);
  return token;
}
const age = (token: string, idle: string, old = idle) =>
  rows(`UPDATE wf.ws_sessions SET last_seen = clock_timestamp() - $2::interval, created_at = clock_timestamp() - $3::interval WHERE token_hash = $1`, [token, idle, old]);
const lives = async (token: string) => (await code(api.member("ws_me", token))) === "no-error";

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  boss = await api.company("acme");
  other = await api.company("beta");
  sam = await api.person(boss, "sam", ["sales"]);
});
afterAll(async () => db?.drop());

describe("who may do what with a request for access", () => {
  it("the site may only add, the owner reads, answers and deletes, and nobody has the table", async () => {
    await ask();
    for (const role of ["wf_member", "wf_human", "wf_worker", "wf_orchestrator", "wf_verifier", "wf_agent", "wf_runner", "wf_carrier"]) {
      expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT * FROM wf.ws_access_requests`))), role).toBe("42501");
      const may = await rows(`SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^_?ws_(owner_)?access' AND has_function_privilege($1, p.oid, 'EXECUTE') ORDER BY 1`, [role]);
      expect([role, may.map((r) => r.proname)]).toEqual([role, role === "wf_member" ? ["ws_access_ask"] : role === "wf_human" ? ["ws_owner_access_answer", "ws_owner_access_delete", "ws_owner_access_list", "ws_owner_access_sweep"] : []]);
    }
    const fns = await rows(`SELECT p.proname, p.prosecdef, p.proconfig, EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public
      FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^ws_((owner_)?access|session_keep|kept|keep_rule)'`);
    expect(fns.length).toBe(10);
    for (const f of fns) expect(f, f.proname).toMatchObject({ prosecdef: true, proconfig: ["search_path=pg_catalog, wf, pg_temp"], public: false });
    await clearRequests();
  });

  it("adding looks at no company, person or invite: the same answer for a name that exists and one that does not", async () => {
    const [{ src }] = await rows(`SELECT prosrc AS src FROM pg_proc WHERE oid = 'wf.ws_access_ask(text,text,text,text[],text)'::regprocedure`);
    expect(src).not.toMatch(/ws_companies|ws_users|ws_invites/);
    expect(await ask({ company: "Company acme", email: boss.email })).toBe("");
    expect(await ask({ company: "No Such Company", email: "nobody@nowhere.test" })).toBe("");
    expect(await ask({ company: "Company acme", email: boss.email })).toBe(""); // asked twice
    await clearRequests();
  });

  it("cleans a stranger's words and refuses what is not well formed", async () => {
    await ask({ company: "  Ev\u202eil\u200b Traders\n\tLtd  ", name: "Vera\u0007 V", email: " Vera@Visitor.TEST ", departments: ["sales", "sales", "hr"], message: "<script>x</script>\r\nsecond\u0001 line\u2066" });
    const [r] = await requests();
    expect(r).toMatchObject({ company: "Evil Traders Ltd", name: "Vera V", email: "vera@visitor.test", departments: ["hr", "sales"], message: "<script>x</script>\nsecond line", state: "waiting" });
    await clearRequests();
    expect(await ask({ departments: DEPARTMENT_NAMES.map(([s]) => s), message: "x".repeat(1000) })).toBe("");
    expect(await ask({ departments: [], message: "" })).toBe("");
    for (const bad of [{ company: "" }, { company: "\u200b " }, { company: "x".repeat(101) }, { name: "" }, { email: "not an address" }, { departments: ["secret_lab"] }, { departments: ["outcome"] }, { departments: null }, { message: "x".repeat(1001) }]) {
      expect(await code(ask(bad)), JSON.stringify(bad)).toBe("WF153");
    }
    await clearRequests();
  });

  it("takes 40 a day for the whole site, then says so until a day has passed", async () => {
    for (let i = 0; i < 40; i++) await ask({ email: `v${i}@visitor.test` });
    expect(await code(ask())).toBe("WF340");
    await rows(`UPDATE wf.ws_access_requests SET created_at = clock_timestamp() - interval '25 hours'`);
    expect(await ask()).toBe("");
    await clearRequests();
  });

  it("the owner answers and deletes; a request is gone after 90 days", async () => {
    await ask({ name: "One" });
    await ask({ name: "Two" });
    const [two, one] = await requests();
    expect([one.name, two.name]).toEqual(["One", "Two"]);
    await api.owner("ws_owner_access_answer", "owner", one.id, "not_now");
    expect((await requests()).map((r) => [r.name, r.state])).toEqual([["Two", "waiting"], ["One", "not_now"]]);
    expect(await code(api.owner("ws_owner_access_answer", "owner", two.id, "deleted"))).toBe("WF153");
    expect(await code(api.owner("ws_owner_access_answer", "", two.id, "added"))).toBe("WF153");
    expect(await code(api.owner("ws_owner_access_answer", "owner", boss.id, "added"))).toBe("WF151");
    await api.owner("ws_owner_access_delete", "owner", one.id);
    expect(await code(api.owner("ws_owner_access_delete", "owner", one.id))).toBe("WF151");
    await rows(`UPDATE wf.ws_access_requests SET created_at = clock_timestamp() - interval '90 days 1 minute'`);
    expect(await requests()).toEqual([]);
    expect(Number(await api.owner("ws_owner_access_sweep", "owner"))).toBe(1);
    expect(await rows(`SELECT 1 FROM wf.ws_access_requests`)).toEqual([]);
    // A new request also clears old ones, for a site whose console is not running.
    await ask();
    await rows(`UPDATE wf.ws_access_requests SET created_at = clock_timestamp() - interval '91 days'`);
    await ask();
    expect(await rows(`SELECT count(*)::int AS n FROM wf.ws_access_requests`)).toEqual([{ n: 1 }]);
    await clearRequests();
  });
});

describe("staying signed in on one's own device", () => {
  it("lasts 30 days at most and 7 days without use, and no longer", async () => {
    const token = await kept(sam);
    for (const [idle, old, want] of [["31 minutes", "31 minutes", true], ["6 days 23 hours", "9 days", true], ["1 minute", "29 days 23 hours", true], ["7 days 1 second", "8 days", false], ["1 minute", "30 days 1 second", false]] as const) {
      await age(token, idle, old);
      expect([idle, old, await lives(token)]).toEqual([idle, old, want]);
    }
  });

  it("is chosen only at sign-in, never for a shared computer, a backup code or a session that may only add a passkey", async () => {
    const late = await api.signIn("acme", sam.email);
    await age(late, "2 minutes");
    expect(await api.member("ws_session_keep", late, "x")).toBe(false);
    const shared = await api.signIn("acme", sam.email);
    await api.member("ws_session_share", shared);
    expect(await api.member("ws_session_keep", shared, "x")).toBe(false);
    for (const sql of [`SET via = 'code'`, `SET enrol_only = true`]) {
      const t = await api.signIn("acme", sam.email);
      await rows(`UPDATE wf.ws_sessions ${sql} WHERE token_hash = $1`, [t]);
      expect([sql, await api.member("ws_session_keep", t, "x")]).toEqual([sql, false]);
    }
    expect(await code(api.member("ws_session_keep", newHash(), "x"))).toBe("WF150");
    // Shared wins even if it is said afterwards.
    const both = await kept(sam);
    await api.member("ws_session_share", both);
    await age(both, "16 minutes");
    expect(await lives(both)).toBe(false);
  });

  it("is listed to its person only, and can be ended there", async () => {
    await rows(`UPDATE wf.ws_sessions SET revoked_at = now() WHERE kept`);
    const phone = await kept(sam, "Chrome on Android");
    const laptop = await kept(sam, "Firefox\u202e on\n Linux " + "x".repeat(90));
    const list = await api.member("ws_kept_list", laptop);
    expect(list.allowed).toBe(true);
    expect(list.devices.map((d: any) => [d.device.slice(0, 20), d.current]).sort()).toEqual([["Chrome on Android", false], ["Firefox on Linux xxx", true]]);
    expect(list.devices.every((d: any) => d.device.length <= 60)).toBe(true);
    expect(JSON.stringify(list)).not.toContain(phone);
    expect((await api.member("ws_kept_list", boss.token)).devices).toEqual([]);
    const id = list.devices.find((d: any) => !d.current).id;
    for (const who of [boss, other]) expect(await code(api.member("ws_kept_end", who.token, id))).toBe("WF151");
    expect(await api.member("ws_kept_end", laptop, id)).toBe(false);
    expect(await lives(phone)).toBe(false);
    expect(await code(api.member("ws_kept_end", laptop, id))).toBe("WF151");
    expect(await api.member("ws_kept_end", laptop, list.devices.find((d: any) => d.current).id)).toBe(true);
    expect(await lives(laptop)).toBe(false);
  });

  it("keeps ten devices at most", async () => {
    const first = await kept(sam, "first");
    for (let i = 0; i < 10; i++) await kept(sam, `d${i}`);
    expect(await lives(first)).toBe(false);
    expect((await api.member("ws_kept_list", await api.signIn("acme", sam.email))).devices.length).toBe(10);
  });

  it("ends at a password change elsewhere, sign out everywhere, sign out, disabling and a closed company", async () => {
    const c = await api.company("endco");
    const p = await api.person(c, "pat", ["sales"]);
    const fresh = () => kept(p);
    let token = await fresh();
    const hash = await api.member("ws_my_password_hash", p.token);
    await api.member("ws_change_password", p.token, hash, "scrypt$new$one");
    expect(await lives(token)).toBe(false);
    token = await fresh();
    await api.member("ws_session_end", token);
    expect(await lives(token)).toBe(false);
    token = await fresh();
    await api.member("ws_session_end_all", await api.signIn("endco", p.email));
    expect(await lives(token)).toBe(false);
    token = await fresh();
    await api.confirmed(c.token, "user_disable", p.id);
    await api.member("ws_disable_user", c.token, p.id);
    expect(await lives(token)).toBe(false);
    await api.member("ws_enable_user", c.token, p.id);
    expect(await lives(token)).toBe(false);
    token = await fresh();
    await api.owner("ws_owner_disable_company", "owner", "endco");
    expect(await lives(token)).toBe(false);
    await api.owner("ws_owner_enable_company", "owner", "endco");
    expect(await lives(token)).toBe(false);
  });

  it("a company admin can forbid it: kept devices end, and new sign-ins are ordinary", async () => {
    const c = await api.company("strict");
    const p = await api.person(c, "pat", ["sales"]);
    const token = await kept(p);
    expect(await api.member("ws_keep_rule", c.token)).toBe(true);
    expect(await code(api.member("ws_keep_rule", p.token))).toBe("WF152");
    expect(await code(api.member("ws_keep_rule_set", p.token, false))).toBe("WF152");
    await api.member("ws_keep_rule_set", c.token, false);
    expect(await code(api.member("ws_keep_rule_set", c.token, false))).toBe("WF158");
    expect(await code(api.member("ws_keep_rule_set", c.token, null))).toBe("WF153");
    expect(await lives(token)).toBe(false);
    const next = await api.signIn("strict", p.email);
    expect(await api.member("ws_session_keep", next, "x")).toBe(false);
    expect((await api.member("ws_kept_list", next)).allowed).toBe(false);
    // Even a row that still says kept is held to the ordinary times.
    await rows(`UPDATE wf.ws_sessions SET kept = true, kept_id = gen_random_uuid() WHERE token_hash = $1`, [next]);
    await age(next, "31 minutes");
    expect(await lives(next)).toBe(false);
    expect(await api.member("ws_keep_rule", c.token)).toBe(false);
    const changes = await api.member("ws_list_changes", c.token, null);
    expect(JSON.stringify(changes)).toContain("Staying signed in: not allowed");
    // The sign-in rule about passkeys is untouched.
    expect((await api.member("ws_signin_rules_get", c.token)).rule).toBe("either");
    await api.member("ws_keep_rule_set", c.token, true);
    expect(await api.member("ws_keep_rule", c.token)).toBe(true);
    expect(await lives(token)).toBe(false);
  });

  it("never counts as a confirmation: that still comes from the person, at most 5 minutes old", async () => {
    const token = await kept(boss);
    await age(token, "31 minutes", "2 days");
    const key = () => api.member("ws_passkey_may_add", token);
    expect(await code(key())).toBe("WF245");
    await api.confirmed(token, "device_add");
    expect(await code(key())).toBe("no-error");
    await rows(`UPDATE wf.ws_fresh SET made_at = now() - interval '6 minutes' WHERE binding = $1`, [token]);
    expect(await code(key())).toBe("WF245");
  });

  it("the town's feed still keeps no session alive", async () => {
    const token = await kept(sam);
    await age(token, "6 days", "6 days");
    await api.member("ws_town", token);
    expect(await rows(`SELECT last_seen < now() - interval '5 days' AS old FROM wf.ws_sessions WHERE token_hash = $1`, [token])).toEqual([{ old: true }]);
    await age(token, "7 days 1 minute", "8 days");
    expect(await code(api.member("ws_town", token))).toBe("WF150");
  });
});

describe("ordinary and shared sessions behave exactly as before", () => {
  const CASES = ["1 minute", "14 minutes 59 seconds", "15 minutes 1 second", "29 minutes 59 seconds", "30 minutes 1 second", "7 hours 59 minutes", "8 hours 1 second", "6 days", "29 days"];
  async function table(d: TestDb): Promise<string[]> {
    const x = calls(d.pool);
    const c = await x.company(`same${newHash().slice(0, 6)}`);
    const out: string[] = [];
    for (const shared of [false, true]) {
      for (const idle of CASES) {
        for (const old of CASES) {
          const t = await x.signIn(c.company, c.email);
          if (shared) await x.member("ws_session_share", t);
          await d.pool.query(`UPDATE wf.ws_sessions SET last_seen = clock_timestamp() - $2::interval, created_at = clock_timestamp() - $3::interval WHERE token_hash = $1`, [t, idle, old]);
          out.push(`${shared} ${idle} / ${old}: ${(await pgCode(x.member("ws_me", t))) .replace("no-error", "in")}`);
        }
      }
    }
    return out;
  }
  it("at every age and pause, before 0070 and after it", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      const front = (await loadMigrations(MIGRATIONS)).find((m) => m.name === "front")!.version;
      await migrateUp(d.pool, resolve(MIGRATIONS), front - 1);
      const before = await table(d);
      await migrateUp(d.pool, resolve(MIGRATIONS));
      expect(await table(d)).toEqual(before);
      expect(before.filter((l) => l.endsWith("in")).length).toBeGreaterThan(20);
    } finally {
      await d.drop();
    }
  });
});
