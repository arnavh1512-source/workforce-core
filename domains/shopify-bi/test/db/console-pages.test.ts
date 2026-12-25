import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { html, untrusted } from "../../../../src/console/html.ts";
import type { DomainPages } from "../../../../src/console/pages.ts";
import { freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { hashPassword } from "../../src/console/auth.ts";
import { buildHost } from "../../src/console/host-builder.ts";
import { ConsoleServer } from "../../src/console/server.ts";
import { TestRunner } from "../../src/console/test-runs.ts";
import { ConsoleClient } from "./console-helpers.ts";

/**
 * ADR-0033: another domain's pages, registered in the console. The pages here
 * are a stand-in defined by the test (a domain never imports the BI console,
 * and the BI console never imports a domain).
 */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
const posted: Array<{ op: string; note: string }> = [];
const pages: DomainPages = {
  domain: "demo-domain",
  nav: [["/demo-domain", "Demo domain"]],
  routes: [
    { method: "GET", path: /^\/demo-domain$/, handler: async (c) => c.page("Demo domain", html`<form method="post" action="/demo-domain/note"><input type="hidden" name="_csrf" value="${c.csrf}"><input name="note"><button>Save</button></form>${untrusted("<b>outside</b>")}`) },
    {
      method: "POST", path: /^\/demo-domain\/note$/, handler: async (c) => {
        const f = await c.form();
        if (!f) return;
        posted.push({ op: c.operator, note: f.get("note")?.[0] ?? "" });
        await c.audit("demo_note", "demo", { length: (f.get("note")?.[0] ?? "").length });
        c.redirect("/demo-domain");
      },
    },
    {
      method: "POST", path: /^\/demo-domain\/upload$/, handler: async (c) => {
        const up = await c.multipart(64 * 1024);
        if (!up) return;
        posted.push({ op: c.operator, note: `file:${up.file?.data.length ?? 0}` });
        c.redirect("/demo-domain");
      },
    },
  ],
};
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, base: string;
beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-pages-"));
  const clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "pa", name: "PA" });
  await writeFile(join(dir, "pa.json"), JSON.stringify(clients.get("pa")));
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: [pages] });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("domain pages in the console", () => {
  it("need a login, show in the nav, escape outside text", async () => {
    const anon = new ConsoleClient(base);
    expect((await anon.get("/demo-domain")).status).toBe(303);
    expect((await anon.post("/demo-domain/note", { note: "x" }, { csrf: null })).status).toBe(401);
    const c = new ConsoleClient(base);
    expect(await c.login("owner", PW)).toBe(303);
    const p = await c.get("/demo-domain");
    expect(p.status).toBe(200);
    expect(p.text).toContain('<a href="/demo-domain" aria-current="page">Demo domain</a>');
    expect(p.text).toContain('<a href="/runs">Runs</a>');
    expect(p.text).not.toContain("<b>outside</b>");
    expect((await c.get("/")).text).toContain('<a href="/demo-domain">Demo domain</a>');
    expect(p.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("posts need the CSRF token and the same origin; a good post is recorded as the operator and audited", async () => {
    const c = new ConsoleClient(base);
    await c.login("owner", PW);
    await c.get("/demo-domain");
    expect((await c.post("/demo-domain/note", { note: "x" }, { csrf: "wrong" })).status).toBe(403);
    expect((await c.post("/demo-domain/note", { note: "x" }, { origin: "http://evil.example" })).status).toBe(403);
    expect(posted).toEqual([]);
    expect((await c.post("/demo-domain/note", { note: "hello" })).status).toBe(303);
    expect(posted).toEqual([{ op: "owner", note: "hello" }]);
    expect((await c.upload("/demo-domain/upload", {}, { name: "a.csv", type: "text/csv", data: "x,y" }, { csrf: "wrong" })).status).toBe(403);
    expect(posted).toHaveLength(1);
    expect((await c.upload("/demo-domain/upload", {}, { name: "a.csv", type: "text/csv", data: "x,y" })).status).toBe(303);
    expect(posted.at(-1)).toEqual({ op: "owner", note: "file:3" });
    const a = await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE action = 'console:demo_note'`);
    expect(a.rows[0].n).toBe(1);
  });

  it("a domain cannot take over a console path", () => {
    const o = (server as unknown as { o: ConstructorParameters<typeof ConsoleServer>[0] }).o;
    expect(() => new ConsoleServer({ ...o, pages: [{ domain: "approvals", nav: [], routes: [] }] })).toThrow(/already a console path/);
    expect(() => new ConsoleServer({ ...o, pages: [{ ...pages, routes: [{ method: "GET", path: /^\/login$/, handler: async () => {} }] }] })).toThrow(/not anchored/);
  });
});
