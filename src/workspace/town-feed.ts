import type { Pool } from "pg";
import { callFn } from "../console/db.ts";
import { masked } from "./export/document.ts";
import { why } from "./outcome-pages.ts";
import { tokenHash } from "./store.ts";

/**
 * The town's feed (ADR-0083). The database decides what this person may see (wf.ws_town); here the words are
 * made as the pages make them: a result's title with long numbers masked, and why a request waits.
 */
export type TownDepartment = { slug: string; name: string; working: number; waiting: number; newResults: number; newParcels: number; files: number; wanted: number };
export type TownFeed = {
  admin: boolean;
  /** One word about the company's AI key; no part of it is ever here. */
  aiKey: "missing" | "set" | "working" | "not_working";
  /** For an admin who has not closed it: what of the first three things is done. */
  setup: { key: boolean; files: boolean; people: boolean } | null;
  stopped: boolean;
  outage: string | null;
  warnings: number;
  waiting: { suggestions: number; questions: number };
  departments: TownDepartment[];
  requests: Array<{ id: string; department: string; advisor: boolean; state: string; why: string | null; whyText: string | null; at: string }>;
  results: Array<{ id: string; department: string; title: string; status: "new" | "accepted" | "not_right"; at: string; standIn: boolean }>;
  parcels: Array<{ id: string; from: string; to: string; kind: "file" | "request"; status: "new" | "accepted" | "returned"; title: string | null; at: string }>;
  files: Array<{ id: string; department: string; name: string; at: string }>;
};

export async function townFeed(pool: Pool, session: string): Promise<TownFeed> {
  const raw = await callFn<TownFeed>(pool, "ws_town", [tokenHash(session)]);
  const words = why();
  return {
    ...raw,
    requests: raw.requests.map((r) => ({ ...r, whyText: r.why && Object.hasOwn(words, r.why) ? words[r.why]! : null })),
    results: raw.results.map((r) => ({ ...r, title: masked(r.title) })),
  };
}
