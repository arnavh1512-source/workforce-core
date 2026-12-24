import { financeAdapter } from "../domains/diagnosis/src/workspace-adapter.ts";
import { roleAdapter } from "../domains/diagnosis/src/advisor/workspace-adapter.ts";
import { reportsAdapter } from "../domains/shopify-bi/src/workspace-adapter.ts";
import { salesAdapter } from "../domains/sales/src/workspace-adapter.ts";
import { frontDeskAdapter } from "../domains/inbound/src/workspace-adapter.ts";
import type { RunnerOptions } from "../src/workspace/runner.ts";

/** The one place the departments' work is put together with the runner (ADR-0057, ADR-0065). */
export const departmentAdapters = (): RunnerOptions["adapters"] => ({ finance: financeAdapter, reports: reportsAdapter, sales: salesAdapter, front_desk: frontDeskAdapter, role: roleAdapter });
