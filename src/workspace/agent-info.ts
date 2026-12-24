/**
 * What a company writes about itself for the Sales and Front desk agents (ADR-0057):
 * plain "Name: value" lines, so no one has to write a file format. Both the site
 * (to refuse a mistake when it is saved) and the runner read it with this code.
 */
export class InfoProblem extends Error {}

export const SALES_EXAMPLE = `Name: Your name
Business: Your business
City: Your city
Service: a one-page website for your business | 15000`;
export const DESK_EXAMPLE = `Business: Your business
Kind: cafe
Address: 12 Market Road, Your city
Open: mon tue wed thu fri sat 09:00-18:00
Service: Masala chai | 40
Fact: Parking | Free parking behind the shop
A person answers: Monday to Saturday, 10 to 6
Emergency: call 112`;

function lines(text: string, names: readonly string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    const name = line.slice(0, Math.max(colon, 0)).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (colon < 0 || !names.includes(name) || !value) throw new InfoProblem(`line ${i + 1} should look like "Name: value", with one of these names: ${names.join(", ")}`);
    out.push([name, value]);
  }
  return out;
}
function one(all: Array<[string, string]>, name: string, max: number): string {
  const v = all.filter(([n]) => n === name);
  if (v.length !== 1 || v[0]![1].length > max) throw new InfoProblem(`write one "${name}:" line, of ${max} characters at most`);
  return v[0]![1];
}
const rupees = (s: string) => {
  const n = /^\d{1,8}$/.test(s) ? Number(s) : -1;
  if (n < 0 || n > 10_000_000) throw new InfoProblem("a price is a whole number of rupees, for example 1500");
  return n;
};
const slug = (i: number, what: string) => `${what}-${i + 1}`;

export type SalesInfo = { sender: { name: string; business: string; city: string }; services: Array<{ id: string; text: string; priceInr: number; fixes: string[] }> };
export function salesInfo(text: string): SalesInfo {
  const all = lines(text, ["name", "business", "city", "service"]);
  const services = all.filter(([n]) => n === "service").map(([, v], i) => {
    const [what = "", price = ""] = v.split("|").map((x) => x.trim());
    if (what.length < 5 || what.length > 200) throw new InfoProblem("a service is written as: Service: what you do (5 to 200 characters) | price");
    const priceInr = rupees(price);
    if (priceInr < 1) throw new InfoProblem("a service needs a price above 0");
    return { id: slug(i, "service"), text: what, priceInr, fixes: [] };
  });
  if (!services.length || services.length > 20) throw new InfoProblem("write 1 to 20 Service lines");
  return { sender: { name: one(all, "name", 60), business: one(all, "business", 100), city: one(all, "city", 60) }, services };
}

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const KINDS = ["dental_clinic", "clinic", "cafe", "restaurant", "salon", "other"];
/** The shape of the Front desk's knowledge base; its own schema checks it again in the runner. */
export function deskInfo(company: string, text: string) {
  const all = lines(text, ["business", "kind", "address", "open", "service", "fact", "a person answers", "emergency"]);
  const many = (name: string) => all.filter(([n]) => n === name).map(([, v]) => v);
  const kind = one(all, "kind", 20).toLowerCase().replace(/ /g, "_");
  if (!KINDS.includes(kind)) throw new InfoProblem(`Kind is one of: ${KINDS.join(", ")}`);
  const hours = many("open").map((v, i) => {
    const m = /^([a-z ,]+?)\s+([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)$/i.exec(v);
    const days = m?.[1]!.toLowerCase().split(/[ ,]+/).filter(Boolean) ?? [];
    if (!m || !days.length || days.some((d) => !DAYS.includes(d))) throw new InfoProblem("opening hours are written as: Open: mon tue wed 09:00-18:00");
    return { id: slug(i, "hours"), days, open: `${m[2]}:${m[3]}`, close: `${m[4]}:${m[5]}` };
  });
  const services = many("service").map((v, i) => {
    const [name = "", price = ""] = v.split("|").map((x) => x.trim());
    if (!name || name.length > 120) throw new InfoProblem("a service is written as: Service: name | price");
    return { id: slug(i, "service"), name, priceInr: rupees(price), priceFrom: false, bookable: false };
  });
  const facts = many("fact").map((v, i) => {
    const bar = v.indexOf("|");
    const [topic, said] = [v.slice(0, Math.max(bar, 0)).trim(), v.slice(bar + 1).trim()];
    if (bar < 0 || !topic || topic.length > 80 || !said || said.length > 500) throw new InfoProblem("a fact is written as: Fact: topic | what is true");
    return { id: slug(i, "fact"), topic, text: said };
  });
  if (!hours.length || !services.length) throw new InfoProblem("write at least one Open line and one Service line");
  return {
    clientId: company,
    business: { name: one(all, "business", 120), kind, medical: kind === "clinic" || kind === "dental_clinic", timezone: "Asia/Kolkata" },
    location: { id: "location", address: one(all, "address", 300) },
    hours, closures: [], services, facts,
    handoff: { during: one(all, "a person answers", 200), emergency: one(all, "emergency", 200) },
  };
}
