import type { Pool } from "pg";
import type { Order } from "../model.ts";
import { inRange, ORDER_DATA_FIELDS, type OrderDataField } from "../model.ts";
import { presentDataFields } from "./csv-values.ts";
import type { ClientSources } from "../sources.ts";
import { combineImports, SOURCE_LABEL, type ImportedOrders, type ImportedReturns } from "./csv-import.ts";

/**
 * Uploaded exports as a client's data source. Imports are project documents
 * (kind "import", keys "orders" and "returns"), written only through
 * wf.operator_document_put and read here by client id: one client's import is
 * never read for another (ADR-0024, ADR-0025). Only orders (with returns
 * applied) come from an export; everything else is "data unavailable".
 */
export type StoredImport<T> = { version: number; content: T & { fileName: string; uploadedAt: string; operator: string } };

export async function latestImport<T>(pool: Pool, clientId: string, key: "orders" | "returns"): Promise<StoredImport<T> | null> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN READ ONLY");
    await c.query("SET LOCAL ROLE wf_human");
    const r = await c.query(
      `SELECT version, content FROM wf.project_documents WHERE project_id = $1 AND kind = 'import' AND key = $2 ORDER BY version DESC LIMIT 1`,
      [clientId, key],
    );
    await c.query("COMMIT");
    return r.rows[0] ?? null;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

export type ExportLabel = { kind: "export"; label: typeof SOURCE_LABEL; from: string; to: string; ordersVersion: number; returnsVersion: number | null; problem?: string };

export async function exportSources(pool: Pool, clientId: string): Promise<{ sources: ClientSources; label: ExportLabel | null }> {
  const orders = await latestImport<ImportedOrders>(pool, clientId, "orders");
  if (!orders) return { sources: {}, label: null };
  return sourcesFromImports(orders, await latestImport<ImportedReturns>(pool, clientId, "returns"));
}

/** The same sources from imports held in memory (the workspace's agents read the company's file, ADR-0057). */
export function sourcesFromImports(
  orders: { version: number; content: ImportedOrders & { fileName: string } },
  returns: { version: number; content: ImportedReturns & { fileName: string } } | null,
): { sources: ClientSources; label: ExportLabel } {
  // Review C2: an inconsistent stored state (it should not happen: the import
  // page checks before storing) makes this client's orders unavailable, with
  // the reason. It never throws, so startup and other clients are unaffected.
  const combined = returns ? combineImports(orders.content.orders, returns.content.returns) : { ok: true as const, orders: orders.content.orders };
  const problem = combined.ok ? null : `data unavailable: the stored exports do not fit together: ${combined.problems.slice(0, 3).join("; ")}`;
  const list: Order[] = combined.ok ? combined.orders : [];
  const why = `not in an uploaded orders export (${SOURCE_LABEL})`;
  // Forgiving import: data whose column was not in the file. Refunds become known
  // with a returns export (an order not in it had no return); a discarded one does not count.
  const realReturns = !!returns && returns.content.fileName !== "(stored returns discarded)";
  const columns = orders.content.columns;
  const absent: OrderDataField[] = columns ? ORDER_DATA_FIELDS.filter((f) => !presentDataFields(columns).includes(f) && !(f === "refundedAmount" && realReturns)) : [];
  const sources: ClientSources = {
    shopify: {
      absentOrderFields: () => [...absent],
      orders: async (r) => (problem ? { unavailable: true, reason: problem } : structuredClone(list.filter((o) => inRange(o.createdAt, r)))),
      products: async () => ({ unavailable: true, reason: why }),
      customers: async () => ({ unavailable: true, reason: why }),
      abandonedCheckouts: async () => ({ unavailable: true, reason: why }),
    },
  };
  return { sources, label: { kind: "export", label: SOURCE_LABEL, from: orders.content.range.from, to: orders.content.range.to, ordersVersion: orders.version, returnsVersion: returns?.version ?? null, ...(problem ? { problem } : {}) } };
}
