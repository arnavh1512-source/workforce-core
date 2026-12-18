import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ImprovementStore } from "../../src/improve/store.ts";
import { asRole, asRoleCommit, freshDb, type TestDb } from "./helpers.ts";

/** Add-on F: a person retires a saturated case; the loop stops using it; nothing is deleted. */
let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => db?.drop());

describe("add-on F: retiring saturated evaluation cases", () => {
  it("only a person retires a case, with a reason; the loop no longer sees it; the row is kept", async () => {
    const store = new ImprovementStore(db.pool);
    const a = await store.addCase("er", "golden", "tone", { x: 1 }, null);
    const b = await store.addCase("er", "golden", "tone", { x: 2 }, null);
    expect((await store.cases("er", "golden")).map((c) => c.id)).toEqual([a, b]);
    for (const role of ["wf_orchestrator", "wf_worker", "wf_verifier"]) {
      expect([role, await asRole(db.pool, role, (c) => c.query(`SELECT wf.retire_eval_case($1, 'bot', 'saturated')`, [a])).then(() => "ok", (e) => e.code)]).toEqual([role, "42501"]);
    }
    await expect(asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.retire_eval_case($1, 'owner', ' ')`, [a]))).rejects.toMatchObject({ code: "WF114" });
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.retire_eval_case($1, 'owner', 'every effort level passed it in every run')`, [a]));
    expect((await store.cases("er", "golden")).map((c) => c.id)).toEqual([b]);
    expect((await db.pool.query(`SELECT retired_by, retire_reason FROM wf.eval_cases WHERE id = $1`, [a])).rows[0]).toEqual({ retired_by: "owner", retire_reason: "every effort level passed it in every run" });
    await expect(asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.retire_eval_case($1, 'owner', 'again')`, [a]))).rejects.toMatchObject({ code: "WF114" });
  });
});
