import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls, files } from "../../../test/db/workspace-helpers.ts";
import { townFiles } from "../../town-files.ts";

/** The town on the company site over HTTP (ADR-0083). Made-up data only. */
const PW = "a long test password";
const STRICT = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const TOWN = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let server: WorkspaceServer;
let plain: WorkspaceServer;
let base: string;
let plainBase: string;
let dir: string;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
  pool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-town-"));
  createKeyFile(join(dir, "master.key"));
  const o = { pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key") };
  server = new WorkspaceServer({ ...o, town: townFiles() });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
  plain = new WorkspaceServer(o);
  plainBase = `http://127.0.0.1:${await plain.listen(0, "127.0.0.1")}`;
  await api.owner("ws_owner_create_company", "owner", "acme", "Acme <i>& Sons</i>");
  const hash = await hashPassword(PW);
  await api.owner("ws_owner_invite_admin", "owner", "acme", "boss@acme.test", "Boss", tokenHash("boss"));
  await api.member("ws_invite_accept", tokenHash("boss"), hash);
  const token = await api.signIn("acme", "boss@acme.test");
  await api.member("ws_invite_user", token, "sam@acme.test", "Sam", ["sales"], false, tokenHash("sam"));
  await api.member("ws_invite_accept", tokenHash("sam"), hash);
});
afterAll(async () => {
  await server?.close();
  await plain?.close();
  await pool?.end();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

class Browser {
  readonly jar = new Map<string, string>();
  private readonly at: string;
  constructor(at = base) {
    this.at = at;
  }
  async send(method: string, path: string, body?: string, extra: Record<string, string> = {}) {
    const res = await fetch(this.at + path, {
      method, redirect: "manual", body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }), ...extra },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location"), headers: res.headers };
  }
  get = (path: string, extra?: Record<string, string>) => this.send("GET", path, undefined, extra);
  async act(path: string, fields: Array<[string, string]> = []) {
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
    return this.send("POST", path, new URLSearchParams([["_csrf", csrf], ...fields]).toString());
  }
  async signIn(who = "boss") {
    const token = /name="form_token" value="([^"]+)"/.exec((await this.get("/login")).text)![1]!;
    return this.send("POST", "/login", new URLSearchParams({ form_token: token, company: "acme", email: `${who}@acme.test`, password: PW }).toString());
  }
}
const signedIn = async (who = "boss", at = base) => {
  const b = new Browser(at);
  await b.signIn(who);
  return b;
};
/** The path exactly as written: fetch would tidy away the dots. */
const raw = (path: string) => new Promise<number>((done, failed) => {
  const u = new URL(base);
  request({ host: u.hostname, port: u.port, path, headers: { host: u.host } }, (res) => { res.resume(); done(res.statusCode!); }).on("error", failed).end();
});
/** Every address the page and what it loads ask the site for. */
async function served(): Promise<Map<string, string>> {
  const b = await signedIn();
  const out = new Map<string, string>([["/town", (await b.get("/town")).text]]);
  const queue = [...out.get("/town")!.matchAll(/(?:src|href)="(\/town\/[^"]+)"/g)].map((m) => m[1]!);
  while (queue.length) {
    const path = queue.pop()!;
    if (out.has(path)) continue;
    const res = await fetch(base + path);
    expect([path, res.status]).toEqual([path, 200]);
    const text = await res.text();
    out.set(path, text);
    for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g)) {
      if (!m[1]!.startsWith(".") && !m[1]!.startsWith("/")) continue;
      queue.push(new URL(m[1]!, base + path).pathname);
    }
  }
  return out;
}

describe("landing after sign-in", () => {
  it("is the simple desk for everybody who has not chosen the town, with the town one press away", async () => {
    for (const who of ["sam", "boss"]) {
      const b = await signedIn(who);
      expect((await b.get("/town?start")).location, who).toBe("/");
      const desk = await b.get("/", { "sec-fetch-site": "none" });
      expect([desk.status, desk.location], who).toEqual([200, null]);
      expect(desk.text, who).toContain('href="/town"');
      expect((await b.get("/town")).status, who).toBe(200);
    }
  });

  it("is the desk where the site was started without a town", async () => {
    expect((await new Browser(plainBase).signIn()).location).toBe("/");
    const p = await signedIn("boss", plainBase);
    expect((await p.get("/town")).status).toBe(404);
    expect((await p.get("/town/js/main.js")).status).toBe(404);
    expect((await p.get("/")).text).not.toContain('href="/town"');
    expect((await p.get("/account")).text).not.toContain("/town/start");
  });

  it("is the town for whoever chose it and opens the site, and the simple page when asked for inside it", async () => {
    const b = await signedIn("sam");
    await b.act("/town/start", [["start", "town"]]);
    const open = async (path: string, from: string) => {
      const res = await b.get(path, { "sec-fetch-site": from });
      return [res.status, res.location];
    };
    expect(await open("/", "none")).toEqual([303, "/town?start"]);
    expect(await open("/?hop=1", "same-origin")).toEqual([303, "/town?start"]);
    expect(await open("/", "same-origin")).toEqual([200, null]);
    expect(await open("/?why=phone", "none")).toEqual([200, null]);
    // Whoever chose the simple page gets it, without going round in a circle.
    await b.act("/town/start", [["start", "desk"]]);
    expect(await open("/town?start", "none")).toEqual([303, "/"]);
    expect(await open("/", "none")).toEqual([200, null]);
  });

  it("wears the day's season, unless the person wants it quiet", async () => {
    const b = await signedIn("sam");
    expect((await b.get("/town")).text).toMatch(/<html lang="en" data-town="company" data-season="(winter|spring|summer|monsoon|autumn)"/);
    await b.act("/look", [["choice", "off"]]);
    expect((await b.get("/town")).text).not.toContain("data-season");
  });

  it("keeps each person's choice of where to start, in a cookie of this browser", async () => {
    const b = await signedIn("sam");
    expect((await b.get("/")).text).toContain('href="/town"');
    expect((await b.get("/account")).text).toContain('value="desk" checked');
    expect((await b.get("/town?start")).location).toBe("/");
    const saved = await b.act("/town/start", [["start", "town"]]);
    expect([saved.location, saved.headers.get("set-cookie")]).toEqual(["/account?saved=1", expect.stringMatching(/^wfw_start=[0-9a-f-]{36}\.town; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+/)]);
    expect((await b.get("/account")).text).toContain('value="town" checked');
    expect((await b.get("/town?start")).status).toBe(200);
    // Asked for by name, the town is still shown.
    expect((await b.get("/town")).status).toBe(200);
    // Somebody else on the same computer is not held to it.
    await b.signIn("boss");
    expect((await b.get("/town?start")).location).toBe("/");
    expect((await b.act("/town/start", [["start", "elsewhere"]])).status).toBe(400);
  });

  it("sends a person with a warning about their account to read it first, and shows it over the town", async () => {
    const b = await signedIn("sam");
    await b.act("/town/start", [["start", "town"]]);
    const id = (await db.pool.query(`SELECT u.id FROM wf.ws_users u WHERE u.email = 'sam@acme.test'`)).rows[0].id;
    await db.pool.query(`SELECT wf._ws_notify($1, 'password_reset', 'made-up <b>warning</b>', true)`, [id]);
    expect((await b.get("/town?start")).location).toBe("/?why=notice");
    expect((await b.get("/?why=notice")).text).toContain("made-up &lt;b&gt;warning&lt;/b&gt;");
    const town = (await b.get("/town")).text;
    expect(town).toContain("made-up &lt;b&gt;warning&lt;/b&gt;");
    expect(town).toMatch(/action="\/notices\/\d+\/dismiss"/);
    await b.act(`/notices/${/\/notices\/(\d+)\/dismiss/.exec(town)![1]}/dismiss`);
    expect((await b.get("/town?start")).status).toBe(200);
  });

  it("sends anyone not signed in to the sign-in page", async () => {
    for (const path of ["/town", "/town?start"]) expect((await new Browser().get(path)).location, path).toBe("/login");
  });

  it("says on the desk why it was opened in place of the town", async () => {
    const b = await signedIn("sam");
    for (const [why, words] of [["phone", "small screen"], ["motion", "less movement"], ["webgl", "cannot draw"], ["noscript", "scripts"]] as const) {
      expect((await b.get(`/?why=${why}`)).text, why).toContain(words);
    }
    expect((await b.get("/?why=%3Cscript%3E")).text).not.toContain("<script");
  });
});

describe("the routes", () => {
  type Route = { method: string; path: RegExp };
  const of = (s: WorkspaceServer, kind: "signed" | "open") => (s as unknown as Record<string, Route[]>)[kind]!.map((r) => `${r.method} ${r.path.source}`);

  it("are the site's own, two that need a sign-in, the feed and the files", () => {
    expect(of(server, "signed").filter((r) => !of(plain, "signed").includes(r)).sort()).toEqual(["GET ^\\/town$", "POST ^\\/town\\/start$"]);
    const added = of(server, "open").filter((r) => !of(plain, "open").includes(r));
    // Everything else it opens is one named file.
    expect(added.filter((r) => !/(\\.js|\\.css|\\.woff2)\$$/.test(r))).toEqual(["GET ^\\/town\\/feed$"]);
  });

  it("need this session's own form token and the same origin for the one action", async () => {
    const b = await signedIn("sam"), other = await signedIn("boss");
    expect((await new Browser().send("POST", "/town/start", "start=town")).status).toBe(401);
    const csrf = async (who: Browser) => /name="_csrf" value="([^"]+)"/.exec((await who.get("/account")).text)![1]!;
    for (const [fields, headers] of [["start=town", {}], [`start=town&_csrf=${await csrf(other)}`, {}], [`start=town&_csrf=${await csrf(b)}`, { origin: "http://evil.example" }]] as const) {
      expect((await b.send("POST", "/town/start", fields, headers)).status).toBe(403);
    }
    expect((await b.get("/account")).text).toContain('value="desk" checked');
  });
});

describe("the page", () => {
  it("allows scripts from this site only, there and nowhere else", async () => {
    const b = await signedIn();
    const town = await b.get("/town");
    expect(town.headers.get("content-security-policy")).toBe(TOWN);
    expect(town.headers.get("cache-control")).toBe("no-store");
    for (const path of ["/", "/account", "/d/sales", "/login", "/static/console.css", "/town/js/main.js", "/town/town.css", "/town/nothing", "/town/feed"]) {
      expect((await b.get(path)).headers.get("content-security-policy"), path).toBe(STRICT);
    }
  });

  it("has no inline script or style, falls back without scripts, and writes names as text", async () => {
    const b = await signedIn("boss");
    const page = (await b.get("/town")).text;
    expect(page).not.toMatch(/<style|\sstyle=|\son[a-z]+=|<script(?![^>]*\ssrc=)/i);
    expect(page).toContain('<noscript><meta http-equiv="refresh" content="0; url=/?why=noscript"></noscript>');
    expect(page).toContain("Acme &lt;i&gt;&amp; Sons&lt;/i&gt;");
    expect(page).not.toContain("<i>& Sons");
    expect(page).toContain('data-town="company"');
    expect(page).toMatch(/<a [^>]*href="\/">Simple page<\/a>/);
    expect(page).toContain('action="/logout"');
  });

  it("is made of a fixed list of files, all from this site, and no other path reaches the disk", async () => {
    const all = await served();
    expect([...all.keys()].filter((p) => p.startsWith("/town/vendor/")).sort()).toEqual(["/town/vendor/three.core.min.js", "/town/vendor/three.module.min.js"]);
    expect([...all.keys()]).not.toContain("/town/js/ui.js");
    expect([...all.keys()]).not.toContain("/town/js/chat.js");
    for (const [path, text] of all) {
      expect(text, path).not.toMatch(/from\s*['"]three['"]|import\(\s*['"]three['"]/);
      const outside = [...text.matchAll(/(?:https?:|["'`(=])\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}[^\s"'`)<]*/gi)].map((m) => m[0]).filter((u) => !/\/\/www\.w3\.org\//.test(u));
      // Three.js names its own pages in comments and messages; nothing there is loaded.
      expect(outside.filter((u) => !(path.startsWith("/town/vendor/") && /threejs\.org|github\.com|jcgt\.org|google\.github\.io/.test(u))), path).toEqual([]);
    }
    for (const path of ["/town/js/ui.js", "/town/js/chat.js", "/town/index.html", "/town/README.md", "/town/js/..%2f..%2fserver.ts", "/town/js/%2e%2e/index.html", "/town/vendor/three.cjs", "/town/vendor/package.json", "/town/js/main.js/", "/town/js/main.js%00", "/town//etc/passwd"]) {
      expect([path, await raw(path)]).toEqual([path, 404]);
    }
    for (const path of ["/town/js/../../package.json", "/town/../apps/workspace.ts", "/town/js/..\\..\\x"]) expect([path, (await raw(path)) === 200]).toEqual([path, false]);
  });

  it("brings the site's two typefaces along, from the same address as the rest", async () => {
    const css = (await served()).get("/town/live.css")!;
    const fonts = [...css.matchAll(/url\((fonts\/[a-z0-9-]+\.woff2)\)/g)].map((m) => `/town/${m[1]}`);
    expect(fonts).toHaveLength(3);
    for (const f of fonts) expect([f, (await fetch(base + f)).headers.get("content-type")]).toEqual([f, "font/woff2"]);
    expect((await raw("/town/fonts/LICENSE-Nunito.txt"))).toBe(404);
  });

  it("sends the files packed when asked, and not again when the browser has them", async () => {
    const u = new URL(base + "/town/vendor/three.module.min.js");
    const packed = await new Promise<{ headers: Record<string, unknown>; body: Buffer; status: number }>((done) => {
      request({ host: u.hostname, port: u.port, path: u.pathname, headers: { "accept-encoding": "gzip" } }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d) => parts.push(d));
        res.on("end", () => done({ headers: res.headers, body: Buffer.concat(parts), status: res.statusCode! }));
      }).end();
    });
    expect(packed.headers["content-encoding"]).toBe("gzip");
    expect(packed.headers["cache-control"]).toContain("max-age=");
    expect(gunzipSync(packed.body).length).toBeGreaterThan(packed.body.length * 2);
    const again = await fetch(u, { headers: { "if-none-match": String(packed.headers.etag) } });
    expect(again.status).toBe(304);
  });
});

describe("Getting started", () => {
  it("is on the town and the simple page for an admin while something is missing, and can be closed from either", async () => {
    const boss = await signedIn(), sam = await signedIn("sam");
    const home = (await boss.get("/")).text;
    expect(home).toContain("Getting started");
    for (const [label, href] of [["Install your AI key", "/ai-key"], ["Drop in your first files", "/drop"], ["Give your people their departments", "/people"]]) expect(home).toContain(`<a href="${href}">${label}</a>`);
    expect(home).toContain("Your agents are resting: there is no AI key yet.");
    expect(home.match(/Getting started/g)).toHaveLength(1);
    const theirs = (await sam.get("/")).text;
    expect(theirs).toContain("Your admin has not installed the AI key yet");
    expect(theirs).not.toContain("Getting started");
    expect(JSON.parse((await sam.get("/town/feed")).text)).toMatchObject({ aiKey: "missing", setup: null });
    expect(JSON.parse((await boss.get("/town/feed")).text).setup).toMatchObject({ key: false, people: true });
    expect((await boss.get("/town")).text).toContain('<form id="hide-start" method="post" action="/checklist/hide">');
    expect((await sam.get("/town")).text).not.toContain("hide-start");
    expect((await boss.act("/checklist/hide", [["from", "town"]])).location).toBe("/town");
    expect(JSON.parse((await boss.get("/town/feed")).text).setup).toBeNull();
    expect((await boss.get("/")).text).not.toContain("Getting started");
    expect((await boss.act("/checklist/hide", [["from", "https://evil.example/"]])).location).toBe("/");
  });
});

describe("the feed", () => {
  it("is this person's own, as JSON that is never kept", async () => {
    const boss = await signedIn(), sam = await signedIn("sam");
    const token = await api.signIn("acme", "boss@acme.test");
    await files(api).add(token, "sales", "<img src=x onerror=alert(1)>.txt");
    await api.member("ws_ask_role", token, "hr", "SECRET-QUESTION");
    const res = await boss.get("/town/feed", { "sec-fetch-site": "same-origin" });
    expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control")]).toEqual([200, "application/json; charset=utf-8", "no-store"]);
    const feed = JSON.parse(res.text);
    expect(feed.departments).toHaveLength(13);
    expect(feed.requests[0].whyText).toContain("AI key");
    expect(res.text).not.toContain("SECRET-QUESTION");
    const theirs = JSON.parse((await sam.get("/town/feed")).text);
    expect(theirs.departments.map((d: any) => d.slug)).toEqual(["sales"]);
    expect(theirs.files.map((f: any) => f.name)).toEqual(["<img src=x onerror=alert(1)>.txt"]);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("answers no other site, no other method, and says so plainly once the person is signed out", async () => {
    const b = await signedIn("sam");
    for (const site of ["cross-site", "same-site"]) expect((await b.get("/town/feed", { "sec-fetch-site": site })).status).toBe(403);
    expect((await b.send("POST", "/town/feed", "")).status).toBe(404);
    const anon = await new Browser().get("/town/feed");
    expect([anon.status, anon.headers.get("content-type"), JSON.parse(anon.text)]).toEqual([401, "application/json; charset=utf-8", { signedOut: true }]);
    const session = b.jar.get("wfw_session")!;
    await b.act("/logout");
    b.jar.set("wfw_session", session);
    expect((await b.get("/town/feed")).status).toBe(401);
  });
});
