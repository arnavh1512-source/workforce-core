import { parseArgs } from "node:util";
import { listBlockedTasks } from "../db/blocked.ts";
import { createPool } from "../db/pool.ts";

/** Usage: pnpm blocked [--project p] [--objective uuid] [--json] */
const { values } = parseArgs({
  options: { project: { type: "string" }, objective: { type: "string" }, json: { type: "boolean", default: false } },
});
const pool = createPool();
try {
  const rows = await listBlockedTasks(pool, { projectId: values.project, objectiveId: values.objective });
  if (values.json) console.log(JSON.stringify(rows, null, 2));
  else if (!rows.length) console.log("No blocked tasks.");
  else
    console.table(
      rows.map((r) => ({
        task: r.taskId,
        objective: r.objectiveId,
        project: r.projectId,
        reason: r.reason,
        since: r.blockedSince?.toISOString(),
        upstream: r.failedUpstream.join(", "),
        escalation: r.escalation ? `${r.escalation.kind}${r.escalation.bestVersion ? ` (best attempt: v${r.escalation.bestVersion})` : ""}` : "",
        description: r.description.slice(0, 60),
      })),
    );
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
