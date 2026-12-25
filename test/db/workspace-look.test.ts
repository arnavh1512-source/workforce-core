import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, pgCode, type TestDb } from "./helpers.ts";
import { calls } from "./workspace-helpers.ts";

/** "Seasons and small fun" in the database (ADR-0082, migration 0069). Made-up data only. */
let db: TestDb;
let api: ReturnType<typeof calls>;
type Who = { token: string; id: string; email: string; company: string };
let a: Who, sam: Who, hana: Who, b: Who;
beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  a = await api.company("acme");
  b = await api.company("beta");
  sam = await api.person(a, "sam", ["sales"]);
  hana = await api.person(a, "hana", ["hr"]);
});
afterAll(async () => db?.drop());
const look = (w: Who) => api.member("ws_look", w.token) as Promise<{ choice: string; company: string; working: string[] }>;

describe("the choice", () => {
  it("is on until somebody chooses; the company's starting choice holds for those who have not", async () => {
    expect(await look(sam)).toEqual({ choice: "on", company: "on", working: [] });
    await api.member("ws_look_company_set", a.token, "quiet");
    expect((await look(sam)).choice).toBe("quiet");
    expect((await look(b)).choice).toBe("on"); // another company is not touched
    await api.member("ws_look_set", sam.token, "off");
    expect((await look(sam)).choice).toBe("off");
    expect((await look(hana)).choice).toBe("quiet");
    await api.member("ws_look_company_set", a.token, "on");
    expect((await look(sam)).choice).toBe("off"); // a person's own choice stays
  });

  it("takes only the three words, and only an admin sets the company's", async () => {
    for (const fn of ["ws_look_set", "ws_look_company_set"]) {
      for (const bad of ["loud", "", null]) expect(await pgCode(api.member(fn, a.token, bad)), `${fn} ${String(bad)}`).toBe("WF153");
    }
    expect(await pgCode(api.member("ws_look_company_set", sam.token, "off"))).toBe("WF152");
  });

  it("says which of my departments has an agent working, and not for an admin's own request", async () => {
    await db.pool.query(`INSERT INTO wf.ws_asks (company, department, asked_by, question, state, lease_until)
      VALUES ('acme', 'sales', $1, 'made-up', 'working', clock_timestamp() + interval '1 minute'),
             ('acme', 'finance', $2, 'made-up', 'working', clock_timestamp() + interval '1 minute')`, [sam.id, a.id]);
    expect((await look(sam)).working).toEqual(["sales"]);
    expect((await look(hana)).working).toEqual([]);
    expect((await look(a)).working.sort()).toEqual(["finance", "sales"]);
    expect((await look(b)).working).toEqual([]);
  });

});
