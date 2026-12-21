import { runComputation } from "../../domains/shopify-bi/src/compute/registry.ts";
import { metricAt } from "../../domains/shopify-bi/src/verification/report-checks.ts";
import { FakeClientServices } from "../../domains/shopify-bi/src/fakes/fake-sources.ts";
import { seedStore } from "../../domains/shopify-bi/src/fakes/seed.ts";
import { auditSite, CHECK_LABEL } from "../../domains/sales/src/audit.ts";
import { fakeWeb } from "../../domains/sales/src/fakes.ts";
import { fetchLeadSite } from "../../domains/sales/src/tools.ts";
import { carefulAgent } from "../../domains/inbound/src/fakes/careful-agent.ts";
import { fakeResponder } from "../../domains/inbound/src/runtime.ts";
import { loadGolden } from "../../src/quality/golden.ts";

const weeks = ["2026-11-16", "2026-11-23", "2026-11-30"];
const sites = ["smiledental-ahd.in", "chaitime-cafe.in", "plainhttp-hotel.in"];
const questions = ["in-g01", "in-g02", "in-g03"];
export const fixtures = { report: weeks, audit: sites, reply: questions };
export type Service = keyof typeof fixtures;

export async function runService(service: Service, fixture: string) {
  if (!Object.hasOwn(fixtures, service) || !fixtures[service].includes(fixture)) throw new RangeError("Unknown scenario");
  if (service === "report") {
    const store = new FakeClientServices(seedStore({ clientId: "acme", seed: 1, start: "2026-10-01", days: 84 }));
    const data = await runComputation("compute_weekly_metrics", { weekStart: fixture }, store.sources());
    const items = Object.entries({ netSales: "Net sales", orders: "Orders", refunds: "Refunds", grossSales: "Gross sales" }).map(([key, label]) => {
      const metric = metricAt(data, key);
      if (!metric) throw new Error("Missing weekly metric");
      return { label, value: metric.display, detail: metric.method + " · " + metric.recordIds.length + " source records" };
    });
    return { title: "Weekly sales report", summary: "Week of " + fixture, items };
  }
  if (service === "audit") {
    const now = new Date("2026-12-10T10:00:00Z");
    const { fetcher } = fakeWeb(() => now);
    const audit = auditSite(await fetchLeadSite(fetcher, fixture, "dashboard"), now);
    return { title: "Website audit", summary: fixture, items: audit.checks.map(c => ({
      label: CHECK_LABEL[c.id], value: c.result, detail: c.note || c.evidence[0]?.quote || "No evidence in fixture",
    })) };
  }
  const example = loadGolden("inbound").examples.find(e => e.id === fixture);
  if (!example || typeof example.client !== "string" || typeof example.message !== "string") throw new Error("Missing question");
  const { responder } = await fakeResponder({ behaviour: carefulAgent, now: () => new Date("2026-12-14T05:00:00Z") });
  const out = await responder.handle({ clientId: example.client, channel: "web_chat", customer: "sample", text: example.message });
  if (out.kind !== "sent" || out.action !== "answer") throw new Error("Draft needs review");
  return { title: "Reply draft", summary: example.message, items: [
    { label: "Draft", value: out.reply, detail: "Simulated chat only" },
    ...out.checks.map(c => ({ label: c.check, value: c.ok ? "pass" : "review", detail: c.problems.join(", ") })),
  ] };
}
