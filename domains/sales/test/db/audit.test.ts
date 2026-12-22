import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileSchema } from "../../../../src/agents/schema.ts";
import { MemoryEventSink, ToolGateway } from "../../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import type { SiteAudit } from "../../src/audit.ts";
import { contactKey, dedupeKey, leadContact } from "../../src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET } from "../../src/fakes.ts";
import { fakeWeb } from "../../src/fakes.ts";
import { latestAudit, latestScore, readLead, recordAudit, recordScore } from "../../src/record.ts";
import type { LeadScore } from "../../src/score.ts";
import { salesAuditTools } from "../../src/tools.ts";

/** Sales batch 3: audit and score through the gateway; code records them, untrusted, with evidence. */
const NOW = new Date("2026-12-10T10:00:00Z");
let db: TestDb, svc: TaskServices;
const registry = new ToolRegistry();
for (const t of salesAuditTools({ fetcher: fakeWeb(() => NOW).fetcher, now: () => NOW })) registry.register(t);
const session = () => new ToolGateway(registry, new MemoryEventSink()).openSession(
  { agentId: "auditor", projectId: "sales-x", objectiveId: "o", taskId: "t", grantedPermissions: new Set(["web:read", "leads:read"]), quarantined: false },
  ["site_audit", "lead_score"], compileSchema({ type: "object", additionalProperties: false, properties: {} }, "t"), { services: svc },
);
const add = (name: string, website: string | null, phone: string) => {
  const c = leadContact({ phone, website }, SECRET);
  return svc.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: dedupeKey(name, "Ahmedabad", c.domain), business_name: name, category: "dental_clinic", city: "Ahmedabad", source: "search", ...c }]);
};
beforeAll(async () => {
  db = await freshDb();
  const q = queueFor(db);
  await objectiveFor(q, "sales-x", chainPlan([{ key: "t1" }]));
  svc = (await claimServices(q, "sales-x")).services;
});
afterAll(async () => db?.drop());

describe("audit and score, recorded", () => {
  it("the audit's evidence becomes facts with their page and fetch time; the score follows; the lead moves to scored", async () => {
    const id = await add("Smile Dental Care", "https://smiledental-ahd.in", "90000 10001");
    const a = await session().invoke("site_audit", { leadId: id });
    expect(a).toMatchObject({ status: "ok", trust: "untrusted" });
    await recordAudit(svc.domain!, id, (a as { data: SiteAudit }).data);
    const s = await session().invoke("lead_score", { leadId: id });
    expect(s).toMatchObject({ status: "ok", data: { thin: false, unknown: ["own_ordering"] } });
    await recordScore(svc.domain!, id, (s as { data: LeadScore }).data);
    const v = await readLead(svc.domain!, id);
    expect(v.lead.status).toBe("scored");
    expect(latestAudit(v)).toEqual((a as { data: SiteAudit }).data);
    expect(latestScore(v)!.score).toBe((s as { data: LeadScore }).data.score);
    const facts = v.facts.filter((f) => f.kind.startsWith("audit_"));
    expect(facts.length).toBeGreaterThanOrEqual(11);
    expect(facts.every((f) => f.trust === "untrusted" && f.sourceUrl.startsWith("https://smiledental-ahd.in/") && f.fetchedAt.startsWith("2026-12-10"))).toBe(true);
    expect(JSON.stringify(v)).not.toMatch(/9000010001|90000 10001/);
  });

  it("a lead with no site scores from fit and 'no site' only; a blocked lead is not audited", async () => {
    const id = await add("No Site Clinic", null, "90000 10009");
    const a = await session().invoke("site_audit", { leadId: id });
    expect((a as { data: SiteAudit }).data.noSite).toBe(true);
    const blocked = await add("Blocked Clinic", "https://chaitime-cafe.in", "90000 10010");
    const k = contactKey("phone", "90000 10010", SECRET)!;
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.sales_dnc_add('sales-x', $1, $2, 'asked', 'owner')`, [k.kind, k.value]));
    expect(await session().invoke("site_audit", { leadId: blocked })).toMatchObject({ status: "ok", data: { refused: expect.stringMatching(/do-not-contact/) } });
  });
});
