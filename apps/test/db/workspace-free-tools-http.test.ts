import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import type { Project } from "../../../src/agents/projects.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { baseConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { makers } from "../../../test/db/outcome-helpers.ts";
import { calls, sha } from "../../../test/db/workspace-helpers.ts";

/** The free tools pages over HTTP (ADR-0072). The entries are made up. */
const project = (id: string, department: string, over: Partial<Project> = {}): Project => ({
  id, department, name: `Name ${id}`, need: `Need ${id} in one place`, what: `What ${id} is, in plain words.`, repo: `https://github.com/made-up/${id}`, site: `https://${id}.example.org`,
  licence: "MIT", setup: "easy", careful: `Careful with ${id} and <tags>.`, checked: "2026-12-01", sources: ["https://example.org/a", "https://example.org/b"], ...over,
});
const LIST = [project("books", "finance"), project("parts", "finance", { licence: "mixed", setup: "it_person" }), project("gone", "finance", { off: true }), project("pages", "general"), project("shelf", "inventory")];

let db: TestDb;
let pool: pg.Pool;
let server: WorkspaceServer, none: WorkspaceServer;
let base = "", bare = "";
const dir = mkdtempSync(join(tmpdir(), "wf-free-http-"));
const cookies: Record<string, string> = {};
let resultId = "";

beforeAll(async () => {
  db = await freshDb();
  const api = calls(db.pool);
  const boss = await api.company("acme");
  const fay = await api.person(boss, "fay", ["finance"]);
  const sam = await api.person(boss, "sam", ["sales"]);
  const olive = await api.person(boss, "olive", ["outcome"]);
  for (const who of [boss, fay, sam, olive]) {
    const name = who.email.split("@")[0]!;
    const token = `${name}${"x".repeat(40)}`;
    const u = (await api.lookup(who.company, who.email))[0]!;
    await api.member("ws_session_create", u.user_id, u.password_hash, sha(token), "c".repeat(43));
    cookies[name] = `wfw_session=${token}`;
  }
  const mk = makers(db.pool);
  await mk.diagnosis("acme", { title: "Money check", tryNext: ["Try https://books.example.org for this, not https://unknown.example.org today."] });
  await mk.dash.run();
  resultId = (await db.pool.query(`SELECT id FROM wf.ws_results`)).rows[0]!.id;
  const keyFile = join(dir, "master.key");
  createKeyFile(keyFile);
  pool = new pg.Pool({ ...baseConfig(), database: db.name, max: 5, options: "-c role=wf_member" });
  pool.on("error", () => {});
  const o = { pool, masterKeyFile: keyFile, passwords: { hash: hashPassword, verify: verifyPassword } };
  server = new WorkspaceServer({ ...o, projects: LIST });
  none = new WorkspaceServer(o);
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
  bare = `http://127.0.0.1:${await none.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await none?.close();
  await pool?.end();
  await db?.drop();
  rmSync(dir, { recursive: true, force: true });
});
const get = async (who: string, path: string, at = base) => {
  const r = await fetch(at + path, { headers: { cookie: cookies[who]! }, redirect: "manual" });
  return { status: r.status, text: await r.text() };
};

describe("free tools pages", () => {
  it("lists the department's tools, then the ones for every department, in plain words", async () => {
    const { status, text } = await get("fay", "/d/finance/free-tools");
    expect(status).toBe(200);
    expect(text).toContain("Free tools for Finance");
    expect(text).toContain("These programs are made by others and free to use, a few only with conditions. We only suggest them: nothing is installed, and we do not check how safe they are. Ask somebody who knows computers before you use one.");
    for (const s of ["Need books in one place", "Name books", "What books is, in plain words.", 'href="https://books.example.org" rel="noopener noreferrer"', "free to use", "free with conditions: read them first", "a person who is good with computers, following a guide", "an IT person: it needs a server", "Careful with books and &lt;tags&gt;.", "Last looked at"]) expect(text, s).toContain(s);
    expect(text).not.toContain("Name gone");
    expect(text).not.toContain("Name shelf");
    expect(text.indexOf("Name parts")).toBeLessThan(text.indexOf("For every department"));
    expect(text.indexOf("For every department")).toBeLessThan(text.indexOf("Name pages"));
    expect(text).toMatch(/<a href="\/help">Want one set up for you\? Ask AK\.<\/a>/);
  });
  it("is linked from the tools page, and is only for the department's people", async () => {
    expect((await get("fay", "/d/finance/tools")).text).toContain('href="/d/finance/free-tools"');
    expect((await get("boss", "/d/finance/free-tools")).status).toBe(200);
    const other = await get("sam", "/d/finance/free-tools");
    expect(other.status).toBe((await get("sam", "/d/finance/tools")).status);
    expect(other.status).not.toBe(200);
    expect(other.text).not.toContain("Name books");
  });
  it("there is no page for Outcome", async () => {
    expect((await get("olive", "/d/outcome/free-tools")).status).toBe(404);
    expect((await get("boss", "/d/outcome/free-tools")).status).toBe(404);
  });
  it("says so when there is no list", async () => {
    const { status, text } = await get("fay", "/d/finance/free-tools", bare);
    expect(status).toBe(200);
    expect(text).toContain("There is no list yet.");
  });
  it("a listed address in a result is a link, any other is words", async () => {
    const { text } = await get("fay", `/outcome/results/${resultId}`);
    expect(text).toContain('<a href="https://books.example.org" rel="noopener noreferrer">https://books.example.org</a>');
    expect(text).toContain("https://unknown.example.org");
    expect(text).not.toContain('href="https://unknown.example.org"');
    expect((await get("fay", `/outcome/results/${resultId}`, bare)).text).not.toContain('href="https://books.example.org"');
  });
});
