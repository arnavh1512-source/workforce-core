import { roleAdapter } from "../domains/diagnosis/src/advisor/workspace-adapter.ts";
import type { RunnerOptions } from "../src/workspace/runner.ts";

/** What the runner works with: every department's agent, told its role (ADR-0065). */
export const departmentAdapters = (): RunnerOptions["adapters"] => ({ role: roleAdapter });
