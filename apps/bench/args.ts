import { parseArgs } from "node:util";
import { DEPARTMENTS, type Department, type Mode } from "./departments.ts";

export function args(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { "dry-run": { type: "boolean" }, "one-writer": { type: "boolean" }, wording: { type: "string" }, k: { type: "string" }, only: { type: "string" }, limit: { type: "string" } } });
  return {
    positionals,
    dryRun: values["dry-run"] === true,
    mode: (values["one-writer"] ? "one-writer" : "split") as Mode,
    ...(values.k ? { k: Number(values.k) } : {}),
    ...(values.wording ? { wording: values.wording } : {}),
    ...(values.only ? { only: values.only.split(",") } : {}),
    ...(values.limit ? { limitUsd: Number(values.limit) } : {}),
  };
}
export function department(name: string | undefined): Department {
  if (!DEPARTMENTS.includes(name as Department)) throw new Error(`the department is one of: ${DEPARTMENTS.join(", ")}`);
  return name as Department;
}
