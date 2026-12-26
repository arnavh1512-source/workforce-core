import { loadProjects, stale } from "../agents/projects.ts";
import { indiaDay } from "../core/india.ts";

/**
 * pnpm projects:check: which free tools are due to be looked at again (ADR-0072).
 * Exit 1 if any is, or the list cannot be read. No network. A folder may be named.
 */
try {
  const all = loadProjects(process.argv[2]);
  const due = stale(all, indiaDay());
  if (due.length) {
    console.log(`Look at these again:\n${due.map((name) => `- ${name} (last looked at on ${all.find((p) => `${p.department}/${p.id}` === name)!.checked})`).join("\n")}`);
    process.exitCode = 1;
  } else console.log(`Nothing is due. Free tools on the list: ${all.filter((p) => !p.off).length}.`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
