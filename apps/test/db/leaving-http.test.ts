import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig } from "../../../test/db/helpers.ts";

/** A company takes its data with it, and is erased from the command line (ADR-0099), as people do it. Made-up data only. */
const PW = "a long test password";
let w: RunnerWorld;
let server: WorkspaceServer;
let base: string;
let memberPool: pg.Pool;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "wf-leave-"));
  w = await runnerWorld();
  memberPool = new pg.Pool({ ...adminConfig(), database: w.db.name, max: 4, options: "-c role=wf_member" });
  memberPool.on("error", () => {});
  server = new WorkspaceServer({ pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: w.masterKeyFile });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await memberPool?.end();
  await w?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A browser with a cookie jar. */
class Browser {
  readonly jar = new Map<string, string>();
  readonly base: string;
  constructor(at: string = base) {
    this.base = at;
  }
  private async send(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
    const res = await fetch(this.base + path, {
      method,
      redirect: "manual",
      body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }), ...headers },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
  }
  get(path: string) {
    return this.send("GET", path);
  }
  post(path: string, fields: Array<[string, string]> | Record<string, string> = {}, headers: Record<string, string> = {}) {
    return this.send("POST", path, new URLSearchParams(fields as Record<string, string>).toString(), headers);
  }
  async csrf() {
    return /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
  }
  /** A POST from one of my own pages. */
  async act(path: string, fields: Array<[string, string]> = []) {
    return this.post(path, [["_csrf", await this.csrf()], ...fields]);
  }
  /** A file dropped in the first upload form of a page. */
  async upload(path: string, name: string, data: string) {
    const form = new FormData();
    form.set("_csrf", await this.csrf());
    form.set("file", new Blob([data]), name);
    const res = await fetch(this.base + path, { method: "POST", redirect: "manual", body: form, headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    return { status: res.status, location: res.headers.get("location") };
  }
  async openForm(path: string) {
    const page = await this.get(path);
    return { page, token: /name="form_token" value="([^"]+)"/.exec(page.text)?.[1] ?? "" };
  }
  async signIn(company: string, email: string, password = PW) {
    const { token } = await this.openForm("/login");
    return this.post("/login", { form_token: token, company, email, password });
  }
  async accept(link: string, password = PW, again = password) {
    const path = new URL(link).pathname;
    const { token } = await this.openForm(path);
    return this.post(path, { form_token: token, password, again });
  }
}

const linkIn = (text: string) => /<pre>(http[^<]+)<\/pre>/.exec(text)![1]!;
async function company(id: string) {
  await w.api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await w.api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  const boss = new Browser();
  await boss.accept(`${base}/invite/${token}`);
  await boss.signIn(id, `boss@${id}.test`);
  return boss;
}
async function staff(admin: Browser, id: string, name: string, departments: string[]) {
  const res = await admin.act("/people/invite", [["email", `${name}@${id}.test`], ["name", name], ...departments.map((d) => ["department", d] as [string, string])]);
  const b = new Browser();
  await b.accept(linkIn(res.text));
  await b.signIn(id, `${name}@${id}.test`);
  return b;
}
const work = async () => {
  while (await w.runner().runOnce());
  for (let i = 0; i < 6; i++) await w.carry();
};
/** The whole copy, unpacked by another program: path to contents. */
async function copyOf(b: Browser, fields: Array<[string, string]> = []): Promise<{ status: number; text: string; files: Map<string, Buffer> }> {
  const res = await fetch(`${base}/your-data/copy`, {
    method: "POST", redirect: "manual", headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; "), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams([["_csrf", await b.csrf()], ...fields]).toString(),
  });
  const data = Buffer.from(await res.arrayBuffer());
  if (res.headers.get("content-type") !== "application/zip") return { status: res.status, text: data.toString("utf8"), files: new Map() };
  expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="Company [a-z]+ data \d{4}-\d\d-\d\d\.zip"/);
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  const at = mkdtempSync(join(dir, "zip-"));
  writeFileSync(join(at, "x.zip"), data);
  execFileSync("python3", ["-I", "-c", "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nz.extractall(sys.argv[2])", join(at, "x.zip"), join(at, "out")]);
  const files = new Map((readdirSync(join(at, "out"), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => { const p = join(e.parentPath, e.name); return [p.slice(join(at, "out").length + 1), readFileSync(p)] as const; }));
  return { status: res.status, text: "", files };
}
const CONFIRM: Array<[string, string]> = [["fresh_action", "take_data"], ["fresh_target", ""], ["fresh_password", PW]];
const orders = "Date,Customer,Amount\n2026-12-01,Made-up Traders,100\n";

describe("taking a copy", () => {
  it("gives an admin who confirms it is them every file as it was, every answer, and lists with names in place of ids", async () => {
    const boss = await company("leaver"), other = await company("stayer");
    const sam = await staff(boss, "leaver", "sam", ["sales"]);
    await sam.upload("/d/sales/files", "orders.csv", orders);
    await sam.upload("/d/sales/files", "gone.txt", "removed later");
    await other.upload("/d/sales/files", "secret-of-stayer.txt", "not yours");
    const gone = /\/files\/([0-9a-f-]{36})"[^>]*>(?:<[^>]+>)*gone/.exec((await sam.get("/d/sales")).text)![1]!;
    expect((await sam.act(`/files/${gone}/remove`)).status).toBe(303);
    await sam.act("/meet/sales/practice");
    await work();
    // Not for staff, and not without confirming.
    expect((await sam.get("/your-data")).status).toBe(403);
    expect((await copyOf(sam)).status).toBe(403);
    const asked = await copyOf(boss);
    expect([asked.status, asked.text.includes("Before you download a copy of all your company&#39;s data, confirm it is you")]).toEqual([403, true]);
    const page = (await boss.get("/your-data")).text;
    expect(page).toContain("Download everything");
    const { status, files } = await copyOf(boss, CONFIRM);
    expect(status).toBe(200);
    expect(files.get("Files/Sales/orders.csv")!.toString()).toBe(orders);
    expect(files.get("Bin (removed files)/Sales/gone.txt")!.toString()).toBe("removed later");
    const answers = [...files.keys()].filter((f) => f.startsWith("Answers/"));
    expect(answers.length).toBeGreaterThan(0);
    expect(files.get(answers[0]!)!.subarray(0, 2).toString()).toBe("PK"); // a Word file
    expect(files.get("Lists/People.csv")!.toString()).toContain("sam,sam@leaver.test,no,active");
    expect(files.get("Lists/History of changes.csv")!.toString()).toMatch(/Boss,Downloaded a copy of all the company's data/);
    const all = [...files].filter(([f]) => !f.startsWith("Answers/")).map(([f, d]) => f + d.toString()).join("\n");
    expect(all).not.toMatch(/stayer|not yours|scrypt|[0-9a-f]{8}-[0-9a-f]{4}-4/);
    expect(files.get("READ ME.txt")!.toString()).toContain("Company leaver: a copy of your company's data");
    // What the answer page shows as new stays new: a copy is not a reading.
    expect((await w.db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_results WHERE company = 'leaver' AND opened_at IS NOT NULL`)).rows[0].n).toBe(0);
  });

  it("breaks off rather than hand over half as if it were all", async () => {
    const boss = await company("broken");
    await boss.upload("/d/sales/files", "a.csv", orders);
    await boss.upload("/d/sales/files", "b.csv", orders);
    // One damaged file is named, and the others still come.
    await w.db.pool.query(`ALTER TABLE wf.ws_blobs DISABLE TRIGGER USER; UPDATE wf.ws_blobs SET content = decode(repeat('00', octet_length(content)), 'hex') WHERE id = (SELECT blob_id FROM wf.ws_files WHERE company = 'broken' AND name = 'a.csv'); ALTER TABLE wf.ws_blobs ENABLE TRIGGER USER`);
    const { files } = await copyOf(boss, CONFIRM);
    expect([files.has("Files/Sales/a.csv"), files.has("Files/Sales/b.csv"), files.get("COULD NOT BE READ.txt")!.toString().includes("Files/Sales/a.csv")]).toEqual([false, true, true]);
    // The database goes away in the middle: no whole file is given.
    await w.db.pool.query(`ALTER FUNCTION wf.ws_leave_file(text, uuid) RENAME TO ws_leave_file_away`);
    try { await expect(copyOf(boss, CONFIRM)).rejects.toThrow(); } finally { await w.db.pool.query(`ALTER FUNCTION wf.ws_leave_file_away(text, uuid) RENAME TO ws_leave_file`); }
    expect((await boss.get("/your-data")).status).toBe(200);
  });
});

/** The command as the owner runs it. `typed`: at a keyboard; without it there is none. */
function command(args: string[], typed?: string) {
  const env = { ...process.env, PGDATABASE: w.db.name, DATABASE_URL: "", WF_BACKUP_DIR: join(dir, "backups"), USER: "AK" };
  const cli = resolve(import.meta.dirname, "../../../src/cli/company-erase.ts"), node = [process.execPath, "--experimental-strip-types", "--no-warnings", cli, ...args];
  const r = typed === undefined ? spawnSync(node[0]!, node.slice(1), { cwd: dir, env, encoding: "utf8", timeout: 60_000 })
    : spawnSync("python3", ["-I", "-c", `import pty,os,sys,select
pid,fd=pty.fork()
if pid==0: os.execv(sys.argv[2],sys.argv[2:])
out=b"";sent=False
while True:
    try: d=os.read(fd,4096)
    except OSError: break
    if not d: break
    out+=d
    if not sent and b"to erase it:" in out: os.write(fd,sys.argv[1].encode()+b"\\r"); sent=True
sys.stdout.write(out.decode("utf8","replace")); sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid,0)[1]))`, typed, ...node], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
}

describe("leaving for good", () => {
  it("an admin asks, another takes it back, asks again, and after the fourteen days the owner erases it by hand", async () => {
    const boss = await company("quits"), stays = await company("remains");
    await boss.upload("/d/sales/files", "orders.csv", orders);
    await stays.upload("/d/sales/files", "keep.csv", orders);
    const ask = (id: string) => boss.act("/your-data/erase", [["company", id], ["fresh_action", "erase_company"], ["fresh_target", "quits"], ["fresh_password", PW]]);
    expect((await boss.act("/your-data/erase", [["company", "quits"]])).text).toContain("ask for everything of your company to be erased, confirm it is you");
    expect((await ask("remains")).status).toBe(400);
    expect((await ask("quits")).location).toBe("/your-data?asked=1");
    const page = (await boss.get("/your-data")).text;
    expect(page).toMatch(/for everything of Company quits to be erased for good/);
    expect(page).toContain("Keep our data");
    expect((await boss.act("/your-data/keep")).location).toBe("/your-data?kept=1");
    expect((await boss.get("/your-data")).text).not.toContain("Keep our data");
    await ask("quits");
    expect(command([]).text).toMatch(/quits: asked \S+, may be erased from \d{4}/);
    expect(command(["quits", "--no-backups"], "quits")).toMatchObject({ code: 1, text: expect.stringMatching(/waiting time runs until/) });
    await w.db.pool.query(`UPDATE wf.ws_leaving SET asked_at = asked_at - interval '15 days', erase_from = erase_from - interval '15 days'`);
    // Without a keyboard, or with another word, nothing happens.
    expect(command(["quits", "--no-backups"])).toMatchObject({ code: 1, text: expect.stringMatching(/typed at a keyboard/) });
    expect(command(["quits", "--no-backups"], "yes").text).toContain("Nothing was erased");
    expect((await boss.get("/your-data")).status).toBe(200);
    // The list beside the backups cannot be written: nothing is erased, and it says so.
    expect(command(["quits"], "quits")).toMatchObject({ code: 1, text: expect.stringMatching(/list beside the backups could not be written/) });
    expect((await boss.get("/your-data")).status).toBe(200);
    mkdirSync(join(dir, "backups"));
    const done = command(["quits"], "quits");
    expect(done.text).toContain("Erased. The confirmation to send them:");
    expect(done.code).toBe(0);
    const paper = readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith("erased-quits-"))!), "utf8");
    expect(paper).toContain("Company quits (id quits)");
    expect(readFileSync(join(dir, "backups", "removals.jsonl"), "utf8")).toContain('"kind":"company","project":"quits"');
    expect((await boss.get("/your-data")).location).toBe("/login");
    expect((await new Browser().signIn("quits", "boss@quits.test")).status).not.toBe(303);
    expect((await stays.get("/d/sales")).text).toContain("keep.csv");
    expect(command(["quits"]).text).toContain("nobody asked");
    expect(command([]).text).toMatch(/erased \S+: Company quits \(quits\)/);
  }, 120_000);

  it("a company that asked in writing gets the same fourteen days, and its admins are told", async () => {
    const boss = await company("letter");
    expect(command(["letter", "--asked", ""]).text).toContain("say how and when they asked");
    expect(command(["letter", "--asked", "letter of 3 January"]).text).toContain("Company letter may be erased from");
    expect((await boss.get("/")).text).toContain("As your company asked in writing");
    expect(command(["letter", "--asked", "again"]).text).toContain("asked already");
    expect((await boss.act("/your-data/keep")).location).toBe("/your-data?kept=1");
  }, 60_000);
});
