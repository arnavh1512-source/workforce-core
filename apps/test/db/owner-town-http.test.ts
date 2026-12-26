import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword, Sessions } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { SCENE_CSP } from "../../../src/console/scene.ts";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { bringBackMaker, maker } from "../../../test/db/maker-helpers.ts";
import { calls, files } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";

/** The owner's town on the console (ADR-0084), over HTTP: who gets it, what it holds and what it never holds. Made-up data. */
const PW = "correct horse battery staple";
const CONSOLE_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
/** Planted in everything of a company that the owner must never see in the town. */
const SECRET = "Zyzzyva";
const login = `oto_${randomBytes(3).toString("hex")}`;
let db: TestDb, dir: string, pool: pg.Pool, runner: TestRunner, server: ConsoleServer, base: string, port: number;
let api: ReturnType<typeof calls>;
let clock = Date.now();
let boss: string;

beforeAll(async () => {
  db = await freshDb();
  await bringBackMaker(db.pool);
  api = calls(db.pool);
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: CONSOLE_ROLES, password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  dir = mkdtempSync(join(tmpdir(), "wf-owner-town-"));
  const clients = new ClientRegistry();
  const host = await buildHost(pool, clients);
  runner = new TestRunner({ pool, host, clients });
  server = new ConsoleServer({ pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, sessions: new Sessions({ now: () => clock }), pages: domainPages(pool) });
  port = await server.listen(0);
  base = `http://127.0.0.1:${port}`;

  // A company with everything the owner must not see, and one that is closed, one with no admin.
  const acme = await api.company("acme");
  boss = acme.token;
  await db.pool.query(`INSERT INTO wf.ws_memberships (user_id, company, department) VALUES ($1, 'acme', 'sales')`, [acme.id]);
  await api.person(acme, `${SECRET.toLowerCase()}person`, ["sales"]);
  await files(api).add(boss, "sales", `${SECRET} price list.txt`);
  await db.pool.query(`INSERT INTO wf.ws_ai_keys (company, key_version, nonce, sealed, last4, set_by) VALUES ('acme', 1, decode(repeat('00', 12), 'hex'), decode(repeat('ab', 40), 'hex'), 'Zq9x', $1)`, [acme.id]);
  const ask = await api.member("ws_ask_role", boss, "sales", `${SECRET} question?`);
  await db.pool.query(`UPDATE wf.ws_asks SET state = 'done' WHERE id = $1`, [ask]);
  const errand = (await db.pool.query(`INSERT INTO wf.ws_errands (company, maker, ref, department, state) VALUES ('acme', 'ask', $1, 'sales', 'delivered') RETURNING id`, [`${ask}/0`])).rows[0].id;
  await db.pool.query(`INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at)
    VALUES ('acme', 'sales', $1, false, 'text', $2, $2, $2, $2, '[]', '[]', 'a', 'entry', now())`, [errand, `${SECRET} answer`]);
  await api.member("ws_feedback_send", boss, 2, "files", `${SECRET} feedback words`);
  await api.member("ws_help_send", boss, "blocked", `${SECRET} help words`, "other", "other", null, [], "{}");
  const m = maker(db.pool, api);
  await m.prices();
  await m.confirm(acme, await m.save(acme, { name: `${SECRET} agent`, purpose: `${SECRET} purpose`, trigger: SECRET, steps: SECRET, never: SECRET, judged: SECRET, type: "check", howOften: "few_a_day", examples: [1, 2, 3].map((n) => ({ input: `${SECRET} ${n}`, wanted: `${SECRET} ${n}` })) }));
  await db.pool.query(`SELECT set_config('x.y', $1, false)`, [randomUUID()]);
  await api.owner("ws_owner_create_company", "owner", "shut", "Shut Co");
  await api.owner("ws_owner_disable_company", "owner", "shut");
  await api.owner("ws_owner_create_company", "owner", "empty", "<b>Empty</b> Co");
}, 120_000);
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await pool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const signIn = async () => {
  const c = new ConsoleClient(base);
  expect(await c.login("owner", PW)).toBe(303);
  return c;
};
/** A request as written: fetch would tidy the path before sending it. */
const raw = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((res, rej) => {
  request({ host: "127.0.0.1", port, path, headers }, (r) => {
    const parts: Buffer[] = [];
    r.on("data", (d) => parts.push(d));
    r.on("end", () => res({ status: r.statusCode!, headers: r.headers, body: Buffer.concat(parts) }));
  }).on("error", rej).end();
});
const feedOf = async (c: ConsoleClient) => JSON.parse((await c.get("/town/feed")).text);
const scriptFiles = async (c: ConsoleClient) => {
  // Everything the page pulls in, followed from the page itself.
  const seen = new Map<string, string>();
  const queue = ["/town"];
  while (queue.length) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    const r = await c.get(path);
    expect([path, r.status]).toEqual([path, 200]);
    seen.set(path, r.text);
    const refs = path === "/town" ? [...r.text.matchAll(/(?:src|href)="(\/town\/[^"]+)"/g)].map((m) => m[1]!)
      : path.endsWith(".js") ? [...r.text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([./][^'"]+\.js)['"]/g)].map((m) => new URL(m[1]!, base + path).pathname) : [];
    queue.push(...refs.filter((p) => p !== "/town/owner-town/js/skins.js" && !p.endsWith("/ui.js") && !p.endsWith("/data.js")));
  }
  return seen;
};

describe("who gets the town", () => {
  it("sends the signed-out, and a company's own login, away from the page, the feed and every file", async () => {
    const c = await signIn();
    const paths = [...(await scriptFiles(c)).keys(), "/town/feed"];
    for (const path of paths) {
      for (const headers of [{}, { cookie: `wfw_session=${boss}` }, { cookie: `wfc_session=${boss}` }] as Array<Record<string, string>>) {
        const r = await raw(path, { host: `127.0.0.1:${port}`, ...headers });
        expect([path, r.status, r.headers.location, r.body.length]).toEqual([path, 303, "/login", 0]);
      }
    }
  });

  it("serves a fixed list of files, and nothing by a path trick", async () => {
    const c = await signIn();
    const cookie = c.cookieString();
    for (const path of ["/town/owner-town/js/data.js", "/town/owner-town/js/skins.js", "/town/owner-town/js/ui.js", "/town/owner-town/index.html", "/town/owner-town/README.md",
      `/town/owner-town/${["private", "skins"].join("-")}/index.js`, "/town/town/js/roles.js", "/town/town/index.html", "/town/owner-town/js/../../../package.json", "/town/owner-town/js/%2e%2e/%2e%2e/README.md",
      "/town/owner-town/js/..%2f..%2fREADME.md", "/town/owner-town/js//main.js", "/town/owner-town/js/main.js/", "/town/owner-town/js/MAIN.js", "/town/", "/town/x"]) {
      const r = await raw(path, { cookie });
      expect([path, r.status === 404 || r.status === 303]).toEqual([path, true]);
      expect(r.body.toString()).not.toMatch(/workforce-core|createSim|Sunny Side/);
    }
  });

  it("has nothing made up and no private look in any file it serves", async () => {
    const seen = await scriptFiles(await signIn());
    expect(seen.size).toBeGreaterThan(25);
    for (const [path, text] of seen) {
      expect([path, /Sunny Side Dental|Blue Kettle|Marigold Clinic|Nook and Page/.test(text)]).toEqual([path, false]);
      expect([path, text.includes(["private", "skins"].join("-"))]).toEqual([path, false]);
    }
  });
});

describe("the policy", () => {
  it("lets the town page alone run scripts, all of them this server's own", async () => {
    const c = await signIn();
    const page = await c.get("/town");
    expect(page.headers.get("content-security-policy")).toBe(SCENE_CSP);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.text).not.toMatch(/<script(?![^>]*\bsrc=)|\son[a-z]+="|style="|https?:\/\//i);
    expect(page.text).toMatch(/data-town="owner" data-season="(winter|spring|summer|monsoon|autumn)"/);
    for (const path of ["/simple", "/companies", "/companies/acme", "/owner", "/owner/payments", "/help", "/stop", "/devices"]) {
      const r = await c.get(path);
      expect([path, r.status, r.headers.get("content-security-policy")!.replace("; script-src 'self'; connect-src 'self'", "")]).toEqual([path, 200, CONSOLE_CSP]);
      expect([path, r.headers.get("content-security-policy") === CONSOLE_CSP || r.text.includes("passkey")]).toEqual([path, true]);
    }
    const js = await c.get("/town/owner-town/js/main.js");
    expect([js.headers.get("content-type"), js.headers.get("cache-control")]).toEqual(["text/javascript; charset=utf-8", "private, max-age=300"]);
    expect((await c.get("/town/vendor/three.module.min.js")).headers.get("content-type")).toContain("text/javascript");
  });
});

describe("where signing in leads", () => {
  const go = async (c: ConsoleClient, path: string, accept: string) => {
    const r = await raw(path, { cookie: c.cookieString(), accept });
    return [r.status, r.headers.location ?? null];
  };
  it("takes a browser asking for / to the town, and keeps the same home in words one click away both ways", async () => {
    const c = await signIn();
    expect(await go(c, "/", "text/html,application/xhtml+xml,*/*;q=0.8")).toEqual([303, "/town?start"]);
    expect(await go(c, "/simple", "text/html")).toEqual([200, null]);
    // A program, not a browser, gets the page it asked for.
    expect(await go(c, "/", "*/*")).toEqual([200, null]);
    for (const path of ["/simple", "/companies", "/owner", "/help"]) expect([path, (await c.get(path)).text.includes('<a href="/town">The town</a>')]).toEqual([path, true]);
    expect((await c.get("/town")).text).toContain('href="/simple"');
  });
});

describe("the feed", () => {
  it("answers only a GET of this site, and is not kept by the browser", async () => {
    const c = await signIn();
    const r = await c.get("/town/feed");
    expect([r.status, r.headers.get("content-type"), r.headers.get("cache-control"), r.headers.get("access-control-allow-origin")]).toEqual([200, "application/json; charset=utf-8", "no-store", null]);
    expect((await raw("/town/feed", { cookie: c.cookieString(), "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await c.post("/town/feed", {})).status).toBe(404);
  });

  it("holds each company as the Companies pages show it", async () => {
    const f = await feedOf(await signIn());
    const by = Object.fromEntries(f.companies.map((x: any) => [x.id, x]));
    // Oldest first, so that a company keeps its plot when another arrives.
    expect(f.companies.map((x: any) => x.id)).toEqual(["acme", "shut", "empty"]);
    expect(Object.keys(by.acme).sort()).toEqual(["aiKey", "departments", "feedback", "health", "help", "id", "lastUsed", "name", "test", "why", "work"]);
    expect([by.acme.health, by.shut.health, by.empty.health, by.empty.name]).toEqual(["needs", "closed", "noadmin", "<b>Empty</b> Co"]);
    expect([by.acme.feedback, by.acme.help, by.acme.aiKey, by.acme.work.asked, by.acme.work.finished]).toEqual([1, 1, "set, not tested", 1, 1]);
    expect(by.acme.departments).toContainEqual({ slug: "sales", name: "Sales" });
  });

  it("has for each house its counts, and links only to pages the console has", async () => {
    const c = await signIn();
    const f = await feedOf(c);
    expect(f.letters).toEqual([{ id: expect.any(Number), company: "acme", stars: 2, topic: "Files", date: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }]);
    expect([f.help.urgent, f.help.waiting, f.help.messages]).toEqual([1, 1, [{ id: expect.any(String), company: "acme", urgent: true }]]);
    // Custom agents have left the product: a request still stored is nowhere in the town.
    expect(JSON.stringify(f)).not.toMatch(/maker|Agent requests|agent request/i);
    for (const w of f.waiting) expect([w.href, (await c.get(w.href)).status]).toEqual([w.href, 200]);
    for (const h of [`/help/t/${f.help.messages[0].id}`, "/companies/acme", "/owner", "/owner/payments"]) expect([h, (await c.get(h)).status]).toEqual([h, 200]);
  });

  it("counts what waits exactly as the simple page does", async () => {
    const c = await signIn();
    const f = await feedOf(c);
    const home = (await c.get("/simple")).text;
    const listed = [...home.matchAll(/<a href="(\/[a-z]+)">([^<:]+): (\d+)<\/a><\/li>/g)].map((m) => [m[1], m[2], Number(m[3])]);
    expect(listed.length).toBeGreaterThan(1);
    expect(f.waiting.filter((w: any) => w.count > 0 && listed.some((l) => l[1] === w.label)).map((w: any) => [w.href, w.label, w.count]).sort()).toEqual([...listed].sort());
    // The maker's pages are gone from the console too, though a request is still stored.
    expect(listed.map((l) => l[0])).not.toContain("/maker");
    expect(f.waiting.map((w: any) => w.href)).not.toContain("/maker");
  });

  it("holds no question, answer, file name, person, feedback or help text, key, or money", async () => {
    const c = await signIn();
    const text = (await c.get("/town/feed")).text;
    expect(text).not.toMatch(new RegExp(SECRET, "i"));
    expect(text).not.toMatch(/Zq9x|@acme\.test|Boss|paise|percent|capMicro|spent|₹|csrf|_csrf/i);
    expect((await c.get("/town")).text).not.toMatch(new RegExp(SECRET, "i"));
  });

  it("says when agents are stopped and backups need the owner", async () => {
    const c = await signIn();
    expect((await feedOf(c)).notices).toEqual({ stopped: false, backups: false });
    await c.get("/stop");
    expect((await c.post("/stop/set", { project: "", reason: "made up" })).status).toBe(303);
    await api.owner("ws_owner_help_event", "owner", "backup_failed", null, "made-up-1");
    const f = await feedOf(c);
    expect([f.notices.stopped, f.notices.backups]).toEqual([true, true]);
    expect((await c.get("/town")).text).toContain("Agents are stopped");
  });

  it("changes nothing", async () => {
    const c = await signIn();
    const count = async () => (await db.pool.query(`SELECT (SELECT count(*) FROM wf.ws_help_messages) + (SELECT count(*) FROM wf.audit_log) + (SELECT count(*) FROM wf.ws_notices) AS n`)).rows[0].n;
    const before = await count();
    await feedOf(c);
    await feedOf(c);
    expect(await count()).toBe(before);
  });

  it("does not keep the owner signed in", async () => {
    const c = await signIn();
    for (let minutes = 0; minutes < 28; minutes += 7) {
      clock += 7 * 60_000;
      expect((await c.get("/town/feed")).status).toBe(200);
    }
    clock += 3 * 60_000;
    expect((await c.get("/town/feed")).status).toBe(303);
    expect((await c.get("/simple")).status).toBe(303);
    // Signing out ends it at once.
    const d = await signIn();
    await d.get("/town");
    expect((await d.post("/logout", {})).status).toBe(303);
    expect((await d.get("/town/feed")).status).toBe(303);
  });

  it("is read quickly with sixty companies", async () => {
    for (let i = 0; i < 57; i++) await api.owner("ws_owner_create_company", "owner", `made-up-${i}`, `Made-up company ${i}`);
    const c = await signIn();
    const times: number[] = [];
    let size = 0;
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      const r = await c.get("/town/feed");
      times.push(performance.now() - t);
      size = r.text.length;
    }
    const gz = (await raw("/town/feed", { cookie: c.cookieString(), "accept-encoding": "gzip" })).body.length;
    let plain = 0, packed = 0;
    for (const path of (await scriptFiles(c)).keys()) {
      plain += (await raw(path, { cookie: c.cookieString() })).body.length;
      packed += (await raw(path, { cookie: c.cookieString(), "accept-encoding": "gzip" })).body.length;
    }
    times.sort((a, b) => a - b);
    process.stderr.write(`\nfeed with 60 companies: median ${times[2]!.toFixed(0)} ms, ${size} bytes (${gz} on the wire); town load ${Math.round(plain / 1024)} KB, ${Math.round(packed / 1024)} KB gzipped\n`);
    expect(JSON.parse((await c.get("/town/feed")).text).companies).toHaveLength(60);
    expect(times[2]!).toBeLessThan(2000);
  }, 120_000);
});
