import type { Pool, PoolClient } from "pg";
import { humanAct, humanRead } from "../console/db.ts";
import { readStopped, StoppedError } from "../core/stop.ts";
import { runChecks } from "./checks.ts";
import { writeDefinition, type Definition, type WriterStep } from "./definition.ts";
import type { Request } from "./spec.ts";

/** The owner's side of the Agent Maker: everything goes through wf.ws_owner_maker_* as wf_human. */
const call = async <T>(c: PoolClient, fn: string, args: unknown[]): Promise<T> =>
  (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as T;
const act = <T = void>(pool: Pool, fn: string, args: unknown[]) => humanAct(pool, (c) => call<T>(c, fn, args));

export type PriceList = {
  setup: Record<Size, number>; monthly: Record<Size, number>; delivery: Record<Size, string>;
  included: string; notIncluded: string; validDays: number; extras: Array<{ name: string; paise: number }>;
};
export type Size = "simple" | "connected" | "complex";
export type Quote = {
  id: string; version: number; state: "draft" | "sent" | "accepted" | "declined" | "replaced" | "cancelled"; size: Size;
  setupPaise: number; monthlyPaise: number; extras: Array<{ name: string; paise: number }>; duePaise: number; included: string; notIncluded: string;
  delivery: string; validDays: number; validUntil: string | null; aiUsdMonth: number | null; reference: string; paid: boolean; waived: boolean;
};
export type Version = { version: number; passed: boolean | null; approved: boolean; writtenBy: string; definition: Definition; checks: import("./checks.ts").Checks | null };
export type OwnerRequest = Request & {
  id: string; company: string; name: string; stage: string; date: string; quotes: Quote[];
  agent: { id: string; state: string; department: string | null; version: number | null; switchedOn: string | null; versions: Version[] } | null;
};
export type MakerEvent = { id: number; type: "agentRequested" | "quoteSent" | "quotePaid" | "agentReady" | "paymentTakenBack"; company: string; request: string; at: string };
export type Overview = {
  priceList: { id: number; data: PriceList; autoSend: boolean; by: string; at: string } | null;
  requests: OwnerRequest[];
  fees: Array<{ company: string; agents: number; monthlyPaise: number }>;
  events: MakerEvent[];
};

export const overview = (pool: Pool) => humanRead(pool, (c) => call<Overview>(c, "ws_owner_maker_overview", []));
export const setPrices = (pool: Pool, operator: string, data: PriceList, autoSend: boolean) => act<string>(pool, "ws_owner_maker_price_set", [operator, JSON.stringify(data), autoSend]).then(Number);
export const undoPrices = (pool: Pool, operator: string, list: number) => act<string>(pool, "ws_owner_maker_price_undo", [operator, list]);
export const draftQuote = (pool: Pool, operator: string, request: string) => act<string>(pool, "ws_owner_maker_quote_draft", [operator, request]);
export const editQuote = (pool: Pool, operator: string, quote: string, q: Pick<Quote, "setupPaise" | "monthlyPaise" | "extras" | "included" | "notIncluded" | "delivery" | "validDays">) =>
  act(pool, "ws_owner_maker_quote_edit", [operator, quote, q.setupPaise, q.monthlyPaise, JSON.stringify(q.extras), q.included, q.notIncluded, q.delivery, q.validDays]);
export const sendQuote = (pool: Pool, operator: string, quote: string) => act(pool, "ws_owner_maker_quote_send", [operator, quote]);
export const waive = (pool: Pool, operator: string, quote: string, reason: string) => act(pool, "ws_owner_maker_waive", [operator, quote, reason]);
export const unwaive = (pool: Pool, operator: string, quote: string) => act(pool, "ws_owner_maker_unwaive", [operator, quote]);
export const approve = (pool: Pool, operator: string, agent: string, version: number) => act(pool, "ws_owner_maker_approve", [operator, agent, version]);

/** Write a definition, store it (the database checks payment and rights), then run the checks and record them. */
export async function makeAgent(pool: Pool, operator: string, request: string, step: WriterStep | null = null): Promise<{ agent: string; version: number; passed: boolean }> {
  const r = (await overview(pool)).requests.find((x) => x.id === request);
  if (!r) throw Object.assign(new Error("not found"), { code: "WF151" });
  // ADR-0051: no model writes and nothing is practised for a stopped company; the database refuses to store either.
  const unlessStopped = async () => {
    if (await readStopped(() => humanRead(pool, async (c) => (await c.query(`SELECT wf.is_stopped($1) AS s`, [r.company])).rows[0]!.s as boolean))) throw new StoppedError();
  };
  await unlessStopped();
  const { definition, writtenBy } = await writeDefinition(step, r);
  const built = await act<{ agent: string; version: number }>(pool, "ws_owner_maker_build", [operator, request, JSON.stringify(definition), writtenBy]);
  await unlessStopped();
  const { checks, passed } = await runChecks(definition, r);
  await act(pool, "ws_owner_maker_check", [operator, built.agent, built.version, JSON.stringify(checks), passed]);
  return { ...built, passed };
}
