import { parentPort, workerData } from "node:worker_threads";
import { findMoney } from "../find-money/figures.ts";
import type { Book } from "../find-money/sources.ts";
import { buildTable, rawRows } from "../ingest/any-table.ts";
import { clean } from "../ingest/clean.ts";

/** Reads the lists and makes the figures in a thread of its own (see read-file.ts). A list that cannot be read is not used; its own page says why. */
export type ListIn = { id: string; name: string; kind: "csv" | "xlsx"; department: string; day: string; data: Uint8Array };
const lists = workerData.lists as ListIn[];
const books = lists.flatMap((l): Book[] => {
  try {
    let id = 0;
    return [{ ...buildTable(rawRows(`list.${l.kind}`, Buffer.from(l.data)), clean, () => ++id), id: l.id, name: clean(l.name).slice(0, 200), department: l.department, day: l.day }];
  } catch {
    return [];
  }
});
parentPort!.postMessage(findMoney(books));
