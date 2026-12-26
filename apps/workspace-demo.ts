import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Server } from "node:http";
import pg from "pg";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../src/db/logins.ts";
import { migrateUp } from "../src/db/migrate.ts";
import { RESILIENT_POOL } from "../src/db/pool.ts";
import { humanAct } from "../src/console/db.ts";
import { askDemoDay, decideDemoDay, preparedRole } from "../src/workspace/demo-day.ts";
import { seedDemoFiles, seedDemoInbox, seedDemoParcels } from "../src/workspace/demo-files.ts";
import { seedDemoFeedback } from "../src/feedback/demo.ts";
import { createKeyFile } from "../src/workspace/file-crypto.ts";
import { WorkspaceFiles } from "../src/workspace/files.ts";
import { WorkspaceServer } from "../src/workspace/server.ts";
import { townFiles } from "./town-files.ts";
import { frontFiles } from "./front-files.ts";
import { sortOnce } from "../src/workspace/sorter.ts";
import { newToken, tokenHash, WorkspaceStore } from "../src/workspace/store.ts";
import { Runner } from "../src/workspace/runner.ts";
import { departmentAdapters } from "./agent-adapters.ts";
import { carryOnce, makeRegular } from "../src/workspace/carrier.ts";
import { fetchOnce } from "../src/workspace/messenger.ts";
import { ClientRegistry } from "../domains/shopify-bi/src/clients.ts";
import { hashPassword, verifyPassword } from "../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../domains/shopify-bi/src/console/test-runs.ts";
import { domainPages } from "./pages.ts";
import { indiaDay } from "../src/core/india.ts";

/**
 * A throwaway demo of the workspace (ADR-0042), for the owner to try.
 *   pnpm workspace:demo                 creates a NEW database wf_demo_ws_xxxxxx, fills it, starts both sites
 *   pnpm workspace:demo remove <name>   removes a demo database and its two logins
 * It never touches a database that is already there, and removes only ones it
 * marked itself. Needs an admin PG* connection that may create databases and
 * roles. The demo logins connect over TCP with passwords kept only in memory.
 * WF_DEMO_PASSKEYS=1 to try passkeys; WF_DEMO_PORT (4810), WF_DEMO_CONSOLE_PORT (4800), WF_DEMO_PG_HOST (PostgreSQL's TCP host).
 * WF_DEMO_DATE to see the season and festival of another day.
 */
const NAME = /^wf_demo_ws_[a-z0-9_]{1,30}$/;
const MARK = "throwaway database made by pnpm workspace:demo";
const logins = (db: string) => ({ member: `${db}_m`, console: `${db}_c`, agent: `${db}_a`, carrier: `${db}_d`, runner: `${db}_r` });

class Refused extends Error {}

function adminConfig(database: string): pg.ClientConfig {
  if (!process.env.DATABASE_URL) return { database };
  const u = new URL(process.env.DATABASE_URL);
  u.pathname = `/${database}`;
  return { connectionString: u.toString() };
}
async function withAdmin<T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client(adminConfig(database));
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function remove(name: string): Promise<void> {
  if (!NAME.test(name)) throw new Refused(`${name} is not a demo database name (wf_demo_ws_...); nothing was removed`);
  await withAdmin("postgres", async (c) => {
    const r = await c.query(`SELECT shobj_description(oid, 'pg_database') AS mark FROM pg_database WHERE datname = $1`, [name]);
    if (!r.rowCount) throw new Refused(`there is no database ${name}`);
    if (r.rows[0].mark !== MARK) throw new Refused(`${name} was not made by the demo; nothing was removed`);
    await c.query(`DROP DATABASE ${name} WITH (FORCE)`);
    for (const login of Object.values(logins(name))) await dropLogin(c, login);
  });
  console.log(`removed the demo database ${name} and its logins`);
}

/** A port that is taken must be an error here, not a crash that leaves the database behind unmentioned. */
const listening = (s: { server: Server }, start: () => Promise<number>) =>
  new Promise<number>((done, failed) => {
    s.server.once("error", failed);
    start().then(done, failed);
  });

async function demo(name: string): Promise<void> {
  if (!NAME.test(name)) throw new Refused(`a demo database is named wf_demo_ws_..., not ${name}; nothing was done`);
  await withAdmin("postgres", async (c) => {
    if ((await c.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [name])).rowCount) throw new Refused(`the database ${name} already exists; the demo only ever creates a new one`);
    await c.query(`CREATE DATABASE ${name} TEMPLATE template0`); // fails rather than reuse
    await c.query(`COMMENT ON DATABASE ${name} IS '${MARK}'`);
  });
  console.log(`created the demo database ${name}`);
  const howToRemove = `pnpm workspace:demo remove ${name}`;
  const cleanups: Array<() => Promise<unknown>> = [];
  const closeAll = async () => {
    for (const f of cleanups.reverse().splice(0)) await f().catch(() => {});
  };
  try {
    const admin = new pg.Pool(adminConfig(name));
    admin.on("error", () => {});
    const passwords = { member: randomBytes(24).toString("base64url"), console: randomBytes(24).toString("base64url"), agent: randomBytes(24).toString("base64url"), carrier: randomBytes(24).toString("base64url"), runner: randomBytes(24).toString("base64url") };
    let port: number;
    try {
      await migrateUp(admin, resolve(import.meta.dirname, "../migrations"));
      await provisionLogin(admin, { name: logins(name).member, memberOf: "wf_member", password: passwords.member });
      await provisionLogin(admin, { name: logins(name).agent, memberOf: "wf_agent", password: passwords.agent });
      await provisionLogin(admin, { name: logins(name).carrier, memberOf: "wf_carrier", password: passwords.carrier });
      await provisionLogin(admin, { name: logins(name).runner, memberOf: ["wf_runner", "wf_worker", "wf_orchestrator"], password: passwords.runner });
      await provisionLogin(admin, { name: logins(name).console, memberOf: CONSOLE_ROLES, password: passwords.console });
      port = Number((await admin.query(`SHOW port`)).rows[0].port);
    } finally {
      await admin.end();
    }
    const env = process.env.PGHOST;
    const host = process.env.WF_DEMO_PG_HOST ?? (env && !env.startsWith("/") ? env : "127.0.0.1");
    const poolFor = (user: string, password: string) => {
      const p = new pg.Pool({ ...RESILIENT_POOL, host, port, database: name, user, password, max: 5 });
      p.on("error", () => {});
      cleanups.push(() => p.end());
      return p;
    };
    const memberPool = poolFor(logins(name).member, passwords.member);
    const consolePool = poolFor(logins(name).console, passwords.console);
    const agentPool = poolFor(logins(name).agent, passwords.agent);
    const carrierPool = poolFor(logins(name).carrier, passwords.carrier);
    const runnerPool = poolFor(logins(name).runner, passwords.runner);
    // Made up and thrown away with the demo: Sales hashes the leads' phone numbers with it.

    // WF_DEMO_PASSKEYS=1: both sites on http://localhost, the only local address a browser allows passkeys on (ADR-0054).
    const bind = process.env.WF_DEMO_PASSKEYS === "1" ? { workspace: "localhost", console: "localhost" }
      : platform() === "linux" ? { workspace: "127.78.0.1", console: "127.77.0.1" } : { workspace: "127.0.0.1", console: "127.0.0.1" };
    // A key of its own, thrown away when the demo stops: never the real one.
    const keyDir = await mkdtemp(join(tmpdir(), "wf-demo-key-"));
    cleanups.push(() => rm(keyDir, { recursive: true, force: true }));
    const masterKeyFile = join(keyDir, "master.key");
    createKeyFile(masterKeyFile);
    const helpKeyFile = join(keyDir, "help.key");
    createKeyFile(helpKeyFile);
    const workspace = new WorkspaceServer({ town: townFiles(), frontFiles: frontFiles(), pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile, helpKeyFile,
      // To look at another day's season or festival (ADR-0082): WF_DEMO_DATE=2026-11-08T20:00:00+05:30
      ...(process.env.WF_DEMO_DATE ? { now: () => new Date(process.env.WF_DEMO_DATE!) } : {}) });
    const workspaceUrl = `http://${bind.workspace}:${await listening(workspace, () => workspace.listen(Number(process.env.WF_DEMO_PORT ?? 4810), bind.workspace))}`;
    cleanups.push(() => workspace.close());

    const clientsDir = await mkdtemp(join(tmpdir(), "wf-demo-clients-"));
    cleanups.push(() => rm(clientsDir, { recursive: true, force: true }));
    const clients = new ClientRegistry();
    const biHost = await buildHost(consolePool, clients);
    const testRunner = new TestRunner({ pool: consolePool, host: biHost, clients });
    cleanups.push(() => testRunner.stop());
    const operatorPassword = randomBytes(12).toString("base64url");
    const console_ = new ConsoleServer({
      pool: consolePool, clients, clientsDir, host: biHost, testRunner, operator: { username: "owner", passwordHash: await hashPassword(operatorPassword) },
      pages: domainPages(consolePool, { workspaceUrl, helpKeyFile }),
    });
    const consoleUrl = `http://${bind.console}:${await listening(console_, () => console_.listen(Number(process.env.WF_DEMO_CONSOLE_PORT ?? 4800), bind.console))}`;
    cleanups.push(() => console_.close());

    // One company, set up exactly as it is done by hand: the operator invites the admin, the admin invites people.
    const store = new WorkspaceStore(memberPool);
    const company = "demo-co";
    const admin_ = { email: "admin@demo.example", name: "Asha Mehta" };
    const invite = newToken();
    await humanAct(consolePool, async (q) => {
      await q.query(`SELECT wf.ws_owner_create_company($1, $2, $3)`, ["demo", company, "Aravali Flow Controls (made up)"]);
      await q.query(`SELECT wf.ws_owner_invite_admin($1, $2, $3, $4, $5)`, ["demo", company, admin_.email, admin_.name, tokenHash(invite)]);
    });
    await store.inviteAccept(invite, await hashPassword(newToken()));
    const found = await store.loginLookup(company, admin_.email);
    const session = newToken();
    await store.sessionCreate(found.userId!, found.passwordHash!, session, newToken());
    const people: Array<{ email: string; name: string; departments: string[]; link: string }> = [];
    for (const [email, person, departments] of [["sara@demo.example", "Sara Thomas", ["sales"]], ["farid@demo.example", "Farid Khan", ["finance", "invoices"]], ["hema@demo.example", "Hema Iyer", ["hr"]]] as const) {
      const token = newToken();
      await store.inviteUser(session, email, person, [...departments], false, token);
      people.push({ email, name: person, departments: [...departments], link: `${workspaceUrl}/invite/${token}` });
    }
    const demoFiles = new WorkspaceFiles(memberPool, masterKeyFile);
    const seeded = await seedDemoFiles(demoFiles, session);
    const parcels = await seedDemoParcels(store, demoFiles, session);
    const inbox = await seedDemoInbox(demoFiles, session);
    await sortOnce(agentPool);
    // One made-up finished result, carried to Outcome as `pnpm workspace:carrier` would.
    const worker = await consolePool.connect();
    try {
      await worker.query("SET ROLE wf_worker");
      const week = indiaDay(Date.now() - 7 * 86_400_000);
      // Only the reasons that happened are listed.
      const summary = { clientId: company, weekStart: week, total: 3, byReason: { complaint: 1, booking_change: 2 }, examples: [{ reason: "complaint", note: "made-up: a dealer says a valve arrived damaged" }], feedback: ["1 complaint went to a person."] };
      await worker.query(`SELECT wf.frontdesk_hand($1, $2, $3)`, [company, week, JSON.stringify(summary)]);
    } finally {
      await worker.query("RESET ROLE").catch(() => {});
      worker.release();
    }
    await carryOnce(carrierPool);
    // The department agents, ready to try: a made-up AI key (never sent anywhere: real AI is off) and files to read.
    const demoKey = `made-up-demo-key-${randomBytes(12).toString("hex")}`;
    await store.passwordConfirmed(session, await store.myPasswordHash(session), "ai_key", "", true);
    const sealed = await demoFiles.sealAiKey(session, demoKey);
    await store.aiKeySet(session, sealed.version, sealed.nonce, sealed.content, demoKey.slice(-4));
    const usual = departmentAdapters();
    let quiet = true;
    const runner = new Runner({ pool: runnerPool, masterKeyFile, adapters: { ...usual, role: preparedRole(usual.role!) }, log: (line) => void (quiet || console.error(line)) });
    // A working day, finished before anybody signs in.
    const { weekly } = await askDemoDay(store, memberPool, session);
    while (await runner.runOnce());
    await carryOnce(carrierPool);
    await decideDemoDay(store, memberPool, session, weekly, (ask, days) => withAdmin(name, async (c) => void (await c.query(`UPDATE wf.ws_asks SET created_at = created_at - make_interval(days => $2) WHERE id = $1`, [ask, days]))));
    quiet = false;
    const made = await seedDemoFeedback(store, session, consolePool, company);
    await store.helpSend(session, "blocked", "Made-up: the upload of my sheet fails every time.", { area: "files", symptom: "upload", topic: null, asks: ["what_doing"] }, {});
    const reset = newToken();
    await store.passwordConfirmed(session, await store.myPasswordHash(session), "reset_link", found.userId!, true);
    await store.newLink(session, found.userId!, reset);
    await store.sessionEnd(session);

    console.log(`
Workspace (company users):  ${workspaceUrl}
Company id:                 ${company}
Sample files:               ${seeded} made-up files of a pump and valve maker, spread over the departments
The working day:            answers in Outcome, a goal, a weekly report and a job asked week after week:
                            prepared from the made-up files, no AI. Ambrose's "three biggest problems" is one.
Courier:                    ${parcels} made-up parcels: waiting, accepted, returned and withdrawn
File Sorter:                ${inbox} made-up files in the admin's Sales Inbox, already sorted once:
                            suggestions and questions wait for the admin. It runs every 3 seconds.
Outcome:                    1 made-up result from the Front desk, carried by Dash, who looks every 3 seconds
Department agents:          Every department has one. As admin, open a department, "Ask for work",
                            and type anything: the result arrives in Outcome in a few seconds,
                            marked "Test result made without real AI".
Feedback and payments:      ${made.feedback} made-up feedback items and ${made.payments} made-up payments

Each link works once. Open it, choose a password (12 characters or more), then sign in.
  Admin   ${admin_.email}   ${workspaceUrl}/invite/${reset}   (valid 1 day)
${people.map((p) => `  User    ${p.email} (${p.departments.join(", ")})   ${p.link}`).join("\n")}

Owner's console:            ${consoleUrl}
  username owner   password ${operatorPassword}
  The company is under Companies; the final review and payments under Feedback.
  Messages from Get help, and the system's alerts, are under Help messages.

This is a throwaway database: ${name}
Stop both sites with Ctrl-C, then remove it with:
  ${howToRemove}
Ready.`);

    // The File Sorter, as `pnpm workspace:sorter` runs it, on its own login.
    let sorting: Promise<unknown> = Promise.resolve();
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      sorting = sortOnce(agentPool, { log: (line) => console.error(line) })
        .then(async () => {
          await runner.runOnce();
          await makeRegular(carrierPool);
          await fetchOnce(carrierPool, (line) => console.error(line));
          await carryOnce(carrierPool, { log: (line) => console.error(line) });
        })
        .catch(() => {}).finally(() => (busy = false));
    }, 3000);
    // Cleanups run last first: the Sorter stops before its pool closes.
    cleanups.push(async () => {
      clearInterval(timer);
      await sorting;
    });

    let stopping = false;
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      await closeAll();
      console.log(`stopped. The demo database is still there; remove it with: ${howToRemove}`);
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (err) {
    await closeAll();
    console.error(`the demo could not start: ${(err as Error).message}\nRemove the half-made demo database with: ${howToRemove}`);
    process.exit(1);
  }
}

const [first, second] = process.argv.slice(2);
try {
  if (first === "remove") await remove(second ?? "");
  else await demo(first ?? `wf_demo_ws_${randomBytes(3).toString("hex")}`);
} catch (err) {
  if (!(err instanceof Refused)) throw err;
  console.error(err.message);
  process.exit(2);
}
