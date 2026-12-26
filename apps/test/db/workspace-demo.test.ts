import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { adminConfig, adminQuery } from "../../../test/db/helpers.ts";

/** pnpm workspace:demo, end to end: start, sign in over HTTP, stop, remove. */
const SCRIPT = resolve(import.meta.dirname, "../../workspace-demo.ts");
const NAME = `wf_demo_ws_t${randomBytes(3).toString("hex")}`;
const PLAIN = `${NAME}_x`;
const children: ChildProcess[] = [];

function run(args: string[]) {
  const a = adminConfig();
  const env: Record<string, string> = { PATH: process.env.PATH!, WF_DEMO_PORT: "0", WF_DEMO_CONSOLE_PORT: "0" };
  for (const [k, v] of Object.entries({ PGHOST: a.host, PGPORT: a.port, PGUSER: a.user, PGPASSWORD: a.password })) if (v) env[k] = String(v);
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", SCRIPT, ...args], { env });
  children.push(child);
  const out = { text: "" };
  child.stdout.on("data", (d) => (out.text += d));
  child.stderr.on("data", (d) => (out.text += d));
  const exit = new Promise<number | null>((r) => child.on("exit", r));
  return { child, out, exit };
}
const finished = async (args: string[]) => {
  const r = run(args);
  return { code: await r.exit, text: r.out.text };
};
async function ask<T = Record<string, unknown>>(sql: string, args: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ ...adminConfig(), database: "postgres" });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows as T[];
  } finally {
    await c.end();
  }
}
const databases = async (name: string) => (await ask(`SELECT 1 FROM pg_database WHERE datname = $1`, [name])).length;
const roles = async () => (await ask(`SELECT rolname FROM pg_roles WHERE rolname LIKE $1`, [`${NAME}%`])).length;

afterAll(async () => {
  for (const c of children) if (c.exitCode === null) c.kill("SIGKILL");
  for (const n of [NAME, PLAIN]) await adminQuery(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`);
  for (const r of [`${NAME}_m`, `${NAME}_c`, `${NAME}_a`]) await adminQuery(`DROP ROLE IF EXISTS ${r}`);
});

async function browse(url: string, jar: Map<string, string>, fields?: Record<string, string>) {
  const res = await fetch(url, {
    redirect: "manual",
    method: fields ? "POST" : "GET",
    body: fields ? new URLSearchParams(fields) : null,
    headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") },
  });
  for (const c of res.headers.getSetCookie()) {
    const [k, v] = c.split(";")[0]!.split("=");
    jar.set(k!, v!);
  }
  return { status: res.status, text: await res.text() };
}
async function useLink(link: string, company: string, email: string) {
  const jar = new Map<string, string>();
  const token = async (url: string) => /name="form_token" value="([^"]+)"/.exec((await browse(url, jar)).text)![1]!;
  const base = new URL(link).origin;
  const password = "a demo test password";
  expect((await browse(link, jar, { form_token: await token(link), password, again: password })).status).toBe(303);
  expect((await browse(`${base}/login`, jar, { form_token: await token(`${base}/login`), company, email, password })).status).toBe(303);
  return (path: string) => browse(base + path, jar);
}

describe("the workspace demo", () => {
  it("starts on a new database, the links and both sites work, it stops, and it can be removed", async () => {
    const demo = run([NAME]);
    await expect.poll(() => demo.out.text.includes("\nReady.") || demo.child.exitCode !== null, { timeout: 60_000, interval: 100 }).toBe(true);
    const text = demo.out.text;
    expect(text).toContain("Ready.");
    expect(text).toContain(`pnpm workspace:demo remove ${NAME}`);
    const link = (email: string) => new RegExp(`${email.replace(".", "\\.")}.*?(http://\\S+/invite/\\S+)`).exec(text)![1]!;

    const admin = await useLink(link("admin@demo.example"), "demo-co", "admin@demo.example");
    const people = (await admin("/people")).text;
    for (const email of ["admin@demo.example", "sara@demo.example", "farid@demo.example", "hema@demo.example"]) expect(people).toContain(email);
    const sara = await useLink(link("sara@demo.example"), "demo-co", "sara@demo.example");
    expect([(await sara("/d/sales")).status, (await sara("/d/finance")).status, (await sara("/people")).status]).toEqual([200, 404, 403]);

    // The made-up files are there, open and download, and only in one's own department.
    const sales = (await sara("/d/sales")).text;
    const id = /href="\/files\/([0-9a-f-]{36})"><bdi>Price list \(made up\)\.csv/.exec(sales)![1]!;
    expect((await sara(`/files/${id}/download`)).text).toContain("Monoblock pump 3 HP,18400");
    expect((await sara(`/files/${id}`)).text).toContain("Monoblock pump");
    expect((await admin("/d/marketing")).text).toContain("Logo sample.png");

    // Parcels in every status, and the one waiting for Sales is in its Courier.
    expect((await sara("/")).text).toContain("1 new in the Courier");
    expect((await sara("/d/sales/courier")).text).toContain("Sales team leave dates for the dealer meet");
    const sent = await Promise.all(["sales", "hr", "marketing", "finance", "procurement", "front_desk"].map(async (d) => (await admin(`/d/${d}/courier?box=sent`)).text));
    for (const status of ["New", "Accepted", "Returned", "Withdrawn"]) expect(sent.join(), status).toContain(`>${status}</td>`);

    // The File Sorter's made-up files: sure, another department, unsure, missing and unreadable.
    const suggestions = (await admin("/suggestions")).text;
    expect(suggestions).toContain("File into Sales");
    expect(suggestions).toContain("Send to Invoices by Courier");
    const questions = (await admin("/questions")).text;
    for (const part of ["It may be a Quotation", "did not find a GST number", "scanned pages are not read yet"]) expect(questions, part).toContain(part);
    expect((await admin("/drop")).text).toContain("bill from printer.txt");
    expect((await sara("/drop")).text).not.toContain("bill from printer.txt");

    const operator = new ConsoleClient(/Owner's console: +(http:\S+)/.exec(text)![1]!);
    expect(await operator.login("owner", /username owner +password (\S+)/.exec(text)![1]!)).toBe(303);
    expect((await operator.get("/companies")).text).toContain("Aravali Flow Controls (made up)");
    const data = JSON.parse((await operator.get("/owner/dashboard.json")).text);
    expect([data.feedback.length, data.training.queued, data.payments.totals.netPaise, data.payments.unmatched.length]).toEqual([6, 1, 1_500_000, 1]);
    expect((await operator.get("/owner")).text).toContain("File Sorter (agent)");

    // A second run with the same name touches nothing.
    const again = await finished([NAME]);
    expect([again.code, again.text.includes("already exists")]).toEqual([2, true]);
    expect((await sara("/")).status).toBe(200);

    demo.child.kill("SIGINT");
    expect(await demo.exit).toBe(0);
    expect(await databases(NAME)).toBe(1);

    const removed = await finished(["remove", NAME]);
    expect(removed.code).toBe(0);
    expect([await databases(NAME), await roles()]).toEqual([0, 0]);
  }, 90_000);

  it("refuses other names, and removes only what it made", async () => {
    for (const args of [["postgres"], ["remove", "postgres"], ["wf_demo_ws_x; DROP DATABASE postgres"], ["remove"]]) {
      expect((await finished(args)).code, args.join(" ")).toBe(2);
    }
    await adminQuery(`CREATE DATABASE ${PLAIN}`); // has the prefix, but the demo did not make it
    const r = await finished(["remove", PLAIN]);
    expect([r.code, r.text.includes("was not made by the demo")]).toEqual([2, true]);
    expect((await finished([PLAIN])).code).toBe(2);
    expect(await databases(PLAIN)).toBe(1);
  });
});
