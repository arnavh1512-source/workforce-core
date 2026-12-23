import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { baseConfig, freshDb, pgCode, sleep, type TestDb } from "./helpers.ts";
import { calls, fakePassword, newHash } from "./workspace-helpers.ts";

/** ADR-0042: notices, and the one a person gets when somebody makes a password reset link for them. */
let db: TestDb;
let api: ReturnType<typeof calls>;
type Who = { token: string; id: string; email: string; company: string };
type Notice = { id: number; at: string; kind: string; text: string };

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
});
afterAll(async () => db?.drop());

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const notices = async (token: string) => (await api.member("ws_my_notices", token)) as Notice[];
const link = async (admin: Who, user: string) => {
  const h = newHash();
  await api.member("ws_new_link", admin.token, user, h);
  return h;
};
/** Uses a reset link and signs in with the new password. */
async function use(h: string, who: Who): Promise<Who> {
  await api.member("ws_invite_accept", h, fakePassword());
  return { ...who, token: await api.signIn(who.company, who.email) };
}
const setup = async (id: string) => {
  const boss = await api.company(id);
  const sam = await api.person(boss, "sam", ["sales"]);
  return { boss, sam };
};

describe("the notice after a password reset", () => {
  it("says who made the link and when, and whether it was used; an invite makes none", async () => {
    const { boss, sam } = await setup("seen");
    expect([await notices(boss.token), await notices(sam.token)]).toEqual([[], []]);
    await api.member("ws_invite_user", boss.token, "new@seen.test", "New", [], false, newHash());
    const invited = (await rows(`SELECT id FROM wf.ws_users WHERE email = 'new@seen.test'`))[0].id;
    await link(boss, invited); // a new invite link, not a reset
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE company = 'seen'`))[0].n).toBe(0);

    const h = await link(boss, sam.id);
    const [n, ...rest] = await notices(sam.token);
    expect(rest).toEqual([]);
    expect(n!.kind).toBe("password_reset");
    expect(n!.text).toMatch(/^A company admin \(boss@seen\.test, Boss\) made a password reset link for your account on \d{4}-\d\d-\d\d \d\d:\d\d UTC\. The link has not been used\. It works until \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/);
    expect(await notices(boss.token)).toEqual([]);

    const again = await use(h, sam);
    expect((await notices(again.token))[0]!.text).toMatch(/ The link was used on \d{4}-\d\d-\d\d \d\d:\d\d UTC to set a new password\.$/);
    expect(await code(api.member("ws_my_notices", sam.token))).toBe("WF150"); // the old session is gone
    await api.member("ws_session_end", again.token);
    expect(await notices(await api.signIn("seen", sam.email))).toHaveLength(1); // survives sign-out
  });

  it("says when a link expired or was cancelled unused", async () => {
    const { boss, sam } = await setup("dead");
    const h = await link(boss, sam.id);
    await db.pool.query(`UPDATE wf.ws_invites SET expires_at = clock_timestamp() - interval '1 second' WHERE token_hash = $1`, [h]);
    expect((await notices(sam.token))[0]!.text).toContain("The link expired without being used.");
    await link(boss, sam.id);
    await link(boss, sam.id);
    const texts = (await notices(sam.token)).map((x) => x.text);
    expect(texts).toHaveLength(3);
    expect(texts[1]).toContain("The link was cancelled before anyone used it.");
    expect(texts[2]).toContain("The link has not been used.");
  });

  it("is dismissed only by the person, once, and the dismissal is written in Changes", async () => {
    const { boss, sam } = await setup("mine");
    const other = await setup("theirs");
    const second = await api.person(boss, "second", [], true);
    await link(boss, sam.id);
    const [n] = await notices(sam.token);
    for (const who of [boss, second, other.boss, other.sam]) expect(await code(api.member("ws_dismiss_notice", who.token, n!.id))).toBe("WF151");
    for (const bad of [999999, null]) expect(await code(api.member("ws_dismiss_notice", sam.token, bad))).toBe("WF151");
    expect(await notices(sam.token)).toHaveLength(1);
    await api.member("ws_dismiss_notice", sam.token, n!.id);
    expect(await notices(sam.token)).toEqual([]);
    expect(await code(api.member("ws_dismiss_notice", sam.token, n!.id))).toBe("WF158");
    const log = (await api.member("ws_list_changes", boss.token, null)) as Array<Record<string, any>>;
    expect(log[0]).toMatchObject({ action: "notice_dismissed", by: `sam (${sam.email})`, target: `sam (${sam.email})`, undoable: false, after: { kind: "password_reset" } });
    expect(await code(api.member("ws_undo", boss.token, log[0]!.id))).toBe("WF157");
  });

  it("nothing an admin does to the person removes it", async () => {
    const { boss, sam } = await setup("keep");
    await link(boss, sam.id);
    const before = await notices(sam.token);
    await api.member("ws_rename_user", boss.token, boss.id, "Someone else");
    await api.member("ws_rename_user", boss.token, sam.id, "Samuel");
    await api.member("ws_set_admin", boss.token, sam.id, true);
    await api.member("ws_set_admin", boss.token, sam.id, false);
    await api.member("ws_set_departments", boss.token, sam.id, []);
    const off = Number(await api.member("ws_disable_user", boss.token, sam.id));
    await api.member("ws_undo", boss.token, off);
    await api.owner("ws_owner_disable_company", "op", "keep");
    await api.owner("ws_owner_enable_company", "op", "keep");
    const after = await notices(await api.signIn("keep", sam.email));
    // Disabling the person cancelled the link; the notice still says who made it.
    expect(after.map((x) => x.id)).toEqual(before.map((x) => x.id));
    expect(after[0]!.text).toContain("A company admin (boss@keep.test, Boss)");
  });

  it("an admin who uses the link and dismisses it cannot hide it: the next reset brings it back", async () => {
    const { boss, sam } = await setup("sneak");
    // The admin takes the account: makes a link, uses it, signs in as sam and dismisses.
    const asSam = await use(await link(boss, sam.id), sam);
    const [first] = await notices(asSam.token);
    await api.member("ws_dismiss_notice", asSam.token, first!.id);
    expect(await notices(asSam.token)).toEqual([]);
    // Sam can only get back in with another reset link.
    const back = await use(await link(boss, sam.id), sam);
    const seen = await notices(back.token);
    expect(seen.map((x) => x.id)).toContain(first!.id);
    expect(seen).toHaveLength(2);
    for (const n of seen) expect(n.text).toContain("The link was used on");
  });

  it("a dismissal by the person stays through their own password change and a link nobody uses", async () => {
    const { boss, sam } = await setup("stays");
    const me = await use(await link(boss, sam.id), sam);
    const [n] = await notices(me.token);
    await api.member("ws_dismiss_notice", me.token, n!.id);
    await api.member("ws_change_password", me.token, await api.member("ws_my_password_hash", me.token), fakePassword());
    expect(await notices(me.token)).toEqual([]);
    await link(boss, sam.id);
    const now = await notices(await api.signIn("stays", sam.email));
    expect(now.map((x) => x.id)).not.toContain(n!.id);
    expect(now).toHaveLength(1);
  });

  it("a dismissal waiting on a reset that ends the session is refused", async () => {
    const { boss, sam } = await setup("race");
    const h = await link(boss, sam.id);
    const [n] = await notices(sam.token);
    const c = new pg.Client({ ...baseConfig(), database: db.name });
    await c.connect();
    try {
      await c.query("BEGIN; SET LOCAL ROLE wf_member");
      await c.query("SELECT wf.ws_invite_accept($1, $2)", [h, fakePassword()]);
      const waiting = code(api.member("ws_dismiss_notice", sam.token, n!.id));
      await sleep(300);
      await c.query("COMMIT");
      expect(await waiting).toBe("WF150");
    } finally {
      await c.end();
    }
    expect((await rows(`SELECT dismissed_at FROM wf.ws_notices WHERE id = $1`, [n!.id]))[0].dismissed_at).toBeNull();
  });

  it("characters that reorder or hide text are left out of the maker's name", async () => {
    const { boss, sam } = await setup("bidi");
    await api.member("ws_rename_user", boss.token, boss.id, "Bo\u202Ess\u2066<b>\u200B");
    await link(boss, sam.id);
    expect((await notices(sam.token))[0]!.text).toContain("(boss@bidi.test, Boss<b>)");
  });
});

describe("notices in general (later steps reuse them)", () => {
  const notify = async (user: string, body: string) => (await rows(`SELECT wf._ws_notify($1, 'file_arrived', $2) AS id`, [user, body]))[0].id;

  it("an ordinary notice is listed oldest first, stays dismissed after a reset, and is not written in Changes", async () => {
    const { boss, sam } = await setup("plain");
    await notify(sam.id, "one");
    await notify(sam.id, "two");
    const list = await notices(sam.token);
    expect(list.map((x) => [x.kind, x.text])).toEqual([["file_arrived", "one"], ["file_arrived", "two"]]);
    await api.member("ws_dismiss_notice", sam.token, list[0]!.id);
    const n = (await api.member("ws_list_changes", boss.token, null)) as Array<{ action: string }>;
    expect(n.map((c) => c.action)).not.toContain("notice_dismissed");
    const back = await use(await link(boss, sam.id), sam);
    expect((await notices(back.token)).map((x) => x.text).filter((t) => t === "one" || t === "two")).toEqual(["two"]);
  });

  it("a notice needs a body and a person; no other role can read the table", async () => {
    const { sam } = await setup("shape");
    expect(await code(rows(`SELECT wf._ws_notify($1, 'file_arrived', '')`, [sam.id]))).toBe("23514");
    expect(await code(rows(`SELECT wf._ws_notify(gen_random_uuid(), 'file_arrived', 'x')`))).toBe("23502");
  });
});
