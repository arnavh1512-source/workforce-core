import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { benchPages } from "../../apps/bench/pages.ts";
import { exam } from "../../apps/bench/exam.ts";
import { CASES } from "../../evals/company/cases.ts";
import type { FakeBehavior } from "../../src/testing/fake-agents.ts";
import { RunStore } from "../../apps/bench/store.ts";
import { domainPages } from "../../apps/pages.ts";
import { validatePages, type DomainPages, type PageContext } from "../../src/console/pages.ts";
import type { Safe } from "../../src/console/html.ts";

async function call(pages: DomainPages, method: "GET" | "POST", path: string, form?: Record<string, string> | null) {
  const out = { status: 0, html: "", redirect: "", audit: [] as unknown[] };
  const url = new URL(path, "http://x");
  for (const r of pages.routes) {
    const m = r.method === method ? r.path.exec(url.pathname) : null;
    if (!m) continue;
    await r.handler({
      url, params: m.slice(1), operator: "owner", csrf: "tok",
      page: (title: string, body: Safe, status = 200) => Object.assign(out, { status, html: `${title}\n${String(body.toString())}` }),
      redirect: (to: string) => void (out.redirect = to),
      form: async () => (form === null ? null : new Map(Object.entries(form ?? {}).map(([k, v]) => [k, [v]]))),
      audit: async (...a: unknown[]) => void out.audit.push(a),
    } as unknown as PageContext);
  }
  return out;
}

/** One exam question answered by a script that opens the files and gets it wrong, saying what must be escaped and masked. */
const scripted: FakeBehavior = (t) => (t.turn === 0 && "request" in t.input ? { call: [{ name: "list_files", input: {} }] } : { submit: "request" in t.input
  ? { kind: "cannot", title: "Made up", short: { answer: { text: "The price is <script>alert(1)</script> call 98765 43210.", cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: ["a file"] }
  : "agreed" in t.input ? { rules: [], alerts: [], cash: [] } : { mistakes: [] } });
async function seeded() {
  const store = new RunStore(mkdtempSync(join(tmpdir(), "bench-pages-")));
  const { lines } = await exam(store, { real: null, ledger: null }, { only: [CASES.find((c) => c.set === "saanjh")!.id], standIn: scripted });
  const run = store.get(lines[0]!.run)!;
  return { store, run, pages: benchPages(store) };
}

describe("the run reader", () => {
  it("is one of the console's pages", () => {
    const all = domainPages({} as never);
    expect(all.map((p) => p.domain)).toContain("bench");
    expect(() => validatePages(all, () => false)).not.toThrow();
  });
  it("shows a run step by step, its checks and its failures, as text", async () => {
    const { run, pages } = await seeded();
    const list = await call(pages, "GET", "/bench");
    expect(list.html).toContain(`/bench/run/${run.id}`);
    expect(list.html).toContain(run.failures![0]!.type);
    const page = await call(pages, "GET", `/bench/run/${run.id}`);
    expect(page.status).toBe(200);
    for (const want of ["STAND-IN", "Calls list_files", "Tool answered", "Instructions", "advisor.answer", run.failures![0]!.type, "$0.0000", "Save label"]) expect(page.html).toContain(want);
    expect(page.html).not.toContain("<script>");
    expect(page.html).not.toContain("98765 43210");
  });
  it("keeps every label, counts the last, and lists by type", async () => {
    const { store, run, pages } = await seeded();
    const post = (f: Record<string, string> | null) => call(pages, "POST", `/bench/run/${run.id}/label`, f);
    expect((await post({ label: "said_forbidden", note: "<b>made up</b>" })).redirect).toBe(`/bench/run/${run.id}`);
    const good = await post({ label: "good" });
    expect(good.audit).toHaveLength(1);
    expect(store.labels().map((l) => [l.label, l.who])).toEqual([["said_forbidden", "owner"], ["good", "owner"]]);
    expect((await call(pages, "GET", "/bench?failure=said_forbidden")).html).toContain("Runs (0");
    await post({ label: "said_forbidden", note: "again" });
    const filtered = await call(pages, "GET", "/bench?failure=said_forbidden");
    expect(filtered.html).toContain("Runs (1");
    expect((await call(pages, "GET", "/bench?department=sales")).html).toContain("Runs (0");
    expect((await call(pages, "GET", `/bench/run/${run.id}`)).html).toContain("&lt;b&gt;made up");
  });
  it("saves nothing for a bad label, a missing note, a bad token or a run that is not there", async () => {
    const { store, run, pages } = await seeded();
    const post = (id: string, f: Record<string, string> | null) => call(pages, "POST", `/bench/run/${id}/label`, f);
    expect((await post(run.id, { label: "lovely", note: "x" })).status).toBe(400);
    expect((await post(run.id, { label: "other" })).status).toBe(400);
    expect((await post(run.id, { label: "other", note: "x".repeat(1001) })).status).toBe(400);
    await post(run.id, null);
    expect((await post("no-such-run", { label: "good" })).status).toBe(404);
    expect((await call(pages, "GET", "/bench/run/no-such-run")).status).toBe(404);
    expect(store.labels()).toEqual([]);
    expect(store.get("../spend")).toBeNull();
  });
});
