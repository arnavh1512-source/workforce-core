import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askWorth } from "../../src/workspace/carrier.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** What the work was worth (ADR-0071): only what a person says, money only with an admin's word, and nothing for the owner without the company's yes. */
let w: RunnerWorld;
type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const h = (who: Who) => tokenHash(who.token);
const call = <T = any>(fn: string, ...args: unknown[]) => w.api.member(fn, ...args) as Promise<T>;
const staff = async (boss: Who, name: string, department: string) => w.session(boss.company, (await w.api.person({ token: h(boss), company: boss.company }, name, [department])).email);
const set = (who: Who, result: string, minutes: number, paise: number | null = null, kind: string | null = null, how: string | null = null) => call<string>("ws_worth_set", h(who), result, minutes, paise, kind, how);
const owner = async (company?: string) => {
  const v = (await w.api.owner("ws_owner_worth")) as any;
  return company ? v.companies.find((c: any) => c.id === company) : v;
};
/** One finished answer that counts as made by real AI. */
async function answer(who: Who, department = "sales", real = true): Promise<string> {
  const ask = await w.ask(who, department, "How are we doing?");
  await w.runner({ realAi: false }).runOnce();
  if (real) await w.rows(`UPDATE wf.ws_jobs SET stand_in = false WHERE ask_id = $1`, [ask]);
  await w.carry();
  return (await w.line(who, ask)).result!;
}
async function company(id: string): Promise<Who> {
  const boss = await w.company(id);
  await w.setKey(boss);
  return boss;
}

beforeAll(async () => void (w = await runnerWorld()));
afterAll(async () => w?.close());

describe("one answer", () => {
  it("has one word on it: said again it is replaced, and it can be taken back", async () => {
    const boss = await company("wor-a"), r = await answer(boss);
    expect(await call("ws_worth_of", h(boss), r)).toEqual({ ask: true, said: null });
    await set(boss, r, 60);
    await set(boss, r, 240, 150_050, "saved", "The courier refunded it");
    expect((await call("ws_worth_of", h(boss), r)).said).toMatchObject({ minutes: 240, moneyPaise: 150_050, moneyKind: "saved", confirmed: true });
    expect((await call("ws_worth", h(boss))).months).toMatchObject([{ answers: 1, said: 1, minutes: 240, savedPaise: 150_050, earnedPaise: 0 }]);
    await call("ws_worth_remove", h(boss), r);
    expect((await call("ws_worth", h(boss))).months).toMatchObject([{ answers: 1, said: 0, minutes: 0, savedPaise: 0 }]);
    expect(await pgCode(call("ws_worth_remove", h(boss), r))).toBe("WF158");
  });

  it("takes only a time from the list, and money only with how they know", async () => {
    const boss = await company("wor-b"), r = await answer(boss);
    for (const bad of [[7], [-15], [60, 100], [60, 0, "saved", "because"], [60, -5, "saved", "because"], [60, 100, "guessed", "because"], [60, 100, "saved", "  "], [60, 100, "saved", null]] as const)
      expect(await pgCode(set(boss, r, ...(bad as unknown as [number]))), JSON.stringify(bad)).toBe("WF153");
  });

  it("nothing is asked, and nothing counts, for a test answer or one that was not right", async () => {
    const boss = await company("wor-c"), test = await answer(boss, "sales", false);
    expect((await call("ws_worth_of", h(boss), test)).ask).toBe(false);
    expect(await pgCode(set(boss, test, 60))).toBe("WF252");
    const r = await answer(boss);
    await set(boss, r, 60);
    await call("ws_result_not_right", h(boss), r, "Wrong month");
    expect((await call("ws_worth", h(boss))).months).toEqual([]);
  });

  it("money a staff member names waits for an admin; without a yes only the time counts", async () => {
    const boss = await company("wor-d"), sam = await staff(boss, "sam", "sales"), hana = await staff(boss, "hana", "hr");
    const a = await answer(sam), b = await answer(sam);
    const sue = await staff(boss, "sue", "sales");
    await set(sam, a, 60);
    expect(await pgCode(set(sue, a, 15))).toBe("WF158"); // a colleague's word is not theirs to replace
    expect((await call("ws_worth_of", h(sue), a)).said).toMatchObject({ minutes: 60, mine: false });
    const first = await set(sam, a, 60, 500_000, "earned", "The customer ordered again"), second = await set(sam, b, 30, 900_000, "saved", "I think so");
    expect((await call("ws_worth", h(boss))).months).toMatchObject([{ minutes: 90, savedPaise: 0, earnedPaise: 0 }]);
    expect(await pgCode(call("ws_worth_confirm", h(sam), first, true))).toBe("WF152");
    await call("ws_worth_confirm", h(boss), first, true);
    await call("ws_worth_confirm", h(boss), second, false);
    expect((await call("ws_worth", h(boss))).months).toMatchObject([{ minutes: 90, savedPaise: 0, earnedPaise: 500_000 }]);
    expect(await pgCode(call("ws_worth_confirm", h(boss), first, true))).toBe("WF158");
    // Another department sees neither the item nor the sum; staff see no costs and no sharing.
    expect(await call("ws_worth", h(hana))).toMatchObject({ months: [], items: [], costs: null, sharing: null });
    expect(await pgCode(set(hana, a, 60))).toBe("WF151");
    // An admin's own answer is for admins, also here.
    await set(boss, await answer(boss), 480);
    expect((await call("ws_worth", h(sam))).months).toMatchObject([{ answers: 2, minutes: 90 }]);
    expect((await call("ws_worth", h(boss))).months).toMatchObject([{ answers: 3, minutes: 570 }]);
  });
});

it("a result that is deleted for good takes along what was said about it", async () => {
  const boss = await company("wor-j"), r = await answer(boss);
  await set(boss, r, 60, 100_00, "saved", "Secret reason one");
  await set(boss, r, 60, 200_00, "saved", "Secret reason two");
  await w.rows(`SELECT wf._rs_wipe(e.company, e.maker, e.ref) FROM wf.ws_errands e JOIN wf.ws_results x ON x.errand_id = e.id WHERE x.id = $1`, [r]);
  expect(await w.rows(`SELECT how, money_paise, ended_at IS NOT NULL AS ended FROM wf.ws_worth WHERE company = 'wor-j'`)).toEqual([{ how: null, money_paise: null, ended: true }, { how: null, money_paise: null, ended: true }]);
  expect(await call("ws_worth", h(boss))).toMatchObject({ months: [], items: [] });
});

describe("the owner", () => {
  it("sees nothing until an admin shares, then only sums, and nothing again when it stops", async () => {
    const boss = await company("wor-e"), sam = await staff(boss, "sam", "sales"), r = await answer(boss);
    await set(boss, r, 120, 210_000_00, "saved", "Two invoices were paid twice; the supplier returned it");
    expect(await owner("wor-e")).toBeUndefined();
    expect(await pgCode(call("ws_worth_share", h(sam), true, true, null))).toBe("WF152");
    await call("ws_worth_share", h(boss), true, false, "It found money we had lost.");
    const seen = await owner("wor-e");
    expect(seen).toMatchObject({ mayName: false, quote: "It found money we had lost.", months: [{ answers: 1, said: 1, minutes: 120, savedPaise: 210_000_00, earnedPaise: 0 }] });
    // Sums only: no department, no person, no title, no reason, no result.
    expect(Object.keys(seen).sort()).toEqual(["id", "mayName", "months", "name", "quote", "sharedAt", "since"]);
    expect(JSON.stringify(seen)).not.toMatch(/invoices|supplier|sales|boss|sam/i);
    await call("ws_worth_share", h(boss), false, true, "ignored");
    expect(await owner("wor-e")).toBeUndefined();
    expect(await w.rows(`SELECT totals, may_name, quote FROM wf.ws_worth_sharing WHERE company = 'wor-e'`)).toEqual([{ totals: false, may_name: false, quote: null }]);
  });

  it("an email address or a long number is not stored in the company's sentence", async () => {
    const boss = await company("wor-f");
    expect(await pgCode(call("ws_worth_share", h(boss), true, true, "write to me@shop.test"))).toBe("WF153");
    expect(await pgCode(call("ws_worth_share", h(boss), true, true, "call 9876543210"))).toBe("WF153");
  });

  it("the owner's login cannot read the claims, and the site's cannot read the owner's page", async () => {
    expect(await pgCode(call("ws_owner_worth"))).toBe("42501");
    expect(await pgCode(w.api.owner("ws_worth", "x"))).toBe("42501");
  });

  it("a closed company is no proof any more", async () => {
    const boss = await company("wor-g");
    await call("ws_worth_share", h(boss), true, true, null);
    expect(await owner("wor-g")).toBeTruthy();
    await w.rows(`UPDATE wf.ws_companies SET disabled_at = clock_timestamp() WHERE project_id = 'wor-g'`);
    expect(await owner("wor-g")).toBeUndefined();
  });
});

describe("asking once a month", () => {
  it("asks the admins of a company with real work, once, in the first week and in the daytime", async () => {
    const boss = await company("wor-h"), sam = await staff(boss, "sam", "sales"), quiet = await company("wor-i");
    for (let i = 0; i < 3; i++) await answer(boss);
    await answer(quiet);
    const now = new Date(Date.now() + 330 * 60_000), next = (day: string, time: string) => {
      const m = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
      return new Date(`${m}-${day}T${time}:00+05:30`);
    };
    const asked = async (who: Who) => (await w.store.myNotices(who.token)).filter((n: { kind: string }) => n.kind === "worth_ask").length;
    await askWorth(w.carrier, next("02", "08:30"));
    await askWorth(w.carrier, next("09", "12:00"));
    expect(await asked(boss)).toBe(0);
    await askWorth(w.carrier, next("02", "09:30"));
    await askWorth(w.carrier, next("03", "09:30"));
    expect([await asked(boss), await asked(sam), await asked(quiet)]).toEqual([1, 0, 0]);
  });
});
