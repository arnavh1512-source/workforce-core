import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * `pnpm workspace:up`: the site, the department agents, Dash and the File Sorter
 * with one command, each a process of its own on a login of its own. Make the
 * logins first (`pnpm workspace:login ...`, see docs/workspace.md). If one of
 * them stops, all are stopped.
 */
const PARTS = [
  ["workspace.ts", "wf_workspace", "workspace.pgpass"],
  ["workspace-agents.ts", "wf_workspace_runner", "workspace-runner.pgpass"],
  ["workspace-carrier.ts", "wf_workspace_carrier", "workspace-carrier.pgpass"],
  ["workspace-sorter.ts", "wf_workspace_agent", "workspace-agent.pgpass"],
] as const;

const children = PARTS.map(([script, user, file]) => {
  const env: NodeJS.ProcessEnv = { ...process.env, PGUSER: user, PGPASSFILE: join(process.env.HOME || homedir(), ".workforce", file) };
  // A shared connection string or password would put every part on the same login.
  delete env.DATABASE_URL;
  delete env.PGPASSWORD;
  return spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", resolve(import.meta.dirname, script)], { env, stdio: "inherit" });
});
let ending = false;
const end = (code: number) => {
  if (ending) return;
  ending = true;
  process.exitCode = code;
  for (const c of children) c.kill("SIGTERM");
};
for (const c of children) {
  c.on("exit", (code) => end(code ?? 1));
  c.on("error", () => end(1));
}
process.on("SIGINT", () => end(0));
process.on("SIGTERM", () => end(0));
