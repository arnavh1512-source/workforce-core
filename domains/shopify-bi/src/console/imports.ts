import type { Pool } from "pg";
import type { Order } from "../model.ts";
import { inRange } from "../model.ts";
import type { ClientSources } from "../sources.ts";
import { applyReturns, SOURCE_LABEL, type ImportedOrders, type ImportedReturns } from "./csv-import.ts";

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

export type ExportLabel = { kind: "export"; label: typeof SOURCE_LABEL; from: string; to: string; ordersVersion: number; returnsVersion: number | null };

export async function exportSources(pool: Pool, clientId: string): Promise<{ sources: ClientSources; label: ExportLabel | null }> {
  const orders = await latestImport<ImportedOrders>(pool, clientId, "orders");
  if (!orders) return { sources: {}, label: null };
  const returns = await latestImport<ImportedReturns>(pool, clientId, "returns");
  const list: Order[] = returns ? applyReturns(orders.content.orders, returns.content.returns) : orders.content.orders;
  const why = `not in an uploaded orders export (${SOURCE_LABEL})`;
  const sources: ClientSources = {
    shopify: {
      orders: async (r) => structuredClone(list.filter((o) => inRange(o.createdAt, r))),
      products: async () => ({ unavailable: true, reason: why }),
      customers: async () => ({ unavailable: true, reason: why }),
      abandonedCheckouts: async () => ({ unavailable: true, reason: why }),
    },
  };
  return { sources, label: { kind: "export", label: SOURCE_LABEL, from: orders.content.range.from, to: orders.content.range.to, ordersVersion: orders.version, returnsVersion: returns?.version ?? null } };
}
