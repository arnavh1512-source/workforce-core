import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Queue } from "../../../../src/queue/queue.ts";
import { grantedPermissions } from "../../../../src/workers/engine.ts";
import { freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { BiHost } from "../../src/host.ts";
import { BiScheduler, isoWeek, localDay, type PlanFor } from "../../src/scheduler.ts";
import { fakeClient } from "../helpers.ts";
import { chainPlan } from "./bi-helpers.ts";

let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const DEMO = JSON.parse(await (await import("node:fs/promises")).readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
const planFor: PlanFor = () => chainPlan([{ key: "draft" }, { key: "publish", dependsOn: ["draft"] }]);

function setup(ids: string[], opts: { shocked?: string[] } = {}) {
  const clients = new ClientRegistry();
  const host = new BiHost();
  ids.forEach((id, i) => {
    clients.add({ ...DEMO, id, name: `Client ${id}` });
    const f = fakeClient(id, 10 + i, opts.shocked?.includes(id) ? { shock: { from: "2026-12-14", factor: 0.2 } } : {});
    host.register(id, f.sources(), f.calls);
  });
  return { clients, host, scheduler: () => new BiScheduler({ queue: q, clients, host, planFor }) };
}
const runs = async (project: string) => (await db.pool.query(`SELECT schedule_id, period_key FROM wf.schedule_runs WHERE project_id = $1 ORDER BY 1, 2`, [project])).rows;
const objectives = async (project: string) => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.objectives WHERE project_id = $1`, [project])).rows[0].n;

// Monday 2026-12-21, 09:00 in Kolkata.
const MONDAY = new Date("2026-12-21T03:30:00Z");

describe("calendar helpers", () => {
  it("uses the client's time zone and ISO weeks", () => {
    expect(localDay(new Date("2026-12-20T20:00:00Z"), "Asia/Kolkata")).toBe("2026-12-21"); // already Monday in India
    expect(localDay(new Date("2026-12-20T20:00:00Z"), "UTC")).toBe("2026-12-20");
    expect(isoWeek("2026-12-14")).toEqual({ key: "2026-W51", monday: "2026-12-14" });
    expect(isoWeek("2026-01-01")).toEqual({ key: "2026-W01", monday: "2025-12-29" });
    expect(isoWeek("2027-01-03")).toEqual({ key: "2026-W53", monday: "2026-12-28" });
  });
});

describe("client concurrency (add-on D)", () => {
  it("defaults low (2), is set per client up to 10, and the scheduler applies it to the database", async () => {
    expect(() => new ClientRegistry().add({ ...DEMO, id: "cc-x", concurrency: 11 })).toThrow();
    expect(() => new ClientRegistry().add({ ...DEMO, id: "cc-y", concurrency: 0 })).toThrow();
    const { clients, scheduler } = setup(["cc-a"]);
    expect(clients.get("cc-a")!.concurrency).toBe(2);
    clients.upsert({ ...DEMO, id: "cc-b", name: "Client cc-b", concurrency: 4 });
    await scheduler().weeklyTrigger(clients.get("cc-a")!, MONDAY);
    await scheduler().weeklyTrigger(clients.get("cc-b")!, MONDAY);
    expect(await q.projectConcurrency("cc-a")).toBe(2);
    expect(await q.projectConcurrency("cc-b")).toBe(4);
  });
});

describe("weekly_trigger", () => {
  it("creates one report objective per client per week, once only across restarts and concurrent schedulers", async () => {
    const { scheduler } = setup(["wk-a", "wk-b"]);
    // Five "restarts" ticking at the same moment, concurrently.
    const results = (await Promise.all(Array.from({ length: 5 }, () => scheduler().weeklyTrigger(setup(["wk-a"]).clients.get("wk-a")!, MONDAY)))).map((r) => r.outcome);
    expect(results.filter((r) => r === "created")).toHaveLength(1);
    expect(results.filter((r) => r === "already_created")).toHaveLength(4);
    await scheduler().tick(MONDAY);
    await scheduler().tick(new Date(MONDAY.getTime() + 3 * 3600_000)); // later the same day
    expect((await runs("wk-a")).filter((r) => r.schedule_id === "weekly_report")).toEqual([{ schedule_id: "weekly_report", period_key: "2026-W51" }]);
    expect((await runs("wk-b")).filter((r) => r.schedule_id === "weekly_report")).toEqual([{ schedule_id: "weekly_report", period_key: "2026-W51" }]);
    // No orphan objectives from the losing attempts (they were rolled back).
    const orphan = await db.pool.query(`SELECT count(*)::int AS n FROM wf.objectives o WHERE project_id IN ('wk-a','wk-b') AND NOT EXISTS (SELECT 1 FROM wf.schedule_runs r WHERE r.objective_id = o.id)`);
    expect(orphan.rows[0].n).toBe(0);
    // Tuesday: not due. Next Monday: next week.
    expect((await scheduler().weeklyTrigger(setup(["wk-a"]).clients.get("wk-a")!, new Date("2026-12-22T03:30:00Z"))).outcome).toBe("not_due");
    const next = await scheduler().tick(new Date("2026-12-28T03:30:00Z"));
    expect(next.filter((r) => r.kind === "weekly_report" && r.outcome === "created").map((r) => r.period)).toEqual(["2026-W52", "2026-W52"]);
  });

  it("does nothing for a client whose schedule is disabled", async () => {
    const { clients, host } = setup([]);
    clients.add({ ...DEMO, id: "wk-off", schedule: { ...DEMO.schedule, weeklyReport: { enabled: false, weekday: "MON" } } });
    const f = fakeClient("wk-off", 3);
    host.register("wk-off", f.sources());
    const r = await new BiScheduler({ queue: q, clients, host, planFor }).weeklyTrigger(clients.get("wk-off")!, MONDAY);
    expect(r.outcome).toBe("disabled");
    expect(await objectives("wk-off")).toBe(0);
  });
});

describe("daily_alert_check", () => {
  it("quiet when nothing trips: no objective, no message, nothing written", async () => {
    const { scheduler } = setup(["calm"]);
    const r = (await scheduler().tick(new Date("2026-12-21T03:30:00Z"))).find((x) => x.kind === "daily_alert")!;
    expect(r.outcome).toBe("quiet");
    expect((await runs("calm")).filter((x) => x.schedule_id === "daily_alert")).toEqual([]);
    const msgs = await db.pool.query(`SELECT count(*)::int AS n FROM wf.messages m JOIN wf.objectives o ON o.id = m.objective_id WHERE o.project_id = 'calm'`);
    expect(msgs.rows[0].n).toBe(0);
  });

  it("a tripped threshold creates one alert objective for the day, once, naming what tripped", async () => {
    const { scheduler } = setup(["shock"], { shocked: ["shock"] });
    const day = new Date("2026-12-21T03:30:00Z");
    const first = (await scheduler().tick(day)).find((x) => x.kind === "daily_alert")!;
    expect(first).toMatchObject({ outcome: "created", period: "2026-12-20", tripped: expect.arrayContaining(["salesDrop"]) });
    const again = (await scheduler().tick(new Date(day.getTime() + 3600_000))).find((x) => x.kind === "daily_alert")!;
    expect(again.outcome).toBe("already_created");
    const st = await db.pool.query(`SELECT statement FROM wf.objectives WHERE id = $1`, [first.objectiveId]);
    expect(st.rows[0].statement).toContain("salesDrop tripped its threshold");
  });
});

describe("monthly_review_pack", () => {
  it("on the configured day, one review objective for the previous month", async () => {
    const { scheduler } = setup(["mon"]);
    const first = (await scheduler().tick(new Date("2027-01-01T03:30:00Z"))).find((x) => x.kind === "monthly_review")!;
    expect(first).toMatchObject({ outcome: "created", period: "2026-12" });
    expect((await scheduler().tick(new Date("2027-01-01T10:30:00Z"))).find((x) => x.kind === "monthly_review")!.outcome).toBe("already_created");
    expect((await scheduler().tick(new Date("2027-01-02T03:30:00Z"))).find((x) => x.kind === "monthly_review")!.outcome).toBe("not_due");
  });
});

describe("client registry", () => {
  it("loads valid client files and rejects invalid ones with the file name", async () => {
    const reg = await ClientRegistry.load(join(import.meta.dirname, "../../clients"));
    expect(reg.all().map((c) => c.id)).toEqual(["demo"]);
    const r = new ClientRegistry();
    expect(() => r.add({ ...DEMO, permissions: ["shopify:refund_orders"] })).toThrow();
    expect(() => r.add({ ...DEMO, report: { ...DEMO.report, whatsappTemplates: ["free_text"] } })).toThrow();
    expect(() => r.add({ ...DEMO, timezone: "Mars/Olympus" })).toThrow(/unknown time zone/);
    r.add(DEMO);
    expect(() => r.add(DEMO)).toThrow(/defined twice/);
  });

  it("per-client permissions only narrow an agent's permissions, never widen them", () => {
    const r = new ClientRegistry();
    r.add({ ...DEMO, id: "narrow", permissions: ["bi:compute", "reports:write"] });
    expect([...grantedPermissions(["bi:compute", "messages:send_whatsapp"], r.permissionsFor("narrow"))]).toEqual(["bi:compute"]);
    expect([...grantedPermissions(["bi:compute"], r.permissionsFor("unknown-client"))]).toEqual([]);
    expect([...grantedPermissions(["bi:compute"], null)]).toEqual(["bi:compute"]);
  });
});
