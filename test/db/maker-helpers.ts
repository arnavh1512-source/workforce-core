import { randomBytes } from "node:crypto";
import type pg from "pg";
import { asRoleCommit } from "./helpers.ts";
import type { calls } from "./workspace-helpers.ts";

/** Made-up requests, price lists and payments for the Agent Maker (0043). */
export const SPEC = {
  name: "Lead tidier", purpose: "Keep new leads in order", trigger: "A new list arrives", steps: "Read it and say what is missing",
  never: "Never contact anyone", judged: "Fewer gaps in the list", type: "check", howOften: "few_a_day",
  examples: [1, 2, 3].map((n) => ({ input: `made-up lead ${n}`, wanted: `a note about lead ${n}` })),
};
export const rights = (o: Partial<{ readFiles: string[]; suggestFiling: boolean; writeDrafts: boolean; courierSend: boolean; askQuestions: boolean; readList: boolean }> = {}) =>
  ({ readFiles: ["sales"], suggestFiling: false, writeDrafts: true, courierSend: false, askQuestions: false, readList: false, ...o });
export const PRICES = {
  setup: { simple: 500_000, connected: 900_000, complex: 2_000_000 }, monthly: { simple: 100_000, connected: 200_000, complex: 500_000 },
  delivery: { simple: "about a week", connected: "about two weeks", complex: "we will agree a date" },
  included: "One agent, tested on your examples", notIncluded: "Work outside the app", validDays: 14, extras: [],
};
export const definition = (o: Record<string, unknown> = {}) => ({
  name: "Lead tidier", type: "check", instructions: "Check what is given and suggest only.", playbooks: [], tier: "small",
  tools: ["read_department_files"], permissions: ["files:read:sales", "drafts:write"], proposes: ["note", "draft"],
  limits: { maxTurns: 4, maxToolCalls: 6, maxInputTokens: 50_000, maxOutputTokens: 8000, maxOutputTokensPerCall: 2000, maxCostUsd: 0.2 }, ...o,
});

/**
 * The Agent Maker was withdrawn (0071): no role can call its functions. The tests of the rules that still
 * guard what is stored give the calls back, in their own database only.
 */
export async function bringBackMaker(pool: pg.Pool): Promise<void> {
  await pool.query(`DO $$ DECLARE f record; BEGIN
    FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^ws_(owner_)?maker_' LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', f.sig, CASE WHEN f.proname ~ '^ws_owner_' THEN 'wf_human' ELSE 'wf_member' END);
    END LOOP; END $$`);
}

type Who = { token: string; company: string };
export function maker(pool: pg.Pool, api: ReturnType<typeof calls>) {
  const owner = (fn: string, ...args: unknown[]) => api.owner(fn, "owner", ...args);
  const rows = async (sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows;
  const prices = (auto = false, data: unknown = PRICES) => owner("ws_owner_maker_price_set", JSON.stringify(data), auto);
  const save = (who: Who, spec: unknown = SPEC, r: unknown = rights(), departments = ["sales"], outside: string[] = [], id: string | null = null) =>
    api.member("ws_maker_save", who.token, id, JSON.stringify(spec), JSON.stringify(r), departments, outside) as Promise<string>;
  const confirm = (who: Who, id: string) => api.member("ws_maker_confirm", who.token, id, 1.5);
  const quote = async (request: string) => (await rows(`SELECT id, reference, state, (setup_paise + extras_paise)::int AS due, size, version FROM wf.ws_quotes WHERE request_id = $1 ORDER BY version DESC LIMIT 1`, [request]))[0];
  /** A payment as the sync would record it. The test's own session is a superuser, so it counts as the sync. */
  async function pay(reference: string | null, amount: number, o: { status?: string; refunded?: number; id?: string } = {}) {
    const id = o.id ?? `pay_${randomBytes(8).toString("hex")}`;
    await owner("ws_owner_payment_record", id, amount, "INR", o.status ?? "captured", o.refunded ?? 0, reference, "2026-01-01T00:00:00Z");
    return id;
  }
  /** Confirmed, quoted and accepted; not paid. */
  async function accepted(who: Who, spec: unknown = SPEC, r: unknown = rights(), departments = ["sales"]) {
    const id = await save(who, spec, r, departments);
    await confirm(who, id);
    let q = await quote(id);
    if (!q) { await owner("ws_owner_maker_quote_draft", id); q = await quote(id); }
    if (q.state === "draft") await owner("ws_owner_maker_quote_send", q.id);
    await api.member("ws_maker_quote_decide", who.token, q.id, true);
    return { id, quote: (await quote(id)) as { id: string; reference: string; due: number } };
  }
  const paid = async (who: Who, ...args: [unknown?, unknown?, string[]?]) => {
    const a = await accepted(who, ...args);
    const payment = await pay(a.quote.reference, a.quote.due);
    return { ...a, payment };
  };
  const build = (request: string, d: unknown = definition()) => owner("ws_owner_maker_build", request, JSON.stringify(d), "template") as Promise<{ agent: string; version: number }>;
  const approve = async (b: { agent: string; version: number }) => {
    await owner("ws_owner_maker_check", b.agent, b.version, "{}", true);
    await owner("ws_owner_maker_approve", b.agent, b.version);
  };
  const act = (who: Who, agent: string, what: string) => api.member("ws_maker_act", who.token, agent, what);
  const switchOn = (who: Who, agent: string, department = "sales") => api.member("ws_maker_switch_on", who.token, agent, department);
  /** Run SQL with the session of a console login: wf_human, but not the payment sync. */
  async function asConsoleLogin<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const name = `login_human_${randomBytes(3).toString("hex")}`;
    await pool.query(`CREATE ROLE ${name} NOLOGIN; GRANT wf_human TO ${name}`);
    const c = await pool.connect();
    try {
      await c.query(`SET SESSION AUTHORIZATION ${name}`);
      return await fn(c);
    } finally {
      c.release(true);
      await pool.query(`DROP ROLE ${name}`);
    }
  }
  return { owner, rows, prices, save, confirm, quote, pay, accepted, paid, build, approve, act, switchOn, asConsoleLogin, asRoleCommit };
}
