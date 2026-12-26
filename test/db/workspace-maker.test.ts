import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/db/migrate.ts";
import { makeAgent } from "../../src/maker/owner.ts";
import { bringBackMaker, definition, maker, PRICES, rights, SPEC } from "./maker-helpers.ts";
import { asRole, freshDb, migrateDownThrough, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { calls } from "./workspace-helpers.ts";

/** The Agent Maker: requests, quotes, the payment gate, rights and versions (0043, ADR-0052). Made-up data only. */
let db: TestDb;
let api: ReturnType<typeof calls>;
let m: ReturnType<typeof maker>;
type Who = { token: string; id: string; email: string; company: string };
let a: Who, sam: Who, b: Who;

beforeAll(async () => {
  db = await freshDb();
  await bringBackMaker(db.pool);
  api = calls(db.pool);
  m = maker(db.pool, api);
  a = await api.company("acme");
  b = await api.company("beta");
  sam = await api.person(a, "sam", ["sales"]);
});
afterAll(async () => db?.drop());

const code = pgCode;
const notices = async (who: Who) => ((await api.member("ws_my_notices", who.token)) as Array<{ kind: string; text: string }>).filter((n) => n.kind === "agent_news").map((n) => n.text);
const stage = async (who: Who, id: string) => (await api.member("ws_maker_request", who.token, id)).stage as string;

describe("before there is a price list", () => {
  it("a confirmed request waits, and nothing can quote it", async () => {
    const id = await m.save(a);
    await m.confirm(a, id);
    expect(await m.quote(id)).toBeUndefined();
    expect(await stage(a, id)).toBe("waiting for a quote");
    expect(await code(m.owner("ws_owner_maker_quote_draft", id))).toBe("WF217");
    await m.prices();
    await m.owner("ws_owner_maker_quote_draft", id);
    expect((await m.quote(id))!.state).toBe("draft");
  });
});

describe("the request", () => {
  it("anyone may propose to their admin; only an admin edits and confirms", async () => {
    const id = await api.member("ws_maker_propose", sam.token, JSON.stringify({ name: "Sam's idea" }), JSON.stringify(rights()), [], []) as string;
    expect(await notices(a)).toEqual(expect.arrayContaining([expect.stringContaining("proposed a new agent")]));
    expect(await stage(sam, id)).toBe("proposed to your admin");
    expect(await code(m.save(sam, SPEC, rights(), ["sales"], [], id))).toBe("WF152");
    expect(await code(m.confirm(sam, id))).toBe("WF152");
    expect(await code(m.confirm(a, id))).toBe("WF210");
    await m.save(a, SPEC, rights(), ["sales"], [], id);
    await m.confirm(a, id);
    expect((await m.rows(`SELECT state FROM wf.ws_agent_requests WHERE id = $1`, [id]))[0].state).toBe("confirmed");
  });

  it("another company, and a colleague who did not propose it, find nothing", async () => {
    const id = await m.save(a);
    for (const who of [b, sam]) expect(await code(api.member("ws_maker_request", who.token, id))).toBe("WF151");
    expect(await code(m.save(b, SPEC, rights(), ["sales"], [], id))).toBe("WF151");
    expect(await code(m.confirm(b, id))).toBe("WF151");
    expect(await code(api.member("ws_maker_cancel", b.token, id))).toBe("WF151");
    expect(await api.member("ws_maker_requests", b.token)).toEqual([]);
  });

  it("is confirmed only when complete", async () => {
    const gaps: Array<[unknown, string[]]> = [
      ...["name", "purpose", "trigger", "steps", "never", "judged", "type", "howOften", "examples"].map((k): [unknown, string[]] => [{ ...SPEC, [k]: undefined }, ["sales"]]),
      [{ ...SPEC, examples: SPEC.examples.slice(1) }, ["sales"]],
      [{ ...SPEC, examples: [...SPEC.examples.slice(1), { input: "x", wanted: " " }] }, ["sales"]],
      [SPEC, []],
    ];
    for (const [spec, departments] of gaps) {
      const id = await m.save(a, spec, rights(), departments);
      expect(await code(m.confirm(a, id)), JSON.stringify(spec).slice(0, 80)).toBe("WF211");
      await api.member("ws_maker_cancel", a.token, id);
    }
  });

  it("the database refuses unmasked text, unknown fields and rights that are not on the list", async () => {
    for (const spec of [
      { ...SPEC, steps: "mail ravi@example.com" }, { ...SPEC, purpose: "account 123456789012" },
      { ...SPEC, examples: [{ input: "x@y.example", wanted: "y" }] }, { ...SPEC, spendCap: "none" }, "text",
    ]) expect(await code(m.save(a, spec)), JSON.stringify(spec)).toBe("WF153");
    for (const r of [
      { ...rights(), spendMoney: true }, rights({ readFiles: ["secret_lab"] }), rights({ readFiles: ["sales", "sales"] }),
      { ...rights(), writeDrafts: "yes" }, { readFiles: [] },
    ]) expect(await code(m.save(a, SPEC, r)), JSON.stringify(r)).toBe("WF153");
    expect(await code(m.save(a, SPEC, rights(), ["sales"], ["everything"]))).toBe("WF153");
  });

  it("cannot be changed once confirmed, by any path", async () => {
    const id = await m.save(a);
    await m.confirm(a, id);
    expect(await code(m.save(a, SPEC, rights({ courierSend: true }), ["sales"], [], id))).toBe("WF220");
    expect(await code(db.pool.query(`UPDATE wf.ws_agent_requests SET rights = $2 WHERE id = $1`, [id, JSON.stringify(rights({ courierSend: true }))]))).toBe("WF220");
    expect(await code(db.pool.query(`UPDATE wf.ws_agent_requests SET state = 'draft' WHERE id = $1`, [id]))).toBe("WF220");
  });
});

describe("quotes", () => {
  it("the owner's draft is not seen by the company until sent; the size and price come from the list", async () => {
    const id = await m.save(a);
    await m.confirm(a, id);
    const q = await m.quote(id);
    expect([q.state, q.size, q.due]).toEqual(["draft", "simple", PRICES.setup.simple]);
    expect((await api.member("ws_maker_request", a.token, id)).quote).toBeNull();
    expect(await code(api.member("ws_maker_quote_decide", a.token, q.id, true))).toBe("WF151");
    await m.owner("ws_owner_maker_quote_edit", q.id, 700_000, 90_000, JSON.stringify([{ name: "Email link", paise: 50_000 }]), "in", "out", "soon", 5);
    await m.owner("ws_owner_maker_quote_send", q.id);
    const seen = (await api.member("ws_maker_request", a.token, id)).quote;
    expect(seen).toMatchObject({ state: "sent", setupPaise: 700_000, duePaise: 750_000, monthlyPaise: 90_000, delivery: "soon", aiUsdMonth: 1.5, paid: false });
    expect(seen.reference).toMatch(/^AQ-[0-9A-F]{32}$/);
    expect(await code(m.owner("ws_owner_maker_quote_edit", q.id, 1, 1, "[]", "in", "out", "soon", 5))).toBe("WF212");
    for (const sql of [`setup_paise = 1`, `reference = 'AQ-00000000000000000000000000000000'`, `state = 'draft'`])
      expect(await code(db.pool.query(`UPDATE wf.ws_quotes SET ${sql} WHERE id = $1`, [q.id])), sql).toBe("WF220");
    expect(await code(db.pool.query(`DELETE FROM wf.ws_quotes WHERE id = $1`, [q.id]))).toBe("WF220");
    // Someone who is not an admin, and another company, cannot decide it.
    expect(await code(api.member("ws_maker_quote_decide", sam.token, q.id, true))).toBe("WF152");
    expect(await code(api.member("ws_maker_quote_decide", b.token, q.id, true))).toBe("WF151");
  });

  it("sizes: connected and complex", async () => {
    for (const [r, outside, size] of [
      [rights({ courierSend: true }), [], "connected"], [rights({ readFiles: ["sales", "hr"] }), [], "connected"],
      [rights(), ["email"], "complex"], [rights({ readFiles: ["sales", "hr", "finance"] }), [], "complex"],
      [rights({ courierSend: true, askQuestions: true, suggestFiling: true }), [], "complex"],
    ] as const) {
      const id = await m.save(a, SPEC, r, ["sales"], [...outside]);
      await m.confirm(a, id);
      expect((await m.quote(id))!.size, JSON.stringify([r, outside])).toBe(size);
    }
  });

  it("versions are kept; declined and expired ones cannot be accepted", async () => {
    const id = await m.save(a);
    await m.confirm(a, id);
    const first = await m.quote(id);
    await m.owner("ws_owner_maker_quote_send", first.id);
    await m.owner("ws_owner_maker_quote_draft", id);
    expect(await code(api.member("ws_maker_quote_decide", a.token, first.id, true))).toBe("WF212");
    const second = await m.quote(id);
    expect([second.version, second.reference === first.reference]).toEqual([2, false]);
    await m.owner("ws_owner_maker_quote_edit", second.id, 5, 0, "[]", "in", "out", "soon", 1);
    await m.owner("ws_owner_maker_quote_send", second.id);
    // A day later than it was valid for.
    await db.pool.query(`ALTER TABLE wf.ws_quotes DISABLE TRIGGER workspace_quote_guard; UPDATE wf.ws_quotes SET valid_until = valid_until - 2 WHERE id = '${second.id}'; ALTER TABLE wf.ws_quotes ENABLE TRIGGER workspace_quote_guard`);
    expect(await stage(a, id)).toBe("quote expired");
    expect(await code(api.member("ws_maker_quote_decide", a.token, second.id, true))).toBe("WF212");
    await api.member("ws_maker_quote_decide", a.token, second.id, false);
    expect(await stage(a, id)).toBe("quote declined");
    expect((await m.rows(`SELECT state FROM wf.ws_quotes WHERE request_id = $1 ORDER BY version`, [id])).map((r) => r.state)).toEqual(["replaced", "declined"]);
  });

  it("goes out by itself only when the owner switched that on, and never a complex one", async () => {
    const off = (await m.rows(`SELECT auto_send FROM wf.ws_price_lists ORDER BY id DESC LIMIT 1`))[0].auto_send;
    expect(off).toBe(false);
    await m.prices(true);
    for (const [r, state] of [[rights(), "sent"], [rights({ courierSend: true }), "sent"], [rights({ readFiles: ["sales", "hr", "it"] }), "draft"]] as const) {
      const id = await m.save(a, SPEC, r);
      await m.confirm(a, id);
      expect((await m.quote(id))!.state).toBe(state);
    }
    await m.prices(false);
  });

  it("the price list is checked, kept in versions and can be put back", async () => {
    for (const bad of [{ ...PRICES, setup: { ...PRICES.setup, simple: 0 } }, { ...PRICES, monthly: {} }, { ...PRICES, included: " " }, { ...PRICES, validDays: 0 }, { ...PRICES, extras: [{ name: "x", paise: -1 }] }])
      expect(await code(m.prices(false, bad)), JSON.stringify(bad)).toBe("WF153");
    const one = Number(await m.prices());
    const two = Number(await m.prices(false, { ...PRICES, validDays: 30 }));
    expect(await code(m.owner("ws_owner_maker_price_undo", one))).toBe("WF157");
    await m.owner("ws_owner_maker_price_undo", two);
    expect((await m.rows(`SELECT data->>'validDays' AS d FROM wf.ws_price_lists ORDER BY id DESC LIMIT 1`))[0].d).toBe("14");
    expect(await code(db.pool.query(`UPDATE wf.ws_price_lists SET auto_send = true`))).toBe("WF159");
  });
});

describe("the payment gate", () => {
  const gate = async (id: string) => code(m.build(id));

  it("nothing is built before there is a quote, before it is accepted, or before it is paid", async () => {
    const id = await m.save(a);
    expect(await gate(id)).toBe("WF151"); // not even confirmed
    await m.confirm(a, id);
    expect(await gate(id)).toBe("WF213");
    const q = await m.quote(id);
    await m.owner("ws_owner_maker_quote_send", q.id);
    await m.pay(q.reference, q.due); // paid, but not accepted
    expect(await gate(id)).toBe("WF213");
    await api.member("ws_maker_quote_decide", a.token, q.id, true);
    expect(await notices(a)).toEqual(expect.arrayContaining([expect.stringContaining("Payment received for Lead tidier")]));
    expect((await m.build(id)).version).toBe(1);
  });

  it("only one captured, unrefunded payment of the full amount with the quote's own reference counts", async () => {
    const { id, quote } = await m.accepted(a);
    const due = quote.due;
    const none = async (why: string) => expect(await gate(id), why).toBe("WF213");
    await none("nothing");
    await m.pay(quote.reference, due - 1);
    await none("one paisa short");
    await m.pay(quote.reference, due / 2);
    await m.pay(quote.reference, due / 2);
    await none("part payments do not add up");
    await m.pay(quote.reference.toLowerCase(), due);
    await m.pay(`${quote.reference}X`, due);
    await m.pay(null, due);
    await none("not the reference");
    for (const status of ["created", "failed", "authorized"]) await m.pay(quote.reference, due, { status });
    await none("not captured");
    await m.pay(quote.reference, due, { status: "refunded", refunded: due });
    await m.pay(quote.reference, due, { status: "captured", refunded: 1 });
    await none("refunded, even by one paisa");
    await m.pay(quote.reference, due);
    expect((await m.build(id)).version).toBe(1);
  });

  it("extra work is part of what must be paid", async () => {
    const id = await m.save(a);
    await m.confirm(a, id);
    const q = await m.quote(id);
    await m.owner("ws_owner_maker_quote_edit", q.id, 1000, 0, JSON.stringify([{ name: "Extra", paise: 500 }]), "in", "out", "soon", 5);
    await m.owner("ws_owner_maker_quote_send", q.id);
    await api.member("ws_maker_quote_decide", a.token, q.id, true);
    await m.pay(q.reference, 1000);
    expect(await gate(id)).toBe("WF213");
    await m.pay(q.reference, 1500);
    expect(await gate(id)).toBe("no-error");
  });

  it("one payment pays one request", async () => {
    const one = await m.accepted(a);
    const two = await m.accepted(a);
    const theirs = await m.accepted(b);
    expect(new Set([one.quote.reference, two.quote.reference, theirs.quote.reference]).size).toBe(3);
    await m.pay(one.quote.reference, one.quote.due * 10);
    expect(await gate(two.id)).toBe("WF213");
    expect(await gate(theirs.id)).toBe("WF213");
    expect(await gate(one.id)).toBe("no-error");
    // A reference cannot be given to a second quote, nor used as a monthly plan's.
    expect(await code(db.pool.query(`INSERT INTO wf.ws_quotes (company, request_id, version, size, setup_paise, monthly_paise, included, not_included, delivery, valid_days, reference)
      SELECT company, request_id, 9, size, 1, 0, 'i', 'n', 'd', 1, $2 FROM wf.ws_quotes WHERE id = $1`, [two.quote.id, one.quote.reference]))).toBe("23505");
    expect(await code(m.owner("ws_owner_plan_set", "acme", 1, 1, 1, two.quote.reference))).toBe("WF153");
  });

  it("a payment typed into the console's own login never counts; no role but the owner's reaches the owner functions", async () => {
    const { id, quote } = await m.accepted(a);
    const record = (c: { query: (s: string, v: unknown[]) => Promise<unknown> }, pid: string, status: string) =>
      c.query(`SELECT wf.ws_owner_payment_record('owner', $1, $2, 'INR', $3, 0, $4, '2026-01-01T00:00:00Z')`, [pid, quote.due, status, quote.reference]);
    await m.asConsoleLogin(async (c) => {
      await c.query(`SET ROLE wf_human`);
      await record(c, "pay_typed", "captured");
    });
    expect(await gate(id)).toBe("WF213");
    // Nor does turning a waiting payment into a captured one.
    await m.pay(quote.reference, quote.due, { id: "pay_waiting", status: "authorized" });
    await m.asConsoleLogin(async (c) => {
      await c.query(`SET ROLE wf_human`);
      await record(c, "pay_waiting", "captured");
    });
    expect(await gate(id)).toBe("WF213");
    expect((await m.rows(`SELECT from_sync FROM wf.ws_payments WHERE provider_id IN ('pay_typed', 'pay_waiting') ORDER BY 1`)).map((r) => r.from_sync)).toEqual([false, false]);
    for (const role of ["wf_member", "wf_agent", "wf_worker", "wf_orchestrator", "wf_verifier"]) {
      for (const sql of [`SELECT wf.ws_owner_maker_waive('x', '${quote.id}', 'because it is a test')`, `SELECT wf.ws_owner_maker_build('x', '${id}', '{}', 'template')`,
        `UPDATE wf.ws_quotes SET state = 'accepted'`, `UPDATE wf.ws_payments SET from_sync = true`, `INSERT INTO wf.ws_quote_waivers (quote_id, reason, who) VALUES ('${quote.id}', 'because it is a test', 'x')`]) {
        expect(await asRole(db.pool, role, (c) => code(c.query(sql))), `${role}: ${sql.slice(0, 60)}`).toBe("42501");
      }
    }
    expect(await asRole(db.pool, "wf_human", (c) => code(c.query(`UPDATE wf.ws_payments SET from_sync = true`)))).toBe("42501");
  });

  it("holds against writes straight to the tables", async () => {
    const { id } = await m.accepted(a);
    expect(await code(db.pool.query(`INSERT INTO wf.ws_made_agents (company, request_id, name) VALUES ('acme', $1, 'x')`, [id]))).toBe("WF213");
    const paid = await m.paid(a);
    const built = await m.build(paid.id);
    await m.approve(built);
    await m.pay(paid.quote.reference, paid.quote.due, { id: paid.payment, status: "refunded", refunded: paid.quote.due });
    expect(await code(db.pool.query(`INSERT INTO wf.ws_agent_versions (agent_id, version, definition, written_by, built_by) VALUES ($1, 2, $2, 'template', 'x')`, [built.agent, JSON.stringify(definition())]))).toBe("WF213");
    expect(await code(db.pool.query(`UPDATE wf.ws_made_agents SET state = 'live', live_version = 1, department = 'sales', switched_on_at = now(), suggest_until = now() + interval '14 days' WHERE id = $1`, [built.agent]))).toBe("WF213");
  });

  it("a refund before delivery stops the work, at every step, and says so", async () => {
    const x = await m.paid(a);
    const built = await m.build(x.id);
    await m.pay(x.quote.reference, x.quote.due, { id: x.payment, refunded: 100 });
    expect(await notices(a)).toEqual(expect.arrayContaining([expect.stringContaining("Work on it has stopped")]));
    expect(await stage(a, x.id)).toBe("waiting for payment");
    expect(await code(m.owner("ws_owner_maker_check", built.agent, 1, "{}", true))).toBe("WF213");
    expect(await gate(x.id)).toBe("WF213");
    // Paid again, checked, and refunded before the approval, then before the switch.
    const again = await m.pay(x.quote.reference, x.quote.due);
    await m.owner("ws_owner_maker_check", built.agent, 1, "{}", true);
    await m.pay(x.quote.reference, x.quote.due, { id: again, refunded: 100 });
    expect(await code(m.owner("ws_owner_maker_approve", built.agent, 1))).toBe("WF213");
    const third = await m.pay(x.quote.reference, x.quote.due);
    await m.owner("ws_owner_maker_approve", built.agent, 1);
    await m.pay(x.quote.reference, x.quote.due, { id: third, refunded: 100 });
    expect(await code(m.switchOn(a, built.agent))).toBe("WF213");
  });

  const state = async (agent: string) => (await m.rows(`SELECT state FROM wf.ws_made_agents WHERE id = $1`, [agent]))[0].state as string;
  const live = async () => {
    const x = await m.paid(a);
    const built = await m.build(x.id);
    await m.approve(built);
    await m.switchOn(a, built.agent);
    return { ...x, agent: built.agent };
  };

  it("after delivery a refund, even a part of it, pauses the agent, and only a new payment lets it go on", async () => {
    for (const back of [{ status: "refunded", refunded: undefined }, { status: "captured", refunded: 1 }]) {
      const x = await live();
      const other = await live();
      await m.pay(x.quote.reference, x.quote.due, { id: x.payment, status: back.status, refunded: back.refunded ?? x.quote.due });
      expect(await state(x.agent)).toBe("paused");
      expect(await state(other.agent), "another agent of the same company").toBe("live");
      expect(await notices(a)).toEqual(expect.arrayContaining([expect.stringContaining("It is paused, and cannot be switched on again")]));
      expect(await m.rows(`SELECT 1 FROM wf.audit_log WHERE detail->>'agent' = $1 AND detail->>'payment' = $2`, [x.agent, x.payment])).toHaveLength(1);
      expect(await code(m.act(a, x.agent, "resume"))).toBe("WF213");
      expect(await code(m.switchOn(a, x.agent))).toBe("WF213");
      await m.pay(x.quote.reference, x.quote.due);
      expect(await state(x.agent), "a person switches it on again, not the payment").toBe("paused");
      await m.act(a, x.agent, "resume");
      expect(await state(x.agent)).toBe("live");
      await m.act(a, x.agent, "remove");
      await m.act(a, other.agent, "remove");
    }
  });

  it("a refund of a double payment leaves the agent at work, and a removed agent stays removed", async () => {
    const x = await live();
    const twice = await m.pay(x.quote.reference, x.quote.due);
    await m.pay(x.quote.reference, x.quote.due, { id: twice, status: "refunded", refunded: x.quote.due });
    expect(await state(x.agent)).toBe("live");
    await m.act(a, x.agent, "remove");
    await m.pay(x.quote.reference, x.quote.due, { id: x.payment, status: "refunded", refunded: x.quote.due });
    expect(await state(x.agent)).toBe("removed");
  });

  it("a refund and a resume at the same moment never block each other, and the agent ends paused", async () => {
    const x = await live();
    await m.act(a, x.agent, "pause");
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT 1 FROM wf.ws_payments WHERE provider_id = $1 FOR UPDATE`, [x.payment]); // the refund has begun
      const resuming = code(m.act(a, x.agent, "resume"));
      await sleep(300);
      await c.query(`UPDATE wf.ws_made_agents SET name = name WHERE id = $1`, [x.agent]); // the agent is free to be paused
      await c.query(`UPDATE wf.ws_payments SET status = 'refunded', refunded_paise = amount_paise WHERE provider_id = $1`, [x.payment]);
      await c.query("COMMIT");
      expect(await resuming).toBe("WF213");
      expect(await state(x.agent)).toBe("paused");
    } finally {
      c.release();
    }
  });

  it("a refund that arrives while a step is under way is waited for", async () => {
    const x = await m.paid(a);
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`UPDATE wf.ws_payments SET status = 'refunded', refunded_paise = amount_paise WHERE provider_id = $1`, [x.payment]);
      const building = gate(x.id);
      await sleep(300);
      await c.query("COMMIT");
      expect(await building).toBe("WF213");
    } finally {
      c.release();
    }
  });

  it("a disabled company gets nothing made", async () => {
    const d = await api.company("delta");
    const x = await m.paid(d);
    await api.owner("ws_owner_disable_company", "owner", "delta");
    expect(await gate(x.id)).toBe("WF213");
  });

  it("giving one free is a separate, logged waiver with a reason, only for an accepted quote", async () => {
    const id = await m.save(a);
    await m.confirm(a, id);
    const q = await m.quote(id);
    const waive = (reason: string) => m.owner("ws_owner_maker_waive", q.id, reason);
    expect(await code(waive("a free trial for them"))).toBe("WF212");
    await m.owner("ws_owner_maker_quote_send", q.id);
    expect(await code(waive("a free trial for them"))).toBe("WF212");
    await api.member("ws_maker_quote_decide", a.token, q.id, true);
    for (const bad of ["", "free", " ".repeat(20)]) expect(await code(waive(bad))).toBe("WF153");
    expect(await code(m.owner("ws_owner_maker_unwaive", q.id))).toBe("WF158");
    await waive("a free trial for them");
    expect(await gate(id)).toBe("no-error");
    expect((await m.rows(`SELECT detail->>'reason' AS r FROM wf.audit_log WHERE action = 'workspace_maker_waived'`)).map((r) => r.r)).toEqual(["a free trial for them"]);
    expect((await m.rows(`SELECT 1 FROM wf.ws_maker_events WHERE type = 'quotePaid' AND quote_id = $1`, [q.id]))).toEqual([]);
    await m.owner("ws_owner_maker_unwaive", q.id);
    expect(await code(m.owner("ws_owner_maker_check", (await m.rows(`SELECT id FROM wf.ws_made_agents WHERE request_id = $1`, [id]))[0].id, 1, "{}", true))).toBe("WF213");
    await waive("a free trial for them, agreed again");
    const agent = (await m.rows(`SELECT id FROM wf.ws_made_agents WHERE request_id = $1`, [id]))[0].id;
    await m.approve({ agent, version: 1 });
    await m.switchOn(a, agent);
    expect(await code(m.owner("ws_owner_maker_unwaive", q.id))).toBe("WF157");
  });

  it("a paid quote stays: it cannot be replaced or the request dropped", async () => {
    const x = await m.paid(a);
    expect(await code(m.owner("ws_owner_maker_quote_draft", x.id))).toBe("WF210");
    expect(await code(api.member("ws_maker_cancel", a.token, x.id))).toBe("WF210");
    const y = await m.accepted(a);
    await m.pay(y.quote.reference, 5); // a part payment: money arrived
    expect(await code(api.member("ws_maker_cancel", a.token, y.id))).toBe("WF210");
  });
});

describe("rights and limits", () => {
  it("a definition can hold only what was confirmed, within fixed limits, and no other field", async () => {
    const x = await m.paid(a);
    const d = definition();
    const beyond: Array<[string, Record<string, unknown>]> = [
      ["another department", { permissions: ["files:read:sales", "files:read:hr"] }],
      ["courier", { permissions: ["courier:send"] }],
      ["a made-up right", { permissions: ["keys:read"] }],
      ["the company list", { tools: ["read_company_list"] }],
      ["a tool that does not exist", { tools: ["send_email"] }],
      ["proposing a send", { proposes: ["send"] }],
      ["not a list", { permissions: "files:read:sales" }],
    ];
    for (const [why, o] of beyond) expect(await code(m.build(x.id, definition(o))), why).toBe("WF214");
    const outside: Array<[string, unknown]> = [
      ["a spending cap", { ...d, spendCap: 1000 }], ["a key", { ...d, apiKey: "x" }], ["a company", { ...d, company: "beta" }],
      ["a missing field", { ...d, tier: undefined }], ["the large model", { ...d, tier: "large" }], ["an unknown playbook", { ...d, playbooks: ["other"] }],
      ["cost", { ...d, limits: { ...d.limits, maxCostUsd: 5 } }], ["turns", { ...d, limits: { ...d.limits, maxTurns: 100 } }],
      ["one more limit", { ...d, limits: { ...d.limits, maxSpendUsd: 1 } }], ["too long", { ...d, instructions: "x".repeat(12001) }],
    ];
    for (const [why, o] of outside) expect(await code(m.build(x.id, o)), why).toBe("WF215");
    const built = await m.build(x.id);
    expect(await code(db.pool.query(`UPDATE wf.ws_agent_versions SET definition = $2 WHERE agent_id = $1`, [built.agent, JSON.stringify(definition({ tier: "medium" }))]))).toBe("WF220");
    expect(await code(db.pool.query(`INSERT INTO wf.ws_agent_versions (agent_id, version, definition, written_by, built_by) VALUES ($1, 5, $2, 'template', 'x')`,
      [built.agent, JSON.stringify(definition({ permissions: ["courier:send"] }))]))).toBe("WF214");
  });

  it("agents and workers have nothing here", async () => {
    const names = (await m.rows(`SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^(_wm_|ws_maker_|ws_owner_maker_)'
      AND (has_function_privilege('wf_agent', p.oid, 'EXECUTE') OR has_function_privilege('wf_worker', p.oid, 'EXECUTE') OR has_function_privilege('wf_orchestrator', p.oid, 'EXECUTE') OR has_function_privilege('wf_verifier', p.oid, 'EXECUTE'))`));
    expect(names).toEqual([]);
  });
});

describe("checks, switching on and versions", () => {
  it("is checked, then approved, then switched on for a confirmed department, and only that company sees it", async () => {
    const c = await api.company("cora");
    const hr = await api.person(c, "hema", ["hr"]);
    const sales = await api.person(c, "sol", ["sales"]);
    const x = await m.paid(c);
    const built = await m.build(x.id);
    expect(await code(m.owner("ws_owner_maker_approve", built.agent, 1))).toBe("WF216");
    await m.owner("ws_owner_maker_check", built.agent, 1, "{}", false);
    expect(await code(m.owner("ws_owner_maker_approve", built.agent, 1))).toBe("WF216");
    expect(await code(m.switchOn(c, built.agent))).toBe("WF216");
    expect(await code(db.pool.query(`UPDATE wf.ws_made_agents SET state = 'live', live_version = 1, department = 'sales', switched_on_at = now(), suggest_until = now() + interval '14 days' WHERE id = $1`, [built.agent]))).toBe("WF216");
    await m.approve(built);
    expect(await stage(c, x.id)).toBe("ready to switch on");
    expect(await api.member("ws_maker_agents", c.token)).toEqual([]);
    expect(await code(m.switchOn(c, built.agent, "hr"))).toBe("WF214");
    expect(await code(m.switchOn(sales, built.agent))).toBe("WF152");
    for (const [fn, args] of [["ws_maker_switch_on", [built.agent, "sales"]], ["ws_maker_act", [built.agent, "remove"]]] as const)
      expect(await code(api.member(fn, a.token, ...args)), fn).toBe("WF151");
    await m.switchOn(c, built.agent);
    expect(await code(db.pool.query(`UPDATE wf.ws_made_agents SET department = 'hr' WHERE id = $1`, [built.agent]))).toBe("WF214");
    expect(await code(m.switchOn(c, built.agent))).toBe("WF158");
    const seen = await api.member("ws_maker_agents", sales.token);
    expect(seen).toEqual([expect.objectContaining({ state: "live", department: "sales", version: 1, suggestOnly: true, live: { permissions: ["files:read:sales", "drafts:write"], proposes: ["note", "draft"] } })]);
    expect(await api.member("ws_maker_agents", hr.token)).toEqual([]);
    expect(await api.member("ws_maker_agents", a.token)).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: built.agent })]));
    const days = (await m.rows(`SELECT round(extract(epoch FROM suggest_until - switched_on_at) / 86400) AS d FROM wf.ws_made_agents WHERE id = $1`, [built.agent]))[0].d;
    expect(Number(days)).toBe(14);
    expect(await code(db.pool.query(`UPDATE wf.ws_made_agents SET suggest_until = now() WHERE id = $1`, [built.agent]))).toBe("WF220");
    expect(await code(db.pool.query(`UPDATE wf.ws_made_agents SET switched_on_at = NULL WHERE id = $1`, [built.agent]))).toBe("WF220");

    // A second version: switched to, undone, paused, resumed, removed.
    const two = await m.build(x.id, definition({ tier: "medium" }));
    await m.approve(two);
    await m.switchOn(c, built.agent);
    const live = async () => (await m.rows(`SELECT state, live_version, previous_version FROM wf.ws_made_agents WHERE id = $1`, [built.agent]))[0];
    expect(await live()).toEqual({ state: "live", live_version: 2, previous_version: 1 });
    await m.act(c, built.agent, "undo");
    expect(await live()).toEqual({ state: "live", live_version: 1, previous_version: 2 });
    await m.act(c, built.agent, "pause");
    expect(await code(m.act(c, built.agent, "pause"))).toBe("WF218");
    await m.act(c, built.agent, "resume");
    const overview = async () => (await asRole(db.pool, "wf_human", async (h) => (await h.query(`SELECT wf.ws_owner_maker_overview() AS v`)).rows[0].v));
    expect((await overview()).fees.filter((f: any) => f.company === "cora")).toEqual([{ company: "cora", agents: 1, monthlyPaise: PRICES.monthly.simple }]);
    await m.act(c, built.agent, "remove");
    expect((await overview()).fees.filter((f: any) => f.company === "cora")).toEqual([]);
    expect(await code(m.switchOn(c, built.agent))).toBe("WF218");
    expect(await code(m.build(x.id))).toBe("WF218");
    expect(await stage(c, x.id)).toBe("removed");
    const history = (await api.member("ws_list_changes", c.token, null)).map((h: any) => h.action);
    expect(history).toEqual(expect.arrayContaining(["agent_requested", "agent_quote_accepted", "agent_switched_on", "agent_version_undone", "agent_paused", "agent_resumed", "agent_removed"]));
    expect((await overview()).events.filter((e: any) => e.company === "cora").map((e: any) => e.type).reverse())
      .toEqual(["agentRequested", "quoteSent", "quotePaid", "agentReady", "agentReady"]);
  });

  it("the owner sees only confirmed requests", async () => {
    await m.save(a, { ...SPEC, name: "unconfirmed secret" });
    const v = await asRole(db.pool, "wf_human", async (h) => (await h.query(`SELECT wf.ws_owner_maker_overview() AS v`)).rows[0].v);
    expect(JSON.stringify(v)).not.toContain("unconfirmed secret");
  });
});

describe('"stop everything" (ADR-0051)', () => {
  const set = (project: string | null) => m.rows(`SELECT wf.stop_set($1, 'why', 'olive')`, [project]);
  const lift = (project: string | null) => m.rows(`SELECT wf.stop_lift($1, 'owner', '', 'olive')`, [project]);

  it("nothing is built, practised, switched on, resumed or taken back; asking, quoting, approving, pausing and removing go on", async () => {
    const c = await api.company("halt");
    const one = await m.paid(c);
    const two = await m.paid(c);
    const live = await m.paid(c);
    const paused = await m.build(live.id);
    await m.approve(paused);
    await m.switchOn(c, paused.agent);
    const second = await m.build(live.id, definition({ instructions: "A second version." }));
    await m.approve(second);
    const unchecked = await m.build(one.id);
    const ready = await m.build(two.id);
    await m.owner("ws_owner_maker_check", ready.agent, ready.version, "{}", true);
    for (const project of ["halt", null]) {
      await set(project);
      for (const [what, step] of [
        ["switch to the new version", () => m.switchOn(c, paused.agent)],
        ["build", () => m.build(two.id)],
        ["build the first one", async () => m.build((await m.paid(c)).id)],
        ["practise", () => m.owner("ws_owner_maker_check", unchecked.agent, unchecked.version, "{}", true)],
      ] as Array<[string, () => Promise<unknown>]>) expect(await code(step()), what).toBe("WF190");
      // What people do goes on.
      const asked = await m.save(c);
      await m.confirm(c, asked);
      expect((await api.member("ws_maker_request", c.token, asked)).stage).toBeTruthy();
      await lift(project);
    }
    await set("halt");
    await m.act(c, paused.agent, "pause");
    expect(await code(m.act(c, paused.agent, "resume"))).toBe("WF190");
    await m.owner("ws_owner_maker_approve", ready.agent, ready.version);
    expect(await code(m.switchOn(c, ready.agent))).toBe("WF190");
    await lift("halt");
    await m.switchOn(c, paused.agent);
    await set("halt");
    expect(await code(m.act(c, paused.agent, "undo"))).toBe("WF190");
    await m.act(c, paused.agent, "remove");
    await lift("halt");
    await m.switchOn(c, ready.agent);
  });

  it("the owner's button asks no model and stores nothing", async () => {
    const c = await api.company("halt2");
    const one = await m.paid(c);
    await set("halt2");
    let calls = 0;
    const writer = { model: "m", provider: { name: "fake", live: false, generate: async () => (calls++, { content: [{ type: "text" as const, text: "do it" }], stopReason: "end" as const }) } };
    await expect(makeAgent(db.pool, "olive", one.id, writer as never)).rejects.toMatchObject({ sqlState: "WF190" });
    expect(calls).toBe(0);
    expect(await m.rows(`SELECT count(*)::int AS n FROM wf.ws_made_agents WHERE request_id = $1`, [one.id])).toEqual([{ n: 0 }]);
    await lift("halt2");
  });
});

describe("rollback", () => {
  it("goes down and up again", async () => {
    await migrateDownThrough(db.pool, "agent_maker");
    expect((await m.rows(`SELECT 1 FROM pg_proc WHERE proname ~ '(_wm_|maker)' AND pronamespace = 'wf'::regnamespace`))).toEqual([]);
    expect((await m.rows(`SELECT 1 FROM information_schema.columns WHERE table_name = 'ws_payments' AND column_name = 'from_sync'`))).toEqual([]);
    await migrateUp(db.pool, MIGRATIONS);
    await bringBackMaker(db.pool);
    await m.prices();
  });
});
