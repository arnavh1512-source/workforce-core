import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../domains/shopify-bi/src/console/auth.ts";
import { createKeyFile } from "../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../src/workspace/server.ts";
import { crawl } from "./crawl.ts";
import { baseConfig, freshDb, type TestDb } from "./helpers.ts";
import { makers, WORK } from "./outcome-helpers.ts";
import { agents, calls, files, newHash, sha } from "./workspace-helpers.ts";

/**
 * Every company page, for a person of one department: nothing of another
 * department, whatever kind of thing it is (ADR-0042, 0043, 0048, 0055, 0056).
 * Every text planted in Finance, Sales and Front desk holds SECRET; Hana is in HR.
 */
const SECRET = "zarzuela";
const s = (what: string) => `${SECRET} ${what}`;
let db: TestDb, pool: pg.Pool, server: WorkspaceServer, base = "";
const dir = mkdtempSync(join(tmpdir(), "wf-dept-"));
let cookie: Record<"boss" | "hana", string>;
const ids: string[] = [];

beforeAll(async () => {
  db = await freshDb();
  const api = calls(db.pool);
  const mk = makers(db.pool);
  const boss = await api.company("acme");
  const fay = await api.person(boss, `${SECRET}fay`, ["finance", "sales", "front_desk"]);
  const hana = await api.person(boss, "hana", ["hr"]);
  const f = files(api), a = agents(db.pool, api);

  // Files: one kept, one in the bin, one sent by Courier between two departments that are not HR.
  const file = await f.add(fay.token, "finance", `${SECRET}-budget.csv`);
  const gone = await f.add(fay.token, "finance", `${SECRET}-old.csv`);
  await api.member("ws_file_remove", fay.token, gone);
  const parcel = await api.member("ws_parcel_send_file", fay.token, file, "sales", s("note on a parcel")) as string;
  const request = await api.member("ws_parcel_send_request", fay.token, "finance", "sales", s("request title"), s("request note")) as string;
  await api.member("ws_parcel_return", fay.token, request, s("return reason"));
  // Another person's Inbox, with a suggestion and a question.
  const item = await a.drop(fay.token, "finance", `${SECRET}-drop.txt`, s("words in a file"));
  await a.suggest((await a.claim())!, "finance", { sure: false, why: s("why the sorter thinks so"), missing: [s("missing thing")] });
  await a.drop(fay.token, "finance", `${SECRET}-other.txt`, s("more words"));
  await a.ask((await a.claim())!, ["finance", "sales"], { text: s("question from the sorter") });
  // Asked and regular work, and finished work of each maker.
  await api.member("ws_schedule_set", boss.token, "finance", s("regular work"), "week", 1);
  await mk.draft("acme", { business: s("Cafe"), body: s("draft body") });
  await mk.diagnosis("acme", { title: s("check-up title"), summary: s("summary"), claim: s("claim"), files: [`${SECRET}.csv`] });
  await mk.diagnosis("acme", { title: s("mixed title"), domains: ["hr"] }); // a check-up that mixes departments: admins only
  const asked = await api.member("ws_ask", fay.token, "sales", s("asked question")) as string;
  const job = (await mk.askClaim())!;
  await mk.askFinish(job.ask, job.fence, { ...WORK, title: s("answer title"), answer: s("answer"), agent: s("helper") });
  await mk.dash.run();
  const results = (await db.pool.query(`SELECT id, department FROM wf.ws_results`)).rows as Array<{ id: string; department: string }>;
  const sales = results.find((r) => r.department === "sales")!.id;
  await api.member("ws_result_change", fay.token, sales, s("my version"), null, null);
  await api.member("ws_result_not_right", fay.token, sales, s("why it is not right"));
  await api.member("ws_ask", fay.token, "finance", s("still asked"));
  await api.member("ws_stop", boss.token, "made-up reason everyone may read");

  for (const r of results) ids.push(...["", "/evidence/0", "/copy"].map((x) => `/outcome/results/${r.id}${x}`));
  ids.push(`/files/${file}`, `/files/${file}/history`, `/files/${file}/image`, `/files/${gone}`, `/parcels/${parcel}`, `/parcels/${request}`, `/inbox/${item}`, `/outcome/asks/${asked}`);

  const keyFile = join(dir, "master.key");
  createKeyFile(keyFile);
  pool = new pg.Pool({ ...baseConfig(), database: db.name, max: 5, options: "-c role=wf_member" });
  pool.on("error", () => {});
  server = new WorkspaceServer({ pool, masterKeyFile: keyFile, passwords: { hash: hashPassword, verify: verifyPassword } });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  const web = async (email: string) => {
    const token = `${newHash().slice(0, 43)}`;
    const u = (await api.lookup("acme", email))[0]!;
    await api.member("ws_session_create", u.user_id, u.password_hash, sha(token), "c".repeat(43));
    return `wfw_session=${token}`;
  };
  cookie = { boss: await web(boss.email), hana: await web(hana.email) };
});
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await db?.drop();
  rmSync(dir, { recursive: true, force: true });
});

const get = (who: keyof typeof cookie) => async (path: string) => {
  const r = await fetch(base + path, { headers: { cookie: cookie[who] }, redirect: "manual" });
  return { status: r.status, text: await r.text(), disposition: r.headers.get("content-disposition") ?? "" };
};
/** Pages nothing links to, and other departments' addresses typed in by hand. */
const typed = () => [
  "/", "/outcome", "/drop", "/suggestions", "/questions", "/account", "/devices", "/maker", "/feedback", "/help", "/guide", "/guide?q=budget", "/guide?q=where+is+the+request",
  "/outcome?q=title", "/outcome?kind=list", "/people", "/changes", "/stop", "/ai-key", "/left", "/sales-leads", "/sign-in-rules",
  ...["finance", "sales", "reports", "front_desk", "hr"].flatMap((d) => ["", "?q=budget", "/bin", "/inbox", "/courier", "/courier?box=sent", "/courier/send", "/ask", "/agent"].map((x) => `/d/${d}${x}`)),
  ...["finance", "sales"].map((d) => `/outcome?department=${d}`),
  ...ids,
];

describe("a person of one department", () => {
  it("the planted words are really there for an admin, on many pages", async () => {
    const pages = await crawl(get("boss"), typed());
    const holding = [...pages].filter(([, p]) => p.text.toLowerCase().includes(SECRET)).map(([path]) => path);
    expect(holding.length).toBeGreaterThan(20);
  });

  it("sees none of another department's on any page", async () => {
    const pages = await crawl(get("hana"), typed());
    expect(pages.size).toBeGreaterThan(60);
    for (const [path, p] of pages) {
      expect(p.status, path).toBeLessThan(500);
      // A colleague's name is the company's, not a department's; her own department's work shows none.
      expect(p.text.toLowerCase(), path).not.toContain(SECRET);
    }
  });

  it("cannot download another department's file or result, by any address", async () => {
    // The crawl does not follow downloads, so each is asked for here: refused, and no file name in the answer.
    const downloads = ids.flatMap((path) => (/^\/files\/[^/]+$|^\/parcels\/[^/]+$|^\/inbox\/[^/]+$/.test(path) ? [`${path}/download`] : /^\/outcome\/results\/[^/]+$/.test(path) ? ["pdf", "docx", "xlsx"].map((f) => `${path}/${f}`) : []));
    expect(downloads.length).toBeGreaterThan(5);
    let real = 0;
    for (const path of downloads) {
      if ((await get("boss")(path)).status !== 404) real++;
      const p = await get("hana")(path);
      // Not found, and not an error from further on (the test's key opens no file: getting that far is 500).
      expect(p.status, path).toBe(404);
      expect((p.text + p.disposition).toLowerCase(), path).not.toContain(SECRET);
    }
    expect(real).toBeGreaterThan(3); // the addresses are real ones
  });
});
