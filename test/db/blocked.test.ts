import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listBlockedTasks } from "../../src/db/blocked.ts";
import { createObjective, createTask, freshDb, setStatus, type TestDb } from "./helpers.ts";

let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => db?.drop());

describe("blocked-task listing", () => {
  it("lists tasks blocked by a failed upstream with the failed dependency, filtered by project", async () => {
    const o = await createObjective(db.pool, "proj-b");
    const up = await createTask(db.pool, o, { project: "proj-b" });
    const down = await createTask(db.pool, o, { project: "proj-b", deps: [up] });
    await setStatus(db.pool, up, "FAILED");
    await db.pool.query(`UPDATE wf.tasks SET status='BLOCKED', blocked_reason='upstream_failed', blocked_detail='dependency failed' WHERE id=$1`, [down]);

    const rows = await listBlockedTasks(db.pool, { projectId: "proj-b" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ taskId: down, reason: "upstream_failed", failedUpstream: [up], objectiveId: o });
    expect(rows[0]!.blockedSince).toBeInstanceOf(Date);
    expect(await listBlockedTasks(db.pool, { projectId: "proj-none" })).toEqual([]);
  });

  it("the CLI prints the same rows as JSON", async () => {
    const run = promisify(execFile);
    const { stdout } = await run(process.execPath, ["--experimental-strip-types", "--no-warnings", resolve(import.meta.dirname, "../../src/cli/blocked.ts"), "--project", "proj-b", "--json"], {
      env: { ...process.env, PGDATABASE: db.name },
    });
    const rows = JSON.parse(stdout);
    expect(rows).toHaveLength(1);
    expect(rows[0].reason).toBe("upstream_failed");
  });
});
