import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { CONSOLE_FONTS } from "../../../src/console/look/assets.ts";
import { freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { domainPages } from "../../pages.ts";

/** The owner's console's frame and home in the real console: the policy, the typefaces, every menu page framed. */
const PW = "correct horse battery staple";
const CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, base: string;

beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-console-look-"));
  const clients = new ClientRegistry();
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(db.pool) });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const signIn = async () => {
  const c = new ConsoleClient(base);
  expect(await c.login("owner", PW)).toBe(303);
  return c;
};

describe("the policy and the typefaces", () => {
  it("adds only font-src 'self', and serves the named font files and no other", async () => {
    const anon = new ConsoleClient(base);
    expect((await anon.get("/login")).headers.get("content-security-policy")).toBe(CSP);
    for (const file of CONSOLE_FONTS) {
      const res = await fetch(`${base}/static/fonts/${file}`);
      expect([res.status, res.headers.get("content-type"), res.headers.get("x-content-type-options")]).toEqual([200, "font/woff2", "nosniff"]);
      expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    }
    for (const path of ["/static/fonts/LICENSE-Nunito.txt", "/static/fonts/other.woff2", "/static/fonts/..%2Fsite.css", "/static/site.css"]) {
      expect((await fetch(base + path)).status, path).toBe(404);
    }
    expect((await fetch(`${base}/static/console.css`)).headers.get("content-type")).toContain("text/css");
  });
});

describe("the home and the frame", () => {
  it("has the same home at / and /simple, both behind sign-in", async () => {
    for (const path of ["/", "/simple"]) expect((await new ConsoleClient(base).get(path)).status).toBe(303);
    const c = await signIn();
    await c.get("/companies");
    expect((await c.post("/companies", { id: "acme", name: "Acme <b>Ltd</b>" })).status).toBe(303);
    for (const path of ["/", "/simple"]) {
      const page = (await c.get(path)).text;
      expect(page).toMatch(/<h1>Good (morning|afternoon|evening), AK<\/h1>/);
      expect(page).toContain("Needs you");
      expect(page).toContain(`<a href="/companies/acme">Acme &lt;b&gt;Ltd&lt;/b&gt;: no admin yet.</a>`);
      expect(page).not.toContain("<b>Ltd");
      expect(page).not.toMatch(/<script| style=/);
    }
  });

  it("frames every page of the menu, the older ones too, with a way back", async () => {
    const c = await signIn();
    const home = (await c.get("/")).text;
    const links = [...new Set([...home.slice(home.indexOf('<header class="rail">'), home.indexOf("</header>")).matchAll(/<a href="(\/[^"]+)"/g)].map((m) => m[1]!))];
    expect(links.length).toBeGreaterThan(12);
    for (const path of links) {
      const res = await c.get(path);
      expect(res.status, path).toBe(200);
      expect(res.text, path).toContain('<header class="rail">');
      expect(res.text, path).toContain(">Back to home</a>");
      expect(res.text, path).toContain('aria-current="page"');
      expect(res.text, path).not.toMatch(/<script(?! src="\/static\/passkey\.js")| style=/);
    }
  });
});
