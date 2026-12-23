import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The town says of each character what is true of it (0047_basics, ADR-0056). */
const root = resolve(import.meta.dirname, "../..");
type Character = { id: string; def: string | null; home: string; planned?: boolean };
const data = (await import(resolve(root, "apps/town/js/data.js"))) as { AGENTS: Character[]; DOMAINS: Record<string, { planned?: boolean; blurb: string }> };
const folders = ["definitions/agents", ...readdirSync(resolve(root, "domains")).map((d) => `domains/${d}/agents`)].filter((d) => existsSync(resolve(root, d)));
const written = folders.flatMap((d) => readdirSync(resolve(root, d)).filter((f) => f.endsWith(".json")).map((f) => (JSON.parse(readFileSync(resolve(root, d, f), "utf8")) as { id: string }).id));
const planned = (a: Character) => !!(a.planned || data.DOMAINS[a.home]!.planned);

describe("the town", () => {
  it("shows the Guide, File Sorter and Courier as working, not planned", () => {
    for (const id of ["gigi", "fern", "pip"]) expect([id, planned(data.AGENTS.find((a) => a.id === id)!)]).toEqual([id, false]);
  });
  it("names only agent definitions that exist, and says those departments are not connected", () => {
    const real = data.AGENTS.filter((a) => a.def);
    for (const a of real) expect(written, a.id).toContain(a.def);
    for (const d of ["finance", "sales", "reports", "frontdesk"]) expect(data.DOMAINS[d]!.blurb, d).toContain("written, not connected yet");
  });
  it("calls the person who runs the app AK", () => {
    for (const f of readdirSync(resolve(root, "apps/town/js"))) expect(readFileSync(resolve(root, "apps/town/js", f), "utf8"), f).not.toMatch(/the maker\b|maker of (the|this) app|app.s owner/i);
  });
  it("shows everyone else as planned", () => {
    const rest = data.AGENTS.filter((a) => !a.def && !["gigi", "fern", "pip"].includes(a.id));
    expect(rest.filter((a) => !planned(a)).map((a) => a.id)).toEqual([]);
  });
});
